// The audio thread of the voice mode (§24.4, FR-219): microphone blocks in, 40 ms pieces
// of 16 kHz mono out. A separate entry point — an AudioWorklet loads its own module.

import { Resampler } from "./voice-resample";

// The AudioWorklet globals are not in TypeScript's DOM library.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

const PIECE = 640;

class VoiceCapture extends AudioWorkletProcessor {
  readonly #resampler = new Resampler(sampleRate);
  #piece = new Float32Array(PIECE);
  #filled = 0;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel === undefined) return true;
    for (const sample of this.#resampler.push(channel)) {
      this.#piece[this.#filled] = sample;
      this.#filled += 1;
      if (this.#filled < PIECE) continue;
      this.port.postMessage(this.#piece, [this.#piece.buffer]);
      this.#piece = new Float32Array(PIECE);
      this.#filled = 0;
    }
    return true;
  }
}

registerProcessor("voice-capture", VoiceCapture);
