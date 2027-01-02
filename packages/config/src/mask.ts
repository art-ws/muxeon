// Secrets of a settings tree, hidden before it is shown to anyone (§26.8, FR-247). Runs
// on the tree BEFORE `$env` resolution: a reference names a secret without being one and
// stays readable; a literal the registry calls secret is replaced.

import { hasEnvKey } from "./env";
import {
  CONFIG_REGISTRY,
  type Field,
  type ObjectShape,
  type Shape,
  keyOf,
  recordShape,
} from "./registry";

type Dict = Readonly<Record<string, unknown>>;

const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A copy of `tree` with every secret literal replaced by `mask`. */
export function maskSecrets(tree: Dict, mask: unknown): Record<string, unknown> {
  return maskObject(CONFIG_REGISTRY, tree, mask);
}

function maskObject(
  shape: ObjectShape | undefined,
  value: Dict,
  mask: unknown,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const field =
        shape !== undefined && Object.hasOwn(shape.fields, key) ? shape.fields[key] : undefined;
      return [key, field === undefined ? child : maskField(field, child, mask)];
    }),
  );
}

function maskField(field: Field, value: unknown, mask: unknown): unknown {
  return field.secret === undefined ? maskShape(field.shape, value, mask) : hide(value, mask);
}

function maskShape(shape: Shape, value: unknown, mask: unknown): unknown {
  if (shape.kind === "keyed" && Array.isArray(value)) {
    return value.map((item) =>
      keyOf(shape, item) === undefined
        ? item
        : maskObject(recordShape(shape.item, item as Dict), item as Dict, mask),
    );
  }
  if (!isDict(value) || hasEnvKey(value)) return value;
  if (shape.kind === "object") return maskObject(shape, value, mask);
  if (shape.kind === "map") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, maskShape(shape.value, child, mask)]),
    );
  }
  return value;
}

/** A map keeps its names: which variables are set is what an editor has to show. */
function hide(value: unknown, mask: unknown): unknown {
  if (value === null || value === undefined || hasEnvKey(value)) return value;
  if (!isDict(value)) return mask;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, hide(child, mask)]));
}
