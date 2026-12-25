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
  type PlayerCommand,
  type RenderSnapshot,
  type RoadNodeItem,
  type RoadSegmentRenderItem,
  type RoadTier,
  type SaveFileV1,
  type SimSpeed,
  type SimulationEvent,
  type TerrainSnapshot,
  type ZoneCategory,
  type ZoneRatioMap,
} from '../types/world';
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
} from './TrafficRouter';

interface InternalEdge {
  id: string;
  name: string;
  fromNodeId: string;
  toNodeId: string;
  tier: RoadTier;
  isBridge: boolean;
  isTunnel: boolean;
  hasBusLane: boolean;
  flow: number;
  vcRatio: number;
  delayFactor: number;
  autoDistrictId?: string; // 标记由片区自动生长的社区支路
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

  private counters = { node: 1, edge: 1, district: 1, building: 1, event: 1 };
  private roadNodes: RoadNodeItem[] = [];
  private roadEdges: InternalEdge[] = [];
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
        this.addRoadSegment(cmd.from, cmd.to, cmd.tier);
        this.runFastStep();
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
    this.counters = { node: 1, edge: 1, district: 1, building: 1, event: 1 };
    this.roadNodes = [];
    this.roadEdges = [];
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

    // 2. 若靠近已有道路中段，自动吸附至垂足并分裂旧边形成真正连通的丁字路口
    let bestEdge: InternalEdge | null = null;
    let bestProj: { x: number; z: number } | null = null;
    let bestEdgeDist = snapRadius;

