// The speech recognizer behind one small interface — "sound in, events out" (§24.9,
// FR-219): everything that knows tinyasr's memory layout and calling convention is in
// this file, so an upgrade or a replacement of the engine touches nothing else. DOM-free
// and worker-free: the worker drives it in the browser, the tests drive it in bun.
//
// One thread on purpose: threads would need cross-origin isolation headers on the whole
// panel, and one core is enough with room to spare.

/** A recognized word; times are seconds of the audio pushed since `start()`. */
export interface VoiceWord {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Glue to the previous word without a space. */
  readonly join?: boolean;
}

export type VoiceEvent =
  /** Final words, appended to the earlier ones. */
  | { readonly type: "commit"; readonly words: readonly VoiceWord[] }
  /** Words not final yet; replaces the previous partial. */
  | {
      readonly type: "partial";
      readonly open: readonly VoiceWord[];
      readonly tail: readonly VoiceWord[];
    }
  /** All committed words, rewritten. */
  | { readonly type: "replace"; readonly words: readonly VoiceWord[] }
  /** A pause: `p` ≤ 0.5 — the speaker is likely to go on. */
  | { readonly type: "eou"; readonly at: number; readonly p: number };

/** The library version these calls are written for. */
const ENGINE_VERSION = 10;
/** Live text is greedy; the pass before sending is worth a wider search. */
const LIVE_BEAM = 1;
const REFINE_BEAM = 4;
/** How hard the expected words pull (§24.4); the engine's own default is 1.5. */
const CONTEXT_SCORE = 3;
/** The file pass takes audio in pieces of 5 seconds. */
const FILE_CHUNK = 80_000;

interface Exports {
  readonly memory: WebAssembly.Memory;
  tinyasr_version(): number;
  tinyasr_alloc(size: number): number;
  tinyasr_dealloc(ptr: number, size: number): void;
  tinyasr_load(a: number, al: number, v: number, vl: number, err: number, n: number): number;
  tinyasr_clock(): number;
  tinyasr_session_new(
    m: number,
    lang: number,
    clock: number,
    beam: number,
    lowCpu: number,
    err: number,
    n: number,
  ): number;
  tinyasr_session_set_context(s: number, t: number, d: number, c: number, score: number): void;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_free(s: number): void;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, n: number): number;
  tinyasr_file_set_context(f: number, t: number, d: number, c: number, score: number): void;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_free(f: number): void;
}

export class VoiceEngine {
  readonly #x: Exports;
  readonly #models: number;
  readonly #lang: string;
  #session = 0;
  #context = "";

  private constructor(x: Exports, models: number, lang: string) {
    this.#x = x;
    this.#models = models;
    this.#lang = lang;
  }

  /** `vad` and `model` are the UNCOMPRESSED files. */
  static async load(
    wasm: BufferSource,
    vad: Uint8Array,
    model: Uint8Array,
    lang: string,
  ): Promise<VoiceEngine> {
    const instance = new WebAssembly.Instance(await WebAssembly.compile(wasm), {
      env: { now: () => performance.now() / 1000 },
    });
    const x = instance.exports as unknown as Exports;
    const version = x.tinyasr_version();
    if (version !== ENGINE_VERSION) throw new Error(`unexpected engine version ${version}`);
    const models = withBytes(x, model, (m) =>
      withBytes(x, vad, (v) =>
        withError(x, (err, n) => x.tinyasr_load(m, model.length, v, vad.length, err, n)),
      ),
    );
    return new VoiceEngine(x, models, lang);
  }

  /** Words to expect — names, a topic, jargon; applies from the next `start()`/`refine()`. */
  setContext(text: string): void {
    this.#context = text;
  }

