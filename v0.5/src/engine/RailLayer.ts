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

/**
 * v0.5.2 极简建筑沙盘铁路层：
 * - 程序化 64×64 双轨枕木碎石道砟 CanvasTexture（单条铁轨仅 1 Draw Call）
 * - 客运站（大跨度拱棚站房 + 暖光站台灯带）与货运站（龙门吊 + 莫兰迪集装箱堆场）
 * - 银白动车组与莫兰迪货运专列双轨右侧自动对开，支持连续 nightFactor 昼夜过渡与透视半透明
 */
export class RailLayer {
  public readonly group = new THREE.Group();
  private trackGroup = new THREE.Group();
  private stationGroup = new THREE.Group();
  private trainGroup = new THREE.Group();

  private lastTrackSig = '';
  private lastStationSig = '';
  private trains: RailTrainVisual[] = [];

  private trackBaseMat: THREE.MeshStandardMaterial;
  private trackTex: THREE.CanvasTexture;
  private pierMat: THREE.MeshStandardMaterial;
  private stationWallMat: THREE.MeshStandardMaterial;
  private stationCanopyMat: THREE.MeshStandardMaterial;
  private stationGlowMat: THREE.MeshStandardMaterial;
  private gantryMat: THREE.MeshStandardMaterial;
  private trainBodyMat: THREE.MeshStandardMaterial;
  private trainAccentMat: THREE.MeshStandardMaterial;
  private freightMats: THREE.MeshStandardMaterial[];

