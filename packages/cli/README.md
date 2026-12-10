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
Acme Legal AI,199,claude-opus-4-1,1800000,240000,50000,45
RocketOps Agents,149,gpt-5,4500000,620000,100000,120
BrightFin Copilot,990,claude-sonnet-4-5,12000000,1400000,4200000,80
```

Supported built-in model rate cards:
`claude-opus-4-1`, `claude-sonnet-4-5`, `claude-haiku-4-5`, `gpt-5`, `gpt-4.1-mini`, `gemini-2.5-pro`, `gemini-2.5-flash`, `sandbox-exec`.

## Need Live Runtime Margin Guardrails & Stripe Sync?
Pair `ballast-audit` with **`@ballast/sdk`** (fail-open `<10 ms` circuit-breaker middleware) and the **Ballast Double-Entry Margin Ledger** to auto-downgrade runaway loops and sync metered overages to Stripe with zero double-billing.

## License
MIT
