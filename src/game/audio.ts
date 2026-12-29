import type {
  EnemyKind,
  GameEvent,
  GamePhase,
  GameSnapshot,
  MusicThemeId,
  TrickKind
} from './types.ts';

export interface GameAudio {
  unlock(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  toggleMute(): boolean;
  update(snapshot: GameSnapshot, dt: number): void;
  setPaused(paused: boolean): void;
  dispose(): void;
}

type ChordName =
  | 'C'
  | 'G'
  | 'Am'
  | 'F'
  | 'Dm'
  | 'Em'
  | 'G7'
  | 'C7'
  | 'Bb'
  | 'Gm'
  | 'A7'
  | 'D7';

interface MelodyNote {
  step: number;
  midi: number;
  durSteps: number;
}

const MUSIC_THEMES: readonly MusicThemeId[] = ['morning', 'sunset', 'rainy', 'carnival'];

/** Stable per-district bar-locked tempos (BPM). Stepped ONLY on bar boundaries! */
const DISTRICT_TEMPOS: Readonly<
  Record<MusicThemeId, { cozy: number; base: number; excited: number; boss: number }>
> = {
  morning: { cozy: 104, base: 114, excited: 120, boss: 124 },
  sunset: { cozy: 106, base: 118, excited: 124, boss: 128 },
  rainy: { cozy: 100, base: 112, excited: 118, boss: 122 },
  carnival: { cozy: 108, base: 124, excited: 130, boss: 134 }
};

/** Procedural stereo reverb specifications for the 4 Parisian districts. */
const REVERB_SPECS: Readonly<
  Record<
    MusicThemeId,
    {
      durationSec: number;
      seed: number;
      earlyDamping: number;
      lateDamping: number;
      stereoWidth: number;
      earlyTapsMs: readonly number[];
      wetScale: number;
    }
  >
> = {
  // S1 Morning: 0.9s bright sunlit courtyard
  morning: {
    durationSec: 0.9,
    seed: 20261001,
    earlyDamping: 0.16,
    lateDamping: 0.28,
    stereoWidth: 0.74,
    earlyTapsMs: [11, 19, 28, 41, 56],
    wetScale: 0.92
  },
  // S2 Sunset: 1.2s warm canal stone bounce
  sunset: {
    durationSec: 1.2,
    seed: 20262002,
    earlyDamping: 0.34,
    lateDamping: 0.48,
    stereoWidth: 0.84,
    earlyTapsMs: [16, 29, 46, 68, 92],
    wetScale: 1.0
  },
  // S3 Rainy: 1.6s damp moody cobblestone hall
  rainy: {
    durationSec: 1.6,
    seed: 20263003,
    earlyDamping: 0.48,
    lateDamping: 0.68,
    stereoWidth: 0.88,
    earlyTapsMs: [18, 34, 55, 82, 118],
    wetScale: 1.08
  },
  // S4 Carnival: 1.1s wide festive starlight plaza
  carnival: {
    durationSec: 1.1,
    seed: 20264004,
    earlyDamping: 0.22,
    lateDamping: 0.36,
    stereoWidth: 0.96,
    earlyTapsMs: [22, 38, 58, 86, 114],
    wetScale: 1.02
  }
};

const CHORD_VOICINGS: Record<ChordName, readonly [number, number, number, number]> = {
  C: [67, 60, 64, 72],  // G4 C4 E4 C5
  G: [67, 62, 67, 71],  // G4 D4 G4 B4
  Am: [69, 60, 64, 69], // A4 C4 E4 A4
  F: [69, 60, 65, 69],  // A4 C4 F4 A4
  Dm: [69, 62, 65, 69], // A4 D4 F4 A4
  Em: [67, 64, 67, 71], // G4 E4 G4 B4
  G7: [67, 62, 65, 71], // G4 D4 F4 B4
  C7: [67, 60, 64, 70], // G4 C4 E4 Bb4
  Bb: [65, 62, 65, 70], // F4 D4 F4 Bb4
  Gm: [67, 62, 67, 70], // G4 D4 G4 Bb4
  A7: [67, 61, 64, 69], // G4 C#4 E4 A4
  D7: [66, 60, 62, 69]  // F#4 C4 D4 A4
};

// =============================================================================
// 1) MORNING: 16-bar sunlit C-major cobblestone ukulele groove (4/4)
// =============================================================================
const MORNING_PROGRESSION: readonly ChordName[] = [
  'C', 'G', 'Am', 'F',
  'C', 'G', 'F', 'G7',
  'F', 'C', 'Dm', 'G7',
  'Em', 'Am', 'Dm', 'G7'
];

const MORNING_BASS_BARS: readonly (readonly [number, number, number])[] = [
  [48, 55, 45], [43, 50, 43], [45, 52, 43], [41, 48, 47],
  [48, 55, 45], [43, 50, 43], [41, 48, 41], [43, 50, 43],
  [41, 48, 47], [48, 55, 48], [50, 45, 45], [43, 50, 50],
  [52, 47, 47], [45, 52, 48], [50, 45, 45], [43, 50, 47]
];

const STRUM_SLOTS: Readonly<Record<number, { dir: 1 | -1; accent: number }>> = {
  0: { dir: 1, accent: 0.96 },
  4: { dir: 1, accent: 0.78 },
  6: { dir: -1, accent: 0.62 },
  10: { dir: -1, accent: 0.68 },
  12: { dir: 1, accent: 0.84 },
  14: { dir: -1, accent: 0.58 }
};

const TITLE_ARP_STRING: Readonly<Record<number, number>> = {
  0: 1,
  2: 2,
  4: 3,
  6: 0,
  8: 1,
  10: 2,
  12: 3,
  14: 2
};

const MORNING_MELODY_BARS: readonly (readonly MelodyNote[])[] = [
  [
    { step: 0, midi: 76, durSteps: 2 }, { step: 2, midi: 79, durSteps: 2 },
    { step: 4, midi: 81, durSteps: 3 }, { step: 7, midi: 79, durSteps: 3 },
    { step: 10, midi: 76, durSteps: 2 }, { step: 12, midi: 72, durSteps: 4 }
  ],
  [
    { step: 0, midi: 74, durSteps: 2 }, { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 4 }, { step: 8, midi: 76, durSteps: 2 },
    { step: 10, midi: 74, durSteps: 2 }, { step: 12, midi: 71, durSteps: 3 }
  ],
  [
    { step: 0, midi: 72, durSteps: 2 }, { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 81, durSteps: 3 }, { step: 7, midi: 79, durSteps: 3 },
    { step: 10, midi: 76, durSteps: 3 }, { step: 14, midi: 74, durSteps: 2 }
  ],
  [
    { step: 0, midi: 77, durSteps: 3 }, { step: 3, midi: 76, durSteps: 3 },
    { step: 6, midi: 72, durSteps: 2 }, { step: 8, midi: 74, durSteps: 2 },
    { step: 10, midi: 76, durSteps: 2 }, { step: 12, midi: 77, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 84, durSteps: 4 }, { step: 8, midi: 81, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 }, { step: 12, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 83, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 }, { step: 7, midi: 83, durSteps: 3 },
    { step: 10, midi: 79, durSteps: 3 }, { step: 14, midi: 74, durSteps: 2 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 84, durSteps: 3 }, { step: 7, midi: 81, durSteps: 3 },
    { step: 10, midi: 77, durSteps: 3 }, { step: 13, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 74, durSteps: 2 }, { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 4 }, { step: 8, midi: 83, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 }, { step: 12, midi: 74, durSteps: 3 }
  ],
  [
    { step: 0, midi: 81, durSteps: 3 }, { step: 3, midi: 79, durSteps: 3 },
    { step: 6, midi: 77, durSteps: 3 }, { step: 10, midi: 76, durSteps: 2 },
    { step: 12, midi: 77, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 3 }, { step: 3, midi: 76, durSteps: 3 },
    { step: 6, midi: 72, durSteps: 3 }, { step: 10, midi: 74, durSteps: 2 },
    { step: 12, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 }, { step: 7, midi: 84, durSteps: 3 },
    { step: 10, midi: 81, durSteps: 3 }, { step: 14, midi: 77, durSteps: 2 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 83, durSteps: 3 }, { step: 7, midi: 84, durSteps: 3 },
    { step: 10, midi: 83, durSteps: 2 }, { step: 12, midi: 79, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 2 }, { step: 6, midi: 83, durSteps: 2 },
    { step: 8, midi: 84, durSteps: 3 }, { step: 11, midi: 83, durSteps: 2 },
    { step: 14, midi: 79, durSteps: 2 }
  ],
  [
    { step: 0, midi: 81, durSteps: 3 }, { step: 3, midi: 79, durSteps: 2 },
    { step: 6, midi: 76, durSteps: 2 }, { step: 8, midi: 72, durSteps: 2 },
    { step: 10, midi: 76, durSteps: 2 }, { step: 12, midi: 81, durSteps: 3 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 }, { step: 2, midi: 74, durSteps: 2 },
    { step: 4, midi: 77, durSteps: 2 }, { step: 6, midi: 81, durSteps: 2 },
    { step: 8, midi: 84, durSteps: 3 }, { step: 11, midi: 81, durSteps: 2 },
    { step: 14, midi: 77, durSteps: 2 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 83, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 }, { step: 7, midi: 83, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 }, { step: 12, midi: 83, durSteps: 2 },
    { step: 14, midi: 84, durSteps: 2 }
  ]
];

// =============================================================================
// 2) SUNSET: 8-bar warm F-major rumba + 3-2 wooden clave + nylon guitar (4/4)
// =============================================================================
const SUNSET_PROGRESSION: readonly ChordName[] = [
  'F', 'Gm', 'C7', 'F',
  'Bb', 'F', 'Gm', 'C7'
];

const SUNSET_BASS_BARS: readonly (readonly [number, number, number])[] = [
  [41, 48, 43], [43, 50, 48], [48, 43, 41], [41, 48, 46],
  [46, 41, 41], [41, 48, 43], [43, 50, 48], [48, 52, 41]
];

const RUMBA_STRUMS: Readonly<Record<number, { dir: 1 | -1; accent: number; slap?: boolean }>> = {
  0: { dir: 1, accent: 0.94 },
  3: { dir: -1, accent: 0.60 },
  6: { dir: 1, accent: 0.85, slap: true },
  8: { dir: -1, accent: 0.54 },
  10: { dir: 1, accent: 0.78 },
  12: { dir: -1, accent: 0.68 },
  14: { dir: 1, accent: 0.82, slap: true }
};

const CLAVE_BAR_0 = new Set<number>([0, 6, 12]);
const CLAVE_BAR_1 = new Set<number>([4, 8]);

const SUNSET_MELODY_BARS: readonly (readonly MelodyNote[])[] = [
  [
    { step: 0, midi: 77, durSteps: 3 }, { step: 3, midi: 76, durSteps: 3 },
    { step: 6, midi: 74, durSteps: 2 }, { step: 8, midi: 77, durSteps: 4 },
    { step: 12, midi: 81, durSteps: 4 }
  ],
  [
    { step: 0, midi: 79, durSteps: 3 }, { step: 4, midi: 77, durSteps: 2 },
    { step: 6, midi: 74, durSteps: 3 }, { step: 10, midi: 70, durSteps: 3 },
    { step: 14, midi: 74, durSteps: 2 }
  ],
  [
    { step: 0, midi: 76, durSteps: 3 }, { step: 4, midi: 79, durSteps: 3 },
    { step: 7, midi: 82, durSteps: 3 }, { step: 10, midi: 81, durSteps: 2 },
    { step: 12, midi: 79, durSteps: 4 }
  ],
  [
    { step: 0, midi: 77, durSteps: 4 }, { step: 6, midi: 72, durSteps: 2 },
    { step: 8, midi: 74, durSteps: 2 }, { step: 10, midi: 77, durSteps: 3 },
    { step: 14, midi: 79, durSteps: 2 }
  ],
  [
    { step: 0, midi: 82, durSteps: 3 }, { step: 3, midi: 81, durSteps: 3 },
    { step: 6, midi: 77, durSteps: 4 }, { step: 10, midi: 74, durSteps: 2 },
    { step: 12, midi: 77, durSteps: 4 }
  ],
  [
    { step: 0, midi: 81, durSteps: 3 }, { step: 4, midi: 77, durSteps: 2 },
    { step: 6, midi: 76, durSteps: 2 }, { step: 8, midi: 72, durSteps: 4 },
    { step: 12, midi: 74, durSteps: 4 }
  ],
  [
    { step: 0, midi: 74, durSteps: 2 }, { step: 2, midi: 77, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 4 }, { step: 8, midi: 82, durSteps: 3 },
    { step: 12, midi: 79, durSteps: 4 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 72, durSteps: 2 }, { step: 6, midi: 76, durSteps: 3 },
    { step: 10, midi: 79, durSteps: 2 }, { step: 12, midi: 77, durSteps: 4 }
  ]
];

// =============================================================================
// 3) RAINY: 16-bar cozy D-minor / F-major Parisian accordion waltz (3/4, 12 steps/bar)
// =============================================================================
const RAINY_PROGRESSION: readonly ChordName[] = [
  'Dm', 'Gm', 'A7', 'Dm',
  'Bb', 'F', 'Gm', 'A7',
  'F', 'C7', 'Dm', 'Gm',
  'Bb', 'F', 'A7', 'Dm'
];

const RAINY_BASS_BARS: readonly number[] = [
  50, 43, 45, 50,
  46, 41, 43, 45,
  41, 48, 50, 43,
  46, 41, 45, 50
];

const RAINY_MELODY_BARS: readonly (readonly MelodyNote[])[] = [
  [{ step: 0, midi: 74, durSteps: 4 }, { step: 4, midi: 77, durSteps: 4 }, { step: 8, midi: 81, durSteps: 4 }],
  [{ step: 0, midi: 79, durSteps: 6 }, { step: 6, midi: 77, durSteps: 2 }, { step: 8, midi: 74, durSteps: 4 }],
  [{ step: 0, midi: 76, durSteps: 4 }, { step: 4, midi: 73, durSteps: 4 }, { step: 8, midi: 76, durSteps: 4 }],
  [{ step: 0, midi: 74, durSteps: 8 }, { step: 8, midi: 69, durSteps: 4 }],
  [{ step: 0, midi: 74, durSteps: 4 }, { step: 4, midi: 77, durSteps: 4 }, { step: 8, midi: 82, durSteps: 4 }],
  [{ step: 0, midi: 81, durSteps: 6 }, { step: 6, midi: 77, durSteps: 2 }, { step: 8, midi: 72, durSteps: 4 }],
  [{ step: 0, midi: 74, durSteps: 4 }, { step: 4, midi: 79, durSteps: 4 }, { step: 8, midi: 77, durSteps: 4 }],
  [{ step: 0, midi: 76, durSteps: 8 }, { step: 8, midi: 73, durSteps: 4 }],
  [{ step: 0, midi: 77, durSteps: 4 }, { step: 4, midi: 81, durSteps: 4 }, { step: 8, midi: 84, durSteps: 4 }],
  [{ step: 0, midi: 82, durSteps: 6 }, { step: 6, midi: 79, durSteps: 2 }, { step: 8, midi: 76, durSteps: 4 }],
  [{ step: 0, midi: 77, durSteps: 4 }, { step: 4, midi: 74, durSteps: 4 }, { step: 8, midi: 81, durSteps: 4 }],
  [{ step: 0, midi: 79, durSteps: 8 }, { step: 8, midi: 74, durSteps: 4 }],
  [{ step: 0, midi: 77, durSteps: 4 }, { step: 4, midi: 74, durSteps: 4 }, { step: 8, midi: 70, durSteps: 4 }],
  [{ step: 0, midi: 72, durSteps: 4 }, { step: 4, midi: 77, durSteps: 4 }, { step: 8, midi: 81, durSteps: 4 }],
  [{ step: 0, midi: 79, durSteps: 4 }, { step: 4, midi: 76, durSteps: 4 }, { step: 8, midi: 73, durSteps: 4 }],
  [{ step: 0, midi: 74, durSteps: 10 }]
];

// =============================================================================
// 4) CARNIVAL: 16-bar energetic G-major festival parade brass / calliope (4/4)
// =============================================================================
const CARNIVAL_PROGRESSION: readonly ChordName[] = [
  'G', 'D7', 'Em', 'C',
  'G', 'C', 'D7', 'G',
  'C', 'G', 'Am', 'D7',
  'G', 'Em', 'C', 'D7'
];

const CARNIVAL_BASS_BARS: readonly (readonly [number, number, number])[] = [
  [43, 50, 48], [38, 45, 42], [40, 47, 43], [48, 43, 47],
  [43, 50, 47], [48, 43, 45], [38, 45, 42], [43, 50, 47],
  [48, 43, 45], [43, 50, 47], [45, 52, 48], [38, 45, 42],
  [43, 50, 43], [40, 47, 43], [48, 43, 48], [38, 45, 42]
];

const CARNIVAL_MELODY_BARS: readonly (readonly MelodyNote[])[] = [
  [{ step: 0, midi: 79, durSteps: 2 }, { step: 2, midi: 83, durSteps: 2 }, { step: 4, midi: 86, durSteps: 3 }, { step: 8, midi: 83, durSteps: 2 }, { step: 10, midi: 79, durSteps: 2 }, { step: 12, midi: 81, durSteps: 3 }],
  [{ step: 0, midi: 81, durSteps: 2 }, { step: 2, midi: 84, durSteps: 2 }, { step: 4, midi: 86, durSteps: 2 }, { step: 6, midi: 84, durSteps: 2 }, { step: 8, midi: 81, durSteps: 2 }, { step: 10, midi: 78, durSteps: 2 }, { step: 12, midi: 74, durSteps: 3 }],
  [{ step: 0, midi: 76, durSteps: 2 }, { step: 2, midi: 79, durSteps: 2 }, { step: 4, midi: 83, durSteps: 4 }, { step: 8, midi: 84, durSteps: 2 }, { step: 10, midi: 83, durSteps: 2 }, { step: 12, midi: 79, durSteps: 3 }],
  [{ step: 0, midi: 84, durSteps: 2 }, { step: 2, midi: 83, durSteps: 2 }, { step: 4, midi: 81, durSteps: 2 }, { step: 6, midi: 79, durSteps: 2 }, { step: 8, midi: 76, durSteps: 3 }, { step: 12, midi: 79, durSteps: 3 }],
  [{ step: 0, midi: 83, durSteps: 2 }, { step: 2, midi: 86, durSteps: 2 }, { step: 4, midi: 91, durSteps: 4 }, { step: 8, midi: 86, durSteps: 2 }, { step: 10, midi: 83, durSteps: 2 }, { step: 12, midi: 79, durSteps: 3 }],
  [{ step: 0, midi: 84, durSteps: 2 }, { step: 2, midi: 88, durSteps: 2 }, { step: 4, midi: 91, durSteps: 3 }, { step: 8, midi: 88, durSteps: 2 }, { step: 10, midi: 84, durSteps: 2 }, { step: 12, midi: 81, durSteps: 3 }],
  [{ step: 0, midi: 86, durSteps: 2 }, { step: 2, midi: 84, durSteps: 2 }, { step: 4, midi: 81, durSteps: 2 }, { step: 6, midi: 78, durSteps: 2 }, { step: 8, midi: 81, durSteps: 2 }, { step: 10, midi: 84, durSteps: 2 }, { step: 12, midi: 86, durSteps: 3 }],
  [{ step: 0, midi: 91, durSteps: 4 }, { step: 4, midi: 86, durSteps: 2 }, { step: 6, midi: 83, durSteps: 2 }, { step: 8, midi: 79, durSteps: 4 }, { step: 12, midi: 83, durSteps: 3 }],
  [{ step: 0, midi: 88, durSteps: 3 }, { step: 3, midi: 84, durSteps: 2 }, { step: 6, midi: 81, durSteps: 2 }, { step: 8, midi: 84, durSteps: 3 }, { step: 12, midi: 88, durSteps: 3 }],
  [{ step: 0, midi: 86, durSteps: 3 }, { step: 3, midi: 83, durSteps: 2 }, { step: 6, midi: 79, durSteps: 2 }, { step: 8, midi: 83, durSteps: 3 }, { step: 12, midi: 86, durSteps: 3 }],
  [{ step: 0, midi: 84, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 }, { step: 4, midi: 84, durSteps: 2 }, { step: 6, midi: 88, durSteps: 2 }, { step: 8, midi: 84, durSteps: 3 }, { step: 12, midi: 81, durSteps: 3 }],
  [{ step: 0, midi: 81, durSteps: 2 }, { step: 2, midi: 84, durSteps: 2 }, { step: 4, midi: 86, durSteps: 2 }, { step: 6, midi: 88, durSteps: 2 }, { step: 8, midi: 90, durSteps: 3 }, { step: 12, midi: 86, durSteps: 3 }],
  [{ step: 0, midi: 91, durSteps: 2 }, { step: 2, midi: 86, durSteps: 2 }, { step: 4, midi: 83, durSteps: 2 }, { step: 6, midi: 86, durSteps: 2 }, { step: 8, midi: 91, durSteps: 4 }, { step: 12, midi: 86, durSteps: 3 }],
  [{ step: 0, midi: 88, durSteps: 2 }, { step: 2, midi: 83, durSteps: 2 }, { step: 4, midi: 79, durSteps: 2 }, { step: 6, midi: 83, durSteps: 2 }, { step: 8, midi: 86, durSteps: 3 }, { step: 12, midi: 83, durSteps: 3 }],
  [{ step: 0, midi: 84, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 }, { step: 4, midi: 79, durSteps: 2 }, { step: 6, midi: 81, durSteps: 2 }, { step: 8, midi: 84, durSteps: 3 }, { step: 12, midi: 88, durSteps: 3 }],
  [{ step: 0, midi: 86, durSteps: 2 }, { step: 2, midi: 81, durSteps: 2 }, { step: 4, midi: 84, durSteps: 2 }, { step: 6, midi: 88, durSteps: 2 }, { step: 8, midi: 90, durSteps: 2 }, { step: 10, midi: 91, durSteps: 2 }, { step: 12, midi: 86, durSteps: 3 }]
];

const APPLE_PENTATONIC_MIDI: readonly number[] = [72, 74, 76, 79, 81, 84, 86, 88, 91];

const DRIVETRAIN_PITCH_BY_TIER: readonly [number, number, number, number] = [1.0, 1.08, 1.16, 1.26];

/** Mechanical carve tier clicks separated by exact perfect fourths (A4 -> D5 -> G5). */
const CARVE_TIER_HZ: readonly [number, number, number] = [440, 587, 784];

/** Major pentatonic step offsets (semitones) for pogo chains 1..5. */
const POGO_PENTATONIC_SEMITONES: readonly [number, number, number, number, number] = [0, 2, 4, 7, 9];

const BELL_MODES: readonly (readonly [number, number, number])[] = [
  [2093.0, 1.00, 1.35],
  [2100.5, 0.58, 1.25],
  [4328.0, 0.40, 0.68],
  [6715.0, 0.20, 0.40],
  [9180.0, 0.10, 0.24]
];

const MAX_SIMULTANEOUS_SFX_VOICES = 16;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Deterministic rider-relative stereo pan: +X = rider's left (pan < 0), -X = rider's right (pan > 0). */
function relativePan(worldX: number | undefined, riderX: number): number {
  if (worldX === undefined || !Number.isFinite(worldX)) return 0;
  return clamp(-(worldX - riderX) / 3.4, -0.75, 0.75);
}

/** Fast deterministic PRNG for 100% reproducible procedural synthesis (seeded PRNG only). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isLiveAudioContext(ac: BaseAudioContext): ac is AudioContext {
  if (typeof OfflineAudioContext !== 'undefined' && ac instanceof OfflineAudioContext) {
    return false;
  }
  const maybeLive = ac as Partial<AudioContext>;
  return typeof maybeLive.suspend === 'function' && typeof maybeLive.close === 'function';
}

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function createSoftLimiterCurve(): Float32Array<ArrayBuffer> {
  const n = 4096;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const drive = 1.18;
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = clamp((Math.tanh(x * drive) / norm) * 0.96, -0.96, 0.96);
  }
  return curve;
}

function createWhiteNoiseBuffer(ctx: BaseAudioContext, seconds: number, seed: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, len, ctx.sampleRate);
  const rand = mulberry32(seed);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = rand() * 2 - 1;
    }
  }
  return buffer;
}

/** Stereo Paul Kellet pink-noise drizzle buffer blended lightly with crisp rain hiss */
function createPinkRainBuffer(ctx: BaseAudioContext, seconds: number, seed: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(2, len, ctx.sampleRate);
  const rand = mulberry32(seed);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
      b6 = white * 0.115926;
      const s = pink * 0.88 + white * 0.10;
      data[i] = s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const fadeLen = Math.min(2048, Math.floor(len * 0.08));
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      data[i] = data[i] * t + data[len - fadeLen + i] * (1 - t);
    }
    if (peak > 1e-5) {
      const norm = 0.65 / peak;
      for (let i = 0; i < len; i++) data[i] *= norm;
    }
  }
  return buffer;
}

/** Procedurally synthesize stereo district impulse response with early reflections + frequency-damped late tail */
function createDistrictReverbIR(ctx: BaseAudioContext, themeId: MusicThemeId): AudioBuffer {
  const spec = REVERB_SPECS[themeId];
  const sr = ctx.sampleRate;
  const len = Math.max(512, Math.floor(sr * spec.durationSec));
  const buffer = ctx.createBuffer(2, len, sr);
  const rand = mulberry32(spec.seed);

  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  // 1) Discrete stereo early reflections modeling Parisian architecture
  for (let i = 0; i < spec.earlyTapsMs.length; i++) {
    const baseMs = spec.earlyTapsMs[i];
    const amp = 0.44 * Math.pow(0.76, i);
    const lIdx = Math.min(len - 4, Math.floor((baseMs / 1000) * sr));
    const rOffsetMs = (i % 2 === 0 ? 1 : -1) * (1.8 + spec.stereoWidth * 3.1);
    const rIdx = clamp(Math.floor(((baseMs + rOffsetMs) / 1000) * sr), 4, len - 4);
    const signL = i % 2 === 0 ? 1 : -1;
    const signR = i % 3 === 0 ? -1 : 1;
    // Slight 3-sample diffused tap so early reflections sound like stone rather than harsh clicks
    left[lIdx] += signL * amp * 0.62;
    left[lIdx + 1] += signL * amp * 0.28;
    left[lIdx + 2] += signL * amp * 0.10;
    right[rIdx] += signR * amp * 0.62;
    right[rIdx + 1] += signR * amp * 0.28;
    right[rIdx + 2] += signR * amp * 0.10;
  }

  // 2) Decorrelated dense stereo diffuse tail with time-dependent air/stone HF absorption
  const onsetSamples = Math.min(len, Math.max(64, Math.floor(sr * 0.012)));
  const fadeOutSamples = Math.min(len, Math.max(128, Math.floor(sr * 0.035)));
  let lpL = 0;
  let lpR = 0;
  let hpL = 0;
  let hpR = 0;
  let sumSq = 0;

  for (let i = 0; i < len; i++) {
    const u = i / len;
    const tSec = i / sr;

    // Two-uniform sum approximates smooth Gaussian noise deterministically
    const nL = (rand() + rand() - 1.0);
    const nR = (rand() + rand() - 1.0);
    const mid = (nL + nR) * 0.5;
    const side = (nL - nR) * 0.5 * spec.stereoWidth;
    const rawL = mid + side;
    const rawR = mid - side;

    // Progressive low-pass damping so higher frequencies decay naturally faster than low-mids
    const damp = spec.earlyDamping + (spec.lateDamping - spec.earlyDamping) * Math.pow(u, 0.72);
    lpL = lpL * damp + rawL * (1 - damp);
    lpR = lpR * damp + rawR * (1 - damp);

    // Gentle DC / sub-bass blocker so reverb tails stay clean
    hpL = hpL * 0.992 + lpL * 0.008;
    hpR = hpR * 0.992 + lpR * 0.008;
    const cleanL = lpL - hpL;
    const cleanR = lpR - hpR;

    const envIn = i < onsetSamples ? i / onsetSamples : 1.0;
    const envOut = i > len - fadeOutSamples ? Math.max(0, (len - i) / fadeOutSamples) : 1.0;
    const decay = Math.exp((-6.6 * tSec) / spec.durationSec) * 0.82 + Math.exp((-16.5 * tSec) / spec.durationSec) * 0.18;
    const tailScale = 0.52 * envIn * envOut * decay;

    left[i] += cleanL * tailScale;
    right[i] += cleanR * tailScale;
    sumSq += left[i] * left[i] + right[i] * right[i];
  }

  // Normalize to consistent energy across all 4 districts so crossfading reverbs is level-neutral
  const energy = Math.sqrt(sumSq / Math.max(1, sr * 2));
  if (energy > 1e-5) {
    const norm = (0.34 * spec.wetScale) / energy;
    for (let i = 0; i < len; i++) {
      left[i] *= norm;
      right[i] *= norm;
    }
  }

  return buffer;
}

/** Fractional-delay Karplus-Strong nylon-string pluck buffer */
function createPluckBuffer(
  ctx: BaseAudioContext,
  freq: number,
  durationSec: number,
  brightness: number,
  dampingBase: number,
  warmthLP: number,
  seed: number
): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(256, Math.floor(sr * durationSec));
  const buffer = ctx.createBuffer(1, len, sr);
  const out = buffer.getChannelData(0);

  const exactPeriod = Math.max(6, sr / freq);
  const intPeriod = Math.floor(exactPeriod);
  const frac = exactPeriod - intPeriod;
  const ringLen = intPeriod + 2;
  const ring = new Float32Array(ringLen);

  const rand = mulberry32(seed);
  let prevNoise = 0;
  for (let i = 0; i < ringLen; i++) {
    const raw = rand() * 2 - 1;
    prevNoise = prevNoise * 0.64 + raw * 0.36;
    const fundamental = Math.sin((i / exactPeriod) * Math.PI * 2) * 0.44;
    ring[i] = prevNoise * 0.64 + fundamental;
  }

  const damping = clamp(dampingBase - Math.min(0.0032, freq * 0.0000017), 0.985, 0.9985);
  let writeIdx = 0;
  let lpOut = 0;
  let peak = 0;

  const fadeInSamples = Math.min(len, Math.max(24, Math.floor(sr * 0.0022)));
  const fadeOutSamples = Math.min(len, Math.max(128, Math.floor(sr * 0.032)));

  for (let n = 0; n < len; n++) {
    const r0 = (writeIdx - intPeriod + ringLen * 2) % ringLen;
    const r1 = (r0 - 1 + ringLen) % ringLen;
    const r2 = (r1 - 1 + ringLen) % ringLen;

    const delayed = ring[r0] * (1 - frac) + ring[r1] * frac;
    const delayedNext = ring[r1] * (1 - frac) + ring[r2] * frac;

    const filtered = (delayed * brightness + delayedNext * (1 - brightness)) * damping;
    ring[writeIdx] = filtered;
    writeIdx = (writeIdx + 1) % ringLen;

    lpOut = lpOut * warmthLP + filtered * (1 - warmthLP);

    const envIn = n < fadeInSamples ? n / fadeInSamples : 1;
    const envOut = n > len - fadeOutSamples ? Math.max(0, (len - n) / fadeOutSamples) : 1;
    const s = lpOut * envIn * envOut;
    out[n] = s;
    const absS = Math.abs(s);
    if (absS > peak) peak = absS;
  }

  if (peak > 1e-5) {
    const norm = 0.85 / peak;
    for (let i = 0; i < len; i++) out[i] *= norm;
  }
  return buffer;
}

interface ThemeTrackState {
  weight: number;
  appliedGain: number;
  nextStepTime: number;
  bar: number;
  step: number;
  loop: number;
  bpm: number;
  bus: GainNode | null;
}

interface SfxVoiceRecord {
  id: number;
  priority: number;
  startTime: number;
  endTime: number;
  gainEstimate: number;
  bus: GainNode;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  cleaned: boolean;
  steal: (now: number) => void;
  cleanup: (forceStop: boolean) => void;
}

interface ScooterProximityVoice {
  entityId: number;
  engineOsc: OscillatorNode;
  harmOsc: OscillatorNode;
  harmGain: GainNode;
  puttLfo: OscillatorNode;
  puttDepth: GainNode;
  puttGain: GainNode;
  toneFilter: BiquadFilterNode;
  distLp: BiquadFilterNode;
  outGain: GainNode;
  panner: AudioNode;
}

interface DogProximityVoice {
  entityId: number;
  growlOsc: OscillatorNode;
  growlBp: BiquadFilterNode;
  growlGain: GainNode;
  pantSrc: AudioBufferSourceNode;
  pantBp: BiquadFilterNode;
  pantLfo: OscillatorNode;
  pantDepth: GainNode;
  pantGain: GainNode;
  distLp: BiquadFilterNode;
  outGain: GainNode;
  panner: AudioNode;
}

interface BossProximityVoice {
  boilerOsc: OscillatorNode;
  boilerLp: BiquadFilterNode;
  boilerChugGain: GainNode;
  steamSrc: AudioBufferSourceNode;
  steamBp: BiquadFilterNode;
  steamChugGain: GainNode;
  valveBp: BiquadFilterNode;
  valveGain: GainNode;
  chugLfo: OscillatorNode;
  boilerLfoDepth: GainNode;
  steamLfoDepth: GainNode;
  distLp: BiquadFilterNode;
  outGain: GainNode;
  panner: AudioNode;
}

interface CrowdFormantBand {
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: AudioNode;
}

