import { useState } from 'react';
import {
  Activity,
  Building2,
  Eraser,
  FastForward,
  FlaskConical,
  GitMerge,
  Layers,
  MousePointer2,
  Pause,
  Play,
  Route,
  TrainFront,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { SimSpeed, ToolMode } from '../types/world';

const TOOLS: Array<{ id: ToolMode; label: string; icon: typeof MousePointer2 }> = [
  { id: 'select', label: '观察', icon: MousePointer2 },
  { id: 'road', label: '修路', icon: Route },
  { id: 'district', label: '划片区', icon: Layers },
  { id: 'metro', label: '地铁', icon: TrainFront },
  { id: 'demolish', label: '拆改', icon: Eraser },
];

const SPEEDS: Array<{ value: SimSpeed; label: string }> = [
  { value: 0, label: '暂停' },
  { value: 1, label: '1x' },
  { value: 2, label: '2x' },
  { value: 4, label: '4x' },
];

const TOOL_HINTS: Partial<Record<ToolMode, string>> = {
  road: '修路模式：v0.2 接入一笔智能修路与自动架桥，当前可点击地图道路查看诊断',
  demolish: '拆改模式：v0.2 接入柔性拆除与蓝图撤销',
};

export function BottomToolbar() {
  const activeTool = useGameStore((s) => s.activeTool);
  const setActiveTool = useGameStore((s) => s.setActiveTool);
  const speed = useGameStore((s) => s.speed);
  const setSpeed = useGameStore((s) => s.setSpeed);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const triggerDemoOverlap = useGameStore((s) => s.triggerDemoOverlap);
  const [openDemo, setOpenDemo] = useState(false);

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/84 text-slate-100 border-slate-700/75'
    : 'bg-white/88 text-slate-800 border-stone-200/95';

  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-20 -translate-x-1/2">
      <div className="pointer-events-auto relative flex flex-col items-center">
        {/* 当前模式轻提示（仅对 v0.2 待接入交互的工具显示 1 行温和提示） */}
        {!openDemo && TOOL_HINTS[activeTool] && (
          <div
            className={`mb-2 whitespace-nowrap rounded-full border px-3.5 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            {TOOL_HINTS[activeTool]}
          </div>
        )}

        {/* 折叠式 v0.1 动态样板演示浮窗（绝不与右侧控件撞车） */}
        {openDemo && (
          <div
            className={`mb-2 flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1.5 text-xs shadow-lg backdrop-blur-md ${glass}`}
          >
            <button
              type="button"
              onClick={() => {
                dispatchCommand({ type: 'TRIGGER_MOCK_SCENARIO', scenario: 'rush_hour' });
                setOpenDemo(false);
              }}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 transition hover:bg-amber-500/15 hover:text-amber-600"
            >
              <Activity className="h-3.5 w-3.5" />
              高峰拥堵脉冲
            </button>
            <button
              type="button"
              onClick={() => {
                dispatchCommand({ type: 'TRIGGER_MOCK_SCENARIO', scenario: 'grow_buildings' });
                setOpenDemo(false);
              }}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 transition hover:bg-emerald-500/15 hover:text-emerald-600"
            >
              <Building2 className="h-3.5 w-3.5" />
              新建筑生长
            </button>
            <button
              type="button"
              onClick={() => {
                triggerDemoOverlap();
                setOpenDemo(false);
              }}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 transition hover:bg-sky-500/15 hover:text-sky-600"
            >
              <GitMerge className="h-3.5 w-3.5" />
              片区重合询问
            </button>
          </div>
        )}

        {/* 底部单条极简悬浮工具胶囊（严格单行不折行） */}
        <div
          className={`flex items-center gap-1 whitespace-nowrap rounded-full border p-1.5 shadow-md backdrop-blur-md ${glass}`}
        >
          {TOOLS.map((t) => {
            const Icon = t.icon;
            const active = activeTool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTool(t.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? isDark
                      ? 'bg-sky-500 text-white shadow-sm'
                      : 'bg-slate-900 text-white shadow-sm'
                    : 'opacity-75 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{t.label}</span>
              </button>
            );
          })}

          <div className="mx-1 h-4 w-px shrink-0 bg-current opacity-15" />

          {/* 时间流速控制 */}
          <div className="flex shrink-0 items-center gap-0.5">
            {SPEEDS.map((sp) => {
              const active = speed === sp.value;
              return (
                <button
                  key={sp.value}
                  type="button"
                  onClick={() => setSpeed(sp.value)}
                  className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-2 py-1.5 text-[11px] font-medium transition ${
                    active ? 'bg-teal-600 text-white' : 'opacity-65 hover:bg-black/5 hover:opacity-100'
                  }`}
                  title={sp.label}
                >
                  {sp.value === 0 ? (
                    <Pause className="h-3 w-3" />
                  ) : sp.value === 1 ? (
                    <Play className="h-3 w-3" />
                  ) : (
                    <FastForward className="h-3 w-3" />
                  )}
                  {sp.value !== 0 && <span>{sp.label}</span>}
                </button>
              );
            })}
          </div>

          <div className="mx-1 h-4 w-px shrink-0 bg-current opacity-15" />

          {/* v0.1 演示剧本触发按钮 */}
          <button
            type="button"
            onClick={() => setOpenDemo((v) => !v)}
            title="v0.1 动态样板演示"
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium transition ${
              openDemo
                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                : 'opacity-70 hover:bg-black/5 hover:opacity-100'
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span>演示</span>
          </button>
        </div>
      </div>
    </div>
  );
}
