import * as THREE from 'three';
import { ATMOSPHERE_CONFIGS, BALANCE } from '../config/balance';
import { computeWalkIsochrone, projectPointToCurve, sampleQuadBezier } from '../sim/curveMath';
import { worldToGrid } from '../sim/TerrainGenerator';
import type {
  AtmospherePreset,
  InspectorData,
  OverlayMode,
  QualityPreset,
  RenderSnapshot,
  SimSpeed,
  ToolMode,
  ViewMode,
} from '../types/world';
import { BuildingLayer } from './BuildingLayer';
import { CameraRig } from './CameraRig';
import { RoadTransitLayer } from './RoadTransitLayer';
import { TerrainLayer } from './TerrainLayer';

/**
 * 原生 Three.js 主渲染引擎（v0.2 增强版）：
 * - 支持真实地面射线交互：一笔磁吸修路预览、拖拽划片区矩形预览、点选拆除与诊断
 */
export class SceneRenderer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  public readonly cameraRig: CameraRig;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private cityWarmLights: THREE.PointLight[] = [];

  private terrainLayer: TerrainLayer;
  private buildingLayer: BuildingLayer;
  private roadTransitLayer: RoadTransitLayer;

  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private rafId: number | null = null;
  private lastTime = performance.now();
  private simSpeed: SimSpeed = 1;
  private activeTool: ToolMode = 'select';
  private latestSnapshot: RenderSnapshot | null = null;

  // 实时绘制虚影（v0.3 三点直/曲线一体修路预览 + 划片区矩形框 + 步行等时圈）
  private previewGroup = new THREE.Group();
  private roadPreviewGroup = new THREE.Group();
  private roadPreviewMesh: THREE.Mesh | null = null;
  private roadStartMarker: THREE.Mesh;
  private roadCtrlMarker: THREE.Mesh;
  private roadStep: 0 | 1 | 2 = 0;
  private roadP0: [number, number] | null = null;
  private roadP1: [number, number] | null = null;
  private roadDragOrigin: [number, number] | null = null;
  private roadDragDownScreen: { x: number; y: number } | null = null;
  private roadDragging = false;

  private districtPreviewMesh: THREE.Mesh;
  private dragStartWorld: [number, number] | null = null;
  private toolDownScreen: { x: number; y: number } | null = null;

  // 受河流/地形阻断的实时步行等时圈（地铁/公交放站预览）+ 公交道路磁吸锚点
  private isochroneMesh: THREE.InstancedMesh;
  private busSnapMarker: THREE.Mesh;
  private lastIsoCellKey = '';
  private isoDummy = new THREE.Object3D();

  // PPT / 图片裁剪式片区 8 手柄直接拖拽调整控件
  private transformGroup = new THREE.Group();
  private transformFillMesh: THREE.Mesh;
  private transformBorderLine: THREE.LineLoop;
  private transformHandles: Array<{ key: string; mesh: THREE.Mesh }> = [];
  private transformDistrictId: string | null = null;
  private transformInitialBounds: [number, number, number, number] | null = null;
  private transformBounds: [number, number, number, number] | null = null;
  private transformDragMode: string | null = null; // 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
  private transformDragOrigin: [number, number] | null = null;
  private transformBoundsAtDragStart: [number, number, number, number] | null = null;

  private onPickCallback?: (kind: InspectorData['kind'], id: string) => void;
  private onPickEmptyCallback?: () => void;
  private onBuildRoadCallback?: (from: [number, number], to: [number, number], controlPoint?: [number, number]) => void;
  private onBrushDistrictCallback?: (cells: number[]) => void;
  private onDemolishCallback?: (x: number, z: number) => void;
  private onDeleteTransitLineCallback?: (lineId: string) => void;
  private onTransformDistrictCallback?: (districtId: string) => void;
  private onCommitTransformCallback?: () => void;
  private onPlaceTransitStationCallback?: (mode: 'metro' | 'bus', x: number, z: number) => void;

  constructor(container: HTMLElement) {
    this.container = container;
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.cameraRig = new CameraRig(this.renderer.domElement, width / Math.max(1, height));
    this.cameraRig.setOnClick(this.handleClick);

    this.hemiLight = new THREE.HemisphereLight('#F5F7FA', '#E5E0D6', 0.9);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#FFFFFF', 1.3);
    this.sunLight.position.set(36, 72, 32);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 180;
    const d = 36;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    const lightSpots: Array<[number, number, number, string]> = [
      [2, 9, -2, '#FFD28E'],
      [-13, 7, -2, '#FFE0AE'],
      [12, 8, -14, '#B9DCFF'],
      [13, 6, 5, '#FFCC80'],
    ];
    for (const [lx, ly, lz, color] of lightSpots) {
      const pl = new THREE.PointLight(color, 0, 34, 1.5);
      pl.position.set(lx, ly, lz);
      this.scene.add(pl);
      this.cityWarmLights.push(pl);
    }

    this.terrainLayer = new TerrainLayer();
    this.buildingLayer = new BuildingLayer();
    this.roadTransitLayer = new RoadTransitLayer();

    this.scene.add(this.terrainLayer.group);
    this.scene.add(this.roadTransitLayer.group);
    this.scene.add(this.buildingLayer.group);

    // 初始化实时虚影预览（三点直/曲线一体修路端点标记 + 实时曲线虚影 + 划区框 + 步行等时圈）
    this.roadStartMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.42, 0.14, 18),
      new THREE.MeshBasicMaterial({ color: '#0284C7', transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.roadStartMarker.renderOrder = 920;
    this.roadStartMarker.visible = false;
    this.previewGroup.add(this.roadStartMarker);

    this.roadCtrlMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.54, 0.14, 0.54),
      new THREE.MeshBasicMaterial({ color: '#F59E0B', transparent: true, opacity: 0.92, depthTest: false }),
    );
    this.roadCtrlMarker.rotation.y = Math.PI / 4;
    this.roadCtrlMarker.renderOrder = 925;
    this.roadCtrlMarker.visible = false;
    this.previewGroup.add(this.roadCtrlMarker);

    this.previewGroup.add(this.roadPreviewGroup);

    const distGeo = new THREE.PlaneGeometry(1, 1);
    distGeo.rotateX(-Math.PI / 2);
    this.districtPreviewMesh = new THREE.Mesh(
      distGeo,
      new THREE.MeshBasicMaterial({ color: '#14B8A6', transparent: true, opacity: 0.32, side: THREE.DoubleSide }),
    );
    this.districtPreviewMesh.position.y = 0.08;
    this.districtPreviewMesh.visible = false;
    this.previewGroup.add(this.districtPreviewMesh);

    const isoGeo = new THREE.PlaneGeometry(0.96, 0.96);
    isoGeo.rotateX(-Math.PI / 2);
    this.isochroneMesh = new THREE.InstancedMesh(
      isoGeo,
      new THREE.MeshBasicMaterial({
        color: '#0EA5E9',
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      625,
    );
    this.isochroneMesh.frustumCulled = false;
    this.isochroneMesh.count = 0;
    this.isochroneMesh.renderOrder = 4;
    this.isochroneMesh.visible = false;
    this.previewGroup.add(this.isochroneMesh);

    this.busSnapMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.24, 0.56),
      new THREE.MeshBasicMaterial({ color: '#0D9488', transparent: true, opacity: 0.92, depthTest: false }),
    );
    this.busSnapMarker.renderOrder = 930;
    this.busSnapMarker.visible = false;
    this.previewGroup.add(this.busSnapMarker);

    this.scene.add(this.previewGroup);

    // 初始化 PPT / 图片裁剪式 8 手柄边界框（depthTest=false + 高 renderOrder，确保任何高楼都绝不遮挡操作点）
    const tfFillGeo = new THREE.PlaneGeometry(1, 1);
    tfFillGeo.rotateX(-Math.PI / 2);
    this.transformFillMesh = new THREE.Mesh(
      tfFillGeo,
      new THREE.MeshBasicMaterial({
        color: '#0284C7',
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.transformFillMesh.position.y = 0.16;
    this.transformFillMesh.renderOrder = 900;
    this.transformGroup.add(this.transformFillMesh);

    const borderPts = [
      new THREE.Vector3(-0.5, 0.2, -0.5),
      new THREE.Vector3(0.5, 0.2, -0.5),
      new THREE.Vector3(0.5, 0.2, 0.5),
      new THREE.Vector3(-0.5, 0.2, 0.5),
    ];
    this.transformBorderLine = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(borderPts),
      new THREE.LineBasicMaterial({
        color: '#0284C7',
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.transformBorderLine.renderOrder = 950;
    this.transformGroup.add(this.transformBorderLine);

    const handleKeys = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    const handleOuterGeo = new THREE.BoxGeometry(0.42, 0.06, 0.42);
    const handleInnerGeo = new THREE.BoxGeometry(0.26, 0.08, 0.26);
    const handleOuterMat = new THREE.MeshBasicMaterial({
      color: '#0284C7',
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
    });
    const handleInnerMat = new THREE.MeshBasicMaterial({
      color: '#FFFFFF',
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
    });
    for (const key of handleKeys) {
      const outer = new THREE.Mesh(handleOuterGeo, handleOuterMat);
      outer.renderOrder = 990;
      const inner = new THREE.Mesh(handleInnerGeo, handleInnerMat);
      inner.renderOrder = 995;
      outer.add(inner);
      outer.position.y = 0.26;
      outer.userData = { transformHandle: key };
      this.transformGroup.add(outer);
      this.transformHandles.push({ key, mesh: outer });
    }
    this.transformGroup.visible = false;
    this.scene.add(this.transformGroup);

    this.setAtmosphere('noon');
    this.bindToolEvents();
    window.addEventListener('resize', this.handleResize);
    this.loop();
  }

  public setCallbacks(cbs: {
    onPick: (kind: InspectorData['kind'], id: string) => void;
    onPickEmpty: () => void;
    onBuildRoad: (from: [number, number], to: [number, number], controlPoint?: [number, number]) => void;
    onBrushDistrict: (cells: number[]) => void;
    onDemolish: (x: number, z: number) => void;
    onDeleteTransitLine: (lineId: string) => void;
    onTransformDistrict: (districtId: string) => void;
    onCommitTransform: () => void;
    onPlaceTransitStation: (mode: 'metro' | 'bus', x: number, z: number) => void;
  }): void {
    this.onPickCallback = cbs.onPick;
    this.onPickEmptyCallback = cbs.onPickEmpty;
    this.onBuildRoadCallback = cbs.onBuildRoad;
    this.onBrushDistrictCallback = cbs.onBrushDistrict;
    this.onDemolishCallback = cbs.onDemolish;
    this.onDeleteTransitLineCallback = cbs.onDeleteTransitLine;
    this.onTransformDistrictCallback = cbs.onTransformDistrict;
    this.onCommitTransformCallback = cbs.onCommitTransform;
    this.onPlaceTransitStationCallback = cbs.onPlaceTransitStation;
  }

  public cancelRoadDraft(): void {
    this.roadStep = 0;
    this.roadP0 = null;
    this.roadP1 = null;
    this.roadDragOrigin = null;
    this.roadDragDownScreen = null;
    this.roadDragging = false;
    this.roadStartMarker.visible = false;
    this.roadCtrlMarker.visible = false;
    this.clearRoadPreviewMesh();
  }

  private clearRoadPreviewMesh(): void {
    if (this.roadPreviewMesh) {
      this.roadPreviewGroup.remove(this.roadPreviewMesh);
      this.roadPreviewMesh.geometry.dispose();
      (this.roadPreviewMesh.material as THREE.Material).dispose();
      this.roadPreviewMesh = null;
    }
  }

  private renderRoadPreview(
    p0: [number, number],
    p1: [number, number] | undefined,
    p2: [number, number],
    isCurved: boolean,
  ): void {
    this.clearRoadPreviewMesh();
    const pts2 = sampleQuadBezier(p0, p1, p2, isCurved ? 20 : 4);
    if (pts2.length < 2) return;
    const vecs = pts2.map(([x, z]) => new THREE.Vector3(x, 0.28, z));
    const curve = new THREE.CatmullRomCurve3(vecs);
    const tubeGeo = new THREE.TubeGeometry(curve, isCurved ? 28 : 8, 0.36, 6, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: isCurved ? '#10B981' : '#0EA5E9',
      transparent: true,
      opacity: 0.72,
    });
    this.roadPreviewMesh = new THREE.Mesh(tubeGeo, tubeMat);
    this.roadPreviewGroup.add(this.roadPreviewMesh);
  }

  public setActiveTool(tool: ToolMode): void {
    this.activeTool = tool;
    this.dragStartWorld = null;
    this.cancelRoadDraft();
    this.districtPreviewMesh.visible = false;
    this.isochroneMesh.visible = false;
    this.busSnapMarker.visible = false;
    this.lastIsoCellKey = '';
    // 修路（支持长按拖动起点→拐点）、划片区与 8 手柄调整锁定左键拖拽，避免拉线时误平移视口
    this.cameraRig.setLeftDragLocked(
      tool === 'road' || tool === 'district' || this.transformDistrictId !== null,
    );
  }

  public setTransformingDistrict(districtId: string | null): void {
    this.transformDistrictId = districtId;
    this.transformDragMode = null;
    if (!districtId || !this.latestSnapshot) {
      this.transformGroup.visible = false;
      this.transformBounds = null;
      this.transformInitialBounds = null;
      this.cameraRig.setLeftDragLocked(this.activeTool === 'road' || this.activeTool === 'district');
      return;
    }
    const d = this.latestSnapshot.districts.find((item) => item.id === districtId);
    if (!d) return;
    this.transformInitialBounds = [...d.bounds];
    this.transformBounds = [...d.bounds];
    this.transformGroup.visible = true;
    this.updateTransformGizmoVisual();
    this.cameraRig.setLeftDragLocked(true);
  }

  public getPendingTransform(): {
    districtId: string;
    bounds: [number, number, number, number];
    moveOffset?: [number, number];
  } | null {
    if (!this.transformDistrictId || !this.transformBounds || !this.transformInitialBounds) return null;
    const [ix0, iz0, ix1, iz1] = this.transformInitialBounds;
    const [x0, z0, x1, z1] = this.transformBounds;
    const sameSize = Math.abs((x1 - x0) - (ix1 - ix0)) < 0.05 && Math.abs((z1 - z0) - (iz1 - iz0)) < 0.05;
    const dx = x0 - ix0;
    const dz = z0 - iz0;
    return {
      districtId: this.transformDistrictId,
      bounds: [...this.transformBounds],
      moveOffset: sameSize && (Math.abs(dx) > 0.05 || Math.abs(dz) > 0.05) ? [dx, dz] : undefined,
    };
  }

  private updateTransformGizmoVisual(): void {
    if (!this.transformBounds) return;
    const [minX, minZ, maxX, maxZ] = this.transformBounds;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const w = Math.max(2, maxX - minX);
    const d = Math.max(2, maxZ - minZ);

    this.transformFillMesh.scale.set(w, 1, d);
    this.transformFillMesh.position.set(cx, 0.16, cz);

    this.transformBorderLine.scale.set(w, 1, d);
    this.transformBorderLine.position.set(cx, 0, cz);

    const posMap: Record<string, [number, number]> = {
      nw: [minX, minZ],
      n: [cx, minZ],
      ne: [maxX, minZ],
      e: [maxX, cz],
      se: [maxX, maxZ],
      s: [cx, maxZ],
      sw: [minX, maxZ],
      w: [minX, cz],
    };
    for (const h of this.transformHandles) {
      const [hx, hz] = posMap[h.key];
      h.mesh.position.set(hx, 0.26, hz);
    }
  }

  public syncSnapshot(snapshot: RenderSnapshot): void {
    this.latestSnapshot = snapshot;
    this.terrainLayer.syncTerrain(snapshot.terrain);
    this.terrainLayer.syncDistricts(snapshot.districts, snapshot.mapSize, snapshot.terrain);
    this.buildingLayer.syncBuildings(snapshot.buildings);
    this.roadTransitLayer.sync(snapshot.roads, snapshot.transitLines, snapshot.roadNodes, snapshot.terrain);
  }

  public setViewMode(mode: ViewMode): void {
    this.cameraRig.setViewMode(mode);
  }

  public setUndergroundMode(underground: boolean): void {
    this.terrainLayer.setUndergroundMode(underground);
    this.buildingLayer.setUndergroundMode(underground);
    this.roadTransitLayer.setUndergroundMode(underground);
  }

  public setSimSpeed(speed: SimSpeed): void {
    this.simSpeed = speed;
  }

  public setOverlay(overlay: OverlayMode): void {
    this.terrainLayer.applyOverlay(overlay);
    this.roadTransitLayer.setOverlay(overlay);
  }

  public setShowBusRoutes(show: boolean): void {
    this.roadTransitLayer.setShowBusRoutes(show);
  }

  public setAtmosphere(preset: AtmospherePreset): void {
    const cfg = ATMOSPHERE_CONFIGS[preset];
    this.scene.background = new THREE.Color(cfg.bgHex);
    this.scene.fog = new THREE.Fog(cfg.fogHex, 95, 195);

    this.sunLight.color.set(cfg.sunColor);
    this.sunLight.intensity = cfg.sunIntensity;
    this.sunLight.position.set(...cfg.sunPosition);

    this.hemiLight.color.set(cfg.hemiSky);
    this.hemiLight.groundColor.set(cfg.hemiGround);
    this.hemiLight.intensity = cfg.hemiIntensity;

    const warmIntensity = preset === 'night' ? 18 : preset === 'dusk' ? 6 : 0;
    for (const pl of this.cityWarmLights) pl.intensity = warmIntensity;

    this.terrainLayer.setAtmosphere(cfg.isDark);
    this.buildingLayer.setAtmosphere(cfg.isDark, cfg.emissiveBoost);
    this.roadTransitLayer.setAtmosphere(cfg.isDark);
  }

  public setQuality(quality: QualityPreset): void {
    this.renderer.shadowMap.enabled = quality === 'high';
    this.sunLight.castShadow = quality === 'high';
    this.renderer.setPixelRatio(quality === 'high' ? Math.min(window.devicePixelRatio, 2) : 1);
    this.roadTransitLayer.setQuality(quality);
  }

  private getGroundHit(clientX: number, clientY: number): [number, number] | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraRig.camera);
    const out = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, out)) return null;
    return [out.x, out.z];
  }

  /** 吸附已有路口节点或已有道路中段垂足（自动连通丁字路口） */
  private snapToRoadNetwork(raw: [number, number]): [number, number] | null {
    if (!this.latestSnapshot) return null;
    let best: [number, number] | null = null;
    let bestDist = 2.0;

    for (const n of this.latestSnapshot.roadNodes) {
      const d = Math.hypot(n.x - raw[0], n.z - raw[1]);
      if (d < bestDist) {
        bestDist = d;
        best = [n.x, n.z];
      }
    }
    if (best) return best;

    for (const r of this.latestSnapshot.roads) {
      if (r.points.length < 2) continue;
      const a = r.points[0];
      const b = r.points[r.points.length - 1];
      const proj = projectPointToCurve(raw[0], raw[1], [a[0], a[2]], r.controlPoint, [b[0], b[2]], 14);
      if (proj.t > 0.05 && proj.t < 0.95 && proj.dist < bestDist) {
        bestDist = proj.dist;
        best = proj.point;
      }
    }
    return best;
  }

  /** 智能吸附已有路口/道路中段或 0°/45°/90° 角度 */
  private snapRoadEnd(start: [number, number], raw: [number, number]): [number, number] {
    const snappedNet = this.snapToRoadNetwork(raw);
    if (snappedNet) return snappedNet;

    const dx = raw[0] - start[0];
    const dz = raw[1] - start[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return raw;
    const angle = Math.atan2(dz, dx);
    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const cand: [number, number] = [start[0] + Math.cos(snapped) * len, start[1] + Math.sin(snapped) * len];
    // 角度吸附后的末端如果刚好靠近另一条道路，再次自动吸上
    return this.snapToRoadNetwork(cand) ?? cand;
  }

  private onToolPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || e.altKey) return;

    // 优先处理 PPT / 图片裁剪式片区边界 8 手柄拖拽
    if (this.transformDistrictId && this.transformBounds) {
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;

      // 1. 先判断是否点中 8 个小正方形缩放手柄之一
      for (const h of this.transformHandles) {
        if (Math.hypot(h.mesh.position.x - hit[0], h.mesh.position.z - hit[1]) < 0.95) {
          this.transformDragMode = h.key;
          this.transformDragOrigin = hit;
          this.transformBoundsAtDragStart = [...this.transformBounds];
          return;
        }
      }

      // 2. 否则判断是否点在框体内部 → 整体拖拽平移
      const [minX, minZ, maxX, maxZ] = this.transformBounds;
      if (hit[0] >= minX && hit[0] <= maxX && hit[1] >= minZ && hit[1] <= maxZ) {
        this.transformDragMode = 'move';
        this.transformDragOrigin = hit;
        this.transformBoundsAtDragStart = [...this.transformBounds];
        return;
      }
      // 3. 点击蓝框外空白处 → 直接完成并提交片区调整
      this.onCommitTransformCallback?.();
      return;
    }

    if (this.activeTool === 'road') {
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;
      this.roadDragDownScreen = { x: e.clientX, y: e.clientY };
      this.roadDragOrigin = this.roadStep === 0 ? (this.snapToRoadNetwork(hit) ?? hit) : null;
      this.roadDragging = false;
      return;
    }

    if (this.activeTool !== 'district') return;
    const hit = this.getGroundHit(e.clientX, e.clientY);
    if (!hit) return;
    this.toolDownScreen = { x: e.clientX, y: e.clientY };
    this.dragStartWorld = hit;
  };

  private onToolPointerMove = (e: PointerEvent) => {
    if (this.transformDragMode && this.transformDragOrigin && this.transformBoundsAtDragStart) {
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;
      const dx = Math.round(hit[0] - this.transformDragOrigin[0]);
      const dz = Math.round(hit[1] - this.transformDragOrigin[1]);
      let [minX, minZ, maxX, maxZ] = this.transformBoundsAtDragStart;
      const mode = this.transformDragMode;
      const minSpan = 3;

      if (mode === 'move') {
        minX += dx;
        maxX += dx;
        minZ += dz;
        maxZ += dz;
      } else {
        if (mode.includes('w')) minX = Math.min(maxX - minSpan, minX + dx);
        if (mode.includes('e')) maxX = Math.max(minX + minSpan, maxX + dx);
        if (mode.includes('n')) minZ = Math.min(maxZ - minSpan, minZ + dz);
        if (mode.includes('s')) maxZ = Math.max(minZ + minSpan, maxZ + dz);
      }

      this.transformBounds = [minX, minZ, maxX, maxZ];
      this.updateTransformGizmoVisual();
      return;
    }

    const hit = this.getGroundHit(e.clientX, e.clientY);
    if (!hit) return;

    // 1. 三点直/曲线一体修路实时预览（支持长按拖动起点→拐点，也支持分步点选）
    if (this.activeTool === 'road') {
      if (this.roadStep === 0 && this.roadDragOrigin && this.roadDragDownScreen) {
        const dragPx = Math.hypot(
          e.clientX - this.roadDragDownScreen.x,
          e.clientY - this.roadDragDownScreen.y,
        );
        if (dragPx >= 7) {
          this.roadDragging = true;
          this.roadP0 = this.roadDragOrigin;
          this.roadStartMarker.position.set(this.roadP0[0], 0.3, this.roadP0[1]);
          this.roadStartMarker.visible = true;
          const cand = this.snapRoadEnd(this.roadP0, hit);
          if (Math.hypot(cand[0] - this.roadP0[0], cand[1] - this.roadP0[1]) >= 0.8) {
            this.renderRoadPreview(this.roadP0, undefined, cand, false);
          } else {
            this.clearRoadPreviewMesh();
          }
        }
        return;
      }
      if (this.roadStep === 1 && this.roadP0) {
        const cand = this.snapRoadEnd(this.roadP0, hit);
        if (Math.hypot(cand[0] - this.roadP0[0], cand[1] - this.roadP0[1]) >= 0.8) {
          this.renderRoadPreview(this.roadP0, undefined, cand, false);
        } else {
          this.clearRoadPreviewMesh();
        }
      } else if (this.roadStep === 2 && this.roadP0 && this.roadP1) {
        const nearCtrl = Math.hypot(hit[0] - this.roadP1[0], hit[1] - this.roadP1[1]) < 0.95;
        if (nearCtrl) {
          this.renderRoadPreview(this.roadP0, undefined, this.roadP1, false);
        } else {
          const end = this.snapToRoadNetwork(hit) ?? hit;
          this.renderRoadPreview(this.roadP0, this.roadP1, end, true);
        }
      }
      return;
    }

    // 2. 地铁 / 公交实时步行等时圈预览（公交模式严格磁吸至道路并显示吸附预览块）
    if ((this.activeTool === 'metro' || this.activeTool === 'bus') && this.latestSnapshot) {
      let targetPt: [number, number] | null = hit;
      if (this.activeTool === 'bus') {
        targetPt = this.snapToRoadNetwork(hit);
        if (!targetPt) {
          this.busSnapMarker.visible = false;
          this.isochroneMesh.visible = false;
          this.lastIsoCellKey = '';
          return;
        }
        this.busSnapMarker.position.set(targetPt[0], 0.26, targetPt[1]);
        this.busSnapMarker.visible = true;
      } else {
        this.busSnapMarker.visible = false;
      }

      const [gx, gz] = worldToGrid(targetPt[0], targetPt[1], this.latestSnapshot.mapSize);
      const key = `${this.activeTool}:${gx},${gz}`;
      if (key !== this.lastIsoCellKey) {
        this.lastIsoCellKey = key;
        const maxCost =
          this.activeTool === 'metro' ? BALANCE.sim.walkAccessRadiusMetro : BALANCE.sim.walkAccessRadiusBus;
        const cells = computeWalkIsochrone(
          targetPt[0],
          targetPt[1],
          maxCost,
          this.latestSnapshot.terrain,
          this.latestSnapshot.roads,
          this.latestSnapshot.roadNodes,
        );
        const count = Math.min(625, cells.length);
        this.isochroneMesh.count = count;
        const mat = this.isochroneMesh.material as THREE.MeshBasicMaterial;
        mat.color.set(this.activeTool === 'metro' ? '#0EA5E9' : '#0D9488');
        for (let i = 0; i < count; i++) {
          this.isoDummy.position.set(cells[i].wx, cells[i].y, cells[i].wz);
          this.isoDummy.scale.set(1, 1, 1);
          this.isoDummy.updateMatrix();
          this.isochroneMesh.setMatrixAt(i, this.isoDummy.matrix);
        }
        this.isochroneMesh.instanceMatrix.needsUpdate = true;
        this.isochroneMesh.visible = count > 0;
      }
      return;
    }

    if (!this.dragStartWorld) return;
    if (this.activeTool === 'district') {
      const minX = Math.min(this.dragStartWorld[0], hit[0]);
      const maxX = Math.max(this.dragStartWorld[0], hit[0]);
      const minZ = Math.min(this.dragStartWorld[1], hit[1]);
      const maxZ = Math.max(this.dragStartWorld[1], hit[1]);
      const w = Math.max(0.5, maxX - minX);
      const d = Math.max(0.5, maxZ - minZ);
      this.districtPreviewMesh.visible = true;
      this.districtPreviewMesh.scale.set(w, 1, d);
      this.districtPreviewMesh.position.set((minX + maxX) / 2, 0.14, (minZ + maxZ) / 2);
    }
  };

  private onToolPointerUp = (e: PointerEvent) => {
    if (this.transformDragMode) {
      this.transformDragMode = null;
      this.transformDragOrigin = null;
      this.transformBoundsAtDragStart = null;
      return;
    }

    // 修路模式统一收口（同时支持长按拖动起点→拐点 + 短按 1/2/3 步点选，不再依赖 CameraRig.onClick）
    if (this.activeTool === 'road' && this.roadDragDownScreen && e.button === 0) {
      const wasDragging = this.roadDragging;
      const dragOrigin = this.roadDragOrigin;
      const dragPx = Math.hypot(
        e.clientX - this.roadDragDownScreen.x,
        e.clientY - this.roadDragDownScreen.y,
      );
      this.roadDragOrigin = null;
      this.roadDragDownScreen = null;
      this.roadDragging = false;

      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;

      // 情况 A：长按拖动松手 → 按下点为第1点，松手点为第2点（拐点），直接进入第3步
      if (this.roadStep === 0 && wasDragging && dragOrigin) {
        const p1 = this.snapRoadEnd(dragOrigin, hit);
        if (Math.hypot(p1[0] - dragOrigin[0], p1[1] - dragOrigin[1]) >= 1.0) {
          this.roadP0 = dragOrigin;
          this.roadP1 = p1;
          this.roadStep = 2;
          this.roadStartMarker.position.set(dragOrigin[0], 0.3, dragOrigin[1]);
          this.roadStartMarker.visible = true;
          this.roadCtrlMarker.position.set(p1[0], 0.32, p1[1]);
          this.roadCtrlMarker.visible = true;
          this.renderRoadPreview(dragOrigin, undefined, p1, false);
        } else {
          this.cancelRoadDraft();
        }
        return;
      }

      // 情况 B：短按点击（< 7px）→ 依次执行 第1点起点 → 第2点拐点 → 第3点成直线/曲线
      if (dragPx < 7) {
        if (this.roadStep === 0) {
          this.roadP0 = this.snapToRoadNetwork(hit) ?? hit;
          this.roadStep = 1;
          this.roadStartMarker.position.set(this.roadP0[0], 0.3, this.roadP0[1]);
          this.roadStartMarker.visible = true;
          this.roadCtrlMarker.visible = false;
        } else if (this.roadStep === 1 && this.roadP0) {
          const p1 = this.snapRoadEnd(this.roadP0, hit);
          if (Math.hypot(p1[0] - this.roadP0[0], p1[1] - this.roadP0[1]) < 1.0) {
            this.cancelRoadDraft();
            return;
          }
          this.roadP1 = p1;
          this.roadStep = 2;
          this.roadCtrlMarker.position.set(p1[0], 0.32, p1[1]);
          this.roadCtrlMarker.visible = true;
          this.renderRoadPreview(this.roadP0, undefined, p1, false);
        } else if (this.roadStep === 2 && this.roadP0 && this.roadP1) {
          const nearCtrl = Math.hypot(hit[0] - this.roadP1[0], hit[1] - this.roadP1[1]) < 0.95;
          if (nearCtrl) {
            this.onBuildRoadCallback?.(this.roadP0, this.roadP1, undefined);
          } else {
            const p2 = this.snapToRoadNetwork(hit) ?? hit;
            if (Math.hypot(p2[0] - this.roadP0[0], p2[1] - this.roadP0[1]) >= 1.2) {
              this.onBuildRoadCallback?.(this.roadP0, p2, this.roadP1);
            }
          }
          this.cancelRoadDraft();
        }
      }
      return;
    }

    if (!this.dragStartWorld || e.button !== 0) return;

    const screenDist = this.toolDownScreen
      ? Math.hypot(e.clientX - this.toolDownScreen.x, e.clientY - this.toolDownScreen.y)
      : 999;
    this.toolDownScreen = null;

    const hit = this.getGroundHit(e.clientX, e.clientY);
    const start = this.dragStartWorld;
    this.dragStartWorld = null;
    this.districtPreviewMesh.visible = false;

    if (screenDist < 6) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.pickAtNdc(ndcX, ndcY);
      return;
    }

    if (!hit) return;

    if (this.activeTool === 'district' && this.latestSnapshot) {
      const mapSize = this.latestSnapshot.mapSize;
      const minX = Math.min(start[0], hit[0]);
      const maxX = Math.max(start[0], hit[0]);
      const minZ = Math.min(start[1], hit[1]);
      const maxZ = Math.max(start[1], hit[1]);
      const [gx0, gz0] = worldToGrid(minX, minZ, mapSize);
      const [gx1, gz1] = worldToGrid(maxX, maxZ, mapSize);
      const cells: number[] = [];
      for (let gz = Math.max(0, gz0); gz <= Math.min(mapSize - 1, gz1); gz++) {
        for (let gx = Math.max(0, gx0); gx <= Math.min(mapSize - 1, gx1); gx++) {
          cells.push(gz * mapSize + gx);
        }
      }
      if (cells.length >= 4) {
        this.onBrushDistrictCallback?.(cells);
      }
    }
  };

  private onToolContextMenu = (e: MouseEvent) => {
    // 修路模式下：右键点击或 Mac 触控板双指轻点，立即取消当前修路草稿
    if (this.activeTool === 'road' && (this.roadStep > 0 || this.roadDragging)) {
      e.preventDefault();
      this.cancelRoadDraft();
    }
  };

  private bindToolEvents(): void {
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onToolPointerDown);
    dom.addEventListener('pointermove', this.onToolPointerMove);
    dom.addEventListener('pointerup', this.onToolPointerUp);
    dom.addEventListener('contextmenu', this.onToolContextMenu);
  }

  private pickAtNdc(ndcX: number, ndcY: number): void {
    if (!this.onPickCallback) return;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraRig.camera);
    const targets = [
      ...this.roadTransitLayer.group.children,
      ...this.buildingLayer.group.children,
      ...this.terrainLayer.group.children,
    ];
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const { pickKind, pickId } = hit.object.userData as {
        pickKind?: InspectorData['kind'] | 'transitLine';
        pickId?: string;
      };
      if (pickKind && pickKind !== 'transitLine' && pickId) {
        this.onPickCallback(pickKind, pickId);
        return;
      }
    }
    this.onPickEmptyCallback?.();
  }

  private handleClick = (ndcX: number, ndcY: number) => {
    if (this.transformDistrictId) return;
    // 修路模式的点选与拖拽已统一在 onToolPointerUp 中处理，此处直接跳过避免重复
    if (this.activeTool === 'road') return;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraRig.camera);

    // 2. Mini Metro 地铁与地面公交放站连线
    if (this.activeTool === 'metro' || this.activeTool === 'bus') {
      const out = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.groundPlane, out)) {
        this.onPlaceTransitStationCallback?.(this.activeTool, out.x, out.z);
      }
      return;
    }

    if (this.activeTool === 'demolish') {
      // 拆改模式下：优先拆除点击的公交/地铁线路或站点；点道路/建筑执行拆除；点片区底板直接进入 8 手柄调整
      const targets = [
        ...this.roadTransitLayer.group.children,
        ...this.buildingLayer.group.children,
        ...this.terrainLayer.group.children,
      ];
      const hits = this.raycaster.intersectObjects(targets, true);
      for (const hit of hits) {
        const { pickKind, pickId } = hit.object.userData as {
          pickKind?: InspectorData['kind'] | 'transitLine';
          pickId?: string;
        };
        if (pickKind === 'transitLine' && pickId) {
          this.onDeleteTransitLineCallback?.(pickId);
          return;
        }
        if (pickKind === 'station') {
          // 直接使用被点中站点（含地下 y=-1.6 站厅）的精准 XZ 坐标，避免 2.5D 倾斜投影偏差
          this.onDemolishCallback?.(hit.object.position.x, hit.object.position.z);
          return;
        }
        if (pickKind === 'district' && pickId) {
          this.onTransformDistrictCallback?.(pickId);
          return;
        }
        if (pickKind === 'road' || pickKind === 'building') {
          break;
        }
      }

      const out = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.groundPlane, out)) {
        this.onDemolishCallback?.(out.x, out.z);
      }
      return;
    }

    this.pickAtNdc(ndcX, ndcY);
  };

  private handleResize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    this.cameraRig.resize(w, h);
  };

  private loop = () => {
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    this.cameraRig.update(dt);
    this.buildingLayer.update(dt, this.cameraRig.getExtrudeFactor());
    this.roadTransitLayer.update(dt, this.simSpeed);
    this.renderer.render(this.scene, this.cameraRig.camera);
  };

  public dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onToolPointerDown);
    dom.removeEventListener('pointermove', this.onToolPointerMove);
    dom.removeEventListener('pointerup', this.onToolPointerUp);
    window.removeEventListener('resize', this.handleResize);
    this.cameraRig.dispose();
    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
