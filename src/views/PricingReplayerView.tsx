import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  CheckCircle2,
  RotateCcw,
  Rocket,
  Sparkles,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import type {
  PricingPlan,
  ReplayScenario,
  SimulationConfig,
  SimulationResult,
} from '../../shared/types.ts';
import { api, fmtPct, fmtUsd } from '../lib/api.ts';
import { MarginShiftDumbbellChart } from '../components/Charts.tsx';

interface PricingReplayerViewProps {
  plans: PricingPlan[];
  scenarios: ReplayScenario[];
  onPlansPromoted: () => void;
  onScenariosChanged: () => void;
}

const BASELINE_CONFIG: SimulationConfig = {
  planOverrides: {},
  creditWeightMultipliers: {
    agent_workflow: 1,
    deep_research: 1,
    code_review: 1,
  },
  routingRules: [
    {
      fromModelId: 'claude-opus-5-5',
      toModelId: 'claude-sonnet-5-5',
      shiftPct: 0,
      featureScope: 'all',
    },
    {
      fromModelId: 'gpt-6.3-astra',
      toModelId: 'gpt-6.1-terra',
      shiftPct: 0,
      featureScope: 'code_review',
    },
  ],
  promptCacheLiftPct: 0,
  enforceMarginFloorPct: null,
};

