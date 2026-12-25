export const WORLD_SCHEMA_VERSION = 3;

export type ZoneCategory = 'residential' | 'commercial' | 'office' | 'industrial' | 'greenery';
export type DensityLevel = 'low' | 'high';
export type EvolutionFreedom = 'free' | 'bounded' | 'locked';
export type BuildingLifecycle = 'constructing' | 'active' | 'vacant' | 'upgrading';
export type RoadTier = 'local' | 'arterial' | 'expressway';
export type JunctionType = 'standard' | 'roundabout' | 'interchange';
export type OverlayMode = 'none' | 'traffic' | 'price' | 'industry' | 'education' | 'noise';
export type AtmospherePreset = 'morning' | 'noon' | 'dusk' | 'night';
export type QualityPreset = 'high' | 'eco';
export type ViewMode = '2d' | '3d';
export type ToolMode = 'select' | 'road' | 'district' | 'metro' | 'bus' | 'demolish';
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
  numId: number;
  name: string;
  targetRatios: ZoneRatioMap;
  actualRatios: ZoneRatioMap;
  density: DensityLevel;
  freedom: EvolutionFreedom;
  policies: string[];
  avgPrice: number; // 万元/㎡
  population: number;
  jobs: number;
  employed: number;
  hasAutoSchool: boolean;
  growthReadyTick: number; // 新建片区等待若干 Tick 后再分批陆续生长建筑
  dominantIndustries: Array<{ label: string; share: number }>;
  center: [number, number]; // [worldX, worldZ]
  bounds: [number, number, number, number]; // [minX, minZ, maxX, maxZ]
  cells: number[]; // grid cell indices (gz * mapSize + gx)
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
  capacity: number; // 住房容量或岗位容量
  occupied: number; // 实际入住或实际在岗
}

export interface RoadNodeItem {
  id: string;
  x: number;
  z: number;
  isExternal?: boolean;
  junctionType?: JunctionType;
}

export interface RoadSegmentRenderItem {
  id: string;
  name: string;
  fromNodeId: string;
  toNodeId: string;
  tier: RoadTier;
  controlPoint?: [number, number]; // 二次贝塞尔拐点（省略即直线）
  points: Array<[number, number, number]>; // [x, y, z]
  isBridge: boolean;
  isTunnel: boolean;
  tunnelBoundsX?: [number, number];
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
  pathPoints: Array<[number, number]>;
  isLoop: boolean;
  ridership: number; // 实时日客流量
  capacity: number; // 线路物理承载上限
  ridershipLoad: number; // 0~1.5 载客率
  trainCount: number; // 当前配车数（自动 + 可选微调）
  manualVehicleDelta: number; // 玩家可选手动微调偏移
  waitTimeMin: number; // 平均候车时间（分钟）
  status: 'smooth' | 'busy' | 'crowded';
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
  kind: 'district' | 'building' | 'road' | 'station' | 'junction';
  id: string;
  title: string;
  subtitle: string;
  metrics: Array<{ label: string; value: string; trend?: 'up' | 'down' | 'flat' }>;
  factors: InspectorFactor[];
  districtDetails?: DistrictSnapshot;
  roadDetails?: {
    id: string;
    tier: RoadTier;
    hasBusLane: boolean;
    isCurved: boolean;
  };
  junctionDetails?: {
    id: string;
    junctionType: JunctionType;
    degree: number;
  };
  stationDetails?: {
    id: string;
    mode: 'metro' | 'bus';
    lineIds: string[];
  };
}

export interface CityStats {
  cityName: string;
  seed: number;
  population: number;
  employed: number;
  jobs: number;
  avgPrice: number;
  avgCommuteMin: number;
  transitShare: number;
  treasury: number;
  monthlyNet: number;
  canUndo: boolean;
}

