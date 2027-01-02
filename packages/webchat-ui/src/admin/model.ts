// The draft of the settings page (§26.9, FR-248): what the server sent plus the edits a
// person has made and not applied yet. The same pure functions the server runs work out
// the result here, so the page shows at once what the configuration would be.

import {
  CONFIG_REGISTRY,
  type EditResult,
  type Field,
  type FieldProblem,
  type LayerName,
  type SettingChange,
  type SettingDiff,
  type Shape,
  type Tree,
  applyChanges,
  combine,
  hasEnvKey,
  keyOf,
  originOf,
  readAt,
  recordShape,
  sameValue,
  splitAddress,
} from "@muxeon/config/browser";

export type ApplyPhase =
  | "waiting"
  | "restarting"
  | "confirming"
  | "done"
  | "rolled-back"
  | "cancelled";

export interface ApplyStatus {
  readonly id: number;
  readonly phase: ApplyPhase;
  readonly by: string;
  readonly waitingFor?: readonly string[];
  readonly confirmBy?: number;
  readonly reason?: string;
  readonly staleSessions: readonly string[];
}

/** `GET api/config` (§26.6); secrets arrive as `{ $hidden: true }`. */
export interface ServerSettings {
  readonly revision?: string;
  readonly static: Tree;
  readonly runtime: Tree;
  readonly priority: "runtime" | "static";
  readonly editable: boolean;
  readonly adapters: readonly string[];
  readonly agents: readonly { readonly name: string; readonly status?: string }[];
  readonly secrets: Readonly<Record<string, "file" | "env" | "missing">>;
  readonly unapplied: readonly SettingDiff[];
  readonly stale?: boolean;
  /** Why a settings file on disk cannot be read. */
  readonly broken?: string;
  readonly secretsInGit: boolean;
  readonly files: { readonly static: string; readonly runtime: string };
  readonly status: ApplyStatus | null;
}

/** `POST api/config/check`. */
export interface CheckResult {
  readonly problems: readonly FieldProblem[];
  readonly notes: readonly FieldProblem[];
  readonly diff: readonly SettingDiff[];
  readonly busy: readonly string[];
  /** The running server takes it over: no restart, nobody to wait for (§26.7, FR-252). */
  readonly live: boolean;
  readonly staleSessions: readonly string[];
}

export interface Draft {
  readonly changes: readonly SettingChange[];
  /** Secrets typed here: NAME → value; they go to the server with "Apply". */
  readonly secrets: Readonly<Record<string, string>>;
  /** Sessions to end together with the agents that are being removed. */
  readonly kill: readonly string[];
}

export const EMPTY: Draft = { changes: [], secrets: {}, kill: [] };

const addressOfChange = (change: SettingChange): string =>
  "address" in change ? change.address : "";

/** Adds an edit; what it overwrites is forgotten, so the count stays honest. */
export function addChange(
  settings: ServerSettings,
  changes: readonly SettingChange[],
  next: SettingChange,
): readonly SettingChange[] {
  const at = addressOfChange(next);
  const rest =
    next.op === "replace"
      ? [] // the whole file anew: nothing said before it matters
      : dropChanges(changes, at);
  if (next.op === "set" && sameValue(valueWith(settings, rest, at), next.value)) return rest;
  if (next.op === "remove" && valueWith(settings, rest, at) === undefined) return rest;
  if (next.op === "reset" && readAt(evaluate(settings, rest).runtime, at) === undefined) {
    return rest;
  }
  return [...rest, next];
}

/** The edits without those of this address and of everything inside it. */
export const dropChanges = (
  changes: readonly SettingChange[],
  at: string,
): readonly SettingChange[] =>
  changes.filter((change) => {
    const address = addressOfChange(change);
    return change.op === "replace" || (address !== at && !address.startsWith(`${at}/`));
  });

const valueWith = (
  settings: ServerSettings,
  changes: readonly SettingChange[],
  at: string,
): unknown => readAt(evaluate(settings, changes).merged, at);

export interface Result extends EditResult {
  readonly merged: Tree;
  readonly origin: (
    address: string,
  ) => { readonly layer: LayerName; readonly covered?: unknown } | undefined;
}

