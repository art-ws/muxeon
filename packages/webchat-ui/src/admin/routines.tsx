// "Routines" (§27.4, FR-255): what agents do by the clock. A routine is not a setting of
// the server: it has its own "Save", works from that moment and never enters the draft.

import { neighbours } from "@muxeon/config/browser";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api";
import { loadLang } from "../i18n";
import { useT } from "../i18n-context";
import { useEditor } from "./context";
import { Line, Named, Switch, TextInput } from "./fields";
import * as api from "./routines-api";
import {
  HOURS,
  MINUTES,
  WEEK,
  type When,
  dayName,
  describeTime,
  describeWhen,
  fromSchedule,
  idFor,
  toSchedule,
} from "./when";

const SECTION = "routines";
/** The address of a routine that is being made; no agent can be called that. */
const NEW = "+";
const REFRESH_MS = 15_000;

/** The routines as the server has them, read anew while somebody is looking. */
export function useRoutines(): {
  list: api.Routines | undefined;
  error: string | undefined;
  reload: () => Promise<void>;
} {
  const [list, setList] = useState<api.Routines | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const reload = useCallback(async (): Promise<void> => {
    try {
      setList(await api.readRoutines());
      setError(undefined);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, []);
  useEffect(() => {
    void reload();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);
  return { list, error, reload };
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const OUTCOMES: Readonly<Record<string, string>> = {
  sent: "sent",
  skipped: "skipped, the previous one is not done yet",
  TOPOLOGY_DENIED: "not delivered: there is no connection",
  UNKNOWN_PEER: "not delivered: there is no connection",
  AGENT_PAUSED: "not delivered: the agent is paused",
  WIP_LIMIT: "not delivered: the queue is full",
};

/** What the server calls a field and what the form does. */
export const FIELDS: Readonly<Record<string, string>> = {
  owner: "Agent",
  body: "What to do",
  schedule: "When",
  at: "When",
  tz: "Time zone",
  report: "Send the result to",
  target: "Hand the work to",
};

/** What the server says about a field, in the words of the page. */
export function routineProblem(message: string, t: (text: string) => string): string {
  if (message.startsWith("invalid cron")) return t("This schedule cannot be read");
  if (message.startsWith("invalid timezone")) return t("There is no such time zone");
  if (message.startsWith('invalid "at"')) return t("This date cannot be read");
  if (message.startsWith("routine id must")) return t("Letters, digits, - and _ only");
  return t(message);
}

const whenOf = (routine: api.Routine): When =>
  fromSchedule(routine.schedule, routine.at, routine.tz ?? "UTC");

/** The section: the list, or the one routine of the address. */
export function RoutinesSection(props: {
  record?: string | undefined;
  me?: string | undefined;
}): React.JSX.Element {
  const t = useT();
  const { list, error, reload } = useRoutines();
  if (list === undefined) {
    return error === undefined ? <></> : <p className="admin-banner bad">{t(error)}</p>;
  }
  return (
    <RoutinesView list={list} error={error} reload={reload} record={props.record} me={props.me} />
  );
}

/** Exported for tests: the section over routines that are already here. */
export function RoutinesView(props: {
  list: api.Routines;
  error?: string | undefined;
  reload: () => Promise<void>;
  record?: string | undefined;
  me?: string | undefined;
}): React.JSX.Element {
  const t = useT();
  const { list, reload, record } = props;
  const { open, expert } = useEditor();
  if (record !== undefined) {
    const [owner = "", ...rest] = record.split("/");
    const id = rest.join("/");
    const routine = list.routines.find((one) => one.owner === owner && one.id === id);
    if (routine === undefined && owner !== NEW) {
      return (
        <section className="settings-section">
          <p className="settings-note">{t("There is no such routine")}</p>
        </section>
      );
    }
    return (
      <RoutineForm
        // who is looking may become known after the page is drawn
        key={`${record} ${props.me}`}
        routine={routine}
        agent={id}
        list={list}
        reload={reload}
        me={props.me}
      />
    );
  }
  return (
    <section className="settings-section">
      <h2>{t("Routines")}</h2>
      <p className="settings-note">{t("What agents do by the clock. Changes work at once")}</p>
      {props.error !== undefined && <p className="admin-problem">{t(props.error)}</p>}
      {list.routines.length === 0 && <p className="settings-note">{t("Nothing here yet")}</p>}
      {list.routines.map((routine) => (
        <RoutineRow key={`${routine.owner}/${routine.id}`} routine={routine} reload={reload} />
      ))}
      <button type="button" className="ghost-button" onClick={() => open(SECTION, `${NEW}/${NEW}`)}>
        + {t("Add a routine")}
      </button>
      {list.broken.length > 0 && (
        <>
          <h3 className="settings-subhead">{t("Files that cannot be read")}</h3>
          <p className="settings-note">
            {t("These routines do not run")}
            {!expert && `. ${t("They can be put right in the expert view")}`}
          </p>
          {list.broken.map((file) => (
            <BrokenFile key={`${file.place}/${file.owner}/${file.file}`} {...{ file, reload }} />
          ))}
        </>
      )}
    </section>
  );
}

/** One line of a list: what, whose, when, how it went — and the switch. */
function RoutineRow(props: {
  routine: api.Routine;
  reload: () => Promise<void>;
  /** On the agent's own page: its name is the heading there. */
  bare?: boolean;
}): React.JSX.Element {
  const t = useT();
  const { open } = useEditor();
  const { routine } = props;
  const [error, setError] = useState<string | undefined>(undefined);
  const title = routine.title ?? routine.id;
  const locale = loadLang();
  return (
    <div className="admin-routine">
      <button
        type="button"
        className="admin-item"
        onClick={() => open(SECTION, `${routine.owner}/${routine.id}`)}
      >
        <span className="admin-item-name">
          {title}
          {routine.problems.length > 0 && <span className="admin-dot" />}
        </span>
        <span className="settings-hint">
          {props.bare !== true && (
            <>
              <Named name={routine.owner} /> ·{" "}
            </>
          )}
          {describeWhen(whenOf(routine), locale, t)}
          {routine.place === "agent" && ` · ${t("from the agent's folder")}`}
        </span>
        <span className="settings-hint">
          <Timing routine={routine} />
        </span>
        {routine.problems.map(({ field, message }) => (
          <span key={field} className="admin-problem">
            {t(FIELDS[field] ?? field)}: {routineProblem(message, t)}
          </span>
        ))}
        {error !== undefined && <span className="admin-problem">{error}</span>}
      </button>
      {!routine.orphan && (
        <Switch
          label={`${t("Enabled")}: ${title}`}
          on={routine.enabled}
          onChange={(on) =>
            void api.switchRoutine(routine, on).then(
              () => {
                setError(undefined);
                return props.reload();
              },
              (cause) => setError(routineProblem(messageOf(cause), t)),
            )
          }
        />
      )}
    </div>
  );
}

/** "next: Mon 4 Jan, 09:00 · Sun 3 Jan, 09:00: sent" */
function Timing({ routine }: { routine: api.Routine }): React.JSX.Element {
  const t = useT();
  const locale = loadLang();
  const tz = routine.tz ?? "UTC";
  const [next] = routine.next;
  const last = routine.state?.last;
  const now = routine.orphan
    ? t("the agent is gone")
    : !routine.enabled
      ? t("switched off")
      : next !== undefined
        ? `${t("next")}: ${describeTime(next, locale, tz)}`
        : routine.state?.done === true
          ? t("done")
          : undefined;
  const then =
    last === undefined
      ? undefined
      : `${describeTime(last.at, locale, tz)}: ${t(OUTCOMES[last.outcome] ?? last.outcome)}`;
  return <>{[now, then].filter((part) => part !== undefined).join(" · ")}</>;
}

/** What an agent's page says about its routines. */
export function AgentRoutines({ name }: { name: string }): React.JSX.Element {
  const t = useT();
  const { open } = useEditor();
  const { list, reload } = useRoutines();
  const mine = list?.routines.filter((one) => one.owner === name || one.target === name) ?? [];
  return (
    <fieldset className="admin-group">
      <legend>{t("Routines")}</legend>
      {mine.map((routine) => (
        <RoutineRow
          key={`${routine.owner}/${routine.id}`}
          routine={routine}
          reload={reload}
          bare={routine.owner === name}
        />
      ))}
      <button
        type="button"
        className="ghost-button"
        onClick={() => open(SECTION, `${NEW}/${name}`)}
      >
        + {t("Add a routine")}
      </button>
    </fieldset>
  );
}

// ---- the form -----------------------------------------------------------------------------

interface Form {
  readonly title: string;
  readonly owner: string;
  readonly body: string;
  readonly when: When;
  readonly tz: string;
  /** "" — nobody. */
  readonly report: string;
  /** "" — the agent itself. */
  readonly target: string;
  /** "" — made out of the title. */
  readonly id: string;
  readonly enabled: boolean;
}

const formOf = (routine: api.Routine): Form => ({
  title: routine.title ?? "",
  owner: routine.owner,
  body: routine.body,
  when: whenOf(routine),
  tz: routine.tz ?? "UTC",
  report: routine.report ?? "",
  target: routine.target === routine.owner ? "" : routine.target,
  id: routine.id,
  enabled: routine.enabled,
});

export const fieldsOf = (form: Form): api.Fields => ({
  ...(form.title.trim() === "" ? {} : { title: form.title.trim() }),
  ...(form.report === "" ? {} : { report: form.report }),
  ...(form.target === "" ? {} : { target: form.target }),
  ...toSchedule(form.when),
  tz: form.tz,
  enabled: form.enabled,
  body: form.body,
});

/** What was typed and not saved outlives the page, like the draft of the settings. */
const kept = new Map<string, { form: Form; revision: string | undefined }>();

function RoutineForm(props: {
  /** undefined — a new one. */
  routine: api.Routine | undefined;
  /** The agent a new one is for, if it was asked for on the agent's page. */
  agent: string;
  list: api.Routines;
  reload: () => Promise<void>;
  me: string | undefined;
}): React.JSX.Element {
  const t = useT();
  const { expert, options, open, result } = useEditor();
  const { routine, list, me, reload } = props;
  const agents = options("agent");
  const links = neighbours(result.merged.topology);
  const key = routine === undefined ? `${NEW}/${props.agent}` : `${routine.owner}/${routine.id}`;
  /** The result of a new routine goes to its maker (§27.11, В1) — if they may talk at all. */
  const mine = (agent: string): string =>
    me !== undefined && links[agent]?.includes(me) ? me : "";
  const fresh = (): Form => {
    if (routine !== undefined) return formOf(routine);
    const owner = agents.includes(props.agent) ? props.agent : (agents[0] ?? "");
    return {
      title: "",
      owner,
      body: "",
      when: { kind: "daily", time: "09:00" },
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      report: mine(owner),
      target: "",
      id: "",
      enabled: true,
    };
  };
  const [{ form, revision }, setState] = useState(
    () => kept.get(key) ?? { form: fresh(), revision: routine?.revision },
  );
  const [server, setServer] = useState<api.Checked | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);

  const dirty = JSON.stringify(form) !== JSON.stringify(fresh());
  const patch = (part: Partial<Form>): void => {
    const next = { form: { ...form, ...part }, revision };
    kept.set(key, next);
    setState(next);
    setNote(undefined);
  };
  const reset = (to: api.Routine | undefined): void => {
    kept.delete(key);
    if (to !== undefined) setState({ form: formOf(to), revision: to.revision });
    setError(undefined);
    setTried(false);
  };
  // The file was changed elsewhere and nothing is typed here: just show what is there now.
  const stale = routine !== undefined && revision !== routine.revision;
  const typed = kept.has(key);
  useEffect(() => {
    if (stale && !typed) setState({ form: formOf(routine), revision: routine.revision });
  }, [stale, typed, routine]);

  const worker = form.target === "" ? form.owner : form.target;
  const taken = new Set(list.routines.filter((one) => one.owner === form.owner).map((o) => o.id));
  const id = routine?.id ?? (form.id.trim() === "" ? idFor(form.title, taken) : form.id.trim());
  const asked = JSON.stringify([form.owner, id, fieldsOf(form)]);

  // The nearest runs are counted by the server, by the code that will run them (§27.4).
  useEffect(() => {
    let late = false;
    const timer = setTimeout(() => {
      const [owner, name, fields] = JSON.parse(asked) as [string, string, api.Fields];
      void api.checkRoutine(owner, name, fields).then(
        (reply) => {
          if (!late) setServer(reply);
        },
        () => undefined, // the next keystroke, or "Save", asks again
      );
    }, 250);
    return () => {
      late = true;
      clearTimeout(timer);
    };
  }, [asked]);

  /** An empty field is no news before "Save"; a wrong one is. */
  const problem = (field: string): string | undefined => {
    const found = server?.problems.find((one) => one.field === field);
    if (found === undefined || (field === "body" && !tried)) return undefined;
    return routineProblem(found.message, t);
  };
  const act = async (run: () => Promise<unknown>, done?: string): Promise<void> => {
    try {
      await run();
      setError(undefined);
      setNote(done);
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code !== undefined && OUTCOMES[cause.code] !== undefined
          ? t(OUTCOMES[cause.code] as string)
          : routineProblem(messageOf(cause), t),
      );
    }
    await reload();
  };
  const save = async (): Promise<void> => {
    setTried(true);
    setSaving(true);
    await act(async () => {
      const reply = await api.saveRoutine(routine?.owner ?? form.owner, id, fieldsOf(form), {
        ...(revision !== undefined ? { revision } : {}),
        ...(routine !== undefined && form.owner !== routine.owner ? { to: form.owner } : {}),
      });
      setServer(reply);
      if (reply.problems.length > 0) return;
      reset(undefined);
      open(SECTION);
    });
    setSaving(false);
  };

  const when = form.when;
  const choices = [...new Set([...agents, form.owner])].filter((name) => name !== "");
  const people = [...new Set([...(links[worker] ?? []), form.report])].filter(
    (name) => name !== "" && name !== worker && !options("group").includes(name),
  );
  return (
    <section className="settings-section">
      <h2 className="admin-title">
        {routine === undefined ? t("New routine") : (routine.title ?? routine.id)}
      </h2>
      {routine !== undefined && (
        <p className="settings-note">
          <Timing routine={routine} />
        </p>
      )}
      {routine?.orphan === true && (
        <p className="admin-problem">
          {t("Its agent is gone: hand the routine to another one or delete it")}
        </p>
      )}
      {routine?.place === "agent" && (
        <p className="settings-note">
          {t("The file is in the agent's folder and stays as it is: a copy here takes its place")}
        </p>
      )}
      {routine?.covers === true && (
        <p className="settings-note">{t("Takes the place of a file in the agent's folder")}</p>
      )}
      {routine?.extras === true && (
        <p className="admin-note">
          {t("The file has comments or fields of its own: saving here removes them")}
        </p>
      )}
      <Line label={t("Title")}>
        <TextInput label={t("Title")} text={form.title} commit={(title) => patch({ title })} />
      </Line>
      <Line label={t("Agent")} problem={problem("owner")}>
        <select
          className="settings-select"
          aria-label={t("Agent")}
          value={form.owner}
          onChange={({ target: { value: owner } }) =>
            patch({ owner, ...(routine === undefined ? { report: mine(owner) } : {}) })
          }
        >
          {choices.map((name) => (
            <option key={name} value={name}>
              {nameOf(name, result.merged)}
            </option>
          ))}
        </select>
      </Line>
      <Line label={t("What to do")} problem={problem("body")} stacked>
        <TextInput
          label={t("What to do")}
          multiline
          rows={6}
          text={form.body}
          commit={(body) => patch({ body })}
        />
      </Line>
      <Line label={t("When")} problem={problem("schedule") ?? problem("at")}>
        <WhenFields when={when} expert={expert} onChange={(next) => patch({ when: next })} />
      </Line>
      <Line label={t("Time zone")} problem={problem("tz")}>
        <select
          className="settings-select"
          aria-label={t("Time zone")}
          value={form.tz}
          onChange={(event) => patch({ tz: event.target.value })}
        >
          {timeZones(form.tz).map((zone) => (
            <option key={zone}>{zone}</option>
          ))}
        </select>
      </Line>
      <p className="settings-note" aria-live="polite">
        {t("The nearest runs")}:{" "}
        {server === undefined || server.next.length === 0
          ? "—"
          : server.next.map((run) => describeTime(run, loadLang(), form.tz)).join(" · ")}
      </p>
      <Line label={t("Send the result to")} problem={problem("report")}>
        <select
          className="settings-select"
          aria-label={t("Send the result to")}
          value={form.report}
          onChange={(event) => patch({ report: event.target.value })}
        >
          <option value="">
            {form.target === "" ? t("nobody") : nameOf(form.owner, result.merged)}
          </option>
          {people
            .filter((name) => form.target === "" || name !== form.owner)
            .map((name) => (
              <option key={name} value={name}>
                {nameOf(name, result.merged)}
              </option>
            ))}
        </select>
      </Line>
      {(expert || form.target !== "") && (
        <Line label={t("Hand the work to")} problem={problem("target")}>
          <select
            className="settings-select"
            aria-label={t("Hand the work to")}
            value={form.target}
            onChange={(event) => patch({ target: event.target.value, report: "" })}
          >
            <option value="">{t("the agent itself")}</option>
            {[...new Set([...(links[form.owner] ?? []), form.target])]
              .filter((name) => name !== "")
              .map((name) => (
                <option key={name} value={name}>
                  {nameOf(name, result.merged)}
                </option>
              ))}
          </select>
        </Line>
      )}
      {expert && (
        <Line label={t("File name")}>
          <TextInput
            label={t("File name")}
            mono
            disabled={routine !== undefined}
            text={routine?.id ?? form.id}
            placeholder={id}
            commit={(name) => patch({ id: name })}
          />
        </Line>
      )}
      {error !== undefined && !(typed && stale) && (
        <p className="admin-problem" role="alert">
          {error}
        </p>
      )}
      {typed && stale && (
        <p className="admin-problem" role="alert">
          {t("The file has changed since you opened it")}{" "}
          <button type="button" className="ghost-button" onClick={() => reset(routine)}>
            {t("Show what is there now")}
          </button>
        </p>
      )}
      {note !== undefined && <p className="settings-note">{note}</p>}
      <span className="admin-buttons">
        <button
          type="button"
          className="primary-button"
          disabled={saving || (routine !== undefined && !dirty) || (typed && stale)}
          onClick={() => void save()}
        >
          {t("Save")}
        </button>
        {routine === undefined && (
          <button
            type="button"
            className="ghost-button"
            onClick={() => {
              reset(undefined);
              open(SECTION);
            }}
          >
            {t("Cancel")}
          </button>
        )}
        {routine !== undefined && dirty && (
          <button type="button" className="ghost-button" onClick={() => reset(routine)}>
            {t("Discard")}
          </button>
        )}
        {routine !== undefined && !dirty && !routine.orphan && (
          <>
            <button
              type="button"
              className="ghost-button"
              onClick={() => void act(() => api.runRoutine(routine), t("Sent to the agent"))}
            >
              {t("Run now")}
            </button>
            <button
              type="button"
              className="ghost-button"
              onClick={() => void act(() => api.switchRoutine(routine, !routine.enabled))}
            >
              {routine.enabled ? t("Switch off") : t("Switch on")}
            </button>
          </>
        )}
        {routine?.place === "server" && (
          <Sure
            label={routine.covers ? t("Return as it was") : t("Delete")}
            question={
              routine.covers
                ? t("The agent's own file will work again. Go on?")
                : t("Delete the routine for good?")
            }
            onSure={() =>
              void act(async () => {
                await api.deleteRoutine(routine);
                reset(undefined);
                open(SECTION);
              })
            }
          />
        )}
      </span>
    </section>
  );
}

const nameOf = (name: string, tree: Readonly<Record<string, unknown>>): string => {
  const all = [tree.agents, tree.users].flatMap((list) => (Array.isArray(list) ? list : []));
  const title = (all as { name?: string; title?: unknown }[]).find((o) => o.name === name)?.title;
  return typeof title === "string" && title !== name ? `${title} (${name})` : name;
};

const timeZones = (now: string): string[] => [
  ...new Set([now, "UTC", ...Intl.supportedValuesOf("timeZone")]),
];

export const KINDS = [
  ["daily", "every day"],
  ["weekdays", "on weekdays"],
  ["days", "on days of the week"],
  ["monthly", "once a month"],
  ["minutes", "every few minutes"],
  ["hours", "every few hours"],
  ["once", "once"],
  ["cron", "cron expression"],
] as const;

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/** Another kind keeps what the two have in common: the hour. */
export function switchKind(when: When, kind: When["kind"]): When {
  const time = "time" in when ? when.time : "09:00";
  switch (kind) {
    case "daily":
    case "weekdays":
      return { kind, time };
    case "days":
      return { kind, days: [1], time };
    case "monthly":
      return { kind, day: 1, time };
    case "minutes":
      return { kind, every: 30 };
    case "hours":
      return { kind, every: 1 };
    case "once": {
      const day = new Date(Date.now() + 24 * 3_600_000).toLocaleDateString("sv-SE");
      return { kind, at: `${day}T${time}` };
    }
    case "cron":
      return { kind, cron: when.kind === "once" ? "0 9 * * *" : toSchedule(when).schedule };
  }
}

function WhenFields(props: {
  when: When;
  expert: boolean;
  onChange: (when: When) => void;
}): React.JSX.Element {
  const t = useT();
  const { when, onChange } = props;
  const locale = loadLang();
  return (
    <span className="admin-unit admin-when">
      <select
        className="settings-select"
        aria-label={t("When")}
        value={when.kind}
        onChange={(event) => onChange(switchKind(when, event.target.value as When["kind"]))}
      >
        {KINDS.filter(([kind]) => kind !== "cron" || props.expert || when.kind === "cron").map(
          ([kind, label]) => (
            <option key={kind} value={kind}>
              {t(label)}
            </option>
          ),
        )}
      </select>
      {when.kind === "days" && (
        <span className="admin-days">
          {WEEK.map((day) => {
            const on = when.days.includes(day);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                // the last day stays: a schedule without a day is none
                disabled={on && when.days.length === 1}
                onClick={() =>
                  onChange({
                    ...when,
                    days: on ? when.days.filter((one) => one !== day) : [...when.days, day],
                  })
                }
              >
                {dayName(day, locale)}
              </button>
            );
          })}
        </span>
      )}
      {when.kind === "monthly" && (
        <select
          className="settings-select"
          aria-label={t("Day of the month")}
          value={when.day}
          onChange={(event) => onChange({ ...when, day: Number(event.target.value) })}
        >
          {DAYS.map((day) => (
            <option key={day}>{day}</option>
          ))}
        </select>
      )}
      {"time" in when && (
        <input
          type="time"
          className="settings-select"
          aria-label={t("Time")}
          value={when.time}
          required
          onChange={(event) => {
            if (event.target.value !== "") onChange({ ...when, time: event.target.value });
          }}
        />
      )}
      {(when.kind === "minutes" || when.kind === "hours") && (
        <select
          className="settings-select"
          aria-label={t("How often")}
          value={when.every}
          onChange={(event) => onChange({ ...when, every: Number(event.target.value) })}
        >
          {(when.kind === "minutes" ? MINUTES : HOURS).map((every) => (
            <option key={every} value={every}>
              {describeWhen({ kind: when.kind, every }, locale, t)}
            </option>
          ))}
        </select>
      )}
      {when.kind === "once" && (
        <input
          type="datetime-local"
          className="settings-select"
          aria-label={t("Date and time")}
          value={when.at}
          onChange={(event) => onChange({ kind: "once", at: event.target.value })}
        />
      )}
      {when.kind === "cron" && (
        <TextInput
          label={t("cron expression")}
          mono
          text={when.cron}
          commit={(cron) => onChange({ kind: "cron", cron })}
        />
      )}
      {when.kind === "monthly" && when.day > 28 && (
        <span className="settings-hint">{t("Months without this day are left out")}</span>
      )}
    </span>
  );
}

/** A button that asks once more. */
function Sure(props: {
  label: string;
  question: string;
  onSure: () => void;
}): React.JSX.Element {
  const t = useT();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="ghost-button danger" onClick={() => setAsking(true)}>
        {props.label}
      </button>
    );
  }
  return (
    <span className="admin-confirm">
      <p>{props.question}</p>
      <span className="admin-buttons">
        <button type="button" className="ghost-button" onClick={() => setAsking(false)}>
          {t("Cancel")}
        </button>
        <button type="button" className="ghost-button danger armed" onClick={props.onSure}>
          {props.label}
        </button>
      </span>
    </span>
  );
}

