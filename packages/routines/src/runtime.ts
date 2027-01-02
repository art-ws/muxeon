// Scheduler runtime (§6, §6.3): skip-missed priming + the periodic loop the server
// runs. Startup absorbs downtime, then ticks on a cadence and re-scans on a (longer)
// cadence to pick up file edits and the enabled:false kill-switch (FR-23).

import type { Routine } from "./discover";
import { type RescanOptions, rescan } from "./rescan";
import { type SchedulerDeps, currentState, tick } from "./scheduler";
import { cronFor, latestDue } from "./time";

/**
 * Skip-missed (§6.3): if a cron was due during downtime, advance its lastRun to the
 * latest scheduled time ≤ now WITHOUT firing — missed ticks are not caught up
 * (catch-up is OOS-12); the next future tick runs normally. once and fresh cron are
 * left to the tick. Returns true if it absorbed missed ticks.
 */
export async function primeRoutine(routine: Routine, deps: SchedulerDeps): Promise<boolean> {
  if (!routine.enabled || routine.once) return false;
  const now = (deps.now ?? Date.now)();
  const existing = currentState(routine, await deps.state.read(routine.owner, routine.id));
  if (existing.lastRun === undefined) return false; // fresh → the tick anchors it (no backfill)
  const cron = cronFor(routine.schedule, routine.tz);
  const next = cron.nextRun(new Date(existing.lastRun));
  if (next === null || next.getTime() > now) return false; // nothing missed
  const lastRun = latestDue(cron, next.getTime(), now);
  await deps.state.write(routine.owner, routine.id, { ...existing, lastRun });
  return true;
}

/** Prime every routine (skip-missed); returns how many absorbed missed ticks. */
export async function prime(routines: readonly Routine[], deps: SchedulerDeps): Promise<number> {
  let absorbed = 0;
  for (const routine of routines) {
    try {
      if (await primeRoutine(routine, deps)) absorbed += 1;
    } catch (error) {
      deps.log?.(`routine ${routine.owner}/${routine.id}: ${(error as Error).message}`);
    }
  }
  return absorbed;
}

/**
 * Sleep that an abort cuts short. The listener is DETACHED when the timer wins:
 * the signal only fires at stop(), so `{ once: true }` alone would leave one
 * listener per tick on it for the process lifetime (T348 — ~1.7M after 20 days
 * at the 1s cadence, all of it re-marked by every GC).
 */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export interface SchedulerRuntimeOptions extends SchedulerDeps {
  readonly routinesDir: string;
  readonly knownAgents: Iterable<string>;
  /** agent → cwd for the cwd-side discovery (FR-21b, §6.2); absent ⇒ central only. */
  readonly agentCwds?: ReadonlyMap<string, string>;
  /** Tick cadence (NFR-10); default 1000ms. */
  readonly tickIntervalMs?: number;
  /** Re-scan cadence — kill-switch / hot-add latency bound (§6); default 30000ms. */
  readonly rescanIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface SchedulerHandle {
  /** The files have just changed: read them at the next tick, not at the next re-scan. */
  rescan(): void;
  stop(): Promise<void>;
}

/**
 * Start the scheduler loop: re-scan → skip-missed prime (once) → tick/poll, re-scanning
 * on its own cadence. Returns a handle whose stop() ends the loop. Priming runs only at
 * startup (absorbing downtime); a re-scan during uptime refreshes routines + prunes
 * orphans but does NOT re-prime (a due tick fires normally).
 */
export function startScheduler(options: SchedulerRuntimeOptions): SchedulerHandle {
  const tickMs = options.tickIntervalMs ?? 1000;
  const rescanMs = options.rescanIntervalMs ?? 30000;
  const now = options.now ?? Date.now;
  const rescanOpts: RescanOptions = {
    routinesDir: options.routinesDir,
    knownAgents: options.knownAgents,
    state: options.state,
    ...(options.agentCwds !== undefined ? { agentCwds: options.agentCwds } : {}),
  };
  const abort = new AbortController();
  // Default sleep is abortable, so stop() returns promptly instead of waiting out a tick.
  const sleep = options.sleep ?? ((delay: number) => abortableSleep(delay, abort.signal));

  // What is wrong with the files is said once, not at every re-scan (§27.8).
  let said = new Set<string>();
  const refresh = async (): Promise<readonly Routine[]> => {
    const result = await rescan(rescanOpts);
    const wrong = result.skipped.map((s) => `routine skipped: ${s.path}: ${s.reason}`);
    for (const line of wrong) if (!said.has(line)) options.log?.(line);
    said = new Set(wrong);
    return result.routines;
  };

  let lastRescan = 0;
  const loop = (async () => {
    lastRescan = now();
    let routines = await refresh();
    await prime(routines, options); // skip-missed, once (§6.3)
    while (!abort.signal.aborted) {
      await tick(routines, options);
      if (abort.signal.aborted) break;
      await sleep(tickMs);
      if (now() - lastRescan >= rescanMs) {
        lastRescan = now(); // before reading: a change made meanwhile asks again
        routines = await refresh();
      }
    }
  })();

  return {
    rescan: () => {
      lastRescan = Number.NEGATIVE_INFINITY;
    },
    stop: async () => {
      abort.abort();
      await loop.catch(() => undefined);
    },
  };
}
