import {
  Bus,
  Eraser,
  FastForward,
  Landmark,
  Layers,
  MousePointer2,
  Pause,
  Play,
  Route,
  TrainFront,
  TrainTrack,
  Undo2,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { LandmarkKind, RailSubMode, RoadTier, SimSpeed, ToolMode } from '../types/world';

const TOOLS: Array<{ id: ToolMode; label: string; icon: typeof MousePointer2 }> = [
  { id: 'select', label: '观察', icon: MousePointer2 },
  { id: 'road', label: '修路', icon: Route },
  { id: 'district', label: '划片区', icon: Layers },
  { id: 'landmark', label: '公建', icon: Landmark },
  { id: 'rail', label: '铁路', icon: TrainTrack },
  { id: 'metro', label: '地铁', icon: TrainFront },
  { id: 'bus', label: '公交', icon: Bus },
  { id: 'demolish', label: '拆改', icon: Eraser },
];

const SPEEDS: Array<{ value: SimSpeed; label: string }> = [
  { value: 0, label: '暂停' },
  { value: 1, label: '1x' },
  { value: 2, label: '2x' },
  { value: 4, label: '4x' },
];

const ROAD_TIERS: Array<{ id: RoadTier; label: string }> = [
  { id: 'local', label: '社区支路' },
  { id: 'arterial', label: '城市主干道' },
  { id: 'expressway', label: '快速高架' },
];

export function BottomToolbar() {
  const snapshot = useGameStore((s) => s.snapshot);
  const activeTool = useGameStore((s) => s.activeTool);
  const setActiveTool = useGameStore((s) => s.setActiveTool);
  const roadTier = useGameStore((s) => s.roadTier);
  const setRoadTier = useGameStore((s) => s.setRoadTier);
  const railSubMode = useGameStore((s) => s.railSubMode);
  const setRailSubMode = useGameStore((s) => s.setRailSubMode);
  const landmarkKind = useGameStore((s) => s.landmarkKind);
  const setLandmarkKind = useGameStore((s) => s.setLandmarkKind);
  const speed = useGameStore((s) => s.speed);
  const setSpeed = useGameStore((s) => s.setSpeed);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/84 text-slate-100 border-slate-700/75'
    : 'bg-white/88 text-slate-800 border-stone-200/95';

  const canUndo = Boolean(snapshot?.stats.canUndo);

  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-20 -translate-x-1/2">
      <div className="pointer-events-auto relative flex flex-col items-center">
        {/* 上下文二级极简提示/子选项 */}
        {activeTool === 'road' && (
          <div
            className={`mb-2 flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            <span className="px-1.5 opacity-60">修路（点击或长按拖出①起点→②拐点，③同位直线/异位曲线 · Esc取消）：</span>
            {ROAD_TIERS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setRoadTier(t.id)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                  roadTier === t.id
                    ? 'bg-sky-600 text-white'
                    : 'opacity-70 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {activeTool === 'district' && (
          <div
            className={`mb-2 whitespace-nowrap rounded-full border px-3.5 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            左键拖拽框选地面划定片区 · 重合时自动询问合并或贴边新建
          </div>
        )}

        {activeTool === 'rail' && (
          <div
            className={`mb-2 flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            <span className="px-1.5 opacity-60">
              {railSubMode === 'track'
                ? '铺设铁路（同修路三步直/曲线，连至地图边界自动接通外部国铁）：'
                : railSubMode === 'passenger'
                  ? '客运站（点击铁轨沿线放置，导入城际客流与市域快铁）：'
                  : '货运站（点击工业区附近铁轨放置，分流对外重卡车流）：'}
            </span>
            {(
              [
                { id: 'track', label: '铺设铁轨' },
                { id: 'passenger', label: '客运站' },
                { id: 'freight', label: '货运站' },
              ] as Array<{ id: RailSubMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setRailSubMode(m.id)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                  railSubMode === m.id
                    ? 'bg-slate-700 text-white'
                    : 'opacity-70 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        {activeTool === 'landmark' && (
          <div
            className={`mb-2 flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            <span className="px-1.5 opacity-60">特色公建（点击平地落位 · 独立辐射周边片区）：</span>
            {(
              [
                { id: 'university', label: '特色大学（14格科创辐射）' },
                { id: 'park', label: '大型公园（12格生态宜居）' },
              ] as Array<{ id: LandmarkKind; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setLandmarkKind(item.id)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                  landmarkKind === item.id
                    ? 'bg-sky-600 text-white'
                    : 'opacity-70 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {activeTool === 'demolish' && (
          <div
            className={`mb-2 whitespace-nowrap rounded-full border px-3.5 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            点击站点单独拆除（自动拆线或最近重连）· 点击道路/建筑拆除 · 点击片区进入边界调整
          </div>
        )}

        {activeTool === 'metro' && (
          <div
            className={`mb-2 whitespace-nowrap rounded-full border px-3.5 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            地铁（点击或长按拖出①起点→②终点，吸附已有端点自动延伸/闭合环线 · 右键/Esc取消）
          </div>
        )}

        {activeTool === 'bus' && (
          <div
            className={`mb-2 whitespace-nowrap rounded-full border px-3.5 py-1 text-[11px] shadow-sm backdrop-blur-md ${glass}`}
          >
            公交（在道路上点击或长按拖出①起点→②终点 · Dijkstra自动寻路 · 右键/Esc取消）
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

          {/* 暂停态严格撤销按钮 */}
          <button
            type="button"
            disabled={!canUndo}
            onClick={() => dispatchCommand({ type: 'UNDO' })}
            title={canUndo ? '撤销暂停态上一步编辑 (Ctrl+Z)' : '仅暂停态编辑可撤销'}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-medium opacity-75 transition hover:bg-black/5 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-25"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>撤销</span>
          </button>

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
        </div>
      </div>
    </div>
  );
}
