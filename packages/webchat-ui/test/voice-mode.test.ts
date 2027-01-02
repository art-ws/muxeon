// The behaviour of the voice mode and of what it reads aloud (§24.3, §24.4, §24.7) — over
// fake ears and a fake loudspeaker, without a browser.

import { describe, expect, test } from "bun:test";
import { Speaker } from "../src/speaker";
import type { SpeechView } from "../src/types";
import type { VoiceEvent } from "../src/voice-engine";
import { type Ears, VoiceError, VoiceMode, type VoiceModeOptions } from "../src/voice-mode";

const tick = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function fakeSpeaker(answers: Record<string, SpeechView> = {}) {
  const played: string[] = [];
  const asked: string[] = [];
  const settled: string[] = [];
  let end: (() => void) | undefined;
  const speaker = new Speaker({
    sound: {
      play: (blob) => {
        played.push(blob);
        if (blob === "broken") return Promise.reject(new Error("cannot decode"));
        return new Promise((resolve) => {
          end = resolve;
        });
      },
      stop: () => end?.(),
    },
    request: (peer, id, lang) => {
      asked.push(`${peer}/${id}/${lang}`);
      const answer = answers[id];
      return answer === undefined
        ? Promise.resolve({ state: "pending" as const })
        : Promise.resolve(answer);
    },
    settled: (id, view) => settled.push(`${id}:${view.state}`),
  });
  return { speaker, played, asked, settled, end: () => end?.() };
}

const ready = (blob: string): SpeechView => ({ state: "ready", blob });

describe("the speaker", () => {
  test("reads in the order of arrival, one at a time, each once", async () => {
    const { speaker, played, asked, end } = fakeSpeaker();
    speaker.add("dev", "1", "ru");
    speaker.add("dev", "2", "ru");
    speaker.add("dev", "1", "ru");
    expect(asked).toEqual(["dev/1/ru", "dev/2/ru"]);
    speaker.onSpeech("2", ready("b2")); // ready first, but second in line
    expect(played).toEqual([]);
    speaker.onSpeech("1", ready("b1"));
    expect(played).toEqual(["b1"]);
    expect(speaker.state.get()).toMatchObject({ playing: "1", waiting: ["2"] });
    end();
    await tick();
    expect(played).toEqual(["b1", "b2"]);
    end();
    await tick();
    expect(speaker.state.get()).toMatchObject({ waiting: [] });
    expect(speaker.state.get().playing).toBeUndefined();
  });

  test("a failed one does not hold the line, a broken one is remembered", async () => {
    const { speaker, played, settled } = fakeSpeaker({
      a: { state: "failed", reason: "EXIT" },
      b: ready("broken"),
      c: ready("fine"),
    });
    for (const id of ["a", "b", "c"]) speaker.add("dev", id, "ru");
    await tick();
    expect(played).toEqual(["broken", "fine"]);
    expect(settled).toContain("a:failed"); // the bubble says so
    expect([...speaker.state.get().unplayable]).toEqual(["b"]);
  });

  test("held: nothing starts — except what was asked for by hand", async () => {
    const { speaker, played } = fakeSpeaker({ a: ready("a"), b: ready("b") });
    speaker.hold(true);
    speaker.add("dev", "a", "ru");
    await tick();
    expect(played).toEqual([]);
    speaker.only("dev", "b", "ru");
    await tick();
    expect(played).toEqual(["b"]);
  });

  test("stop silences everything in line; a reconnect asks again for what is pending", () => {
    const { speaker, asked } = fakeSpeaker();
    speaker.add("dev", "1", "ru");
    speaker.refresh();
    expect(asked).toHaveLength(2);
    speaker.stop();
    speaker.refresh();
    expect(asked).toHaveLength(2);
    expect(speaker.state.get().waiting).toEqual([]);
  });
});

type Listener = Parameters<VoiceModeOptions["openEars"]>[0];

