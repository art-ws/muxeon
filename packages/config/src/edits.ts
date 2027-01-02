// Point edits of the runtime layer (§26.6, FR-243). An editor never sends the document
// back: it says "set this address", "take it out of the runtime file", "remove it" — so
// what it was not shown (a hidden secret, a field of a newer version) cannot be lost.
//
// Each edit is judged by its EFFECT: after it the united configuration has to say what
// the person asked for. Where the static file wins it may not, and then the edit is
// refused by name instead of being written and silently changing nothing.

import { hasEnvKey, joinPointer } from "./env";
import { maskSecrets } from "./mask";
import { DELETE_MARKER, combine, mergeLayers } from "./merge";
import {
  CONFIG_REGISTRY,
  type Field,
  type KeyedShape,
  type ObjectShape,
  type RefTarget,
  type Shape,
  type TaggedShape,
  keyOf,
  recordShape,
} from "./registry";
import type { FieldProblem } from "./registry-check";
import type { ConfigPriority } from "./schema";

export type SettingChange =
  | { readonly op: "set"; readonly address: string; readonly value: unknown }
  /** Take it out of the runtime file: the static file or the default applies again. */
  | { readonly op: "reset"; readonly address: string }
  /** Gone from the result, whichever file declared it. */
  | { readonly op: "remove"; readonly address: string }
  /** The whole runtime layer: the JSON editor and the return to an older version. */
  | { readonly op: "replace"; readonly value: unknown };

export interface EditableLayers {
  readonly static: Tree;
  readonly runtime: Tree | undefined;
  readonly priority: ConfigPriority;
}

export interface EditResult {
  readonly runtime: Tree;
  readonly problems: readonly FieldProblem[];
}

export type Tree = Readonly<Record<string, unknown>>;
type Dict = Record<string, unknown>;
type NodeShape = Shape | ObjectShape | TaggedShape | undefined;

/** Stands where a secret is: the value exists, and is not shown (§26.8). */
export const HIDDEN: Readonly<Record<string, unknown>> = Object.freeze({ $hidden: true });

const isHidden = (value: unknown): boolean => isDict(value) && value.$hidden === true;

const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const absent = (value: unknown): value is null | undefined => value === undefined || value === null;

