import { ARCHETYPE_SPECS, BALANCE, CITY_TIERS, getCityTierForSize } from '../config/balance';
import {
  INDUSTRY_SPECS,
  pickIndustryForDistrict,
  type DistrictIndustryContext,
} from '../config/industries';
import {
  WORLD_SCHEMA_VERSION,
  type BuildingArchetype,
  type BuildingRenderItem,
  type CityHistoryPoint,
  type DensityLevel,
  type DistrictHistoryPoint,
  type DistrictOverlapInfo,
  type DistrictSnapshot,
  type HouseholdCohort,
  type InspectorData,
  type JunctionType,
  type LandmarkItem,
  type LandmarkKind,
  type PlayerCommand,
  type PocketParkItem,
  type RailNodeItem,
  type RailSegmentRenderItem,
  type RailStationItem,
  type RenderSnapshot,
  type RoadNodeItem,
  type RoadSegmentRenderItem,
  type RoadTier,
  type SaveFileV1,
  type SimSpeed,
  type SimulationEvent,
  type SupplyDemandRow,
  type SupplyDemandStatus,
  type TerrainSnapshot,
  type TransitLineRenderItem,
  type TransitStationItem,
  type ZoneCategory,
  type ZoneRatioMap,
} from '../types/world';
import { generateBuildingName } from './buildingNames';
import {
  buildOctilinearPath,
  evalQuadBezier,
  intersectCurves,
  projectPointToCurve,
  quadBezierLength,
  sampleQuadBezier,
  splitQuadBezier,
  type Pt2,
} from './curveMath';
import { SeededPRNG } from './prng';
import {
  generateTerrain,
  gridToWorld,
  isInsideBuildableArea,
  pickDistrictName,
  pickRoadName,
  worldToGrid,
} from './TerrainGenerator';
import {
  assignTrafficFlows,
  edgeBaseTime,
  edgeCapacityForTier,
  runSingleSourceDijkstra,
  type GraphEdge,
  type ODRequest,
  type TransitLineInput,
} from './TrafficRouter';

interface InternalEdge {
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
  autoDistrictId?: string; // 标记由片区自动生长的社区支路
}

interface InternalRailEdge {
  id: string;
  name: string;
  fromNodeId: string;
  toNodeId: string;
  controlPoint?: [number, number];
  isBridge: boolean;
  isTunnel: boolean;
}

interface InternalStation {
  id: string;
  name: string;
  mode: 'metro' | 'bus';
  x: number;
  z: number;
}

interface InternalTransitLine {
  id: string;
  name: string;
  mode: 'metro' | 'bus';
  color: string;
  stationIds: string[];
  isLoop: boolean;
  manualVehicleDelta: number;
  ridership: number;
  capacity: number;
  ridershipLoad: number;
  trainCount: number;
  waitTimeMin: number;
  status: 'smooth' | 'busy' | 'crowded';
}

const DISTRICT_COLORS = ['#EBD9C5', '#D6E2EC', '#D8E5D7', '#E8DFD1', '#DCE0E3', '#E4DAE8'];

function distPointToSeg2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/**
 * 纯 TypeScript 后台仿真核心（零 DOM 依赖，可同步运行于 Web Worker 与 Vitest）
 * 严格落实 v2.4 共识：
 * - TAZ 聚合家庭群组权威边界
 * - 快/中/慢 3 档多频率时钟
 * - K=2 差异路径 Logit+BPR 分流
 * - 修正版两场价格 + JobPower（实际在岗 + 0.5 × 真实招聘空缺）
 * - 暂停态严格 Ctrl+Z 撤销边界与完整演化 JSON 存档
 */
export class SimulationEngine {
  private seed: number;
  private rng: SeededPRNG;
  private mapSize: number;
  private edgeBufferCells: number;
  private terrain: TerrainSnapshot;
  private terrainVersion = 1;
  private customCityName: string | null = null;
  private districtGrid: Int16Array;

  private tick = 0;
  private speed: SimSpeed = 1;
  private treasury = 1200;
  private monthlyNet = 18;
  private avgCommuteMin = 16.5;
  private transitShare = 0;

  private counters = {
    node: 1,
    edge: 1,
    district: 1,
    building: 1,
    event: 1,
    transitLine: 1,
    station: 1,
    landmark: 1,
    pocketPark: 1,
    railNode: 1,
    railEdge: 1,
    railStation: 1,
  };
  private roadNodes: RoadNodeItem[] = [];
  private roadEdges: InternalEdge[] = [];
  private railNodes: RailNodeItem[] = [];
  private railEdges: InternalRailEdge[] = [];
  private railStations: RailStationItem[] = [];
  private transitStations: InternalStation[] = [];
  private transitLines: InternalTransitLine[] = [];
  private districts: DistrictSnapshot[] = [];
  private buildings: BuildingRenderItem[] = [];
  private landmarks: LandmarkItem[] = [];
  private pocketParks: PocketParkItem[] = [];
  private cohorts: HouseholdCohort[] = [];
  private recentEvents: SimulationEvent[] = [];
  private eventCooldowns: Record<string, number> = {};
  private cityHistory: CityHistoryPoint[] = [];
  private districtHistory = new Map<string, DistrictHistoryPoint[]>();
  /** 每条道路的实时车流起讫点构成（仅内存维护，供道路诊断卡定位拥堵原因） */
  private roadFlowBreakdown = new Map<string, import('../types/world').RoadFlowSource[]>();

  /** 严格限定于暂停态的撤销栈，恢复仿真运行推进 Tick 后立即清空 */
  private undoStack: SaveFileV1[] = [];

  constructor(seed = 20260401, mapSize: number = BALANCE.map.defaultSize, edgeBufferCells: number = BALANCE.map.edgeBufferCells) {
    this.seed = seed;
    this.rng = new SeededPRNG(seed);
    this.mapSize = mapSize;
    this.edgeBufferCells = edgeBufferCells;
    this.terrain = generateTerrain(seed, mapSize, edgeBufferCells);
    this.districtGrid = new Int16Array(mapSize * mapSize);
    this.bootstrapInitialSettlement();
  }

  private simDateLabel(tick = this.tick): string {
    const totalMonths = Math.floor(tick / 6);
    const year = Math.floor(totalMonths / 12) + 1;
    const month = (totalMonths % 12) + 1;
    return `第 ${year} 年 · ${String(month).padStart(2, '0')} 月`;
  }

  /** 开局零冷启动：1 条跨河外部主干道 + 1 个微型初始聚落 */
  private bootstrapInitialSettlement(): void {
    const half = this.mapSize / 2;
    // 主干道贯穿东西边界（自动跨河架桥）
    this.addRoadSegment([-half + 2, -2], [half - 2, -2], 'arterial', '星河大道');
    // 南北支干道
    this.addRoadSegment([3, -16], [3, 14], 'arterial', '云溪大道');

    // 在河东主干道旁生成初始微型聚落（星河渡口）
    const starterCells: number[] = [];
    for (let wz = -8; wz <= 3; wz++) {
      for (let wx = 4; wx <= 11; wx++) {
        const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
        if (this.isCellZoneable(gx, gz)) {
          starterCells.push(gz * this.mapSize + gx);
        }
      }
    }

    if (starterCells.length > 0) {
      this.createDistrictInternal(
        '星河渡口',
        starterCells,
        { residential: 0.65, commercial: 0.2, office: 0.05, industrial: 0.0, greenery: 0.1 },
        'low',
        true,
      );
    }

    this.pushEvent(
      'positive',
      '城市启航',
      '星河渡口已接入外部主干道，你可以继续画路或划定新片区，观察小镇自主生长',
      { x: 6, z: -2, inspectKind: 'district', inspectId: this.districts[0]?.id },
    );

    // 跑一次中频初始化数据
    this.runMediumStep();
  }

