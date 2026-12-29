import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  dot,
  max,
  mix,
  normalize,
  positionLocal,
  pow,
  smoothstep,
  vec3
} from 'three/tsl';
import { createBicycle } from './bike.ts';
import { createFrog } from './frog.ts';
import { createStreet, SUN_DIRECTION, TILE_LENGTH } from './street.ts';
import { CAMERA_FAR, CAMERA_NEAR, createCinematicCamera } from './camera.ts';
import { createCinematicPostPipeline, type QualityTier } from './postprocess.ts';
import { waitForHeroTextures } from './heroTextures.ts';
import { waitForStreetTextures } from './streetTextures.ts';
import {
  FPS,
  GEAR_RATIO,
  LOOP_DURATION,
  WHEEL_RADIUS,
  getBikeKinematics,
  getCameraCut,
  getFrogActionState,
  type BikeKinematics,
  type CameraCutId
} from './timeline.ts';
import { createGameEngine } from './game/state.ts';
import { createGameCamera } from './game/camera.ts';
import { createGameWorldProps } from './game/props.ts';
import { createEnemyVisuals } from './game/enemyMeshes.ts';
import { createDistrictDressing } from './game/districts.ts';
import { createGameAudio } from './game/audio.ts';
import { createGameUI } from './game/ui.ts';
import {
  CAMPAIGN_LEVELS,
  CARNIVAL_THEME,
  MORNING_THEME,
  RAINY_THEME,
  SUNSET_THEME
} from './game/levels.ts';
import {
  GAME_LANE_HALF_WIDTH,
  type BikePaintId,
  type BikeUpgradeKey,
  type EnemyKind,
  type GameCameraMode,
  type GameInput,
  type GameSnapshot,
  type GameStats,
  type LevelId,
  type LevelThemeConfig
} from './game/types.ts';

type AppMode = 'game' | 'cinema';

interface AppDiagnostics {
  threeRevision: string;
  backend: 'WebGPU' | 'WebGL2';
  quality: QualityTier;
  shadowMapSize: number;
  dustCount: number;
  usesGpuComputeDust: boolean;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  frameMeanMs: number;
  frameMedianMs: number;
  frameP95Ms: number;
  reducedMotion: boolean;
  postEnabled: boolean;
}

interface FrogGameDebugAPI {
  getSnapshot(): GameSnapshot;
  getStats(): GameStats;
  start(): void;
  pause(): void;
  resume(): void;
  restart(): void;
  retryFromBoss(): void;
  skipStageIntro(): void;
  setGarageFocus(part: BikeUpgradeKey | 'frame' | null): void;
  setAutoBoostAccessibility(enabled: boolean): void;
  stepFrame(dt: number, partialInput?: Partial<GameInput>): GameSnapshot;
  setMode(mode: AppMode): void;
  setCameraMode(mode: GameCameraMode): void;
  selectLevel(id: LevelId): void;
  openLevels(): void;
  openGarage(): void;
  buyUpgrade(key: BikeUpgradeKey): boolean;
  selectPaint(id: BikePaintId): boolean;
  grantCoins(n: number): void;
  unlockAllLevels(): void;
  spawnTestEnemy(kind: EnemyKind, offsetZ?: number, x?: number): void;
  jumpToBoss(): void;
  completeLevelNow(): void;
  triggerBell(): void;
  triggerJump(): void;
  triggerWave(): void;
  triggerBoost(): void;
  setSteer(axis: number): void;
}

declare global {
  interface Window {
    __frogApp?: {
      renderAt(t: number): void;
      renderAndPushFrame(t: number, postUrl: string): Promise<void>;
      setCameraOverride(cut: -1 | CameraCutId): void;
      setPostEnabled(enabled: boolean): void;
      setBloomEnabled(enabled: boolean): void;
      setExposure(val: number): void;
      getDiagnostics(): AppDiagnostics;
      dispose(): Promise<void>;
      ready: Promise<void>;
      duration: number;
      fps: number;
    };
    __frogGame?: FrogGameDebugAPI;
  }
}

interface DistrictPMREMSpec {
  ground: [number, number, number];
  horizon: [number, number, number];
  zenith: [number, number, number];
  sideWall: [number, number, number];
  sideStrength: number;
  sunDir: [number, number, number];
  sunGlow: [number, number, number];
  sunPower: number;
  horizonPow: number;
}

const DISTRICT_PMREM_SPECS: readonly [
  DistrictPMREMSpec,
  DistrictPMREMSpec,
  DistrictPMREMSpec,
  DistrictPMREMSpec
] = [
  // 0: Morning (EXACT Cinema Mode golden-hour baseline — 100% pixel-faithful!)
  {
    ground: [0.18, 0.12, 0.08],
    horizon: [0.92, 0.54, 0.25],
    zenith: [0.13, 0.32, 0.78],
    sideWall: [0.46, 0.29, 0.17],
    sideStrength: 0.36,
    sunDir: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
    sunGlow: [4.6, 2.8, 1.25],
    sunPower: 30.0,
    horizonPow: 0.48
  },
  // 1: Sunset Canal Market (burnt amber-terracotta dusk + violet zenith + warm ochre bounce)
  {
    ground: [0.22, 0.11, 0.08],
    horizon: [1.06, 0.44, 0.20],
    zenith: [0.20, 0.15, 0.44],
    sideWall: [0.54, 0.26, 0.16],
    sideStrength: 0.42,
    sunDir: SUNSET_THEME.sunDirection,
    sunGlow: [4.3, 1.85, 0.72],
    sunPower: 24.0,
    horizonPow: 0.46
  },
  // 2: Rainy Lantern Twilight (cobalt overcast dome + warm amber street-lamp corridor bounce)
  {
    ground: [0.09, 0.13, 0.21],
    horizon: [0.26, 0.36, 0.54],
    zenith: [0.09, 0.16, 0.36],
    sideWall: [0.64, 0.40, 0.18],
    sideStrength: 0.46,
    sunDir: RAINY_THEME.sunDirection,
    sunGlow: [1.35, 1.55, 2.05],
    sunPower: 18.0,
    horizonPow: 0.55
  },
  // 3: Starlight Carnival Finale (velvety midnight sky + warm festoon corridor glow + crisp moonlight)
  {
    ground: [0.08, 0.07, 0.13],
    horizon: [0.16, 0.18, 0.36],
    zenith: [0.04, 0.07, 0.20],
    sideWall: [0.76, 0.44, 0.17],
    sideStrength: 0.50,
    sunDir: CARNIVAL_THEME.sunDirection,
    sunGlow: [2.0, 2.2, 3.1],
    sunPower: 32.0,
    horizonPow: 0.52
  }
];

/** Prebake 4 procedural district PMREM environment maps once at load using pure TSL domes. */
function buildDistrictPMREMs(
  renderer: THREE.WebGPURenderer
): [THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget] {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envDomeGeo = new THREE.SphereGeometry(20, 24, 16);
  const targets: THREE.RenderTarget[] = [];

  for (let i = 0; i < DISTRICT_PMREM_SPECS.length; i++) {
    const spec = DISTRICT_PMREM_SPECS[i];
    const envScene = new THREE.Scene();
    const envDomeMat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
    const sunDirNode = vec3(spec.sunDir[0], spec.sunDir[1], spec.sunDir[2]);
    const groundNode = vec3(spec.ground[0], spec.ground[1], spec.ground[2]);
    const horizonNode = vec3(spec.horizon[0], spec.horizon[1], spec.horizon[2]);
    const zenithNode = vec3(spec.zenith[0], spec.zenith[1], spec.zenith[2]);
    const sideWallNode = vec3(spec.sideWall[0], spec.sideWall[1], spec.sideWall[2]);
    const sunGlowNode = vec3(spec.sunGlow[0], spec.sunGlow[1], spec.sunGlow[2]);

    envDomeMat.colorNode = Fn(() => {
      const d = normalize(positionLocal).toVar();
      const sky = mix(horizonNode, zenithNode, pow(clamp(d.y, 0.0, 1.0), spec.horizonPow));
      const col = mix(groundNode, sky, smoothstep(-0.12, 0.14, d.y)).toVar();
      const sideWall = abs(d.x).mul(abs(d.y).oneMinus());
      col.assign(mix(col, sideWallNode, sideWall.mul(spec.sideStrength)));
      const sd = max(dot(d, sunDirNode), 0.0);
      col.addAssign(sunGlowNode.mul(pow(sd, spec.sunPower)));
      return col;
    })();

    const envMesh = new THREE.Mesh(envDomeGeo, envDomeMat);
    envScene.add(envMesh);
    targets.push(pmrem.fromScene(envScene, 0.03));
    envDomeMat.dispose();
  }

  envDomeGeo.dispose();
  pmrem.dispose();
  return targets as [THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget];
}

