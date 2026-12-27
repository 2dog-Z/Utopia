import { create } from 'zustand';
import { DISTRICT_PRESETS } from '../config/balance';
import type { SimulationDriver } from '../driver/SimulationDriver';
import { WorkerDriver } from '../driver/WorkerDriver';
import { downloadSaveJson, saveAutoCity } from '../sim/storage';
import type {
  AtmospherePreset,
  DensityLevel,
  DistrictOverlapInfo,
  DistrictSnapshot,
  InspectorData,
  LandmarkKind,
  OverlayMode,
  PlayerCommand,
  QualityPreset,
  RailSubMode,
  RenderSnapshot,
  RoadTier,
  SaveFileV1,
  SimSpeed,
  ToolMode,
  ViewMode,
  ZoneRatioMap,
} from '../types/world';

export interface CameraFlyTarget {
  x: number;
  z: number;
  nonce: number;
}

export type ContextTipId =
  | 'first_congestion'
  | 'first_metro_ready'
  | 'first_freight_need'
  | 'first_lifecycle'
  | 'first_tier_unlock';

function readFtueAutoStartPref(): boolean {
  try {
    const raw = window.localStorage.getItem('utopia.ftue.autoStart');
    if (raw === '0') return false;
  } catch {
    // 忽略无痕模式或非浏览器环境
  }
  return true;
}

function writeFtueAutoStartPref(val: boolean): void {
  try {
    window.localStorage.setItem('utopia.ftue.autoStart', val ? '1' : '0');
  } catch {
    // 忽略
  }
}

interface GameStoreState {
  driver: SimulationDriver;
  snapshot: RenderSnapshot | null;
  viewMode: ViewMode;
  undergroundMode: boolean;
  busViewMode: boolean;
  atmosphere: AtmospherePreset;
  autoDayNight: boolean;
  overlay: OverlayMode;
  quality: QualityPreset;
  pureView: boolean;
  activeTool: ToolMode;
  roadTier: RoadTier;
  railSubMode: RailSubMode;
  landmarkKind: LandmarkKind;
  activeTransitLineId: string | null;
  transitPanelOpen: boolean;
  cityChartsOpen: boolean;
  speed: SimSpeed;
  speedBeforeModal: SimSpeed | null;
  inspector: InspectorData | null;
  editingDistrictId: string | null;
  transformingDistrictId: string | null;
  movingEntity: { kind: 'building' | 'landmark'; id: string } | null;
  overlapPrompt: DistrictOverlapInfo | null;
  flyTarget: CameraFlyTarget | null;

  /** v0.5.2-ftue 三层新手体验、永久帮助与三点修路阶段提示状态 */
  ftueAutoStart: boolean;
  ftueStep: number | null;
  ftueBaseline: { roads: number; districts: number; buildings: number; pop: number } | null;
  ftueContextTip: ContextTipId | null;
  ftueSeenContextTips: ContextTipId[];
  helpOpen: boolean;
  roadDraftStep: 0 | 1 | 2;
  roadDraftMode: 'road' | 'rail' | null;
  dailyNewsOpenedNonce: number;
  overlayToggledNonce: number;
  cameraMovedNonce: number;

  /** 自动记忆上次使用的片区预设与比例（即划即用，非阻塞） */
  lastPresetRatios: ZoneRatioMap;
  lastPresetDensity: DensityLevel;

