// The voice mode through a booted server (§24, FR-218…FR-227): a dictated message reaches
// the agent with its line, the answer is read by the configured command, and the audio
// lives exactly as long as the message it belongs to.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Adapter, AdapterRegistry, makeDefaultRender } from "@muxeon/adapters";
import { bootstrap } from "../src/bootstrap";

const PANEL_PORT = 19100 + Math.floor(Math.random() * 800);
const api = (path: string): string => `http://127.0.0.1:${PANEL_PORT}${path}`;

let dir: string;
let injected: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "muxeon-voice-e2e-"));
  injected = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function boot(script: string, configured?: string) {
  const command = join(dir, "tts");
  writeFileSync(
    command,
    `#!/bin/sh\nfor a; do [ "$p" = --out ] && OUT=$a; p=$a; done\n${script}\n`,
    { mode: 0o755 },
  );
  const configFile = join(dir, "muxeon.config.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      // the sweep treats everything older than 1ms as prunable — only references protect
      server: { port: 0, mcp: false, queueDir: "./queue", retain: { age: "1ms", count: 1 } },
      agents: [
        { name: "writer", type: "dummy", tmux: "writer-s" },
        { name: "editor", type: "dummy", tmux: "editor-s" },
      ],
      topology: { writer: ["alex"], editor: ["alex"], alex: ["writer", "editor"] },
      users: [{ name: "alex", auth: { password: "hunter2" }, channels: { webchat: true } }],
      channels: [{ type: "webchat", port: PANEL_PORT, auth: { mode: "users" } }],
      voice: { tts: { command: [configured ?? command], timeout: "20s" } },
    }),
  );
  const adapter: Adapter = {
    type: "dummy",
    render: (message) => makeDefaultRender()(message),
    detect: { readyPrompt: /READY>\s*$/ },
    slashCommand: (name) => `/${name}`,
  };
  return bootstrap({
    configFile,
    env: () => undefined,
    registry: new AdapterRegistry([adapter]),
    probe: async () => true,
    makeDriver: () => ({
      inject: async (text: string) => void injected.push(text),
      awaitTurn: async () => undefined,
    }),
    startRoutines: false,
    startRetention: false,
  });
}

type Server = Awaited<ReturnType<typeof boot>>;

async function panel() {
  const login = await fetch(api("/api/login"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user: "alex", password: "hunter2" }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return (path: string, body?: unknown): Promise<Response> =>
    fetch(api(path), {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", cookie },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
}

const reply = (server: Server, id: string, from = "writer") =>
  server.router.route({
    id,
    from,
    to: "alex",
    kind: "message",
    ts: Date.now(),
    payload: "Всё **работает**.",
    replyTo: "m1",
  });

interface Page {
  records: { id: string }[];
  speech: Record<string, { state: string; blob?: string; reason?: string }>;
}

async function until<T>(read: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(20)) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error("timeout");
}

describe("voice mode through the server (§24)", () => {
  test("dictated in, read aloud out, and the audio dies with the message", async () => {
    const server = await boot('{ printf "audio:"; cat; } > "$OUT"');
    try {
      const request = await panel();
      const send = { to: "writer", text: "проверь", id: "m1", voice: { lang: "ru" } };
      expect((await request("/api/send", send)).status).toBe(200);
      await until(async () => injected[0]);
      expect(injected[0]).toContain("[voice mode: the user DICTATED this message");

      expect((await reply(server, "a1")).ok).toBe(true);
      const speech = await until(async () => {
        const page = (await (await request("/api/history/writer")).json()) as Page;
        return page.speech.a1?.state === "ready" ? page.speech.a1 : undefined;
      });
      const blob = `/api/blobs/${speech.blob}`;
      expect(await (await request(blob)).text()).toBe("audio:Всё работает.");

      await Bun.sleep(5);
      await server.retention.sweep();
      expect((await request(blob)).status).toBe(200); // the sidecar is a reference (§5.4)
      await request("/api/history/writer/clear", {});
      await server.retention.sweep();
      expect((await request(blob)).status).toBe(404);
    } finally {
      await server.stop();
    }
  });

  test("the command is told who answered, asked for by speech or by the button", async () => {
    const server = await boot('printf %s "$MUXEON_AGENT_NAME" > "$OUT"');
    try {
      const request = await panel();
      const heard = (peer: string, id: string): Promise<string> =>
        until(async () => {
          const page = (await (await request(`/api/history/${peer}`)).json()) as Page;
          const blob = page.speech[id]?.blob;
          return blob && (await (await request(`/api/blobs/${blob}`)).text());
        });
      await request("/api/send", { to: "writer", text: "x", id: "m1", voice: { lang: "ru" } });
      await reply(server, "a1");
      expect(await heard("writer", "a1")).toBe("writer");

      await reply(server, "a2", "editor"); // not an answer to speech — silent until asked
      await until(async () => {
        const path = "/api/history/editor/messages/a2/speech";
        return (await request(path, { lang: "ru" })).ok || undefined;
      });
      expect(await heard("editor", "a2")).toBe("editor");
    } finally {
      await server.stop();
    }
  });

  test("a broken command costs the voice, never the text (§10.36)", async () => {
    const server = await boot("echo nope >&2; exit 1");
    try {
      const request = await panel();
      await request("/api/send", { to: "writer", text: "x", id: "m1", voice: { lang: "ru" } });
      await reply(server, "a1");
      const page = await until(async () => {
        const now = (await (await request("/api/history/writer")).json()) as Page;
        return now.speech.a1?.state === "failed" ? now : undefined;
      });
      expect(page.records.map((record) => record.id)).toEqual(["m1", "a1"]);
      expect(page.speech.a1).toEqual({ state: "failed", reason: "COMMAND" });
    } finally {
      await server.stop();
    }
  });

  test("a stop does not wait for a running synthesis", async () => {
    const server = await boot("sleep 30");
    const request = await panel();
    await request("/api/send", { to: "writer", text: "x", id: "m1", voice: { lang: "ru" } });
    await reply(server, "a1");
    await until(async () => {
      const now = (await (await request("/api/history/writer")).json()) as Page;
      return now.speech.a1?.state === "pending" ? true : undefined;
    });
    const started = Date.now();
    await server.stop();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(readdirSync(join(dir, "webchat", "history", "alex"))).not.toContain(
      "writer.speech.json",
    );
  });

  test("a command that cannot run refuses to boot (§24.8)", async () => {
    await expect(boot("", "/nowhere/tts")).rejects.toThrow('"/nowhere/tts" cannot be run');
  });
});
