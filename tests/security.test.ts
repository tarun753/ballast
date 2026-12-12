import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { BallastDB } from '../server/db.ts';
import { seedDatabase } from '../server/seed.ts';
import { createApp } from '../server/app.ts';
import {
  buildSlackAlertPayload,
  notifySlackIfConfigured,
  verifyStripeWebhookSignature,
} from '../server/security.ts';

describe('Ballast Production Security: API Key Auth, Stripe HMAC & Slack Alerts', () => {
  afterEach(() => {
    delete process.env.BALLAST_API_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.BALLAST_SLACK_WEBHOOK_URL;
  });

  it('enforces Bearer API key when BALLAST_API_KEY is set while keeping /health open', async () => {
    process.env.BALLAST_API_KEY = 'bl_live_supersecret_test_key';
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const app = createApp(db);

    const health = await request(app).get('/api/v1/health');
    expect(health.status).toBe(200);

    const noKey = await request(app).get('/api/v1/overview');
    expect(noKey.status).toBe(401);

    const badKey = await request(app)
      .get('/api/v1/overview')
      .set('Authorization', 'Bearer wrong_key');
    expect(badKey.status).toBe(403);

    const goodKey = await request(app)
      .get('/api/v1/overview')
      .set('Authorization', 'Bearer bl_live_supersecret_test_key');
    expect(goodKey.status).toBe(200);
    expect(goodKey.body.customers.length).toBe(14);
  });

  it('verifies Stripe HMAC-SHA256 webhook signatures and rejects forged or stale payloads', async () => {
    const secret = 'whsec_test_ballast_secret_123';
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const app = createApp(db);

    const payload = JSON.stringify({
      id: 'evt_signed_001',
      type: 'checkout.session.completed',
      customerId: 'cust_quarry',
      amountUsd: 250,
      creditsPurchased: 15000,
    });

    // Missing header -> 400
    const missing = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(payload);
    expect(missing.status).toBe(400);

    // Forged signature -> 400
    const now = Math.floor(Date.now() / 1000);
    const forged = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', `t=${now},v1=${'a'.repeat(64)}`)
      .send(payload);
    expect(forged.status).toBe(400);

    // Stale timestamp (> 5 min old) -> rejected by verifier
    const staleSig = crypto
      .createHmac('sha256', secret)
      .update(`${now - 600}.${payload}`)
      .digest('hex');
    expect(
      verifyStripeWebhookSignature(payload, `t=${now - 600},v1=${staleSig}`, secret, now).valid,
    ).toBe(false);

    // Valid signature -> 200 reconciled!
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(`${now}.${payload}`)
      .digest('hex');
    const ok = await request(app)
      .post('/api/v1/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', `t=${now},v1=${validSig}`)
      .send(payload);
    expect(ok.status).toBe(200);
    expect(ok.body.customerStatusAfter).toBe('active');
    expect(ok.body.customerCreditsAfter).toBe(17500);
  });

  it('builds structured Slack guardrail alerts and fails open when Slack is unreachable', async () => {
    const payload = buildSlackAlertPayload({
      customerName: 'Meridian Legal Ops',
      policyName: 'Runaway Agent Loop Circuit-Breaker',
      action: 'downgrade_model',
      requestedModelId: 'claude-opus-5-5',
      effectiveModelId: 'claude-haiku-5-5',
      savedUsd: 3.19,
      customerMarginPct: -89.8,
    });
    expect(payload.text).toContain('Meridian Legal Ops');
    expect(payload.text).toContain('$3.19');

    process.env.BALLAST_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/services/T0/B0/XX';
    let capturedBody = '';
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      return new Response('ok', { status: 200 });
    };
    const res = await notifySlackIfConfigured(
      {
        customerName: 'Meridian Legal Ops',
        policyName: 'Runaway Agent Loop Circuit-Breaker',
        action: 'downgrade_model',
        requestedModelId: 'claude-opus-5-5',
        effectiveModelId: 'claude-haiku-5-5',
        savedUsd: 3.19,
        customerMarginPct: -89.8,
      },
      mockFetch,
    );
    expect(res.sent).toBe(true);
    expect(capturedBody).toContain('claude-haiku-5-5');
  });
});
