import type { LevelConfig, LevelId, LevelThemeConfig } from './types.ts';

function norm3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

/**
 * Approved golden-hour morning palette matching baseline src/main.ts & src/postprocess.ts
 * so Cinema Mode and Level 1 ("Sunlit Bakery Boulevard") preserve the hero look identically.
 */
export const MORNING_THEME: LevelThemeConfig = {
  id: 'bakery-morning',
  sunColor: '#FFBA60',
  sunIntensity: 3.45,
  fillColor: '#8EB5EE',
  fillIntensity: 0.14,
  fogColor: '#EFCAA2',
  fogDensity: 0.0108,
  envIntensity: 0.42,
  exposure: 0.94,
  skyTint: [1.0, 1.0, 1.0],
  sunBeamTint: [1.0, 1.0, 1.0],
  coolShadow: [0.84, 0.93, 1.15],
  warmHighlight: [1.08, 1.0, 0.9],
  bloomStrength: 0.34,
  lanternBoost: 1.0,
  cobbleWetness: 0.0,
  rainStrength: 0.0,
  musicTheme: 'morning',
  // Exact baseline SUN_DIRECTION from src/street.ts: (-0.22, 0.39, 0.89).normalize()
  sunDirection: norm3(-0.22, 0.39, 0.89),
  rimTint: [1.0, 0.82, 0.52],
  rimStrength: 1.0,
  heroRimStrength: 1.0,
  districtIndex: 0,
  surfaceTraction: 1.0
};

export const SUNSET_THEME: LevelThemeConfig = {
  id: 'sunset-market',
  sunColor: '#FF7A38',
  sunIntensity: 2.95,
  fillColor: '#9C7ED8',
  fillIntensity: 0.24,
  fogColor: '#D98566',
  fogDensity: 0.0118,
  envIntensity: 0.38,
  exposure: 0.92,
  skyTint: [1.18, 0.76, 0.62],
  sunBeamTint: [1.25, 0.72, 0.44],
  coolShadow: [0.88, 0.76, 1.16],
  warmHighlight: [1.18, 0.94, 0.78],
  bloomStrength: 0.36,
  lanternBoost: 2.4,
  cobbleWetness: 0.16,
  rainStrength: 0.0,
  musicTheme: 'sunset',
  sunDirection: norm3(0.32, 0.24, 0.91),
  rimTint: [1.0, 0.58, 0.3],
  rimStrength: 0.9,
  heroRimStrength: 0.9,
  districtIndex: 1,
  surfaceTraction: 1.0
};

export const RAINY_THEME: LevelThemeConfig = {
  id: 'rainy-twilight',
  sunColor: '#9AC0FF',
  sunIntensity: 1.85,
  fillColor: '#6D92E0',
  fillIntensity: 0.32,
  fogColor: '#3C507A',
  fogDensity: 0.0132,
  envIntensity: 0.3,
  exposure: 1.04,
  skyTint: [0.34, 0.44, 0.76],
  sunBeamTint: [0.55, 0.7, 1.0],
  coolShadow: [0.7, 0.84, 1.24],
  warmHighlight: [1.12, 1.02, 0.88],
  bloomStrength: 0.36,
  lanternBoost: 4.2,
  cobbleWetness: 0.88,
  rainStrength: 1.0,
  musicTheme: 'rainy',
  sunDirection: norm3(-0.14, 0.62, 0.77),
  rimTint: [0.58, 0.78, 1.0],
  rimStrength: 0.35,
  heroRimStrength: 0.95,
  districtIndex: 2,
  surfaceTraction: 0.85
};

export const CARNIVAL_THEME: LevelThemeConfig = {
  id: 'carnival-night',
  sunColor: '#9EB8F8',
  sunIntensity: 1.55,
  fillColor: '#849CE8',
  fillIntensity: 0.28,
  fogColor: '#212B4E',
  fogDensity: 0.0124,
  envIntensity: 0.26,
  exposure: 1.08,
  skyTint: [0.22, 0.28, 0.56],
  sunBeamTint: [0.45, 0.56, 0.96],
  coolShadow: [0.68, 0.78, 1.26],
  warmHighlight: [1.2, 1.04, 0.82],
  bloomStrength: 0.38,
  lanternBoost: 5.0,
  cobbleWetness: 0.35,
  rainStrength: 0.0,
  musicTheme: 'carnival',
  sunDirection: norm3(0.18, 0.56, 0.81),
  rimTint: [0.78, 0.82, 1.0],
  rimStrength: 0.45,
  heroRimStrength: 1.05,
  districtIndex: 3,
  surfaceTraction: 1.0
};

