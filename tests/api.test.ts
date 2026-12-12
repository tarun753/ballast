import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { BallastDB } from '../server/db.ts';
import { seedDatabase } from '../server/seed.ts';
import { createApp } from '../server/app.ts';

describe('Ballast REST API & SQLite Integration', () => {
  let db: BallastDB;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = new BallastDB(':memory:');
    seedDatabase(db);
    app = createApp(db);
  });

  it('returns healthy status and live portfolio overview', async () => {
    const health = await request(app).get('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const ov = await request(app).get('/api/v1/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.customers.length).toBe(14);
    expect(ov.body.underwaterAccountCount).toBe(3);
    expect(ov.body.totalEvents).toBeGreaterThan(2000);
  });

  it('updates customer contract & credit grants and reflects in invoice preview', async () => {
    const before = await request(app).get('/api/v1/customers/cust_meridian');
    expect(before.status).toBe(200);
    const oldRev = before.body.economics.recognizedRevenueUsd;

    const patch = await request(app)
      .patch('/api/v1/customers/cust_meridian')
      .send({ planId: 'scale', addCreditGrant: 15000 });
    expect(patch.status).toBe(200);
    expect(patch.body.economics.recognizedRevenueUsd).toBeGreaterThan(oldRev);
    expect(patch.body.invoice.planName).toBe('Scale');
  });

  it('authorizes calls, ingests live events with guardrails, and runs runaway burst', async () => {
    const authUnderwater = await request(app).post('/api/v1/authorize').send({
      customerId: 'cust_meridian',
      feature: 'deep_research',
      requestedModelId: 'claude-opus-5-5',
      estimatedInputTokens: 120_000,
      estimatedOutputTokens: 12_000,
      estimatedToolCalls: 4,
    });
    expect(authUnderwater.status).toBe(200);
    expect(authUnderwater.body.decision).toBe('downgrade_model');
    expect(authUnderwater.body.effectiveModelId).toBe('gemini-3.5-flash-lite');

    const authHealthy = await request(app).post('/api/v1/authorize').send({
      customerId: 'cust_lumen',
      feature: 'chat_assist',
      requestedModelId: 'gemini-3.5-flash-lite',
      estimatedInputTokens: 8000,
      estimatedOutputTokens: 1000,
    });
    expect(authHealthy.status).toBe(200);
    expect(authHealthy.body.decision).toBe('allow');

    const burst = await request(app).post('/api/v1/events/simulate-burst').send({
      customerId: 'cust_meridian',
      feature: 'agent_workflow',
      modelId: 'claude-opus-5-5',
      count: 6,
      enforceGuardrails: true,
    });
    expect(burst.status).toBe(201);
    expect(burst.body.ingestedCount).toBe(6);
    expect(burst.body.downgradedCount).toBe(6);
    expect(burst.body.estimatedSavedUsd).toBeGreaterThan(3);
  });

  it('validates and commits CSV batches and exports CSV & CFO board pack JSON', async () => {
    const csv = [
      'customer_id,feature,model_id,input_tokens,output_tokens,cached_tokens,tool_calls',
      'cust_lumen,doc_extract,gemini-3.5-flash-lite,100000,10000,20000,1',
      'unknown_acct,doc_extract,gemini-3.5-flash-lite,1000,100,0,0',
    ].join('\n');

    const dryRun = await request(app).post('/api/v1/ingest/csv').send({ csv, commit: false });
    expect(dryRun.status).toBe(200);
    expect(dryRun.body.parsedCount).toBe(1);
    expect(dryRun.body.errorCount).toBe(1);
    expect(dryRun.body.committed).toBe(false);

    const commit = await request(app).post('/api/v1/ingest/csv').send({ csv, commit: true });
    expect(commit.status).toBe(200);
    expect(commit.body.committed).toBe(true);
    expect(commit.body.parsedCount).toBe(1);

    const exportCsv = await request(app).get('/api/v1/export/customers.csv');
    expect(exportCsv.status).toBe(200);
    expect(exportCsv.text).toContain('Meridian Legal Ops');

    const boardPack = await request(app).get('/api/v1/export/board-pack.json');
    expect(boardPack.status).toBe(200);
    expect(boardPack.body.invoices.length).toBe(14);
  });

  it('saves replay scenarios and promotes plan overrides to production SQLite', async () => {
    const config = {
      planOverrides: { pro: { monthlyBaseUsd: 649, overagePer1kCreditsUsd: 24 } },
      creditWeightMultipliers: { agent_workflow: 1.5 },
      routingRules: [],
      promptCacheLiftPct: 25,
      enforceMarginFloorPct: 50,
    };

    const created = await request(app).post('/api/v1/scenarios').send({
      name: 'Board Q3 Plan',
      notes: 'Test scenario',
      config,
    });
    expect(created.status).toBe(201);
    expect(created.body.scenario.name).toBe('Board Q3 Plan');

    const applied = await request(app).post('/api/v1/plans/apply-simulation').send(config);
    expect(applied.status).toBe(200);
    const proPlan = applied.body.plans.find((p: { id: string }) => p.id === 'pro');
    expect(proPlan.monthlyBaseUsd).toBe(649);
    expect(proPlan.overagePer1kCreditsUsd).toBe(24);
  });
});
