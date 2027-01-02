// What the registry alone can say about a settings tree (§26.5): which fields nobody
// knows, and which values have the wrong shape. Unlike the validators it does not stop
// at the first problem — an editor marks every wrong field at once (§26.6).
//
// Paths in the result are ADDRESSES (merge.ts): list segments are record keys.

import { hasEnvKey, joinPointer } from "./env";
import {
  CONFIG_REGISTRY,
  type KeyedShape,
  type ObjectShape,
  type Shape,
  keyOf,
  recordShape,
} from "./registry";

export interface FieldProblem {
  readonly address: string;
  readonly message: string;
  /** A field the registry does not know — a typo, or a setting of a newer version. */
  readonly unknown?: true;
}

type Dict = Readonly<Record<string, unknown>>;

const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks an assembled tree (before or after `$env` resolution) against the registry. */
export function checkRegistry(tree: unknown): FieldProblem[] {
  const problems: FieldProblem[] = [];
  check(CONFIG_REGISTRY, tree, "", problems);
  return problems;
}

/** One value against one shape; the editor calls it while a person is typing. */
export function checkShape(shape: Shape, value: unknown, address = ""): FieldProblem[] {
  const problems: FieldProblem[] = [];
  check(shape, value, address, problems);
  return problems;
}

const DURATION = /^0*[1-9]\d*(ms|s|m|h|d)$/;
const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function check(shape: Shape, value: unknown, at: string, out: FieldProblem[]): void {
  const fail = (message: string, address = at): void => {
    out.push({ address, message });
  };
  // A reference stands for any scalar (§7.3); what it resolves to is checked at load.
  if (hasEnvKey(value)) return;
  switch (shape.kind) {
    case "text":
      if (typeof value !== "string" || value.length === 0) fail("expected a non-empty text");
      else if (shape.pattern !== undefined && !new RegExp(shape.pattern).test(value)) {
        fail("the format is wrong");
      }
      return;
    case "ref":
      if (typeof value !== "string" || value.length === 0) fail("expected a name");
      return;
    case "int":
      if (typeof value !== "number" || !Number.isInteger(value)) fail("expected a whole number");
      else if (value < shape.min) fail(`must be at least ${shape.min}`);
      else if (shape.max !== undefined && value > shape.max) fail(`must be at most ${shape.max}`);
      return;
    case "bool":
      if (typeof value !== "boolean") fail("expected true or false");
      return;
    case "yes":
      if (value !== true) fail("expected true");
      return;
    case "duration":
      if (typeof value !== "string" || !DURATION.test(value)) {
        fail("expected a duration such as 30s, 15m, 1h or 7d");
      }
      return;
    case "color":
      if (typeof value !== "string" || !COLOR.test(value)) fail("expected a color such as #4488ff");
      return;
    case "choice":
      if (typeof value !== "string" || !shape.options.includes(value)) {
        fail(`expected one of: ${shape.options.join(", ")}`);
      }
      return;
    case "argv":
      checkArgv(shape, value, fail);
      return;
    case "either":
      checkEither(shape.of, value, at, out);
      return;
    case "list":
      if (!Array.isArray(value)) fail("expected a list");
      else value.forEach((item, i) => check(shape.item, item, joinPointer(at, String(i)), out));
      return;
    case "map":
      if (!isDict(value)) fail("expected an object");
      else {
        for (const [key, child] of Object.entries(value)) {
          check(shape.value, child, joinPointer(at, key), out);
        }
      }
      return;
    case "graph":
      if (!isDict(value)) fail("expected an object");
      else {
        for (const [node, neighbours] of Object.entries(value)) {
          const names = Array.isArray(neighbours) ? neighbours : [undefined];
          if (names.some((name) => typeof name !== "string" || name.length === 0)) {
            fail("expected a list of names", joinPointer(at, node));
          }
        }
      }
      return;
    case "keyed":
      checkKeyed(shape, value, at, out);
      return;
    case "object":
      if (isDict(value)) checkObject(shape, value, at, out);
      else fail("expected an object");
      return;
    case "tagged": {
      if (!isDict(value)) {
        fail("expected an object");
        return;
      }
      const fields = recordShape(shape, value);
      if (fields !== undefined) checkObject(fields, value, at, out);
      else {
        fail(`expected one of: ${Object.keys(shape.cases).join(", ")}`, joinPointer(at, shape.tag));
      }
      return;
    }
  }
}

function checkObject(shape: ObjectShape, value: Dict, at: string, out: FieldProblem[]): void {
  for (const [key, child] of Object.entries(value)) {
    const address = joinPointer(at, key);
    const field = Object.hasOwn(shape.fields, key) ? shape.fields[key] : undefined;
    if (field === undefined) out.push({ address, message: "unknown field", unknown: true });
    else if (child !== undefined) check(field.shape, child, address, out);
  }
  for (const [key, field] of Object.entries(shape.fields)) {
    if (field.required === true && value[key] === undefined) {
      out.push({ address: joinPointer(at, key), message: "required" });
    }
  }
}

function checkKeyed(shape: KeyedShape, value: unknown, at: string, out: FieldProblem[]): void {
  if (!Array.isArray(value)) {
    out.push({ address: at, message: "expected a list" });
    return;
  }
  const seen = new Set<string>();
  value.forEach((item, i) => {
    const key = keyOf(shape, item);
    const address = joinPointer(at, key ?? String(i));
    if (key !== undefined && seen.has(key)) out.push({ address, message: "listed twice" });
    if (key !== undefined) seen.add(key);
    check(shape.item, item, address, out);
  });
}

/** The variant the value was meant to be: the first that fits, else the closest by type. */
function checkEither(of: readonly Shape[], value: unknown, at: string, out: FieldProblem[]): void {
  const attempts = of.map((shape) => checkShape(shape, value, at));
  if (attempts.some((problems) => problems.length === 0)) return;
  const wanted = isDict(value) ? "object" : typeof value;
  const index = of.findIndex((shape) => typeOf(shape) === wanted);
  out.push(...(attempts[index] ?? attempts[attempts.length - 1] ?? []));
}

function typeOf(shape: Shape): string {
  if (shape.kind === "bool" || shape.kind === "yes") return "boolean";
  return shape.kind === "object" ? "object" : "string";
}

function checkArgv(
  shape: Extract<Shape, { kind: "argv" }>,
  value: unknown,
  fail: (message: string) => void,
): void {
  if (shape.text === true && typeof value === "string" && value.length > 0) return;
  const parts = Array.isArray(value) ? value : [];
  const [program] = parts;
  if (program === undefined || parts.some((part) => typeof part !== "string" || part === "")) {
    fail("expected a program and its arguments");
  } else if (shape.absolute === true && !String(program).startsWith("/")) {
    fail("the program needs its full path");
  }
}
