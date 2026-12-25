import { BALANCE } from '../config/balance';
import { SeededPRNG } from '../sim/prng';
import {
  WORLD_SCHEMA_VERSION,
  type BuildingArchetype,
  type BuildingRenderItem,
  type DistrictSnapshot,
  type InspectorData,
  type PlayerCommand,
  type RenderSnapshot,
  type RoadSegmentRenderItem,
  type SimSpeed,
  type SimulationEvent,
  type TransitLineRenderItem,
} from '../types/world';
import type { SimulationDriver } from './SimulationDriver';

/**
 * v0.1 动态样板驱动（MockDriver）
 * 严格产出符合正式契约的 RenderSnapshot，包含：
 * - 5 大特色片区（星河湾海滨/豪宅、中央商办 TOD、松林坡大学城/山景别墅、南港工业园、东郊城中村）
 * - 3 级道路与 2 座跨河桥 + 2 条 Harry Beck 地铁折线
 * - 柔和动态剧本：车流呼吸、新建筑沿地铁站拔地而起、新闻事件滚动播报
 */
export class MockDriver implements SimulationDriver {
  private listeners = new Set<(snapshot: RenderSnapshot) => void>();
  private timer: number | null = null;
  private speed: SimSpeed = 1;
  private snapshot: RenderSnapshot;
  private eventCursor = 0;
  private rushHourBoost = 0;

  private readonly scriptedEvents: Array<Omit<SimulationEvent, 'id' | 'tick' | 'monthLabel'>> = [
    {
      severity: 'positive',
      tag: '轨交红利',
      message: '地铁 1 号线串联星河湾与中央 TOD，跨河通勤耗时明显下降',
      focusTarget: { x: 2, z: -1, overlay: 'traffic', inspectKind: 'district', inspectId: 'dist_cbd' },
    },
    {
      severity: 'warning',
      tag: '容量预警',
      message: '东环主干道晚高峰容量压力接近 0.92，部分货运车流正在向南港绕行',
      focusTarget: { x: 11, z: 5, overlay: 'traffic', inspectKind: 'road', inspectId: 'road_east_ring' },
    },
    {
      severity: 'positive',
      tag: '楼市异动',
      message: '受中央 TOD 高薪岗位与海湾景观双重拉动，星河湾房价稳步走高',
      focusTarget: { x: -13, z: -3, overlay: 'price', inspectKind: 'district', inspectId: 'dist_bay' },
    },
    {
      severity: 'info',
      tag: '自然升密',
      message: '中央广场地铁站周边活力旺盛，2 栋商办白模正平滑拔地而起',
      focusTarget: { x: 3, z: -3, overlay: 'none', inspectKind: 'district', inspectId: 'dist_cbd' },
    },
    {
      severity: 'positive',
      tag: '名校崛起',
      message: '松林理工学院依托周边研发办公集聚，晋升 Lv.4 理工名校',
      focusTarget: { x: 11, z: -14, overlay: 'education', inspectKind: 'district', inspectId: 'dist_pine' },
    },
    {
      severity: 'info',
      tag: '城市肌理',
      message: '东郊里紧邻南港工业园，租住需求持续饱满，建议关注公服配套',
      focusTarget: { x: 14, z: 4, overlay: 'price', inspectKind: 'district', inspectId: 'dist_east' },
    },
  ];

  constructor() {
    this.snapshot = this.createInitialSnapshot();
  }

