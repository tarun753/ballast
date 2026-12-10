import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Customer,
  FeatureKey,
  GuardrailAction,
  GuardrailPolicy,
  ModelRate,
  PolicyType,
  PricingPlan,
  ProviderName,
  ReplayScenario,
  StripeSyncRecord,
  UsageEvent,
} from '../shared/types.ts';

export class BallastDB {
  public db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS model_rates (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        display_name TEXT NOT NULL,
        input_per_1m REAL NOT NULL,
        output_per_1m REAL NOT NULL,
        cached_input_per_1m REAL NOT NULL,
        per_call_fee REAL NOT NULL DEFAULT 0,
        tier TEXT NOT NULL,
        fallback_model_id TEXT
      );

      CREATE TABLE IF NOT EXISTS pricing_plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        monthly_base_usd REAL NOT NULL,
        included_credits INTEGER NOT NULL,
        overage_per_1k_credits_usd REAL NOT NULL,
        per_seat_usd REAL NOT NULL,
        credit_weights_json TEXT NOT NULL,
        default_margin_floor_pct REAL NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        domain TEXT NOT NULL,
        segment TEXT NOT NULL,
        plan_id TEXT NOT NULL REFERENCES pricing_plans(id),
        seats INTEGER NOT NULL DEFAULT 1,
        custom_discount_pct REAL NOT NULL DEFAULT 0,
        credit_grants INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        billing_cycle_start TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        feature TEXT NOT NULL,
        model_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        tool_calls INTEGER NOT NULL DEFAULT 0,
        cogs_usd REAL NOT NULL,
        credits_burned REAL NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        routed_from_model_id TEXT,
        guardrail_action TEXT NOT NULL DEFAULT 'allow',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_customer ON usage_events(customer_id);
      CREATE INDEX IF NOT EXISTS idx_events_created ON usage_events(created_at);

      CREATE TABLE IF NOT EXISTS stripe_sync_log (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE NOT NULL,
        customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        customer_name TEXT NOT NULL,
        sync_type TEXT NOT NULL,
        amount_usd REAL NOT NULL DEFAULT 0,
        credits_delta INTEGER NOT NULL DEFAULT 0,
        stripe_object_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'sandbox',
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_stripe_sync_created ON stripe_sync_log(created_at);

      CREATE TABLE IF NOT EXISTS guardrail_policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        policy_type TEXT NOT NULL,
        plan_scope TEXT NOT NULL DEFAULT 'all',
        feature_scope TEXT NOT NULL DEFAULT 'all',
        threshold_value REAL NOT NULL,
        action TEXT NOT NULL,
        fallback_model_id TEXT,
        trigger_count INTEGER NOT NULL DEFAULT 0,
        estimated_saved_usd REAL NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS replay_scenarios (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Safe additive column migration for existing on-disk SQLite databases
    const cols = this.db.prepare('PRAGMA table_info(usage_events)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'idempotency_key')) {
      this.db.exec('ALTER TABLE usage_events ADD COLUMN idempotency_key TEXT;');
      this.db.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_events_idempotency ON usage_events(idempotency_key) WHERE idempotency_key IS NOT NULL;',
      );
    }
  }

