import * as THREE from 'three/webgpu';
import {
  Fn,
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
  positionViewDirection,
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
import { SeededRNG } from './rng.ts';
import { cloneHeroTexture, getHeroTextures, type HeroTextures } from './heroTextures.ts';
import { CRANK_RADIUS, GEAR_RATIO, WHEEL_RADIUS, WHEELBASE, type BikeKinematics } from './timeline.ts';
import type { ShieldVisualMode, UpgradeState } from './game/types.ts';
import { PAINT_DEFS } from './game/upgrades.ts';

export interface BikeRig {
  root: THREE.Group;
  frameGroup: THREE.Group;
  forkPivot: THREE.Group;
  frontWheel: THREE.Group;
  rearWheel: THREE.Group;
  crankPivot: THREE.Group;
  leftPedal: THREE.Group;
  rightPedal: THREE.Group;
  bellDome: THREE.Mesh;
  bellStriker: THREE.Group;
  /** Exact local coordinates of key anchor points */
  readonly anchors: {
    saddleSeat: THREE.Vector3;
    leftPedalTop: THREE.Object3D;
    rightPedalTop: THREE.Object3D;
    leftGrip: THREE.Object3D;
    rightGrip: THREE.Object3D;
    frontHub: THREE.Object3D;
    rearHub: THREE.Object3D;
    bellPos: THREE.Object3D;
  };
  readonly effectiveRoll: number;
  readonly steerAngle: number;
  update(kin: BikeKinematics, bellFlick: number, carveLeanTier?: number): void;
  applyUpgrades(
    upgrades: UpgradeState | null,
    shieldMode: ShieldVisualMode,
    shieldFlash: number,
    boostActive: number,
    elapsed: number,
    jumpY?: number,
    carveLeanTier?: number
  ): void;
  dispose(): void;
}

const REAR_Z = -WHEELBASE * 0.5; // -0.53
const FRONT_Z = WHEELBASE * 0.5; // +0.53
const BB_POS = new THREE.Vector3(0, 0.295, -0.09);
const CHAINRING_R = 0.088;
const REAR_COG_R = CHAINRING_R / GEAR_RATIO; // 0.040
const CHAIN_X = -0.046; // rider's right side

function createTubeBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  material: THREE.Material,
  radialSegments = 14
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, radialSegments, 1);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createCurvedTube(
  points: THREE.Vector3[],
  radius: number,
  material: THREE.Material,
  tubularSegments = 28,
  radialSegments = 12
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createWickerMaterial(heroTextures: HeroTextures): THREE.MeshPhysicalNodeMaterial {
  return new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF4DF'),
    map: heroTextures.wickerWeave,
    bumpMap: heroTextures.wickerBump,
    bumpScale: 0.0105,
    roughness: 0.72,
    metalness: 0.0,
    sheen: 0.34,
    sheenColor: new THREE.Color('#FFD68A'),
    sheenRoughness: 0.72,
    side: THREE.DoubleSide
  });
}

function createLeatherGripMaterial(heroTextures: HeroTextures): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF4E6'),
    bumpMap: cloneHeroTexture(heroTextures.leatherBump, 2.2, 2.2),
    bumpScale: 0.0055,
    roughness: 0.44,
    metalness: 0.0,
    clearcoat: 0.24,
    clearcoatRoughness: 0.30,
    sheen: 0.18,
    sheenColor: new THREE.Color('#D69454'),
    sheenRoughness: 0.60
  });

  const leatherTint = new THREE.Color('#FFF4E6');
  mat.colorNode = Fn(() => {
    const rawUv = uv();
    const base = texture(heroTextures.leatherBrown, rawUv.mul(2.2)).rgb.mul(vec3(leatherTint.r, leatherTint.g, leatherTint.b)).toVar();
    // Subtle stitched vintage wrap-leather grip ridges + warm honey-tan stitch dashes
    const wrapGroove = smoothstep(float(0.14), float(0.0), abs(fract(rawUv.y.mul(7.0)).sub(0.5)));
    base.mulAssign(float(1.0).sub(wrapGroove.mul(0.24)));
    const stitchLine = smoothstep(float(0.032), float(0.0), abs(rawUv.x.sub(0.5)))
      .mul(step(float(0.45), fract(rawUv.y.mul(22.0))));
    return mix(base, vec3(0.66, 0.48, 0.24), stitchLine.mul(0.62));
  })();

  return mat;
}

function createCreamTyreMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    color: new THREE.Color('#EDE0C0'),
    roughness: 0.78,
    metalness: 0.0
  });

  mat.colorNode = Fn(() => {
    const p = positionLocal;
    // Subtle tyre tread + warm honey gumwall shoulder so rolling wheel motion reads crisply in golden hour!
    const ang = atan(p.y, p.z);
    const r = length(p.yz).toVar();
    const tread = sin(ang.mul(54.0).add(abs(p.x).mul(90.0))).mul(0.5).add(0.5);
    const shoulder = smoothstep(float(0.324), float(0.336), r);
    const cream = vec3(0.91, 0.85, 0.70);
    const gum = vec3(0.74, 0.56, 0.36);
    const roadDust = vec3(0.76, 0.69, 0.58);
    const col = mix(gum, cream, smoothstep(float(0.285), float(0.305), r)).toVar();
    col.assign(mix(col, roadDust.mul(float(0.91).add(tread.mul(0.09))), shoulder));
    // Subtle warm ivory sidewall pinstripe
    const stripe = smoothstep(float(0.004), float(0.0), abs(r.sub(0.308))).mul(step(float(0.018), abs(p.x)));
    return mix(col, vec3(0.98, 0.94, 0.85), stripe.mul(0.48));
  })();

  return mat;
}

function buildWheel(
  tyreMat: THREE.Material,
  chromeMat: THREE.Material,
  brassMat: THREE.Material
): THREE.Group {
  const wheel = new THREE.Group();

  // Tyre torus lies in YZ plane (axis along X)
  // Tube radius = 0.028, major radius = WHEEL_RADIUS - 0.028 = 0.312 -> outer radius EXACTLY WHEEL_RADIUS (0.34)
  const tubeR = 0.028;
  const majorR = WHEEL_RADIUS - tubeR;
  const tyreGeo = new THREE.TorusGeometry(majorR, tubeR, 20, 64);
  tyreGeo.rotateY(Math.PI * 0.5);
  const tyre = new THREE.Mesh(tyreGeo, tyreMat);
  tyre.castShadow = true;
  tyre.receiveShadow = true;
  wheel.add(tyre);

  // Chrome alloy rim
  const rimGeo = new THREE.TorusGeometry(majorR - 0.022, 0.011, 12, 64);
  rimGeo.rotateY(Math.PI * 0.5);
  const rim = new THREE.Mesh(rimGeo, chromeMat);
  rim.castShadow = true;
  wheel.add(rim);

  // Hub shell & flanges
  const hubGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.088, 16);
  hubGeo.rotateZ(Math.PI * 0.5);
  const hub = new THREE.Mesh(hubGeo, chromeMat);
  hub.castShadow = true;
  wheel.add(hub);

  for (const side of [-1, 1]) {
    const flangeGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.005, 20);
    flangeGeo.rotateZ(Math.PI * 0.5);
    const flange = new THREE.Mesh(flangeGeo, chromeMat);
    flange.position.x = side * 0.031;
    wheel.add(flange);
  }

  // 24 crossed chrome spokes (12 per flange, slightly tangent for realistic lacing!)
  const spokeCount = 24;
  const rimR = majorR - 0.027;
  const flangeR = 0.024;
  const spokeGeo = new THREE.CylinderGeometry(0.0016, 0.0016, 1, 5);
  const upVec = new THREE.Vector3(0, 1, 0);
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const spokesMesh = new THREE.InstancedMesh(spokeGeo, chromeMat, spokeCount);
  const dummy = new THREE.Object3D();

  for (let i = 0; i < spokeCount; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const crossDir = (Math.floor(i / 2) % 2 === 0 ? 1 : -1) * 0.34;
    const rimAng = (i / spokeCount) * Math.PI * 2;
    const hubAng = rimAng + crossDir;

    pA.set(side * 0.031, Math.cos(hubAng) * flangeR, Math.sin(hubAng) * flangeR);
    pB.set(side * 0.002, Math.cos(rimAng) * rimR, Math.sin(rimAng) * rimR);

    dir.subVectors(pB, pA);
    const len = dir.length();
    dummy.position.addVectors(pA, pB).multiplyScalar(0.5);
    dummy.quaternion.setFromUnitVectors(upVec, dir.normalize());
    dummy.scale.set(1, len, 1);
    dummy.updateMatrix();
    spokesMesh.setMatrixAt(i, dummy.matrix);
  }
  spokesMesh.instanceMatrix.needsUpdate = true;
  spokesMesh.castShadow = false;
  wheel.add(spokesMesh);

  // Brass valve stem (also great visual cue for wheel rotation!)
  const valveGeo = new THREE.CylinderGeometry(0.0032, 0.0032, 0.032, 8);
  const valve = new THREE.Mesh(valveGeo, brassMat);
  valve.position.set(0, rimR - 0.016, 0);
  wheel.add(valve);

  // Tiny vintage spoke reflector on one side for extra charm & clear wheel spin read
  const reflMat = new THREE.MeshStandardMaterial({
    color: '#F59E0B',
    emissive: '#B45309',
    emissiveIntensity: 0.25,
    roughness: 0.25,
    metalness: 0.1
  });
  const refl = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.055, 0.022), reflMat);
  refl.position.set(0, -rimR + 0.062, 0.02);
  wheel.add(refl);

  return wheel;
}

function buildFender(
  startAngle: number,
  endAngle: number,
  mintMat: THREE.Material,
  chromeMat: THREE.Material,
  stayFraction = 0.88
): { group: THREE.Group; fenderMat: THREE.MeshPhysicalMaterial } {
  const g = new THREE.Group();
  const r = WHEEL_RADIUS + 0.017;
  const segs = 32;
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = startAngle + (endAngle - startAngle) * (i / segs);
    pts.push(new THREE.Vector3(0, Math.sin(a) * r, Math.cos(a) * r));
  }
  // Curved half-pipe fender profile via extruded lathe-like custom geometry
  const width = 0.064;
  const crossSegs = 8;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const a = startAngle + (endAngle - startAngle) * (i / segs);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let j = 0; j <= crossSegs; j++) {
      const u = (j / crossSegs) * 2 - 1; // -1..1
      const x = u * width * 0.5;
      const arch = (1 - u * u) * 0.014;
      const rad = r + arch;
      positions.push(x, sa * rad, ca * rad);
      const nx = u * 0.55;
      const ny = sa;
      const nz = ca;
      const nl = Math.hypot(nx, ny, nz);
      normals.push(nx / nl, ny / nl, nz / nl);
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < crossSegs; j++) {
      const row0 = i * (crossSegs + 1) + j;
      const row1 = (i + 1) * (crossSegs + 1) + j;
      indices.push(row0, row0 + 1, row1);
      indices.push(row1, row0 + 1, row1 + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const fenderMat = (mintMat as THREE.MeshPhysicalMaterial).clone();
  fenderMat.side = THREE.DoubleSide;
  const fenderMesh = new THREE.Mesh(geo, fenderMat);
  fenderMesh.castShadow = true;
  fenderMesh.receiveShadow = true;
  g.add(fenderMesh);

  // Delicate chrome stays from axle to fender tail
  const stayAngle = startAngle + (endAngle - startAngle) * stayFraction;
  for (const side of [-1, 1]) {
    g.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.052, 0, 0),
        new THREE.Vector3(side * 0.032, Math.sin(stayAngle) * (r + 0.005), Math.cos(stayAngle) * (r + 0.005)),
        0.0028,
        chromeMat,
        6
      )
    );
  }
  return { group: g, fenderMat };
}

