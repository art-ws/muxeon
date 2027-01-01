// One utterance at a time over the engine (§24.4, FR-219): keeps the audio of what is
// being said, so the same sound can be recognized once more before it is sent — and
// attached as a recording if the user wants that. DOM-free; the worker owns one.

import type { VoiceEngine, VoiceEvent } from "./voice-engine";

export const VOICE_RATE = 16_000;

/**
 * Silence is not free: after a minute of it the engine works with its full window on
 * every pass, several times slower, and may stop closing sentences (measured). So while
 * nobody speaks it is started afresh every now and then…
 */
const IDLE_RESTART_S = 20;
/** …with the last moments played again — a word that was just beginning is not lost. */
const IDLE_REPLAY_S = 1.5;
/** Audio kept before the first word when the utterance is cut out. */
const LEAD_S = 0.5;

export interface Heard {
  /** Seconds of audio in this utterance — the clock its words are on. */
  readonly now: number;
  readonly events: readonly VoiceEvent[];
}

export class VoiceRecognizer {
  readonly #engine: Pick<VoiceEngine, "start" | "push" | "stop" | "refine">;
  #chunks: Float32Array[] = [];
  #samples = 0;
  #committed = false;
  #speaking = false;
  #listening = false;

  constructor(engine: Pick<VoiceEngine, "start" | "push" | "stop" | "refine">) {
    this.#engine = engine;
  }

  /** Begin a new utterance; whatever was heard before is forgotten. */
  start(): void {
    this.#engine.start();
    this.#chunks = [];
    this.#samples = 0;
    this.#committed = false;
    this.#speaking = false;
    this.#listening = true;
  }

  stop(): void {
    this.#engine.stop();
    this.#chunks = [];
    this.#samples = 0;
    this.#listening = false;
  }

  push(pcm: Float32Array): Heard {
    if (!this.#listening) return { now: 0, events: [] };
    if (!this.#committed && !this.#speaking && this.#samples >= IDLE_RESTART_S * VOICE_RATE) {
      const tail = this.#slice(this.#samples - IDLE_REPLAY_S * VOICE_RATE, this.#samples);
      this.start();
      return this.#feed(concat([tail, pcm]));
    }
    return this.#feed(pcm);
  }

  /**
   * Recognize the words between `from` and `until` seconds again, with the full context.
   * Answers with the text's words and the very audio they came from.
   */
  refine(from: number, until: number): { words: string; audio: Float32Array } {
    const audio = this.#slice((from - LEAD_S) * VOICE_RATE, until * VOICE_RATE);
    return { words: joinWords(this.#engine.refine(audio)), audio };
  }

  #feed(pcm: Float32Array): Heard {
    this.#chunks.push(pcm);
    this.#samples += pcm.length;
    const events = this.#engine.push(pcm);
    for (const event of events) {
      if (event.type === "commit" && event.words.length > 0) this.#committed = true;
      if (event.type === "partial") this.#speaking = event.open.length + event.tail.length > 0;
    }
    return { now: this.#samples / VOICE_RATE, events };
  }

  #slice(from: number, until: number): Float32Array {
    const all = concat(this.#chunks);
    return all.slice(Math.max(0, Math.round(from)), Math.min(all.length, Math.round(until)));
  }
}

function concat(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Words → text: a space between them unless a word is glued to the previous one. */
export const joinWords = (words: readonly { text: string; join?: boolean }[]): string =>
  words.reduce(
    (text, word) => (text === "" || word.join === true ? text + word.text : `${text} ${word.text}`),
    "",
  );
