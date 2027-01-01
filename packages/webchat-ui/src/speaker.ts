// What is read aloud in this tab, and in which order (§24.7, FR-226). One queue for both
// uses — answers arriving in the voice mode and the ▶ button — so two voices never
// overlap. DOM-free: the sound itself is injected (`Sound`).

import { Observable } from "./observable";
import type { SpeechView } from "./types";

export interface Sound {
  /** Resolves when the audio has ended or was stopped; rejects when it cannot play. */
  play(blob: string): Promise<void>;
  stop(): void;
}

export interface SpeakerState {
  /** The message being heard now. */
  readonly playing?: string;
  /** Messages waiting for their audio or their turn. */
  readonly waiting: readonly string[];
  /** Audio that was there but would not play in this browser. */
  readonly unplayable: ReadonlySet<string>;
}

interface Item {
  readonly id: string;
  readonly peer: string;
  readonly lang: string;
  view: SpeechView;
}

const PENDING: SpeechView = { state: "pending" };
const FAILED: SpeechView = { state: "failed" };

export class Speaker {
  readonly state = new Observable<SpeakerState>({ waiting: [], unplayable: new Set() });
  readonly #sound: Sound;
  readonly #request: (peer: string, id: string, lang: string) => Promise<SpeechView>;
  readonly #settled: (id: string, view: SpeechView) => void;
  #queue: Item[] = [];
  #playing: string | undefined;
  #held = false;
  /** Asked for by hand — a hold does not apply to it. */
  #wanted: string | undefined;

  constructor(options: {
    sound: Sound;
    /** Have the server read one message (§24.6.3). */
    request(peer: string, id: string, lang: string): Promise<SpeechView>;
    /** The server's answer to a request — the panel keeps it beside the message. */
    settled(id: string, view: SpeechView): void;
  }) {
    this.#sound = options.sound;
    this.#request = options.request;
    this.#settled = options.settled;
  }

  /** Read this message after the ones already in line. */
  add(peer: string, id: string, lang: string): void {
    if (this.#playing === id || this.#queue.some((item) => item.id === id)) return;
    const item: Item = { id, peer, lang, view: PENDING };
    this.#queue.push(item);
    this.#forgive(id);
    this.#ask(item);
    this.#publish();
  }

  /** ▶: this one now, instead of whatever was being read. */
  only(peer: string, id: string, lang: string): void {
    this.stop();
    this.#wanted = id;
    this.add(peer, id, lang);
  }

  /** The `speech` event (§24.6.3). */
  onSpeech(id: string, view: SpeechView): void {
    const item = this.#queue.find((queued) => queued.id === id);
    if (item === undefined) return;
    item.view = view;
    this.#next();
  }

  /** Events may have been missed (a reconnect, a server restart): ask again. */
  refresh(): void {
    for (const item of this.#queue) if (item.view.state === "pending") this.#ask(item);
  }

  /** While a person speaks nothing starts; what is being heard goes on. */
  hold(held: boolean): void {
    this.#held = held;
    this.#next();
  }

  /** Silence: what is heard now and everything in line — the text stays, and so does ▶. */
  stop(): void {
    this.#queue = [];
    if (this.#playing !== undefined) this.#sound.stop();
    this.#playing = undefined;
    this.#publish();
  }

  #ask(item: Item): void {
    this.#request(item.peer, item.id, item.lang)
      .catch(() => FAILED)
      .then((view) => {
        // "pending" is news the feed brings too — and by now it may have brought "ready".
        if (view.state === "pending") return;
        this.#settled(item.id, view);
        this.onSpeech(item.id, view);
      });
  }

  /** Play the head of the line if it is its time; order is the order of arrival. */
  #next(): void {
    while (this.#playing === undefined) {
      const head = this.#queue[0];
      if (head === undefined || head.view.state === "pending") break;
      if (this.#held && head.id !== this.#wanted) break;
      this.#queue.shift();
      if (head.view.state === "ready" && head.view.blob !== undefined) {
        this.#play(head.id, head.view.blob);
      }
      // failed/skipped: the message itself says so, the line moves on
    }
    this.#publish();
  }

  #play(id: string, blob: string): void {
    this.#playing = id;
    this.#sound
      .play(blob)
      .catch(() => {
        const { unplayable } = this.state.get();
        this.state.set({ ...this.state.get(), unplayable: new Set(unplayable).add(id) });
      })
      .then(() => {
        if (this.#playing !== id) return; // stopped meanwhile — somebody else's turn
        this.#playing = undefined;
        this.#next();
      });
  }

  #forgive(id: string): void {
    const unplayable = new Set(this.state.get().unplayable);
    if (unplayable.delete(id)) this.state.set({ ...this.state.get(), unplayable });
  }

  #publish(): void {
    const before = this.state.get();
    const waiting = this.#queue.map((item) => item.id);
    if (before.playing === this.#playing && before.waiting.join() === waiting.join()) return;
    this.state.set({
      ...(this.#playing !== undefined ? { playing: this.#playing } : {}),
      waiting,
      unplayable: before.unplayable,
    });
  }
}
