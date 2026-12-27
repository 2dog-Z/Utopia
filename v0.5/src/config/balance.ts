import type {
  AtmospherePreset,
  BuildingArchetype,
  OverlayMode,
  ZoneCategory,
  ZoneRatioMap,
} from '../types/world';

/**
 * 单一数值配置中心（Single Source of Truth）
 * 所有视觉色板、光照、暂定地图缓冲与仿真平衡常量统一在此维护。
 */
export interface CityTierSpec {
  tier: 1 | 2 | 3 | 4;
  name: string;
  mapSize: number;
  unlockPop: number;
  unlockJobs: number;
}

export const CITY_TIERS: readonly CityTierSpec[] = [
  { tier: 1, name: '小镇', mapSize: 64, unlockPop: 0, unlockJobs: 0 },
  { tier: 2, name: '县城', mapSize: 96, unlockPop: 1800, unlockJobs: 1400 },
  { tier: 3, name: '城市', mapSize: 128, unlockPop: 4800, unlockJobs: 3800 },
  { tier: 4, name: '大都会', mapSize: 160, unlockPop: 10000, unlockJobs: 8000 },
] as const;

export function getCityTierForSize(mapSize: number): 1 | 2 | 3 | 4 {
  if (mapSize >= 160) return 4;
  if (mapSize >= 128) return 3;
  if (mapSize >= 96) return 2;
  return 1;
}

export const BALANCE = {
  map: {
    defaultSize: 64, // v0.1 演示核心区 64x64（v0.2 支持 128x128）
    edgeBufferCells: 4, // 暂定可配置边缘自然缓冲带
    cellSize: 1.0,
  },
  camera: {
    fov: 24, // 移轴微缩长焦感
    pitch2D: 0.025, // 近垂直俯视
    pitch3D: 0.82, // ~47° 2.5D 白模视角
    minDistance: 24,
    maxDistance: 135,
    defaultDistance: 78,
    transitionDurationMs: 650,
  },
  /** 仿真暂定平衡常量（供 v0.2+ 原型实测调优） */
  sim: {
    bprAlpha: 0.15,
    bprBeta: 4.0,
    vcWarningThreshold: 0.85,
    vcSevereThreshold: 1.05,
    emaFlowAlpha: 0.3,
    vacancyJobWeight: 0.5, // JobPower 中真实招聘空缺的折减权重 γ
    boundedDriftLimit: 0.2, // 小幅微调模式最大偏离 ±20%
    /** v0.3 多模态轨交与公交参数 */
    metroSpeed: 3.8, // 地下轨交独立路权高速
    busSpeed: 1.45, // 地面公交基础速度
    busLaneBonus: 1.35, // 公交专用道提速且豁免道路拥堵
    walkSpeed: 0.55,
    walkAccessRadiusMetro: 9.5, // 地铁步行接驳半径（世界单位）
    walkAccessRadiusBus: 7.5, // 公交步行接驳半径
    transferPenalty: 2.2, // 换乘广义时间惩罚
    metroVehicleCap: 240, // 单列地铁运力
    metroMaxVehicles: 10, // 单条地铁物理最大配车数
    busVehicleCap: 65, // 单辆公交运力
    busMaxVehicles: 14, // 单条公交最大配车数
    junctionCapacityMul: {
      standard: 1.0,
      roundabout: 1.22,
      interchange: 1.55,
    },
  },
  transitColors: {
    metro: ['#E05A47', '#0284C7', '#10B981', '#8B5CF6', '#F59E0B', '#EC4899'],
    bus: ['#0D9488', '#D97706', '#2563EB', '#65A30D', '#E11D48', '#7C3AED'],
  },
} as const;

export const PALETTE = {
  landBase: '#F4F1EA',
  hillStep1: '#EBE6DB',
  hillStep2: '#E1DACB',
  hillStep3: '#D5CEBC',
  waterShallow: '#CDE3E8',
  waterDeep: '#B4D4DD',
  greenery: '#DCE6D5',
  roadLocal: '#E5E2DA',
  roadArterial: '#FFFFFF',
  roadExpressway: '#FAF7F0',
  roadStroke: '#D4CFC4',
  trafficWarn: '#F2B866',
  trafficCongested: '#E06D5E',
  /** 4 类微色建筑白模 */
  buildings: {
    residential: '#FAF6F0', // 暖象牙白
    commercial: '#F8EFE2', // 微暖杏
    office: '#EDF2F7', // 冷月白
    industrial: '#E2E5E8', // 浅水泥灰
    vacant: '#D5D8DC', // 空置灰
  },
  /** UI 对应柔和区分色 */
  zoneUiColors: {
    residential: '#D99B66',
    commercial: '#E07A5F',
    office: '#4A89B8',
    industrial: '#7F8C99',
    greenery: '#6DA37A',
  } as Record<ZoneCategory, string>,
};

