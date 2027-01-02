// Routines through the panel (§27.5–§27.8, FR-254…FR-259), on a running server: what is
// saved works at once, what is wrong never reaches the disk, and the answer of a routine
// goes to the one it is for.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATIC, type Stand, type Turns, startStand, until } from "./settings-helpers";

let stand: Stand;
afterEach(() => stand?.close());

const CADENCE = { routineTickMs: 10, routineRescanMs: 3_600_000 };
const DAILY = { schedule: "0 9 * * *", tz: "UTC", enabled: true, body: "Collect the report" };
const file = (owner: string, id: string): string => join(stand.dir, "routines", owner, `${id}.md`);
const list = async () => (await stand.call("GET", "/routines")).body;
const one = async (owner: string, id: string) =>
  (await list()).routines.find(
    (r: { owner: string; id: string }) => r.owner === owner && r.id === id,
  );
const save = (owner: string, id: string, routine: object, more: object = {}) =>
  stand.call("PUT", `/routines/${owner}/${id}`, { routine, ...more });
const inFuture = (ms: number): string => new Date(Date.now() + ms).toISOString();
const messages = async (peer: string) =>
  (await stand.call("GET", `/history/${peer}`)).body.records as Record<string, unknown>[];

/** An agent that answers every message with a file, as a console agent does (§13.2). */
function answering(): { texts: string[]; makeDriver: Turns["makeDriver"] } {
  const texts: string[] = [];
  const makeDriver: Turns["makeDriver"] = () => ({
    inject: async (text) => {
      texts.push(text);
      const message = /full message: (\S+)/.exec(text)?.[1];
      if (message === undefined) return;
      setTimeout(() => {
        writeFileSync(join(dirname(message), "reply.md"), "All is well");
        rmSync(message);
      }, 5);
    },
    awaitTurn: (_, signal) =>
      /full message/.test(texts.at(-1) ?? "")
        ? new Promise((resolve) => signal?.addEventListener("abort", () => resolve()))
        : Promise.resolve(),
  });
  return { texts, makeDriver };
}

describe("the answer of a routine (FR-254)", () => {
  test("made in the panel, runs by itself, answered into the chat — once", async () => {
    const agent = answering();
    stand = await startStand({
      cadence: CADENCE,
      boot: { startRoutines: true, makeDriver: agent.makeDriver },
    });
    const soon = { ...DAILY, title: "Утренний отчёт", report: "ann" };
    const saved = await save("dev", "morning", { ...soon, schedule: "once", at: inFuture(150) });
    expect(saved.status).toBe(200);
    expect(saved.body.next).toHaveLength(1);
    await until(() => agent.texts.length === 1);
    expect(agent.texts[0]).toContain('your answer is delivered to "ann"');
    let chat = await messages("dev");
    for (let i = 0; i < 200 && chat.length === 0; i++) {
      await Bun.sleep(10);
      chat = await messages("dev");
    }
    expect(chat).toMatchObject([
      { from: "dev", to: "ann", payload: "All is well", origin: "routine:Утренний отчёт" },
    ]);
    await Bun.sleep(200); // an answer that came back as a task would be seen by now
    expect(agent.texts).toHaveLength(1);
    expect((await one("dev", "morning")).state).toMatchObject({
      done: true,
      last: { outcome: "sent" },
    });
  });

  test("for nobody: the agent is told not to answer, and no turn follows", async () => {
    const agent = answering();
    stand = await startStand({
      cadence: CADENCE,
      boot: { startRoutines: true, makeDriver: agent.makeDriver },
    });
    await save("dev", "tidy", { ...DAILY, schedule: "once", at: inFuture(100) });
    await until(() => agent.texts.length === 1);
    expect(agent.texts[0]).toContain("no reply is expected");
    await Bun.sleep(200);
    expect(agent.texts).toHaveLength(1);
  });
});

describe("what is not done yet is not piled up (FR-257)", () => {
  test("the next run is skipped while the agent is at the previous one", async () => {
    stand = await startStand({ cadence: CADENCE, boot: { startRoutines: true } });
    stand.turns.blocking = true;
    expect((await save("dev", "often", { ...DAILY, schedule: "* * * * * *" })).status).toBe(200);
    await until(() => stand.turns.running === 1);
    const limit = Date.now() + 5000;
    while ((await one("dev", "often")).state?.last.outcome !== "skipped") {
      if (Date.now() > limit) throw new Error("no run was skipped");
      await Bun.sleep(20);
    }
    expect(stand.turns.injected).toHaveLength(1);
    await stand.call("POST", "/routines/dev/often/enabled", { enabled: false });
    stand.turns.finish();
  });
});

