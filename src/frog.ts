import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  atan,
  attribute,
  bumpMap,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  int,
  length,
  max,
  min,
  mix,
  normalLocal,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3
} from 'three/tsl';
import { buildSDFGeometry, sdCapsule, sdEllipsoid, sdSphere, smin, ssub } from './sdf.ts';
import { cloneHeroTexture, getHeroTextures, type HeroTextures } from './heroTextures.ts';
import { SUN_DIRECTION } from './street.ts';
import type { BikeRig } from './bike.ts';
import type { FrogActionState } from './timeline.ts';
import type {} from './game/types.ts';

export interface FrogRig {
  root: THREE.Group;
  torsoGroup: THREE.Group;
  headPivot: THREE.Group;
  /** World-space helper for camera close-up targeting */
  faceTarget: THREE.Object3D;
  setGameMode(isGame: boolean): void;
  setRimLight(tint: [number, number, number], strength: number): void;
  update(t: number, crankAngle: number, bike: BikeRig, action: FrogActionState): void;
}

const THIGH_LEN = 0.395;
const SHIN_LEN = 0.375;
const UPPER_ARM_LEN = 0.246;
const FOREARM_LEN = 0.246;
/** Wrist joint offset inside each oriented leather-grip frame (behind & slightly above grip tube) */
const GRIP_WRIST_OFFSET = new THREE.Vector3(0, 0.017, -0.044);

// --- SHARED TSL NOISE & TRIPLANAR HELPERS (portable WGSL + GLSL 300 es!) ---
const frogHash3TSL = Fn(([pIn]: [any]) => {
  const p = vec3(fract(vec3(pIn).mul(0.3183099).add(vec3(0.11, 0.17, 0.23))).mul(17.0)).toVar();
  return fract(p.x.mul(p.y).mul(p.z).mul(p.x.add(p.y).add(p.z)));
});

const frogSpotsTSL = Fn(([p]: [any]) => {
  const pv = vec3(p);
  const n = floor(pv).toVar();
  const f = fract(pv).toVar();
  const minD = float(1.0).toVar();
  Loop({ start: int(-1), end: int(1), type: 'int', condition: '<=' }, ({ i: k }) => {
    Loop({ start: int(-1), end: int(1), type: 'int', condition: '<=' }, ({ i: j }) => {
      Loop({ start: int(-1), end: int(1), type: 'int', condition: '<=' }, ({ i }) => {
        const g = vec3(float(i), float(j), float(k));
        const cell = n.add(g).toVar();
        const r0 = float(frogHash3TSL(cell)).toVar();
        If(r0.greaterThan(0.56), () => {
          const rnd = vec3(r0, float(frogHash3TSL(cell.add(19.3))), float(frogHash3TSL(cell.add(47.1))));
          const o = g.add(0.22).add(rnd.mul(0.56)).sub(f);
          minD.assign(min(minD, length(o)));
        });
      });
    });
  });
  return smoothstep(float(0.28), float(0.13), minD);
});

/**
 * Custom velvety-dewy Pixar amphibian skin material built purely in TSL (`MeshPhysicalNodeMaterial`).
 * Samples Nano Banana 3 `frog_skin_detail` + `frog_skin_bump` via seamless object-space triplanar
 * projection (zero UV stretch on SDF Surface Nets geometry; locked to canonical `aRestPos` on flexing limbs!),
 * layered with:
 *  - Velvety-dewy organic tree-frog specular (softened clearcoat, warm chartreuse sheen, zero plastic glare)
 *  - Rich painterly leaf-green amphibian skin & dappled olive spots
 *  - Smooth warm pale cream-yellow belly & throat (#F6E9B0)
 *  - Soft warm coral-peach Pixar cheek blush & sculpted warm under-lip highlight on the head
 *  - Translucent lime-cream sticky toe pads on webbed feet & hands
 *  - Warm golden-lime subsurface wrap-lighting & backlit Fresnel rim glow synchronized with golden-hour SUN_DIRECTION
 */
const createScalarUniform = (v = 0) => uniform(v);
const createVec3Uniform = (x = 1, y = 1, z = 1) => uniform(new THREE.Vector3(x, y, z));
type ScalarUniform = ReturnType<typeof createScalarUniform>;
type Vec3Uniform = ReturnType<typeof createVec3Uniform>;

interface FrogShaderUniforms {
  uGameFx: ScalarUniform;
  uRimTint: Vec3Uniform;
  uRimStrength: ScalarUniform;
  uFlowIntensity: ScalarUniform;
}

function createFrogSkinMaterial(
  partMode: 0 | 1 | 2 | 3 | 4 | 5,
  heroTextures: HeroTextures,
  shaderUniforms: FrogShaderUniforms,
  doubleSide = false,
  useRestAttrs = false
): THREE.MeshPhysicalNodeMaterial {
  // partMode: 0 = torso, 1 = head, 2 = continuous skinned limbs, 3 = webbed foot / waving hand, 4 = eyelids & brows, 5 = curled gripping hand
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: partMode === 3 ? 0.42 : partMode === 4 ? 0.44 : 0.40,
    metalness: 0.0,
    clearcoat: partMode === 3 ? 0.24 : partMode === 4 ? 0.20 : 0.28,
    clearcoatRoughness: partMode === 3 ? 0.24 : partMode === 4 ? 0.28 : 0.22,
    sheen: partMode === 4 ? 0.22 : 0.46,
    sheenColor: new THREE.Color(partMode === 4 ? '#9DD858' : '#D6F57C'),
    sheenRoughness: partMode === 4 ? 0.68 : 0.58,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide
  });

  const skinScale = float(partMode === 3 ? 4.2 : partMode === 4 ? 3.8 : 3.2);
  const sunDirNode = vec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z);

  const getObjPos = () => (useRestAttrs ? attribute('aRestPos', 'vec3') : positionLocal);
  const getObjNorm = () => normalize(useRestAttrs ? attribute('aRestNormal', 'vec3') : normalLocal);

  const computeBellyMask = (p: any) => {
    if (partMode === 0) {
      return smoothstep(
        float(0.015),
        float(0.085),
        p.z.sub(abs(p.x).mul(0.42)).sub(max(float(0.0), p.y.sub(0.31)).mul(0.65))
      );
    }
    if (partMode === 1) {
      return smoothstep(
        float(0.022),
        float(-0.018),
        p.y.sub(max(float(0.0), p.z.sub(0.09)).mul(0.18))
      );
    }
    return float(0.0);
  };

  const computeBlushMask = (p: any, bellyMask: any) => {
    if (partMode !== 1) return float(0.0);
    const dBlush = vec3(abs(p.x), p.y, p.z)
      .sub(vec3(0.114, 0.062, 0.140))
      .div(vec3(0.044, 0.025, 0.044))
      .toVar();
    return exp(dot(dBlush, dBlush).mul(-1.48))
      .mul(smoothstep(float(0.022), float(0.050), p.y))
      .mul(smoothstep(float(0.068), float(0.118), p.z))
      .mul(float(1.0).sub(bellyMask.mul(0.85)));
  };

  mat.colorNode = Fn(() => {
    const p = getObjPos().toVar();
    const n = getObjNorm().toVar();
    const w = pow(abs(n), vec3(4.0)).toVar();
    w.divAssign(max(w.x.add(w.y).add(w.z), float(1e-5)));

    const cx = texture(heroTextures.frogSkinDetail, p.zy.mul(skinScale)).rgb;
    const cy = texture(heroTextures.frogSkinDetail, p.xz.mul(skinScale)).rgb;
    const cz = texture(heroTextures.frogSkinDetail, p.xy.mul(skinScale)).rgb;
    const texSkin = cx.mul(w.x).add(cy.mul(w.y)).add(cz.mul(w.z)).toVar();
    const texLuma = dot(texSkin, vec3(0.299, 0.587, 0.114)).toVar();

    // Calibrated linear-space Pixar tree-frog palette harmonizing with Nano Banana 3 skin texture
    const oliveSpot = vec3(0.028, 0.132, 0.032);
    const creamBelly = vec3(0.920, 0.830, 0.460);
    const limeSide = vec3(0.285, 0.615, 0.145);
    const paintedGreen = texSkin.mul(1.34).toVar();

    if (partMode === 3) {
      // Webbed feet / waving hand: painterly leaf green transitioning into plump luminous lime-cream sticky toe pads!
      const tipPad = clamp(
        smoothstep(float(0.062), float(0.118), length(p.xz)).add(
          smoothstep(float(0.056), float(0.088), p.y).mul(0.85)
        ),
        float(0.0),
        float(1.0)
      );
      const padCol = mix(limeSide.mul(1.15), creamBelly, float(0.42)).mul(
        clamp(float(0.90).add(texLuma.mul(0.50)), float(0.86), float(1.10))
      );
      return mix(paintedGreen.mul(1.10), padCol, float(0.22).add(tipPad.mul(0.52)));
    }

    if (partMode === 5) {
      // Curled gripping hand: seamless leaf-green wrist & dorsal hand matching forearm + luminous lime-cream sticky pads!
      const gy = p.y.add(0.017);
      const gz = p.z.sub(0.044);
      const padUnder = smoothstep(float(-0.004), float(-0.022), gy).mul(
        smoothstep(float(-0.014), float(0.014), gz)
      );
      const padFront = smoothstep(float(0.021), float(0.032), gz)
        .mul(smoothstep(float(0.014), float(-0.010), gy))
        .mul(0.45);
      const tipPad = clamp(padUnder.add(padFront), float(0.0), float(1.0));
      const dorsalHand = paintedGreen.mul(
        mix(vec3(0.76, 0.82, 0.78), vec3(1.13, 1.10, 1.02), float(0.44))
      );
      const padCol = mix(limeSide.mul(1.15), creamBelly, float(0.44)).mul(
        clamp(float(0.90).add(texLuma.mul(0.50)), float(0.86), float(1.10))
      );
      return mix(dorsalHand, padCol, tipPad.mul(0.72));
    }

    const bellyMask = computeBellyMask(p).toVar();
    const blushMask = computeBlushMask(p, bellyMask).toVar();

    let dorsalGrad: any = float(0.44);
    let spotMask: any = float(0.0);
    if (partMode === 0) {
      dorsalGrad = smoothstep(float(-0.14), float(0.12), p.z);
      const backZone = smoothstep(float(0.08), float(-0.02), p.z);
      // Subtly richer dorsal spots in Game Mode (uGameFx = 1) for strong chase-view readability; exact 0.40 in Cinema!
      const spotStrength = mix(float(0.40), float(0.62), shaderUniforms.uGameFx);
      spotMask = frogSpotsTSL(p.mul(14.0)).mul(backZone).mul(float(1.0).sub(bellyMask)).mul(spotStrength);
    } else if (partMode === 1) {
      dorsalGrad = smoothstep(float(0.15), float(0.02), p.y);
      const crownZone = smoothstep(float(0.04), float(0.10), p.y).mul(smoothstep(float(0.17), float(0.01), p.z));
      spotMask = frogSpotsTSL(p.mul(16.0).add(vec3(3.1, 0.0, 1.7)))
        .mul(crownZone)
        .mul(0.30)
        .mul(float(1.0).sub(blushMask.mul(0.94)));
    } else if (partMode === 2) {
      dorsalGrad = float(0.44);
      spotMask = frogSpotsTSL(p.mul(16.0).add(vec3(7.4, 2.1, 0.0))).mul(0.34);
    } else {
      // partMode === 4: eyelids & expressive brow arches matching dorsal green in sun & shade
      dorsalGrad = float(0.24);
      spotMask = float(0.0);
    }

    const greenSkin = mix(
      paintedGreen.mul(mix(vec3(0.76, 0.82, 0.78), vec3(1.13, 1.10, 1.02), clamp(dorsalGrad, float(0.0), float(1.0)))),
      oliveSpot,
      spotMask
    ).toVar();

    const fringe = smoothstep(float(0.0), float(0.45), bellyMask).mul(
      float(1.0).sub(smoothstep(float(0.55), float(1.0), bellyMask))
    );
    const bellyTexMod = clamp(float(0.92).add(texLuma.sub(0.22).mul(0.42)), float(0.86), float(1.07));
    const col = mix(greenSkin, creamBelly.mul(bellyTexMod), bellyMask).toVar();
    col.assign(mix(col, limeSide.mul(float(0.92).add(texLuma.mul(0.24))), fringe.mul(0.28)));

    if (partMode === 1) {
      // Luminous warm coral-peach Pixar cheek blush + sculpted warm under-lip cushion
      const rosyPeach = vec3(1.12, 0.42, 0.36).mul(float(0.90).add(texLuma.mul(0.18)));
      col.assign(mix(col, rosyPeach, clamp(blushMask.mul(0.56), float(0.0), float(0.58))));

      const uSmile = clamp(abs(p.x).div(0.165), float(0.0), float(1.0)).toVar();
      const smileY = float(0.011).add(pow(max(uSmile, float(1e-4)), float(1.45)).mul(0.052));
      const lipDy = p.y.sub(smileY.sub(0.011)).div(0.013);
      const underLipMask = exp(lipDy.mul(lipDy).negate())
        .mul(smoothstep(float(0.105), float(0.172), p.z))
        .mul(float(1.0).sub(smoothstep(float(0.58), float(0.90), uSmile)));
      col.assign(mix(col, vec3(0.98, 0.86, 0.56), underLipMask.mul(0.26)));
    }

    return col;
  })();

  // Seamless object-space triplanar pore micro-bump via Mikkelsen surface-gradient bumpMap()
  const triplanarBumpHeight = Fn(() => {
    const p = getObjPos().toVar();
    const n = getObjNorm().toVar();
    const w = pow(abs(n), vec3(4.0)).toVar();
    w.divAssign(max(w.x.add(w.y).add(w.z), float(1e-5)));
    const bx = texture(heroTextures.frogSkinBump, p.zy.mul(skinScale)).r;
    const by = texture(heroTextures.frogSkinBump, p.xz.mul(skinScale)).r;
    const bz = texture(heroTextures.frogSkinBump, p.xy.mul(skinScale)).r;
    return bx.mul(w.x).add(by.mul(w.y)).add(bz.mul(w.z));
  })();
  const bumpScaleVal = partMode === 3 ? 0.012 : partMode === 4 ? 0.010 : 0.016;
  mat.normalNode = bumpMap(triplanarBumpHeight, float(bumpScaleVal));
  mat.clearcoatNormalNode = bumpMap(triplanarBumpHeight, float(bumpScaleVal * 0.25));

  // Warm golden-lime Pixar subsurface wrap-lighting & backlit Fresnel rim glow!
  const partSssScale = partMode === 3 ? 1.50 : partMode === 5 ? 1.18 : partMode === 4 ? 0.52 : 1.0;
  const eyelidRimMul = partMode === 4 ? 0.55 : 1.0;
  mat.emissiveNode = Fn(() => {
    const p = getObjPos().toVar();
    const bellyMask = computeBellyMask(p).toVar();
    const blushMask = computeBlushMask(p, bellyMask).toVar();

    const viewDirW = normalize(cameraPosition.sub(positionWorld)).toVar();
    const nW = normalize(normalWorld).toVar();
    const nDotL = dot(nW, sunDirNode).toVar();
    const fresnel = pow(clamp(float(1.0).sub(max(dot(nW, viewDirW), float(0.0))), float(0.0), float(1.0)), float(2.35)).toVar();

    const wrapTerm = smoothstep(float(-0.42), float(0.36), nDotL)
      .mul(float(1.0).sub(smoothstep(float(0.08), float(0.78), nDotL)))
      .toVar();
    const sunRim = smoothstep(float(-0.18), float(0.86), nDotL);
    const backScatter = pow(clamp(dot(viewDirW, sunDirNode.negate()), float(0.0), float(1.0)), float(2.15)).toVar();
    const upRim = smoothstep(float(-0.15), float(0.78), nW.y);

    const sssLime = vec3(0.64, 0.89, 0.16);
    const sssGold = vec3(1.00, 0.76, 0.28);
    const rimColCinema = mix(sssLime, sssGold, float(0.36).add(upRim.mul(0.36)));

    const sssWrapCinema = mix(sssLime, sssGold, bellyMask.mul(0.85)).mul(wrapTerm).mul(0.14 * partSssScale);
    const rimFactor = fresnel
      .mul(float(0.12).add(sunRim.mul(0.42)).add(upRim.mul(0.15)))
      .add(fresnel.mul(backScatter).mul(0.38 * partSssScale))
      .add(backScatter.mul(0.07 * partSssScale));
    const rimGlowCinema = rimColCinema.mul(rimFactor).mul(0.62 * eyelidRimMul);
    const blushSubsurface = vec3(1.05, 0.44, 0.34).mul(blushMask).mul(
      float(0.07).add(wrapTerm.mul(0.13)).add(fresnel.mul(0.07))
    );

    const cinemaEm = sssWrapCinema.add(rimGlowCinema).add(blushSubsurface);

    // Game-mode district-aware rim, SSS tinting & camera-facing wrap (ensures hero back >= 45 luma at night; Cinema uGameFx=0 untouched!)
    const rimTint = shaderUniforms.uRimTint;
    const rimStr = shaderUniforms.uRimStrength;
    const nDotV = max(dot(nW, viewDirW), float(0.0));
    const wrapAlbedo = mix(vec3(0.28, 0.56, 0.18), vec3(0.92, 0.83, 0.46), bellyMask);
    const camWrap = wrapAlbedo.mul(rimTint).mul(0.16).mul(nDotV);
    const gameRimCol = mix(sssLime.mul(rimTint), rimTint, float(0.46).add(upRim.mul(0.34)));
    const gameWrap = mix(sssLime.mul(rimTint), rimTint, bellyMask.mul(0.80))
      .mul(wrapTerm)
      .mul(0.14 * partSssScale)
      .mul(mix(float(0.38), float(1.0), rimStr));
    const gameRimGlow = gameRimCol.mul(rimFactor).mul(0.62 * eyelidRimMul).mul(rimStr);
    // Progressive Flow x6 (0.35) -> x7 (0.68) -> x8 (1.0) golden-champagne Fresnel rim highlight (Game Mode only!)
    const flowInt = shaderUniforms.uFlowIntensity;
    const flowRimCol = mix(vec3(1.0, 0.84, 0.32), vec3(1.16, 0.96, 0.44), flowInt);
    const flowRimGlow = flowRimCol
      .mul(fresnel.mul(float(0.62).add(upRim.mul(0.38))))
      .mul(flowInt)
      .mul(0.56 * eyelidRimMul);
    const gameEm = gameWrap
      .add(gameRimGlow)
      .add(flowRimGlow)
      .add(camWrap)
      .add(blushSubsurface.mul(mix(float(0.65), float(1.0), rimStr)));

    return mix(cinemaEm, gameEm, shaderUniforms.uGameFx);
  })();

  return mat;
}

