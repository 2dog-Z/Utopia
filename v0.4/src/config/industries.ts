import type { DensityLevel, IndustryId, ZoneCategory } from '../types/world';
import type { SeededPRNG } from '../sim/prng';

export type IndustryAffinity =
  | 'transit'
  | 'waterfront'
  | 'hill'
  | 'high_price'
  | 'low_price'
  | 'high_edu'
  | 'night_economy'
  | 'clean'
  | 'heavy';

export interface IndustrySpec {
  id: IndustryId;
  label: string;
  category: Exclude<ZoneCategory, 'residential' | 'greenery'>;
  affinities: readonly IndustryAffinity[];
  wageMultiplier: number;
  noiseLevel: number;
  tagline: string;
}

/**
 * v0.4.2 18 类细分产业参数配置表（工 6 / 办 6 / 商 6）：
 * 采用轻量数据驱动 + 亲和度标签设计，无需 18 套独立重型仿真类。
 */
export const INDUSTRY_SPECS: Record<IndustryId, IndustrySpec> = {
  // ===== 工业 6 类 =====
  high_tech_it: {
    id: 'high_tech_it',
    label: '高新 IT 制造',
    category: 'industrial',
    affinities: ['high_edu', 'transit', 'clean'],
    wageMultiplier: 1.38,
    noiseLevel: 0.25,
    tagline: '精密芯片与智能终端制造，偏好科教与轨交便利区',
  },
  biotech: {
    id: 'biotech',
    label: '生物医药',
    category: 'industrial',
    affinities: ['high_edu', 'clean', 'hill'],
    wageMultiplier: 1.35,
    noiseLevel: 0.2,
    tagline: '医药研发与洁净生产基地，看重环境品质与学区人才',
  },
  precision_machinery: {
    id: 'precision_machinery',
    label: '精密机械',
    category: 'industrial',
    affinities: ['clean', 'transit'],
    wageMultiplier: 1.18,
    noiseLevel: 0.45,
    tagline: '数控机床与自动化装备制造，稳健支撑城市实体就业',
  },
  clean_energy: {
    id: 'clean_energy',
    label: '新能源装备',
    category: 'industrial',
    affinities: ['clean', 'waterfront', 'low_price'],
    wageMultiplier: 1.22,
    noiseLevel: 0.35,
    tagline: '储能与绿色能源设备组装，兼具低碳与高成长性',
  },
  basic_mfg: {
    id: 'basic_mfg',
    label: '基础轻工制造',
    category: 'industrial',
    affinities: ['low_price', 'heavy'],
    wageMultiplier: 0.92,
    noiseLevel: 0.72,
    tagline: '纺织、食品与日用品加工，对低地租与大路网敏感',
  },
  logistics: {
    id: 'logistics',
    label: '智能物流仓储',
    category: 'industrial',
    affinities: ['low_price', 'heavy'],
    wageMultiplier: 0.95,
    noiseLevel: 0.65,
    tagline: '城市分拨与货运仓储枢纽，支撑全城商贸高效流转',
  },

  // ===== 办公 6 类 =====
  finance: {
    id: 'finance',
    label: '金融服务',
    category: 'office',
    affinities: ['transit', 'high_price', 'waterfront'],
    wageMultiplier: 1.48,
    noiseLevel: 0.15,
    tagline: '银行、资管与金融科技集群，高度聚集于高密 TOD 核心',
  },
  software_rd: {
    id: 'software_rd',
    label: '软件与 AI 研发',
    category: 'office',
    affinities: ['high_edu', 'transit', 'clean'],
    wageMultiplier: 1.42,
    noiseLevel: 0.1,
    tagline: '互联网与算法研发团队，偏爱高校与现代科创园区',
  },
  creative_design: {
    id: 'creative_design',
    label: '文创与设计',
    category: 'office',
    affinities: ['waterfront', 'hill', 'night_economy'],
    wageMultiplier: 1.16,
    noiseLevel: 0.12,
    tagline: '建筑、视觉与数字内容工作室，钟爱临水与特色街区',
  },
  consulting: {
    id: 'consulting',
    label: '法律与专业咨询',
    category: 'office',
    affinities: ['transit', 'high_price'],
    wageMultiplier: 1.32,
    noiseLevel: 0.1,
    tagline: '律所、会计与企业顾问机构，伴生于商务与总部片区',
  },
  hq_corp: {
    id: 'hq_corp',
    label: '企业总部',
    category: 'office',
    affinities: ['transit', 'high_price', 'waterfront'],
    wageMultiplier: 1.4,
    noiseLevel: 0.15,
    tagline: '区域龙头企业行政与运营总部，强力拉动片区岗位价值',
  },
  research_inst: {
    id: 'research_inst',
    label: '科研院所',
    category: 'office',
    affinities: ['high_edu', 'hill', 'clean'],
    wageMultiplier: 1.28,
    noiseLevel: 0.08,
    tagline: '基础科学与工程实验室，静谧宜研且反哺高新产业',
  },

  // ===== 商业 6 类 =====
  luxury_retail: {
    id: 'luxury_retail',
    label: '高端品质商圈',
    category: 'commercial',
    affinities: ['high_price', 'transit', 'waterfront'],
    wageMultiplier: 1.28,
    noiseLevel: 0.25,
    tagline: '精品百货与品牌旗舰集合，兴盛于高房价与轨交枢纽旁',
  },
  specialty_dining: {
    id: 'specialty_dining',
    label: '特色餐饮美食',
    category: 'commercial',
    affinities: ['transit', 'night_economy', 'waterfront'],
    wageMultiplier: 1.04,
    noiseLevel: 0.32,
    tagline: '口碑餐馆与精品咖啡烘焙，为社区与白领提供烟火活力',
  },
  trendy_culture: {
    id: 'trendy_culture',
    label: '潮流文创街区',
    category: 'commercial',
    affinities: ['high_edu', 'waterfront', 'night_economy'],
    wageMultiplier: 1.12,
    noiseLevel: 0.28,
    tagline: '独立书店、买手店与艺术展演空间，深受青年群体喜爱',
  },
  daily_retail: {
    id: 'daily_retail',
    label: '社区便民零售',
    category: 'commercial',
    affinities: ['low_price', 'clean'],
    wageMultiplier: 0.94,
    noiseLevel: 0.18,
    tagline: '生鲜超市、药房与便民生活馆，每个居住社区的日常底盘',
  },
  tourism_hotel: {
    id: 'tourism_hotel',
    label: '滨水文旅酒店',
    category: 'commercial',
    affinities: ['waterfront', 'hill', 'high_price'],
    wageMultiplier: 1.18,
    noiseLevel: 0.2,
    tagline: '精品度假酒店与观景民宿，依托海岸、江景与山色生长',
  },
  night_market: {
    id: 'night_market',
    label: '夜间经济街区',
    category: 'commercial',
    affinities: ['night_economy', 'low_price', 'transit'],
    wageMultiplier: 1.02,
    noiseLevel: 0.48,
    tagline: '深夜食堂、小酒馆与城市夜市，越夜越具烟火魅力',
  },
};

