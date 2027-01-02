// Two settings layers → one configuration (§26.3, FR-240). The walk follows the
// registry: objects meet field by field, named lists record by record, everything else
// is taken whole from the upper layer. The upper layer may also REMOVE what the lower
// one declared — `null` for a field or a map key, `{ <key>, "$delete": true }` for a
// record of a named list.
//
// Every value of the result remembers where it came from (§26.4, FR-241), under an
// ADDRESS: a pointer whose list segments are record keys, not indexes
// (`/agents/dev/title`) — an index means nothing across two files.

import { hasEnvKey, joinPointer } from "./env";
import { ConfigError } from "./error";
import {
  CONFIG_REGISTRY,
  type KeyedShape,
  type ObjectShape,
  type Shape,
  type TaggedShape,
  keyOf,
  recordShape,
} from "./registry";
import type { ConfigPriority } from "./schema";

/** The marker that removes a record of a named list. */
export const DELETE_MARKER = "$delete";

export type Layer = "lower" | "upper";
export type LayerName = "static" | "runtime";

export interface ValueOrigin {
  readonly layer: Layer;
  /** What the lower layer said, when the upper one covers it. */
  readonly covered?: unknown;
}

export interface MergeResult {
  readonly value: Readonly<Record<string, unknown>>;
  /** address → where the value came from; containers are not listed, their values are. */
  readonly origins: ReadonlyMap<string, ValueOrigin>;
  /** address → what the upper layer removed. */
  readonly removed: ReadonlyMap<string, unknown>;
}

interface Trace {
  readonly origins: Map<string, ValueOrigin>;
  readonly removed: Map<string, unknown>;
}

type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A value no layer looks inside: a scalar, a plain list, an `$env` reference. */
const isWhole = (value: unknown): boolean => !isDict(value) || hasEnvKey(value);

export function mergeLayers(lower: Readonly<Dict>, upper: Readonly<Dict>): MergeResult {
  const trace: Trace = { origins: new Map(), removed: new Map() };
  const value = mergeObject(CONFIG_REGISTRY, lower, upper, "", trace);
  return { value, origins: trace.origins, removed: trace.removed };
}

/** The result of two files under a priority — pure, so an edit can be tried first. */
export function combine(
  fixed: Readonly<Dict>,
  runtime: Readonly<Dict> | undefined,
  priority: ConfigPriority,
): MergeResult {
  const other = runtime ?? {};
  const merged = priority === "runtime" ? mergeLayers(fixed, other) : mergeLayers(other, fixed);
  // Without a runtime file the static one IS the configuration, byte for byte (§10.37).
  return runtime === undefined ? { ...merged, value: fixed } : merged;
}

