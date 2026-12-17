#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditCsvString, auditNotes, type AuditReport } from './audit.js';

export * from './audit.js';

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
    `  Losing money     : ${report.underwaterCount > 0 ? red : green}${bold}${report.underwaterCount} of ${report.totalAccounts} customers cost more than they pay: $${report.underwaterBleedUsd.toFixed(2)}/mo${reset}`,
    '─'.repeat(74),
    `  ${bold}Account                  MRR       AI COGS    Margin     Top Model${reset}`,
  ];

  for (const a of report.accounts) {
    const color = a.band === 'underwater' ? red : a.band === 'thin' ? yellow : green;
    const name = (a.customer.slice(0, 21) + (a.incomplete ? '*' : '')).padEnd(23);
    const rev = `$${a.monthlyRevenueUsd.toFixed(0)}`.padStart(7);
    const cogs = `$${a.aiCogsUsd.toFixed(0)}`.padStart(10);
    const gm = (a.monthlyRevenueUsd > 0 ? `${a.grossMarginPct.toFixed(1)}%` : 'free').padStart(9);
    lines.push(`  ${name} ${rev} ${cogs}  ${color}${gm}${reset}   ${dim}${a.topModel}${reset}`);
  }

  lines.push('─'.repeat(74));
  if (report.zeroShockRoutingSavingsUsd > 0) {
    lines.push(
      `  ${bold}What if:${reset} 65% Opus->Sonnet, 50% Astra->Terra and 35% more caching would save`,
      `  about ${green}${bold}$${report.zeroShockRoutingSavingsUsd.toFixed(2)}/mo${reset} (margin ${report.projectedMarginAfterFixPct.toFixed(1)}%). An estimate: check quality first.`,
    );
  }
  for (const note of auditNotes(report)) lines.push(`  ${yellow}${note}${reset}`);
  lines.push('');
  return lines.join('\n');
}

function printHelp(): void {
  console.log(`
ballast-audit v1.1.0 — 100% offline AI SaaS gross margin audit

Usage:
  npx ballast-audit [--file <usage.csv>] [--json]

Options:
  --file <path>   Path to CSV (columns: customer, monthly_revenue_usd, model_id,
                  input_tokens, output_tokens, cached_tokens, tool_calls).
                  Have your own cost per row? Add cost_usd and it is used instead.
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
    console.log('1.1.0');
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
  let report: AuditReport;
  try {
    report = auditCsvString(csv);
  } catch (err) {
    console.error(`Error: ${(err as Error).message}`);
    process.exit(1);
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTerminalReport(report));
  }
}
