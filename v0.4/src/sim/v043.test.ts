import { describe, expect, it } from 'vitest';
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

describe('v0.4.3 特色公建（大学/公园）、街区口袋绿地与新闻聚合回归测试', () => {
  it('1. 主动选址建设特色大学与大型公园：拉升周边片区均价与学区覆盖，且独立于片区删除', () => {
    const engine = new SimulationEngine(20260401);
    const starterBefore = engine.getSnapshot().districts[0];
    const priceBefore = starterBefore.avgPrice;

    // 在初始聚落附近平地放置一座特色大学与一座大型公园
    engine.dispatch({ type: 'PLACE_LANDMARK', kind: 'university', x: 8, z: 8 });
    engine.dispatch({ type: 'PLACE_LANDMARK', kind: 'park', x: 14, z: 8 });

    const snap = engine.getSnapshot();
    expect(snap.landmarks.length).toBe(2);
    const uni = snap.landmarks.find((l) => l.kind === 'university')!;
    const park = snap.landmarks.find((l) => l.kind === 'park')!;
    expect(uni.radius).toBe(14);
    expect(park.radius).toBe(12);

    const starterAfter = snap.districts[0];
    expect(starterAfter.hasAutoSchool).toBe(true);
    expect(starterAfter.avgPrice).toBeGreaterThan(priceBefore);

    // 校验地标诊断卡
    const card = engine.getInspectorData('landmark', uni.id);
    expect(card?.kind).toBe('landmark');
    expect(card?.landmarkDetails?.servedDistrictCount).toBeGreaterThanOrEqual(1);

    // 删除片区绝不误删城市地标
    engine.dispatch({ type: 'DELETE_DISTRICT', districtId: starterAfter.id });
    expect(engine.getSnapshot().landmarks.length).toBe(2);

    // 通过拆改或专属指令可单独拆除地标
    engine.dispatch({ type: 'DEMOLISH_AT', x: uni.x, z: uni.z, landmarkId: uni.id });
    expect(engine.getSnapshot().landmarks.length).toBe(1);
  });

  it('2. 片区街区口袋绿地实体化：设置绿地占比后自动在空隙长出口袋公园，删片区同步清理', () => {
    const engine = new SimulationEngine(20260401);
    const snap0 = engine.getSnapshot();
    // 初始聚落「星河渡口」含 10% 绿地，应自动长出至少 1 处口袋绿地
    expect(snap0.pocketParks.length).toBeGreaterThanOrEqual(1);

    const starterId = snap0.districts[0].id;
    const cells = makeRectCells(4, 14, 5, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '翠绿社区',
      cells,
      targetRatios: { residential: 0.7, commercial: 0.15, office: 0, industrial: 0, greenery: 0.15 },
      density: 'low',
    });
    for (let i = 0; i < 24; i++) engine.step(true);

    const dist = engine.getSnapshot().districts.find((d) => d.name === '翠绿社区')!;
    const distParks = engine.getSnapshot().pocketParks.filter((p) => p.districtId === dist.id);
    expect(distParks.length).toBeGreaterThanOrEqual(1);

    // 删除该片区后，其专属口袋绿地同步清空，但初始片区的口袋绿地不受影响
    engine.dispatch({ type: 'DELETE_DISTRICT', districtId: dist.id });
    expect(engine.getSnapshot().pocketParks.filter((p) => p.districtId === dist.id).length).toBe(0);
    expect(engine.getSnapshot().pocketParks.filter((p) => p.districtId === starterId).length).toBeGreaterThanOrEqual(1);
  });

  it('3. 《城市日报》36 Tick 时间窗相似事件聚合：同类连续播报自动合并并递增 count 计数', () => {
    const engine = new SimulationEngine(20260401);
    const starterId = engine.getSnapshot().districts[0].id;

    // 连续 3 次调整规划占比，触发同 tag「规划调整」
    for (let i = 0; i < 3; i++) {
      engine.dispatch({
        type: 'UPDATE_DISTRICT',
        districtId: starterId,
        targetRatios: { residential: 0.6, commercial: 0.2, office: 0.1, industrial: 0, greenery: 0.1 },
        density: 'low',
        freedom: 'free',
        policies: [],
      });
    }

    const events = engine.getSnapshot().recentEvents.filter((e) => e.tag === '规划调整');
    expect(events.length).toBe(1);
    expect(events[0].count).toBe(3);
  });

  it('4. 存档读写与旧版兼容：完整保留地标、口袋绿地与聚合计数', () => {
    const engine = new SimulationEngine(20260401);
    engine.dispatch({ type: 'PLACE_LANDMARK', kind: 'university', x: 8, z: 8 });
    const save = engine.exportSave();
    expect(save.landmarks?.length).toBe(1);
    expect((save.pocketParks?.length ?? 0)).toBeGreaterThanOrEqual(1);

    const engine2 = new SimulationEngine(999);
    engine2.loadSave(save, true);
    expect(engine2.getSnapshot().landmarks.length).toBe(1);
    expect(engine2.getSnapshot().pocketParks.length).toBeGreaterThanOrEqual(1);
  });

  it('5. 单体建筑与公建地标拖动迁移：辐射范围、片区归属与周边均价/岗位影响同步转移', () => {
    const engine = new SimulationEngine(20260401);
    // 先在初始聚落旁放一所大学，再把大学迁到远处（x=-18, z=10）
    engine.dispatch({ type: 'PLACE_LANDMARK', kind: 'university', x: 8, z: 8 });
    const uni = engine.getSnapshot().landmarks[0];
    const starterWithUni = engine.getSnapshot().districts[0].avgPrice;

    engine.dispatch({ type: 'MOVE_LANDMARK', landmarkId: uni.id, x: -18, z: 10 });
    const movedUni = engine.getSnapshot().landmarks[0];
    expect(movedUni.x).toBe(-18);
    expect(movedUni.z).toBe(10);
    // 大学移走后，原聚落失去辐射红利，均价同步回落
    expect(engine.getSnapshot().districts[0].avgPrice).toBeLessThan(starterWithUni);

    // 跨片区迁移单体建筑：在南侧新建第二片区，把初始聚落一栋楼拖入新片区
    const d2Cells = makeRectCells(5, 14, 6, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '迁移目标区',
      cells: d2Cells,
      targetRatios: { residential: 0.5, commercial: 0.3, office: 0.2, industrial: 0, greenery: 0 },
      density: 'low',
    });
    const d2 = engine.getSnapshot().districts.find((d) => d.name === '迁移目标区')!;
    const b0 = engine.getSnapshot().buildings.find((b) => b.districtId === engine.getSnapshot().districts[0].id)!;
    engine.dispatch({ type: 'MOVE_BUILDING', buildingId: b0.id, x: 9, z: 9 });

    const movedB = engine.getSnapshot().buildings.find((b) => b.id === b0.id)!;
    expect(movedB.districtId).toBe(d2.id);
    expect(movedB.x).toBe(9);
    expect(movedB.z).toBe(9);

    // 原地旋转地标与单体建筑（不改坐标仅更新朝向）
    engine.dispatch({ type: 'MOVE_LANDMARK', landmarkId: uni.id, x: -18, z: 10, rotation: Math.PI / 2 });
    engine.dispatch({ type: 'MOVE_BUILDING', buildingId: b0.id, x: 9, z: 9, rotation: Math.PI });
    const snapAfterRotate = engine.getSnapshot();
    const rotatedUni = snapAfterRotate.landmarks.find((l) => l.id === uni.id)!;
    const rotatedB = snapAfterRotate.buildings.find((b) => b.id === b0.id)!;
    expect(rotatedUni.rotation).toBeCloseTo(Math.PI / 2, 5);
    expect(rotatedB.rotation).toBeCloseTo(Math.PI, 5);

    // 道路诊断卡应能清晰定位主要/次要车流的起讫点与车流量
    const busyRoad = snapAfterRotate.roads.find((r) => r.vcRatio > 0);
    expect(busyRoad).toBeTruthy();
    const roadIns = engine.getInspectorData('road', busyRoad!.id);
    expect(roadIns?.roadDetails?.flowSources.length).toBeGreaterThan(0);
    expect(roadIns?.roadDetails?.flowSources[0].volume).toBeGreaterThan(0);
    expect(roadIns?.roadDetails?.flowSources[0].fromLabel.length).toBeGreaterThan(0);
    expect(roadIns?.roadDetails?.flowSources[0].toLabel.length).toBeGreaterThan(0);
  });
});