/**
 * Big glossy golden-amber tree-frog eyeball material built purely in TSL (`MeshPhysicalNodeMaterial`),
 * projecting Nano Banana 3 `frog_eye_iris` onto the front hemisphere (p.z > 0), layered with
 * dark bronze outer limbus, warm iris translucency, and crisp wet corneal catchlights!
 */
function createFrogEyeMaterial(heroTextures: HeroTextures): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 0.04,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.025
  });

  mat.colorNode = Fn(() => {
    const p = normalize(positionLocal).toVar();
    const front = p.z;
    const r = length(p.xy);

    const irisUV = clamp(p.xy.mul(0.495).add(0.5), float(0.002), float(0.998));
    const irisSample = texture(heroTextures.frogEyeIris, irisUV).rgb.toVar();
    const cornerBronze = texture(heroTextures.frogEyeIris, vec2(0.02, 0.02)).rgb;

    const irisLuma = dot(irisSample, vec3(0.299, 0.587, 0.114));
    const fiberMask = smoothstep(float(0.015), float(0.085), irisLuma);
    const upperLidAO = mix(float(1.0), float(0.72), smoothstep(float(0.38), float(0.84), p.y));
    const lowerAmberBounce = mix(float(1.0), float(1.14), smoothstep(float(0.05), float(-0.58), p.y).mul(fiberMask));
    const irisRich = irisSample
      .mul(mix(float(1.0), float(1.30), fiberMask))
      .mul(vec3(1.04, 0.99, 0.90))
      .mul(upperLidAO)
      .mul(lowerAmberBounce);

    const frontMask = smoothstep(float(-0.08), float(0.22), front);
    const limbusFade = smoothstep(float(0.84), float(0.985), r);
    const bronzeRim = max(cornerBronze, vec3(0.055, 0.020, 0.003));
    const eyeCol = mix(bronzeRim, irisRich, frontMask.mul(float(1.0).sub(limbusFade.mul(0.62)))).toVar();

    // Crisp Pixar twin wet corneal catchlights (warm morning sun + subtle cool sky bounce)!
    const frontOk = step(float(0.20), front);
    const glint1 = smoothstep(float(0.132), float(0.052), length(p.xy.sub(vec2(-0.18, 0.22)))).mul(frontOk);
    const glint2 = smoothstep(float(0.060), float(0.020), length(p.xy.sub(vec2(0.21, -0.15)))).mul(frontOk);
    eyeCol.assign(mix(eyeCol, vec3(1.0, 0.96, 0.86), clamp(glint1.mul(0.98), float(0.0), float(1.0))));
    eyeCol.assign(mix(eyeCol, vec3(0.86, 0.93, 1.0), clamp(glint2.mul(0.64), float(0.0), float(1.0))));
    return eyeCol;
  })();

  mat.emissiveNode = Fn(() => {
    const pe = normalize(positionLocal).toVar();
    const euv = clamp(pe.xy.mul(0.495).add(0.5), float(0.002), float(0.998));
    const eTex = texture(heroTextures.frogEyeIris, euv).rgb.toVar();
    const eLuma = dot(eTex, vec3(0.299, 0.587, 0.114));
    const lowerWarm = mix(float(0.80), float(1.18), smoothstep(float(0.35), float(-0.55), pe.y));
    const irisEm = smoothstep(float(0.022), float(0.13), eLuma)
      .mul(smoothstep(float(0.06), float(0.28), pe.z))
      .mul(float(1.0).sub(smoothstep(float(0.78), float(0.95), length(pe.xy))));
    const glow = eTex.mul(vec3(1.08, 0.96, 0.78)).mul(irisEm).mul(lowerWarm).mul(0.60);
    const g1 = smoothstep(float(0.118), float(0.045), length(pe.xy.sub(vec2(-0.18, 0.22)))).mul(step(float(0.20), pe.z));
    return glow.add(vec3(1.05, 0.95, 0.78).mul(g1).mul(0.85));
  })();

  return mat;
}

function createRedKnitScarfMaterial(
  heroTextures: HeroTextures,
  repeatX: number,
  repeatY: number,
  withEndStripes: boolean
): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF8F2'),
    map: withEndStripes ? null : cloneHeroTexture(heroTextures.scarfKnit, repeatX, repeatY),
    bumpMap: cloneHeroTexture(heroTextures.scarfBump, repeatX, repeatY),
    bumpScale: 0.0115,
    roughness: 0.90,
    metalness: 0.0,
    sheen: 0.62,
    sheenColor: new THREE.Color('#FFB690'),
    sheenRoughness: 0.82,
    side: THREE.DoubleSide
  });

  if (withEndStripes) {
    const tint = new THREE.Color('#FFF8F2');
    mat.colorNode = Fn(() => {
      const rawUv = uv();
      const base = texture(heroTextures.scarfKnit, rawUv.mul(vec2(repeatX, repeatY))).rgb
        .mul(vec3(tint.r, tint.g, tint.b))
        .toVar();
      // Cheerful knitted warm cream & gold accent stripes near trailing tail tips!
      const stripe1 = smoothstep(float(0.018), float(0.0), abs(rawUv.y.sub(0.81)).sub(0.024));
      const stripe2 = smoothstep(float(0.016), float(0.0), abs(rawUv.y.sub(0.89)).sub(0.016));
      const stripe3 = smoothstep(float(0.012), float(0.0), abs(rawUv.y.sub(0.945)).sub(0.008));
      const stripeMask = clamp(stripe1.add(stripe2).add(stripe3), float(0.0), float(1.0));
      const stitchShade = clamp(dot(base, vec3(0.55, 0.35, 0.10)).mul(3.8), float(0.38), float(1.18));
      const creamWool = mix(vec3(0.92, 0.80, 0.56), vec3(0.95, 0.72, 0.34), stripe3.mul(0.7)).mul(stitchShade);
      return mix(base, creamWool, stripeMask.mul(0.94));
    })();
  }
  return mat;
}

function createLeatherCapMaterial(heroTextures: HeroTextures): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF6EC'),
    bumpMap: cloneHeroTexture(heroTextures.leatherBump, 2.8, 1.6),
    bumpScale: 0.0058,
    roughness: 0.46,
    metalness: 0.0,
    clearcoat: 0.18,
    clearcoatRoughness: 0.34,
    sheen: 0.20,
    sheenColor: new THREE.Color('#D49B63'),
    sheenRoughness: 0.65,
    side: THREE.DoubleSide
  });

  const capTint = new THREE.Color('#FFF6EC');
  mat.colorNode = Fn(() => {
    const p = positionLocal;
    const leather = texture(heroTextures.leatherBrown, uv().mul(vec2(2.8, 1.6))).rgb
      .mul(vec3(capTint.r, capTint.g, capTint.b))
      .toVar();
    const leatherLuma = clamp(dot(leather, vec3(0.35, 0.45, 0.20)).mul(4.5), float(0.58), float(1.25));
    leather.mulAssign(float(0.94).add(smoothstep(float(0.015), float(0.095), p.y).mul(0.20)));

    const ang = atan(p.x, p.z);
    const panelDist = abs(sin(ang.mul(3.0))).toVar();
    const seam = smoothstep(float(0.055), float(0.0), panelDist).mul(step(float(0.008), p.y));
    leather.assign(mix(leather, leather.mul(0.48), seam.mul(0.62)));

    const stitchTrack = smoothstep(float(0.022), float(0.0), abs(panelDist.sub(0.088))).mul(step(float(0.012), p.y));
    const stitchDash = step(float(0.45), fract(p.y.mul(85.0)));
    leather.assign(mix(leather, vec3(0.76, 0.56, 0.32).mul(leatherLuma), stitchTrack.mul(stitchDash).mul(0.52)));

    const centerStripe = smoothstep(float(0.015), float(0.010), abs(p.x)).mul(step(float(0.022), p.y));
    const creamStripe = vec3(0.80, 0.63, 0.36).mul(leatherLuma);
    return mix(leather, creamStripe, centerStripe.mul(0.70));
  })();

  return mat;
}

// Pre-allocated zero-GC scratch vectors for analytical 2-bone IK
const _ikDiff = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikBend = new THREE.Vector3();

/**
 * Exact Analytical 2-Bone IK Solver in 3D (zero per-frame heap allocations!).
 * Computes exact joint positions (mid, end) from root -> mid -> target given a pole direction vector.
 */
function solveTwoBoneIK(
  rootPos: THREE.Vector3,
  targetPos: THREE.Vector3,
  poleDir: THREE.Vector3,
  lenA: number,
  lenB: number,
  outMid: THREE.Vector3,
  outEnd: THREE.Vector3
): void {
  _ikDiff.subVectors(targetPos, rootPos);
  const rawDist = _ikDiff.length();
  const minDist = Math.abs(lenA - lenB) + 0.015;
  const maxDist = lenA + lenB - 0.004;
  const dist = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist > 1e-6) {
    _ikDir.copy(_ikDiff).divideScalar(rawDist);
  } else {
    _ikDir.set(0, -1, 0);
  }

  // Law of cosines for angle at root
  const cosAlpha = Math.max(-1, Math.min(1, (lenA * lenA + dist * dist - lenB * lenB) / (2 * lenA * dist)));
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  // Orthogonalize pole vector against dir
  _ikBend.copy(poleDir).addScaledVector(_ikDir, -poleDir.dot(_ikDir));
  if (_ikBend.lengthSq() < 1e-6) {
    _ikBend.set(0, 0, 1).addScaledVector(_ikDir, -_ikDir.z);
  }
  _ikBend.normalize();

  outMid
    .copy(rootPos)
    .addScaledVector(_ikDir, lenA * cosAlpha)
    .addScaledVector(_ikBend, lenA * sinAlpha);

  outEnd.copy(rootPos).addScaledVector(_ikDir, dist);
}

/**
 * Seamless continuous 2-bone animated limb (single unbroken mesh from hip->knee->ankle or shoulder->elbow->wrist).
 * Uses an exact C^1 circular-arc fillet around the knee/elbow joint (mathematically guaranteed pinch-free up to 135 deg)
 * with static canonical rest-pose attributes (`aRestPos`, `aRestNormal`) so triplanar frog skin & olive spots stay
 * 100% locked to the flexing limb with ZERO texture swimming and ZERO elbow/knee seam lines!
 */
interface ContinuousLimb {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  isLeg: boolean;
  side: 1 | -1;
  lenA: number;
  lenB: number;
  maxFillet: number;
  rings: number;
  radialSegs: number;
  cosTab: Float32Array;
  sinTab: Float32Array;
}

