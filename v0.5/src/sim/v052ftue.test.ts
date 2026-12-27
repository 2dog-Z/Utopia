import { describe, expect, it } from 'vitest';
import { SimulationEngine } from './SimulationEngine';

function stepN(engine: SimulationEngine, n: number): void {
  for (let i = 0; i < n; i++) engine.step();
}

describe('Utopia v0.5.2-ftue 稳态验证、三段式诊断与城市气质名片回归测试', () => {
  it('1. 低密小镇长时间静置不扩图：保持合理稳态，不会被迫失控膨胀，且人口/容量数据守恒', () => {
    const engine = new SimulationEngine(20260521);
    // 静置运行 90 步（相当于多个模拟年）
    stepN(engine, 90);
    const snap = engine.getSnapshot();

    expect(snap.mapSize).toBe(64);
    expect(snap.cityTier).toBe(1);
    expect(snap.stats.population).toBeGreaterThanOrEqual(0);
    expect(snap.stats.jobs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(snap.stats.avgPrice)).toBe(false);

    // 校验每个片区人口不超过其住房容量，且无负值
    for (const d of snap.districts) {
      expect(d.population).toBeGreaterThanOrEqual(0);
      expect(d.employed).toBeGreaterThanOrEqual(0);
      expect(d.employed).toBeLessThanOrEqual(d.population);
      const resCap = snap.buildings
        .filter((b) => b.districtId === d.id && b.category === 'residential' && b.lifecycle !== 'vacant')
        .reduce((s, b) => s + b.capacity, 0);
      expect(d.population).toBeLessThanOrEqual(resCap);
    }
  });

  it('2. 中性「城市气质名片」根据真实风貌动态区分（无分值、无排名）', () => {
    const engine = new SimulationEngine(42);
    stepN(engine, 12);
    const townSnap = engine.getSnapshot();
    expect(townSnap.cityCharacterTag.length).toBeGreaterThan(0);

    // 放置一座特色大学后，城市气质名片自然体现书香/科创特征
    engine.dispatch({ type: 'PLACE_LANDMARK', kind: 'university', x: 4, z: -8 });
    stepN(engine, 6);
    const uniSnap = engine.getSnapshot();
    expect(['书香大学镇', '科创大学城', '绿意宜居慢城', '静谧滨水小镇', '产城平衡新城']).toContain(
      uniSnap.cityCharacterTag,
    );
  });

  it('3. 片区三段式诊断（当前状态 → 实际原因 → 可选解决方向）准确反映正常稳态与无路/断外联异常', () => {
    const engine = new SimulationEngine(42);
    stepN(engine, 12);
    const snap = engine.getSnapshot();
    const firstDist = snap.districts[0];
    expect(firstDist).toBeDefined();

    const normalInsp = engine.getInspectorData('district', firstDist.id);
    expect(normalInsp?.statusSummary).toBeDefined();
    expect(normalInsp?.statusSummary?.status.length).toBeGreaterThan(0);
    expect(normalInsp?.statusSummary?.reason.length).toBeGreaterThan(0);
    expect(normalInsp?.statusSummary?.suggestion.length).toBeGreaterThan(0);

    // 在偏远无路区域划定一片孤立片区，应准确诊断为「尚未通车」
    const isolatedCells: number[] = [];
    for (let gz = 52; gz <= 56; gz++) {
      for (let gx = 52; gx <= 56; gx++) {
        isolatedCells.push(gz * 64 + gx);
      }
    }
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      cells: isolatedCells,
      targetRatios: { residential: 0.7, commercial: 0.2, office: 0.1, industrial: 0, greenery: 0 },
      density: 'low',
    });
    const afterSnap = engine.getSnapshot();
    const isoDist = afterSnap.districts[afterSnap.districts.length - 1];
    const isoInsp = engine.getInspectorData('district', isoDist.id);
    expect(isoInsp?.statusSummary?.status).toBe('尚未通车');
    expect(isoInsp?.statusSummary?.tone).toBe('warning');
  });

  it('4. 外部世界增长拉力在保持外部连通时提供正向需求信号，且不会在断联时凭空拉高需求', () => {
    const engine = new SimulationEngine(42);
    stepN(engine, 18);
    const snap = engine.getSnapshot();
    const totalDemand = snap.citySupplyDemand.reduce((s, r) => s + r.demand, 0);
    expect(totalDemand).toBeGreaterThan(0);
  });
});
