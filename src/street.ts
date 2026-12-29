import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  atan,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  instancedArray,
  instancedBufferAttribute,
  instanceIndex,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_noise_vec3,
  normalMap,
  normalViewGeometry,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  reflect,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SeededRNG, smoothstep as smoothstepJS } from './rng.ts';
import { bikeZ, PIGEON_TAKEOFF_TIME } from './timeline.ts';
import { loadStreetTextures, type StreetTextures } from './streetTextures.ts';
import type { LevelThemeConfig } from './game/types.ts';

export const SUN_DIRECTION = new THREE.Vector3(-0.22, 0.39, 0.89).normalize();
export const TILE_LENGTH = 18.0;
const ROAD_HALF_WIDTH = 2.95;
const SIDEWALK_WIDTH = 2.45;
const BUILDING_X = ROAD_HALF_WIDTH + SIDEWALK_WIDTH; // 5.40m

export interface StreetSystem {
  root: THREE.Group;
  update(t: number, focusZ: number, renderer?: THREE.WebGPURenderer, camPos?: THREE.Vector3): void;
  setTheme(theme: LevelThemeConfig): void;
  setGameplayMode(isGame: boolean): void;
  ready: Promise<void>;
  dustCount: number;
  usesGpuComputeDust: boolean;
}

/** Apply world-metric box-projected UVs (meters per texture repeat) so boxes never stretch textures. */
function applyBoxPlanarUVs(geo: THREE.BufferGeometry, scaleX: number, scaleY = scaleX): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    if (ny > 0.5) {
      uv.setXY(i, px / scaleX, pz / scaleY);
    } else if (nx > 0.5) {
      uv.setXY(i, pz / scaleX, py / scaleY);
    } else {
      uv.setXY(i, px / scaleX, py / scaleY);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/** Apply clean slope-aligned UVs on extruded pitched roofs so barrel tiles flow from ridge down to eaves. */
function applyRoofUVs(geo: THREE.BufferGeometry, depth: number, tileScale = 2.2): THREE.BufferGeometry {
  geo.computeVertexNormals();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    if (Math.abs(nz) > 0.7) {
      uv.setXY(i, px / tileScale, py / tileScale);
    } else if (ny < -0.5) {
      uv.setXY(i, pz / tileScale, px / tileScale);
    } else {
      const eaveX = nx >= 0 ? 0.28 : -depth - 0.15;
      const slopeDist = Math.hypot(px - eaveX, py);
      uv.setXY(i, pz / tileScale, slopeDist / tileScale);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

/** Cupped 12-sided circular leaf-cluster card geometry tightly fitted to tree_leaves.png (minimal empty corners!). */
function createLeafCardGeometry(): THREE.BufferGeometry {
  const segs = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // 0: lifted center
  positions.push(0, 0, 0.24);
  uvs.push(0.5, 0.5);

  // 1..segs: inner ring (radius 0.54, z = 0.14)
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const cx = Math.cos(a);
    const sy = Math.sin(a);
    positions.push(cx * 0.54, sy * 0.54, 0.14);
    uvs.push(0.5 + cx * 0.265, 0.5 + sy * 0.265);
  }

  // segs+1..2*segs: outer ring (radius 1.0, z = -0.05)
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const cx = Math.cos(a);
    const sy = Math.sin(a);
    positions.push(cx, sy, -0.05);
    uvs.push(0.5 + cx * 0.485, 0.5 + sy * 0.485);
  }

  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    const in0 = 1 + i;
    const in1 = 1 + next;
    const out0 = 1 + segs + i;
    const out1 = 1 + segs + next;
    indices.push(0, in0, in1);
    indices.push(in0, out0, out1);
    indices.push(in0, out1, in1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Gently bowed flower-cluster card geometry so balcony & bucket geraniums overflow naturally in 3D. */
function createFlowerCardGeometry(
  width: number,
  height: number,
  bowDepth = 0.075,
  flipU = false
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 4, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = halfW > 1e-4 ? x / halfW : 0;
    const ny = halfH > 1e-4 ? y / halfH : 0;
    const zBow = bowDepth * Math.cos(nx * Math.PI * 0.5) * Math.cos(ny * Math.PI * 0.45);
    // Gentle forward drape at bottom trailing ivy edge
    const drape = ny < 0 ? -ny * bowDepth * 0.32 : 0;
    pos.setZ(i, zBow + drape);
    if (flipU) {
      uv.setX(i, 1.0 - uv.getX(i));
    }
  }
  pos.needsUpdate = true;
  if (flipU) uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Piecewise-vertical front facade geometry facing +X at x = 0 with exact right-handed UVs:
 * u = 0 at +width/2 (viewer's left), u = 1 at -width/2 (viewer's right), v increasing upward.
 * Maps ground + upper storeys seamlessly for both 3- and 4-storey buildings with zero stretching!
 */
function createFacadeFrontGeometry(
  width: number,
  storeys: 3 | 4,
  groundH: number,
  floorH: number,
  corniceH: number,
  v1: number,
  v2: number,
  vTop: number
): THREE.BufferGeometry {
  const halfW = width * 0.5;
  const strips: Array<{ y0: number; y1: number; v0: number; v1: number }> = [];

  // Ground floor (v = 0 .. v1 -> y = 0 .. groundH)
  strips.push({ y0: 0, y1: groundH, v0: 0.0, v1 });
  // 2nd storey (v = v1 .. v2 -> y = groundH .. groundH + floorH)
  strips.push({ y0: groundH, y1: groundH + floorH, v0: v1, v1: v2 });

  if (storeys === 3) {
    // 3rd storey + carved dentil top cornice
    strips.push({ y0: groundH + floorH, y1: groundH + 2 * floorH, v0: v2, v1: vTop });
    strips.push({ y0: groundH + 2 * floorH, y1: groundH + 2 * floorH + corniceH, v0: vTop, v1: 1.0 });
  } else {
    // 4-storey: insert extra clean upper shuttered storey cleanly separated by 3D stringcourse ledges!
    strips.push({ y0: groundH + floorH, y1: groundH + 2 * floorH, v0: v2, v1: vTop });
    strips.push({ y0: groundH + 2 * floorH, y1: groundH + 3 * floorH, v0: v2, v1: vTop });
    strips.push({ y0: groundH + 3 * floorH, y1: groundH + 3 * floorH + corniceH, v0: vTop, v1: 1.0 });
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  for (const s of strips) {
    // CCW triangles facing +X: (BL, BR, TR) and (BL, TR, TL)
    // BL = (0, y0, +halfW) u=0, BR = (0, y0, -halfW) u=1, TR = (0, y1, -halfW) u=1, TL = (0, y1, +halfW) u=0
    positions.push(
      0, s.y0, halfW,
      0, s.y0, -halfW,
      0, s.y1, -halfW,
      0, s.y0, halfW,
      0, s.y1, -halfW,
      0, s.y1, halfW
    );
    for (let k = 0; k < 6; k++) normals.push(1, 0, 0);
    uvs.push(
      0, s.v0,
      1, s.v0,
      1, s.v1,
      0, s.v0,
      1, s.v1,
      0, s.v1
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geo;
}

/** Gently catenary-curved & 3D-bowed alpha-tested vine/bougainvillea banner geometry (faces +Z locally). */
function createVineBannerGeometry(
  width: number,
  height: number,
  uMin: number,
  uMax: number,
  sagDepth: number,
  bowDepth: number,
  flipU = false
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 10, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = halfW > 1e-4 ? x / halfW : 0; // -1 .. +1
    const ny = halfH > 1e-4 ? y / halfH : 0; // -1 .. +1
    // Gentle downward catenary curve highest at ends (nx=+-1), lowest at center (nx=0)
    const sag = -sagDepth * (1.0 - nx * nx);
    // Soft forward 3D pillow bow so garlands stay sculptural from steep street angles
    const bow = bowDepth * Math.cos(nx * Math.PI * 0.5) * (0.65 + 0.35 * Math.cos(ny * Math.PI * 0.45));
    pos.setY(i, y + sag);
    pos.setZ(i, bow);

    const rawU = uv.getX(i);
    const mappedU = flipU ? uMax - rawU * (uMax - uMin) : uMin + rawU * (uMax - uMin);
    uv.setX(i, mappedU);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

const SUN_DIR_NODE = vec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z);
const createTimeUniform = () => uniform(0.0);
type TimeUniform = ReturnType<typeof createTimeUniform>;
const createVec3Uniform = (x = 1, y = 1, z = 1) => uniform(new THREE.Vector3(x, y, z));
type Vec3Uniform = ReturnType<typeof createVec3Uniform>;

/** Nano Banana 3 PBR European cobblestone road material in pure TSL with distance anti-moiré normal attenuation, wet rain sheen & real streetlamp puddle streaks */
function createCobblestoneMaterial(
  textures: StreetTextures,
  uCobbleWetness: TimeUniform,
  uTime: TimeUniform,
  uRainStrength: TimeUniform,
  uLampPositions: readonly Vec3Uniform[]
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 1.0,
    metalness: 0.0
  });

  const roadTint = new THREE.Color('#FAF6F0');
  mat.colorNode = Fn(() => {
    const base = texture(textures.cobbleAlbedo, uv()).rgb.mul(vec3(roadTint.r, roadTint.g, roadTint.b)).toVar();
    // Subtle sunlit wheel-track sheen & shaded granite curb gutters
    const trackWear = exp(pow(abs(positionWorld.x).sub(0.65), float(2.0)).mul(-1.45));
    base.mulAssign(float(0.95).add(trackWear.mul(0.08)));
    const gutter = smoothstep(float(2.55), float(2.90), abs(positionWorld.x));
    base.assign(mix(base, base.mul(vec3(0.68, 0.66, 0.64)), gutter.mul(0.55)));
    // Darken wet cobblestones richly (rain-soaked granite) while leaving dry L1 untouched!
    const puddleNoise = sin(positionWorld.x.mul(1.85).add(positionWorld.z.mul(0.42)))
      .mul(cos(positionWorld.z.mul(0.31).sub(positionWorld.x.mul(1.1))))
      .mul(0.5)
      .add(0.5);
    const wetDarken = mix(float(1.0), mix(float(0.54), float(0.38), puddleNoise), uCobbleWetness);
    return base.mul(wetDarken);
  })();

  mat.roughnessNode = Fn(() => {
    const dryRough = texture(textures.cobbleRoughness, uv()).g.mul(0.94);
    const puddleMask = smoothstep(
      float(0.34),
      float(0.74),
      sin(positionWorld.x.mul(1.65).add(positionWorld.z.mul(0.38)))
        .mul(cos(positionWorld.z.mul(0.28).sub(positionWorld.x.mul(0.9))))
        .mul(0.5)
        .add(0.5)
    );
    const wetRough = mix(float(0.50), float(0.24), puddleMask);
    return mix(dryRough, wetRough, uCobbleWetness);
  })();

  mat.normalNode = Fn(() => {
    const mapped = normalMap(texture(textures.cobbleNormal), vec2(1.05, 1.05));
    // Smooth distance normal attenuation prevents far crane-shot cobblestone moiré!
    const fwRoad = length(fwidth(positionWorld.xz));
    const normalFade = float(1.0).sub(smoothstep(float(0.10), float(0.42), fwRoad));
    const wetFlatten = mix(float(1.0), float(0.40), uCobbleWetness);
    return normalize(mix(normalViewGeometry, mapped, mix(float(0.28), float(1.0), normalFade).mul(wetFlatten)));
  })();

  // Analytic warm reflection streaks from the 8 REAL nearby streetlamps (tiles c..c+3), broken up by real cobble normals + rain ripples!
  // Evaluates to exact vec3(0.0) when uCobbleWetness <= 0.10 (Cinema Mode & dry morning 100% untouched!).
  mat.emissiveNode = Fn(() => {
    const wetGate = smoothstep(float(0.10), float(0.30), uCobbleWetness).toVar();
    const puddleMask = smoothstep(
      float(0.28),
      float(0.76),
      sin(positionWorld.x.mul(1.65).add(positionWorld.z.mul(0.38)))
        .mul(cos(positionWorld.z.mul(0.28).sub(positionWorld.x.mul(0.9))))
        .mul(0.5)
        .add(0.5)
    ).toVar();

    // Real cobblestone normal texture perturbation + organic rain-ripple normals (ZERO woven sin(22x)*cos(22z) grid!)
    const wp = positionWorld;
    const fwRoad = length(fwidth(wp.xz));
    const normalFade = float(1.0).sub(smoothstep(float(0.10), float(0.42), fwRoad));
    const cobbleSlope = texture(textures.cobbleNormal, uv()).xy.mul(2.0).sub(1.0).mul(0.06).mul(normalFade);
    const rippleA = sin(wp.x.mul(13.0).add(wp.z.mul(9.0)).sub(uTime.mul(14.0)))
      .mul(cos(wp.z.mul(11.0).sub(wp.x.mul(7.0)).add(uTime.mul(10.5))))
      .mul(normalFade);
    const rippleB = sin(wp.x.mul(23.0).sub(wp.z.mul(19.0)).add(uTime.mul(19.0))).mul(normalFade);
    const rippleAmp = float(0.022).add(uRainStrength.mul(0.048));
    const ripNx = rippleA.mul(rippleAmp).add(cobbleSlope.x);
    const ripNz = rippleB.mul(rippleAmp).add(cobbleSlope.y);
    const wetN = normalize(vec3(ripNx, float(1.0), ripNz)).toVar();

    const toCam = normalize(cameraPosition.sub(wp)).toVar();
    const refl = reflect(toCam.negate(), wetN).toVar();
    const fresnel = pow(clamp(float(1.0).sub(max(dot(wetN, toCam), float(0.0))), float(0.0), float(1.0)), float(3.4)).toVar();

    const evalLampStreak = (lampPos: any) => {
      const toLamp = lampPos.sub(wp);
      const dist = length(toLamp);
      const lDir = toLamp.div(max(dist, float(0.1)));
      // Anisotropic wet-pavement streak: crisp tight horizontal column (x), elongated vertically down the road (y/z)
      const dx = abs(refl.x.sub(lDir.x)).mul(5.2);
      const dy = abs(refl.y.sub(lDir.y)).mul(1.25);
      const dz = abs(refl.z.sub(lDir.z)).mul(1.15);
      const lobe = exp(dx.mul(dx).add(dy.mul(dy)).add(dz.mul(dz)).negate().mul(2.8));
      const atten = float(1.0).div(float(1.0).add(dist.mul(dist).mul(0.0085)));
      return lobe.mul(atten);
    };

    // Loop over the EXACT SAME 8 real streetlamps (tiles c..c+3) for every fragment -> ZERO 9m discontinuity seams!
    const lampSum = float(0.0).toVar();
    for (let i = 0; i < uLampPositions.length; i++) {
      lampSum.addAssign(evalLampStreak(uLampPositions[i]));
    }

    // Subtle sidewalk shopfront lantern spill near road edges (|x| approaching curbs)
    const curbSpill = smoothstep(float(1.3), float(2.88), abs(wp.x))
      .mul(float(0.55).add(sin(wp.z.mul(0.95)).mul(0.45)))
      .mul(0.10);

    // Distance fade keeps far fog clean
    const camDist = length(cameraPosition.sub(wp));
    const distFade = smoothstep(float(55.0), float(14.0), camDist);

    const warmAmber = vec3(1.0, 0.72, 0.34).mul(min(lampSum.mul(0.82).add(curbSpill), float(0.34)));
    const coolSkySheen = vec3(0.32, 0.48, 0.78).mul(fresnel).mul(0.03);
    const wetMask = wetGate.mul(float(0.35).add(puddleMask.mul(0.65))).mul(distFade);
    return warmAmber.add(coolSkySheen).mul(wetMask);
  })();

  return mat;
}

/** Nano Banana 3 weathered European limestone flagstone sidewalk material in pure TSL with shared wetness & puddles */
function createSidewalkMaterial(
  textures: StreetTextures,
  uCobbleWetness: TimeUniform
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    bumpMap: textures.sidewalkAlbedo,
    bumpScale: 0.018,
    roughness: 1.0,
    metalness: 0.0
  });

  const swTint = new THREE.Color('#FAF5EC');
  mat.colorNode = Fn(() => {
    const base = texture(textures.sidewalkAlbedo, uv()).rgb.mul(vec3(swTint.r, swTint.g, swTint.b));
    const broad = sin(positionWorld.z.mul(0.55).add(positionWorld.x.mul(0.4))).mul(0.5).add(0.5);
    const wallEdge = smoothstep(float(4.6), float(5.4), abs(positionWorld.x));
    const dryCol = base.mul(float(0.95).add(broad.mul(0.06))).mul(float(1.0).sub(wallEdge.mul(0.09)));
    return dryCol.mul(mix(float(1.0), float(0.62), uCobbleWetness));
  })();

  mat.roughnessNode = Fn(() => {
    const puddleMask = smoothstep(
      float(0.38),
      float(0.78),
      sin(positionWorld.x.mul(1.45).sub(positionWorld.z.mul(0.44)))
        .mul(cos(positionWorld.z.mul(0.33).add(positionWorld.x.mul(0.95))))
        .mul(0.5)
        .add(0.5)
    );
    const wetRough = mix(float(0.34), float(0.16), puddleMask);
    return mix(float(0.80), wetRough, uCobbleWetness);
  })();

  return mat;
}

/** Weathered granite road curb material in pure TSL sharing wetness & puddle sheen */
function createCurbMaterial(uCobbleWetness: TimeUniform): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 1.0,
    metalness: 0.0
  });
  const baseCol = new THREE.Color('#B4ACA0');
  mat.colorNode = Fn(() => vec3(baseCol.r, baseCol.g, baseCol.b).mul(mix(float(1.0), float(0.62), uCobbleWetness)))();
  mat.roughnessNode = Fn(() => {
    const puddleNoise = sin(positionWorld.z.mul(0.62).add(positionWorld.x.mul(1.2))).mul(0.5).add(0.5);
    return mix(float(0.78), mix(float(0.32), float(0.16), smoothstep(float(0.35), float(0.78), puddleNoise)), uCobbleWetness);
  })();
  return mat;
}

/** Nano Banana 3 hand-painted European pastel stucco material in pure TSL with warm weathering & ground AO */
function createStuccoMaterial(hexColor: string, textures: StreetTextures): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    bumpMap: textures.stuccoBump,
    bumpScale: 0.032,
    roughness: 0.87,
    metalness: 0.0
  });

  const tint = new THREE.Color(hexColor);
  mat.colorNode = Fn(() => {
    const base = texture(textures.stuccoAlbedo, uv()).rgb.mul(vec3(tint.r, tint.g, tint.b));
    const broad = sin(positionWorld.z.mul(1.15).add(positionWorld.y.mul(0.65))).mul(0.5).add(0.5);
    const groundShade = smoothstep(float(0.0), float(1.75), positionWorld.y);
    return base.mul(float(0.98).add(broad.mul(0.07))).mul(float(0.89).add(groundShade.mul(0.12)));
  })();

  return mat;
}