export interface AtmosphereConfig {
  label: string;
  bgHex: string;
  skyTopHex: string;
  skyMidHex: string;
  skyHorizonHex: string;
  fogHex: string;
  sunColor: string;
  sunIntensity: number;
  sunPosition: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  isDark: boolean;
  emissiveBoost: number;
  nightFactor: number;
  sunsetFactor: number;
  blueHourFactor: number;
}

export const ATMOSPHERE_CONFIGS: Record<AtmospherePreset, AtmosphereConfig> = {
  morning: {
    label: '晨光',
    bgHex: '#F2ECE4',
    skyTopHex: '#DCE8F2',
    skyMidHex: '#EDE9E4',
    skyHorizonHex: '#F5EBDC',
    fogHex: '#F2ECE4',
    sunColor: '#FFF0D8',
    sunIntensity: 1.2,
    sunPosition: [55, 42, 28],
    hemiSky: '#E8F1F8',
    hemiGround: '#DDD5C7',
    hemiIntensity: 0.85,
    isDark: false,
    emissiveBoost: 0.08,
    nightFactor: 0.0,
    sunsetFactor: 0.0,
    blueHourFactor: 0.0,
  },
  noon: {
    label: '正午',
    bgHex: '#EFECE6',
    skyTopHex: '#E5E9ED',
    skyMidHex: '#ECEAE5',
    skyHorizonHex: '#EFECE6',
    fogHex: '#EFECE6',
    sunColor: '#FFFFFF',
    sunIntensity: 1.3,
    sunPosition: [36, 72, 32],
    hemiSky: '#F5F7FA',
    hemiGround: '#E5E0D6',
    hemiIntensity: 0.9,
    isDark: false,
    emissiveBoost: 0.0,
    nightFactor: 0.0,
    sunsetFactor: 0.0,
    blueHourFactor: 0.0,
  },
  dusk: {
    label: '暖黄昏',
    bgHex: '#F0D7C2',
    skyTopHex: '#A7A6CE',
    skyMidHex: '#E4B7B8',
    skyHorizonHex: '#F9C08F',
    fogHex: '#EBC8B2',
    sunColor: '#FFAC66',
    sunIntensity: 1.42,
    sunPosition: [-62, 24, 38],
    hemiSky: '#CBB8DE',
    hemiGround: '#C99F8D',
    hemiIntensity: 0.84,
    isDark: false,
    emissiveBoost: 0.28,
    nightFactor: 0.1,
    sunsetFactor: 0.35,
    blueHourFactor: 0.0,
  },
  sunset: {
    label: '暮霞夕阳',
    bgHex: '#B86278',
    skyTopHex: '#353775',
    skyMidHex: '#B8547E',
    skyHorizonHex: '#FF814C',
    fogHex: '#C76C75',
    sunColor: '#FF6A38',
    sunIntensity: 2.05,
    sunPosition: [-82, 13, 36],
    hemiSky: '#755FB2',
    hemiGround: '#754458',
    hemiIntensity: 1.02,
    isDark: true,
    emissiveBoost: 0.65,
    nightFactor: 0.32,
    sunsetFactor: 1.0,
    blueHourFactor: 0.0,
  },
  blueHour: {
    label: '蓝调时刻',
    bgHex: '#1F366B',
    skyTopHex: '#122252',
    skyMidHex: '#223E7D',
    skyHorizonHex: '#5E538E',
    fogHex: '#253E75',
    sunColor: '#78A8F5',
    sunIntensity: 1.08,
    sunPosition: [-42, 30, 34],
    hemiSky: '#4B72CC',
    hemiGround: '#1D2F59',
    hemiIntensity: 1.28,
    isDark: true,
    emissiveBoost: 0.98,
    nightFactor: 0.72,
    sunsetFactor: 0.14,
    blueHourFactor: 1.0,
  },
  night: {
    label: '静谧夜景',
    bgHex: '#1E293B',
    skyTopHex: '#131C2E',
    skyMidHex: '#1B273C',
    skyHorizonHex: '#24334C',
    fogHex: '#1E293B',
    sunColor: '#B8D0F0',
    sunIntensity: 1.05,
    sunPosition: [32, 62, 28],
    hemiSky: '#567094',
    hemiGround: '#243247',
    hemiIntensity: 1.35,
    isDark: true,
    emissiveBoost: 1.1,
    nightFactor: 1.0,
    sunsetFactor: 0.0,
    blueHourFactor: 0.0,
  },
};