const INDUSTRIES_BY_CATEGORY: Record<Exclude<ZoneCategory, 'residential' | 'greenery'>, IndustrySpec[]> = {
  industrial: Object.values(INDUSTRY_SPECS).filter((s) => s.category === 'industrial'),
  office: Object.values(INDUSTRY_SPECS).filter((s) => s.category === 'office'),
  commercial: Object.values(INDUSTRY_SPECS).filter((s) => s.category === 'commercial'),
};

export interface DistrictIndustryContext {
  avgPrice: number;
  nearWater: boolean;
  nearHill: boolean;
  hasMetro: boolean;
  hasBus: boolean;
  hasAutoSchool: boolean;
  isHighDensity: boolean;
  policies: readonly string[];
}

/**
 * 基于区位条件与政策亲和度的 Softmax 行业自动适配采样（T = 0.75）
 */
export function pickIndustryForDistrict(
  category: Exclude<ZoneCategory, 'residential' | 'greenery'>,
  ctx: DistrictIndustryContext,
  rng: SeededPRNG,
): IndustryId {
  const candidates = INDUSTRIES_BY_CATEGORY[category].filter((spec) => {
    // 政策「无重工准入」严格过滤重噪基础工业
    if (ctx.policies.includes('zero_heavy_industry') && spec.affinities.includes('heavy')) {
      return false;
    }
    return true;
  });
  const pool = candidates.length > 0 ? candidates : INDUSTRIES_BY_CATEGORY[category];

  const temp = 0.75;
  const scores = pool.map((spec) => {
    let score = 0.6;
    for (const tag of spec.affinities) {
      if (tag === 'transit') score += ctx.hasMetro ? 1.15 : ctx.hasBus ? 0.55 : 0;
      else if (tag === 'waterfront' && ctx.nearWater) score += 0.95;
      else if (tag === 'hill' && ctx.nearHill) score += 0.9;
      else if (tag === 'high_price' && ctx.avgPrice >= 5.2) score += 1.05;
      else if (tag === 'low_price' && ctx.avgPrice <= 3.8) score += 0.95;
      else if (tag === 'high_edu') {
        if (ctx.policies.includes('university_town')) score += 1.3;
        else if (ctx.hasAutoSchool) score += 0.6;
      } else if (tag === 'night_economy' && ctx.policies.includes('night_economy')) {
        score += 1.45;
      } else if (tag === 'clean' && (ctx.isHighDensity || ctx.policies.includes('zero_heavy_industry'))) {
        score += 0.75;
      } else if (tag === 'heavy' && !ctx.isHighDensity) {
        score += 0.5;
      }
    }
    if (ctx.isHighDensity && (spec.id === 'finance' || spec.id === 'hq_corp' || spec.id === 'luxury_retail')) {
      score += 0.55;
    }
    return Math.exp(score / temp);
  });

  const total = scores.reduce((a, b) => a + b, 0);
  let u = rng.next() * total;
  for (let i = 0; i < pool.length; i++) {
    u -= scores[i];
    if (u <= 0) return pool[i].id;
  }
  return pool[pool.length - 1].id;
}

