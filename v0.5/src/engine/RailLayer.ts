import * as THREE from 'three';
import type { RailSegmentRenderItem, RailStationItem, SimSpeed } from '../types/world';

interface RailTrainVisual {
  curve: THREE.CatmullRomCurve3;
  curveLen: number;
  mesh: THREE.Group;
  t: number;
  dir: 1 | -1;
  worldSpeed: number;
  laneOffset: number;
}

const FREIGHT_DAY_COLORS = ['#6B8BA4', '#C9826B', '#7E9E89'] as const;
const FREIGHT_NIGHT_COLORS = ['#293A4D', '#523432', '#2E453B'] as const;

/**
 * v0.5.2 极简建筑沙盘铁路层：
 * - 256×256 严格等距无缝双轨碎石道砟 + 枕木 + 钢轨 CanvasTexture（硬件各向异性过滤 + 弧长等距 UV）
 * - 客运站（大跨度拱棚站房 + 暖光大厅玻璃 + 站台灯带 + 真实夜景暖光点光源）
 * - 货运站（钢架龙门吊 + 顶梁照明灯带 + 调度室暖窗 + 橙红警示灯 + 莫兰迪集装箱）
 * - 动车组（暖光车窗灯带 + 车头大灯 + 红色尾灯）与货运专列双轨右侧自动对开，完整适配连续 nightFactor 昼夜过渡
 */
export class RailLayer {
  public readonly group = new THREE.Group();
  private trackGroup = new THREE.Group();
  private stationGroup = new THREE.Group();
  private trainGroup = new THREE.Group();

  private lastTrackSig = '';
  private lastStationSig = '';
  private trains: RailTrainVisual[] = [];
  private stationLights: Array<{ light: THREE.PointLight; maxIntensity: number }> = [];
  private nightFactor = 0;
  private surfaceFaded = false;

  private trackBaseMat: THREE.MeshStandardMaterial;
  private trackTex: THREE.CanvasTexture;
  private pierMat: THREE.MeshStandardMaterial;
  private stationWallMat: THREE.MeshStandardMaterial;
  private stationPlatformMat: THREE.MeshStandardMaterial;
  private stationCanopyMat: THREE.MeshStandardMaterial;
  private stationWarmGlowMat: THREE.MeshStandardMaterial;
  private freightFloodMat: THREE.MeshStandardMaterial;
  private beaconMat: THREE.MeshStandardMaterial;
  private gantryMat: THREE.MeshStandardMaterial;
  private trainBodyMat: THREE.MeshStandardMaterial;
  private trainAccentMat: THREE.MeshStandardMaterial;
  private trainWindowMat: THREE.MeshStandardMaterial;
  private trainHeadlightMat: THREE.MeshStandardMaterial;
  private trainTaillightMat: THREE.MeshStandardMaterial;
  private freightMats: THREE.MeshStandardMaterial[];

