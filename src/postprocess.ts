import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  atan,
  builtinAOContext,
  clamp,
  convertToTexture,
  dot,
  emissive,
  float,
  floor,
  fract,
  getScreenPositionFromClip,
  getViewPosition,
  int,
  interleavedGradientNoise,
  length,
  max,
  min,
  mix,
  mrt,
  normalView,
  output,
  pass,
  perspectiveDepthToViewZ,
  pow,
  renderOutput,
  screenSize,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
  viewportCoordinate
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bilateralBlur } from 'three/addons/tsl/display/BilateralBlurNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';

export type QualityTier = 'high' | 'medium' | 'low';

export interface PostProcessUniforms {
  time: number;
  focusDistance: number;
  dofStrength: number;
  motionBlurStrength: number;
  heroProtectDist: number;
  currProjInv: THREE.Matrix4;
  currCamWorld: THREE.Matrix4;
  prevViewProj: THREE.Matrix4;
  cameraNear: number;
  cameraFar: number;
}

export interface CinematicPostPipeline {
  readonly pipeline: THREE.RenderPipeline;
  readonly scenePass: ReturnType<typeof pass>;
  readonly prePass: ReturnType<typeof pass>;
  setPostEnabled(enabled: boolean): void;
  setBloomEnabled(enabled: boolean): void;
  setGtaoStrength(strength: number): void;
  setGameFx(enabled: boolean): void;
  setSpeedLines(boostStrength: number, flowStrength: number, boostIgnitionPulse?: number): void;
  setBoostIgnitionPulse(pulse: number): void;
  setReducedMotion(reduced: boolean): void;
  setGameplayPerfMode(isGame: boolean): void;
  setColorGrade(
    coolShadow: [number, number, number],
    warmHighlight: [number, number, number],
    bloomStrength: number
  ): void;
  compileAsync(): Promise<void>;
  render(params: PostProcessUniforms): void;
  dispose(): void;
}

/**
 * Cinema-grade Three.js r187 WebGPU/TSL `RenderPipeline` with MRT, GTAO & single HDR→LDR tone mapping:
 *
 *   1. Opaque `prePass` (`normalView` + hardware depth, `transparent = false`)
 *   2. Half-res `GTAONode` → edge-preserving `BilateralBlurNode` → applied strictly to indirect lighting via `builtinAOContext`
 *   3. 4x MSAA Linear HDR `scenePass` with MRT `{ output, emissive }` (keeps bicycle spokes razor-sharp, zero TRAA cut ghosting!)
 *   4. Linear HDR deterministic camera-reprojection velocity motion blur (hero-protected, zeroed on cuts) + 12-tap golden-angle DoF bokeh
 *   5. Selective golden-hour halation `BloomNode` (warm golden-peach mip tints, fed from bright highlights + strong MRT emissives)
 *   6. Exact single tone-map & sRGB transform via `renderOutput()` (`pipeline.outputColorTransform = false` — zero double tone-mapping!)
 *   7. Display-space LDR `FXAA` + restrained edge-only chromatic aberration + cinema vignette + micro-grain + IGN blue-noise dither
 */