function limbAnatomicalRadii(
  isLeg: boolean,
  s: number,
  uJoint: number,
  bendSin: number,
  cosTheta: number
): { rOut: number; rSide: number; outShift: number } {
  if (isLeg) {
    // Smooth muscular Pixar tree-frog hind leg: athletic haunch -> smooth knee -> graceful calf -> slender ankle
    const base = s < uJoint
      ? 0.067 + (0.0425 - 0.067) * (s / uJoint)
      : 0.0425 + (0.0245 - 0.0425) * ((s - uJoint) / (1.0 - uJoint));
    const haunch = Math.exp(-Math.pow((s - 0.17) / 0.155, 2.0));
    const calf = Math.exp(-Math.pow((s - 0.68) / 0.135, 2.0));
    const jointMask = Math.exp(-Math.pow((s - uJoint) / 0.095, 2.0));

    // Organic front/back anatomical shaping + gentle kneecap rounding when bent (zero inner crease collapse!)
    const kneeCap = 0.0085 * bendSin * Math.max(0, cosTheta) * jointMask;
    const innerFold = -0.0045 * bendSin * Math.max(0, -cosTheta) * jointMask;
    const calfBack = 0.0075 * calf * Math.max(0, -cosTheta);
    const rOut = base + 0.0155 * haunch + 0.0075 * calf + calfBack + kneeCap + innerFold;
    const rSide = base + 0.0175 * haunch + 0.0070 * calf + 0.003 * bendSin * jointMask;
    const outShift = 0.006 * haunch - 0.005 * calf;
    return { rOut, rSide, outShift };
  } else {
    // Sleek continuous Pixar frog arm: rounded shoulder -> tapered upper arm -> smooth elbow -> slender wrist
    const base = s < uJoint
      ? 0.0405 + (0.0305 - 0.0405) * (s / uJoint)
      : 0.0305 + (0.0230 - 0.0305) * ((s - uJoint) / (1.0 - uJoint));
    const bicep = Math.exp(-Math.pow((s - 0.24) / 0.16, 2.0));
    const forearm = Math.exp(-Math.pow((s - 0.66) / 0.16, 2.0));
    const jointMask = Math.exp(-Math.pow((s - uJoint) / 0.095, 2.0));

    const elbowCap = 0.0050 * bendSin * Math.max(0, cosTheta) * jointMask;
    const innerFold = -0.0030 * bendSin * Math.max(0, -cosTheta) * jointMask;
    const rOut = base + 0.0032 * bicep + 0.0032 * forearm + elbowCap + innerFold;
    const rSide = base + 0.0035 * bicep + 0.0028 * forearm + 0.0018 * bendSin * jointMask;
    return { rOut, rSide, outShift: 0 };
  }
}

