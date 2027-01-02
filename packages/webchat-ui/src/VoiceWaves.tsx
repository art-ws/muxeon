// The waves over the voice line (§24.14, FR-231): cold ones while it listens, bright ones
// while the agent's voice is made and heard. They only repeat what the line says in words,
// so the whole band is hidden from a screen reader and lets every click through.

import { useEffect, useRef } from "react";
import { useObservable } from "./VoiceLine";
import type { Observable } from "./observable";
import type { VoiceMode } from "./voice-mode";
import { type Curve, DARK, type Mood, type WaveColor, advance, curves, moodOf } from "./waves";

interface Sources {
  /** Loudness of the microphone, 0…1. */
  readonly level: Observable<number>;
  /** Loudness of the answer being heard, 0…1; undefined ⇒ it does not sound yet. */
  readonly loudness: () => number | undefined;
}

export function VoiceWaves(props: Sources & { mode: VoiceMode }): React.JSX.Element | null {
  const mood = moodOf(useObservable(props.mode.view));
  if (mood === undefined) return null;
  return <Band mood={mood} level={props.level} loudness={props.loudness} />;
}

function Band(props: Sources & { mood: Mood }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    return animate(element, context, () => latest.current);
  }, []);
  return (
    <div className="voice-waves" aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  );
}

/**
 * The shortest time between two pictures: 60 a second for the bright waves, on a faster
 * screen too. The cold one is slow and is there most of the time — half of that will do.
 */
const FRAME_MS = { hot: 15, cold: 30 };

function animate(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  read: () => Sources & { mood: Mood },
): () => void {
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let state = DARK;
  let last = performance.now();
  let still = "";
  const draw = (now: number): void => {
    frame = requestAnimationFrame(draw); // a hidden tab gets none
    const { mood, level, loudness } = read();
    const hot = mood === "prepare" || mood === "speak" || state.hot > 0.05;
    if (now - last < (hot ? FRAME_MS.hot : FRAME_MS.cold)) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const scale = Math.min(devicePixelRatio, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const dark = document.documentElement.dataset.theme === "dark";
    const motionless = calm.matches || (mood === "muted" && state.still > 0.99);
    if (motionless) {
      // One picture is enough until something changes.
      const picture = [mood, width, scale, dark].join();
      if (picture === still) return;
      still = picture;
      state = advance(DARK, { mood, mic: 0, sound: undefined }, Number.POSITIVE_INFINITY);
    } else {
      still = "";
      state = advance(state, { mood, mic: level.get(), sound: loudness() }, dt);
    }
    if (canvas.width !== Math.round(width * scale)) canvas.width = Math.round(width * scale);
    if (canvas.height !== Math.round(height * scale)) canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    paint(context, curves(state, motionless ? 0 : now / 1000, width), width, height, dark);
  };
  let frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}

/** Light on dark adds up to white where curves cross; on a light page it takes denser ink. */
const COLORS: Readonly<Record<WaveColor, readonly [light: string, dark: string]>> = {
  blue: ["#0a6cff", "#1fa2ff"],
  cyan: ["#00a8e8", "#35e6ff"],
  violet: ["#5b5bff", "#7a7bff"],
  red: ["#ff1f4b", "#ff2d62"],
  azure: ["#1663ff", "#2f83ff"],
  green: ["#00b04f", "#19f58b"],
  yellow: ["#ffab00", "#ffd426"],
  gray: ["#8b95a3", "#6e7681"],
};

/** The glow: wide faint strokes under a thin bright one — [width px, opacity]. */
const GLOW_LIGHT = [
  [24, 0.04],
  [15, 0.06],
  [8, 0.11],
  [4, 0.25],
  [1.9, 0.95],
] as const;
const GLOW_DARK = [
  [26, 0.05],
  [16, 0.08],
  [9, 0.15],
  [4, 0.35],
  [1.8, 1],
] as const;
const STEP_PX = 4;

function paint(
  context: CanvasRenderingContext2D,
  lines: readonly Curve[],
  width: number,
  height: number,
  dark: boolean,
): void {
  context.lineJoin = "round";
  context.globalCompositeOperation = dark ? "lighter" : "source-over";
  for (const { color, light, at } of lines) {
    const ink = COLORS[color][dark ? 1 : 0];
    const fade = context.createLinearGradient(0, 0, width, 0);
    fade.addColorStop(0, `${ink}00`);
    fade.addColorStop(0.07, ink);
    fade.addColorStop(0.93, ink);
    fade.addColorStop(1, `${ink}00`);
    context.strokeStyle = fade;
    const path = new Path2D();
    for (let x = 0; x <= width; x += STEP_PX) {
      path.lineTo(x, height * (0.54 - 0.42 * at(x / width)));
    }
    for (const [thickness, opacity] of dark ? GLOW_DARK : GLOW_LIGHT) {
      context.lineWidth = thickness;
      context.globalAlpha = light * opacity;
      context.stroke(path);
    }
  }
}
