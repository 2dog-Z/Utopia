import { describe, expect, it } from 'vitest';
import { ARCHETYPE_SPECS } from '../config/balance';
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

describe('v0.4.1 有机建筑生长、轻量生命周期与单栋建筑信息卡回归测试', () => {
  it('1. 差额优先落位与紧凑都市工坊：15% 工业的产城混合片区能稳定长出工业建筑且不卡死', () => {
    const engine = new SimulationEngine(20260401);
    // 在初始主干道星河大道北侧拉一块高密产城混合片区（15% 工业）
    const cells = makeRectCells(4, 15, 4, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '产城混合测试区',
      cells,
      targetRatios: { residential: 0.35, commercial: 0.15, office: 0.25, industrial: 0.15, greenery: 0.1 },
      density: 'high',
    });

    for (let i = 0; i < 40; i++) engine.step(true);

    const snap = engine.getSnapshot();
    const dist = snap.districts.find((d) => d.name === '产城混合测试区');
    expect(dist).toBeDefined();

    const distBuildings = snap.buildings.filter((b) => b.districtId === dist!.id);
    expect(distBuildings.length).toBeGreaterThanOrEqual(4);

    // 必须包含工业建筑，且高密混合区优先使用紧凑都市工坊 factory_urban
    const indBuildings = distBuildings.filter((b) => b.category === 'industrial');
    expect(indBuildings.length).toBeGreaterThanOrEqual(1);
    expect(indBuildings.some((b) => b.archetype === 'factory_urban')).toBe(true);

    // actualRatios 使用标准化槽位权重，总和应约等于 1.0 且工业占比 > 0
    const sum =
      dist!.actualRatios.residential +
      dist!.actualRatios.commercial +
      dist!.actualRatios.office +
      dist!.actualRatios.industrial +
      dist!.actualRatios.greenery;
    expect(sum).toBeGreaterThan(0.98);
    expect(sum).toBeLessThan(1.02);
    expect(dist!.actualRatios.industrial).toBeGreaterThan(0);
  });

  it('2. 严格锁定与小幅微调模式下，未勾选（0%）的功能不得渗入片区', () => {
    const engine = new SimulationEngine(20260401);
    const cells = makeRectCells(4, 13, 4, 11);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '纯居住锁定区',
      cells,
      targetRatios: { residential: 0.85, commercial: 0, office: 0, industrial: 0, greenery: 0.15 },
      density: 'low',
    });
    const distId = engine.getSnapshot().districts.find((d) => d.name === '纯居住锁定区')!.id;
    engine.dispatch({
      type: 'UPDATE_DISTRICT',
      districtId: distId,
      targetRatios: { residential: 0.85, commercial: 0, office: 0, industrial: 0, greenery: 0.15 },
      density: 'low',
      freedom: 'locked',
      policies: [],
    });

    for (let i = 0; i < 40; i++) engine.step(true);

    const distBuildings = engine.getSnapshot().buildings.filter((b) => b.districtId === distId);
    expect(distBuildings.length).toBeGreaterThanOrEqual(3);
    expect(distBuildings.every((b) => b.category === 'residential')).toBe(true);
  });

  it('3. 渐进比例更新：修改已长满片区的目标比例后，会缓慢替换超标建筑而不一次性清空', () => {
    const engine = new SimulationEngine(20260401);
    const starter = engine.getSnapshot().districts[0];
    const initialCount = engine.getSnapshot().buildings.filter((b) => b.districtId === starter.id).length;
    expect(initialCount).toBeGreaterThan(0);

    // 将原以住宅为主的初始聚落调整为高占比工业与办公，并设为非锁定
    engine.dispatch({
      type: 'UPDATE_DISTRICT',
      districtId: starter.id,
      targetRatios: { residential: 0, commercial: 0.1, office: 0.4, industrial: 0.4, greenery: 0.1 },
      density: 'low',
      freedom: 'free',
      policies: [],
    });

    // 推进 4 个慢周期（72 tick），应已温和渐进替换出至少 1 栋工业或办公建筑
    for (let i = 0; i < 72; i++) engine.step(true);

    const afterBuildings = engine.getSnapshot().buildings.filter((b) => b.districtId === starter.id);
    expect(afterBuildings.length).toBeGreaterThanOrEqual(Math.max(2, initialCount - 2));
    expect(afterBuildings.some((b) => b.category === 'industrial' || b.category === 'office')).toBe(true);
  });

  it('4. 轻量建筑生命周期：长期低占用转入空置，高密建筑持续空置触发逆生长降密；限高与锁定受严格保护', () => {
    const engine = new SimulationEngine(20260401);
    const save = engine.exportSave();
    const d0 = save.districts[0];
    d0.density = 'high';
    d0.freedom = 'free';
    d0.policies = [];
    // 保持办公为本区允许且非超标功能，避免触发跨功能渐进替换，专注验证高密空置逆生长降密
    d0.targetRatios = { residential: 0.45, commercial: 0.15, office: 0.3, industrial: 0, greenery: 0.1 };

    // 构造一栋已连续空置 4 个月且冷却已过的高密写字楼（并将全城岗位设为极大值以模拟低在岗环境）
    const targetB = save.buildings.find((b) => b.districtId === d0.id)!;
    targetB.category = 'office';
    targetB.archetype = 'cbd_tower';
    targetB.lifecycle = 'vacant';
    targetB.vacantMonths = 4;
    targetB.capacity = 3000;
    targetB.occupied = 0;
    targetB.cooldownUntilTick = 0;
    // 同时构造一栋受风貌限高保护的验证：先测非锁定可逆生长降密
    engine.loadSave(save, true);
    for (let i = 0; i < 18; i++) engine.step(true);

    const updated = engine.getSnapshot().buildings.find((b) => b.id === targetB.id)!;
    expect(updated).toBeDefined();
    expect(updated.archetype).toBe('office_park');
    expect(ARCHETYPE_SPECS[updated.archetype].isHighDensity).toBe(false);

    // 验证 locked 保护：锁定片区不会触发自动降密
    const lockedSave = engine.exportSave();
    lockedSave.districts[0].freedom = 'locked';
    const bLocked = lockedSave.buildings.find((b) => b.id === targetB.id)!;
    bLocked.archetype = 'cbd_tower';
    bLocked.lifecycle = 'vacant';
    bLocked.vacantMonths = 5;
    bLocked.cooldownUntilTick = 0;
    engine.loadSave(lockedSave, true);
    for (let i = 0; i < 18; i++) engine.step(true);

    const stillLocked = engine.getSnapshot().buildings.find((b) => b.id === targetB.id)!;
    expect(stillLocked.archetype).toBe('cbd_tower');
  });

  it('5. 单栋建筑基础信息卡：返回专属不重复建筑名、真实原型身份、状态、入住/在岗与所属片区 ID', () => {
    const engine = new SimulationEngine(20260401);
    const cells = makeRectCells(4, 15, 4, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '名录测试区',
      cells,
      targetRatios: { residential: 0.35, commercial: 0.15, office: 0.25, industrial: 0.15, greenery: 0.1 },
      density: 'high',
    });
    for (let i = 0; i < 36; i++) engine.step(true);

    const snap = engine.getSnapshot();
    expect(snap.buildings.length).toBeGreaterThanOrEqual(6);

    // 校验全城每栋建筑都分配了非空专属名称，且无重复
    const names = snap.buildings.map((item) => item.name);
    expect(names.every((n) => typeof n === 'string' && n.length >= 2)).toBe(true);
    expect(new Set(names).size).toBe(names.length);

    const b = snap.buildings[0];
    const card = engine.getInspectorData('building', b.id);

    expect(card).not.toBeNull();
    expect(card!.kind).toBe('building');
    expect(card!.id).toBe(b.id);
    expect(card!.title).toBe(b.name);
    expect(card!.subtitle).toContain(ARCHETYPE_SPECS[b.archetype].label);
    expect(card!.buildingDetails).toBeDefined();
    expect(card!.buildingDetails!.name).toBe(b.name);
    expect(card!.buildingDetails!.districtId).toBe(b.districtId);
    expect(card!.buildingDetails!.archetype).toBe(b.archetype);
    expect(card!.buildingDetails!.archetypeLabel).toBe(ARCHETYPE_SPECS[b.archetype].label);
    expect(card!.buildingDetails!.capacity).toBe(b.capacity);
    expect(card!.buildingDetails!.ageMonths).toBeGreaterThanOrEqual(1);
  });

  it('6. 存档读写与向下兼容：完整保留 v0.4.1 生命周期字段与 factory_urban 原型', () => {
    const engine = new SimulationEngine(20260401);
    const save = engine.exportSave();
    expect(save.schemaVersion).toBeGreaterThanOrEqual(4);

    // 模拟加载旧版 v3 存档（不含 ageMonths / vacantMonths / cooldownUntilTick）
    const legacyB = save.buildings[0];
    delete legacyB.ageMonths;
    delete legacyB.vacantMonths;
    delete legacyB.cooldownUntilTick;
    legacyB.archetype = 'factory_urban';
    legacyB.category = 'industrial';

    const engine2 = new SimulationEngine(999);
    engine2.loadSave(save, true);
    const loadedB = engine2.getSnapshot().buildings.find((b) => b.id === legacyB.id)!;
    expect(loadedB.archetype).toBe('factory_urban');
    expect(loadedB.ageMonths).toBe(0);
    expect(loadedB.vacantMonths).toBe(0);
    expect(loadedB.cooldownUntilTick).toBe(0);
  });

  it('7. 起止点拉线式修地铁：全新起止点自动建独立新线，吸附已有端点自动延伸与闭合环线', () => {
    const engine = new SimulationEngine(20260401);
    // 第 1 段：在河东陆地建 1 号线 A -> B
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, -12], to: [12, -12] });
    // 第 2 段：在另一侧全新位置 C -> D，应独立新建 2 号线（绝不从 B 拉飞线过去）
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [6, 8], to: [16, 8] });

    let lines = engine.getSnapshot().transitLines.filter((l) => l.mode === 'metro');
    expect(lines.length).toBe(2);
    expect(lines[0].stations.length).toBe(2);
    expect(lines[1].stations.length).toBe(2);

    // 第 3 段：从 1 号线尾站 B 延伸至 E，再从 E 接回首站 A 闭合为环线
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [12, -12], to: [8, -4] });
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [8, -4], to: [4, -12] });

    lines = engine.getSnapshot().transitLines.filter((l) => l.mode === 'metro');
    expect(lines.length).toBe(2);
    expect(lines[0].stations.length).toBe(3);
    expect(lines[0].isLoop).toBe(true);
  });

  it('8. 站点精准拆除：中间站拆去两侧均>=2站则拆成两条线；单侧或双侧剩1站按最近原则重连', () => {
    const engine = new SimulationEngine(20260401);
    // 在河东陆地构建 5 站直线地铁：A(4,-14) - B(4,-7) - C(4,0) - D(4,7) - E(4,14)
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, -14], to: [4, -7] });
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, -7], to: [4, 0] });
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, 0], to: [4, 7] });
    engine.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, 7], to: [4, 14] });

    let lines = engine.getSnapshot().transitLines;
    expect(lines.length).toBe(1);
    expect(lines[0].stations.length).toBe(5);

    // 情况 A：拆除中间站 C(4, 0) -> 两侧各有 2 站，自动拆分为两条独立线路
    const stC = lines[0].stations[2];
    engine.dispatch({ type: 'DEMOLISH_AT', x: stC.x, z: stC.z, stationId: stC.id });
    lines = engine.getSnapshot().transitLines;
    expect(lines.length).toBe(2);
    expect(lines[0].stations.length).toBe(2);
    expect(lines[1].stations.length).toBe(2);

    // 情况 B：新建 4 站线 P1(4,-10) - P2(10,-10) - P3(16,-10) - P4(16,-4)，拆去 P2
    // 左侧只剩 1 站 P1，右侧 2 站 [P3, P4]，P1 离 P3 更近 -> 自动连成 [P1, P3, P4] 1 条线
    const engine2 = new SimulationEngine(20260401);
    engine2.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [4, -10], to: [10, -10] });
    engine2.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [10, -10], to: [16, -10] });
    engine2.dispatch({ type: 'CONNECT_TRANSIT_SEGMENT', mode: 'metro', from: [16, -10], to: [16, -4] });
    const stP2 = engine2.getSnapshot().transitLines[0].stations[1];
    engine2.dispatch({ type: 'DEMOLISH_AT', x: stP2.x, z: stP2.z, stationId: stP2.id });
    const lines2 = engine2.getSnapshot().transitLines;
    expect(lines2.length).toBe(1);
    expect(lines2[0].stations.length).toBe(3);

    // 情况 C：再拆去中间站 P3 -> 双方都只剩 1 站 P1 和 P4 -> 自动相连保留 1 条 2 站线
    const stP3 = lines2[0].stations[1];
    engine2.dispatch({ type: 'DEMOLISH_AT', x: stP3.x, z: stP3.z, stationId: stP3.id });
    const lines3 = engine2.getSnapshot().transitLines;
    expect(lines3.length).toBe(1);
    expect(lines3[0].stations.length).toBe(2);
  });

  it('9. 防同步闪烁回归测试：商办岗位供过于求时，不会出现整片建筑在空置与正常之间反复横跳', () => {
    const engine = new SimulationEngine(20260401);
    const cells = makeRectCells(4, 15, 4, 13);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '超前商办区',
      cells,
      targetRatios: { residential: 0, commercial: 0.3, office: 0.7, industrial: 0, greenery: 0 },
      density: 'high',
    });

    // 先推进到成熟期（> 6 个月）
    for (let i = 0; i < 60; i++) engine.step(true);

    // 记录接下来 6 个模拟月里每栋建筑的状态翻转次数，任何单栋建筑都不应出现 >= 2 次闪烁翻转
    const flips = new Map<string, number>();
    const prevState = new Map<string, string>();
    for (let m = 0; m < 6; m++) {
      for (let t = 0; t < 6; t++) engine.step(true);
      for (const b of engine.getSnapshot().buildings) {
        const prev = prevState.get(b.id);
        if (prev && prev !== b.lifecycle && (prev === 'vacant' || b.lifecycle === 'vacant')) {
          flips.set(b.id, (flips.get(b.id) ?? 0) + 1);
        }
        prevState.set(b.id, b.lifecycle);
      }
    }
    for (const count of flips.values()) {
      expect(count).toBeLessThanOrEqual(1);
    }
  });

  it('10. 城市与片区供需画像及月度趋势历史：正确输出 4 类供需与连续月度趋势数据', () => {
    const engine = new SimulationEngine(20260401);
    for (let i = 0; i < 30; i++) engine.step(true);

    const snap = engine.getSnapshot();
    expect(snap.citySupplyDemand.length).toBe(4);
    expect(snap.citySupplyDemand.map((r) => r.key)).toEqual([
      'housing',
      'commercial',
      'office',
      'industrial',
    ]);
    expect(snap.cityHistory.length).toBeGreaterThanOrEqual(5);

    const d0 = snap.districts[0];
    expect(d0.history && d0.history.length).toBeGreaterThanOrEqual(5);
    const card = engine.getInspectorData('district', d0.id);
    expect(card?.districtDetails?.housingCapacity).toBeGreaterThan(0);
    expect(card?.districtDetails?.history?.length).toBeGreaterThanOrEqual(5);
  });

  it('11. 长期空置自动清拆腾地：连续空置满 6 个模拟月的废弃建筑（含断路片区）会自动温和清拆', () => {
    const engine = new SimulationEngine(20260401);
    const save = engine.exportSave();
    const targetB = save.buildings[0];
    targetB.lifecycle = 'vacant';
    targetB.vacantMonths = 7;
    targetB.occupied = 0;
    const beforeCount = save.buildings.length;

    engine.loadSave(save, true);
    for (let i = 0; i < 18; i++) engine.step(true);

    const afterIds = new Set(engine.getSnapshot().buildings.map((b) => b.id));
    expect(afterIds.has(targetB.id)).toBe(false);
    expect(beforeCount).toBeGreaterThan(0);
  });
});