/** Optional minimal collapsible look-dev drawer (lazy-created ONLY when ?hud=1 or H is pressed — zero DOM on ?t= / ?capture=1!). */
function createLookDevDrawer(opts: {
  backend: 'WebGPU' | 'WebGL2';
  quality: QualityTier;
  dustCount: number;
  usesGpuComputeDust: boolean;
  duration: number;
  initialOpen: boolean;
  initialExposure: number;
  onExposure: (val: number) => void;
  onBloom: (enabled: boolean) => void;
  onPost: (enabled: boolean) => void;
  onTogglePause: () => boolean;
  onScrub: (t: number) => void;
}) {
  const wrap = document.createElement('div');
  wrap.style.cssText = [
    'position:fixed',
    'top:12px',
    'right:12px',
    'z-index:30',
    'font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace',
    'color:#F7F3EA',
    'background:rgba(16,20,26,0.84)',
    'backdrop-filter:blur(8px)',
    'border:1px solid rgba(255,220,160,0.22)',
    'border-radius:10px',
    'padding:10px 12px',
    'width:264px',
    'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
    `display:${opts.initialOpen ? 'block' : 'none'}`
  ].join(';');

  wrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-weight:600;color:#FFCF86">
      <span>FROG-BIKE r${THREE.REVISION} · ${opts.backend}</span>
      <span style="opacity:.7;font-size:11px">[H]</span>
    </div>
    <div id="ld-stats" style="font-size:11px;opacity:.92;margin-bottom:8px;white-space:pre"></div>
    <label style="display:block;margin:6px 0 4px">Exposure <span id="ld-exp-val">${opts.initialExposure.toFixed(2)}</span>
      <input id="ld-exp" type="range" min="0.60" max="1.40" step="0.02" value="${opts.initialExposure}" style="width:100%" />
    </label>
    <label style="display:block;margin:6px 0 4px">Time <span id="ld-time-val">0.00s</span>
      <input id="ld-scrub" type="range" min="0" max="${opts.duration}" step="0.02" value="0" style="width:100%" />
    </label>
    <div style="display:flex;gap:10px;margin:6px 0">
      <label><input id="ld-post" type="checkbox" checked /> Post</label>
      <label><input id="ld-bloom" type="checkbox" checked /> Bloom</label>
      <button id="ld-play" style="margin-left:auto;background:#2C3644;color:#fff;border:1px solid rgba(255,255,255,0.2);border-radius:5px;padding:1px 8px;cursor:pointer">Pause</button>
    </div>
  `;
  document.body.appendChild(wrap);

  const statsEl = wrap.querySelector('#ld-stats') as HTMLDivElement;
  const expInput = wrap.querySelector('#ld-exp') as HTMLInputElement;
  const expVal = wrap.querySelector('#ld-exp-val') as HTMLSpanElement;
  const scrubInput = wrap.querySelector('#ld-scrub') as HTMLInputElement;
  const timeVal = wrap.querySelector('#ld-time-val') as HTMLSpanElement;
  const postCb = wrap.querySelector('#ld-post') as HTMLInputElement;
  const bloomCb = wrap.querySelector('#ld-bloom') as HTMLInputElement;
  const playBtn = wrap.querySelector('#ld-play') as HTMLButtonElement;

  expInput.addEventListener('input', () => {
    const v = parseFloat(expInput.value);
    expVal.textContent = v.toFixed(2);
    opts.onExposure(v);
  });
  scrubInput.addEventListener('input', () => {
    const t = parseFloat(scrubInput.value);
    timeVal.textContent = `${t.toFixed(2)}s`;
    opts.onScrub(t);
  });
  postCb.addEventListener('change', () => opts.onPost(postCb.checked));
  bloomCb.addEventListener('change', () => opts.onBloom(bloomCb.checked));
  playBtn.addEventListener('click', () => {
    const nowPaused = opts.onTogglePause();
    playBtn.textContent = nowPaused ? 'Play' : 'Pause';
  });

  let visible = opts.initialOpen;
  return {
    toggle() {
      visible = !visible;
      wrap.style.display = visible ? 'block' : 'none';
    },
    isVisible() {
      return visible;
    },
    update(
      t: number,
      meanMs: number,
      medianMs: number,
      p95Ms: number,
      drawCalls: number,
      shadowSize: number,
      paused: boolean
    ) {
      if (!visible) return;
      const fps = 1000 / Math.max(0.5, meanMs);
      statsEl.textContent =
        `Tier: ${opts.quality} (${shadowSize}px) | Dust: ${opts.usesGpuComputeDust ? opts.dustCount : 'fallback'}\n` +
        `FPS: ${fps.toFixed(1)} | Calls: ${drawCalls}\n` +
        `Mean: ${meanMs.toFixed(1)}ms | Med: ${medianMs.toFixed(1)}ms | p95: ${p95Ms.toFixed(1)}ms`;
      scrubInput.value = t.toFixed(2);
      timeVal.textContent = `${t.toFixed(2)}s`;
      playBtn.textContent = paused ? 'Play' : 'Pause';
    },
    dispose() {
      wrap.remove();
    }
  };
}

async function init(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const durParam = parseFloat(params.get('duration') || '');
  const activeDuration = Number.isFinite(durParam) && durParam >= 20 ? 30.0 : LOOP_DURATION;
  const queryTimeStr = params.get('t');
  const hasQueryTime = queryTimeStr !== null && queryTimeStr !== '';
  const initialTime = hasQueryTime ? Math.max(0, parseFloat(queryTimeStr) || 0) % activeDuration : 0;
  const isCaptureMode = params.get('capture') === '1';
  const isGameCapture = params.get('game_capture') === '1';
  const isAnyCapture = isCaptureMode || isGameCapture;
  const seedParamRaw = params.get('seed');
  const seedParam = seedParamRaw !== null && seedParamRaw !== '' ? Number(seedParamRaw) : undefined;
  const isCinemaQuery = params.get('mode') === 'cinema';
  const isPureCinema = isCaptureMode || hasQueryTime;
  const forceWebGL = params.get('webgl') === '1';
  const initialPostEnabled = params.get('nopost') !== '1';
  const useAgx = params.get('tonemap') === 'agx';
  const showHud = !isAnyCapture && !hasQueryTime && params.get('hud') === '1';

  let appMode: AppMode = isPureCinema || isCinemaQuery ? 'cinema' : 'game';

  // --- 1. MANDATORY ASYNC WEBGPU RENDERER BOOT (graceful WebGL2 fallback!) ---
  const renderer = new THREE.WebGPURenderer({
    antialias: false, // 4x MSAA runs in HDR scenePass + Display-space FXAA
    forceWebGL,
    powerPreference: 'high-performance',
    trackTimestamp: !forceWebGL && !isAnyCapture
  });
  // Intentional cinema tone mapping: ACES Filmic for rich Pixar golden-hour punch (opt-in AgX via ?tonemap=agx)
  renderer.toneMapping = useAgx ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = useAgx ? 1.04 : 0.94;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // r186+ natively soft PCF shadow map!
  renderer.info.autoReset = false; // accumulate full frame draw calls across all RenderPipeline passes!

  try {
    await renderer.init();
  } catch (err) {
    console.error('WebGPURenderer init failed:', err);
    throw err;
  }

  const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
  const backendLabel: 'WebGPU' | 'WebGL2' = isWebGPU ? 'WebGPU' : 'WebGL2';

  const isMobileDevice =
    !isAnyCapture &&
    (window.innerWidth <= 540 || window.matchMedia('(pointer: coarse)').matches);

  // Quality tier: High on WebGPU desktop / capture; Medium (1024 shadow + lighter post) on mobile/coarse or WebGL2 desktop
  const quality: QualityTier = isAnyCapture
    ? 'high'
    : isMobileDevice
      ? 'medium'
      : isWebGPU
        ? 'high'
        : 'medium';

  const dprCap = isMobileDevice ? 1.5 : 2.0;
  renderer.setPixelRatio(isAnyCapture ? 1 : Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const stageEl = document.getElementById('stage') ?? document.body;
  stageEl.appendChild(renderer.domElement);

  // Graceful WebGPU device-loss guard
  const gpuDevice = (
    renderer.backend as { device?: { lost?: Promise<{ reason?: string; message?: string }> } }
  ).device;
  if (gpuDevice?.lost) {
    void gpuDevice.lost.then((info) => {
      if (info.reason !== 'destroyed') {
        console.warn(`WebGPU device lost (${info.reason ?? 'unknown'}): ${info.message ?? ''}`);
      }
    });
  }

  const scene = new THREE.Scene();
  // Gentle warm golden-peach morning atmospheric haze
  scene.fog = new THREE.FogExp2('#EFCAA2', 0.0108);

  // --- 2. PREBAKE 4 PROCEDURAL DISTRICT PMREMS (Cinema stays 100% locked to Morning [0]!) ---
  const districtPMREMs = buildDistrictPMREMs(renderer);
  let activePmremIdx: 0 | 1 | 2 | 3 = 0;
  scene.environment = districtPMREMs[0].texture;
  scene.environmentIntensity = 0.42;

  // --- 3. TEXEL-SNAPPED DIRECTIONAL SUN (4096 Cinema / 2048 Game High) + SMOOTH PRACTICAL LIGHTS ---
  const cinemaShadowSize = quality === 'high' ? 4096 : quality === 'medium' ? 2048 : 1024;
  const gameShadowSize = quality === 'high' ? 2048 : 1024;
  let activeShadowSize = appMode === 'cinema' ? cinemaShadowSize : gameShadowSize;
  const shadowHalfU = 22.0;
  const shadowHalfV = 34.0;
  let shadowTexelU = (shadowHalfU * 2) / activeShadowSize;
  let shadowTexelV = (shadowHalfV * 2) / activeShadowSize;

  const sunLight = new THREE.DirectionalLight('#FFBA60', 3.45);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(activeShadowSize, activeShadowSize);
  sunLight.shadow.camera.near = 10.0;
  sunLight.shadow.camera.far = 260.0;
  sunLight.shadow.camera.left = -shadowHalfU;
  sunLight.shadow.camera.right = shadowHalfU;
  sunLight.shadow.camera.top = shadowHalfV;
  sunLight.shadow.camera.bottom = -shadowHalfV;
  sunLight.shadow.bias = -0.00032;
  sunLight.shadow.normalBias = 0.024;
  scene.add(sunLight);
  scene.add(sunLight.target);

  function setShadowMapSize(nextSize: number): void {
    if (nextSize === activeShadowSize) return;
    activeShadowSize = nextSize;
    shadowTexelU = (shadowHalfU * 2) / activeShadowSize;
    shadowTexelV = (shadowHalfV * 2) / activeShadowSize;
    // Three.js r187 ShadowNode automatically calls shadowMap.setSize(...) & updates bind groups when mapSize changes!
    sunLight.shadow.mapSize.set(activeShadowSize, activeShadowSize);
    sunLight.shadow.needsUpdate = true;
  }

  // Dynamic sun-direction orthonormal basis for exact world-space texel snapping (zero shadow-edge crawl!)
  const sunUpWorld = new THREE.Vector3(0, 1, 0);
  const currentSunDir = SUN_DIRECTION.clone();
  const sunRightAxis = new THREE.Vector3().crossVectors(sunUpWorld, currentSunDir).normalize();
  const sunUpAxis = new THREE.Vector3().crossVectors(currentSunDir, sunRightAxis).normalize();
  const rawSunTarget = new THREE.Vector3();
  const snappedSunTarget = new THREE.Vector3();

  function setSunDirectionTuple(dir: readonly [number, number, number]): void {
    const dx = dir[0] - currentSunDir.x;
    const dy = dir[1] - currentSunDir.y;
    const dz = dir[2] - currentSunDir.z;
    if (dx * dx + dy * dy + dz * dz < 1e-8) return;
    currentSunDir.set(dir[0], dir[1], dir[2]).normalize();
    sunRightAxis.crossVectors(sunUpWorld, currentSunDir);
    if (sunRightAxis.lengthSq() < 1e-6) {
      sunRightAxis.set(1, 0, 0);
    } else {
      sunRightAxis.normalize();
    }
    sunUpAxis.crossVectors(currentSunDir, sunRightAxis).normalize();
  }

  // Subtle cool opposite sky-rim accent so shaded facial planes read velvety & sculptural
  const frogFillLight = new THREE.DirectionalLight('#8EB5EE', 0.14);
  frogFillLight.position.set(9, 5, 4);
  scene.add(frogFillLight);

  // Two pooled local motivated warm practical shopfront/lantern bounce lights (smoothly faded across 9m hops!)
  const practicalLeft = new THREE.PointLight('#FFB85C', 1.35, 9.5, 1.8);
  const practicalRight = new THREE.PointLight('#FFB85C', 1.35, 9.5, 1.8);
  scene.add(practicalLeft, practicalRight);
  let activePracticalBaseIntensity = 1.35;

  const PRACTICAL_HALF_TILE = TILE_LENGTH * 0.5; // 9.0m
  const PRACTICAL_HALF_SPAN = PRACTICAL_HALF_TILE * 0.5; // 4.5m seam distance

  function updateLightingForBike(bx: number, bz: number, smoothPracticalFade: boolean): void {
    rawSunTarget.set(bx, 0.5, bz + 12.0);
    const uProj = rawSunTarget.dot(sunRightAxis);
    const vProj = rawSunTarget.dot(sunUpAxis);
    const dProj = rawSunTarget.dot(currentSunDir);
    const uSnap = Math.round(uProj / shadowTexelU) * shadowTexelU;
    const vSnap = Math.round(vProj / shadowTexelV) * shadowTexelV;
    snappedSunTarget
      .copy(sunRightAxis)
      .multiplyScalar(uSnap)
      .addScaledVector(sunUpAxis, vSnap)
      .addScaledVector(currentSunDir, dProj);
    sunLight.target.position.copy(snappedSunTarget);
    sunLight.position.copy(snappedSunTarget).addScaledVector(currentSunDir, 120.0);
    sunLight.target.updateMatrixWorld();

    if (smoothPracticalFade) {
      // Smooth raised-cosine fade reaching 0.0 right at each 9m tile hop seam — ZERO lighting pops!
      const leftZ = Math.round((bz - 1.5) / PRACTICAL_HALF_TILE) * PRACTICAL_HALF_TILE + 1.5;
      const rightZ = Math.round((bz + 3.0) / PRACTICAL_HALF_TILE) * PRACTICAL_HALF_TILE - 3.0;
      const distL = Math.min(PRACTICAL_HALF_SPAN, Math.abs(bz - leftZ));
      const distR = Math.min(PRACTICAL_HALF_SPAN, Math.abs(bz - rightZ));
      const fadeL = Math.cos((distL / PRACTICAL_HALF_SPAN) * (Math.PI * 0.5));
      const fadeR = Math.cos((distR / PRACTICAL_HALF_SPAN) * (Math.PI * 0.5));
      practicalLeft.position.set(4.55, 2.85, leftZ);
      practicalRight.position.set(-4.55, 2.85, rightZ);
      practicalLeft.intensity = activePracticalBaseIntensity * fadeL * fadeL;
      practicalRight.intensity = activePracticalBaseIntensity * fadeR * fadeR;
    } else {
      // Cinema Mode exact baseline placement
      const practicalTileZ = Math.round(bz / PRACTICAL_HALF_TILE) * PRACTICAL_HALF_TILE;
      practicalLeft.position.set(4.55, 2.85, practicalTileZ + 1.5);
      practicalRight.position.set(-4.55, 2.85, practicalTileZ - 2.5);
      practicalLeft.intensity = activePracticalBaseIntensity;
      practicalRight.intensity = activePracticalBaseIntensity;
    }
  }

  // --- 4. BUILD WORLD, BICYCLE, HERO FROG, DISTRICT KITS & POOLED GAME PROPS ---
  const street = createStreet(activeDuration, isWebGPU);
  scene.add(street.root);

  const bike = createBicycle();
  scene.add(bike.root);

  const frog = createFrog();
  // Mount frog inside bike.frameGroup so frog leans, bunny-hops & performs aerial tricks cleanly with the bicycle!
  bike.frameGroup.add(frog.root);

  const districts = createDistrictDressing();
  districts.setVisible(false);
  scene.add(districts.root);

  const gameProps = createGameWorldProps();
  gameProps.root.visible = appMode === 'game';
  scene.add(gameProps.root);

  const enemyVisuals = createEnemyVisuals();
  enemyVisuals.root.visible = appMode === 'game';
  scene.add(enemyVisuals.root);

  // Dynamic theme tracking (skips ALL redundant uniform/color/PMREM writes on steady campaign frames!)
  let exposureOverride: number | null = null;
  let lastThemeLockCinema: boolean | null = null;
  let lastSunHex = MORNING_THEME.sunColor;
  let lastFillHex = MORNING_THEME.fillColor;
  let lastFogHex = MORNING_THEME.fogColor;
  let lastSunIntensity = -1;
  let lastFillIntensity = -1;
  let lastFogDensity = -1;
  let lastEnvIntensity = -1;
  let lastLanternBoost = -1;
  let lastExposureApplied = -1;
  let lastStreetSig = '';
  let lastGradeSig = '';
  let lastRimSig = '';
  const baselineExposure = useAgx ? 1.04 : 0.94;
  const fogExp = scene.fog as THREE.FogExp2;

  function applyTheme(theme: LevelThemeConfig, lockCinema: boolean): void {
    const t = lockCinema ? MORNING_THEME : theme;
    const targetPmrem: 0 | 1 | 2 | 3 = lockCinema ? 0 : t.districtIndex;
    if (targetPmrem !== activePmremIdx) {
      activePmremIdx = targetPmrem;
      scene.environment = districtPMREMs[targetPmrem].texture;
    }

    if (t.sunColor !== lastSunHex) {
      lastSunHex = t.sunColor;
      sunLight.color.set(t.sunColor);
    }
    if (t.fillColor !== lastFillHex) {
      lastFillHex = t.fillColor;
      frogFillLight.color.set(t.fillColor);
    }
    if (t.fogColor !== lastFogHex) {
      lastFogHex = t.fogColor;
      fogExp.color.set(t.fogColor);
    }
    if (Math.abs(t.sunIntensity - lastSunIntensity) > 1e-4) {
      lastSunIntensity = t.sunIntensity;
      sunLight.intensity = t.sunIntensity;
    }
    if (Math.abs(t.fillIntensity - lastFillIntensity) > 1e-4) {
      lastFillIntensity = t.fillIntensity;
      frogFillLight.intensity = t.fillIntensity;
    }
    if (Math.abs(t.fogDensity - lastFogDensity) > 1e-6) {
      lastFogDensity = t.fogDensity;
      fogExp.density = t.fogDensity;
    }
    if (Math.abs(t.envIntensity - lastEnvIntensity) > 1e-4) {
      lastEnvIntensity = t.envIntensity;
      scene.environmentIntensity = t.envIntensity;
    }
    if (Math.abs(t.lanternBoost - lastLanternBoost) > 1e-4) {
      lastLanternBoost = t.lanternBoost;
      const practicalBoost = 1.0 + Math.max(0, t.lanternBoost - 1.0) * 0.28;
      activePracticalBaseIntensity = 1.35 * practicalBoost;
    }

    const desiredExposure =
      exposureOverride !== null ? exposureOverride : lockCinema ? baselineExposure : t.exposure;
    if (Math.abs(desiredExposure - lastExposureApplied) > 1e-4) {
      lastExposureApplied = desiredExposure;
      renderer.toneMappingExposure = desiredExposure;
    }

    setSunDirectionTuple(lockCinema ? MORNING_THEME.sunDirection : t.sunDirection);

    const streetSig = `${t.districtIndex}|${t.skyTint[0].toFixed(3)},${t.skyTint[1].toFixed(3)},${t.skyTint[2].toFixed(3)}|${t.cobbleWetness.toFixed(3)}|${t.rainStrength.toFixed(3)}|${t.lanternBoost.toFixed(2)}|${t.rimStrength.toFixed(2)}|${t.sunDirection[0].toFixed(3)}`;
    if (streetSig !== lastStreetSig || lockCinema !== lastThemeLockCinema) {
      lastStreetSig = streetSig;
      street.setTheme(t);
    }

    const gradeSig = `${t.coolShadow[0].toFixed(3)},${t.coolShadow[1].toFixed(3)},${t.coolShadow[2].toFixed(3)}|${t.warmHighlight[0].toFixed(3)},${t.warmHighlight[1].toFixed(3)},${t.warmHighlight[2].toFixed(3)}|${t.bloomStrength.toFixed(3)}`;
    if (gradeSig !== lastGradeSig || lockCinema !== lastThemeLockCinema) {
      lastGradeSig = gradeSig;
      post.setColorGrade(t.coolShadow, t.warmHighlight, t.bloomStrength);
    }

    const rimTint: [number, number, number] = lockCinema ? [1, 0.9, 0.72] : t.rimTint;
    const rimStrength = lockCinema ? 1.0 : t.heroRimStrength;
    const rimSig = `${rimTint[0].toFixed(3)},${rimTint[1].toFixed(3)},${rimTint[2].toFixed(3)}|${rimStrength.toFixed(3)}`;
    if (rimSig !== lastRimSig || lockCinema !== lastThemeLockCinema) {
      lastRimSig = rimSig;
      frog.setRimLight(rimTint, rimStrength);
    }

    lastThemeLockCinema = lockCinema;
  }

  // --- 5. CINEMATIC + GAME CAMERAS & SHARED WEBGPU RENDERPIPELINE ---
  const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const initialReducedMotion = !isAnyCapture && reducedMotionMq.matches;
  const initialAspect = window.innerWidth / Math.max(1, window.innerHeight);

  const camCtrl = createCinematicCamera(initialAspect, activeDuration, initialReducedMotion);
  const gameCamera = createGameCamera(initialAspect, initialReducedMotion);

  // Shared RenderPipeline bound once to camCtrl.camera; Game Mode mirrors gameCamera onto camCtrl.camera with zero recompile!
  const post = createCinematicPostPipeline(renderer, scene, camCtrl.camera, quality, initialPostEnabled);
  post.setReducedMotion(initialReducedMotion);
  let lastCinemaFov = camCtrl.camera.fov;

  const onReducedMotionChange = (ev: MediaQueryListEvent) => {
    const rm = !isAnyCapture && ev.matches;
    camCtrl.reducedMotion = rm;
    gameCamera.reducedMotion = rm;
    post.setReducedMotion(rm);
  };
  reducedMotionMq.addEventListener('change', onReducedMotionChange);

  // --- 6. GAME ENGINE, PROCEDURAL AUDIO & PAINTERLY GAME UI ---
  const gameEngine = createGameEngine(Number.isFinite(seedParam) ? seedParam : undefined);
  const gameAudio = createGameAudio();
  if (appMode === 'cinema') {
    gameAudio.setPaused(true);
  }

  // Input state for Game Mode (keyboard + touch + gamepad + programmatic QA hooks; hit-stop safe edge buffering!)
  const keys = {
    left: false,
    right: false,
    jump: false,
    bell: false,
    boost: false,
    wave: false
  };
  /** Most recently pressed horizontal steering direction (-1 left, +1 right, 0 none) so SOCD resolves cleanly! */
  let lastSteerDir: -1 | 0 | 1 = 0;
  let pendingJump = false;
  let pendingBell = false;
  let pendingBoost = false;
  let pendingWave = false;
  let scriptSteerAxis = 0;
  let lastInputWasTouch = false;
  let lastSeenTouchSeq = 0;

  // Gamepad polling & haptic dual-rumble state
  interface GamepadHapticActuator {
    playEffect?: (
      type: string,
      params: { startDelay: number; duration: number; weakMagnitude: number; strongMagnitude: number }
    ) => Promise<unknown>;
  }
  interface GamepadInputScratch {
    connected: boolean;
    activeIndex: number;
    steerAxis: number;
    dpadLeft: boolean;
    dpadRight: boolean;
    jumpHeld: boolean;
    bellHeld: boolean;
    boostHeld: boolean;
    waveHeld: boolean;
  }
  const gpState: GamepadInputScratch = {
    connected: false,
    activeIndex: -1,
    steerAxis: 0,
    dpadLeft: false,
    dpadRight: false,
    jumpHeld: false,
    bellHeld: false,
    boostHeld: false,
    waveHeld: false
  };
  let prevGpJump = false;
  let prevGpBell = false;
  let prevGpBoost = false;
  let prevGpWave = false;
  let prevGpStart = false;

  // Boost ignition speed-line punch (1 -> 0 over 0.30s) & event ID dedup for rumble/visual pulses
  let boostIgnitionPulse = 0;
  const processedFxEventIds = new Set<number>();

  function triggerGamepadRumble(durationMs: number, weakMagnitude: number, strongMagnitude: number): void {
    if (isAnyCapture || gameCamera.reducedMotion || !gpState.connected) return;
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
    try {
      const pads = navigator.getGamepads();
      if (!pads) return;
      const gp = (gpState.activeIndex >= 0 ? pads[gpState.activeIndex] : null) ?? pads[0];
      if (!gp || !gp.connected) return;
      const actuator = (gp as unknown as { vibrationActuator?: GamepadHapticActuator }).vibrationActuator;
      const p = actuator?.playEffect?.('dual-rumble', {
        startDelay: 0,
        duration: durationMs,
        weakMagnitude,
        strongMagnitude
      });
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch {
      // Gracefully ignore browsers without Gamepad vibration support
    }
  }

  function pollGamepad(): void {
    gpState.connected = false;
    gpState.steerAxis = 0;
    gpState.dpadLeft = false;
    gpState.dpadRight = false;
    gpState.jumpHeld = false;
    gpState.bellHeld = false;
    gpState.boostHeld = false;
    gpState.waveHeld = false;

    if (isAnyCapture || appMode !== 'game') return;
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;

    let pads: (Gamepad | null)[] | null = null;
    try {
      pads = navigator.getGamepads();
    } catch {
      return;
    }
    if (!pads) return;

    let pad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const candidate = pads[i];
      if (candidate && candidate.connected) {
        pad = candidate;
        gpState.activeIndex = i;
        break;
      }
    }
    if (!pad) {
      prevGpJump = false;
      prevGpBell = false;
      prevGpBoost = false;
      prevGpWave = false;
      prevGpStart = false;
      return;
    }

    gpState.connected = true;
    const rawAxis = pad.axes.length > 0 && Number.isFinite(pad.axes[0]) ? pad.axes[0] : 0;
    const deadzone = 0.15;
    if (Math.abs(rawAxis) > deadzone) {
      const norm = (Math.abs(rawAxis) - deadzone) / (1 - deadzone);
      gpState.steerAxis = Math.sign(rawAxis) * Math.min(1, norm);
    }

    const btns = pad.buttons;
    const dLeft = btns[14]?.pressed === true;
    const dRight = btns[15]?.pressed === true;
    const curJump = btns[0]?.pressed === true; // A / Cross
    const curWave = btns[1]?.pressed === true; // B / Circle
    const curBell = btns[2]?.pressed === true; // X / Square
    const curBoost = btns[5]?.pressed === true || btns[7]?.pressed === true || (btns[7]?.value ?? 0) > 0.35; // RB / RT
    const curStart = btns[9]?.pressed === true; // Start

    gpState.dpadLeft = dLeft;
    gpState.dpadRight = dRight;
    gpState.jumpHeld = curJump;
    gpState.waveHeld = curWave;
    gpState.bellHeld = curBell;
    gpState.boostHeld = curBoost;

    const jumpRising = curJump && !prevGpJump;
    const bellRising = curBell && !prevGpBell;
    const boostRising = curBoost && !prevGpBoost;
    const waveRising = curWave && !prevGpWave;
    const startRising = curStart && !prevGpStart;

    prevGpJump = curJump;
    prevGpBell = curBell;
    prevGpBoost = curBoost;
    prevGpWave = curWave;
    prevGpStart = curStart;

    const anyActive =
      Math.abs(gpState.steerAxis) > 0 || dLeft || dRight || curJump || curWave || curBell || curBoost || curStart;
    if (anyActive) {
      lastInputWasTouch = false;
      unlockAudio();
    }

    const phase = gameEngine.getSnapshot().phase;
    if (startRising) {
      if (phase === 'playing') {
        pauseGame();
        return;
      }
      if (phase === 'paused') {
        resumeGame();
        return;
      }
      if (phase === 'title') {
        startGame();
        return;
      }
      if (phase === 'gameover') {
        restartGame();
        return;
      }
      if (phase === 'victory') {
        launchNextLevel();
        return;
      }
    }

    if (jumpRising) {
      if (phase === 'title') {
        startGame();
        return;
      }
      if (phase === 'gameover') {
        restartGame();
        return;
      }
      if (phase === 'victory') {
        launchNextLevel();
        return;
      }
    }

    if (phase === 'playing') {
      if (jumpRising) pendingJump = true;
      if (bellRising) pendingBell = true;
      if (boostRising) pendingBoost = true;
      if (waveRising) pendingWave = true;
    }
  }

  const inputScratch: GameInput = {
    steerLeft: false,
    steerRight: false,
    steerAxis: 0,
    jumpPressed: false,
    bellPressed: false,
    boostPressed: false,
    wavePressed: false,
    waveHeld: false,
    jumpHeld: false,
    isTouchInput: false
  };

  function clearGameInput(): void {
    keys.left = false;
    keys.right = false;
    keys.jump = false;
    keys.bell = false;
    keys.boost = false;
    keys.wave = false;
    lastSteerDir = 0;
    pendingJump = false;
    pendingBell = false;
    pendingBoost = false;
    pendingWave = false;
    scriptSteerAxis = 0;
    boostIgnitionPulse = 0;
    processedFxEventIds.clear();
  }

  function unlockAudio(): void {
    if (!isCaptureMode) {
      gameAudio.unlock();
    }
  }

  // Reusable zero-GC matrices, trick pivot & camera scratch
  const currViewProj = new THREE.Matrix4();
  const currProjInv = new THREE.Matrix4();
  const prevViewProj = new THREE.Matrix4();
  const prevGameViewProj = new THREE.Matrix4();
  let hasPrevGameViewProj = false;

  const prevCam = new THREE.PerspectiveCamera(38, initialAspect, CAMERA_NEAR, CAMERA_FAR);
  const tmpPrevPos = new THREE.Vector3();
  const tmpPrevTarget = new THREE.Vector3();
  const tmpFacePos = new THREE.Vector3();
  const trickEulerScratch = new THREE.Euler();
  const trickPivotScratch = new THREE.Vector3();
  const heroAnchorScratch = new THREE.Vector3();
  const TRICK_PIVOT_Y = 0.55;

  // Pre-allocated 120 Hz visual render extrapolation scratch (zero per-frame GC, never mutates physics!)
  const extrapKinScratch: BikeKinematics = {
    t: 0,
    x: 0,
    z: 0,
    yaw: 0,
    roll: 0,
    steer: 0,
    arcLength: 0,
    speed: 0,
    wheelAngle: 0,
    crankAngle: 0,
    curvature: 0
  };
  let renderSnapScratch: GameSnapshot | null = null;

  // --- 7. CINEMA MODE RENDER PATH (100% deterministic preservation for capture & ?t= inspection!) ---
  function renderAt(tRaw: number): void {
    renderer.info.reset();
    const t = ((tRaw % activeDuration) + activeDuration) % activeDuration;

    // Complete Cinema isolation: 4096 shadow map, uGameFx=0, morning PMREM, zero gameplay kits/jersey/attachments
    setShadowMapSize(cinemaShadowSize);
    post.setGameFx(false);
    post.setGameplayPerfMode(false);
    post.setSpeedLines(0, 0);
    post.setBoostIgnitionPulse(0);
    post.setReducedMotion(camCtrl.reducedMotion);
    street.setGameplayMode(false);
    frog.setGameMode(false);
    districts.setVisible(false);
    gameProps.root.visible = false;
    enemyVisuals.root.visible = false;
    bike.applyUpgrades(null, 'idle', 0, 0, t, 0);
    applyTheme(MORNING_THEME, true);
    bike.frameGroup.visible = true;
    bike.frameGroup.position.set(0, 0, 0);
    bike.frameGroup.scale.set(1, 1, 1);

    // Restore Cinema camera lens state cleanly if Game Mode previously synced a different FOV
    if (
      Math.abs(camCtrl.camera.fov - lastCinemaFov) > 1e-5 ||
      camCtrl.camera.near !== CAMERA_NEAR ||
      camCtrl.camera.far !== CAMERA_FAR
    ) {
      camCtrl.camera.fov = lastCinemaFov;
      camCtrl.camera.near = CAMERA_NEAR;
      camCtrl.camera.far = CAMERA_FAR;
      camCtrl.camera.updateProjectionMatrix();
    }

    // Phase 1-2: Deterministic timeline kinematics & hero action state
    const kin = getBikeKinematics(t);
    const action = getFrogActionState(t, kin.crankAngle, activeDuration);

    // Phase 3-4: Hero bicycle & frog IK + secondary motion
    bike.update(kin, action.bellFlick);
    frog.update(t, kin.crankAngle, bike, action);

    // Phase 5: Street tiles, pigeons, foliage wind & GPU compute dust motes
    street.update(t, kin.z, renderer);
    updateLightingForBike(kin.x, kin.z, false);

    // Phase 6: Cinematic camera rig (ALWAYS last before rendering!)
    const shot = camCtrl.update(t, bike, frog);
    lastCinemaFov = shot.fov;

    // Phase 7: Deterministic previous-frame ViewProj (reset cleanly on hard cuts!)
    currViewProj.multiplyMatrices(camCtrl.camera.projectionMatrix, camCtrl.camera.matrixWorldInverse);
    currProjInv.copy(camCtrl.camera.projectionMatrixInverse);

    if (shot.isCutFrame) {
      prevViewProj.copy(currViewProj);
    } else {
      const tPrev = Math.max(0, t - 1 / FPS);
      const prevKin = getBikeKinematics(tPrev);
      const prevCut: CameraCutId =
        camCtrl.overrideCut === -1 ? getCameraCut(tPrev, activeDuration) : camCtrl.overrideCut;
      frog.faceTarget.getWorldPosition(tmpFacePos);
      tmpFacePos.x += prevKin.x - kin.x;
      tmpFacePos.z += prevKin.z - kin.z;

      const prevSpec = camCtrl.computePoseAt(
        tPrev,
        prevCut,
        prevKin.x,
        prevKin.z,
        tmpFacePos,
        tmpPrevPos,
        tmpPrevTarget
      );
      prevCam.aspect = camCtrl.camera.aspect;
      prevCam.fov = prevSpec.fov;
      prevCam.position.copy(tmpPrevPos);
      prevCam.lookAt(tmpPrevTarget);
      prevCam.updateProjectionMatrix();
      prevCam.updateMatrixWorld(true);
      prevViewProj.multiplyMatrices(prevCam.projectionMatrix, prevCam.matrixWorldInverse);
    }

    // Phase 8: Render WebGPU/TSL RenderPipeline
    post.render({
      time: t,
      focusDistance: shot.focusDistance,
      dofStrength: shot.dofStrength,
      motionBlurStrength: shot.motionBlurStrength,
      heroProtectDist: shot.heroProtectDist,
      currProjInv,
      currCamWorld: camCtrl.camera.matrixWorld,
      prevViewProj,
      cameraNear: camCtrl.camera.near,
      cameraFar: camCtrl.camera.far
    });
  }

  // --- 8. GAME MODE RENDER PATH (2048/1024 shadow map, district PMREMs, district kits, speed lines & visual trick pivot!) ---
  function renderGameSnapshot(snap: GameSnapshot, dt: number): void {
    renderer.info.reset();
    const inGarage = snap.phase === 'garage';

    // 0. Game render profile, district PMREM, lighting, fog, street shaders, rim tint & postprocess speed lines
    setShadowMapSize(gameShadowSize);
    post.setGameFx(true);
    post.setGameplayPerfMode(true);
    post.setReducedMotion(gameCamera.reducedMotion);

    const boostStrength =
      snap.phase === 'playing' && snap.stats.boostActive > 0
        ? Math.min(1, 0.35 + (snap.stats.boostActive / Math.max(0.1, snap.stats.boostDuration)) * 0.65)
        : snap.phase === 'playing'
          ? Math.max(0, Math.min(0.42, (snap.stats.speed - 11.2) / 8.0))
          : 0;
    const flowStrength =
      snap.phase === 'playing' && snap.stats.flowActive
        ? Math.min(1, 0.55 + 0.45 * (snap.stats.flowTimer / Math.max(0.1, snap.stats.flowMaxTimer)))
        : 0;
    post.setSpeedLines(boostStrength, flowStrength);

    // Process discrete gameplay events once for boost ignition pulse & gentle Gamepad haptic rumble
    if (snap.phase === 'playing' && snap.events.length > 0) {
      for (let i = 0; i < snap.events.length; i++) {
        const ev = snap.events[i];
        if (typeof ev.id === 'number') {
          if (processedFxEventIds.has(ev.id)) continue;
          processedFxEventIds.add(ev.id);
          if (processedFxEventIds.size > 160) {
            const oldest = processedFxEventIds.values().next().value;
            if (oldest !== undefined) processedFxEventIds.delete(oldest);
          }
        } else if (dt === 0) {
          continue;
        }
        switch (ev.type) {
          case 'boost':
          case 'slingshot':
            boostIgnitionPulse = 1.0;
            triggerGamepadRumble(140, 0.35, 0.55);
            break;
          case 'perfect_bell':
            triggerGamepadRumble(95, 0.55, 0.25);
            break;
          case 'perfect_landing':
          case 'perfect_pump':
            triggerGamepadRumble(85, 0.45, 0.22);
            break;
          case 'pogo_bounce':
            triggerGamepadRumble(70, 0.38, 0.20);
            break;
          case 'boss_hit':
          case 'boss_defeat':
            triggerGamepadRumble(190, 0.55, 0.85);
            break;
          case 'hit':
          case 'shield_break':
            triggerGamepadRumble(180, 0.40, 0.72);
            break;
          default:
            break;
        }
      }
    }
    if (snap.phase !== 'playing') {
      boostIgnitionPulse = 0;
    } else if (boostIgnitionPulse > 0 && dt > 0) {
      boostIgnitionPulse = Math.max(0, boostIgnitionPulse - dt / 0.30);
    }
    post.setBoostIgnitionPulse(boostIgnitionPulse);

    street.setGameplayMode(true);
    frog.setGameMode(true);
    districts.setVisible(!inGarage);
    gameProps.root.visible = !inGarage;
    enemyVisuals.root.visible = !inGarage;

    applyTheme(snap.activeTheme, false);

    // 1. 120 Hz Visual Render Extrapolation (always 0 in capture / exact 60fps steps & hit-stop; never mutates physics!)
    const rawExtrap =
      !isAnyCapture &&
      snap.phase === 'playing' &&
      snap.hitStopTimer <= 0 &&
      typeof snap.renderExtrapolationSec === 'number' &&
      Number.isFinite(snap.renderExtrapolationSec) &&
      snap.renderExtrapolationSec > 0
        ? Math.min(1 / 60, snap.renderExtrapolationSec)
        : 0;

    let visualKin = snap.kinematics;
    let visualJumpY = snap.jumpY;
    let visualSnap = snap;
    if (rawExtrap > 1e-6) {
      const k = snap.kinematics;
      const vx = k.speed * Math.sin(k.yaw);
      const vz = k.speed * Math.cos(k.yaw);
      extrapKinScratch.t = k.t + rawExtrap;
      extrapKinScratch.x = Math.max(-GAME_LANE_HALF_WIDTH, Math.min(GAME_LANE_HALF_WIDTH, k.x + vx * rawExtrap));
      extrapKinScratch.z = k.z + vz * rawExtrap;
      extrapKinScratch.yaw = k.yaw;
      extrapKinScratch.roll = k.roll;
      extrapKinScratch.steer = k.steer;
      extrapKinScratch.arcLength = k.arcLength + k.speed * rawExtrap;
      extrapKinScratch.speed = k.speed;
      extrapKinScratch.wheelAngle = k.wheelAngle + (k.speed * rawExtrap) / WHEEL_RADIUS;
      extrapKinScratch.crankAngle = k.crankAngle + (k.speed * rawExtrap) / (WHEEL_RADIUS * GEAR_RATIO);
      extrapKinScratch.curvature = k.curvature;

      const rawVy = snap.frogAction.jumpVy ?? 0;
      if (Math.abs(rawVy) > 0.05) {
        visualJumpY = Math.max(0, snap.jumpY + rawVy * rawExtrap - 0.5 * 19.5 * rawExtrap * rawExtrap);
      }

      visualKin = extrapKinScratch;
      if (!renderSnapScratch) {
        renderSnapScratch = { ...snap, kinematics: extrapKinScratch, jumpY: visualJumpY };
      } else {
        Object.assign(renderSnapScratch, snap);
        renderSnapScratch.kinematics = extrapKinScratch;
        renderSnapScratch.jumpY = visualJumpY;
      }
      visualSnap = renderSnapScratch;
    }

    // 1B. Bicycle upgrades/paint + kinematics + bunny-hop + visual trick pivot + squash-and-stretch!
    bike.applyUpgrades(
      snap.upgrades,
      snap.shieldVisualMode,
      snap.shieldFlashTimer / 0.6,
      snap.stats.boostActive,
      snap.elapsed,
      visualJumpY
    );
    const carveLeanTier = snap.frogAction.carveLeanTier ?? snap.stats.carveTier ?? 0;
    bike.update(visualKin, snap.frogAction.bellFlick, carveLeanTier);
    bike.root.position.y = visualJumpY;
    bike.frameGroup.rotation.set(
      snap.jumpPitch + snap.trickPitch,
      snap.trickYaw,
      bike.effectiveRoll + snap.trickRoll
    );
    if (
      Math.abs(snap.trickPitch) > 1e-4 ||
      Math.abs(snap.trickYaw) > 1e-4 ||
      Math.abs(snap.trickRoll) > 1e-4
    ) {
      trickEulerScratch.set(snap.trickPitch, snap.trickYaw, snap.trickRoll);
      trickPivotScratch.set(0, TRICK_PIVOT_Y, 0).applyEuler(trickEulerScratch);
      bike.frameGroup.position.set(
        -trickPivotScratch.x,
        TRICK_PIVOT_Y - trickPivotScratch.y,
        -trickPivotScratch.z
      );
    } else {
      bike.frameGroup.position.set(0, 0, 0);
    }
    const sy = Math.max(0.76, Math.min(1.2, 1.0 + snap.squash));
    const sxz = 1.0 / Math.sqrt(sy);
    bike.frameGroup.scale.set(sxz, sy, sxz);
    bike.root.updateMatrixWorld(true);

    // 2. Hero frog IK + expressive gameplay poses updated AFTER bike world matrices include hop, trick & squash!
    frog.update(snap.elapsed, visualKin.crankAngle, bike, snap.frogAction);

    // 3. Subtle arcade invulnerability blink on hit (visible ~72% of each cycle; never stuck hidden!)
    const invulnHide =
      snap.phase === 'playing' &&
      snap.stats.invulnTimer > 0 &&
      Math.sin(snap.stats.invulnTimer * 36.0) < -0.62;
    bike.frameGroup.visible = !invulnHide;

    // 4. Responsive Game Camera synced onto the shared RenderPipeline camera FIRST so street leaf fade gets exact camPos!
    const shot = gameCamera.update(dt, visualSnap, bike, frog);
    const gc = gameCamera.camera;
    const rc = camCtrl.camera;
    rc.position.copy(gc.position);
    rc.quaternion.copy(gc.quaternion);
    rc.scale.copy(gc.scale);
    if (
      Math.abs(rc.fov - gc.fov) > 1e-5 ||
      Math.abs(rc.aspect - gc.aspect) > 1e-5 ||
      rc.near !== gc.near ||
      rc.far !== gc.far
    ) {
      rc.fov = gc.fov;
      rc.aspect = gc.aspect;
      rc.near = gc.near;
      rc.far = gc.far;
      rc.updateProjectionMatrix();
    }
    rc.updateMatrixWorld(true);

    // Project hero bike 3D world position to normalized viewport [0..1] for Rider-Anchored Score Ticker!
    if (gameUI && snap.phase === 'playing') {
      heroAnchorScratch.set(bike.root.position.x, bike.root.position.y + 0.92, bike.root.position.z);
      heroAnchorScratch.project(rc);
      if (heroAnchorScratch.z >= -1 && heroAnchorScratch.z <= 1) {
        gameUI.updateRiderAnchor((heroAnchorScratch.x + 1) * 0.5, (1 - heroAnchorScratch.y) * 0.5);
      }
    }

    // 5. Street tiles (with chase camera leaf fade), district kits, pooled props/enemies, sun & audio/UI sync
    const visualDt = snap.hitStopTimer > 0 ? dt * 0.25 : dt;
    street.update(snap.elapsed, visualKin.z, renderer, rc.position);
    if (!inGarage) {
      districts.sync(snap, visualDt);
      gameProps.sync(snap, visualDt);
      enemyVisuals.sync(snap, visualDt);
    }
    updateLightingForBike(visualKin.x, visualKin.z, true);
    gameAudio.update(snap, dt);
    gameUI?.update(snap, dt);

    // 6. Previous-frame ViewProj for smooth velocity motion blur (cleanly reset on camera cuts / restart!)
    currViewProj.multiplyMatrices(rc.projectionMatrix, rc.matrixWorldInverse);
    currProjInv.copy(rc.projectionMatrixInverse);
    if (shot.isCutFrame || !hasPrevGameViewProj) {
      prevViewProj.copy(currViewProj);
    } else {
      prevViewProj.copy(prevGameViewProj);
    }
    prevGameViewProj.copy(currViewProj);
    hasPrevGameViewProj = true;

    // 7. Render full Pixar WebGPU/TSL RenderPipeline
    post.render({
      time: snap.elapsed,
      focusDistance: shot.focusDistance,
      dofStrength: shot.dofStrength,
      motionBlurStrength: shot.motionBlurStrength,
      heroProtectDist: shot.heroProtectDist,
      currProjInv,
      currCamWorld: rc.matrixWorld,
      prevViewProj,
      cameraNear: rc.near,
      cameraFar: rc.far
    });
  }

  function buildGameInput(dt: number, partial?: Partial<GameInput>): GameInput {
    const touch = gameUI?.getTouchInput();
    if (touch && touch.touchSeq !== lastSeenTouchSeq) {
      lastSeenTouchSeq = touch.touchSeq;
      lastInputWasTouch = true;
    }
    const touchSteerLeft = touch?.steerLeft ?? false;
    const touchSteerRight = touch?.steerRight ?? false;
    const touchLastSteerDir = touch?.lastSteerDir ?? 0;
    const touchDragAxis = touch?.dragSteerAxis ?? 0;
    const touchBoost = touch?.boostHeld ?? false;
    const touchJumpHeld = touch?.jumpHeld ?? false;
    const touchWaveHeld = touch?.waveHeld ?? false;

    // Last-Pressed Direction Wins (SOCD): simultaneous left+right resolves cleanly to most recent press!
    const rawLeft = keys.left || touchSteerLeft || gpState.dpadLeft;
    const rawRight = keys.right || touchSteerRight || gpState.dpadRight;
    let resolvedLeft = rawLeft;
    let resolvedRight = rawRight;
    if (rawLeft && rawRight) {
      const winner = lastInputWasTouch && touchLastSteerDir !== 0 ? touchLastSteerDir : lastSteerDir;
      if (winner < 0) {
        resolvedLeft = true;
        resolvedRight = false;
      } else if (winner > 0) {
        resolvedLeft = false;
        resolvedRight = true;
      }
    }

    const analogAxis =
      scriptSteerAxis !== 0
        ? scriptSteerAxis
        : Math.abs(gpState.steerAxis) > 0
          ? gpState.steerAxis
          : touchDragAxis;

    const effectiveJumpHeld = keys.jump || touchJumpHeld || gpState.jumpHeld;
    const effectiveWaveHeld = keys.wave || touchWaveHeld || gpState.waveHeld;

    inputScratch.steerLeft = partial?.steerLeft ?? resolvedLeft;
    inputScratch.steerRight = partial?.steerRight ?? resolvedRight;
    inputScratch.steerAxis = partial?.steerAxis ?? analogAxis;
    inputScratch.jumpPressed = partial?.jumpPressed ?? (effectiveJumpHeld || pendingJump);
    inputScratch.bellPressed = partial?.bellPressed ?? (keys.bell || gpState.bellHeld || pendingBell);
    inputScratch.boostPressed =
      partial?.boostPressed ?? (keys.boost || touchBoost || gpState.boostHeld || pendingBoost);
    inputScratch.wavePressed = partial?.wavePressed ?? (effectiveWaveHeld || pendingWave);
    inputScratch.jumpHeld = partial?.jumpHeld ?? effectiveJumpHeld;
    inputScratch.waveHeld = partial?.waveHeld ?? effectiveWaveHeld;
    inputScratch.isTouchInput = partial?.isTouchInput ?? lastInputWasTouch;

    // Only consume queued edge presses when simulation actually advances (never lose a press on dt===0 or hit-stop!)
    if (dt > 0) {
      if (partial?.jumpPressed === undefined) pendingJump = false;
      if (partial?.bellPressed === undefined) pendingBell = false;
      if (partial?.boostPressed === undefined) pendingBoost = false;
      if (partial?.wavePressed === undefined) pendingWave = false;
    }
    return inputScratch;
  }

  function stepGameFrame(dt: number, partialInput?: Partial<GameInput>): GameSnapshot {
    const input = buildGameInput(dt, partialInput);
    const snap = gameEngine.step(dt, input);
    if (appMode === 'game') {
      renderGameSnapshot(snap, dt);
    }
    return snap;
  }

  // --- MODE & LIFECYCLE TRANSITION HELPERS ---
  let currentT = initialTime;
  let cinemaPaused = hasQueryTime || isCaptureMode;
  let postEnabledFlag = initialPostEnabled;

  function setAppMode(nextMode: AppMode): void {
    if (appMode === nextMode) return;
    appMode = nextMode;
    clearGameInput();
    hasPrevGameViewProj = false;
    gameCamera.resetCut();
    gameUI?.setAppMode(appMode);

    if (appMode === 'cinema') {
      if (gameEngine.getSnapshot().phase === 'playing') {
        gameEngine.pause();
      }
      districts.setVisible(false);
      gameProps.root.visible = false;
      enemyVisuals.root.visible = false;
      gameAudio.setPaused(true);
      cinemaPaused = false;
      renderAt(currentT);
    } else {
      const snap = gameEngine.getSnapshot();
      const showWorld = snap.phase !== 'garage';
      districts.setVisible(showWorld);
      gameProps.root.visible = showWorld;
      enemyVisuals.root.visible = showWorld;
      gameAudio.setPaused(snap.phase === 'paused');
      renderGameSnapshot(snap, 0);
    }
  }

  function startGame(): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    districts.setVisible(true);
    gameProps.root.visible = true;
    enemyVisuals.root.visible = true;
    gameUI?.clearToasts();
    gameEngine.start();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function openLevels(): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    gameEngine.openLevels();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function openGarage(): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    gameEngine.openGarage();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function selectLevelAndStart(id: LevelId): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    gameEngine.selectLevel(id);
    startGame();
  }

  function launchNextLevel(): void {
    const cur = gameEngine.getSnapshot().level;
    if (cur.id === 'carnival-night' || cur.id === 'endless') {
      selectLevelAndStart('endless');
      return;
    }
    const nextIdx = Math.min(CAMPAIGN_LEVELS.length - 1, cur.index + 1);
    selectLevelAndStart(CAMPAIGN_LEVELS[nextIdx].id);
  }

  function pauseGame(): void {
    if (gameEngine.getSnapshot().phase !== 'playing') return;
    clearGameInput();
    gameEngine.pause();
    gameAudio.setPaused(true);
    const snap = gameEngine.getSnapshot();
    gameUI?.update(snap, 0);
  }

  function resumeGame(): void {
    if (gameEngine.getSnapshot().phase !== 'paused') return;
    unlockAudio();
    clearGameInput();
    gameEngine.resume();
    gameAudio.setPaused(false);
    const snap = gameEngine.getSnapshot();
    gameUI?.update(snap, 0);
  }

  function restartGame(): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    districts.setVisible(true);
    gameProps.root.visible = true;
    enemyVisuals.root.visible = true;
    gameUI?.clearToasts();
    gameEngine.restart();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function retryFromBoss(): void {
    unlockAudio();
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    districts.setVisible(true);
    gameProps.root.visible = true;
    enemyVisuals.root.visible = true;
    gameUI?.clearToasts();
    gameEngine.retryFromBoss();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function skipStageIntro(): void {
    gameEngine.skipStageIntro();
    if (appMode === 'game') {
      gameUI?.update(gameEngine.getSnapshot(), 0);
    }
  }

  function returnToTitle(): void {
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    districts.setVisible(true);
    gameProps.root.visible = true;
    enemyVisuals.root.visible = true;
    gameUI?.clearToasts();
    gameEngine.returnToTitle();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  const gameUI = isPureCinema
    ? null
    : createGameUI({
        onPlay: startGame,
        onPlayEndless: () => selectLevelAndStart('endless'),
        onOpenLevels: openLevels,
        onOpenGarage: openGarage,
        onSelectLevel: selectLevelAndStart,
        onNextLevel: launchNextLevel,
        onBuyUpgrade: (key) => {
          unlockAudio();
          const ok = gameEngine.buyUpgrade(key);
          renderGameSnapshot(gameEngine.getSnapshot(), 0);
          return ok;
        },
        onSelectPaint: (id) => {
          unlockAudio();
          const ok = gameEngine.selectPaint(id);
          renderGameSnapshot(gameEngine.getSnapshot(), 0);
          return ok;
        },
        onGarageFocus: (part) => {
          gameEngine.setGarageFocus(part);
          if (appMode === 'game' && gameEngine.getSnapshot().phase === 'garage') {
            renderGameSnapshot(gameEngine.getSnapshot(), 0);
          }
        },
        onPause: pauseGame,
        onResume: resumeGame,
        onRestart: restartGame,
        onRetryFromBoss: retryFromBoss,
        onSkipStageIntro: skipStageIntro,
        onReturnToTitle: returnToTitle,
        onWatchCinema: () => setAppMode('cinema'),
        onPlayGameFromCinema: () => {
          unlockAudio();
          setAppMode('game');
          if (gameEngine.getSnapshot().phase === 'paused') {
            resumeGame();
          }
        },
        onToggleMute: () => {
          unlockAudio();
          return gameAudio.toggleMute();
        },
        onCycleCamera: () => {
          gameEngine.cycleCameraMode();
          hasPrevGameViewProj = false;
          renderGameSnapshot(gameEngine.getSnapshot(), 0);
        },
        onTouchJump: () => {
          unlockAudio();
          pendingJump = true;
        },
        onTouchBell: () => {
          unlockAudio();
          pendingBell = true;
        },
        onTouchBoost: () => {
          unlockAudio();
          pendingBoost = true;
        },
        onTouchWave: () => {
          unlockAudio();
          pendingWave = true;
        }
      });

  gameUI?.setAppMode(appMode);
  gameUI?.setMuted(gameAudio.isMuted());

  // Wait until ALL Nano Banana 3 street + hero textures are loaded & decoded BEFORE precompilation & frame 0!
  const texturesReady = Promise.all([
    waitForStreetTextures(),
    waitForHeroTextures(),
    street.ready
  ]).then(() => undefined);

  await texturesReady;

  // Evaluate initial pose once so world matrices are valid, then precompile all shaders/MRT passes asynchronously!
  if (appMode === 'cinema') {
    renderAt(currentT);
  } else {
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }
  await post.compileAsync();
  await renderer.compileAsync(scene, camCtrl.camera);
  // 1 warm-up frame ensuring GPU pipelines & textures are 100% resident before frame 0 capture or playback!
  hasPrevGameViewProj = false;
  if (appMode === 'cinema') {
    renderAt(currentT);
  } else {
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }
  document.getElementById('rr-loader')?.remove();

  // Fast dual-backend lossless frame staging canvas (top-down RGBA, works identically on WebGPU & WebGL2!)
  let captureCanvas: HTMLCanvasElement | null = null;
  let captureCtx: CanvasRenderingContext2D | null = null;

  // True frame-time telemetry ring buffer (honest mean, median & p95!)
  const frameTimesMs = new Float32Array(120);
  const sortedScratch = new Float32Array(120);
  let frameCursor = 0;
  let frameSamples = 0;
  let lastRenderEnd = 0;
  let latestMeanMs = 0;
  let latestMedianMs = 0;
  let latestP95Ms = 0;

  function computeTelemetry(): void {
    if (frameSamples <= 0) return;
    let sum = 0;
    for (let i = 0; i < frameSamples; i++) {
      const v = frameTimesMs[i];
      sortedScratch[i] = v;
      sum += v;
    }
    const slice = sortedScratch.subarray(0, frameSamples);
    slice.sort();
    latestMeanMs = sum / frameSamples;
    const mid = Math.floor(frameSamples * 0.5);
    latestMedianMs =
      frameSamples % 2 === 1 ? slice[mid] : 0.5 * (slice[mid - 1] + slice[mid]);
    latestP95Ms = slice[Math.min(frameSamples - 1, Math.floor(frameSamples * 0.95))];
  }

  let hud: ReturnType<typeof createLookDevDrawer> | null = null;
  function ensureHud(initialOpen: boolean): ReturnType<typeof createLookDevDrawer> | null {
    if (isAnyCapture) return null;
    if (!hud) {
      hud = createLookDevDrawer({
        backend: backendLabel,
        quality,
        dustCount: street.dustCount,
        usesGpuComputeDust: street.usesGpuComputeDust,
        duration: activeDuration,
        initialOpen,
        initialExposure: renderer.toneMappingExposure,
        onExposure: (val) => {
          exposureOverride = val;
          lastExposureApplied = val;
          renderer.toneMappingExposure = val;
          if (appMode === 'cinema' && cinemaPaused) {
            renderAt(currentT);
          } else if (appMode === 'game' && gameEngine.getSnapshot().phase === 'paused') {
            renderGameSnapshot(gameEngine.getSnapshot(), 0);
          }
        },
        onBloom: (enabled) => {
          post.setBloomEnabled(enabled);
          if (appMode === 'cinema' && cinemaPaused) {
            renderAt(currentT);
          } else if (appMode === 'game' && gameEngine.getSnapshot().phase === 'paused') {
            renderGameSnapshot(gameEngine.getSnapshot(), 0);
          }
        },
        onPost: (enabled) => {
          postEnabledFlag = enabled;
          post.setPostEnabled(enabled);
          if (appMode === 'cinema' && cinemaPaused) {
            renderAt(currentT);
          } else if (appMode === 'game' && gameEngine.getSnapshot().phase === 'paused') {
            renderGameSnapshot(gameEngine.getSnapshot(), 0);
          }
        },
        onTogglePause: () => {
          if (appMode === 'cinema') {
            cinemaPaused = !cinemaPaused;
            return cinemaPaused;
          }
          if (gameEngine.getSnapshot().phase === 'playing') {
            pauseGame();
            return true;
          }
          if (gameEngine.getSnapshot().phase === 'paused') {
            resumeGame();
            return false;
          }
          return false;
        },
        onScrub: (t) => {
          if (appMode !== 'cinema') setAppMode('cinema');
          cinemaPaused = true;
          currentT = t;
          renderAt(currentT);
        }
      });
    }
    return hud;
  }

  if (showHud) {
    ensureHud(true);
  }

  // Authoritative THREE.Timer connected to document visibility (no raw performance.now() in animation loop!)
  const timer = new THREE.Timer();
  timer.connect(document);
  let isVisibleOnScreen = true;

  // Pause automatically when scrolled off-screen
  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      isVisibleOnScreen = entries.some((e) => e.isIntersecting);
    },
    { threshold: 0.01 }
  );
  intersectionObserver.observe(renderer.domElement);

  // ResizeObserver on canvas container (keeps both Cinema & Game cameras synced cleanly)
  const resizeObserver = new ResizeObserver(() => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const aspect = w / h;
    camCtrl.camera.aspect = aspect;
    camCtrl.camera.updateProjectionMatrix();
    gameCamera.setAspect(aspect);
    renderer.setSize(w, h);
    if (appMode === 'cinema') {
      renderAt(currentT);
    } else {
      renderGameSnapshot(gameEngine.getSnapshot(), 0);
    }
  });
  resizeObserver.observe(stageEl);

  // First pointer interaction unlocks Web Audio cleanly
  const onFirstPointerDown = () => {
    unlockAudio();
  };
  window.addEventListener('pointerdown', onFirstPointerDown, { passive: true });

  // Unified keyboard handler: preserves all Cinema shortcuts while powering responsive Game Mode controls!
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (e.code === 'KeyH' && !isAnyCapture) {
      if (!hud) {
        ensureHud(true);
      } else {
        hud.toggle();
      }
      return;
    }

    if (appMode === 'cinema') {
      if (e.code === 'Space') {
        e.preventDefault();
        cinemaPaused = !cinemaPaused;
      } else if (e.code === 'KeyR') {
        currentT = 0;
        renderAt(currentT);
      } else if (e.code === 'KeyC') {
        camCtrl.cycleCamera();
        renderAt(currentT);
      }
      return;
    }

    // Game Mode keyboard input
    unlockAudio();

    if (e.code === 'KeyM' && !e.repeat) {
      gameUI?.setMuted(gameAudio.toggleMute());
      return;
    }

    const snap = gameEngine.getSnapshot();
    const phase = snap.phase;

    if (phase === 'title') {
      if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
        e.preventDefault();
        startGame();
      } else if (e.code === 'KeyL' && !e.repeat) {
        e.preventDefault();
        openLevels();
      } else if (e.code === 'KeyG' && !e.repeat) {
        e.preventDefault();
        openGarage();
      }
      return;
    }

    if (phase === 'levels' || phase === 'garage') {
      if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        returnToTitle();
      } else if (e.code === 'Enter' && !e.repeat) {
        e.preventDefault();
        startGame();
      }
      return;
    }

    if (phase === 'paused') {
      if ((e.code === 'KeyP' || e.code === 'Escape' || e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
        e.preventDefault();
        resumeGame();
      } else if (e.code === 'KeyR' && !e.repeat) {
        e.preventDefault();
        restartGame();
      }
      return;
    }

    if (phase === 'victory') {
      if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
        e.preventDefault();
        launchNextLevel();
      } else if (e.code === 'KeyR' && !e.repeat) {
        e.preventDefault();
        restartGame();
      } else if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        openLevels();
      }
      return;
    }

    if (phase === 'gameover') {
      if (e.code === 'KeyB' && snap.canRetryFromBoss && !e.repeat) {
        e.preventDefault();
        retryFromBoss();
      } else if ((e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyR') && !e.repeat) {
        e.preventDefault();
        restartGame();
      } else if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        returnToTitle();
      }
      return;
    }

    // Active playing phase (controls remain 100% live during stage intro!)
    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        e.preventDefault();
        lastInputWasTouch = false;
        keys.left = true;
        if (!e.repeat) lastSteerDir = -1;
        break;
      case 'ArrowRight':
      case 'KeyD':
        e.preventDefault();
        lastInputWasTouch = false;
        keys.right = true;
        if (!e.repeat) lastSteerDir = 1;
        break;
      case 'Space':
      case 'ArrowUp':
      case 'KeyW':
        e.preventDefault();
        lastInputWasTouch = false;
        keys.jump = true;
        if (!e.repeat) pendingJump = true;
        break;
      case 'KeyB':
      case 'KeyE':
        lastInputWasTouch = false;
        keys.bell = true;
        if (!e.repeat) pendingBell = true;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        lastInputWasTouch = false;
        keys.boost = true;
        if (!e.repeat) pendingBoost = true;
        break;
      case 'KeyF':
      case 'KeyQ':
        lastInputWasTouch = false;
        keys.wave = true;
        if (!e.repeat) pendingWave = true;
        break;
      case 'KeyR':
        if (!e.repeat) {
          e.preventDefault();
          restartGame();
        }
        break;
      case 'Enter':
        if (snap.stats.stageIntroTimer > 0 && !e.repeat) {
          e.preventDefault();
          skipStageIntro();
        }
        break;
      case 'KeyC':
        if (!e.repeat) {
          gameEngine.cycleCameraMode();
          hasPrevGameViewProj = false;
        }
        break;
      case 'KeyP':
      case 'Escape':
        if (!e.repeat) {
          e.preventDefault();
          pauseGame();
        }
        break;
      default:
        break;
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        keys.left = false;
        lastSteerDir = keys.right ? 1 : 0;
        break;
      case 'ArrowRight':
      case 'KeyD':
        keys.right = false;
        lastSteerDir = keys.left ? -1 : 0;
        break;
      case 'Space':
      case 'ArrowUp':
      case 'KeyW':
        keys.jump = false;
        break;
      case 'KeyB':
      case 'KeyE':
        keys.bell = false;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        keys.boost = false;
        break;
      case 'KeyF':
      case 'KeyQ':
        keys.wave = false;
        break;
      default:
        break;
    }
  };

  const onWindowBlur = () => {
    keys.left = false;
    keys.right = false;
    keys.jump = false;
    keys.bell = false;
    keys.boost = false;
    keys.wave = false;
    lastSteerDir = 0;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);

  async function dispose(): Promise<void> {
    renderer.setAnimationLoop(null);
    timer.disconnect();
    window.removeEventListener('pointerdown', onFirstPointerDown);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
    reducedMotionMq.removeEventListener('change', onReducedMotionChange);
    resizeObserver.disconnect();
    intersectionObserver.disconnect();

    hud?.dispose();
    gameUI?.dispose();
    gameAudio.dispose();

    scene.remove(districts.root);
    districts.dispose();

    scene.remove(enemyVisuals.root);
    enemyVisuals.dispose();

    scene.remove(gameProps.root);
    gameProps.dispose();

    bike.dispose();

    post.dispose();
    for (let i = 0; i < districtPMREMs.length; i++) {
      districtPMREMs[i].dispose();
    }
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
      sunLight.shadow.map = null;
    }

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    const disposedTexs = new Set<THREE.Texture>();
    scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry && !disposedGeos.has(m.geometry)) {
        disposedGeos.add(m.geometry);
        m.geometry.dispose();
      }
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        if (!mat || disposedMats.has(mat)) continue;
        disposedMats.add(mat);
        for (const val of Object.values(mat as unknown as Record<string, unknown>)) {
          if (
            val &&
            typeof val === 'object' &&
            (val as THREE.Texture).isTexture &&
            !disposedTexs.has(val as THREE.Texture)
          ) {
            disposedTexs.add(val as THREE.Texture);
            (val as THREE.Texture).dispose();
          }
        }
        mat.dispose();
      }
    });

    await renderer.dispose();
    renderer.domElement.remove();
  }

  // Expose deterministic Cinema Mode frame stepper & honest telemetry diagnostics for Playwright QA
  window.__frogApp = {
    renderAt,
    async renderAndPushFrame(t: number, postUrl: string) {
      renderAt(t);
      const src = renderer.domElement;
      const w = src.width;
      const h = src.height;
      if (!captureCanvas || captureCanvas.width !== w || captureCanvas.height !== h) {
        captureCanvas = document.createElement('canvas');
        captureCanvas.width = w;
        captureCanvas.height = h;
        captureCtx = captureCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (!captureCtx) throw new Error('2D staging canvas unavailable');
      captureCtx.drawImage(src, 0, 0, w, h);
      const rgba = captureCtx.getImageData(0, 0, w, h).data;
      const res = await fetch(postUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: rgba
      });
      if (!res.ok) throw new Error(`Frame push failed: ${res.status}`);
    },
    setCameraOverride(cut) {
      camCtrl.overrideCut = cut;
    },
    setPostEnabled(enabled: boolean) {
      postEnabledFlag = enabled;
      post.setPostEnabled(enabled);
    },
    setBloomEnabled(enabled: boolean) {
      post.setBloomEnabled(enabled);
    },
    setExposure(val: number) {
      exposureOverride = val;
      lastExposureApplied = val;
      renderer.toneMappingExposure = val;
    },
    getDiagnostics(): AppDiagnostics {
      computeTelemetry();
      return {
        threeRevision: THREE.REVISION,
        backend: backendLabel,
        quality,
        shadowMapSize: activeShadowSize,
        dustCount: street.dustCount,
        usesGpuComputeDust: street.usesGpuComputeDust,
        drawCalls: renderer.info.render.drawCalls,
        triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        frameMeanMs: Number(latestMeanMs.toFixed(2)),
        frameMedianMs: Number(latestMedianMs.toFixed(2)),
        frameP95Ms: Number(latestP95Ms.toFixed(2)),
        reducedMotion: appMode === 'game' ? gameCamera.reducedMotion : camCtrl.reducedMotion,
        postEnabled: postEnabledFlag
      };
    },
    dispose,
    ready: texturesReady,
    duration: activeDuration,
    fps: FPS
  };

  // Expose deterministic Game Mode debug & Playwright QA hooks
  window.__frogGame = {
    getSnapshot: () => gameEngine.getSnapshot(),
    getStats: () => gameEngine.getSnapshot().stats,
    start: startGame,
    pause: pauseGame,
    resume: resumeGame,
    restart: restartGame,
    retryFromBoss,
    skipStageIntro,
    setGarageFocus: (part: BikeUpgradeKey | 'frame' | null) => {
      gameEngine.setGarageFocus(part);
      if (appMode === 'game') {
        renderGameSnapshot(gameEngine.getSnapshot(), 0);
      }
    },
    setAutoBoostAccessibility: (enabled: boolean) => {
      gameEngine.setAutoBoostAccessibility(enabled);
    },
    stepFrame: stepGameFrame,
    setMode: setAppMode,
    setCameraMode: (mode: GameCameraMode) => {
      gameEngine.setCameraMode(mode);
      hasPrevGameViewProj = false;
      gameCamera.resetCut();
    },
    selectLevel: (id: LevelId) => {
      clearGameInput();
      gameUI?.clearToasts();
      gameEngine.selectLevel(id);
      hasPrevGameViewProj = false;
      gameCamera.resetCut();
      if (appMode === 'game') {
        renderGameSnapshot(gameEngine.getSnapshot(), 0);
      }
    },
    openLevels,
    openGarage,
    buyUpgrade: (key: BikeUpgradeKey) => {
      const ok = gameEngine.buyUpgrade(key);
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
      return ok;
    },
    selectPaint: (id: BikePaintId) => {
      const ok = gameEngine.selectPaint(id);
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
      return ok;
    },
    grantCoins: (n: number) => {
      gameEngine.grantCoins(n);
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
    },
    unlockAllLevels: () => {
      gameEngine.unlockAllLevels();
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
    },
    spawnTestEnemy: (kind: EnemyKind, offsetZ?: number, x?: number) => {
      gameEngine.spawnTestEnemy(kind, offsetZ, x);
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
    },
    jumpToBoss: () => {
      clearGameInput();
      if (appMode !== 'game') {
        appMode = 'game';
        gameUI?.setAppMode('game');
      }
      districts.setVisible(true);
      gameProps.root.visible = true;
      enemyVisuals.root.visible = true;
      gameUI?.clearToasts();
      gameEngine.jumpToBoss();
      hasPrevGameViewProj = false;
      gameCamera.resetCut();
      gameAudio.setPaused(false);
      renderGameSnapshot(gameEngine.getSnapshot(), 0);
    },
    completeLevelNow: () => {
      clearGameInput();
      gameUI?.clearToasts();
      gameEngine.completeLevelNow();
      hasPrevGameViewProj = false;
      gameCamera.resetCut();
      if (appMode === 'game') renderGameSnapshot(gameEngine.getSnapshot(), 0);
    },
    triggerBell: () => {
      pendingBell = true;
    },
    triggerJump: () => {
      pendingJump = true;
    },
    triggerWave: () => {
      pendingWave = true;
    },
    triggerBoost: () => {
      pendingBoost = true;
    },
    setSteer: (axis: number) => {
      scriptSteerAxis = Number.isFinite(axis) ? Math.max(-1, Math.min(1, axis)) : 0;
    }
  };

  // Interactive playback loop using renderer.setAnimationLoop + THREE.Timer (disabled in offline capture mode!)
  if (!isAnyCapture) {
    renderer.setAnimationLoop((ts) => {
      // Always update THREE.Timer BEFORE paused/off-screen guard so resuming never injects a dt jump!
      timer.update(ts);
      if (!isVisibleOnScreen) return;
      const dt = Math.min(timer.getDelta(), 0.05);

      const tStart = ts;
      let displayTime = currentT;
      let displayPaused = cinemaPaused;

      if (appMode === 'cinema') {
        if (cinemaPaused) return;
        currentT = (currentT + dt) % activeDuration;
        renderAt(currentT);
        displayTime = currentT;
        displayPaused = cinemaPaused;
      } else {
        pollGamepad();
        const curPhase = gameEngine.getSnapshot().phase;
        if (curPhase === 'paused') return;
        const snap = stepGameFrame(dt);
        displayTime = snap.elapsed % activeDuration;
        displayPaused = false;
      }

      if (lastRenderEnd > 0) {
        const frameMs = Math.max(0.1, tStart - lastRenderEnd);
        frameTimesMs[frameCursor] = frameMs;
        frameCursor = (frameCursor + 1) % frameTimesMs.length;
        if (frameSamples < frameTimesMs.length) frameSamples++;
      }
      lastRenderEnd = ts;

      if (hud && hud.isVisible() && frameSamples > 2) {
        computeTelemetry();
        hud.update(
          displayTime,
          latestMeanMs,
          latestMedianMs,
          latestP95Ms,
          renderer.info.render.drawCalls,
          activeShadowSize,
          displayPaused
        );
      }
    });
  }
}

void init().catch((err) => {
  console.error('Failed to initialize frog-bike-street:', err);
});