  private createInitialSnapshot(): RenderSnapshot {
    const rng = new SeededPRNG(20260401);

    const districts: DistrictSnapshot[] = [
      {
        id: 'dist_bay',
        name: '星河湾',
        targetRatios: { residential: 0.72, commercial: 0.13, office: 0.0, industrial: 0.0, greenery: 0.15 },
        actualRatios: { residential: 0.7, commercial: 0.15, office: 0.0, industrial: 0.0, greenery: 0.15 },
        density: 'low',
        freedom: 'bounded',
        policies: ['height_limit', 'zero_heavy_industry'],
        avgPrice: 8.6,
        population: 6200,
        jobs: 1450,
        dominantIndustries: [
          { label: '海滨别墅与高密豪宅', share: 0.72 },
          { label: '滨海文旅与精品商业', share: 0.28 },
        ],
        center: [-13, -2],
        bounds: [-19, -12, -7, 8],
        footprintColor: '#EBD9C5',
      },
      {
        id: 'dist_cbd',
        name: '中央商办 TOD',
        targetRatios: { residential: 0.15, commercial: 0.35, office: 0.45, industrial: 0.0, greenery: 0.05 },
        actualRatios: { residential: 0.14, commercial: 0.36, office: 0.45, industrial: 0.0, greenery: 0.05 },
        density: 'high',
        freedom: 'free',
        policies: ['congestion_fee'],
        avgPrice: 7.4,
        population: 8900,
        jobs: 18200,
        dominantIndustries: [
          { label: '金融投资与软件办公', share: 0.56 },
          { label: '地铁上盖购物中心', share: 0.31 },
          { label: '专业服务与餐饮', share: 0.13 },
        ],
        center: [2, -2],
        bounds: [-4, -9, 8, 5],
        footprintColor: '#D6E2EC',
      },
      {
        id: 'dist_pine',
        name: '松林坡大学城',
        targetRatios: { residential: 0.55, commercial: 0.1, office: 0.2, industrial: 0.0, greenery: 0.15 },
        actualRatios: { residential: 0.52, commercial: 0.12, office: 0.21, industrial: 0.0, greenery: 0.15 },
        density: 'low',
        freedom: 'bounded',
        policies: ['university_town', 'zero_heavy_industry'],
        avgPrice: 6.9,
        population: 5400,
        jobs: 4800,
        dominantIndustries: [
          { label: '松林理工学院（Lv.4）', share: 0.45 },
          { label: '科技研发实验室', share: 0.32 },
          { label: '山景别墅与文创市集', share: 0.23 },
        ],
        center: [12, -14],
        bounds: [6, -20, 19, -8],
        footprintColor: '#D8E5D7',
      },
      {
        id: 'dist_east',
        name: '东郊里',
        targetRatios: { residential: 0.78, commercial: 0.17, office: 0.0, industrial: 0.0, greenery: 0.05 },
        actualRatios: { residential: 0.8, commercial: 0.16, office: 0.0, industrial: 0.0, greenery: 0.04 },
        density: 'high',
        freedom: 'free',
        policies: ['night_economy'],
        avgPrice: 2.3,
        population: 12400,
        jobs: 2900,
        dominantIndustries: [
          { label: '高密保障房与城中村', share: 0.76 },
          { label: '社区餐饮与夜市', share: 0.24 },
        ],
        center: [14, 4],
        bounds: [10, -1, 19, 9],
        footprintColor: '#E8DFD1',
      },
      {
        id: 'dist_port',
        name: '南港工业园',
        targetRatios: { residential: 0.05, commercial: 0.05, office: 0.1, industrial: 0.75, greenery: 0.05 },
        actualRatios: { residential: 0.04, commercial: 0.06, office: 0.1, industrial: 0.75, greenery: 0.05 },
        density: 'low',
        freedom: 'free',
        policies: ['tax_free_zone'],
        avgPrice: 1.9,
        population: 1800,
        jobs: 9400,
        dominantIndustries: [
          { label: '机械装备与智能制造', share: 0.48 },
          { label: '仓储物流与冷链', share: 0.32 },
          { label: '电子精密制造', share: 0.2 },
        ],
        center: [9, 15],
        bounds: [1, 10, 18, 20],
        footprintColor: '#DCE0E3',
      },
    ];

    // 先定义道路网络，方便后续生成建筑时严格做点-线段安全边距碰撞避让（彻底杜绝白模压路）
    const roads: RoadSegmentRenderItem[] = [
      {
        id: 'road_bay_bridge',
        name: '星河跨海大桥',
        tier: 'arterial',
        points: [
          [-19, 0.06, -2],
          [-11, 0.06, -2],
          [-7.5, 0.65, -2],
          [-4.5, 0.06, -2],
          [2, 0.06, -2],
        ],
        isBridge: true,
        isTunnel: false,
        hasBusLane: true,
        vcRatio: 0.62,
        delayFactor: 1.04,
        flowRate: 0.72,
      },
      {
        id: 'road_central_avenue',
        name: '中央纵贯大道',
        tier: 'arterial',
        points: [
          [2, 0.06, -22],
          [2, 0.06, -10],
          [2, 0.06, -2],
          [2, 0.06, 9],
          [2, 0.06, 22],
        ],
        isBridge: false,
        isTunnel: false,
        hasBusLane: true,
        vcRatio: 0.78,
        delayFactor: 1.11,
        flowRate: 0.88,
      },
      {
        id: 'road_east_ring',
        name: '东环主干道',
        tier: 'arterial',
        points: [
          [2, 0.06, -2],
          [9.5, 0.06, -2],
          [9.5, 0.06, 5],
          [9.5, 0.06, 14],
          [9.5, 0.06, 22],
        ],
        isBridge: false,
        isTunnel: false,
        hasBusLane: false,
        vcRatio: 0.91,
        delayFactor: 1.24,
        flowRate: 0.96,
      },
      {
        id: 'road_north_express',
        name: '松林快速通道（穿山隧道）',
        tier: 'expressway',
        points: [
          [-18, 0.55, -10],
          [-7.5, 1.05, -10],
          [2, 0.55, -10],
          [5.5, 0.25, -10],
          [13, 0.2, -10],
          [20.5, 0.25, -10],
          [23.5, 0.25, -10],
        ],
        isBridge: true,
        isTunnel: true,
        hasBusLane: false,
        vcRatio: 0.54,
        delayFactor: 1.02,
        flowRate: 0.65,
      },
      {
        id: 'road_south_port',
        name: '南港货运大道',
        tier: 'arterial',
        points: [
          [-14.5, 0.06, 10],
          [-10.5, 0.06, 10],
          [-7.2, 0.65, 10],
          [-4.0, 0.06, 10],
          [2, 0.06, 10],
          [14, 0.06, 10],
          [22, 0.06, 10],
        ],
        isBridge: true,
        isTunnel: false,
        hasBusLane: false,
        vcRatio: 0.71,
        delayFactor: 1.07,
        flowRate: 0.75,
      },
      {
        id: 'road_bay_coast',
        name: '滨海漫步路',
        tier: 'local',
        points: [
          [-14.5, 0.05, -12],
          [-14.5, 0.05, -2],
          [-14.5, 0.05, 10],
        ],
        isBridge: false,
        isTunnel: false,
        hasBusLane: false,
        vcRatio: 0.28,
        delayFactor: 1.0,
        flowRate: 0.28,
      },
      {
        id: 'road_east_local',
        name: '东郊街巷支路',
        tier: 'local',
        points: [
          [9.5, 0.05, 4],
          [14.5, 0.05, 4],
          [19.5, 0.05, 4],
        ],
        isBridge: false,
        isTunnel: false,
        hasBusLane: false,
        vcRatio: 0.68,
        delayFactor: 1.06,
        flowRate: 0.52,
      },
    ];

    // 精确计算点到 2D 线段最短距离，用于建筑避让所有道路与河道
    const distPointToSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
      return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
    };

