import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  Move,
  Pencil,
  Scaling,
  SlidersHorizontal,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS, PALETTE } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { BuildingLifecycle, JunctionType, RoadTier, ZoneCategory } from '../types/world';
import { SparklineChart } from './MiniCharts';

const LIFECYCLE_BADGE: Record<BuildingLifecycle, { label: string; cls: string }> = {
  constructing: { label: '建设中', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' },
  active: { label: '正常运营', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  vacant: { label: '空置待入驻', cls: 'bg-amber-500/18 text-amber-700 dark:text-amber-300' },
  upgrading: { label: '更新改造中', cls: 'bg-violet-500/15 text-violet-700 dark:text-violet-300' },
};

const ZONE_NAME: Record<ZoneCategory, string> = {
  residential: '住宅',
  commercial: '商业',
  office: '办公',
  industrial: '工业',
  greenery: '绿地',
};

/**
 * 透明因果诊断卡（InspectorCard）
 * 严格遵循 v2.4 共识：对复杂非线性耦合因素展示主要影响方向与相对强弱，绝不伪造精确百分比。
 */
export function InspectorCard() {
  const inspector = useGameStore((s) => s.inspector);
  const clearInspector = useGameStore((s) => s.clearInspector);
  const inspectEntity = useGameStore((s) => s.inspectEntity);
  const openDistrictPopover = useGameStore((s) => s.openDistrictPopover);
  const startDistrictTransform = useGameStore((s) => s.startDistrictTransform);
  const startMovingEntity = useGameStore((s) => s.startMovingEntity);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [districtTab, setDistrictTab] = useState<'overview' | 'charts'>('overview');
  const [districtTrendTab, setDistrictTrendTab] = useState<'pop' | 'price'>('pop');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  const toggleExpand = (key: string) =>
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));

  useEffect(() => {
    setConfirmDeleteId(null);
    setDistrictTab('overview');
    setExpandedKeys({});
    setRenaming(false);
  }, [inspector?.id]);

  if (!inspector) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/86 text-slate-100 border-slate-700/75'
    : 'bg-white/90 text-slate-800 border-stone-200/95';
  const softBox = isDark ? 'bg-white/6' : 'bg-stone-900/[0.035]';

  return (
    <div
      className={`fixed right-20 top-16 z-20 max-h-[calc(100vh-8.5rem)] w-80 overflow-y-auto rounded-2xl border p-4 shadow-lg backdrop-blur-md transition-all ${glass}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {renaming &&
          (inspector.kind === 'district' ||
            inspector.kind === 'building' ||
            inspector.kind === 'road' ||
            inspector.kind === 'landmark') ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                maxLength={24}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    const next = renameDraft.trim();
                    if (next) {
                      dispatchCommand({
                        type: 'RENAME_ENTITY',
                        kind: inspector.kind as 'district' | 'building' | 'road' | 'landmark' | 'railStation',
                        id: inspector.id,
                        name: next,
                      });
                    }
                    setRenaming(false);
                  } else if (e.key === 'Escape') {
                    setRenaming(false);
                  }
                }}
                className={`w-full rounded-lg border px-2 py-0.5 text-sm font-semibold outline-none focus:border-sky-500 ${
                  isDark
                    ? 'border-slate-600 bg-slate-800 text-white'
                    : 'border-stone-300 bg-white text-slate-900'
                }`}
              />
              <button
                type="button"
                onClick={() => {
                  const next = renameDraft.trim();
                  if (next) {
                    dispatchCommand({
                      type: 'RENAME_ENTITY',
                      kind: inspector.kind as 'district' | 'building' | 'road' | 'landmark' | 'railStation',
                      id: inspector.id,
                      name: next,
                    });
                  }
                  setRenaming(false);
                }}
                title="保存名称"
                className="rounded-lg bg-sky-600 p-1 text-white transition hover:bg-sky-500"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-sm font-semibold tracking-tight">{inspector.title}</h3>
              {(inspector.kind === 'district' ||
                inspector.kind === 'building' ||
                inspector.kind === 'road' ||
                inspector.kind === 'landmark' ||
                inspector.kind === 'railStation') && (
                <button
                  type="button"
                  onClick={() => {
                    setRenameDraft(inspector.title);
                    setRenaming(true);
                  }}
                  title="自定义重命名"
                  className="shrink-0 rounded p-0.5 opacity-40 transition hover:bg-black/5 hover:opacity-100"
                >
                  <Pencil className="h-3 w-3" />
                </button>
              )}
            </div>
          )}
          <p className="mt-0.5 text-[11px] opacity-60">{inspector.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={clearInspector}
          className="rounded-full p-1 opacity-55 hover:bg-black/5 hover:opacity-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* v0.5.2-ftue 三段式直白诊断（当前状态 → 实际原因 → 可选解决方向） */}
      {inspector.statusSummary && (
        <div
          className={`mt-2.5 rounded-xl border px-2.5 py-2 text-[11px] leading-relaxed ${
            inspector.statusSummary.tone === 'warning'
              ? isDark
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                : 'border-amber-300/80 bg-amber-50/90 text-amber-900'
              : inspector.statusSummary.tone === 'positive'
                ? isDark
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
                  : 'border-emerald-200/90 bg-emerald-50/80 text-emerald-900'
                : isDark
                  ? 'border-sky-500/25 bg-sky-500/10 text-sky-200'
                  : 'border-sky-200/90 bg-sky-50/80 text-sky-900'
          }`}
        >
          <div className="font-semibold">当前状态：{inspector.statusSummary.status}</div>
          <div className="mt-0.5 opacity-85">原因：{inspector.statusSummary.reason}</div>
          <div className="mt-0.5 opacity-80">方向：{inspector.statusSummary.suggestion}</div>
        </div>
      )}

      {/* 片区卡顶部轻量分段切换：概览 | 供需图表（严格跟随游戏内昼夜主题，绝不受系统暗色模式串色） */}
      {inspector.districtDetails && (
        <div
          className={`mt-2.5 grid grid-cols-2 gap-1 rounded-xl p-0.5 text-[11px] ${
            isDark ? 'bg-white/8' : 'bg-stone-900/[0.06]'
          }`}
        >
          <button
            type="button"
            onClick={() => setDistrictTab('overview')}
            className={`rounded-lg py-1 font-medium transition ${
              districtTab === 'overview'
                ? isDark
                  ? 'bg-slate-700 text-white shadow-xs'
                  : 'bg-white text-slate-900 shadow-xs'
                : 'opacity-60 hover:opacity-100'
            }`}
          >
            片区概览
          </button>
          <button
            type="button"
            onClick={() => setDistrictTab('charts')}
            className={`rounded-lg py-1 font-medium transition ${
              districtTab === 'charts'
                ? isDark
                  ? 'bg-slate-700 text-white shadow-xs'
                  : 'bg-white text-slate-900 shadow-xs'
                : 'opacity-60 hover:opacity-100'
            }`}
          >
            供需图表
          </button>
        </div>
      )}

      {/* 片区「供需图表」视图（紧凑单图切换，绝不遮挡右下角视图栏与底栏） */}
      {inspector.districtDetails && districtTab === 'charts' ? (() => {
        const d = inspector.districtDetails;
        const housingCap = d.housingCapacity ?? 0;
        const netCommute = d.jobs - d.employed;
        const commuteRole =
          netCommute > 80 ? '就业吸纳中心' : netCommute < -80 ? '居住净流出区' : '职住基本平衡';
        const hist = d.history ?? [];
        const cats: Array<Exclude<ZoneCategory, 'greenery'>> = ['residential', 'commercial', 'office', 'industrial'];
        const trackCls = isDark ? 'bg-white/10' : 'bg-stone-900/8';
        const markerCls = isDark ? 'bg-white/85' : 'bg-slate-700/75';
        return (
          <div className="mt-3 space-y-3">
            {/* 产住平衡卡 */}
            <div className={`rounded-xl p-2.5 text-[11px] ${softBox}`}>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-medium opacity-70">产住与通勤结构</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                    isDark ? 'bg-sky-400/15 text-sky-300' : 'bg-[#E6EFF5] text-[#3A6A8C]'
                  }`}
                >
                  {commuteRole}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] tabular-nums">
                <div>
                  <div className="text-[10px] opacity-55">常住 / 住房容量</div>
                  <div className="font-semibold">
                    {d.population.toLocaleString()} / {housingCap.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] opacity-55">本地就业 / 岗位容量</div>
                  <div className="font-semibold">
                    {d.employed.toLocaleString()} / {d.jobs.toLocaleString()}
                  </div>
                </div>
              </div>
            </div>

            {/* 规划 vs 实际占比：单轨彩色条 + 竖标线目标 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] opacity-55">
                <span>实际占比（彩色）vs 规划目标（标线）</span>
              </div>
              {cats.map((c) => {
                const targetPct = Math.round(d.targetRatios[c] * 100);
                const actualPct = Math.round(d.actualRatios[c] * 100);
                if (targetPct === 0 && actualPct === 0) return null;
                return (
                  <div key={c} className="space-y-1 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-medium opacity-85">{ZONE_NAME[c]}</span>
                      <span className="tabular-nums opacity-55">
                        {actualPct}% / 目标 {targetPct}%
                      </span>
                    </div>
                    <div className={`relative h-1.5 w-full rounded-full ${trackCls}`}>
                      {actualPct > 0 && (
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${actualPct}%`, backgroundColor: PALETTE.zoneUiColors[c] }}
                        />
                      )}
                      {targetPct > 0 && (
                        <div
                          className={`absolute -top-0.5 h-2.5 w-[2px] -translate-x-1/2 rounded-full ${markerCls}`}
                          style={{ left: `${Math.min(99, Math.max(2, targetPct))}%` }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 片区近 12 月趋势（单图切换，保持卡片修长克制） */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[10px] font-medium opacity-60">片区近 12 月趋势</span>
                <div
                  className={`flex items-center gap-0.5 rounded-lg p-0.5 text-[10px] ${
                    isDark ? 'bg-white/8' : 'bg-stone-900/[0.06]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setDistrictTrendTab('pop')}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      districtTrendTab === 'pop'
                        ? isDark
                          ? 'bg-slate-700 text-white'
                          : 'bg-white text-slate-900 shadow-xs'
                        : 'opacity-60 hover:opacity-100'
                    }`}
                  >
                    人口岗位
                  </button>
                  <button
                    type="button"
                    onClick={() => setDistrictTrendTab('price')}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      districtTrendTab === 'price'
                        ? isDark
                          ? 'bg-slate-700 text-white'
                          : 'bg-white text-slate-900 shadow-xs'
                        : 'opacity-60 hover:opacity-100'
                    }`}
                  >
                    市场均价
                  </button>
                </div>
              </div>
              {districtTrendTab === 'pop' ? (
                <SparklineChart
                  isDark={isDark}
                  labels={hist.map((h) => h.monthLabel)}
                  series={[
                    { label: '人口', color: '#D99B66', values: hist.map((h) => h.population) },
                    { label: '岗位', color: '#4A89B8', values: hist.map((h) => h.jobs) },
                  ]}
                  height={72}
                />
              ) : (
                <SparklineChart
                  isDark={isDark}
                  labels={hist.map((h) => h.monthLabel)}
                  series={[
                    { label: '均价', color: '#E07A5F', values: hist.map((h) => h.avgPrice), unit: '万' },
                  ]}
                  height={72}
                />
              )}
            </div>
          </div>
        );
      })() : (
        <>
          {/* 核心指标 */}
          <div className="mt-3 grid grid-cols-3 gap-2">
            {inspector.metrics.map((m) => (
              <div key={m.label} className="rounded-xl bg-black/4 px-2.5 py-2 dark:bg-white/6">
                <div className="text-[10px] opacity-55">{m.label}</div>
                <div className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-xs font-semibold tabular-nums">
                  <span>{m.value}</span>
                  {m.trend === 'up' && <TrendingUp className="h-3 w-3 text-emerald-500" />}
                  {m.trend === 'down' && <TrendingDown className="h-3 w-3 text-rose-500" />}
                </div>
              </div>
            ))}
          </div>

          {/* 主要驱动因素（方向 + 强弱，单击展开完整文案） */}
          <div className="mt-3.5">
            <div className="mb-1.5 text-[11px] font-medium opacity-60">主要影响因素</div>
            <div className="space-y-1.5">
              {inspector.factors.map((f, idx) => {
                const key = `factor-${idx}`;
                const expanded = !!expandedKeys[key];
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => toggleExpand(key)}
                    title={expanded ? '点击收起' : f.label}
                    className={`flex w-full cursor-pointer justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                      expanded ? 'items-start' : 'items-center'
                    } ${isDark ? 'bg-white/5 hover:bg-white/10' : 'bg-black/[0.03] hover:bg-black/[0.06]'}`}
                  >
                    <div className={`flex min-w-0 gap-2 ${expanded ? 'items-start' : 'items-center'}`}>
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${expanded ? 'mt-1.5' : ''} ${
                          f.impact === 'positive'
                            ? 'bg-emerald-500'
                            : f.impact === 'negative'
                              ? 'bg-rose-500'
                              : 'bg-slate-400'
                        }`}
                      />
                      <span
                        className={
                          expanded
                            ? 'whitespace-normal break-words leading-relaxed opacity-90'
                            : 'truncate opacity-85'
                        }
                      >
                        {f.label}
                      </span>
                    </div>
                    <span className={`shrink-0 text-[10px] font-medium opacity-60 ${expanded ? 'mt-0.5' : ''}`}>
                      {f.strength}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* 道路专属：车流来源构成（起讫点）+ 原位升级等级 + 公交专用道 */}
      {inspector.roadDetails && (
        <div className="mt-3.5 space-y-3 border-t border-current/10 pt-3">
          {/* 车流起讫点构成：明确展示主要/次要车流从哪到哪、有多少辆与占比 */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-medium opacity-65">车流来源构成（起讫点）</span>
              <span className="tabular-nums opacity-55">
                合计 {inspector.roadDetails.flow} 辆
              </span>
            </div>
            {inspector.roadDetails.flowSources.length === 0 ? (
              <div
                className={`rounded-xl px-2.5 py-2 text-[11px] opacity-65 ${
                  isDark ? 'bg-white/5' : 'bg-black/[0.03]'
                }`}
              >
                当前路段暂无有效车流（需两端连通外部世界与活跃片区）
              </div>
            ) : (
              <div className="space-y-1.5">
                {inspector.roadDetails.flowSources.map((src, idx) => {
                  const isPrimary = idx === 0;
                  const barColor =
                    src.kind === 'through'
                      ? 'bg-[#C48B6E]'
                      : src.kind === 'external'
                        ? 'bg-[#7A9BB8]'
                        : src.kind === 'local'
                          ? 'bg-[#7DA38B]'
                          : isPrimary
                            ? 'bg-[#D97757]'
                            : 'bg-[#5B8DB8]';
                  const srcKey = `flow-${idx}`;
                  const srcExpanded = !!expandedKeys[srcKey];
                  const routeText = `${src.fromLabel} → ${src.toLabel}`;
                  return (
                    <button
                      key={`${src.fromLabel}-${src.toLabel}-${idx}`}
                      type="button"
                      onClick={() => toggleExpand(srcKey)}
                      title={srcExpanded ? '点击收起' : routeText}
                      className={`w-full cursor-pointer rounded-xl px-2.5 py-1.5 text-left transition ${
                        isDark
                          ? 'bg-white/[0.045] hover:bg-white/[0.08]'
                          : 'bg-black/[0.028] hover:bg-black/[0.055]'
                      }`}
                    >
                      <div
                        className={`flex justify-between gap-2 text-[11px] ${
                          srcExpanded ? 'items-start' : 'items-center'
                        }`}
                      >
                        <div className={`flex min-w-0 gap-1.5 ${srcExpanded ? 'items-start' : 'items-center'}`}>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              isPrimary
                                ? isDark
                                  ? 'bg-[#D97757]/25 text-[#F2B39C]'
                                  : 'bg-[#D97757]/15 text-[#B45335]'
                                : isDark
                                  ? 'bg-white/10 text-slate-300'
                                  : 'bg-black/[0.06] text-slate-600'
                            }`}
                          >
                            {isPrimary ? '主要' : '次要'}
                          </span>
                          <span
                            className={
                              srcExpanded
                                ? 'whitespace-normal break-words font-medium leading-snug'
                                : 'truncate font-medium'
                            }
                          >
                            {routeText}
                          </span>
                        </div>
                        <span className="shrink-0 tabular-nums opacity-75">
                          {src.volume} 辆 · {src.share}%
                        </span>
                      </div>
                      <div
                        className={`mt-1 h-1 w-full overflow-hidden rounded-full ${
                          isDark ? 'bg-white/10' : 'bg-black/[0.06]'
                        }`}
                      >
                        <div
                          className={`h-full rounded-full ${barColor}`}
                          style={{ width: `${Math.max(4, Math.min(100, src.share))}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border-t border-current/10 pt-2.5">
            <div className="mb-1.5 text-[11px] font-medium opacity-60">原位平滑升级（绝不拆除两侧建筑）</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'local', label: '社区支路' },
                  { id: 'arterial', label: '城市主干' },
                  { id: 'expressway', label: '快速高架' },
                ] as Array<{ id: RoadTier; label: string }>
              ).map((t) => {
                const active = inspector.roadDetails!.tier === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() =>
                      dispatchCommand({
                        type: 'UPGRADE_ROAD',
                        edgeId: inspector.roadDetails!.id,
                        tier: t.id,
                      })
                    }
                    className={`rounded-xl py-1.5 text-[11px] font-medium transition ${
                      active
                        ? 'bg-sky-600 text-white shadow-sm'
                        : 'border border-current/15 opacity-75 hover:bg-black/5 hover:opacity-100'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() =>
                dispatchCommand({
                  type: 'UPGRADE_ROAD',
                  edgeId: inspector.roadDetails!.id,
                  hasBusLane: !inspector.roadDetails!.hasBusLane,
                })
              }
              className={`mt-2 w-full rounded-xl py-1.5 text-xs font-medium transition ${
                inspector.roadDetails.hasBusLane
                  ? 'bg-teal-600 text-white shadow-sm hover:bg-teal-500'
                  : 'border border-current/15 hover:bg-black/5'
              }`}
            >
              {inspector.roadDetails.hasBusLane ? '✓ 已启用公交专用道（点击关闭）' : '一键开启公交专用道'}
            </button>
          </div>
        </div>
      )}

      {/* 路口专属：一键变形（普通路口 ↔ 环岛 ↔ 简易立交） */}
      {inspector.junctionDetails && (
        <div className="mt-3.5 border-t border-current/10 pt-3">
          <div className="mb-1.5 text-[11px] font-medium opacity-60">路口一键变形（不拆周边建筑）</div>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: 'standard', label: '普通路口' },
                { id: 'roundabout', label: '环岛' },
                { id: 'interchange', label: '简易立交' },
              ] as Array<{ id: JunctionType; label: string }>
            ).map((j) => {
              const active = inspector.junctionDetails!.junctionType === j.id;
              return (
                <button
                  key={j.id}
                  type="button"
                  onClick={() =>
                    dispatchCommand({
                      type: 'SET_JUNCTION_TYPE',
                      nodeId: inspector.junctionDetails!.id,
                      junctionType: j.id,
                    })
                  }
                  className={`rounded-xl py-1.5 text-[11px] font-medium transition ${
                    active
                      ? 'bg-sky-600 text-white shadow-sm'
                      : 'border border-current/15 opacity-75 hover:bg-black/5 hover:opacity-100'
                  }`}
                >
                  {j.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 特色公建地标专属：移动/旋转 + 快捷拆除 */}
      {inspector.landmarkDetails && (
        <div className="mt-3.5 flex items-center gap-2 border-t border-current/10 pt-3">
          <button
            type="button"
            onClick={() => startMovingEntity('landmark', inspector.landmarkDetails!.id)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-sky-500"
          >
            <Move className="h-3.5 w-3.5" />
            移动 / 旋转
          </button>
          <button
            type="button"
            onClick={() => {
              dispatchCommand({ type: 'DELETE_LANDMARK', landmarkId: inspector.landmarkDetails!.id });
              clearInspector();
            }}
            className="shrink-0 rounded-xl border border-rose-500/30 p-1.5 text-rose-500 transition hover:bg-rose-500/10"
            title={`拆除「${inspector.landmarkDetails.name}」`}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 铁路客/货运站专属：快捷拆除 */}
      {inspector.railStationDetails && (
        <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-current/10 pt-3">
          <span className="text-[11px] opacity-65">
            {inspector.railStationDetails.connectedToExternal
              ? '已接入外部干线 · 自动跨城运营中'
              : '未接入边界干线 · 仅限市内运行'}
          </span>
          <button
            type="button"
            onClick={() => {
              dispatchCommand({
                type: 'DELETE_RAIL_STATION',
                stationId: inspector.railStationDetails!.id,
              });
              clearInspector();
            }}
            className="flex shrink-0 items-center gap-1 rounded-xl border border-rose-500/30 px-2.5 py-1.5 text-xs font-medium text-rose-500 transition hover:bg-rose-500/10"
            title={`拆除「${inspector.title}」`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            拆除站点
          </button>
        </div>
      )}

      {/* 单栋建筑专属：真实状态徽章 + 入住/在岗进度条 + 一键跳转所属片区 */}
      {inspector.buildingDetails && (() => {
        const bd = inspector.buildingDetails;
        const badge = LIFECYCLE_BADGE[bd.lifecycle];
        const fillPct = bd.capacity > 0 ? Math.min(100, Math.round((bd.occupied / bd.capacity) * 100)) : 0;
        const barColor =
          bd.lifecycle === 'vacant' ? '#D97706' : PALETTE.zoneUiColors[bd.category];
        return (
          <div className="mt-3.5 border-t border-current/10 pt-3">
            {bd.industryLabel && (
              <div className="mb-2 flex items-center justify-between text-[11px]">
                <span className="opacity-60">细分行业</span>
                <span
                  className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                    isDark ? 'bg-white/10 text-slate-200' : 'bg-stone-900/[0.06] text-slate-700'
                  }`}
                >
                  {bd.industryLabel}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1.5 font-medium opacity-75">
                <Building2 className="h-3.5 w-3.5" />
                {bd.category === 'residential' ? '住宅入住率' : '岗位在岗率'}
              </span>
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
                {badge.label}
              </span>
            </div>

            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${fillPct}%`, backgroundColor: barColor }}
              />
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] opacity-65 tabular-nums">
              <span>
                {bd.occupied} / {bd.capacity} {bd.category === 'residential' ? '人' : '岗'}（{fillPct}%）
              </span>
              <span>
                {bd.vacantMonths > 0 ? `空置 ${bd.vacantMonths} 个月` : `楼龄 ${bd.ageMonths} 个月`}
              </span>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => startMovingEntity('building', bd.id)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-sky-500"
              >
                <Move className="h-3.5 w-3.5" />
                移动 / 旋转
              </button>
              <button
                type="button"
                onClick={() => inspectEntity('district', bd.districtId)}
                className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-current/15 py-1.5 text-xs font-medium transition hover:bg-black/5"
              >
                所属片区
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* 片区专属：实时功能占比条 + 主导产业 + 快捷打开调控 */}
      {inspector.districtDetails && (
        <div className="mt-3.5 border-t border-current/10 pt-3">
          {districtTab === 'overview' && (
            <>
              <div className="mb-1.5 flex items-center justify-between text-[11px] opacity-60">
                <span>实际功能占比</span>
                <span>主导产业构成</span>
              </div>

              <div className="flex h-2 w-full overflow-hidden rounded-full bg-black/10">
                {(Object.keys(inspector.districtDetails.actualRatios) as ZoneCategory[]).map((k) => {
                  const w = inspector.districtDetails!.actualRatios[k] * 100;
                  if (w < 1) return null;
                  return (
                    <div
                      key={k}
                      style={{ width: `${w}%`, backgroundColor: PALETTE.zoneUiColors[k] }}
                      title={`${ZONE_NAME[k]} ${Math.round(w)}%`}
                    />
                  );
                })}
              </div>

              <div className="mt-2 space-y-1">
                {inspector.districtDetails.dominantIndustries.map((ind) => (
                  <div key={ind.label} className="flex items-center justify-between text-[11px]">
                    <span className="opacity-80">{ind.label}</span>
                    <span className="tabular-nums opacity-55">{Math.round(ind.share * 100)}%</span>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className={`${districtTab === 'overview' ? 'mt-3' : ''} flex items-center gap-2`}>
            <button
              type="button"
              onClick={() => openDistrictPopover(inspector.districtDetails!.id)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-current/15 py-1.5 text-xs font-medium transition hover:bg-black/5"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              规划占比
            </button>
            <button
              type="button"
              onClick={() => startDistrictTransform(inspector.districtDetails!.id)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-sky-500"
              title="像图片裁剪/PPT一样在地图上直接拖拽调整片区大小与位置"
            >
              <Scaling className="h-3.5 w-3.5" />
              调整大小
            </button>
            {confirmDeleteId === inspector.districtDetails.id ? (
              <button
                type="button"
                onClick={() => {
                  dispatchCommand({ type: 'DELETE_DISTRICT', districtId: inspector.districtDetails!.id });
                  clearInspector();
                  setConfirmDeleteId(null);
                }}
                className="shrink-0 rounded-xl bg-rose-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-rose-500"
                title="再次点击确认删除该片区"
              >
                确认删
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteId(inspector.districtDetails!.id)}
                className="shrink-0 rounded-xl border border-rose-500/30 p-1.5 text-rose-500 transition hover:bg-rose-500/10"
                title="删除此片区（二次点击确认，暂停态可 Ctrl+Z 撤销）"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
