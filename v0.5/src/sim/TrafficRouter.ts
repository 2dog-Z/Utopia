import { BALANCE } from '../config/balance';
import type { JunctionType, RoadNodeItem, RoadTier } from '../types/world';

export type EdgeMode = 'road' | 'metro' | 'bus' | 'rail' | 'access';

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  length: number;
  capacity: number;
  baseTime: number;
  flow: number;
  vcRatio: number;
  delayFactor: number;
  mode?: EdgeMode;
  lineId?: string;
  hasBusLane?: boolean;
}

export interface ODRequest {
  fromNodeId: string;
  toNodeId: string;
  volume: number;
  fromLabel?: string;
  toLabel?: string;
  fromDistrictId?: string;
  toDistrictId?: string;
  kind?: 'commute' | 'external' | 'through';
}

export interface EdgeODContribution {
  fromLabel: string;
  toLabel: string;
  volume: number;
  kind: 'commute' | 'external' | 'through' | 'local';
  fromDistrictId?: string;
  toDistrictId?: string;
}

export interface TransitLineInput {
  id: string;
  mode: 'metro' | 'bus';
  stationIds: string[];
  isLoop: boolean;
  manualVehicleDelta: number;
  prevRidership: number;
}

export interface TransitLineSimResult {
  lineId: string;
  ridership: number;
  capacity: number;
  ridershipLoad: number;
  trainCount: number;
  waitTimeMin: number;
  status: 'smooth' | 'busy' | 'crowded';
}

const TIER_CAPACITY: Record<RoadTier, number> = {
  local: 260,
  arterial: 620,
  expressway: 1150,
};

const TIER_SPEED: Record<RoadTier, number> = {
  local: 1.0,
  arterial: 1.55,
  expressway: 2.3,
};

export function edgeCapacityForTier(
  tier: RoadTier,
  fromJunction: JunctionType = 'standard',
  toJunction: JunctionType = 'standard',
): number {
  const m1 = BALANCE.sim.junctionCapacityMul[fromJunction] ?? 1.0;
  const m2 = BALANCE.sim.junctionCapacityMul[toJunction] ?? 1.0;
  return Math.round(TIER_CAPACITY[tier] * ((m1 + m2) / 2));
}

export function edgeBaseTime(length: number, tier: RoadTier): number {
  return Math.max(0.2, length / TIER_SPEED[tier]);
}

/** 轻量二进制最小堆（O((V+E) log V)，零外部依赖，100% 确定性） */
class MinHeap {
  private items: Array<{ id: string; d: number }> = [];

  public get size(): number {
    return this.items.length;
  }

  public push(item: { id: string; d: number }): void {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  public pop(): { id: string; d: number } | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[i].d >= this.items[parent].d) break;
      [this.items[i], this.items[parent]] = [this.items[parent], this.items[i]];
      i = parent;
    }
  }

  private sinkDown(i: number): void {
    const n = this.items.length;
    while (true) {
      let smallest = i;
      const l = i * 2 + 1;
      const r = i * 2 + 2;
      if (l < n && this.items[l].d < this.items[smallest].d) smallest = l;
      if (r < n && this.items[r].d < this.items[smallest].d) smallest = r;
      if (smallest === i) break;
      [this.items[i], this.items[smallest]] = [this.items[smallest], this.items[i]];
      i = smallest;
    }
  }
}

interface DijkstraResult {
  dist: Map<string, number>;
  prevEdge: Map<string, GraphEdge>;
}

/**
 * 自研单源多模态二叉堆 Dijkstra（零外部依赖，100% 确定性）
 * 1 次调用即可算出起点到全城所有节点（道路 + 地铁 + 公交）的最短广义通勤时间
 */
