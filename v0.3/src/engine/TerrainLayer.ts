import * as THREE from 'three';
import { PALETTE } from '../config/balance';
import { gridToWorld } from '../sim/TerrainGenerator';
import type { DistrictSnapshot, OverlayMode, TerrainSnapshot } from '../types/world';

/**
 * 动态驱动的极简纸感地形层（v0.2）：
 * - 由 TerrainSnapshot（TypedArray）实时实例化渲染海湾、河道、三阶等高线山丘与公园树冠
 * - 按细网格精准渲染弹性片区（支持合并扩张与贴边裁切，零缝隙）
 */
export class TerrainLayer {
  public readonly group = new THREE.Group();
  private dynamicTerrainGroup = new THREE.Group();
  private districtGroup = new THREE.Group();

  private builtSeed: number | null = null;
  private lastDistrictSig = '';

  private landMaterial: THREE.MeshStandardMaterial;
  private waterMaterial: THREE.MeshStandardMaterial;
  private parkMaterial: THREE.MeshStandardMaterial;
  private treeMaterial: THREE.MeshStandardMaterial;
  private hillMaterials: THREE.MeshStandardMaterial[];

  private districtMeshes: Array<{ mesh: THREE.InstancedMesh; baseColor: THREE.Color; district: DistrictSnapshot }> = [];
  private districtCellGeo: THREE.PlaneGeometry;
  private isUnderground = false;
  private isDark = false;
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

    const landGeo = new THREE.PlaneGeometry(110, 110);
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
    tex.repeat.set(16, 16);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public syncTerrain(terrain: TerrainSnapshot): void {
    if (this.builtSeed === terrain.seed) return;
    this.builtSeed = terrain.seed;
    this.dynamicTerrainGroup.clear();

    const { mapSize, parks, features } = terrain;
    const { coastBaseX, riverBaseX, riverAmp, riverPhase, hillCx, hillCz } = features;

    // 1. 光滑无锯齿西侧海湾（完全看齐 v0.1 建筑规划院矢量质感）
    const seaShape = new THREE.Shape();
    seaShape.moveTo(-55, -55);
    const steps = 44;
    for (let i = 0; i <= steps; i++) {
      const wz = -55 + (110 * i) / steps;
      const wx = coastBaseX + Math.sin(wz * 0.08 + riverPhase) * 2.0;
      seaShape.lineTo(wx, wz);
    }
    seaShape.lineTo(-55, 55);
    seaShape.closePath();
    const seaGeo = new THREE.ShapeGeometry(seaShape, 24);
    seaGeo.rotateX(Math.PI / 2);
    const seaMesh = new THREE.Mesh(seaGeo, this.waterMaterial);
    seaMesh.position.y = 0.012;
    seaMesh.receiveShadow = true;
    this.dynamicTerrainGroup.add(seaMesh);

    // 2. 光滑无锯齿穿城蜿蜒河道
    const riverShape = new THREE.Shape();
    for (let i = 0; i <= steps; i++) {
      const wz = -55 + (110 * i) / steps;
      const rc = riverBaseX + Math.sin(wz * 0.075 + riverPhase) * riverAmp;
      if (i === 0) riverShape.moveTo(rc - 2.2, wz);
      else riverShape.lineTo(rc - 2.2, wz);
    }
    for (let i = steps; i >= 0; i--) {
      const wz = -55 + (110 * i) / steps;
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

    // 3. 光滑三层圆形阶梯等高线山丘（彻底告别像素方块锯齿，看齐 v0.1 定稿）
    const hillLayers: Array<{ tier: number; y: number; rx: number; rz: number; cx: number; cz: number; h: number }> = [
      { tier: 0, y: 0.0, rx: 13.5, rz: 10.5, cx: hillCx, cz: hillCz, h: 0.45 },
      { tier: 1, y: 0.45, rx: 10.0, rz: 7.8, cx: hillCx + 1.0, cz: hillCz - 1.0, h: 0.45 },
      { tier: 2, y: 0.9, rx: 6.5, rz: 5.0, cx: hillCx + 2.2, cz: hillCz - 1.8, h: 0.45 },
    ];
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

    this.setAtmosphere(this.isDark);
  }

  public syncDistricts(districts: DistrictSnapshot[], mapSize: number, terrain: TerrainSnapshot): void {
    // 纳入 bounds、targetRatios、hasAutoSchool、avgPrice，确保移动/缩放/调占比后热力颜色立即刷新
    const sig = districts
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

    for (const m of this.hillMaterials) {
      m.opacity = underground ? 0.24 : 1.0;
      m.depthWrite = depthWrite;
    }
    this.applyOverlay(this.overlay);
  }

  public setAtmosphere(isDark: boolean): void {
    this.isDark = isDark;
    this.landMaterial.color.set(isDark ? '#253245' : PALETTE.landBase);
    this.waterMaterial.color.set(isDark ? '#18334E' : PALETTE.waterShallow);
    this.waterMaterial.emissive.set(isDark ? '#0E243B' : '#000000');
    this.waterMaterial.emissiveIntensity = isDark ? 0.55 : 0;
    this.parkMaterial.color.set(isDark ? '#233D3B' : PALETTE.greenery);
    this.treeMaterial.color.set(isDark ? '#2F524C' : '#B5CCB0');
    const darkHills = ['#2B3B52', '#31445E', '#384D6B'];
    const lightHills = [PALETTE.hillStep1, PALETTE.hillStep2, PALETTE.hillStep3];
    this.hillMaterials.forEach((m, idx) => m.color.set(isDark ? darkHills[idx] : lightHills[idx]));
    if (this.isUnderground) this.setUndergroundMode(true);
  }
}
