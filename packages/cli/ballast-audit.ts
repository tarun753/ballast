#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  band: 'underwater' | 'thin' | 'healthy';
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
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function roundPct(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function computeCogs(
  rate: ProviderRate,
  inputTokens: number,
  outputTokens: number,
  cachedTokens: number,
  toolCalls: number,
): number {
  const safeCached = Math.max(0, Math.min(cachedTokens, inputTokens));
  const uncachedInput = Math.max(0, inputTokens - safeCached);
  const inputCost = (uncachedInput / 1_000_000) * rate.inputPer1M;
  const cachedCost = (safeCached / 1_000_000) * rate.cachedInputPer1M;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * rate.outputPer1M;
  const toolCost = Math.max(0, toolCalls) * (rate.perCallFee > 0 ? rate.perCallFee : 0.008);
  return inputCost + cachedCost + outputCost + toolCost;
}

export function auditCsvString(csvText: string): AuditReport {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error('CSV must include a header row and at least one usage row.');
  }

  const headers = lines[0]
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'));
  const rateMap = new Map(BUILTIN_MODEL_RATES.map((m) => [m.id, m]));
  const sonnetRate = rateMap.get('claude-sonnet-5-5')!;
  const miniRate = rateMap.get('gpt-6.1-terra')!;

  const agg = new Map<
    string,
    {
      rev: number;
      cogs: number;
      simCogs: number;
      events: number;
      modelCost: Map<string, number>;
    }
  >();

  let totalEvents = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = cols[idx] ?? '';
    });

    const customer = rec.customer || rec.customer_id || rec.account || 'unknown_account';
    const monthlyRev = Number.parseFloat(rec.monthly_revenue_usd || rec.mrr_usd || '199') || 199;
    const modelId = rec.model_id || rec.model || 'claude-sonnet-5-5';
    const inputTokens = Number.parseInt(rec.input_tokens || '0', 10) || 0;
    const outputTokens = Number.parseInt(rec.output_tokens || '0', 10) || 0;
    const cachedTokens = Number.parseInt(rec.cached_tokens || '0', 10) || 0;
    const toolCalls = Number.parseInt(rec.tool_calls || '0', 10) || 0;

    const rate = rateMap.get(modelId) ?? sonnetRate;
    const cogs = computeCogs(rate, inputTokens, outputTokens, cachedTokens, toolCalls);

    // Zero-price-shock fix simulation: 65% Opus->Sonnet, 50% GPT-6.3 Astra->Terra, +35% prompt cache lift
    const boostedCache = Math.min(
      inputTokens,
      cachedTokens + Math.round(Math.max(0, inputTokens - cachedTokens) * 0.35),
    );
    const baseCachedCogs = computeCogs(rate, inputTokens, outputTokens, boostedCache, toolCalls);
    let simCogs = baseCachedCogs;
    if (modelId === 'claude-opus-5-5') {
      const alt = computeCogs(sonnetRate, inputTokens, outputTokens, boostedCache, toolCalls);
      simCogs = baseCachedCogs * 0.35 + alt * 0.65;
    } else if (modelId === 'gpt-6.3-astra') {
      const alt = computeCogs(miniRate, inputTokens, outputTokens, boostedCache, toolCalls);
      simCogs = baseCachedCogs * 0.5 + alt * 0.5;
    }

    const cur = agg.get(customer) ?? {
      rev: monthlyRev,
      cogs: 0,
      simCogs: 0,
      events: 0,
      modelCost: new Map(),
    };
    cur.rev = monthlyRev;
    cur.cogs += cogs;
    cur.simCogs += simCogs;
    cur.events += 1;
    cur.modelCost.set(modelId, (cur.modelCost.get(modelId) ?? 0) + cogs);
    agg.set(customer, cur);
    totalEvents += 1;
  }

  let totalRevenueUsd = 0;
  let totalCogsUsd = 0;
  let totalSimCogsUsd = 0;
  let underwaterCount = 0;
  let underwaterBleedUsd = 0;

  const accounts: AuditAccountSummary[] = Array.from(agg.entries())
    .map(([customer, v]) => {
      const cogs = roundMoney(v.cogs);
      const profit = roundMoney(v.rev - cogs);
      const margin = v.rev > 0 ? roundPct((profit / v.rev) * 100) : -100;
      const band: AuditAccountSummary['band'] =
        margin < 20 ? 'underwater' : margin < 55 ? 'thin' : 'healthy';

      totalRevenueUsd += v.rev;
      totalCogsUsd += cogs;
      totalSimCogsUsd += v.simCogs;
      if (band === 'underwater') {
        underwaterCount += 1;
        if (profit < 0) underwaterBleedUsd += Math.abs(profit);
      }

      let topModel = '—';
      let maxCost = -1;
      for (const [m, c] of v.modelCost.entries()) {
        if (c > maxCost) {
          maxCost = c;
          topModel = m;
        }
      }

      return {
        customer,
        monthlyRevenueUsd: roundMoney(v.rev),
        aiCogsUsd: cogs,
        grossProfitUsd: profit,
        grossMarginPct: margin,
        eventCount: v.events,
        topModel,
        simulatedSavedUsd: roundMoney(Math.max(0, v.cogs - v.simCogs)),
        band,
      };
    })
    .sort((a, b) => a.grossMarginPct - b.grossMarginPct);

  const blendedGrossMarginPct =
    totalRevenueUsd > 0 ? roundPct(((totalRevenueUsd - totalCogsUsd) / totalRevenueUsd) * 100) : 0;
  const zeroShockRoutingSavingsUsd = roundMoney(Math.max(0, totalCogsUsd - totalSimCogsUsd));
  const projectedMarginAfterFixPct =
    totalRevenueUsd > 0
      ? roundPct(((totalRevenueUsd - totalSimCogsUsd) / totalRevenueUsd) * 100)
      : 0;

  return {
    totalAccounts: accounts.length,
    totalEvents,
    totalRevenueUsd: roundMoney(totalRevenueUsd),
    totalCogsUsd: roundMoney(totalCogsUsd),
    blendedGrossMarginPct,
    underwaterCount,
    underwaterBleedUsd: roundMoney(underwaterBleedUsd),
    zeroShockRoutingSavingsUsd,
    projectedMarginAfterFixPct,
    accounts,
  };
}

