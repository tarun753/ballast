import type {
  AuthorizeRequest,
  AuthorizeResponse,
  BreakdownRow,
  Customer,
  CustomerEconomics,
  CustomerInvoicePreview,
  CustomerReplayDelta,
  DailySeriesPoint,
  FeatureKey,
  GuardrailAction,
  GuardrailPolicy,
  InvoiceLineItem,
  MarginBand,
  ModelRate,
  PortfolioOverview,
  PricingPlan,
  SimulationConfig,
  SimulationResult,
  UsageEvent,
} from './types.ts';
import { FEATURE_LABELS } from './types.ts';

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function roundMicro(n: number): number {
  return Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function roundPct(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

// Claude Haiku 5.5 bills every token rate at 5x once a request's prompt passes 100k tokens
const LONG_PROMPT_PRICING: Record<string, { aboveTokens: number; multiplier: number }> = {
  'claude-haiku-5-5': { aboveTokens: 100_000, multiplier: 5 },
};

export function computeEventCogsUsd(
  rate: ModelRate,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number,
  toolCalls: number,
): number {
  const safeCached = Math.max(0, Math.min(cachedTokens, inputTokens));
  const uncachedInput = Math.max(0, inputTokens - safeCached);
  const longPrompt = LONG_PROMPT_PRICING[rate.id];
  const tokenMult = longPrompt && inputTokens > longPrompt.aboveTokens ? longPrompt.multiplier : 1;
  const inputCost = (uncachedInput / 1_000_000) * rate.inputPer1M * tokenMult;
  const cachedCost = (safeCached / 1_000_000) * rate.cachedInputPer1M * tokenMult;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * rate.outputPer1M * tokenMult;
  const toolCost = Math.max(0, toolCalls) * (rate.perCallFee > 0 ? rate.perCallFee : 0.008);
  return roundMicro(inputCost + cachedCost + outputCost + toolCost);
}

export function classifyMarginBand(grossMarginPct: number): MarginBand {
  if (grossMarginPct < 20) return 'underwater';
  if (grossMarginPct < 55) return 'thin';
  return 'healthy';
}

export function computeCustomerEconomics(
  customer: Customer,
  plan: PricingPlan,
  events: UsageEvent[],
): CustomerEconomics {
  const discountFactor = Math.max(0, 1 - customer.customDiscountPct / 100);
  const baseRevenueUsd = roundMoney(plan.monthlyBaseUsd * discountFactor);
  const seatRevenueUsd = roundMoney(customer.seats * plan.perSeatUsd * discountFactor);

  let totalCogsUsd = 0;
  let creditsBurned = 0;
  const featureCost = new Map<FeatureKey, number>();
  const modelCost = new Map<string, number>();

  for (const ev of events) {
    totalCogsUsd += ev.cogsUsd;
    creditsBurned += ev.creditsBurned;
    featureCost.set(ev.feature, (featureCost.get(ev.feature) ?? 0) + ev.cogsUsd);
    modelCost.set(ev.modelId, (modelCost.get(ev.modelId) ?? 0) + ev.cogsUsd);
  }

  const totalCreditPool = plan.includedCredits + customer.creditGrants;
  const overageCredits = Math.max(0, creditsBurned - totalCreditPool);
  const overageRevenueUsd = roundMoney(
    (overageCredits / 1000) * plan.overagePer1kCreditsUsd * discountFactor,
  );
  const recognizedRevenueUsd = roundMoney(
    baseRevenueUsd + seatRevenueUsd + overageRevenueUsd,
  );
  const roundedCogs = roundMoney(totalCogsUsd);
  const grossProfitUsd = roundMoney(recognizedRevenueUsd - roundedCogs);
  const grossMarginPct =
    recognizedRevenueUsd > 0
      ? roundPct((grossProfitUsd / recognizedRevenueUsd) * 100)
      : roundedCogs > 0
        ? -100
        : 0;

  let topCostFeature: FeatureKey | null = null;
  let maxFeatureCogs = -1;
  for (const [f, cost] of featureCost.entries()) {
    if (cost > maxFeatureCogs) {
      maxFeatureCogs = cost;
      topCostFeature = f;
    }
  }

  let topCostModel: string | null = null;
  let maxModelCogs = -1;
  for (const [m, cost] of modelCost.entries()) {
    if (cost > maxModelCogs) {
      maxModelCogs = cost;
      topCostModel = m;
    }
  }

  const creditsRemaining = Math.max(0, Math.round(totalCreditPool - creditsBurned));
  const creditUtilizationPct =
    totalCreditPool > 0 ? roundPct((creditsBurned / totalCreditPool) * 100) : 0;
  const cogsPer1kCreditsUsd =
    creditsBurned > 0 ? roundMoney((roundedCogs / creditsBurned) * 1000) : 0;

  return {
    customer,
    planName: plan.name,
    baseRevenueUsd,
    seatRevenueUsd,
    overageRevenueUsd,
    recognizedRevenueUsd,
    totalCogsUsd: roundedCogs,
    grossProfitUsd,
    grossMarginPct,
    creditsIncluded: plan.includedCredits,
    creditsGranted: customer.creditGrants,
    creditsBurned: Math.round(creditsBurned),
    creditsRemaining,
    creditUtilizationPct,
    eventCount: events.length,
    statusBand: classifyMarginBand(grossMarginPct),
    topCostFeature,
    topCostModel,
    cogsPer1kCreditsUsd,
  };
}

export function buildPortfolioOverview(
  customers: Customer[],
  plans: Map<string, PricingPlan>,
  models: Map<string, ModelRate>,
  events: UsageEvent[],
  policies: GuardrailPolicy[],
): PortfolioOverview {
  const eventsByCustomer = new Map<string, UsageEvent[]>();
  for (const c of customers) {
    eventsByCustomer.set(c.id, []);
  }
  for (const ev of events) {
    const arr = eventsByCustomer.get(ev.customerId);
    if (arr) arr.push(ev);
  }

  const customerEconomics: CustomerEconomics[] = [];
  let totalMrrUsd = 0;
  let totalBaseRevenueUsd = 0;
  let totalOverageRevenueUsd = 0;
  let totalCogsUsd = 0;
  let underwaterAccountCount = 0;
  let thinMarginAccountCount = 0;
  let healthyAccountCount = 0;
  let underwaterBurnUsd = 0;
  let totalCreditsBurned = 0;

  for (const c of customers) {
    const plan = plans.get(c.planId);
    if (!plan) continue;
    const ce = computeCustomerEconomics(c, plan, eventsByCustomer.get(c.id) ?? []);
    customerEconomics.push(ce);
    totalMrrUsd += ce.recognizedRevenueUsd;
    totalBaseRevenueUsd += ce.baseRevenueUsd + ce.seatRevenueUsd;
    totalOverageRevenueUsd += ce.overageRevenueUsd;
    totalCogsUsd += ce.totalCogsUsd;
    totalCreditsBurned += ce.creditsBurned;
    if (ce.statusBand === 'underwater') {
      underwaterAccountCount += 1;
      if (ce.grossProfitUsd < 0) {
        underwaterBurnUsd += Math.abs(ce.grossProfitUsd);
      }
    } else if (ce.statusBand === 'thin') {
      thinMarginAccountCount += 1;
    } else {
      healthyAccountCount += 1;
    }
  }

  // Sort customers: worst margin first so risk jumps off the page
  customerEconomics.sort((a, b) => a.grossMarginPct - b.grossMarginPct);

  const totalGrossProfitUsd = roundMoney(totalMrrUsd - totalCogsUsd);
  const portfolioGrossMarginPct =
    totalMrrUsd > 0 ? roundPct((totalGrossProfitUsd / totalMrrUsd) * 100) : 0;

  // Daily 30-day series
  const dailyMap = new Map<string, { cogs: number; events: number }>();
  for (const ev of events) {
    const day = ev.createdAt.slice(0, 10);
    const cur = dailyMap.get(day) ?? { cogs: 0, events: 0 };
    cur.cogs += ev.cogsUsd;
    cur.events += 1;
    dailyMap.set(day, cur);
  }

  const sortedDays = Array.from(dailyMap.keys()).sort();
  const dailyRevenueRunRate = sortedDays.length > 0 ? totalMrrUsd / sortedDays.length : 0;
  const dailySeries: DailySeriesPoint[] = sortedDays.map((date) => {
    const item = dailyMap.get(date)!;
    const rev = roundMoney(dailyRevenueRunRate);
    const cogs = roundMoney(item.cogs);
    const margin = rev > 0 ? roundPct(((rev - cogs) / rev) * 100) : 0;
    return {
      date,
      revenueAccruedUsd: rev,
      cogsUsd: cogs,
      grossMarginPct: margin,
      events: item.events,
    };
  });

  // Feature breakdown
  const featureAgg = new Map<FeatureKey, { cogs: number; credits: number; count: number }>();
  const modelAgg = new Map<string, { cogs: number; credits: number; count: number }>();

  for (const ev of events) {
    const f = featureAgg.get(ev.feature) ?? { cogs: 0, credits: 0, count: 0 };
    f.cogs += ev.cogsUsd;
    f.credits += ev.creditsBurned;
    f.count += 1;
    featureAgg.set(ev.feature, f);

    const m = modelAgg.get(ev.modelId) ?? { cogs: 0, credits: 0, count: 0 };
    m.cogs += ev.cogsUsd;
    m.credits += ev.creditsBurned;
    m.count += 1;
    modelAgg.set(ev.modelId, m);
  }

  const byFeature: BreakdownRow[] = Array.from(featureAgg.entries())
    .map(([key, v]) => ({
      key,
      label: FEATURE_LABELS[key] ?? key,
      cogsUsd: roundMoney(v.cogs),
      creditsBurned: Math.round(v.credits),
      eventCount: v.count,
      shareOfCogsPct: totalCogsUsd > 0 ? roundPct((v.cogs / totalCogsUsd) * 100) : 0,
      avgCostPerEventUsd: v.count > 0 ? roundMicro(v.cogs / v.count) : 0,
    }))
    .sort((a, b) => b.cogsUsd - a.cogsUsd);

  const byModel: BreakdownRow[] = Array.from(modelAgg.entries())
    .map(([key, v]) => ({
      key,
      label: models.get(key)?.displayName ?? key,
      cogsUsd: roundMoney(v.cogs),
      creditsBurned: Math.round(v.credits),
      eventCount: v.count,
      shareOfCogsPct: totalCogsUsd > 0 ? roundPct((v.cogs / totalCogsUsd) * 100) : 0,
      avgCostPerEventUsd: v.count > 0 ? roundMicro(v.cogs / v.count) : 0,
    }))
    .sort((a, b) => b.cogsUsd - a.cogsUsd);

  const guardrailSavingsUsd = roundMoney(
    policies.reduce((acc, p) => acc + p.estimatedSavedUsd, 0),
  );

  return {
    totalMrrUsd: roundMoney(totalMrrUsd),
    totalBaseRevenueUsd: roundMoney(totalBaseRevenueUsd),
    totalOverageRevenueUsd: roundMoney(totalOverageRevenueUsd),
    totalCogsUsd: roundMoney(totalCogsUsd),
    totalGrossProfitUsd,
    portfolioGrossMarginPct,
    underwaterAccountCount,
    thinMarginAccountCount,
    healthyAccountCount,
    underwaterBurnUsd: roundMoney(underwaterBurnUsd),
    totalEvents: events.length,
    totalCreditsBurned: Math.round(totalCreditsBurned),
    guardrailSavingsUsd,
    dailySeries,
    byFeature,
    byModel,
    customers: customerEconomics,
  };
}

export function runPricingSimulation(
  customers: Customer[],
  plans: Map<string, PricingPlan>,
  models: Map<string, ModelRate>,
  events: UsageEvent[],
  config: SimulationConfig,
): SimulationResult {
  const startedAt = performance.now();

  const eventsByCustomer = new Map<string, UsageEvent[]>();
  for (const c of customers) eventsByCustomer.set(c.id, []);
  for (const ev of events) {
    const arr = eventsByCustomer.get(ev.customerId);
    if (arr) arr.push(ev);
  }

  const deltas: CustomerReplayDelta[] = [];
  let beforeMrr = 0;
  let afterMrr = 0;
  let beforeCogs = 0;
  let afterCogs = 0;
  let beforeUnderwater = 0;
  let afterUnderwater = 0;
  let highChurnShockCount = 0;

  for (const c of customers) {
    const basePlan = plans.get(c.planId);
    if (!basePlan) continue;

    const custEvents = eventsByCustomer.get(c.id) ?? [];
    const before = computeCustomerEconomics(c, basePlan, custEvents);

    const override = config.planOverrides[c.planId] ?? {};
    const simPlan: PricingPlan = {
      ...basePlan,
      monthlyBaseUsd: override.monthlyBaseUsd ?? basePlan.monthlyBaseUsd,
      includedCredits: override.includedCredits ?? basePlan.includedCredits,
      overagePer1kCreditsUsd:
        override.overagePer1kCreditsUsd ?? basePlan.overagePer1kCreditsUsd,
      perSeatUsd: override.perSeatUsd ?? basePlan.perSeatUsd,
    };

    const discountFactor = Math.max(0, 1 - c.customDiscountPct / 100);
    const simBaseRev = roundMoney(simPlan.monthlyBaseUsd * discountFactor);
    const simSeatRev = roundMoney(c.seats * simPlan.perSeatUsd * discountFactor);

    let simTotalCogs = 0;
    let simTotalCredits = 0;

    // Replay every event with routing rules, cache lift, and credit weight multipliers
    for (let idx = 0; idx < custEvents.length; idx++) {
      const ev = custEvents[idx];
      const baseRate = models.get(ev.modelId);

      // Weight multiplier
      const weightMult = config.creditWeightMultipliers[ev.feature] ?? 1;
      simTotalCredits += ev.creditsBurned * weightMult;

      // Prompt cache lift: increases cached token share of uncached input tokens
      const uncached = Math.max(0, ev.inputTokens - ev.cachedTokens);
      const addedCached = Math.round(uncached * (Math.max(0, Math.min(70, config.promptCacheLiftPct)) / 100));
      const simCachedTokens = ev.cachedTokens + addedCached;

      if (!baseRate) {
        simTotalCogs += ev.cogsUsd;
        continue;
      }

      // Apply matching routing rule proportionally (exact deterministic expected cost)
      let matchingRule = config.routingRules.find(
        (r) =>
          r.fromModelId === ev.modelId &&
          r.shiftPct > 0 &&
          (r.featureScope === 'all' || r.featureScope === ev.feature),
      );

      const stayedCogs = computeEventCogsUsd(
        baseRate,
        ev.inputTokens,
        ev.outputTokens,
        simCachedTokens,
        ev.toolCalls,
      );

      let eventSimCogs = stayedCogs;
      if (matchingRule) {
        const targetRate = models.get(matchingRule.toModelId);
        if (targetRate) {
          const shiftFrac = Math.max(0, Math.min(100, matchingRule.shiftPct)) / 100;
          const shiftedCogs = computeEventCogsUsd(
            targetRate,
            ev.inputTokens,
            ev.outputTokens,
            simCachedTokens,
            ev.toolCalls,
          );
          eventSimCogs = stayedCogs * (1 - shiftFrac) + shiftedCogs * shiftFrac;
        }
      }

      simTotalCogs += eventSimCogs;
    }

    const simPool = simPlan.includedCredits + c.creditGrants;
    const simOverageCredits = Math.max(0, simTotalCredits - simPool);
    const simOverageRev = roundMoney(
      (simOverageCredits / 1000) * simPlan.overagePer1kCreditsUsd * discountFactor,
    );
    const simRevenue = roundMoney(simBaseRev + simSeatRev + simOverageRev);

    // Optional live margin floor circuit-breaker simulation:
    // If customer's post-pricing margin is still below floor, simulate automatic fallback routing
    // for frontier events beyond the breakeven point (realistic 55% COGS compression on frontier calls)
    if (
      config.enforceMarginFloorPct !== null &&
      simRevenue > 0 &&
      ((simRevenue - simTotalCogs) / simRevenue) * 100 < config.enforceMarginFloorPct
    ) {
      const targetMaxCogs = simRevenue * (1 - config.enforceMarginFloorPct / 100);
      // Realistic engineering ceiling: circuit-breaker can compress at most 62% of remaining excess COGS via model fallback
      const excessCogs = Math.max(0, simTotalCogs - targetMaxCogs);
      simTotalCogs = Math.max(targetMaxCogs, simTotalCogs - excessCogs * 0.62);
    }

    const roundedSimCogs = roundMoney(simTotalCogs);
    const simProfit = roundMoney(simRevenue - roundedSimCogs);
    const simMarginPct =
      simRevenue > 0
        ? roundPct((simProfit / simRevenue) * 100)
        : roundedSimCogs > 0
          ? -100
          : 0;

    const billChangePct =
      before.recognizedRevenueUsd > 0
        ? roundPct(
            ((simRevenue - before.recognizedRevenueUsd) / before.recognizedRevenueUsd) * 100,
          )
        : 0;

    let churnShockRisk: CustomerReplayDelta['churnShockRisk'] = 'none';
    if (billChangePct >= 45) churnShockRisk = 'high';
    else if (billChangePct >= 20) churnShockRisk = 'moderate';
    else if (billChangePct >= 5) churnShockRisk = 'low';

    if (churnShockRisk === 'high') highChurnShockCount += 1;

    const afterBand = classifyMarginBand(simMarginPct);
    if (before.statusBand === 'underwater') beforeUnderwater += 1;
    if (afterBand === 'underwater') afterUnderwater += 1;

    beforeMrr += before.recognizedRevenueUsd;
    afterMrr += simRevenue;
    beforeCogs += before.totalCogsUsd;
    afterCogs += roundedSimCogs;

    deltas.push({
      customerId: c.id,
      customerName: c.name,
      planId: c.planId,
      planName: simPlan.name,
      beforeRevenueUsd: before.recognizedRevenueUsd,
      afterRevenueUsd: simRevenue,
      revenueDeltaUsd: roundMoney(simRevenue - before.recognizedRevenueUsd),
      billChangePct,
      beforeCogsUsd: before.totalCogsUsd,
      afterCogsUsd: roundedSimCogs,
      cogsSavingsUsd: roundMoney(before.totalCogsUsd - roundedSimCogs),
      beforeMarginPct: before.grossMarginPct,
      afterMarginPct: simMarginPct,
      marginDeltaPts: roundPct(simMarginPct - before.grossMarginPct),
      beforeBand: before.statusBand,
      afterBand,
      churnShockRisk,
    });
  }

  // Sort by biggest margin lift first
  deltas.sort((a, b) => b.marginDeltaPts - a.marginDeltaPts);

  const beforeProfit = roundMoney(beforeMrr - beforeCogs);
  const afterProfit = roundMoney(afterMrr - afterCogs);
  const beforeGrossMarginPct =
    beforeMrr > 0 ? roundPct((beforeProfit / beforeMrr) * 100) : 0;
  const afterGrossMarginPct =
    afterMrr > 0 ? roundPct((afterProfit / afterMrr) * 100) : 0;

  const durationMs = Math.max(0.2, Math.round((performance.now() - startedAt) * 10) / 10);

  return {
    config,
    summary: {
      beforeMrrUsd: roundMoney(beforeMrr),
      afterMrrUsd: roundMoney(afterMrr),
      mrrDeltaUsd: roundMoney(afterMrr - beforeMrr),
      beforeCogsUsd: roundMoney(beforeCogs),
      afterCogsUsd: roundMoney(afterCogs),
      cogsSavedUsd: roundMoney(beforeCogs - afterCogs),
      beforeGrossProfitUsd: beforeProfit,
      afterGrossProfitUsd: afterProfit,
      netMarginLiftUsd: roundMoney(afterProfit - beforeProfit),
      beforeGrossMarginPct,
      afterGrossMarginPct,
      marginLiftPts: roundPct(afterGrossMarginPct - beforeGrossMarginPct),
      beforeUnderwaterCount: beforeUnderwater,
      afterUnderwaterCount: afterUnderwater,
      highChurnShockCount,
      replayDurationMs: durationMs,
      eventsReplayed: events.length,
    },
    customers: deltas,
  };
}

export function evaluateGuardrails(
  req: AuthorizeRequest,
  econ: CustomerEconomics,
  plan: PricingPlan,
  models: Map<string, ModelRate>,
  policies: GuardrailPolicy[],
): AuthorizeResponse {
  const startedAt = performance.now();
  const requestedRate = models.get(req.requestedModelId);
  const estimatedCallCogsUsd = requestedRate
    ? computeEventCogsUsd(
        requestedRate,
        req.estimatedInputTokens,
        req.estimatedOutputTokens,
        0,
        req.estimatedToolCalls ?? 0,
      )
    : 0;
  const estimatedCredits = plan.creditWeights[req.feature] ?? 5;

  const activePolicies = policies.filter(
    (p) =>
      p.enabled &&
      (p.planScope === 'all' || p.planScope === econ.customer.planId) &&
      (p.featureScope === 'all' || p.featureScope === req.feature),
  );

  // Evaluate in priority order: runaway_cost -> credit_exhaustion -> margin_floor -> model_budget
  const priorityOrder: Record<GuardrailPolicy['policyType'], number> = {
    runaway_cost: 1,
    credit_exhaustion: 2,
    margin_floor: 3,
    model_budget: 4,
  };
  activePolicies.sort((a, b) => priorityOrder[a.policyType] - priorityOrder[b.policyType]);

  for (const policy of activePolicies) {
    let tripped = false;
    let reason = '';

    if (policy.policyType === 'runaway_cost' && estimatedCallCogsUsd >= policy.thresholdValue) {
      tripped = true;
      reason = `Single-run estimated COGS ($${estimatedCallCogsUsd.toFixed(4)}) exceeds ceiling ($${policy.thresholdValue.toFixed(2)}).`;
    } else if (
      policy.policyType === 'credit_exhaustion' &&
      econ.creditUtilizationPct >= policy.thresholdValue
    ) {
      tripped = true;
      reason = `Customer wallet at ${econ.creditUtilizationPct}% utilization (threshold ${policy.thresholdValue}%).`;
    } else if (
      policy.policyType === 'margin_floor' &&
      econ.grossMarginPct < policy.thresholdValue
    ) {
      tripped = true;
      reason = `Rolling 30d gross margin (${econ.grossMarginPct}%) is below floor (${policy.thresholdValue}%).`;
    } else if (
      policy.policyType === 'model_budget' &&
      requestedRate?.tier === 'frontier' &&
      econ.totalCogsUsd >= policy.thresholdValue
    ) {
      tripped = true;
      reason = `Customer frontier COGS ($${econ.totalCogsUsd.toFixed(2)}) crossed budget ($${policy.thresholdValue.toFixed(2)}).`;
    }

    if (tripped) {
      const fallbackId =
        policy.action === 'downgrade_model'
          ? policy.fallbackModelId ?? requestedRate?.fallbackModelId ?? req.requestedModelId
          : req.requestedModelId;
      const fallbackRate = models.get(fallbackId);
      const effectiveCallCogsUsd =
        policy.action === 'block_and_topup'
          ? 0
          : fallbackRate
            ? computeEventCogsUsd(
                fallbackRate,
                req.estimatedInputTokens,
                req.estimatedOutputTokens,
                0,
                req.estimatedToolCalls ?? 0,
              )
            : estimatedCallCogsUsd;

      return {
        decision: policy.action,
        effectiveModelId: fallbackId,
        requestedModelId: req.requestedModelId,
        estimatedCallCogsUsd,
        effectiveCallCogsUsd,
        estimatedCredits,
        customerMarginPct: econ.grossMarginPct,
        creditsRemaining: econ.creditsRemaining,
        triggeredPolicyId: policy.id,
        triggeredPolicyName: policy.name,
        reason,
        latencyMs: Math.max(0.1, Math.round((performance.now() - startedAt) * 100) / 100),
      };
    }
  }

  return {
    decision: 'allow',
    effectiveModelId: req.requestedModelId,
    requestedModelId: req.requestedModelId,
    estimatedCallCogsUsd,
    effectiveCallCogsUsd: estimatedCallCogsUsd,
    estimatedCredits,
    customerMarginPct: econ.grossMarginPct,
    creditsRemaining: econ.creditsRemaining,
    triggeredPolicyId: null,
    triggeredPolicyName: null,
    reason: 'Within margin floor, credit wallet, and single-run COGS guardrails.',
    latencyMs: Math.max(0.1, Math.round((performance.now() - startedAt) * 100) / 100),
  };
}

export function buildInvoicePreview(
  econ: CustomerEconomics,
  plan: PricingPlan,
): CustomerInvoicePreview {
  const lineItems: InvoiceLineItem[] = [
    {
      description: `${plan.name} Platform Base (${plan.includedCredits.toLocaleString()} credits included)`,
      quantity: 1,
      unit: 'month',
      unitPriceUsd: plan.monthlyBaseUsd,
      amountUsd: roundMoney(plan.monthlyBaseUsd),
    },
  ];

  if (econ.customer.seats > 0 && plan.perSeatUsd > 0) {
    lineItems.push({
      description: `Active Seats (${plan.name} tier)`,
      quantity: econ.customer.seats,
      unit: 'seat',
      unitPriceUsd: plan.perSeatUsd,
      amountUsd: roundMoney(econ.customer.seats * plan.perSeatUsd),
    });
  }

  const totalPool = plan.includedCredits + econ.customer.creditGrants;
  const overageCredits = Math.max(0, econ.creditsBurned - totalPool);
  if (overageCredits > 0) {
    const thousands = roundMoney(overageCredits / 1000);
    lineItems.push({
      description: `Metered Credit Overage (${overageCredits.toLocaleString()} credits above pool)`,
      quantity: thousands,
      unit: '1k credits',
      unitPriceUsd: plan.overagePer1kCreditsUsd,
      amountUsd: roundMoney((overageCredits / 1000) * plan.overagePer1kCreditsUsd),
    });
  }

  const subtotalUsd = roundMoney(lineItems.reduce((s, li) => s + li.amountUsd, 0));
  const discountUsd = roundMoney(subtotalUsd * (econ.customer.customDiscountPct / 100));
  const totalDueUsd = roundMoney(subtotalUsd - discountUsd);
  const projectedGrossMarginPct =
    totalDueUsd > 0 ? roundPct(((totalDueUsd - econ.totalCogsUsd) / totalDueUsd) * 100) : 0;

  const start = new Date(econ.customer.billingCycleStart);
  const end = new Date(start);
  end.setDate(end.getDate() + 30);

  return {
    customerId: econ.customer.id,
    customerName: econ.customer.name,
    planName: plan.name,
    periodStart: econ.customer.billingCycleStart.slice(0, 10),
    periodEnd: end.toISOString().slice(0, 10),
    lineItems,
    subtotalUsd,
    discountPct: econ.customer.customDiscountPct,
    discountUsd,
    totalDueUsd,
    associatedCogsUsd: econ.totalCogsUsd,
    projectedGrossMarginPct,
  };
}