  public isEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM pricing_plans').get() as { c: number };
    return row.c === 0;
  }

  public clearAll(): void {
    this.db.exec(`
      DELETE FROM stripe_sync_log;
      DELETE FROM usage_events;
      DELETE FROM customers;
      DELETE FROM guardrail_policies;
      DELETE FROM replay_scenarios;
      DELETE FROM pricing_plans;
      DELETE FROM model_rates;
    `);
  }

  public getModelRates(): ModelRate[] {
    const rows = this.db
      .prepare('SELECT * FROM model_rates ORDER BY tier, provider, id')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      provider: String(r.provider) as ProviderName,
      displayName: String(r.display_name),
      inputPer1M: Number(r.input_per_1m),
      outputPer1M: Number(r.output_per_1m),
      cachedInputPer1M: Number(r.cached_input_per_1m),
      perCallFee: Number(r.per_call_fee),
      tier: String(r.tier) as ModelRate['tier'],
      fallbackModelId: r.fallback_model_id ? String(r.fallback_model_id) : null,
    }));
  }

  public upsertModelRate(rate: ModelRate): void {
    this.db
      .prepare(`
        INSERT INTO model_rates (id, provider, display_name, input_per_1m, output_per_1m, cached_input_per_1m, per_call_fee, tier, fallback_model_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          provider = excluded.provider,
          display_name = excluded.display_name,
          input_per_1m = excluded.input_per_1m,
          output_per_1m = excluded.output_per_1m,
          cached_input_per_1m = excluded.cached_input_per_1m,
          per_call_fee = excluded.per_call_fee,
          tier = excluded.tier,
          fallback_model_id = excluded.fallback_model_id
      `)
      .run(
        rate.id,
        rate.provider,
        rate.displayName,
        rate.inputPer1M,
        rate.outputPer1M,
        rate.cachedInputPer1M,
        rate.perCallFee,
        rate.tier,
        rate.fallbackModelId,
      );
  }

  public getPricingPlans(): PricingPlan[] {
    const rows = this.db
      .prepare('SELECT * FROM pricing_plans ORDER BY monthly_base_usd ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      monthlyBaseUsd: Number(r.monthly_base_usd),
      includedCredits: Number(r.included_credits),
      overagePer1kCreditsUsd: Number(r.overage_per_1k_credits_usd),
      perSeatUsd: Number(r.per_seat_usd),
      creditWeights: JSON.parse(String(r.credit_weights_json)) as Record<FeatureKey, number>,
      defaultMarginFloorPct: Number(r.default_margin_floor_pct),
    }));
  }

  public upsertPricingPlan(plan: PricingPlan): void {
    this.db
      .prepare(`
        INSERT INTO pricing_plans (id, name, monthly_base_usd, included_credits, overage_per_1k_credits_usd, per_seat_usd, credit_weights_json, default_margin_floor_pct)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          monthly_base_usd = excluded.monthly_base_usd,
          included_credits = excluded.included_credits,
          overage_per_1k_credits_usd = excluded.overage_per_1k_credits_usd,
          per_seat_usd = excluded.per_seat_usd,
          credit_weights_json = excluded.credit_weights_json,
          default_margin_floor_pct = excluded.default_margin_floor_pct
      `)
      .run(
        plan.id,
        plan.name,
        plan.monthlyBaseUsd,
        plan.includedCredits,
        plan.overagePer1kCreditsUsd,
        plan.perSeatUsd,
        JSON.stringify(plan.creditWeights),
        plan.defaultMarginFloorPct,
      );
  }

  public getCustomers(): Customer[] {
    const rows = this.db
      .prepare('SELECT * FROM customers ORDER BY name ASC')
      .all() as Record<string, unknown>[];
    return rows.map(this.mapCustomer);
  }

  public getCustomerById(id: string): Customer | null {
    const row = this.db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapCustomer(row) : null;
  }

  private mapCustomer(r: Record<string, unknown>): Customer {
    return {
      id: String(r.id),
      name: String(r.name),
      domain: String(r.domain),
      segment: String(r.segment) as Customer['segment'],
      planId: String(r.plan_id),
      seats: Number(r.seats),
      customDiscountPct: Number(r.custom_discount_pct),
      creditGrants: Number(r.credit_grants),
      status: String(r.status) as Customer['status'],
      billingCycleStart: String(r.billing_cycle_start),
      createdAt: String(r.created_at),
    };
  }

  public upsertCustomer(c: Customer): void {
    this.db
      .prepare(`
        INSERT INTO customers (id, name, domain, segment, plan_id, seats, custom_discount_pct, credit_grants, status, billing_cycle_start, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          domain = excluded.domain,
          segment = excluded.segment,
          plan_id = excluded.plan_id,
          seats = excluded.seats,
          custom_discount_pct = excluded.custom_discount_pct,
          credit_grants = excluded.credit_grants,
          status = excluded.status,
          billing_cycle_start = excluded.billing_cycle_start
      `)
      .run(
        c.id,
        c.name,
        c.domain,
        c.segment,
        c.planId,
        c.seats,
        c.customDiscountPct,
        c.creditGrants,
        c.status,
        c.billingCycleStart,
        c.createdAt,
      );
  }

  public getUsageEvents(customerId?: string, limit?: number): UsageEvent[] {
    let sql = 'SELECT * FROM usage_events';
    const params: (string | number)[] = [];
    if (customerId) {
      sql += ' WHERE customer_id = ?';
      params.push(customerId);
    }
    sql += ' ORDER BY created_at DESC';
    if (limit) {
      sql += ' LIMIT ?';
      params.push(limit);
    }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.mapUsageEvent(r));
  }

  private mapUsageEvent(r: Record<string, unknown>): UsageEvent {
    return {
      id: String(r.id),
      idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
      customerId: String(r.customer_id),
      feature: String(r.feature) as FeatureKey,
      modelId: String(r.model_id),
      provider: String(r.provider) as ProviderName,
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      cachedTokens: Number(r.cached_tokens),
      toolCalls: Number(r.tool_calls),
      cogsUsd: Number(r.cogs_usd),
      creditsBurned: Number(r.credits_burned),
      latencyMs: Number(r.latency_ms),
      routedFromModelId: r.routed_from_model_id ? String(r.routed_from_model_id) : null,
      guardrailAction: String(r.guardrail_action) as GuardrailAction,
      createdAt: String(r.created_at),
    };
  }

  public findEventByIdempotencyKey(key: string): UsageEvent | null {
    const row = this.db
      .prepare('SELECT * FROM usage_events WHERE idempotency_key = ?')
      .get(key) as Record<string, unknown> | undefined;
    return row ? this.mapUsageEvent(row) : null;
  }

  public insertUsageEvents(events: UsageEvent[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO usage_events (
        id, idempotency_key, customer_id, feature, model_id, provider,
        input_tokens, output_tokens, cached_tokens, tool_calls,
        cogs_usd, credits_burned, latency_ms, routed_from_model_id,
        guardrail_action, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      for (const ev of events) {
        stmt.run(
          ev.id,
          ev.idempotencyKey ?? null,
          ev.customerId,
          ev.feature,
          ev.modelId,
          ev.provider,
          ev.inputTokens,
          ev.outputTokens,
          ev.cachedTokens,
          ev.toolCalls,
          ev.cogsUsd,
          ev.creditsBurned,
          ev.latencyMs,
          ev.routedFromModelId,
          ev.guardrailAction,
          ev.createdAt,
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getStripeSyncLogs(limit = 50): StripeSyncRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM stripe_sync_log ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      idempotencyKey: String(r.idempotency_key),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      syncType: String(r.sync_type) as StripeSyncRecord['syncType'],
      amountUsd: Number(r.amount_usd),
      creditsDelta: Number(r.credits_delta),
      stripeObjectId: String(r.stripe_object_id),
      mode: String(r.mode) as 'live' | 'sandbox',
      status: String(r.status) as StripeSyncRecord['status'],
      payloadJson: String(r.payload_json),
      createdAt: String(r.created_at),
    }));
  }

  public findStripeSyncByKey(idempotencyKey: string): StripeSyncRecord | null {
    const r = this.db
      .prepare('SELECT * FROM stripe_sync_log WHERE idempotency_key = ?')
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      idempotencyKey: String(r.idempotency_key),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      syncType: String(r.sync_type) as StripeSyncRecord['syncType'],
      amountUsd: Number(r.amount_usd),
      creditsDelta: Number(r.credits_delta),
      stripeObjectId: String(r.stripe_object_id),
      mode: String(r.mode) as 'live' | 'sandbox',
      status: String(r.status) as StripeSyncRecord['status'],
      payloadJson: String(r.payload_json),
      createdAt: String(r.created_at),
    };
  }

  public insertStripeSyncLog(record: StripeSyncRecord): void {
    this.db
      .prepare(`
        INSERT INTO stripe_sync_log (
          id, idempotency_key, customer_id, customer_name, sync_type,
          amount_usd, credits_delta, stripe_object_id, mode, status, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.idempotencyKey,
        record.customerId,
        record.customerName,
        record.syncType,
        record.amountUsd,
        record.creditsDelta,
        record.stripeObjectId,
        record.mode,
        record.status,
        record.payloadJson,
        record.createdAt,
      );
  }

  public getGuardrailPolicies(): GuardrailPolicy[] {
    const rows = this.db
      .prepare('SELECT * FROM guardrail_policies ORDER BY id ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      enabled: Number(r.enabled) === 1,
      policyType: String(r.policy_type) as PolicyType,
      planScope: String(r.plan_scope),
      featureScope: String(r.feature_scope),
      thresholdValue: Number(r.threshold_value),
      action: String(r.action) as GuardrailAction,
      fallbackModelId: r.fallback_model_id ? String(r.fallback_model_id) : null,
      triggerCount: Number(r.trigger_count),
      estimatedSavedUsd: Number(r.estimated_saved_usd),
    }));
  }

  public upsertGuardrailPolicy(p: GuardrailPolicy): void {
    this.db
      .prepare(`
        INSERT INTO guardrail_policies (
          id, name, description, enabled, policy_type, plan_scope,
          feature_scope, threshold_value, action, fallback_model_id,
          trigger_count, estimated_saved_usd
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          enabled = excluded.enabled,
          policy_type = excluded.policy_type,
          plan_scope = excluded.plan_scope,
          feature_scope = excluded.feature_scope,
          threshold_value = excluded.threshold_value,
          action = excluded.action,
          fallback_model_id = excluded.fallback_model_id,
          trigger_count = excluded.trigger_count,
          estimated_saved_usd = excluded.estimated_saved_usd
      `)
      .run(
        p.id,
        p.name,
        p.description,
        p.enabled ? 1 : 0,
        p.policyType,
        p.planScope,
        p.featureScope,
        p.thresholdValue,
        p.action,
        p.fallbackModelId,
        p.triggerCount,
        p.estimatedSavedUsd,
      );
  }

  public deleteGuardrailPolicy(id: string): boolean {
    const res = this.db.prepare('DELETE FROM guardrail_policies WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public recordPolicyTrigger(policyId: string, savedUsd: number): void {
    this.db
      .prepare(`
        UPDATE guardrail_policies
        SET trigger_count = trigger_count + 1,
            estimated_saved_usd = ROUND(estimated_saved_usd + ?, 4)
        WHERE id = ?
      `)
      .run(Math.max(0, savedUsd), policyId);
  }

  public getReplayScenarios(): ReplayScenario[] {
    const rows = this.db
      .prepare('SELECT * FROM replay_scenarios ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      notes: String(r.notes),
      config: JSON.parse(String(r.config_json)),
      summary: JSON.parse(String(r.summary_json)),
      createdAt: String(r.created_at),
    }));
  }

  public saveReplayScenario(scenario: ReplayScenario): void {
    this.db
      .prepare(`
        INSERT INTO replay_scenarios (id, name, notes, config_json, summary_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        scenario.id,
        scenario.name,
        scenario.notes,
        JSON.stringify(scenario.config),
        JSON.stringify(scenario.summary),
        scenario.createdAt,
      );
  }

  public deleteReplayScenario(id: string): boolean {
    const res = this.db.prepare('DELETE FROM replay_scenarios WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