function formatTerminalReport(report: AuditReport): string {
  const red = '\x1b[31m';
  const green = '\x1b[32m';
  const yellow = '\x1b[33m';
  const bold = '\x1b[1m';
  const dim = '\x1b[2m';
  const reset = '\x1b[0m';

  const lines: string[] = [
    '',
    `${bold}BALLAST LOCAL MARGIN AUDIT${reset} ${dim}(100% offline — zero data uploaded)${reset}`,
    '─'.repeat(74),
    `  Accounts audited : ${bold}${report.totalAccounts}${reset}  (${report.totalEvents} metered AI runs)`,
    `  Monthly Revenue  : ${bold}$${report.totalRevenueUsd.toFixed(2)}${reset}   |  AI COGS: ${bold}$${report.totalCogsUsd.toFixed(2)}${reset}`,
    `  Gross Margin     : ${report.blendedGrossMarginPct < 60 ? red : green}${bold}${report.blendedGrossMarginPct.toFixed(1)}%${reset}  (Target >= 75.0%)`,
    `  Underwater Bleed : ${report.underwaterCount > 0 ? red : green}${bold}${report.underwaterCount} accounts losing $${report.underwaterBleedUsd.toFixed(2)}/mo out of pocket${reset}`,
    '─'.repeat(74),
    `  ${bold}Account                  MRR       AI COGS    Margin     Top Model${reset}`,
  ];

  for (const a of report.accounts) {
    const color = a.band === 'underwater' ? red : a.band === 'thin' ? yellow : green;
    const name = a.customer.slice(0, 22).padEnd(23);
    const rev = `$${a.monthlyRevenueUsd.toFixed(0)}`.padStart(7);
    const cogs = `$${a.aiCogsUsd.toFixed(0)}`.padStart(10);
    const gm = `${a.grossMarginPct.toFixed(1)}%`.padStart(9);
    lines.push(`  ${name} ${rev} ${cogs}  ${color}${gm}${reset}   ${dim}${a.topModel}${reset}`);
  }

  lines.push('─'.repeat(74));
  lines.push(
    `  ${green}${bold}Quick Win (Zero Price Shock):${reset} 65% Opus->Sonnet, 50% Astra->Terra, 35% more caching`,
  );
  lines.push(
    `  saves ${green}${bold}$${report.zeroShockRoutingSavingsUsd.toFixed(2)}/mo${reset} and lifts gross margin to ${green}${bold}${report.projectedMarginAfterFixPct.toFixed(1)}%${reset}.`,
  );
  lines.push('');
  return lines.join('\n');
}

function printHelp(): void {
  console.log(`
ballast-audit v1.0.0 — 100% offline AI SaaS gross margin audit

Usage:
  npx ballast-audit [--file <usage.csv>] [--json]

Options:
  --file <path>   Path to CSV (columns: customer, monthly_revenue_usd, model_id,
                  input_tokens, output_tokens, cached_tokens, tool_calls)
  --json          Emit structured JSON report instead of terminal table
  --version, -v   Show version
  --help, -h      Show this help message
`);
}

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
const isMain =
  invokedFile === currentFile ||
  invokedFile.endsWith('ballast-audit.ts') ||
  invokedFile.endsWith('ballast-audit.js') ||
  invokedFile.endsWith('ballast-audit');

if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }
  if (args.includes('--version') || args.includes('-v')) {
    console.log('1.0.0');
    process.exit(0);
  }

  const fileIdx = args.indexOf('--file');
  const pkgRoot = path.resolve(path.dirname(currentFile), path.basename(path.dirname(currentFile)) === 'dist' ? '..' : '.');
  const filePath =
    fileIdx !== -1 && args[fileIdx + 1]
      ? path.resolve(args[fileIdx + 1])
      : path.join(pkgRoot, 'sample-usage.csv');

  if (!fs.existsSync(filePath)) {
    console.error(`Error: CSV file not found at ${filePath}`);
    process.exit(1);
  }

  const csv = fs.readFileSync(filePath, 'utf8');
  const report = auditCsvString(csv);
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTerminalReport(report));
  }
}
