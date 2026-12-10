import type {
  AuthorizeRequest,
  AuthorizeResponse,
  CustomerEconomics,
  CustomerInvoicePreview,
  FeatureKey,
  GuardrailPolicy,
  ModelRate,
  PortfolioOverview,
  PricingPlan,
  ReplayScenario,
  SimulationConfig,
  SimulationResult,
  StripeSyncRecord,
  UsageEvent,
} from '../../shared/types.ts';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    let message = `Request failed (${res.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed.error) message = parsed.error;
    } catch {
      if (text) message = text.slice(0, 180);
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getOverview: () => request<PortfolioOverview>('/api/v1/overview'),
  getPlans: () => request<{ plans: PricingPlan[] }>('/api/v1/plans'),
  getModels: () => request<{ models: ModelRate[] }>('/api/v1/models'),
  updateModelRate: (
    id: string,
    payload: {
      inputPer1M: number;
      outputPer1M: number;
      cachedInputPer1M: number;
      perCallFee?: number;
      fallbackModelId?: string | null;
    },
  ) =>
    request<{ model: ModelRate }>(`/api/v1/models/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getCustomerDetail: (id: string) =>
    request<{
      economics: CustomerEconomics;
      invoice: CustomerInvoicePreview;
      recentEvents: UsageEvent[];
    }>(`/api/v1/customers/${encodeURIComponent(id)}`),

  updateCustomer: (
    id: string,
    payload: {
      planId?: string;
      seats?: number;
      customDiscountPct?: number;
      addCreditGrant?: number;
      status?: 'active' | 'at_risk' | 'throttled';
    },
  ) =>
    request<{
      economics: CustomerEconomics;
      invoice: CustomerInvoicePreview;
    }>(`/api/v1/customers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  runSimulation: (config: SimulationConfig) =>
    request<SimulationResult>('/api/v1/simulate', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  applySimulationToPlans: (config: SimulationConfig) =>
    request<{ applied: boolean; plans: PricingPlan[] }>('/api/v1/plans/apply-simulation', {
      method: 'POST',
      body: JSON.stringify(config),
    }),

  getScenarios: () => request<{ scenarios: ReplayScenario[] }>('/api/v1/scenarios'),
  saveScenario: (name: string, notes: string, config: SimulationConfig) =>
    request<{ scenario: ReplayScenario }>('/api/v1/scenarios', {
      method: 'POST',
      body: JSON.stringify({ name, notes, config }),
    }),
  deleteScenario: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/scenarios/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getGuardrails: () => request<{ policies: GuardrailPolicy[] }>('/api/v1/guardrails'),
  createGuardrail: (payload: Omit<GuardrailPolicy, 'id' | 'triggerCount' | 'estimatedSavedUsd'>) =>
    request<{ policy: GuardrailPolicy }>('/api/v1/guardrails', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGuardrail: (id: string, patch: Partial<GuardrailPolicy>) =>
    request<{ policy: GuardrailPolicy }>(`/api/v1/guardrails/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteGuardrail: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/guardrails/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  authorizeCall: (payload: AuthorizeRequest) =>
    request<AuthorizeResponse>('/api/v1/authorize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  ingestEvent: (payload: {
    customerId: string;
    feature: FeatureKey;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number;
    toolCalls?: number;
    enforceGuardrails?: boolean;
  }) =>
    request<{
      event: UsageEvent;
      guardrailDecision: AuthorizeResponse | null;
      customerEconomics: CustomerEconomics;
    }>('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  simulateBurst: (payload: {
    customerId: string;
    feature: FeatureKey;
    modelId: string;
    count: number;
    enforceGuardrails: boolean;
  }) =>
    request<{
      ingestedCount: number;
      downgradedCount: number;
      blockedCount: number;
      estimatedSavedUsd: number;
      events: UsageEvent[];
      customerEconomics: CustomerEconomics;
    }>('/api/v1/events/simulate-burst', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  ingestCsv: (csv: string, commit: boolean) =>
    request<{
      committed: boolean;
      parsedCount: number;
      errorCount: number;
      totalCogsUsd: number;
      totalCredits: number;
      errors: { row: number; reason: string }[];
      preview: UsageEvent[];
    }>('/api/v1/ingest/csv', {
      method: 'POST',
      body: JSON.stringify({ csv, commit }),
    }),

  getStripeSyncLog: () =>
    request<{ mode: 'live' | 'sandbox'; records: StripeSyncRecord[] }>('/api/v1/stripe/sync-log'),

  syncStripeInvoices: (includeCycleBase: boolean) =>
    request<{
      mode: 'live' | 'sandbox';
      syncedCount: number;
      skippedDuplicateCount: number;
      totalSyncedUsd: number;
      records: StripeSyncRecord[];
    }>('/api/v1/stripe/sync', {
      method: 'POST',
      body: JSON.stringify({ includeCycleBase }),
    }),

  sendStripeWebhook: (payload: {
    id: string;
    type: 'checkout.session.completed' | 'invoice.paid';
    customerId: string;
    amountUsd: number;
    creditsPurchased: number;
  }) =>
    request<{
      idempotentReplay: boolean;
      record: StripeSyncRecord;
      customerCreditsAfter: number;
      customerStatusAfter: string;
    }>('/api/v1/webhooks/stripe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetDemo: () => request<{ reset: boolean }>('/api/v1/reset', { method: 'POST' }),
};

export function fmtUsd(amount: number, decimals = 2): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

export function fmtCompactUsd(amount: number): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${amount < 0 ? '-' : ''}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${amount < 0 ? '-' : ''}$${(abs / 1_000).toFixed(1)}k`;
  return fmtUsd(amount, abs >= 1000 ? 0 : 2);
}

export function fmtPct(pct: number, showSign = false): string {
  const sign = showSign && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function fmtTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}
