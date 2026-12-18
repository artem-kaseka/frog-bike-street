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
  length,
  max,
  mix,
  modelWorldMatrix,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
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
import type {
  CollectibleItem,
  GameEvent,
  GamePhase,
  GameSnapshot,
  ObstacleItem,
  PigeonFlockItem
} from './types.ts';

export interface GameWorldProps {
  root: THREE.Group;
  sync(snapshot: GameSnapshot, dt: number): void;
  dispose(): void;
}

// --- Pool Capacities (pre-allocated once at init; zero per-frame allocations in sync()) ---
const APPLE_POOL_SIZE = 48;
const CROISSANT_POOL_SIZE = 12;
const CRATE_POOL_SIZE = 24;
const BARREL_POOL_SIZE = 16;
const SIGN_POOL_SIZE = 12;
const PUDDLE_POOL_SIZE = 16;
const RAMP_POOL_SIZE = 8;
const SPRING_POOL_SIZE = 8;
const BRIDGE_POOL_SIZE = 4;
const BOOST_PAD_POOL_SIZE = 8;
const RING_POOL_SIZE = 8;
const CART_POOL_SIZE = 6;
const PIGEON_FLOCK_POOL_SIZE = 16;
const PIGEONS_PER_FLOCK = 3;

const SPARKLE_GOLD_POOL_SIZE = 64;
const SPARKLE_RUBY_POOL_SIZE = 20;
const DUST_PUFF_POOL_SIZE = 24;
const WATER_DROP_POOL_SIZE = 24;
const FEATHER_POOL_SIZE = 20;

// --- Road Crown Geometry (matches src/street.ts exactly so every prop grounds flush on cobblestones!) ---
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

interface StaticGeoPart {
  geo: THREE.BufferGeometry;
  pos?: [number, number, number];
  rot?: [number, number, number];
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
    if (part.pos || part.rot) {
      posV.set(part.pos ? part.pos[0] : 0, part.pos ? part.pos[1] : 0, part.pos ? part.pos[2] : 0);
      euler.set(part.rot ? part.rot[0] : 0, part.rot ? part.rot[1] : 0, part.rot ? part.rot[2] : 0);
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

/** Perky curved orchard apple leaf geometry. */
function createAppleLeafGeometry(): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.056, 10, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) * 1.6;
    const y = pos.getY(i) * 0.18;
    const z = pos.getZ(i) * 0.72;
    // Gentle upward curl along length and soft V-cup along width
    const bendY = y + (x * x) * 1.65 + Math.abs(z) * 0.18;
    pos.setXYZ(i, x, bendY, z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted curved golden-butter French croissant geometry with 7 laminated pastry folds. */
function createCroissantGeometry(): THREE.BufferGeometry {
  const segU = 42;
  const segV = 14;
  const arcSpan = 2.38; // curved C-crescent
  const arcRadius = 0.195;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segU; iu++) {
    const u = iu / segU; // 0 .. 1 tip to tip
    const ang = (u - 0.5) * arcSpan;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);

    // Taper smoothly to crispy horn tips, lush puffy center
    const sinU = Math.sin(u * Math.PI);
    const baseR = 0.012 + 0.088 * Math.pow(Math.max(0, sinU), 0.74);
    // 7 distinct rolled laminated pastry segments
    const foldWave = Math.pow(Math.abs(Math.sin(u * 7.0 * Math.PI)), 0.62);
    const rTube = baseR * (0.86 + 0.19 * foldWave);

    // Slight gentle arch lift in center of crescent
    const cx = sa * arcRadius;
    const cy = 0.022 * sinU;
    const cz = (ca - 0.76) * arcRadius;

    // Local radial outward vector in XZ plane
    const radX = sa;
    const radZ = ca;

    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      const phi = v * Math.PI * 2;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);

      // Slightly flatter underside & taller puffed top crown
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

  // Watertight pinched horn end caps at both croissant tips (u = 0 and u = 1)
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
  const pts = 8; // alternating outer tips & inner notches
  const positions: number[] = [];
  const indices: number[] = [];

  // 0: top apex, 1: bottom apex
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

  // Center vertex (index 0)
  positions.push(0, 0, 0);
  uvs.push(0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const rn = r / rings; // 0..1 normalized shoreline radius
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Smooth multi-harmonic organic coastline (distinct natural puddle shape!)
      const organic =
        1.0 +
        0.13 * Math.sin(a * 2.0 + 0.55) +
        0.095 * Math.cos(a * 3.0 - 0.85) +
        0.055 * Math.sin(a * 5.0 + 1.25) +
        0.025 * Math.cos(a * 7.0 - 0.3);
      const px = ca * rn * organic * PUDDLE_BASE_RX;
      const pz = sa * rn * organic * PUDDLE_BASE_RZ;
      positions.push(px, 0, pz);
      // Polar-normalized UV so length(uv - 0.5)*2 === rn exactly along the irregular coastline!
      uvs.push(0.5 + 0.5 * rn * ca, 0.5 + 0.5 * rn * sa);
    }
  }

  // Center fan
  for (let s = 0; s < segs; s++) {
    const next = (s + 1) % segs;
    indices.push(0, 1 + next, 1 + s);
  }
  // Outer rings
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

/** Tapered swept pigeon wing airfoil geometry (shared across all 48 pooled pigeons!). */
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
    // Flip triangle winding after negative X scale so normals & shadows stay outward!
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
    const ny = y / 0.0775; // -1 (quill) .. +1 (tip)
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
  const geo = new THREE.SphereGeometry(0.044, 8, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = y / 0.044;
    const pinch = ny > 0 ? 1.0 - 0.58 * ny : 1.0 + 0.12 * ny;
    pos.setXYZ(i, x * pinch, y * 1.48, z * pinch);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// PROCEDURAL CHALKBOARD TEXTURE (Bistro A-Frame Sign — NO brands/logos!)
// ============================================================================

function createBistroChalkboardTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 576;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Deep Parisian chalkboard slate background
  const bg = ctx.createRadialGradient(256, 280, 40, 256, 288, 360);
  bg.addColorStop(0, '#2B3338');
  bg.addColorStop(0.65, '#1E2428');
  bg.addColorStop(1, '#161B1E');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 576);

  // Subtle dusty chalk smudge patina (seeded deterministic!)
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

  // Hand-chalked double decorative corner frame
  ctx.strokeStyle = 'rgba(246, 236, 212, 0.84)';
  ctx.lineWidth = 6;
  ctx.strokeRect(26, 26, 460, 524);
  ctx.strokeStyle = 'rgba(244, 198, 102, 0.65)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(38, 38, 436, 500);

  // Corner botanical dots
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

  // --- Steaming Espresso Cup & Saucer (top half, warm ivory chalk) ---
  ctx.save();
  ctx.translate(256, 215);

  // Rising aromatic steam wisps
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

  // Cup handle
  ctx.strokeStyle = '#F7EEDB';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(76, 8, 28, -Math.PI * 0.45, Math.PI * 0.48);
  ctx.stroke();

  // Cup silhouette
  ctx.fillStyle = '#F7EEDB';
  ctx.beginPath();
  ctx.moveTo(-76, -34);
  ctx.lineTo(76, -34);
  ctx.quadraticCurveTo(72, 54, 40, 64);
  ctx.lineTo(-40, 64);
  ctx.quadraticCurveTo(-72, 54, -76, -34);
  ctx.closePath();
  ctx.fill();

  // Warm golden-terracotta stripe across cup
  ctx.fillStyle = '#D97248';
  ctx.fillRect(-66, 2, 132, 16);

  // Dark rich espresso rim ellipse
  ctx.fillStyle = '#4A2B18';
  ctx.beginPath();
  ctx.ellipse(0, -34, 72, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#FFF5E0';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Saucer
  ctx.fillStyle = '#E8DCC4';
  ctx.beginPath();
  ctx.ellipse(0, 72, 108, 16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#F9F2E2';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // Decorative divider wave + star
  ctx.strokeStyle = 'rgba(244, 198, 102, 0.85)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(88, 326);
  ctx.lineTo(224, 326);
  ctx.moveTo(288, 326);
  ctx.lineTo(424, 326);
  ctx.stroke();

  // 4-point sparkle star in divider center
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

  // --- Golden Hand-Chalked French Croissant (lower half) ---
  ctx.save();
  ctx.translate(256, 434);

  // Curved crescent pastry body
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

  // Laminated crescent crease lines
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

  // Cheerful tiny chalk sparkle dots around croissant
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

// ============================================================================
// PURE TSL NODE MATERIALS (WebGPU + WebGL 2 Portable!)
// ============================================================================

/** Glossy waxy red orchard apple material reusing hero appleSkin texture + sunlit rim glow. */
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
    const topSun = smoothstep(float(-0.14), float(0.15), positionLocal.y);
    return texCol.mul(mix(vec3(0.92, 0.72, 0.70), vec3(1.22, 1.06, 0.94), topSun));
  })();

  mat.emissiveNode = Fn(() => {
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(normalWorld, viewDir)), float(0.0), float(1.0))), float(2.4));
    return vec3(0.55, 0.12, 0.06).mul(float(0.12).add(fresnel.mul(0.42)));
  })();

  return mat;
}