describe("saving (FR-256)", () => {
  test("only an administrator, for every method", async () => {
    stand = await startStand();
    await stand.login("bob", "bob-pw");
    for (const [method, path] of [
      ["GET", ""],
      ["POST", "/check"],
      ["PUT", "/dev/a"],
      ["DELETE", "/dev/a"],
      ["POST", "/dev/a/run"],
      ["POST", "/dev/a/enabled"],
      ["POST", "/broken"],
    ] as const) {
      const body = method === "GET" ? undefined : { owner: "dev", id: "a", routine: DAILY };
      expect((await stand.call(method, `/routines${path}`, body)).status).toBe(403);
    }
    stand.cookie = "";
    expect((await stand.call("GET", "/routines")).status).toBe(401);
    expect(existsSync(join(stand.dir, "routines"))).toBe(false);
  });

  test("a mistake in any field is named and nothing is written", async () => {
    stand = await startStand();
    const wrong: [string, object][] = [
      ["schedule", { schedule: "every day" }],
      ["schedule", { schedule: "0 9 31 2 *" }], // never comes
      ["tz", { tz: "Mars/Olympus" }],
      ["at", { schedule: "once", at: "soon" }],
      ["at", { schedule: "once", at: "2020-01-01T09:00:00" }], // gone
      ["target", { target: "nobody" }],
      ["report", { report: "nobody" }],
      ["report", { report: "dev" }], // the one who does it
      ["body", { body: "  \n" }],
    ];
    for (const [field, change] of wrong) {
      const reply = await save("dev", "a", { ...DAILY, ...change });
      expect([change, reply.status, reply.body.problems?.[0]?.field]).toEqual([change, 422, field]);
      const { problems } = (
        await stand.call("POST", "/routines/check", {
          owner: "dev",
          id: "a",
          routine: { ...DAILY, ...change },
        })
      ).body;
      expect(problems[0].field).toBe(field);
    }
    expect((await save("nobody", "a", DAILY)).status).toBe(400);
    expect((await save("dev", encodeURIComponent("../a"), DAILY)).status).toBe(400);
    expect((await stand.call("PUT", "/routines/dev/a", {})).status).toBe(400);
    expect(existsSync(join(stand.dir, "routines"))).toBe(false);
  });

  test("the nearest runs are counted by the time zone", async () => {
    stand = await startStand();
    const { next, problems } = (
      await stand.call("POST", "/routines/check", {
        owner: "dev",
        id: "a",
        routine: { ...DAILY, tz: "Asia/Tokyo" },
      })
    ).body;
    expect(problems).toEqual([]);
    expect(next.map((at: number) => new Date(at).toISOString().slice(11))).toEqual(
      Array(3).fill("00:00:00.000Z"),
    );
  });

  test("a file changed by hand since it was read is not overwritten", async () => {
    stand = await startStand();
    await save("dev", "a", DAILY);
    const { revision } = await one("dev", "a");
    const mine = `---\nid: a\nschedule: "0 7 * * *" # earlier\n---\nby hand\n`;
    writeFileSync(file("dev", "a"), mine);
    expect((await save("dev", "a", DAILY, { revision })).status).toBe(409);
    expect((await save("dev", "a", DAILY)).status).toBe(409); // nor by making a "new" one
    expect((await stand.call("DELETE", "/routines/dev/a", { revision })).status).toBe(409);
    expect(readFileSync(file("dev", "a"), "utf8")).toBe(mine);
    const fresh = await one("dev", "a");
    expect(fresh.extras).toBe(true); // the page warns that the comment will go
    expect((await save("dev", "a", DAILY, { revision: fresh.revision })).status).toBe(200);
    expect((await one("dev", "a")).extras).toBe(false);
  });

  test("handed to another agent: one file, in the other folder", async () => {
    stand = await startStand();
    await save("dev", "a", DAILY);
    const { revision } = await one("dev", "a");
    expect((await save("dev", "a", DAILY, { revision, to: "ops" })).status).toBe(200);
    expect(existsSync(file("dev", "a"))).toBe(false);
    expect(await one("ops", "a")).toMatchObject({ owner: "ops", target: "ops", body: DAILY.body });
  });

  test("switched off and on; run now whatever the switch; deleted", async () => {
    stand = await startStand();
    await save("dev", "a", DAILY);
    await stand.call("POST", "/routines/dev/a/enabled", { enabled: false });
    expect(await one("dev", "a")).toMatchObject({ enabled: false, next: [] });
    expect((await stand.call("POST", "/routines/dev/a/run")).status).toBe(200);
    await until(() => stand.turns.injected.length === 1);
    const { state, revision } = await one("dev", "a");
    expect(state).toMatchObject({ last: { outcome: "sent", manual: true } });
    expect(state.lastRun).toBeUndefined();
    expect((await stand.call("DELETE", "/routines/dev/a", { revision })).status).toBe(200);
    expect((await list()).routines).toEqual([]);
  });

  test("a one-off that missed its hour while off is not run by switching it on", async () => {
    stand = await startStand();
    await save("dev", "a", { ...DAILY, schedule: "once", at: inFuture(60), enabled: false });
    await Bun.sleep(80);
    const reply = await stand.call("POST", "/routines/dev/a/enabled", { enabled: true });
    expect([reply.status, reply.body.code]).toEqual([422, "PASSED"]);
    expect((await one("dev", "a")).enabled).toBe(false);
  });

  test("a connection taken away is a problem one can see", async () => {
    stand = await startStand();
    const saved = await save("dev", "a", { ...DAILY, report: "ann" });
    expect(saved.body.problems).toEqual([]);
    await stand.apply([{ op: "set", address: "/topology/dev", value: ["bob"] }] as never);
    expect((await one("dev", "a")).problems).toMatchObject([{ field: "report" }]);
  });
});

