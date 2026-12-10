import React, { useState } from 'react';
import type { CustomerReplayDelta, DailySeriesPoint } from '../../shared/types.ts';
import { fmtPct, fmtUsd } from '../lib/api.ts';

export const RevenueCogsTrendChart: React.FC<{ series: DailySeriesPoint[] }> = ({ series }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (series.length === 0) {
    return (
      <div className="h-52 flex items-center justify-center text-sm text-[#847F75]">
        No daily ledger activity recorded yet.
      </div>
    );
  }

  const width = 760;
  const height = 216;
  const padLeft = 56;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    100,
    ...series.map((d) => Math.max(d.revenueAccruedUsd, d.cogsUsd)),
  ) * 1.15;

  const yPos = (val: number) => padTop + plotH - (val / maxVal) * plotH;
  const stepX = plotW / Math.max(1, series.length);
  const barW = Math.max(5, Math.min(16, stepX * 0.62));

  const avgRev = series[0]?.revenueAccruedUsd ?? 0;
  const revY = yPos(avgRev);

  const ticks = [0, maxVal * 0.5, maxVal];
  const active = hoveredIdx !== null ? series[hoveredIdx] : series[series.length - 1];

  return (
    <div className="w-full">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3 text-xs">
        <div className="flex items-center gap-4 text-[#5C5951]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#136346] inline-block" />
            Daily Rev Run-Rate
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#151513] inline-block" />
            Healthy COGS
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-[2px] bg-[#B42318] inline-block" />
            Margin Squeeze (&lt;55%)
          </span>
        </div>
        {active && (
          <div className="mono-num text-[11px] text-[#151513] bg-[#F0EFE9] px-2.5 py-1 rounded border border-[#E4E1D8]">
            <span className="text-[#5C5951]">{active.date}</span>
            <span className="mx-2 text-[#CFCBC0]">|</span>
            <span>COGS {fmtUsd(active.cogsUsd, 0)}</span>
            <span className="mx-2 text-[#CFCBC0]">|</span>
            <span
              className={
                active.grossMarginPct < 55 ? 'text-[#B42318] font-medium' : 'text-[#136346] font-medium'
              }
            >
              {fmtPct(active.grossMarginPct)} GM
            </span>
            <span className="mx-2 text-[#CFCBC0]">|</span>
            <span className="text-[#5C5951]">{active.events} runs</span>
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block select-none"
        role="img"
        aria-label="30-day accrued revenue run-rate versus daily AI inference COGS"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {ticks.map((t, i) => {
          const y = yPos(t);
          return (
            <g key={i}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#EAE7DE"
                strokeWidth="1"
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-[#847F75] text-[10px]"
                style={{ fontFamily: 'IBM Plex Mono, monospace' }}
              >
                ${Math.round(t)}
              </text>
            </g>
          );
        })}

        {/* Daily COGS bars */}
        {series.map((d, idx) => {
          const x = padLeft + idx * stepX + (stepX - barW) / 2;
          const y = yPos(d.cogsUsd);
          const h = Math.max(2, padTop + plotH - y);
          const isSqueeze = d.grossMarginPct < 55;
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={d.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              className="cursor-pointer"
            >
              {/* Invisible hit target */}
              <rect
                x={padLeft + idx * stepX}
                y={padTop}
                width={stepX}
                height={plotH}
                fill={isHovered ? 'rgba(29, 78, 216, 0.05)' : 'transparent'}
              />
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx="2"
                fill={isSqueeze ? '#B42318' : '#151513'}
                opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
              />
            </g>
          );
        })}

        {/* Daily Revenue Reference Line */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={revY}
          y2={revY}
          stroke="#136346"
          strokeWidth="1.75"
          strokeDasharray="5 4"
        />

        {/* X-axis date ticks */}
        {[0, Math.floor(series.length / 2), series.length - 1].map((idx) => {
          const d = series[idx];
          if (!d) return null;
          const x = padLeft + idx * stepX + stepX / 2;
          return (
            <text
              key={idx}
              x={x}
              y={height - 8}
              textAnchor={idx === 0 ? 'start' : idx === series.length - 1 ? 'end' : 'middle'}
              className="fill-[#847F75] text-[10px]"
              style={{ fontFamily: 'IBM Plex Mono, monospace' }}
            >
              {d.date.slice(5)}
            </text>
          );
        })}
      </svg>
    </div>
  );
};

export const MarginShiftDumbbellChart: React.FC<{
  deltas: CustomerReplayDelta[];
}> = ({ deltas }) => {
  // Show the 10 most affected or lowest-margin accounts for razor-sharp readability
  const sorted = [...deltas]
    .sort((a, b) => a.beforeMarginPct - b.beforeMarginPct)
    .slice(0, 10);

  if (sorted.length === 0) return null;

  const minVal = Math.min(-100, ...sorted.map((d) => Math.min(d.beforeMarginPct, d.afterMarginPct)));
  const maxVal = 100;
  const domainMin = Math.floor(minVal / 25) * 25;

  const width = 680;
  const rowH = 29;
  const padTop = 26;
  const padBottom = 26;
  const padLeft = 172;
  const padRight = 54;
  const height = padTop + sorted.length * rowH + padBottom;
  const plotW = width - padLeft - padRight;

  const xPos = (pct: number) => {
    const clamped = Math.max(domainMin, Math.min(maxVal, pct));
    return padLeft + ((clamped - domainMin) / (maxVal - domainMin)) * plotW;
  };

  const zeroX = xPos(0);
  const targetX = xPos(60);

  return (
    <div className="w-full">
      {/* Dedicated Mobile Trajectory View (<640px) — Zero Clipping, Zero Horizontal Scroll */}
      <div className="sm:hidden space-y-2.5">
        {sorted.map((row) => {
          const afterColor =
            row.afterBand === 'underwater'
              ? 'text-[#B42318] bg-[#FCECEB]'
              : row.afterBand === 'thin'
                ? 'text-[#9A5506] bg-[#FDF4E6]'
                : 'text-[#136346] bg-[#EBF6F1]';
          const barWidth = Math.max(4, Math.min(100, Math.round((row.afterMarginPct + 100) / 2)));
          return (
            <div
              key={row.customerId}
              className="p-2.5 rounded-md bg-[#F7F6F2] border border-[#EBE8DF] text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#151513] truncate">{row.customerName}</span>
                <span
                  className={`mono-num text-[11px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                    row.marginDeltaPts > 0.1
                      ? 'text-[#136346] bg-[#EBF6F1]'
                      : row.marginDeltaPts < -0.1
                        ? 'text-[#B42318] bg-[#FCECEB]'
                        : 'text-[#5C5951] bg-[#EAE7DE]'
                  }`}
                >
                  {row.marginDeltaPts > 0 ? '+' : ''}
                  {row.marginDeltaPts.toFixed(0)}pt
                </span>
              </div>
              <div className="flex items-center justify-between mono-num text-[11px]">
                <span className="text-[#5C5951]">Before {fmtPct(row.beforeMarginPct)}</span>
                <span className={`px-1.5 py-0.5 rounded font-semibold ${afterColor}`}>
                  After {fmtPct(row.afterMarginPct)}
                </span>
              </div>
              <div className="h-1.5 w-full bg-[#E4E1D8] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${
                    row.afterBand === 'underwater'
                      ? 'bg-[#B42318]'
                      : row.afterBand === 'thin'
                        ? 'bg-[#9A5506]'
                        : 'bg-[#136346]'
                  }`}
                  style={{ width: `${barWidth}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Precision SVG Dumbbell Chart (>=640px) */}
      <div className="hidden sm:block w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto block"
          role="img"
          aria-label="Before and after gross margin shift per customer account"
        >
        {/* Background danger zone (< 0%) */}
        <rect
          x={padLeft}
          y={padTop - 6}
          width={Math.max(0, zeroX - padLeft)}
          height={sorted.length * rowH + 8}
          fill="#FCECEB"
          opacity="0.55"
        />

        {/* Reference vertical lines */}
        <line
          x1={zeroX}
          x2={zeroX}
          y1={padTop - 8}
          y2={height - padBottom}
          stroke="#B42318"
          strokeWidth="1.2"
          strokeDasharray="3 3"
        />
        <text
          x={zeroX}
          y={14}
          textAnchor="middle"
          className="fill-[#B42318] text-[10px] font-medium"
          style={{ fontFamily: 'IBM Plex Mono, monospace' }}
        >
          0% breakeven
        </text>

        <line
          x1={targetX}
          x2={targetX}
          y1={padTop - 8}
          y2={height - padBottom}
          stroke="#136346"
          strokeWidth="1.2"
          strokeDasharray="3 3"
        />
        <text
          x={targetX}
          y={14}
          textAnchor="middle"
          className="fill-[#136346] text-[10px] font-medium"
          style={{ fontFamily: 'IBM Plex Mono, monospace' }}
        >
          60% target
        </text>

        {sorted.map((row, idx) => {
          const y = padTop + idx * rowH + rowH / 2;
          const x1 = xPos(row.beforeMarginPct);
          const x2 = xPos(row.afterMarginPct);
          const improved = row.marginDeltaPts >= 0;
          const afterColor =
            row.afterBand === 'underwater'
              ? '#B42318'
              : row.afterBand === 'thin'
                ? '#9A5506'
                : '#136346';

          return (
            <g key={row.customerId}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#EFECE4"
                strokeWidth="1"
              />
              <text
                x={padLeft - 10}
                y={y + 3.5}
                textAnchor="end"
                className="fill-[#151513] text-[11px]"
                style={{ fontFamily: 'IBM Plex Sans, sans-serif' }}
              >
                {row.customerName.length > 22
                  ? `${row.customerName.slice(0, 21)}…`
                  : row.customerName}
              </text>

              {/* Shift connector */}
              <line
                x1={x1}
                x2={x2}
                y1={y}
                y2={y}
                stroke={improved ? '#1D4ED8' : '#B42318'}
                strokeWidth="2.4"
                opacity="0.75"
              />

              {/* Before dot (hollow) */}
              <circle
                cx={x1}
                cy={y}
                r="4"
                fill="#FFFFFF"
                stroke="#5C5951"
                strokeWidth="1.75"
              />

              {/* After dot (solid) */}
              <circle cx={x2} cy={y} r="4.8" fill={afterColor} />

              {/* Right delta label */}
              <text
                x={width - padRight + 8}
                y={y + 3.5}
                textAnchor="start"
                className="text-[10.5px] font-medium"
                fill={row.marginDeltaPts > 0.1 ? '#136346' : row.marginDeltaPts < -0.1 ? '#B42318' : '#847F75'}
                style={{ fontFamily: 'IBM Plex Mono, monospace' }}
              >
                {row.marginDeltaPts > 0 ? `+${row.marginDeltaPts.toFixed(0)}pt` : `${row.marginDeltaPts.toFixed(0)}pt`}
              </text>
            </g>
          );
        })}

        {/* Bottom legend */}
        <g transform={`translate(${padLeft}, ${height - 10})`}>
          <circle cx="5" cy="-3" r="3.5" fill="#FFFFFF" stroke="#5C5951" strokeWidth="1.5" />
          <text x="14" y="0" className="fill-[#5C5951] text-[10px]">
            Before replay
          </text>
          <circle cx="96" cy="-3" r="4" fill="#136346" />
          <text x="106" y="0" className="fill-[#5C5951] text-[10px]">
            After replay (healthy)
          </text>
          <circle cx="228" cy="-3" r="4" fill="#B42318" />
          <text x="238" y="0" className="fill-[#5C5951] text-[10px]">
            Still underwater
          </text>
        </g>
      </svg>
      </div>
    </div>
  );
};
