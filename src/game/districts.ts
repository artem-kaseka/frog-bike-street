import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  cos,
  float,
  floor,
  fract,
  instancedBufferAttribute,
  length,
  mix,
  modelWorldMatrix,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  vertexColor
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SeededRNG } from '../rng.ts';
import { TILE_LENGTH } from '../street.ts';
import type { GameSnapshot } from './types.ts';

export interface DistrictDressing {
  root: THREE.Group;
  sync(snapshot: GameSnapshot, dt: number): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const TILE_OFFSETS = [-1, 0, 1, 2, 3, 4] as const;
const STREET_HALF_SPAN = 5.32;

const _tmpColor = new THREE.Color();
const _tmpMat4 = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();
const _tmpEuler = new THREE.Euler();

/** Convert any BufferGeometry to non-indexed with uniform (position, normal, uv, color) attributes for clean merging. */
function prepColoredGeo(
  raw: THREE.BufferGeometry,
  hex: string,
  matrix?: THREE.Matrix4
): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (matrix) g.applyMatrix4(matrix);
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  _tmpColor.set(hex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = _tmpColor.r;
    colors[i * 3 + 1] = _tmpColor.g;
    colors[i * 3 + 2] = _tmpColor.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function mergeColoredParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  if (!merged) {
    throw new Error('Failed to merge district dressing geometry');
  }
  return merged;
}

function makeTransform(
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  _tmpPos.set(x, y, z);
  _tmpEuler.set(rx, ry, rz);
  _tmpQuat.setFromEuler(_tmpEuler);
  _tmpScale.set(sx, sy, sz);
  return _tmpMat4.clone().compose(_tmpPos, _tmpQuat, _tmpScale);
}

/** Build a curved catenary cord + triangular bunting / market pennants spanning [-halfSpan, +halfSpan]. */
function buildOverheadPennantSpanGeo(
  halfSpan: number,
  anchorY: number,
  sagY: number,
  zSkew: number,
  flagCount: number,
  flagW: number,
  flagH: number,
  palette: readonly string[],
  swallowtail: boolean
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Catenary support cord
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 14; i++) {
    const u = i / 14;
    const nx = u * 2 - 1;
    pts.push(new THREE.Vector3(nx * halfSpan, anchorY - sagY * (1 - nx * nx), nx * zSkew));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const cordRaw = new THREE.TubeGeometry(curve, 18, 0.014, 5, false);
  parts.push(prepColoredGeo(cordRaw, '#38302A'));
  cordRaw.dispose();

  // 2. Hanging cloth flags / pennants along the catenary
  const shape = new THREE.Shape();
  shape.moveTo(-flagW * 0.5, 0);
  shape.lineTo(flagW * 0.5, 0);
  if (swallowtail) {
    shape.lineTo(flagW * 0.36, -flagH);
    shape.lineTo(0, -flagH * 0.72);
    shape.lineTo(-flagW * 0.36, -flagH);
  } else {
    shape.lineTo(0, -flagH);
  }
  shape.closePath();
  const baseFlagGeo = new THREE.ShapeGeometry(shape, 1);

  const spanYaw = Math.atan2(zSkew, halfSpan);
  for (let i = 0; i < flagCount; i++) {
    const u = (i + 0.5) / flagCount;
    const nx = u * 2 - 1;
    const fx = nx * (halfSpan - 0.35);
    const fy = anchorY - sagY * (1 - nx * nx) - 0.01;
    const fz = nx * zSkew * ((halfSpan - 0.35) / halfSpan);
    const mat = makeTransform(fx, fy, fz, 0, -spanYaw, 0, 1, 1, 1);
    parts.push(prepColoredGeo(baseFlagGeo, palette[i % palette.length], mat));
  }
  baseFlagGeo.dispose();

  return mergeColoredParts(parts);
}

/** Build District 0 rustic sidewalk pastry & flour-sack stand (single vertex-colored merged geometry). */
function buildPastryStandGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const addBox = (w: number, h: number, d: number, hex: string, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const raw = new THREE.BoxGeometry(w, h, d);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, rx, ry, rz)));
    raw.dispose();
  };
  const addCyl = (rt: number, rb: number, h: number, segs: number, hex: string, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    const raw = new THREE.CylinderGeometry(rt, rb, h, segs);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, rx, ry, rz, sx, sy, sz)));
    raw.dispose();
  };
  const addSph = (r: number, hex: string, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => {
    const raw = new THREE.SphereGeometry(r, 8, 6);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, 0, 0, 0, sx, sy, sz)));
    raw.dispose();
  };

  // Timber A-frame pastry trestle table + wicker display tray
  addBox(0.56, 0.06, 1.05, '#8A5A36', 0, 0.72, 0);
  addBox(0.50, 0.05, 0.96, '#744828', 0, 0.24, 0);
  for (const lz of [-0.44, 0.44]) {
    for (const lx of [-0.22, 0.22]) {
      addBox(0.055, 0.72, 0.055, '#6C4226', lx, 0.36, lz);
    }
  }
  // Striped linen runner draped over stand
  addBox(0.59, 0.08, 0.48, '#D9C9AE', 0, 0.73, 0);
  addBox(0.59, 0.14, 0.12, '#C86042', 0, 0.69, -0.14);
  addBox(0.59, 0.14, 0.12, '#C86042', 0, 0.69, 0.14);

  // Golden French baguettes & round crusty country loaves on top!
  for (let i = 0; i < 3; i++) {
    addCyl(0.042, 0.042, 0.44, 7, '#D8963E', -0.06 + i * 0.075, 0.80, -0.26, 0.12, 0.25, 0.22);
  }
  addSph(0.11, '#CE8B38', 0.02, 0.80, 0.16, 1.15, 0.68, 1.25);
  addSph(0.095, '#DA9E4A', -0.04, 0.80, 0.35, 1.10, 0.66, 1.12);

  // Crisp sculpted linen flour sacks (14x10 segments, flattened base flush on y=0, tied necks on BOTH sacks!)
  const addFlourSack = (
    r: number,
    sx: number,
    sy: number,
    sz: number,
    linenHex: string,
    neckHex: string,
    x: number,
    z: number
  ) => {
    const raw = new THREE.SphereGeometry(r, 14, 10);
    const pos = raw.attributes.position as THREE.BufferAttribute;
    const minCutY = -r * 0.62;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      // Slight heavy bottom bulge + flat seated bottom flush on y = 0!
      const bulge = vy < 0 ? 1.0 + (-vy / r) * 0.14 : 1.0 - (vy / r) * 0.12;
      const clampedY = Math.max(minCutY, vy);
      pos.setXYZ(i, vx * sx * bulge, (clampedY - minCutY) * sy, vz * sz * bulge);
    }
    raw.computeVertexNormals();
    parts.push(prepColoredGeo(raw, linenHex, makeTransform(x, 0, z)));
    raw.dispose();

    const sackH = (r - minCutY) * sy;
    addCyl(r * 0.34, r * 0.48, r * 0.46, 10, neckHex, x, sackH + r * 0.12, z);
    addCyl(r * 0.46, r * 0.34, r * 0.24, 10, linenHex, x, sackH + r * 0.34, z);
    addCyl(r * 0.42, r * 0.42, 0.024, 10, '#A84232', x, sackH + r * 0.02, z); // crimson sack tie
  };

  addFlourSack(0.21, 0.94, 1.30, 0.96, '#E2D2B0', '#D4C29C', 0.04, -0.70);
  addFlourSack(0.18, 0.96, 1.18, 0.94, '#D9C7A3', '#CBB791', -0.06, 0.68);

  return mergeColoredParts(parts);
}