export interface DistrictPreset {
  id: string;
  label: string;
  desc: string;
  density: 'low' | 'high';
  ratios: ZoneRatioMap;
}

export const DISTRICT_PRESETS: DistrictPreset[] = [
  {
    id: 'living',
    label: '居住社区',
    desc: '住宅为主，伴生街角底商与绿地',
    density: 'low',
    ratios: { residential: 0.7, commercial: 0.15, office: 0.0, industrial: 0.0, greenery: 0.15 },
  },
  {
    id: 'tod',
    label: '活力商办 TOD',
    desc: '地铁上盖商办复合，峰谷互补',
    density: 'high',
    ratios: { residential: 0.2, commercial: 0.35, office: 0.4, industrial: 0.0, greenery: 0.05 },
  },
  {
    id: 'mixed',
    label: '产城融合新区',
    desc: '研发办公、轻工与居住均衡布局',
    density: 'high',
    ratios: { residential: 0.35, commercial: 0.15, office: 0.25, industrial: 0.15, greenery: 0.1 },
  },
  {
    id: 'industrial',
    label: '临港工业带',
    desc: '制造与物流集群，配套少量商业',
    density: 'low',
    ratios: { residential: 0.05, commercial: 0.1, office: 0.1, industrial: 0.7, greenery: 0.05 },
  },
];

export const DISTRICT_POLICY_OPTIONS = [
  { id: 'height_limit', label: '风貌限高保护', hint: '锁定低密风貌，防止自动升密' },
  { id: 'zero_heavy_industry', label: '无重工准入', hint: '禁止高污染基础工业入驻' },
  { id: 'night_economy', label: '夜间经济特区', hint: '商业客流提升，轻微增加夜间噪音' },
  { id: 'congestion_fee', label: '核心区拥堵费', hint: '减少私家车涌入，引导转向轨交' },
  { id: 'university_town', label: '大学城科教特区', hint: '加速高校升级，吸引研发与文创' },
  { id: 'tax_free_zone', label: '新区免税招商', hint: '短期减税吸引产业集聚' },
] as const;

export const OVERLAY_META: Record<
  OverlayMode,
  { label: string; lowLabel: string; highLabel: string; gradient: string }
> = {
  none: {
    label: '默认白模',
    lowLabel: '',
    highLabel: '',
    gradient: '',
  },
  traffic: {
    label: '交通压力',
    lowLabel: '畅通',
    highLabel: '饱和预警',
    gradient: 'linear-gradient(90deg, #9AC8B3 0%, #F2B866 55%, #E06D5E 100%)',
  },
  price: {
    label: '房价租金',
    lowLabel: '低洼 ¥1.8万',
    highLabel: '顶豪 ¥9.5万',
    gradient: 'linear-gradient(90deg, #B8D4E3 0%, #E9C46A 55%, #D96B52 100%)',
  },
  industry: {
    label: '产业生态',
    lowLabel: '居住/绿地',
    highLabel: '商办/高新',
    gradient: 'linear-gradient(90deg, #D99B66 0%, #6DA37A 35%, #4A89B8 70%, #7F8C99 100%)',
  },
  education: {
    label: '教育学区',
    lowLabel: '基础覆盖',
    highLabel: 'Lv.4 名校辐射',
    gradient: 'linear-gradient(90deg, #DDE6ED 0%, #7BA7CC 55%, #3B6E9C 100%)',
  },
  noise: {
    label: '环境噪音',
    lowLabel: '静谧宜居',
    highLabel: '主干道/工业噪',
    gradient: 'linear-gradient(90deg, #C7DEC8 0%, #E7C873 55%, #C96A63 100%)',
  },
};

export interface ArchetypeSpec {
  label: string;
  category: Exclude<ZoneCategory, 'greenery'>;
  slotWeight: number;
  baseW: number;
  baseD: number;
  minH: number;
  maxH: number;
  isHighDensity: boolean;
  isCompact: boolean;
}

/**
 * v0.4.1 标准化槽位权重与建筑原型规格表（UI 实际占比 & 后台 Deficit-First 共享同一口径）
 */
