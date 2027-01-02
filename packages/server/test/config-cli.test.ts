import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootstrap } from "../src/bootstrap";
import { runCli } from "../src/cli/cli";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxeon-config-cli-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, value: unknown): void =>
  writeFileSync(join(dir, name), JSON.stringify(value));

async function run(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    cwd: dir,
  });
  return { code, out, err };
}

const STATIC = {
  name: "team",
  agents: [{ name: "dev", type: "claude", tmux: "dev", title: "Dev" }],
  users: [{ name: "ann", auth: { password: "hunter2" } }],
  voice: { tts: { command: ["/bin/say"], env: { KEY: "k-123", REF: { $env: "NOT_SET" } } } },
};
const RUNTIME = { agents: [{ name: "dev", title: "Lead" }], voice: null };

describe("muxeon config (§26.4, FR-241)", () => {
  test("show prints the result of both files without secrets and without needing them", async () => {
    write("muxeon.config.json", STATIC);
    const { code, out } = await run("config", "show");
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("k-123");
    expect(JSON.parse(text)).toEqual({
      ...STATIC,
      users: [{ name: "ann", auth: { password: "[hidden]" } }],
      voice: {
        tts: { command: ["/bin/say"], env: { KEY: "[hidden]", REF: { $env: "NOT_SET" } } },
      },
    });
  });

  test("show --origin names the file of every value and what was removed", async () => {
    write("muxeon.config.json", STATIC);
    write("muxeon.runtime.json", RUNTIME);
    const { out } = await run("config", "show", "--origin");
    expect(out).toContain('/name = "team"  (static)');
    expect(out).toContain('/agents/dev/title = "Lead"  (runtime, overrides the other file)');
    expect(out).toContain("/voice  (removed)");
    expect(out.join("\n")).not.toContain("hunter2");
  });

  test("check says whether the server would start", async () => {
    write("muxeon.config.json", { ...STATIC, voice: undefined });
    expect((await run("config", "check")).out.at(-1)).toBe(
      "ok: 1 agent(s), 1 user(s), 0 channel(s)",
    );
    write("muxeon.runtime.json", { topology: { dev: ["ghost"] } });
    const broken = await run("config", "check");
    expect([broken.code, broken.err[0]]).toEqual([
      1,
      'muxeon: topology references unknown participant "ghost" (at /topology/dev/0)',
    ]);
    expect((await run("config", "check", "--no-runtime-config")).code).toBe(0);
  });

  test("the command line finds the port in either file", async () => {
    write("muxeon.config.json", {});
    write("muxeon.runtime.json", { server: { port: 18555 } });
    expect((await run("agents")).err[0]).toContain("127.0.0.1:18555");
  });
});

test("the server runs on the result of both files (§26.2, FR-239)", async () => {
  write("muxeon.config.json", {
    server: { port: 0 },
    agents: [{ name: "dev", type: "claude", tmux: "mux-layers-none" }],
  });
  write("muxeon.runtime.json", {
    agents: [
      { name: "dev", title: "Lead" },
      { name: "qa", type: "claude", tmux: "mux-layers-qa" },
    ],
    topology: { qa: ["dev"] },
  });
  const server = await bootstrap({
    configFile: join(dir, "muxeon.config.json"),
    probe: async () => false,
    autoStart: false,
    startMcp: false,
  });
  try {
    expect(server.config.agents.map((a) => a.title ?? a.name)).toEqual(["Lead", "qa"]);
    expect(server.layers.runtimeFile).toBe(join(dir, "muxeon.runtime.json"));
  } finally {
    await server.stop();
  }
});
