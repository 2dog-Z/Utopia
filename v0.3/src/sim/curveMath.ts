import { gridToWorld, worldToGrid } from './TerrainGenerator';
import type { RoadNodeItem, TerrainSnapshot } from '../types/world';

export type Pt2 = [number, number];

/** 二次贝塞尔求值：无 controlPoint 时退化为直线 */
export function evalQuadBezier(p0: Pt2, p1: Pt2 | undefined, p2: Pt2, t: number): Pt2 {
  if (!p1) {
    return [p0[0] + (p2[0] - p0[0]) * t, p0[1] + (p2[1] - p0[1]) * t];
  }
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
  ];
}

/** 采样二次贝塞尔（或直线）为 N+1 个二维点 */
export function sampleQuadBezier(p0: Pt2, p1: Pt2 | undefined, p2: Pt2, segments = 16): Pt2[] {
  const n = p1 ? Math.max(4, segments) : Math.max(2, Math.min(8, segments));
  const pts: Pt2[] = [];
  for (let i = 0; i <= n; i++) {
    pts.push(evalQuadBezier(p0, p1, p2, i / n));
  }
  return pts;
}

/** 近似计算曲线弧长 */
export function quadBezierLength(p0: Pt2, p1: Pt2 | undefined, p2: Pt2, segments = 16): number {
  if (!p1) return Math.hypot(p2[0] - p0[0], p2[1] - p0[1]);
  const pts = sampleQuadBezier(p0, p1, p2, segments);
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return len;
}

/** de Casteljau 算法：在参数 t ∈ (0,1) 处将二次贝塞尔无损精确分裂为两条二次贝塞尔 */
export function splitQuadBezier(
  p0: Pt2,
  p1: Pt2 | undefined,
  p2: Pt2,
  t: number,
): {
  mid: Pt2;
  leftControl?: Pt2;
  rightControl?: Pt2;
} {
  if (!p1) {
    return { mid: evalQuadBezier(p0, undefined, p2, t) };
  }
  const q0: Pt2 = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
  const q1: Pt2 = [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
  const mid: Pt2 = [q0[0] + (q1[0] - q0[0]) * t, q0[1] + (q1[1] - q0[1]) * t];
  return { mid, leftControl: q0, rightControl: q1 };
}

/** 点到二次贝塞尔（或直线）的最短投影（返回参数 t、投影点与距离） */
export function projectPointToCurve(
  px: number,
  pz: number,
  p0: Pt2,
  p1: Pt2 | undefined,
  p2: Pt2,
  segments = 20,
): { t: number; point: Pt2; dist: number } {
  if (!p1) {
    const dx = p2[0] - p0[0];
    const dz = p2[1] - p0[1];
    const lenSq = dx * dx + dz * dz;
    const t = lenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, ((px - p0[0]) * dx + (pz - p0[1]) * dz) / lenSq));
    const qx = p0[0] + t * dx;
    const qz = p0[1] + t * dz;
    return { t, point: [qx, qz], dist: Math.hypot(px - qx, pz - qz) };
  }

  const pts = sampleQuadBezier(p0, p1, p2, segments);
  let bestDist = Infinity;
  let bestT = 0;
  let bestPt: Pt2 = p0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const lenSq = dx * dx + dz * dz;
    const localT = lenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / lenSq));
    const qx = a[0] + localT * dx;
    const qz = a[1] + localT * dz;
    const d = Math.hypot(px - qx, pz - qz);
    if (d < bestDist) {
      bestDist = d;
      bestT = (i + localT) / (pts.length - 1);
      bestPt = [qx, qz];
    }
  }

  return { t: bestT, point: bestPt, dist: bestDist };
}

function intersectSeg2D(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  x3: number,
  z3: number,
  x4: number,
  z4: number,
): { t: number; u: number; x: number; z: number } | null {
  const denom = (x1 - x2) * (z3 - z4) - (z1 - z2) * (x3 - x4);
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((x1 - x3) * (z3 - z4) - (z1 - z3) * (x3 - x4)) / denom;
  const u = -((x1 - x2) * (z1 - z3) - (z1 - z2) * (x1 - x3)) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { t, u, x: x1 + t * (x2 - x1), z: z1 + t * (z2 - z1) };
  }
  return null;
}

