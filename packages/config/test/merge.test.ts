import { describe, expect, test } from "bun:test";
import { combine } from "../src/layers";
import { mergeLayers } from "../src/merge";

const agent = (name: string, extra: object = {}) => ({
  name,
  type: "claude",
  tmux: name,
  ...extra,
});

describe("layer merge (§26.3, FR-240)", () => {
  test("a record of a named list is merged field by field", () => {
    const { value, origins } = mergeLayers(
      { agents: [agent("dev", { title: "Dev", cwd: "/w" }), agent("ops")] },
      { agents: [{ name: "dev", title: "Lead" }, agent("qa")] },
    );
    expect(value.agents).toEqual([
      agent("dev", { title: "Lead", cwd: "/w" }),
      agent("ops"),
      agent("qa"),
    ]);
    expect(origins.get("/agents/dev/title")).toEqual({ layer: "upper", covered: "Dev" });
    expect(origins.get("/agents/dev/cwd")).toEqual({ layer: "lower" });
    expect(origins.get("/agents/qa/tmux")).toEqual({ layer: "upper" });
  });

  test("null removes a field, $delete removes a record", () => {
    const { value, removed } = mergeLayers(
      { agents: [agent("dev", { title: "Dev" }), agent("ops")], voice: { tts: {} } },
      {
        agents: [
          { name: "dev", title: null },
          { name: "ops", $delete: true },
        ],
        voice: null,
      },
    );
    expect(value).toEqual({ agents: [agent("dev")] });
    expect([...removed.keys()]).toEqual(["/agents/dev/title", "/agents/ops", "/voice"]);
  });

  test("a removal mark with nothing beneath it leaves no trace", () => {
    const { value, removed } = mergeLayers(
      {},
      { name: null, agents: [{ name: "gone", $delete: true }, agent("dev", { title: null })] },
    );
    expect(value).toEqual({ agents: [agent("dev")] });
    expect(removed.size).toBe(0);
  });

  test("the lower layer cannot remove anything from the upper one", () => {
    const upper = { name: "x", agents: [agent("dev", { title: "Dev" })] };
    const lower = { name: null, agents: [{ name: "dev", $delete: true }] };
    expect(mergeLayers(lower, upper).value).toEqual(upper);
  });

  test("$delete takes only true", () => {
    expect(() =>
      mergeLayers({ agents: [agent("a")] }, { agents: [{ name: "a", $delete: 1 }] }),
    ).toThrow(/\$delete must be true.*\/agents\/a/);
  });

  test("plain lists and $env references are taken whole", () => {
    const { value } = mergeLayers(
      {
        agents: [agent("a", { tags: ["x", "y"] })],
        channels: [{ type: "telegram", token: { $env: "OLD" } }],
      },
      {
        agents: [{ name: "a", tags: ["z"] }],
        channels: [{ type: "telegram", token: { $env: "NEW" } }],
      },
    );
    expect(value.agents).toEqual([agent("a", { tags: ["z"] })]);
    expect(value.channels).toEqual([{ type: "telegram", token: { $env: "NEW" } }]);
  });

  test("a password block is replaced, never added up (exactly one form is legal)", () => {
    const { value } = mergeLayers(
      { users: [{ name: "ann", auth: { password: { $env: "P" } } }] },
      { users: [{ name: "ann", auth: { passwordHash: "$argon2id$x" } }] },
    );
    expect(value.users).toEqual([{ name: "ann", auth: { passwordHash: "$argon2id$x" } }]);
  });

  test("a channel is found by its type when it has no name; another type replaces it", () => {
    const lower = {
      channels: [
        { type: "webchat", port: 1 },
        { name: "bot", type: "telegram", token: { $env: "T" } },
      ],
    };
    const { value } = mergeLayers(lower, {
      channels: [
        { type: "webchat", port: 2 },
        { name: "bot", type: "slack", channel: "C1" },
      ],
    });
    expect(value.channels).toEqual([
      { type: "webchat", port: 2 },
      { name: "bot", type: "slack", channel: "C1" },
    ]);
  });

  test("grants and maps meet key by key, command lists by slash", () => {
    const { value } = mergeLayers(
      {
        commandGrants: { a: { b: ["clear"], c: ["clear"] } },
        types: { claude: { commands: [{ slash: "usage" }, { slash: "clear" }] } },
      },
      {
        commandGrants: { a: { b: ["compact"], c: null } },
        types: { claude: { commands: [{ slash: "usage", keys: "Escape" }] } },
      },
    );
    expect(value).toEqual({
      commandGrants: { a: { b: ["compact"] } },
      types: { claude: { commands: [{ slash: "usage", keys: "Escape" }, { slash: "clear" }] } },
    });
  });

  test("order: as below, new records last; naming every record sets the order", () => {
    const names = (value: unknown) => (value as { name: string }[]).map((g) => g.name);
    const lower = { groups: [{ name: "a" }, { name: "b" }] };
    expect(
      names(mergeLayers(lower, { groups: [{ name: "c" }, { name: "b" }] }).value.groups),
    ).toEqual(["a", "b", "c"]);
    expect(
      names(
        mergeLayers(lower, { groups: [{ name: "b" }, { name: "c" }, { name: "a" }] }).value.groups,
      ),
    ).toEqual(["b", "c", "a"]);
  });

  test("a name listed twice in the upper layer is an error; below it stays for the rules", () => {
    expect(() => mergeLayers({}, { groups: [{ name: "a" }, { name: "a" }] })).not.toThrow(); // kept as is — the uniqueness rule names it
    expect(() =>
      mergeLayers({ groups: [{ name: "a" }] }, { groups: [{ name: "a" }, { name: "a" }] }),
    ).toThrow(/listed twice/);
    const twice = { groups: [{ name: "a" }, { name: "a" }] };
    expect(mergeLayers(twice, { groups: [{ name: "b" }] }).value.groups).toHaveLength(3);
  });
});

describe("topology merge (§26.3)", () => {
  const lower = { topology: { a: ["b", "c"], b: ["c"], c: [] } };

  test("a named node gets its whole neighbour list; edges written at the other end go too", () => {
    const { value } = mergeLayers(lower, { topology: { c: ["a"] } });
    expect(value.topology).toEqual({ a: ["b"], b: [], c: ["a"] });
  });

  test("a new node brings its own edges and disturbs nobody", () => {
    const { value } = mergeLayers(lower, { topology: { d: ["a"] } });
    expect(value.topology).toEqual({ ...lower.topology, d: ["a"] });
  });

  test("null removes the node with all its edges", () => {
    const { value, removed } = mergeLayers(lower, { topology: { c: null } });
    expect(value.topology).toEqual({ a: ["b"], b: [] });
    expect(removed.has("/topology/c")).toBe(true);
  });
});

describe("priority (§26.2)", () => {
  const fixed = { name: "static", server: { port: 1 } };
  const runtime = { name: "runtime", alarms: { enabled: false } };

  test("the winner supplies the value both set, the rest adds up", () => {
    expect(combine(fixed, runtime, "runtime").value).toEqual({ ...fixed, ...runtime });
    expect(combine(fixed, runtime, "static").value).toEqual({ ...runtime, ...fixed });
  });

  test("without a runtime file the static tree is returned untouched", () => {
    const result = combine(fixed, undefined, "runtime");
    expect(result.value).toBe(fixed);
    expect(result.origins.get("/name")).toEqual({ layer: "lower" });
  });
});
