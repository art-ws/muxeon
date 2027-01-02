// Applying settings without leaving the process (§26.7, FR-245/FR-246, §10.38): at every
// step that can fail, a working server with the previous settings is what remains.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Stand, freePort, startStand, until } from "./settings-helpers";

let stand: Stand;
afterEach(async () => {
  await stand?.close();
});

/** A setting read at a start only — what a running server takes over is in settings-live. */
const replyVia = { op: "set", address: "/agents/dev/replyVia", value: "exchange" } as const;
const send = (to: string, text: string) => stand.call("POST", "/send", { to, text, id: text });
const pendingFile = (): string => join(stand.dir, "state", "config-pending.json");

describe("applying a change (FR-245)", () => {
  test("writes the runtime file, restarts inside the process and keeps the login", async () => {
    stand = await startStand();
    const fixed = readFileSync(join(stand.dir, "muxeon.config.json"), "utf8");
    const before = stand.host.server;
    const reply = await stand.apply([replyVia]);
    expect(reply.status).toBe(202);
    expect(stand.host.status).toMatchObject({ phase: "done", by: "ann", staleSessions: [] });
    expect(stand.host.server).not.toBe(before);
    expect(stand.runtime()).toEqual({ agents: [{ name: "dev", replyVia: "exchange" }] });
    expect(statSync(stand.runtimeFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(stand.dir, "muxeon.config.json"), "utf8")).toBe(fixed);
    expect(stand.host.server.config.agents[0]?.replyVia).toBe("exchange");
    expect((await stand.call("GET", "/peers")).status).toBe(200);
    expect(existsSync(pendingFile())).toBe(false);
  });

  test("waits for a busy agent; meanwhile new messages stay queued and then arrive", async () => {
    stand = await startStand();
    stand.turns.blocking = true;
    await send("dev", "first");
    await until(() => stand.turns.running > 0);
    await stand.apply([replyVia], { leave: true });
    expect(stand.host.status).toMatchObject({ phase: "waiting", waitingFor: ["dev"] });
    await send("ops", "second");
    await Bun.sleep(100);
    expect(stand.turns.injected).toHaveLength(1); // "ops" is idle, and is held back
    expect(existsSync(stand.runtimeFile)).toBe(false); // nothing is written while waiting
    stand.turns.blocking = false;
    stand.turns.finish();
    await stand.settled("done");
    await until(() => stand.turns.injected.length >= 2);
    await Bun.sleep(50);
    expect(stand.turns.injected.map((text) => /first|second/.exec(text)?.[0])).toEqual([
      "first",
      "second",
    ]);
  });

  test("“now” interrupts the turn, and the agent gets the message again (§10.9)", async () => {
    stand = await startStand();
    stand.turns.blocking = true;
    await send("dev", "first");
    await until(() => stand.turns.running > 0);
    await stand.apply([replyVia], { leave: true });
    stand.turns.blocking = false;
    expect((await stand.call("POST", "/config/hurry")).status).toBe(200);
    await stand.settled("done");
    await until(() => stand.turns.injected.length >= 2);
    expect(stand.turns.injected[1]).toContain("first");
  });

  test("a waiting change can be dropped: nothing is written, the queue moves on", async () => {
    stand = await startStand();
    stand.turns.blocking = true;
    await send("dev", "first");
    await until(() => stand.turns.running > 0);
    await stand.apply([replyVia], { leave: true });
    expect((await stand.call("POST", "/config/apply", { changes: [] })).status).toBe(409);
    expect((await stand.call("POST", "/config/cancel")).status).toBe(200);
    await send("ops", "second");
    await until(() => stand.turns.injected.length >= 2);
    expect(existsSync(stand.runtimeFile)).toBe(false);
    stand.turns.finish();
  });

  test("files edited by hand while the change waited are not overwritten", async () => {
    stand = await startStand();
    stand.turns.blocking = true;
    await send("dev", "first");
    await until(() => stand.turns.running > 0);
    await stand.apply([replyVia], { leave: true });
    writeFileSync(stand.runtimeFile, '{"name":"by hand"}');
    stand.turns.finish();
    expect(await stand.settled("cancelled")).toMatchObject({
      reason: expect.stringContaining("changed while"),
    });
    expect(stand.runtime()).toEqual({ name: "by hand" });
  });
});

