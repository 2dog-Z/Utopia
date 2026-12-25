import { useEffect, useRef, useState } from 'react';
import { SceneRenderer } from './engine/SceneRenderer';
import { useGameStore } from './store/useGameStore';
import { BottomToolbar } from './ui/BottomToolbar';
import { DistrictPopover } from './ui/DistrictPopover';
import { InspectorCard } from './ui/InspectorCard';
import { NewsTicker } from './ui/NewsTicker';
import { ViewportControls } from './ui/ViewportControls';

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<SceneRenderer | null>(null);
  const [azimuthDeg, setAzimuthDeg] = useState(0);

  const initDriver = useGameStore((s) => s.initDriver);
  const snapshot = useGameStore((s) => s.snapshot);
  const viewMode = useGameStore((s) => s.viewMode);
  const undergroundMode = useGameStore((s) => s.undergroundMode);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const overlay = useGameStore((s) => s.overlay);
  const quality = useGameStore((s) => s.quality);
  const speed = useGameStore((s) => s.speed);
  const flyTarget = useGameStore((s) => s.flyTarget);
  const pureView = useGameStore((s) => s.pureView);
  const inspectEntity = useGameStore((s) => s.inspectEntity);

  // 初始化驱动与原生 Three.js 渲染器
  useEffect(() => {
    initDriver();
    if (!containerRef.current) return;

    const renderer = new SceneRenderer(containerRef.current);
    rendererRef.current = renderer;
    renderer.setOnPick((kind, id) => inspectEntity(kind, id));
    renderer.cameraRig.setOnAzimuthChange((deg) => setAzimuthDeg(deg));
    renderer.syncSnapshot(useGameStore.getState().snapshot);

    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [initDriver, inspectEntity]);

  // 单向同步 RenderSnapshot 到渲染器
  useEffect(() => {
    rendererRef.current?.syncSnapshot(snapshot);
  }, [snapshot]);

  useEffect(() => {
    rendererRef.current?.setViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    rendererRef.current?.setUndergroundMode(undergroundMode);
  }, [undergroundMode]);

  useEffect(() => {
    rendererRef.current?.setAtmosphere(atmosphere);
  }, [atmosphere]);

  useEffect(() => {
    rendererRef.current?.setOverlay(overlay);
  }, [overlay]);

  useEffect(() => {
    rendererRef.current?.setQuality(quality);
  }, [quality]);

  useEffect(() => {
    rendererRef.current?.setSimSpeed(speed);
  }, [speed]);

  useEffect(() => {
    if (flyTarget) {
      rendererRef.current?.cameraRig.flyTo(flyTarget.x, flyTarget.z);
    }
  }, [flyTarget]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* 原生 Three.js 全屏画布 */}
      <div ref={containerRef} className="h-full w-full cursor-grab active:cursor-grabbing" />

      {/* 极简悬浮 HUD 层（纯欣赏模式下全部柔和隐藏） */}
      {!pureView && (
        <>
          <NewsTicker />
          <DistrictPopover />
          <InspectorCard />
          <BottomToolbar />
        </>
      )}

      {/* 右下角视角与氛围控制（纯欣赏模式下自动收起为「恢复界面」小胶囊） */}
      <ViewportControls
        azimuthDeg={azimuthDeg}
        onResetNorth={() => rendererRef.current?.cameraRig.resetNorth()}
      />
    </div>
  );
}
export default App;
