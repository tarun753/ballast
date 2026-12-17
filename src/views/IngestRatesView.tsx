import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Download,
  FileSpreadsheet,
  Save,
  Terminal,
  Upload,
  Calculator,
  AlertTriangle,
  Webhook,
} from 'lucide-react';
import type {
  CustomerEconomics,
  ModelRate,
  StripeSyncRecord,
  UsageEvent,
} from '../../shared/types.ts';
import { api, fmtUsd } from '../lib/api.ts';
import { isPublicDemo } from '../lib/leads.ts';

interface IngestRatesViewProps {
  models: ModelRate[];
  customers: CustomerEconomics[];
  onDataChanged: () => void;
}

const SAMPLE_CSV = `customer_id,feature,model_id,input_tokens,output_tokens,cached_tokens,tool_calls,timestamp
cust_meridian,deep_research,claude-opus-5-5,210000,24000,12000,8,2026-12-10T09:15:00Z
cust_meridian,agent_workflow,claude-sonnet-5-5,145000,14500,45000,4,2026-12-10T09:42:00Z
cust_quarry,agent_workflow,gpt-6.3-astra,168000,19200,8000,9,2026-12-10T10:05:00Z
cust_lumen,doc_extract,gemini-3.5-flash-lite,110000,9200,55000,1,2026-12-10T10:20:00Z
cust_helio,code_review,claude-sonnet-5-5,132000,16400,24000,3,2026-12-10T11:02:00Z`;