export function runSingleSourceDijkstra(
  startId: string,
  adjacency: Map<string, GraphEdge[]>,
  penaltyEdges?: Set<string>,
  penaltyMultiplier = 1.35,
): DijkstraResult {
  const dist = new Map<string, number>();
  const prevEdge = new Map<string, GraphEdge>();
  const visited = new Set<string>();

  dist.set(startId, 0);
  const heap = new MinHeap();
  heap.push({ id: startId, d: 0 });

  while (heap.size > 0) {
    const current = heap.pop()!;
    if (visited.has(current.id)) continue;
    visited.add(current.id);

    const neighbors = adjacency.get(current.id);
    if (!neighbors) continue;

    for (const edge of neighbors) {
      const nextId = edge.from === current.id ? edge.to : edge.from;
      if (visited.has(nextId)) continue;

      const penalty = penaltyEdges?.has(edge.id) ? penaltyMultiplier : 1.0;
      const weight = edge.baseTime * edge.delayFactor * penalty;
      const cand = current.d + weight;
      const old = dist.get(nextId);
      if (old === undefined || cand < old) {
        dist.set(nextId, cand);
        prevEdge.set(nextId, edge);
        heap.push({ id: nextId, d: cand });
      }
    }
  }

  return { dist, prevEdge };
}

function reconstructPath(targetId: string, startId: string, prevEdge: Map<string, GraphEdge>): GraphEdge[] {
  const path: GraphEdge[] = [];
  let cur = targetId;
  let guard = 0;
  while (cur !== startId && guard < 260) {
    const e = prevEdge.get(cur);
    if (!e) return [];
    path.push(e);
    cur = e.from === cur ? e.to : e.from;
    guard++;
  }
  return path.reverse();
}

/**
 * 多模态 K=2 差异路径惩罚 + Logit 概率分流 + EMA 流量平滑 + BPR/轨交容量更新
 */
