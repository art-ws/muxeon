// "Administration" (§26.9, FR-248/FR-249): every setting of the server on one page. The
// edits gather in a draft; nothing changes until "Apply". Settings (the other page) are
// about this browser — these are about everyone.

import type { RefTarget, SettingChange } from "@muxeon/config/browser";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "../i18n-context";
import { IconBack } from "../icons";
import { openHash, toList } from "../nav";
import { loadPref, savePref } from "../prefs";
import { routeHash } from "../route";
import * as api from "./api";
import { Review, StatusLine, isMoving, useApplyStatus } from "./apply";
import { type Editor, EditorContext, useEditor } from "./context";
import { FieldView, ObjectForm } from "./fields";
import { FilesSection, HistorySection } from "./files";
import {
  type ApplyStatus,
  type CheckResult,
  type Draft,
  EMPTY,
  SECTIONS,
  type Section,
  type ServerSettings,
  addChange,
  allFields,
  describeAddress,
  dropChanges,
  evaluate,
  groupDiff,
  rootField,
  usedSecrets,
} from "./model";
import { RecordList, RecordPage } from "./records";
import { RoutinesSection } from "./routines";

/** The draft outlives the page: looking something up in a chat must not lose it. */
let kept: Draft = EMPTY;

const NO_CHECK: CheckResult = {
  problems: [],
  notes: [],
  diff: [],
  busy: [],
  live: false,
  staleSessions: [],
};
const LISTS = ["agents", "groups", "users", "channels", "imports"];

