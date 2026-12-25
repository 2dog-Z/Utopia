import * as THREE from 'three';
import { PALETTE } from '../config/balance';
import type { BuildingRenderItem } from '../types/world';

interface ManagedBuilding {
  item: BuildingRenderItem;
  wrapper: THREE.Group;
  currentGrowth: number;
  visualSig: string;
}

/**
 * 极简微色建筑白模层（v0.1 质感升级）：
 * - 屋顶永远保持极致素净的无贴图白模，绝不在屋顶出现窗格噪点
 * - 4 类建筑各配专属极简立面材质（住宅暖阳台横线 / 商业通透大橱窗 / 办公冷银幕墙细纹 / 工业简约高窗带）
 * - 随 2D ↔ 2.5D 的 extrudeFactor 与 growthProgress 丝滑拔地而起
 */
export class BuildingLayer {
  public readonly group = new THREE.Group();
  private managed = new Map<string, ManagedBuilding>();

  /** 屋顶与斜顶使用的纯素面白模材质（永不贴窗） */
  private roofMaterials: Record<string, THREE.MeshStandardMaterial>;
  /** 建筑四壁使用的差异化极简立面材质 */
  private facadeMaterials: Record<string, THREE.MeshStandardMaterial>;
  /** BoxGeometry 6 面材质数组：[+x, -x, +y(素顶), -y, +z, -z] */
  private boxMatSets: Record<string, THREE.Material[]>;

  private accentGlowMat: THREE.MeshStandardMaterial;
  private officeGlowMat: THREE.MeshStandardMaterial;
  private planOutlineMat: THREE.LineBasicMaterial;
  private planShadowMat: THREE.MeshBasicMaterial;
  private roofPrismGeo: THREE.BufferGeometry;
  private isUnderground = false;
  private nightFactor = 0;

