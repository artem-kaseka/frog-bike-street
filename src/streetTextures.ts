import * as THREE from 'three/webgpu';

const BASE = './';

export const STREET_TEXTURE_PATHS = {
  cobbleAlbedo: `${BASE}textures/street/cobble_albedo.png`,
  cobbleNormal: `${BASE}textures/street/cobble_normal.png`,
  cobbleRoughness: `${BASE}textures/street/cobble_roughness.png`,
  sidewalkAlbedo: `${BASE}textures/street/sidewalk_albedo.png`,
  stuccoAlbedo: `${BASE}textures/street/stucco_albedo.png`,
  stuccoBump: `${BASE}textures/street/stucco_bump.png`,
  roofAlbedo: `${BASE}textures/street/roof_albedo.png`,
  windowCafe: `${BASE}textures/street/window_cafe.png`,
  windowBakery: `${BASE}textures/street/window_bakery.png`,
  windowFlowers: `${BASE}textures/street/window_flowers.png`,
  signCafe: `${BASE}textures/street/sign_cafe.png`,
  signBakery: `${BASE}textures/street/sign_bakery.png`,
  signFlowers: `${BASE}textures/street/sign_flowers.png`,
  treeLeaves: `${BASE}textures/street/tree_leaves.png`,
  flowerCluster: `${BASE}textures/street/flower_cluster.png`,
  distantSkyline: `${BASE}textures/street/distant_skyline.png`,
  morningSky: `${BASE}textures/street/morning_sky.png`,
  facadePeach: `${BASE}textures/street/facade_peach.png`,
  facadeYellow: `${BASE}textures/street/facade_yellow.png`,
  facadeBlue: `${BASE}textures/street/facade_blue.png`,
  facadeMint: `${BASE}textures/street/facade_mint.png`,
  facadePeachNormal: `${BASE}textures/street/facade_peach_normal.png`,
  facadeYellowNormal: `${BASE}textures/street/facade_yellow_normal.png`,
  facadeBlueNormal: `${BASE}textures/street/facade_blue_normal.png`,
  facadeMintNormal: `${BASE}textures/street/facade_mint_normal.png`,
  awningFabric: `${BASE}textures/street/awning_fabric.png`,
  awningBump: `${BASE}textures/street/awning_bump.png`,
  hangingVines: `${BASE}textures/street/hanging_vines.png`
} as const;

export type StreetTextureKey = keyof typeof STREET_TEXTURE_PATHS;

export interface StreetTextures {
  // Seamless tileable PBR ground & architectural surfaces (1:1, RepeatWrapping)
  cobbleAlbedo: THREE.Texture;
  cobbleNormal: THREE.Texture;
  cobbleRoughness: THREE.Texture;
  sidewalkAlbedo: THREE.Texture;
  stuccoAlbedo: THREE.Texture;
  stuccoBump: THREE.Texture;
  roofAlbedo: THREE.Texture;

  // Illustrated shopfront windows (4:3 opaque, ClampToEdgeWrapping)
  windowCafe: THREE.Texture;
  windowBakery: THREE.Texture;
  windowFlowers: THREE.Texture;

  // Vintage gilded wooden shop signboards (16:9 opaque, ClampToEdgeWrapping)
  signCafe: THREE.Texture;
  signBakery: THREE.Texture;
  signFlowers: THREE.Texture;

  // Clean RGBA foliage, flower boxes & distant skyline (ClampToEdgeWrapping, zero-halo edge bleed)
  treeLeaves: THREE.Texture;
  flowerCluster: THREE.Texture;
  distantSkyline: THREE.Texture;

  // Painterly golden morning sky panorama (16:9 opaque, wrapS=RepeatWrapping, wrapT=ClampToEdgeWrapping)
  morningSky: THREE.Texture;

  // Orthographic European townhouse facade elevations (3:4 1024x1365, ClampToEdgeWrapping)
  facadePeach: THREE.Texture;
  facadeYellow: THREE.Texture;
  facadeBlue: THREE.Texture;
  facadeMint: THREE.Texture;

  // Derived OpenGL tangent-space facade normal maps (3:4 1024x1365, NoColorSpace, ClampToEdgeWrapping)
  facadePeachNormal: THREE.Texture;
  facadeYellowNormal: THREE.Texture;
  facadeBlueNormal: THREE.Texture;
  facadeMintNormal: THREE.Texture;

  // Seamless woven striped bistro awning canvas & weave/stitch bump (1:1 1024x1024, RepeatWrapping)
  awningFabric: THREE.Texture;
  awningBump: THREE.Texture;

  // Clean RGBA Mediterranean ivy & bougainvillea garland (16:9 1024x576, ClampToEdgeWrapping, 24-pass edge bleed)
  hangingVines: THREE.Texture;

  /** Resolves once all 28 street textures have finished loading and are ready for GPU upload. */
  ready: Promise<void>;
}

interface TextureLoadSpec {
  colorSpace: THREE.ColorSpace;
  wrapS: THREE.Wrapping;
  wrapT: THREE.Wrapping;
  anisotropy?: number;
}

