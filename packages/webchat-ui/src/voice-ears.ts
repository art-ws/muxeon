// The ears in a real browser (§24.3, §24.4, FR-219): microphone → AudioWorklet → worker.
// Everything here talks to an API with a policy attached; the behaviour lives in
// voice-mode.ts.

import type { VoiceOffer } from "./types";
import { type Ears, VoiceError, type VoiceModeOptions, type VoiceProblem } from "./voice-mode";
import { assetUrl, filesFor, openVoiceThread, post } from "./voice-thread";
import type { FromWorker } from "./voice-worker";

export interface EarsOptions {
  /** Made (and resumed) in the click that switches the mode on, or the browser mutes it. */
  readonly audio: AudioContext;
  readonly offer: VoiceOffer;
  readonly lang: string;
  /** Words to expect, the likelier first. */
  readonly context: string;
  /** Loudness of the microphone, 0…1, some 25 times a second. */
  level(value: number): void;
}

export async function openEars(
  options: EarsOptions,
  listener: Parameters<VoiceModeOptions["openEars"]>[0],
): Promise<Ears> {
  const files = filesFor(options.offer, options.lang);
  if (files === undefined) throw new VoiceError("files");
  // Permission first: nobody downloads 36 MB for a microphone they then refuse.
  const stream = await openMicrophone();
  const closing: (() => void)[] = [
    () => {
      for (const track of stream.getTracks()) track.stop();
    },
  ];
  const close = (): void => {
    for (const step of closing.splice(0)) step();
  };
  try {
    const worker = await openVoiceThread(files, options.lang, options.context, listener.progress);
    closing.push(() => worker.terminate());
    const capture = await openCapture(options.audio, stream);
    closing.push(() => capture.close());

    let paused = true;
    /** Second passes on their way; the worker answers in order. */
    const refining: PromiseWithResolvers<{ words: string; audio: Float32Array }>[] = [];
    capture.onPiece = (pcm) => {
      if (paused) return options.level(0);
      options.level(loudness(pcm));
      post(worker, { type: "audio", pcm }, [pcm.buffer]);
    };
    const lost = (problem: VoiceProblem, message?: string): void => {
      for (const waiting of refining.splice(0)) waiting.reject(new Error(message ?? problem));
      listener.lost(new VoiceError(problem, message));
    };
    worker.onerror = () => lost("engine");
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === "heard") listener.heard(data.turn, data.events, data.now);
      else if (data.type === "refined") refining.shift()?.resolve(data);
      else if (data.type === "error" && data.during === "refine") {
        refining.shift()?.reject(new Error(data.message));
      } else if (data.type === "error") lost("engine", data.message);
    };
    for (const track of stream.getAudioTracks()) track.onended = () => lost("no-microphone");

    return {
      listen: (turn) => post(worker, { type: "start", turn }),
      pause: (value) => {
        paused = value;
      },
      refine: (from, until) => {
        const waiting = Promise.withResolvers<{ words: string; audio: Float32Array }>();
        refining.push(waiting);
        post(worker, { type: "refine", from, until });
        return waiting.promise;
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

async function openMicrophone(): Promise<MediaStream> {
  if (!window.isSecureContext || navigator.mediaDevices === undefined) {
    throw new VoiceError("insecure");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const refused = error instanceof DOMException && error.name === "NotAllowedError";
    throw new VoiceError(refused ? "denied" : "no-microphone", String(error));
  }
}

interface Capture {
  onPiece: (pcm: Float32Array) => void;
  close(): void;
}

async function openCapture(audio: AudioContext, stream: MediaStream): Promise<Capture> {
  await audio.audioWorklet.addModule(assetUrl("voice-worklet.js"));
  const source = audio.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(audio, "voice-capture");
  const capture: Capture = {
    onPiece: () => undefined,
    close: () => {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
    },
  };
  node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => capture.onPiece(data);
  // Its output is silence; connected only because an unconnected node may not be run.
  source.connect(node).connect(audio.destination);
  return capture;
}

/** Loudness as the ear takes it: −60 dB is nothing, −10 dB is full. */
function loudness(pcm: Float32Array): number {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  const db = 10 * Math.log10(sum / pcm.length + 1e-9);
  return Math.max(0, Math.min(1, (db + 60) / 50));
}
