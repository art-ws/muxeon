// The registry describes what the validators enforce (§26.5, FR-242). Completeness is a
// compile-time property (`objectOf<T>`); what is left to test is AGREEMENT: for every
// described field the loader takes a right value and refuses a wrong one.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadTree } from "../src/load";
import { CONFIG_REGISTRY, type Field, type ObjectShape, type Shape } from "../src/registry";
import { checkRegistry } from "../src/registry-check";

type Dict = Record<string, unknown>;

/** A configuration that uses every section, so each field has a place to be tried in. */
const full = (): Dict => ({
  name: "full",
  runtimeConfig: { file: "r.json", priority: "runtime" },
  server: { port: 8080, retain: {}, cadence: {}, rendezvous: {} },
  agents: [
    {
      name: "a",
      type: "claude",
      tmux: "a",
      group: "g",
      raw: {},
      retain: {},
      commands: [{ slash: "x" }],
      provision: { command: "claude", teardown: { slash: "exit" } },
    },
    { name: "b", type: "claude", tmux: "b", provision: { command: ["claude"] } },
  ],
  groups: [{ name: "g", parent: "top" }, { name: "top" }],
  users: [
    { name: "u", auth: { password: "p" }, channels: { webchat: true, telegram: { alias: "u" } } },
  ],
  topology: { a: ["b", "op", "u"] },
  channels: [
    {
      type: "webchat",
      port: 8091,
      auth: { mode: "users", session: {} },
      upload: {},
      history: { retain: {} },
    },
    { type: "telegram", token: { $env: "T" } },
    { type: "slack", token: { $env: "T" }, channel: "C" },
    { type: "web", port: 8092, bindOperator: "op", secret: { $env: "T" } },
  ],
  types: {
    claude: { teardown: { slash: "exit" }, commands: [{ slash: "y" }], raw: {}, tokens: {} },
  },
  reactions: {
    categories: [{ name: "c" }],
    items: [{ key: "ok", emoji: "👍", category: "c" }],
    picker: {},
  },
  schedules: {},
  alarms: {},
  voice: { tts: { command: ["/bin/say"] } },
  commandGrants: { a: { b: ["y"] } },
  sessionGrants: { a: { b: ["stop"] } },
  imports: [{ name: "hq", url: "https://hq", token: { $env: "T" } }],
  federation: { port: 8093, accept: [{ name: "br", token: { $env: "T" } }] },
});

const load = (tree: unknown) => loadTree(tree, { env: () => "secret" });

interface Place {
  readonly path: string;
  readonly field: Field;
  readonly set: (tree: Dict, value: unknown) => void;
}

const step = (tree: unknown, trail: readonly (string | number)[]): Dict =>
  trail.reduce((at, key) => (at as Dict)[key as string], tree) as Dict;

/** Every described field that has a home in `full()`, with a way to put a value there. */
function places(): Place[] {
  const found = new Map<string, Place>();
  const walkObject = (
    shape: ObjectShape,
    value: Dict,
    trail: (string | number)[],
    name: string,
  ) => {
    for (const [key, field] of Object.entries(shape.fields)) {
      const path = `${name}/${key}`;
      if (!found.has(path)) {
        found.set(path, {
          path,
          field,
          set: (tree, next) => {
            step(tree, trail)[key] = next;
          },
        });
      }
      if (value[key] !== undefined) walk(field.shape, value[key], [...trail, key], path);
    }
  };
  const walk = (shape: Shape, value: unknown, trail: (string | number)[], name: string): void => {
    if (shape.kind === "object") walkObject(shape, value as Dict, trail, name);
    else if (shape.kind === "map") {
      for (const [key, child] of Object.entries(value as Dict))
        walk(shape.value, child, [...trail, key], `${name}/*`);
    } else if (shape.kind === "either" && typeof value === "object") {
      for (const one of shape.of) if (one.kind === "object") walk(one, value, trail, name);
    } else if (shape.kind === "keyed") {
      (value as Dict[]).forEach((item, i) => {
        if (shape.item.kind === "object") walkObject(shape.item, item, [...trail, i], `${name}/*`);
        else {
          const type = item[shape.item.tag] as string;
          walkObject(shape.item.cases[type] as ObjectShape, item, [...trail, i], `${name}/${type}`);
        }
      });
    }
  };
  walkObject(CONFIG_REGISTRY, full(), [], "");
  return [...found.values()];
}

/** Right values by shape; `undefined` ⇒ the field needs a context of its own (below). */
function good(shape: Shape): unknown[] {
  switch (shape.kind) {
    case "text":
      return shape.pattern === undefined ? ["some text"] : [];
    case "int":
      return [Math.max(shape.min, 1) + 20_000, shape.min, ...(shape.max ? [shape.max] : [])];
    case "bool":
      return [true, false];
    case "yes":
      return [true];
    case "duration":
      return ["15m", "1d", "500ms"];
    case "color":
      return ["#abc", "#A1B2C3"];
    case "choice":
      return [...shape.options];
    case "argv":
      return [["/bin/echo", "hi"], ...(shape.text ? ["echo hi"] : [])];
    case "either":
      return shape.of.flatMap(good);
    default:
      return [];
  }
}