export const ARCHETYPE_SPECS: Record<BuildingArchetype, ArchetypeSpec> = {
  villa_coast: {
    label: '海滨低密别墅',
    category: 'residential',
    slotWeight: 1.0,
    baseW: 1.35,
    baseD: 1.25,
    minH: 1.15,
    maxH: 1.75,
    isHighDensity: false,
    isCompact: true,
  },
  villa_hill: {
    label: '山景低密别墅',
    category: 'residential',
    slotWeight: 1.0,
    baseW: 1.35,
    baseD: 1.25,
    minH: 1.15,
    maxH: 1.75,
    isHighDensity: false,
    isCompact: true,
  },
  suburb_house: {
    label: '低密庭院住宅',
    category: 'residential',
    slotWeight: 1.0,
    baseW: 1.35,
    baseD: 1.25,
    minH: 1.15,
    maxH: 1.75,
    isHighDensity: false,
    isCompact: true,
  },
  village: {
    label: '乡野民居',
    category: 'residential',
    slotWeight: 0.9,
    baseW: 1.25,
    baseD: 1.15,
    minH: 1.05,
    maxH: 1.55,
    isHighDensity: false,
    isCompact: true,
  },
  urban_village: {
    label: '紧凑城中村住宅',
    category: 'residential',
    slotWeight: 1.1,
    baseW: 1.25,
    baseD: 1.25,
    minH: 2.4,
    maxH: 3.6,
    isHighDensity: true,
    isCompact: true,
  },
  public_housing: {
    label: '平价紧凑公寓',
    category: 'residential',
    slotWeight: 1.3,
    baseW: 1.35,
    baseD: 1.35,
    minH: 3.1,
    maxH: 4.6,
    isHighDensity: true,
    isCompact: true,
  },
  mid_apt: {
    label: '中高层社区住宅',
    category: 'residential',
    slotWeight: 1.4,
    baseW: 1.4,
    baseD: 1.4,
    minH: 3.5,
    maxH: 5.5,
    isHighDensity: true,
    isCompact: false,
  },
  luxury_tower: {
    label: '高密品质塔楼',
    category: 'residential',
    slotWeight: 1.6,
    baseW: 1.45,
    baseD: 1.45,
    minH: 4.5,
    maxH: 6.9,
    isHighDensity: true,
    isCompact: false,
  },
  street_shop: {
    label: '街角商业小楼',
    category: 'commercial',
    slotWeight: 1.0,
    baseW: 1.45,
    baseD: 1.45,
    minH: 1.5,
    maxH: 2.3,
    isHighDensity: false,
    isCompact: true,
  },
  mall: {
    label: '商业综合体',
    category: 'commercial',
    slotWeight: 1.8,
    baseW: 2.0,
    baseD: 1.9,
    minH: 2.6,
    maxH: 4.1,
    isHighDensity: true,
    isCompact: false,
  },
  office_park: {
    label: '科创低密办公',
    category: 'office',
    slotWeight: 1.2,
    baseW: 1.55,
    baseD: 1.55,
    minH: 2.3,
    maxH: 3.5,
    isHighDensity: false,
    isCompact: true,
  },
  cbd_tower: {
    label: '商务摩天写字楼',
    category: 'office',
    slotWeight: 1.8,
    baseW: 1.6,
    baseD: 1.6,
    minH: 5.2,
    maxH: 9.2,
    isHighDensity: true,
    isCompact: false,
  },
  factory_urban: {
    label: '紧凑都市工坊',
    category: 'industrial',
    slotWeight: 1.3,
    baseW: 1.6,
    baseD: 1.4,
    minH: 1.9,
    maxH: 2.7,
    isHighDensity: false,
    isCompact: true,
  },
  factory_light: {
    label: '轻工制造厂房',
    category: 'industrial',
    slotWeight: 1.8,
    baseW: 2.25,
    baseD: 1.8,
    minH: 1.75,
    maxH: 2.55,
    isHighDensity: false,
    isCompact: false,
  },
  factory_heavy: {
    label: '基础重工车间',
    category: 'industrial',
    slotWeight: 2.2,
    baseW: 2.4,
    baseD: 1.9,
    minH: 1.9,
    maxH: 2.8,
    isHighDensity: false,
    isCompact: false,
  },
  university: {
    label: '科教园区楼宇',
    category: 'office',
    slotWeight: 1.6,
    baseW: 1.9,
    baseD: 1.7,
    minH: 2.4,
    maxH: 3.6,
    isHighDensity: false,
    isCompact: false,
  },
};
