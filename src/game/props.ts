import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  atan,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  instancedBufferAttribute,
  length,
  max,
  mix,
  modelWorldMatrix,
  normalLocal,
  normalWorld,
  normalize,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4
} from 'three/tsl';
import { getHeroTextures } from '../heroTextures.ts';
import { SeededRNG, clamp as clampJS, hashInt, smoothstep as smoothstepJS } from '../rng.ts';
import { SUN_DIRECTION } from '../street.ts';
import { POOL_BUDGETS } from './budgets.ts';
import type {
  CollectibleItem,
  GameEvent,
  GamePhase,
  GameSnapshot,
  LevelThemeConfig,
  ObstacleItem,
  PigeonFlockItem
} from './types.ts';

export interface GameWorldProps {
  root: THREE.Group;
  sync(snapshot: GameSnapshot, dt: number): void;
  dispose(): void;
}

// --- Pool Capacities (imported from centralized ./budgets.ts; zero per-frame allocations) ---
const APPLE_POOL_SIZE = POOL_BUDGETS.APPLES;
const CROISSANT_POOL_SIZE = POOL_BUDGETS.CROISSANTS;
const CRATE_POOL_SIZE = POOL_BUDGETS.CRATES;
const BARREL_POOL_SIZE = POOL_BUDGETS.BARRELS;
const SIGN_POOL_SIZE = POOL_BUDGETS.SIGNS;
const PUDDLE_POOL_SIZE = POOL_BUDGETS.PUDDLES;
const RAMP_POOL_SIZE = POOL_BUDGETS.RAMPS;
const SPRING_POOL_SIZE = POOL_BUDGETS.SPRINGS;
const BRIDGE_POOL_SIZE = POOL_BUDGETS.BRIDGES;
const BOOST_PAD_POOL_SIZE = POOL_BUDGETS.BOOST_PADS;
const RING_POOL_SIZE = POOL_BUDGETS.RINGS;
const CART_POOL_SIZE = POOL_BUDGETS.CARTS;
const PIGEON_FLOCK_POOL_SIZE = POOL_BUDGETS.PIGEON_FLOCKS;
const PIGEONS_PER_FLOCK = 3;
const MAX_PIGEON_INSTANCES = PIGEON_FLOCK_POOL_SIZE * PIGEONS_PER_FLOCK;

const SPARKLE_GOLD_POOL_SIZE = 96;
const SPARKLE_RUBY_POOL_SIZE = 32;
const SPARKLE_WHITE_POOL_SIZE = 56;
const SMOKE_SPRITE_POOL_SIZE = 88;
const WATER_DROP_POOL_SIZE = 96;
const FEATHER_POOL_SIZE = 32;
const SPARKLE_AQUA_POOL_SIZE = 56;
const SPARKLE_EMERALD_POOL_SIZE = 32;
const PETAL_POOL_SIZE = 48;

// --- Road Crown Geometry (matches src/street.ts & src/game/types.ts exactly!) ---
const ROAD_HALF_WIDTH = 2.95;

function roadSurfaceY(x: number): number {
  const u = clampJS(x / ROAD_HALF_WIDTH, -1, 1);
  return -0.025 * u * u;
}

function roadCrownSlopeZ(x: number): number {
  const cx = clampJS(x, -ROAD_HALF_WIDTH, ROAD_HALF_WIDTH);
  return (-0.05 * cx) / (ROAD_HALF_WIDTH * ROAD_HALF_WIDTH);
}

// --- Canonical Base Dimensions for Dynamic Hitbox Scaling ---
const CRATE_BASE_RX = 0.40;
const CRATE_BASE_RZ = 0.36;
const CRATE_BASE_H = 0.56;

const BARREL_BASE_R = 0.34;
const BARREL_BASE_H = 0.72;

const SIGN_BASE_RX = 0.34;
const SIGN_BASE_RZ = 0.26;
const SIGN_BASE_H = 0.88;

const PUDDLE_BASE_RX = 0.85;
const PUDDLE_BASE_RZ = 0.95;

const SUN_DIR_NODE = vec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z);
const createTimeUniform = () => uniform(0.0);
type TimeUniform = ReturnType<typeof createTimeUniform>;

// --- Resource Ownership Registry (clean teardown without disposing shared hero singleton textures) ---
interface OwnedResources {
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
  textures: THREE.Texture[];
  instancedMeshes: THREE.InstancedMesh[];
}

function trackGeo<T extends THREE.BufferGeometry>(own: OwnedResources, geo: T): T {
  own.geometries.push(geo);
  return geo;
}

function trackMat<T extends THREE.Material>(own: OwnedResources, mat: T): T {
  own.materials.push(mat);
  return mat;
}

function trackTex<T extends THREE.Texture>(own: OwnedResources, tex: T): T {
  own.textures.push(tex);
  return tex;
}

function trackInst(own: OwnedResources, inst: THREE.InstancedMesh): THREE.InstancedMesh {
  own.instancedMeshes.push(inst);
  return inst;
}

interface StaticGeoPart {
  geo: THREE.BufferGeometry;
  pos?: [number, number, number];
  rot?: [number, number, number];
  scale?: [number, number, number];
}

interface ColoredGeoPart extends StaticGeoPart {
  color: string;
}

/**
 * Pure Three.js r187 init-time static geometry baker (zero addons imports).
 * Transforms each part into local prop space, merges position/normal/uv into one BufferGeometry,
 * and disposes all temporary buffers so pooled props use minimal draw calls & GPU memory.
 */
function bakeStaticParts(parts: StaticGeoPart[]): THREE.BufferGeometry {
  const expanded: THREE.BufferGeometry[] = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const posV = new THREE.Vector3();
  const scaleV = new THREE.Vector3(1, 1, 1);

  let totalVerts = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.pos || part.rot || part.scale) {
      posV.set(part.pos ? part.pos[0] : 0, part.pos ? part.pos[1] : 0, part.pos ? part.pos[2] : 0);
      euler.set(part.rot ? part.rot[0] : 0, part.rot ? part.rot[1] : 0, part.rot ? part.rot[2] : 0);
      scaleV.set(
        part.scale ? part.scale[0] : 1,
        part.scale ? part.scale[1] : 1,
        part.scale ? part.scale[2] : 1
      );
      quat.setFromEuler(euler);
      mat4.compose(posV, quat, scaleV);
      g.applyMatrix4(mat4);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    totalVerts += g.attributes.position.count;
    expanded.push(g);
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);

  let vOff = 0;
  for (let i = 0; i < expanded.length; i++) {
    const g = expanded[i];
    const pAttr = g.attributes.position as THREE.BufferAttribute;
    const nAttr = g.attributes.normal as THREE.BufferAttribute;
    const uAttr = g.attributes.uv as THREE.BufferAttribute | undefined;
    const count = pAttr.count;

    for (let k = 0; k < count; k++) {
      const i3 = (vOff + k) * 3;
      const i2 = (vOff + k) * 2;
      outPos[i3] = pAttr.getX(k);
      outPos[i3 + 1] = pAttr.getY(k);
      outPos[i3 + 2] = pAttr.getZ(k);
      outNorm[i3] = nAttr.getX(k);
      outNorm[i3 + 1] = nAttr.getY(k);
      outNorm[i3 + 2] = nAttr.getZ(k);
      if (uAttr) {
        outUv[i2] = uAttr.getX(k);
        outUv[i2 + 1] = uAttr.getY(k);
      }
    }
    vOff += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Init-time static geometry baker with linear vertex colors so multi-part props
 * (articulated pigeons, floral blossoms, bridge bunting swags) merge into single draw calls.
 */
function bakeColoredParts(parts: ColoredGeoPart[]): THREE.BufferGeometry {
  const expanded: Array<{ geo: THREE.BufferGeometry; r: number; g: number; b: number }> = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const posV = new THREE.Vector3();
  const scaleV = new THREE.Vector3(1, 1, 1);
  const col = new THREE.Color();

  let totalVerts = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.pos || part.rot || part.scale) {
      posV.set(part.pos ? part.pos[0] : 0, part.pos ? part.pos[1] : 0, part.pos ? part.pos[2] : 0);
      euler.set(part.rot ? part.rot[0] : 0, part.rot ? part.rot[1] : 0, part.rot ? part.rot[2] : 0);
      scaleV.set(
        part.scale ? part.scale[0] : 1,
        part.scale ? part.scale[1] : 1,
        part.scale ? part.scale[2] : 1
      );
      quat.setFromEuler(euler);
      mat4.compose(posV, quat, scaleV);
      g.applyMatrix4(mat4);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    col.set(part.color);
    totalVerts += g.attributes.position.count;
    expanded.push({ geo: g, r: col.r, g: col.g, b: col.b });
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = new Float32Array(totalVerts * 3);

  let vOff = 0;
  for (let i = 0; i < expanded.length; i++) {
    const entry = expanded[i];
    const g = entry.geo;
    const pAttr = g.attributes.position as THREE.BufferAttribute;
    const nAttr = g.attributes.normal as THREE.BufferAttribute;
    const uAttr = g.attributes.uv as THREE.BufferAttribute | undefined;
    const count = pAttr.count;

    for (let k = 0; k < count; k++) {
      const i3 = (vOff + k) * 3;
      const i2 = (vOff + k) * 2;
      outPos[i3] = pAttr.getX(k);
      outPos[i3 + 1] = pAttr.getY(k);
      outPos[i3 + 2] = pAttr.getZ(k);
      outNorm[i3] = nAttr.getX(k);
      outNorm[i3 + 1] = nAttr.getY(k);
      outNorm[i3 + 2] = nAttr.getZ(k);
      outCol[i3] = entry.r;
      outCol[i3 + 1] = entry.g;
      outCol[i3 + 2] = entry.b;
      if (uAttr) {
        outUv[i2] = uAttr.getX(k);
        outUv[i2 + 1] = uAttr.getY(k);
      }
    }
    vOff += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

// ============================================================================
// PROCEDURAL PIXAR GEOMETRIES
// ============================================================================

/** Dimpled Pixar orchard apple geometry (hero collectible scale ~0.34m diameter). */
function createOrchardAppleGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.165, 20, 14);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const horiz = Math.hypot(x, z);
    const h2 = horiz * horiz;
    const dimpleTop = y > 0 ? -0.046 * Math.exp(-h2 / 0.0052) : 0;
    const dimpleBot = y < 0 ? 0.028 * Math.exp(-h2 / 0.0058) : 0;
    const taper = 1.0 + 0.085 * (y / 0.165);
    pos.setXYZ(i, x * taper * 1.04, y * 0.96 + dimpleTop + dimpleBot, z * taper * 1.04);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Perky curved orchard apple leaf geometry, pre-baked into apple local space for single-matrix instancing. */
function createAppleLeafGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.056, 10, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) * 1.6;
    const y = pos.getY(i) * 0.18;
    const z = pos.getZ(i) * 0.72;
    const bendY = y + x * x * 1.65 + Math.abs(z) * 0.18;
    pos.setXYZ(i, x, bendY, z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const baked = bakeStaticParts([
    { geo, pos: [0.068, 0.178, 0.018], rot: [0.24, 0.35, 0.34] }
  ]);
  geo.dispose();
  return baked;
}

/** Pre-transformed apple stem geometry matching apple local space for single-matrix instancing. */
function createAppleStemGeometry(): THREE.BufferGeometry {
  const tmp = new THREE.CylinderGeometry(0.008, 0.011, 0.088, 6);
  const baked = bakeStaticParts([
    { geo: tmp, pos: [0.008, 0.16, 0], rot: [0, 0, -0.22] }
  ]);
  tmp.dispose();
  return baked;
}

/** Sculpted curved golden-butter French croissant geometry with 7 laminated pastry folds. */
function createCroissantGeometry(): THREE.BufferGeometry {
  const segU = 42;
  const segV = 14;
  const arcSpan = 2.38;
  const arcRadius = 0.195;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segU; iu++) {
    const u = iu / segU;
    const ang = (u - 0.5) * arcSpan;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);

    const sinU = Math.sin(u * Math.PI);
    const baseR = 0.012 + 0.088 * Math.pow(Math.max(0, sinU), 0.74);
    const foldWave = Math.pow(Math.abs(Math.sin(u * 7.0 * Math.PI)), 0.62);
    const rTube = baseR * (0.86 + 0.19 * foldWave);

    const cx = sa * arcRadius;
    const cy = 0.022 * sinU;
    const cz = (ca - 0.76) * arcRadius;

    const radX = sa;
    const radZ = ca;

    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      const phi = v * Math.PI * 2;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);

      const ry = sp >= 0 ? rTube * 0.92 : rTube * 0.66;
      const rx = rTube * 1.05;

      const px = cx + radX * cp * rx;
      const py = cy + sp * ry;
      const pz = cz + radZ * cp * rx;

      positions.push(px, py, pz);
      uvs.push(u, v);
    }
  }

  const stride = segV + 1;
  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * stride + iv;
      const b = (iu + 1) * stride + iv;
      const c = (iu + 1) * stride + (iv + 1);
      const d = iu * stride + (iv + 1);
      indices.push(a, b, c, a, c, d);
    }
  }

  const cap0Idx = positions.length / 3;
  const ang0 = -0.5 * arcSpan;
  positions.push(Math.sin(ang0) * arcRadius, 0, (Math.cos(ang0) - 0.76) * arcRadius);
  uvs.push(0, 0.5);
  for (let iv = 0; iv < segV; iv++) {
    indices.push(cap0Idx, iv + 1, iv);
  }

  const cap1Idx = positions.length / 3;
  const ang1 = 0.5 * arcSpan;
  const lastRing = segU * stride;
  positions.push(Math.sin(ang1) * arcRadius, 0, (Math.cos(ang1) - 0.76) * arcRadius);
  uvs.push(1, 0.5);
  for (let iv = 0; iv < segV; iv++) {
    indices.push(cap1Idx, lastRing + iv, lastRing + iv + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Crisp 3D 4-point diamond star prism for orbiting croissant sparkles & golden VFX bursts. */
function createSparkleStarGeometry(radiusXZ = 0.055, halfHeight = 0.085): THREE.BufferGeometry {
  const pts = 8;
  const positions: number[] = [];
  const indices: number[] = [];

  positions.push(0, halfHeight, 0);
  positions.push(0, -halfHeight, 0);

  for (let i = 0; i < pts; i++) {
    const a = (i / pts) * Math.PI * 2;
    const r = i % 2 === 0 ? radiusXZ : radiusXZ * 0.34;
    positions.push(Math.cos(a) * r, 0, Math.sin(a) * r);
  }

  for (let i = 0; i < pts; i++) {
    const curr = 2 + i;
    const next = 2 + ((i + 1) % pts);
    indices.push(0, next, curr);
    indices.push(1, curr, next);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted curved Parisian rose/gold petal geometry for Flow state & celebration trails. */
function createFlowerPetalGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.072, 0.096, 3, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / 0.036; // -1..1
    const ny = y / 0.048; // -1 (stem) .. +1 (rounded petal tip)
    // Heart-like rounded rose petal width profile (narrow base, lush upper cheeks)
    const widthProfile =
      ny < 0
        ? Math.pow(Math.max(0.05, 1.0 + ny), 0.55)
        : Math.pow(Math.max(0.0, 1.0 - ny * ny * 0.85), 0.45);
    const cupZ = (nx * nx) * 0.014 - (ny * ny) * 0.016 + 0.008 * Math.sin(ny * 1.8);
    pos.setXYZ(i, x * widthProfile, y, cupZ);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Flat botanical lanceolate laurel leaf card (replaces squashed spheres on Trick Hoop!). */
function createLaurelLeafCardGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.095, 0.22, 2, 4);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const ny = y / 0.11; // -1 (base) .. +1 (pointed tip)
    // Crisp botanical lanceolate taper: pointed tip & neat base
    const widthProfile = Math.pow(Math.max(0.0, 1.0 - ny * ny), 0.72) * (0.94 - 0.14 * ny);
    // Subtle natural midrib V-fold & graceful outward arch
    const vFold = Math.abs(x) * 0.24;
    const arch = -0.022 * ny * ny;
    pos.setXYZ(i, x * widthProfile, y + 0.11, arch + vFold);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted bulged European oak wine barrel geometry with recessed chime heads. */
function createWineBarrelGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 0.022),
    new THREE.Vector2(0.258, 0.022),
    new THREE.Vector2(0.264, 0.0),
    new THREE.Vector2(0.278, 0.0),
    new THREE.Vector2(0.302, 0.10),
    new THREE.Vector2(0.332, 0.22),
    new THREE.Vector2(0.346, 0.36),
    new THREE.Vector2(0.332, 0.50),
    new THREE.Vector2(0.302, 0.62),
    new THREE.Vector2(0.278, 0.72),
    new THREE.Vector2(0.264, 0.72),
    new THREE.Vector2(0.258, 0.688),
    new THREE.Vector2(0.0, 0.688)
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.computeVertexNormals();
  return geo;
}

/** Organic irregular morning puddle disc geometry with polar-aligned normalized shoreline UVs. */
function createPuddleGeometry(): THREE.BufferGeometry {
  const rings = 7;
  const segs = 44;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  positions.push(0, 0, 0);
  uvs.push(0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const rn = r / rings;
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const organic =
        1.0 +
        0.13 * Math.sin(a * 2.0 + 0.55) +
        0.095 * Math.cos(a * 3.0 - 0.85) +
        0.055 * Math.sin(a * 5.0 + 1.25) +
        0.025 * Math.cos(a * 7.0 - 0.3);
      const px = ca * rn * organic * PUDDLE_BASE_RX;
      const pz = sa * rn * organic * PUDDLE_BASE_RZ;
      positions.push(px, 0, pz);
      uvs.push(0.5 + 0.5 * rn * ca, 0.5 + 0.5 * rn * sa);
    }
  }

  for (let s = 0; s < segs; s++) {
    const next = (s + 1) % segs;
    indices.push(0, 1 + next, 1 + s);
  }
  for (let r = 0; r < rings - 1; r++) {
    const ring0 = 1 + r * segs;
    const ring1 = 1 + (r + 1) * segs;
    for (let s = 0; s < segs; s++) {
      const next = (s + 1) % segs;
      const a = ring0 + s;
      const b = ring0 + next;
      const c = ring1 + next;
      const d = ring1 + s;
      indices.push(a, b, c, a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Tapered swept pigeon wing airfoil geometry (shared across all 48 instanced pigeons!). */
function createPigeonWingGeometry(side: 1 | -1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.055);
  shape.quadraticCurveTo(0.145, 0.070, 0.295, 0.014);
  shape.quadraticCurveTo(0.325, -0.026, 0.242, -0.068);
  shape.quadraticCurveTo(0.112, -0.082, 0, -0.055);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.013,
    bevelEnabled: true,
    bevelSize: 0.004,
    bevelThickness: 0.004,
    bevelSegments: 1
  });
  geo.rotateX(Math.PI * 0.5);
  if (side === -1) {
    geo.scale(-1, 1, 1);
    const idx = geo.index;
    if (idx) {
      for (let i = 0; i < idx.count; i += 3) {
        const tmp = idx.getX(i + 1);
        idx.setX(i + 1, idx.getX(i + 2));
        idx.setX(i + 2, tmp);
      }
      idx.needsUpdate = true;
    } else {
      const pos = geo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i += 3) {
        const x1 = pos.getX(i + 1);
        const y1 = pos.getY(i + 1);
        const z1 = pos.getZ(i + 1);
        pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
        pos.setXYZ(i + 2, x1, y1, z1);
      }
      pos.needsUpdate = true;
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted pearlescent drifting pigeon feather geometry. */
function createFeatherGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(0.055, 0.155, 2, 5);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const ny = y / 0.0775;
    const widthProfile = Math.pow(Math.max(0, 1.0 - ny * ny), 0.62) * (0.85 + 0.15 * ny);
    const curveZ = -0.018 * (ny * ny) + 0.008 * Math.sin(ny * 2.4);
    const cupZ = Math.abs(x) * 0.22;
    pos.setXYZ(i, x * widthProfile, y, curveZ + cupZ);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted teardrop sparkling water droplet geometry. */
function createWaterDropGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.040, 8, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = y / 0.040;
    const pinch = ny > 0 ? 1.0 - 0.58 * ny : 1.0 + 0.12 * ny;
    pos.setXYZ(i, x * pinch, y * 1.48, z * pinch);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// PROCEDURAL CHALKBOARD & FINISH BANNER TEXTURES (NO brands/logos!)
// ============================================================================

function createBistroChalkboardTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 576;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const bg = ctx.createRadialGradient(256, 280, 40, 256, 288, 360);
  bg.addColorStop(0, '#2B3338');
  bg.addColorStop(0.65, '#1E2428');
  bg.addColorStop(1, '#161B1E');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 576);

  const rng = new SeededRNG(42424);
  for (let i = 0; i < 42; i++) {
    const cx = rng.range(40, 472);
    const cy = rng.range(40, 536);
    const cr = rng.range(24, 90);
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    gr.addColorStop(0, 'rgba(240, 234, 220, 0.035)');
    gr.addColorStop(1, 'rgba(240, 234, 220, 0.0)');
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = 'rgba(246, 236, 212, 0.84)';
  ctx.lineWidth = 6;
  ctx.strokeRect(26, 26, 460, 524);
  ctx.strokeStyle = 'rgba(244, 198, 102, 0.65)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(38, 38, 436, 500);

  ctx.fillStyle = '#F4C666';
  for (const [dx, dy] of [
    [54, 54],
    [458, 54],
    [54, 522],
    [458, 522]
  ]) {
    ctx.beginPath();
    ctx.arc(dx, dy, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  ctx.translate(256, 215);

  ctx.strokeStyle = 'rgba(255, 244, 222, 0.85)';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  for (const [sx, h, amp] of [
    [-42, 68, 12],
    [0, 82, 14],
    [42, 64, 11]
  ]) {
    ctx.beginPath();
    ctx.moveTo(sx, -56);
    ctx.bezierCurveTo(sx - amp, -56 - h * 0.35, sx + amp, -56 - h * 0.7, sx - amp * 0.3, -56 - h);
    ctx.stroke();
  }

  ctx.strokeStyle = '#F7EEDB';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(76, 8, 28, -Math.PI * 0.45, Math.PI * 0.48);
  ctx.stroke();

  ctx.fillStyle = '#F7EEDB';
  ctx.beginPath();
  ctx.moveTo(-76, -34);
  ctx.lineTo(76, -34);
  ctx.quadraticCurveTo(72, 54, 40, 64);
  ctx.lineTo(-40, 64);
  ctx.quadraticCurveTo(-72, 54, -76, -34);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#D97248';
  ctx.fillRect(-66, 2, 132, 16);

  ctx.fillStyle = '#4A2B18';
  ctx.beginPath();
  ctx.ellipse(0, -34, 72, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#FFF5E0';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#E8DCC4';
  ctx.beginPath();
  ctx.ellipse(0, 72, 108, 16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#F9F2E2';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = 'rgba(244, 198, 102, 0.85)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(88, 326);
  ctx.lineTo(224, 326);
  ctx.moveTo(288, 326);
  ctx.lineTo(424, 326);
  ctx.stroke();

  ctx.fillStyle = '#FFD772';
  ctx.beginPath();
  ctx.moveTo(256, 308);
  ctx.lineTo(263, 321);
  ctx.lineTo(276, 326);
  ctx.lineTo(263, 331);
  ctx.lineTo(256, 344);
  ctx.lineTo(249, 331);
  ctx.lineTo(236, 326);
  ctx.lineTo(249, 321);
  ctx.closePath();
  ctx.fill();

  ctx.save();
  ctx.translate(256, 434);

  ctx.fillStyle = '#F2B84B';
  ctx.strokeStyle = '#FFF0C2';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-112, 26);
  ctx.quadraticCurveTo(-76, -64, 0, -68);
  ctx.quadraticCurveTo(76, -64, 112, 26);
  ctx.quadraticCurveTo(96, 48, 72, 30);
  ctx.quadraticCurveTo(44, -6, 0, -8);
  ctx.quadraticCurveTo(-44, -6, -72, 30);
  ctx.quadraticCurveTo(-96, 48, -112, 26);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#A85C1C';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  for (const [xTop, yTop, xBot, yBot] of [
    [-58, -32, -48, 12],
    [-22, -62, -18, -6],
    [22, -62, 18, -6],
    [58, -32, 48, 12]
  ]) {
    ctx.beginPath();
    ctx.moveTo(xTop, yTop);
    ctx.quadraticCurveTo((xTop + xBot) * 0.5, (yTop + yBot) * 0.5 - 6, xBot, yBot);
    ctx.stroke();
  }

  ctx.fillStyle = '#FFF2C8';
  for (const [sx, sy, r] of [
    [-130, -24, 5],
    [132, -18, 5],
    [-86, -68, 4],
    [92, -66, 4],
    [0, 56, 4]
  ]) {
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Checkered European Grand Tour finish-line banner (zero brands/logos!). */
function createFinishBannerTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFF6DF';
  ctx.fillRect(0, 0, 1024, 256);

  const sq = 32;
  for (let col = 0; col < 32; col++) {
    for (let row = 0; row < 2; row++) {
      ctx.fillStyle = (col + row) % 2 === 0 ? '#1C222B' : '#FFF6DF';
      ctx.fillRect(col * sq, row * sq, sq, sq);
      ctx.fillRect(col * sq, 256 - (row + 1) * sq, sq, sq);
    }
  }

  ctx.fillStyle = '#8F1D2C';
  ctx.fillRect(0, 64, 1024, 128);
  ctx.fillStyle = '#F2C14E';
  ctx.fillRect(0, 64, 1024, 8);
  ctx.fillRect(0, 184, 1024, 8);

  const drawStar = (cx: number, cy: number, rOut: number, rIn: number) => {
    ctx.fillStyle = '#FFD766';
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI * 0.5;
      const r = i % 2 === 0 ? rOut : rIn;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  };
  drawStar(118, 128, 30, 13);
  drawStar(906, 128, 30, 13);

  ctx.font = '900 84px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#421016';
  ctx.fillText('ARRIVÉE', 516, 134);
  ctx.fillStyle = '#FFF6DF';
  ctx.fillText('ARRIVÉE', 512, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Crisp black/ivory checkered finish-line road strip decal. */
function createFinishRoadStripTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const sq = 32;
  for (let col = 0; col < 16; col++) {
    for (let row = 0; row < 2; row++) {
      ctx.fillStyle = (col + row) % 2 === 0 ? '#1C222B' : '#F8F0DC';
      ctx.fillRect(col * sq, row * sq, sq, sq);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// PURE TSL NODE MATERIALS (WebGPU + WebGL 2 Portable! Emissive <= 0.55 discipline)
// ============================================================================

/** Glossy waxy red orchard apple material (uses positionGeometry.y for exact InstancedMesh shading!). */
function createOrchardAppleMaterial(): THREE.MeshPhysicalNodeMaterial {
  const heroTextures = getHeroTextures();
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF8F2'),
    roughness: 0.14,
    metalness: 0.0,
    clearcoat: 0.96,
    clearcoatRoughness: 0.06,
    sheen: 0.16,
    sheenColor: new THREE.Color('#FF9B7A'),
    sheenRoughness: 0.45
  });

  mat.colorNode = Fn(() => {
    const texCol = texture(heroTextures.appleSkin, uv().mul(vec2(2.0, 1.0))).rgb;
    const topSun = smoothstep(float(-0.14), float(0.15), positionGeometry.y);
    return texCol.mul(mix(vec3(0.92, 0.72, 0.70), vec3(1.20, 1.06, 0.94), topSun));
  })();

  mat.emissiveNode = Fn(() => {
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(normalWorld, viewDir)), float(0.0), float(1.0))), float(2.4));
    return vec3(0.46, 0.11, 0.05).mul(float(0.12).add(fresnel.mul(0.36)));
  })();

  return mat;
}

/** Golden French croissant material (uses positionGeometry.y for InstancedMesh + restrained <= 0.55 emissive). */
function createCroissantMaterial(uTime: TimeUniform): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF5DF'),
    roughness: 0.26,
    metalness: 0.05,
    clearcoat: 0.56,
    clearcoatRoughness: 0.18,
    sheen: 0.28,
    sheenColor: new THREE.Color('#FFE28A'),
    sheenRoughness: 0.40
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const pleat = abs(sin(vUv.x.mul(21.991148)));
    const seam = smoothstep(float(0.0), float(0.32), pleat);
    const flaky = sin(vUv.x.mul(95.0).add(sin(vUv.y.mul(36.0)).mul(1.8))).mul(0.5).add(0.5);
    const topCrown = smoothstep(float(-0.07), float(0.08), positionGeometry.y);

    const creaseCol = vec3(0.62, 0.27, 0.05);
    const goldenCrust = vec3(0.97, 0.68, 0.18);
    const butterGlaze = vec3(1.06, 0.84, 0.36);

    const base = mix(creaseCol, goldenCrust, seam).toVar();
    base.assign(mix(base, butterGlaze, topCrown.mul(0.58).add(flaky.mul(0.14))));
    return base;
  })();

  mat.emissiveNode = Fn(() => {
    const vUv = uv();
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(normalWorld, viewDir)), float(0.0), float(1.0))), float(2.2));
    const ridgeGlow = smoothstep(float(0.25), float(0.95), abs(sin(vUv.x.mul(21.991148))));
    const pulse = float(0.86).add(sin(uTime.mul(4.2).add(positionWorld.z.mul(0.45))).mul(0.14));
    // Calibrated strictly <= 0.54 so croissants gleam warmly without triggering bloom blowout
    return vec3(0.52, 0.35, 0.08).mul(float(0.24).add(fresnel.mul(0.60)).add(ridgeGlow.mul(0.16))).mul(pulse);
  })();

  return mat;
}