export function splitAddress(address: string): string[] {
  return address
    .split("/")
    .slice(1)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** Applies the edits in order; the result is the next runtime layer, or the reasons why not. */
export function applyChanges(
  layers: EditableLayers,
  changes: readonly SettingChange[],
): EditResult {
  const problems: FieldProblem[] = [];
  let runtime: Tree = layers.runtime ?? {};
  for (const change of changes) {
    const merged = combine(layers.static, runtime, layers.priority).value;
    if (change.op === "replace") {
      if (isDict(change.value)) runtime = unhide(change.value, runtime, problems) as Tree;
      else problems.push({ address: "", message: "expected an object" });
      continue;
    }
    const { address } = change;
    const refusal = refuse(merged, address, change.op);
    if (refusal !== undefined) {
      problems.push({ address, message: refusal });
      continue;
    }
    const wanted =
      change.op === "set" ? unhideAt(change.value, merged, address, problems) : undefined;
    const next = (edit(CONFIG_REGISTRY, runtime, layers.static, merged, splitAddress(address), {
      op: change.op,
      value: wanted,
      wins: layers.priority === "runtime",
    }) ?? {}) as Tree;
    if (change.op !== "reset") {
      const after = combine(layers.static, next, layers.priority).value;
      if (!says(after, address, wanted)) {
        problems.push({ address, message: "set in the static file, which has priority" });
        continue;
      }
    }
    runtime = next;
  }
  return { runtime, problems };
}

/** The value at an address; list segments are record keys. */
export function readAt(tree: Tree, address: string): unknown {
  return descend(CONFIG_REGISTRY, tree, splitAddress(address)).value;
}

/** The described field an address lies in: for `…/env/KEY` — `env`. */
export const fieldAt = (tree: Tree, address: string): Field | undefined =>
  fieldsAt(tree, address).at(-1);

/** Can a running server take this change over without a restart (§26.7, FR-252)? */
export const isLive = (tree: Tree, address: string): boolean =>
  fieldsAt(tree, address).some((field) => field.live === true);

/** The described fields an address passes through, the outermost first. */
function fieldsAt(tree: Tree, address: string): Field[] {
  let shape: NodeShape = CONFIG_REGISTRY;
  let value: unknown = tree;
  const found: Field[] = [];
  for (const part of splitAddress(address)) {
    if (shape?.kind === "keyed") {
      value = findRecord(shape, value, part);
      shape = itemShape(shape, value);
      continue;
    }
    if (shape?.kind === "object" && Object.hasOwn(shape.fields, part)) {
      found.push(shape.fields[part] as Field);
    }
    shape = childOf(shape, part);
    value = isDict(value) ? value[part] : undefined;
  }
  return found;
}

export interface SettingDiff {
  readonly address: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

/** What differs between two trees, value by value; secrets are compared, never shown. */
export function diffTrees(before: Tree, after: Tree): SettingDiff[] {
  const shown = { before: maskSecrets(before, HIDDEN), after: maskSecrets(after, HIDDEN) };
  const addresses = new Set(
    [before, after].flatMap((tree) => [...mergeLayers({}, tree).origins.keys()]),
  );
  const out: SettingDiff[] = [];
  const add = (address: string, was: unknown, now: unknown): void => {
    out.push({
      address,
      ...(absent(was) ? {} : { before: was }),
      ...(absent(now) ? {} : { after: now }),
    });
  };
  for (const address of addresses) {
    if (address.startsWith("/topology/")) continue;
    if (sameValue(readAt(before, address), readAt(after, address))) continue;
    add(address, readAt(shown.before, address), readAt(shown.after, address));
  }
  const was = neighbours(before.topology);
  const now = neighbours(after.topology);
  for (const node of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (!sameValue(was[node], now[node])) add(joinPointer("/topology", node), was[node], now[node]);
  }
  return out;
}

/** Places outside the secret fields where the environment is read (§26.8). */
export function openEnvRefs(tree: Tree): string[] {
  return [...mergeLayers({}, tree).origins.keys()].filter(
    (address) => hasEnvKey(readAt(tree, address)) && fieldAt(tree, address)?.secret === undefined,
  );
}

/**
 * The edits that must accompany the removal of a named thing: every field, map key and
 * connection that mentions it. An agent's rights and connections go with the agent —
 * otherwise the result names somebody who no longer exists.
 */
export function dropReferences(tree: Tree, target: RefTarget, name: string): SettingChange[] {
  const out: SettingChange[] = [];
  const named = (to: RefTarget | undefined): boolean =>
    to === target || (to === "participant" && target !== "adapter" && target !== "channel");
  const walk = (shape: NodeShape, value: unknown, at: string): void => {
    if (shape === undefined || absent(value) || hasEnvKey(value)) return;
    if (shape.kind === "ref" && named(shape.to) && value === name) {
      out.push({ op: "remove", address: at });
    } else if (shape.kind === "graph" && named("participant")) {
      if (mentions(value, name)) out.push({ op: "remove", address: joinPointer(at, name) });
    } else if (shape.kind === "keyed" && Array.isArray(value)) {
      for (const item of value) {
        const key = keyOf(shape, item);
        if (key !== undefined) walk(itemShape(shape, item), item, joinPointer(at, key));
      }
    } else if (isDict(value)) {
      for (const [key, child] of Object.entries(value)) {
        const address = joinPointer(at, key);
        if (shape.kind === "map" && named(shape.keys) && key === name) {
          out.push({ op: "remove", address });
        } else walk(childOf(shape, key), child, address);
      }
    }
  };
  walk(CONFIG_REGISTRY, tree, "");
  return out;
}

/** A validator names list items by index; people and edits name them by key. */
export function addressOf(tree: unknown, pointer: string): string {
  let shape: NodeShape = CONFIG_REGISTRY;
  let value = tree;
  let address = "";
  for (const part of splitAddress(pointer)) {
    if (shape?.kind === "keyed" && Array.isArray(value)) {
      const record = value[Number(part)];
      address = joinPointer(address, keyOf(shape, record) ?? part);
      shape = itemShape(shape, record);
      value = record;
      continue;
    }
    address = joinPointer(address, part);
    shape = childOf(shape, part);
    value = Array.isArray(value) ? value[Number(part)] : isDict(value) ? value[part] : undefined;
  }
  return address;
}

// ---- walking --------------------------------------------------------------------

function itemShape(shape: KeyedShape, record: unknown): ObjectShape | undefined {
  return recordShape(shape.item, isDict(record) ? record : {});
}

function childOf(shape: NodeShape, key: string): NodeShape {
  if (shape === undefined) return undefined;
  if (shape.kind === "object")
    return Object.hasOwn(shape.fields, key) ? shape.fields[key]?.shape : undefined;
  if (shape.kind === "map") return shape.value;
  if (shape.kind === "either")
    return childOf(
      shape.of.find((one) => one.kind === "object"),
      key,
    );
  return undefined;
}

function descend(
  shape: NodeShape,
  value: unknown,
  path: readonly string[],
): { readonly shape: NodeShape; readonly value: unknown } {
  const [key, ...rest] = path;
  if (key === undefined) return { shape, value };
  if (shape?.kind === "keyed") {
    const record = findRecord(shape, value, key);
    return descend(itemShape(shape, record), record, rest);
  }
  const child = isDict(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  return descend(childOf(shape, key), child, rest);
}

const findRecord = (shape: KeyedShape, list: unknown, key: string): Dict | undefined =>
  Array.isArray(list)
    ? (list.find((item) => keyOf(shape, item) === key) as Dict | undefined)
    : undefined;

/** Why this address cannot be edited at all, whatever the value. */
function refuse(merged: Tree, address: string, op: "set" | "reset" | "remove"): string | undefined {
  const path = splitAddress(address);
  if (path.length === 0) return "unknown field";
  const last = path.length - 1;
  let shape: NodeShape = CONFIG_REGISTRY;
  let value: unknown = merged;
  for (const [i, part] of path.entries()) {
    if (shape?.kind === "keyed") {
      const keyed = shape;
      const record = findRecord(keyed, value, part);
      const key =
        record?.[keyed.key] !== undefined || keyed.fallback === undefined
          ? keyed.key
          : keyed.fallback;
      if (i === last - 1 && path[last] === key && op !== "reset") {
        return "the name identifies the record and cannot be changed";
      }
      if (record === undefined && i < last) return `there is no "${part}"`;
      shape = itemShape(keyed, record);
      value = record;
      continue;
    }
    if (shape?.kind === "graph") return i === last ? undefined : "unknown field";
    if (shape?.kind === "object" && shape.fields[part]?.staticOnly === true) {
      return "lives in the static file only";
    }
    shape = childOf(shape, part);
    // Something nobody describes can still be taken OUT — a typo written by hand.
    if (shape === undefined) return op === "set" ? "unknown field" : undefined;
    value = isDict(value) ? value[part] : undefined;
  }
  return undefined;
}

// ---- editing --------------------------------------------------------------------

interface Edit {
  readonly op: "set" | "reset" | "remove";
  readonly value: unknown;
  /** The runtime layer is the upper one: only then can it remove anything. */
  readonly wins: boolean;
}

/** The layer's own value at `path` after the edit; undefined — the layer says nothing there. */
function edit(
  shape: NodeShape,
  own: unknown,
  base: unknown,
  merged: unknown,
  path: readonly string[],
  change: Edit,
): unknown {
  const [key, ...rest] = path;
  if (key === undefined) {
    if (change.op === "set") return change.wins ? exactly(shape, change.value, base) : change.value;
    if (change.op === "reset") return undefined;
    return change.wins && !absent(base) ? null : undefined;
  }
  if (shape?.kind === "keyed") return editRecord(shape, own, base, merged, key, rest, change);
  if (shape?.kind === "graph") return editNode(own, base, key, change);
  // An atomic object is replaced whole, so a change inside it starts from what it is now.
  const atomic = shape?.kind === "object" && shape.atomic === true;
  const node: Dict = {
    ...(isDict(own) && !hasEnvKey(own) ? own : atomic && isDict(merged) ? merged : {}),
  };
  const below = atomic ? undefined : isDict(base) ? base[key] : undefined;
  const next = edit(
    childOf(shape, key),
    node[key],
    below,
    isDict(merged) ? merged[key] : undefined,
    rest,
    change,
  );
  if (next === undefined) delete node[key];
  else node[key] = next;
  return Object.keys(node).length === 0 ? undefined : node;
}

function editRecord(
  shape: KeyedShape,
  own: unknown,
  base: unknown,
  merged: unknown,
  key: string,
  rest: readonly string[],
  change: Edit,
): unknown {
  const list = Array.isArray(own) ? [...own] : [];
  const index = list.findIndex((item) => keyOf(shape, item) === key);
  const below = findRecord(shape, base, key);
  const now = findRecord(shape, merged, key);
  const found = index < 0 ? undefined : (list[index] as Dict);
  const mine = found === undefined || Object.hasOwn(found, DELETE_MARKER) ? undefined : found;
  const label = { [labelOf(shape, mine ?? below ?? now)]: key };
  let next: unknown;
  if (rest.length === 0 && change.op === "remove") {
    next = change.wins && below !== undefined ? { ...label, [DELETE_MARKER]: true } : undefined;
  } else {
    next = edit(itemShape(shape, now ?? change.value), mine, below, now, rest, change);
    if (isDict(next) && rest.length > 0) next = { ...label, ...next };
    // Only the name is left and the record lives below: this layer has nothing to say.
    if (isDict(next) && rest.length > 0 && below !== undefined && Object.keys(next).length === 1) {
      next = undefined;
    }
  }
  if (next === undefined) {
    if (index >= 0) list.splice(index, 1);
  } else if (index >= 0) list[index] = next;
  else list.push(next);
  return list.length === 0 ? undefined : list;
}

const labelOf = (shape: KeyedShape, record: Dict | undefined): string =>
  shape.fallback !== undefined && record !== undefined && record[shape.key] === undefined
    ? shape.fallback
    : shape.key;

/** One node of the topology: the connection is mutual, so the other ends are cleaned too. */
function editNode(own: unknown, base: unknown, node: string, change: Edit): unknown {
  const graph: Dict = { ...(isDict(own) ? own : {}) };
  delete graph[node];
  if (change.op !== "reset") {
    const keep = change.op === "set" && Array.isArray(change.value) ? change.value : [];
    for (const [other, list] of Object.entries(graph)) {
      if (Array.isArray(list) && list.includes(node) && !keep.includes(other)) {
        graph[other] = list.filter((name) => name !== node);
      }
    }
  }
  if (change.op === "set") graph[node] = change.value;
  else if (change.op === "remove" && change.wins && mentions(base, node)) graph[node] = null;
  return Object.keys(graph).length === 0 ? undefined : graph;
}

const mentions = (graph: unknown, node: string): boolean =>
  isDict(graph) &&
  (Object.hasOwn(graph, node) ||
    Object.values(graph).some((list) => Array.isArray(list) && list.includes(node)));

/** What the upper layer must hold for the result to be exactly `value` over `base`. */
function exactly(shape: NodeShape, value: unknown, base: unknown): unknown {
  if (shape?.kind === "keyed" && Array.isArray(value) && Array.isArray(base)) {
    const gone = base.filter((item) => {
      const key = keyOf(shape, item);
      return key !== undefined && findRecord(shape, value, key) === undefined;
    });
    return [
      ...value.map((item) => {
        const key = keyOf(shape, item);
        const below = key === undefined ? undefined : findRecord(shape, base, key);
        return exactly(itemShape(shape, item), item, below);
      }),
      ...gone.map((item) => {
        const label = labelOf(shape, item as Dict);
        return { [label]: (item as Dict)[label], [DELETE_MARKER]: true };
      }),
    ];
  }
  if (!isDict(value) || !isDict(base) || hasEnvKey(value) || hasEnvKey(base)) return value;
  if (shape?.kind === "object" && shape.atomic === true) return value;
  const out: Dict = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = shape?.kind === "graph" ? child : exactly(childOf(shape, key), child, base[key]);
  }
  for (const [key, child] of Object.entries(base)) {
    if (!Object.hasOwn(value, key) && !absent(child)) out[key] = null;
  }
  return out;
}

// ---- judging --------------------------------------------------------------------

/** Does the result say `wanted` at the address (undefined — nothing at all)? */
function says(tree: Tree, address: string, wanted: unknown): boolean {
  const path = splitAddress(address);
  if (path[0] === "topology") {
    const have = neighbours(tree.topology);
    if (path.length === 1) return sameValue(have, neighbours(wanted));
    const node = path[1] as string;
    if (wanted === undefined) return !mentions(tree.topology, node);
    return sameValue(have[node] ?? [], [...new Set(wanted as string[])].sort());
  }
  return sameValue(readAt(tree, address), wanted);
}

/** Who can reach whom, whichever end the connection is written at (§7.1). */
export function neighbours(graph: unknown): Record<string, string[]> {
  const sets = new Map<string, Set<string>>();
  const link = (from: string, to: string): void => {
    sets.set(from, (sets.get(from) ?? new Set()).add(to));
  };
  for (const [node, list] of Object.entries(isDict(graph) ? graph : {})) {
    if (!sets.has(node)) sets.set(node, new Set());
    for (const other of Array.isArray(list) ? (list as string[]) : []) {
      link(node, other);
      link(other, node);
    }
  }
  return Object.fromEntries([...sets].map(([node, set]) => [node, [...set].sort()]));
}

/** Equality of two setting values: the order of an object's fields means nothing. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (absent(a) || absent(b)) return absent(a) && absent(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameValue(item, b[i]))
    );
  }
  if (!isDict(a) || !isDict(b)) return a === b;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
    sameValue(a[key], b[key]),
  );
}

// ---- hidden values --------------------------------------------------------------

/** Puts back the secrets an editor was shown as "set": taken from the same address. */
function unhide(next: unknown, current: unknown, problems: FieldProblem[]): unknown {
  return restore(CONFIG_REGISTRY, next, current, "", problems);
}

function unhideAt(
  value: unknown,
  merged: Tree,
  address: string,
  problems: FieldProblem[],
): unknown {
  const now = descend(CONFIG_REGISTRY, merged, splitAddress(address));
  return restore(now.shape, value, now.value, address, problems);
}

function restore(
  shape: NodeShape,
  next: unknown,
  current: unknown,
  at: string,
  problems: FieldProblem[],
): unknown {
  if (isHidden(next)) {
    if (!absent(current)) return current;
    problems.push({ address: at, message: "this hidden value has to be entered again" });
    return undefined;
  }
  if (Array.isArray(next)) {
    if (shape?.kind !== "keyed") return next;
    return next.map((item, i) => {
      const key = keyOf(shape, item);
      const address = joinPointer(at, key ?? String(i));
      const now = key === undefined ? undefined : findRecord(shape, current, key);
      return restore(itemShape(shape, item), item, now, address, problems);
    });
  }
  if (!isDict(next)) return next;
  return Object.fromEntries(
    Object.entries(next).map(([key, child]) => [
      key,
      restore(
        childOf(shape, key),
        child,
        isDict(current) ? current[key] : undefined,
        joinPointer(at, key),
        problems,
      ),
    ]),
  );
}
