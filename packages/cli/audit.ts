/** The margin check itself. Pure text in, report out, so the CLI and the website (in the browser) share it. */

export interface ProviderRate {
  id: string;
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M: number;
  perCallFee: number;
}

export const BUILTIN_MODEL_RATES: ProviderRate[] = [
  { id: 'claude-opus-5-5', inputPer1M: 4, outputPer1M: 20, cachedInputPer1M: 0.2, perCallFee: 0 },
  { id: 'gpt-6.3-astra', inputPer1M: 8, outputPer1M: 40, cachedInputPer1M: 0.4, perCallFee: 0 },
  { id: 'claude-sonnet-5-5', inputPer1M: 2, outputPer1M: 10, cachedInputPer1M: 0.1, perCallFee: 0 },
  { id: 'gemini-4-hydrogen', inputPer1M: 1.5, outputPer1M: 7.5, cachedInputPer1M: 0.075, perCallFee: 0 },
  { id: 'claude-haiku-5-5', inputPer1M: 0.1, outputPer1M: 0.5, cachedInputPer1M: 0.01, perCallFee: 0 },
  { id: 'gpt-6.1-terra', inputPer1M: 1, outputPer1M: 5, cachedInputPer1M: 0.05, perCallFee: 0 },
  { id: 'gemini-3.5-flash-lite', inputPer1M: 0.3, outputPer1M: 2.5, cachedInputPer1M: 0.03, perCallFee: 0 },
  { id: 'sandbox-exec', inputPer1M: 0, outputPer1M: 0, cachedInputPer1M: 0, perCallFee: 0.035 },
];

export interface AuditAccountSummary {
  customer: string;
  monthlyRevenueUsd: number;
  aiCogsUsd: number;
  grossProfitUsd: number;
  grossMarginPct: number;
  eventCount: number;
  topModel: string;
  simulatedSavedUsd: number;
  /** underwater = costs more than they pay. */
  band: 'underwater' | 'thin' | 'healthy';
  /** Some of this customer's rows had no known price, so the real cost is higher than shown. */
  incomplete: boolean;
}

export interface AuditReport {
  totalAccounts: number;
  totalEvents: number;
  totalRevenueUsd: number;
  totalCogsUsd: number;
  blendedGrossMarginPct: number;
  underwaterCount: number;
  underwaterBleedUsd: number;
  zeroShockRoutingSavingsUsd: number;
  projectedMarginAfterFixPct: number;
  accounts: AuditAccountSummary[];
  /** Models with no built-in rate and no cost column: their rows are counted as $0, never guessed. */
  unpricedModels: string[];
  /** Customers left out because the CSV has no revenue for them. */
  missingRevenue: string[];
  /** Days between the first and last date in the file, or null when it has no dates. */
  periodDays: number | null;
}

const COLUMNS = {
  customer: ['customer', 'customer_id', 'customer_name', 'account', 'account_id', 'user', 'user_id', 'org', 'org_id', 'organization', 'workspace', 'workspace_id', 'tenant', 'tenant_id'],
  revenue: ['monthly_revenue_usd', 'mrr_usd', 'mrr', 'monthly_revenue', 'revenue_usd', 'revenue', 'plan_price', 'price'],
  model: ['model_id', 'model', 'model_name'],
  input: ['input_tokens', 'prompt_tokens', 'tokens_in'],
  output: ['output_tokens', 'completion_tokens', 'tokens_out'],
  /** Already counted inside input tokens (how OpenAI reports it). */
  cached: ['cached_tokens', 'cached_input_tokens'],
  /** Reported on top of input tokens (how Anthropic reports it). */
  cacheRead: ['cache_read_input_tokens', 'cache_read_tokens'],
  cacheWrite: ['cache_creation_input_tokens', 'cache_write_tokens'],
  tools: ['tool_calls'],
  cost: ['cost_usd', 'ai_cost_usd', 'total_cost_usd', 'cost', 'total_cost'],
  date: ['timestamp', 'date', 'created_at', 'time', 'day'],
} as const;
type Column = keyof typeof COLUMNS;