  constructor(maxAnisotropy = 8) {
    this.trackTex = this.createRailBallastTexture(maxAnisotropy);
    this.trackBaseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      map: this.trackTex,
      roughness: 0.88,
      metalness: 0.08,
      transparent: true,
      opacity: 1.0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.pierMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#DDD7CC'),
      roughness: 0.9,
      transparent: true,
      opacity: 1.0,
    });
    this.stationWallMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F5F1E9'),
      roughness: 0.78,
      transparent: true,
      opacity: 1.0,
    });
    this.stationPlatformMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E3DDD2'),
      roughness: 0.85,
      transparent: true,
      opacity: 1.0,
    });
    this.stationCanopyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#DCE4EC'),
      roughness: 0.52,
      metalness: 0.14,
      transparent: true,
      opacity: 1.0,
    });
    this.stationWarmGlowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#64748B'),
      emissive: new THREE.Color('#FFD07A'),
      emissiveIntensity: 0,
      roughness: 0.3,
      transparent: true,
      opacity: 1.0,
    });
    this.freightFloodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#CBD5E1'),
      emissive: new THREE.Color('#FFE4AD'),
      emissiveIntensity: 0,
      roughness: 0.25,
      transparent: true,
      opacity: 1.0,
    });
    this.beaconMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#D97757'),
      emissive: new THREE.Color('#FF7A3D'),
      emissiveIntensity: 0,
      roughness: 0.3,
      transparent: true,
      opacity: 1.0,
    });
    this.gantryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#708499'),
      roughness: 0.58,
      metalness: 0.24,
      transparent: true,
      opacity: 1.0,
    });
    this.trainBodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F8FAFC'),
      emissive: new THREE.Color('#94A3B8'),
      emissiveIntensity: 0,
      roughness: 0.32,
      metalness: 0.14,
      transparent: true,
      opacity: 1.0,
    });
    this.trainAccentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0284C7'),
      roughness: 0.38,
      transparent: true,
      opacity: 1.0,
    });
    this.trainWindowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#334155'),
      emissive: new THREE.Color('#FFD782'),
      emissiveIntensity: 0,
      roughness: 0.2,
      transparent: true,
      opacity: 1.0,
    });
    this.trainHeadlightMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFF8E7'),
      emissive: new THREE.Color('#FFF1C2'),
      emissiveIntensity: 0.15,
      roughness: 0.15,
      transparent: true,
      opacity: 1.0,
    });
    this.trainTaillightMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#B91C1C'),
      emissive: new THREE.Color('#FF4D4F'),
      emissiveIntensity: 0.1,
      roughness: 0.2,
      transparent: true,
      opacity: 1.0,
    });
    this.freightMats = FREIGHT_DAY_COLORS.map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.8,
          transparent: true,
          opacity: 1.0,
        }),
    );

    this.group.add(this.trackGroup, this.stationGroup, this.trainGroup);
  }

  /**
   * 256×256 严格等距无缝双轨碎石道砟 + 枕木 + 双钢轨贴图
   * - 周期严格为 32px（256 / 8 = 32），首尾完美无缝拼接，彻底消除接缝宽距与摩尔纹
   * - 启用硬件各向异性过滤，2.5D 斜视角下枕木与钢轨始终清晰利落
   */
  private createRailBallastTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;

    // 1. 浅暖灰碎石道床 + 两侧柔和路肩收边
    ctx.fillStyle = '#DED8CC';
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#CFC8BA';
    ctx.fillRect(10, 0, size - 20, size);

    // 细腻碎石颗粒（确定性伪随机，保证无缝平铺）
    let s = 1337;
    const nextRand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 420; i++) {
      const gx = 12 + nextRand() * (size - 24);
      const gy = nextRand() * size;
      ctx.fillStyle = nextRand() > 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(92,86,76,0.12)';
      ctx.fillRect(gx, gy, 3, 3);
    }

    // 道床中线微暗分隔沟
    ctx.fillStyle = 'rgba(110,104,94,0.16)';
    ctx.fillRect(size / 2 - 4, 0, 8, size);

    // 2. 8 根严格等距枕木（步进 32px，与 256px 整除零接缝）
    const pitch = 32;
    for (let y = 11; y < size; y += pitch) {
      // 枕木微阴影
      ctx.fillStyle = 'rgba(65,60,52,0.22)';
      ctx.fillRect(24, y + 8, 86, 3);
      ctx.fillRect(146, y + 8, 86, 3);

      // 枕木本体（暖灰木/混凝土枕）
      ctx.fillStyle = '#8F877A';
      ctx.fillRect(24, y, 86, 8);
      ctx.fillRect(146, y, 86, 8);

      // 枕木顶面微高光
      ctx.fillStyle = 'rgba(248,245,238,0.22)';
      ctx.fillRect(24, y, 86, 2);
      ctx.fillRect(146, y, 86, 2);
    }

    // 3. 双轨四条清晰钢轨（深钢底 + 顶面亮银高光）
    const railCenters = [42, 92, 164, 214];
    for (const rx of railCenters) {
      ctx.fillStyle = '#4B5969';
      ctx.fillRect(rx - 4, 0, 8, size);
      ctx.fillStyle = '#CBD5E1';
      ctx.fillRect(rx - 1.5, 0, 3, size);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(16, Math.max(4, maxAnisotropy));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  public sync(segments: RailSegmentRenderItem[], stations: RailStationItem[]): void {
    const trackSig = segments
      .map(
        (s) =>
          `${s.id}:${s.points.length}:${s.isBridge ? 1 : 0}:${s.connectedToExternal ? 1 : 0}:${s.trafficLoad.toFixed(1)}`,
      )
      .join('|');
    if (trackSig !== this.lastTrackSig) {
      this.lastTrackSig = trackSig;
      this.rebuildTracks(segments, stations);
    }

    const stSig = stations
      .map((s) => `${s.id}:${s.kind}:${s.x.toFixed(1)},${s.z.toFixed(1)}:${s.rotation.toFixed(2)}`)
      .join('|');
    if (stSig !== this.lastStationSig) {
      this.lastStationSig = stSig;
      this.rebuildStations(stations);
      this.applyStationLightIntensities();
    }
  }

  /** 弧长等距参数化 UV Ribbon，确保曲线段枕木间距与直线段 100% 一致 */
  private createUVRibbonGeometry(
    curve: THREE.CatmullRomCurve3,
    width: number,
    segments: number,
    repeatV: number,
  ): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const half = width / 2;
    const up = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const pt = curve.getPointAt(u);
      const tan = curve.getTangentAt(u).normalize();
      const side = new THREE.Vector3().crossVectors(tan, up).normalize();

      positions.push(
        pt.x - side.x * half,
        pt.y,
        pt.z - side.z * half,
        pt.x + side.x * half,
        pt.y,
        pt.z + side.z * half,
      );
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(0, u * repeatV, 1, u * repeatV);

      if (i < segments) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  private rebuildTracks(segments: RailSegmentRenderItem[], stations: RailStationItem[]): void {
    this.trackGroup.clear();
    this.trainGroup.clear();
    this.trains = [];

    const hasFreight = stations.some((s) => s.kind === 'freight');

    for (const seg of segments) {
      if (seg.points.length < 2) continue;
      const vecs = seg.points.map(([x, y, z]) => new THREE.Vector3(x, y + 0.045, z));
      const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
      const len = Math.max(1, curve.getLength());
      // 每 3.2 世界单位平铺 1 张 256px 贴图（8 根枕木，每根间距 0.40 格，比例舒展清晰）
      const geo = this.createUVRibbonGeometry(curve, 1.1, Math.max(18, Math.round(len * 1.6)), len / 3.2);
      const mesh = new THREE.Mesh(geo, this.trackBaseMat);
      mesh.receiveShadow = true;
      mesh.castShadow = seg.isBridge;
      mesh.userData = { pickKind: 'rail', pickId: seg.id };
      this.trackGroup.add(mesh);

      // 跨水铁路桥墩
      if (seg.isBridge) {
        for (let i = 1; i < 5; i++) {
          const pt = curve.getPointAt(i / 5);
          if (pt.y > 0.35) {
            const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, pt.y - 0.06, 10), this.pierMat);
            pier.position.set(pt.x, (pt.y - 0.06) / 2, pt.z);
            pier.castShadow = true;
            this.trackGroup.add(pier);
          }
        }
      }

      // 接通外部国铁或有车站的轨段上运行双向动车/货列
      if (seg.trafficLoad > 0.05 && len >= 6) {
        const passTrain = this.createPassengerTrainMesh();
        this.trainGroup.add(passTrain);
        this.trains.push({
          curve,
          curveLen: len,
          mesh: passTrain,
          t: 0.15,
          dir: 1,
          worldSpeed: 6.2,
          laneOffset: 0.25,
        });

        const revTrain = hasFreight ? this.createFreightTrainMesh() : this.createPassengerTrainMesh();
        this.trainGroup.add(revTrain);
        this.trains.push({
          curve,
          curveLen: len,
          mesh: revTrain,
          t: 0.85,
          dir: -1,
          worldSpeed: hasFreight ? 4.4 : 6.2,
          laneOffset: 0.25,
        });
      }
    }
  }

  private createPassengerTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    // 车体
    const car = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.26, 2.25), this.trainBodyMat);
    car.position.y = 0.15;
    car.castShadow = true;
    // 蓝色彩带腰线
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.335, 0.045, 2.18), this.trainAccentMat);
    stripe.position.y = 0.1;
    // 两侧暖光车窗带（夜景亮起温馨暖光）
    const windows = new THREE.Mesh(new THREE.BoxGeometry(0.336, 0.075, 1.92), this.trainWindowMat);
    windows.position.y = 0.185;
    // 前灯（+Z 为行进方向）+ 红色尾灯（-Z）
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.065, 0.05), this.trainHeadlightMat);
    headlight.position.set(0, 0.13, 1.13);
    const taillight = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.05, 0.04), this.trainTaillightMat);
    taillight.position.set(0, 0.13, -1.13);

    g.add(car, stripe, windows, headlight, taillight);
    return g;
  }

  private createFreightTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    // 机车头
    const loco = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, 0.68), this.gantryMat);
    loco.position.set(0, 0.16, 0.92);
    loco.castShadow = true;
    // 机车驾驶室暖窗 + 前照灯
    const cabWin = new THREE.Mesh(new THREE.BoxGeometry(0.335, 0.07, 0.24), this.trainWindowMat);
    cabWin.position.set(0, 0.21, 1.02);
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.06, 0.04), this.trainHeadlightMat);
    headlight.position.set(0, 0.13, 1.265);
    g.add(loco, cabWin, headlight);

    for (let i = 0; i < 3; i++) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.3, 0.24, 0.62),
        this.freightMats[i % this.freightMats.length],
      );
      box.position.set(0, 0.14, 0.15 - i * 0.72);
      box.castShadow = true;
      g.add(box);
    }

    // 末节车厢红尾灯
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.04), this.trainTaillightMat);
    tail.position.set(0, 0.13, -1.61);
    g.add(tail);
    return g;
  }

  private rebuildStations(stations: RailStationItem[]): void {
    this.stationGroup.clear();
    this.stationLights = [];

    for (const st of stations) {
      const g = new THREE.Group();
      const bindPick = (m: THREE.Object3D) => {
        m.userData = { pickKind: 'railStation', pickId: st.id };
        return m;
      };

      if (st.kind === 'passenger') {
        // 极简大跨度拱棚客运站房 + 双侧站台 + 暖光玻璃幕墙与站台灯带 + 夜景暖光点光源
        const base = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.75, 0.14, 3.9), this.stationWallMat));
        base.position.y = 0.07;
        base.receiveShadow = true;
        g.add(base);

        // 双侧高架站台
        for (const px of [-0.96, 0.96]) {
          const plat = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.14, 3.7), this.stationPlatformMat));
          plat.position.set(px, 0.2, 0);
          plat.receiveShadow = true;
          g.add(plat);

          // 站台内缘暖光安全灯带
          const strip = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 3.45), this.stationWarmGlowMat));
          strip.position.set(px > 0 ? px - 0.3 : px + 0.3, 0.28, 0);
          g.add(strip);
        }

        // 拱棚主屋面
        const roofGeo = new THREE.CylinderGeometry(1.26, 1.26, 3.45, 20, 1, false, 0, Math.PI);
        roofGeo.rotateZ(Math.PI / 2);
        roofGeo.rotateY(Math.PI / 2);
        const roof = bindPick(new THREE.Mesh(roofGeo, this.stationCanopyMat));
        roof.position.y = 0.56;
        roof.scale.set(1, 0.58, 1);
        roof.castShadow = true;
        roof.receiveShadow = true;
        g.add(roof);

        // 拱棚结构钢肋与两端玻璃透光山墙（夜景透出温馨琥珀光）
        for (const gz of [-1.68, 0, 1.68]) {
          const rib = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.09, 0.09), this.gantryMat));
          rib.position.set(0, 0.56, gz);
          g.add(rib);
        }
        for (const gz of [-1.62, 1.62]) {
          const glass = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.42, 0.08), this.stationWarmGlowMat));
          glass.position.set(0, 0.62, gz);
          g.add(glass);
        }

        // 顶部采光天窗灯带
        const skylight = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.06, 3.15), this.stationWarmGlowMat));
        skylight.position.set(0, 1.29, 0);
        g.add(skylight);

        // 站房内真实暖光点光源（仅夜晚点亮，照亮站台与过站动车）
        const pl = new THREE.PointLight('#FFCC7A', 0, 9.5, 1.8);
        pl.position.set(0, 1.05, 0);
        g.add(pl);
        this.stationLights.push({ light: pl, maxIntensity: 4.8 });
      } else {
        // 极简工业货运编组站：混凝土地坪 + 钢架龙门吊 + 顶梁泛光灯带 + 调度室暖窗 + 莫兰迪集装箱
        const pad = bindPick(new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.12, 4.3), this.stationPlatformMat));
        pad.position.y = 0.06;
        pad.receiveShadow = true;
        g.add(pad);

        // 龙门吊双跨横梁 + 顶梁照明灯带 + 顶部橙红警示灯
        for (const zOff of [-0.95, 0.95]) {
          const beam = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.14, 0.16), this.gantryMat));
          beam.position.set(0, 1.38, zOff);
          beam.castShadow = true;
          g.add(beam);

          // 龙门吊下缘泛光灯条
          const flood = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.05, 0.1), this.freightFloodMat));
          flood.position.set(0, 1.29, zOff);
          g.add(flood);

          for (const xOff of [-1.28, 1.28]) {
            const leg = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.38, 0.14), this.gantryMat));
            leg.position.set(xOff, 0.69, zOff);
            leg.castShadow = true;
            g.add(leg);

            const beacon = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.09, 0.1), this.beaconMat));
            beacon.position.set(xOff, 1.5, zOff);
            g.add(beacon);
          }
        }

        // 编组调度室 + 暖光观测窗
        const office = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.56, 1.05), this.stationWallMat));
        office.position.set(-1.12, 0.4, -1.28);
        office.castShadow = true;
        g.add(office);
        const officeWin = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.69, 0.16, 0.82), this.stationWarmGlowMat));
        officeWin.position.set(-1.12, 0.52, -1.28);
        g.add(officeWin);

        // 莫兰迪集装箱堆场
        const stacks: Array<[number, number, number, number]> = [
          [0.98, 0.25, -1.15, 0],
          [0.98, 0.25, 0.05, 1],
          [0.98, 0.55, -0.55, 2],
          [-0.98, 0.25, 0.9, 2],
        ];
        for (const [cx, cy, cz, mi] of stacks) {
          const box = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.28, 0.92), this.freightMats[mi]));
          box.position.set(cx, cy, cz);
          box.castShadow = true;
          g.add(box);
        }

        // 货场龙门吊顶灯真实点光源（夜晚洒下暖白作业光）
        const pl = new THREE.PointLight('#FFE2A8', 0, 10.5, 1.8);
        pl.position.set(0, 1.32, 0);
        g.add(pl);
        this.stationLights.push({ light: pl, maxIntensity: 4.0 });
      }

      g.position.set(st.x, st.baseY, st.z);
      g.rotation.y = st.rotation;
      this.stationGroup.add(g);
    }
  }

  private applyStationLightIntensities(): void {
    const dim = this.surfaceFaded ? 0 : 1;
    // 黄昏后半段起平滑渐亮，夜晚达到满氛围亮度
    const glowFactor = Math.max(0, (this.nightFactor - 0.1) / 0.9);
    for (const item of this.stationLights) {
      item.light.intensity = item.maxIntensity * glowFactor * dim;
    }
  }

  public update(dt: number, simSpeed: SimSpeed): void {
    if (simSpeed === 0) return;
    const speedMult = Math.min(2.2, simSpeed);
    const up = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3();

    for (const tr of this.trains) {
      const dtParam = (tr.worldSpeed * speedMult * dt) / tr.curveLen;
      tr.t += dtParam * tr.dir;
      if (tr.t > 1) tr.t -= 1;
      if (tr.t < 0) tr.t += 1;

      const pt = tr.curve.getPointAt(tr.t);
      const tan = tr.curve.getTangentAt(tr.t).normalize();
      if (tr.dir === -1) tan.negate();
      side.crossVectors(tan, up).normalize();
      tr.mesh.position.set(pt.x + side.x * tr.laneOffset, pt.y + 0.04, pt.z + side.z * tr.laneOffset);
      tr.mesh.lookAt(
        tr.mesh.position.x + tan.x,
        tr.mesh.position.y + tan.y,
        tr.mesh.position.z + tan.z,
      );
    }
  }

  public setAtmosphereFactor(nightFactor: number): void {
    const f = Math.max(0, Math.min(1, nightFactor));
    this.nightFactor = f;
    const glowF = Math.max(0, (f - 0.08) / 0.92);

    this.trackBaseMat.color.set('#FFFFFF').lerp(new THREE.Color('#4A5C75'), f);
    this.pierMat.color.set('#DDD7CC').lerp(new THREE.Color('#2E3E54'), f);
    this.stationWallMat.color.set('#F5F1E9').lerp(new THREE.Color('#34455C'), f);
    this.stationPlatformMat.color.set('#E3DDD2').lerp(new THREE.Color('#2B394D'), f);
    this.stationCanopyMat.color.set('#DCE4EC').lerp(new THREE.Color('#3D506B'), f);
    this.gantryMat.color.set('#708499').lerp(new THREE.Color('#2D3C50'), f);
    this.trainBodyMat.color.set('#F8FAFC').lerp(new THREE.Color('#CBD5E1'), f * 0.65);
    this.trainBodyMat.emissiveIntensity = glowF * 0.14;
    this.trainAccentMat.color.set('#0284C7').lerp(new THREE.Color('#38BDF8'), f * 0.35);

    // 夜景发光层（客运站暖光玻璃/站台灯带、货运泛光灯/警示灯、列车车窗/前大灯/红尾灯）
    this.stationWarmGlowMat.color.set('#64748B').lerp(new THREE.Color('#FFE09E'), glowF);
    this.stationWarmGlowMat.emissiveIntensity = glowF * 1.85;
    this.freightFloodMat.color.set('#CBD5E1').lerp(new THREE.Color('#FFF0C9'), glowF);
    this.freightFloodMat.emissiveIntensity = glowF * 1.9;
    this.beaconMat.emissiveIntensity = glowF * 1.6;
    this.trainWindowMat.color.set('#334155').lerp(new THREE.Color('#FFE3A3'), glowF);
    this.trainWindowMat.emissiveIntensity = glowF * 1.75;
    this.trainHeadlightMat.emissiveIntensity = 0.15 + glowF * 2.4;
    this.trainTaillightMat.emissiveIntensity = 0.1 + glowF * 1.85;

    for (let i = 0; i < this.freightMats.length; i++) {
      this.freightMats[i].color
        .set(FREIGHT_DAY_COLORS[i])
        .lerp(new THREE.Color(FREIGHT_NIGHT_COLORS[i]), f);
    }

    this.applyStationLightIntensities();
  }

  public setSurfaceFaded(faded: boolean): void {
    this.surfaceFaded = faded;
    const op = faded ? 0.2 : 1.0;
    const dw = !faded;
    for (const m of [
      this.trackBaseMat,
      this.pierMat,
      this.stationWallMat,
      this.stationPlatformMat,
      this.stationCanopyMat,
      this.stationWarmGlowMat,
      this.freightFloodMat,
      this.beaconMat,
      this.gantryMat,
      this.trainBodyMat,
      this.trainAccentMat,
      this.trainWindowMat,
      this.trainHeadlightMat,
      this.trainTaillightMat,
      ...this.freightMats,
    ]) {
      m.opacity = op;
      m.depthWrite = dw;
    }
    this.trainGroup.visible = !faded;
    this.applyStationLightIntensities();
  }
}
