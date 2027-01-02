// Time helpers for the scheduler (§6.3). cron/`at` are computed in the routine's tz
// (default UTC). croner owns DST-aware cron (spring gaps skipped, fall folds run once);
// this module covers the one-shot `at` wall-clock → instant conversion and the cron
// factory. (T27 layers skip-missed and orphan logic on top.)

import { Cron } from "croner";

/** A croner Cron for `schedule` in `tz` (default UTC — croner's own default is the machine's). */
export function cronFor(schedule: string, tz = "UTC"): Cron {
  return new Cron(schedule, { timezone: tz });
}

/**
 * Of the runs that came due since `next`, the last one not later than `now` (§27.2): a
 * machine that slept, or a gap, earns one run and not all of them.
 */
export function latestDue(cron: Cron, next: number, now: number): number {
  try {
    // croner leaves out the second of its reference; one second later includes ours.
    const latest = cron.previousRuns(1, new Date(now + 1000))[0]?.getTime();
    return latest !== undefined && latest > next && latest <= now ? latest : next;
  } catch {
    return next; // croner fails on a pattern with nothing behind it, such as February 29
  }
}

/** When `routine` runs next after `after`: at most `count` instants, none for a past one-off. */
export function nextRuns(
  routine: { schedule: string; once: boolean; at?: string; tz?: string },
  after: number,
  count: number,
): number[] {
  if (!routine.once) {
    return cronFor(routine.schedule, routine.tz)
      .nextRuns(count, new Date(after))
      .map((run) => run.getTime());
  }
  const at = routine.at === undefined ? after : wallTimeToInstant(routine.at, routine.tz);
  return at >= after ? [at] : [];
}

const HAS_OFFSET = /[zZ]$|[+-]\d{2}:?\d{2}$/;

/**
 * Interpret an `at` time (§6.1) as a unix-ms instant. A value with a Z/offset is
 * absolute; a bare local time is read as wall-clock in `tz`, a bare date as its midnight.
 * Returns NaN if unparseable.
 */
export function wallTimeToInstant(at: string, tz = "UTC"): number {
  if (/[T ]/.test(at) && HAS_OFFSET.test(at)) return Date.parse(at);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(at);
  if (m === null || Number.isNaN(Date.parse(at))) return Number.NaN;
  const [, Y = "", Mo = "", D = "", H = "0", Mi = "0", S = "0"] = m;
  // Take the fields as if UTC, then subtract the tz's offset at that instant.
  const asIfUtc = Date.UTC(Number(Y), Number(Mo) - 1, Number(D), Number(H), Number(Mi), Number(S));
  // …then once more at the instant found: the offset may change in between (DST).
  return asIfUtc - tzOffsetMs(asIfUtc - tzOffsetMs(asIfUtc, tz), tz);
}

/** The tz's offset from UTC (ms) at a given instant: (local wall time) − (utc wall time). */
export function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asLocal = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asLocal - utcMs;
}