function buildSprocket(radius: number, teeth: number, material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const shape = new THREE.Shape();
  const innerR = radius - 0.007;
  const outerR = radius + 0.004;
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const a1 = ((i + 0.35) / teeth) * Math.PI * 2;
    const a2 = ((i + 0.65) / teeth) * Math.PI * 2;
    const a3 = ((i + 0.9) / teeth) * Math.PI * 2;
    if (i === 0) shape.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
    else shape.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
    shape.lineTo(Math.cos(a1) * outerR, Math.sin(a1) * outerR);
    shape.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
    shape.lineTo(Math.cos(a3) * innerR, Math.sin(a3) * innerR);
  }
  shape.closePath();

  // Spider cutouts for larger chainring
  if (radius > 0.06) {
    for (let k = 0; k < 5; k++) {
      const a0 = (k / 5) * Math.PI * 2 + 0.16;
      const a1 = ((k + 1) / 5) * Math.PI * 2 - 0.16;
      const hole = new THREE.Path();
      const rIn = radius * 0.34;
      const rOut = radius * 0.74;
      hole.moveTo(Math.cos(a0) * rIn, Math.sin(a0) * rIn);
      hole.absarc(0, 0, rOut, a0, a1, false);
      hole.absarc(0, 0, rIn, a1, a0, true);
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth: 0.005,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.001,
    bevelSegments: 1
  });
  extrude.center();
  extrude.rotateY(Math.PI * 0.5);
  const mesh = new THREE.Mesh(extrude, material);
  mesh.castShadow = true;
  g.add(mesh);
  return g;
}

function buildPedal(chromeMat: THREE.Material, rubberMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  // Spindle
  const spindle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.09, 10), chromeMat);
  spindle.rotation.z = Math.PI * 0.5;
  g.add(spindle);

  // Two rubber tread blocks + chrome cage
  for (const dz of [-0.025, 0.025]) {
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.022, 0.022), rubberMat);
    pad.position.set(0, 0, dz);
    pad.castShadow = true;
    pad.receiveShadow = true;
    g.add(pad);
  }
  const endPlateA = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.02, 0.072), chromeMat);
  endPlateA.position.x = -0.044;
  g.add(endPlateA);
  const endPlateB = endPlateA.clone();
  endPlateB.position.x = 0.044;
  g.add(endPlateB);

  return g;
}

function buildSaddle(leatherMat: THREE.Material, chromeMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();

  // Contoured vintage leather saddle top (swept/deformed ellipsoid with pinch-free planar UVs!)
  const saddleGeo = new THREE.SphereGeometry(1, 24, 16);
  const pos = saddleGeo.attributes.position;
  const saddleUv = saddleGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const isFront = z > 0;
    // Wider classic Brooks rear (z <= 0), neatly tucked narrow front nose (z > 0) so it never clips frog belly underside!
    const widthProfile = isFront ? 1.0 - 0.65 * Math.pow(z, 0.85) : 1.0 - 0.08 * z * z;
    x *= 0.105 * widthProfile;
    z *= isFront ? 0.062 : 0.13;
    // Classic vintage Brooks dip in middle, flared tail at rear; front nose stays tucked cleanly inside seat contour
    const dip = -0.012 * Math.cos(Math.min(Math.abs(z) * 14, Math.PI * 0.5)) + (!isFront ? 0.015 * (-z / 0.13) : 0.008 * (z / 0.062));
    y = y * (isFront ? 0.018 : 0.026) + dip;
    const minBot = isFront ? -0.004 : -0.01;
    if (y < minBot) y = minBot + (y - minBot) * 0.25;
    pos.setXYZ(i, x, y, z);
    // Planar top-down UVs eliminate spherical pole pinching on the seat top
    saddleUv.setXY(i, x / 0.22 + 0.5, z / 0.26 + 0.5);
  }
  saddleGeo.computeVertexNormals();
  const top = new THREE.Mesh(saddleGeo, leatherMat);
  top.castShadow = true;
  top.receiveShadow = true;
  g.add(top);

  // Burnished brass vintage rivets along the rear arc
  const rivetMat = new THREE.MeshPhysicalMaterial({
    color: '#F4C450',
    emissive: '#6E4206',
    emissiveIntensity: 0.14,
    metalness: 0.94,
    roughness: 0.16,
    clearcoat: 0.55
  });
  for (let i = -2; i <= 2; i++) {
    const ang = i * 0.34;
    const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.005, 8, 6), rivetMat);
    rivet.position.set(Math.sin(ang) * 0.082, 0.022, -0.095 + (1 - Math.cos(ang)) * 0.03);
    g.add(rivet);
  }

  // Twin rear chrome springs under saddle
  for (const side of [-1, 1]) {
    const springPts: THREE.Vector3[] = [];
    for (let k = 0; k <= 24; k++) {
      const u = k / 24;
      const a = u * Math.PI * 6;
      springPts.push(
        new THREE.Vector3(
          side * 0.05 + Math.cos(a) * 0.013,
          -0.012 - u * 0.042,
          -0.072 + Math.sin(a) * 0.013
        )
      );
    }
    g.add(createCurvedTube(springPts, 0.0032, chromeMat, 28, 6));
  }

  // Rails connecting nose to rear springs
  for (const side of [-1, 1]) {
    g.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.022, -0.052, 0.032),
        new THREE.Vector3(side * 0.05, -0.054, -0.072),
        0.004,
        chromeMat,
        8
      )
    );
  }

  return g;
}

function buildWickerBasketWithApples(
  wickerMat: THREE.Material,
  leatherMat: THREE.Material,
  chromeMat: THREE.Material,
  brassMat: THREE.Material,
  heroTextures: HeroTextures,
  rng: SeededRNG
): THREE.Group {
  const g = new THREE.Group();

  // Tapered rounded-rectangle basket using Lathe-like lofted superellipse
  const rings = 14;
  const segs = 36;
  const h = 0.21;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= rings; r++) {
    const v = r / rings; // 0 = bottom, 1 = top rim
    const y = v * h;
    const rx = 0.125 + 0.036 * v; // half width: 0.125 bottom -> 0.161 top
    const rz = 0.086 + 0.028 * v; // half depth: 0.086 bottom -> 0.114 top
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Superellipse exponent 0.68 -> nicely rounded rectangular basket
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.68) * rx;
      const sz = Math.sign(sa) * Math.pow(Math.abs(sa), 0.68) * rz;
      positions.push(sx, y, sz);
      // Perimeter ~0.98m x height 0.21m -> 6.0 x 1.4 repeats keeps Nano Banana 3 willow weave 1:1 square!
      uvs.push(u * 6.0, v * 1.4);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const i0 = r * (segs + 1) + s;
      const i1 = (r + 1) * (segs + 1) + s;
      indices.push(i0, i1, i0 + 1);
      indices.push(i1, i1 + 1, i0 + 1);
    }
  }

  const basketGeo = new THREE.BufferGeometry();
  basketGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  basketGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  basketGeo.setIndex(indices);
  basketGeo.computeVertexNormals();
  const basketWall = new THREE.Mesh(basketGeo, wickerMat);
  basketWall.castShadow = true;
  basketWall.receiveShadow = true;
  g.add(basketWall);

  // Basket floor
  const floor = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.012, 0.165), wickerMat);
  floor.position.y = 0.006;
  floor.receiveShadow = true;
  g.add(floor);

  // Braided wicker rim along the top (with square world-scale UVs!)
  const rimPts: THREE.Vector3[] = [];
  for (let s = 0; s <= 40; s++) {
    const a = (s / 40) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    rimPts.push(
      new THREE.Vector3(
        Math.sign(ca) * Math.pow(Math.abs(ca), 0.68) * 0.162,
        h,
        Math.sign(sa) * Math.pow(Math.abs(sa), 0.68) * 0.115
      )
    );
  }
  const rimCurve = new THREE.CatmullRomCurve3(rimPts, true);
  const rimGeo = new THREE.TubeGeometry(rimCurve, 48, 0.013, 10, true);
  const rimUv = rimGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < rimUv.count; i++) {
    rimUv.setXY(i, rimUv.getX(i) * 7.0, rimUv.getY(i) * 0.6);
  }
  const rimMesh = new THREE.Mesh(rimGeo, wickerMat);
  rimMesh.castShadow = true;
  rimMesh.receiveShadow = true;
  g.add(rimMesh);

  // Leather mounting straps & vintage brass buckles on back of basket (matching Brooks saddle leather!)
  for (const sx of [-0.075, 0.075]) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.052, 0.025), leatherMat);
    strap.position.set(sx, h - 0.032, -0.112);
    g.add(strap);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.015, 0.008), brassMat);
    buckle.position.set(sx, h - 0.034, -0.125);
    g.add(buckle);
  }
  // Chrome support brace underneath
  for (const sx of [-0.07, 0.07]) {
    g.add(
      createTubeBetween(
        new THREE.Vector3(sx, 0.005, -0.07),
        new THREE.Vector3(sx, 0.005, 0.05),
        0.0045,
        chromeMat,
        6
      )
    );
  }

  // Cheerful warm cream linen napkin tucked inside basket beneath apples
  const clothMat = new THREE.MeshPhysicalMaterial({
    color: '#FCF2DC',
    roughness: 0.88,
    sheen: 0.42,
    sheenColor: new THREE.Color('#FFF5DF'),
    sheenRoughness: 0.80
  });
  const cloth = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.115, 0.13, 16), clothMat);
  cloth.scale.set(1.0, 1.0, 0.72);
  cloth.position.y = 0.085;
  g.add(cloth);

  // 6 glossy red orchard apples textured with Nano Banana 3 `apple_skin` — waxy clearcoat gleams in golden-hour sun!
  const appleMat = new THREE.MeshPhysicalNodeMaterial({
    color: new THREE.Color('#FFF8F2'),
    roughness: 0.16,
    metalness: 0.0,
    clearcoat: 0.90,
    clearcoatRoughness: 0.08,
    sheen: 0.14,
    sheenColor: new THREE.Color('#FF9A7A'),
    sheenRoughness: 0.48
  });
  const appleTint = new THREE.Color('#FFF8F2');
  appleMat.colorNode = Fn(() => {
    const texCol = texture(heroTextures.appleSkin, uv().mul(vec2(2.0, 1.0))).rgb.mul(vec3(appleTint.r, appleTint.g, appleTint.b));
    // Warm orchard golden-hour top-sun blush & crisp shadow nuance preserving Nano Banana 3 apple striations & lenticels
    const topWarmth = smoothstep(float(-0.036), float(0.038), positionLocal.y);
    return texCol.mul(mix(vec3(0.84, 0.78, 0.76), vec3(1.16, 1.09, 0.98), topWarmth));
  })();
  const stemMat = new THREE.MeshStandardMaterial({ color: '#4E311A', roughness: 0.85 });
  const leafMat = new THREE.MeshPhysicalMaterial({
    color: '#46A844',
    roughness: 0.34,
    clearcoat: 0.28,
    clearcoatRoughness: 0.24,
    sheen: 0.32,
    sheenColor: new THREE.Color('#B8F070'),
    sheenRoughness: 0.55,
    side: THREE.DoubleSide
  });

  // Custom dimpled apple geometry
  const appleGeo = new THREE.SphereGeometry(0.044, 18, 14);
  const aPos = appleGeo.attributes.position;
  for (let i = 0; i < aPos.count; i++) {
    const x = aPos.getX(i);
    const y = aPos.getY(i);
    const z = aPos.getZ(i);
    const horiz = Math.hypot(x, z);
    const dimpleTop = y > 0 ? -0.012 * Math.exp(-(horiz * horiz) / 0.0004) : 0;
    const dimpleBot = y < 0 ? 0.008 * Math.exp(-(horiz * horiz) / 0.00045) : 0;
    const taper = 1.0 + 0.08 * (y / 0.044);
    aPos.setXYZ(i, x * taper * 1.04, y * 0.96 + dimpleTop + dimpleBot, z * taper * 1.04);
  }
  appleGeo.computeVertexNormals();

  const appleSpecs: Array<[number, number, number, number, boolean]> = [
    [-0.082, 0.175, 0.025, 1.04, true],
    [0.0, 0.182, 0.038, 1.08, true],
    [0.084, 0.174, 0.018, 1.0, false],
    [-0.048, 0.198, -0.036, 1.02, false],
    [0.044, 0.204, -0.028, 1.05, true],
    [-0.002, 0.228, -0.005, 0.98, true]
  ];

  for (const [ax, ay, az, sc, hasLeaf] of appleSpecs) {
    const apple = new THREE.Group();
    const body = new THREE.Mesh(appleGeo, appleMat);
    body.castShadow = true;
    body.receiveShadow = true;
    apple.add(body);

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.003, 0.024, 6), stemMat);
    stem.position.set(0.002, 0.042, 0);
    stem.rotation.z = -0.22;
    apple.add(stem);

    if (hasLeaf) {
      const leafGeo = new THREE.SphereGeometry(0.017, 8, 6);
      leafGeo.scale(1.5, 0.15, 0.65);
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.set(0.018, 0.047, 0.006);
      leaf.rotation.set(0.25, rng.range(-0.6, 0.6), 0.35);
      apple.add(leaf);
    }

    apple.position.set(ax, ay, az);
    apple.scale.setScalar(sc);
    apple.rotation.set(rng.range(-0.3, 0.3), rng.range(0, Math.PI * 2), rng.range(-0.25, 0.25));
    g.add(apple);
  }

  return g;
}

