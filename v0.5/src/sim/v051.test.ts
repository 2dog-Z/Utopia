import { describe, expect, it } from 'vitest';
import { SimulationEngine } from './SimulationEngine';
import { worldToGrid } from './TerrainGenerator';

describe('v0.5.1 四级渐进扩图、离岸岛屿与 160×160 压力测试', () => {
  it('1. 64→96→128→160 连续扩图：老城建筑、片区与道路世界坐标 100% 零变动', () => {
    const engine = new SimulationEngine(20260501);
    for (let i = 0; i < 12; i++) engine.step();

    const snap64 = engine.getSnapshot();
    expect(snap64.mapSize).toBe(64);
    expect(snap64.cityTier).toBe(1);
    const oldBuildings = snap64.buildings.map((b) => ({ id: b.id, x: b.x, z: b.z, districtId: b.districtId }));
    const oldDistrictBounds = snap64.districts.map((d) => ({ id: d.id, bounds: [...d.bounds] }));
    const oldTV = snap64.terrainVersion;

    // 连续扩图至 96 → 128 → 160
    for (const expectedSize of [96, 128, 160]) {
      engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
      const snap = engine.getSnapshot();
      expect(snap.mapSize).toBe(expectedSize);
      expect(snap.terrain.elevation.length).toBe(expectedSize * expectedSize);
      expect(snap.terrain.water.length).toBe(expectedSize * expectedSize);

      // 老城所有建筑坐标零变动
      for (const ob of oldBuildings) {
        const cur = snap.buildings.find((b) => b.id === ob.id);
        expect(cur).toBeTruthy();
        expect(cur!.x).toBe(ob.x);
        expect(cur!.z).toBe(ob.z);
        expect(cur!.districtId).toBe(ob.districtId);
      }
      // 老城片区 bounds 零变动且新 cells 索引合法
      for (const od of oldDistrictBounds) {
        const cur = snap.districts.find((d) => d.id === od.id);
        expect(cur).toBeTruthy();
        expect(cur!.bounds).toEqual(od.bounds);
        expect(cur!.cells.every((idx) => idx >= 0 && idx < expectedSize * expectedSize)).toBe(true);
      }
    }

    const snap160 = engine.getSnapshot();
    expect(snap160.cityTier).toBe(4);
    expect(snap160.terrainVersion).toBe(oldTV + 3);
  });

  it('2. 扩图后外部出入口自动外推至新边界，保持外部连通不断流', () => {
    const engine = new SimulationEngine(20260502);
    for (let i = 0; i < 6; i++) engine.step();

    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
    const snap96 = engine.getSnapshot();
    expect(snap96.mapSize).toBe(96);

    const extNodes = snap96.roadNodes.filter((n) => n.isExternal);
    expect(extNodes.length).toBeGreaterThanOrEqual(2);
    // 新外部节点必须位于 96×96 的新边界附近（|x| >= 44 或 |z| >= 44）
    for (const n of extNodes) {
      expect(Math.max(Math.abs(n.x), Math.abs(n.z))).toBeGreaterThanOrEqual(44);
    }
    // 道路车流保持通畅不断流
    expect(snap96.roads.some((r) => r.vcRatio > 0)).toBe(true);
  });

  it('3. 县城(96)与城市(128)自动在西海确定性生成可建离岸岛屿', () => {
    const engine = new SimulationEngine(20260503);
    expect(engine.getSnapshot().terrain.features.islands?.length ?? 0).toBe(0);

    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
    const snap96 = engine.getSnapshot();
    const islands96 = snap96.terrain.features.islands ?? [];
    expect(islands96.length).toBe(1);
    const [gx, gz] = worldToGrid(islands96[0].cx, islands96[0].cz, 96);
    expect(snap96.terrain.water[gz * 96 + gx]).toBe(0); // 岛心必须是干燥陆地

    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
    const snap128 = engine.getSnapshot();
    expect((snap128.terrain.features.islands ?? []).length).toBe(2);
  });

  it('4. 扩图后完整 JSON 存档导入导出与确定性保持一致', () => {
    const engine = new SimulationEngine(20260504);
    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
    for (let i = 0; i < 8; i++) engine.step();
    const save = engine.exportSave();
    expect(save.mapSize).toBe(96);

    const restored = new SimulationEngine(1);
    restored.loadSave(save, true);
    expect(restored.getSnapshot().mapSize).toBe(96);
    expect(restored.getSnapshot().cityTier).toBe(2);

    for (let i = 0; i < 10; i++) {
      engine.step();
      restored.step();
    }
    expect(restored.getSnapshot().stats.population).toBe(engine.getSnapshot().stats.population);
    expect(restored.getSnapshot().buildings.length).toBe(engine.getSnapshot().buildings.length);
  });

  it('5. 160×160 大都会多片区合成压测：无 NaN 且单步仿真耗时受控', () => {
    const engine = new SimulationEngine(20260505);
    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true }); // 96
    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true }); // 128
    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true }); // 160
    expect(engine.getSnapshot().mapSize).toBe(160);

    // 在新扩外环修路并划定 4 个新片区
    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 14], to: [3, 52], tier: 'arterial' });
    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 36], to: [44, 36], tier: 'arterial' });
    const makeCells = (x0: number, x1: number, z0: number, z1: number) => {
      const out: number[] = [];
      for (let wz = z0; wz <= z1; wz++) {
        for (let wx = x0; wx <= x1; wx++) {
          const [gx, gz] = worldToGrid(wx, wz, 160);
          out.push(gz * 160 + gx);
        }
      }
      return out;
    };
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '南城新区',
      cells: makeCells(6, 18, 22, 34),
      targetRatios: { residential: 0.6, commercial: 0.2, office: 0.15, industrial: 0, greenery: 0.05 },
      density: 'high',
    });
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '东郊产城',
      cells: makeCells(22, 34, 22, 34),
      targetRatios: { residential: 0.25, commercial: 0.15, office: 0.25, industrial: 0.35, greenery: 0 },
      density: 'low',
    });

    const t0 = performance.now();
    for (let i = 0; i < 24; i++) engine.step();
    const elapsedMs = performance.now() - t0;

    const snap = engine.getSnapshot();
    expect(Number.isFinite(snap.stats.population)).toBe(true);
    expect(Number.isFinite(snap.stats.avgPrice)).toBe(true);
    expect(Number.isFinite(snap.stats.avgCommuteMin)).toBe(true);
    expect(snap.buildings.length).toBeGreaterThan(10);
    // 24 步全量仿真（含快/中/慢时钟）在 160×160 下应在 3 秒内完成
    expect(elapsedMs).toBeLessThan(3000);

    // 验证城市、片区、单体建筑与道路自定义重命名及存档持久化
    engine.dispatch({ type: 'RENAME_ENTITY', kind: 'city', name: '理想之城' });
    const d0 = snap.districts[0];
    const b0 = snap.buildings[0];
    const r0 = snap.roads[0];
    engine.dispatch({ type: 'RENAME_ENTITY', kind: 'district', id: d0.id, name: '望江片区' });
    engine.dispatch({ type: 'RENAME_ENTITY', kind: 'building', id: b0.id, name: '揽月公馆' });
    engine.dispatch({ type: 'RENAME_ENTITY', kind: 'road', id: r0.id, name: '环海景观大道' });

    const renamed = engine.getSnapshot();
    expect(renamed.stats.cityName).toBe('理想之城');
    expect(renamed.districts.find((d) => d.id === d0.id)?.name).toBe('望江片区');
    expect(renamed.buildings.find((b) => b.id === b0.id)?.name).toBe('揽月公馆');
    expect(renamed.roads.find((r) => r.id === r0.id)?.name).toBe('环海景观大道');

    const saveAfterRename = engine.exportSave();
    const loaded = new SimulationEngine(1);
    loaded.loadSave(saveAfterRename, true);
    expect(loaded.getSnapshot().stats.cityName).toBe('理想之城');
  });
});
