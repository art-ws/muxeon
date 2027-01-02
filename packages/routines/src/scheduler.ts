// The single routine scheduler (§6, §27.2). One evaluation per routine: decide if a tick is
// due, fire by sending a signal through the router (edge check §10.2 → enqueue), then
// advance the crash-safe state mark — strictly AFTER the enqueue (§6) so a crash in
// between replays the tick rather than losing it. The tick's signal id is DETERMINISTIC
// (`routine:<owner>:<id>:<ISO>` or `…:once:<ISO>`), so a replayed tick is deduped (§10.9).
//
// `from` is always the owner agent (§6.2); `to` is the resolved target (self by
// default). A denied delivery (misconfigured cross-agent target) advances the state
// anyway and logs — it will not be fixed by retrying, and we avoid spamming.
//
// A routine never makes work on its own (§10.40): one due run is one message at most, and
// neither an edit nor switching it on counts as a due run.

import type { Signal } from "@muxeon/core";
import { type SignalRouter, buildSignal } from "@muxeon/signals";
import type { Routine } from "./discover";
import type { LastRun, RoutineState, StateStore } from "./state";
import { cronFor, latestDue, wallTimeToInstant } from "./time";

export interface SchedulerDeps {
  readonly router: SignalRouter;
  readonly state: StateStore;
  /** Is this message still waiting for the target, or being worked on (§27.6)? */
  readonly unfinished?: (target: string, signalId: string) => Promise<boolean>;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export type TickOutcome =
  | "fired"
  | "not-due"
  | "done"
  | "disabled"
  | "primed"
  | "denied"
  | "skipped";

export interface TickResult {
  readonly owner: string;
  readonly id: string;
  readonly outcome: TickOutcome;
  /** The deterministic signal id, when a fire was attempted. */
  readonly signalId?: string;
}

export const ROUTINE_ORIGIN = "routine:";

/** The message a routine is (§6.2, §27.3): from its owner, answered to whoever `report` names. */
export function routineSignal(routine: Routine, id: string, now: number): Signal {
  return buildSignal({
    from: routine.owner, // owner-as-source (§6.2): from is always the owning agent
    to: routine.target,
    payload: routine.body,
    id, // deterministic → replay deduped (§10.9)
    ts: now,
    origin: `${ROUTINE_ORIGIN}${routine.title ?? routine.id}`,
    ...(routine.report !== undefined
      ? { answerTo: routine.report }
      : // Nobody to answer but oneself: an answer would come back as another task (§10.40).
        routine.target === routine.owner
        ? { expectsReply: false }
        : {}),
  });
}

/** What the marks in the state are about; another schedule makes them meaningless. */
export const scheduleKey = ({ once, schedule, at, tz = "UTC" }: Routine): string =>
  once ? `once ${at ?? ""} ${tz}` : `${schedule} ${tz}`;

/** The state as far as it is about this schedule. One of an older version counts as such. */
export function currentState(routine: Routine, state: RoutineState | null): RoutineState {
  if (state === null) return {};
  if (state.for === undefined || state.for === scheduleKey(routine)) return state;
  return state.last === undefined ? {} : { last: state.last };
}

/** Delivers one due run, unless the previous one is still not done; says how it went. */
async function fire(
  routine: Routine,
  signalId: string,
  now: number,
  previous: LastRun | undefined,
  deps: SchedulerDeps,
): Promise<LastRun> {
  const before = previous?.signalId;
  const kept = before !== undefined ? { signalId: before } : {};
  if (
    before !== undefined &&
    before !== signalId && // the very same one after a crash: the dedup window decides
    (await deps.unfinished?.(routine.target, before)) === true
  ) {
    return { at: now, outcome: "skipped", ...kept };
  }
  const result = await deps.router.route(routineSignal(routine, signalId, now));
  if (result.ok) return { at: now, outcome: "sent", signalId };
  deps.log?.(
    `routine ${routine.owner}/${routine.id}: delivery to "${routine.target}" ${result.code} — advancing state, not retrying`,
  );
  return { at: now, outcome: result.code ?? "failed", ...kept };
}

const outcomeOf = (last: LastRun): TickOutcome =>
  last.outcome === "sent" ? "fired" : last.outcome === "skipped" ? "skipped" : "denied";

/** Evaluate one routine against `now`, firing and advancing state if a tick is due. */
export async function tickRoutine(routine: Routine, deps: SchedulerDeps): Promise<TickResult> {
  const now = (deps.now ?? Date.now)();
  const { owner, id } = routine;
  const ref = { owner, id };
  const stored = await deps.state.read(owner, id);
  const state = currentState(routine, stored);
  const save = (next: RoutineState): Promise<void> =>
    deps.state.write(owner, id, { ...next, for: scheduleKey(routine) });

  if (!routine.enabled) {
    // kill-switch (§6.2/FR-23). What passes while it is off is not owed later (§27.2).
    if (stored?.lastRun !== undefined) {
      const { lastRun, ...rest } = state;
      await save(rest);
    }
    return { ...ref, outcome: "disabled" };
  }

  if (routine.once) {
    if (state.done === true) {
      if (stored?.for === undefined) await save(state); // from here on an edit is noticed
      return { ...ref, outcome: "done" }; // already ran (§10.4)
    }
    let due = routine.at === undefined ? state.seenAt : wallTimeToInstant(routine.at, routine.tz);
    if (due === undefined) {
      // "As soon as possible": remembered first, so that a replay has the same id.
      due = now;
      await save({ ...state, seenAt: now });
    }
    if (!(due <= now)) return { ...ref, outcome: "not-due" };
    const signalId = `routine:${owner}:${id}:once:${new Date(due).toISOString()}`;
    // Never skipped for an unfinished one: there is no next run to make up for it.
    const last = await fire(routine, signalId, now, undefined, deps);
    await save({ done: true, doneAt: now, last }); // after enqueue
    return { ...ref, outcome: outcomeOf(last), signalId };
  }

  // cron: a fresh routine anchors lastRun at discovery (now) and fires at the next
  // future tick — never backfilled (§6.3).
  if (state.lastRun === undefined) {
    await save({ ...state, lastRun: now });
    return { ...ref, outcome: "primed" };
  }
  if (stored?.for === undefined) await save(state);
  const cron = cronFor(routine.schedule, routine.tz);
  const next = cron.nextRun(new Date(state.lastRun))?.getTime();
  if (next === undefined || next > now) return { ...ref, outcome: "not-due" };
  const due = latestDue(cron, next, now);
  const signalId = `routine:${owner}:${id}:${new Date(due).toISOString()}`;
  const last = await fire(routine, signalId, now, state.last, deps);
  await save({ lastRun: due, last }); // after enqueue
  return { ...ref, outcome: outcomeOf(last), signalId };
}

/** "Run now" (§8.5): outside the schedule, whatever the kill-switch says. */
export async function runRoutineNow(
  routine: Routine,
  signalId: string,
  deps: SchedulerDeps,
): Promise<Awaited<ReturnType<SignalRouter["route"]>>> {
  const now = (deps.now ?? Date.now)();
  const result = await deps.router.route(routineSignal(routine, signalId, now));
  const { owner, id } = routine;
  const state = (await deps.state.read(owner, id)) ?? {};
  const before = result.ok ? signalId : state.last?.signalId;
  const last: LastRun = {
    at: now,
    outcome: result.ok ? "sent" : (result.code ?? "failed"),
    manual: true,
    ...(before !== undefined ? { signalId: before } : {}),
  };
  await deps.state.write(owner, id, { ...state, last });
  return result;
}

/** Evaluate every routine once; per-routine failures are isolated and logged. */
export async function tick(
  routines: readonly Routine[],
  deps: SchedulerDeps,
): Promise<TickResult[]> {
  const results: TickResult[] = [];
  for (const routine of routines) {
    try {
      results.push(await tickRoutine(routine, deps));
    } catch (error) {
      deps.log?.(`routine ${routine.owner}/${routine.id}: tick error: ${(error as Error).message}`);
    }
  }
  return results;
}