/** Nano Banana 3 weathered Mediterranean terracotta barrel-tile roof material */
function createTerracottaRoofMaterial(textures: StreetTextures): THREE.MeshStandardNodeMaterial {
  return new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFF8F2'),
    map: textures.roofAlbedo,
    bumpMap: textures.roofAlbedo,
    bumpScale: 0.038,
    roughness: 0.74,
    metalness: 0.0
  });
}

/** Nano Banana 3 illustrated European townhouse facade material in pure TSL with OpenGL tangent-space normal relief */
function createFacadeMaterial(
  albedoTex: THREE.Texture,
  normalTex: THREE.Texture,
  uGameFx: TimeUniform
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    normalMap: normalTex,
    normalScale: new THREE.Vector2(1.42, 1.42),
    roughness: 0.84,
    metalness: 0.0
  });

  const fTint = new THREE.Color('#FFFBF5');
  mat.colorNode = Fn(() => {
    const base = texture(albedoTex, uv()).rgb.mul(vec3(fTint.r, fTint.g, fTint.b));
    const fGroundAO = smoothstep(float(0.0), float(1.10), positionWorld.y);
    const fBroad = sin(positionWorld.z.mul(0.42).add(positionWorld.y.mul(0.32))).mul(0.5).add(0.5);
    const col = base.mul(float(0.93).add(fGroundAO.mul(0.08))).mul(float(0.97).add(fBroad.mul(0.05))).toVar();
    // In Game Mode (uGameFx = 1), softly cap bright cream facade highlights at ~0.76 so balconies never clip!
    const peak = max(col.r, max(col.g, col.b));
    const capped = col.mul(min(float(1.0), float(0.76).div(max(peak, float(0.001)))));
    return mix(col, capped, uGameFx);
  })();

  return mat;
}

/** Nano Banana 3 stitched woven canvas awning material in pure TSL — tints neutral stripes while preserving weave & stitching! */
function createWovenAwningMaterial(
  stripeHex: string,
  textures: StreetTextures
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    bumpMap: textures.awningBump,
    bumpScale: 0.032,
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide
  });

  const stripeCol = new THREE.Color(stripeHex);
  mat.colorNode = Fn(() => {
    const texRgb = texture(textures.awningFabric, uv()).rgb.toVar();
    const awLuma = dot(texRgb, vec3(0.299, 0.587, 0.114)).toVar();
    const isCream = smoothstep(float(0.32), float(0.52), awLuma);
    const weaveDetail = clamp(awLuma.div(0.20), float(0.36), float(1.32));
    const tintedStripe = vec3(stripeCol.r, stripeCol.g, stripeCol.b).mul(weaveDetail);
    const creamStripe = texRgb.mul(vec3(1.03, 1.00, 0.94));
    return mix(tintedStripe, creamStripe, isCream);
  })();

  return mat;
}

/** Nano Banana 3 alpha-tested wind-swaying ivy & bougainvillea garland material in pure TSL (auto-shared by shadows & GTAO!) */
function createVineGarlandMaterial(
  textures: StreetTextures,
  uTime: TimeUniform,
  uRimTint: Vec3Uniform,
  uRimStrength: TimeUniform,
  uSunDir: Vec3Uniform
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    map: textures.hangingVines,
    alphaTest: 0.40,
    transparent: false,
    side: THREE.DoubleSide,
    roughness: 0.68,
    metalness: 0.0
  });

  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const vwp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz;
    const hw = clamp(float(1.0).sub(uv().y), float(0.0), float(1.0)).toVar();
    const hangWeight = hw.mul(hw).toVar();
    const vPhase = vwp.x.mul(0.65).add(vwp.z.mul(0.52)).add(vwp.y.mul(0.85)).toVar();
    const vSway = sin(uTime.mul(1.95).add(vPhase))
      .mul(0.055)
      .add(sin(uTime.mul(3.85).add(vPhase.mul(1.65))).mul(0.018))
      .mul(float(0.12).add(hangWeight.mul(0.88)))
      .toVar();
    const vBob = cos(uTime.mul(2.35).add(vPhase.mul(1.15))).mul(0.018).mul(hangWeight);
    return vec3(p.x.add(vSway.mul(0.65)), p.y.add(vBob), p.z.add(vSway));
  })();

  mat.normalNode = Fn(() => {
    const vineUpV = normalize(cameraViewMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    return normalize(mix(normalViewGeometry, vineUpV, float(0.25)));
  })();

  mat.emissiveNode = Fn(() => {
    const texRgb = texture(textures.hangingVines, uv()).rgb;
    const vineToCam = normalize(cameraPosition.sub(positionWorld));
    const vineBackLit = pow(max(dot(vineToCam, uSunDir.negate()), float(0.0)), float(2.4));
    const vineSkyLift = smoothstep(float(2.5), float(6.5), positionWorld.y);
    return texRgb
      .mul(uRimTint.mul(vec3(1.16, 1.1707, 1.0769)))
      .mul(float(0.045).add(vineBackLit.mul(0.26)))
      .mul(float(0.55).add(vineSkyLift.mul(0.45)))
      .mul(uRimStrength);
  })();

  return mat;
}

/** Illustrated Nano Banana 3 shop display window with clearcoat glass reflections & cozy interior glow */
function createShopWindowMaterial(windowTex: THREE.Texture): THREE.MeshPhysicalNodeMaterial {
  return new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    map: windowTex,
    emissive: new THREE.Color('#FFE0AC'),
    emissiveMap: windowTex,
    emissiveIntensity: 0.32,
    roughness: 0.12,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    ior: 1.56
  });
}

/** Nano Banana 3 alpha-tested wind-swaying sunlit European tree foliage material in pure TSL (auto-shared by shadows & GTAO!) */
function createTreeFoliageMaterial(
  textures: StreetTextures,
  uTime: TimeUniform,
  uRimTint: Vec3Uniform,
  uRimStrength: TimeUniform,
  uSunDir: Vec3Uniform
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    alphaTest: 0.42,
    transparent: false,
    side: THREE.DoubleSide,
    roughness: 0.68,
    metalness: 0.0
  });

  mat.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz;
    const crownWeight = smoothstep(float(2.4), float(5.2), wp.y).toVar();
    const phase = wp.x.mul(0.72).add(wp.z.mul(0.48)).add(wp.y.mul(1.15)).toVar();
    const amp = float(0.35).add(crownWeight.mul(0.65)).toVar();
    const sway = sin(uTime.mul(2.10).add(phase))
      .mul(0.058)
      .add(sin(uTime.mul(4.15).add(phase.mul(1.85))).mul(0.022))
      .mul(amp)
      .toVar();
    const lift = cos(uTime.mul(2.55).add(phase.mul(1.28))).mul(0.024).mul(amp);
    return vec3(p.x.add(sway), p.y.add(lift), p.z.add(sway.mul(0.62)));
  })();

  mat.colorNode = Fn(() => {
    const texRgba = texture(textures.treeLeaves, uv());
    const topSun = smoothstep(float(2.9), float(5.4), positionWorld.y);
    const dapple = sin(positionWorld.x.mul(2.3).add(positionWorld.z.mul(1.9))).mul(0.5).add(0.5);
    const shadeTint = vec3(0.76, 0.85, 0.80);
    const sunTint = vec3(1.10, 1.07, 0.89);
    const tint = mix(shadeTint, sunTint, clamp(topSun.mul(0.78).add(dapple.mul(0.22)), float(0.0), float(1.0)));
    return vec4(texRgba.rgb.mul(tint), texRgba.a);
  })();

  mat.opacityNode = texture(textures.treeLeaves, uv()).a;

  mat.normalNode = Fn(() => {
    const upView = normalize(cameraViewMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    return normalize(mix(normalViewGeometry, upView, float(0.28)));
  })();

  mat.emissiveNode = Fn(() => {
    const texRgb = texture(textures.treeLeaves, uv()).rgb;
    const viewToCam = normalize(cameraPosition.sub(positionWorld));
    const backLit = pow(max(dot(viewToCam, uSunDir.negate()), float(0.0)), float(2.6));
    const crownTop = smoothstep(float(3.0), float(5.2), positionWorld.y);
    // At baseline morning rimTint=(1.0, 0.82, 0.52), rimStrength=1.0 this reproduces exact (1.12, 1.02, 0.52)!
    return texRgb
      .mul(uRimTint.mul(vec3(1.12, 1.2439, 1.0)))
      .mul(float(0.045).add(backLit.mul(0.20)))
      .mul(float(0.45).add(crownTop.mul(0.55)))
      .mul(uRimStrength);
  })();

  return mat;
}

/** Nano Banana 3 alpha-tested overflowing balcony & bucket flower cluster materials in pure TSL */
function createFlowerClusterMaterials(
  textures: StreetTextures,
  uTime: TimeUniform
): THREE.MeshStandardNodeMaterial[] {
  const tints = ['#FFFFFF', '#FFF1EC', '#FFF9E8'];
  return tints.map((tintHex) => {
    const mat = new THREE.MeshStandardNodeMaterial({
      color: new THREE.Color(tintHex),
      map: textures.flowerCluster,
      alphaTest: 0.38,
      transparent: false,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.0
    });

    mat.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const fwp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz;
      const fPhase = fwp.x.mul(1.1).add(fwp.z.mul(0.9)).add(fwp.y.mul(1.5)).toVar();
      const fSway = sin(uTime.mul(2.4).add(fPhase))
        .mul(0.014)
        .add(sin(uTime.mul(4.5).add(fPhase.mul(1.7))).mul(0.006))
        .toVar();
      return vec3(p.x.add(fSway), p.y, p.z.add(fSway.mul(0.7)));
    })();

    mat.normalNode = Fn(() => {
      const upV = normalize(cameraViewMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz);
      return normalize(mix(normalViewGeometry, upV, float(0.32)));
    })();

    return mat;
  });
}

// Vec3Uniform moved above createCobblestoneMaterial

/** Nano Banana 3 painted morning sky panorama dome in pure TSL (`MeshBasicNodeMaterial`) with dynamic theme tint & twinkling night stars */
function createMorningSkyDome(
  textures: StreetTextures,
  uSkyTint: Vec3Uniform,
  uSkyNight: TimeUniform,
  uHorizonMistTint: Vec3Uniform,
  uRainStrength: TimeUniform,
  uTime: TimeUniform
): THREE.Mesh {
  const geo = new THREE.SphereGeometry(260, 40, 28);
  // Disable mipmaps on sky dome texture so atan() azimuth wrap NEVER triggers coarsest-mip vertical seam!
  textures.morningSky.generateMipmaps = false;
  textures.morningSky.minFilter = THREE.LinearFilter;
  textures.morningSky.magFilter = THREE.LinearFilter;
  textures.morningSky.needsUpdate = true;

  const sunXZLen = Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z) || 1;
  const sunDirXZ = vec2(SUN_DIRECTION.x / sunXZLen, SUN_DIRECTION.z / sunXZLen);

  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false
  });

  mat.colorNode = Fn(() => {
    const d = normalize(positionLocal).toVar();
    const elev = clamp(d.y, float(0.0), float(1.0));
    const fwd = d.x.mul(sunDirXZ.x).add(d.z.mul(sunDirXZ.y));
    const side = d.x.mul(sunDirXZ.y).sub(d.z.mul(sunDirXZ.x));
    const u = atan(side, fwd).div(6.2831853).add(0.5);
    const v = clamp(pow(elev, float(0.66)).mul(1.12), float(0.015), float(0.985));

    const painted = texture(textures.morningSky, vec2(u, v)).rgb;
    const sky = painted.mul(1.26).mul(uSkyTint).toVar();

    // Smooth horizon mist matching active FogExp2 color (exact baseline apricot in morning!)
    const horizonMist = mix(vec3(0.98, 0.80, 0.58), uHorizonMistTint, clamp(uSkyNight.mul(1.35), float(0.0), float(1.0)));
    const mistBlend = mix(horizonMist, uHorizonMistTint, smoothstep(float(0.18), float(0.85), max(abs(uSkyTint.x.sub(1.0)), abs(uSkyTint.z.sub(1.0)))));
    sky.assign(mix(mistBlend, sky, smoothstep(float(-0.04), float(0.11), d.y)));

    // Low morning sun glow halo & solar corona (dims gracefully into softer moon glow at twilight/night!)
    const sunDot = max(dot(d, SUN_DIR_NODE), float(0.0)).toVar();
    const daySunScale = mix(float(1.0), float(0.28), uSkyNight);
    const haloCol = mix(vec3(1.05, 0.72, 0.36), vec3(0.66, 0.78, 1.15), uSkyNight);
    const coronaCol = mix(vec3(1.10, 0.88, 0.58), vec3(0.82, 0.90, 1.25), uSkyNight);
    sky.addAssign(haloCol.mul(uSkyTint).mul(pow(sunDot, float(5.5))).mul(0.52).mul(daySunScale));
    sky.addAssign(coronaCol.mul(pow(sunDot, float(36.0))).mul(0.95).mul(daySunScale));
    sky.addAssign(vec3(2.10, 1.75, 1.25).mul(mix(vec3(1.0), vec3(0.75, 0.85, 1.15), uSkyNight)).mul(smoothstep(float(0.9980), float(0.9995), sunDot)).mul(mix(float(1.0), float(0.55), uSkyNight)));

    // Crisp isotropic round pinprick stars inside twilight & carnival night skies (damped in overcast rain!)
    const starGrid = vec2(u.mul(620.0), elev.mul(110.0));
    const cell = floor(starGrid);
    const localF = fract(starGrid).sub(0.5);
    const h = fract(sin(dot(cell, vec2(127.1, 311.7))).mul(43758.5453));
    const h2 = fract(sin(dot(cell, vec2(269.5, 183.3))).mul(43758.5453));
    const jitter = vec2(h.sub(0.5), h2.sub(0.5)).mul(0.62);
    const starDist = length(localF.sub(jitter));
    const isStar = smoothstep(float(0.955), float(0.992), h);
    const twinkle = float(0.62).add(sin(uTime.mul(float(1.8).add(h2.mul(3.2))).add(h.mul(62.8))).mul(0.38));
    const starDot = smoothstep(float(0.11), float(0.02), starDist).mul(isStar).mul(twinkle);
    const starElevMask = smoothstep(float(0.06), float(0.18), d.y);
    const cloudClear = float(1.0).sub(uRainStrength.mul(0.85));
    const starTint = mix(vec3(0.90, 0.96, 1.24), vec3(1.22, 1.08, 0.84), h2);
    sky.addAssign(starTint.mul(starDot).mul(starElevMask).mul(cloudClear).mul(uSkyNight).mul(1.35));

    return sky;
  })();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -2;
  return mesh;
}

/** Curved distant European hillside village & bell tower horizon backdrops in pure TSL */
function createDistantSkylineGroup(
  textures: StreetTextures,
  uSkylineTint: Vec3Uniform,
  uHorizonMistTint: Vec3Uniform
): THREE.Group {
  const group = new THREE.Group();
  const radius = 95.0;
  const arcAngle = 1.02;
  const height = 54.0;
  const mistCol = new THREE.Color('#F0DEC4');
  const mistVec = vec3(mistCol.r, mistCol.g, mistCol.b);

  const makeMat = (mistAmount: number) => {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      alphaTest: 0.015,
      side: THREE.DoubleSide,
      fog: false
    });

    mat.colorNode = Fn(() => {
      const vUv = uv();
      const sampleUv = vec2(float(1.0).sub(vUv.x), vUv.y);
      const tex = texture(textures.distantSkyline, sampleUv);
      const elevMist = mix(float(mistAmount + 0.12), float(mistAmount - 0.06), smoothstep(float(0.04), float(0.40), vUv.y));
      // When uSkylineTint == (1,1,1) keep exact approved morning mist; otherwise harmonize with theme fog & sky!
      const themeDelta = clamp(max(abs(uSkylineTint.x.sub(1.0)), abs(uSkylineTint.z.sub(1.0))).mul(2.0), float(0.0), float(1.0));
      const dynamicMist = mix(mistVec.mul(1.14), uHorizonMistTint.mul(1.08), themeDelta);
      return mix(tex.rgb.mul(1.12).mul(uSkylineTint), dynamicMist, clamp(elevMist, float(0.18), float(0.65)));
    })();

    mat.opacityNode = Fn(() => {
      const vUv = uv();
      const sampleUv = vec2(float(1.0).sub(vUv.x), vUv.y);
      const texA = texture(textures.distantSkyline, sampleUv).a;
      const edgeFade = smoothstep(float(0.0), float(0.08), vUv.x).mul(smoothstep(float(1.0), float(0.92), vUv.x));
      return texA.mul(edgeFade);
    })();

    return mat;
  };

  // 1. Ahead (+Z) distant horizon vista (seen in 30s rear chase shot looking into the golden sun!)
  // Bell tower sits at u = 0.385 (vUv.x = 0.615) -> align right inside/beside the sunlit street corridor!
  const aheadThetaStart = -0.026 - 0.615 * arcAngle;
  const aheadGeo = new THREE.CylinderGeometry(radius, radius, height, 36, 1, true, aheadThetaStart, arcAngle);
  const aheadMesh = new THREE.Mesh(aheadGeo, makeMat(0.42));
  aheadMesh.position.y = height * 0.5 - 2.0;
  aheadMesh.frustumCulled = false;
  aheadMesh.renderOrder = -1;
  group.add(aheadMesh);

  // 2. Behind (-Z) distant horizon vista (seen in opening, close-up, high crane, and hero wave shots!)
  // Place bell tower slightly off-center (x ~ +2.6m) peeking gracefully down the open street corridor!
  const behindThetaStart = Math.PI - 0.028 - 0.615 * arcAngle;
  const behindGeo = new THREE.CylinderGeometry(radius, radius, height, 36, 1, true, behindThetaStart, arcAngle);
  const behindMesh = new THREE.Mesh(behindGeo, makeMat(0.36));
  behindMesh.position.y = height * 0.5 - 2.0;
  behindMesh.frustumCulled = false;
  behindMesh.renderOrder = -1;
  group.add(behindMesh);

  return group;
}

type ShopKind = 'CAFÉ' | 'BAKERY' | 'FLOWERS';

interface FacadeStyleSpec {
  id: 'peach' | 'yellow' | 'blue' | 'mint';
  facadeMat: THREE.Material;
  sideStuccoMat: THREE.Material;
  v1: number;
  v2: number;
  vTop: number;
  /** Horizontal normalized UV centers [0..1] of upper-storey windows */
  bayUs: readonly number[];
  /** Balcony width as fraction of townhouse width */
  balcWFrac: number;
  /** Vertical offset above floorBaseY for stone balcony slab */
  balcOffsetY: number;
  /** Balcony railing height */
  balcRailH: number;
  /** Normalized UV positions [0..1] flanking residential ground-floor arched door for wall lanterns */
  lanternUs: readonly number[];
  /** Normalized UV center of ground-floor residential arched door for potted citrus flanking */
  doorU: number;
}