  initDriver: () => void;
  setViewMode: (mode: ViewMode) => void;
  toggleViewMode: () => void;
  setUndergroundMode: (on: boolean) => void;
  toggleUndergroundMode: () => void;
  setBusViewMode: (on: boolean) => void;
  toggleBusViewMode: () => void;
  setAtmosphere: (preset: AtmospherePreset, fromAutoCycle?: boolean) => void;
  setAutoDayNight: (enabled: boolean) => void;
  toggleAutoDayNight: () => void;
  setOverlay: (overlay: OverlayMode) => void;
  setQuality: (quality: QualityPreset) => void;
  togglePureView: () => void;
  setActiveTool: (tool: ToolMode) => void;
  setRoadTier: (tier: RoadTier) => void;
  setRailSubMode: (mode: RailSubMode) => void;
  setLandmarkKind: (kind: LandmarkKind) => void;
  setActiveTransitLineId: (lineId: string | null) => void;
  setTransitPanelOpen: (open: boolean) => void;
  setCityChartsOpen: (open: boolean) => void;
  toggleCityCharts: () => void;
  setSpeed: (speed: SimSpeed) => void;
  inspectEntity: (kind: InspectorData['kind'], id: string) => void;
  clearInspector: () => void;
  openDistrictPopover: (districtId: string) => void;
  closeDistrictPopover: () => void;
  startDistrictTransform: (districtId: string) => void;
  stopDistrictTransform: () => void;
  startMovingEntity: (kind: 'building' | 'landmark', id: string) => void;
  stopMovingEntity: () => void;
  submitBrushedDistrict: (cells: number[]) => Promise<void>;
  resolveOverlap: (merge: boolean) => void;
  rememberDistrictPreset: (ratios: ZoneRatioMap, density: DensityLevel) => void;
  flyTo: (x: number, z: number, overlay?: OverlayMode) => void;
  dispatchCommand: (cmd: PlayerCommand) => void;
  exportSaveFile: () => Promise<void>;
  importSaveFile: (save: SaveFileV1) => void;
  createNewMap: () => void;
  getEditingDistrict: () => DistrictSnapshot | null;

  setFtueAutoStart: (enabled: boolean) => void;
  setFtueStep: (step: number | null) => void;
  advanceFtueStep: () => void;
  skipAllFtue: () => void;
  restartFtue: (startStep?: number) => void;
  triggerContextTip: (tip: ContextTipId) => void;
  dismissContextTip: () => void;
  setHelpOpen: (open: boolean) => void;
  setRoadDraftState: (step: 0 | 1 | 2, mode: 'road' | 'rail' | null) => void;
  markDailyNewsOpened: () => void;
  markCameraMoved: () => void;
}

const workerDriver = new WorkerDriver();