/** The configuration the draft would give. */
export function evaluate(settings: ServerSettings, changes: readonly SettingChange[]): Result {
  const { priority } = settings;
  const edited = applyChanges(settings, changes);
  const merged = combine(settings.static, edited.runtime, priority);
  return {
    ...edited,
    merged: merged.value,
    origin: (address) => originOf({ priority, merged }, address),
  };
}

/** Is this value fixed by the static file, so that the page cannot change it? */
export const isPinned = (settings: ServerSettings, result: Result, address: string): boolean =>
  settings.priority === "static" && result.origin(address)?.layer === "static";

// ---- sections -------------------------------------------------------------------

export interface Section {
  readonly id: string;
  readonly label: string;
  /** Root fields of the configuration shown here. */
  readonly keys: readonly string[];
  readonly expert?: true;
}

const CLAIMED: readonly Section[] = [
  { id: "agents", label: "Agents", keys: ["agents", "groups"] },
  { id: "people", label: "People", keys: ["users"] },
  { id: "connections", label: "Connections", keys: ["topology"] },
  { id: "channels", label: "Channels", keys: ["channels"] },
  // Not settings: files of their own, saved one by one (§27.5).
  { id: "routines", label: "Routines", keys: [] },
  {
    id: "rights",
    label: "Rights of agents",
    keys: ["commandGrants", "sessionGrants"],
    expert: true,
  },
  { id: "types", label: "Agent types", keys: ["types"], expert: true },
  { id: "federation", label: "Other servers", keys: ["imports", "federation"], expert: true },
  { id: "files", label: "Files", keys: ["runtimeConfig"], expert: true },
  { id: "history", label: "Versions", keys: [], expert: true },
];

/** "General" takes every root field nobody claimed — a new one has a place from day one. */
export const SECTIONS: readonly Section[] = (() => {
  const claimed = new Set(CLAIMED.flatMap((section) => section.keys));
  const rest = Object.keys(CONFIG_REGISTRY.fields).filter((key) => !claimed.has(key));
  const general: Section = { id: "general", label: "General", keys: rest };
  return [...CLAIMED.slice(0, 5), general, ...CLAIMED.slice(5)];
})();

export const rootField = (key: string): Field => CONFIG_REGISTRY.fields[key] as Field;

// ---- describing places for people -------------------------------------------------

/** "Agents › dev › Display name" — an address in the words of the page. */
export function describeAddress(address: string, tree: Tree, t: (text: string) => string): string {
  let shape: Shape | undefined = CONFIG_REGISTRY;
  let at = "";
  const words: string[] = [];
  for (const part of splitAddress(address)) {
    at += `/${part.replace(/~/g, "~0").replace(/\//g, "~1")}`;
    const field: Field | undefined = shape?.kind === "object" ? shape.fields[part] : undefined;
    words.push(field !== undefined ? t(field.label) : part);
    shape = field?.shape ?? inner(shape, readAt(tree, at));
    if (shape?.kind === "either") shape = shape.of.find((one) => one.kind === "object") ?? shape;
  }
  return words.join(" › ");
}

export interface DiffGroup {
  readonly address: string;
  /** Set when the whole record came or went: its values are one piece of news. */
  readonly record?: "added" | "removed";
  readonly values: readonly SettingDiff[];
}

/** A new agent is one change for the reader, not seven. */
export function groupDiff(diff: readonly SettingDiff[]): DiffGroup[] {
  const groups = new Map<string, DiffGroup>();
  const whole = new Map<string, "added" | "removed">();
  for (const { address, before } of diff) {
    const [root = "", key, field, ...deeper] = splitAddress(address);
    const shape = CONFIG_REGISTRY.fields[root]?.shape;
    // The key of a record never changes, so its coming or going is the record's own.
    const named = shape?.kind === "keyed" && [shape.key, shape.fallback].includes(field);
    if (named && key !== undefined && deeper.length === 0) {
      whole.set(`/${root}/${pointerPart(key)}`, before === undefined ? "added" : "removed");
    }
  }
  for (const one of diff) {
    const at = one.address.split("/").slice(0, 3).join("/");
    const record = whole.get(at);
    if (record === undefined) groups.set(one.address, { address: one.address, values: [one] });
    else {
      const values = [...(groups.get(at)?.values ?? []), one];
      groups.set(at, { address: at, record, values });
    }
  }
  return [...groups.values()];
}

