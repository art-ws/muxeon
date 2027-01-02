import { describe, expect, test } from "bun:test";
import {
  type SettingChange,
  type Tree,
  addressOf,
  applyChanges,
  diffTrees,
  dropReferences,
  isLive,
  readAt,
} from "../src/edits";
import { combine } from "../src/merge";
import type { ConfigPriority } from "../src/schema";
import { full } from "./full-config";

const FIXED = {
  name: "team",
  agents: [
    {
      name: "dev",
      type: "claude",
      tmux: "dev",
      title: "Dev",
      provision: { command: "claude", env: { KEY: "1" } },
    },
    { name: "ops", type: "claude", tmux: "ops" },
  ],
  users: [{ name: "ann", auth: { passwordHash: "$hash" }, role: "admin" }],
  channels: [{ type: "webchat", port: 8091, auth: { mode: "users" } }],
  topology: { dev: ["ops", "ann"] },
};

function run(changes: SettingChange[], runtime?: Tree, priority: ConfigPriority = "runtime") {
  const result = applyChanges({ static: FIXED, runtime, priority }, changes);
  return { ...result, merged: combine(FIXED, result.runtime, priority).value };
}

describe("point edits of the runtime file (§26.6, FR-243)", () => {
  test("set writes only what was set — even when the static file says the same", () => {
    expect(run([{ op: "set", address: "/agents/dev/title", value: "Dev" }]).runtime).toEqual({
      agents: [{ name: "dev", title: "Dev" }],
    });
    expect(run([{ op: "set", address: "/channels/webchat/port", value: 9 }]).runtime).toEqual({
      channels: [{ type: "webchat", port: 9 }],
    });
    expect(run([{ op: "set", address: "/server/cadence/outputPollMs", value: 5 }]).runtime).toEqual(
      {
        server: { cadence: { outputPollMs: 5 } },
      },
    );
  });

  test("reset leaves no empty shell behind and never touches the neighbours", () => {
    const before = { name: "x", agents: [{ name: "dev", title: "A", color: "#fff" }] };
    const one = run([{ op: "reset", address: "/agents/dev/title" }], before);
    expect(one.runtime).toEqual({ name: "x", agents: [{ name: "dev", color: "#fff" }] });
    expect(readAt(one.merged, "/agents/dev/title")).toBe("Dev");
    const both = run([{ op: "reset", address: "/agents/dev/color" }], one.runtime);
    expect(both.runtime).toEqual({ name: "x" });
  });

  test("remove hides what the static file declares and drops what only the runtime has", () => {
    const own = { agents: [{ name: "qa", type: "claude", tmux: "qa", title: "QA" }] };
    const { runtime, merged } = run(
      [
        { op: "remove", address: "/agents/dev/title" },
        { op: "remove", address: "/agents/ops" },
        { op: "remove", address: "/agents/qa" },
        { op: "remove", address: "/channels/webchat" },
      ],
      own,
    );
    expect(runtime).toEqual({
      agents: [
        { name: "dev", title: null },
        { name: "ops", $delete: true },
      ],
      channels: [{ type: "webchat", $delete: true }],
    });
    expect((merged.agents as unknown[]).length).toBe(1);
    // …and what was removed can come back.
    const back = run([{ op: "reset", address: "/agents/ops" }], runtime);
    expect(readAt(back.merged, "/agents/ops/tmux")).toBe("ops");
    const again = run([{ op: "set", address: "/agents/ops/title", value: "O" }], back.runtime);
    expect(readAt(again.merged, "/agents/ops")).toEqual({ ...FIXED.agents[1], title: "O" });
  });

  test("setting a whole record gives exactly that record, whatever lies below", () => {
    const value = { name: "dev", type: "codex", tmux: "dev", provision: { command: "codex" } };
    const { merged, problems } = run([{ op: "set", address: "/agents/dev", value }]);
    expect(problems).toEqual([]);
    expect(readAt(merged, "/agents/dev")).toEqual(value);
    const list = [{ name: "new", type: "claude", tmux: "n" }, value];
    const all = run([{ op: "set", address: "/agents", value: list }]);
    expect(all.merged.agents).toEqual(list);
  });

  test("a new record, then its fields, in one batch", () => {
    const { merged, problems } = run([
      { op: "set", address: "/agents/qa", value: { name: "qa", type: "claude", tmux: "qa" } },
      { op: "set", address: "/agents/qa/title", value: "QA" },
      { op: "set", address: "/topology/qa", value: ["dev"] },
    ]);
    expect(problems).toEqual([]);
    expect(readAt(merged, "/agents/qa/title")).toBe("QA");
  });

  test("a connection is mutual: both ends follow one edit", () => {
    const first = run([{ op: "set", address: "/topology/ops", value: ["ann"] }]);
    expect(first.merged.topology).toEqual({ dev: ["ann"], ops: ["ann"] });
    // The edge is written at "ops"; cutting it at "ann" has to work too.
    const cut = run([{ op: "set", address: "/topology/ann", value: ["dev"] }], first.runtime);
    expect(cut.problems).toEqual([]);
    expect(cut.merged.topology).toEqual({ dev: [], ops: [], ann: ["dev"] });
    const gone = run([{ op: "remove", address: "/topology/ann" }], cut.runtime);
    expect(gone.merged.topology).toEqual({ dev: [], ops: [] });
  });

  test("a change inside a password block replaces the block", () => {
    const { runtime } = run([{ op: "set", address: "/users/ann/auth", value: { password: "p" } }]);
    expect(runtime).toEqual({ users: [{ name: "ann", auth: { password: "p" } }] });
  });

  test("where the static file wins, an edit it covers is refused and the rest works", () => {
    const { runtime, problems } = run(
      [
        { op: "set", address: "/name", value: "other" },
        { op: "remove", address: "/agents/dev" },
        { op: "set", address: "/topology/ops", value: [] },
        { op: "set", address: "/agents/dev/color", value: "#fff" },
      ],
      undefined,
      "static",
    );
    expect(problems.map((p) => p.address)).toEqual(["/name", "/agents/dev", "/topology/ops"]);
    expect(problems[0]?.message).toContain("static file");
    expect(runtime).toEqual({ agents: [{ name: "dev", color: "#fff" }] });
  });

  test.each([
    ["/agents/dev/name", "cannot be changed"],
    ["/channels/webchat/type", "cannot be changed"],
    ["/agents/dev/tittle", "unknown field"],
    ["/agents/ghost/title", 'there is no "ghost"'],
    ["/runtimeConfig/priority", "static file only"],
    ["", "unknown field"],
  ])("%s is refused", (address, reason) => {
    const { problems, runtime } = run([{ op: "set", address, value: "x" }]);
    expect(problems[0]?.message).toContain(reason);
    expect(runtime).toEqual({});
  });

  test("a field nobody knows can be taken out, though not put in", () => {
    const { runtime } = run([{ op: "reset", address: "/nmae" }], { nmae: "x", name: "y" });
    expect(runtime).toEqual({ name: "y" });
  });

  test("a hidden value returns from where it was; with nothing there it is asked for", () => {
    const hidden = { $hidden: true };
    const env = { KEY: hidden, NEW: "2" };
    const { merged } = run([{ op: "set", address: "/agents/dev/provision/env", value: env }]);
    expect(readAt(merged, "/agents/dev/provision/env")).toEqual({ KEY: "1", NEW: "2" });
    const own = { users: [{ name: "bob", auth: { passwordHash: "$bob" } }] };
    const users = [
      { name: "bob", title: "B", auth: { passwordHash: hidden } },
      { name: "eve", auth: { passwordHash: hidden } },
    ];
    const replaced = run([{ op: "replace", value: { users } }], own);
    expect(readAt(replaced.runtime, "/users/bob")).toEqual({
      name: "bob",
      title: "B",
      auth: { passwordHash: "$bob" },
    });
    expect(replaced.problems.map((p) => p.address)).toEqual(["/users/eve/auth/passwordHash"]);
  });

  test("removing a name takes along everything that mentions it", () => {
    const tree = {
      ...FIXED,
      groups: [{ name: "core" }, { name: "sub", parent: "core" }],
      users: [{ name: "ann", group: "core", channels: { webchat: true } }],
      commandGrants: { dev: { ops: ["clear"] }, ops: { dev: ["clear"] } },
    };
    const addresses = (target: "agent" | "group" | "channel", name: string) =>
      dropReferences(tree, target, name).map((change) => "address" in change && change.address);
    expect(addresses("agent", "ops")).toEqual([
      "/topology/ops",
      "/commandGrants/dev/ops",
      "/commandGrants/ops",
    ]);
    expect(addresses("group", "core")).toEqual(["/users/ann/group", "/groups/sub/parent"]);
    expect(addresses("channel", "webchat")).toEqual(["/users/ann/channels/webchat"]);
  });

  test("a validator's index becomes the record's name", () => {
    expect(addressOf(FIXED, "/agents/1/tmux")).toBe("/agents/ops/tmux");
    expect(addressOf(FIXED, "/channels/0/port")).toBe("/channels/webchat/port");
    expect(addressOf(FIXED, "/topology/dev/0")).toBe("/topology/dev/0");
  });
});

