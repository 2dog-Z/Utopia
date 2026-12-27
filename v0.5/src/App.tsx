import { useEffect, useRef, useState } from 'react';
import { SceneRenderer } from './engine/SceneRenderer';
import { useGameStore } from './store/useGameStore';
import { BottomToolbar } from './ui/BottomToolbar';
import { DistrictPopover } from './ui/DistrictPopover';
import { HelpModal } from './ui/HelpModal';
import { InspectorCard } from './ui/InspectorCard';
import { NewsTicker } from './ui/NewsTicker';
import { OnboardingGuide } from './ui/OnboardingGuide';
import { TransitLinesPanel } from './ui/TransitLinesPanel';
import { ViewportControls } from './ui/ViewportControls';

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<SceneRenderer | null>(null);
  const [azimuthDeg, setAzimuthDeg] = useState(0);

  const initDriver = useGameStore((s) => s.initDriver);
  const snapshot = useGameStore((s) => s.snapshot);
  const viewMode = useGameStore((s) => s.viewMode);
  const undergroundMode = useGameStore((s) => s.undergroundMode);
  const busViewMode = useGameStore((s) => s.busViewMode);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const autoDayNight = useGameStore((s) => s.autoDayNight);
  const overlay = useGameStore((s) => s.overlay);
  const quality = useGameStore((s) => s.quality);
  const speed = useGameStore((s) => s.speed);
  const activeTool = useGameStore((s) => s.activeTool);
  const railSubMode = useGameStore((s) => s.railSubMode);
  const landmarkKind = useGameStore((s) => s.landmarkKind);
  const inspector = useGameStore((s) => s.inspector);
  const transitPanelOpen = useGameStore((s) => s.transitPanelOpen);
  const transformingDistrictId = useGameStore((s) => s.transformingDistrictId);
  const stopDistrictTransform = useGameStore((s) => s.stopDistrictTransform);
  const movingEntity = useGameStore((s) => s.movingEntity);
  const flyTarget = useGameStore((s) => s.flyTarget);
  const pureView = useGameStore((s) => s.pureView);
  const inspectEntity = useGameStore((s) => s.inspectEntity);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const submitBrushedDistrict = useGameStore((s) => s.submitBrushedDistrict);

  useEffect(() => {
    initDriver();
    if (!containerRef.current) return;

    const renderer = new SceneRenderer(containerRef.current);
    rendererRef.current = renderer;
    renderer.setCallbacks({
      onPick: (kind, id) => {
        // 在修路/划片区等模式下短按点击建筑/片区/道路时，自动切换为观察模式并显示弹窗
        const state = useGameStore.getState();
        if (state.activeTool !== 'select') {
          state.setActiveTool('select');
        }
        inspectEntity(kind, id);
      },
      onPickEmpty: () => {
        const s = useGameStore.getState();
        s.clearInspector();
        s.stopMovingEntity();
      },
      onBuildRoad: (from, to, controlPoint) => {
        const tier = useGameStore.getState().roadTier;
        dispatchCommand({ type: 'BUILD_ROAD', from, to, controlPoint, tier });
      },
      onBuildRail: (from, to, controlPoint) => {
        dispatchCommand({ type: 'BUILD_RAIL', from, to, controlPoint });
      },
      onPlaceRailStation: (kind, x, z) => {
        dispatchCommand({ type: 'PLACE_RAIL_STATION', kind, x, z });
      },
      onBrushDistrict: (cells) => {
        void submitBrushedDistrict(cells);
      },
      onDemolish: (x, z, stationId, landmarkId, railStationId) => {
        dispatchCommand({ type: 'DEMOLISH_AT', x, z, stationId, landmarkId, railStationId });
      },
      onTransformDistrict: (districtId) => {
        useGameStore.getState().startDistrictTransform(districtId);
      },
      onCommitTransform: () => {
        const pending = renderer.getPendingTransform();
        if (pending) {
          dispatchCommand({
            type: 'SET_DISTRICT_BOUNDS',
            districtId: pending.districtId,
            bounds: pending.bounds,
            moveOffset: pending.moveOffset,
          });
        }
        useGameStore.getState().stopDistrictTransform();
      },
      onConnectTransit: (mode, from, to) => {
        const lineId = useGameStore.getState().activeTransitLineId ?? undefined;
        dispatchCommand({ type: 'CONNECT_TRANSIT_SEGMENT', mode, from, to, lineId });
      },
      onPlaceLandmark: (kind, x, z) => {
        dispatchCommand({ type: 'PLACE_LANDMARK', kind, x, z });
      },
      onMoveEntity: (kind, id, x, z, rotation) => {
        if (kind === 'landmark') {
          dispatchCommand({ type: 'MOVE_LANDMARK', landmarkId: id, x, z, rotation });
        } else {
          dispatchCommand({ type: 'MOVE_BUILDING', buildingId: id, x, z, rotation });
        }
        // 直接拖动或通过底部 3D 箭头/旋转环操作后，保持底部 3D 控制环常显
        const st = useGameStore.getState();
        if (!st.movingEntity || st.movingEntity.id !== id || st.movingEntity.kind !== kind) {
          st.startMovingEntity(kind, id);
          inspectEntity(kind, id);
        }
      },
      onRoadDraftStepChange: (step, mode) => {
        useGameStore.getState().setRoadDraftState(step, mode);
      },
    });
    renderer.cameraRig.setOnAzimuthChange((deg) => {
      setAzimuthDeg(deg);
      useGameStore.getState().markCameraMoved();
    });
    const containerEl = containerRef.current;
    const handleWheelTrack = () => useGameStore.getState().markCameraMoved();
    containerEl.addEventListener('wheel', handleWheelTrack, { passive: true });
    renderer.setOnAutoAtmosphere((preset) => {
      useGameStore.getState().setAtmosphere(preset, true);
    });

    const cur = useGameStore.getState().snapshot;
    if (cur) renderer.syncSnapshot(cur);

    return () => {
      containerEl.removeEventListener('wheel', handleWheelTrack);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [initDriver, inspectEntity, dispatchCommand, submitBrushedDistrict]);

  // 全局快捷键：Ctrl+Z 暂停态撤销 + Esc 取消当前拉路/裁剪框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatchCommand({ type: 'UNDO' });
      } else if (e.key === 'Escape') {
        rendererRef.current?.cancelRoadDraft();
        const state = useGameStore.getState();
        if (state.transformingDistrictId) {
          state.stopDistrictTransform();
        }
        if (state.movingEntity) {
          state.stopMovingEntity();
        }
        if (state.speed !== 0) {
          state.setSpeed(0);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dispatchCommand]);

  useEffect(() => {
    if (snapshot) rendererRef.current?.syncSnapshot(snapshot);
  }, [snapshot]);

  useEffect(() => {
    rendererRef.current?.setActiveTool(activeTool);
  }, [activeTool]);

  useEffect(() => {
    rendererRef.current?.setRailSubMode(railSubMode);
  }, [railSubMode]);

  useEffect(() => {
    rendererRef.current?.setLandmarkKind(landmarkKind);
  }, [landmarkKind]);

  useEffect(() => {
    if (inspector?.kind === 'landmark' && snapshot) {
      const lm = snapshot.landmarks.find((l) => l.id === inspector.id) ?? null;
      rendererRef.current?.setSelectedLandmark(lm);
    } else {
      rendererRef.current?.setSelectedLandmark(null);
    }
  }, [inspector, snapshot]);

  useEffect(() => {
    rendererRef.current?.setTransformingDistrict(transformingDistrictId);
  }, [transformingDistrictId]);

  useEffect(() => {
    rendererRef.current?.setMovingEntity(movingEntity);
  }, [movingEntity]);

  useEffect(() => {
    rendererRef.current?.setViewMode(viewMode);
  }, [viewMode]);

  useEffect(() => {
    rendererRef.current?.setUndergroundMode(undergroundMode);
  }, [undergroundMode]);

  useEffect(() => {
    rendererRef.current?.setBusViewMode(busViewMode);
  }, [busViewMode]);

  useEffect(() => {
    rendererRef.current?.setAutoDayNight(autoDayNight);
  }, [autoDayNight]);

  useEffect(() => {
    if (!autoDayNight) {
      rendererRef.current?.setAtmosphere(atmosphere);
    }
  }, [atmosphere, autoDayNight]);

  useEffect(() => {
    rendererRef.current?.setOverlay(overlay);
  }, [overlay]);

  useEffect(() => {
    // 仅在开启公交界面（公交工具或微面板打开）、交通压力视角或拆改模式时显示公交线路带
    rendererRef.current?.setShowBusRoutes(
      activeTool === 'bus' || activeTool === 'demolish' || transitPanelOpen || overlay === 'traffic',
    );
  }, [activeTool, transitPanelOpen, overlay]);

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

  const cursorClass =
    activeTool === 'road' ||
    activeTool === 'rail' ||
    activeTool === 'district' ||
    activeTool === 'landmark' ||
    activeTool === 'metro' ||
    activeTool === 'bus'
      ? 'cursor-crosshair'
      : activeTool === 'demolish'
        ? 'cursor-not-allowed'
        : 'cursor-grab active:cursor-grabbing';

  const handleCommitTransform = () => {
    const pending = rendererRef.current?.getPendingTransform();
    if (pending) {
      dispatchCommand({
        type: 'SET_DISTRICT_BOUNDS',
        districtId: pending.districtId,
        bounds: pending.bounds,
        moveOffset: pending.moveOffset,
      });
    }
    stopDistrictTransform();
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className={`h-full w-full ${cursorClass}`} />

      {/* PPT / 图片裁剪式片区边界调整悬浮确认条 */}
      {transformingDistrictId && (
        <div className="pointer-events-none fixed inset-x-0 top-16 z-30 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-sky-500/40 bg-white/92 px-4 py-2 text-xs text-slate-800 shadow-lg backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-sky-500" />
            <span className="font-medium">拖拽蓝色框内部移动位置 · 拖拽 8 个小正方形手柄缩放大小</span>
            <button
              type="button"
              onClick={handleCommitTransform}
              className="rounded-full bg-sky-600 px-3 py-1 font-medium text-white transition hover:bg-sky-500"
            >
              完成调整
            </button>
            <button
              type="button"
              onClick={stopDistrictTransform}
              className="rounded-full bg-black/5 px-2.5 py-1 font-medium opacity-75 hover:opacity-100"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {!pureView && (
        <>
          <NewsTicker />
          <TransitLinesPanel />
          <DistrictPopover />
          <InspectorCard />
          <BottomToolbar />
        </>
      )}

      <ViewportControls
        azimuthDeg={azimuthDeg}
        onResetNorth={() => rendererRef.current?.cameraRig.resetNorth()}
        onZoomIn={() => {
          rendererRef.current?.cameraRig.zoomIn();
          useGameStore.getState().markCameraMoved();
        }}
        onZoomOut={() => {
          rendererRef.current?.cameraRig.zoomOut();
          useGameStore.getState().markCameraMoved();
        }}
      />
      <OnboardingGuide />
      <HelpModal />
    </div>
  );
}
export default App;