/** Golden French croissant material with flaky pastry ridges & RenderPipeline bloom Fresnel sheen! */
function createCroissantMaterial(uTime: TimeUniform): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF5DF'),
    roughness: 0.28,
    metalness: 0.04,
    clearcoat: 0.52,
    clearcoatRoughness: 0.20,
    sheen: 0.26,
    sheenColor: new THREE.Color('#FFE28A'),
    sheenRoughness: 0.42
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const pleat = abs(sin(vUv.x.mul(21.991148))); // 7 rolled croissant folds
    const seam = smoothstep(float(0.0), float(0.32), pleat);
    const flaky = sin(vUv.x.mul(95.0).add(sin(vUv.y.mul(36.0)).mul(1.8))).mul(0.5).add(0.5);
    const topCrown = smoothstep(float(-0.07), float(0.08), positionLocal.y);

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
    const fresnel = pow(float(1.0).sub(clamp(abs(dot(normalWorld, viewDir)), float(0.0), float(1.0))), float(2.0));
    const ridgeGlow = smoothstep(float(0.25), float(0.95), abs(sin(vUv.x.mul(21.991148))));
    const pulse = float(0.86).add(sin(uTime.mul(4.4).add(positionWorld.z.mul(0.45))).mul(0.14));
    // Peaking ~1.05..1.42 on golden rim triggers postprocess.ts selective MRT emissive bloom (threshold 0.82..1.35)!
    return vec3(1.16, 0.78, 0.18).mul(float(0.26).add(fresnel.mul(0.96)).add(ridgeGlow.mul(0.14))).mul(pulse);
  })();

  return mat;
}

/** Grounded collectible halo ring material (warm golden-green for apples, rich honey-gold for croissants). */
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
    const p = positionLocal.xz;
    const r = length(p);
    const pulse = float(0.84).add(sin(uTime.mul(4.2).add(positionWorld.z.mul(0.35))).mul(0.16));
    const ringBand = smoothstep(float(0.13), float(0.23), r).mul(smoothstep(float(0.35), float(0.24), r));
    const innerFill = smoothstep(float(0.24), float(0.02), r).mul(0.22);
    return clamp(ringBand.add(innerFill), float(0.0), float(1.0)).mul(pulse);
  });

  mat.colorNode = Fn(() => {
    const r = length(positionLocal.xz);
    const grad = smoothstep(float(0.14), float(0.32), r);
    return mix(cInVec, cOutVec, grad);
  })();

  mat.opacityNode = computeRing().mul(0.62);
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
    // Longitudinal wood grain waves + subtle knots
    const grainWave = sin(p.y.mul(52.0).add(sin(p.x.mul(10.5).add(p.z.mul(9.0))).mul(2.8)))
      .mul(0.5)
      .add(0.5);
    const fineFiber = sin(p.x.mul(14.0).add(p.y.mul(110.0)).add(p.z.mul(14.0))).mul(0.5).add(0.5);
    // Plank-to-plank warm tonal variation
    const plankBand = floor(p.y.mul(6.5).add(0.5));
    const plankTone = fract(sin(plankBand.mul(17.31)).mul(43758.5453));

    const darkOak = tintVec.mul(vec3(0.66, 0.58, 0.50));
    const lightOak = tintVec.mul(vec3(1.12, 1.06, 0.96));
    const col = mix(darkOak, lightOak, grainWave.mul(0.65).add(fineFiber.mul(0.22)).add(plankTone.mul(0.18))).toVar();

    // Subtle ground contact AO near cobblestones & sunlit top-edge crispness
    const groundAO = smoothstep(float(0.0), float(0.16), p.y);
    col.mulAssign(float(0.80).add(groundAO.mul(0.22)));

    if (withStencil) {
      // Crisp European market stencil: double forest-green flanking stripes + vintage terracotta orchard diamond!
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
    const ang = atan(p.z, p.x); // -PI..PI
    const staveCoord = ang.div(6.2831853).add(0.5).mul(16.0);
    const staveIdx = floor(staveCoord);
    const staveFrac = fract(staveCoord);

    // Per-stave coopered oak warmth variation
    const staveHash = fract(sin(staveIdx.mul(23.17).add(4.1)).mul(43758.5453));
    const grain = sin(p.x.mul(45.0).add(p.z.mul(45.0)).add(sin(p.y.mul(12.0)).mul(2.6))).mul(0.5).add(0.5);
    const vFiber = sin(ang.mul(64.0).add(p.y.mul(9.0))).mul(0.5).add(0.5);

    const agedOak = vec3(0.48, 0.27, 0.13);
    const warmOak = vec3(0.76, 0.49, 0.24);
    const col = mix(agedOak, warmOak, staveHash.mul(0.52).add(grain.mul(0.32)).add(vFiber.mul(0.16))).toVar();

    // Crisp dark recessed stave seam grooves (faded cleanly on flat top/bottom heads)
    const sideMask = smoothstep(float(0.24), float(0.27), length(p.xz));
    const distEdge = abs(staveFrac.sub(0.5)).mul(2.0);
    const seam = smoothstep(float(0.86), float(0.98), distEdge).mul(sideMask);
    col.mulAssign(float(1.0).sub(seam.mul(0.54)));

    // Subtle vintage burgundy wine patina near top head & contact AO at base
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

/** Forged wrought-iron barrel hoop material with subtle golden-hour rim glint & brushed patina. */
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

/** Sparkling morning puddle material in pure TSL (animated concentric ripples, clearcoat sky mirror, crisp wet cobble rim). */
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

    // Two organic concentric ripple rings radiating gently outward + morning breeze capillary wavelets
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

    // Rich sunlit Mediterranean sky reflection vs deep cerulean puddle depth
    const deepAqua = vec3(0.14, 0.34, 0.54);
    const skyBlue = vec3(0.48, 0.74, 0.94);
    const goldenSky = vec3(1.05, 0.84, 0.52);
    const sunForward = pow(max(dot(viewDir.negate(), SUN_DIR_NODE), float(0.0)), float(2.5));
    const skyReflect = mix(skyBlue, goldenSky, clamp(sunForward.mul(0.72).add(0.18), float(0.0), float(1.0)));

    const waterCol = mix(deepAqua, skyReflect, clamp(fresnel.mul(0.85).add(0.24), float(0.0), float(1.0))).toVar();
    // Crisp bright sky-white meniscus shoreline glint for instant readability from afar!
    waterCol.addAssign(vec3(0.48, 0.66, 0.82).mul(meniscus));

    // Crisp darkened wet cobblestone damp border rim around water edge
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

    const sunSparkle = vec3(1.18, 0.94, 0.56).mul(specGlint.mul(1.05).add(crestWave.mul(0.22))).mul(waterMask);
    const rimGlint = vec3(0.32, 0.54, 0.72).mul(meniscus.mul(0.32));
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

/** HDR blooming golden sparkle material for orbiting croissant shimmer & VFX stars. */
function createSparkleMaterial(
  baseHex: string,
  emissiveVec: [number, number, number]
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color(baseHex),
    roughness: 0.18,
    metalness: 0.22
  });
  mat.emissiveNode = vec3(emissiveVec[0], emissiveVec[1], emissiveVec[2]);
  return mat;
}

// ============================================================================
// PROP SLOT INTERFACES & BUILDERS
// ============================================================================

interface AppleSlot {
  root: THREE.Group;
  body: THREE.Group;
  halo: THREE.Mesh;
}

interface CroissantSlot {
  root: THREE.Group;
  body: THREE.Group;
  sparkleOrbit: THREE.Group;
  sparkles: THREE.Mesh[];
  halo: THREE.Mesh;
}

interface ObstacleSlot {
  root: THREE.Group;
  body: THREE.Group;
}

interface PooledPigeonBird {
  group: THREE.Group;
  leftWing: THREE.Group;
  rightWing: THREE.Group;
  head: THREE.Group;
}

interface PigeonFlockSlot {
  root: THREE.Group;
  birds: PooledPigeonBird[];
}

interface ParticleUnit {
  mesh: THREE.Mesh;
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
}

