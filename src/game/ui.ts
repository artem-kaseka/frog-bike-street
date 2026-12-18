import {
  BOOST_MIN_CHARGE,
  COMBO_DURATION,
  MAX_HEARTS,
  type GameCameraMode,
  type GameEvent,
  type GamePhase,
  type GameSnapshot
} from './types.ts';

export interface GameUICallbacks {
  onPlay: () => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
  onReturnToTitle: () => void;
  onWatchCinema: () => void;
  onPlayGameFromCinema: () => void;
  onToggleMute: () => boolean;
  onCycleCamera: () => void;
  onTouchJump: () => void;
  onTouchBell: () => void;
  onTouchBoost: () => void;
  onTouchWave: () => void;
}

export interface TouchInputState {
  steerLeft: boolean;
  steerRight: boolean;
  /** Analog swipe/drag steering axis in [-1, +1]: -1 left (+X), +1 right (-X). */
  dragSteerAxis: number;
  boostHeld: boolean;
}

export interface GameUIController {
  setAppMode(mode: 'game' | 'cinema'): void;
  setMuted(muted: boolean): void;
  update(snapshot: GameSnapshot, dt: number): void;
  getTouchInput(): TouchInputState;
  dispose(): void;
}

type CalloutTone = 'gold' | 'green' | 'amber' | 'rose' | 'sky' | 'crimson';

interface PooledToast {
  el: HTMLDivElement;
  age: number;
  duration: number;
  active: boolean;
}

const CAMERA_LABELS: Record<GameCameraMode, string> = {
  chase: 'Chase Cam (C)',
  hero: 'Hero Cam (C)',
  wheel: 'Wheel Cam (C)'
};

const HEART_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.6c-.4 0-.8-.15-1.1-.43C6.15 15.86 3 12.92 3 9.15 3 6.26 5.22 4 8.05 4c1.6 0 3.12.76 3.95 1.98C12.83 4.76 14.35 4 15.95 4 18.78 4 21 6.26 21 9.15c0 3.77-3.15 6.71-7.9 11.02-.3.28-.7.43-1.1.43z"/></svg>`;
const SOUND_ON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.5a9.2 9.2 0 0 1 0 13"/></svg>`;
const SOUND_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
const CAMERA_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.3-1.8a1.5 1.5 0 0 1 1.2-.6h2a1.5 1.5 0 0 1 1.2.6L15.5 6h2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8z"/><circle cx="12" cy="12.5" r="3.2"/></svg>`;
const PAUSE_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.4" height="14" rx="1.6"/><rect x="13.6" y="5" width="4.4" height="14" rx="1.6"/></svg>`;
const PLAY_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.5 5.4c0-1.15 1.25-1.86 2.24-1.27l10.2 6.1c.96.57.96 1.97 0 2.54l-10.2 6.1c-.99.59-2.24-.12-2.24-1.27V5.4z"/></svg>`;
const FILM_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4"/></svg>`;
const BOLT_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 2.5L4.8 13.4c-.5.63-.05 1.6.76 1.6H11l-1.1 6.5c-.16.92 1.03 1.44 1.62.7l8.7-10.9c.5-.63.05-1.6-.76-1.6H14l1.1-6.5c.16-.92-1.03-1.44-1.6-.7z"/></svg>`;
const TROPHY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4.5a1.5 1.5 0 0 0-1.5 1.5v1A3.5 3.5 0 0 0 6.5 12H7"/><path d="M17 6h2.5A1.5 1.5 0 0 1 21 7.5v1a3.5 3.5 0 0 1-3.5 3.5H17"/><path d="M12 14v4"/><path d="M8.5 20h7"/></svg>`;
const BELL_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 16v-5a6 6 0 1 0-12 0v5l-2 2h16l-2-2z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`;
const ARROW_LEFT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`;
const ARROW_RIGHT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;
const HOP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V6"/><path d="M6.5 11.5L12 6l5.5 5.5"/></svg>`;