/** 计算两条二次贝塞尔（或直线）的第一个有效中段交点（避开两端 5% 端点容差） */
export function intersectCurves(
  a0: Pt2,
  a1: Pt2 | undefined,
  a2: Pt2,
  b0: Pt2,
  b1: Pt2 | undefined,
  b2: Pt2,
): { tA: number; tB: number; x: number; z: number } | null {
  const ptsA = sampleQuadBezier(a0, a1, a2, a1 ? 16 : 2);
  const ptsB = sampleQuadBezier(b0, b1, b2, b1 ? 16 : 2);
  const nA = ptsA.length - 1;
  const nB = ptsB.length - 1;

  for (let i = 0; i < nA; i++) {
    for (let j = 0; j < nB; j++) {
      const hit = intersectSeg2D(
        ptsA[i][0],
        ptsA[i][1],
        ptsA[i + 1][0],
        ptsA[i + 1][1],
        ptsB[j][0],
        ptsB[j][1],
        ptsB[j + 1][0],
        ptsB[j + 1][1],
      );
      if (!hit) continue;
      const tA = (i + hit.t) / nA;
      const tB = (j + hit.u) / nB;
      if (tA > 0.05 && tA < 0.95 && tB > 0.05 && tB < 0.95) {
        return { tA, tB, x: hit.x, z: hit.z };
      }
    }
  }
  return null;
}

/**
 * Harry Beck 八向圆角折线生成器（0° / 45° / 90°）：
 * 仅用于地铁地下拓扑视觉渲染；底层寻路仍严格使用站点真实地理距离。
 */
export function buildOctilinearPath(stations: Pt2[], isLoop = false, offsetIndex = 0): Pt2[] {
  if (stations.length < 2) return [...stations];
  const pairs: Array<[Pt2, Pt2]> = [];
  for (let i = 0; i < stations.length - 1; i++) {
    pairs.push([stations[i], stations[i + 1]]);
  }
  if (isLoop && stations.length >= 3) {
    pairs.push([stations[stations.length - 1], stations[0]]);
  }

  // 多线共走廊时的轻微并行偏移，避免线路重叠成一根
  const off = offsetIndex === 0 ? 0 : (offsetIndex % 2 === 1 ? 1 : -1) * Math.ceil(offsetIndex / 2) * 0.24;

  const out: Pt2[] = [];
  for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
    const [a, b] = pairs[pIdx];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const adx = Math.abs(dx);
    const adz = Math.abs(dz);
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * off;
    const nz = (dx / len) * off;

    const pStart: Pt2 = [a[0] + nx, a[1] + nz];
    const pEnd: Pt2 = [b[0] + nx, b[1] + nz];

    if (pIdx === 0) out.push(pStart);

    // 若两站连线接近水平/垂直/45°，直接相连；否则插入一个 45° 过渡拐点形成典型 Harry Beck 风格
    const diag = Math.min(adx, adz);
    if (diag > 0.6 && Math.abs(adx - adz) > 0.6) {
      const sx = Math.sign(dx);
      const sz = Math.sign(dz);
      const corner: Pt2 =
        adx > adz
          ? [a[0] + sx * (adx - diag) + nx, a[1] + nz]
          : [a[0] + nx, a[1] + sz * (adz - diag) + nz];
      out.push(corner);
    }
    out.push(pEnd);
  }
  return out;
}

/**
 * 受河流/地形阻断的局部步行等时圈（Bounded Grid Dijkstra，25×25 格 < 0.15ms）：
 * - 普通陆地可步行，铺有道路（含跨河桥）步速更快且可过河；
 * - 未架桥的水体彻底阻断步行，杜绝“隔河无桥却可步行到达”。
 */
