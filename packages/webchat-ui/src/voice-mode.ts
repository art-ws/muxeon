// The voice mode itself (§24.3, §24.4, §24.7): who speaks now, what is on the line and
// when a message leaves. A state machine over injected parts — the ears (microphone +
// recognizer), the speaker and the send — so the whole behaviour is tested without a
// browser.
//
// Half-duplex: while an answer is heard the ears are closed, or the agent would answer
// itself through the loudspeakers.

import { Observable } from "./observable";
import type { Speaker } from "./speaker";
import type { VoiceEvent } from "./voice-engine";
import { Utterance, type UtteranceRules, tidyTranscript, withoutSendWord } from "./voice-utterance";

/** Why the mode cannot work — the line says each of them in words (§24.3). */
export type VoiceProblem = "insecure" | "denied" | "no-microphone" | "files" | "engine" | "taken";

export class VoiceError extends Error {
  readonly problem: VoiceProblem;
  constructor(problem: VoiceProblem, message: string = problem) {
    super(message);
    this.name = "VoiceError";
    this.problem = problem;
  }
}

/** What the line shows: always one state and at most one main action. */
export type VoiceView =
  /** `progress` 0…1 of the download; absent while the browser asks for the microphone. */
  | { readonly kind: "loading"; readonly progress?: number }
  | {
      readonly kind: "listening";
      readonly final: string;
      readonly tentative: string;
      readonly muted: boolean;
      /** An answer is being made audible, and nothing has been said meanwhile. */
      readonly preparing?: true;
      /** Seconds until the silence switches the mode off; only when that is near. */
      readonly offIn?: number;
      /** 0…1 of the way to sending; absent while the person goes on speaking. */
      readonly countdown?: number;
    }
  | { readonly kind: "sending"; readonly text: string }
  | { readonly kind: "speaking" }
  /** The ordinary composer is open with the text; `error` — why it came back. */
  | { readonly kind: "editing"; readonly error?: string }
  | { readonly kind: "problem"; readonly problem: VoiceProblem };

export interface Ears {
  /** Begin a new utterance; what is heard from now on is reported with this number. */
  listen(turn: number): void;
  /** Stop (or go on) listening without forgetting the utterance. */
  pause(paused: boolean): void;
  /** Recognize the utterance's words between two moments again, with the full context. */
  refine(from: number, until: number): Promise<{ words: string; audio: Float32Array }>;
  close(): void;
}

export interface VoiceModeOptions {
  openEars(listener: {
    heard(turn: number, events: readonly VoiceEvent[], now: number): void;
    progress(part: number): void;
    lost(error: VoiceError): void;
  }): Promise<Ears>;
  readonly speaker: Speaker;
  readonly rules: UtteranceRules;
  /** Answers with a warning when the text went but something beside it did not. */
  send(text: string, audio: Float32Array | undefined): Promise<string | undefined>;
  /** Hand a text over to the ordinary composer. */
  toComposer(text: string): void;
  /** Switching off by itself when nobody talks (§24.3); absent ⇒ never. */
  readonly silence?: {
    /** So long without a recognized word, ms. */
    readonly after: number;
    /** The agent is at work on something: an answer may come, and it is to be heard. */
    awaiting(): boolean;
    off(): void;
  };
  /** Silence kept after an answer, ms — the room and the loudspeakers have to settle. */
  readonly settle?: number;
}

/** The end of the silence is announced this long before, ms. */
const WARNING_MS = 10_000;

export class VoiceMode {
  readonly view = new Observable<VoiceView>({ kind: "loading" });
  /** A remark under the line; goes with the next message. */
  readonly notice = new Observable<string | undefined>(undefined);
  readonly #options: VoiceModeOptions;
  readonly #leaveSpeaker: () => void;
  #ears: Ears | undefined;
  #utterance: Utterance;
  #turn = 0;
  #muted = false;
  #editing = false;
  #sending: string | undefined;
  /** Messages leave in the order they were said. */
  #sent: Promise<void> = Promise.resolve();
  #settling: ReturnType<typeof setTimeout> | undefined;
  readonly #watching: ReturnType<typeof setInterval> | undefined;
  /** Since when nobody has said anything. */
  #quietSince = Date.now();
  #offIn: number | undefined;
  #closed = false;

