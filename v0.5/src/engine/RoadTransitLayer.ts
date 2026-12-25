import * as THREE from 'three';
import { BALANCE, PALETTE } from '../config/balance';
import { worldToGrid } from '../sim/TerrainGenerator';
import type {
  OverlayMode,
  QualityPreset,
  RoadNodeItem,
  RoadSegmentRenderItem,
  TerrainSnapshot,
  TransitLineRenderItem,
} from '../types/world';

interface RoadVisual {
  sig: string;
  item: RoadSegmentRenderItem;
  root: THREE.Group;
  curve: THREE.CatmullRomCurve3;
  roadLen: number;
  surfaceGeo: THREE.BufferGeometry;
  surfaceMat: THREE.MeshStandardMaterial;
  strokeMat: THREE.MeshStandardMaterial;
  laneOffset: number;
  tunnelRangeT?: [number, number];
  particles: Array<{ mesh: THREE.Mesh; t: number; worldSpeed: number; dir: 1 | -1 }>;
}

interface TrainVisual {
  curve: THREE.CurvePath<THREE.Vector3>;
  curveLen: number;
  mesh: THREE.Mesh;
  t: number;
  dir: 1 | -1;
  worldSpeed: number;
  laneOffset: number;
  isLoop: boolean;
  yLift: number;
}

/**
 * 3 级矢量道路 + 跨河拱桥 + 地下独立层 Harry Beck 地铁折线 + 流动微光车流粒子
 */
export class RoadTransitLayer {
  public readonly group = new THREE.Group();
  private surfaceRoadGroup = new THREE.Group();
  private metroEntranceGroup = new THREE.Group();
  private busSurfaceGroup = new THREE.Group();
  private busRouteLinesGroup = new THREE.Group();
  private undergroundMetroGroup = new THREE.Group();

  private roads = new Map<string, RoadVisual>();
  private trains: TrainVisual[] = [];
  private lastTransitSig = '';
  private showBusRoutes = false;
  private nightFactor = 0;
  private isUnderground = false;
  private isBusFocus = false;
  /** 路口平均 V/C 缓存，用于交通压力视角下相邻路段之间的顶点色平滑渐变过渡 */
  private endpointAvgVc = new Map<string, number>();
  private overlay: OverlayMode = 'none';
  private quality: QualityPreset = 'high';
  private terrain: TerrainSnapshot | null = null;

