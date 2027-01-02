// /api/routines… behind the panel (§27.5, FR-256). Who may ask is already decided by the
// panel (an administrator with a live session); here is only what is answered.
//
//   GET    /                        every routine, and the files that are none
//   POST   /check                   {owner, id, routine}  what is wrong, when it would run
//   PUT    /<owner>/<id>            {routine, revision?, to?}  422 with the problems
//   DELETE /<owner>/<id>            {revision}
//   POST   /<owner>/<id>/run
//   POST   /<owner>/<id>/enabled    {enabled}
//   POST   /broken                  {owner, file, text | null, revision}

import type { SettingsGateway } from "@muxeon/webchat";
import { AdminError } from "./error";
import type { Checked, RoutineDraft, RoutinesAdmin } from "./routines";

type Body = Readonly<Record<string, unknown>> | undefined;

const bad = (message: string): AdminError => new AdminError(400, message, "BAD_REQUEST");
const text = (body: Body, key: string): string => {
  const value = body?.[key];
  if (typeof value !== "string") throw bad(`"${key}" must be a string`);
  return value;
};
const maybe = (body: Body, key: string): string | undefined =>
  body?.[key] === undefined ? undefined : text(body, key);

/** An empty optional field of the form is an absent one of the file. */
function draftOf(body: Body): RoutineDraft {
  const routine = body?.routine as Body;
  if (typeof routine !== "object" || routine === null) throw bad('"routine" must be an object');
  const given = (key: string): string | undefined => maybe(routine, key)?.trim() || undefined;
  const fields = { title: given("title"), at: given("at"), tz: given("tz") };
  const people = { target: given("target"), report: given("report") };
  return {
    ...(Object.fromEntries(
      Object.entries({ ...fields, ...people }).filter(([, value]) => value !== undefined),
    ) as Partial<RoutineDraft>),
    schedule: text(routine, "schedule").trim(),
    enabled: routine.enabled !== false,
    body: text(routine, "body"),
  };
}

const answer = (result: Checked) => ({
  status: result.problems.length > 0 ? 422 : 200,
  body: result.problems.length > 0 ? { error: "there are problems", ...result } : result,
});

export function createRoutinesPanel(routines: RoutinesAdmin): SettingsGateway {
  return {
    handle: async ({ method, path, body }) => {
      try {
        const [owner, id, action] = path.split("/").slice(1).map(decodeURIComponent);
        if (path === "" && method === "GET") return { status: 200, body: await routines.view() };
        if (path === "/check" && method === "POST") {
          const result = await routines.check(text(body, "owner"), text(body, "id"), draftOf(body));
          return { status: 200, body: result };
        }
        if (path === "/broken" && method === "POST") {
          const fixed = body?.text === null ? null : text(body, "text");
          const revision = text(body, "revision");
          return answer(
            await routines.repair(text(body, "owner"), text(body, "file"), fixed, revision),
          );
        }
        if (owner !== undefined && id !== undefined) {
          if (action === undefined && method === "PUT") {
            const options = { revision: maybe(body, "revision"), to: maybe(body, "to") };
            return answer(await routines.save(owner, id, draftOf(body), options));
          }
          if (action === undefined && method === "DELETE") {
            return { status: 200, body: await routines.delete(owner, id, text(body, "revision")) };
          }
          if (action === "run" && method === "POST") {
            return { status: 200, body: await routines.runOnce(owner, id) };
          }
          if (action === "enabled" && method === "POST") {
            if (typeof body?.enabled !== "boolean") throw bad('"enabled" must be true or false');
            return { status: 200, body: await routines.setEnabled(owner, id, body.enabled) };
          }
        }
        return { status: 404, body: { error: "not found" } };
      } catch (error) {
        if (!(error instanceof AdminError)) throw error;
        return { status: error.status, body: { error: error.message, code: error.code } };
      }
    },
  };
}
