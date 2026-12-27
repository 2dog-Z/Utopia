import * as THREE from 'three';
import { PALETTE } from '../config/balance';
import { gridToWorld } from '../sim/TerrainGenerator';
import type {
  DistrictSnapshot,
  LandmarkItem,
  OverlayMode,
  PocketParkItem,
  TerrainSnapshot,
} from '../types/world';

/**
 * 动态驱动的极简纸感地形层（v0.2）：
 * - 由 TerrainSnapshot（TypedArray）实时实例化渲染海湾、河道、三阶等高线山丘与公园树冠
 * - 按细网格精准渲染弹性片区（支持合并扩张与贴边裁切，零缝隙）
 */
export class TerrainLayer {
  public readonly group = new THREE.Group();
  private dynamicTerrainGroup = new THREE.Group();
  private districtGroup = new THREE.Group();
  private pocketParkGroup = new THREE.Group();
  private landmarkGroup = new THREE.Group();

  private builtTerrainKey: string | null = null;
  private lastDistrictSig = '';
  private lastLandmarkSig = '';
  private lastPocketParkSig = '';
  private heatmapMapSize = 64;
  private heatmapData: Uint8Array | null = null;
  private heatmapTex: THREE.DataTexture | null = null;
  private heatmapMesh: THREE.Mesh | null = null;
  private cachedDistricts: DistrictSnapshot[] = [];

  private landMaterial: THREE.MeshStandardMaterial;
  private waterMaterial: THREE.MeshStandardMaterial;
  private parkMaterial: THREE.MeshStandardMaterial;
  private treeMaterial: THREE.MeshStandardMaterial;
  private uniWallMaterial: THREE.MeshStandardMaterial;
  private uniWingFacadeMaterial: THREE.MeshStandardMaterial;
  private uniWingBoxMats: THREE.Material[];
  private uniAccentMaterial: THREE.MeshStandardMaterial;
  private landmarkGlowMaterial: THREE.MeshStandardMaterial;
  private landmarkPointLights: THREE.PointLight[] = [];
  private hillMaterials: THREE.MeshStandardMaterial[];

  private districtMeshes: Array<{ mesh: THREE.InstancedMesh; baseColor: THREE.Color; district: DistrictSnapshot }> = [];
  private districtCellGeo: THREE.PlaneGeometry;
  private isUnderground = false;
  private nightFactor = 0;
  private overlay: OverlayMode = 'none';

