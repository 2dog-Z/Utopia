import * as THREE from 'three';
import { ATMOSPHERE_CONFIGS, BALANCE } from '../config/balance';
import { buildOctilinearPath, computeWalkIsochrone, projectPointToCurve, sampleQuadBezier } from '../sim/curveMath';
import { worldToGrid } from '../sim/TerrainGenerator';
import type {
  AtmospherePreset,
  InspectorData,
  LandmarkItem,
  LandmarkKind,
  OverlayMode,
  QualityPreset,
  RailSubMode,
  RenderSnapshot,
  SimSpeed,
  ToolMode,
  ViewMode,
} from '../types/world';
import { BuildingLayer } from './BuildingLayer';
import { CameraRig } from './CameraRig';
import { RailLayer } from './RailLayer';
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
  private railLayer: RailLayer;
  private railSubMode: RailSubMode = 'track';

  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private rafId: number | null = null;
  private lastTime = performance.now();
  private simSpeed: SimSpeed = 1;
  private activeTool: ToolMode = 'select';
  private latestSnapshot: RenderSnapshot | null = null;

  // 实时绘制虚影（v0.3 三点直/曲线一体修路预览 + v0.4.1 起止点拉线式地铁/公交预览 + 划片区矩形框 + 步行等时圈）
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

  private transitDraftStart: [number, number] | null = null;
  private transitDragDownScreen: { x: number; y: number } | null = null;
  private transitDragging = false;
  private transitStartMarker: THREE.Mesh;
  private transitPreviewMesh: THREE.Mesh | null = null;

  private districtPreviewMesh: THREE.Mesh;
  private dragStartWorld: [number, number] | null = null;
  private toolDownScreen: { x: number; y: number } | null = null;

  // 受河流/地形阻断的实时步行等时圈（地铁/公交放站预览）+ 公交道路磁吸锚点
  private isochroneMesh: THREE.InstancedMesh;
  private busSnapMarker: THREE.Mesh;
  private lastIsoCellKey = '';
  private isoDummy = new THREE.Object3D();

  // v0.4.3 公建放置实时预览 + 选中地标辐射范围常显圆环
  private landmarkKind: LandmarkKind = 'university';
  private landmarkPreviewGroup = new THREE.Group();
  private landmarkPadMesh: THREE.Mesh;
  private landmarkRingMesh: THREE.Mesh;
  private selectedLandmarkGroup = new THREE.Group();
  private selectedLandmarkFill: THREE.Mesh;
  private selectedLandmarkRing: THREE.Mesh;
  // 单体建筑/地标直接拖动移动态与半透明虚影
  private entityDragTarget: {
    kind: 'building' | 'landmark';
    id: string;
    downScreen: { x: number; y: number };
    dragging: boolean;
  } | null = null;
  private buildingDragGhost: THREE.Mesh;

  // 建筑/地标底部 3D 四向移动箭头 + 水平旋转环 Gizmo
  private entityGizmoGroup = new THREE.Group();
  private entityGizmoRing!: THREE.Mesh;
  private entityGizmoHalo!: THREE.Mesh;
  private entityGizmoHeadingDot!: THREE.Mesh;
  private entityGizmoTicksGroup = new THREE.Group();
  private entityGizmoArrows: Array<{ axis: 'x' | 'z'; sign: 1 | -1; mesh: THREE.Mesh }> = [];
  private entityGizmoTarget: { kind: 'building' | 'landmark'; id: string } | null = null;
  private entityGizmoRadius = 2.0;
  private suppressNextClick = false;
  private entityGizmoDrag: {
    mode: 'arrow' | 'rotate';
    axis?: 'x' | 'z';
    sign?: 1 | -1;
    downScreen: { x: number; y: number };
    originWorld: [number, number];
    startX: number;
    startZ: number;
    startRot: number;
    startAngle: number;
    lastSentX: number;
    lastSentZ: number;
    lastSentRot: number;
    dragging: boolean;
  } | null = null;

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
  private onBuildRailCallback?: (from: [number, number], to: [number, number], controlPoint?: [number, number]) => void;
  private onPlaceRailStationCallback?: (kind: 'passenger' | 'freight', x: number, z: number) => void;
  private onBrushDistrictCallback?: (cells: number[]) => void;
  private onDemolishCallback?: (
    x: number,
    z: number,
    stationId?: string,
    landmarkId?: string,
    railStationId?: string,
  ) => void;
  private onTransformDistrictCallback?: (districtId: string) => void;
  private onCommitTransformCallback?: () => void;
  private onConnectTransitCallback?: (mode: 'metro' | 'bus', from: [number, number], to: [number, number]) => void;
  private onPlaceLandmarkCallback?: (kind: LandmarkKind, x: number, z: number) => void;
  private onMoveEntityCallback?: (
    kind: 'building' | 'landmark',
    id: string,
    x: number,
    z: number,
    rotation?: number,
  ) => void;
  private onRoadDraftStepCallback?: (step: 0 | 1 | 2, mode: 'road' | 'rail' | null) => void;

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
    this.railLayer = new RailLayer(this.renderer.capabilities.getMaxAnisotropy());

    this.scene.add(this.terrainLayer.group);
    this.scene.add(this.roadTransitLayer.group);
    this.scene.add(this.railLayer.group);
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

    this.transitStartMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.52, 0.16, 20),
      new THREE.MeshBasicMaterial({ color: '#0EA5E9', transparent: true, opacity: 0.92, depthTest: false }),
    );
    this.transitStartMarker.renderOrder = 935;
    this.transitStartMarker.visible = false;
    this.previewGroup.add(this.transitStartMarker);

    this.landmarkPadMesh = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 0.25, 2.9),
      new THREE.MeshBasicMaterial({ color: '#0284C7', transparent: true, opacity: 0.45, depthTest: false }),
    );
    this.landmarkPadMesh.position.y = 0.14;
    this.landmarkPadMesh.renderOrder = 918;
    const ringGeo = new THREE.RingGeometry(13.8, 14.0, 56);
    ringGeo.rotateX(-Math.PI / 2);
    this.landmarkRingMesh = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({
        color: '#0284C7',
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.landmarkRingMesh.position.y = 0.18;
    this.landmarkRingMesh.renderOrder = 916;
    this.landmarkPreviewGroup.add(this.landmarkPadMesh, this.landmarkRingMesh);
    this.landmarkPreviewGroup.visible = false;
    this.previewGroup.add(this.landmarkPreviewGroup);

    const selFillGeo = new THREE.CircleGeometry(1, 56);
    selFillGeo.rotateX(-Math.PI / 2);
    this.selectedLandmarkFill = new THREE.Mesh(
      selFillGeo,
      new THREE.MeshBasicMaterial({
        color: '#4A89B8',
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.selectedLandmarkFill.position.y = 0.14;
    this.selectedLandmarkFill.renderOrder = 910;

    const selRingGeo = new THREE.RingGeometry(0.985, 1.0, 56);
    selRingGeo.rotateX(-Math.PI / 2);
    this.selectedLandmarkRing = new THREE.Mesh(
      selRingGeo,
      new THREE.MeshBasicMaterial({
        color: '#4A89B8',
        transparent: true,
        opacity: 0.58,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.selectedLandmarkRing.position.y = 0.16;
    this.selectedLandmarkRing.renderOrder = 912;

    this.selectedLandmarkGroup.add(this.selectedLandmarkFill, this.selectedLandmarkRing);
    this.selectedLandmarkGroup.visible = false;
    this.previewGroup.add(this.selectedLandmarkGroup);

    this.buildingDragGhost = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        color: '#0EA5E9',
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      }),
    );
    this.buildingDragGhost.renderOrder = 922;
    this.buildingDragGhost.visible = false;
    this.previewGroup.add(this.buildingDragGhost);

    // 建筑/地标底部 3D 四向移动箭头 + 水平旋转环 Gizmo
    const gizmoHaloGeo = new THREE.RingGeometry(0.86, 1.14, 64);
    gizmoHaloGeo.rotateX(-Math.PI / 2);
    this.entityGizmoHalo = new THREE.Mesh(
      gizmoHaloGeo,
      new THREE.MeshBasicMaterial({
        color: '#0284C7',
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.entityGizmoHalo.renderOrder = 940;

    const gizmoRingGeo = new THREE.RingGeometry(0.955, 1.045, 64);
    gizmoRingGeo.rotateX(-Math.PI / 2);
    this.entityGizmoRing = new THREE.Mesh(
      gizmoRingGeo,
      new THREE.MeshBasicMaterial({
        color: '#0EA5E9',
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.entityGizmoRing.renderOrder = 942;

    // 90° 四向刻度短线
    const tickMat = new THREE.MeshBasicMaterial({
      color: '#FFFFFF',
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
    });
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2;
      const tick = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.02, 0.22), tickMat);
      tick.position.set(Math.sin(ang), 0.01, Math.cos(ang));
      tick.rotation.y = ang;
      tick.renderOrder = 943;
      this.entityGizmoTicksGroup.add(tick);
    }

    // 当前朝向拖拽手柄圆点（沿水平旋转环实时转动）
    const headingDotGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.06, 20);
    this.entityGizmoHeadingDot = new THREE.Mesh(
      headingDotGeo,
      new THREE.MeshBasicMaterial({
        color: '#FFFFFF',
        transparent: true,
        opacity: 0.96,
        depthTest: false,
        depthWrite: false,
      }),
    );
    const dotRim = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.34, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: '#0284C7',
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      }),
    );
    dotRim.position.y = 0.035;
    dotRim.renderOrder = 946;
    this.entityGizmoHeadingDot.add(dotRim);
    this.entityGizmoHeadingDot.renderOrder = 945;

    // 底部四向平面移动箭头（+X, -X, +Z, -Z）
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.44);
    arrowShape.lineTo(0.32, 0.06);
    arrowShape.lineTo(0.13, 0.06);
    arrowShape.lineTo(0.13, -0.34);
    arrowShape.lineTo(-0.13, -0.34);
    arrowShape.lineTo(-0.13, 0.06);
    arrowShape.lineTo(-0.32, 0.06);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(-Math.PI / 2);

    const arrowSpecs: Array<{ axis: 'x' | 'z'; sign: 1 | -1; rotY: number }> = [
      { axis: 'z', sign: -1, rotY: 0 }, // -Z (北)
      { axis: 'x', sign: 1, rotY: -Math.PI / 2 }, // +X (东)
      { axis: 'z', sign: 1, rotY: Math.PI }, // +Z (南)
      { axis: 'x', sign: -1, rotY: Math.PI / 2 }, // -X (西)
    ];
    for (const sp of arrowSpecs) {
      const mat = new THREE.MeshBasicMaterial({
        color: '#0284C7',
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(arrowGeo, mat);
      mesh.rotation.y = sp.rotY;
      mesh.renderOrder = 948;
      this.entityGizmoArrows.push({ axis: sp.axis, sign: sp.sign, mesh });
      this.entityGizmoGroup.add(mesh);
    }

    this.entityGizmoGroup.add(
      this.entityGizmoHalo,
      this.entityGizmoRing,
      this.entityGizmoTicksGroup,
      this.entityGizmoHeadingDot,
    );
    this.entityGizmoGroup.visible = false;
    this.previewGroup.add(this.entityGizmoGroup);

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
    onBuildRail: (from: [number, number], to: [number, number], controlPoint?: [number, number]) => void;
    onPlaceRailStation: (kind: 'passenger' | 'freight', x: number, z: number) => void;
    onBrushDistrict: (cells: number[]) => void;
    onDemolish: (
      x: number,
      z: number,
      stationId?: string,
      landmarkId?: string,
      railStationId?: string,
    ) => void;
    onTransformDistrict: (districtId: string) => void;
    onCommitTransform: () => void;
    onConnectTransit: (mode: 'metro' | 'bus', from: [number, number], to: [number, number]) => void;
    onPlaceLandmark: (kind: LandmarkKind, x: number, z: number) => void;
    onMoveEntity: (
      kind: 'building' | 'landmark',
      id: string,
      x: number,
      z: number,
      rotation?: number,
    ) => void;
    onRoadDraftStepChange?: (step: 0 | 1 | 2, mode: 'road' | 'rail' | null) => void;
  }): void {
    this.onPickCallback = cbs.onPick;
    this.onPickEmptyCallback = cbs.onPickEmpty;
    this.onBuildRoadCallback = cbs.onBuildRoad;
    this.onBuildRailCallback = cbs.onBuildRail;
    this.onPlaceRailStationCallback = cbs.onPlaceRailStation;
    this.onBrushDistrictCallback = cbs.onBrushDistrict;
    this.onDemolishCallback = cbs.onDemolish;
    this.onTransformDistrictCallback = cbs.onTransformDistrict;
    this.onCommitTransformCallback = cbs.onCommitTransform;
    this.onConnectTransitCallback = cbs.onConnectTransit;
    this.onPlaceLandmarkCallback = cbs.onPlaceLandmark;
    this.onMoveEntityCallback = cbs.onMoveEntity;
    this.onRoadDraftStepCallback = cbs.onRoadDraftStepChange;
  }

  private emitRoadDraftStep(): void {
    const mode = this.isLinearBuildMode()
      ? this.activeTool === 'rail'
        ? 'rail'
        : 'road'
      : null;
    this.onRoadDraftStepCallback?.(this.roadStep, mode);
  }

  private isLinearBuildMode(): boolean {
    return this.activeTool === 'road' || (this.activeTool === 'rail' && this.railSubMode === 'track');
  }

  public setRailSubMode(mode: RailSubMode): void {
    this.railSubMode = mode;
    this.cancelRoadDraft();
    this.cameraRig.setLeftDragLocked(
      this.isLinearBuildMode() ||
        this.activeTool === 'district' ||
        this.activeTool === 'metro' ||
        this.activeTool === 'bus' ||
        this.transformDistrictId !== null,
    );
  }

  public setLandmarkKind(kind: LandmarkKind): void {
    this.landmarkKind = kind;
    const isUni = kind === 'university';
    const col = isUni ? '#4A89B8' : '#6DA37A';
    (this.landmarkPadMesh.material as THREE.MeshBasicMaterial).color.set(col);
    (this.landmarkRingMesh.material as THREE.MeshBasicMaterial).color.set(col);
    const scale = isUni ? 1.0 : 12 / 14;
    this.landmarkRingMesh.scale.set(scale, 1, scale);
  }

  /** 选中特色大学/大型公园时在地面展示柔和半透明辐射覆盖圈 */
  public setSelectedLandmark(landmark: LandmarkItem | null): void {
    if (!landmark) {
      this.selectedLandmarkGroup.visible = false;
      return;
    }
    const col = landmark.kind === 'university' ? '#4A89B8' : '#6DA37A';
    (this.selectedLandmarkFill.material as THREE.MeshBasicMaterial).color.set(col);
    (this.selectedLandmarkRing.material as THREE.MeshBasicMaterial).color.set(col);
    this.selectedLandmarkGroup.position.set(landmark.x, landmark.baseY, landmark.z);
    this.selectedLandmarkGroup.scale.set(landmark.radius, 1, landmark.radius);
    this.selectedLandmarkGroup.visible = true;
  }

  /** 设置当前显示 3D 底部移动箭头 + 水平旋转环 Gizmo 的单体建筑或地标 */
  public setMovingEntity(target: { kind: 'building' | 'landmark'; id: string } | null): void {
    this.entityGizmoTarget = target;
    this.entityGizmoDrag = null;
    this.syncEntityGizmoTransform();
  }

  private getGizmoEntityState(): { x: number; z: number; baseY: number; rot: number; radius: number } | null {
    if (!this.entityGizmoTarget || !this.latestSnapshot) return null;
    if (this.entityGizmoTarget.kind === 'landmark') {
      const lm = this.latestSnapshot.landmarks.find((l) => l.id === this.entityGizmoTarget!.id);
      if (!lm) return null;
      return { x: lm.x, z: lm.z, baseY: lm.baseY, rot: lm.rotation ?? 0, radius: 2.55 };
    }
    const b = this.latestSnapshot.buildings.find((item) => item.id === this.entityGizmoTarget!.id);
    if (!b) return null;
    const radius = Math.max(1.55, Math.max(b.footprintW, b.footprintD) * 0.65 + 0.85);
    return { x: b.x, z: b.z, baseY: b.baseY, rot: b.rotation ?? 0, radius };
  }

  private syncEntityGizmoTransform(overridePos?: { x: number; z: number; rot: number }): void {
    const st = this.getGizmoEntityState();
    if (!st) {
      this.entityGizmoGroup.visible = false;
      return;
    }
    const cx = overridePos ? overridePos.x : st.x;
    const cz = overridePos ? overridePos.z : st.z;
    const rot = overridePos ? overridePos.rot : st.rot;
    const r = st.radius;
    this.entityGizmoRadius = r;

    this.entityGizmoGroup.position.set(cx, st.baseY + 0.16, cz);
    this.entityGizmoHalo.scale.set(r, 1, r);
    this.entityGizmoRing.scale.set(r, 1, r);
    this.entityGizmoTicksGroup.scale.set(r, 1, r);
    this.entityGizmoHeadingDot.position.set(Math.sin(rot) * r, 0.02, Math.cos(rot) * r);

    const arrowDist = r + 0.72;
    for (const a of this.entityGizmoArrows) {
      if (a.axis === 'x') {
        a.mesh.position.set(a.sign * arrowDist, 0.02, 0);
      } else {
        a.mesh.position.set(0, 0.02, a.sign * arrowDist);
      }
    }
    this.entityGizmoGroup.visible = true;
  }

  private resetEntityGizmoColors(): void {
    (this.entityGizmoRing.material as THREE.MeshBasicMaterial).color.set('#0EA5E9');
    for (const a of this.entityGizmoArrows) {
      (a.mesh.material as THREE.MeshBasicMaterial).color.set('#0284C7');
    }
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
    this.cancelTransitDraft();
    this.cancelEntityDrag();
    this.emitRoadDraftStep();
  }

  public cancelEntityDrag(): void {
    if (this.entityDragTarget) {
      this.entityDragTarget = null;
      this.buildingDragGhost.visible = false;
      if (this.activeTool !== 'landmark') {
        this.landmarkPreviewGroup.visible = false;
      }
      this.cameraRig.setLeftDragLocked(
        this.isLinearBuildMode() ||
          this.activeTool === 'district' ||
          this.activeTool === 'metro' ||
          this.activeTool === 'bus' ||
          this.transformDistrictId !== null,
      );
    }
  }

  public cancelTransitDraft(): void {
    this.transitDraftStart = null;
    this.transitDragDownScreen = null;
    this.transitDragging = false;
    this.transitStartMarker.visible = false;
    this.clearTransitPreviewMesh();
  }

  private clearTransitPreviewMesh(): void {
    if (this.transitPreviewMesh) {
      this.previewGroup.remove(this.transitPreviewMesh);
      this.transitPreviewMesh.geometry.dispose();
      (this.transitPreviewMesh.material as THREE.Material).dispose();
      this.transitPreviewMesh = null;
    }
  }

  private renderTransitPreview(mode: 'metro' | 'bus', from: [number, number], to: [number, number]): void {
    this.clearTransitPreviewMesh();
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.8) return;
    const pts2 = mode === 'metro' ? buildOctilinearPath([from, to], false, 0) : [from, to];
    if (pts2.length < 2) return;
    const y = mode === 'metro' ? -1.45 : 0.34;
    const vecs = pts2.map(([x, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(vecs);
    const tubeGeo = new THREE.TubeGeometry(curve, mode === 'metro' ? 24 : 8, 0.24, 6, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: mode === 'metro' ? '#0EA5E9' : '#0D9488',
      transparent: true,
      opacity: 0.78,
      depthTest: false,
    });
    this.transitPreviewMesh = new THREE.Mesh(tubeGeo, tubeMat);
    this.transitPreviewMesh.renderOrder = 928;
    this.previewGroup.add(this.transitPreviewMesh);
  }

  /** 吸附已有同制式地铁/公交站点（或公交道路） */
  private snapTransitPoint(mode: 'metro' | 'bus', raw: [number, number]): [number, number] | null {
    if (!this.latestSnapshot) return null;
    // 1. 优先吸附已有同制式站点（支持端点延伸、换乘与闭合环线）
    let bestSt: [number, number] | null = null;
    let bestDist = 2.2;
    for (const line of this.latestSnapshot.transitLines) {
      if (line.mode !== mode) continue;
      for (const st of line.stations) {
        const d = Math.hypot(st.x - raw[0], st.z - raw[1]);
        if (d < bestDist) {
          bestDist = d;
          bestSt = [st.x, st.z];
        }
      }
    }
    if (bestSt) return bestSt;
    if (mode === 'bus') return this.snapToRoadNetwork(raw);
    return raw;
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
    this.landmarkPreviewGroup.visible = false;
    this.lastIsoCellKey = '';
    // 修路、铺设铁轨、地铁/公交拉线、划片区与 8 手柄调整锁定左键拖拽，避免拉线时误平移视口
    this.cameraRig.setLeftDragLocked(
      this.isLinearBuildMode() ||
        tool === 'district' ||
        tool === 'metro' ||
        tool === 'bus' ||
        this.transformDistrictId !== null,
    );
  }

  public setTransformingDistrict(districtId: string | null): void {
    this.transformDistrictId = districtId;
    this.transformDragMode = null;
    if (!districtId || !this.latestSnapshot) {
      this.transformGroup.visible = false;
      this.transformBounds = null;
      this.transformInitialBounds = null;
      this.cameraRig.setLeftDragLocked(
        this.isLinearBuildMode() ||
          this.activeTool === 'district' ||
          this.activeTool === 'metro' ||
          this.activeTool === 'bus',
      );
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

  private lastSyncedMapSize = 64;
  private lastSyncedSeed: number | null = null;
  private currentAtmosphere: AtmospherePreset = 'noon';
  private autoDayNight = true;
  /** 视觉昼夜循环相位（0=晨光, 1/6=正午, 2/6=暖黄昏, 3/6=暮霞夕阳, 4/6=蓝调时刻, 5/6=静谧夜景），完全与仿真流速解耦 */
  private dayNightPhase = 1 / 6;
  private transitionStartPhase = 1 / 6;
  private transitionDelta = 0;
  private transitionElapsed = 0;
  private transitionDuration = 2.2;
  private isTransitioningAtmosphere = false;
  private initializedAtmosphere = false;
  private onAutoAtmosphereCallback?: (preset: AtmospherePreset) => void;
  private skyCanvas: HTMLCanvasElement | null = null;
  private skyTex: THREE.CanvasTexture | null = null;

  public setAutoDayNight(enabled: boolean): void {
    this.autoDayNight = enabled;
    if (enabled) this.isTransitioningAtmosphere = false;
  }

  public setOnAutoAtmosphere(cb: (preset: AtmospherePreset) => void): void {
    this.onAutoAtmosphereCallback = cb;
  }

  public syncSnapshot(snapshot: RenderSnapshot): void {
    this.latestSnapshot = snapshot;
    if (this.lastSyncedSeed !== null && snapshot.stats.seed !== this.lastSyncedSeed) {
      // 切换新地图或导入新存档时，镜头自动平滑回到新地图中心，避免停留在旧大地图边缘空白处
      this.cameraRig.flyTo(0, 0);
    }
    this.lastSyncedSeed = snapshot.stats.seed;
    if (snapshot.mapSize !== this.lastSyncedMapSize) {
      this.lastSyncedMapSize = snapshot.mapSize;
      this.cameraRig.setMapSize(snapshot.mapSize);
      const d = Math.max(36, snapshot.mapSize * 0.56);
      this.sunLight.shadow.camera.left = -d;
      this.sunLight.shadow.camera.right = d;
      this.sunLight.shadow.camera.top = d;
      this.sunLight.shadow.camera.bottom = -d;
      this.sunLight.shadow.camera.updateProjectionMatrix();
      const cfg = ATMOSPHERE_CONFIGS[this.currentAtmosphere];
      this.scene.fog = new THREE.Fog(
        cfg.fogHex,
        Math.max(95, snapshot.mapSize * 1.45),
        Math.max(195, snapshot.mapSize * 2.95),
      );
    }
    this.terrainLayer.syncTerrain(snapshot.terrain);
    this.terrainLayer.syncDistricts(snapshot.districts, snapshot.mapSize, snapshot.terrain);
    this.terrainLayer.syncPocketParks(snapshot.pocketParks);
    this.terrainLayer.syncLandmarks(snapshot.landmarks);
    this.buildingLayer.syncBuildings(snapshot.buildings);
    this.roadTransitLayer.sync(snapshot.roads, snapshot.transitLines, snapshot.roadNodes, snapshot.terrain);
    this.railLayer.sync(snapshot.railSegments, snapshot.railStations);
    this.syncEntityGizmoTransform();
  }

  public setViewMode(mode: ViewMode): void {
    this.cameraRig.setViewMode(mode);
  }

  private undergroundActive = false;
  private busViewActive = false;

  public setUndergroundMode(underground: boolean): void {
    this.undergroundActive = underground;
    const surfaceFaded = this.undergroundActive || this.busViewActive;
    this.terrainLayer.setUndergroundMode(surfaceFaded);
    this.buildingLayer.setUndergroundMode(surfaceFaded);
    this.roadTransitLayer.setUndergroundMode(underground);
    this.railLayer.setSurfaceFaded(surfaceFaded);
  }

  public setBusViewMode(busView: boolean): void {
    this.busViewActive = busView;
    const surfaceFaded = this.undergroundActive || this.busViewActive;
    this.terrainLayer.setUndergroundMode(surfaceFaded);
    this.buildingLayer.setUndergroundMode(surfaceFaded);
    this.roadTransitLayer.setBusFocusMode(busView);
    this.railLayer.setSurfaceFaded(surfaceFaded);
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
    this.currentAtmosphere = preset;
    const phaseMap: Record<AtmospherePreset, number> = {
      morning: 0 / 6,
      noon: 1 / 6,
      dusk: 2 / 6,
      sunset: 3 / 6,
      blueHour: 4 / 6,
      night: 5 / 6,
    };
    const nextPhase = phaseMap[preset];
    if (!this.initializedAtmosphere) {
      this.initializedAtmosphere = true;
      this.dayNightPhase = nextPhase;
      this.isTransitioningAtmosphere = false;
      this.applyAtmosphereAtPhase(nextPhase);
      return;
    }
    if (!this.autoDayNight) {
      // 手动切换时段：使用 2.2 秒缓入缓出动画（连续插值天色、太阳弧线、材质与灯火，零单帧跳变）
      let diff = nextPhase - this.dayNightPhase;
      if (diff > 0.5) diff -= 1;
      if (diff < -0.5) diff += 1;
      if (Math.abs(diff) < 0.001) return;
      this.transitionStartPhase = this.dayNightPhase;
      this.transitionDelta = diff;
      this.transitionElapsed = 0;
      // 跨 2 个时段（如 正午↔夜景）2.6 秒，跨 1 个时段（如 正午→黄昏）1.9 秒
      this.transitionDuration = Math.abs(diff) > 0.35 ? 2.6 : 1.9;
      this.isTransitioningAtmosphere = true;
    }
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

  /** 吸附已有铁路节点或既有铁轨中段垂足 */
  private snapToRailNetwork(raw: [number, number]): [number, number] | null {
    if (!this.latestSnapshot) return null;
    let best: [number, number] | null = null;
    let bestDist = 2.2;

    for (const n of this.latestSnapshot.railNodes) {
      const d = Math.hypot(n.x - raw[0], n.z - raw[1]);
      if (d < bestDist) {
        bestDist = d;
        best = [n.x, n.z];
      }
    }
    if (best) return best;

    for (const seg of this.latestSnapshot.railSegments) {
      if (seg.points.length < 2) continue;
      const a = seg.points[0];
      const b = seg.points[seg.points.length - 1];
      const proj = projectPointToCurve(raw[0], raw[1], [a[0], a[2]], seg.controlPoint, [b[0], b[2]], 14);
      if (proj.t > 0.05 && proj.t < 0.95 && proj.dist < bestDist) {
        bestDist = proj.dist;
        best = proj.point;
      }
    }
    return best;
  }

  private snapLinearNetwork(raw: [number, number]): [number, number] | null {
    return this.activeTool === 'rail' ? this.snapToRailNetwork(raw) : this.snapToRoadNetwork(raw);
  }

  /** 智能吸附已有路口/道路中段（或铁路网络）或 0°/45°/90° 角度 */
  private snapRoadEnd(start: [number, number], raw: [number, number]): [number, number] {
    const snappedNet = this.snapLinearNetwork(raw);
    if (snappedNet) return snappedNet;

    const dx = raw[0] - start[0];
    const dz = raw[1] - start[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return raw;
    const angle = Math.atan2(dz, dx);
    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const cand: [number, number] = [start[0] + Math.cos(snapped) * len, start[1] + Math.sin(snapped) * len];
    return this.snapLinearNetwork(cand) ?? cand;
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

    // 优先处理建筑/地标底部 3D 四向箭头 + 水平旋转环 Gizmo 交互
    if (this.entityGizmoTarget && this.entityGizmoGroup.visible) {
      const st = this.getGizmoEntityState();
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (st && hit) {
        const r = this.entityGizmoRadius;
        const arrowDist = r + 0.72;
        // 1. 判定是否点中四向移动箭头之一
        for (const a of this.entityGizmoArrows) {
          const ax = st.x + (a.axis === 'x' ? a.sign * arrowDist : 0);
          const az = st.z + (a.axis === 'z' ? a.sign * arrowDist : 0);
          if (Math.hypot(hit[0] - ax, hit[1] - az) < 0.85) {
            this.entityGizmoDrag = {
              mode: 'arrow',
              axis: a.axis,
              sign: a.sign,
              downScreen: { x: e.clientX, y: e.clientY },
              originWorld: hit,
              startX: st.x,
              startZ: st.z,
              startRot: st.rot,
              startAngle: 0,
              lastSentX: st.x,
              lastSentZ: st.z,
              lastSentRot: st.rot,
              dragging: false,
            };
            (a.mesh.material as THREE.MeshBasicMaterial).color.set('#38BDF8');
            this.cameraRig.setLeftDragLocked(true);
            return;
          }
        }
        // 2. 判定是否点中水平旋转环（圆环带范围内）
        const distFromCenter = Math.hypot(hit[0] - st.x, hit[1] - st.z);
        if (Math.abs(distFromCenter - r) < 0.58) {
          const startAngle = Math.atan2(hit[0] - st.x, hit[1] - st.z);
          this.entityGizmoDrag = {
            mode: 'rotate',
            downScreen: { x: e.clientX, y: e.clientY },
            originWorld: hit,
            startX: st.x,
            startZ: st.z,
            startRot: st.rot,
            startAngle,
            lastSentX: st.x,
            lastSentZ: st.z,
            lastSentRot: st.rot,
            dragging: false,
          };
          (this.entityGizmoRing.material as THREE.MeshBasicMaterial).color.set('#38BDF8');
          this.cameraRig.setLeftDragLocked(true);
          return;
        }
      }
    }

    if (this.activeTool === 'select') {
      // 观察模式下：左键按住任意单体建筑或特色大学/大型公园即可直接拖动移动（短按 < 7px 仍正常弹出信息卡）
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraRig.camera);
      const hits = this.raycaster.intersectObjects(
        [...this.buildingLayer.group.children, ...this.terrainLayer.group.children],
        true,
      );
      for (const h of hits) {
        const { pickKind, pickId } = h.object.userData as {
          pickKind?: InspectorData['kind'] | 'transitLine';
          pickId?: string;
        };
        if ((pickKind === 'building' || pickKind === 'landmark') && pickId) {
          this.entityDragTarget = {
            kind: pickKind,
            id: pickId,
            downScreen: { x: e.clientX, y: e.clientY },
            dragging: false,
          };
          this.cameraRig.setLeftDragLocked(true);
          return;
        }
        if (pickKind === 'district') break;
      }
      return;
    }

    if (this.isLinearBuildMode()) {
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;
      this.roadDragDownScreen = { x: e.clientX, y: e.clientY };
      this.roadDragOrigin = this.roadStep === 0 ? (this.snapLinearNetwork(hit) ?? hit) : null;
      this.roadDragging = false;
      return;
    }

    if (this.activeTool === 'metro' || this.activeTool === 'bus') {
      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit) return;
      const snapped = this.snapTransitPoint(this.activeTool, hit);
      if (!snapped) return;
      this.transitDragDownScreen = { x: e.clientX, y: e.clientY };
      this.transitDragging = false;
      if (!this.transitDraftStart) {
        // 先记录可能的起点（若随后长按拖动超过 7px 即作为拖动起点，短按抬起也作为第 1 步起点）
        this.transitDraftStart = snapped;
        const y = this.activeTool === 'metro' ? -1.4 : 0.32;
        (this.transitStartMarker.material as THREE.MeshBasicMaterial).color.set(
          this.activeTool === 'metro' ? '#0EA5E9' : '#0D9488',
        );
        this.transitStartMarker.position.set(snapped[0], y, snapped[1]);
        this.transitStartMarker.visible = true;
      }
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

    // -2. 建筑/地标底部 3D 四向移动箭头 / 水平旋转环实时拖拽
    if (this.entityGizmoDrag && this.entityGizmoTarget) {
      if ((e.buttons & 1) === 0) {
        this.resetEntityGizmoColors();
        this.entityGizmoDrag = null;
        this.cameraRig.setLeftDragLocked(false);
        return;
      }
      const dragPx = Math.hypot(
        e.clientX - this.entityGizmoDrag.downScreen.x,
        e.clientY - this.entityGizmoDrag.downScreen.y,
      );
      if (dragPx >= 5) {
        this.entityGizmoDrag.dragging = true;
        if (this.entityGizmoDrag.mode === 'arrow' && this.entityGizmoDrag.axis) {
          const axis = this.entityGizmoDrag.axis;
          const rawX =
            axis === 'x'
              ? this.entityGizmoDrag.startX + (hit[0] - this.entityGizmoDrag.originWorld[0])
              : this.entityGizmoDrag.startX;
          const rawZ =
            axis === 'z'
              ? this.entityGizmoDrag.startZ + (hit[1] - this.entityGizmoDrag.originWorld[1])
              : this.entityGizmoDrag.startZ;
          const nx = Math.round(rawX * 2) / 2;
          const nz = Math.round(rawZ * 2) / 2;
          this.syncEntityGizmoTransform({ x: nx, z: nz, rot: this.entityGizmoDrag.startRot });
          if (nx !== this.entityGizmoDrag.lastSentX || nz !== this.entityGizmoDrag.lastSentZ) {
            this.entityGizmoDrag.lastSentX = nx;
            this.entityGizmoDrag.lastSentZ = nz;
            this.onMoveEntityCallback?.(
              this.entityGizmoTarget.kind,
              this.entityGizmoTarget.id,
              nx,
              nz,
              this.entityGizmoDrag.startRot,
            );
          }
        } else if (this.entityGizmoDrag.mode === 'rotate') {
          const curAngle = Math.atan2(
            hit[0] - this.entityGizmoDrag.startX,
            hit[1] - this.entityGizmoDrag.startZ,
          );
          let nextRot = this.entityGizmoDrag.startRot + (curAngle - this.entityGizmoDrag.startAngle);
          // 靠近 90° 整数倍（±6° 内）轻磁吸
          const nearest90 = Math.round(nextRot / (Math.PI / 2)) * (Math.PI / 2);
          if (Math.abs(nextRot - nearest90) < 0.105) {
            nextRot = nearest90;
          }
          this.syncEntityGizmoTransform({
            x: this.entityGizmoDrag.startX,
            z: this.entityGizmoDrag.startZ,
            rot: nextRot,
          });
          if (Math.abs(nextRot - this.entityGizmoDrag.lastSentRot) >= 0.03) {
            this.entityGizmoDrag.lastSentRot = nextRot;
            this.onMoveEntityCallback?.(
              this.entityGizmoTarget.kind,
              this.entityGizmoTarget.id,
              this.entityGizmoDrag.startX,
              this.entityGizmoDrag.startZ,
              nextRot,
            );
          }
        }
      }
      return;
    }

    // -1. 观察模式下拖动单体建筑或地标：实时预览新落点与公服辐射范围圆环
    if (this.entityDragTarget && this.latestSnapshot) {
      if ((e.buttons & 1) === 0) {
        this.entityDragTarget = null;
        this.buildingDragGhost.visible = false;
        if (this.activeTool !== 'landmark') this.landmarkPreviewGroup.visible = false;
        this.cameraRig.setLeftDragLocked(false);
        return;
      }
      const dragPx = Math.hypot(
        e.clientX - this.entityDragTarget.downScreen.x,
        e.clientY - this.entityDragTarget.downScreen.y,
      );
      if (dragPx >= 7) {
        this.entityDragTarget.dragging = true;
        const wx = Math.round(hit[0] * 2) / 2;
        const wz = Math.round(hit[1] * 2) / 2;
        const [gx, gz] = worldToGrid(wx, wz, this.latestSnapshot.mapSize);
        const inBounds = gx >= 0 && gx < this.latestSnapshot.mapSize && gz >= 0 && gz < this.latestSnapshot.mapSize;
        const elev = inBounds ? this.latestSnapshot.terrain.elevation[gz * this.latestSnapshot.mapSize + gx] : 0;

        if (this.entityDragTarget.kind === 'landmark') {
          const lm = this.latestSnapshot.landmarks.find((l) => l.id === this.entityDragTarget!.id);
          if (lm) {
            const col = lm.kind === 'university' ? '#4A89B8' : '#6DA37A';
            (this.landmarkPadMesh.material as THREE.MeshBasicMaterial).color.set(col);
            (this.landmarkRingMesh.material as THREE.MeshBasicMaterial).color.set(col);
            const scale = lm.radius / 14;
            this.landmarkRingMesh.scale.set(scale, 1, scale);
            this.landmarkPreviewGroup.position.set(wx, elev, wz);
            this.landmarkPreviewGroup.visible = true;
          }
        } else {
          const b = this.latestSnapshot.buildings.find((item) => item.id === this.entityDragTarget!.id);
          if (b) {
            const h = Math.max(0.4, b.height * this.cameraRig.getExtrudeFactor());
            this.buildingDragGhost.scale.set(b.footprintW, h, b.footprintD);
            this.buildingDragGhost.position.set(wx, elev + h / 2, wz);
            this.buildingDragGhost.rotation.y = b.rotation;
            this.buildingDragGhost.visible = true;
          }
        }
      }
      return;
    }

    // 0. 公建放置模式：实时预览占地白模虚影与辐射半径圆环
    if (this.activeTool === 'landmark' && this.latestSnapshot) {
      const wx = Math.round(hit[0] * 2) / 2;
      const wz = Math.round(hit[1] * 2) / 2;
      const [gx, gz] = worldToGrid(wx, wz, this.latestSnapshot.mapSize);
      const inBounds = gx >= 0 && gx < this.latestSnapshot.mapSize && gz >= 0 && gz < this.latestSnapshot.mapSize;
      const elev = inBounds ? this.latestSnapshot.terrain.elevation[gz * this.latestSnapshot.mapSize + gx] : 0;
      this.landmarkPreviewGroup.position.set(wx, elev, wz);
      this.landmarkPreviewGroup.visible = true;
      return;
    }

    // 1. 三点直/曲线一体修路 & 铺设铁轨实时预览（支持长按拖动起点→拐点，也支持分步点选）
    if (this.isLinearBuildMode()) {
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
          const end = this.snapLinearNetwork(hit) ?? hit;
          this.renderRoadPreview(this.roadP0, this.roadP1, end, true);
        }
      }
      return;
    }

    // 2. 地铁 / 公交实时步行等时圈 + 起止点拉线实时预览（公交严格磁吸至道路/已有站）
    if ((this.activeTool === 'metro' || this.activeTool === 'bus') && this.latestSnapshot) {
      const targetPt = this.snapTransitPoint(this.activeTool, hit);
      if (!targetPt) {
        this.busSnapMarker.visible = false;
        this.isochroneMesh.visible = false;
        this.clearTransitPreviewMesh();
        this.lastIsoCellKey = '';
        return;
      }
      if (this.activeTool === 'bus') {
        this.busSnapMarker.position.set(targetPt[0], 0.26, targetPt[1]);
        this.busSnapMarker.visible = true;
      } else {
        this.busSnapMarker.visible = false;
      }

      if (this.transitDragDownScreen) {
        const dragPx = Math.hypot(
          e.clientX - this.transitDragDownScreen.x,
          e.clientY - this.transitDragDownScreen.y,
        );
        if (dragPx >= 7) this.transitDragging = true;
      }

      if (this.transitDraftStart) {
        this.renderTransitPreview(this.activeTool, this.transitDraftStart, targetPt);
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

    // 建筑/地标底部 3D 四向箭头 / 水平旋转环松手收口（支持单击微调/90°旋转与拖动连续调整）
    if (this.entityGizmoDrag && this.entityGizmoTarget && e.button === 0) {
      const drag = this.entityGizmoDrag;
      const target = this.entityGizmoTarget;
      this.entityGizmoDrag = null;
      this.resetEntityGizmoColors();
      this.cameraRig.setLeftDragLocked(false);
      this.suppressNextClick = true;
      window.setTimeout(() => {
        this.suppressNextClick = false;
      }, 60);

      if (!drag.dragging) {
        if (drag.mode === 'arrow' && drag.axis && drag.sign) {
          // 单击箭头：沿该方向精准移动 1 格
          const nx = drag.startX + (drag.axis === 'x' ? drag.sign * 1.0 : 0);
          const nz = drag.startZ + (drag.axis === 'z' ? drag.sign * 1.0 : 0);
          this.onMoveEntityCallback?.(target.kind, target.id, nx, nz, drag.startRot);
        } else if (drag.mode === 'rotate') {
          // 单击水平旋转环：点右侧顺时针 +90°，点左侧逆时针 -90°
          const hit = this.getGroundHit(e.clientX, e.clientY);
          const dir = hit && hit[0] < drag.startX ? -1 : 1;
          const snappedBase = Math.round(drag.startRot / (Math.PI / 2)) * (Math.PI / 2);
          const nextRot = snappedBase + dir * (Math.PI / 2);
          this.onMoveEntityCallback?.(target.kind, target.id, drag.startX, drag.startZ, nextRot);
        }
      }
      return;
    }

    // 观察模式下单体建筑 / 地标拖动松手收口
    if (this.entityDragTarget && e.button === 0) {
      const target = this.entityDragTarget;
      this.entityDragTarget = null;
      this.buildingDragGhost.visible = false;
      if (this.activeTool !== 'landmark') {
        this.landmarkPreviewGroup.visible = false;
      }
      this.cameraRig.setLeftDragLocked(false);

      if (target.dragging) {
        const hit = this.getGroundHit(e.clientX, e.clientY);
        if (hit) {
          this.onMoveEntityCallback?.(target.kind, target.id, hit[0], hit[1]);
        }
      } else {
        // 短按点击（< 7px）：正常弹出该建筑或地标的诊断卡（并展示地标辐射圈）
        this.onPickCallback?.(target.kind, target.id);
      }
      return;
    }

    // 修路 & 铺设铁轨模式统一收口（同时支持长按拖动起点→拐点 + 短按 1/2/3 步点选，不再依赖 CameraRig.onClick）
    if (this.isLinearBuildMode() && this.roadDragDownScreen && e.button === 0) {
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
          this.emitRoadDraftStep();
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
        const emitLinear = (p0: [number, number], p2: [number, number], ctrl?: [number, number]) => {
          if (this.activeTool === 'rail') {
            this.onBuildRailCallback?.(p0, p2, ctrl);
          } else {
            this.onBuildRoadCallback?.(p0, p2, ctrl);
          }
        };
        if (this.roadStep === 0) {
          this.roadP0 = this.snapLinearNetwork(hit) ?? hit;
          this.roadStep = 1;
          this.emitRoadDraftStep();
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
          this.emitRoadDraftStep();
          this.roadCtrlMarker.position.set(p1[0], 0.32, p1[1]);
          this.roadCtrlMarker.visible = true;
          this.renderRoadPreview(this.roadP0, undefined, p1, false);
        } else if (this.roadStep === 2 && this.roadP0 && this.roadP1) {
          const nearCtrl = Math.hypot(hit[0] - this.roadP1[0], hit[1] - this.roadP1[1]) < 0.95;
          if (nearCtrl) {
            emitLinear(this.roadP0, this.roadP1, undefined);
          } else {
            const p2 = this.snapLinearNetwork(hit) ?? hit;
            if (Math.hypot(p2[0] - this.roadP0[0], p2[1] - this.roadP0[1]) >= 1.2) {
              emitLinear(this.roadP0, p2, this.roadP1);
            }
          }
          this.cancelRoadDraft();
        }
      }
      return;
    }

    // 地铁/公交起止点拉线模式统一收口（同时支持短按两点点选 + 长按拖动起点→终点）
    if ((this.activeTool === 'metro' || this.activeTool === 'bus') && this.transitDragDownScreen && e.button === 0) {
      const wasDragging = this.transitDragging;
      const dragPx = Math.hypot(
        e.clientX - this.transitDragDownScreen.x,
        e.clientY - this.transitDragDownScreen.y,
      );
      this.transitDragDownScreen = null;
      this.transitDragging = false;

      const hit = this.getGroundHit(e.clientX, e.clientY);
      if (!hit || !this.transitDraftStart) return;
      const target = this.snapTransitPoint(this.activeTool, hit);
      if (!target) return;

      const dist = Math.hypot(target[0] - this.transitDraftStart[0], target[1] - this.transitDraftStart[1]);

      if (wasDragging) {
        // 长按拖动松手：完成本次起止点连线并重置草稿
        if (dist >= 1.2) {
          this.onConnectTransitCallback?.(this.activeTool, this.transitDraftStart, target);
        }
        this.cancelTransitDraft();
        return;
      }

      if (dragPx < 7) {
        // 短按点击：若点在与起点不同的位置（>= 1.2），视为第 2 步终点完成连线；否则保留第 1 步起点等待第 2 次点击
        if (dist >= 1.2) {
          this.onConnectTransitCallback?.(this.activeTool, this.transitDraftStart, target);
          this.cancelTransitDraft();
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
    // 修路 / 地铁 / 公交 / 单体拖动模式下：右键点击或 Mac 触控板双指轻点，立即取消当前草稿
    if (this.entityDragTarget) {
      e.preventDefault();
      this.cancelEntityDrag();
      return;
    }
    if (this.isLinearBuildMode() && (this.roadStep > 0 || this.roadDragging)) {
      e.preventDefault();
      this.cancelRoadDraft();
    } else if (
      (this.activeTool === 'metro' || this.activeTool === 'bus') &&
      (this.transitDraftStart || this.transitDragging)
    ) {
      e.preventDefault();
      this.cancelTransitDraft();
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
      ...this.railLayer.group.children,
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
    if (this.suppressNextClick) {
      this.suppressNextClick = false;
      return;
    }
    if (this.transformDistrictId) return;
    // 修路、铺设铁轨与地铁/公交拉线的点选与拖拽已统一在 onToolPointerUp 中处理，此处直接跳过避免重复
    if (this.isLinearBuildMode() || this.activeTool === 'metro' || this.activeTool === 'bus') return;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraRig.camera);

    if (this.activeTool === 'rail' && (this.railSubMode === 'passenger' || this.railSubMode === 'freight')) {
      const out = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.groundPlane, out)) {
        this.onPlaceRailStationCallback?.(this.railSubMode, out.x, out.z);
      }
      return;
    }

    if (this.activeTool === 'landmark') {
      const out = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(this.groundPlane, out)) {
        this.onPlaceLandmarkCallback?.(this.landmarkKind, out.x, out.z);
      }
      return;
    }

    if (this.activeTool === 'demolish') {
      // 拆改模式下：点地标/轨交站/铁路站仅单独拆除；点道路/铁轨/建筑执行拆除；点片区底板直接进入 8 手柄调整
      const targets = [
        ...this.railLayer.group.children,
        ...this.roadTransitLayer.group.children,
        ...this.buildingLayer.group.children,
        ...this.terrainLayer.group.children,
      ];
      const hits = this.raycaster.intersectObjects(targets, true);
      for (const hit of hits) {
        const { pickKind, pickId } = hit.object.userData as {
          pickKind?: InspectorData['kind'] | 'transitLine' | 'rail';
          pickId?: string;
        };
        if (pickKind === 'railStation' && pickId) {
          const wp = new THREE.Vector3();
          hit.object.getWorldPosition(wp);
          this.onDemolishCallback?.(wp.x, wp.z, undefined, undefined, pickId);
          return;
        }
        if (pickKind === 'landmark' && pickId) {
          const wp = new THREE.Vector3();
          hit.object.getWorldPosition(wp);
          this.onDemolishCallback?.(wp.x, wp.z, undefined, pickId);
          return;
        }
        if (pickKind === 'station') {
          this.onDemolishCallback?.(hit.object.position.x, hit.object.position.z, pickId);
          return;
        }
        if (pickKind === 'district' && pickId) {
          this.onTransformDistrictCallback?.(pickId);
          return;
        }
        if (pickKind === 'road' || pickKind === 'building' || pickKind === 'rail') {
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

  private updateSkyGradientTexture(top: THREE.Color, mid: THREE.Color, horizon: THREE.Color): void {
    if (!this.skyCanvas) {
      this.skyCanvas = document.createElement('canvas');
      this.skyCanvas.width = 2;
      this.skyCanvas.height = 128;
      this.skyTex = new THREE.CanvasTexture(this.skyCanvas);
      this.skyTex.colorSpace = THREE.SRGBColorSpace;
      this.scene.background = this.skyTex;
    }
    const ctx = this.skyCanvas.getContext('2d');
    if (!ctx || !this.skyTex) return;
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0.0, `#${top.getHexString()}`);
    grad.addColorStop(0.52, `#${mid.getHexString()}`);
    grad.addColorStop(1.0, `#${horizon.getHexString()}`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 2, 128);
    this.skyTex.needsUpdate = true;
  }

  private applyAtmosphereAtPhase(phase: number): void {
    const wrapped = ((phase % 1) + 1) % 1;
    const order: AtmospherePreset[] = ['morning', 'noon', 'dusk', 'sunset', 'blueHour', 'night'];
    const n = order.length;
    const scaled = wrapped * n;
    const idxA = Math.floor(scaled) % n;
    const idxB = (idxA + 1) % n;
    const t = scaled - Math.floor(scaled);
    const smoothT = t * t * (3 - 2 * t);

    const a = ATMOSPHERE_CONFIGS[order[idxA]];
    const b = ATMOSPHERE_CONFIGS[order[idxB]];

    const skyTop = new THREE.Color(a.skyTopHex).lerp(new THREE.Color(b.skyTopHex), smoothT);
    const skyMid = new THREE.Color(a.skyMidHex).lerp(new THREE.Color(b.skyMidHex), smoothT);
    const skyHorizon = new THREE.Color(a.skyHorizonHex).lerp(new THREE.Color(b.skyHorizonHex), smoothT);
    const fogCol = new THREE.Color(a.fogHex).lerp(new THREE.Color(b.fogHex), smoothT);
    const sunCol = new THREE.Color(a.sunColor).lerp(new THREE.Color(b.sunColor), smoothT);
    const hemiSky = new THREE.Color(a.hemiSky).lerp(new THREE.Color(b.hemiSky), smoothT);
    const hemiGround = new THREE.Color(a.hemiGround).lerp(new THREE.Color(b.hemiGround), smoothT);

    this.updateSkyGradientTexture(skyTop, skyMid, skyHorizon);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(fogCol);
    } else {
      this.scene.fog = new THREE.Fog(
        fogCol,
        Math.max(95, this.lastSyncedMapSize * 1.45),
        Math.max(195, this.lastSyncedMapSize * 2.95),
      );
    }
    this.sunLight.color.copy(sunCol);
    this.sunLight.intensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * smoothT;
    this.sunLight.position.set(
      a.sunPosition[0] + (b.sunPosition[0] - a.sunPosition[0]) * smoothT,
      a.sunPosition[1] + (b.sunPosition[1] - a.sunPosition[1]) * smoothT,
      a.sunPosition[2] + (b.sunPosition[2] - a.sunPosition[2]) * smoothT,
    );
    this.hemiLight.color.copy(hemiSky);
    this.hemiLight.groundColor.copy(hemiGround);
    this.hemiLight.intensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * smoothT;

    const emissive = a.emissiveBoost + (b.emissiveBoost - a.emissiveBoost) * smoothT;
    const warmTarget = Math.max(0, (emissive - 0.15) * 18);
    for (const pl of this.cityWarmLights) pl.intensity = warmTarget;

    // 连续平滑夜色 + 暮霞夕阳 + 蓝调三因子（水面映晚霞、白模紫橙撞色、蓝调丝绒冷暖交响）
    const nightFactor = a.nightFactor + (b.nightFactor - a.nightFactor) * smoothT;
    const sunsetFactor = a.sunsetFactor + (b.sunsetFactor - a.sunsetFactor) * smoothT;
    const blueHourFactor = a.blueHourFactor + (b.blueHourFactor - a.blueHourFactor) * smoothT;
    this.renderer.toneMappingExposure = 1.02 + sunsetFactor * 0.08 + blueHourFactor * 0.04;
    this.buildingLayer.setAtmosphereFactor(nightFactor, emissive);
    this.terrainLayer.setAtmosphereFactor(nightFactor, sunsetFactor, blueHourFactor);
    this.roadTransitLayer.setAtmosphereFactor(nightFactor);
    this.railLayer.setAtmosphereFactor(nightFactor);

    if (this.autoDayNight) {
      const nearestPreset = order[Math.round(scaled) % n];
      if (nearestPreset !== this.currentAtmosphere) {
        this.currentAtmosphere = nearestPreset;
        this.onAutoAtmosphereCallback?.(nearestPreset);
      }
    }
  }

  private updateDayNightCycle(dt: number): void {
    if (this.autoDayNight) {
      // 现实时间 240 秒（4 分钟）平滑循环一整天，加速仿真 4x 时绝不闪烁
      this.dayNightPhase = (this.dayNightPhase + dt / 240) % 1;
      this.applyAtmosphereAtPhase(this.dayNightPhase);
      return;
    }

    if (this.isTransitioningAtmosphere) {
      this.transitionElapsed += dt;
      const rawT = Math.min(1, this.transitionElapsed / this.transitionDuration);
      // 三次缓入缓出（easeInOutCubic），起步柔和、中段流畅、收尾沉静
      const ease = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
      this.dayNightPhase = ((this.transitionStartPhase + this.transitionDelta * ease) % 1 + 1) % 1;
      this.applyAtmosphereAtPhase(this.dayNightPhase);
      if (rawT >= 1) {
        this.isTransitioningAtmosphere = false;
      }
    }
  }

  private loop = () => {
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    this.updateDayNightCycle(dt);
    this.cameraRig.update(dt);
    this.buildingLayer.update(dt, this.cameraRig.getExtrudeFactor());
    this.roadTransitLayer.update(dt, this.simSpeed);
    this.railLayer.update(dt, this.simSpeed);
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
