import { Scaling, SlidersHorizontal, TrendingDown, TrendingUp, X } from 'lucide-react';
import { ATMOSPHERE_CONFIGS, PALETTE } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { JunctionType, RoadTier, ZoneCategory } from '../types/world';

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
  const openDistrictPopover = useGameStore((s) => s.openDistrictPopover);
  const startDistrictTransform = useGameStore((s) => s.startDistrictTransform);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const atmosphere = useGameStore((s) => s.atmosphere);

  if (!inspector) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/84 text-slate-100 border-slate-700/75'
    : 'bg-white/88 text-slate-800 border-stone-200/95';

  return (
    <div
      className={`fixed right-5 top-20 z-20 w-80 rounded-2xl border p-4 shadow-lg backdrop-blur-md transition-all ${glass}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold tracking-tight">{inspector.title}</h3>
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

      {/* 核心指标 */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        {inspector.metrics.map((m) => (
          <div key={m.label} className="rounded-xl bg-black/4 px-2.5 py-2 dark:bg-white/6">
            <div className="text-[10px] opacity-55">{m.label}</div>
            <div className="mt-0.5 flex items-center gap-1 text-xs font-semibold tabular-nums">
              <span>{m.value}</span>
              {m.trend === 'up' && <TrendingUp className="h-3 w-3 text-emerald-500" />}
              {m.trend === 'down' && <TrendingDown className="h-3 w-3 text-rose-500" />}
            </div>
          </div>
        ))}
      </div>

      {/* 主要驱动因素（方向 + 强弱） */}
      <div className="mt-3.5">
        <div className="mb-1.5 text-[11px] font-medium opacity-60">主要影响因素</div>
        <div className="space-y-1.5">
          {inspector.factors.map((f, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between gap-2 rounded-xl bg-black/3 px-2.5 py-1.5 text-xs dark:bg-white/5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    f.impact === 'positive'
                      ? 'bg-emerald-500'
                      : f.impact === 'negative'
                        ? 'bg-rose-500'
                        : 'bg-slate-400'
                  }`}
                />
                <span className="truncate opacity-85">{f.label}</span>
              </div>
              <span className="shrink-0 text-[10px] font-medium opacity-60">{f.strength}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 道路专属：原位升级等级（不拆房）+ 一键开关公交专用道 */}
      {inspector.roadDetails && (
        <div className="mt-3.5 border-t border-current/10 pt-3">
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

      {/* 片区专属：实时功能占比条 + 主导产业 + 快捷打开调控 */}
      {inspector.districtDetails && (
        <div className="mt-3.5 border-t border-current/10 pt-3">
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

          <div className="mt-3 flex items-center gap-2">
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
          </div>
        </div>
      )}
    </div>
  );
}
