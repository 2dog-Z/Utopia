import { useId, useState } from 'react';
import type { SupplyDemandRow, SupplyDemandStatus } from '../types/world';

const ROW_BAR_COLOR: Record<SupplyDemandRow['key'], string> = {
  housing: '#D99B66',
  commercial: '#E07A5F',
  office: '#4A89B8',
  industrial: '#7F8C99',
};

function getStatusStyle(status: SupplyDemandStatus, isDark: boolean): string {
  if (isDark) {
    switch (status) {
      case 'high_demand':
        return 'bg-rose-400/14 text-rose-300';
      case 'demand':
        return 'bg-amber-400/14 text-amber-300';
      case 'balanced':
        return 'bg-emerald-400/14 text-emerald-300';
      case 'surplus':
        return 'bg-sky-400/14 text-sky-300';
      case 'high_surplus':
        return 'bg-slate-400/18 text-slate-200';
    }
  }
  switch (status) {
    case 'high_demand':
      return 'bg-[#F5E6E4] text-[#A84A42]';
    case 'demand':
      return 'bg-[#F6EFE2] text-[#9A6B2F]';
    case 'balanced':
      return 'bg-[#E6F0EA] text-[#3B7358]';
    case 'surplus':
      return 'bg-[#E6EFF5] text-[#3A6A8C]';
    case 'high_surplus':
      return 'bg-[#EAECEF] text-[#4E5A68]';
  }
}

/**
 * 极简莫兰迪建筑风：4 类城市供需单轨对比条
 * - 每行仅 1 条纤细圆角轨道（彩色条=当前产出，深色短标线=当前需求），干净无冗杂双轨
 */
