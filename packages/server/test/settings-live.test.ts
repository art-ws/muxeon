// Settings a running server takes over (§26.7, FR-252): no restart, no turn cut short.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { SettingChange } from "@muxeon/config";
import { LOOPBACK_DIRECT, connectClient } from "./mcp-helpers";
import { STATIC, type Stand, freePort, startStand, until } from "./settings-helpers";

let stand: Stand;
afterEach(async () => {
  await stand?.close();
});

const set = (address: string, value: unknown): SettingChange => ({ op: "set", address, value });
const send = (to: string, text: string) => stand.call("POST", "/send", { to, text, id: text });
// biome-ignore lint/suspicious/noExplicitAny: rows of the panel's answer, read by tests
const peers = async (): Promise<any[]> => (await stand.call("GET", "/peers")).body.peers;
const names = async () => (await peers()).map((peer) => peer.name);

describe("without a restart (FR-252)", () => {
  test("a connection changes while an agent works: its turn ends as if nothing happened", async () => {
    stand = await startStand();
    const before = stand.host.server;
    await stand.login("bob", "bob-pw");
    const bob = stand.cookie;
    expect((await send("ops", "early")).status).not.toBe(200);
    await stand.login();
    stand.turns.blocking = true;
    await send("dev", "first");
    await until(() => stand.turns.running > 0);

    const changes = [set("/topology/bob", ["ops", "dev"]), set("/agents/dev/title", "Lead")];
    const checked = (await stand.call("POST", "/config/check", { changes })).body;
    expect(checked).toMatchObject({ live: true, busy: ["dev"], problems: [] });
    const { revision } = (await stand.call("GET", "/config")).body;
    const reply = await stand.call("POST", "/config/apply", { revision, changes });
    // Over in the very answer, with the agent still at work.
    expect(reply.body).toMatchObject({ status: { phase: "done" }, accessMoves: false });
    expect(stand.host.server).toBe(before);
    expect(before.busy()).toEqual(["dev"]);

    stand.cookie = bob;
    expect(await names()).toEqual(["bob", "dev", "ops"]);
    expect((await peers()).find((peer) => peer.name === "dev").title).toBe("Lead");
    expect((await send("ops", "late")).status).toBe(200);
    await until(() => stand.turns.injected.length === 2);
    stand.turns.blocking = false;
    stand.turns.finish();
    await until(() => before.busy().length === 0);
    await Bun.sleep(50);
    // "first" went in once: nobody repeated it.
    expect(stand.turns.injected.filter((text) => text.includes("first"))).toHaveLength(1);
  });

  test("a removed connection is closed at once, and the tabs are told to read anew", async () => {
    stand = await startStand();
    const frames: string[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${stand.port}/api/ws`, {
      headers: { cookie: stand.cookie },
    } as never);
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data)).type));
    await new Promise((resolve) => socket.addEventListener("open", resolve));
    await stand.apply([{ op: "remove", address: "/topology/ops" }]);
    await until(() => frames.includes("settings"));
    expect(socket.readyState).toBe(WebSocket.OPEN);
    socket.close();
    expect(await names()).toEqual(["ann", "dev"]);
    expect((await send("ops", "no")).status).not.toBe(200);
  });

  test("the running server shows what a started one would", async () => {
    stand = await startStand();
    const live = stand.host.server;
    await stand.apply([
      set("/groups", [{ name: "crew" }, { name: "core", parent: "crew" }]),
      set("/agents/dev/group", "core"),
      set("/agents/dev/color", "#123456"),
      set("/agents/ops/tags", ["night"]),
      set("/agents/ops/wipLimit", 1),
      set("/users/ann/title", "Anna"),
      set("/topology/ann", ["dev", "ops", "crew", "night"]),
      set("/reactions", { items: [{ key: "ok", emoji: "👍" }] }),
    ]);
    expect(stand.host.status).toMatchObject({ phase: "done" });
    expect(stand.host.server).toBe(live);
    const seen = async () => ({
      peers: await peers(),
      session: { ...(await stand.call("GET", "/session")).body, expiresAt: 0 },
      reactions: (await stand.call("GET", "/reactions")).body,
      config: live.config,
      warnings: live.warnings,
    });
    const now = await seen();
    expect(now.session.title).toBe("Anna");
    expect(now.reactions.items).toHaveLength(1);
    expect(now.peers.find((peer) => peer.name === "crew").members).toEqual(["dev"]);

    await stand.apply([set("/server/retain", { count: 5 })]);
    expect(stand.host.server).not.toBe(live);
    const { config, warnings } = stand.host.server;
    const again = { ...(await seen()), config, warnings };
    expect(again).toEqual({
      ...now,
      config: { ...now.config, server: { ...now.config.server, retain: { count: 5 } } },
    });
  });

  test("the limit of waiting messages holds from the next message on", async () => {
    stand = await startStand({ boot: { autoStart: false } });
    await stand.apply([set("/server/wipLimit", 1)]);
    expect((await send("dev", "one")).status).toBe(200);
    expect((await send("dev", "two")).status).not.toBe(200);
    await stand.apply([set("/agents/dev/wipLimit", 2)]);
    expect((await send("dev", "three")).status).toBe(200);
  });

  test.skipIf(!LOOPBACK_DIRECT)("agents keep their connection and get the new rights", async () => {
    const port = await freePort();
    stand = await startStand({
      fixed: {
        server: { ...STATIC.server, port, mcp: true },
        topology: { ...STATIC.topology, dev: ["ops"] },
      },
    });
    const dev: Client = await connectClient(stand.host.server.agentPlane?.url ?? "", "dev");
    const call = async (name: string, args: object = {}) => {
      const reply = await dev.callTool({ name, arguments: args as never });
      return { failed: reply.isError === true, text: JSON.stringify(reply) };
    };
    const plan = { items: [{ kind: "message", text: "x".repeat(50), delay: "1h" }] };
    expect((await call("list_controls", { to: "ops" })).text).not.toContain("shutdown");
    expect((await call("list_reactions")).text).toContain("REACTIONS_DISABLED");
    expect((await call("schedule_self", plan)).failed).toBe(false);
    await stand.apply([
      set("/sessionGrants", { dev: { ops: ["shutdown"] } }),
      set("/commandGrants", { dev: { ops: ["screenshot"] } }),
      set("/reactions", { items: [{ key: "ok", emoji: "👍" }] }),
      set("/schedules/maxText", 10),
      set("/alarms/maxText", 10),
    ]);
    expect(stand.host.status).toMatchObject({ phase: "done" });
    expect((await call("list_controls", { to: "ops" })).text).toContain("shutdown");
    expect((await call("list_commands", { to: "ops" })).text).toContain("screenshot");
    expect((await call("list_reactions")).text).toContain("👍");
    expect((await call("schedule_self", plan)).text).toContain("max 10");
    const alarm = { level: 0.5, text: "x".repeat(50) };
    expect((await call("alarm", alarm)).text).toContain("ALARM_LIMIT");
    await dev.close();
  });
});

describe("when it cannot be done without a restart", () => {
  test("one other setting in the batch, or a secret stored meanwhile", async () => {
    stand = await startStand();
    const title = set("/agents/dev/title", "Lead");
    const live = async (body: object): Promise<boolean> =>
      (await stand.call("POST", "/config/check", body)).body.live;
    expect(await live({ changes: [title] })).toBe(true);
    expect(await live({ changes: [title, set("/server/retain/count", 5)] })).toBe(false);
    expect(await live({ changes: [title], secrets: ["NEW"] })).toBe(false);
    const before = stand.host.server;
    await stand.call("PUT", "/config/secrets/NEW", { value: "v" });
    await stand.apply([title]);
    expect(stand.host.server).not.toBe(before);
    expect((await stand.call("GET", "/config")).body.stale).toBe(false);
  });

  test("the files changed since the page was read: nothing is written", async () => {
    stand = await startStand();
    const loaded = stand.host.read();
    const changes = [set("/agents/dev/title", "Lead")];
    const draft = await stand.host.draft(loaded, changes);
    writeFileSync(stand.runtimeFile, '{"name":"by hand"}');
    expect(stand.host.apply(changes, loaded, draft, "ann", true)).toMatchObject({
      phase: "cancelled",
      reason: expect.stringContaining("changed"),
    });
    expect(stand.runtime()).toEqual({ name: "by hand" });
  });
});

describe("a failure leaves the previous settings (§10.38)", () => {
  const title = (): string | undefined => stand.host.server.config.agents[0]?.title;
  const pending = (): boolean => existsSync(join(stand.dir, "state", "config-pending.json"));

  test("the disk refuses the file", async () => {
    stand = await startStand({ fixed: { runtimeConfig: { file: "locked/r.json" } } });
    mkdirSync(join(stand.dir, "locked"));
    chmodSync(join(stand.dir, "locked"), 0o500);
    await stand.apply([set("/agents/dev/title", "Lead")]);
    chmodSync(join(stand.dir, "locked"), 0o700);
    expect(stand.host.status).toMatchObject({ phase: "cancelled" });
    expect([title(), pending()]).toEqual(["Dev", false]);
  });

  test("the server refuses the settings", async () => {
    stand = await startStand({ own: { name: "old" } });
    stand.host.server.reconfigure = () => {
      throw new Error("no");
    };
    await stand.apply([set("/agents/dev/title", "Lead")]);
    expect(stand.host.status).toMatchObject({ phase: "rolled-back", reason: "no" });
    expect(stand.runtime()).toEqual({ name: "old" });
    expect([title(), pending()]).toEqual(["Dev", false]);
    expect((await stand.call("GET", "/config")).body.stale).toBe(false);
  });
});