export default function AdminPage(props: {
  section?: string | undefined;
  record?: string | undefined;
  /** Who is looking: the result of a new routine goes to them (§27.11). */
  me?: string | undefined;
}): React.JSX.Element {
  const t = useT();
  const [settings, setSettings] = useState<ServerSettings | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const load = useCallback(async (): Promise<void> => {
    try {
      setSettings(await api.readSettings());
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  useEffect(() => void load(), [load]);
  if (settings === undefined) {
    return (
      <>
        <header className="chat-header">
          <strong>{t("Administration")}</strong>
        </header>
        <div className="settings-body">
          {error !== undefined && <p className="admin-banner bad">{error}</p>}
        </div>
      </>
    );
  }
  return (
    <AdminEditor {...props} settings={settings} reload={load} error={error} onError={setError} />
  );
}

/** Exported for tests: the page over settings that are already here. */
export function AdminEditor(props: {
  settings: ServerSettings;
  section?: string | undefined;
  record?: string | undefined;
  /** Who is looking: the result of a new routine goes to them (§27.11). */
  me?: string | undefined;
  error?: string | undefined;
  reload: () => Promise<void>;
  onError: (error: string | undefined) => void;
  /** The expert view at once, for tests. */
  expert?: boolean;
}): React.JSX.Element {
  const t = useT();
  const { settings, reload, onError } = props;
  const [draft, setDraftState] = useState<Draft>(kept);
  const setDraft = useCallback((next: Draft): void => {
    kept = next;
    setDraftState(next);
  }, []);
  const [expert, setExpert] = useState(() => props.expert ?? loadPref("admin-expert", false));
  const [check, setCheck] = useState<CheckResult>(NO_CHECK);
  const [reviewing, setReviewing] = useState(false);
  const [query, setQuery] = useState("");
  const [newAddress, setNewAddress] = useState<string | undefined>(undefined);

  const ended = useCallback(
    (status: ApplyStatus): void => {
      if (status.phase === "done") setDraft(EMPTY);
      setNewAddress(undefined);
      void reload();
    },
    [reload, setDraft],
  );
  const [status, setStatus] = useApplyStatus(
    isMoving(settings.status) ? settings.status : null,
    ended,
  );
  const result = useMemo(() => evaluate(settings, draft.changes), [settings, draft.changes]);
  const locked = !settings.editable || isMoving(status);
  // A secret typed for a channel that was taken back is not stored for nothing.
  const pending = useMemo((): Draft => {
    const used = new Set(usedSecrets(result.merged));
    const secrets = Object.entries(draft.secrets).filter(([name]) => used.has(name));
    return { ...draft, secrets: Object.fromEntries(secrets) };
  }, [draft, result]);
  const dirty = draft.changes.length > 0 || Object.keys(pending.secrets).length > 0;

  // The server knows rules the page does not (who exists, what resolves): ask it once the
  // typing pauses. An answer to an older draft is dropped.
  useEffect(() => {
    if (!dirty && settings.unapplied.length === 0) return setCheck(NO_CHECK);
    if (isMoving(status)) return;
    let stale = false;
    const timer = setTimeout(() => {
      void api
        .check(pending)
        .then((reply) => {
          if (!stale) setCheck(reply);
        })
        .catch((cause) => {
          if (!stale) onError(cause instanceof Error ? cause.message : String(cause));
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [pending, dirty, settings, status, onError]);

  const options = useCallback(
    (target: RefTarget): readonly string[] => {
      const names = (key: string): string[] => {
        const list = result.merged[key];
        return Array.isArray(list) ? list.map((one) => String(one.name ?? one.type)) : [];
      };
      const categories = (
        result.merged.reactions as { categories?: { name: string }[] } | undefined
      )?.categories;
      const operators = (
        Array.isArray(result.merged.channels) ? result.merged.channels : []
      ).flatMap((channel: { bindOperator?: string }) => channel.bindOperator ?? []);
      return {
        adapter: settings.adapters,
        agent: names("agents"),
        channel: names("channels"),
        group: names("groups"),
        participant: [...names("users"), ...operators, ...names("agents")],
        category: (categories ?? []).map((one) => one.name),
      }[target];
    },
    [result, settings.adapters],
  );
  const open = useCallback((section: string, record?: string): void => {
    openHash(routeHash({ view: "admin", section, ...(record !== undefined ? { record } : {}) }));
  }, []);

  const editor: Editor = {
    settings,
    draft,
    result,
    expert,
    locked,
    problems: [...result.problems, ...check.problems],
    notes: check.notes,
    options,
    open,
    edit: (...changes: readonly SettingChange[]) =>
      setDraft({
        ...kept,
        changes: changes.reduce((all, one) => addChange(settings, all, one), kept.changes),
      }),
    forget: (address) => setDraft({ ...kept, changes: dropChanges(kept.changes, address) }),
    putSecret: (name, value) => {
      const { [name]: _, ...rest } = kept.secrets;
      setDraft({ ...kept, secrets: value === "" ? rest : { ...rest, [name]: value } });
    },
    killOnApply: (agent, kill) => {
      const rest = kept.kill.filter((one) => one !== agent);
      setDraft({ ...kept, kill: kill ? [...rest, agent] : rest });
    },
  };

  const start = async (run: () => Promise<{ status: ApplyStatus; accessMoves: boolean }>) => {
    setReviewing(false);
    try {
      const started = await run();
      if (started.accessMoves) setNewAddress(movedPanel(settings, result.merged));
      setStatus(started.status);
      onError(undefined);
      if (!isMoving(started.status)) ended(started.status);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
      await reload();
    }
  };
  const act = (run: () => Promise<unknown>): void => {
    void run().catch((cause) => onError(cause instanceof Error ? cause.message : String(cause)));
  };

  const sections = SECTIONS.filter((section) => expert || section.expert !== true);
  const current = sections.find((section) => section.id === props.section);
  const shown = current ?? (sections[0] as Section);
  const problems = editor.problems.length;
  const searching = expert && query.trim() !== "";
  const waiting = dirty || settings.unapplied.length > 0;
  return (
    <EditorContext.Provider value={editor}>
      <header className="chat-header admin-header">
        <button
          type="button"
          className={`back-button${props.record !== undefined ? " admin-up" : ""}`}
          aria-label={t("Back")}
          onClick={() => {
            if (props.record !== undefined) open(shown.id);
            else if (current !== undefined) openHash(routeHash({ view: "admin" }));
            else toList();
          }}
        >
          <IconBack size={22} />
        </button>
        <strong className={current === undefined ? undefined : "admin-where"}>
          <span>{t("Administration")}</span>
          {current !== undefined && <span>{t(current.label)}</span>}
        </strong>
        <fieldset className="admin-mode" aria-label={t("View")}>
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              aria-pressed={expert === mode}
              onClick={() => {
                setExpert(mode);
                savePref("admin-expert", mode);
              }}
            >
              {t(mode ? "Expert" : "Simple")}
            </button>
          ))}
        </fieldset>
      </header>
      <div className={`admin${current === undefined ? "" : " picked"}`}>
        <nav className="admin-nav" aria-label={t("Sections")}>
          {expert && (
            <input
              type="search"
              className="settings-select"
              placeholder={t("Find a setting…")}
              aria-label={t("Find a setting…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className="admin-section"
              aria-current={section.id === shown.id ? "page" : undefined}
              onClick={() => {
                setQuery("");
                open(section.id);
              }}
            >
              {t(section.label)}
            </button>
          ))}
        </nav>
        <div className={`admin-main${searching ? " searching" : ""}`}>
          <Banners error={props.error} />
          {status !== null && (
            <StatusLine
              status={status}
              newAddress={newAddress}
              onSteer={(action) =>
                act(async () => {
                  const reply = await api.steer(action);
                  setStatus(reply.status);
                  if (!isMoving(reply.status)) ended(reply.status);
                })
              }
              onRestartAgent={(name) =>
                act(async () => {
                  await api.controlAgent(name, "restart");
                  setStatus({
                    ...status,
                    staleSessions: status.staleSessions.filter((one) => one !== name),
                  });
                })
              }
              onHide={() => setStatus(null)}
            />
          )}
          {searching ? (
            <Found query={query} />
          ) : shown.id === "routines" ? (
            <RoutinesSection record={props.record} me={props.me} />
          ) : props.record !== undefined ? (
            <RecordPage key={props.record} {...splitRecord(props.record)} />
          ) : shown.id === "files" ? (
            <FilesSection />
          ) : shown.id === "history" ? (
            <HistorySection
              onRestore={(id) => void start(() => api.restore(id, settings.revision ?? "", true))}
            />
          ) : (
            shown.keys.map((key) => <RootField key={key} name={key} section={shown.id} />)
          )}
        </div>
      </div>
      {waiting && !isMoving(status) && settings.editable && (
        <footer className="admin-bar">
          <span>
            {t("Changes")}: {groupDiff(check.diff).length || draft.changes.length}
            {problems > 0 && (
              <span className="admin-problem">
                {" "}
                · {t("problems")}: {problems}
              </span>
            )}
          </span>
          <span className="admin-buttons">
            {dirty && (
              <button type="button" className="ghost-button" onClick={() => setDraft(EMPTY)}>
                {t("Discard")}
              </button>
            )}
            <button type="button" className="primary-button" onClick={() => setReviewing(true)}>
              {t("Review and apply")}
            </button>
          </span>
        </footer>
      )}
      {reviewing && (
        <Review
          check={{ ...check, problems: dedupe([...result.problems, ...check.problems]) }}
          tree={result.merged}
          onClose={() => setReviewing(false)}
          onApply={(wait) => void start(() => api.apply(settings.revision ?? "", pending, wait))}
        />
      )}
    </EditorContext.Provider>
  );
}

/** Fields that match the words of the search, wherever they are. */
function Found({ query: words }: { query: string }): React.JSX.Element {
  const t = useT();
  const { result } = useEditor();
  const needle = words.trim().toLowerCase();
  const found = allFields(result.merged)
    .map((one) => ({ ...one, path: describeAddress(one.address, result.merged, t) }))
    .filter(({ path, address, field }) =>
      `${path} ${address} ${t(field.help ?? "")}`.toLowerCase().includes(needle),
    )
    .slice(0, 50);
  return (
    <section className="settings-section">
      {found.length === 0 && <p className="settings-note">{t("Nothing found")}</p>}
      {found.map(({ address, field, path }) => (
        <div key={address}>
          <p className="admin-path">{path}</p>
          <FieldView field={field} address={address} />
        </div>
      ))}
    </section>
  );
}

const dedupe = (problems: CheckResult["problems"]): CheckResult["problems"] => [
  ...new Map(problems.map((one) => [`${one.address} ${one.message}`, one])).values(),
];

function splitRecord(record: string): { root: string; name: string } {
  const cut = record.indexOf("/");
  return { root: record.slice(0, cut), name: record.slice(cut + 1) };
}

/** A root field of the configuration as a block of its section. */
function RootField({ name, section }: { name: string; section: string }): React.JSX.Element | null {
  const t = useT();
  const field = rootField(name);
  const shape = field.shape;
  const { expert } = useEditor();
  if (!expert && field.simple !== true) return null;
  if (LISTS.includes(name)) return <RecordList root={name} section={section} />;
  if (shape.kind === "graph") return <FieldView field={field} address={`/${name}`} />;
  return (
    <section className="settings-section">
      {shape.kind === "object" ? (
        <>
          <h2>{t(field.label)}</h2>
          {field.help !== undefined && <p className="settings-note">{t(field.help)}</p>}
          <ObjectForm shape={shape} address={`/${name}`} />
        </>
      ) : (
        <FieldView field={field} address={`/${name}`} />
      )}
    </section>
  );
}

/** What is wrong with the files themselves, above everything else. */
function Banners({ error }: { error?: string | undefined }): React.JSX.Element {
  const t = useT();
  const { settings } = useEditor();
  return (
    <>
      {error !== undefined && (
        <p className="admin-banner bad" role="alert">
          {t(error)}
        </p>
      )}
      {settings.broken !== undefined && (
        <p className="admin-banner bad" role="alert">
          {t("A settings file cannot be read; the server runs on with the previous settings")}:{" "}
          {settings.broken}
        </p>
      )}
      {!settings.editable && settings.broken === undefined && (
        <p className="admin-banner warn">
          {t("The server was started without the runtime file: look, but nothing can be changed")}
        </p>
      )}
      {settings.unapplied.length > 0 && (
        <p className="admin-banner warn">
          {t("The settings files were changed by hand and are not applied yet")}:{" "}
          {settings.unapplied.length}
        </p>
      )}
      {settings.secretsInGit && (
        <p className="admin-banner warn">
          {t("git would commit the file with secrets — add it to .gitignore")}: state/secrets.json
        </p>
      )}
    </>
  );
}

/** Where the panel moves with this change, as far as the page can tell. */
function movedPanel(
  settings: ServerSettings,
  merged: Readonly<Record<string, unknown>>,
): string | undefined {
  const panels = (Array.isArray(merged.channels) ? merged.channels : []).filter(
    (channel: { type?: string }) => channel.type === "webchat",
  ) as { port?: number; basePath?: string }[];
  const before = evaluate(settings, []).merged.channels;
  const old = JSON.stringify(before);
  const moved = panels.find(
    (panel) => !old.includes(`"port":${panel.port}`) || panel.basePath !== undefined,
  );
  // Behind a proxy the port is not what the browser sees: then there is nothing to offer.
  if (moved?.port === undefined || location.port === "") return undefined;
  const next = `${location.protocol}//${location.hostname}:${moved.port}${moved.basePath ?? ""}/#/admin`;
  return next === location.href.replace(/#.*/, "#/admin") ? undefined : next;
}
