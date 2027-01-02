// Routines in the panel (§27.4, FR-255): cron in words and back, and what the page shows.

import { beforeAll, describe, expect, test } from "bun:test";
import type { Tree } from "@muxeon/config/browser";
import { renderToStaticMarkup } from "react-dom/server";
import { full } from "../../config/test/full-config";
import { type Editor, EditorContext } from "../src/admin/context";
import { EMPTY, type ServerSettings, evaluate } from "../src/admin/model";
import { RoutinesView, routineProblem, switchKind } from "../src/admin/routines";
import type { Broken, Routine } from "../src/admin/routines-api";
import {
  HOURS,
  MINUTES,
  type When,
  describeTime,
  describeWhen,
  fromSchedule,
  idFor,
  localTime,
  toSchedule,
} from "../src/admin/when";
import { quoteWorthShowing } from "../src/quote";
import { type ChatRecord, routineOf } from "../src/types";

beforeAll(() => {
  globalThis.localStorage ??= { getItem: () => null, setItem: () => undefined } as never;
});

const same = (text: string): string => text;

describe("when", () => {
  const simple: When[] = [
    { kind: "daily", time: "09:00" },
    { kind: "weekdays", time: "18:30" },
    { kind: "days", days: [0, 3], time: "07:05" },
    { kind: "monthly", day: 31, time: "00:00" },
    ...MINUTES.map((every): When => ({ kind: "minutes", every })),
    ...HOURS.map((every): When => ({ kind: "hours", every })),
    { kind: "once", at: "2027-01-05T09:00" },
    { kind: "once", at: "" },
  ];
  test("every choice of the list comes back as itself", () => {
    for (const when of simple) {
      const { schedule, at } = toSchedule(when);
      expect(fromSchedule(schedule, at, "UTC")).toEqual(when);
    }
  });

  test("anything else stays the string it was", () => {
    for (const cron of [
      "0 9 * * MON",
      "0 9 1 * 1",
      "0 9 * 1 *",
      "*/7 * * * *",
      "5 * * * *",
      "15 */2 * * *",
      "0 0 9 * * *",
      "99 9 * * *",
      "0 9 32 * *",
      "0 9 * * 1-3",
      "@daily",
      "nonsense",
    ]) {
      const when = fromSchedule(cron, undefined, "UTC");
      expect(when).toEqual({ kind: "cron", cron });
      expect(toSchedule(when).schedule).toBe(cron);
    }
  });

  test("Sunday is a day however it is written", () => {
    expect(fromSchedule("0 9 * * 7,1", undefined, "UTC")).toEqual({
      kind: "days",
      days: [0, 1],
      time: "09:00",
    });
  });

  test("an absolute one-off is shown in the routine's zone", () => {
    expect(fromSchedule("once", "2027-01-05T06:00:00Z", "Europe/Moscow")).toEqual({
      kind: "once",
      at: "2027-01-05T09:00",
    });
    expect(fromSchedule("once", "2027-01-05", "UTC")).toEqual({
      kind: "once",
      at: "2027-01-05T00:00",
    });
    expect(localTime(Date.parse("2027-01-05T21:30:00Z"), "Asia/Tokyo")).toBe("2027-01-06T06:30");
  });

  test("in words", () => {
    const words = (when: When, locale = "en") => describeWhen(when, locale, same);
    expect(words({ kind: "weekdays", time: "09:00" })).toBe("on weekdays at 09:00");
    expect(words({ kind: "days", days: [0, 1], time: "09:00" })).toBe("Mon, Sun at 09:00");
    expect(words({ kind: "hours", every: 6 }, "ru")).toBe("every 6 часов");
    expect(words({ kind: "minutes", every: 5 })).toBe("every 5 minutes");
    expect(words({ kind: "once", at: "2027-01-05T09:00" })).toContain("Jan 5, 2027");
    expect(describeTime(Date.parse("2027-01-04T06:00:00Z"), "en", "Europe/Moscow")).toContain(
      "9:00",
    );
  });

  test("another kind keeps the hour and is always a valid schedule", () => {
    expect(switchKind({ kind: "daily", time: "07:15" }, "weekdays")).toEqual({
      kind: "weekdays",
      time: "07:15",
    });
    expect(switchKind({ kind: "hours", every: 6 }, "cron")).toEqual({
      kind: "cron",
      cron: "0 */6 * * *",
    });
  });

  test("a file name out of the title, never one that is taken", () => {
    expect(idFor("Утренний отчёт!", new Set())).toBe("utrenniy-otchet");
    expect(idFor("Утренний отчёт", new Set(["utrenniy-otchet"]))).toBe("utrenniy-otchet-2");
    expect(idFor("日報", new Set())).toBe("routine");
    expect(idFor("../..", new Set())).toBe("routine");
  });
});

