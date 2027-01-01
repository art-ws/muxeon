// The voice mode in the config (§24.8, FR-227): a CLOSED top-level block, OFF without
// it. Every violation is fatal with its JSON-pointer path (FR-33).

import { describe, expect, test } from "bun:test";
import { ConfigError } from "../src/error";
import { type MuxeonConfig, validateStructure } from "../src/schema";

const parse = (voice?: unknown): MuxeonConfig =>
  validateStructure({
    server: { port: 8080 },
    agents: [{ name: "writer", type: "claude", tmux: "writer" }],
    topology: { writer: ["alex"] },
    ...(voice !== undefined ? { voice } : {}),
  });

const pathOf = (voice: unknown): string => {
  try {
    parse(voice);
  } catch (error) {
    return error instanceof ConfigError ? (error.path ?? "(no path)") : `unexpected ${error}`;
  }
  return "(no error)";
};

describe("voice block (§24.8)", () => {
  test("absent ⇒ nothing in the config: no voice mode", () => {
    expect(parse().voice).toBeUndefined();
  });

  test("a minimal and a full block pass as they are", () => {
    expect(parse({ tts: { command: ["/opt/tts"] } }).voice).toEqual({
      tts: { command: ["/opt/tts"] },
    });
    const full = {
      tts: {
        command: ["/opt/tts", "--fast"],
        format: "mp3",
        voices: { ru: "Milena", "en-GB": "Daniel" },
        env: { KEY: "secret" },
        timeout: "30s",
        maxChars: 500,
      },
      vocabulary: ["Muxeon"],
    };
    expect(parse(full).voice).toEqual(full as never);
  });

  test.each([
    ["/voice/tts", {}],
    ["/voice/extra", { tts: { command: ["/x"] }, extra: 1 }],
    ["/voice/tts/shell", { tts: { command: ["/x"], shell: true } }],
    ["/voice/tts/command", { tts: {} }],
    ["/voice/tts/command", { tts: { command: [] } }],
    ["/voice/tts/command", { tts: { command: ["say"] } }],
    ["/voice/tts/command/1", { tts: { command: ["/x", ""] } }],
    ["/voice/tts/format", { tts: { command: ["/x"], format: "ogg" } }],
    ["/voice/tts/voices/--out", { tts: { command: ["/x"], voices: { "--out": "a" } } }],
    ["/voice/tts/voices/ru", { tts: { command: ["/x"], voices: { ru: "" } } }],
    ["/voice/tts/timeout", { tts: { command: ["/x"], timeout: "0s" } }],
    ["/voice/tts/maxChars", { tts: { command: ["/x"], maxChars: 0 } }],
    ["/voice/vocabulary/0", { tts: { command: ["/x"] }, vocabulary: [""] }],
  ])("a mistake at %s fails the boot", (path, voice) => {
    expect(pathOf(voice)).toBe(path);
  });
});