interface SharedStreetAssets {
  cobbleMat: THREE.MeshStandardNodeMaterial;
  sidewalkMat: THREE.MeshStandardNodeMaterial;
  curbMat: THREE.MeshStandardNodeMaterial;
  roofMat: THREE.MeshStandardNodeMaterial;
  terracottaMat: THREE.MeshStandardMaterial;
  ironMat: THREE.MeshStandardMaterial;
  castIronMat: THREE.MeshStandardMaterial;
  brassMat: THREE.MeshStandardMaterial;
  creamTrimMat: THREE.MeshStandardMaterial;
  stoneTrimMat: THREE.MeshStandardMaterial;
  darkSoilMat: THREE.MeshStandardMaterial;
  citrusOrangeMat: THREE.MeshStandardMaterial;
  citrusLemonMat: THREE.MeshStandardMaterial;
  windowGlassMat: THREE.MeshPhysicalMaterial;
  shopWindowMats: Record<ShopKind, THREE.MeshPhysicalNodeMaterial>;
  signMats: Record<ShopKind, THREE.MeshStandardMaterial>;
  shopTrimMats: Record<ShopKind, THREE.MeshStandardMaterial>;
  woodDoorMat: THREE.MeshStandardMaterial;
  trunkMat: THREE.MeshStandardMaterial;
  foliageMat: THREE.MeshStandardNodeMaterial;
  flowerClusterMats: THREE.MeshStandardNodeMaterial[];
  vineGarlandMat: THREE.MeshStandardNodeMaterial;
  leafCardGeo: THREE.BufferGeometry;
  terracottaPotGeo: THREE.BufferGeometry;
  facadeStyles: FacadeStyleSpec[];
  shutterMats: THREE.MeshStandardMaterial[];
  awningMats: THREE.MeshStandardNodeMaterial[];
  tableClothMat: THREE.MeshStandardMaterial;
  cupMat: THREE.MeshStandardMaterial;
  lampGlowMat: THREE.MeshStandardMaterial;
  wallLanternGlowMat: THREE.MeshStandardMaterial;
}

function buildStreetLamp(assets: SharedStreetAssets): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.125, 0.55, 10), assets.ironMat);
  base.position.y = 0.275;
  base.castShadow = true;
  g.add(base);

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.068, 3.35, 10), assets.ironMat);
  post.position.y = 2.15;
  post.castShadow = true;
  g.add(post);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.02, 8, 12), assets.ironMat);
  collar.rotation.x = Math.PI * 0.5;
  collar.position.y = 3.75;
  g.add(collar);

  // Hexagonal European lantern head
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.11, 0.36, 6), assets.lampGlowMat);
  glass.position.y = 4.02;
  g.add(glass);

  const roof = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.20, 6), assets.ironMat);
  roof.position.y = 4.30;
  roof.castShadow = true;
  g.add(roof);

  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), assets.ironMat);
  finial.position.y = 4.42;
  g.add(finial);

  return g;
}

function buildStreetTree(assets: SharedStreetAssets, rng: SeededRNG): THREE.Group {
  const g = new THREE.Group();

  // Matte dark cast-iron tree grate flush with sidewalk (zero grazing low-sun specular ring glare!)
  const grate = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.02, 16), assets.castIronMat);
  grate.position.y = 0.01;
  grate.receiveShadow = true;
  g.add(grate);

  // Gently sculpted European linden/olive trunk + 4 forked primary limbs + secondary twigs
  const trunkH = rng.range(2.85, 3.25);
  const trunkLeanZ = rng.range(-0.04, 0.04);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.165, trunkH, 10), assets.trunkMat);
  trunk.position.y = trunkH * 0.5;
  trunk.rotation.z = trunkLeanZ;
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  g.add(trunk);

  // Root flare collar at sidewalk grate
  const flare = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.22, 0.34, 10), assets.trunkMat);
  flare.position.y = 0.17;
  flare.castShadow = true;
  g.add(flare);

  const limbCount = 4;
  for (let b = 0; b < limbCount; b++) {
    const ba = (b / limbCount) * Math.PI * 2 + rng.range(-0.28, 0.28);
    const limbLen = rng.range(1.15, 1.42);
    const tilt = rng.range(0.46, 0.62);
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.082, limbLen, 7), assets.trunkMat);
    branch.position.set(
      Math.cos(ba) * limbLen * 0.28,
      trunkH - 0.12 + Math.cos(tilt) * limbLen * 0.45,
      Math.sin(ba) * limbLen * 0.28
    );
    branch.rotation.set(Math.sin(ba) * tilt, 0, -Math.cos(ba) * tilt);
    branch.castShadow = true;
    branch.receiveShadow = true;
    g.add(branch);

    // Secondary forked bough reaching outward into the sunlit leaf crown
    const subA = ba + rng.range(-0.65, 0.65);
    const twig = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.044, 0.85, 6), assets.trunkMat);
    twig.position.set(
      Math.cos(ba) * 0.56 + Math.cos(subA) * 0.24,
      trunkH + 0.72 + rng.range(-0.08, 0.16),
      Math.sin(ba) * 0.56 + Math.sin(subA) * 0.24
    );
    twig.rotation.set(Math.sin(subA) * 0.68, 0, -Math.cos(subA) * 0.68);
    twig.castShadow = true;
    g.add(twig);
  }

  // Multi-layered Nano Banana 3 alpha-tested leaf-cluster canopy with baked spherical Pixar normals!
  const canopyCenter = new THREE.Vector3(0, trunkH + 1.22, 0);
  const cardGeos: THREE.BufferGeometry[] = [];
  const tmpMat = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const vPos = new THREE.Vector3();
  const vNorm = new THREE.Vector3();
  const sNorm = new THREE.Vector3();

  const addFoliageCard = (
    px: number,
    py: number,
    pz: number,
    radiusScale: number,
    outDir: THREE.Vector3,
    extraTiltX: number,
    extraTiltY: number,
    spin: number
  ) => {
    const cg = assets.leafCardGeo.index ? assets.leafCardGeo.toNonIndexed() : assets.leafCardGeo.clone();
    if (rng.chance(0.5)) {
      const uv = cg.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1.0 - uv.getX(i));
    }

    tmpDir.copy(outDir).normalize();
    tmpQuat.setFromUnitVectors(zAxis, tmpDir);
    tmpEuler.set(extraTiltX, extraTiltY, spin);
    tmpQuat.multiply(new THREE.Quaternion().setFromEuler(tmpEuler));
    tmpPos.set(px, py, pz);
    tmpScale.set(radiusScale, radiusScale * rng.range(0.92, 1.08), radiusScale);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    cg.applyMatrix4(tmpMat);

    // Blend card vertex normals strongly toward smooth outward canopy sphere for plush 3D Pixar lighting!
    const posAttr = cg.attributes.position as THREE.BufferAttribute;
    const normAttr = cg.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      vPos.fromBufferAttribute(posAttr, i);
      vNorm.fromBufferAttribute(normAttr, i);
      sNorm.subVectors(vPos, canopyCenter);
      if (sNorm.lengthSq() > 1e-5) sNorm.normalize();
      else sNorm.set(0, 1, 0);
      vNorm.lerp(sNorm, 0.78).normalize();
      normAttr.setXYZ(i, vNorm.x, vNorm.y, vNorm.z);
    }
    cardGeos.push(cg);
  };

  // Layer 1: Inner shaded core (8 crossed/angled clusters so canopy never looks hollow from below!)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const r = rng.range(0.24, 0.48);
    const cy = canopyCenter.y + rng.range(-0.42, 0.36);
    const dx = Math.cos(a) * r;
    const dz = Math.sin(a) * r;
    addFoliageCard(
      dx,
      cy,
      dz,
      rng.range(0.66, 0.84),
      new THREE.Vector3(Math.cos(a + 0.4), rng.range(-0.35, 0.45), Math.sin(a + 0.4)),
      rng.range(-0.45, 0.45),
      rng.range(-0.45, 0.45),
      rng.range(0, Math.PI * 2)
    );
  }

  // Layer 2: Main volumetric Fibonacci-sphere crown (16 lush overlapping clusters!)
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < 16; i++) {
    const fy = 1 - ((i + 0.5) / 16) * 1.72; // covers top down to lower skirt (~-0.72)
    const ringR = Math.sqrt(Math.max(0.02, 1 - fy * fy));
    const theta = goldenAngle * i + rng.range(-0.18, 0.18);
    const rx = Math.cos(theta) * ringR;
    const rz = Math.sin(theta) * ringR;
    const radXZ = rng.range(0.84, 1.06);
    const radY = rng.range(0.72, 0.92);
    addFoliageCard(
      rx * radXZ + rng.range(-0.08, 0.08),
      canopyCenter.y + fy * radY + rng.range(-0.06, 0.06),
      rz * radXZ + rng.range(-0.08, 0.08),
      rng.range(0.76, 0.96),
      new THREE.Vector3(rx, fy * 0.85 + 0.15, rz),
      rng.range(-0.32, 0.32),
      rng.range(-0.32, 0.32),
      rng.range(0, Math.PI * 2)
    );
  }

  // Layer 3: Outer feathery sunlit crown plumes (8 delicate outer clusters for organic leafy silhouette!)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + rng.range(0.15, 0.55);
    const elev = rng.range(-0.15, 0.82);
    const hR = Math.sqrt(Math.max(0.12, 1 - elev * elev)) * rng.range(0.95, 1.15);
    const px = Math.cos(a) * hR;
    const py = canopyCenter.y + elev * rng.range(0.88, 1.12);
    const pz = Math.sin(a) * hR;
    addFoliageCard(
      px,
      py,
      pz,
      rng.range(0.58, 0.76),
      new THREE.Vector3(px, py - canopyCenter.y + 0.25, pz),
      rng.range(-0.42, 0.42),
      rng.range(-0.42, 0.42),
      rng.range(0, Math.PI * 2)
    );
  }

  const mergedCanopy = mergeGeometries(cardGeos, false);
  for (const cg of cardGeos) cg.dispose();
  if (mergedCanopy) {
    const canopyMesh = new THREE.Mesh(mergedCanopy, assets.foliageMat);
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = true;
    g.add(canopyMesh);
  }

  return g;
}

function buildCafeTableSet(assets: SharedStreetAssets, rng: SeededRNG): THREE.Group {
  const g = new THREE.Group();

  // Bistro pedestal & round tabletop with draped cream tablecloth
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.04, 12), assets.ironMat);
  base.position.y = 0.02;
  g.add(base);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.032, 0.72, 8), assets.ironMat);
  stem.position.y = 0.37;
  g.add(stem);
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.40, 0.12, 16), assets.tableClothMat);
  top.position.y = 0.71;
  top.castShadow = true;
  top.receiveShadow = true;
  g.add(top);

  // Two tiny porcelain espresso cups & saucers on table!
  for (const [cx, cz] of [[-0.12, 0.09], [0.14, -0.07]]) {
    const saucer = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.042, 0.012, 10), assets.cupMat);
    saucer.position.set(cx, 0.776, cz);
    g.add(saucer);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.026, 0.045, 10), assets.cupMat);
    cup.position.set(cx, 0.80, cz);
    g.add(cup);
  }

  // Tiny flower vase in middle of bistro table with crossed Nano Banana 3 blossoms
  const vase = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.034, 0.09, 8), assets.shutterMats[1]);
  vase.position.set(0, 0.815, 0);
  g.add(vase);
  const vaseFlowerMat = rng.pick(assets.flowerClusterMats);
  for (let k = 0; k < 2; k++) {
    const card = new THREE.Mesh(createFlowerCardGeometry(0.18, 0.11, 0.015, k === 1), vaseFlowerMat);
    card.position.set(0, 0.885, 0);
    card.rotation.y = k * (Math.PI * 0.5) + rng.range(-0.2, 0.2);
    g.add(card);
  }

  // Two cute wrought-iron bistro chairs facing the table
  for (const side of [-1, 1]) {
    const chair = new THREE.Group();
    chair.position.set(0, 0, side * 0.56);
    chair.rotation.y = side > 0 ? Math.PI + rng.range(-0.22, 0.22) : rng.range(-0.22, 0.22);

    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.025, 12), assets.ironMat);
    seat.position.y = 0.45;
    seat.castShadow = true;
    chair.add(seat);

    for (const [lx, lz] of [[-0.13, -0.13], [0.13, -0.13], [-0.13, 0.13], [0.13, 0.13]]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.45, 6), assets.ironMat);
      leg.position.set(lx, 0.225, lz);
      chair.add(leg);
    }
    const backLoop = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.014, 6, 14, Math.PI), assets.ironMat);
    backLoop.position.set(0, 0.68, -0.17);
    chair.add(backLoop);
    for (const bx of [-0.17, 0.17]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.24, 6), assets.ironMat);
      post.position.set(bx, 0.56, -0.17);
      chair.add(post);
    }
    g.add(chair);
  }

  return g;
}

function buildFlowerBucket(assets: SharedStreetAssets, rng: SeededRNG): THREE.Group {
  const g = new THREE.Group();
  const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.13, 0.34, 12), assets.ironMat);
  bucket.position.y = 0.17;
  bucket.castShadow = true;
  bucket.receiveShadow = true;
  g.add(bucket);

  // Lush crossed & cupped alpha-tested Nano Banana 3 floral bouquet bursting from the flower bucket!
  const fMat = rng.pick(assets.flowerClusterMats);
  const baseYaw = rng.range(0, Math.PI);
  for (let i = 0; i < 3; i++) {
    const card = new THREE.Mesh(createFlowerCardGeometry(0.54, 0.34, 0.045, i % 2 === 1), fMat);
    card.position.set(0, 0.41 + rng.range(-0.02, 0.03), 0);
    card.rotation.order = 'YXZ';
    card.rotation.y = baseYaw + (i / 3) * Math.PI + rng.range(-0.12, 0.12);
    card.rotation.x = rng.range(-0.14, 0.14);
    card.castShadow = false;
    card.receiveShadow = true;
    g.add(card);
  }
  return g;
}

/** Sculpted Mediterranean terracotta planter pot geometry (rolled rim + tapered belly). */
function createTerracottaPotGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.135, 0.0),
    new THREE.Vector2(0.145, 0.04),
    new THREE.Vector2(0.185, 0.24),
    new THREE.Vector2(0.205, 0.34),
    new THREE.Vector2(0.228, 0.365),
    new THREE.Vector2(0.228, 0.415),
    new THREE.Vector2(0.202, 0.42),
    new THREE.Vector2(0.186, 0.365)
  ];
  const geo = new THREE.LatheGeometry(pts, 14);
  geo.computeVertexNormals();
  return geo;
}

/** Warm glowing wrought-iron wall lantern mounted beside European doorways & shopfronts (faces +X). */
function buildWallLantern(assets: SharedStreetAssets): THREE.Group {
  const g = new THREE.Group();

  // Wall mounting rosette plate
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.24, 0.11), assets.ironMat);
  plate.position.set(0.016, 0, 0);
  g.add(plate);

  // Horizontal forged iron bracket arm + curved decorative C-scroll underneath
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.024, 0.024), assets.ironMat);
  arm.position.set(0.13, 0.075, 0);
  g.add(arm);

  const scroll = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.011, 6, 12, Math.PI * 1.15), assets.ironMat);
  scroll.position.set(0.10, -0.012, 0);
  scroll.rotation.z = Math.PI * 0.28;
  g.add(scroll);

  // Tapered hexagonal glowing warm-amber lantern glass + wrought-iron cap & bottom spire
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.058, 0.21, 6), assets.wallLanternGlowMat);
  glass.position.set(0.24, -0.04, 0);
  g.add(glass);

  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.125, 0.11, 6), assets.ironMat);
  cap.position.set(0.24, 0.115, 0);
  cap.castShadow = false;
  g.add(cap);

  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.022, 7, 6), assets.ironMat);
  finial.position.set(0.24, 0.18, 0);
  g.add(finial);

  const baseCup = new THREE.Mesh(new THREE.ConeGeometry(0.062, 0.075, 6), assets.ironMat);
  baseCup.rotation.x = Math.PI;
  baseCup.position.set(0.24, -0.18, 0);
  g.add(baseCup);

  return g;
}

