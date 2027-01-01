// The real recognizer (§24.9, FR-219) — only where its files are: they are not in the
// repository. Point MUXEON_VOICE_ASSETS at a `webchat/voice` directory filled by
// `muxeon voice fetch` and run on macOS, whose `say` is the speaker.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { VoiceEngine } from "../src/voice-engine";
import { VOICE_RATE, VoiceRecognizer } from "../src/voice-recognizer";
import { Utterance, type Verdict } from "../src/voice-utterance";

const dir = process.env.MUXEON_VOICE_ASSETS ?? "";
const ready = process.platform === "darwin" && dir !== "" && existsSync(join(dir, "tinyasr.wasm"));

const unzipped = (file: string): Uint8Array =>
  new Uint8Array(gunzipSync(readFileSync(join(dir, file))));

/** `text` spoken by macOS, then `silence` seconds of a quiet room. */
function spoken(text: string, silence: number): Float32Array {
  const out = mkdtempSync(join(tmpdir(), "muxeon-say-"));
  try {
    const file = join(out, "x.wav");
    Bun.spawnSync([
      "say",
      "-v",
      "Milena",
      "-o",
      file,
      "--file-format=WAVE",
      "--data-format=LEI16@16000",
      text,
    ]);
    const wav = readFileSync(file);
    const data = wav.indexOf("data") + 8;
    const samples = (wav.length - data) >> 1;
    return Float32Array.from({ length: samples + silence * VOICE_RATE }, (_, i) =>
      i < samples ? wav.readInt16LE(data + i * 2) / 32768 : Math.sin(i * 12.9898) * 0.002,
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

describe.skipIf(!ready)("the engine itself", () => {
  test("a spoken message ends with the send word and comes out clean", async () => {
    const engine = await VoiceEngine.load(
      readFileSync(join(dir, "tinyasr.wasm")),
      unzipped("silero_vad.onnx.gz"),
      unzipped("en-ru-uk.tzf.gz"),
      "ru",
    );
    engine.setContext("прод");
    const recognizer = new VoiceRecognizer(engine);
    const utterance = new Utterance({ mode: "both", pause: 2.5, word: "отправить" });
    recognizer.start();
    const audio = spoken("Проверь стенд и расскажи, что не так. Отправить.", 4);
    let verdict: Verdict = { kind: "listen" };
    for (let at = 0; at < audio.length && verdict.kind !== "send"; at += 640) {
      const { now, events } = recognizer.push(audio.subarray(at, at + 640));
      utterance.hear(events, now);
      verdict = utterance.verdict;
    }
    if (verdict.kind !== "send") throw new Error(`not sent: ${JSON.stringify(utterance.text)}`);
    expect(verdict.text).toBe("Проверь стенд и расскажи, что не так.");
    expect(recognizer.refine(verdict.from, verdict.until).words).toMatch(
      /стенд и расскажи, что не так/,
    );
  });
});