async function startMode(
  overrides: Partial<VoiceModeOptions> & { refined?: string | Error } = {},
  answers: Record<string, SpeechView> = {},
) {
  const sound = fakeSpeaker(answers);
  const sent: string[] = [];
  const composer: string[] = [];
  const log: string[] = [];
  let listener: Listener | undefined;
  let turn = 0;
  let now = 0;
  const ears: Ears = {
    listen: (next) => {
      turn = next;
      now = 0;
      log.push("listen");
    },
    pause: (paused) => log.push(paused ? "pause" : "go"),
    refine: (from, until) => {
      log.push(`refine ${from}-${until}`);
      const { refined = "" } = overrides;
      return refined instanceof Error
        ? Promise.reject(refined)
        : Promise.resolve({ words: refined, audio: new Float32Array(3) });
    },
    close: () => log.push("close"),
  };
  const mode = new VoiceMode({
    openEars: async (given) => {
      listener = given;
      return ears;
    },
    speaker: sound.speaker,
    rules: { mode: "both", pause: 2.5, word: "отправить" },
    send: async (text) => {
      sent.push(text);
      return undefined;
    },
    toComposer: (text) => composer.push(text),
    settle: 0,
    ...overrides,
  });
  await tick();
  const hear = (at: number, ...events: VoiceEvent[]): void => {
    now = at;
    listener?.heard(turn, events, now);
  };
  return {
    ...sound,
    mode,
    sent,
    composer,
    log,
    hear,
    stale: (...events: VoiceEvent[]) => listener?.heard(turn - 1, events, 9),
    lose: (error: VoiceError) => listener?.lost(error),
    /** A whole message: words, a confirmed pause, and the silence after it. */
    say: (text: string) => {
      hear(
        1,
        { type: "commit", words: [{ text, start: 0.5, end: 1 }] },
        { type: "eou", at: 1, p: 0.9 },
      );
    },
  };
}

