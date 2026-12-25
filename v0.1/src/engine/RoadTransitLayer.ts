import * as THREE from 'three';
import { BALANCE, PALETTE } from '../config/balance';
import type { OverlayMode, QualityPreset, RoadSegmentRenderItem, TransitLineRenderItem } from '../types/world';

interface RoadVisual {
  item: RoadSegmentRenderItem;
  curve: THREE.CatmullRomCurve3;
  surfaceMat: THREE.MeshStandardMaterial;
  strokeMat: THREE.MeshStandardMaterial;
  tunnelBoundsX?: [number, number]; // 穿山隧道起止 X，用于隐藏隧道内车辆
  particles: Array<{ mesh: THREE.Mesh; t: number; speed: number }>;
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
  private carGeo = new THREE.BoxGeometry(0.24, 0.12, 0.42);

  constructor() {
    this.group.add(this.surfaceRoadGroup);
    this.group.add(this.surfaceEntranceGroup);
    this.group.add(this.undergroundMetroGroup);
    // 默认处于地上视图，隐藏地下地铁管线，避免穿楼穿路
    this.undergroundMetroGroup.visible = false;
  }

  public sync(roads: RoadSegmentRenderItem[], transitLines: TransitLineRenderItem[]): void {
    for (const r of roads) {
      const existing = this.roads.get(r.id);
      if (existing) {
        existing.item = r;
        this.updateRoadColor(existing);
      } else {
        this.buildRoad(r);
      }
    }

    if (!this.builtTransit && transitLines.length > 0) {
      this.builtTransit = true;
      for (const line of transitLines) {
        this.buildTransitLine(line);
      }
    }
  }

  private buildRoad(r: RoadSegmentRenderItem): void {
    const vecs = r.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
    const width = r.tier === 'expressway' ? 1.15 : r.tier === 'arterial' ? 0.92 : 0.56;

    // 外描边底带（高德地图质感）
    const strokeGeo = this.createRibbonGeometry(curve, width + 0.16, 48, -0.008);
    const strokeMat = new THREE.MeshStandardMaterial({
      color: PALETTE.roadStroke,
      roughness: 0.9,
      transparent: true,
      opacity: 1.0,
    });
    const strokeMesh = new THREE.Mesh(strokeGeo, strokeMat);
    strokeMesh.receiveShadow = true;
    this.surfaceRoadGroup.add(strokeMesh);

    // 主路面
    const surfaceGeo = this.createRibbonGeometry(curve, width, 48, 0.0);
    const surfaceMat = new THREE.MeshStandardMaterial({
      color: r.tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial,
      roughness: 0.85,
      transparent: true,
      opacity: 1.0,
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.receiveShadow = true;
    surfaceMesh.castShadow = r.isBridge || r.tier === 'expressway';
    surfaceMesh.userData = { pickKind: 'road', pickId: r.id };
    this.surfaceRoadGroup.add(surfaceMesh);

    // 桥墩（严格低于桥面 0.08，绝不穿出路面）
    if (r.isBridge || r.tier === 'expressway') {
      const pierMat = new THREE.MeshStandardMaterial({ color: '#D8D3C8', roughness: 0.9 });
      for (let i = 1; i < 6; i++) {
        const pt = curve.getPoint(i / 6);
        if (pt.y > 0.3) {
          const pierH = pt.y - 0.08;
          const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.17, pierH, 8), pierMat);
          pier.position.set(pt.x, pierH / 2, pt.z);
          pier.castShadow = true;
          this.surfaceRoadGroup.add(pier);
        }
      }
    }

    // 穿山隧道洞口（为松林穿山段添加精致的极简白模拱形洞门与深色洞腔）
    let tunnelBoundsX: [number, number] | undefined;
    if (r.isTunnel) {
      tunnelBoundsX = [5.8, 20.2];
      this.buildTunnelPortal(5.8, 0.25, -10, -Math.PI / 2);
      this.buildTunnelPortal(20.2, 0.25, -10, Math.PI / 2);
    }

    // 流动微光车流粒子
    const particleCount = r.tier === 'local' ? 4 : 10;
    const particles: RoadVisual['particles'] = [];
    for (let i = 0; i < particleCount; i++) {
      const mesh = new THREE.Mesh(this.carGeo, this.carMat);
      this.surfaceRoadGroup.add(mesh);
      particles.push({
        mesh,
        t: i / particleCount,
        speed: (r.tier === 'expressway' ? 0.08 : 0.055) * (0.85 + (i % 3) * 0.12),
      });
    }

    const visual: RoadVisual = { item: r, curve, surfaceMat, strokeMat, tunnelBoundsX, particles };
    this.updateRoadColor(visual);
    this.roads.set(r.id, visual);
  }