export const PricingReplayerView: React.FC<PricingReplayerViewProps> = ({
  plans,
  scenarios,
  onPlansPromoted,
  onScenariosChanged,
}) => {
  const [config, setConfig] = useState<SimulationConfig>(() => {
    if (scenarios[0]?.config) {
      return {
        ...BASELINE_CONFIG,
        ...scenarios[0].config,
        routingRules:
          scenarios[0].config.routingRules.length >= 2
            ? scenarios[0].config.routingRules
            : BASELINE_CONFIG.routingRules,
      };
    }
    return {
      ...BASELINE_CONFIG,
      routingRules: [
        {
          fromModelId: 'claude-opus-5-5',
          toModelId: 'claude-sonnet-5-5',
          shiftPct: 60,
          featureScope: 'all',
        },
        {
          fromModelId: 'gpt-6.3-astra',
          toModelId: 'gpt-6.1-terra',
          shiftPct: 50,
          featureScope: 'code_review',
        },
      ],
      promptCacheLiftPct: 35,
      enforceMarginFloorPct: 45,
    };
  });

  const [result, setResult] = useState<SimulationResult | null>(null);
  const [running, setRunning] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      setRunning(true);
      setError(null);
      api
        .runSimulation(config)
        .then((res) => setResult(res))
        .catch((err: Error) => setError(err.message))
        .finally(() => setRunning(false));
    }, 60);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [config]);

  const updateRoutingShift = (index: number, shiftPct: number) => {
    setConfig((prev) => {
      const rules = [...prev.routingRules];
      if (!rules[index]) return prev;
      rules[index] = { ...rules[index], shiftPct };
      return { ...prev, routingRules: rules };
    });
  };

  const updatePlanOverride = (
    planId: string,
    field: 'monthlyBaseUsd' | 'overagePer1kCreditsUsd',
    value: number,
  ) => {
    setConfig((prev) => ({
      ...prev,
      planOverrides: {
        ...prev.planOverrides,
        [planId]: {
          ...(prev.planOverrides[planId] ?? {}),
          [field]: value,
        },
      },
    }));
  };

  const updateCreditMultiplier = (feature: 'agent_workflow' | 'deep_research', mult: number) => {
    setConfig((prev) => ({
      ...prev,
      creditWeightMultipliers: {
        ...prev.creditWeightMultipliers,
        [feature]: mult,
      },
    }));
  };

  const handleSaveScenario = async () => {
    const clean = saveName.trim();
    if (!clean) return;
    setSaving(true);
    setFeedback(null);
    try {
      await api.saveScenario(
        clean,
        `Replayed across ${result?.summary.eventsReplayed ?? 0} ledger events.`,
        config,
      );
      setSaveName('');
      setFeedback(`Saved scenario "${clean}" to SQLite.`);
      onScenariosChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handlePromotePlans = async () => {
    setPromoting(true);
    setFeedback(null);
    try {
      await api.applySimulationToPlans(config);
      setFeedback(
        'Promoted pricing overrides & credit weights into live production plans. Margin Ledger updated.',
      );
      onPlansPromoted();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPromoting(false);
    }
  };

  const loadScenario = (scen: ReplayScenario) => {
    setFeedback(`Loaded "${scen.name}".`);
    setConfig({
      planOverrides: scen.config.planOverrides ?? {},
      creditWeightMultipliers: {
        agent_workflow: scen.config.creditWeightMultipliers?.agent_workflow ?? 1,
        deep_research: scen.config.creditWeightMultipliers?.deep_research ?? 1,
        code_review: scen.config.creditWeightMultipliers?.code_review ?? 1,
      },
      routingRules: [
        scen.config.routingRules[0] ?? BASELINE_CONFIG.routingRules[0],
        scen.config.routingRules[1] ?? BASELINE_CONFIG.routingRules[1],
      ],
      promptCacheLiftPct: scen.config.promptCacheLiftPct ?? 0,
      enforceMarginFloorPct: scen.config.enforceMarginFloorPct ?? null,
    });
  };

  const summary = result?.summary;

  return (
    <div className="space-y-5">
      {/* Header & Saved Scenarios Bar */}
      <div className="ledger-card p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-[#1D4ED8]">
            <Sparkles className="w-3.5 h-3.5" />
            Live Historical Replay Workbench
          </div>
          <h2 className="text-xl font-semibold text-[#151513] mt-0.5">
            Replay pricing &amp; model-routing fixes before touching production
          </h2>
          <p className="text-xs text-[#5C5951] mt-1 max-w-2xl">
            Every slider replays your actual stored SQLite token events in real time—showing exact
            gross margin lift, customer bill shock, and underwater recovery before you ship.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setConfig(BASELINE_CONFIG);
              setFeedback('Reset levers to current production baseline.');
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] active:translate-y-[0.5px]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Baseline
          </button>
          <button
            onClick={handlePromotePlans}
            disabled={promoting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2B2B26] active:translate-y-[0.5px] disabled:opacity-50"
          >
            <Rocket className="w-3.5 h-3.5" />
            {promoting ? 'Promoting…' : 'Promote Plan Rules to Live'}
          </button>
        </div>
      </div>

      {/* Saved Scenarios Ribbon */}
      {scenarios.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-wider font-medium text-[#847F75] mr-1">
            Saved Scenarios:
          </span>
          {scenarios.map((s) => (
            <div
              key={s.id}
              className="inline-flex items-center rounded-md border border-[#D8D4C8] bg-[#FFFFFF] overflow-hidden text-xs"
            >
              <button
                onClick={() => loadScenario(s)}
                className="px-3 py-1.5 hover:bg-[#F7F6F2] text-left flex items-center gap-2"
              >
                <span className="font-medium text-[#151513]">{s.name}</span>
                <span className="mono-num text-[11px] text-[#136346] font-medium">
                  {fmtPct(s.summary.afterGrossMarginPct)} GM
                </span>
              </button>
              <button
                onClick={async () => {
                  await api.deleteScenario(s.id);
                  onScenariosChanged();
                }}
                aria-label={`Delete scenario ${s.name}`}
                className="px-2 py-1.5 border-l border-[#EFECE4] text-[#847F75] hover:text-[#B42318] hover:bg-[#FCECEB]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-lg bg-[#EBF6F1] border border-[#BEE3D2] text-xs text-[#136346] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-lg bg-[#FCECEB] border border-[#F2C3C0] text-xs text-[#B42318] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Split Workbench: Left Controls | Right Live Replay Output */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT: Tangible Levers */}
        <div className="xl:col-span-5 space-y-4">
          {/* Lever Group 1: Model Routing & Caching */}
          <div className="ledger-card p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#151513]">
                1. Model Routing &amp; Caching Levers
              </h3>
              <span className="text-[11px] text-[#136346] font-medium">Zero bill shock</span>
            </div>

            <div className="space-y-3.5">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#151513] font-medium">
                    Shift <span className="mono-num">claude-opus-5-5</span> →{' '}
                    <span className="mono-num">sonnet-5-5</span>
                  </span>
                  <span className="mono-num font-semibold text-[#1D4ED8]">
                    {config.routingRules[0]?.shiftPct ?? 0}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={config.routingRules[0]?.shiftPct ?? 0}
                  onChange={(e) => updateRoutingShift(0, Number(e.target.value))}
                  aria-label="Shift Claude Opus traffic to Sonnet"
                  className="w-full ballast-slider"
                />
                <div className="flex justify-between text-[10px] text-[#847F75] mt-1">
                  <span>0% (keep Opus)</span>
                  <span>50% cheaper per token</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#151513] font-medium">
                    Shift <span className="mono-num">gpt-6.3-astra</span> code review →{' '}
                    <span className="mono-num">gpt-6.1-terra</span>
                  </span>
                  <span className="mono-num font-semibold text-[#1D4ED8]">
                    {config.routingRules[1]?.shiftPct ?? 0}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={config.routingRules[1]?.shiftPct ?? 0}
                  onChange={(e) => updateRoutingShift(1, Number(e.target.value))}
                  aria-label="Shift GPT-6.3 Astra code review to GPT-6.1 Terra"
                  className="w-full ballast-slider"
                />
              </div>

              <div className="pt-2 border-t border-[#EFECE4]">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#151513] font-medium">Prompt Cache Hit-Rate Lift</span>
                  <span className="mono-num font-semibold text-[#1D4ED8]">
                    +{config.promptCacheLiftPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={65}
                  step={5}
                  value={config.promptCacheLiftPct}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, promptCacheLiftPct: Number(e.target.value) }))
                  }
                  aria-label="Prompt cache lift percentage"
                  className="w-full ballast-slider"
                />
              </div>

              <div className="pt-2 border-t border-[#EFECE4]">
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <label className="inline-flex items-center gap-2 font-medium text-[#151513] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.enforceMarginFloorPct !== null}
                      onChange={(e) =>
                        setConfig((p) => ({
                          ...p,
                          enforceMarginFloorPct: e.target.checked ? 48 : null,
                        }))
                      }
                      className="rounded border-[#CFCBC0]"
                    />
                    Simulate Margin Floor Circuit-Breaker
                  </label>
                  <span className="mono-num font-semibold text-[#136346]">
                    {config.enforceMarginFloorPct !== null
                      ? `≥ ${config.enforceMarginFloorPct}%`
                      : 'Off'}
                  </span>
                </div>
                {config.enforceMarginFloorPct !== null && (
                  <input
                    type="range"
                    min={20}
                    max={75}
                    step={5}
                    value={config.enforceMarginFloorPct}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        enforceMarginFloorPct: Number(e.target.value),
                      }))
                    }
                    aria-label="Margin floor threshold"
                    className="w-full ballast-slider"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Lever Group 2: Action Credit Multipliers */}
          <div className="ledger-card p-4 sm:p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-[#151513]">
              2. High-Burn Action Credit Weights
            </h3>
            <p className="text-xs text-[#5C5951]">
              Re-weight credits charged for multi-turn agent loops and deep research runs.
            </p>
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span>Autonomous Agent Run multiplier</span>
                <span className="mono-num font-semibold">
                  {(config.creditWeightMultipliers.agent_workflow ?? 1).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={3}
                step={0.25}
                value={config.creditWeightMultipliers.agent_workflow ?? 1}
                onChange={(e) =>
                  updateCreditMultiplier('agent_workflow', Number(e.target.value))
                }
                aria-label="Agent workflow credit multiplier"
                className="w-full ballast-slider"
              />
            </div>
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span>Deep Research Synthesis multiplier</span>
                <span className="mono-num font-semibold">
                  {(config.creditWeightMultipliers.deep_research ?? 1).toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={3}
                step={0.25}
                value={config.creditWeightMultipliers.deep_research ?? 1}
                onChange={(e) =>
                  updateCreditMultiplier('deep_research', Number(e.target.value))
                }
                aria-label="Deep research credit multiplier"
                className="w-full ballast-slider"
              />
            </div>
          </div>

          {/* Lever Group 3: Plan Tier Pricing Overrides */}
          <div className="ledger-card p-4 sm:p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[#151513]">
              3. Plan Base &amp; Overage Pricing
            </h3>
            <div className="space-y-2.5">
              {plans.map((p) => {
                const ov = config.planOverrides[p.id];
                const baseVal = ov?.monthlyBaseUsd ?? p.monthlyBaseUsd;
                const ovVal = ov?.overagePer1kCreditsUsd ?? p.overagePer1kCreditsUsd;
                return (
                  <div
                    key={p.id}
                    className="grid grid-cols-12 items-center gap-2 text-xs py-2 border-b border-[#EFECE4] last:border-b-0"
                  >
                    <div className="col-span-4 font-medium text-[#151513]">{p.name}</div>
                    <label className="col-span-4">
                      <span className="text-[10px] text-[#847F75] block">Base $/mo</span>
                      <input
                        type="number"
                        min={0}
                        step={25}
                        value={baseVal}
                        onChange={(e) =>
                          updatePlanOverride(p.id, 'monthlyBaseUsd', Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full mt-0.5 px-2 py-1 mono-num text-xs bg-[#F7F6F2] border border-[#D8D4C8] rounded"
                      />
                    </label>
                    <label className="col-span-4">
                      <span className="text-[10px] text-[#847F75] block">Overage $/1k</span>
                      <input
                        type="number"
                        min={0}
                        step={2}
                        value={ovVal}
                        onChange={(e) =>
                          updatePlanOverride(
                            p.id,
                            'overagePer1kCreditsUsd',
                            Math.max(0, Number(e.target.value) || 0),
                          )
                        }
                        className="w-full mt-0.5 px-2 py-1 mono-num text-xs bg-[#F7F6F2] border border-[#D8D4C8] rounded"
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Save Scenario Control */}
          <div className="ledger-card p-4 flex items-center gap-2">
            <input
              type="text"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="Name this scenario (e.g. Board Q2 Plan)…"
              className="flex-1 px-3 py-2 text-xs bg-[#F7F6F2] border border-[#D8D4C8] rounded-md"
            />
            <button
              onClick={handleSaveScenario}
              disabled={saving || !saveName.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#151513] bg-[#FFFFFF] text-[#151513] hover:bg-[#151513] hover:text-[#FFFFFF] disabled:opacity-40 transition-colors"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Save
            </button>
          </div>
        </div>

        {/* RIGHT: Live Replay Canvas */}
        <div className="xl:col-span-7 space-y-4">
          {/* Replay Impact Headline */}
          <div className="ledger-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#EFECE4]">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#5C5951]">
                Projected Portfolio Impact
              </span>
              <span className="mono-num text-[11px] text-[#5C5951] bg-[#F0EFE9] px-2.5 py-0.5 rounded">
                {running
                  ? 'Replaying ledger…'
                  : summary
                    ? `Replayed ${summary.eventsReplayed.toLocaleString()} runs in ${summary.replayDurationMs} ms`
                    : '—'}
              </span>
            </div>

            {summary && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4">
                <div>
                  <div className="text-[11px] text-[#5C5951]">Blended Gross Margin</div>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="mono-num text-2xl font-semibold text-[#151513]">
                      {fmtPct(summary.afterGrossMarginPct)}
                    </span>
                  </div>
                  <div
                    className={`mono-num text-xs mt-0.5 font-medium ${
                      summary.marginLiftPts >= 0 ? 'text-[#136346]' : 'text-[#B42318]'
                    }`}
                  >
                    {summary.marginLiftPts >= 0 ? '+' : ''}
                    {summary.marginLiftPts.toFixed(1)} pts (from {fmtPct(summary.beforeGrossMarginPct)})
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#5C5951]">Monthly Profit Lift</div>
                  <div
                    className={`mono-num text-2xl font-semibold mt-1 ${
                      summary.netMarginLiftUsd >= 0 ? 'text-[#136346]' : 'text-[#B42318]'
                    }`}
                  >
                    {summary.netMarginLiftUsd >= 0 ? '+' : ''}
                    {fmtUsd(summary.netMarginLiftUsd, 0)}
                  </div>
                  <div className="mono-num text-xs text-[#5C5951] mt-0.5">
                    {fmtUsd(summary.netMarginLiftUsd * 12, 0)}/yr annualized
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#5C5951]">AI COGS Saved</div>
                  <div className="mono-num text-2xl font-semibold text-[#1D4ED8] mt-1">
                    {fmtUsd(summary.cogsSavedUsd, 0)}
                  </div>
                  <div className="mono-num text-xs text-[#5C5951] mt-0.5">
                    MRR delta {summary.mrrDeltaUsd >= 0 ? '+' : ''}
                    {fmtUsd(summary.mrrDeltaUsd, 0)}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#5C5951]">Underwater Accounts</div>
                  <div className="mono-num text-2xl font-semibold text-[#151513] mt-1">
                    {summary.beforeUnderwaterCount} →{' '}
                    <span
                      className={
                        summary.afterUnderwaterCount === 0 ? 'text-[#136346]' : 'text-[#B42318]'
                      }
                    >
                      {summary.afterUnderwaterCount}
                    </span>
                  </div>
                  <div className="text-xs text-[#5C5951] mt-0.5">
                    {summary.highChurnShockCount > 0 ? (
                      <span className="text-[#9A5506] font-medium">
                        {summary.highChurnShockCount} high bill-shock
                      </span>
                    ) : (
                      <span className="text-[#136346]">0 high bill-shock</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Signature Visual: Before vs After Margin Shift Dumbbell Chart */}
          {result && (
            <div className="ledger-card p-5">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-[#151513]">
                  Account Margin Recovery Trajectory
                </h3>
                <p className="text-xs text-[#5C5951]">
                  Each line tracks one customer moving from current production margin (hollow dot) to
                  simulated margin (solid dot).
                </p>
              </div>
              <MarginShiftDumbbellChart deltas={result.customers} />
            </div>
          )}

          {/* Customer Migration & Bill-Shock Table */}
          {result && (
            <div className="ledger-card overflow-hidden">
              <div className="px-4 py-3 border-b border-[#E4E1D8] flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#151513]">
                  Customer-by-Customer Migration &amp; Churn-Shock Matrix
                </h3>
                <span className="text-[11px] text-[#847F75]">Sorted by biggest margin lift</span>
              </div>
              {/* Desktop & Tablet Precision Matrix */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F7F6F2] text-[#5C5951] border-b border-[#E4E1D8]">
                    <tr>
                      <th className="py-2 px-3.5 font-medium">Account</th>
                      <th className="py-2 px-3 font-medium text-right">Bill (Before → After)</th>
                      <th className="py-2 px-3 font-medium text-right">COGS Saved</th>
                      <th className="py-2 px-3 font-medium text-right">Margin Shift</th>
                      <th className="py-2 px-3.5 font-medium text-right">Churn Shock</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE4]">
                    {result.customers.map((row) => (
                      <tr key={row.customerId} className="hover:bg-[#FAF9F6]">
                        <td className="py-2.5 px-3.5">
                          <div className="font-medium text-[#151513]">{row.customerName}</div>
                          <div className="text-[10px] text-[#847F75]">{row.planName}</div>
                        </td>
                        <td className="py-2.5 px-3 mono-num text-right text-[#5C5951]">
                          {fmtUsd(row.beforeRevenueUsd, 0)} →{' '}
                          <strong className="text-[#151513]">
                            {fmtUsd(row.afterRevenueUsd, 0)}
                          </strong>
                        </td>
                        <td className="py-2.5 px-3 mono-num text-right text-[#1D4ED8] font-medium">
                          {row.cogsSavingsUsd > 0 ? `-${fmtUsd(row.cogsSavingsUsd, 0)}` : '$0'}
                        </td>
                        <td className="py-2.5 px-3 mono-num text-right">
                          <span className="text-[#847F75]">{fmtPct(row.beforeMarginPct)}</span>
                          <span className="mx-1 text-[#CFCBC0]">→</span>
                          <span
                            className={`font-semibold ${
                              row.afterBand === 'underwater'
                                ? 'text-[#B42318]'
                                : row.afterBand === 'thin'
                                  ? 'text-[#9A5506]'
                                  : 'text-[#136346]'
                            }`}
                          >
                            {fmtPct(row.afterMarginPct)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3.5 text-right">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${
                              row.churnShockRisk === 'high'
                                ? 'bg-[#FCECEB] text-[#B42318]'
                                : row.churnShockRisk === 'moderate'
                                  ? 'bg-[#FDF4E6] text-[#9A5506]'
                                  : row.churnShockRisk === 'low'
                                    ? 'bg-[#EDF2FE] text-[#1D4ED8]'
                                    : 'bg-[#F0EFE9] text-[#5C5951]'
                            }`}
                          >
                            {row.churnShockRisk === 'none'
                              ? 'None'
                              : `${row.churnShockRisk} (+${row.billChangePct.toFixed(0)}%)`}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Dedicated Mobile Migration Cards (<640px) */}
              <div className="sm:hidden divide-y divide-[#EFECE4]">
                {result.customers.map((row) => (
                  <div key={row.customerId} className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#151513]">{row.customerName}</div>
                        <div className="text-[11px] text-[#847F75]">{row.planName}</div>
                      </div>
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide shrink-0 ${
                          row.churnShockRisk === 'high'
                            ? 'bg-[#FCECEB] text-[#B42318]'
                            : row.churnShockRisk === 'moderate'
                              ? 'bg-[#FDF4E6] text-[#9A5506]'
                              : row.churnShockRisk === 'low'
                                ? 'bg-[#EDF2FE] text-[#1D4ED8]'
                                : 'bg-[#F0EFE9] text-[#5C5951]'
                        }`}
                      >
                        {row.churnShockRisk === 'none'
                          ? 'No Shock'
                          : `${row.churnShockRisk} +${row.billChangePct.toFixed(0)}%`}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-[#F0EFE9] mono-num text-[11px]">
                      <div>
                        <span className="text-[10px] text-[#847F75] block font-sans">Bill</span>
                        <span>
                          {fmtUsd(row.beforeRevenueUsd, 0)}→{fmtUsd(row.afterRevenueUsd, 0)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] text-[#847F75] block font-sans">COGS Saved</span>
                        <span className="text-[#1D4ED8] font-medium">
                          {row.cogsSavingsUsd > 0 ? `-${fmtUsd(row.cogsSavingsUsd, 0)}` : '$0'}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-[#847F75] block font-sans">Margin</span>
                        <span
                          className={`font-semibold ${
                            row.afterBand === 'underwater'
                              ? 'text-[#B42318]'
                              : row.afterBand === 'thin'
                                ? 'text-[#9A5506]'
                                : 'text-[#136346]'
                          }`}
                        >
                          {fmtPct(row.afterMarginPct)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
