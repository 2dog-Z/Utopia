import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Compass,
  HelpCircle,
  Pause,
  Sparkles,
  X,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS, CITY_TIERS } from '../config/balance';
import { useGameStore, type ContextTipId } from '../store/useGameStore';

interface FtueStepMeta {
  title: string;
  body: string;
  actionHint: string;
  badge: string;
}

const CONTEXT_TIP_META: Record<
  ContextTipId,
  { tag: string; title: string; body: string }
> = {
  first_congestion: {
    tag: '交通机制',
    title: '检测到路段出现拥堵',
    body: '点击变黄/变红的道路，可在诊断卡里看到车流主要从哪来、到哪去；支持原位升级车道、将路口变为环岛/立交，或铺设地面公交分流私家车。',
  },
  first_metro_ready: {
    tag: '轨交机制',
    title: '跨区客流渐起，可规划地下地铁',
    body: '地铁在地下独立运行、不受地面拥堵影响，且会显著拉高站点周边地价与商办活力。低密偏远区域客流较少，建议优先串联核心居住区与商办中心。',
  },
  first_freight_need: {
    tag: '国铁机制',
    title: '工业货车增多，可用铁路货运减压',
    body: '将铁轨铺设至地图边缘即可接通外部国铁，在工业区旁放置「货运站」可吸收最高 65% 的出城货车；放置「客运站」则可引入城际客流。',
  },
  first_lifecycle: {
    tag: '建筑演化',
    title: '城市建筑正在自主演化',
    body: '建筑会随真实需求经历生长、运营、空置、再入驻或自然升降密；点击单栋楼可查看详细状态。若想保留低密街区风貌，可在片区设置中开启「风貌保护」。',
  },
  first_tier_unlock: {
    tag: '城市升格',
    title: '已达到升格扩图条件（完全可选）',
    body: '点击左上角亮起的升格按钮，可在老城 100% 原封不动的前提下展开全新疆域与西海离岸岛；当然，你也可以永远留在当前规模，经营一座精致小镇。',
  },
};