export const CAMPAIGN_LEVELS: readonly LevelConfig[] = [
  {
    id: 'bakery-morning',
    index: 0,
    name: 'Sunlit Bakery Boulevard',
    subtitle: 'Golden cobblestones, sleepy cats & coastal gulls',
    badge: 'STAGE 1',
    goalDistance: 360,
    startSpeed: 5.8,
    maxSpeed: 11.4,
    starThresholds: [0, 42000, 62000],
    clearCoinBonus: 180,
    hasBoss: false,
    enabledEnemies: ['cat', 'gull'],
    theme: MORNING_THEME,
    medalTitle: 'Morning Maestro',
    medalDesc: 'Land 4 aerial tricks or sky hoops',
    medalTarget: 4
  },
  {
    id: 'sunset-market',
    index: 1,
    name: 'Sunset Canal Market',
    subtitle: 'Amber awnings, Vespa toads & runaway Gouda wheels',
    badge: 'STAGE 2',
    goalDistance: 480,
    startSpeed: 6.6,
    maxSpeed: 13.0,
    starThresholds: [0, 56000, 84000],
    clearCoinBonus: 280,
    hasBoss: false,
    enabledEnemies: ['cat', 'gull', 'scooter', 'cheese'],
    theme: SUNSET_THEME,
    medalTitle: 'Canal Carver',
    medalDesc: 'Chain 4 carve snaps, drafts, or overtakes',
    medalTarget: 4
  },
  {
    id: 'rainy-twilight',
    index: 2,
    name: 'Rainy Lantern Twilight',
    subtitle: 'Mirror-wet stones, glowing lamps & market hounds',
    badge: 'STAGE 3',
    goalDistance: 600,
    startSpeed: 7.2,
    maxSpeed: 14.0,
    starThresholds: [0, 46000, 66000],
    clearCoinBonus: 420,
    hasBoss: false,
    enabledEnemies: ['gull', 'scooter', 'cheese', 'dog'],
    theme: RAINY_THEME,
    medalTitle: 'Dry Wheels',
    medalDesc: 'Earn 6 skims, hops, carves, or bell counters',
    medalTarget: 6
  },
  {
    id: 'carnival-night',
    index: 3,
    name: 'Starlight Carnival Finale',
    subtitle: "Beat Baron Bullfrog's Steam-Cart Express to the arch!",
    badge: 'FINALE',
    goalDistance: 720,
    startSpeed: 7.8,
    maxSpeed: 15.0,
    starThresholds: [0, 64000, 98000],
    clearCoinBonus: 650,
    hasBoss: true,
    enabledEnemies: ['cat', 'gull', 'scooter', 'cheese', 'dog'],
    theme: CARNIVAL_THEME,
    medalTitle: 'Baron Breaker',
    medalDesc: 'Defeat Baron Bullfrog before overtime',
    medalTarget: 3
  }
];

export const ENDLESS_LEVEL: LevelConfig = {
  id: 'endless',
  index: 4,
  name: 'Endless Grand Tour',
  subtitle: 'All four districts blend seamlessly — ride forever!',
  badge: 'ENDLESS',
  goalDistance: 0,
  startSpeed: 6.2,
  maxSpeed: 15.4,
  starThresholds: [0, 42000, 76000],
  clearCoinBonus: 0,
  hasBoss: false,
  enabledEnemies: ['cat', 'gull', 'scooter', 'cheese', 'dog'],
  theme: MORNING_THEME,
  medalTitle: 'Grand Tourist',
  medalDesc: 'Complete a full 1,400m four-district tour',
  medalTarget: 1400
};

export const ALL_LEVELS: readonly LevelConfig[] = [...CAMPAIGN_LEVELS, ENDLESS_LEVEL];

/** Ordered district cycle used by Endless mode theme blending every 350m. */
export const ENDLESS_THEME_CYCLE: readonly LevelThemeConfig[] = [
  MORNING_THEME,
  SUNSET_THEME,
  RAINY_THEME,
  CARNIVAL_THEME
];

export const ENDLESS_THEME_PERIOD = 350.0;