export function SupplyDemandBars({ rows, isDark = false }: { rows: SupplyDemandRow[]; isDark?: boolean }) {
  const trackCls = isDark ? 'bg-white/10' : 'bg-stone-900/8';
  const markerCls = isDark ? 'bg-white/85' : 'bg-slate-700/75';

  return (
    <div className="space-y-2.5">
      {rows.map((row) => {
        const maxVal = Math.max(1, row.supply, row.demand);
        const supplyPct = Math.round((row.supply / maxVal) * 100);
        const demandPct = Math.round((row.demand / maxVal) * 100);
        return (
          <div key={row.key} className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-1.5">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: ROW_BAR_COLOR[row.key] }}
                />
                <span className="font-medium opacity-90">{row.label}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] tabular-nums opacity-55">
                  {row.supply.toLocaleString()} / 需 {row.demand.toLocaleString()}
                </span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none ${getStatusStyle(
                    row.status,
                    isDark,
                  )}`}
                >
                  {row.statusLabel}
                </span>
              </div>
            </div>
            <div className={`relative h-1.5 w-full rounded-full ${trackCls}`}>
              {supplyPct > 0 && (
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${supplyPct}%`, backgroundColor: ROW_BAR_COLOR[row.key] }}
                />
              )}
              {row.demand > 0 && (
                <div
                  title={`当前需求：${row.demand.toLocaleString()}`}
                  className={`absolute -top-0.5 h-2.5 w-[2px] -translate-x-1/2 rounded-full ${markerCls}`}
                  style={{ left: `${Math.min(99, Math.max(2, demandPct))}%` }}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface SparkSeries {
  label: string;
  color: string;
  values: number[];
  unit?: string;
}

/** 将点集转为平滑二次贝塞尔 SVG 路径 */
function buildSmoothPath(points: Array<[number, number]>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  let d = `M ${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const xc = (points[i][0] + points[i + 1][0]) / 2;
    const yc = (points[i][1] + points[i + 1][1]) / 2;
    d += ` Q ${points[i][0].toFixed(1)},${points[i][1].toFixed(1)} ${xc.toFixed(1)},${yc.toFixed(1)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last[0].toFixed(1)},${last[1].toFixed(1)}`;
  return d;
}

/**
 * 极简建筑纸感 SVG 折线图：
 * - 自动留足 25% 上下留白，平稳数值居中呈现（绝不贴死上下边界变成大灰块）
 * - 平滑曲线 + 柔和垂直渐变底影 + 悬停月份精确读数
 */
export function SparklineChart({
  labels,
  series,
  height = 84,
  isDark = false,
}: {
  labels: string[];
  series: SparkSeries[];
  height?: number;
  isDark?: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const n = labels.length;

  const boxCls = isDark ? 'bg-white/5 border-white/6' : 'bg-stone-900/[0.03] border-stone-900/[0.05]';

  if (n < 2) {
    return (
      <div
        className={`flex h-20 items-center justify-center rounded-xl border text-[11px] opacity-55 ${boxCls}`}
      >
        运行满 2 个模拟月后生成趋势曲线
      </div>
    );
  }

  const width = 276;
  const padL = 6;
  const padR = 6;
  const padT = 10;
  const padB = 10;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = series.flatMap((s) => s.values);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const rawSpan = rawMax - rawMin;

  // 为平直或窄幅曲线自动留出优雅的上下呼吸空间
  const padMargin = rawSpan < 1e-3 ? Math.max(1, Math.abs(rawMax) * 0.25) : rawSpan * 0.28;
  const minV = Math.max(0, rawMin - padMargin);
  const maxV = rawMax + padMargin;
  const span = Math.max(1e-3, maxV - minV);

  const toX = (i: number) => padL + (i / (n - 1)) * plotW;
  const toY = (v: number) => padT + plotH - ((v - minV) / span) * plotH;

  const activeIdx = hoverIdx !== null ? Math.min(n - 1, Math.max(0, hoverIdx)) : n - 1;

  return (
    <div className={`rounded-xl border px-3 py-2.5 ${boxCls}`}>
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
        <div className="flex items-center gap-3">
          {series.map((s) => (
            <span key={s.label} className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: s.color }} />
              <span className="opacity-60">{s.label}</span>
              <span className="font-semibold tabular-nums opacity-95">
                {s.values[activeIdx]}
                {s.unit ?? ''}
              </span>
            </span>
          ))}
        </div>
        <span className="shrink-0 text-[10px] opacity-45">{labels[activeIdx]}</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full select-none overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
          setHoverIdx(Math.round(relX * (n - 1)));
        }}
      >
        <defs>
          {series.map((s, idx) => (
            <linearGradient key={s.label} id={`grad-${uid}-${idx}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.18} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.0} />
            </linearGradient>
          ))}
        </defs>

        {/* 极细水平网格参考线 */}
        <line
          x1={padL}
          y1={padT + plotH / 2}
          x2={padL + plotW}
          y2={padT + plotH / 2}
          stroke="currentColor"
          strokeOpacity={0.08}
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        <line
          x1={padL}
          y1={padT + plotH}
          x2={padL + plotW}
          y2={padT + plotH}
          stroke="currentColor"
          strokeOpacity={0.1}
          strokeWidth={1}
        />

        {series.map((s, sIdx) => {
          const coords: Array<[number, number]> = s.values.map((v, i) => [toX(i), toY(v)]);
          const linePath = buildSmoothPath(coords);
          const first = coords[0];
          const last = coords[coords.length - 1];
          const areaPath = `${linePath} L ${last[0].toFixed(1)},${(padT + plotH).toFixed(1)} L ${first[0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

          return (
            <g key={s.label}>
              <path d={areaPath} fill={`url(#grad-${uid}-${sIdx})`} />
              <path
                d={linePath}
                fill="none"
                stroke={s.color}
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle
                cx={coords[activeIdx][0]}
                cy={coords[activeIdx][1]}
                r={3}
                fill={s.color}
                stroke={isDark ? '#0F172A' : '#FFFFFF'}
                strokeWidth={1.4}
              />
            </g>
          );
        })}

        {hoverIdx !== null && (
          <line
            x1={toX(activeIdx)}
            y1={padT}
            x2={toX(activeIdx)}
            y2={padT + plotH}
            stroke="currentColor"
            strokeOpacity={0.2}
            strokeDasharray="2 2"
            strokeWidth={1}
          />
        )}
      </svg>
    </div>
  );
}
