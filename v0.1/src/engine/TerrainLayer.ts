import * as THREE from 'three';
import { PALETTE } from '../config/balance';
import type { DistrictSnapshot, OverlayMode } from '../types/world';

/**
 * 极简纸感地形层：
 * - 低饱和纸张质感陆地 + 极细建筑网格线
 * - 西侧海湾 + 穿城蜿蜒河道（带轻柔水面光泽）
 * - 东北松林坡三层阶梯等高线山丘
 * - 公园绿地 + 片区柔和底色与热力图动态叠加
 */
export class TerrainLayer {
  public readonly group = new THREE.Group();
  private districtPads = new Map<string, { mesh: THREE.Mesh; baseColor: THREE.Color; district: DistrictSnapshot }>();
  private landMaterial: THREE.MeshStandardMaterial;
  private waterMaterial: THREE.MeshStandardMaterial;
  private parkMaterial: THREE.MeshStandardMaterial;
  private treeMaterial: THREE.MeshStandardMaterial;
  private hillMaterials: THREE.MeshStandardMaterial[] = [];
  private isUnderground = false;

  constructor() {
    // 1. 纸感底图（程序化极细建筑网格）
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

    // 2. 西侧海湾与穿城河道（DoubleSide 避免 rotateX 导致的背面剔除不可见）
    this.waterMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(PALETTE.waterShallow),
      roughness: 0.22,
      metalness: 0.12,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1.0,
    });
    this.buildWaterBodies();

    // 3. 东北松林坡三层柔和等高线山丘
    this.buildTerracedHills();

    // 4. 公园与滨水绿道斑块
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
    this.buildParks();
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

  private buildWaterBodies(): void {
    // 西侧海湾
    const seaShape = new THREE.Shape();
    seaShape.moveTo(-55, -55);
    seaShape.lineTo(-19.5, -55);
    seaShape.bezierCurveTo(-18.2, -22, -21.2, -6, -18.5, 10);
    seaShape.bezierCurveTo(-16.5, 22, -20.5, 38, -22, 55);
    seaShape.lineTo(-55, 55);
    seaShape.closePath();

    const seaGeo = new THREE.ShapeGeometry(seaShape, 24);
    seaGeo.rotateX(Math.PI / 2);
    const seaMesh = new THREE.Mesh(seaGeo, this.waterMaterial);
    seaMesh.position.y = 0.012;
    seaMesh.receiveShadow = true;
    this.group.add(seaMesh);

    // 穿城蜿蜒河道（位于星河湾与中央 CBD 之间，x ≈ -7.5，正好从三座跨河桥下流过）
    const riverShape = new THREE.Shape();
    riverShape.moveTo(-9.4, -55);
    riverShape.bezierCurveTo(-9.0, -20, -9.6, 2, -8.4, 24);
    riverShape.lineTo(-6.4, 55);
    riverShape.lineTo(-3.6, 55);
    riverShape.lineTo(-5.2, 24);
    riverShape.bezierCurveTo(-6.4, 2, -5.8, -20, -6.2, -55);
    riverShape.closePath();

    const riverGeo = new THREE.ShapeGeometry(riverShape, 24);
    riverGeo.rotateX(Math.PI / 2);
    const riverMesh = new THREE.Mesh(riverGeo, this.waterMaterial);
    riverMesh.position.y = 0.014;
    riverMesh.receiveShadow = true;
    this.group.add(riverMesh);
  }

  private buildTerracedHills(): void {
    const layers: Array<{ color: string; y: number; rx: number; rz: number; cx: number; cz: number; h: number }> = [
      { color: PALETTE.hillStep1, y: 0.0, rx: 14, rz: 11, cx: 13, cz: -15, h: 0.45 },
      { color: PALETTE.hillStep2, y: 0.45, rx: 10.5, rz: 8.2, cx: 14, cz: -16, h: 0.45 },
      { color: PALETTE.hillStep3, y: 0.9, rx: 6.8, rz: 5.2, cx: 15.5, cz: -17, h: 0.45 },
    ];

    for (const l of layers) {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(l.color),
        roughness: 0.92,
        transparent: true,
        opacity: 1.0,
      });
      this.hillMaterials.push(mat);
      const geo = new THREE.CylinderGeometry(l.rx * 0.94, l.rx, l.h, 32);
      geo.scale(1, 1, l.rz / l.rx);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(l.cx, l.y + l.h / 2, l.cz);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      this.group.add(mesh);
    }
  }

  private buildParks(): void {
    // 所有城市公园严格落在陆地安全区内（远离西海湾 x < -18.2 与穿城河道 -9.4 < x < -4.4），并点缀极简几何树冠
    const parks: Array<[number, number, number, number]> = [
      [-11.8, -6.2, 3.0, 3.6], // 星河滨水公园（紧贴西岸陆地，不入水）
      [-1.4, 5.2, 4.4, 3.0], // 中央市民绿地
      [11.5, -13.5, 5.8, 4.2], // 松林校园绿荫
      [-12.2, 13.5, 4.2, 3.4], // 南湾生态公园（不入海湾）
    ];
    for (const [x, z, w, d] of parks) {
      const geo = new THREE.BoxGeometry(w, 0.06, d);
      const mesh = new THREE.Mesh(geo, this.parkMaterial);
      mesh.position.set(x, 0.01, z);
      mesh.receiveShadow = true;
      this.group.add(mesh);

      // 点缀 3 颗极简低多边形几何小树冠，一眼辨识为公园绿地
      const offsets: Array<[number, number, number]> = [
        [-w * 0.25, -d * 0.22, 0.42],
        [w * 0.24, d * 0.18, 0.36],
        [0.05, -d * 0.05, 0.5],
      ];
      for (const [ox, oz, r] of offsets) {
        const canopy = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.1, 6), this.treeMaterial);
        canopy.position.set(x + ox, r * 1.05 + 0.04, z + oz);
        canopy.castShadow = true;
        canopy.receiveShadow = true;
        this.group.add(canopy);
      }
    }
  }

  public syncDistricts(districts: DistrictSnapshot[]): void {
    if (this.districtPads.size > 0) return;

    for (const d of districts) {
      const [minX, minZ, maxX, maxZ] = d.bounds;
      const w = maxX - minX;
      const h = maxZ - minZ;
      const baseColor = new THREE.Color(d.footprintColor);
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor.clone(),
        roughness: 0.94,
        transparent: true,
        opacity: 0.52,
      });
      const geo = new THREE.PlaneGeometry(w, h);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set((minX + maxX) / 2, 0.015, (minZ + maxZ) / 2);
      mesh.receiveShadow = true;
      mesh.userData = { pickKind: 'district', pickId: d.id };
      this.group.add(mesh);
      this.districtPads.set(d.id, { mesh, baseColor, district: d });
    }
  }

  public applyOverlay(overlay: OverlayMode): void {
    for (const { mesh, baseColor, district } of this.districtPads.values()) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (overlay === 'none') {
        mat.color.copy(baseColor);
        mat.opacity = 0.45;
      } else if (overlay === 'price') {
        const t = Math.max(0, Math.min(1, (district.avgPrice - 1.8) / 7.5));
        mat.color.set('#B8D4E3').lerp(new THREE.Color('#D96B52'), t);
        mat.opacity = 0.72;
      } else if (overlay === 'education') {
        const score = district.id === 'dist_pine' ? 1 : district.id === 'dist_cbd' ? 0.65 : district.id === 'dist_bay' ? 0.72 : 0.22;
        mat.color.set('#DDE6ED').lerp(new THREE.Color('#3B6E9C'), score);
        mat.opacity = 0.72;
      } else if (overlay === 'noise') {
        const score = district.id === 'dist_port' ? 0.92 : district.id === 'dist_east' ? 0.7 : district.id === 'dist_cbd' ? 0.55 : 0.12;
        mat.color.set('#C7DEC8').lerp(new THREE.Color('#C96A63'), score);
        mat.opacity = 0.72;
      } else if (overlay === 'industry') {
        const hex =
          district.id === 'dist_port'
            ? '#7F8C99'
            : district.id === 'dist_cbd'
              ? '#4A89B8'
              : district.id === 'dist_pine'
                ? '#6DA37A'
                : '#D99B66';
        mat.color.set(hex);
        mat.opacity = 0.68;
      } else {
        // traffic overlay dims pads so road congestion shines
        mat.color.copy(baseColor);
        mat.opacity = 0.25;
      }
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
    for (const { mesh } of this.districtPads.values()) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.opacity = underground ? 0.14 : 0.45;
      mat.depthWrite = false;
    }
  }

  public setAtmosphere(isDark: boolean): void {
    this.landMaterial.color.set(isDark ? '#253245' : PALETTE.landBase);
    this.waterMaterial.color.set(isDark ? '#18334E' : PALETTE.waterShallow);
    this.waterMaterial.emissive.set(isDark ? '#0E243B' : '#000000');
    this.waterMaterial.emissiveIntensity = isDark ? 0.55 : 0;
    this.parkMaterial.color.set(isDark ? '#233D3B' : PALETTE.greenery);
    this.treeMaterial.color.set(isDark ? '#2F524C' : '#B5CCB0');
    const darkHills = ['#2B3B52', '#31445E', '#384D6B'];
    const lightHills = [PALETTE.hillStep1, PALETTE.hillStep2, PALETTE.hillStep3];
    this.hillMaterials.forEach((m, idx) => m.color.set(isDark ? darkHills[idx] : lightHills[idx]));
    if (this.isUnderground) {
      this.setUndergroundMode(true);
    }
  }
}
