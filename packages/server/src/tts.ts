// The synthesis command (§24.6.1, FR-224): the ONE place that knows how a text becomes
// an audio file. The contract is fixed and everything behind it is the operator's choice —
// a system voice, a local model, a cloud API:
//
//   <command…> --lang <BCP-47> --format <ext> --out <abs path> [--voice <name>]
//   text on stdin · exit 0 AND a non-empty regular file = success
//   MUXEON_AGENT_NAME in the environment = whose answer is being read
//
// The text comes from an agent and is untrusted (§8.7): it travels ONLY through stdin,
// never through argv, and there is no shell. The command gets a short environment of its
// own — never the coordinator's, where the channel secrets live.

import { spawn } from "node:child_process";
import { constants, accessSync, statSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VOICE_DEFAULT_FORMAT,
  VOICE_DEFAULT_TIMEOUT,
  type VoiceFormat,
  type VoiceTtsConfig,
} from "@muxeon/config";
import { parseRetainAge } from "@muxeon/orchestrator";
import { SpeechError } from "@muxeon/webchat";
import { createTextRedactor } from "./redact";

export const TTS_MIME: Readonly<Record<VoiceFormat, string>> = {
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

/** What the command inherits (§24.6.1); everything else it needs comes from `tts.env`. */
const INHERITED_ENV = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  ...["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [
    name,
    name.toLowerCase(),
  ]),
];

/**
 * Whose answer is read, so that a command may give each agent a voice of its own. A
 * variable and not an option: a command that does not know it must keep working.
 */
const AGENT_ENV = "MUXEON_AGENT_NAME";

/** How much of stderr goes to the log. */
const STDERR_TAIL = 2048;
/** From SIGTERM to SIGKILL. */
const KILL_GRACE_MS = 5000;

/** Boot check (§24.8): a command that cannot run must fail the start, not the answer. */
export function assertTtsCommand(config: VoiceTtsConfig): void {
  const command = config.command[0] as string;
  try {
    if (!statSync(command).isFile()) throw new Error("not a file");
    accessSync(command, constants.X_OK);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`voice.tts.command "${command}" cannot be run: ${why}`);
  }
}

/** The voice for a language: an exact tag first, then its base ("ru-RU" → "ru"). */
export function voiceFor(config: VoiceTtsConfig, lang: string): string | undefined {
  return config.voices?.[lang] ?? config.voices?.[lang.split("-")[0] ?? ""];
}

export interface RunTtsOptions {
  /** The answering agent's topology name; absent ⇒ nobody's answer (`voice check`). */
  readonly agent?: string;
  readonly signal?: AbortSignal;
  /** Process environment to inherit from; injectable for tests. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly killGraceMs?: number;
}

/** One synthesis: text in, audio bytes out; a {@link SpeechError} with the cause otherwise. */
export async function runTts(
  config: VoiceTtsConfig,
  text: string,
  lang: string,
  options: RunTtsOptions = {},
): Promise<Uint8Array> {
  const format = config.format ?? VOICE_DEFAULT_FORMAT;
  const voice = voiceFor(config, lang);
  const dir = await mkdtemp(join(tmpdir(), "muxeon-tts-"));
  try {
    const out = join(dir, `speech.${format}`);
    const args = ["--lang", lang, "--format", format, "--out", out];
    if (voice !== undefined) args.push("--voice", voice);
    await execute([...config.command, ...args], text, {
      cwd: dir,
      env: commandEnv(config, options.env ?? process.env, options.agent),
      timeoutMs: parseRetainAge(config.timeout ?? VOICE_DEFAULT_TIMEOUT),
      killGraceMs: options.killGraceMs ?? KILL_GRACE_MS,
      redact: createTextRedactor(Object.values(config.env ?? {})),
      signal: options.signal,
    });
    // lstat: a symlink is not a file the command made — it could point anywhere (§8.7).
    const info = await lstat(out).catch(() => undefined);
    if (info === undefined || !info.isFile() || info.size === 0) {
      throw new SpeechError("NO_AUDIO", "the synthesis command left no audio file");
    }
    return new Uint8Array(await readFile(out));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function commandEnv(
  config: VoiceTtsConfig,
  source: Readonly<Record<string, string | undefined>>,
  agent: string | undefined,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, config.env);
  // Only the server knows who answered: a value from `tts.env` would be a wrong name.
  delete env[AGENT_ENV];
  if (agent !== undefined) env[AGENT_ENV] = agent;
  return env;
}

interface ExecuteOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly killGraceMs: number;
  readonly redact: (text: string) => string;
  readonly signal: AbortSignal | undefined;
}

/** Run argv with `input` on stdin; rejects on a non-zero exit, a timeout and an abort. */
function execute(argv: readonly string[], input: string, options: ExecuteOptions): Promise<void> {
  const { signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) return reject(new SpeechError("STOPPED", "the server stopped"));
    // Its own process group: a wrapper script's children must die with it (§24.6.1).
    const child = spawn(argv[0] as string, argv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    let failure: SpeechError | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const kill = (name: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, name);
      } catch {
        // already gone
      }
    };
    const terminate = (error: SpeechError): void => {
      if (failure !== undefined) return;
      failure = error;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), options.killGraceMs);
    };
    const timer = setTimeout(
      () => terminate(new SpeechError("TIMEOUT", `no audio within ${options.timeoutMs}ms`)),
      options.timeoutMs,
    );
    const onAbort = (): void => terminate(new SpeechError("STOPPED", "the server stopped"));
    signal?.addEventListener("abort", onAbort);
    const settle = (error?: Error): void => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort); // one listener per call, never a leak (T348)
      if (error === undefined) resolve();
      else reject(error);
    };
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });
    // A command that exits without reading its input closes the pipe — its exit code
    // is the verdict, not the broken pipe.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    child.on("error", (error) => settle(new SpeechError("COMMAND", error.message)));
    child.on("close", (code) => {
      if (failure !== undefined) {
        kill("SIGKILL"); // whatever in the group outlived the SIGTERM
        return settle(failure);
      }
      if (code === 0) return settle();
      const tail = options.redact(stderr.trim());
      settle(
        new SpeechError(
          "COMMAND",
          `the synthesis command exited with ${code}${tail === "" ? "" : `: ${tail}`}`,
        ),
      );
    });
  });
}