describe("what a running server takes over (§26.7, FR-252)", () => {
  const live = (address: string) => isLive(full() as Tree, address);

  test("labels, membership, connections, rights, limits, reactions — with all inside them", () => {
    for (const address of [
      "/agents/a/title",
      "/agents/a/color",
      "/agents/a/tags",
      "/agents/a/wipLimit",
      "/users/u/group",
      "/groups/new/parent",
      "/topology/a",
      "/commandGrants/a/b",
      "/sessionGrants/a/b",
      "/reactions/items/new/emoji",
      "/server/wipLimit",
      "/schedules/maxItems",
      "/alarms/maxText",
    ]) {
      expect([address, live(address)]).toEqual([address, true]);
    }
  });

  test("not what is built once at a start, and not a new or gone participant", () => {
    for (const address of [
      "/agents/a/cwd",
      "/agents/a/retain/count",
      "/users/u/role",
      "/users/u/auth",
      "/server/port",
      "/schedules/enabled",
      "/alarms/enabled",
      "/voice/vocabulary",
      "/unknown",
    ]) {
      expect([address, live(address)]).toEqual([address, false]);
    }
    const before = full() as Tree;
    const without = (list: "agents" | "users"): Tree => ({
      ...before,
      [list]: (before[list] as object[]).slice(1),
    });
    for (const after of [without("agents"), without("users")]) {
      for (const [one, two] of [
        [before, after],
        [after, before],
      ] as const) {
        expect(diffTrees(one, two).every(({ address }) => isLive(two, address))).toBe(false);
      }
    }
  });
});