export const useGameStore = create<GameStoreState>((set, get) => ({
  driver: workerDriver,
  snapshot: null,
  viewMode: '3d',
  undergroundMode: false,
  busViewMode: false,
  atmosphere: 'noon',
  autoDayNight: true,
  overlay: 'traffic',
  quality: 'high',
  pureView: false,
  activeTool: 'select',
  roadTier: 'arterial',
  railSubMode: 'track',
  landmarkKind: 'university',
  activeTransitLineId: null,
  transitPanelOpen: false,
  cityChartsOpen: false,
  speed: 1,
  speedBeforeModal: null,
  inspector: null,
  editingDistrictId: null,
  transformingDistrictId: null,
  movingEntity: null,
  overlapPrompt: null,
  flyTarget: null,
  ftueAutoStart: readFtueAutoStartPref(),
  ftueStep: readFtueAutoStartPref() ? 0 : null,
  ftueBaseline: null,
  ftueContextTip: null,
  ftueSeenContextTips: [],
  helpOpen: false,
  roadDraftStep: 0,
  roadDraftMode: null,
  dailyNewsOpenedNonce: 0,
  overlayToggledNonce: 0,
  cameraMovedNonce: 0,
  lastPresetRatios: { ...DISTRICT_PRESETS[0].ratios },
  lastPresetDensity: DISTRICT_PRESETS[0].density,

  initDriver: () => {
    const { driver } = get();
    driver.subscribe((snapshot) => {
      set((state) => {
        // 如果新创建了片区，自动弹出配置浮窗并暂时暂停游戏，待玩家应用后再恢复生长
        const prevCount = state.snapshot?.districts.length ?? 0;
        let nextEditing = state.editingDistrictId;
        let nextSpeed = state.speed;
        let nextSavedSpeed = state.speedBeforeModal;
        if (prevCount > 0 && snapshot.districts.length > prevCount) {
          nextEditing = snapshot.districts[snapshot.districts.length - 1].id;
          if (state.speed !== 0) {
            nextSavedSpeed = state.speed;
            nextSpeed = 0;
            driver.dispatch({ type: 'SET_SPEED', speed: 0 });
          }
        }
        // 若新建了轨交/公交线路，自动选中以便继续点选设站延伸
        const prevLineCount = state.snapshot?.transitLines.length ?? 0;
        let nextActiveLine = state.activeTransitLineId;
        if (snapshot.transitLines.length > prevLineCount) {
          nextActiveLine = snapshot.transitLines[snapshot.transitLines.length - 1].id;
        } else if (nextActiveLine && !snapshot.transitLines.some((l) => l.id === nextActiveLine)) {
          nextActiveLine = snapshot.transitLines[snapshot.transitLines.length - 1]?.id ?? null;
        }
        return {
          snapshot,
          editingDistrictId: nextEditing,
          activeTransitLineId: nextActiveLine,
          speed: nextSpeed,
          speedBeforeModal: nextSavedSpeed,
        };
      });
      const currentIns = get().inspector;
      if (currentIns) {
        void driver.requestInspector(currentIns.kind, currentIns.id).then((data) => {
          if (data) set({ inspector: data });
        });
      }
    });
    driver.start();
  },

  setViewMode: (viewMode) => set({ viewMode }),
  toggleViewMode: () => set((s) => ({ viewMode: s.viewMode === '2d' ? '3d' : '2d' })),
  setUndergroundMode: (undergroundMode) =>
    set((s) => ({ undergroundMode, busViewMode: undergroundMode ? false : s.busViewMode })),
  toggleUndergroundMode: () =>
    set((s) => ({
      undergroundMode: !s.undergroundMode,
      busViewMode: !s.undergroundMode ? false : s.busViewMode,
    })),
  setBusViewMode: (busViewMode) =>
    set((s) => ({ busViewMode, undergroundMode: busViewMode ? false : s.undergroundMode })),
  toggleBusViewMode: () =>
    set((s) => ({
      busViewMode: !s.busViewMode,
      undergroundMode: !s.busViewMode ? false : s.undergroundMode,
    })),
  setAtmosphere: (atmosphere, fromAutoCycle = false) =>
    set((s) => ({ atmosphere, autoDayNight: fromAutoCycle ? s.autoDayNight : false })),
  setAutoDayNight: (autoDayNight) => set({ autoDayNight }),
  toggleAutoDayNight: () => set((s) => ({ autoDayNight: !s.autoDayNight })),
  setOverlay: (overlay) =>
    set((s) => ({ overlay, overlayToggledNonce: s.overlayToggledNonce + 1 })),
  setQuality: (quality) => set({ quality }),
  togglePureView: () => set((s) => ({ pureView: !s.pureView })),

  setActiveTool: (activeTool) => {
    set((s) => ({
      activeTool,
      // 切到地铁自动进地下；切到公交自动进公交透视视图；切到拆改保持当前透视态；其他工具切回常规地上
      undergroundMode:
        activeTool === 'metro' ? true : activeTool === 'demolish' ? s.undergroundMode : false,
      busViewMode:
        activeTool === 'bus' ? true : activeTool === 'demolish' ? s.busViewMode : false,
      // 切到地铁或公交工具时自动展开微面板，切出时自动收起
      transitPanelOpen: activeTool === 'metro' || activeTool === 'bus',
      movingEntity: activeTool === 'select' ? s.movingEntity : null,
    }));
  },

  setRoadTier: (roadTier) => set({ roadTier }),
  setRailSubMode: (railSubMode) => set({ railSubMode }),
  setLandmarkKind: (landmarkKind) => set({ landmarkKind }),
  setActiveTransitLineId: (activeTransitLineId) => set({ activeTransitLineId }),
  setTransitPanelOpen: (transitPanelOpen) => set({ transitPanelOpen }),
  setCityChartsOpen: (cityChartsOpen) => set({ cityChartsOpen }),
  toggleCityCharts: () => set((s) => ({ cityChartsOpen: !s.cityChartsOpen })),

  setSpeed: (speed) => {
    get().driver.dispatch({ type: 'SET_SPEED', speed });
    set({ speed });
  },

  inspectEntity: (kind, id) => {
    void get()
      .driver.requestInspector(kind, id)
      .then((data) => {
        if (!data) return;
        if (kind === 'station') {
          const isMetro = data.stationDetails?.mode === 'metro';
          const isBus = data.stationDetails?.mode === 'bus';
          const firstLineId = data.stationDetails?.lineIds[0] ?? get().activeTransitLineId;
          set({
            inspector: data,
            transitPanelOpen: true,
            activeTransitLineId: firstLineId,
            undergroundMode: isMetro ? true : false,
            busViewMode: isBus ? true : false,
            movingEntity: null,
          });
        } else {
          set((s) => ({
            inspector: data,
            transitPanelOpen: s.activeTool === 'metro' || s.activeTool === 'bus',
            undergroundMode: s.activeTool === 'metro',
            busViewMode: s.activeTool === 'bus',
            movingEntity:
              s.movingEntity && s.movingEntity.kind === kind && s.movingEntity.id === id
                ? s.movingEntity
                : null,
          }));
        }
      });
  },

  clearInspector: () =>
    set((s) => ({
      inspector: null,
      movingEntity: null,
      transitPanelOpen: s.activeTool === 'metro' || s.activeTool === 'bus',
      undergroundMode: s.activeTool === 'metro',
      busViewMode: s.activeTool === 'bus',
    })),
  openDistrictPopover: (districtId) => {
    const { speed, speedBeforeModal, driver } = get();
    const saved = speedBeforeModal ?? (speed !== 0 ? speed : 1);
    if (speed !== 0) driver.dispatch({ type: 'SET_SPEED', speed: 0 });
    set({ editingDistrictId: districtId, overlapPrompt: null, speed: 0, speedBeforeModal: saved });
  },

  closeDistrictPopover: () => {
    const { speedBeforeModal, driver } = get();
    const resumeSpeed = speedBeforeModal ?? 1;
    driver.dispatch({ type: 'SET_SPEED', speed: resumeSpeed });
    set({ editingDistrictId: null, overlapPrompt: null, speed: resumeSpeed, speedBeforeModal: null });
  },

  startDistrictTransform: (districtId) => {
    const { speed, speedBeforeModal, driver } = get();
    const saved = speedBeforeModal ?? (speed !== 0 ? speed : 1);
    if (speed !== 0) driver.dispatch({ type: 'SET_SPEED', speed: 0 });
    set({
      transformingDistrictId: districtId,
      inspector: null,
      editingDistrictId: null,
      overlapPrompt: null,
      speed: 0,
      speedBeforeModal: saved,
    });
  },

  stopDistrictTransform: () => {
    const { speedBeforeModal, driver } = get();
    const resumeSpeed = speedBeforeModal ?? 1;
    driver.dispatch({ type: 'SET_SPEED', speed: resumeSpeed });
    set({ transformingDistrictId: null, speed: resumeSpeed, speedBeforeModal: null });
  },

  startMovingEntity: (kind, id) => {
    set({
      activeTool: 'select',
      undergroundMode: false,
      transformingDistrictId: null,
      movingEntity: { kind, id },
    });
  },

  stopMovingEntity: () => set({ movingEntity: null }),

  submitBrushedDistrict: async (cells) => {
    if (cells.length < 4) return;
    const info = await get().driver.checkDistrictOverlap(cells);
    if (info.allCells.length < 4) return;

    if (info.hasOverlap && info.existingDistrictId) {
      const { speed, speedBeforeModal, driver } = get();
      const saved = speedBeforeModal ?? (speed !== 0 ? speed : 1);
      if (speed !== 0) driver.dispatch({ type: 'SET_SPEED', speed: 0 });
      set({ overlapPrompt: info, editingDistrictId: null, speed: 0, speedBeforeModal: saved });
    } else {
      const { lastPresetRatios, lastPresetDensity } = get();
      get().driver.dispatch({
        type: 'CREATE_DISTRICT',
        cells: info.nonOverlapCells,
        targetRatios: lastPresetRatios,
        density: lastPresetDensity,
      });
    }
  },

  resolveOverlap: (merge) => {
    const prompt = get().overlapPrompt;
    if (!prompt) return;
    if (merge && prompt.existingDistrictId) {
      get().driver.dispatch({
        type: 'MERGE_DISTRICT',
        targetDistrictId: prompt.existingDistrictId,
        cells: prompt.allCells,
      });
      set({ overlapPrompt: null, editingDistrictId: prompt.existingDistrictId });
    } else {
      if (prompt.nonOverlapCells.length >= 4) {
        const { lastPresetRatios, lastPresetDensity } = get();
        get().driver.dispatch({
          type: 'CREATE_DISTRICT',
          cells: prompt.nonOverlapCells,
          targetRatios: lastPresetRatios,
          density: lastPresetDensity,
        });
      }
      set({ overlapPrompt: null });
    }
  },

  rememberDistrictPreset: (ratios, density) =>
    set({ lastPresetRatios: { ...ratios }, lastPresetDensity: density }),

  flyTo: (x, z, overlay) => {
    set((s) => ({
      flyTarget: { x, z, nonce: Date.now() },
      overlay: overlay !== undefined ? overlay : s.overlay,
    }));
  },

  dispatchCommand: (cmd) => get().driver.dispatch(cmd),

  exportSaveFile: async () => {
    const save = await get().driver.requestExportSave();
    await saveAutoCity(save);
    downloadSaveJson(save);
  },

  importSaveFile: (save) => {
    get().driver.dispatch({ type: 'LOAD_SAVE', save });
    void saveAutoCity(save);
    const isMature = (save.buildings?.length ?? 0) >= 12 || (save.tick ?? 0) >= 60;
    set((s) => ({
      inspector: null,
      editingDistrictId: null,
      overlapPrompt: null,
      ftueStep: isMature ? null : s.ftueAutoStart ? 0 : null,
      ftueBaseline: null,
      ftueContextTip: null,
    }));
  },

  createNewMap: () => {
    const nextSeed = Math.floor(Date.now() % 1000000) + 1000;
    get().driver.dispatch({ type: 'NEW_MAP', seed: nextSeed });
    set((s) => ({
      inspector: null,
      editingDistrictId: null,
      overlapPrompt: null,
      ftueStep: s.ftueAutoStart ? 0 : null,
      ftueBaseline: null,
      ftueContextTip: null,
      ftueSeenContextTips: [],
    }));
  },

  getEditingDistrict: () => {
    const { snapshot, editingDistrictId } = get();
    if (!snapshot || !editingDistrictId) return null;
    return snapshot.districts.find((d) => d.id === editingDistrictId) ?? null;
  },

  setFtueAutoStart: (enabled) => {
    writeFtueAutoStartPref(enabled);
    set({ ftueAutoStart: enabled });
  },

  setFtueStep: (step) => set({ ftueStep: step }),

  advanceFtueStep: () =>
    set((s) => {
      if (s.ftueStep === null) return s;
      const next = s.ftueStep + 1;
      return { ftueStep: next >= 7 ? null : next };
    }),

  skipAllFtue: () => set({ ftueStep: null, ftueContextTip: null }),

  restartFtue: (startStep = 0) =>
    set((s) => {
      const snap = s.snapshot;
      return {
        helpOpen: false,
        ftueStep: startStep,
        ftueContextTip: null,
        ftueBaseline: snap
          ? {
              roads: snap.roads.length,
              districts: snap.districts.length,
              buildings: snap.buildings.length,
              pop: snap.stats.population,
            }
          : null,
      };
    }),

  triggerContextTip: (tip) =>
    set((s) => {
      if (s.ftueStep !== null || s.ftueContextTip !== null || s.ftueSeenContextTips.includes(tip)) {
        return s;
      }
      return {
        ftueContextTip: tip,
        ftueSeenContextTips: [...s.ftueSeenContextTips, tip],
      };
    }),

  dismissContextTip: () => set({ ftueContextTip: null }),

  setHelpOpen: (open) => set({ helpOpen: open }),

  setRoadDraftState: (step, mode) =>
    set((s) =>
      s.roadDraftStep === step && s.roadDraftMode === mode
        ? s
        : { roadDraftStep: step, roadDraftMode: mode },
    ),

  markDailyNewsOpened: () => set((s) => ({ dailyNewsOpenedNonce: s.dailyNewsOpenedNonce + 1 })),

  markCameraMoved: () => set((s) => ({ cameraMovedNonce: s.cameraMovedNonce + 1 })),
}));
