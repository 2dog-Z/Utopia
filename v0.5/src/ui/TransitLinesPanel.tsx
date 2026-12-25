import { useState } from 'react';
import { Bus, Minus, Plus, Repeat, TrainFront, Trash2 } from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';

/**
 * 侧边「交通线路微面板」（v0.3）：
 * - 一行展示每条地铁/公交线的色标 + 载客率条 + 客流/配车 + 运营状态
 * - 默认按客流自动配车，亦支持可选 +/- 温和微调、新建线路、切换当前延伸线路与删除线路
 */
export function TransitLinesPanel() {
  const snapshot = useGameStore((s) => s.snapshot);
  const activeTool = useGameStore((s) => s.activeTool);
  const setActiveTool = useGameStore((s) => s.setActiveTool);
  const activeTransitLineId = useGameStore((s) => s.activeTransitLineId);
  const setActiveTransitLineId = useGameStore((s) => s.setActiveTransitLineId);
  const transitPanelOpen = useGameStore((s) => s.transitPanelOpen);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const [expandedLineId, setExpandedLineId] = useState<string | null>(null);

  const lines = snapshot?.transitLines ?? [];
  const showPanel = transitPanelOpen || activeTool === 'metro' || activeTool === 'bus';
  if (!showPanel) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/84 text-slate-100 border-slate-700/75'
    : 'bg-white/88 text-slate-800 border-stone-200/95';

  const transitSharePct = Math.round((snapshot?.stats.transitShare ?? 0) * 100);

  return (
    <div
      className={`fixed left-5 top-20 z-20 w-72 rounded-2xl border p-3.5 shadow-lg backdrop-blur-md transition-all ${glass}`}
    >
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold tracking-tight">交通线路微面板</h3>
          <p className="mt-0.5 text-[10px] opacity-60">
            公交/轨交分担率 <span className="font-semibold tabular-nums">{transitSharePct}%</span> · 默认自动配车
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setActiveTool('metro');
              dispatchCommand({ type: 'CREATE_TRANSIT_LINE', mode: 'metro' });
            }}
            className="flex items-center gap-1 rounded-full bg-sky-600/15 px-2 py-1 text-[10px] font-medium text-sky-600 transition hover:bg-sky-600/25 dark:text-sky-300"
            title="新建地铁线路"
          >
            <Plus className="h-3 w-3" />
            地铁
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTool('bus');
              dispatchCommand({ type: 'CREATE_TRANSIT_LINE', mode: 'bus' });
            }}
            className="flex items-center gap-1 rounded-full bg-teal-600/15 px-2 py-1 text-[10px] font-medium text-teal-700 transition hover:bg-teal-600/25 dark:text-teal-300"
            title="新建地面公交线路"
          >
            <Plus className="h-3 w-3" />
            公交
          </button>
        </div>
      </div>

      {lines.length === 0 ? (
        <div className="mt-3 rounded-xl bg-black/4 px-3 py-2.5 text-[11px] leading-relaxed opacity-70 dark:bg-white/5">
          直接点击地图即可为当前{activeTool === 'bus' ? '公交' : '地铁'}线放置站点；点击已有站点自动换乘，点回首站自动闭合环线。
        </div>
      ) : (
        <div className="mt-2.5 max-h-64 space-y-2 overflow-y-auto pr-0.5">
          {lines.map((line) => {
            const selected = activeTransitLineId === line.id;
            const loadPct = Math.min(100, Math.round(line.ridershipLoad * 100));
            const statusText =
              line.status === 'crowded' ? '高载' : line.status === 'busy' ? '繁忙' : '顺畅';
            const statusColor =
              line.status === 'crowded'
                ? 'text-rose-500'
                : line.status === 'busy'
                  ? 'text-amber-500'
                  : 'text-emerald-600 dark:text-emerald-400';

            return (
              <div
                key={line.id}
                onClick={() => {
                  setActiveTransitLineId(line.id);
                  setActiveTool(line.mode === 'bus' ? 'bus' : 'metro');
                }}
                className={`cursor-pointer rounded-xl border p-2.5 transition ${
                  selected
                    ? 'border-sky-500/70 bg-sky-500/10'
                    : 'border-transparent bg-black/4 hover:bg-black/7 dark:bg-white/5 dark:hover:bg-white/10'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: line.color }}
                    />
                    {line.mode === 'metro' ? (
                      <TrainFront className="h-3 w-3 shrink-0 opacity-70" />
                    ) : (
                      <Bus className="h-3 w-3 shrink-0 opacity-70" />
                    )}
                    <span
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedLineId((cur) => (cur === line.id ? null : line.id));
                        setActiveTransitLineId(line.id);
                        setActiveTool(line.mode === 'bus' ? 'bus' : 'metro');
                      }}
                      title={line.name}
                      className={`text-xs font-medium ${
                        expandedLineId === line.id ? 'whitespace-normal break-words' : 'truncate'
                      }`}
                    >
                      {line.name}
                    </span>
                    {line.isLoop && (
                      <span title="环线运营" className="text-sky-500">
                        <Repeat className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className={`text-[10px] font-medium ${statusColor}`}>{statusText}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatchCommand({ type: 'DELETE_TRANSIT_LINE', lineId: line.id });
                      }}
                      className="rounded p-0.5 opacity-45 hover:bg-rose-500/15 hover:text-rose-500 hover:opacity-100"
                      title="删除线路"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* 载客率条 */}
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.max(4, loadPct)}%`,
                      backgroundColor:
                        line.status === 'crowded'
                          ? '#E05A47'
                          : line.status === 'busy'
                            ? '#F4A261'
                            : line.color,
                    }}
                  />
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[10px] opacity-70">
                  <span className="tabular-nums">
                    {line.stations.length} 站 · 客流 {line.ridership} · 候车 {line.waitTimeMin}m
                  </span>
                  <div
                    className="flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        dispatchCommand({ type: 'ADJUST_TRANSIT_VEHICLES', lineId: line.id, delta: -1 })
                      }
                      className="rounded bg-black/8 p-0.5 hover:bg-black/15 dark:bg-white/10"
                      title="减少 1 辆配车"
                    >
                      <Minus className="h-2.5 w-2.5" />
                    </button>
                    <span className="w-8 text-center font-medium tabular-nums">
                      {line.trainCount} 车
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        dispatchCommand({ type: 'ADJUST_TRANSIT_VEHICLES', lineId: line.id, delta: 1 })
                      }
                      className="rounded bg-black/8 p-0.5 hover:bg-black/15 dark:bg-white/10"
                      title="增加 1 辆配车（受线路物理上限约束）"
                    >
                      <Plus className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
