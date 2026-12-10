import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  ArrowRight,
  ChevronRight,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type { MarginBand, PortfolioOverview } from '../../shared/types.ts';
import { FEATURE_LABELS } from '../../shared/types.ts';
import { fmtCompactUsd, fmtPct, fmtUsd } from '../lib/api.ts';
import { RevenueCogsTrendChart } from '../components/Charts.tsx';

interface MarginLedgerViewProps {
  overview: PortfolioOverview;
  onSelectCustomer: (customerId: string) => void;
  onOpenReplayer: () => void;
  onOpenGuardrails: () => void;
}

export const MarginLedgerView: React.FC<MarginLedgerViewProps> = ({
  overview,
  onSelectCustomer,
  onOpenReplayer,
  onOpenGuardrails,
}) => {
  const [search, setSearch] = useState('');
  const [bandFilter, setBandFilter] = useState<'all' | MarginBand>('all');
  const [sortBy, setSortBy] = useState<'margin_asc' | 'cogs_desc' | 'rev_desc'>('margin_asc');

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return overview.customers
      .filter((c) => {
        if (bandFilter !== 'all' && c.statusBand !== bandFilter) return false;
        if (
          q &&
          !c.customer.name.toLowerCase().includes(q) &&
          !c.planName.toLowerCase().includes(q) &&
          !(c.topCostModel ?? '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'cogs_desc') return b.totalCogsUsd - a.totalCogsUsd;
        if (sortBy === 'rev_desc') return b.recognizedRevenueUsd - a.recognizedRevenueUsd;
        return a.grossMarginPct - b.grossMarginPct;
      });
  }, [overview.customers, search, bandFilter, sortBy]);

  return (
    <div className="space-y-5">
      {/* Plain-English First-Screen Orientation Strip */}
      <div className="px-4 py-3 rounded-lg bg-[#FFFFFF] border border-[#E4E1D8] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#5C5951]">
        <p className="leading-relaxed">
          <strong className="text-[#151513] font-semibold">The AI margin gap:</strong> Customers pay
          a monthly plan while every LLM &amp; agent call costs you per token. Ballast pairs each
          account&rsquo;s revenue against its live AI bill so you can fix money-losing power users
          before they drain profit.
        </p>
      </div>

      {/* Urgent Operational Exposure Strip (Asymmetric Hero — Product First) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Primary Margin Diagnostic Card */}
        <div className="lg:col-span-5 ledger-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#5C5951]">
                Portfolio Gross Margin · 30d Live
              </span>
              <span
                className={`mono-num text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 ${
                  overview.portfolioGrossMarginPct < 65
                    ? 'bg-[#FDF4E6] text-[#9A5506]'
                    : 'bg-[#EBF6F1] text-[#136346]'
                }`}
              >
                Target ≥ 75.0%
              </span>
            </div>
            <div className="mt-3 flex items-baseline gap-3">
              <span className="mono-num text-4xl sm:text-[42px] font-semibold tracking-tight text-[#151513] leading-none">
                {fmtPct(overview.portfolioGrossMarginPct)}
              </span>
              <span className="mono-num text-sm text-[#5C5951]">
                {fmtUsd(overview.totalGrossProfitUsd, 0)} net profit
              </span>
            </div>
            <p className="text-xs text-[#5C5951] mt-3 leading-relaxed">
              Computed live from{' '}
              <span className="mono-num font-medium text-[#151513]">
                {overview.totalEvents.toLocaleString()}
              </span>{' '}
              double-entry inference &amp; tool events across{' '}
              <span className="mono-num font-medium text-[#151513]">
                {overview.customers.length}
              </span>{' '}
              active accounts.
            </p>
          </div>

          {overview.underwaterAccountCount > 0 ? (
            <div className="mt-4 pt-4 border-t border-[#EFECE4] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#B42318]">
                <AlertOctagon className="w-4 h-4 shrink-0" />
                <span>
                  <strong className="font-semibold">
                    {overview.underwaterAccountCount} underwater accounts
                  </strong>{' '}
                  burning{' '}
                  <span className="mono-num font-semibold">
                    {fmtUsd(overview.underwaterBurnUsd, 0)}/mo
                  </span>{' '}
                  out of pocket
                </span>
              </div>
              <button
                onClick={onOpenReplayer}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2C2C27] active:translate-y-[0.5px] transition-colors"
              >
                Replay Pricing Fix
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="mt-4 pt-4 border-t border-[#EFECE4] flex items-center justify-between gap-3 text-xs text-[#136346]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <ShieldCheck className="w-4 h-4" />
                Zero underwater accounts in current billing cycle.
              </span>
              <button
                onClick={onOpenReplayer}
                className="text-xs font-medium text-[#151513] underline underline-offset-4 hover:text-[#1D4ED8]"
              >
                Open Replayer
              </button>
            </div>
          )}
        </div>

        {/* Secondary Financial Breakdowns */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="ledger-card p-5 flex flex-col justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#5C5951]">
              Recognized MRR
            </span>
            <div className="my-3">
              <div className="mono-num text-2xl font-semibold text-[#151513]">
                {fmtUsd(overview.totalMrrUsd, 0)}
              </div>
              <div className="text-xs text-[#5C5951] mt-1">
                Base + seats:{' '}
                <span className="mono-num text-[#151513]">
                  {fmtCompactUsd(overview.totalBaseRevenueUsd)}
                </span>
              </div>
            </div>
            <div className="text-[11px] text-[#847F75] pt-2.5 border-t border-[#EFECE4] flex justify-between">
              <span>Credit overages</span>
              <span className="mono-num font-medium text-[#151513]">
                {fmtUsd(overview.totalOverageRevenueUsd, 0)}
              </span>
            </div>
          </div>

          <div className="ledger-card p-5 flex flex-col justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#5C5951]">
              Real-Time AI COGS
            </span>
            <div className="my-3">
              <div className="mono-num text-2xl font-semibold text-[#151513]">
                {fmtUsd(overview.totalCogsUsd, 0)}
              </div>
              <div className="text-xs text-[#5C5951] mt-1">
                COGS share of rev:{' '}
                <span className="mono-num font-medium text-[#B42318]">
                  {overview.totalMrrUsd > 0
                    ? fmtPct((overview.totalCogsUsd / overview.totalMrrUsd) * 100)
                    : '0.0%'}
                </span>
              </div>
            </div>
            <div className="text-[11px] text-[#847F75] pt-2.5 border-t border-[#EFECE4] flex justify-between">
              <span>Credits burned</span>
              <span className="mono-num font-medium text-[#151513]">
                {overview.totalCreditsBurned.toLocaleString()}
              </span>
            </div>
          </div>

          <div className="ledger-card p-5 flex flex-col justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#5C5951]">
              Guardrail Savings
            </span>
            <div className="my-3">
              <div className="mono-num text-2xl font-semibold text-[#136346]">
                {fmtUsd(overview.guardrailSavingsUsd, 0)}
              </div>
              <div className="text-xs text-[#5C5951] mt-1">
                Prevented via auto-fallback &amp; caps
              </div>
            </div>
            <div className="pt-2.5 border-t border-[#EFECE4]">
              <button
                onClick={onOpenGuardrails}
                className="text-[11px] font-medium text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
              >
                Inspect Runtime Policies
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Daily Trend + Cost Attribution Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 ledger-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-semibold text-[#151513]">
                Daily Revenue Run-Rate vs. AI COGS
              </h2>
              <p className="text-xs text-[#5C5951]">
                Hover any bar to inspect daily inference spend and gross margin pressure.
              </p>
            </div>
          </div>
          <RevenueCogsTrendChart series={overview.dailySeries} />
        </div>

        <div className="lg:col-span-5 ledger-card p-5 flex flex-col justify-between gap-5">
          <div>
            <h2 className="text-base font-semibold text-[#151513]">Where COGS Leaks</h2>
            <p className="text-xs text-[#5C5951] mt-0.5">
              Top inference models and product features driving raw provider spend.
            </p>
          </div>

          <div className="space-y-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#847F75]">
              By Provider Model
            </div>
            {overview.byModel.slice(0, 4).map((m) => (
              <div key={m.key} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#151513]">{m.label}</span>
                  <span className="mono-num text-[#5C5951]">
                    <strong className="text-[#151513]">{fmtUsd(m.cogsUsd, 0)}</strong> ·{' '}
                    {fmtPct(m.shareOfCogsPct)}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#EFECE4] rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      m.shareOfCogsPct > 35 ? 'bg-[#B42318]' : 'bg-[#151513]'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(3, m.shareOfCogsPct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2.5 pt-3 border-t border-[#EFECE4]">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#847F75]">
              By Product Feature
            </div>
            <div className="grid grid-cols-1 gap-2">
              {overview.byFeature.slice(0, 3).map((f) => (
                <div
                  key={f.key}
                  className="flex items-center justify-between text-xs py-1.5 px-2.5 rounded-md bg-[#F7F6F2] border border-[#EBE8DF]"
                >
                  <div>
                    <span className="font-medium text-[#151513]">{f.label}</span>
                    <span className="mono-num text-[11px] text-[#847F75] ml-2">
                      {f.eventCount} runs
                    </span>
                  </div>
                  <div className="mono-num font-medium text-[#151513]">
                    {fmtUsd(f.cogsUsd, 0)}{' '}
                    <span className="text-[11px] text-[#5C5951]">
                      ({fmtUsd(f.avgCostPerEventUsd, 2)}/run)
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Customer Unit-Economics Ledger */}
      <section className="ledger-card overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-[#E4E1D8] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#151513]">
              Customer Double-Entry Margin Ledger
            </h2>
            <p className="text-xs text-[#5C5951] mt-0.5">
              Click any account to inspect its live invoice, token trace log, and contract terms.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            <div className="relative flex-1 sm:flex-none">
              <Search className="w-3.5 h-3.5 text-[#847F75] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter accounts or models…"
                aria-label="Filter customer accounts"
                className="w-full sm:w-52 pl-8 pr-3 py-1.5 text-xs bg-[#F7F6F2] border border-[#D8D4C8] rounded-md placeholder:text-[#847F75]"
              />
            </div>

            {/* Band filter pills */}
            <div className="inline-flex rounded-md border border-[#D8D4C8] bg-[#F7F6F2] p-0.5 text-xs">
              {(
                [
                  ['all', `All (${overview.customers.length})`],
                  ['underwater', `Underwater (${overview.underwaterAccountCount})`],
                  ['thin', `Thin (${overview.thinMarginAccountCount})`],
                  ['healthy', `Healthy (${overview.healthyAccountCount})`],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => setBandFilter(val)}
                  className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                    bandFilter === val
                      ? 'bg-[#FFFFFF] text-[#151513] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                      : 'text-[#5C5951] hover:text-[#151513]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Sort */}
            <div className="inline-flex items-center gap-1.5 text-xs text-[#5C5951]">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Sort customer ledger"
                className="py-1.5 px-2 text-xs bg-[#FFFFFF] border border-[#D8D4C8] rounded-md text-[#151513]"
              >
                <option value="margin_asc">Worst Margin First</option>
                <option value="cogs_desc">Highest AI COGS</option>
                <option value="rev_desc">Highest Revenue</option>
              </select>
            </div>
          </div>
        </div>

        {/* Desktop Precision Ledger Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F7F6F2] text-[#5C5951] border-b border-[#E4E1D8]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Account</th>
                <th className="py-2.5 px-3 font-medium">Plan &amp; Seats</th>
                <th className="py-2.5 px-3 font-medium text-right">Revenue</th>
                <th className="py-2.5 px-3 font-medium text-right">AI COGS</th>
                <th className="py-2.5 px-3 font-medium text-right">Gross Margin</th>
                <th className="py-2.5 px-3 font-medium">Wallet Burn</th>
                <th className="py-2.5 px-3 font-medium">Primary Cost Driver</th>
                <th className="py-2.5 px-4 font-medium text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE4]">
              {filteredCustomers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-[#847F75]">
                    No accounts match your current filter.
                  </td>
                </tr>
              ) : (
                filteredCustomers.map((row) => (
                  <tr
                    key={row.customer.id}
                    onClick={() => onSelectCustomer(row.customer.id)}
                    className="hover:bg-[#FAF9F5] cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-[#151513]">{row.customer.name}</div>
                      <div className="text-[11px] text-[#847F75]">
                        {row.customer.segment}
                        {row.customer.customDiscountPct > 0
                          ? ` · ${row.customer.customDiscountPct}% discount`
                          : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span className="inline-block px-2 py-0.5 rounded bg-[#F0EFE9] text-[#151513] font-medium text-[11px]">
                        {row.planName}
                      </span>
                      <span className="mono-num text-[11px] text-[#847F75] ml-1.5">
                        {row.customer.seats} seats
                      </span>
                    </td>
                    <td className="py-3 px-3 mono-num text-right font-medium text-[#151513]">
                      {fmtUsd(row.recognizedRevenueUsd, 0)}
                    </td>
                    <td className="py-3 px-3 mono-num text-right text-[#151513]">
                      {fmtUsd(row.totalCogsUsd, 0)}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span
                        className={`mono-num inline-flex items-center px-2 py-0.5 rounded font-semibold text-[11px] ${
                          row.statusBand === 'underwater'
                            ? 'bg-[#FCECEB] text-[#B42318]'
                            : row.statusBand === 'thin'
                              ? 'bg-[#FDF4E6] text-[#9A5506]'
                              : 'bg-[#EBF6F1] text-[#136346]'
                        }`}
                      >
                        {fmtPct(row.grossMarginPct)}
                      </span>
                    </td>
                    <td className="py-3 px-3 w-36">
                      <div className="flex items-center justify-between text-[10px] mono-num text-[#5C5951] mb-1">
                        <span>{row.creditUtilizationPct.toFixed(0)}%</span>
                        <span>{row.creditsBurned.toLocaleString()} cr</span>
                      </div>
                      <div className="h-1.5 w-full bg-[#EFECE4] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            row.creditUtilizationPct > 100
                              ? 'bg-[#B42318]'
                              : row.creditUtilizationPct > 75
                                ? 'bg-[#9A5506]'
                                : 'bg-[#151513]'
                          }`}
                          style={{ width: `${Math.min(100, row.creditUtilizationPct)}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="mono-num text-[11px] text-[#151513]">
                        {row.topCostModel ?? '—'}
                      </div>
                      <div className="text-[10px] text-[#847F75]">
                        {row.topCostFeature ? FEATURE_LABELS[row.topCostFeature] : '—'}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectCustomer(row.customer.id);
                        }}
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#1D4ED8] hover:underline"
                      >
                        Ledger
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Dedicated Mobile Card Recomposition (No Squished Tables!) */}
        <div className="md:hidden divide-y divide-[#EFECE4]">
          {filteredCustomers.length === 0 ? (
            <div className="p-8 text-center text-xs text-[#847F75]">
              No accounts match your current filter.
            </div>
          ) : (
            filteredCustomers.map((row) => (
              <button
                key={row.customer.id}
                onClick={() => onSelectCustomer(row.customer.id)}
                className="w-full text-left p-4 hover:bg-[#FAF9F5] active:bg-[#F0EFE9] transition-colors block"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[#151513]">{row.customer.name}</div>
                    <div className="text-xs text-[#5C5951] mt-0.5">
                      {row.planName} · {row.customer.seats} seats · {row.topCostModel ?? '—'}
                    </div>
                  </div>
                  <span
                    className={`mono-num shrink-0 px-2 py-0.5 rounded text-xs font-semibold ${
                      row.statusBand === 'underwater'
                        ? 'bg-[#FCECEB] text-[#B42318]'
                        : row.statusBand === 'thin'
                          ? 'bg-[#FDF4E6] text-[#9A5506]'
                          : 'bg-[#EBF6F1] text-[#136346]'
                    }`}
                  >
                    {fmtPct(row.grossMarginPct)}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs pt-2.5 border-t border-[#F0EFE9]">
                  <div>
                    <span className="text-[10px] uppercase text-[#847F75] block">Revenue</span>
                    <span className="mono-num font-medium text-[#151513]">
                      {fmtUsd(row.recognizedRevenueUsd, 0)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-[#847F75] block">AI COGS</span>
                    <span className="mono-num font-medium text-[#151513]">
                      {fmtUsd(row.totalCogsUsd, 0)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase text-[#847F75] block">Net Profit</span>
                    <span
                      className={`mono-num font-medium ${
                        row.grossProfitUsd < 0 ? 'text-[#B42318]' : 'text-[#136346]'
                      }`}
                    >
                      {fmtUsd(row.grossProfitUsd, 0)}
                    </span>
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
