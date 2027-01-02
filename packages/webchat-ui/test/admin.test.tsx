// The administration page (§26.9): the draft, and that every setting has a control.

import { describe, expect, test } from "bun:test";
import { type Tree, readAt } from "@muxeon/config/browser";
import { renderToStaticMarkup } from "react-dom/server";
import { full } from "../../config/test/full-config";
import { AdminEditor } from "../src/admin/AdminPage";
import { ReviewBody } from "../src/admin/apply";
import { EditorContext } from "../src/admin/context";
import { FieldView } from "../src/admin/fields";
import {
  SECTIONS,
  type ServerSettings,
  addChange,
  allFields,
  describeAddress,
  evaluate,
  groupDiff,
  joinArgs,
  secretName,
  splitArgs,
} from "../src/admin/model";
import { newRecord } from "../src/admin/records";
import { parseRoute, routeHash } from "../src/route";

const settings = (over: Partial<ServerSettings> = {}): ServerSettings => ({
  revision: "r1",
  static: full() as Tree,
  runtime: {},
  priority: "runtime",
  editable: true,
  adapters: ["claude", "codex"],
  agents: [{ name: "a", status: "idle" }],
  secrets: { T: "file" },
  unapplied: [],
  secretsInGit: false,
  files: { static: "muxeon.config.json", runtime: "muxeon.runtime.json" },
  status: null,
  ...over,
});

const page = (
  over: Partial<ServerSettings> = {},
  props: { section?: string; record?: string; expert?: boolean } = {},
): string =>
  renderToStaticMarkup(
    <AdminEditor
      settings={settings(over)}
      reload={async () => undefined}
      onError={() => undefined}
      expert={false}
      {...props}
    />,
  );

describe("the draft (§26.9)", () => {
  test("typing the old value back leaves nothing to apply", () => {
    const s = settings();
    let changes = addChange(s, [], { op: "set", address: "/server/port", value: 9000 });
    expect(evaluate(s, changes).merged.server).toMatchObject({ port: 9000 });
    changes = addChange(s, changes, { op: "set", address: "/server/port", value: 8080 });
    expect(changes).toEqual([]);
  });

  test("a later edit replaces an earlier one; removing a new record takes its edits along", () => {
    const s = settings();
    let changes = addChange(s, [], { op: "set", address: "/agents/new", value: { name: "new" } });
    changes = addChange(s, changes, { op: "set", address: "/agents/new/title", value: "N" });
    changes = addChange(s, changes, { op: "set", address: "/agents/new/title", value: "M" });
    expect(changes).toHaveLength(2);
    expect(readAt(evaluate(s, changes).merged, "/agents/new/title")).toBe("M");
    expect(addChange(s, changes, { op: "remove", address: "/agents/new" })).toEqual([]);
  });

  test("returning a value the runtime file does not hold is no change", () => {
    expect(addChange(settings(), [], { op: "reset", address: "/server/port" })).toEqual([]);
  });

  test("a new agent needs no more than a name, a type and a folder", () => {
    const changes = newRecord("agents", "qa", {
      name: "qa",
      kind: "codex",
      title: "",
      command: "",
      cwd: "/work",
      auto: true,
      password: "",
      admin: false,
      neighbours: ["u"],
      channels: [],
    });
    const result = evaluate(settings(), changes);
    expect(readAt(result.merged, "/agents/qa")).toEqual({
      name: "qa",
      type: "codex",
      tmux: "qa",
      cwd: "/work",
      provision: { command: ["codex"], auto: true },
    });
    expect(result.problems).toEqual([]);
  });
});

describe("words (§26.9)", () => {
  test("a command line and back", () => {
    const args = ["claude", "--model", "big one", 'say "hi"', "C:\\x"];
    expect(splitArgs(joinArgs(args))).toEqual(args);
    expect(splitArgs("a  'b c' --x=\"d e\"")).toEqual(["a", "b c", "--x=d e"]);
  });

  test("addresses and secret names", () => {
    const tree = full() as Tree;
    const same = (text: string): string => text;
    expect(describeAddress("/agents/a/provision/auto", tree, same)).toMatch(/^Agents › a › /);
    expect(secretName("/channels/telegram/token")).toBe("CHANNELS_TELEGRAM_TOKEN");
  });

  test("the address of the page", () => {
    const route = { view: "admin", section: "agents", record: "agents/dev 1" } as const;
    expect(routeHash(route)).toBe("#/admin/agents/agents/dev%201");
    expect(parseRoute(routeHash(route))).toEqual(route);
    expect(parseRoute("#/admin")).toEqual({ view: "admin" });
    expect(parseRoute("#/admin/%zz")).toEqual({ view: "admin" });
  });
});