  /** Begin a new utterance: the clock of its words starts at zero. */
  start(): void {
    this.stop();
    const x = this.#x;
    this.#session = withText(x, this.#lang, (lang) =>
      withError(x, (err, n) =>
        x.tinyasr_session_new(this.#models, lang, x.tinyasr_clock(), LIVE_BEAM, 0, err, n),
      ),
    );
    withText(x, this.#context, (title) =>
      x.tinyasr_session_set_context(this.#session, title, 0, 0, CONTEXT_SCORE),
    );
  }

  /** Feed live audio (16 kHz mono); answers with what it heard so far. */
  push(pcm: Float32Array): VoiceEvent[] {
    if (this.#session === 0) return [];
    const x = this.#x;
    const answer = withPcm(x, pcm, (p) => x.tinyasr_session_push(this.#session, p, pcm.length));
    return JSON.parse(text(x, answer)) as VoiceEvent[];
  }

  stop(): void {
    if (this.#session !== 0) this.#x.tinyasr_session_free(this.#session);
    this.#session = 0;
  }

  /**
   * Recognize a finished recording once more, with the full context (§24.4). `onWords`
   * gets the words found so far as they come — a long one takes a while.
   */
  refine(pcm: Float32Array, onWords?: (words: readonly VoiceWord[]) => void): VoiceWord[] {
    const x = this.#x;
    const file = withText(x, this.#lang, (lang) =>
      withError(x, (err, n) => x.tinyasr_file_new(this.#models, lang, REFINE_BEAM, err, n)),
    );
    try {
      withText(x, this.#context, (title) =>
        x.tinyasr_file_set_context(file, title, 0, 0, CONTEXT_SCORE),
      );
      const words: VoiceWord[] = [];
      const drain = (): void => {
        for (let r = x.tinyasr_file_next(file); r !== 0; r = x.tinyasr_file_next(file)) {
          words.push(...(JSON.parse(text(x, r)) as VoiceWord[]));
          onWords?.(words);
        }
      };
      for (let at = 0; at < pcm.length; at += FILE_CHUNK) {
        const chunk = pcm.subarray(at, at + FILE_CHUNK);
        withPcm(x, chunk, (p) => x.tinyasr_file_push(file, p, chunk.length));
        drain();
      }
      x.tinyasr_file_finish(file);
      drain();
      return words;
    } finally {
      x.tinyasr_file_free(file);
    }
  }
}

// --- memory ---------------------------------------------------------------------
// The memory may GROW on any call, which detaches earlier views: a view is always made
// anew, right where it is used.

function withBytes<T>(x: Exports, bytes: Uint8Array, use: (ptr: number) => T): T {
  const ptr = x.tinyasr_alloc(bytes.length);
  new Uint8Array(x.memory.buffer).set(bytes, ptr);
  try {
    return use(ptr);
  } finally {
    x.tinyasr_dealloc(ptr, bytes.length);
  }
}

const withText = <T>(x: Exports, value: string, use: (ptr: number) => T): T =>
  withBytes(x, new TextEncoder().encode(`${value}\0`), use);

function withPcm<T>(x: Exports, pcm: Float32Array, use: (ptr: number) => T): T {
  const ptr = x.tinyasr_alloc(pcm.length * 4);
  new Float32Array(x.memory.buffer, ptr, pcm.length).set(pcm);
  try {
    return use(ptr);
  } finally {
    x.tinyasr_dealloc(ptr, pcm.length * 4);
  }
}

/** Run a constructor that answers 0 and explains itself in `err`. */
function withError(x: Exports, make: (err: number, size: number) => number): number {
  const size = 512;
  const err = x.tinyasr_alloc(size);
  try {
    new Uint8Array(x.memory.buffer)[err] = 0;
    const made = make(err, size);
    if (made === 0) throw new Error(text(x, err) || "the speech engine refused to start");
    return made;
  } finally {
    x.tinyasr_dealloc(err, size);
  }
}

function text(x: Exports, ptr: number): string {
  if (ptr === 0) return "[]";
  const bytes = new Uint8Array(x.memory.buffer);
  return new TextDecoder().decode(bytes.slice(ptr, bytes.indexOf(0, ptr)));
}