  constructor() {
    const gridTex = this.createPaperGridTexture();
    this.landMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.landBase),
      map: gridTex,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 1.0,
    });

    const landGeo = new THREE.PlaneGeometry(260, 260);
    landGeo.rotateX(-Math.PI / 2);
    const landMesh = new THREE.Mesh(landGeo, this.landMaterial);
    landMesh.position.y = -0.02;
    landMesh.receiveShadow = true;
    this.group.add(landMesh);

    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.waterShallow),
      roughness: 0.22,
      metalness: 0.12,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1.0,
    });

    this.parkMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.greenery),
      roughness: 0.95,
      transparent: true,
      opacity: 1.0,
    });

    this.treeMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#B5CCB0'),
      roughness: 0.9,
      transparent: true,
      opacity: 1.0,
    });

    this.uniWallMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F6F2EA'),
      roughness: 0.76,
      metalness: 0.03,
      transparent: true,
      opacity: 1.0,
    });

    const wingTex = this.createCampusWindowTex();
    this.uniWingFacadeMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F6F2EA'),
      emissive: new THREE.Color('#FFD28A'),
      emissiveMap: wingTex,
      emissiveIntensity: 0.0,
      roughness: 0.74,
      metalness: 0.04,
      transparent: true,
      opacity: 1.0,
    });
    this.uniWingBoxMats = [
      this.uniWingFacadeMaterial,
      this.uniWingFacadeMaterial,
      this.uniWallMaterial,
      this.uniWallMaterial,
      this.uniWingFacadeMaterial,
      this.uniWingFacadeMaterial,
    ];

    this.uniAccentMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#9EB5B8'), // 极简建筑铜绿灰穹顶（低饱和高级莫兰迪）
      emissive: new THREE.Color('#7FAAC0'),
      emissiveIntensity: 0.0,
      roughness: 0.52,
      metalness: 0.16,
      transparent: true,
      opacity: 1.0,
    });

    this.landmarkGlowMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E6E0D3'),
      emissive: new THREE.Color('#FFCB77'),
      emissiveIntensity: 0.0,
      roughness: 0.35,
      transparent: true,
      opacity: 1.0,
    });

    this.hillMaterials = [PALETTE.hillStep1, PALETTE.hillStep2, PALETTE.hillStep3].map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          roughness: 0.92,
          transparent: true,
          opacity: 1.0,
        }),
    );

    this.districtCellGeo = new THREE.PlaneGeometry(1.01, 1.01);
    this.districtCellGeo.rotateX(-Math.PI / 2);

    this.group.add(this.dynamicTerrainGroup);
    this.group.add(this.districtGroup);
    this.group.add(this.pocketParkGroup);
    this.group.add(this.landmarkGroup);
  }

  /** 教学翼楼/图书馆立面：规整典雅的拱形/方格暖光自习室窗列（夜景温柔亮灯） */
  private createCampusWindowTex(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 64);

    for (let row = 0; row < 2; row++) {
      const y = 12 + row * 26;
      for (let col = 0; col < 5; col++) {
        const x = 10 + col * 23;
        const hash = Math.abs(Math.sin(row * 17.3 + col * 29.1) * 4321.9) % 1;
        ctx.fillStyle = '#FFE0A3';
        ctx.globalAlpha = hash < 0.72 ? 0.82 : 0.25;
        ctx.fillRect(x, y, 13, 14);
      }
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createPaperGridTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = 'rgba(180, 173, 158, 0.24)';
    ctx.lineWidth = 1;
    const step = 32;
    for (let i = 0; i <= 512; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(38, 38);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public syncTerrain(terrain: TerrainSnapshot): void {
    const key = `${terrain.seed}:${terrain.mapSize}`;
    if (this.builtTerrainKey === key) return;
    this.builtTerrainKey = key;
    this.dynamicTerrainGroup.clear();

    const { mapSize, parks, features } = terrain;
    const { coastBaseX, riverBaseX, riverAmp, riverPhase, hillCx, hillCz, islands = [] } = features;
    const span = Math.max(55, mapSize * 0.78);

    // 1. 光滑无锯齿西侧海湾（随四级扩图自然延伸至新地平线）
    const seaShape = new THREE.Shape();
    seaShape.moveTo(-span, -span);
    const steps = Math.max(44, Math.round(mapSize * 0.75));
    for (let i = 0; i <= steps; i++) {
      const wz = -span + (span * 2 * i) / steps;
      const wx = coastBaseX + Math.sin(wz * 0.08 + riverPhase) * 2.0;
      seaShape.lineTo(wx, wz);
    }
    seaShape.lineTo(-span, span);
    seaShape.closePath();
    const seaGeo = new THREE.ShapeGeometry(seaShape, 24);
    seaGeo.rotateX(Math.PI / 2);
    const seaMesh = new THREE.Mesh(seaGeo, this.waterMaterial);
    seaMesh.position.y = 0.012;
    seaMesh.receiveShadow = true;
    this.dynamicTerrainGroup.add(seaMesh);

    // 1b. 西海离岸岛屿（县城 96×96 起显现，带柔和岛岸与中心浅丘）
    for (const isl of islands) {
      const baseGeo = new THREE.CylinderGeometry(isl.rx * 0.96, isl.rx * 1.02, 0.08, 36);
      baseGeo.scale(1, 1, isl.rz / isl.rx);
      const baseMesh = new THREE.Mesh(baseGeo, this.landMaterial);
      baseMesh.position.set(isl.cx, 0.04, isl.cz);
      baseMesh.receiveShadow = true;
      this.dynamicTerrainGroup.add(baseMesh);

      const coreGeo = new THREE.CylinderGeometry(isl.rx * 0.42, isl.rx * 0.46, 0.45, 28);
      coreGeo.scale(1, 1, isl.rz / isl.rx);
      const coreMesh = new THREE.Mesh(coreGeo, this.hillMaterials[0]);
      coreMesh.position.set(isl.cx, 0.24, isl.cz);
      coreMesh.receiveShadow = true;
      coreMesh.castShadow = true;
      this.dynamicTerrainGroup.add(coreMesh);
    }

    // 2. 光滑无锯齿穿城蜿蜒河道
    const riverShape = new THREE.Shape();
    for (let i = 0; i <= steps; i++) {
      const wz = -span + (span * 2 * i) / steps;
      const rc = riverBaseX + Math.sin(wz * 0.075 + riverPhase) * riverAmp;
      if (i === 0) riverShape.moveTo(rc - 2.2, wz);
      else riverShape.lineTo(rc - 2.2, wz);
    }
    for (let i = steps; i >= 0; i--) {
      const wz = -span + (span * 2 * i) / steps;
      const rc = riverBaseX + Math.sin(wz * 0.075 + riverPhase) * riverAmp;
      riverShape.lineTo(rc + 2.2, wz);
    }
    riverShape.closePath();
    const riverGeo = new THREE.ShapeGeometry(riverShape, 24);
    riverGeo.rotateX(Math.PI / 2);
    const riverMesh = new THREE.Mesh(riverGeo, this.waterMaterial);
    riverMesh.position.y = 0.014;
    riverMesh.receiveShadow = true;
    this.dynamicTerrainGroup.add(riverMesh);

    // 3. 光滑三层圆形阶梯等高线山丘 + 128+ 东南外环浅山
    const hillLayers: Array<{ tier: number; y: number; rx: number; rz: number; cx: number; cz: number; h: number }> = [
      { tier: 0, y: 0.0, rx: 13.5, rz: 10.5, cx: hillCx, cz: hillCz, h: 0.45 },
      { tier: 1, y: 0.45, rx: 10.0, rz: 7.8, cx: hillCx + 1.0, cz: hillCz - 1.0, h: 0.45 },
      { tier: 2, y: 0.9, rx: 6.5, rz: 5.0, cx: hillCx + 2.2, cz: hillCz - 1.8, h: 0.45 },
    ];
    if (mapSize >= 128) {
      hillLayers.push(
        { tier: 0, y: 0.0, rx: 11.5, rz: 9.0, cx: 44.5, cz: 24.0, h: 0.45 },
        { tier: 1, y: 0.45, rx: 7.2, rz: 5.6, cx: 45.7, cz: 24.8, h: 0.45 },
      );
    }
    for (const l of hillLayers) {
      const geo = new THREE.CylinderGeometry(l.rx * 0.95, l.rx, l.h, 40);
      geo.scale(1, 1, l.rz / l.rx);
      const mesh = new THREE.Mesh(geo, this.hillMaterials[l.tier]);
      mesh.position.set(l.cx, l.y + l.h / 2, l.cz);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      this.dynamicTerrainGroup.add(mesh);
    }

    // 4. 天然公园与极简几何树冠
    for (const p of parks) {
      const pad = new THREE.Mesh(new THREE.BoxGeometry(p.w, 0.06, p.d), this.parkMaterial);
      pad.position.set(p.x, 0.01, p.z);
      pad.receiveShadow = true;
      this.dynamicTerrainGroup.add(pad);

      const offsets: Array<[number, number, number]> = [
        [-p.w * 0.24, -p.d * 0.2, 0.4],
        [p.w * 0.22, p.d * 0.16, 0.35],
        [0.05, -0.05, 0.48],
      ];
      for (const [ox, oz, r] of offsets) {
        const canopy = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.1, 6), this.treeMaterial);
        canopy.position.set(p.x + ox, r * 1.05 + 0.04, p.z + oz);
        canopy.castShadow = true;
        this.dynamicTerrainGroup.add(canopy);
      }
    }

    // 5. 柔和边缘可建区细框
    const buildableSpan = mapSize - terrain.edgeBufferCells * 2;
    const frameGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(buildableSpan, 0.05, buildableSpan));
    const frameMat = new THREE.LineBasicMaterial({ color: '#C8C1B2', transparent: true, opacity: 0.4 });
    const frame = new THREE.LineSegments(frameGeo, frameMat);
    frame.position.y = 0.03;
    this.dynamicTerrainGroup.add(frame);

    // 6. GPU DataTexture 单 Draw Call 热力图叠层（64→160 全分辨率 O(1) Draw Call）
    this.rebuildHeatmapOverlay(mapSize);
    this.updateHeatmapTexture();

    this.setAtmosphereFactor(this.nightFactor);
  }

  private rebuildHeatmapOverlay(mapSize: number): void {
    if (this.heatmapMesh) {
      this.group.remove(this.heatmapMesh);
      this.heatmapMesh.geometry.dispose();
      (this.heatmapMesh.material as THREE.Material).dispose();
    }
    this.heatmapTex?.dispose();

    this.heatmapMapSize = mapSize;
    this.heatmapData = new Uint8Array(mapSize * mapSize * 4);
    this.heatmapTex = new THREE.DataTexture(this.heatmapData, mapSize, mapSize, THREE.RGBAFormat);
    this.heatmapTex.magFilter = THREE.LinearFilter;
    this.heatmapTex.minFilter = THREE.LinearFilter;
    this.heatmapTex.flipY = false;
    this.heatmapTex.needsUpdate = true;

    const geo = new THREE.PlaneGeometry(mapSize, mapSize);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: this.heatmapTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.heatmapMesh = new THREE.Mesh(geo, mat);
    this.heatmapMesh.position.y = 0.065;
    this.heatmapMesh.renderOrder = 3;
    this.heatmapMesh.visible = this.overlay !== 'none' && this.overlay !== 'traffic';
    this.group.add(this.heatmapMesh);
  }

  private computeDistrictOverlayColor(d: DistrictSnapshot, overlay: OverlayMode): THREE.Color {
    if (overlay === 'price') {
      const t = Math.max(0, Math.min(1, (d.avgPrice - 1.5) / 8.5));
      return new THREE.Color().setHSL(0.56 - t * 0.54, 0.72, 0.54);
    }
    if (overlay === 'education') {
      return new THREE.Color(d.hasAutoSchool ? '#38BDF8' : '#CBD5E1');
    }
    if (overlay === 'noise') {
      const n = Math.min(1, d.targetRatios.industrial * 1.4 + (d.density === 'high' ? 0.25 : 0));
      return new THREE.Color().setHSL(0.32 - n * 0.32, 0.72, 0.55);
    }
    if (overlay === 'industry') {
      if (d.targetRatios.industrial >= 0.35) return new THREE.Color('#64748B');
      if (d.targetRatios.office >= 0.3) return new THREE.Color('#3B82F6');
      if (d.targetRatios.commercial >= 0.3) return new THREE.Color('#F59E0B');
      return new THREE.Color('#10B981');
    }
    return new THREE.Color(d.footprintColor);
  }

  private updateHeatmapTexture(): void {
    if (!this.heatmapData || !this.heatmapTex || !this.heatmapMesh) return;
    const show = this.overlay !== 'none' && this.overlay !== 'traffic' && !this.isUnderground;
    this.heatmapMesh.visible = show;
    if (!show) return;

    this.heatmapData.fill(0);
    const size = this.heatmapMapSize;
    for (const d of this.cachedDistricts) {
      const col = this.computeDistrictOverlayColor(d, this.overlay);
      const r = Math.round(col.r * 255);
      const g = Math.round(col.g * 255);
      const b = Math.round(col.b * 255);
      for (const cellIdx of d.cells) {
        if (cellIdx < 0 || cellIdx >= size * size) continue;
        const p = cellIdx * 4;
        this.heatmapData[p] = r;
        this.heatmapData[p + 1] = g;
        this.heatmapData[p + 2] = b;
        this.heatmapData[p + 3] = 205;
      }
    }
    this.heatmapTex.needsUpdate = true;
  }

  public syncDistricts(districts: DistrictSnapshot[], mapSize: number, terrain: TerrainSnapshot): void {
    this.cachedDistricts = districts;
    // 纳入 mapSize、bounds、targetRatios、hasAutoSchool、avgPrice，确保扩图/移动/缩放/调占比后热力颜色立即刷新
    const sig =
      `${mapSize}#` +
      districts
        .map(
          (d) =>
            `${d.id}:${d.cells.length}:${d.bounds.join(',')}:${d.avgPrice}:${d.hasAutoSchool ? 1 : 0}:${d.targetRatios.residential.toFixed(2)},${d.targetRatios.commercial.toFixed(2)},${d.targetRatios.office.toFixed(2)},${d.targetRatios.industrial.toFixed(2)}`,
        )
        .join('|');
    if (sig === this.lastDistrictSig) return;
    this.lastDistrictSig = sig;

    for (const { mesh } of this.districtMeshes) {
      (mesh.material as THREE.Material).dispose();
    }
    this.districtGroup.clear();
    this.districtMeshes = [];

    const dummy = new THREE.Object3D();

    for (const d of districts) {
      if (d.cells.length === 0) continue;
      const baseColor = new THREE.Color(d.footprintColor);
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor.clone(),
        emissive: new THREE.Color('#000000'),
        emissiveIntensity: 0,
        roughness: 0.92,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      });
      const inst = new THREE.InstancedMesh(this.districtCellGeo, mat, d.cells.length);
      inst.frustumCulled = false;
      inst.renderOrder = 2;
      inst.receiveShadow = true;
      inst.userData = { pickKind: 'district', pickId: d.id };

      d.cells.forEach((cellIdx, i) => {
        const gx = cellIdx % mapSize;
        const gz = Math.floor(cellIdx / mapSize);
        const [wx, wz] = gridToWorld(gx, gz, mapSize);
        const y = Math.max(0.032, terrain.elevation[cellIdx] + 0.035);
        dummy.position.set(wx, y, wz);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      this.districtGroup.add(inst);
      this.districtMeshes.push({ mesh: inst, baseColor, district: d });
    }

    this.applyOverlay(this.overlay);
    if (this.isUnderground) this.setUndergroundMode(true);
    this.updateHeatmapTexture();
  }

  /** 渲染片区内部自动生成的街区口袋绿地 */
  public syncPocketParks(pocketParks: PocketParkItem[]): void {
    const sig = pocketParks.map((p) => `${p.id}:${p.x.toFixed(1)},${p.z.toFixed(1)}`).join('|');
    if (sig === this.lastPocketParkSig) return;
    this.lastPocketParkSig = sig;
    this.pocketParkGroup.clear();

    for (const p of pocketParks) {
      const y = p.baseY + 0.04;
      const pad = new THREE.Mesh(new THREE.BoxGeometry(p.w, 0.06, p.d), this.parkMaterial);
      pad.position.set(p.x, y, p.z);
      pad.receiveShadow = true;
      this.pocketParkGroup.add(pad);

      const offsets: Array<[number, number, number]> = [
        [-p.w * 0.26, -p.d * 0.2, 0.26],
        [p.w * 0.24, p.d * 0.18, 0.22],
        [0.02, -0.04, 0.3],
      ];
      for (let i = 0; i < Math.min(p.treeCount, offsets.length); i++) {
        const [ox, oz, r] = offsets[i];
        const tree = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.1, 6), this.treeMaterial);
        tree.position.set(p.x + ox, y + r * 1.05 + 0.03, p.z + oz);
        tree.castShadow = true;
        this.pocketParkGroup.add(tree);
      }
    }
  }

  /** 渲染玩家主动选址的特色大学与大型城市公园地标 */
  public syncLandmarks(landmarks: LandmarkItem[]): void {
    const sig = landmarks
      .map((l) => `${l.id}:${l.kind}:${l.level}:${l.x},${l.z}:${(l.rotation ?? 0).toFixed(2)}`)
      .join('|');
    if (sig === this.lastLandmarkSig) return;
    this.lastLandmarkSig = sig;
    this.landmarkGroup.clear();
    this.landmarkPointLights = [];

    for (const lm of landmarks) {
      const g = new THREE.Group();
      g.position.set(lm.x, lm.baseY, lm.z);
      g.rotation.y = lm.rotation ?? 0;

      const addMesh = (
        geo: THREE.BufferGeometry,
        mat: THREE.Material | THREE.Material[],
        x: number,
        y: number,
        z: number,
      ) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        m.userData = { pickKind: 'landmark', pickId: lm.id };
        g.add(m);
        return m;
      };

      if (lm.kind === 'university') {
        const lvScale = 1 + (lm.level - 1) * 0.07;
        // 1. 舒朗校园草坪基座 + 中轴石材步道与圆形广场
        addMesh(new THREE.BoxGeometry(3.4, 0.06, 3.0), this.parkMaterial, 0, 0.03, 0);
        addMesh(new THREE.BoxGeometry(0.46, 0.025, 1.5), this.uniWallMaterial, 0, 0.068, 0.65);
        addMesh(new THREE.CylinderGeometry(0.42, 0.44, 0.03, 24), this.uniWallMaterial, 0, 0.07, 0.48);

        // 2. 礼堂主楼台基（低矮舒展、比例优雅）
        addMesh(new THREE.BoxGeometry(2.35, 0.12, 1.05), this.uniWallMaterial, 0, 0.12, -0.78);
        const hallH = 0.78 * lvScale;
        addMesh(new THREE.BoxGeometry(2.1, hallH, 0.86), this.uniWallMaterial, 0, 0.18 + hallH / 2, -0.82);
        // 顶部极简挑檐
        addMesh(new THREE.BoxGeometry(2.26, 0.07, 1.0), this.uniWallMaterial, 0, 0.18 + hallH + 0.035, -0.8);

        // 3. 标志性前廊柱列（5 根纤细建筑立柱）+ 门廊内嵌暖光玻璃幕带（夜景亮灯）
        for (let i = -2; i <= 2; i++) {
          addMesh(
            new THREE.CylinderGeometry(0.045, 0.05, hallH * 0.96, 10),
            this.uniWallMaterial,
            i * 0.34,
            0.18 + (hallH * 0.96) / 2,
            -0.33,
          );
        }
        addMesh(
          new THREE.BoxGeometry(1.55, hallH * 0.42, 0.06),
          this.landmarkGlowMaterial,
          0,
          0.18 + hallH * 0.36,
          -0.39,
        );

        // 4. 极简建筑穹顶（圆柱鼓座 + 柔和莫兰迪铜绿灰半球穹顶 + 夜景鼓座微光环）
        const roofY = 0.18 + hallH + 0.07;
        const drumH = 0.24 * lvScale;
        addMesh(new THREE.CylinderGeometry(0.46, 0.48, drumH, 24), this.uniWallMaterial, 0, roofY + drumH / 2, -0.8);
        addMesh(
          new THREE.CylinderGeometry(0.475, 0.475, 0.05, 24),
          this.landmarkGlowMaterial,
          0,
          roofY + drumH * 0.55,
          -0.8,
        );
        const dome = addMesh(
          new THREE.SphereGeometry(0.46, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2),
          this.uniAccentMaterial,
          0,
          roofY + drumH,
          -0.8,
        );
        dome.scale.set(1, 0.82, 1);

        // 5. 左右对称低矮教学翼楼（带规整暖光自习室窗列）
        const wingH = 0.56 * lvScale;
        for (const side of [-1, 1]) {
          addMesh(
            new THREE.BoxGeometry(0.56, wingH, 1.35),
            this.uniWingBoxMats,
            side * 1.12,
            0.06 + wingH / 2,
            0.22,
          );
          addMesh(
            new THREE.BoxGeometry(0.64, 0.06, 1.43),
            this.uniWallMaterial,
            side * 1.12,
            0.06 + wingH + 0.03,
            0.22,
          );
        }

        // 6. 中庭对称树景 + 校门步道双侧暖光灯柱 + 中庭真实暖光漫射光源
        addMesh(new THREE.ConeGeometry(0.22, 0.52, 6), this.treeMaterial, -0.56, 0.32, 0.96);
        addMesh(new THREE.ConeGeometry(0.2, 0.46, 6), this.treeMaterial, 0.56, 0.29, 0.96);
        addMesh(new THREE.SphereGeometry(0.065, 10, 10), this.landmarkGlowMaterial, -0.34, 0.22, 1.24);
        addMesh(new THREE.SphereGeometry(0.065, 10, 10), this.landmarkGlowMaterial, 0.34, 0.22, 1.24);

        const quadLight = new THREE.PointLight('#FFCC80', this.nightFactor * 3.2, 8.5, 1.6);
        quadLight.position.set(0, 1.15, 0.2);
        g.add(quadLight);
        this.landmarkPointLights.push(quadLight);
      } else {
        // 大型城市公园：大片鼠尾草绿草坪 + 微缩镜面水景池 + 错落树丛
        addMesh(new THREE.BoxGeometry(3.6, 0.08, 3.4), this.parkMaterial, 0, 0.04, 0);
        // 中心静谧水景池
        const pond = addMesh(new THREE.CylinderGeometry(0.82, 0.82, 0.05, 20), this.waterMaterial, 0.1, 0.075, 0.1);
        pond.scale.set(1.25, 1, 0.85);
        // 错落低多边形树丛
        const trees: Array<[number, number, number]> = [
          [-1.2, -1.0, 0.38],
          [-0.55, -1.15, 0.3],
          [1.15, -0.95, 0.36],
          [-1.15, 0.95, 0.34],
          [1.1, 1.0, 0.4],
          [0.4, 1.15, 0.28],
        ];
        for (const [tx, tz, r] of trees) {
          addMesh(new THREE.ConeGeometry(r, r * 2.2, 6), this.treeMaterial, tx, 0.08 + r * 1.1, tz);
        }
        // 环湖 4 盏极简园林暖光矮柱灯（白天素雅石柱，夜景亮起温馨微光）
        const lamps: Array<[number, number]> = [
          [-0.9, -0.5],
          [1.05, -0.4],
          [-0.85, 0.65],
          [0.95, 0.68],
        ];
        for (const [lx, lz] of lamps) {
          addMesh(new THREE.SphereGeometry(0.07, 10, 10), this.landmarkGlowMaterial, lx, 0.2, lz);
        }
        const parkLight = new THREE.PointLight('#FFD38E', this.nightFactor * 2.2, 7.5, 1.7);
        parkLight.position.set(0.1, 0.9, 0.1);
        g.add(parkLight);
        this.landmarkPointLights.push(parkLight);
      }

      this.landmarkGroup.add(g);
    }
  }

  public applyOverlay(overlay: OverlayMode): void {
    this.overlay = overlay;
    for (const { mesh, baseColor, district } of this.districtMeshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (this.isUnderground) {
        mat.opacity = 0.14;
        mat.emissiveIntensity = 0;
        continue;
      }
      if (overlay === 'none') {
        mat.color.copy(baseColor);
        mat.emissive.set('#000000');
        mat.emissiveIntensity = 0;
        mat.opacity = 0.48;
      } else if (overlay === 'price') {
        // 高可读性色带（深天蓝 → 暖琥珀 → 珊瑚红），带轻柔自发光防正午强光漂白
        const t = Math.max(0, Math.min(1, (district.avgPrice - 1.4) / 6.5));
        const col = new THREE.Color('#4EA8DE').lerp(new THREE.Color('#F4A261'), Math.min(1, t * 2));
        if (t > 0.5) col.lerp(new THREE.Color('#E05A47'), (t - 0.5) * 2);
        mat.color.copy(col);
        mat.emissive.copy(col);
        mat.emissiveIntensity = 0.28;
        mat.opacity = 0.78;
      } else if (overlay === 'education') {
        const col = new THREE.Color(district.hasAutoSchool ? '#2B6CB0' : '#7FAED4');
        mat.color.copy(col);
        mat.emissive.copy(col);
        mat.emissiveIntensity = 0.26;
        mat.opacity = 0.76;
      } else if (overlay === 'noise') {
        const score = Math.min(1, district.targetRatios.industrial * 0.95 + 0.12);
        const col = new THREE.Color('#52B788').lerp(new THREE.Color('#D9534F'), score);
        mat.color.copy(col);
        mat.emissive.copy(col);
        mat.emissiveIntensity = 0.24;
        mat.opacity = 0.76;
      } else if (overlay === 'industry') {
        const r = district.targetRatios;
        const hex =
          r.industrial >= 0.3
            ? '#64748B'
            : r.office >= 0.25
              ? '#2B7BBB'
              : r.commercial >= 0.25
                ? '#E07A5F'
                : '#D99B4E';
        const col = new THREE.Color(hex);
        mat.color.copy(col);
        mat.emissive.copy(col);
        mat.emissiveIntensity = 0.24;
        mat.opacity = 0.76;
      } else {
        mat.color.copy(baseColor);
        mat.emissiveIntensity = 0;
        mat.opacity = 0.26;
      }
      mat.needsUpdate = true;
    }
    this.updateHeatmapTexture();
  }

  public setUndergroundMode(underground: boolean): void {
    this.isUnderground = underground;
    const surfaceOpacity = underground ? 0.32 : 1.0;
    const depthWrite = !underground;

    this.landMaterial.opacity = surfaceOpacity;
    this.landMaterial.depthWrite = depthWrite;
    this.waterMaterial.opacity = underground ? 0.35 : 1.0;
    this.waterMaterial.depthWrite = depthWrite;
    this.parkMaterial.opacity = underground ? 0.25 : 1.0;
    this.parkMaterial.depthWrite = depthWrite;
    this.treeMaterial.opacity = underground ? 0.18 : 1.0;
    this.treeMaterial.depthWrite = depthWrite;
    this.uniWallMaterial.opacity = underground ? 0.18 : 1.0;
    this.uniWallMaterial.depthWrite = depthWrite;
    this.uniWingFacadeMaterial.opacity = underground ? 0.18 : 1.0;
    this.uniWingFacadeMaterial.depthWrite = depthWrite;
    this.uniAccentMaterial.opacity = underground ? 0.18 : 1.0;
    this.uniAccentMaterial.depthWrite = depthWrite;
    this.landmarkGlowMaterial.opacity = underground ? 0.16 : 1.0;
    this.landmarkGlowMaterial.depthWrite = depthWrite;

    for (const m of this.hillMaterials) {
      m.opacity = underground ? 0.24 : 1.0;
      m.depthWrite = depthWrite;
    }
    this.applyOverlay(this.overlay);
  }

  public setAtmosphere(isDark: boolean): void {
    this.setAtmosphereFactor(isDark ? 1 : 0);
  }

  /** 连续昼夜 + 暮霞夕阳 + 蓝调时刻三因子插值，水面映照晚霞橙红、蓝调深邃丝绒 */
  public setAtmosphereFactor(nightFactor: number, sunsetFactor = 0, blueHourFactor = 0): void {
    const f = Math.max(0, Math.min(1, nightFactor));
    const sf = Math.max(0, Math.min(1, sunsetFactor));
    const bf = Math.max(0, Math.min(1, blueHourFactor));
    this.nightFactor = f;
    const lerpHex = (lightHex: string, darkHex: string, target: THREE.Color) => {
      target.set(lightHex).lerp(new THREE.Color(darkHex), f);
    };

    lerpHex(PALETTE.landBase, '#253245', this.landMaterial.color);
    if (sf > 0.01) this.landMaterial.color.lerp(new THREE.Color('#D4A6A4'), sf * 0.58);
    if (bf > 0.01) this.landMaterial.color.lerp(new THREE.Color('#283C68'), bf * 0.65);

    lerpHex(PALETTE.waterShallow, '#18334E', this.waterMaterial.color);
    if (sf > 0.01) this.waterMaterial.color.lerp(new THREE.Color('#D9787E'), sf * 0.78);
    if (bf > 0.01) this.waterMaterial.color.lerp(new THREE.Color('#1F3F7A'), bf * 0.72);

    lerpHex('#000000', '#0E243B', this.waterMaterial.emissive);
    if (sf > 0.01) this.waterMaterial.emissive.lerp(new THREE.Color('#F57E56'), sf * 0.85);
    if (bf > 0.01) this.waterMaterial.emissive.lerp(new THREE.Color('#28529E'), bf * 0.65);
    this.waterMaterial.emissiveIntensity = f * 0.52 + sf * 0.36 + bf * 0.18;

    lerpHex(PALETTE.greenery, '#2A4743', this.parkMaterial.color);
    if (sf > 0.01) this.parkMaterial.color.lerp(new THREE.Color('#8C6A75'), sf * 0.42);
    lerpHex('#B5CCB0', '#3A635A', this.treeMaterial.color);
    if (sf > 0.01) this.treeMaterial.color.lerp(new THREE.Color('#A37574'), sf * 0.45);
    lerpHex('#F6F2EA', '#4B5C74', this.uniWallMaterial.color);
    lerpHex('#F6F2EA', '#4B5C74', this.uniWingFacadeMaterial.color);
    this.uniWingFacadeMaterial.emissiveIntensity = f * 0.72;
    lerpHex('#9EB5B8', '#547182', this.uniAccentMaterial.color);
    this.uniAccentMaterial.emissiveIntensity = f * 0.24;
    lerpHex('#E6E0D3', '#FFE2A8', this.landmarkGlowMaterial.color);
    this.landmarkGlowMaterial.emissiveIntensity = f * 0.92;
    for (const pl of this.landmarkPointLights) {
      pl.intensity = f * 2.8;
    }
    const darkHills = ['#2B3B52', '#31445E', '#384D6B'];
    const lightHills = [PALETTE.hillStep1, PALETTE.hillStep2, PALETTE.hillStep3];
    this.hillMaterials.forEach((m, idx) => lerpHex(lightHills[idx], darkHills[idx], m.color));
  }
}
