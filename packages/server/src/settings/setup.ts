// The first run (§26.10, FR-250/FR-251): nobody can sign in yet, and the page that
// creates the first administrator hands over the machine — so it answers this machine
// only (unless told otherwise), asks for a code only the terminal has shown, and is gone
// once the administrator exists. Not a mode of the panel: a server of its own.

import { randomInt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import type { FieldProblem, SettingChange, Tree } from "@muxeon/config";

export const SETUP_PORT = 8091;
export const SETUP_BIND = "127.0.0.1";
const TRIES = 10;
const BODY_MAX = 64 * 1024;
/** No 0/O, 1/I/L, U/V: read off one screen, typed on another. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTWXYZ";

/** What the page sends with "Finish". */
export interface SetupInput {
  readonly admin: { readonly name: string; readonly title?: string; readonly password: string };
  /** What this instance is called. */
  readonly name?: string;
  readonly agent?: {
    readonly name: string;
    readonly type: string;
    readonly cwd?: string;
    readonly command?: readonly string[];
  };
}

export interface SetupOptions {
  readonly port: number;
  readonly bind: string;
  readonly staticDir?: string;
  /** Said to whoever knows the code. */
  readonly about: () => { adapters: readonly string[]; folder: string; name: string };
  /** Checks and stores; the problems go back to the page. */
  readonly finish: (input: SetupInput) => Promise<readonly FieldProblem[]>;
  /** A new code; the terminal is the only place it is said. */
  readonly onCode: (code: string) => void;
}

const newCode = (): string =>
  Array.from({ length: 12 }, (_, i) =>
    (i > 0 && i % 4 === 0 ? "-" : "").concat(LETTERS[randomInt(LETTERS.length)] as string),
  ).join("");
const plain = (code: unknown): Buffer =>
  Buffer.from(
    String(code)
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, ""),
  );

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export class SetupServer {
  readonly #options: SetupOptions;
  #server: ReturnType<typeof Bun.serve> | undefined;
  #code = "";
  #left = TRIES;
  #finishing = false;
  /** Why the last attempt to start with the new settings failed. */
  problem: string | undefined;

  constructor(options: SetupOptions) {
    this.#options = options;
  }

  get port(): number {
    return this.#server?.port ?? this.#options.port;
  }

  get url(): string {
    const { bind } = this.#options;
    const host = ["0.0.0.0", "::"].includes(bind) ? "<this machine>" : bind;
    return `http://${host}:${this.port}/`;
  }

  start(): void {
    const { port, bind } = this.#options;
    this.#server = Bun.serve({
      port,
      hostname: bind,
      maxRequestBodySize: BODY_MAX,
      fetch: (request) => this.#answer(request),
    });
    this.#finishing = false;
    if (this.#code === "") this.#renew();
  }

  async stop(): Promise<void> {
    await this.#server?.stop(true);
    this.#server = undefined;
  }

  #renew(): void {
    this.#code = newCode();
    this.#left = TRIES;
    this.#options.onCode(this.#code);
  }

  #knows(code: unknown): boolean {
    const given = plain(code);
    const right = plain(this.#code);
    if (given.length === right.length && timingSafeEqual(given, right)) {
      this.#left = TRIES;
      return true;
    }
    this.#left -= 1;
    if (this.#left === 0) this.#renew();
    return false;
  }

  async #answer(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/setup" && request.method === "GET") {
      return json({ setup: true, starting: this.#finishing, problem: this.problem });
    }
    if (pathname.startsWith("/api/")) {
      const steps = ["/api/setup/code", "/api/setup/finish"];
      if (request.method !== "POST" || !steps.includes(pathname)) {
        return json({ error: "nothing is configured yet" }, 503);
      }
      const body = (await request.json().catch(() => undefined)) as
        | (SetupInput & { code?: unknown })
        | undefined;
      if (typeof body !== "object" || body === null) return json({ error: "bad request" }, 400);
      if (!this.#knows(body.code)) {
        return json({ error: "the code is wrong — it is in the terminal" }, 403);
      }
      if (pathname === "/api/setup/code") return json(this.#options.about());
      return this.#finish(body);
    }
    return this.#file(pathname);
  }

  async #finish(body: SetupInput): Promise<Response> {
    const input = parseInput(body);
    if (input === undefined) return json({ error: "a name and a password are needed" }, 400);
    if (this.#finishing) return json({ error: "another change is being applied" }, 409);
    this.#finishing = true;
    this.problem = undefined;
    try {
      const problems = await this.#options.finish(input);
      if (problems.length === 0) return json({ ok: true });
      this.#finishing = false;
      return json({ error: "the settings have problems", problems }, 422);
    } catch (error) {
      this.#finishing = false;
      return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  }

  async #file(pathname: string): Promise<Response> {
    const { staticDir } = this.#options;
    const name = pathname === "/" ? "setup.html" : decodeURIComponent(pathname).slice(1);
    const clean = /^(setup\.html|assets\/[\w-][\w./-]*)$/.test(name) && !name.includes("..");
    if (staticDir === undefined || !clean) return json({ error: "not found" }, 404);
    const file = Bun.file(join(staticDir, name));
    if (!(await file.exists())) return json({ error: "not found" }, 404);
    // The same address is the panel's a minute later: nothing of this may stay cached.
    return new Response(file, {
      headers: {
        "cache-control": "no-store",
        "content-type": file.type,
        "x-frame-options": "DENY",
      },
    });
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function parseInput({ admin, name, agent }: SetupInput): SetupInput | undefined {
  const login = text(admin?.name);
  if (login === "" || typeof admin.password !== "string" || admin.password === "") return undefined;
  const command = Array.isArray(agent?.command)
    ? agent.command.filter((part) => typeof part === "string" && part !== "")
    : [];
  return {
    admin: {
      name: login,
      password: admin.password,
      ...(text(admin.title) !== "" ? { title: text(admin.title) } : {}),
    },
    ...(text(name) !== "" ? { name: text(name) } : {}),
    ...(text(agent?.name) !== "" && text(agent?.type) !== ""
      ? {
          agent: {
            name: text(agent?.name),
            type: text(agent?.type),
            ...(text(agent?.cwd) !== "" ? { cwd: text(agent?.cwd) } : {}),
            ...(command.length > 0 ? { command } : {}),
          },
        }
      : {}),
  };
}

/** Nobody, nothing and no way in (§26.10) — then, and only then, the first run. */
export const isFirstRun = (merged: Tree): boolean =>
  ["agents", "users", "channels"].every((key) => {
    const list = merged[key];
    return list === undefined || (Array.isArray(list) && list.length === 0);
  });

/** The edits the first run makes: the door, the person with the key, the first agent. */
export function setupChanges(
  input: SetupInput,
  panel: { readonly port: number; readonly bind: string },
): SettingChange[] {
  const { admin, agent, name } = input;
  const at = (root: string, key: string): string =>
    `/${root}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
  const changes: SettingChange[] = [
    {
      op: "set",
      address: "/channels/webchat",
      value: {
        type: "webchat",
        port: panel.port,
        ...(panel.bind !== SETUP_BIND ? { bind: panel.bind } : {}),
        auth: { mode: "users" },
      },
    },
    {
      op: "set",
      address: at("users", admin.name),
      value: {
        name: admin.name,
        ...(admin.title !== undefined ? { title: admin.title } : {}),
        role: "admin",
        auth: { password: admin.password },
        channels: { webchat: true },
      },
    },
  ];
  if (name !== undefined) changes.unshift({ op: "set", address: "/name", value: name });
  if (agent !== undefined) {
    const value = {
      name: agent.name,
      type: agent.type,
      tmux: agent.name,
      ...(agent.cwd !== undefined ? { cwd: agent.cwd } : {}),
      provision: { command: agent.command ?? [agent.type], auto: true },
    };
    changes.push(
      { op: "set", address: at("agents", agent.name), value },
      { op: "set", address: at("topology", admin.name), value: [agent.name] },
    );
  }
  return changes;
}
