// Routines for the operator (§8.5, §27.5, FR-20/FR-23/FR-256): what there is, what is wrong
// with it, and every change — for the CLI and for the panel alike. Files are the source of
// truth (§6.2): a change is an atomic write of one file in the server's folder, and the
// scheduler is told to read anew. An agent's own folder is never written to (§27.7).
//
// "Run now" is a manual fire OUTSIDE the schedule: it ignores enabled:false and never
// touches done/lastRun (§10.4 governs autoruns only).

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type Routine,
  type RoutineSpec,
  type RoutineState,
  type SchedulerDeps,
  type SkippedRoutine,
  agentRoutinesDir,
  currentState,
  deleteRoutineFile,
  formatRoutine,
  hasExtras,
  nextRuns,
  parseFrontmatter,
  runRoutineNow,
  scanOwnerDir,
  semanticError,
  setEnabledInContent,
  wallTimeToInstant,
  writeRoutineFile,
} from "@muxeon/routines";
import { AdminError } from "./error";

export interface RoutineSummary {
  readonly id: string;
  readonly title?: string;
  readonly owner: string;
  readonly target: string;
  readonly report?: string;
  readonly schedule: string;
  readonly enabled: boolean;
  readonly at?: string;
  readonly tz?: string;
  /** Whose folder the file is in: the server's or the agent's own (§27.7). */
  readonly place: "server" | "agent";
  readonly state: RoutineState | null;
}

/** Something a person has to change before the routine can work; `field` is where. */
export interface RoutineProblem {
  readonly field:
    | "owner"
    | "id"
    | "title"
    | "schedule"
    | "at"
    | "tz"
    | "target"
    | "report"
    | "body";
  readonly message: string;
}

export interface RoutineView extends RoutineSummary {
  readonly body: string;
  /** The server's file stands in for one the agent has under the same id. */
  readonly covers: boolean;
  /** Its agent is not in the configuration any more (§27.8). */
  readonly orphan: boolean;
  /** The file has a comment or a field of its own that saving here would lose. */
  readonly extras: boolean;
  /** The file as it was read; a write that names another one is refused. */
  readonly revision: string;
  /** The nearest runs, unix ms. */
  readonly next: readonly number[];
  readonly problems: readonly RoutineProblem[];
}

/** A file that is no routine: why, and its text to put right. */
export interface BrokenRoutine {
  readonly owner: string;
  readonly file: string;
  readonly place: "server" | "agent";
  readonly reason: string;
  readonly text: string;
  readonly revision: string;
}

/** What a form sends: a routine without its file. */
export type RoutineDraft = Omit<RoutineSpec, "id" | "once">;

export interface RoutinesAdmin {
  list(owner?: string): Promise<RoutineSummary[]>;
  get(owner: string, id: string): Promise<RoutineSummary & { body: string }>;
  put(owner: string, id: string, content: string): Promise<{ owner: string; id: string }>;
  delete(owner: string, id: string, revision?: string): Promise<{ deleted: true }>;
  setEnabled(owner: string, id: string, enabled: boolean): Promise<{ enabled: boolean }>;
  runOnce(owner: string, id: string): Promise<{ id: string; queued: true; target: string }>;
  /** Everything there is, broken files included. */
  view(): Promise<{ routines: RoutineView[]; broken: BrokenRoutine[] }>;
  /** What would be wrong with this routine, and when it would run. */
  check(owner: string, id: string, draft: RoutineDraft): Promise<Checked>;
  /**
   * Creates (`revision` absent) or replaces a routine; another `to` hands it to that agent.
   * Nothing is written while there are problems.
   */
  save(
    owner: string,
    id: string,
    draft: RoutineDraft,
    options: { readonly revision?: string | undefined; readonly to?: string | undefined },
  ): Promise<Checked>;
  /** Puts a broken file right, or deletes it (`text` null). */
  repair(owner: string, file: string, text: string | null, revision: string): Promise<Checked>;
}

export interface Checked {
  readonly problems: readonly RoutineProblem[];
  readonly next: readonly number[];
}

export interface RoutinesAdminDeps extends Omit<SchedulerDeps, "log"> {
  /** Central routines base, <config_dir>/routines (§6.2). */
  readonly routinesDir: string;
  /** The configured agents and their own folders, if they have one. */
  readonly agents: () => readonly { readonly name: string; readonly cwd?: string | undefined }[];
  readonly canDeliver: (from: string, to: string) => boolean;
  /** A group or a tag: many recipients, and no answer comes back (§15.4). */
  readonly isBroadcast: (name: string) => boolean;
  /** The files have changed. */
  readonly changed?: () => void;
}

