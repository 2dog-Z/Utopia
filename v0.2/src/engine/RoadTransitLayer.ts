import * as THREE from 'three';
import { BALANCE, PALETTE } from '../config/balance';
import type { OverlayMode, QualityPreset, RoadSegmentRenderItem, TransitLineRenderItem } from '../types/world';

interface RoadVisual {
  item: RoadSegmentRenderItem;
  root: THREE.Group;
  curve: THREE.CatmullRomCurve3;
  roadLen: number;
  surfaceMat: THREE.MeshStandardMaterial;
  strokeMat: THREE.MeshStandardMaterial;
  laneOffset: number;
  tunnelBoundsX?: [number, number];
  particles: Array<{ mesh: THREE.Mesh; t: number; worldSpeed: number; dir: 1 | -1 }>;
}

interface TrainVisual {
  curve: THREE.CurvePath<THREE.Vector3>;
  mesh: THREE.Mesh;
  t: number;
  dir: 1 | -1;
}

/**
 * 3 级矢量道路 + 跨河拱桥 + 地下独立层 Harry Beck 地铁折线 + 流动微光车流粒子
 */
export class RoadTransitLayer {
  public readonly group = new THREE.Group();
  private surfaceRoadGroup = new THREE.Group();
  private surfaceEntranceGroup = new THREE.Group();
  private undergroundMetroGroup = new THREE.Group();

  private roads = new Map<string, RoadVisual>();
  private trains: TrainVisual[] = [];
  private builtTransit = false;
  private isDark = false;
  private isUnderground = false;
  private overlay: OverlayMode = 'none';
  private quality: QualityPreset = 'high';

  private carMat = new THREE.MeshBasicMaterial({ color: '#F4B45A', transparent: true, opacity: 1.0 });
  private carReturnMat = new THREE.MeshBasicMaterial({ color: '#E89B4C', transparent: true, opacity: 1.0 });
  private carGeo = new THREE.BoxGeometry(0.18, 0.1, 0.34);
  private centerLineMat = new THREE.MeshBasicMaterial({
    color: '#D4CFC4',
    transparent: true,
    opacity: 0.65,
  });
  private junctionGroup = new THREE.Group();
  private junctionMeshes: Array<{ mesh: THREE.Mesh; vcRatio: number; tier: RoadSegmentRenderItem['tier'] }> = [];

  constructor() {
    this.group.add(this.surfaceRoadGroup);
    this.group.add(this.junctionGroup);
    this.group.add(this.surfaceEntranceGroup);
    this.group.add(this.undergroundMetroGroup);
    // 默认处于地上视图，隐藏地下地铁管线，避免穿楼穿路
    this.undergroundMetroGroup.visible = false;
  }

  public sync(roads: RoadSegmentRenderItem[], transitLines: TransitLineRenderItem[]): void {
    const seen = new Set<string>();
    for (const r of roads) {
      seen.add(r.id);
      const existing = this.roads.get(r.id);
      if (existing) {
        existing.item = r;
        this.updateRoadColor(existing);
      } else {
        this.buildRoad(r);
      }
    }

    // 清理被拆除、分裂或换图后失效的旧路段
    for (const [id, visual] of this.roads.entries()) {
      if (!seen.has(id)) {
        this.surfaceRoadGroup.remove(visual.root);
        this.roads.delete(id);
      }
    }

    // 重建无缝平滑路口补丁（彻底消除丁字/十字路口处的灰色描边接缝）
    this.rebuildJunctions(roads);

    if (!this.builtTransit && transitLines.length > 0) {
      this.builtTransit = true;
      for (const line of transitLines) {
        this.buildTransitLine(line);
      }
    }
  }

  private tierElevationOffset(tier: RoadSegmentRenderItem['tier']): number {
    // 严格道路层级高度：快速路 > 主干道 > 社区支路，杜绝支路压主干道
    return tier === 'expressway' ? 0.028 : tier === 'arterial' ? 0.014 : 0.0;
  }

  private getRoadSurfaceHex(vcRatio: number, tier: RoadSegmentRenderItem['tier']): string {
    if (vcRatio >= BALANCE.sim.vcSevereThreshold) return PALETTE.trafficCongested;
    if (vcRatio >= BALANCE.sim.vcWarningThreshold) return PALETTE.trafficWarn;
    if (this.overlay === 'traffic') return '#9AC8B3';
    if (this.isDark) return tier === 'local' ? '#36465E' : '#465A78';
    return tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial;
  }

