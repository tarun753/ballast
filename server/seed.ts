import type {
  Customer,
  FeatureKey,
  GuardrailPolicy,
  ModelRate,
  PricingPlan,
  UsageEvent,
} from '../shared/types.ts';
import { computeEventCogsUsd, runPricingSimulation } from '../shared/engine.ts';
import type { BallastDB } from './db.ts';

// Deterministic PRNG (Mulberry32) so seeded data is realistic, reproducible, and testable
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Official list prices, $ per 1M tokens, checked 2026-12-12
export const DEFAULT_MODEL_RATES: ModelRate[] = [
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    displayName: 'Claude Opus 5.5',
    inputPer1M: 4,
    outputPer1M: 20,
    cachedInputPer1M: 0.2,
    perCallFee: 0.0,
    tier: 'frontier',
    fallbackModelId: 'claude-sonnet-5-5',
  },
  {
    id: 'gpt-6.3-astra',
    provider: 'openai',
    displayName: 'GPT-6.3 Astra',
    inputPer1M: 8,
    outputPer1M: 40,
    cachedInputPer1M: 0.4,
    perCallFee: 0.0,
    tier: 'frontier',
    fallbackModelId: 'gpt-6.1-terra',
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    displayName: 'Claude Sonnet 5.5',
    inputPer1M: 2,
    outputPer1M: 10,
    cachedInputPer1M: 0.1,
    perCallFee: 0.0,
    tier: 'balanced',
    fallbackModelId: 'claude-haiku-5-5',
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'google',
    displayName: 'Gemini 4 Hydrogen',
    inputPer1M: 1.5,
    outputPer1M: 7.5,
    cachedInputPer1M: 0.075,
    perCallFee: 0.0,
    tier: 'balanced',
    fallbackModelId: 'gemini-3.5-flash-lite',
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    displayName: 'Claude Haiku 5.5',
    inputPer1M: 0.1,
    outputPer1M: 0.5,
    cachedInputPer1M: 0.01,
    perCallFee: 0.0,
    tier: 'fast',
    fallbackModelId: null,
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'openai',
    displayName: 'GPT-6.1 Terra',
    inputPer1M: 1,
    outputPer1M: 5,
    cachedInputPer1M: 0.05,
    perCallFee: 0.0,
    tier: 'fast',
    fallbackModelId: null,
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'google',
    displayName: 'Gemini 3.5 Flash-Lite',
    inputPer1M: 0.3,
    outputPer1M: 2.5,
    cachedInputPer1M: 0.03,
    perCallFee: 0.0,
    tier: 'fast',
    fallbackModelId: null,
  },
  {
    id: 'sandbox-exec',
    provider: 'tool',
    displayName: 'Code Sandbox & Web Tool',
    inputPer1M: 0.0,
    outputPer1M: 0.0,
    cachedInputPer1M: 0.0,
    perCallFee: 0.035,
    tier: 'tool',
    fallbackModelId: null,
  },
];

export const DEFAULT_PRICING_PLANS: PricingPlan[] = [
  {
    id: 'starter',
    name: 'Starter',
    monthlyBaseUsd: 149,
    includedCredits: 5000,
    overagePer1kCreditsUsd: 18,
    perSeatUsd: 15,
    creditWeights: {
      agent_workflow: 18,
      deep_research: 25,
      code_review: 10,
      doc_extract: 5,
      chat_assist: 2,
    },
    defaultMarginFloorPct: 55,
  },
  {
    id: 'pro',
    name: 'Pro',
    monthlyBaseUsd: 499,
    includedCredits: 22000,
    overagePer1kCreditsUsd: 16,
    perSeatUsd: 25,
    creditWeights: {
      agent_workflow: 18,
      deep_research: 25,
      code_review: 10,
      doc_extract: 5,
      chat_assist: 2,
    },
    defaultMarginFloorPct: 58,
  },
  {
    id: 'scale',
    name: 'Scale',
    monthlyBaseUsd: 1490,
    includedCredits: 75000,
    overagePer1kCreditsUsd: 14,
    perSeatUsd: 35,
    creditWeights: {
      agent_workflow: 18,
      deep_research: 25,
      code_review: 10,
      doc_extract: 5,
      chat_assist: 2,
    },
    defaultMarginFloorPct: 62,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    monthlyBaseUsd: 3800,
    includedCredits: 240000,
    overagePer1kCreditsUsd: 12,
    perSeatUsd: 45,
    creditWeights: {
      agent_workflow: 18,
      deep_research: 25,
      code_review: 10,
      doc_extract: 5,
      chat_assist: 2,
    },
    defaultMarginFloorPct: 65,
  },
];