export function getLevelById(id: LevelId): LevelConfig {
  for (let i = 0; i < ALL_LEVELS.length; i++) {
    if (ALL_LEVELS[i].id === id) return ALL_LEVELS[i];
  }
  return CAMPAIGN_LEVELS[0];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean.padEnd(6, '0').slice(0, 6);
  const n = Number.parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Pre-cached hex -> RGB tuple map + per-theme RGB cache for zero-alloc Endless blending
const _hexRgbCache = new Map<string, readonly [number, number, number]>();

function getCachedRgb(hex: string): readonly [number, number, number] {
  let cached = _hexRgbCache.get(hex);
  if (!cached) {
    cached = parseHexRgb(hex);
    _hexRgbCache.set(hex, cached);
  }
  return cached;
}

interface CachedThemeRgb {
  sunHex: string;
  sun: readonly [number, number, number];
  fillHex: string;
  fill: readonly [number, number, number];
  fogHex: string;
  fog: readonly [number, number, number];
}

const _themeRgbCache = new WeakMap<LevelThemeConfig, CachedThemeRgb>();

function getThemeRgb(theme: LevelThemeConfig): CachedThemeRgb {
  let entry = _themeRgbCache.get(theme);
  if (!entry) {
    entry = {
      sunHex: theme.sunColor,
      sun: getCachedRgb(theme.sunColor),
      fillHex: theme.fillColor,
      fill: getCachedRgb(theme.fillColor),
      fogHex: theme.fogColor,
      fog: getCachedRgb(theme.fogColor)
    };
    _themeRgbCache.set(theme, entry);
  } else {
    if (entry.sunHex !== theme.sunColor) {
      entry.sunHex = theme.sunColor;
      entry.sun = getCachedRgb(theme.sunColor);
    }
    if (entry.fillHex !== theme.fillColor) {
      entry.fillHex = theme.fillColor;
      entry.fill = getCachedRgb(theme.fillColor);
    }
    if (entry.fogHex !== theme.fogColor) {
      entry.fogHex = theme.fogColor;
      entry.fog = getCachedRgb(theme.fogColor);
    }
  }
  return entry;
}

// Pre-warm cache for built-in themes
getThemeRgb(MORNING_THEME);
getThemeRgb(SUNSET_THEME);
getThemeRgb(RAINY_THEME);
getThemeRgb(CARNIVAL_THEME);

const HEX_BYTE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0')
);

interface BlendTargetCache {
  sunKey: number;
  sunHex: string;
  fillKey: number;
  fillHex: string;
  fogKey: number;
  fogHex: string;
}

const _blendTargetCache = new WeakMap<LevelThemeConfig, BlendTargetCache>();

function getBlendCache(target: LevelThemeConfig): BlendTargetCache {
  let cache = _blendTargetCache.get(target);
  if (!cache) {
    cache = {
      sunKey: -1,
      sunHex: target.sunColor,
      fillKey: -1,
      fillHex: target.fillColor,
      fogKey: -1,
      fogHex: target.fogColor
    };
    _blendTargetCache.set(target, cache);
  }
  return cache;
}

function packRgb(r: number, g: number, b: number): number {
  const cr = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
  const cg = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
  const cb = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
  return (cr << 16) | (cg << 8) | cb;
}

function formatPackedHex(key: number): string {
  return '#' + HEX_BYTE[(key >> 16) & 255] + HEX_BYTE[(key >> 8) & 255] + HEX_BYTE[key & 255];
}

function lerpCachedColor(
  rgbA: readonly [number, number, number],
  rgbB: readonly [number, number, number],
  t: number,
  prevKey: number,
  prevHex: string
): { key: number; hex: string } | null {
  const key = packRgb(
    lerpNum(rgbA[0], rgbB[0], t),
    lerpNum(rgbA[1], rgbB[1], t),
    lerpNum(rgbA[2], rgbB[2], t)
  );
  if (key === prevKey) return null;
  return { key, hex: formatPackedHex(key) };
}

function lerpVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: [number, number, number]
): void {
  out[0] = lerpNum(a[0], b[0], t);
  out[1] = lerpNum(a[1], b[1], t);
  out[2] = lerpNum(a[2], b[2], t);
}

function lerpNormalizedVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: [number, number, number]
): void {
  const x = lerpNum(a[0], b[0], t);
  const y = lerpNum(a[1], b[1], t);
  const z = lerpNum(a[2], b[2], t);
  const len = Math.hypot(x, y, z) || 1;
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
}

export function cloneTheme(src: LevelThemeConfig): LevelThemeConfig {
  return {
    id: src.id,
    sunColor: src.sunColor,
    sunIntensity: src.sunIntensity,
    fillColor: src.fillColor,
    fillIntensity: src.fillIntensity,
    fogColor: src.fogColor,
    fogDensity: src.fogDensity,
    envIntensity: src.envIntensity,
    exposure: src.exposure,
    skyTint: [src.skyTint[0], src.skyTint[1], src.skyTint[2]],
    sunBeamTint: [src.sunBeamTint[0], src.sunBeamTint[1], src.sunBeamTint[2]],
    coolShadow: [src.coolShadow[0], src.coolShadow[1], src.coolShadow[2]],
    warmHighlight: [src.warmHighlight[0], src.warmHighlight[1], src.warmHighlight[2]],
    bloomStrength: src.bloomStrength,
    lanternBoost: src.lanternBoost,
    cobbleWetness: src.cobbleWetness,
    rainStrength: src.rainStrength,
    musicTheme: src.musicTheme,
    sunDirection: [src.sunDirection[0], src.sunDirection[1], src.sunDirection[2]],
    rimTint: [src.rimTint[0], src.rimTint[1], src.rimTint[2]],
    rimStrength: src.rimStrength,
    heroRimStrength: src.heroRimStrength,
    districtIndex: src.districtIndex,
    surfaceTraction: src.surfaceTraction
  };
}

