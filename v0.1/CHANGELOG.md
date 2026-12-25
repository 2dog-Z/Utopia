# Utopia 版本更新日志（v0.1）

> 本文件记录 `v0.1`（视觉风格、UI 与动态样板版）的完整构建与历次视觉/交互迭代修改。后续 `v0.x+1` 版本将继承本日志并增量追加。

---

## [v0.1.4] - 2026-12-24（独立预览端口配置）
### 优化
- **独立开发端口（`vite.config.ts`）**：将 `v0.1` 固定至端口 `5171`（`strictPort: true`），支持与 `v0.2`（端口 `5172`）同时运行并排对照预览。

---

## [v0.1.3] - 2026-12-24（质感与几何细节打磨）
### 优化与修复
- **差异化 4 类极简建筑立面（`src/engine/BuildingLayer.ts`）**：改为 6 面材质分离，所有屋顶/斜坡顶/锯齿顶保持纯素净无贴图白模；住宅、商业、办公、工业四类建筑侧面分别采用暖白水平宽窗、底层通透暖金橱窗、冷银玻璃幕墙细纹与克制高窗带，消除屋顶噪点。
- **底部工具栏单行化与轻提示（`src/ui/BottomToolbar.tsx`）**：全部按钮增加 `whitespace-nowrap shrink-0` 防止文字竖排折行；为 `v0.2` 待接入的修路/拆改占位按钮添加 1 行模式轻提示。
- **城市公园纠偏与极简树冠（`src/engine/TerrainLayer.ts`）**：收紧星河滨水公园与南湾生态公园边界，杜绝伸入河道或西海湾；点缀极简低多边形几何小树冠（同步适配地下半透明与夜景暗松绿）。
- **桥墩与断头路修复（`src/engine/RoadTransitLayer.ts`, `src/driver/MockDriver.ts`）**：桥墩高度严格低于桥面 `0.08` 避免穿出路面；连通南港货运大道与滨海漫步路消灭断头路；加大建筑与道路安全避让边距。

---

## [v0.1.2] - 2026-12-24（河道、暂停、穿山隧道与夜景灯光修复）
### 修复
- **修复跨河桥下河道与海湾不可见（`src/engine/TerrainLayer.ts`）**：为 `ShapeGeometry` 水体材质启用 `THREE.DoubleSide` 解决旋转后背面剔除问题，西侧海湾与穿城河道清晰呈现。
- **修复暂停时车流仍缓慢移动（`src/engine/RoadTransitLayer.ts`）**：严格落实 `simSpeed === 0` 时地面车流粒子与地下地铁列车完全静止。
- **新增穿山隧道洞口与隐藏车流（`src/engine/RoadTransitLayer.ts`, `src/driver/MockDriver.ts`）**：为松林快速通道穿山段两端新增混凝土拱形隧道洞门与深色洞腔，车辆进入山体隧道自动隐藏、出洞再现。
- **升级静谧夜景氛围灯光（`src/engine/SceneRenderer.ts`, `src/engine/BuildingLayer.ts`）**：新增 4 盏城市局部暖光/科研蓝 `PointLight`（仅黄昏/夜景柔和点亮）与程序化建筑立面微光贴图。
- **修复左上角城市胶囊换行（`src/ui/NewsTicker.tsx`）**：增加 `whitespace-nowrap shrink-0`。

---

## [v0.1.1] - 2026-12-24（UI 布局重构、防建筑压路与独立地下地铁视图）
### 新增与重构
- **独立「地下地铁透视视图」（`src/engine/RoadTransitLayer.ts`, `TerrainLayer.ts`, `BuildingLayer.ts`, `useGameStore.ts`）**：
  - 将地铁隧道管线、地下站厅、垂直换乘竖井与发光列车移至地下层（`y = -1.6`），地表仅保留极简地铁出入口小圆标；
  - 点击右侧地铁图标或底部「地铁」工具切入地下视图时，地表底图、道路与全部地上白模自动变为半透明冰透态。
- **重构视口与底栏布局彻底消除 UI 堆叠（`src/ui/ViewportControls.tsx`, `src/ui/BottomToolbar.tsx`）**：
  - 右侧控件改为高德风竖排紧凑栏，热力图与氛围光改为向左弹出二级浮层，热力图例移至左下角；
  - `v0.1` 动态演示按钮收纳进底栏右侧 `演示` 折叠菜单。
- **修复白模建筑压路（`src/driver/MockDriver.ts`）**：前置道路定义，引入点-线段最短距离避让算法 `isClearOfRoadsAndWater`，确保全图建筑与道路、水体保持安全边距。
- **重调夜景基础色调（`src/config/balance.ts`）**：提升夜景环境半球光与主光源亮度，告别纯黑不可辨识。

---

## [v0.1.0] - 2026-12-24（v0.1 视觉风格与 UI 定调版初始构建）
### 新增
- **工程骨架与数据契约**：搭建 `Vite 6 + TypeScript 5 + 原生 Three.js + React 19 + Zustand + Tailwind v4 + Vitest` 工程；确立可扩展数据契约 `src/types/world.ts`、单一数值配置源 `src/config/balance.ts` 与可序列化 `sfc32` 确定性伪随机生成器 `src/sim/prng.ts`（含单元测试）。
- **原生 Three.js 2D/2.5D 白模渲染引擎**：
  - `CameraRig.ts`：`FOV=24°` 单一长焦相机，高德式 `2D ↔ 2.5D` 丝滑过渡、360° 旋转、键鼠/触控板手势、指南针复位与飞行定位；
  - `TerrainLayer.ts`、`BuildingLayer.ts`、`RoadTransitLayer.ts`、`SceneRenderer.ts`：极简纸感网格底图、4 类微色白模剪影、3 级道路与流动车流粒子、晨光/正午/暖黄昏/静谧夜景 4 套氛围光、柔光/节能 2 档画质与射线点选。
- **动态样板驱动与极简毛玻璃 HUD**：
  - `MockDriver.ts`：5 大样板片区（星河湾、中央商办 TOD、松林坡大学城、东郊里、南港工业园）与动态生长/拥堵/新闻剧本；
  - `NewsTicker.tsx`（顶部胶囊新闻条 + 《城市日报》）、`DistrictPopover.tsx`（非阻塞片区浮窗 + 4 预设 + 100% 联动滑块 + 重合询问演示 + `更多调控 ▾`）、`InspectorCard.tsx`（透明因果诊断卡）、`BottomToolbar.tsx`、`ViewportControls.tsx`（含一键隐藏 UI 纯欣赏模式）。