/** Grounded instanced collectible halo ring material (uses positionGeometry.xz for exact per-instance radius!). */
function createCollectibleHaloMaterial(
  uTime: TimeUniform,
  innerHex: string,
  outerHex: string
): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });

  const cIn = new THREE.Color(innerHex);
  const cOut = new THREE.Color(outerHex);
  const cInVec = vec3(cIn.r, cIn.g, cIn.b);
  const cOutVec = vec3(cOut.r, cOut.g, cOut.b);

  const computeRing = Fn(() => {
    const r = length(positionGeometry.xz);
    const pulse = float(0.84).add(sin(uTime.mul(4.2).add(positionWorld.z.mul(0.35))).mul(0.16));
    const ringBand = smoothstep(float(0.13), float(0.23), r).mul(smoothstep(float(0.35), float(0.24), r));
    const innerFill = smoothstep(float(0.24), float(0.02), r).mul(0.22);
    const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
    return clamp(ringBand.add(innerFill), float(0.0), float(1.0)).mul(pulse).mul(lensFade);
  });

  mat.colorNode = Fn(() => {
    const r = length(positionGeometry.xz);
    const grad = smoothstep(float(0.14), float(0.32), r);
    return mix(cInVec, cOutVec, grad);
  })();

  mat.opacityNode = computeRing().mul(0.56);
  return mat;
}

/** Procedural TSL slatted oak wood-grain material (optionally with stenciled orchard produce band). */
function createOakCrateMaterial(withStencil: boolean, tintHex = '#D29A58'): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 0.78,
    metalness: 0.0
  });

  const tint = new THREE.Color(tintHex);
  const tintVec = vec3(tint.r, tint.g, tint.b);

  mat.colorNode = Fn(() => {
    const p = positionLocal.toVar();
    const grainWave = sin(p.y.mul(52.0).add(sin(p.x.mul(10.5).add(p.z.mul(9.0))).mul(2.8)))
      .mul(0.5)
      .add(0.5);
    const fineFiber = sin(p.x.mul(14.0).add(p.y.mul(110.0)).add(p.z.mul(14.0))).mul(0.5).add(0.5);
    const plankBand = floor(p.y.mul(6.5).add(0.5));
    const plankTone = fract(sin(plankBand.mul(17.31)).mul(43758.5453));

    const darkOak = tintVec.mul(vec3(0.66, 0.58, 0.50));
    const lightOak = tintVec.mul(vec3(1.12, 1.06, 0.96));
    const col = mix(darkOak, lightOak, grainWave.mul(0.65).add(fineFiber.mul(0.22)).add(plankTone.mul(0.18))).toVar();

    const groundAO = smoothstep(float(0.0), float(0.16), p.y);
    col.mulAssign(float(0.80).add(groundAO.mul(0.22)));

    if (withStencil) {
      const vUv = uv().sub(vec2(0.5, 0.5));
      const outsideCrest = smoothstep(float(0.11), float(0.14), abs(vUv.x));
      const stripe = smoothstep(float(0.07), float(0.025), abs(abs(vUv.y).sub(0.28))).mul(outsideCrest);
      const diamondDist = abs(vUv.x.mul(6.0)).add(abs(vUv.y.mul(1.65)));
      const diamondFill = smoothstep(float(0.62), float(0.52), diamondDist);
      const diamondInner = smoothstep(float(0.32), float(0.24), diamondDist);
      const inkWeather = float(0.76).add(grainWave.mul(0.24));

      const forestInk = vec3(0.14, 0.34, 0.20);
      const crimsonInk = vec3(0.74, 0.22, 0.16);
      const creamInk = vec3(0.96, 0.90, 0.74);

      col.assign(mix(col, forestInk, stripe.mul(0.84).mul(inkWeather)));
      col.assign(mix(col, crimsonInk, diamondFill.mul(0.88).mul(inkWeather)));
      col.assign(mix(col, creamInk, diamondInner.mul(0.86).mul(inkWeather)));
    }

    return col;
  })();

  mat.roughnessNode = Fn(() => {
    const p = positionLocal;
    const grain = sin(p.y.mul(52.0).add(sin(p.x.mul(10.5)).mul(2.8))).mul(0.5).add(0.5);
    return mix(float(0.70), float(0.88), grain);
  })();

  return mat;
}

/** Coopered European oak wine-barrel stave TSL material (16 staves, seams, grain & wine patina). */
function createBarrelStaveMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 0.72,
    metalness: 0.0
  });

  mat.colorNode = Fn(() => {
    const p = positionLocal.toVar();
    const ang = atan(p.z, p.x);
    const staveCoord = ang.div(6.2831853).add(0.5).mul(16.0);
    const staveIdx = floor(staveCoord);
    const staveFrac = fract(staveCoord);

    const staveHash = fract(sin(staveIdx.mul(23.17).add(4.1)).mul(43758.5453));
    const grain = sin(p.x.mul(45.0).add(p.z.mul(45.0)).add(sin(p.y.mul(12.0)).mul(2.6))).mul(0.5).add(0.5);
    const vFiber = sin(ang.mul(64.0).add(p.y.mul(9.0))).mul(0.5).add(0.5);

    const agedOak = vec3(0.48, 0.27, 0.13);
    const warmOak = vec3(0.76, 0.49, 0.24);
    const col = mix(agedOak, warmOak, staveHash.mul(0.52).add(grain.mul(0.32)).add(vFiber.mul(0.16))).toVar();

    const sideMask = smoothstep(float(0.24), float(0.27), length(p.xz));
    const distEdge = abs(staveFrac.sub(0.5)).mul(2.0);
    const seam = smoothstep(float(0.86), float(0.98), distEdge).mul(sideMask);
    col.mulAssign(float(1.0).sub(seam.mul(0.54)));

    const topRimDark = smoothstep(float(0.64), float(0.72), p.y).mul(0.24);
    const botAO = smoothstep(float(0.0), float(0.15), p.y);
    col.mulAssign(float(0.78).add(botAO.mul(0.24)).sub(topRimDark));

    return col;
  })();

  mat.roughnessNode = Fn(() => {
    const p = positionLocal;
    const grain = sin(p.x.mul(45.0).add(p.z.mul(45.0))).mul(0.5).add(0.5);
    return mix(float(0.62), float(0.82), grain);
  })();

  return mat;
}

/** Forged wrought-iron barrel hoop material with brushed patina. */
function createBarrelHoopMaterial(): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#2B3038'),
    roughness: 0.36,
    metalness: 0.88,
    clearcoat: 0.22,
    clearcoatRoughness: 0.32
  });

  mat.colorNode = Fn(() => {
    const p = positionLocal;
    const brush = sin(atan(p.z, p.x).mul(48.0).add(p.y.mul(140.0))).mul(0.5).add(0.5);
    return mix(vec3(0.14, 0.16, 0.19), vec3(0.27, 0.26, 0.25), brush);
  })();

  return mat;
}

/** Sparkling morning puddle material in pure TSL (animated ripples, sky mirror, emissive <= 0.55). */
function createMorningPuddleMaterial(uTime: TimeUniform): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFFFFF'),
    roughness: 0.04,
    metalness: 0.06,
    ior: 1.333,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });

  const computeRippleGrad = Fn(() => {
    const pUv = uv().toVar();
    const radial = length(pUv.sub(vec2(0.5, 0.5))).mul(2.0);
    const waterMask = smoothstep(float(0.80), float(0.68), radial);

    const d1Vec = pUv.sub(vec2(0.45, 0.53)).toVar();
    const d1 = max(length(d1Vec), float(0.004));
    const dir1 = d1Vec.div(d1);
    const amp1 = smoothstep(float(0.48), float(0.04), d1).mul(0.095);
    const slope1 = cos(d1.mul(36.0).sub(uTime.mul(4.0))).mul(amp1);

    const d2Vec = pUv.sub(vec2(0.59, 0.43)).toVar();
    const d2 = max(length(d2Vec), float(0.004));
    const dir2 = d2Vec.div(d2);
    const amp2 = smoothstep(float(0.42), float(0.04), d2).mul(0.075);
    const slope2 = cos(d2.mul(30.0).sub(uTime.mul(3.2)).add(1.9)).mul(amp2);

    const breeze = cos(positionWorld.x.mul(14.0).add(positionWorld.z.mul(10.5)).sub(uTime.mul(4.5))).mul(0.032);
    const gx = dir1.x.mul(slope1).add(dir2.x.mul(slope2)).add(breeze).mul(waterMask);
    const gz = dir1.y.mul(slope1).add(dir2.y.mul(slope2)).add(breeze.mul(0.75)).mul(waterMask);
    return vec2(gx, gz);
  });

  mat.normalNode = Fn(() => {
    const g = computeRippleGrad();
    const worldN = normalize(modelWorldMatrix.mul(vec4(g.x, float(1.0), g.y, 0.0)).xyz);
    return normalize(cameraViewMatrix.mul(vec4(worldN, 0.0)).xyz);
  })();

  mat.colorNode = Fn(() => {
    const pUv = uv();
    const radial = length(pUv.sub(vec2(0.5, 0.5))).mul(2.0).toVar();
    const waterMask = smoothstep(float(0.81), float(0.71), radial).toVar();
    const meniscus = smoothstep(float(0.69), float(0.76), radial).mul(smoothstep(float(0.83), float(0.76), radial));

    const g = computeRippleGrad().toVar();
    const rippleN = normalize(vec3(g.x.mul(1.8), float(1.0), g.y.mul(1.8)));
    const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
    const ndv = clamp(dot(rippleN, viewDir), float(0.0), float(1.0));
    const fresnel = pow(float(1.0).sub(ndv), float(2.4)).toVar();

    const deepAqua = vec3(0.14, 0.34, 0.54);
    const skyBlue = vec3(0.48, 0.74, 0.94);
    const goldenSky = vec3(1.05, 0.84, 0.52);
    const sunForward = pow(max(dot(viewDir.negate(), SUN_DIR_NODE), float(0.0)), float(2.5));
    const skyReflect = mix(skyBlue, goldenSky, clamp(sunForward.mul(0.72).add(0.18), float(0.0), float(1.0)));

    const waterCol = mix(deepAqua, skyReflect, clamp(fresnel.mul(0.85).add(0.24), float(0.0), float(1.0))).toVar();
    waterCol.addAssign(vec3(0.48, 0.66, 0.82).mul(meniscus));

    const wetCobbleCol = vec3(0.20, 0.17, 0.15);
    return mix(wetCobbleCol, waterCol, waterMask);
  })();

  mat.roughnessNode = Fn(() => {
    const radial = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
    const waterMask = smoothstep(float(0.82), float(0.72), radial);
    return mix(float(0.28), float(0.03), waterMask);
  })();

  mat.emissiveNode = Fn(() => {
    const radial = length(uv().sub(vec2(0.5, 0.5))).mul(2.0).toVar();
    const waterMask = smoothstep(float(0.78), float(0.66), radial);
    const meniscus = smoothstep(float(0.70), float(0.76), radial).mul(smoothstep(float(0.82), float(0.76), radial));

    const g = computeRippleGrad();
    const rippleN = normalize(vec3(g.x.mul(2.4), float(1.0), g.y.mul(2.4)));
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const halfVec = normalize(SUN_DIR_NODE.add(viewDir));
    const specGlint = pow(max(dot(rippleN, halfVec), float(0.0)), float(42.0));
    const crestWave = pow(clamp(length(g).mul(6.8), float(0.0), float(1.0)), float(1.8));

    // Strictly <= 0.55 emissive discipline
    const sunSparkle = vec3(0.50, 0.42, 0.24).mul(clamp(specGlint.mul(0.85).add(crestWave.mul(0.15)), float(0.0), float(1.0))).mul(waterMask);
    const rimGlint = vec3(0.18, 0.30, 0.42).mul(meniscus.mul(0.32));
    return sunSparkle.add(rimGlint);
  })();

  mat.opacityNode = Fn(() => {
    const radial = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
    const waterMask = smoothstep(float(0.82), float(0.72), radial);
    const wetOuter = smoothstep(float(1.0), float(0.84), radial);
    return mix(wetOuter.mul(0.78), float(0.92), waterMask);
  })();

  return mat;
}

/** Lens-faded VFX sparkle material (transparent, depthWrite: false, smooth near-lens fade, emissive <= 0.55). */
function createVfxSparkleMaterial(
  baseHex: string,
  emissiveVec: [number, number, number]
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color(baseHex),
    roughness: 0.20,
    metalness: 0.25,
    transparent: true,
    depthWrite: false
  });
  const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
  mat.emissiveNode = vec3(emissiveVec[0], emissiveVec[1], emissiveVec[2]).mul(lensFade);
  mat.opacityNode = lensFade;
  return mat;
}

/** Orbiting croissant shimmer material (non-VFX collectible accent, <= 0.55 emissive, lens-faded). */
function createOrbitSparkleMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#FFE58A'),
    roughness: 0.18,
    metalness: 0.30,
    transparent: true,
    depthWrite: false
  });
  const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
  mat.emissiveNode = vec3(0.54, 0.40, 0.12).mul(lensFade);
  mat.opacityNode = lensFade;
  return mat;
}

// ============================================================================
// PROP SLOT & PARTICLE DATA INTERFACES (Zero-GC Instanced Pools)
// ============================================================================

interface ObstacleSlot {
  root: THREE.Group;
  body: THREE.Group;
  shadowMeshes: THREE.Mesh[];
  shadowEnabled: boolean;
}

interface SpringSlot extends ObstacleSlot {
  topDisc: THREE.Mesh;
  coils: THREE.Mesh;
}

interface RingSlot extends ObstacleSlot {
  posts: THREE.Group;
}

interface CartSlot extends ObstacleSlot {
  wheelL: THREE.Mesh;
  wheelR: THREE.Mesh;
}

interface MeshParticle {
  active: boolean;
  age: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  baseScale: number;
  flutterAmp: number;
  flutterFreq: number;
  phase: number;
  alignVelocity: boolean;
  colorIndex: number;
  stretchY: number;
}

interface SmokeParticle {
  active: boolean;
  age: number;
  maxAge: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  drag: number;
  rot: number;
  spin: number;
  startScale: number;
  endScale: number;
  peakAlpha: number;
  seed: number;
  steamMix: number;
}

interface InstancedParticlePool {
  inst: THREE.InstancedMesh;
  particles: MeshParticle[];
  cursor: number;
  hasPalette: boolean;
}

const OBSTACLE_SHADOW_DIST = 36.0;
const OBSTACLE_CLUTTER_CULL_DIST = 58.0;

function setSlotShadow(slot: ObstacleSlot, enable: boolean): void {
  if (slot.shadowEnabled === enable) return;
  slot.shadowEnabled = enable;
  const meshes = slot.shadowMeshes;
  for (let k = 0; k < meshes.length; k++) {
    meshes[k].castShadow = enable;
  }
}

function createMeshParticleArray(capacity: number): MeshParticle[] {
  const arr: MeshParticle[] = [];
  for (let i = 0; i < capacity; i++) {
    arr.push({
      active: false,
      age: 0,
      maxAge: 0.5,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 0,
      drag: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
      baseScale: 1,
      flutterAmp: 0,
      flutterFreq: 0,
      phase: 0,
      alignVelocity: false,
      colorIndex: 0,
      stretchY: 1.0
    });
  }
  return arr;
}

function createSmokeParticleArray(capacity: number): SmokeParticle[] {
  const arr: SmokeParticle[] = [];
  for (let i = 0; i < capacity; i++) {
    arr.push({
      active: false,
      age: 0,
      maxAge: 0.6,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 0,
      drag: 2.5,
      rot: 0,
      spin: 0,
      startScale: 0.14,
      endScale: 0.42,
      peakAlpha: 0.30,
      seed: 0,
      steamMix: 0
    });
  }
  return arr;
}

// ============================================================================
// MAIN FACTORY: createGameWorldProps()
// ============================================================================

