export type ProviderName = 'anthropic' | 'openai' | 'google' | 'tool';
export type ModelTier = 'frontier' | 'balanced' | 'fast' | 'tool';
export type FeatureKey =
  | 'agent_workflow'
  | 'deep_research'
  | 'code_review'
  | 'doc_extract'
  | 'chat_assist';

export type GuardrailAction =
  | 'allow'
  | 'downgrade_model'
  | 'throttle'
  | 'block_and_topup'
  | 'alert_only';

export type PolicyType =
  | 'margin_floor'
  | 'runaway_cost'
  | 'credit_exhaustion'
  | 'model_budget';

export type MarginBand = 'healthy' | 'thin' | 'underwater';

export interface ModelRate {
  id: string;
  provider: ProviderName;
  displayName: string;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
  perCallFee: number;
  tier: ModelTier;
  fallbackModelId: string | null;
}

export interface PricingPlan {
  id: string;
  name: string;
  monthlyBaseUsd: number;
  includedCredits: number;
  overagePer1kCreditsUsd: number;
  perSeatUsd: number;
  creditWeights: Record<FeatureKey, number>;
  defaultMarginFloorPct: number;
}

export interface Customer {
  id: string;
  name: string;
  domain: string;
  segment: 'Startup' | 'Mid-Market' | 'Enterprise';
  planId: string;
  seats: number;
  customDiscountPct: number;
  creditGrants: number;
  status: 'active' | 'at_risk' | 'throttled';
  billingCycleStart: string;
  createdAt: string;
}

export interface UsageEvent {
  id: string;
  idempotencyKey?: string | null;
  customerId: string;
  feature: FeatureKey;
  modelId: string;
  provider: ProviderName;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  toolCalls: number;
  cogsUsd: number;
  creditsBurned: number;
  latencyMs: number;
  routedFromModelId: string | null;
  guardrailAction: GuardrailAction;
  createdAt: string;
}

export interface StripeSyncRecord {
  id: string;
  idempotencyKey: string;
  customerId: string;
  customerName: string;
  syncType: 'overage_invoice_item' | 'credit_topup_webhook' | 'subscription_update';
  amountUsd: number;
  creditsDelta: number;
  stripeObjectId: string;
  mode: 'live' | 'sandbox';
  status: 'synced' | 'reconciled' | 'skipped_duplicate';
  payloadJson: string;
  createdAt: string;
}

export interface GuardrailPolicy {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  policyType: PolicyType;
  planScope: string;
  featureScope: string;
  thresholdValue: number;
  action: GuardrailAction;
  fallbackModelId: string | null;
  triggerCount: number;
  estimatedSavedUsd: number;
}

export interface CustomerEconomics {
  customer: Customer;
  planName: string;
  baseRevenueUsd: number;
  seatRevenueUsd: number;
  overageRevenueUsd: number;
  recognizedRevenueUsd: number;
  totalCogsUsd: number;
  grossProfitUsd: number;
  grossMarginPct: number;
  creditsIncluded: number;
  creditsGranted: number;
  creditsBurned: number;
  creditsRemaining: number;
  creditUtilizationPct: number;
  eventCount: number;
  statusBand: MarginBand;
  topCostFeature: FeatureKey | null;
  topCostModel: string | null;
  cogsPer1kCreditsUsd: number;
}

export interface DailySeriesPoint {
  date: string;
  revenueAccruedUsd: number;
  cogsUsd: number;
  grossMarginPct: number;
  events: number;
}

export interface BreakdownRow {
  key: string;
  label: string;
  cogsUsd: number;
  creditsBurned: number;
  eventCount: number;
  shareOfCogsPct: number;
  avgCostPerEventUsd: number;
}

