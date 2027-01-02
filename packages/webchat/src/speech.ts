// Speech of agent messages (§24.6, FR-224/FR-225): an audio copy of a text that has
// ALREADY been delivered. Two properties shape the module:
//
//   1. The voice only duplicates the text (§10.36). Nothing here is on the delivery
//      path: a synthesis that fails, hangs or never runs changes a small state beside
//      the record, never the record — and never another message.
//   2. The engine is not our business (§24.6.1): the hub is given a `synthesize`
//      function and knows nothing of commands, processes or formats.
//
// Storage is a sidecar next to the pair's log, so the log itself stays a stream of
// envelopes (the §19.4 reasoning):
//
//   <config_dir>/webchat/history/<owner>/<peer>.speech.json   — { messageId: outcome }
//
// `pending` is never written: after a restart an unfinished job is simply absent and
// the ▶ button makes it anew (§24.6.3).

import { readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Signal } from "@muxeon/core";
import { type HistoryStore, encodePeerName } from "./history";
import { speakable } from "./speakable";

/** What a message's speech looks like to the panel (§24.6.3). */
export interface SpeechView {
  readonly state: "pending" | "ready" | "failed" | "skipped";
  /** The audio blob — present exactly when `ready`. */
  readonly blob?: string;
  readonly mime?: string;
  /** Only the beginning was read (`maxChars`, §24.6.2). */
  readonly truncated?: boolean;
  /** Why there is no audio — a short code, never the command's own output (§8.7). */
  readonly reason?: string;
}

export type SpeechMap = Record<string, SpeechView>;

/** A failure of the synthesis whose `reason` may be shown to the user. */
export class SpeechError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.name = "SpeechError";
    this.reason = reason;
  }
}

export interface SpeechHubOptions {
  /**
   * Text → audio bytes (§24.6.1); `agent` is whose answer it is. One call at a time;
   * rejects with the cause.
   */
  synthesize(text: string, lang: string, agent: string, signal: AbortSignal): Promise<Uint8Array>;
  /** File extension and mime of what `synthesize` returns. */
  readonly format: string;
  readonly mime: string;
  readonly maxChars: number;
  /** Blob store (§5.3): returns the opaque id. */
  store(bytes: Uint8Array, hint: { name: string; mime: string }): Promise<string>;
  /** Push to the owner's tabs (§24.6.3). */
  push?(owner: string, event: { peer: string; id: string; speech: SpeechView }): void;
  /** The cause of a failure, for the log; already redacted by the caller (§8.7). */
  warn?(text: string): void;
}

interface Job {
  readonly key: string;
  readonly history: HistoryStore;
  readonly owner: string;
  readonly peer: string;
  readonly record: Signal;
  readonly lang: string;
}

const SIDECAR_SUFFIX = ".speech.json";

export class SpeechHub {
  readonly #options: SpeechHubOptions;
  /** Settled outcomes by sidecar file — the in-memory copy of the disk. */
  readonly #files = new Map<string, SpeechMap>();
  readonly #pending = new Set<string>();
  readonly #queue: Job[] = [];
  readonly #abort = new AbortController();
  #push: SpeechHubOptions["push"];
  #running: Promise<void> | undefined;
  /** Serializes sidecar reads and writes — the history's own idiom. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(options: SpeechHubOptions) {
    this.#options = options;
    this.#push = options.push;
  }

  /** The panel registers its sockets here (the `ReactionsHub` idiom). */
  registerPush(push: NonNullable<SpeechHubOptions["push"]>): void {
    this.#push = push;
  }

  /**
   * An agent's record has just been appended to `owner`'s history. It is read aloud
   * without being asked when it ANSWERS a dictated message of the same pair (§24.6.3);
   * everything else waits for a request.
   */
  async onDelivered(owner: string, history: HistoryStore, record: Signal): Promise<void> {
    if (record.from === owner || record.replyTo === undefined) return;
    const peer = history.peerOf(record);
    const asked = await history.find(record.replyTo, peer);
    // `find` falls through to the other pairs — the anchor must be of THIS one.
    if (asked?.voice === undefined || asked.from !== owner || asked.to !== peer) return;
    await this.request(owner, history, record, asked.voice.lang);
  }

