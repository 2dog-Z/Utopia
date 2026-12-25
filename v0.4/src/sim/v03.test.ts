import { describe, expect, it } from 'vitest';
import { computeWalkIsochrone, evalQuadBezier, splitQuadBezier } from './curveMath';
import { SimulationEngine } from './SimulationEngine';
import { worldToGrid } from './TerrainGenerator';

function rectCells(engine: SimulationEngine, x0: number, z0: number, x1: number, z1: number): number[] {
  const snap = engine.getSnapshot();
  const [gx0, gz0] = worldToGrid(x0, z0, snap.mapSize);
  const [gx1, gz1] = worldToGrid(x1, z1, snap.mapSize);
  const cells: number[] = [];
  for (let gz = Math.min(gz0, gz1); gz <= Math.max(gz0, gz1); gz++) {
    for (let gx = Math.min(gx0, gx1); gx <= Math.max(gx0, gx1); gx++) {
      cells.push(gz * snap.mapSize + gx);
    }
  }
  return cells;
}

describe('v0.3 曲线道路、多模态轨交与步行等时圈回归测试', () => {
  it('1. 二次贝塞尔 de Casteljau 无损分裂精度与曲线道路交叉打断', () => {
    const p0: [number, number] = [0, 0];
    const p1: [number, number] = [10, 12];
    const p2: [number, number] = [20, 0];
    const split = splitQuadBezier(p0, p1, p2, 0.4);
    const origMid = evalQuadBezier(p0, p1, p2, 0.4);
    expect(Math.hypot(split.mid[0] - origMid[0], split.mid[1] - origMid[1])).toBeLessThan(1e-6);

    // 验证子曲线上的点严格贴合原曲线
    const origQuarter = evalQuadBezier(p0, p1, p2, 0.2);
    const leftHalf = evalQuadBezier(p0, split.leftControl, split.mid, 0.5);
    expect(Math.hypot(leftHalf[0] - origQuarter[0], leftHalf[1] - origQuarter[1])).toBeLessThan(1e-6);

    // 在引擎中修建一条曲线道路并让另一条道路交叉打断
    const eng = new SimulationEngine(20260401);
    eng.dispatch({ type: 'BUILD_ROAD', from: [8, 4], to: [20, 4], controlPoint: [14, 14], tier: 'arterial' });
    const curvedBefore = eng.getSnapshot().roads.filter((r) => Boolean(r.controlPoint));
    expect(curvedBefore.length).toBeGreaterThanOrEqual(1);

    eng.dispatch({ type: 'BUILD_ROAD', from: [14, 2], to: [14, 16], tier: 'arterial' });
    const curvedAfter = eng.getSnapshot().roads.filter((r) => Boolean(r.controlPoint));
    expect(curvedAfter.length).toBeGreaterThanOrEqual(2);
  });

  it('2. 步行等时圈受河流阻断，无桥不可跨河、架桥后立即连通', () => {
    const eng = new SimulationEngine(20260401);
    const snap = eng.getSnapshot();
    const { riverBaseX, riverAmp, riverPhase } = snap.terrain.features;

    // 在远离初始跨河桥（z=-2）的南段河岸（z=16）测试等时圈
    const testZ = 16;
    const riverX = riverBaseX + Math.sin(testZ * 0.075 + riverPhase) * riverAmp;
    const eastBankX = riverX + 4.0;
    const westBankX = riverX - 4.0;

    const cellsBefore = computeWalkIsochrone(
      eastBankX,
      testZ,
      9.0,
      snap.terrain,
      snap.roads,
      snap.roadNodes,
    );
    const reachedWestBefore = cellsBefore.some((c) => c.wx < westBankX && Math.abs(c.wz - testZ) < 2.5);
    expect(reachedWestBefore).toBe(false);

    // 在 z=16 架一座跨河桥后，再测一次等时圈应成功跨过河到达西岸
    eng.dispatch({ type: 'BUILD_ROAD', from: [westBankX - 2, testZ], to: [eastBankX + 2, testZ], tier: 'arterial' });
    const snapAfter = eng.getSnapshot();
    const cellsAfter = computeWalkIsochrone(
      eastBankX,
      testZ,
      9.5,
      snapAfter.terrain,
      snapAfter.roads,
      snapAfter.roadNodes,
    );
    const reachedWestAfter = cellsAfter.some((c) => c.wx < westBankX + 0.5 && Math.abs(c.wz - testZ) < 2.5);
    expect(reachedWestAfter).toBe(true);
  });

  it('3. 修通地铁后多模态分流生效（transitShare > 0、线路自动配车、客流真实增长）', () => {
    const eng = new SimulationEngine(20260401);
    // 在西侧新建高密住宅区，东侧新建高密商办区
    eng.dispatch({
      type: 'CREATE_DISTRICT',
      name: '西岸居住城',
      cells: rectCells(eng, 4, 6, 12, 14),
      targetRatios: { residential: 0.85, commercial: 0.1, office: 0, industrial: 0, greenery: 0.05 },
      density: 'high',
    });
    eng.dispatch({
      type: 'CREATE_DISTRICT',
      name: '东郊商务心',
      cells: rectCells(eng, 16, -12, 23, -4),
      targetRatios: { residential: 0.1, commercial: 0.3, office: 0.55, industrial: 0, greenery: 0.05 },
      density: 'high',
    });
    eng.dispatch({ type: 'BUILD_ROAD', from: [8, 10], to: [19, -8], tier: 'arterial' });

    for (let i = 0; i < 36; i++) eng.step(true);
    const beforeTransitShare = eng.getSnapshot().stats.transitShare;
    expect(beforeTransitShare).toBe(0);

    // 铺设地铁 1 号线连通两区
    eng.dispatch({ type: 'CREATE_TRANSIT_LINE', mode: 'metro', name: '地铁 1 号线' });
    const lineId = eng.getSnapshot().transitLines[0].id;
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId, x: 8, z: 10 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId, x: 19, z: -8 });

    for (let i = 0; i < 18; i++) eng.step(true);
    const snap = eng.getSnapshot();
    expect(snap.stats.transitShare).toBeGreaterThan(0);
    expect(snap.transitLines[0].ridership).toBeGreaterThan(0);
    expect(snap.transitLines[0].trainCount).toBeGreaterThanOrEqual(1);
    expect(snap.transitLines[0].pathPoints.length).toBeGreaterThanOrEqual(2);
  });

  it('4. 地铁自动闭合环线与双线换乘枢纽识别', () => {
    const eng = new SimulationEngine(20260401);
    eng.dispatch({ type: 'CREATE_TRANSIT_LINE', mode: 'metro', name: '环线 1 号' });
    const line1 = eng.getSnapshot().transitLines[0].id;
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line1, x: 6, z: -2 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line1, x: 14, z: -2 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line1, x: 10, z: 8 });
    // 点回首站附近自动闭合为环线
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line1, x: 6.2, z: -2.1 });
    expect(eng.getSnapshot().transitLines[0].isLoop).toBe(true);

    // 新建 2 号线经过同一首站，自动识别为换乘枢纽
    eng.dispatch({ type: 'CREATE_TRANSIT_LINE', mode: 'metro', name: '2 号线' });
    const line2 = eng.getSnapshot().transitLines[1].id;
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line2, x: 6, z: -2 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'metro', lineId: line2, x: 6, z: 10 });
    const snap = eng.getSnapshot();
    const hub = snap.transitLines[0].stations[0];
    expect(hub.isTransfer).toBe(true);
  });

  it('5. 道路原位升级、公交专用道开关与路口一键变形绝不拆房', () => {
    const eng = new SimulationEngine(20260401);
    for (let i = 0; i < 12; i++) eng.step(true);
    const snapBefore = eng.getSnapshot();
    const bCountBefore = snapBefore.buildings.length;
    const edgeId = snapBefore.roads[0].id;
    const nodeId = snapBefore.roadNodes[0].id;

    eng.dispatch({ type: 'UPGRADE_ROAD', edgeId, tier: 'expressway', hasBusLane: true });
    eng.dispatch({ type: 'SET_JUNCTION_TYPE', nodeId, junctionType: 'roundabout' });

    const snapAfter = eng.getSnapshot();
    expect(snapAfter.buildings.length).toBe(bCountBefore);
    const upgraded = snapAfter.roads.find((r) => r.id === edgeId)!;
    expect(upgraded.tier).toBe('expressway');
    expect(upgraded.hasBusLane).toBe(true);
    expect(snapAfter.roadNodes.find((n) => n.id === nodeId)?.junctionType).toBe('roundabout');
  });

  it('6. 完整 JSON 存档还原曲线控制点、路口形态与地铁/公交线路', () => {
    const eng = new SimulationEngine(20260401);
    eng.dispatch({ type: 'BUILD_ROAD', from: [6, 4], to: [18, 4], controlPoint: [12, 12], tier: 'arterial' });
    const nodeId = eng.getSnapshot().roadNodes[0].id;
    eng.dispatch({ type: 'SET_JUNCTION_TYPE', nodeId, junctionType: 'interchange' });
    eng.dispatch({ type: 'CREATE_TRANSIT_LINE', mode: 'bus', name: '滨海 1 路' });
    const busId = eng.getSnapshot().transitLines[0].id;
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'bus', lineId: busId, x: 6, z: -2 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'bus', lineId: busId, x: 14, z: -2 });

    const save = eng.exportSave();
    const eng2 = new SimulationEngine(999999);
    eng2.loadSave(save);

    const s2 = eng2.getSnapshot();
    expect(s2.roads.some((r) => Boolean(r.controlPoint))).toBe(true);
    expect(s2.roadNodes.find((n) => n.id === nodeId)?.junctionType).toBe('interchange');
    expect(s2.transitLines.length).toBe(1);
    expect(s2.transitLines[0].mode).toBe('bus');
    expect(s2.transitLines[0].stations.length).toBe(2);
  });

  it('7. 公交站仅可放置在道路上，且 Dijkstra 沿真实路网拐弯生成最短公交线路', () => {
    const eng = new SimulationEngine(20260401);
    eng.dispatch({ type: 'CREATE_TRANSIT_LINE', mode: 'bus', name: '1 路公交' });
    const busId = eng.getSnapshot().transitLines[0].id;

    // 远离道路的空地放站应被拒绝
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'bus', lineId: busId, x: 18, z: 18 });
    expect(eng.getSnapshot().transitLines[0].stations.length).toBe(0);

    // 在相互垂直的「星河大道 (z=-2)」与「云溪大道 (x=3)」上各放 1 站
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'bus', lineId: busId, x: 12, z: -1.8 });
    eng.dispatch({ type: 'ADD_TRANSIT_STATION', mode: 'bus', lineId: busId, x: 3.1, z: 10 });
    const line = eng.getSnapshot().transitLines[0];
    expect(line.stations.length).toBe(2);
    // 路径必须经过交叉路口 (3, -2)，而不是斜穿街区直线连接
    const passesCorner = line.pathPoints.some(([px, pz]) => Math.hypot(px - 3, pz - -2) < 0.8);
    expect(passesCorner).toBe(true);
    expect(line.pathPoints.length).toBeGreaterThanOrEqual(3);
  });

  it('8. 路网外部连通性物理约束：孤立路零车流、无路片区不建房、断外部路停止人口流入', () => {
    const eng = new SimulationEngine(20260401);

    // 1. 修一条远离主干网的孤立断头路 → 必须零车流（flowRate === 0）
    eng.dispatch({ type: 'BUILD_ROAD', from: [18, 18], to: [24, 18], tier: 'arterial' });
    for (let i = 0; i < 6; i++) eng.step(true);
    const snap1 = eng.getSnapshot();
    const isolatedRoad = snap1.roads.find(
      (r) => Math.abs(r.points[0][2] - 18) < 1 && Math.abs(r.points[r.points.length - 1][2] - 18) < 1,
    );
    expect(isolatedRoad).toBeDefined();
    expect(isolatedRoad!.flowRate).toBe(0);

    // 2. 在无路空地划片区 → 24 Tick 后依然 0 栋建筑、0 人口
    eng.dispatch({
      type: 'CREATE_DISTRICT',
      name: '孤岛新区',
      cells: rectCells(eng, 16, 8, 22, 13),
      targetRatios: { residential: 0.8, commercial: 0.1, office: 0, industrial: 0, greenery: 0.1 },
      density: 'low',
    });
    for (let i = 0; i < 24; i++) eng.step(true);
    const islandDist = eng.getSnapshot().districts.find((d) => d.name === '孤岛新区')!;
    const islandBldsBefore = eng.getSnapshot().buildings.filter((b) => b.districtId === islandDist.id).length;
    expect(islandBldsBefore).toBe(0);
    expect(islandDist.population).toBe(0);

    // 3. 修路连通「孤岛新区」到「星河大道 (z=-2)」→ 建筑开始生长
    eng.dispatch({ type: 'BUILD_ROAD', from: [19, -2], to: [19, 10], tier: 'arterial' });
    for (let i = 0; i < 18; i++) eng.step(true);
    const islandBldsAfter = eng.getSnapshot().buildings.filter((b) => b.districtId === islandDist.id).length;
    expect(islandBldsAfter).toBeGreaterThan(0);

    // 4. 拆掉连接外部世界的东西向主干道两端 → 全城停止新人口流入
    const extEdges = eng
      .getSnapshot()
      .roads.filter((r) => Math.abs(r.points[0][0]) >= 26 || Math.abs(r.points[r.points.length - 1][0]) >= 26);
    for (const r of extEdges) {
      const mid = r.points[Math.floor(r.points.length / 2)];
      eng.dispatch({ type: 'DEMOLISH_AT', x: mid[0], z: mid[2] });
    }
    const popAtCut = eng.getSnapshot().stats.population;
    for (let i = 0; i < 24; i++) eng.step(true);
    expect(eng.getSnapshot().stats.population).toBeLessThanOrEqual(popAtCut);
  });
});