    const isClearOfRoadsAndWater = (x: number, z: number, w: number, d: number): boolean => {
      const radius = Math.max(w, d) * 0.56;
      // 避开西海湾 (x < -18.2) 和穿城河道 (-9.2 < x < -4.2)
      if (x - radius < -18.2) return false;
      if (x + radius > -9.2 && x - radius < -4.4) return false;

      for (const r of roads) {
        const roadHalfW = r.tier === 'expressway' ? 0.75 : r.tier === 'arterial' ? 0.62 : 0.42;
        const minClearance = radius + roadHalfW + 0.62;
        for (let i = 0; i < r.points.length - 1; i++) {
          const [ax, , az] = r.points[i];
          const [bx, , bz] = r.points[i + 1];
          if (distPointToSeg(x, z, ax, az, bx, bz) < minClearance) {
            return false;
          }
        }
      }
      return true;
    };

    const buildings: BuildingRenderItem[] = [];
    let bIdx = 0;

    const addBuilding = (
      districtId: string,
      category: BuildingRenderItem['category'],
      archetype: BuildingArchetype,
      x: number,
      z: number,
      w: number,
      d: number,
      h: number,
      baseY = 0,
      growthProgress = 1,
      lifecycle: BuildingRenderItem['lifecycle'] = 'active',
    ) => {
      if (!isClearOfRoadsAndWater(x, z, w, d)) return;
      buildings.push({
        id: `b_${bIdx++}`,
        districtId,
        category,
        archetype,
        x,
        z,
        baseY,
        footprintW: w,
        footprintD: d,
        height: h,
        growthProgress,
        lifecycle,
        rotation: Math.floor(rng.next() * 4) * (Math.PI / 2),
      });
    };

