import type { GameEvent, GamePhase, GameSnapshot } from './types.ts';

export interface GameAudio {
  unlock(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  toggleMute(): boolean;
  update(snapshot: GameSnapshot, dt: number): void;
  setPaused(paused: boolean): void;
  dispose(): void;
}

type ChordName = 'C' | 'G' | 'Am' | 'F' | 'Dm' | 'Em' | 'G7';

interface MelodyNote {
  step: number;
  midi: number;
  durSteps: number;
}

const CHORD_VOICINGS: Record<ChordName, readonly [number, number, number, number]> = {
  C: [67, 60, 64, 72],  // G4 C4 E4 C5
  G: [67, 62, 67, 71],  // G4 D4 G4 B4
  Am: [69, 60, 64, 69], // A4 C4 E4 A4
  F: [69, 60, 65, 69],  // A4 C4 F4 A4
  Dm: [69, 62, 65, 69], // A4 D4 F4 A4
  Em: [67, 64, 67, 71], // G4 E4 G4 B4
  G7: [67, 62, 65, 71]  // G4 D4 F4 B4
};

// 16-bar sunlit European cobblestone groove (A-A2-B-B2)
const PROGRESSION: readonly ChordName[] = [
  'C', 'G', 'Am', 'F',
  'C', 'G', 'F', 'G7',
  'F', 'C', 'Dm', 'G7',
  'Em', 'Am', 'Dm', 'G7'
];

// Upright bass [beat 1 root, beat 3 fifth, beat 4& walking pickup] per bar
const BASS_BARS: readonly (readonly [number, number, number])[] = [
  [48, 55, 45], // C -> G
  [43, 50, 43], // G -> Am
  [45, 52, 43], // Am -> F
  [41, 48, 47], // F -> C
  [48, 55, 45], // C -> G
  [43, 50, 43], // G -> F
  [41, 48, 41], // F -> G7
  [43, 50, 43], // G7 -> F
  [41, 48, 47], // F -> C
  [48, 55, 48], // C -> Dm
  [50, 45, 45], // Dm -> G7
  [43, 50, 50], // G7 -> Em
  [52, 47, 47], // Em -> Am
  [45, 52, 48], // Am -> Dm
  [50, 45, 45], // Dm -> G7
  [43, 50, 47]  // G7 -> C
];

// Classic sunny ukulele strum slots in 16th-note grid (0..15): D - D U - U D U
const STRUM_SLOTS: Readonly<Record<number, { dir: 1 | -1; accent: number }>> = {
  0: { dir: 1, accent: 0.96 },
  4: { dir: 1, accent: 0.78 },
  6: { dir: -1, accent: 0.62 },
  10: { dir: -1, accent: 0.68 },
  12: { dir: 1, accent: 0.84 },
  14: { dir: -1, accent: 0.58 }
};

// Gentle title-screen arpeggio string index order per 8th-note slot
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

// Cheerful 16-bar plucked ukulele melody in C/G major (borrowed from scripts/generate-audio.ts charm)
const MELODY_BARS: readonly (readonly MelodyNote[])[] = [
  // A1 (bars 0..3)
  [
    { step: 0, midi: 76, durSteps: 2 },
    { step: 2, midi: 79, durSteps: 2 },
    { step: 4, midi: 81, durSteps: 3 },
    { step: 7, midi: 79, durSteps: 3 },
    { step: 10, midi: 76, durSteps: 2 },
    { step: 12, midi: 72, durSteps: 4 }
  ],
  [
    { step: 0, midi: 74, durSteps: 2 },
    { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 4 },
    { step: 8, midi: 76, durSteps: 2 },
    { step: 10, midi: 74, durSteps: 2 },
    { step: 12, midi: 71, durSteps: 3 }
  ],
  [
    { step: 0, midi: 72, durSteps: 2 },
    { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 81, durSteps: 3 },
    { step: 7, midi: 79, durSteps: 3 },
    { step: 10, midi: 76, durSteps: 3 },
    { step: 14, midi: 74, durSteps: 2 }
  ],
  [
    { step: 0, midi: 77, durSteps: 3 },
    { step: 3, midi: 76, durSteps: 3 },
    { step: 6, midi: 72, durSteps: 2 },
    { step: 8, midi: 74, durSteps: 2 },
    { step: 10, midi: 76, durSteps: 2 },
    { step: 12, midi: 77, durSteps: 3 }
  ],
  // A2 (bars 4..7)
  [
    { step: 0, midi: 79, durSteps: 2 },
    { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 84, durSteps: 4 },
    { step: 8, midi: 81, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 },
    { step: 12, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 },
    { step: 2, midi: 83, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 },
    { step: 7, midi: 83, durSteps: 3 },
    { step: 10, midi: 79, durSteps: 3 },
    { step: 14, midi: 74, durSteps: 2 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 },
    { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 84, durSteps: 3 },
    { step: 7, midi: 81, durSteps: 3 },
    { step: 10, midi: 77, durSteps: 3 },
    { step: 13, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 74, durSteps: 2 },
    { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 4 },
    { step: 8, midi: 83, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 },
    { step: 12, midi: 74, durSteps: 3 }
  ],
  // B1 (bars 8..11)
  [
    { step: 0, midi: 81, durSteps: 3 },
    { step: 3, midi: 79, durSteps: 3 },
    { step: 6, midi: 77, durSteps: 3 },
    { step: 10, midi: 76, durSteps: 2 },
    { step: 12, midi: 77, durSteps: 3 }
  ],
  [
    { step: 0, midi: 79, durSteps: 3 },
    { step: 3, midi: 76, durSteps: 3 },
    { step: 6, midi: 72, durSteps: 3 },
    { step: 10, midi: 74, durSteps: 2 },
    { step: 12, midi: 76, durSteps: 3 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 },
    { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 },
    { step: 7, midi: 84, durSteps: 3 },
    { step: 10, midi: 81, durSteps: 3 },
    { step: 14, midi: 77, durSteps: 2 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 },
    { step: 2, midi: 81, durSteps: 2 },
    { step: 4, midi: 83, durSteps: 3 },
    { step: 7, midi: 84, durSteps: 3 },
    { step: 10, midi: 83, durSteps: 2 },
    { step: 12, midi: 79, durSteps: 3 }
  ],
  // B2 turnaround (bars 12..15)
  [
    { step: 0, midi: 79, durSteps: 2 },
    { step: 2, midi: 76, durSteps: 2 },
    { step: 4, midi: 79, durSteps: 2 },
    { step: 6, midi: 83, durSteps: 2 },
    { step: 8, midi: 84, durSteps: 3 },
    { step: 11, midi: 83, durSteps: 2 },
    { step: 14, midi: 79, durSteps: 2 }
  ],
  [
    { step: 0, midi: 81, durSteps: 3 },
    { step: 3, midi: 79, durSteps: 2 },
    { step: 6, midi: 76, durSteps: 2 },
    { step: 8, midi: 72, durSteps: 2 },
    { step: 10, midi: 76, durSteps: 2 },
    { step: 12, midi: 81, durSteps: 3 }
  ],
  [
    { step: 0, midi: 77, durSteps: 2 },
    { step: 2, midi: 74, durSteps: 2 },
    { step: 4, midi: 77, durSteps: 2 },
    { step: 6, midi: 81, durSteps: 2 },
    { step: 8, midi: 84, durSteps: 3 },
    { step: 11, midi: 81, durSteps: 2 },
    { step: 14, midi: 77, durSteps: 2 }
  ],
  [
    { step: 0, midi: 79, durSteps: 2 },
    { step: 2, midi: 83, durSteps: 2 },
    { step: 4, midi: 86, durSteps: 3 },
    { step: 7, midi: 83, durSteps: 2 },
    { step: 10, midi: 79, durSteps: 2 },
    { step: 12, midi: 83, durSteps: 2 },
    { step: 14, midi: 84, durSteps: 2 }
  ]
];

// C major pentatonic scale for ascending apple pickup chimes
const APPLE_PENTATONIC_MIDI: readonly number[] = [72, 74, 76, 79, 81, 84, 86, 88, 91];

// Brass bicycle bell inharmonic partials (from scripts/generate-audio.ts)
const BELL_MODES: readonly (readonly [number, number, number])[] = [
  [2093.0, 1.00, 1.35], // fundamental C7
  [2100.5, 0.58, 1.25], // subtle asymmetrical beating shimmer
  [4328.0, 0.40, 0.68], // bright brass overtone
  [6715.0, 0.20, 0.40], // sparkle overtone
  [9180.0, 0.10, 0.24]  // metallic top air
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Fast deterministic PRNG for procedural synthesis (noise buffers & Karplus-Strong excitation) */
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

function createWhiteNoiseBuffer(ctx: AudioContext, seconds: number, seed: number): AudioBuffer {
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

/**
 * Generate an authentic fractional-delay Karplus-Strong nylon-string pluck buffer.
 * Cached by MIDI note + timbre variant so runtime scheduling is ultra-lightweight.
 */
function createPluckBuffer(
  ctx: AudioContext,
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

  // Soft finger-pluck excitation: warm filtered noise + fundamental sine body
  const rand = mulberry32(seed);
  let prevNoise = 0;
  for (let i = 0; i < ringLen; i++) {
    const raw = rand() * 2 - 1;
    prevNoise = prevNoise * 0.64 + raw * 0.36;
    const fundamental = Math.sin((i / exactPeriod) * Math.PI * 2) * 0.44;
    ring[i] = prevNoise * 0.64 + fundamental;
  }

  // Subtle frequency-dependent string damping for realistic nylon warmth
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

    // Linear fractional-delay read for exact tuning even on high notes
    const delayed = ring[r0] * (1 - frac) + ring[r1] * frac;
    const delayedNext = ring[r1] * (1 - frac) + ring[r2] * frac;

    const filtered = (delayed * brightness + delayedNext * (1 - brightness)) * damping;
    ring[writeIdx] = filtered;
    writeIdx = (writeIdx + 1) % ringLen;

    // Gentle wooden body rounding lowpass
    lpOut = lpOut * warmthLP + filtered * (1 - warmthLP);

    const envIn = n < fadeInSamples ? n / fadeInSamples : 1;
    const envOut = n > len - fadeOutSamples ? Math.max(0, (len - n) / fadeOutSamples) : 1;
    const s = lpOut * envIn * envOut;
    out[n] = s;
    const absS = Math.abs(s);
    if (absS > peak) peak = absS;
  }

  // Normalize pluck headroom cleanly so every MIDI note has consistent musical dynamics
  if (peak > 1e-5) {
    const norm = 0.85 / peak;
    for (let i = 0; i < len; i++) {
      out[i] *= norm;
    }
  }

  return buffer;
}

export function createGameAudio(): GameAudio {
  let ctx: AudioContext | null = null;
  let disposed = false;
  let unlocked = false;
  let muted = false;
  let paused = false;
  let pageHidden = typeof document !== 'undefined' ? document.hidden : false;
  let suspendTimer: number | null = null;
  let schedulerTimer: number | null = null;
  let pendingStartFlourish = false;

  // Audio buses
  let masterGain: GainNode | null = null;
  let pauseGain: GainNode | null = null;
  let musicBus: GainNode | null = null;
  let musicDuckGain: GainNode | null = null;
  let roadBus: GainNode | null = null;
  let sfxBus: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let limiter: WaveShaperNode | null = null;

  // Continuous ambient/road synthesis nodes
  let noiseBuffer: AudioBuffer | null = null;
  let roadSource: AudioBufferSourceNode | null = null;
  let roadFilter: BiquadFilterNode | null = null;
  let roadRumbleGain: GainNode | null = null;
  let windSource: AudioBufferSourceNode | null = null;
  let windFilter: BiquadFilterNode | null = null;
  let windGain: GainNode | null = null;

  // Cached procedural Karplus-Strong buffers (ukulele + upright bass)
  const pluckCache = new Map<string, AudioBuffer>();

  // Dynamic groove scheduler state
  let currentPhase: GamePhase = 'title';
  let currentBpm = 112;
  let currentSpeed = 4.4;
  let currentBoostActive = 0;
  let nextStepTime = 0;
  let barIndex = 0;
  let stepInBar = 0;
  let loopCount = 0;

  // Continuous kinematic tick trackers (bicycle chain & cobblestone bumps)
  let prevCrankTickIdx = -1;
  let prevCobbleIdx = -1;
  let lastCrankAngle = 0;
  let lastArcLength = 0;
  let lastTickAudioTime = 0;
  let lastCobbleAudioTime = 0;
  let lastPigeonFlushTime = -10;
  let sfxRand = mulberry32(20260711);

  const LOOKAHEAD_SEC = 0.14;
  const SCHEDULER_INTERVAL_MS = 45;

  function canUseAudio(): boolean {
    return !disposed && ctx !== null && masterGain !== null && sfxBus !== null;
  }

  function createPanNode(ac: AudioContext, pan: number, dest: AudioNode): AudioNode {
    if (typeof ac.createStereoPanner === 'function') {
      const panner = ac.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      panner.connect(dest);
      return panner;
    }
    return dest;
  }

  function getCachedPluck(
    ac: AudioContext,
    kind: 'uke' | 'ukeSoft' | 'bass',
    midi: number
  ): AudioBuffer {
    const key = `${kind}:${midi}`;
    const existing = pluckCache.get(key);
    if (existing) return existing;

    // Keep cache bounded cleanly
    if (pluckCache.size > 96) {
      const oldestKey = pluckCache.keys().next().value;
      if (oldestKey !== undefined) pluckCache.delete(oldestKey);
    }

    const freq = midiToFreq(midi);
    let buf: AudioBuffer;
    if (kind === 'bass') {
      buf = createPluckBuffer(ac, freq, 0.88, 0.30, 0.9968, 0.52, 9100 + midi * 37);
    } else if (kind === 'ukeSoft') {
      buf = createPluckBuffer(ac, freq, 0.72, 0.45, 0.9952, 0.34, 5200 + midi * 29);
    } else {
      buf = createPluckBuffer(ac, freq, 0.78, 0.56, 0.9958, 0.26, 2100 + midi * 19);
    }
    pluckCache.set(key, buf);
    return buf;
  }

  function playPluck(
    ac: AudioContext,
    dest: AudioNode,
    kind: 'uke' | 'ukeSoft' | 'bass',
    midi: number,
    time: number,
    gain: number,
    pan: number,
    durationSec?: number
  ): void {
    const buf = getCachedPluck(ac, kind, midi);
    const src = ac.createBufferSource();
    src.buffer = buf;

    const env = ac.createGain();
    const peakGain = Math.max(0.0001, gain);
    env.gain.setValueAtTime(peakGain, time);
    const stopAt = durationSec ? time + Math.min(buf.duration, durationSec) : time + buf.duration;
    if (durationSec && durationSec < buf.duration - 0.03) {
      env.gain.setValueAtTime(peakGain, Math.max(time + 0.01, stopAt - 0.045));
      env.gain.exponentialRampToValueAtTime(0.0001, stopAt);
    }

    const outNode = createPanNode(ac, pan, dest);
    src.connect(env);
    env.connect(outNode);

    src.onended = () => {
      try {
        src.disconnect();
        env.disconnect();
        if (outNode !== dest) outNode.disconnect();
      } catch {
        // Ignore already-disconnected errors
      }
    };

    src.start(time);
    src.stop(stopAt + 0.01);
  }

  function playBrushShaker(ac: AudioContext, dest: AudioNode, time: number, accent: number): void {
    if (!noiseBuffer) return;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(6400 + accent * 1200, time);
    bp.Q.setValueAtTime(1.5, time);

    const env = ac.createGain();
    const peak = 0.045 * accent;
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(peak, time + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.062);

    const panNode = createPanNode(ac, 0.28, dest);
    src.connect(bp);
    bp.connect(env);
    env.connect(panNode);

    src.onended = () => {
      try {
        src.disconnect();
        bp.disconnect();
        env.disconnect();
        if (panNode !== dest) panNode.disconnect();
      } catch {
        // noop
      }
    };

    src.start(time, sfxRand() * 1.4);
    src.stop(time + 0.075);
  }

  function playWoodBodyTap(ac: AudioContext, dest: AudioNode, time: number, gain: number): void {
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(195, time);
    osc.frequency.exponentialRampToValueAtTime(118, time + 0.045);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(gain, time + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);

    const panNode = createPanNode(ac, -0.18, dest);
    osc.connect(env);
    env.connect(panNode);

    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
        if (panNode !== dest) panNode.disconnect();
      } catch {
        // noop
      }
    };

    osc.start(time);
    osc.stop(time + 0.065);
  }

