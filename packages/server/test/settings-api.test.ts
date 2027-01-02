// The settings endpoints of the panel (§26.6/§26.8, FR-243/FR-244/FR-247, §10.39).

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Stand, startStand } from "./settings-helpers";

let stand: Stand;
afterEach(async () => {
  await stand?.close();
});

const check = async (...changes: object[]) =>
  (await stand.call("POST", "/config/check", { changes })).body;

describe("who may change the settings (§10.39)", () => {
  test("an administrator in the panel, and nobody else", async () => {
    stand = await startStand();
    expect((await stand.call("GET", "/config")).status).toBe(200);
    await stand.login("bob", "bob-pw");
    for (const [method, path] of [
      ["GET", ""],
      ["GET", "/schema"],
      ["POST", "/apply"],
      ["PUT", "/secrets/X"],
    ] as const) {
      const body = method === "GET" ? undefined : { value: "x" };
      expect((await stand.call(method, `/config${path}`, body)).status).toBe(403);
    }
    stand.cookie = "";
    expect((await stand.call("GET", "/config")).status).toBe(401);
    // The operator plane needs no password — so it does not have this at all.
    const admin = await stand.host.server.adminFetch(new Request("http://127.0.0.1/admin/config"));
    expect(admin.status).toBe(404);
  });

  test("a foreign page cannot do it with the administrator's cookie", async () => {
    stand = await startStand();
    const reply = await fetch(`http://127.0.0.1:${stand.port}/api/config/secrets/X`, {
      method: "PUT",
      headers: { cookie: stand.cookie, origin: "https://evil.example" },
      body: '{"value":"x"}',
    });
    expect(reply.status).toBe(403);
  });
});

describe("reading and checking (FR-243)", () => {
  test("both layers come without secrets, with everything an editor needs", async () => {
    stand = await startStand({
      own: { users: [{ name: "bob", auth: { passwordHash: "$argon2id$v=19$x" } }] },
    });
    const { body } = await stand.call("GET", "/config");
    const text = JSON.stringify(body);
    for (const secret of ["ann-pw", "bob-pw", "$argon2id"]) expect(text).not.toContain(secret);
    expect(body).toMatchObject({
      editable: true,
      priority: "runtime",
      runtime: { users: [{ name: "bob", auth: { passwordHash: { $hidden: true } } }] },
      unapplied: [],
      stale: false,
    });
    expect(body.adapters).toContain("claude");
    expect((await stand.call("GET", "/config/schema")).body.kind).toBe("object");
  });

  test("check names every problem at its field and writes nothing", async () => {
    stand = await startStand();
    const { problems } = await check(
      { op: "set", address: "/agents/dev/color", value: "red" },
      { op: "set", address: "/agents/dev/wipLimit", value: -1 },
      { op: "set", address: "/name", value: { $env: "FROM_ENV" } },
      { op: "set", address: "/topology/ops", value: ["ghost"] },
      { op: "remove", address: "/users/ann" },
    );
    expect(problems.map((problem: { address: string }) => problem.address)).toEqual(
      expect.arrayContaining(["/agents/dev/color", "/agents/dev/wipLimit", "/name"]),
    );
    expect(() => readFileSync(stand.runtimeFile)).toThrow();
  });

  test.each([
    ["/users", "administrator", [{ op: "set", address: "/users/ann/role", value: "user" }]],
    [
      "/channels",
      "last panel",
      [
        { op: "remove", address: "/channels/webchat" },
        { op: "remove", address: "/users/ann/channels" },
        { op: "remove", address: "/users/bob/channels" },
      ],
    ],
    ["/topology/ops/0", "ghost", [{ op: "set", address: "/topology/ops", value: ["ghost"] }]],
  ])("refuses at %s: %s", async (address, reason, changes) => {
    stand = await startStand();
    const { problems } = await check(...changes);
    expect(problems).toEqual([{ address, message: expect.stringContaining(reason) }]);
  });

  test("a session name cannot change under waiting messages", async () => {
    stand = await startStand({ boot: { autoStart: false } });
    const rename = { op: "set", address: "/agents/dev/tmux", value: "other" };
    expect((await check(rename)).problems).toEqual([]);
    await stand.call("POST", "/send", { to: "dev", text: "hello", id: "1" });
    expect((await check(rename)).problems[0].message).toContain("waiting");
  });

  test("the difference, the sessions to restart, and remarks about folder and program", async () => {
    stand = await startStand();
    const reply = await check(
      { op: "set", address: "/agents/dev/title", value: "Lead" },
      { op: "set", address: "/agents/dev/cwd", value: "/no/such/folder" },
      { op: "set", address: "/agents/dev/provision", value: { command: ["no-such-program"] } },
      { op: "set", address: "/topology/ops", value: [] },
    );
    expect(reply.problems).toEqual([]);
    expect(reply.staleSessions).toEqual(["dev"]);
    expect(reply.notes.map((note: { address: string }) => note.address)).toEqual([
      "/agents/dev/cwd",
      "/agents/dev/provision/command",
    ]);
    expect(reply.diff).toContainEqual({
      address: "/agents/dev/title",
      before: "Dev",
      after: "Lead",
    });
    expect(reply.diff).toContainEqual({ address: "/topology/ops", before: ["ann"], after: [] });
  });
});