describe("files of other places (FR-258, FR-259)", () => {
  const withFolder = (dir: string) => ({
    agents: [{ ...STATIC.agents[0], cwd: dir }, STATIC.agents[1]],
  });
  const OWN = "---\nid: own\nschedule: 0 9 * * *\n---\nfrom the agent\n";

  test("an agent's own routine is shown, and changed only by a copy of the server's", async () => {
    stand = await startStand();
    const home = join(stand.dir, "home");
    const own = join(home, ".muxeon", "routines", "own.md");
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, OWN);
    await stand.close();
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, OWN);
    stand = await startStand({ fixed: withFolder(home) });
    expect(await one("dev", "own")).toMatchObject({ place: "agent", covers: false, enabled: true });

    await stand.call("POST", "/routines/dev/own/enabled", { enabled: false });
    const copy = await one("dev", "own");
    expect(copy).toMatchObject({ place: "server", covers: true, enabled: false });
    expect(readFileSync(own, "utf8")).toBe(OWN);

    await stand.call("DELETE", "/routines/dev/own", { revision: copy.revision });
    const back = await one("dev", "own");
    expect(back).toMatchObject({ place: "agent", enabled: true });
    const gone = await stand.call("DELETE", "/routines/dev/own", { revision: back.revision });
    expect(gone.status).toBe(409);
    expect(readFileSync(own, "utf8")).toBe(OWN);

    const { revision } = back;
    await save("dev", "own", { ...DAILY, body: "other words" }, { revision });
    expect(await one("dev", "own")).toMatchObject({ covers: true, body: "other words" });
    expect(readFileSync(own, "utf8")).toBe(OWN);
    rmSync(home, { recursive: true });
  });

  test("a broken file is shown with its reason, and put right as text", async () => {
    stand = await startStand();
    mkdirSync(join(stand.dir, "routines", "dev"), { recursive: true });
    writeFileSync(file("dev", "a"), "---\nid: a\nschedule: nope\n---\nx");
    const [broken] = (await list()).broken;
    expect(broken).toMatchObject({ owner: "dev", file: "a.md", place: "server" });
    expect(broken.reason).toContain("invalid cron");
    const fix = (text: string | null, revision = broken.revision) =>
      stand.call("POST", "/routines/broken", { owner: "dev", file: "a.md", text, revision });
    expect((await fix("---\nid: a\n---\nx")).status).toBe(422);
    expect((await fix("x", "stale")).status).toBe(409);
    expect((await fix("---\nid: a\nschedule: 0 9 * * *\n---\nx")).status).toBe(200);
    expect(await list()).toMatchObject({ routines: [{ id: "a" }], broken: [] });

    writeFileSync(file("dev", "a"), "nothing");
    const [again] = (await list()).broken;
    expect((await fix(null, again.revision)).status).toBe(200);
    expect(readdirSync(join(stand.dir, "routines", "dev"))).toEqual([]);
  });

  test("a routine without its agent is shown, and can be handed over or deleted", async () => {
    stand = await startStand();
    for (const id of ["a", "b"]) {
      mkdirSync(join(stand.dir, "routines", "gone"), { recursive: true });
      writeFileSync(file("gone", id), `---\nid: ${id}\nschedule: 0 9 * * *\n---\nx`);
    }
    const { revision } = await one("gone", "a");
    expect(await one("gone", "a")).toMatchObject({ orphan: true, next: [] });
    expect((await save("gone", "a", DAILY, { revision, to: "ops" })).status).toBe(200);
    const other = (await one("gone", "b")).revision;
    expect((await stand.call("DELETE", "/routines/gone/b", { revision: other })).status).toBe(200);
    expect((await list()).routines).toMatchObject([{ owner: "ops", id: "a", orphan: false }]);
  });
});