export function OnboardingGuide() {
  const snapshot = useGameStore((s) => s.snapshot);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const pureView = useGameStore((s) => s.pureView);
  const activeTool = useGameStore((s) => s.activeTool);
  const railSubMode = useGameStore((s) => s.railSubMode);
  const speed = useGameStore((s) => s.speed);
  const setSpeed = useGameStore((s) => s.setSpeed);
  const cityChartsOpen = useGameStore((s) => s.cityChartsOpen);
  const inspector = useGameStore((s) => s.inspector);
  const editingDistrictId = useGameStore((s) => s.editingDistrictId);
  const transformingDistrictId = useGameStore((s) => s.transformingDistrictId);
  const overlapPrompt = useGameStore((s) => s.overlapPrompt);
  const undergroundMode = useGameStore((s) => s.undergroundMode);
  const busViewMode = useGameStore((s) => s.busViewMode);
  const helpOpen = useGameStore((s) => s.helpOpen);
  const setHelpOpen = useGameStore((s) => s.setHelpOpen);

  const ftueStep = useGameStore((s) => s.ftueStep);
  const ftueBaseline = useGameStore((s) => s.ftueBaseline);
  const advanceFtueStep = useGameStore((s) => s.advanceFtueStep);
  const skipAllFtue = useGameStore((s) => s.skipAllFtue);
  const setFtueStep = useGameStore((s) => s.setFtueStep);
  const ftueContextTip = useGameStore((s) => s.ftueContextTip);
  const triggerContextTip = useGameStore((s) => s.triggerContextTip);
  const dismissContextTip = useGameStore((s) => s.dismissContextTip);
  const roadDraftStep = useGameStore((s) => s.roadDraftStep);
  const roadDraftMode = useGameStore((s) => s.roadDraftMode);
  const dailyNewsOpenedNonce = useGameStore((s) => s.dailyNewsOpenedNonce);
  const overlayToggledNonce = useGameStore((s) => s.overlayToggledNonce);
  const cameraMovedNonce = useGameStore((s) => s.cameraMovedNonce);

  const [stepCompletedFlash, setStepCompletedFlash] = useState(false);
  const [zenExitToast, setZenExitToast] = useState(false);
  const zenToastShownRef = useRef(false);
  const initNonceRef = useRef({ cam: 0, overlay: 0, news: 0 });

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

  // 1. 首次快照抵达时初始化基准计数；若载入的是成熟存档，自动静默隐藏开局主线
  useEffect(() => {
    if (!snapshot || ftueStep === null || ftueBaseline !== null) return;
    // 若用户刚点击「随机新种子地图」，等新地图（tick <= 2）到达后再绑定基准，避免被旧成熟快照误关
    if (snapshot.buildings.length >= 16 || snapshot.tick >= 80) {
      if (snapshot.tick >= 80 && ftueStep === 0) {
        return;
      }
      setFtueStep(null);
      return;
    }
    useGameStore.setState({
      ftueBaseline: {
        roads: snapshot.roads.length,
        districts: snapshot.districts.length,
        buildings: snapshot.buildings.length,
        pop: snapshot.stats.population,
      },
    });
  }, [snapshot, ftueStep, ftueBaseline, setFtueStep]);

  // 记录进入每一步时的交互计数快照，并清除上一步的完成态闪标
  useEffect(() => {
    setStepCompletedFlash(false);
    initNonceRef.current = {
      cam: cameraMovedNonce,
      overlay: overlayToggledNonce,
      news: dailyNewsOpenedNonce,
    };
  }, [ftueStep]); // eslint-disable-line react-hooks/exhaustive-deps

  // 独立计时器：避免 stepCompletedFlash 变动触发主检测 effect 清理从而把 setTimeout 取消
  useEffect(() => {
    if (!stepCompletedFlash) return;
    const timer = window.setTimeout(() => {
      setStepCompletedFlash(false);
      const latest = useGameStore.getState().snapshot;
      if (latest) {
        useGameStore.setState({
          ftueBaseline: {
            roads: latest.roads.length,
            districts: latest.districts.length,
            buildings: latest.buildings.length,
            pop: latest.stats.population,
          },
        });
      }
      advanceFtueStep();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [stepCompletedFlash, advanceFtueStep]);

  // 2. 首次进入纯欣赏模式时给出 3.5 秒轻量退出提示
  useEffect(() => {
    if (pureView && !zenToastShownRef.current) {
      zenToastShownRef.current = true;
      setZenExitToast(true);
      const t = window.setTimeout(() => setZenExitToast(false), 3600);
      return () => window.clearTimeout(t);
    }
    if (!pureView) {
      setZenExitToast(false);
    }
  }, [pureView]);

  // 3. 结果导向自动步进检测（严格基于真实建成结果，绝不伪造）
  useEffect(() => {
    if (ftueStep === null || !snapshot || !ftueBaseline || stepCompletedFlash) return;

    let achieved = false;
    if (ftueStep === 1) {
      // 第 2 步：基础镜头操作（平移/缩放/旋转）
      achieved = cameraMovedNonce > initNonceRef.current.cam;
    } else if (ftueStep === 2) {
      // 第 3 步：点击左下角展开「城市供需与运行趋势」面板
      achieved = cityChartsOpen;
    } else if (ftueStep === 3) {
      // 第 4 步：真实建成第一条新道路
      achieved = snapshot.roads.length > ftueBaseline.roads;
    } else if (ftueStep === 4) {
      // 第 5 步：真实划定第一个新片区
      achieved = snapshot.districts.length > ftueBaseline.districts && editingDistrictId === null;
    } else if (ftueStep === 5) {
      // 第 6 步：观察到真实自主生长（新建筑落成或人口较基线真实增长 >= 25）
      achieved =
        snapshot.buildings.length > ftueBaseline.buildings ||
        snapshot.stats.population >= ftueBaseline.pop + 25;
    } else if (ftueStep === 6) {
      // 第 7 步：体验专题图层、《城市日报》或单点诊断卡
      achieved =
        overlayToggledNonce > initNonceRef.current.overlay ||
        dailyNewsOpenedNonce > initNonceRef.current.news ||
        inspector !== null;
    }

    if (achieved) {
      setStepCompletedFlash(true);
    }
  }, [
    ftueStep,
    snapshot,
    ftueBaseline,
    cityChartsOpen,
    editingDistrictId,
    inspector,
    cameraMovedNonce,
    overlayToggledNonce,
    dailyNewsOpenedNonce,
    stepCompletedFlash,
  ]);

  // 4. 5 个独立成长节点情境微提示（仅在主线完成后、且当前无其他浮窗打扰时触发）
  useEffect(() => {
    if (ftueStep !== null || !snapshot || ftueContextTip !== null || pureView || helpOpen) return;
    if (editingDistrictId || transformingDistrictId) return;

    const hasCongestion = snapshot.roads.some((r) => r.vcRatio >= 0.85 && r.flowRate >= 0.4);
    if (hasCongestion) {
      triggerContextTip('first_congestion');
      return;
    }

    const hasMetro = snapshot.transitLines.some((l) => l.mode === 'metro' && l.stations.length >= 2);
    if (!hasMetro && snapshot.stats.population >= 650 && snapshot.districts.length >= 3) {
      triggerContextTip('first_metro_ready');
      return;
    }

    const indJobs = snapshot.buildings
      .filter((b) => b.category === 'industrial' && b.lifecycle !== 'vacant')
      .reduce((s, b) => s + b.capacity, 0);
    const hasFreight = snapshot.railStations.some((s) => s.kind === 'freight');
    if (!hasFreight && indJobs >= 220 && snapshot.roads.some((r) => r.vcRatio >= 0.65)) {
      triggerContextTip('first_freight_need');
      return;
    }

    const hasVacant = snapshot.buildings.some((b) => b.lifecycle === 'vacant');
    if (hasVacant) {
      triggerContextTip('first_lifecycle');
      return;
    }

    const nextTier = snapshot.cityTier < 4 ? CITY_TIERS[snapshot.cityTier] : null;
    if (
      nextTier &&
      (snapshot.stats.population >= nextTier.unlockPop || snapshot.stats.jobs >= nextTier.unlockJobs)
    ) {
      triggerContextTip('first_tier_unlock');
    }
  }, [
    ftueStep,
    snapshot,
    ftueContextTip,
    pureView,
    helpOpen,
    editingDistrictId,
    transformingDistrictId,
    triggerContextTip,
  ]);

  if (!snapshot) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/86 text-slate-100 border-slate-700/80'
    : 'bg-white/92 text-slate-800 border-stone-200/95';

  // 纯欣赏模式首次退出轻气泡
  if (pureView) {
    if (!zenExitToast) return null;
    return (
      <div className="pointer-events-none fixed inset-x-0 top-5 z-30 flex justify-center px-4">
        <div
          className={`flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-medium shadow-md backdrop-blur-md ${glass}`}
        >
          <Sparkles className="h-3.5 w-3.5 text-sky-500" />
          <span>已进入纯欣赏模式 · 点击右下角「恢复界面」或按 Esc 退出</span>
        </div>
      </div>
    );
  }

  // 三点直/曲线修路 & 铺轨实时阶段提示（建设态常显于底栏正上方，绝不遮挡画布）
  const isLinearTool =
    activeTool === 'road' || (activeTool === 'rail' && railSubMode === 'track');
  const linearLabel = activeTool === 'rail' ? '铁轨' : '道路';
  const showLinearHint = isLinearTool && !editingDistrictId && !transformingDistrictId;

  const linearHintText =
    roadDraftStep === 0
      ? `① 点击或长按拖出${linearLabel}起点 · 接通边界外部干道才能引入人口与货运`
      : roadDraftStep === 1
        ? `② 点击或松手确定拐点 · 自动磁吸路口与 45° 方向（右键/双指/Esc 取消）`
        : `③ 原地再点拐点生成直线，移开再点生成平滑曲线 · 右键/双指/Esc 取消`;

  // FTUE 7 步核心文案
  const steps: FtueStepMeta[] = [
    {
      badge: '1 / 7 · 认识目标',
      title: '欢迎来到 Utopia（微城轨交）',
      body: '这里不用逐块摆房子、也没有强制失败。你只需规划道路与片区创造生长条件，城市便会自主演化。左上角随时可点击铅笔为你的城市起名（完全可选）。',
      actionHint: '准备好后点击「开始体验」进入镜头引导',
    },
    {
      badge: '2 / 7 · 基础镜头',
      title: '先自由移动与缩放视角',
      body: isMac
        ? '左键拖动或双指滑动平移地图，双指捏合/滚轮缩放，右键拖动或 Q/E 旋转视角；右下角可随时切换 2D 平面与 2.5D 立体白模。'
        : '左键拖动或 WASD 平移地图，滚轮缩放，右键拖动或 Q/E 旋转视角；右下角可随时切换 2D 平面与 2.5D 立体白模。',
      actionHint: '试着拖动、缩放或旋转一下视角，即可自动进入下一步',
    },
    {
      badge: '3 / 7 · 读懂需求',
      title: '查看城市最紧缺的需求',
      body: '左下角 4 根小柱子代表全城「住 / 商 / 办 / 工」供需：柱子向上顶表示紧缺，向下沉表示富余。需求不是强制任务，只是城市发出的生长信号。',
      actionHint: '点击左下角 4 柱微胶囊，展开「城市供需与运行趋势」大面板',
    },
    {
      badge: '4 / 7 · 延伸路网',
      title: '修建你的第一条有效道路',
      body: '选中底栏「修路」，点选或长按拖出「起点 → 拐点」，原地再点成直线、移开再点成曲线。记住：道路需连着通往地图边缘的外部公路，才能流入新人口。',
      actionHint: '在地图上实际修成 1 段新道路后自动完成',
    },
    {
      badge: '5 / 7 · 弹性片区',
      title: '顺着需求划定第一个片区',
      body: '选中底栏「划片区」，在连通道路旁拖拽框选空地，按需求配比住宅/商业/办公/工业与密度。片区只是生长条件，规划比例与实际建成比例可随市场温和变化。',
      actionHint: '实际划定并应用 1 个新片区后自动完成',
    },
    {
      badge: '6 / 7 · 真实生长',
      title: '静候首批白模建筑自主长出',
      body:
        speed === 0
          ? '当前仿真处于暂停状态，暂停时建筑不会施工。点击底栏 1x / 2x 恢复运行，很快就能看到真实建筑拔地而起与车流涌入！'
          : '片区通车后建筑会分批自主生长，系统绝不伪造假建筑。保持 1x/2x 运行稍候片刻，观察新楼落成、居民迁入与微光车流。',
      actionHint:
        speed === 0
          ? '请先恢复仿真运行（1x / 2x）'
          : '观察到真实新建筑长出或人口增长后自动完成',
    },
    {
      badge: '7 / 7 · 观察与诊断',
      title: '学会看专题图层与《城市日报》',
      body: '点开右侧「专题图层」可透视交通压力、房价、产业与学区；点顶部右侧报纸图标展开《城市日报》可一键飞镜现场；平时点任意片区/建筑/道路均可查看三段式因果诊断。',
      actionHint: '切换任意专题图层、打开《城市日报》或点击建筑/片区诊断卡即可完成',
    },
  ];

  const showMainCard =
    ftueStep !== null &&
    !helpOpen &&
    !editingDistrictId &&
    !transformingDistrictId &&
    !overlapPrompt &&
    !isLinearTool;

  const showContextCard =
    ftueStep === null &&
    ftueContextTip !== null &&
    !helpOpen &&
    !editingDistrictId &&
    !transformingDistrictId &&
    !overlapPrompt &&
    !isLinearTool;

  // 统一置于顶部新闻条正下方（地下地铁/公交视图有状态条时自动顺移），彻底避免遮挡底栏及所有子工具胶囊
  const topAnchorClass = undergroundMode || busViewMode ? 'top-[106px]' : 'top-[68px]';

  return (
    <>
      {/* 1. 三点修路 / 铺轨实时阶段微提示 */}
      {showLinearHint && (
        <div className={`pointer-events-none fixed inset-x-0 ${topAnchorClass} z-20 flex justify-center px-4`}>
          <div
            className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[11px] font-medium shadow-md backdrop-blur-md transition-all ${glass}`}
          >
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                roadDraftStep === 0
                  ? 'bg-sky-500'
                  : roadDraftStep === 1
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
            />
            <span>{linearHintText}</span>
            {roadDraftMode && (
              <span className="rounded bg-black/5 px-1.5 py-0.5 text-[10px] opacity-65">
                步骤 {roadDraftStep + 1}/3
              </span>
            )}
          </div>
        </div>
      )}

      {/* 2. 主线 7 步非阻塞结果导向 FTUE 卡片 */}
      {showMainCard && (() => {
        const meta = steps[ftueStep] ?? steps[0];
        return (
          <div className={`pointer-events-none fixed inset-x-0 ${topAnchorClass} z-20 flex justify-center px-4`}>
            <div
              className={`pointer-events-auto w-full max-w-[368px] rounded-2xl border p-3 shadow-xl backdrop-blur-xl transition-all ${glass}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-600">
                    {meta.badge}
                  </span>
                  {stepCompletedFlash && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已完成
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={advanceFtueStep}
                  className="rounded-full p-1 opacity-55 transition hover:bg-black/5 hover:opacity-100"
                  title="跳过本步"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <h4 className="mt-1.5 text-sm font-semibold tracking-tight">{meta.title}</h4>
              <p className="mt-1 text-[11.5px] leading-relaxed opacity-80">{meta.body}</p>

              <div
                className={`mt-2.5 flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11px] ${
                  isDark ? 'bg-white/5 text-sky-300' : 'bg-sky-50/90 text-sky-700'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  {ftueStep === 5 && speed === 0 ? (
                    <Pause className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <Compass className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{meta.actionHint}</span>
                </span>
                {ftueStep === 5 && speed === 0 && (
                  <button
                    type="button"
                    onClick={() => setSpeed(1)}
                    className="shrink-0 rounded-lg bg-teal-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-teal-500"
                  >
                    恢复 1x
                  </button>
                )}
              </div>

              <div className="mt-2.5 flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={skipAllFtue}
                    className="opacity-55 transition hover:opacity-100"
                  >
                    跳过全部
                  </button>
                  <button
                    type="button"
                    onClick={() => setHelpOpen(true)}
                    className="inline-flex items-center gap-1 opacity-55 transition hover:opacity-100"
                  >
                    <HelpCircle className="h-3 w-3" />
                    完整帮助
                  </button>
                </div>
                <button
                  type="button"
                  onClick={advanceFtueStep}
                  className="rounded-xl bg-sky-600 px-3 py-1 font-medium text-white shadow-sm transition hover:bg-sky-500"
                >
                  {ftueStep === 0 ? '开始体验' : ftueStep === 6 ? '自由建造' : '跳过本步'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 3. 独立成长节点情境微提示（单步轻提醒，随时可 ×） */}
      {showContextCard && (() => {
        const meta = CONTEXT_TIP_META[ftueContextTip!];
        return (
          <div className={`pointer-events-none fixed inset-x-0 ${topAnchorClass} z-20 flex justify-center px-4`}>
            <div
              className={`pointer-events-auto w-full max-w-[360px] rounded-2xl border p-3 shadow-xl backdrop-blur-xl ${glass}`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="rounded-full bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold text-teal-600">
                  情境提示 · {meta.tag}
                </span>
                <button
                  type="button"
                  onClick={dismissContextTip}
                  className="rounded-full p-1 opacity-55 transition hover:bg-black/5 hover:opacity-100"
                  title="关闭提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <h4 className="mt-1.5 text-sm font-semibold tracking-tight">{meta.title}</h4>
              <p className="mt-1 text-[11.5px] leading-relaxed opacity-80">{meta.body}</p>
              <div className="mt-2.5 flex items-center justify-between text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    dismissContextTip();
                    setHelpOpen(true);
                  }}
                  className="inline-flex items-center gap-1 opacity-60 transition hover:opacity-100"
                >
                  <HelpCircle className="h-3 w-3" />
                  查看更多机制
                </button>
                <button
                  type="button"
                  onClick={dismissContextTip}
                  className="rounded-xl bg-teal-600 px-3 py-1 font-medium text-white shadow-sm transition hover:bg-teal-500"
                >
                  知道了
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}