export function createCinematicPostPipeline(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  quality: QualityTier,
  initialPostEnabled = true
): CinematicPostPipeline {
  const pipeline = new THREE.RenderPipeline(renderer);
  // Explicit HDR -> LDR ordering via renderOutput() prevents double tone mapping!
  pipeline.outputColorTransform = false;

  // Tunable per-frame uniforms (mutating .value avoids any shader recompilation!)
  const uTime = uniform(0.0);
  const uCameraNear = uniform(camera.near);
  const uCameraFar = uniform(camera.far);
  const uFocusDist = uniform(2.2);
  const uDofStrength = uniform(0.35);
  const uMotionBlurStrength = uniform(0.25);
  const uHeroProtectDist = uniform(3.5);
  const uCurrProjInv = uniform(new THREE.Matrix4());
  const uCurrCamWorld = uniform(new THREE.Matrix4());
  const uPrevViewProj = uniform(new THREE.Matrix4());
  const uBloomMix = uniform(1.0);
  const uGtaoMix = uniform(initialPostEnabled && quality !== 'low' ? 1.0 : 0.0);
  // Game-only FX gate (0.0 in Cinema Mode -> 100% pixel-faithful golden-hour look; 1.0 in Game Mode)
  const uGameFx = uniform(0.0);
  const uSpeedLines = uniform(0.0);
  const uBoostIgnitionPulse = uniform(0.0);
  const uFlowStrength = uniform(0.0);
  const uReducedMotion = uniform(0.0);
  // Vector3 uniforms avoid accidental color-space conversion and match baseline golden-hour values exactly!
  const uCoolShadow = uniform(new THREE.Vector3(0.84, 0.93, 1.15));
  const uWarmSun = uniform(new THREE.Vector3(1.08, 1.0, 0.9));

  // --- STAGE 1: Opaque Depth + View-Space Normal Pre-Pass (for GTAO, DoF & Velocity Motion Blur) ---
  const prePass = pass(scene, camera, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    type: THREE.HalfFloatType
  });
  // Exclude transparent sunbeams & dust motes so opaque depth/normals stay 100% crisp!
  prePass.transparent = false;
  prePass.setMRT(mrt({ output: normalView }));
  const prePassNormal = prePass.getTextureNode('output');
  const prePassDepth = prePass.getTextureNode('depth');

  // --- STAGE 2: Ground-Truth Ambient Occlusion (GTAO) + Edge-Preserving Bilateral Blur ---
  const aoPass = ao(prePassDepth, prePassNormal, camera);
  aoPass.resolutionScale = 0.5;
  aoPass.radius.value = 0.58;
  aoPass.thickness.value = 1.30;
  aoPass.distanceExponent.value = 1.25;
  aoPass.distanceFallOff.value = 0.85;
  aoPass.scale.value = 1.48;
  aoPass.samples.value = quality === 'high' ? 16 : 8;

  const aoBlurred = bilateralBlur(aoPass.getTextureNode(), vec2(1.5, 1.5), 3, 0.14);
  const aoTex = aoBlurred.getTextureNode();

  // --- STAGE 3: Linear HDR Main Scene Pass (4x MSAA + MRT output & emissive) ---
  const scenePass = pass(scene, camera, {
    samples: quality === 'low' ? 0 : 4,
    type: THREE.HalfFloatType
  });
  scenePass.setMRT(mrt({ output, emissive }));

  // Integrate GTAO strictly into indirect/IBL lighting (never darkens direct sunlight or emissives!)
  const gtaoFactor = mix(float(1.0), aoTex.sample(screenUV).r, uGtaoMix);
  const aoContextNode = builtinAOContext(gtaoFactor);
  scenePass.contextNode = initialPostEnabled && quality !== 'low' ? aoContextNode : null;

  const sceneColor = scenePass.getTextureNode('output');
  const sceneEmissive = scenePass.getTextureNode('emissive');

  // --- STAGE 4: Linear HDR Velocity Motion Blur + Shallow Depth-of-Field Bokeh ---
  const readRawDepth = (sampleUv: any) => prePassDepth.sample(clamp(sampleUv, float(0.001), float(0.999))).r;
  const readLinearDepth = (rawD: any) => perspectiveDepthToViewZ(rawD, uCameraNear, uCameraFar).negate();

  const POISSON: ReadonlyArray<[number, number]> = [
    [0.28, 0.05],
    [-0.18, 0.34],
    [-0.34, -0.22],
    [0.24, -0.36],
    [0.62, 0.18],
    [0.14, 0.66],
    [-0.56, 0.42],
    [-0.68, -0.14],
    [-0.32, -0.66],
    [0.36, -0.64],
    [0.88, -0.22],
    [0.46, 0.80]
  ];

  const dofVelNode = Fn(() => {
    const uv0 = screenUV.toVar();
    const rawD = readRawDepth(uv0).toVar();
    const linD = readLinearDepth(rawD).toVar();
    const baseCol = sceneColor.sample(uv0).rgb.toVar();
    const accum = baseCol.toVar();

    // 4A. Deterministic camera-reprojection velocity motion blur (IGN-jittered, hero-protected, disabled in reducedMotion!)
    const effMbStrength = uMotionBlurStrength.mul(float(1.0).sub(uReducedMotion));
    If(effMbStrength.greaterThan(0.01).and(rawD.lessThan(0.9999)), () => {
      const viewPos = getViewPosition(uv0, rawD, uCurrProjInv);
      const worldPos = uCurrCamWorld.mul(vec4(viewPos, 1.0)).xyz.toVar();
      const prevClip = uPrevViewProj.mul(vec4(worldPos, 1.0));
      const prevUv = getScreenPositionFromClip(prevClip);
      const vel = uv0.sub(prevUv).mul(effMbStrength).toVar();

      const isGround = float(1.0).sub(smoothstep(float(0.05), float(0.22), worldPos.y));
      const heroMask = smoothstep(uHeroProtectDist.mul(0.80), uHeroProtectDist.mul(1.15), linD);
      const blurWeight = max(heroMask, isGround.mul(smoothstep(float(0.45), float(0.95), linD)));
      // In Game Mode gently emphasize peripheral rush while keeping central sightline crystal-sharp
      const periphScale = mix(
        float(1.0),
        float(0.28).add(smoothstep(float(0.16), float(0.56), length(uv0.sub(0.5))).mul(0.72)),
        uGameFx
      );
      vel.mulAssign(blurWeight.mul(periphScale));

      const velLen = length(vel).toVar();
      const maxVel = mix(float(0.032), float(0.016), uGameFx);
      If(velLen.greaterThan(maxVel), () => {
        vel.mulAssign(maxVel.div(max(velLen, float(1e-5))));
      });

      If(velLen.greaterThan(0.0008), () => {
        const mbSum = baseCol.toVar();
        const mbW = float(1.0).toVar();
        // Centered sample offsets + IGN jitter eliminate stepped ghost copies!
        const jitter = interleavedGradientNoise(viewportCoordinate.xy).sub(0.5);
        If(uGameFx.greaterThan(0.5), () => {
          Loop({ start: int(0), end: int(4), type: 'int', condition: '<' }, ({ i: mbi }) => {
            const fi = float(mbi).add(0.5).add(jitter).div(4.0).sub(0.5).mul(2.0);
            const suv = clamp(uv0.add(vel.mul(fi)), float(0.002), float(0.998)).toVar();
            const sLin = readLinearDepth(readRawDepth(suv));
            const w = smoothstep(float(0.0), float(0.45), sLin.sub(linD).add(0.45)).toVar();
            mbSum.addAssign(sceneColor.sample(suv).rgb.mul(w));
            mbW.addAssign(w);
          });
        }).Else(() => {
          Loop({ start: int(0), end: int(7), type: 'int', condition: '<' }, ({ i: mbi }) => {
            const fi = float(mbi).add(0.5).add(jitter).div(7.0).sub(0.5).mul(2.0);
            const suv = clamp(uv0.add(vel.mul(fi)), float(0.002), float(0.998)).toVar();
            const sLin = readLinearDepth(readRawDepth(suv));
            const w = smoothstep(float(0.0), float(0.45), sLin.sub(linD).add(0.45)).toVar();
            mbSum.addAssign(sceneColor.sample(suv).rgb.mul(w));
            mbW.addAssign(w);
          });
        });
        accum.assign(mbSum.div(mbW));
      });
    });

    // 4B. Shallow Depth of Field Bokeh (cleanly bypassed when uDofStrength <= 0.01 with zero shader recompiles!)
    If(uDofStrength.greaterThan(0.01), () => {
      const distDiff = linD.sub(uFocusDist).abs();
      const bgScale = linD.greaterThan(uFocusDist).select(float(1.0), float(0.45));
      const coc = clamp(distDiff.div(max(linD, float(0.5))).mul(uDofStrength).mul(bgScale).mul(1.35), float(0.0), float(1.0)).toVar();

      If(coc.greaterThan(0.04), () => {
        const texel = vec2(1.0).div(screenSize).toVar();
        const radius = coc.mul(8.5).toVar();
        const dofSum = accum.toVar();
        const dofW = float(1.0).toVar();

        for (let i = 0; i < POISSON.length; i++) {
          const [px, py] = POISSON[i];
          const suv = clamp(uv0.add(vec2(px, py).mul(radius).mul(texel)), float(0.002), float(0.998)).toVar();
          const sLin = readLinearDepth(readRawDepth(suv)).toVar();
          const sCoc = clamp(sLin.sub(uFocusDist).abs().div(max(sLin, float(0.5))).mul(uDofStrength).mul(1.35), float(0.0), float(1.0));
          const w = sLin.lessThan(linD.sub(0.18)).select(smoothstep(float(0.05), float(0.35), sCoc), float(1.0)).toVar();
          const sc = sceneColor.sample(suv).rgb.toVar();
          const lum = dot(sc, vec3(0.2126, 0.7152, 0.0722));
          w.mulAssign(float(1.0).add(smoothstep(float(0.85), float(2.0), lum).mul(0.35)));
          dofSum.addAssign(sc.mul(w));
          dofW.addAssign(w);
        }
        accum.assign(mix(accum, dofSum.div(dofW), smoothstep(float(0.04), float(0.22), coc)));
      });
    });

    return vec4(accum, 1.0);
  })();

  // Bake linear HDR DoF+MotionBlur once into an auto-sized HalfFloat RTT so bloom & grading sample cheaply!
  const fxTex = convertToTexture(dofVelNode);

  // --- STAGE 5: Selective Golden-Hour Halation Bloom (Cinema exact baseline vs Game soft-clamped single-count!) ---
  const bloomSource = Fn(() => {
    const hdrCol = fxTex.sample(screenUV).rgb;
    const emCol = sceneEmissive.sample(screenUV).rgb;
    // Cinema path (uGameFx = 0): strong MRT emissives boost selective golden-hour glow identically to baseline
    const emLuma = max(emCol.r, max(emCol.g, emCol.b));
    const selectiveEm = emCol.mul(smoothstep(float(0.82), float(1.35), emLuma)).mul(0.65);
    const cinemaSrc = hdrCol.add(selectiveEm);
    // Game path (uGameFx = 1): soft-clamp HDR highlights at 2.0 and do NOT double-add MRT emissive (stops boss/hoop/pad blowouts!)
    const maxHdr = max(max(hdrCol.r, max(hdrCol.g, hdrCol.b)), float(0.001));
    const gameSrc = hdrCol.mul(min(float(1.0), float(2.0).div(maxHdr)));
    return vec4(mix(cinemaSrc, gameSrc, uGameFx), 1.0);
  })();

  const bloomPass = bloom(bloomSource, 0.34, 0.62, 1.05);
  bloomPass.smoothWidth.value = 0.22;
  // Warm golden-peach Pixar halation tint across mip cascade!
  bloomPass.bloomTintColors[0].set(1.10, 0.98, 0.82);
  bloomPass.bloomTintColors[1].set(1.14, 0.95, 0.76);
  bloomPass.bloomTintColors[2].set(1.16, 0.93, 0.72);
  bloomPass.bloomTintColors[3].set(1.14, 0.89, 0.68);
  bloomPass.bloomTintColors[4].set(1.10, 0.85, 0.64);

  // --- STAGE 6: Linear HDR Composition + Golden-Hour Split-Tone -> Exact Single renderOutput() (ToneMap + sRGB) ---
  const hdrCompositeNode = Fn(() => {
    const uv0 = screenUV.toVar();
    const centered = uv0.sub(0.5).toVar();
    const r2 = dot(centered, centered).toVar();

    // Subtle optical chromatic aberration strictly near outer frame edges (center stays razor-sharp!)
    const caOffset = centered.mul(pow(max(r2, float(1e-6)), float(1.15))).mul(0.0075);
    const r = fxTex.sample(clamp(uv0.add(caOffset), float(0.001), float(0.999))).r;
    const g = fxTex.sample(uv0).g;
    const b = fxTex.sample(clamp(uv0.sub(caOffset), float(0.001), float(0.999))).b;
    const hdr = vec3(r, g, b).add(bloomPass.rgb.mul(uBloomMix)).toVar();

    // Linear-space Pixar highlight warmth vs cool-cobalt shadow contrast (pre-tonemap)
    const lumHdr = dot(hdr, vec3(0.2126, 0.7152, 0.0722));
    hdr.mulAssign(mix(uCoolShadow, uWarmSun, smoothstep(float(0.06), float(0.75), lumHdr)));

    return vec4(max(hdr, vec3(0.0)), 1.0);
  })();

  // Single authoritative tone-mapping + Linear -> sRGB conversion (uses renderer.toneMapping & toneMappingExposure!)
  const ldrToneMapped = renderOutput(hdrCompositeNode);

  // --- STAGE 7: Display-Space LDR FXAA + Filmic Finish + Vignette + Deterministic Micro-Grain & IGN Dither ---
  const fxaaNode = fxaa(ldrToneMapped);

  const grainHash = Fn(([p, tStep]: [any, any]) => {
    const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031).add(vec3(tStep.mul(7.13), tStep.mul(11.71), tStep.mul(5.37)))).toVar();
    p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
    return fract(p3.x.add(p3.y).mul(p3.z));
  });

  const fullOutputNode = Fn(() => {
    const uv0 = screenUV.toVar();
    const centered = uv0.sub(0.5);
    const r2 = dot(centered, centered);

    const col = (fxaaNode as unknown as ReturnType<typeof vec4>).rgb.toVar();

    // Subtle Pixar richness & velvety filmic S-curve toe in display space (keeps black pupils & shaded doorways crisp!)
    const dLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const toeDeep = pow(max(col, vec3(0.0)), vec3(1.10));
    col.assign(mix(toeDeep, col, smoothstep(float(0.04), float(0.42), dLum)));
    const scurve = col.mul(col).mul(vec3(3.0).sub(col.mul(2.0)));
    col.assign(mix(col, scurve, float(0.18)));
    const satLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col.assign(mix(vec3(satLum), col, float(1.16)));

    // Gentle warm-framed cinema vignette
    const vig = float(1.0).sub(smoothstep(float(0.32), float(0.90), r2.mul(1.40)).mul(0.22));
    col.mulAssign(vig);

    // Game-only subtle polar-noise cream radial speed lines (strictly outside rad > 0.55) + warm Flow rim glow!
    // Zero-cost / exact 0.0 in Cinema Mode (uGameFx = 0).
    If(uGameFx.greaterThan(0.5), () => {
      const pNorm = centered.mul(2.0);
      const rad = length(pNorm).toVar();

      const ignitionPunch = clamp(uBoostIgnitionPulse, float(0.0), float(1.0));
      const speedGate = max(uSpeedLines, ignitionPunch).mul(float(1.0).sub(uReducedMotion));
      If(speedGate.greaterThan(0.01).and(rad.greaterThan(0.55)), () => {
        const ang = atan(pNorm.y, pNorm.x).toVar();
        const spokeA = floor(ang.mul(28.0));
        const spokeB = floor(ang.mul(46.0).add(5.3));
        const hashA = fract(sin(spokeA.mul(127.1).add(11.3)).mul(43758.5453));
        const hashB = fract(sin(spokeB.mul(269.5).add(7.1)).mul(43758.5453));
        const localA = abs(fract(ang.mul(28.0)).sub(0.5));
        const localB = abs(fract(ang.mul(46.0).add(5.3)).sub(0.5));
        const needleA = smoothstep(float(0.14), float(0.015), localA).mul(smoothstep(float(0.62), float(0.96), hashA));
        const needleB = smoothstep(float(0.12), float(0.015), localB).mul(smoothstep(float(0.70), float(0.98), hashB));
        const pulseA = smoothstep(float(0.25), float(0.95), sin(rad.mul(6.5).sub(uTime.mul(18.0)).add(hashA.mul(24.0))).mul(0.5).add(0.5));
        const pulseB = smoothstep(float(0.30), float(0.95), sin(rad.mul(9.0).sub(uTime.mul(24.0)).add(hashB.mul(31.0))).mul(0.5).add(0.5));
        const radialMask = smoothstep(float(0.55), float(1.04), rad);
        const streak = clamp(needleA.mul(pulseA).add(needleB.mul(pulseB).mul(0.75)), float(0.0), float(1.0));
        const lineCap = mix(float(0.20), float(0.34), ignitionPunch);
        const lineAlpha = clamp(streak.mul(radialMask).mul(speedGate).mul(lineCap), float(0.0), lineCap);
        col.assign(mix(col, vec3(1.0, 0.96, 0.86), lineAlpha));
      });

      If(uFlowStrength.greaterThan(0.05), () => {
        const flowRim = smoothstep(float(0.66), float(1.26), rad);
        const flowPulse = mix(
          float(0.84).add(sin(uTime.mul(4.5)).mul(0.16)),
          float(0.92),
          uReducedMotion
        );
        const flowWeight = smoothstep(float(0.05), float(0.22), uFlowStrength).mul(uFlowStrength);
        const flowAlpha = clamp(flowRim.mul(flowWeight).mul(flowPulse).mul(0.16), float(0.0), float(0.16));
        const warmGoldRim = min(col.add(vec3(0.46, 0.34, 0.12)), vec3(1.0, 0.94, 0.76));
        col.assign(mix(col, warmGoldRim, flowAlpha));
      });
    });

    // Deterministic 60fps micro film grain + interleaved gradient noise (blue-noise-like) 8-bit anti-banding dither!
    const frameStep = floor(uTime.mul(60.0).add(0.5));
    const grain = grainHash(viewportCoordinate.xy, frameStep).sub(0.5).mul(0.013);
    const dither = interleavedGradientNoise(viewportCoordinate.xy).sub(0.5).div(255.0);
    col.assign(clamp(col.add(grain).add(dither), float(0.0), float(1.0)));

    return vec4(col, 1.0);
  })();

  // Clean blocking-pass bypass output (post-processing disabled -> raw linear scenePass through single renderOutput!)
  const blockingOutputNode = renderOutput(sceneColor);

  let postEnabled = initialPostEnabled;
  let gameFxEnabled = false;
  let gameplayPerfMode = false;
  let requestedBloomStrength = 0.34;
  pipeline.outputNode = postEnabled ? fullOutputNode : blockingOutputNode;

  function syncBloomStrength(): void {
    const cap = gameFxEnabled ? 0.38 : 1.5;
    bloomPass.strength.value = Math.max(0, Math.min(cap, requestedBloomStrength));
  }

  function setPostEnabled(enabled: boolean): void {
    if (postEnabled === enabled) return;
    postEnabled = enabled;
    const useAo = enabled && quality !== 'low';
    uGtaoMix.value = useAo ? 1.0 : 0.0;
    scenePass.contextNode = useAo ? aoContextNode : null;
    scenePass.needsUpdate = true;
    pipeline.outputNode = postEnabled ? fullOutputNode : blockingOutputNode;
    pipeline.needsUpdate = true;
  }

  function setBloomEnabled(enabled: boolean): void {
    uBloomMix.value = enabled ? 1.0 : 0.0;
  }

  function setGtaoStrength(strength: number): void {
    uGtaoMix.value = Math.max(0, Math.min(1.5, strength));
  }

  function setGameplayPerfMode(isGame: boolean): void {
    if (gameplayPerfMode === isGame) return;
    gameplayPerfMode = isGame;
    // Trim GTAO & bilateral blur pixel footprint via resolutionScale (ZERO shader recompiles!)
    const blurNode = aoBlurred as unknown as { resolutionScale: number };
    if (isGame) {
      aoPass.resolutionScale = quality === 'high' ? 0.375 : 0.33;
      blurNode.resolutionScale = 0.5;
      aoPass.scale.value = 1.32;
    } else {
      aoPass.resolutionScale = 0.5;
      blurNode.resolutionScale = 1.0;
      aoPass.scale.value = 1.48;
    }
  }

  function setGameFx(enabled: boolean): void {
    if (gameFxEnabled === enabled) return;
    gameFxEnabled = enabled;
    uGameFx.value = enabled ? 1.0 : 0.0;
    if (!enabled) {
      uSpeedLines.value = 0.0;
      uBoostIgnitionPulse.value = 0.0;
      uFlowStrength.value = 0.0;
    }
    setGameplayPerfMode(enabled);
    syncBloomStrength();
  }

  function setBoostIgnitionPulse(pulse: number): void {
    if (!gameFxEnabled) {
      uBoostIgnitionPulse.value = 0.0;
      return;
    }
    uBoostIgnitionPulse.value = Math.max(0, Math.min(1, Number.isFinite(pulse) ? pulse : 0));
  }

  function setSpeedLines(boostStrength: number, flowStrength: number, boostIgnitionPulse?: number): void {
    uSpeedLines.value = Math.max(0, Math.min(1, Number.isFinite(boostStrength) ? boostStrength : 0));
    uFlowStrength.value = Math.max(0, Math.min(1, Number.isFinite(flowStrength) ? flowStrength : 0));
    if (boostIgnitionPulse !== undefined) {
      setBoostIgnitionPulse(boostIgnitionPulse);
    }
  }

  function setReducedMotion(reduced: boolean): void {
    uReducedMotion.value = reduced ? 1.0 : 0.0;
  }

  function setColorGrade(
    coolShadow: [number, number, number],
    warmHighlight: [number, number, number],
    bloomStrength: number
  ): void {
    uCoolShadow.value.set(coolShadow[0], coolShadow[1], coolShadow[2]);
    uWarmSun.value.set(warmHighlight[0], warmHighlight[1], warmHighlight[2]);
    requestedBloomStrength = bloomStrength;
    syncBloomStrength();
  }

  async function compileAsync(): Promise<void> {
    if (postEnabled) {
      await prePass.compileAsync(renderer);
    }
    await scenePass.compileAsync(renderer);
  }

  function render(params: PostProcessUniforms): void {
    uTime.value = params.time;
    uFocusDist.value = params.focusDistance;
    uDofStrength.value = params.dofStrength;
    uMotionBlurStrength.value = params.motionBlurStrength;
    uHeroProtectDist.value = params.heroProtectDist;
    uCameraNear.value = params.cameraNear;
    uCameraFar.value = params.cameraFar;
    uCurrProjInv.value.copy(params.currProjInv);
    uCurrCamWorld.value.copy(params.currCamWorld);
    uPrevViewProj.value.copy(params.prevViewProj);

    pipeline.render();
  }

  function dispose(): void {
    prePass.dispose();
    aoPass.dispose();
    aoBlurred.dispose();
    scenePass.dispose();
    fxTex.dispose();
    bloomPass.dispose();
    fxaaNode.dispose();
    pipeline.dispose();
  }

  return {
    pipeline,
    scenePass,
    prePass,
    setPostEnabled,
    setBloomEnabled,
    setGtaoStrength,
    setGameFx,
    setSpeedLines,
    setBoostIgnitionPulse,
    setReducedMotion,
    setGameplayPerfMode,
    setColorGrade,
    compileAsync,
    render,
    dispose
  };
}
