// From the edits of a person to a configuration that may be written (§26.6, FR-243).
// Nothing here touches the disk beyond reading: the same code answers "check" and
// prepares "apply", so what was checked is what is applied.

import { createHash } from "node:crypto";
import { resolve } from "node:path";
import {
  ConfigError,
  type ConfigLayers,
  type ConfigLocation,
  type EnvSource,
  type FieldProblem,
  type MuxeonConfig,
  type RuntimeOptions,
  type SettingChange,
  type SettingDiff,
  type Tree,
  addressOf,
  applyChanges,
  checkRegistry,
  combine,
  diffTrees,
  fieldAt,
  loadTree,
  openEnvRefs,
  readAt,
  readLayers,
  splitAddress,
  userRole,
} from "@muxeon/config";
import { peekQueue, sessionPaths } from "@muxeon/orchestrator";
import { isFolder, parseSecrets, readText, secretSource, secretsFile } from "./files";

/** Everything a start reads from disk, at one moment. */
export interface Snapshot {
  /** path → text, undefined for a file that is not there. */
  readonly files: ReadonlyMap<string, string | undefined>;
  readonly secrets: string | undefined;
  /** Fingerprint of the settings files; the secrets are not part of it. */
  readonly revision: string;
}

export interface Loaded {
  readonly layers: ConfigLayers;
  readonly snapshot: Snapshot;
}

/** Reads both settings files and the secrets; throws ConfigError when they do not parse. */
export function readSettings(location: ConfigLocation, runtime: RuntimeOptions): Loaded {
  const files = new Map<string, string | undefined>();
  const layers = readLayers(location, runtime, (path) => {
    const text = readText(path);
    files.set(path, text);
    return text ?? missing(path);
  });
  const hash = createHash("sha256");
  for (const [path, text] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    hash.update(JSON.stringify([path, text ?? null]));
  }
  const secrets = readText(secretsFile(location.stateDir));
  return {
    layers,
    snapshot: { files, secrets, revision: hash.digest("hex").slice(0, 16) },
  };
}

/** A reader that answers as the disk did when the snapshot was taken. */
export function snapshotReader(snapshot: Snapshot): (path: string) => string {
  return (path) => snapshot.files.get(path) ?? missing(path);
}

function missing(path: string): never {
  throw Object.assign(new Error(`no such file: ${path}`), { code: "ENOENT" });
}

export interface Draft {
  readonly runtime: Tree;
  readonly merged: Tree;
  readonly config: MuxeonConfig | undefined;
  readonly problems: readonly FieldProblem[];
  /** Remarks that do not stop the change. */
  readonly notes: readonly FieldProblem[];
  readonly diff: readonly SettingDiff[];
}

export interface DraftContext {
  readonly location: ConfigLocation;
  readonly env: EnvSource;
  readonly adapterTypes: Iterable<string>;
  /** The configuration the server runs with. */
  readonly running: { readonly config: MuxeonConfig; readonly merged: Tree };
  readonly queueRoot: string;
}

export async function prepareDraft(
  { layers, snapshot }: Loaded,
  changes: readonly SettingChange[],
  context: DraftContext,
): Promise<Draft> {
  const edited = applyChanges(layers, changes);
  const problems: FieldProblem[] = [...edited.problems];
  const runtime = await hashPasswords(edited.runtime);
  const before = layers.merged.value;
  const { value: merged } = combine(layers.static, runtime, layers.priority);

  for (const problem of checkRegistry(merged)) {
    // A typo in the person's own static file is a warning at start, not a reason to
    // refuse an edit elsewhere.
    const own = readAt(runtime, problem.address) !== undefined;
    if (problem.unknown !== true || own) problems.push(problem);
  }
  const wasOpen = new Set(openEnvRefs(before));
  for (const address of openEnvRefs(merged)) {
    // A title set to { "$env": "TOKEN" } would print the token on the panel.
    if (!wasOpen.has(address)) {
      problems.push({ address, message: "a secret can be used in a secret field only" });
    }
  }
  const seen = new Set(problems.map((problem) => problem.address));
  const add = (problem: FieldProblem): void => {
    if (!seen.has(problem.address)) problems.push(problem);
    seen.add(problem.address);
  };
  let config: MuxeonConfig | undefined;
  try {
    config = loadTree(merged, {
      env: secretSource(parseSecrets(snapshot.secrets), context.env, layers.priority),
      knownAdapterTypes: context.adapterTypes,
      baseFile: context.location.configFile,
    }).config;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    const at = error.path ?? "";
    add({
      address: addressOf(merged, at),
      message: error.message.replace(` (at ${at === "" ? "/" : at})`, ""),
    });
  }
  const notes: FieldProblem[] = [];
  if (config !== undefined) {
    for (const problem of accessProblems(config)) add(problem);
    for (const problem of await renameProblems(config, context)) add(problem);
    notes.push(...agentNotes(config, context.running.config));
  }
  return {
    runtime,
    merged,
    config,
    problems,
    notes,
    diff: diffTrees(context.running.merged, merged),
  };
}

