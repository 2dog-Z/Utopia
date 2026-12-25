import { BALANCE } from '../config/balance';
import {
  WORLD_SCHEMA_VERSION,
  type BuildingArchetype,
  type BuildingRenderItem,
  type DensityLevel,
  type DistrictOverlapInfo,
  type DistrictSnapshot,
  type HouseholdCohort,
  type InspectorData,
  type JunctionType,
  type PlayerCommand,
  type RenderSnapshot,
  type RoadNodeItem,
  type RoadSegmentRenderItem,
  type RoadTier,
  type SaveFileV1,
  type SimSpeed,
  type SimulationEvent,
  type TerrainSnapshot,
  type TransitLineRenderItem,
  type TransitStationItem,
  type ZoneCategory,
  type ZoneRatioMap,
} from '../types/world';
import {
  buildOctilinearPath,
  evalQuadBezier,
  intersectCurves,
  projectPointToCurve,
  quadBezierLength,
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
  private districtGrid: Int16Array;

  private tick = 0;
  private speed: SimSpeed = 1;
  private treasury = 1200;
  private monthlyNet = 18;
  private avgCommuteMin = 16.5;
  private transitShare = 0;

  private counters = { node: 1, edge: 1, district: 1, building: 1, event: 1, transitLine: 1, station: 1 };
  private roadNodes: RoadNodeItem[] = [];
  private roadEdges: InternalEdge[] = [];
  private transitStations: InternalStation[] = [];
  private transitLines: InternalTransitLine[] = [];
  private districts: DistrictSnapshot[] = [];
  private buildings: BuildingRenderItem[] = [];
  private cohorts: HouseholdCohort[] = [];
  private recentEvents: SimulationEvent[] = [];
  private eventCooldowns: Record<string, number> = {};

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
      case 'DEMOLISH_AT': {
        this.pushUndoSnapshot();
        this.demolishAt(cmd.x, cmd.z);
        this.runFastStep();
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
    this.rng = new SeededPRNG(seed);
    this.terrain = generateTerrain(seed, this.mapSize, this.edgeBufferCells);
    this.districtGrid = new Int16Array(this.mapSize * this.mapSize);
    this.tick = 0;
    this.treasury = 1200;
    this.monthlyNet = 18;
    this.transitShare = 0;
    this.counters = { node: 1, edge: 1, district: 1, building: 1, event: 1, transitLine: 1, station: 1 };
    this.roadNodes = [];
    this.roadEdges = [];
    this.transitStations = [];
    this.transitLines = [];
    this.districts = [];
    this.buildings = [];
    this.cohorts = [];
    this.recentEvents = [];
    this.eventCooldowns = {};
    this.undoStack = [];
    this.bootstrapInitialSettlement();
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

  private deleteTransitStation(lineId: string, stationId: string): void {
    const line = this.transitLines.find((l) => l.id === lineId);
    if (!line) return;
    line.stationIds = line.stationIds.filter((id) => id !== stationId);
    if (line.stationIds.length < 3) line.isLoop = false;
    const usedIds = new Set(this.transitLines.flatMap((l) => l.stationIds));
    this.transitStations = this.transitStations.filter((s) => usedIds.has(s.id));
  }

  private demolishAt(wx: number, wz: number): void {
    // 0. 优先检测是否点中地铁/公交站点（直接拆除该站，若线路空了则一并清理）
    const stIdx = this.transitStations.findIndex((s) => Math.hypot(s.x - wx, s.z - wz) < 1.5);
    if (stIdx >= 0) {
      const st = this.transitStations[stIdx];
      for (const line of [...this.transitLines]) {
        if (line.stationIds.includes(st.id)) {
          line.stationIds = line.stationIds.filter((id) => id !== st.id);
          if (line.stationIds.length < 3) line.isLoop = false;
        }
      }
      this.transitLines = this.transitLines.filter((l) => l.stationIds.length > 0);
      this.transitStations.splice(stIdx, 1);
      this.pushEvent('warning', '站点拆除', `已拆除「${st.name}」，关联线路已自动重算`);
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

    // 清理该片区旧的自动社区支路并按新边界重新衔接
    this.roadEdges = this.roadEdges.filter((e) => e.autoDistrictId !== d.id);

    const geom = this.computeCellsGeometry(d.cells);
    d.center = geom.center;
    d.bounds = geom.bounds;
    d.growthReadyTick = Math.max(d.growthReadyTick, this.tick + 2);
    this.ensureDistrictLocalRoads(d);
  }

  private deleteDistrictInternal(districtId: string): void {
    const d = this.districts.find((item) => item.id === districtId);
    if (!d) return;
    for (const idx of d.cells) {
      if (this.districtGrid[idx] === d.numId) this.districtGrid[idx] = 0;
    }
    this.districts = this.districts.filter((item) => item.id !== districtId);
    this.buildings = this.buildings.filter((b) => b.districtId !== districtId);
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
    if (existing.length >= maxBuildings) return;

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
      if (!this.isClearOfRoads(wx, wz, 1.6)) continue;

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

    for (let i = 0; i < need; i++) {
      const spot = candidates[i];
      const cat = this.sampleCategory(district.targetRatios);
      if (cat === 'greenery') continue;

      const isHigh = district.density === 'high';
      const nearCoast = spot.wx < this.terrain.features.riverBaseX;
      const archetype = this.pickArchetype(cat, isHigh, spot.baseY, nearCoast, district.avgPrice);

      // 全面看齐 v0.1 建筑比例与天际线层次（高密 CBD 退台塔楼、暖杏宽裙楼、锯齿储罐大厂房、疏朗斜坡别墅）
      const scaleW = this.rng.range(0.88, 1.18);
      const scaleD = this.rng.range(0.88, 1.16);
      const baseW =
        archetype === 'factory_heavy' || archetype === 'factory_light'
          ? 2.3
          : archetype === 'mall' || archetype === 'street_shop'
            ? 1.75
            : archetype === 'cbd_tower' || archetype === 'luxury_tower'
              ? 1.5
              : archetype === 'urban_village'
                ? 1.0
                : 1.38;
      const baseD =
        archetype === 'factory_heavy' || archetype === 'factory_light'
          ? 1.85
          : archetype === 'mall'
            ? 1.65
            : archetype === 'cbd_tower' || archetype === 'luxury_tower'
              ? 1.5
              : archetype === 'urban_village'
                ? 1.0
                : 1.22;

      const w = baseW * scaleW;
      const d = baseD * scaleD;

      // 严格片区边界内缩校验：确保整栋建筑完整占地留在片区内部，绝不压到片区边界线
      const [dMinX, dMinZ, dMaxX, dMaxZ] = district.bounds;
      const halfSpan = Math.max(w, d) * 0.52;
      if (
        spot.wx - halfSpan < dMinX + 0.18 ||
        spot.wx + halfSpan > dMaxX - 0.18 ||
        spot.wz - halfSpan < dMinZ + 0.18 ||
        spot.wz + halfSpan > dMaxZ - 0.18
      ) {
        continue;
      }

      // 四角等高防悬空校验：严禁建筑跨山丘台地台阶边缘落位，确保稳稳建在平坦台地内侧
      const halfW = w * 0.48;
      const halfD = d * 0.48;
      const cornerCoords: Array<[number, number]> = [
        [spot.wx, spot.wz],
        [spot.wx - halfW, spot.wz - halfD],
        [spot.wx + halfW, spot.wz - halfD],
        [spot.wx - halfW, spot.wz + halfD],
        [spot.wx + halfW, spot.wz + halfD],
      ];
      let minCornerElev = Infinity;
      let maxCornerElev = -Infinity;
      let hitsWater = false;
      for (const [cx, cz] of cornerCoords) {
        const [cgx, cgz] = worldToGrid(cx, cz, this.mapSize);
        if (cgx < 0 || cgx >= this.mapSize || cgz < 0 || cgz >= this.mapSize) {
          hitsWater = true;
          break;
        }
        const cIdx = cgz * this.mapSize + cgx;
        if (this.terrain.water[cIdx] > 0) {
          hitsWater = true;
          break;
        }
        const ce = this.terrain.elevation[cIdx];
        if (ce < minCornerElev) minCornerElev = ce;
        if (ce > maxCornerElev) maxCornerElev = ce;
      }
      if (hitsWater || maxCornerElev - minCornerElev > 0.05) continue;

      if (!this.isClearOfRoads(spot.wx, spot.wz, Math.hypot(w, d))) continue;

      const h =
        archetype === 'cbd_tower'
          ? this.rng.range(6.4, 10.6)
          : archetype === 'luxury_tower'
            ? this.rng.range(4.8, 7.2)
            : archetype === 'mid_apt' || archetype === 'public_housing'
              ? this.rng.range(3.6, 5.4)
              : archetype === 'urban_village'
                ? this.rng.range(2.4, 3.8)
                : archetype === 'mall'
                  ? this.rng.range(2.3, 3.5)
                  : archetype === 'office_park'
                    ? this.rng.range(2.4, 3.6)
                    : archetype === 'street_shop'
                      ? this.rng.range(1.5, 2.2)
                      : archetype === 'factory_heavy' || archetype === 'factory_light'
                        ? this.rng.range(1.5, 2.2)
                        : this.rng.range(1.1, 1.55);

      const capacity =
        cat === 'residential'
          ? isHigh
            ? 240
            : 75
          : cat === 'office'
            ? isHigh
              ? 320
              : 110
            : cat === 'industrial'
              ? 180
              : 120;

      const slightJitter = !isHigh ? this.rng.range(-0.08, 0.08) : 0;
      const rotation = Math.round(spot.roadAngle / (Math.PI / 2)) * (Math.PI / 2) + slightJitter;

      this.buildings.push({
        id: `b_${this.counters.building++}`,
        districtId: district.id,
        category: cat,
        archetype,
        x: spot.wx,
        z: spot.wz,
        baseY: spot.baseY,
        footprintW: w,
        footprintD: d,
        height: h,
        growthProgress: instantGrow ? 1 : 0.08,
        lifecycle: instantGrow ? 'active' : 'constructing',
        rotation,
        capacity,
        occupied: instantGrow ? Math.round(capacity * 0.72) : Math.round(capacity * 0.25),
      });
    }
  }

  private sampleCategory(r: ZoneRatioMap): ZoneCategory {
    const u = this.rng.next();
    let acc = r.residential;
    if (u < acc) return 'residential';
    acc += r.commercial;
    if (u < acc) return 'commercial';
    acc += r.office;
    if (u < acc) return 'office';
    acc += r.industrial;
    if (u < acc) return 'industrial';
    return 'greenery';
  }

  private pickArchetype(
    cat: Exclude<ZoneCategory, 'greenery'>,
    isHigh: boolean,
    baseY: number,
    nearCoast: boolean,
    avgPrice: number,
  ): BuildingArchetype {
    if (cat === 'residential') {
      // 2~3 阶高海拔山丘天然倾向低密山景别墅风貌，避免山顶堆砌突兀摩天楼
      if (baseY >= 0.85) return 'villa_hill';
      if (!isHigh) {
        if (baseY >= 0.4) return 'villa_hill';
        if (nearCoast) return 'villa_coast';
        return 'suburb_house';
      }
      if (avgPrice >= 5.2) return 'luxury_tower';
      if (avgPrice <= 2.6) return this.rng.next() < 0.5 ? 'urban_village' : 'public_housing';
      return 'mid_apt';
    }
    if (cat === 'commercial') return isHigh ? 'mall' : 'street_shop';
    if (cat === 'office') return isHigh ? 'cbd_tower' : 'office_park';
    return this.rng.next() < 0.5 ? 'factory_heavy' : 'factory_light';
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
        if (vol > 2) odRequests.push({ fromNodeId: fromId, toNodeId: toId, volume: vol });
      }
    }

    // 仅当存在至少 2 个实际有路相连的外部出入口时，才产生穿境外部车流；同时加入有居民/岗位片区与外部通道间的对外通勤车流
    const activeExternalNodes = this.roadNodes.filter((n) => n.isExternal && extNodes.has(n.id));
    if (activeExternalNodes.length >= 2) {
      odRequests.push({
        fromNodeId: activeExternalNodes[0].id,
        toNodeId: activeExternalNodes[activeExternalNodes.length - 1].id,
        volume: 85 + this.districts.length * 18,
      });
    }
    if (activeExternalNodes.length >= 1) {
      const extAnchor = activeExternalNodes[0].id;
      for (const d of this.districts) {
        const dNode = districtNode.get(d.id);
        if (!dNode || dNode === extAnchor) continue;
        const extVol = (d.population * 0.08 + d.jobs * 0.06);
        if (extVol > 2) {
          odRequests.push({ fromNodeId: dNode, toNodeId: extAnchor, volume: extVol });
        }
      }
    }

    const res = assignTrafficFlows(this.roadNodes, graphEdges, odRequests, transitEdges, lineInputs);
    this.avgCommuteMin = Number(Math.max(7.5, Math.min(65, res.avgTravelTime * 1.45)).toFixed(1));
    this.transitShare = res.transitShare;

    // 回写道路状态：
    // 1. 不连通的孤立道路强制清零（绝无幽灵车）；
    // 2. 已连通外部世界、且紧邻有居民/岗位的活跃片区的支路与沿街干道，叠加真实社区出入微循环车流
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
            localAccessFlow += Math.min(90, activity * 0.045);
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

      // 基础地价场（自然临水 + 自动基础学校 + 绿地 + 轨交/公交站点TOD红利 - 工业噪音）
      const nearWater = d.center[0] < -3 ? 0.22 : 0.08;
      const schoolBonus = d.hasAutoSchool ? 0.16 : 0.04;
      const greenBonus = d.targetRatios.greenery * 0.4;
      const indPenalty = d.targetRatios.industrial * 0.25;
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
      const landValue = Math.max(0.18, Math.min(1, 0.42 + nearWater + schoolBonus + greenBonus + transitBonus - indPenalty));

      const cohort = this.cohorts.find((c) => c.districtId === d.id);
      const resCap = districtResCap.get(d.id) ?? 0;

      // 人口迁入受住房容量 + JobPower + 外部世界道路连通性三重约束
      // 若外部连接路被删掉或本片区未连通外部世界，则绝无新人口流入！
      if (cohort) {
        const targetPop = roadStatus.hasRoadAccess
          ? Math.round(resCap * Math.min(0.96, 0.25 + 0.72 * jobPower))
          : 0;
        let delta = Math.round((targetPop - cohort.population) * 0.35);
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
      d.hasAutoSchool = d.population >= 300;
      d.dominantIndustries = this.inferIndustries(d.actualRatios);
    }

    // 4. 更新建筑实际在岗/入住
    for (const b of this.buildings) {
      if (b.lifecycle === 'vacant') {
        b.occupied = 0;
        continue;
      }
      if (b.category === 'residential') {
        const d = this.districts.find((item) => item.id === b.districtId);
        const cap = Math.max(1, districtResCap.get(b.districtId) ?? 1);
        const rate = d ? Math.min(1, d.population / cap) : 0;
        b.occupied = Math.round(b.capacity * rate);
      } else {
        const jobFill = totalJobCap > 0 ? Math.min(1, (totalPop * 0.62) / totalJobCap) : 0;
        b.occupied = Math.round(b.capacity * jobFill);
      }
    }

    // 5. 自动财政稳态结算（无升级契税套利，纯靠稳态税收 - 路网维护）
    const taxIncome = this.districts.reduce((acc, d) => acc + d.population * 0.008 * d.avgPrice + d.jobs * 0.012, 0);
    const roadMaint = this.roadEdges.length * 1.4;
    this.monthlyNet = Math.round(taxIncome - roadMaint);
    this.treasury = Math.max(-500, Math.round(this.treasury + this.monthlyNet));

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

  /** 慢频（每 18 Tick = 3 模拟月）：滞回缓冲下的建筑补建与自然升密 */
  private runSlowStep(): void {
    for (const d of this.districts) {
      this.populateDistrictBuildings(d, false);
      // 自由生长模式下，高需求高房价低密片区平滑升密
      if (d.freedom === 'free' && d.density === 'low' && d.avgPrice > 5.8 && d.population > 420 && !d.policies.includes('height_limit')) {
        d.density = 'high';
        this.pushEvent('positive', '自然升密', `「${d.name}」活力旺盛，正自发向高密度现代社区演进`, {
          x: d.center[0],
          z: d.center[1],
          inspectKind: 'district',
          inspectId: d.id,
        });
      }
    }
  }

  private pushEvent(
    severity: SimulationEvent['severity'],
    tag: string,
    message: string,
    focusTarget?: SimulationEvent['focusTarget'],
  ): void {
    const evt: SimulationEvent = {
      id: `evt_${this.counters.event++}`,
      tick: this.tick,
      monthLabel: this.simDateLabel(),
      severity,
      tag,
      message,
      focusTarget,
    };
    this.recentEvents = [evt, ...this.recentEvents].slice(0, 15);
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
      edgeBufferCells: this.edgeBufferCells,
      terrain: this.terrain,
      stats: {
        cityName: `乌托邦 · #${this.seed % 10000}`,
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
      roadNodes: this.roadNodes.map((n) => ({ ...n })),
      districts: this.districts.map((d) => ({ ...d, cells: [...d.cells] })),
      buildings: this.buildings.map((b) => ({ ...b })),
      roads,
      transitLines,
      recentEvents: [...this.recentEvents],
    };
  }

  public getInspectorData(kind: InspectorData['kind'], id: string): InspectorData | null {
    if (kind === 'building') {
      const b = this.buildings.find((item) => item.id === id);
      if (!b) return null;
      return this.getInspectorData('district', b.districtId);
    }

    if (kind === 'district') {
      const d = this.districts.find((item) => item.id === id);
      if (!d) return null;
      const extNodes = this.computeExternalConnectedNodes();
      const roadStatus = this.getDistrictRoadStatus(d, extNodes);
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
        districtDetails: { ...d },
      };
    }

    if (kind === 'road') {
      const r = this.roadEdges.find((e) => e.id === id);
      if (!r) return null;
      return {
        kind: 'road',
        id: r.id,
        title: r.name,
        subtitle: `${r.tier === 'expressway' ? '快速路' : r.tier === 'arterial' ? '城市主干道' : '社区支路'}${
          r.controlPoint ? ' · 平滑曲线段' : ''
        }${r.isBridge ? ' · 自动跨河桥' : ''}${r.isTunnel ? ' · 自动穿山隧道' : ''}`,
        metrics: [
          { label: '容量压力 (V/C)', value: r.vcRatio.toFixed(2), trend: r.vcRatio >= 0.85 ? 'up' : 'flat' },
          { label: 'BPR 通行延误', value: `${r.delayFactor.toFixed(2)}x` },
          { label: '公交专用道', value: r.hasBusLane ? '已启用' : '未启用' },
        ],
        factors: [
          {
            label: r.vcRatio >= 0.85 ? '道路已接近容量饱和，可原位升级或引流至轨交' : '道路通行能力充裕',
            impact: r.vcRatio >= 0.85 ? 'negative' : 'positive',
            strength: r.vcRatio >= 0.85 ? '容量预警' : '畅通平稳',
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

    return null;
  }

  public exportSave(): SaveFileV1 {
    return {
      schemaVersion: WORLD_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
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
      cohorts: this.cohorts.map((c) => ({ ...c })),
      recentEvents: this.recentEvents.map((e) => ({ ...e })),
      eventCooldowns: { ...this.eventCooldowns },
    };
  }

  public loadSave(save: SaveFileV1, clearUndo = true): void {
    this.seed = save.seed;
    this.rng = SeededPRNG.fromState(save.prngState);
    this.mapSize = save.mapSize;
    this.edgeBufferCells = save.edgeBufferCells;
    this.terrain = generateTerrain(save.seed, save.mapSize, save.edgeBufferCells);
    this.districtGrid = new Int16Array(save.mapSize * save.mapSize);
    this.tick = save.tick;
    this.treasury = save.treasury;
    this.monthlyNet = save.monthlyNet;
    this.counters = {
      ...save.counters,
      transitLine: save.counters.transitLine ?? 1,
      station: save.counters.station ?? 1,
    };
    this.roadNodes = save.roadNodes.map((n) => ({ ...n }));
    this.roadEdges = save.roadEdges.map((e) => ({
      ...e,
      controlPoint: e.controlPoint ? ([...e.controlPoint] as [number, number]) : undefined,
    }));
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
    this.buildings = save.buildings.map((b) => ({ ...b }));
    this.cohorts = save.cohorts.map((c) => ({ ...c }));
    this.recentEvents = save.recentEvents.map((e) => ({ ...e }));
    this.eventCooldowns = { ...save.eventCooldowns };
    if (clearUndo) this.undoStack = [];
  }
}