  private buildTunnelPortal(x: number, y: number, z: number, rotY: number): void {
    const portal = new THREE.Group();
    const concreteMat = new THREE.MeshStandardMaterial({ color: '#E8E4DB', roughness: 0.85 });
    const voidMat = new THREE.MeshBasicMaterial({ color: '#1B222C' });

    // 外框挡土墙与拱顶
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.05, 0.45), concreteMat);
    frame.position.set(0, 0.52, 0);
    frame.castShadow = true;
    frame.receiveShadow = true;
    portal.add(frame);

    // 深色隧道洞腔
    const hole = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.68, 0.5), voidMat);
    hole.position.set(0, 0.34, 0.02);
    portal.add(hole);

    portal.position.set(x, y, z);
    portal.rotation.y = rotY;
    this.surfaceRoadGroup.add(portal);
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
    if (vcRatio >= BALANCE.sim.vcSevereThreshold) {
      visual.surfaceMat.color.set(PALETTE.trafficCongested);
    } else if (vcRatio >= BALANCE.sim.vcWarningThreshold) {
      visual.surfaceMat.color.set(PALETTE.trafficWarn);
    } else if (this.overlay === 'traffic') {
      visual.surfaceMat.color.set('#9AC8B3');
    } else if (this.isDark) {
      visual.surfaceMat.color.set(tier === 'local' ? '#36465E' : '#465A78');
      visual.strokeMat.color.set('#28364A');
    } else {
      visual.surfaceMat.color.set(tier === 'local' ? PALETTE.roadLocal : PALETTE.roadArterial);
      visual.strokeMat.color.set(PALETTE.roadStroke);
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
  }

  public setOverlay(overlay: OverlayMode): void {
    this.overlay = overlay;
    for (const v of this.roads.values()) this.updateRoadColor(v);
  }

  public setAtmosphere(isDark: boolean): void {
    this.isDark = isDark;
    this.carMat.color.set(isDark ? '#FFE699' : '#F4B45A');
    for (const v of this.roads.values()) this.updateRoadColor(v);
    if (this.isUnderground) this.setUndergroundMode(true);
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

    // 车流微光粒子
    for (const v of this.roads.values()) {
      const slowDown = 1 / Math.max(1, v.item.delayFactor);
      for (let idx = 0; idx < v.particles.length; idx++) {
        const p = v.particles[idx];
        const allowedByQuality = this.quality === 'high' || idx % 2 === 0;
        p.t = (p.t + p.speed * slowDown * speedMult * dt) % 1;
        const pos = v.curve.getPoint(p.t);
        const tan = v.curve.getTangent(p.t);
        const inTunnel =
          v.tunnelBoundsX !== undefined && pos.x > v.tunnelBoundsX[0] && pos.x < v.tunnelBoundsX[1];
        p.mesh.visible = allowedByQuality && !inTunnel;
        if (p.mesh.visible) {
          p.mesh.position.set(pos.x, pos.y + 0.1, pos.z);
          p.mesh.lookAt(pos.x + tan.x, pos.y + 0.1, pos.z + tan.z);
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
