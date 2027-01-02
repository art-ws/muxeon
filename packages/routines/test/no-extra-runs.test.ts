// A routine never makes work on its own (§27.2, FR-253, §10.40): what people do to a
// routine — switch it off and on, move it, make it anew — is no run; nor is a gap in time.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverRoutines } from "../src/discover";
import type { Routine } from "../src/discover";
import { formatRoutine, hasExtras, parseFrontmatter } from "../src/frontmatter";
import { rescan } from "../src/rescan";
import { primeRoutine } from "../src/runtime";
import { runRoutineNow, tickRoutine } from "../src/scheduler";
import { cronFor, latestDue, nextRuns, wallTimeToInstant } from "../src/time";
import { memStore, ms, recRouter, routine } from "./helpers";

/** One routine, a clock that is moved by hand, a tick at each move. */
function bench(unfinished?: (target: string, id: string) => Promise<boolean>) {
  const router = recRouter();
  const state = memStore();
  const at = async (time: string, one: Routine, ticks = 1) => {
    const deps = { router, state, now: () => ms(time), ...(unfinished ? { unfinished } : {}) };
    let last = await tickRoutine(one, deps);
    for (let i = 1; i < ticks; i++) last = await tickRoutine(one, deps);
    return last.outcome;
  };
  return { router, state, at };
}

describe("what is not a run (§10.40)", () => {
  test("off for a day, then on: counts from now, not 144 messages", async () => {
    const { router, at } = bench();
    const every = routine({ schedule: "*/10 * * * *" });
    await at("2026-03-10T09:01:00Z", every);
    await at("2026-03-10T09:02:00Z", { ...every, enabled: false });
    await at("2026-03-11T09:02:00Z", every, 200);
    expect(router.sent).toHaveLength(0);
    expect(await at("2026-03-11T09:10:01Z", every)).toBe("fired");
    expect(router.sent).toHaveLength(1);
  });

  test("off and on with a restart in between: still from now", async () => {
    const { router, state, at } = bench();
    const every = routine({ schedule: "*/10 * * * *" });
    await at("2026-03-10T09:01:00Z", every);
    await at("2026-03-10T09:02:00Z", { ...every, enabled: false });
    await primeRoutine(every, { router, state, now: () => ms("2026-03-11T09:02:00Z") });
    await at("2026-03-11T09:02:00Z", every);
    expect(router.sent).toHaveLength(0);
  });

  test("moved at 15:00 from 9:00 to 12:00: the next run is tomorrow's", async () => {
    const { router, at } = bench();
    await at("2026-03-10T08:00:00Z", routine({ schedule: "0 9 * * *" }));
    await at("2026-03-10T09:00:01Z", routine({ schedule: "0 9 * * *" }));
    expect(router.sent).toHaveLength(1);
    await at("2026-03-10T15:00:00Z", routine({ schedule: "0 12 * * *" }), 3);
    expect(router.sent).toHaveLength(1);
    expect(await at("2026-03-11T12:00:01Z", routine({ schedule: "0 12 * * *" }))).toBe("fired");
  });

  test("another time zone counts as another schedule", async () => {
    const { router, at } = bench();
    await at("2026-03-10T08:00:00Z", routine({ tz: "UTC" }));
    await at("2026-03-10T08:30:00Z", routine({ tz: "Europe/Moscow" }), 2); // 11:30 there
    expect(router.sent).toHaveLength(0);
  });

  test("a machine that slept for a day owes one run, the last one", async () => {
    const { router, at } = bench();
    const every = routine({ schedule: "*/10 * * * *" });
    await at("2026-03-10T09:01:00Z", every);
    await at("2026-03-11T09:05:00Z", every, 5);
    expect(router.sent.map((one) => one.id)).toEqual([
      "routine:researcher:r:2026-03-11T09:00:00.000Z",
    ]);
  });

  test("a change of the text alone moves nothing", async () => {
    const { router, at } = bench();
    await at("2026-03-10T08:00:00Z", routine({}));
    await at("2026-03-10T08:30:00Z", routine({ body: "other words" }));
    expect(await at("2026-03-10T09:00:00Z", routine({ body: "other words" }))).toBe("fired");
    expect(router.sent).toHaveLength(1);
  });

  test("marks of an older version are taken as they are", async () => {
    const { router, state, at } = bench();
    await state.write("researcher", "r", { lastRun: ms("2026-03-10T09:00:00Z") });
    await state.write("researcher", "o", { done: true });
    expect(await at("2026-03-10T10:00:00Z", routine({}))).toBe("not-due");
    const once = routine({ id: "o", schedule: "once", once: true, at: "2026-03-01T09:00:00Z" });
    expect(await at("2026-03-10T10:00:00Z", once)).toBe("done");
    expect(router.sent).toHaveLength(0);
    // From then on a new time is a new run.
    const later = { ...once, at: "2026-03-10T11:00:00Z" };
    expect(await at("2026-03-10T11:00:00Z", later)).toBe("fired");
  });
});