/**
 * Smoothly interpolates two LevelThemeConfig presets.
 * Uses cached per-theme numeric RGB tuples and quantized hex caching so
 * Endless blending allocates zero hex strings on steady/unchanged frames.
 */
export function blendThemes(
  a: LevelThemeConfig,
  b: LevelThemeConfig,
  tRaw: number,
  target?: LevelThemeConfig
): LevelThemeConfig {
  const t = clamp01(tRaw);
  const out = target ?? cloneTheme(a);

  out.id = t < 0.5 ? a.id : b.id;

  if (t <= 0) {
    out.sunColor = a.sunColor;
    out.fillColor = a.fillColor;
    out.fogColor = a.fogColor;
  } else if (t >= 1) {
    out.sunColor = b.sunColor;
    out.fillColor = b.fillColor;
    out.fogColor = b.fogColor;
  } else {
    const rgbA = getThemeRgb(a);
    const rgbB = getThemeRgb(b);
    const cache = getBlendCache(out);

    const sunUpdate = lerpCachedColor(rgbA.sun, rgbB.sun, t, cache.sunKey, cache.sunHex);
    if (sunUpdate) {
      cache.sunKey = sunUpdate.key;
      cache.sunHex = sunUpdate.hex;
    }
    out.sunColor = cache.sunHex;

    const fillUpdate = lerpCachedColor(rgbA.fill, rgbB.fill, t, cache.fillKey, cache.fillHex);
    if (fillUpdate) {
      cache.fillKey = fillUpdate.key;
      cache.fillHex = fillUpdate.hex;
    }
    out.fillColor = cache.fillHex;

    const fogUpdate = lerpCachedColor(rgbA.fog, rgbB.fog, t, cache.fogKey, cache.fogHex);
    if (fogUpdate) {
      cache.fogKey = fogUpdate.key;
      cache.fogHex = fogUpdate.hex;
    }
    out.fogColor = cache.fogHex;
  }

  out.sunIntensity = lerpNum(a.sunIntensity, b.sunIntensity, t);
  out.fillIntensity = lerpNum(a.fillIntensity, b.fillIntensity, t);
  out.fogDensity = lerpNum(a.fogDensity, b.fogDensity, t);
  out.envIntensity = lerpNum(a.envIntensity, b.envIntensity, t);
  out.exposure = lerpNum(a.exposure, b.exposure, t);

  lerpVec3(a.skyTint, b.skyTint, t, out.skyTint);
  lerpVec3(a.sunBeamTint, b.sunBeamTint, t, out.sunBeamTint);
  lerpVec3(a.coolShadow, b.coolShadow, t, out.coolShadow);
  lerpVec3(a.warmHighlight, b.warmHighlight, t, out.warmHighlight);

  out.bloomStrength = lerpNum(a.bloomStrength, b.bloomStrength, t);
  out.lanternBoost = lerpNum(a.lanternBoost, b.lanternBoost, t);
  out.cobbleWetness = lerpNum(a.cobbleWetness, b.cobbleWetness, t);
  out.rainStrength = lerpNum(a.rainStrength, b.rainStrength, t);
  out.musicTheme = t < 0.5 ? a.musicTheme : b.musicTheme;

  lerpNormalizedVec3(a.sunDirection, b.sunDirection, t, out.sunDirection);
  lerpVec3(a.rimTint, b.rimTint, t, out.rimTint);
  out.rimStrength = lerpNum(a.rimStrength, b.rimStrength, t);
  out.heroRimStrength = lerpNum(a.heroRimStrength, b.heroRimStrength, t);
  out.districtIndex = t < 0.5 ? a.districtIndex : b.districtIndex;
  out.surfaceTraction = lerpNum(a.surfaceTraction, b.surfaceTraction, t);

  return out;
}

/** Expose hex helper for UI theme strips without duplicating color math. */
export function parseThemeHexRgb(hex: string): [number, number, number] {
  const rgb = getCachedRgb(hex);
  return [rgb[0], rgb[1], rgb[2]];
}
