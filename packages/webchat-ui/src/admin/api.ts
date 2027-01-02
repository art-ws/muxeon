// The settings endpoints (§26.6). Paths are relative like everywhere (§12.6).

import type { SettingChange, SettingDiff } from "@muxeon/config/browser";
import { ApiError } from "../api";
import type { ApplyStatus, CheckResult, Draft, ServerSettings } from "./model";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await fetch(`api/config${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const parsed = (await reply.json().catch(() => ({}))) as T & { error?: string };
  if (!reply.ok) throw new ApiError(parsed.error ?? `HTTP ${reply.status}`, reply.status);
  return parsed;
}

export interface Version {
  readonly id: string;
  readonly at: number;
  readonly by?: string;
  readonly changes: readonly SettingDiff[];
}

interface Started {
  readonly status: ApplyStatus;
  readonly accessMoves: boolean;
}

export const readSettings = (): Promise<ServerSettings> => call("GET", "");
export const readStatus = (): Promise<{ status: ApplyStatus | null }> => call("GET", "/status");
export const readHistory = (): Promise<{ versions: readonly Version[] }> => call("GET", "/history");
export const check = (draft: Draft): Promise<CheckResult> =>
  call("POST", "/check", { changes: draft.changes, secrets: Object.keys(draft.secrets) });

/** Secrets first: the change refers to them by name. */
export async function apply(revision: string, draft: Draft, wait: boolean): Promise<Started> {
  for (const [name, value] of Object.entries(draft.secrets)) {
    await call("PUT", `/secrets/${encodeURIComponent(name)}`, { value });
  }
  for (const name of draft.kill) await controlAgent(name, "kill");
  const changes: readonly SettingChange[] = draft.changes;
  return call("POST", "/apply", { revision, changes, wait });
}

export const restore = (id: string, revision: string, wait: boolean): Promise<Started> =>
  call("POST", `/history/${encodeURIComponent(id)}/restore`, { revision, wait });
export const steer = (action: "hurry" | "cancel" | "confirm"): Promise<{ status: ApplyStatus }> =>
  call("POST", `/${action}`);
export const controlAgent = (name: string, action: "restart" | "kill"): Promise<unknown> =>
  call("POST", `/agents/${encodeURIComponent(name)}/${action}`);