function createContinuousLimb(
  isLeg: boolean,
  side: 1 | -1,
  lenA: number,
  lenB: number,
  mat: THREE.Material
): ContinuousLimb {
  const rings = 40; // 3 start-cap rings + 35 continuous body rings + 3 end-cap rings (0..40 = 41 rings)
  const radialSegs = 20;
  const vertCount = (rings + 1) * radialSegs;
  const totalLen = lenA + lenB;
  const uJoint = lenA / totalLen;

  const cosTab = new Float32Array(radialSegs);
  const sinTab = new Float32Array(radialSegs);
  for (let j = 0; j < radialSegs; j++) {
    const theta = (j / radialSegs) * Math.PI * 2;
    cosTab[j] = Math.cos(theta);
    sinTab[j] = Math.sin(theta);
  }

  // Build static canonical rest-pose coordinates (zero texture swimming during animation!)
  const positions = new Float32Array(vertCount * 3);
  const restPositions = new Float32Array(vertCount * 3);
  const restNormals = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  const startCapPhis = [0.02, 0.36, 0.72];
  const endCapPhis = [0.28, 0.64, 0.98];
  const bodyStart = 3;
  const bodyEnd = rings - 3;
  const bodySpan = bodyEnd - bodyStart;
  const rStartBase = limbAnatomicalRadii(isLeg, 0, uJoint, 0, 0).rSide;
  const rEndBase = limbAnatomicalRadii(isLeg, 1, uJoint, 0, 0).rSide;

  for (let i = 0; i <= rings; i++) {
    let yRest = 0;
    let capScale = 1.0;
    let nyBias = 0.0;
    let sBody = 0.0;

    if (i < bodyStart) {
      const phi = startCapPhis[i] * Math.PI * 0.5;
      yRest = -Math.cos(phi) * rStartBase;
      capScale = Math.sin(phi);
      nyBias = -Math.cos(phi);
      sBody = 0.0;
    } else if (i > bodyEnd) {
      const phi = endCapPhis[i - bodyEnd - 1] * Math.PI * 0.5;
      yRest = totalLen + Math.sin(phi) * rEndBase;
      capScale = Math.cos(phi);
      nyBias = Math.sin(phi);
      sBody = 1.0;
    } else {
      sBody = (i - bodyStart) / bodySpan;
      yRest = sBody * totalLen;
    }

    for (let j = 0; j < radialSegs; j++) {
      const ct = cosTab[j];
      const st = sinTab[j];
      const prof = limbAnatomicalRadii(isLeg, sBody, uJoint, 0, ct);
      const rOut = Math.max(0.0005, prof.rOut * capScale);
      const rSide = Math.max(0.0005, prof.rSide * capScale);
      const idx = (i * radialSegs + j) * 3;

      // Mirror X by side so left & right limbs have symmetric natural organic spot distribution
      const rx = side * st * rSide;
      const rz = ct * rOut + prof.outShift * capScale;
      restPositions[idx] = rx;
      restPositions[idx + 1] = yRest;
      restPositions[idx + 2] = rz;
      positions[idx] = rx;
      positions[idx + 1] = yRest;
      positions[idx + 2] = rz;

      const nx = side * st * capScale;
      const ny = nyBias;
      const nz = ct * capScale;
      const nLen = Math.hypot(nx, ny, nz) || 1.0;
      restNormals[idx] = nx / nLen;
      restNormals[idx + 1] = ny / nLen;
      restNormals[idx + 2] = nz / nLen;
    }
  }

  // Seamless wrapped ring indices (zero longitudinal normal seam!)
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const jNext = (j + 1) % radialSegs;
      const a = i * radialSegs + j;
      const b = i * radialSegs + jNext;
      const c = (i + 1) * radialSegs + j;
      const d = (i + 1) * radialSegs + jNext;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('aRestPos', new THREE.BufferAttribute(restPositions, 3));
  geo.setAttribute('aRestNormal', new THREE.BufferAttribute(restNormals, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  return {
    mesh,
    geo,
    isLeg,
    side,
    lenA,
    lenB,
    maxFillet: isLeg ? 0.112 : 0.072,
    rings,
    radialSegs,
    cosTab,
    sinTab
  };
}

// Reusable scratch vectors for zero-allocation per-frame continuous limb skinning
const _clT1 = new THREE.Vector3();
const _clT2 = new THREE.Vector3();
const _clBendOut = new THREE.Vector3();
const _clSide = new THREE.Vector3();
const _clOut1 = new THREE.Vector3();
const _clOut2 = new THREE.Vector3();
const _clP0 = new THREE.Vector3();
const _clP2 = new THREE.Vector3();
const _clCenter = new THREE.Vector3();
const _clOut = new THREE.Vector3();

function updateContinuousLimb(
  limb: ContinuousLimb,
  a: THREE.Vector3,
  b: THREE.Vector3,
  c: THREE.Vector3,
  poleDir: THREE.Vector3
): void {
  _clT1.subVectors(b, a);
  const len1 = _clT1.length();
  if (len1 > 1e-6) _clT1.divideScalar(len1);
  else _clT1.set(0, -1, 0);

  _clT2.subVectors(c, b);
  const len2 = _clT2.length();
  if (len2 > 1e-6) _clT2.divideScalar(len2);
  else _clT2.copy(_clT1);

  const cosBend = Math.max(-1, Math.min(1, _clT1.dot(_clT2)));
  const bendAngle = Math.acos(cosBend);
  const bendSin = Math.sin(bendAngle * 0.5);

  // Bend outward bisecting vector (t1 - t2), smoothly falling back to orthogonalized poleDir when nearly straight
  _clBendOut.subVectors(_clT1, _clT2);
  if (_clBendOut.lengthSq() < 1e-4) {
    _clBendOut.copy(poleDir).addScaledVector(_clT1, -poleDir.dot(_clT1));
    if (_clBendOut.lengthSq() < 1e-6) _clBendOut.set(0, 0, 1);
  } else if (_clBendOut.dot(poleDir) < 0) {
    _clBendOut.negate();
  }
  _clBendOut.normalize();

  // Shared right-handed bend-plane frame: (out, side, T) -> ZERO twist across the entire joint!
  _clSide.crossVectors(_clT1, _clBendOut);
  if (_clSide.lengthSq() < 1e-6) _clSide.set(1, 0, 0);
  _clSide.normalize();
  _clOut1.crossVectors(_clSide, _clT1).normalize();
  _clOut2.crossVectors(_clSide, _clT2).normalize();

  const dFillet = Math.min(limb.maxFillet, len1 * 0.34, len2 * 0.34);
  const useArc = bendAngle > 0.025;
  const R = useArc ? dFillet / Math.tan(bendAngle * 0.5) : 0;

  _clP0.copy(b).addScaledVector(_clT1, -dFillet);
  _clP2.copy(b).addScaledVector(_clT2, dFillet);

  const seg1 = Math.max(0, len1 - dFillet);
  const segArc = useArc ? R * bendAngle : 2.0 * dFillet;
  const seg2 = Math.max(0, len2 - dFillet);
  const pathLen = Math.max(1e-5, seg1 + segArc + seg2);
  const uJoint = (seg1 + segArc * 0.5) / pathLen;

  const posAttr = limb.geo.attributes.position as THREE.BufferAttribute;
  const posArr = posAttr.array as Float32Array;
  const rings = limb.rings;
  const radialSegs = limb.radialSegs;
  const cosTab = limb.cosTab;
  const sinTab = limb.sinTab;

  const startCapPhis = [0.02, 0.36, 0.72];
  const endCapPhis = [0.28, 0.64, 0.98];
  const bodyStart = 3;
  const bodyEnd = rings - 3;
  const bodySpan = bodyEnd - bodyStart;

  const rStartBase = limbAnatomicalRadii(limb.isLeg, 0, uJoint, bendSin, 0).rSide;
  const rEndBase = limbAnatomicalRadii(limb.isLeg, 1, uJoint, bendSin, 0).rSide;

  for (let i = 0; i <= rings; i++) {
    let capScale = 1.0;
    let sBody = 0.0;

    if (i < bodyStart) {
      const phi = startCapPhis[i] * Math.PI * 0.5;
      _clCenter.copy(a).addScaledVector(_clT1, -Math.cos(phi) * rStartBase);
      _clOut.copy(_clOut1);
      capScale = Math.sin(phi);
      sBody = 0.0;
    } else if (i > bodyEnd) {
      const phi = endCapPhis[i - bodyEnd - 1] * Math.PI * 0.5;
      _clCenter.copy(c).addScaledVector(_clT2, Math.sin(phi) * rEndBase);
      _clOut.copy(_clOut2);
      capScale = Math.cos(phi);
      sBody = 1.0;
    } else {
      sBody = (i - bodyStart) / bodySpan;
      const d = sBody * pathLen;
      if (d <= seg1) {
        _clCenter.copy(a).addScaledVector(_clT1, d);
        _clOut.copy(_clOut1);
      } else if (d <= seg1 + segArc) {
        const frac = segArc > 1e-6 ? (d - seg1) / segArc : 0.5;
        if (useArc) {
          const alpha = frac * bendAngle;
          const ca = Math.cos(alpha);
          const sa = Math.sin(alpha);
          _clCenter
            .copy(_clP0)
            .addScaledVector(_clT1, R * sa)
            .addScaledVector(_clOut1, R * (ca - 1.0));
          _clOut
            .copy(_clT1)
            .multiplyScalar(sa)
            .addScaledVector(_clOut1, ca)
            .normalize();
        } else {
          _clCenter.copy(_clP0).addScaledVector(_clT1, frac * 2.0 * dFillet);
          _clOut.copy(_clOut1);
        }
      } else {
        const d2 = d - (seg1 + segArc);
        _clCenter.copy(_clP2).addScaledVector(_clT2, d2);
        _clOut.copy(_clOut2);
      }
    }

    const cx = _clCenter.x;
    const cy = _clCenter.y;
    const cz = _clCenter.z;
    const ox = _clOut.x;
    const oy = _clOut.y;
    const oz = _clOut.z;
    const sx = _clSide.x;
    const sy = _clSide.y;
    const sz = _clSide.z;

    for (let j = 0; j < radialSegs; j++) {
      const ct = cosTab[j];
      const st = sinTab[j];
      const prof = limbAnatomicalRadii(limb.isLeg, sBody, uJoint, bendSin, ct);
      const rOut = Math.max(0.0005, prof.rOut * capScale);
      const rSide = Math.max(0.0005, prof.rSide * capScale);
      const outComp = ct * rOut + prof.outShift * capScale;
      const sideComp = st * rSide;

      const idx = (i * radialSegs + j) * 3;
      posArr[idx] = cx + ox * outComp + sx * sideComp;
      posArr[idx + 1] = cy + oy * outComp + sy * sideComp;
      posArr[idx + 2] = cz + oz * outComp + sz * sideComp;
    }
  }

  posAttr.needsUpdate = true;
  limb.geo.computeVertexNormals();
}

/** Build a smooth organically tapered 3D tube along a curve with exact outward normals */
function buildTaperedTube(
  curve: THREE.CatmullRomCurve3,
  tubularSegs: number,
  radialSegs: number,
  radiusFn: (u: number) => number
): THREE.BufferGeometry {
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pt = new THREE.Vector3();

  for (let i = 0; i <= tubularSegs; i++) {
    const u = i / tubularSegs;
    curve.getPointAt(u, pt);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const r = Math.max(0.0004, radiusFn(u));
    for (let j = 0; j <= radialSegs; j++) {
      const v = j / radialSegs;
      const a = v * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      positions.push(
        pt.x + r * (ca * N.x + sa * B.x),
        pt.y + r * (ca * N.y + sa * B.y),
        pt.z + r * (ca * N.z + sa * B.z)
      );
      uvs.push(u, v);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < tubularSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = (i + 1) * stride + j;
      const d = c + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Build SDF-sculpted long frog foot with 3 splayed webbed toes & plump adorable sticky tree-frog toe pads! */
function buildWebbedFootGeometry(): THREE.BufferGeometry {
  // Origin at ball of foot (sits right on pedal!), heel extends toward -Z, toes splay toward +Z
  return buildSDFGeometry(
    (x, y, z) => {
      // Heel & slender tarsal sole extending back to ankle at (0, 0.025, -0.075)
      const sole = sdCapsule(x, y, z, 0, 0.022, -0.072, 0, 0.016, 0.018, 0.0235, 0.0265);
      // 3 long splayed frog toes extending forward (+Z)
      const toeL = sdCapsule(x, y, z, -0.010, 0.014, 0.008, -0.049, 0.012, 0.087, 0.0108, 0.0088);
      const toeM = sdCapsule(x, y, z, 0.0, 0.015, 0.012, 0.0, 0.012, 0.106, 0.0118, 0.0092);
      const toeR = sdCapsule(x, y, z, 0.010, 0.014, 0.008, 0.049, 0.012, 0.087, 0.0108, 0.0088);
      // Iconic plump adorable bulbous tree-frog sticky toe disc pads at tips!
      const padL = sdEllipsoid(x, y, z, -0.052, 0.013, 0.094, 0.0195, 0.0132, 0.0205);
      const padM = sdEllipsoid(x, y, z, 0.0, 0.013, 0.114, 0.0205, 0.0135, 0.0215);
      const padR = sdEllipsoid(x, y, z, 0.052, 0.013, 0.094, 0.0195, 0.0132, 0.0205);
      // Thin translucent organic webbing connecting the splayed toes!
      const webL = sdEllipsoid(x, y, z, -0.023, 0.011, 0.053, 0.029, 0.0058, 0.037);
      const webR = sdEllipsoid(x, y, z, 0.023, 0.011, 0.053, 0.029, 0.0058, 0.037);

      let d = smin(sole, toeL, 0.018);
      d = smin(d, toeM, 0.018);
      d = smin(d, toeR, 0.018);
      d = smin(d, padL, 0.0095);
      d = smin(d, padM, 0.0095);
      d = smin(d, padR, 0.0095);
      d = smin(d, webL, 0.012);
      d = smin(d, webR, 0.012);
      return d;
    },
    {
      boundsMin: [-0.088, -0.015, -0.115],
      boundsMax: [0.088, 0.060, 0.150],
      resolution: [32, 20, 38],
      smoothIterations: 4
    }
  );
}

/**
 * Build anatomically wrapped tree-frog gripping hand in wrist-centered grip-anchor space!
 *  - Wrist sits at (0, 0, 0), flowing seamlessly from the continuous forearm wrist end cap.
 *  - Handlebar leather grip tube (radius 0.0165 m along X) passes through (y = -0.017, z = +0.044).
 *  - 3 curved outer fingers with plump round sticky toe pads arch over the top and curl snugly under the front of the grip.
 *  - Opposable inner thumb wraps beneath the inner underside of the grip so the grip sits securely inside the hand!
 */
function buildGripHandGeometry(side: 1 | -1): THREE.BufferGeometry {
  const ox = GRIP_WRIST_OFFSET.x;
  const oy = GRIP_WRIST_OFFSET.y;
  const oz = GRIP_WRIST_OFFSET.z;

  return buildSDFGeometry(
    (x, y, z) => {
      // Transform into grip-cylinder centered coords: +lx = outer/pinky, -lx = inner/thumb, +gy = up, +gz = forward
      const lx = side * (x + ox);
      const gy = y + oy;
      const gz = z + oz;

      // Seamless wrist cuff flowing from forearm end (0, +0.017, -0.044) onto dorsal arch over top-back of grip
      const wristBridge = sdCapsule(lx, gy, gz, 0.0, 0.017, -0.046, 0.004, 0.0245, -0.014, 0.0225, 0.0235);
      const dorsalArch = sdEllipsoid(lx, gy, gz, 0.007, 0.0252, -0.005, 0.036, 0.0148, 0.0255);

      // Helper for a 2-segment curved finger arching over top (+Y) -> front (+Z) -> under-front (-Y, +Z) of leather grip
      const addCurledFinger = (
        dIn: number,
        xBase: number,
        xMid: number,
        xTip: number,
        radArc: number,
        degMid: number,
        degEnd: number,
        degPad: number,
        rBase: number,
        rTip: number,
        padScale: number
      ): number => {
        const a0 = (72 * Math.PI) / 180;
        const a1 = (degMid * Math.PI) / 180;
        const a2 = (degEnd * Math.PI) / 180;
        const aP = (degPad * Math.PI) / 180;

        const y0 = Math.sin(a0) * radArc;
        const z0 = Math.cos(a0) * radArc;
        const y1 = Math.sin(a1) * radArc;
        const z1 = Math.cos(a1) * radArc;
        const y2 = Math.sin(a2) * radArc;
        const z2 = Math.cos(a2) * radArc;

        const rMid = (rBase + rTip) * 0.52;
        const seg1 = sdCapsule(lx, gy, gz, xBase, y0, z0, xMid, y1, z1, rBase, rMid);
        const seg2 = sdCapsule(lx, gy, gz, xMid, y1, z1, xTip, y2, z2, rMid, rTip);
        const padR = radArc - 0.0008;
        const pad = sdEllipsoid(
          lx,
          gy,
          gz,
          xTip,
          Math.sin(aP) * padR,
          Math.cos(aP) * padR,
          0.0114 * padScale,
          0.0108 * padScale,
          0.0118 * padScale
        );

        let d = smin(dIn, seg1, 0.0062);
        d = smin(d, seg2, 0.0052);
        d = smin(d, pad, 0.0046);
        return d;
      };

      let d = smin(wristBridge, dorsalArch, 0.012);

      // 3 distinct tree-frog fingers wrapping cleanly around the stitched brown leather grip!
      d = addCurledFinger(d, -0.008, -0.010, -0.011, 0.0246, 18, -46, -58, 0.0080, 0.0066, 1.00);
      d = addCurledFinger(d, 0.009, 0.011, 0.012, 0.0252, 16, -52, -65, 0.0084, 0.0068, 1.06);
      d = addCurledFinger(d, 0.026, 0.030, 0.032, 0.0242, 14, -46, -58, 0.0078, 0.0064, 0.96);

      // Subtle dorsal knuckle webbing bridging finger roots cleanly without fusing the curled tips
      const web12 = sdEllipsoid(lx, gy, gz, 0.001, 0.022, 0.015, 0.012, 0.0065, 0.010);
      const web23 = sdEllipsoid(lx, gy, gz, 0.019, 0.021, 0.015, 0.012, 0.0065, 0.010);
      d = smin(d, web12, 0.006);
      d = smin(d, web23, 0.006);

      // Opposable inner thumb curving snugly around inner-back & pressing its sticky pad underneath the leather grip!
      const thumb1 = sdCapsule(lx, gy, gz, -0.019, 0.015, -0.022, -0.027, -0.008, -0.021, 0.0088, 0.0074);
      const thumb2 = sdCapsule(lx, gy, gz, -0.027, -0.008, -0.021, -0.026, -0.0225, -0.004, 0.0074, 0.0066);
      const thumbPad = sdEllipsoid(lx, gy, gz, -0.024, -0.0228, 0.002, 0.0112, 0.0102, 0.0114);
      d = smin(d, thumb1, 0.0085);
      d = smin(d, thumb2, 0.0055);
      d = smin(d, thumbPad, 0.0046);

      // Precision cylindrical carve matching the brown leather grip (r = 0.0165m) so palm & pads press flush with ZERO skin bleeding through!
      const gripHole = Math.hypot(gy, gz) - 0.0159;
      d = ssub(d, gripHole, 0.0032);

      return d;
    },
    {
      boundsMin: [-0.056, -0.060, -0.034],
      boundsMax: [0.056, 0.036, 0.088],
      resolution: [34, 30, 38],
      smoothIterations: 4
    }
  );
}

/** Build adorable open splayed waving tree-frog hand with 4 fingers & plump sticky round toe pads! */
function buildFrogHandGeometry(openPose: boolean): THREE.BufferGeometry {
  // Wrist at origin, fingers extend along +Y, palm faces +Z
  return buildSDFGeometry(
    (x, y, z) => {
      const palm = sdEllipsoid(x, y, z, 0, 0.022, 0.004, 0.032, 0.026, 0.018);
      const curl = openPose ? 0.0 : 0.028;
      const spread = openPose ? 1.16 : 0.85;
      const f1 = sdCapsule(x, y, z, -0.020, 0.030, 0.004, -0.044 * spread, 0.058, 0.010 + curl * 0.6, 0.0078, 0.0068);
      const f2 = sdCapsule(x, y, z, -0.007, 0.034, 0.004, -0.016 * spread, 0.075, 0.008 + curl, 0.0082, 0.0072);
      const f3 = sdCapsule(x, y, z, 0.008, 0.034, 0.004, 0.016 * spread, 0.075, 0.008 + curl, 0.0082, 0.0072);
      const f4 = sdCapsule(x, y, z, 0.021, 0.028, 0.004, 0.044 * spread, 0.058, 0.010 + curl * 0.6, 0.0078, 0.0068);

      const p1 = sdSphere(x, y, z, -0.046 * spread, 0.063, 0.011 + curl * 0.65, 0.0160);
      const p2 = sdSphere(x, y, z, -0.017 * spread, 0.081, 0.009 + curl * 1.05, 0.0172);
      const p3 = sdSphere(x, y, z, 0.017 * spread, 0.081, 0.009 + curl * 1.05, 0.0172);
      const p4 = sdSphere(x, y, z, 0.046 * spread, 0.063, 0.011 + curl * 0.65, 0.0160);

      let d = smin(palm, f1, 0.012);
      d = smin(d, f2, 0.012);
      d = smin(d, f3, 0.012);
      d = smin(d, f4, 0.012);
      d = smin(d, p1, 0.0068);
      d = smin(d, p2, 0.0068);
      d = smin(d, p3, 0.0068);
      d = smin(d, p4, 0.0068);
      return d;
    },
    {
      boundsMin: [-0.078, -0.015, -0.030],
      boundsMax: [0.078, 0.108, 0.072],
      resolution: [30, 26, 24],
      smoothIterations: 4
    }
  );
}

/** Exact torso SDF shared by torso mesh and fitted Game-only Grand Tour jersey/satchel kit! */
function evalTorsoSDF(x: number, y: number, z: number): number {
  // Chubby pear-shaped frog belly (plump lower tummy + tapered rounded chest)
  const belly = sdEllipsoid(x, y, z, 0, 0.145, 0.030, 0.170, 0.168, 0.154);
  const chest = sdEllipsoid(x, y, z, 0, 0.285, 0.012, 0.146, 0.132, 0.125);
  const neckBase = sdEllipsoid(x, y, z, 0, 0.395, 0.020, 0.108, 0.065, 0.098);
  // Rounded frog back hump & cute rump seated cleanly on saddle
  const backHump = sdEllipsoid(x, y, z, 0, 0.215, -0.048, 0.145, 0.155, 0.115);
  const rump = sdEllipsoid(x, y, z, 0, 0.045, -0.032, 0.148, 0.088, 0.115);
  // Smoothly blended shoulder & hip haunches
  const shL = sdSphere(x, y, z, 0.138, 0.320, 0.012, 0.056);
  const shR = sdSphere(x, y, z, -0.138, 0.320, 0.012, 0.056);
  const hipL = sdSphere(x, y, z, 0.125, 0.065, 0.008, 0.076);
  const hipR = sdSphere(x, y, z, -0.125, 0.065, 0.008, 0.076);

  let d = smin(belly, chest, 0.065);
  d = smin(d, neckBase, 0.045);
  d = smin(d, backHump, 0.06);
  d = smin(d, rump, 0.055);
  d = smin(d, shL, 0.048);
  d = smin(d, shR, 0.048);
  d = smin(d, hipL, 0.050);
  d = smin(d, hipR, 0.050);
  return d;
}

/** Find exact point on back (-Z) surface of the frog torso plus outward offset along SDF gradient. */
function projectOntoTorsoBack(x: number, y: number, offset: number, out: THREE.Vector3): THREE.Vector3 {
  let zOut = -0.26;
  let zIn = 0.02;
  // Find first entry into torso from -Z
  for (let s = 0; s <= 28; s++) {
    const zTest = -0.26 + (s / 28) * 0.28;
    if (evalTorsoSDF(x, y, zTest) <= 0) {
      zIn = zTest;
      zOut = Math.max(-0.26, zTest - 0.012);
      break;
    }
  }
  for (let iter = 0; iter < 12; iter++) {
    const zm = 0.5 * (zOut + zIn);
    if (evalTorsoSDF(x, y, zm) <= 0) zIn = zm;
    else zOut = zm;
  }
  const zs = 0.5 * (zOut + zIn);
  const eps = 0.002;
  const nx = evalTorsoSDF(x + eps, y, zs) - evalTorsoSDF(x - eps, y, zs);
  const ny = evalTorsoSDF(x, y + eps, zs) - evalTorsoSDF(x, y - eps, zs);
  const nz = evalTorsoSDF(x, y, zs + eps) - evalTorsoSDF(x, y, zs - eps);
  const nLen = Math.hypot(nx, ny, nz) || 1;
  return out.set(x + (nx / nLen) * offset, y + (ny / nLen) * offset, zs + (nz / nLen) * offset);
}

/** Build SDF-sculpted chubby tree-frog torso */
function buildTorsoGeometry(): THREE.BufferGeometry {
  return buildSDFGeometry(
    evalTorsoSDF,
    {
      boundsMin: [-0.23, -0.08, -0.20],
      boundsMax: [0.23, 0.48, 0.23],
      resolution: [40, 46, 38],
      smoothIterations: 6
    }
  );
}

/** Build fitted curved patch projected cleanly onto the frog's back (-Z) facing rear chase camera (+X left, -X right). */
function buildBackPatchGeometry(
  halfW: number,
  yCenter: number,
  halfH: number,
  offset: number,
  oval: boolean,
  segX = 12,
  segY = 10
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pt = new THREE.Vector3();

  for (let iy = 0; iy <= segY; iy++) {
    const v = iy / segY; // 0 bottom -> 1 top
    const ny = v * 2 - 1;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX; // 0 viewer-left (+X) -> 1 viewer-right (-X)
      const nx = u * 2 - 1;
      // Map square grid smoothly into ellipse when oval=true
      let lx = nx;
      let ly = ny;
      if (oval) {
        lx = nx * Math.sqrt(Math.max(0, 1 - 0.5 * ny * ny));
        ly = ny * Math.sqrt(Math.max(0, 1 - 0.5 * nx * nx));
      }
      const x = -lx * halfW; // u=0 -> +halfW (viewer's left!), u=1 -> -halfW (viewer's right!)
      const y = yCenter + ly * halfH;
      projectOntoTorsoBack(x, y, offset, pt);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(u, v);
    }
  }

  const stride = segX + 1;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      // CCW when viewed from -Z looking toward +Z -> outward normal faces -Z!
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Crisp procedural CanvasTexture for the vintage Parisian Grand Tour oval "07" back number badge. */
function createRacingBadgeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 192);
  // Warm cream vintage cotton race bib oval
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(128, 96, 118, 86, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#F7EFE0';
  ctx.fill();
  ctx.lineWidth = 9;
  ctx.strokeStyle = '#144B46';
  ctx.stroke();

  // Inner gilded hairline border
  ctx.beginPath();
  ctx.ellipse(128, 96, 104, 73, 0, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#D49E3A';
  ctx.stroke();

  // Top micro-ribbon kicker
  ctx.fillStyle = '#C83A30';
  ctx.font = '800 17px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GRAND TOUR', 128, 39);

  // Bold high-contrast "07" cycling bib numerals (razor-sharp from rear chase camera!)
  ctx.fillStyle = '#0F1F26';
  ctx.font = '900 108px Georgia, serif';
  ctx.fillText('07', 128, 112);

  // Tiny brass corner safety-pin dots
  ctx.fillStyle = '#D4A03C';
  for (const [px, py] of [[42, 66], [214, 66], [42, 126], [214, 126]]) {
    ctx.beginPath();
    ctx.arc(px, py, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Game-only Grand Tour Hero Back Kit (Opus P1-4):
 *  - Tailored mint-teal & warm ivory Grand Tour racing jersey stripes hugging the frog's back
 *  - Crisp vintage oval "07" cycling number badge facing the chase camera
 *  - Tiny stitched brown leather courier satchel slung cleanly across the back with brass clasps
 * Completely hidden (`visible = false`) in Cinema Mode!
 */
function buildGrandTourBackKit(heroTextures: HeroTextures, shaderUniforms: FrogShaderUniforms): THREE.Group {
  const kit = new THREE.Group();
  kit.visible = false; // Strict Cinema Safety: only enabled via setGameMode(true)!

  // 1. Tailored mint & ivory Grand Tour racing jersey back sash (3 vertical stripes hugging the torso SDF!)
  const jerseyMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 0.78,
    metalness: 0.0,
    sheen: 0.45,
    sheenColor: new THREE.Color('#D8F4EA'),
    sheenRoughness: 0.75,
    side: THREE.DoubleSide
  });
  const evalJerseyColor = Fn(() => {
    const u = uv().x;
    const v = uv().y;
    const mintCol = vec3(0.15, 0.56, 0.50);
    const ivoryCol = vec3(0.84, 0.80, 0.70);
    const goldPiping = vec3(0.84, 0.65, 0.24);
    const redAccent = vec3(0.76, 0.22, 0.22);

    // Classic cycling jersey bands: wide mint center + crisp ivory outer stripes + thin gold & crimson trim lines
    const outerIvory = smoothstep(float(0.18), float(0.21), abs(u.sub(0.5)));
    const outerMintEdge = smoothstep(float(0.36), float(0.39), abs(u.sub(0.5)));
    const col = mix(mintCol, ivoryCol, outerIvory).toVar();
    col.assign(mix(col, mintCol.mul(0.82), outerMintEdge));
    // Thin horizontal gold shoulder & hem trim
    const hemBand = smoothstep(float(0.10), float(0.06), v).add(smoothstep(float(0.90), float(0.94), v));
    col.assign(mix(col, goldPiping, clamp(hemBand, float(0.0), float(1.0)).mul(0.85)));
    // Subtle crimson French Grand Tour center pinstripe
    const pin = smoothstep(float(0.025), float(0.008), abs(u.sub(0.5)));
    col.assign(mix(col, redAccent, pin.mul(0.75)));
    return col;
  });
  jerseyMat.colorNode = evalJerseyColor();
  // Subtle game-only camera-facing wrap keeps racing jersey readable (>= 45 luma) in Carnival Night!
  jerseyMat.emissiveNode = Fn(() => {
    const nW = normalize(normalWorld);
    const vW = normalize(cameraPosition.sub(positionWorld));
    const nDotV = max(dot(nW, vW), float(0.0));
    return evalJerseyColor().mul(shaderUniforms.uRimTint).mul(0.16).mul(nDotV).mul(shaderUniforms.uGameFx);
  })();

  const jerseyPatchGeo = buildBackPatchGeometry(0.118, 0.232, 0.116, 0.0045, false, 14, 12);
  const jerseyMesh = new THREE.Mesh(jerseyPatchGeo, jerseyMat);
  jerseyMesh.castShadow = false;
  jerseyMesh.receiveShadow = true;
  kit.add(jerseyMesh);

  // 2. Crisp Oval "07" Parisian Cycling Number Badge pinned cleanly OVER the jersey & courier strap (100% unobstructed!)
  const badgeTex = createRacingBadgeTexture();
  const badgeMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#EFE8DA'),
    ...(badgeTex ? { map: badgeTex } : {}),
    roughness: 0.70,
    metalness: 0.0,
    sheen: 0.25,
    sheenColor: new THREE.Color('#FFF5E0'),
    sheenRoughness: 0.80,
    side: THREE.DoubleSide
  });
  badgeMat.emissiveNode = Fn(() => {
    const nW = normalize(normalWorld);
    const vW = normalize(cameraPosition.sub(positionWorld));
    const nDotV = max(dot(nW, vW), float(0.0));
    const baseSample = badgeTex ? texture(badgeTex, uv()).rgb : vec3(0.90, 0.86, 0.78);
    return baseSample.mul(shaderUniforms.uRimTint).mul(0.16).mul(nDotV).mul(shaderUniforms.uGameFx);
  })();
  const badgeGeo = buildBackPatchGeometry(0.078, 0.236, 0.060, 0.0155, true, 12, 10);
  const badgeMesh = new THREE.Mesh(badgeGeo, badgeMat);
  badgeMesh.castShadow = false;
  badgeMesh.receiveShadow = true;
  kit.add(badgeMesh);

  // 3. Stitched Brown Leather Courier Satchel slung diagonally across the frog's back (tucked cleanly beneath the "07" bib!)
  const leatherMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#D8C8B4'),
    map: cloneHeroTexture(heroTextures.leatherBrown, 1.8, 1.8),
    bumpMap: cloneHeroTexture(heroTextures.leatherBump, 1.8, 1.8),
    bumpScale: 0.0045,
    roughness: 0.48,
    metalness: 0.04,
    clearcoat: 0.20,
    clearcoatRoughness: 0.32
  });
  const brassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#E8B84B'),
    roughness: 0.20,
    metalness: 0.92,
    clearcoat: 0.55
  });

  // Diagonal leather shoulder strap routed snugly at offset 0.0072 beneath the pinned "07" bib and gently swept low toward right hip!
  const strapPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 12; i++) {
    const s = i / 12;
    const sx = 0.118 - s * 0.214; // +0.118 (left shoulder) -> -0.096 (right lower hip)
    const sy = 0.336 - s * 0.224 - Math.sin(s * Math.PI) * 0.036;
    strapPts.push(projectOntoTorsoBack(sx, sy, 0.0072, new THREE.Vector3()));
  }
  const strapCurve = new THREE.CatmullRomCurve3(strapPts);
  const strapGeo = buildTaperedTube(strapCurve, 22, 6, () => 0.0068);
  const strapMesh = new THREE.Mesh(strapGeo, leatherMat);
  strapMesh.castShadow = false;
  strapMesh.receiveShadow = true;
  kit.add(strapMesh);

  // Tiny brass strap adjuster buckle near upper-left shoulder (well clear of the "07" badge!)
  const bucklePos = strapCurve.getPointAt(0.14);
  const strapBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.016, 0.009), brassMat);
  strapBuckle.position.copy(bucklePos);
  strapBuckle.rotation.set(0.15, -0.25, -0.78);
  kit.add(strapBuckle);

  // Compact plump stitched courier leather pouch nestled cleanly at lower-right back hip
  const pouchAnchor = projectOntoTorsoBack(-0.088, 0.106, 0.026, new THREE.Vector3());
  const pouch = new THREE.Group();
  pouch.position.copy(pouchAnchor);
  pouch.rotation.set(-0.18, 0.42, -0.24);

  const bagBody = new THREE.Mesh(new THREE.BoxGeometry(0.112, 0.078, 0.044), leatherMat);
  bagBody.castShadow = false;
  bagBody.receiveShadow = true;
  pouch.add(bagBody);

  // Curved top flap overhanging front of satchel
  const flap = new THREE.Mesh(new THREE.BoxGeometry(0.116, 0.042, 0.048), leatherMat);
  flap.position.set(0, 0.022, -0.003);
  pouch.add(flap);

  // Twin vertical stitched leather keeper straps + gleaming brass clasps
  for (const bx of [-0.032, 0.032]) {
    const keeper = new THREE.Mesh(new THREE.BoxGeometry(0.013, 0.056, 0.006), leatherMat);
    keeper.position.set(bx, 0.008, -0.026);
    pouch.add(keeper);
    const clasp = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.012, 0.008), brassMat);
    clasp.position.set(bx, -0.010, -0.028);
    pouch.add(clasp);
  }

  // Cheeky rolled Parisian dispatch scroll peeking out of upper satchel corner!
  const scrollMat = new THREE.MeshStandardMaterial({ color: '#E2D0A8', roughness: 0.86 });
  const scroll = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.072, 10), scrollMat);
  scroll.position.set(0.046, 0.044, 0.004);
  scroll.rotation.z = -0.58;
  pouch.add(scroll);
  const ribbonMat = new THREE.MeshStandardMaterial({ color: '#C83434', roughness: 0.65 });
  const scrollTie = new THREE.Mesh(new THREE.CylinderGeometry(0.0145, 0.0145, 0.010, 10), ribbonMat);
  scrollTie.position.copy(scroll.position);
  scrollTie.rotation.copy(scroll.rotation);
  pouch.add(scrollTie);

  kit.add(pouch);
  return kit;
}

