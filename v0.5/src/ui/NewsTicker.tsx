import { useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  MapPin,
  Maximize2,
  Newspaper,
  Pencil,
  RefreshCw,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { ATMOSPHERE_CONFIGS, CITY_TIERS } from '../config/balance';
import { useGameStore } from '../store/useGameStore';
import type { SaveFileV1, SimulationEvent } from '../types/world';
import { SparklineChart, SupplyDemandBars } from './MiniCharts';

const SEVERITY_DOT: Record<SimulationEvent['severity'], string> = {
  positive: 'bg-emerald-500',
  info: 'bg-sky-500',
  warning: 'bg-amber-500',
  alert: 'bg-rose-500',
};

export function NewsTicker() {
  const snapshot = useGameStore((s) => s.snapshot);
  const atmosphere = useGameStore((s) => s.atmosphere);
  const flyTo = useGameStore((s) => s.flyTo);
  const inspectEntity = useGameStore((s) => s.inspectEntity);
  const exportSaveFile = useGameStore((s) => s.exportSaveFile);
  const importSaveFile = useGameStore((s) => s.importSaveFile);
  const createNewMap = useGameStore((s) => s.createNewMap);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const openCityCharts = useGameStore((s) => s.cityChartsOpen);
  const setOpenCityCharts = useGameStore((s) => s.setCityChartsOpen);
  const toggleCityCharts = useGameStore((s) => s.toggleCityCharts);
  const markDailyNewsOpened = useGameStore((s) => s.markDailyNewsOpened);

  const [openHistory, setOpenHistory] = useState(false);
  const [newsExpanded, setNewsExpanded] = useState(false);
  const [renamingCity, setRenamingCity] = useState(false);
  const [cityNameDraft, setCityNameDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [chartTab, setChartTab] = useState<'pop' | 'price' | 'transit'>('pop');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!snapshot) return null;

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const latest = snapshot.recentEvents[0];

  const handleEventClick = (evt: SimulationEvent) => {
    if (evt.focusTarget) {
      flyTo(evt.focusTarget.x, evt.focusTarget.z, evt.focusTarget.overlay);
      if (evt.focusTarget.inspectKind && evt.focusTarget.inspectId) {
        inspectEntity(evt.focusTarget.inspectKind, evt.focusTarget.inspectId);
      }
    }
    setOpenHistory(false);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as SaveFileV1;
        if (parsed && typeof parsed.seed === 'number' && Array.isArray(parsed.districts)) {
          setImportError(null);
          importSaveFile(parsed);
        } else {
          setImportError('存档文件结构不完整，请确认导入的是 Utopia 导出的 .json 存档');
          window.setTimeout(() => setImportError(null), 4500);
        }
      } catch {
        setImportError('无法解析该存档文件（JSON 格式损坏），当前城市未受影响');
        window.setTimeout(() => setImportError(null), 4500);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const glass = isDark
    ? 'bg-slate-900/78 text-slate-100 border-slate-700/70'
    : 'bg-white/85 text-slate-800 border-stone-200/90';

  const curTierSpec = CITY_TIERS[snapshot.cityTier - 1] ?? CITY_TIERS[0];
  const nextTierSpec = snapshot.cityTier < 4 ? CITY_TIERS[snapshot.cityTier] : null;
  const expandReady =
    nextTierSpec !== null &&
    (snapshot.stats.population >= nextTierSpec.unlockPop ||
      snapshot.stats.jobs >= nextTierSpec.unlockJobs);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-20 flex items-start justify-between px-4 sm:px-6">
      {/* 左上角城市状态 + 供需图表抽屉 + 极简存档/换图图标 */}
      <div className="pointer-events-auto relative flex flex-col items-start">
        <div
          className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full border px-3.5 py-2 shadow-sm backdrop-blur-md transition-colors ${glass}`}
        >
          {renamingCity ? (
            <div className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-teal-500" />
              <input
                type="text"
                autoFocus
                maxLength={20}
                value={cityNameDraft}
                onChange={(e) => setCityNameDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    const next = cityNameDraft.trim();
                    if (next) dispatchCommand({ type: 'RENAME_ENTITY', kind: 'city', name: next });
                    setRenamingCity(false);
                  } else if (e.key === 'Escape') {
                    setRenamingCity(false);
                  }
                }}
                className={`w-28 rounded-lg border px-1.5 py-0.5 text-xs font-semibold outline-none focus:border-sky-500 ${
                  isDark
                    ? 'border-slate-600 bg-slate-800 text-white'
                    : 'border-stone-300 bg-white text-slate-900'
                }`}
              />
              <button
                type="button"
                onClick={() => {
                  const next = cityNameDraft.trim();
                  if (next) dispatchCommand({ type: 'RENAME_ENTITY', kind: 'city', name: next });
                  setRenamingCity(false);
                }}
                title="保存城市名称"
                className="rounded-full bg-sky-600 p-0.5 text-white transition hover:bg-sky-500"
              >
                <Check className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={toggleCityCharts}
                title="点击展开/收起城市供需与趋势图表"
                className="flex items-center gap-2 rounded-full text-left transition hover:opacity-80"
              >
                <span className="h-2 w-2 rounded-full bg-teal-500" />
                <span className="text-sm font-semibold tracking-tight">{snapshot.stats.cityName}</span>
                {snapshot.cityCharacterTag && (
                  <span
                    className={`hidden rounded-full px-2 py-0.5 text-[10px] font-medium xl:inline ${
                      isDark ? 'bg-white/10 text-slate-300' : 'bg-stone-900/[0.06] text-slate-600'
                    }`}
                    title="中性城市气质名片（无评分、无强制考核）"
                  >
                    {snapshot.cityCharacterTag}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCityNameDraft(snapshot.stats.cityName);
                  setRenamingCity(true);
                }}
                title="自定义重命名城市"
                className="rounded-full p-0.5 opacity-40 transition hover:bg-black/5 hover:opacity-100"
              >
                <Pencil className="h-3 w-3" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={toggleCityCharts}
            title="点击展开/收起城市供需与趋势图表"
            className="flex items-center gap-2.5 rounded-full text-left transition hover:opacity-80"
          >
            <span className="text-xs opacity-40">|</span>
            <span className="text-xs opacity-75">{snapshot.simDateLabel}</span>
            <span className="hidden text-xs opacity-40 md:inline">|</span>
            <div className="hidden items-center gap-1 text-xs md:flex">
              <Users className="h-3.5 w-3.5 opacity-60" />
              <span className="font-medium tabular-nums">{snapshot.stats.population.toLocaleString()}</span>
            </div>
            <div className="hidden items-center gap-1 text-xs lg:flex">
              <Wallet className="h-3.5 w-3.5 opacity-60" />
              <span className="font-medium tabular-nums">¥{snapshot.stats.treasury}M</span>
              <span
                className={`text-[11px] ${
                  snapshot.stats.monthlyNet >= 0 ? 'text-emerald-500' : 'text-rose-500'
                }`}
              >
                {snapshot.stats.monthlyNet >= 0 ? `+${snapshot.stats.monthlyNet}` : snapshot.stats.monthlyNet}
              </span>
            </div>
            <span
              className={`ml-0.5 flex items-center rounded-full p-1 transition ${
                openCityCharts ? 'bg-sky-500/20 text-sky-600 dark:text-sky-300' : 'opacity-60'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
            </span>
          </button>

          <span className="text-xs opacity-30">|</span>
          <div className="flex items-center gap-0.5">
            {nextTierSpec ? (
              <button
                type="button"
                onClick={() => dispatchCommand({ type: 'EXPAND_MAP', forceSandbox: true })}
                title={
                  expandReady
                    ? `已达标！点击升格扩图至「${nextTierSpec.name}（${nextTierSpec.mapSize}×${nextTierSpec.mapSize}）」`
                    : `当前：${curTierSpec.name}（${snapshot.mapSize}×${snapshot.mapSize}）· 常规升格需人口 ≥ ${nextTierSpec.unlockPop} 或岗位 ≥ ${nextTierSpec.unlockJobs}（沙盒可直接点击扩图）`
                }
                className={`mr-0.5 flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition ${
                  expandReady
                    ? 'bg-teal-600 text-white shadow-sm hover:bg-teal-500'
                    : isDark
                      ? 'bg-white/10 text-slate-200 hover:bg-white/18'
                      : 'bg-stone-900/[0.06] text-slate-700 hover:bg-stone-900/[0.11]'
                }`}
              >
                <Maximize2 className="h-3 w-3" />
                <span>
                  {expandReady
                    ? `升格${nextTierSpec.name}`
                    : `${curTierSpec.name} ${snapshot.mapSize}`}
                </span>
              </button>
            ) : (
              <span
                title="已达到最大都市规模（160×160）"
                className={`mr-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium opacity-75 ${
                  isDark ? 'bg-white/10' : 'bg-stone-900/[0.05]'
                }`}
              >
                {curTierSpec.name} {snapshot.mapSize}
              </span>
            )}
            <button
              type="button"
              onClick={() => void exportSaveFile()}
              title="导出完整 JSON 存档"
              className="rounded-full p-1 opacity-65 transition hover:bg-black/5 hover:opacity-100"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="导入 JSON 存档"
              className="rounded-full p-1 opacity-65 transition hover:bg-black/5 hover:opacity-100"
            >
              <Upload className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={createNewMap}
              title="随机新种子地图"
              className="rounded-full p-1 opacity-65 transition hover:bg-black/5 hover:opacity-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        </div>

        {importError && (
          <div className="mt-2 rounded-xl border border-rose-500/35 bg-rose-500/12 px-3 py-1.5 text-[11px] font-medium text-rose-600 shadow-sm backdrop-blur-md">
            {importError}
          </div>
        )}

        {/* 城市供需与趋势看板抽屉 */}
        {openCityCharts && (
          <div
            className={`mt-2 w-[340px] max-w-[92vw] rounded-2xl border p-4 shadow-lg backdrop-blur-md ${glass}`}
          >
            <div className="mb-3 flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold">城市供需与运行趋势</div>
                <div className="text-[10px] opacity-55">
                  常住 {snapshot.stats.population.toLocaleString()} 人 · 岗位 {snapshot.stats.jobs.toLocaleString()} · 均价 ¥{snapshot.stats.avgPrice.toFixed(1)}万
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpenCityCharts(false)}
                className="rounded-full p-1 opacity-55 hover:bg-black/5 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <SupplyDemandBars rows={snapshot.citySupplyDemand} isDark={isDark} />

            <div className="mt-3.5 border-t border-current/10 pt-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-medium opacity-65">近 18 月趋势</span>
                <div
                  className={`flex items-center gap-0.5 rounded-lg p-0.5 text-[10px] ${
                    isDark ? 'bg-white/8' : 'bg-stone-900/[0.06]'
                  }`}
                >
                  {(
                    [
                      { id: 'pop', label: '人口岗位' },
                      { id: 'price', label: '均价通勤' },
                      { id: 'transit', label: '轨交收支' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setChartTab(t.id)}
                      className={`rounded-md px-2 py-0.5 font-medium transition ${
                        chartTab === t.id
                          ? isDark
                            ? 'bg-slate-700 text-white shadow-xs'
                            : 'bg-white text-slate-900 shadow-xs'
                          : 'opacity-60 hover:opacity-100'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {chartTab === 'pop' && (
                <SparklineChart
                  isDark={isDark}
                  labels={snapshot.cityHistory.map((h) => h.monthLabel)}
                  series={[
                    { label: '人口', color: '#D99B66', values: snapshot.cityHistory.map((h) => h.population) },
                    { label: '岗位', color: '#4A89B8', values: snapshot.cityHistory.map((h) => h.jobs) },
                  ]}
                />
              )}
              {chartTab === 'price' && (
                <SparklineChart
                  isDark={isDark}
                  labels={snapshot.cityHistory.map((h) => h.monthLabel)}
                  series={[
                    { label: '均价', color: '#E07A5F', values: snapshot.cityHistory.map((h) => h.avgPrice), unit: '万' },
                    { label: '通勤', color: '#0D9488', values: snapshot.cityHistory.map((h) => h.avgCommuteMin), unit: '分' },
                  ]}
                />
              )}
              {chartTab === 'transit' && (
                <SparklineChart
                  isDark={isDark}
                  labels={snapshot.cityHistory.map((h) => h.monthLabel)}
                  series={[
                    { label: '轨交分担', color: '#0284C7', values: snapshot.cityHistory.map((h) => h.transitShare), unit: '%' },
                    { label: '月收支', color: '#10B981', values: snapshot.cityHistory.map((h) => h.monthlyNet), unit: 'M' },
                  ]}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {/* 顶部居中《瘟疫公司》式极简实时新闻条 */}
      {latest && (
        <div className="pointer-events-auto relative mx-3 flex flex-col items-center">
          <div
            className={`flex max-w-xl gap-2.5 border px-3.5 py-2 shadow-sm backdrop-blur-md transition-all ${
              newsExpanded ? 'items-start rounded-2xl' : 'items-center rounded-full'
            } ${glass}`}
          >
            <button
              type="button"
              onClick={() => {
                setNewsExpanded((v) => !v);
                handleEventClick(latest);
              }}
              className={`group flex min-w-0 gap-2 text-left ${newsExpanded ? 'items-start' : 'items-center'}`}
              title={newsExpanded ? '点击收起 / 定位至现场' : latest.message}
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${newsExpanded ? 'mt-1.5' : ''} ${
                  SEVERITY_DOT[latest.severity]
                }`}
              />
              <span
                className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                  isDark ? 'bg-white/10' : 'bg-black/5'
                }`}
              >
                {latest.tag}
                {(latest.count ?? 1) > 1 ? ` ×${latest.count}` : ''}
              </span>
              <span
                className={`text-xs opacity-90 group-hover:underline ${
                  newsExpanded ? 'whitespace-normal break-words leading-relaxed' : 'truncate leading-tight'
                }`}
              >
                {latest.message}
              </span>
              {latest.focusTarget && (
                <MapPin
                  className={`h-3.5 w-3.5 shrink-0 opacity-45 transition-opacity group-hover:opacity-100 ${
                    newsExpanded ? 'mt-0.5' : ''
                  }`}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setOpenHistory((v) => {
                  const next = !v;
                  if (next) markDailyNewsOpened();
                  return next;
                });
              }}
              className="ml-1 flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] opacity-60 transition hover:bg-black/5 hover:opacity-100"
              title="展开《城市日报》"
            >
              <Newspaper className="h-3.5 w-3.5" />
              {openHistory ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>

          {openHistory && (
            <div
              className={`mt-2 w-[420px] max-w-[90vw] rounded-2xl border p-3 shadow-lg backdrop-blur-md ${glass}`}
            >
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-semibold">城市日报 · 真实演化脉搏</span>
                <span className="text-[11px] opacity-55">点击任意条目定位现场</span>
              </div>
              <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
                {snapshot.recentEvents.map((evt) => (
                  <button
                    key={evt.id}
                    type="button"
                    onClick={() => handleEventClick(evt)}
                    className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition hover:bg-black/5"
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[evt.severity]}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold">
                          {evt.tag}
                          {(evt.count ?? 1) > 1 ? ` ×${evt.count}` : ''}
                        </span>
                        <span className="text-[10px] opacity-50">{evt.monthLabel}</span>
                      </div>
                      <p className="mt-0.5 text-xs leading-snug opacity-85">{evt.message}</p>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="hidden w-24 lg:block" />
    </div>
  );
}