/** A password typed in the panel is stored as its hash (§26.8), never as it was typed. */
async function hashPasswords(runtime: Tree): Promise<Tree> {
  if (!Array.isArray(runtime.users)) return runtime;
  const users = await Promise.all(
    runtime.users.map(async (user: { auth?: { password?: unknown } }) => {
      const password = user?.auth?.password;
      if (typeof password !== "string" || password.length === 0) return user;
      const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
      return { ...user, auth: { passwordHash } };
    }),
  );
  return { ...runtime, users };
}

/** The panel must keep a door and somebody with the key (§26.7). */
function accessProblems(config: MuxeonConfig): FieldProblem[] {
  const panels = config.channels.filter((channel) => channel.type === "webchat");
  if (panels.length === 0) {
    return [{ address: "/channels", message: "the last panel cannot be removed" }];
  }
  if (panels.some((panel) => panel.bindOperator !== undefined)) return [];
  const names = new Set(panels.map((panel) => panel.name ?? panel.type));
  const admins = (config.users ?? []).filter(
    (user) =>
      userRole(user) === "admin" &&
      Object.keys(user.channels ?? {}).some((name) => names.has(name)),
  );
  return admins.length > 0
    ? []
    : [{ address: "/users", message: "at least one administrator must keep access to the panel" }];
}

/**
 * The tmux session name is the key of the agent's queue (§5.3): renaming it under
 * waiting messages would leave them in the folder of the old name.
 */
async function renameProblems(
  config: MuxeonConfig,
  context: DraftContext,
): Promise<FieldProblem[]> {
  const problems: FieldProblem[] = [];
  for (const agent of config.agents) {
    const now = context.running.config.agents.find((one) => one.name === agent.name);
    if (now === undefined || now.tmux === agent.tmux) continue;
    const { pending, cur } = await peekQueue(sessionPaths(context.queueRoot, now.tmux));
    if (pending.length > 0 || cur.length > 0) {
      problems.push({
        address: addressOf({ agents: [agent] }, "/agents/0/tmux"),
        message: "messages are waiting under the current session name",
      });
    }
  }
  return problems;
}

/** Remarks about the folder and the program of an agent that was added or changed. */
function agentNotes(config: MuxeonConfig, running: MuxeonConfig): FieldProblem[] {
  return config.agents.flatMap((agent) => {
    const now = running.agents.find((one) => one.name === agent.name);
    const at = addressOf({ agents: [agent] }, "/agents/0");
    const notes: FieldProblem[] = [];
    const cwd = agent.provision?.cwd ?? agent.cwd;
    if (cwd !== undefined && cwd !== (now?.provision?.cwd ?? now?.cwd) && !isFolder(cwd)) {
      const field = agent.provision?.cwd !== undefined ? "/provision/cwd" : "/cwd";
      notes.push({ address: `${at}${field}`, message: "there is no such folder" });
    }
    const command = agent.provision?.command;
    const program = typeof command === "string" ? command.trim().split(/\s+/)[0] : command?.[0];
    if (
      program !== undefined &&
      JSON.stringify(command) !== JSON.stringify(now?.provision?.command) &&
      Bun.which(program.startsWith(".") ? resolve(cwd ?? ".", program) : program) === null
    ) {
      notes.push({ address: `${at}/provision/command`, message: `"${program}" was not found` });
    }
    return notes;
  });
}

/** Agents whose running session still has the old command, folder or environment. */
export function staleSessions(diff: readonly SettingDiff[], merged: Tree): string[] {
  const names = diff.flatMap(({ address }) => {
    const [section, name] = splitAddress(address);
    return section === "agents" && fieldAt(merged, address)?.session === true
      ? [name as string]
      : [];
  });
  return [...new Set(names)];
}

/**
 * Would this administrator have to open the panel anew — at another address, or with
 * another login? A second panel beside the same old one moves nothing.
 */
export function accessMoves(before: MuxeonConfig, after: MuxeonConfig, user: string): boolean {
  const doors = (config: MuxeonConfig): string[] =>
    config.channels
      .filter((channel) => channel.type === "webchat")
      .map(({ name, port, bind, basePath, auth, bindOperator }) =>
        JSON.stringify([name, port, bind, basePath, auth, bindOperator]),
      );
  const login = (config: MuxeonConfig): string => {
    const me = config.users?.find((one) => one.name === user);
    return JSON.stringify([me?.auth, me?.channels, me?.role]);
  };
  const now = new Set(doors(after));
  return login(before) !== login(after) || !doors(before).every((door) => now.has(door));
}

/** People whose password changed: their open sessions end with the old one. */
export function changedLogins(before: MuxeonConfig, after: MuxeonConfig): string[] {
  const now = new Map((after.users ?? []).map((user) => [user.name, JSON.stringify(user.auth)]));
  return (before.users ?? [])
    .filter((user) => JSON.stringify(user.auth) !== now.get(user.name))
    .map((user) => user.name);
}