export const IngestRatesView: React.FC<IngestRatesViewProps> = ({
  models,
  customers,
  onDataChanged,
}) => {
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [previewResult, setPreviewResult] = useState<{
    committed: boolean;
    parsedCount: number;
    errorCount: number;
    totalCogsUsd: number;
    totalCredits: number;
    errors: { row: number; reason: string }[];
    preview: UsageEvent[];
  } | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stripe Idempotent Sync & Webhook state
  const [stripeMode, setStripeMode] = useState<'live' | 'sandbox'>('sandbox');
  const [syncLogs, setSyncLogs] = useState<StripeSyncRecord[]>([]);
  const [syncingStripe, setSyncingStripe] = useState(false);
  const [stripeFeedback, setStripeFeedback] = useState<string | null>(null);
  const [webhookCustomerId, setWebhookCustomerId] = useState(
    customers.find((c) => c.customer.status === 'throttled')?.customer.id ??
      customers[0]?.customer.id ??
      'cust_quarry',
  );

  useEffect(() => {
    api
      .getStripeSyncLog()
      .then((res) => {
        setStripeMode(res.mode);
        setSyncLogs(res.records);
      })
      .catch(() => {});
  }, []);

  const handleStripeSync = async () => {
    setSyncingStripe(true);
    setError(null);
    setStripeFeedback(null);
    try {
      const res = await api.syncStripeInvoices(true);
      setStripeMode(res.mode);
      const fresh = await api.getStripeSyncLog();
      setSyncLogs(fresh.records);
      if (res.syncedCount === 0 && res.skippedDuplicateCount > 0) {
        setStripeFeedback(
          `Idempotency protected: 0 new charges created (${res.skippedDuplicateCount} already synced for this cycle).`,
        );
      } else {
        setStripeFeedback(
          `Synced ${res.syncedCount} invoice items (${fmtUsd(res.totalSyncedUsd, 2)}) to Stripe (${res.mode} mode). Re-click to verify zero duplicate billing.`,
        );
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingStripe(false);
    }
  };

  const handleSimulateTopupWebhook = async () => {
    setSyncingStripe(true);
    setError(null);
    setStripeFeedback(null);
    try {
      const evtId = `evt_topup_${Date.now().toString(36)}`;
      const res = await api.sendStripeWebhook({
        id: evtId,
        type: 'checkout.session.completed',
        customerId: webhookCustomerId,
        amountUsd: 350,
        creditsPurchased: 25000,
      });
      const fresh = await api.getStripeSyncLog();
      setSyncLogs(fresh.records);
      setStripeFeedback(
        `Webhook ${evtId} reconciled: +25,000 credits added ($350 top-up). Account status is now "${res.customerStatusAfter}".`,
      );
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingStripe(false);
    }
  };

  // Editable model rate drafts
  const [drafts, setDrafts] = useState<Record<string, { in: number; out: number; cached: number }>>(
    () =>
      Object.fromEntries(
        models.map((m) => [
          m.id,
          { in: m.inputPer1M, out: m.outputPer1M, cached: m.cachedInputPer1M },
        ]),
      ),
  );
  const [savedModelId, setSavedModelId] = useState<string | null>(null);

  // ROI Calculator state
  const [monthlyAiSpend, setMonthlyAiSpend] = useState(45000);
  const [companyArr, setCompanyArr] = useState(2400000);
  const estMonthlyRecovery = Math.round(monthlyAiSpend * 0.28);
  const recommendedTier =
    companyArr >= 5_000_000
      ? { name: 'Scale', price: 2490 }
      : companyArr >= 1_000_000
        ? { name: 'Growth', price: 990 }
        : { name: 'Seed', price: 349 };
  const roiMultiple = (estMonthlyRecovery / recommendedTier.price).toFixed(1);

  const runCsvAction = async (commit: boolean) => {
    setIngesting(true);
    setError(null);
    try {
      const res = await api.ingestCsv(csvText, commit);
      setPreviewResult(res);
      if (commit && res.parsedCount > 0) {
        onDataChanged();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIngesting(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
        setPreviewResult(null);
      }
    };
    reader.readAsText(file);
  };

  const handleSaveModelRate = async (model: ModelRate) => {
    const d = drafts[model.id];
    if (!d) return;
    try {
      await api.updateModelRate(model.id, {
        inputPer1M: d.in,
        outputPer1M: d.out,
        cachedInputPer1M: d.cached,
      });
      setSavedModelId(model.id);
      setTimeout(() => setSavedModelId(null), 1800);
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg bg-[#FCECEB] border border-[#F2C3C0] text-xs text-[#B42318] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Top Row: CSV Importer + Board Pack Exports */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 ledger-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#151513]">
                {isPublicDemo ? 'Import Usage Logs (CSV), sample data only' : 'Import Real Usage Logs (CSV)'}
              </h2>
              <p className="text-xs text-[#5C5951] mt-0.5">
                {isPublicDemo
                  ? 'This public demo sends what you paste here to a shared server and only accepts the sample customers. For your own data, use “Check my customers” above.'
                  : 'Audit your own OpenAI, Anthropic, or Gemini logs locally. Data stays inside your SQLite ledger—nothing leaves this machine.'}
              </p>
            </div>
            {!isPublicDemo && <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Upload .csv
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>}
          </div>

          <textarea
            rows={7}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setPreviewResult(null);
            }}
            aria-label="CSV usage events input"
            className="w-full p-3 text-[11px] mono-num bg-[#F7F6F2] border border-[#D8D4C8] rounded-md leading-relaxed"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setCsvText(SAMPLE_CSV);
                setPreviewResult(null);
              }}
              className="text-xs text-[#5C5951] underline underline-offset-4 hover:text-[#151513]"
            >
              Load sample 5-row multi-provider batch
            </button>
            <div className="flex items-center gap-2">
              <button
                onClick={() => runCsvAction(false)}
                disabled={ingesting}
                className="px-3.5 py-2 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9]"
              >
                Dry-Run Validate
              </button>
              <button
                onClick={() => runCsvAction(true)}
                disabled={ingesting}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2C2C27]"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Commit to SQLite Ledger
              </button>
            </div>
          </div>

          {previewResult && (
            <div
              className={`p-3.5 rounded-lg border text-xs space-y-2 ${
                previewResult.committed
                  ? 'bg-[#EBF6F1] border-[#BEE3D2]'
                  : 'bg-[#F7F6F2] border-[#D8D4C8]'
              }`}
            >
              <div className="flex items-center justify-between font-semibold text-[#151513]">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-[#136346]" />
                  {previewResult.committed
                    ? `Committed ${previewResult.parsedCount} double-entry runs to SQLite`
                    : `Dry-Run OK: ${previewResult.parsedCount} valid rows (${previewResult.errorCount} errors)`}
                </span>
                <span className="mono-num">
                  +{fmtUsd(previewResult.totalCogsUsd, 2)} COGS · {previewResult.totalCredits} cr
                </span>
              </div>
              {previewResult.errors.length > 0 && (
                <ul className="list-disc pl-5 text-[#B42318] space-y-0.5">
                  {previewResult.errors.map((e, idx) => (
                    <li key={idx}>
                      Row {e.row}: {e.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Right: Exports + Ballast Pricing ROI Estimator */}
        <div className="lg:col-span-5 space-y-4">
          <div className="ledger-card p-5 space-y-3">
            <h2 className="text-base font-semibold text-[#151513]">Audit &amp; CFO Exports</h2>
            <p className="text-xs text-[#5C5951]">
              Download live unit-economics ledgers and invoice schedules directly from SQLite.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <a
                href="/api/v1/export/customers.csv"
                download="ballast-unit-economics.csv"
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] text-[#151513]"
              >
                <Download className="w-3.5 h-3.5" />
                Customer Margins (.csv)
              </a>
              <a
                href="/api/v1/export/board-pack.json"
                download="ballast-board-pack.json"
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-medium rounded-md bg-[#151513] hover:bg-[#2C2C27] text-[#FFFFFF]"
              >
                <Download className="w-3.5 h-3.5" />
                CFO Board Pack (.json)
              </a>
            </div>
          </div>

          <div className="ledger-card p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Calculator className="w-4 h-4 text-[#1D4ED8]" />
              <h2 className="text-base font-semibold text-[#151513]">
                Ballast Zero-Revenue-Tax ROI
              </h2>
            </div>
            <p className="text-xs text-[#5C5951]">
              Flat predictable pricing—never a percentage tax on your billed ARR.
            </p>

            <div className="space-y-3 text-xs">
              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-[#5C5951]">Your Monthly LLM &amp; Tool Spend</span>
                  <span className="mono-num font-semibold">{fmtUsd(monthlyAiSpend, 0)}/mo</span>
                </div>
                <input
                  type="range"
                  min={5000}
                  max={250000}
                  step={5000}
                  value={monthlyAiSpend}
                  onChange={(e) => setMonthlyAiSpend(Number(e.target.value))}
                  aria-label="Your monthly AI spend"
                  className="w-full ballast-slider"
                />
              </div>

              <div>
                <div className="flex justify-between mb-1">
                  <span className="text-[#5C5951]">Your Annual Recurring Revenue</span>
                  <span className="mono-num font-semibold">
                    ${(companyArr / 1_000_000).toFixed(1)}M ARR
                  </span>
                </div>
                <input
                  type="range"
                  min={200000}
                  max={15000000}
                  step={200000}
                  value={companyArr}
                  onChange={(e) => setCompanyArr(Number(e.target.value))}
                  aria-label="Your annual recurring revenue"
                  className="w-full ballast-slider"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[#F7F6F2] border border-[#E4E1D8] flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-[#5C5951]">
                  Recommended Tier: {recommendedTier.name}
                </div>
                <div className="mono-num text-lg font-semibold text-[#151513]">
                  {fmtUsd(recommendedTier.price, 0)}
                  <span className="text-xs font-normal text-[#5C5951]">/mo flat</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] uppercase tracking-wider text-[#136346]">
                  Est. Margin Recovery (~28%)
                </div>
                <div className="mono-num text-lg font-semibold text-[#136346]">
                  +{fmtUsd(estMonthlyRecovery, 0)}/mo
                </div>
                <div className="mono-num text-[11px] text-[#5C5951]">{roiMultiple}× monthly ROI</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Stripe Idempotent Invoice Sync & Fail-Open SDK Moat Section */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 ledger-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#1D4ED8]">
                <CreditCard className="w-3.5 h-3.5" />
                Stripe Billing &amp; Webhook Reconciliation
              </div>
              <h2 className="text-base font-semibold text-[#151513] mt-0.5">
                Idempotent Stripe Invoice Sync (Zero Double-Billing)
              </h2>
              <p className="text-xs text-[#5C5951] mt-0.5">
                Every synced invoice item carries a deterministic cycle idempotency key. Re-running
                sync or retrying webhooks never double-charges a customer.
              </p>
            </div>
            <span className="mono-num text-[11px] px-2.5 py-1 rounded bg-[#F0EFE9] border border-[#E4E1D8] text-[#151513]">
              mode: {stripeMode}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={handleStripeSync}
              disabled={syncingStripe}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2C2C27] disabled:opacity-50"
            >
              <CreditCard className="w-3.5 h-3.5" />
              {syncingStripe ? 'Syncing…' : 'Sync Cycle Invoices to Stripe'}
            </button>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={webhookCustomerId}
                onChange={(e) => setWebhookCustomerId(e.target.value)}
                aria-label="Select customer for Stripe top-up webhook"
                className="px-2.5 py-2 text-xs bg-[#F7F6F2] border border-[#D8D4C8] rounded-md"
              >
                {customers.map((c) => (
                  <option key={c.customer.id} value={c.customer.id}>
                    {c.customer.name} ({c.customer.status})
                  </option>
                ))}
              </select>
              <button
                onClick={handleSimulateTopupWebhook}
                disabled={syncingStripe}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] disabled:opacity-50"
              >
                <Webhook className="w-3.5 h-3.5" />
                Simulate $350 Credit Top-Up Webhook
              </button>
            </div>
          </div>

          {stripeFeedback && (
            <div className="p-3 rounded-lg bg-[#EBF6F1] border border-[#BEE3D2] text-xs text-[#136346] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{stripeFeedback}</span>
            </div>
          )}

          {syncLogs.length > 0 && (
            <div className="border border-[#E4E1D8] rounded-lg overflow-hidden">
              <div className="px-3 py-2 bg-[#F7F6F2] border-b border-[#E4E1D8] text-[11px] font-medium text-[#5C5951] flex justify-between">
                <span>Stripe Reconciliation Audit Log</span>
                <span className="mono-num">{syncLogs.length} entries</span>
              </div>
              <div className="divide-y divide-[#EFECE4] max-h-48 overflow-y-auto text-xs">
                {syncLogs.slice(0, 12).map((rec) => (
                  <div
                    key={rec.id}
                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[#151513] truncate">
                        {rec.customerName}{' '}
                        <span className="mono-num text-[10px] text-[#847F75]">
                          {rec.stripeObjectId}
                        </span>
                      </div>
                      <div className="mono-num text-[10px] text-[#5C5951] truncate">
                        key: {rec.idempotencyKey}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="mono-num font-semibold text-[#151513]">
                        {fmtUsd(rec.amountUsd)}
                        {rec.creditsDelta > 0 ? ` (+${rec.creditsDelta.toLocaleString()} cr)` : ''}
                      </div>
                      <span className="mono-num text-[10px] text-[#136346]">{rec.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Drop-In Fail-Open SDK & Local CLI Card */}
        <div className="lg:col-span-5 ledger-card overflow-hidden">
          <div className="px-4 py-3 bg-[#151513] text-[#F7F6F2] flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Terminal className="w-3.5 h-3.5 text-[#4ADE80]" />
              @ballast/sdk (Fail-Open) &amp; Local Audit CLI
            </span>
            <span className="mono-num text-[10px] text-[#A9A59B]">150ms fail-open SLA</span>
          </div>
          <div className="p-4 bg-[#1E1E1B] text-[#E6E4DC] space-y-3 text-[11px] mono-num">
            <div className="text-[#A9A59B]"># 1. Free 30-second offline margin audit CLI</div>
            <pre className="p-2.5 rounded bg-black/40 overflow-x-auto text-[#4ADE80]">
              <code>npm run audit:cli -- --file ./your-llm-usage.csv</code>
            </pre>
            <div className="text-[#A9A59B]"># 2. Fail-open LLM wrapper (packages/sdk/index.ts)</div>
            <pre className="p-2.5 rounded bg-black/40 overflow-x-auto leading-relaxed">
              <code>{`const ballast = createBallastClient({
  baseUrl: 'http://127.0.0.1:3840',
  failOpenTimeoutMs: 150, // never stalls prod
});

const out = await ballast.wrapLLMCall({
  customerId: 'cust_meridian',
  feature: 'agent_workflow',
  requestedModelId: 'claude-opus-5-5',
  estimatedInputTokens: 120_000,
  estimatedOutputTokens: 14_000,
  execute: (model) => callAnthropic(model, prompt),
});`}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Live Provider Model Rate Card Table */}
      <section className="ledger-card overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-[#E4E1D8]">
          <h2 className="text-base font-semibold text-[#151513]">
            Provider Model Rate Cards ($ / 1M Tokens)
          </h2>
          <p className="text-xs text-[#5C5951] mt-0.5">
            Update negotiated enterprise discounts or new model pricing. Changes immediately govern
            all Pricing Replayer runs and newly ingested events.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F7F6F2] text-[#5C5951] border-b border-[#E4E1D8]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Model</th>
                <th className="py-2.5 px-3 font-medium">Tier</th>
                <th className="py-2.5 px-3 font-medium">Input ($/1M)</th>
                <th className="py-2.5 px-3 font-medium">Output ($/1M)</th>
                <th className="py-2.5 px-3 font-medium">Cached In ($/1M)</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE4]">
              {models
                .filter((m) => m.tier !== 'tool')
                .map((m) => {
                  const d = drafts[m.id] ?? {
                    in: m.inputPer1M,
                    out: m.outputPer1M,
                    cached: m.cachedInputPer1M,
                  };
                  return (
                    <tr key={m.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-[#151513]">{m.displayName}</div>
                        <div className="mono-num text-[10px] text-[#847F75]">
                          {m.id} · {m.provider}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded bg-[#F0EFE9] text-[#5C5951] text-[10px] uppercase font-medium">
                          {m.tier}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.05"
                          value={d.in}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [m.id]: { ...d, in: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                          aria-label={`${m.displayName} input price`}
                          className="w-24 px-2 py-1 mono-num bg-[#F7F6F2] border border-[#D8D4C8] rounded"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.1"
                          value={d.out}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [m.id]: { ...d, out: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                          aria-label={`${m.displayName} output price`}
                          className="w-24 px-2 py-1 mono-num bg-[#F7F6F2] border border-[#D8D4C8] rounded"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.05"
                          value={d.cached}
                          onChange={(e) =>
                            setDrafts((prev) => ({
                              ...prev,
                              [m.id]: { ...d, cached: Math.max(0, Number(e.target.value) || 0) },
                            }))
                          }
                          aria-label={`${m.displayName} cached input price`}
                          className="w-24 px-2 py-1 mono-num bg-[#F7F6F2] border border-[#D8D4C8] rounded"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          onClick={() => handleSaveModelRate(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#151513] hover:text-[#FFFFFF] hover:border-[#151513] transition-colors font-medium text-[11px]"
                        >
                          <Save className="w-3 h-3" />
                          {savedModelId === m.id ? 'Saved' : 'Save'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
