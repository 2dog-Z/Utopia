import { useState } from 'react';
import { ChevronDown, ChevronUp, MapPin, Newspaper, Users, Wallet } from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { SimulationEvent } from '../types/world';

const SEVERITY_DOT: Record<SimulationEvent['severity'], string> = {
  positive: 'bg-emerald-500',
  info: 'bg-sky-500',
  warning: 'bg-amber-500',
  alert: 'bg-rose-500',
};

export function NewsTicker() {
  const snapshot = useGameStore((s) => s.snapshot);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const flyTo = useGameStore((s) => s.flyTo);
  const inspectEntity = useGameStore((s) => s.inspectEntity);
  const [openHistory, setOpenHistory] = useState(false);

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const latest = snapshot.recentEvents[0];

  const handleEventClick = (evt: SimulationEvent) => {
    if (evt.focusTarget) {
      flyTo(evt.focusTarget.x, evt.focusTarget.z, evt.focusTarget.overlay);
      if (evt.focusTarget.inspectKind && evt.focusTarget.inspectId) {
        inspectEntity(evt.focusTarget.inspectKind, evt.focusTarget.inspectId);
      }
    }
    setOpenHistory(false);
  };

  const glass = isDark
    ? 'bg-slate-900/75 text-slate-100 border-slate-700/70'
    : 'bg-white/82 text-slate-800 border-stone-200/90';

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-20 flex items-start justify-between px-4 sm:px-6">
      {/* 左上角极简城市状态胶囊 */}
      <div
        className={`pointer-events-auto flex shrink-0 items-center gap-3 whitespace-nowrap rounded-full border px-4 py-2 shadow-sm backdrop-blur-md transition-colors ${glass}`}
      >
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-teal-500" />
          <span className="text-sm font-semibold tracking-tight">{snapshot.stats.cityName}</span>
        </div>
        <span className="text-xs opacity-50">|</span>
        <span className="text-xs opacity-75">{snapshot.simDateLabel}</span>
        <span className="hidden text-xs opacity-50 md:inline">|</span>
        <div className="hidden items-center gap-1 text-xs md:flex">
          <Users className="h-3.5 w-3.5 opacity-60" />
          <span className="font-medium tabular-nums">{snapshot.stats.population.toLocaleString()}</span>
        </div>
        <div className="hidden items-center gap-1 text-xs lg:flex">
          <Wallet className="h-3.5 w-3.5 opacity-60" />
          <span className="font-medium tabular-nums">¥{snapshot.stats.treasury}M</span>
          <span className="text-[11px] text-emerald-500">+{snapshot.stats.monthlyNet}</span>
        </div>
      </div>

      {/* 顶部居中《瘟疫公司》式极简实时新闻条 */}
      {latest && (
        <div className="pointer-events-auto relative mx-3 flex flex-col items-center">
          <div
            className={`flex max-w-xl items-center gap-2.5 rounded-full border px-3.5 py-2 shadow-sm backdrop-blur-md transition-all ${glass}`}
          >
            <button
              type="button"
              onClick={() => handleEventClick(latest)}
              className="group flex min-w-0 items-center gap-2 text-left"
              title="点击平滑定位至现场"
            >
              <span className={`h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[latest.severity]}`} />
              <span className="shrink-0 rounded-md bg-black/5 px-1.5 py-0.5 text-[11px] font-medium dark:bg-white/10">
                {latest.tag}
              </span>
              <span className="truncate text-xs leading-tight opacity-90 group-hover:underline">
                {latest.message}
              </span>
              {latest.focusTarget && (
                <MapPin className="h-3.5 w-3.5 shrink-0 opacity-45 transition-opacity group-hover:opacity-100" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setOpenHistory((v) => !v)}
              className="ml-1 flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] opacity-60 transition hover:bg-black/5 hover:opacity-100"
              title="展开《城市日报》"
            >
              <Newspaper className="h-3.5 w-3.5" />
              {openHistory ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>

          {openHistory && (
            <div
              className={`mt-2 w-[420px] max-w-[90vw] rounded-2xl border p-3 shadow-lg backdrop-blur-md ${glass}`}
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-semibold">城市日报 · 近期演化脉搏</span>
                <span className="text-[11px] opacity-55">点击任意条目定位现场</span>
              </div>
              <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                {snapshot.recentEvents.map((evt) => (
                  <button
                    key={evt.id}
                    type="button"
                    onClick={() => handleEventClick(evt)}
                    className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-black/5"
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[evt.severity]}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold">{evt.tag}</span>
                        <span className="text-[10px] opacity-50">{evt.monthLabel}</span>
                      </div>
                      <p className="mt-0.5 text-xs leading-snug opacity-85">{evt.message}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 右上角占位保持视觉平衡 */}
      <div className="hidden w-40 lg:block" />
    </div>
  );
}