  constructor() {
    const resFacadeTex = this.createResidentialFacadeTex();
    const comFacadeTex = this.createCommercialFacadeTex();
    const offFacadeTex = this.createOfficeFacadeTex();
    const indFacadeTex = this.createIndustrialFacadeTex();

    this.roofMaterials = {
      residential: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.residential),
        roughness: 0.86,
        metalness: 0.02,
        transparent: true,
        opacity: 1.0,
      }),
      commercial: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.commercial),
        roughness: 0.76,
        metalness: 0.04,
        transparent: true,
        opacity: 1.0,
      }),
      office: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.office),
        roughness: 0.45,
        metalness: 0.14,
        transparent: true,
        opacity: 1.0,
      }),
      industrial: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.industrial),
        roughness: 0.9,
        metalness: 0.05,
        transparent: true,
        opacity: 1.0,
      }),
      vacant: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.vacant),
        roughness: 0.95,
        metalness: 0.0,
        transparent: true,
        opacity: 0.72,
      }),
    };

    this.facadeMaterials = {
      residential: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.residential),
        emissive: new THREE.Color('#FFD79A'),
        emissiveMap: resFacadeTex,
        emissiveIntensity: 0.0,
        roughness: 0.85,
        metalness: 0.02,
        transparent: true,
        opacity: 1.0,
      }),
      commercial: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.commercial),
        emissive: new THREE.Color('#FFC97A'),
        emissiveMap: comFacadeTex,
        emissiveIntensity: 0.0,
        roughness: 0.68,
        metalness: 0.06,
        transparent: true,
        opacity: 1.0,
      }),
      office: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.office),
        emissive: new THREE.Color('#A8D4FF'),
        emissiveMap: offFacadeTex,
        emissiveIntensity: 0.0,
        roughness: 0.36,
        metalness: 0.18,
        transparent: true,
        opacity: 1.0,
      }),
      industrial: new THREE.MeshStandardMaterial({
        color: new THREE.Color(PALETTE.buildings.industrial),
        emissive: new THREE.Color('#C4D6E8'),
        emissiveMap: indFacadeTex,
        emissiveIntensity: 0.0,
        roughness: 0.88,
        metalness: 0.06,
        transparent: true,
        opacity: 1.0,
      }),
      vacant: this.roofMaterials.vacant,
    };

    this.boxMatSets = {};
    for (const key of Object.keys(this.roofMaterials)) {
      const side = this.facadeMaterials[key];
      const top = this.roofMaterials[key];
      this.boxMatSets[key] = [side, side, top, top, side, side];
    }

    this.accentGlowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFF2D6'),
      emissive: new THREE.Color('#FFBE6B'),
      emissiveIntensity: 0.0,
      roughness: 0.4,
      transparent: true,
      opacity: 1.0,
    });

    this.officeGlowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#DCEBFA'),
      emissive: new THREE.Color('#9ED0FF'),
      emissiveIntensity: 0.0,
      roughness: 0.3,
      transparent: true,
      opacity: 1.0,
    });

    this.planOutlineMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#8E8678'),
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    this.planShadowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#6B6357'),
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });

    this.roofPrismGeo = this.createPitchedRoofGeometry();
  }

  /** 住宅立面：极简水平宽窗与错落温馨微光（稀疏克制） */
  private createResidentialFacadeTex(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 256);

    for (let row = 2; row < 14; row++) {
      const y = row * 17;
      for (let col = 0; col < 3; col++) {
        const hash = Math.abs(Math.sin(row * 19.1 + col * 47.3) * 9123.7) % 1;
        if (hash < 0.34) {
          ctx.fillStyle = '#FFE4B8';
          ctx.globalAlpha = 0.35 + hash * 1.4;
          ctx.fillRect(10 + col * 38, y, 26, 6);
        }
      }
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** 商业立面：底层通透暖金大橱窗 + 简洁横幅灯带 */
  private createCommercialFacadeTex(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 128);

    // 底层通透商业橱窗（画面底部 28%）
    ctx.fillStyle = '#FFD791';
    ctx.globalAlpha = 0.85;
    ctx.fillRect(8, 92, 112, 28);
    // 二层极简横向灯带
    ctx.globalAlpha = 0.45;
    ctx.fillRect(12, 56, 104, 10);
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** 办公立面：现代玻璃幕墙细密水平层光带（极简高级写字楼感） */
  private createOfficeFacadeTex(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 256);

    for (let row = 1; row < 18; row++) {
      const y = row * 13;
      const hash = Math.abs(Math.sin(row * 31.7) * 5432.1) % 1;
      ctx.fillStyle = '#B8DEFF';
      ctx.globalAlpha = hash < 0.45 ? 0.52 : 0.14;
      ctx.fillRect(8, y, 112, 4);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /** 工业立面：克制的单条高窗带（clerestory），不贴住宅小窗 */
  private createIndustrialFacadeTex(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 128);

    ctx.fillStyle = '#D4E4F4';
    ctx.globalAlpha = 0.32;
    ctx.fillRect(14, 34, 100, 7);
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createPitchedRoofGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(-0.5, 0);
    shape.lineTo(0.5, 0);
    shape.lineTo(0, 0.45);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
    geo.translate(0, 0, -0.5);
    return geo;
  }

  private computeVisualSig(item: BuildingRenderItem): string {
    return `${item.archetype}|${item.category}|${item.lifecycle === 'vacant' ? 'v' : 'a'}|${item.footprintW.toFixed(2)}|${item.footprintD.toFixed(2)}|${item.height.toFixed(2)}`;
  }

  public syncBuildings(buildings: BuildingRenderItem[]): void {
    const seen = new Set<string>();
    for (const item of buildings) {
      seen.add(item.id);
      const sig = this.computeVisualSig(item);
      const existing = this.managed.get(item.id);
      if (existing) {
        if (existing.visualSig !== sig) {
          this.group.remove(existing.wrapper);
          const nextWrapper = this.buildArchetypeMesh(item);
          nextWrapper.position.set(item.x, item.baseY, item.z);
          nextWrapper.rotation.y = item.rotation;
          this.group.add(nextWrapper);
          existing.wrapper = nextWrapper;
          existing.visualSig = sig;
          existing.currentGrowth = Math.min(existing.currentGrowth, item.growthProgress);
        } else {
          existing.wrapper.position.set(item.x, item.baseY, item.z);
          existing.wrapper.rotation.y = item.rotation;
        }
        existing.item = item;
      } else {
        const wrapper = this.buildArchetypeMesh(item);
        wrapper.position.set(item.x, item.baseY, item.z);
        wrapper.rotation.y = item.rotation;
        this.group.add(wrapper);
        this.managed.set(item.id, {
          item,
          wrapper,
          currentGrowth: item.growthProgress,
          visualSig: sig,
        });
      }
    }

    for (const [id, entry] of this.managed.entries()) {
      if (!seen.has(id)) {
        this.group.remove(entry.wrapper);
        this.managed.delete(id);
      }
    }
  }

  private buildArchetypeMesh(item: BuildingRenderItem): THREE.Group {
    const g = new THREE.Group();
    const key = item.lifecycle === 'vacant' ? 'vacant' : item.category;
    const boxMats = this.boxMatSets[key];
    const roofMat = this.roofMaterials[key];
    const { footprintW: w, footprintD: d, height: h } = item;

    const addPart = (
      geo: THREE.BufferGeometry,
      m: THREE.Material | THREE.Material[],
      x: number,
      y: number,
      z: number,
    ) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { pickKind: 'building', pickId: item.id };
      g.add(mesh);
      return mesh;
    };

    if (item.archetype === 'villa_coast') {
      // 海滨低密别墅：现代平顶挑檐露台 + 二层退台体量
      const baseH = h * 0.56;
      addPart(new THREE.BoxGeometry(w, baseH, d), boxMats, 0, baseH / 2, 0);
      const upperH = h * 0.44;
      addPart(new THREE.BoxGeometry(w * 0.72, upperH, d * 0.78), boxMats, -w * 0.08, baseH + upperH / 2, 0);
      addPart(new THREE.BoxGeometry(w * 0.88, 0.1, d * 0.92), roofMat, -w * 0.04, h + 0.05, 0);
    } else if (item.archetype === 'villa_hill') {
      // 山景低密别墅：经典宽檐人字斜坡顶
      const bodyH = h * 0.62;
      addPart(new THREE.BoxGeometry(w, bodyH, d), boxMats, 0, bodyH / 2, 0);
      const roof = addPart(this.roofPrismGeo, roofMat, 0, bodyH, 0);
      roof.scale.set(w * 1.1, h * 0.88, d * 1.06);
    } else if (item.archetype === 'suburb_house') {
      // 低密庭院住宅：坡顶小楼 + 精致低矮院落基座
      addPart(new THREE.BoxGeometry(w * 1.08, 0.14, d * 1.08), roofMat, 0, 0.07, 0);
      const bodyH = h * 0.62;
      addPart(new THREE.BoxGeometry(w * 0.92, bodyH, d * 0.9), boxMats, 0, 0.14 + bodyH / 2, 0);
      const roof = addPart(this.roofPrismGeo, roofMat, 0, 0.14 + bodyH, 0);
      roof.scale.set(w * 0.98, h * 0.76, d * 0.96);
    } else if (item.archetype === 'village') {
      // 乡野民居：低矮双翼院落小屋
      const bodyH = h * 0.58;
      addPart(new THREE.BoxGeometry(w * 0.64, bodyH, d * 0.86), boxMats, -w * 0.18, bodyH / 2, 0);
      const roof1 = addPart(this.roofPrismGeo, roofMat, -w * 0.18, bodyH, 0);
      roof1.scale.set(w * 0.68, h * 0.65, d * 0.9);
      addPart(new THREE.BoxGeometry(w * 0.36, bodyH * 0.75, d * 0.52), boxMats, w * 0.3, (bodyH * 0.75) / 2, d * 0.16);
    } else if (item.archetype === 'urban_village') {
      // 紧凑城中村住宅：窄高错落双体握手楼
      addPart(new THREE.BoxGeometry(w * 0.54, h, d * 0.86), boxMats, -w * 0.22, h / 2, -d * 0.05);
      addPart(new THREE.BoxGeometry(w * 0.46, h * 0.82, d * 0.78), boxMats, w * 0.24, (h * 0.82) / 2, d * 0.08);
    } else if (item.archetype === 'public_housing') {
      // 平价紧凑公寓：规整板楼 + 极简水平连廊腰线
      addPart(new THREE.BoxGeometry(w, h, d * 0.82), boxMats, 0, h / 2, 0);
      addPart(new THREE.BoxGeometry(w * 1.03, 0.12, d * 0.86), roofMat, 0, h * 0.52, 0);
      addPart(new THREE.BoxGeometry(w * 1.03, 0.1, d * 0.86), roofMat, 0, h - 0.06, 0);
    } else if (item.archetype === 'mid_apt') {
      // 中高层社区住宅：点式现代住宅 + 顶部女儿墙收口
      addPart(new THREE.BoxGeometry(w, h, d), boxMats, 0, h / 2, 0);
      addPart(new THREE.BoxGeometry(w * 0.82, 0.2, d * 0.82), roofMat, 0, h + 0.1, 0);
    } else if (item.archetype === 'luxury_tower' || item.archetype === 'cbd_tower') {
      const baseH = h * 0.72;
      addPart(new THREE.BoxGeometry(w, baseH, d), boxMats, 0, baseH / 2, 0);
      const topH = h * 0.28;
      addPart(new THREE.BoxGeometry(w * 0.76, topH, d * 0.76), boxMats, 0, baseH + topH / 2, 0);
      if (item.category === 'office') {
        addPart(new THREE.BoxGeometry(w * 0.78, 0.12, d * 0.78), this.officeGlowMat, 0, baseH + topH * 0.8, 0);
      } else if (item.lifecycle !== 'vacant') {
        addPart(new THREE.BoxGeometry(w * 0.78, 0.1, d * 0.78), this.accentGlowMat, 0, baseH + topH * 0.84, 0);
      }
    } else if (item.archetype === 'mall' || item.archetype === 'street_shop') {
      addPart(new THREE.BoxGeometry(w, h, d), boxMats, 0, h / 2, 0);
      addPart(new THREE.BoxGeometry(w * 1.015, Math.min(0.4, h * 0.25), d * 1.015), this.accentGlowMat, 0, 0.22, 0);
    } else if (item.archetype === 'factory_urban') {
      // 紧凑都市工坊：精致现代工业体量 + 双小锯齿天窗 + 屋顶极简设备方盒（无重工高罐，适配高密产城混合街区）
      const hallH = h * 0.78;
      addPart(new THREE.BoxGeometry(w, hallH, d), boxMats, 0, hallH / 2, 0);
      for (let i = 0; i < 2; i++) {
        const ridge = addPart(this.roofPrismGeo, roofMat, (i - 0.5) * (w * 0.44), hallH, 0);
        ridge.scale.set(w * 0.42, h * 0.42, d * 0.88);
      }
      addPart(new THREE.BoxGeometry(w * 0.24, h * 0.16, d * 0.24), roofMat, w * 0.26, hallH + h * 0.08, -d * 0.24);
    } else if (item.archetype === 'factory_heavy' || item.archetype === 'factory_light') {
      const hallH = h * 0.72;
      addPart(new THREE.BoxGeometry(w, hallH, d), boxMats, 0, hallH / 2, 0);
      const ridgeCount = 2;
      for (let i = 0; i < ridgeCount; i++) {
        // 锯齿屋顶严格用纯素面 roofMat
        const ridge = addPart(this.roofPrismGeo, roofMat, (i - 0.5) * (w / ridgeCount), hallH, 0);
        ridge.scale.set(w / ridgeCount, h * 0.65, d);
      }
      if (item.archetype === 'factory_heavy') {
        addPart(new THREE.CylinderGeometry(0.32, 0.32, h * 1.05, 12), roofMat, w * 0.36, (h * 1.05) / 2, d * 0.35);
      }
    } else if (item.archetype === 'university') {
      addPart(new THREE.BoxGeometry(w, h * 0.65, d * 0.45), boxMats, 0, h * 0.325, -d * 0.22);
      addPart(new THREE.BoxGeometry(w * 0.3, h, d * 0.75), boxMats, -w * 0.32, h / 2, 0);
      addPart(new THREE.BoxGeometry(w * 0.3, h, d * 0.75), boxMats, w * 0.32, h / 2, 0);
      addPart(new THREE.BoxGeometry(w * 0.96, 0.14, d * 0.42), this.accentGlowMat, 0, h * 0.52, -d * 0.22);
    } else {
      addPart(new THREE.BoxGeometry(w, h, d), boxMats, 0, h / 2, 0);
    }

    // 2D 建筑制图极细描边 + 柔和纸艺微投影（仅在 2D 俯视下柔和显现，切 3D 自动淡出，不破坏治愈画风）
    const hw = w / 2;
    const hd = d / 2;
    const outlinePts = [
      new THREE.Vector3(-hw, h + 0.02, -hd),
      new THREE.Vector3(hw, h + 0.02, -hd),
      new THREE.Vector3(hw, h + 0.02, hd),
      new THREE.Vector3(-hw, h + 0.02, hd),
    ];
    const outlineLine = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(outlinePts),
      this.planOutlineMat,
    );
    outlineLine.renderOrder = 6;
    g.add(outlineLine);

    const shadowGeo = new THREE.PlaneGeometry(w * 1.04, d * 1.04);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMesh = new THREE.Mesh(shadowGeo, this.planShadowMat);
    shadowMesh.position.set(0.11, 0.006, 0.13);
    shadowMesh.renderOrder = 4;
    g.add(shadowMesh);

    return g;
  }

  public update(dt: number, extrudeFactor: number): void {
    const smooth = 1 - Math.exp(-6 * dt);
    for (const entry of this.managed.values()) {
      entry.currentGrowth += (entry.item.growthProgress - entry.currentGrowth) * smooth;
      const scaleY = Math.max(0.03, extrudeFactor * entry.currentGrowth);
      entry.wrapper.scale.set(1, scaleY, 1);
    }

    // 随 2D ↔ 2.5D 平滑交叉淡入/淡出制图描边与纸艺微投影（2D 时清晰锐利，3D 时交由真实阴影接管）
    const planWeight = Math.max(0, Math.min(1, 1 - (extrudeFactor - 0.04) / 0.52));
    if (this.isUnderground) {
      this.planOutlineMat.opacity = 0.06;
      this.planShadowMat.opacity = 0;
    } else {
      const dayOutline = 0.06 + planWeight * 0.42;
      const nightOutline = 0.08 + planWeight * 0.24;
      this.planOutlineMat.opacity = dayOutline + (nightOutline - dayOutline) * this.nightFactor;
      this.planShadowMat.opacity = planWeight * 0.145 * (1 - this.nightFactor);
    }
  }

  public setUndergroundMode(underground: boolean): void {
    this.isUnderground = underground;
    const op = underground ? 0.16 : 1.0;
    const dw = !underground;
    for (const [key, mat] of Object.entries(this.roofMaterials)) {
      mat.opacity = key === 'vacant' ? (underground ? 0.12 : 0.72) : op;
      mat.depthWrite = dw;
    }
    for (const [key, mat] of Object.entries(this.facadeMaterials)) {
      if (key === 'vacant') continue;
      mat.opacity = op;
      mat.depthWrite = dw;
    }
    this.accentGlowMat.opacity = underground ? 0.14 : 1.0;
    this.accentGlowMat.depthWrite = dw;
    this.officeGlowMat.opacity = underground ? 0.14 : 1.0;
    this.officeGlowMat.depthWrite = dw;
  }

  public setAtmosphere(isDark: boolean, emissiveBoost: number): void {
    this.setAtmosphereFactor(isDark ? 1 : 0, emissiveBoost);
  }

  /** 连续昼夜插值因子 nightFactor ∈ [0, 1]，建筑体块色温与窗灯无缝同步过渡 */
  public setAtmosphereFactor(nightFactor: number, emissiveBoost: number): void {
    const f = Math.max(0, Math.min(1, nightFactor));
    this.nightFactor = f;
    this.planOutlineMat.color.set('#8E8678').lerp(new THREE.Color('#647996'), f);
    const setPair = (key: string, darkHex: string, lightHex: string) => {
      this.roofMaterials[key].color.set(lightHex).lerp(new THREE.Color(darkHex), f);
      this.facadeMaterials[key].color.set(lightHex).lerp(new THREE.Color(darkHex), f);
    };

    // 静谧夜景保持高级素雅的蓝灰建筑沙盘体块 + 克制的差异化立面微光
    setPair('residential', '#4B5B73', PALETTE.buildings.residential);
    setPair('commercial', '#566175', PALETTE.buildings.commercial);
    setPair('office', '#435875', PALETTE.buildings.office);
    setPair('industrial', '#3D4C60', PALETTE.buildings.industrial);
    this.roofMaterials.vacant.color.set(PALETTE.buildings.vacant).lerp(new THREE.Color('#364354'), f);

    this.facadeMaterials.residential.emissiveIntensity = emissiveBoost * 0.58;
    this.facadeMaterials.commercial.emissiveIntensity = emissiveBoost * 0.75;
    this.facadeMaterials.office.emissiveIntensity = emissiveBoost * 0.72;
    this.facadeMaterials.industrial.emissiveIntensity = emissiveBoost * 0.45;

    this.accentGlowMat.emissiveIntensity = emissiveBoost * 0.95;
    this.officeGlowMat.emissiveIntensity = emissiveBoost * 1.0;
  }
}