  function duckMusicBriefly(ac: AudioContext, depth: number, holdSec: number, releaseSec: number): void {
    if (!musicDuckGain) return;
    const now = ac.currentTime;
    const g = musicDuckGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(Math.max(0.05, g.value), now);
    g.linearRampToValueAtTime(depth, now + 0.015);
    g.setValueAtTime(depth, now + 0.015 + holdSec);
    g.linearRampToValueAtTime(1.0, now + 0.015 + holdSec + releaseSec);
  }

  function scheduleGrooveStep(ac: AudioContext, time: number, bar: number, step: number): void {
    if (!musicBus) return;
    if (currentPhase !== 'playing' && currentPhase !== 'title') return;

    const chordName = PROGRESSION[bar % PROGRESSION.length];
    const chordNotes = CHORD_VOICINGS[chordName];
    const bassBar = BASS_BARS[bar % BASS_BARS.length];
    const sixteenthSec = 60 / currentBpm / 4;

    if (currentPhase === 'title') {
      // Cozy sunlit fingerpicked ukulele arpeggio + gentle bass root on beat 1
      const strIdx = TITLE_ARP_STRING[step];
      if (strIdx !== undefined) {
        const pan = -0.22 + strIdx * 0.14;
        const accent = step === 0 ? 0.24 : step === 8 ? 0.20 : 0.16;
        playPluck(ac, musicBus, 'ukeSoft', chordNotes[strIdx], time, accent, pan, 0.65);
      }
      if (step === 0) {
        playPluck(ac, musicBus, 'bass', bassBar[0], time, 0.22, 0, 0.85);
      } else if (step === 8) {
        playPluck(ac, musicBus, 'bass', bassBar[1], time, 0.15, 0, 0.7);
      }
      // Subtle occasional melody sparkle in title mode
      if (step === 0 || step === 4 || step === 12) {
        const barMel = MELODY_BARS[bar % MELODY_BARS.length];
        for (let i = 0; i < barMel.length; i++) {
          const note = barMel[i];
          if (note.step === step) {
            playPluck(
              ac,
              musicBus,
              'ukeSoft',
              note.midi,
              time,
              0.14,
              0.18,
              Math.max(0.42, note.durSteps * sixteenthSec * 1.15)
            );
            break;
          }
        }
      }
      return;
    }

    // === PLAYING PHASE: FULL SUNNY EUROPEAN COBBLESTONE GROOVE ===
    // 1) Acoustic ukulele chord strums (D - D U - U D U)
    const strum = STRUM_SLOTS[step];
    if (strum) {
      const stagger = strum.dir > 0 ? 0.0095 : 0.008;
      const timbre = strum.dir > 0 ? 'uke' : 'ukeSoft';
      const baseGain = 0.165 * strum.accent;
      for (let s = 0; s < 4; s++) {
        const strIdx = strum.dir > 0 ? s : 3 - s;
        const pan = -0.24 + strIdx * 0.15;
        playPluck(
          ac,
          musicBus,
          timbre,
          chordNotes[strIdx],
          time + s * stagger,
          baseGain,
          pan,
          0.52
        );
      }
    }

    // 2) Cheerful plucked ukulele melody singing above the chords
    const barMel = MELODY_BARS[bar % MELODY_BARS.length];
    for (let i = 0; i < barMel.length; i++) {
      const note = barMel[i];
      if (note.step === step) {
        const dur = Math.max(0.36, note.durSteps * sixteenthSec * 1.18);
        playPluck(ac, musicBus, 'uke', note.midi, time, 0.28, 0.15, dur);

        // Sparkling high harmony accent during Turbo Boost or alternate fast chorus!
        if (
          (currentBoostActive > 0 && (step === 0 || step === 4 || step === 8)) ||
          (loopCount % 2 === 1 && currentSpeed > 8.8 && step === 4)
        ) {
          playPluck(ac, musicBus, 'uke', note.midi + 12, time + 0.012, 0.10, -0.22, 0.34);
        }
        break;
      }
    }

    // 3) Bouncy upright walking bass (beat 1 root, beat 3 fifth, beat 4& walking pickup)
    if (step === 0) {
      playPluck(ac, musicBus, 'bass', bassBar[0], time, 0.32, 0, 0.78);
    } else if (step === 8) {
      playPluck(ac, musicBus, 'bass', bassBar[1], time, 0.26, 0, 0.68);
    } else if (step === 14) {
      playPluck(ac, musicBus, 'bass', bassBar[2], time, 0.21, 0, 0.36);
    }

    // 4) Light acoustic brush shaker + warm wooden ukulele body tap backbeat
    if (step % 2 === 0) {
      const isBackbeat = step === 4 || step === 12;
      const isOffEighth = step % 4 === 2;
      const shakerAccent = isBackbeat ? 1.1 : isOffEighth ? 0.82 : 0.56;
      const speedEnergy = clamp((currentSpeed - 5.2) / 7.5, 0.2, 1.0);
      playBrushShaker(ac, musicBus, time, shakerAccent * (0.65 + 0.35 * speedEnergy));
    }
    if (step === 4 || step === 12) {
      playWoodBodyTap(ac, musicBus, time, currentBoostActive > 0 ? 0.12 : 0.085);
    }
  }

