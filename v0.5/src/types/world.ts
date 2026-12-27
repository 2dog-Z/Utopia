export const WORLD_SCHEMA_VERSION = 5;

export type CityTier = 1 | 2 | 3 | 4;

export type ZoneCategory = 'residential' | 'commercial' | 'office' | 'industrial' | 'greenery';
export type DensityLevel = 'low' | 'high';
export type EvolutionFreedom = 'free' | 'bounded' | 'locked';
export type BuildingLifecycle = 'constructing' | 'active' | 'vacant' | 'upgrading';
export type RoadTier = 'local' | 'arterial' | 'expressway';
export type JunctionType = 'standard' | 'roundabout' | 'interchange';
export type OverlayMode = 'none' | 'traffic' | 'price' | 'industry' | 'education' | 'noise';
export type AtmospherePreset = 'morning' | 'noon' | 'dusk' | 'sunset' | 'blueHour' | 'night';
export type QualityPreset = 'high' | 'eco';
export type ViewMode = '2d' | '3d';
export type ToolMode = 'select' | 'road' | 'district' | 'landmark' | 'rail' | 'metro' | 'bus' | 'demolish';
export type RailSubMode = 'track' | 'passenger' | 'freight';
export type LandmarkKind = 'university' | 'park';
export type SimSpeed = 0 | 0.5 | 1 | 2 | 4;

export interface ZoneRatioMap {
  residential: number;
  commercial: number;
  office: number;
  industrial: number;
  greenery: number;
}

export type SupplyDemandStatus = 'high_demand' | 'demand' | 'balanced' | 'surplus' | 'high_surplus';

export interface SupplyDemandRow {
  key: 'housing' | 'commercial' | 'office' | 'industrial';
  label: string;
  supply: number;
  demand: number;
  unit: string;
  status: SupplyDemandStatus;
  statusLabel: string;
}

export interface CityHistoryPoint {
  monthLabel: string;
  population: number;
  jobs: number;
  avgPrice: number;
  avgCommuteMin: number;
  transitShare: number;
  monthlyNet: number;
}

