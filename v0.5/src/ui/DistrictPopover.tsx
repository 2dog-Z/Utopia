import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, GitMerge, Scissors, Trash2, X } from 'lucide-react';
import {
  ATMOSPHERE_CONFIGS,
  BALANCE,
  DISTRICT_POLICY_OPTIONS,
  DISTRICT_PRESETS,
  PALETTE,
} from '../config/balance';
import { evaluateDensitySuitability } from '../config/industries';
import { worldToGrid } from '../sim/TerrainGenerator';
import { useGameStore } from '../store/useGameStore';
import type { DensityLevel, EvolutionFreedom, ZoneCategory, ZoneRatioMap } from '../types/world';

const ZONE_LABELS: Array<{ key: ZoneCategory; label: string }> = [
  { key: 'residential', label: '住宅' },
  { key: 'commercial', label: '商业' },
  { key: 'office', label: '办公' },
  { key: 'industrial', label: '工业' },
  { key: 'greenery', label: '街区绿地' },
];

function normalizeRatios(next: ZoneRatioMap, lockedKey?: ZoneCategory): ZoneRatioMap {
  const keys = Object.keys(next) as ZoneCategory[];
  const clamped: ZoneRatioMap = { ...next };
  for (const k of keys) {
    clamped[k] = Math.max(0, Math.min(1, clamped[k]));
  }

  if (lockedKey) {
    const lockedVal = clamped[lockedKey];
    const remaining = Math.max(0, 1 - lockedVal);
    const otherKeys = keys.filter((k) => k !== lockedKey && clamped[k] > 0);
    const otherSum = otherKeys.reduce((acc, k) => acc + clamped[k], 0);
    if (otherSum > 0.0001) {
      for (const k of otherKeys) {
        clamped[k] = (clamped[k] / otherSum) * remaining;
      }
    } else {
      const fallback = keys.find((k) => k !== lockedKey) ?? 'residential';
      clamped[fallback] = remaining;
    }
    return clamped;
  }

  const total = keys.reduce((acc, k) => acc + clamped[k], 0);
  if (total <= 0.0001) {
    return { residential: 1, commercial: 0, office: 0, industrial: 0, greenery: 0 };
  }
  for (const k of keys) {
    clamped[k] = clamped[k] / total;
  }
  return clamped;
}

/**
 * 非阻塞式片区即划即配浮窗 + 片区重合合并/贴边裁切询问卡片
 * 特点：不遮罩、不阻塞地图缩放与继续划区，一屏直达，高阶调控折叠在「更多调控 ▾」内。
 */
