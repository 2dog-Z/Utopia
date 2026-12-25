import { describe, expect, it } from 'vitest';
import {
  INDUSTRY_SPECS,
  evaluateDensitySuitability,
  pickIndustryForDistrict,
} from '../config/industries';
import { SeededPRNG } from './prng';
import { SimulationEngine } from './SimulationEngine';
import { worldToGrid } from './TerrainGenerator';

function makeRectCells(minX: number, maxX: number, minZ: number, maxZ: number, mapSize = 64): number[] {
  const cells: number[] = [];
  for (let wz = minZ; wz <= maxZ; wz++) {
    for (let wx = minX; wx <= maxX; wx++) {
      const [gx, gz] = worldToGrid(wx, wz, mapSize);
      cells.push(gz * mapSize + gx);
    }
  }
  return cells;
}

describe('v0.4.2 18 类细分产业、8 类住宅风貌与密度适宜度回归测试', () => {
  it('1. 18 类细分产业配置完整（工 6 / 办 6 / 商 6）且「无重工准入」政策严格生效', () => {
    const all = Object.values(INDUSTRY_SPECS);
    expect(all.length).toBe(18);
    expect(all.filter((s) => s.category === 'industrial').length).toBe(6);
    expect(all.filter((s) => s.category === 'office').length).toBe(6);
    expect(all.filter((s) => s.category === 'commercial').length).toBe(6);

    const rng = new SeededPRNG(42);
    for (let i = 0; i < 40; i++) {
      const id = pickIndustryForDistrict(
        'industrial',
        {
          avgPrice: 4.0,
          nearWater: false,
          nearHill: false,
          hasMetro: false,
          hasBus: false,
          hasAutoSchool: true,
          isHighDensity: true,
          policies: ['zero_heavy_industry'],
        },
        rng,
      );
      expect(INDUSTRY_SPECS[id].affinities.includes('heavy')).toBe(false);
    }
  });

  it('2. 仿真引擎自动为非住宅建筑分配细分行业，并在单栋信息卡与片区主导产业中真实聚合', () => {
    const engine = new SimulationEngine(20260401);
    const cells = makeRectCells(4, 15, 4, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '产城测试区',
      cells,
      targetRatios: { residential: 0.2, commercial: 0.25, office: 0.35, industrial: 0.15, greenery: 0.05 },
      density: 'high',
    });

    for (let i = 0; i < 48; i++) engine.step(true);

    const snap = engine.getSnapshot();
    const dist = snap.districts.find((d) => d.name === '产城测试区')!;
    const nonRes = snap.buildings.filter((b) => b.districtId === dist.id && b.category !== 'residential');
    expect(nonRes.length).toBeGreaterThanOrEqual(3);
    expect(nonRes.every((b) => Boolean(b.industryId && INDUSTRY_SPECS[b.industryId]))).toBe(true);

    // 单栋非住宅建筑诊断卡应返回真实细分行业名称与简介
    const b0 = nonRes[0];
    const card = engine.getInspectorData('building', b0.id);
    expect(card?.buildingDetails?.industryId).toBe(b0.industryId);
    expect(card?.buildingDetails?.industryLabel).toBe(INDUSTRY_SPECS[b0.industryId!].label);
    expect(card?.subtitle).toContain(INDUSTRY_SPECS[b0.industryId!].label);

    // 片区 dominantIndustries 应来自真实 18 类行业标签
    const allLabels = new Set(Object.values(INDUSTRY_SPECS).map((s) => s.label));
    expect(dist.dominantIndustries.length).toBeGreaterThanOrEqual(1);
    expect(dist.dominantIndustries.some((ind) => allLabels.has(ind.label))).toBe(true);
  });

  it('3. 密度适宜度纯函数按地形、轨交、均价与限高政策返回准确轻提示', () => {
    const limited = evaluateDensitySuitability({
      selectedDensity: 'high',
      avgPrice: 7.0,
      hasTransit: true,
      isHighHill: false,
      cityPopulation: 3000,
      cityJobs: 2000,
      isHeightLimited: true,
    });
    expect(limited.recommended).toBe('low');
    expect(limited.badge).toBe('风貌限高');

    const hill = evaluateDensitySuitability({
      selectedDensity: 'high',
      avgPrice: 5.5,
      hasTransit: false,
      isHighHill: true,
      cityPopulation: 2000,
      cityJobs: 1500,
      isHeightLimited: false,
    });
    expect(hill.recommended).toBe('low');
    expect(hill.tone).toBe('warn');

    const tod = evaluateDensitySuitability({
      selectedDensity: 'high',
      avgPrice: 6.2,
      hasTransit: true,
      isHighHill: false,
      cityPopulation: 1800,
      cityJobs: 1500,
      isHeightLimited: false,
    });
    expect(tod.recommended).toBe('high');
    expect(tod.tone).toBe('positive');

    const early = evaluateDensitySuitability({
      selectedDensity: 'high',
      avgPrice: 2.2,
      hasTransit: false,
      isHighHill: false,
      cityPopulation: 150,
      cityJobs: 100,
      isHeightLimited: false,
    });
    expect(early.recommended).toBe('low');
    expect(early.tone).toBe('warn');
  });

  it('4. 向下兼容旧版存档：加载不含 industryId 的 v0.4.1 存档时自动按区位补齐细分行业', () => {
    const engine = new SimulationEngine(20260401);
    const save = engine.exportSave();
    for (const b of save.buildings) {
      delete b.industryId;
    }

    const engine2 = new SimulationEngine(999);
    engine2.loadSave(save, true);
    const loadedNonRes = engine2.getSnapshot().buildings.filter((b) => b.category !== 'residential');
    expect(loadedNonRes.length).toBeGreaterThanOrEqual(1);
    expect(loadedNonRes.every((b) => Boolean(b.industryId && INDUSTRY_SPECS[b.industryId]))).toBe(true);
  });
});
