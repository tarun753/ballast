import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Database,
  Download,
  RefreshCw,
  Shield,
  Sliders,
  AlertTriangle,
} from 'lucide-react';
import type {
  GuardrailPolicy,
  ModelRate,
  PortfolioOverview,
  PricingPlan,
  ReplayScenario,
} from '../shared/types.ts';
import { api } from './lib/api.ts';
import { MarginLedgerView } from './views/MarginLedgerView.tsx';
import { PricingReplayerView } from './views/PricingReplayerView.tsx';
import { GuardrailsLabView } from './views/GuardrailsLabView.tsx';
import { IngestRatesView } from './views/IngestRatesView.tsx';
import { CustomerDrawer } from './components/CustomerDrawer.tsx';
import { LeadDialog } from './components/LeadDialog.tsx';
import { MarginCheckDialog } from './components/MarginCheckDialog.tsx';
import { CONTACT_URL, isPublicDemo, leadsEnabled } from './lib/leads.ts';

type TabKey = 'ledger' | 'replayer' | 'guardrails' | 'ingest';

const TABS: { key: TabKey; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'ledger', label: 'Margin Ledger', shortLabel: 'Ledger', icon: BarChart3 },
  { key: 'replayer', label: 'Pricing Replayer', shortLabel: 'Replayer', icon: Sliders },
  { key: 'guardrails', label: 'Runtime Guardrails', shortLabel: 'Guardrails', icon: Shield },
  { key: 'ingest', label: 'Ingest & Rates', shortLabel: 'Ingest', icon: Database },
];

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('ledger');
  const [leadOpen, setLeadOpen] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const [overview, setOverview] = useState<PortfolioOverview | null>(null);
  const [plans, setPlans] = useState<PricingPlan[]>([]);
  const [models, setModels] = useState<ModelRate[]>([]);
  const [policies, setPolicies] = useState<GuardrailPolicy[]>([]);
  const [scenarios, setScenarios] = useState<ReplayScenario[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      setError(null);
      const [ov, pl, mo, po, sc] = await Promise.all([
        api.getOverview(),
        api.getPlans(),
        api.getModels(),
        api.getGuardrails(),
        api.getScenarios(),
      ]);
      setOverview(ov);
      setPlans(pl.plans);
      setModels(mo.models);
      setPolicies(po.policies);
      setScenarios(sc.scenarios);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleResetDemo = async () => {
    setResetting(true);
    try {
      await api.resetDemo();
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F6F2] text-[#151513]">
      {/* Honest Data Provenance & Utility Bar */}
      <div className="bg-[#151513] text-[#D8D5CB] text-[11px] border-b border-[#2A2A26]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#2F9E74] shrink-0" aria-hidden="true" />
            <span className="truncate">
              {isPublicDemo ? 'Public demo' : 'Local SQLite Ledger'} ·{' '}
              {overview
                ? `${overview.totalEvents.toLocaleString()} double-entry runs · Sample 30d AI SaaS portfolio loaded`
                : 'Connecting to Ballast ledger…'}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <a
              href="/api/v1/export/customers.csv"
              download="ballast-unit-economics.csv"
              className="inline-flex items-center gap-1 text-[#F7F6F2] hover:underline"
            >
              <Download className="w-3 h-3" />
              Export CSV
            </a>
            <button
              onClick={handleResetDemo}
              disabled={resetting}
              className="inline-flex items-center gap-1 text-[#C6C2B7] hover:text-[#FFFFFF] disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${resetting ? 'animate-spin' : ''}`} />
              {resetting ? 'Resetting…' : 'Reset Demo'}
            </button>
          </div>
        </div>
      </div>

      {/* Primary Header + Navigation */}
      <header className="sticky top-0 z-30 bg-[#FFFFFF]/95 backdrop-blur-sm border-b border-[#E4E1D8]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {/* Brand + Clear First-Screen Identity */}
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#151513] flex items-center justify-center shrink-0">
                <svg viewBox="0 0 32 32" className="w-6 h-6" fill="none" aria-hidden="true">
                  <path d="M6 16H26" stroke="#F7F6F2" strokeWidth="2.4" strokeLinecap="round" />
                  <path d="M16 6V26" stroke="#F7F6F2" strokeWidth="2.4" strokeLinecap="round" />
                  <circle cx="10" cy="11" r="2.7" fill="#2F9E74" />
                  <rect x="19.5" y="19.5" width="5.2" height="5.2" rx="1.1" fill="#E0524B" />
                </svg>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-bold tracking-tight text-[#151513] leading-none">
                    Ballast
                  </h1>
                  <span className="mono-num text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#F0EFE9] text-[#5C5951] border border-[#E4E1D8]">
                    v1.0
                  </span>
                </div>
                <p className="text-xs text-[#5C5951] mt-0.5">
                  Margin-protected billing &amp; unit economics for AI SaaS
                </p>
              </div>
            </div>

            {/* Navigation Tabs */}
            <nav
              aria-label="Primary workbenches"
              className="flex items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0 -mx-1 px-1"
            >
              {TABS.map(({ key, label, shortLabel, icon: Icon }) => {
                const active = activeTab === key;
                return (
                  <button
                    key={key}
                    onClick={() => setActiveTab(key)}
                    aria-current={active ? 'page' : undefined}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-[#151513] text-[#FFFFFF]'
                        : 'text-[#5C5951] hover:text-[#151513] hover:bg-[#F0EFE9]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">{label}</span>
                    <span className="sm:hidden">{shortLabel}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        <section className="mb-5 p-5 rounded-[10px] bg-[#151513] text-[#F7F6F2] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold leading-tight">Which of your customers cost more than they pay?</h2>
            <p className="mt-1 text-sm text-[#D8D5CB]">
              {isPublicDemo ? 'The 14 below are made up. Check your own' : 'Check any usage file'} in your browser. Nothing is uploaded.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2 shrink-0">
            <button
              onClick={() => setCheckOpen(true)}
              className="h-12 px-5 rounded-md bg-[#F7F6F2] text-[#151513] text-base font-medium hover:bg-[#FFFFFF]"
            >
              Check my customers
            </button>
            {leadsEnabled && (
              <button onClick={() => setLeadOpen(true)} className="h-12 px-5 rounded-md border border-[#847F75] text-base font-medium hover:bg-[#2A2A26]">
                Get help
              </button>
            )}
          </div>
        </section>

        {error && (
          <div className="mb-5 p-4 rounded-lg bg-[#FCECEB] border border-[#F2C3C0] text-sm text-[#B42318] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Ledger connection issue: {error}</span>
            </div>
            <button
              onClick={loadAll}
              className="px-3 py-1 rounded bg-[#B42318] text-[#FFFFFF] text-xs font-medium"
            >
              Retry
            </button>
          </div>
        )}

        {loading || !overview ? (
          <div className="ledger-card p-12 text-center space-y-2">
            <div className="text-sm font-medium text-[#151513]">
              Computing live double-entry margin ledger…
            </div>
            <p className="text-xs text-[#847F75]">
              Reconciling token COGS, tool calls, and hybrid credit wallets from SQLite.
            </p>
          </div>
        ) : (
          <>
            {activeTab === 'ledger' && (
              <MarginLedgerView
                overview={overview}
                onSelectCustomer={setSelectedCustomerId}
                onOpenReplayer={() => setActiveTab('replayer')}
                onOpenGuardrails={() => setActiveTab('guardrails')}
              />
            )}

            {activeTab === 'replayer' && (
              <PricingReplayerView
                plans={plans}
                scenarios={scenarios}
                onPlansPromoted={loadAll}
                onScenariosChanged={loadAll}
              />
            )}

            {activeTab === 'guardrails' && (
              <GuardrailsLabView
                policies={policies}
                customers={overview.customers}
                models={models}
                plans={plans}
                onRefresh={loadAll}
              />
            )}

            {activeTab === 'ingest' && (
              <IngestRatesView
                models={models}
                customers={overview.customers}
                onDataChanged={loadAll}
              />
            )}
          </>
        )}
      </main>

      {/* Quiet, Honest Footer */}
      <footer className="border-t border-[#E4E1D8] bg-[#FFFFFF] mt-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[11px] text-[#5C5951]">
          <div>
            <strong className="text-[#151513] font-semibold">Ballast</strong> · Double-entry AI
            margin ledger, pricing replayer &amp; runtime guardrails.{' '}
            {isPublicDemo
              ? 'This demo is shared: everything in it is sample data, and anyone can change it.'
              : 'All ledger data stays in your local SQLite store.'}
          </div>
          <div className="mono-num text-[#847F75]">
            API: /api/v1/authorize · /api/v1/events · /api/v1/simulate
          </div>
        </div>
      </footer>

      {/* Customer Detail & Invoice Drawer */}
      <CustomerDrawer
        customerId={selectedCustomerId}
        plans={plans}
        onClose={() => setSelectedCustomerId(null)}
        onUpdated={loadAll}
      />
      <MarginCheckDialog open={checkOpen} onClose={() => setCheckOpen(false)} contactUrl={CONTACT_URL} />
      {leadsEnabled && <LeadDialog open={leadOpen} onClose={() => setLeadOpen(false)} />}
    </div>
  );
}

export default App;
