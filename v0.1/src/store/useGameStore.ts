import { create } from 'zustand';
import { MockDriver } from '../driver/MockDriver';
import type { SimulationDriver } from '../driver/SimulationDriver';
import type {
  AtmospherePreset,
  DistrictSnapshot,
  InspectorData,
  OverlayMode,
  PlayerCommand,
  QualityPreset,
  RenderSnapshot,
  SimSpeed,
  ToolMode,
  ViewMode,
} from '../types/world';

export interface CameraFlyTarget {
  x: number;
  z: number;
  nonce: number;
}

export interface OverlapPromptState {
  existingDistrictId: string;
  existingDistrictName: string;
  newCenter: [number, number];
}

interface GameStoreState {
  driver: SimulationDriver;
  snapshot: RenderSnapshot;
  viewMode: ViewMode;
  undergroundMode: boolean;
  atmosphere: AtmospherePreset;
  overlay: OverlayMode;
  quality: QualityPreset;
  pureView: boolean;
  activeTool: ToolMode;
  speed: SimSpeed;
  inspector: InspectorData | null;
  editingDistrictId: string | null;
  overlapPrompt: OverlapPromptState | null;
  flyTarget: CameraFlyTarget | null;
  showChronicle: boolean;

  initDriver: () => void;
  setViewMode: (mode: ViewMode) => void;
  toggleViewMode: () => void;
  setUndergroundMode: (on: boolean) => void;
  toggleUndergroundMode: () => void;
  setAtmosphere: (preset: AtmospherePreset) => void;
  setOverlay: (overlay: OverlayMode) => void;
  setQuality: (quality: QualityPreset) => void;
  togglePureView: () => void;
  setActiveTool: (tool: ToolMode) => void;
  setSpeed: (speed: SimSpeed) => void;
  inspectEntity: (kind: InspectorData['kind'], id: string) => void;
  clearInspector: () => void;
  openDistrictPopover: (districtId: string) => void;
  closeDistrictPopover: () => void;
  triggerDemoOverlap: () => void;
  resolveOverlap: (merge: boolean) => void;
  flyTo: (x: number, z: number, overlay?: OverlayMode) => void;
  dispatchCommand: (cmd: PlayerCommand) => void;
  getEditingDistrict: () => DistrictSnapshot | null;
  setShowChronicle: (show: boolean) => void;
}

const mockDriver = new MockDriver();

export const useGameStore = create<GameStoreState>((set, get) => ({
  driver: mockDriver,
  snapshot: mockDriver.getSnapshot(),
  viewMode: '2d',
  undergroundMode: false,
  atmosphere: 'noon',
  overlay: 'none',
  quality: 'high',
  pureView: false,
  activeTool: 'select',
  speed: 1,
  inspector: null,
  editingDistrictId: null,
  overlapPrompt: null,
  flyTarget: null,
  showChronicle: false,

  initDriver: () => {
    const { driver } = get();
    driver.subscribe((snapshot) => {
      set((state) => {
        const nextInspector = state.inspector
          ? driver.getInspectorData(state.inspector.kind, state.inspector.id)
          : null;
        return { snapshot, inspector: nextInspector };
      });
    });
    driver.start();
  },

  setViewMode: (viewMode) => set({ viewMode }),
  toggleViewMode: () => set((s) => ({ viewMode: s.viewMode === '2d' ? '3d' : '2d' })),
  setUndergroundMode: (undergroundMode) => set({ undergroundMode }),
  toggleUndergroundMode: () => set((s) => ({ undergroundMode: !s.undergroundMode })),
  setAtmosphere: (atmosphere) => set({ atmosphere }),
  setOverlay: (overlay) => set({ overlay }),
  setQuality: (quality) => set({ quality }),
  togglePureView: () => set((s) => ({ pureView: !s.pureView })),

  setActiveTool: (activeTool) => {
    set((s) => ({
      activeTool,
      editingDistrictId: activeTool === 'district' ? s.editingDistrictId ?? 'dist_bay' : null,
      undergroundMode: activeTool === 'metro' ? true : activeTool === 'select' ? s.undergroundMode : false,
    }));
  },

  setSpeed: (speed) => {
    get().driver.dispatch({ type: 'SET_SPEED', speed });
    set({ speed });
  },

  inspectEntity: (kind, id) => {
    const data = get().driver.getInspectorData(kind, id);
    if (data) set({ inspector: data });
  },

  clearInspector: () => set({ inspector: null }),

  openDistrictPopover: (districtId) => set({ editingDistrictId: districtId, overlapPrompt: null }),
  closeDistrictPopover: () => set({ editingDistrictId: null, overlapPrompt: null }),

  triggerDemoOverlap: () =>
    set({
      overlapPrompt: {
        existingDistrictId: 'dist_bay',
        existingDistrictName: '星河湾',
        newCenter: [-9, 4],
      },
      editingDistrictId: null,
    }),

  resolveOverlap: (merge) => {
    const prompt = get().overlapPrompt;
    if (!prompt) return;
    if (merge) {
      get().driver.dispatch({ type: 'MERGE_DISTRICT', targetDistrictId: prompt.existingDistrictId });
      set({
        overlapPrompt: null,
        editingDistrictId: prompt.existingDistrictId,
      });
    } else {
      // 不合并：沿旧片区边缘贴边裁切，打开独立配置浮窗
      set({
        overlapPrompt: null,
        editingDistrictId: 'dist_cbd',
      });
    }
  },

  flyTo: (x, z, overlay) => {
    set((s) => ({
      flyTarget: { x, z, nonce: Date.now() },
      overlay: overlay !== undefined ? overlay : s.overlay,
    }));
  },

  dispatchCommand: (cmd) => {
    get().driver.dispatch(cmd);
  },

  getEditingDistrict: () => {
    const { snapshot, editingDistrictId } = get();
    if (!editingDistrictId) return null;
    return snapshot.districts.find((d) => d.id === editingDistrictId) ?? null;
  },

  setShowChronicle: (showChronicle) => set({ showChronicle }),
}));