interface CustomerArchetype {
  id: string;
  name: string;
  domain: string;
  segment: Customer['segment'];
  planId: string;
  seats: number;
  customDiscountPct: number;
  creditGrants: number;
  status: Customer['status'];
  eventsCount: number;
  // Behavioral profile driving realistic token & model consumption
  profile: 'underwater_agent' | 'underwater_research' | 'thin_enterprise' | 'thin_growth' | 'healthy_core';
}

const CUSTOMER_ARCHETYPES: CustomerArchetype[] = [
  {
    id: 'cust_meridian',
    name: 'Meridian Legal Ops',
    domain: 'meridianlegal.io',
    segment: 'Mid-Market',
    planId: 'pro',
    seats: 6,
    customDiscountPct: 10,
    creditGrants: 8000,
    status: 'at_risk',
    eventsCount: 450,
    profile: 'underwater_research',
  },
  {
    id: 'cust_quarry',
    name: 'Quarry Field Systems',
    domain: 'quarrysys.com',
    segment: 'Startup',
    planId: 'starter',
    seats: 3,
    customDiscountPct: 0,
    creditGrants: 2500,
    status: 'throttled',
    eventsCount: 330,
    profile: 'underwater_agent',
  },
  {
    id: 'cust_vanguard',
    name: 'Vanguard Freight & Trade',
    domain: 'vanguardfreight.co',
    segment: 'Mid-Market',
    planId: 'scale',
    seats: 12,
    customDiscountPct: 22,
    creditGrants: 20000,
    status: 'at_risk',
    eventsCount: 580,
    profile: 'underwater_agent',
  },
  {
    id: 'cust_helio',
    name: 'Helio BioAnalytics',
    domain: 'heliobio.ai',
    segment: 'Enterprise',
    planId: 'enterprise',
    seats: 28,
    customDiscountPct: 15,
    creditGrants: 35000,
    status: 'active',
    eventsCount: 620,
    profile: 'thin_enterprise',
  },
  {
    id: 'cust_northstar',
    name: 'Northstar FinTech',
    domain: 'northstarfin.com',
    segment: 'Mid-Market',
    planId: 'scale',
    seats: 16,
    customDiscountPct: 10,
    creditGrants: 5000,
    status: 'active',
    eventsCount: 430,
    profile: 'thin_growth',
  },
  {
    id: 'cust_crane',
    name: 'Crane Construction Pay',
    domain: 'cranepay.io',
    segment: 'Mid-Market',
    planId: 'pro',
    seats: 9,
    customDiscountPct: 5,
    creditGrants: 0,
    status: 'active',
    eventsCount: 360,
    profile: 'thin_growth',
  },
  {
    id: 'cust_lumen',
    name: 'Lumen Clinical Billing',
    domain: 'lumenrcm.com',
    segment: 'Enterprise',
    planId: 'enterprise',
    seats: 34,
    customDiscountPct: 10,
    creditGrants: 0,
    status: 'active',
    eventsCount: 245,
    profile: 'healthy_core',
  },
  {
    id: 'cust_kestrel',
    name: 'Kestrel Supply Chain',
    domain: 'kestrelscm.com',
    segment: 'Mid-Market',
    planId: 'scale',
    seats: 18,
    customDiscountPct: 0,
    creditGrants: 0,
    status: 'active',
    eventsCount: 195,
    profile: 'healthy_core',
  },
  {
    id: 'cust_alder',
    name: 'Alder Underwriting',
    domain: 'alderinsure.co',
    segment: 'Mid-Market',
    planId: 'scale',
    seats: 14,
    customDiscountPct: 5,
    creditGrants: 0,
    status: 'active',
    eventsCount: 160,
    profile: 'healthy_core',
  },
  {
    id: 'cust_cobalt',
    name: 'Cobalt DevSec',
    domain: 'cobaltdevsec.io',
    segment: 'Startup',
    planId: 'pro',
    seats: 8,
    customDiscountPct: 0,
    creditGrants: 0,
    status: 'active',
    eventsCount: 140,
    profile: 'healthy_core',
  },
  {
    id: 'cust_harbor',
    name: 'Harbor Retail EDI',
    domain: 'harboredi.com',
    segment: 'Mid-Market',
    planId: 'pro',
    seats: 11,
    customDiscountPct: 0,
    creditGrants: 0,
    status: 'active',
    eventsCount: 130,
    profile: 'healthy_core',
  },
  {
    id: 'cust_pine',
    name: 'Pinecrest Accounting',
    domain: 'pinecrestcpa.com',
    segment: 'Startup',
    planId: 'starter',
    seats: 4,
    customDiscountPct: 0,
    creditGrants: 0,
    status: 'active',
    eventsCount: 95,
    profile: 'healthy_core',
  },
  {
    id: 'cust_stratos',
    name: 'Stratos Robotics',
    domain: 'stratosrobotics.ai',
    segment: 'Enterprise',
    planId: 'enterprise',
    seats: 24,
    customDiscountPct: 8,
    creditGrants: 10000,
    status: 'active',
    eventsCount: 460,
    profile: 'thin_enterprise',
  },
  {
    id: 'cust_bento',
    name: 'Bento Commerce Ops',
    domain: 'bentocommerce.co',
    segment: 'Startup',
    planId: 'starter',
    seats: 5,
    customDiscountPct: 0,
    creditGrants: 0,
    status: 'active',
    eventsCount: 110,
    profile: 'healthy_core',
  },
];