/** Build District 1 Sunset Canal Market stall (timber canal rail + striped awning canopy + produce crates). */
function buildMarketStallGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const addBox = (w: number, h: number, d: number, hex: string, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const raw = new THREE.BoxGeometry(w, h, d);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, rx, ry, rz)));
    raw.dispose();
  };
  const addCyl = (rt: number, rb: number, h: number, segs: number, hex: string, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const raw = new THREE.CylinderGeometry(rt, rb, h, segs);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, rx, ry, rz)));
    raw.dispose();
  };
  const addSph = (r: number, hex: string, x: number, y: number, z: number) => {
    const raw = new THREE.SphereGeometry(r, 7, 5);
    parts.push(prepColoredGeo(raw, hex, makeTransform(x, y, z)));
    raw.dispose();
  };

  // Warm weathered canal-side timber posts & horizontal rail
  for (const pz of [-1.25, 0, 1.25]) {
    addCyl(0.055, 0.065, 2.25, 7, '#6F4428', 0.42, 1.125, pz);
  }
  for (const pz of [-1.25, 1.25]) {
    addCyl(0.048, 0.055, 1.98, 7, '#6F4428', -0.36, 0.99, pz);
  }
  addBox(0.08, 0.09, 2.85, '#7D4E2E', -0.36, 0.78, 0); // canal timber guardrail
  addBox(0.06, 0.06, 2.85, '#683E22', -0.36, 0.42, 0);

  // Slanted striped saffron & terracotta market stall awning canopy
  const stripeColors = ['#E69B2E', '#D8523A', '#E69B2E', '#EFE0C4', '#D8523A', '#E69B2E'];
  const stripeD = 2.64 / stripeColors.length;
  for (let i = 0; i < stripeColors.length; i++) {
    const sz = -1.32 + (i + 0.5) * stripeD;
    addBox(1.06, 0.05, stripeD + 0.005, stripeColors[i], 0.04, 2.12, sz, 0, 0, 0.28);
    // Scalloped front valance drop
    addBox(0.04, 0.22, stripeD - 0.02, stripeColors[i], -0.45, 1.88, sz);
  }

  // Timber counter & tilted produce crates overflowing with vivid sunset fruit!
  addBox(0.68, 0.68, 2.25, '#8A5632', 0.05, 0.34, 0);
  const crateSpecs: Array<[number, string]> = [
    [-0.72, '#EA7A26'], // oranges
    [0.0, '#D93B38'],   // tomatoes/apples
    [0.72, '#C8A832']   // lemons/melons
  ];
  for (const [cz, fruitHex] of crateSpecs) {
    addBox(0.56, 0.14, 0.62, '#6A4024', 0.02, 0.74, cz, 0, 0, 0.22);
    for (let f = 0; f < 4; f++) {
      const fx = -0.10 + (f % 2) * 0.20;
      const fz = cz + (f < 2 ? -0.14 : 0.14);
      addSph(0.095, fruitHex, fx, 0.84 + (f % 2) * 0.04, fz);
    }
  }

  return mergeColoredParts(parts);
}

/** Build District 2 Parisian rain umbrella (white canopy tinted via instanceColor + dark handle & ferrule). */
function buildUmbrellaGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // 8-sided sculpted domed umbrella canopy (white vertex color -> tinted cleanly by instanceColor!)
  const domeRaw = new THREE.SphereGeometry(0.62, 8, 5, 0, Math.PI * 2, 0, Math.PI * 0.44);
  domeRaw.scale(1.0, 0.55, 1.0);
  parts.push(prepColoredGeo(domeRaw, '#FFFFFF', makeTransform(0, 0.86, 0)));
  domeRaw.dispose();

  // Dark wooden shaft + brass finial tip + curved handle crook
  const shaftRaw = new THREE.CylinderGeometry(0.014, 0.014, 1.18, 6);
  parts.push(prepColoredGeo(shaftRaw, '#3A281E', makeTransform(0, 0.62, 0)));
  shaftRaw.dispose();

  const tipRaw = new THREE.ConeGeometry(0.022, 0.11, 6);
  parts.push(prepColoredGeo(tipRaw, '#C9A248', makeTransform(0, 1.24, 0)));
  tipRaw.dispose();

  const handleRaw = new THREE.TorusGeometry(0.055, 0.016, 6, 10, Math.PI);
  parts.push(prepColoredGeo(handleRaw, '#4A2F1E', makeTransform(0.055, 0.04, 0, 0, 0, Math.PI)));
  handleRaw.dispose();

  return mergeColoredParts(parts);
}

/** Build District 3 curbside carnival pole & floating balloon bouquet separately so poles cast crisp shadows while balloons stay shadow-free! */
function buildCarnivalPoleParts(): { poleGeo: THREE.BufferGeometry; balloonGeo: THREE.BufferGeometry } {
  const poleParts: THREE.BufferGeometry[] = [];
  const balloonParts: THREE.BufferGeometry[] = [];
  const addCylTo = (target: THREE.BufferGeometry[], rt: number, rb: number, h: number, segs: number, hex: string, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const raw = new THREE.CylinderGeometry(rt, rb, h, segs);
    target.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, rx, ry, rz)));
    raw.dispose();
  };
  const addSphTo = (target: THREE.BufferGeometry[], r: number, hex: string, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => {
    const raw = new THREE.SphereGeometry(r, 10, 8);
    target.push(prepColoredGeo(raw, hex, makeTransform(x, y, z, 0, 0, 0, sx, sy, sz)));
    raw.dispose();
  };

  // Striped carnival barber-pole post (casts crisp shadow!)
  const segColors = ['#D63646', '#F4E8CE', '#298B8C', '#F4E8CE', '#EAB038'];
  for (let i = 0; i < segColors.length; i++) {
    addCylTo(poleParts, 0.052, 0.056, 0.56, 8, segColors[i], 0, 0.28 + i * 0.56, 0);
  }
  addSphTo(poleParts, 0.09, '#F2C14E', 0, 2.86, 0);

  // Buoyant cluster of 4 glossy carnival balloons tethered cleanly to pole finial (shadow-free!)
  const balloons: Array<[number, number, number, string]> = [
    [-0.18, 3.45, 0.08, '#E63B54'],
    [0.19, 3.58, -0.06, '#2EB8AC'],
    [0.02, 3.82, 0.04, '#F5B832'],
    [-0.08, 3.36, -0.18, '#8E54D8']
  ];
  for (const [bx, by, bz, hex] of balloons) {
    addSphTo(balloonParts, 0.21, hex, bx, by, bz, 0.92, 1.14, 0.92);
    const dy = by - 2.86;
    const len = Math.hypot(bx, dy, bz);
    addCylTo(balloonParts, 0.005, 0.005, len, 4, '#DDD2BE', bx * 0.5, 2.86 + dy * 0.5, bz * 0.5, Math.atan2(bz, dy), 0, -Math.atan2(bx, dy));
  }

  return {
    poleGeo: mergeColoredParts(poleParts),
    balloonGeo: mergeColoredParts(balloonParts)
  };
}

