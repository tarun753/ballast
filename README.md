# Ballast — Margin-Protected Billing & Unit Economics for AI SaaS

Ballast is a **Double-Entry AI Margin Ledger, Live Pricing & Model-Routing Replayer, and Runtime Margin Circuit-Breaker** built for AI SaaS and agentic software companies.

## The Problem
Customers pay a predictable monthly subscription, while every LLM and autonomous agent run costs you per token and tool call. Stripe only tracks revenue; OpenAI/Anthropic/Google only send lump-sum provider bills. Heavy power users silently burn **-50% to -170% gross margin** before finance ever sees it.

## Key Capabilities
1. **Double-Entry Margin Ledger (`Margin Ledger`)**: Reconciles every LLM/tool call's exact provider COGS against each customer's hybrid subscription + seat + credit overage revenue in SQLite. Includes click-through customer detail drawers, live invoice previews, and contract/credit-grant controls.
2. **Live Historical Pricing & Routing Replayer (`Pricing Replayer`)**: Replay thousands of stored usage events in milliseconds across model-routing shifts (e.g. Opus → Sonnet), prompt caching lift, margin-floor circuit-breakers, action credit re-weighting, and plan price overrides — with customer-by-customer churn-shock risk and one-click promotion to live plans.
3. **Sub-10ms Runtime Guardrails (`Runtime Guardrails`)**: Priority-ordered pre-flight authorization API (`POST /api/v1/authorize`) that returns `allow`, `downgrade_model`, `throttle`, or `block_and_topup` before runaway agent loops drain margin, paired with an interactive stress-test console.
4. **CSV Usage Importer, Editable Rate Cards & CFO Exports (`Ingest & Rates`)**: Dry-run validate and commit real multi-provider CSV usage logs locally, tune provider $/1M token rates, and export `ballast-unit-economics.csv` and `ballast-board-pack.json`.

## Quick Start

```bash
npm install
npm run build
npm start
# Open http://127.0.0.1:3840
```

For hot-reload development (API on `:3840`, Vite on `:5173`):
```bash
npm run dev
```

Run the automated unit & API integration test suite:
```bash
npm test
```

## Core REST API
- `GET  /api/v1/overview` — Live portfolio P&L, 30-day trend, feature/model leakage, customer economics
- `POST /api/v1/authorize` — Sub-10ms pre-flight guardrail & model-routing check
- `POST /api/v1/events` — Log double-entry inference/tool usage (with optional live guardrail enforcement)
- `POST /api/v1/events/simulate-burst` — Stress-test an escalating multi-turn agent loop
- `POST /api/v1/simulate` — Replay stored ledger events under custom pricing & routing rules
- `POST /api/v1/ingest/csv` — Dry-run validate or commit multi-provider CSV usage logs
- `GET  /api/v1/export/customers.csv` & `GET /api/v1/export/board-pack.json` — Audit & CFO exports
