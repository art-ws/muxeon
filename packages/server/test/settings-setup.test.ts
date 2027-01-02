// The first run (§26.10, FR-250/FR-251): from nothing to a server somebody can sign in
// to — and no way in for anybody else, before or after.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverConfig, parseLaunchArgs } from "@muxeon/config";
import { ServerHost } from "../src/settings/host";
import { Turns, freePort, until } from "./settings-helpers";

// biome-ignore lint/suspicious/noExplicitAny: answers are looked into, not typed
type Body = any;

const open: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "muxeon-setup-"));
  open.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function firstRun(argv: readonly string[] = ["--init"], dir = folder()) {
  const port = await freePort();
  const codes: string[] = [];
  const log: string[] = [];
  const host = await ServerHost.start({
    ...parseLaunchArgs([...argv, "--panel-port", String(port)]),
    startDir: dir,
    env: () => undefined,
    boot: { makeDriver: new Turns().makeDriver },
    log: (line) => log.push(line),
    onCode: (code) => codes.push(code),
  });
  open.push(() => host.stop());
  const call = async (method: string, path: string, body?: unknown, headers: object = {}) => {
    const reply = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: reply.status, body: (await reply.json().catch(() => ({}))) as Body, reply };
  };
  const admin = { name: "ann", password: "ann-pw" };
  return { dir, host, port, codes, log, call, admin, runtime: join(dir, "muxeon.runtime.json") };
}

describe("where the first run begins (§26.10)", () => {
  test("no config and no --init: the old error, with a hint", () => {
    const dir = folder();
    expect(() => discoverConfig({ startDir: dir })).toThrow(/muxeon --init/);
    expect(discoverConfig({ startDir: dir, init: true }).configDir).toBe(dir);
  });

  test("an empty static file is enough, without a flag", async () => {
    const dir = folder();
    writeFileSync(join(dir, "muxeon.config.json"), "{}");
    const { host, codes } = await firstRun([], dir);
    expect(host.setup).toBeDefined();
    expect(codes).toHaveLength(1);
    expect(codes[0]).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  });

  test("a damaged runtime file stops the start instead of opening the page", async () => {
    const dir = folder();
    writeFileSync(join(dir, "muxeon.config.json"), "{}");
    writeFileSync(join(dir, "muxeon.runtime.json"), '{"users": [');
    expect(firstRun([], dir)).rejects.toThrow(/muxeon\.runtime\.json/);
  });

  test("flags are checked", () => {
    expect(() => parseLaunchArgs(["--init", "--no-runtime-config"])).toThrow(/--init/);
    expect(() => parseLaunchArgs(["--panel-port", "0"])).toThrow(/port/);
    expect(() => parseLaunchArgs(["--panel-port", "many"])).toThrow(/port/);
  });
});

describe("the code (§26.10)", () => {
  test("nothing is told or done without it, and ten misses change it", async () => {
    const { call, codes, admin, runtime } = await firstRun();
    expect((await call("GET", "/setup")).body).toEqual({ setup: true, starting: false });
    expect((await call("GET", "/peers")).status).toBe(503);
    for (let i = 0; i < 9; i += 1) {
      expect((await call("POST", "/setup/code", { code: "AAAA-AAAA-AAAA" })).status).toBe(403);
    }
    expect(codes).toHaveLength(1);
    expect((await call("POST", "/setup/finish", { admin })).status).toBe(403);
    expect(codes).toHaveLength(2);
    expect((await call("POST", "/setup/code", { code: codes[0] })).status).toBe(403);
    const typed = codes[1]?.toLowerCase().replace(/-/g, " ");
    const about = await call("POST", "/setup/code", { code: typed });
    expect(about.status).toBe(200);
    expect(about.body.adapters).toContain("claude");
    expect(existsSync(runtime)).toBe(false);
  });
});

describe("finishing (§26.10)", () => {
  test("the panel opens at the same address, for that administrator only", async () => {
    const { call, codes, admin, runtime, host, dir } = await firstRun();
    const done = await call("POST", "/setup/finish", {
      code: codes[0],
      admin,
      name: "attic",
      agent: { name: "mux-setup-dev", type: "claude", cwd: dir, command: ["true"] },
    });
    expect(done.body).toEqual({ ok: true });
    await host.configured;
    expect(host.setup).toBeUndefined();
    expect(JSON.parse(readFileSync(runtime, "utf8"))).toMatchObject({
      name: "attic",
      agents: [{ name: "mux-setup-dev", tmux: "mux-setup-dev", provision: { command: ["true"] } }],
      users: [{ name: "ann", role: "admin" }],
      topology: { ann: ["mux-setup-dev"] },
    });
    expect(readFileSync(runtime, "utf8")).not.toContain("ann-pw");
    expect(statSync(runtime).mode & 0o777).toBe(0o600);
    expect((await call("GET", "/setup")).body.setup).toBeUndefined();
    expect((await call("POST", "/setup/finish", { code: codes[0], admin })).status).toBe(401);
    const login = await call("POST", "/login", { user: "ann", password: "ann-pw" });
    expect(login.status).toBe(200);
    const cookie = login.reply.headers.get("set-cookie")?.split(";")[0] ?? "";
    const settings = await call("GET", "/config", undefined, { cookie });
    expect(settings.body).toMatchObject({ editable: true, static: {} });
    expect(host.history.list().map((version) => version.by)).toEqual(["ann", undefined]);
    await host.stop();
    // Found again by the runtime file alone, and no first run any more.
    const again = await ServerHost.start({
      runtime: {},
      startDir: dir,
      env: () => undefined,
      boot: { makeDriver: new Turns().makeDriver },
    });
    open.push(() => again.stop());
    expect(again.setup).toBeUndefined();
  });

  test("a mistake is named, nothing is written, the page stays", async () => {
    const { call, codes, admin, runtime, host } = await firstRun();
    const code = codes[0];
    const wrong = await call("POST", "/setup/finish", {
      code,
      admin,
      agent: { name: "dev", type: "nonsense" },
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.problems[0].address).toBe("/agents/dev/type");
    expect((await call("POST", "/setup/finish", { code, admin: { name: "x" } })).status).toBe(400);
    expect(existsSync(runtime)).toBe(false);
    expect(host.setup).toBeDefined();
  });

  test("a start that fails puts everything back and says why", async () => {
    const { call, codes, admin, runtime, host, dir, log } = await firstRun();
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, resolve));
    open.push(() => void taken.close());
    const { port } = taken.address() as { port: number };
    writeFileSync(join(dir, "muxeon.config.json"), JSON.stringify({ server: { port } }));
    expect((await call("POST", "/setup/finish", { code: codes[0], admin })).status).toBe(200);
    await until(() => host.setup?.problem !== undefined);
    await until(() => log.length > 0);
    expect(existsSync(runtime)).toBe(false);
    const state = await call("GET", "/setup");
    expect(state.body).toMatchObject({ setup: true, starting: false });
    expect(state.body.problem).toContain(String(port));
    expect(codes).toHaveLength(1); // the same code goes on working
  });
});
