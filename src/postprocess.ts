import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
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

    // 4A. Deterministic camera-reprojection velocity motion blur (rushing cobblestones, hero stays tack-sharp!)
    If(uMotionBlurStrength.greaterThan(0.01).and(rawD.lessThan(0.9999)), () => {
      const viewPos = getViewPosition(uv0, rawD, uCurrProjInv);
      const worldPos = uCurrCamWorld.mul(vec4(viewPos, 1.0)).xyz.toVar();
      const prevClip = uPrevViewProj.mul(vec4(worldPos, 1.0));
      const prevUv = getScreenPositionFromClip(prevClip);
      const vel = uv0.sub(prevUv).mul(uMotionBlurStrength).toVar();

      const isGround = float(1.0).sub(smoothstep(float(0.05), float(0.22), worldPos.y));
      const heroMask = smoothstep(uHeroProtectDist.mul(0.80), uHeroProtectDist.mul(1.15), linD);
      const blurWeight = max(heroMask, isGround.mul(smoothstep(float(0.45), float(0.95), linD)));
      vel.mulAssign(blurWeight);

      const velLen = length(vel).toVar();
      const maxVel = float(0.032);
      If(velLen.greaterThan(maxVel), () => {
        vel.mulAssign(maxVel.div(max(velLen, float(1e-5))));
      });

      If(velLen.greaterThan(0.0008), () => {
        const mbSum = baseCol.toVar();
        const mbW = float(1.0).toVar();
        Loop({ start: int(1), end: int(7), type: 'int', condition: '<=' }, ({ i: mbi }) => {
          const fi = float(mbi).div(7.0).sub(0.5).mul(2.0);
          const suv = clamp(uv0.add(vel.mul(fi)), float(0.002), float(0.998)).toVar();
          const sLin = readLinearDepth(readRawDepth(suv));
          const w = smoothstep(float(0.0), float(0.45), sLin.sub(linD).add(0.45)).toVar();
          mbSum.addAssign(sceneColor.sample(suv).rgb.mul(w));
          mbW.addAssign(w);
        });
        accum.assign(mbSum.div(mbW));
      });
    });

    // 4B. Shallow Depth of Field Bokeh (asymmetric Pixar background melt with foreground silhouette protection!)
    const coc = float(0.0).toVar();
    If(uDofStrength.greaterThan(0.01), () => {
      const distDiff = linD.sub(uFocusDist).abs();
      const bgScale = linD.greaterThan(uFocusDist).select(float(1.0), float(0.45));
      coc.assign(clamp(distDiff.div(max(linD, float(0.5))).mul(uDofStrength).mul(bgScale).mul(1.35), float(0.0), float(1.0)));
    });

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

    return vec4(accum, 1.0);
  })();

  // Bake linear HDR DoF+MotionBlur once into an auto-sized HalfFloat RTT so bloom & grading sample cheaply!
  const fxTex = convertToTexture(dofVelNode);

  // --- STAGE 5: Selective Golden-Hour Halation Bloom (HDR highlights + strong MRT emissives: lanterns & brass bell!) ---
  const bloomSource = Fn(() => {
    const hdrCol = fxTex.sample(screenUV).rgb;
    const emCol = sceneEmissive.sample(screenUV).rgb;
    // Only strong emissives (> 0.85, i.e. glowing wall lanterns, street lamps, brass bell & eye catchlights) boost selective glow!
    const emLuma = max(emCol.r, max(emCol.g, emCol.b));
    const selectiveEm = emCol.mul(smoothstep(float(0.82), float(1.35), emLuma)).mul(0.65);
    return vec4(hdrCol.add(selectiveEm), 1.0);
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

    // Linear-space Pixar golden-hour highlight warmth vs deep cool-cobalt shadow contrast (pre-tonemap)
    const lumHdr = dot(hdr, vec3(0.2126, 0.7152, 0.0722));
    const coolShadow = vec3(0.84, 0.93, 1.15);
    const warmSun = vec3(1.08, 1.00, 0.90);
    hdr.mulAssign(mix(coolShadow, warmSun, smoothstep(float(0.06), float(0.75), lumHdr)));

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
  pipeline.outputNode = postEnabled ? fullOutputNode : blockingOutputNode;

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
    compileAsync,
    render,
    dispose
  };
}