interface Entry extends Routine {
  readonly place: "server" | "agent";
  readonly covers: boolean;
  readonly orphan: boolean;
}

const revisionOf = (text: string): string => Bun.hash(text).toString(36);
const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // gone since the scan
  }
};

export function createRoutinesAdmin(deps: RoutinesAdminDeps): RoutinesAdmin {
  const now = deps.now ?? Date.now;

  const collect = (): { entries: Entry[]; broken: (SkippedRoutine & Pick<Entry, "place">)[] } => {
    const entries: Entry[] = [];
    const broken: (SkippedRoutine & Pick<Entry, "place">)[] = [];
    const agents = deps.agents();
    const own = new Map<string, Routine[]>();
    for (const { name, cwd } of agents) {
      if (cwd === undefined) continue;
      const scanned = scanOwnerDir(agentRoutinesDir(cwd), name);
      own.set(name, scanned.routines);
      broken.push(...scanned.skipped.map((one) => ({ ...one, place: "agent" as const })));
    }
    const central = new Set<string>();
    for (const owner of ownersIn(deps.routinesDir)) {
      const scanned = scanOwnerDir(join(deps.routinesDir, owner), owner);
      broken.push(...scanned.skipped.map((one) => ({ ...one, place: "server" as const })));
      for (const routine of scanned.routines) {
        central.add(`${owner}/${routine.id}`);
        entries.push({
          ...routine,
          place: "server",
          covers: own.get(owner)?.some((one) => one.id === routine.id) ?? false,
          orphan: !agents.some((agent) => agent.name === owner),
        });
      }
    }
    for (const routine of [...own.values()].flat()) {
      if (central.has(`${routine.owner}/${routine.id}`)) continue; // the server's copy wins (§6.2)
      entries.push({ ...routine, place: "agent", covers: false, orphan: false });
    }
    return { entries, broken };
  };

  const entryOf = (owner: string, id: string): Entry | undefined =>
    collect().entries.find((one) => one.owner === owner && one.id === id);
  const find = (owner: string, id: string): Entry => {
    const entry = entryOf(owner, id);
    if (entry === undefined) {
      throw new AdminError(404, `no routine "${id}" for owner "${owner}"`, "UNKNOWN_ROUTINE");
    }
    return entry;
  };

  // §8.7/§10.11: a write derives a FILENAME from the id, so the id must be a single
  // safe path segment — otherwise "../x" (or an URL-encoded variant) would move
  // the write outside <routinesDir>/<owner>/.
  const SAFE_ROUTINE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  const pathFor = (owner: string, id: string): string => {
    if (!deps.agents().some((agent) => agent.name === owner)) {
      throw new AdminError(400, `unknown owner "${owner}" (not a configured agent)`, "BAD_OWNER");
    }
    if (!SAFE_ROUTINE_ID.test(id) || id.includes("..")) {
      throw new AdminError(
        400,
        `routine id must be a safe name ([A-Za-z0-9._-], no leading dot, no "..")`,
        "BAD_ROUTINE",
      );
    }
    return join(deps.routinesDir, owner, `${id}.md`);
  };

  const write = async (path: string, content: string): Promise<void> => {
    await writeRoutineFile(path, content);
    deps.changed?.();
  };

  /** What keeps a routine from working as it is meant to (§27.5). */
  const problemsOf = (
    routine: Omit<RoutineSpec, "id" | "enabled">,
    owner: string,
  ): RoutineProblem[] => {
    const problems: RoutineProblem[] = [];
    const say = (field: RoutineProblem["field"], message: string): void =>
      void problems.push({ field, message });
    const { tz, at, once, schedule, body, report } = routine;
    const target = routine.target ?? owner;
    if (!deps.agents().some((agent) => agent.name === owner))
      say("owner", "there is no such agent");
    if (body.trim() === "") say("body", "say what to do");
    const wrong = semanticError({ schedule, once, ...(tz ? { tz } : {}), ...(at ? { at } : {}) });
    if (wrong !== null) {
      say(wrong.startsWith("invalid timezone") ? "tz" : once ? "at" : "schedule", wrong);
    } else if (!once && nextRuns(routine, now(), 1).length === 0) {
      say("schedule", "this time never comes");
    }
    if (!deps.canDeliver(owner, target)) say("target", "there is no connection");
    if (report !== undefined) {
      if (deps.isBroadcast(target)) say("report", "a group does not answer");
      else if (report === target) say("report", "the one who does the work is no recipient");
      else if (deps.isBroadcast(report) || !deps.canDeliver(target, report)) {
        say("report", "there is no connection");
      }
    }
    return problems;
  };

  /** A one-off whose hour is gone would run at once: that is not what was asked for. */
  const passed = async (routine: RoutineSpec, existing: Entry | undefined) => {
    if (!routine.once || routine.at === undefined || !routine.enabled) return false;
    if (wallTimeToInstant(routine.at, routine.tz) > now()) return false;
    if (existing === undefined) return true;
    const stored = await deps.state.read(existing.owner, existing.id);
    return currentState({ ...existing, ...routine }, stored).done !== true;
  };

  const checked = async (
    owner: string,
    spec: RoutineSpec,
    existing: Entry | undefined,
  ): Promise<Checked> => {
    const problems = problemsOf(spec, owner);
    const timeWrong = problems.some(({ field }) => ["schedule", "at", "tz"].includes(field));
    if (!timeWrong && (await passed(spec, existing))) {
      problems.push({ field: "at", message: "this time has already passed" });
    }
    return { problems, next: timeWrong ? [] : nextRuns(spec, now(), 3) };
  };

  const summarize = async (routine: Entry): Promise<RoutineSummary> => ({
    id: routine.id,
    ...(routine.title !== undefined ? { title: routine.title } : {}),
    owner: routine.owner,
    target: routine.target,
    ...(routine.report !== undefined ? { report: routine.report } : {}),
    schedule: routine.schedule,
    enabled: routine.enabled,
    ...(routine.at !== undefined ? { at: routine.at } : {}),
    ...(routine.tz !== undefined ? { tz: routine.tz } : {}),
    place: routine.place,
    state: await deps.state.read(routine.owner, routine.id),
  });

  const viewOf = async (entry: Entry): Promise<RoutineView> => {
    const text = readText(entry.source);
    const summary = await summarize(entry);
    const state = currentState(entry, summary.state);
    const waits = entry.enabled && !entry.orphan && state.done !== true;
    return {
      ...summary,
      state: summary.state === null ? null : state,
      body: entry.body,
      covers: entry.covers,
      orphan: entry.orphan,
      extras: text !== "" && hasExtras(text),
      revision: revisionOf(text),
      next: waits ? nextRuns(entry, now(), 3) : [],
      problems: problemsOf(entry, entry.owner),
    };
  };

  const conflict = (what: string): AdminError => new AdminError(409, what, "CONFLICT");
  const sameFile = (path: string, revision: string | undefined): void => {
    if (revision !== undefined && revisionOf(readText(path)) !== revision) {
      throw conflict("the file has changed since it was read");
    }
  };

  return {
    list: async (owner) =>
      Promise.all(
        collect()
          .entries.filter((one) => !one.orphan && (owner === undefined || one.owner === owner))
          .map(summarize),
      ),

    get: async (owner, id) => {
      const routine = find(owner, id);
      return { ...(await summarize(routine)), body: routine.body };
    },

    put: async (owner, id, content) => {
      const path = pathFor(owner, id);
      let spec: RoutineSpec;
      try {
        spec = parseFrontmatter(content);
      } catch (error) {
        throw new AdminError(
          400,
          `invalid routine file: ${error instanceof Error ? error.message : String(error)}`,
          "BAD_ROUTINE",
        );
      }
      if (spec.id !== id) {
        throw new AdminError(400, `frontmatter id "${spec.id}" must equal "${id}"`, "BAD_ROUTINE");
      }
      const problems = problemsOf(spec, owner);
      if (problems.length > 0) {
        const said = problems.map(({ field, message }) => `${field}: ${message}`).join("; ");
        throw new AdminError(400, `invalid routine: ${said}`, "BAD_ROUTINE");
      }
      const existing = entryOf(owner, id);
      if (existing === undefined) await deps.state.remove(owner, id); // a new one, not the old one
      await write(existing?.place === "server" ? existing.source : path, content);
      return { owner, id };
    },

    delete: async (owner, id, revision) => {
      const entry = find(owner, id);
      if (entry.place === "agent") {
        throw conflict("the file is in the agent's own folder — disable the routine instead");
      }
      sameFile(entry.source, revision);
      await deleteRoutineFile(entry.source);
      deps.changed?.();
      return { deleted: true };
    },

    setEnabled: async (owner, id, enabled) => {
      const entry = find(owner, id);
      if (enabled && (await passed({ ...entry, enabled }, entry))) {
        throw new AdminError(422, "this time has already passed", "PASSED");
      }
      const content = setEnabledInContent(readText(entry.source), enabled);
      // An agent's own file stays as it is: the server's copy takes its place (§27.7).
      await write(entry.place === "server" ? entry.source : pathFor(owner, id), content);
      return { enabled };
    },

    runOnce: async (owner, id) => {
      const routine = find(owner, id); // enabled:false is ignored by design (§8.5)
      const signalId = `routine:${owner}:${id}:run:${randomUUID()}`;
      const result = await runRoutineNow(routine, signalId, deps);
      if (!result.ok) {
        if (result.code === "UNKNOWN_PEER") {
          throw new AdminError(404, `unknown target "${routine.target}"`, result.code);
        }
        if (result.code === "WIP_LIMIT") {
          // Backpressure (FR-104): Too Many Requests — the target's queue is full.
          throw new AdminError(
            429,
            `"${routine.target}" is at its WIP limit (${result.limit}); ${result.depth} in flight`,
            result.code,
          );
        }
        // Pause (§16.2, FR-117): a state conflict — 409, and the run is discarded.
        if (result.code === "AGENT_PAUSED") {
          throw new AdminError(
            409,
            `"${routine.target}" is paused — the run was discarded (§16.2)`,
            result.code,
          );
        }
        throw new AdminError(
          403,
          `no topology edge ${routine.owner} — ${routine.target}`,
          result.code,
        );
      }
      return { id: signalId, queued: true, target: routine.target };
    },

    view: async () => {
      const { entries, broken } = collect();
      return {
        routines: await Promise.all(entries.map(viewOf)),
        broken: broken.map(({ owner, path, reason, place }) => {
          const text = readText(path);
          return { owner, file: basename(path), place, reason, text, revision: revisionOf(text) };
        }),
      };
    },

    check: (owner, id, draft) =>
      checked(owner, { ...draft, id, once: draft.schedule === "once" }, entryOf(owner, id)),

    save: async (owner, id, draft, { revision, to = owner }) => {
      const spec: RoutineSpec = { ...draft, id, once: draft.schedule === "once" };
      const path = pathFor(to, id);
      const entry = entryOf(owner, id);
      const moves = to !== owner;
      if (revision === undefined ? entry !== undefined : entry === undefined) {
        throw conflict(entry === undefined ? "the routine is gone" : "this name is taken");
      }
      if (entry !== undefined) sameFile(entry.source, revision);
      const inPlace = entry?.place === "server" && !moves;
      if (!inPlace && (existsSync(path) || (moves && entryOf(to, id) !== undefined))) {
        throw conflict("this name is taken");
      }
      const result = await checked(to, spec, moves ? undefined : entry);
      if (result.problems.length > 0) return result;
      if (entry === undefined || moves) await deps.state.remove(to, id); // nothing of a namesake
      await write(inPlace ? entry.source : path, formatRoutine(spec));
      if (moves && entry?.place === "server") {
        await deleteRoutineFile(entry.source);
        deps.changed?.();
      }
      return result;
    },

    repair: async (owner, file, text, revision) => {
      const broken = collect().broken.find(
        (one) => one.place === "server" && one.owner === owner && basename(one.path) === file,
      );
      if (broken === undefined) throw conflict("the file has changed since it was read");
      sameFile(broken.path, revision);
      if (text === null) {
        await deleteRoutineFile(broken.path);
        deps.changed?.();
        return { problems: [], next: [] };
      }
      let spec: RoutineSpec;
      try {
        spec = parseFrontmatter(text);
      } catch (error) {
        return { problems: [{ field: "body", message: (error as Error).message }], next: [] };
      }
      const other = entryOf(owner, spec.id);
      const taken = other !== undefined && other.source !== broken.path;
      const result = await checked(owner, spec, undefined);
      const problems: RoutineProblem[] = taken
        ? [...result.problems, { field: "id", message: "this name is taken" }]
        : [...result.problems];
      if (problems.length === 0) await write(broken.path, text);
      return { ...result, problems };
    },
  };
}

function ownersIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return []; // nobody made a routine yet
  }
}
