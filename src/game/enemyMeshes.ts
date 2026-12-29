import * as THREE from 'three/webgpu';
import {
  abs,
  atan,
  clamp,
  dot,
  float,
  fract,
  length,
  max,
  mix,
  normalView,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec3
} from 'three/tsl';
import { clamp as clampJS, hashInt } from '../rng.ts';
import { POOL_BUDGETS } from './budgets.ts';
import {
  ROAD_HALF_WIDTH,
  roadSurfaceY,
  type BossState,
  type EnemyItem,
  type GameSnapshot
} from './types.ts';

export interface EnemyVisuals {
  root: THREE.Group;
  sync(snapshot: GameSnapshot, dt: number): void;
  dispose(): void;
}

// Pool capacities imported strictly from centralized POOL_BUDGETS
const CAT_POOL_SIZE = POOL_BUDGETS.CATS;
const GULL_POOL_SIZE = POOL_BUDGETS.GULLS;
const SCOOTER_POOL_SIZE = POOL_BUDGETS.SCOOTERS;
const CHEESE_POOL_SIZE = POOL_BUDGETS.CHEESE;
const DOG_POOL_SIZE = POOL_BUDGETS.DOGS;
const BOSS_STEAM_RING_COUNT = 6;
const PERFECT_RING_POOL_SIZE = 8;
const LAUNCH_TRAIL_POOL_SIZE = 4;
const BOSS_WARNING_LANE_XS: readonly [number, number, number] = [-1.48, 0.0, 1.48];

const BELL_WAVE_MAX_AGE = 0.68;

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

function groundY(x: number): number {
  return roadSurfaceY(clampJS(x, -ROAD_HALF_WIDTH, ROAD_HALF_WIDTH));
}

function roadSlopeZ(x: number): number {
  const cx = clampJS(x, -ROAD_HALF_WIDTH, ROAD_HALF_WIDTH);
  return (-0.05 * cx) / (ROAD_HALF_WIDTH * ROAD_HALF_WIDTH);
}

interface StaticGeoPart {
  geo: THREE.BufferGeometry;
  pos?: [number, number, number];
  rot?: [number, number, number];
  scale?: [number, number, number];
}

function bakeStaticParts(parts: StaticGeoPart[], disposeInputs = false): THREE.BufferGeometry {
  const expanded: THREE.BufferGeometry[] = [];
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const posV = new THREE.Vector3();
  const scaleV = new THREE.Vector3();

  let totalVerts = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.pos || part.rot || part.scale) {
      posV.set(part.pos ? part.pos[0] : 0, part.pos ? part.pos[1] : 0, part.pos ? part.pos[2] : 0);
      euler.set(part.rot ? part.rot[0] : 0, part.rot ? part.rot[1] : 0, part.rot ? part.rot[2] : 0);
      scaleV.set(part.scale ? part.scale[0] : 1, part.scale ? part.scale[1] : 1, part.scale ? part.scale[2] : 1);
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

  if (disposeInputs) {
    const unique = new Set<THREE.BufferGeometry>();
    for (let i = 0; i < parts.length; i++) unique.add(parts[i].geo);
    unique.forEach((g) => g.dispose());
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  merged.computeBoundingSphere();
  return merged;
}

function mirrorGeometryX(geo: THREE.BufferGeometry): void {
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
  geo.computeVertexNormals();
}

// Crisp 4-point diamond star for dizzy stun halos
function createStarGeometry(radiusXZ = 0.055, halfHeight = 0.08): THREE.BufferGeometry {
  const pts = 8;
  const positions: number[] = [0, halfHeight, 0, 0, -halfHeight, 0];
  const indices: number[] = [];
  for (let i = 0; i < pts; i++) {
    const a = (i / pts) * Math.PI * 2;
    const r = i % 2 === 0 ? radiusXZ : radiusXZ * 0.36;
    positions.push(Math.cos(a) * r, 0, Math.sin(a) * r);
  }
  for (let i = 0; i < pts; i++) {
    const curr = 2 + i;
    const next = 2 + ((i + 1) % pts);
    indices.push(0, next, curr, 1, curr, next);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Tall curled question-mark street cat tail (unmistakable rear & broadside silhouette!)
function createCatQuestionTailGeometry(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.0, 0.02),
    new THREE.Vector3(0, 0.14, -0.06),
    new THREE.Vector3(0, 0.30, -0.07),
    new THREE.Vector3(0, 0.43, -0.01),
    new THREE.Vector3(0, 0.48, 0.08),
    new THREE.Vector3(0, 0.42, 0.15),
    new THREE.Vector3(0, 0.36, 0.11)
  ]);
  const tube = new THREE.TubeGeometry(curve, 18, 0.032, 7, false);
  const tipCap = new THREE.SphereGeometry(0.031, 7, 6);
  return bakeStaticParts(
    [
      { geo: tube },
      { geo: tipCap, pos: [0, 0.36, 0.11] }
    ],
    true
  );
}

// Apply explicit dorsal-centered cylindrical UVs onto a Z-aligned cat torso so tabby stripes align crisply
function applyCatDorsalUVs(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // u = 0.5 along top dorsal spine (+Y), 0/1 along underbelly (-Y)
    const u = 0.5 + Math.atan2(x, y) / (Math.PI * 2);
    const v = clampJS((z + 0.35) / 0.70, 0, 1);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
}

// High-contrast dorsal tabby stripe coat texture (Ginger Tabby or Silver-Charcoal Tuxedo Tabby)
function createCatTabbyTexture(variant: 'ginger' | 'tuxedo'): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const baseColor = variant === 'ginger' ? '#E48432' : '#4E586A';
  const stripeColor = variant === 'ginger' ? '#58240D' : '#141820';
  const accentColor = variant === 'ginger' ? '#F3AE5B' : '#6A7588';
  const bellyColor = variant === 'ginger' ? '#FAF0DC' : '#F4F1EA';

  // Coat base
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, size, size);

  // Subtle warm flank gradient for fur depth
  const flankGrad = ctx.createLinearGradient(0, 0, size, 0);
  flankGrad.addColorStop(0.0, bellyColor);
  flankGrad.addColorStop(0.14, accentColor);
  flankGrad.addColorStop(0.32, baseColor);
  flankGrad.addColorStop(0.50, baseColor);
  flankGrad.addColorStop(0.68, baseColor);
  flankGrad.addColorStop(0.86, accentColor);
  flankGrad.addColorStop(1.0, bellyColor);
  ctx.fillStyle = flankGrad;
  ctx.fillRect(0, 0, size, size);

  // High-contrast mackerel tabby stripes fanning outward from dorsal spine (x = size * 0.5)
  ctx.strokeStyle = stripeColor;
  ctx.lineCap = 'round';
  const stripeRows = [0.16, 0.30, 0.44, 0.58, 0.72, 0.85];
  for (let i = 0; i < stripeRows.length; i++) {
    const sy = stripeRows[i] * size;
    const width = i === 2 || i === 3 ? 17 : 14;
    ctx.lineWidth = width;
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(size * 0.5, sy);
      ctx.quadraticCurveTo(size * (0.5 + dir * 0.16), sy - 8, size * (0.5 + dir * 0.34), sy + 14);
      ctx.stroke();
    }
  }

  // Bold dark dorsal spine stripe down center of back (u = 0.5)
  ctx.fillStyle = stripeColor;
  ctx.fillRect(size * 0.455, 0, size * 0.09, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Directional ground paw-print trail texture pointing along +U (+X) for street cat telegraph
function createPawTrailTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, w, h);

  function drawPaw(cx: number, cy: number, scale: number): void {
    ctx!.fillStyle = '#FFFFFF';
    // Central palm pad
    ctx!.beginPath();
    ctx!.ellipse(cx - 5 * scale, cy, 11 * scale, 9.5 * scale, 0, 0, Math.PI * 2);
    ctx!.fill();
    // 4 toe beans fanning forward toward +X
    const toes: Array<[number, number, number, number, number]> = [
      [11, -11, 5.2, 3.8, -0.35],
      [16, -4, 5.6, 4.0, -0.12],
      [16, 4, 5.6, 4.0, 0.12],
      [11, 11, 5.2, 3.8, 0.35]
    ];
    for (const [tx, ty, rx, ry, rot] of toes) {
      ctx!.beginPath();
      ctx!.ellipse(cx + tx * scale, cy + ty * scale, rx * scale, ry * scale, rot, 0, Math.PI * 2);
      ctx!.fill();
    }
  }

  const steps: Array<[number, number, number]> = [
    [34, 46, 0.85],
    [92, 82, 0.94],
    [152, 46, 1.02],
    [214, 82, 1.12]
  ];
  for (const [px, py, sc] of steps) {
    drawPaw(px, py, sc);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Sculpted coastal gull inner bent airfoil wing (shoulder -> raised wrist bend)
function createGullInnerWingGeometry(side: 1 | -1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.0, 0.10);
  shape.quadraticCurveTo(0.20, 0.14, 0.40, 0.08);
  shape.lineTo(0.42, -0.09);
  shape.quadraticCurveTo(0.20, -0.12, 0.0, -0.10);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.026,
    bevelEnabled: true,
    bevelSize: 0.008,
    bevelThickness: 0.008,
    bevelSegments: 1
  });
  geo.rotateX(Math.PI * 0.5);
  // Upward inner-wing gull arch toward wrist
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const lift = Math.sin(clampJS(x / 0.42, 0, 1) * Math.PI * 0.5) * 0.075;
    pos.setY(i, y + lift);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  if (side === -1) mirrorGeometryX(geo);
  return geo;
}

// Sleek tapered outer gull wingtip (dark slate primaries sweeping cleanly back & down from wrist)
function createGullWingtipGeometry(side: 1 | -1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.37, 0.085);
  shape.quadraticCurveTo(0.62, 0.02, 0.88, -0.16);
  shape.quadraticCurveTo(0.72, -0.19, 0.54, -0.13);
  shape.lineTo(0.38, -0.095);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelSize: 0.006,
    bevelThickness: 0.006,
    bevelSegments: 1
  });
  geo.rotateX(Math.PI * 0.5);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const u = clampJS((x - 0.37) / 0.51, 0, 1);
    // Start at wrist height (+0.075) and droop gracefully into sleek gull wingtip
    const yOff = 0.075 * (1.0 - u) - 0.035 * u * u;
    pos.setY(i, y + yOff);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  if (side === -1) mirrorGeometryX(geo);
  return geo;
}

// Crisp fanned 5-feather coastal gull tail
function createGullFannedTailGeometry(): THREE.BufferGeometry {
  const feather = new THREE.BoxGeometry(0.068, 0.016, 0.25);
  const parts: StaticGeoPart[] = [];
  const angles = [-0.36, -0.18, 0, 0.18, 0.36];
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    const lenScale = 1.0 - Math.abs(i - 2) * 0.08;
    parts.push({
      geo: feather,
      pos: [Math.sin(a) * 0.12, 0, -Math.cos(a) * 0.10],
      rot: [-0.10, a, 0],
      scale: [1, 1, lenScale]
    });
  }
  return bakeStaticParts(parts, true);
}

// Tucked orange webbed gull feet beneath belly/tail
function createGullWebbedFeetGeometry(): THREE.BufferGeometry {
  const leg = new THREE.CylinderGeometry(0.012, 0.010, 0.11, 5);
  const web = new THREE.ConeGeometry(0.048, 0.085, 3);
  web.rotateX(-Math.PI * 0.5);
  const parts: StaticGeoPart[] = [];
  for (const side of [-1, 1]) {
    parts.push({ geo: leg, pos: [side * 0.065, -0.095, -0.10], rot: [1.15, 0, 0] });
    parts.push({ geo: web, pos: [side * 0.068, -0.118, -0.175], rot: [0.15, 0, 0], scale: [1.0, 0.26, 1.0] });
  }
  return bakeStaticParts(parts, true);
}

// Vintage cream European enamel license plate ("77") drawn with crisp font-independent vector strokes
function createLicensePlateTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 128;
  const h = 96;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Vintage warm cream enamel background
  ctx.fillStyle = '#FAF0D7';
  ctx.fillRect(0, 0, w, h);

  // Subtle corner edge shading
  const gr = ctx.createRadialGradient(w * 0.5, h * 0.5, 18, w * 0.5, h * 0.5, w * 0.65);
  gr.addColorStop(0, 'rgba(255, 252, 240, 0.2)');
  gr.addColorStop(1, 'rgba(130, 102, 66, 0.24)');
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, w, h);

  // Double border frame (dark charcoal outer + vintage burgundy pinstripe)
  ctx.strokeStyle = '#1E232D';
  ctx.lineWidth = 6;
  ctx.strokeRect(5, 5, w - 10, h - 10);
  ctx.strokeStyle = '#8E1E2B';
  ctx.lineWidth = 2;
  ctx.strokeRect(11, 11, w - 22, h - 22);

  // Top corner brass mounting rivets
  ctx.fillStyle = '#B8892D';
  for (const rx of [20, w - 20]) {
    ctx.beginPath();
    ctx.arc(rx, 19, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Hand-drawn crisp bold vintage "77" numerals (100% font-independent!)
  ctx.strokeStyle = '#191E28';
  ctx.lineWidth = 10.5;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  for (const offsetX of [24, 68]) {
    ctx.beginPath();
    ctx.moveTo(offsetX, 31);
    ctx.lineTo(offsetX + 34, 31);
    ctx.lineTo(offsetX + 12, 74);
    ctx.stroke();
    // Classic small serif drop on left tip of the 7
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(offsetX, 31);
    ctx.lineTo(offsetX, 38);
    ctx.stroke();
    ctx.lineWidth = 10.5;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Curved brass turn-signal stalks bolted directly to scooter rear cowl & front shield (zero floating orbs!)
function createScooterSignalStalksGeometry(): THREE.BufferGeometry {
  const parts: StaticGeoPart[] = [];
  const flange = new THREE.CylinderGeometry(0.026, 0.032, 0.026, 8);
  const cup = new THREE.CylinderGeometry(0.056, 0.038, 0.072, 10);
  cup.rotateX(Math.PI * 0.5);

  for (const side of [-1, 1]) {
    // Rear stalk bolted solidly into rear cowl at (side*0.16, 0.48, -0.53) curving to (side*0.31, 0.57, -0.57)
    const rearCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.15, 0.47, -0.52),
      new THREE.Vector3(side * 0.24, 0.50, -0.55),
      new THREE.Vector3(side * 0.31, 0.57, -0.57)
    ]);
    const rearTube = new THREE.TubeGeometry(rearCurve, 10, 0.014, 6, false);
    parts.push({ geo: rearTube });
    parts.push({
      geo: flange,
      pos: [side * 0.185, 0.48, -0.53],
      rot: [0, 0, -side * 1.25]
    });
    parts.push({
      geo: cup,
      pos: [side * 0.31, 0.57, -0.57]
    });

    // Front stalk bolted cleanly into front shield column at (side*0.19, 0.69, 0.34) -> (side*0.31, 0.73, 0.35)
    const frontCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.19, 0.69, 0.34),
      new THREE.Vector3(side * 0.26, 0.71, 0.345),
      new THREE.Vector3(side * 0.31, 0.73, 0.35)
    ]);
    const frontTube = new THREE.TubeGeometry(frontCurve, 8, 0.013, 6, false);
    parts.push({ geo: frontTube });
    parts.push({
      geo: flange,
      pos: [side * 0.21, 0.70, 0.34],
      rot: [0, 0, -side * 1.35]
    });
    parts.push({
      geo: cup,
      pos: [side * 0.31, 0.73, 0.35]
    });
  }

  return bakeStaticParts(parts, true);
}

// Pointed upright Pembroke Corgi ear geometry (pivot at base y=0)
function createCorgiEarGeometry(): THREE.BufferGeometry {
  const outer = new THREE.ConeGeometry(0.082, 0.22, 5);
  outer.scale(1.0, 1.0, 0.44);
  outer.translate(0, 0.105, 0);
  return outer;
}

// Fluffy cream corgi rump "pants" patch (highly readable from rear & 3/4 view!)
function createCorgiRumpPatchGeometry(): THREE.BufferGeometry {
  const cheek = new THREE.SphereGeometry(0.135, 10, 8);
  const center = new THREE.SphereGeometry(0.155, 10, 8);
  return bakeStaticParts(
    [
      { geo: cheek, pos: [-0.088, 0.29, -0.27], scale: [0.95, 1.05, 0.85] },
      { geo: cheek, pos: [0.088, 0.29, -0.27], scale: [0.95, 1.05, 0.85] },
      { geo: center, pos: [0, 0.34, -0.30], scale: [1.18, 0.96, 0.72] }
    ],
    true
  );
}

// Prominent tied red bandana knot & twin fluttering tails on back of corgi neck (readable from behind!)
function createCorgiBandanaKnotGeometry(): THREE.BufferGeometry {
  const knot = new THREE.SphereGeometry(0.056, 8, 6);
  const ribbon = new THREE.ConeGeometry(0.044, 0.16, 4);
  ribbon.scale(1.0, 1.0, 0.32);
  return bakeStaticParts(
    [
      { geo: knot, pos: [0, 0, 0] },
      { geo: ribbon, pos: [0.052, -0.025, -0.068], rot: [-1.22, 0.38, -0.32] },
      { geo: ribbon, pos: [-0.052, -0.025, -0.068], rot: [-1.22, -0.38, 0.32] }
    ],
    true
  );
}

// Forged iron-brass cross-band harness for Baron Bullfrog Phase 3 Giant Reinforced Cheese Wheels
function createCheeseReinforceBandGeometry(): THREE.BufferGeometry {
  const parts: StaticGeoPart[] = [];
  const hoop = new THREE.TorusGeometry(0.428, 0.032, 8, 24);
  hoop.rotateY(Math.PI * 0.5);
  const strapV = new THREE.BoxGeometry(0.376, 0.885, 0.082);
  const strapH = new THREE.BoxGeometry(0.376, 0.082, 0.885);
  const hubBoss = new THREE.CylinderGeometry(0.105, 0.118, 0.40, 12);
  hubBoss.rotateZ(Math.PI * 0.5);
  const rivet = new THREE.SphereGeometry(0.026, 6, 5);

  parts.push({ geo: hoop, pos: [-0.145, 0, 0] });
  parts.push({ geo: hoop, pos: [0.145, 0, 0] });
  parts.push({ geo: strapV });
  parts.push({ geo: strapH });
  parts.push({ geo: hubBoss });

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const ry = Math.cos(a) * 0.435;
    const rz = Math.sin(a) * 0.435;
    parts.push({ geo: rivet, pos: [-0.145, ry, rz] });
    parts.push({ geo: rivet, pos: [0.145, ry, rz] });
  }

  return bakeStaticParts(parts, true);
}