export function DistrictPopover() {
  const snapshot = useGameStore((s) => s.snapshot);
  const editingDistrictId = useGameStore((s) => s.editingDistrictId);
  const overlapPrompt = useGameStore((s) => s.overlapPrompt);
  const openDistrictPopover = useGameStore((s) => s.openDistrictPopover);
  const closeDistrictPopover = useGameStore((s) => s.closeDistrictPopover);
  const resolveOverlap = useGameStore((s) => s.resolveOverlap);
  const rememberDistrictPreset = useGameStore((s) => s.rememberDistrictPreset);
  const dispatchCommand = useGameStore((s) => s.dispatchCommand);
  const atmosphere = useGameStore((s) => s.atmosphere);

  const district = snapshot?.districts.find((d) => d.id === editingDistrictId) ?? null;

  const [ratios, setRatios] = useState<ZoneRatioMap>(
    district?.targetRatios ?? DISTRICT_PRESETS[0].ratios,
  );
  const [density, setDensity] = useState<DensityLevel>(district?.density ?? 'low');
  const [freedom, setFreedom] = useState<EvolutionFreedom>(district?.freedom ?? 'free');
  const [policies, setPolicies] = useState<string[]>(district?.policies ?? []);
  const [showMore, setShowMore] = useState(false);

  useEffect(() => {
    if (district) {
      setRatios({ ...district.targetRatios });
      setDensity(district.density);
      setFreedom(district.freedom);
      setPolicies([...district.policies]);
    }
  }, [district?.id]);

  const isDark = ATMOSPHERE_CONFIGS[atmosphere].isDark;
  const glass = isDark
    ? 'bg-slate-900/86 text-slate-100 border-slate-700/75'
    : 'bg-white/90 text-slate-800 border-stone-200/95';

  // 1. 片区重合询问卡片
  if (overlapPrompt) {
    return (
      <div
        className={`fixed left-5 top-20 z-30 w-80 rounded-2xl border p-4 shadow-xl backdrop-blur-md ${glass}`}
      >
        <div className="flex items-start justify-between">
          <div>
            <span className="inline-block rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600">
              检测到片区边界重合
            </span>
            <h3 className="mt-1.5 text-sm font-semibold">
              与「{overlapPrompt.existingDistrictName}」存在重合，是否合并？
            </h3>
          </div>
          <button
            type="button"
            onClick={closeDistrictPopover}
            className="rounded-full p-1 opacity-55 hover:bg-black/5 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-xs leading-relaxed opacity-75">
          选择「合并」将无损扩张原片区并保留已有建筑；选择「不合并」将沿原片区边界自动贴边裁切，严丝合缝生成独立新片区。
        </p>

        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => resolveOverlap(true)}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            <GitMerge className="h-3.5 w-3.5" />
            合并扩张
          </button>
          <button
            type="button"
            onClick={() => resolveOverlap(false)}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-current/20 px-3 py-2 text-xs font-medium transition hover:bg-black/5"
          >
            <Scissors className="h-3.5 w-3.5" />
            贴边新建
          </button>
        </div>
      </div>
    );
  }

  if (!district) return null;

  const toggleCategory = (key: ZoneCategory) => {
    const activeCount = ZONE_LABELS.filter((z) => ratios[z.key] > 0.005).length;
    if (ratios[key] > 0.005) {
      if (activeCount <= 1) return; // 至少保留一项
      setRatios(normalizeRatios({ ...ratios, [key]: 0 }));
    } else {
      setRatios(normalizeRatios({ ...ratios, [key]: 0.2 }, key));
    }
  };

  const handleSlider = (key: ZoneCategory, pct: number) => {
    setRatios(normalizeRatios({ ...ratios, [key]: pct / 100 }, key));
  };

  const applyPreset = (presetId: string) => {
    const preset = DISTRICT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setRatios({ ...preset.ratios });
    setDensity(preset.density);
  };

  const togglePolicy = (id: string) => {
    setPolicies((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  const handleSave = () => {
    rememberDistrictPreset(ratios, density);
    dispatchCommand({
      type: 'UPDATE_DISTRICT',
      districtId: district.id,
      targetRatios: ratios,
      density,
      freedom,
      policies,
    });
    closeDistrictPopover();
  };

  return (
    <div
      className={`fixed left-5 top-20 z-30 w-[332px] rounded-2xl border p-4 shadow-xl backdrop-blur-md transition-all ${glass}`}
    >
      {/* 头部：片区切换 + 暂停提示 + 删除 + 关闭 */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <select
            value={district.id}
            onChange={(e) => openDistrictPopover(e.target.value)}
            className="rounded-lg bg-black/5 px-2 py-1 text-sm font-semibold outline-none dark:bg-white/10"
          >
            {(snapshot?.districts ?? []).map((d) => (
              <option key={d.id} value={d.id} className="text-slate-900">
                {d.name}
              </option>
            ))}
          </select>
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600">
            已暂停
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              dispatchCommand({ type: 'DELETE_DISTRICT', districtId: district.id });
              closeDistrictPopover();
            }}
            className="rounded-full p-1 text-rose-500 opacity-70 hover:bg-rose-500/15 hover:opacity-100"
            title="删除整个片区"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={closeDistrictPopover}
            className="rounded-full p-1 opacity-55 hover:bg-black/5 hover:opacity-100"
            title="关闭并恢复运行"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 4 个一键快捷预设 */}
      <div className="mt-3 grid grid-cols-2 gap-1.5">
        {DISTRICT_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => applyPreset(p.id)}
            className="rounded-xl border border-current/12 px-2.5 py-1.5 text-left transition hover:border-sky-500/50 hover:bg-sky-500/5"
          >
            <div className="text-xs font-medium">{p.label}</div>
            <div className="whitespace-normal text-[10px] leading-snug opacity-55">{p.desc}</div>
          </button>
        ))}
      </div>

      {/* 功能大类多选框 + 联动归一化占比滑块 */}
      <div className="mt-3.5 space-y-2">
        <div className="flex items-center justify-between text-[11px] opacity-60">
          <span>初始功能种子（总和自动归一化 100%）</span>
          <span>实际占比对比</span>
        </div>
        {ZONE_LABELS.map(({ key, label }) => {
          const valPct = Math.round(ratios[key] * 100);
          const actualPct = Math.round(district.actualRatios[key] * 100);
          const checked = valPct > 0;
          const color = PALETTE.zoneUiColors[key];

          return (
            <div key={key} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => toggleCategory(key)}
                className="flex w-20 shrink-0 items-center gap-1.5 text-left text-xs"
              >
                <span
                  className="flex h-4 w-4 items-center justify-center rounded border transition"
                  style={{
                    borderColor: checked ? color : 'rgba(148,163,184,0.5)',
                    backgroundColor: checked ? color : 'transparent',
                  }}
                >
                  {checked && <Check className="h-2.5 w-2.5 text-white" />}
                </span>
                <span className={checked ? 'font-medium' : 'opacity-50'}>{label}</span>
              </button>

              <input
                type="range"
                min={0}
                max={100}
                value={valPct}
                disabled={!checked}
                onChange={(e) => handleSlider(key, Number(e.target.value))}
                className="utopia-slider flex-1 disabled:opacity-25"
                style={{
                  color,
                  background: `linear-gradient(90deg, ${color} ${valPct}%, rgba(148,163,184,0.22) ${valPct}%)`,
                }}
              />

              <div className="w-14 shrink-0 text-right text-[11px] tabular-nums">
                <span className="font-semibold">{valPct}%</span>
                <span className="ml-1 opacity-45">({actualPct}%)</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* 初始密度开关 + 实时密度适宜度轻提示（纯函数派生，绝不强制拦截玩家选择） */}
      {(() => {
        const [cx, cz] = district.center;
        const hasTransit = Boolean(
          snapshot?.transitLines.some(
            (l) =>
              l.stations.length >= 2 &&
              l.stations.some(
                (st) =>
                  Math.hypot(st.x - cx, st.z - cz) <=
                  (l.mode === 'metro' ? BALANCE.sim.walkAccessRadiusMetro : BALANCE.sim.walkAccessRadiusBus),
              ),
          ),
        );
        let isHighHill = false;
        if (snapshot) {
          const [gx, gz] = worldToGrid(cx, cz, snapshot.mapSize);
          if (gx >= 0 && gx < snapshot.mapSize && gz >= 0 && gz < snapshot.mapSize) {
            isHighHill = snapshot.terrain.elevation[gz * snapshot.mapSize + gx] >= 0.8;
          }
        }
        const suitability = evaluateDensitySuitability({
          selectedDensity: density,
          avgPrice: district.avgPrice,
          hasTransit,
          isHighHill,
          cityPopulation: snapshot?.stats.population ?? 0,
          cityJobs: snapshot?.stats.jobs ?? 0,
          isHeightLimited: policies.includes('height_limit'),
        });
        const badgeCls =
          suitability.tone === 'positive'
            ? isDark
              ? 'bg-emerald-400/14 text-emerald-300'
              : 'bg-[#E6F0EA] text-[#3B7358]'
            : suitability.tone === 'warn'
              ? isDark
                ? 'bg-amber-400/14 text-amber-300'
                : 'bg-[#F6EFE2] text-[#9A6B2F]'
              : isDark
                ? 'bg-white/10 text-slate-200'
                : 'bg-stone-900/[0.06] text-slate-700';

        return (
          <div className={`mt-3.5 rounded-xl px-3 py-2 ${isDark ? 'bg-white/5' : 'bg-stone-900/[0.035]'}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs opacity-75">初始密度种子</span>
              <div className="flex gap-1">
                {(['low', 'high'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDensity(d)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      density === d
                        ? isDark
                          ? 'bg-slate-700 text-white'
                          : 'bg-slate-900 text-white'
                        : 'opacity-65 hover:opacity-100'
                    }`}
                  >
                    {d === 'low' ? '低密度' : '高密度'}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-2 flex items-start gap-1.5 border-t border-current/8 pt-1.5 text-[10px] leading-relaxed">
              <span className={`mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-medium leading-none ${badgeCls}`}>
                {suitability.badge}
              </span>
              <span className="opacity-70">{suitability.reason}</span>
            </div>
          </div>
        );
      })()}

      {/* 折叠区：更多调控 ▾ */}
      <div className="mt-2.5">
        <button
          type="button"
          onClick={() => setShowMore((v) => !v)}
          className="flex w-full items-center justify-between rounded-lg px-1 py-1 text-xs font-medium opacity-70 hover:opacity-100"
        >
          <span>更多调控（演化自由度 · 片区政策）</span>
          {showMore ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showMore && (
          <div className="mt-2 space-y-2.5 border-t border-current/10 pt-2.5">
            <div>
              <div className="mb-1 text-[11px] opacity-60">演化自由度</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'free', label: '自由生长' },
                    { id: 'bounded', label: '微调 ±20%' },
                    { id: 'locked', label: '严格锁定' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFreedom(item.id)}
                    className={`rounded-lg py-1 text-[11px] font-medium transition ${
                      freedom === item.id
                        ? 'bg-teal-600 text-white'
                        : 'bg-black/5 opacity-75 hover:opacity-100 dark:bg-white/8'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 text-[11px] opacity-60">片区定向政策</div>
              <div className="flex flex-wrap gap-1.5">
                {DISTRICT_POLICY_OPTIONS.map((pol) => {
                  const on = policies.includes(pol.id);
                  return (
                    <button
                      key={pol.id}
                      type="button"
                      onClick={() => togglePolicy(pol.id)}
                      title={pol.hint}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                        on
                          ? 'border-teal-600 bg-teal-600/15 font-medium text-teal-700 dark:text-teal-300'
                          : 'border-current/15 opacity-70 hover:opacity-100'
                      }`}
                    >
                      {pol.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 应用并继续运行按钮 */}
      <button
        type="button"
        onClick={handleSave}
        className="mt-3.5 w-full rounded-xl bg-slate-900 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
      >
        应用配置并继续生长
      </button>
    </div>
  );
}