  private carMat = new THREE.MeshBasicMaterial({ color: '#F4B45A', transparent: true, opacity: 1.0 });
  private carReturnMat = new THREE.MeshBasicMaterial({ color: '#E89B4C', transparent: true, opacity: 1.0 });
  private carGeo = new THREE.BoxGeometry(0.18, 0.1, 0.34);
  private centerLineMat = new THREE.MeshBasicMaterial({
    color: '#D4CFC4',
    transparent: true,
    opacity: 0.65,
  });
  private busLaneMat = new THREE.MeshBasicMaterial({
    color: '#0EA5E9',
    transparent: true,
    opacity: 0.72,
  });
  /** 共享路口/立交/隧道/桥墩材质：确保切昼夜与地下透视时 100% 同步刷新、零贴图错乱与零 Z-fighting */
  private interchangeDeckMat = new THREE.MeshStandardMaterial({
    color: '#FAF7F0',
    roughness: 0.78,
    transparent: true,
    opacity: 1.0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private interchangeStrokeMat = new THREE.MeshStandardMaterial({
    color: '#D4CFC4',
    roughness: 0.88,
    transparent: true,
    opacity: 1.0,
  });
  private interchangePierMat = new THREE.MeshStandardMaterial({
    color: '#DFDAD0',
    roughness: 0.9,
    transparent: true,
    opacity: 1.0,
  });
  private roundaboutIslandMat = new THREE.MeshStandardMaterial({
    color: '#C3D6BE',
    roughness: 0.9,
    transparent: true,
    opacity: 1.0,
  });
  private tunnelConcreteMat = new THREE.MeshStandardMaterial({
    color: '#EBE6DC',
    roughness: 0.88,
    transparent: true,
    opacity: 1.0,
  });
  private tunnelWingMat = new THREE.MeshStandardMaterial({
    color: '#DFD9CC',
    roughness: 0.92,
    transparent: true,
    opacity: 1.0,
  });
  private junctionGroup = new THREE.Group();
  private streetLampGroup = new THREE.Group();
  private lastRoadLampSig = '';
  private streetLampHeadMat: THREE.MeshBasicMaterial;
  private streetLampHaloMat: THREE.MeshBasicMaterial;
  private junctionMeshes: Array<{ mesh: THREE.Mesh; vcRatio: number; tier: RoadSegmentRenderItem['tier'] }> = [];
  private roundabouts: Array<{
    x: number;
    y: number;
    z: number;
    radius: number;
    cars: Array<{ mesh: THREE.Mesh; angle: number; speed: number }>;
  }> = [];

  constructor() {
    this.streetLampHeadMat = new THREE.MeshBasicMaterial({
      color: '#FFE29E',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.streetLampHaloMat = new THREE.MeshBasicMaterial({
      map: this.createStreetLampHaloTexture(),
      color: '#FFD07A',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.streetLampGroup.visible = false;

    this.group.add(this.surfaceRoadGroup);
    this.group.add(this.junctionGroup);
    this.group.add(this.streetLampGroup);
    this.group.add(this.busRouteLinesGroup);
    this.group.add(this.metroEntranceGroup);
    this.group.add(this.busSurfaceGroup);
    this.group.add(this.undergroundMetroGroup);
    // 默认处于地上视图：隐藏地下地铁管线与地面公交线路带（只保留公交车与站点、地铁地表出入口）
    this.undergroundMetroGroup.visible = false;
    this.busRouteLinesGroup.visible = false;
  }

  private createStreetLampHaloTexture(): THREE.CanvasTexture {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 224, 154, 0.92)');
    grad.addColorStop(0.36, 'rgba(255, 202, 114, 0.42)');
    grad.addColorStop(0.75, 'rgba(255, 184, 88, 0.1)');
    grad.addColorStop(1, 'rgba(255, 184, 88, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private rebuildStreetLamps(): void {
    this.streetLampGroup.clear();
    const positions: Array<{ x: number; y: number; z: number; haloScale: number }> = [];
    const up = new THREE.Vector3(0, 1, 0);
    const sideVec = new THREE.Vector3();

    for (const v of this.roads.values()) {
      const len = v.roadLen;
      if (len < 3.2) continue;
      const tier = v.item.tier;
      const step = tier === 'expressway' ? 4.2 : tier === 'arterial' ? 4.4 : 6.2;
      const lateralOffset = tier === 'expressway' ? 0.98 : tier === 'arterial' ? 0.78 : 0.56;
      const haloScale = tier === 'expressway' ? 2.6 : tier === 'arterial' ? 2.25 : 1.75;
      const count = Math.floor(len / step);

      for (let i = 1; i <= count; i++) {
        const u = (i * step) / len;
        if (u < 0.08 || u > 0.92) continue;
        if (v.tunnelRangeT && u > v.tunnelRangeT[0] - 0.04 && u < v.tunnelRangeT[1] + 0.04) continue;
        const pt = v.curve.getPointAt(u);
        const tan = v.curve.getTangentAt(u).normalize();
        sideVec.crossVectors(tan, up).normalize();
        const dirSign = i % 2 === 0 ? 1 : -1;
        positions.push({
          x: pt.x + sideVec.x * lateralOffset * dirSign,
          y: pt.y,
          z: pt.z + sideVec.z * lateralOffset * dirSign,
          haloScale,
        });
      }
    }

    if (positions.length === 0) return;

    const headGeo = new THREE.SphereGeometry(0.1, 8, 6);
    const haloGeo = new THREE.PlaneGeometry(1, 1);
    haloGeo.rotateX(-Math.PI / 2);

    const headInst = new THREE.InstancedMesh(headGeo, this.streetLampHeadMat, positions.length);
    const haloInst = new THREE.InstancedMesh(haloGeo, this.streetLampHaloMat, positions.length);
    headInst.frustumCulled = false;
    haloInst.frustumCulled = false;
    haloInst.renderOrder = 25;
    headInst.renderOrder = 26;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      dummy.position.set(p.x, p.y + 0.44, p.z);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      headInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(p.x, p.y + 0.095, p.z);
      dummy.scale.set(p.haloScale, 1, p.haloScale);
      dummy.updateMatrix();
      haloInst.setMatrixAt(i, dummy.matrix);
    }
    headInst.instanceMatrix.needsUpdate = true;
    haloInst.instanceMatrix.needsUpdate = true;
    this.streetLampGroup.add(headInst, haloInst);
  }

  private updateStreetLampVisibility(): void {
    const dim = this.isUnderground || this.isBusFocus ? 0 : 1;
    const glowF = Math.max(0, (this.nightFactor - 0.1) / 0.9);
    const op = glowF * dim;
    this.streetLampGroup.visible = op > 0.02;
    this.streetLampHeadMat.opacity = op * 0.92;
    this.streetLampHaloMat.opacity = op * 0.4;
  }

  public setShowBusRoutes(show: boolean): void {
    this.showBusRoutes = show;
    this.busRouteLinesGroup.visible =
      this.isBusFocus || (!this.isUnderground && (show || this.overlay === 'traffic'));
  }

  private sampleSurfaceY(wx: number, wz: number): number {
    if (!this.terrain) return 0.08;
    const [gx, gz] = worldToGrid(wx, wz, this.terrain.mapSize);
    if (gx < 0 || gx >= this.terrain.mapSize || gz < 0 || gz >= this.terrain.mapSize) return 0.08;
    const idx = gz * this.terrain.mapSize + gx;
    if (this.terrain.water[idx] > 0) return 0.64;
    return Math.max(0.06, this.terrain.elevation[idx] + 0.06);
  }

  private sampleTerrainElev(wx: number, wz: number): number {
    if (!this.terrain) return 0;
    const [gx, gz] = worldToGrid(wx, wz, this.terrain.mapSize);
    if (gx < 0 || gx >= this.terrain.mapSize || gz < 0 || gz >= this.terrain.mapSize) return 0;
    return this.terrain.elevation[gz * this.terrain.mapSize + gx];
  }

  public sync(
    roads: RoadSegmentRenderItem[],
    transitLines: TransitLineRenderItem[],
    roadNodes: RoadNodeItem[] = [],
    terrain?: TerrainSnapshot,
  ): void {
    if (terrain) this.terrain = terrain;

    // 预计算每个端点处的相邻路段平均 V/C，供交通压力视角顶点色平滑渐变
    const epSum = new Map<string, { sum: number; count: number }>();
    const epKey = (pt: [number, number, number]) => `${pt[0].toFixed(1)},${pt[2].toFixed(1)}`;
    for (const r of roads) {
      if (r.points.length < 2) continue;
      for (const pt of [r.points[0], r.points[r.points.length - 1]]) {
        const k = epKey(pt);
        const cur = epSum.get(k);
        if (cur) {
          cur.sum += r.vcRatio;
          cur.count += 1;
        } else {
          epSum.set(k, { sum: r.vcRatio, count: 1 });
        }
      }
    }
    this.endpointAvgVc.clear();
    for (const [k, v] of epSum.entries()) {
      this.endpointAvgVc.set(k, v.sum / Math.max(1, v.count));
    }

    const seen = new Set<string>();
    for (const r of roads) {
      seen.add(r.id);
      const sig = `${r.tier}:${r.hasBusLane ? 1 : 0}:${r.isBridge ? 1 : 0}:${r.isTunnel ? 1 : 0}:${r.points.length}`;
      const existing = this.roads.get(r.id);
      if (existing && existing.sig === sig) {
        existing.item = r;
        this.updateRoadColor(existing);
      } else {
        if (existing) {
          this.surfaceRoadGroup.remove(existing.root);
          this.roads.delete(r.id);
        }
        this.buildRoad(r, sig);
      }
    }

    // 清理被拆除、分裂或换图后失效的旧路段
    for (const [id, visual] of this.roads.entries()) {
      if (!seen.has(id)) {
        this.surfaceRoadGroup.remove(visual.root);
        this.roads.delete(id);
      }
    }

    // 重建无缝平滑路口（支持普通路口 / 环岛 / 简易立交并可点击变形）
    this.rebuildJunctions(roads, roadNodes);

    const lampSig = roads.map((r) => `${r.id}:${r.tier}:${r.points.length}:${r.isTunnel ? 1 : 0}`).join('|');
    if (lampSig !== this.lastRoadLampSig) {
      this.lastRoadLampSig = lampSig;
      this.rebuildStreetLamps();
      this.updateStreetLampVisibility();
    }

    const transitSig = transitLines
      .map(
        (l) =>
          `${l.id}:${l.mode}:${l.isLoop ? 1 : 0}:${l.trainCount}:${l.pathPoints.length}:${l.stations.map((s) => `${s.id}@${s.isTransfer ? 1 : 0}`).join(',')}`,
      )
      .join('|');
    if (transitSig !== this.lastTransitSig) {
      this.lastTransitSig = transitSig;
      this.undergroundMetroGroup.clear();
      this.metroEntranceGroup.clear();
      this.busSurfaceGroup.clear();
      this.busRouteLinesGroup.clear();
      this.trains = [];
      for (const line of transitLines) {
        if (line.stations.length > 0) {
          this.buildTransitLine(line);
        }
      }
    }
  }

  private tierElevationOffset(tier: RoadSegmentRenderItem['tier']): number {
    // 严格道路层级高度：快速路 > 主干道 > 社区支路，杜绝支路压主干道
    return tier === 'expressway' ? 0.028 : tier === 'arterial' ? 0.014 : 0.0;
  }

  /** 交通压力连续柔和莫兰迪渐变色（绿畅通 → 暖琥珀繁忙 → 珊瑚红拥堵） */
  private vcToTrafficColor(vcRatio: number): THREE.Color {
    const cGreen = new THREE.Color('#7EC8A4');
    const cMid = new THREE.Color('#CADB93');
    const cWarn = new THREE.Color(PALETTE.trafficWarn);
    const cRed = new THREE.Color(PALETTE.trafficCongested);
    const v = Math.max(0, vcRatio);
    if (v <= 0.5) {
      return cGreen.lerp(cMid, v / 0.5);
    }
    if (v <= BALANCE.sim.vcWarningThreshold) {
      return cMid.lerp(cWarn, (v - 0.5) / Math.max(0.05, BALANCE.sim.vcWarningThreshold - 0.5));
    }
    const t = Math.min(1, (v - BALANCE.sim.vcWarningThreshold) / Math.max(0.1, 1.25 - BALANCE.sim.vcWarningThreshold));
    return cWarn.lerp(cRed, t);
  }

  private getRoadSurfaceHex(vcRatio: number, tier: RoadSegmentRenderItem['tier']): string {
    const f = this.nightFactor;
    // 地下地铁视图或公交线路透视视图下，关闭道路染色，统一素灰底色
    if (this.isUnderground || this.isBusFocus) {
      return `#${new THREE.Color('#DCD8CF').lerp(new THREE.Color('#3B4B63'), f).getHexString()}`;
    }
    // 仅在「交通压力」专题视角下对道路进行绿/黄/红渐变染色，平时白模视角保持纯净道路底色
    if (this.overlay === 'traffic') {
      return `#${this.vcToTrafficColor(vcRatio).getHexString()}`;
    }
    const dayHex = tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial;
    const nightHex = tier === 'local' ? '#36465E' : '#465A78';
    return `#${new THREE.Color(dayHex).lerp(new THREE.Color(nightHex), f).getHexString()}`;
  }

  private rebuildJunctions(roads: RoadSegmentRenderItem[], roadNodes: RoadNodeItem[]): void {
    this.junctionGroup.clear();
    this.junctionMeshes = [];
    this.roundabouts = [];
    const nodeTypeMap = new Map(roadNodes.map((n) => [n.id, n.junctionType ?? 'standard']));
    const nodeInfo = new Map<
      string,
      {
        id: string;
        x: number;
        y: number;
        z: number;
        maxRadius: number;
        maxTier: RoadSegmentRenderItem['tier'];
        maxVc: number;
        count: number;
        branchAngles: number[];
      }
    >();

    const tierRank = (t: RoadSegmentRenderItem['tier']) => (t === 'expressway' ? 3 : t === 'arterial' ? 2 : 1);

    for (const r of roads) {
      if (r.points.length < 2) continue;
      const rad = (r.tier === 'expressway' ? 1.15 : r.tier === 'arterial' ? 0.92 : 0.56) * 0.52;
      const yOff = this.tierElevationOffset(r.tier);
      const p0 = r.points[0];
      const p1 = r.points[1];
      const pLast = r.points[r.points.length - 1];
      const pPrev = r.points[r.points.length - 2];
      const ends: Array<[string, [number, number, number], number]> = [
        [r.fromNodeId, p0, Math.atan2(p1[2] - p0[2], p1[0] - p0[0])],
        [r.toNodeId, pLast, Math.atan2(pPrev[2] - pLast[2], pPrev[0] - pLast[0])],
      ];
      for (const [nid, pt, outAngle] of ends) {
        const cur = nodeInfo.get(nid);
        if (cur) {
          cur.count++;
          cur.maxRadius = Math.max(cur.maxRadius, rad);
          cur.y = Math.max(cur.y, pt[1] + yOff);
          cur.maxVc = Math.max(cur.maxVc, r.vcRatio);
          cur.branchAngles.push(outAngle);
          if (tierRank(r.tier) > tierRank(cur.maxTier)) cur.maxTier = r.tier;
        } else {
          nodeInfo.set(nid, {
            id: nid,
            x: pt[0],
            y: pt[1] + yOff,
            z: pt[2],
            maxRadius: rad,
            maxTier: r.tier,
            maxVc: r.vcRatio,
            count: 1,
            branchAngles: [outAngle],
          });
        }
      }
    }

    // 外部世界通道边缘锚点标记（清晰标示哪条道路连接外部世界）
    for (const n of roadNodes) {
      if (!n.isExternal) continue;
      const hasEdge = roads.some((r) => r.fromNodeId === n.id || r.toNodeId === n.id);
      if (!hasEdge) continue;
      const ring = new THREE.Mesh(
        new THREE.CylinderGeometry(0.68, 0.68, 0.12, 20),
        new THREE.MeshBasicMaterial({
          color: '#0EA5E9',
          transparent: true,
          opacity: this.isUnderground ? 0.25 : 0.85,
        }),
      );
      ring.position.set(n.x, 0.14, n.z);
      this.junctionGroup.add(ring);
      const core = new THREE.Mesh(
        new THREE.CylinderGeometry(0.36, 0.36, 0.14, 16),
        new THREE.MeshBasicMaterial({ color: '#FFFFFF' }),
      );
      core.position.set(n.x, 0.15, n.z);
      this.junctionGroup.add(core);
    }

    for (const info of nodeInfo.values()) {
      if (info.count < 2) continue;
      const jType = nodeTypeMap.get(info.id) ?? 'standard';
      const mat = new THREE.MeshStandardMaterial({
        color: this.getRoadSurfaceHex(info.maxVc, info.maxTier),
        roughness: 0.85,
        transparent: true,
        opacity: this.isUnderground ? 0.26 : 1.0,
        depthWrite: !this.isUnderground,
      });

      const radius = jType === 'roundabout' ? Math.max(1.15, info.maxRadius * 1.95) : info.maxRadius;
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.014, 24), mat);
      disc.position.set(info.x, info.y + 0.002, info.z);
      disc.receiveShadow = true;
      disc.userData = { pickKind: 'junction', pickId: info.id };
      this.junctionGroup.add(disc);
      this.junctionMeshes.push({ mesh: disc, vcRatio: info.maxVc, tier: info.maxTier });

      if (jType === 'roundabout') {
        // 外圈极简路缘描边
        const curb = new THREE.Mesh(
          new THREE.CylinderGeometry(radius + 0.08, radius + 0.08, 0.008, 28),
          this.interchangeStrokeMat,
        );
        curb.position.set(info.x, info.y - 0.002, info.z);
        this.junctionGroup.add(curb);

        const island = new THREE.Mesh(
          new THREE.CylinderGeometry(radius * 0.44, radius * 0.48, 0.1, 24),
          this.roundaboutIslandMat,
        );
        island.position.set(info.x, info.y + 0.055, info.z);
        island.userData = { pickKind: 'junction', pickId: info.id };
        this.junctionGroup.add(island);

        // 专属环岛逆时针绕行车流（替代直穿绿岛的普通路段粒子）
        const cars: Array<{ mesh: THREE.Mesh; angle: number; speed: number }> = [];
        const orbitR = radius * 0.74;
        for (let k = 0; k < 4; k++) {
          const carMesh = new THREE.Mesh(this.carGeo, k % 2 === 0 ? this.carMat : this.carReturnMat);
          const angle = (k / 4) * Math.PI * 2;
          carMesh.position.set(info.x + Math.cos(angle) * orbitR, info.y + 0.08, info.z + Math.sin(angle) * orbitR);
          this.junctionGroup.add(carMesh);
          cars.push({ mesh: carMesh, angle, speed: 1.45 + (k % 2) * 0.15 });
        }
        this.roundabouts.push({ x: info.x, y: info.y, z: info.z, radius, cars });
      } else if (jType === 'interchange') {
        // 自适应角度简易立交（同时支持三岔 T 型立交、十字立交与任意斜交路口）：
        // 1. 找出最接近 180° 共线的一对接入道路作为跨线高架主桥方向
        const angles = info.branchAngles;
        let mainIdxA = 0;
        let mainIdxB = -1;
        let bestStraightDiff = Infinity;
        for (let i = 0; i < angles.length; i++) {
          for (let j = i + 1; j < angles.length; j++) {
            let diff = Math.abs(angles[i] - angles[j]) % (Math.PI * 2);
            if (diff > Math.PI) diff = Math.PI * 2 - diff;
            const err = Math.abs(Math.PI - diff);
            if (err < bestStraightDiff) {
              bestStraightDiff = err;
              mainIdxA = i;
              mainIdxB = j;
            }
          }
        }
        const mainAngle = angles[mainIdxA] ?? 0;
        const mx = Math.cos(mainAngle);
        const mz = Math.sin(mainAngle);

        const dim = this.isUnderground || this.isBusFocus;
        const deckMat = new THREE.MeshStandardMaterial({
          color: this.getRoadSurfaceHex(info.maxVc, info.maxTier),
          roughness: 0.85,
          transparent: true,
          opacity: dim ? 0.22 : 1.0,
          depthWrite: !dim,
        });
        const strokeMat = this.interchangeStrokeMat;
        const pierMat = this.interchangePierMat;

        // 2. 严格沿主线方向生成的拱形跨线主桥
        const archSpan = 3.0;
        const archCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(info.x - mx * archSpan, info.y + 0.04, info.z - mz * archSpan),
          new THREE.Vector3(info.x - mx * 1.35, info.y + 0.56, info.z - mz * 1.35),
          new THREE.Vector3(info.x, info.y + 0.65, info.z),
          new THREE.Vector3(info.x + mx * 1.35, info.y + 0.56, info.z + mz * 1.35),
          new THREE.Vector3(info.x + mx * archSpan, info.y + 0.04, info.z + mz * archSpan),
        ]);
        const bridgeStroke = new THREE.Mesh(this.createRibbonGeometry(archCurve, 1.08, 20, -0.025), strokeMat);
        bridgeStroke.castShadow = true;
        bridgeStroke.userData = { pickKind: 'junction', pickId: info.id };
        this.junctionGroup.add(bridgeStroke);

        const bridgeDeck = new THREE.Mesh(this.createRibbonGeometry(archCurve, 0.92, 20, 0.005), deckMat);
        bridgeDeck.castShadow = true;
        bridgeDeck.receiveShadow = true;
        bridgeDeck.userData = { pickKind: 'junction', pickId: info.id };
        this.junctionGroup.add(bridgeDeck);
        this.junctionMeshes.push({ mesh: bridgeDeck, vcRatio: info.maxVc, tier: info.maxTier });

        for (const sgn of [-1.25, 1.25]) {
          const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.52, 10), pierMat);
          pier.position.set(info.x + mx * sgn, info.y + 0.26, info.z + mz * sgn);
          pier.castShadow = true;
          pier.userData = { pickKind: 'junction', pickId: info.id };
          this.junctionGroup.add(pier);
        }

        // 3. 为每条非主线分支（三岔路的 1 条支路或十字路的 2 条支路）生成精准贴合道路的平滑转向匝道
        const rampR = 2.35;
        for (let i = 0; i < angles.length; i++) {
          if (i === mainIdxA || i === mainIdxB) continue;
          const bx = Math.cos(angles[i]);
          const bz = Math.sin(angles[i]);
          for (const sgn of [-1, 1]) {
            const pStart = new THREE.Vector3(info.x + mx * sgn * rampR, info.y + 0.035, info.z + mz * sgn * rampR);
            const pEnd = new THREE.Vector3(info.x + bx * rampR, info.y + 0.035, info.z + bz * rampR);
            const pMid = new THREE.Vector3(
              info.x + (mx * sgn + bx) * rampR * 0.58,
              info.y + 0.048,
              info.z + (mz * sgn + bz) * rampR * 0.58,
            );
            const rampCurve = new THREE.CatmullRomCurve3([pStart, pMid, pEnd]);
            const rampStroke = new THREE.Mesh(this.createRibbonGeometry(rampCurve, 0.44, 12, -0.015), strokeMat);
            rampStroke.userData = { pickKind: 'junction', pickId: info.id };
            this.junctionGroup.add(rampStroke);
            const rampMesh = new THREE.Mesh(this.createRibbonGeometry(rampCurve, 0.32, 12, 0.005), deckMat);
            rampMesh.userData = { pickKind: 'junction', pickId: info.id };
            this.junctionGroup.add(rampMesh);
          }
        }
      }
    }
  }

  private buildRoad(r: RoadSegmentRenderItem, sig: string): void {
    const root = new THREE.Group();
    const tierY = this.tierElevationOffset(r.tier);
    const vecs = r.points.map(([x, y, z]) => new THREE.Vector3(x, y + tierY, z));
    const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
    const width = r.tier === 'expressway' ? 1.15 : r.tier === 'arterial' ? 0.92 : 0.56;

    const strokeGeo = this.createRibbonGeometry(curve, width + 0.16, 28, -0.009);
    const strokeMat = new THREE.MeshStandardMaterial({
      color: PALETTE.roadStroke,
      roughness: 0.9,
      transparent: true,
      opacity: this.isUnderground ? 0.26 : 1.0,
      depthWrite: !this.isUnderground,
    });
    const strokeMesh = new THREE.Mesh(strokeGeo, strokeMat);
    strokeMesh.receiveShadow = true;
    root.add(strokeMesh);

    const surfaceGeo = this.createRibbonGeometry(curve, width, 28, 0.0);
    const vCount = surfaceGeo.getAttribute('position').count;
    const initColors = new Float32Array(vCount * 3).fill(1);
    surfaceGeo.setAttribute('color', new THREE.BufferAttribute(initColors, 3));
    const surfaceMat = new THREE.MeshStandardMaterial({
      color: r.tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial,
      vertexColors: true,
      roughness: 0.85,
      transparent: true,
      opacity: this.isUnderground || this.isBusFocus ? 0.22 : 1.0,
      depthWrite: !(this.isUnderground || this.isBusFocus),
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.receiveShadow = true;
    surfaceMesh.castShadow = r.isBridge || r.tier === 'expressway';
    surfaceMesh.userData = { pickKind: 'road', pickId: r.id };
    root.add(surfaceMesh);

    // 桥墩（严格低于桥面 0.08，绝不穿出路面，复用共享昼夜材质）
    if (r.isBridge || r.tier === 'expressway') {
      for (let i = 1; i < 5; i++) {
        const pt = curve.getPoint(i / 5);
        if (pt.y > 0.3) {
          const pierH = pt.y - 0.08;
          const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, pierH, 8), this.interchangePierMat);
          pier.position.set(pt.x, pierH / 2, pt.z);
          pier.castShadow = true;
          root.add(pier);
        }
      }
    }

    // 穿山隧道洞门：沿道路精准探测山体进/出壁面，放置贴合台地高度的极简半圆拱门
    let tunnelRangeT: [number, number] | undefined;
    if (r.isTunnel && r.points.length >= 2) {
      const elevThreshold = r.tier === 'expressway' ? 0.42 : 0.85;
      let tIn = -1;
      let tOut = -1;
      const samples = 40;
      for (let i = 1; i < samples; i++) {
        const t = i / samples;
        const pt = curve.getPoint(t);
        if (this.sampleTerrainElev(pt.x, pt.z) >= elevThreshold) {
          if (tIn < 0) tIn = t;
          tOut = t;
        }
      }
      if (tIn > 0 && tOut > tIn) {
        const pInT = Math.max(0.04, tIn - 0.04);
        const pOutT = Math.min(0.96, tOut + 0.04);
        const ptIn = curve.getPoint(pInT);
        const tanIn = curve.getTangent(pInT).normalize();
        const ptOut = curve.getPoint(pOutT);
        const tanOut = curve.getTangent(pOutT).normalize();
        const yIn = this.sampleSurfaceY(ptIn.x, ptIn.z) - 0.02;
        const yOut = this.sampleSurfaceY(ptOut.x, ptOut.z) - 0.02;
        this.buildTunnelPortal(root, ptIn.x, yIn, ptIn.z, Math.atan2(tanIn.x, tanIn.z));
        this.buildTunnelPortal(root, ptOut.x, yOut, ptOut.z, Math.atan2(-tanOut.x, -tanOut.z));
        tunnelRangeT = [pInT, pOutT];
      }
    }

    // 柔和双向分隔中线（主干道/快速路）+ 公交专用道晴蓝标线
    if (r.tier !== 'local') {
      const centerLineGeo = this.createRibbonGeometry(curve, 0.055, 28, 0.005);
      const centerLine = new THREE.Mesh(centerLineGeo, this.centerLineMat);
      root.add(centerLine);
    }
    if (r.hasBusLane) {
      const busStripeGeo = this.createRibbonGeometry(curve, width * 0.24, 28, 0.007);
      const busStripe = new THREE.Mesh(busStripeGeo, this.busLaneMat);
      root.add(busStripe);
    }

    // 按真实道路物理长度分配车流粒子数量（彻底修复短道路车流密集、长道路车流稀疏与车速不一致的 Bug）
    const roadLen = Math.max(1.0, curve.getLength());
    const laneOffset = width * 0.24;
    const basePerDir = Math.max(1, Math.min(14, Math.round(roadLen * (r.tier === 'local' ? 0.14 : 0.24))));
    const baseWorldSpeed = r.tier === 'expressway' ? 3.2 : r.tier === 'arterial' ? 2.1 : 1.35;
    const particles: RoadVisual['particles'] = [];
    for (let i = 0; i < basePerDir; i++) {
      const fwd = new THREE.Mesh(this.carGeo, this.carMat);
      root.add(fwd);
      particles.push({
        mesh: fwd,
        t: i / basePerDir,
        worldSpeed: baseWorldSpeed * (0.9 + (i % 3) * 0.08),
        dir: 1,
      });

      const rev = new THREE.Mesh(this.carGeo, this.carReturnMat);
      root.add(rev);
      particles.push({
        mesh: rev,
        t: (i + 0.5) / basePerDir,
        worldSpeed: baseWorldSpeed * (0.9 + ((i + 1) % 3) * 0.08),
        dir: -1,
      });
    }

    this.surfaceRoadGroup.add(root);
    const visual: RoadVisual = {
      sig,
      item: r,
      root,
      curve,
      roadLen,
      surfaceGeo,
      surfaceMat,
      strokeMat,
      laneOffset,
      tunnelRangeT,
      particles,
    };
    this.updateRoadColor(visual);
    this.roads.set(r.id, visual);
  }

  /** 极简建筑沙盘半圆拱隧道洞门（严格贴合 0.45 山丘台地高度，带柔和斜切翼墙，彻底告别笨重方盒子） */
  private buildTunnelPortal(parent: THREE.Group, x: number, y: number, z: number, rotY: number): void {
    const portal = new THREE.Group();
    const concreteMat = this.tunnelConcreteMat;
    const wingMat = this.tunnelWingMat;
    const voidMat = new THREE.MeshBasicMaterial({ color: '#2B3440' });

    // 1. 拱形外框（总宽 1.24、总高 0.48，内切半圆拱洞口宽 0.84、高 0.36）
    const outerW = 0.62;
    const outerH = 0.48;
    const innerR = 0.42;
    const shape = new THREE.Shape();
    shape.moveTo(-outerW, 0);
    shape.lineTo(-outerW, outerH - 0.12);
    shape.quadraticCurveTo(-outerW, outerH, -outerW + 0.14, outerH);
    shape.lineTo(outerW - 0.14, outerH);
    shape.quadraticCurveTo(outerW, outerH, outerW, outerH - 0.12);
    shape.lineTo(outerW, 0);
    shape.lineTo(innerR, 0);
    shape.absarc(0, 0.02, innerR, 0, Math.PI, false);
    shape.lineTo(-outerW, 0);

    const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.36,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.02,
      bevelSegments: 2,
    });
    extrudeGeo.translate(0, 0, -0.18);
    const archFrame = new THREE.Mesh(extrudeGeo, concreteMat);
    archFrame.castShadow = true;
    archFrame.receiveShadow = true;
    portal.add(archFrame);

    // 2. 柔和深炭灰半圆洞腔背板
    const innerShape = new THREE.Shape();
    innerShape.moveTo(-innerR, 0);
    innerShape.absarc(0, 0.02, innerR, Math.PI, 0, true);
    innerShape.closePath();
    const voidMesh = new THREE.Mesh(new THREE.ShapeGeometry(innerShape, 18), voidMat);
    voidMesh.position.set(0, 0, -0.02);
    portal.add(voidMesh);
    const voidBack = voidMesh.clone();
    voidBack.rotation.y = Math.PI;
    voidBack.position.set(0, 0, 0.02);
    portal.add(voidBack);

    // 3. 两侧柔和斜切挡土翼墙（Wing Walls）顺滑融入山坡
    for (const sgn of [-1, 1]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.56), wingMat);
      wing.position.set(sgn * (outerW + 0.06), 0.12, 0.2);
      wing.rotation.y = sgn * -0.18;
      wing.castShadow = true;
      portal.add(wing);
    }

    portal.position.set(x, y, z);
    portal.rotation.y = rotY;
    parent.add(portal);
  }

  private createRibbonGeometry(
    curve: THREE.CatmullRomCurve3,
    width: number,
    segments: number,
    yOffset: number,
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const half = width / 2;
    const up = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const pt = curve.getPoint(t);
      const tan = curve.getTangent(t).normalize();
      const side = new THREE.Vector3().crossVectors(tan, up).normalize();

      positions.push(
        pt.x - side.x * half,
        pt.y + yOffset,
        pt.z - side.z * half,
        pt.x + side.x * half,
        pt.y + yOffset,
        pt.z + side.z * half,
      );
      normals.push(0, 1, 0, 0, 1, 0);

      if (i < segments) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    return geo;
  }

  private buildTransitLine(line: TransitLineRenderItem): void {
    const isMetro = line.mode === 'metro';
    const curvePath = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < line.pathPoints.length - 1; i++) {
      const [x1, z1] = line.pathPoints[i];
      const [x2, z2] = line.pathPoints[i + 1];
      const segLen = Math.hypot(x2 - x1, z2 - z1);
      if (segLen < 0.05) continue;
      if (isMetro) {
        curvePath.add(new THREE.LineCurve3(new THREE.Vector3(x1, -1.6, z1), new THREE.Vector3(x2, -1.6, z2)));
      } else {
        // 地面公交：按真实地形高程（山丘台地 / 跨河桥面）细密贴地采样，绝不钻进山体
        const sub = Math.max(2, Math.ceil(segLen * 1.2));
        for (let k = 0; k < sub; k++) {
          const t0 = k / sub;
          const t1 = (k + 1) / sub;
          const ax = x1 + (x2 - x1) * t0;
          const az = z1 + (z2 - z1) * t0;
          const bx = x1 + (x2 - x1) * t1;
          const bz = z1 + (z2 - z1) * t1;
          const ay = this.sampleSurfaceY(ax, az) + 0.07;
          const by = this.sampleSurfaceY(bx, bz) + 0.07;
          curvePath.add(new THREE.LineCurve3(new THREE.Vector3(ax, ay, az), new THREE.Vector3(bx, by, bz)));
        }
      }
    }
    const lineY = -1.6;

    const ringOuterMat = new THREE.MeshStandardMaterial({
      color: line.color,
      emissive: new THREE.Color(line.color),
      emissiveIntensity: isMetro ? 0.6 : 0.25,
    });
    const ringInnerMat = new THREE.MeshBasicMaterial({ color: '#FFFFFF' });

    if (isMetro) {
      if (curvePath.curves.length > 0) {
        const tubeGeo = new THREE.TubeGeometry(curvePath, Math.max(24, line.pathPoints.length * 10), 0.22, 10, false);
        const tubeMat = new THREE.MeshStandardMaterial({
          color: line.color,
          emissive: new THREE.Color(line.color),
          emissiveIntensity: 0.72,
          roughness: 0.25,
        });
        const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        tubeMesh.userData = { pickKind: 'transitLine', pickId: line.id };
        this.undergroundMetroGroup.add(tubeMesh);
      }

      const shaftMat = new THREE.MeshBasicMaterial({
        color: line.color,
        transparent: true,
        opacity: 0.45,
      });

      for (const st of line.stations) {
        const r = st.isTransfer ? 0.76 : 0.52;
        const ugOuter = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.22, 24), ringOuterMat);
        ugOuter.position.set(st.x, lineY, st.z);
        ugOuter.userData = { pickKind: 'station', pickId: st.id };
        this.undergroundMetroGroup.add(ugOuter);

        const ugInner = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.56, r * 0.56, 0.25, 20), ringInnerMat);
        ugInner.position.set(st.x, lineY, st.z);
        ugInner.userData = { pickKind: 'station', pickId: st.id };
        this.undergroundMetroGroup.add(ugInner);

        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, Math.abs(lineY), 10), shaftMat);
        shaft.position.set(st.x, lineY / 2, st.z);
        this.undergroundMetroGroup.add(shaft);

        // 地上视图始终清晰可见的地铁站出入口圆标（贴合平地与山丘真实表面高度）
        const surfY = this.sampleSurfaceY(st.x, st.z);
        const surfR = st.isTransfer ? 0.62 : 0.46;
        const surfOuter = new THREE.Mesh(new THREE.CylinderGeometry(surfR, surfR, 0.16, 22), ringOuterMat);
        surfOuter.position.set(st.x, surfY + 0.08, st.z);
        surfOuter.renderOrder = 10;
        surfOuter.userData = { pickKind: 'station', pickId: st.id };
        this.metroEntranceGroup.add(surfOuter);

        const surfInner = new THREE.Mesh(new THREE.CylinderGeometry(surfR * 0.56, surfR * 0.56, 0.18, 18), ringInnerMat);
        surfInner.position.set(st.x, surfY + 0.09, st.z);
        surfInner.renderOrder = 11;
        surfInner.userData = { pickKind: 'station', pickId: st.id };
        this.metroEntranceGroup.add(surfInner);
      }

      if (curvePath.curves.length > 0) {
        const curveLen = Math.max(2, curvePath.getLength());
        const trainMat = new THREE.MeshStandardMaterial({
          color: '#FFFFFF',
          emissive: new THREE.Color(line.color),
          emissiveIntensity: 0.95,
        });
        // 地铁双向双轨对开（至少上行 1 列 + 下行 1 列，右侧通行错身绝不穿模）
        const pairs = Math.max(1, Math.min(4, Math.ceil(line.trainCount / 2)));
        for (let i = 0; i < pairs; i++) {
          const fwdMesh = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.26, 1.25), trainMat);
          this.undergroundMetroGroup.add(fwdMesh);
          this.trains.push({
            curve: curvePath,
            curveLen,
            mesh: fwdMesh,
            t: (i / pairs + 0.05) % 1,
            dir: 1,
            worldSpeed: 5.0,
            laneOffset: 0.26,
            isLoop: line.isLoop,
            yLift: 0.16,
          });

          const revMesh = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.26, 1.25), trainMat);
          this.undergroundMetroGroup.add(revMesh);
          this.trains.push({
            curve: curvePath,
            curveLen,
            mesh: revMesh,
            t: (1 - (i / pairs + 0.05) + 1) % 1,
            dir: -1,
            worldSpeed: 5.0,
            laneOffset: 0.26,
            isLoop: line.isLoop,
            yLift: 0.16,
          });
        }
      }
    } else {
      if (curvePath.curves.length > 0) {
        const busLineGeo = new THREE.TubeGeometry(curvePath, Math.max(20, line.pathPoints.length * 8), 0.1, 8, false);
        const busLineMat = new THREE.MeshBasicMaterial({
          color: line.color,
          transparent: true,
          opacity: 0.72,
        });
        const busLineMesh = new THREE.Mesh(busLineGeo, busLineMat);
        busLineMesh.userData = { pickKind: 'transitLine', pickId: line.id };
        this.busRouteLinesGroup.add(busLineMesh);
      }

      for (const st of line.stations) {
        const stY = this.sampleSurfaceY(st.x, st.z);
        const stop = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.26, 0.42), ringOuterMat);
        stop.position.set(st.x, stY + 0.12, st.z);
        stop.userData = { pickKind: 'station', pickId: st.id };
        this.busSurfaceGroup.add(stop);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.28, 0.24), ringInnerMat);
        cap.position.set(st.x, stY + 0.13, st.z);
        cap.userData = { pickKind: 'station', pickId: st.id };
        this.busSurfaceGroup.add(cap);
      }

      if (curvePath.curves.length > 0) {
        const curveLen = Math.max(2, curvePath.getLength());
        const busMat = new THREE.MeshStandardMaterial({
          color: line.color,
          emissive: new THREE.Color(line.color),
          emissiveIntensity: 0.35,
          roughness: 0.4,
        });
        // 公交双向双车道右侧通行对开（至少上行 1 辆 + 下行 1 辆，按真实路径长度等速运行）
        const pairs = Math.max(1, Math.min(4, Math.ceil(line.trainCount / 2)));
        for (let i = 0; i < pairs; i++) {
          const fwdMesh = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.66), busMat);
          this.busSurfaceGroup.add(fwdMesh);
          this.trains.push({
            curve: curvePath,
            curveLen,
            mesh: fwdMesh,
            t: (i / pairs + 0.08) % 1,
            dir: 1,
            worldSpeed: 2.35,
            laneOffset: 0.24,
            isLoop: line.isLoop,
            yLift: 0.08,
          });

          const revMesh = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.66), busMat);
          this.busSurfaceGroup.add(revMesh);
          this.trains.push({
            curve: curvePath,
            curveLen,
            mesh: revMesh,
            t: (1 - (i / pairs + 0.08) + 1) % 1,
            dir: -1,
            worldSpeed: 2.35,
            laneOffset: 0.24,
            isLoop: line.isLoop,
            yLift: 0.08,
          });
        }
      }
    }
  }

  private updateRoadColor(visual: RoadVisual): void {
    const { vcRatio, tier, points } = visual.item;
    const colorAttr = visual.surfaceGeo.getAttribute('color') as THREE.BufferAttribute | undefined;

    if (this.overlay === 'traffic' && !this.isUnderground && !this.isBusFocus && colorAttr) {
      // 交通压力视角：沿路段平滑顶点色渐变，两端向相邻路口均值过渡，消除路段衔接硬色差
      visual.surfaceMat.color.set('#FFFFFF');
      const startKey = points.length >= 2 ? `${points[0][0].toFixed(1)},${points[0][2].toFixed(1)}` : '';
      const endKey =
        points.length >= 2
          ? `${points[points.length - 1][0].toFixed(1)},${points[points.length - 1][2].toFixed(1)}`
          : '';
      const startVc = this.endpointAvgVc.get(startKey) ?? vcRatio;
      const endVc = this.endpointAvgVc.get(endKey) ?? vcRatio;
      const cStart = this.vcToTrafficColor(startVc);
      const cMid = this.vcToTrafficColor(vcRatio);
      const cEnd = this.vcToTrafficColor(endVc);
      const tmp = new THREE.Color();

      const pairs = Math.max(1, Math.floor(colorAttr.count / 2));
      for (let i = 0; i < pairs; i++) {
        const t = pairs > 1 ? i / (pairs - 1) : 0.5;
        if (t <= 0.5) {
          const u = t * 2;
          const s = u * u * (3 - 2 * u);
          tmp.copy(cStart).lerp(cMid, s);
        } else {
          const u = (t - 0.5) * 2;
          const s = u * u * (3 - 2 * u);
          tmp.copy(cMid).lerp(cEnd, s);
        }
        colorAttr.setXYZ(i * 2, tmp.r, tmp.g, tmp.b);
        colorAttr.setXYZ(i * 2 + 1, tmp.r, tmp.g, tmp.b);
      }
      colorAttr.needsUpdate = true;
    } else {
      // 平时白模 / 地铁 / 公交视图：纯净均匀底色
      visual.surfaceMat.color.set(this.getRoadSurfaceHex(vcRatio, tier));
      if (colorAttr) {
        for (let i = 0; i < colorAttr.count; i++) {
          colorAttr.setXYZ(i, 1, 1, 1);
        }
        colorAttr.needsUpdate = true;
      }
    }
    visual.strokeMat.color.set(PALETTE.roadStroke).lerp(new THREE.Color('#28364A'), this.nightFactor);
  }

  private refreshJunctionColors(): void {
    const dim = this.isUnderground || this.isBusFocus;
    const op = dim ? 0.22 : 1.0;
    for (const j of this.junctionMeshes) {
      const mat = j.mesh.material as THREE.MeshStandardMaterial;
      mat.color.set(this.getRoadSurfaceHex(j.vcRatio, j.tier));
      mat.opacity = op;
      mat.depthWrite = !dim;
    }
  }

  private applySurfaceDimming(): void {
    const dim = this.isUnderground || this.isBusFocus;
    // 地铁视图：仅展示地铁管线/列车/地铁出入口，彻底隐藏公交线路、公交站与公交车
    // 公交视图：仅展示公交线路/公交站/公交车，彻底隐藏地铁管线与地铁出入口
    this.undergroundMetroGroup.visible = this.isUnderground;
    this.metroEntranceGroup.visible = !this.isBusFocus;
    this.busSurfaceGroup.visible = !this.isUnderground;
    this.busRouteLinesGroup.visible =
      this.isBusFocus || (!this.isUnderground && (this.showBusRoutes || this.overlay === 'traffic'));

    const roadOp = dim ? 0.22 : 1.0;
    for (const v of this.roads.values()) {
      this.updateRoadColor(v);
      v.surfaceMat.opacity = roadOp;
      v.surfaceMat.depthWrite = !dim;
      v.strokeMat.opacity = roadOp;
      v.strokeMat.depthWrite = !dim;
    }
    this.carMat.opacity = dim ? 0.12 : 1.0;
    this.carReturnMat.opacity = dim ? 0.12 : 1.0;
    this.centerLineMat.opacity = dim ? 0.12 : 0.65;
    for (const sharedMat of [
      this.interchangeDeckMat,
      this.interchangeStrokeMat,
      this.interchangePierMat,
      this.roundaboutIslandMat,
      this.tunnelConcreteMat,
      this.tunnelWingMat,
    ]) {
      sharedMat.opacity = dim ? 0.22 : 1.0;
      sharedMat.depthWrite = !dim;
    }
    this.refreshJunctionColors();
    this.updateStreetLampVisibility();
  }

  public setUndergroundMode(underground: boolean): void {
    this.isUnderground = underground;
    this.applySurfaceDimming();
  }

  public setBusFocusMode(busFocus: boolean): void {
    this.isBusFocus = busFocus;
    this.applySurfaceDimming();
  }

  public setOverlay(overlay: OverlayMode): void {
    this.overlay = overlay;
    this.busRouteLinesGroup.visible =
      this.isBusFocus || (!this.isUnderground && (this.showBusRoutes || overlay === 'traffic'));
    for (const v of this.roads.values()) this.updateRoadColor(v);
    this.refreshJunctionColors();
  }

  public setAtmosphere(isDark: boolean): void {
    this.setAtmosphereFactor(isDark ? 1 : 0);
  }

  /** 连续昼夜插值因子 nightFactor ∈ [0, 1]，道路/立交/隧道/车灯丝滑过渡 */
  public setAtmosphereFactor(nightFactor: number): void {
    const f = Math.max(0, Math.min(1, nightFactor));
    this.nightFactor = f;
    const lerpHex = (lightHex: string, darkHex: string, target: THREE.Color) => {
      target.set(lightHex).lerp(new THREE.Color(darkHex), f);
    };
    lerpHex('#F4B45A', '#FFE699', this.carMat.color);
    lerpHex('#E08E45', '#FFD08A', this.carReturnMat.color);
    lerpHex('#D4CFC4', '#647996', this.centerLineMat.color);
    lerpHex('#FAF7F0', '#546885', this.interchangeDeckMat.color);
    lerpHex(PALETTE.roadStroke, '#28364A', this.interchangeStrokeMat.color);
    lerpHex('#DFDAD0', '#3E506B', this.interchangePierMat.color);
    lerpHex('#C3D6BE', '#2A4743', this.roundaboutIslandMat.color);
    lerpHex('#EBE6DC', '#455770', this.tunnelConcreteMat.color);
    lerpHex('#DFD9CC', '#384961', this.tunnelWingMat.color);
    for (const v of this.roads.values()) this.updateRoadColor(v);
    this.refreshJunctionColors();
    this.updateStreetLampVisibility();
  }

  public setQuality(quality: QualityPreset): void {
    this.quality = quality;
    for (const v of this.roads.values()) {
      v.particles.forEach((p, idx) => {
        p.mesh.visible = quality === 'high' || idx % 2 === 0;
      });
    }
  }

  public update(dt: number, simSpeed: number): void {
    // 严格遵守暂停语义：simSpeed === 0 时车流与地铁列车完全静止
    if (simSpeed === 0) return;
    const speedMult = Math.min(2.4, simSpeed);

    // 双向双车道微光车流粒子（按真实道路物理长度等速行驶，并按实时 flowRate 动态控制显隐密度）
    const up = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3();
    for (const v of this.roads.values()) {
      const slowDown = 1 / Math.max(1, v.item.delayFactor);
      const hasTraffic = v.item.flowRate > 0.001;
      const activeRatio = hasTraffic ? Math.max(0.2, Math.min(1, v.item.flowRate * 1.15)) : 0;
      const activeCount = hasTraffic ? Math.max(2, Math.round(v.particles.length * activeRatio)) : 0;
      for (let idx = 0; idx < v.particles.length; idx++) {
        const p = v.particles[idx];
        const allowedByFlow = idx < activeCount;
        const allowedByQuality = this.quality === 'high' || idx % 2 === 0;
        const dtParam = (p.worldSpeed / v.roadLen) * slowDown * speedMult * dt;
        p.t = (p.t + p.dir * dtParam + 1) % 1;
        const pos = v.curve.getPoint(p.t);
        const tan = v.curve.getTangent(p.t).normalize();
        side.crossVectors(tan, up).normalize();
        const offset = v.laneOffset * p.dir;
        const px = pos.x + side.x * offset;
        const pz = pos.z + side.z * offset;
        const inTunnel =
          v.tunnelRangeT !== undefined && p.t > v.tunnelRangeT[0] && p.t < v.tunnelRangeT[1];
        const inRoundabout = this.roundabouts.some(
          (rb) => Math.hypot(px - rb.x, pz - rb.z) < rb.radius * 1.06,
        );
        p.mesh.visible = allowedByFlow && allowedByQuality && !inTunnel && !inRoundabout;
        if (p.mesh.visible) {
          p.mesh.position.set(px, pos.y + 0.08, pz);
          p.mesh.lookAt(px + tan.x * p.dir, pos.y + 0.08, pz + tan.z * p.dir);
        }
      }
    }

    // 环岛专属逆时针绕行车流动画（平滑绕过中心绿岛，绝不直穿）
    for (const rb of this.roundabouts) {
      const orbitR = rb.radius * 0.74;
      for (const c of rb.cars) {
        c.angle = (c.angle - c.speed * speedMult * dt + Math.PI * 2) % (Math.PI * 2);
        const cx = rb.x + Math.cos(c.angle) * orbitR;
        const cz = rb.z + Math.sin(c.angle) * orbitR;
        // 逆时针切线方向
        const tx = Math.sin(c.angle);
        const tz = -Math.cos(c.angle);
        c.mesh.position.set(cx, rb.y + 0.08, cz);
        c.mesh.lookAt(cx + tx, rb.y + 0.08, cz + tz);
      }
    }

    // 地铁列车与地面公交：按真实物理长度等速双向右侧通行（环线首尾连续循环，非环线终点换道折返）
    for (const tr of this.trains) {
      const dtParam = (tr.worldSpeed / tr.curveLen) * speedMult * dt;
      if (tr.isLoop) {
        tr.t = (tr.t + tr.dir * dtParam + 1) % 1;
      } else {
        tr.t += tr.dir * dtParam;
        if (tr.t >= 0.99) {
          tr.t = 0.99;
          tr.dir = -1;
        } else if (tr.t <= 0.01) {
          tr.t = 0.01;
          tr.dir = 1;
        }
      }
      const pos = tr.curve.getPointAt(tr.t);
      const tan = tr.curve.getTangentAt(tr.t).normalize();
      side.crossVectors(tan, up).normalize();
      const offset = tr.laneOffset * tr.dir;
      const px = pos.x + side.x * offset;
      const pz = pos.z + side.z * offset;
      tr.mesh.position.set(px, pos.y + tr.yLift, pz);
      tr.mesh.lookAt(px + tan.x * tr.dir, pos.y + tr.yLift, pz + tan.z * tr.dir);
    }

    // 保留 quality 引用供后续扩展
    void this.quality;
  }
}