    // 1. 星河湾：临海低密斜坡别墅 + 内侧高密豪宅塔楼
    for (let z = -11; z <= 7; z += 2.6) {
      // 靠海一线：海滨别墅
      addBuilding(
        'dist_bay',
        'residential',
        'villa_coast',
        -16.8 + rng.range(-0.6, 0.6),
        z + rng.range(-0.3, 0.3),
        1.5,
        1.2,
        rng.range(1.1, 1.5),
      );
      // 第二排：豪宅塔楼与精品商业
      if (Math.abs(z) < 8) {
        const isShop = rng.next() < 0.28;
        addBuilding(
          'dist_bay',
          isShop ? 'commercial' : 'residential',
          isShop ? 'street_shop' : 'luxury_tower',
          -12.2 + rng.range(-1.4, 1.4),
          z + rng.range(-0.3, 0.3),
          isShop ? 1.8 : 1.5,
          isShop ? 1.5 : 1.5,
          isShop ? rng.range(1.4, 2.0) : rng.range(4.2, 6.6),
        );
      }
    }

    // 2. 中央商办 TOD：高耸冷月白办公塔楼 + 宽厚暖杏商业裙楼
    for (let x = -3; x <= 7; x += 2.2) {
      for (let z = -8; z <= 4; z += 2.2) {
        // 避开中心大道
        if (Math.abs(x - 2) < 1.1 || Math.abs(z + 2) < 1.1) continue;
        const distCenter = Math.hypot(x - 2, z + 2);
        const isOffice = distCenter < 4.8 ? rng.next() < 0.68 : rng.next() < 0.4;
        const isMall = !isOffice && rng.next() < 0.65;
        const cat = isOffice ? 'office' : isMall ? 'commercial' : 'residential';
        const arch: BuildingArchetype = isOffice ? 'cbd_tower' : isMall ? 'mall' : 'mid_apt';
        const h = isOffice
          ? rng.range(5.8, 10.5) * Math.max(0.55, 1.15 - distCenter * 0.08)
          : isMall
            ? rng.range(2.2, 3.6)
            : rng.range(3.5, 5.4);
        const initialGrowth = x === 4 && z === -4 ? 0.15 : 1;
        addBuilding(
          'dist_cbd',
          cat,
          arch,
          x + rng.range(-0.2, 0.2),
          z + rng.range(-0.2, 0.2),
          isMall ? 1.85 : 1.45,
          isMall ? 1.7 : 1.45,
          h,
          0,
          initialGrowth,
          initialGrowth < 1 ? 'constructing' : 'active',
        );
      }
    }