const UI_CSS = `
.rr-root {
  --rr-cream: rgba(255, 248, 234, 0.93);
  --rr-cream-soft: rgba(255, 246, 228, 0.84);
  --rr-cream-solid: #fff7e6;
  --rr-sand: rgba(239, 223, 194, 0.72);
  --rr-espresso: #2c1d11;
  --rr-mocha: #66472e;
  --rr-muted: #8c6b4d;
  --rr-border: rgba(124, 83, 44, 0.24);
  --rr-border-strong: rgba(124, 83, 44, 0.36);
  --rr-leaf: #3ca04b;
  --rr-leaf-deep: #247233;
  --rr-leaf-edge: #1a5425;
  --rr-gold: #f5ab28;
  --rr-gold-deep: #d9770c;
  --rr-gold-glow: rgba(247, 179, 54, 0.55);
  --rr-crimson: #e0463d;
  --rr-mint: #3bb6a6;
  --rr-font-display: 'Avenir Next', 'Trebuchet MS', 'Hiragino Maru Gothic ProN', ui-rounded, 'SF Pro Rounded', system-ui, -apple-system, sans-serif;
  --rr-font-body: 'Avenir Next', system-ui, -apple-system, 'Segoe UI', sans-serif;

  position: fixed;
  inset: 0;
  z-index: 15;
  pointer-events: none;
  font-family: var(--rr-font-body);
  color: var(--rr-espresso);
  -webkit-font-smoothing: antialiased;
}

.rr-root button {
  font-family: var(--rr-font-display);
  pointer-events: auto;
  cursor: pointer;
  border: none;
  outline: none;
  touch-action: manipulation;
}

.rr-root button:focus-visible {
  box-shadow: 0 0 0 3px #fff7e6, 0 0 0 6px var(--rr-gold-deep);
}

.rr-hidden {
  display: none !important;
}

/* --- Edge feedback overlays (hit flash + turbo boost golden sheen) --- */
.rr-flash {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(ellipse at center, rgba(224, 70, 61, 0) 48%, rgba(212, 49, 38, 0.58) 100%);
  transition: opacity 70ms linear;
}

.rr-boost-vignette {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(ellipse at center, rgba(255, 206, 94, 0) 56%, rgba(248, 176, 46, 0.34) 100%);
  transition: opacity 180ms ease-out;
}

/* --- TITLE OVERLAY (hero frog stays bright & unobstructed!) --- */
.rr-title {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  padding: clamp(20px, 4vw, 56px);
  padding-bottom: 72px;
  pointer-events: none;
  background: linear-gradient(
    96deg,
    rgba(36, 22, 12, 0.42) 0%,
    rgba(36, 22, 12, 0.16) 36%,
    rgba(36, 22, 12, 0) 64%
  );
}

.rr-title-card {
  pointer-events: auto;
  width: min(368px, calc(100vw - 36px));
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  border-radius: 26px;
  padding: 26px 26px 22px;
  box-shadow:
    0 20px 44px rgba(34, 20, 9, 0.28),
    0 3px 10px rgba(34, 20, 9, 0.12),
    inset 0 2px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.rr-kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--rr-leaf-deep);
  background: rgba(60, 160, 75, 0.13);
  border: 1px solid rgba(60, 160, 75, 0.24);
  padding: 4px 10px;
  border-radius: 999px;
  margin-bottom: 10px;
}

.rr-kicker-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--rr-gold);
  box-shadow: 0 0 0 2px rgba(245, 171, 40, 0.35);
}

.rr-logo {
  font-family: var(--rr-font-display);
  font-size: clamp(36px, 4.4vw, 48px);
  font-weight: 900;
  line-height: 0.96;
  letter-spacing: -0.02em;
  color: var(--rr-espresso);
  text-shadow: 0 2px 0 rgba(245, 171, 40, 0.35);
}

.rr-logo-accent {
  color: var(--rr-leaf-deep);
}

.rr-subtitle {
  margin-top: 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--rr-mocha);
  letter-spacing: 0.01em;
}

.rr-best-badge {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-top: 14px;
  padding: 6px 12px;
  border-radius: 999px;
  background: linear-gradient(180deg, #fff2c6 0%, #fde39d 100%);
  border: 1px solid rgba(217, 119, 12, 0.32);
  color: #7c4204;
  font-family: var(--rr-font-display);
  font-size: 13px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
}

.rr-best-badge svg {
  width: 15px;
  height: 15px;
  color: var(--rr-gold-deep);
}

.rr-title-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 18px;
}

.rr-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  padding: 14px 20px;
  border-radius: 16px;
  font-size: 18px;
  font-weight: 900;
  letter-spacing: 0.05em;
  color: #fffdf5;
  background: linear-gradient(180deg, #52b855 0%, #2f8c3f 56%, #247233 100%);
  border: 1.5px solid rgba(255, 232, 166, 0.45);
  box-shadow:
    0 5px 0 var(--rr-leaf-edge),
    0 10px 22px rgba(36, 114, 51, 0.35),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.42);
  transition: transform 110ms ease, filter 130ms ease, box-shadow 110ms ease;
}

.rr-btn-primary:hover {
  filter: brightness(1.06);
  transform: translateY(-1px);
  box-shadow:
    0 6px 0 var(--rr-leaf-edge),
    0 13px 26px rgba(36, 114, 51, 0.4),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.5);
}

.rr-btn-primary:active {
  transform: translateY(3px);
  box-shadow:
    0 2px 0 var(--rr-leaf-edge),
    0 4px 10px rgba(36, 114, 51, 0.28),
    inset 0 1px 0 rgba(255, 255, 255, 0.3);
}

.rr-btn-primary svg {
  width: 19px;
  height: 19px;
}

.rr-btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 11px 16px;
  border-radius: 14px;
  font-size: 14px;
  font-weight: 700;
  color: var(--rr-espresso);
  background: rgba(244, 231, 206, 0.85);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 3px 0 rgba(124, 83, 44, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.8);
  transition: transform 110ms ease, background 130ms ease, box-shadow 110ms ease;
}

.rr-btn-secondary:hover {
  background: #f9edd5;
  transform: translateY(-1px);
}

.rr-btn-secondary:active {
  transform: translateY(2px);
  box-shadow: 0 1px 0 rgba(124, 83, 44, 0.16);
}

.rr-btn-secondary svg {
  width: 16px;
  height: 16px;
  color: var(--rr-mocha);
}

.rr-keybar {
  position: fixed;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 10px;
  white-space: nowrap;
  padding: 8px 16px;
  border-radius: 999px;
  background: rgba(34, 22, 13, 0.78);
  border: 1px solid rgba(255, 228, 178, 0.24);
  color: #f8eedc;
  font-size: 12.5px;
  font-weight: 600;
  box-shadow: 0 8px 24px rgba(18, 10, 4, 0.34);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  pointer-events: none;
}

.rr-keybar kbd {
  display: inline-block;
  font-family: var(--rr-font-display);
  font-size: 11px;
  font-weight: 800;
  padding: 2px 6px;
  margin-right: 4px;
  border-radius: 6px;
  color: var(--rr-espresso);
  background: linear-gradient(180deg, #fff9ec 0%, #f1dfc0 100%);
  box-shadow: 0 1.5px 0 rgba(44, 29, 17, 0.45);
}

.rr-keybar-sep {
  opacity: 0.4;
}

/* --- IN-GAME HUD (lightweight corner pills only, clear road center!) --- */
.rr-hud {
  position: fixed;
  inset: 0;
  pointer-events: none;
}

.rr-hud-top {
  position: fixed;
  top: max(14px, env(safe-area-inset-top));
  left: max(16px, env(safe-area-inset-left));
  right: max(16px, env(safe-area-inset-right));
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.rr-hud-left,
.rr-hud-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.rr-hud-right {
  justify-content: flex-end;
}

.rr-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 40px;
  padding: 6px 13px;
  border-radius: 999px;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow:
    0 6px 18px rgba(34, 20, 9, 0.18),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.rr-hearts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 11px;
}

.rr-heart {
  width: 21px;
  height: 21px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 220ms cubic-bezier(0.22, 1.4, 0.36, 1), opacity 200ms ease;
}

.rr-heart svg {
  width: 20px;
  height: 20px;
  fill: var(--rr-crimson);
  stroke: #9e221b;
  stroke-width: 1.1;
  filter: drop-shadow(0 1px 1px rgba(158, 34, 27, 0.28));
}

.rr-heart.is-empty {
  opacity: 0.3;
  transform: scale(0.84);
}

.rr-heart.is-empty svg {
  fill: rgba(140, 107, 77, 0.35);
  stroke: var(--rr-mocha);
  filter: none;
}

.rr-heart.is-lost {
  animation: rr-heart-loss 420ms ease-out;
}

.rr-heart.is-healed {
  animation: rr-heart-heal 440ms ease-out;
}

@keyframes rr-heart-loss {
  0% { transform: scale(1.32); }
  35% { transform: scale(0.68) rotate(-14deg); }
  70% { transform: scale(0.95) rotate(6deg); }
  100% { transform: scale(0.84); }
}

@keyframes rr-heart-heal {
  0% { transform: scale(0.65); }
  55% { transform: scale(1.36); }
  100% { transform: scale(1); }
}

.rr-score-pill {
  padding: 5px 15px;
  gap: 6px;
}

.rr-score-pill.is-bump {
  animation: rr-pill-bump 210ms ease-out;
}

@keyframes rr-pill-bump {
  0% { transform: scale(1); }
  45% { transform: scale(1.09); }
  100% { transform: scale(1); }
}

.rr-stat-label {
  font-family: var(--rr-font-display);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--rr-muted);
}

.rr-score-val {
  font-family: var(--rr-font-display);
  font-size: 20px;
  font-weight: 900;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-dist-val {
  font-family: var(--rr-font-display);
  font-size: 15px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--rr-mocha);
}

/* Combo pill with circular SVG decay ring */
.rr-combo-pill {
  padding: 4px 12px 4px 7px;
  background: linear-gradient(180deg, #fff0ba 0%, #ffd56b 100%);
  border-color: rgba(217, 119, 12, 0.45);
  color: #6b3502;
  transition: transform 160ms ease, opacity 160ms ease;
}

.rr-combo-pill.is-hot {
  background: linear-gradient(180deg, #ffd76a 0%, #f59423 100%);
  color: #421b00;
  box-shadow: 0 6px 20px rgba(245, 148, 35, 0.36), inset 0 1.5px 0 rgba(255, 255, 255, 0.72);
}

.rr-combo-pill.is-pop {
  animation: rr-combo-pop 260ms cubic-bezier(0.2, 1.5, 0.4, 1);
}

@keyframes rr-combo-pop {
  0% { transform: scale(0.84); }
  55% { transform: scale(1.16); }
  100% { transform: scale(1); }
}

.rr-combo-ring-wrap {
  position: relative;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rr-combo-ring {
  width: 26px;
  height: 26px;
  transform: rotate(-90deg);
}

.rr-combo-ring-bg {
  fill: none;
  stroke: rgba(107, 53, 2, 0.18);
  stroke-width: 3;
}

.rr-combo-ring-fg {
  fill: none;
  stroke: #b54d04;
  stroke-width: 3;
  stroke-linecap: round;
}

.rr-combo-text {
  font-family: var(--rr-font-display);
  font-size: 16px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

/* Boost meter pill (clickable on desktop/mobile too!) */
.rr-boost-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 6px 18px rgba(34, 20, 9, 0.18), inset 0 1.5px 0 rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  color: var(--rr-espresso);
  transition: transform 120ms ease, box-shadow 180ms ease, border-color 180ms ease;
}

.rr-boost-btn.is-ready {
  border-color: rgba(235, 146, 16, 0.85);
  box-shadow:
    0 0 0 2px rgba(245, 171, 40, 0.34),
    0 6px 20px var(--rr-gold-glow),
    inset 0 1.5px 0 rgba(255, 255, 255, 0.92);
  animation: rr-boost-glow 1.3s ease-in-out infinite;
}

.rr-boost-btn.is-active {
  background: linear-gradient(180deg, #fff2bf 0%, #ffd25c 100%);
  border-color: #d9770c;
  box-shadow: 0 0 24px rgba(245, 171, 40, 0.72);
}

.rr-boost-btn:active {
  transform: scale(0.96);
}

@keyframes rr-boost-glow {
  0%, 100% { box-shadow: 0 0 0 2px rgba(245, 171, 40, 0.28), 0 6px 18px rgba(245, 171, 40, 0.36); }
  50% { box-shadow: 0 0 0 3px rgba(245, 171, 40, 0.56), 0 6px 24px rgba(245, 171, 40, 0.68); }
}

.rr-boost-icon {
  width: 16px;
  height: 16px;
  color: var(--rr-gold-deep);
  flex-shrink: 0;
}

.rr-boost-track {
  position: relative;
  width: 78px;
  height: 10px;
  border-radius: 999px;
  background: rgba(102, 71, 46, 0.18);
  overflow: hidden;
  box-shadow: inset 0 1px 2px rgba(44, 29, 17, 0.2);
}

.rr-boost-fill {
  height: 100%;
  width: 0%;
  border-radius: 999px;
  background: linear-gradient(90deg, #54b856 0%, #f5ab28 62%, #ffdf6e 100%);
  transition: width 60ms linear;
}

.rr-boost-notch {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 35%;
  width: 1.5px;
  background: rgba(44, 29, 17, 0.35);
}

.rr-speed-pill {
  padding: 6px 12px;
  gap: 4px;
}

.rr-speed-val {
  font-family: var(--rr-font-display);
  font-size: 15px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-speed-unit {
  font-size: 11px;
  font-weight: 700;
  color: var(--rr-muted);
}

.rr-icon-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.rr-icon-btn {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  color: var(--rr-espresso);
  box-shadow: 0 5px 14px rgba(34, 20, 9, 0.16), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: transform 100ms ease, background 120ms ease;
}

.rr-icon-btn:hover {
  background: #fffcf4;
  transform: translateY(-1px);
}

.rr-icon-btn:active {
  transform: translateY(1px) scale(0.95);
}

.rr-icon-btn.is-muted {
  color: var(--rr-muted);
}

.rr-icon-btn svg {
  width: 18px;
  height: 18px;
}

/* --- Center-upper pooled floating juicy callouts --- */
.rr-callouts {
  position: fixed;
  top: 13.5%;
  left: 50%;
  transform: translateX(-50%);
  width: min(380px, calc(100vw - 32px));
  height: 110px;
  pointer-events: none;
  overflow: visible;
}

.rr-toast {
  position: absolute;
  left: 50%;
  top: 38px;
  transform: translate(-50%, 0) scale(0.86);
  opacity: 0;
  white-space: nowrap;
  padding: 7px 16px;
  border-radius: 999px;
  font-family: var(--rr-font-display);
  font-size: 15px;
  font-weight: 900;
  letter-spacing: 0.04em;
  border: 1.5px solid rgba(255, 255, 255, 0.72);
  box-shadow: 0 8px 22px rgba(28, 16, 6, 0.24);
  will-change: transform, opacity;
  pointer-events: none;
}

.rr-toast[data-tone="gold"] {
  background: linear-gradient(180deg, #fff2b6 0%, #f7b733 100%);
  color: #4f2600;
}

.rr-toast[data-tone="green"] {
  background: linear-gradient(180deg, #dcf8c8 0%, #68c65c 100%);
  color: #15401a;
}

.rr-toast[data-tone="amber"] {
  background: linear-gradient(180deg, #ffe5b4 0%, #f39c38 100%);
  color: #4c2100;
}

.rr-toast[data-tone="rose"] {
  background: linear-gradient(180deg, #ffe2cf 0%, #f59467 100%);
  color: #571908;
}

.rr-toast[data-tone="sky"] {
  background: linear-gradient(180deg, #e1f5ff 0%, #7bc7eb 100%);
  color: #123c54;
}

.rr-toast[data-tone="crimson"] {
  background: linear-gradient(180deg, #ffd4cf 0%, #e5594c 100%);
  color: #4b0c07;
}

/* --- PAUSE & GAME OVER MODAL CARDS --- */
.rr-modal-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(29, 19, 11, 0.38);
  backdrop-filter: blur(5px);
  -webkit-backdrop-filter: blur(5px);
  pointer-events: auto;
}

.rr-card {
  width: min(360px, calc(100vw - 32px));
  background: var(--rr-cream-solid);
  border: 1.5px solid var(--rr-border-strong);
  border-radius: 26px;
  padding: 26px 24px 22px;
  text-align: center;
  box-shadow:
    0 24px 54px rgba(24, 13, 5, 0.36),
    inset 0 2px 0 rgba(255, 255, 255, 0.95);
}

.rr-card-wide {
  width: min(424px, calc(100vw - 32px));
}

.rr-card-title {
  font-family: var(--rr-font-display);
  font-size: 28px;
  font-weight: 900;
  letter-spacing: -0.01em;
  color: var(--rr-espresso);
}

.rr-card-sub {
  margin-top: 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--rr-mocha);
}

.rr-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 20px;
}

/* Game Over Celebration */
.rr-newbest-ribbon {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
  padding: 5px 14px;
  border-radius: 999px;
  background: linear-gradient(180deg, #ffdf6d 0%, #f09719 100%);
  color: #4d2200;
  font-family: var(--rr-font-display);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  box-shadow: 0 4px 14px rgba(240, 151, 25, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.7);
}

.rr-newbest-ribbon svg {
  width: 14px;
  height: 14px;
}

.rr-final-score-box {
  margin-top: 14px;
  padding: 14px 16px;
  border-radius: 18px;
  background: linear-gradient(180deg, #fff3d6 0%, #fae6ba 100%);
  border: 1px solid rgba(217, 119, 12, 0.25);
}

.rr-final-score-val {
  font-family: var(--rr-font-display);
  font-size: 42px;
  font-weight: 900;
  line-height: 1.04;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-final-best-line {
  margin-top: 3px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--rr-mocha);
  font-variant-numeric: tabular-nums;
}

.rr-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  margin-top: 14px;
}

.rr-summary-tile {
  padding: 10px 12px;
  border-radius: 15px;
  background: rgba(242, 228, 202, 0.62);
  border: 1px solid rgba(124, 83, 44, 0.16);
}

.rr-summary-num {
  font-family: var(--rr-font-display);
  font-size: 21px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  color: var(--rr-espresso);
}

.rr-summary-lbl {
  margin-top: 2px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--rr-muted);
}

.rr-gameover-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 18px;
}

/* --- CINEMA MODE MINI-BAR (subtle corner return-to-game pill) --- */
.rr-cinema-bar {
  position: fixed;
  left: max(18px, env(safe-area-inset-left));
  bottom: max(18px, env(safe-area-inset-bottom));
  pointer-events: auto;
}

.rr-cinema-play-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 999px;
  font-size: 13.5px;
  font-weight: 800;
  color: var(--rr-espresso);
  background: var(--rr-cream);
  border: 1.5px solid var(--rr-border);
  box-shadow: 0 8px 22px rgba(22, 12, 4, 0.26), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: transform 110ms ease, background 120ms ease;
}

.rr-cinema-play-btn:hover {
  background: #fffdf5;
  transform: translateY(-1px);
}

.rr-cinema-play-btn:active {
  transform: translateY(1px);
}

.rr-cinema-play-btn svg {
  width: 15px;
  height: 15px;
  color: var(--rr-leaf-deep);
}

/* --- MOBILE / TOUCH CONTROLS (shown on <=820px or coarse pointers) --- */
.rr-touch {
  display: none;
  position: fixed;
  left: max(14px, env(safe-area-inset-left));
  right: max(14px, env(safe-area-inset-right));
  bottom: max(16px, env(safe-area-inset-bottom));
  justify-content: space-between;
  align-items: flex-end;
  pointer-events: none;
}

.rr-touch-steer,
.rr-touch-actions {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  pointer-events: none;
}

.rr-touch-pad {
  width: 58px;
  height: 58px;
  border-radius: 50%;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  background: rgba(255, 248, 234, 0.78);
  border: 1.5px solid rgba(124, 83, 44, 0.34);
  color: var(--rr-espresso);
  box-shadow: 0 6px 18px rgba(28, 16, 6, 0.24), inset 0 1.5px 0 rgba(255, 255, 255, 0.85);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  transition: transform 80ms ease, background 100ms ease;
}

.rr-touch-pad.is-pressed,
.rr-touch-pad:active {
  transform: scale(0.92);
  background: rgba(255, 242, 206, 0.96);
}

.rr-touch-pad svg {
  width: 24px;
  height: 24px;
}

.rr-touch-mini {
  width: 48px;
  height: 48px;
  font-size: 9px;
  font-weight: 900;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.rr-touch-mini svg {
  width: 18px;
  height: 18px;
}

.rr-touch-boost.is-ready {
  background: linear-gradient(180deg, rgba(255, 241, 184, 0.94) 0%, rgba(246, 179, 46, 0.92) 100%);
  border-color: rgba(202, 108, 8, 0.75);
  color: #4f2300;
  box-shadow: 0 0 18px rgba(245, 171, 40, 0.62);
}

.rr-touch-hop {
  width: 68px;
  height: 68px;
  background: linear-gradient(180deg, rgba(84, 187, 88, 0.92) 0%, rgba(42, 134, 58, 0.92) 100%);
  border: 1.5px solid rgba(255, 245, 208, 0.68);
  color: #fffdf4;
  font-size: 10px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  box-shadow: 0 6px 20px rgba(28, 96, 40, 0.36), inset 0 1.5px 0 rgba(255, 255, 255, 0.45);
}

.rr-touch-hop svg {
  width: 22px;
  height: 22px;
}

.rr-touch-bell.is-ring {
  transform: scale(1.1);
  background: #fff0b3;
}

@media (max-width: 820px), (pointer: coarse) {
  .rr-touch {
    display: flex;
  }
}

@media (max-width: 820px) {
  /* Split mobile title so the sunlit riding frog remains wide open in the middle of portrait viewports */
  .rr-title {
    justify-content: space-between;
    align-items: center;
    padding: max(18px, env(safe-area-inset-top)) 16px max(22px, env(safe-area-inset-bottom));
    background: linear-gradient(
      180deg,
      rgba(36, 22, 12, 0.36) 0%,
      rgba(36, 22, 12, 0) 34%,
      rgba(36, 22, 12, 0) 64%,
      rgba(36, 22, 12, 0.42) 100%
    );
  }

  .rr-title-card {
    display: contents;
  }

  .rr-title-header {
    pointer-events: auto;
    width: min(350px, 100%);
    text-align: center;
    background: var(--rr-cream);
    border: 1.5px solid var(--rr-border);
    border-radius: 22px;
    padding: 16px 18px 14px;
    box-shadow: 0 14px 32px rgba(34, 20, 9, 0.25), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }

  .rr-title-footer {
    pointer-events: auto;
    width: min(350px, 100%);
    background: var(--rr-cream);
    border: 1.5px solid var(--rr-border);
    border-radius: 22px;
    padding: 14px 16px;
    box-shadow: 0 14px 32px rgba(34, 20, 9, 0.28), inset 0 1.5px 0 rgba(255, 255, 255, 0.9);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
  }

  .rr-title-actions {
    margin-top: 0;
  }

  .rr-logo {
    font-size: 34px;
  }

  .rr-keybar {
    display: none;
  }

  /* Compact non-overlapping HUD for 390px narrow mobile viewports */
  .rr-hud-top {
    top: max(10px, env(safe-area-inset-top));
    left: max(10px, env(safe-area-inset-left));
    right: max(10px, env(safe-area-inset-right));
    gap: 8px;
  }

  .rr-hud-left {
    max-width: 50%;
    gap: 6px;
  }

  .rr-hud-right {
    max-width: 48%;
    gap: 6px;
  }

  .rr-pill {
    min-height: 34px;
    padding: 4px 10px;
    gap: 5px;
  }

  .rr-hearts {
    padding: 4px 8px;
    gap: 3px;
  }

  .rr-heart {
    width: 17px;
    height: 17px;
  }

  .rr-heart svg {
    width: 16px;
    height: 16px;
  }

  .rr-score-val {
    font-size: 16px;
  }

  .rr-dist-val,
  .rr-speed-val {
    font-size: 13px;
  }

  .rr-boost-btn {
    min-height: 34px;
    padding: 4px 9px;
    gap: 6px;
  }

  .rr-boost-track {
    width: 56px;
    height: 8px;
  }

  .rr-icon-btn {
    width: 34px;
    height: 34px;
  }

  .rr-icon-btn svg {
    width: 15px;
    height: 15px;
  }

  .rr-callouts {
    top: 17%;
  }

  .rr-toast {
    font-size: 13.5px;
    padding: 6px 13px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rr-heart.is-lost,
  .rr-heart.is-healed,
  .rr-score-pill.is-bump,
  .rr-combo-pill.is-pop,
  .rr-boost-btn.is-ready {
    animation: none !important;
  }
}
`;

