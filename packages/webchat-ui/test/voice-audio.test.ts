// The sound path of the voice mode (§24.4, FR-219): microphone rate → 16 kHz, and the
// audio kept beside the recognizer.

import { describe, expect, test } from "bun:test";
import type { VoiceEvent } from "../src/voice-engine";
import { VOICE_RATE, VoiceRecognizer } from "../src/voice-recognizer";
import { Resampler } from "../src/voice-resample";

const tone = (rate: number, hz: number, seconds: number): Float32Array =>
  Float32Array.from({ length: rate * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));

const resample = (input: Float32Array, rate: number): Float32Array => {
  const resampler = new Resampler(rate);
  const out: number[] = [];
  for (let at = 0; at < input.length; at += 128)
    out.push(...resampler.push(input.subarray(at, at + 128)));
  return Float32Array.from(out);
};

const rms = (x: Float32Array): number => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);

describe("resampling to 16 kHz", () => {
  test.each([48_000, 44_100, 16_000, 96_000, 8_000])(
    "%d Hz keeps the length and the voice",
    (rate) => {
      const out = resample(tone(rate, 440, 1), rate);
      expect(Math.abs(out.length - VOICE_RATE)).toBeLessThan(40);
      const expected = tone(VOICE_RATE, 440, 1);
      for (let i = 200; i < 15_000; i += 97) {
        expect(Math.abs((out[i] as number) - (expected[i] as number))).toBeLessThan(0.02);
      }
    },
  );

  test("what 16 kHz cannot carry does not fold back as noise", () => {
    const out = resample(tone(48_000, 12_000, 1), 48_000);
    expect(rms(out.slice(200))).toBeLessThan(0.02); // naive decimation gives 0.7
  });
});

function fakeEngine(answers: VoiceEvent[][] = []) {
  const calls: string[] = [];
  let pushed = 0;
  return {
    calls,
    refined: [] as Float32Array[],
    start(): void {
      calls.push(`start@${pushed}`);
    },
    stop(): void {
      calls.push("stop");
    },
    push(pcm: Float32Array): VoiceEvent[] {
      pushed += pcm.length;
      return answers.shift() ?? [];
    },
    refine(pcm: Float32Array) {
      this.refined.push(pcm);
      return [
        { text: "Раз", start: 0, end: 1 },
        { text: ",", start: 1, end: 1, join: true },
        { text: "два", start: 1, end: 2 },
      ];
    },
  };
}

const second = (value = 0): Float32Array => new Float32Array(VOICE_RATE).fill(value);

describe("one utterance", () => {
  test("the second pass hears exactly the message: half a second of lead, nothing after the cut", () => {
    const engine = fakeEngine();
    const recognizer = new VoiceRecognizer(engine);
    recognizer.start();
    for (let i = 0; i < 6; i += 1) recognizer.push(second(i));
    const { words, audio } = recognizer.refine(2, 4);
    expect(words).toBe("Раз, два");
    expect(audio.length).toBe(2.5 * VOICE_RATE);
    expect(audio[0]).toBe(1);
    expect(audio.at(-1)).toBe(3);
    expect(engine.refined[0]).toBe(audio);
  });

  test("long silence restarts the engine and plays the last moments again", () => {
    const engine = fakeEngine();
    const recognizer = new VoiceRecognizer(engine);
    recognizer.start();
    for (let i = 0; i < 20; i += 1) expect(recognizer.push(second()).now).toBe(i + 1);
    expect(engine.calls).toHaveLength(1);
    expect(recognizer.push(second()).now).toBe(2.5); // 1.5 s again + this one
    expect(engine.calls).toHaveLength(2);
  });

  test("never while there are words", () => {
    const words = [{ text: "и", start: 0, end: 1 }];
    for (const event of [
      { type: "commit", words },
      { type: "partial", open: [], tail: words },
    ] as VoiceEvent[]) {
      const engine = fakeEngine([[event]]);
      const recognizer = new VoiceRecognizer(engine);
      recognizer.start();
      for (let i = 0; i < 40; i += 1) recognizer.push(second());
      expect(engine.calls).toHaveLength(1);
    }
  });

  test("a stopped recognizer hears nothing", () => {
    const engine = fakeEngine();
    const recognizer = new VoiceRecognizer(engine);
    expect(recognizer.push(second())).toEqual({ now: 0, events: [] });
  });
});