/** Charming terracotta potted Mediterranean olive/citrus tree with glossy golden fruits flanking doorways! */
function buildPottedCitrusTree(assets: SharedStreetAssets, rng: SeededRNG): THREE.Group {
  const g = new THREE.Group();

  // Sculpted terracotta pot + dark garden soil top
  const pot = new THREE.Mesh(assets.terracottaPotGeo, assets.terracottaMat);
  pot.castShadow = true;
  pot.receiveShadow = true;
  g.add(pot);

  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.184, 0.175, 0.03, 12), assets.darkSoilMat);
  soil.position.y = 0.365;
  g.add(soil);

  // Slender sculpted olive/citrus trunk + 3 miniature forked branches
  const trunkH = rng.range(0.62, 0.74);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.040, trunkH, 8), assets.trunkMat);
  trunk.position.y = 0.36 + trunkH * 0.5;
  trunk.rotation.z = rng.range(-0.04, 0.04);
  trunk.castShadow = true;
  g.add(trunk);

  const crownY = 0.36 + trunkH + 0.24;
  for (let b = 0; b < 3; b++) {
    const a = (b / 3) * Math.PI * 2 + rng.range(-0.3, 0.3);
    const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.022, 0.26, 6), assets.trunkMat);
    branch.position.set(Math.cos(a) * 0.07, 0.36 + trunkH + 0.06, Math.sin(a) * 0.07);
    branch.rotation.set(Math.sin(a) * 0.55, 0, -Math.cos(a) * 0.55);
    g.add(branch);
  }

  // Lush compact alpha-tested leaf crown with baked spherical normals (uses shared foliageMat + customDepthMat!)
  const crownCenter = new THREE.Vector3(0, crownY, 0);
  const cardGeos: THREE.BufferGeometry[] = [];
  const tmpMat = new THREE.Matrix4();
  const tmpQuat = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const vPos = new THREE.Vector3();
  const vNorm = new THREE.Vector3();
  const sNorm = new THREE.Vector3();

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const cardCount = 10;
  for (let i = 0; i < cardCount; i++) {
    const fy = 1 - ((i + 0.5) / cardCount) * 1.72;
    const ringR = Math.sqrt(Math.max(0.04, 1 - fy * fy));
    const theta = goldenAngle * i + rng.range(-0.22, 0.22);
    const rx = Math.cos(theta) * ringR;
    const rz = Math.sin(theta) * ringR;
    const radXZ = rng.range(0.24, 0.33);
    const radY = rng.range(0.25, 0.34);

    const cg = assets.leafCardGeo.index ? assets.leafCardGeo.toNonIndexed() : assets.leafCardGeo.clone();
    if (rng.chance(0.5)) {
      const uv = cg.attributes.uv as THREE.BufferAttribute;
      for (let k = 0; k < uv.count; k++) uv.setX(k, 1.0 - uv.getX(k));
    }

    tmpDir.set(rx, fy * 0.85 + 0.15, rz).normalize();
    tmpQuat.setFromUnitVectors(zAxis, tmpDir);
    tmpEuler.set(rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), rng.range(0, Math.PI * 2));
    tmpQuat.multiply(new THREE.Quaternion().setFromEuler(tmpEuler));
    tmpPos.set(rx * radXZ, crownY + fy * radY, rz * radXZ);
    const sc = rng.range(0.25, 0.33);
    tmpScale.set(sc, sc * rng.range(0.92, 1.08), sc);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    cg.applyMatrix4(tmpMat);

    const posAttr = cg.attributes.position as THREE.BufferAttribute;
    const normAttr = cg.attributes.normal as THREE.BufferAttribute;
    for (let k = 0; k < posAttr.count; k++) {
      vPos.fromBufferAttribute(posAttr, k);
      vNorm.fromBufferAttribute(normAttr, k);
      sNorm.subVectors(vPos, crownCenter);
      if (sNorm.lengthSq() > 1e-5) sNorm.normalize();
      else sNorm.set(0, 1, 0);
      vNorm.lerp(sNorm, 0.78).normalize();
      normAttr.setXYZ(k, vNorm.x, vNorm.y, vNorm.z);
    }
    cardGeos.push(cg);
  }

  const mergedCrown = mergeGeometries(cardGeos, false);
  for (const cg of cardGeos) cg.dispose();
  if (mergedCrown) {
    const crownMesh = new THREE.Mesh(mergedCrown, assets.foliageMat);
    crownMesh.castShadow = false;
    crownMesh.receiveShadow = true;
    g.add(crownMesh);
  }

  // Glossy Mediterranean oranges or lemons peeking out of the citrus crown!
  const fruitMat = rng.chance(0.55) ? assets.citrusOrangeMat : assets.citrusLemonMat;
  const fruitCount = 7;
  for (let f = 0; f < fruitCount; f++) {
    const fa = (f / fruitCount) * Math.PI * 2 + rng.range(-0.35, 0.35);
    const fy = rng.range(-0.18, 0.24);
    const fr = rng.range(0.28, 0.36) * Math.sqrt(Math.max(0.25, 1.0 - fy * fy * 3.0));
    const fruit = new THREE.Mesh(new THREE.SphereGeometry(0.036, 7, 6), fruitMat);
    fruit.scale.set(1.0, fruitMat === assets.citrusLemonMat ? 1.25 : 0.96, 1.0);
    fruit.position.set(Math.cos(fa) * fr, crownY + fy, Math.sin(fa) * fr);
    fruit.castShadow = false;
    g.add(fruit);
  }

  return g;
}

/**
 * Upgraded 3D European scalloped fabric shop awning using stitched woven canvas (`awningFabric` + `awningBump`),
 * curved canopy profile, semicircular scalloped valance synced to exact stripe periods, fabric side gussets,
 * and curved wrought-iron support scroll brackets! (Mounts at x=0.16, y=2.54 facing +X.)
 */
function buildScallopedAwning(
  shopW: number,
  awningMat: THREE.Material,
  ironMat: THREE.Material
): THREE.Group {
  const g = new THREE.Group();
  const awnW = shopW - 0.10;
  const x0 = 0.16;
  const y0 = 2.54;
  const x1 = 1.20;
  const y1 = 2.02;
  const dx = x1 - x0;
  const dy = y0 - y1;

  // Snap stripe periods cleanly across awnW (awningFabric has 4 exact stripe periods per U = 0..1, seams at +0.0625)
  const numPeriods = Math.max(5, Math.round(awnW / 0.72));
  const uRepeat = numPeriods / 4.0;
  const uSeamOffset = 0.0625;

  // 1. Gently arched woven canvas canopy slope
  {
    const segZ = numPeriods * 4;
    const segS = 5;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let is = 0; is <= segS; is++) {
      const s = is / segS;
      const px = x0 + dx * s;
      const py = y0 - dy * s + 0.032 * Math.sin(s * Math.PI);
      const vv = 1.0 - s * 0.68;
      for (let it = 0; it <= segZ; it++) {
        const t = it / segZ;
        const pz = (0.5 - t) * awnW;
        positions.push(px, py, pz);
        uvs.push(t * uRepeat + uSeamOffset, vv);
      }
    }
    const rowStride = segZ + 1;
    for (let is = 0; is < segS; is++) {
      for (let it = 0; it < segZ; it++) {
        const a = is * rowStride + it;
        const b = (is + 1) * rowStride + it;
        const c = (is + 1) * rowStride + (it + 1);
        const d = is * rowStride + (it + 1);
        indices.push(a, b, c, a, c, d);
      }
    }
    const canopyGeo = new THREE.BufferGeometry();
    canopyGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    canopyGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    canopyGeo.setIndex(indices);
    canopyGeo.computeVertexNormals();
    const canopyMesh = new THREE.Mesh(canopyGeo, awningMat);
    canopyMesh.castShadow = true;
    canopyMesh.receiveShadow = true;
    g.add(canopyMesh);
  }

  // 2. True 3D semicircular scalloped hanging valance aligned seam-for-seam with EVERY colored & cream stripe!
  {
    const segZ = numPeriods * 12;
    const segV = 2;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let iv = 0; iv <= segV; iv++) {
      const sv = iv / segV; // 0 = top bar, 1 = sculpted scalloped hem
      for (let it = 0; it <= segZ; it++) {
        const t = it / segZ;
        const pz = (0.5 - t) * awnW;
        // One rounded semicircular scallop tab per individual stripe, notched cleanly at every stitched seam!
        const scallopWave = Math.pow(Math.abs(Math.sin(t * numPeriods * 2.0 * Math.PI)), 0.58);
        const dropH = 0.13 + 0.12 * scallopWave;
        const py = y1 - sv * dropH;
        const px = x1 + Math.sin(sv * Math.PI * 0.5) * 0.012;
        positions.push(px, py, pz);
        uvs.push(t * uRepeat + uSeamOffset, 0.32 - sv * 0.16);
      }
    }
    const rowStride = segZ + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let it = 0; it < segZ; it++) {
        const a = iv * rowStride + it;
        const b = (iv + 1) * rowStride + it;
        const c = (iv + 1) * rowStride + (it + 1);
        const d = iv * rowStride + (it + 1);
        indices.push(a, b, c, a, c, d);
      }
    }
    const valGeo = new THREE.BufferGeometry();
    valGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    valGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    valGeo.setIndex(indices);
    valGeo.computeVertexNormals();
    const valMesh = new THREE.Mesh(valGeo, awningMat);
    valMesh.castShadow = true;
    valMesh.receiveShadow = true;
    g.add(valMesh);
  }

  // 3. Woven fabric side gusset triangles closing both ends volumetrically!
  for (const side of [-1, 1]) {
    const zSide = side * (awnW * 0.5);
    const gusGeo = new THREE.BufferGeometry();
    const gPos =
      side > 0
        ? [x0, y0, zSide, x0, y1, zSide, x1, y1, zSide]
        : [x0, y0, zSide, x1, y1, zSide, x0, y1, zSide];
    gusGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
    gusGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0.08, 0.85, 0.08, 0.25, 0.42, 0.25], 2));
    gusGeo.computeVertexNormals();
    const gusMesh = new THREE.Mesh(gusGeo, awningMat);
    gusMesh.castShadow = true;
    gusMesh.receiveShadow = true;
    g.add(gusMesh);
  }

  // 4. Forged wrought-iron header roller bar, front tension bar & curved iron scroll support brackets!
  const headerBar = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, awnW + 0.08, 8), ironMat);
  headerBar.rotation.x = Math.PI * 0.5;
  headerBar.position.set(x0, y0, 0);
  g.add(headerBar);

  const frontBar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, awnW + 0.04, 8), ironMat);
  frontBar.rotation.x = Math.PI * 0.5;
  frontBar.position.set(x1 - 0.02, y1 - 0.015, 0);
  g.add(frontBar);

  for (const side of [-1, 1]) {
    const bz = side * (awnW * 0.5 - 0.045);

    // Wall bracket anchor plate
    const wPlate = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.34, 0.065), ironMat);
    wPlate.position.set(x0, y1 - 0.16, bz);
    g.add(wPlate);

    // Horizontal iron side arm
    const sideArm = new THREE.Mesh(new THREE.BoxGeometry(dx - 0.02, 0.024, 0.024), ironMat);
    sideArm.position.set(x0 + dx * 0.5, y1 - 0.015, bz);
    g.add(sideArm);

    // Diagonal brace strut from lower wall plate to mid-front awning bar
    const braceLen = Math.hypot(dx * 0.72, 0.32);
    const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, braceLen, 6), ironMat);
    brace.position.set(x0 + dx * 0.36, y1 - 0.175, bz);
    brace.rotation.z = -Math.atan2(dx * 0.72, 0.32);
    g.add(brace);

    // Curved wrought-iron decorative scroll under bracket!
    const scroll = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.011, 6, 14, Math.PI * 1.2), ironMat);
    scroll.position.set(x0 + 0.16, y1 - 0.15, bz);
    scroll.rotation.z = Math.PI * 0.18;
    g.add(scroll);
  }

  return g;
}

/**
 * High overhead flowering European street garland spanning between opposite 3rd-storey facades
 * (anchored at y = 7.52m on ±5.32m walls, sagging gracefully to y ≈ 6.35m at street center —
 * frames the sunlit sky romantically while staying 100% clear of the frog & crane descents!).
 */
function buildOverheadStreetGarland(assets: SharedStreetAssets, rng: SeededRNG): THREE.Group {
  const g = new THREE.Group();
  const halfSpan = BUILDING_X - 0.08; // 5.32m

  // 1. Slender wrought-iron catenary support wire + wall anchor rosettes
  const wirePts: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) {
    const nx = (i / 16) * 2 - 1; // -1..+1
    const wx = nx * halfSpan;
    const wy = 6.72 + 0.82 * nx * nx;
    wirePts.push(new THREE.Vector3(wx, wy, 0));
  }
  const wireCurve = new THREE.CatmullRomCurve3(wirePts);
  const wireGeo = new THREE.TubeGeometry(wireCurve, 20, 0.015, 6, false);
  const wireMesh = new THREE.Mesh(wireGeo, assets.ironMat);
  g.add(wireMesh);

  for (const side of [-1, 1]) {
    const rosette = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.04, 10), assets.ironMat);
    rosette.rotation.z = Math.PI * 0.5;
    rosette.position.set(side * (halfSpan - 0.01), 7.54, 0);
    g.add(rosette);
  }

  // 2. Left & right wall-cascading bougainvillea tails (native pixel aspect, cascading along building edges!)
  const flipOuter = rng.chance(0.5);
  const leftBanner = new THREE.Mesh(
    createVineBannerGeometry(3.25, 2.75, 0.0, 0.50, 0.24, 0.14, flipOuter),
    assets.vineGarlandMat
  );
  leftBanner.position.set(-3.78, 6.26, 0.02);
  leftBanner.rotation.set(0.08, 0.0, -0.22);
  leftBanner.castShadow = true;
  leftBanner.receiveShadow = true;
  g.add(leftBanner);

  const rightBanner = new THREE.Mesh(
    createVineBannerGeometry(3.25, 2.75, 0.50, 1.0, 0.24, 0.14, flipOuter),
    assets.vineGarlandMat
  );
  rightBanner.position.set(3.78, 6.26, -0.02);
  rightBanner.rotation.set(-0.08, 0.0, 0.22);
  rightBanner.castShadow = true;
  rightBanner.receiveShadow = true;
  g.add(rightBanner);

  // 3. Central high flowering arch (dual gently crossed ribbons for lush 3D fullness from front, rear & below!)
  for (let k = 0; k < 2; k++) {
    const sign = k === 0 ? 1 : -1;
    const archBanner = new THREE.Mesh(
      createVineBannerGeometry(5.15, 2.15, 0.20, 0.80, 0.34, 0.12 * sign, k === 1),
      assets.vineGarlandMat
    );
    archBanner.position.set(0, 6.62, sign * 0.07);
    archBanner.rotation.x = sign * 0.28;
    archBanner.castShadow = true;
    archBanner.receiveShadow = true;
    g.add(archBanner);
  }

  return g;
}

