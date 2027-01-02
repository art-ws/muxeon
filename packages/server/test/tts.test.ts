// The synthesis command (§24.6.1, FR-224) against real processes: what it is given, what
// counts as success, and that nothing it does can outlive or leak out of the call.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SpeechError } from "@muxeon/webchat";
import { type RunTtsOptions, assertTtsCommand, runTts } from "../src/tts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxeon-tts-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A stub command; `$OUT` is its --out value, the whole argv is in `$dir/argv`. */
function stub(body: string): string {
  const path = join(dir, `stub-${Math.random().toString(36).slice(2)}`);
  writeFileSync(
    path,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/argv"\nfor a; do [ "$p" = --out ] && OUT=$a; p=$a; done\n${body}\n`,
    { mode: 0o755 },
  );
  return path;
}

const failure = async (
  command: string,
  config: Record<string, unknown> = {},
  options: RunTtsOptions = {},
): Promise<SpeechError> => {
  try {
    await runTts({ command: [command], ...config }, "text", "ru", options);
  } catch (error) {
    return error as SpeechError;
  }
  throw new Error("expected a failure");
};

describe("the synthesis command (§24.6.1)", () => {
  test("text on stdin, the fixed options in argv, bytes of --out back", async () => {
    const command = stub('{ printf "audio:"; cat; } > "$OUT"');
    const text = "Привет; $(touch pwned) --out /etc/x";
    const audio = await runTts(
      { command: [command, "--mine"], format: "mp3", voices: { ru: "Milena" } },
      text,
      "ru-RU",
    );
    expect(new TextDecoder().decode(audio)).toBe(`audio:${text}`);
    const argv = readFileSync(join(dir, "argv"), "utf8").trimEnd().split("\n");
    const out = argv[6] as string;
    expect(argv).toEqual([
      "--mine",
      ...["--lang", "ru-RU", "--format", "mp3", "--out", out],
      ...["--voice", "Milena"],
    ]);
    expect(out).toStartWith("/");
    expect(argv.join("\n")).not.toContain("Привет"); // never in argv (§8.7)
    expect(existsSync(out)).toBe(false); // the per-call directory is gone
  });

  test("no voice for the language ⇒ no --voice", async () => {
    await runTts({ command: [stub('echo x > "$OUT"')], voices: { ru: "M" } }, "hi", "en");
    expect(readFileSync(join(dir, "argv"), "utf8")).not.toContain("--voice");
  });

  test("the coordinator's secrets are not in the command's environment", async () => {
    const command = stub('env > "$OUT"');
    const audio = await runTts({ command: [command], env: { TTS_KEY: "mine" } }, "x", "ru", {
      env: {
        PATH: process.env.PATH,
        HOME: "/home/x",
        TELEGRAM_TOKEN: "top-secret",
        https_proxy: "p",
      },
    });
    const env = new TextDecoder().decode(audio);
    expect(env).toContain("TTS_KEY=mine");
    expect(env).toContain("HOME=/home/x");
    expect(env).toContain("https_proxy=p");
    expect(env).not.toContain("top-secret");
  });

  test("the command knows whose answer it reads, and only from the server", async () => {
    const command = stub('echo "${MUXEON_AGENT_NAME-unset}" > "$OUT"');
    const named = async (agent?: string, env?: Record<string, string>): Promise<string> => {
      const config = { command: [command], ...(env !== undefined ? { env } : {}) };
      const audio = await runTts(config, "x", "ru", {
        ...(agent !== undefined ? { agent } : {}),
        env: { PATH: process.env.PATH, MUXEON_AGENT_NAME: "the-server's-own" },
      });
      return new TextDecoder().decode(audio).trim();
    };
    const configured = { MUXEON_AGENT_NAME: "from-tts-env" };
    expect(await named("writer")).toBe("writer");
    expect(await named("editor", configured)).toBe("editor");
    expect(await named()).toBe("unset"); // not an empty string
    expect(await named(undefined, configured)).toBe("unset");
    // …and the options are what they were: a strict command would refuse a new one.
    const argv = readFileSync(join(dir, "argv"), "utf8").trimEnd().split("\n");
    expect(argv.filter((arg) => arg.startsWith("--"))).toEqual(["--lang", "--format", "--out"]);
  });

  test("a non-zero exit fails even with a file, and the log text hides tts.env", async () => {
    const command = stub('echo x > "$OUT"; echo "bad key $KEY" >&2; exit 3');
    const error = await failure(command, { env: { KEY: "sk-12345" } });
    expect(error.reason).toBe("COMMAND");
    expect(error.message).toContain("exited with 3");
    expect(error.message).toContain("bad key [redacted]");
  });

  test("exit 0 with no file, an empty file or a symlink is not audio", async () => {
    expect((await failure(stub("exit 0"))).reason).toBe("NO_AUDIO");
    expect((await failure(stub(': > "$OUT"'))).reason).toBe("NO_AUDIO");
    expect((await failure(stub('ln -s /etc/hosts "$OUT"'))).reason).toBe("NO_AUDIO");
  });

  test("a command that never reads its stdin still succeeds", async () => {
    const command = stub('echo ok > "$OUT"');
    const audio = await runTts({ command: [command] }, "я".repeat(300_000), "ru");
    expect(audio.byteLength).toBe(3);
  });

  test("a timeout kills the whole process group, children included", async () => {
    const command = stub(`sleep 30 & echo $! > "${dir}/child"; sleep 30`);
    const started = Date.now();
    const error = await failure(command, { timeout: "300ms" });
    expect(error.reason).toBe("TIMEOUT");
    expect(Date.now() - started).toBeLessThan(5000);
    const child = Number(readFileSync(join(dir, "child"), "utf8"));
    await Bun.sleep(100);
    expect(() => process.kill(child, 0)).toThrow(); // ESRCH
  });

  test("a command that ignores SIGTERM is killed after the grace", async () => {
    const command = stub("trap '' TERM; while :; do sleep 0.1; done");
    const error = await failure(command, { timeout: "200ms" }, { killGraceMs: 200 });
    expect(error.reason).toBe("TIMEOUT");
  });

  test("a stopping server takes the synthesis down with it", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    const error = await failure(stub("sleep 30"), {}, { signal: abort.signal });
    expect(error.reason).toBe("STOPPED");
  });
});

