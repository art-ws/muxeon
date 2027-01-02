// Launcher + config discovery (§7.4, FR-32). Resolves which config file to load
// and computes <config_dir> — the base for central routines (§6.2), relative
// $ref (§7.2), the gitignored .env (§7.3), the queue root <config_dir>/queue
// (§5.3), and routine state <config_dir>/state (§6). Fail-fast: an explicit path
// that is missing, or no config by convention, is a fatal ConfigError listing the
// paths checked.

import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ConfigError } from "./error";
import type { RuntimeOptions } from "./layers";
import { CONFIG_PRIORITIES } from "./schema";

// Convention names, in priority order (§7.4).
const CONFIG_NAMES = ["muxeon.config.json", join(".muxeon", "config.json")];

/** The settings file Muxeon writes itself (§26.2), next to the static one. */
export const RUNTIME_FILE_NAME = "muxeon.runtime.json";

export interface ConfigLocation {
  /**
   * Absolute path to the static config file. It may not exist: an instance configured
   * entirely in the panel has only the runtime file (§26.10).
   */
  readonly configFile: string;
  /** <config_dir> — the directory of the config file; base for all derived paths. */
  readonly configDir: string;
  /** Default queue root <config_dir>/queue (overridable by server.queueDir, §5.3). */
  readonly queueDir: string;
  /** Routine state directory <config_dir>/state (§6). */
  readonly stateDir: string;
  /** Central routines directory <config_dir>/routines (§6.2). */
  readonly routinesDir: string;
  /** Gitignored .env path <config_dir>/.env (§7.3). */
  readonly envFile: string;
}

export interface DiscoverOptions {
  /** Explicit path from `--config`/positional; used as-is (must exist). */
  readonly explicitPath?: string;
  /** Nothing is there yet, and that is intended (§26.10): configure from nothing. */
  readonly init?: boolean;
  /** Where convention search begins (and explicit relative paths resolve); default cwd. */
  readonly startDir?: string;
}

export function discoverConfig(options: DiscoverOptions = {}): ConfigLocation {
  const startDir = resolve(options.startDir ?? process.cwd());
  const init = options.init === true;
  return options.explicitPath !== undefined
    ? locateExplicit(options.explicitPath, startDir, init)
    : locateByConvention(startDir, init);
}

function locateExplicit(explicitPath: string, startDir: string, init: boolean): ConfigLocation {
  const absolute = isAbsolute(explicitPath) ? explicitPath : resolve(startDir, explicitPath);
  if (!isFile(absolute) && !init && !isFile(join(dirname(absolute), RUNTIME_FILE_NAME))) {
    throw new ConfigError(`config file not found at "${absolute}"`);
  }
  return locationFrom(absolute);
}

function locateByConvention(startDir: string, init: boolean): ConfigLocation {
  const checked: string[] = [];
  let dir = startDir;
  for (;;) {
    for (const name of CONFIG_NAMES) {
      const candidate = join(dir, name);
      checked.push(candidate);
      if (isFile(candidate)) return locationFrom(candidate);
      // Configured in the panel from nothing (§26.10): the runtime file alone marks it.
      if (isFile(join(dirname(candidate), RUNTIME_FILE_NAME))) return locationFrom(candidate);
    }
    // `--init` is about this folder: a config further up is another instance's.
    if (init) return locationFrom(join(startDir, CONFIG_NAMES[0] as string));
    const parent = dirname(dir);
    if (parent === dir) {
      throw new ConfigError(
        `no config found by convention (looked for ${CONFIG_NAMES.join(", ")} from "${startDir}" upward); checked:\n  ${checked.join("\n  ")}\nto set up a new instance in this folder: muxeon --init`,
      );
    }
    dir = parent;
  }
}

function locationFrom(configFile: string): ConfigLocation {
  const configDir = dirname(configFile);
  return {
    configFile,
    configDir,
    queueDir: join(configDir, "queue"),
    stateDir: join(configDir, "state"),
    routinesDir: join(configDir, "routines"),
    envFile: join(configDir, ".env"),
  };
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

/** What the command line says about the configuration (§7.4, §26.2). */
export interface LaunchArgs {
  readonly configFile?: string;
  readonly runtime: RuntimeOptions;
  /** Set up from nothing in this folder (§26.10). */
  readonly init?: boolean;
  /** Where the first run listens, and the panel after it. */
  readonly panel?: { readonly port?: number; readonly bind?: string };
}

/**
 * Parses the launcher's argv: an optional config path (positional or `--config`) and
 * the runtime-settings switches. Unknown flags are ignored, as they always were.
 */
export function parseLaunchArgs(argv: readonly string[]): LaunchArgs {
  const rest: string[] = [];
  const values = new Map<string, string>();
  let enabled: boolean | undefined;
  let init = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    const flag = VALUE_FLAGS.find((name) => arg === name || arg.startsWith(`${name}=`));
    if (flag !== undefined) {
      const value = arg === flag ? argv[++i] : arg.slice(flag.length + 1);
      if (value === undefined) throw new ConfigError(`${flag} requires a value`);
      values.set(flag, value);
    } else if (arg === "--no-runtime-config") enabled = false;
    else if (arg === "--init") init = true;
    else rest.push(arg);
  }
  const configFile = values.get("--config") ?? rest.find((arg) => !arg.startsWith("-"));
  const file = values.get("--runtime-config");
  const wanted = values.get("--config-priority");
  const priority = CONFIG_PRIORITIES.find((known) => known === wanted);
  if (wanted !== undefined && priority === undefined) {
    throw new ConfigError(`--config-priority must be one of ${CONFIG_PRIORITIES.join(", ")}`);
  }
  if (init && enabled === false) {
    throw new ConfigError("--init needs the runtime file: drop --no-runtime-config");
  }
  const port = values.get("--panel-port");
  if (port !== undefined && !(/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65536)) {
    throw new ConfigError("--panel-port must be a port number");
  }
  const bind = values.get("--panel-bind");
  return {
    ...(configFile !== undefined ? { configFile } : {}),
    ...(init ? { init } : {}),
    ...(port !== undefined || bind !== undefined
      ? {
          panel: {
            ...(port !== undefined ? { port: Number(port) } : {}),
            ...(bind !== undefined ? { bind } : {}),
          },
        }
      : {}),
    runtime: {
      // Relative to where the command was typed, like the config path itself.
      ...(file !== undefined ? { file: resolve(file) } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    },
  };
}

const VALUE_FLAGS = [
  "--config",
  "--runtime-config",
  "--config-priority",
  "--panel-port",
  "--panel-bind",
];
