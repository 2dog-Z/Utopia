# Utopia — v0.2 最小可玩闭环规格书（V0_2_SPEC.md）

> 本文档对应 [GAME_DESIGN.md](file:///Users/chambersz/Documents/Utopia/GAME_DESIGN.md)（v2.4）与 [ARCHITECTURE.md](file:///Users/chambersz/Documents/Utopia/ARCHITECTURE.md)，定义 `v0.2`（最小可玩闭环版 / Core Playable MVP）的地形生成、一笔修路、弹性片区交互、后台 `SimulationEngine`（Web Worker）、完整 JSON/IndexedDB 存档及 8 项极端回归测试规格。

---

## 1. v0.2 核心目标与范围边界

### 本版必须完成
1. **随机自然地形生成器（河口/半岛）+ 自动优雅地名 + 可配置边缘缓冲带（默认 4 格）+ 开局初始主干道与微型聚落**（零冷启动迷茫）；
2. **极简一笔修路工具**：鼠标/触控拖拽拉路，自动磁吸已有路口与 `0°/45°/90°` 角度，跨水自动生成跨河桥、穿山自动生成隧道洞口、交叉自动生成规范路口，支持暂停态 `Ctrl+Z` 完整撤销与柔性拆除；
3. **单一「划定片区」画笔**：在地面拖拽框选/涂抹细网格，实时检测与已有片区重合并弹出**「合并扩张 / 贴边裁切新建」**询问；非阻塞配置浮窗记忆上次预设；片区内自动生成社区支路、按**智能微落位**生长 2.5D 白模建筑，并随人口自动配置基础社区小学与口袋绿地；
4. **真实 Web Worker 后台仿真引擎（`SimulationEngine` + `WorkerDriver`）**：
   - TAZ 聚合家庭群组（Household Cohort）作为唯一人口/需求权威数据源；
   - 快 / 中 / 慢 3 档多频率仿真时钟；
   - 自研单源 Dijkstra + 差异路径惩罚（`K = 2`）+ Logit 概率分流 + EMA 流量平滑 + BPR 延误（与 $V/C$ 容量压力解耦）；
   - 修正版两场价格模型（`LandValue ∈ [0,1]` + `HousingPrice` 含住房供需约束）与 `JobPower ∈ [0,1]`（含 `实际在岗 + 0.5 × 真实招聘空缺` + 对数饱和）；
   - 真实仿真驱动的**透明因果诊断卡**（无虚假精确百分比）与**顶部实时新闻条**（点击飞往现场）；
5. **确定性随机种子 + 完整演化状态存档（`IndexedDB` 静默存档 + `.json` 一键导出/导入）**；
6. **Vitest 8 项极端仿真回归测试全部通过**。

### 本版明确不做（留待 `v0.3+`）
- 不做可编辑地铁/公交线路与步行等时圈（留待 `v0.3`）；
- 不做 18 类完整行业细化与 8 类全套社区分化（`v0.2` 跑通 4 大基础功能 + 低/高密演化 + 基础社区/商业/办公/工业，完整 18 行业与动态名校留待 `v0.4`）；
- 不做铁路/海运/航空与外部城市贸易列表（留待 `v0.5`）。

---

## 2. 随机自然地形、缓冲带与初始聚落

- **细网格规格**：默认 `64 × 64`（`TypedArray` 存储，代码完全参数化支持无缝切至 `128 × 128`），四周可配置 `edgeBufferCells = 4` 自然缓冲带（仅允许外部主干道穿过，禁止经营性划区）。
- **河口/半岛地形生成（确定性 `sfc32` + `simplex-noise`）**：
  - `elevationGrid (Float32Array)`：陆地平缓起伏 + 东北角 3 阶等高线山丘；
  - `waterGrid (Uint8Array)`：西侧海湾 + 穿城蜿蜒河道（`1 = 河道`, `2 = 海湾`）；
  - `districtGrid (Int16Array)`：记录每格所属片区数值 ID（`0 = 未划区`）；
  - `landValueGrid / priceGrid / noiseGrid (Float32Array)`：实时热力与微落位评分场。
- **开局零冷启动**：
  - 自动生成 1 条连通地图东/西边界的**初始外部主干道**（跨河段自动架桥）；
  - 在河畔主干道旁自动生成 1 个微型初始聚落（如「星河渡口」，约 `400` 居民 + 少量村落住宅与街角小商铺），一进游戏即可看到真实流动车流与首条欢迎新闻。

---

## 3. 极简一笔修路与弹性片区交互算法

### 3.1 一笔修路（`RoadTool`）
1. 地面 `Y = 0` 射线求交获取起点 `A` 与当前光标 `B`；
2. **智能磁吸**：
   - 若 `A` 或 `B` 距离已有道路节点 `< 1.8` 格，自动吸附到该节点；
   - 否则按向量角度自动吸附至最近的 `0° / 45° / 90°` 规整方向；
3. **自动桥隧判定**：沿线段均匀采样 `waterGrid` 与 `elevationGrid`——
   - 经过水域段自动抬升为 `isBridge = true` 跨河拱桥；
   - 经过高程 `> 0.75` 山丘段自动标记 `isTunnel = true` 并在山体边界生成隧道洞门；
4. **自动打断交点**：新路与已有道路在平面相交时，自动在交点处分裂旧边并插入共享路口节点，保证路网拓扑 100% 连通。

### 3.2 单一「划定片区」与网格集合贴边裁切（`DistrictTool`）
1. 鼠标在地面拖拽拉出矩形区域，收集区域内所有**非水体、非边缘缓冲带**的细网格集合 `S`；
2. **重合检测**：检查 `S` 中是否存在 `districtGrid[idx] > 0` 的格子：
   - **无重合**：直接用上次记忆的预设创建新片区，并弹出**非阻塞式紧凑配置浮窗**；
   - **存在重合**：找出重合格子最多的已有片区 `D`，弹出轻量询问「与「`D.name`」存在重合，是否合并？」：
     - **合并**：将 `S \ D.cells` 并入 `D`，保留 `D` 全部已有道路与建筑；
     - **不合并（贴边新建）**：执行 `newCells = S.filter(c => districtGrid[c] === 0)`，严丝合缝贴着旧片区边界生成全新独立片区并弹出非阻塞配置浮窗。
3. **智能微落位（Micro-Placement）**：
   - 片区内部每隔 `3~4` 格自动生成规整的社区支路骨架；
   - 剩余可建格按目标功能比例与局部亲和度打分落位建筑（临水/低噪/高绿地 → 住宅，临主干道 → 商业/办公，外围边缘 → 工业），并严格通过 `isClearOfRoadsAndWater` 校验确保零压路；
   - 当片区住宅人口达到阈值时，后台自动在片区内生成基础社区小学与街区口袋绿地覆盖（无需玩家手动逐个摆放）。

### 3.3 严格撤销边界（`Ctrl+Z`）
- 维护轻量编辑事务栈 `undoStack`（仅保存暂停态下未提交给持续仿真的编辑前快照）；
- 玩家在**暂停态**修路、划片区或拆改时，按 `Ctrl+Z` 完整还原路网拓扑、片区网格与建筑；
- **一旦玩家恢复仿真运行（`speed > 0`）并推进了仿真 Tick，立即清空 `undoStack`**，杜绝时间悖论与套利。

---

## 4. 后台 `SimulationEngine`（3 档时钟 + 核心算法）

### 4.1 唯一权威数据边界
- `cohorts`（按片区/TAZ 聚合的家庭群组）：权威维护 `population`、`incomeTier`、`educationLevel`、`employed`、`housingDemand`；
- `buildings`：权威维护 `capacity`（住房或岗位容量）、`occupied`、`lifecycle`（`constructing / active / vacant / upgrading`）；
- `roads / roadGraph`：权威维护路网拓扑、`vcRatio`、`delayFactor`、`flowRate`。

### 4.2 三档多频率时钟
| 时钟层级 | 触发周期 | 核心计算任务 |
| :--- | :--- | :--- |
| **快频（Fast）** | 每 `1` Tick（1x 下 ~1s） | TAZ 单源 Dijkstra + 差异路径惩罚（第 1 条路径边权 `×1.35` 求第 2 条备选路）+ Logit 概率分流 + EMA 流量平滑（$\alpha=0.3$）+ 计算 $V/C$ 容量压力与 BPR 延误；更新在建建筑 `growthProgress` |
| **中频（Medium）** | 每 `6` Tick（1 模拟月） | 更新 `JobPower ∈ [0,1]`（含 `在岗 + 0.5 × 真实招聘空缺` 与对数饱和）、刷新两场价格（`LandValue` 与 `HousingPrice` × 住房供需约束）、家庭群组迁入/迁出与就业匹配、自动财政结算、生成真实仿真事件写入新闻条 |
| **慢频（Slow）** | 每 `18` Tick（3 模拟月） | 带宽滞回缓冲的建筑生长、企业衰退转空置（`vacant`）或重新入驻、片区功能占比在自由度约束内缓慢漂移、低密向高密自然升密 |

---

## 5. 完整演化存档结构（`SaveFileV1`）

`IndexedDB` 静默存档（每 1 模拟月自动保存）与一键 `.json` 导出共用同一结构：
```ts
export interface SaveFileV1 {
  schemaVersion: number;
  savedAt: string;
  seed: number;
  prngState: [number, number, number, number];
  mapSize: number;
  edgeBufferCells: number;
  tick: number;
  treasury: number;
  roadNodes: Array<{ id: string; x: number; z: number; isExternal?: boolean }>;
  roadEdges: Array<{ id: string; name: string; from: string; to: string; tier: RoadTier; isBridge: boolean; isTunnel: boolean; hasBusLane: boolean; flow: number }>;
  districts: DistrictSaveData[];
  buildings: BuildingSaveData[];
  cohorts: CohortSaveData[];
  recentEvents: SimulationEvent[];
  eventCooldowns: Record<string, number>;
}
```

---

## 6. Vitest 8 项极端仿真回归测试（`src/sim/SimulationEngine.test.ts`）

`v0.2` 构建验收必须全部通过以下 8 项自动化测试：
1. **全住宅城**：无岗位时人口迁入受就业约束平稳封顶，不出现人口凭空无限增长或 NaN；
2. **全工业城**：无住宅时岗位保持有效招聘空缺，不凭空产出居民或异常税收；
3. **新产业冷启动（招聘空缺验证）**：新建工业/办公片区尚未招到人时，折减后的真实招聘空缺能拉升周边 `JobPower`，成功打破冷启动死锁吸引人口迁入；
4. **道路拆除与交通重分配**：拆除主干道后，路网拓扑与流量平滑重分配，无崩溃、无负流量；
5. **片区重合合并与贴边裁切**：验证合并扩张不丢旧建筑、贴边新建与旧片区零重叠格子；
6. **撤销与仿真推进边界**：验证暂停态 `Ctrl+Z` 完整还原状态，恢复运行推进 Tick 后无法再回滚历史；
7. **长时间静置稳态（200 Tick）**：无操作长跑 200 Tick，人口、房价、财政、$V/C$ 全部保持在有限合理区间，无数值爆炸或死亡螺旋；
8. **同版本确定性与完整 JSON 存档还原**：相同种子与指令序列产出完全一致结果；序列化为 `SaveFileV1` 重载后再跑 30 Tick，与未中断连续运行的结果完全一致。
