import * as THREE from 'three/webgpu';
import { Fn, abs, clamp, dot, max, mix, normalize, positionLocal, pow, smoothstep, vec3 } from 'three/tsl';
import { createBicycle } from './bike.ts';
import { createFrog } from './frog.ts';
import { createStreet, SUN_DIRECTION, TILE_LENGTH } from './street.ts';
import { CAMERA_FAR, CAMERA_NEAR, createCinematicCamera } from './camera.ts';
import { createCinematicPostPipeline, type QualityTier } from './postprocess.ts';
import { waitForHeroTextures } from './heroTextures.ts';
import { waitForStreetTextures } from './streetTextures.ts';
import {
  FPS,
  LOOP_DURATION,
  getBikeKinematics,
  getCameraCut,
  getFrogActionState,
  type CameraCutId
} from './timeline.ts';
import { createGameEngine } from './game/state.ts';
import { createGameCamera } from './game/camera.ts';
import { createGameWorldProps } from './game/props.ts';
import { createGameAudio } from './game/audio.ts';
import { createGameUI } from './game/ui.ts';
import type { GameCameraMode, GameInput, GameSnapshot } from './game/types.ts';

type AppMode = 'game' | 'cinema';

interface AppDiagnostics {
  threeRevision: string;
  backend: 'WebGPU' | 'WebGL2';
  quality: QualityTier;
  dustCount: number;
  usesGpuComputeDust: boolean;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  reducedMotion: boolean;
  postEnabled: boolean;
}

interface FrogGameDebugAPI {
  getSnapshot(): GameSnapshot;
  start(): void;
  pause(): void;
  resume(): void;
  restart(): void;
  stepFrame(dt: number, partialInput?: Partial<GameInput>): GameSnapshot;
  setMode(mode: AppMode): void;
  setCameraMode(mode: GameCameraMode): void;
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

/** Build procedural golden-hour European sky + street-bounce PMREM environment map via pure TSL node graph. */
function buildGoldenHourPMREM(renderer: THREE.WebGPURenderer): THREE.RenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envDomeGeo = new THREE.SphereGeometry(20, 24, 16);
  const sunDirNode = vec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z);

  const envDomeMat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide
  });

  envDomeMat.colorNode = Fn(() => {
    const d = normalize(positionLocal).toVar();
    // Deep warm terracotta bounce vs dramatic cool Mediterranean cobalt shadow sky (zero milky ambient wash!)
    const ground = vec3(0.18, 0.12, 0.08);
    const horizon = vec3(0.92, 0.54, 0.25);
    const zenith = vec3(0.13, 0.32, 0.78);
    const sky = mix(horizon, zenith, pow(clamp(d.y, 0.0, 1.0), 0.48));
    const col = mix(ground, sky, smoothstep(-0.12, 0.14, d.y)).toVar();
    // Warm muted European ochre bounce along +/-X corridor walls
    const sideWall = abs(d.x).mul(abs(d.y).oneMinus());
    col.assign(mix(col, vec3(0.46, 0.29, 0.17), sideWall.mul(0.36)));
    // Crisp radiant golden-hour solar highlight for chrome spokes, brass bell & wet frog corneas!
    const sd = max(dot(d, sunDirNode), 0.0);
    col.addAssign(vec3(4.6, 2.8, 1.25).mul(pow(sd, 30.0)));
    return col;
  })();

  const envMesh = new THREE.Mesh(envDomeGeo, envDomeMat);
  envScene.add(envMesh);
  const envRT = pmrem.fromScene(envScene, 0.03);
  envDomeGeo.dispose();
  envDomeMat.dispose();
  pmrem.dispose();
  return envRT;
}

