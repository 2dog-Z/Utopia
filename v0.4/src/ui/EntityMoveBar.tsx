import { useRef } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  RotateCcw,
  RotateCw,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';

function radToDeg360(rad: number): number {
  const raw = Math.round((rad * 180) / Math.PI) % 360;
  return raw < 0 ? raw + 360 : raw;
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * 复用成熟的 Apple Photos / Figma 风格单体精准移动与旋转微调条：
 * - 四向微调箭头（每次 0.5 格）
 * - 左右 90° 单击旋转按钮
 * - 可拖动旋转刻度尺（0°~360°，每 90° 柔和磁吸）
 * - 画布直接拖动与信息卡「移动 / 旋转」按钮共用此面板
 */
export function EntityMoveBar() {
  const snapshot = useGameStore((s) => s.snapshot);
  const movingEntity = useGameStore((s) => s.movingEntity);
  const stopMovingEntity = useGameStore((s) => s.stopMovingEntity);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const atmosphere = useGameStore((s) => s.atmosphere);

  const dialRef = useRef<HTMLDivElement | null>(null);
  const dialDragging = useRef(false);

  if (!movingEntity || !snapshot) return null;

  const isLandmark = movingEntity.kind === 'landmark';
  const lm = isLandmark ? snapshot.landmarks.find((l) => l.id === movingEntity.id) : null;
  const bld = !isLandmark ? snapshot.buildings.find((b) => b.id === movingEntity.id) : null;
  if (!lm && !bld) return null;

  const curX = lm ? lm.x : bld!.x;
  const curZ = lm ? lm.z : bld!.z;
  const curRot = lm ? (lm.rotation ?? 0) : bld!.rotation;
  const curDeg = radToDeg360(curRot);
  const label = lm ? lm.name : (bld!.name ?? '单体建筑');

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/90 text-slate-100 border-slate-700/80'
    : 'bg-white/92 text-slate-800 border-stone-200/95';
  const btnCls = isDark
    ? 'bg-white/8 hover:bg-white/15 text-slate-100'
    : 'bg-stone-900/[0.05] hover:bg-stone-900/10 text-slate-800';

  const commitTransform = (nextX: number, nextZ: number, nextRot: number) => {
    if (isLandmark) {
      dispatchCommand({
        type: 'MOVE_LANDMARK',
        landmarkId: movingEntity.id,
        x: nextX,
        z: nextZ,
        rotation: nextRot,
      });
    } else {
      dispatchCommand({
        type: 'MOVE_BUILDING',
        buildingId: movingEntity.id,
        x: nextX,
        z: nextZ,
        rotation: nextRot,
      });
    }
  };

  const nudge = (dx: number, dz: number) => {
    commitTransform(curX + dx, curZ + dz, curRot);
  };

  const rotateBy90 = (deltaDeg: number) => {
    // 对齐至最近的 90° 步进
    const snapped = Math.round(curDeg / 90) * 90;
    const nextDeg = (snapped + deltaDeg + 360) % 360;
    commitTransform(curX, curZ, degToRad(nextDeg));
  };

  const updateAngleFromClientX = (clientX: number) => {
    const el = dialRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    let deg = Math.round(t * 360);
    // 靠近 0 / 90 / 180 / 270 / 360 时自动微磁吸（±6°），兼顾 90° 规整与自由角度
    const nearest90 = Math.round(deg / 90) * 90;
    if (Math.abs(deg - nearest90) <= 6) deg = nearest90 % 360;
    commitTransform(curX, curZ, degToRad(deg));
  };

  const ticks = [0, 45, 90, 135, 180, 225, 270, 315, 360];

  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-30 flex justify-center px-4">
      <div
        className={`pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl border px-3.5 py-2 shadow-lg backdrop-blur-md ${glass}`}
      >
        {/* 标题提示 */}
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-sky-500" />
          <div className="leading-tight">
            <div className="text-xs font-semibold">{label}</div>
            <div className="text-[10px] opacity-55">可直接在地图拖动或精准微调</div>
          </div>
        </div>

        <div className="h-6 w-px bg-current opacity-12" />

        {/* 四方向微调箭头 */}
        <div className="flex items-center gap-1" title="四方向精细移动（每步 0.5 格）">
          <button
            type="button"
            onClick={() => nudge(-0.5, 0)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="向左微移"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => nudge(0, -0.5)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="向上（北）微移"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => nudge(0, 0.5)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="向下（南）微移"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => nudge(0.5, 0)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="向右微移"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="h-6 w-px bg-current opacity-12" />

        {/* 左右 90° 单击旋转 + 可拖动旋转刻度条（Apple Photos / Figma 刻度尺风格） */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => rotateBy90(90)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="逆时针旋转 90°"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <div
            ref={dialRef}
            onPointerDown={(e) => {
              dialDragging.current = true;
              (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
              updateAngleFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!dialDragging.current) return;
              updateAngleFromClientX(e.clientX);
            }}
            onPointerUp={(e) => {
              dialDragging.current = false;
              (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
            }}
            title="左右拖动旋转角度（每 90° 自动微磁吸）"
            className={`relative flex h-7 w-32 cursor-ew-resize select-none items-center rounded-lg px-1.5 ${
              isDark ? 'bg-white/8' : 'bg-stone-900/[0.05]'
            }`}
          >
            {/* 刻度线 */}
            <div className="pointer-events-none flex w-full items-center justify-between">
              {ticks.map((deg) => {
                const major = deg % 90 === 0;
                return (
                  <span
                    key={deg}
                    className={`w-[1.5px] rounded-full bg-current ${
                      major ? 'h-3 opacity-45' : 'h-1.5 opacity-20'
                    }`}
                  />
                );
              })}
            </div>
            {/* 当前角度滑块指针 */}
            <div
              className="pointer-events-none absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sky-500 shadow-sm"
              style={{ left: `${(curDeg / 360) * 100}%` }}
            />
          </div>

          <button
            type="button"
            onClick={() => rotateBy90(-90)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${btnCls}`}
            title="顺时针旋转 90°"
          >
            <RotateCw className="h-3.5 w-3.5" />
          </button>

          <span className="w-8 text-right text-[11px] font-medium tabular-nums opacity-70">
            {curDeg}°
          </span>
        </div>

        <button
          type="button"
          onClick={stopMovingEntity}
          className="flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-sky-500"
        >
          <Check className="h-3.5 w-3.5" />
          完成
        </button>
      </div>
    </div>
  );
}