describe("the review (§26.7)", () => {
  const change = (address: string, before: unknown, after: unknown) => ({ address, before, after });
  const review = (over: object): string =>
    renderToStaticMarkup(
      <ReviewBody
        check={{
          problems: [],
          notes: [],
          diff: [],
          busy: [],
          live: false,
          staleSessions: [],
          ...over,
        }}
        tree={full() as Tree}
        onClose={() => undefined}
        onApply={() => undefined}
      />,
    );

  test("a record that came or went is one change", () => {
    const diff = [
      change("/agents/qa/name", undefined, "qa"),
      change("/agents/qa/provision/auto", undefined, true),
      change("/agents/a/title", "A", "B"),
      change("/channels/telegram/type", "telegram", undefined),
    ];
    expect(groupDiff(diff).map(({ address, record }) => [address, record])).toEqual([
      ["/agents/qa", "added"],
      ["/agents/a/title", undefined],
      ["/channels/telegram", "removed"],
    ]);
  });

  test("a new password is not printed, not even as a hash", () => {
    const hidden = { passwordHash: { $hidden: true } };
    const html = review({ diff: [change("/users/u/auth", undefined, hidden)] });
    expect(html).toContain("•••");
    expect(html).not.toContain("hidden");
  });

  test("offers to wait only when somebody is busy, and nothing while there are problems", () => {
    expect(review({})).not.toContain("When they are free");
    expect(review({ busy: ["a"] })).toContain("When they are free");
    // What the running server takes over waits for nobody (FR-252).
    const live = review({ busy: ["a"], live: true });
    expect(live).toContain("Takes effect at once");
    expect(live).not.toContain("When they are free");
    expect(live).not.toContain("restarts");
    const blocked = review({ problems: [{ address: "/server/port", message: "required" }] });
    expect(blocked).toMatch(/class="primary-button" disabled/);
  });
});

describe("the page (§26.9, FR-248)", () => {
  test("every section and every record renders, in both views", () => {
    for (const expert of [false, true]) {
      for (const section of SECTIONS) {
        if (section.expert === true && !expert) continue;
        expect(page({}, { section: section.id, expert })).toContain("admin-main");
      }
      for (const record of ["agents/a", "agents/b", "users/u", "groups/g", "channels/webchat"]) {
        expect(page({}, { section: "agents", record, expert })).toContain("<h2");
      }
    }
  });

  test("every setting there is has a control (new ones included)", () => {
    const s = settings();
    const result = evaluate(s, []);
    const bare = allFields(result.merged).filter(({ address, field }) => {
      const html = renderToStaticMarkup(
        <EditorContext.Provider
          value={{
            settings: s,
            draft: { changes: [], secrets: {}, kill: [] },
            result,
            expert: true,
            problems: [],
            notes: [],
            locked: false,
            edit: () => undefined,
            forget: () => undefined,
            putSecret: () => undefined,
            killOnApply: () => undefined,
            options: () => [],
            open: () => undefined,
          }}
        >
          <FieldView field={field} address={address} />
        </EditorContext.Provider>,
      );
      return !/<input|<select|<textarea|role="switch"/.test(html);
    });
    expect(allFields(result.merged).length).toBeGreaterThan(150);
    expect(bare.map(({ address }) => address)).toEqual([]);
  });

  test("the simple view hides sections and says what it leaves out", () => {
    expect(page()).not.toContain("Agent types");
    expect(page({}, { expert: true })).toContain("Agent types");
    expect(page({}, { section: "agents", record: "agents/a" })).toContain(
      "More settings in the expert view",
    );
  });

  test("a secret is never printed, only that there is one", () => {
    const html = page({}, { section: "channels", record: "channels/telegram" });
    expect(html).toContain("set — type to replace");
    expect(html).toContain('type="password"');
  });

  test("what the static file pins is locked when it has priority", () => {
    const open = page({}, { section: "general", expert: true });
    const pinned = page({ priority: "static" }, { section: "general", expert: true });
    expect(open).not.toContain("set in the static file");
    expect(pinned).toContain("set in the static file");
  });

  test("says so when the files were edited by hand, are broken, or cannot be written", () => {
    expect(page({ unapplied: [{ address: "/name", before: "a", after: "b" }] })).toContain(
      "changed by hand",
    );
    expect(page({ broken: "line 3" })).toContain("line 3");
    expect(page({ editable: false })).toContain("without the runtime file");
    expect(page({ secretsInGit: true })).toContain(".gitignore");
  });
});

describe("connections (§26.9)", () => {
  test("lead to people, agents, groups and tags", () => {
    const tree = full();
    (tree.agents as Record<string, unknown>[])[0] = { name: "a", type: "claude", tags: ["night"] };
    const html = page({ static: tree as Tree }, { section: "connections" });
    for (const node of ["u", "a", "b", "g", "night"]) expect(html).toContain(`title="${node}"`);
  });
});
