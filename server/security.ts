import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

/**
 * Constant-time bearer API key middleware.
 * Active whenever BALLAST_API_KEY is configured in the environment.
 * Local & public demo mode stays open when BALLAST_API_KEY is unset.
 */
export function requireApiKeyIfConfigured(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const expectedKey = process.env.BALLAST_API_KEY?.trim();
  if (!expectedKey) {
    next();
    return;
  }

  // Health endpoint and Stripe webhooks use their own auth/HMAC scheme
  if (
    req.path === '/health' ||
    req.path === '/webhooks/stripe' ||
    req.path === '/api/v1/health' ||
    req.path === '/api/v1/webhooks/stripe'
  ) {
    next();
    return;
  }

  const authHeader = req.headers.authorization ?? '';
  const provided = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : typeof req.headers['x-ballast-key'] === 'string'
      ? req.headers['x-ballast-key'].trim()
      : '';

  if (!provided) {
    res.status(401).json({ error: 'Missing Authorization: Bearer <BALLAST_API_KEY> header.' });
    return;
  }

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedKey, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(403).json({ error: 'Invalid Ballast API key.' });
    return;
  }

  next();
}

/**
 * Verifies Stripe's `Stripe-Signature: t=<unix>,v1=<hex>` HMAC-SHA256 header
 * with 5-minute replay-attack tolerance.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
): { valid: boolean; reason?: string } {
  if (!signatureHeader) {
    return { valid: false, reason: 'Missing Stripe-Signature header.' };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return idx === -1 ? [kv.trim(), ''] : [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()];
    }),
  );

  const timestamp = Number.parseInt(parts.t ?? '', 10);
  const sigHex = parts.v1 ?? '';
  if (!Number.isFinite(timestamp) || !sigHex) {
    return { valid: false, reason: 'Malformed Stripe-Signature header (expected t and v1).' };
  }

  if (Math.abs(nowSec - timestamp) > 300) {
    return { valid: false, reason: 'Stripe webhook timestamp outside 5-minute replay tolerance.' };
  }

  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');

  const a = Buffer.from(sigHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'Stripe webhook HMAC signature mismatch.' };
  }

  return { valid: true };
}

export function buildSlackAlertPayload(params: {
  customerName: string;
  policyName: string;
  action: string;
  requestedModelId: string;
  effectiveModelId: string;
  savedUsd: number;
  customerMarginPct: number;
}) {
  return {
    text: `Ballast Guardrail Triggered: ${params.customerName} (${params.action}) — saved $${params.savedUsd.toFixed(2)}`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `Ballast Margin Guardrail: ${params.customerName}`,
        },
      },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Policy:*\n${params.policyName}` },
          { type: 'mrkdwn', text: `*Action:*\n\`${params.action}\`` },
          {
            type: 'mrkdwn',
            text: `*Model Routing:*\n\`${params.requestedModelId}\` → \`${params.effectiveModelId}\``,
          },
          {
            type: 'mrkdwn',
            text: `*COGS Saved:*\n*$${params.savedUsd.toFixed(2)}* (Account GM: ${params.customerMarginPct.toFixed(1)}%)`,
          },
        ],
      },
    ],
  };
}

/**
 * Non-blocking, fail-open Slack webhook notification when a guardrail saves COGS.
 */
export async function notifySlackIfConfigured(
  params: Parameters<typeof buildSlackAlertPayload>[0],
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ sent: boolean }> {
  const url = process.env.BALLAST_SLACK_WEBHOOK_URL?.trim();
  if (!url) return { sent: false };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSlackAlertPayload(params)),
      signal: controller.signal,
    });
    return { sent: res.ok };
  } catch {
    return { sent: false };
  } finally {
    clearTimeout(timer);
  }
}
