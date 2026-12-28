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

const FREIGHT_DAY_COLORS = ['#E4D8C6', '#CFDCE6', '#D2E0D4'] as const;
const FREIGHT_NIGHT_COLORS = ['#4A4744', '#37485A', '#354A42'] as const;

/**
 * v0.5.2 高德地图图例风 + 建筑白模铁路层：
 * - 铁轨采用高德/建筑总平图经典「暖灰 ↔ 象牙白相间虚线」地图图例贴图（256×256 整除无缝 + 硬件各向异性过滤 + 弧长等距 UV）
 * - 客运站采用纯白现代悬挑建筑白模站房 + 连续玻璃长窗 + 夜景暖琥珀氛围光
 * - 货运站采用浅暖灰纤细白模龙门架 + 极淡粉彩集装箱块 + 夜景克制暖白作业光
 * - 沿铁轨两侧合批生成夜景暖金氛围路灯与柔和光晕（仅 2 Draw Call，白天自动隐藏、黄昏至夜景丝滑渐亮）
 */
export class RailLayer {
  public readonly group = new THREE.Group();
  private trackGroup = new THREE.Group();
  private stationGroup = new THREE.Group();
  private trainGroup = new THREE.Group();
  private lampGroup = new THREE.Group();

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

  private lampHeadMat: THREE.MeshBasicMaterial;
  private lampHaloMat: THREE.MeshBasicMaterial;
  private lampHaloTex: THREE.CanvasTexture;

