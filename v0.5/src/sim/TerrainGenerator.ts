import { createNoise2D } from 'simplex-noise';
import type { ParkPatch, TerrainSnapshot } from '../types/world';
import { SeededPRNG } from './prng';

const DISTRICT_NAMES = [
  '星河渡口',
  '松林坡',
  '云溪畔',
  '南湾里',
  '望海坪',
  '东篱坊',
  '青岚园',
  '白鹭洲',
  '栖霞台',
  '明月湾',
  '翠微巷',
  '临港新区',
  '书院里',
  '听涛轩',
  '桂花坞',
  '长桥坊',
];

const ROAD_NAMES = [
  '星河大道',
  '滨海长街',
  '云溪路',
  '松林东路',
  '南港大道',
  '望海路',
  '东环干道',
  '青岚街',
  '白鹭桥路',
  '明月大道',
  '书院北街',
  '长桥南路',
];

export function gridToWorld(gx: number, gz: number, mapSize: number): [number, number] {
  return [gx - mapSize / 2 + 0.5, gz - mapSize / 2 + 0.5];
}

export function worldToGrid(wx: number, wz: number, mapSize: number): [number, number] {
  return [Math.floor(wx + mapSize / 2), Math.floor(wz + mapSize / 2)];
}

export function isInsideBuildableArea(gx: number, gz: number, mapSize: number, buffer: number): boolean {
  return gx >= buffer && gx < mapSize - buffer && gz >= buffer && gz < mapSize - buffer;
}

export function pickDistrictName(index: number): string {
  if (index < DISTRICT_NAMES.length) return DISTRICT_NAMES[index];
  return `新区 ${index - DISTRICT_NAMES.length + 1} 号`;
}

export function pickRoadName(index: number): string {
  if (index < ROAD_NAMES.length) return ROAD_NAMES[index];
  return `城市道路 ${index + 1} 号`;
}

/**
 * 确定性世界坐标河口/半岛地形生成器（TypedArray 存储）
 * - 以世界中心 (0, 0) 为固定原点，扩图（64 → 96 → 128 → 160）时内核地形 100% 零变动
 * - 西侧海岸线与海湾（water = 2），96+ 自动在西海确定性生成 1~2 座可建离岸岛屿
 * - 穿城蜿蜒河道（water = 1，略偏西中轴）
 * - 东北阶梯山丘（elevation > 0.72 触发自动穿山隧道）
 */