describe("the voice mode", () => {
  test("words on the line, then a countdown, then the message leaves and it listens again", async () => {
    const { mode, hear, say, sent, log } = await startMode({ refined: "Проверь стенд..." });
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "", muted: false });
    say("проверь стен");
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "проверь стен" });
    hear(2);
    expect(mode.view.get()).toMatchObject({ countdown: 0.4 });
    hear(3.5);
    expect(mode.view.get()).toEqual({ kind: "sending", text: "проверь стен." });
    await tick();
    expect(sent).toEqual(["Проверь стенд."]); // the second pass is what leaves
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "" });
    // the recognizer is asked first, then begins the next utterance: nothing is lost
    expect(log).toEqual(["listen", "go", "refine 0.5-3.5", "listen", "go"]);
  });

  test("the second pass failing, or hearing nothing, sends the live text", async () => {
    for (const refined of [new Error("no memory"), "", "Отправить."]) {
      const { say, hear, sent } = await startMode({ refined });
      say("проверь");
      hear(3.5);
      await tick();
      expect(sent).toEqual(["проверь."]);
    }
  });

  test("what was still on its way from the last utterance is not heard twice", async () => {
    const { mode, say, hear, stale } = await startMode();
    say("раз");
    hear(3.5);
    stale({ type: "commit", words: [{ text: "раз", start: 0.5, end: 1 }] });
    await tick();
    expect(mode.view.get()).toMatchObject({ final: "" });
  });

  test("the main action sends at once; muting only stops the ears", async () => {
    const { mode, say, sent, log } = await startMode();
    mode.act();
    expect(sent).toEqual([]); // nothing said — nothing sent
    say("да");
    mode.mute();
    expect(log.at(-1)).toBe("pause");
    expect(mode.view.get()).toMatchObject({ muted: true, final: "да" });
    mode.act();
    await tick();
    expect(sent).toEqual(["да."]);
    expect(mode.view.get()).toMatchObject({ kind: "listening", muted: true });
    expect(log.at(-1)).toBe("pause"); // still off for the next one
  });

  test("correcting: the countdown stops, the composer gets the text, sending it comes back", async () => {
    const { mode, say, hear, sent, composer } = await startMode();
    say("проверь стен");
    hear(2);
    mode.back(); // Esc during the countdown
    expect(composer).toEqual(["проверь стен."]);
    expect(mode.view.get()).toEqual({ kind: "editing" });
    hear(9);
    expect(sent).toEqual([]);
    mode.resume();
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "" });
  });

  test("Esc erases nothing while the person is still speaking", async () => {
    const { mode, say, composer } = await startMode();
    say("проверь");
    mode.back();
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "проверь" });
    expect(composer).toEqual([]);
  });

  test("a refused message comes back to the composer with the reason", async () => {
    const { mode, say, hear, composer } = await startMode({
      send: () => Promise.reject(new Error("the agent is paused")),
    });
    say("проверь");
    hear(3.5);
    hear(0.5, { type: "partial", open: [{ text: "и ещё", start: 0.1, end: 0.4 }], tail: [] });
    await tick();
    expect(composer).toEqual(["проверь. и ещё."]);
    expect(mode.view.get()).toEqual({ kind: "editing", error: "the agent is paused" });
  });

  test("a warning about the recording stays until the next message", async () => {
    const { mode, say, hear } = await startMode({ send: async () => "Sent without the recording" });
    say("раз");
    hear(3.5);
    await tick();
    expect(mode.notice.get()).toBe("Sent without the recording");
  });

  test("half-duplex: an answer closes the ears, its end opens them", async () => {
    const { mode, speaker, log, end } = await startMode({}, { a: ready("blob") });
    speaker.add("dev", "a", "ru");
    await tick();
    expect(mode.view.get()).toEqual({ kind: "speaking" });
    expect(log.at(-1)).toBe("pause");
    end();
    await tick(5);
    expect(mode.view.get()).toMatchObject({ kind: "listening" });
    expect(log.slice(-2)).toEqual(["listen", "go"]);
  });

  test("an answer on its way is announced — unless the person is speaking", async () => {
    const { mode, speaker, say } = await startMode();
    speaker.add("dev", "a", "ru"); // its audio is still being made
    expect(mode.view.get()).toMatchObject({ kind: "listening", preparing: true });
    say("и ещё"); // the microphone is on all the while, and it must show
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "и ещё" });
    expect(mode.view.get()).not.toHaveProperty("preparing");
  });

  test("an answer that will not sound after all leaves no trace on the line", async () => {
    const { mode, speaker } = await startMode();
    speaker.add("dev", "a", "ru");
    speaker.onSpeech("a", { state: "failed" });
    expect(mode.view.get()).toMatchObject({ kind: "listening" });
    expect(mode.view.get()).not.toHaveProperty("preparing");
  });

  test("an answer waits for the person to finish", async () => {
    const { mode, speaker, played, say, hear } = await startMode({}, { a: ready("blob") });
    say("и ещё");
    speaker.add("dev", "a", "ru");
    await tick();
    expect(played).toEqual([]);
    hear(3.5); // sent — now it may sound
    await tick();
    expect(played).toEqual(["blob"]);
    expect(mode.view.get()).toEqual({ kind: "speaking" });
    mode.act(); // Stop
    await tick(5);
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "" });
  });

  test("▶ in the middle of a sentence: the sentence goes on afterwards", async () => {
    const { mode, speaker, say, end } = await startMode({}, { a: ready("blob") });
    say("проверь");
    speaker.only("dev", "a", "ru");
    await tick();
    expect(mode.view.get()).toEqual({ kind: "speaking" });
    end();
    await tick(5);
    expect(mode.view.get()).toMatchObject({ kind: "listening", final: "проверь" });
  });

  test("a refusal of the microphone is said; trying again works; lost words are kept", async () => {
    let refuse = true;
    const first = await startMode({
      openEars: () => Promise.reject(refuse ? new VoiceError("denied") : new Error("odd")),
    });
    expect(first.mode.view.get()).toEqual({ kind: "problem", problem: "denied" });
    refuse = false;
    first.mode.act();
    await tick();
    expect(first.mode.view.get()).toEqual({ kind: "problem", problem: "engine" });

    const { mode, say, lose, composer, log } = await startMode();
    say("проверь");
    lose(new VoiceError("taken"));
    expect(mode.view.get()).toEqual({ kind: "problem", problem: "taken" });
    expect(composer).toEqual(["проверь."]);
    expect(log.at(-1)).toBe("close");
    mode.act();
    await tick();
    expect(mode.view.get()).toMatchObject({ kind: "listening" });
  });

  test("ears lost while correcting do not take the text away; the line opens new ones", async () => {
    const { mode, say, lose, log } = await startMode();
    say("проверь");
    mode.edit();
    lose(new VoiceError("taken"));
    expect(mode.view.get()).toEqual({ kind: "editing" });
    expect(log.at(-1)).toBe("close");
    mode.resume();
    await tick();
    expect(mode.view.get()).toMatchObject({ kind: "listening" });
  });

  test("switching off frees the microphone, silences the answer and keeps the words", async () => {
    const { mode, say, composer, log, speaker, hear, sent } = await startMode();
    say("проверь");
    speaker.add("dev", "a", "ru");
    mode.close();
    expect(log.at(-1)).toBe("close");
    expect(composer).toEqual(["проверь."]);
    expect(speaker.state.get().waiting).toEqual([]);
    hear(9);
    expect(sent).toEqual([]);
  });

  test("switched off while still loading: the microphone is not left open", async () => {
    const opening = Promise.withResolvers<Ears>();
    const { mode } = await startMode({ openEars: () => opening.promise });
    mode.close();
    let closed = false;
    opening.resolve({
      listen: () => undefined,
      pause: () => undefined,
      refine: () => Promise.reject(new Error("no")),
      close: () => {
        closed = true;
      },
    });
    await tick();
    expect(closed).toBe(true);
  });
});