export function createGameWorldProps(): GameWorldProps {
  const root = new THREE.Group();
  root.name = 'RibbitRideProps';

  const owned: OwnedResources = {
    geometries: [],
    materials: [],
    textures: [],
    instancedMeshes: []
  };

  const rng = new SeededRNG(20261218);
  const uTime = uniform(0.0);
  const uDustTint = uniform(new THREE.Vector3(0.95, 0.89, 0.78));

  // Pre-allocated scratch math objects (ZERO per-frame heap allocations in sync()!)
  const _matA = new THREE.Matrix4();
  const _matB = new THREE.Matrix4();
  const _matC = new THREE.Matrix4();
  const _posV = new THREE.Vector3();
  const _scaleV = new THREE.Vector3();
  const _euler = new THREE.Euler();
  const _quat = new THREE.Quaternion();
  const _scratchColor = new THREE.Color();

  // ==========================================================================
  // 1. SHARED GEOMETRIES & MATERIALS
  // ==========================================================================

  // --- Collectibles (Instanced Batches) ---
  const appleGeo = trackGeo(owned, createOrchardAppleGeometry());
  const stemGeo = trackGeo(owned, createAppleStemGeometry());
  const appleLeafGeo = trackGeo(owned, createAppleLeafGeometry());
  const haloGeo = trackGeo(owned, new THREE.CircleGeometry(0.36, 24));
  haloGeo.rotateX(-Math.PI * 0.5);

  const croissantGeo = trackGeo(owned, createCroissantGeometry());
  const orbitSparkleGeo = trackGeo(owned, createSparkleStarGeometry(0.032, 0.056));

  const appleMat = trackMat(owned, createOrchardAppleMaterial());
  const stemMat = trackMat(owned, new THREE.MeshStandardMaterial({ color: '#4E3019', roughness: 0.86, metalness: 0.0 }));
  const appleLeafMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#48AE44',
      roughness: 0.32,
      metalness: 0.0,
      clearcoat: 0.32,
      clearcoatRoughness: 0.22,
      sheen: 0.34,
      sheenColor: new THREE.Color('#B8F46E'),
      sheenRoughness: 0.52,
      side: THREE.DoubleSide
    })
  );
  const appleHaloMat = trackMat(owned, createCollectibleHaloMaterial(uTime, '#FFE880', '#9EE45A'));
  const croissantMat = trackMat(owned, createCroissantMaterial(uTime));
  const croissantHaloMat = trackMat(owned, createCollectibleHaloMaterial(uTime, '#FFF2A8', '#F6A828'));
  const croissantOrbitSparkleMat = trackMat(owned, createOrbitSparkleMaterial());

  // --- Obstacles: Wooden Market Crate ---
  const crateCoreGeo = trackGeo(owned, new THREE.BoxGeometry(0.71, 0.48, 0.63));
  crateCoreGeo.translate(0, 0.26, 0);

  const tmpCratePost = new THREE.BoxGeometry(0.062, 0.56, 0.062);
  const tmpCrateFrontSlat = new THREE.BoxGeometry(0.79, 0.132, 0.026);
  const tmpCrateSideSlat = new THREE.BoxGeometry(0.026, 0.132, 0.71);
  const tmpCrateTopRailFB = new THREE.BoxGeometry(0.81, 0.036, 0.052);
  const tmpCrateTopRailLR = new THREE.BoxGeometry(0.052, 0.036, 0.73);
  const tmpCrateLidSlat = new THREE.BoxGeometry(0.70, 0.022, 0.18);

  const crateTrimGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpCratePost, pos: [-0.369, 0.28, -0.329] },
      { geo: tmpCratePost, pos: [0.369, 0.28, -0.329] },
      { geo: tmpCratePost, pos: [-0.369, 0.28, 0.329] },
      { geo: tmpCratePost, pos: [0.369, 0.28, 0.329] },
      { geo: tmpCrateTopRailFB, pos: [0, 0.542, -0.338] },
      { geo: tmpCrateTopRailFB, pos: [0, 0.542, 0.338] },
      { geo: tmpCrateTopRailLR, pos: [-0.378, 0.542, 0] },
      { geo: tmpCrateTopRailLR, pos: [0.378, 0.542, 0] }
    ])
  );
  const crateWoodSlatsGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpCrateFrontSlat, pos: [0, 0.11, -0.347] },
      { geo: tmpCrateFrontSlat, pos: [0, 0.11, 0.347] },
      { geo: tmpCrateFrontSlat, pos: [0, 0.45, -0.347] },
      { geo: tmpCrateFrontSlat, pos: [0, 0.45, 0.347] },
      { geo: tmpCrateSideSlat, pos: [-0.387, 0.11, 0] },
      { geo: tmpCrateSideSlat, pos: [0.387, 0.11, 0] },
      { geo: tmpCrateSideSlat, pos: [-0.387, 0.28, 0] },
      { geo: tmpCrateSideSlat, pos: [0.387, 0.28, 0] },
      { geo: tmpCrateSideSlat, pos: [-0.387, 0.45, 0] },
      { geo: tmpCrateSideSlat, pos: [0.387, 0.45, 0] },
      { geo: tmpCrateLidSlat, pos: [0, 0.514, -0.21] },
      { geo: tmpCrateLidSlat, pos: [0, 0.514, 0] },
      { geo: tmpCrateLidSlat, pos: [0, 0.514, 0.21] }
    ])
  );
  const crateStencilSlatsGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpCrateFrontSlat, pos: [0, 0.28, -0.347] },
      { geo: tmpCrateFrontSlat, pos: [0, 0.28, 0.347] }
    ])
  );
  tmpCratePost.dispose();
  tmpCrateFrontSlat.dispose();
  tmpCrateSideSlat.dispose();
  tmpCrateTopRailFB.dispose();
  tmpCrateTopRailLR.dispose();
  tmpCrateLidSlat.dispose();

  const crateWoodMat = trackMat(owned, createOakCrateMaterial(false, '#D49A56'));
  const crateStencilMat = trackMat(owned, createOakCrateMaterial(true, '#DCAA6A'));
  const crateTrimMat = trackMat(owned, createOakCrateMaterial(false, '#E6C28A'));
  const crateInteriorMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#4E311B', roughness: 0.94, metalness: 0.0 })
  );

  // --- Obstacles: Oak Wine Barrel ---
  const barrelBodyGeo = trackGeo(owned, createWineBarrelGeometry());
  const tmpBarrelHoopEnd = new THREE.CylinderGeometry(0.285, 0.298, 0.044, 24, 1, true);
  const tmpBarrelHoopMid = new THREE.CylinderGeometry(0.332, 0.342, 0.040, 24, 1, true);
  const barrelHoopsGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpBarrelHoopEnd, pos: [0, 0.056, 0], rot: [Math.PI, 0, 0] },
      { geo: tmpBarrelHoopMid, pos: [0, 0.215, 0], rot: [Math.PI, 0, 0] },
      { geo: tmpBarrelHoopMid, pos: [0, 0.505, 0] },
      { geo: tmpBarrelHoopEnd, pos: [0, 0.664, 0] }
    ])
  );
  tmpBarrelHoopEnd.dispose();
  tmpBarrelHoopMid.dispose();

  const barrelBungGeo = trackGeo(owned, new THREE.CylinderGeometry(0.022, 0.018, 0.036, 10));
  barrelBungGeo.rotateX(Math.PI * 0.5);
  barrelBungGeo.translate(0, 0.36, -0.344);

  const barrelWoodMat = trackMat(owned, createBarrelStaveMaterial());
  const barrelHoopMat = trackMat(owned, createBarrelHoopMaterial());
  barrelHoopMat.side = THREE.DoubleSide;

  // --- Obstacles: Café Bistro A-Frame Sign ---
  const signTilt = 0.235;
  const tmpSignLeg = new THREE.BoxGeometry(0.046, 0.89, 0.034);
  const tmpSignRail = new THREE.BoxGeometry(0.60, 0.054, 0.036);
  const tmpSignTopBar = new THREE.CylinderGeometry(0.024, 0.024, 0.70, 10);
  tmpSignTopBar.rotateZ(Math.PI * 0.5);
  const tmpSignSlateBack = new THREE.BoxGeometry(0.57, 0.65, 0.018);
  const tmpSignSlateFace = new THREE.PlaneGeometry(0.55, 0.62);
  const tmpSignStay = new THREE.BoxGeometry(0.014, 0.014, 0.38);
  const tmpSignHinge = new THREE.CylinderGeometry(0.015, 0.015, 0.055, 8);
  tmpSignHinge.rotateZ(Math.PI * 0.5);

  const signPanelPos = (lx: number, ly: number, lz: number, rx: number): [number, number, number] => {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    return [lx, 0.86 + ly * c - lz * s, ly * s + lz * c];
  };

  const signWoodParts: StaticGeoPart[] = [{ geo: tmpSignTopBar, pos: [0, 0.868, 0] }];
  const signSlateBackParts: StaticGeoPart[] = [];
  const signChalkFaceParts: StaticGeoPart[] = [];

  for (const side of [-1, 1]) {
    const rx = -side * signTilt;
    signWoodParts.push(
      { geo: tmpSignLeg, pos: signPanelPos(-0.31, -0.445, 0, rx), rot: [rx, 0, 0] },
      { geo: tmpSignLeg, pos: signPanelPos(0.31, -0.445, 0, rx), rot: [rx, 0, 0] },
      { geo: tmpSignRail, pos: signPanelPos(0, -0.052, 0, rx), rot: [rx, 0, 0] },
      { geo: tmpSignRail, pos: signPanelPos(0, -0.74, 0, rx), rot: [rx, 0, 0] }
    );
    signSlateBackParts.push({
      geo: tmpSignSlateBack,
      pos: signPanelPos(0, -0.396, 0, rx),
      rot: [rx, 0, 0]
    });
    const faceGeo = tmpSignSlateFace.clone();
    if (side < 0) faceGeo.rotateY(Math.PI);
    signChalkFaceParts.push({
      geo: faceGeo,
      pos: signPanelPos(0, -0.396, side * 0.011, rx),
      rot: [rx, 0, 0]
    });
  }

  const signWoodGeo = trackGeo(owned, bakeStaticParts(signWoodParts));
  const signSlateBackGeo = trackGeo(owned, bakeStaticParts(signSlateBackParts));
  const signChalkFacesGeo = trackGeo(owned, bakeStaticParts(signChalkFaceParts));
  for (let i = 0; i < signChalkFaceParts.length; i++) signChalkFaceParts[i].geo.dispose();
  const signBrassGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpSignHinge, pos: [-0.21, 0.872, 0] },
      { geo: tmpSignHinge, pos: [0.21, 0.872, 0] },
      { geo: tmpSignStay, pos: [-0.305, 0.26, 0] },
      { geo: tmpSignStay, pos: [0.305, 0.26, 0] }
    ])
  );
  tmpSignLeg.dispose();
  tmpSignRail.dispose();
  tmpSignTopBar.dispose();
  tmpSignSlateBack.dispose();
  tmpSignSlateFace.dispose();
  tmpSignStay.dispose();
  tmpSignHinge.dispose();

  const signWoodMat = trackMat(owned, createOakCrateMaterial(false, '#7A4A28'));
  const signBrassMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#D8A642', roughness: 0.26, metalness: 0.92 })
  );
  const signSlateEdgeMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#1E2428', roughness: 0.84, metalness: 0.0 })
  );
  const chalkboardTex = createBistroChalkboardTexture();
  if (chalkboardTex) trackTex(owned, chalkboardTex);
  const signChalkMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: chalkboardTex ? '#FFFFFF' : '#262E33',
      map: chalkboardTex,
      roughness: 0.82,
      metalness: 0.0
    })
  );

  // --- Obstacles: Sparkling Morning Puddle ---
  const puddleGeo = trackGeo(owned, createPuddleGeometry());
  const puddleMat = trackMat(owned, createMorningPuddleMaterial(uTime));

  // ==========================================================================
  // BESPOKE PIXAR PARISIAN GRAND TOUR SETPIECES (Opus P0-8: Zero hazard stripes!)
  // ==========================================================================

  // --- SETPIECE 1: Bespoke Parisian Wooden Jump Ramp ---
  // Warm honey-oak planks with seams & wood grain, matte painted cream Grand Tour directional
  // chevrons masked strictly to top face with step(float(0.5), normalLocal.y), burgundy side trim
  // boards, gleaming brass takeoff lip, and twin fluttering crimson/cream fabric pennants!
  const RAMP_W = 1.48;
  const RAMP_L = 3.30;
  const RAMP_H = 0.82;
  const rampSlopeLen = Math.hypot(RAMP_L, RAMP_H);
  const rampPitch = Math.atan2(RAMP_H, RAMP_L);

  const rampDeckGeo = trackGeo(owned, new THREE.BoxGeometry(RAMP_W - 0.14, 0.068, rampSlopeLen));
  const rampDeckMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.66, metalness: 0.0 });

      const computeDeck = Fn(() => {
        const p = positionLocal;
        const topMask = step(float(0.5), normalLocal.y);
        // Normalized deck coords across width [-0.5..0.5] and length [-0.5..0.5] (+Z = launch lip!)
        const uW = p.x.div(RAMP_W - 0.14);
        const uL = p.z.div(rampSlopeLen);

        // 6 longitudinal honey-oak planks with crisp dark tongue-and-groove seams & wood grain
        const plankCoord = uW.add(0.5).mul(6.0);
        const plankIdx = floor(plankCoord);
        const plankFrac = fract(plankCoord);
        const plankHash = fract(sin(plankIdx.mul(31.7).add(2.3)).mul(43758.5453));

        const grain = sin(p.x.mul(58.0).add(sin(p.z.mul(4.5).add(plankIdx)).mul(2.4)))
          .mul(0.5)
          .add(0.5);
        const fineGrain = sin(p.x.mul(130.0).add(p.z.mul(11.0))).mul(0.5).add(0.5);

        const deepHoney = vec3(0.54, 0.34, 0.15);
        const warmHoney = vec3(0.80, 0.55, 0.27);
        const oakCol = mix(
          deepHoney,
          warmHoney,
          grain.mul(0.52).add(fineGrain.mul(0.18)).add(plankHash.mul(0.30))
        ).toVar();

        // Recessed plank seam shadows (top face only so side edges stay crisp solid oak)
        const edgeDist = abs(plankFrac.sub(0.5)).mul(2.0);
        const seam = smoothstep(float(0.88), float(0.98), edgeDist).mul(topMask);
        oakCol.mulAssign(float(1.0).sub(seam.mul(0.46)));

        // Matte painted cream Grand Tour directional chevrons pointing cleanly up the ramp (+Z)!
        const centerBand = smoothstep(float(0.42), float(0.34), abs(uW));
        const lenBand = smoothstep(float(-0.46), float(-0.36), uL).mul(smoothstep(float(0.44), float(0.34), uL));
        // z + |x| * k = const points apex cleanly toward +Z!
        const chevPhase = fract(p.z.mul(0.95).add(abs(p.x).mul(1.05)));
        const chevBand = smoothstep(float(0.24), float(0.32), chevPhase)
          .mul(smoothstep(float(0.58), float(0.50), chevPhase))
          .mul(centerBand)
          .mul(lenBand)
          .mul(topMask);

        // Subtle burgundy pinstripe edging inside the oak deck margins
        const pinStripe = smoothstep(float(0.032), float(0.012), abs(abs(uW).sub(0.43))).mul(topMask);

        // Matte cream paint softly shows oak wood-grain texture underneath (weathered Parisian craftsmanship!)
        const paintWear = float(0.86).add(grain.mul(0.14)).sub(seam.mul(0.55));
        const creamPaint = vec3(0.95, 0.90, 0.78).mul(paintWear);
        const burgundyLine = vec3(0.54, 0.13, 0.17);

        const col = mix(oakCol, burgundyLine, pinStripe.mul(0.82)).toVar();
        col.assign(mix(col, creamPaint, chevBand.mul(0.88)));
        return vec4(col, chevBand);
      });

      const deckData = computeDeck();
      m.colorNode = deckData.xyz;
      m.roughnessNode = Fn(() => {
        const p = positionLocal;
        const grain = sin(p.x.mul(58.0).add(sin(p.z.mul(4.5)).mul(2.4))).mul(0.5).add(0.5);
        return mix(float(0.58), float(0.76), grain);
      })();
      // Gentle warm sunlit lift on cream chevrons (<= 0.26, strictly <= 0.55!)
      const subtleGlide = float(0.65).add(
        sin(positionLocal.z.mul(2.2).sub(uTime.mul(2.6))).mul(0.35)
      );
      m.emissiveNode = vec3(0.24, 0.19, 0.10).mul(deckData.w).mul(subtleGlide);
      return m;
    })()
  );

  // Burgundy Parisian side trim fascia boards
  const tmpRampTrimRail = new THREE.BoxGeometry(0.088, 0.165, rampSlopeLen + 0.04);
  const rampBurgundyGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpRampTrimRail, pos: [-RAMP_W * 0.5 + 0.044, RAMP_H * 0.5 - 0.01, 0], rot: [-rampPitch, 0, 0] },
      { geo: tmpRampTrimRail, pos: [RAMP_W * 0.5 - 0.044, RAMP_H * 0.5 - 0.01, 0], rot: [-rampPitch, 0, 0] }
    ])
  );
  tmpRampTrimRail.dispose();

  const rampBurgundyMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#7E1D2B',
      roughness: 0.44,
      metalness: 0.04,
      clearcoat: 0.25,
      clearcoatRoughness: 0.36
    })
  );

  // Gleaming brass takeoff lip & pennant pole finial caps
  const tmpRampLip = new THREE.BoxGeometry(RAMP_W + 0.02, 0.056, 0.11);
  const tmpRampLipRound = new THREE.CylinderGeometry(0.032, 0.032, RAMP_W + 0.02, 12);
  tmpRampLipRound.rotateZ(Math.PI * 0.5);
  const tmpPoleFinial = new THREE.SphereGeometry(0.038, 10, 8);
  const rampBrassLipGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpRampLip, pos: [0, RAMP_H + 0.008, RAMP_L * 0.5 - 0.035], rot: [-rampPitch, 0, 0] },
      { geo: tmpRampLipRound, pos: [0, RAMP_H + 0.026, RAMP_L * 0.5 + 0.01] },
      { geo: tmpPoleFinial, pos: [-RAMP_W * 0.5 + 0.048, RAMP_H + 0.78, RAMP_L * 0.5 - 0.06] },
      { geo: tmpPoleFinial, pos: [RAMP_W * 0.5 - 0.048, RAMP_H + 0.78, RAMP_L * 0.5 - 0.06] }
    ])
  );
  tmpRampLip.dispose();
  tmpRampLipRound.dispose();
  tmpPoleFinial.dispose();

  const gleamingBrassMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({
        color: new THREE.Color('#E8BE5A'),
        roughness: 0.22,
        metalness: 0.88,
        clearcoat: 0.35,
        clearcoatRoughness: 0.20
      });
      m.emissiveNode = vec3(0.22, 0.16, 0.04);
      return m;
    })()
  );

  // Warm honey-oak timber support frame & corner pennant poles
  const tmpRampPost = new THREE.BoxGeometry(0.11, RAMP_H, 0.11);
  const tmpRampMidPost = new THREE.BoxGeometry(0.09, RAMP_H * 0.52, 0.09);
  const tmpRampCross = new THREE.BoxGeometry(RAMP_W - 0.16, 0.10, 0.10);
  const tmpFlagPole = new THREE.CylinderGeometry(0.017, 0.021, 0.78, 8);
  const rampFrameGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpRampPost, pos: [-RAMP_W * 0.5 + 0.075, RAMP_H * 0.5, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampPost, pos: [RAMP_W * 0.5 - 0.075, RAMP_H * 0.5, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampMidPost, pos: [-RAMP_W * 0.5 + 0.075, RAMP_H * 0.26, 0.08] },
      { geo: tmpRampMidPost, pos: [RAMP_W * 0.5 - 0.075, RAMP_H * 0.26, 0.08] },
      { geo: tmpRampCross, pos: [0, RAMP_H - 0.14, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampCross, pos: [0, RAMP_H * 0.36, RAMP_L * 0.5 - 0.08] },
      { geo: tmpFlagPole, pos: [-RAMP_W * 0.5 + 0.048, RAMP_H + 0.38, RAMP_L * 0.5 - 0.06] },
      { geo: tmpFlagPole, pos: [RAMP_W * 0.5 - 0.048, RAMP_H + 0.38, RAMP_L * 0.5 - 0.06] }
    ])
  );
  tmpRampPost.dispose();
  tmpRampMidPost.dispose();
  tmpRampCross.dispose();
  tmpFlagPole.dispose();

  // Twin fluttering red/cream fabric pennants
  const pennantShape = new THREE.Shape();
  pennantShape.moveTo(0, 0.135);
  pennantShape.lineTo(0.46, 0.0);
  pennantShape.lineTo(0, -0.135);
  pennantShape.closePath();
  const rampPennantGeo = trackGeo(owned, new THREE.ShapeGeometry(pennantShape, 6));
  const rampPennantMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.64, metalness: 0.0, side: THREE.DoubleSide });
      const u = uv();
      const flutter = sin(uTime.mul(7.2).add(u.x.mul(12.0))).mul(u.x).mul(0.055);
      m.positionNode = positionLocal.add(vec3(0.0, sin(uTime.mul(5.0).add(u.x.mul(8.0))).mul(u.x).mul(0.012), flutter));
      // Classic crimson-and-cream French fabric pennant stripe (matte cloth, emissive <= 0.12)
      const stripe = smoothstep(float(0.46), float(0.54), sin(u.x.mul(15.0)).mul(0.5).add(0.5));
      const fabricWeave = float(0.92).add(sin(u.x.mul(90.0)).mul(sin(u.y.mul(90.0))).mul(0.08));
      m.colorNode = mix(vec3(0.68, 0.13, 0.18), vec3(0.97, 0.92, 0.80), stripe).mul(fabricWeave);
      m.emissiveNode = vec3(0.10, 0.04, 0.03);
      return m;
    })()
  );

  // --- SETPIECE 2: Bespoke Speed Boost Pad ---
  // Inlaid polished brass & Parisian teal enamel sunburst medallion recessed flush into cobbles,
  // top face masked cleanly with step(float(0.5), normalLocal.y), single crisp travelling golden
  // glint sweeping forward (emissive <= 0.55, zero nuclear yellow block!).
  const BOOST_W = 1.50;
  const BOOST_L = 2.74;
  const boostPadGeo = trackGeo(owned, new THREE.BoxGeometry(BOOST_W, 0.026, BOOST_L));
  const boostPadMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({
        roughness: 0.24,
        metalness: 0.55,
        clearcoat: 0.78,
        clearcoatRoughness: 0.12,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      });

      const computePad = Fn(() => {
        const p = positionLocal;
        const topMask = step(float(0.5), normalLocal.y);
        // Normalized coordinates [-1..1] across width & length (+Z = forward!)
        const nx = p.x.div(BOOST_W * 0.5);
        const nz = p.z.div(BOOST_L * 0.5);
        const z01 = nz.mul(0.5).add(0.5); // 0 at entry (-Z) .. 1 at exit (+Z)

        // Outer inlaid brass frame border (chamfered Art-Nouveau rectangular frame)
        const edgeX = abs(nx);
        const edgeZ = abs(nz);
        const outerFrame = smoothstep(float(0.84), float(0.90), max(edgeX, edgeZ));
        const innerPin = smoothstep(float(0.03), float(0.008), abs(max(edgeX, edgeZ).sub(0.79)));

        // Central Parisian sunburst medallion (circular radial rays + rings!)
        const medPos = vec2(p.x, p.z.mul(0.88));
        const medR = length(medPos);
        const medAng = atan(medPos.y, medPos.x);
        const sunRingOuter = smoothstep(float(0.032), float(0.010), abs(medR.sub(0.52)));
        const sunRingInner = smoothstep(float(0.026), float(0.008), abs(medR.sub(0.21)));
        const sunCenter = smoothstep(float(0.14), float(0.09), medR);
        const rayWave = smoothstep(float(0.42), float(0.76), cos(medAng.mul(12.0)));
        const sunRays = rayWave
          .mul(smoothstep(float(0.18), float(0.24), medR))
          .mul(smoothstep(float(0.52), float(0.45), medR));

        // Sleek inlaid brass directional chevrons flanking forward & aft of the medallion (pointing +Z!)
        const chevZone = smoothstep(float(0.48), float(0.58), abs(p.z)).mul(
          smoothstep(float(0.68), float(0.56), abs(p.x))
        );
        const chevWave = abs(sin(p.z.mul(4.8).add(abs(p.x).mul(5.2))));
        const chevRibs = smoothstep(float(0.82), float(0.93), chevWave).mul(chevZone);

        const brassMask = clamp(
          outerFrame.add(innerPin).add(sunRingOuter).add(sunRingInner).add(sunCenter).add(sunRays).add(chevRibs),
          float(0.0),
          float(1.0)
        ).mul(topMask);

        // Rich glossy Parisian teal enamel inlay with subtle radial depth gradient
        const enamelDepth = smoothstep(float(1.15), float(0.08), length(vec2(nx, nz)));
        const deepTeal = vec3(0.06, 0.27, 0.31);
        const richTeal = vec3(0.10, 0.44, 0.48);
        const enamelCol = mix(deepTeal, richTeal, enamelDepth);

        // Warm polished Parisian brass (and darkened antique bronze on recessed side walls where topMask = 0)
        const brassCol = vec3(0.86, 0.68, 0.30);
        const bronzeSide = vec3(0.52, 0.40, 0.20);
        const topCol = mix(enamelCol, brassCol, brassMask);
        const finalCol = mix(bronzeSide, topCol, topMask);

        // Single crisp travelling golden glint sweeping smoothly forward (-Z -> +Z)!
        const sweep = fract(uTime.mul(0.82));
        // Slight chevron-shaped glint wavefront pointing forward (+Z)
        const waveCoord = clamp(z01.add(abs(nx).mul(0.12)), float(0.0), float(1.0));
        const glintBand = smoothstep(float(0.14), float(0.0), abs(waveCoord.sub(sweep)));
        const glintMask = glintBand.mul(float(0.28).add(brassMask.mul(0.72))).mul(topMask);

        return vec4(finalCol, glintMask);
      });

      const padData = computePad();
      m.colorNode = padData.xyz;
      m.metalnessNode = Fn(() => {
        const p = positionLocal;
        const topMask = step(float(0.5), normalLocal.y);
        const nx = p.x.div(BOOST_W * 0.5);
        const nz = p.z.div(BOOST_L * 0.5);
        const outerFrame = smoothstep(float(0.84), float(0.90), max(abs(nx), abs(nz)));
        const medR = length(vec2(p.x, p.z.mul(0.88)));
        const sunMed = smoothstep(float(0.54), float(0.48), medR);
        return mix(float(0.78), mix(float(0.12), float(0.88), clamp(outerFrame.add(sunMed.mul(0.65)), float(0.0), float(1.0))), topMask);
      })();
      m.roughnessNode = Fn(() => {
        const topMask = step(float(0.5), normalLocal.y);
        return mix(float(0.36), float(0.18), topMask);
      })();
      // Strictly <= 0.52 emissive peak on the single travelling golden glint! Zero nuclear yellow block!
      m.emissiveNode = vec3(0.52, 0.38, 0.12).mul(padData.w);
      return m;
    })()
  );

  // --- SETPIECE 3: Bespoke Parisian Overhead Trick Hoop ---
  // Turned brass torus wrapped with spiral burgundy satin ribbon, flat botanical laurel leaf &
  // cream blossom cards (replacing 16 squashed spheres!), 10 tiny warm glowing festoon bulbs,
  // grounded gracefully with twin thin timber/rope posts so it never floats unmotivated!
  const ringTorusGeo = trackGeo(owned, new THREE.TorusGeometry(0.96, 0.068, 16, 36));
  const ringTorusMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({
        roughness: 0.28,
        metalness: 0.65,
        clearcoat: 0.36,
        clearcoatRoughness: 0.22
      });
      const computeWrap = Fn(() => {
        const vUv = uv();
        // 10 crisp diagonal barber-pole satin ribbon wraps around the turned brass torus
        const spiral = fract(vUv.x.mul(10.0).add(vUv.y));
        const ribbonMask = smoothstep(float(0.24), float(0.28), spiral).mul(
          smoothstep(float(0.72), float(0.68), spiral)
        );
        // Fine gold selvedge piping right along both ribbon borders
        const piping = smoothstep(float(0.038), float(0.012), abs(spiral.sub(0.27)))
          .add(smoothstep(float(0.038), float(0.012), abs(spiral.sub(0.69))))
          .clamp(float(0.0), float(1.0));
        return vec2(ribbonMask, piping);
      });
      const wrap = computeWrap();
      const brassCol = vec3(0.86, 0.68, 0.30);
      const satinBurgundy = vec3(0.56, 0.10, 0.17);
      const goldPiping = vec3(0.96, 0.80, 0.40);
      m.colorNode = mix(mix(brassCol, satinBurgundy, wrap.x), goldPiping, wrap.y.mul(0.85));
      m.metalnessNode = mix(float(0.88), float(0.08), wrap.x);
      m.roughnessNode = mix(float(0.22), float(0.40), wrap.x);
      // Restrained golden highlight on exposed turned brass (<= 0.34, strictly <= 0.55!)
      const gentlePulse = float(0.85).add(sin(uTime.mul(3.2)).mul(0.15));
      m.emissiveNode = vec3(0.32, 0.22, 0.06).mul(float(1.0).sub(wrap.x)).mul(gentlePulse);
      return m;
    })()
  );

  // Flat botanical laurel leaf cards arranged in lush paired sprays hugging the torus rim
  const ringLaurelGeo = trackGeo(
    owned,
    (() => {
      const tmpLeaf = createLaurelLeafCardGeometry();
      const parts: ColoredGeoPart[] = [];
      const leafTones = ['#39793D', '#4A8E48', '#5B9E52', '#3F8242'];
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const cx = Math.cos(a) * 0.99;
        const cy = Math.sin(a) * 0.99;
        // Paired V-spray of two crisp flat botanical laurel blades per cluster
        for (const side of [-1, 1]) {
          parts.push({
            geo: tmpLeaf,
            pos: [cx, cy, side * 0.048],
            rot: [side * 0.38, side * 0.22, a - Math.PI * 0.5 + side * 0.42],
            scale: [0.95, 0.95, 1.0],
            color: leafTones[(k + (side > 0 ? 1 : 0)) % leafTones.length]
          });
        }
      }
      const baked = bakeColoredParts(parts);
      tmpLeaf.dispose();
      return baked;
    })()
  );
  const ringLaurelMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.0,
      side: THREE.DoubleSide
    })
  );

  // Cream Parisian 5-petal blossom cards with honey-gold centers around the laurel wreath
  const ringBlossomGeo = trackGeo(
    owned,
    (() => {
      const tmpPetal = createFlowerPetalGeometry();
      const tmpCenter = new THREE.SphereGeometry(0.024, 6, 5);
      const parts: ColoredGeoPart[] = [];
      for (let b = 0; b < 8; b++) {
        const a = (b / 8) * Math.PI * 2 + Math.PI / 8;
        const cx = Math.cos(a) * 1.015;
        const cy = Math.sin(a) * 1.015;
        const faceZ = b % 2 === 0 ? 0.062 : -0.062;
        parts.push({
          geo: tmpCenter,
          pos: [cx, cy, faceZ],
          color: '#E8B23E'
        });
        for (let p = 0; p < 5; p++) {
          const pa = (p / 5) * Math.PI * 2 + b * 0.4;
          parts.push({
            geo: tmpPetal,
            pos: [cx + Math.cos(pa) * 0.044, cy + Math.sin(pa) * 0.044, faceZ],
            rot: [faceZ > 0 ? 0.14 : -0.14, 0, pa - Math.PI * 0.5],
            scale: [0.82, 0.82, 1.0],
            color: p % 2 === 0 ? '#FFF6E2' : '#FCE8C8'
          });
        }
      }
      const baked = bakeColoredParts(parts);
      tmpPetal.dispose();
      tmpCenter.dispose();
      return baked;
    })()
  );
  const ringBlossomMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      roughness: 0.46,
      metalness: 0.0,
      side: THREE.DoubleSide
    })
  );

  // 10 tiny warm glowing festoon bulbs around the hoop rim (small glowing festoon bulbs!)
  const ringBulbsGeo = trackGeo(
    owned,
    (() => {
      const tmpBulb = new THREE.SphereGeometry(0.042, 8, 6);
      const parts: StaticGeoPart[] = [];
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * Math.PI * 2;
        parts.push({
          geo: tmpBulb,
          pos: [Math.cos(a) * 1.045, Math.sin(a) * 1.045, 0]
        });
      }
      const baked = bakeStaticParts(parts);
      tmpBulb.dispose();
      return baked;
    })()
  );
  const ringFestoonBulbMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.18, metalness: 0.0 });
      const twinkle = float(0.86).add(
        sin(uTime.mul(5.2).add(positionWorld.x.mul(3.0)).add(positionWorld.y.mul(2.5))).mul(0.14)
      );
      m.colorNode = vec3(1.0, 0.96, 0.80);
      m.emissiveNode = vec3(1.52, 1.04, 0.40).mul(twinkle);
      return m;
    })()
  );

  // Grounded twin thin timber/rope posts supporting the Overhead Trick Hoop cleanly on cobblestones
  const RING_BASE_Y = 2.15;
  const ringPostsGeo = trackGeo(
    owned,
    (() => {
      const postX = 1.15;
      const postH = RING_BASE_Y + 0.18;
      const tmpPost = new THREE.CylinderGeometry(0.028, 0.036, postH, 8);
      const tmpFoot = new THREE.CylinderGeometry(0.068, 0.082, 0.09, 10);
      const tmpCap = new THREE.SphereGeometry(0.046, 8, 6);
      const tmpRopeUpper = new THREE.CylinderGeometry(0.011, 0.011, 0.22, 6);
      const tmpRopeLower = new THREE.CylinderGeometry(0.010, 0.010, 0.26, 6);
      const parts: ColoredGeoPart[] = [];

      for (const side of [-1, 1]) {
        const px = side * postX;
        parts.push(
          { geo: tmpPost, pos: [px, postH * 0.5, 0], color: '#5E3820' },
          { geo: tmpFoot, pos: [px, 0.045, 0], color: '#2F343C' },
          { geo: tmpCap, pos: [px, postH + 0.035, 0], color: '#DFB452' },
          // Upper & lower mooring ropes angling cleanly from timber post into the brass hoop rim
          {
            geo: tmpRopeUpper,
            pos: [side * 1.06, RING_BASE_Y + 0.06, 0],
            rot: [0, 0, side * 1.24],
            color: '#EFE2C2'
          },
          {
            geo: tmpRopeLower,
            pos: [side * 1.05, RING_BASE_Y - 0.14, 0],
            rot: [0, 0, side * 0.92],
            color: '#9A2432'
          }
        );
      }

      const baked = bakeColoredParts(parts);
      tmpPost.dispose();
      tmpFoot.dispose();
      tmpCap.dispose();
      tmpRopeUpper.dispose();
      tmpRopeLower.dispose();
      return baked;
    })()
  );
  const ringPostsMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.16
    })
  );

  // --- SETPIECE 4: Bespoke Bistro Spring Pad ---
  // Charming crimson-and-cream striped Parisian café drum atop 4 coiled brass springs!
  const springBaseGeo = trackGeo(owned, new THREE.CylinderGeometry(0.76, 0.80, 0.06, 22));
  const springCoilGeo = trackGeo(
    owned,
    (() => {
      const tmpC = new THREE.TorusGeometry(0.10, 0.022, 8, 16);
      tmpC.rotateX(Math.PI * 0.5);
      const parts: StaticGeoPart[] = [];
      const offsets: Array<[number, number]> = [
        [-0.36, -0.36],
        [0.36, -0.36],
        [-0.36, 0.36],
        [0.36, 0.36]
      ];
      for (const [ox, oz] of offsets) {
        parts.push({ geo: tmpC, pos: [ox, 0.07, oz] });
        parts.push({ geo: tmpC, pos: [ox, 0.14, oz] });
        parts.push({ geo: tmpC, pos: [ox, 0.21, oz] });
      }
      const baked = bakeStaticParts(parts);
      tmpC.dispose();
      return baked;
    })()
  );
  const springPadGeo = trackGeo(owned, new THREE.CylinderGeometry(0.74, 0.72, 0.13, 28));
  const springPadMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.48, metalness: 0.06 });
      const computeDrum = Fn(() => {
        const px = positionLocal.x;
        const py = positionLocal.y;
        const pz = positionLocal.z;
        const topMask = step(float(0.5), normalLocal.y);
        const r = length(vec2(px, pz)).div(0.74);
        const ang = atan(pz, px);

        // 12 crisp crimson-and-cream Parisian awning wedges on top face & café drum skirt!
        const wedge = smoothstep(float(-0.06), float(0.06), sin(ang.mul(6.0)));
        const crimson = vec3(0.66, 0.12, 0.18);
        const warmCream = vec3(0.97, 0.92, 0.81);
        const goldBrass = vec3(0.88, 0.68, 0.26);

        const fabricTex = float(0.94).add(sin(r.mul(48.0)).mul(0.06));
        const topStriped = mix(crimson, warmCream, wedge).mul(fabricTex);

        // Delicate brass rim piping & central Grand Tour sunburst rosette medallion on top
        const outerPiping = smoothstep(float(0.90), float(0.96), r);
        const centerRing = smoothstep(float(0.045), float(0.015), abs(r.sub(0.28)));
        const centerMed = smoothstep(float(0.26), float(0.20), r);
        const centerDot = smoothstep(float(0.11), float(0.07), r);
        const rosette = mix(vec3(0.74, 0.14, 0.20), goldBrass, centerDot);

        const topCol = mix(topStriped, rosette, centerMed).toVar();
        topCol.assign(mix(topCol, goldBrass, clamp(outerPiping.add(centerRing), float(0.0), float(1.0))));

        // Side skirt: matching crimson/cream café drum stripes capped with top & bottom brass trim bands
        const bandRim = smoothstep(float(0.042), float(0.056), abs(py));
        const sideCol = mix(mix(crimson, warmCream, wedge), goldBrass, bandRim);

        const finalCol = mix(sideCol, topCol, topMask);
        const emblemGlow = clamp(centerRing.add(centerDot), float(0.0), float(1.0)).mul(topMask);
        return vec4(finalCol, emblemGlow);
      });

      const drum = computeDrum();
      m.colorNode = drum.xyz;
      // Subtle warm golden medallion sheen (<= 0.30, strictly <= 0.55!)
      const pulse = float(0.75).add(sin(uTime.mul(4.0)).mul(0.25));
      m.emissiveNode = vec3(0.30, 0.21, 0.06).mul(drum.w).mul(pulse);
      return m;
    })()
  );

  // --- SETPIECE 5: Bespoke Elevated Festival Bridge ---
  // Timber deck & authentic Parisian timber balustrades, woven burgundy-and-gold Grand Tour
  // carpet runner with tasseled fringe, warm hanging bunting flags & small glowing lantern bulbs!
  const BRIDGE_W = 1.80;
  const BRIDGE_L = 12.4;
  const BRIDGE_H = 1.05;
  const bridgeWoodGeo = trackGeo(
    owned,
    (() => {
      const tmpDeck = new THREE.BoxGeometry(BRIDGE_W, 0.12, BRIDGE_L);
      const tmpCurb = new THREE.BoxGeometry(0.11, 0.16, BRIDGE_L);
      const tmpLeg = new THREE.BoxGeometry(0.13, BRIDGE_H, 0.13);
      const tmpLanternPost = new THREE.CylinderGeometry(0.032, 0.038, 1.16, 8);
      const tmpHandrail = new THREE.BoxGeometry(0.075, 0.065, BRIDGE_L - 0.55);
      const tmpLowerRail = new THREE.BoxGeometry(0.055, 0.050, BRIDGE_L - 0.55);
      const tmpBaluster = new THREE.CylinderGeometry(0.019, 0.023, 0.54, 6);
      const tmpBrace = new THREE.BoxGeometry(0.08, 0.42, 0.08);

      const parts: StaticGeoPart[] = [
        { geo: tmpDeck, pos: [0, BRIDGE_H - 0.06, 0] },
        { geo: tmpCurb, pos: [-BRIDGE_W * 0.5 + 0.055, BRIDGE_H + 0.06, 0] },
        { geo: tmpCurb, pos: [BRIDGE_W * 0.5 - 0.055, BRIDGE_H + 0.06, 0] },
        // Timber balustrade handrails & lower rails on both sides
        { geo: tmpHandrail, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 0.68, 0] },
        { geo: tmpHandrail, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 0.68, 0] },
        { geo: tmpLowerRail, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 0.16, 0] },
        { geo: tmpLowerRail, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 0.16, 0] }
      ];

      // Turned timber balusters lining both balustrades
      const balusterCount = 17;
      for (let k = 0; k < balusterCount; k++) {
        const bz = ((k / (balusterCount - 1)) - 0.5) * (BRIDGE_L - 1.1);
        parts.push({ geo: tmpBaluster, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 0.42, bz] });
        parts.push({ geo: tmpBaluster, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 0.42, bz] });
      }

      const legZs = [-BRIDGE_L * 0.46, -BRIDGE_L * 0.16, BRIDGE_L * 0.16, BRIDGE_L * 0.46];
      for (const lz of legZs) {
        parts.push({ geo: tmpLeg, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H * 0.5, lz] });
        parts.push({ geo: tmpLeg, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H * 0.5, lz] });
        parts.push({ geo: tmpLanternPost, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 0.58, lz] });
        parts.push({ geo: tmpLanternPost, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 0.58, lz] });
        parts.push({ geo: tmpBrace, pos: [-BRIDGE_W * 0.5 + 0.20, BRIDGE_H - 0.22, lz], rot: [0, 0, -0.68] });
        parts.push({ geo: tmpBrace, pos: [BRIDGE_W * 0.5 - 0.20, BRIDGE_H - 0.22, lz], rot: [0, 0, 0.68] });
      }

      const baked = bakeStaticParts(parts);
      tmpDeck.dispose();
      tmpCurb.dispose();
      tmpLeg.dispose();
      tmpLanternPost.dispose();
      tmpHandrail.dispose();
      tmpLowerRail.dispose();
      tmpBaluster.dispose();
      tmpBrace.dispose();
      return baked;
    })()
  );

  // Small warm glowing lantern bulbs perched atop the bridge balustrade posts
  const bridgeLanternGeo = trackGeo(
    owned,
    (() => {
      const tmpBulb = new THREE.SphereGeometry(0.070, 10, 8);
      const parts: StaticGeoPart[] = [];
      const legZs = [-BRIDGE_L * 0.46, -BRIDGE_L * 0.16, BRIDGE_L * 0.16, BRIDGE_L * 0.46];
      for (const lz of legZs) {
        parts.push({ geo: tmpBulb, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 1.18, lz] });
        parts.push({ geo: tmpBulb, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 1.18, lz] });
      }
      const baked = bakeStaticParts(parts);
      tmpBulb.dispose();
      return baked;
    })()
  );
  const bridgeLanternMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.20, metalness: 0.0 });
      m.colorNode = vec3(1.0, 0.94, 0.74);
      m.emissiveNode = vec3(1.55, 1.02, 0.36);
      return m;
    })()
  );

  // Warm hanging festival bunting flags draped in catenary swags along both bridge balustrades!
  const bridgeBuntingGeo = trackGeo(
    owned,
    (() => {
      const tmpFlag = new THREE.ConeGeometry(0.115, 0.24, 3);
      tmpFlag.rotateX(Math.PI);
      const palette = ['#8F1D2C', '#FAF0D6', '#E5B647', '#22757A'];
      const legZs = [-BRIDGE_L * 0.46, -BRIDGE_L * 0.16, BRIDGE_L * 0.16, BRIDGE_L * 0.46];
      const parts: ColoredGeoPart[] = [];
      let colorCursor = 0;

      for (const side of [-1, 1]) {
        const bx = side * (BRIDGE_W * 0.5 - 0.04);
        for (let bay = 0; bay < legZs.length - 1; bay++) {
          const z0 = legZs[bay];
          const z1 = legZs[bay + 1];
          const flagsPerBay = 5;
          for (let f = 0; f < flagsPerBay; f++) {
            const u = (f + 0.5) / flagsPerBay;
            const fz = z0 + (z1 - z0) * u;
            const sag = Math.sin(u * Math.PI) * 0.22;
            parts.push({
              geo: tmpFlag,
              pos: [bx, BRIDGE_H + 1.00 - sag, fz],
              rot: [0, Math.PI * 0.5, 0],
              scale: [1.0, 1.0, 0.20],
              color: palette[colorCursor++ % palette.length]
            });
          }
        }
      }
      const baked = bakeColoredParts(parts);
      tmpFlag.dispose();
      return baked;
    })()
  );
  const bridgeBuntingMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.0
    })
  );

  // Woven burgundy-and-gold Grand Tour carpet runner with golden tasseled fringe!
  const RUNNER_W = 1.06;
  const RUNNER_L = BRIDGE_L - 0.22;
  const bridgeRunnerGeo = trackGeo(owned, new THREE.PlaneGeometry(RUNNER_W, RUNNER_L));
  bridgeRunnerGeo.rotateX(-Math.PI * 0.5);
  const bridgeRunnerMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({
        roughness: 0.78,
        metalness: 0.06,
        alphaTest: 0.35,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      });

      const computeCarpet = Fn(() => {
        const p = positionLocal;
        const uW = abs(p.x).div(RUNNER_W * 0.5); // 0 at center .. 1 at runner edge
        const halfLen = float(RUNNER_L * 0.5);
        const distEnd = halfLen.sub(abs(p.z)); // 0 at entry/exit ends

        // Woven textile herringbone micro-grain
        const weave = sin(p.x.mul(145.0).add(abs(sin(p.z.mul(95.0))).mul(2.0)))
          .mul(0.5)
          .add(0.5);

        // Fringe zone at both bridge ends (0.30m of individual golden carpet tassels!)
        const inFringe = step(distEnd, float(0.30));
        const tasselWave = sin(p.x.mul(138.0)).mul(0.5).add(0.5);
        const tasselLen = float(0.24).add(sin(p.x.mul(62.0)).mul(0.04));
        const tasselAlpha = smoothstep(float(0.32), float(0.52), tasselWave).mul(
          step(float(0.30).sub(tasselLen), distEnd)
        );
        const maskAlpha = mix(float(1.0), tasselAlpha, inFringe);

        // Rich royal burgundy velvet field + double woven gold brocade border strips
        const outerGoldBand = smoothstep(float(0.76), float(0.80), uW).mul(smoothstep(float(0.93), float(0.89), uW));
        const innerGoldPin = smoothstep(float(0.032), float(0.012), abs(uW.sub(0.68)));
        const endHemGold = smoothstep(float(0.38), float(0.34), distEnd).mul(step(float(0.30), distEnd));

        // Subtle forward-pointing woven gold diamond-chevron motif down center of carpet (+Z)
        const centerZone = smoothstep(float(0.58), float(0.46), uW).mul(step(float(0.36), distEnd));
        const chevCoord = fract(p.z.mul(0.85).add(abs(p.x).mul(1.55)));
        const chevMotif = smoothstep(float(0.34), float(0.42), chevCoord)
          .mul(smoothstep(float(0.56), float(0.48), chevCoord))
          .mul(centerZone);

        const goldThreadMask = clamp(
          outerGoldBand.add(innerGoldPin).add(endHemGold).add(chevMotif.mul(0.82)).add(inFringe),
          float(0.0),
          float(1.0)
        );

        const burgundyVelvet = mix(vec3(0.42, 0.08, 0.13), vec3(0.56, 0.12, 0.18), weave);
        const goldBrocade = mix(vec3(0.74, 0.56, 0.22), vec3(0.94, 0.78, 0.38), weave);
        const col = mix(burgundyVelvet, goldBrocade, goldThreadMask);

        return vec4(col, maskAlpha);
      });

      const carpet = computeCarpet();
      m.colorNode = carpet.xyz;
      m.opacityNode = carpet.w;
      // Subtle woven gold thread sheen strictly <= 0.30!
      const p = positionLocal;
      const uW = abs(p.x).div(RUNNER_W * 0.5);
      const borderShine = smoothstep(float(0.76), float(0.82), uW).mul(smoothstep(float(0.93), float(0.88), uW));
      const chevShine = smoothstep(float(0.58), float(0.46), uW)
        .mul(smoothstep(float(0.36), float(0.44), fract(p.z.mul(0.85).add(abs(p.x).mul(1.55)))))
        .mul(smoothstep(float(0.55), float(0.47), fract(p.z.mul(0.85).add(abs(p.x).mul(1.55)))));
      m.emissiveNode = vec3(0.28, 0.20, 0.05).mul(clamp(borderShine.add(chevShine), float(0.0), float(1.0)));
      return m;
    })()
  );

  // --- SETPIECE 6: Rolling Wooden European Bakery Cart ---
  const cartBodyGeo = trackGeo(
    owned,
    (() => {
      const tmpBed = new THREE.BoxGeometry(0.86, 0.36, 0.72);
      const tmpHandle = new THREE.CylinderGeometry(0.022, 0.022, 0.52, 8);
      tmpHandle.rotateZ(Math.PI * 0.5);
      const tmpRail = new THREE.BoxGeometry(0.92, 0.06, 0.06);
      const baked = bakeStaticParts([
        { geo: tmpBed, pos: [0, 0.48, 0] },
        { geo: tmpRail, pos: [0, 0.68, -0.34] },
        { geo: tmpRail, pos: [0, 0.68, 0.34] },
        { geo: tmpHandle, pos: [0.64, 0.56, -0.24] },
        { geo: tmpHandle, pos: [0.64, 0.56, 0.24] }
      ]);
      tmpBed.dispose();
      tmpHandle.dispose();
      tmpRail.dispose();
      return baked;
    })()
  );
  const cartGoodsGeo = trackGeo(
    owned,
    (() => {
      const tmpSack = new THREE.SphereGeometry(0.22, 12, 10);
      tmpSack.scale(1.15, 0.85, 0.92);
      const tmpBaguette = new THREE.CapsuleGeometry(0.055, 0.36, 6, 10);
      const baked = bakeStaticParts([
        { geo: tmpSack, pos: [-0.14, 0.68, -0.06] },
        { geo: tmpSack, pos: [0.16, 0.66, 0.08] },
        { geo: tmpBaguette, pos: [-0.22, 0.76, 0.18], rot: [0.32, 0.2, 0.45] },
        { geo: tmpBaguette, pos: [-0.05, 0.79, 0.20], rot: [0.22, -0.1, 0.32] }
      ]);
      tmpSack.dispose();
      tmpBaguette.dispose();
      return baked;
    })()
  );
  const cartGoodsMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#E8C48B', roughness: 0.76, metalness: 0.0 })
  );
  const cartWheelGeo = trackGeo(
    owned,
    (() => {
      const tmpRim = new THREE.TorusGeometry(0.28, 0.032, 10, 20);
      const tmpSpoke = new THREE.CylinderGeometry(0.014, 0.014, 0.54, 6);
      const baked = bakeStaticParts([
        { geo: tmpRim },
        { geo: tmpSpoke, rot: [0, 0, 0] },
        { geo: tmpSpoke, rot: [0, 0, Math.PI / 3] },
        { geo: tmpSpoke, rot: [0, 0, (Math.PI * 2) / 3] }
      ]);
      tmpRim.dispose();
      tmpSpoke.dispose();
      return baked;
    })()
  );

  // --- Articulated Instanced Street Pigeons (4 lean InstancedMesh draw calls for all 48 birds!) ---
  const pigeonMergedBodyGeo = trackGeo(
    owned,
    (() => {
      const tmpTorso = new THREE.SphereGeometry(0.088, 12, 10);
      tmpTorso.scale(0.86, 0.88, 1.38);
      const tmpBelly = new THREE.SphereGeometry(0.068, 10, 8);
      tmpBelly.scale(0.82, 0.76, 1.12);
      const tmpNeck = new THREE.CylinderGeometry(0.042, 0.058, 0.075, 10);
      const tmpTail = new THREE.BoxGeometry(0.088, 0.014, 0.135);
      const tmpLeg = new THREE.CylinderGeometry(0.006, 0.006, 0.075, 5);
      const baked = bakeColoredParts([
        { geo: tmpTorso, pos: [0, 0.125, 0], color: '#838E9B' },
        { geo: tmpBelly, pos: [0, 0.102, 0.012], color: '#C4CCD6' },
        { geo: tmpNeck, pos: [0, 0.195, 0.075], rot: [0.25, 0, 0], color: '#3A7460' },
        { geo: tmpTail, pos: [0, 0.105, -0.145], rot: [-0.18, 0, 0], color: '#4B5462' },
        { geo: tmpLeg, pos: [-0.028, 0.038, 0], color: '#E07A3E' },
        { geo: tmpLeg, pos: [0.028, 0.038, 0], color: '#E07A3E' }
      ]);
      tmpTorso.dispose();
      tmpBelly.dispose();
      tmpNeck.dispose();
      tmpTail.dispose();
      tmpLeg.dispose();
      return baked;
    })()
  );

  const pigeonMergedHeadGeo = trackGeo(
    owned,
    (() => {
      const tmpSkull = new THREE.SphereGeometry(0.044, 10, 8);
      const tmpBeak = new THREE.ConeGeometry(0.013, 0.044, 6);
      tmpBeak.rotateX(Math.PI * 0.5);
      const tmpEye = new THREE.SphereGeometry(0.008, 6, 5);
      const baked = bakeColoredParts([
        { geo: tmpSkull, pos: [0, 0, 0], color: '#838E9B' },
        { geo: tmpBeak, pos: [0, -0.005, 0.052], color: '#E87E3C' },
        { geo: tmpEye, pos: [-0.032, 0.012, 0.025], color: '#15181C' },
        { geo: tmpEye, pos: [0.032, 0.012, 0.025], color: '#15181C' }
      ]);
      tmpSkull.dispose();
      tmpBeak.dispose();
      tmpEye.dispose();
      return baked;
    })()
  );

  const makeMergedPigeonWingGeo = (side: 1 | -1): THREE.BufferGeometry => {
    const tmpWing = createPigeonWingGeometry(side);
    const tmpCovert = new THREE.SphereGeometry(0.054, 8, 6);
    tmpCovert.scale(1.5, 0.28, 0.95);
    const baked = bakeColoredParts([
      { geo: tmpWing, pos: [0, 0, 0], color: '#4B5462' },
      { geo: tmpCovert, pos: [side * 0.08, 0.006, 0.008], color: '#838E9B' }
    ]);
    tmpWing.dispose();
    tmpCovert.dispose();
    return baked;
  };
  const pigeonMergedWingLGeo = trackGeo(owned, makeMergedPigeonWingGeo(1));
  const pigeonMergedWingRGeo = trackGeo(owned, makeMergedPigeonWingGeo(-1));

  const pigeonMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.06
    })
  );

  // --- VFX Particle Geometries & Lens-Faded Materials (Opus P0-3 + Astra P0.8) ---
  const vfxSparkleGeo = trackGeo(owned, createSparkleStarGeometry(0.030, 0.046));
  const vfxDropGeo = trackGeo(owned, createWaterDropGeometry());
  const vfxFeatherGeo = trackGeo(owned, createFeatherGeometry());
  const vfxPetalGeo = trackGeo(owned, createFlowerPetalGeometry());

  const goldSparkleVfxMat = trackMat(owned, createVfxSparkleMaterial('#FFE482', [0.54, 0.40, 0.10]));
  const rubySparkleVfxMat = trackMat(owned, createVfxSparkleMaterial('#F44252', [0.52, 0.12, 0.10]));
  const aquaSparkleVfxMat = trackMat(owned, createVfxSparkleMaterial('#6DF0FF', [0.14, 0.48, 0.54]));
  const emeraldSparkleVfxMat = trackMat(owned, createVfxSparkleMaterial('#5CE882', [0.14, 0.50, 0.22]));
  const whiteSparkleVfxMat = trackMat(owned, createVfxSparkleMaterial('#F8FBFF', [0.50, 0.52, 0.55]));

  const vfxDropMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({
        color: new THREE.Color('#B4E2FF'),
        roughness: 0.05,
        metalness: 0.02,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        transparent: true,
        depthWrite: false
      });
      const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
      m.emissiveNode = vec3(0.24, 0.40, 0.52).mul(lensFade);
      m.opacityNode = float(0.82).mul(lensFade);
      return m;
    })()
  );

  const vfxFeatherMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({
        color: new THREE.Color('#EDF1F6'),
        roughness: 0.42,
        metalness: 0.0,
        iridescence: 0.72,
        sheen: 0.65,
        sheenColor: new THREE.Color('#CBE8FF'),
        sheenRoughness: 0.45,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false
      });
      const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
      m.opacityNode = float(0.94).mul(lensFade);
      return m;
    })()
  );

  const vfxPetalMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({
        color: new THREE.Color('#FFFFFF'),
        roughness: 0.42,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false
      });
      const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
      m.emissiveNode = vec3(0.22, 0.12, 0.10).mul(lensFade);
      m.opacityNode = float(0.92).mul(lensFade);
      return m;
    })()
  );

  const PETAL_PALETTE = [
    new THREE.Color('#FF8AA8'), // Parisian rose pink
    new THREE.Color('#FFB8C6'), // soft blush petal
    new THREE.Color('#FFD96E'), // warm Flow gold
    new THREE.Color('#FFF2CC'), // cream blossom
    new THREE.Color('#F26386')  // lively coral-rose
  ];

  // Soft billowing smoke/dust pool using instanced SpriteNodeMaterial (replaces opaque Icosahedron balls!)
  const smokePosScaleData = new Float32Array(SMOKE_SPRITE_POOL_SIZE * 4);
  const smokeParamData = new Float32Array(SMOKE_SPRITE_POOL_SIZE * 4);
  const smokePosScaleAttr = new THREE.InstancedBufferAttribute(smokePosScaleData, 4);
  smokePosScaleAttr.setUsage(THREE.DynamicDrawUsage);
  const smokeParamAttr = new THREE.InstancedBufferAttribute(smokeParamData, 4);
  smokeParamAttr.setUsage(THREE.DynamicDrawUsage);

  const smokePosScaleNode = instancedBufferAttribute(smokePosScaleAttr) as unknown as ReturnType<typeof vec4>;
  const smokeParamNode = instancedBufferAttribute(smokeParamAttr) as unknown as ReturnType<typeof vec4>;

  const smokeMat = trackMat(
    owned,
    (() => {
      const m = new THREE.SpriteNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        fog: true
      });
      m.positionNode = smokePosScaleNode.xyz;
      m.scaleNode = smokePosScaleNode.w;
      m.rotationNode = smokeParamNode.y;

      // Soft billowing radial cloud contour with procedural puff noise & near-camera lens fade (alpha <= 0.42!)
      const computeSmoke = Fn(() => {
        const p = uv().sub(vec2(0.5, 0.5));
        const r = length(p).mul(2.0);
        const ang = atan(p.y, p.x);
        const seed = smokeParamNode.z;

        const lobe1 = sin(ang.mul(3.0).add(seed)).mul(0.085);
        const lobe2 = cos(ang.mul(5.0).sub(seed.mul(1.73))).mul(0.055);
        const billow = sin(p.x.mul(13.0).add(seed)).mul(cos(p.y.mul(13.0).sub(seed.mul(0.8)))).mul(0.075);

        const softEdge = smoothstep(float(0.98), float(0.12), r.add(lobe1).add(lobe2).add(billow));
        const puffDensity = softEdge.mul(softEdge);

        const lensFade = smoothstep(float(1.2), float(2.8), positionView.z.negate());
        const alpha = clamp(puffDensity.mul(smokeParamNode.x).mul(lensFade), float(0.0), float(0.42));

        // Pixar top-lit cloud volume shading tinted gently by active district theme (or steam-white mix)
        const topLight = smoothstep(float(-0.42), float(0.42), p.y);
        const roadDustCol = uDustTint;
        const steamCol = mix(vec3(0.90, 0.92, 0.96), uDustTint, float(0.28));
        const baseCol = mix(roadDustCol, steamCol, smokeParamNode.w);
        const shadedCol = baseCol.mul(mix(vec3(0.78, 0.78, 0.84), vec3(1.06, 1.04, 1.00), topLight));

        return vec4(shadedCol, alpha);
      });

      const smokeSample = computeSmoke();
      m.colorNode = smokeSample.xyz;
      m.opacityNode = smokeSample.w;
      return m;
    })()
  );

  // ==========================================================================
  // 2. PRE-ALLOCATE INSTANCED BATCHES & POOLS
  // ==========================================================================

  const initInstancedMesh = (
    parent: THREE.Group,
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    capacity: number,
    castShadow: boolean,
    receiveShadow: boolean,
    renderOrder = 0,
    withColors = false
  ): THREE.InstancedMesh => {
    const inst = new THREE.InstancedMesh(geo, mat, capacity);
    inst.name = name;
    inst.castShadow = castShadow;
    inst.receiveShadow = receiveShadow;
    inst.frustumCulled = false;
    inst.renderOrder = renderOrder;
    _matA.identity();
    for (let i = 0; i < capacity; i++) {
      inst.setMatrixAt(i, _matA);
      if (withColors) {
        inst.setColorAt(i, PETAL_PALETTE[i % PETAL_PALETTE.length]);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (withColors && inst.instanceColor) {
      inst.instanceColor.needsUpdate = true;
    }
    inst.count = 0;
    inst.visible = false;
    parent.add(inst);
    return trackInst(owned, inst);
  };

  // --- 2A. Instanced Orchard Apples (4 draw calls total instead of 192!) ---
  const appleGroup = new THREE.Group();
  appleGroup.name = 'AppleInstancedPool';
  root.add(appleGroup);

  const appleFruitInst = initInstancedMesh(appleGroup, 'AppleFruits', appleGeo, appleMat, APPLE_POOL_SIZE, true, true);
  const appleStemInst = initInstancedMesh(appleGroup, 'AppleStems', stemGeo, stemMat, APPLE_POOL_SIZE, false, false);
  const appleLeafInst = initInstancedMesh(appleGroup, 'AppleLeaves', appleLeafGeo, appleLeafMat, APPLE_POOL_SIZE, false, false);
  const appleHaloInst = initInstancedMesh(appleGroup, 'AppleHalos', haloGeo, appleHaloMat, APPLE_POOL_SIZE, false, false, 2);

  // --- 2B. Instanced Golden Croissants (3 draw calls total instead of 60!) ---
  const croissantGroup = new THREE.Group();
  croissantGroup.name = 'CroissantInstancedPool';
  root.add(croissantGroup);

  const croissantBodyInst = initInstancedMesh(croissantGroup, 'CroissantBodies', croissantGeo, croissantMat, CROISSANT_POOL_SIZE, true, true);
  const croissantHaloInst = initInstancedMesh(croissantGroup, 'CroissantHalos', haloGeo, croissantHaloMat, CROISSANT_POOL_SIZE, false, false, 2);
  const croissantSparkleInst = initInstancedMesh(
    croissantGroup,
    'CroissantOrbitSparkles',
    orbitSparkleGeo,
    croissantOrbitSparkleMat,
    CROISSANT_POOL_SIZE * 3,
    false,
    false,
    3
  );

  // --- 2C. Wooden Market Crate Pool ---
  const crateGroup = new THREE.Group();
  crateGroup.name = 'CratePool';
  root.add(crateGroup);
  const cratePool: ObstacleSlot[] = [];

  for (let i = 0; i < CRATE_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const core = new THREE.Mesh(crateCoreGeo, crateInteriorMat);
    core.castShadow = true;
    core.receiveShadow = true;
    body.add(core);

    const trim = new THREE.Mesh(crateTrimGeo, crateTrimMat);
    trim.castShadow = true;
    trim.receiveShadow = true;
    body.add(trim);

    const slats = new THREE.Mesh(crateWoodSlatsGeo, crateWoodMat);
    slats.castShadow = true;
    slats.receiveShadow = true;
    body.add(slats);

    const stencilSlats = new THREE.Mesh(crateStencilSlatsGeo, crateStencilMat);
    stencilSlats.castShadow = true;
    stencilSlats.receiveShadow = true;
    body.add(stencilSlats);

    slotRoot.add(body);
    crateGroup.add(slotRoot);
    cratePool.push({ root: slotRoot, body, shadowMeshes: [core, trim, slats, stencilSlats], shadowEnabled: true });
  }

  // --- 2D. Oak Wine Barrel Pool ---
  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'BarrelPool';
  root.add(barrelGroup);
  const barrelPool: ObstacleSlot[] = [];

  for (let i = 0; i < BARREL_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const staves = new THREE.Mesh(barrelBodyGeo, barrelWoodMat);
    staves.castShadow = true;
    staves.receiveShadow = true;
    body.add(staves);

    const hoops = new THREE.Mesh(barrelHoopsGeo, barrelHoopMat);
    hoops.castShadow = true;
    hoops.receiveShadow = true;
    body.add(hoops);

    const bung = new THREE.Mesh(barrelBungGeo, crateTrimMat);
    bung.castShadow = false;
    bung.receiveShadow = true;
    body.add(bung);

    slotRoot.add(body);
    barrelGroup.add(slotRoot);
    barrelPool.push({ root: slotRoot, body, shadowMeshes: [staves, hoops], shadowEnabled: true });
  }

  // --- 2E. Café Bistro A-Frame Sign Pool ---
  const signGroup = new THREE.Group();
  signGroup.name = 'SignPool';
  root.add(signGroup);
  const signPool: ObstacleSlot[] = [];

  for (let i = 0; i < SIGN_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const frame = new THREE.Mesh(signWoodGeo, signWoodMat);
    frame.castShadow = true;
    frame.receiveShadow = true;
    body.add(frame);

    const slateBack = new THREE.Mesh(signSlateBackGeo, signSlateEdgeMat);
    slateBack.castShadow = true;
    slateBack.receiveShadow = true;
    body.add(slateBack);

    const chalkFaces = new THREE.Mesh(signChalkFacesGeo, signChalkMat);
    chalkFaces.castShadow = false;
    chalkFaces.receiveShadow = true;
    body.add(chalkFaces);

    const brass = new THREE.Mesh(signBrassGeo, signBrassMat);
    brass.castShadow = false;
    body.add(brass);

    slotRoot.add(body);
    signGroup.add(slotRoot);
    signPool.push({ root: slotRoot, body, shadowMeshes: [frame, slateBack], shadowEnabled: true });
  }

  // --- 2F. Sparkling Morning Puddle Pool ---
  const puddleGroup = new THREE.Group();
  puddleGroup.name = 'PuddlePool';
  root.add(puddleGroup);
  const puddlePool: ObstacleSlot[] = [];

  for (let i = 0; i < PUDDLE_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const disc = new THREE.Mesh(puddleGeo, puddleMat);
    disc.castShadow = false;
    disc.receiveShadow = true;
    disc.renderOrder = 1;
    body.add(disc);

    slotRoot.add(body);
    puddleGroup.add(slotRoot);
    puddlePool.push({ root: slotRoot, body, shadowMeshes: [], shadowEnabled: false });
  }

  // --- 2F2. Bespoke Parisian Wooden Jump Ramp Pool ---
  const rampGroup = new THREE.Group();
  rampGroup.name = 'RampPool';
  root.add(rampGroup);
  const rampPool: ObstacleSlot[] = [];
  for (let i = 0; i < RAMP_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const deck = new THREE.Mesh(rampDeckGeo, rampDeckMat);
    deck.position.set(0, RAMP_H * 0.5, 0);
    deck.rotation.x = -rampPitch;
    deck.castShadow = true;
    deck.receiveShadow = true;
    body.add(deck);

    const trimBoards = new THREE.Mesh(rampBurgundyGeo, rampBurgundyMat);
    trimBoards.castShadow = true;
    trimBoards.receiveShadow = true;
    body.add(trimBoards);

    const brassLip = new THREE.Mesh(rampBrassLipGeo, gleamingBrassMat);
    brassLip.castShadow = false;
    brassLip.receiveShadow = true;
    body.add(brassLip);

    const frame = new THREE.Mesh(rampFrameGeo, crateWoodMat);
    frame.castShadow = true;
    frame.receiveShadow = true;
    body.add(frame);

    for (const side of [-1, 1]) {
      const flag = new THREE.Mesh(rampPennantGeo, rampPennantMat);
      flag.position.set(side * (RAMP_W * 0.5 - 0.048), RAMP_H + 0.58, RAMP_L * 0.5 - 0.06);
      flag.rotation.y = side > 0 ? 0.18 : Math.PI - 0.18;
      flag.castShadow = false;
      body.add(flag);
    }

    slotRoot.add(body);
    rampGroup.add(slotRoot);
    rampPool.push({ root: slotRoot, body, shadowMeshes: [deck, trimBoards, frame], shadowEnabled: true });
  }

  // --- 2F3. Bespoke Bistro Spring Pad Pool ---
  const springGroup = new THREE.Group();
  springGroup.name = 'SpringPool';
  root.add(springGroup);
  const springPool: SpringSlot[] = [];
  for (let i = 0; i < SPRING_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const base = new THREE.Mesh(springBaseGeo, signWoodMat);
    base.position.y = 0.03;
    base.castShadow = true;
    base.receiveShadow = true;
    body.add(base);

    const coils = new THREE.Mesh(springCoilGeo, signBrassMat);
    coils.castShadow = false;
    body.add(coils);

    const topDisc = new THREE.Mesh(springPadGeo, springPadMat);
    topDisc.position.y = 0.26;
    topDisc.castShadow = true;
    topDisc.receiveShadow = true;
    body.add(topDisc);

    slotRoot.add(body);
    springGroup.add(slotRoot);
    springPool.push({ root: slotRoot, body, topDisc, coils, shadowMeshes: [base, topDisc], shadowEnabled: true });
  }

  // --- 2F4. Bespoke Elevated Festival Bridge Pool ---
  const bridgeGroup = new THREE.Group();
  bridgeGroup.name = 'BridgePool';
  root.add(bridgeGroup);
  const bridgePool: ObstacleSlot[] = [];
  for (let i = 0; i < BRIDGE_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const wood = new THREE.Mesh(bridgeWoodGeo, crateWoodMat);
    wood.castShadow = true;
    wood.receiveShadow = true;
    body.add(wood);

    const runner = new THREE.Mesh(bridgeRunnerGeo, bridgeRunnerMat);
    runner.position.y = BRIDGE_H + 0.010;
    runner.castShadow = false;
    runner.receiveShadow = true;
    body.add(runner);

    const bunting = new THREE.Mesh(bridgeBuntingGeo, bridgeBuntingMat);
    bunting.castShadow = false;
    body.add(bunting);

    const lanterns = new THREE.Mesh(bridgeLanternGeo, bridgeLanternMat);
    lanterns.castShadow = false;
    body.add(lanterns);

    slotRoot.add(body);
    bridgeGroup.add(slotRoot);
    bridgePool.push({ root: slotRoot, body, shadowMeshes: [wood], shadowEnabled: true });
  }

  // --- 2F5. Bespoke Speed Boost Pad Pool (castShadow = false!) ---
  const boostPadGroup = new THREE.Group();
  boostPadGroup.name = 'BoostPadPool';
  root.add(boostPadGroup);
  const boostPadPool: ObstacleSlot[] = [];
  for (let i = 0; i < BOOST_PAD_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const pad = new THREE.Mesh(boostPadGeo, boostPadMat);
    pad.position.y = 0.013;
    pad.castShadow = false;
    pad.receiveShadow = true;
    body.add(pad);

    slotRoot.add(body);
    boostPadGroup.add(slotRoot);
    boostPadPool.push({ root: slotRoot, body, shadowMeshes: [], shadowEnabled: false });
  }

  // --- 2F6. Bespoke Parisian Overhead Trick Hoop Pool (castShadow = false!) ---
  const ringGroup = new THREE.Group();
  ringGroup.name = 'RingPool';
  root.add(ringGroup);
  const ringPool: RingSlot[] = [];
  for (let i = 0; i < RING_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;

    const posts = new THREE.Group();
    const postsMesh = new THREE.Mesh(ringPostsGeo, ringPostsMat);
    postsMesh.castShadow = false;
    postsMesh.receiveShadow = true;
    posts.add(postsMesh);
    slotRoot.add(posts);

    const body = new THREE.Group();
    const hoop = new THREE.Mesh(ringTorusGeo, ringTorusMat);
    hoop.castShadow = false;
    body.add(hoop);

    const laurels = new THREE.Mesh(ringLaurelGeo, ringLaurelMat);
    laurels.castShadow = false;
    body.add(laurels);

    const blossoms = new THREE.Mesh(ringBlossomGeo, ringBlossomMat);
    blossoms.castShadow = false;
    body.add(blossoms);

    const bulbs = new THREE.Mesh(ringBulbsGeo, ringFestoonBulbMat);
    bulbs.castShadow = false;
    body.add(bulbs);

    slotRoot.add(body);
    ringGroup.add(slotRoot);
    ringPool.push({ root: slotRoot, body, posts, shadowMeshes: [], shadowEnabled: false });
  }

  // --- 2F7. Rolling Wooden European Bakery Cart Pool ---
  const cartGroup = new THREE.Group();
  cartGroup.name = 'CartPool';
  root.add(cartGroup);
  const cartPool: CartSlot[] = [];
  for (let i = 0; i < CART_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const bed = new THREE.Mesh(cartBodyGeo, crateWoodMat);
    bed.castShadow = true;
    bed.receiveShadow = true;
    body.add(bed);

    const goods = new THREE.Mesh(cartGoodsGeo, cartGoodsMat);
    goods.castShadow = true;
    goods.receiveShadow = true;
    body.add(goods);

    const wheelL = new THREE.Mesh(cartWheelGeo, crateTrimMat);
    wheelL.position.set(0, 0.29, -0.40);
    wheelL.castShadow = true;
    body.add(wheelL);

    const wheelR = new THREE.Mesh(cartWheelGeo, crateTrimMat);
    wheelR.position.set(0, 0.29, 0.40);
    wheelR.castShadow = true;
    body.add(wheelR);

    slotRoot.add(body);
    cartGroup.add(slotRoot);
    cartPool.push({
      root: slotRoot,
      body,
      wheelL,
      wheelR,
      shadowMeshes: [bed, goods, wheelL, wheelR],
      shadowEnabled: true
    });
  }

  // --- 2G. Articulated Instanced Street Pigeon Batches (4 draw calls for all 48 birds!) ---
  const pigeonGroup = new THREE.Group();
  pigeonGroup.name = 'PigeonInstancedPool';
  root.add(pigeonGroup);

  const pigeonBodyInst = initInstancedMesh(pigeonGroup, 'PigeonBodies', pigeonMergedBodyGeo, pigeonMat, MAX_PIGEON_INSTANCES, false, true);
  const pigeonHeadInst = initInstancedMesh(pigeonGroup, 'PigeonHeads', pigeonMergedHeadGeo, pigeonMat, MAX_PIGEON_INSTANCES, false, false);
  const pigeonWingLInst = initInstancedMesh(pigeonGroup, 'PigeonWingsL', pigeonMergedWingLGeo, pigeonMat, MAX_PIGEON_INSTANCES, false, false);
  const pigeonWingRInst = initInstancedMesh(pigeonGroup, 'PigeonWingsR', pigeonMergedWingRGeo, pigeonMat, MAX_PIGEON_INSTANCES, false, false);

  // --- 2H. Instanced Gameplay VFX Particle Pools + Soft Billowing Smoke Sprite Pool ---
  const vfxGroup = new THREE.Group();
  vfxGroup.name = 'GameplayVFXInstancedPool';
  root.add(vfxGroup);

  const makeVfxPool = (
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    capacity: number,
    renderOrder: number,
    hasPalette = false
  ): InstancedParticlePool => ({
    inst: initInstancedMesh(vfxGroup, name, geo, mat, capacity, false, false, renderOrder, hasPalette),
    particles: createMeshParticleArray(capacity),
    cursor: 0,
    hasPalette
  });

  // Pool indices: 0=gold, 1=ruby, 2=water, 3=feather, 4=aqua, 5=emerald, 6=petal, 7=white
  const POOL_GOLD = 0;
  const POOL_RUBY = 1;
  const POOL_WATER = 2;
  const POOL_FEATHER = 3;
  const POOL_AQUA = 4;
  const POOL_EMERALD = 5;
  const POOL_PETAL = 6;
  const POOL_WHITE = 7;

  const meshParticlePools: InstancedParticlePool[] = [
    makeVfxPool('VfxGoldSparkles', vfxSparkleGeo, goldSparkleVfxMat, SPARKLE_GOLD_POOL_SIZE, 4),
    makeVfxPool('VfxRubySparkles', vfxSparkleGeo, rubySparkleVfxMat, SPARKLE_RUBY_POOL_SIZE, 4),
    makeVfxPool('VfxWaterDrops', vfxDropGeo, vfxDropMat, WATER_DROP_POOL_SIZE, 4),
    makeVfxPool('VfxFeathers', vfxFeatherGeo, vfxFeatherMat, FEATHER_POOL_SIZE, 4),
    makeVfxPool('VfxAquaSparkles', vfxSparkleGeo, aquaSparkleVfxMat, SPARKLE_AQUA_POOL_SIZE, 4),
    makeVfxPool('VfxEmeraldSparkles', vfxSparkleGeo, emeraldSparkleVfxMat, SPARKLE_EMERALD_POOL_SIZE, 4),
    makeVfxPool('VfxFlowPetals', vfxPetalGeo, vfxPetalMat, PETAL_POOL_SIZE, 4, true),
    makeVfxPool('VfxWhiteSparkles', vfxSparkleGeo, whiteSparkleVfxMat, SPARKLE_WHITE_POOL_SIZE, 4)
  ];

  // --- 2H2. Pooled Predicted Touchdown Landing Marker Ring (Opus T2-3, zero runtime allocations!) ---
  const uLandingPogo = uniform(0.0);
  const uLandingAlpha = uniform(0.0);
  const landingMarkerGeo = trackGeo(owned, new THREE.PlaneGeometry(1.70, 1.70));
  landingMarkerGeo.rotateX(-Math.PI * 0.5);
  const landingMarkerMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const r = length(positionLocal.xz);
      const pogoPulse = float(1.0).add(sin(uTime.mul(16.0)).mul(0.085).mul(uLandingPogo));
      const baseR = mix(float(0.46), float(0.58), uLandingPogo).mul(pogoPulse);
      const ringBand = float(1.0).sub(smoothstep(float(0.032), float(0.092), abs(r.sub(baseR))));
      const ringCore = float(1.0).sub(smoothstep(float(0.010), float(0.040), abs(r.sub(baseR))));
      const pogoBullseye = float(1.0)
        .sub(smoothstep(float(0.018), float(0.052), abs(r.sub(0.24))))
        .mul(uLandingPogo)
        .mul(0.85);
      const innerFill = smoothstep(baseR, float(0.06), r).mul(mix(float(0.14), float(0.24), uLandingPogo));
      const ringMask = clamp(ringBand.add(pogoBullseye).add(innerFill), float(0.0), float(1.0));
      const lensFade = smoothstep(float(1.1), float(2.4), positionView.z.negate());
      const curbClip = float(1.0).sub(smoothstep(float(2.72), float(2.94), abs(positionWorld.x)));
      const warmWhite = vec3(1.0, 0.96, 0.86);
      const brightGold = mix(vec3(1.10, 0.80, 0.14), vec3(1.24, 1.06, 0.42), ringCore);
      m.colorNode = mix(warmWhite, brightGold, uLandingPogo);
      const peakAlpha = mix(float(0.58), float(0.84), uLandingPogo);
      m.opacityNode = ringMask.mul(curbClip).mul(lensFade).mul(peakAlpha).mul(uLandingAlpha);
      return m;
    })()
  );
  const landingMarkerMesh = new THREE.Mesh(landingMarkerGeo, landingMarkerMat);
  landingMarkerMesh.name = 'PredictedLandingMarker';
  landingMarkerMesh.visible = false;
  landingMarkerMesh.renderOrder = 3;
  root.add(landingMarkerMesh);

  // Instanced SpriteNodeMaterial Smoke/Dust Pool
  const smokeParticles = createSmokeParticleArray(SMOKE_SPRITE_POOL_SIZE);
  let smokeCursor = 0;
  const smokeSprite = new THREE.Sprite(smokeMat);
  smokeSprite.name = 'VfxSmokeSprites';
  smokeSprite.count = 0;
  smokeSprite.visible = false;
  smokeSprite.frustumCulled = false;
  smokeSprite.renderOrder = 3;
  vfxGroup.add(smokeSprite);

  // --- 2I. Grand Tour Finish-Line Festival Archway (hidden when finishArchZ === null) ---
  const finishArchRoot = new THREE.Group();
  finishArchRoot.name = 'FinishFestivalArchway';
  finishArchRoot.visible = false;
  root.add(finishArchRoot);

  const archPillarX = 3.04;
  const archSpan = archPillarX * 2 + 0.56;
  const archBeamY = 4.65;

  const archBaseGeo = trackGeo(owned, new THREE.BoxGeometry(0.68, 0.34, 0.68));
  const archPillarGeo = trackGeo(owned, new THREE.BoxGeometry(0.36, 4.95, 0.36));
  const archCapGeo = trackGeo(owned, new THREE.BoxGeometry(0.56, 0.24, 0.56));
  const archBeamGeo = trackGeo(owned, new THREE.BoxGeometry(archSpan, 0.34, 0.42));
  const archTopFinialGeo = trackGeo(owned, new THREE.SphereGeometry(0.18, 12, 10));
  const archCollarGeo = trackGeo(owned, new THREE.BoxGeometry(0.46, 0.14, 0.46));
  const archArmGeo = trackGeo(owned, new THREE.BoxGeometry(0.48, 0.06, 0.06));
  const archLanternGeo = trackGeo(owned, new THREE.SphereGeometry(0.19, 12, 10));
  const archLanternCapGeo = trackGeo(owned, new THREE.ConeGeometry(0.24, 0.16, 8));
  const archWoodMat = trackMat(owned, createOakCrateMaterial(false, '#6B3E22'));
  const archBrassMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({ color: '#E2B24C', roughness: 0.22, metalness: 0.90, clearcoat: 0.35 })
  );

  const archShadowMeshes: THREE.Mesh[] = [];
  let archShadowEnabled = true;

  for (const side of [-1, 1]) {
    const px = side * archPillarX;
    const base = new THREE.Mesh(archBaseGeo, archWoodMat);
    base.position.set(px, 0.17, 0);
    base.castShadow = true;
    base.receiveShadow = true;
    finishArchRoot.add(base);
    archShadowMeshes.push(base);

    const pillar = new THREE.Mesh(archPillarGeo, archWoodMat);
    pillar.position.set(px, 2.65, 0);
    pillar.castShadow = true;
    pillar.receiveShadow = true;
    finishArchRoot.add(pillar);
    archShadowMeshes.push(pillar);

    const cap = new THREE.Mesh(archCapGeo, archBrassMat);
    cap.position.set(px, 5.14, 0);
    cap.castShadow = false;
    finishArchRoot.add(cap);

    const finial = new THREE.Mesh(archTopFinialGeo, archBrassMat);
    finial.position.set(px, 5.44, 0);
    finial.castShadow = false;
    finishArchRoot.add(finial);

    const collar = new THREE.Mesh(archCollarGeo, archBrassMat);
    collar.position.set(px, 2.95, 0);
    collar.castShadow = false;
    finishArchRoot.add(collar);

    const arm = new THREE.Mesh(archArmGeo, archBrassMat);
    arm.position.set(px - side * 0.32, 3.05, 0);
    arm.castShadow = false;
    finishArchRoot.add(arm);

    const lantern = new THREE.Mesh(archLanternGeo, bridgeLanternMat);
    lantern.position.set(px - side * 0.52, 2.86, 0);
    lantern.castShadow = false;
    finishArchRoot.add(lantern);

    const lanternCap = new THREE.Mesh(archLanternCapGeo, archBrassMat);
    lanternCap.position.set(px - side * 0.52, 3.06, 0);
    lanternCap.castShadow = false;
    finishArchRoot.add(lanternCap);
  }

  const topBeam = new THREE.Mesh(archBeamGeo, archWoodMat);
  topBeam.position.set(0, archBeamY + 0.32, 0);
  topBeam.castShadow = true;
  finishArchRoot.add(topBeam);
  archShadowMeshes.push(topBeam);

  const finishBannerTex = createFinishBannerTexture();
  if (finishBannerTex) trackTex(owned, finishBannerTex);
  const finishBannerMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: finishBannerTex ? '#FFFFFF' : '#8F1D2C',
      map: finishBannerTex,
      roughness: 0.48,
      metalness: 0.0,
      emissive: '#3B2816',
      emissiveIntensity: 0.22
    })
  );
  const finishBannerGeo = trackGeo(owned, new THREE.PlaneGeometry(5.65, 1.38));
  const bannerFront = new THREE.Mesh(finishBannerGeo, finishBannerMat);
  bannerFront.position.set(0, archBeamY - 0.52, -0.22);
  bannerFront.rotation.y = Math.PI;
  finishArchRoot.add(bannerFront);
  const bannerBack = new THREE.Mesh(finishBannerGeo, finishBannerMat);
  bannerBack.position.set(0, archBeamY - 0.52, 0.22);
  finishArchRoot.add(bannerBack);

  // Draped warm festival bunting flags under the finish banner (baked into 1 single draw call!)
  const archBuntingGeo = trackGeo(
    owned,
    (() => {
      const tmpCone = new THREE.ConeGeometry(0.18, 0.38, 3);
      tmpCone.rotateX(Math.PI);
      const cols = ['#E03B38', '#F6C23A', '#FFF4D6', '#3BA89A'];
      const parts: ColoredGeoPart[] = [];
      for (let b = 0; b < 11; b++) {
        const u = b / 10 - 0.5;
        const fx = u * 5.2;
        const droop = Math.cos(u * Math.PI) * 0.22;
        parts.push({
          geo: tmpCone,
          pos: [fx, archBeamY - 1.38 - droop, -0.05],
          scale: [1, 1, 0.24],
          color: cols[b % cols.length]
        });
      }
      const baked = bakeColoredParts(parts);
      tmpCone.dispose();
      return baked;
    })()
  );
  const archBunting = new THREE.Mesh(archBuntingGeo, bridgeBuntingMat);
  archBunting.castShadow = false;
  finishArchRoot.add(archBunting);

  const stripTex = createFinishRoadStripTexture();
  if (stripTex) trackTex(owned, stripTex);
  const stripGeo = trackGeo(owned, new THREE.PlaneGeometry(5.85, 0.72));
  stripGeo.rotateX(-Math.PI * 0.5);
  const stripMat = trackMat(
    owned,
    new THREE.MeshBasicMaterial({
      color: stripTex ? '#FFFFFF' : '#F6EEDC',
      map: stripTex,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
  );
  const finishStrip = new THREE.Mesh(stripGeo, stripMat);
  finishStrip.position.set(0, 0.016, 0);
  finishStrip.renderOrder = 1;
  finishArchRoot.add(finishStrip);

  const ribbonMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.34, metalness: 0.05, side: THREE.DoubleSide });
      const u = uv();
      const wave = sin(uTime.mul(8.0).add(u.x.mul(12.0))).mul(0.032);
      m.positionNode = positionLocal.add(vec3(0.0, wave, 0.0));
      const stripe = smoothstep(float(0.42), float(0.48), abs(u.y.sub(0.5)));
      m.colorNode = mix(vec3(0.88, 0.14, 0.20), vec3(0.96, 0.80, 0.26), stripe);
      m.emissiveNode = vec3(0.42, 0.11, 0.05);
      return m;
    })()
  );
  const ribbonHalfGeo = new THREE.PlaneGeometry(2.96, 0.18, 12, 1);
  const ribbonLeftGeo = ribbonHalfGeo.clone();
  ribbonLeftGeo.translate(1.48, 0, 0);
  trackGeo(owned, ribbonLeftGeo);
  const ribbonRightGeo = ribbonHalfGeo.clone();
  ribbonRightGeo.translate(-1.48, 0, 0);
  trackGeo(owned, ribbonRightGeo);
  ribbonHalfGeo.dispose();

  const ribbonLeftPivot = new THREE.Group();
  ribbonLeftPivot.position.set(-2.96, 0.96, 0);
  const ribbonLeftMesh = new THREE.Mesh(ribbonLeftGeo, ribbonMat);
  ribbonLeftPivot.add(ribbonLeftMesh);
  finishArchRoot.add(ribbonLeftPivot);

  const ribbonRightPivot = new THREE.Group();
  ribbonRightPivot.position.set(2.96, 0.96, 0);
  const ribbonRightMesh = new THREE.Mesh(ribbonRightGeo, ribbonMat);
  ribbonRightPivot.add(ribbonRightMesh);
  finishArchRoot.add(ribbonRightPivot);

  let ribbonSnapAge = 0;

  // Zero-allocation obstacle hit-tumble ring buffer
  const HIT_RECORD_CAP = 32;
  const hitRecordIds = new Int32Array(HIT_RECORD_CAP);
  const hitRecordTimes = new Float32Array(HIT_RECORD_CAP);
  const hitRecordDirs = new Int8Array(HIT_RECORD_CAP);
  hitRecordIds.fill(-1);
  let hitRecordCursor = 0;

  let prevElapsed = -1;
  let prevPhase: GamePhase | null = null;
  let lastEventsRef: readonly GameEvent[] | null = null;
  let lastProcessedEventId = -1;

  // Continuous gameplay tyre & Flow trail emission accumulators
  let boostTrailAccum = 0;
  let tyreDustAccum = 0;
  let wetSprayAccum = 0;
  let carveSparkAccum = 0;
  let flowPetalAccum = 0;
  let skimSprayAccum = 0;
  let draftStreakAccum = 0;

  function updateDistrictDustTint(theme: LevelThemeConfig): void {
    // Gently tint billowing road dust & steam by active district fog/sky & wetness (zero alloc!)
    _scratchColor.set(theme.fogColor);
    const wet = clampJS(theme.cobbleWetness, 0, 1);
    const baseR = 0.88 * (1 - wet * 0.22) + _scratchColor.r * 0.22;
    const baseG = 0.84 * (1 - wet * 0.14) + _scratchColor.g * 0.22;
    const baseB = 0.76 * (1 - wet * 0.02) + _scratchColor.b * 0.28 + wet * 0.08;
    uDustTint.value.set(
      clampJS(baseR, 0.52, 0.98),
      clampJS(baseG, 0.54, 0.96),
      clampJS(baseB, 0.56, 0.98)
    );
  }

  function findHitRecordIndex(id: number): number {
    for (let i = 0; i < HIT_RECORD_CAP; i++) {
      if (hitRecordIds[i] === id) return i;
    }
    return -1;
  }

  function recordObstacleHit(id: number, elapsed: number, dir: number): number {
    const existing = findHitRecordIndex(id);
    if (existing >= 0) return existing;
    const slot = hitRecordCursor;
    hitRecordCursor = (hitRecordCursor + 1) & (HIT_RECORD_CAP - 1);
    hitRecordIds[slot] = id;
    hitRecordTimes[slot] = elapsed;
    hitRecordDirs[slot] = dir >= 0 ? 1 : -1;
    return slot;
  }

  function acquireMeshParticle(poolIndex: number): MeshParticle {
    const pool = meshParticlePools[poolIndex];
    const list = pool.particles;
    const len = list.length;
    const cursor = pool.cursor;
    for (let k = 0; k < len; k++) {
      const idx = (cursor + k) % len;
      if (!list[idx].active) {
        pool.cursor = (idx + 1) % len;
        return list[idx];
      }
    }
    const recycled = list[cursor];
    pool.cursor = (cursor + 1) % len;
    return recycled;
  }

  function spawnParticle(
    poolIndex: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    baseScale: number,
    gravity: number,
    drag: number,
    spinX: number,
    spinY: number,
    spinZ: number,
    flutterAmp = 0,
    flutterFreq = 0,
    alignVelocity = false,
    colorIndex = 0,
    stretchY = 1.0
  ): void {
    const p = acquireMeshParticle(poolIndex);
    p.active = true;
    p.age = 0;
    p.maxAge = maxAge;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.gravity = gravity;
    p.drag = drag;
    p.rotX = rng.range(0, Math.PI * 2);
    p.rotY = rng.range(0, Math.PI * 2);
    p.rotZ = rng.range(0, Math.PI * 2);
    p.spinX = spinX;
    p.spinY = spinY;
    p.spinZ = spinZ;
    p.baseScale = baseScale;
    p.flutterAmp = flutterAmp;
    p.flutterFreq = flutterFreq;
    p.phase = rng.range(0, Math.PI * 2);
    p.alignVelocity = alignVelocity;
    p.colorIndex = colorIndex % PETAL_PALETTE.length;
    p.stretchY = stretchY;
  }

  /** Pooled high-altitude colorful carnival firework burst reusing existing sparkle/petal pools. */
  function spawnFireworkBurst(cx: number, cy: number, cz: number, baseVz: number, count: number, seedOffset: number): void {
    const fwPools = [POOL_GOLD, POOL_RUBY, POOL_AQUA, POOL_EMERALD, POOL_WHITE, POOL_PETAL];
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rng.range(-0.14, 0.14);
      const elev = Math.cos(i * 1.41 + seedOffset) * 0.78;
      const spd = rng.range(2.6, 5.4);
      const horiz = Math.sqrt(Math.max(0.15, 1.0 - elev * elev)) * spd;
      const pIdx = fwPools[(i + seedOffset) % fwPools.length];
      spawnParticle(
        pIdx,
        cx,
        cy,
        cz,
        Math.cos(a) * horiz,
        elev * spd + 1.4,
        Math.sin(a) * horiz * 0.65 + baseVz,
        rng.range(0.75, 1.32),
        rng.range(1.05, 1.65),
        3.2,
        1.15,
        rng.range(-10, 10),
        rng.range(-12, 12),
        rng.range(-10, 10),
        pIdx === POOL_PETAL ? 0.55 : 0,
        4.6,
        false,
        i + seedOffset
      );
    }
    spawnSmokePuff(
      cx,
      cy,
      cz,
      0,
      0.7,
      baseVz,
      0.65,
      0.38,
      1.25,
      0.28,
      -0.35,
      2.2,
      0.85
    );
  }

  function acquireSmokeParticle(): SmokeParticle {
    const len = smokeParticles.length;
    for (let k = 0; k < len; k++) {
      const idx = (smokeCursor + k) % len;
      if (!smokeParticles[idx].active) {
        smokeCursor = (idx + 1) % len;
        return smokeParticles[idx];
      }
    }
    const recycled = smokeParticles[smokeCursor];
    smokeCursor = (smokeCursor + 1) % len;
    return recycled;
  }

  function spawnSmokePuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startScale: number,
    endScale: number,
    peakAlpha: number,
    gravity = -0.35,
    drag = 2.6,
    steamMix = 0.0
  ): void {
    const p = acquireSmokeParticle();
    p.active = true;
    p.age = 0;
    p.maxAge = maxAge;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.gravity = gravity;
    p.drag = drag;
    p.rot = rng.range(0, Math.PI * 2);
    p.spin = rng.range(-1.6, 1.6);
    p.startScale = startScale;
    p.endScale = endScale;
    p.peakAlpha = clampJS(peakAlpha, 0.04, 0.42);
    p.seed = rng.range(0, 62.8);
    p.steamMix = clampJS(steamMix, 0, 1);
  }

  function clearAllParticles(): void {
    for (let pi = 0; pi < meshParticlePools.length; pi++) {
      const pool = meshParticlePools[pi];
      for (let i = 0; i < pool.particles.length; i++) {
        pool.particles[i].active = false;
      }
      pool.inst.count = 0;
      pool.inst.visible = false;
    }
    for (let i = 0; i < smokeParticles.length; i++) {
      smokeParticles[i].active = false;
    }
    smokeSprite.count = 0;
    smokeSprite.visible = false;
    boostTrailAccum = 0;
    tyreDustAccum = 0;
    wetSprayAccum = 0;
    carveSparkAccum = 0;
    flowPetalAccum = 0;
    skimSprayAccum = 0;
    draftStreakAccum = 0;
  }

  function emitEventBurst(ev: GameEvent, snapshot: GameSnapshot): void {
    const kin = snapshot.kinematics;
    const baseX = ev.x ?? kin.x;
    const baseZ = ev.z ?? kin.z;
    const groundY = roadSurfaceY(baseX);
    const baseY = ev.y ?? groundY + snapshot.jumpY + 0.45;
    const chaseVz = kin.speed * 0.85;

    switch (ev.type) {
      case 'apple': {
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.25, 0.25);
          const spd = rng.range(1.6, 2.8);
          const poolIdx = i % 2 === 0 ? POOL_GOLD : POOL_RUBY;
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.32,
            baseY + rng.range(-0.04, 0.08),
            baseZ + Math.sin(a) * 0.22,
            Math.cos(a) * spd,
            rng.range(1.4, 2.7),
            Math.sin(a) * spd + kin.speed * 0.55,
            rng.range(0.36, 0.56),
            rng.range(0.58, 0.90),
            4.8,
            2.2,
            rng.range(-7, 7),
            rng.range(-9, 9),
            rng.range(-7, 7)
          );
        }
        break;
      }

      case 'croissant': {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2 + rng.range(-0.18, 0.18);
          const outer = i >= 6;
          const spd = outer ? rng.range(2.4, 3.8) : rng.range(1.3, 2.1);
          spawnParticle(
            POOL_GOLD,
            baseX + Math.cos(a) * 0.36,
            baseY + rng.range(-0.04, 0.12),
            baseZ + Math.sin(a) * 0.28,
            Math.cos(a) * spd,
            outer ? rng.range(1.8, 3.4) : rng.range(2.4, 3.8),
            Math.sin(a) * spd + kin.speed * 0.62,
            rng.range(0.44, 0.68),
            rng.range(0.68, 1.02),
            4.4,
            1.8,
            rng.range(-8, 8),
            rng.range(-10, 10),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'land': {
        // Soft billowing cobble dust ring beneath tyres (translucent SpriteNodeMaterial, alpha <= 0.34!)
        const cy = roadSurfaceY(kin.x) + 0.08;
        const isWet = snapshot.activeTheme.cobbleWetness > 0.35;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.22, 0.22);
          const tireZ = kin.z + (i % 2 === 0 ? 0.42 : -0.45);
          const spd = rng.range(0.95, 1.85);
          spawnSmokePuff(
            kin.x + Math.cos(a) * 0.16,
            cy + rng.range(0.0, 0.04),
            tireZ + Math.sin(a) * 0.12,
            Math.cos(a) * spd,
            rng.range(0.35, 0.85),
            Math.sin(a) * spd * 0.5 + kin.speed * 0.55,
            rng.range(0.34, 0.54),
            rng.range(0.14, 0.22),
            rng.range(0.36, 0.56),
            isWet ? 0.22 : 0.32,
            0.35,
            3.6,
            isWet ? 0.45 : 0.0
          );
        }
        if (isWet) {
          for (let i = 0; i < 8; i++) {
            const side = i % 2 === 0 ? 1 : -1;
            spawnParticle(
              POOL_WATER,
              kin.x + side * rng.range(0.06, 0.18),
              cy,
              kin.z + rng.range(-0.36, 0.36),
              side * rng.range(1.2, 2.4),
              rng.range(1.4, 2.8),
              kin.speed * 0.60 + rng.range(-0.4, 0.6),
              rng.range(0.35, 0.55),
              rng.range(0.72, 1.12),
              10.8,
              1.0,
              0,
              0,
              0,
              0,
              0,
              true
            );
          }
        }
        break;
      }

      case 'puddle_splash': {
        const sy = roadSurfaceY(baseX) + 0.06;
        for (let i = 0; i < 14; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const lateral = side * rng.range(1.6, 3.5);
          const up = rng.range(2.2, 4.3);
          const fwd = kin.speed * rng.range(0.45, 0.78) + rng.range(-0.6, 0.8);
          spawnParticle(
            POOL_WATER,
            baseX + side * rng.range(0.04, 0.18),
            sy + rng.range(0.0, 0.06),
            baseZ + rng.range(-0.28, 0.28),
            lateral,
            up,
            fwd,
            rng.range(0.42, 0.68),
            rng.range(0.80, 1.30),
            11.4,
            0.9,
            0,
            0,
            0,
            0,
            0,
            true
          );
        }
        break;
      }

      case 'pigeon_flush': {
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2 + rng.range(-0.3, 0.3);
          const spd = rng.range(0.7, 1.85);
          spawnParticle(
            POOL_FEATHER,
            baseX + rng.range(-0.35, 0.35),
            groundY + rng.range(0.25, 0.78),
            baseZ + rng.range(-0.35, 0.35),
            Math.cos(a) * spd - 0.45,
            rng.range(1.1, 2.35),
            Math.sin(a) * spd + rng.range(-0.3, 0.8),
            rng.range(1.05, 1.65),
            rng.range(0.95, 1.45),
            1.25,
            2.4,
            rng.range(-2.2, 2.2),
            rng.range(-2.8, 2.8),
            rng.range(-1.8, 1.8),
            rng.range(0.65, 1.25),
            rng.range(3.8, 5.8)
          );
        }
        break;
      }

      case 'hit': {
        const hy = groundY + snapshot.jumpY + 0.52;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.2, 0.2);
          const spd = rng.range(1.9, 3.4);
          spawnParticle(
            POOL_GOLD,
            baseX,
            hy + rng.range(-0.1, 0.22),
            baseZ,
            Math.cos(a) * spd,
            rng.range(1.5, 3.1),
            Math.sin(a) * spd + kin.speed * 0.65,
            rng.range(0.42, 0.66),
            rng.range(0.85, 1.25),
            6.5,
            2.0,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + rng.range(-0.3, 0.3);
          const spd = rng.range(1.1, 2.2);
          spawnSmokePuff(
            baseX + Math.cos(a) * 0.16,
            groundY + 0.22 + rng.range(0, 0.22),
            baseZ + Math.sin(a) * 0.16,
            Math.cos(a) * spd,
            rng.range(0.7, 1.6),
            Math.sin(a) * spd + kin.speed * 0.65,
            rng.range(0.42, 0.66),
            rng.range(0.20, 0.30),
            rng.range(0.55, 0.82),
            0.34,
            0.25,
            3.0,
            0.05
          );
        }
        break;
      }

      case 'boost': {
        const sinY = Math.sin(kin.yaw);
        const cosY = Math.cos(kin.yaw);
        const rearX = kin.x - sinY * 0.55;
        const rearZ = kin.z - cosY * 0.55;
        const rearY = roadSurfaceY(kin.x) + snapshot.jumpY + 0.42;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            POOL_GOLD,
            rearX + Math.cos(a) * 0.14,
            rearY + Math.sin(a) * 0.12,
            rearZ,
            Math.cos(a) * rng.range(1.2, 2.4),
            rng.range(0.6, 1.9),
            kin.speed * 0.55 - rng.range(1.2, 2.4),
            rng.range(0.36, 0.56),
            rng.range(0.78, 1.22),
            1.6,
            2.6,
            rng.range(-8, 8),
            rng.range(-8, 8),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'carve_snap': {
        // Tier-tinted carving snap spark fan (Tier 1 White, Tier 2 Gold, Tier 3 Ruby-Orange) + crisp cobble dust!
        const sinY = Math.sin(kin.yaw);
        const cosY = Math.cos(kin.yaw);
        const rearX = kin.x - sinY * 0.48;
        const rearZ = kin.z - cosY * 0.48;
        const rearY = roadSurfaceY(kin.x) + snapshot.jumpY + 0.14;
        const snapTier = ev.tier ?? snapshot.stats.carveTier ?? 2;
        for (let i = 0; i < 12; i++) {
          const spread = (i / 11 - 0.5) * 2.4;
          const poolIdx =
            snapTier >= 3
              ? i % 3 === 0
                ? POOL_GOLD
                : POOL_RUBY
              : snapTier === 2
                ? POOL_GOLD
                : i % 3 === 0
                  ? POOL_GOLD
                  : POOL_WHITE;
          spawnParticle(
            poolIdx,
            rearX + rng.range(-0.16, 0.16),
            rearY + rng.range(0.0, 0.12),
            rearZ + rng.range(-0.12, 0.12),
            spread * rng.range(1.6, 2.9),
            rng.range(1.0, 2.5),
            chaseVz + rng.range(-1.1, 0.8),
            rng.range(0.34, 0.54),
            rng.range(0.70, 1.15),
            4.2,
            2.1,
            rng.range(-11, 11),
            rng.range(-11, 11),
            rng.range(-11, 11)
          );
        }
        for (let i = 0; i < 4; i++) {
          spawnSmokePuff(
            rearX + rng.range(-0.22, 0.22),
            rearY + 0.04,
            rearZ,
            rng.range(-1.4, 1.4),
            rng.range(0.4, 1.0),
            chaseVz - rng.range(0.4, 1.2),
            rng.range(0.32, 0.50),
            0.14,
            0.40,
            0.26,
            0.2,
            3.2,
            0.0
          );
        }
        break;
      }

      case 'trick_start': {
        const count = ev.trickKind === 'flip' ? 8 : ev.trickKind === 'tailwhip' ? 7 : 5;
        const poolIdx = ev.trickKind === 'flip' ? POOL_AQUA : POOL_GOLD;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2;
          spawnParticle(
            poolIdx,
            kin.x + Math.cos(a) * 0.44,
            roadSurfaceY(kin.x) + snapshot.jumpY + 0.52 + Math.sin(a) * 0.22,
            kin.z + Math.sin(a) * 0.34,
            Math.cos(a) * rng.range(1.4, 2.4),
            rng.range(0.8, 2.0),
            chaseVz + rng.range(-0.5, 0.7),
            rng.range(0.32, 0.50),
            rng.range(0.60, 0.92),
            2.6,
            2.2,
            rng.range(-9, 9),
            rng.range(-10, 10),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'trick_land': {
        // Celebratory golden + emerald + rose-petal touchdown ring (inherits speed * 0.85!)
        const ly = roadSurfaceY(kin.x) + 0.14;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const poolIdx = i % 3 === 0 ? POOL_EMERALD : POOL_GOLD;
          spawnParticle(
            poolIdx,
            kin.x + Math.cos(a) * 0.36,
            ly + 0.08,
            kin.z + Math.sin(a) * 0.32,
            Math.cos(a) * rng.range(2.0, 3.4),
            rng.range(1.5, 3.0),
            Math.sin(a) * rng.range(1.4, 2.4) + chaseVz,
            rng.range(0.42, 0.66),
            rng.range(0.72, 1.10),
            4.4,
            1.9,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10)
          );
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + 0.3;
          spawnParticle(
            POOL_PETAL,
            kin.x + Math.cos(a) * 0.42,
            ly + 0.28,
            kin.z + Math.sin(a) * 0.36,
            Math.cos(a) * rng.range(1.2, 2.4),
            rng.range(1.2, 2.5),
            Math.sin(a) * rng.range(1.0, 1.8) + chaseVz,
            rng.range(0.72, 1.15),
            rng.range(0.95, 1.38),
            1.5,
            2.0,
            rng.range(-4, 4),
            rng.range(-5, 5),
            rng.range(-4, 4),
            0.55,
            4.8,
            false,
            i
          );
        }
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          spawnSmokePuff(
            kin.x + Math.cos(a) * 0.22,
            ly,
            kin.z + Math.sin(a) * 0.22,
            Math.cos(a) * rng.range(1.0, 1.9),
            rng.range(0.35, 0.9),
            Math.sin(a) * 0.8 + chaseVz,
            rng.range(0.35, 0.55),
            0.16,
            0.46,
            0.30,
            0.25,
            3.4,
            0.0
          );
        }
        break;
      }

      case 'trick_fail': {
        const fy = roadSurfaceY(kin.x) + 0.16;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          spawnSmokePuff(
            kin.x + Math.cos(a) * 0.20,
            fy,
            kin.z + Math.sin(a) * 0.20,
            Math.cos(a) * rng.range(1.1, 2.1),
            rng.range(0.4, 1.1),
            Math.sin(a) * 0.9 + kin.speed * 0.72,
            rng.range(0.38, 0.60),
            0.18,
            0.52,
            0.34,
            0.25,
            3.2,
            0.0
          );
        }
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.4;
          spawnParticle(
            POOL_RUBY,
            kin.x + Math.cos(a) * 0.34,
            fy + 0.45,
            kin.z + Math.sin(a) * 0.30,
            Math.cos(a) * rng.range(1.4, 2.3),
            rng.range(1.2, 2.2),
            kin.speed * 0.72,
            rng.range(0.34, 0.52),
            rng.range(0.65, 0.95),
            5.0,
            2.2,
            rng.range(-8, 8),
            rng.range(-8, 8),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'flow_enter': {
        // Joyful burst of rose & gold petals + warm sparkles framing (never occluding) the frog!
        const fy = roadSurfaceY(kin.x) + snapshot.jumpY + 0.65;
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          spawnParticle(
            POOL_PETAL,
            kin.x + Math.cos(a) * 0.64,
            fy + rng.range(-0.18, 0.34),
            kin.z + Math.sin(a) * 0.54,
            Math.cos(a) * rng.range(1.8, 3.4),
            rng.range(1.2, 2.8),
            Math.sin(a) * rng.range(1.4, 2.4) + chaseVz,
            rng.range(0.85, 1.35),
            rng.range(1.0, 1.48),
            1.2,
            1.8,
            rng.range(-5, 5),
            rng.range(-6, 6),
            rng.range(-5, 5),
            0.65,
            4.6,
            false,
            i
          );
        }
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2 + 0.15;
          spawnParticle(
            POOL_GOLD,
            kin.x + Math.cos(a) * 0.58,
            fy,
            kin.z + Math.sin(a) * 0.48,
            Math.cos(a) * rng.range(2.2, 3.6),
            rng.range(1.4, 2.6),
            Math.sin(a) * rng.range(1.6, 2.8) + chaseVz,
            rng.range(0.42, 0.64),
            rng.range(0.68, 1.02),
            3.2,
            2.0,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'flow_exit': {
        const fy = roadSurfaceY(kin.x) + snapshot.jumpY + 0.62;
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          spawnParticle(
            POOL_PETAL,
            kin.x + Math.cos(a) * 0.46,
            fy,
            kin.z + Math.sin(a) * 0.38,
            Math.cos(a) * rng.range(0.8, 1.5),
            rng.range(0.4, 1.1),
            kin.speed * 0.55,
            rng.range(0.65, 1.05),
            rng.range(0.85, 1.20),
            1.1,
            2.2,
            rng.range(-3, 3),
            rng.range(-4, 4),
            rng.range(-3, 3),
            0.5,
            4.0,
            false,
            i
          );
        }
        break;
      }

      case 'medal_earned': {
        // Triumphant gold + rose-petal celebratory crown above the hero!
        const my = roadSurfaceY(kin.x) + snapshot.jumpY + 1.15;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_GOLD : POOL_PETAL,
            kin.x + Math.cos(a) * 0.52,
            my,
            kin.z + Math.sin(a) * 0.42,
            Math.cos(a) * rng.range(1.8, 3.2),
            rng.range(2.0, 3.6),
            Math.sin(a) * rng.range(1.2, 2.2) + chaseVz,
            rng.range(0.68, 1.12),
            rng.range(0.90, 1.35),
            2.8,
            1.8,
            rng.range(-7, 7),
            rng.range(-8, 8),
            rng.range(-7, 7),
            i % 2 === 1 ? 0.55 : 0,
            4.5,
            false,
            i
          );
        }
        break;
      }

      case 'clean_hop':
      case 'near_miss': {
        const count = ev.isRazor ? 9 : 5;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2 + rng.range(-0.2, 0.2);
          const poolIdx = ev.isRazor ? (i % 3 === 0 ? POOL_AQUA : i % 3 === 1 ? POOL_WHITE : POOL_GOLD) : POOL_GOLD;
          spawnParticle(
            poolIdx,
            kin.x + Math.cos(a) * 0.28,
            roadSurfaceY(kin.x) + snapshot.jumpY + 0.55,
            kin.z + Math.sin(a) * 0.20,
            Math.cos(a) * rng.range(1.2, 2.5),
            rng.range(1.4, 2.8),
            Math.sin(a) * 0.8 + kin.speed * 0.65,
            rng.range(0.34, 0.54),
            rng.range(0.72, 1.12),
            3.5,
            2.0,
            rng.range(-7, 7),
            rng.range(-7, 7),
            rng.range(-7, 7)
          );
        }
        break;
      }

      case 'hydroplane_skim': {
        // Lush, cohesive white-aqua rooster-tail water spray sheet from both tyres!
        const sy = roadSurfaceY(kin.x) + 0.08;
        const sinY = Math.sin(kin.yaw);
        const cosY = Math.cos(kin.yaw);
        for (let i = 0; i < 28; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const tyreZOff = i < 18 ? -0.52 : 0.44;
          const fanT = (i % 14) / 13;
          const poolIdx = i % 4 === 0 ? POOL_AQUA : i % 4 === 1 ? POOL_WHITE : POOL_WATER;
          spawnParticle(
            poolIdx,
            kin.x + sinY * tyreZOff + side * rng.range(0.05, 0.22),
            sy + rng.range(0.0, 0.14),
            kin.z + cosY * tyreZOff - rng.range(0.0, 0.24),
            side * (0.65 + fanT * 1.95 + rng.range(-0.18, 0.24)),
            2.1 + (1.0 - fanT * 0.35) * rng.range(1.6, 3.4),
            kin.speed * rng.range(0.60, 0.78) - rng.range(0.4, 1.4),
            rng.range(0.42, 0.70),
            rng.range(0.95, 1.48),
            9.6,
            0.85,
            0,
            0,
            0,
            0,
            0,
            true,
            0,
            poolIdx === POOL_WATER ? rng.range(2.2, 3.1) : rng.range(1.8, 2.6)
          );
        }
        for (let i = 0; i < 12; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const tier = (i >> 1) / 5;
          spawnSmokePuff(
            kin.x + side * (0.14 + tier * 0.24),
            sy + 0.12 + tier * 0.48,
            kin.z - 0.42 - tier * 0.55,
            side * rng.range(0.65, 1.75),
            rng.range(1.3, 2.8),
            kin.speed * 0.62 - rng.range(0.5, 1.2),
            rng.range(0.38, 0.62),
            rng.range(0.22, 0.34),
            rng.range(0.64, 0.98),
            rng.range(0.32, 0.38),
            -0.15,
            2.4,
            0.96
          );
        }
        break;
      }

      case 'slingshot': {
        // Sleek aerodynamic white-gold slipstream streaks sweeping past the bike + ignition burst!
        const by = roadSurfaceY(kin.x) + snapshot.jumpY + 0.62;
        for (let i = 0; i < 14; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const poolIdx = i % 2 === 0 ? POOL_WHITE : POOL_GOLD;
          spawnParticle(
            poolIdx,
            kin.x + side * rng.range(0.30, 0.78),
            by + rng.range(-0.32, 0.58),
            kin.z + rng.range(0.6, 2.2),
            side * rng.range(0.25, 0.75),
            rng.range(-0.15, 0.35),
            kin.speed * 0.12 - rng.range(5.5, 9.0),
            rng.range(0.22, 0.38),
            rng.range(0.75, 1.15),
            0.2,
            0.8,
            0,
            0,
            0,
            0,
            0,
            true,
            0,
            4.8
          );
        }
        break;
      }

      case 'firework_chain': {
        // Launch colorful rising burst clusters high above the carnival street!
        const chain = ev.chain ?? snapshot.stats.fireworkChain ?? 1;
        const lanePick = (chain % 3) - 1;
        const fx = clampJS(lanePick * 2.0 + rng.range(-0.45, 0.45), -2.4, 2.4);
        const fy = 5.4 + Math.min(2.2, chain * 0.35) + rng.range(-0.3, 0.4);
        const fz = kin.z + rng.range(13.5, 19.5);
        spawnFireworkBurst(fx, fy, fz, kin.speed * 0.35, Math.min(20, 12 + chain * 2), chain);
        if (chain >= 3) {
          spawnFireworkBurst(-fx * 0.85, fy + 0.8, fz + 2.5, kin.speed * 0.35, 12, chain + 3);
        }
        break;
      }

      case 'pogo_bounce': {
        const py = roadSurfaceY(baseX) + Math.max(0.25, snapshot.jumpY);
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_GOLD : POOL_EMERALD,
            baseX + Math.cos(a) * 0.32,
            py,
            baseZ + Math.sin(a) * 0.28,
            Math.cos(a) * rng.range(1.6, 3.0),
            rng.range(2.2, 4.0),
            Math.sin(a) * rng.range(1.2, 2.2) + chaseVz,
            rng.range(0.36, 0.58),
            rng.range(0.72, 1.10),
            4.6,
            1.8,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10)
          );
        }
        break;
      }

      case 'perfect_landing': {
        const ly = roadSurfaceY(kin.x) + 0.16;
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          const poolIdx = i % 3 === 0 ? POOL_WHITE : i % 3 === 1 ? POOL_GOLD : POOL_PETAL;
          spawnParticle(
            poolIdx,
            kin.x + Math.cos(a) * 0.42,
            ly + 0.12,
            kin.z + Math.sin(a) * 0.36,
            Math.cos(a) * rng.range(2.2, 3.8),
            rng.range(1.6, 3.2),
            Math.sin(a) * rng.range(1.4, 2.6) + chaseVz,
            rng.range(0.45, 0.78),
            rng.range(0.82, 1.24),
            3.6,
            1.8,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10),
            poolIdx === POOL_PETAL ? 0.55 : 0,
            4.8,
            false,
            i
          );
        }
        break;
      }

      case 'perfect_pump': {
        const py = roadSurfaceY(kin.x) + 0.16;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_WHITE : POOL_GOLD,
            kin.x + Math.cos(a) * 0.30,
            py,
            kin.z - 0.35 + Math.sin(a) * 0.24,
            Math.cos(a) * rng.range(1.6, 2.8),
            rng.range(1.2, 2.5),
            chaseVz - rng.range(0.6, 1.4),
            rng.range(0.30, 0.50),
            rng.range(0.70, 1.05),
            3.6,
            2.2,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'perfect_bell': {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_WHITE : POOL_GOLD,
            baseX + Math.cos(a) * 0.42,
            baseY + 0.32,
            baseZ + Math.sin(a) * 0.38,
            Math.cos(a) * rng.range(2.6, 4.4),
            rng.range(1.6, 3.2),
            Math.sin(a) * rng.range(2.0, 3.4) + chaseVz,
            rng.range(0.38, 0.62),
            rng.range(0.74, 1.12),
            3.6,
            1.9,
            rng.range(-10, 10),
            rng.range(-12, 12),
            rng.range(-10, 10)
          );
        }
        break;
      }

      case 'high_line':
      case 'croissant_line':
      case 'overdrive_enter':
      case 'contract_complete':
      case 'rest_choice': {
        const hy = roadSurfaceY(kin.x) + snapshot.jumpY + 0.85;
        const count = ev.type === 'overdrive_enter' ? 16 : 10;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2;
          const poolIdx =
            ev.type === 'high_line'
              ? i % 2 === 0
                ? POOL_AQUA
                : POOL_GOLD
              : i % 3 === 0
                ? POOL_WHITE
                : i % 3 === 1
                  ? POOL_GOLD
                  : POOL_PETAL;
          spawnParticle(
            poolIdx,
            kin.x + Math.cos(a) * 0.54,
            hy + rng.range(-0.14, 0.30),
            kin.z + Math.sin(a) * 0.42,
            Math.cos(a) * rng.range(1.8, 3.4),
            rng.range(1.4, 3.0),
            Math.sin(a) * rng.range(1.2, 2.2) + chaseVz,
            rng.range(0.48, 0.86),
            rng.range(0.84, 1.28),
            2.4,
            1.8,
            rng.range(-8, 8),
            rng.range(-9, 9),
            rng.range(-8, 8),
            poolIdx === POOL_PETAL ? 0.55 : 0,
            4.5,
            false,
            i
          );
        }
        break;
      }

      case 'boss_lock': {
        const bx = ev.x ?? snapshot.boss.counterTargetX ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z - 1.5;
        const by = roadSurfaceY(bx) + 1.55;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_EMERALD : POOL_GOLD,
            bx + Math.cos(a) * 0.45,
            by + Math.sin(a) * 0.45,
            bz,
            Math.cos(a) * rng.range(1.8, 3.2),
            Math.sin(a) * rng.range(1.8, 3.2),
            chaseVz,
            rng.range(0.30, 0.50),
            rng.range(0.75, 1.10),
            1.5,
            2.2,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'wave': {
        for (let i = 0; i < 4; i++) {
          spawnParticle(
            POOL_GOLD,
            kin.x - 0.26 + rng.range(-0.1, 0.1),
            roadSurfaceY(kin.x) + snapshot.jumpY + 1.18 + rng.range(-0.08, 0.1),
            kin.z + 0.08 + rng.range(-0.08, 0.08),
            rng.range(-0.9, 0.9),
            rng.range(1.2, 2.2),
            kin.speed * 0.65 + rng.range(-0.4, 0.5),
            rng.range(0.36, 0.56),
            rng.range(0.68, 1.00),
            2.4,
            1.8,
            rng.range(-6, 6),
            rng.range(-6, 6),
            rng.range(-6, 6)
          );
        }
        break;
      }

      case 'ramp_launch':
      case 'spring_bounce': {
        const count = ev.type === 'ramp_launch' ? 12 : 10;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2;
          spawnParticle(
            POOL_GOLD,
            baseX + Math.cos(a) * 0.28,
            groundY + snapshot.jumpY + 0.18,
            baseZ + Math.sin(a) * 0.28,
            Math.cos(a) * rng.range(1.5, 3.0),
            rng.range(2.4, 4.8),
            Math.sin(a) * rng.range(1.1, 2.2) + kin.speed * 0.65,
            rng.range(0.42, 0.72),
            rng.range(0.85, 1.35),
            4.5,
            1.6,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          spawnSmokePuff(
            baseX + Math.cos(a) * 0.22,
            groundY + 0.16,
            baseZ + Math.sin(a) * 0.22,
            Math.cos(a) * rng.range(1.0, 2.0),
            rng.range(0.6, 1.5),
            Math.sin(a) * 1.0 + kin.speed * 0.55,
            rng.range(0.36, 0.56),
            0.18,
            0.48,
            0.30,
            0.2,
            3.0,
            0.0
          );
        }
        break;
      }

      case 'speed_pad':
      case 'bridge_ride': {
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            POOL_GOLD,
            kin.x + Math.cos(a) * 0.22,
            roadSurfaceY(kin.x) + snapshot.jumpY + 0.25,
            kin.z - 0.35,
            Math.cos(a) * rng.range(1.1, 2.2),
            rng.range(1.0, 2.4),
            kin.speed * 0.55 - rng.range(1.2, 2.4),
            rng.range(0.36, 0.58),
            rng.range(0.78, 1.22),
            2.2,
            2.4,
            rng.range(-8, 8),
            rng.range(-8, 8),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'ring_through': {
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * Math.PI * 2;
          const poolIdx = i % 3 === 0 ? POOL_PETAL : i % 3 === 1 ? POOL_RUBY : POOL_GOLD;
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.85,
            baseY + Math.sin(a) * 0.85,
            baseZ,
            Math.cos(a) * rng.range(2.0, 3.6),
            Math.sin(a) * rng.range(2.0, 3.6) + 1.1,
            kin.speed * 0.65 + rng.range(-0.6, 1.0),
            rng.range(0.52, 0.88),
            rng.range(0.95, 1.48),
            3.2,
            1.7,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10),
            poolIdx === POOL_PETAL ? 0.55 : 0,
            4.5,
            false,
            i
          );
        }
        break;
      }

      case 'enemy_stun': {
        // Golden star/ring sparks radiating cleanly outward from stunned rival (inherits speed * 0.85!)
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            POOL_GOLD,
            baseX + Math.cos(a) * 0.36,
            baseY + 0.30,
            baseZ + Math.sin(a) * 0.36,
            Math.cos(a) * rng.range(2.0, 3.2),
            rng.range(1.4, 2.6),
            Math.sin(a) * rng.range(1.8, 2.8) + chaseVz,
            rng.range(0.38, 0.60),
            rng.range(0.60, 0.90),
            3.8,
            2.0,
            rng.range(-9, 9),
            rng.range(-11, 11),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'enemy_stomp': {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const poolIdx = i % 2 === 0 ? POOL_EMERALD : POOL_GOLD;
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.38,
            baseY + 0.14,
            baseZ + Math.sin(a) * 0.38,
            Math.cos(a) * rng.range(2.2, 3.6),
            rng.range(1.8, 3.2),
            Math.sin(a) * rng.range(1.8, 3.0) + chaseVz,
            rng.range(0.40, 0.64),
            rng.range(0.64, 0.94),
            4.6,
            1.8,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10)
          );
        }
        break;
      }

      case 'boost_bash': {
        // Amber-gold + ruby radial shockburst + soft billowing dust ring (inherits speed * 0.85!)
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          const poolIdx = i % 2 === 0 ? POOL_GOLD : POOL_RUBY;
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.42,
            baseY + 0.28,
            baseZ + Math.sin(a) * 0.42,
            Math.cos(a) * rng.range(2.8, 4.8),
            rng.range(1.4, 3.0),
            Math.sin(a) * rng.range(2.2, 3.8) + chaseVz,
            rng.range(0.38, 0.60),
            rng.range(0.66, 0.98),
            5.0,
            2.1,
            rng.range(-12, 12),
            rng.range(-12, 12),
            rng.range(-12, 12)
          );
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          spawnSmokePuff(
            baseX + Math.cos(a) * 0.34,
            groundY + 0.22,
            baseZ + Math.sin(a) * 0.34,
            Math.cos(a) * rng.range(1.5, 2.8),
            rng.range(0.6, 1.5),
            Math.sin(a) * rng.range(1.4, 2.4) + chaseVz,
            rng.range(0.38, 0.56),
            0.20,
            0.54,
            0.34,
            0.15,
            3.0,
            0.12
          );
        }
        break;
      }

      case 'shield_break': {
        const sy = roadSurfaceY(kin.x) + snapshot.jumpY + 0.62;
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          const elev = Math.sin(i * 1.9) * 0.45;
          spawnParticle(
            POOL_AQUA,
            kin.x + Math.cos(a) * 0.66,
            sy + elev * 0.25,
            kin.z + Math.sin(a) * 0.60,
            Math.cos(a) * rng.range(2.8, 4.4),
            elev * 2.2 + rng.range(0.6, 1.8),
            Math.sin(a) * rng.range(2.4, 3.8) + kin.speed * 0.65,
            rng.range(0.38, 0.60),
            rng.range(0.55, 0.85),
            3.4,
            1.7,
            rng.range(-12, 12),
            rng.range(-12, 12),
            rng.range(-12, 12)
          );
        }
        break;
      }

      case 'double_hop': {
        const dy = roadSurfaceY(kin.x) + snapshot.jumpY + 0.12;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          spawnParticle(
            POOL_FEATHER,
            kin.x + Math.cos(a) * 0.46,
            dy,
            kin.z + Math.sin(a) * 0.42,
            Math.cos(a) * rng.range(1.9, 3.0),
            rng.range(-0.3, 0.7),
            Math.sin(a) * rng.range(1.6, 2.5) + kin.speed * 0.55,
            rng.range(0.48, 0.76),
            rng.range(0.65, 0.96),
            1.4,
            2.2,
            rng.range(-4, 4),
            rng.range(-4, 4),
            rng.range(-4, 4),
            0.7,
            4.5
          );
        }
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + 0.2;
          spawnParticle(
            POOL_GOLD,
            kin.x + Math.cos(a) * 0.50,
            dy,
            kin.z + Math.sin(a) * 0.46,
            Math.cos(a) * rng.range(2.2, 3.4),
            rng.range(0.2, 1.0),
            Math.sin(a) * rng.range(1.8, 2.8) + kin.speed * 0.60,
            rng.range(0.32, 0.50),
            rng.range(0.55, 0.80),
            2.4,
            2.4,
            rng.range(-8, 8),
            rng.range(-8, 8),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'coin_pickup': {
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2 + rng.range(-0.2, 0.2);
          spawnParticle(
            POOL_GOLD,
            baseX + Math.cos(a) * 0.28,
            baseY + 0.14,
            baseZ + Math.sin(a) * 0.22,
            Math.cos(a) * rng.range(1.4, 2.3),
            rng.range(1.2, 2.2),
            Math.sin(a) * rng.range(1.2, 2.1) + kin.speed * 0.55,
            rng.range(0.28, 0.44),
            rng.range(0.48, 0.72),
            4.2,
            2.0,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'boss_telegraph': {
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.85;
        for (let i = 0; i < 4; i++) {
          spawnSmokePuff(
            bx + rng.range(-0.4, 0.4),
            by + 0.35,
            bz + rng.range(-0.3, 0.3),
            rng.range(-1.1, 1.1),
            rng.range(1.8, 3.2),
            chaseVz + rng.range(-0.5, 0.6),
            rng.range(0.45, 0.72),
            0.24,
            0.68,
            0.30,
            -0.6,
            2.2,
            0.85
          );
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          spawnParticle(
            POOL_RUBY,
            bx + Math.cos(a) * 0.45,
            by,
            bz + Math.sin(a) * 0.35,
            Math.cos(a) * rng.range(1.6, 2.8),
            rng.range(1.4, 2.6),
            chaseVz + Math.sin(a) * 1.2,
            rng.range(0.35, 0.55),
            rng.range(0.65, 0.95),
            4.2,
            2.0,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'boss_vulnerable': {
        // Tall vertical overheated boiler steam relief plumes (soft translucent SpriteNodeMaterial!)
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.65;
        for (let i = 0; i < 8; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          spawnSmokePuff(
            bx + side * rng.range(0.28, 0.52),
            by + rng.range(0.1, 0.4),
            bz + rng.range(-0.25, 0.25),
            side * rng.range(0.4, 1.3),
            rng.range(2.6, 4.4),
            chaseVz + rng.range(-0.5, 0.5),
            rng.range(0.55, 0.88),
            0.26,
            0.82,
            0.34,
            -0.8,
            1.9,
            0.95
          );
        }
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_EMERALD : POOL_GOLD,
            bx + Math.cos(a) * 0.52,
            by + 0.25,
            bz + Math.sin(a) * 0.42,
            Math.cos(a) * rng.range(1.8, 3.0),
            rng.range(2.0, 3.6),
            chaseVz + Math.sin(a) * 1.4,
            rng.range(0.42, 0.66),
            rng.range(0.68, 1.00),
            4.0,
            1.9,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        break;
      }

      case 'boss_hit': {
        // Crisp golden sparks + soft billowing steam puffs off Baron Bullfrog (inherits speed * 0.85, zero whiteout!)
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.45;
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          spawnParticle(
            i % 4 === 0 ? POOL_RUBY : POOL_GOLD,
            bx + Math.cos(a) * 0.55,
            by + rng.range(-0.18, 0.42),
            bz + Math.sin(a) * 0.45,
            Math.cos(a) * rng.range(2.6, 4.8),
            rng.range(2.0, 4.4),
            Math.sin(a) * rng.range(2.0, 3.6) + chaseVz,
            rng.range(0.46, 0.78),
            rng.range(0.82, 1.28),
            5.2,
            1.7,
            rng.range(-12, 12),
            rng.range(-12, 12),
            rng.range(-12, 12)
          );
        }
        for (let i = 0; i < 8; i++) {
          spawnSmokePuff(
            bx + rng.range(-0.7, 0.7),
            by + 0.55 + rng.range(-0.1, 0.3),
            bz + rng.range(-0.5, 0.5),
            rng.range(-1.6, 1.6),
            rng.range(2.2, 4.2),
            chaseVz + rng.range(-1.2, 1.2),
            rng.range(0.58, 0.92),
            0.34,
            1.05,
            0.34,
            -0.65,
            2.0,
            0.90
          );
        }
        break;
      }

      case 'boss_phase': {
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.65;
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_GOLD : POOL_RUBY,
            bx + Math.cos(a) * 0.65,
            by + 0.15,
            bz + Math.sin(a) * 0.55,
            Math.cos(a) * rng.range(2.8, 4.6),
            rng.range(2.2, 4.0),
            Math.sin(a) * rng.range(2.0, 3.2) + chaseVz,
            rng.range(0.48, 0.78),
            rng.range(0.85, 1.25),
            4.8,
            1.7,
            rng.range(-11, 11),
            rng.range(-11, 11),
            rng.range(-11, 11)
          );
        }
        for (let i = 0; i < 7; i++) {
          spawnSmokePuff(
            bx + rng.range(-0.75, 0.75),
            by + 0.45,
            bz + rng.range(-0.5, 0.5),
            rng.range(-1.8, 1.8),
            rng.range(2.4, 4.4),
            chaseVz + rng.range(-1.0, 1.0),
            rng.range(0.62, 0.96),
            0.36,
            1.12,
            0.34,
            -0.7,
            1.9,
            0.92
          );
        }
        break;
      }

      case 'boss_overtime': {
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.9;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            i % 2 === 0 ? POOL_RUBY : POOL_GOLD,
            bx + Math.cos(a) * 0.60,
            by,
            bz + Math.sin(a) * 0.50,
            Math.cos(a) * rng.range(2.2, 3.8),
            rng.range(2.0, 3.8),
            chaseVz + Math.sin(a) * 1.8,
            rng.range(0.48, 0.74),
            rng.range(0.80, 1.20),
            4.2,
            1.7,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10)
          );
        }
        break;
      }

      case 'boss_defeat': {
        const bx = ev.x ?? snapshot.boss.x;
        const bz = ev.z ?? snapshot.boss.z;
        const by = roadSurfaceY(bx) + 1.85;
        const confettiPools = [POOL_GOLD, POOL_RUBY, POOL_AQUA, POOL_EMERALD, POOL_PETAL];
        for (let i = 0; i < 32; i++) {
          const a = (i / 32) * Math.PI * 2 + rng.range(-0.15, 0.15);
          const spd = rng.range(2.2, 5.8);
          const pIdx = confettiPools[i % confettiPools.length];
          spawnParticle(
            pIdx,
            bx + Math.cos(a) * 0.6,
            by + rng.range(-0.3, 0.8),
            bz + Math.sin(a) * 0.6,
            Math.cos(a) * spd,
            rng.range(3.0, 6.8),
            Math.sin(a) * spd + chaseVz * 0.55,
            rng.range(0.90, 1.48),
            rng.range(1.00, 1.65),
            4.6,
            1.4,
            rng.range(-12, 12),
            rng.range(-14, 14),
            rng.range(-12, 12),
            pIdx === POOL_PETAL ? 0.65 : 0,
            4.8,
            false,
            i
          );
        }
        for (let i = 0; i < 10; i++) {
          spawnSmokePuff(
            bx + rng.range(-0.9, 0.9),
            by + rng.range(-0.1, 0.5),
            bz + rng.range(-0.8, 0.8),
            rng.range(-2.2, 2.2),
            rng.range(2.2, 4.8),
            chaseVz * 0.55 + rng.range(-1.5, 1.5),
            rng.range(0.85, 1.32),
            0.42,
            1.35,
            0.36,
            -0.8,
            1.7,
            0.95
          );
        }
        // Launch triumphant carnival firework burst clusters high above the street!
        spawnFireworkBurst(-2.0, 6.2, bz + 5.0, chaseVz * 0.35, 14, 1);
        spawnFireworkBurst(2.0, 6.6, bz + 7.5, chaseVz * 0.35, 14, 3);
        spawnFireworkBurst(0.0, 7.3, bz + 10.0, chaseVz * 0.35, 16, 5);
        break;
      }

      case 'level_complete': {
        const archZ = snapshot.finishArchZ ?? kin.z + 2.0;
        const burstPools = [POOL_GOLD, POOL_RUBY, POOL_AQUA, POOL_EMERALD, POOL_PETAL];
        const bursts: Array<[number, number, number]> = [
          [-1.9, 5.8, archZ],
          [1.9, 6.2, archZ + 0.8],
          [0.0, 6.9, archZ + 1.5]
        ];
        for (let bi = 0; bi < bursts.length; bi++) {
          const [cx, cy, cz] = bursts[bi];
          for (let i = 0; i < 14; i++) {
            const a = (i / 14) * Math.PI * 2;
            const elev = Math.cos(i * 1.37) * 0.75;
            const spd = rng.range(2.8, 5.6);
            const pIdx = burstPools[(i + bi) % burstPools.length];
            spawnParticle(
              pIdx,
              cx,
              cy,
              cz,
              Math.cos(a) * spd,
              elev * spd + 1.8,
              Math.sin(a) * spd * 0.65,
              rng.range(0.95, 1.55),
              rng.range(1.10, 1.75),
              3.4,
              1.1,
              rng.range(-10, 10),
              rng.range(-12, 12),
              rng.range(-10, 10),
              pIdx === POOL_PETAL ? 0.6 : 0,
              4.4,
              false,
              i + bi
            );
          }
        }
        break;
      }

      case 'enemy_telegraph': {
        if (ev.x !== undefined && ev.z !== undefined) {
          for (let i = 0; i < 3; i++) {
            const a = (i / 3) * Math.PI * 2;
            spawnParticle(
              POOL_RUBY,
              ev.x + Math.cos(a) * 0.25,
              (ev.y ?? roadSurfaceY(ev.x) + 0.65),
              ev.z + Math.sin(a) * 0.20,
              Math.cos(a) * 0.9,
              rng.range(0.8, 1.5),
              kin.speed * 0.45,
              0.30,
              0.55,
              3.5,
              2.2,
              rng.range(-7, 7),
              rng.range(-7, 7),
              rng.range(-7, 7)
            );
          }
        }
        break;
      }

      case 'stage_intro':
      default:
        break;
    }
  }

  function stepAndUploadParticles(dt: number, elapsed: number, advancePhysics: boolean): void {
    const safeDt = advancePhysics ? clampJS(dt, 0, 0.05) : 0;

    // 1. Step & upload all 7 InstancedMesh VFX pools (packing dense 0..activeCount-1!)
    for (let pi = 0; pi < meshParticlePools.length; pi++) {
      const pool = meshParticlePools[pi];
      const list = pool.particles;
      const inst = pool.inst;
      let activeCount = 0;

      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (!p.active) continue;

        if (safeDt > 0) {
          p.age += safeDt;
          if (p.age >= p.maxAge) {
            p.active = false;
            continue;
          }

          const damp = Math.exp(-p.drag * safeDt);
          p.vx *= damp;
          p.vz *= damp;
          p.vy = (p.vy - p.gravity * safeDt) * Math.exp(-p.drag * 0.45 * safeDt);

          const flutterX = p.flutterAmp > 0 ? Math.sin(elapsed * p.flutterFreq + p.phase) * p.flutterAmp : 0;
          p.x += (p.vx + flutterX) * safeDt;
          p.y += p.vy * safeDt;
          p.z += p.vz * safeDt;

          const minY = roadSurfaceY(p.x) + 0.025;
          if (p.y < minY) {
            p.y = minY;
            p.vy = Math.abs(p.vy) * 0.22;
          }

          if (!p.alignVelocity) {
            p.rotX += p.spinX * safeDt;
            p.rotY += p.spinY * safeDt;
            p.rotZ += p.spinZ * safeDt;
          }
        }

        const u = clampJS(p.age / p.maxAge, 0, 1);
        let sc: number;
        if (u < 0.14) {
          const tIn = u / 0.14;
          sc = 0.2 + 0.96 * (1 - (1 - tIn) * (1 - tIn));
        } else if (u < 0.62) {
          sc = 1.16 - 0.16 * ((u - 0.14) / 0.48);
        } else {
          const tOut = (u - 0.62) / 0.38;
          sc = Math.max(0.001, 1.0 - tOut * tOut);
        }

        _posV.set(p.x, p.y, p.z);
        if (p.alignVelocity) {
          const horizSpd = Math.hypot(p.vx, p.vz);
          const yaw = Math.atan2(p.vx, p.vz);
          const pitch = Math.atan2(horizSpd, p.vy);
          _euler.set(pitch, yaw, 0);
        } else {
          const rockZ = p.flutterAmp > 0 ? Math.cos(elapsed * p.flutterFreq + p.phase) * 0.65 : 0;
          _euler.set(p.rotX, p.rotY, p.rotZ + rockZ);
        }
        _quat.setFromEuler(_euler);
        if (p.alignVelocity && p.stretchY > 1.01) {
          const s = p.baseScale * sc;
          const radialScale = p.stretchY > 3.5 ? 0.46 : 0.78;
          _scaleV.set(s * radialScale, s * p.stretchY, s * radialScale);
        } else {
          _scaleV.setScalar(p.baseScale * sc);
        }
        _matA.compose(_posV, _quat, _scaleV);
        inst.setMatrixAt(activeCount, _matA);

        if (pool.hasPalette) {
          inst.setColorAt(activeCount, PETAL_PALETTE[p.colorIndex]);
        }
        activeCount++;
      }

      inst.count = activeCount;
      inst.visible = activeCount > 0;
      if (activeCount > 0) {
        inst.instanceMatrix.needsUpdate = true;
        if (pool.hasPalette && inst.instanceColor) {
          inst.instanceColor.needsUpdate = true;
        }
      }
    }

    // 2. Step & upload instanced SpriteNodeMaterial billowing smoke/dust pool!
    let activeSmoke = 0;
    for (let i = 0; i < smokeParticles.length; i++) {
      const p = smokeParticles[i];
      if (!p.active) continue;

      if (safeDt > 0) {
        p.age += safeDt;
        if (p.age >= p.maxAge) {
          p.active = false;
          continue;
        }
        const damp = Math.exp(-p.drag * safeDt);
        p.vx *= damp;
        p.vz *= damp;
        p.vy = (p.vy - p.gravity * safeDt) * Math.exp(-p.drag * 0.5 * safeDt);
        p.x += p.vx * safeDt;
        p.y += p.vy * safeDt;
        p.z += p.vz * safeDt;
        p.rot += p.spin * safeDt;

        const minY = roadSurfaceY(p.x) + 0.04;
        if (p.y < minY) {
          p.y = minY;
          p.vy = Math.abs(p.vy) * 0.15;
        }
      }

      const u = clampJS(p.age / p.maxAge, 0, 1);
      // Smooth billow expansion & gentle fade-in / fade-out envelope (always <= 0.42!)
      const easeOut = 1 - (1 - u) * (1 - u);
      const scale = p.startScale + (p.endScale - p.startScale) * easeOut;
      const fadeIn = smoothstepJS(0.0, 0.16, u);
      const fadeOut = 1.0 - smoothstepJS(0.28, 1.0, u);
      const alpha = Math.min(0.42, p.peakAlpha * fadeIn * fadeOut);

      const i4 = activeSmoke * 4;
      smokePosScaleData[i4] = p.x;
      smokePosScaleData[i4 + 1] = p.y;
      smokePosScaleData[i4 + 2] = p.z;
      smokePosScaleData[i4 + 3] = scale;

      smokeParamData[i4] = alpha;
      smokeParamData[i4 + 1] = p.rot;
      smokeParamData[i4 + 2] = p.seed;
      smokeParamData[i4 + 3] = p.steamMix;
      activeSmoke++;
    }

    smokeSprite.count = activeSmoke;
    smokeSprite.visible = activeSmoke > 0;
    if (activeSmoke > 0) {
      smokePosScaleAttr.needsUpdate = true;
      smokeParamAttr.needsUpdate = true;
    }
  }

  // ==========================================================================
  // 3. ZERO-ALLOCATION PER-FRAME SYNC
  // ==========================================================================

  function sync(snapshot: GameSnapshot, dt: number): void {
    const elapsed = snapshot.elapsed;
    uTime.value = elapsed;
    updateDistrictDustTint(snapshot.activeTheme);

    // Detect restart / return-to-title rewind -> clear stale particles, hit records & event cursor
    if (prevElapsed >= 0 && elapsed < prevElapsed - 0.1) {
      clearAllParticles();
      hitRecordIds.fill(-1);
      hitRecordCursor = 0;
      lastProcessedEventId = -1;
      ribbonSnapAge = 0;
    }
    if (snapshot.phase === 'title' && prevPhase !== 'title') {
      lastProcessedEventId = -1;
      ribbonSnapAge = 0;
    }

    const bikeX = snapshot.kinematics.x;
    const bikeZ = snapshot.kinematics.z;

    // ------------------------------------------------------------------------
    // 3A. Sync Instanced Collectibles (48 Orchard Apples + 12 Golden Croissants)
    //     Preserves pop-out animation & smoothly fades/shrinks missed pickups behind hero (col.z < bikeZ - 0.6)!
    // ------------------------------------------------------------------------
    let appleCount = 0;
    let appleHaloCount = 0;
    let croissantCount = 0;
    let croissantHaloCount = 0;
    let croissantSparkleCount = 0;
    const collectibles = snapshot.collectibles;

    for (let i = 0; i < collectibles.length; i++) {
      const item: CollectibleItem = collectibles[i];
      if (!item.collected && item.z - bikeZ > 64.0) continue;
      const ry = roadSurfaceY(item.x);
      const slopeZ = roadCrownSlopeZ(item.x);
      const phase = item.id * 1.37 + item.z * 0.22;

      // Opus P0-6: Smoothly fade/shrink missed pickups once they pass 0.6m behind the hero!
      let behindScale = 1.0;
      if (!item.collected && item.z < bikeZ - 0.6) {
        const fadeT = clampJS((bikeZ - 0.6 - item.z) / 1.35, 0, 1);
        behindScale = 1.0 - fadeT * fadeT * (3.0 - 2.0 * fadeT);
        if (behindScale <= 0.01) continue;
      }

      if (item.kind === 'apple') {
        if (appleCount >= APPLE_POOL_SIZE) continue;
        if (item.collected && item.collectAge >= 0.28) continue;

        const baseLocalY = Math.max(0.36, item.y);
        let bodyY: number;
        let bodyScale: number;
        let haloScale = 0;

        if (!item.collected) {
          const bob = Math.sin(elapsed * 3.5 + phase) * 0.075;
          bodyY = ry + baseLocalY + bob;
          _euler.set(
            0.09 * Math.cos(elapsed * 2.1 + phase),
            elapsed * 1.85 + phase,
            0.14 * Math.sin(elapsed * 2.3 + phase)
          );
          bodyScale = behindScale;
          haloScale = clampJS(1.08 - (baseLocalY - 0.42) * 0.18, 0.62, 1.08) * behindScale;
        } else {
          const u = clampJS(item.collectAge / 0.28, 0, 1);
          const popScale =
            u < 0.30
              ? 1.0 + 0.52 * Math.sin((u / 0.30) * Math.PI * 0.5)
              : Math.max(0.001, 1.52 * (1.0 - ((u - 0.30) / 0.70) * ((u - 0.30) / 0.70)));
          const rise = 0.74 * (1.0 - (1.0 - u) * (1.0 - u));
          bodyY = ry + baseLocalY + rise;
          _euler.set(0.18 * u, elapsed * 1.85 + phase + u * 8.4, 0.25 * u);
          bodyScale = popScale;

          if (u < 0.45) {
            const hu = u / 0.45;
            haloScale = (1.0 + hu * 0.55) * (1.0 - hu);
          }
        }

        _posV.set(item.x, bodyY, item.z);
        _quat.setFromEuler(_euler);
        _scaleV.setScalar(bodyScale);
        _matA.compose(_posV, _quat, _scaleV);

        // Single matrix shared across fruit, pre-baked stem, and pre-baked leaf!
        appleFruitInst.setMatrixAt(appleCount, _matA);
        appleStemInst.setMatrixAt(appleCount, _matA);
        appleLeafInst.setMatrixAt(appleCount, _matA);
        appleCount++;

        if (haloScale > 0.01 && appleHaloCount < APPLE_POOL_SIZE) {
          _posV.set(item.x, ry + 0.019, item.z);
          _euler.set(0, 0, slopeZ);
          _quat.setFromEuler(_euler);
          _scaleV.setScalar(haloScale);
          _matB.compose(_posV, _quat, _scaleV);
          appleHaloInst.setMatrixAt(appleHaloCount++, _matB);
        }
      } else {
        // Golden Croissant
        if (croissantCount >= CROISSANT_POOL_SIZE) continue;
        if (item.collected && item.collectAge >= 0.34) continue;

        const baseLocalY = Math.max(0.46, item.y);
        let bodyY: number;
        let bodyScale: number;
        let haloScale = 0;

        if (!item.collected) {
          const bob = Math.sin(elapsed * 3.1 + phase) * 0.09;
          bodyY = ry + baseLocalY + bob;
          _euler.set(
            0.22 + 0.12 * Math.sin(elapsed * 2.4 + phase),
            elapsed * 1.65 + phase,
            0.16 * Math.cos(elapsed * 1.9 + phase)
          );
          bodyScale = behindScale;
          haloScale = clampJS(1.22 - (baseLocalY - 0.5) * 0.16, 0.72, 1.24) * behindScale;
        } else {
          const u = clampJS(item.collectAge / 0.34, 0, 1);
          const popScale =
            u < 0.28
              ? 1.0 + 0.62 * Math.sin((u / 0.28) * Math.PI * 0.5)
              : Math.max(0.001, 1.62 * (1.0 - ((u - 0.28) / 0.72) * ((u - 0.28) / 0.72)));
          const rise = 0.96 * (1.0 - (1.0 - u) * (1.0 - u));
          bodyY = ry + baseLocalY + rise;
          _euler.set(0.28, elapsed * 1.65 + phase + u * 10.5, 0.3 * u);
          bodyScale = popScale;

          if (u < 0.42) {
            const hu = u / 0.42;
            haloScale = (1.2 + hu * 0.65) * (1.0 - hu);
          }
        }

        _posV.set(item.x, bodyY, item.z);
        _quat.setFromEuler(_euler);
        _scaleV.setScalar(bodyScale);
        _matA.compose(_posV, _quat, _scaleV);
        croissantBodyInst.setMatrixAt(croissantCount++, _matA);

        // 3 delicate orbiting golden shimmer motes packed into 1 instanced batch!
        if (!item.collected) {
          for (let s = 0; s < 3; s++) {
            if (croissantSparkleCount >= CROISSANT_POOL_SIZE * 3) break;
            const orbA = elapsed * (2.6 + s * 0.45) + phase + s * 2.094395;
            const rOrb = 0.27 + 0.03 * Math.sin(elapsed * 3.8 + s);
            const twinkle = 0.68 + 0.48 * Math.sin(elapsed * 7.5 + s * 2.1 + phase);
            _posV.set(
              Math.cos(orbA) * rOrb,
              Math.sin(orbA * 1.5 + s * 1.1) * 0.13,
              Math.sin(orbA) * rOrb
            );
            _euler.set(orbA * 0.8, orbA * 1.4, 0);
            _quat.setFromEuler(_euler);
            _scaleV.setScalar(twinkle);
            _matB.compose(_posV, _quat, _scaleV);
            _matC.multiplyMatrices(_matA, _matB);
            croissantSparkleInst.setMatrixAt(croissantSparkleCount++, _matC);
          }
        }

        if (haloScale > 0.01 && croissantHaloCount < CROISSANT_POOL_SIZE) {
          _posV.set(item.x, ry + 0.020, item.z);
          _euler.set(0, 0, slopeZ);
          _quat.setFromEuler(_euler);
          _scaleV.setScalar(haloScale);
          _matB.compose(_posV, _quat, _scaleV);
          croissantHaloInst.setMatrixAt(croissantHaloCount++, _matB);
        }
      }
    }

    appleFruitInst.count = appleCount;
    appleFruitInst.visible = appleCount > 0;
    appleStemInst.count = appleCount;
    appleStemInst.visible = appleCount > 0;
    appleLeafInst.count = appleCount;
    appleLeafInst.visible = appleCount > 0;
    if (appleCount > 0) {
      appleFruitInst.instanceMatrix.needsUpdate = true;
      appleStemInst.instanceMatrix.needsUpdate = true;
      appleLeafInst.instanceMatrix.needsUpdate = true;
    }

    appleHaloInst.count = appleHaloCount;
    appleHaloInst.visible = appleHaloCount > 0;
    if (appleHaloCount > 0) appleHaloInst.instanceMatrix.needsUpdate = true;

    croissantBodyInst.count = croissantCount;
    croissantBodyInst.visible = croissantCount > 0;
    if (croissantCount > 0) croissantBodyInst.instanceMatrix.needsUpdate = true;

    croissantSparkleInst.count = croissantSparkleCount;
    croissantSparkleInst.visible = croissantSparkleCount > 0;
    if (croissantSparkleCount > 0) croissantSparkleInst.instanceMatrix.needsUpdate = true;

    croissantHaloInst.count = croissantHaloCount;
    croissantHaloInst.visible = croissantHaloCount > 0;
    if (croissantHaloCount > 0) croissantHaloInst.instanceMatrix.needsUpdate = true;

    // ------------------------------------------------------------------------
    // 3B. Sync Obstacles & Bespoke Parisian Grand Tour Setpieces
    // ------------------------------------------------------------------------
    let crateIdx = 0;
    let barrelIdx = 0;
    let signIdx = 0;
    let puddleIdx = 0;
    let rampIdx = 0;
    let springIdx = 0;
    let bridgeIdx = 0;
    let boostPadIdx = 0;
    let ringIdx = 0;
    let cartIdx = 0;
    const obstacles = snapshot.obstacles;

    for (let i = 0; i < obstacles.length; i++) {
      const obs: ObstacleItem = obstacles[i];
      const distAhead = obs.z - bikeZ;
      const ry = roadSurfaceY(obs.x);
      const slopeZ = roadCrownSlopeZ(obs.x);

      if (obs.kind === 'ramp') {
        if (rampIdx >= RAMP_POOL_SIZE || distAhead > 78.0 || distAhead < -12.0) continue;
        const slot = rampPool[rampIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        setSlotShadow(slot, distAhead <= OBSTACLE_SHADOW_DIST && distAhead >= -8.0);
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, 1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const vib = Math.exp(-ht * 8.0) * Math.sin(ht * 28.0) * 0.05;
          slot.body.position.set(0, vib, 0);
          slot.body.rotation.set(0, 0, 0);
          slot.body.scale.set(1, 1 + vib, 1);
        } else {
          slot.body.position.set(0, 0, 0);
          slot.body.rotation.set(0, 0, 0);
          slot.body.scale.set(1, 1, 1);
        }
        continue;
      }

      if (obs.kind === 'spring') {
        if (springIdx >= SPRING_POOL_SIZE || distAhead > OBSTACLE_CLUTTER_CULL_DIST || distAhead < -10.0) continue;
        const slot = springPool[springIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        setSlotShadow(slot, distAhead <= OBSTACLE_SHADOW_DIST && distAhead >= -8.0);
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, 1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const boing = Math.exp(-ht * 5.2) * Math.sin(ht * 26.0);
          const lift = Math.max(-0.08, boing * 0.22);
          slot.topDisc.position.y = 0.26 + lift;
          slot.coils.scale.set(1, 1 + lift * 2.2, 1);
        } else {
          const idleBob = Math.sin(elapsed * 4.0 + obs.id) * 0.015;
          slot.topDisc.position.y = 0.26 + idleBob;
          slot.coils.scale.set(1, 1 + idleBob * 1.5, 1);
        }
        continue;
      }

      if (obs.kind === 'bridge') {
        if (bridgeIdx >= BRIDGE_POOL_SIZE || distAhead > 92.0 || distAhead < -18.0) continue;
        const slot = bridgePool[bridgeIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, 0);
        const lenScale = clampJS((obs.radiusZ * 2) / BRIDGE_L, 0.6, 1.5);
        slot.root.scale.set(1, obs.height / BRIDGE_H, lenScale);
        slot.body.position.set(0, 0, 0);
        slot.body.rotation.set(0, 0, 0);
        setSlotShadow(slot, distAhead <= OBSTACLE_SHADOW_DIST && distAhead >= -14.0);
        continue;
      }

      if (obs.kind === 'boost_pad') {
        if (boostPadIdx >= BOOST_PAD_POOL_SIZE || distAhead > OBSTACLE_CLUTTER_CULL_DIST || distAhead < -10.0) continue;
        const slot = boostPadPool[boostPadIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        continue;
      }

      if (obs.kind === 'ring') {
        if (ringIdx >= RING_POOL_SIZE || distAhead > 82.0 || distAhead < -12.0) continue;
        const slot = ringPool[ringIdx++];
        slot.root.visible = true;
        const ringY = obs.y ?? RING_BASE_Y;
        const swayY = Math.sin(elapsed * 2.4 + obs.id) * 0.035;
        // Ground root flush on cobblestones so twin thin timber/rope posts never float!
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, 0);
        slot.posts.scale.set(1, ringY / RING_BASE_Y, 1);
        slot.body.position.set(0, ringY + swayY, 0);
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, 1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const spin = ht * 9.5;
          const expand = 1.0 + Math.min(0.42, ht * 1.15) * Math.exp(-ht * 2.4);
          slot.body.rotation.set(0, spin, ht * 1.4);
          slot.body.scale.setScalar(expand);
        } else {
          slot.body.rotation.set(0, Math.sin(elapsed * 1.3 + obs.id) * 0.08, Math.sin(elapsed * 0.9 + obs.id) * 0.05);
          slot.body.scale.setScalar(1.0);
        }
        continue;
      }

      if (obs.kind === 'cart') {
        if (cartIdx >= CART_POOL_SIZE || distAhead > OBSTACLE_CLUTTER_CULL_DIST || distAhead < -10.0) continue;
        const slot = cartPool[cartIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, (obs.vx ?? 0) < 0 ? Math.PI : 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        setSlotShadow(slot, distAhead <= OBSTACLE_SHADOW_DIST && distAhead >= -8.0);
        const spinAng = -obs.x / 0.28;
        slot.wheelL.rotation.z = spinAng;
        slot.wheelR.rotation.z = spinAng;
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, obs.x >= bikeX ? 1 : -1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const dir = hitRecordDirs[recIdx];
          const settle = 1.0 - Math.exp(-ht * 7.5);
          const hop = Math.max(0, Math.sin(Math.min(1, ht / 0.24) * Math.PI)) * 0.18;
          slot.body.position.set(0, hop, 0.22 * settle);
          slot.body.rotation.set(0.28 * settle, dir * 0.35 * settle, -dir * 0.22 * settle);
        } else {
          slot.body.position.set(0, 0, 0);
          slot.body.rotation.set(0, 0, 0);
        }
        continue;
      }

      // Astra P1.5: Hide non-essential distant obstacle clutter > 58m ahead (allow bashed debris slightly further behind while flying forward!)
      const minBehindCull = obs.hitKind === 'bash' ? -15.0 : -10.0;
      if (distAhead > OBSTACLE_CLUTTER_CULL_DIST || distAhead < minBehindCull) continue;

      let slot: ObstacleSlot | null = null;
      let sx = 1;
      let sy = 1;
      let sz = 1;
      let yOff = 0;
      let isPuddle = false;

      if (obs.kind === 'crate') {
        if (crateIdx >= CRATE_POOL_SIZE) continue;
        slot = cratePool[crateIdx++];
        sx = clampJS(obs.radiusX / CRATE_BASE_RX, 0.65, 1.85);
        sy = clampJS(obs.height / CRATE_BASE_H, 0.65, 1.85);
        sz = clampJS(obs.radiusZ / CRATE_BASE_RZ, 0.65, 1.85);
      } else if (obs.kind === 'barrel') {
        if (barrelIdx >= BARREL_POOL_SIZE) continue;
        slot = barrelPool[barrelIdx++];
        sx = clampJS(obs.radiusX / BARREL_BASE_R, 0.65, 1.85);
        sy = clampJS(obs.height / BARREL_BASE_H, 0.65, 1.85);
        sz = clampJS(obs.radiusZ / BARREL_BASE_R, 0.65, 1.85);
      } else if (obs.kind === 'sign') {
        if (signIdx >= SIGN_POOL_SIZE) continue;
        slot = signPool[signIdx++];
        sx = clampJS(obs.radiusX / SIGN_BASE_RX, 0.65, 1.85);
        sy = clampJS(obs.height / SIGN_BASE_H, 0.65, 1.85);
        sz = clampJS(obs.radiusZ / SIGN_BASE_RZ, 0.65, 1.85);
      } else {
        if (puddleIdx >= PUDDLE_POOL_SIZE) continue;
        slot = puddlePool[puddleIdx++];
        sx = clampJS(obs.radiusX / PUDDLE_BASE_RX, 0.55, 2.2);
        sy = 1.0;
        sz = clampJS(obs.radiusZ / PUDDLE_BASE_RZ, 0.55, 2.2);
        yOff = 0.012;
        isPuddle = true;
      }

      slot.root.visible = true;
      slot.root.position.set(obs.x, ry + yOff, obs.z);
      slot.root.rotation.set(0, obs.yaw, slopeZ);
      slot.root.scale.set(sx, sy, sz);
      if (!isPuddle) {
        setSlotShadow(slot, distAhead <= OBSTACLE_SHADOW_DIST && distAhead >= -8.0);
      }

      if (obs.hit || obs.hitKind !== undefined) {
        const recIdx = recordObstacleHit(obs.id, elapsed, obs.x >= bikeX ? 1 : -1);
        const recHt = Math.max(0, elapsed - hitRecordTimes[recIdx]);
        const ht =
          obs.hitAge !== undefined
            ? obs.hitAge > 0.002
              ? obs.hitAge
              : Math.max(obs.hitAge, recHt)
            : recHt;
        const dir = hitRecordDirs[recIdx];
        if (isPuddle) {
          const pulse = Math.exp(-ht * 5.2) * Math.sin(ht * 24.0) * 0.08;
          slot.body.position.set(0, 0, 0);
          slot.body.rotation.set(0, 0, 0);
          slot.body.scale.set(1 + pulse, 1, 1 + pulse);
        } else if (obs.hitKind === 'bash') {
          // Opus #4: Flying Bashed Debris — flies forward (+hitVz), outward (+hitVx), arcs up, spins rapidly & shrinks to 0 by 0.55s!
          const bashT = clampJS(ht / 0.55, 0, 1);
          if (bashT >= 1.0) {
            slot.root.visible = false;
            setSlotShadow(slot, false);
          } else {
            const vx = obs.hitVx ?? dir * 3.2;
            const vy = obs.hitVy ?? 4.2;
            const vz = obs.hitVz ?? Math.max(10.0, snapshot.kinematics.speed * 1.25);
            const flyX = obs.x + vx * ht;
            const flyY = Math.max(roadSurfaceY(flyX) + 0.04, ry + vy * ht - 0.5 * 16.0 * ht * ht);
            const flyZ = obs.z + vz * ht;
            slot.root.position.set(flyX, flyY, flyZ);
            setSlotShadow(slot, false);
            const shrinkT = smoothstepJS(0.24, 1.0, bashT);
            const bashScale = Math.max(0.001, 1.0 - shrinkT * shrinkT);
            slot.body.position.set(0, 0, 0);
            slot.body.rotation.set(ht * 15.0, dir * ht * 6.0, -dir * ht * 13.5);
            slot.body.scale.setScalar(bashScale);
          }
        } else if (obs.hitKind === 'pogo') {
          // Opus #2: Squashed Pogo Crate/Barrel/Sign — slams to (1.32, 0.25, 1.32) with crisp elastic rebound pop!
          const env = Math.exp(-ht * 5.8);
          const osc = Math.cos(ht * 19.5);
          const squashAmt = env * osc;
          const pogoSy = clampJS(1.0 - 0.75 * squashAmt, 0.25, 1.18);
          const pogoSxz = clampJS(1.0 + 0.32 * squashAmt, 0.90, 1.32);
          slot.body.position.set(0, 0, 0);
          slot.body.rotation.set(0, 0, Math.sin(ht * 24.0) * env * 0.06);
          slot.body.scale.set(pogoSxz, pogoSy, pogoSxz);
        } else {
          // Existing 'bonk' tumble for non-boost collisions
          const settle = 1.0 - Math.exp(-ht * 7.5);
          const wobble = Math.exp(-ht * 4.5) * Math.sin(ht * 19.0);
          const hop = Math.max(0, Math.sin(Math.min(1, ht / 0.24) * Math.PI)) * 0.16;
          slot.body.position.set(dir * 0.18 * settle, hop, 0.24 * settle);
          slot.body.rotation.set(0.32 * settle + wobble * 0.18, dir * 0.42 * settle, -dir * (0.28 * settle + wobble * 0.22));
          slot.body.scale.setScalar(1.0);
        }
      } else {
        slot.body.position.set(0, 0, 0);
        slot.body.rotation.set(0, 0, 0);
        slot.body.scale.setScalar(1.0);
      }
    }

    for (let i = crateIdx; i < CRATE_POOL_SIZE; i++) cratePool[i].root.visible = false;
    for (let i = barrelIdx; i < BARREL_POOL_SIZE; i++) barrelPool[i].root.visible = false;
    for (let i = signIdx; i < SIGN_POOL_SIZE; i++) signPool[i].root.visible = false;
    for (let i = puddleIdx; i < PUDDLE_POOL_SIZE; i++) puddlePool[i].root.visible = false;
    for (let i = rampIdx; i < RAMP_POOL_SIZE; i++) rampPool[i].root.visible = false;
    for (let i = springIdx; i < SPRING_POOL_SIZE; i++) springPool[i].root.visible = false;
    for (let i = bridgeIdx; i < BRIDGE_POOL_SIZE; i++) bridgePool[i].root.visible = false;
    for (let i = boostPadIdx; i < BOOST_PAD_POOL_SIZE; i++) boostPadPool[i].root.visible = false;
    for (let i = ringIdx; i < RING_POOL_SIZE; i++) ringPool[i].root.visible = false;
    for (let i = cartIdx; i < CART_POOL_SIZE; i++) cartPool[i].root.visible = false;

    // ------------------------------------------------------------------------
    // 3C. Sync Articulated Instanced Street Pigeons (4 draw calls for all 48 birds!)
    // ------------------------------------------------------------------------
    const flocks = snapshot.pigeons;
    const flockCount = Math.min(flocks.length, PIGEON_FLOCK_POOL_SIZE);
    let pigeonCount = 0;

    for (let f = 0; f < flockCount; f++) {
      const flock: PigeonFlockItem = flocks[f];
      if (!flock.startled && (flock.z - bikeZ > OBSTACLE_CLUTTER_CULL_DIST || flock.z - bikeZ < -10.0)) continue;
      const s0 = flock.seed | 0;
      const birdCount = hashInt(s0 * 31 + 7) > 0.34 ? 3 : 2;
      const sideBias = flock.x >= 0 ? 1 : -1;

      for (let b = 0; b < birdCount; b++) {
        if (pigeonCount >= MAX_PIGEON_INSTANCES) break;

        const bs = s0 * 97 + b * 389 + 17;
        const h1 = hashInt(bs);
        const h2 = hashInt(bs + 1);
        const h3 = hashInt(bs + 2);
        const h4 = hashInt(bs + 3);
        const h5 = hashInt(bs + 4);

        const clusterAng = (b / birdCount) * Math.PI * 2 + h1 * 1.4;
        const clusterDist = b === 0 ? 0.08 + h2 * 0.14 : 0.28 + h2 * 0.26;
        const startX = clampJS(flock.x + Math.cos(clusterAng) * clusterDist, -2.65, 2.65);
        const startZ = flock.z + Math.sin(clusterAng) * clusterDist;
        const startYaw = flock.yaw + (h3 - 0.5) * 2.4;
        const phase = h4 * Math.PI * 2;
        const groundY = roadSurfaceY(startX);

        let bx: number;
        let by: number;
        let bz: number;
        let pitch: number;
        let yaw: number;
        let bank: number;
        let headRx: number;
        let headRy: number;
        let lwRx: number;
        let lwRy: number;
        let lwRz: number;
        let rwRx: number;
        let rwRy: number;
        let rwRz: number;

        if (!flock.startled) {
          const peckWave = Math.sin(elapsed * (3.4 + h5 * 1.1) + phase);
          const peck = Math.max(0, peckWave - 0.52) * 2.15;
          const stepOff = Math.sin(elapsed * (1.8 + h1 * 0.7) + phase) * 0.065;
          bx = startX + Math.sin(startYaw) * stepOff;
          by = roadSurfaceY(bx);
          bz = startZ + Math.cos(startYaw) * stepOff;
          pitch = 0;
          yaw = startYaw + Math.sin(elapsed * 0.85 + phase) * 0.28;
          bank = 0;
          headRx = peck * 0.68;
          headRy = Math.sin(elapsed * 1.5 + phase) * 0.18;
          lwRx = 0;
          lwRy = -0.15;
          lwRz = -1.24;
          rwRx = 0;
          rwRy = 0.15;
          rwRz = 1.24;
        } else {
          const delay = b * 0.055 + h1 * 0.035;
          const ft = elapsed - flock.startleTime - delay;

          if (ft <= 0) {
            bx = startX;
            by = groundY;
            bz = startZ;
            pitch = -0.18;
            yaw = startYaw;
            bank = 0;
            headRx = -0.24;
            headRy = 0;
            lwRx = 0.1;
            lwRy = 0;
            lwRz = -0.55;
            rwRx = 0.1;
            rwRy = 0;
            rwRz = 0.55;
          } else {
            const birdSide = b === 2 ? -sideBias : sideBias;
            const flyDirX = birdSide * (2.25 + h2 * 1.45);
            const flySpeedZ = 3.2 + h3 * 2.2;
            const climbRate = 3.25 + h4 * 1.45;
            const flapFreq = 12.2 + h5 * 2.6;

            const easeLift = smoothstepJS(0, 0.30, ft);
            bx = startX + flyDirX * ft + Math.sin(ft * 2.5 + phase) * 0.58 * easeLift;
            by = groundY + 0.04 + climbRate * Math.pow(ft, 1.07) + 0.28 * Math.sin(ft * 3.2 + phase);
            bz = startZ + flySpeedZ * ft;

            if (by > 25.0 || ft > 5.4) continue;

            const vx = flyDirX + Math.cos(ft * 2.5 + phase) * 0.58 * 2.5 * easeLift;
            const vz = flySpeedZ;
            yaw = Math.atan2(vx, vz);
            bank = clampJS(-Math.atan2(vx, vz) * 0.48, -0.68, 0.68);
            pitch = -Math.min(0.46, 0.36 * easeLift);
            headRx = -0.16;
            headRy = 0;

            const flap = Math.sin(ft * flapFreq * Math.PI * 2 + phase);
            lwRx = 0.14 * flap;
            lwRy = 0;
            lwRz = 0.20 + 0.86 * flap;
            rwRx = 0.14 * flap;
            rwRy = 0;
            rwRz = -0.20 - 0.86 * flap;
          }
        }

        // Compose root bird world matrix
        _posV.set(bx, by, bz);
        _euler.set(pitch, yaw, bank);
        _quat.setFromEuler(_euler);
        _scaleV.set(1, 1, 1);
        _matA.compose(_posV, _quat, _scaleV);
        pigeonBodyInst.setMatrixAt(pigeonCount, _matA);

        // Articulated head matrix
        _posV.set(0, 0.235, 0.095);
        _euler.set(headRx, headRy, 0);
        _quat.setFromEuler(_euler);
        _matB.compose(_posV, _quat, _scaleV);
        _matC.multiplyMatrices(_matA, _matB);
        pigeonHeadInst.setMatrixAt(pigeonCount, _matC);

        // Articulated left wing matrix
        _posV.set(0.052, 0.155, 0.015);
        _euler.set(lwRx, lwRy, lwRz);
        _quat.setFromEuler(_euler);
        _matB.compose(_posV, _quat, _scaleV);
        _matC.multiplyMatrices(_matA, _matB);
        pigeonWingLInst.setMatrixAt(pigeonCount, _matC);

        // Articulated right wing matrix
        _posV.set(-0.052, 0.155, 0.015);
        _euler.set(rwRx, rwRy, rwRz);
        _quat.setFromEuler(_euler);
        _matB.compose(_posV, _quat, _scaleV);
        _matC.multiplyMatrices(_matA, _matB);
        pigeonWingRInst.setMatrixAt(pigeonCount, _matC);

        pigeonCount++;
      }
    }

    pigeonBodyInst.count = pigeonCount;
    pigeonBodyInst.visible = pigeonCount > 0;
    pigeonHeadInst.count = pigeonCount;
    pigeonHeadInst.visible = pigeonCount > 0;
    pigeonWingLInst.count = pigeonCount;
    pigeonWingLInst.visible = pigeonCount > 0;
    pigeonWingRInst.count = pigeonCount;
    pigeonWingRInst.visible = pigeonCount > 0;
    if (pigeonCount > 0) {
      pigeonBodyInst.instanceMatrix.needsUpdate = true;
      pigeonHeadInst.instanceMatrix.needsUpdate = true;
      pigeonWingLInst.instanceMatrix.needsUpdate = true;
      pigeonWingRInst.instanceMatrix.needsUpdate = true;
    }

    // ------------------------------------------------------------------------
    // 3D. Event-Driven Gameplay VFX Bursts (strictly deduplicated by ev.id!)
    //     + Hero Bike Tyre Trails (dry dust, wet spray, carving sparks, Flow petals!)
    // ------------------------------------------------------------------------
    const events = snapshot.events;
    if (events.length > 0) {
      // Detect fresh engine event-ID sequence reset (e.g. new run starting at id=1)
      const firstId = events[0].id;
      if (firstId !== undefined && firstId < lastProcessedEventId && elapsed < 1.0) {
        lastProcessedEventId = -1;
      }

      const legacyFresh = events !== lastEventsRef || elapsed !== prevElapsed || snapshot.phase !== prevPhase;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.id !== undefined) {
          if (ev.id <= lastProcessedEventId) continue;
          lastProcessedEventId = ev.id;
          emitEventBurst(ev, snapshot);
        } else if (legacyFresh) {
          emitEventBurst(ev, snapshot);
        }
      }
      lastEventsRef = events;
    }

    // Continuous Hero Bike Tyre Trails & Flow State Petals while riding!
    const safeDt = clampJS(dt, 0, 0.05);
    if (snapshot.phase === 'playing' && safeDt > 0) {
      const kin = snapshot.kinematics;
      const sinY = Math.sin(kin.yaw);
      const cosY = Math.cos(kin.yaw);
      const rearBaseX = bikeX - sinY * 0.56;
      const rearBaseZ = bikeZ - cosY * 0.56;
      // Opus P1-4: Offset hero tyre dust & wet water spray ~0.25m behind rear tyre contact!
      const tyreTrailX = rearBaseX - sinY * 0.25;
      const tyreTrailZ = rearBaseZ - cosY * 0.25;
      const groundY = roadSurfaceY(bikeX);
      const grounded = snapshot.jumpY < 0.08;
      const wetness = snapshot.activeTheme.cobbleWetness;

      // 1. Active Turbo Boost trailing golden sparkles behind rear wheel
      if (snapshot.stats.boostActive > 0) {
        boostTrailAccum += safeDt;
        const emitInterval = 0.032;
        const rearBaseY = groundY + snapshot.jumpY + 0.26;
        while (boostTrailAccum >= emitInterval) {
          boostTrailAccum -= emitInterval;
          spawnParticle(
            POOL_GOLD,
            rearBaseX + rng.range(-0.18, 0.18),
            rearBaseY + rng.range(0.0, 0.30),
            rearBaseZ + rng.range(-0.14, 0.10),
            rng.range(-0.85, 0.85),
            rng.range(0.45, 1.35),
            kin.speed * 0.45 - rng.range(1.2, 2.4),
            rng.range(0.28, 0.46),
            rng.range(0.60, 1.08),
            1.2,
            2.2,
            rng.range(-9, 9),
            rng.range(-10, 10),
            rng.range(-9, 9)
          );
        }
      } else {
        boostTrailAccum = 0;
      }

      // 2. Grounded Tyre Contact Trails: dry cobble dust OR wet water spray droplets (~0.25m behind tyre!)
      const skimTimer = snapshot.stats.skimTimer ?? 0;
      if (grounded && kin.speed > 3.5) {
        if (wetness > 0.35 && skimTimer <= 0) {
          tyreDustAccum = 0;
          wetSprayAccum += safeDt;
          const sprayInterval = clampJS(0.068 - wetness * 0.028, 0.036, 0.064);
          while (wetSprayAccum >= sprayInterval) {
            wetSprayAccum -= sprayInterval;
            const side = rng.chance(0.5) ? 1 : -1;
            spawnParticle(
              POOL_WATER,
              tyreTrailX + side * rng.range(0.03, 0.11),
              groundY + 0.06,
              tyreTrailZ - rng.range(0.0, 0.12),
              side * rng.range(0.45, 1.25),
              rng.range(0.95, 2.05),
              kin.speed * 0.56 - rng.range(0.6, 1.6),
              rng.range(0.26, 0.44),
              rng.range(0.56, 0.92),
              9.8,
              1.1,
              0,
              0,
              0,
              0,
              0,
              true
            );
            // Delicate damp mist puff behind rear tyre on wet cobbles
            if (rng.chance(0.42)) {
              spawnSmokePuff(
                tyreTrailX + rng.range(-0.08, 0.08),
                groundY + 0.10,
                tyreTrailZ - 0.08,
                rng.range(-0.35, 0.35),
                rng.range(0.25, 0.65),
                kin.speed * 0.50 - 0.6,
                rng.range(0.28, 0.44),
                0.12,
                0.32,
                0.18,
                -0.15,
                3.2,
                0.70
              );
            }
          }
        } else if (wetness <= 0.35 && skimTimer <= 0) {
          wetSprayAccum = 0;
          tyreDustAccum += safeDt;
          const dustInterval = clampJS(0.115 - kin.speed * 0.0032, 0.055, 0.105);
          while (tyreDustAccum >= dustInterval) {
            tyreDustAccum -= dustInterval;
            spawnSmokePuff(
              tyreTrailX + rng.range(-0.10, 0.10),
              groundY + 0.07,
              tyreTrailZ - rng.range(0.04, 0.14),
              rng.range(-0.38, 0.38),
              rng.range(0.18, 0.52),
              kin.speed * 0.48 - rng.range(0.4, 1.1),
              rng.range(0.30, 0.48),
              0.11,
              0.28,
              0.20,
              -0.10,
              3.4,
              0.0
            );
          }
        } else {
          wetSprayAccum = 0;
          tyreDustAccum = 0;
        }

        // 3. Tiered Carving / Skid Sparks (Tier 1 White -> Tier 2 Gold -> Tier 3 Ruby-Orange!)
        const carveTier = snapshot.stats.carveTier ?? 0;
        const carve = snapshot.stats.carveCharge;
        if (carveTier >= 1 || carve > 0.25) {
          carveSparkAccum += safeDt;
          const effTier = carveTier >= 1 ? carveTier : carve >= 0.78 ? 3 : carve >= 0.50 ? 2 : 1;
          const carveNorm = clampJS((carve - 0.25) / 0.75, 0, 1);
          const sparkInterval = effTier >= 3 ? 0.024 : effTier === 2 ? 0.036 : 0.052;
          const outDir = kin.roll >= 0 ? -1 : 1;
          while (carveSparkAccum >= sparkInterval) {
            carveSparkAccum -= sparkInterval;
            const sparkPool =
              effTier >= 3
                ? rng.chance(0.68)
                  ? POOL_RUBY
                  : POOL_GOLD
                : effTier === 2
                  ? POOL_GOLD
                  : POOL_WHITE;
            spawnParticle(
              sparkPool,
              tyreTrailX + outDir * rng.range(0.04, 0.14),
              groundY + 0.07,
              tyreTrailZ - rng.range(0.0, 0.12),
              outDir * rng.range(0.95, 2.35 + effTier * 0.35) + rng.range(-0.3, 0.3),
              rng.range(0.65, 1.65) * (0.75 + carveNorm * 0.45 + effTier * 0.12),
              kin.speed * 0.65 - rng.range(0.8, 1.8),
              rng.range(0.24, 0.42),
              rng.range(0.55, 0.92) * (0.85 + effTier * 0.16),
              5.2,
              2.2,
              rng.range(-12, 12),
              rng.range(-12, 12),
              rng.range(-12, 12)
            );
          }
        } else {
          carveSparkAccum = 0;
        }
      } else {
        tyreDustAccum = 0;
        wetSprayAccum = 0;
        carveSparkAccum = 0;
      }

      // 3B. S3 Hydroplane Skim Lush Cohesive White-Aqua Rooster-Tail Spray Sheet!
      if (skimTimer > 0) {
        skimSprayAccum += safeDt;
        const skimInterval = 0.014;
        while (skimSprayAccum >= skimInterval) {
          skimSprayAccum -= skimInterval;
          for (const side of [-1, 1]) {
            // Plump velocity-aligned water ribbon forming the core V-sheet
            spawnParticle(
              POOL_WATER,
              tyreTrailX + side * rng.range(0.05, 0.20),
              groundY + rng.range(0.06, 0.14),
              tyreTrailZ - rng.range(0.0, 0.18),
              side * rng.range(0.75, 2.25),
              rng.range(2.4, 4.8),
              kin.speed * rng.range(0.62, 0.76) - rng.range(0.4, 1.3),
              rng.range(0.36, 0.62),
              rng.range(0.95, 1.48),
              9.8,
              0.85,
              0,
              0,
              0,
              0,
              0,
              true,
              0,
              rng.range(2.3, 3.1)
            );
            // Luminous aqua / white sea-foam crest highlights riding the upper edge of the sheet
            const useWhiteFoam = rng.chance(0.46);
            spawnParticle(
              useWhiteFoam ? POOL_WHITE : POOL_AQUA,
              tyreTrailX + side * rng.range(0.08, 0.26),
              groundY + rng.range(0.10, 0.22),
              tyreTrailZ - rng.range(0.04, 0.22),
              side * rng.range(0.95, 2.55),
              rng.range(2.8, 5.1),
              kin.speed * rng.range(0.58, 0.74) - rng.range(0.5, 1.5),
              rng.range(0.32, 0.54),
              rng.range(0.88, 1.38),
              9.4,
              0.9,
              0,
              0,
              0,
              0,
              0,
              true,
              0,
              rng.range(1.9, 2.7)
            );
          }
          // Soft billowing translucent white-aqua spray mist bridging droplets into a cohesive sheet
          const mistSide = rng.chance(0.5) ? 1 : -1;
          spawnSmokePuff(
            tyreTrailX + mistSide * rng.range(0.12, 0.34),
            groundY + rng.range(0.14, 0.42),
            tyreTrailZ - rng.range(0.06, 0.28),
            mistSide * rng.range(0.65, 1.65),
            rng.range(1.4, 2.9),
            kin.speed * 0.62 - rng.range(0.4, 1.1),
            rng.range(0.34, 0.56),
            rng.range(0.22, 0.34),
            rng.range(0.58, 0.92),
            rng.range(0.32, 0.38),
            -0.18,
            2.5,
            0.96
          );
        }
      } else {
        skimSprayAccum = 0;
      }

      // 3C. S2 Vespa Slipstream Draft Aerodynamic White-Gold Wind Streaks!
      const draftCharge = snapshot.stats.draftCharge ?? 0;
      if (draftCharge > 0.15) {
        draftStreakAccum += safeDt;
        const streakInterval = clampJS(0.056 - draftCharge * 0.032, 0.020, 0.052);
        const draftBaseY = groundY + snapshot.jumpY + 0.62;
        while (draftStreakAccum >= streakInterval) {
          draftStreakAccum -= streakInterval;
          const side = rng.chance(0.5) ? 1 : -1;
          const poolIdx = rng.chance(0.55) ? POOL_WHITE : POOL_GOLD;
          spawnParticle(
            poolIdx,
            bikeX + side * rng.range(0.34, 0.78),
            draftBaseY + rng.range(-0.28, 0.52),
            bikeZ + rng.range(0.9, 2.3),
            side * rng.range(0.12, 0.42),
            rng.range(-0.12, 0.24),
            kin.speed * 0.14 - rng.range(4.8, 7.8),
            rng.range(0.20, 0.34),
            rng.range(0.68, 1.05) * (0.80 + draftCharge * 0.35),
            0.15,
            0.8,
            0,
            0,
            0,
            0,
            0,
            true,
            0,
            4.2
          );
        }
      } else {
        draftStreakAccum = 0;
      }

      // 4. Joyful Rose & Gold Petals streaming softly during Flow State!
      if (snapshot.stats.flowActive) {
        flowPetalAccum += safeDt;
        const petalInterval = 0.062;
        const flowBaseY = groundY + snapshot.jumpY + 0.48;
        while (flowPetalAccum >= petalInterval) {
          flowPetalAccum -= petalInterval;
          const side = rng.chance(0.5) ? 1 : -1;
          spawnParticle(
            POOL_PETAL,
            bikeX + side * rng.range(0.28, 0.56),
            flowBaseY + rng.range(-0.10, 0.42),
            bikeZ - rng.range(0.15, 0.50),
            side * rng.range(0.45, 1.25),
            rng.range(0.45, 1.35),
            kin.speed * 0.58 - rng.range(0.6, 1.5),
            rng.range(0.68, 1.12),
            rng.range(0.82, 1.26),
            0.95,
            1.8,
            rng.range(-4, 4),
            rng.range(-5, 5),
            rng.range(-4, 4),
            rng.range(0.45, 0.85),
            rng.range(3.8, 5.4),
            false,
            Math.floor(rng.range(0, PETAL_PALETTE.length))
          );
        }
      } else {
        flowPetalAccum = 0;
      }
    } else {
      boostTrailAccum = 0;
      tyreDustAccum = 0;
      wetSprayAccum = 0;
      carveSparkAccum = 0;
      flowPetalAccum = 0;
      skimSprayAccum = 0;
      draftStreakAccum = 0;
    }

    // ------------------------------------------------------------------------
    // 3D2. Sync Predicted Touchdown Landing Marker (Opus T2-3)
    // ------------------------------------------------------------------------
    const predLanding = snapshot.predictedLanding;
    if (snapshot.phase === 'playing' && predLanding != null && snapshot.jumpY > 0.15) {
      const lx = clampJS(predLanding.x, -ROAD_HALF_WIDTH + 0.18, ROAD_HALF_WIDTH - 0.18);
      const groundSurface = roadSurfaceY(lx);
      const ly = !predLanding.isPogoTarget && predLanding.y > 0.85 ? predLanding.y + 0.035 : groundSurface + 0.035;
      landingMarkerMesh.visible = true;
      landingMarkerMesh.position.set(lx, ly, predLanding.z);
      landingMarkerMesh.rotation.set(0, 0, roadCrownSlopeZ(lx));
      uLandingPogo.value = predLanding.isPogoTarget ? 1.0 : 0.0;
      uLandingAlpha.value = smoothstepJS(0.15, 0.34, snapshot.jumpY);
    } else {
      landingMarkerMesh.visible = false;
      uLandingAlpha.value = 0.0;
    }

    // Advance physics (when not paused) and upload all active instanced VFX pools!
    stepAndUploadParticles(dt, elapsed, snapshot.phase !== 'paused' && dt > 0);

    // ------------------------------------------------------------------------
    // 3E. Grand Tour Finish-Line Festival Archway & Clean Vanishing Ribbon (Opus P0-F)
    // ------------------------------------------------------------------------
    if (snapshot.finishArchZ !== null) {
      finishArchRoot.visible = true;
      finishArchRoot.position.set(0, 0, snapshot.finishArchZ);
      const archShadowNow = Math.abs(snapshot.finishArchZ - bikeZ) <= OBSTACLE_SHADOW_DIST;
      if (archShadowEnabled !== archShadowNow) {
        archShadowEnabled = archShadowNow;
        for (let k = 0; k < archShadowMeshes.length; k++) {
          archShadowMeshes[k].castShadow = archShadowNow;
        }
      }
      const crossed = snapshot.phase === 'victory' || bikeZ >= snapshot.finishArchZ;
      if (crossed) {
        ribbonSnapAge = Math.min(3.0, ribbonSnapAge + safeDt);
        if (ribbonSnapAge >= 0.85) {
          ribbonLeftPivot.scale.set(0, 1, 1);
          ribbonRightPivot.scale.set(0, 1, 1);
          ribbonLeftPivot.visible = false;
          ribbonRightPivot.visible = false;
        } else {
          ribbonLeftPivot.visible = true;
          ribbonRightPivot.visible = true;
          const u = clampJS(ribbonSnapAge / 0.85, 0, 1);
          const snap = 1.0 - (1.0 - u) * (1.0 - u);
          const flutter = Math.sin(elapsed * 11.0) * 0.14;
          const shrinkT = clampJS((ribbonSnapAge - 0.35) / 0.50, 0, 1);
          const scaleX = 1.0 - shrinkT * shrinkT * (3.0 - 2.0 * shrinkT);
          ribbonLeftPivot.scale.set(scaleX, 1, 1);
          ribbonRightPivot.scale.set(scaleX, 1, 1);
          ribbonLeftPivot.rotation.set(0.28 * snap, -1.12 * snap, -0.52 * snap + flutter * 0.5);
          ribbonLeftPivot.position.set(-2.96, 0.96 + 0.55 * snap, 0.35 * snap);
          ribbonRightPivot.rotation.set(0.28 * snap, 1.12 * snap, 0.52 * snap - flutter * 0.5);
          ribbonRightPivot.position.set(2.96, 0.96 + 0.55 * snap, 0.35 * snap);
        }
      } else {
        ribbonSnapAge = 0;
        ribbonLeftPivot.visible = true;
        ribbonRightPivot.visible = true;
        ribbonLeftPivot.scale.set(1, 1, 1);
        ribbonRightPivot.scale.set(1, 1, 1);
        ribbonLeftPivot.rotation.set(0, 0, 0);
        ribbonLeftPivot.position.set(-2.96, 0.96, 0);
        ribbonRightPivot.rotation.set(0, 0, 0);
        ribbonRightPivot.position.set(2.96, 0.96, 0);
      }
    } else {
      finishArchRoot.visible = false;
      ribbonSnapAge = 0;
      ribbonLeftPivot.visible = true;
      ribbonRightPivot.visible = true;
      ribbonLeftPivot.scale.set(1, 1, 1);
      ribbonRightPivot.scale.set(1, 1, 1);
    }

    prevElapsed = elapsed;
    prevPhase = snapshot.phase;
  }

  function dispose(): void {
    for (let i = 0; i < owned.instancedMeshes.length; i++) {
      owned.instancedMeshes[i].dispose();
    }
    owned.instancedMeshes.length = 0;

    for (let i = 0; i < owned.geometries.length; i++) {
      owned.geometries[i].dispose();
    }
    owned.geometries.length = 0;

    for (let i = 0; i < owned.materials.length; i++) {
      owned.materials[i].dispose();
    }
    owned.materials.length = 0;

    for (let i = 0; i < owned.textures.length; i++) {
      owned.textures[i].dispose();
    }
    owned.textures.length = 0;
  }

  return {
    root,
    sync,
    dispose
  };
}
