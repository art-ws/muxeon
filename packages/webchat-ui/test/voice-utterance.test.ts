// When a spoken message is finished (§24.4, FR-220/FR-221). The fixtures are what the real
// engine answered to synthetic Russian speech, piece by piece: [seconds of audio, events].

import { describe, expect, test } from "bun:test";
import type { VoiceEvent, VoiceWord } from "../src/voice-engine";
import {
  Utterance,
  type UtteranceRules,
  type Verdict,
  tidyTranscript,
  withoutSendWord,
} from "../src/voice-utterance";
import recorded from "./fixtures/voice-events.json";

const RULES: UtteranceRules = { mode: "both", pause: 2.5, word: "отправить" };

/** Play events against a clock that keeps running, as the microphone does. */
function play(
  events: readonly (readonly [number, readonly VoiceEvent[]])[],
  rules: Partial<UtteranceRules> = {},
  seconds = 30,
): { at: number; verdict: Verdict; countdowns: number } {
  const utterance = new Utterance({ ...RULES, ...rules });
  const queue = [...events];
  let countdowns = 0;
  for (let now = 0; now < seconds; now = Math.round((now + 0.04) * 100) / 100) {
    const due: VoiceEvent[] = [];
    while (queue[0] !== undefined && queue[0][0] <= now) due.push(...(queue.shift()?.[1] ?? []));
    utterance.hear(due, now);
    const verdict = utterance.verdict;
    if (verdict.kind === "countdown") countdowns += 1;
    if (verdict.kind === "send" || verdict.kind === "drop") return { at: now, verdict, countdowns };
  }
  return { at: seconds, verdict: utterance.verdict, countdowns };
}

const fixture = (name: keyof typeof recorded) =>
  recorded[name] as unknown as [number, VoiceEvent[]][];

describe("recorded speech", () => {
  test("the send word at the end sends at once and is not in the message", () => {
    const { at, verdict, countdowns } = play(fixture("word"));
    expect(verdict).toMatchObject({
      kind: "send",
      text: "Проверь, пожалуйста, стенд и расскажи, что не так.",
    });
    expect(at).toBeLessThan(6); // the speech ends at 5.1 s
    expect((verdict as { until: number }).until).toBeLessThan(4.5); // the word is cut off
    expect(countdowns).toBe(0);
  });

  test("the same word inside a sentence sends nothing — even while it IS the last one heard", () => {
    const { at, verdict } = play(fixture("inside"));
    expect(verdict).toMatchObject({ text: "Надо отправить письмо клиенту сегодня вечером." });
    expect(at).toBeGreaterThan(5.5); // by the pause
  });

  test("the end of a sentence is not the end of the message", () => {
    const { verdict, countdowns } = play(fixture("sentences"));
    expect((verdict as { text: string }).text).toEndWith("что нашёл.");
    expect(countdowns).toBeGreaterThan(10); // and the wait was visible
  });

  test("a pause in the middle of a thought does not cut it in two", () => {
    const { verdict } = play(fixture("thinking"));
    expect((verdict as { text: string }).text).toContain("отом зад");
  });

  test.each(["word", "manual"] as const)("by %s: no pause ever sends, the word does", (mode) => {
    expect(play(fixture("word"), { mode }).verdict.kind).toBe("send");
    expect(play(fixture("sentences"), { mode })).toMatchObject({
      verdict: { kind: "listen" },
      countdowns: 0,
    });
  });

  test("by pause only: the send word is a word like any other", () => {
    const { verdict } = play(fixture("word"), { mode: "pause" });
    expect((verdict as { text: string }).text).toEndWith("не так, отправить.");
  });
});

const word = (text: string, start: number, end: number): VoiceWord => ({ text, start, end });
const commit = (...words: VoiceWord[]): VoiceEvent => ({ type: "commit", words });
const eou = (at: number, p: number): VoiceEvent => ({ type: "eou", at, p });