  /**
   * Have one message read aloud. Idempotent: a ready, running or skipped one is
   * returned as it is; only a failed one is tried again.
   */
  async request(
    owner: string,
    history: HistoryStore,
    record: Signal,
    lang: string,
  ): Promise<SpeechView> {
    const peer = history.peerOf(record);
    const key = jobKey(owner, peer, record.id);
    const settled = (await this.#load(history, peer))[record.id];
    if (settled !== undefined && settled.state !== "failed") return settled;
    if (!this.#pending.has(key)) {
      this.#pending.add(key);
      this.#queue.push({ key, history, owner, peer, record, lang });
      this.#push?.(owner, { peer, id: record.id, speech: { state: "pending" } });
      this.#running ??= this.#drain();
    }
    return { state: "pending" };
  }

  /** Speech of the records on one page (§24.6.3) — ids without any do not appear. */
  async map(owner: string, history: HistoryStore, records: readonly Signal[]): Promise<SpeechMap> {
    const out: SpeechMap = {};
    for (const record of records) {
      const peer = history.peerOf(record);
      const view = this.#pending.has(jobKey(owner, peer, record.id))
        ? ({ state: "pending" } as const)
        : (await this.#load(history, peer))[record.id];
      if (view !== undefined) out[record.id] = view;
    }
    return out;
  }

  /** The mime of a speech blob of THIS user (§10.22); undefined ⇒ not theirs or unknown. */
  async mimeOf(history: HistoryStore, blob: string): Promise<string | undefined> {
    for (const peer of await history.peers()) {
      for (const view of Object.values(await this.#load(history, peer))) {
        if (view.blob === blob) return view.mime;
      }
    }
    return undefined;
  }

  /**
   * Forget the speech of records that are no longer in the pair's log: after a clear, a
   * topic delete and on the retention sweep. The audio blobs then go with the next GC.
   */
  async compact(history: HistoryStore, peer: string): Promise<void> {
    await this.#update(history, peer, async (speech) => {
      const live = new Set((await history.all(peer)).map((record) => record.id));
      for (const id of Object.keys(speech)) if (!live.has(id)) delete speech[id];
    });
  }

  /** Sidecar paths — blob references the GC must honour (§5.4). */
  async listFiles(history: HistoryStore): Promise<string[]> {
    try {
      return (await readdir(history.dir))
        .filter((name) => name.endsWith(SIDECAR_SUFFIX))
        .map((name) => join(history.dir, name));
    } catch {
      return []; // no history yet
    }
  }

  /** Stop the running synthesis and drop the rest (§24.6.3: nothing of it is lost text). */
  async stop(): Promise<void> {
    this.#queue.length = 0;
    this.#abort.abort();
    await this.#running;
  }

  /** Resolves when nothing is queued or running — for tests. */
  async idle(): Promise<void> {
    while (this.#running !== undefined) await this.#running;
  }

  // --- internals -------------------------------------------------------------

  async #drain(): Promise<void> {
    for (let job = this.#queue.shift(); job !== undefined; job = this.#queue.shift()) {
      const view = await this.#speak(job);
      if (this.#abort.signal.aborted) break; // a stopped server records no verdict
      try {
        // The record may have been cleared while it was being read: then nothing is kept.
        const live = await job.history.find(job.record.id, job.peer);
        if (live !== undefined) {
          await this.#update(job.history, job.peer, (speech) => {
            speech[job.record.id] = view;
          });
        }
      } catch (error) {
        this.#options.warn?.(`speech of "${job.record.id}" was not saved: ${text(error)}`);
      }
      this.#pending.delete(job.key);
      this.#push?.(job.owner, { peer: job.peer, id: job.record.id, speech: view });
    }
    this.#running = undefined;
  }

  async #speak(job: Job): Promise<SpeechView> {
    const { text: words, truncated } = speakable(textOf(job.record), this.#options.maxChars);
    if (words === "") return { state: "skipped" };
    try {
      const bytes = await this.#options.synthesize(words, job.lang, job.peer, this.#abort.signal);
      const { format, mime } = this.#options;
      const blob = await this.#options.store(bytes, { name: `speech.${format}`, mime });
      return { state: "ready", blob, mime, ...(truncated ? { truncated } : {}) };
    } catch (error) {
      if (!this.#abort.signal.aborted) {
        this.#options.warn?.(`speech of "${job.record.id}" failed: ${text(error)}`);
      }
      return { state: "failed", reason: error instanceof SpeechError ? error.reason : "ERROR" };
    }
  }

  #file(history: HistoryStore, peer: string): string {
    return join(history.dir, `${encodePeerName(peer)}${SIDECAR_SUFFIX}`);
  }

  #load(history: HistoryStore, peer: string): Promise<SpeechMap> {
    return this.#serialize(() => this.#read(this.#file(history, peer)));
  }

  #update(history: HistoryStore, peer: string, change: (speech: SpeechMap) => void): Promise<void> {
    return this.#serialize(async () => {
      const file = this.#file(history, peer);
      const speech = await this.#read(file);
      const before = JSON.stringify(speech);
      await change(speech);
      const after = JSON.stringify(speech);
      if (after === before) return;
      if (after === "{}") {
        await unlink(file).catch(() => undefined);
        return;
      }
      const tmp = `${file}.tmp`;
      await writeFile(tmp, after, "utf8");
      await rename(tmp, file); // atomic (§5.3), same dir
    });
  }

  async #read(file: string): Promise<SpeechMap> {
    const cached = this.#files.get(file);
    if (cached !== undefined) return cached;
    let speech: SpeechMap = {};
    try {
      const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        speech = parsed as SpeechMap;
      }
    } catch {
      // no speech yet, or an unreadable file: the audio can always be made again
    }
    this.#files.set(file, speech);
    return speech;
  }

  #serialize<T>(op: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(op, op);
    this.#chain = next.catch(() => undefined);
    return next;
  }
}

const jobKey = (owner: string, peer: string, id: string): string => `${owner}\0${peer}\0${id}`;

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The text of a payload (§12.5): a plain string or the `text` beside attachments. */
function textOf(record: Signal): string {
  const payload = record.payload;
  if (typeof payload === "string") return payload;
  const inner = (payload as { text?: unknown } | null)?.text;
  return typeof inner === "string" ? inner : "";
}