export function assignTrafficFlows(
  nodes: RoadNodeItem[],
  roadEdges: GraphEdge[],
  odRequests: ODRequest[],
  transitEdges: GraphEdge[] = [],
  transitLines: TransitLineInput[] = [],
): {
  avgTravelTime: number;
  reachableRatio: number;
  transitShare: number;
  transitResults: Map<string, TransitLineSimResult>;
  edgeODMap: Map<string, Map<string, EdgeODContribution>>;
} {
  const allEdges = [...roadEdges, ...transitEdges];
  const adjacency = new Map<string, GraphEdge[]>();

  for (const n of nodes) adjacency.set(n.id, []);
  for (const e of allEdges) {
    if (!adjacency.has(e.from)) adjacency.set(e.from, []);
    if (!adjacency.has(e.to)) adjacency.set(e.to, []);
    adjacency.get(e.from)!.push(e);
    adjacency.get(e.to)!.push(e);
  }

  const targetFlow = new Map<string, number>();
  for (const e of allEdges) targetFlow.set(e.id, 0);

  const byOrigin = new Map<string, ODRequest[]>();
  for (const req of odRequests) {
    if (req.volume <= 0 || req.fromNodeId === req.toNodeId) continue;
    const list = byOrigin.get(req.fromNodeId) ?? [];
    list.push(req);
    byOrigin.set(req.fromNodeId, list);
  }

  let totalVol = 0;
  let reachableVol = 0;
  let transitVol = 0;
  let weightedTime = 0;
  const lineRidershipTarget = new Map<string, number>();
  const edgeODMap = new Map<string, Map<string, EdgeODContribution>>();

  const recordPathVolume = (path: GraphEdge[], vol: number, req: ODRequest) => {
    const usedLines = new Set<string>();
    let usesTransit = false;
    const odKey = `${req.fromLabel ?? req.fromNodeId}→${req.toLabel ?? req.toNodeId}`;
    for (const e of path) {
      targetFlow.set(e.id, (targetFlow.get(e.id) ?? 0) + vol);
      if ((!e.mode || e.mode === 'road') && vol > 0.2) {
        let bucket = edgeODMap.get(e.id);
        if (!bucket) {
          bucket = new Map();
          edgeODMap.set(e.id, bucket);
        }
        const prev = bucket.get(odKey);
        if (prev) {
          prev.volume += vol;
        } else {
          bucket.set(odKey, {
            fromLabel: req.fromLabel ?? '起点区域',
            toLabel: req.toLabel ?? '终点区域',
            volume: vol,
            kind: req.kind ?? 'commute',
            fromDistrictId: req.fromDistrictId,
            toDistrictId: req.toDistrictId,
          });
        }
      }
      if ((e.mode === 'metro' || e.mode === 'bus' || e.mode === 'rail') && e.lineId) {
        usesTransit = true;
        usedLines.add(e.lineId);
      }
    }
    if (usesTransit) {
      transitVol += vol;
      for (const lid of usedLines) {
        lineRidershipTarget.set(lid, (lineRidershipTarget.get(lid) ?? 0) + vol);
      }
    }
  };

  for (const [originId, reqs] of byOrigin.entries()) {
    const primary = runSingleSourceDijkstra(originId, adjacency);

    for (const req of reqs) {
      totalVol += req.volume;
      const d1 = primary.dist.get(req.toNodeId);
      if (d1 === undefined) continue;

      const path1 = reconstructPath(req.toNodeId, originId, primary.prevEdge);
      if (path1.length === 0) continue;

      reachableVol += req.volume;

      const penaltySet = new Set(path1.map((e) => e.id));
      const secondary = runSingleSourceDijkstra(originId, adjacency, penaltySet, 1.38);
      const d2 = secondary.dist.get(req.toNodeId);
      const path2 = d2 !== undefined ? reconstructPath(req.toNodeId, originId, secondary.prevEdge) : [];
      const isDistinct = path2.length > 0 && path2.some((e) => !penaltySet.has(e.id));

      if (isDistinct && d2 !== undefined) {
        const theta = 0.28;
        const w1 = Math.exp(-theta * d1);
        const w2 = Math.exp(-theta * d2);
        const p1 = w1 / (w1 + w2);
        const p2 = 1 - p1;

        recordPathVolume(path1, req.volume * p1, req);
        recordPathVolume(path2, req.volume * p2, req);
        weightedTime += req.volume * (d1 * p1 + d2 * p2);
      } else {
        recordPathVolume(path1, req.volume, req);
        weightedTime += req.volume * d1;
      }
    }
  }

  // 道路边 EMA 流量平滑 + 解耦计算 V/C 与 BPR 延误
  const ema = BALANCE.sim.emaFlowAlpha;
  for (const e of roadEdges) {
    const desired = targetFlow.get(e.id) ?? 0;
    e.flow = Math.max(0, e.flow * (1 - ema) + desired * ema);
    e.vcRatio = Number(Math.min(1.8, e.flow / Math.max(1, e.capacity)).toFixed(2));
    e.delayFactor = Number(
      (1 + BALANCE.sim.bprAlpha * Math.pow(e.vcRatio, BALANCE.sim.bprBeta)).toFixed(2),
    );
  }

  // 公交与地铁线路：默认按客流自动配车，受线路物理最大配车数与运力约束
  const transitResults = new Map<string, TransitLineSimResult>();
  for (const line of transitLines) {
    const rawTarget = lineRidershipTarget.get(line.id) ?? 0;
    const ridership = Math.round(line.prevRidership * (1 - ema) + rawTarget * ema);
    const vehCap = line.mode === 'metro' ? BALANCE.sim.metroVehicleCap : BALANCE.sim.busVehicleCap;
    const maxVeh = line.mode === 'metro' ? BALANCE.sim.metroMaxVehicles : BALANCE.sim.busMaxVehicles;
    const minVeh = Math.max(1, Math.min(2, Math.floor(line.stationIds.length / 2)));

    // 自动按客流计算推荐配车数，再叠加玩家可选微调（严格夹紧于物理上限内）
    const autoVeh = Math.max(minVeh, Math.min(maxVeh, Math.ceil(ridership / (vehCap * 0.78))));
    const trainCount = Math.max(1, Math.min(maxVeh, autoVeh + line.manualVehicleDelta));
    const capacity = trainCount * vehCap;
    const ridershipLoad = Number(Math.min(1.5, ridership / Math.max(1, capacity)).toFixed(2));
    const baseHeadway = line.mode === 'metro' ? 9.5 : 13.5;
    const waitTimeMin = Number(Math.max(1.2, baseHeadway / Math.sqrt(trainCount)).toFixed(1));
    const status: TransitLineSimResult['status'] =
      ridershipLoad >= 0.92 ? 'crowded' : ridershipLoad >= 0.62 ? 'busy' : 'smooth';

    transitResults.set(line.id, {
      lineId: line.id,
      ridership,
      capacity,
      ridershipLoad,
      trainCount,
      waitTimeMin,
      status,
    });
  }

  return {
    avgTravelTime: reachableVol > 0 ? weightedTime / reachableVol : 14,
    reachableRatio: totalVol > 0 ? reachableVol / totalVol : 1,
    transitShare: reachableVol > 0 ? Number((transitVol / reachableVol).toFixed(3)) : 0,
    transitResults,
    edgeODMap,
  };
}
