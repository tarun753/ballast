# ballast-audit

**Find out which paying AI customers are secretly costing you money — in 10 seconds, 100% offline.**

Zero dependencies. Zero telemetry. Nothing leaves your laptop.

## Quick Start

```bash
# Run on the bundled sample dataset
npx ballast-audit

# Run on your own usage CSV
npx ballast-audit --file ./llm-usage.csv

# Output JSON for CI / spreadsheets
npx ballast-audit --file ./llm-usage.csv --json
```

## CSV Schema

```csv
customer,monthly_revenue_usd,model_id,input_tokens,output_tokens,cached_tokens,tool_calls
Acme Legal AI,199,claude-opus-5-5,1800000,240000,50000,45
RocketOps Agents,149,gpt-6.3-astra,4500000,620000,100000,120
BrightFin Copilot,990,claude-sonnet-5-5,12000000,1400000,4200000,80
```

Your own export probably works as it is: names like `user_id`, `plan_price`, `prompt_tokens` and `completion_tokens` are understood.

**Using a model that is not listed below?** Add a `cost_usd` column. Your own cost always wins over the built-in prices. Rows with an unknown model and no cost count as $0 and are flagged, never guessed.

Use one full month: revenue is monthly.

Supported built-in model rate cards:
`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `gpt-6.3-astra`, `gpt-6.1-terra`, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `sandbox-exec`.

## Need Live Runtime Margin Guardrails & Stripe Sync?
Pair `ballast-audit` with **`@ballast/sdk`** (fail-open `<10 ms` circuit-breaker middleware) and the **Ballast Double-Entry Margin Ledger** to auto-downgrade runaway loops and sync metered overages to Stripe with zero double-billing.

## License
MIT
