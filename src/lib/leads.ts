/**
 * Where "Find my underwater customers" requests go. Only the hosted demo shows the form:
 * a self-hosted Ballast never talks to anyone but its own server.
 * The key is a publishable, insert-only key (row level security blocks reading), so it is safe in the browser.
 */
const LEADS_URL: string = '';
const LEADS_KEY: string = '';

const host = typeof location === 'undefined' ? '' : location.hostname;
const preview = host === 'localhost' && new URLSearchParams(location.search).has('lead');
/** The shared public demo, where nobody should type in real customer data. */
export const isPublicDemo = host === 'ballast-ledger.onrender.com' || preview;
export const leadsEnabled = isPublicDemo && LEADS_URL !== '';
export const CONTACT_URL = isPublicDemo ? 'https://x.com/tarununfolded' : undefined;

export interface Lead {
  email: string;
  product: string;
  monthly_ai_spend: string;
}

export async function sendLead(lead: Lead): Promise<void> {
  if (!LEADS_URL) throw new Error('The form is not connected yet.');
  const res = await fetch(LEADS_URL, {
    method: 'POST',
    headers: { apikey: LEADS_KEY, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ ...lead, source: new URLSearchParams(location.search).get('from')?.slice(0, 40) ?? 'demo' }),
  });
  if (!res.ok) throw new Error('That did not go through. Please try again.');
}
