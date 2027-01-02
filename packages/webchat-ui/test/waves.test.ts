// The waves of the voice mode as numbers (§24.14, FR-231): which are lit, how high they
// swing and that they stay inside the band.

import { describe, expect, test } from "bun:test";
import type { VoiceView } from "../src/voice-mode";
import { DARK, type Mood, RESTING, advance, curves, loudnessOf, moodOf } from "../src/waves";

const listening = { kind: "listening", final: "", tentative: "", muted: false } as const;

/** The state after `seconds` of the same input, at 60 pictures a second. */
function later(
  seconds: number,
  mood: Mood,
  { mic = 0, sound, from = DARK }: { mic?: number; sound?: number; from?: typeof DARK } = {},
) {
  let state = from;
  for (let i = 0; i < seconds * 60; i += 1) state = advance(state, { mood, mic, sound }, 1 / 60);
  return state;
}

const colors = (state: typeof DARK): string[] => curves(state, 1, 800).map((c) => c.color);

/** The highest swing over a while. */
function swing(state: typeof DARK): number {
  let most = 0;
  for (let t = 0; t < 20; t += 0.1) {
    for (const { at } of curves(state, t, 800)) {
      for (let u = 0; u <= 1; u += 0.02) most = Math.max(most, Math.abs(at(u)));
    }
  }
  return most;
}

describe("which waves", () => {
  test("every state of the line has its look — or none", () => {
    const looks: [VoiceView, Mood | undefined][] = [
      [listening, "listen"],
      [{ ...listening, muted: true }, "muted"],
      [{ ...listening, preparing: true }, "prepare"],
      [{ ...listening, muted: true, preparing: true }, "prepare"],
      [{ kind: "sending", text: "раз" }, "listen"],
      [{ kind: "speaking" }, "speak"],
      [{ kind: "loading" }, undefined],
      [{ kind: "editing" }, undefined],
      [{ kind: "problem", problem: "denied" }, undefined],
    ];
    for (const [view, mood] of looks) expect(moodOf(view)).toBe(mood as Mood);
  });

  test("cold while it listens, four bright ones while it speaks, a gray line when muted", () => {
    expect(colors(later(2, "listen"))).toEqual(["blue", "cyan", "violet"]);
    expect(colors(later(2, "speak", { sound: 1 }))).toEqual(["red", "azure", "green", "yellow"]);
    const muted = later(2, "muted", { mic: 1 });
    expect(colors(muted)).toEqual(["gray"]);
    expect(swing(muted)).toBe(0);
  });

  test("the bright ones are gone about half a second after the sound", () => {
    const loud = later(2, "speak", { sound: 1 });
    expect(later(0.5, "listen", { from: loud }).hot).toBeLessThan(0.1);
    expect(later(0.1, "listen", { from: loud }).hot).toBeGreaterThan(0.5); // not at once
  });
});

describe("how high", () => {
  test("the voice of the person moves the cold wave, the hum of a room does not", () => {
    const silent = swing(later(1, "listen"));
    expect(swing(later(1, "listen", { mic: 0.9 }))).toBeGreaterThan(silent * 1.5);
    expect(swing(later(1, "listen", { mic: 0.2 }))).toBeLessThan(silent * 1.1);
  });

  test("prepared < spoken; a pause in the speech calms the waves and leaves them alive", () => {
    const prepared = swing(later(1, "prepare"));
    const spoken = later(1, "speak", { sound: 1 });
    const pause = later(0.6, "speak", { sound: 0, from: spoken });
    expect(later(1, "prepare").sound).toBeCloseTo(RESTING, 2);
    expect(later(1, "speak").sound).toBeCloseTo(RESTING, 2); // the file is still loading
    expect(prepared).toBeLessThan(swing(spoken) * 0.6);
    expect(swing(pause)).toBeLessThan(prepared);
    expect(swing(pause)).toBeGreaterThan(0);
  });

  test("never beyond the band, and flat at its ends", () => {
    for (const state of [
      later(1, "listen", { mic: 1 }),
      later(1, "speak", { sound: 1 }),
      later(0.1, "listen", { mic: 1, from: later(1, "speak", { sound: 1 }) }),
    ]) {
      expect(swing(state)).toBeLessThanOrEqual(1);
    }
    for (const { at } of curves(later(1, "speak", { sound: 1 }), 3, 800)) {
      expect(Math.abs(at(0)) + Math.abs(at(1))).toBeLessThan(1e-6);
    }
  });

  test("a motionless picture needs one step", () => {
    const state = advance(
      DARK,
      { mood: "listen", mic: 0, sound: undefined },
      Number.POSITIVE_INFINITY,
    );
    expect(state).toMatchObject({ cold: 1, hot: 0, still: 0 });
  });
});

describe("loudness of an answer", () => {
  const rate = 1000;
  const tone = (gain: number): Float32Array =>
    Float32Array.from({ length: 3000 }, (_, i) =>
      i >= 1000 && i < 2000 ? 0 : gain * Math.sin(i / 2),
    );

  test("follows the sound: loud, a pause, loud, the end", () => {
    const at = loudnessOf(tone(0.5), rate);
    expect(at(0.5)).toBeGreaterThan(0.9);
    expect(at(1.5)).toBe(0);
    expect(at(2.5)).toBeGreaterThan(0.9);
    expect(at(99)).toBe(0);
    expect(at(-0.1)).toBe(0); // on its way to the headphones
  });

  test("a quiet voice counts as much as a loud one; silence stays silence", () => {
    expect(loudnessOf(tone(0.01), rate)(0.5)).toBeCloseTo(loudnessOf(tone(0.9), rate)(0.5), 2);
    expect(loudnessOf(new Float32Array(3000), rate)(0.5)).toBe(0);
    expect(loudnessOf(new Float32Array(0), rate)(0)).toBe(0);
  });
});
