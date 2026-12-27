import { useState } from 'react';
import {
  Building2,
  Bus,
  CloudSun,
  Compass,
  Eye,
  EyeOff,
  Factory,
  HelpCircle,
  Home,
  Layers,
  Minus,
  Moon,
  MoonStar,
  Plus,
  Sparkles,
  Store,
  Sun,
  Sunrise,
  Sunset,
  TrainFront,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS, OVERLAY_META, PALETTE } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { AtmospherePreset, OverlayMode, SupplyDemandRow } from '../types/world';

const MINI_ICON: Record<SupplyDemandRow['key'], typeof Home> = {
  housing: Home,
  commercial: Store,
  office: Building2,
  industrial: Factory,
};

const MINI_BAR_COLOR: Record<SupplyDemandRow['key'], string> = {
  housing: PALETTE.zoneUiColors.residential,
  commercial: PALETTE.zoneUiColors.commercial,
  office: PALETTE.zoneUiColors.office,
  industrial: PALETTE.zoneUiColors.industrial,
};

interface ViewportControlsProps {
  azimuthDeg: number;
  onResetNorth: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

const ATMOSPHERE_ICONS: Record<AtmospherePreset, typeof Sun> = {
  morning: Sunrise,
  noon: Sun,
  dusk: CloudSun,
  sunset: Sunset,
  blueHour: MoonStar,
  night: Moon,
};

const OVERLAY_KEYS: OverlayMode[] = ['none', 'traffic', 'price', 'industry', 'education', 'noise'];

/**
 * 右侧竖排紧凑高德风格视图控栏：
 * - 零横向占用，彻底杜绝与底部居中工具栏重叠
 * - 热力图层与氛围光采用向左弹出的清爽折叠浮层
 * - 内置独立「地下地铁透视视图」一键开关
 */
export function ViewportControls({
  azimuthDeg,
  onResetNorth,
  onZoomIn,
  onZoomOut,
}: ViewportControlsProps) {
  const viewMode = useGameStore((s) => s.viewMode);
  const toggleViewMode = useGameStore((s) => s.toggleViewMode);
  const undergroundMode = useGameStore((s) => s.undergroundMode);
  const toggleUndergroundMode = useGameStore((s) => s.toggleUndergroundMode);
  const busViewMode = useGameStore((s) => s.busViewMode);
  const toggleBusViewMode = useGameStore((s) => s.toggleBusViewMode);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const autoDayNight = useGameStore((s) => s.autoDayNight);
  const setAtmosphere = useGameStore((s) => s.setAtmosphere);
  const toggleAutoDayNight = useGameStore((s) => s.toggleAutoDayNight);
  const overlay = useGameStore((s) => s.overlay);
  const setOverlay = useGameStore((s) => s.setOverlay);
  const quality = useGameStore((s) => s.quality);
  const setQuality = useGameStore((s) => s.setQuality);
  const pureView = useGameStore((s) => s.pureView);
  const togglePureView = useGameStore((s) => s.togglePureView);
  const snapshot = useGameStore((s) => s.snapshot);
  const toggleCityCharts = useGameStore((s) => s.toggleCityCharts);
  const helpOpen = useGameStore((s) => s.helpOpen);
  const setHelpOpen = useGameStore((s) => s.setHelpOpen);

  const [openMenu, setOpenMenu] = useState<'none' | 'overlay' | 'atmosphere'>('none');
  const [hoverRowKey, setHoverRowKey] = useState<SupplyDemandRow['key'] | null>(null);

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/84 text-slate-100 border-slate-700/75'
    : 'bg-white/88 text-slate-800 border-stone-200/95';

  if (pureView) {
    return (
      <button
        type="button"
        onClick={togglePureView}
        className={`fixed bottom-5 right-5 z-30 flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium shadow-md backdrop-blur-md transition hover:scale-105 ${glass}`}
        title="退出纯欣赏模式"
      >
        <Eye className="h-3.5 w-3.5" />
        恢复界面
      </button>
    );
  }

  const ActiveAtmIcon = ATMOSPHERE_ICONS[atmosphere];
  const activeOverlayMeta = OVERLAY_META[overlay];

  return (
    <>
      {/* 地下地铁透视模式柔和状态胶囊（位于顶部新闻条下方） */}
      {undergroundMode && (
        <div className="pointer-events-none fixed inset-x-0 top-16 z-20 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-sky-500/40 bg-sky-600/90 px-3.5 py-1 text-xs font-medium text-white shadow-md backdrop-blur-md">
            <TrainFront className="h-3.5 w-3.5" />
            <span>地下轨交透视视图 · 地上建筑与地表已半透明化</span>
            <button
              type="button"
              onClick={toggleUndergroundMode}
              className="ml-1 rounded-full bg-white/20 px-2 py-0.5 text-[11px] hover:bg-white/30"
            >
              返回地上
            </button>
          </div>
        </div>
      )}

      {/* 公交线路透视模式柔和状态胶囊（仿照地铁透视视图，其余建筑/道路半透明化） */}
      {busViewMode && !undergroundMode && (
        <div className="pointer-events-none fixed inset-x-0 top-16 z-20 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-teal-500/40 bg-teal-600/90 px-3.5 py-1 text-xs font-medium text-white shadow-md backdrop-blur-md">
            <Bus className="h-3.5 w-3.5" />
            <span>公交线路透视视图 · 建筑与道路已半透明化，仅高亮公交线路</span>
            <button
              type="button"
              onClick={toggleBusViewMode}
              className="ml-1 rounded-full bg-white/20 px-2 py-0.5 text-[11px] hover:bg-white/30"
            >
              返回常规
            </button>
          </div>
        </div>
      )}

      {/* 左下角：热力图例（如有）+ 极简常驻「城市供需晴雨表」（不占空间，点击展开完整趋势看板） */}
      <div className="fixed bottom-5 left-5 z-20 flex flex-col items-start gap-2">
        {overlay !== 'none' && (
          <div className={`w-48 rounded-2xl border px-3 py-2.5 shadow-sm backdrop-blur-md ${glass}`}>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium">
              <span>{activeOverlayMeta.label}图层</span>
              <button
                type="button"
                onClick={() => setOverlay('none')}
                className="text-[10px] opacity-55 hover:opacity-100"
              >
                关闭
              </button>
            </div>
            <div
              className="h-2 w-full rounded-full"
              style={{ background: activeOverlayMeta.gradient }}
            />
            <div className="mt-1 flex justify-between text-[10px] opacity-65">
              <span>{activeOverlayMeta.lowLabel}</span>
              <span>{activeOverlayMeta.highLabel}</span>
            </div>
          </div>
        )}

        {snapshot && snapshot.citySupplyDemand.length > 0 && (() => {
          const hoveredRow = hoverRowKey
            ? snapshot.citySupplyDemand.find((r) => r.key === hoverRowKey)
            : null;
          return (
            <div className="relative">
              {/* 悬停单列时在正上方浮现极简说明气泡 */}
              {hoveredRow && (
                <div
                  className={`pointer-events-none absolute bottom-full left-0 mb-2 flex items-center gap-2 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-md ${glass}`}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: MINI_BAR_COLOR[hoveredRow.key] }}
                  />
                  <span className="font-semibold">{hoveredRow.label}</span>
                  <span className="opacity-55">·</span>
                  <span className="font-medium opacity-85">{hoveredRow.statusLabel}</span>
                  <span className="text-[10px] tabular-nums opacity-55">
                    ({hoveredRow.supply.toLocaleString()} / 需 {hoveredRow.demand.toLocaleString()})
                  </span>
                </div>
              )}

              <button
                type="button"
                onClick={toggleCityCharts}
                onMouseLeave={() => setHoverRowKey(null)}
                className={`group flex items-end gap-3.5 rounded-2xl border px-3.5 py-2.5 shadow-sm backdrop-blur-md transition hover:shadow-md ${glass}`}
              >
                {snapshot.citySupplyDemand.map((row) => {
                  const denom = Math.max(1, row.supply, row.demand);
                  const net = (row.demand - row.supply) / denom;
                  const isDemand = net >= 0;
                  const magPct = Math.min(100, Math.round(Math.abs(net) * 100));
                  const color = MINI_BAR_COLOR[row.key];
                  const Icon = MINI_ICON[row.key];
                  const isHovered = hoverRowKey === row.key;

                  return (
                    <div
                      key={row.key}
                      onMouseEnter={() => setHoverRowKey(row.key)}
                      className="flex flex-col items-center gap-1.5"
                    >
                      <div
                        className={`relative flex h-8 w-2 flex-col items-center justify-center rounded-full ${
                          isDark ? 'bg-white/12' : 'bg-stone-900/8'
                        }`}
                      >
                        <div className="relative flex h-1/2 w-full items-end overflow-hidden rounded-t-full">
                          {isDemand && magPct >= 6 && (
                            <div
                              className="w-full rounded-t-full transition-all duration-300"
                              style={{ height: `${magPct}%`, backgroundColor: color }}
                            />
                          )}
                        </div>
                        <div
                          className={`h-[1.5px] w-3 shrink-0 rounded-full ${
                            isDark ? 'bg-slate-400/50' : 'bg-stone-400/65'
                          }`}
                        />
                        <div className="relative flex h-1/2 w-full items-start overflow-hidden rounded-b-full">
                          {!isDemand && magPct >= 6 && (
                            <div
                              className="w-full rounded-b-full opacity-55 transition-all duration-300"
                              style={{ height: `${magPct}%`, backgroundColor: color }}
                            />
                          )}
                        </div>
                      </div>
                      <Icon
                        className="h-3.5 w-3.5 transition-all"
                        style={{
                          color: isHovered ? color : undefined,
                          opacity: isHovered ? 1 : 0.55,
                        }}
                      />
                    </div>
                  );
                })}
              </button>
            </div>
          );
        })()}
      </div>