  constructor() {
    this.trackTex = this.createRailBallastTexture();
    this.trackBaseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      map: this.trackTex,
      roughness: 0.9,
      metalness: 0.08,
      transparent: true,
      opacity: 1.0,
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
    this.stationCanopyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#DCE4EC'),
      roughness: 0.55,
      metalness: 0.12,
      transparent: true,
      opacity: 1.0,
    });
    this.stationGlowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#EAE4D8'),
      emissive: new THREE.Color('#FFD48A'),
      emissiveIntensity: 0,
      roughness: 0.35,
      transparent: true,
      opacity: 1.0,
    });
    this.gantryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#708499'),
      roughness: 0.6,
      metalness: 0.22,
      transparent: true,
      opacity: 1.0,
    });
    this.trainBodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F8FAFC'),
      emissive: new THREE.Color('#FFE0A3'),
      emissiveIntensity: 0,
      roughness: 0.35,
      metalness: 0.15,
      transparent: true,
      opacity: 1.0,
    });
    this.trainAccentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0284C7'),
      roughness: 0.4,
      transparent: true,
      opacity: 1.0,
    });
    this.freightMats = ['#6B8BA4', '#C9826B', '#7E9E89'].map(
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

  /** 程序化双轨碎石道砟 + 枕木 + 钢轨贴图 */
  private createRailBallastTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;

    // 浅暖灰碎石道床
    ctx.fillStyle = '#D5CFC3';
    ctx.fillRect(0, 0, 64, 64);

    // 细密深灰枕木（横跨双轨）
    ctx.fillStyle = '#9A9386';
    for (let y = 4; y < 64; y += 10) {
      ctx.fillRect(6, y, 22, 4);
      ctx.fillRect(36, y, 22, 4);
    }

    // 双轨四条清晰银灰钢轨
    ctx.fillStyle = '#64748B';
    for (const rx of [10, 22, 40, 52]) {
      ctx.fillRect(rx, 0, 2, 64);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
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
    }
  }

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
      const t = i / segments;
      const pt = curve.getPoint(t);
      const tan = curve.getTangent(t).normalize();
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
      uvs.push(0, t * repeatV, 1, t * repeatV);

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
      const vecs = seg.points.map(([x, y, z]) => new THREE.Vector3(x, y + 0.03, z));
      const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.2);
      const len = Math.max(1, curve.getLength());
      const geo = this.createUVRibbonGeometry(curve, 1.05, Math.max(16, Math.round(len * 1.4)), len / 2.2);
      const mesh = new THREE.Mesh(geo, this.trackBaseMat);
      mesh.receiveShadow = true;
      mesh.castShadow = seg.isBridge;
      mesh.userData = { pickKind: 'rail', pickId: seg.id };
      this.trackGroup.add(mesh);

      // 跨水铁路桥墩
      if (seg.isBridge) {
        for (let i = 1; i < 5; i++) {
          const pt = curve.getPoint(i / 5);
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
          laneOffset: 0.24,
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
          laneOffset: 0.24,
        });
      }
    }
  }

  private createPassengerTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    const car = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.26, 2.2), this.trainBodyMat);
    car.position.y = 0.15;
    car.castShadow = true;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 2.15), this.trainAccentMat);
    stripe.position.y = 0.16;
    g.add(car, stripe);
    return g;
  }

  private createFreightTrainMesh(): THREE.Group {
    const g = new THREE.Group();
    const loco = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, 0.65), this.gantryMat);
    loco.position.set(0, 0.16, 0.9);
    loco.castShadow = true;
    g.add(loco);
    for (let i = 0; i < 3; i++) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.3, 0.24, 0.62),
        this.freightMats[i % this.freightMats.length],
      );
      box.position.set(0, 0.14, 0.15 - i * 0.72);
      box.castShadow = true;
      g.add(box);
    }
    return g;
  }

  private rebuildStations(stations: RailStationItem[]): void {
    this.stationGroup.clear();
    for (const st of stations) {
      const g = new THREE.Group();
      const bindPick = (m: THREE.Object3D) => {
        m.userData = { pickKind: 'railStation', pickId: st.id };
        return m;
      };

      if (st.kind === 'passenger') {
        // 极简大跨度拱棚客运站房 + 双侧站台 + 暖光灯带
        const base = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.16, 3.8), this.stationWallMat));
        base.position.y = 0.08;
        base.receiveShadow = true;
        g.add(base);

        const roofGeo = new THREE.CylinderGeometry(1.18, 1.18, 3.3, 18, 1, false, 0, Math.PI);
        roofGeo.rotateZ(Math.PI / 2);
        roofGeo.rotateY(Math.PI / 2);
        const roof = bindPick(new THREE.Mesh(roofGeo, this.stationCanopyMat));
        roof.position.y = 0.56;
        roof.scale.set(1, 0.55, 1);
        roof.castShadow = true;
        roof.receiveShadow = true;
        g.add(roof);

        const glow = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.08, 3.2), this.stationGlowMat));
        glow.position.y = 0.42;
        g.add(glow);
      } else {
        // 极简工业货运编组站：混凝土地坪 + 钢架龙门吊 + 莫兰迪集装箱
        const pad = bindPick(new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.12, 4.2), this.stationWallMat));
        pad.position.y = 0.06;
        pad.receiveShadow = true;
        g.add(pad);

        // 龙门吊双跨横梁
        for (const zOff of [-0.9, 0.9]) {
          const beam = bindPick(new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.14, 0.16), this.gantryMat));
          beam.position.set(0, 1.35, zOff);
          beam.castShadow = true;
          g.add(beam);
          for (const xOff of [-1.25, 1.25]) {
            const leg = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.35, 0.14), this.gantryMat));
            leg.position.set(xOff, 0.68, zOff);
            leg.castShadow = true;
            g.add(leg);
          }
        }

        // 莫兰迪集装箱堆场
        const stacks: Array<[number, number, number, number]> = [
          [0.95, 0.25, -1.1, 0],
          [0.95, 0.25, 0.1, 1],
          [0.95, 0.55, -0.5, 2],
          [-0.95, 0.25, 0.8, 2],
        ];
        for (const [cx, cy, cz, mi] of stacks) {
          const box = bindPick(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.28, 0.92), this.freightMats[mi]));
          box.position.set(cx, cy, cz);
          box.castShadow = true;
          g.add(box);
        }
      }

      g.position.set(st.x, st.baseY, st.z);
      g.rotation.y = st.rotation;
      this.stationGroup.add(g);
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

      const pt = tr.curve.getPoint(tr.t);
      const tan = tr.curve.getTangent(tr.t).normalize();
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
    this.trackBaseMat.color.set('#FFFFFF').lerp(new THREE.Color('#6F829E'), f);
    this.pierMat.color.set('#DDD7CC').lerp(new THREE.Color('#3F526D'), f);
    this.stationWallMat.color.set('#F5F1E9').lerp(new THREE.Color('#485B74'), f);
    this.stationCanopyMat.color.set('#DCE4EC').lerp(new THREE.Color('#5A708D'), f);
    this.stationGlowMat.emissiveIntensity = f * 0.95;
    this.trainBodyMat.emissiveIntensity = f * 0.45;
  }

  public setSurfaceFaded(faded: boolean): void {
    const op = faded ? 0.2 : 1.0;
    const dw = !faded;
    for (const m of [
      this.trackBaseMat,
      this.pierMat,
      this.stationWallMat,
      this.stationCanopyMat,
      this.stationGlowMat,
      this.gantryMat,
      this.trainBodyMat,
      this.trainAccentMat,
      ...this.freightMats,
    ]) {
      m.opacity = op;
      m.depthWrite = dw;
    }
    this.trainGroup.visible = !faded;
  }
}