/** Names of the secrets a configuration refers to. */
export function usedSecrets(value: unknown): string[] {
  if (hasEnvKey(value)) return typeof value.$env === "string" ? [value.$env] : [];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(usedSecrets);
}

function inner(shape: Shape | undefined, value: unknown): Shape | undefined {
  if (shape?.kind === "map") return shape.value;
  if (shape?.kind === "keyed") return recordShape(shape.item, (value ?? {}) as Tree);
  return undefined;
}

/** One described field with a place in the current configuration — for the search. */
export interface FoundField {
  readonly address: string;
  readonly field: Field;
}

export function allFields(tree: Tree): FoundField[] {
  const out: FoundField[] = [];
  const walk = (shape: Shape, value: unknown, at: string): void => {
    if (shape.kind === "object") {
      for (const [key, field] of Object.entries(shape.fields)) {
        const address = `${at}/${key}`;
        const child = (value as Tree | undefined)?.[key];
        if (!["object", "keyed", "graph"].includes(field.shape.kind)) out.push({ address, field });
        walk(field.shape, child, address);
      }
    } else if (shape.kind === "keyed" && Array.isArray(value)) {
      for (const item of value) {
        const key = keyOf(shape, item);
        const fields = recordShape(shape.item, item as Tree);
        if (key !== undefined && fields !== undefined)
          walk(fields, item, `${at}/${pointerPart(key)}`);
      }
    } else if (shape.kind === "map" && shape.value.kind === "object" && value !== undefined) {
      for (const [key, child] of Object.entries(value as Tree)) {
        walk(shape.value, child, `${at}/${pointerPart(key)}`);
      }
    }
  };
  walk(CONFIG_REGISTRY, tree, "");
  return out;
}

const pointerPart = (key: string): string => key.replace(/~/g, "~0").replace(/\//g, "~1");

// ---- a program and its arguments as one line ---------------------------------------

/** `claude --model "big one"` ⇄ ["claude", "--model", "big one"] */
export function splitArgs(line: string): string[] {
  const args: string[] = [];
  for (const match of line.matchAll(/((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'])+)/g)) {
    args.push(
      match[0].replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, double?: string, single?: string) =>
        double !== undefined ? double.replace(/\\(.)/g, "$1") : (single ?? ""),
      ),
    );
  }
  return args;
}

export const joinArgs = (args: readonly string[]): string =>
  args
    .map((arg) => (/^[^\s"'\\]+$/.test(arg) ? arg : `"${arg.replace(/(["\\])/g, "\\$1")}"`))
    .join(" ");

/** A CLI is started by its own name, unless told otherwise; "auto" is no program. */
export function startCommand(type: string, typed: string): string[] {
  const args = splitArgs(typed);
  return args.length > 0 || type === "auto" || type === "" ? args : [type];
}

/** The name a new secret gets: where it belongs, in the style of environment variables. */
export const secretName = (address: string): string =>
  splitAddress(address)
    .join("_")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");

/** Turns a server message into the reader's language: numbers and names stay as they are. */
export function problemText(message: string, t: (text: string) => string): string {
  const whole = t(message);
  if (whole !== message) return whole;
  for (const pattern of [
    "must be at least {}",
    "must be at most {}",
    "expected one of: {}",
    "there is no {}",
    "{} was not found",
    "topology references unknown participant {}",
    "environment variable {} is not set",
  ]) {
    const [head = "", tail = ""] = pattern.split("{}");
    if (message.startsWith(head) && message.endsWith(tail) && message.length > pattern.length - 2) {
      const value = message.slice(head.length, message.length - tail.length);
      return t(pattern).replace("{}", value);
    }
  }
  return message;
}