function bad(shape: Shape): unknown[] {
  switch (shape.kind) {
    case "text":
    case "ref":
      return ["", 5, {}];
    case "int":
      return [shape.min - 1, 1.5, "5", ...(shape.max ? [shape.max + 1] : [])];
    case "bool":
      return ["yes", 1];
    case "yes":
      return [false, 1];
    case "duration":
      return ["soon", "0s", 5];
    case "color":
      return ["red", "#12"];
    case "choice":
      return ["nonsense", 1];
    case "argv":
      return [[], [""], 5, ...(shape.absolute ? [["say"]] : [""])];
    case "either":
      return [5];
    case "list":
    case "keyed":
      return ["x", [5]];
    default:
      return [5];
  }
}

// Right by shape, refused by a rule about the rest of the config — not the registry's say.
const NEEDS_CONTEXT = new Set([
  "/channels/web/bindOperator",
  "/types/*/commands/*/slash",
  "/agents/*/name",
  "/agents/*/type",
  "/users/*/name",
  "/groups/*/name",
  "/channels/webchat/name",
  "/channels/webchat/bindOperator",
  "/channels/webchat/auth/password",
  "/users/*/auth/passwordHash",
  "/channels/telegram/name",
  "/channels/telegram/type",
  "/channels/slack/type",
  "/channels/web/type",
  "/channels/webchat/type",
  "/reactions/categories/*/name",
  "/reactions/items/*/emoji",
  "/agents/*/commands/*/keys",
  "/types/*/commands/*/keys",
  "/agents/*/raw/keys",
  "/types/*/raw/keys",
  "/schedules/minDelay",
  "/schedules/maxDelay",
  "/schedules/quietWindow",
  "/schedules/quietTimeout",
]);
// The config accepts more than the editor does; the loader judges these when it wires the
// channel, so a wrong value surfaces one step later than validation.
const CHECKED_AT_WIRING = new Set([
  "/channels/webchat/auth/session/ttl",
  "/channels/webchat/auth/session/renew",
  "/channels/webchat/history/retain/age",
  "/channels/web/port",
  "/channels/web/deliverUrl",
  "/channels/slack/channel",
  "/server/retain/age",
  "/agents/*/retain/age",
]);

describe("the registry agrees with the validators (§26.5, FR-242)", () => {
  test("the sample configuration is right for both", () => {
    expect(checkRegistry(full())).toEqual([]);
    expect(load(full()).warnings.filter((w) => w.includes("unknown"))).toEqual([]);
  });

  test("every described field was tried: none is left without a place", () => {
    const tried = new Set(places().map((place) => place.path));
    expect(tried.size).toBeGreaterThan(150);
    for (const path of [...NEEDS_CONTEXT, ...CHECKED_AT_WIRING]) expect(tried).toContain(path);
  });

  for (const { path, field, set } of places()) {
    const secret = field.secret === "reference";
    test(`${path}: a right value loads`, () => {
      if (NEEDS_CONTEXT.has(path)) return;
      for (const value of good(field.shape)) {
        const tree = full();
        set(tree, secret ? { $env: "T" } : value);
        expect(checkRegistry(tree)).toEqual([]);
        expect(() => load(tree)).not.toThrow();
      }
    });
    test(`${path}: a wrong value is refused by both`, () => {
      for (const value of bad(field.shape)) {
        const tree = full();
        set(tree, value);
        expect({ value, problems: checkRegistry(tree).length > 0 }).toEqual({
          value,
          problems: true,
        });
        if (!CHECKED_AT_WIRING.has(path)) expect(() => load(tree)).toThrow();
      }
      if (field.required === true) {
        const tree = full();
        set(tree, undefined);
        expect(checkRegistry(tree).length).toBeGreaterThan(0);
      }
    });
  }

  test("the shipped example is fully known to the registry", () => {
    const file = join(import.meta.dir, "..", "..", "..", "muxeon.config.example.json");
    expect(checkRegistry(JSON.parse(readFileSync(file, "utf8")))).toEqual([]);
  });

  test("the registry is plain data — it travels to the browser as JSON", () => {
    expect(JSON.parse(JSON.stringify(CONFIG_REGISTRY))).toEqual(CONFIG_REGISTRY);
  });

  test("all problems come at once, each with its address", () => {
    const tree = full();
    (tree.agents as Dict[])[0] = { name: "a", type: "claude", color: "red", wipLimit: -1, zzz: 1 };
    expect(checkRegistry(tree)).toEqual([
      { address: "/agents/a/color", message: "expected a color such as #4488ff" },
      { address: "/agents/a/wipLimit", message: "must be at least 0" },
      { address: "/agents/a/zzz", message: "unknown field", unknown: true },
      { address: "/agents/a/tmux", message: "required" },
    ]);
  });
});
