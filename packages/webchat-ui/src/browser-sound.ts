// The loudspeaker of the voice mode (§24.7): one AudioContext, one sound at a time. Not
// an <audio> element on purpose — a context resumed by the click that asked for speech
// stays allowed to sound for answers that arrive minutes later.

import { blobUrl } from "./api";
import type { Sound } from "./speaker";

export class BrowserSound implements Sound {
  #context: AudioContext | undefined;
  #source: AudioBufferSourceNode | undefined;
  #loading: AbortController | undefined;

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
    await new Promise<void>((resolve) => {
      source.onended = () => resolve(); // also after stop()
      source.connect(context.destination);
      source.start();
    });
  }

  stop(): void {
    this.#loading?.abort();
    this.#source?.stop();
    this.#source = undefined;
  }
}