export interface PortfolioOverview {
  totalMrrUsd: number;
  totalBaseRevenueUsd: number;
  totalOverageRevenueUsd: number;
  totalCogsUsd: number;
  totalGrossProfitUsd: number;
  portfolioGrossMarginPct: number;
  underwaterAccountCount: number;
  thinMarginAccountCount: number;
  healthyAccountCount: number;
  underwaterBurnUsd: number;
  totalEvents: number;
  totalCreditsBurned: number;
  guardrailSavingsUsd: number;
  dailySeries: DailySeriesPoint[];
  byFeature: BreakdownRow[];
  byModel: BreakdownRow[];
  customers: CustomerEconomics[];
}

export interface PlanOverride {
  monthlyBaseUsd?: number;
  includedCredits?: number;
  overagePer1kCreditsUsd?: number;
  perSeatUsd?: number;
}

export interface RoutingRule {
  fromModelId: string;
  toModelId: string;
  shiftPct: number; // 0 to 100
  featureScope: 'all' | FeatureKey;
}

export interface SimulationConfig {
  planOverrides: Record<string, PlanOverride>;
  creditWeightMultipliers: Partial<Record<FeatureKey, number>>;
  routingRules: RoutingRule[];
  promptCacheLiftPct: number; // 0 to 70 additional input tokens served from cache
  enforceMarginFloorPct: number | null; // if set, simulates downgrading frontier calls on accounts below floor
}

export interface CustomerReplayDelta {
  customerId: string;
  customerName: string;
  planId: string;
  planName: string;
  beforeRevenueUsd: number;
  afterRevenueUsd: number;
  revenueDeltaUsd: number;
  billChangePct: number;
  beforeCogsUsd: number;
  afterCogsUsd: number;
  cogsSavingsUsd: number;
  beforeMarginPct: number;
  afterMarginPct: number;
  marginDeltaPts: number;
  beforeBand: MarginBand;
  afterBand: MarginBand;
  churnShockRisk: 'none' | 'low' | 'moderate' | 'high';
}

export interface SimulationSummary {
  beforeMrrUsd: number;
  afterMrrUsd: number;
  mrrDeltaUsd: number;
  beforeCogsUsd: number;
  afterCogsUsd: number;
  cogsSavedUsd: number;
  beforeGrossProfitUsd: number;
  afterGrossProfitUsd: number;
  netMarginLiftUsd: number;
  beforeGrossMarginPct: number;
  afterGrossMarginPct: number;
  marginLiftPts: number;
  beforeUnderwaterCount: number;
  afterUnderwaterCount: number;
  highChurnShockCount: number;
  replayDurationMs: number;
  eventsReplayed: number;
}

export interface SimulationResult {
  config: SimulationConfig;
  summary: SimulationSummary;
  customers: CustomerReplayDelta[];
}

export interface ReplayScenario {
  id: string;
  name: string;
  notes: string;
  config: SimulationConfig;
  summary: SimulationSummary;
  createdAt: string;
}

export interface AuthorizeRequest {
  customerId: string;
  feature: FeatureKey;
  requestedModelId: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedToolCalls?: number;
}

export interface AuthorizeResponse {
  decision: GuardrailAction;
  effectiveModelId: string;
  requestedModelId: string;
  estimatedCallCogsUsd: number;
  effectiveCallCogsUsd: number;
  estimatedCredits: number;
  customerMarginPct: number;
  creditsRemaining: number;
  triggeredPolicyId: string | null;
  triggeredPolicyName: string | null;
  reason: string;
  latencyMs: number;
}

export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unit: string;
  unitPriceUsd: number;
  amountUsd: number;
}

export interface CustomerInvoicePreview {
  customerId: string;
  customerName: string;
  planName: string;
  periodStart: string;
  periodEnd: string;
  lineItems: InvoiceLineItem[];
  subtotalUsd: number;
  discountPct: number;
  discountUsd: number;
  totalDueUsd: number;
  associatedCogsUsd: number;
  projectedGrossMarginPct: number;
}

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  agent_workflow: 'Autonomous Agent Run',
  deep_research: 'Deep Research Synthesis',
  code_review: 'PR & Code Review',
  doc_extract: 'Document Extraction',
  chat_assist: 'Copilot Chat Assist',
};