/** Optional minimal collapsible look-dev drawer (hidden by default; press H or ?hud=1 to open). */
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
    'background:rgba(16,20,26,0.82)',
    'backdrop-filter:blur(8px)',
    'border:1px solid rgba(255,220,160,0.22)',
    'border-radius:10px',
    'padding:10px 12px',
    'width:248px',
    'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
    `display:${opts.initialOpen ? 'block' : 'none'}`
  ].join(';');

  wrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-weight:600;color:#FFCF86">
      <span>FROG-BIKE r${THREE.REVISION} · ${opts.backend}</span>
      <span style="opacity:.7;font-size:11px">[H]</span>
    </div>
    <div id="ld-stats" style="font-size:11px;opacity:.9;margin-bottom:8px;white-space:pre"></div>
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
    update(t: number, fps: number, p95Ms: number, drawCalls: number, paused: boolean) {
      if (!visible) return;
      statsEl.textContent =
        `Tier: ${opts.quality} | ComputeDust: ${opts.usesGpuComputeDust ? opts.dustCount : 'fallback'}\n` +
        `FPS: ${fps.toFixed(1)} | p95: ${p95Ms.toFixed(2)}ms | Calls: ${drawCalls}`;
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
  const showHud = !isAnyCapture && params.get('hud') === '1';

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

  // Quality tier: High on WebGPU desktop / capture, Medium on WebGL2 desktop, Low on narrow weak mobile
  const quality: QualityTier = isAnyCapture
    ? 'high'
    : isWebGPU
      ? 'high'
      : window.innerWidth < 640
        ? 'low'
        : 'medium';

  const dprCap = quality === 'low' ? 1.5 : 2.0;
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

  // --- 2. PROCEDURAL GOLDEN-HOUR PMREM IBL (NO global HemisphereLight double-counting!) ---
  const envRT = buildGoldenHourPMREM(renderer);
  scene.environment = envRT.texture;
  // Crisp key-to-fill ratio (~8:1) so cool cobalt shadows & GTAO crevices carve dramatic Pixar depth!
  scene.environmentIntensity = 0.42;

  // --- 3. TEXEL-SNAPPED DIRECTIONAL MORNING SUN + POOLED LOCAL PRACTICAL SHOP BOUNCE ---
  // Rectangular shadow frustum covers +/-22m across street & ~174m along street so building shadows NEVER clip or slide forward!
  const shadowSize = quality === 'high' ? 4096 : quality === 'medium' ? 2048 : 1024;
  const shadowHalfU = 22.0;
  const shadowHalfV = 34.0;
  const shadowTexelU = (shadowHalfU * 2) / shadowSize;
  const shadowTexelV = (shadowHalfV * 2) / shadowSize;

  const sunLight = new THREE.DirectionalLight('#FFBA60', 3.45);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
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

  // Precomputed orthonormal sun-camera basis for exact world-space texel snapping (zero shadow-edge crawl!)
  const sunUpWorld = new THREE.Vector3(0, 1, 0);
  const sunRightAxis = new THREE.Vector3().crossVectors(sunUpWorld, SUN_DIRECTION).normalize();
  const sunUpAxis = new THREE.Vector3().crossVectors(SUN_DIRECTION, sunRightAxis).normalize();
  const rawSunTarget = new THREE.Vector3();
  const snappedSunTarget = new THREE.Vector3();

  // Subtle cool opposite sky-rim accent so shaded facial planes read velvety & sculptural
  const frogFillLight = new THREE.DirectionalLight('#8EB5EE', 0.14);
  frogFillLight.position.set(9, 5, 4);
  scene.add(frogFillLight);

  // Two pooled local motivated warm practical shopfront/lantern bounce lights (fixed count, recycled on tile cadence!)
  const practicalLeft = new THREE.PointLight('#FFB85C', 1.35, 9.5, 1.8);
  const practicalRight = new THREE.PointLight('#FFB85C', 1.35, 9.5, 1.8);
  scene.add(practicalLeft, practicalRight);

  function updateLightingForBike(bx: number, bz: number): void {
    // Center shadow box gently ahead of rider & pull sun 120m along SUN_DIRECTION (y=47m > all rooftops!) so ZERO shadow edges slide!
    rawSunTarget.set(bx, 0.5, bz + 12.0);
    const uProj = rawSunTarget.dot(sunRightAxis);
    const vProj = rawSunTarget.dot(sunUpAxis);
    const dProj = rawSunTarget.dot(SUN_DIRECTION);
    const uSnap = Math.round(uProj / shadowTexelU) * shadowTexelU;
    const vSnap = Math.round(vProj / shadowTexelV) * shadowTexelV;
    snappedSunTarget
      .copy(sunRightAxis)
      .multiplyScalar(uSnap)
      .addScaledVector(sunUpAxis, vSnap)
      .addScaledVector(SUN_DIRECTION, dProj);
    sunLight.target.position.copy(snappedSunTarget);
    sunLight.position.copy(snappedSunTarget).addScaledVector(SUN_DIRECTION, 120.0);
    sunLight.target.updateMatrixWorld();

    // Recycle the two warm motivated practical shopfront lights cleanly along street cadence
    const practicalTileZ = Math.round(bz / (TILE_LENGTH * 0.5)) * (TILE_LENGTH * 0.5);
    practicalLeft.position.set(4.55, 2.85, practicalTileZ + 1.5);
    practicalRight.position.set(-4.55, 2.85, practicalTileZ - 2.5);
  }

  // --- 4. BUILD WORLD, BICYCLE, HERO FROG & POOLED GAME PROPS ---
  const street = createStreet(activeDuration, isWebGPU);
  scene.add(street.root);

  const bike = createBicycle();
  scene.add(bike.root);

  const frog = createFrog();
  // Mount frog inside bike.frameGroup so frog leans & bunny-hops naturally with the bicycle!
  bike.frameGroup.add(frog.root);

  const gameProps = createGameWorldProps();
  gameProps.root.visible = appMode === 'game';
  scene.add(gameProps.root);

  // --- 5. CINEMATIC + GAME CAMERAS & SHARED WEBGPU RENDERPIPELINE ---
  const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const initialReducedMotion = !isAnyCapture && reducedMotionMq.matches;
  const initialAspect = window.innerWidth / Math.max(1, window.innerHeight);

  const camCtrl = createCinematicCamera(initialAspect, activeDuration, initialReducedMotion);
  const gameCamera = createGameCamera(initialAspect, initialReducedMotion);

  const onReducedMotionChange = (ev: MediaQueryListEvent) => {
    const rm = !isAnyCapture && ev.matches;
    camCtrl.reducedMotion = rm;
    gameCamera.reducedMotion = rm;
  };
  reducedMotionMq.addEventListener('change', onReducedMotionChange);

  // Shared RenderPipeline bound once to camCtrl.camera; Game Mode mirrors gameCamera onto camCtrl.camera with zero recompile!
  const post = createCinematicPostPipeline(renderer, scene, camCtrl.camera, quality, initialPostEnabled);
  let lastCinemaFov = camCtrl.camera.fov;

  // --- 6. GAME ENGINE, PROCEDURAL AUDIO & PAINTERLY GAME UI ---
  const gameEngine = createGameEngine(
    Number.isFinite(seedParam) ? seedParam : undefined
  );
  const gameAudio = createGameAudio();
  if (appMode === 'cinema') {
    gameAudio.setPaused(true);
  }

  // Input state for Game Mode (keyboard + touch + programmatic QA hooks)
  const keys = {
    left: false,
    right: false,
    jump: false,
    bell: false,
    boost: false,
    wave: false
  };
  let pendingJump = false;
  let pendingBell = false;
  let pendingBoost = false;
  let pendingWave = false;
  let scriptSteerAxis = 0;

  const inputScratch: GameInput = {
    steerLeft: false,
    steerRight: false,
    steerAxis: 0,
    jumpPressed: false,
    bellPressed: false,
    boostPressed: false,
    wavePressed: false
  };

  function clearGameInput(): void {
    keys.left = false;
    keys.right = false;
    keys.jump = false;
    keys.bell = false;
    keys.boost = false;
    keys.wave = false;
    pendingJump = false;
    pendingBell = false;
    pendingBoost = false;
    pendingWave = false;
    scriptSteerAxis = 0;
  }

  function unlockAudio(): void {
    if (!isCaptureMode) {
      gameAudio.unlock();
    }
  }

  // Reusable zero-GC matrices & camera scratch for exact velocity motion blur in both Cinema & Game Modes
  const currViewProj = new THREE.Matrix4();
  const currProjInv = new THREE.Matrix4();
  const prevViewProj = new THREE.Matrix4();
  const prevGameViewProj = new THREE.Matrix4();
  let hasPrevGameViewProj = false;

  const prevCam = new THREE.PerspectiveCamera(38, initialAspect, CAMERA_NEAR, CAMERA_FAR);
  const tmpPrevPos = new THREE.Vector3();
  const tmpPrevTarget = new THREE.Vector3();
  const tmpFacePos = new THREE.Vector3();

  // --- 7. CINEMA MODE RENDER PATH (100% deterministic preservation for capture & ?t= inspection!) ---
  function renderAt(tRaw: number): void {
    renderer.info.reset();
    const t = ((tRaw % activeDuration) + activeDuration) % activeDuration;

    // Ensure zero gameplay props or squash/invuln residue leak into Cinema Mode
    gameProps.root.visible = false;
    bike.frameGroup.visible = true;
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
    updateLightingForBike(kin.x, kin.z);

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

    // Phase 8: Render WebGPU/TSL RenderPipeline (GTAO -> 4x MSAA HDR MRT -> MotionBlur+DoF -> Bloom -> renderOutput -> FXAA)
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

  // --- 8. GAME MODE RENDER PATH (shared WebGPU RenderPipeline + PMREM + GTAO + Bloom + DoF + Motion Blur) ---
  function renderGameSnapshot(snap: GameSnapshot, dt: number): void {
    renderer.info.reset();
    gameProps.root.visible = true;

    // 1. Bicycle kinematics + bunny-hop elevation, takeoff/landing pitch, and volume-preserving squash-and-stretch!
    bike.update(snap.kinematics, snap.frogAction.bellFlick);
    bike.root.position.y = snap.jumpY;
    bike.frameGroup.rotation.x = snap.jumpPitch;
    const sy = Math.max(0.76, Math.min(1.20, 1.0 + snap.squash));
    const sxz = 1.0 / Math.sqrt(sy);
    bike.frameGroup.scale.set(sxz, sy, sxz);
    bike.root.updateMatrixWorld(true);

    // 2. Hero frog IK + expressions updated AFTER bike world matrices include bunny-hop & squash!
    frog.update(snap.elapsed, snap.kinematics.crankAngle, bike, snap.frogAction);

    // 3. Subtle arcade invulnerability blink on hit (visible ~72% of each cycle; never stuck hidden!)
    const invulnHide =
      snap.phase === 'playing' &&
      snap.stats.invulnTimer > 0 &&
      Math.sin(snap.stats.invulnTimer * 36.0) < -0.62;
    bike.frameGroup.visible = !invulnHide;

    // 4. Street tiles, GPU compute dust, pooled game props, texel-snapped sun & audio/UI sync
    street.update(snap.elapsed, snap.kinematics.z, renderer);
    gameProps.sync(snap, dt);
    updateLightingForBike(snap.kinematics.x, snap.kinematics.z);
    gameAudio.update(snap, dt);
    gameUI?.update(snap, dt);

    // 5. Responsive Game Camera synced onto the shared RenderPipeline camera
    const shot = gameCamera.update(dt, snap, bike, frog);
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

  function buildGameInput(partial?: Partial<GameInput>): GameInput {
    const touch = gameUI?.getTouchInput();
    const touchSteerLeft = touch?.steerLeft ?? false;
    const touchSteerRight = touch?.steerRight ?? false;
    const touchDragAxis = touch?.dragSteerAxis ?? 0;
    const touchBoost = touch?.boostHeld ?? false;

    const analogAxis = scriptSteerAxis !== 0 ? scriptSteerAxis : touchDragAxis;

    inputScratch.steerLeft = partial?.steerLeft ?? (keys.left || touchSteerLeft);
    inputScratch.steerRight = partial?.steerRight ?? (keys.right || touchSteerRight);
    inputScratch.steerAxis = partial?.steerAxis ?? analogAxis;
    inputScratch.jumpPressed = partial?.jumpPressed ?? (keys.jump || pendingJump);
    inputScratch.bellPressed = partial?.bellPressed ?? (keys.bell || pendingBell);
    inputScratch.boostPressed = partial?.boostPressed ?? (keys.boost || touchBoost || pendingBoost);
    inputScratch.wavePressed = partial?.wavePressed ?? (keys.wave || pendingWave);

    pendingJump = false;
    pendingBell = false;
    pendingBoost = false;
    pendingWave = false;
    return inputScratch;
  }

  function stepGameFrame(dt: number, partialInput?: Partial<GameInput>): GameSnapshot {
    const input = buildGameInput(partialInput);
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
      gameProps.root.visible = false;
      gameAudio.setPaused(true);
      cinemaPaused = false;
      renderAt(currentT);
    } else {
      gameProps.root.visible = true;
      const snap = gameEngine.getSnapshot();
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
    gameProps.root.visible = true;
    gameEngine.start();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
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
    gameProps.root.visible = true;
    gameEngine.restart();
    gameCamera.resetCut();
    hasPrevGameViewProj = false;
    gameAudio.setPaused(false);
    renderGameSnapshot(gameEngine.getSnapshot(), 0);
  }

  function returnToTitle(): void {
    clearGameInput();
    if (appMode !== 'game') {
      appMode = 'game';
      gameUI?.setAppMode('game');
    }
    gameProps.root.visible = true;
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
        onPause: pauseGame,
        onResume: resumeGame,
        onRestart: restartGame,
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

  // Frame-time ring buffer for honest p95 look-dev telemetry
  const frameTimesMs = new Float32Array(120);
  let frameCursor = 0;
  let frameSamples = 0;
  let lastRenderEnd = 0;

  const hud = isAnyCapture
    ? null
    : createLookDevDrawer({
        backend: backendLabel,
        quality,
        dustCount: street.dustCount,
        usesGpuComputeDust: street.usesGpuComputeDust,
        duration: activeDuration,
        initialOpen: showHud,
        initialExposure: renderer.toneMappingExposure,
        onExposure: (val) => {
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

    if (e.code === 'KeyH' && hud) {
      hud.toggle();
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

    const phase = gameEngine.getSnapshot().phase;

    if (phase === 'title') {
      if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) {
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

    if (phase === 'gameover') {
      if ((e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyR') && !e.repeat) {
        e.preventDefault();
        restartGame();
      } else if (e.code === 'Escape' && !e.repeat) {
        e.preventDefault();
        returnToTitle();
      }
      return;
    }

    // Active playing phase
    switch (e.code) {
      case 'ArrowLeft':
      case 'KeyA':
        e.preventDefault();
        keys.left = true;
        break;
      case 'ArrowRight':
      case 'KeyD':
        e.preventDefault();
        keys.right = true;
        break;
      case 'Space':
      case 'ArrowUp':
      case 'KeyW':
        e.preventDefault();
        keys.jump = true;
        if (!e.repeat) pendingJump = true;
        break;
      case 'KeyB':
      case 'KeyE':
        keys.bell = true;
        if (!e.repeat) pendingBell = true;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        keys.boost = true;
        if (!e.repeat) pendingBoost = true;
        break;
      case 'KeyF':
      case 'KeyQ':
        keys.wave = true;
        if (!e.repeat) pendingWave = true;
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
        break;
      case 'ArrowRight':
      case 'KeyD':
        keys.right = false;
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

    scene.remove(gameProps.root);
    gameProps.dispose();

    post.dispose();
    envRT.dispose();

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
          if (val && typeof val === 'object' && (val as THREE.Texture).isTexture && !disposedTexs.has(val as THREE.Texture)) {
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

  // Expose deterministic Cinema Mode frame stepper & diagnostics for Playwright capture and automated QA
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
      renderer.toneMappingExposure = val;
    },
    getDiagnostics(): AppDiagnostics {
      return {
        threeRevision: THREE.REVISION,
        backend: backendLabel,
        quality,
        dustCount: street.dustCount,
        usesGpuComputeDust: street.usesGpuComputeDust,
        drawCalls: renderer.info.render.drawCalls,
        triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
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
    start: startGame,
    pause: pauseGame,
    resume: resumeGame,
    restart: restartGame,
    stepFrame: stepGameFrame,
    setMode: setAppMode,
    setCameraMode: (mode: GameCameraMode) => {
      gameEngine.setCameraMode(mode);
      hasPrevGameViewProj = false;
      gameCamera.resetCut();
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
    const sortedScratch = new Float32Array(120);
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
        for (let i = 0; i < frameSamples; i++) sortedScratch[i] = frameTimesMs[i];
        const slice = sortedScratch.subarray(0, frameSamples);
        slice.sort();
        const p95 = slice[Math.min(frameSamples - 1, Math.floor(frameSamples * 0.95))];
        const avg = slice[Math.floor(frameSamples * 0.5)];
        hud.update(displayTime, 1000 / Math.max(1, avg), p95, renderer.info.render.drawCalls, displayPaused);
      }
    });
  }
}

void init().catch((err) => {
  console.error('Failed to initialize frog-bike-street:', err);
});