describe("working side by side (FR-243)", () => {
  test("a change made from an old view is refused", async () => {
    stand = await startStand();
    const changes = [{ op: "set", address: "/name", value: "x" }];
    const reply = await stand.call("POST", "/config/apply", { revision: "old", changes });
    expect(reply.status).toBe(409);
    expect(reply.body.revision).toMatch(/^[0-9a-f]{16}$/);
  });

  test("an edit by hand is noticed, shown, and applied only when asked", async () => {
    stand = await startStand();
    writeFileSync(stand.runtimeFile, '{"agents":[{"name":"dev","title":"Hand"}]}');
    const { body } = await stand.call("GET", "/config");
    expect(body.stale).toBe(true);
    expect(body.unapplied).toEqual([
      { address: "/agents/dev/title", before: "Dev", after: "Hand" },
    ]);
    expect(stand.host.server.config.agents[0]?.title).toBe("Dev");
    await stand.apply([]);
    expect(stand.host.server.config.agents[0]?.title).toBe("Hand");
  });

  test("a broken file is reported, and the server goes on", async () => {
    stand = await startStand();
    writeFileSync(stand.runtimeFile, '{"agents": [');
    const { status, body } = await stand.call("GET", "/config");
    expect(status).toBe(200);
    expect(body).toMatchObject({ editable: false, static: { agents: [{ name: "dev" }, {}] } });
    expect(body.broken).toContain("muxeon.runtime.json");
  });

  test("--no-runtime-config: look, do not touch", async () => {
    stand = await startStand();
    await stand.close();
    stand = await startStand();
    await stand.host.stop();
    const { ServerHost } = await import("../src/settings/host");
    const host = await ServerHost.start({
      configFile: join(stand.dir, "muxeon.config.json"),
      runtime: { enabled: false },
      boot: { probe: async () => false, startRoutines: false },
    });
    const ask = (method: string, path: string, body?: object) =>
      host.gateway.handle({ method, path, body: body as never, user: "ann" });
    const view = (await ask("GET", "")).body as { editable: boolean; revision: string };
    expect(view.editable).toBe(false);
    const reply = await ask("POST", "/apply", { revision: view.revision, changes: [] });
    expect(reply.status).toBe(409);
    await host.stop();
  });
});

describe("versions (FR-244)", () => {
  test("each change is kept, without secrets, and can be returned to", async () => {
    stand = await startStand();
    await stand.apply([
      { op: "set", address: "/agents/dev/title", value: "One" },
      { op: "set", address: "/users/bob/auth", value: { password: "bob-2" } },
    ]);
    const hash = JSON.stringify(stand.runtime()).match(/\$argon2id[^"]+/)?.[0] as string;
    await stand.apply([{ op: "set", address: "/agents/dev/title", value: "Two" }]);
    const { versions } = (await stand.call("GET", "/config/history")).body;
    expect(versions.map((version: { by?: string }) => version.by)).toEqual([
      "ann",
      "ann",
      undefined,
    ]);
    expect(versions[0].changes).toEqual([
      { address: "/agents/dev/title", before: "One", after: "Two" },
    ]);
    const { readdirSync } = await import("node:fs");
    const folder = join(stand.dir, "state", "config-history");
    for (const name of readdirSync(folder)) {
      expect(readFileSync(join(folder, name), "utf8")).not.toContain("$argon2id");
    }
    const back = async (id: string) => {
      const { revision } = (await stand.call("GET", "/config")).body;
      await stand.call("POST", `/config/history/${id}/restore`, { revision });
      await stand.settled("done");
    };
    await back(versions[1].id);
    expect(stand.host.server.config.agents[0]?.title).toBe("One");
    expect(JSON.stringify(stand.runtime())).toContain(hash); // the secret is still the real one
    await back(versions[2].id);
    expect(stand.host.server.config.agents[0]?.title).toBe("Dev");
  });
});

describe("secrets (FR-247)", () => {
  test("a value goes in, is used, and never comes out", async () => {
    stand = await startStand({
      fixed: { imports: [{ name: "hq", url: "http://127.0.0.1:1", token: { $env: "HQ" } }] },
      env: (name) => (name === "HQ" ? "from-env" : undefined),
    });
    const names = async () => (await stand.call("GET", "/config")).body.secrets;
    expect(await names()).toEqual({ HQ: "env" });
    expect((await stand.call("PUT", "/config/secrets/HQ", { value: "typed-secret" })).status).toBe(
      200,
    );
    expect(await names()).toEqual({ HQ: "file" });
    expect((await stand.call("GET", "/config")).body.stale).toBe(true);
    await stand.apply([]);
    expect(stand.host.server.config.imports?.[0]?.token).toBe("typed-secret");
    expect(process.env.HQ).toBeUndefined();
    const file = join(stand.dir, "state", "secrets.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify((await stand.call("GET", "/config")).body)).not.toContain("typed-secret");
    for (const [name, value] of [
      ["../x", "v"],
      ["A B", "v"],
      ["OK", ""],
    ] as const) {
      const path = `/config/secrets/${encodeURIComponent(name)}`;
      expect((await stand.call("PUT", path, { value })).status).toBe(400);
    }
  });

  test("a secrets file git would commit is pointed out", async () => {
    stand = await startStand();
    Bun.spawnSync(["git", "init", "-q"], { cwd: stand.dir });
    const exposed = async () => (await stand.call("GET", "/config")).body.secretsInGit;
    expect(await exposed()).toBe(false); // there is nothing to commit yet
    await stand.call("PUT", "/config/secrets/X", { value: "v" });
    expect(await exposed()).toBe(true);
    writeFileSync(join(stand.dir, ".gitignore"), "state/\n");
    expect(await exposed()).toBe(false);
  });
});
