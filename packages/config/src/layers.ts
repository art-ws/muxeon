// The two settings files and how they become one (§26.2, FR-239). The static file is
// written by a person, the runtime file by Muxeon; neither is a copy or a supplement of
// the other, and neither is ever written because of the other. Both are read anew at
// every load and resolved at once.
//
// What decides the ranking cannot live in a file that is being ranked, so the path and
// the priority come from the static file's `runtimeConfig`, or from the command line,
// which wins.

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { type ConfigLocation, RUNTIME_FILE_NAME } from "./discover";
import { joinPointer } from "./env";
import { ConfigError } from "./error";
import { type MergeResult, mergeLayers } from "./merge";
import { resolveRefs } from "./ref";
import { type ConfigPriority, validateRuntimeConfig } from "./schema";

/** Command-line overrides (§26.2): `--runtime-config`, `--config-priority`, `--no-runtime-config`. */
export interface RuntimeOptions {
  readonly file?: string;
  readonly priority?: ConfigPriority;
  /** `false` ⇒ the runtime file is not read at all — also the way back in. */
  readonly enabled?: boolean;
}

export type LayerName = "static" | "runtime";

export interface ConfigLayers {
  /** Absolute path of the runtime file, whether or not it exists yet. */
  readonly runtimeFile: string;
  readonly priority: ConfigPriority;
  readonly enabled: boolean;
  /** The static layer with `$ref` resolved; `{}` when there is no static file. */
  readonly static: Readonly<Record<string, unknown>>;
  /** The runtime layer as it lies on disk; undefined when absent or switched off. */
  readonly runtime: Readonly<Record<string, unknown>> | undefined;
  /** Both, resolved at once; `$env` references are still references here. */
  readonly merged: MergeResult;
}

type Tree = Record<string, unknown>;

export function readLayers(
  location: Pick<ConfigLocation, "configFile" | "configDir">,
  options: RuntimeOptions = {},
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): ConfigLayers {
  const { configFile, configDir } = location;
  const fixed = existsSync(configFile)
    ? asTree(resolveRefs(parseFile(configFile, readFile), { baseFile: configFile, readFile }))
    : {};
  const block =
    fixed.runtimeConfig === undefined
      ? {}
      : validateRuntimeConfig(fixed.runtimeConfig, "/runtimeConfig");
  const runtimeFile = resolve(configDir, options.file ?? block.file ?? RUNTIME_FILE_NAME);
  if (runtimeFile === configFile) {
    throw new ConfigError("the runtime file must not be the static one", {
      path: "/runtimeConfig/file",
    });
  }
  const priority = options.priority ?? block.priority ?? "runtime";
  const enabled = options.enabled ?? true;
  const runtime =
    enabled && existsSync(runtimeFile)
      ? asRuntime(parseFile(runtimeFile, readFile), runtimeFile)
      : undefined;
  return {
    runtimeFile,
    priority,
    enabled,
    static: fixed,
    runtime,
    merged: combine(fixed, runtime, priority),
  };
}

/** The result of two layers under a priority — pure, so an edit can be tried first. */
export function combine(
  fixed: Readonly<Record<string, unknown>>,
  runtime: Readonly<Record<string, unknown>> | undefined,
  priority: ConfigPriority,
): MergeResult {
  const other = runtime ?? {};
  const merged = priority === "runtime" ? mergeLayers(fixed, other) : mergeLayers(other, fixed);
  // Without a runtime file the static one IS the configuration, byte for byte (§10.37).
  return runtime === undefined ? { ...merged, value: fixed } : merged;
}

/** Which file a value came from; undefined — from neither, the default applies. */
export function originOf(
  layers: Pick<ConfigLayers, "priority" | "merged" | "runtime">,
  address: string,
): { readonly layer: LayerName; readonly covered?: unknown } | undefined {
  const origin = layers.merged.origins.get(address);
  if (origin === undefined) return undefined;
  const upper: LayerName = layers.priority;
  const lower: LayerName = upper === "runtime" ? "static" : "runtime";
  return {
    layer: origin.layer === "upper" ? upper : lower,
    ...(origin.covered !== undefined ? { covered: origin.covered } : {}),
  };
}

/** One line for the log at start (§26.4); undefined when there is nothing to say. */
export function layersSummary(layers: ConfigLayers): string | undefined {
  if (layers.runtime === undefined) return undefined;
  let set = 0;
  let covers = 0;
  for (const address of layers.merged.origins.keys()) {
    const origin = originOf(layers, address);
    if (origin?.layer === "runtime") set += 1;
    if (origin?.covered !== undefined) covers += 1;
  }
  const winner = layers.priority === "runtime" ? "overriding" : "overridden by";
  return `settings from ${basename(layers.runtimeFile)}: ${set} value(s), ${covers} ${winner} the static file, ${layers.merged.removed.size} removal(s)`;
}

/**
 * Parsed JSON whose keys never reach an object's prototype: `__proto__` in a settings
 * file is a plain key to JSON.parse, and copying it would be an assignment.
 */
function parseFile(path: string, readFile: (path: string) => string): unknown {
  try {
    return JSON.parse(readFile(path), (key, value) => (key === "__proto__" ? undefined : value));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new ConfigError(`${basename(path)} is not valid JSON: ${detail}`);
  }
}

function asTree(value: unknown): Tree {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ConfigError("expected an object", { path: "" });
  }
  return value as Tree;
}

/** The runtime file is rewritten whole, so it can hold neither `$ref` nor its own rank. */
function asRuntime(value: unknown, path: string): Tree {
  const tree = asTree(value);
  if (Object.hasOwn(tree, "runtimeConfig")) {
    throw new ConfigError(`${basename(path)} cannot set its own priority — use the static file`, {
      path: "/runtimeConfig",
    });
  }
  rejectRefs(tree, "", path);
  return tree;
}

function rejectRefs(value: unknown, at: string, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => rejectRefs(item, joinPointer(at, String(i)), path));
  } else if (typeof value === "object" && value !== null) {
    if (Object.hasOwn(value, "$ref")) {
      throw new ConfigError(`$ref is not supported in ${basename(path)}`, { path: at });
    }
    for (const [key, child] of Object.entries(value)) {
      rejectRefs(child, joinPointer(at, key), path);
    }
  }
}
