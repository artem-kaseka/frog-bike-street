import * as THREE from 'three/webgpu';

const BASE = './';

export const HERO_TEXTURE_PATHS = {
  frogSkinDetail: `${BASE}textures/hero/frog_skin_detail.png`,
  frogSkinBump: `${BASE}textures/hero/frog_skin_bump.png`,
  frogEyeIris: `${BASE}textures/hero/frog_eye_iris.png`,
  scarfKnit: `${BASE}textures/hero/scarf_knit.png`,
  scarfBump: `${BASE}textures/hero/scarf_bump.png`,
  leatherBrown: `${BASE}textures/hero/leather_brown.png`,
  leatherBump: `${BASE}textures/hero/leather_bump.png`,
  wickerWeave: `${BASE}textures/hero/wicker_weave.png`,
  wickerBump: `${BASE}textures/hero/wicker_bump.png`,
  appleSkin: `${BASE}textures/hero/apple_skin.png`,
} as const;

export interface HeroTextures {
  frogSkinDetail: THREE.Texture;
  frogSkinBump: THREE.Texture;
  frogEyeIris: THREE.Texture;
  scarfKnit: THREE.Texture;
  scarfBump: THREE.Texture;
  leatherBrown: THREE.Texture;
  leatherBump: THREE.Texture;
  wickerWeave: THREE.Texture;
  wickerBump: THREE.Texture;
  appleSkin: THREE.Texture;
  /** Resolves once every hero texture has loaded and decoded onto its backing image. */
  ready: Promise<void>;
}

const DEFAULT_ANISOTROPY = 8;

interface ManagedTextureEntry {
  clones: THREE.Texture[];
  loaded: boolean;
}

const managedEntries = new WeakMap<THREE.Texture, ManagedTextureEntry>();
let cachedHeroTextures: HeroTextures | null = null;

function configureTexture(
  tex: THREE.Texture,
  isColor: boolean,
  wrapping: THREE.Wrapping
): THREE.Texture {
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapping;
  tex.wrapT = wrapping;
  tex.anisotropy = DEFAULT_ANISOTROPY;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function loadHeroTexture(
  loader: THREE.TextureLoader,
  url: string,
  isColor: boolean,
  wrapping: THREE.Wrapping,
  pending: Promise<void>[]
): THREE.Texture {
  let resolveLoad!: () => void;
  let rejectLoad!: (err: unknown) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveLoad = resolve;
    rejectLoad = reject;
  });
  pending.push(done);

  const entry: ManagedTextureEntry = { clones: [], loaded: false };

  const tex = loader.load(
    url,
    (loadedTex) => {
      const finalize = () => {
        entry.loaded = true;
        loadedTex.needsUpdate = true;
        for (const clone of entry.clones) {
          clone.source = loadedTex.source;
          clone.needsUpdate = true;
        }
        resolveLoad();
      };

      const img = loadedTex.image as HTMLImageElement | undefined;
      if (img && typeof img.decode === 'function') {
        img.decode().then(finalize, finalize);
      } else {
        finalize();
      }
    },
    undefined,
    (err) => {
      rejectLoad(new Error(`Failed to load hero texture "${url}": ${String(err)}`));
    }
  );

  configureTexture(tex, isColor, wrapping);
  managedEntries.set(tex, entry);
  return tex;
}

/**
 * Loads (or returns the cached singleton of) all hand-painted Pixar hero textures
 * for the tree frog and classic city bicycle from `/textures/hero/`.
 */
export function getHeroTextures(): HeroTextures {
  if (cachedHeroTextures) {
    return cachedHeroTextures;
  }

  const loader = new THREE.TextureLoader();
  const pending: Promise<void>[] = [];

  const frogSkinDetail = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.frogSkinDetail,
    true,
    THREE.RepeatWrapping,
    pending
  );
  const frogSkinBump = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.frogSkinBump,
    false,
    THREE.RepeatWrapping,
    pending
  );
  const frogEyeIris = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.frogEyeIris,
    true,
    THREE.ClampToEdgeWrapping,
    pending
  );
  const scarfKnit = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.scarfKnit,
    true,
    THREE.RepeatWrapping,
    pending
  );
  const scarfBump = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.scarfBump,
    false,
    THREE.RepeatWrapping,
    pending
  );
  const leatherBrown = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.leatherBrown,
    true,
    THREE.RepeatWrapping,
    pending
  );
  const leatherBump = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.leatherBump,
    false,
    THREE.RepeatWrapping,
    pending
  );
  const wickerWeave = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.wickerWeave,
    true,
    THREE.RepeatWrapping,
    pending
  );
  const wickerBump = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.wickerBump,
    false,
    THREE.RepeatWrapping,
    pending
  );
  const appleSkin = loadHeroTexture(
    loader,
    HERO_TEXTURE_PATHS.appleSkin,
    true,
    THREE.RepeatWrapping,
    pending
  );

  const ready = Promise.all(pending).then(() => undefined);

  cachedHeroTextures = {
    frogSkinDetail,
    frogSkinBump,
    frogEyeIris,
    scarfKnit,
    scarfBump,
    leatherBrown,
    leatherBump,
    wickerWeave,
    wickerBump,
    appleSkin,
    ready,
  };

  return cachedHeroTextures;
}

/**
 * Creates a lightweight texture wrapper sharing the same underlying image source
 * with independent UV repeat/offset transforms (safe to call before `ready` resolves).
 */
export function cloneHeroTexture(
  sourceTex: THREE.Texture,
  repeatX = 1,
  repeatY = 1
): THREE.Texture {
  const clone = sourceTex.clone();
  clone.colorSpace = sourceTex.colorSpace;
  clone.wrapS = sourceTex.wrapS;
  clone.wrapT = sourceTex.wrapT;
  clone.anisotropy = sourceTex.anisotropy;
  clone.generateMipmaps = sourceTex.generateMipmaps;
  clone.minFilter = sourceTex.minFilter;
  clone.magFilter = sourceTex.magFilter;
  clone.repeat.set(repeatX, repeatY);

  const entry = managedEntries.get(sourceTex);
  if (entry) {
    if (entry.loaded) {
      clone.source = sourceTex.source;
      clone.needsUpdate = true;
    } else {
      entry.clones.push(clone);
    }
  } else {
    clone.needsUpdate = true;
  }

  return clone;
}

/**
 * Waits until all hero textures have finished downloading and decoding, so deterministic
 * capture never renders unloaded textures on frame 0.
 */
export function waitForHeroTextures(): Promise<void> {
  return getHeroTextures().ready;
}
