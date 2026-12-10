import crypto from 'node:crypto';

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

export class BallastTopUpRequiredError extends Error {
  public readonly decision: AuthorizeResponse;
  constructor(decision: AuthorizeResponse) {
    super(decision.reason || 'Ballast credit wallet exhausted; top-up required.');
    this.name = 'BallastTopUpRequiredError';
    this.decision = decision;
  }
}

export interface BallastClientConfig {
  baseUrl: string;
  apiKey?: string;
  /** Maximum ms to wait on pre-flight authorize before failing open so prod traffic never stalls */
  failOpenTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface WrappedLLMExecutionResult<T> {
  result: T;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number;
    toolCalls?: number;
  };
}

export interface WrapLLMCallOptions<T> {
  customerId: string;
  feature: FeatureKey;
  requestedModelId: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedToolCalls?: number;
  idempotencyKey?: string;
  /** Invoked with the guardrail-approved effectiveModelId (which may be auto-downgraded) */
  execute: (effectiveModelId: string) => Promise<WrappedLLMExecutionResult<T>>;
}

export interface WrapLLMCallOutput<T> {
  result: T;
  effectiveModelId: string;
  wasDowngraded: boolean;
  failedOpen: boolean;
  idempotencyKey: string;
  guardrailDecision: AuthorizeResponse;
}

export function createBallastClient(config: BallastClientConfig) {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const timeoutMs = config.failOpenTimeoutMs ?? 150;
  const fetchFn = config.fetchImpl ?? globalThis.fetch;

  const headers = (extra?: Record<string, string>): Record<string, string> => ({
    'Content-Type': 'application/json',
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    ...(extra ?? {}),
  });

  async function authorize(
    req: AuthorizeRequest,
  ): Promise<{ decision: AuthorizeResponse; failedOpen: boolean }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = performance.now();

    try {
      const res = await fetchFn(`${baseUrl}/api/v1/authorize`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(req),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Authorize HTTP ${res.status}`);
      }
      const decision = (await res.json()) as AuthorizeResponse;
      return { decision, failedOpen: false };
    } catch {
      // Production reliability guarantee: NEVER take down a customer's LLM request if Ballast edge times out
      return {
        failedOpen: true,
        decision: {
          decision: 'allow',
          effectiveModelId: req.requestedModelId,
          requestedModelId: req.requestedModelId,
          estimatedCallCogsUsd: 0,
          effectiveCallCogsUsd: 0,
          estimatedCredits: 0,
          customerMarginPct: 0,
          creditsRemaining: 0,
          triggeredPolicyId: null,
          triggeredPolicyName: null,
          reason: `Fail-open fallback after ${Math.round(performance.now() - started)}ms timeout.`,
          latencyMs: Math.round((performance.now() - started) * 10) / 10,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function reportEvent(payload: {
    idempotencyKey?: string;
    customerId: string;
    feature: FeatureKey;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number;
    toolCalls?: number;
    latencyMs?: number;
    enforceGuardrails?: boolean;
  }): Promise<{ ok: boolean; idempotentReplay?: boolean; idempotencyKey: string }> {
    const idempotencyKey = payload.idempotencyKey ?? `blk_${crypto.randomUUID()}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(timeoutMs, 100));
      try {
        const res = await fetchFn(`${baseUrl}/api/v1/events`, {
          method: 'POST',
          headers: headers({ 'Idempotency-Key': idempotencyKey }),
          body: JSON.stringify({ ...payload, idempotencyKey }),
          signal: controller.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { idempotentReplay?: boolean };
          return { ok: true, idempotentReplay: data.idempotentReplay, idempotencyKey };
        }
      } catch {
        // Retry once with identical idempotency key (zero risk of double counting)
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, idempotencyKey };
  }

  async function wrapLLMCall<T>(opts: WrapLLMCallOptions<T>): Promise<WrapLLMCallOutput<T>> {
    const idempotencyKey = opts.idempotencyKey ?? `blk_${crypto.randomUUID()}`;
    const { decision, failedOpen } = await authorize({
      customerId: opts.customerId,
      feature: opts.feature,
      requestedModelId: opts.requestedModelId,
      estimatedInputTokens: opts.estimatedInputTokens,
      estimatedOutputTokens: opts.estimatedOutputTokens,
      estimatedToolCalls: opts.estimatedToolCalls ?? 0,
    });

    if (decision.decision === 'block_and_topup') {
      throw new BallastTopUpRequiredError(decision);
    }

    const effectiveModelId = decision.effectiveModelId || opts.requestedModelId;
    const callStart = performance.now();
    const { result, usage } = await opts.execute(effectiveModelId);
    const latencyMs = Math.round(performance.now() - callStart);

    // Log double-entry usage with idempotency guarantee (enforceGuardrails: false because pre-flight already routed!)
    await reportEvent({
      idempotencyKey,
      customerId: opts.customerId,
      feature: opts.feature,
      modelId: effectiveModelId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedTokens ?? 0,
      toolCalls: usage.toolCalls ?? opts.estimatedToolCalls ?? 0,
      latencyMs,
      enforceGuardrails: false,
    });

    return {
      result,
      effectiveModelId,
      wasDowngraded: effectiveModelId !== opts.requestedModelId,
      failedOpen,
      idempotencyKey,
      guardrailDecision: decision,
    };
  }

  return {
    authorize,
    reportEvent,
    wrapLLMCall,
  };
}