export interface DistrictHistoryPoint {
  monthLabel: string;
  population: number;
  jobs: number;
  avgPrice: number;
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
  housingCapacity?: number;
  jobs: number;
  employed: number;
  hasAutoSchool: boolean;
  growthReadyTick: number; // 新建片区等待若干 Tick 后再分批陆续生长建筑
  dominantIndustries: Array<{ label: string; share: number }>;
  history?: DistrictHistoryPoint[];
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
  | 'factory_urban'
  | 'factory_light'
  | 'factory_heavy'
  | 'university';

export type IndustryId =
  | 'high_tech_it'
  | 'biotech'
  | 'precision_machinery'
  | 'clean_energy'
  | 'basic_mfg'
  | 'logistics'
  | 'finance'
  | 'software_rd'
  | 'creative_design'
  | 'consulting'
  | 'hq_corp'
  | 'research_inst'
  | 'luxury_retail'
  | 'specialty_dining'
  | 'trendy_culture'
  | 'daily_retail'
  | 'tourism_hotel'
  | 'night_market';

export interface BuildingRenderItem {
  id: string;
  name?: string; // v0.4.1 建筑专属个性化名称（向下兼容旧存档）
  industryId?: IndustryId; // v0.4.2 非住宅建筑细分行业 ID（向下兼容旧存档）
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
  /** v0.4.1 轻量建筑生命周期字段（向下兼容 v3 存档，缺省视为 0） */
  ageMonths?: number;
  vacantMonths?: number;
  cooldownUntilTick?: number;
  statusReason?: string;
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

export interface RailNodeItem {
  id: string;
  x: number;
  z: number;
  isExternal?: boolean;
}

export interface RailSegmentRenderItem {
  id: string;
  name: string;
  points: Array<[number, number, number]>;
  controlPoint?: [number, number];
  isBridge: boolean;
  isTunnel: boolean;
  connectedToExternal: boolean;
  trafficLoad: number; // 0~1
}

export interface RailStationItem {
  id: string;
  name: string;
  kind: 'passenger' | 'freight';
  x: number;
  z: number;
  baseY: number;
  rotation: number;
  connectedToExternal: boolean;
  dailyPassengers: number;
  dailyFreightTons: number;
  servedDistrictCount: number;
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

export interface LandmarkItem {
  id: string;
  kind: LandmarkKind;
  name: string;
  x: number;
  z: number;
  baseY: number;
  radius: number;
  level: number; // 1~4（特色大学随周边活力自动缓慢升级）
  ageMonths: number;
  rotation?: number; // 弧度（支持 90° 单击与自由拖动旋转）
}

export interface PocketParkItem {
  id: string;
  districtId: string;
  x: number;
  z: number;
  baseY: number;
  w: number;
  d: number;
  treeCount: number;
}

export interface SimulationEvent {
  id: string;
  tick: number;
  monthLabel: string;
  severity: 'positive' | 'info' | 'warning' | 'alert';
  tag: string;
  message: string;
  count?: number; // v0.4.3 相似事件时间窗聚合计数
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

export interface RoadFlowSource {
  fromLabel: string;
  toLabel: string;
  volume: number;
  share: number;
  kind: 'commute' | 'external' | 'through' | 'local';
  fromDistrictId?: string;
  toDistrictId?: string;
}

export interface InspectorData {
  kind: 'district' | 'building' | 'road' | 'station' | 'junction' | 'landmark' | 'railStation';
  id: string;
  title: string;
  subtitle: string;
  /** v0.5.2-ftue 三段式直白诊断（当前状态 → 实际原因 → 可选解决方向） */
  statusSummary?: {
    status: string;
    reason: string;
    suggestion: string;
    tone: 'positive' | 'info' | 'warning';
  };
  metrics: Array<{ label: string; value: string; trend?: 'up' | 'down' | 'flat' }>;
  factors: InspectorFactor[];
  districtDetails?: DistrictSnapshot;
  roadDetails?: {
    id: string;
    tier: RoadTier;
    hasBusLane: boolean;
    isCurved: boolean;
    flow: number;
    capacity: number;
    flowSources: RoadFlowSource[];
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
  railStationDetails?: {
    id: string;
    kind: 'passenger' | 'freight';
    connectedToExternal: boolean;
    dailyPassengers: number;
    dailyFreightTons: number;
    servedDistrictCount: number;
  };
  buildingDetails?: {
    id: string;
    name: string;
    districtId: string;
    districtName: string;
    category: Exclude<ZoneCategory, 'greenery'>;
    archetype: BuildingArchetype;
    archetypeLabel: string;
    industryId?: IndustryId;
    industryLabel?: string;
    industryTagline?: string;
    lifecycle: BuildingLifecycle;
    ageMonths: number;
    vacantMonths: number;
    capacity: number;
    occupied: number;
    statusReason: string;
  };
  landmarkDetails?: {
    id: string;
    kind: LandmarkKind;
    name: string;
    level: number;
    radius: number;
    servedDistrictCount: number;
    ageMonths: number;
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

export interface TerrainIsland {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  name: string;
}

export interface TerrainSnapshot {
  seed: number;
  mapSize: number;
  edgeBufferCells: number;
  elevation: Float32Array; // mapSize * mapSize
  water: Uint8Array; // 0=land, 1=river, 2=sea
  parks: ParkPatch[];
  /** 连续几何参数：供视觉层渲染与 v0.1 一致的光滑无锯齿海岸、河道、阶梯山丘与西海离岸岛屿 */
  features: {
    coastBaseX: number;
    riverBaseX: number;
    riverAmp: number;
    riverPhase: number;
    hillCx: number;
    hillCz: number;
    islands?: TerrainIsland[];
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
  cityName?: string;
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
  railNodes?: RailNodeItem[];
  railEdges?: Array<{
    id: string;
    name: string;
    fromNodeId: string;
    toNodeId: string;
    controlPoint?: [number, number];
    isBridge: boolean;
    isTunnel: boolean;
  }>;
  railStations?: RailStationItem[];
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
  landmarks?: LandmarkItem[];
  pocketParks?: PocketParkItem[];
  cohorts: HouseholdCohort[];
  recentEvents: SimulationEvent[];
  eventCooldowns: Record<string, number>;
  cityHistory?: CityHistoryPoint[];
}

/** 主线程只读渲染快照 */
export interface RenderSnapshot {
  schemaVersion: number;
  tick: number;
  simDateLabel: string;
  mapSize: number;
  cityTier: CityTier;
  /** 中性无分值城市气质名片（平等鼓励精致小镇与多中心都市） */
  cityCharacterTag: string;
  terrainVersion: number;
  /** Worker 优化标记：若为 true 表示本帧省略了静态 elevation/water 数组，由主线程从缓存回填 */
  terrainStaticOmitted?: boolean;
  edgeBufferCells: number;
  terrain: TerrainSnapshot;
  stats: CityStats;
  citySupplyDemand: SupplyDemandRow[];
  cityHistory: CityHistoryPoint[];
  roadNodes: RoadNodeItem[];
  districts: DistrictSnapshot[];
  buildings: BuildingRenderItem[];
  landmarks: LandmarkItem[];
  pocketParks: PocketParkItem[];
  roads: RoadSegmentRenderItem[];
  railNodes: RailNodeItem[];
  railSegments: RailSegmentRenderItem[];
  railStations: RailStationItem[];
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
      type: 'CONNECT_TRANSIT_SEGMENT';
      mode: 'metro' | 'bus';
      from: [number, number];
      to: [number, number];
      lineId?: string;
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
      type: 'PLACE_LANDMARK';
      kind: LandmarkKind;
      x: number;
      z: number;
      name?: string;
    }
  | {
      type: 'MOVE_LANDMARK';
      landmarkId: string;
      x: number;
      z: number;
      rotation?: number;
    }
  | {
      type: 'MOVE_BUILDING';
      buildingId: string;
      x: number;
      z: number;
      rotation?: number;
    }
  | {
      type: 'DELETE_LANDMARK';
      landmarkId: string;
    }
  | {
      type: 'BUILD_RAIL';
      from: [number, number];
      to: [number, number];
      controlPoint?: [number, number];
    }
  | {
      type: 'PLACE_RAIL_STATION';
      kind: 'passenger' | 'freight';
      x: number;
      z: number;
      name?: string;
    }
  | {
      type: 'DELETE_RAIL_STATION';
      stationId: string;
    }
  | {
      type: 'DEMOLISH_AT';
      x: number;
      z: number;
      stationId?: string;
      landmarkId?: string;
      railStationId?: string;
    }
  | {
      type: 'RENAME_ENTITY';
      kind: 'city' | 'district' | 'building' | 'road' | 'landmark' | 'transitLine' | 'railStation';
      id?: string;
      name: string;
    }
  | { type: 'EXPAND_MAP'; forceSandbox?: boolean }
  | { type: 'UNDO' }
  | { type: 'NEW_MAP'; seed: number }
  | { type: 'LOAD_SAVE'; save: SaveFileV1 }
  | { type: 'SET_SPEED'; speed: SimSpeed };