describe("examples/tts-say", () => {
  test("what `say` would obey or choke on does not reach it as such", async () => {
    // `say` drops everything after a <word>, silently; here it is a program that echoes.
    writeFileSync(
      join(dir, "say"),
      '#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncat > "$2"\n',
      { mode: 0o755 },
    );
    const command = join(import.meta.dir, "../../../examples/tts-say");
    const run = Bun.spawn([command, "--lang", "ru", "--format", "wav", "--out", join(dir, "out")], {
      env: { PATH: `${dir}:${process.env.PATH}` },
      stdin: new TextEncoder().encode("Адрес #/chat/<агент>?topic. [[slnc 9]] Если a < b."),
    });
    expect(await run.exited).toBe(0);
    expect(readFileSync(join(dir, "out"), "utf8")).toBe(
      "Адрес #/chat/ агент>?topic. [ [slnc 9]] Если a < b.",
    );
  });
});

describe("boot check (§24.8)", () => {
  test("a missing, non-executable or directory command cannot be configured", () => {
    const plain = join(dir, "plain");
    writeFileSync(plain, "#!/bin/sh\n", { mode: 0o644 });
    for (const command of [join(dir, "nope"), plain, dir]) {
      expect(() => assertTtsCommand({ command: [command] })).toThrow("cannot be run");
    }
    expect(() => assertTtsCommand({ command: [stub("")] })).not.toThrow();
  });
});
