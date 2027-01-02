// The loudspeaker of the voice mode (§24.7): one AudioContext, one sound at a time. Not
// an <audio> element on purpose — a context resumed by the click that asked for speech
// stays allowed to sound for answers that arrive minutes later.

import { blobUrl } from "./api";
import type { Sound } from "./speaker";
import { loudnessOf } from "./waves";

/** A sound being heard: what reading along needs of it (§24.7). */
export interface Playback {
  readonly buffer: AudioBuffer;
  /** Seconds heard so far. */
  position(): number;
}

export class BrowserSound implements Sound {
  /** Called as a sound starts; what it returns — as it ends, by itself or not. */
  onStart: ((playback: Playback) => () => void) | undefined;
  #context: AudioContext | undefined;
  #source: AudioBufferSourceNode | undefined;
  #loading: AbortController | undefined;
  #loudness: (() => number) | undefined;

  /**
   * How loud it is at this very moment, 0…1 (§24.14): undefined while a sound is being
   * loaded, 0 once it has ended.
   */
  loudness = (): number | undefined => this.#loudness?.();

  /** Call from a click: this is what the browser's autoplay rule asks for. */
  unlock(): AudioContext {
    this.#context ??= new AudioContext();
    void this.#context.resume();
    return this.#context;
  }

  /** Nothing to hear for now: let the sound device sleep. */
  rest(): void {
    void this.#context?.suspend();
  }

  async play(blob: string): Promise<void> {
    const context = this.unlock();
    const loading = new AbortController();
    this.#loading = loading;
    this.#loudness = undefined;
    const source = context.createBufferSource();
    try {
      const response = await fetch(blobUrl(blob), { signal: loading.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      source.buffer = await context.decodeAudioData(await response.arrayBuffer());
    } catch (error) {
      if (loading.signal.aborted) return;
      throw error;
    }
    if (loading.signal.aborted) return;
    this.#source = source;
    const { buffer } = source;
    await new Promise<void>((resolve) => {
      source.onended = () => resolve(); // also after stop()
      source.connect(context.destination);
      source.start();
      const from = context.currentTime;
      // What is played now is heard a little later — over Bluetooth, noticeably.
      const position = (): number => context.currentTime - from - (context.outputLatency || 0);
      let at: ((seconds: number) => number) | undefined;
      const loudness = (): number => {
        at ??= loudnessOf(buffer.getChannelData(0), buffer.sampleRate);
        return at(position());
      };
      this.#loudness = loudness;
      source.addEventListener("ended", () => {
        if (this.#loudness === loudness) this.#loudness = () => 0; // else the next one loads
      });
      const ended = this.onStart?.({ buffer, position });
      if (ended !== undefined) source.addEventListener("ended", ended);
    });
  }

  stop(): void {
    this.#loading?.abort();
    this.#source?.stop();
    this.#source = undefined;
  }
}
