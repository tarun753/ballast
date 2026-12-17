import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, X } from 'lucide-react';
import { sendLead } from '../lib/leads.ts';

const SPEND = ['Under $1k', '$1k to $5k', '$5k to $25k', 'Over $25k'];
const field =
  'w-full h-11 px-3 rounded-md border border-[#CFCBC0] bg-[#FFFFFF] text-base text-[#151513] placeholder:text-[#847F75]';

export function LeadDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get('website')) return setState('sent'); // only bots fill the hidden field
    setState('sending');
    setError(null);
    try {
      await sendLead({
        email: String(f.get('email')).trim(),
        product: String(f.get('product')).trim(),
        monthly_ai_spend: String(f.get('spend')),
      });
      setState('sent');
    } catch (err) {
      setError((err as Error).message);
      setState('idle');
    }
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-labelledby="lead-title"
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[#E4E1D8] bg-[#FFFFFF] p-0 text-[#151513] backdrop:bg-[#151513]/50"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id="lead-title" className="text-2xl font-bold leading-tight">
            {state === 'sent' ? 'Got it.' : 'Find your underwater customers'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 -mt-1 w-11 h-11 shrink-0 inline-flex items-center justify-center rounded-md text-[#5C5951] hover:bg-[#F0EFE9]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {state === 'sent' ? (
          <p role="status" className="mt-2 flex gap-2 text-sm text-[#5C5951]">
            <CheckCircle2 className="w-5 h-5 shrink-0 text-[#136346]" />
            We&rsquo;ll email you to set up Ballast on your own usage data.
          </p>
        ) : (
          <form onSubmit={submit} className="mt-2 space-y-4">
            <p className="text-sm text-[#5C5951]">
              This demo runs on sample data. Tell us where to reach you and we&rsquo;ll help you run
              it on yours.
            </p>
            <label className="block text-sm font-medium">
              Work email
              <input name="email" type="email" required maxLength={200} autoComplete="email" placeholder="you@company.com" className={`${field} mt-1`} />
            </label>
            <label className="block text-sm font-medium">
              Your product
              <input name="product" required maxLength={200} autoComplete="organization" placeholder="Name or website" className={`${field} mt-1`} />
            </label>
            <label className="block text-sm font-medium">
              Monthly AI bill
              <select name="spend" required defaultValue="" className={`${field} mt-1`}>
                <option value="" disabled>
                  Choose a range
                </option>
                {SPEND.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
            {error && (
              <p role="alert" className="text-sm text-[#B42318]">
                {error}
              </p>
            )}
            <button
              disabled={state === 'sending'}
              className="w-full h-12 inline-flex items-center justify-center gap-2 rounded-md bg-[#151513] text-base font-medium text-[#FFFFFF] hover:bg-[#2A2A26] disabled:opacity-60"
            >
              {state === 'sending' ? 'Sending…' : 'Find my underwater customers'}
              {state !== 'sending' && <ArrowRight className="w-4 h-4" />}
            </button>
            <p className="text-xs text-[#5C5951]">We only use this to contact you about Ballast.</p>
          </form>
        )}
      </div>
    </dialog>
  );
}
