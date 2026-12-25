import { BALANCE } from '../config/balance';
import type { RoadNodeItem, RoadTier } from '../types/world';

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
}

export interface ODRequest {
  fromNodeId: string;
  toNodeId: string;
  volume: number;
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

export function edgeCapacityForTier(tier: RoadTier): number {
  return TIER_CAPACITY[tier];
}

export function edgeBaseTime(length: number, tier: RoadTier): number {
  return Math.max(0.2, length / TIER_SPEED[tier]);
}

interface DijkstraResult {
  dist: Map<string, number>;
  prevEdge: Map<string, GraphEdge>;
}

/**
 * 自研单源 Dijkstra（零外部依赖，100% 确定性）
 * 1 次调用即可算出起点到全城所有节点的最短广义通勤时间（顺带高效服务 JobPower 计算）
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

  // 针对 40~150 节点规模，有序扫描数组简洁且零复杂堆开销
  const queue: Array<{ id: string; d: number }> = [{ id: startId, d: 0 }];

  while (queue.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].d < queue[bestIdx].d) bestIdx = i;
    }
    const current = queue.splice(bestIdx, 1)[0];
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
        queue.push({ id: nextId, d: cand });
      }
    }
  }

  return { dist, prevEdge };
}

function reconstructPath(targetId: string, startId: string, prevEdge: Map<string, GraphEdge>): GraphEdge[] {
  const path: GraphEdge[] = [];
  let cur = targetId;
  let guard = 0;
  while (cur !== startId && guard < 200) {
    const e = prevEdge.get(cur);
    if (!e) return [];
    path.push(e);
    cur = e.from === cur ? e.to : e.from;
    guard++;
  }
  return path.reverse();
}

/**
 * K=2 差异路径惩罚 + Logit 概率分流 + EMA 流量平滑 + BPR 延误更新
 * 严格区分道路容量压力 (V/C) 与 BPR 实际通行延误
 */
export function assignTrafficFlows(
  nodes: RoadNodeItem[],
  edges: GraphEdge[],
  odRequests: ODRequest[],
): { avgTravelTime: number; reachableRatio: number } {
  const adjacency = new Map<string, GraphEdge[]>();
  for (const n of nodes) adjacency.set(n.id, []);
  for (const e of edges) {
    adjacency.get(e.from)?.push(e);
    adjacency.get(e.to)?.push(e);
  }

  const targetFlow = new Map<string, number>();
  for (const e of edges) targetFlow.set(e.id, 0);

  // 按起点聚合 OD，每个起点只需跑 1 次主 Dijkstra
  const byOrigin = new Map<string, ODRequest[]>();
  for (const req of odRequests) {
    if (req.volume <= 0 || req.fromNodeId === req.toNodeId) continue;
    const list = byOrigin.get(req.fromNodeId) ?? [];
    list.push(req);
    byOrigin.set(req.fromNodeId, list);
  }

  let totalVol = 0;
  let reachableVol = 0;
  let weightedTime = 0;

  for (const [originId, reqs] of byOrigin.entries()) {
    const primary = runSingleSourceDijkstra(originId, adjacency);

    for (const req of reqs) {
      totalVol += req.volume;
      const d1 = primary.dist.get(req.toNodeId);
      if (d1 === undefined) continue;

      const path1 = reconstructPath(req.toNodeId, originId, primary.prevEdge);
      if (path1.length === 0) continue;

      reachableVol += req.volume;

      // 差异路径惩罚：将主路径边权临时 ×1.35，求第 2 条备选差异路径
      const penaltySet = new Set(path1.map((e) => e.id));
      const secondary = runSingleSourceDijkstra(originId, adjacency, penaltySet, 1.35);
      const d2 = secondary.dist.get(req.toNodeId);
      const path2 = d2 !== undefined ? reconstructPath(req.toNodeId, originId, secondary.prevEdge) : [];

      // 检查第 2 条路径是否有最低差异性（非完全同一路径）
      const isDistinct = path2.length > 0 && path2.some((e) => !penaltySet.has(e.id));

      if (isDistinct && d2 !== undefined) {
        // Logit 概率分流（theta = 0.25）
        const theta = 0.25;
        const w1 = Math.exp(-theta * d1);
        const w2 = Math.exp(-theta * d2);
        const p1 = w1 / (w1 + w2);
        const p2 = 1 - p1;

        for (const e of path1) targetFlow.set(e.id, (targetFlow.get(e.id) ?? 0) + req.volume * p1);
        for (const e of path2) targetFlow.set(e.id, (targetFlow.get(e.id) ?? 0) + req.volume * p2);
        weightedTime += req.volume * (d1 * p1 + d2 * p2);
      } else {
        for (const e of path1) targetFlow.set(e.id, (targetFlow.get(e.id) ?? 0) + req.volume);
        weightedTime += req.volume * d1;
      }
    }
  }

  // EMA 流量平滑 + 解耦计算 V/C 与 BPR 延误
  const ema = BALANCE.sim.emaFlowAlpha;
  for (const e of edges) {
    const desired = targetFlow.get(e.id) ?? 0;
    e.flow = Math.max(0, e.flow * (1 - ema) + desired * ema);
    e.vcRatio = Number(Math.min(1.8, e.flow / Math.max(1, e.capacity)).toFixed(2));
    e.delayFactor = Number(
      (1 + BALANCE.sim.bprAlpha * Math.pow(e.vcRatio, BALANCE.sim.bprBeta)).toFixed(2),
    );
  }

  return {
    avgTravelTime: reachableVol > 0 ? weightedTime / reachableVol : 14,
    reachableRatio: totalVol > 0 ? reachableVol / totalVol : 1,
  };
}
