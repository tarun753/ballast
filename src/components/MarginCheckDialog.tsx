import React, { useEffect, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { auditCsvString, auditNotes, type AuditReport } from '../../packages/cli/audit.ts';

const EXAMPLE = `customer,monthly_revenue_usd,cost_usd
customer-1,29,4.10
customer-2,29,41.75
customer-3,99,18.20
`;
const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const SHOWN = 50;

/** Runs the margin check on a visitor's own CSV inside the browser. The file is never sent anywhere. */
export function MarginCheckDialog({ open, onClose, contactUrl }: { open: boolean; onClose: () => void; contactUrl?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const run = (csv: string, name: string) => {
    setFileName(name);
    try {
      setReport(auditCsvString(csv));
      setError(null);
    } catch (err) {
      setReport(null);
      setError((err as Error).message);
    }
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    run(await file.text(), file.name);
    input.value = ''; // so the same file can be picked again after a fix
  };

  const partial = (report?.unpricedModels.length ?? 0) > 0;
  const atLeast = partial ? 'at least ' : '';
  const atMost = partial ? 'at most ' : '';

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-labelledby="check-title"
      className="m-auto w-[calc(100%-2rem)] max-w-2xl max-h-[calc(100dvh-2rem)] rounded-xl border border-[#E4E1D8] bg-[#FFFFFF] p-0 text-[#151513] backdrop:bg-[#151513]/50"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <h2 id="check-title" className="text-2xl font-bold leading-tight">
            Check your own customers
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
        <p className="mt-2 text-sm text-[#5C5951]">
          Choose a CSV with one month of AI usage. It is read here in your browser and never uploaded.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label className="h-12 px-5 inline-flex items-center gap-2 rounded-md bg-[#151513] text-base font-medium text-[#FFFFFF] hover:bg-[#2A2A26] cursor-pointer focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#1D4ED8]">
            <Upload className="w-4 h-4" />
            Choose a CSV
            <input type="file" accept=".csv,.tsv,text/csv" onChange={onFile} className="sr-only" />
          </label>
          <button
            type="button"
            onClick={() => run(EXAMPLE, 'Example file')}
            className="h-12 px-3 text-sm font-medium underline underline-offset-4"
          >
            Try an example
          </button>
        </div>

        {!report && !error && (
          <div className="mt-5 text-sm text-[#5C5951]">
            <p>It needs a customer, what they pay a month, and what their AI cost you:</p>
            <pre className="mt-2 p-3 overflow-x-auto rounded-md bg-[#F7F6F2] border border-[#E4E1D8] mono-num text-xs text-[#151513]">{EXAMPLE.trim()}</pre>
            <p className="mt-2">
              No cost column? Use <code className="mono-num text-xs">model</code>,{' '}
              <code className="mono-num text-xs">input_tokens</code> and{' '}
              <code className="mono-num text-xs">output_tokens</code> instead. Customer IDs are fine, no names needed.
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-5 p-3 rounded-md bg-[#FCECEB] border border-[#F2C3C0] text-sm text-[#B42318] break-words">
            {error}
          </p>
        )}

        {report && (
          <div className="mt-5" aria-live="polite">
            <p className="text-xs text-[#5C5951] break-all">{fileName}</p>
            <p className={`mt-1 text-xl font-bold leading-snug ${report.underwaterCount > 0 ? 'text-[#B42318]' : 'text-[#136346]'}`}>
              {report.totalAccounts === 0
                ? 'No customers with revenue in this file.'
                : report.underwaterCount > 0
                  ? `${report.underwaterCount} of ${report.totalAccounts} customers cost more than they pay: ${usd(report.underwaterBleedUsd)} a month.`
                  : `None of these ${report.totalAccounts} customers costs more than they pay${partial ? ', as far as this file shows' : ''}.`}
            </p>
            {report.totalAccounts > 0 && (
              <>
                <p className="mt-1 text-sm text-[#5C5951]">
                  They pay {usd(report.totalRevenueUsd)}. AI costs {atLeast}{usd(report.totalCogsUsd)}. You keep {atMost}{usd(report.totalRevenueUsd - report.totalCogsUsd)} before other costs.
                </p>
                <div className="mt-4 max-h-72 overflow-auto border border-[#E4E1D8] rounded-md" tabIndex={0} role="region" aria-label="Result for each customer">
                  <table className="w-full text-xs sm:text-sm">
                    <thead className="sticky top-0 bg-[#F0EFE9] text-left text-xs text-[#5C5951]">
                      <tr>
                        <th className="px-2 sm:px-3 py-2 font-medium">Customer</th>
                        <th className="px-2 sm:px-3 py-2 font-medium text-right">Pays</th>
                        <th className="px-2 sm:px-3 py-2 font-medium text-right">AI cost</th>
                        <th className="px-2 sm:px-3 py-2 font-medium text-right">Left</th>
                      </tr>
                    </thead>
                    <tbody className="mono-num">
                      {report.accounts.slice(0, SHOWN).map((a) => (
                        <tr key={a.customer} className="border-t border-[#E4E1D8]">
                          <td className="px-2 sm:px-3 py-2 break-all">{a.customer}{a.incomplete && '*'}</td>
                          <td className="px-2 sm:px-3 py-2 text-right">{usd(a.monthlyRevenueUsd)}</td>
                          <td className="px-2 sm:px-3 py-2 text-right">{usd(a.aiCogsUsd)}</td>
                          <td className={`px-2 sm:px-3 py-2 text-right font-medium ${a.grossProfitUsd < 0 ? 'text-[#B42318]' : ''}`}>{usd(a.grossProfitUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {report.accounts.length > SHOWN && (
                  <p className="mt-2 text-xs text-[#5C5951]">Showing the {SHOWN} that leave you the least, out of {report.accounts.length}.</p>
                )}
              </>
            )}
            {auditNotes(report).map((n) => (
              <p key={n} className="mt-3 p-3 rounded-md bg-[#FDF4E6] text-sm text-[#9A5506] break-words">{n}</p>
            ))}
          </div>
        )}

        {contactUrl && (
          <p className="mt-5 pt-4 border-t border-[#E4E1D8] text-sm text-[#5C5951]">
            Want help with your numbers?{' '}
            <a href={contactUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-[#151513] underline underline-offset-4">
              Message Tarun on X
            </a>
            .
          </p>
        )}
      </div>
    </dialog>
  );
}
