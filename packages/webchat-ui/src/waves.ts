// The shape and the life of the voice mode's waves (§24.14, FR-231): what is lit, how high
// it swings and where each curve runs. Pure functions of time, loudness and state — the
// canvas is in VoiceWaves.tsx.

import type { VoiceView } from "./voice-mode";

/** What the waves say: one look for each state of the line. */
export type Mood = "listen" | "muted" | "prepare" | "speak";

/** The look for what is on the line; undefined ⇒ no waves at all. */
export function moodOf(view: VoiceView): Mood | undefined {
  switch (view.kind) {
    case "listening":
      if (view.preparing === true) return "prepare";
      return view.muted ? "muted" : "listen";
    case "sending":
      return "listen"; // the next words are already listened to
    case "speaking":
      return "speak";
    default:
      return undefined;
  }
}

/** Everything that moves smoothly from one mood to another, each 0…1. */
export interface WaveState {
  /** Light of the three looks. */
  readonly cold: number;
  readonly hot: number;
  readonly still: number;
  /** Swing of the cold wave from the person's voice. */
  readonly mic: number;
  /** Swing of the hot waves from the agent's. */
  readonly sound: number;
}

export const DARK: WaveState = { cold: 0, hot: 0, still: 0, mic: 0, sound: 0 };

/** The swing of the hot waves while there is nothing to hear yet. */
export const RESTING = 0.3;

/**
 * The state `dt` seconds later. `mic` is the microphone's loudness; `sound` — the answer's,
 * undefined until it begins to sound. Light and loudness rise fast and fall slowly.
 */
export function advance(
  state: WaveState,
  input: { mood: Mood; mic: number; sound: number | undefined },
  dt: number,
): WaveState {
  const { mood } = input;
  const go = (from: number, to: number, rise: number, fall: number): number =>
    from + (to - from) * (1 - Math.exp(-dt / (to > from ? rise : fall)));
  const hot = mood === "prepare" || mood === "speak";
  const sound = !hot
    ? 0
    : mood === "prepare" || input.sound === undefined
      ? RESTING
      : // between two words the waves calm down, they do not vanish
        0.12 + 0.88 * input.sound;
  return {
    cold: go(state.cold, mood === "listen" ? 1 : 0, 0.25, 0.2),
    hot: go(state.hot, hot ? 1 : 0, 0.2, 0.2),
    still: go(state.still, mood === "muted" ? 1 : 0, 0.2, 0.2),
    // squared: the hum of a quiet room is not a voice
    mic: go(state.mic, mood === "listen" ? input.mic ** 2 : 0, 0.06, 0.3),
    sound: go(state.sound, sound, 0.06, 0.18),
  };
}

export type WaveColor = "blue" | "cyan" | "violet" | "red" | "azure" | "green" | "yellow" | "gray";

export interface Curve {
  readonly color: WaveColor;
  /** 0…1. */
  readonly light: number;
  /** Height at `u` (0…1 of the width), −1…1. */
  at(u: number): number;
}

const TAU = 2 * Math.PI;
/** Seconds for the cold wave to go there and back. */
const GLIDE = 7;
/** Below this nothing would be seen. */
const UNSEEN = 0.01;

const COLD = ["blue", "cyan", "violet"] as const;
/** Each with its own length and pace, so that they never repeat a figure together. */
const HOT = [
  { color: "red", waves: 2.1, pace: 1.9 },
  { color: "azure", waves: 2.9, pace: -2.3 },
  { color: "green", waves: 3.7, pace: 2.8 },
  { color: "yellow", waves: 2.5, pace: -1.6 },
] as const;

/** The curves at the moment `t` (s) on a band `width` px wide, in the order of drawing. */
export function curves(state: WaveState, t: number, width: number): Curve[] {
  const out: Curve[] = [];
  if (state.still > UNSEEN) out.push({ color: "gray", light: state.still, at: () => 0 });
  if (state.cold > UNSEEN) {
    // A standing wave under a hump; the hump glides — a sine slows down at the ends.
    const centre = 0.5 + 0.34 * Math.sin((t * TAU) / GLIDE);
    const spread = 0.15 + 0.05 * state.mic;
    COLD.forEach((color, i) => {
      const swing = (0.42 + 0.58 * state.mic) * (1 - 0.2 * i) * Math.cos(t * (2.6 + 0.5 * i) + i);
      out.push({
        color,
        light: state.cold * (i === 0 ? 1 : 0.55),
        at: (u) =>
          swing *
          Math.exp(-(((u - centre) / spread) ** 2)) *
          Math.sin(((u - centre) * width) / (15 + 3 * i) + 0.9 * i),
      });
    });
  }
  if (state.hot > UNSEEN) {
    HOT.forEach(({ color, waves, pace }, i) => {
      out.push({
        color,
        light: state.hot * (0.35 + 0.65 * Math.min(1, state.sound * 3)),
        // Two running waves on each curve: where they meet the curve swells or flattens.
        at: (u) =>
          Math.sin(Math.PI * u) ** 1.5 *
          Math.tanh(
            1.5 *
              state.sound *
              (0.62 * Math.sin(u * waves * TAU + t * pace * 1.6 + 1.6 * i) +
                0.38 * Math.sin(u * (waves + 1.7) * TAU - t * pace * 2.3 + i)),
          ),
      });
    });
  }
  return out;
}

const WINDOW_S = 0.05;

/**
 * Loudness of a recording at a moment, 0…1 — of its OWN loud parts, so a quiet voice moves
 * the waves as much as a loud one.
 */
export function loudnessOf(samples: Float32Array, rate: number): (seconds: number) => number {
  const size = Math.max(1, Math.round(rate * WINDOW_S));
  const levels = new Float32Array(Math.ceil(samples.length / size));
  for (let i = 0; i < levels.length; i += 1) {
    const piece = samples.subarray(i * size, (i + 1) * size);
    let sum = 0;
    for (const sample of piece) sum += sample * sample;
    levels[i] = Math.sqrt(sum / piece.length);
  }
  const loud = levels.toSorted()[Math.floor(levels.length * 0.95)] ?? 0;
  return (seconds) => {
    const level = levels[Math.floor(seconds / WINDOW_S)];
    return level === undefined || loud === 0 ? 0 : Math.min(1, level / loud);
  };
}