  private isCellZoneable(gx: number, gz: number): boolean {
    if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) return false;
    const idx = gz * this.mapSize + gx;
    return this.terrain.water[idx] === 0;
  }

  /** 检测涂抹格子与已有片区的重合情况（细网格集合运算，零几何裂缝） */
  public checkDistrictOverlap(rawCells: number[]): DistrictOverlapInfo {
    const validCells = Array.from(new Set(rawCells)).filter((idx) => {
      const gx = idx % this.mapSize;
      const gz = Math.floor(idx / this.mapSize);
      return this.isCellZoneable(gx, gz);
    });

    const overlapCounts = new Map<number, number>();
    const nonOverlapCells: number[] = [];

    for (const idx of validCells) {
      const ownerNum = this.districtGrid[idx];
      if (ownerNum > 0) {
        overlapCounts.set(ownerNum, (overlapCounts.get(ownerNum) ?? 0) + 1);
      } else {
        nonOverlapCells.push(idx);
      }
    }

    if (overlapCounts.size === 0) {
      return { hasOverlap: false, allCells: validCells, nonOverlapCells };
    }

    let topNumId = -1;
    let topCount = -1;
    for (const [numId, count] of overlapCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        topNumId = numId;
      }
    }
    const existing = this.districts.find((d) => d.numId === topNumId);
    return {
      hasOverlap: Boolean(existing),
      existingDistrictId: existing?.id,
      existingDistrictName: existing?.name,
      allCells: validCells,
      nonOverlapCells,
    };
  }

  private pushUndoSnapshot(): void {
    if (this.speed !== 0) return;
    this.undoStack.push(this.exportSave());
    if (this.undoStack.length > 20) this.undoStack.shift();
  }

  public dispatch(cmd: PlayerCommand): void {
    switch (cmd.type) {
      case 'SET_SPEED':
        this.speed = cmd.speed;
        break;
      case 'UNDO': {
        if (this.speed !== 0 || this.undoStack.length === 0) return;
        const prev = this.undoStack.pop()!;
        this.loadSave(prev, false);
        break;
      }
      case 'NEW_MAP': {
        this.resetWithSeed(cmd.seed);
        break;
      }
      case 'LOAD_SAVE': {
        this.loadSave(cmd.save, true);
        break;
      }
      case 'BUILD_ROAD': {
        this.pushUndoSnapshot();
        this.addRoadSegment(cmd.from, cmd.to, cmd.tier, undefined, undefined, cmd.controlPoint);
        this.runFastStep();
        break;
      }
      case 'UPGRADE_ROAD': {
        this.pushUndoSnapshot();
        this.upgradeRoadInPlace(cmd.edgeId, cmd.tier, cmd.hasBusLane);
        this.runFastStep();
        break;
      }
      case 'SET_JUNCTION_TYPE': {
        this.pushUndoSnapshot();
        this.setJunctionType(cmd.nodeId, cmd.junctionType);
        this.runFastStep();
        break;
      }
      case 'CREATE_TRANSIT_LINE': {
        this.pushUndoSnapshot();
        this.createTransitLine(cmd.mode, cmd.name);
        break;
      }
      case 'DELETE_TRANSIT_LINE': {
        this.pushUndoSnapshot();
        this.deleteTransitLine(cmd.lineId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'CONNECT_TRANSIT_SEGMENT': {
        this.pushUndoSnapshot();
        this.connectTransitSegment(cmd.mode, cmd.from, cmd.to, cmd.lineId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'ADD_TRANSIT_STATION': {
        this.pushUndoSnapshot();
        this.addTransitStation(cmd.mode, cmd.x, cmd.z, cmd.lineId, cmd.name);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'DELETE_TRANSIT_STATION': {
        this.pushUndoSnapshot();
        this.deleteTransitStation(cmd.lineId, cmd.stationId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'ADJUST_TRANSIT_VEHICLES': {
        const line = this.transitLines.find((l) => l.id === cmd.lineId);
        if (line) {
          line.manualVehicleDelta = Math.max(-5, Math.min(6, line.manualVehicleDelta + cmd.delta));
          this.runFastStep();
        }
        break;
      }
      case 'PLACE_LANDMARK': {
        this.pushUndoSnapshot();
        this.placeLandmark(cmd.kind, cmd.x, cmd.z, cmd.name);
        this.runMediumStep();
        break;
      }
      case 'MOVE_LANDMARK': {
        this.pushUndoSnapshot();
        this.moveLandmark(cmd.landmarkId, cmd.x, cmd.z, cmd.rotation);
        this.runMediumStep();
        break;
      }
      case 'MOVE_BUILDING': {
        this.pushUndoSnapshot();
        this.moveBuilding(cmd.buildingId, cmd.x, cmd.z, cmd.rotation);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'DELETE_LANDMARK': {
        this.pushUndoSnapshot();
        this.deleteLandmark(cmd.landmarkId);
        this.runMediumStep();
        break;
      }
      case 'DEMOLISH_AT': {
        this.pushUndoSnapshot();
        this.demolishAt(cmd.x, cmd.z, cmd.stationId, cmd.landmarkId, cmd.railStationId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'BUILD_RAIL': {
        this.pushUndoSnapshot();
        this.buildRailSegment(cmd.from, cmd.to, cmd.controlPoint);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'PLACE_RAIL_STATION': {
        this.pushUndoSnapshot();
        this.placeRailStation(cmd.kind, cmd.x, cmd.z, cmd.name);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'DELETE_RAIL_STATION': {
        this.pushUndoSnapshot();
        this.deleteRailStation(cmd.stationId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'EXPAND_MAP': {
        this.pushUndoSnapshot();
        this.expandMap(cmd.forceSandbox);
        break;
      }
      case 'RENAME_ENTITY': {
        const trimmed = cmd.name.trim().slice(0, 24);
        if (!trimmed) break;
        if (cmd.kind === 'city') {
          this.customCityName = trimmed;
        } else if (cmd.kind === 'district' && cmd.id) {
          const d = this.districts.find((item) => item.id === cmd.id);
          if (d) d.name = trimmed;
        } else if (cmd.kind === 'building' && cmd.id) {
          const b = this.buildings.find((item) => item.id === cmd.id);
          if (b) b.name = trimmed;
        } else if (cmd.kind === 'road' && cmd.id) {
          const r = this.roadEdges.find((item) => item.id === cmd.id);
          if (r) r.name = trimmed;
        } else if (cmd.kind === 'landmark' && cmd.id) {
          const lm = this.landmarks.find((item) => item.id === cmd.id);
          if (lm) lm.name = trimmed;
        } else if (cmd.kind === 'transitLine' && cmd.id) {
          const line = this.transitLines.find((item) => item.id === cmd.id);
          if (line) line.name = trimmed;
        } else if (cmd.kind === 'railStation' && cmd.id) {
          const st = this.railStations.find((item) => item.id === cmd.id);
          if (st) st.name = trimmed;
        }
        break;
      }
      case 'CREATE_DISTRICT': {
        this.pushUndoSnapshot();
        // 严格过滤掉已被占用的格子（实现贴边裁切零重叠）
        const cleanCells = cmd.cells.filter((idx) => {
          const gx = idx % this.mapSize;
          const gz = Math.floor(idx / this.mapSize);
          return this.isCellZoneable(gx, gz) && this.districtGrid[idx] === 0;
        });
        if (cleanCells.length >= 4) {
          this.createDistrictInternal(
            cmd.name ?? pickDistrictName(this.districts.length),
            cleanCells,
            cmd.targetRatios,
            cmd.density,
            false,
          );
          this.runMediumStep();
        }
        break;
      }
      case 'MERGE_DISTRICT': {
        this.pushUndoSnapshot();
        this.mergeDistrictInternal(cmd.targetDistrictId, cmd.cells);
        this.runMediumStep();
        break;
      }
      case 'SET_DISTRICT_BOUNDS': {
        this.pushUndoSnapshot();
        this.setDistrictBoundsInternal(cmd.districtId, cmd.bounds);
        this.runMediumStep();
        break;
      }
      case 'DELETE_DISTRICT': {
        this.pushUndoSnapshot();
        this.deleteDistrictInternal(cmd.districtId);
        this.runFastStep();
        this.runMediumStep();
        break;
      }
      case 'UPDATE_DISTRICT': {
        this.pushUndoSnapshot();
        const d = this.districts.find((item) => item.id === cmd.districtId);
        if (d) {
          d.targetRatios = { ...cmd.targetRatios };
          d.density = cmd.density;
          d.freedom = cmd.freedom;
          d.policies = [...cmd.policies];
          // 若片区刚创建且尚未开始生长，应用配置后给一个短暂等待窗口再陆续生长
          if (this.buildings.filter((b) => b.districtId === d.id).length === 0) {
            d.growthReadyTick = this.tick + 3;
          }
          this.pushEvent('info', '规划调整', `已更新「${d.name}」功能比例，建筑将陆续生长演进`, {
            x: d.center[0],
            z: d.center[1],
            inspectKind: 'district',
            inspectId: d.id,
          });
        }
        break;
      }
    }
  }

  private resetWithSeed(seed: number): void {
    this.seed = seed;
    this.customCityName = null;
    this.rng = new SeededPRNG(seed);
    this.mapSize = BALANCE.map.defaultSize;
    this.terrain = generateTerrain(seed, this.mapSize, this.edgeBufferCells);
    this.terrainVersion++;
    this.districtGrid = new Int16Array(this.mapSize * this.mapSize);
    this.tick = 0;
    this.treasury = 1200;
    this.monthlyNet = 18;
    this.transitShare = 0;
    this.counters = {
      node: 1,
      edge: 1,
      district: 1,
      building: 1,
      event: 1,
      transitLine: 1,
      station: 1,
      landmark: 1,
      pocketPark: 1,
      railNode: 1,
      railEdge: 1,
      railStation: 1,
    };
    this.roadNodes = [];
    this.roadEdges = [];
    this.railNodes = [];
    this.railEdges = [];
    this.railStations = [];
    this.transitStations = [];
    this.transitLines = [];
    this.districts = [];
    this.buildings = [];
    this.landmarks = [];
    this.pocketParks = [];
    this.cohorts = [];
    this.recentEvents = [];
    this.eventCooldowns = {};
    this.cityHistory = [];
    this.districtHistory.clear();
    this.undoStack = [];
    this.bootstrapInitialSettlement();
  }

  /**
   * v0.5.1 四级渐进扩图（小镇 64 → 县城 96 → 城市 128 → 大都会 160）：
   * - 固定世界中心原点 (0,0)，老城全部坐标 100% 零变动；
   * - 按中心偏移无损重映射 districtGrid 与 d.cells；
   * - 自动将旧边界外部出入口沿原方向延伸至新边界，保证扩图瞬间零断网、零断流。
   */
  private expandMap(forceSandbox = false): void {
    const curTier = getCityTierForSize(this.mapSize);
    if (curTier >= 4) return;
    const nextSpec = CITY_TIERS[curTier];
    if (!nextSpec) return;

    const totalPop = this.districts.reduce((s, d) => s + d.population, 0);
    const totalJobs = this.districts.reduce((s, d) => s + d.jobs, 0);
    if (!forceSandbox && totalPop < nextSpec.unlockPop && totalJobs < nextSpec.unlockJobs) {
      this.pushEvent(
        'info',
        '尚未达标',
        `升格至「${nextSpec.name}（${nextSpec.mapSize}×${nextSpec.mapSize}）」需常住人口 ≥ ${nextSpec.unlockPop.toLocaleString()} 或岗位 ≥ ${nextSpec.unlockJobs.toLocaleString()}`,
      );
      return;
    }

    const oldSize = this.mapSize;
    const newSize = nextSpec.mapSize;
    const offset = Math.floor((newSize - oldSize) / 2);

    this.mapSize = newSize;
    this.terrain = generateTerrain(this.seed, newSize, this.edgeBufferCells, this.terrain);
    this.terrainVersion++;

    const nextGrid = new Int16Array(newSize * newSize);
    for (const d of this.districts) {
      d.cells = d.cells.map((oldIdx) => {
        const ogx = oldIdx % oldSize;
        const ogz = Math.floor(oldIdx / oldSize);
        const newIdx = (ogz + offset) * newSize + (ogx + offset);
        nextGrid[newIdx] = d.numId;
        return newIdx;
      });
    }
    this.districtGrid = nextGrid;

    // 自动外推所有旧外部通道至新地图边界，避免扩图后老城断网
    const oldExternalNodes = this.roadNodes.filter((n) => n.isExternal);
    const newHalf = newSize / 2 - 2;
    for (const ext of oldExternalNodes) {
      ext.isExternal = false;
      const extendX = Math.abs(ext.x) >= Math.abs(ext.z);
      const tx = extendX ? (ext.x >= 0 ? newHalf : -newHalf) : ext.x;
      const tz = extendX ? ext.z : ext.z >= 0 ? newHalf : -newHalf;
      this.addRoadSegment([ext.x, ext.z], [tx, tz], 'arterial', '外环联络大道');
      // 确保新边界终点标记为外部世界出入口
      let bestNode: RoadNodeItem | null = null;
      let bestDist = 2.5;
      for (const n of this.roadNodes) {
        const dist = Math.hypot(n.x - tx, n.z - tz);
        if (dist < bestDist) {
          bestDist = dist;
          bestNode = n;
        }
      }
      if (bestNode) bestNode.isExternal = true;
    }

    // 同步外推所有外部国铁接驳口至新边界，保持城际客运与工业货运不断线
    const oldExtRailNodes = this.railNodes.filter((n) => n.isExternal);
    for (const extR of oldExtRailNodes) {
      extR.isExternal = false;
      const extendX = Math.abs(extR.x) >= Math.abs(extR.z);
      const tx = extendX ? (extR.x >= 0 ? newHalf : -newHalf) : extR.x;
      const tz = extendX ? extR.z : extR.z >= 0 ? newHalf : -newHalf;
      this.buildRailSegment([extR.x, extR.z], [tx, tz]);
      let bestRN: RailNodeItem | null = null;
      let bestRD = 2.5;
      for (const n of this.railNodes) {
        const d = Math.hypot(n.x - tx, n.z - tz);
        if (d < bestRD) {
          bestRD = d;
          bestRN = n;
        }
      }
      if (bestRN) bestRN.isExternal = true;
    }

    this.runFastStep();
    this.runMediumStep();

    const islandNote =
      newSize === 96
        ? '，西侧海域显现「西沙离岸岛」'
        : newSize === 128
          ? '，外海显现「望海列屿」与东南浅丘'
          : '，大都会全域已完全展开';
    this.pushEvent(
      'positive',
      '城市升格',
      `城市正式升格为「${nextSpec.name}（${newSize}×${newSize}）」，外部通道已自动延展至新边界${islandNote}`,
    );
  }

  private findOrCreateNode(x: number, z: number, snapRadius = 1.8): RoadNodeItem {
    // 1. 优先吸附已有路口节点
    let best: RoadNodeItem | null = null;
    let bestDist = snapRadius;
    for (const n of this.roadNodes) {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    if (best) return best;

    // 2. 若靠近已有道路（含二次贝塞尔曲线）中段，自动吸附至垂足并按 de Casteljau 无损分裂旧边
    let bestEdge: InternalEdge | null = null;
    let bestProj: { t: number; point: Pt2 } | null = null;
    let bestEdgeDist = snapRadius;

    for (const e of this.roadEdges) {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const proj = projectPointToCurve(x, z, [a.x, a.z], e.controlPoint, [b.x, b.z], 18);
      if (proj.t > 0.05 && proj.t < 0.95 && proj.dist < bestEdgeDist) {
        bestEdgeDist = proj.dist;
        bestEdge = e;
        bestProj = { t: proj.t, point: proj.point };
      }
    }

    const finalX = bestProj ? bestProj.point[0] : Math.round(x * 2) / 2;
    const finalZ = bestProj ? bestProj.point[1] : Math.round(z * 2) / 2;

    const half = this.mapSize / 2;
    const isExternal =
      Math.abs(finalX) >= half - this.edgeBufferCells || Math.abs(finalZ) >= half - this.edgeBufferCells;
    const node: RoadNodeItem = {
      id: `n_${this.counters.node++}`,
      x: finalX,
      z: finalZ,
      isExternal,
      junctionType: 'standard',
    };
    this.roadNodes.push(node);

    // 在垂足处按 de Casteljau 无损打断旧边（曲线与直线均精确分裂，且各子段独立重算桥隧）
    if (bestEdge && bestProj) {
      const origA = this.roadNodes.find((n) => n.id === bestEdge!.fromNodeId);
      const origB = this.roadNodes.find((n) => n.id === bestEdge!.toNodeId);
      const split =
        origA && origB
          ? splitQuadBezier([origA.x, origA.z], bestEdge.controlPoint, [origB.x, origB.z], bestProj.t)
          : { leftControl: undefined, rightControl: undefined };
      const t1 = origA
        ? this.evaluateEdgeTerrain(origA, node, bestEdge.tier, split.leftControl)
        : { isBridge: false, isTunnel: false };
      const t2 = origB
        ? this.evaluateEdgeTerrain(node, origB, bestEdge.tier, split.rightControl)
        : { isBridge: false, isTunnel: false };
      this.roadEdges = this.roadEdges.filter((e) => e.id !== bestEdge!.id);
      this.roadEdges.push(
        {
          ...bestEdge,
          id: `e_${this.counters.edge++}`,
          fromNodeId: bestEdge.fromNodeId,
          toNodeId: node.id,
          controlPoint: split.leftControl,
          ...t1,
        },
        {
          ...bestEdge,
          id: `e_${this.counters.edge++}`,
          fromNodeId: node.id,
          toNodeId: bestEdge.toNodeId,
          controlPoint: split.rightControl,
          ...t2,
        },
      );
    }

    return node;
  }

  /** 独立评估单条路段（支持曲线与直线）是否真正跨水架桥或穿山隧道 */
  private evaluateEdgeTerrain(
    a: RoadNodeItem,
    b: RoadNodeItem,
    tier: RoadTier,
    controlPoint?: Pt2,
  ): { isBridge: boolean; isTunnel: boolean } {
    const segLen = quadBezierLength([a.x, a.z], controlPoint, [b.x, b.z], 14);
    let isBridge = false;
    let highMountainSamples = 0;
    let maxMidElev = 0;

    const sampleElev = (wx: number, wz: number): { water: boolean; elev: number } => {
      const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
      if (gx < 0 || gx >= this.mapSize || gz < 0 || gz >= this.mapSize) return { water: false, elev: 0 };
      const idx = gz * this.mapSize + gx;
      return { water: this.terrain.water[idx] > 0, elev: this.terrain.elevation[idx] };
    };

    const startElev = sampleElev(a.x, a.z).elev;
    const endElev = sampleElev(b.x, b.z).elev;
    const elevThreshold = tier === 'expressway' ? 0.42 : 0.85;
    const steps = 16;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const [wx, wz] = evalQuadBezier([a.x, a.z], controlPoint, [b.x, b.z], t);
      const s = sampleElev(wx, wz);
      if (s.water) isBridge = true;
      if (s.elev >= elevThreshold) highMountainSamples++;
      if (s.elev > maxMidElev) maxMidElev = s.elev;
    }

    // 统一山丘规则：「上山则爬坡，直穿则打洞」
    // - 社区支路永不打隧道；
    // - 城市主干道：两端在低处且直穿 2~3 阶山体（>= 0.85）才打隧道，一端在山上则顺坡爬坡；
    // - 快速路：两端在平地且直穿 1~3 阶山体（>= 0.42）即逢山开洞。
    const isTunnel =
      tier !== 'local' &&
      segLen >= 5.0 &&
      highMountainSamples >= 3 &&
      maxMidElev - Math.max(startElev, endElev) >= 0.35;

    return { isBridge, isTunnel };
  }

  private addRoadSegment(
    from: [number, number],
    to: [number, number],
    tier: RoadTier,
    customName?: string,
    autoDistrictId?: string,
    rawControlPoint?: [number, number],
  ): void {
    const startNode = this.findOrCreateNode(from[0], from[1]);
    const endNode = this.findOrCreateNode(to[0], to[1]);
    if (startNode.id === endNode.id) return;

    // 若控制点过于贴近直线中线，则退化为干净的直线
    let controlPoint: Pt2 | undefined = rawControlPoint;
    if (controlPoint) {
      const dLine = distPointToSeg2D(controlPoint[0], controlPoint[1], startNode.x, startNode.z, endNode.x, endNode.z);
      if (dLine < 0.45) controlPoint = undefined;
    }

    // 避免同起止点的完全重复直线边
    if (!controlPoint) {
      const dup = this.roadEdges.some(
        (e) =>
          !e.controlPoint &&
          ((e.fromNodeId === startNode.id && e.toNodeId === endNode.id) ||
            (e.fromNodeId === endNode.id && e.toNodeId === startNode.id)),
      );
      if (dup) return;
    }

    // 检测与已有边（含曲线）的中段交叉并按 de Casteljau 无损打断
    const splitPoints: Array<{ t: number; node: RoadNodeItem }> = [];
    for (const edge of [...this.roadEdges]) {
      const a = this.roadNodes.find((n) => n.id === edge.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === edge.toNodeId);
      if (!a || !b) continue;
      if (
        a.id === startNode.id ||
        b.id === startNode.id ||
        a.id === endNode.id ||
        b.id === endNode.id
      ) {
        continue;
      }
      const hit = intersectCurves(
        [startNode.x, startNode.z],
        controlPoint,
        [endNode.x, endNode.z],
        [a.x, a.z],
        edge.controlPoint,
        [b.x, b.z],
      );
      if (hit) {
        const midNode = this.findOrCreateNode(hit.x, hit.z, 0.8);
        // 若 findOrCreateNode 尚未分裂该 edge，则手动按 tB 分裂
        if (this.roadEdges.some((e) => e.id === edge.id)) {
          const splitOld = splitQuadBezier([a.x, a.z], edge.controlPoint, [b.x, b.z], hit.tB);
          const t1 = this.evaluateEdgeTerrain(a, midNode, edge.tier, splitOld.leftControl);
          const t2 = this.evaluateEdgeTerrain(midNode, b, edge.tier, splitOld.rightControl);
          this.roadEdges = this.roadEdges.filter((e) => e.id !== edge.id);
          this.roadEdges.push(
            {
              ...edge,
              id: `e_${this.counters.edge++}`,
              fromNodeId: a.id,
              toNodeId: midNode.id,
              controlPoint: splitOld.leftControl,
              ...t1,
            },
            {
              ...edge,
              id: `e_${this.counters.edge++}`,
              fromNodeId: midNode.id,
              toNodeId: b.id,
              controlPoint: splitOld.rightControl,
              ...t2,
            },
          );
        }
        splitPoints.push({ t: hit.tA, node: midNode });
      }
    }

    splitPoints.sort((a, b) => a.t - b.t);
    const roadName = customName ?? pickRoadName(this.roadEdges.length);

    // 沿排序后的 t 值逐步用 de Casteljau 切分新曲线，保证每段子弧线精准贴合原轨迹
    let remStartNode = startNode;
    let remCtrl: Pt2 | undefined = controlPoint;
    let remTStart = 0;

    const pieces: Array<{ from: RoadNodeItem; to: RoadNodeItem; ctrl?: Pt2 }> = [];
    for (const sp of splitPoints) {
      if (sp.node.id === remStartNode.id) continue;
      const localT = Math.max(0.05, Math.min(0.95, (sp.t - remTStart) / Math.max(1e-4, 1 - remTStart)));
      const sub = splitQuadBezier([remStartNode.x, remStartNode.z], remCtrl, [endNode.x, endNode.z], localT);
      pieces.push({ from: remStartNode, to: sp.node, ctrl: sub.leftControl });
      remStartNode = sp.node;
      remCtrl = sub.rightControl;
      remTStart = sp.t;
    }
    if (remStartNode.id !== endNode.id) {
      pieces.push({ from: remStartNode, to: endNode, ctrl: remCtrl });
    }

    for (const piece of pieces) {
      const { isBridge, isTunnel } = this.evaluateEdgeTerrain(piece.from, piece.to, tier, piece.ctrl);
      this.roadEdges.push({
        id: `e_${this.counters.edge++}`,
        name: roadName,
        fromNodeId: piece.from.id,
        toNodeId: piece.to.id,
        tier,
        controlPoint: piece.ctrl,
        isBridge,
        isTunnel,
        hasBusLane: false,
        flow: 0,
        vcRatio: 0,
        delayFactor: 1,
        autoDistrictId,
      });
    }

    // 任意新道路修通时，自动清理红线范围内的冲突建筑，杜绝建筑压路
    this.buildings = this.buildings.filter((b) =>
      this.isClearOfRoads(b.x, b.z, Math.hypot(b.footprintW, b.footprintD)),
    );
  }

  /** 原位升级道路等级或开关公交专用道（严守原则：绝不拆除两侧已有建筑） */
  private upgradeRoadInPlace(edgeId: string, tier?: RoadTier, hasBusLane?: boolean): void {
    const edge = this.roadEdges.find((e) => e.id === edgeId);
    if (!edge) return;
    if (tier !== undefined) {
      edge.tier = tier;
      const a = this.roadNodes.find((n) => n.id === edge.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === edge.toNodeId);
      if (a && b) {
        const res = this.evaluateEdgeTerrain(a, b, edge.tier, edge.controlPoint);
        edge.isBridge = res.isBridge;
        edge.isTunnel = res.isTunnel;
      }
    }
    if (hasBusLane !== undefined) {
      edge.hasBusLane = hasBusLane;
    }
    const label =
      edge.tier === 'expressway' ? '快速路' : edge.tier === 'arterial' ? '城市主干道' : '社区支路';
    this.pushEvent(
      'positive',
      '原位升级',
      `「${edge.name}」已原位调整为${label}${edge.hasBusLane ? '（含公交专用道）' : ''}，沿街建筑完好保留`,
    );
  }

  /** 路口一键变形（普通路口 ↔ 环岛 ↔ 简易立交），提升节点通行容量，不拆房 */
  private setJunctionType(nodeId: string, junctionType: JunctionType): void {
    const node = this.roadNodes.find((n) => n.id === nodeId);
    if (!node) return;
    node.junctionType = junctionType;
    const label =
      junctionType === 'interchange' ? '简易立交' : junctionType === 'roundabout' ? '环岛' : '普通路口';
    this.pushEvent('positive', '路口优化', `路口已一键变形为「${label}」，周边通行容量提升`, {
      x: node.x,
      z: node.z,
      inspectKind: 'junction',
      inspectId: node.id,
    });
  }

  private createTransitLine(mode: 'metro' | 'bus', customName?: string): InternalTransitLine {
    const sameModeCount = this.transitLines.filter((l) => l.mode === mode).length;
    const palette = BALANCE.transitColors[mode];
    const color = palette[sameModeCount % palette.length];
    const name = customName ?? (mode === 'metro' ? `地铁 ${sameModeCount + 1} 号线` : `公交 ${sameModeCount + 1} 路`);
    const line: InternalTransitLine = {
      id: `line_${this.counters.transitLine++}`,
      name,
      mode,
      color,
      stationIds: [],
      isLoop: false,
      manualVehicleDelta: 0,
      ridership: 0,
      capacity: mode === 'metro' ? BALANCE.sim.metroVehicleCap : BALANCE.sim.busVehicleCap,
      ridershipLoad: 0,
      trainCount: 1,
      waitTimeMin: mode === 'metro' ? 4.5 : 7.0,
      status: 'smooth',
    };
    this.transitLines.push(line);
    return line;
  }

  private deleteTransitLine(lineId: string): void {
    const idx = this.transitLines.findIndex((l) => l.id === lineId);
    if (idx < 0) return;
    const [removed] = this.transitLines.splice(idx, 1);
    // 清理不再被任何线路引用的孤立站点
    const usedIds = new Set(this.transitLines.flatMap((l) => l.stationIds));
    this.transitStations = this.transitStations.filter((s) => usedIds.has(s.id));
    this.pushEvent('info', '线路撤销', `已撤销「${removed.name}」`);
  }

  /** 寻找距离 (x, z) 最近的道路投影点（用于公交站点严格吸附至道路） */
  private snapPointToRoad(
    x: number,
    z: number,
    maxDist = 2.4,
  ): { edge: InternalEdge; t: number; point: Pt2; dist: number } | null {
    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));
    let best: { edge: InternalEdge; t: number; point: Pt2; dist: number } | null = null;
    for (const e of this.roadEdges) {
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;
      const proj = projectPointToCurve(x, z, [a.x, a.z], e.controlPoint, [b.x, b.z], 16);
      if (proj.dist <= maxDist && (!best || proj.dist < best.dist)) {
        best = { edge: e, t: proj.t, point: proj.point, dist: proj.dist };
      }
    }
    return best;
  }

  /**
   * 使用 Dijkstra 沿真实路网自动规划两座公交站之间的最短可行路径：
   * - 同一路段内直接沿该路段（含二次贝塞尔曲线）截取；
   * - 跨路段时把起止站点临时拼接到宿主道路边上，用 runSingleSourceDijkstra 寻找最短路网路径并采样曲线坐标。
   */
  private computeBusRoadPath(
    stA: Pt2,
    stB: Pt2,
  ): { points: Pt2[]; totalLen: number; edgeIds: string[] } | null {
    const snapA = this.snapPointToRoad(stA[0], stA[1], 3.2);
    const snapB = this.snapPointToRoad(stB[0], stB[1], 3.2);
    if (!snapA || !snapB) return null;

    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));

    // 情况 1：两座站点落在同一条道路上，直接沿该道路曲线采样
    if (snapA.edge.id === snapB.edge.id) {
      const a = nodeMap.get(snapA.edge.fromNodeId);
      const b = nodeMap.get(snapA.edge.toNodeId);
      if (!a || !b) return null;
      const steps = snapA.edge.controlPoint ? 12 : 4;
      const pts: Pt2[] = [];
      let len = 0;
      for (let i = 0; i <= steps; i++) {
        const t = snapA.t + (snapB.t - snapA.t) * (i / steps);
        const p = evalQuadBezier([a.x, a.z], snapA.edge.controlPoint, [b.x, b.z], t);
        if (pts.length > 0) len += Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]);
        pts.push(p);
      }
      return { points: pts, totalLen: Math.max(0.5, len), edgeIds: [snapA.edge.id] };
    }

    // 情况 2：跨路段，构建路网邻接表并临时挂载起止站点，跑 Dijkstra 寻最短路径
    const START_ID = '__bus_start__';
    const END_ID = '__bus_end__';
    const adj = new Map<string, GraphEdge[]>();
    for (const n of this.roadNodes) adj.set(n.id, []);
    adj.set(START_ID, []);
    adj.set(END_ID, []);

    const edgeById = new Map<string, InternalEdge>();
    for (const e of this.roadEdges) {
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;
      edgeById.set(e.id, e);
      const len = Math.max(0.5, quadBezierLength([a.x, a.z], e.controlPoint, [b.x, b.z], 10));
      // 优先走公交专用道与高等级主干道
      const busPref = e.hasBusLane ? 0.72 : e.tier === 'arterial' ? 0.92 : 1.0;
      const ge: GraphEdge = {
        id: e.id,
        from: e.fromNodeId,
        to: e.toNodeId,
        length: len,
        capacity: 9999,
        baseTime: len * busPref,
        flow: 0,
        vcRatio: 0,
        delayFactor: 1,
        mode: 'road',
      };
      adj.get(e.fromNodeId)!.push(ge);
      adj.get(e.toNodeId)!.push(ge);
    }

    const addAnchor = (anchorId: string, snap: { edge: InternalEdge; t: number; point: Pt2 }) => {
      const a = nodeMap.get(snap.edge.fromNodeId);
      const b = nodeMap.get(snap.edge.toNodeId);
      if (!a || !b) return;
      const fullLen = Math.max(0.5, quadBezierLength([a.x, a.z], snap.edge.controlPoint, [b.x, b.z], 10));
      const dToA = Math.max(0.1, fullLen * snap.t);
      const dToB = Math.max(0.1, fullLen * (1 - snap.t));
      const e1: GraphEdge = {
        id: `__anc_${anchorId}_from_${snap.edge.id}`,
        from: anchorId,
        to: snap.edge.fromNodeId,
        length: dToA,
        capacity: 9999,
        baseTime: dToA,
        flow: 0,
        vcRatio: 0,
        delayFactor: 1,
        mode: 'road',
      };
      const e2: GraphEdge = {
        id: `__anc_${anchorId}_to_${snap.edge.id}`,
        from: anchorId,
        to: snap.edge.toNodeId,
        length: dToB,
        capacity: 9999,
        baseTime: dToB,
        flow: 0,
        vcRatio: 0,
        delayFactor: 1,
        mode: 'road',
      };
      adj.get(anchorId)!.push(e1, e2);
      adj.get(snap.edge.fromNodeId)!.push(e1);
      adj.get(snap.edge.toNodeId)!.push(e2);
    };

    addAnchor(START_ID, snapA);
    addAnchor(END_ID, snapB);

    const { dist, prevEdge } = runSingleSourceDijkstra(START_ID, adj);
    if (!dist.has(END_ID)) return null;

    // 反向回溯节点与边序列
    const pathEdges: Array<{ from: string; to: string; edge: GraphEdge }> = [];
    let cur = END_ID;
    let guard = 0;
    while (cur !== START_ID && guard < 260) {
      const pe = prevEdge.get(cur);
      if (!pe) return null;
      const prevNode = pe.from === cur ? pe.to : pe.from;
      pathEdges.push({ from: prevNode, to: cur, edge: pe });
      cur = prevNode;
      guard++;
    }
    pathEdges.reverse();

    const pts: Pt2[] = [snapA.point];
    const usedEdgeIds: string[] = [];
    let totalLen = 0;

    const pushPt = (p: Pt2) => {
      const last = pts[pts.length - 1];
      const segD = Math.hypot(p[0] - last[0], p[1] - last[1]);
      if (segD > 0.05) {
        totalLen += segD;
        pts.push(p);
      }
    };

    for (const step of pathEdges) {
      if (step.from === START_ID) {
        // 从起点沿宿主边走到路口节点
        const host = snapA.edge;
        const a = nodeMap.get(host.fromNodeId)!;
        const b = nodeMap.get(host.toNodeId)!;
        const targetT = step.to === host.fromNodeId ? 0 : 1;
        const nSegs = host.controlPoint ? 8 : 2;
        for (let i = 1; i <= nSegs; i++) {
          const t = snapA.t + (targetT - snapA.t) * (i / nSegs);
          pushPt(evalQuadBezier([a.x, a.z], host.controlPoint, [b.x, b.z], t));
        }
        usedEdgeIds.push(host.id);
      } else if (step.to === END_ID) {
        // 从路口节点沿宿主边走到终点站
        const host = snapB.edge;
        const a = nodeMap.get(host.fromNodeId)!;
        const b = nodeMap.get(host.toNodeId)!;
        const startT = step.from === host.fromNodeId ? 0 : 1;
        const nSegs = host.controlPoint ? 8 : 2;
        for (let i = 1; i <= nSegs; i++) {
          const t = startT + (snapB.t - startT) * (i / nSegs);
          pushPt(evalQuadBezier([a.x, a.z], host.controlPoint, [b.x, b.z], t));
        }
        usedEdgeIds.push(host.id);
      } else {
        const realEdge = edgeById.get(step.edge.id);
        if (!realEdge) continue;
        const a = nodeMap.get(realEdge.fromNodeId)!;
        const b = nodeMap.get(realEdge.toNodeId)!;
        const forward = step.from === realEdge.fromNodeId;
        const nSegs = realEdge.controlPoint ? 10 : 2;
        for (let i = 1; i <= nSegs; i++) {
          const frac = i / nSegs;
          const t = forward ? frac : 1 - frac;
          pushPt(evalQuadBezier([a.x, a.z], realEdge.controlPoint, [b.x, b.z], t));
        }
        usedEdgeIds.push(realEdge.id);
      }
    }

    return { points: pts, totalLen: Math.max(0.5, totalLen), edgeIds: usedEdgeIds };
  }

  private addTransitStation(
    mode: 'metro' | 'bus',
    x: number,
    z: number,
    lineId?: string,
    customName?: string,
  ): void {
    const [gx, gz] = worldToGrid(x, z, this.mapSize);
    if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) return;
    const gIdx = gz * this.mapSize + gx;
    if (this.terrain.water[gIdx] > 0) return;

    // 地面公交站点必须严格吸附在已有道路上
    let finalX = Math.round(x * 2) / 2;
    let finalZ = Math.round(z * 2) / 2;
    if (mode === 'bus') {
      const snapped = this.snapPointToRoad(x, z, 2.4);
      if (!snapped) {
        this.pushEvent('warning', '公交选址', '地面公交站点必须放置在已有道路上');
        return;
      }
      finalX = Number(snapped.point[0].toFixed(2));
      finalZ = Number(snapped.point[1].toFixed(2));
    }

    let line = lineId ? this.transitLines.find((l) => l.id === lineId && l.mode === mode) : undefined;
    if (!line) {
      const sameMode = this.transitLines.filter((l) => l.mode === mode);
      line = sameMode.length > 0 ? sameMode[sameMode.length - 1] : this.createTransitLine(mode);
    }

    // 检查是否点击了同制式已有站点（吸附形成换乘枢纽或闭合环线）
    let station = this.transitStations.find(
      (s) => s.mode === mode && Math.hypot(s.x - finalX, s.z - finalZ) < 2.2,
    );

    // 地面公交延伸新站前，校验与上一站之间是否存在真实连通道路（Dijkstra 可达）
    if (mode === 'bus' && line.stationIds.length >= 1) {
      const prevSt = this.transitStations.find((s) => s.id === line!.stationIds[line!.stationIds.length - 1]);
      const targetPt: Pt2 = station ? [station.x, station.z] : [finalX, finalZ];
      if (prevSt && !this.computeBusRoadPath([prevSt.x, prevSt.z], targetPt)) {
        this.pushEvent('warning', '路网未连通', '两座公交站之间暂无连通道路，请先修通道路再延伸公交线');
        return;
      }
    }

    // 若点回了本线首站且已有 >= 3 座站，自动闭合为环线！
    if (station && line.stationIds.length >= 3 && line.stationIds[0] === station.id) {
      line.isLoop = true;
      this.pushEvent('positive', '环线贯通', `「${line.name}」已闭合为城市环线，运力循环效率提升`, {
        x: station.x,
        z: station.z,
        inspectKind: 'station',
        inspectId: station.id,
      });
      return;
    }

    if (!station) {
      // 自动根据最近片区取优雅站名
      const nearDist = [...this.districts].sort(
        (a, b) =>
          Math.hypot(a.center[0] - finalX, a.center[1] - finalZ) -
          Math.hypot(b.center[0] - finalX, b.center[1] - finalZ),
      )[0];
      const baseLabel =
        nearDist && Math.hypot(nearDist.center[0] - finalX, nearDist.center[1] - finalZ) < 11
          ? nearDist.name
          : pickDistrictName(this.transitStations.length + 2);
      const suffix = mode === 'metro' ? '站' : '公交站';
      const dupCount = this.transitStations.filter((s) => s.name.startsWith(baseLabel)).length;
      const stationName = customName ?? `${baseLabel}${dupCount > 0 ? `${dupCount + 1}` : ''}${suffix}`;
      station = {
        id: `st_${this.counters.station++}`,
        name: stationName,
        mode,
        x: finalX,
        z: finalZ,
      };
      this.transitStations.push(station);
    }

    if (line.stationIds[line.stationIds.length - 1] === station.id) return;
    if (!line.stationIds.includes(station.id)) {
      line.stationIds.push(station.id);
      if (line.stationIds.length === 2) {
        this.pushEvent(
          'positive',
          mode === 'metro' ? '轨交通车' : '公交开通',
          `「${line.name}」已正式投入自动运营${mode === 'bus' ? '（沿最短路网路径行驶）' : '并开始分流地面客流'}`,
          {
            x: station.x,
            z: station.z,
            inspectKind: 'station',
            inspectId: station.id,
          },
        );
      }
    }
  }

  /** 查找或创建单个站点（公交强制吸附道路） */
  private resolveOrCreateTransitStation(
    mode: 'metro' | 'bus',
    x: number,
    z: number,
    customName?: string,
  ): InternalStation | null {
    const [gx, gz] = worldToGrid(x, z, this.mapSize);
    if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) return null;
    const gIdx = gz * this.mapSize + gx;
    if (this.terrain.water[gIdx] > 0) return null;

    let finalX = Math.round(x * 2) / 2;
    let finalZ = Math.round(z * 2) / 2;
    if (mode === 'bus') {
      const snapped = this.snapPointToRoad(x, z, 2.4);
      if (!snapped) {
        this.pushEvent('warning', '公交选址', '地面公交站点必须放置在已有道路上');
        return null;
      }
      finalX = Number(snapped.point[0].toFixed(2));
      finalZ = Number(snapped.point[1].toFixed(2));
    }

    const existing = this.transitStations.find(
      (s) => s.mode === mode && Math.hypot(s.x - finalX, s.z - finalZ) < 2.2,
    );
    if (existing) return existing;

    const nearDist = [...this.districts].sort(
      (a, b) =>
        Math.hypot(a.center[0] - finalX, a.center[1] - finalZ) -
        Math.hypot(b.center[0] - finalX, b.center[1] - finalZ),
    )[0];
    const baseLabel =
      nearDist && Math.hypot(nearDist.center[0] - finalX, nearDist.center[1] - finalZ) < 11
        ? nearDist.name
        : pickDistrictName(this.transitStations.length + 2);
    const suffix = mode === 'metro' ? '站' : '公交站';
    const dupCount = this.transitStations.filter((s) => s.name.startsWith(baseLabel)).length;
    const stationName = customName ?? `${baseLabel}${dupCount > 0 ? `${dupCount + 1}` : ''}${suffix}`;
    const station: InternalStation = {
      id: `st_${this.counters.station++}`,
      name: stationName,
      mode,
      x: finalX,
      z: finalZ,
    };
    this.transitStations.push(station);
    return station;
  }

  /**
   * 起止点拉线式修建地铁/公交区间（类修路交互，不再强制接着上次修建的端点出发）：
   * - 若一端吸附到已有线路的首/尾端点，则自然延伸该线路；
   * - 若两端恰好是同一条线的首尾（>=3 站），自动闭合为环线；
   * - 若两端分别是两条不同同制式线的端点，则合并为一条贯通线路；
   * - 若两端为全新位置（或从已有线路中间换乘站引出），则自动新建独立线路。
   */
  private connectTransitSegment(
    mode: 'metro' | 'bus',
    from: [number, number],
    to: [number, number],
    preferredLineId?: string,
  ): void {
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1.2) return;

    // 预校验坐标合法性与公交道路连通性，避免失败时残留孤立新站
    const checkPos = (pt: [number, number]): [number, number] | null => {
      const [gx, gz] = worldToGrid(pt[0], pt[1], this.mapSize);
      if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) return null;
      if (this.terrain.water[gz * this.mapSize + gx] > 0) return null;
      if (mode === 'bus') {
        const sn = this.snapPointToRoad(pt[0], pt[1], 2.4);
        if (!sn) {
          this.pushEvent('warning', '公交选址', '地面公交站点必须放置在已有道路上');
          return null;
        }
        return [Number(sn.point[0].toFixed(2)), Number(sn.point[1].toFixed(2))];
      }
      return [Math.round(pt[0] * 2) / 2, Math.round(pt[1] * 2) / 2];
    };

    const pA = checkPos(from);
    const pB = checkPos(to);
    if (!pA || !pB) return;

    if (mode === 'bus' && !this.computeBusRoadPath(pA, pB)) {
      this.pushEvent('warning', '路网未连通', '两座公交站之间暂无连通道路，请先修通道路再延伸公交线');
      return;
    }

    const stA = this.resolveOrCreateTransitStation(mode, pA[0], pA[1]);
    const stB = this.resolveOrCreateTransitStation(mode, pB[0], pB[1]);
    if (!stA || !stB || stA.id === stB.id) return;

    const findEndpointLine = (sid: string, excludeId?: string): { line: InternalTransitLine; end: 'head' | 'tail' } | null => {
      const candidates = this.transitLines.filter(
        (l) => l.mode === mode && !l.isLoop && l.id !== excludeId && l.stationIds.length >= 2,
      );
      // 优先匹配当前选中的线路
      candidates.sort((a, b) => (a.id === preferredLineId ? -1 : b.id === preferredLineId ? 1 : 0));
      for (const l of candidates) {
        if (l.stationIds[0] === sid) return { line: l, end: 'head' };
        if (l.stationIds[l.stationIds.length - 1] === sid) return { line: l, end: 'tail' };
      }
      return null;
    };

    const epA = findEndpointLine(stA.id);
    const epB = findEndpointLine(stB.id);

    // 1. 同一条线的首尾相连 -> 自动闭合环线
    if (epA && epB && epA.line.id === epB.line.id && epA.end !== epB.end && epA.line.stationIds.length >= 3) {
      epA.line.isLoop = true;
      this.pushEvent('positive', '环线贯通', `「${epA.line.name}」已闭合为城市环线，运力循环效率提升`, {
        x: stB.x,
        z: stB.z,
        inspectKind: 'station',
        inspectId: stB.id,
      });
      return;
    }

    // 2. 两条不同线路的端点相连 -> 贯通合并
    if (epA && epB && epA.line.id !== epB.line.id) {
      const l1 = epA.line;
      const l2 = epB.line;
      const seq1 = epA.end === 'tail' ? [...l1.stationIds] : [...l1.stationIds].reverse();
      const seq2 = epB.end === 'head' ? [...l2.stationIds] : [...l2.stationIds].reverse();
      const merged: string[] = [...seq1];
      for (const sid of seq2) {
        if (!merged.includes(sid)) merged.push(sid);
      }
      l1.stationIds = merged;
      this.transitLines = this.transitLines.filter((l) => l.id !== l2.id);
      this.pushEvent('positive', '线路贯通', `「${l1.name}」已与「${l2.name}」贯通合并运营`, {
        x: stB.x,
        z: stB.z,
        inspectKind: 'station',
        inspectId: stB.id,
      });
      return;
    }

    // 3. 单端吸附到已有线路端点 -> 自然延伸该线路
    if (epA && !epA.line.stationIds.includes(stB.id)) {
      if (epA.end === 'tail') epA.line.stationIds.push(stB.id);
      else epA.line.stationIds.unshift(stB.id);
      this.pushEvent('info', '线路延伸', `「${epA.line.name}」已延伸至「${stB.name}」`, {
        x: stB.x,
        z: stB.z,
        inspectKind: 'station',
        inspectId: stB.id,
      });
      return;
    }
    if (epB && !epB.line.stationIds.includes(stA.id)) {
      if (epB.end === 'tail') epB.line.stationIds.push(stA.id);
      else epB.line.stationIds.unshift(stA.id);
      this.pushEvent('info', '线路延伸', `「${epB.line.name}」已延伸至「${stA.name}」`, {
        x: stA.x,
        z: stA.z,
        inspectKind: 'station',
        inspectId: stA.id,
      });
      return;
    }

    // 4. 全新区间（或从已有线路中间站引出换乘新线）-> 自动新建独立线路
    const newLine = this.createTransitLine(mode);
    newLine.stationIds = [stA.id, stB.id];
    this.pushEvent(
      'positive',
      mode === 'metro' ? '轨交通车' : '公交开通',
      `「${newLine.name}」已开通（${stA.name} ↔ ${stB.name}）并投入自动运营`,
      {
        x: stB.x,
        z: stB.z,
        inspectKind: 'station',
        inspectId: stB.id,
      },
    );
  }

  /**
   * 精准删除单条线路中的某座站点：
   * - 环线拆去任意 1 站 -> 打开为连通单链；
   * - 中间站拆去导致断成左右两段：
   *   - 两侧均 >= 2 站 -> 拆分为两条独立线路；
   *   - 某侧仅剩 1 站或双方均剩 1 站 -> 按最近端点原则自动重连合并为一条连续线路。
   */
  private removeStationFromLine(line: InternalTransitLine, stationId: string): void {
    const idx = line.stationIds.indexOf(stationId);
    if (idx < 0) return;

    // 1. 环线：拆去任意一站后，剩余站点从后半段接回前半段，自然打开为完整单链
    if (line.isLoop && line.stationIds.length >= 3) {
      line.stationIds = [...line.stationIds.slice(idx + 1), ...line.stationIds.slice(0, idx)];
      line.isLoop = false;
      return;
    }

    const left = line.stationIds.slice(0, idx);
    const right = line.stationIds.slice(idx + 1);

    // 2. 删去的是首站或尾站
    if (left.length === 0 || right.length === 0) {
      line.stationIds = left.length > 0 ? left : right;
      line.isLoop = false;
      return;
    }

    // 3. 中间站被删，两侧均不止 1 个站点 -> 拆成两条独立线路
    if (left.length >= 2 && right.length >= 2) {
      line.stationIds = left;
      line.isLoop = false;
      const splitLine = this.createTransitLine(line.mode);
      splitLine.stationIds = right;
      this.pushEvent(
        'info',
        '线路拆分',
        `站点拆除后，「${line.name}」已自动拆分为「${line.name}」与「${splitLine.name}」两条独立线路`,
      );
      return;
    }

    // 4. 某侧或双方仅剩 1 个站点 -> 按最近原则连接到另一侧端点
    const stationMap = new Map(this.transitStations.map((s) => [s.id, s]));
    const distById = (idA: string, idB: string): number => {
      const a = stationMap.get(idA);
      const b = stationMap.get(idB);
      if (!a || !b) return Infinity;
      return Math.hypot(a.x - b.x, a.z - b.z);
    };

    if (left.length === 1 && right.length === 1) {
      line.stationIds = [left[0], right[0]];
      line.isLoop = false;
      return;
    }

    if (left.length === 1) {
      const single = left[0];
      const dHead = distById(single, right[0]);
      const dTail = distById(single, right[right.length - 1]);
      line.stationIds = dHead <= dTail ? [single, ...right] : [...right, single];
      line.isLoop = false;
      return;
    }

    // right.length === 1
    const single = right[0];
    const dHead = distById(single, left[0]);
    const dTail = distById(single, left[left.length - 1]);
    line.stationIds = dHead <= dTail ? [single, ...left] : [...left, single];
    line.isLoop = false;
  }

  private cleanupEmptyTransit(): void {
    this.transitLines = this.transitLines.filter((l) => l.stationIds.length >= 2);
    const usedIds = new Set(this.transitLines.flatMap((l) => l.stationIds));
    this.transitStations = this.transitStations.filter((s) => usedIds.has(s.id));
  }

  private deleteTransitStation(lineId: string, stationId: string): void {
    const line = this.transitLines.find((l) => l.id === lineId);
    if (!line) return;
    this.removeStationFromLine(line, stationId);
    this.cleanupEmptyTransit();
  }

  /** 主动选址建设城市级特色公建（特色大学 / 大型城市公园），独立于片区生命周期 */
  private placeLandmark(kind: LandmarkKind, x: number, z: number, customName?: string): void {
    const wx = Math.round(x * 2) / 2;
    const wz = Math.round(z * 2) / 2;
    const w = kind === 'university' ? 3.2 : 3.6;
    const d = kind === 'university' ? 2.8 : 3.4;

    const halfW = w * 0.48;
    const halfD = d * 0.48;
    const corners: Array<[number, number]> = [
      [wx, wz],
      [wx - halfW, wz - halfD],
      [wx + halfW, wz - halfD],
      [wx - halfW, wz + halfD],
      [wx + halfW, wz + halfD],
    ];
    let minE = Infinity;
    let maxE = -Infinity;
    let baseY = 0;
    for (let i = 0; i < corners.length; i++) {
      const [cx, cz] = corners[i];
      const [gx, gz] = worldToGrid(cx, cz, this.mapSize);
      if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) {
        this.pushEvent('warning', '选址受限', '特色公建需放置在可建造陆地范围内');
        return;
      }
      const idx = gz * this.mapSize + gx;
      if (this.terrain.water[idx] > 0) {
        this.pushEvent('warning', '选址受限', '无法在水域上修建大学或公园');
        return;
      }
      const ce = this.terrain.elevation[idx];
      if (i === 0) baseY = ce;
      if (ce < minE) minE = ce;
      if (ce > maxE) maxE = ce;
    }
    if (maxE - minE > 0.08) {
      this.pushEvent('warning', '选址受限', '请选择平坦台地或平地放置特色公建');
      return;
    }
    if (!this.isClearOfRoads(wx, wz, Math.hypot(w, d) * 0.85)) {
      this.pushEvent('warning', '选址受限', '该位置与道路重叠，请微调选址');
      return;
    }
    if (this.landmarks.some((l) => Math.hypot(l.x - wx, l.z - wz) < 3.4)) {
      this.pushEvent('warning', '选址受限', '附近已有其他城市地标，请留出空间');
      return;
    }

    // 若落位点刚好有普通建筑，温和腾退清理以让位给城市地标
    this.buildings = this.buildings.filter((b) => Math.hypot(b.x - wx, b.z - wz) >= 2.2);
    this.pocketParks = this.pocketParks.filter((p) => Math.hypot(p.x - wx, p.z - wz) >= 2.2);

    const uniNames = [
      '星河理工大学',
      '滨海文理学院',
      '青岚科技大学',
      '云溪人文学院',
      '启明医学研究院',
      '博雅建筑学院',
      '明德海洋大学',
    ];
    const parkNames = [
      '中央翠微公园',
      '滨江生态公园',
      '梧桐湿地公园',
      '晴岚城市绿洲',
      '听涛海滨公园',
      '银杏植物园',
      '云溪森林公园',
    ];
    const pool = kind === 'university' ? uniNames : parkNames;
    const sameCount = this.landmarks.filter((l) => l.kind === kind).length;
    const name = customName ?? pool[sameCount % pool.length] + (sameCount >= pool.length ? `·东区` : '');

    const lm: LandmarkItem = {
      id: `lm_${this.counters.landmark++}`,
      kind,
      name,
      x: wx,
      z: wz,
      baseY,
      radius: kind === 'university' ? 14 : 12,
      level: 1,
      ageMonths: 0,
    };
    this.landmarks.push(lm);

    this.pushEvent(
      'positive',
      kind === 'university' ? '高校落成' : '公园开放',
      kind === 'university'
        ? `「${name}」已落成开学，将持续向周边 ${lm.radius} 格辐射科创人才与学区价值`
        : `「${name}」已向市民开放，显著提升周边 ${lm.radius} 格宜居度与环境品质`,
      { x: wx, z: wz, inspectKind: 'landmark', inspectId: lm.id },
    );
  }

  private deleteLandmark(landmarkId: string): void {
    const idx = this.landmarks.findIndex((l) => l.id === landmarkId);
    if (idx < 0) return;
    const [removed] = this.landmarks.splice(idx, 1);
    this.pushEvent('warning', '地标拆除', `已拆除「${removed.name}」`);
  }

  /** 拖动或精调迁移/旋转城市地标（大学/大型公园）：辐射范围与周边地价/学区/产业影响立即随新位置重算 */
  private moveLandmark(landmarkId: string, x: number, z: number, rotation?: number): void {
    const lm = this.landmarks.find((l) => l.id === landmarkId);
    if (!lm) return;
    const wx = Math.round(x * 2) / 2;
    const wz = Math.round(z * 2) / 2;
    const posChanged = Math.hypot(wx - lm.x, wz - lm.z) >= 0.25;
    const rotChanged = rotation !== undefined && Math.abs((lm.rotation ?? 0) - rotation) > 1e-4;
    if (!posChanged && !rotChanged) return;

    if (!posChanged && rotChanged) {
      lm.rotation = rotation;
      return;
    }

    const w = lm.kind === 'university' ? 3.2 : 3.6;
    const d = lm.kind === 'university' ? 2.8 : 3.4;
    const halfW = w * 0.48;
    const halfD = d * 0.48;
    const corners: Array<[number, number]> = [
      [wx, wz],
      [wx - halfW, wz - halfD],
      [wx + halfW, wz - halfD],
      [wx - halfW, wz + halfD],
      [wx + halfW, wz + halfD],
    ];
    let minE = Infinity;
    let maxE = -Infinity;
    let baseY = 0;
    for (let i = 0; i < corners.length; i++) {
      const [cx, cz] = corners[i];
      const [gx, gz] = worldToGrid(cx, cz, this.mapSize);
      if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) {
        this.pushEvent('warning', '迁移受限', '目标位置超出可建造陆地范围');
        return;
      }
      const idx = gz * this.mapSize + gx;
      if (this.terrain.water[idx] > 0) {
        this.pushEvent('warning', '迁移受限', '无法将公建地标迁移至水域');
        return;
      }
      const ce = this.terrain.elevation[idx];
      if (i === 0) baseY = ce;
      if (ce < minE) minE = ce;
      if (ce > maxE) maxE = ce;
    }
    if (maxE - minE > 0.08) {
      this.pushEvent('warning', '迁移受限', '请选择平坦地面放置地标');
      return;
    }
    if (!this.isClearOfRoads(wx, wz, Math.hypot(w, d) * 0.85)) {
      this.pushEvent('warning', '迁移受限', '目标位置与道路重叠');
      return;
    }
    if (this.landmarks.some((other) => other.id !== lm.id && Math.hypot(other.x - wx, other.z - wz) < 3.4)) {
      this.pushEvent('warning', '迁移受限', '目标位置过于靠近其他地标');
      return;
    }

    lm.x = wx;
    lm.z = wz;
    lm.baseY = baseY;
    if (rotation !== undefined) lm.rotation = rotation;
    // 清理目标落点冲突的普通建筑与口袋绿地
    this.buildings = this.buildings.filter((b) => Math.hypot(b.x - wx, b.z - wz) >= 2.2);
    this.pocketParks = this.pocketParks.filter((p) => Math.hypot(p.x - wx, p.z - wz) >= 2.2);
    this.pushEvent('info', '地标迁移', `「${lm.name}」已迁至新址，周边辐射范围与生态影响已同步更新`, {
      x: wx,
      z: wz,
      inspectKind: 'landmark',
      inspectId: lm.id,
    });
  }

  /**
   * 拖动或精调迁移/旋转单体建筑（支持片区内微调位置、90°/自由旋转，也支持跨片区迁移）：
   * - 跨片区迁入后自动变更 districtId，旧片区与新片区的占比、主导产业、就业岗位、人口与房价影响全部同步迁移。
   */
  private moveBuilding(buildingId: string, x: number, z: number, rotation?: number): void {
    const b = this.buildings.find((item) => item.id === buildingId);
    if (!b) return;
    const wx = Math.round(x * 2) / 2;
    const wz = Math.round(z * 2) / 2;
    const posChanged = Math.hypot(wx - b.x, wz - b.z) >= 0.25;
    const rotChanged = rotation !== undefined && Math.abs(b.rotation - rotation) > 1e-4;
    if (!posChanged && !rotChanged) return;

    if (!posChanged && rotChanged) {
      b.rotation = rotation;
      return;
    }

    const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
    if (!isInsideBuildableArea(gx, gz, this.mapSize, this.edgeBufferCells)) return;
    const cellIdx = gz * this.mapSize + gx;
    const ownerNum = this.districtGrid[cellIdx];
    const targetDistrict = this.districts.find((d) => d.numId === ownerNum);
    if (!targetDistrict) {
      this.pushEvent('warning', '迁移受限', '单体建筑需拖动放置到已有片区内（特色大学与公园可任意放置）');
      return;
    }

    if (!this.canPlaceFootprint(targetDistrict, wx, wz, b.footprintW, b.footprintD)) {
      this.pushEvent('warning', '迁移受限', '目标位置靠近道路、水域、坡坎或片区边界，请微调落点');
      return;
    }
    if (this.buildings.some((other) => other.id !== b.id && Math.hypot(other.x - wx, other.z - wz) < 1.35)) {
      this.pushEvent('warning', '迁移受限', '目标位置已有其他建筑占位');
      return;
    }
    if (this.landmarks.some((l) => Math.hypot(l.x - wx, l.z - wz) < 2.2)) {
      this.pushEvent('warning', '迁移受限', '目标位置与城市地标重叠');
      return;
    }

    const prevDistrict = this.districts.find((d) => d.id === b.districtId);
    b.x = wx;
    b.z = wz;
    b.baseY = this.terrain.elevation[cellIdx];
    b.districtId = targetDistrict.id;

    if (rotation !== undefined) {
      b.rotation = rotation;
    } else {
      // 未手动指定角度时自动朝向最近道路
      let minRoadDist = 20;
      let roadAngle = b.rotation;
      for (const e of this.roadEdges) {
        const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
        const bNode = this.roadNodes.find((n) => n.id === e.toNodeId);
        if (!a || !bNode) continue;
        const dSeg = distPointToSeg2D(wx, wz, a.x, a.z, bNode.x, bNode.z);
        if (dSeg < minRoadDist) {
          minRoadDist = dSeg;
          roadAngle = Math.atan2(bNode.x - a.x, bNode.z - a.z);
        }
      }
      b.rotation = Math.round(roadAngle / (Math.PI / 2)) * (Math.PI / 2);
    }

    // 同步重算新旧两片区的实际占比与主导产业
    if (prevDistrict && prevDistrict.id !== targetDistrict.id) {
      prevDistrict.actualRatios = this.computeDistrictActualRatios(prevDistrict);
      prevDistrict.dominantIndustries = this.computeDistrictDominantIndustries(prevDistrict);
    }
    targetDistrict.actualRatios = this.computeDistrictActualRatios(targetDistrict);
    targetDistrict.dominantIndustries = this.computeDistrictDominantIndustries(targetDistrict);

    if (prevDistrict && prevDistrict.id !== targetDistrict.id) {
      this.pushEvent(
        'info',
        '建筑迁移',
        `「${b.name ?? '建筑'}」已由「${prevDistrict.name}」迁入「${targetDistrict.name}」，周边影响同步转移`,
        { x: wx, z: wz, inspectKind: 'building', inspectId: b.id },
      );
    }
  }

  private demolishAt(
    wx: number,
    wz: number,
    stationId?: string,
    landmarkId?: string,
    railStationId?: string,
  ): void {
    // -2. 优先检测是否点中铁路客/货运站
    const railStIdx = railStationId
      ? this.railStations.findIndex((s) => s.id === railStationId)
      : this.railStations.findIndex((s) => Math.hypot(s.x - wx, s.z - wz) < 2.4);
    if (railStIdx >= 0) {
      const [removed] = this.railStations.splice(railStIdx, 1);
      this.pushEvent('warning', '车站拆除', `已拆除「${removed.name}」`);
      return;
    }

    // -1. 优先检测是否点中特色大学/大型公园地标
    const lmIdx = landmarkId
      ? this.landmarks.findIndex((l) => l.id === landmarkId)
      : this.landmarks.findIndex((l) => Math.hypot(l.x - wx, l.z - wz) < 2.2);
    if (lmIdx >= 0) {
      const [removed] = this.landmarks.splice(lmIdx, 1);
      this.pushEvent('warning', '地标拆除', `已拆除「${removed.name}」`);
      return;
    }

    // 0. 其次检测是否点中地铁/公交站点（仅删该站点，按规则拆线或最近重连，绝不一次性误删整条线路）
    const stIdx = stationId
      ? this.transitStations.findIndex((s) => s.id === stationId)
      : this.transitStations.findIndex((s) => Math.hypot(s.x - wx, s.z - wz) < 1.8);
    if (stIdx >= 0) {
      const st = this.transitStations[stIdx];
      for (const line of [...this.transitLines]) {
        if (line.stationIds.includes(st.id)) {
          this.removeStationFromLine(line, st.id);
        }
      }
      this.cleanupEmptyTransit();
      this.pushEvent('warning', '站点拆除', `已拆除「${st.name}」，关联线路已按连通规则自动重整`);
      return;
    }

    // 1. 其次拆除附近道路边
    let closestEdge: InternalEdge | null = null;
    let bestDist = 1.6;
    for (const e of this.roadEdges) {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const d = distPointToSeg2D(wx, wz, a.x, a.z, b.x, b.z);
      if (d < bestDist) {
        bestDist = d;
        closestEdge = e;
      }
    }
    if (closestEdge) {
      this.roadEdges = this.roadEdges.filter((e) => e.id !== closestEdge!.id);
      this.pushEvent('warning', '路网调整', `已拆除「${closestEdge.name}」路段，车流正重新分配`);
      return;
    }

    // 1b. 检测是否拆除附近铁路轨段
    let closestRail: InternalRailEdge | null = null;
    let bestRailDist = 1.8;
    for (const re of this.railEdges) {
      const a = this.railNodes.find((n) => n.id === re.fromNodeId);
      const b = this.railNodes.find((n) => n.id === re.toNodeId);
      if (!a || !b) continue;
      const d = projectPointToCurve(wx, wz, [a.x, a.z], re.controlPoint, [b.x, b.z], 14).dist;
      if (d < bestRailDist) {
        bestRailDist = d;
        closestRail = re;
      }
    }
    if (closestRail) {
      this.railEdges = this.railEdges.filter((e) => e.id !== closestRail!.id);
      const usedRailNodes = new Set<string>();
      for (const e of this.railEdges) {
        usedRailNodes.add(e.fromNodeId);
        usedRailNodes.add(e.toNodeId);
      }
      this.railNodes = this.railNodes.filter((n) => usedRailNodes.has(n.id));
      this.pushEvent('warning', '铁轨拆除', `已拆除「${closestRail.name}」`);
      return;
    }

    // 2. 否则拆除点击所在的建筑（柔性拆改，不无故拆整片区）
    const bIdx = this.buildings.findIndex((b) => Math.hypot(b.x - wx, b.z - wz) < 1.5);
    if (bIdx >= 0) {
      this.buildings.splice(bIdx, 1);
    }
  }

  private createDistrictInternal(
    name: string,
    cells: number[],
    targetRatios: ZoneRatioMap,
    density: DensityLevel,
    instantGrow: boolean,
  ): void {
    const numId = this.counters.district++;
    const id = `dist_${numId}`;
    for (const idx of cells) {
      this.districtGrid[idx] = numId;
    }

    const { center, bounds } = this.computeCellsGeometry(cells);
    const district: DistrictSnapshot = {
      id,
      numId,
      name,
      targetRatios: { ...targetRatios },
      actualRatios: { ...targetRatios },
      density,
      freedom: 'free',
      policies: [],
      avgPrice: 3.2,
      population: 0,
      jobs: 0,
      employed: 0,
      hasAutoSchool: false,
      growthReadyTick: instantGrow ? 0 : this.tick + 3,
      dominantIndustries: this.inferIndustries(targetRatios),
      center,
      bounds,
      cells: [...cells],
      footprintColor: DISTRICT_COLORS[(numId - 1) % DISTRICT_COLORS.length],
    };

    this.districts.push(district);
    this.cohorts.push({
      districtId: id,
      population: instantGrow ? 380 : 0,
      employed: instantGrow ? 310 : 0,
      incomeTier: 'mid',
      educationLevel: 0.45,
      housingDemand: 100,
    });

    // 仅开局初始聚落瞬时生成建筑；玩家新划片区等待确认并恢复运行后再分批陆续生长
    if (instantGrow) {
      this.populateDistrictBuildings(district, true);
      const starterResCap = this.buildings
        .filter((b) => b.districtId === id && b.category === 'residential')
        .reduce((sum, b) => sum + b.capacity, 0);
      const starterCohort = this.cohorts.find((c) => c.districtId === id);
      if (starterCohort && starterResCap > 0) {
        starterCohort.population = Math.round(starterResCap * 0.55);
        starterCohort.employed = Math.round(starterCohort.population * 0.6);
      }
    } else {
      this.pushEvent('positive', '新区划定', `已划定「${name}」，配置完成并继续运行后建筑将陆续生长`, {
        x: center[0],
        z: center[1],
        inspectKind: 'district',
        inspectId: id,
      });
    }
  }

  private mergeDistrictInternal(targetDistrictId: string, rawCells: number[]): void {
    const d = this.districts.find((item) => item.id === targetDistrictId);
    if (!d) return;
    const added: number[] = [];
    for (const idx of rawCells) {
      const gx = idx % this.mapSize;
      const gz = Math.floor(idx / this.mapSize);
      if (this.isCellZoneable(gx, gz) && this.districtGrid[idx] === 0) {
        this.districtGrid[idx] = d.numId;
        d.cells.push(idx);
        added.push(idx);
      }
    }
    if (added.length === 0) return;

    const { center, bounds } = this.computeCellsGeometry(d.cells);
    d.center = center;
    d.bounds = bounds;
    d.growthReadyTick = Math.max(d.growthReadyTick, this.tick + 2);
    this.pushEvent('info', '片区扩张', `「${d.name}」已无损合并扩张 ${added.length} 格，新区域将陆续生长建筑`, {
      x: center[0],
      z: center[1],
      inspectKind: 'district',
      inspectId: d.id,
    });
  }

  /** PPT/裁剪框式直接设置片区矩形边界：严格只删除原片区中落在新范围外的建筑，保留范围内建筑原位不动 */
  private setDistrictBoundsInternal(
    districtId: string,
    bounds: [number, number, number, number],
  ): void {
    const d = this.districts.find((item) => item.id === districtId);
    if (!d) return;

    const [minX, minZ, maxX, maxZ] = bounds;
    const [gx0, gz0] = worldToGrid(minX + 0.1, minZ + 0.1, this.mapSize);
    const [gx1, gz1] = worldToGrid(maxX - 0.1, maxZ - 0.1, this.mapSize);

    const nextCells: number[] = [];
    for (let gz = Math.max(0, Math.min(gz0, gz1)); gz <= Math.min(this.mapSize - 1, Math.max(gz0, gz1)); gz++) {
      for (let gx = Math.max(0, Math.min(gx0, gx1)); gx <= Math.min(this.mapSize - 1, Math.max(gx0, gx1)); gx++) {
        if (!this.isCellZoneable(gx, gz)) continue;
        const idx = gz * this.mapSize + gx;
        if (this.districtGrid[idx] !== 0 && this.districtGrid[idx] !== d.numId) continue;
        nextCells.push(idx);
      }
    }
    if (nextCells.length < 4) return;

    for (const idx of d.cells) {
      if (this.districtGrid[idx] === d.numId) this.districtGrid[idx] = 0;
    }
    for (const idx of nextCells) {
      this.districtGrid[idx] = d.numId;
    }
    d.cells = nextCells;

    const keepSet = new Set(nextCells);
    const [bMinX, bMinZ, bMaxX, bMaxZ] = this.computeCellsGeometry(nextCells).bounds;
    // 严格只删除原片区中落在新分区范围外（或整栋占地压到新边界线外）的建筑
    this.buildings = this.buildings.filter((b) => {
      if (b.districtId !== d.id) return true;
      const [gx, gz] = worldToGrid(b.x, b.z, this.mapSize);
      if (gx < 0 || gx >= this.mapSize || gz < 0 || gz >= this.mapSize) return false;
      if (!keepSet.has(gz * this.mapSize + gx)) return false;
      const halfSpan = Math.max(b.footprintW, b.footprintD) * 0.5;
      return (
        b.x - halfSpan >= bMinX + 0.12 &&
        b.x + halfSpan <= bMaxX - 0.12 &&
        b.z - halfSpan >= bMinZ + 0.12 &&
        b.z + halfSpan <= bMaxZ - 0.12
      );
    });
    d.actualRatios = this.computeDistrictActualRatios(d);

    // 清理该片区旧的自动社区支路与范围外口袋绿地
    this.roadEdges = this.roadEdges.filter((e) => e.autoDistrictId !== d.id);
    this.pocketParks = this.pocketParks.filter((p) => {
      if (p.districtId !== d.id) return true;
      const [gx, gz] = worldToGrid(p.x, p.z, this.mapSize);
      return gx >= 0 && gx < this.mapSize && gz >= 0 && gz < this.mapSize && keepSet.has(gz * this.mapSize + gx);
    });

    const geom = this.computeCellsGeometry(d.cells);
    d.center = geom.center;
    d.bounds = geom.bounds;
    d.growthReadyTick = Math.max(d.growthReadyTick, this.tick + 2);
    this.ensureDistrictLocalRoads(d);
    this.syncDistrictPocketParks(d);
  }

  private deleteDistrictInternal(districtId: string): void {
    const d = this.districts.find((item) => item.id === districtId);
    if (!d) return;
    for (const idx of d.cells) {
      if (this.districtGrid[idx] === d.numId) this.districtGrid[idx] = 0;
    }
    this.districts = this.districts.filter((item) => item.id !== districtId);
    this.buildings = this.buildings.filter((b) => b.districtId !== districtId);
    this.pocketParks = this.pocketParks.filter((p) => p.districtId !== districtId);
    this.cohorts = this.cohorts.filter((c) => c.districtId !== districtId);
    this.roadEdges = this.roadEdges.filter((e) => e.autoDistrictId !== districtId);
    this.pushEvent('warning', '片区撤销', `已删除片区「${d.name}」`);
  }

  private computeCellsGeometry(cells: number[]): {
    center: [number, number];
    bounds: [number, number, number, number];
  } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let sumX = 0;
    let sumZ = 0;

    for (const idx of cells) {
      const gx = idx % this.mapSize;
      const gz = Math.floor(idx / this.mapSize);
      const [wx, wz] = gridToWorld(gx, gz, this.mapSize);
      minX = Math.min(minX, wx - 0.5);
      maxX = Math.max(maxX, wx + 0.5);
      minZ = Math.min(minZ, wz - 0.5);
      maxZ = Math.max(maxZ, wz + 0.5);
      sumX += wx;
      sumZ += wz;
    }
    const n = Math.max(1, cells.length);
    return {
      center: [sumX / n, sumZ / n],
      bounds: [minX, minZ, maxX, maxZ],
    };
  }

  /** 按片区 targetRatios.greenery 自动在建筑空隙生成 1~3 处精致街区口袋绿地 */
  private syncDistrictPocketParks(district: DistrictSnapshot): void {
    const targetGreen = district.targetRatios.greenery;
    if (targetGreen < 0.04) {
      this.pocketParks = this.pocketParks.filter((p) => p.districtId !== district.id);
      return;
    }
    const existingParks = this.pocketParks.filter((p) => p.districtId === district.id);
    const desiredCount = Math.max(1, Math.min(3, Math.round((district.cells.length / 36) * (targetGreen / 0.1))));
    if (existingParks.length >= desiredCount) return;

    const districtCellSet = new Set(district.cells);
    let added = 0;
    const step = Math.max(1, Math.floor(district.cells.length / 18));
    for (let i = 0; i < district.cells.length && existingParks.length + added < desiredCount; i += step) {
      const idx = district.cells[i];
      const gx = idx % this.mapSize;
      const gz = Math.floor(idx / this.mapSize);
      const [wx, wz] = gridToWorld(gx, gz, this.mapSize);
      if (!districtCellSet.has(idx)) continue;
      if (this.terrain.water[idx] > 0) continue;

      const w = 1.65;
      const d = 1.45;
      if (!this.canPlaceFootprint(district, wx, wz, w, d)) continue;
      if (this.buildings.some((b) => Math.hypot(b.x - wx, b.z - wz) < 1.85)) continue;
      if (this.pocketParks.some((p) => Math.hypot(p.x - wx, p.z - wz) < 3.4)) continue;
      if (this.landmarks.some((l) => Math.hypot(l.x - wx, l.z - wz) < 3.0)) continue;

      this.pocketParks.push({
        id: `pp_${this.counters.pocketPark++}`,
        districtId: district.id,
        x: wx,
        z: wz,
        baseY: this.terrain.elevation[idx],
        w,
        d,
        treeCount: 2 + ((gx + gz) % 2),
      });
      added++;
    }
  }

  /** 收集片区区位与政策特征，供 18 类细分产业 Softmax 自动适配（纳入周边特色大学与大型公园辐射） */
  private buildDistrictIndustryContext(district: DistrictSnapshot): DistrictIndustryContext {
    const [cx, cz] = district.center;
    const nearWater =
      cx < this.terrain.features.riverBaseX + 3 ||
      this.landmarks.some((l) => l.kind === 'park' && Math.hypot(l.x - cx, l.z - cz) <= l.radius);
    const [gx, gz] = worldToGrid(cx, cz, this.mapSize);
    const centerElev =
      gx >= 0 && gx < this.mapSize && gz >= 0 && gz < this.mapSize
        ? this.terrain.elevation[gz * this.mapSize + gx]
        : 0;
    const nearHill = centerElev >= 0.4;
    const hasUniversity = this.landmarks.some(
      (l) => l.kind === 'university' && Math.hypot(l.x - cx, l.z - cz) <= l.radius,
    );
    const hasMetro = this.transitStations.some(
      (st) =>
        st.mode === 'metro' &&
        this.transitLines.some((l) => l.stationIds.includes(st.id) && l.stationIds.length >= 2) &&
        Math.hypot(st.x - cx, st.z - cz) <= BALANCE.sim.walkAccessRadiusMetro,
    );
    const hasBus = this.transitStations.some(
      (st) =>
        st.mode === 'bus' &&
        this.transitLines.some((l) => l.stationIds.includes(st.id) && l.stationIds.length >= 2) &&
        Math.hypot(st.x - cx, st.z - cz) <= BALANCE.sim.walkAccessRadiusBus,
    );
    const effectivePolicies = hasUniversity
      ? [...district.policies, 'university_town']
      : district.policies;
    return {
      avgPrice: district.avgPrice,
      nearWater,
      nearHill,
      hasMetro,
      hasBus,
      hasAutoSchool: district.hasAutoSchool || hasUniversity,
      isHighDensity: district.density === 'high' && !district.policies.includes('height_limit'),
      policies: effectivePolicies,
    };
  }

  /** 按本区真实建筑的细分行业（纯住宅区按真实住宅风貌）槽位权重聚合主导生态构成 */
  private computeDistrictDominantIndustries(
    district: DistrictSnapshot,
  ): Array<{ label: string; share: number }> {
    const distBuildings = this.buildings.filter((b) => b.districtId === district.id);
    if (distBuildings.length === 0) return this.inferIndustries(district.targetRatios);

    const indWeights = new Map<string, number>();
    let indTotal = 0;
    for (const b of distBuildings) {
      if (b.category === 'residential' || !b.industryId) continue;
      const spec = INDUSTRY_SPECS[b.industryId];
      if (!spec) continue;
      const w = ARCHETYPE_SPECS[b.archetype]?.slotWeight ?? 1.0;
      indWeights.set(spec.label, (indWeights.get(spec.label) ?? 0) + w);
      indTotal += w;
    }

    if (indTotal > 0) {
      return Array.from(indWeights.entries())
        .map(([label, w]) => ({ label, share: Number((w / indTotal).toFixed(2)) }))
        .sort((a, b) => b.share - a.share)
        .slice(0, 4);
    }

    // 纯住宅片区：展示真实住宅风貌构成（8 类住宅分化一目了然）
    const resWeights = new Map<string, number>();
    let resTotal = 0;
    for (const b of distBuildings) {
      const label = ARCHETYPE_SPECS[b.archetype]?.label ?? '居住社区';
      const w = ARCHETYPE_SPECS[b.archetype]?.slotWeight ?? 1.0;
      resWeights.set(label, (resWeights.get(label) ?? 0) + w);
      resTotal += w;
    }
    if (resTotal > 0) {
      return Array.from(resWeights.entries())
        .map(([label, w]) => ({ label, share: Number((w / resTotal).toFixed(2)) }))
        .sort((a, b) => b.share - a.share)
        .slice(0, 3);
    }
    return this.inferIndustries(district.actualRatios);
  }

  private inferIndustries(ratios: ZoneRatioMap): Array<{ label: string; share: number }> {
    const items: Array<{ label: string; share: number }> = [];
    if (ratios.residential > 0.05) items.push({ label: '现代居住社区', share: ratios.residential });
    if (ratios.commercial > 0.05) items.push({ label: '便民零售与商圈', share: ratios.commercial });
    if (ratios.office > 0.05) items.push({ label: '软件与专业办公', share: ratios.office });
    if (ratios.industrial > 0.05) items.push({ label: '智能制造与仓储', share: ratios.industrial });
    return items.sort((a, b) => b.share - a.share).slice(0, 3);
  }

  /**
   * 合理的片区内部社区支路生成：
   * - 优先在片区较长轴线生成一条贯通支路，若两端附近 6 格内有主干道则直接贯通接入（杜绝怪异断头路）
   * - 始终在建筑生成前铺设，且修路自动清理红线，杜绝建筑压路
   */
  private ensureDistrictLocalRoads(district: DistrictSnapshot): void {
    const existingAuto = this.roadEdges.filter((e) => e.autoDistrictId === district.id);
    if (existingAuto.length > 0) return;

    const [minX, minZ, maxX, maxZ] = district.bounds;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    if (spanX < 5 && spanZ < 5) return;

    const [cx, cz] = district.center;

    const findNearestRoadPoint = (px: number, pz: number, maxDist: number): [number, number] | null => {
      let best: [number, number] | null = null;
      let bestD = maxDist;
      for (const e of this.roadEdges) {
        if (e.autoDistrictId === district.id) continue;
        const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
        const b = this.roadNodes.find((n) => n.id === e.toNodeId);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 1e-6) continue;
        const t = Math.max(0.05, Math.min(0.95, ((px - a.x) * dx + (pz - a.z) * dz) / lenSq));
        const qx = a.x + t * dx;
        const qz = a.z + t * dz;
        const d = Math.hypot(px - qx, pz - qz);
        if (d < bestD) {
          bestD = d;
          best = [qx, qz];
        }
      }
      return best;
    };

    // 沿片区主轴生成贯通社区支路，并优先接上两侧临近主干道
    if (spanX >= spanZ) {
      const lineZ = Math.round(cz);
      const leftSnap = findNearestRoadPoint(minX, lineZ, 5.5);
      const rightSnap = findNearestRoadPoint(maxX, lineZ, 5.5);
      const startPt: [number, number] = leftSnap ? [leftSnap[0], lineZ] : [minX + 1.5, lineZ];
      const endPt: [number, number] = rightSnap ? [rightSnap[0], lineZ] : [maxX - 1.5, lineZ];
      if (Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]) >= 3.5) {
        this.addRoadSegment(startPt, endPt, 'local', `${district.name}内街`, district.id);
      }
    } else {
      const lineX = Math.round(cx);
      const topSnap = findNearestRoadPoint(lineX, minZ, 5.5);
      const botSnap = findNearestRoadPoint(lineX, maxZ, 5.5);
      const startPt: [number, number] = topSnap ? [lineX, topSnap[1]] : [lineX, minZ + 1.5];
      const endPt: [number, number] = botSnap ? [lineX, botSnap[1]] : [lineX, maxZ - 1.5];
      if (Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]) >= 3.5) {
        this.addRoadSegment(startPt, endPt, 'local', `${district.name}内街`, district.id);
      }
    }
  }

  /** 实时 BFS 计算与外部世界通道相连通的全部路网节点 */
  private computeExternalConnectedNodes(): Set<string> {
    const adj = new Map<string, string[]>();
    for (const e of this.roadEdges) {
      if (!adj.has(e.fromNodeId)) adj.set(e.fromNodeId, []);
      if (!adj.has(e.toNodeId)) adj.set(e.toNodeId, []);
      adj.get(e.fromNodeId)!.push(e.toNodeId);
      adj.get(e.toNodeId)!.push(e.fromNodeId);
    }
    const visited = new Set<string>();
    const queue: string[] = [];
    for (const n of this.roadNodes) {
      if (n.isExternal && (adj.get(n.id)?.length ?? 0) > 0) {
        visited.add(n.id);
        queue.push(n.id);
      }
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return visited;
  }

  /** 检测片区是否真正接入周边道路，以及该道路是否连通外部世界 */
  private getDistrictRoadStatus(
    district: DistrictSnapshot,
    externalNodes: Set<string>,
  ): { nearNodeId: string | null; hasRoadAccess: boolean; connectedToExternal: boolean } {
    const [minX, minZ, maxX, maxZ] = district.bounds;
    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));
    let bestNodeId: string | null = null;
    let bestDist = Infinity;
    let hasRoadAccess = false;
    let connectedToExternal = false;

    for (const e of this.roadEdges) {
      // 排除仅属于本片区且未接入外界的孤立内街
      const isConnectedExt = externalNodes.has(e.fromNodeId) || externalNodes.has(e.toNodeId);
      if (e.autoDistrictId === district.id && !isConnectedExt) continue;

      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;

      // 采样道路到片区矩形边界的最短距离
      let edgeMinDist = Infinity;
      const steps = e.controlPoint ? 8 : 4;
      for (let i = 0; i <= steps; i++) {
        const [wx, wz] = evalQuadBezier([a.x, a.z], e.controlPoint, [b.x, b.z], i / steps);
        const cx = Math.max(minX, Math.min(maxX, wx));
        const cz = Math.max(minZ, Math.min(maxZ, wz));
        const d = Math.hypot(wx - cx, wz - cz);
        if (d < edgeMinDist) edgeMinDist = d;
      }

      if (edgeMinDist <= 5.5) {
        hasRoadAccess = true;
        if (isConnectedExt) connectedToExternal = true;
        const dA = Math.hypot(a.x - district.center[0], a.z - district.center[1]);
        const dB = Math.hypot(b.x - district.center[0], b.z - district.center[1]);
        const candId = dA <= dB ? a.id : b.id;
        const candD = Math.min(dA, dB);
        if (candD < bestDist) {
          bestDist = candD;
          bestNodeId = candId;
        }
      }
    }

    return { nearNodeId: bestNodeId, hasRoadAccess, connectedToExternal };
  }

  /**
   * 标准化槽位权重占比统计（v0.4.1 共识口径）：
   * - UI 实际占比展示与后台 Deficit-First 落位共用同一套 ARCHETYPE_SPECS.slotWeight 分母；
   * - 自动社区支路与基础小学不计入比例分母；绿地按规划保留份数计入。
   */
  private computeDistrictActualRatios(district: DistrictSnapshot): ZoneRatioMap {
    const distBuildings = this.buildings.filter((b) => b.districtId === district.id);
    if (distBuildings.length === 0) {
      return { ...district.targetRatios };
    }
    const sums: Record<Exclude<ZoneCategory, 'greenery'>, number> = {
      residential: 0,
      commercial: 0,
      office: 0,
      industrial: 0,
    };
    let builtTotal = 0;
    for (const b of distBuildings) {
      const w = ARCHETYPE_SPECS[b.archetype]?.slotWeight ?? 1.0;
      sums[b.category] += w;
      builtTotal += w;
    }
    if (builtTotal <= 0) return { ...district.targetRatios };

    const greenShare = Math.max(0, Math.min(0.6, district.targetRatios.greenery));
    const builtShare = 1 - greenShare;
    return {
      residential: Number(((sums.residential / builtTotal) * builtShare).toFixed(3)),
      commercial: Number(((sums.commercial / builtTotal) * builtShare).toFixed(3)),
      office: Number(((sums.office / builtTotal) * builtShare).toFixed(3)),
      industrial: Number(((sums.industrial / builtTotal) * builtShare).toFixed(3)),
      greenery: Number(greenShare.toFixed(3)),
    };
  }

  /** 统一校验建筑能否安全落位（片区边界内缩 + 四角等高防悬空 + 不压水 + 道路红线退让） */
  private canPlaceFootprint(
    district: DistrictSnapshot,
    wx: number,
    wz: number,
    w: number,
    d: number,
  ): boolean {
    const [dMinX, dMinZ, dMaxX, dMaxZ] = district.bounds;
    const halfSpan = Math.max(w, d) * 0.52;
    if (
      wx - halfSpan < dMinX + 0.18 ||
      wx + halfSpan > dMaxX - 0.18 ||
      wz - halfSpan < dMinZ + 0.18 ||
      wz + halfSpan > dMaxZ - 0.18
    ) {
      return false;
    }

    const halfW = w * 0.48;
    const halfD = d * 0.48;
    const cornerCoords: Array<[number, number]> = [
      [wx, wz],
      [wx - halfW, wz - halfD],
      [wx + halfW, wz - halfD],
      [wx - halfW, wz + halfD],
      [wx + halfW, wz + halfD],
    ];
    let minCornerElev = Infinity;
    let maxCornerElev = -Infinity;
    for (const [cx, cz] of cornerCoords) {
      const [cgx, cgz] = worldToGrid(cx, cz, this.mapSize);
      if (cgx < 0 || cgx >= this.mapSize || cgz < 0 || cgz >= this.mapSize) return false;
      const cIdx = cgz * this.mapSize + cgx;
      if (this.terrain.water[cIdx] > 0) return false;
      const ce = this.terrain.elevation[cIdx];
      if (ce < minCornerElev) minCornerElev = ce;
      if (ce > maxCornerElev) maxCornerElev = ce;
    }
    if (maxCornerElev - minCornerElev > 0.05) return false;

    return this.isClearOfRoads(wx, wz, Math.hypot(w, d));
  }

  /** 按原型规格统一计算住房或岗位容量 */
  private computeBuildingCapacity(
    cat: Exclude<ZoneCategory, 'greenery'>,
    archetype: BuildingArchetype,
  ): number {
    const isHigh = ARCHETYPE_SPECS[archetype]?.isHighDensity ?? false;
    if (cat === 'residential') {
      if (archetype === 'luxury_tower') return 260;
      if (archetype === 'mid_apt') return 220;
      if (archetype === 'public_housing') return 240;
      if (archetype === 'urban_village') return 180;
      return 75;
    }
    if (cat === 'office') return isHigh ? 320 : 115;
    if (cat === 'industrial') {
      if (archetype === 'factory_urban') return 145;
      if (archetype === 'factory_heavy') return 210;
      return 175;
    }
    return isHigh ? 165 : 95;
  }

  /**
   * 差额优先落位（Deficit-First + 防卡死回退）：
   * - 按 `targetRatios - actualRatios` 缺口排序候选功能，彻底杜绝 15% 工业被小概率跳过；
   * - 受限/锁定时严禁未勾选功能渗入，自由模式允许温和自然渗入；
   * - 大体量原型（如重工大厂房）若放不下，自动回退至紧凑原型（如紧凑都市工坊 `factory_urban`），仍放不下再顺延次缺口功能，绝不卡死片区。
   */
  private rankDeficitCategories(district: DistrictSnapshot): Array<Exclude<ZoneCategory, 'greenery'>> {
    const actual = this.computeDistrictActualRatios(district);
    const cats: Array<Exclude<ZoneCategory, 'greenery'>> = ['residential', 'commercial', 'office', 'industrial'];
    const scored: Array<{ cat: Exclude<ZoneCategory, 'greenery'>; score: number }> = [];

    for (const c of cats) {
      const target = district.targetRatios[c];
      const cur = actual[c];
      // 仅对玩家已勾选（target > 0.001）的功能进行差额优先排位；未勾选功能不参与新建落位
      if (target <= 0.001) continue;

      // 小幅微调模式：若已超过目标 + 20 百分点上限，不再主动追加
      if (district.freedom === 'bounded' && cur >= target + BALANCE.sim.boundedDriftLimit) {
        continue;
      }

      const gap = target - cur;
      // 缺口越大优先级越高；加入极微弱抖动保持同缺口多样性
      scored.push({ cat: c, score: gap + this.rng.range(-0.012, 0.012) });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.map((item) => item.cat);
  }

  /** 收集当前全城已使用的建筑名集合，确保新生成/更新建筑名称尽量不重复 */
  private collectUsedBuildingNames(): Set<string> {
    const used = new Set<string>();
    for (const b of this.buildings) {
      if (b.name) used.add(b.name);
    }
    return used;
  }

  /** 有机自然落位：打破机械网格阵列，沿支路/主干道自然聚落生长，带微偏移、体量错落与朝向道路 */
  private populateDistrictBuildings(district: DistrictSnapshot, instantGrow: boolean, batchLimit?: number): void {
    // 严格连通性校验：没有连通外部世界道路的片区，无法施工生成建筑
    const extNodes = this.computeExternalConnectedNodes();
    const roadStatus = this.getDistrictRoadStatus(district, extNodes);
    if (!roadStatus.connectedToExternal) return;

    // 建筑开始生长前，先自然生长社区支路并接入附近主干道
    this.ensureDistrictLocalRoads(district);

    const existing = this.buildings.filter((b) => b.districtId === district.id);
    // 看齐 v0.1 留白美学：高密区紧凑有致、低密区疏朗透气
    const areaPerBuilding = district.density === 'high' ? 5.6 : 8.2;
    const maxBuildings = Math.max(2, Math.floor(district.cells.length / areaPerBuilding));
    if (existing.length >= maxBuildings) {
      district.actualRatios = this.computeDistrictActualRatios(district);
      return;
    }

    const districtCellSet = new Set(district.cells);
    const candidates: Array<{ wx: number; wz: number; baseY: number; roadDist: number; roadAngle: number }> = [];

    const shuffled = [...district.cells];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng.next() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    for (const idx of shuffled) {
      const gx = idx % this.mapSize;
      const gz = Math.floor(idx / this.mapSize);
      const [baseWx, baseWz] = gridToWorld(gx, gz, this.mapSize);

      const wx = baseWx + this.rng.range(-0.32, 0.32);
      const wz = baseWz + this.rng.range(-0.32, 0.32);

      const [checkGx, checkGz] = worldToGrid(wx, wz, this.mapSize);
      if (!districtCellSet.has(checkGz * this.mapSize + checkGx)) continue;

      const minGap = district.density === 'high' ? 1.85 : 2.55;
      if (this.buildings.some((b) => Math.hypot(b.x - wx, b.z - wz) < minGap)) continue;
      if (candidates.some((c) => Math.hypot(c.wx - wx, c.wz - wz) < minGap)) continue;
      if (!this.isClearOfRoads(wx, wz, 1.5)) continue;

      let minRoadDist = 20;
      let roadAngle = 0;
      for (const e of this.roadEdges) {
        const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
        const b = this.roadNodes.find((n) => n.id === e.toNodeId);
        if (!a || !b) continue;
        const d = distPointToSeg2D(wx, wz, a.x, a.z, b.x, b.z);
        if (d < minRoadDist) {
          minRoadDist = d;
          roadAngle = Math.atan2(b.x - a.x, b.z - a.z);
        }
      }

      candidates.push({ wx, wz, baseY: this.terrain.elevation[idx], roadDist: minRoadDist, roadAngle });
      if (candidates.length >= 24) break;
    }

    candidates.sort((a, b) => a.roadDist + this.rng.range(-1.4, 1.4) - (b.roadDist + this.rng.range(-1.4, 1.4)));

    const rawNeed = Math.min(candidates.length, maxBuildings - existing.length);
    const need = batchLimit !== undefined ? Math.min(rawNeed, batchLimit) : rawNeed;

    let placedCount = 0;
    for (let i = 0; i < candidates.length && placedCount < need; i++) {
      const spot = candidates[i];
      const rankedCats = this.rankDeficitCategories(district);
      if (rankedCats.length === 0) break;

      const isHigh = district.density === 'high' && !district.policies.includes('height_limit');
      const nearCoast = spot.wx < this.terrain.features.riverBaseX;

      let chosen: {
        cat: Exclude<ZoneCategory, 'greenery'>;
        archetype: BuildingArchetype;
        w: number;
        d: number;
        h: number;
      } | null = null;

      for (const cat of rankedCats) {
        const primaryArchetype = this.pickArchetype(cat, isHigh, spot.baseY, nearCoast, district.avgPrice, district, false);
        const compactArchetype = this.pickArchetype(cat, isHigh, spot.baseY, nearCoast, district.avgPrice, district, true);
        const tryList: Array<{ archetype: BuildingArchetype; compactScale: boolean }> = [
          { archetype: primaryArchetype, compactScale: false },
        ];
        if (compactArchetype !== primaryArchetype) {
          tryList.push({ archetype: compactArchetype, compactScale: true });
        } else {
          tryList.push({ archetype: primaryArchetype, compactScale: true });
        }

        for (const attempt of tryList) {
          const spec = ARCHETYPE_SPECS[attempt.archetype];
          const scaleW = attempt.compactScale ? 0.88 : this.rng.range(0.92, 1.12);
          const scaleD = attempt.compactScale ? 0.88 : this.rng.range(0.92, 1.1);
          const w = spec.baseW * scaleW;
          const d = spec.baseD * scaleD;

          if (this.canPlaceFootprint(district, spot.wx, spot.wz, w, d)) {
            const h = this.rng.range(spec.minH, spec.maxH);
            chosen = { cat, archetype: attempt.archetype, w, d, h };
            break;
          }
        }
        if (chosen) break;
      }

      if (!chosen) continue;

      const capacity = this.computeBuildingCapacity(chosen.cat, chosen.archetype);
      const slightJitter = !isHigh ? this.rng.range(-0.08, 0.08) : 0;
      const rotation = Math.round(spot.roadAngle / (Math.PI / 2)) * (Math.PI / 2) + slightJitter;
      const usedNames = this.collectUsedBuildingNames();
      const bName = generateBuildingName(chosen.archetype, this.rng, usedNames);
      const indCtx = this.buildDistrictIndustryContext(district);
      const industryId =
        chosen.cat !== 'residential' ? pickIndustryForDistrict(chosen.cat, indCtx, this.rng) : undefined;

      this.buildings.push({
        id: `b_${this.counters.building++}`,
        name: bName,
        industryId,
        districtId: district.id,
        category: chosen.cat,
        archetype: chosen.archetype,
        x: spot.wx,
        z: spot.wz,
        baseY: spot.baseY,
        footprintW: chosen.w,
        footprintD: chosen.d,
        height: chosen.h,
        growthProgress: instantGrow ? 1 : 0.08,
        lifecycle: instantGrow ? 'active' : 'constructing',
        rotation,
        capacity,
        occupied: instantGrow ? Math.round(capacity * 0.72) : Math.round(capacity * 0.25),
        ageMonths: 0,
        vacantMonths: 0,
        cooldownUntilTick: this.tick + 18,
        statusReason: instantGrow ? '运营平稳，需求与可达性良好' : '正在按片区规划施工建设',
      });
      placedCount++;
      district.actualRatios = this.computeDistrictActualRatios(district);
    }
    this.syncDistrictPocketParks(district);
  }

  private pickArchetype(
    cat: Exclude<ZoneCategory, 'greenery'>,
    isHigh: boolean,
    baseY: number,
    nearCoast: boolean,
    avgPrice: number,
    district?: DistrictSnapshot,
    compactOnly = false,
  ): BuildingArchetype {
    const heightLimited = district?.policies.includes('height_limit') ?? false;
    const effectiveHigh = isHigh && !heightLimited;

    if (cat === 'residential') {
      // 2~3 阶高海拔山丘天然倾向低密山景别墅风貌，避免山顶堆砌突兀摩天楼
      if (baseY >= 0.85) return 'villa_hill';
      if (!effectiveHigh) {
        if (baseY >= 0.4) return 'villa_hill';
        if (nearCoast) return 'villa_coast';
        // 偏远低价低密区自然长出乡野民居，与中高价低密庭院住宅形成自然层次
        if (avgPrice <= 2.95) return 'village';
        return 'suburb_house';
      }
      if (compactOnly) return avgPrice <= 2.8 ? 'urban_village' : 'public_housing';
      if (avgPrice >= 5.2) return 'luxury_tower';
      if (avgPrice <= 2.7) return this.rng.next() < 0.5 ? 'urban_village' : 'public_housing';
      return 'mid_apt';
    }
    if (cat === 'commercial') {
      if (compactOnly || !effectiveHigh) return 'street_shop';
      return 'mall';
    }
    if (cat === 'office') {
      if (compactOnly || !effectiveHigh) return 'office_park';
      return 'cbd_tower';
    }
    // 工业：紧凑模式、高密产城混合区或禁止重工区优先使用「紧凑都市工坊」
    const noHeavy = district?.policies.includes('zero_heavy_industry') ?? false;
    const isMixedOrHigh =
      effectiveHigh || (district ? district.targetRatios.industrial <= 0.35 : false);
    if (compactOnly || isMixedOrHigh) return 'factory_urban';
    if (noHeavy) return this.rng.next() < 0.5 ? 'factory_urban' : 'factory_light';
    return this.rng.next() < 0.45 ? 'factory_heavy' : 'factory_light';
  }

  private isClearOfRoads(wx: number, wz: number, diagFootprint: number): boolean {
    const r = diagFootprint * 0.52;
    for (const e of this.roadEdges) {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const roadHalfW = e.tier === 'expressway' ? 0.78 : e.tier === 'arterial' ? 0.64 : 0.44;
      const proj = projectPointToCurve(wx, wz, [a.x, a.z], e.controlPoint, [b.x, b.z], 14);
      if (proj.dist < r + roadHalfW + 0.36) {
        return false;
      }
    }
    return true;
  }

  /** 推进 1 个固定仿真 Tick（可由 Worker 定时调用，也可由 Vitest 同步循环调用） */
  public step(force = false): void {
    if (!force && this.speed === 0) return;

    // 恢复仿真推进后立即清空撤销栈，严防时间悖论
    if (this.undoStack.length > 0) {
      this.undoStack = [];
    }

    this.tick++;
    this.runFastStep();
    if (this.tick % 6 === 0) this.runMediumStep();
    if (this.tick % 18 === 0) this.runSlowStep();
  }

  /** 构建地铁、公交与步行接驳多模态图边（严格按真实地理距离计算，含公交专用道豁免与线路拥挤阻抗） */
  private buildMultiModalTransitEdges(): { transitEdges: GraphEdge[]; lineInputs: TransitLineInput[] } {
    const transitEdges: GraphEdge[] = [];
    const lineInputs: TransitLineInput[] = [];
    const stationMap = new Map(this.transitStations.map((s) => [s.id, s]));

    // 1. 每条有效线路的站间运营边（真实地理距离）
    for (const line of this.transitLines) {
      if (line.stationIds.length < 2) continue;
      lineInputs.push({
        id: line.id,
        mode: line.mode,
        stationIds: line.stationIds,
        isLoop: line.isLoop,
        manualVehicleDelta: line.manualVehicleDelta,
        prevRidership: line.ridership,
      });

      const pairs: Array<[string, string]> = [];
      for (let i = 0; i < line.stationIds.length - 1; i++) {
        pairs.push([line.stationIds[i], line.stationIds[i + 1]]);
      }
      if (line.isLoop && line.stationIds.length >= 3) {
        pairs.push([line.stationIds[line.stationIds.length - 1], line.stationIds[0]]);
      }

      // 线路超载时增加温和广义时间惩罚（防止单条地铁无限吸客）
      const crowdPenalty = line.ridershipLoad > 0.9 ? 1 + (line.ridershipLoad - 0.9) * 1.4 : 1.0;

      for (let idx = 0; idx < pairs.length; idx++) {
        const [sidA, sidB] = pairs[idx];
        const stA = stationMap.get(sidA);
        const stB = stationMap.get(sidB);
        if (!stA || !stB) continue;
        const geoDist = Math.max(1.2, Math.hypot(stB.x - stA.x, stB.z - stA.z));

        let speed = line.mode === 'metro' ? BALANCE.sim.metroSpeed : BALANCE.sim.busSpeed;
        let roadCongestionDelay = 1.0;

        // 地面公交受沿线道路拥堵影响；但若沿线开启了公交专用道，则完全豁免道路拥堵并获得提速！
        if (line.mode === 'bus') {
          const midX = (stA.x + stB.x) / 2;
          const midZ = (stA.z + stB.z) / 2;
          let nearestEdge: InternalEdge | null = null;
          let nearestD = 6.5;
          for (const re of this.roadEdges) {
            const ra = this.roadNodes.find((n) => n.id === re.fromNodeId);
            const rb = this.roadNodes.find((n) => n.id === re.toNodeId);
            if (!ra || !rb) continue;
            const d = projectPointToCurve(midX, midZ, [ra.x, ra.z], re.controlPoint, [rb.x, rb.z], 8).dist;
            if (d < nearestD) {
              nearestD = d;
              nearestEdge = re;
            }
          }
          if (nearestEdge) {
            if (nearestEdge.hasBusLane) {
              speed *= BALANCE.sim.busLaneBonus;
              roadCongestionDelay = 1.0;
            } else {
              roadCongestionDelay = nearestEdge.delayFactor;
            }
          }
        }

        const baseTime = Math.max(0.4, geoDist / speed);
        transitEdges.push({
          id: `te_${line.id}_${idx}`,
          from: `st:${sidA}`,
          to: `st:${sidB}`,
          length: geoDist,
          capacity: line.capacity,
          baseTime,
          flow: 0,
          vcRatio: line.ridershipLoad,
          delayFactor: Number((roadCongestionDelay * crowdPenalty).toFixed(2)),
          mode: line.mode,
          lineId: line.id,
        });
      }
    }

    // 2. 站点与周边路网节点的步行接驳边（含平均候车时间折算）
    for (const st of this.transitStations) {
      const servingLines = this.transitLines.filter((l) => l.stationIds.includes(st.id) && l.stationIds.length >= 2);
      if (servingLines.length === 0) continue;
      const minWait = Math.min(...servingLines.map((l) => l.waitTimeMin));
      const accessRadius =
        st.mode === 'metro' ? BALANCE.sim.walkAccessRadiusMetro : BALANCE.sim.walkAccessRadiusBus;

      for (const rn of this.roadNodes) {
        const d = Math.hypot(rn.x - st.x, rn.z - st.z);
        if (d <= accessRadius) {
          // 步行接驳 + 半程候车时间（进站/出站各算一半）
          const accessTime = d / BALANCE.sim.walkSpeed * 0.14 + minWait * 0.25;
          transitEdges.push({
            id: `acc_${st.id}_${rn.id}`,
            from: rn.id,
            to: `st:${st.id}`,
            length: d,
            capacity: 9999,
            baseTime: Math.max(0.5, accessTime),
            flow: 0,
            vcRatio: 0,
            delayFactor: 1,
            mode: 'access',
          });
        }
      }
    }

    // 3. v0.5.2 市域客运铁路接入多模态通勤图（超高速度与大运力）
    const passengerRailStations = this.railStations.filter((s) => s.kind === 'passenger');
    if (passengerRailStations.length >= 2) {
      for (let i = 0; i < passengerRailStations.length; i++) {
        for (let j = i + 1; j < passengerRailStations.length; j++) {
          const sa = passengerRailStations[i];
          const sb = passengerRailStations[j];
          if (!this.areRailPointsConnected([sa.x, sa.z], [sb.x, sb.z])) continue;
          const dist = Math.max(2, Math.hypot(sa.x - sb.x, sa.z - sb.z));
          transitEdges.push({
            id: `rail_${sa.id}_${sb.id}`,
            from: `rs:${sa.id}`,
            to: `rs:${sb.id}`,
            length: dist,
            capacity: 4800,
            baseTime: Math.max(0.5, dist / 4.6),
            flow: 0,
            vcRatio: 0,
            delayFactor: 1,
            mode: 'rail',
            lineId: 'rail_network',
          });
        }
      }
      for (const rs of passengerRailStations) {
        for (const rn of this.roadNodes) {
          const d = Math.hypot(rn.x - rs.x, rn.z - rs.z);
          if (d <= 11.0) {
            transitEdges.push({
              id: `racc_${rs.id}_${rn.id}`,
              from: rn.id,
              to: `rs:${rs.id}`,
              length: d,
              capacity: 9999,
              baseTime: Math.max(0.5, (d / BALANCE.sim.walkSpeed) * 0.14 + 0.9),
              flow: 0,
              vcRatio: 0,
              delayFactor: 1,
              mode: 'access',
            });
          }
        }
      }
    }

    // 3. 临近不同制式站点（如地铁口 ↔ 公交站）之间的换乘步行边
    for (let i = 0; i < this.transitStations.length; i++) {
      for (let j = i + 1; j < this.transitStations.length; j++) {
        const a = this.transitStations[i];
        const b = this.transitStations[j];
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d <= 4.2) {
          transitEdges.push({
            id: `xfer_${a.id}_${b.id}`,
            from: `st:${a.id}`,
            to: `st:${b.id}`,
            length: d,
            capacity: 9999,
            baseTime: BALANCE.sim.transferPenalty + d * 0.2,
            flow: 0,
            vcRatio: 0,
            delayFactor: 1,
            mode: 'access',
          });
        }
      }
    }

    return { transitEdges, lineInputs };
  }

  /** 快频（每 1 Tick）：多模态交通分配 + 建筑陆续自然生长（非秒长） */
  private runFastStep(): void {
    // 1. 建筑平滑生长
    for (const b of this.buildings) {
      if (b.growthProgress < 1) {
        b.growthProgress = Math.min(1, b.growthProgress + 0.14);
        if (b.growthProgress >= 1) b.lifecycle = 'active';
      }
    }

    // 2. 已度过等待期的新片区每 2 Tick 陆续长出 1~2 栋新白模，带来治愈的生长节奏
    if (this.tick % 2 === 0) {
      for (const d of this.districts) {
        if (this.tick >= d.growthReadyTick) {
          this.populateDistrictBuildings(d, false, 2);
        }
      }
    }

    if (this.roadEdges.length === 0) return;

    // 3. 构建多模态图（实时检测外部连通性：孤立无连通道路与未接路片区不产生虚假车流）
    const extNodes = this.computeExternalConnectedNodes();
    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));
    const graphEdges: GraphEdge[] = this.roadEdges.map((e) => {
      const a = nodeMap.get(e.fromNodeId)!;
      const b = nodeMap.get(e.toNodeId)!;
      const len = Math.max(1, quadBezierLength([a.x, a.z], e.controlPoint, [b.x, b.z], 12));
      return {
        id: e.id,
        from: e.fromNodeId,
        to: e.toNodeId,
        length: len,
        capacity: edgeCapacityForTier(e.tier, a.junctionType, b.junctionType),
        baseTime: edgeBaseTime(len, e.tier),
        flow: e.flow,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
        mode: 'road',
        hasBusLane: e.hasBusLane,
      };
    });

    const { transitEdges, lineInputs } = this.buildMultiModalTransitEdges();

    const districtNode = new Map<string, string>();
    for (const d of this.districts) {
      const st = this.getDistrictRoadStatus(d, extNodes);
      if (st.hasRoadAccess && st.nearNodeId) {
        districtNode.set(d.id, st.nearNodeId);
      }
    }

    const odRequests: ODRequest[] = [];
    const totalJobs = Math.max(1, this.districts.reduce((s, d) => s + d.jobs, 0));

    for (const origin of this.districts) {
      const fromId = districtNode.get(origin.id);
      if (!fromId || origin.population <= 0) continue;
      for (const dest of this.districts) {
        const toId = districtNode.get(dest.id);
        if (!toId || dest.jobs <= 0 || fromId === toId) continue;
        const vol = origin.population * 0.24 * (dest.jobs / totalJobs);
        if (vol > 2) {
          odRequests.push({
            fromNodeId: fromId,
            toNodeId: toId,
            volume: vol,
            fromLabel: origin.name,
            toLabel: dest.name,
            fromDistrictId: origin.id,
            toDistrictId: dest.id,
            kind: 'commute',
          });
        }
      }
    }

    // 仅当存在至少 2 个实际有路相连的外部出入口时，才产生穿境外部车流；同时加入有居民/岗位片区与外部通道间的对外通勤车流
    const activeExternalNodes = this.roadNodes.filter((n) => n.isExternal && extNodes.has(n.id));
    if (activeExternalNodes.length >= 2) {
      odRequests.push({
        fromNodeId: activeExternalNodes[0].id,
        toNodeId: activeExternalNodes[activeExternalNodes.length - 1].id,
        volume: 85 + this.districts.length * 18,
        fromLabel: '外部通道（入境）',
        toLabel: '外部通道（出境）',
        kind: 'through',
      });
    }
    if (activeExternalNodes.length >= 1) {
      const extAnchor = activeExternalNodes[0].id;
      // v0.5.2 刷新铁路外部连通状态，统计各货运站对周边工业对外重卡的分流减负
      const extRailNodes = this.computeRailExternalConnectedNodes();
      for (const rs of this.railStations) {
        rs.connectedToExternal = this.isPointOnRailNodeSet(rs.x, rs.z, extRailNodes);
        rs.dailyFreightTons = 0;
        rs.dailyPassengers = 0;
        rs.servedDistrictCount = 0;
      }
      const activeFreightStations = this.railStations.filter(
        (rs) => rs.kind === 'freight' && rs.connectedToExternal,
      );
      const activePassengerStations = this.railStations.filter((rs) => rs.kind === 'passenger');

      for (const d of this.districts) {
        const dNode = districtNode.get(d.id);
        if (!dNode || dNode === extAnchor) continue;
        let extVol = d.population * 0.08 + d.jobs * 0.06;

        // 工业/商贸片区若 18 格内有接通外部国铁的货运站，最多分流 65% 对外重卡车流上铁路专列
        if (activeFreightStations.length > 0 && d.jobs > 0) {
          let nearFreight: RailStationItem | null = null;
          let bestDist = 18.5;
          for (const fs of activeFreightStations) {
            const dist = Math.hypot(fs.x - d.center[0], fs.z - d.center[1]);
            if (dist < bestDist) {
              bestDist = dist;
              nearFreight = fs;
            }
          }
          if (nearFreight) {
            const indShare = Math.max(0.22, d.actualRatios.industrial + d.targetRatios.industrial * 0.5);
            const divertRatio = Math.min(0.65, 0.28 + indShare * 0.45);
            const diverted = extVol * divertRatio;
            extVol = Math.max(1, extVol - diverted);
            nearFreight.dailyFreightTons += Math.round(diverted * 14);
            nearFreight.servedDistrictCount += 1;
          }
        }

        // 客运站统计周边服务片区与城际/市域客流
        for (const ps of activePassengerStations) {
          if (Math.hypot(ps.x - d.center[0], ps.z - d.center[1]) <= 14) {
            ps.servedDistrictCount += 1;
            const factor = ps.connectedToExternal ? 0.22 : 0.1;
            ps.dailyPassengers += Math.round((d.population * 0.6 + d.jobs * 0.4) * factor);
          }
        }

        if (extVol > 2) {
          odRequests.push({
            fromNodeId: dNode,
            toNodeId: extAnchor,
            volume: extVol,
            fromLabel: d.name,
            toLabel: '外部世界通道',
            fromDistrictId: d.id,
            kind: 'external',
          });
        }
      }
    }

    const res = assignTrafficFlows(this.roadNodes, graphEdges, odRequests, transitEdges, lineInputs);
    this.avgCommuteMin = Number(Math.max(7.5, Math.min(65, res.avgTravelTime * 1.45)).toFixed(1));
    this.transitShare = res.transitShare;

    // 回写道路状态：
    // 1. 不连通的孤立道路强制清零（绝无幽灵车）；
    // 2. 已连通外部世界、且紧邻有居民/岗位的活跃片区的支路与沿街干道，叠加真实社区出入微循环车流
    this.roadFlowBreakdown.clear();
    const byId = new Map(graphEdges.map((g) => [g.id, g]));
    for (const e of this.roadEdges) {
      const g = byId.get(e.id);
      const isExtConnected = extNodes.has(e.fromNodeId) && extNodes.has(e.toNodeId);
      if (!isExtConnected) {
        e.flow = 0;
        e.vcRatio = 0;
        e.delayFactor = 1;
        continue;
      }

      let localAccessFlow = 0;
      const localParts: Array<{ district: DistrictSnapshot; vol: number }> = [];
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (a && b) {
        const midX = (a.x + b.x) / 2;
        const midZ = (a.z + b.z) / 2;
        for (const d of this.districts) {
          const activity = d.population + d.jobs;
          if (activity <= 0) continue;
          const [minX, minZ, maxX, maxZ] = d.bounds;
          const cx = Math.max(minX, Math.min(maxX, midX));
          const cz = Math.max(minZ, Math.min(maxZ, midZ));
          if (e.autoDistrictId === d.id || Math.hypot(midX - cx, midZ - cz) <= 4.2) {
            const lv = Math.min(90, activity * 0.045);
            localAccessFlow += lv;
            localParts.push({ district: d, vol: lv });
          }
        }
      }

      const rawFlow = (g?.flow ?? 0) + localAccessFlow;
      if (rawFlow < 0.4) {
        e.flow = 0;
        e.vcRatio = 0;
        e.delayFactor = 1;
      } else {
        const cap = g?.capacity ?? edgeCapacityForTier(e.tier);
        e.flow = rawFlow;
        e.vcRatio = Number(Math.min(1.8, rawFlow / Math.max(1, cap)).toFixed(2));
        e.delayFactor = Number(
          (1 + BALANCE.sim.bprAlpha * Math.pow(e.vcRatio, BALANCE.sim.bprBeta)).toFixed(2),
        );

        // 汇总该路段的起讫点车流来源（按车流量降序，供道路诊断卡清晰定位主要/次要来源）
        const odBucket = res.edgeODMap.get(e.id);
        const combined: Array<{
          fromLabel: string;
          toLabel: string;
          volume: number;
          kind: 'commute' | 'external' | 'through' | 'local';
          fromDistrictId?: string;
          toDistrictId?: string;
        }> = [];
        if (odBucket) {
          for (const item of odBucket.values()) {
            if (item.volume >= 1) combined.push({ ...item });
          }
        }
        for (const lp of localParts) {
          if (lp.vol >= 1) {
            combined.push({
              fromLabel: lp.district.name,
              toLabel: e.autoDistrictId === lp.district.id ? '本区内部出行' : '本区出入接驳',
              volume: lp.vol,
              kind: 'local',
              fromDistrictId: lp.district.id,
            });
          }
        }
        combined.sort((x, y) => y.volume - x.volume);
        const totalSrc = Math.max(1, combined.reduce((s, item) => s + item.volume, 0));
        const topSources = combined.slice(0, 5).map((item) => ({
          fromLabel: item.fromLabel,
          toLabel: item.toLabel,
          volume: Math.max(1, Math.round((item.volume / totalSrc) * rawFlow)),
          share: Math.round((item.volume / totalSrc) * 100),
          kind: item.kind,
          fromDistrictId: item.fromDistrictId,
          toDistrictId: item.toDistrictId,
        }));
        this.roadFlowBreakdown.set(e.id, topSources);
      }
    }

    // 回写公交与地铁线路运营状态
    for (const line of this.transitLines) {
      const tr = res.transitResults.get(line.id);
      if (tr) {
        line.ridership = tr.ridership;
        line.capacity = tr.capacity;
        line.ridershipLoad = tr.ridershipLoad;
        line.trainCount = tr.trainCount;
        line.waitTimeMin = tr.waitTimeMin;
        line.status = tr.status;
      } else {
        line.ridership = 0;
        line.ridershipLoad = 0;
        line.status = 'smooth';
      }
    }
  }

  /** 中频（每 6 Tick = 1 模拟月）：JobPower、两场价格、家庭群组就业与迁入、自动财政 */
  private runMediumStep(): void {
    // 1. 构建多模态邻接表（道路 + 地铁 + 公交）供单源 Dijkstra 算通勤衰减与轨交可达性红利
    const adjacency = new Map<string, GraphEdge[]>();
    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));
    for (const n of this.roadNodes) adjacency.set(n.id, []);
    for (const e of this.roadEdges) {
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;
      const len = Math.max(1, quadBezierLength([a.x, a.z], e.controlPoint, [b.x, b.z], 10));
      const ge: GraphEdge = {
        id: e.id,
        from: e.fromNodeId,
        to: e.toNodeId,
        length: len,
        capacity: edgeCapacityForTier(e.tier, a.junctionType, b.junctionType),
        baseTime: edgeBaseTime(len, e.tier),
        flow: e.flow,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
        mode: 'road',
      };
      adjacency.get(e.fromNodeId)?.push(ge);
      adjacency.get(e.toNodeId)?.push(ge);
    }
    const { transitEdges } = this.buildMultiModalTransitEdges();
    for (const te of transitEdges) {
      if (!adjacency.has(te.from)) adjacency.set(te.from, []);
      if (!adjacency.has(te.to)) adjacency.set(te.to, []);
      adjacency.get(te.from)!.push(te);
      adjacency.get(te.to)!.push(te);
    }

    // 2. 统计每个片区的住房容量、岗位容量、实际在岗与真实招聘空缺
    const districtResCap = new Map<string, number>();
    const districtJobCap = new Map<string, number>();
    const districtActiveJobs = new Map<string, number>();
    const districtVacancies = new Map<string, number>();

    for (const d of this.districts) {
      districtResCap.set(d.id, 0);
      districtJobCap.set(d.id, 0);
      districtActiveJobs.set(d.id, 0);
      districtVacancies.set(d.id, 0);
    }

    for (const b of this.buildings) {
      if (b.lifecycle === 'vacant') continue;
      if (b.category === 'residential') {
        districtResCap.set(b.districtId, (districtResCap.get(b.districtId) ?? 0) + b.capacity);
      } else {
        districtJobCap.set(b.districtId, (districtJobCap.get(b.districtId) ?? 0) + b.capacity);
        const active = Math.min(b.capacity, b.occupied);
        const vac = Math.max(0, b.capacity - active);
        districtActiveJobs.set(b.districtId, (districtActiveJobs.get(b.districtId) ?? 0) + active);
        districtVacancies.set(b.districtId, (districtVacancies.get(b.districtId) ?? 0) + vac);
      }
    }

    const totalJobCap = Array.from(districtJobCap.values()).reduce((a, b) => a + b, 0);
    const totalPop = this.cohorts.reduce((a, c) => a + c.population, 0);
    const cityEmploymentRatio = totalPop > 0 ? Math.min(1, totalJobCap / Math.max(1, totalPop * 0.65)) : 1;

    // 3. 逐片区计算修正版 JobPower ∈ [0,1] 与两场价格（严守外部连通性：断联无人口流入，无路无法投入使用）
    const extNodes = this.computeExternalConnectedNodes();
    if (extNodes.size === 0 && this.districts.length > 0) {
      const lastWarn = this.eventCooldowns['ext_disconnected'] ?? -999;
      if (this.tick - lastWarn >= 30) {
        this.eventCooldowns['ext_disconnected'] = this.tick;
        this.pushEvent('warning', '外部断联', '城市与外部世界的连接公路已断开，新居民与建材暂无法流入');
      }
    }

    for (const d of this.districts) {
      const roadStatus = this.getDistrictRoadStatus(d, extNodes);
      const originNode = roadStatus.hasRoadAccess ? roadStatus.nearNodeId : null;
      const distMap = originNode ? runSingleSourceDijkstra(originNode, adjacency).dist : new Map<string, number>();

      let rawJob = 0;
      if (roadStatus.hasRoadAccess) {
        for (const other of this.districts) {
          const otherStatus = this.getDistrictRoadStatus(other, extNodes);
          if (!otherStatus.hasRoadAccess) continue;
          const destNode = otherStatus.nearNodeId;
          const travel = other.id === d.id ? 2 : destNode ? (distMap.get(destNode) ?? 45) : 45;
          const active = districtActiveJobs.get(other.id) ?? 0;
          const vac = districtVacancies.get(other.id) ?? 0;
          const effectiveJobs = active + BALANCE.sim.vacancyJobWeight * vac;
          const wageWeight = other.targetRatios.office > 0.25 ? 1.8 : other.targetRatios.industrial > 0.4 ? 1.0 : 1.3;
          rawJob += effectiveJobs * wageWeight * Math.exp(-0.065 * travel);
        }
      }

      // 归一化至 [0,1] 并引入对数饱和
      const jobPower = Math.max(0, Math.min(1, Math.log(1 + rawJob / 350) / Math.log(1 + 25)));

      // 基础地价场（自然临水 + 自动基础学校 + 特色大学/大型公园辐射 + 绿地 + 轨交/公交站点TOD红利 - 工业噪音）
      const nearWater = d.center[0] < -3 ? 0.22 : 0.08;
      let uniBonus = 0;
      let parkBonus = 0;
      for (const lm of this.landmarks) {
        const dist = Math.hypot(lm.x - d.center[0], lm.z - d.center[1]);
        if (dist <= lm.radius) {
          const factor = 1 - dist / (lm.radius * 1.35);
          if (lm.kind === 'university') uniBonus = Math.max(uniBonus, factor * (0.12 + lm.level * 0.025));
          else parkBonus = Math.max(parkBonus, factor * 0.14);
        }
      }
      const hasSchoolNow = d.population >= 300 || uniBonus > 0;
      d.hasAutoSchool = hasSchoolNow;
      const schoolBonus = hasSchoolNow ? 0.16 : 0.04;
      const greenBonus = d.targetRatios.greenery * 0.4;
      const indPenalty = Math.max(0, d.targetRatios.industrial * 0.25 - parkBonus * 0.5);
      const hasMetroAccess = this.transitStations.some(
        (st) =>
          st.mode === 'metro' &&
          this.transitLines.some((l) => l.stationIds.includes(st.id) && l.stationIds.length >= 2) &&
          Math.hypot(st.x - d.center[0], st.z - d.center[1]) <= BALANCE.sim.walkAccessRadiusMetro,
      );
      const hasBusAccess = this.transitStations.some(
        (st) =>
          st.mode === 'bus' &&
          this.transitLines.some((l) => l.stationIds.includes(st.id) && l.stationIds.length >= 2) &&
          Math.hypot(st.x - d.center[0], st.z - d.center[1]) <= BALANCE.sim.walkAccessRadiusBus,
      );
      const transitBonus = hasMetroAccess ? 0.14 : hasBusAccess ? 0.06 : 0;
      const landValue = Math.max(
        0.18,
        Math.min(1, 0.42 + nearWater + schoolBonus + uniBonus + parkBonus + greenBonus + transitBonus - indPenalty),
      );

      const cohort = this.cohorts.find((c) => c.districtId === d.id);
      const resCap = districtResCap.get(d.id) ?? 0;

      // 人口迁入受住房容量 + JobPower + 外部世界道路连通性三重约束
      // 若外部连接路被删掉或本片区未连通外部世界，则绝无新人口流入！
      if (cohort) {
        const targetPop = roadStatus.hasRoadAccess
          ? Math.round(resCap * Math.min(0.98, 0.32 + 0.68 * jobPower))
          : 0;
        let delta = Math.round((targetPop - cohort.population) * 0.48);
        if (!roadStatus.connectedToExternal && delta > 0) {
          delta = 0;
        }
        cohort.population = Math.max(0, Math.min(resCap, cohort.population + delta));
        cohort.employed = roadStatus.hasRoadAccess
          ? Math.round(cohort.population * 0.62 * cityEmploymentRatio)
          : 0;
        cohort.housingDemand = targetPop;
        d.population = cohort.population;
        d.employed = cohort.employed;
      }

      // 住房供需约束（防止脱离购买力的无限通胀）
      const occupancy = resCap > 0 ? d.population / resCap : 0;
      const demandMult = 0.8 + 0.4 * Math.min(1.1, occupancy);
      const rawPrice = 11.5 * landValue * (0.35 + 0.65 * jobPower) * demandMult;
      d.avgPrice = Number(Math.max(1.4, Math.min(12.5, rawPrice)).toFixed(2));
      d.jobs = roadStatus.hasRoadAccess ? (districtJobCap.get(d.id) ?? 0) : 0;
      d.hasAutoSchool = d.population >= 300 || uniBonus > 0;
      d.dominantIndustries = this.computeDistrictDominantIndustries(d);
    }

    // 3.5 更新特色大学/公园月龄与大学自动等级演化（Lv.1 → Lv.4）
    for (const lm of this.landmarks) {
      lm.ageMonths++;
      if (lm.kind === 'university') {
        const nearbyActivity = this.districts
          .filter((d) => Math.hypot(d.center[0] - lm.x, d.center[1] - lm.z) <= lm.radius)
          .reduce((acc, d) => acc + d.population + d.jobs, 0);
        const targetLv =
          nearbyActivity >= 2600 ? 4 : nearbyActivity >= 1400 ? 3 : nearbyActivity >= 600 ? 2 : 1;
        if (targetLv > lm.level) {
          lm.level = targetLv;
          this.pushEvent(
            'positive',
            '高校升级',
            `「${lm.name}」依托周边产城活力升格为 Lv.${lm.level} 重点高校，人才辐射力进一步增强`,
            { x: lm.x, z: lm.z, overlay: 'education', inspectKind: 'landmark', inspectId: lm.id },
          );
        }
      }
    }

    // 4. 更新建筑实际在岗/入住与轻量生命周期（带滞回带宽、复工实时容量扣减与防同步震荡冷却）
    const districtMap = new Map(this.districts.map((d) => [d.id, d]));
    const cohortMap = new Map(this.cohorts.map((c) => [c.districtId, c]));
    for (const d of this.districts) {
      d.actualRatios = this.computeDistrictActualRatios(d);
    }

    // 实时追踪已激活的岗位/住房容量，防止多栋空置楼宇在同一月同时误判回暖而“集体一闪一闪”
    let runningJobCap = totalJobCap;
    const runningResCap = new Map(districtResCap);
    const newlyVacantPerDistrict = new Map<string, number>();

    for (const b of this.buildings) {
      b.ageMonths = (b.ageMonths ?? 0) + 1;
      b.vacantMonths = b.vacantMonths ?? 0;
      b.cooldownUntilTick = b.cooldownUntilTick ?? 0;

      const d = districtMap.get(b.districtId);
      const roadSt = d ? this.getDistrictRoadStatus(d, extNodes) : { hasRoadAccess: false, connectedToExternal: false };

      if (b.lifecycle === 'constructing' || b.lifecycle === 'upgrading') {
        continue;
      }

      if (b.lifecycle === 'vacant') {
        b.occupied = 0;
        let canRecover = false;
        // 至少空置满 2 个月且度过状态冷却期，才评估原位复工（彻底杜绝单月反复闪烁）
        if (d && roadSt.hasRoadAccess && b.vacantMonths >= 2 && this.tick >= b.cooldownUntilTick) {
          if (b.category === 'residential') {
            const cap = runningResCap.get(d.id) ?? 0;
            const cohort = cohortMap.get(d.id);
            const occ = cap + b.capacity > 0 ? d.population / (cap + b.capacity) : 0;
            canRecover =
              occ >= 0.5 ||
              (roadSt.connectedToExternal && Boolean(cohort && cohort.housingDemand > cap + 15));
          } else {
            const projectedJobFill =
              runningJobCap + b.capacity > 0 ? (totalPop * 0.62) / (runningJobCap + b.capacity) : 0;
            canRecover = projectedJobFill >= 0.42;
          }
        }
        if (canRecover) {
          b.lifecycle = 'active';
          b.vacantMonths = 0;
          b.cooldownUntilTick = this.tick + 24; // 复工后至少稳定运营 4 个月
          b.occupied = Math.round(b.capacity * 0.45);
          b.statusReason = '周边需求回暖，已原位重新入驻';
          // 立即计入实时活跃容量，阻止后续空置楼宇同一月蜂拥复工
          if (b.category === 'residential') {
            runningResCap.set(b.districtId, (runningResCap.get(b.districtId) ?? 0) + b.capacity);
          } else {
            runningJobCap += b.capacity;
          }
        } else {
          b.vacantMonths++;
          b.statusReason = roadSt.hasRoadAccess
            ? `已连续空置 ${b.vacantMonths} 个月，等待需求回暖或自发更新`
            : '所属片区未连通道路，暂处于空置状态';
        }
        continue;
      }

      // lifecycle === 'active'
      if (!d || !roadSt.hasRoadAccess) {
        b.occupied = 0;
      } else if (b.category === 'residential') {
        const cap = Math.max(1, runningResCap.get(b.districtId) ?? 1);
        const rate = Math.min(1, d.population / cap);
        b.occupied = Math.round(b.capacity * rate);
      } else {
        const jobFill = runningJobCap > 0 ? Math.min(1, (totalPop * 0.62) / runningJobCap) : 0;
        b.occupied = Math.round(b.capacity * jobFill);
      }

      const fillRate = b.capacity > 0 ? b.occupied / b.capacity : 0;
      const lowThreshold = b.category === 'residential' ? 0.22 : 0.14;
      const isColdStartRecruiting = b.category !== 'residential' && b.ageMonths < 6;
      const underProtectionCooldown = this.tick < b.cooldownUntilTick;

      if (!roadSt.hasRoadAccess || (!isColdStartRecruiting && !underProtectionCooldown && fillRate < lowThreshold)) {
        b.vacantMonths++;
        const distVacCount = newlyVacantPerDistrict.get(b.districtId) ?? 0;
        // 断路直接空置；供过于求时每个片区每月至多 1 栋有序转空置，避免整片商办同步熄灯闪烁
        const canFlipVacant = !roadSt.hasRoadAccess || distVacCount < 1;
        if (b.vacantMonths >= 2 && canFlipVacant) {
          b.lifecycle = 'vacant';
          b.occupied = 0;
          b.cooldownUntilTick = this.tick + 12; // 空置后至少保持 2 个月再评估复工
          newlyVacantPerDistrict.set(b.districtId, distVacCount + 1);
          if (b.category === 'residential') {
            runningResCap.set(b.districtId, Math.max(0, (runningResCap.get(b.districtId) ?? 0) - b.capacity));
          } else {
            runningJobCap = Math.max(0, runningJobCap - b.capacity);
          }
          b.statusReason = roadSt.hasRoadAccess
            ? '连续多月入住/在岗偏低，进入空置待入驻'
            : '道路未连通，建筑转入空置状态';
        } else {
          b.statusReason = '近期需求偏弱，入住/在岗率偏低';
        }
      } else {
        b.vacantMonths = 0;
        b.statusReason =
          isColdStartRecruiting && fillRate < 0.3
            ? '新建产业招聘冷启动中，正吸引周边劳动力'
            : fillRate >= 0.8
              ? '使用率饱满，周边就业与交通可达性良好'
              : '运营平稳，需求与可达性良好';
      }
    }

    // 5. 自动财政稳态结算（无升级契税套利，纯靠稳态税收 - 路网维护）
    const taxIncome = this.districts.reduce((acc, d) => acc + d.population * 0.008 * d.avgPrice + d.jobs * 0.012, 0);
    const roadMaint = this.roadEdges.length * 1.4;
    this.monthlyNet = Math.round(taxIncome - roadMaint);
    this.treasury = Math.max(-500, Math.round(this.treasury + this.monthlyNet));

    // 5.5 记录城市与各片区月度历史趋势（供轻量 SVG 图表使用，保留最近 18 / 12 个模拟月）
    const mLabel = this.simDateLabel();
    const snapPop = this.districts.reduce((s, d) => s + d.population, 0);
    const snapJobs = this.districts.reduce((s, d) => s + d.jobs, 0);
    const snapPrice =
      this.districts.length > 0
        ? Number((this.districts.reduce((s, d) => s + d.avgPrice, 0) / this.districts.length).toFixed(2))
        : 0;
    const lastCityPt = this.cityHistory[this.cityHistory.length - 1];
    if (!lastCityPt || lastCityPt.monthLabel !== mLabel) {
      this.cityHistory.push({
        monthLabel: mLabel,
        population: snapPop,
        jobs: snapJobs,
        avgPrice: snapPrice,
        avgCommuteMin: this.avgCommuteMin,
        transitShare: Math.round(this.transitShare * 100),
        monthlyNet: this.monthlyNet,
      });
      if (this.cityHistory.length > 18) this.cityHistory.shift();
    } else {
      lastCityPt.population = snapPop;
      lastCityPt.jobs = snapJobs;
      lastCityPt.avgPrice = snapPrice;
      lastCityPt.avgCommuteMin = this.avgCommuteMin;
      lastCityPt.transitShare = Math.round(this.transitShare * 100);
      lastCityPt.monthlyNet = this.monthlyNet;
    }

    for (const d of this.districts) {
      d.housingCapacity = districtResCap.get(d.id) ?? 0;
      let hist = this.districtHistory.get(d.id);
      if (!hist) {
        hist = [];
        this.districtHistory.set(d.id, hist);
      }
      const lastD = hist[hist.length - 1];
      if (!lastD || lastD.monthLabel !== mLabel) {
        hist.push({
          monthLabel: mLabel,
          population: d.population,
          jobs: d.jobs,
          avgPrice: d.avgPrice,
        });
        if (hist.length > 12) hist.shift();
      } else {
        lastD.population = d.population;
        lastD.jobs = d.jobs;
        lastD.avgPrice = d.avgPrice;
      }
    }

    // 6. 检测真实拥堵预警并写入新闻条（带冷却防刷屏）
    const worstRoad = [...this.roadEdges].sort((a, b) => b.vcRatio - a.vcRatio)[0];
    if (worstRoad && worstRoad.vcRatio >= BALANCE.sim.vcWarningThreshold) {
      const last = this.eventCooldowns[`cong_${worstRoad.id}`] ?? -999;
      if (this.tick - last >= 24) {
        this.eventCooldowns[`cong_${worstRoad.id}`] = this.tick;
        const a = this.roadNodes.find((n) => n.id === worstRoad.fromNodeId);
        const b = this.roadNodes.find((n) => n.id === worstRoad.toNodeId);
        this.pushEvent(
          'warning',
          '容量预警',
          `「${worstRoad.name}」容量压力达 ${worstRoad.vcRatio.toFixed(2)}，建议增修平行道路分流`,
          a && b
            ? {
                x: (a.x + b.x) / 2,
                z: (a.z + b.z) / 2,
                overlay: 'traffic',
                inspectKind: 'road',
                inspectId: worstRoad.id,
              }
            : undefined,
        );
      }
    }
  }

  /** 原位变换单栋建筑（用于渐进比例更新、升密、逆生长降密与经济分化） */
  private transformBuildingInPlace(
    b: BuildingRenderItem,
    district: DistrictSnapshot,
    nextCat: Exclude<ZoneCategory, 'greenery'>,
    nextArchetype: BuildingArchetype,
    reason: string,
    isUpgrade: boolean,
  ): boolean {
    const spec = ARCHETYPE_SPECS[nextArchetype];
    let w = Math.min(b.footprintW * 1.08, spec.baseW * 0.96);
    let d = Math.min(b.footprintD * 1.08, spec.baseD * 0.96);
    if (!this.canPlaceFootprint(district, b.x, b.z, w, d)) {
      // 若扩宽后触及边界或道路红线，则沿用原建筑安全占地尺寸完成原位更新
      w = Math.min(b.footprintW, spec.baseW);
      d = Math.min(b.footprintD, spec.baseD);
      if (!this.canPlaceFootprint(district, b.x, b.z, w, d)) return false;
    }

    const h = this.rng.range(spec.minH, spec.maxH);
    const nextCap = this.computeBuildingCapacity(nextCat, nextArchetype);
    const usedNames = this.collectUsedBuildingNames();
    b.name = generateBuildingName(nextArchetype, this.rng, usedNames);
    b.industryId =
      nextCat !== 'residential'
        ? pickIndustryForDistrict(nextCat, this.buildDistrictIndustryContext(district), this.rng)
        : undefined;
    b.category = nextCat;
    b.archetype = nextArchetype;
    b.footprintW = w;
    b.footprintD = d;
    b.height = h;
    b.capacity = nextCap;
    b.occupied = Math.min(nextCap, Math.max(Math.round(nextCap * 0.35), Math.round(b.occupied * 0.6)));
    b.growthProgress = 0.28;
    b.lifecycle = isUpgrade ? 'upgrading' : 'constructing';
    b.vacantMonths = 0;
    b.cooldownUntilTick = this.tick + 30;
    b.statusReason = reason;
    district.actualRatios = this.computeDistrictActualRatios(district);
    return true;
  }

  /** 慢频（每 18 Tick = 3 模拟月）：建筑补建、渐进比例更新与双向升降密（严守保护条件与冷却） */
  private runSlowStep(): void {
    const extNodes = this.computeExternalConnectedNodes();

    for (const d of this.districts) {
      const roadSt = this.getDistrictRoadStatus(d, extNodes);
      if (roadSt.connectedToExternal) {
        this.populateDistrictBuildings(d, false);
      }

      const distBuildings = this.buildings.filter((b) => b.districtId === d.id);
      if (distBuildings.length === 0) continue;

      const isLocked = d.freedom === 'locked';
      const heightLimited = d.policies.includes('height_limit');
      const nearCoast = d.center[0] < this.terrain.features.riverBaseX;

      // 0. 长期空置自动清拆腾地：已断路、或非锁定的长期空置低密/持续荒废 >= 9 月建筑温和自动拆除腾地（活跃高密楼优先在规则 2 尝试逆生长降密）
      const abandoned = distBuildings
        .filter((b) => {
          if (b.lifecycle !== 'vacant') return false;
          const vm = b.vacantMonths ?? 0;
          if (vm < 6) return false;
          if (!roadSt.connectedToExternal) return true;
          if (isLocked) return false;
          const isHigh = ARCHETYPE_SPECS[b.archetype]?.isHighDensity ?? false;
          if (!isHigh) return true;
          return vm >= 9;
        })
        .sort((a, b) => (b.vacantMonths ?? 0) - (a.vacantMonths ?? 0))[0];
      if (abandoned) {
        this.buildings = this.buildings.filter((b) => b.id !== abandoned.id);
        d.actualRatios = this.computeDistrictActualRatios(d);
        const lastClr = this.eventCooldowns[`clear_${d.id}`] ?? -999;
        if (this.tick - lastClr >= 54) {
          this.eventCooldowns[`clear_${d.id}`] = this.tick;
          this.pushEvent('info', '空置清拆', `「${d.name}」长期空置建筑「${abandoned.name ?? '旧楼'}」已自动拆除腾地`, {
            x: d.center[0],
            z: d.center[1],
            inspectKind: 'district',
            inspectId: d.id,
          });
        }
        continue;
      }

      // 1. 渐进比例更新（仅连通外部世界的活跃片区执行）
      if (!roadSt.connectedToExternal) continue;
      const actual = this.computeDistrictActualRatios(d);
      const cats: Array<Exclude<ZoneCategory, 'greenery'>> = ['residential', 'commercial', 'office', 'industrial'];
      let maxDeficitCat: Exclude<ZoneCategory, 'greenery'> | null = null;
      let maxDeficit = 0.08;
      let maxSurplusCat: Exclude<ZoneCategory, 'greenery'> | null = null;
      let maxSurplus = 0.08;

      for (const c of cats) {
        const diff = d.targetRatios[c] - actual[c];
        if (d.targetRatios[c] > 0.01 && diff > maxDeficit) {
          maxDeficit = diff;
          maxDeficitCat = c;
        }
        if (-diff > maxSurplus) {
          maxSurplus = -diff;
          maxSurplusCat = c;
        }
      }

      if (maxDeficitCat && maxSurplusCat && maxDeficitCat !== maxSurplusCat) {
        const surplusTarget = d.targetRatios[maxSurplusCat];
        const candidates = distBuildings
          .filter((b) => {
            if (b.category !== maxSurplusCat) return false;
            if (this.tick < (b.cooldownUntilTick ?? 0)) return false;
            if (b.lifecycle === 'constructing' || b.lifecycle === 'upgrading') return false;
            if (b.lifecycle === 'vacant') return true;
            const fill = b.capacity > 0 ? b.occupied / b.capacity : 0;
            // 健康满载（>= 75%）且目标比例非 0 的建筑受保护不被强拆
            if (surplusTarget > 0.01 && fill >= 0.75) return false;
            return (b.ageMonths ?? 0) >= 2;
          })
          .sort((a, b) => {
            // 空置优先，其次入住率低、楼龄长者优先
            const aVac = a.lifecycle === 'vacant' ? 0 : 1;
            const bVac = b.lifecycle === 'vacant' ? 0 : 1;
            if (aVac !== bVac) return aVac - bVac;
            return (b.ageMonths ?? 0) - (a.ageMonths ?? 0);
          });

        if (candidates.length > 0) {
          const victim = candidates[0];
          const isHigh = d.density === 'high' && !heightLimited;
          const nextArch = this.pickArchetype(maxDeficitCat, isHigh, victim.baseY, nearCoast, d.avgPrice, d, true);
          this.transformBuildingInPlace(
            victim,
            d,
            maxDeficitCat,
            nextArch,
            '随片区功能规划调整，已原位渐进更新',
            false,
          );
          continue; // 本慢周期该片区已完成 1 次渐进更新
        }
      }

      // 严格锁定片区禁止自动升降密
      if (isLocked) continue;

      // 2. 反向降密（高密 → 中低密）：持续空置 >= 3 个月的高密楼宇自发逆生长降密
      const vacantHigh = distBuildings.find(
        (b) =>
          ARCHETYPE_SPECS[b.archetype]?.isHighDensity &&
          (b.vacantMonths ?? 0) >= 3 &&
          this.tick >= (b.cooldownUntilTick ?? 0) &&
          b.lifecycle === 'vacant',
      );
      if (vacantHigh) {
        const downArch: BuildingArchetype =
          vacantHigh.category === 'office'
            ? 'office_park'
            : vacantHigh.category === 'commercial'
              ? 'street_shop'
              : vacantHigh.baseY >= 0.4
                ? 'villa_hill'
                : 'suburb_house';
        if (
          this.transformBuildingInPlace(
            vacantHigh,
            d,
            vacantHigh.category,
            downArch,
            '持续高空置，已自发逆生长为中低密建筑',
            false,
          )
        ) {
          const lastEvt = this.eventCooldowns[`downgrade_${d.id}`] ?? -999;
          if (this.tick - lastEvt >= 54) {
            this.eventCooldowns[`downgrade_${d.id}`] = this.tick;
            this.pushEvent('info', '自发降密', `「${d.name}」部分空置高密建筑正温和回调为低密风貌`, {
              x: vacantHigh.x,
              z: vacantHigh.z,
              inspectKind: 'building',
              inspectId: vacantHigh.id,
            });
          }
          continue;
        }
      }

      // 3. 高密低经济自然分化：高密住宅在低房价片区自然转为平价紧凑公寓 / 城中村（不赋予保障房政策属性）
      if (d.avgPrice < 2.7) {
        const overBuiltRes = distBuildings.find(
          (b) =>
            (b.archetype === 'luxury_tower' || b.archetype === 'mid_apt') &&
            (b.vacantMonths ?? 0) >= 2 &&
            this.tick >= (b.cooldownUntilTick ?? 0),
        );
        if (overBuiltRes) {
          const diffArch: BuildingArchetype = this.rng.next() < 0.5 ? 'public_housing' : 'urban_village';
          this.transformBuildingInPlace(
            overBuiltRes,
            d,
            'residential',
            diffArch,
            '片区均价偏低，已自然分化为平价紧凑住宅',
            false,
          );
          continue;
        }
      }

      // 4. 正向升密（低密 → 高密）：高房价 + 活跃人气 + 未限高 + 非高海拔山顶
      if (!heightLimited && d.avgPrice > 4.6 && (d.population > 160 || d.jobs > 180)) {
        const readyLow = distBuildings.find((b) => {
          if (ARCHETYPE_SPECS[b.archetype]?.isHighDensity) return false;
          if (b.category === 'industrial') return false;
          if (b.baseY >= 0.85) return false;
          if (b.lifecycle !== 'active') return false;
          if (this.tick < (b.cooldownUntilTick ?? 0)) return false;
          const fill = b.capacity > 0 ? b.occupied / b.capacity : 0;
          return fill >= 0.78;
        });
        if (readyLow) {
          const upArch: BuildingArchetype =
            readyLow.category === 'office'
              ? 'cbd_tower'
              : readyLow.category === 'commercial'
                ? 'mall'
                : d.avgPrice >= 6.4
                  ? 'luxury_tower'
                  : 'mid_apt';
          if (
            this.transformBuildingInPlace(
              readyLow,
              d,
              readyLow.category,
              upArch,
              '周边房价与需求强劲，已自发升密更新',
              true,
            )
          ) {
            if (d.density === 'low') d.density = 'high';
            const lastEvt = this.eventCooldowns[`upgrade_${d.id}`] ?? -999;
            if (this.tick - lastEvt >= 54) {
              this.eventCooldowns[`upgrade_${d.id}`] = this.tick;
              this.pushEvent('positive', '自然升密', `「${d.name}」活力旺盛，建筑正自发向高密度演进`, {
                x: readyLow.x,
                z: readyLow.z,
                inspectKind: 'building',
                inspectId: readyLow.id,
              });
            }
          }
        }
      }
    }
  }

  private pushEvent(
    severity: SimulationEvent['severity'],
    tag: string,
    message: string,
    focusTarget?: SimulationEvent['focusTarget'],
  ): void {
    // v0.4.3 相似事件时间窗聚合（36 Tick = 6 个模拟月内同 tag 自动合并计数，防刷屏）
    if (tag !== '城市启航') {
      const existIdx = this.recentEvents.findIndex(
        (e) => e.tag === tag && this.tick - e.tick <= 36,
      );
      if (existIdx >= 0) {
        const existing = this.recentEvents[existIdx];
        const merged: SimulationEvent = {
          ...existing,
          tick: this.tick,
          monthLabel: this.simDateLabel(),
          severity,
          message,
          count: (existing.count ?? 1) + 1,
          focusTarget: focusTarget ?? existing.focusTarget,
        };
        const rest = this.recentEvents.filter((_, i) => i !== existIdx);
        this.recentEvents = [merged, ...rest].slice(0, 15);
        return;
      }
    }

    const evt: SimulationEvent = {
      id: `evt_${this.counters.event++}`,
      tick: this.tick,
      monthLabel: this.simDateLabel(),
      severity,
      tag,
      message,
      count: 1,
      focusTarget,
    };
    this.recentEvents = [evt, ...this.recentEvents].slice(0, 15);
  }

  /** 计算全城 4 类真实供需与 5 档净供需画像（与未来 v0.5.3 外部贸易标签口径一致） */
  private computeCitySupplyDemand(): SupplyDemandRow[] {
    let resCap = 0;
    let comCap = 0;
    let offCap = 0;
    let indCap = 0;
    for (const b of this.buildings) {
      if (b.lifecycle === 'vacant') continue;
      if (b.category === 'residential') resCap += b.capacity;
      else if (b.category === 'commercial') comCap += b.capacity;
      else if (b.category === 'office') offCap += b.capacity;
      else if (b.category === 'industrial') indCap += b.capacity;
    }

    const totalPop = this.districts.reduce((s, d) => s + d.population, 0);
    const totalJobs = comCap + offCap + indCap;

    // 外部世界增长拉力（External Growth Pull）：
    // 只要城市连通外部世界且空置率健康、路网未全面瘫痪，外部持续提供主动迁入与企业投资意愿，
    // 打破“建完三四个平衡片区即需求归零”的自锁死水，并随地铁/国铁/大学/公园产生定向拉动。
    const hasExtRoad = this.computeExternalConnectedNodes().size > 0;
    const extPassRailCount = this.railStations.filter(
      (s) => s.kind === 'passenger' && s.connectedToExternal,
    ).length;
    const extFreightRailCount = this.railStations.filter(
      (s) => s.kind === 'freight' && s.connectedToExternal,
    ).length;
    const hasExternalLink = hasExtRoad || extPassRailCount > 0 || extFreightRailCount > 0;

    let extHousingPull = 0;
    let extComPull = 0;
    let extOffPull = 0;
    let extIndPull = 0;

    if (hasExternalLink) {
      const totalBld = this.buildings.length;
      const vacantBld = this.buildings.filter((b) => b.lifecycle === 'vacant').length;
      const vacancyRate = totalBld > 0 ? vacantBld / totalBld : 0;
      const avgVc =
        this.roadEdges.length > 0
          ? this.roadEdges.reduce((acc, e) => acc + e.vcRatio, 0) / this.roadEdges.length
          : 0;
      const health = Math.max(
        0.15,
        Math.min(1, 1 - Math.max(0, vacancyRate - 0.14) * 2.2 - Math.max(0, avgVc - 0.85) * 1.1),
      );
      const activeMetroCount = this.transitLines.filter(
        (l) => l.mode === 'metro' && l.stationIds.length >= 2,
      ).length;
      const uniCount = this.landmarks.filter((l) => l.kind === 'university').length;
      const parkCount = this.landmarks.filter((l) => l.kind === 'park').length;

      const scale = Math.max(150, totalPop * 0.28 + totalJobs * 0.2);
      extHousingPull = Math.round(
        (scale * 0.42 + parkCount * 70 + activeMetroCount * 65 + extPassRailCount * 110) * health,
      );
      extComPull = Math.round(
        (scale * 0.18 + activeMetroCount * 42 + extPassRailCount * 65) * health,
      );
      extOffPull = Math.round(
        (scale * 0.2 + uniCount * 70 + activeMetroCount * 48 + extPassRailCount * 75) * health,
      );
      extIndPull = Math.round((scale * 0.2 + extFreightRailCount * 95) * health);
    }

    const classify = (
      supply: number,
      demand: number,
    ): { status: SupplyDemandStatus; statusLabel: string } => {
      if (supply < 10 && demand < 10) return { status: 'balanced', statusLabel: '暂无规模' };
      const ratio = supply / Math.max(1, demand);
      if (ratio < 0.55) return { status: 'high_demand', statusLabel: '极大需求' };
      if (ratio < 0.85) return { status: 'demand', statusLabel: '普通需求' };
      if (ratio <= 1.25) return { status: 'balanced', statusLabel: '供需平衡' };
      if (ratio <= 1.75) return { status: 'surplus', statusLabel: '普通产出' };
      return { status: 'high_surplus', statusLabel: '极大产出' };
    };

    const housingDemand = Math.round(Math.max(totalPop * 1.05, totalJobs * 0.95) + extHousingPull);
    const comDemand = Math.round(totalPop * 0.28 + totalJobs * 0.12 + extComPull);
    const offDemand = Math.round(totalPop * 0.34 + extOffPull);
    const indDemand = Math.round(totalPop * 0.22 + comCap * 0.35 + extIndPull);

    return [
      {
        key: 'housing',
        label: '住房供给',
        supply: resCap,
        demand: housingDemand,
        unit: '人',
        ...classify(resCap, housingDemand),
      },
      {
        key: 'commercial',
        label: '商业服务',
        supply: comCap,
        demand: comDemand,
        unit: '岗',
        ...classify(comCap, comDemand),
      },
      {
        key: 'office',
        label: '办公就业',
        supply: offCap,
        demand: offDemand,
        unit: '岗',
        ...classify(offCap, offDemand),
      },
      {
        key: 'industrial',
        label: '工业制造',
        supply: indCap,
        demand: indDemand,
        unit: '产',
        ...classify(indCap, indDemand),
      },
    ];
  }

  /**
   * 中性无分值「城市气质名片」：
   * 根据城市真实风貌与交通/产业特征自然生成，不设综合评分或隐藏 KPI，平等鼓励精致小镇与多中心都市。
   */
  private computeCityCharacterTag(totalPop: number, totalJobs: number): string {
    const uniCount = this.landmarks.filter((l) => l.kind === 'university').length;
    const parkCount = this.landmarks.filter((l) => l.kind === 'park').length;
    const activeMetro = this.transitLines.filter((l) => l.mode === 'metro' && l.stationIds.length >= 2).length;
    const extFreight = this.railStations.filter((s) => s.kind === 'freight' && s.connectedToExternal).length;
    const avgVc =
      this.roadEdges.length > 0
        ? this.roadEdges.reduce((s, e) => s + e.vcRatio, 0) / this.roadEdges.length
        : 0;
    const indBuildings = this.buildings.filter((b) => b.category === 'industrial' && b.lifecycle !== 'vacant').length;
    const offComBuildings = this.buildings.filter(
      (b) => (b.category === 'office' || b.category === 'commercial') && b.lifecycle !== 'vacant',
    ).length;
    const totalActive = Math.max(1, this.buildings.filter((b) => b.lifecycle !== 'vacant').length);
    const highCount = this.buildings.filter(
      (b) => b.lifecycle !== 'vacant' && ARCHETYPE_SPECS[b.archetype]?.isHighDensity,
    ).length;
    const avgGreen =
      this.districts.length > 0
        ? this.districts.reduce((s, d) => s + d.targetRatios.greenery, 0) / this.districts.length
        : 0;

    if (uniCount >= 1 && offComBuildings / totalActive >= 0.25) {
      return totalPop < 2200 ? '书香大学镇' : '科创大学城';
    }
    if (extFreight >= 1 || (indBuildings / totalActive >= 0.32 && totalJobs >= 300)) {
      return totalPop < 2200 ? '精致工坊镇' : '制造物流重镇';
    }
    if (activeMetro >= 2 || (activeMetro >= 1 && highCount / totalActive >= 0.45 && totalPop >= 2500)) {
      return '轨交活力都会';
    }
    if (highCount / totalActive < 0.28 && avgVc < 0.65 && (parkCount >= 1 || avgGreen >= 0.14)) {
      return '绿意宜居慢城';
    }
    if (totalPop < 1800 && avgVc < 0.72) {
      return '静谧滨水小镇';
    }
    if (offComBuildings / totalActive >= 0.48) {
      return '商办活力新城';
    }
    return '产城平衡新城';
  }

  public getSnapshot(): RenderSnapshot {
    const nodeMap = new Map(this.roadNodes.map((n) => [n.id, n]));
    const roads: RoadSegmentRenderItem[] = [];

    for (const e of this.roadEdges) {
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;

      const pts: Array<[number, number, number]> = [];
      const segs = e.controlPoint ? 14 : 5;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const [wx, wz] = evalQuadBezier([a.x, a.z], e.controlPoint, [b.x, b.z], t);
        const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
        const inBounds = gx >= 0 && gx < this.mapSize && gz >= 0 && gz < this.mapSize;
        const idx = inBounds ? gz * this.mapSize + gx : 0;
        const overWater = inBounds && this.terrain.water[idx] > 0;
        const elev = inBounds ? this.terrain.elevation[idx] : 0;
        const tunnelElevMin = e.tier === 'expressway' ? 0.42 : 0.85;
        const y = overWater ? 0.62 : e.isTunnel && elev >= tunnelElevMin ? Math.max(0.18, Math.min(a.x === b.x ? 0.2 : 0.2, elev - 0.35)) : Math.max(0.06, elev + 0.06);
        pts.push([wx, y, wz]);
      }

      roads.push({
        id: e.id,
        name: e.name,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        tier: e.tier,
        controlPoint: e.controlPoint,
        points: pts,
        isBridge: e.isBridge,
        isTunnel: e.isTunnel,
        hasBusLane: e.hasBusLane,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
        flowRate: e.flow <= 0.5 ? 0 : Math.min(1, Math.max(0.12, e.vcRatio * 0.9)),
      });
    }

    // 构建地铁（Harry Beck 八向圆角折线）与地面公交渲染数据
    const stationMap = new Map(this.transitStations.map((s) => [s.id, s]));
    const stationLineCount = new Map<string, number>();
    for (const l of this.transitLines) {
      for (const sid of l.stationIds) {
        stationLineCount.set(sid, (stationLineCount.get(sid) ?? 0) + 1);
      }
    }

    const transitLines: TransitLineRenderItem[] = this.transitLines.map((l, lineIdx) => {
      const sts: TransitStationItem[] = l.stationIds
        .map((sid) => stationMap.get(sid))
        .filter((s): s is InternalStation => Boolean(s))
        .map((s) => ({
          id: s.id,
          name: s.name,
          x: s.x,
          z: s.z,
          isTransfer: (stationLineCount.get(s.id) ?? 0) >= 2,
          load: l.ridershipLoad,
        }));
      const rawCoords: Pt2[] = sts.map((s) => [s.x, s.z]);
      let pathPoints: Array<[number, number]> = [];
      if (l.mode === 'metro') {
        pathPoints = buildOctilinearPath(rawCoords, l.isLoop, lineIdx);
      } else if (rawCoords.length >= 2) {
        // 地面公交：逐段使用 Dijkstra 沿真实路网自动规划最短路径（严禁斜穿建筑）
        const pairs: Array<[Pt2, Pt2]> = [];
        for (let i = 0; i < rawCoords.length - 1; i++) pairs.push([rawCoords[i], rawCoords[i + 1]]);
        if (l.isLoop && rawCoords.length >= 3) pairs.push([rawCoords[rawCoords.length - 1], rawCoords[0]]);

        for (const [pA, pB] of pairs) {
          const routed = this.computeBusRoadPath(pA, pB);
          const segPts = routed ? routed.points : [pA, pB];
          for (const pt of segPts) {
            if (
              pathPoints.length === 0 ||
              Math.hypot(pt[0] - pathPoints[pathPoints.length - 1][0], pt[1] - pathPoints[pathPoints.length - 1][1]) >
                0.05
            ) {
              pathPoints.push(pt);
            }
          }
        }
      } else {
        pathPoints = rawCoords;
      }

      return {
        id: l.id,
        name: l.name,
        mode: l.mode,
        color: l.color,
        stations: sts,
        pathPoints,
        isLoop: l.isLoop,
        ridership: l.ridership,
        capacity: l.capacity,
        ridershipLoad: l.ridershipLoad,
        trainCount: l.trainCount,
        manualVehicleDelta: l.manualVehicleDelta,
        waitTimeMin: l.waitTimeMin,
        status: l.status,
      };
    });

    const totalPop = this.districts.reduce((s, d) => s + d.population, 0);
    const totalEmp = this.districts.reduce((s, d) => s + d.employed, 0);
    const totalJobs = this.districts.reduce((s, d) => s + d.jobs, 0);
    const avgPrice =
      this.districts.length > 0
        ? Number((this.districts.reduce((s, d) => s + d.avgPrice, 0) / this.districts.length).toFixed(2))
        : 0;

    return {
      schemaVersion: WORLD_SCHEMA_VERSION,
      tick: this.tick,
      simDateLabel: this.simDateLabel(),
      mapSize: this.mapSize,
      cityTier: getCityTierForSize(this.mapSize),
      cityCharacterTag: this.computeCityCharacterTag(totalPop, totalJobs),
      terrainVersion: this.terrainVersion,
      edgeBufferCells: this.edgeBufferCells,
      terrain: this.terrain,
      stats: {
        cityName: this.customCityName ?? `乌托邦 · #${this.seed % 10000}`,
        seed: this.seed,
        population: totalPop,
        employed: totalEmp,
        jobs: totalJobs,
        avgPrice,
        avgCommuteMin: this.avgCommuteMin,
        transitShare: this.transitShare,
        treasury: this.treasury,
        monthlyNet: this.monthlyNet,
        canUndo: this.speed === 0 && this.undoStack.length > 0,
      },
      citySupplyDemand: this.computeCitySupplyDemand(),
      cityHistory: this.cityHistory.map((h) => ({ ...h })),
      roadNodes: this.roadNodes.map((n) => ({ ...n })),
      districts: this.districts.map((d) => ({
        ...d,
        cells: [...d.cells],
        history: (this.districtHistory.get(d.id) ?? []).map((h) => ({ ...h })),
      })),
      buildings: this.buildings.map((b) => ({ ...b })),
      landmarks: this.landmarks.map((l) => ({ ...l })),
      pocketParks: this.pocketParks.map((p) => ({ ...p })),
      roads,
      railNodes: this.railNodes.map((n) => ({ ...n })),
      railSegments: this.buildRailRenderSegments(),
      railStations: this.railStations.map((s) => ({ ...s })),
      transitLines,
      recentEvents: [...this.recentEvents],
    };
  }

  public getInspectorData(kind: InspectorData['kind'], id: string): InspectorData | null {
    if (kind === 'building') {
      const b = this.buildings.find((item) => item.id === id);
      if (!b) return null;
      const d = this.districts.find((item) => item.id === b.districtId);
      const spec = ARCHETYPE_SPECS[b.archetype];
      const catLabel =
        b.category === 'residential'
          ? '住宅'
          : b.category === 'commercial'
            ? '商业'
            : b.category === 'office'
              ? '办公'
              : '工业';
      const lifecycleLabel =
        b.lifecycle === 'constructing'
          ? '建设中'
          : b.lifecycle === 'upgrading'
            ? '更新改造中'
            : b.lifecycle === 'vacant'
              ? '空置待入驻'
              : '正常运营';
      const fillPct = b.capacity > 0 ? Math.round((b.occupied / b.capacity) * 100) : 0;
      const ageMonths = b.ageMonths ?? 0;
      const vacantMonths = b.vacantMonths ?? 0;
      const statusReason =
        b.statusReason ??
        (b.lifecycle === 'vacant'
          ? '需求偏弱，暂处于空置待入驻状态'
          : b.lifecycle === 'constructing'
            ? '正在按片区规划施工建设'
            : '运营平稳，需求与可达性良好');

      const factors: InspectorData['factors'] = [
        {
          label: statusReason,
          impact: b.lifecycle === 'vacant' ? 'negative' : b.lifecycle === 'upgrading' ? 'positive' : 'neutral',
          strength: lifecycleLabel,
        },
      ];
      if (d) {
        if (d.policies.includes('height_limit')) {
          factors.push({
            label: '所在片区已开启「风貌限高保护」，不会自动升密',
            impact: 'neutral',
            strength: '风貌保护',
          });
        } else if (d.freedom === 'locked') {
          factors.push({
            label: '所在片区处于「严格锁定」模式，保持当前功能与密度',
            impact: 'neutral',
            strength: '规划锁定',
          });
        } else {
          factors.push({
            label:
              b.category === 'residential'
                ? `所属「${d.name}」市场均价 ¥${d.avgPrice.toFixed(1)}万/㎡，${d.hasAutoSchool ? '已享社区学区覆盖' : '成长中'}`
                : `所属「${d.name}」当前提供 ${d.jobs.toLocaleString()} 个岗位，片区均价 ¥${d.avgPrice.toFixed(1)}万/㎡`,
            impact: d.avgPrice >= 4.5 ? 'positive' : 'neutral',
            strength: `${fillPct}% 使用率`,
          });
        }
      }

      const archetypeLabel = spec?.label ?? catLabel;
      const buildingName = b.name ?? archetypeLabel;
      const indSpec = b.industryId ? INDUSTRY_SPECS[b.industryId] : undefined;

      if (indSpec) {
        factors.unshift({
          label: indSpec.tagline,
          impact: indSpec.wageMultiplier >= 1.25 ? 'positive' : 'neutral',
          strength: indSpec.label,
        });
      }

      return {
        kind: 'building',
        id: b.id,
        title: buildingName,
        subtitle: `${archetypeLabel}${indSpec ? ` · ${indSpec.label}` : ''} · ${d?.name ?? '未知片区'} · 已建成 ${ageMonths} 个月`,
        metrics: [
          { label: '当前状态', value: lifecycleLabel },
          {
            label: b.category === 'residential' ? '入住人数' : '在岗人数',
            value: `${b.occupied}/${b.capacity}`,
            trend: fillPct >= 80 ? 'up' : fillPct < 25 ? 'down' : 'flat',
          },
          { label: '槽位体量', value: `${(spec?.slotWeight ?? 1).toFixed(1)}x` },
        ],
        factors,
        buildingDetails: {
          id: b.id,
          name: buildingName,
          districtId: b.districtId,
          districtName: d?.name ?? '所属片区',
          category: b.category,
          archetype: b.archetype,
          archetypeLabel,
          industryId: b.industryId,
          industryLabel: indSpec?.label,
          industryTagline: indSpec?.tagline,
          lifecycle: b.lifecycle,
          ageMonths,
          vacantMonths,
          capacity: b.capacity,
          occupied: b.occupied,
          statusReason,
        },
      };
    }

    if (kind === 'district') {
      const d = this.districts.find((item) => item.id === id);
      if (!d) return null;
      const extNodes = this.computeExternalConnectedNodes();
      const roadStatus = this.getDistrictRoadStatus(d, extNodes);
      const distBuildings = this.buildings.filter((b) => b.districtId === d.id);
      const resCap = distBuildings
        .filter((b) => b.category === 'residential' && b.lifecycle !== 'vacant')
        .reduce((s, b) => s + b.capacity, 0);
      const vacantCount = distBuildings.filter((b) => b.lifecycle === 'vacant').length;
      const occupancy = resCap > 0 ? d.population / resCap : 0;
      const nearbyMaxVc = this.roadEdges.reduce((mx, e) => {
        const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
        const b = this.roadNodes.find((n) => n.id === e.toNodeId);
        if (!a || !b) return mx;
        const midX = (a.x + b.x) / 2;
        const midZ = (a.z + b.z) / 2;
        if (Math.hypot(midX - d.center[0], midZ - d.center[1]) <= 12) {
          return Math.max(mx, e.vcRatio);
        }
        return mx;
      }, 0);

      let statusSummary: InspectorData['statusSummary'];
      if (!roadStatus.hasRoadAccess) {
        statusSummary = {
          status: '尚未通车',
          reason: '片区周边缺少连通道路，建筑无法施工与入住',
          suggestion: '用「修路」将道路延伸至片区边缘即可开始生长',
          tone: 'warning',
        };
      } else if (!roadStatus.connectedToExternal) {
        statusSummary = {
          status: '外部断联',
          reason: '本区道路未接通地图边缘外部公路，新人口与建材暂无法流入',
          suggestion: '将道路接回通往地图边缘的主干道（或暂停态按 Ctrl+Z 撤销）',
          tone: 'warning',
        };
      } else if (distBuildings.length === 0) {
        statusSummary = {
          status: '等待开发',
          reason: '片区已通车，建筑正在分批选址生长（暂停态下不会施工）',
          suggestion: '确认底栏处于 1x/2x 运行态，稍候十余秒即可看到首批建筑长出',
          tone: 'info',
        };
      } else if (distBuildings.length >= 3 && vacantCount / distBuildings.length >= 0.32) {
        statusSummary = {
          status: '空置偏高',
          reason: '当前周边岗位或住房需求偏弱，部分建筑处于空置待入驻状态',
          suggestion: '可补充就业/居住配套，或等待建筑随市场自然降密回调',
          tone: 'warning',
        };
      } else if (nearbyMaxVc >= 0.92) {
        statusSummary = {
          status: '周边交通偏紧',
          reason: `临近主干道压力达 ${nearbyMaxVc.toFixed(2)}，轻度影响通勤与就业吸引力`,
          suggestion: '点击拥堵道路查看车流来源，可升级车道、改环岛或增开公交/地铁',
          tone: 'warning',
        };
      } else if (resCap > 0 && occupancy >= 0.86) {
        statusSummary = {
          status: '已接近饱和',
          reason: `现有住房入住率达 ${Math.round(occupancy * 100)}%，人气旺盛`,
          suggestion:
            d.density === 'low' && !d.policies.includes('height_limit')
              ? '可保持精致低密风貌，也可在周边划新片区或切高密并通轨交承接增量'
              : '可保持当前稳态，或向外延展新路与片区承接更多居民',
          tone: 'positive',
        };
      } else {
        statusSummary = {
          status: '稳态运行',
          reason: '片区人口、岗位与空间容量协调平稳（稳定不等于停滞失败）',
          suggestion: '无需强制扩建，可自由欣赏、微调功能比例或开拓新特色片区',
          tone: 'positive',
        };
      }

      const connWarning = !roadStatus.hasRoadAccess
        ? [
            {
              label: '未连通道路 · 无法施工建房与投入使用（请先修路连接）',
              impact: 'negative' as const,
              strength: '未通车',
            },
          ]
        : !roadStatus.connectedToExternal
          ? [
              {
                label: '未连通外部世界通道 · 新居民与建材暂无法流入',
                impact: 'negative' as const,
                strength: '外部断联',
              },
            ]
          : [];
      return {
        kind: 'district',
        id: d.id,
        title: d.name,
        subtitle: `${d.density === 'high' ? '高密度' : '低密度'}弹性片区 · ${
          !roadStatus.hasRoadAccess
            ? '等待修路接入'
            : !roadStatus.connectedToExternal
              ? '等待连通外部通道'
              : d.hasAutoSchool
                ? '已自动配置社区小学与绿地'
                : '初期成长中'
        }`,
        statusSummary,
        metrics: [
          { label: '市场均价', value: `¥${d.avgPrice.toFixed(1)}万/㎡`, trend: d.avgPrice > 5 ? 'up' : 'flat' },
          { label: '常住人口', value: d.population.toLocaleString() },
          { label: '岗位容量', value: d.jobs.toLocaleString() },
        ],
        factors: [
          ...connWarning,
          {
            label: d.jobs > 200 ? '本地及通勤圈有效就业与招聘需求支撑' : '周边就业岗位偏少，依赖跨区通勤',
            impact: d.jobs > 200 ? 'positive' : 'neutral',
            strength: d.jobs > 200 ? '主要拉动力' : '有待提升',
          },
          {
            label: d.hasAutoSchool ? '社区基础教育与绿地覆盖达标' : '人口增长后将自动配置社区小学',
            impact: d.hasAutoSchool ? 'positive' : 'neutral',
            strength: d.hasAutoSchool ? '稳定宜居' : '自动成长中',
          },
          {
            label: d.targetRatios.industrial > 0.3 ? '工业货运与环境外部性影响' : '临水静谧度与居住环境良好',
            impact: d.targetRatios.industrial > 0.3 ? 'negative' : 'positive',
            strength: d.targetRatios.industrial > 0.3 ? '压制房价上限' : '正向溢价',
          },
        ],
        districtDetails: {
          ...d,
          housingCapacity:
            d.housingCapacity ??
            this.buildings
              .filter((b) => b.districtId === d.id && b.category === 'residential' && b.lifecycle !== 'vacant')
              .reduce((s, b) => s + b.capacity, 0),
          history: (this.districtHistory.get(d.id) ?? []).map((h) => ({ ...h })),
        },
      };
    }

    if (kind === 'road') {
      const r = this.roadEdges.find((e) => e.id === id);
      if (!r) return null;
      const fromNode = this.roadNodes.find((n) => n.id === r.fromNodeId);
      const toNode = this.roadNodes.find((n) => n.id === r.toNodeId);
      const cap = Math.round(
        edgeCapacityForTier(r.tier, fromNode?.junctionType ?? 'standard', toNode?.junctionType ?? 'standard'),
      );
      const flowSources = this.roadFlowBreakdown.get(r.id) ?? [];
      const topSrc = flowSources[0];
      let busyAdvice = '道路已接近容量饱和，可原位升级或引流至轨交';
      if (r.vcRatio >= 0.7 && topSrc) {
        if (topSrc.kind === 'commute') {
          busyAdvice = `「${topSrc.fromLabel} → ${topSrc.toLabel}」通勤集中，建议增设公交/地铁分流或开辟平行道路`;
        } else if (topSrc.kind === 'external') {
          busyAdvice = `「${topSrc.fromLabel}」对外出入车流集中，建议升级本段或另接对外出口`;
        } else if (topSrc.kind === 'through') {
          busyAdvice = '外部过境车流占比过高，建议修建绕城快速路将其引离城区';
        } else {
          busyAdvice = `「${topSrc.fromLabel}」出入口车流集中，建议升级本段或在片区另一侧增开道路出口分散车流`;
        }
      }
      return {
        kind: 'road',
        id: r.id,
        title: r.name,
        subtitle: `${r.tier === 'expressway' ? '快速路' : r.tier === 'arterial' ? '城市主干道' : '社区支路'}${
          r.controlPoint ? ' · 平滑曲线段' : ''
        }${r.isBridge ? ' · 自动跨河桥' : ''}${r.isTunnel ? ' · 自动穿山隧道' : ''}`,
        metrics: [
          { label: '车流 / 容量', value: `${Math.round(r.flow)} / ${cap}`, trend: r.vcRatio >= 0.85 ? 'up' : 'flat' },
          { label: '容量压力 (V/C)', value: r.vcRatio.toFixed(2), trend: r.vcRatio >= 0.85 ? 'up' : 'flat' },
          { label: 'BPR 通行延误', value: `${r.delayFactor.toFixed(2)}x` },
        ],
        factors: [
          {
            label: r.vcRatio >= 0.7 ? busyAdvice : '道路通行能力充裕',
            impact: r.vcRatio >= 0.85 ? 'negative' : r.vcRatio >= 0.7 ? 'neutral' : 'positive',
            strength: r.vcRatio >= 0.85 ? '拥堵建议' : r.vcRatio >= 0.7 ? '繁忙提示' : '畅通平稳',
          },
          ...(r.hasBusLane
            ? [{ label: '公交专用道豁免地面拥堵并提速 35%', impact: 'positive' as const, strength: '公交优先' }]
            : []),
        ],
        roadDetails: {
          id: r.id,
          tier: r.tier,
          hasBusLane: r.hasBusLane,
          isCurved: Boolean(r.controlPoint),
          flow: Math.round(r.flow),
          capacity: cap,
          flowSources,
        },
      };
    }

    if (kind === 'junction') {
      const n = this.roadNodes.find((item) => item.id === id);
      if (!n) return null;
      const degree = this.roadEdges.filter((e) => e.fromNodeId === n.id || e.toNodeId === n.id).length;
      const jType: JunctionType = n.junctionType ?? 'standard';
      const capMul = BALANCE.sim.junctionCapacityMul[jType];
      return {
        kind: 'junction',
        id: n.id,
        title: jType === 'interchange' ? '简易立交枢纽' : jType === 'roundabout' ? '环岛交叉口' : '平面交叉路口',
        subtitle: `连接 ${degree} 条道路 · 原位变形不拆周边建筑`,
        metrics: [
          { label: '接入路段', value: `${degree} 条` },
          { label: '通行容量系数', value: `${Math.round(capMul * 100)}%`, trend: capMul > 1 ? 'up' : 'flat' },
        ],
        factors: [
          {
            label:
              jType === 'interchange'
                ? '双层立体分流大幅提升节点通行上限'
                : jType === 'roundabout'
                  ? '环形顺畅绕行减少左转交织延误'
                  : '基础平面路口，拥堵时可一键切换为环岛或立交',
            impact: jType === 'standard' ? 'neutral' : 'positive',
            strength: jType === 'interchange' ? '+55% 容量' : jType === 'roundabout' ? '+22% 容量' : '基准容量',
          },
        ],
        junctionDetails: {
          id: n.id,
          junctionType: jType,
          degree,
        },
      };
    }

    if (kind === 'landmark') {
      const lm = this.landmarks.find((l) => l.id === id);
      if (!lm) return null;
      const served = this.districts.filter(
        (d) => Math.hypot(d.center[0] - lm.x, d.center[1] - lm.z) <= lm.radius,
      );
      const isUni = lm.kind === 'university';
      return {
        kind: 'landmark',
        id: lm.id,
        title: lm.name,
        subtitle: `${isUni ? `特色大学 · Lv.${lm.level}` : '大型城市公园'} · 建成 ${lm.ageMonths} 个月`,
        metrics: [
          { label: '辐射半径', value: `${lm.radius} 格` },
          { label: '覆盖片区', value: `${served.length} 个`, trend: served.length > 0 ? 'up' : 'flat' },
          { label: isUni ? '高校等级' : '生态品质', value: isUni ? `Lv.${lm.level}` : '优' },
        ],
        factors: [
          {
            label: isUni
              ? '持续向辐射圈注入科教与人才亲和度，催生高新 IT、生物医药与研发办公'
              : '显著提升周边宜居地价、柔和降低环境噪音并吸引品质居住与文旅商业',
            impact: 'positive',
            strength: isUni ? '产学研核心' : '城市绿肺',
          },
          {
            label: isUni
              ? lm.level < 4
                ? '周边人口与岗位持续壮大后将自动升格（最高 Lv.4）'
                : '已达最高等级 Lv.4，辐射效能全开'
              : '独立于片区边界，不会因片区调整被误删',
            impact: 'neutral',
            strength: isUni ? '自动演进' : '永久地标',
          },
        ],
        landmarkDetails: {
          id: lm.id,
          kind: lm.kind,
          name: lm.name,
          level: lm.level,
          radius: lm.radius,
          servedDistrictCount: served.length,
          ageMonths: lm.ageMonths,
        },
      };
    }

    if (kind === 'station') {
      const st = this.transitStations.find((s) => s.id === id);
      if (!st) return null;
      const lines = this.transitLines.filter((l) => l.stationIds.includes(st.id));
      const totalRidership = lines.reduce((acc, l) => acc + l.ridership, 0);
      return {
        kind: 'station',
        id: st.id,
        title: st.name,
        subtitle: `${st.mode === 'metro' ? '地下地铁站' : '地面公交站'}${lines.length >= 2 ? ' · 多线换乘枢纽' : ''}`,
        metrics: [
          { label: '经停线路', value: `${lines.length} 条` },
          { label: '关联日客流', value: `${totalRidership.toLocaleString()}` },
          { label: '步行覆盖半径', value: `${st.mode === 'metro' ? '9.5' : '7.5'} 格` },
        ],
        factors: [
          {
            label:
              st.mode === 'metro'
                ? '独立地下路权高速通勤，显著拉动步行圈内就业可达性与房价'
                : '低成本灵动接驳，配合公交专用道可有效绕过地面拥堵',
            impact: 'positive',
            strength: st.mode === 'metro' ? 'TOD 核心引擎' : '最后一公里',
          },
        ],
        stationDetails: {
          id: st.id,
          mode: st.mode,
          lineIds: lines.map((l) => l.id),
        },
      };
    }

    if (kind === 'railStation') {
      const rs = this.railStations.find((s) => s.id === id);
      if (!rs) return null;
      const isFreight = rs.kind === 'freight';
      return {
        kind: 'railStation',
        id: rs.id,
        title: rs.name,
        subtitle: `${isFreight ? '铁路货运编组站' : '城际/市域铁路客运站'} · ${
          rs.connectedToExternal ? '已接入外部国铁干线' : '尚未连接地图边界国铁'
        }`,
        metrics: isFreight
          ? [
              { label: '日货运吞吐', value: `${rs.dailyFreightTons.toLocaleString()} 吨`, trend: rs.dailyFreightTons > 0 ? 'up' : 'flat' },
              { label: '服务工业区', value: `${rs.servedDistrictCount} 个` },
              { label: '国铁干线', value: rs.connectedToExternal ? '已贯通' : '未连通' },
            ]
          : [
              { label: '日均客流', value: `${rs.dailyPassengers.toLocaleString()} 人`, trend: rs.dailyPassengers > 0 ? 'up' : 'flat' },
              { label: '辐射片区', value: `${rs.servedDistrictCount} 个` },
              { label: '国铁干线', value: rs.connectedToExternal ? '已贯通' : '未连通' },
            ],
        factors: [
          {
            label: rs.connectedToExternal
              ? isFreight
                ? '已自动吸收周边 18 格内工业片区最高 65% 的对外重卡车流，显著缓解主干道拥堵'
                : '已导入外部城际客流并接入多模态市域快铁网，持续拉动周边商办活力'
              : '请将铁轨延伸至任意地图边界，即可自动接通外部国铁干线激活城际/货运能力',
            impact: rs.connectedToExternal ? 'positive' : 'neutral',
            strength: rs.connectedToExternal ? (isFreight ? '公路减负' : '城际枢纽') : '待连边界',
          },
          {
            label: '铁轨沿线 5 格内存在轻微列车运行噪音，建议避开纯低密静谧豪宅区',
            impact: 'neutral',
            strength: '噪音权衡',
          },
        ],
        railStationDetails: {
          id: rs.id,
          kind: rs.kind,
          connectedToExternal: rs.connectedToExternal,
          dailyPassengers: rs.dailyPassengers,
          dailyFreightTons: rs.dailyFreightTons,
          servedDistrictCount: rs.servedDistrictCount,
        },
      };
    }

    return null;
  }

  public exportSave(): SaveFileV1 {
    return {
      schemaVersion: WORLD_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      cityName: this.customCityName ?? undefined,
      seed: this.seed,
      prngState: this.rng.getState(),
      mapSize: this.mapSize,
      edgeBufferCells: this.edgeBufferCells,
      tick: this.tick,
      treasury: this.treasury,
      monthlyNet: this.monthlyNet,
      counters: { ...this.counters },
      roadNodes: this.roadNodes.map((n) => ({ ...n })),
      roadEdges: this.roadEdges.map((e) => ({
        ...e,
        controlPoint: e.controlPoint ? ([...e.controlPoint] as [number, number]) : undefined,
      })),
      railNodes: this.railNodes.map((n) => ({ ...n })),
      railEdges: this.railEdges.map((e) => ({
        id: e.id,
        name: e.name,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        controlPoint: e.controlPoint ? ([...e.controlPoint] as [number, number]) : undefined,
        isBridge: e.isBridge,
        isTunnel: e.isTunnel,
      })),
      railStations: this.railStations.map((s) => ({ ...s })),
      transitLines: this.transitLines.map((l) => ({
        id: l.id,
        name: l.name,
        mode: l.mode,
        color: l.color,
        stationIds: [...l.stationIds],
        isLoop: l.isLoop,
        manualVehicleDelta: l.manualVehicleDelta,
      })),
      transitStations: this.transitStations.map((s) => ({ ...s })),
      districts: this.districts.map((d) => ({
        ...d,
        targetRatios: { ...d.targetRatios },
        actualRatios: { ...d.actualRatios },
        policies: [...d.policies],
        cells: [...d.cells],
      })),
      buildings: this.buildings.map((b) => ({ ...b })),
      landmarks: this.landmarks.map((l) => ({ ...l })),
      pocketParks: this.pocketParks.map((p) => ({ ...p })),
      cohorts: this.cohorts.map((c) => ({ ...c })),
      recentEvents: this.recentEvents.map((e) => ({ ...e })),
      eventCooldowns: { ...this.eventCooldowns },
      cityHistory: this.cityHistory.map((h) => ({ ...h })),
    };
  }

  public loadSave(save: SaveFileV1, clearUndo = true): void {
    this.seed = save.seed;
    this.customCityName = save.cityName ?? null;
    this.rng = SeededPRNG.fromState(save.prngState);
    this.mapSize = save.mapSize;
    this.edgeBufferCells = save.edgeBufferCells;
    this.terrain = generateTerrain(save.seed, save.mapSize, save.edgeBufferCells);
    this.terrainVersion++;
    this.districtGrid = new Int16Array(save.mapSize * save.mapSize);
    this.tick = save.tick;
    this.treasury = save.treasury;
    this.monthlyNet = save.monthlyNet;
    this.counters = {
      ...save.counters,
      transitLine: save.counters.transitLine ?? 1,
      station: save.counters.station ?? 1,
      landmark: (save.counters as Record<string, number>).landmark ?? 1,
      pocketPark: (save.counters as Record<string, number>).pocketPark ?? 1,
      railNode: (save.counters as Record<string, number>).railNode ?? 1,
      railEdge: (save.counters as Record<string, number>).railEdge ?? 1,
      railStation: (save.counters as Record<string, number>).railStation ?? 1,
    };
    this.roadNodes = save.roadNodes.map((n) => ({ ...n }));
    this.roadEdges = save.roadEdges.map((e) => ({
      ...e,
      controlPoint: e.controlPoint ? ([...e.controlPoint] as [number, number]) : undefined,
    }));
    this.railNodes = (save.railNodes ?? []).map((n) => ({ ...n }));
    this.railEdges = (save.railEdges ?? []).map((e) => ({
      ...e,
      controlPoint: e.controlPoint ? ([...e.controlPoint] as [number, number]) : undefined,
    }));
    this.railStations = (save.railStations ?? []).map((s) => ({ ...s }));
    this.transitStations = (save.transitStations ?? []).map((s) => ({ ...s }));
    this.transitLines = (save.transitLines ?? []).map((l) => ({
      ...l,
      stationIds: [...l.stationIds],
      ridership: 0,
      capacity: l.mode === 'metro' ? BALANCE.sim.metroVehicleCap : BALANCE.sim.busVehicleCap,
      ridershipLoad: 0,
      trainCount: 1,
      waitTimeMin: l.mode === 'metro' ? 4.5 : 7.0,
      status: 'smooth' as const,
    }));
    this.districts = save.districts.map((d) => ({
      ...d,
      targetRatios: { ...d.targetRatios },
      actualRatios: { ...d.actualRatios },
      policies: [...d.policies],
      cells: [...d.cells],
    }));
    for (const d of this.districts) {
      for (const idx of d.cells) {
        this.districtGrid[idx] = d.numId;
      }
    }
    const usedNames = new Set<string>();
    for (const b of save.buildings) {
      if (b.name) usedNames.add(b.name);
    }
    const distById = new Map(this.districts.map((d) => [d.id, d]));
    this.buildings = save.buildings.map((b) => {
      let industryId = b.industryId;
      if (!industryId && b.category !== 'residential') {
        const host = distById.get(b.districtId);
        if (host) {
          industryId = pickIndustryForDistrict(
            b.category,
            this.buildDistrictIndustryContext(host),
            this.rng,
          );
        }
      }
      return {
        ...b,
        name: b.name ?? generateBuildingName(b.archetype, this.rng, usedNames),
        industryId,
        ageMonths: b.ageMonths ?? 0,
        vacantMonths: b.vacantMonths ?? 0,
        cooldownUntilTick: b.cooldownUntilTick ?? 0,
      };
    });
    this.landmarks = (save.landmarks ?? []).map((l) => ({ ...l }));
    this.pocketParks = (save.pocketParks ?? []).map((p) => ({ ...p }));
    for (const d of this.districts) {
      d.dominantIndustries = this.computeDistrictDominantIndustries(d);
      this.syncDistrictPocketParks(d);
    }
    this.cohorts = save.cohorts.map((c) => ({ ...c }));
    this.recentEvents = save.recentEvents.map((e) => ({ ...e }));
    this.eventCooldowns = { ...save.eventCooldowns };
    this.cityHistory = (save.cityHistory ?? []).map((h) => ({ ...h }));
    this.districtHistory.clear();
    if (clearUndo) this.undoStack = [];
  }

  // ==================== v0.5.2 铁路与外部国铁系统 ====================

  private findOrCreateRailNode(x: number, z: number, snapRadius = 1.9): RailNodeItem {
    let best: RailNodeItem | null = null;
    let bestDist = snapRadius;
    for (const n of this.railNodes) {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    if (best) return best;

    // 吸附已有铁轨中段垂足并无损分裂，形成平滑铁路道岔
    let splitTarget: { edge: InternalRailEdge; t: number; point: [number, number] } | null = null;
    let bestSegDist = 1.6;
    for (const e of this.railEdges) {
      const a = this.railNodes.find((n) => n.id === e.fromNodeId);
      const b = this.railNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const proj = projectPointToCurve(x, z, [a.x, a.z], e.controlPoint, [b.x, b.z], 14);
      if (proj.t > 0.08 && proj.t < 0.92 && proj.dist < bestSegDist) {
        bestSegDist = proj.dist;
        splitTarget = { edge: e, t: proj.t, point: proj.point };
      }
    }

    const half = this.mapSize / 2;
    const isNearEdge = (px: number, pz: number) =>
      Math.abs(px) >= half - 3.6 || Math.abs(pz) >= half - 3.6;

    if (splitTarget) {
      const e = splitTarget.edge;
      const a = this.railNodes.find((n) => n.id === e.fromNodeId)!;
      const b = this.railNodes.find((n) => n.id === e.toNodeId)!;
      const midNode: RailNodeItem = {
        id: `rn_${this.counters.railNode++}`,
        x: Number(splitTarget.point[0].toFixed(2)),
        z: Number(splitTarget.point[1].toFixed(2)),
        isExternal: isNearEdge(splitTarget.point[0], splitTarget.point[1]),
      };
      this.railNodes.push(midNode);
      const { leftControl: cp1, rightControl: cp2 } = splitQuadBezier(
        [a.x, a.z],
        e.controlPoint,
        [b.x, b.z],
        splitTarget.t,
      );
      this.railEdges = this.railEdges.filter((item) => item.id !== e.id);
      this.railEdges.push(
        {
          id: `re_${this.counters.railEdge++}`,
          name: e.name,
          fromNodeId: a.id,
          toNodeId: midNode.id,
          controlPoint: cp1,
          isBridge: e.isBridge,
          isTunnel: e.isTunnel,
        },
        {
          id: `re_${this.counters.railEdge++}`,
          name: e.name,
          fromNodeId: midNode.id,
          toNodeId: b.id,
          controlPoint: cp2,
          isBridge: e.isBridge,
          isTunnel: e.isTunnel,
        },
      );
      return midNode;
    }

    const node: RailNodeItem = {
      id: `rn_${this.counters.railNode++}`,
      x: Number(x.toFixed(2)),
      z: Number(z.toFixed(2)),
      isExternal: isNearEdge(x, z),
    };
    this.railNodes.push(node);
    return node;
  }

  private buildRailSegment(
    from: [number, number],
    to: [number, number],
    controlPoint?: [number, number],
  ): void {
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1.5) return;
    const nA = this.findOrCreateRailNode(from[0], from[1]);
    const nB = this.findOrCreateRailNode(to[0], to[1]);
    if (nA.id === nB.id) return;

    const dup = this.railEdges.some(
      (e) =>
        (e.fromNodeId === nA.id && e.toNodeId === nB.id) ||
        (e.fromNodeId === nB.id && e.toNodeId === nA.id),
    );
    if (dup) return;

    const samples = sampleQuadBezier([nA.x, nA.z], controlPoint, [nB.x, nB.z], 16);
    let crossesWater = false;
    let crossesMountain = false;
    for (const [wx, wz] of samples) {
      const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
      if (gx < 0 || gx >= this.mapSize || gz < 0 || gz >= this.mapSize) continue;
      const idx = gz * this.mapSize + gx;
      if (this.terrain.water[idx] > 0) crossesWater = true;
      if (this.terrain.elevation[idx] >= 0.72) crossesMountain = true;
    }

    const railIdx = this.counters.railEdge++;
    const edge: InternalRailEdge = {
      id: `re_${railIdx}`,
      name: `城际铁路 ${railIdx} 号线`,
      fromNodeId: nA.id,
      toNodeId: nB.id,
      controlPoint,
      isBridge: crossesWater,
      isTunnel: crossesMountain,
    };
    this.railEdges.push(edge);

    if (nA.isExternal || nB.isExternal) {
      this.pushEvent('positive', '国铁接轨', `「${edge.name}」已接入外部国铁干线，客货运站可直通城外`, {
        x: (nA.x + nB.x) / 2,
        z: (nA.z + nB.z) / 2,
      });
    }
  }

  private placeRailStation(
    kind: 'passenger' | 'freight',
    x: number,
    z: number,
    customName?: string,
  ): void {
    // 自动吸附至附近 4.8 格内铁轨（并沿铁轨切线方向自动对齐站房朝向）
    let bestSnap: { x: number; z: number; rot: number; dist: number } | null = null;
    for (const e of this.railEdges) {
      const a = this.railNodes.find((n) => n.id === e.fromNodeId);
      const b = this.railNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const proj = projectPointToCurve(x, z, [a.x, a.z], e.controlPoint, [b.x, b.z], 18);
      if (proj.dist < 4.8 && (!bestSnap || proj.dist < bestSnap.dist)) {
        const t1 = Math.max(0, proj.t - 0.04);
        const t2 = Math.min(1, proj.t + 0.04);
        const p1 = evalQuadBezier([a.x, a.z], e.controlPoint, [b.x, b.z], t1);
        const p2 = evalQuadBezier([a.x, a.z], e.controlPoint, [b.x, b.z], t2);
        const rot = Math.atan2(p2[0] - p1[0], p2[1] - p1[1]);
        bestSnap = { x: proj.point[0], z: proj.point[1], rot, dist: proj.dist };
      }
    }

    if (!bestSnap) {
      this.pushEvent('warning', '设站受限', '铁路客运/货运站必须贴靠在已铺设的铁轨沿线');
      return;
    }

    const [gx, gz] = worldToGrid(bestSnap.x, bestSnap.z, this.mapSize);
    if (gx < 0 || gx >= this.mapSize || gz < 0 || gz >= this.mapSize) return;
    const idx = gz * this.mapSize + gx;
    if (this.terrain.water[idx] > 0) {
      this.pushEvent('warning', '设站受限', '铁路车站无法建在水面上，请在陆地铁轨段放置');
      return;
    }
    if (this.railStations.some((s) => Math.hypot(s.x - bestSnap!.x, s.z - bestSnap!.z) < 4.0)) {
      this.pushEvent('warning', '设站受限', '此处距离其他铁路车站过近');
      return;
    }

    const idNum = this.counters.railStation++;
    const defaultName =
      kind === 'freight'
        ? `乌托邦货运编组站 ${idNum} 号`
        : `乌托邦铁路客运站 ${idNum} 号`;
    const extRailNodes = this.computeRailExternalConnectedNodes();
    const st: RailStationItem = {
      id: `rs_${idNum}`,
      name: customName ?? defaultName,
      kind,
      x: Number(bestSnap.x.toFixed(2)),
      z: Number(bestSnap.z.toFixed(2)),
      baseY: this.terrain.elevation[idx],
      rotation: bestSnap.rot,
      connectedToExternal: this.isPointOnRailNodeSet(bestSnap.x, bestSnap.z, extRailNodes),
      dailyPassengers: 0,
      dailyFreightTons: 0,
      servedDistrictCount: 0,
    };
    this.railStations.push(st);
    // 清理站房占地冲突的普通建筑
    this.buildings = this.buildings.filter((b) => Math.hypot(b.x - st.x, b.z - st.z) >= 2.2);
    this.pushEvent(
      'positive',
      kind === 'freight' ? '货运站落成' : '客运站落成',
      `「${st.name}」已落成${st.connectedToExternal ? '并接入外部国铁干线' : '（将铁轨连至地图边界即可接通外部国铁）'}`,
      { x: st.x, z: st.z, inspectKind: 'railStation', inspectId: st.id },
    );
  }

  private deleteRailStation(stationId: string): void {
    const idx = this.railStations.findIndex((s) => s.id === stationId);
    if (idx < 0) return;
    const [removed] = this.railStations.splice(idx, 1);
    this.pushEvent('warning', '车站拆除', `已拆除「${removed.name}」`);
  }

  private computeRailExternalConnectedNodes(): Set<string> {
    const visited = new Set<string>();
    const queue: string[] = [];
    for (const n of this.railNodes) {
      if (n.isExternal) {
        visited.add(n.id);
        queue.push(n.id);
      }
    }
    const adj = new Map<string, string[]>();
    for (const e of this.railEdges) {
      if (!adj.has(e.fromNodeId)) adj.set(e.fromNodeId, []);
      if (!adj.has(e.toNodeId)) adj.set(e.toNodeId, []);
      adj.get(e.fromNodeId)!.push(e.toNodeId);
      adj.get(e.toNodeId)!.push(e.fromNodeId);
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return visited;
  }

  private findNearestRailEdge(x: number, z: number): InternalRailEdge | null {
    let best: InternalRailEdge | null = null;
    let bestD = 5.2;
    for (const e of this.railEdges) {
      const a = this.railNodes.find((n) => n.id === e.fromNodeId);
      const b = this.railNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const d = projectPointToCurve(x, z, [a.x, a.z], e.controlPoint, [b.x, b.z], 12).dist;
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  }

  private isPointOnRailNodeSet(x: number, z: number, nodeSet: Set<string>): boolean {
    if (nodeSet.size === 0) return false;
    const e = this.findNearestRailEdge(x, z);
    if (!e) return false;
    return nodeSet.has(e.fromNodeId) || nodeSet.has(e.toNodeId);
  }

  private areRailPointsConnected(pA: [number, number], pB: [number, number]): boolean {
    const eA = this.findNearestRailEdge(pA[0], pA[1]);
    const eB = this.findNearestRailEdge(pB[0], pB[1]);
    if (!eA || !eB) return false;
    if (eA.id === eB.id) return true;
    const adj = new Map<string, string[]>();
    for (const e of this.railEdges) {
      if (!adj.has(e.fromNodeId)) adj.set(e.fromNodeId, []);
      if (!adj.has(e.toNodeId)) adj.set(e.toNodeId, []);
      adj.get(e.fromNodeId)!.push(e.toNodeId);
      adj.get(e.toNodeId)!.push(e.fromNodeId);
    }
    const visited = new Set<string>([eA.fromNodeId, eA.toNodeId]);
    const queue = [eA.fromNodeId, eA.toNodeId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur === eB.fromNodeId || cur === eB.toNodeId) return true;
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return false;
  }

  private buildRailRenderSegments(): RailSegmentRenderItem[] {
    const nodeMap = new Map(this.railNodes.map((n) => [n.id, n]));
    const extNodes = this.computeRailExternalConnectedNodes();
    const hasActiveStations = this.railStations.length > 0;
    const out: RailSegmentRenderItem[] = [];

    for (const e of this.railEdges) {
      const a = nodeMap.get(e.fromNodeId);
      const b = nodeMap.get(e.toNodeId);
      if (!a || !b) continue;
      const samples = sampleQuadBezier([a.x, a.z], e.controlPoint, [b.x, b.z], e.controlPoint ? 18 : 10);
      const pts: Array<[number, number, number]> = samples.map(([wx, wz], idx) => {
        const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
        let y = 0.08;
        if (gx >= 0 && gx < this.mapSize && gz >= 0 && gz < this.mapSize) {
          const ci = gz * this.mapSize + gx;
          if (this.terrain.water[ci] > 0) {
            const t = idx / Math.max(1, samples.length - 1);
            y = 0.72 + Math.sin(t * Math.PI) * 0.25;
          } else if (e.isTunnel && this.terrain.elevation[ci] >= 0.72) {
            y = 0.22;
          } else {
            y = this.terrain.elevation[ci] + 0.08;
          }
        }
        return [wx, y, wz];
      });
      const connectedToExternal = extNodes.has(a.id) || extNodes.has(b.id);
      out.push({
        id: e.id,
        name: e.name,
        points: pts,
        controlPoint: e.controlPoint,
        isBridge: e.isBridge,
        isTunnel: e.isTunnel,
        connectedToExternal,
        trafficLoad: connectedToExternal ? (hasActiveStations ? 0.75 : 0.35) : hasActiveStations ? 0.35 : 0,
      });
    }
    return out;
  }
}