export const DEFAULT_GUARDRAIL_POLICIES: GuardrailPolicy[] = [
  {
    id: 'pol_margin_floor',
    name: 'Margin Floor Auto-Fallback',
    description:
      'When rolling 30-day account gross margin drops below 38%, automatically route frontier model calls to balanced/fast equivalents.',
    enabled: true,
    policyType: 'margin_floor',
    planScope: 'all',
    featureScope: 'all',
    thresholdValue: 38,
    action: 'downgrade_model',
    fallbackModelId: 'gemini-3.5-flash-lite',
    triggerCount: 142,
    estimatedSavedUsd: 1842.6,
  },
  {
    id: 'pol_runaway_agent',
    name: 'Runaway Agent Loop Circuit-Breaker',
    description:
      'Block or downgrade any single autonomous agent run whose estimated inference + tool COGS exceeds $1.80.',
    enabled: true,
    policyType: 'runaway_cost',
    planScope: 'all',
    featureScope: 'agent_workflow',
    thresholdValue: 1.8,
    action: 'downgrade_model',
    fallbackModelId: 'claude-haiku-5-5',
    triggerCount: 31,
    estimatedSavedUsd: 694.2,
  },
  {
    id: 'pol_starter_wallet',
    name: 'Starter Plan Hard Wallet Cap',
    description:
      'Prevent silent overage absorption on Starter accounts when credit utilization crosses 115%; prompt self-serve credit top-up.',
    enabled: true,
    policyType: 'credit_exhaustion',
    planScope: 'starter',
    featureScope: 'all',
    thresholdValue: 115,
    action: 'block_and_topup',
    fallbackModelId: null,
    triggerCount: 19,
    estimatedSavedUsd: 412.5,
  },
  {
    id: 'pol_frontier_budget',
    name: 'Pro Frontier Spend Ceiling',
    description:
      'Alert and throttle frontier model traffic once a Pro account accumulates $650 in monthly raw AI COGS.',
    enabled: false,
    policyType: 'model_budget',
    planScope: 'pro',
    featureScope: 'deep_research',
    thresholdValue: 650,
    action: 'throttle',
    fallbackModelId: 'claude-sonnet-5-5',
    triggerCount: 8,
    estimatedSavedUsd: 218.0,
  },
];

