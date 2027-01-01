// The recognizer's thread, opened (§24.4, FR-219): its files, its worker, its first answer.
// Two things use it, each with a thread of its own — the ears, and the reading along.

import type { VoiceFile, VoiceOffer } from "./types";
import { loadVoiceFiles } from "./voice-files";
import { VoiceError } from "./voice-mode";
import type { FromWorker, ToWorker } from "./voice-worker";

export const assetUrl = (file: string): URL => new URL(`assets/${file}`, document.baseURI);

/** What the thread needs for a language; undefined ⇒ that language is not installed. */
export function filesFor(offer: VoiceOffer, lang: string): readonly VoiceFile[] | undefined {
  const model = offer.models.find((known) => known.languages.includes(lang));
  return model && [offer.relaxed, offer.plain, offer.vad, model];
}

/** `files` — as `filesFor` gives them. */
export async function openVoiceThread(
  files: readonly VoiceFile[],
  lang: string,
  context: string,
  progress: (part: number) => void,
): Promise<Worker> {
  const loaded = await loadVoiceFiles(files, progress).catch((error) => {
    throw new VoiceError("files", String(error));
  });
  const [relaxed, plain, vad, model] = loaded as [
    ArrayBuffer,
    ArrayBuffer,
    ArrayBuffer,
    ArrayBuffer,
  ];
  const worker = new Worker(assetUrl("voice-worker.js"), { type: "module" });
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onerror = () => reject(new VoiceError("engine"));
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) =>
        data.type === "ready"
          ? resolve()
          : reject(new VoiceError("engine", data.type === "error" ? data.message : data.type));
      post(worker, { type: "load", relaxed, plain, vad, model, lang, context }, loaded);
    });
    return worker;
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

export const post = (worker: Worker, message: ToWorker, transfer: Transferable[] = []): void =>
  worker.postMessage(message, transfer);