    // 3. 松林坡大学城：山坡高程上的大学主楼 + 研发楼 + 山景别墅
    addBuilding('dist_pine', 'office', 'university', 11.5, -13.5, 3.6, 2.6, 3.2, 0.8);
    addBuilding('dist_pine', 'office', 'office_park', 15.2, -12.2, 2.2, 1.8, 2.6, 0.8);
    addBuilding('dist_pine', 'office', 'office_park', 8.5, -11.5, 2.0, 1.6, 2.4, 0.5);
    for (let i = 0; i < 14; i++) {
      const vx = rng.range(7.2, 18.2);
      const vz = rng.range(-19.2, -9.2);
      if (Math.hypot(vx - 11.5, vz + 13.5) < 3.4) continue;
      const hillY = vx > 12 && vz < -13 ? 1.4 : 0.7;
      addBuilding('dist_pine', 'residential', 'villa_hill', vx, vz, 1.35, 1.15, rng.range(1.0, 1.45), hillY);
    }

    // 4. 东郊里：高密紧密簇拥的城中村样本 + 规整保障公寓
    for (let x = 10.8; x <= 18.4; x += 1.35) {
      for (let z = -0.2; z <= 8.2; z += 1.35) {
        if (Math.abs(x - 14.5) < 0.9) continue;
        const isUrbanVillage = x > 14.8 && z > 2.5;
        addBuilding(
          'dist_east',
          rng.next() < 0.16 ? 'commercial' : 'residential',
          isUrbanVillage ? 'urban_village' : 'public_housing',
          x + rng.range(-0.18, 0.18),
          z + rng.range(-0.18, 0.18),
          isUrbanVillage ? rng.range(0.82, 1.05) : 1.05,
          isUrbanVillage ? rng.range(0.82, 1.05) : 1.05,
          isUrbanVillage ? rng.range(2.2, 3.6) : rng.range(3.2, 4.4),
        );
      }
    }

    // 5. 南港工业园：锯齿厂房 + 仓储储罐 + 1 栋空置转型示范楼
    for (let x = 2.5; x <= 17.5; x += 3.1) {
      for (let z = 11.2; z <= 18.8; z += 3.0) {
        if (Math.abs(x - 9.5) < 1.3) continue;
        const isHeavy = z > 15;
        const isVacant = x > 14 && z < 13;
        addBuilding(
          'dist_port',
          'industrial',
          isHeavy ? 'factory_heavy' : 'factory_light',
          x + rng.range(-0.3, 0.3),
          z + rng.range(-0.25, 0.25),
          rng.range(2.2, 2.7),
          rng.range(1.6, 2.1),
          rng.range(1.3, 2.1),
          0,
          1,
          isVacant ? 'vacant' : 'active',
        );
      }
    }

    // Harry Beck 0° / 45° / 90° 极简地铁折线（放于地下隧道层 y = -1.6）
    const transitLines: TransitLineRenderItem[] = [
      {
        id: 'metro_1',
        name: '地铁 1 号线（海湾线）',
        mode: 'metro',
        color: '#2E86AB',
        stations: [
          { id: 'st_bay', name: '星河湾站', x: -13, z: -2, isTransfer: false, load: 0.52 },
          { id: 'st_cbd', name: '中央广场枢纽', x: 2, z: -2, isTransfer: true, load: 0.82 },
          { id: 'st_pine', name: '松林大学城站', x: 11, z: -11, isTransfer: false, load: 0.64 },
        ],
        pathPoints: [
          [-13, -2],
          [2, -2],
          [11, -11],
        ],
        ridershipLoad: 0.74,
        trainCount: 3,
      },
      {
        id: 'metro_2',
        name: '地铁 2 号线（南港线）',
        mode: 'metro',
        color: '#E07A5F',
        stations: [
          { id: 'st_north', name: '北辰站', x: 2, z: -14, isTransfer: false, load: 0.44 },
          { id: 'st_cbd_2', name: '中央广场枢纽', x: 2, z: -2, isTransfer: true, load: 0.82 },
          { id: 'st_east', name: '东郊里站', x: 11, z: 7, isTransfer: false, load: 0.79 },
          { id: 'st_port', name: '南港枢纽站', x: 11, z: 15, isTransfer: false, load: 0.58 },
        ],
        pathPoints: [
          [2, -14],
          [2, -2],
          [11, 7],
          [11, 15],
        ],
        ridershipLoad: 0.68,
        trainCount: 3,
      },
    ];