describe("a change that does not work is undone (FR-246, §10.38)", () => {
  test("the new settings do not start: previous file, previous server, the reason", async () => {
    stand = await startStand({ own: { name: "old" } });
    const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("x") });
    const port = taken.port;
    await stand.apply([
      // The first panel starts, the second finds its port taken — and the first must
      // not keep the old address busy for the way back.
      {
        op: "set",
        address: "/channels/web",
        value: { name: "web", type: "webchat", port, auth: { mode: "users" } },
      },
    ]);
    taken.stop(true);
    expect(stand.host.status).toMatchObject({ phase: "rolled-back" });
    expect(stand.host.status?.reason).toMatch(/in use|EADDRINUSE|listen/i);
    expect(stand.runtime()).toEqual({ name: "old" });
    expect((await stand.call("GET", "/config")).status).toBe(200);
    expect(existsSync(pendingFile())).toBe(false);
    const rejected = JSON.parse(
      readFileSync(join(stand.dir, "state", "config-rejected.json"), "utf8"),
    );
    expect(rejected.channels[0].port).toBe(port as number);
    expect((await stand.call("GET", "/config/history")).body.versions).toEqual([]);
  });

  test("the disk refuses the file: the server never stopped", async () => {
    stand = await startStand({ fixed: { runtimeConfig: { file: "locked/r.json" } } });
    mkdirSync(join(stand.dir, "locked"));
    chmodSync(join(stand.dir, "locked"), 0o500);
    const before = stand.host.server;
    await stand.apply([replyVia]);
    chmodSync(join(stand.dir, "locked"), 0o700);
    expect(stand.host.status).toMatchObject({ phase: "cancelled" });
    expect(stand.host.server).toBe(before);
  });

  test("the process died halfway: the next start takes the change back", async () => {
    stand = await startStand({ own: { name: "old" } });
    await stand.host.stop();
    mkdirSync(join(stand.dir, "state"), { recursive: true });
    writeFileSync(
      pendingFile(),
      JSON.stringify({ runtimeFile: stand.runtimeFile, runtime: '{"name":"old"}' }),
    );
    writeFileSync(stand.runtimeFile, '{"name":"half-applied"}');
    const again = await startStand({ dir: stand.dir });
    expect(again.host.server.config.name).toBe("old");
    expect(again.log.join()).toContain("was not completed");
    expect(existsSync(pendingFile())).toBe(false);
    stand = again;
  });
});

describe("keeping a way in (FR-246)", () => {
  test("another panel address is kept only when somebody confirms it there", async () => {
    stand = await startStand();
    const moved = await freePort();
    const change = { op: "set", address: "/channels/webchat/port", value: moved } as const;
    const reply = await stand.apply([change]);
    expect(reply.body.accessMoves).toBe(true);
    expect(stand.host.status).toMatchObject({ phase: "confirming" });
    expect((await stand.call("GET", "/config/history", undefined, moved)).body.versions).toEqual(
      [],
    );
    expect((await stand.call("POST", "/config/confirm", undefined, moved)).status).toBe(200);
    expect(stand.host.status).toMatchObject({ phase: "done" });
    expect(
      (await stand.call("GET", "/config/history", undefined, moved)).body.versions,
    ).toHaveLength(2);
  });

  test("unconfirmed, the old address comes back", async () => {
    stand = await startStand({ confirmMs: 100 });
    const moved = await freePort();
    await stand.apply([{ op: "set", address: "/channels/webchat/port", value: moved }]);
    await stand.settled("rolled-back");
    expect((await stand.call("GET", "/config")).status).toBe(200);
    expect(existsSync(stand.runtimeFile)).toBe(false);
  });

  test("a new password ends the old sessions and is stored as a hash", async () => {
    stand = await startStand();
    await stand.apply([{ op: "set", address: "/users/ann/auth", value: { password: "new-pw" } }]);
    expect(stand.host.status).toMatchObject({ phase: "confirming" });
    expect(readFileSync(stand.runtimeFile, "utf8")).not.toContain("new-pw");
    expect((await stand.call("GET", "/config")).status).toBe(401);
    expect(await stand.login("ann", "ann-pw")).toBe(401);
    expect(await stand.login("ann", "new-pw")).toBe(200);
    expect((await stand.call("POST", "/config/confirm")).status).toBe(200);
    // Somebody else's password needs no confirmation from me.
    await stand.apply([{ op: "set", address: "/users/bob/auth", value: { password: "b2" } }]);
    expect(stand.host.status).toMatchObject({ phase: "done" });
  });
});