    for (const e of this.roadEdges) {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-6) continue;
      const t = Math.max(0.05, Math.min(0.95, ((x - a.x) * dx + (z - a.z) * dz) / lenSq));
      const px = a.x + t * dx;
      const pz = a.z + t * dz;
      const d = Math.hypot(x - px, z - pz);
      if (d < bestEdgeDist) {
        bestEdgeDist = d;
        bestEdge = e;
        bestProj = { x: px, z: pz };
      }
    }

    const finalX = bestProj ? bestProj.x : Math.round(x * 2) / 2;
    const finalZ = bestProj ? bestProj.z : Math.round(z * 2) / 2;

    const half = this.mapSize / 2;
    const isExternal =
      Math.abs(finalX) >= half - this.edgeBufferCells || Math.abs(finalZ) >= half - this.edgeBufferCells;
    const node: RoadNodeItem = {
      id: `n_${this.counters.node++}`,
      x: finalX,
      z: finalZ,
      isExternal,
    };
    this.roadNodes.push(node);

    // 在垂足处打断旧边，使新旧道路真正拓扑连通（各子段独立重算桥隧属性，避免误继承隧道口）
    if (bestEdge) {
      const origA = this.roadNodes.find((n) => n.id === bestEdge!.fromNodeId);
      const origB = this.roadNodes.find((n) => n.id === bestEdge!.toNodeId);
      const t1 = origA ? this.evaluateEdgeTerrain(origA, node, bestEdge.tier) : { isBridge: false, isTunnel: false };
      const t2 = origB ? this.evaluateEdgeTerrain(node, origB, bestEdge.tier) : { isBridge: false, isTunnel: false };
      this.roadEdges = this.roadEdges.filter((e) => e.id !== bestEdge!.id);
      this.roadEdges.push(
        { ...bestEdge, id: `e_${this.counters.edge++}`, fromNodeId: bestEdge.fromNodeId, toNodeId: node.id, ...t1 },
        { ...bestEdge, id: `e_${this.counters.edge++}`, fromNodeId: node.id, toNodeId: bestEdge.toNodeId, ...t2 },
      );
    }

    return node;
  }

  /** 独立评估单条路段是否真正跨水架桥或穿山隧道（社区支路绝不生成隧道洞门，分段后不误继承） */
  private evaluateEdgeTerrain(
    a: RoadNodeItem,
    b: RoadNodeItem,
    tier: RoadTier,
  ): { isBridge: boolean; isTunnel: boolean } {
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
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
    const steps = 16;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const wx = a.x + (b.x - a.x) * t;
      const wz = a.z + (b.z - a.z) * t;
      const s = sampleElev(wx, wz);
      if (s.water) isBridge = true;
      if (s.elev >= 0.85) highMountainSamples++;
      if (s.elev > maxMidElev) maxMidElev = s.elev;
    }

    // 仅主干道/快速路、长度 >= 5 格、且真正从山体两侧“穿透”高海拔山脊时才生成穿山隧道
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
  ): void {
    const startNode = this.findOrCreateNode(from[0], from[1]);
    const endNode = this.findOrCreateNode(to[0], to[1]);
    if (startNode.id === endNode.id) return;

    // 避免重复边
    const dup = this.roadEdges.some(
      (e) =>
        (e.fromNodeId === startNode.id && e.toNodeId === endNode.id) ||
        (e.fromNodeId === endNode.id && e.toNodeId === startNode.id),
    );
    if (dup) return;

    // 简单检测与已有边的中段交叉并在交点打断（保证拓扑连通，且各子段独立重算桥隧）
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
      const hit = this.segmentIntersect(startNode.x, startNode.z, endNode.x, endNode.z, a.x, a.z, b.x, b.z);
      if (hit) {
        const midNode = this.findOrCreateNode(hit.x, hit.z, 0.8);
        const t1 = this.evaluateEdgeTerrain(a, midNode, edge.tier);
        const t2 = this.evaluateEdgeTerrain(midNode, b, edge.tier);
        // 分裂旧边
        this.roadEdges = this.roadEdges.filter((e) => e.id !== edge.id);
        this.roadEdges.push(
          { ...edge, id: `e_${this.counters.edge++}`, fromNodeId: a.id, toNodeId: midNode.id, ...t1 },
          { ...edge, id: `e_${this.counters.edge++}`, fromNodeId: midNode.id, toNodeId: b.id, ...t2 },
        );
        splitPoints.push({ t: hit.t, node: midNode });
      }
    }

    splitPoints.sort((a, b) => a.t - b.t);
    const chain = [startNode, ...splitPoints.map((s) => s.node), endNode];
    const roadName = customName ?? pickRoadName(this.roadEdges.length);

    for (let i = 0; i < chain.length - 1; i++) {
      if (chain[i].id === chain[i + 1].id) continue;
      const { isBridge, isTunnel } = this.evaluateEdgeTerrain(chain[i], chain[i + 1], tier);
      this.roadEdges.push({
        id: `e_${this.counters.edge++}`,
        name: roadName,
        fromNodeId: chain[i].id,
        toNodeId: chain[i + 1].id,
        tier,
        isBridge,
        isTunnel,
        hasBusLane: false,
        flow: 0,
        vcRatio: 0,
        delayFactor: 1,
        autoDistrictId,
      });
    }

    // 任意新道路（含手绘主干道与自动社区支路）修通时，自动清理红线范围内的冲突建筑，彻底杜绝建筑压路
    this.buildings = this.buildings.filter((b) =>
      this.isClearOfRoads(b.x, b.z, Math.hypot(b.footprintW, b.footprintD)),
    );
  }

  private segmentIntersect(
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    x3: number,
    z3: number,
    x4: number,
    z4: number,
  ): { x: number; z: number; t: number } | null {
    const denom = (x1 - x2) * (z3 - z4) - (z1 - z2) * (x3 - x4);
    if (Math.abs(denom) < 1e-5) return null;
    const t = ((x1 - x3) * (z3 - z4) - (z1 - z3) * (x3 - x4)) / denom;
    const u = -((x1 - x2) * (z1 - z3) - (z1 - z2) * (x1 - x3)) / denom;
    if (t > 0.05 && t < 0.95 && u > 0.05 && u < 0.95) {
      return { x: x1 + t * (x2 - x1), z: z1 + t * (z2 - z1), t };
    }
    return null;
  }

  private demolishAt(wx: number, wz: number): void {
    // 1. 优先拆除附近道路边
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

  /** 有机自然落位：打破机械网格阵列，沿支路/主干道自然聚落生长，带微偏移、体量错落与朝向道路 */
  private populateDistrictBuildings(district: DistrictSnapshot, instantGrow: boolean, batchLimit?: number): void {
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
      if (distPointToSeg2D(wx, wz, a.x, a.z, b.x, b.z) < r + roadHalfW + 0.36) {
        return false;
      }
    }
    return true;
  }

  private nearestRoadNodeId(x: number, z: number): string | null {
    let best: RoadNodeItem | null = null;
    let bestD = Infinity;
    for (const n of this.roadNodes) {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best ? best.id : null;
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

  /** 快频（每 1 Tick）：交通分配 + 建筑陆续自然生长（非秒长） */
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

    // 2. 构建 TAZ 级 OD 需求（住宅人口 → 就业岗位）
    const graphEdges: GraphEdge[] = this.roadEdges.map((e) => {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId)!;
      const b = this.roadNodes.find((n) => n.id === e.toNodeId)!;
      const len = Math.max(1, Math.hypot(a.x - b.x, a.z - b.z));
      return {
        id: e.id,
        from: e.fromNodeId,
        to: e.toNodeId,
        length: len,
        capacity: edgeCapacityForTier(e.tier),
        baseTime: edgeBaseTime(len, e.tier),
        flow: e.flow,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
      };
    });

    const districtNode = new Map<string, string>();
    for (const d of this.districts) {
      const nid = this.nearestRoadNodeId(d.center[0], d.center[1]);
      if (nid) districtNode.set(d.id, nid);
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

    // 加上少量外部高速穿境基础车流（开局不冷清）
    const externalNodes = this.roadNodes.filter((n) => n.isExternal);
    if (externalNodes.length >= 2) {
      odRequests.push({
        fromNodeId: externalNodes[0].id,
        toNodeId: externalNodes[externalNodes.length - 1].id,
        volume: 85 + this.districts.length * 18,
      });
    }

    const res = assignTrafficFlows(this.roadNodes, graphEdges, odRequests);
    this.avgCommuteMin = Number(Math.max(8, Math.min(65, res.avgTravelTime * 1.45)).toFixed(1));

    // 回写平滑后的交通状态
    const byId = new Map(graphEdges.map((g) => [g.id, g]));
    for (const e of this.roadEdges) {
      const g = byId.get(e.id);
      if (g) {
        e.flow = g.flow;
        e.vcRatio = g.vcRatio;
        e.delayFactor = g.delayFactor;
      }
    }
  }

  /** 中频（每 6 Tick = 1 模拟月）：JobPower、两场价格、家庭群组就业与迁入、自动财政 */
  private runMediumStep(): void {
    // 1. 构建邻接表供单源 Dijkstra 算通勤衰减
    const adjacency = new Map<string, GraphEdge[]>();
    for (const n of this.roadNodes) adjacency.set(n.id, []);
    for (const e of this.roadEdges) {
      const a = this.roadNodes.find((n) => n.id === e.fromNodeId);
      const b = this.roadNodes.find((n) => n.id === e.toNodeId);
      if (!a || !b) continue;
      const len = Math.max(1, Math.hypot(a.x - b.x, a.z - b.z));
      const ge: GraphEdge = {
        id: e.id,
        from: e.fromNodeId,
        to: e.toNodeId,
        length: len,
        capacity: edgeCapacityForTier(e.tier),
        baseTime: edgeBaseTime(len, e.tier),
        flow: e.flow,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
      };
      adjacency.get(e.fromNodeId)?.push(ge);
      adjacency.get(e.toNodeId)?.push(ge);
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

    // 3. 逐片区计算修正版 JobPower ∈ [0,1] 与两场价格
    for (const d of this.districts) {
      const originNode = this.nearestRoadNodeId(d.center[0], d.center[1]);
      const distMap = originNode ? runSingleSourceDijkstra(originNode, adjacency).dist : new Map<string, number>();

      let rawJob = 0;
      for (const other of this.districts) {
        const destNode = this.nearestRoadNodeId(other.center[0], other.center[1]);
        const travel = other.id === d.id ? 2 : destNode ? (distMap.get(destNode) ?? 45) : 45;
        const active = districtActiveJobs.get(other.id) ?? 0;
        const vac = districtVacancies.get(other.id) ?? 0;
        const effectiveJobs = active + BALANCE.sim.vacancyJobWeight * vac;
        const wageWeight = other.targetRatios.office > 0.25 ? 1.8 : other.targetRatios.industrial > 0.4 ? 1.0 : 1.3;
        rawJob += effectiveJobs * wageWeight * Math.exp(-0.065 * travel);
      }

      // 归一化至 [0,1] 并引入对数饱和
      const jobPower = Math.max(0, Math.min(1, Math.log(1 + rawJob / 350) / Math.log(1 + 25)));

      // 基础地价场（自然临水 + 自动基础学校 + 绿地 - 工业噪音）
      const nearWater = d.center[0] < -3 ? 0.22 : 0.08;
      const schoolBonus = d.hasAutoSchool ? 0.16 : 0.04;
      const greenBonus = d.targetRatios.greenery * 0.4;
      const indPenalty = d.targetRatios.industrial * 0.25;
      const landValue = Math.max(0.18, Math.min(1, 0.42 + nearWater + schoolBonus + greenBonus - indPenalty));

      const cohort = this.cohorts.find((c) => c.districtId === d.id);
      const resCap = districtResCap.get(d.id) ?? 0;

      // 人口迁入受住房容量 + JobPower 就业引力双重约束（无住房或无就业不会无限增长）
      if (cohort) {
        const targetPop = Math.round(resCap * Math.min(0.96, 0.25 + 0.72 * jobPower));
        const delta = Math.round((targetPop - cohort.population) * 0.35);
        cohort.population = Math.max(0, Math.min(resCap, cohort.population + delta));
        cohort.employed = Math.round(cohort.population * 0.62 * cityEmploymentRatio);
        cohort.housingDemand = targetPop;
        d.population = cohort.population;
        d.employed = cohort.employed;
      }

      // 住房供需约束（防止脱离购买力的无限通胀）
      const occupancy = resCap > 0 ? d.population / resCap : 0;
      const demandMult = 0.8 + 0.4 * Math.min(1.1, occupancy);
      const rawPrice = 11.5 * landValue * (0.35 + 0.65 * jobPower) * demandMult;
      d.avgPrice = Number(Math.max(1.4, Math.min(12.5, rawPrice)).toFixed(2));
      d.jobs = districtJobCap.get(d.id) ?? 0;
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
      const segs = 5;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const wx = a.x + (b.x - a.x) * t;
        const wz = a.z + (b.z - a.z) * t;
        const [gx, gz] = worldToGrid(wx, wz, this.mapSize);
        const inBounds = gx >= 0 && gx < this.mapSize && gz >= 0 && gz < this.mapSize;
        const idx = inBounds ? gz * this.mapSize + gx : 0;
        const overWater = inBounds && this.terrain.water[idx] > 0;
        const elev = inBounds ? this.terrain.elevation[idx] : 0;
        const y = overWater ? 0.62 : e.isTunnel && elev >= 0.72 ? 0.2 : Math.max(0.06, elev + 0.06);
        pts.push([wx, y, wz]);
      }

      roads.push({
        id: e.id,
        name: e.name,
        fromNodeId: e.fromNodeId,
        toNodeId: e.toNodeId,
        tier: e.tier,
        points: pts,
        isBridge: e.isBridge,
        isTunnel: e.isTunnel,
        hasBusLane: e.hasBusLane,
        vcRatio: e.vcRatio,
        delayFactor: e.delayFactor,
        flowRate: Math.min(1, Math.max(0.15, e.vcRatio * 0.9)),
      });
    }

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
        transitShare: 0,
        treasury: this.treasury,
        monthlyNet: this.monthlyNet,
        canUndo: this.speed === 0 && this.undoStack.length > 0,
      },
      roadNodes: this.roadNodes.map((n) => ({ ...n })),
      districts: this.districts.map((d) => ({ ...d, cells: [...d.cells] })),
      buildings: this.buildings.map((b) => ({ ...b })),
      roads,
      transitLines: [],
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
      return {
        kind: 'district',
        id: d.id,
        title: d.name,
        subtitle: `${d.density === 'high' ? '高密度' : '低密度'}弹性片区 · ${
          d.hasAutoSchool ? '已自动配置社区小学与绿地' : '初期成长中'
        }`,
        metrics: [
          { label: '市场均价', value: `¥${d.avgPrice.toFixed(1)}万/㎡`, trend: d.avgPrice > 5 ? 'up' : 'flat' },
          { label: '常住人口', value: d.population.toLocaleString() },
          { label: '岗位容量', value: d.jobs.toLocaleString() },
        ],
        factors: [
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
        subtitle: `${r.tier === 'expressway' ? '快速路' : r.tier === 'arterial' ? '主干道' : '支路'}${
          r.isBridge ? ' · 自动跨河桥' : ''
        }${r.isTunnel ? ' · 自动穿山隧道' : ''}`,
        metrics: [
          { label: '容量压力 (V/C)', value: r.vcRatio.toFixed(2), trend: r.vcRatio >= 0.85 ? 'up' : 'flat' },
          { label: 'BPR 通行延误', value: `${r.delayFactor.toFixed(2)}x` },
          { label: '当前流量', value: `${Math.round(r.flow)}` },
        ],
        factors: [
          {
            label: r.vcRatio >= 0.85 ? '道路已接近容量饱和上限' : '道路通行能力充裕',
            impact: r.vcRatio >= 0.85 ? 'negative' : 'positive',
            strength: r.vcRatio >= 0.85 ? '容量预警' : '畅通平稳',
          },
        ],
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
      roadEdges: this.roadEdges.map((e) => ({ ...e })),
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
    this.counters = { ...save.counters };
    this.roadNodes = save.roadNodes.map((n) => ({ ...n }));
    this.roadEdges = save.roadEdges.map((e) => ({ ...e }));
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
