// What the settings editor keeps on disk (§26.6–§26.8), all of it 0600 and written
// whole: the runtime file, the secrets, the versions, and the note about a change that
// is not confirmed yet.
//
//   <config_dir>/muxeon.runtime.json          the runtime layer
//   <config_dir>/state/secrets.json           NAME → value
//   <config_dir>/state/config-history/*.json  the last 50 versions, secrets hidden
//   <config_dir>/state/config-pending.json    how to undo a change in progress
//   <config_dir>/state/config-rejected.json   the runtime file a start failed with

import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ConfigPriority, EnvSource, SettingDiff } from "@muxeon/config";

export const HISTORY_LIMIT = 50;

/** The text of a file, or undefined when there is none. */
export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Writes whole or not at all; undefined removes the file. */
export function writeText(path: string, text: string | undefined): void {
  if (text === undefined) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// ---- secrets (§26.8, FR-247) ------------------------------------------------------

export const secretsFile = (stateDir: string): string => join(stateDir, "secrets.json");

export function parseSecrets(text: string | undefined): Map<string, string> {
  if (text === undefined) return new Map();
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("secrets.json must be an object of names and values");
  }
  return new Map(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * The `$env` source: the secrets file and the process environment ranked like the two
 * settings files. The values are only handed to the resolver — never put into the
 * process environment, which every agent session would inherit.
 */
export function secretSource(
  secrets: ReadonlyMap<string, string>,
  env: EnvSource,
  priority: ConfigPriority,
): EnvSource {
  return priority === "runtime"
    ? (name) => secrets.get(name) ?? env(name)
    : (name) => env(name) ?? secrets.get(name);
}

/** Is the secrets file in a git checkout that would commit it? */
export function exposedToGit(stateDir: string): boolean {
  const file = secretsFile(stateDir);
  if (readText(file) === undefined) return false;
  try {
    // 0 — ignored, 1 — not ignored, 128 — not a repository at all.
    const run = Bun.spawnSync(["git", "check-ignore", "-q", file], {
      cwd: stateDir,
      stdout: "ignore",
      stderr: "ignore",
    });
    return run.exitCode === 1;
  } catch {
    return false; // no git here — nothing to commit it with
  }
}

// ---- versions (FR-244) ------------------------------------------------------------

export interface ConfigVersion {
  readonly id: string;
  /** unix ms */
  readonly at: number;
  /** The administrator; absent — the state before the panel's first change. */
  readonly by?: string;
  readonly changes: readonly SettingDiff[];
  /** The whole runtime layer of this version, secrets hidden; null — there was no file. */
  readonly runtime: unknown;
}

export class ConfigHistory {
  readonly #dir: string;

  constructor(stateDir: string) {
    this.#dir = join(stateDir, "config-history");
  }

  /** Newest first. A file that does not parse is skipped, not fatal. */
  list(): ConfigVersion[] {
    return this.#names().flatMap((name) => {
      try {
        return [JSON.parse(readFileSync(join(this.#dir, name), "utf8")) as ConfigVersion];
      } catch {
        return [];
      }
    });
  }

  get(id: string): ConfigVersion | undefined {
    return this.list().find((version) => version.id === id);
  }

  add(version: Omit<ConfigVersion, "id">): void {
    const id = `${String(version.at).padStart(15, "0")}-${randomBytes(3).toString("hex")}`;
    writeText(join(this.#dir, `${id}.json`), jsonText({ id, ...version }));
    for (const name of this.#names().slice(HISTORY_LIMIT)) {
      rmSync(join(this.#dir, name), { force: true });
    }
  }

  #names(): string[] {
    try {
      return readdirSync(this.#dir)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }
}

// ---- an unfinished change (FR-246) --------------------------------------------------

export interface PendingChange {
  readonly runtimeFile: string;
  readonly runtime: string | undefined;
  readonly secrets: string | undefined;
}

/** What to put back if this change never gets confirmed — even by the next process. */
export class PendingStore {
  readonly #file: string;
  readonly #stateDir: string;

  constructor(stateDir: string) {
    this.#stateDir = stateDir;
    this.#file = join(stateDir, "config-pending.json");
  }

  write(pending: PendingChange): void {
    writeText(this.#file, jsonText(pending));
  }

  clear(): void {
    rmSync(this.#file, { force: true });
  }

  /** Puts the previous files back; false when nothing was pending. */
  undo(): boolean {
    const text = readText(this.#file);
    if (text === undefined) return false;
    const pending = JSON.parse(text) as PendingChange;
    const rejected = readText(pending.runtimeFile);
    if (rejected !== pending.runtime && rejected !== undefined) {
      writeText(join(this.#stateDir, "config-rejected.json"), rejected);
    }
    writeText(pending.runtimeFile, pending.runtime);
    // Previous values win; a secret that is merely new stays, so that a second attempt
    // does not ask for it again.
    const file = secretsFile(this.#stateDir);
    const secrets = new Map([...parseSecrets(readText(file)), ...parseSecrets(pending.secrets)]);
    if (secrets.size > 0) writeText(file, jsonText(Object.fromEntries(secrets)));
    this.clear();
    return true;
  }
}

/** Does a folder exist — for the editor's remark about an agent's working folder. */
export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
