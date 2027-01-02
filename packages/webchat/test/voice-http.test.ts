// The voice mode over the real connector (§24, FR-218/FR-225/FR-227): what a dictated
// message becomes, when an answer is read aloud, and who may hear it. The synthesis is
// a controllable fake; the command behind it has its own tests in the server package.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Signal } from "@muxeon/core";
import { SESSION_COOKIE, WebchatConnector, type WebchatEvent } from "../src/connector";
import { HistoryStore } from "../src/history";
import { SpeechError, SpeechHub } from "../src/speech";
import { VOICE_ENGINE, VOICE_MODELS, voiceAssetsFor } from "../src/voice-assets";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "muxeon-voice-http-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const ports = {
  listPeers: () => ["writer", "bob", "everyone"],
  peerStatus: () => "idle" as const,
  peerType: (name: string) =>
    name === "writer"
      ? ("agent" as const)
      : name === "bob"
        ? ("user" as const)
        : ("group" as const),
  queueDepth: async () => 0,
  messagePhase: async () => undefined,
};

interface Spoken {
  text: string;
  lang: string;
  agent: string;
}

async function harness(options: { voice?: boolean; hold?: boolean } = {}) {
  const spoken: Spoken[] = [];
  const blobs = new Map<string, Uint8Array>();
  const events: WebchatEvent[] = [];
  const routed: Signal[] = [];
  const gate: { release: () => void; fail?: Error } = { release: () => undefined };
  const histories = {
    alex: new HistoryStore({ dir: join(root, "history", "alex"), operator: "alex" }),
    eve: new HistoryStore({ dir: join(root, "history", "eve"), operator: "eve" }),
  };
  mkdirSync(join(root, "history", "alex"), { recursive: true });
  mkdirSync(join(root, "history", "eve"), { recursive: true });
  const makeHub = (): SpeechHub =>
    new SpeechHub({
      synthesize: async (text, lang, agent) => {
        spoken.push({ text, lang, agent });
        if (options.hold === true) {
          await new Promise<void>((done) => {
            gate.release = done;
          });
        }
        if (gate.fail !== undefined) throw gate.fail;
        return new TextEncoder().encode(`audio:${text}`);
      },
      format: "m4a",
      mime: "audio/mp4",
      maxChars: 60,
      store: async (bytes, hint) => {
        const id = `blob-${blobs.size + 1}.${hint.name.split(".").at(-1)}`;
        blobs.set(id, bytes);
        return id;
      },
    });
  const speech = makeHub();
  const connector = new WebchatConnector({
    port: 0,
    users: (["alex", "eve"] as const).map((name) => ({
      name,
      role: "user" as const,
      password: "hunter2",
      history: histories[name],
      ports,
    })),
    blobs: {
      write: async () => "unused",
      read: async (id) => {
        const bytes = blobs.get(id);
        if (bytes === undefined) throw new Error("no such blob");
        return bytes;
      },
    },
    ...(options.voice === false
      ? {}
      : { voice: { speech, assetsDir: join(root, "voice"), vocabulary: ["Muxeon"] } }),
  });
  await connector.start(async (message) => void routed.push(message));
  const base = `http://127.0.0.1:${connector.port}`;
  const login = async (user: string): Promise<string> => {
    const response = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user, password: "hunter2" }),
    });
    return /muxeon_webchat=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1] ?? "";
  };
  const tokens = { alex: await login("alex"), eve: await login("eve") };
  const socket = new WebSocket(`${base.replace("http", "ws")}/api/ws`, {
    headers: { cookie: `${SESSION_COOKIE}=${tokens.alex}` },
  } as never);
  socket.addEventListener("message", (e) => events.push(JSON.parse(String(e.data))));
  await new Promise((done) => socket.addEventListener("open", done));
  const request = (path: string, body?: unknown, user: "alex" | "eve" = "alex") =>
    fetch(`${base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE}=${tokens[user]}`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  /** Everything that was going to be read has been: the trigger runs off the delivery. */
  const quiet = async (): Promise<void> => {
    await Bun.sleep(20);
    await speech.idle();
  };
  /** What the user's pseudo-session egress does (§17.5): append, then push. */
  const deliver = async (record: Signal): Promise<void> => {
    const user = record.to as "alex" | "eve";
    if (await histories[user].append(record)) connector.pushTo(user, record);
  };
  return {
    connector,
    spoken,
    events,
    routed,
    gate,
    histories,
    speech,
    makeHub,
    blobs,
    request,
    deliver,
    quiet,
    close: async () => {
      socket.close();
      await connector.stop();
    },
  };
}

