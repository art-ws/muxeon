// /api/config… behind the panel (§26.6, FR-243). Who may ask is already decided by the
// panel (an administrator with a live session, §10.39); here is only what is answered.
//
//   GET  /                     both layers, secrets hidden, and the revision
//   GET  /schema               the registry the editor is built from
//   POST /check   {changes, secrets?: names to be stored}   what would change, what is wrong
//   POST /apply   {revision, changes, wait}
//   GET  /status               how the last change is going
//   POST /hurry | /cancel | /confirm
//   GET  /history,  POST /history/<id>/restore {revision, wait}
//   PUT  /secrets/<NAME> {value}
//   POST /agents/<name>/restart | /kill

import { basename } from "node:path";
import {
  CONFIG_REGISTRY,
  ConfigError,
  HIDDEN,
  type SettingChange,
  diffTrees,
  hasEnvKey,
  maskSecrets,
} from "@muxeon/config";
import type { SettingsGateway, SettingsRequest } from "@muxeon/webchat";
import { type Loaded, accessMoves } from "./draft";
import { exposedToGit, jsonText, parseSecrets, secretsFile, writeText } from "./files";
import type { ServerHost } from "./host";

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

const fail = (status: number, error: string, more: object = {}): Reply => ({
  status,
  body: { error, ...more },
});
const ok = (body: unknown): Reply => ({ status: 200, body });
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SECRET_MAX = 16 * 1024;

export function createSettingsGateway(host: ServerHost): SettingsGateway {
  return {
    handle: async (request) => {
      // The panel listens a moment before the rest of the server is assembled.
      if (!host.ready) return fail(503, "the server is restarting");
      try {
        return await route(host, request);
      } catch (error) {
        // A settings file that does not parse is the reader's to fix: say which and where.
        if (error instanceof ConfigError) return fail(422, error.message);
        throw error;
      }
    },
  };
}

async function route(host: ServerHost, request: SettingsRequest): Promise<Reply> {
  const { method, path, body } = request;
  const [section = "", name, action] = path.split("/").slice(1).map(decodeURIComponent);
  if (method === "GET") {
    if (path === "") return ok(view(host));
    if (path === "/schema") return ok(CONFIG_REGISTRY);
    if (path === "/status") return ok({ status: host.status ?? null });
    if (path === "/history")
      return ok({ versions: host.history.list().map(({ runtime, ...rest }) => rest) });
  }
  if (method === "PUT" && section === "secrets" && name !== undefined) {
    return putSecret(host, name, body?.value);
  }
  if (method !== "POST") return fail(404, "not found");
  if (path === "/check") return check(host, body);
  if (path === "/apply") return apply(host, request, parseChanges(body?.changes));
  if (path === "/hurry") return done(host, host.hurry());
  if (path === "/cancel") return done(host, host.cancel());
  if (path === "/confirm") return done(host, host.confirm());
  if (section === "history" && name !== undefined && action === "restore") {
    const version = host.history.get(name);
    if (version === undefined) return fail(404, "there is no such version");
    return apply(host, request, [{ op: "replace", value: version.runtime ?? {} }]);
  }
  if (section === "agents" && name !== undefined) {
    if (action === "restart" || action === "kill") return host.controlAgent(name, action);
  }
  return fail(404, "not found");
}

const done = (host: ServerHost, happened: boolean): Reply =>
  happened ? ok({ status: host.status }) : fail(409, "there is nothing to do that with");

function view(host: ServerHost): object {
  const running = host.server.layers;
  const common = {
    status: host.status ?? null,
    editable: running.enabled,
    priority: running.priority,
    adapters: host.adapterTypes(),
    agents: host.server.config.agents.map((agent) => ({
      name: agent.name,
      status: host.server.status(agent.name),
    })),
    warnings: host.server.warnings,
    secretsInGit: exposedToGit(host.location.stateDir),
    files: {
      static: basename(host.location.configFile),
      runtime: basename(running.runtimeFile),
    },
  };
  let loaded: Loaded;
  try {
    loaded = host.read();
  } catch (error) {
    // The server runs on; the editor shows what it runs with and says what is broken.
    return {
      ...common,
      editable: false,
      broken: error instanceof Error ? error.message : String(error),
      static: maskSecrets(running.static, HIDDEN),
      runtime: maskSecrets(running.runtime ?? {}, HIDDEN),
      secrets: {},
      unapplied: [],
    };
  }
  const { layers, snapshot } = loaded;
  return {
    ...common,
    revision: snapshot.revision,
    static: maskSecrets(layers.static, HIDDEN),
    runtime: maskSecrets(layers.runtime ?? {}, HIDDEN),
    secrets: secretNames(host, loaded),
    stale: host.isStale(snapshot),
    unapplied: diffTrees(running.merged.value, layers.merged.value),
  };
}