describe("switching off after silence", () => {
  const start = async (after: number, awaiting = () => false) => {
    let off = 0;
    const silence = { after, awaiting, off: () => ++off && line.mode.close() };
    const line = await startMode({ silence }, { a: ready("a") });
    return { ...line, off: () => off };
  };

  test("nobody speaks: off once, the microphone is freed", async () => {
    const line = await start(60);
    await tick(30);
    expect(line.off()).toBe(0);
    expect(line.mode.view.get()).toMatchObject({ kind: "listening", offIn: 1 }); // announced
    await tick(80);
    expect(line.off()).toBe(1);
    expect(line.log).toContain("close");
  });

  test("words start it anew; sound without words does not", async () => {
    const line = await start(100);
    await tick(70);
    line.hear(1, { type: "commit", words: [{ text: "Так", start: 0.5, end: 1 }] });
    await tick(60);
    expect(line.off()).toBe(0);
    line.hear(2);
    await tick(70);
    expect(line.off()).toBe(1);
    expect(line.composer).toEqual(["Так."]); // said and not sent: not lost
  });

  test("sending by hand: the text waits on the line, and only an empty line goes off", async () => {
    let off = 0;
    const line = await startMode({
      rules: { mode: "manual", pause: 2.5, word: "отправить" },
      silence: { after: 60, awaiting: () => false, off: () => ++off && line.mode.close() },
    });
    line.hear(1, { type: "commit", words: [{ text: "Так", start: 0.5, end: 1 }] });
    line.hear(90);
    await tick(150);
    expect(off).toBe(0);
    expect(line.sent).toEqual([]);
    expect(line.mode.view.get()).toMatchObject({ kind: "listening", final: "Так" });
    line.mode.act(); // the button
    await tick(5);
    expect(line.sent).toEqual(["Так."]);
    await tick(120);
    expect(off).toBe(1);
    expect(line.composer).toEqual([]);
  });

  test("while the agent works, its answer is heard or a text is corrected, it waits", async () => {
    let busy = true;
    const line = await start(60, () => busy);
    await tick(120);
    busy = false;
    line.speaker.add("dev", "a", "ru");
    await tick(120);
    expect(line.mode.view.get().kind).toBe("speaking");
    line.end();
    await tick(20);
    line.hear(1, { type: "commit", words: [{ text: "Стой", start: 0.5, end: 1 }] });
    line.mode.edit();
    await tick(120);
    expect(line.off()).toBe(0);
    line.mode.resume();
    await tick(120);
    expect(line.off()).toBe(1);
  });
});