// Animated spinning target collar + 4 inward chevrons around Boss vulnerable rear boiler valve
function createBossTargetCollarGeometry(): THREE.BufferGeometry {
  const parts: StaticGeoPart[] = [];
  const ring = new THREE.TorusGeometry(0.33, 0.026, 8, 24);
  const chevron = new THREE.ConeGeometry(0.068, 0.145, 4);
  parts.push({ geo: ring });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const dist = 0.43;
    // Point radially inward toward valve center (0, 0, 0)
    parts.push({
      geo: chevron,
      pos: [Math.cos(a) * dist, Math.sin(a) * dist, 0],
      rot: [0, 0, a + Math.PI * 0.5],
      scale: [1.0, 1.0, 0.42]
    });
  }
  return bakeStaticParts(parts, true);
}

// Soft elliptical ground contact shadow decal (pure procedural CanvasTexture)
function createContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const gr = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.49);
  gr.addColorStop(0.0, 'rgba(18, 16, 26, 0.58)');
  gr.addColorStop(0.55, 'rgba(20, 18, 28, 0.30)');
  gr.addColorStop(0.84, 'rgba(22, 20, 30, 0.08)');
  gr.addColorStop(1.0, 'rgba(22, 20, 30, 0.0)');
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Cheese face texture with playful organic gouda holes & warm cream wax inner border
function createCheeseFaceTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.fillStyle = '#C9282E';
  ctx.fillRect(0, 0, size, size);

  const innerR = size * 0.42;
  ctx.fillStyle = '#E04438';
  ctx.beginPath();
  ctx.arc(cx, cy, innerR + 9, 0, Math.PI * 2);
  ctx.fill();

  const cheeseGrad = ctx.createRadialGradient(cx - 22, cy - 22, 16, cx, cy, innerR);
  cheeseGrad.addColorStop(0, '#FFE47A');
  cheeseGrad.addColorStop(0.7, '#F5BC38');
  cheeseGrad.addColorStop(1, '#D8961D');
  ctx.fillStyle = cheeseGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(168, 102, 14, 0.48)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR);
    ctx.stroke();
  }

  const holes: Array<[number, number, number]> = [
    [-42, -26, 17],
    [34, -36, 13],
    [48, 22, 19],
    [-20, 44, 15],
    [-58, 16, 10],
    [4, -2, 11],
    [16, 56, 9],
    [-4, -64, 10]
  ];
  for (const [hx, hy, hr] of holes) {
    const hg = ctx.createRadialGradient(cx + hx - hr * 0.25, cy + hy - hr * 0.25, hr * 0.15, cx + hx, cy + hy, hr);
    hg.addColorStop(0, '#B87212');
    hg.addColorStop(0.72, '#D9941C');
    hg.addColorStop(1, '#F8CB48');
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc(cx + hx, cy + hy, hr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = 'rgba(255, 245, 200, 0.72)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, innerR * 0.76, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Striped vintage spoked wheel geometry helper (baked into 1 mesh!)
function createSpokedBrassWheelGeometry(radius: number, thickness: number, spokes: number): THREE.BufferGeometry {
  const rim = new THREE.TorusGeometry(radius, thickness, 10, 24);
  rim.rotateY(Math.PI * 0.5);
  const hub = new THREE.CylinderGeometry(radius * 0.20, radius * 0.20, thickness * 2.5, 12);
  hub.rotateZ(Math.PI * 0.5);
  const spoke = new THREE.CylinderGeometry(thickness * 0.34, thickness * 0.34, radius * 1.88, 6);
  const parts: StaticGeoPart[] = [{ geo: rim }, { geo: hub }];
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI;
    parts.push({ geo: spoke, rot: [a, 0, 0] });
  }
  return bakeStaticParts(parts, true);
}

// Map boss.warningLanes (supports road X coords [-1.48, 0, +1.48] OR 0..2 lane indices) to active mask
function resolveWarningLanes(warningLanes: readonly number[], outMask: [boolean, boolean, boolean]): number {
  outMask[0] = false;
  outMask[1] = false;
  outMask[2] = false;
  if (warningLanes.length === 0) return 0;

  let isCoordMode = false;
  let hasIndexOnlyVal = false;
  for (let i = 0; i < warningLanes.length; i++) {
    const v = warningLanes[i];
    if (v < -0.2 || Math.abs(v - Math.round(v)) > 0.05) {
      isCoordMode = true;
      break;
    }
    if (v === 1 || v === 2) {
      hasIndexOnlyVal = true;
    }
  }

  let sumX = 0;
  let count = 0;
  for (let i = 0; i < warningLanes.length; i++) {
    const v = warningLanes[i];
    let laneIdx = 1;
    if (!isCoordMode && hasIndexOnlyVal) {
      laneIdx = clampJS(Math.round(v), 0, 2);
    } else {
      // Nearest lane X among [-1.48, 0, +1.48]
      laneIdx = v < -0.74 ? 0 : v > 0.74 ? 2 : 1;
    }
    if (!outMask[laneIdx]) {
      outMask[laneIdx] = true;
      sumX += BOSS_WARNING_LANE_XS[laneIdx];
      count++;
    }
  }
  return count > 0 ? sumX / count : 0;
}

// ============================================================================
// MAIN FACTORY
// ============================================================================

export function createEnemyVisuals(): EnemyVisuals {
  const root = new THREE.Group();
  root.name = 'RibbitRideEnemies';

  const own: OwnedResources = {
    geometries: [],
    materials: [],
    textures: []
  };

  const uTime = uniform(0.0);
  const uBossHitFlash = uniform(0.0);
  const uBossVulnerable = uniform(0.0);
  const uBossWarnOpacity = uniform(0.0);
  const uBossLockFrac = uniform(0.0);
  const uBossLocked = uniform(0.0);
  const uBossReticleAlpha = uniform(0.0);
  const uBellOpacity = uniform(0.0);
  const uBellRadius = uniform(1.0);
  let prevBossLocked = false;
  let bossLockSnapAge = 10.0;

  // Reusable scratch mask for boss lane warning strips (zero per-frame alloc!)
  const bossWarnMask: [boolean, boolean, boolean] = [false, false, false];

  // --- Shared Utility Assets (Contact Shadow, Telegraph !, Dizzy Stars) ---
  const shadowGeo = trackGeo(own, new THREE.PlaneGeometry(1, 1));
  shadowGeo.rotateX(-Math.PI * 0.5);
  const shadowTex = createContactShadowTexture();
  if (shadowTex) trackTex(own, shadowTex);
  const shadowMat = trackMat(
    own,
    new THREE.MeshBasicMaterial({
      color: '#FFFFFF',
      map: shadowTex,
      transparent: true,
      opacity: shadowTex ? 0.9 : 0.35,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
  );

  // Floating ! Exclamation Telegraph Badge (clean capsule/dot gap at y=0.29 + 1.25x dark plum backing shell!)
  const exclBadgeGeo = trackGeo(
    own,
    bakeStaticParts(
      [
        { geo: new THREE.CapsuleGeometry(0.055, 0.22, 6, 10), pos: [0, 0.29, 0] },
        { geo: new THREE.SphereGeometry(0.062, 10, 8), pos: [0, 0.0, 0] }
      ],
      true
    )
  );
  const exclBackingGeo = trackGeo(
    own,
    bakeStaticParts(
      [
        { geo: new THREE.CapsuleGeometry(0.055, 0.22, 6, 10), pos: [0, 0.29, 0], scale: [1.25, 1.25, 1.25] },
        { geo: new THREE.SphereGeometry(0.062, 10, 8), pos: [0, 0.0, 0], scale: [1.25, 1.25, 1.25] }
      ],
      true
    )
  );
  const exclMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.22, metalness: 0.0, fog: false });
      const pulse = sin(uTime.mul(18.0)).mul(0.28).add(0.86);
      m.colorNode = vec3(1.0, 0.26, 0.16);
      m.emissiveNode = vec3(1.15, 0.32, 0.12).mul(pulse);
      return m;
    })()
  );
  const exclBackingMat = trackMat(
    own,
    new THREE.MeshBasicMaterial({
      color: '#1E0E26',
      side: THREE.BackSide,
      fog: false
    })
  );

  // Dizzy Orbiting Golden Stun Stars (no castShadow!)
  const stunStarGeo = trackGeo(own, createStarGeometry(0.068, 0.095));
  const stunStarMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.18, metalness: 0.2 });
      m.colorNode = vec3(1.0, 0.88, 0.26);
      m.emissiveNode = vec3(1.10, 0.82, 0.20);
      return m;
    })()
  );

  function buildStunHalo(radius = 0.34): THREE.Group {
    const g = new THREE.Group();
    g.visible = false;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const st = new THREE.Mesh(stunStarGeo, stunStarMat);
      st.position.set(Math.cos(a) * radius, Math.sin(a * 2) * 0.04, Math.sin(a) * radius);
      st.castShadow = false;
      g.add(st);
    }
    return g;
  }

  function buildExclBadge(y: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(0, y, 0);
    g.visible = false;
    const front = new THREE.Mesh(exclBadgeGeo, exclMat);
    front.castShadow = false;
    g.add(front);
    const backing = new THREE.Mesh(exclBackingGeo, exclBackingMat);
    backing.castShadow = false;
    g.add(backing);
    return g;
  }

  function buildContactShadow(scaleX: number, scaleZ: number): THREE.Mesh {
    const m = new THREE.Mesh(shadowGeo, shadowMat);
    m.scale.set(scaleX, 1, scaleZ);
    m.position.set(0, 0.014, 0);
    m.renderOrder = 1;
    m.castShadow = false;
    return m;
  }

  // --- Shared Character Materials ---
  const darkEyeMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({ color: '#14171D', roughness: 0.06, metalness: 0.0, clearcoat: 1.0 })
  );
  const creamMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#FAF2E1', roughness: 0.72, metalness: 0.0 }));
  const pinkEarMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#F09AA4', roughness: 0.65, metalness: 0.0 }));
  const tireMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#24272E', roughness: 0.85, metalness: 0.0 }));
  const chromeMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#E2E8F0', roughness: 0.22, metalness: 0.92 }));
  const brassMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#DFAB42', roughness: 0.25, metalness: 0.90 }));

  // ==========================================================================
  // 1. STREET CAT POOL (6) — Dorsal tabby stripes, tall ?-tail & paw-print trail!
  // ==========================================================================
  const catTuxTex = createCatTabbyTexture('tuxedo');
  if (catTuxTex) trackTex(own, catTuxTex);
  const catGingerTex = createCatTabbyTexture('ginger');
  if (catGingerTex) trackTex(own, catGingerTex);

  const catTuxBodyMat = trackMat(
    own,
    new THREE.MeshStandardMaterial({
      color: catTuxTex ? '#FFFFFF' : '#434C5C',
      map: catTuxTex,
      roughness: 0.68,
      metalness: 0.0
    })
  );
  const catGingerBodyMat = trackMat(
    own,
    new THREE.MeshStandardMaterial({
      color: catGingerTex ? '#FFFFFF' : '#E48432',
      map: catGingerTex,
      roughness: 0.66,
      metalness: 0.0
    })
  );
  const catTuxMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#394150', roughness: 0.68, metalness: 0.0 }));
  const catGingerMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#E07E2F', roughness: 0.66, metalness: 0.0 }));
  const catStripeDarkMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#1B1F28', roughness: 0.72, metalness: 0.0 }));
  const catStripeMahoganyMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#58240D', roughness: 0.70, metalness: 0.0 }));
  const catEyeMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({
      color: '#6CE05A',
      roughness: 0.1,
      clearcoat: 1.0,
      emissive: '#2B6E18',
      emissiveIntensity: 0.32
    })
  );

  // Subtle directional ground paw-print trail indicator pointing toward targetX during 'telegraph'
  const pawTrailTex = createPawTrailTexture();
  if (pawTrailTex) trackTex(own, pawTrailTex);
  const pawTrailGeo = trackGeo(own, new THREE.PlaneGeometry(1.0, 0.50));
  pawTrailGeo.rotateX(-Math.PI * 0.5);
  const pawTrailMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const uvNode = uv();
      const march = sin(uvNode.x.mul(10.0).sub(uTime.mul(12.0))).mul(0.28).add(0.72);
      const edgeFade = smoothstep(float(0.0), float(0.10), uvNode.x).mul(smoothstep(float(1.0), float(0.88), uvNode.x));
      if (pawTrailTex) {
        const samp = texture(pawTrailTex, uvNode);
        m.colorNode = vec3(1.0, 0.80, 0.40);
        m.opacityNode = samp.a.mul(march).mul(edgeFade).mul(0.56);
      } else {
        m.colorNode = vec3(1.0, 0.80, 0.40);
        m.opacityNode = edgeFade.mul(march).mul(0.32);
      }
      return m;
    })()
  );

  const catBodyGeo = trackGeo(own, new THREE.CapsuleGeometry(0.18, 0.34, 8, 14));
  catBodyGeo.rotateX(Math.PI * 0.5);
  applyCatDorsalUVs(catBodyGeo);
  const catBibGeo = trackGeo(own, new THREE.SphereGeometry(0.15, 10, 8));
  catBibGeo.scale(0.95, 0.86, 0.78);
  const catHeadGeo = trackGeo(own, new THREE.SphereGeometry(0.165, 12, 10));
  const catEarGeo = trackGeo(own, new THREE.ConeGeometry(0.068, 0.16, 5));
  const catEarInGeo = trackGeo(own, new THREE.ConeGeometry(0.04, 0.105, 5));
  const catEyeGeo = trackGeo(own, new THREE.SphereGeometry(0.032, 8, 6));
  const catPupilGeo = trackGeo(own, new THREE.SphereGeometry(0.018, 6, 5));
  const catNoseGeo = trackGeo(own, new THREE.SphereGeometry(0.024, 6, 5));
  const catWhiskerGeo = trackGeo(own, new THREE.CylinderGeometry(0.004, 0.003, 0.18, 4));
  catWhiskerGeo.rotateZ(Math.PI * 0.5);
  const catLegGeo = trackGeo(own, new THREE.CapsuleGeometry(0.048, 0.14, 5, 8));
  const catPawGeo = trackGeo(own, new THREE.SphereGeometry(0.055, 8, 6));
  catPawGeo.scale(0.9, 0.65, 1.2);
  const catQuestionTailGeo = trackGeo(own, createCatQuestionTailGeometry());
  // Subtle dorsal tabby stripe ring accent on the curled tail for extra contrast from behind
  const catTailRingGeo = trackGeo(own, new THREE.TorusGeometry(0.033, 0.009, 5, 10));
  catTailRingGeo.rotateX(Math.PI * 0.5);

  interface CatSlot {
    root: THREE.Group;
    body: THREE.Group;
    torsoMesh: THREE.Mesh;
    furMeshes: THREE.Mesh[];
    stripeMeshes: THREE.Mesh[];
    shadowCasters: THREE.Mesh[];
    shadowsEnabled: boolean;
    head: THREE.Group;
    tailBase: THREE.Group;
    legs: THREE.Group[];
    shadow: THREE.Mesh;
    pawTrail: THREE.Mesh;
    excl: THREE.Group;
    stun: THREE.Group;
  }

  const catGroup = new THREE.Group();
  catGroup.name = 'StreetCatPool';
  root.add(catGroup);
  const catPool: CatSlot[] = [];

  for (let i = 0; i < CAT_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const shadow = buildContactShadow(0.72, 0.96);
    slotRoot.add(shadow);

    const body = new THREE.Group();
    const furMeshes: THREE.Mesh[] = [];
    const stripeMeshes: THREE.Mesh[] = [];

    const torso = new THREE.Mesh(catBodyGeo, catTuxBodyMat);
    torso.position.set(0, 0.28, 0);
    torso.castShadow = true;
    torso.receiveShadow = true;
    body.add(torso);

    const bib = new THREE.Mesh(catBibGeo, creamMat);
    bib.position.set(0, 0.25, 0.21);
    body.add(bib);

    const head = new THREE.Group();
    head.position.set(0, 0.42, 0.28);
    const skull = new THREE.Mesh(catHeadGeo, catTuxMat);
    skull.scale.set(1.06, 0.96, 1.0);
    skull.castShadow = true;
    head.add(skull);
    furMeshes.push(skull);

    const muzzle = new THREE.Mesh(catBibGeo, creamMat);
    muzzle.position.set(0, -0.045, 0.10);
    muzzle.scale.set(0.55, 0.40, 0.50);
    head.add(muzzle);

    for (const side of [-1, 1]) {
      // Sharp pointed triangular cat ears
      const ear = new THREE.Mesh(catEarGeo, catTuxMat);
      ear.position.set(side * 0.105, 0.16, -0.01);
      ear.rotation.set(0.14, 0, -side * 0.24);
      head.add(ear);
      furMeshes.push(ear);

      const earIn = new THREE.Mesh(catEarInGeo, pinkEarMat);
      earIn.position.set(side * 0.105, 0.15, 0.022);
      earIn.rotation.set(0.14, 0, -side * 0.24);
      head.add(earIn);

      const eye = new THREE.Mesh(catEyeGeo, catEyeMat);
      eye.position.set(side * 0.068, 0.032, 0.135);
      head.add(eye);

      const pupil = new THREE.Mesh(catPupilGeo, darkEyeMat);
      pupil.position.set(side * 0.068, 0.032, 0.158);
      pupil.scale.set(0.65, 1.25, 0.5);
      head.add(pupil);

      for (let w = -1; w <= 1; w++) {
        const whisk = new THREE.Mesh(catWhiskerGeo, creamMat);
        whisk.position.set(side * 0.145, -0.03 + w * 0.024, 0.125);
        whisk.rotation.y = -side * 0.25;
        whisk.rotation.z = w * 0.18;
        head.add(whisk);
      }
    }

    const nose = new THREE.Mesh(catNoseGeo, pinkEarMat);
    nose.position.set(0, -0.018, 0.165);
    head.add(nose);
    body.add(head);

    const legs: THREE.Group[] = [];
    const legOffsets: Array<[number, number]> = [
      [-0.10, 0.19],
      [0.10, 0.19],
      [-0.11, -0.18],
      [0.11, -0.18]
    ];
    for (let li = 0; li < 4; li++) {
      const lg = new THREE.Group();
      lg.position.set(legOffsets[li][0], 0.22, legOffsets[li][1]);
      const limb = new THREE.Mesh(catLegGeo, catTuxMat);
      limb.position.y = -0.10;
      lg.add(limb);
      furMeshes.push(limb);

      const paw = new THREE.Mesh(catPawGeo, creamMat);
      paw.position.set(0, -0.19, 0.028);
      lg.add(paw);
      body.add(lg);
      legs.push(lg);
    }

    // Tall curled question-mark tail (highly recognizable rear & crossing silhouette!)
    const tailBase = new THREE.Group();
    tailBase.position.set(0, 0.34, -0.26);
    const tailMesh = new THREE.Mesh(catQuestionTailGeo, catTuxMat);
    tailMesh.castShadow = true;
    tailBase.add(tailMesh);
    furMeshes.push(tailMesh);

    for (const [ry, rz] of [[0.18, -0.065], [0.30, -0.07], [0.42, -0.015]] as const) {
      const ring = new THREE.Mesh(catTailRingGeo, catStripeDarkMat);
      ring.position.set(0, ry, rz);
      tailBase.add(ring);
      stripeMeshes.push(ring);
    }
    body.add(tailBase);

    slotRoot.add(body);
    const excl = buildExclBadge(0.98);
    slotRoot.add(excl);
    const stun = buildStunHalo(0.32);
    stun.position.set(0, 0.80, 0.18);
    slotRoot.add(stun);

    catGroup.add(slotRoot);

    // Pooled directional ground paw-print trail indicator (world-aligned along crossing path)
    const pawTrail = new THREE.Mesh(pawTrailGeo, pawTrailMat);
    pawTrail.visible = false;
    pawTrail.renderOrder = 2;
    catGroup.add(pawTrail);

    catPool.push({
      root: slotRoot,
      body,
      torsoMesh: torso,
      furMeshes,
      stripeMeshes,
      shadowCasters: [torso, skull, tailMesh],
      shadowsEnabled: true,
      head,
      tailBase,
      legs,
      shadow,
      pawTrail,
      excl,
      stun
    });
  }

  // ==========================================================================
  // 2. SWOOPING GULL POOL (6) — Bent airfoil wings w/ dark slate tips + red reticle!
  // ==========================================================================
  const gullWhiteMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#F5F7FA', roughness: 0.56, metalness: 0.0 }));
  const gullGreyMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#90A2B4', roughness: 0.60, metalness: 0.0 }));
  const gullDarkTipMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#222A36', roughness: 0.58, metalness: 0.0 }));
  const gullBeakMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#F27D24', roughness: 0.42, metalness: 0.0 }));

  const gullBodyGeo = trackGeo(own, new THREE.SphereGeometry(0.18, 12, 10));
  gullBodyGeo.scale(0.85, 0.82, 1.65);
  const gullHeadGeo = trackGeo(own, new THREE.SphereGeometry(0.115, 10, 8));
  const gullBeakGeo = trackGeo(own, new THREE.ConeGeometry(0.036, 0.14, 6));
  gullBeakGeo.rotateX(Math.PI * 0.5);
  const gullTailGeo = trackGeo(own, createGullFannedTailGeometry());
  const gullFeetGeo = trackGeo(own, createGullWebbedFeetGeometry());
  const gullWingInnerLGeo = trackGeo(own, createGullInnerWingGeometry(1));
  const gullWingInnerRGeo = trackGeo(own, createGullInnerWingGeometry(-1));
  const gullWingTipLGeo = trackGeo(own, createGullWingtipGeometry(1));
  const gullWingTipRGeo = trackGeo(own, createGullWingtipGeometry(-1));
  const gullEyeGeo = trackGeo(own, new THREE.SphereGeometry(0.018, 6, 5));

  // Clear red target reticle on ground when locked!
  const gullReticleGeo = trackGeo(own, new THREE.PlaneGeometry(1.56, 1.56));
  gullReticleGeo.rotateX(-Math.PI * 0.5);
  const gullReticleMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const p = positionLocal.xz;
      const r = length(p).div(0.76);
      const pulse = sin(uTime.mul(15.0)).mul(0.5).add(0.5);
      const outerRing = smoothstep(float(0.75), float(0.83), r).mul(smoothstep(float(0.98), float(0.90), r));
      const innerRing = smoothstep(float(0.32), float(0.38), r)
        .mul(smoothstep(float(0.49), float(0.43), r))
        .mul(float(0.60).add(pulse.mul(0.40)));
      const centerDot = smoothstep(float(0.14), float(0.07), r).mul(0.75);
      const crossX = smoothstep(float(0.055), float(0.014), abs(p.x)).mul(smoothstep(float(0.72), float(0.24), abs(p.y)));
      const crossZ = smoothstep(float(0.055), float(0.014), abs(p.y)).mul(smoothstep(float(0.72), float(0.24), abs(p.x)));
      const cross = crossX.max(crossZ).mul(0.70);
      const mask = clamp(outerRing.add(innerRing).add(centerDot).add(cross), 0.0, 1.0);
      const warnCol = mix(vec3(0.96, 0.16, 0.14), vec3(1.0, 0.36, 0.22), pulse);
      m.colorNode = warnCol;
      m.opacityNode = mask.mul(float(0.62).add(pulse.mul(0.20)));
      return m;
    })()
  );

  interface GullSlot {
    root: THREE.Group;
    body: THREE.Group;
    leftWing: THREE.Group;
    rightWing: THREE.Group;
    shadowCasters: THREE.Mesh[];
    shadowsEnabled: boolean;
    shadow: THREE.Mesh;
    reticle: THREE.Mesh;
    excl: THREE.Group;
    stun: THREE.Group;
  }

  const gullGroup = new THREE.Group();
  gullGroup.name = 'SwoopingGullPool';
  root.add(gullGroup);
  const gullPool: GullSlot[] = [];

  for (let i = 0; i < GULL_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;

    const body = new THREE.Group();
    const torso = new THREE.Mesh(gullBodyGeo, gullWhiteMat);
    torso.castShadow = true;
    body.add(torso);

    const head = new THREE.Mesh(gullHeadGeo, gullWhiteMat);
    head.position.set(0, 0.09, 0.26);
    body.add(head);

    const beak = new THREE.Mesh(gullBeakGeo, gullBeakMat);
    beak.position.set(0, 0.075, 0.39);
    body.add(beak);

    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(gullEyeGeo, darkEyeMat);
      eye.position.set(side * 0.068, 0.125, 0.32);
      body.add(eye);
    }

    // Crisp fanned tail feathers
    const tail = new THREE.Mesh(gullTailGeo, gullWhiteMat);
    tail.position.set(0, 0.025, -0.26);
    body.add(tail);

    // Tucked orange webbed feet beneath tail/belly
    const feet = new THREE.Mesh(gullFeetGeo, gullBeakMat);
    body.add(feet);

    // Bent airfoil wings with dark slate wingtips
    const leftWing = new THREE.Group();
    leftWing.position.set(0.10, 0.06, 0.04);
    const wlInner = new THREE.Mesh(gullWingInnerLGeo, gullGreyMat);
    wlInner.castShadow = true;
    leftWing.add(wlInner);
    const wlTip = new THREE.Mesh(gullWingTipLGeo, gullDarkTipMat);
    wlTip.castShadow = true;
    leftWing.add(wlTip);
    body.add(leftWing);

    const rightWing = new THREE.Group();
    rightWing.position.set(-0.10, 0.06, 0.04);
    const wrInner = new THREE.Mesh(gullWingInnerRGeo, gullGreyMat);
    wrInner.castShadow = true;
    rightWing.add(wrInner);
    const wrTip = new THREE.Mesh(gullWingTipRGeo, gullDarkTipMat);
    wrTip.castShadow = true;
    rightWing.add(wrTip);
    body.add(rightWing);

    slotRoot.add(body);
    const excl = buildExclBadge(0.56);
    slotRoot.add(excl);
    const stun = buildStunHalo(0.36);
    stun.position.set(0, 0.44, 0.08);
    slotRoot.add(stun);

    gullGroup.add(slotRoot);

    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.scale.set(0.95, 1, 0.72);
    shadow.renderOrder = 1;
    shadow.visible = false;
    gullGroup.add(shadow);

    const reticle = new THREE.Mesh(gullReticleGeo, gullReticleMat);
    reticle.renderOrder = 2;
    reticle.visible = false;
    gullGroup.add(reticle);

    gullPool.push({
      root: slotRoot,
      body,
      leftWing,
      rightWing,
      shadowCasters: [torso, wlInner, wlTip, wrInner, wrTip],
      shadowsEnabled: true,
      shadow,
      reticle,
      excl,
      stun
    });
  }

  // ==========================================================================
  // 3. RIVAL VESPA TOAD POOL (6) — Bolted brass signal stalks, racing helmet,
  //    emerald toad neck/shoulders, ruby tail-light & vintage "77" plate!
  // ==========================================================================
  const scooterCoralMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({ color: '#E25846', roughness: 0.24, metalness: 0.14, clearcoat: 0.85, clearcoatRoughness: 0.14 })
  );
  const scooterOchreMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({ color: '#E5A436', roughness: 0.26, metalness: 0.14, clearcoat: 0.82, clearcoatRoughness: 0.16 })
  );
  // Vivid unmistakable emerald-green toad skin readable from rear chase view!
  const toadSkinMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#458A36', roughness: 0.52, metalness: 0.0 }));
  const helmetStripeMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({ color: '#8E1A2A', roughness: 0.24, metalness: 0.10, clearcoat: 0.75 })
  );
  const goggleStrapMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#2B1D14', roughness: 0.76, metalness: 0.0 }));
  const plateBackMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#222630', roughness: 0.60, metalness: 0.35 }));
  const licensePlateTex = createLicensePlateTexture();
  if (licensePlateTex) trackTex(own, licensePlateTex);
  const licensePlateMat = trackMat(
    own,
    new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      map: licensePlateTex,
      roughness: 0.38,
      metalness: 0.05
    })
  );
  const headlampMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.12, metalness: 0.0 });
      m.colorNode = vec3(1.0, 0.96, 0.80);
      m.emissiveNode = vec3(1.25, 1.05, 0.58);
      return m;
    })()
  );
  const tailLightMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.14, metalness: 0.0 });
      m.colorNode = vec3(0.95, 0.08, 0.10);
      m.emissiveNode = vec3(0.88, 0.07, 0.08);
      return m;
    })()
  );
  const signalOffMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#6B4218', roughness: 0.45, metalness: 0.0 }));
  const signalOnMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.15, metalness: 0.0 });
      m.colorNode = vec3(1.0, 0.70, 0.12);
      m.emissiveNode = vec3(1.45, 0.82, 0.08);
      return m;
    })()
  );

  // Baked Vespa scooter chassis shell + rear mudguard skirt
  const scooterBodyGeo = trackGeo(
    own,
    bakeStaticParts(
      [
        { geo: new THREE.BoxGeometry(0.42, 0.10, 0.82), pos: [0, 0.24, 0] },
        { geo: new THREE.BoxGeometry(0.46, 0.58, 0.16), pos: [0, 0.54, 0.36], rot: [-0.24, 0, 0] },
        { geo: new THREE.SphereGeometry(0.28, 12, 10), pos: [0, 0.40, -0.32], scale: [0.95, 0.82, 1.28] },
        { geo: new THREE.SphereGeometry(0.21, 10, 8), pos: [0, 0.30, 0.48], scale: [0.82, 0.72, 1.15] },
        // Rear mudguard skirt behind rear wheel to mount the vintage "77" plate
        { geo: new THREE.BoxGeometry(0.26, 0.26, 0.05), pos: [0, 0.34, -0.64], rot: [0.20, 0, 0] }
      ],
      true
    )
  );
  const scooterStalksGeo = trackGeo(own, createScooterSignalStalksGeometry());
  const scooterWheelGeo = trackGeo(own, new THREE.TorusGeometry(0.18, 0.068, 10, 18));
  scooterWheelGeo.rotateY(Math.PI * 0.5);
  const scooterHubGeo = trackGeo(own, new THREE.CylinderGeometry(0.12, 0.12, 0.10, 12));
  scooterHubGeo.rotateZ(Math.PI * 0.5);
  const scooterSeatGeo = trackGeo(own, new THREE.BoxGeometry(0.32, 0.12, 0.48));
  const scooterBarGeo = trackGeo(own, new THREE.CylinderGeometry(0.025, 0.025, 0.64, 8));
  scooterBarGeo.rotateZ(Math.PI * 0.5);
  const scooterLampGeo = trackGeo(own, new THREE.SphereGeometry(0.088, 10, 8));
  const scooterSignalGeo = trackGeo(own, new THREE.SphereGeometry(0.056, 10, 8));
  const scooterTailBezelGeo = trackGeo(own, new THREE.BoxGeometry(0.135, 0.082, 0.048));
  const scooterTailLensGeo = trackGeo(own, new THREE.BoxGeometry(0.105, 0.056, 0.036));
  const plateBackGeo = trackGeo(own, new THREE.BoxGeometry(0.225, 0.15, 0.014));
  const plateFaceGeo = trackGeo(own, new THREE.PlaneGeometry(0.215, 0.142));

  // Rival Toad Rider geometries (broad emerald shoulders + visible neck + racing stripe helmet + rear goggle strap)
  const toadTorsoGeo = trackGeo(
    own,
    bakeStaticParts(
      [
        // Main plump toad back/torso
        { geo: new THREE.SphereGeometry(0.21, 12, 10), scale: [1.08, 1.08, 0.94] },
        // Broad emerald-green toad shoulders clearly visible from rear!
        { geo: new THREE.SphereGeometry(0.115, 10, 8), pos: [-0.175, 0.11, -0.02], scale: [1.05, 0.92, 0.96] },
        { geo: new THREE.SphereGeometry(0.115, 10, 8), pos: [0.175, 0.11, -0.02], scale: [1.05, 0.92, 0.96] },
        // Visible chunky emerald toad neck bridging torso & lower head beneath helmet rim!
        { geo: new THREE.CylinderGeometry(0.128, 0.155, 0.15, 10), pos: [0, 0.215, -0.01] }
      ],
      true
    )
  );
  const toadBellyGeo = trackGeo(own, new THREE.SphereGeometry(0.17, 10, 8));
  toadBellyGeo.scale(0.86, 0.90, 0.58);
  const toadHeadGeo = trackGeo(own, new THREE.SphereGeometry(0.178, 12, 10));
  toadHeadGeo.scale(1.16, 0.88, 1.02);
  const helmetGeo = trackGeo(own, new THREE.SphereGeometry(0.194, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.54));
  const helmetStripeGeo = trackGeo(own, new THREE.TorusGeometry(0.193, 0.026, 6, 18, Math.PI * 1.02));
  helmetStripeGeo.rotateY(Math.PI * 0.5);
  helmetStripeGeo.scale(1.18, 1.0, 1.0);
  const goggleStrapGeo = trackGeo(own, new THREE.TorusGeometry(0.196, 0.017, 6, 20));
  goggleStrapGeo.rotateX(Math.PI * 0.5);
  const goggleBuckleGeo = trackGeo(own, new THREE.BoxGeometry(0.056, 0.036, 0.024));
  const goggleGeo = trackGeo(own, new THREE.TorusGeometry(0.052, 0.015, 6, 12));
  const scooterArmGeo = trackGeo(own, new THREE.CapsuleGeometry(0.048, 0.24, 5, 8));

  interface ScooterSlot {
    root: THREE.Group;
    body: THREE.Group;
    shellMesh: THREE.Mesh;
    wheelF: THREE.Group;
    wheelR: THREE.Group;
    sigLeftMeshes: THREE.Mesh[];
    sigRightMeshes: THREE.Mesh[];
    shadowCasters: THREE.Mesh[];
    shadowsEnabled: boolean;
    shadow: THREE.Mesh;
    excl: THREE.Group;
    stun: THREE.Group;
  }

  const scooterGroup = new THREE.Group();
  scooterGroup.name = 'VespaToadPool';
  root.add(scooterGroup);
  const scooterPool: ScooterSlot[] = [];

  for (let i = 0; i < SCOOTER_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const shadow = buildContactShadow(0.92, 1.56);
    slotRoot.add(shadow);

    const body = new THREE.Group();

    const shellMesh = new THREE.Mesh(scooterBodyGeo, scooterCoralMat);
    shellMesh.castShadow = true;
    shellMesh.receiveShadow = true;
    body.add(shellMesh);

    // Real curved brass turn-signal stalks bolted directly to rear cowl & front shield
    const stalks = new THREE.Mesh(scooterStalksGeo, brassMat);
    body.add(stalks);

    const seat = new THREE.Mesh(scooterSeatGeo, creamMat);
    seat.position.set(0, 0.60, -0.22);
    seat.castShadow = true;
    body.add(seat);

    const bar = new THREE.Mesh(scooterBarGeo, chromeMat);
    bar.position.set(0, 0.86, 0.30);
    body.add(bar);

    const lamp = new THREE.Mesh(scooterLampGeo, headlampMat);
    lamp.position.set(0, 0.84, 0.38);
    body.add(lamp);

    // Glowing ruby tail-light on rear cowl
    const tailBezel = new THREE.Mesh(scooterTailBezelGeo, chromeMat);
    tailBezel.position.set(0, 0.50, -0.642);
    body.add(tailBezel);
    const tailLens = new THREE.Mesh(scooterTailLensGeo, tailLightMat);
    tailLens.position.set(0, 0.50, -0.668);
    body.add(tailLens);

    // Vintage cream license plate ("77") mounted cleanly on rear mudguard facing -Z
    const plateBack = new THREE.Mesh(plateBackGeo, plateBackMat);
    plateBack.position.set(0, 0.335, -0.674);
    plateBack.rotation.set(0.20, 0, 0);
    body.add(plateBack);
    const plateFace = new THREE.Mesh(plateFaceGeo, licensePlateMat);
    plateFace.position.set(0, 0.337, -0.684);
    plateFace.rotation.set(0.20, Math.PI, 0);
    body.add(plateFace);

    const wheelF = new THREE.Group();
    wheelF.position.set(0, 0.22, 0.48);
    const wfTire = new THREE.Mesh(scooterWheelGeo, tireMat);
    wfTire.castShadow = true;
    wheelF.add(wfTire);
    wheelF.add(new THREE.Mesh(scooterHubGeo, creamMat));
    body.add(wheelF);

    const wheelR = new THREE.Group();
    wheelR.position.set(0, 0.22, -0.44);
    const wrTire = new THREE.Mesh(scooterWheelGeo, tireMat);
    wrTire.castShadow = true;
    wheelR.add(wrTire);
    wheelR.add(new THREE.Mesh(scooterHubGeo, creamMat));
    body.add(wheelR);

    // Amber turn-signal lenses seated snugly inside the bolted brass bullet cups!
    const sigLeftMeshes: THREE.Mesh[] = [];
    const sigRightMeshes: THREE.Mesh[] = [];
    const sigPositions: ReadonlyArray<[number, number, number]> = [
      [0.31, 0.73, 0.382],   // front
      [0.31, 0.57, -0.602]   // rear
    ];
    for (let s = 0; s < sigPositions.length; s++) {
      const [sx, sy, sz] = sigPositions[s];
      const sL = new THREE.Mesh(scooterSignalGeo, signalOffMat);
      sL.position.set(sx, sy, sz);
      body.add(sL);
      sigLeftMeshes.push(sL);

      const sR = new THREE.Mesh(scooterSignalGeo, signalOffMat);
      sR.position.set(-sx, sy, sz);
      body.add(sR);
      sigRightMeshes.push(sR);
    }

    // Rival Emerald-Green Toad Rider
    const toad = new THREE.Group();
    toad.position.set(0, 0.78, -0.14);
    const torso = new THREE.Mesh(toadTorsoGeo, toadSkinMat);
    torso.castShadow = true;
    toad.add(torso);

    const belly = new THREE.Mesh(toadBellyGeo, creamMat);
    belly.position.set(0, -0.02, 0.13);
    toad.add(belly);

    const head = new THREE.Mesh(toadHeadGeo, toadSkinMat);
    head.position.set(0, 0.28, 0.03);
    toad.add(head);

    const helmet = new THREE.Mesh(helmetGeo, creamMat);
    helmet.position.set(0, 0.32, 0.03);
    helmet.castShadow = true;
    toad.add(helmet);

    // Crisp burgundy racing stripe down the helmet crown & rear
    const hStripe = new THREE.Mesh(helmetStripeGeo, helmetStripeMat);
    hStripe.position.set(0, 0.32, 0.03);
    toad.add(hStripe);

    // Rear goggle strap & brass buckle clip visible from chase view
    const strap = new THREE.Mesh(goggleStrapGeo, goggleStrapMat);
    strap.position.set(0, 0.345, 0.03);
    toad.add(strap);
    const buckle = new THREE.Mesh(goggleBuckleGeo, brassMat);
    buckle.position.set(0, 0.345, -0.166);
    toad.add(buckle);

    for (const side of [-1, 1]) {
      const gog = new THREE.Mesh(goggleGeo, brassMat);
      gog.position.set(side * 0.075, 0.35, 0.18);
      toad.add(gog);

      const eye = new THREE.Mesh(gullEyeGeo, darkEyeMat);
      eye.scale.setScalar(1.3);
      eye.position.set(side * 0.075, 0.29, 0.19);
      toad.add(eye);

      const arm = new THREE.Mesh(scooterArmGeo, toadSkinMat);
      arm.position.set(side * 0.23, 0.10, 0.22);
      arm.rotation.set(1.18, 0, -side * 0.15);
      toad.add(arm);
    }
    body.add(toad);

    slotRoot.add(body);
    const excl = buildExclBadge(1.58);
    slotRoot.add(excl);
    const stun = buildStunHalo(0.42);
    stun.position.set(0, 1.44, -0.06);
    slotRoot.add(stun);

    scooterGroup.add(slotRoot);
    scooterPool.push({
      root: slotRoot,
      body,
      shellMesh,
      wheelF,
      wheelR,
      sigLeftMeshes,
      sigRightMeshes,
      shadowCasters: [shellMesh, seat, wfTire, wrTire, torso, helmet],
      shadowsEnabled: true,
      shadow,
      excl,
      stun
    });
  }

  // ==========================================================================
  // 4. ROLLING CHEESE WHEEL POOL (8) — Glossy red wax Gouda + Phase 3 Reinforced!
  // ==========================================================================
  const cheeseWaxMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({ color: '#CC282E', roughness: 0.18, metalness: 0.0, clearcoat: 0.92, clearcoatRoughness: 0.08 })
  );
  const cheeseFaceTex = createCheeseFaceTexture();
  if (cheeseFaceTex) trackTex(own, cheeseFaceTex);
  const cheeseFaceMat = trackMat(
    own,
    new THREE.MeshPhysicalMaterial({
      color: cheeseFaceTex ? '#FFFFFF' : '#F4BE3A',
      map: cheeseFaceTex,
      roughness: 0.34,
      clearcoat: 0.45,
      clearcoatRoughness: 0.22
    })
  );
  const reinforcedBandMat = trackMat(
    own,
    new THREE.MeshStandardMaterial({
      color: '#D8A236',
      roughness: 0.28,
      metalness: 0.88
    })
  );
  const cheeseWheelGeo = trackGeo(own, new THREE.CylinderGeometry(0.42, 0.42, 0.34, 24));
  cheeseWheelGeo.rotateZ(Math.PI * 0.5);
  const cheeseReinforceGeo = trackGeo(own, createCheeseReinforceBandGeometry());
  const cheeseMats = [cheeseWaxMat, cheeseFaceMat, cheeseFaceMat];

  interface CheeseSlot {
    root: THREE.Group;
    spinner: THREE.Group;
    reinforceMesh: THREE.Mesh;
    shadowCasters: THREE.Mesh[];
    shadowsEnabled: boolean;
    shadow: THREE.Mesh;
    excl: THREE.Group;
    stun: THREE.Group;
  }

  const cheeseGroup = new THREE.Group();
  cheeseGroup.name = 'CheeseWheelPool';
  root.add(cheeseGroup);
  const cheesePool: CheeseSlot[] = [];

  for (let i = 0; i < CHEESE_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const shadow = buildContactShadow(0.76, 1.05);
    slotRoot.add(shadow);

    const spinner = new THREE.Group();
    spinner.position.set(0, 0.42, 0);

    const wheelMesh = new THREE.Mesh(cheeseWheelGeo, cheeseMats);
    wheelMesh.castShadow = true;
    wheelMesh.receiveShadow = true;
    spinner.add(wheelMesh);

    // Phase 3 Boss Reinforced Giant Brass-Banded Cheese harness (toggled by enemy.reinforced)
    const reinforceMesh = new THREE.Mesh(cheeseReinforceGeo, reinforcedBandMat);
    reinforceMesh.visible = false;
    spinner.add(reinforceMesh);

    slotRoot.add(spinner);

    const excl = buildExclBadge(1.06);
    slotRoot.add(excl);
    const stun = buildStunHalo(0.38);
    stun.position.set(0, 0.96, 0);
    slotRoot.add(stun);

    cheeseGroup.add(slotRoot);
    cheesePool.push({
      root: slotRoot,
      spinner,
      reinforceMesh,
      shadowCasters: [wheelMesh],
      shadowsEnabled: true,
      shadow,
      excl,
      stun
    });
  }

  // ==========================================================================
  // 5. CHASING MARKET DOG POOL (4) — Unmistakable Pembroke Welsh Corgi!
  //    Pointed upright ears, tapered fox snout, white chest + fluffy cream rump,
  //    vivid red bandana knot visible from behind, and bouncy wagging tail!
  // ==========================================================================
  const dogFurMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#D17A34', roughness: 0.72, metalness: 0.0 }));
  const dogBandanaMat = trackMat(own, new THREE.MeshStandardMaterial({ color: '#D82428', roughness: 0.58, metalness: 0.0 }));
  const barkPuffMat = trackMat(
    own,
    new THREE.MeshBasicMaterial({ color: '#FFF7E8', transparent: true, opacity: 0.78, depthWrite: false, fog: false })
  );

  const dogBodyGeo = trackGeo(own, new THREE.CapsuleGeometry(0.20, 0.44, 8, 12));
  dogBodyGeo.rotateX(Math.PI * 0.5);
  const dogChestGeo = trackGeo(own, new THREE.SphereGeometry(0.185, 10, 8));
  dogChestGeo.scale(1.08, 1.02, 0.88);
  const dogBellyGeo = trackGeo(own, new THREE.CapsuleGeometry(0.135, 0.36, 6, 8));
  dogBellyGeo.rotateX(Math.PI * 0.5);
  const dogRumpGeo = trackGeo(own, createCorgiRumpPatchGeometry());
  const dogHeadGeo = trackGeo(own, new THREE.SphereGeometry(0.175, 12, 10));
  dogHeadGeo.scale(1.06, 0.96, 1.0);
  // Longer tapered fox-like corgi snout
  const dogSnoutGeo = trackGeo(own, new THREE.CylinderGeometry(0.044, 0.090, 0.24, 10));
  dogSnoutGeo.rotateX(Math.PI * 0.5);
  const dogBlazeGeo = trackGeo(own, new THREE.BoxGeometry(0.042, 0.14, 0.032));
  const dogEarGeo = trackGeo(own, createCorgiEarGeometry());
  const dogEarInGeo = trackGeo(own, new THREE.ConeGeometry(0.052, 0.15, 4));
  dogEarInGeo.scale(1.0, 1.0, 0.28);
  dogEarInGeo.translate(0, 0.088, 0.022);
  const dogLegGeo = trackGeo(own, new THREE.CapsuleGeometry(0.056, 0.11, 5, 8));
  const dogBandanaGeo = trackGeo(own, new THREE.TorusGeometry(0.178, 0.046, 8, 16));
  const dogBandanaBibGeo = trackGeo(own, new THREE.ConeGeometry(0.135, 0.18, 4));
  dogBandanaBibGeo.scale(1.0, 1.0, 0.34);
  const dogBandanaKnotGeo = trackGeo(own, createCorgiBandanaKnotGeometry());
  const dogTailGeo = trackGeo(own, new THREE.CapsuleGeometry(0.052, 0.16, 6, 8));
  const barkPuffGeo = trackGeo(own, new THREE.IcosahedronGeometry(0.085, 1));

  interface DogSlot {
    root: THREE.Group;
    body: THREE.Group;
    head: THREE.Group;
    earL: THREE.Group;
    earR: THREE.Group;
    bandanaKnot: THREE.Mesh;
    tail: THREE.Group;
    legs: THREE.Group[];
    barkPuffs: THREE.Mesh[];
    shadowCasters: THREE.Mesh[];
    shadowsEnabled: boolean;
    shadow: THREE.Mesh;
    excl: THREE.Group;
    stun: THREE.Group;
  }

  const dogGroup = new THREE.Group();
  dogGroup.name = 'MarketDogPool';
  root.add(dogGroup);
  const dogPool: DogSlot[] = [];

  for (let i = 0; i < DOG_POOL_SIZE; i++) {
    const slotRoot = new THREE.Group();
    slotRoot.visible = false;
    const shadow = buildContactShadow(0.84, 1.18);
    slotRoot.add(shadow);

    const body = new THREE.Group();
    const torso = new THREE.Mesh(dogBodyGeo, dogFurMat);
    torso.position.set(0, 0.33, 0);
    torso.castShadow = true;
    torso.receiveShadow = true;
    body.add(torso);

    // Contrasting snowy white chest ruff + white underbelly
    const chest = new THREE.Mesh(dogChestGeo, creamMat);
    chest.position.set(0, 0.31, 0.24);
    body.add(chest);
    const belly = new THREE.Mesh(dogBellyGeo, creamMat);
    belly.position.set(0, 0.22, 0.0);
    body.add(belly);

    // Fluffy cream corgi rump patch ("corgi pants") clearly readable from behind!
    const rumpPatch = new THREE.Mesh(dogRumpGeo, creamMat);
    body.add(rumpPatch);

    // Vivid red bandana collar + front bib + tied knot & tails visible from behind!
    const bandana = new THREE.Mesh(dogBandanaGeo, dogBandanaMat);
    bandana.position.set(0, 0.40, 0.22);
    bandana.rotation.x = 1.02;
    body.add(bandana);

    const bandanaBib = new THREE.Mesh(dogBandanaBibGeo, dogBandanaMat);
    bandanaBib.position.set(0, 0.28, 0.34);
    bandanaBib.rotation.x = Math.PI - 0.18;
    body.add(bandanaBib);

    const bandanaKnot = new THREE.Mesh(dogBandanaKnotGeo, dogBandanaMat);
    bandanaKnot.position.set(0, 0.47, 0.13);
    body.add(bandanaKnot);

    const head = new THREE.Group();
    head.position.set(0, 0.50, 0.32);
    const skull = new THREE.Mesh(dogHeadGeo, dogFurMat);
    skull.castShadow = true;
    head.add(skull);

    // White corgi forehead blaze
    const blaze = new THREE.Mesh(dogBlazeGeo, creamMat);
    blaze.position.set(0, 0.04, 0.158);
    blaze.rotation.x = -0.25;
    head.add(blaze);

    // Longer tapered fox-like snout
    const snout = new THREE.Mesh(dogSnoutGeo, creamMat);
    snout.position.set(0, -0.032, 0.20);
    head.add(snout);

    const nose = new THREE.Mesh(catNoseGeo, darkEyeMat);
    nose.scale.setScalar(1.48);
    nose.position.set(0, -0.008, 0.325);
    head.add(nose);

    const tongue = new THREE.Mesh(catNoseGeo, pinkEarMat);
    tongue.scale.set(1.3, 0.65, 1.55);
    tongue.position.set(0, -0.085, 0.24);
    head.add(tongue);

    // Crisp pointed upright Pembroke Corgi ears (with pink inner triangles!)
    const earL = new THREE.Group();
    earL.position.set(0.112, 0.12, -0.01);
    earL.rotation.set(0.10, 0.12, -0.22);
    const earLMesh = new THREE.Mesh(dogEarGeo, dogFurMat);
    earLMesh.castShadow = true;
    earL.add(earLMesh);
    earL.add(new THREE.Mesh(dogEarInGeo, pinkEarMat));
    head.add(earL);

    const earR = new THREE.Group();
    earR.position.set(-0.112, 0.12, -0.01);
    earR.rotation.set(0.10, -0.12, 0.22);
    const earRMesh = new THREE.Mesh(dogEarGeo, dogFurMat);
    earRMesh.castShadow = true;
    earR.add(earRMesh);
    earR.add(new THREE.Mesh(dogEarInGeo, pinkEarMat));
    head.add(earR);

    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(gullEyeGeo, darkEyeMat);
      eye.scale.setScalar(1.45);
      eye.position.set(side * 0.074, 0.046, 0.152);
      head.add(eye);
    }
    body.add(head);

    // Short sturdy corgi legs with white socks/paws
    const legs: THREE.Group[] = [];
    const dogLegPos: Array<[number, number]> = [
      [-0.12, 0.22],
      [0.12, 0.22],
      [-0.13, -0.22],
      [0.13, -0.22]
    ];
    for (let li = 0; li < 4; li++) {
      const lg = new THREE.Group();
      lg.position.set(dogLegPos[li][0], 0.22, dogLegPos[li][1]);
      const limb = new THREE.Mesh(dogLegGeo, dogFurMat);
      limb.position.y = -0.095;
      lg.add(limb);
      const paw = new THREE.Mesh(catPawGeo, creamMat);
      paw.position.set(0, -0.18, 0.032);
      lg.add(paw);
      body.add(lg);
      legs.push(lg);
    }

    // Plump bouncy wagging corgi tail perched above the fluffy cream rump
    const tail = new THREE.Group();
    tail.position.set(0, 0.44, -0.34);
    const tBase = new THREE.Mesh(dogTailGeo, dogFurMat);
    tBase.position.set(0, 0.08, -0.04);
    tBase.rotation.x = -0.62;
    tail.add(tBase);
    const tTip = new THREE.Mesh(catNoseGeo, creamMat);
    tTip.scale.set(2.2, 2.5, 2.2);
    tTip.position.set(0, 0.16, -0.09);
    tail.add(tTip);
    body.add(tail);

    const barkPuffs: THREE.Mesh[] = [];
    for (let p = 0; p < 2; p++) {
      const puff = new THREE.Mesh(barkPuffGeo, barkPuffMat);
      puff.visible = false;
      body.add(puff);
      barkPuffs.push(puff);
    }

    slotRoot.add(body);
    const excl = buildExclBadge(1.12);
    slotRoot.add(excl);
    const stun = buildStunHalo(0.36);
    stun.position.set(0, 0.94, 0.20);
    slotRoot.add(stun);

    dogGroup.add(slotRoot);
    dogPool.push({
      root: slotRoot,
      body,
      head,
      earL,
      earR,
      bandanaKnot,
      tail,
      legs,
      barkPuffs,
      shadowCasters: [torso, skull, earLMesh, earRMesh],
      shadowsEnabled: true,
      shadow,
      excl,
      stun
    });
  }

  // ==========================================================================
  // 6. BARON BULLFROG'S STEAM-CART EXPRESS (HERO MINI-BOSS, POOL 1)
  //    Crisp Fresnel Rim-Glow ONLY on hit (zero whiteout!), physical hit recoil,
  //    3 pooled lane warning strips, glowing vulnerable rear boiler valve, and
  //    softened warm-cream fog-free steam puffs!
  // ==========================================================================
  // Always-on cool moonlight rim + camera-facing moonlight/furnace wrap (decoupled from uBossHitFlash!)
  // so Baron's face & Steam-Cart read cleanly >= 50 luma in Carnival Night while peak hit stays < 110!
  const makeBossMoonRim = () =>
    vec3(0.55, 0.68, 1.0)
      .mul(
        pow(
          clamp(float(1.0).sub(abs(dot(normalize(normalView), vec3(0.0, 0.0, 1.0)))), 0.0, 1.0),
          float(2.5)
        )
      )
      .mul(0.35);

  const makeBossFrontWrap = () => max(dot(normalize(normalView), vec3(0.0, 0.0, 1.0)), float(0.0));

  const makeBossHitRim = () =>
    vec3(1.0, 0.72, 0.35)
      .mul(
        pow(
          clamp(float(1.0).sub(abs(dot(normalize(normalView), vec3(0.0, 0.0, 1.0)))), 0.0, 1.0),
          float(3.0)
        )
      )
      .mul(uBossHitFlash)
      .mul(0.60);

  const bossBurgundyMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.24, metalness: 0.22, clearcoat: 0.88, clearcoatRoughness: 0.14 });
      const wrap = makeBossFrontWrap();
      const nightWrap = vec3(0.55, 0.09, 0.13).mul(float(0.08).add(wrap.mul(0.12)));
      m.colorNode = vec3(0.42, 0.07, 0.12);
      m.emissiveNode = nightWrap.add(makeBossMoonRim()).add(makeBossHitRim());
      return m;
    })()
  );
  const bossBrassMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.24, metalness: 0.90, clearcoat: 0.35 });
      const wrap = makeBossFrontWrap();
      const nightWrap = vec3(0.62, 0.45, 0.16).mul(float(0.07).add(wrap.mul(0.10)));
      m.colorNode = vec3(0.88, 0.66, 0.22);
      m.emissiveNode = nightWrap.add(makeBossMoonRim()).add(makeBossHitRim());
      return m;
    })()
  );
  const bossIronMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.52, metalness: 0.72 });
      const wrap = makeBossFrontWrap();
      const nightWrap = vec3(0.16, 0.19, 0.26).mul(float(0.07).add(wrap.mul(0.10)));
      m.colorNode = vec3(0.14, 0.15, 0.19);
      m.emissiveNode = nightWrap.add(makeBossMoonRim().mul(0.85)).add(makeBossHitRim());
      return m;
    })()
  );
  const bossFireMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.18, metalness: 0.0 });
      const flicker = sin(uTime.mul(15.0).add(positionLocal.x.mul(10.0))).mul(0.18).add(0.88);
      const hot = smoothstep(float(-0.3), float(0.3), positionLocal.y);
      m.colorNode = mix(vec3(0.95, 0.32, 0.06), vec3(1.0, 0.78, 0.28), hot);
      // Warm fiery glow tuned to preserve crisp boss luma budget even at peak hit
      m.emissiveNode = mix(vec3(0.74, 0.20, 0.04), vec3(1.08, 0.58, 0.14), hot).mul(flicker);
      return m;
    })()
  );
  const baronSkinMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.48, metalness: 0.0 });
      const wrap = makeBossFrontWrap();
      const nightWrap = vec3(0.32, 0.48, 0.24).mul(float(0.11).add(wrap.mul(0.15)));
      m.colorNode = vec3(0.28, 0.48, 0.24);
      m.emissiveNode = nightWrap.add(makeBossMoonRim()).add(makeBossHitRim());
      return m;
    })()
  );
  // Vulnerable rear boiler pressure valve shader (pulsing emerald-cyan/gold, emissive <= 0.85!)
  const bossValveMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.22, metalness: 0.35 });
      const pulse = sin(uTime.mul(12.0)).mul(0.5).add(0.5);
      const idleCol = vec3(0.26, 0.22, 0.18);
      const vulnCol = mix(vec3(0.12, 0.90, 0.76), vec3(0.98, 0.84, 0.24), pulse);
      m.colorNode = mix(idleCol, vulnCol, uBossVulnerable);
      m.emissiveNode = vulnCol.mul(float(0.58).add(pulse.mul(0.22))).mul(uBossVulnerable);
      return m;
    })()
  );
  const bossTargetMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.20, metalness: 0.25, fog: false });
      const pulse = sin(uTime.mul(14.0)).mul(0.5).add(0.5);
      const col = mix(vec3(0.14, 0.90, 0.76), vec3(0.98, 0.84, 0.26), pulse);
      m.colorNode = col;
      m.emissiveNode = col.mul(float(0.62).add(pulse.mul(0.20)));
      return m;
    })()
  );

  // 3 Pre-allocated pooled glowing road lane warning strips at lanes [-1.48, 0, +1.48]
  const bossWarnStripGeo = trackGeo(own, new THREE.PlaneGeometry(1.16, 13.5));
  bossWarnStripGeo.rotateX(-Math.PI * 0.5);
  const bossWarnStripMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const lx = positionLocal.x;
      const lz = positionLocal.z;
      const uX = abs(lx).div(0.58);
      const endFade = smoothstep(float(6.75), float(5.0), abs(lz));
      const sideFade = float(1.0).sub(smoothstep(float(0.84), float(1.0), uX));
      const border = smoothstep(float(0.76), float(0.86), uX).mul(sideFade);
      // Chevrons point and march from boss (+Z) toward rider (-Z)
      const chevPhase = fract(lz.mul(0.58).sub(uX.mul(0.52)).add(uTime.mul(2.6)));
      const chevron = smoothstep(float(0.16), float(0.30), chevPhase)
        .mul(smoothstep(float(0.66), float(0.50), chevPhase))
        .mul(smoothstep(float(0.82), float(0.64), uX));
      const pulse = sin(uTime.mul(14.0)).mul(0.20).add(0.80);
      const mask = clamp(float(0.18).mul(sideFade).add(border.mul(0.72)).add(chevron.mul(0.78)), 0.0, 1.0).mul(endFade);
      m.colorNode = mix(vec3(1.0, 0.32, 0.12), vec3(1.0, 0.72, 0.18), chevron.max(border));
      m.opacityNode = mask.mul(pulse).mul(uBossWarnOpacity);
      return m;
    })()
  );

  const bossWarnStrips: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const strip = new THREE.Mesh(bossWarnStripGeo, bossWarnStripMat);
    strip.visible = false;
    strip.renderOrder = 2;
    root.add(strip);
    bossWarnStrips.push(strip);
  }

  // Soft wispy warm-cream steam puff geometry (fog: false, smooth radial view-normal falloff, opacity <= 0.24)
  const steamPuffGeo = trackGeo(own, new THREE.SphereGeometry(0.22, 12, 10));

  const bossRoot = new THREE.Group();
  bossRoot.name = 'BaronBullfrogBoss';
  bossRoot.visible = false;
  root.add(bossRoot);

  const bossShadow = buildContactShadow(3.15, 4.35);
  bossRoot.add(bossShadow);

  const bossBody = new THREE.Group();
  bossRoot.add(bossBody);

  // Undercarriage chassis frame
  const chassisGeo = trackGeo(own, new THREE.BoxGeometry(1.76, 0.30, 2.95));
  const chassis = new THREE.Mesh(chassisGeo, bossIronMat);
  chassis.position.set(0, 0.62, 0);
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  bossBody.add(chassis);

  // Forward boiler barrel (+Z)
  const boilerGeo = trackGeo(own, new THREE.CylinderGeometry(0.66, 0.66, 1.68, 22));
  boilerGeo.rotateX(Math.PI * 0.5);
  const boiler = new THREE.Mesh(boilerGeo, bossBurgundyMat);
  boiler.position.set(0, 1.24, 0.52);
  boiler.castShadow = true;
  bossBody.add(boiler);

  // Brass boiler straps
  const boilerBandGeo = trackGeo(own, new THREE.TorusGeometry(0.68, 0.042, 8, 24));
  for (const bz of [-0.14, 0.48, 1.12]) {
    const band = new THREE.Mesh(boilerBandGeo, bossBrassMat);
    band.position.set(0, 1.24, bz);
    bossBody.add(band);
  }

  // Brass front dome & headlamp (+Z)
  const frontDomeGeo = trackGeo(own, new THREE.SphereGeometry(0.62, 16, 12));
  const frontDome = new THREE.Mesh(frontDomeGeo, bossBrassMat);
  frontDome.scale.set(1.0, 1.0, 0.42);
  frontDome.position.set(0, 1.24, 1.36);
  bossBody.add(frontDome);

  const bossLamp = new THREE.Mesh(trackGeo(own, new THREE.SphereGeometry(0.18, 12, 10)), headlampMat);
  bossLamp.position.set(0, 1.66, 1.44);
  bossBody.add(bossLamp);

  // Wide flared Victorian brass cowcatcher front grille (+Z)
  const cowBarGeo = new THREE.BoxGeometry(0.06, 0.68, 0.06);
  const cowParts: StaticGeoPart[] = [];
  for (let s = -4; s <= 4; s++) {
    cowParts.push({
      geo: cowBarGeo,
      pos: [s * 0.21, 0.42, 1.66 - Math.abs(s) * 0.06],
      rot: [0.58, 0, 0]
    });
  }
  cowParts.push({ geo: new THREE.BoxGeometry(1.94, 0.08, 0.14), pos: [0, 0.18, 1.72] });
  const cowcatcherGeo = trackGeo(own, bakeStaticParts(cowParts, true));
  const cowcatcher = new THREE.Mesh(cowcatcherGeo, bossBrassMat);
  cowcatcher.castShadow = true;
  bossBody.add(cowcatcher);

  // Engineer Cab Deck & Glowing Rear Firebox Grate (-Z, vividly visible to player!)
  const cabWallGeo = trackGeo(own, new THREE.BoxGeometry(1.96, 1.05, 1.36));
  const cab = new THREE.Mesh(cabWallGeo, bossBurgundyMat);
  cab.position.set(0, 1.22, -0.78);
  cab.castShadow = true;
  bossBody.add(cab);

  const fireboxGeo = trackGeo(own, new THREE.BoxGeometry(1.24, 0.52, 0.16));
  const firebox = new THREE.Mesh(fireboxGeo, bossFireMat);
  firebox.position.set(0, 1.00, -1.44);
  bossBody.add(firebox);

  // Forged grate bars over the glowing firebox hearth
  const grateBarGeo = new THREE.BoxGeometry(0.045, 0.56, 0.05);
  const grateHGeo = new THREE.BoxGeometry(1.36, 0.065, 0.08);
  const grateParts: StaticGeoPart[] = [];
  for (let g = -3; g <= 3; g++) {
    grateParts.push({ geo: grateBarGeo, pos: [g * 0.18, 1.00, -1.53] });
  }
  grateParts.push({ geo: grateHGeo, pos: [0, 1.27, -1.52] });
  grateParts.push({ geo: grateHGeo, pos: [0, 0.73, -1.52] });
  const grateBaked = trackGeo(own, bakeStaticParts(grateParts, true));
  const fireboxGrate = new THREE.Mesh(grateBaked, bossBrassMat);
  bossBody.add(fireboxGrate);

  // Rear Boiler Pressure Valve Assembly (mounted prominently above firebox facing -Z!)
  const valveFlangeGeo = trackGeo(own, new THREE.CylinderGeometry(0.18, 0.21, 0.12, 14));
  valveFlangeGeo.rotateX(Math.PI * 0.5);
  const valveFlange = new THREE.Mesh(valveFlangeGeo, bossBrassMat);
  valveFlange.position.set(0, 1.56, -1.46);
  bossBody.add(valveFlange);

  const valveCoreGeo = trackGeo(own, new THREE.SphereGeometry(0.155, 14, 10));
  valveCoreGeo.scale(1.0, 1.0, 0.68);
  const valveCore = new THREE.Mesh(valveCoreGeo, bossValveMat);
  valveCore.position.set(0, 1.56, -1.52);
  bossBody.add(valveCore);

  const valveWheelGeo = trackGeo(
    own,
    bakeStaticParts(
      [
        { geo: new THREE.TorusGeometry(0.165, 0.018, 6, 16) },
        { geo: new THREE.BoxGeometry(0.32, 0.024, 0.022) },
        { geo: new THREE.BoxGeometry(0.024, 0.32, 0.022) }
      ],
      true
    )
  );
  const bossValveWheel = new THREE.Mesh(valveWheelGeo, bossBrassMat);
  bossValveWheel.position.set(0, 1.56, -1.58);
  bossBody.add(bossValveWheel);

  // Animated spinning target collar / inward chevrons shown during boss.aiState === 'vulnerable'
  const bossTargetCollarGeo = trackGeo(own, createBossTargetCollarGeometry());
  const bossValveTarget = new THREE.Mesh(bossTargetCollarGeo, bossTargetMat);
  bossValveTarget.position.set(0, 1.56, -1.61);
  bossValveTarget.visible = false;
  bossBody.add(bossValveTarget);

  // Side ornate brass safety rails & cylinders
  const sideRailGeo = trackGeo(own, new THREE.CylinderGeometry(0.032, 0.032, 1.65, 8));
  sideRailGeo.rotateX(Math.PI * 0.5);
  const sideCylGeo = trackGeo(own, new THREE.CylinderGeometry(0.24, 0.24, 0.86, 12));
  sideCylGeo.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(sideRailGeo, bossBrassMat);
    rail.position.set(side * 1.02, 1.82, -0.78);
    bossBody.add(rail);
    const cyl = new THREE.Mesh(sideCylGeo, bossBrassMat);
    cyl.position.set(side * 0.96, 0.72, 0.82);
    bossBody.add(cyl);
  }

  // Twin tall Victorian brass-crowned smokestacks!
  const stackShaftGeo = trackGeo(own, new THREE.CylinderGeometry(0.18, 0.22, 1.18, 14));
  const stackCrownGeo = trackGeo(own, new THREE.CylinderGeometry(0.32, 0.18, 0.26, 14));
  for (const side of [-1, 1]) {
    const stack = new THREE.Mesh(stackShaftGeo, bossIronMat);
    stack.position.set(side * 0.52, 2.02, 0.72);
    stack.castShadow = true;
    bossBody.add(stack);

    const crown = new THREE.Mesh(stackCrownGeo, bossBrassMat);
    crown.position.set(side * 0.52, 2.66, 0.72);
    bossBody.add(crown);
  }

  // 4 Large Spoked Spinning Brass Wheels + oscillating connecting rods
  const bossRearWheelGeo = trackGeo(own, createSpokedBrassWheelGeometry(0.58, 0.095, 8));
  const bossFrontWheelGeo = trackGeo(own, createSpokedBrassWheelGeometry(0.46, 0.082, 7));
  const bossWheels: THREE.Mesh[] = [];
  const wheelSpecs: Array<[number, number, number, boolean]> = [
    [-1.02, 0.58, -0.82, true],
    [1.02, 0.58, -0.82, true],
    [-0.98, 0.46, 0.94, false],
    [0.98, 0.46, 0.94, false]
  ];
  for (const [wx, wy, wz, isRear] of wheelSpecs) {
    const w = new THREE.Mesh(isRear ? bossRearWheelGeo : bossFrontWheelGeo, bossBrassMat);
    w.position.set(wx, wy, wz);
    w.castShadow = true;
    bossBody.add(w);
    bossWheels.push(w);
  }

  const rodGeo = trackGeo(own, new THREE.BoxGeometry(0.055, 0.09, 1.76));
  const bossRodL = new THREE.Mesh(rodGeo, bossIronMat);
  bossRodL.position.set(1.13, 0.52, 0.06);
  bossBody.add(bossRodL);
  const bossRodR = new THREE.Mesh(rodGeo, bossIronMat);
  bossRodR.position.set(-1.13, 0.52, 0.06);
  bossBody.add(bossRodR);

  // Baron Bullfrog! (Aristocratic plump frog wearing tall silk top hat + gold monocle + expressive arms!)
  const baronGroup = new THREE.Group();
  baronGroup.position.set(0, 1.88, -0.78);
  bossBody.add(baronGroup);

  const baronBodyGeo = trackGeo(own, new THREE.SphereGeometry(0.44, 14, 12));
  baronBodyGeo.scale(1.14, 1.05, 0.96);
  const baronTorso = new THREE.Mesh(baronBodyGeo, bossBurgundyMat);
  baronTorso.castShadow = true;
  baronGroup.add(baronTorso);

  const baronCravat = new THREE.Mesh(trackGeo(own, new THREE.ConeGeometry(0.14, 0.34, 8)), creamMat);
  baronCravat.rotation.x = Math.PI;
  baronCravat.position.set(0, 0.24, -0.34);
  baronGroup.add(baronCravat);

  // Expressive Baron arms (pivoted at shoulders so Baron dramatically raises arm on 'warning' & flails on recoil!)
  const baronSleeveGeo = trackGeo(own, new THREE.CapsuleGeometry(0.095, 0.30, 6, 10));
  const baronCuffGeo = trackGeo(own, new THREE.TorusGeometry(0.098, 0.024, 6, 12));
  baronCuffGeo.rotateX(Math.PI * 0.5);
  const baronHandGeo = trackGeo(own, new THREE.SphereGeometry(0.092, 10, 8));

  function buildBaronArm(side: 1 | -1): THREE.Group {
    const arm = new THREE.Group();
    arm.position.set(side * 0.44, 0.16, -0.08);
    const sleeve = new THREE.Mesh(baronSleeveGeo, bossBurgundyMat);
    sleeve.position.set(0, -0.18, -0.06);
    sleeve.rotation.x = 0.28;
    arm.add(sleeve);
    const cuff = new THREE.Mesh(baronCuffGeo, bossBrassMat);
    cuff.position.set(0, -0.34, -0.11);
    cuff.rotation.x = 0.28;
    arm.add(cuff);
    const hand = new THREE.Mesh(baronHandGeo, baronSkinMat);
    hand.position.set(0, -0.40, -0.13);
    arm.add(hand);
    return arm;
  }

  const baronArmL = buildBaronArm(1);
  const baronArmR = buildBaronArm(-1);
  baronGroup.add(baronArmL);
  baronGroup.add(baronArmR);

  const baronHead = new THREE.Group();
  baronHead.position.set(0, 0.52, -0.06);
  baronGroup.add(baronHead);

  const bSkull = new THREE.Mesh(trackGeo(own, new THREE.SphereGeometry(0.32, 14, 10)), baronSkinMat);
  bSkull.scale.set(1.18, 0.86, 1.02);
  bSkull.castShadow = true;
  baronHead.add(bSkull);

  // Bulging frog eyes facing back toward the player (-Z) so his snooty grin reads!
  const bEyeBallGeo = trackGeo(own, new THREE.SphereGeometry(0.105, 10, 8));
  for (const side of [-1, 1]) {
    const eb = new THREE.Mesh(bEyeBallGeo, creamMat);
    eb.position.set(side * 0.16, 0.18, -0.22);
    baronHead.add(eb);
    const pup = new THREE.Mesh(gullEyeGeo, darkEyeMat);
    pup.scale.setScalar(2.4);
    pup.position.set(side * 0.16, 0.18, -0.31);
    baronHead.add(pup);
  }
  // Gleaming Gold Monocle!
  const monocle = new THREE.Mesh(trackGeo(own, new THREE.TorusGeometry(0.115, 0.022, 8, 16)), bossBrassMat);
  monocle.position.set(0.16, 0.18, -0.30);
  baronHead.add(monocle);

  // Pompous upturned handlebar moustache
  const stacheGeo = trackGeo(own, new THREE.CapsuleGeometry(0.038, 0.18, 5, 8));
  stacheGeo.rotateZ(Math.PI * 0.42);
  for (const side of [-1, 1]) {
    const st = new THREE.Mesh(stacheGeo, creamMat);
    st.position.set(side * 0.15, -0.04, -0.32);
    st.rotation.z = side * 0.25;
    baronHead.add(st);
  }

  // Tall Silk Top Hat + Burgundy Band! (pops upward on spring during recoil & detaches on defeat!)
  const baronHat = new THREE.Group();
  baronHat.position.set(0, 0.28, -0.02);
  const hatBrim = new THREE.Mesh(trackGeo(own, new THREE.CylinderGeometry(0.42, 0.42, 0.055, 18)), bossIronMat);
  baronHat.add(hatBrim);
  const hatCrown = new THREE.Mesh(trackGeo(own, new THREE.CylinderGeometry(0.28, 0.25, 0.56, 18)), bossIronMat);
  hatCrown.position.y = 0.30;
  hatCrown.castShadow = true;
  baronHat.add(hatCrown);
  const hatBand = new THREE.Mesh(trackGeo(own, new THREE.CylinderGeometry(0.262, 0.256, 0.09, 18)), bossBurgundyMat);
  hatBand.position.y = 0.08;
  baronHat.add(hatBand);
  baronHead.add(baronHat);

  // Control Levers
  const leverGeo = trackGeo(own, new THREE.CylinderGeometry(0.024, 0.024, 0.62, 6));
  const bossLeverL = new THREE.Mesh(leverGeo, bossBrassMat);
  bossLeverL.position.set(0.46, 1.82, -1.16);
  bossBody.add(bossLeverL);
  const bossLeverR = new THREE.Mesh(leverGeo, bossBrassMat);
  bossLeverR.position.set(-0.46, 1.82, -1.16);
  bossBody.add(bossLeverR);

  // Pooled softened warm-cream locomotive steam puffs (fog: false, peak opacity <= 0.24!)
  interface SteamPuff {
    mesh: THREE.Mesh;
    uOpacity: typeof uTime;
    age: number;
    life: number;
    side: -1 | 1;
    xOff: number;
    zOff: number;
  }
  const steamPuffs: SteamPuff[] = [];
  for (let i = 0; i < BOSS_STEAM_RING_COUNT; i++) {
    const uOpacity = uniform(0.0);
    const puffMat = trackMat(
      own,
      (() => {
        const m = new THREE.MeshBasicNodeMaterial({
          transparent: true,
          depthWrite: false,
          fog: false
        });
        const radialSoft = pow(
          clamp(abs(dot(normalize(normalView), vec3(0.0, 0.0, 1.0))), 0.0, 1.0),
          float(2.2)
        );
        m.colorNode = vec3(0.98, 0.94, 0.86);
        m.opacityNode = radialSoft.mul(uOpacity);
        return m;
      })()
    );
    const m = new THREE.Mesh(steamPuffGeo, puffMat);
    m.visible = false;
    bossRoot.add(m);
    steamPuffs.push({
      mesh: m,
      uOpacity,
      age: (i / BOSS_STEAM_RING_COUNT) * 1.5,
      life: 1.5,
      side: i % 2 === 0 ? -1 : 1,
      xOff: 0,
      zOff: 0
    });
  }

  // ==========================================================================
  // 7. EXPANDING SONIC BRASS BELL SHOCKWAVE RING (POOL 1)
  //    World-meter 0.55m ground ring + 0.25m upward-fading vertical rim skirt,
  //    30% echo behind, strictly curb-clipped inside [-2.95, +2.95], peak opacity
  //    <= 0.65, NormalBlending gold-amber rim + luminous cream-white core!
  // ==========================================================================
  const bellWaveGroup = new THREE.Group();
  bellWaveGroup.name = 'SonicBellShockwave';
  bellWaveGroup.visible = false;
  root.add(bellWaveGroup);

  const bellWaveGeo = trackGeo(own, new THREE.PlaneGeometry(2.0, 2.0));
  bellWaveGeo.rotateX(-Math.PI * 0.5);
  const bellWaveMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const localR = length(positionLocal.xz);
      const worldR = localR.mul(uBellRadius);
      // World-meter ground ring width = 0.55m (half-width 0.275m)
      const d = abs(worldR.sub(uBellRadius.mul(0.96)));
      const mainRing = float(1.0).sub(smoothstep(float(0.16), float(0.275), d));
      const mainCore = float(1.0).sub(smoothstep(float(0.05), float(0.13), d));
      // Subtle echo ring behind main ring at 30%
      const dEcho = abs(worldR.sub(uBellRadius.mul(0.96).sub(0.62)));
      const echoEnable = smoothstep(float(0.65), float(1.05), uBellRadius);
      const echoRing = float(1.0)
        .sub(smoothstep(float(0.08), float(0.16), dEcho))
        .mul(0.30)
        .mul(echoEnable);
      const diskClip = smoothstep(float(1.0), float(0.97), localR);
      // Strictly clip inside road curbs so shockwave NEVER crosses onto sidewalks
      const curbClip = float(1.0).sub(smoothstep(float(2.75), float(2.95), abs(positionWorld.x)));
      const ringMask = clamp(mainRing.add(echoRing), 0.0, 1.0).mul(diskClip);
      // Bright gold-amber outer ring + luminous cream-white core
      const outerGold = vec3(1.0, 0.66, 0.08);
      const innerCream = vec3(1.22, 1.14, 0.88);
      m.colorNode = mix(outerGold, innerCream, mainCore);
      m.opacityNode = ringMask.mul(curbClip).mul(uBellOpacity);
      return m;
    })()
  );
  const bellWaveMesh = new THREE.Mesh(bellWaveGeo, bellWaveMat);
  bellWaveMesh.renderOrder = 4;
  bellWaveGroup.add(bellWaveMesh);

  // Subtle 0.25m upward-fading vertical rim skirt for strong low-angle chase readability!
  const bellSkirtGeo = trackGeo(own, new THREE.CylinderGeometry(0.96, 0.96, 0.25, 80, 1, true));
  bellSkirtGeo.translate(0, 0.125, 0);
  const bellSkirtMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide
      });
      const h = clamp(positionLocal.y.div(0.25), 0.0, 1.0);
      const vFade = pow(float(1.0).sub(h), float(1.65));
      const curbClip = float(1.0).sub(smoothstep(float(2.75), float(2.95), abs(positionWorld.x)));
      m.colorNode = mix(vec3(1.18, 1.08, 0.78), vec3(1.0, 0.68, 0.12), h);
      m.opacityNode = vFade.mul(curbClip).mul(uBellOpacity).mul(0.58);
      return m;
    })()
  );
  const bellSkirtMesh = new THREE.Mesh(bellSkirtGeo, bellSkirtMat);
  bellSkirtMesh.renderOrder = 4;
  bellWaveGroup.add(bellSkirtMesh);

  // ==========================================================================
  // 8. PERFECT BELL SHRINKING TARGET RINGS (SHARED POOL 8 — Opus #5)
  //    Shrinks radially around approaching enemies as e.perfectWindow climbs
  //    0 -> 1 and flashes crisp bright white when >= 0.80!
  // ==========================================================================
  interface PerfectRingSlot {
    mesh: THREE.Mesh;
    uProg: typeof uTime;
    uFlash: typeof uTime;
  }
  const perfectRingGeo = trackGeo(own, new THREE.PlaneGeometry(2.4, 2.4));
  const perfectRingPool: PerfectRingSlot[] = [];
  for (let i = 0; i < PERFECT_RING_POOL_SIZE; i++) {
    const uProg = uniform(0.0);
    const uFlash = uniform(0.0);
    const prMat = trackMat(
      own,
      (() => {
        const m = new THREE.MeshBasicNodeMaterial({
          transparent: true,
          depthWrite: false,
          fog: false,
          side: THREE.DoubleSide,
          blending: THREE.NormalBlending
        });
        const r = length(positionLocal.xy);
        const outerR = mix(float(1.12), float(0.42), uProg);
        const innerR = float(0.45);
        const outerBand = float(1.0).sub(smoothstep(float(0.022), float(0.068), abs(r.sub(outerR))));
        const outerCore = float(1.0).sub(smoothstep(float(0.008), float(0.028), abs(r.sub(outerR))));
        const innerBand = float(1.0)
          .sub(smoothstep(float(0.012), float(0.036), abs(r.sub(innerR))))
          .mul(0.55);
        const flashHalo = smoothstep(float(0.54), float(0.20), r).mul(uFlash).mul(0.30);
        const flashPulse = float(0.86).add(sin(uTime.mul(36.0)).mul(0.14));
        const mask = clamp(outerBand.add(innerBand).add(flashHalo), 0.0, 1.0);
        const shrinkCol = mix(vec3(1.0, 0.78, 0.22), vec3(1.18, 1.04, 0.62), outerCore);
        const whiteFlashCol = vec3(1.30, 1.30, 1.36);
        m.colorNode = mix(shrinkCol, whiteFlashCol, uFlash);
        const entryFade = smoothstep(float(0.01), float(0.12), uProg);
        m.opacityNode = mask.mul(mix(float(0.68), float(0.92).mul(flashPulse), uFlash)).mul(entryFade);
        return m;
      })()
    );
    const mesh = new THREE.Mesh(perfectRingGeo, prMat);
    mesh.visible = false;
    mesh.renderOrder = 5;
    root.add(mesh);
    perfectRingPool.push({ mesh, uProg, uFlash });
  }

  // ==========================================================================
  // 9. BARON BULLFROG FILLING BOILER STEADY-AIM LOCK RETICLE (Astra D, POOL 1)
  //    Positioned over boss.counterTargetX during recovery & vulnerable!
  //    Outer ring contracts cleanly as lockFrac = counterLockTicks/18 fills 0->1
  //    and snaps bright emerald-gold with a crisp pulse when locked!
  // ==========================================================================
  const bossLockReticleGeo = trackGeo(own, new THREE.PlaneGeometry(1.76, 1.76));
  const bossLockReticleMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending
      });
      const p = positionLocal.xy;
      const r = length(p);
      const innerR = float(0.35);
      const outerR = mix(float(0.80), float(0.35), uBossLockFrac);
      // Contracting outer steady-aim lock ring
      const outerRing = float(1.0).sub(smoothstep(float(0.018), float(0.052), abs(r.sub(outerR))));
      // Fixed inner lock diameter ring
      const innerRing = float(1.0)
        .sub(smoothstep(float(0.014), float(0.036), abs(r.sub(innerR))))
        .mul(0.48);
      // Clockwise radial fill arc along inner target circle from 12 o'clock (0 -> 1 as counterLockTicks fills 0 -> 18)
      const ang = fract(atan(p.x.negate(), p.y.add(1e-5)).div(6.2831853));
      const arcEnable = smoothstep(float(0.005), float(0.05), uBossLockFrac);
      const fillArc = float(1.0)
        .sub(smoothstep(float(0.026), float(0.062), abs(r.sub(innerR))))
        .mul(max(smoothstep(ang.mul(0.96), ang.mul(0.96).add(0.03), uBossLockFrac), uBossLocked))
        .mul(arcEnable);
      // Crisp 4 cardinal steady-aim ticks
      const tickSpan = smoothstep(float(0.20), float(0.24), r).mul(smoothstep(float(0.48), float(0.43), r));
      const tickH = float(1.0).sub(smoothstep(float(0.012), float(0.026), abs(p.y))).mul(tickSpan);
      const tickV = float(1.0).sub(smoothstep(float(0.012), float(0.026), abs(p.x))).mul(tickSpan);
      const ticks = clamp(tickH.add(tickV), 0.0, 1.0).mul(0.75);
      const lockPulse = sin(uTime.mul(18.0)).mul(0.5).add(0.5);
      const lockCenterGlow = smoothstep(float(0.38), float(0.05), r).mul(uBossLocked).mul(0.30);
      const mask = clamp(outerRing.add(innerRing).add(fillArc).add(ticks).add(lockCenterGlow), 0.0, 1.0);

      const fillingCol = mix(vec3(1.0, 0.72, 0.22), vec3(0.20, 0.94, 0.78), uBossLockFrac);
      const lockedCol = mix(vec3(0.16, 1.08, 0.62), vec3(1.22, 1.00, 0.28), lockPulse);
      m.colorNode = mix(fillingCol, lockedCol, uBossLocked);
      m.opacityNode = mask.mul(mix(float(0.78), float(0.95), uBossLocked)).mul(uBossReticleAlpha);
      return m;
    })()
  );
  const bossLockReticleMesh = new THREE.Mesh(bossLockReticleGeo, bossLockReticleMat);
  bossLockReticleMesh.name = 'BossBoilerSteadyAimReticle';
  bossLockReticleMesh.visible = false;
  bossLockReticleMesh.renderOrder = 6;
  root.add(bossLockReticleMesh);

  // Ground lane alignment bracket beneath boss.counterTargetX so destination lane reads immediately!
  const bossLockLaneGeo = trackGeo(own, new THREE.PlaneGeometry(1.14, 5.4));
  bossLockLaneGeo.rotateX(-Math.PI * 0.5);
  const bossLockLaneMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const lx = positionLocal.x;
      const lz = positionLocal.z;
      const uX = abs(lx).div(0.57);
      const endFade = smoothstep(float(2.7), float(1.6), abs(lz));
      const sideFade = float(1.0).sub(smoothstep(float(0.84), float(1.0), uX));
      const rails = smoothstep(float(0.72), float(0.86), uX).mul(sideFade);
      const chev = fract(lz.mul(-0.65).add(abs(lx).mul(0.65)).add(uTime.mul(2.8)));
      const chevMask = smoothstep(float(0.20), float(0.36), chev)
        .mul(smoothstep(float(0.66), float(0.50), chev))
        .mul(smoothstep(float(0.76), float(0.56), uX));
      const lockPulse = sin(uTime.mul(16.0)).mul(0.5).add(0.5);
      const fillCol = mix(vec3(1.0, 0.74, 0.24), vec3(0.20, 0.92, 0.78), uBossLockFrac);
      const lockCol = mix(vec3(0.18, 1.04, 0.62), vec3(1.18, 0.96, 0.28), lockPulse);
      const mask = clamp(rails.mul(0.78).add(chevMask.mul(0.62)).add(sideFade.mul(0.14)), 0.0, 1.0).mul(endFade);
      m.colorNode = mix(fillCol, lockCol, uBossLocked);
      m.opacityNode = mask.mul(mix(float(0.36), float(0.62), uBossLocked)).mul(uBossReticleAlpha);
      return m;
    })()
  );
  const bossLockLaneMesh = new THREE.Mesh(bossLockLaneGeo, bossLockLaneMat);
  bossLockLaneMesh.name = 'BossBoilerLockLaneMarker';
  bossLockLaneMesh.visible = false;
  bossLockLaneMesh.renderOrder = 3;
  root.add(bossLockLaneMesh);

  // ==========================================================================
  // 10. LAUNCHED BOWLING ENEMY TRAIL ENERGY CONES (POOL 4)
  //     Dynamic luminous wake trailing behind Perfect Bell / Deflected projectiles!
  // ==========================================================================
  const launchTrailGeo = trackGeo(own, new THREE.CylinderGeometry(0.12, 0.44, 1.9, 12, 1, true));
  launchTrailGeo.rotateX(Math.PI * 0.5);
  launchTrailGeo.translate(0, 0, -0.95);
  const launchTrailMat = trackMat(
    own,
    (() => {
      const m = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending
      });
      const vUv = uv();
      // vUv.y = 1 near enemy front, 0 at trailing wake end
      const streak = sin(vUv.x.mul(37.699).add(uTime.mul(18.0))).mul(0.25).add(0.75);
      const pulse = sin(vUv.y.mul(14.0).sub(uTime.mul(26.0))).mul(0.22).add(0.78);
      const fadeTail = smoothstep(float(0.0), float(0.82), vUv.y).mul(smoothstep(float(1.0), float(0.88), vUv.y));
      m.colorNode = mix(vec3(1.0, 0.72, 0.16), vec3(1.24, 1.18, 0.88), vUv.y);
      m.opacityNode = fadeTail.mul(streak).mul(pulse).mul(0.64);
      return m;
    })()
  );
  const launchTrailPool: THREE.Mesh[] = [];
  for (let i = 0; i < LAUNCH_TRAIL_POOL_SIZE; i++) {
    const m = new THREE.Mesh(launchTrailGeo, launchTrailMat);
    m.visible = false;
    m.renderOrder = 4;
    root.add(m);
    launchTrailPool.push(m);
  }

  // Distance shadow culling helper (disables enemy castShadow beyond 36m!)
  function syncSlotShadows(
    slot: { shadowCasters: THREE.Mesh[]; shadowsEnabled: boolean },
    wantShadow: boolean
  ): void {
    if (slot.shadowsEnabled === wantShadow) return;
    slot.shadowsEnabled = wantShadow;
    for (let k = 0; k < slot.shadowCasters.length; k++) {
      slot.shadowCasters[k].castShadow = wantShadow;
    }
  }

  // Helper to apply common enemy stun/defeat envelope cleanly
  // Gates ! badge strictly on true e.aiPhase === 'telegraph' AND within 0 < dz <= 28m!
  function applyEnemyStatePose(
    body: THREE.Object3D,
    excl: THREE.Group,
    stun: THREE.Group,
    enemy: EnemyItem,
    elapsed: number,
    dz: number,
    baseHeightOffset = 0,
    baseScale = 1
  ): boolean {
    if (enemy.state === 'telegraph') {
      if (enemy.aiPhase === 'telegraph' && dz > 0 && dz <= 28.0) {
        const p = clampJS(enemy.telegraphProgress, 0, 1);
        const pop = 0.85 + 0.35 * Math.abs(Math.sin(elapsed * 16.0 + enemy.id));
        excl.visible = true;
        excl.scale.setScalar(pop * (0.85 + p * 0.35));
      } else {
        excl.visible = false;
      }
      stun.visible = false;
      return false;
    }
    if (enemy.state === 'stunned') {
      excl.visible = false;
      stun.visible = true;
      stun.rotation.y = elapsed * 6.5 + enemy.id;
      return false;
    }
    if (enemy.state === 'defeated') {
      excl.visible = false;
      stun.visible = false;
      const t = clampJS(enemy.stateAge / 0.55, 0, 1);
      const pop = Math.max(0.001, 1.0 - t * t) * baseScale;
      const arc = Math.sin(t * Math.PI) * 1.15;
      body.position.y = baseHeightOffset + arc;
      body.rotation.x = t * 9.5;
      body.rotation.z = t * 7.2 * (enemy.seed % 2 === 0 ? 1 : -1);
      body.scale.setScalar(pop);
      return true;
    }
    excl.visible = false;
    stun.visible = false;
    return false;
  }

  // Helper to animate Baron Bullfrog & Steam-Cart Express across all 3 phases & AI states
  function syncBoss(boss: BossState, elapsed: number, dt: number): void {
    const showBoss = boss.active || (boss.defeated && boss.defeatAge < 3.2);
    bossRoot.visible = showBoss;
    uBossHitFlash.value = clampJS(boss.hitFlash, 0, 1);

    const isWarning = boss.active && !boss.defeated && boss.aiState === 'warning';
    const isSteamSweepAttack =
      boss.active &&
      !boss.defeated &&
      boss.aiState === 'attack' &&
      boss.attackKind === 'steam_sweep';
    const isRecovery = boss.active && !boss.defeated && boss.aiState === 'recovery';
    const isVulnerable = boss.active && !boss.defeated && boss.aiState === 'vulnerable';
    const isStagger = boss.active && !boss.defeated && boss.aiState === 'stagger';
    const isEntrance = boss.active && !boss.defeated && boss.aiState === 'entrance';

    // Astra D: Steady-Aim Boiler Lock Reticle over destination lane (boss.counterTargetX)
    // throughout BOTH recovery AND vulnerable states!
    const showLockReticle = isRecovery || isVulnerable;
    const lockReq = boss.counterLockRequired ?? 18;
    const lockFrac = showLockReticle ? clampJS((boss.counterLockTicks ?? 0) / Math.max(1, lockReq), 0, 1) : 0;
    const isLocked = showLockReticle && lockFrac >= 1.0;

    if (isLocked && !prevBossLocked) {
      bossLockSnapAge = 0;
    } else if (isLocked) {
      bossLockSnapAge = Math.min(2.0, bossLockSnapAge + clampJS(dt, 0, 0.05));
    } else {
      bossLockSnapAge = 10.0;
    }
    prevBossLocked = isLocked;

    uBossVulnerable.value = isVulnerable ? 1.0 : isRecovery ? 0.35 + lockFrac * 0.45 : 0.0;
    uBossLockFrac.value = lockFrac;
    uBossLocked.value = isLocked ? 1.0 : 0.0;
    uBossReticleAlpha.value = showLockReticle ? (isVulnerable ? 1.0 : 0.86) : 0.0;
    bossValveTarget.visible = isVulnerable;

    if (showLockReticle) {
      const targetX = boss.counterTargetX ?? boss.x;
      const targetGroundY = groundY(targetX);
      const snapPop =
        isLocked && bossLockSnapAge < 0.45
          ? 1.0 + 0.20 * Math.exp(-bossLockSnapAge * 7.5) * Math.sin(bossLockSnapAge * 26.0)
          : isLocked
            ? 1.0 + 0.06 * Math.sin(elapsed * 16.0)
            : 1.0;
      bossLockReticleMesh.visible = true;
      bossLockReticleMesh.position.set(targetX, targetGroundY + 1.54, boss.z - 1.72);
      bossLockReticleMesh.scale.setScalar(snapPop);

      bossLockLaneMesh.visible = true;
      bossLockLaneMesh.position.set(targetX, targetGroundY + 0.030, boss.z - 4.3);
      bossLockLaneMesh.rotation.set(0, 0, roadSlopeZ(targetX));
    } else {
      bossLockReticleMesh.visible = false;
      bossLockLaneMesh.visible = false;
    }

    // Pooled glowing road lane warning strips during boss.aiState === 'warning'
    // (and held active through Phase 3 'steam_sweep' so the hot steam zone stays clearly readable!)
    let attackDirX = 0;
    if ((isWarning || isSteamSweepAttack) && boss.warningLanes.length > 0) {
      const avgWarnX = resolveWarningLanes(boss.warningLanes, bossWarnMask);
      attackDirX = clampJS(avgWarnX - boss.x, -1.6, 1.6);
      const warnFade = isSteamSweepAttack ? 1.0 : clampJS(boss.stateAge / 0.14, 0, 1);
      uBossWarnOpacity.value = (isSteamSweepAttack ? 0.56 : 0.52) * warnFade;
      const stripZ = boss.z - 8.2;
      for (let li = 0; li < 3; li++) {
        const strip = bossWarnStrips[li];
        if (bossWarnMask[li]) {
          const lx = BOSS_WARNING_LANE_XS[li];
          strip.visible = true;
          strip.position.set(lx, groundY(lx) + 0.024, stripZ);
          strip.rotation.set(0, 0, roadSlopeZ(lx));
        } else {
          strip.visible = false;
        }
      }
    } else {
      uBossWarnOpacity.value = 0.0;
      for (let li = 0; li < 3; li++) bossWarnStrips[li].visible = false;
    }

    if (!showBoss) {
      for (let i = 0; i < steamPuffs.length; i++) {
        steamPuffs[i].mesh.visible = false;
        steamPuffs[i].uOpacity.value = 0;
      }
      return;
    }

    const by = groundY(boss.x);
    bossRoot.position.set(boss.x, by, boss.z);
    const bank = clampJS(-boss.vx * 0.04, -0.14, 0.14);

    if (!boss.defeated) {
      // Physical hit recoil driven by boss.recoilPulse (0..0.45s):
      // snappy squash (1.12, 0.86, 1.12), +0.25m kick, and spring-popping top hat!
      const recoilN = clampJS(boss.recoilPulse / 0.45, 0, 1);
      const recoilAge = 1.0 - recoilN;
      const recoilPeak = recoilN > 0 ? Math.pow(recoilN, 0.65) : 0;
      const recoilBounce = recoilN > 0 ? Math.sin(recoilAge * Math.PI * 2.4) * recoilN * 0.035 : 0;

      const chug = Math.sin(boss.wheelAngle * 2.0) * 0.032;
      const kickZ = 0.25 * recoilPeak;
      const recoilPitch = -0.11 * recoilPeak;
      const warnBlend = isWarning ? clampJS(boss.stateAge / 0.22, 0, 1) : 0;
      const warnTiltZ = -attackDirX * (boss.attackKind === 'swerve' ? 0.11 : 0.075) * warnBlend;
      const staggerWobble = isStagger ? Math.sin(elapsed * 20.0) * 0.08 : 0;

      bossBody.position.set(0, chug, kickZ);
      bossBody.rotation.set(recoilPitch, 0, bank + warnTiltZ + staggerWobble);
      bossBody.scale.set(
        1.0 + 0.12 * recoilPeak - recoilBounce,
        1.0 - 0.14 * recoilPeak + recoilBounce * 1.2,
        1.0 + 0.12 * recoilPeak - recoilBounce
      );
      bossShadow.visible = true;

      // Spin all 4 spoked brass wheels & oscillate piston connecting rods
      for (let wi = 0; wi < bossWheels.length; wi++) {
        bossWheels[wi].rotation.x = boss.wheelAngle;
      }
      const rodY = 0.52 + Math.sin(boss.wheelAngle) * 0.16;
      const rodZ = 0.06 + Math.cos(boss.wheelAngle) * 0.16;
      bossRodL.position.set(1.13, rodY, rodZ);
      bossRodR.position.set(-1.13, 0.52 - Math.sin(boss.wheelAngle) * 0.16, 0.06 - Math.cos(boss.wheelAngle) * 0.16);

      // Rear boiler pressure valve & spinning target collar during 'vulnerable'
      bossValveWheel.rotation.z = isVulnerable ? -elapsed * (isLocked ? 15.0 : 9.5) : elapsed * 0.9;
      if (isVulnerable) {
        bossValveTarget.rotation.z = elapsed * (isLocked ? 6.5 : 3.8);
        bossValveTarget.scale.setScalar((isLocked ? 1.08 : 0.94) + Math.sin(elapsed * (isLocked ? 20.0 : 14.0)) * 0.12);
      }

      // Baron Bullfrog expressive acting (warning dramatic wind-up, vulnerable panic, recoil shock!)
      const leanBackX = isWarning ? -0.26 * warnBlend : isVulnerable ? 0.14 : Math.sin(elapsed * 4.2) * 0.07;
      const headYaw = isWarning ? clampJS(attackDirX * 0.22, -0.35, 0.35) : Math.sin(elapsed * 2.5) * 0.22;
      baronGroup.position.set(0, 1.88 + chug * 1.4 + (isWarning ? 0.05 * warnBlend : 0), -0.78);
      baronGroup.rotation.set(leanBackX - 0.18 * recoilPeak, headYaw, -bank * 1.4 + staggerWobble * 1.4);

      // Baron arms: raise dramatically during warning/entrance, fling up on hit recoil!
      if (recoilN > 0.02 || isStagger) {
        const flail = Math.sin(elapsed * 24.0) * 0.28;
        baronArmL.rotation.set(-2.25 + flail, 0, 0.55);
        baronArmR.rotation.set(-2.25 - flail, 0, -0.55);
      } else if (isWarning) {
        const raiseSide = attackDirX >= 0 ? 1 : -1;
        const pump = Math.sin(elapsed * 12.0) * 0.18;
        if (raiseSide > 0) {
          baronArmL.rotation.set(-2.35 * warnBlend + pump, 0, 0.38 * warnBlend);
          baronArmR.rotation.set(-0.55 * warnBlend, 0, -0.22 * warnBlend);
        } else {
          baronArmR.rotation.set(-2.35 * warnBlend + pump, 0, -0.38 * warnBlend);
          baronArmL.rotation.set(-0.55 * warnBlend, 0, 0.22 * warnBlend);
        }
      } else if (isEntrance) {
        const wave = Math.sin(elapsed * 9.0) * 0.35;
        baronArmL.rotation.set(-2.15 + wave, 0, 0.42);
        baronArmR.rotation.set(-2.15 - wave, 0, -0.42);
      } else if (isVulnerable) {
        const frantic = Math.sin(elapsed * 18.0) * 0.36;
        baronArmL.rotation.set(-1.35 + frantic, 0, 0.28);
        baronArmR.rotation.set(-1.35 - frantic, 0, -0.28);
      } else {
        const lSwing = Math.sin(elapsed * 5.2) * 0.32;
        baronArmL.rotation.set(-0.35 + lSwing, 0, 0.12);
        baronArmR.rotation.set(-0.35 - lSwing, 0, -0.12);
      }

      // Baron silk top hat popping upward on a spring during recoil!
      const hatPopY =
        recoilN > 0
          ? 0.18 * recoilN + Math.sin(clampJS(recoilAge * 1.15, 0, 1) * Math.PI) * 0.44
          : isWarning
            ? Math.abs(Math.sin(elapsed * 12.0)) * 0.045 * warnBlend
            : 0;
      const hatPopRotX = -0.26 * recoilN;
      const hatPopRotZ =
        recoilN > 0
          ? Math.sin(recoilAge * 15.0) * 0.34 * recoilN
          : Math.sin(elapsed * 6.0) * 0.05;
      baronHat.position.set(0, 0.28 + hatPopY, -0.02);
      baronHat.rotation.set(hatPopRotX, 0, hatPopRotZ);

      bossLeverL.rotation.x = Math.sin(elapsed * 5.2) * 0.35;
      bossLeverR.rotation.x = -Math.sin(elapsed * 5.2) * 0.35;
    } else {
      // Dramatic comedic steam-burst defeat collapse!
      const dtDef = boss.defeatAge;
      const collapse = clampJS(dtDef / 1.1, 0, 1);
      const fadeScale = dtDef > 2.0 ? Math.max(0.001, 1.0 - (dtDef - 2.0) / 1.2) : 1.0;
      bossBody.position.set(
        0,
        Math.max(-0.42, -0.35 * collapse) + Math.abs(Math.sin(dtDef * 16)) * 0.08 * (1 - collapse),
        0
      );
      bossBody.rotation.set(0.16 * collapse, 0.22 * collapse, 0.34 * collapse);
      bossBody.scale.setScalar(fadeScale);
      bossShadow.visible = fadeScale > 0.25;
      baronArmL.rotation.set(-2.3 * collapse, 0, 0.65 * collapse);
      baronArmR.rotation.set(-2.3 * collapse, 0, -0.65 * collapse);
      baronHat.position.set(
        0.35 * collapse,
        0.28 + Math.sin(Math.min(1, collapse * 1.3) * Math.PI) * 1.35,
        -0.25 * collapse
      );
      baronHat.rotation.set(collapse * 3.8, 0, collapse * 5.2);
    }

    // Advance pooled soft warm-cream steam puffs above twin brass smokestacks (opacity <= 0.24!)
    const safeDt = clampJS(dt, 0, 0.05);
    const speedMul = boss.defeated
      ? 1.75
      : isVulnerable
        ? 1.45
        : 1.0 + clampJS(boss.steamPulse, 0, 1) * 0.55;
    for (let i = 0; i < steamPuffs.length; i++) {
      const sp = steamPuffs[i];
      sp.age += safeDt * speedMul;
      if (sp.age >= sp.life) {
        sp.age -= sp.life;
        sp.xOff = Math.sin(elapsed * 7.3 + i * 2.1) * 0.08;
        sp.zOff = Math.cos(elapsed * 5.1 + i * 1.7) * 0.08;
      }
      const u = sp.age / sp.life;
      const fadeIn = clampJS(u / 0.18, 0, 1);
      const fadeOut = 1.0 - clampJS((u - 0.18) / 0.82, 0, 1);
      // Strictly <= 0.24 gentle warm-cream mist
      sp.uOpacity.value = 0.22 * fadeIn * fadeOut * fadeOut;
      sp.mesh.visible = sp.uOpacity.value > 0.006;
      sp.mesh.position.set(
        sp.side * 0.52 + sp.xOff + u * sp.side * 0.36 + Math.sin(elapsed * 2.4 + i * 1.9) * 0.08 * u,
        2.86 + u * 2.25,
        0.72 + sp.zOff - u * 1.65
      );
      const sc = 0.58 + u * 1.65;
      sp.mesh.scale.set(sc * 1.12, sc * 0.78, sc);
      sp.mesh.rotation.set(u * 0.4, i + elapsed * 0.5, sp.side * u * 0.25);
    }
  }

  // ==========================================================================
  // ZERO-ALLOCATION PER-FRAME SYNC
  // ==========================================================================
  function sync(snapshot: GameSnapshot, dt: number): void {
    const elapsed = snapshot.elapsed;
    const bikeZ = snapshot.kinematics.z;
    uTime.value = elapsed;

    let catIdx = 0;
    let gullIdx = 0;
    let scooterIdx = 0;
    let cheeseIdx = 0;
    let dogIdx = 0;
    let perfectRingIdx = 0;
    let launchTrailIdx = 0;

    const enemies = snapshot.enemies;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      const ry = groundY(e.x);
      const slopeZ = roadSlopeZ(e.x);
      const dz = e.z - bikeZ;
      const nearShadow = dz <= 36.0 && e.state !== 'defeated';
      const isLaunched = Boolean(e.launched) && e.state !== 'defeated';

      // Opus #5: Pooled Perfect Bell Shrinking Target Ring around approaching enemies (0 < dz <= 22m)
      if (
        !isLaunched &&
        e.state !== 'defeated' &&
        e.state !== 'stunned' &&
        e.perfectWindow !== undefined &&
        e.perfectWindow > 0.01 &&
        dz > 0 &&
        dz <= 22.0 &&
        perfectRingIdx < PERFECT_RING_POOL_SIZE
      ) {
        const pr = perfectRingPool[perfectRingIdx++];
        const pw = clampJS(e.perfectWindow, 0, 1);
        const centerYOff =
          e.kind === 'gull'
            ? 0.06
            : e.kind === 'scooter'
              ? 0.62
              : e.kind === 'cheese'
                ? 0.44 * (e.reinforced ? 1.32 : 1.0)
                : e.kind === 'dog'
                  ? 0.40
                  : 0.36;
        pr.mesh.visible = true;
        pr.mesh.position.set(e.x, ry + e.y + centerYOff, e.z - 0.16);
        pr.uProg.value = pw;
        pr.uFlash.value = pw >= 0.80 ? 1.0 : 0.0;
      }

      // Pooled Launch Trail Energy Cone trailing behind Perfect Bell / Deflected bowling projectiles!
      if (isLaunched && launchTrailIdx < LAUNCH_TRAIL_POOL_SIZE) {
        const trail = launchTrailPool[launchTrailIdx++];
        const centerYOff =
          e.kind === 'gull'
            ? 0.08
            : e.kind === 'scooter'
              ? 0.56
              : e.kind === 'cheese'
                ? 0.44 * (e.reinforced ? 1.32 : 1.0) + 0.12
                : 0.42;
        trail.visible = true;
        trail.position.set(e.x, ry + e.y + centerYOff, e.z);
        trail.rotation.set(0, 0, elapsed * 14.0 + e.id);
        const trScale = e.kind === 'cheese' && e.reinforced ? 1.30 : 1.0;
        trail.scale.set(trScale, trScale, trScale * (0.92 + 0.16 * Math.sin(elapsed * 26.0 + e.id)));
      }

      // ----- STREET CAT -----
      if (e.kind === 'cat') {
        if (catIdx >= CAT_POOL_SIZE) continue;
        const slot = catPool[catIdx++];
        slot.root.visible = true;
        slot.root.position.set(e.x, ry + e.y, e.z);
        slot.root.rotation.set(0, e.yaw, slopeZ);
        slot.shadow.position.set(0, -e.y + 0.014, 0);
        slot.shadow.visible = e.state !== 'defeated';
        syncSlotShadows(slot, nearShadow);

        const isTux = Math.floor(hashInt(e.seed | 0) * 2) === 0;
        const bodyMat = isTux ? catTuxBodyMat : catGingerBodyMat;
        const furMat = isTux ? catTuxMat : catGingerMat;
        const stripeMat = isTux ? catStripeDarkMat : catStripeMahoganyMat;
        if (slot.torsoMesh.material !== bodyMat) slot.torsoMesh.material = bodyMat;
        for (let m = 0; m < slot.furMeshes.length; m++) {
          if (slot.furMeshes[m].material !== furMat) slot.furMeshes[m].material = furMat;
        }
        for (let m = 0; m < slot.stripeMeshes.length; m++) {
          if (slot.stripeMeshes[m].material !== stripeMat) slot.stripeMeshes[m].material = stripeMat;
        }

        // Directional ground paw-print trail indicator pointing toward targetX during true 'telegraph'
        const spanX = e.targetX - e.x;
        const isCatTelegraph = e.state === 'telegraph' && e.aiPhase === 'telegraph';
        if (isCatTelegraph && Math.abs(spanX) > 0.22) {
          const midX = (e.x + e.targetX) * 0.5;
          slot.pawTrail.visible = true;
          slot.pawTrail.position.set(midX, groundY(midX) + 0.022, e.z);
          slot.pawTrail.scale.set(Math.max(0.65, Math.abs(spanX)), 1, 1);
          slot.pawTrail.rotation.set(0, spanX >= 0 ? 0 : Math.PI, roadSlopeZ(midX));
        } else {
          slot.pawTrail.visible = false;
        }

        const handledDefeat = applyEnemyStatePose(slot.body, slot.excl, slot.stun, e, elapsed, dz);
        if (!handledDefeat) {
          slot.body.scale.set(1, 1, 1);
          slot.body.rotation.set(0, 0, 0);
          slot.body.position.set(0, 0, 0);

          if (isLaunched) {
            slot.excl.visible = false;
            slot.stun.visible = false;
            slot.pawTrail.visible = false;
            slot.body.position.set(0, 0.24 + Math.abs(Math.sin(elapsed * 22.0 + e.id)) * 0.08, 0);
            slot.body.rotation.set(elapsed * 24.0, 0, Math.sin(elapsed * 18.0 + e.id) * 0.45);
          } else if (isCatTelegraph) {
            const shake = Math.sin(elapsed * 28 + e.id) * 0.04;
            slot.body.scale.set(1.10, 0.76, 1.06);
            slot.body.position.set(shake, -0.02, 0);
            slot.head.rotation.set(0.22, shake * 2.0, 0);
            slot.tailBase.rotation.set(0.08, Math.sin(elapsed * 16 + e.id) * 0.25, Math.sin(elapsed * 18 + e.id) * 0.22);
            for (let li = 0; li < 4; li++) slot.legs[li].rotation.x = 0.28;
          } else if (e.state === 'telegraph') {
            // Calm watchful street cat wait during distant 'approach'
            slot.head.rotation.set(0.04, Math.sin(elapsed * 2.5 + e.id) * 0.14, 0);
            slot.tailBase.rotation.set(0.0, Math.sin(elapsed * 4.5 + e.id) * 0.16, 0);
            for (let li = 0; li < 4; li++) slot.legs[li].rotation.x = 0;
          } else if (e.state === 'active') {
            const stride = Math.sin(elapsed * 18 + e.animPhase);
            slot.body.position.set(0, Math.abs(stride) * 0.08, 0);
            slot.body.scale.set(0.94, 0.96, 1.18);
            slot.head.rotation.set(-0.08, 0, 0);
            slot.tailBase.rotation.set(-0.28, Math.sin(elapsed * 10 + e.id) * 0.20, Math.sin(elapsed * 12) * 0.16);
            slot.legs[0].rotation.x = stride * 0.85;
            slot.legs[1].rotation.x = stride * 0.85;
            slot.legs[2].rotation.x = -stride * 0.85;
            slot.legs[3].rotation.x = -stride * 0.85;
          } else {
            // Bell-stunned: scamper briskly to safety if retreating, else dizzy sway
            const retreating = Math.abs(e.vx) > 0.35;
            if (retreating) {
              const scamper = Math.sin(elapsed * 22 + e.id);
              slot.body.position.set(0, Math.abs(scamper) * 0.06, 0);
              slot.body.scale.set(0.96, 1.04, 1.08);
              slot.head.rotation.set(-0.06, 0, 0);
              slot.tailBase.rotation.set(0.18, 0, scamper * 0.22);
              slot.legs[0].rotation.x = scamper * 0.78;
              slot.legs[1].rotation.x = scamper * 0.78;
              slot.legs[2].rotation.x = -scamper * 0.78;
              slot.legs[3].rotation.x = -scamper * 0.78;
            } else {
              const sway = Math.sin(elapsed * 6.5 + e.id);
              slot.body.rotation.z = sway * 0.16;
              slot.body.scale.set(1.04, 0.86, 1.02);
              slot.head.rotation.set(0.18, sway * 0.45, sway * 0.25);
              slot.tailBase.rotation.set(-0.20, 0, sway * 0.42);
              for (let li = 0; li < 4; li++) slot.legs[li].rotation.x = 0;
            }
          }
        }
        continue;
      }

      // ----- SWOOPING GULL -----
      if (e.kind === 'gull') {
        if (gullIdx >= GULL_POOL_SIZE) continue;
        const slot = gullPool[gullIdx++];
        slot.root.visible = true;
        slot.root.position.set(e.x, ry + e.y, e.z);
        slot.root.rotation.set(0, e.yaw, 0);
        syncSlotShadows(slot, nearShadow);

        const ty = groundY(e.targetX);
        // Gate gull target reticle strictly on true locked telegraph / committed dive (never distant approach!)
        const showWarn =
          e.state !== 'defeated' &&
          e.state !== 'stunned' &&
          (e.aiPhase === 'telegraph' || e.aiPhase === 'committed');
        slot.reticle.visible = showWarn;
        slot.shadow.visible = e.state !== 'defeated';
        slot.shadow.position.set(e.x, ry + 0.015, e.z);
        const shScale = clampJS(1.05 - e.y * 0.12, 0.35, 1.05);
        slot.shadow.scale.set(0.95 * shScale, 1, 0.72 * shScale);

        if (showWarn) {
          slot.reticle.position.set(e.targetX, ty + 0.024, e.z);
          slot.reticle.rotation.set(0, elapsed * 1.4 + e.id, roadSlopeZ(e.targetX));
          const retScale = e.state === 'telegraph' ? 1.18 - e.telegraphProgress * 0.34 : 0.88;
          slot.reticle.scale.setScalar(retScale);
        }

        const handledDefeat = applyEnemyStatePose(slot.body, slot.excl, slot.stun, e, elapsed, dz);
        if (!handledDefeat) {
          slot.body.scale.setScalar(1);
          slot.body.position.set(0, 0, 0);
          if (isLaunched) {
            slot.excl.visible = false;
            slot.stun.visible = false;
            slot.reticle.visible = false;
            slot.body.rotation.set(elapsed * 22.0, 0, elapsed * 12.0);
            slot.leftWing.rotation.set(0, 0, 0.45);
            slot.rightWing.rotation.set(0, 0, -0.45);
          } else if (e.state === 'telegraph') {
            const flap = Math.sin(elapsed * 22 + e.animPhase) * 0.78;
            slot.body.rotation.set(0.28, 0, Math.sin(elapsed * 6 + e.id) * 0.1);
            slot.leftWing.rotation.set(0, 0, 0.12 + flap);
            slot.rightWing.rotation.set(0, 0, -0.12 - flap);
          } else if (e.state === 'active') {
            const bank = clampJS(-e.vx * 0.18, -0.65, 0.65);
            const flap = Math.sin(elapsed * 14 + e.animPhase) * 0.34;
            slot.body.rotation.set(0.42, 0, bank);
            slot.leftWing.rotation.set(-0.18, 0, 0.38 + flap);
            slot.rightWing.rotation.set(-0.18, 0, -0.38 - flap);
          } else {
            const flop = Math.sin(elapsed * 16 + e.id) * 0.72;
            slot.body.rotation.set(0.1, Math.sin(elapsed * 5 + e.id) * 0.4, Math.cos(elapsed * 7) * 0.32);
            slot.leftWing.rotation.set(0, 0, -0.3 + flop);
            slot.rightWing.rotation.set(0, 0, 0.3 - flop);
          }
        }
        continue;
      }

      // ----- RIVAL VESPA TOAD -----
      if (e.kind === 'scooter') {
        if (scooterIdx >= SCOOTER_POOL_SIZE) continue;
        const slot = scooterPool[scooterIdx++];
        slot.root.visible = true;
        slot.root.position.set(e.x, ry + e.y, e.z);
        slot.root.rotation.set(0, e.yaw, slopeZ);
        slot.shadow.visible = e.state !== 'defeated';
        syncSlotShadows(slot, nearShadow);

        const shellMat = Math.floor(hashInt(e.seed | 0) * 2) === 0 ? scooterCoralMat : scooterOchreMat;
        if (slot.shellMesh.material !== shellMat) slot.shellMesh.material = shellMat;

        const blinkOn = Math.sin(elapsed * 15.0) > -0.15;
        const headingZSign = Math.cos(e.yaw) >= 0 ? 1 : -1;
        const localSig = e.signalDir * headingZSign;
        const signalActive =
          e.state !== 'defeated' &&
          e.state !== 'stunned' &&
          (e.aiPhase === 'telegraph' || e.aiPhase === 'committed');
        const lMat = localSig === 1 && blinkOn && signalActive ? signalOnMat : signalOffMat;
        const rMat = localSig === -1 && blinkOn && signalActive ? signalOnMat : signalOffMat;
        for (let k = 0; k < 2; k++) {
          if (slot.sigLeftMeshes[k].material !== lMat) slot.sigLeftMeshes[k].material = lMat;
          if (slot.sigRightMeshes[k].material !== rMat) slot.sigRightMeshes[k].material = rMat;
        }

        const wheelSpin = e.z / 0.18 + e.animPhase;
        slot.wheelF.rotation.x = wheelSpin;
        slot.wheelR.rotation.x = wheelSpin;

        const handledDefeat = applyEnemyStatePose(slot.body, slot.excl, slot.stun, e, elapsed, dz);
        if (!handledDefeat) {
          slot.body.scale.setScalar(1);
          slot.body.position.set(0, 0, 0);
          if (isLaunched) {
            slot.excl.visible = false;
            slot.stun.visible = false;
            slot.body.position.y = 0.22 + Math.abs(Math.sin(elapsed * 20.0 + e.id)) * 0.08;
            slot.body.rotation.set(elapsed * 20.0, elapsed * 8.0, Math.sin(elapsed * 16.0) * 0.35);
          } else if (e.state === 'telegraph' && e.aiPhase === 'telegraph') {
            slot.body.rotation.set(0, 0, Math.sin(elapsed * 22 + e.id) * 0.08);
            slot.body.position.y = Math.abs(Math.sin(elapsed * 14)) * 0.05;
          } else if (e.state === 'telegraph') {
            slot.body.rotation.set(0, 0, 0);
          } else if (e.state === 'active') {
            const lean = clampJS(-e.vx * 0.14, -0.34, 0.34);
            slot.body.rotation.set(0, 0, lean);
          } else {
            slot.body.rotation.set(
              Math.sin(elapsed * 9) * 0.12,
              Math.sin(elapsed * 8) * 0.32,
              Math.sin(elapsed * 12) * 0.24
            );
          }
        }
        continue;
      }

      // ----- ROLLING CHEESE WHEEL (Standard Gouda vs Phase 3 Reinforced Giant Brass-Banded!) -----
      if (e.kind === 'cheese') {
        if (cheeseIdx >= CHEESE_POOL_SIZE) continue;
        const slot = cheesePool[cheeseIdx++];
        const isReinf = Boolean(e.reinforced);
        const sc = isReinf ? 1.32 : 1.0;
        const wheelR = 0.42 * sc;

        slot.root.visible = true;
        slot.root.position.set(e.x, ry + e.y, e.z);
        slot.root.rotation.set(0, e.yaw, slopeZ);
        slot.reinforceMesh.visible = isReinf;
        slot.shadow.visible = e.state !== 'defeated';
        syncSlotShadows(slot, nearShadow);
        slot.shadow.scale.set(0.76 * sc, 1, 1.05 * sc);
        slot.excl.position.y = 1.06 * sc;
        slot.stun.position.y = 0.96 * sc;

        const handledDefeat = applyEnemyStatePose(slot.spinner, slot.excl, slot.stun, e, elapsed, dz, wheelR, sc);
        if (!handledDefeat) {
          slot.spinner.scale.setScalar(sc);
          if (isLaunched || (isReinf && e.vz > 4.0)) {
            // Launched bowling cheese wheel / Bell-reflected Phase 3 Reinforced Cheese rocketing forward!
            slot.excl.visible = false;
            slot.stun.visible = false;
            const pulseSc = sc * (1.03 + 0.05 * Math.sin(elapsed * 28.0 + e.id));
            slot.spinner.scale.setScalar(pulseSc);
            slot.spinner.position.set(0, wheelR + 0.14 + Math.abs(Math.sin(elapsed * 22.0)) * 0.06, 0);
            slot.spinner.rotation.set(elapsed * 26.0, 0, Math.sin(elapsed * 18.0 + e.id) * 0.12);
          } else if (e.state === 'telegraph' && e.aiPhase === 'telegraph') {
            slot.spinner.position.set(0, wheelR, 0);
            slot.spinner.rotation.set(0, Math.sin(elapsed * 24) * 0.12, Math.sin(elapsed * 18) * 0.14);
          } else if (e.state === 'telegraph') {
            slot.spinner.position.set(0, wheelR, 0);
            slot.spinner.rotation.set(0, 0, 0);
          } else if (e.state === 'active') {
            const roll = e.animPhase * 4.5 + e.z / wheelR;
            const bounce = Math.abs(Math.sin(roll * 2.0)) * 0.035 * sc;
            slot.spinner.position.set(0, wheelR + bounce, 0);
            slot.spinner.rotation.set(roll, 0, Math.sin(roll) * 0.08);
          } else {
            slot.spinner.position.set(0, 0.24 * sc + Math.abs(Math.sin(elapsed * 10)) * 0.05, 0);
            slot.spinner.rotation.set(Math.PI * 0.5, 0, elapsed * 7.5);
          }
        }
        continue;
      }

      // ----- CHASING MARKET DOG (Pembroke Welsh Corgi) -----
      if (e.kind === 'dog') {
        if (dogIdx >= DOG_POOL_SIZE) continue;
        const slot = dogPool[dogIdx++];
        slot.root.visible = true;
        slot.root.position.set(e.x, ry + e.y, e.z);
        slot.root.rotation.set(0, e.yaw, slopeZ);
        slot.shadow.visible = e.state !== 'defeated';
        syncSlotShadows(slot, nearShadow);

        const handledDefeat = applyEnemyStatePose(slot.body, slot.excl, slot.stun, e, elapsed, dz);
        if (!handledDefeat) {
          slot.body.scale.setScalar(1);
          slot.body.rotation.set(0, 0, 0);
          slot.body.position.set(0, 0, 0);

          if (isLaunched) {
            slot.excl.visible = false;
            slot.stun.visible = false;
            slot.barkPuffs[0].visible = false;
            slot.barkPuffs[1].visible = false;
            slot.body.position.y = 0.24 + Math.abs(Math.sin(elapsed * 22.0 + e.id)) * 0.08;
            slot.body.rotation.set(elapsed * 24.0, 0, Math.sin(elapsed * 18.0 + e.id) * 0.42);
          } else if (e.state === 'telegraph' && e.aiPhase === 'telegraph') {
            const bark = Math.sin(elapsed * 18 + e.id);
            slot.body.position.y = Math.max(0, bark) * 0.07;
            slot.head.rotation.set(-0.22 + bark * 0.14, 0, 0);
            slot.tail.rotation.set(0.12, Math.sin(elapsed * 20) * 0.45, 0);
            // Pointed upright corgi ears perk sharply forward on bark!
            slot.earL.rotation.set(0.24, 0.12, -0.16);
            slot.earR.rotation.set(0.24, -0.12, 0.16);
            slot.bandanaKnot.rotation.x = Math.sin(elapsed * 16) * 0.14;
            for (let p = 0; p < 2; p++) {
              const puff = slot.barkPuffs[p];
              const pt = (elapsed * 3.2 + p * 0.5) % 1.0;
              puff.visible = true;
              puff.position.set((p === 0 ? 1 : -1) * pt * 0.14, 0.52 + pt * 0.24, 0.64 + pt * 0.42);
              puff.scale.setScalar(0.55 + Math.sin(pt * Math.PI) * 0.90);
            }
            for (let li = 0; li < 4; li++) slot.legs[li].rotation.x = 0;
          } else if (e.state === 'telegraph') {
            // Distant 'approach' idle stance (no bark puffs until true telegraph!)
            slot.head.rotation.set(0.04, 0, 0);
            slot.tail.rotation.set(0.08, Math.sin(elapsed * 10 + e.id) * 0.35, 0);
            slot.earL.rotation.set(0.10, 0.12, -0.22);
            slot.earR.rotation.set(0.10, -0.12, 0.22);
            slot.bandanaKnot.rotation.x = 0;
            for (let li = 0; li < 4; li++) slot.legs[li].rotation.x = 0;
            slot.barkPuffs[0].visible = false;
            slot.barkPuffs[1].visible = false;
          } else if (e.state === 'active') {
            const g = Math.sin(elapsed * 16 + e.animPhase);
            slot.body.position.y = Math.abs(g) * 0.12;
            slot.body.rotation.x = g * 0.10;
            slot.head.rotation.set(0.06, 0, 0);
            // Bouncy upright pointed ears & lively wagging tail!
            slot.earL.rotation.set(0.08 - g * 0.10, 0.12, -0.22 - Math.abs(g) * 0.12);
            slot.earR.rotation.set(0.08 - g * 0.10, -0.12, 0.22 + Math.abs(g) * 0.12);
            slot.bandanaKnot.rotation.x = Math.sin(elapsed * 20 + e.animPhase) * 0.22;
            slot.tail.rotation.set(Math.abs(g) * 0.18, Math.sin(elapsed * 18 + e.animPhase) * 0.55, 0);
            slot.legs[0].rotation.x = g * 0.92;
            slot.legs[1].rotation.x = g * 0.92;
            slot.legs[2].rotation.x = -g * 0.92;
            slot.legs[3].rotation.x = -g * 0.92;
            slot.barkPuffs[0].visible = false;
            slot.barkPuffs[1].visible = false;
          } else {
            // Bell-stunned: happy tail-wagging sitting corgi pose!
            slot.body.rotation.x = -0.26;
            slot.body.position.y = -0.04;
            slot.head.rotation.set(0.18, Math.sin(elapsed * 6) * 0.22, 0.24);
            slot.tail.rotation.set(0.10, Math.sin(elapsed * 24) * 0.95, 0);
            slot.earL.rotation.set(0.05, 0.12, -0.32);
            slot.earR.rotation.set(0.05, -0.12, 0.32);
            slot.bandanaKnot.rotation.x = 0;
            slot.legs[0].rotation.x = 0.25;
            slot.legs[1].rotation.x = 0.25;
            slot.legs[2].rotation.x = 1.05;
            slot.legs[3].rotation.x = 1.05;
            slot.barkPuffs[0].visible = false;
            slot.barkPuffs[1].visible = false;
          }
        } else {
          slot.barkPuffs[0].visible = false;
          slot.barkPuffs[1].visible = false;
        }
      }
    }

    // Hide unused pool slots
    for (let i = catIdx; i < CAT_POOL_SIZE; i++) {
      catPool[i].root.visible = false;
      catPool[i].pawTrail.visible = false;
    }
    for (let i = gullIdx; i < GULL_POOL_SIZE; i++) {
      const s = gullPool[i];
      s.root.visible = false;
      s.shadow.visible = false;
      s.reticle.visible = false;
    }
    for (let i = scooterIdx; i < SCOOTER_POOL_SIZE; i++) scooterPool[i].root.visible = false;
    for (let i = cheeseIdx; i < CHEESE_POOL_SIZE; i++) cheesePool[i].root.visible = false;
    for (let i = dogIdx; i < DOG_POOL_SIZE; i++) dogPool[i].root.visible = false;
    for (let i = perfectRingIdx; i < PERFECT_RING_POOL_SIZE; i++) perfectRingPool[i].mesh.visible = false;
    for (let i = launchTrailIdx; i < LAUNCH_TRAIL_POOL_SIZE; i++) launchTrailPool[i].visible = false;

    // ----- BARON BULLFROG'S STEAM-CART EXPRESS (HERO MINI-BOSS) -----
    syncBoss(snapshot.boss, elapsed, dt);

    // ----- EXPANDING SONIC BRASS BELL SHOCKWAVE RING (0.55m ground ring + 0.25m skirt) -----
    if (snapshot.bellWaveRadius > 0.05) {
      const kin = snapshot.kinematics;
      const ageFade = 1.0 - clampJS(snapshot.bellWaveAge / BELL_WAVE_MAX_AGE, 0, 1);
      const radiusFade = 1.0 - clampJS((snapshot.bellWaveRadius - 1.5) / 22.0, 0, 0.30);
      const opacity = Math.min(0.65, Math.pow(ageFade, 0.55) * radiusFade * 0.65);
      bellWaveGroup.visible = opacity > 0.008;
      bellWaveGroup.position.set(
        kin.x,
        Math.max(0.08, groundY(kin.x) + 0.10) + Math.min(0.28, snapshot.jumpY * 0.25),
        kin.z
      );
      bellWaveGroup.scale.set(snapshot.bellWaveRadius, 1, snapshot.bellWaveRadius);
      uBellRadius.value = snapshot.bellWaveRadius;
      uBellOpacity.value = opacity;
    } else {
      bellWaveGroup.visible = false;
      uBellOpacity.value = 0;
    }
  }

  function dispose(): void {
    for (let i = 0; i < own.geometries.length; i++) own.geometries[i].dispose();
    own.geometries.length = 0;
    for (let i = 0; i < own.materials.length; i++) own.materials[i].dispose();
    own.materials.length = 0;
    for (let i = 0; i < own.textures.length; i++) own.textures[i].dispose();
    own.textures.length = 0;
  }

  return { root, sync, dispose };
}