/**
 * Computes exact stadium-loop position & tangent around front chainring and rear cog
 * so every chain link tracks teeth continuously with zero drift!
 */
interface ChainTrack {
  totalLength: number;
  sample(s: number, outPos: THREE.Vector3, outTan: THREE.Vector3): void;
}

function createChainTrack(
  cFront: THREE.Vector2,
  rFront: number,
  cRear: THREE.Vector2,
  rRear: number
): ChainTrack {
  // Vector from rear to front in (z, y) 2D plane
  const dz = cFront.x - cRear.x;
  const dy = cFront.y - cRear.y;
  const dist = Math.hypot(dz, dy);
  const baseAngle = Math.atan2(dy, dz);
  // External tangent angle offset
  const alpha = Math.acos((rFront - rRear) / dist);

  // Tangent angles around centers (CCW in z-y plane: +z right, +y up)
  // Upper straight run: from front top-tangent to rear top-tangent?
  // Wait: crank rotates +X -> top of chainring moves toward +Z (front), bottom moves toward -Z (rear)
  // In (z, y) plane: rotation around +X by +theta sends (0, 1) -> (+sin(theta), +cos(theta)),
  // which is CLOCKWISE in (z=right, y=up) plane!
  const angTop = baseAngle + Math.PI - alpha;
  const angBot = baseAngle - Math.PI + alpha;

  // Front arc goes clockwise from angTop down to angBot around cFront
  // Wait: let's compute exact tangent angles cleanly:
  // Normal pointing outward from center on top tangent: nTop has angle baseAngle + (Math.PI - alpha) -> wait:
  // If rFront > rRear, top tangent slopes slightly down toward rear, so outward normal points slightly backward (toward -z, +y).
  // Specifically dot(n, (cFront - cRear)/dist) = -(rFront - rRear)/dist = -cos(alpha) => angle = baseAngle + (Math.PI - alpha).
  const nTopAng = baseAngle + (Math.PI - alpha);
  const nBotAng = baseAngle - (Math.PI - alpha);

  // Check clockwise arc around Front from nTopAng to nBotAng:
  // Wrap diff CW into (0, 2pi)
  const cwDiff = (from: number, to: number) => {
    let d = (from - to) % (Math.PI * 2);
    if (d <= 0) d += Math.PI * 2;
    return d;
  };

  const frontSweep = cwDiff(nTopAng, nBotAng);
  const rearSweep = cwDiff(nBotAng, nTopAng);

  const pFTop = new THREE.Vector2(cFront.x + Math.cos(nTopAng) * rFront, cFront.y + Math.sin(nTopAng) * rFront);
  const pFBot = new THREE.Vector2(cFront.x + Math.cos(nBotAng) * rFront, cFront.y + Math.sin(nBotAng) * rFront);
  const pRTop = new THREE.Vector2(cRear.x + Math.cos(nTopAng) * rRear, cRear.y + Math.sin(nTopAng) * rRear);
  const pRBot = new THREE.Vector2(cRear.x + Math.cos(nBotAng) * rRear, cRear.y + Math.sin(nBotAng) * rRear);

  const lenFrontArc = frontSweep * rFront;
  const lenBotRun = pFBot.distanceTo(pRBot);
  const lenRearArc = rearSweep * rRear;
  const lenTopRun = pRTop.distanceTo(pFTop);
  const totalLength = lenFrontArc + lenBotRun + lenRearArc + lenTopRun;

  return {
    totalLength,
    sample(sRaw: number, outPos: THREE.Vector3, outTan: THREE.Vector3) {
      let s = ((sRaw % totalLength) + totalLength) % totalLength;
      if (s < lenFrontArc) {
        const a = nTopAng - s / rFront;
        outPos.set(CHAIN_X, cFront.y + Math.sin(a) * rFront, cFront.x + Math.cos(a) * rFront);
        // CW tangent: (sin(a), -cos(a)) in (z, y)
        outTan.set(0, -Math.cos(a), Math.sin(a)).normalize();
      } else if (s < lenFrontArc + lenBotRun) {
        const u = (s - lenFrontArc) / lenBotRun;
        const z = pFBot.x + (pRBot.x - pFBot.x) * u;
        const y = pFBot.y + (pRBot.y - pFBot.y) * u;
        outPos.set(CHAIN_X, y, z);
        outTan.set(0, pRBot.y - pFBot.y, pRBot.x - pFBot.x).normalize();
      } else if (s < lenFrontArc + lenBotRun + lenRearArc) {
        const sr = s - lenFrontArc - lenBotRun;
        const a = nBotAng - sr / rRear;
        outPos.set(CHAIN_X, cRear.y + Math.sin(a) * rRear, cRear.x + Math.cos(a) * rRear);
        outTan.set(0, -Math.cos(a), Math.sin(a)).normalize();
      } else {
        const u = (s - lenFrontArc - lenBotRun - lenRearArc) / lenTopRun;
        const z = pRTop.x + (pFTop.x - pRTop.x) * u;
        const y = pRTop.y + (pFTop.y - pRTop.y) * u;
        outPos.set(CHAIN_X, y, z);
        outTan.set(0, pFTop.y - pRTop.y, pFTop.x - pRTop.x).normalize();
      }
    }
  };
}