/**
 * Build SDF-sculpted wide flat tree-frog head with:
 *  - Broad flat silhouette & rounded snout
 *  - Elevated eye turrets nestled seamlessly into sculpted lower-orbital cheek cushions
 *  - Plump rosy-blush Pixar cheeks, cheek-corner smile tuck cushions & warm sculpted lower lip
 *  - Smooth cream throat base
 */
function buildHeadGeometry(): THREE.BufferGeometry {
  return buildSDFGeometry(
    (x, y, z) => {
      // Wide flat tree-frog cranium & broad snout
      const cranium = sdEllipsoid(x, y, z, 0, 0.048, 0.038, 0.168, 0.084, 0.132);
      const snout = sdEllipsoid(x, y, z, 0, 0.044, 0.118, 0.136, 0.056, 0.092);
      // Plump happy Pixar cheek apples wrapping around the wide mouth
      const cheekL = sdEllipsoid(x, y, z, 0.123, 0.040, 0.074, 0.073, 0.056, 0.075);
      const cheekR = sdEllipsoid(x, y, z, -0.123, 0.040, 0.074, 0.073, 0.056, 0.075);
      // Soft throat & sculpted warm lower-lip chin pad
      const throat = sdEllipsoid(x, y, z, 0, -0.008, 0.068, 0.116, 0.052, 0.100);
      const lowerLip = sdEllipsoid(x, y, z, 0, 0.001, 0.145, 0.096, 0.026, 0.056);
      // Elevated eye turrets sitting proudly ON TOP of the head + organic orbital cheek cushions
      const turretL = sdSphere(x, y, z, 0.088, 0.118, 0.054, 0.065);
      const turretR = sdSphere(x, y, z, -0.088, 0.118, 0.054, 0.065);
      const orbL = sdEllipsoid(x, y, z, 0.096, 0.084, 0.096, 0.048, 0.027, 0.044);
      const orbR = sdEllipsoid(x, y, z, -0.096, 0.084, 0.096, 0.048, 0.027, 0.044);
      // Cute brow ridge bridge between eyes
      const brow = sdCapsule(x, y, z, -0.065, 0.102, 0.045, 0.065, 0.102, 0.045, 0.034);

      let d = smin(cranium, snout, 0.055);
      d = smin(d, cheekL, 0.046);
      d = smin(d, cheekR, 0.046);
      d = smin(d, throat, 0.042);
      d = smin(d, lowerLip, 0.032);
      d = smin(d, turretL, 0.034);
      d = smin(d, turretR, 0.034);
      d = smin(d, orbL, 0.028);
      d = smin(d, orbR, 0.028);
      d = smin(d, brow, 0.030);

      // Carve clean eye sockets on the front of the elevated eye turrets
      const sockL = sdSphere(x, y, z, 0.092, 0.125, 0.078, 0.048);
      const sockR = sdSphere(x, y, z, -0.092, 0.125, 0.078, 0.048);
      d = ssub(d, sockL, 0.012);
      d = ssub(d, sockR, 0.012);

      // Soft cheek-corner smile tuck cushions (plump joyful grin lift right above smile corners!)
      const lipL = sdEllipsoid(x, y, z, 0.134, 0.055, 0.100, 0.045, 0.036, 0.048);
      const lipR = sdEllipsoid(x, y, z, -0.134, 0.055, 0.100, 0.045, 0.036, 0.048);
      d = smin(d, lipL, 0.036);
      d = smin(d, lipR, 0.036);

      return d;
    },
    {
      boundsMin: [-0.22, -0.09, -0.13],
      boundsMax: [0.22, 0.21, 0.24],
      resolution: [46, 36, 42],
      smoothIterations: 6
    }
  );
}

/** Build jaunty vintage round brown leather cycling cap with 3D stitched seam piping & brass rivets */
function buildCyclingCap(heroTextures: HeroTextures): THREE.Group {
  const cap = new THREE.Group();
  const capMat = createLeatherCapMaterial(heroTextures);
  const seamPipingMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#5A331C'),
    map: cloneHeroTexture(heroTextures.leatherBrown, 1.5, 1.5),
    roughness: 0.56,
    metalness: 0.04,
    clearcoat: 0.14,
    clearcoatRoughness: 0.40
  });
  const brassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F0BE4C'),
    emissive: new THREE.Color('#593406'),
    emissiveIntensity: 0.10,
    metalness: 0.92,
    roughness: 0.18,
    clearcoat: 0.55
  });

  // Plump jaunty round vintage brown leather dome crown
  const domeGeo = new THREE.SphereGeometry(0.116, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.56);
  domeGeo.scale(1.06, 0.88, 1.08);
  const dome = new THREE.Mesh(domeGeo, capMat);
  dome.castShadow = true;
  dome.receiveShadow = true;
  cap.add(dome);

  // 6 real 3D curved stitched seam piping ridges arching from headband rim to crown button
  for (let p = 0; p < 6; p++) {
    const az = (p / 6) * Math.PI * 2;
    const seamPts: THREE.Vector3[] = [];
    const steps = 10;
    for (let s = 0; s <= steps; s++) {
      const phi = 0.08 + (s / steps) * (Math.PI * 0.52 - 0.08);
      const r = 0.1172;
      seamPts.push(
        new THREE.Vector3(
          Math.sin(phi) * Math.sin(az) * r * 1.06,
          Math.cos(phi) * r * 0.88,
          Math.sin(phi) * Math.cos(az) * r * 1.08
        )
      );
    }
    const seamCurve = new THREE.CatmullRomCurve3(seamPts);
    const seamMesh = new THREE.Mesh(
      buildTaperedTube(seamCurve, 14, 6, (u) => 0.0022 + 0.0012 * Math.sin(u * Math.PI)),
      seamPipingMat
    );
    cap.add(seamMesh);
  }

  // Stitched leather headband trim around bottom rim
  const bandGeo = new THREE.TorusGeometry(0.116, 0.0125, 12, 36);
  bandGeo.rotateX(Math.PI * 0.5);
  bandGeo.scale(1.05, 1.0, 1.06);
  const band = new THREE.Mesh(bandGeo, capMat);
  band.position.y = 0.004;
  cap.add(band);

  // Cute small curved brown leather visor peeking forward cleanly between the big golden eyes!
  const visorGeo = new THREE.SphereGeometry(0.072, 22, 12, 0, Math.PI, 0, Math.PI * 0.45);
  visorGeo.scale(0.88, 0.18, 1.06);
  const visor = new THREE.Mesh(visorGeo, capMat);
  visor.position.set(0, 0.012, 0.104);
  visor.rotation.x = -0.26;
  visor.castShadow = true;
  cap.add(visor);

  // Delicate stitched leather brim bead along the curved front visor edge
  const brimPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 12; i++) {
    const a = (i / 12) * Math.PI;
    brimPts.push(new THREE.Vector3(Math.cos(a) * 0.062, 0.002, Math.sin(a) * 0.076));
  }
  const brimMesh = new THREE.Mesh(
    buildTaperedTube(new THREE.CatmullRomCurve3(brimPts), 16, 6, () => 0.0026),
    seamPipingMat
  );
  brimMesh.position.copy(visor.position);
  brimMesh.rotation.copy(visor.rotation);
  cap.add(brimMesh);

  // Subtle vintage brass rivet studs flanking the visor temple joints (never obstructing eyes!)
  const rivetGeo = new THREE.SphereGeometry(0.0052, 10, 8);
  for (const side of [-1, 1]) {
    const rivet = new THREE.Mesh(rivetGeo, brassMat);
    rivet.scale.set(1.0, 1.0, 0.65);
    rivet.position.set(side * 0.066, 0.011, 0.111);
    rivet.rotation.y = side * 0.52;
    cap.add(rivet);
  }

  // Sculpted brass crown button with leather washer collar on top
  const washer = new THREE.Mesh(new THREE.TorusGeometry(0.0145, 0.0032, 8, 18), seamPipingMat);
  washer.rotation.x = Math.PI * 0.5;
  washer.position.set(0, 0.100, 0);
  cap.add(washer);

  const btn = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 10), brassMat);
  btn.scale.set(1, 0.56, 1);
  btn.position.set(0, 0.103, 0);
  cap.add(btn);

  return cap;
}