/** Every secret name in use or stored, and where its value is. */
function secretNames(host: ServerHost, { layers, snapshot }: Loaded): Record<string, string> {
  const stored = parseSecrets(snapshot.secrets);
  const names = new Set([...stored.keys(), ...envNames(layers.merged.value)]);
  return Object.fromEntries(
    [...names].sort().map((name) => {
      const file = stored.has(name);
      const env = host.hasEnv(name);
      const first = layers.priority === "runtime" ? file : !env && file;
      return [name, first ? "file" : env ? "env" : file ? "file" : "missing"];
    }),
  );
}

function envNames(value: unknown): string[] {
  if (hasEnvKey(value)) return typeof value.$env === "string" ? [value.$env] : [];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(envNames);
}

async function check(host: ServerHost, body: SettingsRequest["body"]): Promise<Reply> {
  const changes = parseChanges(body?.changes);
  if (changes === undefined) return fail(400, '"changes" must be a list of edits');
  const loaded = host.read();
  // Names of secrets the editor will store together with the change.
  const names = Array.isArray(body?.secrets)
    ? body.secrets.filter((one) => typeof one === "string")
    : [];
  const draft = await host.draft(loaded, changes, names);
  return ok({
    revision: loaded.snapshot.revision,
    problems: draft.problems,
    notes: draft.notes,
    diff: draft.diff,
    busy: host.server.busy(),
    live: names.length === 0 && host.isLive(loaded, draft),
    staleSessions: host.staleSessions(draft),
  });
}

async function apply(
  host: ServerHost,
  { body, user }: SettingsRequest,
  changes: SettingChange[] | undefined,
): Promise<Reply> {
  if (changes === undefined) return fail(400, '"changes" must be a list of edits');
  if (!host.server.layers.enabled) {
    return fail(409, "the server was started without the runtime file (--no-runtime-config)");
  }
  if (host.applying) return fail(409, "another change is being applied", { status: host.status });
  const loaded = host.read();
  const { revision } = loaded.snapshot;
  if (body?.revision !== revision) {
    return fail(409, "the settings changed in the meantime", { revision });
  }
  const draft = await host.draft(loaded, changes);
  if (draft.problems.length > 0) {
    return fail(422, "the settings have problems", { problems: draft.problems });
  }
  if (host.applying) return fail(409, "another change is being applied", { status: host.status });
  return {
    status: 202,
    body: {
      status: host.apply(changes, loaded, draft, user, body?.wait !== false),
      accessMoves:
        draft.config !== undefined && accessMoves(host.server.config, draft.config, user),
    },
  };
}

function putSecret(host: ServerHost, name: string, value: unknown): Reply {
  if (!SECRET_NAME.test(name)) return fail(400, "a name is letters, digits and _");
  if (typeof value !== "string" || value.length === 0 || value.length > SECRET_MAX) {
    return fail(400, '"value" must be a non-empty text');
  }
  if (!host.server.layers.enabled) {
    return fail(409, "the server was started without the runtime file (--no-runtime-config)");
  }
  if (host.applying) return fail(409, "another change is being applied", { status: host.status });
  const secrets = parseSecrets(host.read().snapshot.secrets);
  secrets.set(name, value);
  writeText(secretsFile(host.location.stateDir), jsonText(Object.fromEntries(secrets)));
  return ok({ ok: true });
}

function parseChanges(value: unknown): SettingChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const good = value.every(
    (change) =>
      typeof change === "object" &&
      change !== null &&
      (change.op === "replace" ||
        (["set", "reset", "remove"].includes(change.op) && typeof change.address === "string")) &&
      (change.op === "reset" || change.op === "remove" || change.value !== undefined),
  );
  return good ? (value as SettingChange[]) : undefined;
}
