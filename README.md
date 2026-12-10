# Ballast — Margin-Protected Billing & Unit Economics for AI SaaS

**Live Demo:** https://ballast-ledger.onrender.com · **Offline CLI:** `npx ballast-audit`

Ballast is a **Double-Entry AI Margin Ledger, Live Pricing & Model-Routing Replayer, and Runtime Margin Circuit-Breaker** built for AI SaaS and agentic software companies.

## The Problem
Customers pay a predictable monthly subscription, while every LLM and autonomous agent run costs you per token and tool call. Stripe only tracks revenue; OpenAI/Anthropic/Google only send lump-sum provider bills. Heavy power users silently burn **-50% to -170% gross margin** before finance ever sees it.

## Key Capabilities
1. **Double-Entry Margin Ledger (`Margin Ledger`)**: Reconciles every LLM/tool call's exact provider COGS against each customer's hybrid subscription + seat + credit overage revenue in SQLite. Includes click-through customer detail drawers, live invoice previews, and contract/credit-grant controls.
2. **Live Historical Pricing & Routing Replayer (`Pricing Replayer`)**: Replay thousands of stored usage events in milliseconds across model-routing shifts (e.g. Opus → Sonnet), prompt caching lift, margin-floor circuit-breakers, action credit re-weighting, and plan price overrides — with customer-by-customer churn-shock risk and one-click promotion to live plans.
3. **Sub-10ms Runtime Guardrails (`Runtime Guardrails`)**: Priority-ordered pre-flight authorization API (`POST /api/v1/authorize`) that returns `allow`, `downgrade_model`, `throttle`, or `block_and_topup` before runaway agent loops drain margin, paired with an interactive stress-test console.
4. **CSV Usage Importer, Editable Rate Cards & CFO Exports (`Ingest & Rates`)**: Dry-run validate and commit real multi-provider CSV usage logs locally, tune provider $/1M token rates, and export `ballast-unit-economics.csv` and `ballast-board-pack.json`.

## Quick Start

### 1. Run the 100% Offline Audit CLI (Zero Signup)
```bash
npx ballast-audit
npx ballast-audit --file ./your-llm-usage.csv
```

### 2. Run the Full Ballast Ledger Locally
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

Run the automated unit, API, SDK, and security test suite:
```bash
npm test
```

## Deploy to Production Cloud (Fly.io / Render / Docker)
Copy `.env.example` to configure optional production security & integrations:
- `BALLAST_API_KEY`: Enforces constant-time Bearer token auth on `/api/v1/*` (leave unset for open demo mode)
- `STRIPE_SECRET_KEY`: Switches Stripe InvoiceItem sync from deterministic sandbox to live Stripe API
- `STRIPE_WEBHOOK_SECRET`: Enforces HMAC-SHA256 `Stripe-Signature` verification with 5-minute replay protection
- `BALLAST_SLACK_WEBHOOK_URL`: Sends real-time Slack alerts when a margin guardrail saves `>= $0.50`

```bash
# Fly.io (with persistent SQLite volume)
fly launch --copy-config --yes
fly secrets set BALLAST_API_KEY=bl_live_... STRIPE_SECRET_KEY=sk_... STRIPE_WEBHOOK_SECRET=whsec_...
fly deploy

# Or Docker locally
docker build -t ballast .
docker run -p 3840:3840 -v ballast_data:/data ballast
```

## Core REST API
- `GET  /api/v1/overview` — Live portfolio P&L, 30-day trend, feature/model leakage, customer economics
- `POST /api/v1/authorize` — Sub-10ms pre-flight guardrail & model-routing check
- `POST /api/v1/events` — Log double-entry inference/tool usage (with optional live guardrail enforcement)
- `POST /api/v1/events/simulate-burst` — Stress-test an escalating multi-turn agent loop
- `POST /api/v1/simulate` — Replay stored ledger events under custom pricing & routing rules
- `POST /api/v1/ingest/csv` — Dry-run validate or commit multi-provider CSV usage logs
- `GET  /api/v1/export/customers.csv` & `GET /api/v1/export/board-pack.json` — Audit & CFO exports