interface ScarfTail {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  basePos: Float32Array;
  tassels: THREE.Group[];
  length: number;
  width: number;
  sideOffset: number;
  phaseOffset: number;
  segsL: number;
}

function buildDynamicScarfTail(
  mat: THREE.Material,
  length: number,
  width: number,
  sideOffset: number,
  phaseOffset: number
): ScarfTail {
  // Plush closed 3D knitted strip (rounded pill cross-section so the scarf has genuine chunky woolen volume from EVERY angle!)
  const segsL = 28;
  const profileSegs = 12;
  const stride = profileSegs + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let s = 0; s <= segsL + 1; s++) {
    const isHemCap = s > segsL;
    const tAlong = isHemCap ? 1.0 : s / segsL;
    // Gentle organic flare from knot exit toward flowing fringed end
    const halfW = width * 0.5 * (0.86 + 0.22 * Math.pow(tAlong, 0.85));
    const halfH = isHemCap ? 0.0002 : 0.0066 * (1.0 - 0.14 * tAlong);
    const zCoord = isHemCap ? -(length + 0.003) : -tAlong * length;

    for (let p = 0; p <= profileSegs; p++) {
      const frac = p / profileSegs;
      const theta = frac * Math.PI * 2;
      const ca = Math.cos(theta);
      const sa = Math.sin(theta);
      // Soft pillowed rectangle cross-section
      const px = Math.sign(ca) * Math.pow(Math.abs(ca), 0.54) * halfW;
      const py = Math.sign(sa) * Math.pow(Math.abs(sa), 0.72) * halfH;
      positions.push(px, py, zCoord);
      // Map UV seamlessly across top and bottom knit faces (0..1 -> 1..0) so cable-knit braids wrap cleanly around edges!
      const uAcross = frac <= 0.5 ? frac * 2.0 : (1.0 - frac) * 2.0;
      uvs.push(uAcross, tAlong);
    }
  }

  for (let s = 0; s <= segsL; s++) {
    for (let p = 0; p < profileSegs; p++) {
      const a = s * stride + p;
      const b = a + 1;
      const c = (s + 1) * stride + p;
      const d = c + 1;
      // Outward-facing winding along -Z
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  const basePos = new Float32Array(positions);
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  // Fuller braided cream wool fringe tassels (7 plush knotted strands along trailing hem!)
  const tassels: THREE.Group[] = [];
  const tasselMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F6E8CC'),
    roughness: 0.92,
    sheen: 0.55,
    sheenColor: new THREE.Color('#FFF8E4'),
    sheenRoughness: 0.85
  });
  const knotGeo = new THREE.SphereGeometry(0.0072, 8, 6);
  const strandGeo = new THREE.CylinderGeometry(0.0060, 0.0034, 0.056, 7);
  strandGeo.rotateX(Math.PI * 0.5);
  strandGeo.translate(0, 0, -0.028);

  const tasselCount = 7;
  for (let k = 0; k < tasselCount; k++) {
    const tGroup = new THREE.Group();
    const tKnot = new THREE.Mesh(knotGeo, tasselMat);
    tKnot.scale.set(1.0, 0.9, 1.15);
    const tStrand = new THREE.Mesh(strandGeo, tasselMat);
    // Slight natural handcrafted length variation across fringe
    const lenVar = 0.90 + 0.20 * Math.abs(Math.sin(k * 2.17 + phaseOffset));
    tStrand.scale.set(1.0, 1.0, lenVar);
    tStrand.castShadow = true;
    tGroup.add(tKnot, tStrand);
    mesh.add(tGroup);
    tassels.push(tGroup);
  }

  return { mesh, geo, basePos, tassels, length, width, sideOffset, phaseOffset, segsL };
}

function updateScarfTail(
  tail: ScarfTail,
  t: number,
  steer: number,
  speedNorm?: number,
  jumpVy?: number
): void {
  const pos = tail.geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const L = tail.length;
  // Cinema Mode passes speedNorm=undefined & jumpVy=undefined -> exact baseline factors (1.0 / 0.0)!
  const hasDynSpeed = typeof speedNorm === 'number' && Number.isFinite(speedNorm);
  const spd = hasDynSpeed ? Math.max(0, Math.min(1.5, speedNorm)) : 0;
  const ampScale = hasDynSpeed ? 0.80 + spd * 0.58 : 1.0;
  const speedLift = hasDynSpeed ? spd * 0.058 : 0.0;
  const vyClamp = typeof jumpVy === 'number' && Number.isFinite(jumpVy) ? Math.max(-7, Math.min(9, jumpVy)) : 0;
  const jumpTrailY = -vyClamp * 0.020;

  for (let i = 0; i < count; i++) {
    const bx = tail.basePos[i * 3];
    const by = tail.basePos[i * 3 + 1];
    const bz = tail.basePos[i * 3 + 2]; // 0 to -L
    const u = Math.max(0, Math.min(1, -bz / L));
    const amp = Math.pow(u, 1.32) * ampScale;

    // Multi-harmonic traveling wind waves streaming gracefully backward behind shoulder!
    const waveY =
      (0.052 * Math.sin(u * 7.2 - t * 11.2 + tail.phaseOffset) +
        0.020 * Math.sin(u * 13.5 - t * 17.5 + tail.phaseOffset * 1.7)) *
      amp;
    const waveX =
      (0.058 * Math.sin(u * 5.6 - t * 8.4 + tail.phaseOffset + 1.1) +
        0.022 * Math.cos(u * 10.2 - t * 14.0 + tail.phaseOffset)) *
        amp +
      tail.sideOffset * (0.18 + 0.52 * u) -
      steer * 0.14 * u;

    // Slight graceful lift in forward airflow + dynamic speed lift & airborne slipstream trail
    const drapeY = (-0.062 + speedLift + jumpTrailY) * u + 0.034 * Math.sin(u * Math.PI);

    // Rigid 2D rotation of the full 3D pill cross-section so plush thickness never squashes when twisting!
    const twist = (0.42 * Math.sin(u * 5.0 - t * 7.5 + tail.phaseOffset) + tail.sideOffset * 0.85) * amp;
    const ct = Math.cos(twist);
    const st = Math.sin(twist);
    const rx = bx * ct - by * st;
    const ry = bx * st + by * ct;

    // Subtle foreshortening when flapping
    const zShort = bz * (1.0 - 0.04 * Math.min(1.4, amp));

    pos.setXYZ(i, rx + waveX, ry + waveY + drapeY, zShort);
  }
  pos.needsUpdate = true;
  tail.geo.computeVertexNormals();

  // Position fuller cream wool fringe tassels cleanly along trailing hem (u = 1)
  const tipU = 1.0;
  const tipWaveY =
    (0.052 * Math.sin(tipU * 7.2 - t * 11.2 + tail.phaseOffset) +
      0.020 * Math.sin(tipU * 13.5 - t * 17.5 + tail.phaseOffset * 1.7)) *
    ampScale;
  const tipWaveX =
    (0.058 * Math.sin(tipU * 5.6 - t * 8.4 + tail.phaseOffset + 1.1) +
      0.022 * Math.cos(tipU * 10.2 - t * 14.0 + tail.phaseOffset)) *
      ampScale +
    tail.sideOffset * 0.70 -
    steer * 0.14;
  const tipTwist = (0.42 * Math.sin(5.0 - t * 7.5 + tail.phaseOffset) + tail.sideOffset * 0.85) * ampScale;
  const tipSpan = tail.width * 0.94;

  for (let k = 0; k < tail.tassels.length; k++) {
    const frac = (k / (tail.tassels.length - 1) - 0.5) * tipSpan;
    const tm = tail.tassels[k];
    tm.position.set(
      tipWaveX + frac * Math.cos(tipTwist),
      tipWaveY - 0.062 + speedLift + jumpTrailY + frac * Math.sin(tipTwist),
      -L * 0.96 - 0.004
    );
    tm.rotation.y = 0.28 * Math.sin(t * 14.5 + k * 1.15 + tail.phaseOffset);
    tm.rotation.x = 0.24 * Math.cos(t * 12.2 + k * 0.95);
    tm.rotation.z = tipTwist;
  }
}

