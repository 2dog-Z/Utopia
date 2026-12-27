import { useState } from 'react';
import {
  BookOpen,
  Building2,
  Compass,
  HardDrive,
  RotateCcw,
  Route,
  X,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';

type HelpTab = 'controls' | 'transit' | 'district' | 'evolution' | 'save';

const FTUE_STEP_LABELS = [
  '1. 认识目标',
  '2. 基础镜头',
  '3. 供需面板',
  '4. 修建道路',
  '5. 划定片区',
  '6. 自主生长',
  '7. 图层与日报',
];

export function HelpModal() {
  const helpOpen = useGameStore((s) => s.helpOpen);
  const setHelpOpen = useGameStore((s) => s.setHelpOpen);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const ftueAutoStart = useGameStore((s) => s.ftueAutoStart);
  const setFtueAutoStart = useGameStore((s) => s.setFtueAutoStart);
  const restartFtue = useGameStore((s) => s.restartFtue);

  const [tab, setTab] = useState<HelpTab>('controls');

  if (!helpOpen) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

  const panelCls = isDark
    ? 'bg-slate-900/94 text-slate-100 border-slate-700/80'
    : 'bg-white/95 text-slate-800 border-stone-200/95';
  const subCardCls = isDark ? 'bg-white/5 border-white/10' : 'bg-stone-50/90 border-stone-200/80';

  const tabs: Array<{ id: HelpTab; label: string; icon: typeof Compass }> = [
    { id: 'controls', label: '基础操作', icon: Compass },
    { id: 'transit', label: '交通与连通', icon: Route },
    { id: 'district', label: '片区与供需', icon: Building2 },
    { id: 'evolution', label: '演化与诊断', icon: BookOpen },
    { id: 'save', label: '存档与撤销', icon: HardDrive },
  ];

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[2px]"
      onClick={() => setHelpOpen(false)}
    >
      <div
        className={`w-full max-w-[560px] rounded-2xl border p-5 shadow-2xl backdrop-blur-xl ${panelCls}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold tracking-tight">Utopia 轻量指南与帮助</h3>
            <p className="mt-0.5 text-xs opacity-60">
              创造城市生长的条件，观察它自主演化 · 随时可按需查阅或重播任意引导步骤
            </p>
          </div>
          <button
            type="button"
            onClick={() => setHelpOpen(false)}
            className="rounded-full p-1.5 opacity-60 transition hover:bg-black/5 hover:opacity-100"
            title="关闭帮助"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 分页胶囊 */}
        <div className="mt-3.5 flex flex-wrap gap-1.5">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-sky-600 text-white shadow-sm'
                    : isDark
                      ? 'bg-white/5 text-slate-300 hover:bg-white/10'
                      : 'bg-stone-100 text-slate-700 hover:bg-stone-200/70'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* 内容区 */}
        <div className={`mt-3.5 space-y-2.5 rounded-xl border p-3.5 text-xs leading-relaxed ${subCardCls}`}>
          {tab === 'controls' && (
            <>
              <div className="font-semibold">
                {isMac ? '当前检测：macOS 触控板 / 键鼠操作' : '当前检测：键鼠操作'}
              </div>
              <ul className="space-y-1.5 opacity-85">
                <li>• <strong>移动与缩放</strong>：{isMac ? '左键拖动 / 双指滑动 / WASD 平移；双指捏合 / 滚轮 / 右侧 + - 缩放' : '左键拖动或 WASD 平移；滚轮或右侧 + - 缩放'}。</li>
                <li>• <strong>旋转与视角</strong>：右键拖动或 Q / E 旋转；右下角一键切换 <strong>2D 平面 ↔ 2.5D 白模</strong>。</li>
                <li>• <strong>暂停 / 加速 / 取消</strong>：底栏切换暂停、1x/2x/4x；按 <strong>Esc</strong> 取消当前草稿并自动暂停。</li>
                <li>• <strong>纯欣赏模式</strong>：点右侧眼睛图标隐藏全部 UI；点右下角「恢复界面」或按 Esc 退出。</li>
                <li>• <strong>单体移动与改名</strong>：观察态直接拖动任意建筑/大学/公园松手落位（附底部 3D 四向箭头与旋转环）；点击诊断卡或左上角铅笔可自定义改名。</li>
              </ul>
            </>
          )}

          {tab === 'transit' && (
            <>
              <div className="font-semibold">多模态交通与外部连通核心机制</div>
              <ul className="space-y-1.5 opacity-85">
                <li>• <strong>三点直/曲线一体修路</strong>：①定起点 → ②定拐点 → ③原地再点成直线 / 移开再点成曲线（右键、双指或 Esc 取消）。</li>
                <li>• <strong>外部公路是生命线</strong>：孤立道路无车流；未连通地图边缘外部公路时，城市不会流入新人口。</li>
                <li>• <strong>道路治堵三板斧</strong>：点拥堵道路看车流起讫点来源 → 原位升级车道/开公交专用道，或点击路口一键变<strong>环岛 / 简易立交</strong>。</li>
                <li>• <strong>公交与地下地铁</strong>：公交受道路拥堵影响（专用道豁免）；地铁地下独立运行且强力拉升沿线地价，但在低密偏远区客流有限。</li>
                <li>• <strong>国铁干线与货运减压</strong>：铁轨连至地图边界自动成为外部口；工业区旁建「货运站」可吸收最多 65% 出城货车，建「客运站」引入外城客流。</li>
              </ul>
            </>
          )}

          {tab === 'district' && (
            <>
              <div className="font-semibold">弹性片区、比例与供需指标</div>
              <ul className="space-y-1.5 opacity-85">
                <li>• <strong>四类功能分工</strong>：住宅提供居民与劳动力；商业满足消费服务；办公与工业提供不同类型就业。</li>
                <li>• <strong>片区只是生长条件</strong>：划定片区不会瞬间盖满大楼，建筑会沿连通道路分批有机长出；规划比例与实际建成比例可随市场需求温和浮动。</li>
                <li>• <strong>密度是规划偏好</strong>：选高密不保证必然长出豪宅或摩天楼，仍受周边就业（JobPower）与地价约束。</li>
                <li>• <strong>需求条不是强制任务</strong>：左下角柱子向上表示外部与本地需求旺盛，点击可展开 18 月趋势大面板；<strong>城市稳态不增长完全健康，不代表失败</strong>。</li>
                <li>• <strong>调整片区大小</strong>：点片区卡「调整大小」或在拆改模式直接点片区进入 8 手柄拖拽，点空白处完成。</li>
              </ul>
            </>
          )}

          {tab === 'evolution' && (
            <>
              <div className="font-semibold">建筑生命周期、小镇玩法与因果诊断</div>
              <ul className="space-y-1.5 opacity-85">
                <li>• <strong>轻量建筑生命周期</strong>：建筑会自然经历生长、运营、空置、再入驻或双向升降密；连续空置数月会自动温和腾地。</li>
                <li>• <strong>三段式直白诊断</strong>：点击任意片区、建筑或道路，诊断卡均按「当前状态 → 实际原因 → 可选方向」说明，绝不黑盒猜谜。</li>
                <li>• <strong>平等鼓励精致小镇</strong>：升格扩图（64→96→128→160）完全可选；左上角中性「城市气质名片」无分值、无排名，经营低密慢生活小镇同样精彩。</li>
                <li>• <strong>《城市日报》</strong>：点击顶部新闻条右侧报纸图标展开全城演化记录，点击任意一条新闻即可飞镜直达现场。</li>
              </ul>
            </>
          )}

          {tab === 'save' && (
            <>
              <div className="font-semibold">自动存档、手动备份与撤销限制</div>
              <ul className="space-y-1.5 opacity-85">
                <li>• <strong>自动静默存档</strong>：城市状态会定期自动保存到浏览器本地 IndexedDB，刷新页面自动恢复。</li>
                <li>• <strong>手动 JSON 备份</strong>：左上角下载/上传图标可随时导出完整 `.json` 存档文件，或导入分享的城市存档（损坏文件会温和提示不崩溃）。</li>
                <li>• <strong>撤销（Ctrl+Z / Cmd+Z）边界</strong>：仅在<strong>暂停状态</strong>下可撤销当次未恢复运行的建设/拆改事务；恢复运行并进入城市历史后，请使用「拆改」工具柔性调整。</li>
                <li>• <strong>拆改提示</strong>：拆改模式点击轨交/铁路站仅拆单站并自动重连；删除关键外部公路会弹出断流预警。</li>
              </ul>
            </>
          )}
        </div>

        {/* 底部：单步按需重播 + 设备级自动引导开关 */}
        <div className="mt-4 flex flex-col gap-2.5 border-t border-current/10 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-medium opacity-65">
              <RotateCcw className="h-3 w-3" />
              按需重播引导：
            </span>
            {FTUE_STEP_LABELS.map((label, idx) => (
              <button
                key={label}
                type="button"
                onClick={() => restartFtue(idx)}
                className={`rounded-lg px-2 py-0.5 text-[11px] transition ${
                  isDark
                    ? 'bg-white/5 text-slate-300 hover:bg-sky-600 hover:text-white'
                    : 'bg-stone-100 text-slate-700 hover:bg-sky-600 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between">
            <label className="flex cursor-pointer items-center gap-2 text-xs opacity-80">
              <input
                type="checkbox"
                checked={ftueAutoStart}
                onChange={(e) => setFtueAutoStart(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-sky-600"
              />
              <span>开新地图时自动开启新手指引（设备偏好）</span>
            </label>
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-sky-500"
            >
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
