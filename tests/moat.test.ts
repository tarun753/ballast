import { describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import { BallastDB } from '../server/db.ts';
import { seedDatabase } from '../server/seed.ts';
import { createApp } from '../server/app.ts';
import { createBallastClient } from '../packages/sdk/index.ts';
import { auditCsvString } from '../packages/cli/ballast-audit.ts';

describe('Ballast Production Moat: Idempotency, Fail-Open SDK, Stripe Sync & Audit CLI', () => {
  it('deduplicates event ingestion via idempotencyKey so retries never double-charge', async () => {
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const app = createApp(db);

    const payload = {
      idempotencyKey: 'req_retry_safe_001',
      customerId: 'cust_lumen',
      feature: 'doc_extract',
      modelId: 'gemini-2.5-flash',
      inputTokens: 50_000,
      outputTokens: 4_000,
      enforceGuardrails: false,
    };

    const first = await request(app).post('/api/v1/events').send(payload);
    expect(first.status).toBe(201);
    expect(first.body.idempotentReplay).toBe(false);
    const eventsAfterFirst = first.body.customerEconomics.eventCount;

    const retry = await request(app).post('/api/v1/events').send(payload);
    expect(retry.status).toBe(200);
    expect(retry.body.idempotentReplay).toBe(true);
    expect(retry.body.event.id).toBe(first.body.event.id);
    expect(retry.body.customerEconomics.eventCount).toBe(eventsAfterFirst);
  });

  it('syncs Stripe invoice items idempotently and reconciles top-up webhooks without duplicates', async () => {
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const app = createApp(db);

    const sync1 = await request(app).post('/api/v1/stripe/sync').send({ includeCycleBase: true });
    expect(sync1.status).toBe(200);
    expect(sync1.body.syncedCount).toBe(14);
    expect(sync1.body.skippedDuplicateCount).toBe(0);
    expect(sync1.body.totalSyncedUsd).toBeGreaterThan(20_000);

    // Second sync for the same billing cycle must block 100% of duplicates!
    const sync2 = await request(app).post('/api/v1/stripe/sync').send({ includeCycleBase: true });
    expect(sync2.status).toBe(200);
    expect(sync2.body.syncedCount).toBe(0);
    expect(sync2.body.skippedDuplicateCount).toBe(14);

    // Webhook reconciles $350 top-up and unlocks throttled cust_quarry -> active
    const wh1 = await request(app).post('/api/v1/webhooks/stripe').send({
      id: 'evt_stripe_999',
      type: 'checkout.session.completed',
      customerId: 'cust_quarry',
      amountUsd: 350,
      creditsPurchased: 25000,
    });
    expect(wh1.status).toBe(200);
    expect(wh1.body.idempotentReplay).toBe(false);
    expect(wh1.body.customerStatusAfter).toBe('active');
    expect(wh1.body.customerCreditsAfter).toBe(27500);

    // Duplicate Stripe webhook delivery must NOT grant credits a second time!
    const wh2 = await request(app).post('/api/v1/webhooks/stripe').send({
      id: 'evt_stripe_999',
      type: 'checkout.session.completed',
      customerId: 'cust_quarry',
      amountUsd: 350,
      creditsPurchased: 25000,
    });
    expect(wh2.status).toBe(200);
    expect(wh2.body.idempotentReplay).toBe(true);
    expect(wh2.body.customerCreditsAfter).toBe(27500);
  });

  it('SDK wrapLLMCall fails open on edge timeout and auto-downgrades when policy trips', async () => {
    // 1. Fail-open test: simulated hanging endpoint times out in 35ms and STILL runs the LLM call
    const hangingFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
      });

    const failOpenSdk = createBallastClient({
      baseUrl: 'http://127.0.0.1:9999',
      failOpenTimeoutMs: 35,
      fetchImpl: hangingFetch,
    });

    let executedModel = '';
    const res = await failOpenSdk.wrapLLMCall({
      customerId: 'cust_meridian',
      feature: 'agent_workflow',
      requestedModelId: 'claude-opus-4-1',
      estimatedInputTokens: 50_000,
      estimatedOutputTokens: 5_000,
      execute: async (model) => {
        executedModel = model;
        return { result: 'ok', usage: { inputTokens: 50_000, outputTokens: 5_000 } };
      },
    });
    expect(res.failedOpen).toBe(true);
    expect(executedModel).toBe('claude-opus-4-1');

    // 2. Auto-downgrade test: mock authorize returning downgrade_model -> claude-haiku-4-5
    const mockFetch: typeof fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/authorize')) {
        return new Response(
          JSON.stringify({
            decision: 'downgrade_model',
            effectiveModelId: 'claude-haiku-4-5',
            requestedModelId: 'claude-opus-4-1',
            estimatedCallCogsUsd: 2.8,
            effectiveCallCogsUsd: 0.19,
            estimatedCredits: 18,
            customerMarginPct: -89.8,
            creditsRemaining: 12000,
            triggeredPolicyId: 'pol_runaway_agent',
            triggeredPolicyName: 'Runaway Agent Loop Circuit-Breaker',
            reason: 'Exceeded $1.80 ceiling',
            latencyMs: 0.4,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ idempotentReplay: false }), { status: 201 });
    };

    const sdk = createBallastClient({
      baseUrl: 'http://127.0.0.1:3840',
      fetchImpl: mockFetch,
    });

    const downgraded = await sdk.wrapLLMCall({
      customerId: 'cust_meridian',
      feature: 'agent_workflow',
      requestedModelId: 'claude-opus-4-1',
      estimatedInputTokens: 160_000,
      estimatedOutputTokens: 18_000,
      execute: async (effectiveModel) => ({
        result: `ran on ${effectiveModel}`,
        usage: { inputTokens: 160_000, outputTokens: 18_000 },
      }),
    });
    expect(downgraded.wasDowngraded).toBe(true);
    expect(downgraded.effectiveModelId).toBe('claude-haiku-4-5');
    expect(downgraded.result).toBe('ran on claude-haiku-4-5');
  });

  it('ballast-audit CLI detects underwater accounts and computes zero-shock routing savings', () => {
    const samplePath = path.resolve(
      '/Users/tarunkumarmahato/.gemini/antigravity/scratch/ballast/packages/cli/sample-usage.csv',
    );
    const report = auditCsvString(fs.readFileSync(samplePath, 'utf8'));
    expect(report.totalAccounts).toBe(4);
    expect(report.underwaterCount).toBe(2);
    expect(report.underwaterBleedUsd).toBeGreaterThan(100);
    expect(report.zeroShockRoutingSavingsUsd).toBeGreaterThan(200);
    expect(report.projectedMarginAfterFixPct).toBeGreaterThan(report.blendedGrossMarginPct);
  });
});