const DEFAULT_ANISOTROPY = 8;

let cachedStreetTextures: StreetTextures | null = null;

/**
 * Loads (or returns the cached singleton of) all Pixar/Nano Banana 3 street textures.
 * Textures are returned synchronously for immediate material construction; await
 * `textures.ready` (or `waitForStreetTextures()`) before rendering frame 0.
 */
export function loadStreetTextures(): StreetTextures {
  if (cachedStreetTextures) return cachedStreetTextures;

  const loader = new THREE.TextureLoader();
  const pending: Promise<void>[] = [];

  const loadTex = (url: string, spec: TextureLoadSpec): THREE.Texture => {
    let resolveTex!: () => void;
    let rejectTex!: (err: Error) => void;
    pending.push(
      new Promise<void>((resolve, reject) => {
        resolveTex = resolve;
        rejectTex = reject;
      })
    );

    const tex = loader.load(
      url,
      (loaded) => {
        loaded.needsUpdate = true;
        resolveTex();
      },
      undefined,
      (err) => {
        rejectTex(new Error(`Failed to load street texture "${url}": ${String(err)}`));
      }
    );

    tex.colorSpace = spec.colorSpace;
    tex.wrapS = spec.wrapS;
    tex.wrapT = spec.wrapT;
    tex.anisotropy = spec.anisotropy ?? DEFAULT_ANISOTROPY;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  };

  const tileColor: TextureLoadSpec = {
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  };
  const tileData: TextureLoadSpec = {
    colorSpace: THREE.NoColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  };
  const clampColor: TextureLoadSpec = {
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  };
  const clampData: TextureLoadSpec = {
    colorSpace: THREE.NoColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  };
  const skyColor: TextureLoadSpec = {
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  };

  const textures: StreetTextures = {
    cobbleAlbedo: loadTex(STREET_TEXTURE_PATHS.cobbleAlbedo, tileColor),
    cobbleNormal: loadTex(STREET_TEXTURE_PATHS.cobbleNormal, tileData),
    cobbleRoughness: loadTex(STREET_TEXTURE_PATHS.cobbleRoughness, tileData),
    sidewalkAlbedo: loadTex(STREET_TEXTURE_PATHS.sidewalkAlbedo, tileColor),
    stuccoAlbedo: loadTex(STREET_TEXTURE_PATHS.stuccoAlbedo, tileColor),
    stuccoBump: loadTex(STREET_TEXTURE_PATHS.stuccoBump, tileData),
    roofAlbedo: loadTex(STREET_TEXTURE_PATHS.roofAlbedo, tileColor),

    windowCafe: loadTex(STREET_TEXTURE_PATHS.windowCafe, clampColor),
    windowBakery: loadTex(STREET_TEXTURE_PATHS.windowBakery, clampColor),
    windowFlowers: loadTex(STREET_TEXTURE_PATHS.windowFlowers, clampColor),

    signCafe: loadTex(STREET_TEXTURE_PATHS.signCafe, clampColor),
    signBakery: loadTex(STREET_TEXTURE_PATHS.signBakery, clampColor),
    signFlowers: loadTex(STREET_TEXTURE_PATHS.signFlowers, clampColor),

    treeLeaves: loadTex(STREET_TEXTURE_PATHS.treeLeaves, clampColor),
    flowerCluster: loadTex(STREET_TEXTURE_PATHS.flowerCluster, clampColor),
    distantSkyline: loadTex(STREET_TEXTURE_PATHS.distantSkyline, clampColor),

    morningSky: loadTex(STREET_TEXTURE_PATHS.morningSky, skyColor),

    facadePeach: loadTex(STREET_TEXTURE_PATHS.facadePeach, clampColor),
    facadeYellow: loadTex(STREET_TEXTURE_PATHS.facadeYellow, clampColor),
    facadeBlue: loadTex(STREET_TEXTURE_PATHS.facadeBlue, clampColor),
    facadeMint: loadTex(STREET_TEXTURE_PATHS.facadeMint, clampColor),

    facadePeachNormal: loadTex(STREET_TEXTURE_PATHS.facadePeachNormal, clampData),
    facadeYellowNormal: loadTex(STREET_TEXTURE_PATHS.facadeYellowNormal, clampData),
    facadeBlueNormal: loadTex(STREET_TEXTURE_PATHS.facadeBlueNormal, clampData),
    facadeMintNormal: loadTex(STREET_TEXTURE_PATHS.facadeMintNormal, clampData),

    awningFabric: loadTex(STREET_TEXTURE_PATHS.awningFabric, tileColor),
    awningBump: loadTex(STREET_TEXTURE_PATHS.awningBump, tileData),

    hangingVines: loadTex(STREET_TEXTURE_PATHS.hangingVines, clampColor),

    ready: Promise.all(pending).then(() => undefined)
  };

  cachedStreetTextures = textures;
  return textures;
}

/** Convenience readiness promise for deterministic capture startup (`src/main.ts`). */
export function waitForStreetTextures(): Promise<void> {
  return loadStreetTextures().ready;
}
