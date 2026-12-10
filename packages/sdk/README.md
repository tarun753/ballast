# @ballast/sdk

Zero-dependency TypeScript SDK for **fail-open AI margin guardrails**, **automatic model fallback**, and **idempotent double-entry usage metering**.

## Why Fail-Open & Idempotent?
- **Never stalls production:** Pre-flight `authorize()` and post-flight `reportEvent()` enforce a strict timeout (default `150 ms`). If the network or Ballast edge ever stalls, your LLM request still executes immediately (`failedOpen: true`).
- **Never double-bills:** Every metered event attaches a deterministic `Idempotency-Key` header with safe retry semantics.
- **Zero dependencies:** Uses native `fetch`, `AbortController`, and `node:crypto`.

## Install

```bash
npm install @ballast/sdk
```

## Quick Start

```ts
import { createBallastClient, BallastTopUpRequiredError } from '@ballast/sdk';

const ballast = createBallastClient({
  baseUrl: process.env.BALLAST_URL ?? 'http://127.0.0.1:3840',
  apiKey: process.env.BALLAST_API_KEY,
  failOpenTimeoutMs: 150,
});

try {
  const { result, effectiveModelId, wasDowngraded } = await ballast.wrapLLMCall({
    customerId: 'cust_meridian',
    feature: 'agent_workflow',
    requestedModelId: 'claude-opus-4-1',
    estimatedInputTokens: 120_000,
    estimatedOutputTokens: 14_000,
    estimatedToolCalls: 4,
    execute: async (model) => {
      // Call OpenAI, Anthropic, or Gemini with the guardrail-approved model
      const response = await anthropic.messages.create({ model, messages, max_tokens: 4096 });
      return {
        result: response,
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
          cachedTokens: response.usage.cache_read_input_tokens ?? 0,
        },
      };
    },
  });
} catch (err) {
  if (err instanceof BallastTopUpRequiredError) {
    // Prompt the user to purchase a credit pack via Stripe Checkout
    return showTopUpModal(err.decision.reason);
  }
  throw err;
}
```

## License
MIT