/** Build one ornate 3- or 4-storey illustrated European townhouse facing +X (local front at x = 0, extends into -X) */
function buildTownhouse(
  width: number,
  storeys: 3 | 4,
  style: FacadeStyleSpec,
  assets: SharedStreetAssets,
  rng: SeededRNG,
  shopKind: 'CAFÉ' | 'BAKERY' | 'FLOWERS' | 'NONE'
): THREE.Group {
  const g = new THREE.Group();
  const depth = 6.2;
  const groundH = 3.35;
  const floorH = 2.85;
  const corniceH = 0.62;
  const wallH = groundH + (storeys - 1) * floorH + corniceH;
  const uToZ = (u: number) => (0.5 - u) * width;

  // 1. Weathered stucco return box (recessed 15mm behind x = 0 for ZERO z-fighting with illustrated front facade!)
  const bodyGeo = applyBoxPlanarUVs(new THREE.BoxGeometry(depth - 0.015, wallH, width), 3.2);
  const body = new THREE.Mesh(bodyGeo, style.sideStuccoMat);
  body.position.set(-0.015 - (depth - 0.015) * 0.5, wallH * 0.5, 0);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // 2. Full ornate illustrated European townhouse facade + OpenGL tangent-space normal relief cleanly at x = 0!
  const facadeGeo = createFacadeFrontGeometry(
    width,
    storeys,
    groundH,
    floorH,
    corniceH,
    style.v1,
    style.v2,
    style.vTop
  );
  const facadeMesh = new THREE.Mesh(facadeGeo, style.facadeMat);
  facadeMesh.castShadow = true;
  facadeMesh.receiveShadow = true;
  g.add(facadeMesh);

  // 3. Sleek sidewalk-flush stone threshold strip (preserves the illustrated stone plinth & potted doorsteps!)
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, width + 0.02), assets.stoneTrimMat);
  plinth.position.set(0.035, 0.055, 0);
  plinth.receiveShadow = true;
  g.add(plinth);

  // 4. Sculpted 3D horizontal limestone stringcourse ledges aligned EXACTLY with each facade's floor bands!
  for (let fl = 1; fl < storeys; fl++) {
    const y = groundH + (fl - 1) * floorH;
    const ledge = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.11, width + 0.06), assets.stoneTrimMat);
    ledge.position.set(0.065, y, 0);
    ledge.castShadow = true;
    ledge.receiveShadow = true;
    g.add(ledge);
  }

  // Stepped 3D top roof eaves & moulded cornice overhang catching dramatic golden-hour rim light!
  const friezeBase = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, width + 0.08), assets.stoneTrimMat);
  friezeBase.position.set(0.09, wallH - 0.16, 0);
  friezeBase.castShadow = true;
  friezeBase.receiveShadow = true;
  g.add(friezeBase);

  const topCornice = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, width + 0.14), assets.creamTrimMat);
  topCornice.position.set(0.18, wallH + 0.02, 0);
  topCornice.castShadow = true;
  topCornice.receiveShadow = true;
  g.add(topCornice);

  // 5. Pitched 3D terracotta barrel-tile European roof + ridge cap + twin-flue chimney + dormer window
  const roofH = rng.range(2.25, 2.85);
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-depth - 0.15, 0);
  roofShape.lineTo(0.32, 0);
  roofShape.lineTo(-depth * 0.45, roofH);
  roofShape.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(roofShape, { depth: width + 0.08, bevelEnabled: false });
  roofGeo.translate(0, 0, -(width + 0.08) * 0.5);
  applyRoofUVs(roofGeo, depth, 2.2);
  const roofMesh = new THREE.Mesh(roofGeo, assets.roofMat);
  roofMesh.position.y = wallH + 0.08;
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  g.add(roofMesh);

  // Rounded terracotta ridge cap along roof peak
  const ridgeCap = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, width + 0.12, 8), assets.terracottaMat);
  ridgeCap.rotation.x = Math.PI * 0.5;
  ridgeCap.position.set(-depth * 0.45, wallH + 0.08 + roofH, 0);
  g.add(ridgeCap);

  // Terracotta chimney stack + twin cylindrical Mediterranean chimney flue pots
  const chimZ = rng.range(-width * 0.28, width * 0.28);
  const chim = new THREE.Mesh(new THREE.BoxGeometry(0.64, 1.38, 0.72), assets.stoneTrimMat);
  chim.position.set(-1.7, wallH + roofH * 0.68, chimZ);
  chim.castShadow = true;
  g.add(chim);
  const chimCap = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.12, 0.84), assets.terracottaMat);
  chimCap.position.set(chim.position.x, chim.position.y + 0.72, chimZ);
  g.add(chimCap);
  for (const potDz of [-0.18, 0.18]) {
    const flue = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.10, 0.34, 8), assets.terracottaMat);
    flue.position.set(chim.position.x, chim.position.y + 0.94, chimZ + potDz);
    flue.castShadow = true;
    g.add(flue);
  }

  // Dormer window peeking from front roof slope
  const dormer = new THREE.Group();
  dormer.position.set(-0.55, wallH + 0.96, rng.range(-0.65, 0.65));
  const dBox = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.15, 1.06), assets.creamTrimMat);
  dormer.add(dBox);
  const dGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.68, 0.76), assets.windowGlassMat);
  dGlass.rotation.y = Math.PI * 0.5;
  dGlass.position.set(0.57, 0.02, 0);
  dormer.add(dGlass);
  const dMullionV = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.76, 0.038), assets.creamTrimMat);
  dMullionV.position.set(0.58, 0.02, 0);
  dormer.add(dMullionV);
  const dMullionH = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.038, 0.68), assets.creamTrimMat);
  dMullionH.position.set(0.58, 0.06, 0);
  dormer.add(dMullionH);
  const dRoofGeo = new THREE.ConeGeometry(0.86, 0.60, 4);
  const dRoofUv = dRoofGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < dRoofUv.count; i++) {
    dRoofUv.setXY(i, dRoofUv.getX(i) * 1.8, dRoofUv.getY(i) * 0.75);
  }
  const dRoof = new THREE.Mesh(dRoofGeo, assets.roofMat);
  dRoof.rotation.y = Math.PI * 0.25;
  dRoof.position.y = 0.83;
  dormer.add(dRoof);
  g.add(dormer);

  // 6. REAL 3D PROTRUDING STONE BALCONIES + WROUGHT-IRON RAILINGS + OVERFLOWING FLOWER BOXES!
  // Aligned cleanly to each facade archetype's exact painted window columns (`style.bayUs`)!
  for (let fl = 1; fl < storeys; fl++) {
    const floorBaseY = groundH + (fl - 1) * floorH;
    const hasBalcony = fl === 1 || (fl === 2 && rng.chance(0.65)) || (fl === 3 && rng.chance(0.45));
    if (!hasBalcony) continue;

    const balcW = Math.min(width * style.balcWFrac, 1.85);
    const railH = style.balcRailH;
    const slabY = floorBaseY + style.balcOffsetY;

    for (let bIdx = 0; bIdx < style.bayUs.length; bIdx++) {
      const bz = uToZ(style.bayUs[bIdx]);
      const balc = new THREE.Group();
      balc.position.set(0, slabY, bz);

      // Protruding carved limestone balcony slab + twin sculpted stone corbel brackets underneath!
      const slab = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.09, balcW + 0.10), assets.stoneTrimMat);
      slab.position.set(0.265, 0.045, 0);
      slab.castShadow = true;
      slab.receiveShadow = true;
      balc.add(slab);

      for (const side of [-1, 1]) {
        const corbel = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.16, 0.12), assets.stoneTrimMat);
        corbel.position.set(0.19, -0.07, side * (balcW * 0.36));
        corbel.castShadow = false;
        balc.add(corbel);
      }

      // Wrought-iron top & bottom rails, vertical balusters & decorative center scrollwork ring!
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.036, balcW), assets.ironMat);
      railTop.position.set(0.47, railH, 0);
      balc.add(railTop);
      const railBot = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.032, balcW), assets.ironMat);
      railBot.position.set(0.47, 0.12, 0);
      balc.add(railBot);

      const barHalf = Math.max(3, Math.round(balcW * 2.5));
      for (let b = -barHalf; b <= barHalf; b++) {
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, railH - 0.10, 5), assets.ironMat);
        bar.position.set(0.47, 0.10 + (railH - 0.10) * 0.5, (b / barHalf) * (balcW * 0.47));
        balc.add(bar);
      }

      // Subtle decorative forged-iron medallion circle in middle of railing
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.010, 5, 12), assets.ironMat);
      ring.rotation.y = Math.PI * 0.5;
      ring.position.set(0.475, 0.12 + (railH - 0.12) * 0.52, 0);
      balc.add(ring);

      for (const side of [-1, 1]) {
        const sRailTop = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.032, 0.032), assets.ironMat);
        sRailTop.position.set(0.24, railH, side * balcW * 0.5);
        balc.add(sRailTop);
        const sRailBot = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.026, 0.026), assets.ironMat);
        sRailBot.position.set(0.24, 0.12, side * balcW * 0.5);
        balc.add(sRailBot);
      }

      // Terracotta flower box overflowing with lush alpha-tested Nano Banana 3 geraniums & trailing ivy!
      const planterW = Math.min(balcW * 0.82, 1.18);
      const planter = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, planterW), assets.terracottaMat);
      planter.position.set(0.52, railH - 0.08, 0);
      planter.castShadow = false;
      planter.receiveShadow = true;
      balc.add(planter);

      const flowerMat = rng.pick(assets.flowerClusterMats);
      const flipMain = rng.chance(0.5);
      const bouquetW = Math.min(planterW * 1.16, 1.24);

      const frontBouquet = new THREE.Mesh(createFlowerCardGeometry(bouquetW, 0.58, 0.08, flipMain), flowerMat);
      frontBouquet.rotation.order = 'YXZ';
      frontBouquet.rotation.y = Math.PI * 0.5;
      frontBouquet.rotation.x = 0.10;
      frontBouquet.position.set(0.61, railH + 0.02, 0);
      frontBouquet.castShadow = false;
      frontBouquet.receiveShadow = true;
      balc.add(frontBouquet);

      const backBouquet = new THREE.Mesh(createFlowerCardGeometry(bouquetW * 0.88, 0.50, 0.055, !flipMain), flowerMat);
      backBouquet.rotation.order = 'YXZ';
      backBouquet.rotation.y = Math.PI * 0.5;
      backBouquet.rotation.x = -0.14;
      backBouquet.position.set(0.49, railH + 0.09, 0);
      backBouquet.castShadow = false;
      balc.add(backBouquet);

      for (const side of [-1, 1]) {
        const wing = new THREE.Mesh(createFlowerCardGeometry(0.54, 0.40, 0.042, side > 0), flowerMat);
        wing.rotation.order = 'YXZ';
        wing.rotation.y = Math.PI * 0.5 + side * 0.88;
        wing.rotation.x = 0.08;
        wing.position.set(0.56, railH + 0.03, side * (planterW * 0.36));
        wing.castShadow = false;
        balc.add(wing);
      }

      g.add(balc);
    }
  }

  // 7. Lush alpha-tested climbing ivy / bougainvillea festoon draped along selected balconies & stringcourses!
  if (rng.chance(0.55)) {
    const vineW = Math.min(width * 0.64, 3.6);
    const vineH = vineW / 1.78;
    const onUpper = rng.chance(0.45);
    const vineY = onUpper ? groundH + floorH - vineH * 0.24 : groundH - vineH * 0.20;
    const vineX = onUpper ? 0.20 : shopKind !== 'NONE' ? 0.30 : 0.16;
    const vineBanner = new THREE.Mesh(
      createVineBannerGeometry(vineW, vineH, 0.0, 1.0, 0.12, 0.13, rng.chance(0.5)),
      assets.vineGarlandMat
    );
    vineBanner.rotation.y = Math.PI * 0.5;
    vineBanner.position.set(vineX, vineY, rng.range(-width * 0.10, width * 0.10));
    vineBanner.castShadow = false;
    vineBanner.receiveShadow = true;
    g.add(vineBanner);
  }

  // 8. GROUND FLOOR: Recessed European Timber Shopfront (CAFÉ/BAKERY/FLOWERS) OR Ornate Illustrated Residential Entry!
  if (shopKind !== 'NONE') {
    const shopW = width - 0.56;
    const shopH = groundH - 0.05; // 3.30m — tucks cleanly right beneath 1st-floor limestone stringcourse!
    const woodTrim = assets.shopTrimMats[shopKind];
    const shopWinMat = assets.shopWindowMats[shopKind];

    // Recessed backing panel inside shopfront opening
    const backPanel = new THREE.Mesh(new THREE.BoxGeometry(0.05, shopH, shopW), woodTrim);
    backPanel.position.set(0.03, shopH * 0.5, 0);
    g.add(backPanel);

    // Molded lower timber stallriser kickplate + upper carved entablature fascia frieze
    const kickPlate = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.44, shopW + 0.04), woodTrim);
    kickPlate.position.set(0.095, 0.22, 0);
    kickPlate.castShadow = true;
    kickPlate.receiveShadow = true;
    g.add(kickPlate);

    const fascia = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.80, shopW + 0.08), woodTrim);
    fascia.position.set(0.11, shopH - 0.40, 0);
    fascia.castShadow = true;
    fascia.receiveShadow = true;
    g.add(fascia);

    // Subtle brass molding accent line along top & bottom of shop fascia
    for (const fy of [shopH - 0.04, shopH - 0.78]) {
      const brassStrip = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.032, shopW + 0.10), assets.brassMat);
      brassStrip.position.set(0.115, fy, 0);
      g.add(brassStrip);
    }

    // Sculpted vertical wooden pilasters framing the shopfront & separating display window from door!
    const pilasterZs = [-shopW * 0.5 + 0.11, shopW * 0.14, shopW * 0.5 - 0.11];
    for (const pz of pilasterZs) {
      const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.22, shopH, 0.22), woodTrim);
      pilaster.position.set(0.115, shopH * 0.5, pz);
      pilaster.castShadow = true;
      pilaster.receiveShadow = true;
      g.add(pilaster);
    }

    // Deeply recessed illustrated Nano Banana 3 shop display window (natural 4:3 aspect!)
    const displayW = Math.min(shopW * 0.57, 2.74);
    const displayH = 1.98;
    const displayZ = -shopW * 0.18;
    const displayGlass = new THREE.Mesh(new THREE.PlaneGeometry(displayW, displayH), shopWinMat);
    displayGlass.rotation.y = Math.PI * 0.5;
    displayGlass.position.set(0.085, 1.44, displayZ);
    g.add(displayGlass);

    // Protruding warm limestone display window sill + crisp timber surround frame
    const winSill = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.085, displayW + 0.18), assets.stoneTrimMat);
    winSill.position.set(0.13, 0.44, displayZ);
    winSill.castShadow = true;
    g.add(winSill);

    // Recessed wooden paneled shop entry door with matching interior window glass & brass door handle
    const doorZ = shopW * 0.32;
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.10, 2.34, 1.02), assets.woodDoorMat);
    door.position.set(0.07, 1.17, doorZ);
    g.add(door);

    const doorGlassGeo = new THREE.PlaneGeometry(0.64, 1.10);
    const dgUv = doorGlassGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < dgUv.count; i++) {
      dgUv.setXY(i, 0.33 + dgUv.getX(i) * 0.34, 0.12 + dgUv.getY(i) * 0.78);
    }
    const doorGlass = new THREE.Mesh(doorGlassGeo, shopWinMat);
    doorGlass.rotation.y = Math.PI * 0.5;
    doorGlass.position.set(0.125, 1.58, doorZ);
    g.add(doorGlass);

    const doorHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 6), assets.brassMat);
    doorHandle.position.set(0.145, 1.06, doorZ - 0.36);
    g.add(doorHandle);

    // Upgraded 3D scalloped stitched-canvas fabric awning with curved wrought-iron scroll brackets!
    const awningMat = rng.pick(assets.awningMats);
    const awning = buildScallopedAwning(shopW, awningMat, assets.ironMat);
    g.add(awning);

    // Nano Banana 3 gilded vintage wooden shop signboard (1 wood backing merged into woodTrim + 1 front quad merged into signMat — eliminates 100+ draw calls!)
    const signMat = assets.signMats[shopKind];
    const signH = 0.58;
    const signW = Math.min(1.08, shopW * 0.48);
    const signBacking = new THREE.Mesh(new THREE.BoxGeometry(0.08, signH, signW), woodTrim);
    signBacking.position.set(0.24, 2.94, 0);
    signBacking.castShadow = false;
    signBacking.receiveShadow = true;
    g.add(signBacking);

    const signFront = new THREE.Mesh(new THREE.PlaneGeometry(signW, signH), signMat);
    signFront.rotation.y = Math.PI * 0.5;
    signFront.position.set(0.282, 2.94, 0);
    signFront.castShadow = false;
    signFront.receiveShadow = true;
    g.add(signFront);

    // Warm glowing wrought-iron wall lanterns mounted on the upper timber fascia flanking the gilded sign
    // (y=2.94 -> lantern spire bottom at 2.72m, 18cm cleanly ABOVE the awning header bar at y=2.54m — ZERO clipping!)
    const lanternOffsetZ = Math.min(shopW * 0.35, shopW * 0.5 - 0.30);
    for (const lz of [-lanternOffsetZ, lanternOffsetZ]) {
      const wallLantern = buildWallLantern(assets);
      wallLantern.position.set(0.20, 2.94, lz);
      g.add(wallLantern);
    }

    // Charming terracotta potted olive/citrus tree flanking the shop doorway (tucked near wall, clear of curb!)
    const citrusTree = buildPottedCitrusTree(assets, rng);
    citrusTree.position.set(0.46, 0, shopW * 0.5 - 0.02);
    g.add(citrusTree);

    // Sidewalk props tailored to shop kind!
    if (shopKind === 'CAFÉ') {
      const t1 = buildCafeTableSet(assets, rng);
      t1.position.set(0.98, 0, -width * 0.22);
      g.add(t1);
      const t2 = buildCafeTableSet(assets, rng);
      t2.position.set(0.98, 0, width * 0.16);
      g.add(t2);
    } else if (shopKind === 'FLOWERS') {
      for (const fz of [-1.25, -0.58, 0.28, 0.96]) {
        const b = buildFlowerBucket(assets, rng);
        b.position.set(0.56 + rng.range(-0.06, 0.14), 0, fz);
        g.add(b);
      }
    } else if (shopKind === 'BAKERY') {
      const t1 = buildCafeTableSet(assets, rng);
      t1.position.set(0.94, 0, -width * 0.18);
      g.add(t1);
      const citrus2 = buildPottedCitrusTree(assets, rng);
      citrus2.position.set(0.46, 0, -shopW * 0.5 + 0.02);
      g.add(citrus2);
    }
  } else {
    // RESIDENTIAL GROUND FLOOR:
    // Let the ornate illustrated facade's stone masonry, arched walnut/cream/oak paneled door, brass knocker,
    // and lace-curtained mullioned windows shine 100% cleanly — ZERO flat primitive door/window rectangles!
    // Frame the arched entry with glowing wrought-iron wall lanterns & terracotta potted citrus trees!
    for (const lu of style.lanternUs) {
      const lantern = buildWallLantern(assets);
      lantern.position.set(0.01, 2.22, uToZ(lu));
      g.add(lantern);
    }

    const doorZ = uToZ(style.doorU);
    for (const side of [-1, 1]) {
      const potZ = doorZ + side * 0.96;
      if (Math.abs(potZ) < width * 0.45 && rng.chance(0.75)) {
        const potted = buildPottedCitrusTree(assets, rng);
        potted.position.set(0.42, 0, potZ);
        g.add(potted);
      }
    }
  }

  return g;
}

/** Build one complete 18m street tile (crowned cobblestones, sidewalks, curbs, 6 houses, trees, lamps) */
function buildStreetTile(
  tileSeed: number,
  assets: SharedStreetAssets,
  overheadGarlandsOut: THREE.Group[]
): THREE.Group {
  const rng = new SeededRNG(tileSeed * 7919 + 4211);
  const tile = new THREE.Group();

  // 1. Crowned cobblestone road surface (exact 2.0m tile scale -> 3x9 integer repeats across 6m x 18m tile!)
  const roadGeo = new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2 + 0.1, TILE_LENGTH, 14, 4);
  roadGeo.rotateX(-Math.PI * 0.5);
  const rPos = roadGeo.attributes.position as THREE.BufferAttribute;
  const rUv = roadGeo.attributes.uv as THREE.BufferAttribute;
  const cobbleTileM = 2.0; // exact divisor of 6.0m width (3x) and 18.0m TILE_LENGTH (9x) -> ZERO tile seams!
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i);
    const z = rPos.getZ(i);
    const u = x / ROAD_HALF_WIDTH;
    // Center crown is +0.000m (exact tyre touch!), gently dips to -0.025m at stone gutters!
    rPos.setY(i, -0.025 * u * u);
    rUv.setXY(i, (x + 3.0) / cobbleTileM, (z + TILE_LENGTH * 0.5) / cobbleTileM);
  }
  rUv.needsUpdate = true;
  roadGeo.computeVertexNormals();
  const roadMesh = new THREE.Mesh(roadGeo, assets.cobbleMat);
  roadMesh.receiveShadow = true;
  tile.add(roadMesh);

  // 2. Left (+X) & Right (-X) raised limestone flagstone sidewalks (2.25m scale -> exact 8x repeats along 18m!) + granite curbs
  for (const side of [-1, 1]) {
    const swGeo = applyBoxPlanarUVs(new THREE.BoxGeometry(SIDEWALK_WIDTH + 0.4, 0.14, TILE_LENGTH), 2.25);
    const sw = new THREE.Mesh(swGeo, assets.sidewalkMat);
    sw.position.set(side * (ROAD_HALF_WIDTH + SIDEWALK_WIDTH * 0.5 + 0.2), 0.06, 0);
    sw.receiveShadow = true;
    tile.add(sw);

    const curb = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.155, TILE_LENGTH), assets.curbMat);
    curb.position.set(side * (ROAD_HALF_WIDTH + 0.07), 0.062, 0);
    curb.castShadow = true;
    curb.receiveShadow = true;
    tile.add(curb);
  }

  // 3. Ornate 3- and 4-storey illustrated European townhouses lining BOTH sides of the tile
  const shopCycle: Array<'CAFÉ' | 'BAKERY' | 'FLOWERS' | 'NONE'> = ['CAFÉ', 'NONE', 'FLOWERS', 'BAKERY', 'NONE'];

  for (const side of [-1, 1]) {
    // 3 buildings across 18.0m -> sum of widths = 18.0m exactly (seamless continuous Old Town block!)
    const w0 = rng.range(5.6, 6.3);
    const w1 = rng.range(5.6, 6.3);
    const w2 = TILE_LENGTH - w0 - w1;
    const widths = [w0, w1, w2];
    let zCursor = -TILE_LENGTH * 0.5;

    // Pick 3 distinct pastel facade archetypes per tile-side so adjacent buildings never share the same hue!
    const styleOrder = [0, 1, 2, 3];
    const startOffset = (Math.abs(tileSeed * 3 + (side > 0 ? 2 : 0))) % 4;

    for (let b = 0; b < 3; b++) {
      const bw = widths[b];
      const bz = zCursor + bw * 0.5;
      zCursor += bw;

      const styleIdx = styleOrder[(startOffset + b) % 4];
      const style = assets.facadeStyles[styleIdx];
      const storeys: 3 | 4 = rng.chance(0.50) ? 4 : 3;
      const shopIdx = Math.abs(tileSeed * 3 + b + (side > 0 ? 2 : 0)) % shopCycle.length;
      const shopKind = shopCycle[shopIdx];

      // Exact width (zero 3cm gap) & tight ±2.5cm architectural setback so adjacent limestone quoins meet seamlessly!
      const house = buildTownhouse(bw, storeys, style, assets, rng, shopKind);
      const setback = rng.range(-0.025, 0.025);
      house.position.set(side * (BUILDING_X + setback), 0.125, bz);
      // House faces +X by default -> on -X side faces +X (toward road); on +X side rotate PI to face -X!
      house.rotation.y = side < 0 ? 0 : Math.PI;
      tile.add(house);
    }
  }

  // 4. Ornate European street lamps & wind-swaying street trees neatly tucked along sidewalks (clear of camera!)
  const lampSide = tileSeed % 2 === 0 ? 1 : -1;
  const lamp = buildStreetLamp(assets);
  lamp.position.set(lampSide * (ROAD_HALF_WIDTH + 0.88), 0.13, -3.5);
  tile.add(lamp);

  const lamp2 = buildStreetLamp(assets);
  lamp2.position.set(-lampSide * (ROAD_HALF_WIDTH + 0.88), 0.13, 5.5);
  tile.add(lamp2);

  // Lush European trees placed nicely along sidewalks without crowding curb sightlines
  const treeA = buildStreetTree(assets, rng);
  treeA.position.set(-lampSide * (ROAD_HALF_WIDTH + 1.05), 0.13, -4.8);
  tile.add(treeA);

  const treeB = buildStreetTree(assets, rng);
  treeB.position.set(lampSide * (ROAD_HALF_WIDTH + 1.05), 0.13, 4.8);
  tile.add(treeB);

  // Batch all single-material meshes in the tile by material & shadow flags!
  // TSL positionNode wind sway is automatically inherited by shadow & GTAO pre-pass (zero customDepthMaterial hacks!).
  const batched = batchTileMeshes(tile);

  // 5. High overhead flowering European street garlands spanning opposite 3rd-storey facades on 3 curated tiles!
  // Kept as a batched sub-group so Game Mode hides Stage 1 garlands cleanly when districtIndex !== 0 (S2/S3/S4)!
  // Verified mathematically clear of BOTH 14s (z in [38,46.2]) & 30s (z in [57.5,68.0]) crane camera descents:
  //   tile 0 -> local z=-4.2 (world -4.2m: romantic background frame for opening & close-up)
  //   tile 2 -> local z=-3.0 (world +33.0m: behind crane frog, romantic background frame for hero wave)
  //   tile 5 -> local z=+4.0 (world +94.0m: backlit golden frame ahead in 30s rear chase & behind 30s wave!)
  const overheadGarlandZ: Record<number, number> = {
    0: -4.2,
    2: -3.0,
    5: 4.0
  };
  if (overheadGarlandZ[tileSeed] !== undefined) {
    const garland = buildOverheadStreetGarland(assets, rng);
    garland.position.set(0, 0.125, overheadGarlandZ[tileSeed]);
    const batchedGarland = batchTileMeshes(garland);
    batched.add(batchedGarland);
    overheadGarlandsOut.push(batchedGarland);
  }

  return batched;
}

