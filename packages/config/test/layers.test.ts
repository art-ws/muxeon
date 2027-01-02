import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverConfig, parseLaunchArgs } from "../src/discover";
import { layersSummary, readLayers } from "../src/layers";
import { loadConfigFile } from "../src/load";
import { originOf } from "../src/merge";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxeon-layers-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, value: unknown): string => {
  const file = join(dir, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};
const AGENT = { name: "dev", type: "claude", tmux: "dev" };

describe("two settings files (§26.2, FR-239)", () => {
  test("both are read at every load and resolved into one", () => {
    const file = write("muxeon.config.json", { server: { port: 9 }, agents: [AGENT] });
    write("muxeon.runtime.json", { agents: [{ name: "dev", title: "Lead" }] });
    expect(loadConfigFile(file).config.agents[0]?.title).toBe("Lead");
    write("muxeon.runtime.json", { agents: [{ name: "dev", title: "Boss" }] });
    write("muxeon.config.json", { server: { port: 10 }, agents: [AGENT] });
    const { config } = loadConfigFile(file);
    expect([config.agents[0]?.title, config.server.port]).toEqual(["Boss", 10]);
  });

  test("an empty pair of files is a working configuration", () => {
    const file = write("muxeon.config.json", {});
    const { config, warnings } = loadConfigFile(file);
    expect(config).toMatchObject({
      server: { port: 8080 },
      agents: [],
      topology: {},
      channels: [],
    });
    expect(warnings).toEqual([]);
  });

  test("the static file chooses the runtime path and the priority; the command line wins", () => {
    const file = write("muxeon.config.json", {
      name: "static",
      runtimeConfig: { file: "sub/live.json", priority: "static" },
    });
    mkdirSync(join(dir, "sub"));
    write("sub/live.json", { name: "runtime", alarms: { enabled: false } });
    const own = loadConfigFile(file);
    expect([own.config.name, own.config.alarms?.enabled]).toEqual(["static", false]);
    expect(loadConfigFile(file, { runtime: { priority: "runtime" } }).config.name).toBe("runtime");
    write("other.json", { name: "other" });
    const other = { file: join(dir, "other.json"), priority: "runtime" } as const;
    expect(loadConfigFile(file, { runtime: other }).config.name).toBe("other");
  });

  test("--no-runtime-config ignores even a broken runtime file", () => {
    const file = write("muxeon.config.json", { name: "static" });
    write("muxeon.runtime.json", "{broken");
    expect(() => loadConfigFile(file)).toThrow(/muxeon\.runtime\.json is not valid JSON/);
    expect(loadConfigFile(file, { runtime: { enabled: false } }).config.name).toBe("static");
  });

  test("the runtime file holds neither $ref nor its own priority, and is not the static one", () => {
    const file = write("muxeon.config.json", {});
    write("muxeon.runtime.json", { runtimeConfig: { priority: "runtime" } });
    expect(() => loadConfigFile(file)).toThrow(/cannot set its own priority/);
    write("muxeon.runtime.json", { agents: [{ $ref: "./a.json" }] });
    expect(() => loadConfigFile(file)).toThrow(/\$ref is not supported.*\/agents\/0/);
    expect(() => loadConfigFile(file, { runtime: { file } })).toThrow(/must not be the static/);
  });

  test("$env of either layer resolves, and only the result is validated", () => {
    const file = write("muxeon.config.json", { agents: [AGENT] });
    write("muxeon.runtime.json", {
      channels: [{ type: "telegram", bindOperator: "op", token: { $env: "TG" } }],
      topology: { dev: ["op"] },
    });
    const load = loadConfigFile(file, { env: (name) => (name === "TG" ? "s3cret" : undefined) });
    expect(load.config.channels[0]?.token).toBe("s3cret");
    expect(load.secretPaths).toEqual(["/channels/0/token"]);
    // A reference that reaches nobody is an error of the whole, whichever file wrote it.
    write("muxeon.runtime.json", { topology: { dev: ["ghost"] } });
    expect(() => loadConfigFile(file)).toThrow(/unknown participant "ghost"/);
  });

  test("origins name the file, and the summary counts them", () => {
    const file = write("muxeon.config.json", { name: "a", agents: [AGENT] });
    write("muxeon.runtime.json", { name: "b", agents: [{ name: "dev", color: "#fff" }] });
    const at = { configFile: file, configDir: dir };
    const layers = readLayers(at);
    expect(originOf(layers, "/name")).toEqual({ layer: "runtime", covered: "a" });
    expect(originOf(layers, "/agents/dev/tmux")).toEqual({ layer: "static" });
    expect(originOf(layers, "/server/port")).toBeUndefined();
    expect(layersSummary(layers)).toBe(
      "settings from muxeon.runtime.json: 2 value(s), 1 overriding the static file, 0 removal(s)",
    );
    const flipped = readLayers(at, { priority: "static" });
    expect(originOf(flipped, "/name")).toEqual({ layer: "static", covered: "b" });
  });

  test("an unknown field is reported, not swallowed", () => {
    const file = write("muxeon.config.json", { agents: [{ ...AGENT, tittle: "x" }], nmae: "y" });
    expect([...loadConfigFile(file).warnings].sort()).toEqual([
      "unknown setting /agents/dev/tittle — ignored",
      "unknown setting /nmae — ignored",
    ]);
  });

  test("a __proto__ key stays out of the tree", () => {
    const file = write("muxeon.config.json", '{"alarms":{}}');
    write("muxeon.runtime.json", '{"alarms":{"__proto__":{"enabled":false}}}');
    expect(loadConfigFile(file).config.alarms?.enabled).toBeUndefined();
  });
});

describe("finding an instance configured in the panel (§26.10)", () => {
  test("the runtime file alone marks the directory", () => {
    write("muxeon.runtime.json", { name: "panel" });
    const location = discoverConfig({ startDir: dir });
    expect(location.configFile).toBe(join(dir, "muxeon.config.json"));
    expect(loadConfigFile(location.configFile).config.name).toBe("panel");
  });
});

describe("launcher switches (§26.2)", () => {
  test("values of the switches are never taken for the config path", () => {
    expect(parseLaunchArgs(["--runtime-config", "/r.json", "/c.json"])).toEqual({
      configFile: "/c.json",
      runtime: { file: "/r.json" },
    });
    expect(parseLaunchArgs(["--config-priority=static", "--no-runtime-config"])).toEqual({
      runtime: { priority: "static", enabled: false },
    });
  });

  test("an unknown priority is refused", () => {
    expect(() => parseLaunchArgs(["--config-priority", "both"])).toThrow(/runtime, static/);
  });
});