/** Which file a value came from; undefined — from neither, the default applies. */
export function originOf(
  layers: { readonly priority: ConfigPriority; readonly merged: Pick<MergeResult, "origins"> },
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

/** `shape` is undefined for a field the registry does not know: it merges by structure. */
function mergeValue(
  shape: Shape | undefined,
  lower: unknown,
  upper: unknown,
  at: string,
  trace: Trace,
): unknown {
  if (upper === null) {
    if (lower !== undefined && lower !== null) trace.removed.set(at, lower);
    return undefined;
  }
  if (upper === undefined) return keep(shape, lower, "lower", at, trace);
  if (lower === undefined || lower === null) return keep(shape, upper, "upper", at, trace);
  if (shape?.kind === "graph" && isDict(lower) && isDict(upper)) {
    return mergeGraph(lower, upper, at, trace);
  }
  if (shape?.kind === "keyed" && Array.isArray(lower) && Array.isArray(upper)) {
    return mergeKeyed(shape, lower, upper, at, trace);
  }
  const atomic = shape?.kind === "object" && shape.atomic === true;
  if (atomic || isWhole(lower) || isWhole(upper)) {
    trace.origins.set(at, { layer: "upper", covered: lower });
    return atomic && isDict(upper) ? withoutNulls(upper) : upper;
  }
  return mergeObject(objectShapeOf(shape), lower as Dict, upper as Dict, at, trace);
}

/** An object shape to walk by: for `either` — its object variant, for a map — its values. */
function objectShapeOf(shape: Shape | undefined): ObjectShape | MapOf | undefined {
  if (shape === undefined) return undefined;
  if (shape.kind === "object") return shape;
  if (shape.kind === "map") return { kind: "mapOf", value: shape.value };
  if (shape.kind === "either") return objectShapeOf(shape.of.find((one) => one.kind === "object"));
  return undefined;
}

interface MapOf {
  readonly kind: "mapOf";
  readonly value: Shape;
}

function childShape(shape: ObjectShape | MapOf | undefined, key: string): Shape | undefined {
  if (shape === undefined) return undefined;
  if (shape.kind === "mapOf") return shape.value;
  return Object.hasOwn(shape.fields, key) ? shape.fields[key]?.shape : undefined;
}

function mergeObject(
  shape: ObjectShape | MapOf | undefined,
  lower: Readonly<Dict>,
  upper: Readonly<Dict>,
  at: string,
  trace: Trace,
): Dict {
  const out: Dict = {};
  for (const key of new Set([...Object.keys(lower), ...Object.keys(upper)])) {
    const value = mergeValue(
      childShape(shape, key),
      lower[key],
      upper[key],
      joinPointer(at, key),
      trace,
    );
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mergeKeyed(
  shape: KeyedShape,
  lower: readonly unknown[],
  upper: readonly unknown[],
  at: string,
  trace: Trace,
): unknown[] {
  const above = new Map<string, Dict>();
  const loose: unknown[] = []; // records without a key: the validator names them
  for (const item of upper) {
    const key = keyOf(shape, item);
    if (key === undefined) {
      loose.push(item);
      continue;
    }
    if (above.has(key)) {
      throw new ConfigError(`"${key}" is listed twice`, { path: joinPointer(at, key) });
    }
    above.set(key, item as Dict);
  }

  const merged = new Map<string, unknown>();
  const out: unknown[] = [];
  for (const item of lower) {
    const key = keyOf(shape, item);
    const over = key === undefined ? undefined : above.get(key);
    // A duplicate inside the lower layer stays a duplicate — the rules reject it.
    if (key === undefined || merged.has(key)) {
      out.push(item);
      continue;
    }
    const address = joinPointer(at, key);
    if (isDeleted(item as Dict, address)) continue; // nothing lies below the lower layer
    if (over !== undefined && isDeleted(over, address)) {
      trace.removed.set(address, item);
      merged.set(key, undefined);
      continue;
    }
    const record = mergeRecord(shape.item, item as Dict, over, address, trace);
    // The name only says WHICH record the upper layer talks about — it covers nothing.
    const name = joinPointer(address, shape.key);
    if (over !== undefined && trace.origins.has(name)) trace.origins.set(name, { layer: "lower" });
    merged.set(key, record);
    out.push(record);
  }

  const added: unknown[] = [];
  for (const [key, item] of above) {
    const address = joinPointer(at, key);
    if (merged.has(key) || isDeleted(item, address)) continue;
    const record = mergeRecord(shape.item, undefined, item, address, trace);
    merged.set(key, record);
    added.push(record);
  }

  // The upper layer sets the order only when it names every record of the lower one —
  // otherwise a file that mentions two agents would reshuffle the rest.
  const namesAll = lower.every((item) => above.has(keyOf(shape, item) ?? ""));
  if (namesAll) {
    const ordered = [...above.keys()].map((key) => merged.get(key));
    const extra = out.filter((record) => !ordered.includes(record));
    return [...ordered.filter((record) => record !== undefined), ...extra, ...loose];
  }
  return [...out, ...added, ...loose];
}

function mergeRecord(
  shape: ObjectShape | TaggedShape,
  lower: Dict | undefined,
  upper: Dict | undefined,
  at: string,
  trace: Trace,
): Dict {
  // A record that changed its kind shares nothing with the old one: a telegram token
  // under a slack channel would be a field of neither.
  const tag = shape.kind === "tagged" ? shape.tag : undefined;
  const retagged =
    tag !== undefined &&
    lower !== undefined &&
    upper?.[tag] !== undefined &&
    lower[tag] !== upper[tag];
  const below = retagged ? {} : (lower ?? {});
  const fields = recordShape(shape, { ...below, ...upper });
  return mergeObject(fields, below, upper ?? {}, at, trace);
}

function isDeleted(item: Dict, at: string): boolean {
  if (!Object.hasOwn(item, DELETE_MARKER)) return false;
  if (item[DELETE_MARKER] !== true) {
    throw new ConfigError(`${DELETE_MARKER} must be true`, {
      path: joinPointer(at, DELETE_MARKER),
    });
  }
  return true;
}

/**
 * The topology is undirected (§7.1): the edge a–b may be written at either end, so
 * "remove it at a" would leave it at b. A node the upper layer names therefore gets its
 * FULL neighbour list from there, and every lower edge touching that node is dropped.
 */
function mergeGraph(lower: Dict, upper: Dict, at: string, trace: Trace): Dict {
  const out: Dict = {};
  const named = new Set(Object.keys(upper));
  for (const [node, neighbours] of Object.entries(lower)) {
    if (named.has(node)) continue;
    out[node] = Array.isArray(neighbours)
      ? neighbours.filter((other) => typeof other !== "string" || !named.has(other))
      : neighbours;
    trace.origins.set(joinPointer(at, node), { layer: "lower" });
  }
  for (const [node, neighbours] of Object.entries(upper)) {
    const address = joinPointer(at, node);
    if (neighbours === null) {
      if (lower[node] !== undefined) trace.removed.set(address, lower[node]);
      continue;
    }
    out[node] = neighbours;
    trace.origins.set(address, {
      layer: "upper",
      ...(lower[node] !== undefined ? { covered: lower[node] } : {}),
    });
  }
  return out;
}

/** A value only one layer has: removal marks mean nothing there and are dropped. */
function keep(
  shape: Shape | undefined,
  value: unknown,
  layer: Layer,
  at: string,
  trace: Trace,
): unknown {
  if (value === undefined || value === null) return undefined;
  if (shape?.kind === "keyed" && Array.isArray(value)) {
    return value.flatMap((item) => {
      const key = keyOf(shape, item);
      if (key === undefined) return [item];
      const address = joinPointer(at, key);
      if (isDeleted(item as Dict, address)) return [];
      const fields = recordShape(shape.item, item as Dict);
      return [keepObject(fields, item as Dict, layer, address, trace)];
    });
  }
  const atomic = shape?.kind === "object" && shape.atomic === true;
  if (atomic || isWhole(value)) {
    trace.origins.set(at, { layer });
    return atomic && isDict(value) ? withoutNulls(value) : value;
  }
  return keepObject(objectShapeOf(shape), value as Dict, layer, at, trace);
}

function keepObject(
  shape: ObjectShape | MapOf | undefined,
  value: Dict,
  layer: Layer,
  at: string,
  trace: Trace,
): Dict {
  const out: Dict = {};
  for (const [key, child] of Object.entries(value)) {
    const kept = keep(childShape(shape, key), child, layer, joinPointer(at, key), trace);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

const withoutNulls = (value: Dict): Dict =>
  Object.fromEntries(Object.entries(value).filter(([, child]) => child !== null));
