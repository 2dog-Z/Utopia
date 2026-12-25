# Utopia — 工程架构与数据契约设计（ARCHITECTURE.md）

> 本文档对应 [GAME_DESIGN.md](file:///Users/chambersz/Documents/Utopia/Docs/GAME_DESIGN.md)（v2.5 共识演进稿），明确项目技术栈、版本隔离目录结构、三层空间坐标约定、可扩展核心数据契约及渲染/仿真解耦边界，直接指导 `v0.1 ~ v1.0` 增量演进。

---

## 1. 技术栈总览

| 层级 | 技术选型 | 职责与定位 |
| :--- | :--- | :--- |
| **构建与语言** | `Vite 6` + `TypeScript 5 (strict)` | 极速开发构建，原生支持 ES Module `Web Worker` |
| **包管理器** | `bun`（兼容标准 `npm`） | 极速装包与脚本运行 |
| **2D/2.5D 渲染层** | 原生 `Three.js`（独立引擎模块） | 单一小 FOV 移轴相机、`InstancedMesh` 白模批处理、矢量道路/轨交/车流粒子、2 档画质 |
| **UI 浮层** | `React 19` + `Tailwind CSS v4` + `lucide-react` | 纯 HUD 悬浮界面（毛玻璃胶囊、非阻塞浮窗、诊断卡、图例），不直接操作 3D 场景 |
| **主线程状态桥接** | `Zustand` | 承接只读 `RenderSnapshot`、UI 交互态（当前工具、选中对象、热力图、光照）与 `PlayerCommand` 派发 |
| **确定性随机与噪声** | 自研 `sfc32` PRNG + `simplex-noise` | 可序列化随机状态（支持同版本确定性复现与 JSON 存档） |
| **测试框架** | `Vitest` | 承接 `v0.2+` 极端仿真回归测试与数据契约单测 |

---

## 2. 目录结构规范

项目根目录采用**版本物理隔离 + 继承式更新日志**组织方式：
- `README.md`：项目总览、独立端口表（`v0.1: 5171`、`v0.2: 5172`、`v0.3: 5173`、`v0.4: 5174`）与启动指南；
- `Docs/`：集中存放全部设计方案与版本规格书（`GAME_DESIGN.md`、`ARCHITECTURE.md`、`V0_1_SPEC.md`、`V0_2_SPEC.md`、`V0_3_SPEC.md`、`V0_4_SPEC.md`）；
- `v0.x/`：每个大版本为完全独立的前端工程，内部均维护 `CHANGELOG.md`（`v0.x+1/CHANGELOG.md` 继承 `v0.x/CHANGELOG.md` 并增量追加）。

各版本内部采用**严格单向依赖**的分层目录结构，确保 `src/sim/` 与 `src/types/` 零 DOM / 零 Three.js / 零 React 依赖，可无缝运行于 `Web Worker` 与 `Vitest`：

```text
/Users/chambersz/Documents/Utopia/
├── README.md
├── Docs/
│   ├── GAME_DESIGN.md          # 产品与玩法设计终稿（v2.5）
│   ├── ARCHITECTURE.md         # 本文档：工程架构与数据契约
│   ├── V0_1_SPEC.md            # v0.1 视觉美学、动态 Mock 与 UI 详细规格
│   ├── V0_2_SPEC.md            # v0.2 最小可玩闭环规格书
│   ├── V0_3_SPEC.md            # v0.3 轨交与多模态客流版规格书
│   └── V0_4_SPEC.md            # v0.4 有机城市社会与产学研版规格书
├── v0.1/                       # [已冻结] 端口 5171，含 CHANGELOG.md
├── v0.2/                       # [已冻结] 端口 5172，含继承式 CHANGELOG.md
├── v0.3/                       # [已冻结] 端口 5173，含继承式 CHANGELOG.md
└── v0.4/                       # [开发中] 端口 5174，含继承式 CHANGELOG.md
    ├── index.html
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    └── src/
    ├── main.tsx                # 应用入口
    ├── App.tsx                 # 画布容器 + HUD 浮层装配
    ├── types/
    │   └── world.ts            # 可扩展核心数据契约（WorldState / RenderSnapshot / PlayerCommand / SimulationEvent）
    ├── config/
    │   └── balance.ts          # 单一数值配置源（视觉参数、默认缓冲带、演化/交通平衡常量）
    ├── engine/                 # 纯原生 Three.js 渲染引擎层（无 React 依赖）
    │   ├── SceneRenderer.ts    # 主渲染器、主循环、Resize、2 档画质与 4 套氛围光
    │   ├── CameraRig.ts        # 单一小 FOV 长焦相机（2D↔2.5D 丝滑 pitch 过渡、触控板/键鼠手势、飞行定位）
    │   ├── TerrainLayer.ts     # 纸感地形底图、水域微光、山丘等高线与边缘渐隐雾
    │   ├── RoadTransitLayer.ts # 3 级矢量道路、跨河桥、拥堵色带、地铁 Harry Beck 折线与微光车流粒子
    │   ├── BuildingLayer.ts    # InstancedMesh 微色白模（4 大类屋顶剪影、拔地而起高度插值）
    │   └── OverlayLayer.ts     # 热力图着色叠加与选中高亮框
    ├── driver/                 # 统一仿真驱动抽象层（v0.1 Mock ↔ v0.2 Worker 无缝切换）
    │   ├── SimulationDriver.ts # 驱动接口定义（subscribe / dispatch / setSpeed / save / load / dispose）
    │   ├── MockDriver.ts       # v0.1 动态脚本 Mock 驱动（保留作样板参考）
    │   ├── WorkerDriver.ts     # v0.2 原生 Web Worker 驱动（强类型消息协议）
    │   └── sim.worker.ts       # Web Worker 入口，托管纯同步 SimulationEngine
    ├── sim/                    # v0.2+ 纯 TypeScript 后台仿真核心（零 DOM，可直接跑进 Vitest）
    │   ├── prng.ts             # 可序列化 sfc32 确定性伪随机数生成器
    │   ├── TerrainGenerator.ts # 河口/半岛确定性 TypedArray 地形与优雅中文地名生成
    │   ├── TrafficRouter.ts    # 自研单源 Dijkstra + 差异路径惩罚 (K=2) + Logit/BPR 分流
    │   ├── SimulationEngine.ts # 3 档多频率时钟、TAZ 家庭群组、两场价格、片区与建筑演化核心
    │   └── storage.ts          # 轻量原生 IndexedDB 静默存档 + JSON 导入导出封装
    ├── store/
    │   └── useGameStore.ts     # Zustand 状态库（只读 RenderSnapshot + UI 交互态 + 命令派发）
    └── ui/                     # 纯 React + Tailwind 极简悬浮 HUD
        ├── NewsTicker.tsx      # 顶部《瘟疫公司》式胶囊新闻条 + 《城市日报》展开
        ├── BottomToolbar.tsx   # 底部极简胶囊工具栏（修路 / 划片区 / 轨交 / 拆改 / 流速）
        ├── DistrictPopover.tsx # 非阻塞式片区即划即配浮窗（4 预设 + 多选滑块 + 重合询问 + 更多调控 ▾）
        ├── InspectorCard.tsx   # 右下角透明因果诊断卡（建筑 / 片区 / 路段 / 学校）
        ├── ViewportControls.tsx# 右下角 2D/3D 切换、晨午暮夜氛围光、热力图切换与图例、画质/纯欣赏模式
        └── MockDemoBar.tsx     # v0.1 专属轻量演示触发条（一键演示重合询问、建筑生长、拥堵变化）
```

---

## 3. 三层混合空间坐标系约定

为保证 2D 俯视精准、2.5D 白模规整且后台仿真轻量化，统一空间坐标系如下：

1. **世界坐标（World Space，Three.js 渲染用）**：
   - `X-Z` 为水平地面，`Y` 为竖直高度（向上为正）；
   - 地图中心位于 `(0, 0, 0)`，单个细网格边长 `CELL_SIZE = 1.0`（世界单位）。
2. **细网格坐标（Grid Space，默认 `128 × 128`，可配置）**：
   - 整数坐标 `(gx, gz) ∈ [0, mapSize - 1]`，通过 `worldX = gx - mapSize / 2 + 0.5` 双向映射；
   - **可配置边缘缓冲带**：`edgeBufferCells`（默认暂定 `4`，定义于 `balance.ts`），外圈缓冲带仅允许外部通道接入与自然地形存在，禁止经营性划区。
   - 承载：地形高度/水体/资源、片区归属、自动支路、微落位建筑锚点与热力图采样。
3. **交通聚合层（TAZ Space，设计目标 `40~150` 个节点）**：
   - 由片区与主要交通枢纽自动聚类而成；
   - 承载：聚合家庭群组（Household Cohort）、多模态 OD 寻路、Logit+BPR 分配与 `JobPower` 计算，算完后平滑插值回细网格。

---

## 4. 核心可扩展数据契约（`src/types/world.ts`）

严格遵循**“后台权威状态与前台只读渲染快照分离”**原则，所有核心结构均带 `schemaVersion` 以便跨版本渐进扩展：

```ts
export const WORLD_SCHEMA_VERSION = 1;

export type ZoneCategory = 'residential' | 'commercial' | 'office' | 'industrial' | 'greenery';
export type DensityLevel = 'low' | 'high';
export type EvolutionFreedom = 'free' | 'bounded' | 'locked';
export type BuildingLifecycle = 'constructing' | 'active' | 'vacant' | 'upgrading';
export type RoadTier = 'local' | 'arterial' | 'expressway';
export type OverlayMode = 'none' | 'traffic' | 'price' | 'industry' | 'education' | 'noise';
export type AtmospherePreset = 'morning' | 'noon' | 'dusk' | 'night';
export type QualityPreset = 'high' | 'eco';

export interface ZoneRatioMap {
  residential: number; // 0~1，总和归一化为 1
  commercial: number;
  office: number;
  industrial: number;
  greenery: number;
}

export interface DistrictSnapshot {
  id: string;
  name: string;
  targetRatios: ZoneRatioMap;   // 玩家设定的规划目标比例
  actualRatios: ZoneRatioMap;   // 当前实际建成的比例
  density: DensityLevel;
  freedom: EvolutionFreedom;
  policies: string[];           // 启用的片区定向政策 ID
  avgPrice: number;             // 住宅市场均价（万元/㎡ 展示值）
  population: number;
  jobs: number;
  dominantIndustries: Array<{ label: string; share: number }>;
  center: [number, number];     // [worldX, worldZ]
  bounds: [number, number, number, number]; // [minX, minZ, maxX, maxZ]
}

export interface BuildingRenderItem {
  id: string;
  districtId: string;
  category: Exclude<ZoneCategory, 'greenery'>;
  archetype:
    | 'villa_coast' | 'villa_hill' | 'suburb_house' | 'village'
    | 'luxury_tower' | 'mid_apt' | 'public_housing' | 'urban_village'
    | 'street_shop' | 'mall' | 'office_park' | 'cbd_tower' | 'factory_light' | 'factory_heavy';
  x: number;
  z: number;
  footprintW: number;
  footprintD: number;
  height: number;               // 2.5D 目标高度
  growthProgress: number;       // 0~1，用于新建筑拔地而起动画
  lifecycle: BuildingLifecycle;
  rotation: number;
}

export interface RoadSegmentRenderItem {
  id: string;
  name: string;
  tier: RoadTier;
  points: Array<[number, number, number]>; // [x, y, z]，y>0 表示跨河桥或高架
  isBridge: boolean;
  isTunnel: boolean;
  hasBusLane: boolean;
  vcRatio: number;              // 道路容量压力 V/C（0~1.5+）
  delayFactor: number;          // BPR 实际通行延误倍数（>=1.0）
  flowRate: number;             // 用于驱动视觉微光车流粒子密度
}

export interface TransitLineRenderItem {
  id: string;
  name: string;
  mode: 'metro' | 'bus' | 'rail' | 'ferry';
  color: string;
  stations: Array<{ id: string; name: string; x: number; z: number; isTransfer: boolean; load: number }>;
  pathPoints: Array<[number, number]>; // Harry Beck 视觉折线点
  ridershipLoad: number;        // 0~1
}

export interface SimulationEvent {
  id: string;
  tick: number;
  monthLabel: string;
  severity: 'positive' | 'info' | 'warning' | 'alert';
  tag: string;                  // 如「拥堵预警」「轨交红利」「自然升密」
  message: string;
  focusTarget?: { x: number; z: number; overlay?: OverlayMode };
}

export interface InspectorData {
  kind: 'district' | 'building' | 'road' | 'station';
  id: string;
  title: string;
  subtitle: string;
  metrics: Array<{ label: string; value: string; trend?: 'up' | 'down' | 'flat' }>;
  /** 严禁伪造精确百分比：支持可分解贡献值，或定性方向+强弱 */
  factors: Array<{ label: string; impact: 'positive' | 'negative' | 'neutral'; strength: string }>;
  districtDetails?: DistrictSnapshot;
}

/** 主线程只读渲染快照（v0.1 Mock 与 v0.2 Worker 共用同一消费接口） */
export interface RenderSnapshot {
  schemaVersion: number;
  tick: number;
  simDateLabel: string;         // 如「第 3 年 · 06 月」
  stats: {
    population: number;
    employed: number;
    jobs: number;
    avgPrice: number;           // 万元/㎡
    avgCommuteMin: number;
    transitShare: number;       // 0~1
    treasury: number;
    monthlyNet: number;
  };
  districts: DistrictSnapshot[];
  buildings: BuildingRenderItem[];
  roads: RoadSegmentRenderItem[];
  transitLines: TransitLineRenderItem[];
  heatmapGrid?: Float32Array;   // 按当前 OverlayMode 提供的细网格热力值 [0,1]
  recentEvents: SimulationEvent[];
}

/** 玩家提交给驱动层的规划指令 */
export type PlayerCommand =
  | { type: 'UPDATE_DISTRICT'; districtId: string; targetRatios: ZoneRatioMap; density: DensityLevel; freedom: EvolutionFreedom; policies: string[] }
  | { type: 'CREATE_DISTRICT'; name: string; cells: Array<[number, number]>; targetRatios: ZoneRatioMap; density: DensityLevel }
  | { type: 'MERGE_DISTRICT'; targetDistrictId: string; cells: Array<[number, number]> }
  | { type: 'SET_SPEED'; speed: 0 | 0.5 | 1 | 2 | 4 }
  | { type: 'TRIGGER_MOCK_SCENARIO'; scenario: 'rush_hour' | 'metro_boost' | 'grow_buildings' };
```

---

## 5. 渲染与仿真解耦数据流

```mermaid
flowchart LR
    UI[React HUD 浮层<br/>只读消费 Zustand] -->|dispatch PlayerCommand| STORE[Zustand Store]
    STORE -->|sendCommand| DRIVER[SimulationDriver 接口<br/>v0.1: MockDriver<br/>v0.2: WorkerDriver]
    DRIVER -->|onSnapshot RenderSnapshot| STORE
    DRIVER -->|onSnapshot RenderSnapshot| RENDERER[Three.js SceneRenderer<br/>独立 rAF 主循环]
    RENDERER -->|raycast Pick / Hover| STORE
```

- **零 React 帧循环开销**：`SceneRenderer` 拥有独立的 `requestAnimationFrame` 循环，直接读取最新的 `RenderSnapshot` 引用更新 `InstancedMesh` 矩阵与车流粒子位置，**绝不每帧触发 React 重渲染**。
- **Zustand 节流更新**：UI 统计数字与新闻条仅在 `RenderSnapshot` 产生离散变化（如每秒 1~2 次）时更新。
- **`v0.1 → v0.2` 平滑演进**：`v0.1` 挂载 `MockDriver`，`v0.2` 只需新增 `WorkerDriver` 实现同一个 `SimulationDriver` 接口，前端渲染器与 HUD 组件无需重写即可直接驱动真实仿真。

---

## 6. 性能设计目标与可靠性约定

- **性能设计目标（Performance Budget，待原型实测验证）**：
  - 建筑白模全部按 4~6 种几何原型分批进入 `InstancedMesh`，目标总 Draw Call 控制在 `30` 以内；
  - 桌面主流浏览器与现代平板目标维持流畅 `60fps`；`节能流畅` 档位关闭实时 `ShadowMap` 改为轻量接触阴影并将车流粒子减半。
- **确定性与完整存档约定（`v0.2` 落地）**：
  - 所有随机逻辑禁止调用 `Math.random()`，统一走 `src/sim/prng.ts` 的 `sfc32` 实例；
  - 存档文件完整序列化 `schemaVersion`、地图路网、片区、建筑生命周期、TAZ 家庭群组与产业聚合、财政、仿真时间、PRNG 内部状态及演化冷却计时器。
