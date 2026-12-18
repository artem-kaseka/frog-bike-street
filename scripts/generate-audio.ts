import fs from 'node:fs';
import path from 'node:path';
import { SeededRNG } from '../src/rng.ts';
import {
  BELL_RING_TIME,
  EXTENDED_DURATION,
  LOOP_DURATION,
  PIGEON_TAKEOFF_TIME,
  getBikeKinematics,
  getCameraCut
} from '../src/timeline.ts';

const SAMPLE_RATE = 48000;
const is30s = process.argv.includes('--30s') || process.argv.includes('--duration=30');
const DURATION = is30s ? EXTENDED_DURATION : LOOP_DURATION;
const NUM_SAMPLES = Math.round(DURATION * SAMPLE_RATE);

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Karplus-Strong nylon-string ukulele pluck mixed into stereo buffers with pan (-1..+1) */
function addUkulelePluck(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  freq: number,
  duration: number,
  gain: number,
  pan: number,
  rng: SeededRNG,
  brightness = 0.52
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  if (startIdx >= NUM_SAMPLES) return;
  const len = Math.min(Math.floor(duration * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  if (len <= 0) return;

  const period = Math.max(8, Math.round(SAMPLE_RATE / freq));
  const ring = new Float32Array(period);

  // Warm soft-finger excitation (filtered noise + fundamental sine warmth)
  let prevNoise = 0;
  for (let i = 0; i < period; i++) {
    const raw = rng.range(-1, 1);
    prevNoise = prevNoise * 0.65 + raw * 0.35;
    const fundamental = Math.sin((i / period) * Math.PI * 2) * 0.42;
    ring[i] = prevNoise * 0.65 + fundamental;
  }

  // Soft stereo pan law
  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);

  // Ukulele wooden body resonance gentle lowpass/warmth state
  const damping = 0.9958 - Math.min(0.0025, freq * 0.0000018);
  let idx = 0;
  let lpOut = 0;
  for (let n = 0; n < len; n++) {
    const nextIdx = (idx + 1) % period;
    const curr = ring[idx];
    const next = ring[nextIdx];
    const filtered = (curr * brightness + next * (1 - brightness)) * damping;
    ring[idx] = filtered;
    idx = nextIdx;

    // Gentle nylon body rounding
    lpOut = lpOut * 0.28 + curr * 0.72;
    // Fast pluck attack + gentle end fade
    const envIn = n < 120 ? n / 120 : 1.0;
    const envOut = n > len - 1800 ? Math.max(0, (len - n) / 1800) : 1.0;
    const s = lpOut * envIn * envOut;
    bufL[startIdx + n] += s * gL;
    bufR[startIdx + n] += s * gR;
  }
}

/** Add a bright European brass bicycle bell dome "DING!" */
function addBrassBellRing(
  bufL: Float32Array,
  bufR: Float32Array,
  startTime: number,
  gain: number,
  pan: number
): void {
  const startIdx = Math.floor(startTime * SAMPLE_RATE);
  const ringSec = 1.65;
  const len = Math.min(Math.floor(ringSec * SAMPLE_RATE), NUM_SAMPLES - startIdx);
  if (len <= 0 || startIdx < 0) return;

  const p = (pan + 1) * 0.5;
  const gL = gain * Math.cos(p * Math.PI * 0.5);
  const gR = gain * Math.sin(p * Math.PI * 0.5);

  // Realistic bicycle brass dome partials (slightly detuned doublet for authentic shimmering beat!)
  const modes: Array<[number, number, number]> = [
    [2093.0, 1.00, 2.25], // fundamental C7
    [2100.5, 0.58, 2.45], // subtle asymmetrical bell beating
    [4328.0, 0.42, 4.10], // bright brass overtone
    [6715.0, 0.22, 6.80], // sparkle overtone
    [9180.0, 0.11, 10.5]  // crisp metallic chime shimmer
  ];

  for (let n = 0; n < len; n++) {
    const dt = n / SAMPLE_RATE;
    let s = 0;
    for (const [freq, amp, decay] of modes) {
      s += Math.sin(2 * Math.PI * freq * dt) * amp * Math.exp(-dt * decay);
    }
    // Crisp metallic striker tap in first 4 ms
    if (dt < 0.0045) {
      s += Math.sin(2 * Math.PI * 5200 * dt) * (1 - dt / 0.0045) * 0.85;
    }
    const attack = Math.min(1, dt / 0.0012);
    const v = s * attack;
    bufL[startIdx + n] += v * gL;
    bufR[startIdx + n] += v * gR;
  }
}

/** Add cute expressive tree-frog "rib-bit!" croak synced to throat-sac puff (~9 s) */
function addFrogRibbit(bufL: Float32Array, bufR: Float32Array, baseTime: number, gain: number): void {
  // Two playful amphibian pulses: short "rib" (8.94s) + brighter rising "bit!" (9.18s)
  const syllables: Array<{ t0: number; dur: number; fStart: number; fEnd: number; formant1: number; formant2: number; amp: number }> = [
    { t0: baseTime - 0.16, dur: 0.15, fStart: 165, fEnd: 310, formant1: 520, formant2: 1180, amp: 0.78 },
    { t0: baseTime + 0.07, dur: 0.21, fStart: 205, fEnd: 465, formant1: 640, formant2: 1420, amp: 1.0 }
  ];

  for (const syl of syllables) {
    const startIdx = Math.floor(syl.t0 * SAMPLE_RATE);
    const len = Math.min(Math.floor(syl.dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
    if (len <= 0 || startIdx < 0) continue;

    // Two biquad-like resonant bandpass states for throat-sac vocal formants
    let y1a = 0, y2a = 0;
    let y1b = 0, y2b = 0;
    let phase = 0;

    for (let n = 0; n < len; n++) {
      const u = n / len;
      // Exponential upward pitch chirp
      const f0 = syl.fStart * Math.pow(syl.fEnd / syl.fStart, Math.pow(u, 0.8));
      // Pulsatile frog glottal trill (~52 Hz trilled buzz characteristic of tree frogs!)
      phase += (f0 / SAMPLE_RATE) * Math.PI * 2;
      const trill = 0.55 + 0.45 * Math.sin(2 * Math.PI * 56 * (n / SAMPLE_RATE));
      // Harmonics-rich saw/pulse excitation
      const saw = Math.sin(phase) + 0.65 * Math.sin(phase * 2) + 0.42 * Math.sin(phase * 3) + 0.25 * Math.sin(phase * 4);
      const exc = saw * trill;

      // Vocal sac resonant filter 1
      const w1 = (2 * Math.PI * (syl.formant1 + u * 210)) / SAMPLE_RATE;
      const r1 = 0.945;
      const out1 = exc * (1 - r1) + 2 * r1 * Math.cos(w1) * y1a - r1 * r1 * y2a;
      y2a = y1a;
      y1a = out1;

      // Vocal sac resonant filter 2
      const w2 = (2 * Math.PI * (syl.formant2 + u * 340)) / SAMPLE_RATE;
      const r2 = 0.92;
      const out2 = exc * (1 - r2) + 2 * r2 * Math.cos(w2) * y1b - r2 * r2 * y2b;
      y2b = y1b;
      y1b = out2;

      const env = Math.sin(u * Math.PI) * Math.pow(Math.sin(Math.min(1, u * 3.5) * Math.PI * 0.5), 0.7);
      const s = (out1 * 0.72 + out2 * 0.45) * env * syl.amp * gain;
      bufL[startIdx + n] += s * 0.72;
      bufR[startIdx + n] += s * 0.72;
    }
  }
}

/** Add realistic rapid pigeon wing flutters panning across stereo at takeoffTime! */
function addPigeonFlutters(
  bufL: Float32Array,
  bufR: Float32Array,
  rng: SeededRNG,
  takeoffTime = PIGEON_TAKEOFF_TIME,
  scale = 1.0
): void {
  const birds = [
    { dt: 0.00, dur: 1.15, flapHz: 12.2, pan0: -0.65, pan1: 0.70, gain: 0.48 * scale },
    { dt: 0.09, dur: 1.10, flapHz: 13.1, pan0: 0.55, pan1: -0.75, gain: 0.44 * scale },
    { dt: 0.16, dur: 1.05, flapHz: 11.6, pan0: -0.40, pan1: 0.45, gain: 0.40 * scale },
    { dt: 0.25, dur: 1.00, flapHz: 12.8, pan0: 0.70, pan1: -0.35, gain: 0.36 * scale },
    { dt: 0.34, dur: 0.95, flapHz: 11.9, pan0: -0.75, pan1: 0.25, gain: 0.32 * scale }
  ];

  for (const b of birds) {
    const startIdx = Math.floor((takeoffTime + b.dt) * SAMPLE_RATE);
    const len = Math.min(Math.floor(b.dur * SAMPLE_RATE), NUM_SAMPLES - startIdx);
    if (len <= 0 || startIdx < 0) continue;

    let lp1 = 0;
    let lp2 = 0;
    let hp = 0;
    const phase0 = rng.range(0, Math.PI * 2);

    for (let n = 0; n < len; n++) {
      const u = n / len;
      const dt = n / SAMPLE_RATE;
      const white = rng.range(-1, 1);

      // Bandpass ~280-1600 Hz for airy feathered wing whoosh
      lp1 = lp1 * 0.82 + white * 0.18;
      lp2 = lp2 * 0.96 + lp1 * 0.04;
      const whoosh = lp1 - lp2;
      hp = hp * 0.985 + white * 0.015;

      // Crisp burst per wing downstroke + soft feather clap thump
      const flapCycle = Math.pow(Math.max(0, Math.sin(2 * Math.PI * b.flapHz * dt + phase0)), 2.2);
      const chestThump = Math.sin(2 * Math.PI * 145 * dt) * Math.pow(flapCycle, 1.8) * 0.22;

      const env = Math.min(1, u / 0.12) * Math.pow(1 - u, 1.35);
      const s = (whoosh * 1.45 * flapCycle + chestThump + (lp1 - hp) * 0.15 * flapCycle) * env * b.gain;

      const pan = b.pan0 + (b.pan1 - b.pan0) * u;
      const p = (pan + 1) * 0.5;
      bufL[startIdx + n] += s * Math.cos(p * Math.PI * 0.5);
      bufR[startIdx + n] += s * Math.sin(p * Math.PI * 0.5);
    }
  }
}

function writeStereoWav(filePath: string, bufL: Float32Array, bufR: Float32Array): void {
  const numChannels = 2;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = SAMPLE_RATE * blockAlign;
  const dataSize = NUM_SAMPLES * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < NUM_SAMPLES; i++) {
    const sL = Math.max(-1, Math.min(1, bufL[i]));
    const sR = Math.max(-1, Math.min(1, bufR[i]));
    buffer.writeInt16LE(Math.round(sL * 32767), offset);
    buffer.writeInt16LE(Math.round(sR * 32767), offset + 2);
    offset += 4;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
}

function generateAudio(): void {
  const rng = new SeededRNG(2026110);
  const bufL = new Float32Array(NUM_SAMPLES);
  const bufR = new Float32Array(NUM_SAMPLES);

  // =========================================================================
  // 1. LIGHT UKULELE-LIKE PLUCKED MELODY AT ~110 BPM (Original European Morning Groove)
  // =========================================================================
  const BPM = 110.0;
  const BEAT = 60.0 / BPM; // 0.5454545 s
  const EIGHTH = BEAT * 0.5;

  // Classic re-entrant ukulele chord voicings (G4, C4, E4, A4) in MIDI notes
  const CHORDS: Record<string, number[]> = {
    C:  [67, 60, 64, 72], // G4 C4 E4 C5
    G:  [67, 62, 67, 71], // G4 D4 G4 B4
    Am: [69, 60, 64, 69], // A4 C4 E4 A4
    F:  [69, 60, 65, 69], // A4 C4 F4 A4
    Dm: [69, 62, 65, 69], // A4 D4 F4 A4
    Em: [67, 64, 67, 71], // G4 E4 G4 B4
    G7: [67, 62, 65, 71]  // G4 D4 F4 B4
  };

  // 7 bars for 14s (~25.7 beats) OR complete 14-bar A-B-A European morning tune for 30s (~55 beats)!
  const progression = is30s
    ? ['C', 'G', 'Am', 'F', 'C', 'G', 'F', 'G7', 'F', 'C', 'Dm', 'G7', 'C', 'C']
    : ['C', 'G', 'Am', 'F', 'C', 'G7', 'C'];

  // Sunny bouncy strum pattern per 4-beat bar (in 8th-note slots 0..7):
  // D - D U - U D U
  const strumSlots: Array<{ eighth: number; dir: 1 | -1; accent: number }> = [
    { eighth: 0, dir: 1, accent: 0.95 },
    { eighth: 2, dir: 1, accent: 0.78 },
    { eighth: 3, dir: -1, accent: 0.62 },
    { eighth: 5, dir: -1, accent: 0.68 },
    { eighth: 6, dir: 1, accent: 0.82 },
    { eighth: 7, dir: -1, accent: 0.58 }
  ];

  for (let bar = 0; bar < progression.length; bar++) {
    const notes = CHORDS[progression[bar]];
    const barStart = bar * 4 * BEAT;
    const isFinalBar = bar === progression.length - 1;

    if (isFinalBar) {
      // Warm gentle final C-major ukulele arpeggio letting the hero hold breathe cleanly!
      for (let s = 0; s < notes.length; s++) {
        const tNote = barStart + s * 0.055;
        addUkulelePluck(bufL, bufR, tNote, midiToFreq(notes[s]), 1.65, 0.38, -0.22 + s * 0.14, rng, 0.55);
      }
      continue;
    }

    for (const slot of strumSlots) {
      const tStrum = barStart + slot.eighth * EIGHTH;
      if (tStrum >= DURATION - 0.5) break;
      for (let s = 0; s < 4; s++) {
        const strIdx = slot.dir > 0 ? s : 3 - s;
        const tNote = tStrum + s * 0.011;
        const pan = -0.24 + strIdx * 0.14;
        addUkulelePluck(
          bufL,
          bufR,
          tNote,
          midiToFreq(notes[strIdx]),
          0.62,
          0.195 * slot.accent,
          pan,
          rng,
          slot.dir > 0 ? 0.56 : 0.46
        );
      }
    }
  }

  // Cheerful plucked ukulele lead melody singing above the chords (beatOffset, midiNote, durBeats)
  const melody14: Array<[number, number, number]> = [
    [0.0, 76, 0.5], [0.5, 79, 0.5], [1.0, 81, 0.75], [1.75, 79, 0.5], [2.5, 76, 0.5], [3.0, 72, 1.0],
    [4.0, 74, 0.5], [4.5, 76, 0.5], [5.0, 79, 1.0], [6.0, 76, 0.5], [6.5, 74, 0.5], [7.0, 71, 0.75],
    [8.0, 72, 0.5], [8.5, 76, 0.5], [9.0, 81, 0.75], [9.75, 79, 0.5], [10.5, 76, 0.75], [11.5, 74, 0.5],
    [12.0, 77, 0.75], [12.75, 76, 0.5], [13.5, 72, 0.5], [14.0, 74, 0.5], [14.5, 76, 0.5], [15.0, 77, 0.75],
    [16.0, 79, 0.5], [16.5, 81, 0.5], [17.0, 84, 1.0], [18.0, 81, 0.5], [18.5, 79, 0.5], [19.0, 76, 0.75],
    [20.0, 79, 0.5], [20.5, 77, 0.5], [21.0, 74, 0.5], [21.5, 76, 0.5], [22.0, 79, 0.75], [23.0, 83, 0.75],
    [24.0, 84, 1.6]
  ];

  const melody30: Array<[number, number, number]> = [
    // A-section (bars 1-4): cheerful sunlit European ride
    ...melody14.slice(0, 24),
    // A2 (bars 5-8): high crane & soaring pigeons!
    [16.0, 79, 0.5], [16.5, 81, 0.5], [17.0, 84, 1.0], [18.0, 81, 0.5], [18.5, 79, 0.5], [19.0, 76, 0.75],
    [20.0, 79, 0.5], [20.5, 83, 0.5], [21.0, 86, 0.75], [21.75, 83, 0.5], [22.5, 79, 0.75], [23.5, 74, 0.5],
    [24.0, 77, 0.5], [24.5, 81, 0.5], [25.0, 84, 0.75], [25.75, 81, 0.5], [26.5, 77, 0.75], [27.25, 76, 0.75],
    [28.0, 74, 0.5], [28.5, 76, 0.5], [29.0, 79, 1.0], [30.0, 83, 0.5], [30.5, 79, 0.5], [31.0, 74, 0.75],
    // B-section bridge (bars 9-12): warm chase & sweeping arc!
    [32.0, 81, 0.75], [32.75, 79, 0.5], [33.5, 77, 0.75], [34.5, 76, 0.5], [35.0, 77, 0.75],
    [36.0, 79, 0.75], [36.75, 76, 0.5], [37.5, 72, 0.75], [38.5, 74, 0.5], [39.0, 76, 0.75],
    [40.0, 77, 0.5], [40.5, 81, 0.5], [41.0, 86, 0.75], [41.75, 84, 0.5], [42.5, 81, 0.75], [43.5, 77, 0.5],
    [44.0, 79, 0.5], [44.5, 81, 0.5], [45.0, 83, 0.75], [45.75, 84, 0.5], [46.5, 83, 0.5], [47.0, 79, 0.75],
    // Joyful hero finale & bell wave (bars 13-14)!
    [48.0, 84, 0.75], [48.75, 81, 0.5], [49.5, 79, 0.5], [50.0, 84, 0.75], [50.75, 88, 1.0],
    [52.0, 84, 2.2]
  ];

  const melody = is30s ? melody30 : melody14;

  for (const [beatPos, midi, durB] of melody) {
    const t0 = beatPos * BEAT;
    if (t0 >= DURATION - 0.3) continue;
    addUkulelePluck(
      bufL,
      bufR,
      t0,
      midiToFreq(midi),
      Math.max(0.45, durB * BEAT * 1.15),
      0.38,
      0.16,
      rng,
      0.60
    );
  }

  // Warm soft acoustic bass root notes on beats 1 & 3 (gives gentle Pixar film fullness)
  const bassRoots: Record<string, [number, number]> = {
    C: [48, 55],
    G: [43, 50],
    Am: [45, 52],
    F: [41, 48],
    Dm: [50, 45],
    Em: [52, 47],
    G7: [43, 50]
  };
  for (let bar = 0; bar < progression.length; bar++) {
    const [r1, r2] = bassRoots[progression[bar]];
    const t1 = bar * 4 * BEAT;
    if (t1 >= DURATION - 0.2) break;
    addUkulelePluck(bufL, bufR, t1, midiToFreq(r1), 0.9, 0.24, 0.0, rng, 0.32);
    if (bar < progression.length - 1 && t1 + 2 * BEAT < DURATION - 0.2) {
      addUkulelePluck(bufL, bufR, t1 + 2 * BEAT, midiToFreq(r2), 0.75, 0.19, 0.0, rng, 0.32);
    }
  }

  // =========================================================================
  // 2. BICYCLE CHAIN TICKING (synced to exact crankAngle!) & COBBLESTONE RUMBLE
  // =========================================================================
  let prevCrankTickIdx = -1;
  let prevCobbleIdx = -1;
  let rumbleLP1 = 0;
  let rumbleLP2 = 0;
  let breezeLP = 0;

  // Pre-schedule crisp chain clicks and rolling stone bumps using exact timeline kinematics!
  const stepDt = 1 / 600; // 600 Hz kinematic sampling for sub-millisecond sync!
  for (let t = 0; t < DURATION; t += stepDt) {
    const kin = getBikeKinematics(t);
    const cut = getCameraCut(t, DURATION);

    // Camera distance acoustic mix: louder tactile bike & cobbles on low wheel shot (cut 2), softer on high crane (cut 3)
    const wheelMix = cut === 2 ? 1.85 : cut === 3 ? 0.55 : cut === 1 ? 0.82 : 1.0;

    // Bicycle chain & derailleur/pawl ticking: 16 crisp subtle clicks per full crank rotation!
    const crankTickIdx = Math.floor((kin.crankAngle / (Math.PI * 2)) * 16);
    if (crankTickIdx !== prevCrankTickIdx && prevCrankTickIdx !== -1) {
      const idx = Math.floor(t * SAMPLE_RATE);
      const strokeMod = 0.75 + 0.25 * Math.abs(Math.sin(kin.crankAngle));
      const tickGain = 0.055 * strokeMod * wheelMix;
      const tickLen = Math.min(260, NUM_SAMPLES - idx);
      for (let k = 0; k < tickLen; k++) {
        const dt = k / SAMPLE_RATE;
        const click =
          (Math.sin(2 * Math.PI * 3150 * dt) * 0.65 + Math.sin(2 * Math.PI * 5680 * dt) * 0.45) *
          Math.exp(-dt * 620);
        bufL[idx + k] += click * tickGain * 0.85;
        bufR[idx + k] += click * tickGain * 1.10;
      }
    }
    prevCrankTickIdx = crankTickIdx;

    // Individual cobblestone tyre bump thuds synced to exact wheel arcLength (~13.5cm per cobblestone!)
    const cobbleIdx = Math.floor(kin.arcLength / 0.135);
    if (cobbleIdx !== prevCobbleIdx && prevCobbleIdx !== -1) {
      const idx = Math.floor(t * SAMPLE_RATE);
      const stoneVar = rng.range(0.65, 1.35);
      const bumpGain = 0.072 * stoneVar * wheelMix;
      const bumpLen = Math.min(540, NUM_SAMPLES - idx);
      const bumpFreq = rng.range(74, 128);
      for (let k = 0; k < bumpLen; k++) {
        const dt = k / SAMPLE_RATE;
        const thud = Math.sin(2 * Math.PI * bumpFreq * dt) * Math.exp(-dt * 145);
        bufL[idx + k] += thud * bumpGain;
        bufR[idx + k] += thud * bumpGain;
      }
    }
    prevCobbleIdx = cobbleIdx;
  }

  // Continuous rolling cobblestone rumble bed + gentle sunny morning breeze ambience
  for (let i = 0; i < NUM_SAMPLES; i++) {
    const t = i / SAMPLE_RATE;
    const cut = getCameraCut(t, DURATION);
    const roadMix = cut === 2 ? 1.75 : cut === 3 ? 0.45 : 0.90;

    const w1 = rng.range(-1, 1);
    const w2 = rng.range(-1, 1);

    rumbleLP1 = rumbleLP1 * 0.962 + w1 * 0.038;
    rumbleLP2 = rumbleLP2 * 0.992 + rumbleLP1 * 0.008;
    const rumble = (rumbleLP1 - rumbleLP2) * 0.48 * roadMix;

    breezeLP = breezeLP * 0.955 + w2 * 0.045;
    const breeze = breezeLP * 0.032;

    bufL[i] += rumble + breeze;
    bufR[i] += rumble * 0.98 - breeze * 0.7;
  }

  // =========================================================================
  // 3. PIGEON WING FLUTTERS, FROG RIBBIT & BRASS BELL DING-DING
  // =========================================================================
  if (is30s) {
    // Flock 1 during high crane (12.8s) + Flock 2 during sweeping arc (21.15s)
    addPigeonFlutters(bufL, bufR, rng, 12.8, 1.0);
    addPigeonFlutters(bufL, bufR, rng, 21.15, 0.85);
    // Hero frog "rib-bit!" at crane throat puff (14.8s) + playful quick chirp at 23.05s
    addFrogRibbit(bufL, bufR, 14.8, 0.14);
    addFrogRibbit(bufL, bufR, 23.05, 0.09);
    // Sparkling brass bell "ding ding" at 25.00s & 25.24s synced to hero wave!
    addBrassBellRing(bufL, bufR, 25.0, 0.34, -0.18);
    addBrassBellRing(bufL, bufR, 25.24, 0.38, -0.15);
  } else {
    addPigeonFlutters(bufL, bufR, rng, PIGEON_TAKEOFF_TIME, 1.0);
    addFrogRibbit(bufL, bufR, 9.12, 0.14);
    addBrassBellRing(bufL, bufR, BELL_RING_TIME, 0.32, -0.18);
    addBrassBellRing(bufL, bufR, BELL_RING_TIME + 0.24, 0.36, -0.15);
  }

  // =========================================================================
  // 6. MASTER FADES & SOFT LIMITING / NORMALIZATION (-1.5 dBFS peak)
  // =========================================================================
  const fadeInSamples = Math.floor(0.14 * SAMPLE_RATE);
  const fadeOutSamples = Math.floor(0.45 * SAMPLE_RATE);
  let peak = 0;

  for (let i = 0; i < NUM_SAMPLES; i++) {
    let env = 1.0;
    if (i < fadeInSamples) env = i / fadeInSamples;
    else if (i > NUM_SAMPLES - fadeOutSamples) env = (NUM_SAMPLES - i) / fadeOutSamples;

    bufL[i] = Math.tanh(bufL[i] * env * 1.15);
    bufR[i] = Math.tanh(bufR[i] * env * 1.15);
    peak = Math.max(peak, Math.abs(bufL[i]), Math.abs(bufR[i]));
  }

  const targetPeak = 0.84;
  const norm = peak > 1e-6 ? targetPeak / peak : 1.0;
  for (let i = 0; i < NUM_SAMPLES; i++) {
    bufL[i] *= norm;
    bufR[i] *= norm;
  }

  const outWav = path.resolve(is30s ? 'demo/frog-bike-street-30s-audio.wav' : 'demo/frog-bike-street-audio.wav');
  writeStereoWav(outWav, bufL, bufR);
  console.log(`Generated procedural audio: ${outWav} (${DURATION}s, ${SAMPLE_RATE} Hz stereo, peak=${(peak * norm).toFixed(3)})`);
}

generateAudio();