export function computeWalkIsochrone(
  centerX: number,
  centerZ: number,
  maxWalkCost: number,
  terrain: TerrainSnapshot,
  roads: Array<{ fromNodeId: string; toNodeId: string; controlPoint?: Pt2; isBridge: boolean }>,
  roadNodes: RoadNodeItem[],
): Array<{ wx: number; wz: number; y: number; costRatio: number }> {
  const mapSize = terrain.mapSize;
  const [cgx, cgz] = worldToGrid(centerX, centerZ, mapSize);
  if (cgx < 0 || cgx >= mapSize || cgz < 0 || cgz >= mapSize) return [];

  const radius = Math.min(14, Math.ceil(maxWalkCost) + 2);
  const minX = Math.max(0, cgx - radius);
  const maxX = Math.min(mapSize - 1, cgx + radius);
  const minZ = Math.max(0, cgz - radius);
  const maxZ = Math.min(mapSize - 1, cgz + radius);
  const spanX = maxX - minX + 1;
  const spanZ = maxZ - minZ + 1;

  // 标记局部路网与跨河桥格（桥梁允许跨水步行）
  const hasRoad = new Uint8Array(spanX * spanZ);
  const nodeMap = new Map(roadNodes.map((n) => [n.id, n]));
  for (const r of roads) {
    const a = nodeMap.get(r.fromNodeId);
    const b = nodeMap.get(r.toNodeId);
    if (!a || !b) continue;
    const approxLen = quadBezierLength([a.x, a.z], r.controlPoint, [b.x, b.z], 8);
    const steps = Math.max(12, Math.ceil(approxLen * 2.2));
    for (let i = 0; i <= steps; i++) {
      const [wx, wz] = evalQuadBezier([a.x, a.z], r.controlPoint, [b.x, b.z], i / steps);
      const [gx, gz] = worldToGrid(wx, wz, mapSize);
      if (gx >= minX && gx <= maxX && gz >= minZ && gz <= maxZ) {
        const prev = hasRoad[(gz - minZ) * spanX + (gx - minX)];
        const val = r.isBridge ? 2 : 1;
        if (val > prev) hasRoad[(gz - minZ) * spanX + (gx - minX)] = val;
      }
    }
  }

  const dist = new Float64Array(spanX * spanZ).fill(Infinity);
  const startLocal = (cgz - minZ) * spanX + (cgx - minX);
  dist[startLocal] = 0;

  const queue: Array<{ idx: number; d: number }> = [{ idx: startLocal, d: 0 }];
  const dirs: Array<[number, number, number]> = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, 1.414],
    [1, -1, 1.414],
    [-1, 1, 1.414],
    [-1, -1, 1.414],
  ];

  while (queue.length > 0) {
    let bestI = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].d < queue[bestI].d) bestI = i;
    }
    const cur = queue.splice(bestI, 1)[0];
    if (cur.d > dist[cur.idx] || cur.d > maxWalkCost) continue;

    const lx = cur.idx % spanX;
    const lz = Math.floor(cur.idx / spanX);
    const curGx = minX + lx;
    const curGz = minZ + lz;
    const curElev = terrain.elevation[curGz * mapSize + curGx];

    for (const [dx, dz, stepLen] of dirs) {
      const nlx = lx + dx;
      const nlz = lz + dz;
      if (nlx < 0 || nlx >= spanX || nlz < 0 || nlz >= spanZ) continue;
      const nLocal = nlz * spanX + nlx;
      const ngx = minX + nlx;
      const ngz = minZ + nlz;
      const gIdx = ngz * mapSize + ngx;

      const roadFlag = hasRoad[nLocal];
      // 未架桥的水体彻底阻断步行
      if (terrain.water[gIdx] > 0 && roadFlag < 2) continue;

      const elevDiff = Math.abs(terrain.elevation[gIdx] - curElev);
      const speedMul = roadFlag > 0 ? 0.78 : 1.0 + elevDiff * 0.9;
      const nextCost = cur.d + stepLen * speedMul;
      if (nextCost <= maxWalkCost && nextCost < dist[nLocal]) {
        dist[nLocal] = nextCost;
        queue.push({ idx: nLocal, d: nextCost });
      }
    }
  }

  const cells: Array<{ wx: number; wz: number; y: number; costRatio: number }> = [];
  for (let lz = 0; lz < spanZ; lz++) {
    for (let lx = 0; lx < spanX; lx++) {
      const d = dist[lz * spanX + lx];
      if (!Number.isFinite(d) || d > maxWalkCost) continue;
      const gx = minX + lx;
      const gz = minZ + lz;
      const [wx, wz] = gridToWorld(gx, gz, mapSize);
      const gIdx = gz * mapSize + gx;
      const y = terrain.water[gIdx] > 0 ? 0.65 : Math.max(0.04, terrain.elevation[gIdx] + 0.045);
      cells.push({ wx, wz, y, costRatio: d / Math.max(0.1, maxWalkCost) });
    }
  }
  return cells;
}
