// A running server with a settings host, for settings-*.test.ts (§26.6/§26.7).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigPriority, SettingChange, Tree } from "@muxeon/config";
import type { SessionDriver } from "@muxeon/orchestrator";
import { type ApplyStatus, type HostOptions, ServerHost } from "../src/settings/host";

/** A port nobody listens on right now. */
export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export const STATIC = {
  server: { mcp: false, cadence: { outputPollMs: 5, downProbeMs: 20 } },
  agents: [
    { name: "dev", type: "claude", tmux: "mux-set-dev", title: "Dev" },
    { name: "ops", type: "claude", tmux: "mux-set-ops" },
  ],
  users: [
    { name: "ann", role: "admin", auth: { password: "ann-pw" }, channels: { webchat: true } },
    { name: "bob", auth: { password: "bob-pw" }, channels: { webchat: true } },
  ],
  topology: { ann: ["dev", "ops"], bob: ["dev"] },
};

/** Waits for something to become true; a test that hangs says so in five seconds. */
export async function until(condition: () => boolean): Promise<void> {
  const limit = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > limit) throw new Error(`still not: ${condition}`);
    await Bun.sleep(5);
  }
}

/** Agents whose turns end when the test says so. */
export class Turns {
  readonly injected: string[] = [];
  readonly #open: (() => void)[] = [];
  /** false ⇒ every turn ends at once. */
  blocking = false;

  readonly makeDriver = (): SessionDriver => ({
    inject: async (text) => {
      this.injected.push(text);
    },
    awaitTurn: (_, signal) =>
      this.blocking
        ? new Promise<void>((resolve) => {
            this.#open.push(resolve);
            signal?.addEventListener("abort", () => resolve(), { once: true });
          })
        : Promise.resolve(),
  });

  /** Turns that can be finished now; an agent is busy a little earlier than that. */
  get running(): number {
    return this.#open.length;
  }

  finish(): void {
    for (const resolve of this.#open.splice(0)) resolve();
  }
}

export interface Stand {
  readonly dir: string;
  readonly host: ServerHost;
  readonly turns: Turns;
  readonly port: number;
  readonly log: string[];
  readonly runtimeFile: string;
  cookie: string;
  call(method: string, path: string, body?: unknown, port?: number): Promise<Reply>;
  login(user?: string, password?: string, port?: number): Promise<number>;
  /** Applies and waits for the end of it. */
  apply(changes: SettingChange[], more?: object): Promise<Reply>;
  settled(...phases: ApplyStatus["phase"][]): Promise<ApplyStatus>;
  runtime(): Tree;
  close(): Promise<void>;
}

export interface Reply {
  readonly status: number;
  // biome-ignore lint/suspicious/noExplicitAny: an answer of unknown shape, read by tests
  readonly body: any;
}

export async function startStand(
  options: {
    readonly fixed?: object;
    readonly cadence?: object;
    /** What the runtime file holds at start. */
    readonly own?: object;
    readonly priority?: ConfigPriority;
    readonly dir?: string;
  } & Omit<Partial<HostOptions>, "runtime"> = {},
): Promise<Stand> {
  const { fixed, cadence, own, priority, dir: given, ...rest } = options;
  const dir = given ?? mkdtempSync(join(tmpdir(), "muxeon-settings-"));
  const configFile = join(dir, "muxeon.config.json");
  const port =
    given === undefined
      ? await freePort()
      : JSON.parse(readFileSync(configFile, "utf8")).channels[0].port;
  const config = {
    ...STATIC,
    server: {
      ...STATIC.server,
      cadence: { ...STATIC.server.cadence, ...cadence },
      port: await freePort(),
    },
    channels: [{ type: "webchat", port, auth: { mode: "users" } }],
    ...(priority !== undefined ? { runtimeConfig: { priority } } : {}),
    ...fixed,
  };
  if (given === undefined) writeFileSync(configFile, JSON.stringify(config));
  const runtimeFile = join(dir, "muxeon.runtime.json");
  if (own !== undefined) writeFileSync(runtimeFile, JSON.stringify(own));
  const turns = new Turns();
  const log: string[] = [];
  const host = await ServerHost.start({
    configFile,
    runtime: {},
    env: (name) => (name === "FROM_ENV" ? "env-value" : undefined),
    log: (line) => log.push(line),
    pollMs: 10,
    ...rest,
    boot: {
      probe: async () => true,
      makeDriver: turns.makeDriver,
      startRoutines: false,
      startRetention: false,
      startLivenessProbe: false,
      ...rest.boot,
    },
  });
  const stand: Stand = {
    dir,
    host,
    turns,
    port,
    log,
    runtimeFile,
    cookie: "",
    call: async (method, path, body, at = port) => {
      const reply = await fetch(`http://127.0.0.1:${at}/api${path}`, {
        method,
        headers: { cookie: stand.cookie, "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await reply.text();
      return { status: reply.status, body: text === "" ? undefined : JSON.parse(text) };
    },
    login: async (user = "ann", password = "ann-pw", at = port) => {
      const reply = await fetch(`http://127.0.0.1:${at}/api/login`, {
        method: "POST",
        body: JSON.stringify({ user, password }),
      });
      stand.cookie = (reply.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      return reply.status;
    },
    apply: async (changes, more = {}) => {
      const { revision } = (await stand.call("GET", "/config")).body;
      const reply = await stand.call("POST", "/config/apply", { revision, changes, ...more });
      if (reply.status === 202 && !("leave" in more)) {
        await stand.settled("done", "rolled-back", "cancelled", "confirming");
      }
      return reply;
    },
    settled: async (...phases) => {
      const until = Date.now() + 20_000;
      while (Date.now() < until) {
        const status = host.status;
        if (status !== undefined && phases.includes(status.phase)) return status;
        await Bun.sleep(10);
      }
      throw new Error(`still ${JSON.stringify(host.status)}`);
    },
    runtime: () => JSON.parse(readFileSync(runtimeFile, "utf8")),
    close: async () => {
      await host.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  await stand.login();
  return stand;
}
