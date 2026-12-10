import crypto from 'node:crypto';
import type { BallastDB } from './db.ts';
import type { StripeSyncRecord } from '../shared/types.ts';
import { buildInvoicePreview, computeCustomerEconomics, roundMoney } from '../shared/engine.ts';

export interface StripeSyncBatchResult {
  mode: 'live' | 'sandbox';
  syncedCount: number;
  skippedDuplicateCount: number;
  totalSyncedUsd: number;
  records: StripeSyncRecord[];
}

export async function syncPendingOveragesToStripe(
  db: BallastDB,
  options?: { includeZeroOverageBase?: boolean },
): Promise<StripeSyncBatchResult> {
  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();
  const mode: 'live' | 'sandbox' = stripeKey ? 'live' : 'sandbox';

  const customers = db.getCustomers();
  const plansMap = new Map(db.getPricingPlans().map((p) => [p.id, p]));
  const allEvents = db.getUsageEvents();

  const eventsByCust = new Map<string, typeof allEvents>();
  for (const c of customers) eventsByCust.set(c.id, []);
  for (const ev of allEvents) {
    eventsByCust.get(ev.customerId)?.push(ev);
  }

  let syncedCount = 0;
  let skippedDuplicateCount = 0;
  let totalSyncedUsd = 0;
  const records: StripeSyncRecord[] = [];

  for (const customer of customers) {
    const plan = plansMap.get(customer.planId);
    if (!plan) continue;
    const econ = computeCustomerEconomics(customer, plan, eventsByCust.get(customer.id) ?? []);
    const invoice = buildInvoicePreview(econ, plan);

    const amountToSync =
      econ.overageRevenueUsd > 0
        ? econ.overageRevenueUsd
        : options?.includeZeroOverageBase
          ? invoice.totalDueUsd
          : 0;

    if (amountToSync <= 0) continue;

    const amountCents = Math.round(amountToSync * 100);
    const cycleTag = customer.billingCycleStart.slice(0, 10);
    const idempotencyKey = `ballast:stripe:${customer.id}:${cycleTag}:${amountCents}`;

    // Strict idempotency check — prevents double-billing on retries or repeated clicks!
    const existing = db.findStripeSyncByKey(idempotencyKey);
    if (existing) {
      skippedDuplicateCount += 1;
      records.push({ ...existing, status: 'skipped_duplicate' });
      continue;
    }

    const stripePayload = {
      customer: `cus_${customer.id.replace(/^cust_/, '')}`,
      amount: amountCents,
      currency: 'usd',
      description:
        econ.overageRevenueUsd > 0
          ? `Ballast Metered AI Overage (${econ.creditsBurned.toLocaleString()} credits · ${cycleTag})`
          : `Ballast Cycle Invoice (${plan.name} · ${cycleTag})`,
      metadata: {
        ballast_customer_id: customer.id,
        ballast_cycle_start: cycleTag,
        ballast_gross_margin_pct: String(econ.grossMarginPct),
        ballast_ai_cogs_usd: String(econ.totalCogsUsd),
      },
    };

    let stripeObjectId = `ii_sbx_${crypto
      .createHash('sha256')
      .update(idempotencyKey)
      .digest('hex')
      .slice(0, 14)}`;

    if (mode === 'live' && stripeKey) {
      const form = new URLSearchParams({
        customer: stripePayload.customer,
        amount: String(stripePayload.amount),
        currency: stripePayload.currency,
        description: stripePayload.description,
        'metadata[ballast_customer_id]': stripePayload.metadata.ballast_customer_id,
        'metadata[ballast_cycle_start]': stripePayload.metadata.ballast_cycle_start,
      });
      const resp = await fetch('https://api.stripe.com/v1/invoiceitems', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': idempotencyKey,
        },
        body: form.toString(),
      });
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`Stripe API rejected invoiceitem (${resp.status}): ${errBody.slice(0, 160)}`);
      }
      const data = (await resp.json()) as { id: string };
      stripeObjectId = data.id;
    }

    const record: StripeSyncRecord = {
      id: `sync_${crypto.randomBytes(5).toString('hex')}`,
      idempotencyKey,
      customerId: customer.id,
      customerName: customer.name,
      syncType: 'overage_invoice_item',
      amountUsd: roundMoney(amountToSync),
      creditsDelta: 0,
      stripeObjectId,
      mode,
      status: 'synced',
      payloadJson: JSON.stringify(stripePayload),
      createdAt: new Date().toISOString(),
    };

    db.insertStripeSyncLog(record);
    syncedCount += 1;
    totalSyncedUsd = roundMoney(totalSyncedUsd + amountToSync);
    records.push(record);
  }

  return {
    mode,
    syncedCount,
    skippedDuplicateCount,
    totalSyncedUsd,
    records,
  };
}

export interface StripeWebhookResult {
  idempotentReplay: boolean;
  record: StripeSyncRecord;
  customerCreditsAfter: number;
  customerStatusAfter: string;
}

export function processStripeWebhook(
  db: BallastDB,
  event: {
    id: string;
    type: 'checkout.session.completed' | 'invoice.paid';
    customerId: string;
    amountUsd: number;
    creditsPurchased: number;
  },
): StripeWebhookResult {
  const idempotencyKey = `ballast:webhook:${event.id}`;
  const existing = db.findStripeSyncByKey(idempotencyKey);
  const customer = db.getCustomerById(event.customerId);
  if (!customer) {
    throw new Error(`Customer "${event.customerId}" not found for webhook reconciliation`);
  }

  if (existing) {
    return {
      idempotentReplay: true,
      record: { ...existing, status: 'skipped_duplicate' },
      customerCreditsAfter: customer.creditGrants,
      customerStatusAfter: customer.status,
    };
  }

  // Reconcile credit top-up and immediately unlock any throttled account!
  const updatedCustomer = {
    ...customer,
    creditGrants: customer.creditGrants + Math.max(0, event.creditsPurchased),
    status: customer.status === 'throttled' ? ('active' as const) : customer.status,
  };
  db.upsertCustomer(updatedCustomer);

  const record: StripeSyncRecord = {
    id: `wh_${crypto.randomBytes(5).toString('hex')}`,
    idempotencyKey,
    customerId: customer.id,
    customerName: customer.name,
    syncType: 'credit_topup_webhook',
    amountUsd: roundMoney(event.amountUsd),
    creditsDelta: event.creditsPurchased,
    stripeObjectId: event.id,
    mode: process.env.STRIPE_SECRET_KEY ? 'live' : 'sandbox',
    status: 'reconciled',
    payloadJson: JSON.stringify(event),
    createdAt: new Date().toISOString(),
  };
  db.insertStripeSyncLog(record);

  return {
    idempotentReplay: false,
    record,
    customerCreditsAfter: updatedCustomer.creditGrants,
    customerStatusAfter: updatedCustomer.status,
  };
}
