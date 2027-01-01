// The recognizer's thread (§24.4, FR-219): a separate entry point, so that 30 % of a core
// of arithmetic never touches the panel's own. Files come in as bytes — the panel
// downloads and caches them; audio comes in as 40 ms pieces; nothing leaves the browser.

import { VoiceEngine, type VoiceWord } from "./voice-engine";
import { type Heard, VoiceRecognizer } from "./voice-recognizer";

export type ToWorker =
  | {
      readonly type: "load";
      readonly relaxed: ArrayBuffer;
      readonly plain: ArrayBuffer;
      /** gzip, as served. */
      readonly vad: ArrayBuffer;
      readonly model: ArrayBuffer;
      readonly lang: string;
      readonly context: string;
    }
  | { readonly type: "start"; readonly turn: number }
  | { readonly type: "audio"; readonly pcm: Float32Array }
  | { readonly type: "refine"; readonly from: number; readonly until: number }
  /** When each word of a finished recording is said (§24.7) — no utterance involved. */
  | { readonly type: "times"; readonly pcm: Float32Array };

export type FromWorker =
  | { readonly type: "ready" }
  /** `turn` names the utterance: what is still on its way from the last one is stale. */
  | ({ readonly type: "heard"; readonly turn: number } & Heard)
  | { readonly type: "refined"; readonly words: string; readonly audio: Float32Array }
  /** The words so far: a long recording answers several times. */
  | { readonly type: "times"; readonly words: readonly VoiceWord[] }
  | { readonly type: "error"; readonly during: ToWorker["type"]; readonly message: string };

// The worker's own global is not the DOM's `window`.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
};

let engine: VoiceEngine | undefined;
let recognizer: VoiceRecognizer | undefined;
let turn = 0;

async function gunzip(bytes: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function handle(message: ToWorker): Promise<void> {
  switch (message.type) {
    case "load": {
      const wasm = WebAssembly.validate(message.relaxed) ? message.relaxed : message.plain;
      const [vad, model] = await Promise.all([gunzip(message.vad), gunzip(message.model)]);
      engine = await VoiceEngine.load(wasm, vad, model, message.lang);
      engine.setContext(message.context);
      recognizer = new VoiceRecognizer(engine);
      scope.postMessage({ type: "ready" });
      return;
    }
    case "start":
      turn = message.turn;
      recognizer?.start();
      return;
    case "audio":
      if (recognizer !== undefined) {
        scope.postMessage({ type: "heard", turn, ...recognizer.push(message.pcm) });
      }
      return;
    case "refine":
      if (recognizer !== undefined) {
        const { words, audio } = recognizer.refine(message.from, message.until);
        scope.postMessage({ type: "refined", words, audio }, [audio.buffer]);
      }
      return;
    case "times":
      engine?.refine(message.pcm, (words) => scope.postMessage({ type: "times", words }));
  }
}

scope.onmessage = (event) => {
  handle(event.data).catch((error) =>
    scope.postMessage({
      type: "error",
      during: event.data.type,
      message: error instanceof Error ? error.message : String(error),
    }),
  );
};