  function pumpScheduler(): void {
    if (!canUseAudio() || !ctx) return;
    if (ctx.state !== 'running' || paused || pageHidden || muted) return;
    if (currentPhase !== 'playing' && currentPhase !== 'title') return;

    const now = ctx.currentTime;
    // Guard against tab-switch catch-up bursts
    if (nextStepTime < now - 0.15) {
      nextStepTime = now + 0.05;
    }

    let safety = 0;
    while (nextStepTime < now + LOOKAHEAD_SEC && safety < 16) {
      // Subtle cheerful acoustic swing on off-beat 16ths/8ths
      const sixteenthSec = 60 / currentBpm / 4;
      const swingOffset = stepInBar % 4 === 2 ? sixteenthSec * 0.11 : 0;
      scheduleGrooveStep(ctx, nextStepTime + swingOffset, barIndex, stepInBar);

      nextStepTime += sixteenthSec;
      stepInBar++;
      if (stepInBar >= 16) {
        stepInBar = 0;
        barIndex++;
        if (barIndex >= PROGRESSION.length) {
          barIndex = 0;
          loopCount++;
        }
      }
      safety++;
    }
  }

  // ===========================================================================
  // CONTINUOUS BICYCLE CHAIN & COBBLESTONE TACTILE TICKS
  // ===========================================================================
  function playChainTick(ac: AudioContext, dest: AudioNode, time: number, gain: number): void {
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(3150, time);
    osc2.frequency.setValueAtTime(5680, time);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(gain, time + 0.0012);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.011);