  constructor(maxAnisotropy = 8) {
    this.trackTex = this.createCartographicRailTexture(maxAnisotropy);
    this.trackBaseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      map: this.trackTex,
      emissive: new THREE.Color('#9BB4D4'),
      emissiveMap: this.trackTex,
      emissiveIntensity: 0,
      roughness: 0.9,
      metalness: 0.02,
      transparent: true,
      opacity: 1.0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.pierMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E6E1D7'),
      roughness: 0.9,
      transparent: true,
      opacity: 1.0,
    });
    this.stationWallMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FAF6F0'),
      roughness: 0.82,
      transparent: true,
      opacity: 1.0,
    });
    this.stationPlatformMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ECE7DE'),
      roughness: 0.86,
      transparent: true,
      opacity: 1.0,
    });
    this.stationCanopyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F7F4EE'),
      roughness: 0.72,
      metalness: 0.04,
      transparent: true,
      opacity: 1.0,
    });
    this.stationWarmGlowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#9AAAB8'),
      emissive: new THREE.Color('#FFD384'),
      emissiveIntensity: 0,
      roughness: 0.28,
      transparent: true,
      opacity: 1.0,
    });
    this.freightFloodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E2E6EA'),
      emissive: new THREE.Color('#FFE6B3'),
      emissiveIntensity: 0,
      roughness: 0.25,
      transparent: true,
      opacity: 1.0,
    });
    this.beaconMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E09B7D'),
      emissive: new THREE.Color('#FF945E'),
      emissiveIntensity: 0,
      roughness: 0.35,
      transparent: true,
      opacity: 1.0,
    });
    this.gantryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#CFCAC0'),
      roughness: 0.72,
      metalness: 0.08,
      transparent: true,
      opacity: 1.0,
    });
    this.trainBodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      emissive: new THREE.Color('#CBD5E1'),
      emissiveIntensity: 0,
      roughness: 0.36,
      metalness: 0.06,
      transparent: true,
      opacity: 1.0,
    });
    this.trainAccentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#38BDF8'),
      roughness: 0.42,
      transparent: true,
      opacity: 1.0,
    });
    this.trainWindowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#64748B'),
      emissive: new THREE.Color('#FFD98A'),
      emissiveIntensity: 0,
      roughness: 0.22,
      transparent: true,
      opacity: 1.0,
    });
    this.trainHeadlightMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFF8E7'),
      emissive: new THREE.Color('#FFF0C2'),
      emissiveIntensity: 0.12,
      roughness: 0.18,
      transparent: true,
      opacity: 1.0,
    });
    this.trainTaillightMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#C85A5A'),
      emissive: new THREE.Color('#FF5A5F'),
      emissiveIntensity: 0.08,
      roughness: 0.22,
      transparent: true,
      opacity: 1.0,
    });
    this.freightMats = FREIGHT_DAY_COLORS.map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.84,
          transparent: true,
          opacity: 1.0,
        }),
    );

    this.lampHaloTex = this.createSoftGlowTexture();
    this.lampHeadMat = new THREE.MeshBasicMaterial({
      color: '#FFE4A3',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.lampHaloMat = new THREE.MeshBasicMaterial({
      map: this.lampHaloTex,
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
    this.lampGroup.visible = false;

    this.group.add(this.trackGroup, this.stationGroup, this.trainGroup, this.lampGroup);
  }

  /**
   * 高德 / 建筑总平图经典铁路图例贴图（256×256 严格等距无缝）：
   * - 哑光浅暖纸灰轨道底带 + 极细外边线
   * - 中间干净利落的「暖石灰 ↔ 象牙白」相间虚线节拍（每 64px 一完整周期，256 整除零接缝）
   */
  private createCartographicRailTexture(maxAnisotropy: number): THREE.CanvasTexture {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;

    // 1. 浅暖纸灰路基边带（极轻柔和贴纸）
    ctx.fillStyle = '#EEEAE2';
    ctx.fillRect(0, 0, size, size);

    // 两侧柔和浅灰细描边
    ctx.fillStyle = '#C9C4BB';
    ctx.fillRect(14, 0, 7, size);
    ctx.fillRect(size - 21, 0, 7, size);

    // 2. 中央图例轨道槽（高德风格「浅灰 ↔ 纯白」相间长虚线：每 128px 一完整周期）
    const bandX = 42;
    const bandW = size - 84;
    ctx.fillStyle = '#C2BDB4';
    ctx.fillRect(bandX - 6, 0, bandW + 12, size);

    const period = 128;
    for (let y = 0; y < size; y += period) {
      ctx.fillStyle = '#B7B2A9';
      ctx.fillRect(bandX, y, bandW, period / 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(bandX, y + period / 2, bandW, period / 2);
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

  private createSoftGlowTexture(): THREE.CanvasTexture {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 224, 154, 0.95)');
    grad.addColorStop(0.35, 'rgba(255, 200, 112, 0.45)');
    grad.addColorStop(0.75, 'rgba(255, 184, 88, 0.12)');
    grad.addColorStop(1, 'rgba(255, 184, 88, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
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

  /** 弧长等距参数化 UV Ribbon，确保曲线段图例虚线与直线段 100% 等长 */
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
    this.lampGroup.clear();
    this.trains = [];

    const hasFreight = stations.some((s) => s.kind === 'freight');
    const lampPositions: Array<{ x: number; y: number; z: number }> = [];
    const up = new THREE.Vector3(0, 1, 0);
    const sideVec = new THREE.Vector3();

    for (const seg of segments) {
      if (seg.points.length < 2) continue;
      const vecs = seg.points.map(([x, y, z]) => new THREE.Vector3(x, y + 0.045, z));
      const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
      const len = Math.max(1, curve.getLength());
      // 纤细高德铁路图例线（宽 0.56，每 6.4 格平铺 2 组黑白节拍，单段黑白长 1.6 格）
      const geo = this.createUVRibbonGeometry(curve, 0.56, Math.max(18, Math.round(len * 1.5)), len / 6.4);
      const mesh = new THREE.Mesh(geo, this.trackBaseMat);
      mesh.receiveShadow = true;
      mesh.castShadow = seg.isBridge;
      mesh.userData = { pickKind: 'rail', pickId: seg.id };
      this.trackGroup.add(mesh);

      // 沿铁轨两侧交错生成夜景氛围路灯点位（每 4.6 格一盏，避开隧道）
      if (!seg.isTunnel && len >= 4) {
        const lampStep = 4.6;
        const count = Math.floor(len / lampStep);
        for (let i = 1; i <= count; i++) {
          const u = (i * lampStep) / len;
          if (u < 0.06 || u > 0.94) continue;
          const pt = curve.getPointAt(u);
          const tan = curve.getTangentAt(u).normalize();
          sideVec.crossVectors(tan, up).normalize();
          const dirSign = i % 2 === 0 ? 1 : -1;
          lampPositions.push({
            x: pt.x + sideVec.x * 0.44 * dirSign,
            y: pt.y,
            z: pt.z + sideVec.z * 0.44 * dirSign,
          });
        }
      }

      // 跨水铁路桥墩
      if (seg.isBridge) {
        for (let i = 1; i < 5; i++) {
          const pt = curve.getPointAt(i / 5);
          if (pt.y > 0.35) {
            const pier = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.19, pt.y - 0.06, 10), this.pierMat);
            pier.position.set(pt.x, (pt.y - 0.06) / 2, pt.z);
            pier.castShadow = true;
            this.trackGroup.add(pier);
          }
        }
      }

      // 接通外部国铁或有车站的轨段上运行双向极简白模动车/货列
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
          laneOffset: 0.21,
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
          laneOffset: 0.21,
        });
      }
    }

    // 批量实例化铁路夜景氛围路灯（仅 2 Draw Call：发光灯珠 + 柔和地面光晕；固定高 renderOrder 杜绝任意视角透明排序丢失）
    if (lampPositions.length > 0) {
      const headGeo = new THREE.SphereGeometry(0.1, 8, 6);
      const haloGeo = new THREE.PlaneGeometry(2.2, 2.2);
      haloGeo.rotateX(-Math.PI / 2);

      const headInst = new THREE.InstancedMesh(headGeo, this.lampHeadMat, lampPositions.length);
      const haloInst = new THREE.InstancedMesh(haloGeo, this.lampHaloMat, lampPositions.length);
      headInst.frustumCulled = false;
      haloInst.frustumCulled = false;
      haloInst.renderOrder = 25;
      headInst.renderOrder = 26;

      const dummy = new THREE.Object3D();
      for (let i = 0; i < lampPositions.length; i++) {
        const p = lampPositions[i];
        dummy.position.set(p.x, p.y + 0.42, p.z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        headInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(p.x, p.y + 0.09, p.z);
        dummy.updateMatrix();
        haloInst.setMatrixAt(i, dummy.matrix);
      }
      headInst.instanceMatrix.needsUpdate = true;
      haloInst.instanceMatrix.needsUpdate = true;
      this.lampGroup.add(headInst, haloInst);
    }
  }

  private createPassengerTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    const car = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 2.15), this.trainBodyMat);
    car.position.y = 0.13;
    car.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.295, 0.036, 2.08), this.trainAccentMat);
    stripe.position.y = 0.09;
    const windows = new THREE.Mesh(new THREE.BoxGeometry(0.296, 0.065, 1.84), this.trainWindowMat);
    windows.position.y = 0.16;
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.055, 0.04), this.trainHeadlightMat);
    headlight.position.set(0, 0.11, 1.08);
    const taillight = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.045, 0.04), this.trainTaillightMat);
    taillight.position.set(0, 0.11, -1.08);
    g.add(car, stripe, windows, headlight, taillight);
    return g;
  }

  private createFreightTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    const loco = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.64), this.gantryMat);
    loco.position.set(0, 0.14, 0.88);
    loco.castShadow = true;
    const cabWin = new THREE.Mesh(new THREE.BoxGeometry(0.295, 0.06, 0.22), this.trainWindowMat);
    cabWin.position.set(0, 0.185, 0.98);
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.055, 0.04), this.trainHeadlightMat);
    headlight.position.set(0, 0.11, 1.21);
    g.add(loco, cabWin, headlight);

    for (let i = 0; i < 3; i++) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.21, 0.58),
        this.freightMats[i % this.freightMats.length],
      );
      box.position.set(0, 0.125, 0.14 - i * 0.68);
      box.castShadow = true;
      g.add(box);
    }

    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.045, 0.04), this.trainTaillightMat);
    tail.position.set(0, 0.11, -1.52);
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
        // 现代极简建筑白模客运站：暖象牙白超薄悬挑屋面 + 双侧浅米石站台 + 通透玻璃长窗带
        const base = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.75, 0.12, 3.85), this.stationPlatformMat));
        base.position.y = 0.06;
        base.receiveShadow = true;
        g.add(base);

        // 双侧极简白模站台 + 内缘暖光安全灯带
        for (const px of [-0.94, 0.94]) {
          const plat = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.13, 3.65), this.stationWallMat));
          plat.position.set(px, 0.18, 0);
          plat.receiveShadow = true;
          g.add(plat);

          const strip = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.035, 3.35), this.stationWarmGlowMat));
          strip.position.set(px > 0 ? px - 0.32 : px + 0.32, 0.255, 0);
          g.add(strip);
        }

        // 极简白色立柱支撑（纤细建筑柱廊）
        for (const px of [-1.14, 1.14]) {
          for (const pz of [-1.35, 0, 1.35]) {
            const col = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.64, 0.1), this.stationWallMat));
            col.position.set(px, 0.54, pz);
            col.castShadow = true;
            g.add(col);
          }
        }

        // 连续玻璃长窗幕墙带（白天淡雾蓝灰、夜晚暖琥珀透光）
        for (const px of [-1.06, 1.06]) {
          const glassWall = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 2.85), this.stationWarmGlowMat));
          glassWall.position.set(px, 0.56, 0);
          g.add(glassWall);
        }

        // 超薄悬挑白色现代屋面 + 错层采光顶盖
        const mainRoof = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.92, 0.11, 3.68), this.stationCanopyMat));
        mainRoof.position.y = 0.88;
        mainRoof.castShadow = true;
        mainRoof.receiveShadow = true;
        g.add(mainRoof);

        const upperDeck = bindPick(new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.12, 2.75), this.stationWallMat));
        upperDeck.position.y = 1.01;
        upperDeck.castShadow = true;
        g.add(upperDeck);

        // 屋脊极简天窗发光带
        const skylight = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.04, 2.45), this.stationWarmGlowMat));
        skylight.position.y = 1.08;
        g.add(skylight);

        // 站房内真实暖光点光源
        const pl = new THREE.PointLight('#FFCF80', 0, 10, 1.8);
        pl.position.set(0, 0.78, 0);
        g.add(pl);
        this.stationLights.push({ light: pl, maxIntensity: 4.5 });
      } else {
        // 极简浅灰白模物流港：浅水泥台基 + 纤细暖灰龙门框 + 低饱和粉彩集装箱 + 白色调度盒
        const pad = bindPick(new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.11, 4.15), this.stationPlatformMat));
        pad.position.y = 0.055;
        pad.receiveShadow = true;
        g.add(pad);

        // 纤细浅暖灰白模龙门架 + 顶梁暖白作业灯条 + 顶部微弱提示灯
        for (const zOff of [-0.92, 0.92]) {
          const beam = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.1, 0.11), this.gantryMat));
          beam.position.set(0, 1.18, zOff);
          beam.castShadow = true;
          g.add(beam);

          const flood = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.04, 0.08), this.freightFloodMat));
          flood.position.set(0, 1.11, zOff);
          g.add(flood);

          for (const xOff of [-1.24, 1.24]) {
            const leg = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.18, 0.1), this.gantryMat));
            leg.position.set(xOff, 0.59, zOff);
            leg.castShadow = true;
            g.add(leg);

            const beacon = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.08), this.beaconMat));
            beacon.position.set(xOff, 1.26, zOff);
            g.add(beacon);
          }
        }

        // 极简白模调度盒 + 暖光长窗
        const office = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.48, 1.02), this.stationWallMat));
        office.position.set(-1.1, 0.35, -1.25);
        office.castShadow = true;
        g.add(office);
        const officeWin = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.13, 0.8), this.stationWarmGlowMat));
        officeWin.position.set(-1.1, 0.46, -1.25);
        g.add(officeWin);

        // 极淡莫兰迪粉彩集装箱块（与全城白模明度统一）
        const stacks: Array<[number, number, number, number]> = [
          [0.96, 0.22, -1.12, 0],
          [0.96, 0.22, 0.04, 1],
          [0.96, 0.48, -0.54, 2],
          [-0.96, 0.22, 0.88, 2],
        ];
        for (const [cx, cy, cz, mi] of stacks) {
          const box = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.24, 0.88), this.freightMats[mi]));
          box.position.set(cx, cy, cz);
          box.castShadow = true;
          g.add(box);
        }

        const pl = new THREE.PointLight('#FFE3AC', 0, 10.5, 1.8);
        pl.position.set(0, 1.14, 0);
        g.add(pl);
        this.stationLights.push({ light: pl, maxIntensity: 3.8 });
      }

      g.position.set(st.x, st.baseY, st.z);
      g.rotation.y = st.rotation;
      this.stationGroup.add(g);
    }
  }

  private applyStationLightIntensities(): void {
    const dim = this.surfaceFaded ? 0 : 1;
    const glowFactor = Math.max(0, (this.nightFactor - 0.1) / 0.9);
    for (const item of this.stationLights) {
      item.light.intensity = item.maxIntensity * glowFactor * dim;
    }
    const lampOpacity = glowFactor * dim;
    this.lampGroup.visible = lampOpacity > 0.02;
    this.lampHeadMat.opacity = lampOpacity * 0.92;
    this.lampHaloMat.opacity = lampOpacity * 0.42;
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

    this.trackBaseMat.color.set('#FFFFFF').lerp(new THREE.Color('#5E7596'), f);
    this.trackBaseMat.emissiveIntensity = f * 0.38;
    this.pierMat.color.set('#E6E1D7').lerp(new THREE.Color('#304158'), f);
    this.stationWallMat.color.set('#FAF6F0').lerp(new THREE.Color('#3B4D66'), f);
    this.stationPlatformMat.color.set('#ECE7DE').lerp(new THREE.Color('#2E3E54'), f);
    this.stationCanopyMat.color.set('#F7F4EE').lerp(new THREE.Color('#435672'), f);
    this.gantryMat.color.set('#CFCAC0').lerp(new THREE.Color('#3B4D66'), f);
    this.trainBodyMat.color.set('#FFFFFF').lerp(new THREE.Color('#D5DFEA'), f * 0.6);
    this.trainBodyMat.emissiveIntensity = glowF * 0.14;
    this.trainAccentMat.color.set('#38BDF8').lerp(new THREE.Color('#7DD3FC'), f * 0.3);

    this.stationWarmGlowMat.color.set('#9AAAB8').lerp(new THREE.Color('#FFE2A3'), glowF);
    this.stationWarmGlowMat.emissiveIntensity = glowF * 1.85;
    this.freightFloodMat.color.set('#E2E6EA').lerp(new THREE.Color('#FFF0C9'), glowF);
    this.freightFloodMat.emissiveIntensity = glowF * 1.85;
    this.beaconMat.emissiveIntensity = glowF * 1.5;
    this.trainWindowMat.color.set('#64748B').lerp(new THREE.Color('#FFE4A6'), glowF);
    this.trainWindowMat.emissiveIntensity = glowF * 1.75;
    this.trainHeadlightMat.emissiveIntensity = 0.12 + glowF * 2.35;
    this.trainTaillightMat.emissiveIntensity = 0.08 + glowF * 1.8;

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