/** Build District 3 overhead crisscrossing catenary cables + pleated carnival paper lanterns. */
function buildCarnivalLanternSpanGeo(halfSpan: number): {
  lanternSpanGeo: THREE.BufferGeometry;
  bulbPositions: THREE.Vector3[];
} {
  const parts: THREE.BufferGeometry[] = [];
  const bulbPositions: THREE.Vector3[] = [];
  const lanternColors = ['#E84558', '#F4A62A', '#28B8A4', '#9A54DC', '#EE6C4D', '#3B9AE8'];

  const addCrossing = (zStart: number, zEnd: number, anchorY: number, sagY: number, phaseIdx: number) => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const u = i / 16;
      const nx = u * 2 - 1;
      pts.push(new THREE.Vector3(nx * halfSpan, anchorY - sagY * (1 - nx * nx), zStart + (zEnd - zStart) * u));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const wireRaw = new THREE.TubeGeometry(curve, 20, 0.015, 5, false);
    parts.push(prepColoredGeo(wireRaw, '#26242E'));
    wireRaw.dispose();

    // 7 pleated paper lanterns hanging along each catenary span
    const lanCount = 7;
    for (let i = 0; i < lanCount; i++) {
      const u = (i + 0.5) / lanCount;
      const nx = u * 2 - 1;
      const lx = nx * (halfSpan - 0.55);
      const ly = anchorY - sagY * (1 - nx * nx) - 0.28;
      const lz = zStart + (zEnd - zStart) * u;
      const col = lanternColors[(i + phaseIdx) % lanternColors.length];

      const bodyRaw = new THREE.SphereGeometry(0.22, 10, 8);
      parts.push(prepColoredGeo(bodyRaw, col, makeTransform(lx, ly, lz, 0, 0, 0, 1.0, 1.24, 1.0)));
      bodyRaw.dispose();

      // Gold top & bottom caps + tiny hanging stem
      const capRaw = new THREE.CylinderGeometry(0.08, 0.09, 0.05, 8);
      parts.push(prepColoredGeo(capRaw, '#E8B84B', makeTransform(lx, ly + 0.26, lz)));
      parts.push(prepColoredGeo(capRaw, '#E8B84B', makeTransform(lx, ly - 0.26, lz)));
      capRaw.dispose();
    }

    // 11 warm glowing Edison festoon bulbs nestled directly along the cable!
    for (let b = 0; b < 11; b++) {
      const u = (b + 0.5) / 11;
      const nx = u * 2 - 1;
      const bx = nx * (halfSpan - 0.25);
      const by = anchorY - sagY * (1 - nx * nx) - 0.055;
      const bz = zStart + (zEnd - zStart) * u;
      bulbPositions.push(new THREE.Vector3(bx, by, bz));
    }
  };

  // Crisscrossing X-pattern festoon spans inside each 18m tile
  addCrossing(-6.8, -1.2, 6.75, 1.15, 0);
  addCrossing(-1.2, -6.8, 6.75, 1.15, 3);
  addCrossing(2.2, 7.8, 6.85, 1.08, 1);
  addCrossing(7.8, 2.2, 6.85, 1.08, 4);

  return {
    lanternSpanGeo: mergeColoredParts(parts),
    bulbPositions
  };
}

/** Build luminous distant Parisian Ferris Wheel (Grand Roue de Paris) silhouette (2 merged meshes). */
function buildFerrisWheelMesh(): {
  group: THREE.Group;
  wheelMesh: THREE.Mesh;
  standMesh: THREE.Mesh;
} {
  const group = new THREE.Group();
  const radius = 21.0;

  // 1. Rotating wheel rim, inner tension ring, 16 spokes & 16 warm-lit passenger gondolas
  const wheelParts: THREE.BufferGeometry[] = [];
  const outerRim = new THREE.TorusGeometry(radius, 0.34, 7, 48);
  wheelParts.push(prepColoredGeo(outerRim, '#FFD98E'));
  outerRim.dispose();

  const innerRim = new THREE.TorusGeometry(radius * 0.72, 0.22, 6, 36);
  wheelParts.push(prepColoredGeo(innerRim, '#76A8EE'));
  innerRim.dispose();

  const hub = new THREE.CylinderGeometry(1.6, 1.6, 1.4, 14);
  wheelParts.push(prepColoredGeo(hub, '#FFCA66', makeTransform(0, 0, 0, Math.PI * 0.5, 0, 0)));
  hub.dispose();

  const spokeCount = 16;
  const spokeGeo = new THREE.CylinderGeometry(0.11, 0.11, radius * 2, 5);
  const cabinGeo = new THREE.BoxGeometry(1.45, 1.75, 1.25);
  const roofGeo = new THREE.ConeGeometry(1.05, 0.65, 6);
  const cabinPalette = ['#FF7B6B', '#FFD464', '#58D6C4', '#B584F6'];

  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2;
    if (i < spokeCount / 2) {
      wheelParts.push(prepColoredGeo(spokeGeo, '#B8CEEE', makeTransform(0, 0, 0, 0, 0, a)));
    }
    const gx = Math.cos(a) * radius;
    const gy = Math.sin(a) * radius;
    const col = cabinPalette[i % cabinPalette.length];
    wheelParts.push(prepColoredGeo(cabinGeo, col, makeTransform(gx, gy, 0)));
    wheelParts.push(prepColoredGeo(roofGeo, '#FFE29E', makeTransform(gx, gy + 1.15, 0)));
  }
  spokeGeo.dispose();
  cabinGeo.dispose();
  roofGeo.dispose();

  const wheelGeo = mergeColoredParts(wheelParts);
  const wheelBasicMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    color: new THREE.Color('#FFF6E4'),
    fog: false
  });

  const wheelMesh = new THREE.Mesh(wheelGeo, wheelBasicMat);
  wheelMesh.position.set(0, radius + 3.5, 0);
  wheelMesh.frustumCulled = false;
  group.add(wheelMesh);

  // 2. Crisp A-frame support legs grounded behind far skyline
  const standParts: THREE.BufferGeometry[] = [];
  const legGeo = new THREE.CylinderGeometry(0.38, 0.58, radius + 5.5, 6);
  standParts.push(prepColoredGeo(legGeo, '#3E4A70', makeTransform(-7.5, (radius + 3.5) * 0.5, -1.0, 0, 0, -0.30)));
  standParts.push(prepColoredGeo(legGeo, '#3E4A70', makeTransform(7.5, (radius + 3.5) * 0.5, -1.0, 0, 0, 0.30)));
  legGeo.dispose();
  const standGeo = mergeColoredParts(standParts);
  const standMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
  const standMesh = new THREE.Mesh(standGeo, standMat);
  standMesh.frustumCulled = false;
  group.add(standMesh);

  return { group, wheelMesh, standMesh };
}