function createParticlePool(
  parent: THREE.Group,
  count: number,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  castShadow: boolean
): ParticleUnit[] {
  const pool: ParticleUnit[] = [];
  for (let i = 0; i < count; i++) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = false;
    parent.add(mesh);
    pool.push({
      mesh,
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
      alignVelocity: false
    });
  }
  return pool;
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
    textures: []
  };

  const rng = new SeededRNG(20261218);
  const uTime = uniform(0.0);

  // ==========================================================================
  // 1. SHARED GEOMETRIES & MATERIALS
  // ==========================================================================

  // Collectibles
  const appleGeo = trackGeo(owned, createOrchardAppleGeometry());
  const stemGeo = trackGeo(owned, new THREE.CylinderGeometry(0.008, 0.011, 0.088, 6));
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
  const goldSparkleMat = trackMat(owned, createSparkleMaterial('#FFE482', [1.58, 1.18, 0.34]));
  const rubySparkleMat = trackMat(owned, createSparkleMaterial('#F44252', [1.18, 0.24, 0.20]));

  // Obstacles: Wooden Market Crate (baked into 4 lean draw-call meshes per crate with true local-Y oak grain & AO!)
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

  // Obstacles: Oak Wine Barrel (baked 4 forged iron hoops into 1 lean mesh -> 3 meshes per barrel!)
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

  // Obstacles: Café Bistro A-Frame Sign (baked into 4 lean meshes per sign!)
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

  // Transform a local panel offset (lx, ly, lz) under pivot (0, 0.86, 0) & rotation.x = rx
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
    // Bake front (-Z) face pre-rotated PI around Y before tilting by rx so chalk art faces outward & upright!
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

  // Obstacles: Sparkling Morning Puddle
  const puddleGeo = trackGeo(owned, createPuddleGeometry());
  const puddleMat = trackMat(owned, createMorningPuddleMaterial(uTime));

  // --- NEW INTERACTIVE JUMP SPOTS & LEVEL SETPIECES (pure three/webgpu + three/tsl!) ---

  // 1. Wooden Cobblestone Jump Ramp (1.48m wide x 3.30m long x 0.82m tall with glowing TSL scrolling chevron deck & pennants!)
  const RAMP_W = 1.48;
  const RAMP_L = 3.30;
  const RAMP_H = 0.82;
  const rampSlopeLen = Math.hypot(RAMP_L, RAMP_H);
  const rampPitch = Math.atan2(RAMP_H, RAMP_L);

  const rampDeckGeo = trackGeo(owned, new THREE.BoxGeometry(RAMP_W, 0.06, rampSlopeLen));
  const rampDeckMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.62, metalness: 0.0 });
      const u = uv();
      // Scrolling warm golden-marigold chevron stripes pointing up the ramp (+V)
      const chevron = abs(u.x.sub(0.5)).mul(1.85);
      const scroll = fract(u.y.mul(4.0).sub(chevron).sub(uTime.mul(1.55)));
      const stripe = smoothstep(0.18, 0.28, scroll).mul(smoothstep(0.68, 0.58, scroll));
      const woodBase = vec3(0.42, 0.25, 0.13);
      const arrowGold = vec3(1.0, 0.78, 0.18);
      const edgeTrim = smoothstep(0.43, 0.48, abs(u.x.sub(0.5)));
      const baseCol = mix(woodBase, arrowGold, stripe.mul(0.88));
      m.colorNode = mix(baseCol, vec3(0.95, 0.88, 0.72), edgeTrim.mul(0.75));
      m.emissiveNode = vec3(1.0, 0.68, 0.14).mul(stripe.mul(0.55));
      return m;
    })()
  );

  // Side timber braces & corner pennant poles baked cleanly
  const tmpRampRail = new THREE.BoxGeometry(0.10, 0.14, rampSlopeLen);
  const tmpRampPost = new THREE.BoxGeometry(0.11, RAMP_H, 0.11);
  const tmpRampMidPost = new THREE.BoxGeometry(0.09, RAMP_H * 0.52, 0.09);
  const tmpRampCross = new THREE.BoxGeometry(RAMP_W - 0.14, 0.10, 0.10);
  const tmpFlagPole = new THREE.CylinderGeometry(0.018, 0.022, 0.76, 8);
  const rampFrameGeo = trackGeo(
    owned,
    bakeStaticParts([
      { geo: tmpRampRail, pos: [-RAMP_W * 0.5 + 0.05, RAMP_H * 0.5 - 0.05, 0], rot: [-rampPitch, 0, 0] },
      { geo: tmpRampRail, pos: [RAMP_W * 0.5 - 0.05, RAMP_H * 0.5 - 0.05, 0], rot: [-rampPitch, 0, 0] },
      { geo: tmpRampPost, pos: [-RAMP_W * 0.5 + 0.07, RAMP_H * 0.5, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampPost, pos: [RAMP_W * 0.5 - 0.07, RAMP_H * 0.5, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampMidPost, pos: [-RAMP_W * 0.5 + 0.07, RAMP_H * 0.26, 0.08] },
      { geo: tmpRampMidPost, pos: [RAMP_W * 0.5 - 0.07, RAMP_H * 0.26, 0.08] },
      { geo: tmpRampCross, pos: [0, RAMP_H - 0.14, RAMP_L * 0.5 - 0.08] },
      { geo: tmpRampCross, pos: [0, RAMP_H * 0.36, RAMP_L * 0.5 - 0.08] },
      { geo: tmpFlagPole, pos: [-RAMP_W * 0.5 + 0.06, RAMP_H + 0.36, RAMP_L * 0.5 - 0.08] },
      { geo: tmpFlagPole, pos: [RAMP_W * 0.5 - 0.06, RAMP_H + 0.36, RAMP_L * 0.5 - 0.08] }
    ])
  );
  tmpRampRail.dispose();
  tmpRampPost.dispose();
  tmpRampMidPost.dispose();
  tmpRampCross.dispose();
  tmpFlagPole.dispose();

  const pennantShape = new THREE.Shape();
  pennantShape.moveTo(0, 0.14);
  pennantShape.lineTo(0.44, 0.0);
  pennantShape.lineTo(0, -0.14);
  pennantShape.closePath();
  const rampPennantGeo = trackGeo(owned, new THREE.ShapeGeometry(pennantShape));
  const rampPennantMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.58, metalness: 0.0, side: THREE.DoubleSide });
      const u = uv();
      const flutter = sin(uTime.mul(7.5).add(u.x.mul(10.0))).mul(u.x).mul(0.05);
      m.positionNode = positionLocal.add(vec3(0.0, 0.0, flutter));
      const stripe = smoothstep(0.45, 0.55, sin(u.x.mul(18.0)).mul(0.5).add(0.5));
      m.colorNode = mix(vec3(0.88, 0.20, 0.18), vec3(1.0, 0.78, 0.22), stripe);
      m.emissiveNode = vec3(0.35, 0.12, 0.04);
      return m;
    })()
  );

  // 2. Springy Bistro Trampoline Pad (striped canopy disc on 4 brass coil springs!)
  const springBaseGeo = trackGeo(owned, new THREE.CylinderGeometry(0.76, 0.80, 0.06, 20));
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
  const springPadGeo = trackGeo(owned, new THREE.CylinderGeometry(0.74, 0.72, 0.10, 24));
  const springPadMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.44, metalness: 0.0 });
      const px = positionLocal.x;
      const pz = positionLocal.z;
      const r = length(vec2(px, pz)).div(0.74);
      const ang = atan(pz, px);
      const wedge = smoothstep(-0.08, 0.08, sin(ang.mul(6.0)));
      const striped = mix(vec3(0.88, 0.22, 0.20), vec3(0.99, 0.94, 0.82), wedge);
      const pulse = sin(uTime.mul(5.2)).mul(0.5).add(0.5);
      const centerRing = smoothstep(0.46, 0.34, r);
      const innerDot = smoothstep(0.20, 0.14, r);
      const bullseye = mix(vec3(0.24, 0.78, 0.36), vec3(1.0, 0.84, 0.22), innerDot);
      m.colorNode = mix(striped, bullseye, centerRing);
      m.emissiveNode = vec3(0.32, 0.88, 0.36).mul(centerRing).mul(float(0.38).add(pulse.mul(0.35)));
      return m;
    })()
  );

  // 3. Elevated Festival Wooden Market Bridge (1.80m wide x 12.4m long, 1.05m high, open archway underneath + glowing lanterns!)
  const BRIDGE_W = 1.80;
  const BRIDGE_L = 12.4;
  const BRIDGE_H = 1.05;
  const bridgeWoodGeo = trackGeo(
    owned,
    (() => {
      const tmpDeck = new THREE.BoxGeometry(BRIDGE_W, 0.12, BRIDGE_L);
      const tmpCurb = new THREE.BoxGeometry(0.11, 0.16, BRIDGE_L);
      const tmpLeg = new THREE.BoxGeometry(0.13, BRIDGE_H, 0.13);
      const tmpRailPost = new THREE.CylinderGeometry(0.028, 0.032, 1.15, 8);
      const tmpBrace = new THREE.BoxGeometry(0.08, 0.42, 0.08);
      const parts: StaticGeoPart[] = [
        { geo: tmpDeck, pos: [0, BRIDGE_H - 0.06, 0] },
        { geo: tmpCurb, pos: [-BRIDGE_W * 0.5 + 0.055, BRIDGE_H + 0.06, 0] },
        { geo: tmpCurb, pos: [BRIDGE_W * 0.5 - 0.055, BRIDGE_H + 0.06, 0] }
      ];
      const legZs = [-BRIDGE_L * 0.46, -BRIDGE_L * 0.16, BRIDGE_L * 0.16, BRIDGE_L * 0.46];
      for (const lz of legZs) {
        parts.push({ geo: tmpLeg, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H * 0.5, lz] });
        parts.push({ geo: tmpLeg, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H * 0.5, lz] });
        parts.push({ geo: tmpRailPost, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 0.56, lz] });
        parts.push({ geo: tmpRailPost, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 0.56, lz] });
        parts.push({ geo: tmpBrace, pos: [-BRIDGE_W * 0.5 + 0.20, BRIDGE_H - 0.22, lz], rot: [0, 0, -0.68] });
        parts.push({ geo: tmpBrace, pos: [BRIDGE_W * 0.5 - 0.20, BRIDGE_H - 0.22, lz], rot: [0, 0, 0.68] });
      }
      const baked = bakeStaticParts(parts);
      tmpDeck.dispose();
      tmpCurb.dispose();
      tmpLeg.dispose();
      tmpRailPost.dispose();
      tmpBrace.dispose();
      return baked;
    })()
  );

  const bridgeLanternGeo = trackGeo(
    owned,
    (() => {
      const tmpBulb = new THREE.SphereGeometry(0.085, 10, 8);
      const parts: StaticGeoPart[] = [];
      const legZs = [-BRIDGE_L * 0.46, -BRIDGE_L * 0.16, BRIDGE_L * 0.16, BRIDGE_L * 0.46];
      for (const lz of legZs) {
        parts.push({ geo: tmpBulb, pos: [-BRIDGE_W * 0.5 + 0.07, BRIDGE_H + 1.15, lz] });
        parts.push({ geo: tmpBulb, pos: [BRIDGE_W * 0.5 - 0.07, BRIDGE_H + 1.15, lz] });
      }
      const baked = bakeStaticParts(parts);
      tmpBulb.dispose();
      return baked;
    })()
  );
  const bridgeLanternMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.2, metalness: 0.0 });
      m.colorNode = vec3(1.0, 0.94, 0.72);
      m.emissiveNode = vec3(1.65, 1.05, 0.34);
      return m;
    })()
  );

  // Glowing golden centerline guide strip along the bridge deck so players spot elevated deck immediately!
  const bridgeRunnerGeo = trackGeo(owned, new THREE.PlaneGeometry(0.86, BRIDGE_L - 0.3));
  bridgeRunnerGeo.rotateX(-Math.PI * 0.5);
  const bridgeRunnerMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0.0 });
      const u = uv();
      const chev = abs(u.x.sub(0.5)).mul(1.7);
      const wave = fract(u.y.mul(9.0).sub(chev).sub(uTime.mul(1.8)));
      const bar = smoothstep(0.25, 0.38, wave).mul(smoothstep(0.66, 0.52, wave));
      m.colorNode = mix(vec3(0.72, 0.22, 0.20), vec3(1.0, 0.82, 0.32), bar.mul(0.85));
      m.emissiveNode = vec3(0.92, 0.56, 0.12).mul(bar.mul(0.45));
      return m;
    })()
  );

  // 4. Glowing Golden Speed-Boost Cobblestone Chevron Pad
  const boostPadGeo = trackGeo(owned, new THREE.BoxGeometry(1.52, 0.036, 2.76));
  const boostPadMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.28, metalness: 0.15 });
      const u = uv();
      const vDist = abs(u.x.sub(0.5)).mul(1.65);
      const scroll = fract(u.y.mul(3.0).sub(vDist).sub(uTime.mul(3.2)));
      const chev = smoothstep(0.14, 0.24, scroll).mul(smoothstep(0.62, 0.50, scroll));
      const border = smoothstep(0.43, 0.48, abs(u.x.sub(0.5))).max(smoothstep(0.45, 0.49, abs(u.y.sub(0.5))));
      const base = mix(vec3(0.22, 0.16, 0.10), vec3(1.0, 0.82, 0.20), chev);
      m.colorNode = mix(base, vec3(0.88, 0.68, 0.24), border);
      m.emissiveNode = vec3(1.85, 1.15, 0.18).mul(chev.add(border.mul(0.25)));
      return m;
    })()
  );

  // 5. Overhead Festive Floral & Golden Brass Trick Hoop (hovering ~2.15m above jump spots!)
  const ringTorusGeo = trackGeo(owned, new THREE.TorusGeometry(0.96, 0.075, 14, 32));
  const ringGoldMat = trackMat(
    owned,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.20, metalness: 0.88 });
      const pulse = sin(uTime.mul(4.5)).mul(0.25).add(0.85);
      m.colorNode = vec3(1.0, 0.84, 0.28);
      m.emissiveNode = vec3(1.45, 0.92, 0.18).mul(pulse);
      return m;
    })()
  );
  const ringLeafGeo = trackGeo(
    owned,
    (() => {
      const tmpLeaf = new THREE.SphereGeometry(0.115, 8, 6);
      tmpLeaf.scale(1.45, 0.48, 0.52);
      const parts: StaticGeoPart[] = [];
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const side = k % 2 === 0 ? 1 : -1;
        parts.push({
          geo: tmpLeaf,
          pos: [Math.cos(a) * 0.99, Math.sin(a) * 0.99, side * 0.042],
          rot: [side * 0.24, 0, a + Math.PI * 0.5 + side * 0.22]
        });
      }
      const baked = bakeStaticParts(parts);
      tmpLeaf.dispose();
      return baked;
    })()
  );
  const ringLeafMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#3F9E4C', roughness: 0.52, metalness: 0.0 })
  );

  // 6. Rolling Wooden European Bakery Cart (moving hazard with spinning wheels, flour sacks & baguettes!)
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

  // Street Pigeons (matching European street pigeon sculpt in src/street.ts!)
  const pigeonBodyGeo = trackGeo(owned, new THREE.SphereGeometry(0.088, 12, 10));
  pigeonBodyGeo.scale(0.86, 0.88, 1.38);
  const pigeonBellyGeo = trackGeo(owned, new THREE.SphereGeometry(0.068, 10, 8));
  pigeonBellyGeo.scale(0.82, 0.76, 1.12);
  const pigeonNeckGeo = trackGeo(owned, new THREE.CylinderGeometry(0.042, 0.058, 0.075, 10));
  const pigeonTailGeo = trackGeo(owned, new THREE.BoxGeometry(0.088, 0.014, 0.135));
  const pigeonSkullGeo = trackGeo(owned, new THREE.SphereGeometry(0.044, 10, 8));
  const pigeonBeakGeo = trackGeo(owned, new THREE.ConeGeometry(0.013, 0.044, 6));
  pigeonBeakGeo.rotateX(Math.PI * 0.5);
  const pigeonEyeGeo = trackGeo(owned, new THREE.SphereGeometry(0.008, 6, 5));
  const pigeonWingLGeo = trackGeo(owned, createPigeonWingGeometry(1));
  const pigeonWingRGeo = trackGeo(owned, createPigeonWingGeometry(-1));
  const pigeonCovertGeo = trackGeo(owned, new THREE.SphereGeometry(0.054, 8, 6));
  pigeonCovertGeo.scale(1.5, 0.28, 0.95);
  const pigeonLegGeo = trackGeo(owned, new THREE.CylinderGeometry(0.006, 0.006, 0.075, 5));

  const pigeonBodyMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#838E9B', roughness: 0.60, metalness: 0.0 })
  );
  const pigeonBellyMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#C4CCD6', roughness: 0.68, metalness: 0.0 })
  );
  const pigeonNeckMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#3A705E',
      roughness: 0.28,
      metalness: 0.24,
      iridescence: 0.90,
      iridescenceIOR: 1.42
    })
  );
  const pigeonWingMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#4B5462', roughness: 0.66, metalness: 0.0 })
  );
  const pigeonBeakMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({ color: '#E87E3C', roughness: 0.46, metalness: 0.0 })
  );
  const pigeonEyeMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#15181C',
      roughness: 0.08,
      metalness: 0.0,
      clearcoat: 1.0
    })
  );

  // VFX Particle Geometries & Materials
  const vfxSparkleGeo = trackGeo(owned, createSparkleStarGeometry(0.056, 0.084));
  const vfxDustGeo = trackGeo(owned, new THREE.IcosahedronGeometry(0.092, 1));
  const vfxDropGeo = trackGeo(owned, createWaterDropGeometry());
  const vfxFeatherGeo = trackGeo(owned, createFeatherGeometry());

  const vfxDustMat = trackMat(
    owned,
    new THREE.MeshStandardMaterial({
      color: '#F2E4CC',
      roughness: 0.94,
      metalness: 0.0,
      emissive: '#6E5A3E',
      emissiveIntensity: 0.14
    })
  );
  const vfxDropMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#9ED8FF',
      roughness: 0.04,
      metalness: 0.02,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      emissive: '#5EA8DF',
      emissiveIntensity: 0.42
    })
  );
  const vfxFeatherMat = trackMat(
    owned,
    new THREE.MeshPhysicalMaterial({
      color: '#EDF1F6',
      roughness: 0.42,
      metalness: 0.0,
      iridescence: 0.72,
      sheen: 0.65,
      sheenColor: new THREE.Color('#CBE8FF'),
      sheenRoughness: 0.45,
      side: THREE.DoubleSide
    })
  );

  // ==========================================================================
  // 2. PRE-ALLOCATE OBJECT POOLS
  // ==========================================================================

  // --- 2A. Orchard Apple Pool (48) ---
  const appleGroup = new THREE.Group();
  appleGroup.name = 'ApplePool';
  root.add(appleGroup);
  const applePool: AppleSlot[] = [];

  for (let i = 0; i < APPLE_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;

    const body = new THREE.Group();
    const fruit = new THREE.Mesh(appleGeo, appleMat);
    fruit.castShadow = true;
    fruit.receiveShadow = true;
    body.add(fruit);

    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.position.set(0.008, 0.16, 0);
    stem.rotation.z = -0.22;
    stem.castShadow = true;
    body.add(stem);

    const leaf = new THREE.Mesh(appleLeafGeo, appleLeafMat);
    leaf.position.set(0.068, 0.178, 0.018);
    leaf.rotation.set(0.24, 0.35, 0.34);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    body.add(leaf);

    slotRoot.add(body);

    const halo = new THREE.Mesh(haloGeo, appleHaloMat);
    halo.castShadow = false;
    halo.receiveShadow = false;
    halo.renderOrder = 2;
    slotRoot.add(halo);

    appleGroup.add(slotRoot);
    applePool.push({ root: slotRoot, body, halo });
  }

  // --- 2B. Golden Croissant Pool (12) ---
  const croissantGroup = new THREE.Group();
  croissantGroup.name = 'CroissantPool';
  root.add(croissantGroup);
  const croissantPool: CroissantSlot[] = [];

  for (let i = 0; i < CROISSANT_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;

    const body = new THREE.Group();
    const pastry = new THREE.Mesh(croissantGeo, croissantMat);
    pastry.castShadow = true;
    pastry.receiveShadow = true;
    body.add(pastry);

    const sparkleOrbit = new THREE.Group();
    const sparkles: THREE.Mesh[] = [];
    for (let s = 0; s < 3; s++) {
      const sp = new THREE.Mesh(orbitSparkleGeo, goldSparkleMat);
      sp.castShadow = false;
      sp.receiveShadow = false;
      sparkleOrbit.add(sp);
      sparkles.push(sp);
    }
    body.add(sparkleOrbit);
    slotRoot.add(body);

    const halo = new THREE.Mesh(haloGeo, croissantHaloMat);
    halo.castShadow = false;
    halo.receiveShadow = false;
    halo.renderOrder = 2;
    slotRoot.add(halo);

    croissantGroup.add(slotRoot);
    croissantPool.push({ root: slotRoot, body, sparkleOrbit, sparkles, halo });
  }

  // --- 2C. Wooden Market Crate Pool (24) ---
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
    cratePool.push({ root: slotRoot, body });
  }

  // --- 2D. Oak Wine Barrel Pool (16) ---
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
    bung.castShadow = true;
    bung.receiveShadow = true;
    body.add(bung);

    slotRoot.add(body);
    barrelGroup.add(slotRoot);
    barrelPool.push({ root: slotRoot, body });
  }

  // --- 2E. Café Bistro A-Frame Sign Pool (12) ---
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
    chalkFaces.receiveShadow = true;
    body.add(chalkFaces);

    const brass = new THREE.Mesh(signBrassGeo, signBrassMat);
    brass.castShadow = true;
    body.add(brass);

    slotRoot.add(body);
    signGroup.add(slotRoot);
    signPool.push({ root: slotRoot, body });
  }

  // --- 2F. Sparkling Morning Puddle Pool (16) ---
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
    puddlePool.push({ root: slotRoot, body });
  }

  // --- 2F2. Wooden Jump Ramp Pool (8) ---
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

    const frame = new THREE.Mesh(rampFrameGeo, crateWoodMat);
    frame.castShadow = true;
    frame.receiveShadow = true;
    body.add(frame);

    for (const side of [-1, 1]) {
      const flag = new THREE.Mesh(rampPennantGeo, rampPennantMat);
      flag.position.set(side * (RAMP_W * 0.5 - 0.06), RAMP_H + 0.58, RAMP_L * 0.5 - 0.08);
      flag.rotation.y = side > 0 ? 0.18 : Math.PI - 0.18;
      body.add(flag);
    }

    slotRoot.add(body);
    rampGroup.add(slotRoot);
    rampPool.push({ root: slotRoot, body });
  }

  // --- 2F3. Springy Bistro Trampoline Pad Pool (8) ---
  interface SpringSlot extends ObstacleSlot {
    topDisc: THREE.Mesh;
    coils: THREE.Mesh;
  }
  const springGroup = new THREE.Group();
  springGroup.name = 'SpringPool';
  root.add(springGroup);
  const springPool: SpringSlot[] = [];
  for (let i = 0; i < SPRING_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const base = new THREE.Mesh(springBaseGeo, crateTrimMat);
    base.position.y = 0.03;
    base.castShadow = true;
    base.receiveShadow = true;
    body.add(base);

    const coils = new THREE.Mesh(springCoilGeo, signBrassMat);
    coils.castShadow = true;
    body.add(coils);

    const topDisc = new THREE.Mesh(springPadGeo, springPadMat);
    topDisc.position.y = 0.25;
    topDisc.castShadow = true;
    topDisc.receiveShadow = true;
    body.add(topDisc);

    slotRoot.add(body);
    springGroup.add(slotRoot);
    springPool.push({ root: slotRoot, body, topDisc, coils });
  }

  // --- 2F4. Elevated Festival Wooden Market Bridge Pool (4) ---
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
    runner.position.y = BRIDGE_H + 0.008;
    runner.receiveShadow = true;
    body.add(runner);

    const lanterns = new THREE.Mesh(bridgeLanternGeo, bridgeLanternMat);
    body.add(lanterns);

    slotRoot.add(body);
    bridgeGroup.add(slotRoot);
    bridgePool.push({ root: slotRoot, body });
  }

  // --- 2F5. Glowing Golden Speed-Boost Pad Pool (8) ---
  const boostPadGroup = new THREE.Group();
  boostPadGroup.name = 'BoostPadPool';
  root.add(boostPadGroup);
  const boostPadPool: ObstacleSlot[] = [];
  for (let i = 0; i < BOOST_PAD_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const pad = new THREE.Mesh(boostPadGeo, boostPadMat);
    pad.position.y = 0.018;
    pad.receiveShadow = true;
    body.add(pad);

    slotRoot.add(body);
    boostPadGroup.add(slotRoot);
    boostPadPool.push({ root: slotRoot, body });
  }

  // --- 2F6. Overhead Festive Golden Trick Hoop Pool (8) ---
  const ringGroup = new THREE.Group();
  ringGroup.name = 'RingPool';
  root.add(ringGroup);
  const ringPool: ObstacleSlot[] = [];
  for (let i = 0; i < RING_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const body = new THREE.Group();

    const hoop = new THREE.Mesh(ringTorusGeo, ringGoldMat);
    hoop.castShadow = true;
    body.add(hoop);

    const leaves = new THREE.Mesh(ringLeafGeo, ringLeafMat);
    body.add(leaves);

    slotRoot.add(body);
    ringGroup.add(slotRoot);
    ringPool.push({ root: slotRoot, body });
  }

  // --- 2F7. Rolling Wooden European Bakery Cart Pool (6) ---
  interface CartSlot extends ObstacleSlot {
    wheelL: THREE.Mesh;
    wheelR: THREE.Mesh;
  }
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
    cartPool.push({ root: slotRoot, body, wheelL, wheelR });
  }

  // --- 2G. Interactive Street Pigeon Pool (16 flocks × 3 birds = 48 birds) ---
  const pigeonGroup = new THREE.Group();
  pigeonGroup.name = 'PigeonFlockPool';
  root.add(pigeonGroup);
  const pigeonPool: PigeonFlockSlot[] = [];

  for (let f = 0; f < PIGEON_FLOCK_POOL_SIZE; f++) {
    const flockRoot = new THREE.Group();
    flockRoot.visible = false;
    const birds: PooledPigeonBird[] = [];

    for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
      const birdGroup = new THREE.Group();

      const bodyMesh = new THREE.Mesh(pigeonBodyGeo, pigeonBodyMat);
      bodyMesh.position.set(0, 0.125, 0);
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      birdGroup.add(bodyMesh);

      const belly = new THREE.Mesh(pigeonBellyGeo, pigeonBellyMat);
      belly.position.set(0, 0.102, 0.012);
      birdGroup.add(belly);

      const neck = new THREE.Mesh(pigeonNeckGeo, pigeonNeckMat);
      neck.position.set(0, 0.195, 0.075);
      neck.rotation.x = 0.25;
      neck.castShadow = true;
      birdGroup.add(neck);

      const tail = new THREE.Mesh(pigeonTailGeo, pigeonWingMat);
      tail.position.set(0, 0.105, -0.145);
      tail.rotation.x = -0.18;
      tail.castShadow = true;
      birdGroup.add(tail);

      const head = new THREE.Group();
      head.position.set(0, 0.235, 0.095);
      const skull = new THREE.Mesh(pigeonSkullGeo, pigeonBodyMat);
      skull.castShadow = true;
      head.add(skull);

      const beak = new THREE.Mesh(pigeonBeakGeo, pigeonBeakMat);
      beak.position.set(0, -0.005, 0.052);
      head.add(beak);

      for (const side of [-1, 1]) {
        const eye = new THREE.Mesh(pigeonEyeGeo, pigeonEyeMat);
        eye.position.set(side * 0.032, 0.012, 0.025);
        head.add(eye);
      }
      birdGroup.add(head);

      const makeWingPivot = (side: 1 | -1): THREE.Group => {
        const wp = new THREE.Group();
        wp.position.set(side * 0.052, 0.155, 0.015);
        const wingMesh = new THREE.Mesh(side === 1 ? pigeonWingLGeo : pigeonWingRGeo, pigeonWingMat);
        wingMesh.castShadow = true;
        wingMesh.receiveShadow = true;
        wp.add(wingMesh);

        const covert = new THREE.Mesh(pigeonCovertGeo, pigeonBodyMat);
        covert.position.set(side * 0.08, 0.006, 0.008);
        wp.add(covert);

        birdGroup.add(wp);
        return wp;
      };

      const leftWing = makeWingPivot(1);
      const rightWing = makeWingPivot(-1);

      for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(pigeonLegGeo, pigeonBeakMat);
        leg.position.set(side * 0.028, 0.038, 0);
        birdGroup.add(leg);
      }

      flockRoot.add(birdGroup);
      birds.push({ group: birdGroup, leftWing, rightWing, head });
    }

    pigeonGroup.add(flockRoot);
    pigeonPool.push({ root: flockRoot, birds });
  }

  // --- 2H. Pooled Gameplay VFX Particle Bursts (136 pre-allocated meshes) ---
  const vfxGroup = new THREE.Group();
  vfxGroup.name = 'GameplayVFXPool';
  root.add(vfxGroup);

  const goldSparklePool = createParticlePool(vfxGroup, SPARKLE_GOLD_POOL_SIZE, vfxSparkleGeo, goldSparkleMat, false);
  const rubySparklePool = createParticlePool(vfxGroup, SPARKLE_RUBY_POOL_SIZE, vfxSparkleGeo, rubySparkleMat, false);
  const dustPuffPool = createParticlePool(vfxGroup, DUST_PUFF_POOL_SIZE, vfxDustGeo, vfxDustMat, false);
  const waterDropPool = createParticlePool(vfxGroup, WATER_DROP_POOL_SIZE, vfxDropGeo, vfxDropMat, false);
  const featherPool = createParticlePool(vfxGroup, FEATHER_POOL_SIZE, vfxFeatherGeo, vfxFeatherMat, false);

  const allParticlePools: ParticleUnit[][] = [
    goldSparklePool,
    rubySparklePool,
    dustPuffPool,
    waterDropPool,
    featherPool
  ];
  const poolCursors = new Int32Array(allParticlePools.length);

  // Zero-allocation obstacle hit-tumble ring buffer (survives sliding-window array shifts!)
  const HIT_RECORD_CAP = 32;
  const hitRecordIds = new Int32Array(HIT_RECORD_CAP);
  const hitRecordTimes = new Float32Array(HIT_RECORD_CAP);
  const hitRecordDirs = new Int8Array(HIT_RECORD_CAP);
  hitRecordIds.fill(-1);
  let hitRecordCursor = 0;

  let prevElapsed = -1;
  let prevPhase: GamePhase | null = null;
  let lastEventsRef: readonly GameEvent[] | null = null;
  let boostTrailAccum = 0;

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

  function acquireParticle(poolIndex: number): ParticleUnit {
    const pool = allParticlePools[poolIndex];
    const len = pool.length;
    let cursor = poolCursors[poolIndex];
    // Prefer an inactive slot first; fall back to round-robin recycle if saturated
    for (let k = 0; k < len; k++) {
      const idx = (cursor + k) % len;
      if (!pool[idx].active) {
        poolCursors[poolIndex] = (idx + 1) % len;
        return pool[idx];
      }
    }
    const recycled = pool[cursor];
    poolCursors[poolIndex] = (cursor + 1) % len;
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
    alignVelocity = false
  ): void {
    const p = acquireParticle(poolIndex);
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

    p.mesh.position.set(x, y, z);
    p.mesh.rotation.set(p.rotX, p.rotY, p.rotZ);
    p.mesh.scale.setScalar(baseScale * 0.2);
    p.mesh.visible = true;
  }

  function clearAllParticles(): void {
    for (let pi = 0; pi < allParticlePools.length; pi++) {
      const pool = allParticlePools[pi];
      for (let i = 0; i < pool.length; i++) {
        pool[i].active = false;
        pool[i].mesh.visible = false;
      }
    }
    boostTrailAccum = 0;
  }

  function emitEventBurst(ev: GameEvent, snapshot: GameSnapshot): void {
    const kin = snapshot.kinematics;
    const baseX = ev.x ?? kin.x;
    const baseZ = ev.z ?? kin.z;
    const groundY = roadSurfaceY(baseX);
    const baseY = ev.y ?? groundY + snapshot.jumpY + 0.45;

    switch (ev.type) {
      case 'apple': {
        // Rising burst of golden + ruby sparkle petals
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.25, 0.25);
          const spd = rng.range(1.1, 2.3);
          const poolIdx = i % 2 === 0 ? 0 : 1; // alternate gold & ruby
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.08,
            baseY + rng.range(-0.04, 0.08),
            baseZ + Math.sin(a) * 0.08,
            Math.cos(a) * spd,
            rng.range(1.9, 3.6),
            Math.sin(a) * spd + kin.speed * 0.22,
            rng.range(0.42, 0.68),
            rng.range(0.75, 1.25),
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
        // Celebratory golden double-ring fountain burst!
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2 + rng.range(-0.18, 0.18);
          const outer = i >= 6;
          const spd = outer ? rng.range(2.0, 3.4) : rng.range(0.7, 1.5);
          spawnParticle(
            0,
            baseX + Math.cos(a) * 0.12,
            baseY + rng.range(-0.05, 0.14),
            baseZ + Math.sin(a) * 0.12,
            Math.cos(a) * spd,
            outer ? rng.range(2.2, 4.2) : rng.range(3.2, 4.9),
            Math.sin(a) * spd + kin.speed * 0.25,
            rng.range(0.55, 0.88),
            rng.range(0.95, 1.55),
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
        // Expanding warm dusty cobble puff ring beneath tires
        const cy = roadSurfaceY(kin.x) + 0.055;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2 + rng.range(-0.22, 0.22);
          const tireZ = kin.z + (i % 2 === 0 ? 0.42 : -0.45);
          const spd = rng.range(1.2, 2.2);
          spawnParticle(
            2,
            kin.x + Math.cos(a) * 0.14,
            cy + rng.range(0.0, 0.05),
            tireZ + Math.sin(a) * 0.12,
            Math.cos(a) * spd,
            rng.range(0.45, 1.15),
            Math.sin(a) * spd * 0.65 + kin.speed * 0.18,
            rng.range(0.36, 0.58),
            rng.range(0.85, 1.38),
            1.4,
            3.6,
            rng.range(-3, 3),
            rng.range(-3, 3),
            rng.range(-3, 3)
          );
        }
        break;
      }

      case 'puddle_splash': {
        // Twin sparkling sideways water droplet spray arcs!
        const sy = roadSurfaceY(baseX) + 0.06;
        for (let i = 0; i < 14; i++) {
          const side = i % 2 === 0 ? 1 : -1;
          const lateral = side * rng.range(1.6, 3.6);
          const up = rng.range(2.2, 4.4);
          const fwd = kin.speed * rng.range(0.25, 0.65) + rng.range(-0.9, 1.1);
          spawnParticle(
            3,
            baseX + side * rng.range(0.04, 0.18),
            sy + rng.range(0.0, 0.06),
            baseZ + rng.range(-0.28, 0.28),
            lateral,
            up,
            fwd,
            rng.range(0.45, 0.72),
            rng.range(0.82, 1.35),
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
        // Soft pearlescent pigeon feathers floating & rocking in the golden morning breeze!
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2 + rng.range(-0.3, 0.3);
          const spd = rng.range(0.7, 1.85);
          spawnParticle(
            4,
            baseX + rng.range(-0.35, 0.35),
            groundY + rng.range(0.25, 0.78),
            baseZ + rng.range(-0.35, 0.35),
            Math.cos(a) * spd - 0.45, // subtle warm cross-breeze matching street leaves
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
        // Comic star & warm dust impact burst!
        const hy = groundY + snapshot.jumpY + 0.52;
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.2, 0.2);
          const spd = rng.range(1.9, 3.6);
          spawnParticle(
            0,
            baseX,
            hy + rng.range(-0.1, 0.22),
            baseZ,
            Math.cos(a) * spd,
            rng.range(1.6, 3.4),
            Math.sin(a) * spd + kin.speed * 0.2,
            rng.range(0.45, 0.72),
            rng.range(1.05, 1.55),
            6.5,
            2.0,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + rng.range(-0.3, 0.3);
          const spd = rng.range(1.3, 2.8);
          spawnParticle(
            2,
            baseX + Math.cos(a) * 0.12,
            groundY + 0.18 + rng.range(0, 0.22),
            baseZ + Math.sin(a) * 0.12,
            Math.cos(a) * spd,
            rng.range(0.8, 2.0),
            Math.sin(a) * spd + kin.speed * 0.15,
            rng.range(0.42, 0.68),
            rng.range(1.15, 1.75),
            2.2,
            3.2,
            rng.range(-4, 4),
            rng.range(-4, 4),
            rng.range(-4, 4)
          );
        }
        break;
      }

      case 'boost': {
        // Radial golden speed kick behind the bicycle
        const sinY = Math.sin(kin.yaw);
        const cosY = Math.cos(kin.yaw);
        const rearX = kin.x - sinY * 0.55;
        const rearZ = kin.z - cosY * 0.55;
        const rearY = roadSurfaceY(kin.x) + snapshot.jumpY + 0.42;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            0,
            rearX + Math.cos(a) * 0.14,
            rearY + Math.sin(a) * 0.12,
            rearZ,
            Math.cos(a) * rng.range(1.2, 2.4),
            rng.range(0.6, 2.0),
            -rng.range(2.2, 4.2),
            rng.range(0.38, 0.62),
            rng.range(0.9, 1.45),
            1.6,
            2.6,
            rng.range(-8, 8),
            rng.range(-8, 8),
            rng.range(-8, 8)
          );
        }
        break;
      }

      case 'clean_hop':
      case 'near_miss': {
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2 + rng.range(-0.2, 0.2);
          spawnParticle(
            0,
            kin.x + Math.cos(a) * 0.22,
            roadSurfaceY(kin.x) + snapshot.jumpY + 0.55,
            kin.z + Math.sin(a) * 0.18,
            Math.cos(a) * rng.range(1.0, 1.9),
            rng.range(1.5, 2.7),
            Math.sin(a) * 0.8 + kin.speed * 0.3,
            rng.range(0.36, 0.54),
            rng.range(0.75, 1.12),
            3.5,
            2.0,
            rng.range(-7, 7),
            rng.range(-7, 7),
            rng.range(-7, 7)
          );
        }
        break;
      }

      case 'wave': {
        for (let i = 0; i < 4; i++) {
          spawnParticle(
            0,
            kin.x - 0.26 + rng.range(-0.1, 0.1),
            roadSurfaceY(kin.x) + snapshot.jumpY + 1.18 + rng.range(-0.08, 0.1),
            kin.z + 0.08 + rng.range(-0.08, 0.08),
            rng.range(-0.9, 0.9),
            rng.range(1.2, 2.2),
            kin.speed * 0.45 + rng.range(-0.4, 0.5),
            rng.range(0.36, 0.56),
            rng.range(0.7, 1.05),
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
        const count = ev.type === 'ramp_launch' ? 14 : 12;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2;
          spawnParticle(
            0,
            baseX + Math.cos(a) * 0.28,
            groundY + snapshot.jumpY + 0.18,
            baseZ + Math.sin(a) * 0.28,
            Math.cos(a) * rng.range(1.6, 3.2),
            rng.range(2.6, 5.2),
            Math.sin(a) * rng.range(1.2, 2.5) + kin.speed * 0.35,
            rng.range(0.45, 0.78),
            rng.range(0.95, 1.55),
            4.5,
            1.6,
            rng.range(-9, 9),
            rng.range(-9, 9),
            rng.range(-9, 9)
          );
        }
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          spawnParticle(
            2,
            baseX + Math.cos(a) * 0.2,
            groundY + 0.15,
            baseZ + Math.sin(a) * 0.2,
            Math.cos(a) * rng.range(1.2, 2.2),
            rng.range(0.8, 1.8),
            Math.sin(a) * 1.2 + kin.speed * 0.15,
            rng.range(0.4, 0.62),
            rng.range(0.9, 1.4),
            1.8,
            3.0,
            rng.range(-3, 3),
            rng.range(-3, 3),
            rng.range(-3, 3)
          );
        }
        break;
      }

      case 'speed_pad':
      case 'bridge_ride': {
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          spawnParticle(
            0,
            kin.x + Math.cos(a) * 0.22,
            roadSurfaceY(kin.x) + snapshot.jumpY + 0.25,
            kin.z - 0.35,
            Math.cos(a) * rng.range(1.1, 2.2),
            rng.range(1.0, 2.6),
            -rng.range(1.8, 3.6),
            rng.range(0.38, 0.62),
            rng.range(0.85, 1.35),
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
        // Festive radial firework halo bursting cleanly around the overhead hoop!
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * Math.PI * 2;
          const poolIdx = i % 3 === 0 ? 1 : 0;
          spawnParticle(
            poolIdx,
            baseX + Math.cos(a) * 0.85,
            baseY + Math.sin(a) * 0.85,
            baseZ,
            Math.cos(a) * rng.range(2.2, 4.0),
            Math.sin(a) * rng.range(2.2, 4.0) + 1.2,
            kin.speed * 0.4 + rng.range(-0.8, 1.2),
            rng.range(0.55, 0.92),
            rng.range(1.05, 1.65),
            3.8,
            1.7,
            rng.range(-10, 10),
            rng.range(-10, 10),
            rng.range(-10, 10)
          );
        }
        break;
      }

      default:
        break;
    }
  }

  function stepParticles(dt: number, elapsed: number): void {
    const safeDt = clampJS(dt, 0, 0.05);
    for (let pi = 0; pi < allParticlePools.length; pi++) {
      const pool = allParticlePools[pi];
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (!p.active) continue;

        p.age += safeDt;
        if (p.age >= p.maxAge) {
          p.active = false;
          p.mesh.visible = false;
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

        // Soft cobblestone floor bounce/clamp for ground dust & water droplets
        const minY = roadSurfaceY(p.x) + 0.025;
        if (p.y < minY) {
          p.y = minY;
          p.vy = Math.abs(p.vy) * 0.22;
        }

        p.mesh.position.set(p.x, p.y, p.z);

        if (p.alignVelocity) {
          const horizSpd = Math.hypot(p.vx, p.vz);
          const yaw = Math.atan2(p.vx, p.vz);
          const pitch = Math.atan2(horizSpd, p.vy);
          p.mesh.rotation.set(pitch, yaw, 0);
        } else {
          p.rotX += p.spinX * safeDt;
          p.rotY += p.spinY * safeDt;
          p.rotZ += p.spinZ * safeDt;
          const rockZ = p.flutterAmp > 0 ? Math.cos(elapsed * p.flutterFreq + p.phase) * 0.65 : 0;
          p.mesh.rotation.set(p.rotX, p.rotY, p.rotZ + rockZ);
        }

        // Juicy Pixar pop-in / smooth shrink-out scale envelope (100% shared materials, zero overdraw!)
        const u = p.age / p.maxAge;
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
        p.mesh.scale.setScalar(p.baseScale * sc);
      }
    }
  }

  // ==========================================================================
  // 3. ZERO-ALLOCATION PER-FRAME SYNC
  // ==========================================================================

  function sync(snapshot: GameSnapshot, dt: number): void {
    const elapsed = snapshot.elapsed;
    uTime.value = elapsed;

    // Detect restart / return-to-title time rewind -> clear stale particles & hit tumble states cleanly
    if (prevElapsed >= 0 && elapsed < prevElapsed - 0.1) {
      clearAllParticles();
      hitRecordIds.fill(-1);
      hitRecordCursor = 0;
    }

    const bikeX = snapshot.kinematics.x;
    const bikeZ = snapshot.kinematics.z;

    // ------------------------------------------------------------------------
    // 3A. Sync Collectibles (48 Orchard Apples + 12 Golden Croissants)
    // ------------------------------------------------------------------------
    let appleIdx = 0;
    let croissantIdx = 0;
    const collectibles = snapshot.collectibles;

    for (let i = 0; i < collectibles.length; i++) {
      const item: CollectibleItem = collectibles[i];
      const ry = roadSurfaceY(item.x);
      const slopeZ = roadCrownSlopeZ(item.x);
      const phase = item.id * 1.37 + item.z * 0.22;

      if (item.kind === 'apple') {
        if (appleIdx >= APPLE_POOL_SIZE) continue;
        const slot = applePool[appleIdx++];

        if (item.collected && item.collectAge >= 0.28) {
          slot.root.visible = false;
          continue;
        }

        slot.root.visible = true;
        slot.root.position.set(item.x, ry, item.z);

        const baseLocalY = Math.max(0.36, item.y);
        if (!item.collected) {
          const bob = Math.sin(elapsed * 3.5 + phase) * 0.075;
          slot.body.position.set(0, baseLocalY + bob, 0);
          slot.body.rotation.set(
            0.09 * Math.cos(elapsed * 2.1 + phase),
            elapsed * 1.85 + phase,
            0.14 * Math.sin(elapsed * 2.3 + phase)
          );
          slot.body.scale.setScalar(1.0);

          const haloScale = clampJS(1.08 - (baseLocalY - 0.42) * 0.18, 0.62, 1.08);
          slot.halo.visible = true;
          slot.halo.position.set(0, 0.019, 0);
          slot.halo.rotation.set(0, 0, slopeZ);
          slot.halo.scale.setScalar(haloScale);
        } else {
          // Snappy pop-scale & celebratory rising spin!
          const u = clampJS(item.collectAge / 0.28, 0, 1);
          const popScale =
            u < 0.30
              ? 1.0 + 0.52 * Math.sin((u / 0.30) * Math.PI * 0.5)
              : Math.max(0.001, 1.52 * (1.0 - ((u - 0.30) / 0.70) * ((u - 0.30) / 0.70)));
          const rise = 0.74 * (1.0 - (1.0 - u) * (1.0 - u));
          slot.body.position.set(0, baseLocalY + rise, 0);
          slot.body.rotation.set(0.18 * u, elapsed * 1.85 + phase + u * 8.4, 0.25 * u);
          slot.body.scale.setScalar(popScale);

          if (u < 0.45) {
            const hu = u / 0.45;
            slot.halo.visible = true;
            slot.halo.position.set(0, 0.019, 0);
            slot.halo.rotation.set(0, 0, slopeZ);
            slot.halo.scale.setScalar((1.0 + hu * 0.55) * (1.0 - hu));
          } else {
            slot.halo.visible = false;
          }
        }
      } else {
        // Golden Croissant
        if (croissantIdx >= CROISSANT_POOL_SIZE) continue;
        const slot = croissantPool[croissantIdx++];

        if (item.collected && item.collectAge >= 0.34) {
          slot.root.visible = false;
          continue;
        }

        slot.root.visible = true;
        slot.root.position.set(item.x, ry, item.z);

        const baseLocalY = Math.max(0.46, item.y);
        if (!item.collected) {
          const bob = Math.sin(elapsed * 3.1 + phase) * 0.09;
          slot.body.position.set(0, baseLocalY + bob, 0);
          slot.body.rotation.set(
            0.22 + 0.12 * Math.sin(elapsed * 2.4 + phase),
            elapsed * 1.65 + phase,
            0.16 * Math.cos(elapsed * 1.9 + phase)
          );
          slot.body.scale.setScalar(1.0);

          // 3 delicate orbiting golden shimmer motes around the croissant
          slot.sparkleOrbit.visible = true;
          for (let s = 0; s < 3; s++) {
            const orbA = elapsed * (2.6 + s * 0.45) + phase + s * 2.094395;
            const rOrb = 0.27 + 0.03 * Math.sin(elapsed * 3.8 + s);
            const sp = slot.sparkles[s];
            sp.position.set(
              Math.cos(orbA) * rOrb,
              Math.sin(orbA * 1.5 + s * 1.1) * 0.13,
              Math.sin(orbA) * rOrb
            );
            sp.rotation.set(orbA * 0.8, orbA * 1.4, 0);
            const twinkle = 0.68 + 0.48 * Math.sin(elapsed * 7.5 + s * 2.1 + phase);
            sp.scale.setScalar(twinkle);
          }

          const haloScale = clampJS(1.22 - (baseLocalY - 0.5) * 0.16, 0.72, 1.24);
          slot.halo.visible = true;
          slot.halo.position.set(0, 0.020, 0);
          slot.halo.rotation.set(0, 0, slopeZ);
          slot.halo.scale.setScalar(haloScale);
        } else {
          const u = clampJS(item.collectAge / 0.34, 0, 1);
          const popScale =
            u < 0.28
              ? 1.0 + 0.62 * Math.sin((u / 0.28) * Math.PI * 0.5)
              : Math.max(0.001, 1.62 * (1.0 - ((u - 0.28) / 0.72) * ((u - 0.28) / 0.72)));
          const rise = 0.96 * (1.0 - (1.0 - u) * (1.0 - u));
          slot.body.position.set(0, baseLocalY + rise, 0);
          slot.body.rotation.set(0.28, elapsed * 1.65 + phase + u * 10.5, 0.3 * u);
          slot.body.scale.setScalar(popScale);
          slot.sparkleOrbit.visible = false;

          if (u < 0.42) {
            const hu = u / 0.42;
            slot.halo.visible = true;
            slot.halo.position.set(0, 0.020, 0);
            slot.halo.rotation.set(0, 0, slopeZ);
            slot.halo.scale.setScalar((1.2 + hu * 0.65) * (1.0 - hu));
          } else {
            slot.halo.visible = false;
          }
        }
      }
    }

    for (let i = appleIdx; i < APPLE_POOL_SIZE; i++) {
      applePool[i].root.visible = false;
    }
    for (let i = croissantIdx; i < CROISSANT_POOL_SIZE; i++) {
      croissantPool[i].root.visible = false;
    }

    // ------------------------------------------------------------------------
    // 3B. Sync Obstacles & Interactive Jump Spots (Crates, Barrels, Signs, Puddles, Ramps, Springs, Bridges, Boost Pads, Hoops, Carts)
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
      const ry = roadSurfaceY(obs.x);
      const slopeZ = roadCrownSlopeZ(obs.x);

      if (obs.kind === 'ramp') {
        if (rampIdx >= RAMP_POOL_SIZE) continue;
        const slot = rampPool[rampIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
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
        if (springIdx >= SPRING_POOL_SIZE) continue;
        const slot = springPool[springIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, 1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const boing = Math.exp(-ht * 5.2) * Math.sin(ht * 26.0);
          const lift = Math.max(-0.08, boing * 0.22);
          slot.topDisc.position.y = 0.25 + lift;
          slot.coils.scale.set(1, 1 + lift * 2.2, 1);
        } else {
          const idleBob = Math.sin(elapsed * 4.0 + obs.id) * 0.015;
          slot.topDisc.position.y = 0.25 + idleBob;
          slot.coils.scale.set(1, 1 + idleBob * 1.5, 1);
        }
        continue;
      }

      if (obs.kind === 'bridge') {
        if (bridgeIdx >= BRIDGE_POOL_SIZE) continue;
        const slot = bridgePool[bridgeIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, 0);
        const lenScale = clampJS((obs.radiusZ * 2) / BRIDGE_L, 0.6, 1.5);
        slot.root.scale.set(1, obs.height / BRIDGE_H, lenScale);
        slot.body.position.set(0, 0, 0);
        slot.body.rotation.set(0, 0, 0);
        continue;
      }

      if (obs.kind === 'boost_pad') {
        if (boostPadIdx >= BOOST_PAD_POOL_SIZE) continue;
        const slot = boostPadPool[boostPadIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        slot.root.rotation.set(0, 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
        continue;
      }

      if (obs.kind === 'ring') {
        if (ringIdx >= RING_POOL_SIZE) continue;
        const slot = ringPool[ringIdx++];
        slot.root.visible = true;
        const ringY = obs.y ?? 2.15;
        const floatY = Math.sin(elapsed * 2.6 + obs.id) * 0.06;
        slot.root.position.set(obs.x, ry + ringY + floatY, obs.z);
        slot.root.rotation.set(0, 0, 0);
        if (obs.hit) {
          const recIdx = recordObstacleHit(obs.id, elapsed, 1);
          const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
          const spin = ht * 9.5;
          const expand = 1.0 + Math.min(0.45, ht * 1.2) * Math.exp(-ht * 2.4);
          slot.body.rotation.set(0, spin, ht * 1.5);
          slot.body.scale.setScalar(expand);
        } else {
          slot.body.rotation.set(0, Math.sin(elapsed * 1.3 + obs.id) * 0.14, elapsed * 0.65);
          slot.body.scale.setScalar(1.0);
        }
        continue;
      }

      if (obs.kind === 'cart') {
        if (cartIdx >= CART_POOL_SIZE) continue;
        const slot = cartPool[cartIdx++];
        slot.root.visible = true;
        slot.root.position.set(obs.x, ry, obs.z);
        // Cart travels sideways along X -> wheel axis along Z!
        slot.root.rotation.set(0, (obs.vx ?? 0) < 0 ? Math.PI : 0, slopeZ);
        slot.root.scale.set(1, 1, 1);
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
        // Morning puddle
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

      if (obs.hit) {
        const recIdx = recordObstacleHit(obs.id, elapsed, obs.x >= bikeX ? 1 : -1);
        const ht = Math.max(0, elapsed - hitRecordTimes[recIdx]);
        const dir = hitRecordDirs[recIdx];
        if (isPuddle) {
          // Gentle concentric ripple expand pulse when splashed through!
          const pulse = Math.exp(-ht * 5.2) * Math.sin(ht * 24.0) * 0.08;
          slot.body.position.set(0, 0, 0);
          slot.body.rotation.set(0, 0, 0);
          slot.body.scale.set(1 + pulse, 1, 1 + pulse);
        } else {
          // Comic physical Pixar knock-askew bounce & damped rock!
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
    // 3C. Sync Interactive Street Pigeons (16 flocks, 2–3 birds each)
    // ------------------------------------------------------------------------
    const flocks = snapshot.pigeons;
    const flockCount = Math.min(flocks.length, PIGEON_FLOCK_POOL_SIZE);

    for (let f = 0; f < flockCount; f++) {
      const flock: PigeonFlockItem = flocks[f];
      const slot = pigeonPool[f];
      slot.root.visible = true;
      slot.root.position.set(0, 0, 0);

      const s0 = flock.seed | 0;
      const birdCount = hashInt(s0 * 31 + 7) > 0.34 ? 3 : 2;
      // Bias flight outward away from center of cobblestone road toward sunlit eaves
      const sideBias = flock.x >= 0 ? 1 : -1;

      for (let b = 0; b < PIGEONS_PER_FLOCK; b++) {
        const bird = slot.birds[b];
        if (b >= birdCount) {
          bird.group.visible = false;
          continue;
        }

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

        if (!flock.startled) {
          // Perched gently pecking & strutting on the sunlit cobblestones!
          const peckWave = Math.sin(elapsed * (3.4 + h5 * 1.1) + phase);
          const peck = Math.max(0, peckWave - 0.52) * 2.15;
          const step = Math.sin(elapsed * (1.8 + h1 * 0.7) + phase) * 0.065;
          const bx = startX + Math.sin(startYaw) * step;
          const bz = startZ + Math.cos(startYaw) * step;

          bird.group.visible = true;
          bird.group.position.set(bx, roadSurfaceY(bx), bz);
          bird.group.rotation.set(0, startYaw + Math.sin(elapsed * 0.85 + phase) * 0.28, 0);
          bird.head.rotation.set(peck * 0.68, Math.sin(elapsed * 1.5 + phase) * 0.18, 0);
          // Wings neatly folded tight against flanks
          bird.leftWing.rotation.set(0, -0.15, -1.24);
          bird.rightWing.rotation.set(0, 0.15, 1.24);
        } else {
          // Startled explosive upward & outward spiral burst with brisk flapping wings!
          const delay = b * 0.055 + h1 * 0.035;
          const ft = elapsed - flock.startleTime - delay;

          if (ft <= 0) {
            // Brief alert startle crouch & wing-spread anticipation before liftoff
            bird.group.visible = true;
            bird.group.position.set(startX, groundY, startZ);
            bird.group.rotation.set(-0.18, startYaw, 0);
            bird.head.rotation.set(-0.24, 0, 0);
            bird.leftWing.rotation.set(0.1, 0, -0.55);
            bird.rightWing.rotation.set(0.1, 0, 0.55);
          } else {
            // Split birds gracefully outward while banking into the golden sky!
            const birdSide = b === 2 ? -sideBias : sideBias;
            const flyDirX = birdSide * (2.25 + h2 * 1.45);
            const flySpeedZ = 3.2 + h3 * 2.2;
            const climbRate = 3.25 + h4 * 1.45;
            const flapFreq = 12.2 + h5 * 2.6;

            const easeLift = smoothstepJS(0, 0.30, ft);
            const arcX = startX + flyDirX * ft + Math.sin(ft * 2.5 + phase) * 0.58 * easeLift;
            const arcY = groundY + 0.04 + climbRate * Math.pow(ft, 1.07) + 0.28 * Math.sin(ft * 3.2 + phase);
            const arcZ = startZ + flySpeedZ * ft;

            if (arcY > 25.0 || ft > 5.4) {
              bird.group.visible = false;
              continue;
            }

            const vx = flyDirX + Math.cos(ft * 2.5 + phase) * 0.58 * 2.5 * easeLift;
            const vz = flySpeedZ;
            const yaw = Math.atan2(vx, vz);
            const bank = clampJS(-Math.atan2(vx, vz) * 0.48, -0.68, 0.68);
            const pitch = -Math.min(0.46, 0.36 * easeLift);

            bird.group.visible = true;
            bird.group.position.set(arcX, arcY, arcZ);
            bird.group.rotation.set(pitch, yaw, bank);
            bird.head.rotation.set(-0.16, 0, 0);

            const flap = Math.sin(ft * flapFreq * Math.PI * 2 + phase);
            bird.leftWing.rotation.set(0.14 * flap, 0, 0.20 + 0.86 * flap);
            bird.rightWing.rotation.set(0.14 * flap, 0, -0.20 - 0.86 * flap);
          }
        }
      }
    }

    for (let f = flockCount; f < PIGEON_FLOCK_POOL_SIZE; f++) {
      pigeonPool[f].root.visible = false;
    }

    // ------------------------------------------------------------------------
    // 3D. Event-Driven Gameplay VFX Bursts + Active Boost Trailing Sparkles
    // ------------------------------------------------------------------------
    const eventsFresh =
      snapshot.events.length > 0 &&
      (snapshot.events !== lastEventsRef || elapsed !== prevElapsed || snapshot.phase !== prevPhase);
    if (eventsFresh) {
      for (let i = 0; i < snapshot.events.length; i++) {
        emitEventBurst(snapshot.events[i], snapshot);
      }
      lastEventsRef = snapshot.events;
    }

    // Active Turbo Boost continuous golden speed sparkles behind the rear wheel!
    if (snapshot.phase === 'playing' && snapshot.stats.boostActive > 0 && dt > 0) {
      boostTrailAccum += clampJS(dt, 0, 0.05);
      const emitInterval = 0.030; // ~33 golden sparkles/sec
      const sinY = Math.sin(snapshot.kinematics.yaw);
      const cosY = Math.cos(snapshot.kinematics.yaw);
      const rearBaseX = bikeX - sinY * 0.56;
      const rearBaseZ = bikeZ - cosY * 0.56;
      const rearBaseY = roadSurfaceY(bikeX) + snapshot.jumpY + 0.26;

      while (boostTrailAccum >= emitInterval) {
        boostTrailAccum -= emitInterval;
        spawnParticle(
          0,
          rearBaseX + rng.range(-0.18, 0.18),
          rearBaseY + rng.range(0.0, 0.34),
          rearBaseZ + rng.range(-0.14, 0.10),
          rng.range(-0.85, 0.85),
          rng.range(0.45, 1.45),
          snapshot.kinematics.speed * 0.18 - rng.range(1.6, 3.2),
          rng.range(0.28, 0.48),
          rng.range(0.62, 1.15),
          1.2,
          2.2,
          rng.range(-9, 9),
          rng.range(-10, 10),
          rng.range(-9, 9)
        );
      }
    } else if (snapshot.stats.boostActive <= 0) {
      boostTrailAccum = 0;
    }

    // Advance pooled VFX particle physics when not paused
    if (snapshot.phase !== 'paused' && dt > 0) {
      stepParticles(dt, elapsed);
    }

    prevElapsed = elapsed;
    prevPhase = snapshot.phase;
  }

  function dispose(): void {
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