function formatInt(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

function blurTarget(e: Event): void {
  const el = e.currentTarget as HTMLElement | null;
  el?.blur();
}

export function createGameUI(callbacks: GameUICallbacks): GameUIController {
  // Inject self-contained CSS (zero external CDN fonts or stylesheets!)
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-ribbit-ui', '1');
  styleEl.textContent = UI_CSS;
  document.head.appendChild(styleEl);

  const root = document.createElement('div');
  root.className = 'rr-root';
  root.setAttribute('data-ui', 'root');

  const ringRadius = 10;
  const ringCircumference = 2 * Math.PI * ringRadius;

  root.innerHTML = `
    <div class="rr-flash" data-ui="hit-flash"></div>
    <div class="rr-boost-vignette" data-ui="boost-vignette"></div>

    <!-- TITLE OVERLAY -->
    <section class="rr-title" data-ui="title-overlay" aria-label="Ribbit Ride Title">
      <div class="rr-title-card">
        <div class="rr-title-header">
          <div class="rr-kicker"><span class="rr-kicker-dot"></span>Sunlit Cycling Run</div>
          <h1 class="rr-logo">RIBBIT <span class="rr-logo-accent">RIDE</span></h1>
          <p class="rr-subtitle">Morning Cobblestone Run</p>
          <div class="rr-best-badge rr-hidden" data-ui="title-best">
            ${TROPHY_SVG}
            <span>BEST <strong data-ui="title-best-val">0</strong></span>
          </div>
        </div>
        <div class="rr-title-footer">
          <div class="rr-title-actions">
            <button type="button" class="rr-btn-primary" data-ui="btn-play">
              ${PLAY_SVG}
              <span>PLAY</span>
            </button>
            <button type="button" class="rr-btn-secondary" data-ui="btn-watch-cinema">
              ${FILM_SVG}
              <span>Watch Cinema</span>
            </button>
          </div>
        </div>
      </div>
      <div class="rr-keybar" data-ui="title-keybar" aria-hidden="true">
        <span><kbd>←</kbd><kbd>→</kbd>Steer</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>Space</kbd>Hop</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>B</kbd>Bell</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>Shift</kbd>Boost</span>
        <span class="rr-keybar-sep">·</span>
        <span><kbd>F</kbd>Ribbit</span>
      </div>
    </section>

    <!-- IN-GAME HUD -->
    <div class="rr-hud rr-hidden" data-ui="hud">
      <div class="rr-hud-top">
        <div class="rr-hud-left">
          <div class="rr-pill rr-hearts" data-ui="hud-hearts" aria-label="Hearts">
            <span class="rr-heart" data-heart="0">${HEART_SVG}</span>
            <span class="rr-heart" data-heart="1">${HEART_SVG}</span>
            <span class="rr-heart" data-heart="2">${HEART_SVG}</span>
          </div>
          <div class="rr-pill rr-score-pill" data-ui="hud-score-pill">
            <span class="rr-stat-label">Score</span>
            <span class="rr-score-val" data-ui="hud-score">0</span>
          </div>
          <div class="rr-pill" data-ui="hud-dist-pill">
            <span class="rr-dist-val" data-ui="hud-distance">0 m</span>
          </div>
          <div class="rr-pill rr-combo-pill rr-hidden" data-ui="hud-combo">
            <span class="rr-combo-ring-wrap">
              <svg class="rr-combo-ring" viewBox="0 0 26 26" aria-hidden="true">
                <circle class="rr-combo-ring-bg" cx="13" cy="13" r="${ringRadius}" />
                <circle
                  class="rr-combo-ring-fg"
                  data-ui="hud-combo-ring"
                  cx="13"
                  cy="13"
                  r="${ringRadius}"
                  stroke-dasharray="${ringCircumference.toFixed(2)}"
                  stroke-dashoffset="0"
                />
              </svg>
            </span>
            <span class="rr-combo-text" data-ui="hud-combo-val">x2</span>
          </div>
        </div>

        <div class="rr-hud-right">
          <button
            type="button"
            class="rr-boost-btn"
            data-ui="hud-boost"
            title="Turbo Boost (Shift)"
            aria-label="Turbo Boost"
          >
            <span class="rr-boost-icon">${BOLT_SVG}</span>
            <span class="rr-boost-track">
              <span class="rr-boost-fill" data-ui="hud-boost-fill"></span>
              <span class="rr-boost-notch"></span>
            </span>
          </button>
          <div class="rr-pill rr-speed-pill" data-ui="hud-speed-pill">
            <span class="rr-speed-val" data-ui="hud-speed">21</span>
            <span class="rr-speed-unit">km/h</span>
          </div>
          <div class="rr-icon-group">
            <button type="button" class="rr-icon-btn" data-ui="btn-mute" title="Toggle Sound (M)" aria-label="Toggle Sound">
              ${SOUND_ON_SVG}
            </button>
            <button type="button" class="rr-icon-btn" data-ui="btn-camera" title="Chase Cam (C)" aria-label="Cycle Camera">
              ${CAMERA_SVG}
            </button>
            <button type="button" class="rr-icon-btn" data-ui="btn-pause" title="Pause (P / Esc)" aria-label="Pause Game">
              ${PAUSE_SVG}
            </button>
          </div>
        </div>
      </div>

      <!-- Center-upper pooled callout toasts -->
      <div class="rr-callouts" data-ui="hud-callouts" aria-live="polite"></div>

      <!-- Mobile / touch controls (<=820px or coarse pointer) -->
      <div class="rr-touch" data-ui="touch-controls">
        <div class="rr-touch-steer">
          <button type="button" class="rr-touch-pad" data-ui="touch-left" data-ui-control="1" aria-label="Steer Left">
            ${ARROW_LEFT_SVG}
          </button>
          <button type="button" class="rr-touch-pad" data-ui="touch-right" data-ui-control="1" aria-label="Steer Right">
            ${ARROW_RIGHT_SVG}
          </button>
        </div>
        <div class="rr-touch-actions">
          <button type="button" class="rr-touch-pad rr-touch-mini rr-touch-bell" data-ui="touch-bell" data-ui-control="1" aria-label="Ring Bell">
            ${BELL_SVG}
            <span>Bell</span>
          </button>
          <button type="button" class="rr-touch-pad rr-touch-mini rr-touch-boost" data-ui="touch-boost" data-ui-control="1" aria-label="Turbo Boost">
            ${BOLT_SVG}
            <span>Boost</span>
          </button>
          <button type="button" class="rr-touch-pad rr-touch-hop" data-ui="touch-hop" data-ui-control="1" aria-label="Bunny Hop">
            ${HOP_SVG}
            <span>Hop</span>
          </button>
        </div>
      </div>
    </div>

    <!-- PAUSE OVERLAY -->
    <section class="rr-modal-backdrop rr-hidden" data-ui="pause-overlay" role="dialog" aria-modal="true" aria-label="Game Paused">
      <div class="rr-card">
        <h2 class="rr-card-title">Paused</h2>
        <p class="rr-card-sub">Catch your breath on the cobblestones</p>
        <div class="rr-stack">
          <button type="button" class="rr-btn-primary" data-ui="btn-resume">
            ${PLAY_SVG}
            <span>Resume</span>
          </button>
          <button type="button" class="rr-btn-secondary" data-ui="btn-pause-restart">Restart Run</button>
          <button type="button" class="rr-btn-secondary" data-ui="btn-pause-mute">Sound: On</button>
          <button type="button" class="rr-btn-secondary" data-ui="btn-pause-cinema">
            ${FILM_SVG}
            <span>Watch Cinema</span>
          </button>
        </div>
      </div>
    </section>

    <!-- GAME OVER CARD -->
    <section class="rr-modal-backdrop rr-hidden" data-ui="gameover-overlay" role="dialog" aria-modal="true" aria-label="Morning Run Summary">
      <div class="rr-card rr-card-wide">
        <div class="rr-newbest-ribbon rr-hidden" data-ui="go-newbest">
          ${TROPHY_SVG}
          <span>New Best!</span>
        </div>
        <h2 class="rr-card-title">Morning Run Complete</h2>
        <p class="rr-card-sub">What a ride down the sunlit avenue</p>

        <div class="rr-final-score-box">
          <div class="rr-stat-label">Final Score</div>
          <div class="rr-final-score-val" data-ui="go-score">0</div>
          <div class="rr-final-best-line" data-ui="go-best">Best: 0</div>
        </div>

        <div class="rr-summary-grid">
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-distance">0 m</div>
            <div class="rr-summary-lbl">Distance</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-apples">0</div>
            <div class="rr-summary-lbl">Apples</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-pigeons">0</div>
            <div class="rr-summary-lbl">Pigeons Flushed</div>
          </div>
          <div class="rr-summary-tile">
            <div class="rr-summary-num" data-ui="go-combo">x1</div>
            <div class="rr-summary-lbl">Max Combo</div>
          </div>
        </div>

        <div class="rr-gameover-actions">
          <button type="button" class="rr-btn-primary" data-ui="btn-ride-again">
            ${PLAY_SVG}
            <span>RIDE AGAIN</span>
          </button>
          <button type="button" class="rr-btn-secondary" data-ui="btn-title">Title</button>
        </div>
      </div>
    </section>

    <!-- CINEMA MODE MINI-BAR -->
    <div class="rr-cinema-bar rr-hidden" data-ui="cinema-bar">
      <button type="button" class="rr-cinema-play-btn" data-ui="btn-play-from-cinema">
        ${PLAY_SVG}
        <span>Play Game</span>
      </button>
    </div>
  `;

  document.body.appendChild(root);

  // Cache DOM references once (zero per-frame querySelector!)
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(`[data-ui="${sel}"]`) as T;

  const flashEl = q<HTMLDivElement>('hit-flash');
  const boostVigEl = q<HTMLDivElement>('boost-vignette');

  const titleOverlay = q<HTMLElement>('title-overlay');
  const titleBestBadge = q<HTMLDivElement>('title-best');
  const titleBestVal = q<HTMLElement>('title-best-val');
  const playBtn = q<HTMLButtonElement>('btn-play');
  const watchCinemaBtn = q<HTMLButtonElement>('btn-watch-cinema');

  const hudEl = q<HTMLDivElement>('hud');
  const heartEls = Array.from(root.querySelectorAll<HTMLSpanElement>('[data-heart]'));
  const scorePillEl = q<HTMLDivElement>('hud-score-pill');
  const scoreValEl = q<HTMLSpanElement>('hud-score');
  const distValEl = q<HTMLSpanElement>('hud-distance');
  const comboPillEl = q<HTMLDivElement>('hud-combo');
  const comboRingEl = root.querySelector('[data-ui="hud-combo-ring"]') as SVGCircleElement;
  const comboValEl = q<HTMLSpanElement>('hud-combo-val');
  const boostBtnEl = q<HTMLButtonElement>('hud-boost');
  const boostFillEl = q<HTMLSpanElement>('hud-boost-fill');
  const speedValEl = q<HTMLSpanElement>('hud-speed');
  const muteBtnEl = q<HTMLButtonElement>('btn-mute');
  const cameraBtnEl = q<HTMLButtonElement>('btn-camera');
  const pauseBtnEl = q<HTMLButtonElement>('btn-pause');
  const calloutsWrap = q<HTMLDivElement>('hud-callouts');

  const touchLeftBtn = q<HTMLButtonElement>('touch-left');
  const touchRightBtn = q<HTMLButtonElement>('touch-right');
  const touchBellBtn = q<HTMLButtonElement>('touch-bell');
  const touchBoostBtn = q<HTMLButtonElement>('touch-boost');
  const touchHopBtn = q<HTMLButtonElement>('touch-hop');

  const pauseOverlay = q<HTMLElement>('pause-overlay');
  const resumeBtn = q<HTMLButtonElement>('btn-resume');
  const pauseRestartBtn = q<HTMLButtonElement>('btn-pause-restart');
  const pauseMuteBtn = q<HTMLButtonElement>('btn-pause-mute');
  const pauseCinemaBtn = q<HTMLButtonElement>('btn-pause-cinema');

  const gameOverOverlay = q<HTMLElement>('gameover-overlay');
  const goNewBestEl = q<HTMLDivElement>('go-newbest');
  const goScoreEl = q<HTMLDivElement>('go-score');
  const goBestEl = q<HTMLDivElement>('go-best');
  const goDistEl = q<HTMLDivElement>('go-distance');
  const goApplesEl = q<HTMLDivElement>('go-apples');
  const goPigeonsEl = q<HTMLDivElement>('go-pigeons');
  const goComboEl = q<HTMLDivElement>('go-combo');
  const rideAgainBtn = q<HTMLButtonElement>('btn-ride-again');
  const backTitleBtn = q<HTMLButtonElement>('btn-title');

  const cinemaBar = q<HTMLDivElement>('cinema-bar');
  const playFromCinemaBtn = q<HTMLButtonElement>('btn-play-from-cinema');

  // Pre-allocate pooled floating callout elements (ZERO per-event DOM churn!)
  const TOAST_POOL_SIZE = 6;
  const toastPool: PooledToast[] = [];
  for (let i = 0; i < TOAST_POOL_SIZE; i++) {
    const el = document.createElement('div');
    el.className = 'rr-toast';
    calloutsWrap.appendChild(el);
    toastPool.push({ el, age: 0, duration: 1.05, active: false });
  }
  let toastCursor = 0;

  function spawnToast(text: string, tone: CalloutTone, duration = 1.05): void {
    const slot = toastPool[toastCursor];
    toastCursor = (toastCursor + 1) % TOAST_POOL_SIZE;
    slot.el.textContent = text;
    slot.el.setAttribute('data-tone', tone);
    slot.age = 0;
    slot.duration = duration;
    slot.active = true;
    slot.el.style.opacity = '1';
    slot.el.style.transform = 'translate(-50%, 0px) scale(0.86)';
  }

  function clearToasts(): void {
    for (const slot of toastPool) {
      slot.active = false;
      slot.age = 0;
      slot.el.style.opacity = '0';
    }
  }

  // UI cached state to avoid redundant DOM writes
  let appMode: 'game' | 'cinema' = 'game';
  let lastPhase: GamePhase | null = null;
  let lastCameraMode: GameCameraMode | null = null;
  let lastHearts = MAX_HEARTS;
  let lastCombo = 1;
  let lastScoreTarget = 0;
  let displayedScore = 0;
  let lastRenderedScoreText = '';
  let lastRenderedDistText = '';
  let lastRenderedSpeedText = '';
  let lastRenderedTitleBest = -1;
  let lastBoostPct = -1;
  let lastBoostReady = false;
  let lastBoostActive = false;
  let mutedState = false;
  let scoreBumpTimer = 0;
  let comboPopTimer = 0;

  // Touch & swipe steering state
  const touchState: TouchInputState = {
    steerLeft: false,
    steerRight: false,
    dragSteerAxis: 0,
    boostHeld: false
  };

  let leftPointerId: number | null = null;
  let rightPointerId: number | null = null;
  let boostPointerId: number | null = null;

  // Stage swipe/drag steering tracking
  let swipePointerId: number | null = null;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeStartTime = 0;
  let swipeJumped = false;

  const cleanups: Array<() => void> = [];
  function on<K extends keyof HTMLElementEventMap>(
    el: EventTarget,
    type: K | string,
    handler: EventListener,
    options?: AddEventListenerOptions
  ): void {
    el.addEventListener(type, handler, options);
    cleanups.push(() => el.removeEventListener(type, handler, options));
  }

  // Wire primary buttons
  on(playBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onPlay();
  });
  on(watchCinemaBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onWatchCinema();
  });
  on(muteBtnEl, 'click', (e) => {
    blurTarget(e);
    setMuted(callbacks.onToggleMute());
  });
  on(cameraBtnEl, 'click', (e) => {
    blurTarget(e);
    callbacks.onCycleCamera();
  });
  on(pauseBtnEl, 'click', (e) => {
    blurTarget(e);
    callbacks.onPause();
  });
  on(boostBtnEl, 'click', (e) => {
    blurTarget(e);
    callbacks.onTouchBoost();
  });
  on(resumeBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onResume();
  });
  on(pauseRestartBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onRestart();
  });
  on(pauseMuteBtn, 'click', (e) => {
    blurTarget(e);
    setMuted(callbacks.onToggleMute());
  });
  on(pauseCinemaBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onWatchCinema();
  });
  on(rideAgainBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onRestart();
  });
  on(backTitleBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onReturnToTitle();
  });
  on(playFromCinemaBtn, 'click', (e) => {
    blurTarget(e);
    callbacks.onPlayGameFromCinema();
  });

  // Wire tactile multi-touch pads
  on(touchLeftBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    leftPointerId = e.pointerId;
    touchState.steerLeft = true;
    touchLeftBtn.classList.add('is-pressed');
    try {
      touchLeftBtn.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  const releaseLeft = (ev: Event) => {
    const e = ev as PointerEvent;
    if (leftPointerId !== null && e.pointerId !== leftPointerId) return;
    leftPointerId = null;
    touchState.steerLeft = false;
    touchLeftBtn.classList.remove('is-pressed');
  };
  on(touchLeftBtn, 'pointerup', releaseLeft);
  on(touchLeftBtn, 'pointercancel', releaseLeft);

  on(touchRightBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    rightPointerId = e.pointerId;
    touchState.steerRight = true;
    touchRightBtn.classList.add('is-pressed');
    try {
      touchRightBtn.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  const releaseRight = (ev: Event) => {
    const e = ev as PointerEvent;
    if (rightPointerId !== null && e.pointerId !== rightPointerId) return;
    rightPointerId = null;
    touchState.steerRight = false;
    touchRightBtn.classList.remove('is-pressed');
  };
  on(touchRightBtn, 'pointerup', releaseRight);
  on(touchRightBtn, 'pointercancel', releaseRight);

  on(touchHopBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    touchHopBtn.classList.add('is-pressed');
    callbacks.onTouchJump();
  });
  const releaseHop = () => touchHopBtn.classList.remove('is-pressed');
  on(touchHopBtn, 'pointerup', releaseHop);
  on(touchHopBtn, 'pointercancel', releaseHop);

  on(touchBellBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    touchBellBtn.classList.add('is-pressed');
    callbacks.onTouchBell();
  });
  const releaseBell = () => touchBellBtn.classList.remove('is-pressed');
  on(touchBellBtn, 'pointerup', releaseBell);
  on(touchBellBtn, 'pointercancel', releaseBell);

  on(touchBoostBtn, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    e.preventDefault();
    boostPointerId = e.pointerId;
    touchState.boostHeld = true;
    touchBoostBtn.classList.add('is-pressed');
    callbacks.onTouchBoost();
    try {
      touchBoostBtn.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  const releaseBoost = (ev: Event) => {
    const e = ev as PointerEvent;
    if (boostPointerId !== null && e.pointerId !== boostPointerId) return;
    boostPointerId = null;
    touchState.boostHeld = false;
    touchBoostBtn.classList.remove('is-pressed');
  };
  on(touchBoostBtn, 'pointerup', releaseBoost);
  on(touchBoostBtn, 'pointercancel', releaseBoost);

  // Canvas swipe / drag steering + flick-up bunny hop on touch or mouse drag during playing phase
  on(window, 'pointerdown', (ev) => {
    const e = ev as PointerEvent;
    if (appMode !== 'game' || lastPhase !== 'playing') return;
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, [data-ui-control]')) return;
    if (swipePointerId !== null) return;
    swipePointerId = e.pointerId;
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
    swipeStartTime = performance.now();
    swipeJumped = false;
    touchState.dragSteerAxis = 0;
  });

  on(window, 'pointermove', (ev) => {
    const e = ev as PointerEvent;
    if (swipePointerId === null || e.pointerId !== swipePointerId) return;
    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    // Smooth analog horizontal steer: 78px drag reaches full steer authority
    const rawAxis = Math.max(-1, Math.min(1, dx / 78));
    touchState.dragSteerAxis = Math.abs(rawAxis) < 0.08 ? 0 : rawAxis;
    // Quick upward flick triggers bunny-hop!
    if (!swipeJumped && dy < -48 && Math.abs(dy) > Math.abs(dx) * 1.15) {
      swipeJumped = true;
      callbacks.onTouchJump();
    }
  });

  const endSwipe = (ev: Event) => {
    const e = ev as PointerEvent;
    if (swipePointerId === null || e.pointerId !== swipePointerId) return;
    const dtMs = performance.now() - swipeStartTime;
    const dx = Math.abs(e.clientX - swipeStartX);
    const dy = Math.abs(e.clientY - swipeStartY);
    // Crisp short tap on upper screen can wave/ribbit? Keep taps clean so accidental taps don't misfire.
    if (dtMs < 180 && dx < 12 && dy < 12 && e.clientY < window.innerHeight * 0.65) {
      callbacks.onTouchWave();
    }
    swipePointerId = null;
    touchState.dragSteerAxis = 0;
  };
  on(window, 'pointerup', endSwipe);
  on(window, 'pointercancel', endSwipe);

  function resetTouchState(): void {
    leftPointerId = null;
    rightPointerId = null;
    boostPointerId = null;
    swipePointerId = null;
    touchState.steerLeft = false;
    touchState.steerRight = false;
    touchState.dragSteerAxis = 0;
    touchState.boostHeld = false;
    touchLeftBtn.classList.remove('is-pressed');
    touchRightBtn.classList.remove('is-pressed');
    touchHopBtn.classList.remove('is-pressed');
    touchBellBtn.classList.remove('is-pressed');
    touchBoostBtn.classList.remove('is-pressed');
  }

  function syncVisibility(): void {
    if (appMode === 'cinema') {
      titleOverlay.classList.add('rr-hidden');
      hudEl.classList.add('rr-hidden');
      pauseOverlay.classList.add('rr-hidden');
      gameOverOverlay.classList.add('rr-hidden');
      cinemaBar.classList.remove('rr-hidden');
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      resetTouchState();
      return;
    }

    cinemaBar.classList.add('rr-hidden');
    const phase = lastPhase ?? 'title';
    titleOverlay.classList.toggle('rr-hidden', phase !== 'title');
    hudEl.classList.toggle('rr-hidden', phase !== 'playing' && phase !== 'paused');
    pauseOverlay.classList.toggle('rr-hidden', phase !== 'paused');
    gameOverOverlay.classList.toggle('rr-hidden', phase !== 'gameover');

    if (phase !== 'playing') {
      resetTouchState();
    }
  }

  function setAppMode(mode: 'game' | 'cinema'): void {
    if (appMode === mode) return;
    appMode = mode;
    if (mode === 'cinema') {
      clearToasts();
    }
    syncVisibility();
  }

  function setMuted(muted: boolean): void {
    mutedState = muted;
    muteBtnEl.innerHTML = muted ? SOUND_OFF_SVG : SOUND_ON_SVG;
    muteBtnEl.classList.toggle('is-muted', muted);
    muteBtnEl.title = muted ? 'Unmute Sound (M)' : 'Mute Sound (M)';
    pauseMuteBtn.textContent = muted ? 'Sound: Off' : 'Sound: On';
  }

  function handleEventCallout(ev: GameEvent): void {
    switch (ev.type) {
      case 'pigeon_flush': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}PIGEON FLUSH!`, 'gold', 1.15);
        break;
      }
      case 'clean_hop': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}CLEAN HOP!`, 'green', 1.0);
        break;
      }
      case 'near_miss': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}CLOSE CALL!`, 'amber', 1.0);
        break;
      }
      case 'wave': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}RIBBIT!`, 'green', 0.95);
        break;
      }
      case 'boost': {
        spawnToast(ev.label ?? 'TURBO BOOST!', 'gold', 1.2);
        break;
      }
      case 'croissant': {
        if (ev.healed) {
          spawnToast(ev.label ?? 'CROISSANT +HEART!', 'rose', 1.25);
        } else {
          const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
          spawnToast(ev.label ?? `${pts}CROISSANT!`, 'gold', 1.15);
        }
        break;
      }
      case 'puddle_splash': {
        spawnToast(ev.label ?? 'SPLASH!', 'sky', 0.85);
        break;
      }
      case 'ramp_launch': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}BIG AIR!`, 'gold', 1.2);
        break;
      }
      case 'spring_bounce': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}BOING!`, 'green', 1.1);
        break;
      }
      case 'speed_pad': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}SPEED PAD!`, 'amber', 1.0);
        break;
      }
      case 'ring_through': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}SKY HOOP!`, 'gold', 1.25);
        break;
      }
      case 'bridge_ride': {
        const pts = ev.points ? `+${formatInt(ev.points)} ` : '';
        spawnToast(ev.label ?? `${pts}SKY BRIDGE!`, 'amber', 1.15);
        break;
      }
      case 'hit': {
        spawnToast(ev.label ?? 'OUCH!', 'crimson', 0.95);
        break;
      }
      case 'apple': {
        scoreBumpTimer = 0.22;
        scorePillEl.classList.remove('is-bump');
        void scorePillEl.offsetWidth;
        scorePillEl.classList.add('is-bump');
        break;
      }
      default:
        break;
    }
  }

  function update(snapshot: GameSnapshot, dt: number): void {
    if (appMode === 'cinema') return;

    const { phase, stats, events, cameraMode, bellPulse } = snapshot;

    // 1. Phase transition handling
    if (phase !== lastPhase) {
      const prevPhase = lastPhase;
      lastPhase = phase;
      syncVisibility();

      if (phase === 'playing' && prevPhase !== 'paused') {
        clearToasts();
        displayedScore = stats.score;
        lastScoreTarget = stats.score;
        lastHearts = stats.hearts;
        lastCombo = stats.combo;
      }

      if (phase === 'gameover') {
        const beatBest = Boolean(stats.isNewBest);
        goNewBestEl.classList.toggle('rr-hidden', !beatBest);
        goScoreEl.textContent = formatInt(stats.score);
        goBestEl.textContent = `Best: ${formatInt(Math.max(stats.highScore, stats.score))}`;
        goDistEl.textContent = `${formatInt(stats.distance)} m`;
        goApplesEl.textContent = formatInt(stats.apples);
        goPigeonsEl.textContent = formatInt(stats.pigeonsFlushed);
        goComboEl.textContent = `x${Math.max(1, stats.maxCombo)}`;
      }
    }

    // 2. Title screen high score badge
    if (phase === 'title') {
      const hs = Math.round(stats.highScore);
      if (hs !== lastRenderedTitleBest) {
        lastRenderedTitleBest = hs;
        titleBestBadge.classList.toggle('rr-hidden', hs <= 0);
        if (hs > 0) {
          titleBestVal.textContent = formatInt(hs);
        }
      }
      flashEl.style.opacity = '0';
      boostVigEl.style.opacity = '0';
      return;
    }

    // 3. Process discrete gameplay events into pooled callouts
    if (events.length > 0 && phase === 'playing') {
      for (let i = 0; i < events.length; i++) {
        handleEventCallout(events[i]);
      }
    }

    // 4. Animate pooled callout toasts smoothly (zero allocations!)
    let activeOrder = 0;
    for (let i = 0; i < TOAST_POOL_SIZE; i++) {
      const slot = toastPool[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.duration) {
        slot.active = false;
        slot.el.style.opacity = '0';
        continue;
      }
      const p = slot.age / slot.duration;
      const enter = Math.min(1, p / 0.16);
      const exit = p > 0.72 ? 1 - (p - 0.72) / 0.28 : 1;
      const scale = 0.84 + 0.16 * (1 - Math.pow(1 - enter, 3));
      const riseY = -p * 36 - activeOrder * 42;
      slot.el.style.opacity = (enter * exit).toFixed(3);
      slot.el.style.transform = `translate(-50%, ${riseY.toFixed(1)}px) scale(${scale.toFixed(3)})`;
      activeOrder++;
    }

    // 5. Screen edge impact flash & turbo boost golden vignette
    const flashOpacity = phase === 'playing' ? Math.max(0, Math.min(1, stats.hitFlash)) * 0.72 : 0;
    flashEl.style.opacity = flashOpacity > 0.005 ? flashOpacity.toFixed(3) : '0';

    const boostGlowOpacity = phase === 'playing' && stats.boostActive > 0 ? Math.min(1, stats.boostActive * 1.4) : 0;
    boostVigEl.style.opacity = boostGlowOpacity > 0.005 ? boostGlowOpacity.toFixed(3) : '0';

    // 6. Hearts with loss / heal pulse
    if (stats.hearts !== lastHearts) {
      const lost = stats.hearts < lastHearts;
      for (let i = 0; i < heartEls.length; i++) {
        const el = heartEls[i];
        const filled = i < stats.hearts;
        const wasFilled = i < lastHearts;
        el.classList.toggle('is-empty', !filled);
        el.classList.remove('is-lost', 'is-healed');
        if (lost && wasFilled && !filled) {
          void el.offsetWidth;
          el.classList.add('is-lost');
        } else if (!lost && !wasFilled && filled) {
          void el.offsetWidth;
          el.classList.add('is-healed');
        }
      }
      lastHearts = stats.hearts;
    } else {
      for (let i = 0; i < heartEls.length; i++) {
        heartEls[i].classList.toggle('is-empty', i >= stats.hearts);
      }
    }

    // 7. Animated rolling score ticker
    if (stats.score !== lastScoreTarget) {
      if (stats.score < lastScoreTarget) {
        displayedScore = stats.score;
      }
      lastScoreTarget = stats.score;
    }
    const diff = lastScoreTarget - displayedScore;
    if (Math.abs(diff) < 1) {
      displayedScore = lastScoreTarget;
    } else {
      displayedScore += diff * Math.min(1, dt * 14);
    }
    const scoreText = formatInt(displayedScore);
    if (scoreText !== lastRenderedScoreText) {
      lastRenderedScoreText = scoreText;
      scoreValEl.textContent = scoreText;
    }

    if (scoreBumpTimer > 0) {
      scoreBumpTimer = Math.max(0, scoreBumpTimer - dt);
      if (scoreBumpTimer === 0) scorePillEl.classList.remove('is-bump');
    }

    // 8. Distance & speed
    const distText = `${formatInt(stats.distance)} m`;
    if (distText !== lastRenderedDistText) {
      lastRenderedDistText = distText;
      distValEl.textContent = distText;
    }

    const speedKmh = String(Math.max(0, Math.round(stats.speed * 3.6)));
    if (speedKmh !== lastRenderedSpeedText) {
      lastRenderedSpeedText = speedKmh;
      speedValEl.textContent = speedKmh;
    }

    // 9. Combo pill & circular decay ring
    const showCombo = stats.combo > 1;
    comboPillEl.classList.toggle('rr-hidden', !showCombo);
    if (showCombo) {
      if (stats.combo !== lastCombo) {
        comboValEl.textContent = `x${stats.combo}`;
        comboPillEl.classList.toggle('is-hot', stats.combo >= 4);
        if (stats.combo > lastCombo) {
          comboPopTimer = 0.28;
          comboPillEl.classList.remove('is-pop');
          void comboPillEl.offsetWidth;
          comboPillEl.classList.add('is-pop');
        }
      }
      const frac = Math.max(0, Math.min(1, stats.comboTimer / COMBO_DURATION));
      comboRingEl.style.strokeDashoffset = (ringCircumference * (1 - frac)).toFixed(2);
    }
    lastCombo = stats.combo;
    if (comboPopTimer > 0) {
      comboPopTimer = Math.max(0, comboPopTimer - dt);
      if (comboPopTimer === 0) comboPillEl.classList.remove('is-pop');
    }

    // 10. Boost meter bar + glow when ready / active
    const boostPct = Math.round(Math.max(0, Math.min(1, stats.boostCharge)) * 100);
    if (boostPct !== lastBoostPct) {
      lastBoostPct = boostPct;
      boostFillEl.style.width = `${boostPct}%`;
    }
    const isActive = stats.boostActive > 0;
    const isReady = !isActive && stats.boostCharge >= BOOST_MIN_CHARGE;
    if (isReady !== lastBoostReady) {
      lastBoostReady = isReady;
      boostBtnEl.classList.toggle('is-ready', isReady);
      touchBoostBtn.classList.toggle('is-ready', isReady);
    }
    if (isActive !== lastBoostActive) {
      lastBoostActive = isActive;
      boostBtnEl.classList.toggle('is-active', isActive);
    }

    // 11. Bell visual pulse on touch pad & camera tooltip
    touchBellBtn.classList.toggle('is-ring', bellPulse > 0.15);
    if (cameraMode !== lastCameraMode) {
      lastCameraMode = cameraMode;
      cameraBtnEl.title = CAMERA_LABELS[cameraMode];
    }
  }

  function getTouchInput(): TouchInputState {
    return touchState;
  }

  function dispose(): void {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
    root.remove();
    styleEl.remove();
  }

  syncVisibility();

  return {
    setAppMode,
    setMuted,
    update,
    getTouchInput,
    dispose
  };
}