export function createBicycle(): BikeRig {
  const rng = new SeededRNG(202607);
  const heroTextures = getHeroTextures();

  const root = new THREE.Group();
  const frameGroup = new THREE.Group();
  root.add(frameGroup);

  // Materials — richly calibrated to gleam in warm golden-hour morning sunlight & cool cobalt shadows!
  const mintPaintMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#3BB6A6'),
    roughness: 0.20,
    metalness: 0.28,
    clearcoat: 0.95,
    clearcoatRoughness: 0.09,
    sheen: 0.14,
    sheenColor: new THREE.Color('#A8F2DE'),
    sheenRoughness: 0.45
  });

  const chromeMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F2F5F8'),
    roughness: 0.10,
    metalness: 0.96,
    clearcoat: 0.45,
    clearcoatRoughness: 0.06
  });

  const chainMetalMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#6F7780'),
    roughness: 0.30,
    metalness: 0.88
  });

  const leatherMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#FFF4E6'),
    map: cloneHeroTexture(heroTextures.leatherBrown, 2.2, 2.2),
    bumpMap: cloneHeroTexture(heroTextures.leatherBump, 2.2, 2.2),
    bumpScale: 0.0052,
    roughness: 0.44,
    metalness: 0.04,
    clearcoat: 0.24,
    clearcoatRoughness: 0.30,
    sheen: 0.18,
    sheenColor: new THREE.Color('#D69454'),
    sheenRoughness: 0.60
  });

  const gripLeatherMat = createLeatherGripMaterial(heroTextures);

  const rubberMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2B2826'),
    roughness: 0.88,
    metalness: 0.02
  });

  const brassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F8CA52'),
    emissive: new THREE.Color('#8A5208'),
    emissiveIntensity: 0.18,
    roughness: 0.11,
    metalness: 0.96,
    clearcoat: 0.70,
    clearcoatRoughness: 0.07
  });

  const goldPinMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F0D488'),
    roughness: 0.24,
    metalness: 0.72,
    clearcoat: 0.80,
    clearcoatRoughness: 0.12
  });

  const tyreMat = createCreamTyreMaterial();
  const wickerMat = createWickerMaterial(heroTextures);

  // --- FRAME GEOMETRY (classic European step-through city bike) ---
  const seatCluster = new THREE.Vector3(0, 0.70, -0.22);
  const headLow = new THREE.Vector3(0, 0.66, 0.39);
  const headHigh = new THREE.Vector3(0, 0.84, 0.34);
  const rearAxle = new THREE.Vector3(0, WHEEL_RADIUS, REAR_Z);
  const frontAxle = new THREE.Vector3(0, WHEEL_RADIUS, FRONT_Z);

  // Bottom bracket shell
  const bbShell = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.072, 16), mintPaintMat);
  bbShell.rotation.z = Math.PI * 0.5;
  bbShell.position.copy(BB_POS);
  bbShell.castShadow = true;
  frameGroup.add(bbShell);

  // Seat tube + classic vintage gold enamel pinstripe collars
  frameGroup.add(createTubeBetween(BB_POS, seatCluster, 0.017, mintPaintMat));
  const seatDir = new THREE.Vector3().subVectors(seatCluster, BB_POS).normalize();
  for (const frac of [0.38, 0.68]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0178, 0.0178, 0.012, 16), goldPinMat);
    band.position.lerpVectors(BB_POS, seatCluster, frac);
    band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), seatDir);
    frameGroup.add(band);
  }

  // Head tube + chrome headset cups + vintage brass head-tube emblem
  frameGroup.add(createTubeBetween(headLow, headHigh, 0.020, mintPaintMat));
  const headDir = new THREE.Vector3().subVectors(headHigh, headLow).normalize();
  for (const pt of [headLow, headHigh]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.023, 0.014, 16), chromeMat);
    cup.position.copy(pt);
    cup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), headDir);
    frameGroup.add(cup);
  }
  const headBadge = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.036, 16, 1, false, -0.55, 1.1), brassMat);
  headBadge.position.lerpVectors(headLow, headHigh, 0.52);
  headBadge.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), headDir);
  frameGroup.add(headBadge);

  // Lower curved step-through down tube (BB -> headLow)
  frameGroup.add(
    createCurvedTube(
      [
        BB_POS.clone(),
        new THREE.Vector3(0, 0.36, 0.10),
        new THREE.Vector3(0, 0.51, 0.28),
        headLow.clone().add(new THREE.Vector3(0, 0.02, -0.005))
      ],
      0.0175,
      mintPaintMat
    )
  );

  // Upper graceful sweeping step-through tube (mid seat-tube -> headHigh)
  frameGroup.add(
    createCurvedTube(
      [
        new THREE.Vector3(0, 0.51, -0.16),
        new THREE.Vector3(0, 0.50, 0.05),
        new THREE.Vector3(0, 0.64, 0.24),
        headHigh.clone().add(new THREE.Vector3(0, -0.028, 0.008))
      ],
      0.014,
      mintPaintMat
    )
  );

  // Rear chain stays & seat stays
  for (const side of [-1, 1]) {
    frameGroup.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.024, BB_POS.y, BB_POS.z),
        new THREE.Vector3(side * 0.052, rearAxle.y, rearAxle.z),
        0.011,
        mintPaintMat,
        10
      )
    );
    frameGroup.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.018, seatCluster.y - 0.01, seatCluster.z),
        new THREE.Vector3(side * 0.052, rearAxle.y, rearAxle.z),
        0.0095,
        mintPaintMat,
        10
      )
    );
  }

  // Rear fender + ruby tail reflector
  const rearFenderBuilt = buildFender(Math.PI * 0.16, Math.PI * 1.15, mintPaintMat, chromeMat, 0.88);
  const rearFender = rearFenderBuilt.group;
  rearFender.position.copy(rearAxle);
  frameGroup.add(rearFender);

  const tailRefl = new THREE.Mesh(
    new THREE.CylinderGeometry(0.015, 0.017, 0.014, 14),
    new THREE.MeshPhysicalMaterial({
      color: '#DC2626',
      emissive: '#B91C1C',
      emissiveIntensity: 0.42,
      roughness: 0.14,
      clearcoat: 0.90,
      clearcoatRoughness: 0.08
    })
  );
  tailRefl.rotation.x = Math.PI * 0.42;
  tailRefl.position.set(0, rearAxle.y + 0.10, rearAxle.z - WHEEL_RADIUS - 0.018);
  frameGroup.add(tailRefl);

  // Cute mint-teal chain guard plate covering upper front chain
  const guardPts = [
    new THREE.Vector3(CHAIN_X - 0.012, BB_POS.y + 0.098, BB_POS.z + 0.04),
    new THREE.Vector3(CHAIN_X - 0.012, BB_POS.y + 0.088, BB_POS.z - 0.12),
    new THREE.Vector3(CHAIN_X - 0.012, rearAxle.y + 0.055, rearAxle.z + 0.06)
  ];
  frameGroup.add(createCurvedTube(guardPts, 0.012, mintPaintMat, 16, 8));

  // Seatpost & brown leather saddle
  const saddleTop = new THREE.Vector3(0, 0.825, -0.25);
  frameGroup.add(createTubeBetween(seatCluster, new THREE.Vector3(0, 0.78, -0.245), 0.013, chromeMat));
  const saddle = buildSaddle(leatherMat, chromeMat);
  saddle.position.copy(saddleTop);
  frameGroup.add(saddle);

  // --- REAR WHEEL & REAR COG ---
  const rearWheel = buildWheel(tyreMat, chromeMat, brassMat);
  rearWheel.position.copy(rearAxle);
  const rearCog = buildSprocket(REAR_COG_R, 20, chainMetalMat);
  rearCog.position.x = CHAIN_X;
  rearWheel.add(rearCog);
  frameGroup.add(rearWheel);

  const rearHub = new THREE.Object3D();
  rearHub.position.copy(rearAxle);
  frameGroup.add(rearHub);

  // --- CRANKSET, CHAINRING & HORIZONTAL PEDALS ---
  const crankPivot = new THREE.Group();
  crankPivot.position.copy(BB_POS);
  frameGroup.add(crankPivot);

  // Main axle
  const crankAxle = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.175, 12), chromeMat);
  crankAxle.rotation.z = Math.PI * 0.5;
  crankPivot.add(crankAxle);

  // Front chainring
  const chainring = buildSprocket(CHAINRING_R, 44, chromeMat);
  chainring.position.x = CHAIN_X;
  crankPivot.add(chainring);

  // Left crank arm (+X, extends along +Y at crankAngle=0)
  const leftArm = createTubeBetween(
    new THREE.Vector3(0.080, 0, 0),
    new THREE.Vector3(0.084, CRANK_RADIUS, 0),
    0.011,
    chromeMat,
    10
  );
  crankPivot.add(leftArm);

  // Right crank arm (-X, extends along -Y at crankAngle=0, 180 deg out of phase)
  const rightArm = createTubeBetween(
    new THREE.Vector3(-0.080, 0, 0),
    new THREE.Vector3(-0.084, -CRANK_RADIUS, 0),
    0.011,
    chromeMat,
    10
  );
  crankPivot.add(rightArm);

  // Left & Right pedals (counter-rotated each frame so they stay level!)
  const leftPedal = buildPedal(chromeMat, rubberMat);
  leftPedal.position.set(0.138, CRANK_RADIUS, 0);
  crankPivot.add(leftPedal);

  const rightPedal = buildPedal(chromeMat, rubberMat);
  rightPedal.position.set(-0.138, -CRANK_RADIUS, 0);
  crankPivot.add(rightPedal);

  const leftPedalTop = new THREE.Object3D();
  leftPedalTop.position.set(0, 0.014, 0);
  leftPedal.add(leftPedalTop);

  const rightPedalTop = new THREE.Object3D();
  rightPedalTop.position.set(0, 0.014, 0);
  rightPedal.add(rightPedalTop);

  // --- ANIMATED 58-LINK CHAIN ---
  const chainTrack = createChainTrack(
    new THREE.Vector2(BB_POS.z, BB_POS.y),
    CHAINRING_R + 0.002,
    new THREE.Vector2(rearAxle.z, rearAxle.y),
    REAR_COG_R + 0.002
  );
  const LINK_COUNT = 58;
  const linkGeo = new THREE.BoxGeometry(0.009, 0.008, 0.014);
  const chainMesh = new THREE.InstancedMesh(linkGeo, chainMetalMat, LINK_COUNT);
  chainMesh.castShadow = false;
  frameGroup.add(chainMesh);

  // --- STEERED FRONT FORK, FRONT WHEEL, HANDLEBARS, WICKER BASKET & BRASS BELL ---
  // Pivot cleanly around the head tube axis!
  const forkPivot = new THREE.Group();
  forkPivot.position.copy(headLow);
  // Align local +Y of forkPivot with headDir (steerer axis)
  const steererQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), headDir);
  forkPivot.quaternion.copy(steererQuat);
  frameGroup.add(forkPivot);

  // Helper container inside forkPivot that restores standard frame coordinates (so we build in intuitive frame coords!)
  const forkContent = new THREE.Group();
  forkContent.quaternion.copy(steererQuat).invert();
  forkContent.position.copy(headLow).negate().applyQuaternion(forkContent.quaternion);
  // Wait: let's compute exact inverse transform from forkPivot back to frame space cleanly!
  // For any point P_frame: P_local = steererQuat^-1 * (P_frame - headLow).
  // So a group with quaternion = steererQuat^-1 and position = -(steererQuat^-1 * headLow) maps child frame coords directly!
  forkPivot.add(forkContent);

  // Curved front fork blades
  const forkCrown = headLow.clone().add(new THREE.Vector3(0, -0.025, 0.008));
  for (const side of [-1, 1]) {
    forkContent.add(
      createCurvedTube(
        [
          forkCrown.clone().add(new THREE.Vector3(side * 0.022, 0, 0)),
          new THREE.Vector3(side * 0.048, 0.50, 0.455),
          new THREE.Vector3(side * 0.050, frontAxle.y, frontAxle.z)
        ],
        0.012,
        mintPaintMat,
        18,
        10
      )
    );
  }
  // Fork crown shoulder bar
  forkContent.add(
    createTubeBetween(
      forkCrown.clone().add(new THREE.Vector3(-0.032, 0, 0)),
      forkCrown.clone().add(new THREE.Vector3(0.032, 0, 0)),
      0.015,
      mintPaintMat,
      10
    )
  );

  // Front wheel + front fender
  const frontWheel = buildWheel(tyreMat, chromeMat, brassMat);
  frontWheel.position.copy(frontAxle);
  forkContent.add(frontWheel);

  const frontHub = new THREE.Object3D();
  frontHub.position.copy(frontAxle);
  forkContent.add(frontHub);

  // Classic European city front fender: short sleek visor in front of fork crown (0.38π) wrapping neatly behind wheel (1.00π)
  const frontFenderBuilt = buildFender(Math.PI * 0.38, Math.PI * 1.00, mintPaintMat, chromeMat, 0.88);
  const frontFender = frontFenderBuilt.group;
  frontFender.position.copy(frontAxle);
  forkContent.add(frontFender);

  // Track ALL painted frame & cloned fender materials so Garage paint jobs repaint the entire bicycle uniformly!
  const paintedMaterials: THREE.MeshPhysicalMaterial[] = [
    mintPaintMat,
    rearFenderBuilt.fenderMat,
    frontFenderBuilt.fenderMat
  ];
  const classicMintColor = new THREE.Color('#3BB6A6');
  const classicMintSheen = new THREE.Color('#A8F2DE');
  const targetPaintColor = new THREE.Color('#3BB6A6');
  const targetPaintSheen = new THREE.Color('#A8F2DE');
  let activePaintKey = 'classic-cinema';

  // Chrome quill stem & swept-back city handlebars
  const stemTop = new THREE.Vector3(0, 0.96, 0.305);
  const stemClamp = new THREE.Vector3(0, 0.965, 0.355);
  forkContent.add(createTubeBetween(headHigh, stemTop, 0.012, chromeMat));
  forkContent.add(createTubeBetween(stemTop, stemClamp, 0.012, chromeMat));

  // Swept-back classic European city handlebar (~42° graceful sweep so brown leather grips & frog's curled hands read clearly!)
  const leftGripInner = new THREE.Vector3(0.226, 0.967, 0.284);
  const leftGripOuter = new THREE.Vector3(0.310, 0.953, 0.204);
  const rightGripInner = new THREE.Vector3(-0.226, 0.967, 0.284);
  const rightGripOuter = new THREE.Vector3(-0.310, 0.953, 0.204);

  const barPts: THREE.Vector3[] = [
    new THREE.Vector3(-0.305, 0.954, 0.209),
    rightGripInner.clone(),
    new THREE.Vector3(-0.195, 0.972, 0.313),
    new THREE.Vector3(-0.120, 0.973, 0.348),
    stemClamp.clone(),
    new THREE.Vector3(0.120, 0.973, 0.348),
    new THREE.Vector3(0.195, 0.972, 0.313),
    leftGripInner.clone(),
    new THREE.Vector3(0.305, 0.954, 0.209)
  ];
  forkContent.add(createCurvedTube(barPts, 0.0115, chromeMat, 44, 12));

  // Stitched brown leather handgrips with chrome inner collars, burnished brass end-plugs & exact oriented grip anchors
  const buildGripAssembly = (
    side: 1 | -1,
    inner: THREE.Vector3,
    outer: THREE.Vector3
  ): THREE.Object3D => {
    const gripTube = createTubeBetween(inner, outer, 0.0165, gripLeatherMat, 16);
    forkContent.add(gripTube);

    const outward = new THREE.Vector3().subVectors(outer, inner).normalize();
    const tubeQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), outward);

    // Inner chrome grip collar ring
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0176, 0.0176, 0.011, 16), chromeMat);
    collar.position.copy(inner).addScaledVector(outward, 0.003);
    collar.quaternion.copy(tubeQuat);
    collar.castShadow = true;
    forkContent.add(collar);

    // Outer turned brass bar-end plug
    const endCap = new THREE.Mesh(new THREE.SphereGeometry(0.0168, 14, 10), brassMat);
    endCap.scale.set(1.0, 0.55, 1.0);
    endCap.position.copy(outer);
    endCap.quaternion.copy(tubeQuat);
    endCap.castShadow = true;
    forkContent.add(endCap);

    // Exact right-handed grip anchor frame (inherits fork steering, frame lean & road yaw automatically!):
    //   origin = exact center of stitched leather grip tube
    //   +Z     = forward-outward perpendicular to grip (direction fingers curl OVER & down around grip)
    //   +Y     = up perpendicular to grip (dorsal back of hand / knuckles)
    //   +X     = along grip toward rider's left (so side * +X is always outward/pinky, side * -X is inward/thumb)
    const eX = outward.clone().multiplyScalar(side);
    const eZ = new THREE.Vector3().crossVectors(eX, new THREE.Vector3(0, 1, 0)).normalize();
    const eY = new THREE.Vector3().crossVectors(eZ, eX).normalize();
    const basis = new THREE.Matrix4().makeBasis(eX, eY, eZ);

    const anchor = new THREE.Object3D();
    anchor.position.lerpVectors(inner, outer, 0.45);
    anchor.quaternion.setFromRotationMatrix(basis);
    forkContent.add(anchor);
    return anchor;
  };

  const leftGrip = buildGripAssembly(1, leftGripInner, leftGripOuter);
  const rightGrip = buildGripAssembly(-1, rightGripInner, rightGripOuter);

  // Front wicker basket with glossy red apples (sits cleanly low so frog face is never obscured!)
  const basket = buildWickerBasketWithApples(wickerMat, leatherMat, chromeMat, brassMat, heroTextures, rng);
  basket.position.set(0, 0.70, 0.48);
  forkContent.add(basket);

  // Basket mounting struts down to front axle & stem
  for (const side of [-1, 1]) {
    forkContent.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.055, frontAxle.y, frontAxle.z),
        new THREE.Vector3(side * 0.072, 0.705, 0.48),
        0.0042,
        chromeMat,
        6
      )
    );
    forkContent.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.075, 0.875, 0.37),
        new THREE.Vector3(side * 0.075, 0.965, 0.35),
        0.0042,
        chromeMat,
        6
      )
    );
  }

  // Little classic vintage chrome headlight mounted beneath basket front for extra charm
  const lampGroup = new THREE.Group();
  lampGroup.position.set(0, 0.67, 0.56);
  const lampBody = new THREE.Mesh(new THREE.SphereGeometry(0.032, 16, 12), chromeMat);
  lampBody.scale.set(0.95, 0.95, 1.3);
  lampGroup.add(lampBody);
  const lampBezel = new THREE.Mesh(new THREE.TorusGeometry(0.0285, 0.0042, 10, 22), chromeMat);
  lampBezel.position.z = 0.039;
  lampGroup.add(lampBezel);
  const lampGlass = new THREE.Mesh(
    new THREE.CircleGeometry(0.027, 16),
    new THREE.MeshPhysicalMaterial({
      color: '#FFFBEB',
      emissive: '#FFDF84',
      emissiveIntensity: 0.56,
      roughness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05
    })
  );
  lampGlass.position.z = 0.0405;
  lampGroup.add(lampGlass);
  forkContent.add(lampGroup);

  // --- LITTLE BRASS BELL (mounted cleanly on rider's LEFT chrome handlebar bend beside grip collar, catches bloom!) ---
  const bellGroup = new THREE.Group();
  bellGroup.position.set(0.152, 0.993, 0.338);
  forkContent.add(bellGroup);

  const bellClamp = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.022, 12), chromeMat);
  bellClamp.rotation.z = Math.PI * 0.45;
  bellClamp.position.y = -0.018;
  bellGroup.add(bellClamp);

  const bellDomeGeo = new THREE.SphereGeometry(0.031, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const bellDome = new THREE.Mesh(bellDomeGeo, brassMat);
  bellDome.castShadow = true;
  bellGroup.add(bellDome);

  const bellTopScrew = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.006, 0.008, 10), brassMat);
  bellTopScrew.position.y = 0.032;
  bellGroup.add(bellTopScrew);

  const bellStriker = new THREE.Group();
  bellStriker.position.set(0, 0.005, 0);
  const strikerArm = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.006, 0.012), chromeMat);
  strikerArm.position.set(0.024, 0, -0.018);
  bellStriker.add(strikerArm);
  bellGroup.add(bellStriker);

  const bellPos = new THREE.Object3D();
  bellPos.position.set(0, 0.02, 0);
  bellGroup.add(bellPos);

  // =========================================================================
  // PRE-ALLOCATED 3D GARAGE UPGRADE ATTACHMENTS (ZERO runtime GC allocations!)
  // =========================================================================
  const uUpgradeTime = uniform(0.0);
  const uBoostFlare = uniform(0.0);
  const uShieldPulse = uniform(1.0);
  const uMagnetPulse = uniform(0.0);

  const anodizedTealMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#1B5E6B'),
    roughness: 0.24,
    metalness: 0.88,
    clearcoat: 0.72,
    clearcoatRoughness: 0.14
  });
  const titaniumGoldMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#F2C14E'),
    emissive: new THREE.Color('#6E4406'),
    emissiveIntensity: 0.14,
    roughness: 0.16,
    metalness: 0.96,
    clearcoat: 0.88,
    clearcoatRoughness: 0.07
  });
  const emeraldJewelMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#10D88A'),
    emissive: new THREE.Color('#06B870'),
    emissiveIntensity: 0.95,
    roughness: 0.06,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04
  });
  const magnetRedMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#D62B38'),
    roughness: 0.20,
    metalness: 0.34,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08
  });

  // Helper to generate a clean helical coil spring around local +Y from -len/2 to +len/2
  const makeHelixGeo = (len: number, radius: number, wireR: number, turns: number): THREE.TubeGeometry => {
    const pts: THREE.Vector3[] = [];
    const steps = Math.max(24, turns * 12);
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const a = u * Math.PI * 2 * turns;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, (u - 0.5) * len, Math.sin(a) * radius));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), steps, wireR, 7, false);
  };

  // --- 1. DRIVETRAIN: Twin turbo boost canisters + brass brackets + flaring TSL exhaust nozzles ---
  const driveT1 = new THREE.Group();
  const driveT2 = new THREE.Group();
  const driveT3 = new THREE.Group();
  driveT1.visible = false;
  driveT2.visible = false;
  driveT3.visible = false;
  frameGroup.add(driveT1, driveT2, driveT3);

  const exhaustFlameMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide
  });
  exhaustFlameMat.colorNode = Fn(() => {
    // ConeGeometry apex (tip at -Z after rotateX(-PI/2)) has uv.y=1; nozzle root at z=0 has uv.y=0
    const vCoord = float(1.0).sub(clamp(uv().y, float(0.0), float(1.0)));
    const core = mix(vec3(0.24, 0.90, 1.45), vec3(1.55, 0.96, 0.34), smoothstep(float(0.18), float(0.82), vCoord));
    const flicker = float(0.82).add(sin(uUpgradeTime.mul(42.0).add(vCoord.mul(9.0))).mul(0.18));
    return core.mul(flicker).mul(float(1.15).add(uBoostFlare.mul(0.65)));
  })();
  exhaustFlameMat.opacityNode = Fn(() => {
    const vCoord = float(1.0).sub(clamp(uv().y, float(0.0), float(1.0)));
    const fade = smoothstep(float(0.0), float(0.32), vCoord).mul(smoothstep(float(1.0), float(0.86), vCoord));
    return clamp(fade.mul(uBoostFlare).mul(0.95), float(0.0), float(1.0));
  })();

  const flameGeo = new THREE.ConeGeometry(0.036, 0.28, 12, 1, true);
  flameGeo.rotateX(-Math.PI * 0.5); // tip at -Z, open base near z=0
  flameGeo.translate(0, 0, -0.14);
  const exhaustFlames: THREE.Mesh[] = [];

  for (const side of [-1, 1]) {
    const mount = new THREE.Group();
    mount.position.set(side * 0.118, 0.545, -0.455);
    mount.rotation.x = 0.16; // tilts rear nozzle slightly upward like classic café-racer twin pipes

    // Main brushed chrome canister barrel (T1)
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.24, 16), chromeMat);
    barrel.rotation.x = Math.PI * 0.5;
    barrel.castShadow = true;
    mount.add(barrel);

    // Front streamlined bullet nose cap
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 10), titaniumGoldMat);
    nose.scale.set(1, 1, 1.35);
    nose.position.z = 0.12;
    mount.add(nose);

    // Rear brass nozzle cone
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.034, 0.068, 14), brassMat);
    nozzle.rotation.x = -Math.PI * 0.5;
    nozzle.position.z = -0.145;
    mount.add(nozzle);

    // Glowing inner exhaust ring
    const nozzleGlow = new THREE.Mesh(new THREE.CircleGeometry(0.022, 12), emeraldJewelMat);
    nozzleGlow.rotation.y = Math.PI;
    nozzleGlow.position.z = -0.179;
    mount.add(nozzleGlow);

    // Twin brass strap collars
    for (const sz of [-0.06, 0.07]) {
      const strap = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.018, 16), brassMat);
      strap.rotation.x = Math.PI * 0.5;
      strap.position.z = sz;
      mount.add(strap);
    }

    // Flaring plasma jet cone attached right behind nozzle
    const flame = new THREE.Mesh(flameGeo, exhaustFlameMat);
    flame.position.z = -0.172;
    flame.visible = false;
    mount.add(flame);
    exhaustFlames.push(flame);
    driveT1.add(mount);

    // Physical brass struts bolting canister directly into rear seat stays
    driveT1.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.034, 0.555, -0.355),
        new THREE.Vector3(side * 0.105, 0.552, -0.39),
        0.0052,
        brassMat,
        8
      )
    );
    driveT1.add(
      createTubeBetween(
        new THREE.Vector3(side * 0.044, 0.445, -0.455),
        new THREE.Vector3(side * 0.105, 0.528, -0.505),
        0.0052,
        brassMat,
        8
      )
    );

    // Tier 2 additions: wider anodized collars + flared outer nozzle shroud
    const mount2 = new THREE.Group();
    mount2.position.copy(mount.position);
    mount2.rotation.copy(mount.rotation);
    for (const cz of [-0.01, 0.085]) {
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.040, 0.040, 0.026, 16), anodizedTealMat);
      collar.rotation.x = Math.PI * 0.5;
      collar.position.z = cz;
      mount2.add(collar);
    }
    const shroud = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.044, 0.056, 16, 1, true), brassMat);
    shroud.rotation.x = Math.PI * 0.5;
    shroud.position.z = -0.16;
    mount2.add(shroud);
    driveT2.add(mount2);

    // Tier 3 additions: racing aero mini-fin + triple gilded turbine rings + twin intake cap
    const mount3 = new THREE.Group();
    mount3.position.copy(mount.position);
    mount3.rotation.copy(mount.rotation);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.068, 0.16), titaniumGoldMat);
    fin.position.set(side * 0.028, 0.036, -0.04);
    fin.rotation.z = -side * 0.48;
    mount3.add(fin);
    for (const tz of [-0.095, -0.035, 0.025]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.043, 0.0055, 8, 18), titaniumGoldMat);
      ring.position.z = tz;
      mount3.add(ring);
    }
    const cap3 = new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.005, 8, 14), emeraldJewelMat);
    cap3.position.z = 0.145;
    mount3.add(cap3);
    driveT3.add(mount3);
  }
  // Tier 2 connecting sleek brass rear rack arch spanning cleanly over rear fender
  driveT2.add(
    createCurvedTube(
      [
        new THREE.Vector3(-0.118, 0.585, -0.45),
        new THREE.Vector3(-0.095, 0.725, -0.50),
        new THREE.Vector3(0.0, 0.742, -0.52),
        new THREE.Vector3(0.095, 0.725, -0.50),
        new THREE.Vector3(0.118, 0.585, -0.45)
      ],
      0.007,
      brassMat,
      20,
      8
    )
  );

  // --- 2. SUSPENSION: Brass coil fork shocks + under-seat coil damper ---
  const suspT1 = new THREE.Group();
  const suspT2 = new THREE.Group();
  const suspT3 = new THREE.Group();
  const seatSuspT1 = new THREE.Group();
  const seatSuspT2 = new THREE.Group();
  suspT1.visible = false;
  suspT2.visible = false;
  suspT3.visible = false;
  seatSuspT1.visible = false;
  seatSuspT2.visible = false;
  forkContent.add(suspT1, suspT2, suspT3);
  frameGroup.add(seatSuspT1, seatSuspT2);

  const forkCoilGeo1 = makeHelixGeo(0.145, 0.022, 0.0044, 5);
  const forkCoilGeo3 = makeHelixGeo(0.165, 0.026, 0.0054, 7);
  const seatCoilGeo = makeHelixGeo(0.105, 0.020, 0.0045, 5);

  for (const side of [-1, 1]) {
    const pTop = new THREE.Vector3(side * 0.044, 0.578, 0.422);
    const pBot = new THREE.Vector3(side * 0.050, 0.415, 0.494);
    const mid = new THREE.Vector3().addVectors(pTop, pBot).multiplyScalar(0.5);
    const dir = new THREE.Vector3().subVectors(pTop, pBot).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);

    const coil1 = new THREE.Mesh(forkCoilGeo1, brassMat);
    coil1.position.copy(mid);
    coil1.quaternion.copy(quat);
    coil1.castShadow = true;
    suspT1.add(coil1);

    for (const endPt of [pTop, pBot]) {
      const perch = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.016, 14), brassMat);
      perch.position.copy(endPt);
      perch.quaternion.copy(quat);
      suspT1.add(perch);
    }

    // Tier 2: anodized compression collar + sleek piggyback mini-reservoir cylinder behind fork leg
    const res = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.088, 12), anodizedTealMat);
    res.position.set(side * 0.072, 0.525, 0.416);
    res.quaternion.copy(quat);
    suspT2.add(res);
    const resCap = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.014, 12), titaniumGoldMat);
    resCap.position.set(side * 0.072, 0.568, 0.398);
    resCap.quaternion.copy(quat);
    suspT2.add(resCap);

    // Tier 3: heavier gleaming golden coil + twin anodized clamp rings
    const coil3 = new THREE.Mesh(forkCoilGeo3, titaniumGoldMat);
    coil3.position.copy(mid);
    coil3.quaternion.copy(quat);
    coil3.castShadow = true;
    suspT3.add(coil3);
    for (const frac of [0.18, 0.82]) {
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.030, 0.030, 0.015, 16), anodizedTealMat);
      collar.position.lerpVectors(pBot, pTop, frac);
      collar.quaternion.copy(quat);
      suspT3.add(collar);
    }
  }

  // Under-seat coil shock damper (links seat tube cluster cleanly to rear seat-stay bridge!)
  const seatShockA = new THREE.Vector3(0, 0.692, -0.228);
  const seatShockB = new THREE.Vector3(0, 0.565, -0.352);
  const shockMid = new THREE.Vector3().addVectors(seatShockA, seatShockB).multiplyScalar(0.5);
  const shockDir = new THREE.Vector3().subVectors(seatShockA, seatShockB).normalize();
  const shockQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), shockDir);
  seatSuspT1.add(createTubeBetween(seatShockA, seatShockB, 0.0085, chromeMat, 10));
  const seatCoil = new THREE.Mesh(seatCoilGeo, brassMat);
  seatCoil.position.copy(shockMid);
  seatCoil.quaternion.copy(shockQuat);
  seatSuspT1.add(seatCoil);
  seatSuspT1.add(
    createTubeBetween(
      new THREE.Vector3(-0.035, 0.565, -0.352),
      new THREE.Vector3(0.035, 0.565, -0.352),
      0.008,
      brassMat,
      8
    )
  );
  const seatCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.022, 14), anodizedTealMat);
  seatCollar.position.lerpVectors(seatShockB, seatShockA, 0.78);
  seatCollar.quaternion.copy(shockQuat);
  seatSuspT2.add(seatCollar);

  // --- 3. BELL: Ornate twin-dome concert brass bell + emerald jewel cap + gilded crest ---
  const bellT1 = new THREE.Group();
  const bellT2 = new THREE.Group();
  const bellT3 = new THREE.Group();
  bellT1.visible = false;
  bellT2.visible = false;
  bellT3.visible = false;
  bellGroup.add(bellT1, bellT2, bellT3);

  const bellSkirt = new THREE.Mesh(new THREE.TorusGeometry(0.0385, 0.0045, 8, 22), titaniumGoldMat);
  bellSkirt.rotation.x = Math.PI * 0.5;
  bellSkirt.position.y = -0.005;
  bellT1.add(bellSkirt);

  const emeraldCap = new THREE.Mesh(new THREE.OctahedronGeometry(0.0115, 1), emeraldJewelMat);
  emeraldCap.scale.set(1.0, 0.85, 1.0);
  emeraldCap.position.y = 0.044;
  bellT1.add(emeraldCap);

  // Tier 2: Twin concert dome mounted on curved brass yoke bridge
  const yoke = createTubeBetween(
    new THREE.Vector3(-0.012, -0.008, 0.002),
    new THREE.Vector3(-0.056, -0.010, 0.014),
    0.0052,
    brassMat,
    8
  );
  bellT2.add(yoke);
  const twinDome = new THREE.Mesh(bellDomeGeo, titaniumGoldMat);
  twinDome.scale.setScalar(0.95);
  twinDome.position.set(-0.056, -0.004, 0.014);
  twinDome.castShadow = true;
  bellT2.add(twinDome);
  const twinJewel = new THREE.Mesh(new THREE.OctahedronGeometry(0.009, 1), emeraldJewelMat);
  twinJewel.position.set(-0.056, 0.032, 0.014);
  bellT2.add(twinJewel);

  // Tier 3: Gilded crest crown ring + twin mini brass wing flares + emerald aura halo
  const crestRing = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0038, 8, 18), titaniumGoldMat);
  crestRing.rotation.x = Math.PI * 0.5;
  crestRing.position.y = 0.039;
  bellT3.add(crestRing);
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.003, 6, 22), emeraldJewelMat);
  haloRing.rotation.x = Math.PI * 0.5;
  haloRing.position.y = 0.006;
  bellT3.add(haloRing);
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.009, 0.005), titaniumGoldMat);
    wing.position.set(side * 0.026, 0.045, 0);
    wing.rotation.z = side * 0.48;
    bellT3.add(wing);
  }

  // --- 4. MAGNET: Red & brass horseshoe magnet charm mounted neatly on wicker basket front edge ---
  const magnetT1 = new THREE.Group();
  const magnetT2 = new THREE.Group();
  const magnetT3 = new THREE.Group();
  magnetT1.visible = false;
  magnetT2.visible = false;
  magnetT3.visible = false;
  magnetT1.position.set(0, 0.148, 0.118);
  magnetT1.rotation.x = 0.22;
  basket.add(magnetT1);
  magnetT1.add(magnetT2, magnetT3);

  const magPts: THREE.Vector3[] = [];
  magPts.push(new THREE.Vector3(-0.028, 0.042, 0));
  magPts.push(new THREE.Vector3(-0.028, 0.004, 0));
  for (let i = 1; i <= 12; i++) {
    const a = Math.PI + (i / 12) * Math.PI;
    magPts.push(new THREE.Vector3(Math.cos(a) * 0.028, 0.004 + Math.sin(a) * 0.028, 0));
  }
  magPts.push(new THREE.Vector3(0.028, 0.042, 0));
  const horseshoe = createCurvedTube(magPts, 0.0085, magnetRedMat, 26, 10);
  magnetT1.add(horseshoe);

  // Brass mounting clasp securing magnet directly to the wicker basket front weave
  const magClasp = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.018, 0.022), brassMat);
  magClasp.position.set(0, -0.020, -0.009);
  magnetT1.add(magClasp);

  const magnetTipMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#E8EEF4'),
    emissive: new THREE.Color('#38BDF8'),
    emissiveIntensity: 0.12,
    roughness: 0.14,
    metalness: 0.94,
    clearcoat: 0.8
  });
  for (const side of [-1, 1]) {
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.0092, 0.0092, 0.022, 12), magnetTipMat);
    tip.position.set(side * 0.028, 0.048, 0);
    magnetT1.add(tip);
  }

  const magnetAuraMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide
  });
  magnetAuraMat.colorNode = Fn(() => {
    return vec3(0.56, 0.90, 1.0);
  })();
  magnetAuraMat.opacityNode = Fn(() => clamp(uMagnetPulse.mul(0.24), float(0.0), float(0.24)))();

  const auraRing2 = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.0022, 8, 28), magnetAuraMat);
  auraRing2.position.set(0, 0.032, 0.002);
  magnetT2.add(auraRing2);

  const auraRing3 = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.0024, 8, 32), magnetAuraMat);
  auraRing3.position.set(0, 0.034, 0.002);
  auraRing3.rotation.y = 0.28;
  magnetT3.add(auraRing3);

  // --- 5. ARMOR: Curved gilded front bumper + wheel hub guards + TSL Fresnel Energy Bubble Shield ---
  const armorT1 = new THREE.Group();
  const armorT2 = new THREE.Group();
  const armorT3 = new THREE.Group();
  const rearArmorT1 = new THREE.Group();
  const rearArmorT2 = new THREE.Group();
  armorT1.visible = false;
  armorT2.visible = false;
  armorT3.visible = false;
  rearArmorT1.visible = false;
  rearArmorT2.visible = false;
  forkContent.add(armorT1, armorT2, armorT3);
  frameGroup.add(rearArmorT1, rearArmorT2);

  // Graceful gilded wraparound bumper rail around wicker basket front (clear of tyre & frog face!)
  armorT1.add(
    createCurvedTube(
      [
        new THREE.Vector3(-0.078, 0.705, 0.48),
        new THREE.Vector3(-0.188, 0.728, 0.545),
        new THREE.Vector3(-0.172, 0.735, 0.628),
        new THREE.Vector3(0.0, 0.738, 0.652),
        new THREE.Vector3(0.172, 0.735, 0.628),
        new THREE.Vector3(0.188, 0.728, 0.545),
        new THREE.Vector3(0.078, 0.705, 0.48)
      ],
      0.010,
      titaniumGoldMat,
      36,
      10
    )
  );
  // Tier 2 lower curved front-tyre bull-bar (3.5cm ahead of frontmost tyre lip z=0.870 -> zero clip!)
  armorT2.add(
    createCurvedTube(
      [
        new THREE.Vector3(-0.058, frontAxle.y, frontAxle.z),
        new THREE.Vector3(-0.095, frontAxle.y + 0.04, 0.74),
        new THREE.Vector3(-0.068, frontAxle.y + 0.06, 0.905),
        new THREE.Vector3(0.0, frontAxle.y + 0.06, 0.918),
        new THREE.Vector3(0.068, frontAxle.y + 0.06, 0.905),
        new THREE.Vector3(0.095, frontAxle.y + 0.04, 0.74),
        new THREE.Vector3(0.058, frontAxle.y, frontAxle.z)
      ],
      0.0085,
      titaniumGoldMat,
      32,
      8
    )
  );
  // Tier 3 upper headlight guard hoop + crest shield plate
  armorT3.add(
    createCurvedTube(
      [
        new THREE.Vector3(-0.145, 0.735, 0.63),
        new THREE.Vector3(-0.088, 0.805, 0.652),
        new THREE.Vector3(0.0, 0.818, 0.660),
        new THREE.Vector3(0.088, 0.805, 0.652),
        new THREE.Vector3(0.145, 0.735, 0.63)
      ],
      0.007,
      brassMat,
      20,
      8
    )
  );

  // Wheel hub guards & axle spinner cones (front + rear)
  const addHubGuards = (
    targetT1: THREE.Group,
    targetT2: THREE.Group,
    axle: THREE.Vector3
  ) => {
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.032, 12), titaniumGoldMat);
      cap.rotation.z = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      cap.position.set(side * 0.066, axle.y, axle.z);
      targetT1.add(cap);

      const disc = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.0055, 8, 18), brassMat);
      disc.rotation.y = Math.PI * 0.5;
      disc.position.set(side * 0.055, axle.y, axle.z);
      targetT1.add(disc);

      // Tier 2 larger spoke-shield plate guard
      const shieldPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.006, 18), titaniumGoldMat);
      shieldPlate.rotation.z = Math.PI * 0.5;
      shieldPlate.position.set(side * 0.052, axle.y, axle.z);
      targetT2.add(shieldPlate);
    }
  };
  addHubGuards(armorT1, armorT2, frontAxle);
  addHubGuards(rearArmorT1, rearArmorT2, rearAxle);

  // Sleek Teal-and-Gold Enamel Shield Crest mounted cleanly on front basket bumper (shown in 'idle' when Armor >= L2 — zero bubble clutter!)
  const shieldCrest = new THREE.Group();
  shieldCrest.position.set(0, 0.758, 0.656);
  shieldCrest.visible = false;
  forkContent.add(shieldCrest);

  const shieldShape = new THREE.Shape();
  shieldShape.moveTo(0, 0.036);
  shieldShape.quadraticCurveTo(0.028, 0.034, 0.030, 0.018);
  shieldShape.quadraticCurveTo(0.028, -0.016, 0, -0.038);
  shieldShape.quadraticCurveTo(-0.028, -0.016, -0.030, 0.018);
  shieldShape.quadraticCurveTo(-0.028, 0.034, 0, 0.036);

  const crestGoldGeo = new THREE.ExtrudeGeometry(shieldShape, {
    depth: 0.007,
    bevelEnabled: true,
    bevelThickness: 0.0022,
    bevelSize: 0.0022,
    bevelSegments: 2
  });
  crestGoldGeo.center();
  const crestGoldFrame = new THREE.Mesh(crestGoldGeo, titaniumGoldMat);
  crestGoldFrame.castShadow = false;
  shieldCrest.add(crestGoldFrame);

  const crestEnamelMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#14968E'),
    emissive: new THREE.Color('#32E0CC'),
    emissiveIntensity: 0.14,
    roughness: 0.14,
    metalness: 0.28,
    clearcoat: 0.96,
    clearcoatRoughness: 0.06
  });
  const crestInlay = new THREE.Mesh(crestGoldGeo, crestEnamelMat);
  crestInlay.scale.set(0.76, 0.78, 0.55);
  crestInlay.position.z = 0.0042;
  shieldCrest.add(crestInlay);

  // Embossed tiny golden chevron emblem centered inside the teal enamel escutcheon
  for (const side of [-1, 1]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.017, 0.0045, 0.004), titaniumGoldMat);
    bar.position.set(side * 0.006, 0.002, 0.0072);
    bar.rotation.z = side * 0.52;
    shieldCrest.add(bar);
  }

  // Sleek translucent Fresnel Energy Shell (ONLY shown on 'pulse' or Garage 'preview' — normal blending, Fresnel power 5, opacity <= 0.34, fades out below y = 0.35!)
  const shieldGeo = new THREE.SphereGeometry(1.0, 40, 28);
  const shieldMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide
  });
  shieldMat.colorNode = Fn(() => {
    const nDotV = abs(dot(normalize(normalView), normalize(positionViewDirection)));
    const fresnel = pow(clamp(float(1.0).sub(nDotV), float(0.0), float(1.0)), float(5.0));
    const wave = sin(positionLocal.y.mul(12.0).sub(uUpgradeTime.mul(3.4))).mul(0.5).add(0.5);
    return mix(vec3(0.20, 0.86, 0.98), vec3(0.76, 0.98, 0.94), fresnel.mul(0.6).add(wave.mul(0.25)));
  })();
  shieldMat.opacityNode = Fn(() => {
    const nDotV = abs(dot(normalize(normalView), normalize(positionViewDirection)));
    const fresnel = pow(clamp(float(1.0).sub(nDotV), float(0.0), float(1.0)), float(5.0));
    const wave = float(0.78).add(sin(positionLocal.y.mul(10.0).sub(uUpgradeTime.mul(3.0))).mul(0.22));
    // Vertical fade-out strictly below y = 0.35m in bike frame coordinates (bubble center y = 0.94, scaleY = 0.89)
    const bikeY = positionLocal.y.mul(0.89).add(0.94);
    const vertFade = smoothstep(float(0.35), float(0.62), bikeY);
    return clamp(fresnel.mul(wave).mul(0.34), float(0.0), float(0.34)).mul(vertFade).mul(uShieldPulse);
  })();

  const shieldBubble = new THREE.Mesh(shieldGeo, shieldMat);
  shieldBubble.position.set(0, 0.94, 0.0);
  shieldBubble.scale.set(0.74, 0.89, 1.04);
  shieldBubble.visible = false;
  shieldBubble.renderOrder = 4;
  frameGroup.add(shieldBubble);

  // --- HERO BIKE GROUND CONTACT SHADOWS (2 soft radial quads under front & rear tyres; hidden in Cinema Mode!) ---
  const uContactShadowOpacity = uniform(0.68);
  const contactShadowGroup = new THREE.Group();
  contactShadowGroup.visible = false;
  root.add(contactShadowGroup);

  const contactShadowMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide
  });
  // Deep near-black cool shadow in linear HDR space so tyre contact shadow is strictly darker than shaded cobbles!
  contactShadowMat.colorNode = vec3(0.008, 0.008, 0.012);
  contactShadowMat.opacityNode = Fn(() => {
    const d = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
    const falloff = smoothstep(float(1.0), float(0.12), d);
    return falloff.mul(falloff).mul(uContactShadowOpacity);
  })();

  const rearShadowGeo = new THREE.PlaneGeometry(0.62, 1.05);
  rearShadowGeo.rotateX(-Math.PI * 0.5);
  const rearContactShadow = new THREE.Mesh(rearShadowGeo, contactShadowMat);
  rearContactShadow.position.set(0, 0, REAR_Z);
  rearContactShadow.renderOrder = 1;
  contactShadowGroup.add(rearContactShadow);

  const frontShadowGeo = new THREE.PlaneGeometry(0.62, 1.05);
  frontShadowGeo.rotateX(-Math.PI * 0.5);
  const frontContactShadow = new THREE.Mesh(frontShadowGeo, contactShadowMat);
  frontContactShadow.position.set(0, 0, FRONT_Z);
  frontContactShadow.renderOrder = 1;
  contactShadowGroup.add(frontContactShadow);

  let activeBellTier = 0;
  let activeMagnetTier = 0;
  let activeArmorTier = 0;
  let carveLeanBlend = 0;
  let storedCarveLeanTier = 0;
  let prevKinT = -1;
  let effectiveRollVal = 0;
  let steerAngleVal = 0;

  // Reusable temporaries for chain update
  const tmpPos = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);
  const tmpQuat = new THREE.Quaternion();
  const tmpMat = new THREE.Matrix4();
  const unitScale = new THREE.Vector3(1, 1, 1);
  const steerLocalQuat = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);

  function update(kin: BikeKinematics, bellFlick: number, carveLeanTier?: number): void {
    // 1. Place bike on road S-curve
    root.position.set(kin.x, 0, kin.z);
    root.rotation.set(0, kin.yaw, 0);

    // 2. Bank / lean into the turn around road contact axis (+Z)
    // Deep Carve Lean (Game Mode only): smoothly deepen max roll lean from 0.38 -> 0.46 rad at carveLeanTier >= 2!
    if (carveLeanTier === undefined && activePaintKey === 'classic-cinema') {
      carveLeanBlend = 0;
      effectiveRollVal = kin.roll;
    } else {
      const tier = carveLeanTier !== undefined ? carveLeanTier : storedCarveLeanTier;
      const dtStep = prevKinT >= 0 && kin.t >= prevKinT ? Math.min(0.05, kin.t - prevKinT) : 1 / 60;
      prevKinT = kin.t;
      const targetBlend = tier >= 3 ? 1.0 : tier >= 2 ? 0.65 : 0.0;
      carveLeanBlend += (targetBlend - carveLeanBlend) * (1 - Math.exp(-10.0 * dtStep));
      if (carveLeanBlend < 1e-4 && targetBlend === 0) carveLeanBlend = 0;
      const maxLean = 0.38 + (0.46 - 0.38) * carveLeanBlend;
      const leanScale = maxLean / 0.38;
      effectiveRollVal =
        carveLeanBlend > 0
          ? Math.max(-maxLean, Math.min(maxLean, kin.roll * leanScale))
          : kin.roll;
    }
    frameGroup.rotation.set(0, 0, effectiveRollVal);

    // 3. Steer front fork around head-tube axis
    steerAngleVal = kin.steer;
    steerLocalQuat.setFromAxisAngle(yAxis, kin.steer);
    forkPivot.quaternion.copy(steererQuat).multiply(steerLocalQuat);

    // 4. Spin wheels strictly matching exact ground arc length (ZERO sliding!)
    rearWheel.rotation.x = kin.wheelAngle;
    frontWheel.rotation.x = kin.wheelAngle;

    // 5. Turn crank & counter-rotate pedals so platforms stay level
    crankPivot.rotation.x = kin.crankAngle;
    leftPedal.rotation.x = -kin.crankAngle;
    rightPedal.rotation.x = -kin.crankAngle;

    // 6. Advance every chain link along the stadium loop matching exact chainring linear travel!
    const travel = kin.crankAngle * (CHAINRING_R + 0.002);
    const spacing = chainTrack.totalLength / LINK_COUNT;
    for (let i = 0; i < LINK_COUNT; i++) {
      chainTrack.sample(i * spacing + travel, tmpPos, tmpTan);
      tmpQuat.setFromUnitVectors(zAxis, tmpTan);
      tmpMat.compose(tmpPos, tmpQuat, unitScale);
      chainMesh.setMatrixAt(i, tmpMat);
    }
    chainMesh.instanceMatrix.needsUpdate = true;

    // 7. Brass bell striker & warm golden halation glint pulse when ringing!
    const bellBaseScale = activeBellTier >= 1 ? 1.24 : 1.0;
    bellStriker.rotation.y = -0.35 * bellFlick;
    brassMat.emissiveIntensity = 0.18 + 1.55 * bellFlick;
    bellDome.scale.setScalar(bellBaseScale * (1.0 + 0.04 * bellFlick));
    if (activeBellTier >= 1) {
      emeraldJewelMat.emissiveIntensity = 0.95 + 1.85 * bellFlick;
    }

    root.updateMatrixWorld(true);
  }

  function applyUpgrades(
    upgrades: UpgradeState | null,
    shieldMode: ShieldVisualMode,
    shieldFlash: number,
    boostActive: number,
    elapsed: number,
    jumpY = 0,
    carveLeanTier?: number
  ): void {
    uUpgradeTime.value = elapsed;

    if (upgrades === null) {
      // Cinema Mode: 100% unchanged classic mint bike, zero upgrade attachments, zero shield crest/bubble, zero contact shadow!
      carveLeanBlend = 0;
      storedCarveLeanTier = 0;
      prevKinT = -1;
      if (activePaintKey !== 'classic-cinema') {
        for (let i = 0; i < paintedMaterials.length; i++) {
          const pm = paintedMaterials[i];
          pm.color.copy(classicMintColor);
          pm.roughness = 0.20;
          pm.metalness = 0.28;
          pm.clearcoat = 0.95;
          pm.clearcoatRoughness = 0.09;
          pm.sheen = 0.14;
          pm.sheenColor.copy(classicMintSheen);
          pm.emissive.set('#000000');
          pm.emissiveIntensity = 0;
        }
        activePaintKey = 'classic-cinema';
      }
      activeBellTier = 0;
      activeMagnetTier = 0;
      activeArmorTier = 0;

      driveT1.visible = false;
      driveT2.visible = false;
      driveT3.visible = false;
      suspT1.visible = false;
      suspT2.visible = false;
      suspT3.visible = false;
      seatSuspT1.visible = false;
      seatSuspT2.visible = false;
      bellT1.visible = false;
      bellT2.visible = false;
      bellT3.visible = false;
      magnetT1.visible = false;
      magnetT2.visible = false;
      magnetT3.visible = false;
      armorT1.visible = false;
      armorT2.visible = false;
      armorT3.visible = false;
      rearArmorT1.visible = false;
      rearArmorT2.visible = false;
      shieldCrest.visible = false;
      shieldBubble.visible = false;
      contactShadowGroup.visible = false;
      uBoostFlare.value = 0;
      uMagnetPulse.value = 0;
      for (let i = 0; i < exhaustFlames.length; i++) {
        exhaustFlames[i].visible = false;
      }
      return;
    }

    if (carveLeanTier !== undefined) {
      storedCarveLeanTier = carveLeanTier;
    }

    // 1. Repaint frame & cloned fenders cleanly using PAINT_DEFS (preserving Tour de Gold bright clearcoat = 0.68!)
    const paintId = upgrades.paint;
    if (activePaintKey !== paintId) {
      const def = PAINT_DEFS[paintId];
      targetPaintColor.set(def.color);
      targetPaintSheen.set(def.accent);
      const isGold = paintId === 'gold';
      for (let i = 0; i < paintedMaterials.length; i++) {
        const pm = paintedMaterials[i];
        pm.color.copy(targetPaintColor);
        pm.metalness = def.metalness;
        pm.roughness = def.roughness;
        pm.clearcoat = def.clearcoat;
        pm.clearcoatRoughness = isGold ? 0.14 : 0.08;
        pm.sheen = isGold ? 0.24 : 0.16;
        pm.sheenColor.copy(targetPaintSheen);
        // Subtle warm golden undertone ensures Tour de Gold reads brightly even in cool shadows/twilight!
        if (isGold) {
          pm.emissive.set('#6E4C08');
          pm.emissiveIntensity = 0.12;
        } else {
          pm.emissive.set('#000000');
          pm.emissiveIntensity = 0;
        }
      }
      activePaintKey = paintId;
    }

    // 2. Toggle pre-allocated upgrade tier meshes (zero runtime allocation!)
    const driveTier = upgrades.levels.drivetrain;
    const suspTier = upgrades.levels.suspension;
    const bellTier = upgrades.levels.bell;
    const magTier = upgrades.levels.magnet;
    const armTier = upgrades.levels.armor;

    activeBellTier = bellTier;
    activeMagnetTier = magTier;
    activeArmorTier = armTier;

    driveT1.visible = driveTier >= 1;
    driveT2.visible = driveTier >= 2;
    driveT3.visible = driveTier >= 3;

    const flaring = driveTier >= 1 && boostActive > 0.01;
    const flareStrength = flaring ? Math.min(1.0, boostActive * 2.2) * (0.65 + driveTier * 0.25) : 0.0;
    uBoostFlare.value = flareStrength;
    for (let i = 0; i < exhaustFlames.length; i++) {
      const flame = exhaustFlames[i];
      flame.visible = flaring;
      if (flaring) {
        const pulse = 0.90 + Math.sin(elapsed * 34.0 + i * 1.7) * 0.14;
        const radial = 0.85 + driveTier * 0.14;
        flame.scale.set(radial, radial, (0.72 + driveTier * 0.28) * pulse * Math.min(1.25, 0.55 + boostActive * 0.55));
      }
    }

    suspT1.visible = suspTier >= 1;
    suspT2.visible = suspTier >= 2;
    suspT3.visible = suspTier >= 3;
    seatSuspT1.visible = suspTier >= 1;
    seatSuspT2.visible = suspTier >= 2;

    bellT1.visible = bellTier >= 1;
    bellT2.visible = bellTier >= 2;
    bellT3.visible = bellTier >= 3;

    // 3. Magnet horseshoe sleek enamel with brief periodic pulse rings instead of permanent cyan rings!
    magnetT1.visible = magTier >= 1;
    const magCycle = ((elapsed % 2.4) + 2.4) % 2.4;
    const briefPulse = magCycle < 0.48 ? Math.sin((magCycle / 0.48) * Math.PI) : 0.0;
    const showMagPulse = magTier >= 2 && briefPulse > 0.02;
    magnetT2.visible = showMagPulse;
    magnetT3.visible = magTier >= 3 && briefPulse > 0.02;
    if (showMagPulse) {
      uMagnetPulse.value = briefPulse * (magTier >= 3 ? 0.92 : 0.72);
      magnetTipMat.emissiveIntensity = 0.14 + briefPulse * 0.34;
      const ringGrow = 0.88 + 0.34 * (magCycle / 0.48);
      auraRing2.scale.setScalar(ringGrow);
      if (magTier >= 3) {
        auraRing3.scale.setScalar(ringGrow * 1.08);
        auraRing3.rotation.z = elapsed * 1.2;
      }
    } else {
      uMagnetPulse.value = 0;
      magnetTipMat.emissiveIntensity = 0.08;
    }

    armorT1.visible = activeArmorTier >= 1;
    armorT2.visible = activeArmorTier >= 2;
    armorT3.visible = activeArmorTier >= 3;
    rearArmorT1.visible = activeArmorTier >= 1;
    rearArmorT2.visible = activeArmorTier >= 2;

    // 4. Sleek Teal-and-Gold Enamel Shield Crest (periodic 3s glint) + Event/Preview-only Energy Shell!
    const hasShield = activeArmorTier >= 2;
    shieldCrest.visible = hasShield || shieldMode === 'preview';
    if (shieldCrest.visible) {
      const glintCycle = ((elapsed % 3.0) + 3.0) % 3.0;
      const glint = glintCycle < 0.45 ? Math.sin((glintCycle / 0.45) * Math.PI) : 0.0;
      crestEnamelMat.emissiveIntensity = 0.12 + glint * 0.52 + Math.max(0, Math.min(1, shieldFlash)) * 0.45;
    }

    const clampedFlash = Math.max(0, Math.min(1, Number.isFinite(shieldFlash) ? shieldFlash : 0));
    if (shieldMode === 'preview') {
      shieldBubble.visible = true;
      const breathe = 1.0 + 0.014 * Math.sin(elapsed * 3.1);
      shieldBubble.scale.set(0.74 * breathe, 0.89 * breathe, 1.04 * breathe);
      uShieldPulse.value = 0.86 + 0.14 * Math.sin(elapsed * 3.8);
    } else if (shieldMode === 'pulse' && clampedFlash > 0.005) {
      shieldBubble.visible = true;
      const pop = 1.0 + 0.04 * clampedFlash;
      shieldBubble.scale.set(0.74 * pop, 0.89 * pop, 1.04 * pop);
      uShieldPulse.value = clampedFlash;
    } else {
      // 'idle' -> NEVER show giant permanent bubble during cruise/chase/victory!
      shieldBubble.visible = false;
      uShieldPulse.value = 0.0;
    }

    // 5. Soft Ground Contact Shadows anchored on y = -jumpY + 0.012, shrinking/fading smoothly with jump height!
    const safeJumpY = typeof jumpY === 'number' && Number.isFinite(jumpY) ? Math.max(0, jumpY) : 0;
    contactShadowGroup.visible = true;
    contactShadowGroup.position.set(0, -safeJumpY + 0.012, 0);
    const airT = Math.min(1.0, safeJumpY / 2.2);
    const shScale = 1.0 - airT * 0.38;
    rearContactShadow.scale.set(shScale, 1.0, shScale);
    frontContactShadow.scale.set(shScale, 1.0, shScale);
    uContactShadowOpacity.value = (1.0 - airT * 0.68) * 0.68;
  }

  function dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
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
    frameGroup,
    forkPivot,
    frontWheel,
    rearWheel,
    crankPivot,
    leftPedal,
    rightPedal,
    bellDome,
    bellStriker,
    get effectiveRoll() {
      return effectiveRollVal;
    },
    get steerAngle() {
      return steerAngleVal;
    },
    anchors: {
      saddleSeat: new THREE.Vector3(0, saddleTop.y + 0.025, saddleTop.z),
      leftPedalTop,
      rightPedalTop,
      leftGrip,
      rightGrip,
      frontHub,
      rearHub,
      bellPos
    },
    update,
    applyUpgrades,
    dispose
  };
}