    const initialEvent: SimulationEvent = {
      id: 'evt_0',
      tick: 0,
      monthLabel: '第 3 年 · 04 月',
      ...this.scriptedEvents[0],
    };

    return {
      schemaVersion: WORLD_SCHEMA_VERSION,
      tick: 0,
      simDateLabel: '第 3 年 · 04 月',
      mapSize: BALANCE.map.defaultSize,
      edgeBufferCells: BALANCE.map.edgeBufferCells,
      stats: {
        cityName: '星河市 · 样板沙盘',
        population: 34700,
        employed: 31800,
        jobs: 36750,
        avgPrice: 5.42,
        avgCommuteMin: 21.4,
        transitShare: 0.54,
        treasury: 1480,
        monthlyNet: 42,
      },
      districts,
      buildings,
      roads,
      transitLines,
      recentEvents: [initialEvent],
    };
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => this.step(), 900);
  }

  dispose(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  getSnapshot(): RenderSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: RenderSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      fn(this.snapshot);
    }
  }

  private step(): void {
    if (this.speed === 0) return;
    const prev = this.snapshot;
    const nextTick = prev.tick + Math.max(1, Math.round(this.speed));
    const phase = nextTick * 0.18;

    // 1. 平滑呼吸拥堵压力
    const roads = prev.roads.map((r) => {
      const wave = Math.sin(phase + r.id.length) * 0.14 + (r.id === 'road_east_ring' ? this.rushHourBoost : 0);
      const baseVc =
        r.id === 'road_east_ring' ? 0.88 : r.id === 'road_central_avenue' ? 0.74 : r.id === 'road_bay_bridge' ? 0.58 : 0.45;
      const vc = Math.max(0.18, Math.min(1.25, baseVc + wave));
      const delayFactor = 1 + 0.15 * Math.pow(vc, 4);
      return {
        ...r,
        vcRatio: Number(vc.toFixed(2)),
        delayFactor: Number(delayFactor.toFixed(2)),
        flowRate: Math.min(1, Math.max(0.2, vc * 0.92)),
      };
    });

    // 缓慢回落人工触发的高峰脉冲
    this.rushHourBoost *= 0.86;

    // 2. 平滑推进正在生长的建筑白模
    const buildings = prev.buildings.map((b) => {
      if (b.growthProgress < 1) {
        const nextGrowth = Math.min(1, b.growthProgress + 0.12 * this.speed);
        return {
          ...b,
          growthProgress: nextGrowth,
          lifecycle: nextGrowth >= 1 ? ('active' as const) : ('constructing' as const),
        };
      }
      return b;
    });

    // 3. 模拟日期与周期性新闻播报
    const totalMonths = 36 + Math.floor(nextTick / 6);
    const year = Math.floor(totalMonths / 12) + 1;
    const month = (totalMonths % 12) + 1;
    const simDateLabel = `第 ${year} 年 · ${String(month).padStart(2, '0')} 月`;

    let recentEvents = prev.recentEvents;
    if (nextTick > 0 && nextTick % 9 === 0) {
      this.eventCursor = (this.eventCursor + 1) % this.scriptedEvents.length;
      const tpl = this.scriptedEvents[this.eventCursor];
      const nextEvt: SimulationEvent = {
        id: `evt_${nextTick}`,
        tick: nextTick,
        monthLabel: simDateLabel,
        ...tpl,
      };
      recentEvents = [nextEvt, ...prev.recentEvents].slice(0, 12);
    }

    this.snapshot = {
      ...prev,
      tick: nextTick,
      simDateLabel,
      stats: {
        ...prev.stats,
        population: prev.stats.population + (nextTick % 3 === 0 ? 18 : 0),
        avgCommuteMin: Number((21.2 + Math.sin(phase) * 1.4).toFixed(1)),
      },
      roads,
      buildings,
      recentEvents,
    };

    this.emit();
  }

  dispatch(command: PlayerCommand): void {
    const prev = this.snapshot;
    switch (command.type) {
      case 'SET_SPEED':
        this.speed = command.speed;
        break;
      case 'UPDATE_DISTRICT': {
        const districts = prev.districts.map((d) =>
          d.id === command.districtId
            ? {
                ...d,
                targetRatios: { ...command.targetRatios },
                density: command.density,
                freedom: command.freedom,
                policies: [...command.policies],
              }
            : d,
        );
        const updated = districts.find((d) => d.id === command.districtId);
        const evt: SimulationEvent = {
          id: `evt_cmd_${Date.now()}`,
          tick: prev.tick,
          monthLabel: prev.simDateLabel,
          severity: 'info',
          tag: '规划更新',
          message: `已更新「${updated?.name ?? '片区'}」发展偏好与功能比例，建筑将随需求平滑演进`,
          focusTarget: updated ? { x: updated.center[0], z: updated.center[1] } : undefined,
        };
        this.snapshot = {
          ...prev,
          districts,
          recentEvents: [evt, ...prev.recentEvents].slice(0, 12),
        };
        this.emit();
        break;
      }
      case 'TRIGGER_MOCK_SCENARIO': {
        if (command.scenario === 'rush_hour') {
          this.rushHourBoost = 0.28;
          const evt: SimulationEvent = {
            id: `evt_rush_${Date.now()}`,
            tick: prev.tick,
            monthLabel: prev.simDateLabel,
            severity: 'alert',
            tag: '高峰脉冲',
            message: '东环主干道触发早高峰测试，容量压力飙升至 1.12，车流变缓',
            focusTarget: { x: 9.5, z: 5, overlay: 'traffic', inspectKind: 'road', inspectId: 'road_east_ring' },
          };
          this.snapshot = { ...prev, recentEvents: [evt, ...prev.recentEvents].slice(0, 12) };
          this.emit();
        } else if (command.scenario === 'grow_buildings') {
          const id = `b_grow_${Date.now()}`;
          const newB: BuildingRenderItem = {
            id,
            districtId: 'dist_cbd',
            category: 'office',
            archetype: 'cbd_tower',
            x: 4.5 + (prev.tick % 3) * 1.4,
            z: -5.5 + (prev.tick % 2) * 1.8,
            baseY: 0,
            footprintW: 1.5,
            footprintD: 1.5,
            height: 7.4 + (prev.tick % 3) * 1.1,
            growthProgress: 0.08,
            lifecycle: 'constructing',
            rotation: 0,
          };
          const evt: SimulationEvent = {
            id: `evt_grow_${Date.now()}`,
            tick: prev.tick,
            monthLabel: prev.simDateLabel,
            severity: 'positive',
            tag: '自然生长',
            message: '中央商办 TOD 地铁站旁有新写字楼白模正在平滑拔地而起',
            focusTarget: { x: newB.x, z: newB.z, overlay: 'none', inspectKind: 'district', inspectId: 'dist_cbd' },
          };
          this.snapshot = {
            ...prev,
            buildings: [...prev.buildings, newB],
            recentEvents: [evt, ...prev.recentEvents].slice(0, 12),
          };
          this.emit();
        }
        break;
      }
      default:
        break;
    }
  }

  getInspectorData(kind: InspectorData['kind'], id: string): InspectorData | null {
    const snap = this.snapshot;
    if (kind === 'district') {
      const d = snap.districts.find((item) => item.id === id);
      if (!d) return null;
      return {
        kind: 'district',
        id: d.id,
        title: d.name,
        subtitle: `${d.density === 'high' ? '高密度' : '低密度'}弹性片区 · ${
          d.freedom === 'free' ? '自由生长' : d.freedom === 'bounded' ? '小幅微调 ±20%' : '严格锁定'
        }`,
        metrics: [
          { label: '市场均价', value: `¥${d.avgPrice.toFixed(1)}万/㎡`, trend: d.avgPrice > 6 ? 'up' : 'flat' },
          { label: '常住人口', value: `${d.population.toLocaleString()}` },
          { label: '提供岗位', value: `${d.jobs.toLocaleString()}` },
        ],
        factors:
          d.id === 'dist_bay'
            ? [
                { label: '一线海湾景观与静谧环境', impact: 'positive', strength: '强正向拉动' },
                { label: '地铁 1 号线直达中央 TOD 高薪岗位', impact: 'positive', strength: '强正向拉动' },
                { label: '风貌限高保护维持低密稀缺性', impact: 'positive', strength: '中度溢价' },
              ]
            : d.id === 'dist_east'
              ? [
                  { label: '紧邻南港工业园，租住需求旺盛', impact: 'positive', strength: '高出租率' },
                  { label: '东环主干道高峰噪音与容量压力', impact: 'negative', strength: '中度压制' },
                  { label: '大型公园与名校辐射偏弱', impact: 'negative', strength: '限制房价上限' },
                ]
              : [
                  { label: '双线地铁换乘枢纽覆盖', impact: 'positive', strength: '极强可达性' },
                  { label: '高薪商办/科研岗位集聚', impact: 'positive', strength: '强正向拉动' },
                  { label: '周边主干道早晚高峰压力', impact: 'negative', strength: '轻度影响' },
                ],
        districtDetails: d,
      };
    }

    if (kind === 'road') {
      const r = snap.roads.find((item) => item.id === id);
      if (!r) return null;
      return {
        kind: 'road',
        id: r.id,
        title: r.name,
        subtitle: `${r.tier === 'expressway' ? '快速高架路' : r.tier === 'arterial' ? '城市主干道' : '社区支路'}${
          r.isBridge ? ' · 跨河桥段' : ''
        }`,
        metrics: [
          {
            label: '容量压力 (V/C)',
            value: r.vcRatio.toFixed(2),
            trend: r.vcRatio >= 0.85 ? 'up' : 'flat',
          },
          { label: '通行延误', value: `${r.delayFactor.toFixed(2)}x` },
          { label: '公交专用道', value: r.hasBusLane ? '已启用' : '未启用' },
        ],
        factors: [
          {
            label: r.vcRatio >= 0.85 ? '接近或超过道路设计通行上限' : '道路通行能力充裕',
            impact: r.vcRatio >= 0.85 ? 'negative' : 'positive',
            strength: r.vcRatio >= 0.85 ? '建议轨交分流' : '运行平稳',
          },
          {
            label: '东郊与南港间通勤/货运交织流',
            impact: 'neutral',
            strength: '主要流量来源',
          },
        ],
      };
    }

    if (kind === 'station') {
      for (const line of snap.transitLines) {
        const st = line.stations.find((s) => s.id === id);
        if (st) {
          return {
            kind: 'station',
            id: st.id,
            title: st.name,
            subtitle: `${line.name}${st.isTransfer ? ' · 双线换乘枢纽' : ''}`,
            metrics: [
              { label: '站点负荷', value: `${Math.round(st.load * 100)}%` },
              { label: '自动配车', value: `${line.trainCount} 组列车` },
              { label: '步行覆盖圈', value: '8 分钟等时圈' },
            ],
            factors: [
              { label: '系统已根据实时客流自动调整发车频次', impact: 'positive', strength: '自动运营中' },
              { label: '显著分流周边主干道跨河私家车', impact: 'positive', strength: '强减堵效应' },
            ],
          };
        }
      }
    }

    if (kind === 'building') {
      const b = snap.buildings.find((item) => item.id === id);
      if (!b) return null;
      return this.getInspectorData('district', b.districtId);
    }

    return null;
  }
}
