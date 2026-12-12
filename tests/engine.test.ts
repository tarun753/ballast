import { describe, expect, it } from 'vitest';
import {
  computeCustomerEconomics,
  computeEventCogsUsd,
  evaluateGuardrails,
  runPricingSimulation,
} from '../shared/engine.ts';
import { DEFAULT_GUARDRAIL_POLICIES, DEFAULT_MODEL_RATES, DEFAULT_PRICING_PLANS, seedDatabase } from '../server/seed.ts';
import { BallastDB } from '../server/db.ts';
import type { Customer, UsageEvent } from '../shared/types.ts';

describe('Ballast Double-Entry Margin Engine', () => {
  const modelsMap = new Map(DEFAULT_MODEL_RATES.map((m) => [m.id, m]));
  const plansMap = new Map(DEFAULT_PRICING_PLANS.map((p) => [p.id, p]));

  it('computes exact provider COGS with cached input tokens and tool calls', () => {
    const opus = modelsMap.get('claude-opus-5-5')!;
    // 100k input, 40k cached -> 60k uncached @ $4/1M ($0.24) + 40k cached @ $0.20/1M ($0.008)
    // + 10k output @ $20/1M ($0.20) + 5 tool calls @ $0.008 ($0.04) = $0.488
    const cogs = computeEventCogsUsd(opus, 100_000, 10_000, 40_000, 5);
    expect(cogs).toBeCloseTo(0.488, 5);
  });

  it('applies Haiku 5.5 long-prompt pricing only above 100k input tokens', () => {
    const haiku = modelsMap.get('claude-haiku-5-5')!;
    expect(computeEventCogsUsd(haiku, 100_000, 10_000, 0, 0)).toBeCloseTo(0.015, 6);
    expect(computeEventCogsUsd(haiku, 200_000, 10_000, 0, 0)).toBeCloseTo(0.125, 6);
  });

  it('clamps cached tokens so they never exceed total input tokens', () => {
    const sonnet = modelsMap.get('claude-sonnet-5-5')!;
    const cogs = computeEventCogsUsd(sonnet, 50_000, 0, 999_999, 0);
    expect(cogs).toBeCloseTo((50_000 / 1_000_000) * sonnet.cachedInputPer1M, 6);
  });

  it('calculates hybrid base + seat + overage revenue and detects underwater accounts', () => {
    const starter = plansMap.get('starter')!;
    const customer: Customer = {
      id: 'cust_test',
      name: 'Test Heavy Agent',
      domain: 'test.ai',
      segment: 'Startup',
      planId: 'starter',
      seats: 2,
      customDiscountPct: 0,
      creditGrants: 0,
      status: 'active',
      billingCycleStart: '2026-11-10T00:00:00Z',
      createdAt: '2026-10-01T00:00:00Z',
    };
    // Base $149 + 2 * $15 seats = $179. Included credits: 5,000.
    // Burn 6,000 credits -> 1,000 overage @ $18 = $18 -> Total rev = $197.
    // COGS = $320 -> Gross profit -$123 -> underwater!
    const events: UsageEvent[] = Array.from({ length: 100 }, (_, i) => ({
      id: `e_${i}`,
      customerId: 'cust_test',
      feature: 'agent_workflow',
      modelId: 'claude-opus-5-5',
      provider: 'anthropic',
      inputTokens: 100_000,
      outputTokens: 10_000,
      cachedTokens: 0,
      toolCalls: 0,
      cogsUsd: 3.2,
      creditsBurned: 60,
      latencyMs: 500,
      routedFromModelId: null,
      guardrailAction: 'allow',
      createdAt: '2026-12-01T10:00:00Z',
    }));

    const econ = computeCustomerEconomics(customer, starter, events);
    expect(econ.recognizedRevenueUsd).toBe(197);
    expect(econ.totalCogsUsd).toBe(320);
    expect(econ.grossProfitUsd).toBe(-123);
    expect(econ.statusBand).toBe('underwater');
    expect(econ.creditUtilizationPct).toBe(120);
  });

  it('replays historical events and lifts gross margin with routing + caching', () => {
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const result = runPricingSimulation(
      db.getCustomers(),
      plansMap,
      modelsMap,
      db.getUsageEvents(),
      {
        planOverrides: {},
        creditWeightMultipliers: {},
        routingRules: [
          {
            fromModelId: 'claude-opus-5-5',
            toModelId: 'claude-sonnet-5-5',
            shiftPct: 80,
            featureScope: 'all',
          },
        ],
        promptCacheLiftPct: 40,
        enforceMarginFloorPct: 50,
      },
    );

    expect(result.summary.eventsReplayed).toBeGreaterThan(2000);
    expect(result.summary.cogsSavedUsd).toBeGreaterThan(2500);
    expect(result.summary.afterGrossMarginPct).toBeGreaterThan(
      result.summary.beforeGrossMarginPct + 10,
    );
    expect(result.summary.afterUnderwaterCount).toBeLessThan(result.summary.beforeUnderwaterCount);
  });

  it('enforces guardrail priority order (runaway_cost before margin_floor)', () => {
    const db = new BallastDB(':memory:');
    seedDatabase(db);
    const meridian = db.getCustomerById('cust_meridian')!;
    const plan = plansMap.get(meridian.planId)!;
    const econ = computeCustomerEconomics(meridian, plan, db.getUsageEvents(meridian.id));

    // Massive agent_workflow call -> estimated COGS > $1.80 -> trips pol_runaway_agent first
    const decision = evaluateGuardrails(
      {
        customerId: meridian.id,
        feature: 'agent_workflow',
        requestedModelId: 'gpt-6.3-astra',
        estimatedInputTokens: 200_000,
        estimatedOutputTokens: 30_000,
        estimatedToolCalls: 8,
      },
      econ,
      plan,
      modelsMap,
      DEFAULT_GUARDRAIL_POLICIES,
    );

    expect(decision.decision).toBe('downgrade_model');
    expect(decision.triggeredPolicyId).toBe('pol_runaway_agent');
    expect(decision.effectiveModelId).toBe('claude-haiku-5-5');
    expect(decision.effectiveCallCogsUsd).toBeLessThan(decision.estimatedCallCogsUsd);
  });
});
