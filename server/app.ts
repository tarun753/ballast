import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { BallastDB } from './db.ts';
import { seedDatabase } from './seed.ts';
import { processStripeWebhook, syncPendingOveragesToStripe } from './stripe-sync.ts';
import {
  notifySlackIfConfigured,
  requireApiKeyIfConfigured,
  verifyStripeWebhookSignature,
} from './security.ts';
import type {
  FeatureKey,
  GuardrailAction,
  GuardrailPolicy,
  ModelRate,
  PricingPlan,
  SimulationConfig,
  UsageEvent,
} from '../shared/types.ts';
import {
  buildInvoicePreview,
  buildPortfolioOverview,
  computeCustomerEconomics,
  computeEventCogsUsd,
  evaluateGuardrails,
  roundMoney,
  runPricingSimulation,
} from '../shared/engine.ts';

const FEATURE_KEYS = [
  'agent_workflow',
  'deep_research',
  'code_review',
  'doc_extract',
  'chat_assist',
] as const;

const AuthorizeSchema = z.object({
  customerId: z.string().min(1),
  feature: z.enum(FEATURE_KEYS),
  requestedModelId: z.string().min(1),
  estimatedInputTokens: z.number().int().min(0).max(10_000_000),
  estimatedOutputTokens: z.number().int().min(0).max(2_000_000),
  estimatedToolCalls: z.number().int().min(0).max(500).optional().default(0),
});

const IngestEventSchema = z.object({
  idempotencyKey: z.string().min(4).max(160).optional(),
  customerId: z.string().min(1),
  feature: z.enum(FEATURE_KEYS),
  modelId: z.string().min(1),
  inputTokens: z.number().int().min(0).max(10_000_000),
  outputTokens: z.number().int().min(0).max(2_000_000),
  cachedTokens: z.number().int().min(0).max(10_000_000).optional().default(0),
  toolCalls: z.number().int().min(0).max(500).optional().default(0),
  latencyMs: z.number().int().min(0).max(300_000).optional().default(680),
  enforceGuardrails: z.boolean().optional().default(true),
  createdAt: z.string().optional(),
});

const SimulationConfigSchema = z.object({
  planOverrides: z
    .record(
      z.string(),
      z.object({
        monthlyBaseUsd: z.number().min(0).max(100_000).optional(),
        includedCredits: z.number().int().min(0).max(50_000_000).optional(),
        overagePer1kCreditsUsd: z.number().min(0).max(5000).optional(),
        perSeatUsd: z.number().min(0).max(2000).optional(),
      }),
    )
    .default({}),
  creditWeightMultipliers: z.record(z.string(), z.number().min(0.1).max(10)).default({}),
  routingRules: z
    .array(
      z.object({
        fromModelId: z.string().min(1),
        toModelId: z.string().min(1),
        shiftPct: z.number().min(0).max(100),
        featureScope: z.union([z.literal('all'), z.enum(FEATURE_KEYS)]),
      }),
    )
    .default([]),
  promptCacheLiftPct: z.number().min(0).max(70).default(0),
  enforceMarginFloorPct: z.number().min(0).max(95).nullable().default(null),
});

const PolicySchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(2).max(120),
  description: z.string().max(400).default(''),
  enabled: z.boolean().default(true),
  policyType: z.enum(['margin_floor', 'runaway_cost', 'credit_exhaustion', 'model_budget']),
  planScope: z.string().min(1).default('all'),
  featureScope: z.string().min(1).default('all'),
  thresholdValue: z.number().min(0).max(1_000_000),
  action: z.enum(['downgrade_model', 'throttle', 'block_and_topup', 'alert_only']),
  fallbackModelId: z.string().nullable().optional().default(null),
});

const ModelRateUpdateSchema = z.object({
  inputPer1M: z.number().min(0).max(500),
  outputPer1M: z.number().min(0).max(1000),
  cachedInputPer1M: z.number().min(0).max(500),
  perCallFee: z.number().min(0).max(100).optional(),
  fallbackModelId: z.string().nullable().optional(),
});