export interface ParkPatch {
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface TerrainSnapshot {
  seed: number;
  mapSize: number;
  edgeBufferCells: number;
  elevation: Float32Array; // mapSize * mapSize
  water: Uint8Array; // 0=land, 1=river, 2=sea
  parks: ParkPatch[];
  /** 连续几何参数：供视觉层渲染与 v0.1 一致的光滑无锯齿海岸、河道与阶梯等高线山丘 */
  features: {
    coastBaseX: number;
    riverBaseX: number;
    riverAmp: number;
    riverPhase: number;
    hillCx: number;
    hillCz: number;
  };
}

/** 聚合家庭群组（TAZ/片区级唯一人口与需求权威来源） */
export interface HouseholdCohort {
  districtId: string;
  population: number;
  employed: number;
  incomeTier: 'low' | 'mid' | 'high';
  educationLevel: number; // 0~1
  housingDemand: number;
}

/** 完整演化存档结构（IndexedDB 静默存档 + JSON 导出共用） */
export interface SaveFileV1 {
  schemaVersion: number;
  savedAt: string;
  seed: number;
  prngState: [number, number, number, number];
  mapSize: number;
  edgeBufferCells: number;
  tick: number;
  treasury: number;
  monthlyNet: number;
  counters: {
    node: number;
    edge: number;
    district: number;
    building: number;
    event: number;
    transitLine?: number;
    station?: number;
  };
  roadNodes: RoadNodeItem[];
  roadEdges: Array<{
    id: string;
    name: string;
    fromNodeId: string;
    toNodeId: string;
    tier: RoadTier;
    controlPoint?: [number, number];
    isBridge: boolean;
    isTunnel: boolean;
    hasBusLane: boolean;
    flow: number;
    vcRatio: number;
    delayFactor: number;
  }>;
  transitLines?: Array<{
    id: string;
    name: string;
    mode: 'metro' | 'bus';
    color: string;
    stationIds: string[];
    isLoop: boolean;
    manualVehicleDelta: number;
  }>;
  transitStations?: Array<{
    id: string;
    name: string;
    mode: 'metro' | 'bus';
    x: number;
    z: number;
  }>;
  districts: DistrictSnapshot[];
  buildings: BuildingRenderItem[];
  cohorts: HouseholdCohort[];
  recentEvents: SimulationEvent[];
  eventCooldowns: Record<string, number>;
}

/** 主线程只读渲染快照 */
export interface RenderSnapshot {
  schemaVersion: number;
  tick: number;
  simDateLabel: string;
  mapSize: number;
  edgeBufferCells: number;
  terrain: TerrainSnapshot;
  stats: CityStats;
  roadNodes: RoadNodeItem[];
  districts: DistrictSnapshot[];
  buildings: BuildingRenderItem[];
  roads: RoadSegmentRenderItem[];
  transitLines: TransitLineRenderItem[];
  recentEvents: SimulationEvent[];
}

export interface DistrictOverlapInfo {
  hasOverlap: boolean;
  existingDistrictId?: string;
  existingDistrictName?: string;
  allCells: number[];
  nonOverlapCells: number[];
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
      name?: string;
      cells: number[];
      targetRatios: ZoneRatioMap;
      density: DensityLevel;
    }
  | {
      type: 'MERGE_DISTRICT';
      targetDistrictId: string;
      cells: number[];
    }
  | {
      type: 'SET_DISTRICT_BOUNDS';
      districtId: string;
      bounds: [number, number, number, number]; // [minX, minZ, maxX, maxZ]
      moveOffset?: [number, number]; // [dx, dz] 整体平移时同步移动原建筑
    }
  | {
      type: 'DELETE_DISTRICT';
      districtId: string;
    }
  | {
      type: 'BUILD_ROAD';
      from: [number, number];
      to: [number, number];
      controlPoint?: [number, number];
      tier: RoadTier;
    }
  | {
      type: 'UPGRADE_ROAD';
      edgeId: string;
      tier?: RoadTier;
      hasBusLane?: boolean;
    }
  | {
      type: 'SET_JUNCTION_TYPE';
      nodeId: string;
      junctionType: JunctionType;
    }
  | {
      type: 'CREATE_TRANSIT_LINE';
      mode: 'metro' | 'bus';
      name?: string;
    }
  | {
      type: 'DELETE_TRANSIT_LINE';
      lineId: string;
    }
  | {
      type: 'ADD_TRANSIT_STATION';
      mode: 'metro' | 'bus';
      lineId?: string;
      x: number;
      z: number;
      name?: string;
    }
  | {
      type: 'DELETE_TRANSIT_STATION';
      lineId: string;
      stationId: string;
    }
  | {
      type: 'ADJUST_TRANSIT_VEHICLES';
      lineId: string;
      delta: number;
    }
  | {
      type: 'DEMOLISH_AT';
      x: number;
      z: number;
    }
  | { type: 'UNDO' }
  | { type: 'NEW_MAP'; seed: number }
  | { type: 'LOAD_SAVE'; save: SaveFileV1 }
  | { type: 'SET_SPEED'; speed: SimSpeed };