function batchTileMeshes(tile: THREE.Group): THREE.Group {
  tile.updateMatrixWorld(true);
  const batched = new THREE.Group();
  const buckets = new Map<
    string,
    { mat: THREE.Material; castShadow: boolean; receiveShadow: boolean; geos: THREE.BufferGeometry[] }
  >();
  const matIds = new Map<THREE.Material, number>();
  let nextMatId = 1;

  tile.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Keep multi-material wooden signboards intact
    if (Array.isArray(mesh.material)) {
      const clean = new THREE.Mesh(mesh.geometry, mesh.material);
      clean.castShadow = mesh.castShadow;
      clean.receiveShadow = mesh.receiveShadow;
      mesh.matrixWorld.decompose(clean.position, clean.quaternion, clean.scale);
      batched.add(clean);
      return;
    }

    const mat = mesh.material;
    let id = matIds.get(mat);
    if (!id) {
      id = nextMatId++;
      matIds.set(mat, id);
    }
    // Bucket by material + castShadow (OR-merge receiveShadow so architectural trim doesn't split into 4 buckets!)
    const key = `${id}_${mesh.castShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { mat, castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow, geos: [] };
      buckets.set(key, bucket);
    } else if (mesh.receiveShadow) {
      bucket.receiveShadow = true;
    }

    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    g.applyMatrix4(mesh.matrixWorld);
    // Ensure consistent attributes (position, normal, uv) across merged geometries
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    // Strip extra unused attributes (like tangent/color) if any differ
    for (const attrName of Object.keys(g.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
        g.deleteAttribute(attrName);
      }
    }
    bucket.geos.push(g);
  });

  for (const b of buckets.values()) {
    if (b.geos.length === 0) continue;
    const merged = mergeGeometries(b.geos, false);
    for (const g of b.geos) g.dispose();
    if (!merged) continue;
    const m = new THREE.Mesh(merged, b.mat);
    m.castShadow = b.castShadow;
    m.receiveShadow = b.receiveShadow;
    batched.add(m);
  }

  return batched;
}

/** Stylized animated European street pigeon with articulated flapping wings! */
interface PigeonActor {
  group: THREE.Group;
  leftWing: THREE.Group;
  rightWing: THREE.Group;
  head: THREE.Group;
  startX: number;
  startZ: number;
  startYaw: number;
  takeoffTime: number;
  flyDirX: number;
  flySpeedZ: number;
  climbRate: number;
  flapFreq: number;
  phase: number;
}

function createPigeonMesh(
  bodyMat: THREE.Material,
  neckMat: THREE.Material,
  wingMat: THREE.Material,
  beakMat: THREE.Material
): { group: THREE.Group; leftWing: THREE.Group; rightWing: THREE.Group; head: THREE.Group } {
  const group = new THREE.Group();

  // Plump stylized slate-grey pigeon body
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.088, 12, 10), bodyMat);
  body.scale.set(0.85, 0.88, 1.38);
  body.position.set(0, 0.125, 0);
  body.castShadow = true;
  group.add(body);

  // Iridescent emerald-plum neck band
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.058, 0.075, 10), neckMat);
  neck.position.set(0, 0.195, 0.075);
  neck.rotation.x = 0.25;
  group.add(neck);

  // Tail fan
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.014, 0.13), wingMat);
  tail.position.set(0, 0.105, -0.145);
  tail.rotation.x = -0.18;
  group.add(tail);

  // Head + tiny orange beak + bright bead eyes
  const head = new THREE.Group();
  head.position.set(0, 0.235, 0.095);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.044, 10, 8), bodyMat);
  head.add(skull);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.013, 0.042, 6), beakMat);
  beak.rotation.x = Math.PI * 0.5;
  beak.position.set(0, -0.005, 0.052);
  head.add(beak);
  group.add(head);

  // Articulated Left & Right tapered feathered wings (swept curved silhouettes, not boxy!)
  const makeWing = (side: 1 | -1) => {
    const wp = new THREE.Group();
    wp.position.set(side * 0.052, 0.155, 0.015);
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.055);
    wingShape.quadraticCurveTo(0.14, 0.068, 0.29, 0.015);
    wingShape.quadraticCurveTo(0.32, -0.025, 0.24, -0.068);
    wingShape.quadraticCurveTo(0.11, -0.082, 0, -0.055);
    wingShape.closePath();
    const wGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.014, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1 });
    wGeo.rotateX(Math.PI * 0.5);
    if (side === -1) wGeo.scale(-1, 1, 1);
    const wingMesh = new THREE.Mesh(wGeo, wingMat);
    wingMesh.castShadow = true;
    wp.add(wingMesh);
    // Light grey shoulder feather patch
    const covert = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), bodyMat);
    covert.scale.set(1.5, 0.28, 0.95);
    covert.position.set(side * 0.08, 0.006, 0.008);
    wp.add(covert);
    group.add(wp);
    return wp;
  };

  const leftWing = makeWing(1);
  const rightWing = makeWing(-1);

  // Tiny coral-orange feet
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.075, 5), beakMat);
    leg.position.set(side * 0.028, 0.038, 0);
    group.add(leg);
  }

  return { group, leftWing, rightWing, head };
}

export function createStreet(duration = 14.0, isWebGPU = false): StreetSystem {
  const root = new THREE.Group();
  const uTime = uniform(0.0);
  const uFocusZ = uniform(0.0);
  const uGameFx = uniform(0.0);
  // Pure TSL theme uniforms (baseline exact morning look -> ZERO pipeline recompiles across district swaps!)
  const uSkyTint = createVec3Uniform(1.0, 1.0, 1.0);
  const uSkyNight = uniform(0.0);
  const uSkylineTint = createVec3Uniform(1.0, 1.0, 1.0);
  const uHorizonMistTint = createVec3Uniform(0.98, 0.8, 0.58);
  const uSunBeamTint = createVec3Uniform(1.0, 1.0, 1.0);
  const uSunBeamStrength = uniform(1.0);
  const uCobbleWetness = uniform(0.0);
  const uRainStrength = uniform(0.0);
  const uRimTint = createVec3Uniform(1.0, 0.82, 0.52);
  const uRimStrength = uniform(1.0);
  const uSunDir = createVec3Uniform(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z);
  // 8 real nearby streetlamp world positions (tiles c..c+3, refreshed ONLY when centerTileIdx changes!)
  const uLampPositions: Vec3Uniform[] = Array.from({ length: 8 }, () => createVec3Uniform(3.83, 4.15, 5.5));
  const fogScratchColor = new THREE.Color('#EFCAA2');
  const textures = loadStreetTextures();

  const foliageMat = createTreeFoliageMaterial(textures, uTime, uRimTint, uRimStrength, uSunDir);
  const flowerClusterMats = createFlowerClusterMaterials(textures, uTime);
  const vineGarlandMat = createVineGarlandMaterial(textures, uTime, uRimTint, uRimStrength, uSunDir);

  // Shared muted weathered European limestone-plaster return wall material matching all 4 facades' stone quoins
  // (eliminates bright saturated yellow/teal vertical slivers at townhouse junctions!)
  const weatheredReturnMat = createStuccoMaterial('#B8AA96', textures);

  // 4 Illustrated European Townhouse Archetypes (exact measured stringcourse rows & window bays!)
  const facadeStyles: FacadeStyleSpec[] = [
    {
      id: 'peach',
      facadeMat: createFacadeMaterial(textures.facadePeach, textures.facadePeachNormal, uGameFx),
      sideStuccoMat: weatheredReturnMat,
      v1: 0.318,
      v2: 0.622,
      vTop: 0.934,
      bayUs: [0.31, 0.69],
      balcWFrac: 0.27,
      balcOffsetY: 0.13,
      balcRailH: 0.62,
      lanternUs: [0.16, 0.46],
      doorU: 0.31
    },
    {
      id: 'yellow',
      facadeMat: createFacadeMaterial(textures.facadeYellow, textures.facadeYellowNormal, uGameFx),
      sideStuccoMat: weatheredReturnMat,
      v1: 0.319,
      v2: 0.618,
      vTop: 0.917,
      bayUs: [0.305, 0.69],
      balcWFrac: 0.27,
      balcOffsetY: 0.03,
      balcRailH: 0.66,
      lanternUs: [0.16, 0.45],
      doorU: 0.305
    },
    {
      id: 'blue',
      facadeMat: createFacadeMaterial(textures.facadeBlue, textures.facadeBlueNormal, uGameFx),
      sideStuccoMat: weatheredReturnMat,
      v1: 0.328,
      v2: 0.632,
      vTop: 0.933,
      bayUs: [0.195, 0.50, 0.805],
      balcWFrac: 0.20,
      balcOffsetY: 0.14,
      balcRailH: 0.56,
      lanternUs: [0.365, 0.635],
      doorU: 0.50
    },
    {
      id: 'mint',
      facadeMat: createFacadeMaterial(textures.facadeMint, textures.facadeMintNormal, uGameFx),
      sideStuccoMat: weatheredReturnMat,
      v1: 0.332,
      v2: 0.603,
      vTop: 0.914,
      bayUs: [0.275, 0.725],
      balcWFrac: 0.30,
      balcOffsetY: 0.02,
      balcRailH: 0.66,
      lanternUs: [0.355, 0.645],
      doorU: 0.50
    }
  ];

  // Shared materials upgraded with Nano Banana 3 illustrated architecture, woven awnings & botanical garlands
  const assets: SharedStreetAssets = {
    cobbleMat: createCobblestoneMaterial(textures, uCobbleWetness, uTime, uRainStrength, uLampPositions),
    sidewalkMat: createSidewalkMaterial(textures, uCobbleWetness),
    curbMat: createCurbMaterial(uCobbleWetness),
    roofMat: createTerracottaRoofMaterial(textures),
    terracottaMat: new THREE.MeshStandardMaterial({ color: '#C46442', roughness: 0.76, metalness: 0.0 }),
    ironMat: new THREE.MeshStandardMaterial({ color: '#242A30', roughness: 0.42, metalness: 0.88 }),
    castIronMat: new THREE.MeshStandardMaterial({ color: '#282C30', roughness: 0.86, metalness: 0.15 }),
    brassMat: new THREE.MeshStandardMaterial({ color: '#D4A548', roughness: 0.26, metalness: 0.95 }),
    creamTrimMat: new THREE.MeshStandardMaterial({ color: '#F3E8D4', roughness: 0.78, metalness: 0.0 }),
    stoneTrimMat: new THREE.MeshStandardMaterial({ color: '#D8CEBF', roughness: 0.84, metalness: 0.0 }),
    darkSoilMat: new THREE.MeshStandardMaterial({ color: '#3E2F24', roughness: 0.96, metalness: 0.0 }),
    citrusOrangeMat: new THREE.MeshStandardMaterial({ color: '#F2821D', roughness: 0.28, metalness: 0.0 }),
    citrusLemonMat: new THREE.MeshStandardMaterial({ color: '#F2CA35', roughness: 0.30, metalness: 0.0 }),
    windowGlassMat: new THREE.MeshPhysicalMaterial({
      color: '#2B4258',
      roughness: 0.08,
      metalness: 0.0,
      clearcoat: 1.0,
      ior: 1.56
    }),
    shopWindowMats: {
      'CAFÉ': createShopWindowMaterial(textures.windowCafe),
      'BAKERY': createShopWindowMaterial(textures.windowBakery),
      'FLOWERS': createShopWindowMaterial(textures.windowFlowers)
    },
    signMats: {
      'CAFÉ': new THREE.MeshStandardMaterial({ map: textures.signCafe, roughness: 0.42, metalness: 0.05 }),
      'BAKERY': new THREE.MeshStandardMaterial({ map: textures.signBakery, roughness: 0.42, metalness: 0.05 }),
      'FLOWERS': new THREE.MeshStandardMaterial({ map: textures.signFlowers, roughness: 0.42, metalness: 0.05 })
    },
    shopTrimMats: {
      'CAFÉ': new THREE.MeshStandardMaterial({ color: '#1B382C', roughness: 0.50, metalness: 0.0 }),
      'BAKERY': new THREE.MeshStandardMaterial({ color: '#4B241E', roughness: 0.50, metalness: 0.0 }),
      'FLOWERS': new THREE.MeshStandardMaterial({ color: '#1E344B', roughness: 0.50, metalness: 0.0 })
    },
    woodDoorMat: new THREE.MeshStandardMaterial({ color: '#643E25', roughness: 0.68, metalness: 0.0 }),
    trunkMat: new THREE.MeshStandardMaterial({ color: '#5E493A', roughness: 0.92, metalness: 0.0 }),
    foliageMat,
    flowerClusterMats,
    vineGarlandMat,
    leafCardGeo: createLeafCardGeometry(),
    terracottaPotGeo: createTerracottaPotGeometry(),
    facadeStyles,
    shutterMats: [
      new THREE.MeshStandardMaterial({ color: '#698C70', roughness: 0.72, metalness: 0.0 }), // sage green
      new THREE.MeshStandardMaterial({ color: '#6D8DA6', roughness: 0.72, metalness: 0.0 }), // dusty blue
      new THREE.MeshStandardMaterial({ color: '#E8DEC8', roughness: 0.75, metalness: 0.0 }), // warm cream
      new THREE.MeshStandardMaterial({ color: '#C6745C', roughness: 0.72, metalness: 0.0 })  // soft terracotta
    ],
    awningMats: [
      createWovenAwningMaterial('#C84138', textures),  // coral red & stitched cream
      createWovenAwningMaterial('#2E8A7A', textures),  // teal-mint & stitched cream
      createWovenAwningMaterial('#386592', textures),  // coastal blue & stitched cream
      createWovenAwningMaterial('#CF8B28', textures)   // golden ochre & stitched cream
    ],
    tableClothMat: new THREE.MeshStandardMaterial({ color: '#FAF4E6', roughness: 0.86, metalness: 0.0 }),
    cupMat: new THREE.MeshStandardMaterial({ color: '#FFFFFF', roughness: 0.25, metalness: 0.0 }),
    lampGlowMat: new THREE.MeshStandardMaterial({
      color: '#FFF4D4',
      emissive: '#FFD882',
      emissiveIntensity: 1.15,
      roughness: 0.2
    }),
    wallLanternGlowMat: new THREE.MeshStandardMaterial({
      color: '#FFF5D2',
      emissive: '#FFBC54',
      emissiveIntensity: 2.10,
      roughness: 0.16
    })
  };

  // Painted Morning Sky Panorama Dome + Distant European Hillside Skyline Backdrop (follow focusZ!)
  const skyDome = createMorningSkyDome(textures, uSkyTint, uSkyNight, uHorizonMistTint, uRainStrength, uTime);
  root.add(skyDome);
  const distantSkyline = createDistantSkylineGroup(textures, uSkylineTint, uHorizonMistTint);
  root.add(distantSkyline);

  // Build 11 unique street tiles (-4 behind .. +6 ahead = ~110m ahead) so building shadows reach seamlessly into the morning mist!
  const TILE_COUNT = 11;
  const tiles: THREE.Group[] = [];
  const overheadGarlands: THREE.Group[] = [];
  for (let i = 0; i < TILE_COUNT; i++) {
    const tile = buildStreetTile(i, assets, overheadGarlands);
    tiles.push(tile);
    root.add(tile);
  }
  assets.leafCardGeo.dispose();
  assets.terracottaPotGeo.dispose();

  // --- FLOCK OF PIGEONS (Cinema-only scripted pigeons; hidden during Game Mode so gameplay pigeons never duplicate!) ---
  const pigeonRoot = new THREE.Group();
  root.add(pigeonRoot);
  const pigeonBodyMat = new THREE.MeshStandardMaterial({ color: '#7D8794', roughness: 0.62 });
  const pigeonNeckMat = new THREE.MeshPhysicalMaterial({
    color: '#3B6E5C',
    roughness: 0.32,
    metalness: 0.25,
    iridescence: 0.85
  });
  const pigeonWingMat = new THREE.MeshStandardMaterial({ color: '#4E5663', roughness: 0.68 });
  const pigeonBeakMat = new THREE.MeshStandardMaterial({ color: '#E57A3A', roughness: 0.5 });

  const pigeonRng = new SeededRNG(90909);
  const pigeons: PigeonActor[] = [];
  const isExtended = duration > 20.0;
  const craneTakeoffT = isExtended ? 12.8 : PIGEON_TAKEOFF_TIME;
  const mainTakeoffZ = bikeZ(craneTakeoffT + 0.55);

  const pigeonSpecs: Array<{ dx: number; dz: number; takeoffT: number; flyX: number; climb: number }> = [
    // Main hero flock parting dramatically left & right during the high crane shot!
    { dx: -1.65, dz: mainTakeoffZ - 1.2, takeoffT: craneTakeoffT + 0.00, flyX: -2.4, climb: 3.1 },
    { dx: 1.55, dz: mainTakeoffZ - 0.5, takeoffT: craneTakeoffT + 0.06, flyX: 2.6, climb: 3.3 },
    { dx: -1.35, dz: mainTakeoffZ + 0.4, takeoffT: craneTakeoffT + 0.12, flyX: -2.9, climb: 3.5 },
    { dx: 1.75, dz: mainTakeoffZ + 1.1, takeoffT: craneTakeoffT + 0.18, flyX: 2.2, climb: 3.0 },
    { dx: -1.85, dz: mainTakeoffZ + 1.9, takeoffT: craneTakeoffT + 0.25, flyX: -2.1, climb: 3.6 },
    { dx: 1.35, dz: mainTakeoffZ + 2.4, takeoffT: craneTakeoffT + 0.32, flyX: 2.9, climb: 3.2 },
    { dx: -1.25, dz: mainTakeoffZ + 3.2, takeoffT: craneTakeoffT + 0.40, flyX: -2.6, climb: 2.9 },
    { dx: 1.80, dz: mainTakeoffZ + 3.8, takeoffT: craneTakeoffT + 0.48, flyX: 2.4, climb: 3.4 },
    // Early street pigeons fluttering aside during opening shot
    { dx: 1.85, dz: bikeZ(isExtended ? 2.6 : 1.9), takeoffT: isExtended ? 2.3 : 1.65, flyX: 2.6, climb: 2.4 },
    { dx: 2.15, dz: bikeZ(isExtended ? 2.9 : 2.1), takeoffT: isExtended ? 2.5 : 1.82, flyX: 2.9, climb: 2.6 }
  ];

  // Second lively flock for 30s extended demo (flutters up during Act 6 sweeping arc around t=21.2s!)
  if (isExtended) {
    const arcZ = bikeZ(21.7);
    pigeonSpecs.push(
      { dx: -1.7, dz: arcZ - 0.6, takeoffT: 21.15, flyX: -2.3, climb: 2.7 },
      { dx: 1.6, dz: arcZ + 0.2, takeoffT: 21.28, flyX: 2.5, climb: 3.0 },
      { dx: -1.4, dz: arcZ + 1.1, takeoffT: 21.42, flyX: -2.7, climb: 2.9 },
      { dx: 1.8, dz: arcZ + 1.8, takeoffT: 21.55, flyX: 2.2, climb: 2.8 }
    );
  }

  for (const sp of pigeonSpecs) {
    const pm = createPigeonMesh(pigeonBodyMat, pigeonNeckMat, pigeonWingMat, pigeonBeakMat);
    pigeonRoot.add(pm.group);
    pigeons.push({
      ...pm,
      startX: sp.dx,
      startZ: sp.dz,
      startYaw: pigeonRng.range(0, Math.PI * 2),
      takeoffTime: sp.takeoffT,
      flyDirX: sp.flyX,
      flySpeedZ: pigeonRng.range(2.6, 4.4),
      climbRate: sp.climb,
      flapFreq: pigeonRng.range(11.5, 13.8),
      phase: pigeonRng.range(0, Math.PI * 2)
    });
  }

  // --- DRAMATIC GOLDEN-HOUR VOLUMETRIC MORNING SUNBEAMS / GOD-RAYS (Pure TSL axial billboarding!) ---
  const sunbeamGroup = new THREE.Group();
  const unitBeamGeo = new THREE.PlaneGeometry(1.0, 1.0, 1, 6);

  const makeBeamMat = (
    widthTop: number,
    widthBot: number,
    lengthVal: number,
    seedVal: number,
    intensityVal: number
  ) => {
    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });

    mat.positionNode = Fn(() => {
      const anchorWorld = modelWorldMatrix.mul(vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      const toCam = normalize(cameraPosition.sub(anchorWorld));
      const rawSide = cross(uSunDir, toCam).toVar();
      const sideLen = length(rawSide);
      const fallbackSide = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)));
      const sideAxis = select(sideLen.greaterThan(0.06), rawSide.div(max(sideLen, float(1e-5))), fallbackSide);
      const width = mix(float(widthBot), float(widthTop), uv().y);
      // Local beam transforms are pure translation -> world offset == local vertex position!
      return uSunDir.mul(positionLocal.y.mul(lengthVal)).add(sideAxis.mul(positionLocal.x.mul(width)));
    })();

    const computeBeamAlpha = Fn(() => {
      const vUv = uv();
      const camVec = positionWorld.sub(cameraPosition);
      const camDist = length(camVec).toVar();
      const viewRay = camVec.div(max(camDist, float(1e-4))).toVar();

      const across = pow(clamp(sin(vUv.x.mul(3.14159265)), float(0.0), float(1.0)), float(1.85));
      const along = smoothstep(float(0.0), float(0.24), vUv.y).mul(smoothstep(float(1.0), float(0.28), vUv.y));
      const hFade = smoothstep(float(0.45), float(1.75), positionWorld.y).mul(
        smoothstep(float(12.8), float(8.8), positionWorld.y)
      );
      const nearFade = smoothstep(float(4.6), float(8.8), camDist);
      const farFade = smoothstep(float(52.0), float(20.0), camDist);
      const overheadFade = smoothstep(float(0.56), float(0.26), abs(viewRay.y));
      const streak = float(0.42).add(
        pow(sin(vUv.x.mul(15.70796).add(seedVal * 6.283).add(uTime.mul(0.10))).mul(0.5).add(0.5), float(1.35)).mul(0.58)
      );
      const sunAlign = max(dot(viewRay, uSunDir), float(0.0));
      const mieBoost = float(0.98).add(pow(sunAlign, float(2.2)).mul(0.34));
      return across
        .mul(along)
        .mul(hFade)
        .mul(nearFade)
        .mul(farFade)
        .mul(overheadFade)
        .mul(streak)
        .mul(intensityVal)
        .mul(mieBoost);
    });

    const alphaVar = computeBeamAlpha();
    mat.colorNode = Fn(() => {
      const warmGold = mix(vec3(1.18, 0.80, 0.32), vec3(1.28, 0.96, 0.52), uv().y);
      return warmGold.mul(uSunBeamTint).mul(alphaVar).mul(uSunBeamStrength);
    })();
    mat.opacityNode = alphaVar.mul(uSunBeamStrength);

    return mat;
  };

  // 4 distinct slanted golden shafts per 18m tile repeated identically across 6 tiles (108m) -> ZERO snap pop!
  const shaftPattern = [
    { dz: -6.8, x: -2.45, y: 5.4, wTop: 1.35, wBot: 3.05, len: 18.0, seed: 0.17, intensity: 0.42 },
    { dz: -1.8, x: 1.55, y: 4.6, wTop: 1.25, wBot: 2.85, len: 17.5, seed: 0.41, intensity: 0.36 },
    { dz: 3.4, x: -2.85, y: 5.8, wTop: 1.45, wBot: 3.25, len: 18.5, seed: 0.69, intensity: 0.44 },
    { dz: 7.8, x: -0.55, y: 5.2, wTop: 1.20, wBot: 2.75, len: 17.5, seed: 0.93, intensity: 0.36 }
  ];
  const shaftMats = shaftPattern.map((sp) => makeBeamMat(sp.wTop, sp.wBot, sp.len, sp.seed, sp.intensity));
  const beamMeshes: THREE.Mesh[] = [];

  for (let tileOff = -3; tileOff <= 2; tileOff++) {
    const baseZ = tileOff * TILE_LENGTH;
    for (let k = 0; k < shaftPattern.length; k++) {
      const sp = shaftPattern[k];
      const beam = new THREE.Mesh(unitBeamGeo, shaftMats[k]);
      beam.position.set(sp.x, sp.y, baseZ + sp.dz);
      beam.frustumCulled = false;
      beam.renderOrder = 2;
      sunbeamGroup.add(beam);
      beamMeshes.push(beam);
    }
  }
  root.add(sunbeamGroup);

  // --- FLOATING GOLDEN POLLEN & DUST MOTES (WebGPU Compute `instancedArray` + mx_noise_vec3 swirl, stateless TSL fallback on WebGL 2!) ---
  const MOTE_COUNT = isWebGPU ? 900 : 360;
  const moteRng = new SeededRNG(55123);
  const moteBaseData = new Float32Array(MOTE_COUNT * 4);
  const moteParamData = new Float32Array(MOTE_COUNT * 4);

  for (let i = 0; i < MOTE_COUNT; i++) {
    const i4 = i * 4;
    moteBaseData[i4] = moteRng.range(-4.1, 4.3);
    moteBaseData[i4 + 1] = moteRng.range(0.45, 6.4);
    moteBaseData[i4 + 2] = moteRng.range(-18, 24);
    moteBaseData[i4 + 3] = moteRng.range(0, Math.PI * 2); // phaseX
    moteParamData[i4] = moteRng.range(0.4, 1.3); // speed
    moteParamData[i4 + 1] = moteRng.range(0, Math.PI * 2); // phaseY
    moteParamData[i4 + 2] = moteRng.range(0.022, 0.056); // world sprite diameter (m)
    moteParamData[i4 + 3] = moteRng.range(0, Math.PI * 2); // twinkle phase
  }

  let dustComputeNode: THREE.ComputeNode | null = null;
  const moteMat = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  });

  if (isWebGPU) {
    // True deterministic WebGPU compute shader with curl-like mx_noise_vec3 golden-breeze turbulence!
    const baseBuf = instancedArray(moteBaseData, 'vec4');
    const paramBuf = instancedArray(moteParamData, 'vec4');
    const stateBuf = instancedArray(MOTE_COUNT, 'vec4');

    dustComputeNode = Fn(() => {
      const b = baseBuf.element(instanceIndex).toVar();
      const pr = paramBuf.element(instanceIndex).toVar();
      const phX = b.w;
      const spd = pr.x;
      const phY = pr.y;
      const twk = pr.w;

      // Deterministic 3D Perlin breeze curl (pure function of uTime + particle seed -> 100% seekable & export-exact!)
      const noiseIn = vec3(b.x.mul(0.28).add(uTime.mul(0.18)), b.y.mul(0.32), b.z.mul(0.14).add(phX));
      const swirl = mx_noise_vec3(noiseIn).mul(vec3(0.42, 0.24, 0.45));

      const x = b.x.add(sin(uTime.mul(spd).add(phX)).mul(0.34)).add(swirl.x);
      const y = clamp(b.y.add(cos(uTime.mul(spd.mul(0.8)).add(phY)).mul(0.24)).add(swirl.y), float(0.35), float(6.8));

      const span = float(42.0);
      const minZ = uFocusZ.sub(18.0);
      const rawZ = b.z.add(sin(uTime.mul(0.45).add(phX)).mul(0.45)).add(swirl.z);
      const relZ = rawZ.sub(minZ);
      const wrappedZ = relZ.sub(floor(relZ.div(span)).mul(span)).add(minZ);
      const shimmer = float(0.62).add(sin(uTime.mul(2.5).add(twk)).mul(0.38));

      stateBuf.element(instanceIndex).assign(vec4(x, y, wrappedZ, shimmer));
    })().compute(MOTE_COUNT);

    const stateAttr = stateBuf.toAttribute();
    const paramAttr = paramBuf.toAttribute();
    moteMat.positionNode = stateAttr.xyz;
    moteMat.scaleNode = paramAttr.z;
    const moteAlpha = Fn(() => {
      const dist = length(cameraPosition.sub(stateAttr.xyz));
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const soft = smoothstep(float(0.5), float(0.04), d);
      const distFade = smoothstep(float(36.0), float(4.8), dist).mul(smoothstep(float(1.2), float(2.8), dist));
      return soft.mul(soft).mul(distFade).mul(stateAttr.w).mul(0.46);
    })();
    moteMat.colorNode = vec3(1.18, 0.92, 0.52).mul(moteAlpha);
    moteMat.opacityNode = moteAlpha;
  } else {
    // Seamless stateless TSL fallback on WebGL 2 (zero CPU buffer uploads per frame!)
    const baseAttr = instancedBufferAttribute(new THREE.InstancedBufferAttribute(moteBaseData, 4)) as unknown as ReturnType<typeof vec4>;
    const paramAttr = instancedBufferAttribute(new THREE.InstancedBufferAttribute(moteParamData, 4)) as unknown as ReturnType<typeof vec4>;

    const worldMotePos = Fn(() => {
      const phX = baseAttr.w;
      const spd = paramAttr.x;
      const phY = paramAttr.y;
      const x = baseAttr.x.add(sin(uTime.mul(spd).add(phX)).mul(0.38));
      const y = baseAttr.y.add(cos(uTime.mul(spd.mul(0.8)).add(phY)).mul(0.28));
      const span = float(42.0);
      const minZ = uFocusZ.sub(18.0);
      const rawZ = baseAttr.z.add(sin(uTime.mul(0.45).add(phX)).mul(0.5));
      const relZ = rawZ.sub(minZ);
      const wrappedZ = relZ.sub(floor(relZ.div(span)).mul(span)).add(minZ);
      return vec3(x, y, wrappedZ);
    })();

    moteMat.positionNode = worldMotePos;
    moteMat.scaleNode = paramAttr.z;
    const moteAlpha = Fn(() => {
      const dist = length(cameraPosition.sub(worldMotePos));
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const soft = smoothstep(float(0.5), float(0.04), d);
      const shimmer = float(0.65).add(sin(uTime.mul(2.4).add(paramAttr.w)).mul(0.35));
      const distFade = smoothstep(float(36.0), float(4.5), dist).mul(smoothstep(float(1.1), float(2.8), dist));
      return soft.mul(soft).mul(distFade).mul(shimmer).mul(0.54);
    })();
    moteMat.colorNode = vec3(1.15, 0.90, 0.50).mul(moteAlpha);
    moteMat.opacityNode = moteAlpha;
  }

  const dustMotes = new THREE.Sprite(moteMat);
  dustMotes.count = MOTE_COUNT;
  dustMotes.frustumCulled = false;
  dustMotes.renderOrder = 3;
  root.add(dustMotes);

  // --- BLOWING SUNLIT LEAVES TUMBLING ACROSS THE COBBLESTONE ROAD ---
  const LEAF_COUNT = 44;
  const leafRng = new SeededRNG(88321);
  // Curved organic leaf geometry
  const leafGeo = new THREE.PlaneGeometry(0.11, 0.062, 3, 2);
  const lPos = leafGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < lPos.count; i++) {
    const lx = lPos.getX(i);
    const ly = lPos.getY(i);
    const taper = 1.0 - Math.pow(Math.abs(lx) / 0.055, 1.6) * 0.72;
    lPos.setY(i, ly * taper);
    lPos.setZ(i, Math.sin(lx * 34) * 0.012 - (ly * ly) * 2.2);
  }
  leafGeo.computeVertexNormals();
  const leafMat = new THREE.MeshStandardMaterial({
    color: '#FFFFFF',
    roughness: 0.55,
    side: THREE.DoubleSide
  });
  const leavesMesh = new THREE.InstancedMesh(leafGeo, leafMat, LEAF_COUNT);
  leavesMesh.frustumCulled = false;

  const leafPalette = [
    new THREE.Color('#7CB342'),
    new THREE.Color('#C0CA33'),
    new THREE.Color('#E6A835'),
    new THREE.Color('#D97A36'),
    new THREE.Color('#8BC34A')
  ];
  interface LeafParam {
    x0: number;
    y0: number;
    z0: number;
    vx: number;
    vz: number;
    freq: number;
    phase: number;
    spinX: number;
    spinY: number;
    scale: number;
  }
  const leafParams: LeafParam[] = [];
  for (let i = 0; i < LEAF_COUNT; i++) {
    leavesMesh.setColorAt(i, leafRng.pick(leafPalette));
    leafParams.push({
      x0: leafRng.range(-4.5, 4.5),
      y0: leafRng.range(0.18, 2.8),
      z0: leafRng.range(-18, 24),
      vx: leafRng.range(-1.35, -0.55), // gentle breeze from +X sun side across the road
      vz: leafRng.range(-0.9, 0.7),
      freq: leafRng.range(1.2, 2.8),
      phase: leafRng.range(0, Math.PI * 2),
      spinX: leafRng.range(2.2, 5.4),
      spinY: leafRng.range(1.8, 4.6),
      scale: leafRng.range(0.85, 1.35)
    });
  }
  if (leavesMesh.instanceColor) leavesMesh.instanceColor.needsUpdate = true;
  root.add(leavesMesh);

  // --- PRE-ALLOCATED FALLING SILVER RAIN STREAKS (750 GPU-wrapped slender streaks in 2 depth layers, hidden when dry!) ---
  const RAIN_COUNT = 750;
  const RAIN_NEAR_COUNT = 420;
  const rainRng = new SeededRNG(44201);
  const rainSeedData = new Float32Array(RAIN_COUNT * 4);
  const rainLayerData = new Float32Array(RAIN_COUNT * 4);
  for (let i = 0; i < RAIN_COUNT; i++) {
    const i4 = i * 4;
    const isFarLayer = i >= RAIN_NEAR_COUNT;
    if (!isFarLayer) {
      rainSeedData[i4] = rainRng.range(-4.6, 4.6);       // x0
      rainSeedData[i4 + 1] = rainRng.range(0.0, 12.0);   // yPhase
      rainSeedData[i4 + 2] = rainRng.range(-8.0, 24.0);  // z0
      rainSeedData[i4 + 3] = rainRng.range(12.2, 16.8);  // fallSpeed
      rainLayerData[i4] = 32.0;                          // zSpan
      rainLayerData[i4 + 1] = -8.0;                      // zMinOff
      rainLayerData[i4 + 2] = rainRng.range(0.85, 1.08); // lenScale
      rainLayerData[i4 + 3] = 0.36;                      // alphaScale
    } else {
      rainSeedData[i4] = rainRng.range(-5.8, 5.8);       // x0 (broader atmospheric depth layer)
      rainSeedData[i4 + 1] = rainRng.range(0.0, 14.0);   // yPhase
      rainSeedData[i4 + 2] = rainRng.range(8.0, 44.0);   // z0
      rainSeedData[i4 + 3] = rainRng.range(10.0, 13.8);  // fallSpeed
      rainLayerData[i4] = 36.0;                          // zSpan
      rainLayerData[i4 + 1] = 8.0;                       // zMinOff
      rainLayerData[i4 + 2] = rainRng.range(1.12, 1.42); // lenScale
      rainLayerData[i4 + 3] = 0.25;                      // alphaScale
    }
  }
  // Slender delicate 4-sided diamond prism so rain reads crisply from all angles without laser-beam glare!
  const rainGeo = new THREE.CylinderGeometry(0.0020, 0.0044, 0.68, 4);
  const rainSeedAttr = new THREE.InstancedBufferAttribute(rainSeedData, 4);
  const rainLayerAttr = new THREE.InstancedBufferAttribute(rainLayerData, 4);
  rainGeo.setAttribute('aRainSeed', rainSeedAttr);
  rainGeo.setAttribute('aRainLayer', rainLayerAttr);
  const rainSeedNode = instancedBufferAttribute(rainSeedAttr) as unknown as ReturnType<typeof vec4>;
  const rainLayerNode = instancedBufferAttribute(rainLayerAttr) as unknown as ReturnType<typeof vec4>;

  const rainMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false
  });
  rainMat.positionNode = Fn(() => {
    const lp = positionLocal.toVar();
    const xBase = rainSeedNode.x;
    const yPhase = rainSeedNode.y;
    const zBase = rainSeedNode.z;
    const speed = rainSeedNode.w;
    const zSpan = rainLayerNode.x;
    const zMinOff = rainLayerNode.y;
    const lenScale = rainLayerNode.z;

    const fallSpan = float(12.5);
    const curY = fallSpan.sub(fract(yPhase.div(fallSpan).add(uTime.mul(speed).div(fallSpan))).mul(fallSpan));
    const minZ = uFocusZ.add(zMinOff);
    const relZ = zBase.sub(minZ);
    const curZ = relZ.sub(floor(relZ.div(zSpan)).mul(zSpan)).add(minZ);

    const scaledY = lp.y.mul(lenScale);
    // Subtle wind-slanted rain angle toward -X
    const slantX = scaledY.mul(0.09);
    return vec3(lp.x.add(xBase).add(slantX), scaledY.add(curY), lp.z.add(curZ));
  })();
  rainMat.colorNode = Fn(() => {
    const vFade = smoothstep(float(0.0), float(0.25), uv().y).mul(smoothstep(float(1.0), float(0.68), uv().y));
    const nearCamFade = smoothstep(float(2.4), float(5.8), length(positionWorld.sub(cameraPosition)));
    return vec3(0.76, 0.88, 1.12).mul(vFade).mul(nearCamFade).mul(uRainStrength).mul(rainLayerNode.w);
  })();
  rainMat.opacityNode = Fn(() => {
    const vFade = smoothstep(float(0.0), float(0.25), uv().y).mul(smoothstep(float(1.0), float(0.68), uv().y));
    const nearCamFade = smoothstep(float(2.4), float(5.8), length(positionWorld.sub(cameraPosition)));
    return vFade.mul(nearCamFade).mul(uRainStrength).mul(rainLayerNode.w);
  })();

  const rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, RAIN_COUNT);
  rainMesh.frustumCulled = false;
  rainMesh.visible = false;
  rainMesh.renderOrder = 3;
  const identMat = new THREE.Matrix4();
  for (let i = 0; i < RAIN_COUNT; i++) {
    rainMesh.setMatrixAt(i, identMat);
  }
  rainMesh.instanceMatrix.needsUpdate = true;
  root.add(rainMesh);

  // --- 96 INSTANCED COBBLESTONE RAIN SPLASH RINGS (pure GPU/TSL 0.02->0.16m over 0.45s, hidden when dry!) ---
  const SPLASH_COUNT = 96;
  const splashRng = new SeededRNG(44991);
  const splashSeedData = new Float32Array(SPLASH_COUNT * 4);
  for (let i = 0; i < SPLASH_COUNT; i++) {
    const i4 = i * 4;
    splashSeedData[i4] = splashRng.range(-2.75, 2.75);    // x0
    splashSeedData[i4 + 1] = splashRng.range(-2.0, 30.0); // z0
    splashSeedData[i4 + 2] = splashRng.range(0.0, 1.0);   // phaseOffset
    splashSeedData[i4 + 3] = splashRng.range(0.0, 100.0); // jitterSeed
  }
  const splashGeo = new THREE.RingGeometry(0.66, 1.0, 14);
  splashGeo.rotateX(-Math.PI * 0.5);
  const splashSeedAttr = new THREE.InstancedBufferAttribute(splashSeedData, 4);
  splashGeo.setAttribute('aSplashSeed', splashSeedAttr);
  const splashSeedNode = instancedBufferAttribute(splashSeedAttr) as unknown as ReturnType<typeof vec4>;

  const splashMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false
  });
  splashMat.positionNode = Fn(() => {
    const ph = splashSeedNode.z;
    const jSeed = splashSeedNode.w;
    const tCycle = uTime.div(0.45).add(ph);
    const cycleIdx = floor(tCycle);
    const life = fract(tCycle);

    // Deterministic per-cycle splash dance across cobblestone lanes
    const hx = fract(sin(cycleIdx.mul(127.1).add(jSeed.mul(311.7))).mul(43758.5453));
    const hz = fract(sin(cycleIdx.mul(269.5).add(jSeed.mul(183.3))).mul(43758.5453));
    const cx = mix(float(-2.76), float(2.76), hx);
    const zSpan = float(32.0);
    const minZ = uFocusZ.sub(2.0);
    const rawZ = splashSeedNode.y.add(hz.mul(9.0));
    const relZ = rawZ.sub(minZ);
    const cz = relZ.sub(floor(relZ.div(zSpan)).mul(zSpan)).add(minZ);

    // Hug exact crowned cobblestone surface
    const crownN = cx.div(ROAD_HALF_WIDTH);
    const cy = crownN.mul(crownN).mul(-0.025).add(0.008);
    const radius = mix(float(0.02), float(0.16), life);
    return vec3(cx.add(positionLocal.x.mul(radius)), cy, cz.add(positionLocal.z.mul(radius)));
  })();
  splashMat.colorNode = Fn(() => {
    const life = fract(uTime.div(0.45).add(splashSeedNode.z));
    const env = smoothstep(float(0.0), float(0.12), life).mul(float(1.0).sub(smoothstep(float(0.32), float(1.0), life)));
    const camFade = smoothstep(float(1.8), float(4.6), length(positionWorld.sub(cameraPosition)));
    return vec3(0.84, 0.92, 1.10).mul(env).mul(camFade).mul(uRainStrength).mul(0.54);
  })();
  splashMat.opacityNode = Fn(() => {
    const life = fract(uTime.div(0.45).add(splashSeedNode.z));
    const env = smoothstep(float(0.0), float(0.12), life).mul(float(1.0).sub(smoothstep(float(0.32), float(1.0), life)));
    const camFade = smoothstep(float(1.8), float(4.6), length(positionWorld.sub(cameraPosition)));
    return env.mul(camFade).mul(uRainStrength).mul(0.52);
  })();

  const splashMesh = new THREE.InstancedMesh(splashGeo, splashMat, SPLASH_COUNT);
  splashMesh.frustumCulled = false;
  splashMesh.visible = false;
  splashMesh.renderOrder = 3;
  for (let i = 0; i < SPLASH_COUNT; i++) {
    splashMesh.setMatrixAt(i, identMat);
  }
  splashMesh.instanceMatrix.needsUpdate = true;
  root.add(splashMesh);

  let currentRainStrength = 0.0;
  let currentDistrictIndex: 0 | 1 | 2 | 3 = 0;
  let gameplayMode = false;

  // Baseline Cinema highlight colors vs Game-mode highlight-capped colors (~0.76 ceiling to prevent specular/bloom clipping!)
  const cinemaCreamTrim = new THREE.Color('#F3E8D4');
  const gameCreamTrim = new THREE.Color('#CEC3AF');
  const cinemaStoneTrim = new THREE.Color('#D8CEBF');
  const gameStoneTrim = new THREE.Color('#BEB4A5');
  const cinemaTableCloth = new THREE.Color('#FAF4E6');
  const gameTableCloth = new THREE.Color('#CDC6B6');
  const cinemaCup = new THREE.Color('#FFFFFF');
  const gameCup = new THREE.Color('#CECECA');

  function syncOverheadGarlandVisibility(): void {
    const showGarlands = !gameplayMode || currentDistrictIndex === 0;
    for (let i = 0; i < overheadGarlands.length; i++) {
      overheadGarlands[i].visible = showGarlands;
    }
  }

  function setGameplayMode(isGame: boolean): void {
    if (gameplayMode === isGame) return;
    gameplayMode = isGame;
    uGameFx.value = isGame ? 1.0 : 0.0;
    pigeonRoot.visible = !isGame;
    assets.creamTrimMat.color.copy(isGame ? gameCreamTrim : cinemaCreamTrim);
    assets.stoneTrimMat.color.copy(isGame ? gameStoneTrim : cinemaStoneTrim);
    assets.tableClothMat.color.copy(isGame ? gameTableCloth : cinemaTableCloth);
    assets.cupMat.color.copy(isGame ? gameCup : cinemaCup);
    syncOverheadGarlandVisibility();
  }

  function setTheme(theme: LevelThemeConfig): void {
    const [sx, sy, sz] = theme.skyTint;
    uSkyTint.value.set(sx, sy, sz);

    // Twinkling stars emerge smoothly as sky darkens into twilight & carnival night
    const skyLuma = sx * 0.2126 + sy * 0.7152 + sz * 0.0722;
    const night = Math.max(0, Math.min(1, (0.76 - skyLuma) / 0.44));
    uSkyNight.value = night * night * (3 - 2 * night);

    uSkylineTint.value.set(
      Math.max(0.18, sx * 0.92 + 0.08),
      Math.max(0.20, sy * 0.92 + 0.08),
      Math.max(0.28, sz * 0.92 + 0.08)
    );
    fogScratchColor.set(theme.fogColor);
    uHorizonMistTint.value.set(fogScratchColor.r, fogScratchColor.g, fogScratchColor.b);

    uSunBeamTint.value.set(theme.sunBeamTint[0], theme.sunBeamTint[1], theme.sunBeamTint[2]);
    // Fade harsh daylight shafts during heavy rain and soften to delicate moonlight beams at night
    const rainFade = 1.0 - Math.max(0, Math.min(1, theme.rainStrength)) * 0.78;
    const nightFade = 1.0 - uSkyNight.value * 0.68;
    uSunBeamStrength.value = Math.max(0.12, rainFade * nightFade);
    sunbeamGroup.visible = uSunBeamStrength.value > 0.08;

    uCobbleWetness.value = Math.max(0, Math.min(1, theme.cobbleWetness));

    // Per-district foliage & vine rim lighting + sun direction (eliminates orange-frosted foliage in Stage 3 & 4!)
    if (theme.rimTint) {
      uRimTint.value.set(theme.rimTint[0], theme.rimTint[1], theme.rimTint[2]);
    } else {
      uRimTint.value.set(1.0, 0.82, 0.52);
    }
    uRimStrength.value = typeof theme.rimStrength === 'number' ? Math.max(0, Math.min(1.5, theme.rimStrength)) : 1.0;
    if (theme.sunDirection) {
      uSunDir.value.set(theme.sunDirection[0], theme.sunDirection[1], theme.sunDirection[2]);
    } else {
      uSunDir.value.copy(SUN_DIRECTION);
    }

    const nextDistrict = theme.districtIndex ?? 0;
    if (nextDistrict !== currentDistrictIndex) {
      currentDistrictIndex = nextDistrict;
      syncOverheadGarlandVisibility();
    }

    // Scale glowing practicals so sunset, rainy twilight & carnival night glow warmly like a Pixar film!
    const lb = Math.max(0.5, theme.lanternBoost);
    assets.lampGlowMat.emissiveIntensity = 1.15 * lb;
    assets.wallLanternGlowMat.emissiveIntensity = 2.10 * lb;
    const shopGlow = 0.32 * (1.0 + (lb - 1.0) * 0.62);
    assets.shopWindowMats['CAFÉ'].emissiveIntensity = shopGlow;
    assets.shopWindowMats['BAKERY'].emissiveIntensity = shopGlow;
    assets.shopWindowMats['FLOWERS'].emissiveIntensity = shopGlow;

    currentRainStrength = Math.max(0, Math.min(1, theme.rainStrength));
    uRainStrength.value = currentRainStrength;
    rainMesh.visible = currentRainStrength > 0.05;
    splashMesh.visible = currentRainStrength > 0.1;
  }

  const dummyObj = new THREE.Object3D();
  let lastCenterTileIdx = Number.NaN;
  let lastBeamSnapZ = Number.NaN;

  function update(t: number, focusZ: number, renderer?: THREE.WebGPURenderer, camPos?: THREE.Vector3): void {
    uTime.value = t;
    uFocusZ.value = focusZ;
    skyDome.position.set(0, 0, focusZ);
    distantSkyline.position.set(0, 0, focusZ);

    // 1. Recycle street tiles & refresh 8 real nearby streetlamp world positions ONLY when centerTileIdx changes!
    const centerTileIdx = Math.floor(focusZ / TILE_LENGTH);
    if (centerTileIdx !== lastCenterTileIdx) {
      lastCenterTileIdx = centerTileIdx;
      for (let offset = -4; offset <= 6; offset++) {
        const worldTileIdx = centerTileIdx + offset;
        const poolIdx = ((worldTileIdx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
        tiles[poolIdx].position.z = worldTileIdx * TILE_LENGTH;
      }
      // Populate exact world lantern-glass coordinates (y = 0.13 + 4.02 = 4.15) for tiles c..c+3!
      const lampOffsetX = ROAD_HALF_WIDTH + 0.88;
      let li = 0;
      for (let off = 0; off < 4; off++) {
        const worldTileIdx = centerTileIdx + off;
        const poolIdx = ((worldTileIdx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
        const lampSide = poolIdx % 2 === 0 ? 1 : -1;
        const tileZ = worldTileIdx * TILE_LENGTH;
        uLampPositions[li++].value.set(lampSide * lampOffsetX, 4.15, tileZ - 3.5);
        uLampPositions[li++].value.set(-lampSide * lampOffsetX, 4.15, tileZ + 5.5);
      }
    }

    // 2. Keep sunbeams anchored on exact TILE_LENGTH (18m) cadence & cull shafts beyond 46m from focusZ!
    const beamSnapZ = centerTileIdx * TILE_LENGTH;
    if (beamSnapZ !== lastBeamSnapZ) {
      lastBeamSnapZ = beamSnapZ;
      sunbeamGroup.position.z = beamSnapZ;
    }
    if (sunbeamGroup.visible) {
      for (let i = 0; i < beamMeshes.length; i++) {
        const bm = beamMeshes[i];
        bm.visible = Math.abs(beamSnapZ + bm.position.z - focusZ) <= 46.0;
      }
    }

    // 3. Update Cinema-only animated street pigeons (skipped completely in Game Mode!)
    if (!gameplayMode) {
      for (const p of pigeons) {
        const ft = t - p.takeoffTime;
        if (ft <= 0) {
          // Perched & charmingly pecking/strutting on the cobblestones
          const peck = Math.max(0, Math.sin(t * 3.8 + p.phase) - 0.55) * 2.2;
          const step = Math.sin(t * 2.2 + p.phase) * 0.08;
          p.group.position.set(p.startX + Math.sin(p.startYaw) * step, 0.0, p.startZ + Math.cos(p.startYaw) * step);
          p.group.rotation.set(0, p.startYaw + Math.sin(t * 0.8 + p.phase) * 0.25, 0);
          p.head.rotation.x = peck * 0.65;
          // Wings neatly folded tight against body
          p.leftWing.rotation.set(0, -0.15, -1.25);
          p.rightWing.rotation.set(0, 0.15, 1.25);
          p.group.visible = true;
        } else {
          // Spiraling upward takeoff flight across the sunlit street!
          const easeLift = smoothstepJS(0, 0.35, ft);
          const arcX = p.startX + p.flyDirX * ft + Math.sin(ft * 2.4 + p.phase) * 0.65 * easeLift;
          const arcY = 0.05 + p.climbRate * Math.pow(ft, 1.08) + 0.35 * Math.sin(ft * 3.1 + p.phase);
          const arcZ = p.startZ + p.flySpeedZ * ft;

          // Instantaneous velocity heading for natural banking
          const vx = p.flyDirX + Math.cos(ft * 2.4 + p.phase) * 0.65 * 2.4 * easeLift;
          const vz = p.flySpeedZ;
          const yaw = Math.atan2(vx, vz);
          const bank = -Math.atan2(vx, vz) * 0.45;
          const pitch = -Math.min(0.45, 0.35 * easeLift);

          p.group.position.set(arcX, arcY, arcZ);
          p.group.rotation.set(pitch, yaw, bank);
          p.head.rotation.x = -0.15;

          // Brisk rhythmic wing flapping!
          const flap = Math.sin(ft * p.flapFreq * Math.PI * 2 + p.phase);
          p.leftWing.rotation.set(0.12 * flap, 0, 0.18 + 0.82 * flap);
          p.rightWing.rotation.set(0.12 * flap, 0, -0.18 - 0.82 * flap);
          p.group.visible = arcY < 26;
        }
      }
    }

    // 4. Dispatch WebGPU compute shader for 900 deterministic golden dust motes (WebGL2 computes statelessly in vertex!)
    if (dustComputeNode && renderer) {
      renderer.compute(dustComputeNode);
    }

    // 5. Deterministic blowing sunlit leaves drifting gracefully low across the road (never photobombing lens!)
    const leafSpanZ = 42.0;
    const leafSpanX = 9.0;
    for (let i = 0; i < LEAF_COUNT; i++) {
      const lp = leafParams[i];
      let x = lp.x0 + lp.vx * t + Math.sin(t * lp.freq + lp.phase) * 0.45;
      x = (((x + leafSpanX * 0.5) % leafSpanX) + leafSpanX) % leafSpanX - leafSpanX * 0.5;
      const y = Math.max(0.08, Math.min(1.85, lp.y0 * 0.72 + Math.sin(t * lp.freq * 0.85 + lp.phase) * 0.45));
      let z = lp.z0 + lp.vz * t + Math.cos(t * lp.freq * 0.7 + lp.phase) * 0.55;
      z = (((z - (focusZ - 18)) % leafSpanZ) + leafSpanZ) % leafSpanZ + (focusZ - 18);

      // Gently push leaves clear of the front-tracking camera zone (z in [focusZ+1.6, focusZ+3.8]) so none hit lens!
      const nearFrontCam = Math.abs(z - (focusZ + 2.6)) < 1.15 && Math.abs(x) < 1.65;
      if (nearFrontCam) {
        x += x >= 0 ? 1.8 : -1.8;
      }

      // In Game Mode, smoothly fade out leaves approaching the chase camera lens (1.8m..3.2m); Cinema untouched!
      let leafScale = lp.scale;
      if (gameplayMode && camPos) {
        const distToCam = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z);
        leafScale *= smoothstepJS(1.8, 3.2, distToCam);
      }

      dummyObj.position.set(x, y, z);
      dummyObj.rotation.set(
        t * lp.spinX + lp.phase,
        t * lp.spinY + lp.phase * 0.7,
        Math.sin(t * 3.0 + lp.phase) * 0.9
      );
      dummyObj.scale.setScalar(leafScale);
      dummyObj.updateMatrix();
      leavesMesh.setMatrixAt(i, dummyObj.matrix);
    }
    leavesMesh.instanceMatrix.needsUpdate = true;
  }

  return {
    root,
    update,
    setTheme,
    setGameplayMode,
    ready: textures.ready,
    dustCount: MOTE_COUNT,
    usesGpuComputeDust: Boolean(dustComputeNode)
  };
}