export function generateTerrain(
  seed: number,
  mapSize: number,
  edgeBufferCells: number,
  prevTerrain?: TerrainSnapshot,
): TerrainSnapshot {
  const rng = new SeededPRNG(seed);
  const noise2D = createNoise2D(() => rng.next());

  const total = mapSize * mapSize;
  const elevation = new Float32Array(total);
  const water = new Uint8Array(total);

  // 基准参考尺寸固定为 64，确保扩图后海岸、河道、主山丘的世界坐标纹丝不动
  const baseRef = 64;
  const coastBaseX = -baseRef * 0.31;
  const riverBaseX = -baseRef * 0.12 + rng.range(-2.2, 2.2);
  const riverAmp = rng.range(1.4, 2.6);
  const riverPhase = rng.range(0, Math.PI * 2);
  const hillCx = baseRef * 0.22 + rng.range(-2.5, 2.5);
  const hillCz = -baseRef * 0.22 + rng.range(-2.5, 2.5);

  // 西海离岸岛屿（县城 96×96 起显现第一座，城市 128×128 起显现第二座，坐标完全确定性）
  const island1OffsetZ = rng.range(-6, 8);
  const island2OffsetZ = rng.range(-18, -6);
  const islands: Array<{ cx: number; cz: number; rx: number; rz: number; name: string }> = [];
  if (mapSize >= 96) {
    islands.push({
      cx: -35.5,
      cz: 4 + island1OffsetZ,
      rx: 6.8,
      rz: 9.2,
      name: '西沙离岸岛',
    });
  }
  if (mapSize >= 128) {
    islands.push({
      cx: -50.5,
      cz: island2OffsetZ,
      rx: 7.8,
      rz: 10.6,
      name: '望海列屿',
    });
  }

  // 外环东南浅丘（城市 128×128+ 丰富外围天际线）
  const outerHillCx = 44.5;
  const outerHillCz = 24.0;

  for (let gz = 0; gz < mapSize; gz++) {
    for (let gx = 0; gx < mapSize; gx++) {
      const idx = gz * mapSize + gx;
      const [wx, wz] = gridToWorld(gx, gz, mapSize);
      const n = noise2D(wx * 0.045, wz * 0.045);

      // 1. 西侧海湾 + 离岸岛屿（岛内为平坦可建陆地，环岛为海湾水域）
      const coastX = coastBaseX + Math.sin(wz * 0.08 + riverPhase) * 2.0;
      if (wx < coastX) {
        let onIsland = false;
        for (const isl of islands) {
          const dIsl = Math.hypot((wx - isl.cx) / isl.rx, (wz - isl.cz) / isl.rz);
          if (dIsl <= 1.0) {
            onIsland = true;
            water[idx] = 0;
            elevation[idx] = dIsl <= 0.45 ? 0.45 : Math.max(0, n) * 0.02;
            break;
          }
        }
        if (!onIsland) {
          water[idx] = 2;
          elevation[idx] = 0;
        }
        continue;
      }

      // 2. 穿城蜿蜒河道（与视觉光滑曲线严格对齐）
      const riverCenter = riverBaseX + Math.sin(wz * 0.075 + riverPhase) * riverAmp;
      if (Math.abs(wx - riverCenter) < 2.2) {
        water[idx] = 1;
        elevation[idx] = 0;
        continue;
      }

      // 3. 东北三阶光滑等高线山丘（椭圆半径与视觉光滑台地完全一致）
      const d1 = Math.hypot((wx - hillCx) / 13.5, (wz - hillCz) / 10.5);
      const d2 = Math.hypot((wx - (hillCx + 1.0)) / 10.0, (wz - (hillCz - 1.0)) / 7.8);
      const d3 = Math.hypot((wx - (hillCx + 2.2)) / 6.5, (wz - (hillCz - 1.8)) / 5.0);
      let h = Math.max(0, n) * 0.02;
      if (d3 <= 1.0) h = 1.35;
      else if (d2 <= 1.0) h = 0.9;
      else if (d1 <= 1.0) h = 0.45;

      // 4. 128+ 外环东南浅山
      if (mapSize >= 128 && h < 0.45) {
        const od1 = Math.hypot((wx - outerHillCx) / 11.5, (wz - outerHillCz) / 9.0);
        const od2 = Math.hypot((wx - (outerHillCx + 1.2)) / 7.2, (wz - (outerHillCz + 0.8)) / 5.6);
        if (od2 <= 1.0) h = 0.9;
        else if (od1 <= 1.0) h = 0.45;
      }

      elevation[idx] = h;
    }
  }

  // 若由旧地形扩图，逐格原样保留老城核心区域高程与水体，保证 100% 零突变
  if (prevTerrain && prevTerrain.mapSize < mapSize) {
    const oldSize = prevTerrain.mapSize;
    const offset = Math.floor((mapSize - oldSize) / 2);
    for (let ogz = 0; ogz < oldSize; ogz++) {
      for (let ogx = 0; ogx < oldSize; ogx++) {
        const oldIdx = ogz * oldSize + ogx;
        const newIdx = (ogz + offset) * mapSize + (ogx + offset);
        elevation[newIdx] = prevTerrain.elevation[oldIdx];
        water[newIdx] = prevTerrain.water[oldIdx];
      }
    }
  }

  // 生成安全落于陆地上的天然生态公园绿地
  const parks: ParkPatch[] = prevTerrain ? prevTerrain.parks.map((p) => ({ ...p })) : [];
  if (!prevTerrain) {
    const candidates: Array<[number, number, number, number]> = [
      [riverBaseX - 5.2, -5.5, 3.2, 3.4],
      [riverBaseX + 6.5, 6.2, 3.8, 3.0],
    ];
    for (const [px, pz, pw, pd] of candidates) {
      const [gx, gz] = worldToGrid(px, pz, mapSize);
      if (
        isInsideBuildableArea(gx, gz, mapSize, edgeBufferCells + 2) &&
        water[gz * mapSize + gx] === 0 &&
        elevation[gz * mapSize + gx] < 0.35
      ) {
        parks.push({ x: px, z: pz, w: pw, d: pd });
      }
    }
  }

  return {
    seed,
    mapSize,
    edgeBufferCells,
    elevation,
    water,
    parks,
    features: {
      coastBaseX,
      riverBaseX,
      riverAmp,
      riverPhase,
      hillCx,
      hillCz,
      islands,
    },
  };
}