    const panNode = createPanNode(ac, 0.14, dest);
    osc1.connect(env);
    osc2.connect(env);
    env.connect(panNode);

    osc1.onended = () => {
      try {
        osc1.disconnect();
        osc2.disconnect();
        env.disconnect();
        if (panNode !== dest) panNode.disconnect();
      } catch {
        // noop
      }
    };

    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + 0.014);
    osc2.stop(time + 0.014);
  }

  function playCobbleBump(ac: AudioContext, dest: AudioNode, time: number, gain: number): void {
    const osc = ac.createOscillator();
    osc.type = 'sine';
    const baseFreq = 78 + sfxRand() * 48;
    osc.frequency.setValueAtTime(baseFreq, time);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.68, time + 0.022);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(gain, time + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.026);

    osc.connect(env);
    env.connect(dest);

    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // noop
      }
    };

    osc.start(time);
    osc.stop(time + 0.032);
  }

  // ===========================================================================
  // EVENT-DRIVEN PROCEDURAL SFX
  // ===========================================================================
  function playStartFlourish(ac: AudioContext, dest: AudioNode, now: number): void {
    // Bright cheerful Cmaj9 upward ukulele flourish!
    const notes = [60, 64, 67, 71, 74, 79];
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.028;
      const pan = -0.35 + (i / (notes.length - 1)) * 0.7;
      playPluck(ac, dest, 'uke', notes[i], t, 0.25 + i * 0.02, pan, 0.75);
    }
    // Gentle sunlit sparkle chime at apex
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(midiToFreq(91), now + 0.16);
    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now + 0.16);
    env.gain.linearRampToValueAtTime(0.11, now + 0.175);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
    osc.connect(env);
    env.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // noop
      }
    };
    osc.start(now + 0.16);
    osc.stop(now + 0.58);
  }

  function playAppleChime(ac: AudioContext, dest: AudioNode, time: number, combo: number, pan: number): void {
    const idx = clamp(Math.floor(combo) - 1, 0, APPLE_PENTATONIC_MIDI.length - 1);
    const midi = APPLE_PENTATONIC_MIDI[idx];
    const freq = midiToFreq(midi);

    const panNode = createPanNode(ac, pan, dest);

    // 1) Woody marimba mallet fundamental + 4th harmonic pop
    const osc1 = ac.createOscillator();
    const osc2 = ac.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 3.98, time);

    const env1 = ac.createGain();
    env1.gain.setValueAtTime(0.0001, time);
    env1.gain.linearRampToValueAtTime(0.28, time + 0.005);
    env1.gain.exponentialRampToValueAtTime(0.0001, time + 0.26);

    const env2 = ac.createGain();
    env2.gain.setValueAtTime(0.0001, time);
    env2.gain.linearRampToValueAtTime(0.085, time + 0.003);
    env2.gain.exponentialRampToValueAtTime(0.0001, time + 0.065);

    osc1.connect(env1);
    osc2.connect(env2);
    env1.connect(panNode);
    env2.connect(panNode);

    // 2) Crisp ukulele harmonic pluck + sparkling octave-up twinkle
    playPluck(ac, dest, 'uke', midi, time, 0.22, pan, 0.34);

    const twinkle = ac.createOscillator();
    twinkle.type = 'sine';
    twinkle.frequency.setValueAtTime(freq * 2, time + 0.032);
    const envT = ac.createGain();
    envT.gain.setValueAtTime(0.0001, time + 0.032);
    envT.gain.linearRampToValueAtTime(0.11, time + 0.04);
    envT.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
    twinkle.connect(envT);
    envT.connect(panNode);

    osc1.onended = () => {
      try {
        osc1.disconnect();
        osc2.disconnect();
        twinkle.disconnect();
        env1.disconnect();
        env2.disconnect();
        envT.disconnect();
        if (panNode !== dest) panNode.disconnect();
      } catch {
        // noop
      }
    };

    osc1.start(time);
    osc2.start(time);
    twinkle.start(time + 0.032);
    osc1.stop(time + 0.28);
    osc2.stop(time + 0.08);
    twinkle.stop(time + 0.26);
  }

  function playCroissantFanfare(ac: AudioContext, dest: AudioNode, now: number, healed: boolean, pan: number): void {
    // Warm golden Cmaj9 arpeggio fanfare!
    const notes = healed ? [72, 76, 79, 83, 86, 91] : [72, 76, 79, 83, 86];
    for (let i = 0; i < notes.length; i++) {
      const t = now + i * 0.052;
      const spreadPan = clamp(pan * 0.5 + (-0.32 + (i / (notes.length - 1)) * 0.64), -0.8, 0.8);
      playPluck(ac, dest, 'uke', notes[i], t, 0.26, spreadPan, 0.72);

      // Warm golden bell overtone layer
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToFreq(notes[i]), t);
      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.14, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      const p = createPanNode(ac, spreadPan, dest);
      osc.connect(env);
      env.connect(p);
      osc.onended = () => {
        try {
          osc.disconnect();
          env.disconnect();
          if (p !== dest) p.disconnect();
        } catch {
          // noop
        }
      };
      osc.start(t);
      osc.stop(t + 0.45);
    }
  }

  function playSingleBrassBellStrike(
    ac: AudioContext,
    dest: AudioNode,
    time: number,
    gain: number,
    pitchMul: number,
    pan: number
  ): void {
    const panNode = createPanNode(ac, pan, dest);
    const strikeGroupGain = ac.createGain();
    strikeGroupGain.gain.setValueAtTime(gain, time);
    strikeGroupGain.connect(panNode);

    let longestOsc: OscillatorNode | null = null;
    const createdNodes: AudioNode[] = [strikeGroupGain];
    if (panNode !== dest) createdNodes.push(panNode);

    for (let i = 0; i < BELL_MODES.length; i++) {
      const [freq, amp, dur] = BELL_MODES[i];
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * pitchMul, time);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(amp * 0.36, time + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      osc.connect(env);
      env.connect(strikeGroupGain);
      osc.start(time);
      osc.stop(time + dur + 0.02);

      createdNodes.push(osc, env);
      if (i === 0) longestOsc = osc;
    }

    // Crisp metallic brass striker tap in first 5ms
    const tap = ac.createOscillator();
    tap.type = 'sine';
    tap.frequency.setValueAtTime(5200 * pitchMul, time);
    const tapEnv = ac.createGain();
    tapEnv.gain.setValueAtTime(0.0001, time);
    tapEnv.gain.linearRampToValueAtTime(0.32, time + 0.0008);
    tapEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.006);
    tap.connect(tapEnv);
    tapEnv.connect(strikeGroupGain);
    tap.start(time);
    tap.stop(time + 0.009);
    createdNodes.push(tap, tapEnv);

    if (longestOsc) {
      longestOsc.onended = () => {
        for (let i = 0; i < createdNodes.length; i++) {
          try {
            createdNodes[i].disconnect();
          } catch {
            // noop
          }
        }
      };
    }
  }

  function playBrassBellDingDing(ac: AudioContext, dest: AudioNode, now: number): void {
    // Classic European brass bicycle bell "ding-ding!"
    playSingleBrassBellStrike(ac, dest, now, 0.56, 1.0, -0.16);
    playSingleBrassBellStrike(ac, dest, now + 0.165, 0.64, 1.008, -0.12);
  }

  function playFrogRibbit(ac: AudioContext, dest: AudioNode, now: number): void {
    // Charming dual-pulse tree-frog "rib-bit!" formant synth (from scripts/generate-audio.ts)
    const syllables = [
      { dt: 0.0, dur: 0.145, f0: 165, f1: 315, form1a: 520, form1b: 730, form2a: 1180, form2b: 1520, amp: 0.34 },
      { dt: 0.175, dur: 0.205, f0: 205, f1: 470, form1a: 640, form1b: 880, form2a: 1420, form2b: 1790, amp: 0.44 }
    ];

    for (const s of syllables) {
      const t0 = now + s.dt;
      const tEnd = t0 + s.dur;

      // Harmonics-rich glottal sawtooth excitation with upward chirp
      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(s.f0, t0);
      osc.frequency.exponentialRampToValueAtTime(s.f1, tEnd);

      // Characteristic ~55 Hz tree-frog pulsatile glottal trill amplitude modulation
      const trillGain = ac.createGain();
      trillGain.gain.setValueAtTime(0.58, t0);
      const lfo = ac.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(55, t0);
      const lfoDepth = ac.createGain();
      lfoDepth.gain.setValueAtTime(0.42, t0);
      lfo.connect(lfoDepth);
      lfoDepth.connect(trillGain.gain);

      // Parallel throat-sac vocal formant bandpass resonators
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
      env.connect(dest);

      osc.onended = () => {
        try {
          osc.disconnect();
          lfo.disconnect();
          lfoDepth.disconnect();
          trillGain.disconnect();
          f1.disconnect();
          f2.disconnect();
          g1.disconnect();
          g2.disconnect();
          env.disconnect();
        } catch {
          // noop
        }
      };

      osc.start(t0);
      lfo.start(t0);
      osc.stop(tEnd + 0.015);
      lfo.stop(tEnd + 0.015);
    }
  }

  function playJumpWhoosh(ac: AudioContext, dest: AudioNode, now: number): void {
    // 1) Springy upward bunny-hop pop
    const osc = ac.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(435, now + 0.135);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.155);

    osc.connect(env);
    env.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // noop
      }
    };
    osc.start(now);
    osc.stop(now + 0.17);

    // 2) Light airy upward whoosh
    if (noiseBuffer) {
      const nSrc = ac.createBufferSource();
      nSrc.buffer = noiseBuffer;
      nSrc.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(460, now);
      bp.frequency.exponentialRampToValueAtTime(1950, now + 0.14);
      bp.Q.setValueAtTime(1.6, now);

      const nEnv = ac.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.11, now + 0.03);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.155);

      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(dest);
      nSrc.onended = () => {
        try {
          nSrc.disconnect();
          bp.disconnect();
          nEnv.disconnect();
        } catch {
          // noop
        }
      };
      nSrc.start(now, sfxRand() * 1.5);
      nSrc.stop(now + 0.17);
    }
  }

  function playLandThud(ac: AudioContext, dest: AudioNode, now: number): void {
    // 1) Crisp rubber-tyre thud on cobblestones
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.095);

    const env = ac.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.30, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

    osc.connect(env);
    env.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // noop
      }
    };
    osc.start(now);
    osc.stop(now + 0.125);

    // 2) Short cobblestone grit contact crunch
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
      nEnv.connect(dest);
      nSrc.onended = () => {
        try {
          nSrc.disconnect();
          bp.disconnect();
          nEnv.disconnect();
        } catch {
          // noop
        }
      };
      nSrc.start(now, sfxRand() * 1.5);
      nSrc.stop(now + 0.08);
    }
  }

  function playPigeonFlush(ac: AudioContext, dest: AudioNode, startTime: number, panBias: number): void {
    if (!noiseBuffer) return;

    // 4 overlapping European plaza pigeons bursting upward with panning wing flutters!
    const birds = [
      { dt: 0.00, dur: 0.85, flapHz: 12.2, p0: -0.60, p1: 0.65, g: 0.24 },
      { dt: 0.07, dur: 0.80, flapHz: 13.4, p0: 0.55, p1: -0.68, g: 0.21 },
      { dt: 0.14, dur: 0.76, flapHz: 11.6, p0: -0.35, p1: 0.45, g: 0.18 },
      { dt: 0.22, dur: 0.72, flapHz: 12.9, p0: 0.62, p1: -0.30, g: 0.16 }
    ];

    for (const b of birds) {
      const t0 = startTime + b.dt;
      const tEnd = t0 + b.dur;

      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      // Airy feathered wing bandpass (280..1600 Hz aesthetic)
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(760 + sfxRand() * 240, t0);
      bp.frequency.exponentialRampToValueAtTime(1120, tEnd);
      bp.Q.setValueAtTime(1.05, t0);

      // Rapid wing-downstroke flutter envelope LFO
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

      const pan0 = clamp(b.p0 * 0.75 + panBias * 0.35, -0.9, 0.9);
      const pan1 = clamp(b.p1 * 0.85, -0.9, 0.9);
      const panNode = createPanNode(ac, pan0, dest);
      if ('pan' in panNode) {
        (panNode as StereoPannerNode).pan.setValueAtTime(pan0, t0);
        (panNode as StereoPannerNode).pan.linearRampToValueAtTime(pan1, tEnd);
      }

      src.connect(bp);
      bp.connect(flutterGain);
      flutterGain.connect(env);
      env.connect(panNode);

      src.onended = () => {
        try {
          src.disconnect();
          lfo.disconnect();
          lfoDepth.disconnect();
          bp.disconnect();
          flutterGain.disconnect();
          env.disconnect();
          if (panNode !== dest) panNode.disconnect();
        } catch {
          // noop
        }
      };

      src.start(t0, sfxRand() * 1.4);
      lfo.start(t0);
      src.stop(tEnd + 0.02);
      lfo.stop(tEnd + 0.02);
    }
  }

  function playCleanHopPing(ac: AudioContext, dest: AudioNode, now: number, combo: number): void {
    // Brisk rewarding upward sparkle ping
    const shift = Math.min(7, Math.max(0, combo - 1));
    const n1 = 79 + shift; // G5+
    const n2 = 86 + shift; // D6+
    const freqs = [midiToFreq(n1), midiToFreq(n2)];

    for (let i = 0; i < 2; i++) {
      const t = now + i * 0.048;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], t);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);

      const p = createPanNode(ac, i === 0 ? -0.18 : 0.18, dest);
      osc.connect(env);
      env.connect(p);
      osc.onended = () => {
        try {
          osc.disconnect();
          env.disconnect();
          if (p !== dest) p.disconnect();
        } catch {
          // noop
        }
      };
      osc.start(t);
      osc.stop(t + 0.24);
    }
  }

  function playNearMissZip(ac: AudioContext, dest: AudioNode, now: number, combo: number, pan: number): void {
    // 1) Crisp aerodynamic close-call zip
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

      const p = createPanNode(ac, pan, dest);
      src.connect(bp);
      bp.connect(env);
      env.connect(p);
      src.onended = () => {
        try {
          src.disconnect();
          bp.disconnect();
          env.disconnect();
          if (p !== dest) p.disconnect();
        } catch {
          // noop
        }
      };
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.16);
    }

    // 2) Rewarding crisp sparkle ping right after the zip
    const shift = Math.min(6, Math.max(0, combo - 1));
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
    env.connect(dest);
    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // noop
      }
    };
    osc.start(now + 0.03);
    osc.stop(now + 0.26);
  }

  function playBoostSwell(ac: AudioContext, dest: AudioNode, now: number): void {
    // 1) Exhilarating rising golden wind rush
    if (noiseBuffer) {
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;
      src.loop = true;

      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(340, now);
      bp.frequency.exponentialRampToValueAtTime(2850, now + 0.48);
      bp.frequency.exponentialRampToValueAtTime(1150, now + 0.95);
      bp.Q.setValueAtTime(1.2, now);

      const env = ac.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.24, now + 0.18);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.98);

      src.connect(bp);
      bp.connect(env);
      env.connect(dest);
      src.onended = () => {
        try {
          src.disconnect();
          bp.disconnect();
          env.disconnect();
        } catch {
          // noop
        }
      };
      src.start(now, sfxRand() * 1.3);
      src.stop(now + 1.02);
    }

    // 2) Warm golden Cmaj9 chord swell
    const chord = [60, 67, 71, 74, 76, 79];
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(550, now);
    lp.frequency.exponentialRampToValueAtTime(3600, now + 0.42);
    lp.frequency.exponentialRampToValueAtTime(1400, now + 0.96);

    const swellEnv = ac.createGain();
    swellEnv.gain.setValueAtTime(0.0001, now);
    swellEnv.gain.linearRampToValueAtTime(0.24, now + 0.16);
    swellEnv.gain.setValueAtTime(0.22, now + 0.45);
    swellEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.98);

    lp.connect(swellEnv);
    swellEnv.connect(dest);

    const oscs: OscillatorNode[] = [];
    for (let i = 0; i < chord.length; i++) {
      const osc = ac.createOscillator();
      osc.type = i < 2 ? 'triangle' : 'sawtooth';
      const baseF = midiToFreq(chord[i]);
      osc.frequency.setValueAtTime(baseF * 0.992, now);
      osc.frequency.exponentialRampToValueAtTime(baseF * 1.004, now + 0.45);
      osc.connect(lp);
      osc.start(now);
      osc.stop(now + 1.0);
      oscs.push(osc);
    }

    if (oscs.length > 0) {
      oscs[0].onended = () => {
        try {
          for (let i = 0; i < oscs.length; i++) oscs[i].disconnect();
          lp.disconnect();
          swellEnv.disconnect();
        } catch {
          // noop
        }
      };
    }

    // 3) Quick sparkling ukulele upward sweep
    const gliss = [72, 76, 79, 84];
    for (let i = 0; i < gliss.length; i++) {
      playPluck(ac, dest, 'uke', gliss[i], now + 0.03 + i * 0.035, 0.18, -0.3 + i * 0.2, 0.55);
    }
  }

  function playPuddleSplash(ac: AudioContext, dest: AudioNode, now: number, pan: number): void {
    const panNode = createPanNode(ac, pan, dest);
    const droplets = [
      { dt: 0.015, f0: 520, f1: 1180, dur: 0.07 },
      { dt: 0.065, f0: 680, f1: 1520, dur: 0.065 },
      { dt: 0.125, f0: 840, f1: 1840, dur: 0.06 },
      { dt: 0.185, f0: 590, f1: 1340, dur: 0.07 }
    ];
    let activeCount = (noiseBuffer ? 1 : 0) + droplets.length;
    const releasePan = () => {
      activeCount--;
      if (activeCount <= 0 && panNode !== dest) {
        try {
          panNode.disconnect();
        } catch {
          // noop
        }
      }
    };

    // 1) Refreshing watery spray burst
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

      src.connect(bp);
      bp.connect(env);
      env.connect(panNode);
      src.onended = () => {
        try {
          src.disconnect();
          bp.disconnect();
          env.disconnect();
        } catch {
          // noop
        }
        releasePan();
      };
      src.start(now, sfxRand() * 1.4);
      src.stop(now + 0.38);
    }

    // 2) Sparkling rising water-droplet blips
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

      osc.connect(env);
      env.connect(panNode);
      osc.onended = () => {
        try {
          osc.disconnect();
          env.disconnect();
        } catch {
          // noop
        }
        releasePan();
      };
      osc.start(t);
      osc.stop(t + d.dur + 0.015);
    }
  }

  function playHitBonk(ac: AudioContext, dest: AudioNode, now: number): void {
    duckMusicBriefly(ac, 0.45, 0.12, 0.28);

    // 1) Comical hollow wooden crate/barrel BONK (dual coupled wooden cavity modes)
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
    bEnv.connect(dest);
    bonk1.onended = () => {
      try {
        bonk1.disconnect();
        bonk2.disconnect();
        bEnv.disconnect();
      } catch {
        // noop
      }
    };
    bonk1.start(now);
    bonk2.start(now);
    bonk1.stop(now + 0.16);
    bonk2.stop(now + 0.14);

    // 2) Crisp wood knock transient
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
      nEnv.connect(dest);
      nSrc.onended = () => {
        try {
          nSrc.disconnect();
          bp.disconnect();
          nEnv.disconnect();
        } catch {
          // noop
        }
      };
      nSrc.start(now, sfxRand() * 1.4);
      nSrc.stop(now + 0.06);
    }

    // 3) Quick playful descending cartoon spring wobble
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
    wEnv.connect(dest);
    wob.onended = () => {
      try {
        wob.disconnect();
        lfo.disconnect();
        lfoGain.disconnect();
        wEnv.disconnect();
      } catch {
        // noop
      }
    };
    wob.start(now + 0.03);
    lfo.start(now + 0.03);
    wob.stop(now + 0.32);
    lfo.stop(now + 0.32);
  }

  function playGameOverCadence(ac: AudioContext, dest: AudioNode, now: number): void {
    // Playful Pixar descending muted-trombone + ukulele resolution cadence!
    const brassSteps = [
      { dt: 0.00, midi0: 67, midi1: 67, dur: 0.21 }, // G4
      { dt: 0.23, midi0: 66, midi1: 66, dur: 0.21 }, // F#4
      { dt: 0.46, midi0: 65, midi1: 65, dur: 0.22 }, // F4
      { dt: 0.70, midi0: 64, midi1: 60, dur: 0.62 }  // E4 -> playful slide down to C4!
    ];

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
      }

      // Gentle playful trombone vibrato on final slide note
      let vib: OscillatorNode | null = null;
      let vibGain: GainNode | null = null;
      if (f1 !== f0) {
        vib = ac.createOscillator();
        vib.type = 'sine';
        vib.frequency.setValueAtTime(5.8, t0);
        vibGain = ac.createGain();
        vibGain.gain.setValueAtTime(4.5, t0);
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);
      }

      // Warm cup-muted trombone filter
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
      env.connect(dest);

      osc.onended = () => {
        try {
          osc.disconnect();
          lp.disconnect();
          env.disconnect();
          if (vib) vib.disconnect();
          if (vibGain) vibGain.disconnect();
        } catch {
          // noop
        }
      };

      osc.start(t0);
      if (vib) vib.start(t0);
      osc.stop(tEnd + 0.02);
      if (vib) vib.stop(tEnd + 0.02);
    }

    // Gentle warm resolving C6 ukulele arpeggio tail
    const tailChord = [60, 64, 67, 69]; // C4 E4 G4 A4
    for (let i = 0; i < tailChord.length; i++) {
      playPluck(ac, dest, 'ukeSoft', tailChord[i], now + 0.72 + i * 0.055, 0.21, -0.22 + i * 0.14, 0.9);
    }
  }

  function dispatchEvents(ac: AudioContext, events: readonly GameEvent[], fallbackCombo: number): void {
    if (!sfxBus || events.length === 0) return;
    const now = ac.currentTime;
    let appleOffset = 0;
    let pigeonOffset = 0;

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      // Coordinate convention: +X is rider's LEFT (pan < 0), -X is rider's RIGHT (pan > 0)
      const pan = ev.x !== undefined ? clamp(-ev.x / 3.2, -0.55, 0.55) : 0;

      switch (ev.type) {
        case 'start':
          barIndex = 0;
          stepInBar = 0;
          nextStepTime = now + 0.22;
          playStartFlourish(ac, sfxBus, now);
          break;
        case 'apple':
          playAppleChime(ac, sfxBus, now + appleOffset, ev.combo ?? fallbackCombo, pan);
          appleOffset += 0.032;
          break;
        case 'croissant':
          playCroissantFanfare(ac, sfxBus, now, Boolean(ev.healed), pan);
          break;
        case 'bell':
          playBrassBellDingDing(ac, sfxBus, now);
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
          playNearMissZip(ac, sfxBus, now, ev.combo ?? fallbackCombo, pan);
          break;
        case 'boost':
          playBoostSwell(ac, sfxBus, now);
          break;
        case 'puddle_splash':
          playPuddleSplash(ac, sfxBus, now, pan);
          break;
        case 'ramp_launch':
          playJumpWhoosh(ac, sfxBus, now);
          playCleanHopPing(ac, sfxBus, now + 0.04, Math.min(8, (ev.combo ?? fallbackCombo) + 1));
          break;
        case 'spring_bounce':
          playJumpWhoosh(ac, sfxBus, now);
          playAppleChime(ac, sfxBus, now + 0.02, Math.min(8, (ev.combo ?? fallbackCombo) + 2), pan);
          break;
        case 'speed_pad':
          playBoostSwell(ac, sfxBus, now);
          playNearMissZip(ac, sfxBus, now, ev.combo ?? fallbackCombo, pan);
          break;
        case 'ring_through':
          playCroissantFanfare(ac, sfxBus, now, true, pan);
          break;
        case 'bridge_ride':
          playCleanHopPing(ac, sfxBus, now, ev.combo ?? fallbackCombo);
          break;
        case 'hit':
          playHitBonk(ac, sfxBus, now);
          break;
        case 'gameover':
          playGameOverCadence(ac, sfxBus, now);
          break;
      }
    }
  }

  // ===========================================================================
  // CONTEXT LIFECYCLE, AUTOPLAY, PAUSE & VISIBILITY HANDLING
  // ===========================================================================
  function applyMuteGain(): void {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime;
    const target = muted ? 0 : 0.92;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setTargetAtTime(target, now, 0.015);
  }

  function syncSuspendState(): void {
    if (!ctx || !pauseGain || disposed) return;
    const shouldSuspend = paused || pageHidden;

    if (suspendTimer !== null) {
      window.clearTimeout(suspendTimer);
      suspendTimer = null;
    }

    const now = ctx.currentTime;
    if (shouldSuspend) {
      pauseGain.gain.cancelScheduledValues(now);
      pauseGain.gain.setTargetAtTime(0, now, 0.015);
      if (ctx.state === 'running') {
        suspendTimer = window.setTimeout(() => {
          suspendTimer = null;
          if (ctx && !disposed && (paused || pageHidden) && ctx.state === 'running') {
            ctx.suspend().catch(() => {});
          }
        }, 55);
      }
    } else if (unlocked) {
      if (ctx.state === 'suspended') {
        ctx
          .resume()
          .then(() => {
            if (ctx && sfxBus && !disposed && !paused && !pageHidden) {
              if (pendingStartFlourish && !muted && currentPhase === 'playing') {
                pendingStartFlourish = false;
                barIndex = 0;
                stepInBar = 0;
                nextStepTime = ctx.currentTime + 0.22;
                playStartFlourish(ctx, sfxBus, ctx.currentTime);
              } else {
                nextStepTime = ctx.currentTime + 0.06;
              }
            }
          })
          .catch(() => {});
      }
      pauseGain.gain.cancelScheduledValues(now);
      pauseGain.gain.setTargetAtTime(1, now, 0.02);
    }
  }

  function initAudioGraph(): boolean {
    if (ctx || disposed) return ctx !== null;
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return false;

    try {
      const ac = new AudioCtx();

      // Master mastering chain: Buses -> Compressor -> Soft Tanh Limiter -> PauseGain -> MasterGain -> Destination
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
      pGain.gain.value = paused || pageHidden ? 0 : 1;

      const mGain = ac.createGain();
      mGain.gain.value = muted ? 0 : 0.92;

      comp.connect(softLimiter);
      softLimiter.connect(pGain);
      pGain.connect(mGain);
      mGain.connect(ac.destination);

      // Sub-buses
      const mBus = ac.createGain();
      mBus.gain.value = 0.0001;
      const mDuck = ac.createGain();
      mDuck.gain.value = 1.0;
      mBus.connect(mDuck);
      mDuck.connect(comp);

      const rBus = ac.createGain();
      rBus.gain.value = 0.0001;
      rBus.connect(comp);

      const sBus = ac.createGain();
      sBus.gain.value = 0.88;
      sBus.connect(comp);

      // Shared stereo noise buffer for cobblestone bed, breeze, brush shaker, splashes & pigeon wings
      const nBuf = createWhiteNoiseBuffer(ac, 2.4, 2026110);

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
      rSrc.start();

      // Gentle golden-hour morning breeze & speed wind bed
      const wSrc = ac.createBufferSource();
      wSrc.buffer = nBuf;
      wSrc.loop = true;

      const wFilter = ac.createBiquadFilter();
      wFilter.type = 'bandpass';
      wFilter.frequency.value = 540;
      wFilter.Q.value = 0.7;

      const wGain = ac.createGain();
      wGain.gain.value = 0.0001;

      wSrc.connect(wFilter);
      wFilter.connect(wGain);
      wGain.connect(comp);
      wSrc.start();

      ctx = ac;
      compressor = comp;
      limiter = softLimiter;
      pauseGain = pGain;
      masterGain = mGain;
      musicBus = mBus;
      musicDuckGain = mDuck;
      roadBus = rBus;
      sfxBus = sBus;
      noiseBuffer = nBuf;
      roadSource = rSrc;
      roadFilter = rFilter;
      roadRumbleGain = rGain;
      windSource = wSrc;
      windFilter = wFilter;
      windGain = wGain;

      nextStepTime = ac.currentTime + 0.08;

      if (schedulerTimer === null && typeof window !== 'undefined') {
        schedulerTimer = window.setInterval(() => {
          pumpScheduler();
        }, SCHEDULER_INTERVAL_MS);
      }

      return true;
    } catch {
      // Graceful no-op in headless or restricted environments
      ctx = null;
      return false;
    }
  }

  function onVisibilityChange(): void {
    if (typeof document === 'undefined' || disposed) return;
    pageHidden = document.hidden;
    syncSuspendState();
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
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
    if (!muted && ctx && ctx.state === 'running' && !paused && !pageHidden) {
      nextStepTime = ctx.currentTime + 0.06;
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
    currentPhase = snapshot.phase;
    currentSpeed = Math.max(0, snapshot.stats.speed);
    currentBoostActive = Math.max(0, snapshot.stats.boostActive);

    // Smoothly scale groove tempo from ~112 BPM to ~134 BPM as speed climbs (108 BPM cozy title)
    const speedNorm = clamp((currentSpeed - 5.6) / 7.2, 0, 1);
    const targetBpm = currentPhase === 'title' ? 108 : 112 + speedNorm * 22;
    const bpmAlpha = 1 - Math.exp(-safeDt * 3.2);
    currentBpm += (targetBpm - currentBpm) * bpmAlpha;

    if (!canUseAudio() || !ctx || !musicBus || !roadBus || !roadFilter || !roadRumbleGain || !windFilter || !windGain) {
      return;
    }

    const now = ctx.currentTime;
    const isRunning = ctx.state === 'running' && !paused && !pageHidden;

    // 1) Update music bus level by phase ('playing' full, 'title' cozy, 'paused'/'gameover' silent)
    const targetMusicGain =
      currentPhase === 'playing'
        ? currentBoostActive > 0
          ? 0.50
          : 0.44
        : currentPhase === 'title'
          ? 0.20
          : 0.0001;
    musicBus.gain.setTargetAtTime(targetMusicGain, now, currentPhase === 'gameover' ? 0.08 : 0.12);

    // 2) Update continuous cobblestone tire rumble (scaled to speed, muted cleanly while airborne!)
    const airborne = snapshot.jumpY > 0.05;
    const roadSpeedFactor = clamp(currentSpeed / 12.2, 0, 1.25);
    const phaseRoadScale =
      currentPhase === 'playing' ? 1.0 : currentPhase === 'title' ? 0.34 : 0.0;
    const targetRoadGain = airborne ? 0.0001 : Math.max(0.0001, 0.17 * roadSpeedFactor * phaseRoadScale);
    const targetRoadBus = phaseRoadScale > 0 ? 1.0 : 0.0001;

    roadBus.gain.setTargetAtTime(targetRoadBus, now, 0.06);
    roadRumbleGain.gain.setTargetAtTime(targetRoadGain, now, airborne ? 0.02 : 0.045);
    roadFilter.frequency.setTargetAtTime(105 + roadSpeedFactor * 88, now, 0.08);

    // 3) Subtle morning breeze that swells gracefully at high speed & Turbo Boost
    const boostWind = currentBoostActive > 0 ? 0.055 : 0;
    const targetWindGain =
      currentPhase === 'playing'
        ? 0.014 + roadSpeedFactor * 0.026 + boostWind
        : currentPhase === 'title'
          ? 0.014
          : 0.0001;
    windGain.gain.setTargetAtTime(targetWindGain, now, 0.09);
    windFilter.frequency.setTargetAtTime(480 + roadSpeedFactor * 420 + (currentBoostActive > 0 ? 520 : 0), now, 0.1);

    // 4) Tactile bicycle chain freewheel click & individual cobblestone tire micro-thuds (muted while airborne)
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

    if (isRunning && !muted && !airborne && phaseRoadScale > 0 && currentSpeed > 0.4) {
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
        lastCobbleAudioTime = now;
      }
      prevCobbleIdx = cobbleIdx;
    }

    // 5) Dispatch crisp event-driven SFX from snapshot.events
    if (snapshot.events.length > 0 && !muted) {
      if (isRunning) {
        pendingStartFlourish = false;
        dispatchEvents(ctx, snapshot.events, snapshot.stats.combo);
      } else if (unlocked && !paused && !pageHidden) {
        // If unlock() resume() is resolving on the very first click frame, defer the start flourish cleanly
        for (let i = 0; i < snapshot.events.length; i++) {
          if (snapshot.events[i].type === 'start') {
            pendingStartFlourish = true;
            break;
          }
        }
      }
    }

    // 6) Keep lookahead music scheduler fed smoothly on frame cadence
    if (isRunning && !muted) {
      pumpScheduler();
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (suspendTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(suspendTimer);
      suspendTimer = null;
    }
    if (schedulerTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(schedulerTimer);
      schedulerTimer = null;
    }

    try {
      roadSource?.stop();
    } catch {
      // noop
    }
    try {
      windSource?.stop();
    } catch {
      // noop
    }

    const nodes: Array<AudioNode | null> = [
      roadSource,
      roadFilter,
      roadRumbleGain,
      windSource,
      windFilter,
      windGain,
      musicBus,
      musicDuckGain,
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
    noiseBuffer = null;
    roadSource = null;
    roadFilter = null;
    roadRumbleGain = null;
    windSource = null;
    windFilter = null;
    windGain = null;
    musicBus = null;
    musicDuckGain = null;
    roadBus = null;
    sfxBus = null;
    compressor = null;
    limiter = null;
    pauseGain = null;
    masterGain = null;

    if (ctx) {
      const closingCtx = ctx;
      ctx = null;
      try {
        closingCtx.close().catch(() => {});
      } catch {
        // noop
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
