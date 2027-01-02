// `muxeon config show|check` (§26.4, FR-241): what the server would run with, and which
// of the two settings files each value comes from. Works without a running server.

import { createDefaultRegistry } from "@muxeon/adapters";
import {
  type ConfigLayers,
  discoverConfig,
  hasEnvKey,
  joinPointer,
  layersSummary,
  loadConfigFile,
  maskSecrets,
  originOf,
  parseLaunchArgs,
  readLayers,
} from "@muxeon/config";
import type { CliIO } from "./cli";

const USAGE =
  "usage: muxeon config show [--origin] | config check  (+ --config, --runtime-config, --config-priority, --no-runtime-config)";
const HIDDEN = "[hidden]";

export function runConfigCli(argv: readonly string[], io: CliIO): number {
  const [action, ...rest] = argv;
  const origin = rest.includes("--origin");
  const { configFile, runtime } = parseLaunchArgs(rest.filter((arg) => arg !== "--origin"));
  if (action !== "show" && !(action === "check" && !origin)) {
    io.stderr(USAGE);
    return 2;
  }
  const location = discoverConfig({
    startDir: io.cwd ?? process.cwd(),
    ...(configFile !== undefined ? { explicitPath: configFile } : {}),
  });
  if (action === "show") {
    // Unresolved on purpose: showing the settings must not demand the secrets (§7.3).
    const layers = readLayers(location, runtime);
    if (origin) for (const line of originLines(layers)) io.stdout(line);
    else io.stdout(JSON.stringify(maskSecrets(layers.merged.value, HIDDEN), null, 2));
    return 0;
  }
  const { config, warnings, layers } = loadConfigFile(location.configFile, {
    runtime,
    knownAdapterTypes: createDefaultRegistry({ stateDir: location.stateDir }).types(),
  });
  for (const warning of warnings) io.stdout(`warning: ${warning}`);
  const summary = layersSummary(layers);
  if (summary !== undefined) io.stdout(summary);
  io.stdout(
    `ok: ${config.agents.length} agent(s), ${config.users?.length ?? 0} user(s), ${config.channels.length} channel(s)`,
  );
  return 0;
}

function originLines(layers: ConfigLayers): string[] {
  const shown = flatten(maskSecrets(layers.merged.value, HIDDEN), layers);
  const lines = shown.map(([address, value]) => {
    const origin = originOf(layers, address);
    const covers = origin?.covered !== undefined ? ", overrides the other file" : "";
    return `${address} = ${JSON.stringify(value)}  (${origin?.layer ?? "?"}${covers})`;
  });
  return [...lines, ...[...layers.merged.removed.keys()].map((address) => `${address}  (removed)`)];
}

/** Values by address, in the same grain the merge recorded their origins. */
function flatten(tree: unknown, layers: ConfigLayers, at = ""): [string, unknown][] {
  if (layers.merged.origins.has(at)) return [[at, tree]];
  if (typeof tree !== "object" || tree === null || hasEnvKey(tree)) return [];
  if (!Array.isArray(tree)) {
    return Object.entries(tree).flatMap(([key, child]) =>
      flatten(child, layers, joinPointer(at, key)),
    );
  }
  return tree.flatMap((item: Record<string, unknown>) => {
    const name = item.name ?? item.key ?? item.slash ?? item.type;
    return flatten(item, layers, joinPointer(at, String(name)));
  });
}