describe("one-off routines", () => {
  const once = (at?: string) =>
    routine({ schedule: "once", once: true, ...(at !== undefined ? { at } : {}) });

  test("a new time is a new run", async () => {
    const { router, at } = bench();
    expect(await at("2026-03-10T09:00:00Z", once("2026-03-10T09:00:00Z"))).toBe("fired");
    expect(await at("2026-03-10T09:00:01Z", once("2026-03-10T09:00:00Z"))).toBe("done");
    expect(await at("2026-03-10T09:00:02Z", once("2026-03-10T10:00:00Z"))).toBe("not-due");
    expect(await at("2026-03-10T10:00:00Z", once("2026-03-10T10:00:00Z"))).toBe("fired");
    expect(new Set(router.sent.map((one) => one.id)).size).toBe(2);
  });

  test("deleted and made anew under the same name: another message id", async () => {
    const { router, state, at } = bench();
    await at("2026-03-10T09:00:00Z", once());
    await state.remove("researcher", "r");
    await at("2026-03-10T10:00:00Z", once());
    expect(new Set(router.sent.map((one) => one.id)).size).toBe(2);
  });

  test("a done one whose file is broken for a while does not run again when it reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "muxeon-rt-"));
    try {
      mkdirSync(join(dir, "dev"));
      const file = join(dir, "dev", "a.md");
      const state = memStore();
      await state.write("dev", "a", { done: true });
      writeFileSync(file, "---\nid: [\n---\nx");
      expect((await rescan({ routinesDir: dir, knownAgents: ["dev"], state })).pruned).toEqual([]);
      rmSync(file);
      expect((await rescan({ routinesDir: dir, knownAgents: ["dev"], state })).pruned).toHaveLength(
        1,
      );
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("the previous run is not done yet (§27.6, FR-257)", () => {
  test("the new one is skipped and says so; afterwards it goes on", async () => {
    let busy = true;
    const asked: string[] = [];
    const { router, state, at } = bench(async (target, id) => {
      asked.push(`${target} ${id}`);
      return busy;
    });
    const every = routine({ schedule: "0 * * * *" });
    await at("2026-03-10T08:30:00Z", every);
    expect(await at("2026-03-10T09:00:00Z", every)).toBe("fired"); // nothing before it
    expect(await at("2026-03-10T10:00:00Z", every)).toBe("skipped");
    expect(await at("2026-03-10T11:00:00Z", every)).toBe("skipped");
    expect(asked).toEqual(
      Array(2).fill("researcher routine:researcher:r:2026-03-10T09:00:00.000Z"),
    );
    expect((await state.read("researcher", "r"))?.last).toMatchObject({ outcome: "skipped" });
    busy = false;
    expect(await at("2026-03-10T11:30:00Z", every)).toBe("not-due"); // not made up for
    expect(await at("2026-03-10T12:00:00Z", every)).toBe("fired");
    expect(router.sent).toHaveLength(2);
  });

  test("a refusal is kept with its reason", async () => {
    const state = memStore();
    const deps = { router: recRouter(false), state };
    await tickRoutine(routine({}), { ...deps, now: () => ms("2026-03-10T08:00:00Z") });
    await tickRoutine(routine({}), { ...deps, now: () => ms("2026-03-10T09:00:00Z") });
    expect((await state.read("researcher", "r"))?.last).toEqual({
      at: ms("2026-03-10T09:00:00Z"),
      outcome: "TOPOLOGY_DENIED",
    });
  });

  test("“run now” leaves the schedule where it was", async () => {
    const { router, state, at } = bench();
    await at("2026-03-10T08:00:00Z", routine({}));
    const before = await state.read("researcher", "r");
    const now = () => ms("2026-03-10T08:30:00Z");
    await runRoutineNow(routine({}), "m1", { router, state, now });
    expect(await state.read("researcher", "r")).toEqual({
      ...before,
      last: { at: now(), outcome: "sent", manual: true, signalId: "m1" },
    });
  });
});

describe("who gets the answer (§27.3, FR-254)", () => {
  const sent = async (over: Partial<Routine>) => {
    const { router, at } = bench();
    await at("2026-03-10T08:00:00Z", routine(over));
    await at("2026-03-10T09:00:00Z", routine(over));
    return router.sent[0];
  };

  test("nobody: no answer is asked for", async () => {
    expect(await sent({})).toMatchObject({ expectsReply: false, origin: "routine:r" });
  });
  test("a recipient: the answer goes there, under the routine's title", async () => {
    const signal = await sent({ report: "ann", title: "Утренний отчёт" });
    expect(signal).toMatchObject({ answerTo: "ann", origin: "routine:Утренний отчёт" });
    expect(signal?.expectsReply).toBeUndefined();
  });
  test("an errand for another agent: answered to the owner, as before", async () => {
    const signal = await sent({ target: "writer" });
    expect(signal?.expectsReply).toBeUndefined();
    expect(signal?.answerTo).toBeUndefined();
  });
});

describe("time", () => {
  test("no time zone means UTC, not the machine's", () => {
    const was = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      expect(nextRuns(routine({}), ms("2026-03-10T00:00:00Z"), 1)).toEqual([
        ms("2026-03-10T09:00:00Z"),
      ]);
      expect(wallTimeToInstant("2026-07-01T09:00:00")).toBe(ms("2026-07-01T09:00:00Z"));
    } finally {
      if (was === undefined) Reflect.deleteProperty(process.env, "TZ");
      else process.env.TZ = was;
    }
  });

  test("a bare date is its midnight; a date that is none is refused", () => {
    expect(wallTimeToInstant("2026-07-01", "Europe/Moscow")).toBe(ms("2026-06-30T21:00:00Z"));
    expect(wallTimeToInstant("2026-13-01", "Europe/Moscow")).toBeNaN();
    expect(wallTimeToInstant("soon", "UTC")).toBeNaN();
  });

  test("the hours around a clock change are read by the offset in force then", () => {
    // Berlin goes from +1 to +2 on 2026-03-29 at 01:00Z, back on 2026-10-25 at 01:00Z.
    expect(wallTimeToInstant("2026-03-29T03:30:00", "Europe/Berlin")).toBe(
      ms("2026-03-29T01:30:00Z"),
    );
    expect(wallTimeToInstant("2026-03-29T01:30:00", "Europe/Berlin")).toBe(
      ms("2026-03-29T00:30:00Z"),
    );
    expect(wallTimeToInstant("2026-10-25T03:30:00", "Europe/Berlin")).toBe(
      ms("2026-10-25T02:30:00Z"),
    );
  });

  test("the latest due run, also for a schedule with nothing behind it", () => {
    const at = ms("2026-03-10T09:00:00Z");
    expect(latestDue(cronFor("*/10 * * * *"), at, at)).toBe(at);
    expect(latestDue(cronFor("0 0 29 2 *"), ms("2024-02-29T00:00:00Z"), at)).toBe(
      ms("2024-02-29T00:00:00Z"),
    );
  });
});

describe("the file", () => {
  test("what is written reads back the same, whatever is in it", () => {
    const spec = {
      id: "a",
      title: 'Отчёт: "всё" # да',
      schedule: "0 9 * * 1-5",
      tz: "Europe/Moscow",
      report: "ann",
      enabled: false,
      body: "--- не граница\n# заголовок\nenabled: true",
    };
    expect(parseFrontmatter(formatRoutine(spec))).toEqual({ ...spec, once: false });
    expect(hasExtras(formatRoutine(spec))).toBe(false);
  });

  test("a comment or an unknown field is noticed", () => {
    const file = (line: string) => `---\nid: a\nschedule: "0 9 * * *"\n${line}\n---\nx # y`;
    expect(hasExtras(file("enabled: true"))).toBe(false);
    expect(hasExtras(file("# mornings only"))).toBe(true);
    expect(hasExtras(file("owner: me"))).toBe(true);
  });

  test("a schedule that is none is reported with its owner", () => {
    const dir = mkdtempSync(join(tmpdir(), "muxeon-rt-"));
    try {
      mkdirSync(join(dir, "dev"));
      writeFileSync(join(dir, "dev", "a.md"), "---\nid: a\nschedule: nope\n---\nx");
      const { routines, skipped } = discoverRoutines({ routinesDir: dir, knownAgents: ["dev"] });
      expect(routines).toEqual([]);
      expect(skipped).toMatchObject([{ owner: "dev" }]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
