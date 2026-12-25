import * as THREE from 'three';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import type {
  AtmospherePreset,
  InspectorData,
  OverlayMode,
  QualityPreset,
  RenderSnapshot,
  SimSpeed,
  ViewMode,
} from '../types/world';
import { BuildingLayer } from './BuildingLayer';
import { CameraRig } from './CameraRig';
import { RoadTransitLayer } from './RoadTransitLayer';
import { TerrainLayer } from './TerrainLayer';

/**
 * 原生 Three.js 主渲染引擎（独立于 React 生命周期）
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
  private rafId: number | null = null;
  private lastTime = performance.now();
  private simSpeed: SimSpeed = 1;

  private onPickCallback?: (kind: InspectorData['kind'], id: string) => void;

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

    // 柔光双光源体系
    this.hemiLight = new THREE.HemisphereLight('#F5F7FA', '#E5E0D6', 0.9);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#FFFFFF', 1.3);
    this.sunLight.position.set(36, 72, 32);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 180;
    const d = 34;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    // 夜景/黄昏专属柔和城市暖光点光源（照亮 CBD、星河湾与松林坡氛围，白天强度为 0）
    const lightSpots: Array<[number, number, number, string]> = [
      [2, 9, -2, '#FFD28E'], // 中央 TOD 暖金光晕
      [-13, 7, -2, '#FFE0AE'], // 星河湾暖光
      [12, 8, -14, '#B9DCFF'], // 松林大学城清冷科研光
      [13, 6, 5, '#FFCC80'], // 东郊里烟火暖光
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

    this.setAtmosphere('noon');
    window.addEventListener('resize', this.handleResize);
    this.loop();
  }

  public setOnPick(cb: (kind: InspectorData['kind'], id: string) => void): void {
    this.onPickCallback = cb;
  }

  public syncSnapshot(snapshot: RenderSnapshot): void {
    this.terrainLayer.syncDistricts(snapshot.districts);
    this.buildingLayer.syncBuildings(snapshot.buildings);
    this.roadTransitLayer.sync(snapshot.roads, snapshot.transitLines);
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
    for (const pl of this.cityWarmLights) {
      pl.intensity = warmIntensity;
    }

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

  private handleClick = (ndcX: number, ndcY: number) => {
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
        pickKind?: InspectorData['kind'];
        pickId?: string;
      };
      if (pickKind && pickId) {
        this.onPickCallback(pickKind, pickId);
        return;
      }
    }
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
    window.removeEventListener('resize', this.handleResize);
    this.cameraRig.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