export function createGameAudio(customCtx?: BaseAudioContext): GameAudio {
  let ctx: BaseAudioContext | null = null;
  let ownsCtx = false;
  let isOffline = false;
  let offlineTime = 0;
  let disposed = false;
  let unlocked = false;
  let muted = false;
  let paused = false;
  let pageHidden = typeof document !== 'undefined' ? document.hidden : false;
  let visibilityBound = false;
  let suspendTimer: number | null = null;
  let schedulerTimer: number | null = null;
  let pendingStartFlourish = false;

  // Master & main buses
  let masterGain: GainNode | null = null;
  let pauseGain: GainNode | null = null;
  let musicBus: GainNode | null = null;
  let musicDuckGain: GainNode | null = null;
  let workshopFilter: BiquadFilterNode | null = null;
  let roadBus: GainNode | null = null;
  let sfxBus: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let limiter: WaveShaperNode | null = null;

  // 4 District Convolver Reverb network
  let reverbInputBus: GainNode | null = null;
  let reverbReturnHp: BiquadFilterNode | null = null;
  let reverbReturnGain: GainNode | null = null;
  let musicReverbSend: GainNode | null = null;
  let sfxReverbSend: GainNode | null = null;
  let roadReverbSend: GainNode | null = null;
  let crowdReverbSend: GainNode | null = null;
  const reverbConvolvers: Record<MusicThemeId, ConvolverNode | null> = {
    morning: null,
    sunset: null,
    rainy: null,
    carnival: null
  };
  const reverbWetGains: Record<MusicThemeId, GainNode | null> = {
    morning: null,
    sunset: null,
    rainy: null,
    carnival: null
  };
  const reverbWeights: Record<MusicThemeId, number> = {
    morning: 1,
    sunset: 0,
    rainy: 0,
    carnival: 0
  };
  const reverbAppliedGains: Record<MusicThemeId, number> = {
    morning: 1,
    sunset: 0.0001,
    rainy: 0.0001,
    carnival: 0.0001
  };
  const reverbConnected: Record<MusicThemeId, boolean> = {
    morning: false,
    sunset: false,
    rainy: false,
    carnival: false
  };
  const reverbIdleSec: Record<MusicThemeId, number> = {
    morning: 0,
    sunset: REVERB_SPECS.sunset.durationSec + 0.1,
    rainy: REVERB_SPECS.rainy.durationSec + 0.1,
    carnival: REVERB_SPECS.carnival.durationSec + 0.1
  };

  // Continuous ambient/road/rain/wet/carve/crowd synthesis nodes
  let noiseBuffer: AudioBuffer | null = null;
  let pinkRainBuffer: AudioBuffer | null = null;

  let roadSource: AudioBufferSourceNode | null = null;
  let roadFilter: BiquadFilterNode | null = null;
  let roadRumbleGain: GainNode | null = null;

  // Wet Tire Hiss (HP 2.8kHz -> Peaking 5.5kHz)
  let wetTireSource: AudioBufferSourceNode | null = null;
  let wetTireHp: BiquadFilterNode | null = null;
  let wetTirePeak: BiquadFilterNode | null = null;
  let wetTireGain: GainNode | null = null;

  // Carve / Skid Tire Rasp (BP 900-1600Hz + subtle squeal)
  let carveRaspSource: AudioBufferSourceNode | null = null;
  let carveRaspBp: BiquadFilterNode | null = null;
  let carveRaspGain: GainNode | null = null;
  let carveSquealOsc1: OscillatorNode | null = null;
  let carveSquealOsc2: OscillatorNode | null = null;
  let carveSquealBp: BiquadFilterNode | null = null;
  let carveSquealGain: GainNode | null = null;
  let carvePanNode: AudioNode | null = null;

  // Wind bed
  let windSource: AudioBufferSourceNode | null = null;
  let windFilter: BiquadFilterNode | null = null;
  let windGain: GainNode | null = null;

  // Rain drizzle bed
  let rainSource: AudioBufferSourceNode | null = null;
  let rainBodyFilter: BiquadFilterNode | null = null;
  let rainAirFilter: BiquadFilterNode | null = null;
  let rainBodyGain: GainNode | null = null;
  let rainAirGain: GainNode | null = null;
  let rainLfo: OscillatorNode | null = null;
  let rainLfoDepth: GainNode | null = null;
  let rainMasterGain: GainNode | null = null;
  let lastRainDropTime = 0;

  // Finish-Line Cheering Crowd Loop (5 formant bands + 3-6 Hz modulation + procedural hand-claps)
  let crowdSource: AudioBufferSourceNode | null = null;
  let crowdLfo1: OscillatorNode | null = null;
  let crowdLfo2: OscillatorNode | null = null;
  let crowdLfo3: OscillatorNode | null = null;
  const crowdLfoDepths: GainNode[] = [];
  const crowdBands: CrowdFormantBand[] = [];
  let crowdBedGain: GainNode | null = null;
  let crowdVictoryBoost = 0;
  let lastCrowdClapTime = -10;

  // Spatialized pooled continuous enemy proximity voices
  const scooterPool: ScooterProximityVoice[] = [];
  const dogPool: DogProximityVoice[] = [];
  let bossVoice: BossProximityVoice | null = null;

  // Voice management: strict 16-voice SFX pool + separate music voice cleanup set
  const activeSfxVoices: SfxVoiceRecord[] = [];
  let nextSfxVoiceId = 1;
  const activeMusicCleanups = new Set<() => void>();

  // Priority ducking state
  let duckPriorityLevel = 0;
  let duckTargetGain = 1.0;
  let duckReleaseAt = 0;

  // Cached procedural Karplus-Strong buffers
  const pluckCache = new Map<string, AudioBuffer>();

  // Bar-quantized dynamic groove scheduler state
  const tracks: Record<MusicThemeId, ThemeTrackState> = {
    morning: { weight: 1, appliedGain: 1, nextStepTime: 0, bar: 0, step: 0, loop: 0, bpm: 114, bus: null },
    sunset: { weight: 0, appliedGain: 0, nextStepTime: 0, bar: 0, step: 0, loop: 0, bpm: 118, bus: null },
    rainy: { weight: 0, appliedGain: 0, nextStepTime: 0, bar: 0, step: 0, loop: 0, bpm: 112, bus: null },
    carnival: { weight: 0, appliedGain: 0, nextStepTime: 0, bar: 0, step: 0, loop: 0, bpm: 124, bus: null }
  };

  let currentPhase: GamePhase = 'title';
  let prevPhase: GamePhase = 'title';
  let activeMusicTheme: MusicThemeId = 'morning';
  let queuedMusicTheme: MusicThemeId | null = null;
  let transitionFillArmed = false;
  let targetDistrictTheme: MusicThemeId = 'morning';

  let currentSpeed = 4.4;
  let currentBoostActive = 0;
  let currentCombo = 1;
  let currentFlowActive = false;
  let currentOverdriveActive = false;
  let currentBossActive = false;
  let currentBossPhase: 1 | 2 | 3 = 1;
  let currentBossOvertime = false;
  let currentRainStrength = 0;
  let lastVictoryFanfareTime = -10;

  // Upgrade-aware signature tiers (0..3) & dynamic carve/filter tracking
  let currentDrivetrainTier = 0;
  let currentBellTier = 0;
  let currentSuspensionTier = 0;
  let prevCarveTier = 0;
  let lastMusicFilterCutoff = 6500;

  // Event deduplication state (strict monotonic ev.id)
  let lastConsumedEventId = 0;
  let lastEventsRef: readonly GameEvent[] | null = null;
  const lastEnemyTelegraphByKind: Partial<Record<EnemyKind, number>> = {};

  // Continuous kinematic tick & lateral acceleration trackers
  let prevCrankTickIdx = -1;
  let prevCobbleIdx = -1;
  let cobbleRattleCounter = 0;
  let lastCrankAngle = 0;
  let lastArcLength = 0;
  let lastTickAudioTime = -10;
  let lastCobbleAudioTime = -10;
  let lastPigeonFlushTime = -10;
  let prevRiderX = 0;
  let prevRiderVx = 0;
  let smoothLatAccel = 0;
  let prevBossZ = 0;
  let hasPrevKinematics = false;

  const sfxRand = mulberry32(20260711);
  const crowdRand = mulberry32(20260919);

  const LOOKAHEAD_SEC = 0.14;
  const SCHEDULER_INTERVAL_MS = 45;

  function getNow(ac: BaseAudioContext): number {
    if (!isOffline) return ac.currentTime;
    return ac.currentTime > offlineTime ? ac.currentTime : offlineTime;
  }

  function canUseAudio(): boolean {
    return !disposed && ctx !== null && masterGain !== null && sfxBus !== null;
  }

  function isAudioRunning(): boolean {
    if (!ctx || disposed || paused) return false;
    if (isOffline) return true;
    return ctx.state === 'running' && !pageHidden;
  }

  function createPanNode(ac: BaseAudioContext, pan: number, dest: AudioNode): AudioNode {
    if (typeof ac.createStereoPanner === 'function') {
      const panner = ac.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      panner.connect(dest);
      return panner;
    }
    return dest;
  }

  function setPanValue(node: AudioNode, pan: number, time: number, tc = 0.03): void {
    if ('pan' in node) {
      const p = (node as StereoPannerNode).pan;
      if (tc > 0) {
        p.setTargetAtTime(clamp(pan, -1, 1), time, tc);
      } else {
        p.setValueAtTime(clamp(pan, -1, 1), time);
      }
    }
  }

  /** Register a scheduled music voice so dispose() leaves zero leaked nodes */
  function registerMusicVoice(
    triggerSource: AudioScheduledSourceNode,
    allSources: readonly AudioScheduledSourceNode[],
    allNodes: readonly AudioNode[]
  ): void {
    let cleaned = false;
    const cleanup = (forceStop: boolean) => {
      if (cleaned) return;
      cleaned = true;
      activeMusicCleanups.delete(cleanupRef);
      if (forceStop) {
        for (let i = 0; i < allSources.length; i++) {
          try {
            allSources[i].stop();
          } catch {
            // already stopped
          }
        }
      }
      for (let i = 0; i < allNodes.length; i++) {
        try {
          allNodes[i].disconnect();
        } catch {
          // already disconnected
        }
      }
    };
    const cleanupRef = () => cleanup(true);
    activeMusicCleanups.add(cleanupRef);
    triggerSource.onended = () => cleanup(false);
  }

  /** Prune finished SFX voices and enforce strict 16-voice cap via oldest/quietest stealing */
  function pruneAndCapSfxVoices(now: number, incomingPriority: number): void {
    for (let i = activeSfxVoices.length - 1; i >= 0; i--) {
      const v = activeSfxVoices[i];
      if (v.cleaned || v.endTime + 0.04 <= now) {
        activeSfxVoices.splice(i, 1);
        if (isOffline) {
          // Keep scheduled nodes connected until dispose() so OfflineAudioContext.startRendering() renders them!
          activeMusicCleanups.add(() => v.cleanup(true));
        } else {
          v.cleanup(false);
        }
      }
    }

    while (activeSfxVoices.length >= MAX_SIMULTANEOUS_SFX_VOICES) {
      let victimIdx = -1;
      let worstScore = Infinity;
      for (let i = 0; i < activeSfxVoices.length; i++) {
        const v = activeSfxVoices[i];
        // Lower priority, quieter gain, and older start time yield lowest score -> stolen first
        const ageBonus = Math.max(0, now - v.startTime) * 0.45;
        const score = v.priority * 10 + v.gainEstimate * 4 - ageBonus;
        if (score < worstScore) {
          worstScore = score;
          victimIdx = i;
        }
      }
      if (victimIdx < 0) break;
      const victim = activeSfxVoices[victimIdx];
      void incomingPriority;
      activeSfxVoices.splice(victimIdx, 1);
      victim.steal(now);
    }
  }

  /** Allocate a managed SFX voice bus (strictly capped at 16 simultaneous SFX voices) */
  function allocateSfxVoice(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    durationSec: number,
    priority: number,
    gainEstimate: number
  ): {
    bus: GainNode;
    addSource: (s: AudioScheduledSourceNode) => void;
    addNode: (n: AudioNode) => void;
    finalize: (triggerSource?: AudioScheduledSourceNode) => void;
  } {
    pruneAndCapSfxVoices(now, priority);

    const bus = ac.createGain();
    bus.gain.setValueAtTime(1.0, now);
    bus.connect(dest);

    const record: SfxVoiceRecord = {
      id: nextSfxVoiceId++,
      priority,
      startTime: now,
      endTime: now + Math.max(0.03, durationSec),
      gainEstimate,
      bus,
      sources: [],
      nodes: [bus],
      cleaned: false,
      steal(stealNow: number) {
        if (record.cleaned) return;
        const t = Math.max(ac.currentTime, stealNow);
        try {
          record.bus.gain.cancelScheduledValues(t);
          record.bus.gain.setValueAtTime(Math.max(0.0001, record.bus.gain.value), t);
          record.bus.gain.linearRampToValueAtTime(0.0001, t + 0.006);
        } catch {
          // ignore
        }
        for (let i = 0; i < record.sources.length; i++) {
          try {
            record.sources[i].stop(t + 0.008);
          } catch {
            // ignore
          }
        }
        if (isOffline) {
          // Keep connected through startRendering(); disconnect cleanly on dispose()
          activeMusicCleanups.add(() => record.cleanup(true));
        } else {
          // Keep tracked in activeMusicCleanups until onended runs so dispose() always disconnects stolen voices
          const stolenCleanup = () => record.cleanup(true);
          activeMusicCleanups.add(stolenCleanup);
          const trigger = record.sources[0];
          if (trigger) {
            trigger.onended = () => {
              activeMusicCleanups.delete(stolenCleanup);
              record.cleanup(false);
            };
          } else {
            activeMusicCleanups.delete(stolenCleanup);
            record.cleanup(true);
          }
          record.endTime = t + 0.01;
        }
      },
      cleanup(forceStop: boolean) {
        if (record.cleaned) return;
        record.cleaned = true;
        const idx = activeSfxVoices.indexOf(record);
        if (idx >= 0) activeSfxVoices.splice(idx, 1);
        if (forceStop) {
          for (let i = 0; i < record.sources.length; i++) {
            try {
              record.sources[i].stop();
            } catch {
              // ignore
            }
          }
        }
        for (let i = 0; i < record.nodes.length; i++) {
          try {
            record.nodes[i].disconnect();
          } catch {
            // ignore
          }
        }
      }
    };

    activeSfxVoices.push(record);

    return {
      bus,
      addSource(s: AudioScheduledSourceNode) {
        record.sources.push(s);
        record.nodes.push(s);
      },
      addNode(n: AudioNode) {
        record.nodes.push(n);
      },
      finalize(triggerSource?: AudioScheduledSourceNode) {
        const trigger = triggerSource ?? record.sources[0];
        if (trigger && !isOffline) {
          trigger.onended = () => record.cleanup(false);
        }
      }
    };
  }

  /** Priority ducking on musicDuckGain: -6dB (250ms) for boss/hit, -3dB for bell, none for routine pickups */
  function duckMusicPriority(
    ac: BaseAudioContext,
    now: number,
    targetGain: number,
    holdSec: number,
    releaseSec: number,
    priority: number
  ): void {
    if (!musicDuckGain) return;
    if (now < duckReleaseAt) {
      if (priority < duckPriorityLevel) return;
      if (priority === duckPriorityLevel && targetGain >= duckTargetGain && now + holdSec <= duckReleaseAt) {
        return;
      }
    }
    duckPriorityLevel = priority;
    duckTargetGain = targetGain;
    duckReleaseAt = now + holdSec;
    const t = Math.max(ac.currentTime, now);
    const g = musicDuckGain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(0.05, g.value), t);
    g.linearRampToValueAtTime(targetGain, t + 0.012);
    g.setValueAtTime(targetGain, t + 0.012 + holdSec);
    g.linearRampToValueAtTime(1.0, t + 0.012 + holdSec + releaseSec);
  }

  /** Lookup active district's current chord tones so setpieces & trick cues stay musically in key! */
  function getActiveChordMidis(): readonly [number, number, number, number] {
    const tr = tracks[activeMusicTheme];
    let chordName: ChordName;
    if (activeMusicTheme === 'morning') {
      chordName = MORNING_PROGRESSION[tr.bar % MORNING_PROGRESSION.length];
    } else if (activeMusicTheme === 'sunset') {
      chordName = SUNSET_PROGRESSION[tr.bar % SUNSET_PROGRESSION.length];
    } else if (activeMusicTheme === 'rainy') {
      chordName = RAINY_PROGRESSION[tr.bar % RAINY_PROGRESSION.length];
    } else {
      chordName = CARNIVAL_PROGRESSION[tr.bar % CARNIVAL_PROGRESSION.length];
    }
    return CHORD_VOICINGS[chordName];
  }

  function getCachedPluck(
    ac: BaseAudioContext,
    kind: 'uke' | 'ukeSoft' | 'nylon' | 'bass',
    midi: number
  ): AudioBuffer {
    const key = `${kind}:${midi}`;
    const existing = pluckCache.get(key);
    if (existing) return existing;

    if (pluckCache.size > 144) {
      const oldestKey = pluckCache.keys().next().value;
      if (oldestKey !== undefined) pluckCache.delete(oldestKey);
    }

    const freq = midiToFreq(midi);
    let buf: AudioBuffer;
    if (kind === 'bass') {
      buf = createPluckBuffer(ac, freq, 0.88, 0.30, 0.9968, 0.52, 9100 + midi * 37);
    } else if (kind === 'nylon') {
      buf = createPluckBuffer(ac, freq, 0.92, 0.42, 0.9965, 0.40, 7300 + midi * 31);
    } else if (kind === 'ukeSoft') {
      buf = createPluckBuffer(ac, freq, 0.72, 0.45, 0.9952, 0.34, 5200 + midi * 29);
    } else {
      buf = createPluckBuffer(ac, freq, 0.78, 0.56, 0.9958, 0.26, 2100 + midi * 19);
    }
    pluckCache.set(key, buf);
    return buf;
  }

  // ===========================================================================
  // MUSICAL INSTRUMENT VOICES (FOR BAR-QUANTIZED SCHEDULER & SFX HELPERS)
  // ===========================================================================
  function playMusicPluck(
    ac: BaseAudioContext,
    dest: AudioNode,
    kind: 'uke' | 'ukeSoft' | 'nylon' | 'bass',
    midi: number,
    time: number,
    gain: number,
    pan: number,
    durationSec?: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const buf = getCachedPluck(ac, kind, midi);
    const src = ac.createBufferSource();
    src.buffer = buf;

    const env = ac.createGain();
    const peakGain = Math.max(0.0001, gain);
    env.gain.setValueAtTime(peakGain, t);
    const stopAt = durationSec ? t + Math.min(buf.duration, durationSec) : t + buf.duration;
    if (durationSec && durationSec < buf.duration - 0.03) {
      env.gain.setValueAtTime(peakGain, Math.max(t + 0.01, stopAt - 0.045));
      env.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    }

    const outNode = createPanNode(ac, pan, dest);
    src.connect(env);
    env.connect(outNode);

    const nodes: AudioNode[] = outNode !== dest ? [src, env, outNode] : [src, env];
    registerMusicVoice(src, [src], nodes);
    src.start(t);
    src.stop(stopAt + 0.01);
  }

  function playBrushShaker(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    accent: number,
    pan = 0.28
  ): void {
    if (!noiseBuffer) return;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(6400 + accent * 1200, t);
    bp.Q.setValueAtTime(1.5, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.045 * accent, t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.062);

    const panNode = createPanNode(ac, pan, dest);
    src.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [src, bp, env, panNode] : [src, bp, env];
    registerMusicVoice(src, [src], nodes);
    src.start(t, sfxRand() * 1.4);
    src.stop(t + 0.075);
  }

  function playWoodBodyTap(ac: BaseAudioContext, dest: AudioNode, time: number, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(195, t);
    osc.frequency.exponentialRampToValueAtTime(118, t + 0.045);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

    const panNode = createPanNode(ac, -0.18, dest);
    osc.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [osc, env, panNode] : [osc, env];
    registerMusicVoice(osc, [osc], nodes);
    osc.start(t);
    osc.stop(t + 0.065);
  }

  function playClaveHit(ac: BaseAudioContext, dest: AudioNode, time: number, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(2460, t);
    osc2.frequency.setValueAtTime(3690, t);

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2550, t);
    bp.Q.setValueAtTime(4.2, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.0018);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.048);

    const panNode = createPanNode(ac, 0.34, dest);
    osc1.connect(bp);
    osc2.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [osc1, osc2, bp, env, panNode] : [osc1, osc2, bp, env];
    registerMusicVoice(osc1, [osc1, osc2], nodes);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.056);
    osc2.stop(t + 0.046);
  }

  function playCajon(ac: BaseAudioContext, dest: AudioNode, time: number, isSlap: boolean, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc = ac.createOscillator();
    osc.type = isSlap ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isSlap ? 240 : 124, t);
    osc.frequency.exponentialRampToValueAtTime(isSlap ? 112 : 66, t + 0.068);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, t + (isSlap ? 0.075 : 0.13));

    const panNode = createPanNode(ac, -0.22, dest);
    osc.connect(env);
    env.connect(panNode);

    const sources: AudioScheduledSourceNode[] = [osc];
    const nodes: AudioNode[] = panNode !== dest ? [osc, env, panNode] : [osc, env];

    if (isSlap && noiseBuffer) {
      const nSrc = ac.createBufferSource();
      nSrc.buffer = noiseBuffer;
      nSrc.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1650, t);
      bp.Q.setValueAtTime(1.8, t);
      const nEnv = ac.createGain();
      nEnv.gain.setValueAtTime(0.0001, t);
      nEnv.gain.linearRampToValueAtTime(gain * 0.42, t + 0.002);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);
      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(panNode);
      sources.push(nSrc);
      nodes.push(nSrc, bp, nEnv);
      nSrc.start(t, sfxRand() * 1.4);
      nSrc.stop(t + 0.05);
    }

    registerMusicVoice(osc, sources, nodes);
    osc.start(t);
    osc.stop(t + (isSlap ? 0.085 : 0.145));
  }

  function playAccordionNote(
    ac: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durSec: number,
    gain: number,
    pan: number,
    bright = 1.0
  ): void {
    const t = Math.max(ac.currentTime, time);
    const freq = midiToFreq(midi);
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.0038, t);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(880 * bright, t);
    lp.frequency.linearRampToValueAtTime(1950 * bright, t + Math.min(0.11, durSec * 0.25));
    lp.frequency.exponentialRampToValueAtTime(980 * bright, t + durSec);
    lp.Q.setValueAtTime(1.5, t);

    const env = ac.createGain();
    const attack = Math.min(0.048, durSec * 0.22);
    const release = Math.min(0.09, durSec * 0.3);
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + attack);
    env.gain.setValueAtTime(gain * 0.88, Math.max(t + attack, t + durSec - release));
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const panNode = createPanNode(ac, pan, dest);
    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [osc1, osc2, lp, env, panNode] : [osc1, osc2, lp, env];
    registerMusicVoice(osc1, [osc1, osc2], nodes);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + durSec + 0.02);
    osc2.stop(t + durSec + 0.02);
  }

  function playTubaNote(
    ac: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durSec: number,
    gain: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const freq = midiToFreq(midi);
    const osc = ac.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(390, t);
    lp.frequency.exponentialRampToValueAtTime(860, t + 0.028);
    lp.frequency.exponentialRampToValueAtTime(280, t + durSec);
    lp.Q.setValueAtTime(1.8, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    osc.connect(lp);
    lp.connect(env);
    env.connect(dest);

    registerMusicVoice(osc, [osc], [osc, lp, env]);
    osc.start(t);
    osc.stop(t + durSec + 0.015);
  }

  function playMusicBrassStab(
    ac: BaseAudioContext,
    dest: AudioNode,
    midis: readonly number[],
    time: number,
    durSec: number,
    gain: number,
    pan: number,
    cutoff = 2400
  ): void {
    const t = Math.max(ac.currentTime, time);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff * 0.45, t);
    lp.frequency.exponentialRampToValueAtTime(cutoff, t + Math.min(0.035, durSec * 0.3));
    lp.frequency.exponentialRampToValueAtTime(cutoff * 0.52, t + durSec);
    lp.Q.setValueAtTime(1.4, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.016);
    env.gain.setValueAtTime(gain * 0.8, Math.max(t + 0.02, t + durSec * 0.55));
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const panNode = createPanNode(ac, pan, dest);
    lp.connect(env);
    env.connect(panNode);

    const oscs: OscillatorNode[] = [];
    for (let i = 0; i < midis.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midis[i]) * (1 + (i - 1) * 0.0012), t);
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
      oscs.push(osc);
    }

    const nodes: AudioNode[] = panNode !== dest ? [...oscs, lp, env, panNode] : [...oscs, lp, env];
    registerMusicVoice(oscs[0], oscs, nodes);
  }

  function playCalliopeNote(
    ac: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durSec: number,
    gain: number,
    pan: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const freq = midiToFreq(midi);
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 2, t);

    const subG = ac.createGain();
    subG.gain.value = 0.28;

    const vib = ac.createOscillator();
    vib.type = 'sine';
    vib.frequency.setValueAtTime(5.6, t);
    const vibG = ac.createGain();
    vibG.gain.setValueAtTime(freq * 0.006, t);
    vib.connect(vibG);
    vibG.connect(osc1.frequency);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.012);
    env.gain.setValueAtTime(gain * 0.85, Math.max(t + 0.016, t + durSec - 0.04));
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const panNode = createPanNode(ac, pan, dest);
    osc1.connect(env);
    osc2.connect(subG);
    subG.connect(env);
    env.connect(panNode);

    const sources: AudioScheduledSourceNode[] = [osc1, osc2, vib];
    const nodes: AudioNode[] = panNode !== dest
      ? [osc1, osc2, subG, vib, vibG, env, panNode]
      : [osc1, osc2, subG, vib, vibG, env];
    registerMusicVoice(osc1, sources, nodes);

    osc1.start(t);
    osc2.start(t);
    vib.start(t);
    osc1.stop(t + durSec + 0.02);
    osc2.stop(t + durSec + 0.02);
    vib.stop(t + durSec + 0.02);
  }

  function playTambourine(ac: BaseAudioContext, dest: AudioNode, time: number, accent: number): void {
    if (!noiseBuffer) return;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const hp = ac.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(6200, t);
    hp.Q.setValueAtTime(1.2, t);

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(9800, t);
    bp.Q.setValueAtTime(2.0, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.058 * accent, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.088);

    const panNode = createPanNode(ac, 0.36, dest);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [src, hp, bp, env, panNode] : [src, hp, bp, env];
    registerMusicVoice(src, [src], nodes);
    src.start(t, sfxRand() * 1.4);
    src.stop(t + 0.098);
  }

  function playParadeSnare(ac: BaseAudioContext, dest: AudioNode, time: number, gain: number): void {
    if (!noiseBuffer) return;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2400, t);
    bp.Q.setValueAtTime(0.85, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);

    const tone = ac.createOscillator();
    tone.type = 'triangle';
    tone.frequency.setValueAtTime(195, t);
    tone.frequency.exponentialRampToValueAtTime(122, t + 0.05);
    const tEnv = ac.createGain();
    tEnv.gain.setValueAtTime(0.0001, t);
    tEnv.gain.linearRampToValueAtTime(gain * 0.72, t + 0.002);
    tEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

    const panNode = createPanNode(ac, -0.14, dest);
    src.connect(bp);
    bp.connect(env);
    env.connect(panNode);
    tone.connect(tEnv);
    tEnv.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest
      ? [src, bp, env, tone, tEnv, panNode]
      : [src, bp, env, tone, tEnv];
    registerMusicVoice(src, [src, tone], nodes);
    src.start(t, sfxRand() * 1.4);
    tone.start(t);
    src.stop(t + 0.095);
    tone.stop(t + 0.065);
  }

  /** Rising brush-cymbal swell for bar-quantized district transition fills */
  function playCymbalTransitionSwell(
    ac: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    swellDur: number
  ): void {
    if (!noiseBuffer) return;
    const t0 = Math.max(ac.currentTime, startTime);
    const dur = clamp(swellDur, 0.25, 1.4);
    const tPeak = t0 + dur;
    const tEnd = tPeak + 0.42;

    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const hp = ac.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3400, t0);
    hp.frequency.exponentialRampToValueAtTime(6800, tPeak);
    hp.frequency.exponentialRampToValueAtTime(4200, tEnd);

    const bp = ac.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.setValueAtTime(8400, t0);
    bp.gain.setValueAtTime(5.5, t0);
    bp.Q.setValueAtTime(1.4, t0);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(0.115, tPeak);
    env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

    src.connect(hp);
    hp.connect(bp);
    bp.connect(env);
    env.connect(dest);

    registerMusicVoice(src, [src], [src, hp, bp, env]);
    src.start(t0, sfxRand() * 1.4);
    src.stop(tEnd + 0.02);
  }

  /** Dramatic low brass/cello ostinato layer during active Boss battle */
  function playBossOstinatoNote(
    ac: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durSec: number,
    gain: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const freq = midiToFreq(midi);
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 0.5, t);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(460, t);
    lp.frequency.exponentialRampToValueAtTime(920, t + 0.025);
    lp.frequency.exponentialRampToValueAtTime(310, t + durSec);
    lp.Q.setValueAtTime(2.0, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(env);
    env.connect(dest);

    registerMusicVoice(osc1, [osc1, osc2], [osc1, osc2, lp, env]);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + durSec + 0.02);
    osc2.stop(t + durSec + 0.02);
  }

  /** Punchy click-free Flow x7 rhythmic kick drum synced to the bar/beat clock */
  function playFlowPunchKick(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    gain: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(142, t);
    osc.frequency.exponentialRampToValueAtTime(50, t + 0.072);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.0035);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.125);

    const clickOsc = ac.createOscillator();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(520, t);
    clickOsc.frequency.exponentialRampToValueAtTime(165, t + 0.018);

    const clickEnv = ac.createGain();
    clickEnv.gain.setValueAtTime(0.0001, t);
    clickEnv.gain.linearRampToValueAtTime(gain * 0.34, t + 0.002);
    clickEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);

    osc.connect(env);
    env.connect(dest);
    clickOsc.connect(clickEnv);
    clickEnv.connect(dest);

    registerMusicVoice(osc, [osc, clickOsc], [osc, env, clickOsc, clickEnv]);
    osc.start(t);
    clickOsc.start(t);
    osc.stop(t + 0.135);
    clickOsc.stop(t + 0.028);
  }

  /** Crisp Flow x7 rhythmic shaker/hat pulse synced to the bar/beat clock */
  function playFlowPulseShaker(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    accent: number,
    pan: number
  ): void {
    if (!noiseBuffer) return;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const hp = ac.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(7200, t);
    hp.Q.setValueAtTime(0.9, t);

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(9200 + accent * 1400, t);
    bp.Q.setValueAtTime(1.8, t);

    const dur = 0.044 + accent * 0.018;
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.056 * accent, t + 0.0035);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    const panNode = createPanNode(ac, pan, dest);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [src, hp, bp, env, panNode] : [src, hp, bp, env];
    registerMusicVoice(src, [src], nodes);
    src.start(t, sfxRand() * 1.4);
    src.stop(t + dur + 0.012);
  }

  /** Bright heroic melodic lead voice entering at Flow x8 (click-free, bar/beat synced) */
  function playHeroicFlowLeadNote(
    ac: BaseAudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durSec: number,
    gain: number,
    pan: number
  ): void {
    const t = Math.max(ac.currentTime, time);
    const safeDur = Math.max(0.11, durSec);
    const freq = midiToFreq(midi);
    const nyquistSafe = ac.sampleRate * 0.44;

    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 1.0032, t);

    const vib = ac.createOscillator();
    vib.type = 'sine';
    vib.frequency.setValueAtTime(5.6, t);
    const vibG = ac.createGain();
    vibG.gain.setValueAtTime(freq * 0.0042, t);
    vib.connect(vibG);
    vibG.connect(osc1.frequency);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(nyquistSafe, 1350), t);
    lp.frequency.exponentialRampToValueAtTime(
      Math.min(nyquistSafe, currentOverdriveActive ? 5400 : 4200),
      t + Math.min(0.038, safeDur * 0.25)
    );
    lp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 2300), t + safeDur);
    lp.Q.setValueAtTime(1.5, t);

    const attack = Math.min(0.014, safeDur * 0.16);
    const release = Math.min(0.045, safeDur * 0.30);
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + attack);
    env.gain.setValueAtTime(gain * 0.86, Math.max(t + attack + 0.004, t + safeDur - release));
    env.gain.exponentialRampToValueAtTime(0.0001, t + safeDur);

    const panNode = createPanNode(ac, pan, dest);
    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(env);
    env.connect(panNode);

    const sources: AudioScheduledSourceNode[] = [osc1, osc2, vib];
    const nodes: AudioNode[] =
      panNode !== dest
        ? [osc1, osc2, vib, vibG, lp, env, panNode]
        : [osc1, osc2, vib, vibG, lp, env];

    if (freq * 2 < nyquistSafe) {
      const shimmer = ac.createOscillator();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(freq * 2, t);
      const shimG = ac.createGain();
      shimG.gain.setValueAtTime(currentOverdriveActive ? 0.24 : 0.15, t);
      shimmer.connect(shimG);
      shimG.connect(env);
      shimmer.start(t);
      shimmer.stop(t + safeDur + 0.015);
      sources.push(shimmer);
      nodes.push(shimmer, shimG);
    }

    registerMusicVoice(osc1, sources, nodes);
    osc1.start(t);
    osc2.start(t);
    vib.start(t);
    osc1.stop(t + safeDur + 0.018);
    osc2.stop(t + safeDur + 0.018);
    vib.stop(t + safeDur + 0.018);
  }

  // ===========================================================================
  // 4 DISTRICT ARRANGEMENTS + ADAPTIVE INTENSITY LAYERS + BAR-QUANTIZED FILLS
  // ===========================================================================
  function isCozyPhase(): boolean {
    return currentPhase === 'title' || currentPhase === 'levels' || currentPhase === 'garage';
  }

  function computeTargetBpm(id: MusicThemeId): number {
    const spec = DISTRICT_TEMPOS[id];
    if (isCozyPhase()) return spec.cozy;
    if (currentBossActive && currentPhase === 'playing') return spec.boss;
    if (currentFlowActive || currentBoostActive > 0) return spec.excited;
    return spec.base;
  }

  /** Shared adaptive intensity overlay: Boost drive, Combo>=5/Flow brass, x7 rhythmic pulse, x8 heroic lead, Boss ostinato */
  function scheduleAdaptiveLayers(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    chordNotes: readonly [number, number, number, number],
    bassRoot: number,
    bar: number,
    step: number,
    stepsPerBar: number,
    stepSec: number,
    isFillBar: boolean
  ): void {
    if (isCozyPhase()) return;

    const boostLayer = currentBoostActive > 0;
    const flowOrHighCombo = currentFlowActive || currentCombo >= 5;
    const x7PulseLayer = currentCombo >= 7;
    const x8HeroicLeadLayer = currentCombo >= 8;
    const bossLayer = currentBossActive && currentPhase === 'playing';

    // Layer 1: Boost Percussion Drive
    if (boostLayer) {
      if (step % 2 === 1) {
        playTambourine(ac, dest, time, 0.72);
      }
      if (step === 4 || step === 12 || (stepsPerBar === 12 && step === 8)) {
        playParadeSnare(ac, dest, time, 0.088);
      }
    }

    // Layer 2: Combo >= 5 / Flow Bright Brass & Soaring Countermelody
    if (flowOrHighCombo) {
      const flowGain = currentFlowActive ? 0.105 : 0.072;
      if (step === 0 || step === 6 || step === 10 || (stepsPerBar === 12 && step === 8)) {
        const counterMidi =
          step === 0
            ? chordNotes[3] + 12
            : step === 6
              ? chordNotes[2] + 12
              : chordNotes[0] + 12;
        playMusicBrassStab(
          ac,
          dest,
          [counterMidi - 12, counterMidi],
          time,
          Math.max(0.14, stepSec * 2.2),
          flowGain,
          step % 4 === 0 ? -0.28 : 0.28,
          currentFlowActive ? 3400 : 2650
        );
      }
      if (currentFlowActive && step % 4 === 2) {
        playCalliopeNote(ac, dest, chordNotes[3] + 12, time, stepSec * 1.6, 0.068, -0.24);
      }
    }

    // Layer 2b (Opus T2-1): x7+ Punchy Rhythmic Drum & Shaker Pulse synced to bar/beat clock
    if (x7PulseLayer) {
      const isWaltzBar = stepsPerBar === 12;
      const isBeat = step % 4 === 0;
      const isPickupKick = isWaltzBar ? step === 10 : step === 14;
      if (isBeat) {
        playFlowPunchKick(ac, dest, time, step === 0 ? 0.185 : 0.142);
      } else if (isPickupKick) {
        playFlowPunchKick(ac, dest, time, 0.105);
      }

      if (isWaltzBar) {
        if (step === 4 || step === 8) {
          playParadeSnare(ac, dest, time, 0.068);
        }
      } else if (step === 4 || step === 12) {
        playParadeSnare(ac, dest, time, 0.082);
      }

      const shakerAccent = step % 4 === 2 ? 1.15 : step % 2 === 1 ? 0.72 : 0.52;
      const shakerPan = step % 2 === 0 ? -0.32 : 0.32;
      playFlowPulseShaker(ac, dest, time, shakerAccent, shakerPan);
    }

    // Layer 2c (Opus T2-1): x8 Bright Heroic Melodic Lead Voice synced cleanly to bar/beat clock
    if (x8HeroicLeadLayer) {
      const isOddBar = (bar & 1) === 1;
      const leadGain = currentOverdriveActive ? 0.142 : 0.122;
      let leadMidi: number | null = null;
      let leadDurSteps = 2;

      if (stepsPerBar === 12) {
        // 3/4 waltz heroic counter-phrase
        if (!isOddBar) {
          if (step === 0) {
            leadMidi = chordNotes[1] + 24;
            leadDurSteps = 3.5;
          } else if (step === 4) {
            leadMidi = chordNotes[2] + 12;
            leadDurSteps = 3.5;
          } else if (step === 8) {
            leadMidi = chordNotes[3] + 12;
            leadDurSteps = 3.5;
          }
        } else {
          if (step === 0) {
            leadMidi = chordNotes[3] + 12;
            leadDurSteps = 3.5;
          } else if (step === 4) {
            leadMidi = chordNotes[0] + 12;
            leadDurSteps = 2;
          } else if (step === 6) {
            leadMidi = chordNotes[2] + 12;
            leadDurSteps = 2;
          } else if (step === 8) {
            leadMidi = chordNotes[1] + 24;
            leadDurSteps = 3.5;
          }
        }
      } else {
        // 4/4 soaring heroic fanfare melody
        if (!isOddBar) {
          if (step === 0) {
            leadMidi = chordNotes[1] + 24;
            leadDurSteps = 2.8;
          } else if (step === 3) {
            leadMidi = chordNotes[2] + 12;
            leadDurSteps = 1.1;
          } else if (step === 4) {
            leadMidi = chordNotes[0] + 12;
            leadDurSteps = 3.6;
          } else if (step === 8) {
            leadMidi = chordNotes[3] + 12;
            leadDurSteps = 1.9;
          } else if (step === 10) {
            leadMidi = chordNotes[0] + 12;
            leadDurSteps = 1.9;
          } else if (step === 12) {
            leadMidi = chordNotes[1] + 24;
            leadDurSteps = 3.6;
          }
        } else {
          if (step === 0) {
            leadMidi = chordNotes[0] + 12;
            leadDurSteps = 1.9;
          } else if (step === 2) {
            leadMidi = chordNotes[3] + 12;
            leadDurSteps = 1.9;
          } else if (step === 4) {
            leadMidi = chordNotes[1] + 24;
            leadDurSteps = 3.6;
          } else if (step === 8) {
            leadMidi = chordNotes[3] + 12;
            leadDurSteps = 2.8;
          } else if (step === 11) {
            leadMidi = chordNotes[0] + 12;
            leadDurSteps = 1.1;
          } else if (step === 12) {
            leadMidi = chordNotes[2] + 12;
            leadDurSteps = 3.6;
          }
        }
      }

      if (leadMidi !== null) {
        const clampedMidi = clamp(leadMidi, 72, 91);
        const leadPan = isOddBar ? 0.16 : -0.16;
        playHeroicFlowLeadNote(ac, dest, clampedMidi, time, leadDurSteps * stepSec, leadGain, leadPan);
      }
    }

    // Layer 3: Boss Dramatic Low Ostinato (intensifies with bossPhase 1 -> 2 -> 3 & overtime)
    if (bossLayer) {
      const ostStep = step % 4;
      if (ostStep === 0 || ostStep === 2 || (currentBossPhase >= 2 && ostStep === 3)) {
        const pitchOffset = ostStep === 0 ? 0 : ostStep === 2 ? 7 : currentBossPhase >= 3 ? 10 : 5;
        const oGain = currentBossOvertime ? 0.165 : 0.115 + currentBossPhase * 0.015;
        playBossOstinatoNote(ac, dest, bassRoot + pitchOffset, time, stepSec * 1.55, oGain);
      }
      if (step >= stepsPerBar - 4) {
        playParadeSnare(ac, dest, time, 0.075 + (step - (stepsPerBar - 4)) * 0.018);
      }
    }

    // Bar-Quantized District Transition Fill (1-bar fill + cymbal swell into the incoming bar line!)
    if (isFillBar) {
      if (step === Math.floor(stepsPerBar * 0.5)) {
        playCymbalTransitionSwell(ac, dest, time, stepSec * (stepsPerBar - step));
      }
      if (step >= stepsPerBar - 4) {
        const fillProgress = (step - (stepsPerBar - 4)) / 3;
        playParadeSnare(ac, dest, time, 0.08 + fillProgress * 0.065);
        playTambourine(ac, dest, time, 0.75 + fillProgress * 0.45);
      }
    }
  }

  function scheduleMorningStep(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    bar: number,
    step: number,
    sixteenthSec: number,
    isFillBar: boolean
  ): void {
    const chordName = MORNING_PROGRESSION[bar % MORNING_PROGRESSION.length];
    const chordNotes = CHORD_VOICINGS[chordName];
    const bassBar = MORNING_BASS_BARS[bar % MORNING_BASS_BARS.length];

    if (isCozyPhase()) {
      const strIdx = TITLE_ARP_STRING[step];
      if (strIdx !== undefined) {
        const pan = -0.22 + strIdx * 0.14;
        const accent = step === 0 ? 0.24 : step === 8 ? 0.20 : 0.16;
        playMusicPluck(ac, dest, 'ukeSoft', chordNotes[strIdx], time, accent, pan, 0.65);
      }
      if (step === 0) {
        playMusicPluck(ac, dest, 'bass', bassBar[0], time, 0.22, 0, 0.85);
      } else if (step === 8) {
        playMusicPluck(ac, dest, 'bass', bassBar[1], time, 0.15, 0, 0.7);
      }
      if (currentPhase !== 'garage' && (step === 0 || step === 4 || step === 12)) {
        const barMel = MORNING_MELODY_BARS[bar % MORNING_MELODY_BARS.length];
        for (let i = 0; i < barMel.length; i++) {
          const note = barMel[i];
          if (note.step === step) {
            playMusicPluck(ac, dest, 'ukeSoft', note.midi, time, 0.14, 0.18, Math.max(0.42, note.durSteps * sixteenthSec * 1.15));
            break;
          }
        }
      }
      return;
    }

    const strum = STRUM_SLOTS[step];
    if (strum) {
      const stagger = strum.dir > 0 ? 0.0095 : 0.008;
      const timbre = strum.dir > 0 ? 'uke' : 'ukeSoft';
      const baseGain = 0.165 * strum.accent;
      for (let s = 0; s < 4; s++) {
        const strIdx = strum.dir > 0 ? s : 3 - s;
        playMusicPluck(ac, dest, timbre, chordNotes[strIdx], time + s * stagger, baseGain, -0.24 + strIdx * 0.15, 0.52);
      }
    }

    const barMel = MORNING_MELODY_BARS[bar % MORNING_MELODY_BARS.length];
    for (let i = 0; i < barMel.length; i++) {
      const note = barMel[i];
      if (note.step === step) {
        const dur = Math.max(0.36, note.durSteps * sixteenthSec * 1.18);
        playMusicPluck(ac, dest, 'uke', note.midi, time, 0.28, 0.15, dur);
        if (
          (currentBoostActive > 0 && (step === 0 || step === 4 || step === 8)) ||
          (tracks.morning.loop % 2 === 1 && currentSpeed > 8.8 && step === 4)
        ) {
          playMusicPluck(ac, dest, 'uke', note.midi + 12, time + 0.012, 0.10, -0.22, 0.34);
        }
        break;
      }
    }

    if (step === 0) playMusicPluck(ac, dest, 'bass', bassBar[0], time, 0.32, 0, 0.78);
    else if (step === 8) playMusicPluck(ac, dest, 'bass', bassBar[1], time, 0.26, 0, 0.68);
    else if (step === 14) playMusicPluck(ac, dest, 'bass', bassBar[2], time, 0.21, 0, 0.36);

    if (step % 2 === 0) {
      const isBackbeat = step === 4 || step === 12;
      const shakerAccent = isBackbeat ? 1.1 : step % 4 === 2 ? 0.82 : 0.56;
      const speedEnergy = clamp((currentSpeed - 5.2) / 7.5, 0.2, 1.0);
      playBrushShaker(ac, dest, time, shakerAccent * (0.65 + 0.35 * speedEnergy));
    }
    if (step === 4 || step === 12) {
      playWoodBodyTap(ac, dest, time, currentBoostActive > 0 ? 0.12 : 0.085);
    }

    scheduleAdaptiveLayers(ac, dest, time, chordNotes, bassBar[0], bar, step, 16, sixteenthSec, isFillBar);
  }

  function scheduleSunsetStep(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    bar: number,
    step: number,
    sixteenthSec: number,
    isFillBar: boolean
  ): void {
    const chordName = SUNSET_PROGRESSION[bar % SUNSET_PROGRESSION.length];
    const chordNotes = CHORD_VOICINGS[chordName];
    const bassBar = SUNSET_BASS_BARS[bar % SUNSET_BASS_BARS.length];
    const isClaveBar0 = bar % 2 === 0;

    if (isCozyPhase()) {
      const strIdx = TITLE_ARP_STRING[step];
      if (strIdx !== undefined) {
        playMusicPluck(ac, dest, 'nylon', chordNotes[strIdx], time, step === 0 ? 0.23 : 0.16, -0.2 + strIdx * 0.14, 0.72);
      }
      if (step === 0) playMusicPluck(ac, dest, 'bass', bassBar[0], time, 0.21, 0, 0.82);
      else if (step === 6) playMusicPluck(ac, dest, 'bass', bassBar[1], time, 0.16, 0, 0.65);
      if (currentPhase !== 'garage' && (isClaveBar0 ? CLAVE_BAR_0.has(step) : CLAVE_BAR_1.has(step))) {
        playClaveHit(ac, dest, time, 0.06);
      }
      return;
    }

    const strum = RUMBA_STRUMS[step];
    if (strum) {
      const stagger = strum.dir > 0 ? 0.011 : 0.0085;
      const baseGain = 0.165 * strum.accent;
      for (let s = 0; s < 4; s++) {
        const strIdx = strum.dir > 0 ? s : 3 - s;
        playMusicPluck(ac, dest, 'nylon', chordNotes[strIdx], time + s * stagger, baseGain, -0.26 + strIdx * 0.16, 0.56);
      }
      if (strum.slap) {
        playCajon(ac, dest, time, true, currentBoostActive > 0 ? 0.14 : 0.105);
      }
    }

    if (step === 0) playMusicPluck(ac, dest, 'bass', bassBar[0], time, 0.34, 0, 0.76);
    else if (step === 6) playMusicPluck(ac, dest, 'bass', bassBar[1], time, 0.27, 0, 0.56);
    else if (step === 12) playMusicPluck(ac, dest, 'bass', bassBar[2], time, 0.24, 0, 0.44);

    if (isClaveBar0 ? CLAVE_BAR_0.has(step) : CLAVE_BAR_1.has(step)) {
      playClaveHit(ac, dest, time, currentBoostActive > 0 ? 0.145 : 0.115);
    }

    if (step === 0 || step === 8) {
      playCajon(ac, dest, time, false, step === 0 ? 0.17 : 0.11);
    }

    const barMel = SUNSET_MELODY_BARS[bar % SUNSET_MELODY_BARS.length];
    for (let i = 0; i < barMel.length; i++) {
      const note = barMel[i];
      if (note.step === step) {
        playMusicPluck(ac, dest, 'nylon', note.midi, time, 0.29, 0.18, Math.max(0.42, note.durSteps * sixteenthSec * 1.25));
        if (currentBoostActive > 0 && (step === 0 || step === 6 || step === 12)) {
          playMusicPluck(ac, dest, 'uke', note.midi + 12, time + 0.015, 0.09, -0.24, 0.36);
        }
        break;
      }
    }

    if (step % 4 === 2) {
      playBrushShaker(ac, dest, time, 0.65, 0.4);
    }

    scheduleAdaptiveLayers(ac, dest, time, chordNotes, bassBar[0], bar, step, 16, sixteenthSec, isFillBar);
  }

  function scheduleRainyStep(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    bar: number,
    step: number,
    stepSec: number,
    isFillBar: boolean
  ): void {
    const chordName = RAINY_PROGRESSION[bar % RAINY_PROGRESSION.length];
    const chordNotes = CHORD_VOICINGS[chordName];
    const bassMidi = RAINY_BASS_BARS[bar % RAINY_BASS_BARS.length];
    const isCozy = isCozyPhase();

    if (step === 0) {
      playMusicPluck(ac, dest, 'bass', bassMidi, time, isCozy ? 0.20 : 0.30, -0.06, 0.92);
      if (!isCozy) {
        playAccordionNote(ac, dest, chordNotes[1], time, stepSec * 10.5, 0.055, -0.26, 0.72);
        playAccordionNote(ac, dest, chordNotes[2], time, stepSec * 10.5, 0.055, -0.18, 0.72);
      }
    }

    if (step === 4 || step === 8) {
      const g = isCozy ? 0.11 : 0.16;
      for (let s = 0; s < 3; s++) {
        playMusicPluck(ac, dest, 'nylon', chordNotes[s + 1], time + s * 0.01, g * (step === 4 ? 1.0 : 0.85), -0.24 + s * 0.14, 0.42);
      }
      if (!isCozy && currentPhase !== 'victory') {
        playBrushShaker(ac, dest, time, step === 4 ? 0.55 : 0.42, 0.2);
      }
    }

    if (currentPhase !== 'garage') {
      const barMel = RAINY_MELODY_BARS[bar % RAINY_MELODY_BARS.length];
      for (let i = 0; i < barMel.length; i++) {
        const note = barMel[i];
        if (note.step === step) {
          const dur = Math.max(0.32, note.durSteps * stepSec * 0.94);
          playAccordionNote(ac, dest, note.midi, time, dur, isCozy ? 0.105 : 0.16, 0.16, isCozy ? 0.78 : 1.02);
          break;
        }
      }
    }

    scheduleAdaptiveLayers(ac, dest, time, chordNotes, bassMidi, bar, step, 12, stepSec, isFillBar);
  }

  function scheduleCarnivalStep(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    bar: number,
    step: number,
    sixteenthSec: number,
    isFillBar: boolean
  ): void {
    const chordName = CARNIVAL_PROGRESSION[bar % CARNIVAL_PROGRESSION.length];
    const chordNotes = CHORD_VOICINGS[chordName];
    const bassBar = CARNIVAL_BASS_BARS[bar % CARNIVAL_BASS_BARS.length];
    const boss = currentBossActive && currentPhase === 'playing';

    if (isCozyPhase()) {
      const strIdx = TITLE_ARP_STRING[step];
      if (strIdx !== undefined) {
        playMusicPluck(ac, dest, 'uke', chordNotes[strIdx], time, 0.16, -0.2 + strIdx * 0.14, 0.52);
      }
      if (step === 0) playTubaNote(ac, dest, bassBar[0], time, 0.34, 0.15);
      else if (step === 8) playTubaNote(ac, dest, bassBar[1], time, 0.30, 0.13);
      if (step === 4 || step === 12) playTambourine(ac, dest, time, 0.55);
      return;
    }

    if (step === 0) playTubaNote(ac, dest, bassBar[0], time, 0.24, boss ? 0.33 : 0.27);
    else if (step === 8) playTubaNote(ac, dest, bassBar[1], time, 0.22, boss ? 0.30 : 0.24);
    else if (step === 14) playTubaNote(ac, dest, bassBar[2], time, 0.16, boss ? 0.25 : 0.19);
    else if (boss && step === 6) playTubaNote(ac, dest, bassBar[0] + 12, time, 0.12, 0.18);

    if (step === 4 || step === 12 || (boss && (step === 0 || step === 10))) {
      const brassChord = boss && step === 0
        ? [chordNotes[1], chordNotes[2], chordNotes[3], chordNotes[1] + 12]
        : [chordNotes[1], chordNotes[2], chordNotes[3]];
      playMusicBrassStab(
        ac,
        dest,
        brassChord,
        time,
        boss ? 0.145 : 0.17,
        boss ? 0.125 : 0.095,
        step % 8 === 4 ? -0.22 : 0.22,
        boss ? 2850 : 2100
      );
    }

    const barMel = CARNIVAL_MELODY_BARS[bar % CARNIVAL_MELODY_BARS.length];
    for (let i = 0; i < barMel.length; i++) {
      const note = barMel[i];
      if (note.step === step) {
        const dur = Math.max(0.18, note.durSteps * sixteenthSec * 0.92);
        playCalliopeNote(ac, dest, note.midi, time, dur, boss ? 0.17 : 0.145, 0.14);
        if (boss && (step === 0 || step === 4 || step === 8 || step === 12)) {
          playMusicBrassStab(ac, dest, [note.midi - 12], time, dur * 0.72, 0.085, -0.18, 2900);
        } else if (currentBoostActive > 0 && step === 4) {
          playCalliopeNote(ac, dest, note.midi + 12, time + 0.01, dur * 0.75, 0.075, -0.25);
        }
        break;
      }
    }

    if (step % 2 === 0) {
      const isOff = step % 4 === 2;
      const isBack = step === 4 || step === 12;
      const accent = boss ? (isBack ? 1.3 : isOff ? 1.0 : 0.78) : isBack ? 1.12 : isOff ? 0.85 : 0.54;
      playTambourine(ac, dest, time, accent);
    } else if (boss && (step === 7 || step === 15)) {
      playTambourine(ac, dest, time, 0.72);
    }

    if (boss && (step === 4 || step === 12 || step === 14)) {
      playParadeSnare(ac, dest, time, step === 14 ? 0.09 : 0.13);
    } else if (!boss && (step === 4 || step === 12)) {
      playWoodBodyTap(ac, dest, time, 0.09);
    }

    scheduleAdaptiveLayers(ac, dest, time, chordNotes, bassBar[0], bar, step, 16, sixteenthSec, isFillBar);
  }

  function pumpTrack(ac: BaseAudioContext, id: MusicThemeId, now: number): MusicThemeId | null {
    const track = tracks[id];
    if (!track.bus || (track.weight <= 0.012 && id !== activeMusicTheme)) {
      track.nextStepTime = now + 0.04;
      return null;
    }

    if (track.nextStepTime < now - 0.15) {
      track.nextStepTime = now + 0.04;
    }

    const isWaltz = id === 'rainy';
    const stepsPerBar = isWaltz ? 12 : 16;
    const progLen = id === 'sunset' ? SUNSET_PROGRESSION.length : 16;
    let safety = 0;

    while (track.nextStepTime < now + LOOKAHEAD_SEC && safety < 16) {
      // Bar boundary: step tempo cleanly AND execute any bar-quantized district transition!
      if (track.step === 0) {
        track.bpm = computeTargetBpm(id);

        if (id === activeMusicTheme && queuedMusicTheme !== null && queuedMusicTheme !== activeMusicTheme) {
          if (transitionFillArmed) {
            const nextTheme = queuedMusicTheme;
            const barDownbeat = track.nextStepTime;
            activeMusicTheme = nextTheme;
            queuedMusicTheme = null;
            transitionFillArmed = false;

            const nextTrack = tracks[nextTheme];
            nextTrack.bar = 0;
            nextTrack.step = 0;
            nextTrack.bpm = computeTargetBpm(nextTheme);
            nextTrack.nextStepTime = barDownbeat;
            if (nextTrack.weight < 0.05) {
              nextTrack.weight = 0.05;
            }
            return nextTheme;
          } else {
            transitionFillArmed = true;
          }
        }
      }

      const stepSec = 60 / clamp(track.bpm, 92, 146) / 4;
      let swingOffset = 0;
      if (!isWaltz && track.step % 4 === 2) {
        swingOffset = stepSec * (currentBossActive && id === 'carnival' ? 0.04 : id === 'sunset' ? 0.06 : 0.11);
      }
      const scheduledTime = track.nextStepTime + swingOffset;
      const isFillBar = id === activeMusicTheme && transitionFillArmed && queuedMusicTheme !== null;

      if (id === 'morning') {
        scheduleMorningStep(ac, track.bus, scheduledTime, track.bar, track.step, stepSec, isFillBar);
      } else if (id === 'sunset') {
        scheduleSunsetStep(ac, track.bus, scheduledTime, track.bar, track.step, stepSec, isFillBar);
      } else if (id === 'rainy') {
        scheduleRainyStep(ac, track.bus, scheduledTime, track.bar, track.step, stepSec, isFillBar);
      } else {
        scheduleCarnivalStep(ac, track.bus, scheduledTime, track.bar, track.step, stepSec, isFillBar);
      }

      track.nextStepTime += stepSec;
      track.step++;
      if (track.step >= stepsPerBar) {
        track.step = 0;
        track.bar++;
        if (track.bar >= progLen) {
          track.bar = 0;
          track.loop++;
        }
      }
      safety++;
    }
    return null;
  }

  function pumpScheduler(): void {
    if (!canUseAudio() || !ctx) return;
    if (!isAudioRunning() || muted) return;
    if (currentPhase === 'gameover' || currentPhase === 'paused') return;

    const now = getNow(ctx);

    for (let tIdx = 0; tIdx < MUSIC_THEMES.length; tIdx++) {
      const id = MUSIC_THEMES[tIdx];
      const swappedTo = pumpTrack(ctx, id, now);
      if (swappedTo !== null && MUSIC_THEMES.indexOf(swappedTo) < tIdx) {
        // Immediately schedule Beat 1 of an earlier-indexed incoming district on the exact bar downbeat
        pumpTrack(ctx, swappedTo, now);
      }
    }
  }

  // ===========================================================================
  // TACTILE BIKE FOLEY & AMBIENT MICRO-CUES (CHAIN, COBBLE, BRASS RATTLE, CLAPS)
  // ===========================================================================
  function playChainTick(ac: BaseAudioContext, dest: AudioNode, time: number, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(3150, t);
    osc2.frequency.setValueAtTime(5680, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.0012);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.011);

    const panNode = createPanNode(ac, 0.14, dest);
    osc1.connect(env);
    osc2.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [osc1, osc2, env, panNode] : [osc1, osc2, env];
    registerMusicVoice(osc1, [osc1, osc2], nodes);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.014);
    osc2.stop(t + 0.014);
  }

  function playCobbleBump(ac: BaseAudioContext, dest: AudioNode, time: number, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc = ac.createOscillator();
    osc.type = 'sine';
    const baseFreq = 78 + sfxRand() * 48;
    osc.frequency.setValueAtTime(baseFreq, t);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.68, t + 0.022);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.026);

    osc.connect(env);
    env.connect(dest);

    registerMusicVoice(osc, [osc], [osc, env]);
    osc.start(t);
    osc.stop(t + 0.032);
  }

  /** Brass Bike Rattle: 3 detuned metallic partials (2.1, 3.4, 5.2 kHz, 40ms decay) on landings & bumps */
  function playBrassBikeRattle(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    gain: number,
    pan = -0.10
  ): void {
    const t = Math.max(ac.currentTime, time);
    const partials: readonly [number, number][] = [
      [2100, 1.0],
      [3400, 0.68],
      [5200, 0.42]
    ];
    const panNode = createPanNode(ac, pan, dest);
    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = panNode !== dest ? [panNode] : [];

    for (let i = 0; i < partials.length; i++) {
      const [baseHz, weight] = partials[i];
      const detuneFactor = 0.986 + sfxRand() * 0.028;
      const osc = ac.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(baseHz * detuneFactor, t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(Math.max(0.0002, gain * weight), t + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.040);

      osc.connect(env);
      env.connect(panNode);
      osc.start(t);
      osc.stop(t + 0.046);
      sources.push(osc);
      nodes.push(osc, env);
    }

    registerMusicVoice(sources[0], sources, nodes);
  }

  function playRaindropBlip(ac: BaseAudioContext, dest: AudioNode, time: number, pan: number, gain: number): void {
    const t = Math.max(ac.currentTime, time);
    const osc = ac.createOscillator();
    osc.type = 'sine';
    const base = 1350 + sfxRand() * 1550;
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.exponentialRampToValueAtTime(base * 1.45, t + 0.036);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);

    const panNode = createPanNode(ac, pan, dest);
    osc.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [osc, env, panNode] : [osc, env];
    registerMusicVoice(osc, [osc], nodes);
    osc.start(t);
    osc.stop(t + 0.065);
  }

  /** Procedural multi-slap crowd hand-clap for finish-line & victory celebration */
  function playCrowdHandClap(
    ac: BaseAudioContext,
    dest: AudioNode,
    time: number,
    gain: number,
    pan: number
  ): void {
    if (!noiseBuffer) return;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1380 + crowdRand() * 980, t);
    bp.Q.setValueAtTime(1.9, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    // Double-slap transient for lifelike applause crack
    env.gain.linearRampToValueAtTime(gain * 0.72, t + 0.002);
    env.gain.exponentialRampToValueAtTime(gain * 0.18, t + 0.008);
    env.gain.linearRampToValueAtTime(gain, t + 0.011);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.044);

    const panNode = createPanNode(ac, pan, dest);
    src.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    const nodes: AudioNode[] = panNode !== dest ? [src, bp, env, panNode] : [src, bp, env];
    registerMusicVoice(src, [src], nodes);
    src.start(t, crowdRand() * 1.4);
    src.stop(t + 0.052);
  }

  // ===========================================================================
  // MANAGED SFX BUILDING BLOCKS (ROUTED INTO ALLOCATED SFX VOICE BUSES)
  // ===========================================================================
  function addPluckToVoice(
    ac: BaseAudioContext,
    voice: ReturnType<typeof allocateSfxVoice>,
    kind: 'uke' | 'ukeSoft' | 'nylon' | 'bass',
    midi: number,
    time: number,
    gain: number,
    pan: number,
    durationSec?: number
  ): AudioBufferSourceNode {
    const t = Math.max(ac.currentTime, time);
    const buf = getCachedPluck(ac, kind, midi);
    const src = ac.createBufferSource();
    src.buffer = buf;

    const env = ac.createGain();
    const peakGain = Math.max(0.0001, gain);
    env.gain.setValueAtTime(peakGain, t);
    const stopAt = durationSec ? t + Math.min(buf.duration, durationSec) : t + buf.duration;
    if (durationSec && durationSec < buf.duration - 0.03) {
      env.gain.setValueAtTime(peakGain, Math.max(t + 0.01, stopAt - 0.045));
      env.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    }

    const outNode = createPanNode(ac, pan, voice.bus);
    src.connect(env);
    env.connect(outNode);
    voice.addSource(src);
    voice.addNode(env);
    if (outNode !== voice.bus) voice.addNode(outNode);
    src.start(t);
    src.stop(stopAt + 0.01);
    return src;
  }

  function addBrassStabToVoice(
    ac: BaseAudioContext,
    voice: ReturnType<typeof allocateSfxVoice>,
    midis: readonly number[],
    time: number,
    durSec: number,
    gain: number,
    pan: number,
    cutoff = 2600
  ): OscillatorNode {
    const t = Math.max(ac.currentTime, time);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff * 0.45, t);
    lp.frequency.exponentialRampToValueAtTime(cutoff, t + Math.min(0.035, durSec * 0.3));
    lp.frequency.exponentialRampToValueAtTime(cutoff * 0.52, t + durSec);
    lp.Q.setValueAtTime(1.4, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.016);
    env.gain.setValueAtTime(gain * 0.8, Math.max(t + 0.02, t + durSec * 0.55));
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const panNode = createPanNode(ac, pan, voice.bus);
    lp.connect(env);
    env.connect(panNode);
    voice.addNode(lp);
    voice.addNode(env);
    if (panNode !== voice.bus) voice.addNode(panNode);

    let firstOsc!: OscillatorNode;
    for (let i = 0; i < midis.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(midis[i]) * (1 + (i - 1) * 0.0012), t);
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + durSec + 0.02);
      voice.addSource(osc);
      if (i === 0) firstOsc = osc;
    }
    return firstOsc;
  }

  function addBellStrikeToVoice(
    ac: BaseAudioContext,
    voice: ReturnType<typeof allocateSfxVoice>,
    time: number,
    gain: number,
    pitchMul: number,
    pan: number
  ): OscillatorNode {
    const t = Math.max(ac.currentTime, time);
    const panNode = createPanNode(ac, pan, voice.bus);
    const strikeGroupGain = ac.createGain();
    strikeGroupGain.gain.setValueAtTime(gain, t);
    strikeGroupGain.connect(panNode);
    voice.addNode(strikeGroupGain);
    if (panNode !== voice.bus) voice.addNode(panNode);

    const nyquistSafe = ac.sampleRate * 0.44;
    let longestOsc!: OscillatorNode;
    for (let i = 0; i < BELL_MODES.length; i++) {
      const [freq, amp, dur] = BELL_MODES[i];
      const modeHz = freq * pitchMul;
      if (i > 0 && modeHz >= nyquistSafe) continue;
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(Math.min(nyquistSafe, modeHz), t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(amp * 0.36, t + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(env);
      env.connect(strikeGroupGain);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      voice.addSource(osc);
      voice.addNode(env);
      if (i === 0) longestOsc = osc;
    }

    const tapHz = Math.min(nyquistSafe, 5200 * pitchMul);
    const tap = ac.createOscillator();
    tap.type = 'sine';
    tap.frequency.setValueAtTime(tapHz, t);
    const tapEnv = ac.createGain();
    tapEnv.gain.setValueAtTime(0.0001, t);
    tapEnv.gain.linearRampToValueAtTime(0.32, t + 0.0008);
    tapEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.006);
    tap.connect(tapEnv);
    tapEnv.connect(strikeGroupGain);
    tap.start(t);
    tap.stop(t + 0.009);
    voice.addSource(tap);
    voice.addNode(tapEnv);

    return longestOsc;
  }

  /** Band-pass sweep 300 -> 2400 -> 500 Hz aerial trick/jump whoosh helper */
  function addAerialWhooshToVoice(
    ac: BaseAudioContext,
    voice: ReturnType<typeof allocateSfxVoice>,
    time: number,
    durSec: number,
    gain: number,
    panStart: number,
    panEnd: number
  ): AudioBufferSourceNode | null {
    if (!noiseBuffer) return null;
    const t = Math.max(ac.currentTime, time);
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.exponentialRampToValueAtTime(2400, t + durSec * 0.48);
    bp.frequency.exponentialRampToValueAtTime(500, t + durSec);
    bp.Q.setValueAtTime(1.9, t);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gain, t + durSec * 0.36);
    env.gain.exponentialRampToValueAtTime(0.0001, t + durSec);

    const panNode = createPanNode(ac, panStart, voice.bus);
    if ('pan' in panNode) {
      const p = (panNode as StereoPannerNode).pan;
      p.setValueAtTime(clamp(panStart, -0.75, 0.75), t);
      p.linearRampToValueAtTime(clamp(panEnd, -0.75, 0.75), t + durSec);
    }

    src.connect(bp);
    bp.connect(env);
    env.connect(panNode);
    voice.addSource(src);
    voice.addNode(bp);
    voice.addNode(env);
    if (panNode !== voice.bus) voice.addNode(panNode);
    src.start(t, sfxRand() * 1.4);
    src.stop(t + durSec + 0.02);
    return src;
  }

  // ===========================================================================
  // EVENT-DRIVEN PROCEDURAL SFX (ALL 43 GAME EVENTS + VOICE CAPPING + PRIORITY MIX)
  // ===========================================================================
  function playStartFlourish(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.95, 3, 0.30);
    const notes = [60, 64, 67, 71, 74, 79];
    let lastSrc: AudioScheduledSourceNode | undefined;
    for (let i = 0; i < notes.length; i++) {
      lastSrc = addPluckToVoice(
        ac,
        voice,
        'uke',
        notes[i],
        now + i * 0.028,
        0.25 + i * 0.02,
        -0.35 + (i / (notes.length - 1)) * 0.7,
        0.75
      );
    }
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(midiToFreq(91), now + 0.16);
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now + 0.16);
    env.gain.linearRampToValueAtTime(0.11, now + 0.175);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
    osc.connect(env);
    env.connect(voice.bus);
    voice.addSource(osc);
    voice.addNode(env);
    osc.start(now + 0.16);
    osc.stop(now + 0.58);
    voice.finalize(lastSrc ?? osc);
  }

  function playStageIntroCue(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.95, 2, 0.20);
    let lastSrc: AudioScheduledSourceNode | undefined;
    for (let i = 0; i < chord.length; i++) {
      lastSrc = addPluckToVoice(
        ac,
        voice,
        'nylon',
        chord[i] + 12,
        now + i * 0.055,
        0.16,
        -0.30 + i * 0.20,
        0.65
      );
    }
    voice.finalize(lastSrc);
  }

  function playAppleChime(ac: BaseAudioContext, dest: AudioNode, time: number, combo: number, pan: number): void {
    // Routine pickup: zero music ducking!
    const t = Math.max(ac.currentTime, time);
    const voice = allocateSfxVoice(ac, dest, t, 0.38, 1, 0.24);
    const idx = clamp(Math.floor(combo) - 1, 0, APPLE_PENTATONIC_MIDI.length - 1);
    const midi = APPLE_PENTATONIC_MIDI[idx];
    const freq = midiToFreq(midi);
    const panNode = createPanNode(ac, pan, voice.bus);
    if (panNode !== voice.bus) voice.addNode(panNode);

    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, t);
    osc2.frequency.setValueAtTime(freq * 3.98, t);

    const env1 = ac.createGain();
    env1.gain.setValueAtTime(0.0001, t);
    env1.gain.linearRampToValueAtTime(0.28, t + 0.005);
    env1.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);

    const env2 = ac.createGain();
    env2.gain.setValueAtTime(0.0001, t);
    env2.gain.linearRampToValueAtTime(0.085, t + 0.003);
    env2.gain.exponentialRampToValueAtTime(0.0001, t + 0.065);

    osc1.connect(env1);
    osc2.connect(env2);
    env1.connect(panNode);
    env2.connect(panNode);
    voice.addSource(osc1);
    voice.addSource(osc2);
    voice.addNode(env1);
    voice.addNode(env2);

    const pluckSrc = addPluckToVoice(ac, voice, 'uke', midi, t, 0.22, pan, 0.34);

    const twinkle = ac.createOscillator();
    twinkle.type = 'sine';
    twinkle.frequency.setValueAtTime(freq * 2, t + 0.032);
    const envT = ac.createGain();
    envT.gain.setValueAtTime(0.0001, t + 0.032);
    envT.gain.linearRampToValueAtTime(0.11, t + 0.04);
    envT.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    twinkle.connect(envT);
    envT.connect(panNode);
    voice.addSource(twinkle);
    voice.addNode(envT);

    osc1.start(t);
    osc2.start(t);
    twinkle.start(t + 0.032);
    osc1.stop(t + 0.28);
    osc2.stop(t + 0.08);
    twinkle.stop(t + 0.26);
    voice.finalize(pluckSrc);
  }

  function playCroissantFanfare(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    healed: boolean,
    pan: number
  ): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.05, 2, 0.28);
    const notes = healed ? [72, 76, 79, 83, 86, 91] : [72, 76, 79, 83, 86];
    let lastSrc: AudioScheduledSourceNode | undefined;
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.052;
      const spreadPan = clamp(pan * 0.5 + (-0.32 + (i / (notes.length - 1)) * 0.64), -0.75, 0.75);
      lastSrc = addPluckToVoice(ac, voice, 'uke', notes[i], t, 0.26, spreadPan, 0.72);

      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(notes[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.14, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      const p = createPanNode(ac, spreadPan, voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.45);
    }
    voice.finalize(lastSrc);
  }

  function playBrassBellDingDing(ac: BaseAudioContext, dest: AudioNode, now: number, bellTier = 0): void {
    // Priority ducking: -3 dB (~0.708) on bell
    duckMusicPriority(ac, now, 0.708, 0.18, 0.24, 2);
    const tier = clamp(Math.floor(bellTier), 0, 3);
    const voice = allocateSfxVoice(ac, dest, now, 1.62, 3, 0.58 + tier * 0.04);

    // Opus T2-2 Upgrade-Aware Bell Chord Layering:
    // L0: solo bell; L1: +fifth; L2: major triad (root+M3+P5); L3: concert sparkling octave chord!
    const chordLayers: ReadonlyArray<{ mul: number; gainScale: number; panOffset: number; delay: number }> =
      tier === 0
        ? [{ mul: 1.0, gainScale: 1.0, panOffset: 0, delay: 0 }]
        : tier === 1
          ? [
              { mul: 1.0, gainScale: 0.96, panOffset: -0.06, delay: 0 },
              { mul: 1.4983, gainScale: 0.42, panOffset: 0.22, delay: 0.012 }
            ]
          : tier === 2
            ? [
                { mul: 1.0, gainScale: 0.92, panOffset: 0, delay: 0 },
                { mul: 1.2599, gainScale: 0.38, panOffset: -0.24, delay: 0.010 },
                { mul: 1.4983, gainScale: 0.38, panOffset: 0.24, delay: 0.020 }
              ]
            : [
                { mul: 0.5, gainScale: 0.42, panOffset: -0.10, delay: 0 },
                { mul: 1.0, gainScale: 0.90, panOffset: 0, delay: 0.004 },
                { mul: 1.2599, gainScale: 0.36, panOffset: -0.28, delay: 0.012 },
                { mul: 1.4983, gainScale: 0.36, panOffset: 0.28, delay: 0.020 },
                { mul: 2.0, gainScale: 0.28, panOffset: 0.14, delay: 0.028 }
              ];

    let lastLongest!: OscillatorNode;
    for (let i = 0; i < chordLayers.length; i++) {
      const layer = chordLayers[i];
      addBellStrikeToVoice(
        ac,
        voice,
        now + layer.delay,
        0.56 * layer.gainScale,
        layer.mul,
        clamp(-0.16 + layer.panOffset, -0.75, 0.75)
      );
      lastLongest = addBellStrikeToVoice(
        ac,
        voice,
        now + 0.165 + layer.delay,
        0.64 * layer.gainScale,
        layer.mul * 1.008,
        clamp(-0.12 + layer.panOffset, -0.75, 0.75)
      );
    }
    voice.finalize(lastLongest);
  }

  function playFrogRibbit(ac: BaseAudioContext, dest: AudioNode, now: number, pitchMul = 1.0): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.45, 2, 0.36);
    const syllables = [
      { dt: 0.0, dur: 0.145, f0: 165 * pitchMul, f1: 315 * pitchMul, form1a: 520, form1b: 730, form2a: 1180, form2b: 1520, amp: 0.34 },
      { dt: 0.175, dur: 0.205, f0: 205 * pitchMul, f1: 470 * pitchMul, form1a: 640, form1b: 880, form2a: 1420, form2b: 1790, amp: 0.44 }
    ];
    let lastOsc: OscillatorNode | undefined;

    for (const s of syllables) {
      const t0 = now + s.dt;
      const tEnd = t0 + s.dur;

      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(s.f0, t0);
      osc.frequency.exponentialRampToValueAtTime(s.f1, tEnd);

      const trillGain = ac.createGain();
      trillGain.gain.setValueAtTime(0.58, t0);
      const lfo = ac.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(55, t0);
      const lfoDepth = ac.createGain();
      lfoDepth.gain.setValueAtTime(0.42, t0);
      lfo.connect(lfoDepth);
      lfoDepth.connect(trillGain.gain);

      const f1 = ac.createBiquadFilter();
      f1.type = 'bandpass';
      f1.frequency.setValueAtTime(s.form1a, t0);
      f1.frequency.exponentialRampToValueAtTime(s.form1b, tEnd);
      f1.Q.setValueAtTime(6.8, t0);

      const f2 = ac.createBiquadFilter();
      f2.type = 'bandpass';
      f2.frequency.setValueAtTime(s.form2a, t0);
      f2.frequency.exponentialRampToValueAtTime(s.form2b, tEnd);
      f2.Q.setValueAtTime(5.6, t0);

      const g1 = ac.createGain();
      g1.gain.setValueAtTime(0.95, t0);
      const g2 = ac.createGain();
      g2.gain.setValueAtTime(0.62, t0);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(s.amp, t0 + s.dur * 0.24);
      env.gain.setValueAtTime(s.amp * 0.92, t0 + s.dur * 0.62);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(trillGain);
      trillGain.connect(f1);
      trillGain.connect(f2);
      f1.connect(g1);
      f2.connect(g2);
      g1.connect(env);
      g2.connect(env);
      env.connect(voice.bus);

      voice.addSource(osc);
      voice.addSource(lfo);
      voice.addNode(lfoDepth);
      voice.addNode(trillGain);
      voice.addNode(f1);
      voice.addNode(f2);
      voice.addNode(g1);
      voice.addNode(g2);
      voice.addNode(env);

      osc.start(t0);
      lfo.start(t0);
      osc.stop(tEnd + 0.015);
      lfo.stop(tEnd + 0.015);
      lastOsc = osc;
    }
    voice.finalize(lastOsc);
  }

  function playJumpWhoosh(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.26, 2, 0.24);
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(435, now + 0.135);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.155);

    osc.connect(env);
    env.connect(voice.bus);
    voice.addSource(osc);
    voice.addNode(env);
    osc.start(now);
    osc.stop(now + 0.17);

    // Subtle aerial band-pass whoosh sweep (300 -> 2400 -> 500 Hz)
    const whoosh = addAerialWhooshToVoice(ac, voice, now, 0.22, 0.12, -0.06, 0.06);
    voice.finalize(whoosh ?? osc);
  }

  function playLandThud(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.15, 2, 0.30);
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.095);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.30, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

    osc.connect(env);
    env.connect(voice.bus);
    voice.addSource(osc);
    voice.addNode(env);
    osc.start(now);
    osc.stop(now + 0.125);

    if (noiseBuffer) {
      const nSrc = ac.createBufferSource();
      nSrc.buffer = noiseBuffer;
      nSrc.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(860, now);
      bp.Q.setValueAtTime(1.2, now);

      const nEnv = ac.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.12, now + 0.004);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);

      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(voice.bus);
      voice.addSource(nSrc);
      voice.addNode(bp);
      voice.addNode(nEnv);
      nSrc.start(now, sfxRand() * 1.5);
      nSrc.stop(now + 0.08);
    }

    // Tactile Brass Bike Rattle on cobblestone landing
    playBrassBikeRattle(ac, dest, now + 0.003, 0.082, -0.08);
    voice.finalize(osc);
  }

  function playPigeonFlush(ac: BaseAudioContext, dest: AudioNode, startTime: number, panBias: number): void {
    if (!noiseBuffer) return;
    const voice = allocateSfxVoice(ac, dest, startTime, 1.15, 1, 0.22);
    const birds = [
      { dt: 0.00, dur: 0.85, flapHz: 12.2, p0: -0.60, p1: 0.65, g: 0.24 },
      { dt: 0.07, dur: 0.80, flapHz: 13.4, p0: 0.55, p1: -0.68, g: 0.21 },
      { dt: 0.14, dur: 0.76, flapHz: 11.6, p0: -0.35, p1: 0.45, g: 0.18 },
      { dt: 0.22, dur: 0.72, flapHz: 12.9, p0: 0.62, p1: -0.30, g: 0.16 }
    ];
    let lastSrc: AudioBufferSourceNode | undefined;

    for (const b of birds) {
      const t0 = startTime + b.dt;
      const tEnd = t0 + b.dur;

      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(760 + sfxRand() * 240, t0);
      bp.frequency.exponentialRampToValueAtTime(1120, tEnd);
      bp.Q.setValueAtTime(1.05, t0);

      const flutterGain = ac.createGain();
      flutterGain.gain.setValueAtTime(0.52, t0);
      const lfo = ac.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(b.flapHz, t0);
      const lfoDepth = ac.createGain();
      lfoDepth.gain.setValueAtTime(0.48, t0);
      lfo.connect(lfoDepth);
      lfoDepth.connect(flutterGain.gain);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(b.g, t0 + 0.085);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const pan0 = clamp(b.p0 * 0.65 + panBias * 0.45, -0.75, 0.75);
      const pan1 = clamp(b.p1 * 0.75, -0.75, 0.75);
      const panNode = createPanNode(ac, pan0, voice.bus);
      if ('pan' in panNode) {
        (panNode as StereoPannerNode).pan.setValueAtTime(pan0, t0);
        (panNode as StereoPannerNode).pan.linearRampToValueAtTime(pan1, tEnd);
      }

      src.connect(bp);
      bp.connect(flutterGain);
      flutterGain.connect(env);
      env.connect(panNode);

      voice.addSource(src);
      voice.addSource(lfo);
      voice.addNode(lfoDepth);
      voice.addNode(bp);
      voice.addNode(flutterGain);
      voice.addNode(env);
      if (panNode !== voice.bus) voice.addNode(panNode);
      src.start(t0, sfxRand() * 1.4);
      lfo.start(t0);
      src.stop(tEnd + 0.02);
      lfo.stop(tEnd + 0.02);
      lastSrc = src;
    }
    voice.finalize(lastSrc);
  }

  function playCleanHopPing(ac: BaseAudioContext, dest: AudioNode, now: number, combo: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.32, 1, 0.18);
    const shift = Math.min(7, Math.max(0, combo - 1));
    const freqs = [midiToFreq(79 + shift), midiToFreq(86 + shift)];
    let lastOsc: OscillatorNode | undefined;
    for (let i = 0; i < 2; i++) {
      const t = now + i * 0.048;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);

      const p = createPanNode(ac, i === 0 ? -0.18 : 0.18, voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.24);
      lastOsc = osc;
    }
    voice.finalize(lastOsc);
  }

  function playNearMissZip(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    combo: number,
    pan: number,
    isRazor = false
  ): void {
    const voice = allocateSfxVoice(ac, dest, now, isRazor ? 0.42 : 0.30, isRazor ? 2 : 1, isRazor ? 0.28 : 0.17);
    const shift = Math.min(6, Math.max(0, combo - 1));

    if (isRazor) {
      // Sharp high-energy dual-doppler zip for razor-close passes (< 0.18m clearance)
      const pStart = clamp(pan === 0 ? -0.52 : pan * 1.15, -0.75, 0.75);
      const pEnd = clamp(-pStart * 0.85, -0.75, 0.75);

      if (noiseBuffer) {
        const src = ac.createBufferSource();
        src.buffer = noiseBuffer;
        src.loop = true;

        const bp = ac.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(3650, now);
        bp.frequency.exponentialRampToValueAtTime(640, now + 0.16);
        bp.Q.setValueAtTime(3.0, now);

        const env = ac.createGain();
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.25, now + 0.018);
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

        const p = createPanNode(ac, pStart, voice.bus);
        if ('pan' in p) {
          (p as StereoPannerNode).pan.setValueAtTime(pStart, now);
          (p as StereoPannerNode).pan.linearRampToValueAtTime(pEnd, now + 0.17);
        }
        src.connect(bp);
        bp.connect(env);
        env.connect(p);
        voice.addSource(src);
        voice.addNode(bp);
        voice.addNode(env);
        if (p !== voice.bus) voice.addNode(p);
        src.start(now, sfxRand() * 1.4);
        src.stop(now + 0.19);
      }

      // Dual-doppler high-velocity harmonic pass whip
      const dopplerPairs: ReadonlyArray<{ f0: number; f1: number; type: OscillatorType; dt: number; g: number }> = [
        { f0: 1520, f1: 510, type: 'sawtooth', dt: 0.0, g: 0.14 },
        { f0: 2280, f1: 760, type: 'triangle', dt: 0.022, g: 0.12 }
      ];
      for (let i = 0; i < dopplerPairs.length; i++) {
        const dp = dopplerPairs[i];
        const t0 = now + dp.dt;
        const dOsc = ac.createOscillator();
        dOsc.type = dp.type;
        dOsc.frequency.setValueAtTime(dp.f0, t0);
        dOsc.frequency.exponentialRampToValueAtTime(dp.f1, t0 + 0.14);

        const dBp = ac.createBiquadFilter();
        dBp.type = 'bandpass';
        dBp.frequency.setValueAtTime(dp.f0 * 1.08, t0);
        dBp.frequency.exponentialRampToValueAtTime(dp.f1 * 1.15, t0 + 0.14);
        dBp.Q.setValueAtTime(2.2, t0);

        const dEnv = ac.createGain();
        dEnv.gain.setValueAtTime(0.0001, t0);
        dEnv.gain.linearRampToValueAtTime(dp.g, t0 + 0.014);
        dEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.155);

        const dpPan = createPanNode(ac, i === 0 ? pStart : pEnd * 0.6, voice.bus);
        if ('pan' in dpPan) {
          (dpPan as StereoPannerNode).pan.setValueAtTime(i === 0 ? pStart : -pStart * 0.4, t0);
          (dpPan as StereoPannerNode).pan.linearRampToValueAtTime(i === 0 ? pEnd : pStart * 0.6, t0 + 0.15);
        }
        dOsc.connect(dBp);
        dBp.connect(dEnv);
        dEnv.connect(dpPan);
        voice.addSource(dOsc);
        voice.addNode(dBp);
        voice.addNode(dEnv);
        if (dpPan !== voice.bus) voice.addNode(dpPan);
        dOsc.start(t0);
        dOsc.stop(t0 + 0.165);
      }

      // Razor thrill two-note sparkle confirmation
      const pingNotes = [midiToFreq(86 + shift), midiToFreq(93 + shift)];
      let lastOsc!: OscillatorNode;
      for (let i = 0; i < pingNotes.length; i++) {
        const t = now + 0.045 + i * 0.048;
        const pOsc = ac.createOscillator();
        pOsc.type = 'sine';
        pOsc.frequency.setValueAtTime(pingNotes[i], t);
        const pEnv = ac.createGain();
        pEnv.gain.setValueAtTime(0.0001, t);
        pEnv.gain.linearRampToValueAtTime(0.19, t + 0.006);
        pEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        const pp = createPanNode(ac, i === 0 ? pStart * 0.45 : pEnd * 0.45, voice.bus);
        pOsc.connect(pEnv);
        pEnv.connect(pp);
        voice.addSource(pOsc);
        voice.addNode(pEnv);
        if (pp !== voice.bus) voice.addNode(pp);
        pOsc.start(t);
        pOsc.stop(t + 0.27);
        lastOsc = pOsc;
      }
      voice.finalize(lastOsc);
      return;
    }

    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1900, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + 0.13);
      bp.Q.setValueAtTime(2.4, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.145);

      const p = createPanNode(ac, pan, voice.bus);
      src.connect(bp);
      bp.connect(env);
      env.connect(p);
      voice.addSource(src);
      voice.addNode(bp);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.16);
    }

    const freq = midiToFreq(84 + shift);
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + 0.03);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.25, now + 0.17);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now + 0.03);
    env.gain.linearRampToValueAtTime(0.17, now + 0.038);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(env);
    env.connect(voice.bus);
    voice.addSource(osc);
    voice.addNode(env);
    osc.start(now + 0.03);
    osc.stop(now + 0.26);
    voice.finalize(osc);
  }

  function playBoostSwell(ac: BaseAudioContext, dest: AudioNode, now: number, drivetrainTier = 0): void {
    const tier = clamp(Math.floor(drivetrainTier), 0, 3);
    const pitchMul = DRIVETRAIN_PITCH_BY_TIER[tier];
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 1.12, 3, 0.30 + tier * 0.025);

    let lastStopSrc: AudioScheduledSourceNode | undefined;

    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(340 * pitchMul, now);
      bp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 2850 * pitchMul), now + 0.48);
      bp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 1150 * pitchMul), now + 0.95);
      bp.Q.setValueAtTime(1.25, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.24, now + 0.16);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.98);

      src.connect(bp);
      bp.connect(env);
      env.connect(voice.bus);
      voice.addSource(src);
      voice.addNode(bp);
      voice.addNode(env);
      src.start(now, sfxRand() * 1.3);
      src.stop(now + 1.02);
      lastStopSrc = src;
    }

    // Opus T2-2 Upgrade-Aware Turbine Spool-Up (1.0x -> 1.08x -> 1.16x -> 1.26x)
    const turbOsc1 = ac.createOscillator();
    const turbOsc2 = ac.createOscillator();
    turbOsc1.type = 'triangle';
    turbOsc2.type = 'sine';
    turbOsc1.frequency.setValueAtTime(210 * pitchMul, now);
    turbOsc1.frequency.exponentialRampToValueAtTime(640 * pitchMul, now + 0.38);
    turbOsc1.frequency.exponentialRampToValueAtTime(480 * pitchMul, now + 0.86);
    turbOsc2.frequency.setValueAtTime(420 * pitchMul, now);
    turbOsc2.frequency.exponentialRampToValueAtTime(1280 * pitchMul, now + 0.38);
    turbOsc2.frequency.exponentialRampToValueAtTime(920 * pitchMul, now + 0.86);

    const turbLp = ac.createBiquadFilter();
    turbLp.type = 'lowpass';
    turbLp.frequency.setValueAtTime(Math.min(nyquistSafe, 950 * pitchMul), now);
    turbLp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 3600 * pitchMul), now + 0.38);
    turbLp.Q.setValueAtTime(1.6, now);

    const turbEnv = ac.createGain();
    turbEnv.gain.setValueAtTime(0.0001, now);
    turbEnv.gain.linearRampToValueAtTime(0.145 + tier * 0.015, now + 0.06);
    turbEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.88);

    turbOsc1.connect(turbLp);
    turbOsc2.connect(turbLp);
    turbLp.connect(turbEnv);
    turbEnv.connect(voice.bus);
    voice.addSource(turbOsc1);
    voice.addSource(turbOsc2);
    voice.addNode(turbLp);
    voice.addNode(turbEnv);
    turbOsc1.start(now);
    turbOsc2.start(now);
    turbOsc1.stop(now + 0.90);
    turbOsc2.stop(now + 0.90);

    const activeChord = getActiveChordMidis();
    const chord = [activeChord[1], activeChord[0], activeChord[2], activeChord[3], activeChord[1] + 12];
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(550 * pitchMul, now);
    lp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 3600 * pitchMul), now + 0.42);
    lp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 1400 * pitchMul), now + 0.96);

    const swellEnv = ac.createGain();
    swellEnv.gain.setValueAtTime(0.0001, now);
    swellEnv.gain.linearRampToValueAtTime(0.22, now + 0.16);
    swellEnv.gain.setValueAtTime(0.20, now + 0.45);
    swellEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.98);

    lp.connect(swellEnv);
    swellEnv.connect(voice.bus);
    voice.addNode(lp);
    voice.addNode(swellEnv);

    let firstOsc!: OscillatorNode;
    for (let i = 0; i < chord.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i < 2 ? 'triangle' : 'sawtooth';
      const baseF = midiToFreq(chord[i]);
      osc.frequency.setValueAtTime(baseF * 0.992, now);
      osc.frequency.exponentialRampToValueAtTime(baseF * 1.004, now + 0.45);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 1.0);
      voice.addSource(osc);
      if (i === 0) firstOsc = osc;
    }

    for (let i = 0; i < activeChord.length; i++) {
      addPluckToVoice(ac, voice, 'uke', activeChord[i] + 12, now + 0.03 + i * 0.035, 0.15, -0.3 + i * 0.2, 0.55);
    }

    // Opus T2-2: Drivetrain Tier 3 crisp second-stage afterburner kick 0.18s after ignition!
    if (tier >= 3) {
      const tKick = now + 0.18;

      const kickOsc = ac.createOscillator();
      kickOsc.type = 'sine';
      kickOsc.frequency.setValueAtTime(168, tKick);
      kickOsc.frequency.exponentialRampToValueAtTime(48, tKick + 0.16);
      const kickEnv = ac.createGain();
      kickEnv.gain.setValueAtTime(0.0001, tKick);
      kickEnv.gain.linearRampToValueAtTime(0.36, tKick + 0.004);
      kickEnv.gain.exponentialRampToValueAtTime(0.0001, tKick + 0.20);
      kickOsc.connect(kickEnv);
      kickEnv.connect(voice.bus);
      voice.addSource(kickOsc);
      voice.addNode(kickEnv);
      kickOsc.start(tKick);
      kickOsc.stop(tKick + 0.22);

      const flareOsc = ac.createOscillator();
      flareOsc.type = 'sawtooth';
      flareOsc.frequency.setValueAtTime(520 * pitchMul, tKick);
      flareOsc.frequency.exponentialRampToValueAtTime(1180 * pitchMul, tKick + 0.14);
      flareOsc.frequency.exponentialRampToValueAtTime(760 * pitchMul, tKick + 0.34);
      const flareBp = ac.createBiquadFilter();
      flareBp.type = 'bandpass';
      flareBp.frequency.setValueAtTime(1850 * pitchMul, tKick);
      flareBp.Q.setValueAtTime(1.8, tKick);
      const flareEnv = ac.createGain();
      flareEnv.gain.setValueAtTime(0.0001, tKick);
      flareEnv.gain.linearRampToValueAtTime(0.16, tKick + 0.012);
      flareEnv.gain.exponentialRampToValueAtTime(0.0001, tKick + 0.36);
      flareOsc.connect(flareBp);
      flareBp.connect(flareEnv);
      flareEnv.connect(voice.bus);
      voice.addSource(flareOsc);
      voice.addNode(flareBp);
      voice.addNode(flareEnv);
      flareOsc.start(tKick);
      flareOsc.stop(tKick + 0.38);

      if (noiseBuffer) {
        const abSrc = ac.createBufferSource();
        abSrc.buffer = noiseBuffer;
        abSrc.loop = true;
        const abBp = ac.createBiquadFilter();
        abBp.type = 'bandpass';
        abBp.frequency.setValueAtTime(1350, tKick);
        abBp.frequency.exponentialRampToValueAtTime(4600, tKick + 0.11);
        abBp.frequency.exponentialRampToValueAtTime(1750, tKick + 0.34);
        abBp.Q.setValueAtTime(1.1, tKick);
        const abEnv = ac.createGain();
        abEnv.gain.setValueAtTime(0.0001, tKick);
        abEnv.gain.linearRampToValueAtTime(0.24, tKick + 0.008);
        abEnv.gain.exponentialRampToValueAtTime(0.0001, tKick + 0.36);
        abSrc.connect(abBp);
        abBp.connect(abEnv);
        abEnv.connect(voice.bus);
        voice.addSource(abSrc);
        voice.addNode(abBp);
        voice.addNode(abEnv);
        abSrc.start(tKick, sfxRand() * 1.4);
        abSrc.stop(tKick + 0.38);
      }
    }

    voice.finalize(lastStopSrc ?? firstOsc);
  }

  function playPuddleSplash(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.42, 2, 0.26);
    let mainSrc: AudioScheduledSourceNode | undefined;
    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1150, now);
      bp.frequency.exponentialRampToValueAtTime(3200, now + 0.12);
      bp.frequency.exponentialRampToValueAtTime(1400, now + 0.34);
      bp.Q.setValueAtTime(0.95, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.28, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

      const p = createPanNode(ac, pan, voice.bus);
      src.connect(bp);
      bp.connect(env);
      env.connect(p);
      voice.addSource(src);
      voice.addNode(bp);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.38);
      mainSrc = src;
    }

    const droplets = [
      { dt: 0.015, f0: 520, f1: 1180, dur: 0.07 },
      { dt: 0.065, f0: 680, f1: 1520, dur: 0.065 },
      { dt: 0.125, f0: 840, f1: 1840, dur: 0.06 },
      { dt: 0.185, f0: 590, f1: 1340, dur: 0.07 }
    ];
    for (let i = 0; i < droplets.length; i++) {
      const d = droplets[i];
      const t = now + d.dt;
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(d.f0, t);
      osc.frequency.exponentialRampToValueAtTime(d.f1, t + d.dur);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.11, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, t + d.dur);

      const p = createPanNode(ac, pan, voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + d.dur + 0.015);
      if (!mainSrc) mainSrc = osc;
    }
    voice.finalize(mainSrc);
  }

  // ===========================================================================
  // DEDICATED SETPIECE MUSICAL CHIMES TUNED TO ACTIVE CHORD (OPUS P1-9)
  // ===========================================================================

  /** Dedicated 'ring_through': sparkling sky-hoop celesta/harp chord glissando */
  function playRingThroughChime(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const notes = [chord[1] + 12, chord[2] + 12, chord[0] + 12, chord[3] + 12, chord[1] + 24];
    const voice = allocateSfxVoice(ac, dest, now, 0.78, 3, 0.30);
    let lastOsc: OscillatorNode | undefined;

    addAerialWhooshToVoice(ac, voice, now, 0.32, 0.12, clamp(pan - 0.25, -0.75, 0.75), clamp(pan + 0.25, -0.75, 0.75));

    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.042;
      const freq = midiToFreq(notes[i]);
      const spread = clamp(pan * 0.45 + (-0.36 + (i / (notes.length - 1)) * 0.72), -0.75, 0.75);

      const osc1 = ac.createOscillator();
      const osc2 = ac.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, t);
      osc2.frequency.setValueAtTime(freq * 2.002, t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.46);

      const g2 = ac.createGain();
      g2.gain.value = 0.26;

      const p = createPanNode(ac, spread, voice.bus);
      osc1.connect(env);
      osc2.connect(g2);
      g2.connect(env);
      env.connect(p);
      voice.addSource(osc1);
      voice.addSource(osc2);
      voice.addNode(g2);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + 0.48);
      osc2.stop(t + 0.48);
      lastOsc = osc1;
    }
    voice.finalize(lastOsc);
  }

  /** Dedicated 'ramp_launch': honey-oak plank takeoff thump + ascending chord marimba + aerial whoosh */
  function playRampLaunchCue(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.56, 2, 0.28);

    // Warm wooden plank resonance
    const wood = ac.createOscillator();
    wood.type = 'triangle';
    wood.frequency.setValueAtTime(185, now);
    wood.frequency.exponentialRampToValueAtTime(98, now + 0.09);
    const wEnv = ac.createGain();
    wEnv.gain.setValueAtTime(0.0001, now);
    wEnv.gain.linearRampToValueAtTime(0.28, now + 0.004);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    wood.connect(wEnv);
    wEnv.connect(voice.bus);
    voice.addSource(wood);
    voice.addNode(wEnv);
    wood.start(now);
    wood.stop(now + 0.12);

    // Ascending chord launch triad
    const climb = [chord[1], chord[2], chord[3], chord[1] + 12];
    let lastOsc: OscillatorNode | undefined;
    for (let i = 0; i < climb.length; i++) {
      const t = now + 0.02 + i * 0.045;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(climb[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.17, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
      const p = createPanNode(ac, clamp(pan + (i - 1.5) * 0.14, -0.75, 0.75), voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.28);
      lastOsc = osc;
    }

    addAerialWhooshToVoice(ac, voice, now + 0.02, 0.42, 0.16, pan, pan * 0.3);
    voice.finalize(lastOsc ?? wood);
  }

  /** Dedicated 'spring_bounce': Parisian bistro drum spring boing + jaunty chord chime */
  function playSpringBounceCue(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.50, 2, 0.30);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    const spring = ac.createOscillator();
    spring.type = 'triangle';
    spring.frequency.setValueAtTime(160, now);
    spring.frequency.exponentialRampToValueAtTime(580, now + 0.13);
    spring.frequency.exponentialRampToValueAtTime(340, now + 0.22);
    spring.frequency.exponentialRampToValueAtTime(490, now + 0.34);

    const lfo = ac.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(28, now);
    const lfoG = ac.createGain();
    lfoG.gain.setValueAtTime(46, now);
    lfo.connect(lfoG);
    lfoG.connect(spring.frequency);

    const sEnv = ac.createGain();
    sEnv.gain.setValueAtTime(0.0001, now);
    sEnv.gain.linearRampToValueAtTime(0.28, now + 0.008);
    sEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    spring.connect(sEnv);
    sEnv.connect(pNode);
    voice.addSource(spring);
    voice.addSource(lfo);
    voice.addNode(lfoG);
    voice.addNode(sEnv);
    spring.start(now);
    lfo.start(now);
    spring.stop(now + 0.38);
    lfo.stop(now + 0.38);

    // Musical chord fifth sparkle on rebound
    const notes = [chord[2] + 12, chord[3] + 12];
    let lastOsc: OscillatorNode = spring;
    for (let i = 0; i < notes.length; i++) {
      const t = now + 0.04 + i * 0.06;
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiToFreq(notes[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.17, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      osc.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(env);
      osc.start(t);
      osc.stop(t + 0.30);
      lastOsc = osc;
    }

    addAerialWhooshToVoice(ac, voice, now + 0.03, 0.34, 0.13, pan, 0);
    voice.finalize(lastOsc);
  }

  /** Dedicated 'speed_pad': gleaming brass-medallion harmonic surge chord tuned to active chord */
  function playSpeedPadCue(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.62, 2, 0.28);

    // Shimmering electric-brass chord lift
    const lp = ac.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(720, now);
    lp.frequency.exponentialRampToValueAtTime(3400, now + 0.24);
    lp.frequency.exponentialRampToValueAtTime(1600, now + 0.52);
    lp.Q.setValueAtTime(1.4, now);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.22, now + 0.025);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.54);

    const pNode = createPanNode(ac, pan, voice.bus);
    lp.connect(env);
    env.connect(pNode);
    voice.addNode(lp);
    voice.addNode(env);
    if (pNode !== voice.bus) voice.addNode(pNode);

    const padNotes = [chord[1] + 12, chord[2] + 12, chord[0] + 12, chord[3] + 12];
    let lastOsc!: OscillatorNode;
    for (let i = 0; i < padNotes.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      const f = midiToFreq(padNotes[i]);
      osc.frequency.setValueAtTime(f * 0.96, now);
      osc.frequency.exponentialRampToValueAtTime(f * 1.04, now + 0.26);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 0.56);
      voice.addSource(osc);
      lastOsc = osc;
    }

    addPluckToVoice(ac, voice, 'uke', chord[3] + 12, now + 0.02, 0.18, pan, 0.36);
    voice.finalize(lastOsc);
  }

  /** Dedicated 'bridge_ride': resonant timber festival-bridge xylophone chord cadence */
  function playBridgeRideCue(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.52, 2, 0.22);
    const notes = [chord[1], chord[2], chord[3]];
    let lastOsc: OscillatorNode | undefined;

    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.068;
      const f = midiToFreq(notes[i] + 12);
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);

      // Woody marimba overtone (3.98x decaying very quickly)
      const ov = ac.createOscillator();
      ov.type = 'sine';
      ov.frequency.setValueAtTime(f * 3.98, t);
      const ovEnv = ac.createGain();
      ovEnv.gain.setValueAtTime(0.0001, t);
      ovEnv.gain.linearRampToValueAtTime(0.08, t + 0.002);
      ovEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.21, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);

      const p = createPanNode(ac, clamp(pan + (i - 1) * 0.20, -0.75, 0.75), voice.bus);
      osc.connect(env);
      ov.connect(ovEnv);
      ovEnv.connect(p);
      env.connect(p);
      voice.addSource(osc);
      voice.addSource(ov);
      voice.addNode(ovEnv);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      ov.start(t);
      osc.stop(t + 0.28);
      ov.stop(t + 0.04);
      lastOsc = osc;
    }
    voice.finalize(lastOsc);
  }

  // ===========================================================================
  // HIT, GAME OVER & CLASSIC COMBAT / BOSS SFX
  // ===========================================================================
  function playHitBonk(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    // Priority ducking: -6 dB (~0.501) for 250ms on hit events
    duckMusicPriority(ac, now, 0.501, 0.25, 0.24, 4);
    const voice = allocateSfxVoice(ac, dest, now, 0.36, 4, 0.38);

    const bonk1 = ac.createOscillator();
    const bonk2 = ac.createOscillator();
    bonk1.type = 'triangle';
    bonk2.type = 'sine';
    bonk1.frequency.setValueAtTime(215, now);
    bonk1.frequency.exponentialRampToValueAtTime(132, now + 0.11);
    bonk2.frequency.setValueAtTime(365, now);
    bonk2.frequency.exponentialRampToValueAtTime(235, now + 0.09);

    const bEnv = ac.createGain();
    bEnv.gain.setValueAtTime(0.0001, now);
    bEnv.gain.linearRampToValueAtTime(0.36, now + 0.005);
    bEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.145);

    bonk1.connect(bEnv);
    bonk2.connect(bEnv);
    bEnv.connect(voice.bus);
    voice.addSource(bonk1);
    voice.addSource(bonk2);
    voice.addNode(bEnv);
    bonk1.start(now);
    bonk2.start(now);
    bonk1.stop(now + 0.16);
    bonk2.stop(now + 0.14);

    if (noiseBuffer) {
      const nSrc = ac.createBufferSource();
      nSrc.buffer = noiseBuffer;
      nSrc.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(920, now);
      bp.Q.setValueAtTime(2.6, now);

      const nEnv = ac.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.18, now + 0.003);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(voice.bus);
      voice.addSource(nSrc);
      voice.addNode(bp);
      voice.addNode(nEnv);
      nSrc.start(now, sfxRand() * 1.4);
      nSrc.stop(now + 0.06);
    }

    const wob = ac.createOscillator();
    wob.type = 'triangle';
    wob.frequency.setValueAtTime(340, now + 0.03);
    wob.frequency.exponentialRampToValueAtTime(145, now + 0.28);

    const lfo = ac.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(25, now + 0.03);
    const lfoGain = ac.createGain();
    lfoGain.gain.setValueAtTime(22, now + 0.03);
    lfo.connect(lfoGain);
    lfoGain.connect(wob.frequency);

    const wEnv = ac.createGain();
    wEnv.gain.setValueAtTime(0.0001, now + 0.03);
    wEnv.gain.linearRampToValueAtTime(0.20, now + 0.055);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);

    wob.connect(wEnv);
    wEnv.connect(voice.bus);
    voice.addSource(wob);
    voice.addSource(lfo);
    voice.addNode(lfoGain);
    voice.addNode(wEnv);
    wob.start(now + 0.03);
    lfo.start(now + 0.03);
    wob.stop(now + 0.32);
    lfo.stop(now + 0.32);

    playBrassBikeRattle(ac, dest, now + 0.006, 0.11, 0.05);
    voice.finalize(wob);
  }

  function playGameOverCadence(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.85, 4, 0.30);
    const brassSteps = [
      { dt: 0.00, midi0: 67, midi1: 67, dur: 0.21 },
      { dt: 0.23, midi0: 66, midi1: 66, dur: 0.21 },
      { dt: 0.46, midi0: 65, midi1: 65, dur: 0.22 },
      { dt: 0.70, midi0: 64, midi1: 60, dur: 0.62 }
    ];
    let lastSrc: AudioScheduledSourceNode | undefined;

    for (const step of brassSteps) {
      const t0 = now + step.dt;
      const tEnd = t0 + step.dur;

      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      const f0 = midiToFreq(step.midi0);
      const f1 = midiToFreq(step.midi1);
      osc.frequency.setValueAtTime(f0, t0);
      if (f1 !== f0) {
        osc.frequency.setValueAtTime(f0, t0 + 0.12);
        osc.frequency.exponentialRampToValueAtTime(f1, tEnd - 0.06);
        const vib = ac.createOscillator();
        vib.type = 'sine';
        vib.frequency.setValueAtTime(5.8, t0);
        const vibGain = ac.createGain();
        vibGain.gain.setValueAtTime(4.5, t0);
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);
        vib.start(t0);
        vib.stop(tEnd + 0.02);
        voice.addSource(vib);
        voice.addNode(vibGain);
      }

      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1150, t0);
      lp.frequency.exponentialRampToValueAtTime(620, tEnd);
      lp.Q.setValueAtTime(2.6, t0);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(0.24, t0 + 0.025);
      env.gain.setValueAtTime(0.21, tEnd - 0.08);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(lp);
      lp.connect(env);
      env.connect(voice.bus);
      voice.addSource(osc);
      voice.addNode(lp);
      voice.addNode(env);
      osc.start(t0);
      osc.stop(tEnd + 0.02);
    }

    const tailChord = [60, 64, 67, 69];
    for (let i = 0; i < tailChord.length; i++) {
      lastSrc = addPluckToVoice(ac, voice, 'ukeSoft', tailChord[i], now + 0.72 + i * 0.055, 0.21, -0.22 + i * 0.14, 0.9);
    }
    voice.finalize(lastSrc);
  }

  function playEnemyStun(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.4, 3, 0.30);
    const bellLongest = addBellStrikeToVoice(ac, voice, now, 0.34, 1.18, pan);

    const trill = ac.createOscillator();
    trill.type = 'sine';
    trill.frequency.setValueAtTime(980, now + 0.04);
    trill.frequency.exponentialRampToValueAtTime(720, now + 0.42);

    const lfo = ac.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(16, now + 0.04);
    const lfoG = ac.createGain();
    lfoG.gain.setValueAtTime(145, now + 0.04);
    lfo.connect(lfoG);
    lfoG.connect(trill.frequency);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now + 0.04);
    env.gain.linearRampToValueAtTime(0.16, now + 0.065);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.46);

    const panNode = createPanNode(ac, pan, voice.bus);
    trill.connect(env);
    env.connect(panNode);
    voice.addSource(trill);
    voice.addSource(lfo);
    voice.addNode(lfoG);
    voice.addNode(env);
    if (panNode !== voice.bus) voice.addNode(panNode);
    trill.start(now + 0.04);
    lfo.start(now + 0.04);
    trill.stop(now + 0.48);
    lfo.stop(now + 0.48);

    const chimes = [88, 93, 96];
    for (let i = 0; i < chimes.length; i++) {
      const t = now + 0.06 + i * 0.055;
      const cOsc = ac.createOscillator();
      cOsc.type = 'triangle';
      cOsc.frequency.setValueAtTime(midiToFreq(chimes[i]), t);
      const cEnv = ac.createGain();
      cEnv.gain.setValueAtTime(0.0001, t);
      cEnv.gain.linearRampToValueAtTime(0.11, t + 0.006);
      cEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      const p = createPanNode(ac, clamp(pan + (i - 1) * 0.22, -0.75, 0.75), voice.bus);
      cOsc.connect(cEnv);
      cEnv.connect(p);
      voice.addSource(cOsc);
      voice.addNode(cEnv);
      if (p !== voice.bus) voice.addNode(p);
      cOsc.start(t);
      cOsc.stop(t + 0.24);
    }
    voice.finalize(bellLongest);
  }

  function playEnemyStomp(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number, chain = 1): void {
    const clampedChain = clamp(Math.floor(chain), 1, 5);
    const pitchMul = Math.pow(2, ((clampedChain - 1) * 2) / 12);
    const voice = allocateSfxVoice(ac, dest, now, 0.40, 3, 0.32 + (clampedChain - 1) * 0.02);
    const panNode = createPanNode(ac, pan, voice.bus);
    if (panNode !== voice.bus) voice.addNode(panNode);

    const pop = ac.createOscillator();
    pop.type = 'sine';
    pop.frequency.setValueAtTime(280 * pitchMul, now);
    pop.frequency.exponentialRampToValueAtTime(68, now + 0.065);
    const popEnv = ac.createGain();
    popEnv.gain.setValueAtTime(0.0001, now);
    popEnv.gain.linearRampToValueAtTime(0.32, now + 0.004);
    popEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    pop.connect(popEnv);
    popEnv.connect(panNode);

    const boing = ac.createOscillator();
    boing.type = 'triangle';
    boing.frequency.setValueAtTime(175 * pitchMul, now + 0.015);
    boing.frequency.exponentialRampToValueAtTime(510 * pitchMul, now + 0.14);
    boing.frequency.exponentialRampToValueAtTime(290 * pitchMul, now + 0.24);
    boing.frequency.exponentialRampToValueAtTime(420 * pitchMul, now + 0.34);

    const boingLfo = ac.createOscillator();
    boingLfo.type = 'sine';
    boingLfo.frequency.setValueAtTime(22, now + 0.02);
    const boingLfoG = ac.createGain();
    boingLfoG.gain.setValueAtTime(48 * pitchMul, now + 0.02);
    boingLfo.connect(boingLfoG);
    boingLfoG.connect(boing.frequency);

    const bEnv = ac.createGain();
    bEnv.gain.setValueAtTime(0.0001, now + 0.015);
    bEnv.gain.linearRampToValueAtTime(0.24, now + 0.032);
    bEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

    boing.connect(bEnv);
    bEnv.connect(panNode);

    voice.addSource(pop);
    voice.addSource(boing);
    voice.addSource(boingLfo);
    voice.addNode(popEnv);
    voice.addNode(boingLfoG);
    voice.addNode(bEnv);
    pop.start(now);
    boing.start(now + 0.015);
    boingLfo.start(now + 0.02);
    pop.stop(now + 0.09);
    boing.stop(now + 0.38);
    boingLfo.stop(now + 0.38);
    voice.finalize(boing);
  }

  function playBoostBash(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number, chain = 1): void {
    duckMusicPriority(ac, now, 0.501, 0.25, 0.22, 4);
    const clampedChain = clamp(Math.floor(chain), 1, 5);
    // Escalate pitch strictly +2 semitones per chain step (1..5)
    const semiShift = (clampedChain - 1) * 2;
    const pitchMul = Math.pow(2, semiShift / 12);
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 0.40, 3, 0.42 + (clampedChain - 1) * 0.02);

    const thump = ac.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(165 * Math.pow(2, (semiShift * 0.45) / 12), now);
    thump.frequency.exponentialRampToValueAtTime(44, now + 0.14);
    const tEnv = ac.createGain();
    tEnv.gain.setValueAtTime(0.0001, now);
    tEnv.gain.linearRampToValueAtTime(0.44, now + 0.004);
    tEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    thump.connect(tEnv);
    tEnv.connect(voice.bus);
    voice.addSource(thump);
    voice.addNode(tEnv);
    thump.start(now);
    thump.stop(now + 0.20);

    // Punchy wood-splinter crunch (staggered crisp dry wood cracks + flying splinter spray)
    const woodSnap = ac.createOscillator();
    woodSnap.type = 'square';
    woodSnap.frequency.setValueAtTime(320 * pitchMul, now);
    woodSnap.frequency.exponentialRampToValueAtTime(128 * pitchMul, now + 0.034);
    const wBp = ac.createBiquadFilter();
    wBp.type = 'bandpass';
    wBp.frequency.setValueAtTime(Math.min(nyquistSafe, 1150 * pitchMul), now);
    wBp.Q.setValueAtTime(2.2, now);
    const wEnv = ac.createGain();
    wEnv.gain.setValueAtTime(0.0001, now);
    wEnv.gain.linearRampToValueAtTime(0.24, now + 0.002);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
    const wPan = createPanNode(ac, pan, voice.bus);
    woodSnap.connect(wBp);
    wBp.connect(wEnv);
    wEnv.connect(wPan);
    voice.addSource(woodSnap);
    voice.addNode(wBp);
    voice.addNode(wEnv);
    if (wPan !== voice.bus) voice.addNode(wPan);
    woodSnap.start(now);
    woodSnap.stop(now + 0.048);

    let lastSrc: AudioScheduledSourceNode = thump;
    let lastStop = now + 0.20;

    if (noiseBuffer) {
      const cracks: ReadonlyArray<{ dt: number; hz: number; dur: number; gain: number; panOff: number }> = [
        { dt: 0.0, hz: 1420, dur: 0.045, gain: 0.28, panOff: -0.10 },
        { dt: 0.022, hz: 2260, dur: 0.052, gain: 0.24, panOff: 0.14 },
        { dt: 0.048, hz: 3150, dur: 0.064, gain: 0.19, panOff: -0.18 }
      ];
      for (let i = 0; i < cracks.length; i++) {
        const cr = cracks[i];
        const t = now + cr.dt;
        const cSrc = ac.createBufferSource();
        cSrc.buffer = noiseBuffer;
        cSrc.loop = true;
        const cBp = ac.createBiquadFilter();
        cBp.type = 'bandpass';
        cBp.frequency.setValueAtTime(Math.min(nyquistSafe, cr.hz * pitchMul), t);
        cBp.Q.setValueAtTime(2.8, t);
        const cEnv = ac.createGain();
        cEnv.gain.setValueAtTime(0.0001, t);
        cEnv.gain.linearRampToValueAtTime(cr.gain, t + 0.002);
        cEnv.gain.exponentialRampToValueAtTime(0.0001, t + cr.dur);
        const cp = createPanNode(ac, clamp(pan + cr.panOff, -0.75, 0.75), voice.bus);
        cSrc.connect(cBp);
        cBp.connect(cEnv);
        cEnv.connect(cp);
        voice.addSource(cSrc);
        voice.addNode(cBp);
        voice.addNode(cEnv);
        if (cp !== voice.bus) voice.addNode(cp);
        cSrc.start(t, sfxRand() * 1.4);
        cSrc.stop(t + cr.dur + 0.012);
      }

      const nSrc = ac.createBufferSource();
      nSrc.buffer = noiseBuffer;
      nSrc.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.min(nyquistSafe, 560 * pitchMul), now);
      bp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 3600 * pitchMul), now + 0.12);
      bp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 920 * pitchMul), now + 0.28);
      bp.Q.setValueAtTime(1.1, now);
      const nEnv = ac.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.28, now + 0.015);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
      const p = createPanNode(ac, pan, voice.bus);
      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(p);
      voice.addSource(nSrc);
      voice.addNode(bp);
      voice.addNode(nEnv);
      if (p !== voice.bus) voice.addNode(p);
      nSrc.start(now, sfxRand() * 1.4);
      nSrc.stop(now + 0.32);
      lastSrc = nSrc;
      lastStop = now + 0.32;
    }

    const chord = getActiveChordMidis();
    const brassOsc = addBrassStabToVoice(
      ac,
      voice,
      [chord[0] + semiShift, chord[2] + 12 + semiShift, chord[3] + 12 + semiShift],
      now + 0.018,
      0.26,
      0.23,
      pan * 0.4,
      Math.min(nyquistSafe, 3400 * pitchMul)
    );
    if (now + 0.018 + 0.28 > lastStop) {
      lastSrc = brassOsc;
    }
    voice.finalize(lastSrc);
  }

  function playShieldBreak(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    duckMusicPriority(ac, now, 0.501, 0.25, 0.24, 4);
    const voice = allocateSfxVoice(ac, dest, now, 0.56, 4, 0.34);

    const bub = ac.createOscillator();
    bub.type = 'sine';
    bub.frequency.setValueAtTime(860, now);
    bub.frequency.exponentialRampToValueAtTime(190, now + 0.11);
    const bubEnv = ac.createGain();
    bubEnv.gain.setValueAtTime(0.0001, now);
    bubEnv.gain.linearRampToValueAtTime(0.28, now + 0.006);
    bubEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.125);
    bub.connect(bubEnv);
    bubEnv.connect(voice.bus);
    voice.addSource(bub);
    voice.addNode(bubEnv);
    bub.start(now);
    bub.stop(now + 0.14);

    const shardFreqs = [1760, 2349, 2960, 3520, 4186, 5274];
    let lastOsc: OscillatorNode = bub;
    for (let i = 0; i < shardFreqs.length; i++) {
      const t = now + 0.015 + i * 0.022 + sfxRand() * 0.014;
      const dur = 0.22 + sfxRand() * 0.16;
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(shardFreqs[i], t);
      osc.frequency.exponentialRampToValueAtTime(shardFreqs[i] * 0.94, t + dur);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.11, t + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      const pan = createPanNode(ac, -0.55 + (i / (shardFreqs.length - 1)) * 1.1, voice.bus);
      osc.connect(env);
      env.connect(pan);
      voice.addSource(osc);
      voice.addNode(env);
      if (pan !== voice.bus) voice.addNode(pan);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      lastOsc = osc;
    }

    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      const hp = ac.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(4200, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.15, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      src.connect(hp);
      hp.connect(env);
      env.connect(voice.bus);
      voice.addSource(src);
      voice.addNode(hp);
      voice.addNode(env);
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.30);
    }
    voice.finalize(lastOsc);
  }

  function playDoubleHop(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.28, 2, 0.22);
    const chirps = [
      { dt: 0.0, f0: 420, f1: 790, dur: 0.095, pan: -0.15 },
      { dt: 0.052, f0: 590, f1: 1120, dur: 0.115, pan: 0.16 }
    ];
    let lastOsc: OscillatorNode | undefined;
    for (const c of chirps) {
      const t = now + c.dt;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(c.f0, t);
      osc.frequency.exponentialRampToValueAtTime(c.f1, t + c.dur);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.20, t + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t + c.dur);
      const p = createPanNode(ac, c.pan, voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + c.dur + 0.02);
      lastOsc = osc;
    }

    const whoosh = addAerialWhooshToVoice(ac, voice, now, 0.24, 0.12, -0.12, 0.12);
    voice.finalize(whoosh ?? lastOsc);
  }

  function playCoinPickup(ac: BaseAudioContext, dest: AudioNode, time: number, combo: number, pan: number): void {
    // Routine pickup: zero music ducking!
    const t0 = Math.max(ac.currentTime, time);
    const voice = allocateSfxVoice(ac, dest, t0, 0.34, 1, 0.20);
    const semiShift = clamp(Math.floor(combo) - 1, 0, 7);
    const f1 = midiToFreq(83 + semiShift);
    const f2 = midiToFreq(88 + semiShift);
    const panNode = createPanNode(ac, pan, voice.bus);
    if (panNode !== voice.bus) voice.addNode(panNode);

    const hits = [
      { dt: 0.0, f: f1, dur: 0.16, gain: 0.19 },
      { dt: 0.055, f: f2, dur: 0.24, gain: 0.22 }
    ];
    let lastOsc: OscillatorNode | undefined;
    for (const h of hits) {
      const t = t0 + h.dt;
      const oscA = ac.createOscillator();
      const oscB = ac.createOscillator();
      oscA.type = 'sine';
      oscB.type = 'sine';
      oscA.frequency.setValueAtTime(h.f, t);
      oscB.frequency.setValueAtTime(h.f * 2.008, t);

      const envA = ac.createGain();
      envA.gain.setValueAtTime(0.0001, t);
      envA.gain.linearRampToValueAtTime(h.gain, t + 0.0025);
      envA.gain.exponentialRampToValueAtTime(0.0001, t + h.dur);

      const envB = ac.createGain();
      envB.gain.setValueAtTime(0.0001, t);
      envB.gain.linearRampToValueAtTime(h.gain * 0.34, t + 0.002);
      envB.gain.exponentialRampToValueAtTime(0.0001, t + h.dur * 0.65);

      oscA.connect(envA);
      oscB.connect(envB);
      envA.connect(panNode);
      envB.connect(panNode);
      voice.addSource(oscA);
      voice.addSource(oscB);
      voice.addNode(envA);
      voice.addNode(envB);
      oscA.start(t);
      oscB.start(t);
      oscA.stop(t + h.dur + 0.015);
      oscB.stop(t + h.dur * 0.72);
      lastOsc = oscA;
    }
    voice.finalize(lastOsc);
  }

  function playBossSpawn(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    // Priority ducking: -6 dB for 250ms+ on boss event
    duckMusicPriority(ac, now, 0.501, 0.30, 0.35, 4);
    const voice = allocateSfxVoice(ac, dest, now, 1.30, 4, 0.38);

    const whistleBursts = [
      { dt: 0.0, dur: 0.42, gain: 0.16 },
      { dt: 0.50, dur: 0.68, gain: 0.18 }
    ];
    const pipeMidis = [66, 70, 73, 75];
    let lastOsc: OscillatorNode | undefined;

    for (const burst of whistleBursts) {
      const t0 = now + burst.dt;
      const tEnd = t0 + burst.dur;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(980, t0);
      bp.frequency.linearRampToValueAtTime(1180, t0 + 0.08);
      bp.frequency.exponentialRampToValueAtTime(860, tEnd);
      bp.Q.setValueAtTime(1.15, t0);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(burst.gain, t0 + 0.05);
      env.gain.setValueAtTime(burst.gain * 0.9, tEnd - 0.1);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      bp.connect(env);
      env.connect(voice.bus);
      voice.addNode(bp);
      voice.addNode(env);

      for (let i = 0; i < pipeMidis.length; i++) {
        const osc = ac.createOscillator();
        osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
        const f = midiToFreq(pipeMidis[i]);
        osc.frequency.setValueAtTime(f * 0.97, t0);
        osc.frequency.linearRampToValueAtTime(f, t0 + 0.06);
        osc.frequency.linearRampToValueAtTime(f * 0.985, tEnd);
        osc.connect(bp);
        osc.start(t0);
        osc.stop(tEnd + 0.02);
        voice.addSource(osc);
        lastOsc = osc;
      }

      if (noiseBuffer) {
        const steam = ac.createBufferSource();
        steam.buffer = noiseBuffer;
        steam.loop = true;
        const sG = ac.createGain();
        sG.gain.value = 0.24;
        steam.connect(sG);
        sG.connect(bp);
        steam.start(t0, sfxRand() * 1.4);
        steam.stop(tEnd + 0.02);
        voice.addSource(steam);
        voice.addNode(sG);
      }
    }

    const chugTimes = [0.06, 0.28, 0.52, 0.86];
    for (let i = 0; i < chugTimes.length; i++) {
      const t = now + chugTimes[i];
      addBrassStabToVoice(ac, voice, [i % 2 === 0 ? 38 : 43, i % 2 === 0 ? 50 : 55], t, 0.18, 0.20, 0, 950);
    }
    voice.finalize(lastOsc);
  }

  function playBossHit(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    // Priority ducking: -6 dB for 250ms on boss hit
    duckMusicPriority(ac, now, 0.501, 0.25, 0.25, 4);
    const voice = allocateSfxVoice(ac, dest, now, 0.65, 4, 0.42);
    const panNode = createPanNode(ac, pan, voice.bus);
    if (panNode !== voice.bus) voice.addNode(panNode);

    const clangModes: readonly [number, number, number][] = [
      [410, 0.28, 0.42],
      [627, 0.20, 0.34],
      [1018, 0.16, 0.28],
      [1642, 0.11, 0.19]
    ];
    for (let i = 0; i < clangModes.length; i++) {
      const [freq, amp, dur] = clangModes[i];
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.94, now + dur);

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq * 1.15, now);
      bp.Q.setValueAtTime(3.2, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(amp, now + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(bp);
      bp.connect(env);
      env.connect(panNode);
      osc.start(now);
      osc.stop(now + dur + 0.02);
      voice.addSource(osc);
      voice.addNode(bp);
      voice.addNode(env);
    }

    const crunch = ac.createOscillator();
    crunch.type = 'sawtooth';
    crunch.frequency.setValueAtTime(140, now);
    crunch.frequency.exponentialRampToValueAtTime(42, now + 0.14);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, now);
    const cEnv = ac.createGain();
    cEnv.gain.setValueAtTime(0.0001, now);
    cEnv.gain.linearRampToValueAtTime(0.32, now + 0.004);
    cEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    crunch.connect(lp);
    lp.connect(cEnv);
    cEnv.connect(voice.bus);
    voice.addSource(crunch);
    voice.addNode(lp);
    voice.addNode(cEnv);
    crunch.start(now);
    crunch.stop(now + 0.18);

    let lastSrc: AudioScheduledSourceNode = crunch;
    if (noiseBuffer) {
      const hiss = ac.createBufferSource();
      hiss.buffer = noiseBuffer;
      hiss.loop = true;
      const hp = ac.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(2800, now + 0.03);
      hp.frequency.exponentialRampToValueAtTime(1400, now + 0.56);
      hp.Q.setValueAtTime(0.9, now + 0.03);
      const hEnv = ac.createGain();
      hEnv.gain.setValueAtTime(0.0001, now + 0.03);
      hEnv.gain.linearRampToValueAtTime(0.24, now + 0.06);
      hEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.58);
      hiss.connect(hp);
      hp.connect(hEnv);
      hEnv.connect(voice.bus);
      voice.addSource(hiss);
      voice.addNode(hp);
      voice.addNode(hEnv);
      hiss.start(now + 0.03, sfxRand() * 1.4);
      hiss.stop(now + 0.60);
      lastSrc = hiss;
    }
    voice.finalize(lastSrc);
  }

  function playBossDefeat(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    duckMusicPriority(ac, now, 0.501, 0.50, 0.55, 4);
    playBossHit(ac, dest, now, 0);

    const voice = allocateSfxVoice(ac, dest, now, 1.85, 4, 0.40);
    let lastSrc: AudioScheduledSourceNode | undefined;

    if (noiseBuffer) {
      const steam = ac.createBufferSource();
      steam.buffer = noiseBuffer;
      steam.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3400, now + 0.08);
      bp.frequency.exponentialRampToValueAtTime(480, now + 1.45);
      bp.Q.setValueAtTime(0.8, now + 0.08);
      const sEnv = ac.createGain();
      sEnv.gain.setValueAtTime(0.0001, now + 0.08);
      sEnv.gain.linearRampToValueAtTime(0.28, now + 0.16);
      sEnv.gain.setValueAtTime(0.22, now + 0.55);
      sEnv.gain.exponentialRampToValueAtTime(0.0001, now + 1.50);
      steam.connect(bp);
      bp.connect(sEnv);
      sEnv.connect(voice.bus);
      voice.addSource(steam);
      voice.addNode(bp);
      voice.addNode(sEnv);
      steam.start(now + 0.08, sfxRand() * 1.4);
      steam.stop(now + 1.55);
      lastSrc = steam;
    }

    addBrassStabToVoice(ac, voice, [67, 71, 74], now + 0.24, 0.28, 0.18, -0.18, 2800);
    addBrassStabToVoice(ac, voice, [71, 74, 79], now + 0.50, 0.28, 0.19, 0.18, 3000);
    const finaleOsc = addBrassStabToVoice(ac, voice, [67, 71, 74, 79, 83], now + 0.78, 0.92, 0.24, 0, 3600);
    addBellStrikeToVoice(ac, voice, now + 0.80, 0.42, 1.0, 0.15);
    voice.finalize(finaleOsc ?? lastSrc);
  }

  function playVictoryFanfare(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    if (now - lastVictoryFanfareTime < 1.5) return;
    lastVictoryFanfareTime = now;
    duckMusicPriority(ac, now, 0.08, 1.85, 0.85, 5);

    // Burst finish-line cheering crowd into celebratory roar!
    crowdVictoryBoost = 1.0;

    const voice = allocateSfxVoice(ac, dest, now, 2.20, 5, 0.44);
    const hits: ReadonlyArray<{ dt: number; dur: number; notes: readonly number[]; gain: number; pan: number }> = [
      { dt: 0.00, dur: 0.16, notes: [67, 74], gain: 0.18, pan: -0.22 },
      { dt: 0.16, dur: 0.16, notes: [72, 76], gain: 0.19, pan: 0.18 },
      { dt: 0.32, dur: 0.16, notes: [76, 79], gain: 0.20, pan: -0.14 },
      { dt: 0.48, dur: 0.32, notes: [79, 83], gain: 0.21, pan: 0.14 },
      { dt: 0.80, dur: 1.25, notes: [60, 64, 67, 71, 74, 79], gain: 0.22, pan: 0 }
    ];
    let lastOsc: OscillatorNode | undefined;
    for (const h of hits) {
      lastOsc = addBrassStabToVoice(ac, voice, h.notes, now + h.dt, h.dur, h.gain, h.pan, 3500);
    }

    const arp = [72, 76, 79, 83, 86, 91];
    for (let i = 0; i < arp.length; i++) {
      addPluckToVoice(ac, voice, 'uke', arp[i], now + 0.82 + i * 0.055, 0.22, -0.35 + i * 0.14, 0.92);
    }
    addBellStrikeToVoice(ac, voice, now + 0.84, 0.36, 1.0, 0.18);
    addBellStrikeToVoice(ac, voice, now + 1.06, 0.30, 1.26, -0.18);

    // Immediate celebratory volley of crowd hand-claps
    if (crowdBedGain) {
      for (let i = 0; i < 6; i++) {
        playCrowdHandClap(
          ac,
          dest,
          now + 0.04 + i * 0.075,
          0.095 + crowdRand() * 0.05,
          (crowdRand() * 2 - 1) * 0.72
        );
      }
    }
    voice.finalize(lastOsc);
  }

  function playUpgradeBuy(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.05, 3, 0.30);
    const tickTimes = [0.0, 0.052, 0.104];
    for (let i = 0; i < tickTimes.length; i++) {
      const t = now + tickTimes[i];
      const osc = ac.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1480 + i * 260, t);
      osc.frequency.exponentialRampToValueAtTime(640 + i * 110, t + 0.022);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2200 + i * 320, t);
      bp.Q.setValueAtTime(3.6, t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.0018);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
      osc.connect(bp);
      bp.connect(env);
      env.connect(voice.bus);
      voice.addSource(osc);
      voice.addNode(bp);
      voice.addNode(env);
      osc.start(t);
      osc.stop(t + 0.035);
    }

    const chord = [67, 71, 74, 79, 81];
    let lastSrc: AudioScheduledSourceNode | undefined;
    for (let i = 0; i < chord.length; i++) {
      const t = now + 0.15 + i * 0.036;
      const pan = -0.26 + (i / (chord.length - 1)) * 0.52;
      lastSrc = addPluckToVoice(ac, voice, 'uke', chord[i], t, 0.22, pan, 0.68);
      const bell = ac.createOscillator();
      bell.type = 'sine';
      bell.frequency.setValueAtTime(midiToFreq(chord[i] + 12), t);
      const bEnv = ac.createGain();
      bEnv.gain.setValueAtTime(0.0001, t);
      bEnv.gain.linearRampToValueAtTime(0.09, t + 0.006);
      bEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      const p = createPanNode(ac, pan, voice.bus);
      bell.connect(bEnv);
      bEnv.connect(p);
      voice.addSource(bell);
      voice.addNode(bEnv);
      if (p !== voice.bus) voice.addNode(p);
      bell.start(t);
      bell.stop(t + 0.36);
    }
    voice.finalize(lastSrc);
  }

  // ===========================================================================
  // 12 NEW V2 PROCEDURAL SFX (OPUS P1-9)
  // ===========================================================================

  /** 1. 'carve_snap': crisp rubber-grip snap release + harmonic chord-fifth boost pop (scales with tier 1..3) */
  function playCarveSnap(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number, tier?: 1 | 2 | 3): void {
    const chord = getActiveChordMidis();
    const clampedTier = clamp(Math.floor(tier ?? 1), 1, 3);
    const tierHz = CARVE_TIER_HZ[clampedTier - 1];
    const voice = allocateSfxVoice(ac, dest, now, 0.38, 2, 0.28 + (clampedTier - 1) * 0.03);

    // Crisp rubber-whip bite transient
    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1100 + (clampedTier - 1) * 260, now);
      bp.frequency.exponentialRampToValueAtTime(2700 + (clampedTier - 1) * 420, now + 0.085);
      bp.Q.setValueAtTime(2.6, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.22 + (clampedTier - 1) * 0.025, now + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      const p = createPanNode(ac, pan, voice.bus);
      src.connect(bp);
      bp.connect(env);
      env.connect(p);
      voice.addSource(src);
      voice.addNode(bp);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.125);
    }

    // Mechanical tier-release ping anchored to perfect-fourth carve tier pitch (440 / 587 / 784 Hz)
    const releasePing = ac.createOscillator();
    releasePing.type = 'sine';
    releasePing.frequency.setValueAtTime(tierHz, now);
    releasePing.frequency.exponentialRampToValueAtTime(tierHz * 1.3348, now + 0.09);
    const rEnv = ac.createGain();
    rEnv.gain.setValueAtTime(0.0001, now);
    rEnv.gain.linearRampToValueAtTime(0.18 + (clampedTier - 1) * 0.02, now + 0.003);
    rEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    const rPan = createPanNode(ac, pan, voice.bus);
    releasePing.connect(rEnv);
    rEnv.connect(rPan);
    voice.addSource(releasePing);
    voice.addNode(rEnv);
    if (rPan !== voice.bus) voice.addNode(rPan);
    releasePing.start(now);
    releasePing.stop(now + 0.155);

    // Two-note snapping harmonic surge
    const snapNotes = [chord[2] + 12, chord[3] + 12];
    let lastOsc: OscillatorNode | undefined;
    for (let i = 0; i < snapNotes.length; i++) {
      const t = now + i * 0.036;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      const f = midiToFreq(snapNotes[i]);
      osc.frequency.setValueAtTime(f * 0.92, t);
      osc.frequency.exponentialRampToValueAtTime(f, t + 0.045);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.20 + (clampedTier - 1) * 0.02, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      const p = createPanNode(ac, clamp(pan + (i === 0 ? -0.14 : 0.14), -0.75, 0.75), voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.24);
      lastOsc = osc;
    }
    voice.finalize(lastOsc ?? releasePing);
  }

  /** Tactile mechanical Carve Tier click ticking 0->1 (440 Hz), 1->2 (587 Hz), 2->3 (784 Hz) */
  function playCarveTierClick(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    tier: number,
    pan: number
  ): void {
    const idx = clamp(Math.floor(tier) - 1, 0, 2);
    const freq = CARVE_TIER_HZ[idx];
    const voice = allocateSfxVoice(ac, dest, now, 0.14, 2, 0.22 + idx * 0.03);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    // Crisp mechanical pawl click transient
    const clickOsc = ac.createOscillator();
    clickOsc.type = 'square';
    clickOsc.frequency.setValueAtTime(freq * 2.0, now);
    clickOsc.frequency.exponentialRampToValueAtTime(freq * 1.15, now + 0.016);
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(freq * 2.4, now);
    bp.Q.setValueAtTime(3.4, now);
    const cEnv = ac.createGain();
    cEnv.gain.setValueAtTime(0.0001, now);
    cEnv.gain.linearRampToValueAtTime(0.20 + idx * 0.025, now + 0.0012);
    cEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
    clickOsc.connect(bp);
    bp.connect(cEnv);
    cEnv.connect(pNode);
    voice.addSource(clickOsc);
    voice.addNode(bp);
    voice.addNode(cEnv);
    clickOsc.start(now);
    clickOsc.stop(now + 0.028);

    // Clear pitched mechanical chime at exact perfect-fourth step (440 / 587 / 784 Hz)
    const toneOsc = ac.createOscillator();
    toneOsc.type = 'sine';
    toneOsc.frequency.setValueAtTime(freq, now);
    const harmOsc = ac.createOscillator();
    harmOsc.type = 'triangle';
    harmOsc.frequency.setValueAtTime(freq * 2.0, now);

    const tEnv = ac.createGain();
    tEnv.gain.setValueAtTime(0.0001, now);
    tEnv.gain.linearRampToValueAtTime(0.21 + idx * 0.03, now + 0.002);
    tEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    const hEnv = ac.createGain();
    hEnv.gain.setValueAtTime(0.0001, now);
    hEnv.gain.linearRampToValueAtTime(0.08 + idx * 0.018, now + 0.0015);
    hEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

    toneOsc.connect(tEnv);
    tEnv.connect(pNode);
    harmOsc.connect(hEnv);
    hEnv.connect(pNode);
    voice.addSource(toneOsc);
    voice.addSource(harmOsc);
    voice.addNode(tEnv);
    voice.addNode(hEnv);
    toneOsc.start(now);
    harmOsc.start(now);
    toneOsc.stop(now + 0.11);
    harmOsc.stop(now + 0.056);
    voice.finalize(toneOsc);
  }

  /** 2. 'trick_start': band-pass 300->2400->500 Hz aerial trick whoosh + flavor sparkle */
  function playTrickStart(ac: BaseAudioContext, dest: AudioNode, now: number, trickKind: TrickKind | undefined, pan: number): void {
    const kind = trickKind ?? 'ribbit';
    const chord = getActiveChordMidis();
    const dur = kind === 'flip' ? 0.56 : kind === 'tailwhip' ? 0.38 : 0.28;
    const voice = allocateSfxVoice(ac, dest, now, dur + 0.10, 3, 0.28);

    const p0 = kind === 'tailwhip' ? clamp(pan - 0.42, -0.75, 0.75) : pan;
    const p1 = kind === 'tailwhip' ? clamp(pan + 0.42, -0.75, 0.75) : pan;
    const whoosh = addAerialWhooshToVoice(ac, voice, now, dur, kind === 'flip' ? 0.22 : 0.18, p0, p1);

    let lastOsc: OscillatorNode | undefined;
    if (kind === 'flip') {
      // Spiral upward arpeggio whirl for somersault flip
      const spiral = [chord[1] + 12, chord[2] + 12, chord[3] + 12, chord[1] + 24];
      for (let i = 0; i < spiral.length; i++) {
        const t = now + i * 0.07;
        const osc = ac.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(midiToFreq(spiral[i]), t);
        osc.frequency.exponentialRampToValueAtTime(midiToFreq(spiral[i] + 2), t + 0.14);
        const env = ac.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.14, t + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        osc.connect(env);
        env.connect(voice.bus);
        voice.addSource(osc);
        voice.addNode(env);
        osc.start(t);
        osc.stop(t + 0.20);
        lastOsc = osc;
      }
    } else if (kind === 'tailwhip') {
      // Crisp spoked-wheel whip zing
      const zing = ac.createOscillator();
      zing.type = 'triangle';
      zing.frequency.setValueAtTime(420, now);
      zing.frequency.exponentialRampToValueAtTime(1180, now + 0.18);
      zing.frequency.exponentialRampToValueAtTime(640, now + 0.34);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.17, now + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      zing.connect(env);
      env.connect(voice.bus);
      voice.addSource(zing);
      voice.addNode(env);
      zing.start(now);
      zing.stop(now + 0.37);
      lastOsc = zing;
    } else {
      // Jaunty high air-ribbit chirp
      const chirp = ac.createOscillator();
      chirp.type = 'sawtooth';
      chirp.frequency.setValueAtTime(280, now);
      chirp.frequency.exponentialRampToValueAtTime(640, now + 0.16);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(920, now);
      bp.frequency.exponentialRampToValueAtTime(1750, now + 0.16);
      bp.Q.setValueAtTime(4.8, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.22, now + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
      chirp.connect(bp);
      bp.connect(env);
      env.connect(voice.bus);
      voice.addSource(chirp);
      voice.addNode(bp);
      voice.addNode(env);
      chirp.start(now);
      chirp.stop(now + 0.21);
      lastOsc = chirp;
    }

    voice.finalize(whoosh ?? lastOsc);
  }

  /** 3. 'trick_land': triumphant aligned trick-bank chord sparkle + crisp tire lock */
  function playTrickLand(ac: BaseAudioContext, dest: AudioNode, now: number, trickKind: TrickKind | undefined, pan: number): void {
    const chord = getActiveChordMidis();
    const isBig = trickKind === 'flip' || trickKind === 'tailwhip';
    const voice = allocateSfxVoice(ac, dest, now, 0.65, 3, 0.32);

    const bankNotes = isBig
      ? [chord[1] + 12, chord[2] + 12, chord[3] + 12, chord[1] + 24]
      : [chord[2] + 12, chord[3] + 12, chord[1] + 24];
    let lastOsc: OscillatorNode | undefined;

    for (let i = 0; i < bankNotes.length; i++) {
      const t = now + i * 0.036;
      const osc = ac.createOscillator();
      osc.type = i === bankNotes.length - 1 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(bankNotes[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(isBig ? 0.22 : 0.18, t + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      const p = createPanNode(ac, clamp(pan + (i - 1.5) * 0.18, -0.75, 0.75), voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.44);
      lastOsc = osc;
    }

    addPluckToVoice(ac, voice, 'uke', chord[3] + 12, now + 0.02, 0.20, pan, 0.44);
    playBrassBikeRattle(ac, dest, now + 0.004, 0.065, pan);
    voice.finalize(lastOsc);
  }

  /** 4. 'trick_fail': rubbery skid-wobble + muted descending clunk + brass rattle */
  function playTrickFail(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.42, 3, 0.30);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    const clunk = ac.createOscillator();
    clunk.type = 'sawtooth';
    clunk.frequency.setValueAtTime(245, now);
    clunk.frequency.exponentialRampToValueAtTime(118, now + 0.28);

    const lfo = ac.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(21, now);
    const lfoG = ac.createGain();
    lfoG.gain.setValueAtTime(24, now);
    lfo.connect(lfoG);
    lfoG.connect(clunk.frequency);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(760, now);
    lp.Q.setValueAtTime(2.2, now);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

    clunk.connect(lp);
    lp.connect(env);
    env.connect(pNode);
    voice.addSource(clunk);
    voice.addSource(lfo);
    voice.addNode(lfoG);
    voice.addNode(lp);
    voice.addNode(env);
    clunk.start(now);
    lfo.start(now);
    clunk.stop(now + 0.34);
    lfo.stop(now + 0.34);

    playBrassBikeRattle(ac, dest, now + 0.005, 0.105, pan);
    voice.finalize(clunk);
  }

  /** 5. 'flow_enter': euphoric Flow State bloom — ascending chord-9th bell choir + warm rising swell */
  function playFlowEnter(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 1.15, 3, 0.34);

    // Warm radiant air swell
    addAerialWhooshToVoice(ac, voice, now, 0.65, 0.16, -0.35, 0.35);

    // Ascending luminous bell choir tuned to active chord + 9th
    const choir = [chord[1] + 12, chord[2] + 12, chord[0] + 12, chord[3] + 12, chord[1] + 24, chord[2] + 24];
    let lastOsc: OscillatorNode | undefined;
    for (let i = 0; i < choir.length; i++) {
      const t = now + i * 0.052;
      const f = midiToFreq(choir[i]);
      const pan = -0.45 + (i / (choir.length - 1)) * 0.90;

      const osc1 = ac.createOscillator();
      const osc2 = ac.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(f, t);
      osc2.frequency.setValueAtTime(f * 1.003, t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.16, t + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.68);

      const p = createPanNode(ac, pan, voice.bus);
      osc1.connect(env);
      osc2.connect(env);
      env.connect(p);
      voice.addSource(osc1);
      voice.addSource(osc2);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc1.start(t);
      osc2.start(t);
      osc1.stop(t + 0.72);
      osc2.stop(t + 0.72);
      lastOsc = osc1;
    }

    addBrassStabToVoice(ac, voice, [chord[1], chord[2], chord[3]], now + 0.18, 0.55, 0.13, 0, 3200);
    voice.finalize(lastOsc);
  }

  /** 6. 'flow_exit': gentle descending warm cadence signaling Flow State end */
  function playFlowExit(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.62, 2, 0.18);
    const notes = [chord[3] + 12, chord[2] + 12, chord[1] + 12];
    let lastOsc: OscillatorNode | undefined;

    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.085;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(notes[i]), t);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1600 - i * 320, t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.13, t + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.30);
      osc.connect(lp);
      lp.connect(env);
      env.connect(voice.bus);
      voice.addSource(osc);
      voice.addNode(lp);
      voice.addNode(env);
      osc.start(t);
      osc.stop(t + 0.32);
      lastOsc = osc;
    }
    voice.finalize(lastOsc);
  }

  /** 7. 'boss_telegraph': urgent locomotive warning brass double-toot + steam pressure spike */
  function playBossTelegraph(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    duckMusicPriority(ac, now, 0.501, 0.25, 0.20, 4);
    const voice = allocateSfxVoice(ac, dest, now, 0.62, 4, 0.34);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    const toots = [
      { dt: 0.0, dur: 0.16, notes: [62, 66, 69] },
      { dt: 0.21, dur: 0.26, notes: [64, 68, 71] }
    ];
    let lastOsc: OscillatorNode | undefined;
    for (const toot of toots) {
      const t = now + toot.dt;
      lastOsc = addBrassStabToVoice(ac, voice, toot.notes, t, toot.dur, 0.21, pan, 2600);
    }

    if (noiseBuffer) {
      const steam = ac.createBufferSource();
      steam.buffer = noiseBuffer;
      steam.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2200, now);
      bp.frequency.exponentialRampToValueAtTime(3400, now + 0.42);
      bp.Q.setValueAtTime(1.5, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.04);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
      steam.connect(bp);
      bp.connect(env);
      env.connect(pNode);
      voice.addSource(steam);
      voice.addNode(bp);
      voice.addNode(env);
      steam.start(now, sfxRand() * 1.4);
      steam.stop(now + 0.50);
    }
    voice.finalize(lastOsc);
  }

  /** 8. 'boss_vulnerable': exposed boiler valve release pop + bright open-target emerald chime */
  function playBossVulnerable(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    duckMusicPriority(ac, now, 0.501, 0.25, 0.22, 4);
    const voice = allocateSfxVoice(ac, dest, now, 0.72, 4, 0.34);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    // Metallic valve release pop + short pressurized hiss
    if (noiseBuffer) {
      const hiss = ac.createBufferSource();
      hiss.buffer = noiseBuffer;
      hiss.loop = true;
      const hp = ac.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(3600, now);
      hp.Q.setValueAtTime(2.2, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.20, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
      hiss.connect(hp);
      hp.connect(env);
      env.connect(pNode);
      voice.addSource(hiss);
      voice.addNode(hp);
      voice.addNode(env);
      hiss.start(now, sfxRand() * 1.4);
      hiss.stop(now + 0.36);
    }

    // Crisp beacon triad telling player: STRIKE NOW!
    const beacon = [79, 83, 86, 91];
    let lastOsc: OscillatorNode | undefined;
    for (let i = 0; i < beacon.length; i++) {
      const t = now + 0.02 + i * 0.05;
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiToFreq(beacon[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.19, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.36);
      osc.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(env);
      osc.start(t);
      osc.stop(t + 0.38);
      lastOsc = osc;
    }
    voice.finalize(lastOsc);
  }

  /** 9. 'boss_phase': dramatic boiler overdrive escalation for Phase 2 / Phase 3 */
  function playBossPhase(ac: BaseAudioContext, dest: AudioNode, now: number, phase: 1 | 2 | 3 | undefined): void {
    duckMusicPriority(ac, now, 0.501, 0.28, 0.28, 4);
    const p = phase ?? 2;
    const voice = allocateSfxVoice(ac, dest, now, 0.95, 4, 0.38);

    // Rising turbine pitch sweep
    const rev = ac.createOscillator();
    rev.type = 'sawtooth';
    rev.frequency.setValueAtTime(90 * (p >= 3 ? 1.15 : 1.0), now);
    rev.frequency.exponentialRampToValueAtTime(240 * (p >= 3 ? 1.2 : 1.0), now + 0.55);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, now);
    lp.frequency.exponentialRampToValueAtTime(2200, now + 0.55);
    const rEnv = ac.createGain();
    rEnv.gain.setValueAtTime(0.0001, now);
    rEnv.gain.linearRampToValueAtTime(0.20, now + 0.08);
    rEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
    rev.connect(lp);
    lp.connect(rEnv);
    rEnv.connect(voice.bus);
    voice.addSource(rev);
    voice.addNode(lp);
    voice.addNode(rEnv);
    rev.start(now);
    rev.stop(now + 0.64);

    // Escalating brass stabs
    const baseMidi = p >= 3 ? 64 : 62;
    addBrassStabToVoice(ac, voice, [baseMidi, baseMidi + 7], now + 0.08, 0.22, 0.19, -0.22, 2900);
    const lastOsc = addBrassStabToVoice(ac, voice, [baseMidi + 5, baseMidi + 12, baseMidi + 16], now + 0.32, 0.52, 0.23, 0.22, 3400);
    voice.finalize(lastOsc);
  }

  /** 10. 'boss_overtime': high-stakes Overtime Circuit station-bell alarm + brass chord */
  function playBossOvertime(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    duckMusicPriority(ac, now, 0.501, 0.32, 0.30, 4);
    const voice = allocateSfxVoice(ac, dest, now, 1.55, 4, 0.40);

    // Triple rapid station-master brass alarm bell
    addBellStrikeToVoice(ac, voice, now, 0.42, 0.92, -0.22);
    addBellStrikeToVoice(ac, voice, now + 0.15, 0.44, 0.92, 0.22);
    const lastBell = addBellStrikeToVoice(ac, voice, now + 0.30, 0.48, 1.04, 0);

    // Urgent diminished-to-dominant dramatic brass sting
    addBrassStabToVoice(ac, voice, [62, 65, 68, 74], now + 0.06, 0.30, 0.19, -0.18, 3000);
    addBrassStabToVoice(ac, voice, [64, 68, 71, 76], now + 0.38, 0.55, 0.22, 0.18, 3300);
    voice.finalize(lastBell);
  }

  /** 11. 'medal_earned': prestigious Grand Tour Gold Medal ribbon fanfare */
  function playMedalEarned(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.35, 3, 0.34);

    // Shimmering metallic medal clink
    addBellStrikeToVoice(ac, voice, now, 0.28, 1.33, 0.18);

    // Crystalline glockenspiel ascending flourish (G5 - B5 - D6 - G6)
    const glock = [79, 83, 86, 91];
    for (let i = 0; i < glock.length; i++) {
      const t = now + 0.04 + i * 0.068;
      const f = midiToFreq(glock[i]);
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);
      const p = createPanNode(ac, -0.35 + (i / (glock.length - 1)) * 0.70, voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(t);
      osc.stop(t + 0.50);
    }

    // Proud French-horn confirmation triad
    const horn = addBrassStabToVoice(ac, voice, [67, 71, 74, 79], now + 0.26, 0.72, 0.19, 0, 3100);
    voice.finalize(horn);
  }

  /** 12. 'enemy_telegraph': crisp rider-relative directional telegraph tailored per enemy kind */
  function playEnemyTelegraph(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    kind: EnemyKind | undefined,
    pan: number
  ): void {
    const k: EnemyKind = kind ?? 'cat';
    const prevT = lastEnemyTelegraphByKind[k] ?? -10;
    if (now - prevT < 0.20) return;
    lastEnemyTelegraphByKind[k] = now;

    const voice = allocateSfxVoice(ac, dest, now, 0.34, 2, 0.20);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    let lastOsc: OscillatorNode;
    if (k === 'scooter') {
      // Vintage Italian Vespa double-toot ("beep-beep!")
      const toots = [0, 0.115];
      let osc!: OscillatorNode;
      for (const dt of toots) {
        const t = now + dt;
        osc = ac.createOscillator();
        const osc2 = ac.createOscillator();
        osc.type = 'sawtooth';
        osc2.type = 'triangle';
        osc.frequency.setValueAtTime(554, t);
        osc2.frequency.setValueAtTime(698, t);
        const bp = ac.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1180, t);
        bp.Q.setValueAtTime(2.4, t);
        const env = ac.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.16, t + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.088);
        osc.connect(bp);
        osc2.connect(bp);
        bp.connect(env);
        env.connect(pNode);
        voice.addSource(osc);
        voice.addSource(osc2);
        voice.addNode(bp);
        voice.addNode(env);
        osc.start(t);
        osc2.start(t);
        osc.stop(t + 0.095);
        osc2.stop(t + 0.095);
      }
      lastOsc = osc;
    } else if (k === 'dog') {
      // Playful corgi double-yap ("arf-arf!")
      const barks = [0, 0.11];
      let osc!: OscillatorNode;
      for (let i = 0; i < barks.length; i++) {
        const t = now + barks[i];
        osc = ac.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(340 + i * 35, t);
        osc.frequency.exponentialRampToValueAtTime(520 + i * 35, t + 0.032);
        osc.frequency.exponentialRampToValueAtTime(220, t + 0.082);
        const bp = ac.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(840, t);
        bp.Q.setValueAtTime(3.2, t);
        const env = ac.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.20, t + 0.01);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.088);
        osc.connect(bp);
        bp.connect(env);
        env.connect(pNode);
        voice.addSource(osc);
        voice.addNode(bp);
        voice.addNode(env);
        osc.start(t);
        osc.stop(t + 0.095);
      }
      lastOsc = osc;
    } else if (k === 'gull') {
      // Coastal gull dive squawk
      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1180, now);
      osc.frequency.exponentialRampToValueAtTime(1840, now + 0.09);
      osc.frequency.exponentialRampToValueAtTime(1020, now + 0.24);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1700, now);
      bp.Q.setValueAtTime(3.6, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.14, now + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
      osc.connect(bp);
      bp.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(bp);
      voice.addNode(env);
      osc.start(now);
      osc.stop(now + 0.27);
      lastOsc = osc;
    } else if (k === 'cheese') {
      // Heavy rolling Gouda wheel rumble-thud
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(135, now);
      osc.frequency.exponentialRampToValueAtTime(72, now + 0.19);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.20, now + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.21);
      osc.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(env);
      osc.start(now);
      osc.stop(now + 0.23);
      lastOsc = osc;
    } else {
      // Street cat alert meow-chirp
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(910, now + 0.08);
      osc.frequency.exponentialRampToValueAtTime(540, now + 0.21);
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1320, now);
      bp.Q.setValueAtTime(3.2, now);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.17, now + 0.02);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(bp);
      bp.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(bp);
      voice.addNode(env);
      osc.start(now);
      osc.stop(now + 0.24);
      lastOsc = osc;
    }

    voice.finalize(lastOsc);
  }

  // ===========================================================================
  // 14 NEW RIBBIT RIDE 9.5 GAMEPLAY KINESTHETIC SFX (OPUS + ASTRA)
  // ===========================================================================

  /** 1. 'high_line': soaring airy harp/glockenspiel arpeggio */
  function playHighLine(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const notes = [
      chord[1] + 12,
      chord[2] + 12,
      chord[0] + 12,
      chord[3] + 12,
      chord[1] + 24,
      chord[2] + 24
    ];
    const voice = allocateSfxVoice(ac, dest, now, 1.05, 3, 0.30);

    addAerialWhooshToVoice(
      ac,
      voice,
      now,
      0.50,
      0.14,
      clamp(pan - 0.30, -0.75, 0.75),
      clamp(pan + 0.30, -0.75, 0.75)
    );

    const nyquistSafe = ac.sampleRate * 0.44;
    let latestSrc: AudioScheduledSourceNode | undefined;
    let latestStop = 0;

    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.042;
      const spreadPan = clamp(pan * 0.4 + (-0.42 + (i / (notes.length - 1)) * 0.84), -0.75, 0.75);
      const harpSrc = addPluckToVoice(ac, voice, 'nylon', notes[i], t, 0.17, spreadPan, 0.54);
      const harpStop = t + 0.55;
      if (harpStop > latestStop) {
        latestStop = harpStop;
        latestSrc = harpSrc;
      }

      const f = midiToFreq(notes[i]);
      const glock = ac.createOscillator();
      glock.type = 'sine';
      glock.frequency.setValueAtTime(Math.min(nyquistSafe, f), t);
      const gEnv = ac.createGain();
      gEnv.gain.setValueAtTime(0.0001, t);
      gEnv.gain.linearRampToValueAtTime(0.16, t + 0.004);
      gEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);

      const p = createPanNode(ac, spreadPan, voice.bus);
      glock.connect(gEnv);
      gEnv.connect(p);
      voice.addSource(glock);
      voice.addNode(gEnv);
      if (p !== voice.bus) voice.addNode(p);
      glock.start(t);
      const gStop = t + 0.50;
      glock.stop(gStop);
      if (gStop > latestStop) {
        latestStop = gStop;
        latestSrc = glock;
      }

      if (f * 2.76 < nyquistSafe) {
        const bar = ac.createOscillator();
        bar.type = 'sine';
        bar.frequency.setValueAtTime(f * 2.76, t);
        const bEnv = ac.createGain();
        bEnv.gain.setValueAtTime(0.0001, t);
        bEnv.gain.linearRampToValueAtTime(0.045, t + 0.002);
        bEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
        bar.connect(bEnv);
        bEnv.connect(p);
        voice.addSource(bar);
        voice.addNode(bEnv);
        bar.start(t);
        bar.stop(t + 0.10);
      }
    }
    voice.finalize(latestSrc);
  }

  /** 2. 'perfect_landing': sparkling major-9th chime + crisp air whoosh */
  function playPerfectLanding(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.85, 3, 0.34);
    const nyquistSafe = ac.sampleRate * 0.44;

    // Crisp air whoosh
    addAerialWhooshToVoice(
      ac,
      voice,
      now,
      0.28,
      0.16,
      clamp(pan - 0.24, -0.75, 0.75),
      clamp(pan + 0.24, -0.75, 0.75)
    );

    // Clean tight wheel touchdown lock
    const lock = ac.createOscillator();
    lock.type = 'sine';
    lock.frequency.setValueAtTime(148, now);
    lock.frequency.exponentialRampToValueAtTime(62, now + 0.068);
    const lockEnv = ac.createGain();
    lockEnv.gain.setValueAtTime(0.0001, now);
    lockEnv.gain.linearRampToValueAtTime(0.20, now + 0.003);
    lockEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.082);
    lock.connect(lockEnv);
    lockEnv.connect(voice.bus);
    voice.addSource(lock);
    voice.addNode(lockEnv);
    lock.start(now);
    lock.stop(now + 0.09);

    // Sparkling major-9th chime in district's sunlit major tonic (root, M3, P5, M7, M9)
    const tonicMidi =
      activeMusicTheme === 'morning'
        ? 72
        : activeMusicTheme === 'carnival'
          ? 79
          : 77;
    const maj9Intervals = [0, 4, 7, 11, 14];
    let latestSrc: AudioScheduledSourceNode = lock;
    let latestStop = now + 0.09;

    for (let i = 0; i < maj9Intervals.length; i++) {
      const t = now + i * 0.030;
      const f = midiToFreq(tonicMidi + maj9Intervals[i]);
      const spreadPan = clamp(pan * 0.45 + (-0.36 + (i / (maj9Intervals.length - 1)) * 0.72), -0.75, 0.75);
      const p = createPanNode(ac, spreadPan, voice.bus);
      if (p !== voice.bus) voice.addNode(p);

      const osc1 = ac.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(Math.min(nyquistSafe, f), t);
      const env1 = ac.createGain();
      env1.gain.setValueAtTime(0.0001, t);
      env1.gain.linearRampToValueAtTime(0.185, t + 0.004);
      env1.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);
      osc1.connect(env1);
      env1.connect(p);
      voice.addSource(osc1);
      voice.addNode(env1);
      osc1.start(t);
      const stopT = t + 0.58;
      osc1.stop(stopT);
      if (stopT > latestStop) {
        latestStop = stopT;
        latestSrc = osc1;
      }

      if (f * 2.003 < nyquistSafe) {
        const osc2 = ac.createOscillator();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(f * 2.003, t);
        const env2 = ac.createGain();
        env2.gain.setValueAtTime(0.0001, t);
        env2.gain.linearRampToValueAtTime(0.062, t + 0.003);
        env2.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc2.connect(env2);
        env2.connect(p);
        voice.addSource(osc2);
        voice.addNode(env2);
        osc2.start(t);
        osc2.stop(t + 0.30);
      }
    }

    addPluckToVoice(ac, voice, 'uke', tonicMidi + 14, now + 0.06, 0.16, pan, 0.40);
    voice.finalize(latestSrc);
  }

  /** 3. 'perfect_pump': tight springy suspension compression thump + rising turbo chirp */
  function playPerfectPump(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.38, 3, 0.30);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);
    const suspMul = 1 + currentSuspensionTier * 0.05;

    // Tight springy suspension compression thump
    const thump = ac.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(178, now);
    thump.frequency.exponentialRampToValueAtTime(66, now + 0.052);
    thump.frequency.exponentialRampToValueAtTime(128, now + 0.115);
    const tEnv = ac.createGain();
    tEnv.gain.setValueAtTime(0.0001, now);
    tEnv.gain.linearRampToValueAtTime(0.32, now + 0.0035);
    tEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    thump.connect(tEnv);
    tEnv.connect(pNode);
    voice.addSource(thump);
    voice.addNode(tEnv);
    thump.start(now);
    thump.stop(now + 0.14);

    // Metallic suspension spring rebound pulse
    const spring = ac.createOscillator();
    spring.type = 'triangle';
    spring.frequency.setValueAtTime(420 * suspMul, now + 0.01);
    spring.frequency.exponentialRampToValueAtTime(860 * suspMul, now + 0.11);
    const sBp = ac.createBiquadFilter();
    sBp.type = 'bandpass';
    sBp.frequency.setValueAtTime(760 * suspMul, now + 0.01);
    sBp.Q.setValueAtTime(2.6, now + 0.01);
    const sEnv = ac.createGain();
    sEnv.gain.setValueAtTime(0.0001, now + 0.01);
    sEnv.gain.linearRampToValueAtTime(0.14, now + 0.018);
    sEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    spring.connect(sBp);
    sBp.connect(sEnv);
    sEnv.connect(pNode);
    voice.addSource(spring);
    voice.addNode(sBp);
    voice.addNode(sEnv);
    spring.start(now + 0.01);
    spring.stop(now + 0.145);

    // Rising turbo chirp
    const tChirp = now + 0.025;
    const chirp1 = ac.createOscillator();
    const chirp2 = ac.createOscillator();
    chirp1.type = 'triangle';
    chirp2.type = 'sine';
    chirp1.frequency.setValueAtTime(380 * suspMul, tChirp);
    chirp1.frequency.exponentialRampToValueAtTime(1260 * suspMul, tChirp + 0.19);
    chirp2.frequency.setValueAtTime(570 * suspMul, tChirp);
    chirp2.frequency.exponentialRampToValueAtTime(1890 * suspMul, tChirp + 0.19);

    const cEnv = ac.createGain();
    cEnv.gain.setValueAtTime(0.0001, tChirp);
    cEnv.gain.linearRampToValueAtTime(0.20, tChirp + 0.018);
    cEnv.gain.exponentialRampToValueAtTime(0.0001, tChirp + 0.24);

    chirp1.connect(cEnv);
    chirp2.connect(cEnv);
    cEnv.connect(pNode);
    voice.addSource(chirp1);
    voice.addSource(chirp2);
    voice.addNode(cEnv);
    chirp1.start(tChirp);
    chirp2.start(tChirp);
    chirp1.stop(tChirp + 0.26);
    chirp2.stop(tChirp + 0.26);

    if (noiseBuffer) {
      const air = ac.createBufferSource();
      air.buffer = noiseBuffer;
      air.loop = true;
      const aBp = ac.createBiquadFilter();
      aBp.type = 'bandpass';
      aBp.frequency.setValueAtTime(1550, tChirp);
      aBp.frequency.exponentialRampToValueAtTime(3850, tChirp + 0.15);
      aBp.Q.setValueAtTime(1.8, tChirp);
      const aEnv = ac.createGain();
      aEnv.gain.setValueAtTime(0.0001, tChirp);
      aEnv.gain.linearRampToValueAtTime(0.11, tChirp + 0.014);
      aEnv.gain.exponentialRampToValueAtTime(0.0001, tChirp + 0.17);
      air.connect(aBp);
      aBp.connect(aEnv);
      aEnv.connect(pNode);
      voice.addSource(air);
      voice.addNode(aBp);
      voice.addNode(aEnv);
      air.start(tChirp, sfxRand() * 1.4);
      air.stop(tChirp + 0.185);
    }

    voice.finalize(chirp1);
  }

  /** 4. 'pogo_bounce': springy wood/rubber bounce + pentatonic step up per ev.chain (1..5) */
  function playPogoBounce(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    chain: number | undefined,
    pan: number
  ): void {
    const clampedChain = clamp(Math.floor(chain ?? 1), 1, 5);
    const semi = POGO_PENTATONIC_SEMITONES[clampedChain - 1];
    const stepMul = Math.pow(2, semi / 12);
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 0.42, 3, 0.30 + (clampedChain - 1) * 0.02);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    // Hollow wooden crate/barrel knock
    const wood = ac.createOscillator();
    wood.type = 'triangle';
    wood.frequency.setValueAtTime(265 * stepMul, now);
    wood.frequency.exponentialRampToValueAtTime(128 * stepMul, now + 0.065);
    const wEnv = ac.createGain();
    wEnv.gain.setValueAtTime(0.0001, now);
    wEnv.gain.linearRampToValueAtTime(0.28, now + 0.003);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.078);
    wood.connect(wEnv);
    wEnv.connect(pNode);
    voice.addSource(wood);
    voice.addNode(wEnv);
    wood.start(now);
    wood.stop(now + 0.088);

    if (noiseBuffer) {
      const tap = ac.createBufferSource();
      tap.buffer = noiseBuffer;
      tap.loop = true;
      const tBp = ac.createBiquadFilter();
      tBp.type = 'bandpass';
      tBp.frequency.setValueAtTime(Math.min(nyquistSafe, 980 * stepMul), now);
      tBp.Q.setValueAtTime(2.6, now);
      const tEnv = ac.createGain();
      tEnv.gain.setValueAtTime(0.0001, now);
      tEnv.gain.linearRampToValueAtTime(0.16, now + 0.002);
      tEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);
      tap.connect(tBp);
      tBp.connect(tEnv);
      tEnv.connect(pNode);
      voice.addSource(tap);
      voice.addNode(tBp);
      voice.addNode(tEnv);
      tap.start(now, sfxRand() * 1.4);
      tap.stop(now + 0.044);
    }

    // Springy rubber tire boing scaled upward per pentatonic chain step
    const rubber = ac.createOscillator();
    rubber.type = 'triangle';
    rubber.frequency.setValueAtTime(192 * stepMul, now + 0.01);
    rubber.frequency.exponentialRampToValueAtTime(530 * stepMul, now + 0.12);
    rubber.frequency.exponentialRampToValueAtTime(365 * stepMul, now + 0.24);

    const boingLfo = ac.createOscillator();
    boingLfo.type = 'sine';
    boingLfo.frequency.setValueAtTime(24, now + 0.01);
    const lfoG = ac.createGain();
    lfoG.gain.setValueAtTime(28 * stepMul, now + 0.01);
    boingLfo.connect(lfoG);
    lfoG.connect(rubber.frequency);

    const rEnv = ac.createGain();
    rEnv.gain.setValueAtTime(0.0001, now + 0.01);
    rEnv.gain.linearRampToValueAtTime(0.24, now + 0.024);
    rEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
    rubber.connect(rEnv);
    rEnv.connect(pNode);
    voice.addSource(rubber);
    voice.addSource(boingLfo);
    voice.addNode(lfoG);
    voice.addNode(rEnv);
    rubber.start(now + 0.01);
    boingLfo.start(now + 0.01);
    rubber.stop(now + 0.28);
    boingLfo.stop(now + 0.28);

    // Crisp musical pentatonic marimba/chime pitch step (C5 -> D5 -> E5 -> G5 -> A5)
    const noteHz = midiToFreq(72 + semi);
    const chime = ac.createOscillator();
    chime.type = 'sine';
    chime.frequency.setValueAtTime(noteHz, now + 0.018);
    const cEnv = ac.createGain();
    cEnv.gain.setValueAtTime(0.0001, now + 0.018);
    cEnv.gain.linearRampToValueAtTime(0.22, now + 0.023);
    cEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
    chime.connect(cEnv);
    cEnv.connect(pNode);
    voice.addSource(chime);
    voice.addNode(cEnv);
    chime.start(now + 0.018);
    chime.stop(now + 0.36);

    if (clampedChain >= 3 && noteHz * 2 < nyquistSafe) {
      const oct = ac.createOscillator();
      oct.type = 'sine';
      oct.frequency.setValueAtTime(noteHz * 2, now + 0.032);
      const oEnv = ac.createGain();
      oEnv.gain.setValueAtTime(0.0001, now + 0.032);
      oEnv.gain.linearRampToValueAtTime(0.11 + (clampedChain - 3) * 0.025, now + 0.038);
      oEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      oct.connect(oEnv);
      oEnv.connect(pNode);
      voice.addSource(oct);
      voice.addNode(oEnv);
      oct.start(now + 0.032);
      oct.stop(now + 0.30);
    }

    voice.finalize(chime);
  }

  /** 5. 'perfect_bell': resonant clean octave brass chime + metallic parry ring */
  function playPerfectBell(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    pan: number,
    bellTier = 0
  ): void {
    duckMusicPriority(ac, now, 0.67, 0.20, 0.24, 3);
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 1.48, 4, 0.56);

    // Instant metallic parry impact clink + crisp high-Q parry ring partials
    const parryPartials: ReadonlyArray<{ hz: number; amp: number; dur: number; pOff: number }> = [
      { hz: 2840, amp: 0.22, dur: 0.42, pOff: -0.22 },
      { hz: 4270, amp: 0.16, dur: 0.32, pOff: 0.22 },
      { hz: 6190, amp: 0.10, dur: 0.20, pOff: 0 }
    ];
    for (let i = 0; i < parryPartials.length; i++) {
      const pr = parryPartials[i];
      if (pr.hz >= nyquistSafe) continue;
      const osc = ac.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(pr.hz, now);
      osc.frequency.exponentialRampToValueAtTime(pr.hz * 0.992, now + pr.dur);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(pr.amp, now + 0.0012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + pr.dur);
      const p = createPanNode(ac, clamp(pan + pr.pOff, -0.75, 0.75), voice.bus);
      osc.connect(env);
      env.connect(p);
      voice.addSource(osc);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      osc.start(now);
      osc.stop(now + pr.dur + 0.015);
    }

    if (noiseBuffer) {
      const clink = ac.createBufferSource();
      clink.buffer = noiseBuffer;
      clink.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(5400, now);
      bp.Q.setValueAtTime(3.2, now);
      const cEnv = ac.createGain();
      cEnv.gain.setValueAtTime(0.0001, now);
      cEnv.gain.linearRampToValueAtTime(0.22, now + 0.0015);
      cEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      clink.connect(bp);
      bp.connect(cEnv);
      cEnv.connect(voice.bus);
      voice.addSource(clink);
      voice.addNode(bp);
      voice.addNode(cEnv);
      clink.start(now, sfxRand() * 1.4);
      clink.stop(now + 0.040);
    }

    // Resonant clean octave brass chimes (C6 + C7 + sparkling C8, plus rich fifth at high Bell tiers)
    addBellStrikeToVoice(ac, voice, now, 0.36, 0.5, clamp(pan - 0.18, -0.75, 0.75));
    addBellStrikeToVoice(ac, voice, now + 0.006, 0.52, 1.0, clamp(pan + 0.06, -0.75, 0.75));
    const topOctave = addBellStrikeToVoice(ac, voice, now + 0.016, 0.28, 2.0, clamp(pan + 0.22, -0.75, 0.75));
    let longestOsc = topOctave;
    if (bellTier >= 2) {
      longestOsc = addBellStrikeToVoice(ac, voice, now + 0.024, 0.26, 1.4983, clamp(pan - 0.24, -0.75, 0.75));
    }

    // Authoritative brass parry stab
    addBrassStabToVoice(ac, voice, [72, 79, 84], now + 0.012, 0.28, 0.21, pan * 0.4, 3800);
    voice.finalize(longestOsc);
  }

  /** 6. 'slingshot': high-speed aerodynamic slipstream whoosh + bright brass stab */
  function playSlingshot(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.76, 3, 0.36);
    const pStart = clamp(pan, -0.75, 0.75);
    const pEnd = clamp(-pan * 0.65, -0.75, 0.75);

    let latestSrc: AudioScheduledSourceNode | undefined;
    let latestStop = 0;

    // High-speed aerodynamic slipstream jet whoosh
    if (noiseBuffer) {
      const jet = ac.createBufferSource();
      jet.buffer = noiseBuffer;
      jet.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(420, now);
      bp.frequency.exponentialRampToValueAtTime(4300, now + 0.18);
      bp.frequency.exponentialRampToValueAtTime(980, now + 0.54);
      bp.Q.setValueAtTime(1.5, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.28, now + 0.06);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);

      const p = createPanNode(ac, pStart, voice.bus);
      if ('pan' in p) {
        (p as StereoPannerNode).pan.setValueAtTime(pStart, now);
        (p as StereoPannerNode).pan.linearRampToValueAtTime(pEnd, now + 0.45);
      }
      jet.connect(bp);
      bp.connect(env);
      env.connect(p);
      voice.addSource(jet);
      voice.addNode(bp);
      voice.addNode(env);
      if (p !== voice.bus) voice.addNode(p);
      jet.start(now, sfxRand() * 1.4);
      const jetStop = now + 0.58;
      jet.stop(jetStop);
      latestSrc = jet;
      latestStop = jetStop;
    }

    // Aerodynamic slipstream pitch-whip swoop
    const whip = ac.createOscillator();
    whip.type = 'triangle';
    whip.frequency.setValueAtTime(280, now);
    whip.frequency.exponentialRampToValueAtTime(980, now + 0.14);
    whip.frequency.exponentialRampToValueAtTime(520, now + 0.28);
    const wEnv = ac.createGain();
    wEnv.gain.setValueAtTime(0.0001, now);
    wEnv.gain.linearRampToValueAtTime(0.18, now + 0.025);
    wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.30);
    whip.connect(wEnv);
    wEnv.connect(voice.bus);
    voice.addSource(whip);
    voice.addNode(wEnv);
    whip.start(now);
    whip.stop(now + 0.32);

    // Bright jubilant brass overtake stab
    const stabOsc = addBrassStabToVoice(
      ac,
      voice,
      [chord[1] + 12, chord[2] + 12, chord[0] + 12, chord[3] + 12],
      now + 0.045,
      0.42,
      0.24,
      pEnd * 0.4,
      3900
    );
    const stabStop = now + 0.045 + 0.44;
    if (stabStop > latestStop) {
      latestStop = stabStop;
      latestSrc = stabOsc;
    }

    voice.finalize(latestSrc ?? whip);
  }

  /** 7. 'hydroplane_skim': shimmering bandpass water-rooster-tail hiss + crisp chime */
  function playHydroplaneSkim(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.68, 3, 0.30);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    let latestSrc: AudioScheduledSourceNode | undefined;
    let latestStop = 0;

    if (noiseBuffer) {
      // Layer A: Rooster-tail mid water spray
      const spray = ac.createBufferSource();
      spray.buffer = noiseBuffer;
      spray.loop = true;
      const sBp = ac.createBiquadFilter();
      sBp.type = 'bandpass';
      sBp.frequency.setValueAtTime(1450, now);
      sBp.frequency.exponentialRampToValueAtTime(3650, now + 0.16);
      sBp.frequency.exponentialRampToValueAtTime(2050, now + 0.48);
      sBp.Q.setValueAtTime(1.3, now);
      const sEnv = ac.createGain();
      sEnv.gain.setValueAtTime(0.0001, now);
      sEnv.gain.linearRampToValueAtTime(0.24, now + 0.025);
      sEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.50);
      spray.connect(sBp);
      sBp.connect(sEnv);
      sEnv.connect(pNode);
      voice.addSource(spray);
      voice.addNode(sBp);
      voice.addNode(sEnv);
      spray.start(now, sfxRand() * 1.4);
      spray.stop(now + 0.52);

      // Layer B: Shimmering high-mist water sheen with rapid glistening modulation
      const mist = ac.createBufferSource();
      mist.buffer = noiseBuffer;
      mist.loop = true;
      const mBp = ac.createBiquadFilter();
      mBp.type = 'bandpass';
      mBp.frequency.setValueAtTime(5100, now);
      mBp.frequency.exponentialRampToValueAtTime(7400, now + 0.22);
      mBp.frequency.exponentialRampToValueAtTime(5200, now + 0.52);
      mBp.Q.setValueAtTime(2.0, now);

      const shimGain = ac.createGain();
      shimGain.gain.setValueAtTime(0.65, now);
      const shimLfo = ac.createOscillator();
      shimLfo.type = 'sine';
      shimLfo.frequency.setValueAtTime(18, now);
      const shimDepth = ac.createGain();
      shimDepth.gain.setValueAtTime(0.32, now);
      shimLfo.connect(shimDepth);
      shimDepth.connect(shimGain.gain);

      const mEnv = ac.createGain();
      mEnv.gain.setValueAtTime(0.0001, now);
      mEnv.gain.linearRampToValueAtTime(0.15, now + 0.03);
      mEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.54);

      mist.connect(mBp);
      mBp.connect(shimGain);
      shimGain.connect(mEnv);
      mEnv.connect(pNode);
      voice.addSource(mist);
      voice.addSource(shimLfo);
      voice.addNode(mBp);
      voice.addNode(shimGain);
      voice.addNode(shimDepth);
      voice.addNode(mEnv);
      mist.start(now, sfxRand() * 1.4);
      shimLfo.start(now);
      const mistStop = now + 0.56;
      mist.stop(mistStop);
      shimLfo.stop(mistStop);
      latestSrc = mist;
      latestStop = mistStop;
    }

    // Crisp shimmering water-chime triad
    const notes = [chord[2] + 12, chord[3] + 12, chord[1] + 24];
    for (let i = 0; i < notes.length; i++) {
      const t = now + 0.02 + i * 0.048;
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(midiToFreq(notes[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
      const cp = createPanNode(ac, clamp(pan + (i - 1) * 0.20, -0.75, 0.75), voice.bus);
      osc.connect(env);
      env.connect(cp);
      voice.addSource(osc);
      voice.addNode(env);
      if (cp !== voice.bus) voice.addNode(cp);
      osc.start(t);
      const stopT = t + 0.40;
      osc.stop(stopT);
      if (stopT > latestStop) {
        latestStop = stopT;
        latestSrc = osc;
      }
    }

    voice.finalize(latestSrc);
  }

  /** 8. 'firework_chain': rising-pitch carnival pop + sparkling crackle per ev.chain */
  function playFireworkChain(
    ac: BaseAudioContext,
    dest: AudioNode,
    now: number,
    chain: number | undefined,
    pan: number
  ): void {
    const clampedChain = clamp(Math.floor(chain ?? 1), 1, 6);
    const semiShift = (clampedChain - 1) * 2;
    const pitchMul = Math.pow(2, semiShift / 12);
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 0.72, 3, 0.32 + (clampedChain - 1) * 0.02);

    // Rising carnival whistle zip into pop
    const zip = ac.createOscillator();
    zip.type = 'sine';
    zip.frequency.setValueAtTime(Math.min(nyquistSafe, 520 * pitchMul), now);
    zip.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 1340 * pitchMul), now + 0.072);
    const zEnv = ac.createGain();
    zEnv.gain.setValueAtTime(0.0001, now);
    zEnv.gain.linearRampToValueAtTime(0.14, now + 0.012);
    zEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.082);
    const zPan = createPanNode(ac, pan, voice.bus);
    zip.connect(zEnv);
    zEnv.connect(zPan);
    voice.addSource(zip);
    voice.addNode(zEnv);
    if (zPan !== voice.bus) voice.addNode(zPan);
    zip.start(now);
    zip.stop(now + 0.092);

    // Festive mortar pop
    const tPop = now + 0.055;
    const pop = ac.createOscillator();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(Math.min(nyquistSafe, 265 * pitchMul), tPop);
    pop.frequency.exponentialRampToValueAtTime(74, tPop + 0.075);
    const popEnv = ac.createGain();
    popEnv.gain.setValueAtTime(0.0001, tPop);
    popEnv.gain.linearRampToValueAtTime(0.30, tPop + 0.003);
    popEnv.gain.exponentialRampToValueAtTime(0.0001, tPop + 0.095);
    pop.connect(popEnv);
    popEnv.connect(zPan);
    voice.addSource(pop);
    voice.addNode(popEnv);
    pop.start(tPop);
    pop.stop(tPop + 0.11);

    let latestSrc: AudioScheduledSourceNode = pop;
    let latestStop = tPop + 0.11;

    // Sparkling firework crackle shower (scales density & brilliance with ev.chain)
    const crackleCount = 4 + Math.min(3, clampedChain);
    for (let i = 0; i < crackleCount; i++) {
      const dt = 0.075 + i * 0.048 + sfxRand() * 0.025;
      const t = now + dt;
      const spreadPan = clamp(pan * 0.4 + (sfxRand() * 2 - 1) * 0.62, -0.75, 0.75);
      const cp = createPanNode(ac, spreadPan, voice.bus);
      if (cp !== voice.bus) voice.addNode(cp);

      if (noiseBuffer) {
        const crSrc = ac.createBufferSource();
        crSrc.buffer = noiseBuffer;
        crSrc.loop = true;
        const crBp = ac.createBiquadFilter();
        crBp.type = 'bandpass';
        crBp.frequency.setValueAtTime(Math.min(nyquistSafe, (4200 + sfxRand() * 3800) * Math.min(1.25, pitchMul)), t);
        crBp.Q.setValueAtTime(2.6, t);
        const crEnv = ac.createGain();
        crEnv.gain.setValueAtTime(0.0001, t);
        crEnv.gain.linearRampToValueAtTime(0.15 + sfxRand() * 0.06, t + 0.002);
        crEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
        crSrc.connect(crBp);
        crBp.connect(crEnv);
        crEnv.connect(cp);
        voice.addSource(crSrc);
        voice.addNode(crBp);
        voice.addNode(crEnv);
        crSrc.start(t, sfxRand() * 1.4);
        const crStop = t + 0.036;
        crSrc.stop(crStop);
        if (crStop > latestStop) {
          latestStop = crStop;
          latestSrc = crSrc;
        }
      }

      const starOsc = ac.createOscillator();
      starOsc.type = 'sine';
      const starMidi = 79 + semiShift + (i % 3) * 2 + (i >= 3 ? 5 : 0);
      starOsc.frequency.setValueAtTime(Math.min(nyquistSafe, midiToFreq(starMidi)), t);
      const sEnv = ac.createGain();
      sEnv.gain.setValueAtTime(0.0001, t);
      sEnv.gain.linearRampToValueAtTime(0.11, t + 0.003);
      sEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      starOsc.connect(sEnv);
      sEnv.connect(cp);
      voice.addSource(starOsc);
      voice.addNode(sEnv);
      starOsc.start(t);
      const starStop = t + 0.155;
      starOsc.stop(starStop);
      if (starStop > latestStop) {
        latestStop = starStop;
        latestSrc = starOsc;
      }
    }

    voice.finalize(latestSrc);
  }

  /** 9. 'croissant_line': warm bakery bell + golden chord arpeggio */
  function playCroissantLine(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.50, 3, 0.34);

    // Warm Parisian patisserie brass shop-door double bell
    addBellStrikeToVoice(ac, voice, now, 0.34, 0.749, clamp(pan - 0.16, -0.75, 0.75));
    const lastBell = addBellStrikeToVoice(ac, voice, now + 0.11, 0.28, 1.0, clamp(pan + 0.16, -0.75, 0.75));

    // Golden sunlit Cmaj9 chord arpeggio
    const goldenNotes = [60, 64, 67, 71, 74, 79];
    for (let i = 0; i < goldenNotes.length; i++) {
      const t = now + 0.04 + i * 0.046;
      const spreadPan = clamp(pan * 0.4 + (-0.36 + (i / (goldenNotes.length - 1)) * 0.72), -0.75, 0.75);
      addPluckToVoice(ac, voice, 'nylon', goldenNotes[i], t, 0.23, spreadPan, 0.72);

      const chime = ac.createOscillator();
      chime.type = 'triangle';
      chime.frequency.setValueAtTime(midiToFreq(goldenNotes[i] + 12), t);
      const cEnv = ac.createGain();
      cEnv.gain.setValueAtTime(0.0001, t);
      cEnv.gain.linearRampToValueAtTime(0.11, t + 0.008);
      cEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      const p = createPanNode(ac, spreadPan, voice.bus);
      chime.connect(cEnv);
      cEnv.connect(p);
      voice.addSource(chime);
      voice.addNode(cEnv);
      if (p !== voice.bus) voice.addNode(p);
      chime.start(t);
      chime.stop(t + 0.44);
    }

    voice.finalize(lastBell);
  }

  /** 10. 'overdrive_enter': electric harmonic swell */
  function playOverdriveEnter(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    duckMusicPriority(ac, now, 0.80, 0.10, 0.22, 2);
    const chord = getActiveChordMidis();
    const nyquistSafe = ac.sampleRate * 0.44;
    const voice = allocateSfxVoice(ac, dest, now, 1.18, 4, 0.38);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(480, now);
    lp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 5400), now + 0.40);
    lp.frequency.exponentialRampToValueAtTime(2400, now + 1.05);
    lp.Q.setValueAtTime(2.6, now);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.18);
    env.gain.setValueAtTime(0.22, now + 0.48);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 1.08);

    const shimmerGain = ac.createGain();
    shimmerGain.gain.setValueAtTime(0.84, now);
    const shimmerLfo = ac.createOscillator();
    shimmerLfo.type = 'sine';
    shimmerLfo.frequency.setValueAtTime(14, now);
    const shimmerDepth = ac.createGain();
    shimmerDepth.gain.setValueAtTime(0.14, now);
    shimmerLfo.connect(shimmerDepth);
    shimmerDepth.connect(shimmerGain.gain);

    lp.connect(shimmerGain);
    shimmerGain.connect(env);
    env.connect(voice.bus);
    voice.addSource(shimmerLfo);
    voice.addNode(shimmerDepth);
    voice.addNode(shimmerGain);
    voice.addNode(lp);
    voice.addNode(env);
    shimmerLfo.start(now);
    shimmerLfo.stop(now + 1.12);

    const stack = [chord[1], chord[2], chord[0], chord[3], chord[1] + 12, chord[3] + 12];
    let firstOsc!: OscillatorNode;
    for (let i = 0; i < stack.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i % 2 === 0 ? 'sawtooth' : 'triangle';
      const f = midiToFreq(stack[i]);
      osc.frequency.setValueAtTime(f * 0.96, now);
      osc.frequency.exponentialRampToValueAtTime(f * (1 + (i - 2.5) * 0.0014), now + 0.34);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 1.12);
      voice.addSource(osc);
      if (i === 0) firstOsc = osc;
    }

    if (noiseBuffer) {
      const arc = ac.createBufferSource();
      arc.buffer = noiseBuffer;
      arc.loop = true;
      const aBp = ac.createBiquadFilter();
      aBp.type = 'bandpass';
      aBp.frequency.setValueAtTime(1800, now);
      aBp.frequency.exponentialRampToValueAtTime(Math.min(nyquistSafe, 6400), now + 0.36);
      aBp.Q.setValueAtTime(2.2, now);
      const aEnv = ac.createGain();
      aEnv.gain.setValueAtTime(0.0001, now);
      aEnv.gain.linearRampToValueAtTime(0.15, now + 0.14);
      aEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.44);
      arc.connect(aBp);
      aBp.connect(aEnv);
      aEnv.connect(voice.bus);
      voice.addSource(arc);
      voice.addNode(aBp);
      voice.addNode(aEnv);
      arc.start(now, sfxRand() * 1.4);
      arc.stop(now + 0.46);
    }

    const apex = ac.createOscillator();
    apex.type = 'sine';
    apex.frequency.setValueAtTime(Math.min(nyquistSafe, midiToFreq(chord[1] + 24)), now + 0.22);
    const apEnv = ac.createGain();
    apEnv.gain.setValueAtTime(0.0001, now + 0.22);
    apEnv.gain.linearRampToValueAtTime(0.17, now + 0.24);
    apEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.92);
    apex.connect(apEnv);
    apEnv.connect(voice.bus);
    voice.addSource(apex);
    voice.addNode(apEnv);
    apex.start(now + 0.22);
    apex.stop(now + 0.94);

    voice.finalize(firstOsc);
  }

  /** 11. 'overdrive_exit': clean smooth harmonic decay */
  function playOverdriveExit(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.72, 2, 0.18);

    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(3200, now);
    lp.frequency.exponentialRampToValueAtTime(420, now + 0.62);
    lp.Q.setValueAtTime(1.0, now);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.15, now + 0.024);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.64);

    lp.connect(env);
    env.connect(voice.bus);
    voice.addNode(lp);
    voice.addNode(env);

    const notes = [chord[1] + 12, chord[2] + 12, chord[3] + 12];
    let firstOsc!: OscillatorNode;
    for (let i = 0; i < notes.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i === 0 ? 'triangle' : 'sine';
      const f = midiToFreq(notes[i]);
      osc.frequency.setValueAtTime(f, now);
      osc.frequency.exponentialRampToValueAtTime(f * 0.992, now + 0.62);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 0.66);
      voice.addSource(osc);
      if (i === 0) firstOsc = osc;
    }

    voice.finalize(firstOsc);
  }

  /** 12. 'contract_complete': cheerful French horn & harp confirmation motif */
  function playContractComplete(ac: BaseAudioContext, dest: AudioNode, now: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 1.15, 3, 0.34);

    // Cheerful warm French horn rising call (G4 -> C5 -> E5+G5)
    addBrassStabToVoice(ac, voice, [67], now, 0.13, 0.18, -0.14, 2150);
    addBrassStabToVoice(ac, voice, [72], now + 0.11, 0.13, 0.19, 0.12, 2350);
    const hornFinale = addBrassStabToVoice(ac, voice, [67, 72, 76, 79], now + 0.22, 0.56, 0.22, 0, 2700);
    let latestSrc: AudioScheduledSourceNode = hornFinale;
    let latestStop = now + 0.22 + 0.58;

    // Sparkling harp confirmation sweep
    const harpNotes = [72, 76, 79, 84, 88];
    for (let i = 0; i < harpNotes.length; i++) {
      const t = now + 0.18 + i * 0.042;
      const spread = -0.36 + (i / (harpNotes.length - 1)) * 0.72;
      const hSrc = addPluckToVoice(ac, voice, 'nylon', harpNotes[i], t, 0.20, spread, 0.62);
      const hStop = t + 0.63;
      if (hStop > latestStop) {
        latestStop = hStop;
        latestSrc = hSrc;
      }

      const shimmer = ac.createOscillator();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(midiToFreq(harpNotes[i]), t);
      const sEnv = ac.createGain();
      sEnv.gain.setValueAtTime(0.0001, t);
      sEnv.gain.linearRampToValueAtTime(0.11, t + 0.006);
      sEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      const p = createPanNode(ac, spread, voice.bus);
      shimmer.connect(sEnv);
      sEnv.connect(p);
      voice.addSource(shimmer);
      voice.addNode(sEnv);
      if (p !== voice.bus) voice.addNode(p);
      shimmer.start(t);
      shimmer.stop(t + 0.44);
    }

    voice.finalize(latestSrc);
  }

  /** 13. 'rest_choice': warm harp / French horn lane-reward confirmation motif */
  function playRestChoice(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const chord = getActiveChordMidis();
    const voice = allocateSfxVoice(ac, dest, now, 0.90, 3, 0.28);

    const horn = addBrassStabToVoice(ac, voice, [chord[1], chord[0]], now + 0.07, 0.46, 0.18, pan * 0.4, 2100);
    let latestSrc: AudioScheduledSourceNode = horn;
    let latestStop = now + 0.07 + 0.48;

    const harpNotes = [chord[1] + 12, chord[2] + 12, chord[0] + 12, chord[3] + 12];
    for (let i = 0; i < harpNotes.length; i++) {
      const t = now + i * 0.044;
      const spread = clamp(pan * 0.45 + (-0.28 + (i / (harpNotes.length - 1)) * 0.56), -0.75, 0.75);
      const hSrc = addPluckToVoice(ac, voice, 'nylon', harpNotes[i], t, 0.20, spread, 0.56);
      const hStop = t + 0.57;
      if (hStop > latestStop) {
        latestStop = hStop;
        latestSrc = hSrc;
      }
    }

    voice.finalize(latestSrc);
  }

  /** 14. 'boss_lock': crisp mechanical ratchet lock-on click (1180 -> 1580 Hz) */
  function playBossLock(ac: BaseAudioContext, dest: AudioNode, now: number, pan: number): void {
    const voice = allocateSfxVoice(ac, dest, now, 0.24, 4, 0.32);
    const pNode = createPanNode(ac, pan, voice.bus);
    if (pNode !== voice.bus) voice.addNode(pNode);

    const clicks: ReadonlyArray<{ dt: number; hz: number; dur: number; amp: number; square: boolean }> = [
      { dt: 0.0, hz: 1180, dur: 0.044, amp: 0.26, square: true },
      { dt: 0.052, hz: 1580, dur: 0.125, amp: 0.30, square: false }
    ];
    let latestOsc!: OscillatorNode;

    for (let i = 0; i < clicks.length; i++) {
      const c = clicks[i];
      const t = now + c.dt;

      const osc = ac.createOscillator();
      osc.type = c.square ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(c.hz, t);

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(c.hz * 1.15, t);
      bp.Q.setValueAtTime(3.0, t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(c.amp, t + 0.0012);
      env.gain.exponentialRampToValueAtTime(0.0001, t + c.dur);

      osc.connect(bp);
      bp.connect(env);
      env.connect(pNode);
      voice.addSource(osc);
      voice.addNode(bp);
      voice.addNode(env);
      osc.start(t);
      osc.stop(t + c.dur + 0.015);
      latestOsc = osc;

      // Crisp clean sine pitch core at exact 1180 Hz -> 1580 Hz + metallic detent overtone
      const core = ac.createOscillator();
      core.type = 'sine';
      core.frequency.setValueAtTime(c.hz, t);
      const coreEnv = ac.createGain();
      coreEnv.gain.setValueAtTime(0.0001, t);
      coreEnv.gain.linearRampToValueAtTime(c.amp * 0.85, t + 0.0015);
      coreEnv.gain.exponentialRampToValueAtTime(0.0001, t + c.dur);
      core.connect(coreEnv);
      coreEnv.connect(pNode);
      voice.addSource(core);
      voice.addNode(coreEnv);
      core.start(t);
      core.stop(t + c.dur + 0.015);

      if (i === 1) {
        const ring = ac.createOscillator();
        ring.type = 'sine';
        ring.frequency.setValueAtTime(3160, t);
        const rEnv = ac.createGain();
        rEnv.gain.setValueAtTime(0.0001, t);
        rEnv.gain.linearRampToValueAtTime(0.14, t + 0.0015);
        rEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
        ring.connect(rEnv);
        rEnv.connect(pNode);
        voice.addSource(ring);
        voice.addNode(rEnv);
        ring.start(t);
        ring.stop(t + 0.095);
      }

      if (noiseBuffer) {
        const snap = ac.createBufferSource();
        snap.buffer = noiseBuffer;
        snap.loop = true;
        const sBp = ac.createBiquadFilter();
        sBp.type = 'bandpass';
        sBp.frequency.setValueAtTime(c.hz * 2.1, t);
        sBp.Q.setValueAtTime(3.5, t);
        const sEnv = ac.createGain();
        sEnv.gain.setValueAtTime(0.0001, t);
        sEnv.gain.linearRampToValueAtTime(0.16, t + 0.001);
        sEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.012);
        snap.connect(sBp);
        sBp.connect(sEnv);
        sEnv.connect(pNode);
        voice.addSource(snap);
        voice.addNode(sBp);
        voice.addNode(sEnv);
        snap.start(t, sfxRand() * 1.4);
        snap.stop(t + 0.018);
      }
    }

    voice.finalize(latestOsc);
  }

  // ===========================================================================
  // EVENT DISPATCH (STRICT MONOTONIC ev.id DEDUPLICATION + RIDER-RELATIVE PAN)
  // ===========================================================================
  function dispatchEvents(
    ac: BaseAudioContext,
    events: readonly GameEvent[],
    fallbackCombo: number,
    riderX: number,
    canPlayAudio: boolean
  ): void {
    if (events.length === 0) return;

    // If ev.id is omitted by a mock caller, guard against identical array redraws
    const hasIds = events[0]?.id !== undefined;
    if (!hasIds && events === lastEventsRef) return;
    lastEventsRef = events;

    const now = getNow(ac);
    let appleOffset = 0;
    let coinOffset = 0;
    let pigeonOffset = 0;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];

      // Strict monotonic event-ID deduplication so zero-time redraws NEVER re-fire sounds!
      if (ev.id !== undefined) {
        if (ev.id <= lastConsumedEventId) continue;
        lastConsumedEventId = ev.id;
      }

      if (!canPlayAudio || !sfxBus || muted) {
        if (ev.type === 'start' && unlocked && !paused && !pageHidden) {
          pendingStartFlourish = true;
        }
        continue;
      }

      // Rider-relative stereo pan: clamp(-(ev.x - snapshot.kinematics.x) / 3.4, -0.75, 0.75)
      const pan = relativePan(ev.x, riderX);

      switch (ev.type) {
        case 'start':
          queuedMusicTheme = null;
          transitionFillArmed = false;
          prevCarveTier = 0;
          activeMusicTheme = targetDistrictTheme;
          for (let tIdx = 0; tIdx < MUSIC_THEMES.length; tIdx++) {
            const id = MUSIC_THEMES[tIdx];
            const tr = tracks[id];
            tr.bar = 0;
            tr.step = 0;
            tr.bpm = computeTargetBpm(id);
            tr.nextStepTime = now + 0.22;
            tr.weight = id === activeMusicTheme ? 1 : 0;
          }
          playStartFlourish(ac, sfxBus, now);
          break;
        case 'stage_intro':
          playStageIntroCue(ac, sfxBus, now);
          break;
        case 'apple':
          playAppleChime(ac, sfxBus, now + appleOffset, ev.combo ?? fallbackCombo, pan);
          appleOffset += 0.032;
          break;
        case 'croissant':
          playCroissantFanfare(ac, sfxBus, now, Boolean(ev.healed), pan);
          break;
        case 'bell':
          playBrassBellDingDing(ac, sfxBus, now, currentBellTier);
          break;
        case 'wave':
          playFrogRibbit(ac, sfxBus, now);
          break;
        case 'jump':
          playJumpWhoosh(ac, sfxBus, now);
          break;
        case 'land':
          playLandThud(ac, sfxBus, now);
          break;
        case 'pigeon_flush':
          if (now + pigeonOffset - lastPigeonFlushTime >= 0.07 && pigeonOffset <= 0.12) {
            playPigeonFlush(ac, sfxBus, now + pigeonOffset, pan);
            lastPigeonFlushTime = now + pigeonOffset;
            pigeonOffset += 0.085;
          }
          break;
        case 'clean_hop':
          playCleanHopPing(ac, sfxBus, now, ev.combo ?? fallbackCombo);
          break;
        case 'near_miss':
          playNearMissZip(ac, sfxBus, now, ev.combo ?? fallbackCombo, pan, Boolean(ev.isRazor));
          break;
        case 'boost':
          playBoostSwell(ac, sfxBus, now, currentDrivetrainTier);
          break;
        case 'puddle_splash':
          playPuddleSplash(ac, sfxBus, now, pan);
          break;
        // Dedicated setpiece cues tuned to active chord (Opus P1-9)
        case 'ramp_launch':
          playRampLaunchCue(ac, sfxBus, now, pan);
          break;
        case 'spring_bounce':
          playSpringBounceCue(ac, sfxBus, now, pan);
          break;
        case 'speed_pad':
          playSpeedPadCue(ac, sfxBus, now, pan);
          break;
        case 'ring_through':
          playRingThroughChime(ac, sfxBus, now, pan);
          break;
        case 'bridge_ride':
          playBridgeRideCue(ac, sfxBus, now, pan);
          break;
        case 'hit':
          playHitBonk(ac, sfxBus, now);
          break;
        case 'gameover':
          playGameOverCadence(ac, sfxBus, now);
          break;
        case 'enemy_stun':
          playEnemyStun(ac, sfxBus, now, pan);
          break;
        case 'enemy_stomp':
          playEnemyStomp(ac, sfxBus, now, pan, ev.chain ?? 1);
          break;
        case 'boost_bash':
          playBoostBash(ac, sfxBus, now, pan, ev.chain ?? 1);
          break;
        case 'shield_break':
          playShieldBreak(ac, sfxBus, now);
          break;
        case 'double_hop':
          playDoubleHop(ac, sfxBus, now);
          break;
        case 'coin_pickup':
          playCoinPickup(ac, sfxBus, now + coinOffset, ev.combo ?? fallbackCombo, pan);
          coinOffset += 0.028;
          break;
        case 'boss_spawn':
          playBossSpawn(ac, sfxBus, now);
          break;
        case 'boss_hit':
          playBossHit(ac, sfxBus, now, pan);
          break;
        case 'boss_defeat':
          playBossDefeat(ac, sfxBus, now);
          break;
        case 'level_complete':
          playVictoryFanfare(ac, sfxBus, now);
          break;
        case 'upgrade_buy':
          playUpgradeBuy(ac, sfxBus, now);
          break;
        // 12 New v2 Procedural SFX
        case 'carve_snap':
          playCarveSnap(ac, sfxBus, now, pan, ev.tier);
          break;
        case 'trick_start':
          playTrickStart(ac, sfxBus, now, ev.trickKind, pan);
          break;
        case 'trick_land':
          playTrickLand(ac, sfxBus, now, ev.trickKind, pan);
          break;
        case 'trick_fail':
          playTrickFail(ac, sfxBus, now, pan);
          break;
        case 'flow_enter':
          playFlowEnter(ac, sfxBus, now);
          break;
        case 'flow_exit':
          playFlowExit(ac, sfxBus, now);
          break;
        case 'boss_telegraph':
          playBossTelegraph(ac, sfxBus, now, pan);
          break;
        case 'boss_vulnerable':
          playBossVulnerable(ac, sfxBus, now, pan);
          break;
        case 'boss_phase':
          playBossPhase(ac, sfxBus, now, ev.bossPhase);
          break;
        case 'boss_overtime':
          playBossOvertime(ac, sfxBus, now);
          break;
        case 'medal_earned':
          playMedalEarned(ac, sfxBus, now);
          break;
        case 'enemy_telegraph':
          playEnemyTelegraph(ac, sfxBus, now, ev.enemyKind, pan);
          break;
        // 14 New Ribbit Ride 9.5 Gameplay Kinesthetics
        case 'high_line':
          playHighLine(ac, sfxBus, now, pan);
          break;
        case 'perfect_landing':
          playPerfectLanding(ac, sfxBus, now, pan);
          break;
        case 'perfect_pump':
          playPerfectPump(ac, sfxBus, now, pan);
          break;
        case 'pogo_bounce':
          playPogoBounce(ac, sfxBus, now, ev.chain, pan);
          break;
        case 'perfect_bell':
          playPerfectBell(ac, sfxBus, now, pan, currentBellTier);
          break;
        case 'slingshot':
          playSlingshot(ac, sfxBus, now, pan);
          break;
        case 'hydroplane_skim':
          playHydroplaneSkim(ac, sfxBus, now, pan);
          break;
        case 'firework_chain':
          playFireworkChain(ac, sfxBus, now, ev.chain, pan);
          break;
        case 'croissant_line':
          playCroissantLine(ac, sfxBus, now, pan);
          break;
        case 'overdrive_enter':
          playOverdriveEnter(ac, sfxBus, now);
          break;
        case 'overdrive_exit':
          playOverdriveExit(ac, sfxBus, now);
          break;
        case 'contract_complete':
          playContractComplete(ac, sfxBus, now);
          break;
        case 'rest_choice':
          playRestChoice(ac, sfxBus, now, pan);
          break;
        case 'boss_lock':
          playBossLock(ac, sfxBus, now, pan);
          break;
        default: {
          const _exhaustive: never = ev;
          void _exhaustive;
          break;
        }
      }
    }
  }

  // ===========================================================================
  // SPATIALIZED ENEMY PROXIMITY POOLS WITH EXAGGERATED DOPPLER (OPUS P1-8)
  // ===========================================================================
  function updateEnemyProximityVoices(
    ac: BaseAudioContext,
    snapshot: GameSnapshot,
    now: number,
    riderVx: number,
    riderVz: number,
    safeDt: number
  ): void {
    const activePlay = currentPhase === 'playing' && !muted;
    const riderX = snapshot.kinematics.x;
    const riderZ = snapshot.kinematics.z;

    // 1) Pooled Scooter proximity voices (max 2 closest active/telegraph scooters within 34m)
    const SCOOTER_MAX_DIST = 34;
    const chosenScooters: Array<{ id: number; idx: number; dist: number }> = [];
    if (activePlay) {
      for (let i = 0; i < snapshot.enemies.length; i++) {
        const e = snapshot.enemies[i];
        if (e.kind !== 'scooter' || e.state === 'defeated' || e.state === 'stunned') continue;
        const dist = Math.hypot(e.x - riderX, e.z - riderZ);
        if (dist >= SCOOTER_MAX_DIST) continue;
        chosenScooters.push({ id: e.id, idx: i, dist });
      }
      chosenScooters.sort((a, b) => a.dist - b.dist);
    }

    const usedScooterIds = new Set<number>();
    const scooterSlotMap = new Array<number>(scooterPool.length).fill(-1);
    const limitScooters = Math.min(scooterPool.length, chosenScooters.length);

    // Keep existing entity->slot assignments stable first
    for (let s = 0; s < scooterPool.length; s++) {
      const existingId = scooterPool[s].entityId;
      for (let c = 0; c < limitScooters; c++) {
        if (chosenScooters[c].id === existingId) {
          scooterSlotMap[s] = chosenScooters[c].idx;
          usedScooterIds.add(existingId);
          break;
        }
      }
    }
    // Assign remaining close scooters to free slots
    for (let c = 0; c < limitScooters; c++) {
      if (usedScooterIds.has(chosenScooters[c].id)) continue;
      for (let s = 0; s < scooterPool.length; s++) {
        if (scooterSlotMap[s] === -1) {
          scooterSlotMap[s] = chosenScooters[c].idx;
          usedScooterIds.add(chosenScooters[c].id);
          break;
        }
      }
    }

    for (let s = 0; s < scooterPool.length; s++) {
      const v = scooterPool[s];
      const eIdx = scooterSlotMap[s];
      if (eIdx === -1) {
        v.entityId = -1;
        v.outGain.gain.setTargetAtTime(0.0001, now, 0.06);
        continue;
      }
      const e = snapshot.enemies[eIdx];
      v.entityId = e.id;
      const dx = e.x - riderX;
      const dz = e.z - riderZ;
      const dist = Math.max(0.5, Math.hypot(dx, dz));
      // Radial closing velocity: positive approaching, negative receding
      const relSpeed = -((e.vx - riderVx) * dx + (e.vz - riderVz) * dz) / dist;
      const doppler = clamp(1 + (relSpeed / 343) * 2, 0.72, 1.38);

      const atten = Math.pow(Math.max(0, 1 - dist / SCOOTER_MAX_DIST), 1.55) / (1 + dist * 0.11);
      const gain = Math.max(0.0001, 0.145 * atten);
      const lpFreq = clamp(3900 * Math.exp(-dist * 0.055), 520, 4000);
      const pan = relativePan(e.x, riderX);

      const baseHz = (68 + (e.seed % 7) * 2.2) * doppler;
      v.engineOsc.frequency.setTargetAtTime(baseHz, now, 0.035);
      v.harmOsc.frequency.setTargetAtTime(baseHz * 2.01, now, 0.035);
      v.puttLfo.frequency.setTargetAtTime(17.5 * doppler, now, 0.04);
      v.distLp.frequency.setTargetAtTime(lpFreq, now, 0.045);
      v.outGain.gain.setTargetAtTime(gain, now, 0.045);
      setPanValue(v.panner, pan, now, 0.03);
    }

    // 2) Pooled Dog proximity voices (max 2 closest active/telegraph dogs within 28m)
    const DOG_MAX_DIST = 28;
    const chosenDogs: Array<{ id: number; idx: number; dist: number }> = [];
    if (activePlay) {
      for (let i = 0; i < snapshot.enemies.length; i++) {
        const e = snapshot.enemies[i];
        if (e.kind !== 'dog' || e.state === 'defeated' || e.state === 'stunned') continue;
        const dist = Math.hypot(e.x - riderX, e.z - riderZ);
        if (dist >= DOG_MAX_DIST) continue;
        chosenDogs.push({ id: e.id, idx: i, dist });
      }
      chosenDogs.sort((a, b) => a.dist - b.dist);
    }

    const usedDogIds = new Set<number>();
    const dogSlotMap = new Array<number>(dogPool.length).fill(-1);
    const limitDogs = Math.min(dogPool.length, chosenDogs.length);

    for (let s = 0; s < dogPool.length; s++) {
      const existingId = dogPool[s].entityId;
      for (let c = 0; c < limitDogs; c++) {
        if (chosenDogs[c].id === existingId) {
          dogSlotMap[s] = chosenDogs[c].idx;
          usedDogIds.add(existingId);
          break;
        }
      }
    }
    for (let c = 0; c < limitDogs; c++) {
      if (usedDogIds.has(chosenDogs[c].id)) continue;
      for (let s = 0; s < dogPool.length; s++) {
        if (dogSlotMap[s] === -1) {
          dogSlotMap[s] = chosenDogs[c].idx;
          usedDogIds.add(chosenDogs[c].id);
          break;
        }
      }
    }

    for (let s = 0; s < dogPool.length; s++) {
      const v = dogPool[s];
      const eIdx = dogSlotMap[s];
      if (eIdx === -1) {
        v.entityId = -1;
        v.outGain.gain.setTargetAtTime(0.0001, now, 0.06);
        continue;
      }
      const e = snapshot.enemies[eIdx];
      v.entityId = e.id;
      const dx = e.x - riderX;
      const dz = e.z - riderZ;
      const dist = Math.max(0.5, Math.hypot(dx, dz));
      const relSpeed = -((e.vx - riderVx) * dx + (e.vz - riderVz) * dz) / dist;
      const doppler = clamp(1 + (relSpeed / 343) * 2, 0.72, 1.38);

      const atten = Math.pow(Math.max(0, 1 - dist / DOG_MAX_DIST), 1.5) / (1 + dist * 0.12);
      const gain = Math.max(0.0001, 0.135 * atten);
      const lpFreq = clamp(4100 * Math.exp(-dist * 0.06), 540, 4200);
      const pan = relativePan(e.x, riderX);

      v.growlOsc.frequency.setTargetAtTime(126 * doppler, now, 0.04);
      v.pantBp.frequency.setTargetAtTime(1220 * doppler, now, 0.04);
      v.pantLfo.frequency.setTargetAtTime(5.4 * doppler, now, 0.045);
      v.distLp.frequency.setTargetAtTime(lpFreq, now, 0.045);
      v.outGain.gain.setTargetAtTime(gain, now, 0.045);
      setPanValue(v.panner, pan, now, 0.03);
    }

    // 3) Baron Bullfrog Steam-Cart Express continuous pressurized steam chug
    if (bossVoice) {
      const boss = snapshot.boss;
      const bossVz = safeDt > 0.0005 && hasPrevKinematics ? (boss.z - prevBossZ) / safeDt : riderVz;
      prevBossZ = boss.z;

      if (activePlay && boss.active && !boss.defeated) {
        const dx = boss.x - riderX;
        const dz = boss.z - riderZ;
        const dist = Math.max(0.8, Math.hypot(dx, dz));
        const BOSS_MAX_DIST = 52;
        const relSpeed = -((boss.vx - riderVx) * dx + (bossVz - riderVz) * dz) / dist;
        const doppler = clamp(1 + (relSpeed / 343) * 2, 0.72, 1.38);

        const atten = Math.pow(Math.max(0, 1 - dist / BOSS_MAX_DIST), 1.35) / (1 + dist * 0.07);
        const gain = Math.max(0.0001, 0.175 * atten);
        const lpFreq = clamp(4400 * Math.exp(-dist * 0.038), 640, 4400);
        const pan = relativePan(boss.x, riderX);

        const chugRate = (3.9 + (boss.phase - 1) * 0.85 + (boss.overtime ? 0.65 : 0)) * doppler;
        const valveOpen = boss.aiState === 'vulnerable' ? 0.55 : boss.aiState === 'warning' ? 0.25 : 0.0001;

        bossVoice.boilerOsc.frequency.setTargetAtTime(58 * doppler, now, 0.04);
        bossVoice.steamBp.frequency.setTargetAtTime(1450 * doppler, now, 0.04);
        bossVoice.chugLfo.frequency.setTargetAtTime(chugRate, now, 0.05);
        bossVoice.valveGain.gain.setTargetAtTime(valveOpen, now, 0.05);
        bossVoice.distLp.frequency.setTargetAtTime(lpFreq, now, 0.05);
        bossVoice.outGain.gain.setTargetAtTime(gain, now, 0.05);
        setPanValue(bossVoice.panner, pan, now, 0.035);
      } else {
        bossVoice.outGain.gain.setTargetAtTime(0.0001, now, 0.08);
        bossVoice.valveGain.gain.setTargetAtTime(0.0001, now, 0.06);
      }
    }
    void ac;
  }

  // ===========================================================================
  // CONTEXT LIFECYCLE, AUTOPLAY, PAUSE & VISIBILITY HANDLING
  // ===========================================================================
  function applyMuteGain(): void {
    if (!ctx || !masterGain) return;
    const now = getNow(ctx);
    const target = muted ? 0 : 0.92;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setTargetAtTime(target, now, 0.015);
  }

  function syncSuspendState(): void {
    if (!ctx || !pauseGain || disposed) return;
    const shouldSuspend = paused || (!isOffline && pageHidden);

    if (suspendTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(suspendTimer);
      suspendTimer = null;
    }

    const now = getNow(ctx);
    if (shouldSuspend) {
      pauseGain.gain.cancelScheduledValues(now);
      pauseGain.gain.setTargetAtTime(0, now, 0.015);
      if (isLiveAudioContext(ctx) && ctx.state === 'running' && typeof window !== 'undefined') {
        const liveCtx = ctx;
        suspendTimer = window.setTimeout(() => {
          suspendTimer = null;
          if (ctx === liveCtx && !disposed && (paused || pageHidden) && liveCtx.state === 'running') {
            liveCtx.suspend().catch(() => {});
          }
        }, 55);
      }
    } else if (unlocked) {
      if (isLiveAudioContext(ctx) && ctx.state === 'suspended') {
        const liveCtx = ctx;
        liveCtx
          .resume()
          .then(() => {
            if (ctx === liveCtx && sfxBus && !disposed && !paused && !pageHidden) {
              const tNow = getNow(liveCtx);
              if (pendingStartFlourish && !muted && currentPhase === 'playing') {
                pendingStartFlourish = false;
                for (let tIdx = 0; tIdx < MUSIC_THEMES.length; tIdx++) {
                  const tr = tracks[MUSIC_THEMES[tIdx]];
                  tr.bar = 0;
                  tr.step = 0;
                  tr.nextStepTime = tNow + 0.22;
                }
                playStartFlourish(liveCtx, sfxBus, tNow);
              } else {
                for (let tIdx = 0; tIdx < MUSIC_THEMES.length; tIdx++) {
                  tracks[MUSIC_THEMES[tIdx]].nextStepTime = tNow + 0.06;
                }
              }
            }
          })
          .catch(() => {});
      }
      pauseGain.gain.cancelScheduledValues(now);
      pauseGain.gain.setTargetAtTime(1, now, 0.02);
    }
  }

  function initAudioGraph(providedCtx?: BaseAudioContext): boolean {
    if (ctx || disposed) return ctx !== null;

    let ac: BaseAudioContext;
    if (providedCtx) {
      ac = providedCtx;
      ownsCtx = false;
      isOffline = !isLiveAudioContext(ac);
    } else {
      const AudioCtx = getAudioContextCtor();
      if (!AudioCtx) return false;
      try {
        ac = new AudioCtx();
      } catch {
        return false;
      }
      ownsCtx = true;
      isOffline = false;
    }

    try {
      const startTime = ac.currentTime;

      // Master chain: Buses -> Compressor -> Soft Tanh Limiter -> PauseGain -> MasterGain -> Destination
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.004;
      comp.release.value = 0.14;

      const softLimiter = ac.createWaveShaper();
      softLimiter.curve = createSoftLimiterCurve();
      softLimiter.oversample = '2x';

      const pGain = ac.createGain();
      pGain.gain.value = paused || (!isOffline && pageHidden) ? 0 : 1;

      const mGain = ac.createGain();
      mGain.gain.value = muted ? 0 : 0.92;

      comp.connect(softLimiter);
      softLimiter.connect(pGain);
      pGain.connect(mGain);
      mGain.connect(ac.destination);

      // 4 Procedural District Convolver Reverbs (Opus P1-8)
      const revIn = ac.createGain();
      revIn.gain.value = 1.0;

      const revHp = ac.createBiquadFilter();
      revHp.type = 'highpass';
      revHp.frequency.value = 135;
      revHp.Q.value = 0.7;

      const revRet = ac.createGain();
      revRet.gain.value = 0.85;

      revHp.connect(revRet);
      revRet.connect(comp);

      if (typeof ac.createConvolver === 'function') {
        const initialRevTheme = targetDistrictTheme;
        for (let i = 0; i < MUSIC_THEMES.length; i++) {
          const id = MUSIC_THEMES[i];
          const isInitActive = id === initialRevTheme;
          const conv = ac.createConvolver();
          conv.normalize = false;
          conv.buffer = createDistrictReverbIR(ac, id);

          const wetG = ac.createGain();
          wetG.gain.value = isInitActive ? 1.0 : 0.0001;

          // Connect only the active district convolver initially; idle convolvers stay disconnected to save FFT CPU
          if (isInitActive) {
            revIn.connect(conv);
          }
          conv.connect(wetG);
          wetG.connect(revHp);

          reverbConvolvers[id] = conv;
          reverbWetGains[id] = wetG;
          reverbWeights[id] = isInitActive ? 1.0 : 0.0;
          reverbAppliedGains[id] = wetG.gain.value;
          reverbConnected[id] = isInitActive;
          reverbIdleSec[id] = isInitActive ? 0 : REVERB_SPECS[id].durationSec + 0.1;
        }
      }

      // Music sub-buses: 4 district tracks -> musicBus -> musicDuckGain -> workshopFilter -> comp + reverbSend
      const wFilter = ac.createBiquadFilter();
      wFilter.type = 'lowpass';
      wFilter.frequency.value = 6500;
      wFilter.Q.value = 0.65;
      wFilter.connect(comp);

      const mRevSend = ac.createGain();
      mRevSend.gain.value = 0.24;
      wFilter.connect(mRevSend);
      mRevSend.connect(revIn);

      const mDuck = ac.createGain();
      mDuck.gain.value = 1.0;
      mDuck.connect(wFilter);

      const mBus = ac.createGain();
      mBus.gain.value = 0.0001;
      mBus.connect(mDuck);

      for (let i = 0; i < MUSIC_THEMES.length; i++) {
        const id = MUSIC_THEMES[i];
        const tBus = ac.createGain();
        tBus.gain.value = id === activeMusicTheme ? 1.0 : 0.0001;
        tBus.connect(mBus);
        tracks[id].bus = tBus;
        tracks[id].weight = id === activeMusicTheme ? 1.0 : 0.0;
        tracks[id].appliedGain = tBus.gain.value;
        tracks[id].bpm = computeTargetBpm(id);
        tracks[id].nextStepTime = startTime + 0.08;
      }

      const rBus = ac.createGain();
      rBus.gain.value = 0.0001;
      rBus.connect(comp);

      const rRevSend = ac.createGain();
      rRevSend.gain.value = 0.08;
      rBus.connect(rRevSend);
      rRevSend.connect(revIn);

      const sBus = ac.createGain();
      sBus.gain.value = 0.88;
      sBus.connect(comp);

      const sRevSend = ac.createGain();
      sRevSend.gain.value = 0.20;
      sBus.connect(sRevSend);
      sRevSend.connect(revIn);

      // Shared deterministic stereo noise buffers
      const nBuf = createWhiteNoiseBuffer(ac, 2.4, 2026110);
      const pRainBuf = createPinkRainBuffer(ac, 3.2, 2026991);

      // Continuous cobblestone tire rumble bed
      const rSrc = ac.createBufferSource();
      rSrc.buffer = nBuf;
      rSrc.loop = true;

      const rFilter = ac.createBiquadFilter();
      rFilter.type = 'bandpass';
      rFilter.frequency.value = 125;
      rFilter.Q.value = 0.85;

      const rGain = ac.createGain();
      rGain.gain.value = 0.0001;

      rSrc.connect(rFilter);
      rFilter.connect(rGain);
      rGain.connect(rBus);
      rSrc.start(startTime);

      // Wet Tire Hiss: HP 2.8 kHz -> Peaking 5.5 kHz driven by cobbleWetness * speed^2
      const wtSrc = ac.createBufferSource();
      wtSrc.buffer = nBuf;
      wtSrc.loop = true;

      const wtHp = ac.createBiquadFilter();
      wtHp.type = 'highpass';
      wtHp.frequency.value = 2800;
      wtHp.Q.value = 0.75;

      const wtPeak = ac.createBiquadFilter();
      wtPeak.type = 'peaking';
      wtPeak.frequency.value = 5500;
      wtPeak.gain.value = 6.0;
      wtPeak.Q.value = 1.4;

      const wtGain = ac.createGain();
      wtGain.gain.value = 0.0001;

      wtSrc.connect(wtHp);
      wtHp.connect(wtPeak);
      wtPeak.connect(wtGain);
      wtGain.connect(rBus);
      wtSrc.start(startTime, 0.37);

      // Carve / Skid Tire Rasp (BP 900-1600 Hz noise + subtle tire squeal)
      const cPan = createPanNode(ac, 0, rBus);

      const cRaspSrc = ac.createBufferSource();
      cRaspSrc.buffer = nBuf;
      cRaspSrc.loop = true;

      const cRaspBp = ac.createBiquadFilter();
      cRaspBp.type = 'bandpass';
      cRaspBp.frequency.value = 1150;
      cRaspBp.Q.value = 2.0;

      const cRaspGain = ac.createGain();
      cRaspGain.gain.value = 0.0001;

      cRaspSrc.connect(cRaspBp);
      cRaspBp.connect(cRaspGain);
      cRaspGain.connect(cPan);
      cRaspSrc.start(startTime, 0.71);

      const cSq1 = ac.createOscillator();
      const cSq2 = ac.createOscillator();
      cSq1.type = 'sine';
      cSq2.type = 'triangle';
      cSq1.frequency.value = 1340;
      cSq2.frequency.value = 2015;

      const cSqBp = ac.createBiquadFilter();
      cSqBp.type = 'bandpass';
      cSqBp.frequency.value = 1480;
      cSqBp.Q.value = 3.4;

      const cSqGain = ac.createGain();
      cSqGain.gain.value = 0.0001;

      cSq1.connect(cSqBp);
      cSq2.connect(cSqBp);
      cSqBp.connect(cSqGain);
      cSqGain.connect(cPan);
      cSq1.start(startTime);
      cSq2.start(startTime);

      // Gentle breeze & speed wind bed
      const wSrc = ac.createBufferSource();
      wSrc.buffer = nBuf;
      wSrc.loop = true;

      const winFilter = ac.createBiquadFilter();
      winFilter.type = 'bandpass';
      winFilter.frequency.value = 540;
      winFilter.Q.value = 0.7;

      const winGain = ac.createGain();
      winGain.gain.value = 0.0001;

      wSrc.connect(winFilter);
      winFilter.connect(winGain);
      winGain.connect(comp);
      wSrc.start(startTime, 1.13);

      // Cozy Parisian rain drizzle bed
      const rnSrc = ac.createBufferSource();
      rnSrc.buffer = pRainBuf;
      rnSrc.loop = true;

      const rnBodyFilter = ac.createBiquadFilter();
      rnBodyFilter.type = 'bandpass';
      rnBodyFilter.frequency.value = 680;
      rnBodyFilter.Q.value = 0.55;

      const rnBodyGain = ac.createGain();
      rnBodyGain.gain.value = 0.72;

      const rnAirFilter = ac.createBiquadFilter();
      rnAirFilter.type = 'bandpass';
      rnAirFilter.frequency.value = 2850;
      rnAirFilter.Q.value = 0.65;

      const rnAirGain = ac.createGain();
      rnAirGain.gain.value = 0.34;

      const rnLfo = ac.createOscillator();
      rnLfo.type = 'sine';
      rnLfo.frequency.value = 0.18;
      const rnLfoDepth = ac.createGain();
      rnLfoDepth.gain.value = 140;
      rnLfo.connect(rnLfoDepth);
      rnLfoDepth.connect(rnBodyFilter.frequency);

      const rnMaster = ac.createGain();
      rnMaster.gain.value = 0.0001;

      rnSrc.connect(rnBodyFilter);
      rnBodyFilter.connect(rnBodyGain);
      rnBodyGain.connect(rnMaster);
      rnSrc.connect(rnAirFilter);
      rnAirFilter.connect(rnAirGain);
      rnAirGain.connect(rnMaster);
      rnMaster.connect(comp);
      rnSrc.start(startTime);
      rnLfo.start(startTime);

      // Finish-Line Cheering Crowd Loop: 5 formant-filtered noise bands + 3-6 Hz modulation
      const crSrc = ac.createBufferSource();
      crSrc.buffer = nBuf;
      crSrc.loop = true;

      const crBedGain = ac.createGain();
      crBedGain.gain.value = 0.0001;
      crBedGain.connect(comp);

      const crRevSend = ac.createGain();
      crRevSend.gain.value = 0.24;
      crBedGain.connect(crRevSend);
      crRevSend.connect(revIn);

      const crLfo1 = ac.createOscillator();
      const crLfo2 = ac.createOscillator();
      const crLfo3 = ac.createOscillator();
      crLfo1.type = 'sine';
      crLfo2.type = 'sine';
      crLfo3.type = 'sine';
      crLfo1.frequency.value = 3.4;
      crLfo2.frequency.value = 4.7;
      crLfo3.frequency.value = 5.8;
      const crowdLfos = [crLfo1, crLfo2, crLfo3];

      const formantSpecs: ReadonlyArray<{ freq: number; q: number; gain: number; pan: number; lfoIdx: number; modAmt: number }> = [
        { freq: 420, q: 3.2, gain: 0.34, pan: -0.52, lfoIdx: 0, modAmt: 0.12 },
        { freq: 780, q: 3.8, gain: 0.42, pan: 0.46, lfoIdx: 1, modAmt: 0.16 },
        { freq: 1320, q: 4.2, gain: 0.38, pan: -0.28, lfoIdx: 2, modAmt: 0.15 },
        { freq: 2150, q: 4.4, gain: 0.28, pan: 0.56, lfoIdx: 0, modAmt: 0.11 },
        { freq: 3250, q: 3.6, gain: 0.18, pan: 0.0, lfoIdx: 1, modAmt: 0.08 }
      ];

      for (let i = 0; i < formantSpecs.length; i++) {
        const fs = formantSpecs[i];
        const bp = ac.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = fs.freq;
        bp.Q.value = fs.q;

        const g = ac.createGain();
        g.gain.value = fs.gain;

        const modDepth = ac.createGain();
        modDepth.gain.value = fs.modAmt;
        crowdLfos[fs.lfoIdx].connect(modDepth);
        modDepth.connect(g.gain);
        crowdLfoDepths.push(modDepth);

        const panN = createPanNode(ac, fs.pan, crBedGain);
        crSrc.connect(bp);
        bp.connect(g);
        g.connect(panN);
        crowdBands.push({ filter: bp, gain: g, panner: panN });
      }

      crSrc.start(startTime, 0.23);
      crLfo1.start(startTime);
      crLfo2.start(startTime);
      crLfo3.start(startTime);

      // Pooled Spatial Enemy Proximity Voices (2 Scooters, 2 Dogs, 1 Boss Steam-Cart)
      for (let i = 0; i < 2; i++) {
        const engineOsc = ac.createOscillator();
        engineOsc.type = 'sawtooth';
        engineOsc.frequency.value = 70;

        const harmOsc = ac.createOscillator();
        harmOsc.type = 'triangle';
        harmOsc.frequency.value = 140;

        const harmGain = ac.createGain();
        harmGain.gain.value = 0.34;

        const toneFilter = ac.createBiquadFilter();
        toneFilter.type = 'bandpass';
        toneFilter.frequency.value = 410;
        toneFilter.Q.value = 1.25;

        const puttGain = ac.createGain();
        puttGain.gain.value = 0.62;

        const puttLfo = ac.createOscillator();
        puttLfo.type = 'sine';
        puttLfo.frequency.value = 17.5;

        const puttDepth = ac.createGain();
        puttDepth.gain.value = 0.35;
        puttLfo.connect(puttDepth);
        puttDepth.connect(puttGain.gain);

        const distLp = ac.createBiquadFilter();
        distLp.type = 'lowpass';
        distLp.frequency.value = 1800;

        const outGain = ac.createGain();
        outGain.gain.value = 0.0001;

        const panner = createPanNode(ac, 0, sBus);

        engineOsc.connect(toneFilter);
        harmOsc.connect(harmGain);
        harmGain.connect(toneFilter);
        toneFilter.connect(puttGain);
        puttGain.connect(distLp);
        distLp.connect(outGain);
        outGain.connect(panner);

        engineOsc.start(startTime);
        harmOsc.start(startTime);
        puttLfo.start(startTime);

        scooterPool.push({
          entityId: -1,
          engineOsc,
          harmOsc,
          harmGain,
          puttLfo,
          puttDepth,
          puttGain,
          toneFilter,
          distLp,
          outGain,
          panner
        });
      }

      for (let i = 0; i < 2; i++) {
        const growlOsc = ac.createOscillator();
        growlOsc.type = 'sawtooth';
        growlOsc.frequency.value = 126;

        const growlBp = ac.createBiquadFilter();
        growlBp.type = 'bandpass';
        growlBp.frequency.value = 340;
        growlBp.Q.value = 2.4;

        const growlGain = ac.createGain();
        growlGain.gain.value = 0.42;

        const pantSrc = ac.createBufferSource();
        pantSrc.buffer = nBuf;
        pantSrc.loop = true;

        const pantBp = ac.createBiquadFilter();
        pantBp.type = 'bandpass';
        pantBp.frequency.value = 1220;
        pantBp.Q.value = 2.6;

        const pantGain = ac.createGain();
        pantGain.gain.value = 0.50;

        const pantLfo = ac.createOscillator();
        pantLfo.type = 'sine';
        pantLfo.frequency.value = 5.4;

        const pantDepth = ac.createGain();
        pantDepth.gain.value = 0.46;
        pantLfo.connect(pantDepth);
        pantDepth.connect(pantGain.gain);

        const distLp = ac.createBiquadFilter();
        distLp.type = 'lowpass';
        distLp.frequency.value = 2000;

        const outGain = ac.createGain();
        outGain.gain.value = 0.0001;

        const panner = createPanNode(ac, 0, sBus);

        growlOsc.connect(growlBp);
        growlBp.connect(growlGain);
        growlGain.connect(distLp);

        pantSrc.connect(pantBp);
        pantBp.connect(pantGain);
        pantGain.connect(distLp);

        distLp.connect(outGain);
        outGain.connect(panner);

        growlOsc.start(startTime);
        pantSrc.start(startTime, 0.45 + i * 0.6);
        pantLfo.start(startTime);

        dogPool.push({
          entityId: -1,
          growlOsc,
          growlBp,
          growlGain,
          pantSrc,
          pantBp,
          pantLfo,
          pantDepth,
          pantGain,
          distLp,
          outGain,
          panner
        });
      }

      {
        const boilerOsc = ac.createOscillator();
        boilerOsc.type = 'sawtooth';
        boilerOsc.frequency.value = 58;

        const boilerLp = ac.createBiquadFilter();
        boilerLp.type = 'lowpass';
        boilerLp.frequency.value = 240;
        boilerLp.Q.value = 1.4;

        const boilerChugGain = ac.createGain();
        boilerChugGain.gain.value = 0.55;

        const steamSrc = ac.createBufferSource();
        steamSrc.buffer = nBuf;
        steamSrc.loop = true;

        const steamBp = ac.createBiquadFilter();
        steamBp.type = 'bandpass';
        steamBp.frequency.value = 1450;
        steamBp.Q.value = 1.3;

        const steamChugGain = ac.createGain();
        steamChugGain.gain.value = 0.45;

        const valveBp = ac.createBiquadFilter();
        valveBp.type = 'bandpass';
        valveBp.frequency.value = 3200;
        valveBp.Q.value = 2.8;

        const valveGain = ac.createGain();
        valveGain.gain.value = 0.0001;

        const chugLfo = ac.createOscillator();
        chugLfo.type = 'sine';
        chugLfo.frequency.value = 4.0;

        const boilerLfoDepth = ac.createGain();
        boilerLfoDepth.gain.value = 0.38;
        const steamLfoDepth = ac.createGain();
        steamLfoDepth.gain.value = 0.38;

        chugLfo.connect(boilerLfoDepth);
        boilerLfoDepth.connect(boilerChugGain.gain);
        chugLfo.connect(steamLfoDepth);
        steamLfoDepth.connect(steamChugGain.gain);

        const distLp = ac.createBiquadFilter();
        distLp.type = 'lowpass';
        distLp.frequency.value = 2400;

        const outGain = ac.createGain();
        outGain.gain.value = 0.0001;

        const panner = createPanNode(ac, 0, sBus);

        boilerOsc.connect(boilerLp);
        boilerLp.connect(boilerChugGain);
        boilerChugGain.connect(distLp);

        steamSrc.connect(steamBp);
        steamBp.connect(steamChugGain);
        steamChugGain.connect(distLp);

        steamSrc.connect(valveBp);
        valveBp.connect(valveGain);
        valveGain.connect(distLp);

        distLp.connect(outGain);
        outGain.connect(panner);

        boilerOsc.start(startTime);
        steamSrc.start(startTime, 0.89);
        chugLfo.start(startTime);

        bossVoice = {
          boilerOsc,
          boilerLp,
          boilerChugGain,
          steamSrc,
          steamBp,
          steamChugGain,
          valveBp,
          valveGain,
          chugLfo,
          boilerLfoDepth,
          steamLfoDepth,
          distLp,
          outGain,
          panner
        };
      }

      ctx = ac;
      compressor = comp;
      limiter = softLimiter;
      pauseGain = pGain;
      masterGain = mGain;
      musicBus = mBus;
      musicDuckGain = mDuck;
      workshopFilter = wFilter;
      roadBus = rBus;
      sfxBus = sBus;
      reverbInputBus = revIn;
      reverbReturnHp = revHp;
      reverbReturnGain = revRet;
      musicReverbSend = mRevSend;
      sfxReverbSend = sRevSend;
      roadReverbSend = rRevSend;
      crowdReverbSend = crRevSend;

      noiseBuffer = nBuf;
      pinkRainBuffer = pRainBuf;
      roadSource = rSrc;
      roadFilter = rFilter;
      roadRumbleGain = rGain;
      wetTireSource = wtSrc;
      wetTireHp = wtHp;
      wetTirePeak = wtPeak;
      wetTireGain = wtGain;
      carveRaspSource = cRaspSrc;
      carveRaspBp = cRaspBp;
      carveRaspGain = cRaspGain;
      carveSquealOsc1 = cSq1;
      carveSquealOsc2 = cSq2;
      carveSquealBp = cSqBp;
      carveSquealGain = cSqGain;
      carvePanNode = cPan;
      windSource = wSrc;
      windFilter = winFilter;
      windGain = winGain;
      rainSource = rnSrc;
      rainBodyFilter = rnBodyFilter;
      rainAirFilter = rnAirFilter;
      rainBodyGain = rnBodyGain;
      rainAirGain = rnAirGain;
      rainLfo = rnLfo;
      rainLfoDepth = rnLfoDepth;
      rainMasterGain = rnMaster;
      crowdSource = crSrc;
      crowdLfo1 = crLfo1;
      crowdLfo2 = crLfo2;
      crowdLfo3 = crLfo3;
      crowdBedGain = crBedGain;

      // Only bind browser timer & visibility listeners for live interactive browser contexts
      if (!isOffline && typeof window !== 'undefined' && schedulerTimer === null) {
        schedulerTimer = window.setInterval(() => {
          pumpScheduler();
        }, SCHEDULER_INTERVAL_MS);
      }

      return true;
    } catch {
      ctx = null;
      return false;
    }
  }

  function onVisibilityChange(): void {
    if (typeof document === 'undefined' || disposed || isOffline) return;
    pageHidden = document.hidden;
    syncSuspendState();
  }

  // If caller supplied a custom BaseAudioContext (e.g. OfflineAudioContext), initialize immediately!
  if (customCtx) {
    initAudioGraph(customCtx);
    if (isOffline) {
      unlocked = true;
    }
  }

  if (!isOffline && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }

  // ===========================================================================
  // PUBLIC API
  // ===========================================================================
  function unlock(): void {
    if (disposed) return;
    unlocked = true;
    if (!ctx) {
      if (!initAudioGraph()) return;
    }
    syncSuspendState();
  }

  function setMuted(nextMuted: boolean): void {
    muted = Boolean(nextMuted);
    applyMuteGain();
    if (!muted && ctx && isAudioRunning()) {
      const now = getNow(ctx);
      for (let i = 0; i < MUSIC_THEMES.length; i++) {
        tracks[MUSIC_THEMES[i]].nextStepTime = now + 0.06;
      }
    }
  }

  function isMuted(): boolean {
    return muted;
  }

  function toggleMute(): boolean {
    setMuted(!muted);
    return muted;
  }

  function setPaused(nextPaused: boolean): void {
    paused = Boolean(nextPaused);
    syncSuspendState();
  }

  function update(snapshot: GameSnapshot, dt: number): void {
    if (disposed) return;

    const safeDt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0.016;
    prevPhase = currentPhase;
    currentPhase = snapshot.phase;
    currentSpeed = Math.max(0, snapshot.stats.speed);
    currentBoostActive = Math.max(0, snapshot.stats.boostActive);
    currentCombo = Math.max(1, snapshot.stats.combo);
    currentFlowActive = Boolean(snapshot.stats.flowActive);
    currentOverdriveActive = Boolean(snapshot.stats.overdriveActive);
    currentBossActive = Boolean(snapshot.boss?.active && !snapshot.boss?.defeated);
    currentBossPhase = snapshot.boss?.phase ?? 1;
    currentBossOvertime = Boolean(snapshot.boss?.overtime);
    targetDistrictTheme = snapshot.activeTheme?.musicTheme ?? 'morning';
    currentRainStrength = clamp(snapshot.activeTheme?.rainStrength ?? 0, 0, 1);

    const upgLevels = snapshot.upgrades?.levels;
    if (upgLevels) {
      currentDrivetrainTier = clamp(Math.floor(upgLevels.drivetrain ?? 0), 0, 3);
      currentBellTier = clamp(Math.floor(upgLevels.bell ?? 0), 0, 3);
      currentSuspensionTier = clamp(Math.floor(upgLevels.suspension ?? 0), 0, 3);
    }

    // Queue district music transitions cleanly for the next bar boundary during gameplay
    if (targetDistrictTheme !== activeMusicTheme) {
      if (currentPhase === 'playing' && isAudioRunning()) {
        if (queuedMusicTheme !== targetDistrictTheme) {
          queuedMusicTheme = targetDistrictTheme;
        }
      } else {
        // Immediate switch in menus / stage select
        activeMusicTheme = targetDistrictTheme;
        queuedMusicTheme = null;
        transitionFillArmed = false;
      }
    } else {
      queuedMusicTheme = null;
      transitionFillArmed = false;
    }

    // Equal-power music bus crossfade around bar-quantized activeMusicTheme
    const musicFadeAlpha = 1 - Math.exp(-safeDt / 0.22);
    let musicWeightSum = 0;
    for (let i = 0; i < MUSIC_THEMES.length; i++) {
      const id = MUSIC_THEMES[i];
      const tr = tracks[id];
      const targetW = id === activeMusicTheme ? 1 : 0;
      tr.weight += (targetW - tr.weight) * musicFadeAlpha;
      if (tr.weight < 0.002 && targetW === 0) tr.weight = 0;
      musicWeightSum += tr.weight;
    }

    // Smooth per-district Convolver Reverb crossfade tracking activeTheme.musicTheme
    const revFadeAlpha = 1 - Math.exp(-safeDt / 0.35);
    let revWeightSum = 0;
    for (let i = 0; i < MUSIC_THEMES.length; i++) {
      const id = MUSIC_THEMES[i];
      const targetW = id === targetDistrictTheme ? 1 : 0;
      reverbWeights[id] += (targetW - reverbWeights[id]) * revFadeAlpha;
      if (reverbWeights[id] < 0.002 && targetW === 0) reverbWeights[id] = 0;
      revWeightSum += reverbWeights[id];
    }

    // Rider velocity & lateral acceleration for Doppler + Carve/Skid rasp
    const riderX = snapshot.kinematics.x;
    let riderVx = 0;
    if (hasPrevKinematics && safeDt > 0.0005) {
      riderVx = clamp((riderX - prevRiderX) / safeDt, -12, 12);
      const instLatAccel = Math.abs(riderVx - prevRiderVx) / safeDt;
      smoothLatAccel += (clamp(instLatAccel, 0, 28) - smoothLatAccel) * (1 - Math.exp(-safeDt * 12));
    } else {
      smoothLatAccel *= 0.85;
    }
    prevRiderX = riderX;
    prevRiderVx = riderVx;
    const riderVz = currentSpeed * Math.cos(snapshot.kinematics.yaw);

    if (
      !canUseAudio() ||
      !ctx ||
      !musicBus ||
      !workshopFilter ||
      !roadBus ||
      !roadFilter ||
      !roadRumbleGain ||
      !wetTireGain ||
      !wetTirePeak ||
      !carveRaspBp ||
      !carveRaspGain ||
      !carveSquealGain ||
      !carvePanNode ||
      !windFilter ||
      !windGain ||
      !rainMasterGain ||
      !crowdBedGain
    ) {
      // Still consume event IDs when audio isn't unlocked yet so zero-time redraws or delayed unlocks never burst old events
      if (snapshot.events.length > 0 && ctx) {
        dispatchEvents(ctx, snapshot.events, snapshot.stats.combo, riderX, false);
      }
      prevCarveTier = currentPhase === 'playing' ? clamp(Math.floor(snapshot.stats.carveTier ?? 0), 0, 3) : 0;
      hasPrevKinematics = true;
      return;
    }

    const now = getNow(ctx);
    const isRunning = isAudioRunning();

    // 1) Apply equal-power crossfade gains across the 4 district music buses
    const invMusicSum = musicWeightSum > 1e-4 ? 1 / musicWeightSum : 1;
    for (let i = 0; i < MUSIC_THEMES.length; i++) {
      const tr = tracks[MUSIC_THEMES[i]];
      if (!tr.bus) continue;
      const g = Math.max(0.0001, Math.sqrt(clamp(tr.weight * invMusicSum, 0, 1)));
      if (Math.abs(g - tr.appliedGain) > 0.002) {
        tr.bus.gain.setTargetAtTime(g, now, 0.05);
        tr.appliedGain = g;
      }
    }

    // 2) Apply equal-power crossfade gains across the 4 procedural district ConvolverNode reverbs,
    //    disconnecting revIn from idle convolvers once their impulse tail has elapsed and reconnecting smoothly before fade-up
    const invRevSum = revWeightSum > 1e-4 ? 1 / revWeightSum : 1;
    for (let i = 0; i < MUSIC_THEMES.length; i++) {
      const id = MUSIC_THEMES[i];
      const conv = reverbConvolvers[id];
      const wetG = reverbWetGains[id];
      if (!conv || !wetG) continue;

      const wantsActive = id === targetDistrictTheme || reverbWeights[id] > 0;
      const g = Math.max(0.0001, Math.sqrt(clamp(reverbWeights[id] * invRevSum, 0, 1)));

      if (wantsActive) {
        reverbIdleSec[id] = 0;
        if (!reverbConnected[id] && reverbInputBus) {
          // Ensure wet gain starts silent before reconnecting input so fade-in is click-free
          wetG.gain.cancelScheduledValues(now);
          wetG.gain.setValueAtTime(0.0001, now);
          reverbAppliedGains[id] = 0.0001;
          reverbInputBus.connect(conv);
          reverbConnected[id] = true;
        }
        if (Math.abs(g - reverbAppliedGains[id]) > 0.0005) {
          wetG.gain.setTargetAtTime(g, now, 0.08);
          reverbAppliedGains[id] = g;
        }
      } else {
        if (reverbAppliedGains[id] > 0.0002) {
          wetG.gain.setTargetAtTime(0.0001, now, 0.08);
          reverbAppliedGains[id] = 0.0001;
        }
        reverbIdleSec[id] += safeDt;
        if (
          reverbConnected[id] &&
          reverbInputBus &&
          reverbIdleSec[id] > REVERB_SPECS[id].durationSec &&
          (!isOffline || ctx.currentTime > 0)
        ) {
          try {
            reverbInputBus.disconnect(conv);
          } catch {
            // ignore if already disconnected
          }
          reverbConnected[id] = false;
        }
      }
    }

    // 3) Phase-tuned music level & Dynamic Flow Music Filter (Opus T2-1)
    //    Starts warm at 6.5 kHz (x1), opens smoothly 6.5 -> 11.5 kHz across x2..x5, snaps wide open to 18 kHz in Flow (x6..x8)!
    const targetMusicGain =
      currentPhase === 'playing'
        ? currentBossActive
          ? 0.54
          : currentOverdriveActive
            ? 0.55
            : currentFlowActive
              ? 0.52
              : currentBoostActive > 0
                ? 0.49
                : 0.44
        : currentPhase === 'victory'
          ? 0.28
          : currentPhase === 'title'
            ? 0.22
            : currentPhase === 'levels'
              ? 0.20
              : currentPhase === 'garage'
                ? 0.17
                : 0.0001;
    musicBus.gain.setTargetAtTime(targetMusicGain, now, currentPhase === 'gameover' ? 0.08 : 0.14);

    let targetCutoff: number;
    let cutoffTimeConst = 0.22;
    if (currentPhase === 'garage') {
      targetCutoff = 1650;
    } else if (currentPhase === 'levels') {
      targetCutoff = 2900;
    } else if (currentPhase === 'title') {
      targetCutoff = 4400;
    } else if (currentPhase === 'playing') {
      if (currentFlowActive || currentOverdriveActive || currentCombo >= 6) {
        targetCutoff = 18000;
        cutoffTimeConst = lastMusicFilterCutoff < 15000 ? 0.055 : 0.12;
      } else {
        // Warm 6.5 kHz at x1, opening smoothly across 6.5 -> 11.5 kHz over x2..x5
        const comboStep = clamp(Math.floor(currentCombo) - 1, 0, 4);
        targetCutoff = 6500 + comboStep * 1250;
        cutoffTimeConst = 0.16;
      }
    } else {
      targetCutoff = 18000;
    }
    const clampedCutoff = Math.min(ctx.sampleRate * 0.45, targetCutoff);
    workshopFilter.frequency.setTargetAtTime(clampedCutoff, now, cutoffTimeConst);
    lastMusicFilterCutoff = targetCutoff;

    // 3b) Tactile Carve Tier Mechanical Clicks (0->1: 440 Hz, 1->2: 587 Hz, 2->3: 784 Hz)
    const carveTier = currentPhase === 'playing' ? clamp(Math.floor(snapshot.stats.carveTier ?? 0), 0, 3) : 0;
    if (
      currentPhase === 'playing' &&
      carveTier > prevCarveTier &&
      isRunning &&
      !muted &&
      sfxBus
    ) {
      const leanPan = clamp(-snapshot.kinematics.roll * 0.7, -0.45, 0.45);
      playCarveTierClick(ctx, sfxBus, now, carveTier, leanPan);
    }
    prevCarveTier = carveTier;

    // 4) Victory phase transition fanfare (deduplicated with 'level_complete')
    if (isRunning && !muted && currentPhase === 'victory' && prevPhase !== 'victory' && sfxBus) {
      playVictoryFanfare(ctx, sfxBus, now);
    }

    // 5) Continuous cobblestone tire rumble + Wet Tire Hiss (HP 2.8kHz, peaking 5.5kHz) + Carve/Skid Rasp
    const airborne = snapshot.jumpY > 0.05;
    const roadSpeedFactor = clamp(currentSpeed / 12.2, 0, 1.25);
    const phaseRoadScale =
      currentPhase === 'playing'
        ? 1.0
        : currentPhase === 'title'
          ? 0.34
          : currentPhase === 'levels'
            ? 0.12
            : currentPhase === 'garage'
              ? 0.06
              : currentPhase === 'victory'
                ? 0.22
                : 0.0;
    const targetRoadGain = airborne ? 0.0001 : Math.max(0.0001, 0.17 * roadSpeedFactor * phaseRoadScale);
    const targetRoadBus = phaseRoadScale > 0 ? 1.0 : 0.0001;

    roadBus.gain.setTargetAtTime(targetRoadBus, now, 0.06);
    roadRumbleGain.gain.setTargetAtTime(targetRoadGain, now, airborne ? 0.02 : 0.045);
    roadFilter.frequency.setTargetAtTime(105 + roadSpeedFactor * 88, now, 0.08);

    // Wet Tire Hiss driven strictly by activeTheme.cobbleWetness * speed^2
    const cobbleWetness = clamp(snapshot.activeTheme?.cobbleWetness ?? 0, 0, 1);
    const speedSqNorm = clamp((currentSpeed * currentSpeed) / (14.5 * 14.5), 0, 1.4);
    const targetWetTireGain =
      !airborne && cobbleWetness > 0.01 && phaseRoadScale > 0
        ? Math.max(0.0001, 0.185 * cobbleWetness * speedSqNorm * phaseRoadScale)
        : 0.0001;
    wetTireGain.gain.setTargetAtTime(targetWetTireGain, now, airborne ? 0.02 : 0.05);
    wetTirePeak.frequency.setTargetAtTime(5200 + roadSpeedFactor * 600, now, 0.08);

    // Carve / Skid Tire Rasp (BP 900-1600 Hz + subtle squeal driven by lat accel / stats.carveCharge)
    const carveCharge = clamp(snapshot.stats.carveCharge ?? 0, 0, 1);
    const rollMag = Math.abs(snapshot.kinematics.roll);
    const accelDrive = clamp((smoothLatAccel - 2.2) / 11.0, 0, 1) * clamp(rollMag / 0.22, 0.2, 1);
    const carveIntensity =
      !airborne && currentPhase === 'playing' && currentSpeed > 2.5
        ? clamp(Math.max(carveCharge, accelDrive * 0.85), 0, 1)
        : 0;

    const targetRaspGain = carveIntensity > 0.04 ? Math.max(0.0001, 0.165 * carveIntensity) : 0.0001;
    const targetSquealGain =
      carveIntensity > 0.32
        ? Math.max(0.0001, 0.028 * ((carveIntensity - 0.32) / 0.68) * (1 - cobbleWetness * 0.45))
        : 0.0001;
    carveRaspBp.frequency.setTargetAtTime(900 + carveIntensity * 700, now, 0.04);
    carveRaspGain.gain.setTargetAtTime(targetRaspGain, now, 0.03);
    carveSquealGain.gain.setTargetAtTime(targetSquealGain, now, 0.04);
    setPanValue(carvePanNode, clamp(-snapshot.kinematics.roll * 0.7, -0.38, 0.38), now, 0.04);

    // 6) Breeze & high-speed wind bed
    const boostWind = currentBoostActive > 0 ? 0.055 : 0;
    const flowWind = currentFlowActive ? 0.020 : 0;
    const targetWindGain =
      currentPhase === 'playing'
        ? 0.014 + roadSpeedFactor * 0.026 + boostWind + flowWind
        : currentPhase === 'title'
          ? 0.014
          : currentPhase === 'victory'
            ? 0.012
            : 0.0001;
    windGain.gain.setTargetAtTime(targetWindGain, now, 0.09);
    windFilter.frequency.setTargetAtTime(480 + roadSpeedFactor * 420 + (currentBoostActive > 0 ? 520 : 0), now, 0.1);

    // 7) Rainy district filtered pink/white noise drizzle bed
    const rainPhaseScale =
      currentPhase === 'paused' || currentPhase === 'gameover'
        ? 0.0
        : currentPhase === 'garage'
          ? 0.55
          : 1.0;
    const targetRainGain =
      currentRainStrength > 0.005
        ? Math.max(0.0001, 0.16 * currentRainStrength * rainPhaseScale)
        : 0.0001;
    rainMasterGain.gain.setTargetAtTime(targetRainGain, now, 0.22);

    if (
      isRunning &&
      !muted &&
      sfxBus &&
      currentRainStrength > 0.25 &&
      rainPhaseScale > 0 &&
      now - lastRainDropTime > 0.16 + sfxRand() * 0.34
    ) {
      playRaindropBlip(ctx, sfxBus, now + 0.01, (sfxRand() * 2 - 1) * 0.72, 0.018 * currentRainStrength);
      lastRainDropTime = now;
    }

    // 8) Finish-Line Cheering Crowd Loop (swelling from 60m before finishArchZ, triumph burst on victory)
    if (crowdVictoryBoost > 0) {
      crowdVictoryBoost = Math.max(0, crowdVictoryBoost - safeDt * 0.22);
    }
    let crowdIntensity = 0;
    if (currentPhase === 'victory') {
      crowdIntensity = clamp(0.45 + crowdVictoryBoost * 0.55, 0, 1);
    } else if (currentPhase === 'playing' && snapshot.finishArchZ !== null) {
      const distToFinish = snapshot.finishArchZ - snapshot.kinematics.z;
      if (distToFinish <= 60 && distToFinish >= -25) {
        const approach = clamp(1 - Math.max(0, distToFinish) / 60, 0, 1);
        crowdIntensity = Math.pow(approach, 1.5);
      }
    }
    const targetCrowdGain = crowdIntensity > 0.01 ? Math.max(0.0001, 0.22 * crowdIntensity) : 0.0001;
    crowdBedGain.gain.setTargetAtTime(targetCrowdGain, now, currentPhase === 'victory' ? 0.08 : 0.18);

    if (isRunning && !muted && sfxBus && crowdIntensity > 0.10) {
      const minInterval = clamp(0.34 - crowdIntensity * 0.27, 0.065, 0.34);
      if (now - lastCrowdClapTime >= minInterval) {
        playCrowdHandClap(
          ctx,
          sfxBus,
          now + 0.005,
          (0.032 + crowdIntensity * 0.075) * (0.75 + crowdRand() * 0.5),
          (crowdRand() * 2 - 1) * 0.72
        );
        lastCrowdClapTime = now;
      }
    }

    // 9) Spatialized pooled proximity voices for nearby Scooters, Dogs & Baron Bullfrog Steam-Cart
    updateEnemyProximityVoices(ctx, snapshot, now, riderVx, riderVz, safeDt);

    // 10) Tactile bicycle chain freewheel click, cobblestone bumps & Brass Bike Rattle
    const crankAngle = snapshot.kinematics.crankAngle;
    const arcLength = snapshot.kinematics.arcLength;
    const crankDelta = crankAngle - lastCrankAngle;
    const arcDelta = arcLength - lastArcLength;

    if (crankDelta < -0.5 || crankDelta > 12) {
      prevCrankTickIdx = Math.floor((crankAngle / (Math.PI * 2)) * 12);
    }
    if (arcDelta < -0.5 || arcDelta > 12) {
      prevCobbleIdx = Math.floor(arcLength / 0.28);
    }
    lastCrankAngle = crankAngle;
    lastArcLength = arcLength;

    if (isRunning && !muted && !airborne && phaseRoadScale > 0.1 && currentSpeed > 0.4) {
      const crankTickIdx = Math.floor((crankAngle / (Math.PI * 2)) * 12);
      if (crankTickIdx !== prevCrankTickIdx && prevCrankTickIdx !== -1 && now - lastTickAudioTime >= 0.046) {
        const strokeMod = 0.75 + 0.25 * Math.abs(Math.sin(crankAngle));
        playChainTick(ctx, roadBus, now + 0.004, 0.024 * strokeMod * phaseRoadScale);
        lastTickAudioTime = now;
      }
      prevCrankTickIdx = crankTickIdx;

      const cobbleIdx = Math.floor(arcLength / 0.28);
      if (cobbleIdx !== prevCobbleIdx && prevCobbleIdx !== -1 && now - lastCobbleAudioTime >= 0.042) {
        const stoneVar = 0.72 + sfxRand() * 0.55;
        playCobbleBump(ctx, roadBus, now + 0.004, 0.030 * stoneVar * roadSpeedFactor * phaseRoadScale);
        // Periodic subtle metallic Brass Bike Rattle on heavier cobblestone bumps
        cobbleRattleCounter++;
        if (cobbleRattleCounter % 4 === 0 && currentSpeed > 4.2) {
          playBrassBikeRattle(ctx, roadBus, now + 0.006, 0.022 * roadSpeedFactor * phaseRoadScale, -0.10);
        }
        lastCobbleAudioTime = now;
      }
      prevCobbleIdx = cobbleIdx;
    }

    // 11) Dispatch event-driven SFX (strict monotonic ev.id dedup + rider-relative stereo panning)
    if (snapshot.events.length > 0) {
      dispatchEvents(ctx, snapshot.events, snapshot.stats.combo, riderX, isRunning);
    }

    // 12) Keep bar-quantized lookahead music scheduler fed smoothly on frame cadence
    if (isRunning && !muted) {
      pumpScheduler();
    }

    // Advance virtual clock when pre-scheduling into an OfflineAudioContext whose currentTime stays 0
    if (isOffline && ctx.currentTime <= offlineTime) {
      offlineTime += safeDt;
    }
    hasPrevKinematics = true;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;

    if (visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      visibilityBound = false;
    }
    if (suspendTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(suspendTimer);
      suspendTimer = null;
    }
    if (schedulerTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(schedulerTimer);
      schedulerTimer = null;
    }

    // Stop and disconnect every active managed SFX voice safely
    const sfxSnapshot = activeSfxVoices.slice();
    for (let i = 0; i < sfxSnapshot.length; i++) {
      try {
        sfxSnapshot[i].cleanup(true);
      } catch {
        // noop
      }
    }
    activeSfxVoices.length = 0;

    // Stop and disconnect every active scheduled music voice safely
    const pendingMusic = Array.from(activeMusicCleanups);
    for (let i = 0; i < pendingMusic.length; i++) {
      try {
        pendingMusic[i]();
      } catch {
        // noop
      }
    }
    activeMusicCleanups.clear();

    const continuousSources: Array<AudioScheduledSourceNode | null> = [
      roadSource,
      wetTireSource,
      carveRaspSource,
      carveSquealOsc1,
      carveSquealOsc2,
      windSource,
      rainSource,
      rainLfo,
      crowdSource,
      crowdLfo1,
      crowdLfo2,
      crowdLfo3
    ];
    for (let i = 0; i < scooterPool.length; i++) {
      continuousSources.push(scooterPool[i].engineOsc, scooterPool[i].harmOsc, scooterPool[i].puttLfo);
    }
    for (let i = 0; i < dogPool.length; i++) {
      continuousSources.push(dogPool[i].growlOsc, dogPool[i].pantSrc, dogPool[i].pantLfo);
    }
    if (bossVoice) {
      continuousSources.push(bossVoice.boilerOsc, bossVoice.steamSrc, bossVoice.chugLfo);
    }

    for (let i = 0; i < continuousSources.length; i++) {
      try {
        continuousSources[i]?.stop();
      } catch {
        // noop
      }
    }

    const nodes: Array<AudioNode | null> = [
      roadSource,
      roadFilter,
      roadRumbleGain,
      wetTireSource,
      wetTireHp,
      wetTirePeak,
      wetTireGain,
      carveRaspSource,
      carveRaspBp,
      carveRaspGain,
      carveSquealOsc1,
      carveSquealOsc2,
      carveSquealBp,
      carveSquealGain,
      carvePanNode,
      windSource,
      windFilter,
      windGain,
      rainSource,
      rainBodyFilter,
      rainBodyGain,
      rainAirFilter,
      rainAirGain,
      rainLfo,
      rainLfoDepth,
      rainMasterGain,
      crowdSource,
      crowdLfo1,
      crowdLfo2,
      crowdLfo3,
      crowdBedGain,
      crowdReverbSend,
      ...crowdLfoDepths,
      ...crowdBands.flatMap((b) => [b.filter, b.gain, b.panner]),
      ...scooterPool.flatMap((v) => [
        v.engineOsc,
        v.harmOsc,
        v.harmGain,
        v.puttLfo,
        v.puttDepth,
        v.puttGain,
        v.toneFilter,
        v.distLp,
        v.outGain,
        v.panner
      ]),
      ...dogPool.flatMap((v) => [
        v.growlOsc,
        v.growlBp,
        v.growlGain,
        v.pantSrc,
        v.pantBp,
        v.pantLfo,
        v.pantDepth,
        v.pantGain,
        v.distLp,
        v.outGain,
        v.panner
      ]),
      ...(bossVoice
        ? [
            bossVoice.boilerOsc,
            bossVoice.boilerLp,
            bossVoice.boilerChugGain,
            bossVoice.steamSrc,
            bossVoice.steamBp,
            bossVoice.steamChugGain,
            bossVoice.valveBp,
            bossVoice.valveGain,
            bossVoice.chugLfo,
            bossVoice.boilerLfoDepth,
            bossVoice.steamLfoDepth,
            bossVoice.distLp,
            bossVoice.outGain,
            bossVoice.panner
          ]
        : []),
      reverbConvolvers.morning,
      reverbConvolvers.sunset,
      reverbConvolvers.rainy,
      reverbConvolvers.carnival,
      reverbWetGains.morning,
      reverbWetGains.sunset,
      reverbWetGains.rainy,
      reverbWetGains.carnival,
      reverbInputBus,
      reverbReturnHp,
      reverbReturnGain,
      musicReverbSend,
      sfxReverbSend,
      roadReverbSend,
      tracks.morning.bus,
      tracks.sunset.bus,
      tracks.rainy.bus,
      tracks.carnival.bus,
      musicBus,
      musicDuckGain,
      workshopFilter,
      roadBus,
      sfxBus,
      compressor,
      limiter,
      pauseGain,
      masterGain
    ];
    for (let i = 0; i < nodes.length; i++) {
      try {
        nodes[i]?.disconnect();
      } catch {
        // noop
      }
    }

    pluckCache.clear();
    crowdLfoDepths.length = 0;
    crowdBands.length = 0;
    scooterPool.length = 0;
    dogPool.length = 0;
    bossVoice = null;

    for (let i = 0; i < MUSIC_THEMES.length; i++) {
      const id = MUSIC_THEMES[i];
      reverbConvolvers[id] = null;
      reverbWetGains[id] = null;
      reverbConnected[id] = false;
      reverbIdleSec[id] = 0;
      reverbAppliedGains[id] = 0.0001;
      tracks[id].bus = null;
    }

    noiseBuffer = null;
    pinkRainBuffer = null;
    roadSource = null;
    roadFilter = null;
    roadRumbleGain = null;
    wetTireSource = null;
    wetTireHp = null;
    wetTirePeak = null;
    wetTireGain = null;
    carveRaspSource = null;
    carveRaspBp = null;
    carveRaspGain = null;
    carveSquealOsc1 = null;
    carveSquealOsc2 = null;
    carveSquealBp = null;
    carveSquealGain = null;
    carvePanNode = null;
    windSource = null;
    windFilter = null;
    windGain = null;
    rainSource = null;
    rainBodyFilter = null;
    rainBodyGain = null;
    rainAirFilter = null;
    rainAirGain = null;
    rainLfo = null;
    rainLfoDepth = null;
    rainMasterGain = null;
    crowdSource = null;
    crowdLfo1 = null;
    crowdLfo2 = null;
    crowdLfo3 = null;
    crowdBedGain = null;
    crowdReverbSend = null;
    reverbInputBus = null;
    reverbReturnHp = null;
    reverbReturnGain = null;
    musicReverbSend = null;
    sfxReverbSend = null;
    roadReverbSend = null;
    musicBus = null;
    musicDuckGain = null;
    workshopFilter = null;
    roadBus = null;
    sfxBus = null;
    compressor = null;
    limiter = null;
    pauseGain = null;
    masterGain = null;

    if (ctx) {
      const closingCtx = ctx;
      ctx = null;
      if (ownsCtx && isLiveAudioContext(closingCtx)) {
        try {
          closingCtx.close().catch(() => {});
        } catch {
          // noop
        }
      }
    }
  }

  return {
    unlock,
    setMuted,
    isMuted,
    toggleMute,
    update,
    setPaused,
    dispose
  };
}
