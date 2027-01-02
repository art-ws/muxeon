// The routine endpoints (§27.5). Unlike a setting a routine is saved at once, so a refusal
// carries what is wrong with each field.

import { ApiError } from "../api";

export interface Problem {
  readonly field: string;
  readonly message: string;
}

export interface Routine {
  readonly id: string;
  readonly owner: string;
  readonly title?: string;
  readonly target: string;
  readonly report?: string;
  readonly schedule: string;
  readonly at?: string;
  readonly tz?: string;
  readonly enabled: boolean;
  readonly body: string;
  readonly place: "server" | "agent";
  /** A file of the server in place of the agent's own. */
  readonly covers: boolean;
  readonly orphan: boolean;
  readonly extras: boolean;
  readonly revision: string;
  readonly next: readonly number[];
  readonly problems: readonly Problem[];
  readonly state: {
    readonly done?: boolean;
    readonly last?: { readonly at: number; readonly outcome: string; readonly manual?: boolean };
  } | null;
}

export interface Broken {
  readonly owner: string;
  readonly file: string;
  readonly place: "server" | "agent";
  readonly reason: string;
  readonly text: string;
  readonly revision: string;
}

export interface Routines {
  readonly routines: readonly Routine[];
  readonly broken: readonly Broken[];
}

export type Fields = Pick<
  Routine,
  "title" | "report" | "schedule" | "at" | "tz" | "enabled" | "body"
> & { readonly target?: string };

export interface Checked {
  readonly problems: readonly Problem[];
  readonly next: readonly number[];
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await fetch(`api/routines${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const parsed = (await reply.json().catch(() => ({}))) as T & {
    error?: string;
    code?: string;
    problems?: unknown;
  };
  // Problems are an answer, not a failure: the form shows each at its field.
  if (!reply.ok && parsed.problems === undefined) {
    throw new ApiError(parsed.error ?? `HTTP ${reply.status}`, reply.status, parsed.code);
  }
  return parsed;
}

const at = (owner: string, id: string): string =>
  `/${encodeURIComponent(owner)}/${encodeURIComponent(id)}`;

export const readRoutines = (): Promise<Routines> => call("GET", "");
export const checkRoutine = (owner: string, id: string, routine: Fields): Promise<Checked> =>
  call("POST", "/check", { owner, id, routine });
export const saveRoutine = (
  owner: string,
  id: string,
  routine: Fields,
  more: { revision?: string; to?: string },
): Promise<Checked> => call("PUT", at(owner, id), { routine, ...more });
export const deleteRoutine = ({ owner, id, revision }: Routine): Promise<unknown> =>
  call("DELETE", at(owner, id), { revision });
export const runRoutine = ({ owner, id }: Routine): Promise<unknown> =>
  call("POST", `${at(owner, id)}/run`);
export const switchRoutine = ({ owner, id }: Routine, enabled: boolean): Promise<unknown> =>
  call("POST", `${at(owner, id)}/enabled`, { enabled });
export const repairFile = (
  { owner, file, revision }: Broken,
  text: string | null,
): Promise<Checked> => call("POST", "/broken", { owner, file, revision, text });
