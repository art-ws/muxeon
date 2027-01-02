// When is an utterance finished (§24.4, FR-220/FR-221)? The pure half of the voice mode:
// recognizer events in, a verdict out — no timers, no clocks, no DOM, so every rule is a
// test. Time is the time of the AUDIO: while the microphone is paused it stands still.
//
// The engine reports the end of a SENTENCE (`eou`), which is not the end of a message —
// people say three sentences. So `eou` never sends anything; it only tells two things the
// words alone cannot: that there really is a pause (the live text lags behind the voice,
// and "отправить" may simply be the last word recognized SO FAR), and whether the thought
// sounds finished.

import type { VoiceEvent, VoiceWord } from "./voice-engine";
import { joinWords } from "./voice-recognizer";

/** `manual` is `word` whose text also stays on the line until it is sent (§24.3). */
export type VoiceSendMode = "both" | "pause" | "word" | "manual";

export interface UtteranceRules {
  readonly mode: VoiceSendMode;
  /** Silence after the last word that ends the message, seconds. */
  readonly pause: number;
  /** The word (or short phrase) that sends; compared without case and punctuation. */
  readonly word: string;
}

export type Verdict =
  | { readonly kind: "listen" }
  /** Silence is running: `progress` 0…1 of the way to sending. */
  | { readonly kind: "countdown"; readonly progress: number }
  /** Finished: the message is the words between `from` and `until` (seconds). */
  | { readonly kind: "send"; readonly from: number; readonly until: number; readonly text: string }
  /** Only the send word was said — there is nothing to send. */
  | { readonly kind: "drop" };

/** Silence after the send word that makes it a command rather than a word. */
const WORD_SILENCE = 0.7;
/** A shorter pause is breathing — no countdown yet. */
const COUNTDOWN_FROM = 0.7;
/** The engine places a pause slightly before or after the last word's end. */
const EOU_SLACK = 0.1;
/**
 * Sound kept after the last word when the send word follows. Up to the send word itself
 * would be too much: its beginning came out of the second pass as a word of its own.
 */
const TAIL = 0.1;
/** What the live pass makes of a send word it closes too early; not a word otherwise. */
const CUT_SHORT: Readonly<Record<string, string>> = { отправить: "отпра" };

export class Utterance {
  #rules: UtteranceRules;
  #final: VoiceWord[] = [];
  #tentative: readonly VoiceWord[] = [];
  #eou: { readonly at: number; readonly p: number } | undefined;
  #now = 0;

  constructor(rules: UtteranceRules) {
    this.#rules = rules;
  }

  set rules(rules: UtteranceRules) {
    this.#rules = rules;
  }

  hear(events: readonly VoiceEvent[], now: number): void {
    this.#now = now;
    for (const event of events) {
      if (event.type === "commit") this.#final.push(...event.words);
      else if (event.type === "replace") this.#final = [...event.words];
      else if (event.type === "partial") this.#tentative = [...event.open, ...event.tail];
      else this.#eou = event;
    }
  }

  /** What is on the screen: settled words, and the ones that may still change. */
  get text(): { readonly final: string; readonly tentative: string } {
    return { final: joinWords(this.#final), tentative: joinWords(this.#tentative) };
  }

  get verdict(): Verdict {
    const words = this.#words();
    const last = words.at(-1);
    if (last === undefined) return { kind: "listen" };
    const silence = this.#now - last.end;
    const paused = this.#eou !== undefined && this.#eou.at >= last.end - EOU_SLACK;
    const { mode, pause } = this.#rules;

    if (mode !== "pause" && paused && silence >= WORD_SILENCE) {
      const stop = sendWordLength(words, this.#rules.word);
      if (stop > 0) return this.#finish(words.slice(0, -stop), words.at(-stop)?.start);
    }
    if (mode === "word" || mode === "manual") return { kind: "listen" };
    // A thought that sounds unfinished — or a pause the engine has not confirmed — gets
    // twice the time.
    const limit = paused && (this.#eou?.p ?? 0) > 0.5 ? pause : pause * 2;
    if (silence >= limit) return this.#finish(words, undefined);
    // Until the words are settled it may be just the live text catching up: no ring
    // flickering in the middle of a sentence.
    const settled = paused && this.#tentative.length === 0;
    return silence < (settled ? COUNTDOWN_FROM : pause)
      ? { kind: "listen" }
      : { kind: "countdown", progress: silence / limit };
  }

  /** Send what there is, now — the button (§24.3). */
  finish(): Verdict {
    const words = this.#words();
    return words.length === 0 ? { kind: "listen" } : this.#finish(words, undefined);
  }

  #words(): VoiceWord[] {
    return [...this.#final, ...this.#tentative];
  }

  #finish(words: readonly VoiceWord[], cut: number | undefined): Verdict {
    const text = tidyTranscript(joinWords(words));
    const first = words[0];
    if (first === undefined || text === "") return { kind: "drop" };
    const end = (words.at(-1) ?? first).end + TAIL;
    const until = cut === undefined ? this.#now : Math.min(cut, end);
    return { kind: "send", from: first.start, until, text };
  }
}

const plain = (word: string): string =>
  word
    .toLocaleLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** How many of the last words are the send word — 0 when it is not what was said last. */
function sendWordLength(words: readonly VoiceWord[], sendWord: string): number {
  const wanted = sendWord
    .split(/\s+/)
    .map(plain)
    .filter((part) => part !== "");
  if (wanted.length === 0 || wanted.length > words.length) return 0;
  const said = words.slice(-wanted.length).map((word) => plain(word.text));
  const same = (word: string, i: number): boolean =>
    word === wanted[i] || word === CUT_SHORT[wanted[i] ?? ""];
  return said.every(same) ? wanted.length : 0;
}

/**
 * The pass before sending may hear the send word where the live one did not ("отпра" —
 * "отправить"): it is a command there too, never a part of the message.
 */
export function withoutSendWord(text: string, rules: UtteranceRules): string {
  if (rules.mode === "pause") return text;
  const words = text.split(/\s+/).map((word) => ({ text: word, start: 0, end: 0 }));
  const length = sendWordLength(words, rules.word);
  return length === 0 ? text : joinWords(words.slice(0, -length));
}

/**
 * The transcript as a message (§24.4): a dangling "…" or comma — the trace of the cut
 * before the send word — becomes a full stop, and quotes around the WHOLE text go (the
 * engine sometimes takes a lone sentence for a quotation). Punctuation alone is nothing.
 */
export function tidyTranscript(text: string): string {
  let out = text.trim();
  const quoted = /^[«"“]([^«»"“”]*)[»"”]\.?$/u.exec(out);
  if (quoted?.[1] !== undefined) out = quoted[1].trim();
  if (!/[\p{L}\p{N}]/u.test(out)) return "";
  out = out.replace(/\s*(\.{2,}|…|[,;:—–-])$/u, "");
  return /[.!?]$/.test(out) ? out : `${out}.`;
}