/** A file that is no routine (§27.8): why, and in the expert view its text. */
function BrokenFile(props: {
  file: api.Broken;
  reload: () => Promise<void>;
}): React.JSX.Element {
  const t = useT();
  const { expert } = useEditor();
  const { file, reload } = props;
  const [text, setText] = useState<string | undefined>(undefined);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const folder = file.place === "server" ? `routines/${file.owner}` : ".muxeon/routines";
  const write = async (next: string | null): Promise<void> => {
    try {
      const reply = await api.repairFile(file, next);
      setProblems(reply.problems.map((one) => `${one.field}: ${one.message}`));
    } catch (cause) {
      setProblems([t(messageOf(cause))]);
    }
    await reload();
  };
  const head = (
    <>
      {file.owner} · {folder}/{file.file}
      <span className="admin-problem"> {file.reason}</span>
    </>
  );
  if (!expert || file.place === "agent") return <p className="admin-record">{head}</p>;
  return (
    <details className="admin-record">
      <summary>{head}</summary>
      <TextInput
        label={`${folder}/${file.file}`}
        multiline
        mono
        rows={10}
        text={text ?? file.text}
        commit={setText}
      />
      {problems.map((problem) => (
        <p key={problem} className="admin-problem">
          {problem}
        </p>
      ))}
      <span className="admin-buttons">
        <button
          type="button"
          className="ghost-button"
          disabled={text === undefined}
          onClick={() => void write(text ?? "")}
        >
          {t("Save")}
        </button>
        <Sure
          label={t("Delete")}
          question={t("Delete the file for good?")}
          onSure={() => void write(null)}
        />
      </span>
    </details>
  );
}
