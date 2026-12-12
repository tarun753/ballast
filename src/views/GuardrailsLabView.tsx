import React, { useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Flame,
  Play,
  Plus,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AuthorizeResponse,
  CustomerEconomics,
  FeatureKey,
  GuardrailAction,
  GuardrailPolicy,
  ModelRate,
  PolicyType,
  PricingPlan,
} from '../../shared/types.ts';
import { FEATURE_LABELS } from '../../shared/types.ts';
import { api, fmtPct, fmtUsd } from '../lib/api.ts';

interface GuardrailsLabViewProps {
  policies: GuardrailPolicy[];
  customers: CustomerEconomics[];
  models: ModelRate[];
  plans: PricingPlan[];
  onRefresh: () => void;
}

export const GuardrailsLabView: React.FC<GuardrailsLabViewProps> = ({
  policies,
  customers,
  models,
  plans,
  onRefresh,
}) => {
  // Interactive API Lab state
  const [customerId, setCustomerId] = useState(customers[0]?.customer.id ?? 'cust_meridian');
  const [feature, setFeature] = useState<FeatureKey>('agent_workflow');
  const [modelId, setModelId] = useState('claude-opus-5-5');
  const [inputTokens, setInputTokens] = useState(145_000);
  const [outputTokens, setOutputTokens] = useState(16_000);
  const [toolCalls, setToolCalls] = useState(6);
  const [enforceGuardrails, setEnforceGuardrails] = useState(true);

  const [authResult, setAuthResult] = useState<AuthorizeResponse | null>(null);
  const [burstResult, setBurstResult] = useState<{
    ingestedCount: number;
    downgradedCount: number;
    blockedCount: number;
    estimatedSavedUsd: number;
    afterMarginPct: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New Policy form
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<PolicyType>('margin_floor');
  const [newPlanScope, setNewPlanScope] = useState('all');
  const [newFeatureScope, setNewFeatureScope] = useState('all');
  const [newThreshold, setNewThreshold] = useState(45);
  const [newAction, setNewAction] = useState<GuardrailAction>('downgrade_model');
  const [newFallback, setNewFallback] = useState('gemini-3.5-flash-lite');

  const selectedCustomer = customers.find((c) => c.customer.id === customerId) ?? customers[0];

  const handleAuthorize = async () => {
    setBusy(true);
    setError(null);
    setBurstResult(null);
    try {
      const res = await api.authorizeCall({
        customerId,
        feature,
        requestedModelId: modelId,
        estimatedInputTokens: inputTokens,
        estimatedOutputTokens: outputTokens,
        estimatedToolCalls: toolCalls,
      });
      setAuthResult(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleIngestSingle = async () => {
    setBusy(true);
    setError(null);
    setBurstResult(null);
    try {
      const res = await api.ingestEvent({
        customerId,
        feature,
        modelId,
        inputTokens,
        outputTokens,
        toolCalls,
        enforceGuardrails,
      });
      if (res.guardrailDecision) setAuthResult(res.guardrailDecision);
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRunawayBurst = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.simulateBurst({
        customerId,
        feature,
        modelId,
        count: 8,
        enforceGuardrails,
      });
      setBurstResult({
        ingestedCount: res.ingestedCount,
        downgradedCount: res.downgradedCount,
        blockedCount: res.blockedCount,
        estimatedSavedUsd: res.estimatedSavedUsd,
        afterMarginPct: res.customerEconomics.grossMarginPct,
      });
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePolicy = async (pol: GuardrailPolicy) => {
    try {
      await api.updateGuardrail(pol.id, { enabled: !pol.enabled });
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      await api.createGuardrail({
        name: newName.trim(),
        description: `Enforces ${newType.replace('_', ' ')} at threshold ${newThreshold} (${newAction.replace('_', ' ')}).`,
        enabled: true,
        policyType: newType,
        planScope: newPlanScope,
        featureScope: newFeatureScope,
        thresholdValue: newThreshold,
        action: newAction,
        fallbackModelId: newAction === 'downgrade_model' ? newFallback : null,
      });
      setNewName('');
      setShowNewForm(false);
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const sdkSnippet = `// Drop-in Ballast pre-flight margin check (<5ms)
const gate = await fetch('/api/v1/authorize', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    customerId: '${customerId}',
    feature: '${feature}',
    requestedModelId: '${modelId}',
    estimatedInputTokens: ${inputTokens},
    estimatedOutputTokens: ${outputTokens},
    estimatedToolCalls: ${toolCalls},
  }),
}).then(r => r.json());

if (gate.decision === 'block_and_topup') throw new TopUpRequiredError(gate.reason);
const modelToCall = gate.effectiveModelId; // auto-routed if margin floor tripped`;

  const copySnippet = () => {
    navigator.clipboard?.writeText(sdkSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg bg-[#FCECEB] border border-[#F2C3C0] text-xs text-[#B42318]">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Active Guardrail Policies */}
        <div className="lg:col-span-6 space-y-4">
          <div className="ledger-card p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-semibold text-[#151513]">
                  Enforceable Margin &amp; Wallet Policies
                </h2>
                <p className="text-xs text-[#5C5951]">
                  Evaluated in priority order before every LLM or autonomous agent call.
                </p>
              </div>
              <button
                onClick={() => setShowNewForm((s) => !s)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2B2B26]"
              >
                <Plus className="w-3.5 h-3.5" />
                New Policy
              </button>
            </div>

            {showNewForm && (
              <form
                onSubmit={handleCreatePolicy}
                className="mb-4 p-4 rounded-lg bg-[#F7F6F2] border border-[#D8D4C8] space-y-3 text-xs"
              >
                <div className="font-semibold text-[#151513]">Create Runtime Guardrail</div>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Policy name (e.g. Enterprise Deep Research Floor)"
                  className="w-full px-3 py-2 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <label>
                    <span className="text-[10px] text-[#5C5951] block mb-1">Rule Type</span>
                    <select
                      value={newType}
                      onChange={(e) => setNewType(e.target.value as PolicyType)}
                      className="w-full px-2 py-1.5 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    >
                      <option value="margin_floor">Margin Floor (%)</option>
                      <option value="runaway_cost">Single-Run COGS Ceiling ($)</option>
                      <option value="credit_exhaustion">Wallet Utilization Cap (%)</option>
                      <option value="model_budget">Monthly Frontier Budget ($)</option>
                    </select>
                  </label>
                  <label>
                    <span className="text-[10px] text-[#5C5951] block mb-1">Threshold</span>
                    <input
                      type="number"
                      step="0.1"
                      value={newThreshold}
                      onChange={(e) => setNewThreshold(Number(e.target.value) || 0)}
                      className="w-full px-2 py-1.5 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    />
                  </label>
                  <label>
                    <span className="text-[10px] text-[#5C5951] block mb-1">Plan Scope</span>
                    <select
                      value={newPlanScope}
                      onChange={(e) => setNewPlanScope(e.target.value)}
                      className="w-full px-2 py-1.5 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    >
                      <option value="all">All plans</option>
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span className="text-[10px] text-[#5C5951] block mb-1">Action</span>
                    <select
                      value={newAction}
                      onChange={(e) => setNewAction(e.target.value as GuardrailAction)}
                      className="w-full px-2 py-1.5 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    >
                      <option value="downgrade_model">Downgrade Model</option>
                      <option value="block_and_topup">Block &amp; Prompt Top-Up</option>
                      <option value="throttle">Throttle Rate</option>
                      <option value="alert_only">Alert Only</option>
                    </select>
                  </label>
                </div>
                {newAction === 'downgrade_model' && (
                  <label className="block">
                    <span className="text-[10px] text-[#5C5951] block mb-1">Fallback Model</span>
                    <select
                      value={newFallback}
                      onChange={(e) => setNewFallback(e.target.value)}
                      className="w-full px-2 py-1.5 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    >
                      {models
                        .filter((m) => m.tier !== 'tool')
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.displayName} (${m.inputPer1M}/1M in)
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowNewForm(false)}
                    className="px-3 py-1.5 rounded-md border border-[#D8D4C8] bg-[#FFFFFF]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-md bg-[#151513] text-[#FFFFFF] font-medium"
                  >
                    Save Policy
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-3">
              {policies.map((pol) => (
                <div
                  key={pol.id}
                  className={`p-3.5 rounded-lg border transition-colors ${
                    pol.enabled
                      ? 'bg-[#FFFFFF] border-[#DCD8CD]'
                      : 'bg-[#F7F6F2] border-[#E9E6DD] opacity-75'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <div
                        className={`mt-0.5 p-1.5 rounded-md ${
                          pol.enabled
                            ? 'bg-[#EBF6F1] text-[#136346]'
                            : 'bg-[#ECEAE2] text-[#847F75]'
                        }`}
                      >
                        <Shield className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-[#151513]">{pol.name}</div>
                        <p className="text-xs text-[#5C5951] mt-0.5 leading-relaxed">
                          {pol.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => handleTogglePolicy(pol)}
                        aria-label={`Toggle ${pol.name}`}
                        className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors ${
                          pol.enabled
                            ? 'bg-[#136346] text-[#FFFFFF] border-[#136346]'
                            : 'bg-[#FFFFFF] text-[#5C5951] border-[#D8D4C8]'
                        }`}
                      >
                        {pol.enabled ? 'Active' : 'Paused'}
                      </button>
                      <button
                        onClick={async () => {
                          await api.deleteGuardrail(pol.id);
                          onRefresh();
                        }}
                        aria-label={`Delete ${pol.name}`}
                        className="p-1.5 rounded text-[#847F75] hover:text-[#B42318] hover:bg-[#FCECEB]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-[#EFECE4] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5 mono-num text-[#5C5951]">
                      <span className="px-2 py-0.5 rounded bg-[#F0EFE9] text-[#151513]">
                        scope: {pol.planScope} / {pol.featureScope}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#EDF2FE] text-[#1D4ED8]">
                        {pol.action}
                        {pol.fallbackModelId ? ` → ${pol.fallbackModelId}` : ''}
                      </span>
                    </div>
                    <div className="mono-num text-[#136346] font-medium">
                      {pol.triggerCount} trips · {fmtUsd(pol.estimatedSavedUsd, 0)} saved
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* RIGHT: Live Runtime Authorization & Agent Stress-Test Console */}
        <div className="lg:col-span-6 space-y-4">
          <div className="ledger-card p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#136346]">
                  <Activity className="w-3.5 h-3.5" />
                  Live Decision Engine
                </div>
                <h2 className="text-base font-semibold text-[#151513] mt-0.5">
                  Runtime Authorization &amp; Runaway Loop Stress Lab
                </h2>
              </div>
              {selectedCustomer && (
                <div className="text-right">
                  <div className="text-[10px] uppercase text-[#847F75]">Account Margin</div>
                  <div
                    className={`mono-num text-sm font-semibold ${
                      selectedCustomer.statusBand === 'underwater'
                        ? 'text-[#B42318]'
                        : selectedCustomer.statusBand === 'thin'
                          ? 'text-[#9A5506]'
                          : 'text-[#136346]'
                    }`}
                  >
                    {fmtPct(selectedCustomer.grossMarginPct)}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label>
                <span className="text-[#5C5951] block mb-1">Target Customer Account</span>
                <select
                  value={customerId}
                  onChange={(e) => setCustomerId(e.target.value)}
                  className="w-full px-2.5 py-2 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                >
                  {customers.map((c) => (
                    <option key={c.customer.id} value={c.customer.id}>
                      {c.customer.name} ({c.planName} · {fmtPct(c.grossMarginPct)})
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span className="text-[#5C5951] block mb-1">Requested Model</span>
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full px-2.5 py-2 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                >
                  {models
                    .filter((m) => m.tier !== 'tool')
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName} ({m.tier})
                      </option>
                    ))}
                </select>
              </label>

              <label>
                <span className="text-[#5C5951] block mb-1">Feature Endpoint</span>
                <select
                  value={feature}
                  onChange={(e) => setFeature(e.target.value as FeatureKey)}
                  className="w-full px-2.5 py-2 bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                >
                  {(Object.keys(FEATURE_LABELS) as FeatureKey[]).map((k) => (
                    <option key={k} value={k}>
                      {FEATURE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-3 gap-2">
                <label>
                  <span className="text-[10px] text-[#5C5951] block mb-1">In Tokens</span>
                  <input
                    type="number"
                    step={10000}
                    value={inputTokens}
                    onChange={(e) => setInputTokens(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full px-2 py-2 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                  />
                </label>
                <label>
                  <span className="text-[10px] text-[#5C5951] block mb-1">Out Tokens</span>
                  <input
                    type="number"
                    step={2000}
                    value={outputTokens}
                    onChange={(e) => setOutputTokens(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full px-2 py-2 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                  />
                </label>
                <label>
                  <span className="text-[10px] text-[#5C5951] block mb-1">Tools</span>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={toolCalls}
                    onChange={(e) => setToolCalls(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full px-2 py-2 mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                  />
                </label>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[#151513] cursor-pointer">
              <input
                type="checkbox"
                checked={enforceGuardrails}
                onChange={(e) => setEnforceGuardrails(e.target.checked)}
                className="rounded border-[#CFCBC0]"
              />
              Enforce active Ballast guardrails during event ingestion &amp; burst simulation
            </label>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                onClick={handleAuthorize}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2C2C27] active:translate-y-[0.5px] disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                Pre-Flight Authorize
              </button>
              <button
                onClick={handleIngestSingle}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] active:translate-y-[0.5px] disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Log Live Event to Ledger
              </button>
              <button
                onClick={handleRunawayBurst}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[#F2C3C0] bg-[#FCECEB] text-[#B42318] hover:bg-[#F9DCDA] active:translate-y-[0.5px] disabled:opacity-50"
              >
                <Flame className="w-3.5 h-3.5" />
                Fire 8-Turn Runaway Loop
              </button>
            </div>

            {/* Live Decision Output */}
            {authResult && (
              <div
                className={`p-4 rounded-lg border text-xs space-y-2.5 ${
                  authResult.decision === 'allow'
                    ? 'bg-[#EBF6F1] border-[#BEE3D2]'
                    : authResult.decision === 'block_and_topup'
                      ? 'bg-[#FCECEB] border-[#F2C3C0]'
                      : 'bg-[#EDF2FE] border-[#C7D7FE]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    {authResult.decision === 'allow' ? (
                      <ShieldCheck className="w-4 h-4 text-[#136346]" />
                    ) : (
                      <ShieldAlert className="w-4 h-4 text-[#1D4ED8]" />
                    )}
                    <span className="mono-num uppercase">{authResult.decision}</span>
                  </div>
                  <span className="mono-num text-[11px] bg-[#FFFFFF]/80 px-2 py-0.5 rounded border border-black/10">
                    {authResult.latencyMs} ms server decision
                  </span>
                </div>
                <p className="text-[#151513]">{authResult.reason}</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-black/10 mono-num text-[11px]">
                  <div>
                    <span className="text-[#5C5951] block">Effective Model</span>
                    <strong>{authResult.effectiveModelId}</strong>
                  </div>
                  <div>
                    <span className="text-[#5C5951] block">Est. Call COGS</span>
                    <strong>
                      {fmtUsd(authResult.estimatedCallCogsUsd, 4)} →{' '}
                      {fmtUsd(authResult.effectiveCallCogsUsd, 4)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[#5C5951] block">Policy</span>
                    <strong>{authResult.triggeredPolicyName ?? 'None triggered'}</strong>
                  </div>
                </div>
              </div>
            )}

            {/* Burst Result Output */}
            {burstResult && (
              <div className="p-4 rounded-lg bg-[#F7F6F2] border border-[#D8D4C8] text-xs space-y-2">
                <div className="font-semibold text-[#151513]">
                  8-Turn Agent Burst Completed &amp; Committed to SQLite
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mono-num">
                  <div>
                    <span className="text-[10px] text-[#5C5951] block">Downgraded</span>
                    <strong className="text-[#1D4ED8]">{burstResult.downgradedCount}/8</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#5C5951] block">Blocked</span>
                    <strong className="text-[#B42318]">{burstResult.blockedCount}/8</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#5C5951] block">COGS Prevented</span>
                    <strong className="text-[#136346]">
                      {fmtUsd(burstResult.estimatedSavedUsd, 2)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-[#5C5951] block">Updated Margin</span>
                    <strong>{fmtPct(burstResult.afterMarginPct)}</strong>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Copyable SDK Integration Card */}
          <div className="ledger-card overflow-hidden">
            <div className="px-4 py-2.5 bg-[#151513] text-[#F7F6F2] flex items-center justify-between text-xs">
              <span className="mono-num">ballast-sdk-middleware.ts</span>
              <button
                onClick={copySnippet}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[11px]"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy snippet'}
              </button>
            </div>
            <pre className="p-4 text-[11px] leading-relaxed mono-num bg-[#1E1E1B] text-[#E6E4DC] overflow-x-auto">
              <code>{sdkSnippet}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