export function createDistrictDressing(): DistrictDressing {
  const root = new THREE.Group();
  root.visible = false; // Hidden by default so Cinema Mode stays 100% untouched!

  const uTime = uniform(0.0);
  const uFocusZ = uniform(0.0);
  const rng = new SeededRNG(202612);
  const identMat = new THREE.Matrix4();

  const districtGroups: THREE.Group[] = [
    new THREE.Group(),
    new THREE.Group(),
    new THREE.Group(),
    new THREE.Group()
  ];
  const districtTileRoots: THREE.Group[] = [];

  for (let d = 0; d < 4; d++) {
    districtGroups[d].visible = d === 0;
    const tileRoot = new THREE.Group();
    districtGroups[d].add(tileRoot);
    districtTileRoots.push(tileRoot);
    root.add(districtGroups[d]);
  }

  // Shared wind-swaying vertex-colored cloth material for overhead bunting & market pennants (pure TSL!)
  const clothFlutterMat = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide
  });
  clothFlutterMat.positionNode = Fn(() => {
    const p = positionLocal.toVar();
    const wp = modelWorldMatrix.mul(vec4(p, 1.0)).xyz;
    const wave = sin(uTime.mul(3.1).add(wp.x.mul(1.15)).add(wp.z.mul(0.45))).mul(0.045);
    return vec3(p.x, p.y.add(wave.mul(0.35)), p.z.add(wave));
  })();

  const propStdMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.04
  });

  // =========================================================================
  // DISTRICT 0: S1 BAKERY MORNING (3 draw calls: bunting, pastry stands, drifting petals)
  // =========================================================================
  {
    const tileRoot = districtTileRoots[0];

    // 1. Delicate warm cream / terracotta café bunting (1 InstancedMesh draw call)
    const buntingGeo = buildOverheadPennantSpanGeo(
      STREET_HALF_SPAN,
      6.70,
      0.72,
      0.35,
      15,
      0.44,
      0.48,
      ['#F2E6D2', '#D96E4B', '#E9B468', '#83A67C'],
      false
    );
    const buntingCount = TILE_OFFSETS.length * 2;
    const buntingMesh = new THREE.InstancedMesh(buntingGeo, clothFlutterMat, buntingCount);
    let idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      buntingMesh.setMatrixAt(idx++, makeTransform(0, 0, tz + 2.2));
      buntingMesh.setMatrixAt(idx++, makeTransform(0, 0, tz + 11.2, 0, Math.PI, 0));
    }
    buntingMesh.instanceMatrix.needsUpdate = true;
    buntingMesh.frustumCulled = false;
    tileRoot.add(buntingMesh);

    // 2. Rustic sidewalk pastry & flour-sack stands (1 InstancedMesh draw call)
    const standGeo = buildPastryStandGeo();
    const standCount = TILE_OFFSETS.length * 2;
    const standMesh = new THREE.InstancedMesh(standGeo, propStdMat, standCount);
    idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      standMesh.setMatrixAt(idx++, makeTransform(4.28, 0.13, tz - 1.2, 0, -Math.PI * 0.5, 0));
      standMesh.setMatrixAt(idx++, makeTransform(-4.28, 0.13, tz + 6.4, 0, Math.PI * 0.5, 0));
    }
    standMesh.instanceMatrix.needsUpdate = true;
    standMesh.frustumCulled = false;
    standMesh.castShadow = true;
    standMesh.receiveShadow = true;
    tileRoot.add(standMesh);

    // 3. Drifting sunlit morning petals (72 GPU-wrapped TSL instances, 1 draw call!)
    const PETAL_COUNT = 72;
    const petalGeo = new THREE.PlaneGeometry(0.10, 0.068, 2, 1);
    const petalSeedData = new Float32Array(PETAL_COUNT * 4);
    for (let i = 0; i < PETAL_COUNT; i++) {
      const i4 = i * 4;
      petalSeedData[i4] = rng.range(-4.5, 4.5);
      petalSeedData[i4 + 1] = rng.range(0.5, 5.2);
      petalSeedData[i4 + 2] = rng.range(-6.0, 32.0);
      petalSeedData[i4 + 3] = rng.range(0, Math.PI * 2);
    }
    const petalSeedAttr = new THREE.InstancedBufferAttribute(petalSeedData, 4);
    petalGeo.setAttribute('aPetalSeed', petalSeedAttr);
    const pSeed = instancedBufferAttribute(petalSeedAttr) as unknown as ReturnType<typeof vec4>;

    const petalMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    petalMat.positionNode = Fn(() => {
      const ph = pSeed.w;
      const x = pSeed.x.add(sin(uTime.mul(1.15).add(ph)).mul(0.95));
      const y = pSeed.y.sub(fract(uTime.mul(0.085).add(ph.mul(0.15))).mul(4.4)).add(0.45);
      const zSpan = float(38.0);
      const minZ = uFocusZ.sub(6.0);
      const rawZ = pSeed.z.add(cos(uTime.mul(0.7).add(ph)).mul(0.8));
      const relZ = rawZ.sub(minZ);
      const z = relZ.sub(floor(relZ.div(zSpan)).mul(zSpan)).add(minZ);

      const spin = uTime.mul(2.8).add(ph);
      const cs = cos(spin);
      const sn = sin(spin);
      const lx = positionLocal.x.mul(cs).sub(positionLocal.y.mul(sn));
      const ly = positionLocal.x.mul(sn).add(positionLocal.y.mul(cs));
      return vec3(x.add(lx), y.add(ly), z.add(positionLocal.z));
    })();
    petalMat.colorNode = Fn(() => {
      const tTint = fract(pSeed.w.mul(1.73));
      const blush = mix(vec3(1.0, 0.86, 0.82), vec3(1.0, 0.94, 0.78), tTint);
      return blush;
    })();
    petalMat.opacityNode = Fn(() => {
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const shape = smoothstep(float(0.5), float(0.18), d);
      const camFade = smoothstep(float(2.0), float(4.8), length(positionWorld.sub(cameraPosition)));
      return shape.mul(camFade).mul(0.82);
    })();

    const petalMesh = new THREE.InstancedMesh(petalGeo, petalMat, PETAL_COUNT);
    for (let i = 0; i < PETAL_COUNT; i++) petalMesh.setMatrixAt(i, identMat);
    petalMesh.instanceMatrix.needsUpdate = true;
    petalMesh.frustumCulled = false;
    petalMesh.renderOrder = 3;
    districtGroups[0].add(petalMesh);
  }

  // =========================================================================
  // DISTRICT 1: S2 SUNSET CANAL MARKET (4 draw calls: zig-zag pennants, stalls, stall bulbs, embers)
  // =========================================================================
  {
    const tileRoot = districtTileRoots[1];

    // 1. Overhead zig-zag saffron & coral market pennants (1 InstancedMesh draw call)
    const zigGeo = buildOverheadPennantSpanGeo(
      STREET_HALF_SPAN,
      6.45,
      0.88,
      2.65,
      13,
      0.56,
      0.74,
      ['#F2A72B', '#E85D4A', '#F6E4C2', '#C94B38'],
      true
    );
    const zigCount = TILE_OFFSETS.length * 2;
    const zigMesh = new THREE.InstancedMesh(zigGeo, clothFlutterMat, zigCount);
    let idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      zigMesh.setMatrixAt(idx++, makeTransform(0, 0, tz - 4.2));
      zigMesh.setMatrixAt(idx++, makeTransform(0, 0, tz + 4.8, 0, Math.PI, 0));
    }
    zigMesh.instanceMatrix.needsUpdate = true;
    zigMesh.frustumCulled = false;
    tileRoot.add(zigMesh);

    // 2. Warm canal-side timber rail & colorful awning produce stalls along curb (1 InstancedMesh draw call)
    const stallGeo = buildMarketStallGeo();
    const stallCount = TILE_OFFSETS.length * 2;
    const stallMesh = new THREE.InstancedMesh(stallGeo, propStdMat, stallCount);
    idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      // Left sidewalk (+X facing road -X) and right sidewalk (-X facing road +X)
      stallMesh.setMatrixAt(idx++, makeTransform(3.98, 0.13, tz + 0.8, 0, 0, 0));
      stallMesh.setMatrixAt(idx++, makeTransform(-3.98, 0.13, tz - 5.2, 0, Math.PI, 0));
    }
    stallMesh.instanceMatrix.needsUpdate = true;
    stallMesh.frustumCulled = false;
    stallMesh.castShadow = true;
    stallMesh.receiveShadow = true;
    tileRoot.add(stallMesh);

    // 3. Warm glowing sunset market bulbs tucked under produce stall eaves (1 InstancedMesh draw call)
    const stallBulbGeo = new THREE.SphereGeometry(0.068, 7, 5);
    const stallBulbMat = new THREE.MeshStandardMaterial({
      color: '#FFF0C2',
      emissive: '#FFAA3B',
      emissiveIntensity: 0.55,
      roughness: 0.3
    });
    const stallBulbMesh = new THREE.InstancedMesh(stallBulbGeo, stallBulbMat, TILE_OFFSETS.length * 6);
    idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      for (const dz of [-0.95, 0.0, 0.95]) {
        stallBulbMesh.setMatrixAt(idx++, makeTransform(3.52, 1.94, tz + 0.8 + dz));
        stallBulbMesh.setMatrixAt(idx++, makeTransform(-3.52, 1.94, tz - 5.2 + dz));
      }
    }
    stallBulbMesh.instanceMatrix.needsUpdate = true;
    stallBulbMesh.frustumCulled = false;
    tileRoot.add(stallBulbMesh);

    // 4. Drifting golden sunset embers (80 GPU-wrapped TSL instances, 1 draw call!)
    const EMBER_COUNT = 80;
    const emberGeo = new THREE.PlaneGeometry(0.075, 0.075);
    const emberSeedData = new Float32Array(EMBER_COUNT * 4);
    for (let i = 0; i < EMBER_COUNT; i++) {
      const i4 = i * 4;
      emberSeedData[i4] = rng.range(-4.8, 4.8);
      emberSeedData[i4 + 1] = rng.range(0.4, 5.4);
      emberSeedData[i4 + 2] = rng.range(-6.0, 34.0);
      emberSeedData[i4 + 3] = rng.range(0, Math.PI * 2);
    }
    const emberSeedAttr = new THREE.InstancedBufferAttribute(emberSeedData, 4);
    emberGeo.setAttribute('aEmberSeed', emberSeedAttr);
    const eSeed = instancedBufferAttribute(emberSeedAttr) as unknown as ReturnType<typeof vec4>;

    const emberMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });
    emberMat.positionNode = Fn(() => {
      const ph = eSeed.w;
      const x = eSeed.x.add(sin(uTime.mul(1.3).add(ph)).mul(0.85));
      const y = float(0.4).add(fract(eSeed.y.div(5.2).add(uTime.mul(0.09))).mul(5.2));
      const zSpan = float(40.0);
      const minZ = uFocusZ.sub(6.0);
      const relZ = eSeed.z.sub(minZ);
      const z = relZ.sub(floor(relZ.div(zSpan)).mul(zSpan)).add(minZ);
      return vec3(x.add(positionLocal.x), y.add(positionLocal.y), z.add(positionLocal.z));
    })();
    emberMat.colorNode = Fn(() => {
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const glow = smoothstep(float(0.5), float(0.04), d);
      const twinkle = float(0.65).add(sin(uTime.mul(4.2).add(eSeed.w)).mul(0.35));
      const camFade = smoothstep(float(2.2), float(5.2), length(positionWorld.sub(cameraPosition)));
      return vec3(1.12, 0.68, 0.24).mul(glow).mul(glow).mul(twinkle).mul(camFade).mul(0.85);
    })();
    emberMat.opacityNode = Fn(() => {
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const glow = smoothstep(float(0.5), float(0.04), d);
      const camFade = smoothstep(float(2.2), float(5.2), length(positionWorld.sub(cameraPosition)));
      return glow.mul(glow).mul(camFade).mul(0.75);
    })();

    const emberMesh = new THREE.InstancedMesh(emberGeo, emberMat, EMBER_COUNT);
    for (let i = 0; i < EMBER_COUNT; i++) emberMesh.setMatrixAt(i, identMat);
    emberMesh.instanceMatrix.needsUpdate = true;
    emberMesh.frustumCulled = false;
    emberMesh.renderOrder = 3;
    districtGroups[1].add(emberMesh);
  }

  // =========================================================================
  // DISTRICT 2: S3 RAINY LANTERN TWILIGHT (3 draw calls: umbrellas, drip curtains, steam wisps)
  // =========================================================================
  {
    const tileRoot = districtTileRoots[2];

    // 1. Colorful Parisian rain umbrellas perched by café doorways (1 InstancedMesh draw call)
    const umbGeo = buildUmbrellaGeo();
    const umbMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.26,
      metalness: 0.04,
      clearcoat: 0.72,
      clearcoatRoughness: 0.14,
      side: THREE.DoubleSide
    });
    const umbPalette = [
      new THREE.Color('#C83848'),
      new THREE.Color('#2B8A6E'),
      new THREE.Color('#D8A228'),
      new THREE.Color('#3466B8'),
      new THREE.Color('#864C9A')
    ];
    const umbCount = TILE_OFFSETS.length * 2;
    const umbMesh = new THREE.InstancedMesh(umbGeo, umbMat, umbCount);

    // Soft grounded elliptical contact shadow blobs (0.9 x 0.7m, opacity 0.40) underneath each resting umbrella!
    const umbShadowGeo = new THREE.PlaneGeometry(0.90, 0.70);
    umbShadowGeo.rotateX(-Math.PI * 0.5);
    const umbShadowMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.FrontSide
    });
    // Deep near-black cool shadow in linear space so umbrella contact shadows stay strictly darker than wet sidewalks!
    umbShadowMat.colorNode = vec3(0.008, 0.008, 0.012);
    umbShadowMat.opacityNode = Fn(() => {
      const d = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
      const fall = smoothstep(float(1.0), float(0.14), d);
      return fall.mul(fall).mul(0.50);
    })();
    const umbShadowMesh = new THREE.InstancedMesh(umbShadowGeo, umbShadowMat, umbCount);

    let idx = 0;
    for (let tIdx = 0; tIdx < TILE_OFFSETS.length; tIdx++) {
      const tz = TILE_OFFSETS[tIdx] * TILE_LENGTH;
      // 2 open Parisian umbrellas resting cleanly on sidewalk pavement beside café tables (rx=0, rz=+0.98, y=0.121, scale=1.05)
      const leftRy = Math.PI - 0.34 + ((tIdx % 3) - 1) * 0.22;
      const rightRy = 0.34 + ((tIdx % 3) - 1) * 0.22;
      const spots: Array<[number, number, number]> = [
        [4.14, tz - 4.2, leftRy],
        [-4.14, tz + 4.4, rightRy]
      ];
      for (const [ux, uz, ry] of spots) {
        umbMesh.setMatrixAt(idx, makeTransform(ux, 0.121, uz, 0, ry, 0.98, 1.05, 1.05, 1.05));
        umbMesh.setColorAt(idx, umbPalette[idx % umbPalette.length]);
        // Center soft elliptical shadow directly under tilted canopy & handle footprint
        const sx = ux - 0.44 * Math.cos(ry);
        const sz = uz + 0.44 * Math.sin(ry);
        umbShadowMesh.setMatrixAt(idx, makeTransform(sx, 0.136, sz, 0, ry, 0));
        idx++;
      }
    }
    umbMesh.instanceMatrix.needsUpdate = true;
    if (umbMesh.instanceColor) umbMesh.instanceColor.needsUpdate = true;
    umbMesh.frustumCulled = false;
    umbMesh.castShadow = true;
    umbMesh.receiveShadow = true;
    tileRoot.add(umbMesh);

    umbShadowMesh.instanceMatrix.needsUpdate = true;
    umbShadowMesh.frustumCulled = false;
    umbShadowMesh.renderOrder = 1;
    tileRoot.add(umbShadowMesh);

    // 2. Shimmering translucent rain-drip curtains hanging from shop awnings (1 InstancedMesh draw call, pure TSL!)
    const dripGeo = new THREE.PlaneGeometry(4.4, 1.88, 1, 1);
    const dripMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });
    dripMat.colorNode = Fn(() => {
      const u = uv().x;
      const v = uv().y;
      const colWave = abs(sin(u.mul(42.0))).pow(float(14.0));
      const dropBeat = sin(v.mul(18.0).add(uTime.mul(13.0)).add(floor(u.mul(14.0)).mul(4.1))).mul(0.5).add(0.5);
      const strand = colWave.mul(float(0.35).add(dropBeat.mul(0.65)));
      const vertFade = smoothstep(float(0.0), float(0.18), v).mul(smoothstep(float(1.0), float(0.84), v));
      const edgeFade = smoothstep(float(0.0), float(0.10), u).mul(smoothstep(float(1.0), float(0.90), u));
      const camFade = smoothstep(float(3.2), float(7.0), length(positionWorld.sub(cameraPosition)));
      const tint = mix(vec3(0.68, 0.84, 1.08), vec3(1.0, 0.84, 0.56), smoothstep(float(0.65), float(1.0), v));
      return tint.mul(strand).mul(vertFade).mul(edgeFade).mul(camFade).mul(0.28);
    })();
    dripMat.opacityNode = Fn(() => {
      const u = uv().x;
      const v = uv().y;
      const colWave = abs(sin(u.mul(42.0))).pow(float(14.0));
      const vertFade = smoothstep(float(0.0), float(0.18), v).mul(smoothstep(float(1.0), float(0.84), v));
      const edgeFade = smoothstep(float(0.0), float(0.10), u).mul(smoothstep(float(1.0), float(0.90), u));
      const camFade = smoothstep(float(3.2), float(7.0), length(positionWorld.sub(cameraPosition)));
      return colWave.mul(vertFade).mul(edgeFade).mul(camFade).mul(0.20);
    })();

    const dripMesh = new THREE.InstancedMesh(dripGeo, dripMat, TILE_OFFSETS.length * 4);
    idx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      dripMesh.setMatrixAt(idx++, makeTransform(4.20, 1.06, tz - 4.8, 0, Math.PI * 0.5, 0));
      dripMesh.setMatrixAt(idx++, makeTransform(4.20, 1.06, tz + 3.8, 0, Math.PI * 0.5, 0));
      dripMesh.setMatrixAt(idx++, makeTransform(-4.20, 1.06, tz - 1.8, 0, -Math.PI * 0.5, 0));
      dripMesh.setMatrixAt(idx++, makeTransform(-4.20, 1.06, tz + 6.4, 0, -Math.PI * 0.5, 0));
    }
    dripMesh.instanceMatrix.needsUpdate = true;
    dripMesh.frustumCulled = false;
    dripMesh.renderOrder = 3;
    tileRoot.add(dripMesh);

    // 3. Rising soft street-vent steam wisps (48 GPU-wrapped soft sprites, 1 draw call!)
    const STEAM_COUNT = 48;
    const steamSeedData = new Float32Array(STEAM_COUNT * 4);
    for (let i = 0; i < STEAM_COUNT; i++) {
      const i4 = i * 4;
      const side = i % 2 === 0 ? 1 : -1;
      steamSeedData[i4] = side * rng.range(3.05, 3.65);
      steamSeedData[i4 + 1] = rng.range(0.0, 1.0); // life phase
      steamSeedData[i4 + 2] = rng.range(-4.0, 32.0);
      steamSeedData[i4 + 3] = rng.range(0.75, 1.35); // size scale
    }
    const steamSeedAttr = new THREE.InstancedBufferAttribute(steamSeedData, 4);
    const sSeed = instancedBufferAttribute(steamSeedAttr) as unknown as ReturnType<typeof vec4>;

    const steamMat = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      fog: false
    });
    const steamWorldPos = Fn(() => {
      const life = fract(sSeed.y.add(uTime.mul(0.24)));
      const swayX = sin(uTime.mul(1.5).add(sSeed.y.mul(12.0)).add(life.mul(4.0))).mul(0.28).mul(life);
      const x = sSeed.x.add(swayX);
      const y = float(0.18).add(life.mul(2.35));
      const zSpan = float(36.0);
      const minZ = uFocusZ.sub(4.0);
      const relZ = sSeed.z.sub(minZ);
      const z = relZ.sub(floor(relZ.div(zSpan)).mul(zSpan)).add(minZ);
      return vec3(x, y, z);
    })();
    steamMat.positionNode = steamWorldPos;
    steamMat.scaleNode = Fn(() => {
      const life = fract(sSeed.y.add(uTime.mul(0.24)));
      return mix(float(0.32), float(1.18), life).mul(sSeed.w);
    })();
    steamMat.colorNode = vec3(0.78, 0.84, 0.94);
    steamMat.opacityNode = Fn(() => {
      const life = fract(sSeed.y.add(uTime.mul(0.24)));
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const puff = smoothstep(float(0.5), float(0.06), d);
      const env = smoothstep(float(0.0), float(0.22), life).mul(float(1.0).sub(smoothstep(float(0.45), float(1.0), life)));
      const camFade = smoothstep(float(3.2), float(7.0), length(cameraPosition.sub(steamWorldPos)));
      return puff.mul(puff).mul(env).mul(camFade).mul(0.13);
    })();

    const steamSprite = new THREE.Sprite(steamMat);
    steamSprite.count = STEAM_COUNT;
    steamSprite.frustumCulled = false;
    steamSprite.renderOrder = 3;
    districtGroups[2].add(steamSprite);
  }

  // =========================================================================
  // DISTRICT 3: S4 STARLIGHT CARNIVAL FINALE (4-5 draw calls: festoon lanterns+poles, bulbs, Ferris wheel, fireworks)
  // =========================================================================
  let ferrisGroup: THREE.Group;
  let ferrisWheelMesh: THREE.Mesh;
  {
    const tileRoot = districtTileRoots[3];

    // 1. Overhead crisscrossing catenary paper lanterns + floating balloons (shadow-free!) and striped carnival poles (castShadow=true!)
    const { lanternSpanGeo, bulbPositions } = buildCarnivalLanternSpanGeo(STREET_HALF_SPAN);
    const { poleGeo, balloonGeo } = buildCarnivalPoleParts();
    const balloonA = balloonGeo.clone();
    balloonA.applyMatrix4(makeTransform(3.65, 0.13, -4.5));
    const balloonB = balloonGeo.clone();
    balloonB.applyMatrix4(makeTransform(-3.65, 0.13, 4.5, 0, Math.PI, 0));
    balloonGeo.dispose();

    const carnivalKitGeo = mergeColoredParts([lanternSpanGeo, balloonA, balloonB]);
    const carnivalKitMat = new THREE.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.08
    });
    // Gentle self-colored lantern glow above y=4.6m (strictly capped <= 0.54 emissive to respect bloom budget!)
    carnivalKitMat.emissiveNode = Fn(() => {
      const highMask = smoothstep(float(4.5), float(5.3), positionWorld.y);
      const pulse = float(0.86).add(sin(uTime.mul(2.6).add(positionWorld.z.mul(0.5))).mul(0.14));
      return vertexColor().rgb.mul(highMask).mul(pulse).mul(0.54);
    })();

    const carnivalKitMesh = new THREE.InstancedMesh(carnivalKitGeo, carnivalKitMat, TILE_OFFSETS.length);
    for (let i = 0; i < TILE_OFFSETS.length; i++) {
      carnivalKitMesh.setMatrixAt(i, makeTransform(0, 0, TILE_OFFSETS[i] * TILE_LENGTH));
    }
    carnivalKitMesh.instanceMatrix.needsUpdate = true;
    carnivalKitMesh.frustumCulled = false;
    tileRoot.add(carnivalKitMesh);

    // Striped carnival poles cast crisp grounded shadows while balloons/lanterns/bulbs remain shadow-free!
    const carnivalPoleMesh = new THREE.InstancedMesh(poleGeo, propStdMat, TILE_OFFSETS.length * 2);
    let pIdx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      carnivalPoleMesh.setMatrixAt(pIdx++, makeTransform(3.65, 0.13, tz - 4.5));
      carnivalPoleMesh.setMatrixAt(pIdx++, makeTransform(-3.65, 0.13, tz + 4.5, 0, Math.PI, 0));
    }
    carnivalPoleMesh.instanceMatrix.needsUpdate = true;
    carnivalPoleMesh.frustumCulled = false;
    carnivalPoleMesh.castShadow = true;
    carnivalPoleMesh.receiveShadow = true;
    tileRoot.add(carnivalPoleMesh);

    // 2. Warm glowing catenary festoon Edison bulbs crisscrossing the night sky (1 InstancedMesh draw call)
    const bulbGeo = new THREE.SphereGeometry(0.072, 7, 5);
    const bulbMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#FFE49E')
    });
    const totalBulbs = TILE_OFFSETS.length * bulbPositions.length;
    const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, totalBulbs);
    let bIdx = 0;
    for (const off of TILE_OFFSETS) {
      const tz = off * TILE_LENGTH;
      for (let k = 0; k < bulbPositions.length; k++) {
        const bp = bulbPositions[k];
        bulbMesh.setMatrixAt(bIdx++, makeTransform(bp.x, bp.y, tz + bp.z));
      }
    }
    bulbMesh.instanceMatrix.needsUpdate = true;
    bulbMesh.frustumCulled = false;
    tileRoot.add(bulbMesh);

    // 3. Distant luminous Parisian Ferris Wheel silhouette rising above the far skyline (focusZ + 95m)!
    const ferris = buildFerrisWheelMesh();
    ferrisGroup = ferris.group;
    ferrisWheelMesh = ferris.wheelMesh;
    ferrisGroup.position.set(-10.5, 2.5, 95.0);
    ferrisGroup.rotation.y = 0.24;
    districtGroups[3].add(ferrisGroup);

    // 4. Periodic celebratory colored starlight firework bursts in the night sky (120 GPU sparks, 1 draw call!)
    const FW_BURSTS = 4;
    const FW_PER_BURST = 30;
    const FW_COUNT = FW_BURSTS * FW_PER_BURST;
    const fwGeo = new THREE.PlaneGeometry(0.55, 0.55);
    const fwOriginData = new Float32Array(FW_COUNT * 4); // (cx, cy, czOff, timeOffset)
    const fwDirData = new Float32Array(FW_COUNT * 4);    // (dx, dy, dz, colorIdx)

    const burstCenters: ReadonlyArray<[number, number, number, number]> = [
      [-12.0, 25.0, 68.0, 0.0],
      [11.5, 27.5, 76.0, 0.9],
      [-4.5, 31.0, 82.0, 1.8],
      [15.0, 22.0, 64.0, 2.7]
    ];

    for (let b = 0; b < FW_BURSTS; b++) {
      const [bx, by, bzOff, tOff] = burstCenters[b];
      for (let s = 0; s < FW_PER_BURST; s++) {
        const i = b * FW_PER_BURST + s;
        const i4 = i * 4;
        const theta = rng.range(0, Math.PI * 2);
        const cosPhi = rng.range(-0.85, 0.95);
        const sinPhi = Math.sqrt(Math.max(0.01, 1 - cosPhi * cosPhi));
        const spd = rng.range(4.2, 8.6);
        fwOriginData[i4] = bx;
        fwOriginData[i4 + 1] = by;
        fwOriginData[i4 + 2] = bzOff;
        fwOriginData[i4 + 3] = tOff;
        fwDirData[i4] = Math.cos(theta) * sinPhi * spd;
        fwDirData[i4 + 1] = cosPhi * spd;
        fwDirData[i4 + 2] = Math.sin(theta) * sinPhi * spd * 0.5;
        fwDirData[i4 + 3] = b / FW_BURSTS;
      }
    }

    const fwOriginAttr = new THREE.InstancedBufferAttribute(fwOriginData, 4);
    const fwDirAttr = new THREE.InstancedBufferAttribute(fwDirData, 4);
    fwGeo.setAttribute('aFwOrigin', fwOriginAttr);
    fwGeo.setAttribute('aFwDir', fwDirAttr);
    const fwOrigin = instancedBufferAttribute(fwOriginAttr) as unknown as ReturnType<typeof vec4>;
    const fwDir = instancedBufferAttribute(fwDirAttr) as unknown as ReturnType<typeof vec4>;

    const fwMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false
    });
    fwMat.positionNode = Fn(() => {
      const period = float(3.6);
      const age = fract(uTime.add(fwOrigin.w).div(period)).mul(period);
      // Burst lives for first 2.1s of each 3.6s cycle
      const tBurst = clamp(age, float(0.0), float(2.1));
      const drag = float(1.0).sub(tBurst.mul(0.24));
      const wx = fwOrigin.x.add(fwDir.x.mul(tBurst).mul(drag));
      const wy = fwOrigin.y.add(fwDir.y.mul(tBurst).mul(drag)).sub(tBurst.mul(tBurst).mul(1.85));
      const wz = uFocusZ.add(fwOrigin.z).add(fwDir.z.mul(tBurst).mul(drag));
      return vec3(wx.add(positionLocal.x), wy.add(positionLocal.y), wz.add(positionLocal.z));
    })();
    fwMat.colorNode = Fn(() => {
      const period = float(3.6);
      const age = fract(uTime.add(fwOrigin.w).div(period)).mul(period);
      const fade = smoothstep(float(0.0), float(0.10), age).mul(float(1.0).sub(smoothstep(float(1.15), float(2.05), age)));
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const star = smoothstep(float(0.5), float(0.04), d);
      const twinkle = float(0.68).add(sin(uTime.mul(18.0).add(fwDir.x.mul(7.0))).mul(0.32));
      const cIdx = fwDir.w;
      const colA = mix(vec3(1.18, 0.84, 0.32), vec3(1.15, 0.42, 0.56), smoothstep(float(0.1), float(0.4), cIdx));
      const colB = mix(vec3(0.38, 1.05, 0.98), vec3(0.84, 0.58, 1.20), smoothstep(float(0.6), float(0.9), cIdx));
      const col = mix(colA, colB, smoothstep(float(0.4), float(0.6), cIdx));
      return col.mul(star).mul(star).mul(fade).mul(twinkle);
    })();
    fwMat.opacityNode = Fn(() => {
      const period = float(3.6);
      const age = fract(uTime.add(fwOrigin.w).div(period)).mul(period);
      const fade = smoothstep(float(0.0), float(0.10), age).mul(float(1.0).sub(smoothstep(float(1.15), float(2.05), age)));
      const d = length(uv().sub(vec2(0.5, 0.5)));
      const star = smoothstep(float(0.5), float(0.04), d);
      return star.mul(star).mul(fade).mul(0.92);
    })();

    const fwMesh = new THREE.InstancedMesh(fwGeo, fwMat, FW_COUNT);
    for (let i = 0; i < FW_COUNT; i++) fwMesh.setMatrixAt(i, identMat);
    fwMesh.instanceMatrix.needsUpdate = true;
    fwMesh.frustumCulled = false;
    fwMesh.renderOrder = 3;
    districtGroups[3].add(fwMesh);
  }

  let activeDistrict: number = 0;
  let lastTileIdx = Number.NaN;

  function setVisible(visible: boolean): void {
    root.visible = visible;
  }

  function sync(snapshot: GameSnapshot, _dt: number): void {
    if (!root.visible) return;
    const t = snapshot.elapsed;
    const focusZ = snapshot.kinematics.z;
    uTime.value = t;
    uFocusZ.value = focusZ;

    const nextDistrict = snapshot.activeTheme.districtIndex ?? 0;
    if (nextDistrict !== activeDistrict) {
      activeDistrict = nextDistrict;
      for (let d = 0; d < districtGroups.length; d++) {
        districtGroups[d].visible = d === activeDistrict;
      }
      lastTileIdx = Number.NaN;
    }

    // Snap active district tile root smoothly on 18m TILE_LENGTH cadence (ZERO per-frame matrix churn!)
    const centerTileIdx = Math.floor(focusZ / TILE_LENGTH);
    if (centerTileIdx !== lastTileIdx) {
      lastTileIdx = centerTileIdx;
      districtTileRoots[activeDistrict].position.z = centerTileIdx * TILE_LENGTH;
    }

    // Keep distant Parisian Ferris Wheel gracefully framed above the far Carnival Night skyline
    if (activeDistrict === 3) {
      ferrisGroup.position.z = focusZ + 95.0;
      ferrisWheelMesh.rotation.z = t * 0.14;
    }
  }

  function dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const sprite = obj as THREE.Sprite;
      if (mesh.isMesh || sprite.isSprite) {
        if (mesh.geometry) geos.add(mesh.geometry);
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) mats.add(m);
        } else if (mesh.material) {
          mats.add(mesh.material);
        }
      }
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  }

  return {
    root,
    sync,
    setVisible,
    dispose
  };
}