export function seedDatabase(db: BallastDB, referenceNow = new Date()): void {
  db.clearAll();
  const rng = createRng(20261210);

  for (const rate of DEFAULT_MODEL_RATES) {
    db.upsertModelRate(rate);
  }
  const rateMap = new Map(DEFAULT_MODEL_RATES.map((m) => [m.id, m]));

  for (const plan of DEFAULT_PRICING_PLANS) {
    db.upsertPricingPlan(plan);
  }
  const planMap = new Map(DEFAULT_PRICING_PLANS.map((p) => [p.id, p]));

  for (const pol of DEFAULT_GUARDRAIL_POLICIES) {
    db.upsertGuardrailPolicy(pol);
  }

  const cycleStart = new Date(referenceNow);
  cycleStart.setDate(cycleStart.getDate() - 29);
  cycleStart.setUTCHours(0, 0, 0, 0);

  const customers: Customer[] = [];
  const allEvents: UsageEvent[] = [];
  let eventSeq = 1;

  for (const arch of CUSTOMER_ARCHETYPES) {
    const customer: Customer = {
      id: arch.id,
      name: arch.name,
      domain: arch.domain,
      segment: arch.segment,
      planId: arch.planId,
      seats: arch.seats,
      customDiscountPct: arch.customDiscountPct,
      creditGrants: arch.creditGrants,
      status: arch.status,
      billingCycleStart: cycleStart.toISOString(),
      createdAt: new Date(cycleStart.getTime() - 45 * 86400_000).toISOString(),
    };
    db.upsertCustomer(customer);
    customers.push(customer);

    const plan = planMap.get(arch.planId)!;

    for (let i = 0; i < arch.eventsCount; i++) {
      // Spread events realistically across the past 30 days with mild recent growth
      const dayOffset = Math.min(29, Math.floor(Math.pow(rng(), 0.88) * 30));
      const hour = Math.floor(rng() * 24);
      const minute = Math.floor(rng() * 60);
      const ts = new Date(cycleStart.getTime() + dayOffset * 86400_000 + hour * 3600_000 + minute * 60_000);

      let feature: FeatureKey;
      let modelId: string;
      let inputTokens: number;
      let outputTokens: number;
      let cachedRatio: number;
      let toolCalls: number;

      const r = rng();

      if (arch.profile === 'underwater_research') {
        // Multi-step Claude Opus 5.5 & GPT-6.3 Astra deep research trajectories (10-18 turns per run)
        if (r < 0.56) {
          feature = 'deep_research';
          modelId = rng() < 0.78 ? 'claude-opus-5-5' : 'gpt-6.3-astra';
          inputTokens = Math.round(180_000 + rng() * 210_000);
          outputTokens = Math.round(18_000 + rng() * 26_000);
          cachedRatio = rng() * 0.08;
          toolCalls = Math.floor(6 + rng() * 10);
        } else if (r < 0.85) {
          feature = 'agent_workflow';
          modelId = 'claude-opus-5-5';
          inputTokens = Math.round(140_000 + rng() * 160_000);
          outputTokens = Math.round(14_000 + rng() * 20_000);
          cachedRatio = rng() * 0.1;
          toolCalls = Math.floor(8 + rng() * 12);
        } else {
          feature = 'doc_extract';
          modelId = 'claude-sonnet-5-5';
          inputTokens = Math.round(90_000 + rng() * 65_000);
          outputTokens = Math.round(7_000 + rng() * 7_000);
          cachedRatio = rng() * 0.15;
          toolCalls = 2;
        }
      } else if (arch.profile === 'underwater_agent') {
        // Runaway multi-turn autonomous agent loops burning frontier models + sandbox execs
        const scaleFactor = arch.planId === 'scale' ? 2.4 : 0.95;
        if (r < 0.62) {
          feature = 'agent_workflow';
          modelId = rng() < 0.6 ? 'claude-opus-5-5' : 'gpt-6.3-astra';
          inputTokens = Math.round((140_000 + rng() * 165_000) * scaleFactor);
          outputTokens = Math.round((14_000 + rng() * 21_000) * scaleFactor);
          cachedRatio = rng() * 0.1;
          toolCalls = Math.floor((8 + rng() * 14) * scaleFactor);
        } else if (r < 0.86) {
          feature = 'code_review';
          modelId = 'gpt-6.3-astra';
          inputTokens = Math.round((95_000 + rng() * 100_000) * scaleFactor);
          outputTokens = Math.round((10_000 + rng() * 13_000) * scaleFactor);
          cachedRatio = rng() * 0.12;
          toolCalls = Math.floor(4 + rng() * 6);
        } else {
          feature = 'chat_assist';
          modelId = 'claude-sonnet-5-5';
          inputTokens = Math.round((45_000 + rng() * 50_000) * scaleFactor);
          outputTokens = Math.round((5_000 + rng() * 6_000) * scaleFactor);
          cachedRatio = rng() * 0.2;
          toolCalls = 1;
        }
      } else if (arch.profile === 'thin_enterprise') {
        // High-volume enterprise deployments with heavy multi-agent orchestration (38-49% gross margin)
        if (r < 0.38) {
          feature = 'agent_workflow';
          modelId = rng() < 0.52 ? 'claude-opus-5-5' : 'gpt-6.3-astra';
          inputTokens = Math.round(420_000 + rng() * 440_000);
          outputTokens = Math.round(46_000 + rng() * 54_000);
          cachedRatio = 0.08 + rng() * 0.15;
          toolCalls = Math.floor(14 + rng() * 20);
        } else if (r < 0.7) {
          feature = 'deep_research';
          modelId = rng() < 0.55 ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
          inputTokens = Math.round(360_000 + rng() * 340_000);
          outputTokens = Math.round(36_000 + rng() * 44_000);
          cachedRatio = 0.12 + rng() * 0.18;
          toolCalls = Math.floor(8 + rng() * 14);
        } else if (r < 0.88) {
          feature = 'code_review';
          modelId = 'claude-sonnet-5-5';
          inputTokens = Math.round(180_000 + rng() * 160_000);
          outputTokens = Math.round(20_000 + rng() * 22_000);
          cachedRatio = 0.18 + rng() * 0.2;
          toolCalls = 4;
        } else {
          feature = 'doc_extract';
          modelId = 'gemini-4-hydrogen';
          inputTokens = Math.round(160_000 + rng() * 140_000);
          outputTokens = Math.round(14_000 + rng() * 14_000);
          cachedRatio = 0.2;
          toolCalls = 2;
        }
      } else if (arch.profile === 'thin_growth') {
        const tierMult = arch.planId === 'scale' ? 2.1 : 1.0;
        if (r < 0.36) {
          feature = 'agent_workflow';
          modelId = rng() < 0.55 ? 'gpt-6.3-astra' : 'claude-opus-5-5';
          inputTokens = Math.round((165_000 + rng() * 175_000) * tierMult);
          outputTokens = Math.round((18_000 + rng() * 22_000) * tierMult);
          cachedRatio = 0.12 + rng() * 0.14;
          toolCalls = Math.floor((6 + rng() * 10) * tierMult);
        } else if (r < 0.66) {
          feature = 'code_review';
          modelId = rng() < 0.45 ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
          inputTokens = Math.round((120_000 + rng() * 130_000) * tierMult);
          outputTokens = Math.round((14_000 + rng() * 17_000) * tierMult);
          cachedRatio = 0.15 + rng() * 0.18;
          toolCalls = 3;
        } else if (r < 0.86) {
          feature = 'doc_extract';
          modelId = 'gemini-4-hydrogen';
          inputTokens = Math.round((95_000 + rng() * 85_000) * tierMult);
          outputTokens = Math.round((9_000 + rng() * 10_000) * tierMult);
          cachedRatio = 0.2;
          toolCalls = 2;
        } else {
          feature = 'chat_assist';
          modelId = 'claude-sonnet-5-5';
          inputTokens = Math.round((45_000 + rng() * 45_000) * tierMult);
          outputTokens = Math.round((5_000 + rng() * 5_500) * tierMult);
          cachedRatio = 0.25;
          toolCalls = 0;
        }
      } else {
        // Healthy core: disciplined routing across balanced & fast models (70-86% gross margin)
        const tierScale =
          arch.planId === 'enterprise'
            ? 4.2
            : arch.planId === 'scale'
              ? 2.2
              : arch.planId === 'pro'
                ? 1.15
                : 0.65;
        if (r < 0.24) {
          feature = 'agent_workflow';
          modelId = 'claude-sonnet-5-5';
          inputTokens = Math.round((95_000 + rng() * 85_000) * tierScale);
          outputTokens = Math.round((11_000 + rng() * 11_000) * tierScale);
          cachedRatio = 0.35 + rng() * 0.25;
          toolCalls = Math.floor((3 + rng() * 5) * tierScale);
        } else if (r < 0.5) {
          feature = 'code_review';
          modelId = rng() < 0.5 ? 'gemini-4-hydrogen' : 'claude-sonnet-5-5';
          inputTokens = Math.round((80_000 + rng() * 75_000) * tierScale);
          outputTokens = Math.round((9_000 + rng() * 9_000) * tierScale);
          cachedRatio = 0.35 + rng() * 0.25;
          toolCalls = 2;
        } else if (r < 0.78) {
          feature = 'doc_extract';
          modelId = rng() < 0.6 ? 'gemini-3.5-flash-lite' : 'claude-haiku-5-5';
          inputTokens = Math.round((90_000 + rng() * 70_000) * tierScale);
          outputTokens = Math.round((8_000 + rng() * 8_000) * tierScale);
          cachedRatio = 0.4 + rng() * 0.2;
          toolCalls = 1;
        } else {
          feature = 'chat_assist';
          modelId = rng() < 0.55 ? 'gpt-6.1-terra' : 'gemini-3.5-flash-lite';
          inputTokens = Math.round((35_000 + rng() * 40_000) * tierScale);
          outputTokens = Math.round((4_000 + rng() * 5_000) * tierScale);
          cachedRatio = 0.45 + rng() * 0.25;
          toolCalls = 0;
        }
      }

      const rate = rateMap.get(modelId)!;
      const cachedTokens = Math.round(inputTokens * cachedRatio);
      const cogsUsd = computeEventCogsUsd(rate, inputTokens, outputTokens, cachedTokens, toolCalls);
      const creditsBurned = plan.creditWeights[feature] ?? 5;

      allEvents.push({
        id: `evt_${String(eventSeq++).padStart(5, '0')}`,
        customerId: customer.id,
        feature,
        modelId: rate.id,
        provider: rate.provider,
        inputTokens,
        outputTokens,
        cachedTokens,
        toolCalls,
        cogsUsd,
        creditsBurned,
        latencyMs: Math.round(320 + rng() * 2400),
        routedFromModelId: null,
        guardrailAction: 'allow',
        createdAt: ts.toISOString(),
      });
    }
  }

  db.insertUsageEvents(allEvents);

  // Seed two high-value saved Replay Scenarios so users can immediately inspect or compare
  const routingOnlyConfig = {
    planOverrides: {},
    creditWeightMultipliers: { agent_workflow: 1.5, deep_research: 1.6 },
    routingRules: [
      {
        fromModelId: 'claude-opus-5-5',
        toModelId: 'claude-sonnet-5-5',
        shiftPct: 65,
        featureScope: 'all' as const,
      },
      {
        fromModelId: 'gpt-6.3-astra',
        toModelId: 'gpt-6.1-terra',
        shiftPct: 55,
        featureScope: 'code_review' as const,
      },
    ],
    promptCacheLiftPct: 35,
    enforceMarginFloorPct: null,
  };
  const routingOnlyRes = runPricingSimulation(
    customers,
    planMap,
    rateMap,
    allEvents,
    routingOnlyConfig,
  );
  db.saveReplayScenario({
    id: 'scen_routing_cache',
    name: 'Zero-Price-Shock Rescue (Routing + Caching)',
    notes:
      'Fixes underwater accounts purely via 65% Opus→Sonnet routing, 55% Astra→Terra code review, and 35% prompt caching without raising base SaaS prices.',
    config: routingOnlyConfig,
    summary: routingOnlyRes.summary,
    createdAt: new Date(referenceNow.getTime() - 3600_000 * 6).toISOString(),
  });

  const q1PricingConfig = {
    planOverrides: {
      starter: { monthlyBaseUsd: 199, overagePer1kCreditsUsd: 24 },
      pro: { monthlyBaseUsd: 599, overagePer1kCreditsUsd: 22 },
      scale: { monthlyBaseUsd: 1690, overagePer1kCreditsUsd: 18 },
    },
    creditWeightMultipliers: { agent_workflow: 1.75, deep_research: 1.8 },
    routingRules: [
      {
        fromModelId: 'claude-opus-5-5',
        toModelId: 'claude-sonnet-5-5',
        shiftPct: 50,
        featureScope: 'all' as const,
      },
    ],
    promptCacheLiftPct: 30,
    enforceMarginFloorPct: 55,
  };
  const q1Res = runPricingSimulation(customers, planMap, rateMap, allEvents, q1PricingConfig);
  db.saveReplayScenario({
    id: 'scen_q1_hybrid',
    name: 'Q1 Hybrid Repricing + Agent Credit Reweight',
    notes:
      'Aligns agent & deep-research credit multipliers with real inference cost and lifts overage pricing toward 78%+ blended gross margin.',
    config: q1PricingConfig,
    summary: q1Res.summary,
    createdAt: new Date(referenceNow.getTime() - 3600_000 * 2).toISOString(),
  });
}
