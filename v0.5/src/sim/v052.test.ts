import { describe, expect, it } from 'vitest';
import { SimulationEngine } from './SimulationEngine';

function stepN(engine: SimulationEngine, n: number): void {
  for (let i = 0; i < n; i++) engine.step();
}

describe('Utopia v0.5.2 铁路与外部连接回归测试', () => {
  it('1. 支持直线与曲线铺设铁轨，触达边界自动标记外部铁路口，并在扩图后自动外推保持贯通', () => {
    const engine = new SimulationEngine(42);
    // 从城市核心向东边界铺设一条曲线铁路（64x64 地图东边界为 x = +32）
    engine.dispatch({
      type: 'BUILD_RAIL',
      from: [4, 10],
      controlPoint: [18, 13],
      to: [30.5, 10],
    });

    const snapBefore = engine.getSnapshot();
    expect(snapBefore.railSegments.length).toBe(1);
    expect(snapBefore.railSegments[0].controlPoint).toBeDefined();
    expect(snapBefore.railNodes.some((n) => n.isExternal)).toBe(true);

    // 扩图至 96x96（新东边界为 x = +48）
    engine.dispatch({ type: 'EXPAND_MAP', forceSandbox: true });
    const snapAfter = engine.getSnapshot();
    expect(snapAfter.mapSize).toBe(96);
    expect(snapAfter.railSegments.length).toBeGreaterThanOrEqual(2);
    expect(snapAfter.railNodes.some((n) => n.isExternal && n.x >= 46)).toBe(true);
  });

  it('2. 连通外部边界的货运站能吸收工业外运货流，降低公路货车压力并产出日货运吨数', () => {
    const engine = new SimulationEngine(42);
    // 在东侧工业区铺设直通东边界的铁路
    engine.dispatch({ type: 'BUILD_RAIL', from: [8, 12], to: [30.5, 12] });
    stepN(engine, 16);
    const snapNoStation = engine.getSnapshot();
    expect(snapNoStation.railStations.length).toBe(0);

    // 贴近东侧工业区放置铁路货运站
    engine.dispatch({ type: 'PLACE_RAIL_STATION', kind: 'freight', x: 12, z: 12 });
    stepN(engine, 10);

    const snapWithFreight = engine.getSnapshot();
    expect(snapWithFreight.railStations.length).toBe(1);
    const freightStation = snapWithFreight.railStations[0];
    expect(freightStation.kind).toBe('freight');
    expect(freightStation.connectedToExternal).toBe(true);
    expect(freightStation.dailyFreightTons).toBeGreaterThan(0);

    const insp = engine.getInspectorData('railStation', freightStation.id);
    expect(insp).not.toBeNull();
    expect(insp?.railStationDetails?.kind).toBe('freight');
    expect(insp?.railStationDetails?.dailyFreightTons).toBeGreaterThan(0);
  });

  it('3. 铁路客运站自动接入多模态 TrafficRouter 并在连通外部后产生真实客流', () => {
    const engine = new SimulationEngine(42);
    // 铺设一条横贯南北片区并触达南边界的铁路
    engine.dispatch({ type: 'BUILD_RAIL', from: [2, -16], to: [2, 30.5] });
    engine.dispatch({ type: 'PLACE_RAIL_STATION', kind: 'passenger', x: 2, z: -12 });
    engine.dispatch({ type: 'PLACE_RAIL_STATION', kind: 'passenger', x: 2, z: 10 });

    stepN(engine, 16);
    const snap = engine.getSnapshot();
    expect(snap.railStations.length).toBe(2);
    expect(snap.railStations.every((s) => s.connectedToExternal)).toBe(true);
    const totalPax = snap.railStations.reduce((sum, s) => sum + s.dailyPassengers, 0);
    expect(totalPax).toBeGreaterThan(0);
  });

  it('4. 未触达地图边界的孤立铁路不会虚构外部货运吞吐量', () => {
    const engine = new SimulationEngine(42);
    engine.dispatch({ type: 'BUILD_RAIL', from: [-4, 10], to: [12, 10] });
    engine.dispatch({ type: 'PLACE_RAIL_STATION', kind: 'freight', x: 6, z: 10 });
    stepN(engine, 10);

    const snap = engine.getSnapshot();
    expect(snap.railStations.length).toBe(1);
    expect(snap.railStations[0].connectedToExternal).toBe(false);
    expect(snap.railStations[0].dailyFreightTons).toBe(0);
  });

  it('5. 铁路网、客货运站与自定义重命名支持完整存档导出与恢复，且支持拆除', () => {
    const engine = new SimulationEngine(42);
    engine.dispatch({ type: 'BUILD_RAIL', from: [4, 8], to: [30.5, 8] });
    engine.dispatch({ type: 'PLACE_RAIL_STATION', kind: 'passenger', x: 10, z: 8 });
    const stId = engine.getSnapshot().railStations[0].id;
    engine.dispatch({ type: 'RENAME_ENTITY', kind: 'railStation', id: stId, name: '乌托邦东站' });

    const save = engine.exportSave();
    expect(save.railEdges?.length).toBe(1);
    expect(save.railStations?.length).toBe(1);
    expect(save.railStations?.[0].name).toBe('乌托邦东站');

    const restored = new SimulationEngine(99);
    restored.loadSave(save);
    const rSnap = restored.getSnapshot();
    expect(rSnap.railSegments.length).toBe(1);
    expect(rSnap.railStations.length).toBe(1);
    expect(rSnap.railStations[0].name).toBe('乌托邦东站');

    restored.dispatch({ type: 'DELETE_RAIL_STATION', stationId: stId });
    expect(restored.getSnapshot().railStations.length).toBe(0);
  });
});
