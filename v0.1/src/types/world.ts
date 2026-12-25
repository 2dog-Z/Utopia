export const WORLD_SCHEMA_VERSION = 1;

export type ZoneCategory = 'residential' | 'commercial' | 'office' | 'industrial' | 'greenery';
export type DensityLevel = 'low' | 'high';
export type EvolutionFreedom = 'free' | 'bounded' | 'locked';
export type BuildingLifecycle = 'constructing' | 'active' | 'vacant' | 'upgrading';
export type RoadTier = 'local' | 'arterial' | 'expressway';
export type OverlayMode = 'none' | 'traffic' | 'price' | 'industry' | 'education' | 'noise';
export type AtmospherePreset = 'morning' | 'noon' | 'dusk' | 'night';
export type QualityPreset = 'high' | 'eco';
export type ViewMode = '2d' | '3d';
export type ToolMode = 'select' | 'road' | 'district' | 'metro' | 'demolish';
export type SimSpeed = 0 | 0.5 | 1 | 2 | 4;

export interface ZoneRatioMap {
  residential: number;
  commercial: number;
  office: number;
  industrial: number;
  greenery: number;
}

export interface DistrictSnapshot {
  id: string;
  name: string;
  targetRatios: ZoneRatioMap;
  actualRatios: ZoneRatioMap;
  density: DensityLevel;
  freedom: EvolutionFreedom;
  policies: string[];
  avgPrice: number; // 万元/㎡
  population: number;
  jobs: number;
  dominantIndustries: Array<{ label: string; share: number }>;
  center: [number, number]; // [worldX, worldZ]
  bounds: [number, number, number, number]; // [minX, minZ, maxX, maxZ]
  footprintColor: string;
}

export type BuildingArchetype =
  | 'villa_coast'
  | 'villa_hill'
  | 'suburb_house'
  | 'village'
  | 'luxury_tower'
  | 'mid_apt'
  | 'public_housing'
  | 'urban_village'
  | 'street_shop'
  | 'mall'
  | 'office_park'
  | 'cbd_tower'
  | 'factory_light'
  | 'factory_heavy'
  | 'university';

export interface BuildingRenderItem {
  id: string;
  districtId: string;
  category: Exclude<ZoneCategory, 'greenery'>;
  archetype: BuildingArchetype;
  x: number;
  z: number;
  baseY: number;
  footprintW: number;
  footprintD: number;
  height: number;
  growthProgress: number; // 0~1
  lifecycle: BuildingLifecycle;
  rotation: number;
}

export interface RoadSegmentRenderItem {
  id: string;
  name: string;
  tier: RoadTier;
  points: Array<[number, number, number]>; // [x, y, z]
  isBridge: boolean;
  isTunnel: boolean;
  hasBusLane: boolean;
  vcRatio: number; // 道路容量压力 V/C (0~1.5+)
  delayFactor: number; // BPR 实际通行延误倍数 (>=1.0)
  flowRate: number; // 0~1 车流粒子密度参考
}

export interface TransitStationItem {
  id: string;
  name: string;
  x: number;
  z: number;
  isTransfer: boolean;
  load: number; // 0~1
}

export interface TransitLineRenderItem {
  id: string;
  name: string;
  mode: 'metro' | 'bus' | 'rail' | 'ferry';
  color: string;
  stations: TransitStationItem[];
  pathPoints: Array<[number, number]>; // Harry Beck 视觉折线
  ridershipLoad: number; // 0~1
  trainCount: number;
}

export interface SimulationEvent {
  id: string;
  tick: number;
  monthLabel: string;
  severity: 'positive' | 'info' | 'warning' | 'alert';
  tag: string;
  message: string;
  focusTarget?: {
    x: number;
    z: number;
    overlay?: OverlayMode;
    inspectKind?: InspectorData['kind'];
    inspectId?: string;
  };
}

export interface InspectorFactor {
  label: string;
  impact: 'positive' | 'negative' | 'neutral';
  strength: string;
}

export interface InspectorData {
  kind: 'district' | 'building' | 'road' | 'station';
  id: string;
  title: string;
  subtitle: string;
  metrics: Array<{ label: string; value: string; trend?: 'up' | 'down' | 'flat' }>;
  factors: InspectorFactor[];
  districtDetails?: DistrictSnapshot;
}

export interface CityStats {
  cityName: string;
  population: number;
  employed: number;
  jobs: number;
  avgPrice: number;
  avgCommuteMin: number;
  transitShare: number; // 0~1
  treasury: number;
  monthlyNet: number;
}

/** 后台仿真权威状态占位契约（v0.2 完整填充，v0.1 确立版本边界） */
export interface WorldState {
  schemaVersion: number;
  seed: number;
  prngState: [number, number, number, number];
  mapSize: number;
  edgeBufferCells: number;
  tick: number;
}

/** 主线程只读渲染快照（v0.1 Mock 与 v0.2 Worker 共享消费协议） */
export interface RenderSnapshot {
  schemaVersion: number;
  tick: number;
  simDateLabel: string;
  mapSize: number;
  edgeBufferCells: number;
  stats: CityStats;
  districts: DistrictSnapshot[];
  buildings: BuildingRenderItem[];
  roads: RoadSegmentRenderItem[];
  transitLines: TransitLineRenderItem[];
  recentEvents: SimulationEvent[];
}

export type PlayerCommand =
  | {
      type: 'UPDATE_DISTRICT';
      districtId: string;
      targetRatios: ZoneRatioMap;
      density: DensityLevel;
      freedom: EvolutionFreedom;
      policies: string[];
    }
  | {
      type: 'CREATE_DISTRICT';
      name: string;
      center: [number, number];
      targetRatios: ZoneRatioMap;
      density: DensityLevel;
    }
  | {
      type: 'MERGE_DISTRICT';
      targetDistrictId: string;
    }
  | { type: 'SET_SPEED'; speed: SimSpeed }
  | { type: 'TRIGGER_MOCK_SCENARIO'; scenario: 'rush_hour' | 'metro_boost' | 'grow_buildings' };
