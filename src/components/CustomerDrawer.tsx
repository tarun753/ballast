import React, { useEffect, useState } from 'react';
import { X, ArrowUpRight, Plus, CheckCircle2, AlertTriangle, Receipt } from 'lucide-react';
import type {
  CustomerEconomics,
  CustomerInvoicePreview,
  PricingPlan,
  UsageEvent,
} from '../../shared/types.ts';
import { FEATURE_LABELS } from '../../shared/types.ts';
import { api, fmtPct, fmtTokens, fmtUsd } from '../lib/api.ts';

interface CustomerDrawerProps {
  customerId: string | null;
  plans: PricingPlan[];
  onClose: () => void;
  onUpdated: () => void;
}

export const CustomerDrawer: React.FC<CustomerDrawerProps> = ({
  customerId,
  plans,
  onClose,
  onUpdated,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [economics, setEconomics] = useState<CustomerEconomics | null>(null);
  const [invoice, setInvoice] = useState<CustomerInvoicePreview | null>(null);
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedPlan, setSelectedPlan] = useState('');
  const [seats, setSeats] = useState(1);
  const [discount, setDiscount] = useState(0);
  const [grantAmount, setGrantAmount] = useState(10000);

  useEffect(() => {
    if (!customerId) return;
    let active = true;
    setLoading(true);
    setError(null);
    setToast(null);
    api
      .getCustomerDetail(customerId)
      .then((data) => {
        if (!active) return;
        setEconomics(data.economics);
        setInvoice(data.invoice);
        setEvents(data.recentEvents);
        setSelectedPlan(data.economics.customer.planId);
        setSeats(data.economics.customer.seats);
        setDiscount(data.economics.customer.customDiscountPct);
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [customerId]);

  if (!customerId) return null;

  const handleSaveContract = async () => {
    setSaving(true);
    setToast(null);
    try {
      const res = await api.updateCustomer(customerId, {
        planId: selectedPlan,
        seats,
        customDiscountPct: discount,
      });
      setEconomics(res.economics);
      setInvoice(res.invoice);
      setToast('Contract terms saved to SQLite ledger.');
      onUpdated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleGrantCredits = async () => {
    if (grantAmount === 0) return;
    setSaving(true);
    setToast(null);
    try {
      const res = await api.updateCustomer(customerId, {
        addCreditGrant: grantAmount,
      });
      setEconomics(res.economics);
      setInvoice(res.invoice);
      setToast(`Granted ${grantAmount.toLocaleString()} credits to wallet.`);
      onUpdated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#151513]/35 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Customer unit economics detail"
    >
      <div
        className="w-full max-w-2xl bg-[#F7F6F2] h-full overflow-y-auto border-l border-[#D8D4C8] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 bg-[#FFFFFF] border-b border-[#E4E1D8] px-5 py-4 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-[#151513]">
                {economics?.customer.name ?? 'Loading account…'}
              </h2>
              {economics && (
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                    economics.statusBand === 'underwater'
                      ? 'bg-[#FCECEB] text-[#B42318]'
                      : economics.statusBand === 'thin'
                        ? 'bg-[#FDF4E6] text-[#9A5506]'
                        : 'bg-[#EBF6F1] text-[#136346]'
                  }`}
                >
                  {economics.statusBand === 'underwater'
                    ? 'Underwater'
                    : economics.statusBand === 'thin'
                      ? 'Thin Margin'
                      : 'Healthy'}
                </span>
              )}
            </div>
            {economics && (
              <p className="text-xs text-[#5C5951] mt-0.5">
                {economics.customer.domain} · {economics.customer.segment} · ID{' '}
                <span className="mono-num">{economics.customer.id}</span>
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-[#5C5951] hover:bg-[#F0EFE9] hover:text-[#151513] transition-colors"
            aria-label="Close customer drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5 flex-1">
          {loading && (
            <div className="ledger-card p-8 text-center text-sm text-[#5C5951]">
              Loading double-entry customer ledger…
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-lg bg-[#FCECEB] border border-[#F2C3C0] text-sm text-[#B42318] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {toast && (
            <div className="p-3 rounded-lg bg-[#EBF6F1] border border-[#BEE3D2] text-xs text-[#136346] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{toast}</span>
            </div>
          )}

          {economics && invoice && (
            <>
              {/* Key Economics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="ledger-card p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-[#5C5951]">Revenue</div>
                  <div className="mono-num text-lg font-semibold mt-1">
                    {fmtUsd(economics.recognizedRevenueUsd)}
                  </div>
                  <div className="text-[11px] text-[#847F75] mt-0.5">
                    +{fmtUsd(economics.overageRevenueUsd)} overage
                  </div>
                </div>
                <div className="ledger-card p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-[#5C5951]">AI COGS</div>
                  <div className="mono-num text-lg font-semibold mt-1">
                    {fmtUsd(economics.totalCogsUsd)}
                  </div>
                  <div className="text-[11px] text-[#847F75] mt-0.5">
                    {fmtUsd(economics.cogsPer1kCreditsUsd)}/1k cr
                  </div>
                </div>
                <div className="ledger-card p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-[#5C5951]">
                    Gross Margin
                  </div>
                  <div
                    className={`mono-num text-lg font-semibold mt-1 ${
                      economics.statusBand === 'underwater'
                        ? 'text-[#B42318]'
                        : economics.statusBand === 'thin'
                          ? 'text-[#9A5506]'
                          : 'text-[#136346]'
                    }`}
                  >
                    {fmtPct(economics.grossMarginPct)}
                  </div>
                  <div className="text-[11px] text-[#847F75] mt-0.5">
                    {fmtUsd(economics.grossProfitUsd)} net
                  </div>
                </div>
                <div className="ledger-card p-3.5">
                  <div className="text-[11px] uppercase tracking-wider text-[#5C5951]">Wallet</div>
                  <div className="mono-num text-lg font-semibold mt-1">
                    {economics.creditUtilizationPct.toFixed(0)}%
                  </div>
                  <div className="text-[11px] text-[#847F75] mt-0.5">
                    {economics.creditsRemaining.toLocaleString()} left
                  </div>
                </div>
              </div>

              {/* Contract & Credit Controls */}
              <div className="ledger-card p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#151513]">
                    Live Contract &amp; Wallet Controls
                  </h3>
                  <span className="text-[11px] text-[#847F75]">Persists immediately to SQLite</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="block">
                    <span className="text-xs text-[#5C5951] block mb-1">Pricing Plan</span>
                    <select
                      value={selectedPlan}
                      onChange={(e) => setSelectedPlan(e.target.value)}
                      className="w-full px-2.5 py-2 text-sm bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    >
                      {plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({fmtUsd(p.monthlyBaseUsd, 0)}/mo)
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-xs text-[#5C5951] block mb-1">Active Seats</span>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={seats}
                      onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full px-2.5 py-2 text-sm mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-[#5C5951] block mb-1">Discount (%)</span>
                    <input
                      type="number"
                      min={0}
                      max={80}
                      value={discount}
                      onChange={(e) =>
                        setDiscount(Math.max(0, Math.min(80, Number(e.target.value) || 0)))
                      }
                      className="w-full px-2.5 py-2 text-sm mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EFECE4]">
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step={5000}
                      value={grantAmount}
                      onChange={(e) => setGrantAmount(Number(e.target.value) || 0)}
                      className="w-28 px-2.5 py-1.5 text-xs mono-num bg-[#FFFFFF] border border-[#D8D4C8] rounded-md"
                      aria-label="Credit grant amount"
                    />
                    <button
                      onClick={handleGrantCredits}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#D8D4C8] bg-[#FFFFFF] hover:bg-[#F0EFE9] active:translate-y-[0.5px] disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Grant Credits
                    </button>
                  </div>
                  <button
                    onClick={handleSaveContract}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md bg-[#151513] text-[#FFFFFF] hover:bg-[#2B2B27] active:translate-y-[0.5px] disabled:opacity-50"
                  >
                    Save Contract Changes
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Draft Invoice Preview */}
              <div className="ledger-card p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-[#5C5951]" />
                    <h3 className="text-sm font-semibold text-[#151513]">
                      Live Cycle Invoice Preview
                    </h3>
                  </div>
                  <span className="mono-num text-[11px] text-[#5C5951]">
                    {invoice.periodStart} → {invoice.periodEnd}
                  </span>
                </div>
                <div className="divide-y divide-[#EFECE4] text-xs">
                  {invoice.lineItems.map((li, i) => (
                    <div key={i} className="py-2 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[#151513] font-medium">{li.description}</div>
                        <div className="mono-num text-[11px] text-[#847F75]">
                          {li.quantity} {li.unit} × {fmtUsd(li.unitPriceUsd)}
                        </div>
                      </div>
                      <div className="mono-num font-medium text-[#151513]">
                        {fmtUsd(li.amountUsd)}
                      </div>
                    </div>
                  ))}
                  {invoice.discountUsd > 0 && (
                    <div className="py-2 flex items-center justify-between text-[#9A5506]">
                      <span>Negotiated Discount ({invoice.discountPct}%)</span>
                      <span className="mono-num">-{fmtUsd(invoice.discountUsd)}</span>
                    </div>
                  )}
                  <div className="pt-2.5 flex items-center justify-between text-sm font-semibold">
                    <span>Projected Invoice Total</span>
                    <span className="mono-num">{fmtUsd(invoice.totalDueUsd)}</span>
                  </div>
                </div>
              </div>

              {/* Recent Double-Entry Ledger Events */}
              <div className="ledger-card overflow-hidden">
                <div className="px-4 py-3 border-b border-[#EFECE4] flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#151513]">
                    Recent Double-Entry Ledger Runs
                  </h3>
                  <span className="mono-num text-[11px] text-[#847F75]">
                    Showing latest {events.length} of {economics.eventCount}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#F7F6F2] text-[#5C5951] border-b border-[#E4E1D8]">
                      <tr>
                        <th className="py-2 px-3 font-medium">Feature</th>
                        <th className="py-2 px-3 font-medium">Model</th>
                        <th className="py-2 px-3 font-medium text-right">Tokens (In/Out)</th>
                        <th className="py-2 px-3 font-medium text-right">COGS</th>
                        <th className="py-2 px-3 font-medium text-right">Credits</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFECE4]">
                      {events.slice(0, 20).map((ev) => (
                        <tr key={ev.id} className="hover:bg-[#FAF9F6]">
                          <td className="py-2 px-3">
                            <div className="font-medium text-[#151513]">
                              {FEATURE_LABELS[ev.feature]}
                            </div>
                            <div className="mono-num text-[10px] text-[#847F75]">
                              {ev.createdAt.slice(0, 16).replace('T', ' ')}
                            </div>
                          </td>
                          <td className="py-2 px-3 mono-num text-[11px]">
                            <div>{ev.modelId}</div>
                            {ev.routedFromModelId && (
                              <div className="text-[10px] text-[#1D4ED8]">
                                routed from {ev.routedFromModelId}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 mono-num text-right text-[#5C5951]">
                            {fmtTokens(ev.inputTokens)} / {fmtTokens(ev.outputTokens)}
                          </td>
                          <td className="py-2 px-3 mono-num text-right font-medium text-[#151513]">
                            {fmtUsd(ev.cogsUsd, 4)}
                          </td>
                          <td className="py-2 px-3 mono-num text-right text-[#5C5951]">
                            {ev.creditsBurned}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