export function createFrog(): FrogRig {
  const heroTextures = getHeroTextures();
  const root = new THREE.Group();

  // Shared game-only FX & district rim uniforms (defaults to Cinema baseline: uGameFx=0.0!)
  const shaderUniforms: FrogShaderUniforms = {
    uGameFx: createScalarUniform(0.0),
    uRimTint: createVec3Uniform(1.0, 0.82, 0.52),
    uRimStrength: createScalarUniform(1.0),
    uFlowIntensity: createScalarUniform(0.0)
  };

  const torsoMat = createFrogSkinMaterial(0, heroTextures, shaderUniforms);
  const headMat = createFrogSkinMaterial(1, heroTextures, shaderUniforms);
  const limbMat = createFrogSkinMaterial(2, heroTextures, shaderUniforms, false, true);
  const footMat = createFrogSkinMaterial(3, heroTextures, shaderUniforms);
  const gripHandMat = createFrogSkinMaterial(5, heroTextures, shaderUniforms);
  const eyeMat = createFrogEyeMaterial(heroTextures);
  const scarfCollarMat = createRedKnitScarfMaterial(heroTextures, 2.2, 6.8, false);
  const scarfKnotMat = createRedKnitScarfMaterial(heroTextures, 2.4, 2.4, false);
  const scarfTailAMat = createRedKnitScarfMaterial(heroTextures, 1.0, 6.2, true);
  const scarfTailBMat = createRedKnitScarfMaterial(heroTextures, 0.85, 4.9, true);

  // --- TORSO GROUP (seated on brown leather saddle, leaning slightly forward) ---
  const torsoGroup = new THREE.Group();
  root.add(torsoGroup);

  const torsoGeo = buildTorsoGeometry();
  const torsoMesh = new THREE.Mesh(torsoGeo, torsoMat);
  torsoMesh.castShadow = true;
  torsoMesh.receiveShadow = true;
  torsoGroup.add(torsoMesh);

  // Removable Game-Only Grand Tour Racing Jersey trim + oval "07" badge + stitched courier satchel
  const grandTourBackKit = buildGrandTourBackKit(heroTextures, shaderUniforms);
  torsoGroup.add(grandTourBackKit);

  // --- HEAD PIVOT (wide flat tree-frog head, golden eyes, smile, throat sac, cycling cap) ---
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.415, 0.025);
  torsoGroup.add(headPivot);

  const headGeo = buildHeadGeometry();
  const headMesh = new THREE.Mesh(headGeo, headMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headPivot.add(headMesh);

  // Camera targeting anchor centered right between the big eyes & happy smile
  const faceTarget = new THREE.Object3D();
  faceTarget.position.set(0, 0.085, 0.095);
  headPivot.add(faceTarget);

  // Inflatable pale cream-yellow vocal / throat sac (velvety-dewy, swells at ~9.1s / 14.8s!)
  const throatSacMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F5E8B0'),
    bumpMap: cloneHeroTexture(heroTextures.frogSkinBump, 2.0, 2.0),
    bumpScale: 0.0022,
    emissive: new THREE.Color('#E8C868'),
    emissiveIntensity: 0.06,
    roughness: 0.38,
    clearcoat: 0.26,
    clearcoatRoughness: 0.24,
    sheen: 0.48,
    sheenColor: new THREE.Color('#FFF8D6'),
    sheenRoughness: 0.60
  });
  const throatSac = new THREE.Mesh(new THREE.SphereGeometry(0.086, 26, 20), throatSacMat);
  throatSac.position.set(0, -0.024, 0.095);
  throatSac.scale.set(1.02, 0.45, 0.85);
  throatSac.castShadow = true;
  throatSac.receiveShadow = true;
  headPivot.add(throatSac);

  // --- BIG GLOSSY GOLDEN-AMBER EYES + EXPRESSIVE BROW ARCHES + HAPPY LOWER-LID CRINKLES + SLOW BLINKS ---
  const eyeGeo = new THREE.SphereGeometry(0.056, 32, 24);
  const lidGeo = new THREE.SphereGeometry(0.0595, 26, 16, 0, Math.PI * 2, 0, Math.PI * 0.54);
  const lidMat = createFrogSkinMaterial(4, heroTextures, shaderUniforms, true);

  const upperEyelids: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const eyeSocket = new THREE.Group();
    eyeSocket.position.set(side * 0.092, 0.132, 0.074);
    // Slight outward tree-frog eye angle so eyes read boldly from BOTH front AND side!
    eyeSocket.rotation.set(-0.08, side * 0.24, 0);
    headPivot.add(eyeSocket);

    const eyeball = new THREE.Mesh(eyeGeo, eyeMat);
    eyeball.castShadow = true;
    eyeSocket.add(eyeball);

    // Expressive curved green Pixar brow arch nestled proudly above the eye socket (clears upper lid blink sweep!)
    const browCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-side * 0.050, 0.036, 0.024),
      new THREE.Vector3(-side * 0.022, 0.060, 0.026),
      new THREE.Vector3(side * 0.012, 0.064, 0.022),
      new THREE.Vector3(side * 0.044, 0.050, 0.012),
      new THREE.Vector3(side * 0.058, 0.024, 0.002)
    ]);
    const browArch = new THREE.Mesh(
      buildTaperedTube(browCurve, 22, 10, (u) => 0.0046 + 0.0052 * Math.sin(u * Math.PI)),
      lidMat
    );
    browArch.castShadow = true;
    browArch.receiveShadow = true;
    eyeSocket.add(browArch);

    // Plump organic lower eyelid cradle curving gently up in a warm happy Duchenne smile squint!
    const lowerLidCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-side * 0.054, -0.004, 0.016),
      new THREE.Vector3(-side * 0.028, -0.044, 0.027),
      new THREE.Vector3(0, -0.049, 0.031),
      new THREE.Vector3(side * 0.032, -0.042, 0.023),
      new THREE.Vector3(side * 0.055, -0.002, 0.010)
    ]);
    const lowerLid = new THREE.Mesh(
      buildTaperedTube(lowerLidCurve, 22, 10, (u) => 0.0044 + 0.0052 * Math.sin(u * Math.PI)),
      lidMat
    );
    lowerLid.receiveShadow = true;
    eyeSocket.add(lowerLid);

    // Subtle warm happy lower-lid crinkle crescent tucked gently beneath the outer lower lid!
    const crinkleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-side * 0.020, -0.058, 0.026),
      new THREE.Vector3(side * 0.012, -0.060, 0.024),
      new THREE.Vector3(side * 0.046, -0.044, 0.016),
      new THREE.Vector3(side * 0.060, -0.018, 0.006)
    ]);
    const lowerCrinkle = new THREE.Mesh(
      buildTaperedTube(crinkleCurve, 16, 8, (u) => 0.0020 + 0.0036 * Math.sin(u * Math.PI)),
      lidMat
    );
    lowerCrinkle.receiveShadow = true;
    eyeSocket.add(lowerCrinkle);

    // Animated upper eyelid dome (rotates down cleanly over eyeball during slow blinks!)
    const upperLidPivot = new THREE.Group();
    const upperLidMesh = new THREE.Mesh(lidGeo, lidMat);
    upperLidMesh.castShadow = true;
    upperLidMesh.receiveShadow = true;
    upperLidPivot.add(upperLidMesh);
    // Cute curved brow ridge trim along leading edge of upper lid
    const lidRim = new THREE.Mesh(new THREE.TorusGeometry(0.059, 0.0052, 8, 24, Math.PI), lidMat);
    lidRim.rotation.x = Math.PI * 0.5;
    lidRim.receiveShadow = true;
    upperLidPivot.add(lidRim);
    eyeSocket.add(upperLidPivot);
    upperEyelids.push(upperLidPivot);
  }

  // --- SCULPTED CHEERFUL UPWARD-CURVING SMILING MOUTH LINE & CHEEK-CORNER SMILE TUCKS ---
  const smilePts: THREE.Vector3[] = [];
  const smileSegs = 40;
  for (let i = 0; i <= smileSegs; i++) {
    const u = (i / smileSegs) * 2 - 1; // -1..1
    const absU = Math.abs(u);
    const sx = u * 0.165;
    // Unmistakably happy big frog smile: curving smoothly upward across the whole snout into cheerful cheeks!
    const sy = 0.011 + 0.052 * Math.pow(absU, 1.45);
    // Wraps cleanly proud (+2.8mm) on the exact sculpted snout & cheek contour so full smile arc shines clearly!
    const sz = 0.215 - 0.111 * Math.pow(absU, 1.80);
    smilePts.push(new THREE.Vector3(sx, sy, sz));
  }
  const smileCurve = new THREE.CatmullRomCurve3(smilePts);
  const smileMat = new THREE.MeshStandardMaterial({
    color: '#193518',
    roughness: 0.55
  });
  // Organically tapered smile crease (full warm curve in center, tapering delicately into upturned cheek-corner tucks!)
  const smileMesh = new THREE.Mesh(
    buildTaperedTube(smileCurve, 44, 10, (u) => {
      const distEdge = 1.0 - Math.abs(u * 2.0 - 1.0);
      return 0.0018 + 0.0029 * Math.pow(Math.max(0, distEdge), 0.42);
    }),
    smileMat
  );
  headPivot.add(smileMesh);

  // Soft curved smiling cheek-corner tuck creases hugging both joyful cheek corners
  for (const side of [-1, 1]) {
    const tuckCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.160, 0.056, 0.109),
      new THREE.Vector3(side * 0.165, 0.064, 0.102),
      new THREE.Vector3(side * 0.161, 0.073, 0.097)
    ]);
    const tuck = new THREE.Mesh(
      buildTaperedTube(tuckCurve, 12, 8, (u) => 0.0014 + 0.0026 * Math.sin(u * Math.PI)),
      smileMat
    );
    headPivot.add(tuck);
  }

  // Two cute frog nostrils on snout top
  const nostrilMat = new THREE.MeshStandardMaterial({ color: '#1B441C', roughness: 0.68 });
  for (const side of [-1, 1]) {
    const nos = new THREE.Mesh(new THREE.SphereGeometry(0.0060, 10, 8), nostrilMat);
    nos.scale.set(1.2, 0.72, 0.9);
    nos.position.set(side * 0.032, 0.085, 0.188);
    headPivot.add(nos);
  }

  // --- SMALL ROUND BROWN LEATHER CYCLING CAP (jauntily perched behind/between eyes!) ---
  const cyclingCap = buildCyclingCap(heroTextures);
  cyclingCap.position.set(0, 0.118, -0.028);
  cyclingCap.rotation.set(-0.20, 0, 0.05);
  headPivot.add(cyclingCap);

  // --- PLUSH RED CABLE-KNIT SCARF (multi-layered chunky draped collar fold + asymmetric tucked knot + 3D twin tails!) ---
  const scarfCollarGroup = new THREE.Group();
  scarfCollarGroup.position.set(0, 0.396, 0.024);
  torsoGroup.add(scarfCollarGroup);

  const buildDrapedCollarLayer = (
    majorR: number,
    tubeR: number,
    scaleX: number,
    scaleZ: number,
    frontDip: number,
    foldPhase: number
  ): THREE.BufferGeometry => {
    const geo = new THREE.TorusGeometry(majorR, tubeR, 20, 44);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      uv.setXY(i, v, u);
    }
    geo.rotateX(Math.PI * 0.5);
    geo.scale(scaleX, 1.0, scaleZ);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ang = Math.atan2(x, z); // 0 at front (+Z)
      // Organic front chest drape & chunky hand-knitted bunching folds
      const frontCos = Math.cos(ang);
      const dip = -frontDip * Math.max(0, frontCos) + 0.008 * Math.sin(ang * 2.0 + foldPhase);
      const bunch = 1.0 + 0.075 * Math.sin(ang * 3.0 + foldPhase);
      pos.setXYZ(i, x * bunch, y * (0.96 + 0.12 * Math.cos(ang * 2.0 + foldPhase)) + dip, z * bunch);
    }
    geo.computeVertexNormals();
    return geo;
  };

  // Layer 1: Primary chunky draped lower scarf wrap
  const collarLowerMesh = new THREE.Mesh(
    buildDrapedCollarLayer(0.118, 0.041, 1.18, 1.00, 0.016, 0.4),
    scarfCollarMat
  );
  collarLowerMesh.castShadow = true;
  collarLowerMesh.receiveShadow = true;
  scarfCollarGroup.add(collarLowerMesh);

  // Layer 2: Cozy asymmetric overlapping upper collar fold (tucked slightly down at front to clear throat-sac puff!)
  const collarUpperMesh = new THREE.Mesh(
    buildDrapedCollarLayer(0.113, 0.029, 1.14, 0.96, 0.024, 2.3),
    scarfCollarMat
  );
  collarUpperMesh.position.set(0.004, 0.020, -0.005);
  collarUpperMesh.rotation.set(0.09, 0.16, -0.08);
  collarUpperMesh.castShadow = true;
  collarUpperMesh.receiveShadow = true;
  scarfCollarGroup.add(collarUpperMesh);

  // Asymmetric 3-part sculpted tucked scarf knot on rider's right-front neck (-X, +Z)
  const knotGroup = new THREE.Group();
  knotGroup.position.set(-0.090, -0.014, 0.064);
  scarfCollarGroup.add(knotGroup);

  const knotBandGeo = new THREE.TorusGeometry(0.036, 0.020, 14, 24);
  knotBandGeo.scale(1.08, 0.92, 1.15);
  const knotBand = new THREE.Mesh(knotBandGeo, scarfKnotMat);
  knotBand.rotation.set(0.45, -0.58, 0.25);
  knotBand.castShadow = true;
  knotBand.receiveShadow = true;
  knotGroup.add(knotBand);

  const knotCore = new THREE.Mesh(new THREE.SphereGeometry(0.038, 16, 12), scarfKnotMat);
  knotCore.scale.set(1.16, 0.92, 1.08);
  knotCore.castShadow = true;
  knotCore.receiveShadow = true;
  knotGroup.add(knotCore);

  const knotExitCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.034, 0.056, 14), scarfKnotMat);
  knotExitCuff.rotation.set(Math.PI * 0.48, 0.0, 0.42);
  knotExitCuff.position.set(-0.020, -0.004, -0.026);
  knotExitCuff.castShadow = true;
  knotGroup.add(knotExitCuff);

  // Layered twin plush 3D tails BOTH emerging organically from the SAME asymmetric tucked knot on rider's right-back shoulder!
  // Streams gracefully backward together in a layered double-ribbon cascade (zero V-horns from rear or crane shots!)
  const scarfTailA = buildDynamicScarfTail(scarfTailAMat, 0.60, 0.088, -0.14, 0.0);
  scarfTailA.mesh.position.set(-0.106, -0.004, 0.018);
  scarfCollarGroup.add(scarfTailA.mesh);

  const scarfTailB = buildDynamicScarfTail(scarfTailBMat, 0.44, 0.072, -0.04, 1.45);
  scarfTailB.mesh.position.set(-0.098, -0.026, 0.006);
  scarfCollarGroup.add(scarfTailB.mesh);

  // --- SEAMLESS CONTINUOUS 2-BONE LIMBS + SDF WEBBED FEET & ANATOMICALLY WRAPPED GRIP HANDS ---
  const footGeo = buildWebbedFootGeometry();
  const leftGripHandGeo = buildGripHandGeometry(1);
  const rightGripHandGeo = buildGripHandGeometry(-1);
  const waveHandGeo = buildFrogHandGeometry(true);

  interface LegParts {
    side: 1 | -1;
    limb: ContinuousLimb;
    foot: THREE.Mesh;
    hipLocal: THREE.Vector3;
  }

  const legs: LegParts[] = ([1, -1] as const).map((side) => {
    const limb = createContinuousLimb(true, side, THIGH_LEN, SHIN_LEN, limbMat);
    const foot = new THREE.Mesh(footGeo, footMat);
    if (side === -1) {
      foot.scale.x = -1; // mirror webbed foot symmetrically
    }
    foot.castShadow = true;
    foot.receiveShadow = true;
    root.add(limb.mesh, foot);
    return {
      side,
      limb,
      foot,
      hipLocal: new THREE.Vector3(side * 0.142, 0.052, 0.022)
    };
  });

  interface ArmParts {
    side: 1 | -1;
    limb: ContinuousLimb;
    gripHand: THREE.Mesh;
    waveHand: THREE.Mesh;
    handGroup: THREE.Group;
    shoulderLocal: THREE.Vector3;
  }

  const arms: ArmParts[] = ([1, -1] as const).map((side) => {
    const limb = createContinuousLimb(false, side, UPPER_ARM_LEN, FOREARM_LEN, limbMat);
    const handGroup = new THREE.Group();
    const gripHand = new THREE.Mesh(side === 1 ? leftGripHandGeo : rightGripHandGeo, gripHandMat);
    const waveHand = new THREE.Mesh(waveHandGeo, footMat);
    if (side === -1) {
      waveHand.scale.x = -1;
    }
    waveHand.visible = false;
    handGroup.add(gripHand, waveHand);

    for (const m of [gripHand, waveHand]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    root.add(limb.mesh, handGroup);
    return {
      side,
      limb,
      gripHand,
      waveHand,
      handGroup,
      shoulderLocal: new THREE.Vector3(side * 0.152, 0.325, 0.016)
    };
  });

  // Ensure every sub-mesh on the frog (eyelids, brows, cap visor/seams, scarf knot/tassels, throat sac) receives building & self shadows consistently!
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.receiveShadow = true;
    }
  });

  // Reusable math vectors (zero per-frame allocations)
  const vHip = new THREE.Vector3();
  const vPedalWorld = new THREE.Vector3();
  const vPedalFrame = new THREE.Vector3();
  const vAnkle = new THREE.Vector3();
  const vKnee = new THREE.Vector3();
  const vAnkleOut = new THREE.Vector3();
  const vPole = new THREE.Vector3();
  const vShoulder = new THREE.Vector3();
  const vGripWorld = new THREE.Vector3();
  const vGripPos = new THREE.Vector3();
  const vLocalOffset = new THREE.Vector3();
  const vHandTarget = new THREE.Vector3();
  const vWaveTarget = new THREE.Vector3();
  const vStyleTarget = new THREE.Vector3();
  const vElbow = new THREE.Vector3();
  const vWrist = new THREE.Vector3();
  const invFrameMat = new THREE.Matrix4();
  const qFrameWorld = new THREE.Quaternion();
  const qFrameWorldInv = new THREE.Quaternion();
  const qGripWorld = new THREE.Quaternion();
  const qGripFrame = new THREE.Quaternion();
  const qBellRoll = new THREE.Quaternion();
  const qReleaseTilt = new THREE.Quaternion();
  const qOpenLift = new THREE.Quaternion();
  const qWaveGoal = new THREE.Quaternion();
  const eWave = new THREE.Euler();
  const tmpAxisX = new THREE.Vector3(1, 0, 0);
  const qGripToWaveBase = new THREE.Quaternion().setFromAxisAngle(tmpAxisX, Math.PI * 0.42);
  const vWavePole = new THREE.Vector3(-0.78, -0.95, 0.15).normalize();
  const vStylePole = new THREE.Vector3(-0.92, -0.40, -0.10).normalize();

  let gameModeEnabled = false;
  const cinemaThroatColor = new THREE.Color('#F5E8B0');
  const gameThroatColor = new THREE.Color('#C9D88A');
  const cinemaThroatEmissive = new THREE.Color('#E8C868');
  const gameThroatEmissive = new THREE.Color('#9CB058');
  const cinemaThroatSheen = new THREE.Color('#FFF8D6');
  const gameThroatSheen = new THREE.Color('#DCE8A6');

  function setGameMode(isGame: boolean): void {
    if (gameModeEnabled === isGame) return;
    gameModeEnabled = isGame;
    shaderUniforms.uGameFx.value = isGame ? 1.0 : 0.0;
    if (!isGame) {
      shaderUniforms.uFlowIntensity.value = 0.0;
    }
    grandTourBackKit.visible = isGame;
    throatSacMat.color.copy(isGame ? gameThroatColor : cinemaThroatColor);
    throatSacMat.emissive.copy(isGame ? gameThroatEmissive : cinemaThroatEmissive);
    throatSacMat.sheenColor.copy(isGame ? gameThroatSheen : cinemaThroatSheen);
  }

  function setRimLight(tint: [number, number, number], strength: number): void {
    shaderUniforms.uRimTint.value.set(tint[0], tint[1], tint[2]);
    shaderUniforms.uRimStrength.value = Math.max(0, Math.min(1.5, Number.isFinite(strength) ? strength : 1.0));
  }

  function update(t: number, crankAngle: number, bike: BikeRig, action: FrogActionState): void {
    // Frog root lives in bike.frameGroup space!
    // (Attaching frog.root to bike.frameGroup means all local coordinates are bike-frame space!)
    bike.frameGroup.updateMatrixWorld(true);
    invFrameMat.copy(bike.frameGroup.matrixWorld).invert();
    bike.frameGroup.getWorldQuaternion(qFrameWorld);
    qFrameWorldInv.copy(qFrameWorld).invert();

    // Expressive optional gameplay pose channels (all 0 in Cinema Mode -> 100% unchanged!)
    const tuck = action.tuck ?? 0;
    const brace = action.brace ?? 0;
    const styleHold = Math.max(0, Math.min(1, action.styleHold ?? 0));
    const hasFlowIntensity = action.flowIntensity !== undefined && Number.isFinite(action.flowIntensity);
    const flowIntensity = hasFlowIntensity ? Math.max(0, Math.min(1, action.flowIntensity!)) : 0;
    shaderUniforms.uFlowIntensity.value = gameModeEnabled ? flowIntensity : 0.0;
    const baseCheer = action.cheer ?? 0;
    // Scale frog cheer progressively across Flow x6 (0.35) -> x7 (0.68) -> x8 (1.0)
    const cheer = hasFlowIntensity
      ? Math.max(baseCheer * (0.42 + 0.58 * flowIntensity), flowIntensity)
      : baseCheer;
    const panic = action.panic ?? 0;
    const trick = action.trick ?? 0;

    // 1. Torso sits on saddle with cheerful pedaling bob, organic breathing & responsive gameplay posture!
    // In Game Mode, shoulders twist naturally with handlebar steering (and open slightly on one-hand Style Hold)
    // while capping stacked pitch/lift/roll so hands stay locked on grips and elbows stay <= 135° pinch-free;
    // Cinema Mode (gameModeEnabled === false) stays 100% locked to exact baseline values!
    const bikeSteer = gameModeEnabled ? bike.steerAngle : 0;
    const steerFrac = gameModeEnabled ? Math.min(1.0, Math.abs(bikeSteer) / 0.52) : 0;
    const tuckBrace = tuck * brace;
    const yawFactor = 0.56 + 0.24 * tuckBrace;
    const torsoYaw = gameModeEnabled ? bikeSteer * yawFactor - 0.18 * styleHold : 0;
    const effBrace = gameModeEnabled ? brace * (1.0 - 0.72 * tuck) : brace;
    const fwdTuckRelief = gameModeEnabled ? 1.0 - (0.34 + 0.24 * tuckBrace) * steerFrac : 1.0;
    const backRelief = gameModeEnabled ? 1.0 - 0.65 * steerFrac : 1.0;
    const noTuck = Math.max(0.0, 1.0 - tuck * 0.9 - brace * 0.6);
    const steerPitchFwd = gameModeEnabled ? (0.08 * steerFrac + 0.05 * styleHold) * noTuck : 0;
    const steerShiftZ = gameModeEnabled ? (0.015 * steerFrac + 0.014 * styleHold) * noTuck : 0;
    const steerSquatY = gameModeEnabled ? -0.012 * steerFrac : 0;

    const rawRaise = 0.018 * cheer + 0.015 * trick + 0.026 * styleHold;
    const rawBackPitch = 0.08 * cheer + 0.11 * panic + 0.06 * trick + 0.14 * styleHold;
    const rawBackShift = 0.016 * panic + 0.014 * styleHold;
    const cappedRaise = gameModeEnabled ? Math.min(0.014, rawRaise) : rawRaise;
    const cappedBackPitch = gameModeEnabled ? Math.min(0.11, rawBackPitch) : rawBackPitch;
    const cappedBackShift = gameModeEnabled ? Math.min(0.012, rawBackShift) : rawBackShift;

    const dropDown = gameModeEnabled
      ? Math.max(-0.048, -0.032 * tuck - 0.044 * effBrace)
      : -0.032 * tuck - 0.044 * brace;
    const fwdShift = gameModeEnabled
      ? Math.min(0.024, (0.028 * tuck + 0.012 * effBrace) * fwdTuckRelief)
      : 0.028 * tuck + 0.012 * brace;
    const fwdPitch = gameModeEnabled
      ? Math.min(0.22, (0.25 * tuck + 0.13 * effBrace) * fwdTuckRelief)
      : 0.25 * tuck + 0.13 * brace;

    const poseDropY = dropDown + cappedRaise * backRelief + steerSquatY;
    const poseShiftZ = fwdShift - cappedBackShift * backRelief + steerShiftZ;
    const posePitch = fwdPitch - cappedBackPitch * backRelief + steerPitchFwd;
    const poseRoll =
      0.065 * panic * Math.sin(t * 26.0) +
      0.04 * cheer * Math.sin(t * 5.2) +
      0.095 * styleHold * Math.sin(t * 6.2);

    const rawTorsoPitch = 0.27 + action.bodyPitch + posePitch;
    const torsoPitch = gameModeEnabled
      ? Math.min(rawTorsoPitch, 0.56 - 0.05 * steerFrac)
      : rawTorsoPitch;
    const rawTorsoRoll = action.bodyRoll + poseRoll;
    const torsoRoll = gameModeEnabled
      ? Math.max(-0.15, Math.min(0.15, rawTorsoRoll))
      : rawTorsoRoll;

    torsoGroup.position.set(
      0,
      bike.anchors.saddleSeat.y + action.bodyBob + poseDropY,
      bike.anchors.saddleSeat.z + 0.008 + poseShiftZ
    );
    torsoGroup.rotation.set(torsoPitch, torsoYaw, torsoRoll);
    // Subtle living-stillness breathing chest scale (keeps frog alive during hero hold!)
    const breathScale = 1.0 + 0.014 * (action.breath - 0.5);
    torsoMesh.scale.set(breathScale, 1.0 + 0.008 * (action.breath - 0.5), breathScale);
    if (gameModeEnabled) {
      grandTourBackKit.scale.copy(torsoMesh.scale);
    }

    // 2. Head look-around (counter-pitched during aero tuck so frog peers fiercely ahead; bright lift on cheer & styleHold!)
    const headPosePitch = -0.22 * tuck + 0.14 * brace - 0.15 * cheer - 0.08 * panic - 0.15 * styleHold;
    const headPoseYaw = 0.16 * styleHold - (gameModeEnabled ? bikeSteer * yawFactor * 0.35 : 0);
    const headPoseRoll = 0.08 * panic * Math.cos(t * 22.0) - 0.08 * cheer * Math.sin(t * 4.5) - 0.12 * styleHold;
    headPivot.rotation.set(
      -0.23 + action.headPitch + headPosePitch,
      action.headYaw + headPoseYaw,
      action.headRoll + headPoseRoll
    );

    // 3. Two slow blinks + expressive wide-eyed cheer/panic/styleHold or braced landing squint!
    const eyeExpr = Math.max(-0.26, Math.min(0.42, 0.34 * brace - 0.14 * cheer - 0.22 * panic - 0.15 * styleHold));
    for (const lid of upperEyelids) {
      // -0.78 rad = wide open sparkling golden eyes, +0.56 rad = softly closed lid
      lid.rotation.x = Math.max(-0.98, Math.min(0.58, -0.78 + action.blink * 1.34 + eyeExpr * (1.0 - action.blink)));
    }

    // 4. Throat-sac puff (~9.1s / 14.8s "ribbit!") with subtle pre-ribbit intake anticipation!
    const p = Math.min(1.0, action.throatPuff + 0.20 * styleHold);
    const pre = action.puffAnticipate;
    throatSac.scale.set(
      1.02 - 0.08 * pre + 0.44 * p,
      0.45 - 0.08 * pre + 0.72 * p,
      0.85 - 0.06 * pre + 0.56 * p
    );
    throatSac.position.set(0, -0.024 + 0.008 * pre - 0.040 * p, 0.095 - 0.006 * pre + 0.038 * p);
    throatSacMat.emissiveIntensity = 0.06 + 0.22 * p + 0.10 * flowIntensity * (gameModeEnabled ? 1 : 0);

    // 5. Dynamic wind-blown red knit scarf (driven by speedNorm & jumpVy in Game Mode; exact baseline in Cinema!)
    const scarfSteer = gameModeEnabled
      ? Math.max(-0.36, Math.min(0.36, bikeSteer))
      : bike.forkPivot.rotation.y;
    updateScarfTail(scarfTailA, t, scarfSteer, action.speedNorm, action.jumpVy);
    updateScarfTail(scarfTailB, t, scarfSteer, action.speedNorm, action.jumpVy);

    torsoGroup.updateMatrixWorld(true);

    // 6. HIND LEGS EXACT 2-BONE IK (feet 100% locked onto pedals, outward knee splay -> ZERO frame clipping!)
    for (const leg of legs) {
      // Hip position in bike.frameGroup space
      vHip.copy(leg.hipLocal).applyMatrix4(torsoGroup.matrix);

      // Exact pedal top surface position in bike.frameGroup space
      const pedalAnchor = leg.side === 1 ? bike.anchors.leftPedalTop : bike.anchors.rightPedalTop;
      pedalAnchor.getWorldPosition(vPedalWorld);
      vPedalFrame.copy(vPedalWorld).applyMatrix4(invFrameMat);

      // Foot ball sits directly on pedal top (vPedalFrame); ankle sits 0.072m back and 0.026m above foot ball
      const phase = leg.side === 1 ? crankAngle : crankAngle + Math.PI;
      // Natural cycling ankle flex: gentle heel lift on downstroke, toes stay firmly planted on pedal!
      const footPitch = 0.08 * Math.cos(phase) - 0.04;
      const heelBack = 0.072 * Math.cos(footPitch);
      const heelUp = 0.024 + 0.072 * Math.sin(-footPitch);
      vAnkle.set(vPedalFrame.x + leg.side * 0.008, vPedalFrame.y + heelUp, vPedalFrame.z - heelBack);

      // Outward + forward frog knee pole vector guarantees zero clipping through the frame!
      vPole.set(leg.side * 0.68, 0.16, 1.0).normalize();
      solveTwoBoneIK(vHip, vAnkle, vPole, THIGH_LEN, SHIN_LEN, vKnee, vAnkleOut);

      updateContinuousLimb(leg.limb, vHip, vKnee, vAnkleOut, vPole);

      // Plant webbed foot directly on top of pedal!
      leg.foot.position.copy(vPedalFrame);
      leg.foot.position.y += 0.002;
      leg.foot.rotation.set(footPitch, leg.side * 0.10, 0);
    }

    // 7. FRONT ARMS EXACT 2-BONE IK (curled palms locked onto leather handlebar grips + joyful right-hand wave at 11s!)
    for (const arm of arms) {
      vShoulder.copy(arm.shoulderLocal).applyMatrix4(torsoGroup.matrix);

      const gripAnchor = arm.side === 1 ? bike.anchors.leftGrip : bike.anchors.rightGrip;
      gripAnchor.getWorldPosition(vGripWorld);
      gripAnchor.getWorldQuaternion(qGripWorld);
      vGripPos.copy(vGripWorld).applyMatrix4(invFrameMat);
      qGripFrame.copy(qFrameWorldInv).multiply(qGripWorld);

      // Compute exact wrist position behind & slightly above the leather grip so curled fingers wrap flush around it!
      vLocalOffset.copy(GRIP_WRIST_OFFSET);

      // Left hand slides gently inward along the grip & flicks thumb toward brass bell striker at t=11.0s / 25.0s
      if (arm.side === 1 && action.bellFlick > 0.005) {
        vLocalOffset.x -= 0.015 * action.bellFlick;
        vLocalOffset.y += 0.006 * action.bellFlick;
        qBellRoll.setFromAxisAngle(tmpAxisX, -0.18 * action.bellFlick);
        qGripFrame.multiply(qBellRoll);
      }

      vHandTarget.copy(vLocalOffset).applyQuaternion(qGripFrame).add(vGripPos);

      // Right hand (side === -1) lifts cleanly off leather grip for joyful wave OR confident Style Hold one-hand air salute!
      const rightLiftBlend = arm.side === -1 ? Math.max(action.waveBlend, styleHold) : 0;
      const isWaving = arm.side === -1 && rightLiftBlend > 0.001;
      const styleMix =
        isWaving && styleHold > 0.001
          ? styleHold / Math.max(0.001, action.waveBlend + styleHold)
          : 0;
      if (isWaving) {
        // Raised cheerful waving position clearly beside frog's right cheek, open palm facing camera!
        vWaveTarget.set(
          -0.37 + 0.075 * action.waveOsc,
          1.34 + 0.032 * Math.cos(action.waveOsc * 2.0),
          0.09
        );
        if (styleMix > 0.001) {
          // Confident one-hand celebratory air pose extending proudly up & outward while holding Wave!
          vStyleTarget.set(
            -0.45 + 0.042 * Math.sin(t * 7.5),
            1.44 + 0.036 * Math.cos(t * 7.5),
            0.03
          );
          vWaveTarget.lerp(vStyleTarget, styleMix);
        }
        // Parabolic lift + backward bar-clearance arc so fingers never clip the grip when releasing or regripping!
        const liftArc = Math.sin(rightLiftBlend * Math.PI) * 0.085;
        vHandTarget.lerp(vWaveTarget, rightLiftBlend);
        vHandTarget.y += liftArc;
        vHandTarget.x -= liftArc * 0.45;
        vHandTarget.z -= liftArc * 0.35;
      }

      // Elbow bends gracefully outward, slightly downward and back (with crisp anticipation dip before wave lift!)
      vPole.set(arm.side * 0.85, -0.58 - (arm.side === -1 ? 0.24 * action.waveAnticipate : 0), -0.45).normalize();
      if (isWaving) {
        // Drop elbow naturally during high wave, or lift slightly outward during confident Style Hold!
        vPole.lerp(vWavePole, rightLiftBlend * (1.0 - styleMix));
        if (styleMix > 0.001) {
          vPole.lerp(vStylePole, rightLiftBlend * styleMix);
        }
      }

      solveTwoBoneIK(vShoulder, vHandTarget, vPole, UPPER_ARM_LEN, FOREARM_LEN, vElbow, vWrist);

      updateContinuousLimb(arm.limb, vShoulder, vElbow, vWrist, vPole);

      // Orient frog hand: exact grip-frame alignment (tracks fork steer!) or smooth slerp into overlapping wave / Style Hold!
      arm.handGroup.position.copy(vWrist);
      if (isWaving && rightLiftBlend > 0.28) {
        arm.gripHand.visible = false;
        arm.waveHand.visible = true;
        const openT = Math.min(1, (rightLiftBlend - 0.28) / 0.45);
        const openSmooth = openT * openT * (3 - 2 * openT);
        // Wrist lags ~55ms behind forearm wave arc (action.waveWristOsc) for authentic Pixar follow-through!
        const styleWristFlourish = styleMix * 0.26 * Math.sin(t * 7.5 - 0.35);
        eWave.set(
          0.12 - 0.14 * styleMix,
          -0.18 - 0.24 * styleMix,
          0.22 + 0.40 * action.waveWristOsc * (1.0 - styleMix) + styleWristFlourish
        );
        qWaveGoal.setFromEuler(eWave);
        qOpenLift.copy(qGripFrame).multiply(qGripToWaveBase);
        arm.handGroup.quaternion.copy(qOpenLift).slerp(qWaveGoal, openSmooth);
      } else {
        arm.gripHand.visible = true;
        arm.waveHand.visible = false;
        arm.handGroup.quaternion.copy(qGripFrame);
        if (isWaving) {
          const releaseT = rightLiftBlend / 0.28;
          qReleaseTilt.setFromAxisAngle(tmpAxisX, -0.32 * releaseT);
          arm.handGroup.quaternion.multiply(qReleaseTilt);
        }
      }
    }
  }

  return {
    root,
    torsoGroup,
    headPivot,
    faceTarget,
    setGameMode,
    setRimLight,
    update
  };
}