export interface DensitySuitabilityResult {
  recommended: DensityLevel | 'either';
  badge: string;
  reason: string;
  tone: 'positive' | 'neutral' | 'warn';
}

/**
 * 零副作用共享纯函数：根据片区均价、地形海拔、轨交接入与全城供需，给出温和的密度适宜度提示（不强制拦截玩家）
 */
export function evaluateDensitySuitability(params: {
  selectedDensity: DensityLevel;
  avgPrice: number;
  hasTransit: boolean;
  isHighHill: boolean;
  cityPopulation: number;
  cityJobs: number;
  isHeightLimited: boolean;
}): DensitySuitabilityResult {
  const { selectedDensity, avgPrice, hasTransit, isHighHill, cityPopulation, cityJobs, isHeightLimited } = params;

  if (isHeightLimited) {
    return {
      recommended: 'low',
      badge: '风貌限高',
      reason: '已启用风貌限高保护，该片区将保持低密天际线，不会自动升密',
      tone: 'neutral',
    };
  }

  if (isHighHill) {
    return {
      recommended: 'low',
      badge: '建议低密',
      reason: '片区位于高海拔山丘台地，天然更适合低密山景别墅与静谧院落',
      tone: selectedDensity === 'high' ? 'warn' : 'positive',
    };
  }

  let highScore = 0;
  if (hasTransit) highScore += 2;
  if (avgPrice >= 5.0) highScore += 2;
  else if (avgPrice >= 3.6) highScore += 1;
  if (cityPopulation >= 800 || cityJobs >= 800) highScore += 1;

  if (highScore >= 3) {
    return {
      recommended: 'high',
      badge: '适宜高密',
      reason: hasTransit
        ? '周边轨交与需求支撑强劲，适合发展高密 TOD 或品质社区'
        : '片区地价与全城需求旺盛，高密度开发能充分发挥土地价值',
      tone: selectedDensity === 'high' ? 'positive' : 'neutral',
    };
  }

  if (highScore <= 1) {
    return {
      recommended: 'low',
      badge: '建议低密',
      reason:
        selectedDensity === 'high'
          ? '当前周边就业与轨交尚浅，强行高密开发初期易偏空置或自然分化为平价公寓'
          : '当前适合以低密宜居社区或轻工起步，待轨交与人口成熟后再自然升密',
      tone: selectedDensity === 'high' ? 'warn' : 'positive',
    };
  }

  return {
    recommended: 'either',
    badge: '高低皆宜',
    reason: '周边支撑度均衡，低密疏朗风貌或高密混合开发均可平稳成长',
    tone: 'neutral',
  };
}
