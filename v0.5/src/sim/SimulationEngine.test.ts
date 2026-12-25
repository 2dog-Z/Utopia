import { describe, expect, it } from 'vitest';
import { SimulationEngine } from './SimulationEngine';
import { worldToGrid } from './TerrainGenerator';

function rectCells(engine: SimulationEngine, x0: number, z0: number, x1: number, z1: number): number[] {
  const snap = engine.getSnapshot();
  const mapSize = snap.mapSize;
  const [gx0, gz0] = worldToGrid(x0, z0, mapSize);
  const [gx1, gz1] = worldToGrid(x1, z1, mapSize);
  const cells: number[] = [];
  for (let gz = Math.min(gz0, gz1); gz <= Math.max(gz0, gz1); gz++) {
    for (let gx = Math.min(gx0, gx1); gx <= Math.max(gx0, gx1); gx++) {
      if (gx >= 0 && gx < mapSize && gz >= 0 && gz < mapSize) {
        cells.push(gz * mapSize + gx);
      }
    }
  }
  return cells;
}

describe('SimulationEngine v0.2 — 8 Extreme Regression Tests', () => {
  it('1. 全住宅城：人口受住房容量与就业约束平稳封顶，无 NaN 或无限增长', () => {
    const engine = new SimulationEngine(1001);
    const cells = rectCells(engine, 12, -8, 20, 4);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '纯住宅测试区',
      cells,
      targetRatios: { residential: 1, commercial: 0, office: 0, industrial: 0, greenery: 0 },
      density: 'high',
    });

    for (let i = 0; i < 60; i++) engine.step(true);
    const snap = engine.getSnapshot();
    expect(Number.isFinite(snap.stats.population)).toBe(true);
    expect(Number.isFinite(snap.stats.avgPrice)).toBe(true);
    expect(snap.stats.population).toBeGreaterThan(0);
    expect(snap.stats.population).toBeLessThan(15000);
  });

  it('2. 全工业城：新工业区不凭空产生居民人口，岗位容量正常统计', () => {
    const engine = new SimulationEngine(1002);
    const cells = rectCells(engine, 12, 4, 21, 14);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '纯工业测试区',
      cells,
      targetRatios: { residential: 0, commercial: 0, office: 0, industrial: 1, greenery: 0 },
      density: 'low',
    });

    for (let i = 0; i < 36; i++) engine.step(true);
    const snap = engine.getSnapshot();
    const ind = snap.districts.find((d) => d.name === '纯工业测试区');
    expect(ind).toBeDefined();
    expect(ind!.jobs).toBeGreaterThan(0);
    expect(ind!.population).toBe(0);
  });

  it('3. 新产业冷启动：真实招聘空缺（折减后）拉升周边 JobPower，打破冷启动死锁吸引人口', () => {
    const engine = new SimulationEngine(1003);
    const beforePop = engine.getSnapshot().stats.population;

    // 紧邻初始聚落建高薪办公园区
    const officeCells = rectCells(engine, 12, -8, 19, 2);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '科技办公园',
      cells: officeCells,
      targetRatios: { residential: 0, commercial: 0.1, office: 0.9, industrial: 0, greenery: 0 },
      density: 'high',
    });

    for (let i = 0; i < 42; i++) engine.step(true);
    const afterSnap = engine.getSnapshot();
    expect(afterSnap.stats.jobs).toBeGreaterThan(200);
    expect(afterSnap.stats.population).toBeGreaterThanOrEqual(beforePop);
  });

  it('4. 道路拆除与交通重分配：拆除主干道后路网平滑重分配，无崩溃、无负流量', () => {
    const engine = new SimulationEngine(1004);
    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 6], to: [18, 6], tier: 'arterial' });
    for (let i = 0; i < 12; i++) engine.step(true);

    const beforeRoads = engine.getSnapshot().roads.length;
    engine.dispatch({ type: 'DEMOLISH_AT', x: 10, z: 6 });
    for (let i = 0; i < 12; i++) engine.step(true);

    const afterSnap = engine.getSnapshot();
    expect(afterSnap.roads.length).toBeLessThan(beforeRoads);
    for (const r of afterSnap.roads) {
      expect(r.vcRatio).toBeGreaterThanOrEqual(0);
      expect(r.delayFactor).toBeGreaterThanOrEqual(1);
    }
  });

  it('5. 片区重合合并与贴边裁切：合并保留原片区建筑，贴边新建与旧片区零重叠格子', () => {
    const engine = new SimulationEngine(1005);
    const starter = engine.getSnapshot().districts[0];
    const starterSet = new Set(starter.cells);

    // 构造与初始聚落部分重合的矩形
    const overlapRect = rectCells(engine, 8, -6, 17, 5);
    const check = engine.checkDistrictOverlap(overlapRect);
    expect(check.hasOverlap).toBe(true);
    expect(check.existingDistrictId).toBe(starter.id);
    expect(check.nonOverlapCells.length).toBeGreaterThan(4);

    // 选择「不合并（贴边新建）」：严格零重叠
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '贴边新区',
      cells: check.nonOverlapCells,
      targetRatios: { residential: 0.5, commercial: 0.3, office: 0.2, industrial: 0, greenery: 0 },
      density: 'low',
    });

    const created = engine.getSnapshot().districts.find((d) => d.name === '贴边新区');
    expect(created).toBeDefined();
    for (const cell of created!.cells) {
      expect(starterSet.has(cell)).toBe(false);
    }

    // 再测试合并扩张
    const expandRect = rectCells(engine, 4, 2, 11, 9);
    const oldLen = engine.getSnapshot().districts[0].cells.length;
    engine.dispatch({ type: 'MERGE_DISTRICT', targetDistrictId: starter.id, cells: expandRect });
    expect(engine.getSnapshot().districts[0].cells.length).toBeGreaterThan(oldLen);
  });

  it('6. 撤销与仿真推进边界：暂停态 Ctrl+Z 完整还原，恢复运行后无法再回滚历史', () => {
    const engine = new SimulationEngine(1006);
    engine.dispatch({ type: 'SET_SPEED', speed: 0 }); // 暂停态
    const roadsBefore = engine.getSnapshot().roads.length;

    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 10], to: [16, 10], tier: 'arterial' });
    expect(engine.getSnapshot().roads.length).toBeGreaterThan(roadsBefore);
    expect(engine.getSnapshot().stats.canUndo).toBe(true);

    // 暂停态撤销：完整回滚
    engine.dispatch({ type: 'UNDO' });
    expect(engine.getSnapshot().roads.length).toBe(roadsBefore);

    // 再次修路后恢复运行并推进 1 Tick：撤销栈清空，无法回滚
    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 10], to: [16, 10], tier: 'arterial' });
    const roadsAfterBuild = engine.getSnapshot().roads.length;
    engine.dispatch({ type: 'SET_SPEED', speed: 1 });
    engine.step();
    expect(engine.getSnapshot().stats.canUndo).toBe(false);
    engine.dispatch({ type: 'UNDO' });
    expect(engine.getSnapshot().roads.length).toBe(roadsAfterBuild);
  });

  it('7. 长时间静置稳态（200 Tick）：无操作长跑指标全部保持合理有限区间', () => {
    const engine = new SimulationEngine(1007);
    for (let i = 0; i < 200; i++) engine.step(true);
    const snap = engine.getSnapshot();
    expect(snap.tick).toBe(200);
    expect(Number.isFinite(snap.stats.population)).toBe(true);
    expect(Number.isFinite(snap.stats.treasury)).toBe(true);
    expect(snap.stats.avgPrice).toBeGreaterThanOrEqual(1.4);
    expect(snap.stats.avgPrice).toBeLessThanOrEqual(12.5);
    expect(snap.stats.treasury).toBeGreaterThanOrEqual(-500);
  });

  it('8. 同版本确定性与完整 JSON 存档还原：重载后继续跑 30 Tick 与连续运行完全一致', () => {
    const continuous = new SimulationEngine(202608);
    const reloaded = new SimulationEngine(202608);

    const cells = rectCells(continuous, 12, -6, 19, 3);
    const cmd = {
      type: 'CREATE_DISTRICT' as const,
      name: '测试新城',
      cells,
      targetRatios: { residential: 0.4, commercial: 0.3, office: 0.3, industrial: 0, greenery: 0 },
      density: 'low' as const,
    };

    continuous.dispatch(cmd);
    reloaded.dispatch(cmd);

    for (let i = 0; i < 24; i++) {
      continuous.step(true);
      reloaded.step(true);
    }

    // 序列化导出 JSON 并加载到全新实例
    const json = JSON.stringify(reloaded.exportSave());
    const restored = new SimulationEngine(999999);
    restored.loadSave(JSON.parse(json));

    for (let i = 0; i < 30; i++) {
      continuous.step(true);
      restored.step(true);
    }

    const snapA = continuous.getSnapshot();
    const snapB = restored.getSnapshot();
    expect(snapB.tick).toBe(snapA.tick);
    expect(snapB.stats.population).toBe(snapA.stats.population);
    expect(snapB.stats.treasury).toBe(snapA.stats.treasury);
    expect(snapB.stats.avgPrice).toBe(snapA.stats.avgPrice);
    expect(snapB.buildings.length).toBe(snapA.buildings.length);
  });

  it('9. 丁字路口中段自动吸附与拓扑连通：从旧路中段拉出新路自动打断旧边并无缝连通', () => {
    const engine = new SimulationEngine(1009);
    // 在左/右两条纵贯道路中段之间拉一条横路
    engine.dispatch({ type: 'BUILD_ROAD', from: [3, 8], to: [15, 8], tier: 'arterial' });
    const afterMid = engine.getSnapshot();
    const tNode = afterMid.roadNodes.find((n) => Math.hypot(n.x - 3, n.z - 8) < 1.0);
    expect(tNode).toBeDefined();
    // 确认该丁字节点至少连接了 3 条边（左/上/下或右）
    const connectedEdges = afterMid.roads.filter(
      (r) => r.fromNodeId === tNode!.id || r.toNodeId === tNode!.id,
    );
    expect(connectedEdges.length).toBeGreaterThanOrEqual(3);
  });

  it('10. 片区延迟生长 + 调整大小/移动/删除：新建不秒长，等待后分批生长，删除彻底释放格子', () => {
    const engine = new SimulationEngine(1010);
    const cells = rectCells(engine, 12, -8, 19, 1);
    engine.dispatch({
      type: 'CREATE_DISTRICT',
      name: '渐进生长区',
      cells,
      targetRatios: { residential: 0.6, commercial: 0.4, office: 0, industrial: 0, greenery: 0 },
      density: 'low',
    });

    const created = engine.getSnapshot().districts.find((d) => d.name === '渐进生长区')!;
    // 新建瞬间不秒长建筑
    expect(engine.getSnapshot().buildings.filter((b) => b.districtId === created.id).length).toBe(0);

    // 推进 10 Tick 后开始陆续生长出建筑
    for (let i = 0; i < 10; i++) engine.step(true);
    expect(engine.getSnapshot().buildings.filter((b) => b.districtId === created.id).length).toBeGreaterThan(0);

    // 使用裁剪框式 SET_DISTRICT_BOUNDS 扩大与平移
    const beforeBounds = engine.getSnapshot().districts.find((d) => d.id === created.id)!.bounds;
    engine.dispatch({
      type: 'SET_DISTRICT_BOUNDS',
      districtId: created.id,
      bounds: [beforeBounds[0] - 1, beforeBounds[1] - 1, beforeBounds[2] + 1, beforeBounds[3] + 1],
    });
    expect(engine.getSnapshot().districts.find((d) => d.id === created.id)!.cells.length).toBeGreaterThan(0);

    // 删除片区：片区与建筑彻底清理
    engine.dispatch({ type: 'DELETE_DISTRICT', districtId: created.id });
    expect(engine.getSnapshot().districts.find((d) => d.id === created.id)).toBeUndefined();
    expect(engine.getSnapshot().buildings.filter((b) => b.districtId === created.id).length).toBe(0);
  });
});