describe("the answer of a routine in a chat (§27.3)", () => {
  const record = (over: Partial<ChatRecord>): ChatRecord => ({
    id: "x",
    from: "dev",
    to: "ann",
    kind: "message",
    ts: 1,
    payload: "p",
    ...over,
  });
  const replyTo = "routine:dev:morning:2027-01-04T09:00:00.000Z";
  test("names the routine; a person quoting it does not", () => {
    expect(routineOf(record({ origin: "routine:Отчёт: утро", replyTo }))).toBe("Отчёт: утро");
    expect(routineOf(record({ origin: "tmux-fallback", replyTo }))).toBe("morning");
    expect(routineOf(record({ origin: "webchat", replyTo: `${replyTo}:reply` }))).toBeUndefined();
    expect(routineOf(record({ origin: "exchange", replyTo: "m1" }))).toBeUndefined();
  });
  test("does not quote a task that is not in the chat", () => {
    expect(quoteWorthShowing([record({ origin: "routine:a", replyTo })], 0)).toBe(false);
  });
});

describe("the section", () => {
  const settings = {
    static: full() as Tree,
    runtime: {},
    priority: "runtime",
    editable: true,
    adapters: [],
    agents: [],
    secrets: {},
    unapplied: [],
    secretsInGit: false,
    files: { static: "s", runtime: "r" },
    status: null,
  } as ServerSettings;
  const result = evaluate(settings, []);
  const [agent] = result.merged.agents as { name: string }[];
  const name = agent?.name ?? "";
  const editor = (expert: boolean): Editor =>
    ({
      settings,
      draft: EMPTY,
      result,
      expert,
      problems: [],
      notes: [],
      locked: false,
      options: (target: string) => (target === "agent" ? [name] : []),
      open: () => undefined,
    }) as unknown as Editor;
  const routine = (over: Partial<Routine> = {}): Routine => ({
    id: "morning",
    owner: name,
    title: "Morning report",
    target: name,
    schedule: "0 9 * * 1-5",
    tz: "UTC",
    enabled: true,
    body: "Collect it",
    place: "server",
    covers: false,
    orphan: false,
    extras: false,
    revision: "r",
    next: [Date.parse("2027-01-04T09:00:00Z")],
    problems: [],
    state: null,
    ...over,
  });
  const broken: Broken = {
    owner: name,
    file: "bad.md",
    place: "server",
    reason: "missing YAML",
    text: "THE-TEXT",
    revision: "r",
  };
  const view = (
    props: { record?: string; expert?: boolean; list?: readonly Routine[]; broken?: boolean } = {},
  ): string =>
    renderToStaticMarkup(
      <EditorContext.Provider value={editor(props.expert === true)}>
        <RoutinesView
          list={{
            routines: props.list ?? [routine()],
            broken: props.broken === true ? [broken] : [],
          }}
          reload={async () => undefined}
          record={props.record}
          me="ann"
        />
      </EditorContext.Provider>,
    );

  test("the list says when, when next, and how the last run went", () => {
    const html = view({
      list: [
        routine({
          state: { last: { at: Date.parse("2027-01-01T09:00Z"), outcome: "AGENT_PAUSED" } },
        }),
        routine({ id: "off", title: "Off one", enabled: false, next: [] }),
        routine({
          id: "bad",
          problems: [{ field: "report", message: "there is no connection" }],
        }),
      ],
    });
    expect(html).toContain("on weekdays at 09:00");
    expect(html).toContain("Mon, Jan 4");
    expect(html).toContain("not delivered: the agent is paused");
    expect(html).toContain("switched off");
    expect(html).toContain("Send the result to: there is no connection");
  });

  test("a broken file: the reason for everybody, its text for experts", () => {
    expect(view({ broken: true })).toContain("missing YAML");
    expect(view({ broken: true })).not.toContain("THE-TEXT");
    expect(view({ broken: true, expert: true })).toContain("THE-TEXT");
  });

  test("the simple form has no cron, no file name; the expert one does", () => {
    const at = `${name}/morning`;
    expect(view({ record: at })).not.toContain("cron expression");
    expect(view({ record: at })).not.toContain("File name");
    expect(view({ record: at, expert: true })).toContain("cron expression");
    expect(view({ record: at, expert: true })).toContain("File name");
  });

  test("an unusual schedule is there as it is, in the simple form too", () => {
    const html = view({
      record: `${name}/morning`,
      list: [routine({ schedule: "0 9 1 * 1", extras: true })],
    });
    expect(html).toContain('value="0 9 1 * 1"');
    expect(html).toContain("saving here removes them");
  });

  test("what can be done depends on where the file is", () => {
    const at = `${name}/morning`;
    expect(view({ record: at })).toContain("Delete");
    expect(view({ record: at, list: [routine({ place: "agent" })] })).not.toContain("Delete");
    expect(view({ record: at, list: [routine({ covers: true })] })).toContain("Return as it was");
    expect(view({ record: at, list: [routine({ orphan: true })] })).not.toContain("Run now");
    expect(view({ record: "nobody/nothing" })).toContain("There is no such routine");
    expect(view({ record: "+" })).toContain("New routine");
  });

  test("the server's words for a field", () => {
    expect(routineProblem('invalid cron "x": CronPattern…', same)).toBe(
      "This schedule cannot be read",
    );
    expect(routineProblem("say what to do", same)).toBe("say what to do");
  });
});