const CustomerUpdateSchema = z.object({
  planId: z.string().min(1).optional(),
  seats: z.number().int().min(1).max(5000).optional(),
  customDiscountPct: z.number().min(0).max(80).optional(),
  addCreditGrant: z.number().int().min(-500_000).max(5_000_000).optional(),
  status: z.enum(['active', 'at_risk', 'throttled']).optional(),
});

function parseCsvRows(csvText: string): Record<string, string>[] {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return [];

  const splitLine = (line: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const headers = splitLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, '_'));
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = splitLine(lines[i]);
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = vals[idx] ?? '';
    });
    rows.push(rec);
  }
  return rows;
}

export function createApp(db: BallastDB, distDir?: string): express.Express {
  const app = express();
  app.use(cors());
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use('/api/v1', requireApiKeyIfConfigured);

  const loadMaps = () => {
    const plansArr = db.getPricingPlans();
    const modelsArr = db.getModelRates();
    const customersArr = db.getCustomers();
    const policiesArr = db.getGuardrailPolicies();
    return {
      plansArr,
      modelsArr,
      customersArr,
      policiesArr,
      plansMap: new Map(plansArr.map((p) => [p.id, p])),
      modelsMap: new Map(modelsArr.map((m) => [m.id, m])),
    };
  };

  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'ballast-ledger-engine',
      timestamp: new Date().toISOString(),
    });
  });

  // Portfolio overview (computed live from SQLite double-entry ledger)
  app.get('/api/v1/overview', (_req, res) => {
    const { plansMap, modelsMap, customersArr, policiesArr } = loadMaps();
    const events = db.getUsageEvents();
    const overview = buildPortfolioOverview(
      customersArr,
      plansMap,
      modelsMap,
      events,
      policiesArr,
    );
    res.json(overview);
  });

  // Reference metadata: plans, model rates, guardrails, saved scenarios
  app.get('/api/v1/plans', (_req, res) => {
    res.json({ plans: db.getPricingPlans() });
  });

  app.get('/api/v1/models', (_req, res) => {
    res.json({ models: db.getModelRates() });
  });

  app.patch('/api/v1/models/:id', (req, res) => {
    const existing = db.getModelRates().find((m) => m.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Model rate not found' });
      return;
    }
    const parsed = ModelRateUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid model rate update', details: parsed.error.flatten() });
      return;
    }
    const updated: ModelRate = {
      ...existing,
      inputPer1M: parsed.data.inputPer1M,
      outputPer1M: parsed.data.outputPer1M,
      cachedInputPer1M: parsed.data.cachedInputPer1M,
      perCallFee: parsed.data.perCallFee ?? existing.perCallFee,
      fallbackModelId:
        parsed.data.fallbackModelId !== undefined
          ? parsed.data.fallbackModelId
          : existing.fallbackModelId,
    };
    db.upsertModelRate(updated);
    res.json({ model: updated });
  });

  // Customer detail: unit economics + recent double-entry ledger events + live invoice preview
  app.get('/api/v1/customers/:id', (req, res) => {
    const customer = db.getCustomerById(req.params.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    const { plansMap } = loadMaps();
    const plan = plansMap.get(customer.planId);
    if (!plan) {
      res.status(500).json({ error: 'Customer pricing plan missing' });
      return;
    }
    const allCustEvents = db.getUsageEvents(customer.id);
    const economics = computeCustomerEconomics(customer, plan, allCustEvents);
    const invoice = buildInvoicePreview(economics, plan);
    res.json({
      economics,
      invoice,
      recentEvents: allCustEvents.slice(0, 60),
    });
  });

  app.patch('/api/v1/customers/:id', (req, res) => {
    const customer = db.getCustomerById(req.params.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    const parsed = CustomerUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid customer update', details: parsed.error.flatten() });
      return;
    }
    if (parsed.data.planId) {
      const planExists = db.getPricingPlans().some((p) => p.id === parsed.data.planId);
      if (!planExists) {
        res.status(400).json({ error: 'Unknown planId' });
        return;
      }
    }
    const updated = {
      ...customer,
      planId: parsed.data.planId ?? customer.planId,
      seats: parsed.data.seats ?? customer.seats,
      customDiscountPct: parsed.data.customDiscountPct ?? customer.customDiscountPct,
      creditGrants: Math.max(0, customer.creditGrants + (parsed.data.addCreditGrant ?? 0)),
      status: parsed.data.status ?? customer.status,
    };
    db.upsertCustomer(updated);
    const plansMap = new Map(db.getPricingPlans().map((p) => [p.id, p]));
    const events = db.getUsageEvents(updated.id);
    const economics = computeCustomerEconomics(updated, plansMap.get(updated.planId)!, events);
    const invoice = buildInvoicePreview(economics, plansMap.get(updated.planId)!);
    res.json({ customer: updated, economics, invoice });
  });

  // Pre-flight Runtime Guardrail Authorization API (<10ms target)
  app.post('/api/v1/authorize', (req, res) => {
    const parsed = AuthorizeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid authorize payload', details: parsed.error.flatten() });
      return;
    }
    const customer = db.getCustomerById(parsed.data.customerId);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    const { plansMap, modelsMap, policiesArr } = loadMaps();
    const plan = plansMap.get(customer.planId)!;
    const custEvents = db.getUsageEvents(customer.id);
    const econ = computeCustomerEconomics(customer, plan, custEvents);
    const decision = evaluateGuardrails(parsed.data, econ, plan, modelsMap, policiesArr);
    res.json(decision);
  });

  // Live Double-Entry Event Ingestion (optionally enforces guardrails & logs savings!)
  app.post('/api/v1/events', (req, res) => {
    const parsed = IngestEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid usage event', details: parsed.error.flatten() });
      return;
    }
    const customer = db.getCustomerById(parsed.data.customerId);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    // Idempotency protection: header or body idempotencyKey prevents double-billing on retries
    const idemKey =
      parsed.data.idempotencyKey ??
      (typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim()
        : undefined);

    if (idemKey) {
      const existingEvent = db.findEventByIdempotencyKey(idemKey);
      if (existingEvent) {
        const { plansMap } = loadMaps();
        const plan = plansMap.get(customer.planId)!;
        const econ = computeCustomerEconomics(customer, plan, db.getUsageEvents(customer.id));
        res.status(200).json({
          idempotentReplay: true,
          event: existingEvent,
          guardrailDecision: null,
          customerEconomics: econ,
        });
        return;
      }
    }

    const { plansMap, modelsMap, policiesArr } = loadMaps();
    const plan = plansMap.get(customer.planId)!;
    const requestedModel = modelsMap.get(parsed.data.modelId);
    if (!requestedModel) {
      res.status(400).json({ error: `Unknown modelId: ${parsed.data.modelId}` });
      return;
    }

    const existingEvents = db.getUsageEvents(customer.id);
    const econBefore = computeCustomerEconomics(customer, plan, existingEvents);

    let effectiveModelId = requestedModel.id;
    let routedFromModelId: string | null = null;
    let guardrailAction: GuardrailAction = 'allow';
    let guardrailDecision = null;

    if (parsed.data.enforceGuardrails) {
      guardrailDecision = evaluateGuardrails(
        {
          customerId: customer.id,
          feature: parsed.data.feature,
          requestedModelId: requestedModel.id,
          estimatedInputTokens: parsed.data.inputTokens,
          estimatedOutputTokens: parsed.data.outputTokens,
          estimatedToolCalls: parsed.data.toolCalls,
        },
        econBefore,
        plan,
        modelsMap,
        policiesArr,
      );
      guardrailAction = guardrailDecision.decision;
      if (guardrailDecision.triggeredPolicyId) {
        const saved = Math.max(
          0,
          guardrailDecision.estimatedCallCogsUsd - guardrailDecision.effectiveCallCogsUsd,
        );
        db.recordPolicyTrigger(guardrailDecision.triggeredPolicyId, saved);
        if (saved >= 0.5 && guardrailAction !== 'allow') {
          void notifySlackIfConfigured({
            customerName: customer.name,
            policyName: guardrailDecision.triggeredPolicyName ?? guardrailDecision.triggeredPolicyId,
            action: guardrailAction,
            requestedModelId: requestedModel.id,
            effectiveModelId: guardrailDecision.effectiveModelId,
            savedUsd: saved,
            customerMarginPct: econBefore.grossMarginPct,
          });
        }
      }
      if (guardrailAction === 'downgrade_model' && guardrailDecision.effectiveModelId !== requestedModel.id) {
        routedFromModelId = requestedModel.id;
        effectiveModelId = guardrailDecision.effectiveModelId;
      }
    }

    const effectiveModel = modelsMap.get(effectiveModelId) ?? requestedModel;
    const cogsUsd =
      guardrailAction === 'block_and_topup'
        ? 0
        : computeEventCogsUsd(
            effectiveModel,
            parsed.data.inputTokens,
            parsed.data.outputTokens,
            parsed.data.cachedTokens,
            parsed.data.toolCalls,
          );
    const creditsBurned =
      guardrailAction === 'block_and_topup' ? 0 : (plan.creditWeights[parsed.data.feature] ?? 5);

    const newEvent: UsageEvent = {
      id: `evt_${crypto.randomBytes(6).toString('hex')}`,
      idempotencyKey: idemKey ?? null,
      customerId: customer.id,
      feature: parsed.data.feature,
      modelId: effectiveModel.id,
      provider: effectiveModel.provider,
      inputTokens: parsed.data.inputTokens,
      outputTokens: parsed.data.outputTokens,
      cachedTokens: Math.min(parsed.data.cachedTokens, parsed.data.inputTokens),
      toolCalls: parsed.data.toolCalls,
      cogsUsd,
      creditsBurned,
      latencyMs: parsed.data.latencyMs,
      routedFromModelId,
      guardrailAction,
      createdAt: parsed.data.createdAt ?? new Date().toISOString(),
    };

    db.insertUsageEvents([newEvent]);
    const econAfter = computeCustomerEconomics(customer, plan, [newEvent, ...existingEvents]);

    res.status(201).json({
      idempotentReplay: false,
      event: newEvent,
      guardrailDecision,
      customerEconomics: econAfter,
    });
  });

  // Stress-test: simulate a runaway autonomous agent burst (10 calls) to prove guardrail protection live
  app.post('/api/v1/events/simulate-burst', (req, res) => {
    const schema = z.object({
      customerId: z.string().min(1),
      feature: z.enum(FEATURE_KEYS).default('agent_workflow'),
      modelId: z.string().min(1).default('claude-opus-4-1'),
      count: z.number().int().min(1).max(30).default(8),
      enforceGuardrails: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid burst payload', details: parsed.error.flatten() });
      return;
    }
    const customer = db.getCustomerById(parsed.data.customerId);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }
    const { plansMap, modelsMap, policiesArr } = loadMaps();
    const plan = plansMap.get(customer.planId)!;
    const requestedModel = modelsMap.get(parsed.data.modelId);
    if (!requestedModel) {
      res.status(400).json({ error: 'Unknown modelId' });
      return;
    }

    const runningEvents = db.getUsageEvents(customer.id);
    const created: UsageEvent[] = [];
    let blockedCount = 0;
    let downgradedCount = 0;
    let totalSavedUsd = 0;

    for (let i = 0; i < parsed.data.count; i++) {
      const econNow = computeCustomerEconomics(customer, plan, runningEvents);
      const inputTokens = 85_000 + i * 9_500;
      const outputTokens = 9_500 + i * 1_100;
      const toolCalls = 4 + (i % 4);
      const rawCogs = computeEventCogsUsd(requestedModel, inputTokens, outputTokens, 4_000, toolCalls);

      let action: GuardrailAction = 'allow';
      let effModel = requestedModel;
      let routedFrom: string | null = null;

      if (parsed.data.enforceGuardrails) {
        const dec = evaluateGuardrails(
          {
            customerId: customer.id,
            feature: parsed.data.feature,
            requestedModelId: requestedModel.id,
            estimatedInputTokens: inputTokens,
            estimatedOutputTokens: outputTokens,
            estimatedToolCalls: toolCalls,
          },
          econNow,
          plan,
          modelsMap,
          policiesArr,
        );
        action = dec.decision;
        if (dec.triggeredPolicyId) {
          const saved = Math.max(0, dec.estimatedCallCogsUsd - dec.effectiveCallCogsUsd);
          totalSavedUsd += saved;
          db.recordPolicyTrigger(dec.triggeredPolicyId, saved);
        }
        if (action === 'downgrade_model' && dec.effectiveModelId !== requestedModel.id) {
          routedFrom = requestedModel.id;
          effModel = modelsMap.get(dec.effectiveModelId) ?? requestedModel;
          downgradedCount += 1;
        } else if (action === 'block_and_topup') {
          blockedCount += 1;
        }
      }

      const cogsUsd =
        action === 'block_and_topup'
          ? 0
          : computeEventCogsUsd(effModel, inputTokens, outputTokens, 4_000, toolCalls);
      const creditsBurned =
        action === 'block_and_topup' ? 0 : (plan.creditWeights[parsed.data.feature] ?? 18);

      const ev: UsageEvent = {
        id: `evt_burst_${crypto.randomBytes(5).toString('hex')}`,
        customerId: customer.id,
        feature: parsed.data.feature,
        modelId: effModel.id,
        provider: effModel.provider,
        inputTokens,
        outputTokens,
        cachedTokens: 4_000,
        toolCalls,
        cogsUsd,
        creditsBurned,
        latencyMs: 920 + i * 85,
        routedFromModelId: routedFrom,
        guardrailAction: action,
        createdAt: new Date(Date.now() + i * 1000).toISOString(),
      };
      created.push(ev);
      runningEvents.unshift(ev);
      if (action === 'allow' && rawCogs > 0) {
        // nothing saved
      }
    }

    db.insertUsageEvents(created);
    const finalEcon = computeCustomerEconomics(customer, plan, runningEvents);

    res.status(201).json({
      ingestedCount: created.length,
      downgradedCount,
      blockedCount,
      estimatedSavedUsd: roundMoney(totalSavedUsd),
      events: created,
      customerEconomics: finalEcon,
    });
  });

  // Real CSV Ingestion (supports dry-run preview & live commit into SQLite)
  app.post('/api/v1/ingest/csv', (req, res) => {
    const schema = z.object({
      csv: z.string().min(10),
      commit: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'CSV payload is required' });
      return;
    }

    const rows = parseCsvRows(parsed.data.csv);
    if (rows.length === 0) {
      res.status(400).json({ error: 'No data rows found in CSV. Include header row plus at least one usage row.' });
      return;
    }

    const { plansMap, modelsMap, customersArr } = loadMaps();
    const customerById = new Map(customersArr.map((c) => [c.id, c]));
    const customerByName = new Map(customersArr.map((c) => [c.name.toLowerCase(), c]));

    const validEvents: UsageEvent[] = [];
    const errors: { row: number; reason: string }[] = [];

    rows.forEach((row, idx) => {
      const rowNum = idx + 2;
      const custKey = row.customer_id || row.customer || row.account || '';
      const customer =
        customerById.get(custKey) ?? customerByName.get(custKey.toLowerCase());
      if (!customer) {
        errors.push({ row: rowNum, reason: `Unknown customer "${custKey}"` });
        return;
      }

      const rawModel = (row.model_id || row.model || '').trim();
      const rate = modelsMap.get(rawModel);
      if (!rate) {
        errors.push({ row: rowNum, reason: `Unknown model "${rawModel}"` });
        return;
      }

      const rawFeature = (row.feature || 'agent_workflow').trim() as FeatureKey;
      const feature: FeatureKey = FEATURE_KEYS.includes(rawFeature)
        ? rawFeature
        : 'agent_workflow';

      const inputTokens = Math.max(0, Number.parseInt(row.input_tokens || '0', 10) || 0);
      const outputTokens = Math.max(0, Number.parseInt(row.output_tokens || '0', 10) || 0);
      const cachedTokens = Math.max(0, Number.parseInt(row.cached_tokens || '0', 10) || 0);
      const toolCalls = Math.max(0, Number.parseInt(row.tool_calls || '0', 10) || 0);
      const plan = plansMap.get(customer.planId)!;

      const cogsUsd = computeEventCogsUsd(rate, inputTokens, outputTokens, cachedTokens, toolCalls);
      const creditsBurned = plan.creditWeights[feature] ?? 5;
      const createdAt =
        row.timestamp && !Number.isNaN(Date.parse(row.timestamp))
          ? new Date(row.timestamp).toISOString()
          : new Date().toISOString();

      validEvents.push({
        id: `evt_csv_${crypto.randomBytes(5).toString('hex')}`,
        customerId: customer.id,
        feature,
        modelId: rate.id,
        provider: rate.provider,
        inputTokens,
        outputTokens,
        cachedTokens: Math.min(cachedTokens, inputTokens),
        toolCalls,
        cogsUsd,
        creditsBurned,
        latencyMs: Math.max(0, Number.parseInt(row.latency_ms || '750', 10) || 750),
        routedFromModelId: null,
        guardrailAction: 'allow',
        createdAt,
      });
    });

    if (parsed.data.commit && validEvents.length > 0) {
      db.insertUsageEvents(validEvents);
    }

    const totalCogsUsd = roundMoney(validEvents.reduce((s, e) => s + e.cogsUsd, 0));
    const totalCredits = Math.round(validEvents.reduce((s, e) => s + e.creditsBurned, 0));

    res.json({
      committed: parsed.data.commit,
      parsedCount: validEvents.length,
      errorCount: errors.length,
      totalCogsUsd,
      totalCredits,
      errors: errors.slice(0, 20),
      preview: validEvents.slice(0, 15),
    });
  });

  // Pricing & Model-Routing Replayer Engine
  app.post('/api/v1/simulate', (req, res) => {
    const parsed = SimulationConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulation config', details: parsed.error.flatten() });
      return;
    }
    const { plansMap, modelsMap, customersArr } = loadMaps();
    const events = db.getUsageEvents();
    const result = runPricingSimulation(
      customersArr,
      plansMap,
      modelsMap,
      events,
      parsed.data as SimulationConfig,
    );
    res.json(result);
  });

  // Apply winning Replayer plan overrides & credit weights directly into production SQLite plans!
  app.post('/api/v1/plans/apply-simulation', (req, res) => {
    const parsed = SimulationConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid simulation config', details: parsed.error.flatten() });
      return;
    }
    const plans = db.getPricingPlans();
    const updatedPlans: PricingPlan[] = [];

    for (const p of plans) {
      const ov = parsed.data.planOverrides[p.id];
      const newWeights = { ...p.creditWeights };
      for (const f of FEATURE_KEYS) {
        const mult = parsed.data.creditWeightMultipliers[f];
        if (typeof mult === 'number' && mult > 0) {
          newWeights[f] = Math.max(1, Math.round(p.creditWeights[f] * mult));
        }
      }
      const next: PricingPlan = {
        ...p,
        monthlyBaseUsd: ov?.monthlyBaseUsd ?? p.monthlyBaseUsd,
        includedCredits: ov?.includedCredits ?? p.includedCredits,
        overagePer1kCreditsUsd: ov?.overagePer1kCreditsUsd ?? p.overagePer1kCreditsUsd,
        perSeatUsd: ov?.perSeatUsd ?? p.perSeatUsd,
        creditWeights: newWeights,
        defaultMarginFloorPct:
          parsed.data.enforceMarginFloorPct ?? p.defaultMarginFloorPct,
      };
      db.upsertPricingPlan(next);
      updatedPlans.push(next);
    }

    res.json({ applied: true, plans: updatedPlans });
  });

  // Saved Replay Scenarios CRUD
  app.get('/api/v1/scenarios', (_req, res) => {
    res.json({ scenarios: db.getReplayScenarios() });
  });

  app.post('/api/v1/scenarios', (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(120),
      notes: z.string().max(400).default(''),
      config: SimulationConfigSchema,
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid scenario payload', details: parsed.error.flatten() });
      return;
    }
    const { plansMap, modelsMap, customersArr } = loadMaps();
    const events = db.getUsageEvents();
    const sim = runPricingSimulation(
      customersArr,
      plansMap,
      modelsMap,
      events,
      parsed.data.config as SimulationConfig,
    );
    const scenario = {
      id: `scen_${crypto.randomBytes(5).toString('hex')}`,
      name: parsed.data.name,
      notes: parsed.data.notes,
      config: parsed.data.config as SimulationConfig,
      summary: sim.summary,
      createdAt: new Date().toISOString(),
    };
    db.saveReplayScenario(scenario);
    res.status(201).json({ scenario });
  });

  app.delete('/api/v1/scenarios/:id', (req, res) => {
    const deleted = db.deleteReplayScenario(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Scenario not found' });
      return;
    }
    res.json({ deleted: true });
  });

  // Guardrail Policies CRUD
  app.get('/api/v1/guardrails', (_req, res) => {
    res.json({ policies: db.getGuardrailPolicies() });
  });

  app.post('/api/v1/guardrails', (req, res) => {
    const parsed = PolicySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid policy', details: parsed.error.flatten() });
      return;
    }
    const policy: GuardrailPolicy = {
      id: parsed.data.id ?? `pol_${crypto.randomBytes(4).toString('hex')}`,
      name: parsed.data.name,
      description: parsed.data.description,
      enabled: parsed.data.enabled,
      policyType: parsed.data.policyType,
      planScope: parsed.data.planScope,
      featureScope: parsed.data.featureScope,
      thresholdValue: parsed.data.thresholdValue,
      action: parsed.data.action,
      fallbackModelId: parsed.data.fallbackModelId ?? null,
      triggerCount: 0,
      estimatedSavedUsd: 0,
    };
    db.upsertGuardrailPolicy(policy);
    res.status(201).json({ policy });
  });

  app.patch('/api/v1/guardrails/:id', (req, res) => {
    const existing = db.getGuardrailPolicies().find((p) => p.id === req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Guardrail policy not found' });
      return;
    }
    const patchSchema = PolicySchema.partial();
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid policy patch', details: parsed.error.flatten() });
      return;
    }
    const updated: GuardrailPolicy = {
      ...existing,
      ...parsed.data,
      id: existing.id,
      fallbackModelId:
        parsed.data.fallbackModelId !== undefined
          ? parsed.data.fallbackModelId
          : existing.fallbackModelId,
    };
    db.upsertGuardrailPolicy(updated);
    res.json({ policy: updated });
  });

  app.delete('/api/v1/guardrails/:id', (req, res) => {
    const deleted = db.deleteGuardrailPolicy(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Guardrail policy not found' });
      return;
    }
    res.json({ deleted: true });
  });

  // Real File Exports: Customer Unit-Economics CSV & CFO Board Pack JSON
  app.get('/api/v1/export/customers.csv', (_req, res) => {
    const { plansMap, modelsMap, customersArr, policiesArr } = loadMaps();
    const overview = buildPortfolioOverview(
      customersArr,
      plansMap,
      modelsMap,
      db.getUsageEvents(),
      policiesArr,
    );
    const header = [
      'customer_id',
      'customer_name',
      'segment',
      'plan',
      'seats',
      'discount_pct',
      'recognized_revenue_usd',
      'ai_cogs_usd',
      'gross_profit_usd',
      'gross_margin_pct',
      'margin_band',
      'credits_burned',
      'credits_remaining',
      'cogs_per_1k_credits_usd',
      'top_cost_model',
      'top_cost_feature',
    ].join(',');
    const lines = overview.customers.map((c) =>
      [
        c.customer.id,
        `"${c.customer.name.replace(/"/g, '""')}"`,
        c.customer.segment,
        c.planName,
        c.customer.seats,
        c.customer.customDiscountPct,
        c.recognizedRevenueUsd.toFixed(2),
        c.totalCogsUsd.toFixed(2),
        c.grossProfitUsd.toFixed(2),
        c.grossMarginPct.toFixed(1),
        c.statusBand,
        c.creditsBurned,
        c.creditsRemaining,
        c.cogsPer1kCreditsUsd.toFixed(2),
        c.topCostModel ?? '',
        c.topCostFeature ?? '',
      ].join(','),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ballast-unit-economics.csv"');
    res.send([header, ...lines].join('\n'));
  });

  app.get('/api/v1/export/board-pack.json', (_req, res) => {
    const { plansArr, plansMap, modelsArr, modelsMap, customersArr, policiesArr } = loadMaps();
    const overview = buildPortfolioOverview(
      customersArr,
      plansMap,
      modelsMap,
      db.getUsageEvents(),
      policiesArr,
    );
    const invoices = overview.customers.map((ce) =>
      buildInvoicePreview(ce, plansMap.get(ce.customer.planId)!),
    );
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ballast-board-pack.json"');
    res.json({
      exportedAt: new Date().toISOString(),
      ledgerEngine: 'Ballast v1.0',
      summary: {
        totalMrrUsd: overview.totalMrrUsd,
        totalCogsUsd: overview.totalCogsUsd,
        totalGrossProfitUsd: overview.totalGrossProfitUsd,
        portfolioGrossMarginPct: overview.portfolioGrossMarginPct,
        underwaterAccounts: overview.underwaterAccountCount,
        underwaterBurnUsd: overview.underwaterBurnUsd,
      },
      plans: plansArr,
      models: modelsArr,
      guardrails: policiesArr,
      invoices,
    });
  });

  // Stripe Idempotent Overage Sync & Webhook Reconciliation
  app.get('/api/v1/stripe/sync-log', (_req, res) => {
    res.json({
      mode: process.env.STRIPE_SECRET_KEY ? 'live' : 'sandbox',
      records: db.getStripeSyncLogs(50),
    });
  });

  app.post('/api/v1/stripe/sync', async (req, res) => {
    try {
      const includeZeroOverageBase = Boolean(req.body?.includeCycleBase);
      const result = await syncPendingOveragesToStripe(db, { includeZeroOverageBase });
      res.json(result);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  app.post('/api/v1/webhooks/stripe', (req, res) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (webhookSecret) {
      const rawBody =
        (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body);
      const check = verifyStripeWebhookSignature(
        rawBody,
        req.headers['stripe-signature'] as string | undefined,
        webhookSecret,
      );
      if (!check.valid) {
        res.status(400).json({ error: check.reason ?? 'Invalid Stripe webhook signature' });
        return;
      }
    }

    const schema = z.object({
      id: z.string().min(4),
      type: z.enum(['checkout.session.completed', 'invoice.paid']),
      customerId: z.string().min(1),
      amountUsd: z.number().min(0).max(1_000_000),
      creditsPurchased: z.number().int().min(0).max(50_000_000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Stripe webhook event', details: parsed.error.flatten() });
      return;
    }
    try {
      const result = processStripeWebhook(db, parsed.data);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  // Reset demo dataset cleanly
  app.post('/api/v1/reset', (_req, res) => {
    seedDatabase(db);
    res.json({ reset: true });
  });

  // Serve built frontend in production mode
  if (distDir && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}