const say = (id: string, overrides: Record<string, unknown> = {}) => ({
  to: "writer",
  text: "проверь стенд",
  id,
  voice: { lang: "ru" },
  ...overrides,
});

const answer = (id: string, overrides: Partial<Signal> = {}): Signal => ({
  id,
  from: "writer",
  to: "alex",
  kind: "message",
  ts: Date.now(),
  payload: "Стенд **работает**.",
  ...overrides,
});

const speechEvents = (events: readonly WebchatEvent[]) =>
  events.flatMap((event) => (event.type === "speech" ? [event] : []));

describe("a dictated message (§24.5, FR-218)", () => {
  test("travels as ordinary text with the voice mark", async () => {
    const h = await harness();
    try {
      expect((await h.request("/api/send", say("m1"))).status).toBe(200);
      expect(h.routed[0]).toMatchObject({
        kind: "message",
        payload: "проверь стенд",
        voice: { lang: "ru" },
      });
      expect(h.spoken).toEqual([]); // the user's own words are never read back
    } finally {
      await h.close();
    }
  });

  test("is refused where nobody could honour it", async () => {
    const h = await harness();
    try {
      for (const body of [
        say("a", { voice: { lang: "--out" } }),
        say("b", { voice: "ru" }),
        say("c", { voice: null }),
        say("d", { voice: {} }),
        say("e", { raw: true }),
        say("f", { to: "bob" }),
        say("g", { to: "everyone" }),
        say("h", { to: "stranger" }),
        say("i", { text: "" }),
      ]) {
        expect((await h.request("/api/send", body)).status).toBe(400);
      }
      expect(h.routed).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("the answer is read aloud (§24.6.3, FR-225)", () => {
  test("text first, then pending, then the audio — and it survives in the history", async () => {
    const h = await harness();
    try {
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.quiet();
      await Bun.sleep(20);
      expect(h.spoken).toEqual([{ text: "Стенд работает.", lang: "ru", agent: "writer" }]);
      const order = h.events.flatMap((event) =>
        event.type === "message" && event.record.id === "a1"
          ? ["text"]
          : event.type === "speech"
            ? [event.speech.state]
            : [],
      );
      expect(order).toEqual(["text", "pending", "ready"]);

      const page = (await (await h.request("/api/history/writer")).json()) as {
        records: Signal[];
        speech: Record<string, { state: string; blob: string; mime: string }>;
      };
      expect(page.speech.a1).toEqual({ state: "ready", blob: "blob-1.m4a", mime: "audio/mp4" });
      expect(page.records.find((record) => record.id === "a1")).not.toHaveProperty("speech");

      const audio = await h.request("/api/blobs/blob-1.m4a");
      expect(audio.headers.get("content-type")).toBe("audio/mp4");
      expect(await audio.text()).toBe("audio:Стенд работает.");
    } finally {
      await h.close();
    }
  });

  test("only an answer to a dictated message of the same pair speaks by itself", async () => {
    const h = await harness();
    try {
      await h.request("/api/send", say("typed", { voice: undefined }));
      await h.request("/api/send", say("dictated"));
      await h.deliver(answer("a1", { replyTo: "typed" }));
      await h.deliver(answer("a2"));
      await h.deliver(answer("a3", { from: "bob", replyTo: "dictated" })); // another pair
      await h.deliver(answer("a4", { replyTo: "no-such" }));
      await Bun.sleep(30);
      expect(h.spoken).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("a redelivered answer is not read twice (§10.9)", async () => {
    const h = await harness();
    try {
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.quiet();
      expect(h.spoken).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  test("a hanging synthesis holds back neither this text nor the next one (§10.36)", async () => {
    const h = await harness({ hold: true });
    try {
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.deliver(answer("a2", { replyTo: "m1" }));
      await Bun.sleep(30);
      const texts = h.events.flatMap((e) => (e.type === "message" ? [e.record.id] : []));
      expect(texts).toEqual(["m1", "a1", "a2"]);
      expect(h.spoken).toHaveLength(1); // one at a time, in order
      h.gate.release();
      await Bun.sleep(20);
      expect(h.spoken).toHaveLength(2);
      h.gate.release();
      await h.quiet();
    } finally {
      await h.close();
    }
  });

  test("a failure is a visible state with a short reason; asking again retries", async () => {
    const h = await harness();
    try {
      h.gate.fail = new SpeechError("TIMEOUT", "/opt/secret/path timed out");
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.quiet();
      const page = await (await h.request("/api/history/writer")).text();
      expect(JSON.parse(page).speech.a1).toEqual({ state: "failed", reason: "TIMEOUT" });
      expect(page).not.toContain("/opt/secret"); // §8.7

      h.gate.fail = undefined as never;
      const retry = await h.request("/api/history/writer/messages/a1/speech", { lang: "ru" });
      expect(await retry.json()).toEqual({ speech: { state: "pending" } });
      await h.quiet();
      expect(h.spoken).toHaveLength(2);
    } finally {
      await h.close();
    }
  });

  test("code only ⇒ skipped; a long answer ⇒ its beginning, marked", async () => {
    const h = await harness();
    try {
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("code", { replyTo: "m1", payload: "```\nls\n```" }));
      const long = `${"Короткое предложение. ".repeat(10)}`;
      await h.deliver(answer("long", { replyTo: "m1", payload: { text: long, blobs: [] } }));
      await h.quiet();
      const { speech } = (await (await h.request("/api/history/writer")).json()) as never as {
        speech: Record<string, unknown>;
      };
      expect(speech.code).toEqual({ state: "skipped" });
      expect(speech.long).toMatchObject({ state: "ready", truncated: true });
      expect(h.spoken).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});

describe("on request (§24.6.3)", () => {
  const ask = (h: Awaited<ReturnType<typeof harness>>, id: string, user?: "alex" | "eve") =>
    h.request(`/api/history/writer/messages/${id}/speech`, { lang: "ru" }, user);

  test("any agent message, once however often it is asked for", async () => {
    const h = await harness({ hold: true });
    try {
      await h.deliver(answer("a1"));
      expect(await (await ask(h, "a1")).json()).toEqual({ speech: { state: "pending" } });
      expect(await (await ask(h, "a1")).json()).toEqual({ speech: { state: "pending" } });
      await Bun.sleep(10);
      h.gate.release();
      await h.quiet();
      expect(await (await ask(h, "a1")).json()).toMatchObject({ speech: { state: "ready" } });
      expect(h.spoken).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  test("not the user's own words, not a person's, not another user's chat (§10.22)", async () => {
    const h = await harness();
    try {
      await h.request("/api/send", say("m1"));
      await h.deliver(answer("a1", { replyTo: "m1" }));
      await h.deliver(answer("b1", { from: "bob" }));
      await h.quiet();
      expect((await ask(h, "m1")).status).toBe(404);
      expect((await ask(h, "b1")).status).toBe(404);
      expect((await h.request("/api/history/bob/messages/b1/speech", { lang: "ru" })).status).toBe(
        404,
      );
      expect((await ask(h, "a1", "eve")).status).toBe(404);
      const eve = (await (await h.request("/api/history/writer", undefined, "eve")).json()) as {
        speech: object;
      };
      expect(eve.speech).toEqual({});
      expect(
        (await h.request("/api/history/writer/messages/a1/speech", { lang: "-x" })).status,
      ).toBe(400);
      expect(h.spoken).toHaveLength(1);
    } finally {
      await h.close();
    }
  });
});

describe("the sidecar (§24.6.3)", () => {
  test("outlives a restart, leaves with the history, and names its blobs for the GC", async () => {
    const h = await harness();
    try {
      await h.deliver(answer("a1"));
      await h.request("/api/history/writer/messages/a1/speech", { lang: "ru" });
      await h.quiet();
      const history = h.histories.alex;
      const [file] = await h.speech.listFiles(history);
      expect(readFileSync(file as string, "utf8")).toContain("blob-1.m4a");
      const restarted = h.makeHub();
      expect(await restarted.map("alex", history, await history.all("writer"))).toMatchObject({
        a1: { state: "ready" },
      });

      await h.request("/api/history/writer/clear", {});
      expect(existsSync(file as string)).toBe(false);
      expect(await h.speech.mimeOf(history, "blob-1.m4a")).toBeUndefined();
    } finally {
      await h.close();
    }
  });

  test("a message cleared while it was being read keeps no speech", async () => {
    const h = await harness({ hold: true });
    try {
      await h.deliver(answer("a1"));
      await h.request("/api/history/writer/messages/a1/speech", { lang: "ru" });
      await Bun.sleep(10);
      await h.request("/api/history/writer/clear", {});
      h.gate.release();
      await h.quiet();
      expect(await h.speech.listFiles(h.histories.alex)).toEqual([]);
    } finally {
      await h.close();
    }
  });

  test("a stop drops the queue and writes no verdict", async () => {
    const h = await harness({ hold: true });
    try {
      await h.deliver(answer("a1"));
      await h.deliver(answer("a2"));
      await h.request("/api/history/writer/messages/a1/speech", { lang: "ru" });
      await h.request("/api/history/writer/messages/a2/speech", { lang: "ru" });
      await Bun.sleep(10);
      const stopped = h.speech.stop();
      h.gate.release();
      await stopped;
      expect(h.spoken).toHaveLength(1);
      expect(await h.speech.listFiles(h.histories.alex)).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("what the panel is offered (§24.8/§24.9, FR-227)", () => {
  const install = (): void => {
    mkdirSync(join(root, "voice"), { recursive: true });
    for (const asset of voiceAssetsFor(["ru"])) {
      writeFileSync(join(root, "voice", asset.file), new Uint8Array(asset.size));
    }
  };

  test("nothing until the recognizer is installed, then files by role and language", async () => {
    const h = await harness();
    try {
      const before = (await (await h.request("/api/session")).json()) as { voice?: unknown };
      expect(before.voice).toBeUndefined();
      install(); // no restart
      const { voice } = (await (await h.request("/api/session")).json()) as never as {
        voice: { models: { languages: string[] }[]; vocabulary: string[]; vad: { sha256: string } };
      };
      expect(voice.models.map((model) => model.languages)).toEqual([["en", "ru", "uk"]]);
      expect(voice.vocabulary).toEqual(["Muxeon"]);
      expect(voice.vad.sha256).toBe(VOICE_ENGINE.vad.sha256);
    } finally {
      await h.close();
    }
  });

  test("files are behind the login and only by their manifest names", async () => {
    install();
    writeFileSync(join(root, "voice", "other.txt"), "x");
    const h = await harness();
    try {
      const path = `/api/voice/assets/${VOICE_ENGINE.plain.file}`;
      const open = await fetch(`http://127.0.0.1:${h.connector.port}${path}`);
      expect(open.status).toBe(401);
      const mine = await h.request(path);
      expect(mine.status).toBe(200);
      expect((await mine.arrayBuffer()).byteLength).toBe(VOICE_ENGINE.plain.size);
      for (const name of ["other.txt", "..%2F..%2Fhistory", VOICE_MODELS[1]?.file]) {
        expect((await h.request(`/api/voice/assets/${name}`)).status).toBe(404);
      }
    } finally {
      await h.close();
    }
  });

  test("no voice block ⇒ the surface is exactly what it was", async () => {
    install();
    const h = await harness({ voice: false });
    try {
      expect(await (await h.request("/api/session")).json()).not.toHaveProperty("voice");
      await h.deliver(answer("a1"));
      expect(await (await h.request("/api/history/writer")).json()).not.toHaveProperty("speech");
      const ask = await h.request("/api/history/writer/messages/a1/speech", { lang: "ru" });
      expect(ask.status).toBe(409);
      expect(((await ask.json()) as { code: string }).code).toBe("VOICE_DISABLED");
      expect((await h.request(`/api/voice/assets/${VOICE_ENGINE.plain.file}`)).status).toBe(404);
      expect(speechEvents(h.events)).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