describe("the rules", () => {
  test("nothing but silence is nothing", () => {
    expect(play([])).toMatchObject({ verdict: { kind: "listen" }, countdowns: 0 });
  });

  test("only the send word is dropped, not sent", () => {
    const { verdict } = play([[1, [commit(word("Отправить.", 0.4, 0.9)), eou(1, 0.9)]]]);
    expect(verdict).toEqual({ kind: "drop" });
  });

  test("an unfinished thought, and an unconfirmed pause, get twice the time", () => {
    const words = commit(word("и", 0.5, 1));
    expect(play([[1, [words, eou(1, 0.9)]]]).at).toBeCloseTo(3.5, 1);
    expect(play([[1, [words, eou(1, 0.4)]]]).at).toBeCloseTo(6, 1);
    expect(play([[1, [words]]]).at).toBeCloseTo(6, 1);
  });

  test("speaking again resets the wait", () => {
    const { at } = play([
      [1, [commit(word("раз.", 0.5, 1)), eou(1, 0.9)]],
      [3, [{ type: "partial", open: [], tail: [word("два", 2.8, 3)] }]],
      [3.2, [eou(3.2, 0.9)]],
    ]);
    expect(at).toBeCloseTo(5.5, 1);
  });

  test("the send word may be a phrase, whatever its case and punctuation", () => {
    const events: [number, VoiceEvent[]][] = [
      [
        2,
        [commit(word("Готово.", 0, 1), word("Всё,", 1, 1.4), word("ШЛЁМ!", 1.4, 1.9)), eou(2, 0.9)],
      ],
    ];
    expect(play(events, { word: "все шлем" }).verdict).toMatchObject({ text: "Готово.", until: 1 });
  });

  test("the sound ends with the message: nothing of the send word is left in it", () => {
    const { verdict } = play([
      [6, [commit(word("Готово.", 0, 1), word("Отправить.", 4.9, 5.5)), eou(5.6, 0.9)]],
    ]);
    expect((verdict as { until: number }).until).toBeCloseTo(1.1);
  });

  test("the send word closed too early by the engine still sends", () => {
    const events: [number, VoiceEvent[]][] = [
      [2, [commit(word("Готово.", 0, 1), word("Отпра.", 1.5, 1.9)), eou(2, 0.9)]],
    ];
    expect(play(events, { mode: "manual" }).verdict).toMatchObject({ text: "Готово." });
    expect(withoutSendWord("Готово. Отпра.", RULES)).toBe("Готово.");
    expect(play(events, { mode: "manual", word: "готов" }).verdict.kind).toBe("listen");
  });

  test("the button sends what there is", () => {
    const utterance = new Utterance(RULES);
    expect(utterance.finish()).toEqual({ kind: "listen" });
    utterance.hear([{ type: "partial", open: [word("да", 0.2, 0.4)], tail: [] }], 0.5);
    expect(utterance.finish()).toEqual({ kind: "send", from: 0.2, until: 0.5, text: "да." });
    expect(utterance.text).toEqual({ final: "", tentative: "да" });
  });
});

describe("the transcript as a message", () => {
  test.each([
    ["что не так...", "что не так."],
    ["что не так,", "что не так."],
    ["что не так…", "что не так."],
    ["Готово!", "Готово!"],
    ["«Запусти тесты».", "Запусти тесты."],
    ["«Альфа» и «Бета»", "«Альфа» и «Бета»."],
    ["...", ""],
    ["", ""],
  ])("%p → %p", (raw, tidy) => {
    expect(tidyTranscript(raw)).toBe(tidy);
  });

  test("a send word found only by the second pass is still a command", () => {
    expect(withoutSendWord("Проверь стенд, отправить.", RULES)).toBe("Проверь стенд,");
    expect(withoutSendWord("Отправить.", RULES)).toBe("");
    expect(withoutSendWord("Надо отправить письмо.", RULES)).toBe("Надо отправить письмо.");
    expect(withoutSendWord("Отправить.", { ...RULES, mode: "pause" })).toBe("Отправить.");
  });
});