  private rebuildJunctions(roads: RoadSegmentRenderItem[]): void {
    this.junctionGroup.clear();
    this.junctionMeshes = [];
    const nodeInfo = new Map<
      string,
      {
        x: number;
        y: number;
        z: number;
        maxRadius: number;
        maxTier: RoadSegmentRenderItem['tier'];
        maxVc: number;
        count: number;
      }
    >();

    const tierRank = (t: RoadSegmentRenderItem['tier']) => (t === 'expressway' ? 3 : t === 'arterial' ? 2 : 1);

    for (const r of roads) {
      if (r.points.length < 2) continue;
      const rad = (r.tier === 'expressway' ? 1.15 : r.tier === 'arterial' ? 0.92 : 0.56) * 0.52;
      const yOff = this.tierElevationOffset(r.tier);
      const ends: Array<[string, [number, number, number]]> = [
        [r.fromNodeId, r.points[0]],
        [r.toNodeId, r.points[r.points.length - 1]],
      ];
      for (const [nid, pt] of ends) {
        const cur = nodeInfo.get(nid);
        if (cur) {
          cur.count++;
          cur.maxRadius = Math.max(cur.maxRadius, rad);
          cur.y = Math.max(cur.y, pt[1] + yOff);
          cur.maxVc = Math.max(cur.maxVc, r.vcRatio);
          if (tierRank(r.tier) > tierRank(cur.maxTier)) cur.maxTier = r.tier;
        } else {
          nodeInfo.set(nid, {
            x: pt[0],
            y: pt[1] + yOff,
            z: pt[2],
            maxRadius: rad,
            maxTier: r.tier,
            maxVc: r.vcRatio,
            count: 1,
          });
        }
      }
    }

    for (const info of nodeInfo.values()) {
      if (info.count < 2) continue;
      const mat = new THREE.MeshStandardMaterial({
        color: this.getRoadSurfaceHex(info.maxVc, info.maxTier),
        roughness: 0.85,
        transparent: true,
        opacity: this.isUnderground ? 0.26 : 1.0,
        depthWrite: !this.isUnderground,
      });
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(info.maxRadius, info.maxRadius, 0.012, 22), mat);
      disc.position.set(info.x, info.y + 0.002, info.z);
      disc.receiveShadow = true;
      this.junctionGroup.add(disc);
      this.junctionMeshes.push({ mesh: disc, vcRatio: info.maxVc, tier: info.maxTier });
    }
  }

  private buildRoad(r: RoadSegmentRenderItem): void {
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
    const surfaceMat = new THREE.MeshStandardMaterial({
      color: r.tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial,
      roughness: 0.85,
      transparent: true,
      opacity: this.isUnderground ? 0.26 : 1.0,
      depthWrite: !this.isUnderground,
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.receiveShadow = true;
    surfaceMesh.castShadow = r.isBridge || r.tier === 'expressway';
    surfaceMesh.userData = { pickKind: 'road', pickId: r.id };
    root.add(surfaceMesh);

    // 桥墩（严格低于桥面 0.08，绝不穿出路面）
    if (r.isBridge || r.tier === 'expressway') {
      const pierMat = new THREE.MeshStandardMaterial({ color: '#D8D3C8', roughness: 0.9 });
      for (let i = 1; i < 5; i++) {
        const pt = curve.getPoint(i / 5);
        if (pt.y > 0.3) {
          const pierH = pt.y - 0.08;
          const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, pierH, 8), pierMat);
          pier.position.set(pt.x, pierH / 2, pt.z);
          pier.castShadow = true;
          root.add(pier);
        }
      }
    }

    // 穿山隧道洞门（两端自动生成）
    let tunnelBoundsX: [number, number] | undefined;
    if (r.isTunnel && r.points.length >= 2) {
      const pStart = r.points[1];
      const pEnd = r.points[r.points.length - 2];
      const angle = Math.atan2(pEnd[0] - pStart[0], pEnd[2] - pStart[2]);
      this.buildTunnelPortal(root, pStart[0], pStart[1], pStart[2], angle);
      this.buildTunnelPortal(root, pEnd[0], pEnd[1], pEnd[2], angle + Math.PI);
      tunnelBoundsX = [Math.min(pStart[0], pEnd[0]), Math.max(pStart[0], pEnd[0])];
    }

    // 柔和双向分隔中线（主干道/快速路）
    if (r.tier !== 'local') {
      const centerLineGeo = this.createRibbonGeometry(curve, 0.055, 28, 0.005);
      const centerLine = new THREE.Mesh(centerLineGeo, this.centerLineMat);
      root.add(centerLine);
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
      item: r,
      root,
      curve,
      roadLen,
      surfaceMat,
      strokeMat,
      laneOffset,
      tunnelBoundsX,
      particles,
    };
    this.updateRoadColor(visual);
    this.roads.set(r.id, visual);
  }

  private buildTunnelPortal(parent: THREE.Group, x: number, y: number, z: number, rotY: number): void {
    const portal = new THREE.Group();
    const concreteMat = new THREE.MeshStandardMaterial({ color: '#E8E4DB', roughness: 0.85 });
    const voidMat = new THREE.MeshBasicMaterial({ color: '#1B222C' });

    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.95, 0.42), concreteMat);
    frame.position.set(0, 0.47, 0);
    frame.castShadow = true;
    portal.add(frame);

    const hole = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.62, 0.46), voidMat);
    hole.position.set(0, 0.31, 0.02);
    portal.add(hole);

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
    // 真正位于地下隧道层 y = -1.6
    const undergroundY = -1.6;
    const curvePath = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < line.pathPoints.length - 1; i++) {
      const [x1, z1] = line.pathPoints[i];
      const [x2, z2] = line.pathPoints[i + 1];
      curvePath.add(
        new THREE.LineCurve3(new THREE.Vector3(x1, undergroundY, z1), new THREE.Vector3(x2, undergroundY, z2)),
      );
    }

    // 地下发光地铁隧道管线（Harry Beck 折线）
    const tubeGeo = new THREE.TubeGeometry(curvePath, 64, 0.22, 10, false);
    const tubeMat = new THREE.MeshStandardMaterial({
      color: line.color,
      emissive: new THREE.Color(line.color),
      emissiveIntensity: 0.72,
      roughness: 0.25,
    });
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    this.undergroundMetroGroup.add(tubeMesh);

    const ringOuterMat = new THREE.MeshStandardMaterial({
      color: line.color,
      emissive: new THREE.Color(line.color),
      emissiveIntensity: 0.6,
    });
    const ringInnerMat = new THREE.MeshBasicMaterial({ color: '#FFFFFF' });
    const shaftMat = new THREE.MeshBasicMaterial({
      color: line.color,
      transparent: true,
      opacity: 0.45,
    });

    for (const st of line.stations) {
      const r = st.isTransfer ? 0.76 : 0.52;
      // 1. 地下站厅圆环（仅地下视图可见）
      const ugOuter = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.22, 24), ringOuterMat);
      ugOuter.position.set(st.x, undergroundY, st.z);
      ugOuter.userData = { pickKind: 'station', pickId: st.id };
      this.undergroundMetroGroup.add(ugOuter);

      const ugInner = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.56, r * 0.56, 0.25, 20), ringInnerMat);
      ugInner.position.set(st.x, undergroundY, st.z);
      ugInner.userData = { pickKind: 'station', pickId: st.id };
      this.undergroundMetroGroup.add(ugInner);

      // 垂直换乘竖井（连接地下站厅与地表出入口）
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, Math.abs(undergroundY), 10), shaftMat);
      shaft.position.set(st.x, undergroundY / 2, st.z);
      this.undergroundMetroGroup.add(shaft);

      // 2. 地表极简出入口小圆标（地上视图也整洁可见，不穿楼）
      const surfR = st.isTransfer ? 0.42 : 0.28;
      const surfOuter = new THREE.Mesh(new THREE.CylinderGeometry(surfR, surfR, 0.08, 20), ringOuterMat);
      surfOuter.position.set(st.x, 0.08, st.z);
      surfOuter.userData = { pickKind: 'station', pickId: st.id };
      this.surfaceEntranceGroup.add(surfOuter);

      const surfInner = new THREE.Mesh(new THREE.CylinderGeometry(surfR * 0.52, surfR * 0.52, 0.1, 16), ringInnerMat);
      surfInner.position.set(st.x, 0.09, st.z);
      surfInner.userData = { pickKind: 'station', pickId: st.id };
      this.surfaceEntranceGroup.add(surfInner);
    }

    // 地下发光地铁列车
    const trainMat = new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      emissive: new THREE.Color(line.color),
      emissiveIntensity: 0.95,
    });
    for (let i = 0; i < 2; i++) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.28, 1.3), trainMat);
      this.undergroundMetroGroup.add(mesh);
      this.trains.push({
        curve: curvePath,
        mesh,
        t: i * 0.5 + 0.1,
        dir: i % 2 === 0 ? 1 : -1,
      });
    }
  }

  private updateRoadColor(visual: RoadVisual): void {
    const { vcRatio, tier } = visual.item;
    visual.surfaceMat.color.set(this.getRoadSurfaceHex(vcRatio, tier));
    visual.strokeMat.color.set(this.isDark ? '#28364A' : PALETTE.roadStroke);
  }

  private refreshJunctionColors(): void {
    const op = this.isUnderground ? 0.26 : 1.0;
    for (const j of this.junctionMeshes) {
      const mat = j.mesh.material as THREE.MeshStandardMaterial;
      mat.color.set(this.getRoadSurfaceHex(j.vcRatio, j.tier));
      mat.opacity = op;
      mat.depthWrite = !this.isUnderground;
    }
  }

  public setUndergroundMode(underground: boolean): void {
    this.isUnderground = underground;
    this.undergroundMetroGroup.visible = underground;
    const roadOp = underground ? 0.26 : 1.0;
    for (const v of this.roads.values()) {
      v.surfaceMat.opacity = roadOp;
      v.surfaceMat.depthWrite = !underground;
      v.strokeMat.opacity = roadOp;
      v.strokeMat.depthWrite = !underground;
    }
    this.carMat.opacity = underground ? 0.22 : 1.0;
    this.carReturnMat.opacity = underground ? 0.22 : 1.0;
    this.centerLineMat.opacity = underground ? 0.12 : 0.65;
    this.refreshJunctionColors();
  }

  public setOverlay(overlay: OverlayMode): void {
    this.overlay = overlay;
    for (const v of this.roads.values()) this.updateRoadColor(v);
    this.refreshJunctionColors();
  }

  public setAtmosphere(isDark: boolean): void {
    this.isDark = isDark;
    this.carMat.color.set(isDark ? '#FFE699' : '#F4B45A');
    this.carReturnMat.color.set(isDark ? '#FFD08A' : '#E08E45');
    this.centerLineMat.color.set(isDark ? '#647996' : '#D4CFC4');
    for (const v of this.roads.values()) this.updateRoadColor(v);
    this.refreshJunctionColors();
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
      const activeRatio = Math.max(0.25, Math.min(1, v.item.flowRate * 1.15));
      const activeCount = Math.max(2, Math.round(v.particles.length * activeRatio));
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
          v.tunnelBoundsX !== undefined && pos.x > v.tunnelBoundsX[0] && pos.x < v.tunnelBoundsX[1];
        p.mesh.visible = allowedByFlow && allowedByQuality && !inTunnel;
        if (p.mesh.visible) {
          p.mesh.position.set(px, pos.y + 0.08, pz);
          p.mesh.lookAt(px + tan.x * p.dir, pos.y + 0.08, pz + tan.z * p.dir);
        }
      }
    }

    // 地铁列车沿折线往返运行
    for (const tr of this.trains) {
      tr.t += tr.dir * 0.085 * speedMult * dt;
      if (tr.t >= 0.99) {
        tr.t = 0.99;
        tr.dir = -1;
      } else if (tr.t <= 0.01) {
        tr.t = 0.01;
        tr.dir = 1;
      }
      const pos = tr.curve.getPointAt(tr.t);
      const tan = tr.curve.getTangentAt(tr.t);
      tr.mesh.position.set(pos.x, pos.y + 0.16, pos.z);
      tr.mesh.lookAt(pos.x + tan.x * tr.dir, pos.y + 0.16, pos.z + tan.z * tr.dir);
    }

    // 保留 quality 引用供后续扩展
    void this.quality;
  }
}