      {/* 右侧竖排紧凑高德风视口控栏 */}
      <div className="fixed bottom-5 right-4 z-20 flex flex-col items-end gap-2">
        {/* 向左弹出的二级浮层（热力图 / 氛围光） */}
        <div className="relative flex items-center gap-2">
          {openMenu === 'overlay' && (
            <div
              className={`mr-1 flex flex-col gap-1 rounded-2xl border p-1.5 shadow-lg backdrop-blur-md ${glass}`}
            >
              {OVERLAY_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setOverlay(key);
                    setOpenMenu('none');
                  }}
                  className={`whitespace-nowrap rounded-xl px-3 py-1.5 text-left text-xs font-medium transition ${
                    overlay === key
                      ? 'bg-slate-900 text-white dark:bg-sky-600'
                      : 'opacity-80 hover:bg-black/5 hover:opacity-100'
                  }`}
                >
                  {OVERLAY_META[key].label}
                </button>
              ))}
            </div>
          )}

          {openMenu === 'atmosphere' && (
            <div
              className={`mr-1 flex flex-col gap-1 rounded-2xl border p-1.5 shadow-lg backdrop-blur-md ${glass}`}
            >
              <button
                type="button"
                onClick={toggleAutoDayNight}
                className={`mb-0.5 flex items-center justify-between gap-2.5 whitespace-nowrap rounded-xl border-b border-current/10 px-3 py-1.5 text-xs font-medium transition ${
                  autoDayNight
                    ? isDark
                      ? 'bg-teal-500/20 text-teal-300'
                      : 'bg-teal-500/15 text-teal-700'
                    : 'opacity-75 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                <span>自然昼夜流逝</span>
                <span
                  className={`h-2 w-2 rounded-full ${
                    autoDayNight ? 'bg-teal-500' : 'bg-slate-400/50'
                  }`}
                />
              </button>
              {(Object.keys(ATMOSPHERE_CONFIGS) as AtmospherePreset[]).map((key) => {
                const Icon = ATMOSPHERE_ICONS[key];
                const active = atmosphere === key && !autoDayNight;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setAtmosphere(key);
                      setOpenMenu('none');
                    }}
                    className={`flex items-center gap-2 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? isDark
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-amber-500/20 text-amber-700'
                        : 'opacity-80 hover:bg-black/5 hover:opacity-100'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{ATMOSPHERE_CONFIGS[key].label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* 竖排按钮组 */}
          <div className="flex flex-col items-center gap-2">
            {/* 帮助 + 纯欣赏 + 画质 + 氛围光 + 热力图 */}
            <div className={`flex flex-col items-center gap-1 rounded-2xl border p-1 shadow-sm backdrop-blur-md ${glass}`}>
              <button
                type="button"
                onClick={() => setHelpOpen(!helpOpen)}
                title="玩法帮助与引导重播"
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  helpOpen
                    ? 'bg-sky-500/18 text-sky-600 dark:text-sky-300'
                    : 'opacity-70 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                <HelpCircle className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'overlay' ? 'none' : 'overlay'))}
                title="专题热力图层"
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  overlay !== 'none' || openMenu === 'overlay'
                    ? 'bg-sky-500/18 text-sky-600 dark:text-sky-300'
                    : 'opacity-70 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                <Layers className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'atmosphere' ? 'none' : 'atmosphere'))}
                title={`氛围光照：${ATMOSPHERE_CONFIGS[atmosphere].label}`}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  openMenu === 'atmosphere'
                    ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                    : 'opacity-75 hover:bg-black/5 hover:opacity-100'
                }`}
              >
                <ActiveAtmIcon className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setQuality(quality === 'high' ? 'eco' : 'high')}
                title={`画质：${quality === 'high' ? '柔光高画质' : '节能流畅'}（点击切换）`}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                  quality === 'high' ? 'opacity-80 hover:bg-black/5' : 'text-emerald-600 opacity-90'
                }`}
              >
                <Sparkles className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={togglePureView}
                title="一键隐藏 UI 纯欣赏模式"
                className="flex h-9 w-9 items-center justify-center rounded-xl opacity-70 transition hover:bg-black/5 hover:opacity-100"
              >
                <EyeOff className="h-4 w-4" />
              </button>
            </div>

            {/* 地图缩放 + / - 按钮 */}
            <div className={`flex flex-col items-center gap-0.5 rounded-2xl border p-1 shadow-sm backdrop-blur-md ${glass}`}>
              <button
                type="button"
                onClick={onZoomIn}
                title="放大视图"
                className="flex h-8 w-8 items-center justify-center rounded-xl opacity-75 transition hover:bg-black/5 hover:opacity-100"
              >
                <Plus className="h-4 w-4" />
              </button>
              <div className="h-px w-4 bg-current opacity-15" />
              <button
                type="button"
                onClick={onZoomOut}
                title="缩小视图"
                className="flex h-8 w-8 items-center justify-center rounded-xl opacity-75 transition hover:bg-black/5 hover:opacity-100"
              >
                <Minus className="h-4 w-4" />
              </button>
            </div>

            {/* 独立地下地铁视图按钮 */}
            <button
              type="button"
              onClick={toggleUndergroundMode}
              title="切换地下地铁透视视图"
              className={`flex h-10 w-10 items-center justify-center rounded-full border shadow-sm backdrop-blur-md transition hover:scale-105 ${
                undergroundMode
                  ? 'border-sky-500 bg-sky-600 text-white'
                  : glass
              }`}
            >
              <TrainFront className="h-4 w-4" />
            </button>

            {/* 指南针复位 */}
            <button
              type="button"
              onClick={onResetNorth}
              title="指南针正北复位"
              className={`flex h-10 w-10 items-center justify-center rounded-full border shadow-sm backdrop-blur-md transition hover:scale-105 ${glass}`}
            >
              <Compass
                className="h-4 w-4 transition-transform"
                style={{ transform: `rotate(${-azimuthDeg}deg)` }}
              />
            </button>

            {/* 高德式 2D / 3D 白模切换 */}
            <button
              type="button"
              onClick={toggleViewMode}
              title="切换 2D 平面 / 2.5D 微色白模视图"
              className={`flex h-11 w-11 items-center justify-center rounded-full border text-xs font-bold tracking-wide shadow-md backdrop-blur-md transition hover:scale-105 ${
                viewMode === '3d' ? 'border-sky-500 bg-sky-600 text-white' : glass
              }`}
            >
              {viewMode === '2d' ? '2D' : '3D'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
