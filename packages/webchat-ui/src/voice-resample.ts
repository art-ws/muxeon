// Microphone rate → 16 kHz mono (§24.4, FR-219), block by block, inside the audio thread.
// The microphone is opened at the device's own rate on purpose: asking the browser for a
// 16 kHz context gives silence on some inputs.
//
// A windowed-sinc low-pass before the decimation: without it everything above 8 kHz
// folds back into the speech band as noise.

const OUT_RATE = 16_000;
/** Half-width of the kernel in OUTPUT samples — enough for speech, cheap enough per block. */
const LOBES = 8;

export class Resampler {
  readonly #step: number;
  readonly #radius: number;
  readonly #cutoff: number;
  /** Input samples not consumed yet; `#at` is the next output position inside them. */
  #input = new Float32Array(0);
  #at: number;

  constructor(inputRate: number) {
    this.#step = inputRate / OUT_RATE;
    this.#cutoff = Math.min(1, 1 / this.#step); // relative to the input's Nyquist
    this.#radius = Math.ceil(LOBES / this.#cutoff);
    this.#at = 0;
  }

  /** The output samples this block completes; the filter's delay is half a millisecond. */
  push(block: Float32Array): Float32Array {
    const input = new Float32Array(this.#input.length + block.length);
    input.set(this.#input);
    input.set(block, this.#input.length);
    const out: number[] = [];
    while (this.#at + this.#radius < input.length) {
      out.push(this.#sample(input, this.#at));
      this.#at += this.#step;
    }
    const drop = Math.max(0, Math.floor(this.#at) - this.#radius);
    this.#input = input.slice(drop);
    this.#at -= drop;
    return Float32Array.from(out);
  }

  #sample(input: Float32Array, at: number): number {
    let sum = 0;
    let weight = 0;
    const last = Math.min(input.length - 1, Math.floor(at + this.#radius));
    for (let i = Math.max(0, Math.ceil(at - this.#radius)); i <= last; i += 1) {
      const x = at - i;
      const w = sinc(x * this.#cutoff) * (0.5 + 0.5 * Math.cos((Math.PI * x) / this.#radius));
      sum += (input[i] as number) * w;
      weight += w;
    }
    return weight === 0 ? 0 : sum / weight;
  }
}

const sinc = (x: number): number => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
