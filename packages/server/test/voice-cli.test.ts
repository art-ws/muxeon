// `muxeon voice fetch|check` (§24.9, FR-227): offline operator tools. The network is a
// fake here — what matters is that nothing unverified ever gets its real name.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/cli/cli";

let dir: string;
let out: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxeon-voice-cli-"));
  out = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const writeConfig = (extra: Record<string, unknown> = {}): void =>
  writeFileSync(
    join(dir, "muxeon.config.json"),
    JSON.stringify({ channels: [{ token: { $env: "NOT_SET_ANYWHERE" } }], ...extra }),
  );

const run = (argv: string[], fetchImpl?: (req: Request) => Promise<Response>): Promise<number> =>
  runCli(["voice", ...argv], {
    stdout: (line) => out.push(line),
    stderr: (line) => out.push(line),
    cwd: dir,
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
  });

describe("muxeon voice", () => {
  test("fetch refuses a file that does not match the manifest and leaves nothing", async () => {
    writeConfig();
    const asked: string[] = [];
    const code = await run(["fetch"], async (req) => {
      asked.push(req.url);
      return new Response("not the engine");
    });
    expect(code).toBe(1);
    expect(out.at(-1)).toContain("does not match the manifest");
    expect(readdirSync(join(dir, "webchat", "voice"))).toEqual([]);
    expect(asked[0]).toMatch(/^https:\/\/raw\.githubusercontent\.com\/.*\/[0-9a-f]{40}\//); // pinned
  });

  test("fetch stops at the declared size instead of filling the disk", async () => {
    writeConfig();
    let sent = 0;
    const endless = new ReadableStream({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    expect(await run(["fetch"], async () => new Response(endless))).toBe(1);
    expect(sent).toBeLessThan(10); // the first file is ~0.9 MB
  });

  test("fetch names an unknown language before downloading anything", async () => {
    writeConfig();
    const code = await run(["fetch", "tlh"], async () => {
      throw new Error("must not be called");
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain('"tlh"');
  });

  test("check reports both halves and needs no channel secrets", async () => {
    const command = join(dir, "tts");
    writeFileSync(command, '#!/bin/sh\nfor a; do [ "$p" = --out ] && cat > "$a"; p=$a; done\n', {
      mode: 0o755,
    });
    writeConfig({ voice: { tts: { command: [command], voices: { ru: "Milena" } } } });
    expect(await run(["check"])).toBe(1); // the recognizer is missing
    expect(out.join("\n")).toContain("recognizer: not installed");
    expect(out.join("\n")).toContain("synthesis: ok");
    expect(out.join("\n")).toContain("(ru)");
  });

  test("check without a voice block says so", async () => {
    writeConfig();
    expect(await run(["check"])).toBe(1);
    expect(out.join("\n")).toContain('no "voice" block');
    expect(existsSync(join(dir, "webchat"))).toBe(false);
  });

  test("anything else is a usage error", async () => {
    writeConfig();
    expect(await run(["dance"])).toBe(2);
  });
});