const CACHE_WRITE_MULTIPLIER = 1.25;

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function roundPct(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

/** "$1,200.50" -> 1200.5. Empty or not a number -> NaN. */
function toNumber(raw: string): number {
  const clean = raw.replace(/[$,\s]/g, '');
  return clean === '' ? Number.NaN : Number(clean);
}

function parseTable(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.trimStart().split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', '\t', ';'].reduce((a, b) => (firstLine.split(b).length > firstLine.split(a).length ? b : a));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else if (c !== '\r') cell += c;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((r) => r.some((x) => x !== ''));
}

/** "anthropic/claude-opus-5-5-20261101" -> "claude-opus-5-5" */
function baseModelId(raw: string): string {
  return raw.toLowerCase().replace(/^.*\//, '').replace(/-(\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, '');
}

function computeCogs(
  rate: ProviderRate,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number,
  toolCalls: number,
): number {
  const cached = Math.min(cachedTokens, inputTokens);
  return (
    ((inputTokens - cached) * rate.inputPer1M + cached * rate.cachedInputPer1M + outputTokens * rate.outputPer1M) / 1_000_000 +
    toolCalls * rate.perCallFee
  );
}

export function auditCsvString(csvText: string): AuditReport {
  const [header, ...rows] = parseTable(csvText);
  if (!header || rows.length === 0) {
    throw new Error('The file needs a header row and at least one row of usage.');
  }
  const names = header.map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  const col = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, aliases]) => [key, aliases.map((a) => names.indexOf(a)).find((i) => i !== -1) ?? -1]),
  ) as Record<Column, number>;

  const missing: string[] = [];
  if (col.customer === -1) missing.push('customer');
  if (col.revenue === -1) missing.push('monthly_revenue_usd (what they pay you)');
  if (col.cost === -1 && (col.model === -1 || (col.input === -1 && col.output === -1))) {
    missing.push('cost_usd, or model with input_tokens and output_tokens');
  }
  if (missing.length > 0) {
    throw new Error(`Missing column: ${missing.join('; ')}. Found: ${names.filter(Boolean).join(', ')}.`);
  }

  const rateMap = new Map(BUILTIN_MODEL_RATES.map((m) => [m.id, m]));
  const sonnetRate = rateMap.get('claude-sonnet-5-5')!;
  const terraRate = rateMap.get('gpt-6.1-terra')!;
  const text = (r: string[], c: Column) => (col[c] === -1 ? '' : (r[col[c]] ?? ''));
  const count = (r: string[], c: Column) => Math.max(0, toNumber(text(r, c)) || 0);

  // Revenue can sit on any of a customer's rows, so collect it first.
  const revenue = new Map<string, number>();
  for (const r of rows) {
    const rev = toNumber(text(r, 'revenue'));
    if (text(r, 'customer') && !Number.isNaN(rev)) revenue.set(text(r, 'customer'), rev);
  }

  const agg = new Map<string, { cogs: number; simCogs: number; events: number; incomplete: boolean; modelCost: Map<string, number> }>();
  const unpriced = new Set<string>();
  const missingRevenue = new Set<string>();
  const dates: number[] = [];
  let totalEvents = 0;

  for (const r of rows) {
    const customer = text(r, 'customer');
    if (!revenue.has(customer)) {
      missingRevenue.add(customer || '(no customer name)');
      continue;
    }
    const when = Date.parse(text(r, 'date'));
    if (!Number.isNaN(when)) dates.push(when);

    const cur = agg.get(customer) ?? { cogs: 0, simCogs: 0, events: 0, incomplete: false, modelCost: new Map() };
    agg.set(customer, cur);
    cur.events += 1;
    totalEvents += 1;

    const model = text(r, 'model') || 'not given';
    const rate = rateMap.get(baseModelId(model));
    const ownCost = toNumber(text(r, 'cost'));
    let cogs = 0;
    let simCogs = 0;

    if (!Number.isNaN(ownCost)) {
      // Their own number beats any price list.
      cogs = simCogs = ownCost;
    } else if (!rate) {
      unpriced.add(model);
      cur.incomplete = true;
    } else {
      const cacheRead = count(r, 'cacheRead');
      const input = count(r, 'input') + cacheRead + count(r, 'cacheWrite') * CACHE_WRITE_MULTIPLIER;
      const cached = count(r, 'cached') + cacheRead;
      const output = count(r, 'output');
      const tools = count(r, 'tools');
      cogs = computeCogs(rate, input, output, cached, tools);

      // What-if: 65% Opus->Sonnet, 50% GPT-6.3 Astra->Terra, 35% more prompt caching
      const boosted = Math.min(input, cached + Math.round(Math.max(0, input - cached) * 0.35));
      simCogs = computeCogs(rate, input, output, boosted, tools);
      if (rate.id === 'claude-opus-5-5') {
        simCogs = simCogs * 0.35 + computeCogs(sonnetRate, input, output, boosted, tools) * 0.65;
      } else if (rate.id === 'gpt-6.3-astra') {
        simCogs = simCogs * 0.5 + computeCogs(terraRate, input, output, boosted, tools) * 0.5;
      }
    }
    cur.cogs += cogs;
    cur.simCogs += simCogs;
    cur.modelCost.set(model, (cur.modelCost.get(model) ?? 0) + cogs);
  }

  let totalRevenueUsd = 0;
  let totalCogsUsd = 0;
  let totalSimCogsUsd = 0;
  let underwaterCount = 0;
  let underwaterBleedUsd = 0;

  const accounts = Array.from(agg.entries())
    .map(([customer, v]): AuditAccountSummary => {
      const rev = revenue.get(customer)!;
      const cogs = roundMoney(v.cogs);
      const profit = roundMoney(rev - cogs);
      const margin = rev > 0 ? roundPct((profit / rev) * 100) : profit < 0 ? -100 : 0;
      totalRevenueUsd += rev;
      totalCogsUsd += v.cogs;
      totalSimCogsUsd += v.simCogs;
      if (profit < 0) {
        underwaterCount += 1;
        underwaterBleedUsd -= profit;
      }
      return {
        customer,
        monthlyRevenueUsd: roundMoney(rev),
        aiCogsUsd: cogs,
        grossProfitUsd: profit,
        grossMarginPct: margin,
        eventCount: v.events,
        topModel: [...v.modelCost].sort((a, b) => b[1] - a[1])[0][0],
        simulatedSavedUsd: roundMoney(Math.max(0, v.cogs - v.simCogs)),
        band: profit < 0 ? 'underwater' : margin < 55 ? 'thin' : 'healthy',
        incomplete: v.incomplete,
      };
    })
    .sort((a, b) => a.grossProfitUsd - b.grossProfitUsd);

  const marginPct = (cost: number) => (totalRevenueUsd > 0 ? roundPct(((totalRevenueUsd - cost) / totalRevenueUsd) * 100) : 0);
  let first = Infinity;
  let last = -Infinity;
  for (const d of dates) {
    if (d < first) first = d;
    if (d > last) last = d;
  }

  return {
    totalAccounts: accounts.length,
    totalEvents,
    totalRevenueUsd: roundMoney(totalRevenueUsd),
    totalCogsUsd: roundMoney(totalCogsUsd),
    blendedGrossMarginPct: marginPct(totalCogsUsd),
    underwaterCount,
    underwaterBleedUsd: roundMoney(underwaterBleedUsd),
    zeroShockRoutingSavingsUsd: roundMoney(Math.max(0, totalCogsUsd - totalSimCogsUsd)),
    projectedMarginAfterFixPct: marginPct(totalSimCogsUsd),
    accounts,
    unpricedModels: [...unpriced],
    missingRevenue: [...missingRevenue],
    periodDays: dates.length > 0 ? Math.floor((last - first) / 86_400_000) + 1 : null,
  };
}

/** Plain-English warnings about what the numbers do not cover. */
export function auditNotes(report: AuditReport): string[] {
  const list = (xs: string[]) => xs.slice(0, 8).join(', ') + (xs.length > 8 ? ` and ${xs.length - 8} more` : '');
  const notes: string[] = [];
  if (report.unpricedModels.length > 0) {
    notes.push(`No price known for: ${list(report.unpricedModels)}. Those rows count as $0, so customers marked * cost more than shown. Add a cost_usd column to include them.`);
  }
  if (report.missingRevenue.length > 0) {
    notes.push(`Left out, no revenue given: ${list(report.missingRevenue)}.`);
  }
  if (report.periodDays !== null && (report.periodDays < 26 || report.periodDays > 32)) {
    notes.push(`The file covers ${report.periodDays} days, but revenue is monthly. Use one full month for a fair result.`);
  }
  return notes;
}