  constructor(options: VoiceModeOptions) {
    this.#options = options;
    this.#utterance = new Utterance(options.rules);
    this.#leaveSpeaker = options.speaker.state.subscribe(() => this.#onSpeaker());
    const { silence } = options;
    if (silence !== undefined) {
      const every = Math.min(1000, silence.after / 10);
      this.#watching = setInterval(() => this.#watch(silence), every);
    }
    void this.#open();
  }

  /** Switch off; words that were said but not sent go to the composer. */
  close(): void {
    if (this.#closed) return;
    const words = this.#words();
    this.#closed = true;
    clearTimeout(this.#settling);
    clearInterval(this.#watching);
    this.#leaveSpeaker();
    this.#options.speaker.hold(false);
    this.#options.speaker.stop();
    this.#ears?.close();
    if (words !== "") this.#options.toComposer(words);
  }

  /** The main action of whatever is on the line (§24.3). */
  act(): void {
    const { kind } = this.view.get();
    if (kind === "listening") {
      const verdict = this.#utterance.finish();
      if (verdict.kind === "send") this.#finish(verdict);
    } else if (kind === "speaking") this.#options.speaker.stop();
    else if (kind === "problem") void this.#open();
  }

  /** Esc: one safe step back; what was said is never erased. */
  back(): void {
    const view = this.view.get();
    if (view.kind === "speaking") this.#options.speaker.stop();
    else if (view.kind === "listening" && view.countdown !== undefined) this.edit();
  }

  /** Correct the text by hand: the countdown stops, the composer opens with it. */
  edit(): void {
    if (this.view.get().kind !== "listening") return;
    this.#toEditing(this.#words());
  }

  /** Back to the line — after the edited message was sent, or just so. */
  resume(): void {
    if (!this.#editing) return;
    this.#editing = false;
    if (this.#ears === undefined)
      void this.#open(); // lost while the text was corrected
    else this.#listen();
  }

  mute(): void {
    if (this.view.get().kind !== "listening") return;
    this.#muted = !this.#muted;
    this.#stir();
    this.#ears?.pause(this.#muted);
    this.#show();
  }

  // --- internals -------------------------------------------------------------

  /**
   * Silence counts only while the line listens and nothing is expected: not while an
   * answer is heard or on its way, a message is leaving, or a text is corrected by hand.
   * Sending by hand, nor while a text waits on the line: only the person sends it.
   */
  #watch({ after, awaiting, off }: NonNullable<VoiceModeOptions["silence"]>): void {
    const { waiting } = this.#options.speaker.state.get();
    const kept = this.#options.rules.mode === "manual" && this.#words() !== "";
    if (this.view.get().kind !== "listening" || waiting.length > 0 || kept || awaiting()) {
      this.#stir();
    }
    const left = this.#quietSince + after - Date.now();
    if (left <= 0) {
      off();
      return;
    }
    const offIn = left <= WARNING_MS ? Math.ceil(left / 1000) : undefined;
    if (offIn === this.#offIn) return;
    this.#offIn = offIn;
    const view = this.view.get();
    if (view.kind === "listening") this.#show(view.countdown);
  }

  /** Something happened: the silence begins anew. */
  #stir(): void {
    this.#quietSince = Date.now();
    this.#offIn = undefined;
  }

  async #open(): Promise<void> {
    this.view.set({ kind: "loading" });
    try {
      const ears = await this.#options.openEars({
        heard: (turn, events, now) => this.#heard(turn, events, now),
        progress: (progress) => {
          if (this.view.get().kind === "loading") this.view.set({ kind: "loading", progress });
        },
        lost: (error) => this.#fail(error),
      });
      if (this.#closed) return ears.close();
      this.#ears = ears;
      if (this.#options.speaker.state.get().playing !== undefined) this.#onSpeaker();
      else this.#listen();
    } catch (error) {
      if (!this.#closed) this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    if (this.#closed) return;
    const words = this.#words();
    this.#ears?.close();
    this.#ears = undefined;
    this.#utterance = new Utterance(this.#options.rules);
    if (this.#editing) return; // nobody is talking; the next resume() opens new ears
    if (words !== "") this.#options.toComposer(words);
    this.#options.speaker.hold(false);
    this.view.set({
      kind: "problem",
      problem: error instanceof VoiceError ? error.problem : "engine",
    });
  }

  #listen(): void {
    if (this.#closed || this.#ears === undefined || this.#editing) return;
    this.#utterance = new Utterance(this.#options.rules);
    this.#turn += 1;
    this.#ears.listen(this.#turn);
    this.#ears.pause(this.#muted);
    this.#options.speaker.hold(false); // may start an answer that was waiting
    this.#show();
  }

  #heard(turn: number, events: readonly VoiceEvent[], now: number): void {
    if (this.#closed || turn !== this.#turn) return;
    const before = this.#words();
    this.#utterance.hear(events, now);
    if (this.#words() !== before) this.#stir();
    if (this.view.get().kind === "speaking") return; // the last of it; goes on after the answer
    const verdict = this.#utterance.verdict;
    if (verdict.kind === "send") {
      this.#finish(verdict);
      return;
    }
    if (verdict.kind === "drop") {
      this.#listen();
      return;
    }
    this.#show(verdict.kind === "countdown" ? verdict.progress : undefined);
    this.#options.speaker.hold(this.#words() !== "");
  }

  #finish(said: { from: number; until: number; text: string }): void {
    const refining = this.#ears?.refine(said.from, said.until);
    refining?.catch(() => undefined); // may fail while an earlier message is still leaving
    this.#sending = said.text;
    this.notice.set(undefined);
    // The next utterance begins right away: the recognizer works in order, so nothing
    // said during the second pass or the sending is lost.
    this.#listen();
    this.#sent = this.#sent.then(() => this.#deliver(said.text, refining));
  }

  async #deliver(
    live: string,
    refining: Promise<{ words: string; audio: Float32Array }> | undefined,
  ): Promise<void> {
    const { rules, send } = this.#options;
    let text = live;
    let audio: Float32Array | undefined;
    try {
      const refined = await refining;
      audio = refined?.audio;
      const better = tidyTranscript(withoutSendWord(refined?.words ?? "", rules));
      if (better !== "") text = better;
    } catch {
      // the live text goes (§24.4)
    }
    try {
      this.notice.set(await send(text, audio));
    } catch (error) {
      if (this.#closed) this.#options.toComposer(text);
      else {
        const reason = error instanceof Error ? error.message : String(error);
        const more = this.#words();
        this.#toEditing(more === "" ? text : `${text} ${more}`, reason);
      }
    } finally {
      this.#sending = undefined;
      this.#show();
    }
  }

  #toEditing(text: string, error?: string): void {
    this.#editing = true;
    this.#utterance = new Utterance(this.#options.rules);
    this.#turn += 1; // whatever is still on its way belongs to the text just taken
    this.#ears?.pause(true);
    this.#options.speaker.hold(true);
    this.#options.toComposer(text);
    this.view.set({ kind: "editing", ...(error !== undefined ? { error } : {}) });
  }

  #onSpeaker(): void {
    if (this.#closed || this.#ears === undefined) return;
    const { playing } = this.#options.speaker.state.get();
    clearTimeout(this.#settling);
    if (playing !== undefined) {
      this.#ears.pause(true);
      if (!this.#editing) this.view.set({ kind: "speaking" });
    } else if (this.view.get().kind === "speaking") {
      this.#settling = setTimeout(() => this.#afterAnswer(), this.#options.settle ?? 300);
    } else {
      const view = this.view.get();
      if (view.kind === "listening") this.#show(view.countdown); // an answer is in line, or left it
    }
  }

  /** ▶ may have been pressed in the middle of a sentence: then it simply goes on. */
  #afterAnswer(): void {
    if (this.#words() === "") {
      this.#listen();
      return;
    }
    this.#ears?.pause(this.#muted);
    this.view.set({ kind: "listening", final: "", tentative: "", muted: this.#muted });
    this.#show();
  }

  /** What has been said so far, as a message. */
  #words(): string {
    const { final, tentative } = this.#utterance.text;
    return tidyTranscript(`${final} ${tentative}`);
  }

  #show(countdown?: number): void {
    const { kind } = this.view.get();
    if (this.#closed || this.#editing || kind === "problem") return;
    const { playing, waiting } = this.#options.speaker.state.get();
    if (playing !== undefined) return; // it is on the line
    const { final, tentative } = this.#utterance.text;
    if (this.#sending !== undefined && final === "" && tentative === "") {
      this.view.set({ kind: "sending", text: this.#sending });
      return;
    }
    const next: VoiceView = {
      kind: "listening",
      final,
      tentative,
      muted: this.#muted,
      ...(waiting.length > 0 && this.#words() === "" ? { preparing: true as const } : {}),
      ...(this.#offIn !== undefined ? { offIn: this.#offIn } : {}),
      ...(countdown !== undefined ? { countdown } : {}),
    };
    if (JSON.stringify(next) !== JSON.stringify(this.view.get())) this.view.set(next);
  }
}
