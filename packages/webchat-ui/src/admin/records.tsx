// Agents, people and channels (§26.9): a list, a form for the chosen one, and the short
// way to add one — the only place where the page knows more than the registry, because
// "add an agent" is a task, not a field.

import {
  type KeyedShape,
  type RefTarget,
  type SettingChange,
  dropReferences,
  joinPointer,
  keyOf,
  readAt,
  recordShape,
} from "@muxeon/config/browser";
import { useState } from "react";
import { useT } from "../i18n-context";
import { useEditor } from "./context";
import {
  Line,
  Named,
  NeighbourList,
  ObjectForm,
  ProblemDot,
  Switch,
  TextInput,
  useNodes,
} from "./fields";
import { SECTIONS, rootField, startCommand } from "./model";
import { AgentRoutines, useRoutines } from "./routines";

type Dict = Readonly<Record<string, unknown>>;

/** What each root list is called from elsewhere — for references and for "talks to". */
const TARGET: Readonly<Record<string, RefTarget>> = {
  agents: "agent",
  users: "participant",
  groups: "group",
  channels: "channel",
};
const ADD_LABEL: Readonly<Record<string, string>> = {
  agents: "Add an agent",
  users: "Add a person",
  groups: "Add a group",
  channels: "Add a channel",
  imports: "Add a server",
};

function recordsOf(root: string, tree: Dict): { key: string; record: Dict }[] {
  const shape = rootField(root).shape as KeyedShape;
  const list = tree[root];
  return (Array.isArray(list) ? (list as Dict[]) : []).flatMap((record) => {
    const key = keyOf(shape, record);
    return key === undefined ? [] : [{ key, record }];
  });
}

/** The list of a root section; choosing a record opens its page. */
export function RecordList({
  root,
  section,
}: { root: string; section: string }): React.JSX.Element {
  const t = useT();
  const { result, settings, open, locked } = useEditor();
  const [adding, setAdding] = useState(false);
  const field = rootField(root);
  const records = recordsOf(root, result.merged);
  const states = new Map(settings.agents.map((agent) => [agent.name, agent.status]));
  return (
    <section className="settings-section">
      <h2>{t(field.label)}</h2>
      {records.length === 0 && <p className="settings-note">{t("Nothing here yet")}</p>}
      {records.map(({ key, record }) => (
        <button
          type="button"
          key={key}
          className="admin-item"
          onClick={() => open(section, `${root}/${key}`)}
        >
          <span className="admin-item-name">
            {typeof record.title === "string" ? record.title : key}
            <ProblemDot address={joinPointer(`/${root}`, key)} />
          </span>
          <span className="settings-hint">
            {[
              typeof record.title === "string" ? key : undefined,
              root === "users" ? t(String(record.role ?? "user")) : record.type,
              root === "agents" ? t(states.get(key) ?? "new") : undefined,
            ]
              .filter((part) => part !== undefined && part !== key)
              .join(" · ")}
          </span>
        </button>
      ))}
      {adding ? (
        <AddRecord
          root={root}
          onDone={(key) => {
            setAdding(false);
            if (key !== undefined) open(section, `${root}/${key}`);
          }}
        />
      ) : (
        <button
          type="button"
          className="ghost-button"
          disabled={locked}
          onClick={() => setAdding(true)}
        >
          + {t(ADD_LABEL[root] ?? "Add")}
        </button>
      )}
    </section>
  );
}

/** One record: its fields, who it talks to, and the way out of the configuration. */
export function RecordPage({ root, name }: { root: string; name: string }): React.JSX.Element {
  const t = useT();
  const { result } = useEditor();
  const shape = rootField(root).shape as KeyedShape;
  const address = joinPointer(`/${root}`, name);
  const record = readAt(result.merged, address) as Dict | undefined;
  const fields = record === undefined ? undefined : recordShape(shape.item, record);
  if (record === undefined || fields === undefined) {
    return (
      <section className="settings-section">
        <p className="settings-note">{t("There is no such record")}</p>
      </section>
    );
  }
  // The key names the record and never changes (§26.9), so it is a heading, not a field.
  const fixed = [shape.key, ...(shape.fallback !== undefined ? [shape.fallback] : [])];
  return (
    <section className="settings-section">
      <h2 className="admin-title">{name}</h2>
      <p className="settings-note">
        {typeof record.type === "string" ? `${t("Type")}: ${record.type}. ` : ""}
        {t("The name cannot be changed")}
      </p>
      <ObjectForm shape={fields} address={address} skip={root === "agents" ? [shape.key] : fixed} />
      {(root === "agents" || root === "users") && <NeighbourList name={name} />}
      {root === "agents" && <AgentRoutines name={name} />}
      <RemoveRecord root={root} name={name} />
    </section>
  );
}

function RemoveRecord({ root, name }: { root: string; name: string }): React.JSX.Element {
  const t = useT();
  const { result, settings, edit, locked, killOnApply, open } = useEditor();
  const [asking, setAsking] = useState(false);
  const running = settings.agents.some(
    (agent) => root === "agents" && agent.name === name && agent.status !== "down",
  );
  const [kill, setKill] = useState(false);
  const along = dropReferences(result.merged, TARGET[root] ?? "participant", name);
  const { list } = useRoutines();
  const routines = (list?.routines ?? []).filter((one) => root === "agents" && one.owner === name);
  if (!asking) {
    return (
      <button
        type="button"
        className="ghost-button danger"
        disabled={locked}
        onClick={() => setAsking(true)}
      >
        {t("Remove")}
      </button>
    );
  }
  const counts = {
    "its connections": along.filter((one) => place(one).startsWith("/topology")).length,
    "its rights": along.filter((one) => place(one).includes("Grants")).length,
    "mentions elsewhere": along.filter((one) => !/^\/(topology|.*Grants)/.test(place(one))).length,
  };
  return (
    <div className="admin-confirm">
      <p>
        {t("Remove")} “{name}”?
      </p>
      {along.length > 0 && (
        <p className="settings-note">
          {t("Goes along")}:{" "}
          {Object.entries(counts)
            .filter(([, count]) => count > 0)
            .map(([what]) => t(what))
            .join(", ")}
        </p>
      )}
      {routines.length > 0 && (
        <p className="settings-note">
          {t("Its routines stop, the files stay")}:{" "}
          {routines.map((one) => one.title ?? one.id).join(", ")}
        </p>
      )}
      {root !== "channels" && root !== "groups" && (
        <p className="settings-note">{t("Messages and the queue stay on the disk")}</p>
      )}
      {running && (
        <label className="admin-tick">
          <input
            type="checkbox"
            checked={kill}
            onChange={(event) => setKill(event.target.checked)}
          />
          {t("Also end its session")}
        </label>
      )}
      <span className="admin-buttons">
        <button type="button" className="ghost-button" onClick={() => setAsking(false)}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          className="ghost-button danger armed"
          onClick={() => {
            edit({ op: "remove", address: joinPointer(`/${root}`, name) }, ...along);
            killOnApply(name, kill);
            open(sectionOf(root));
          }}
        >
          {t("Remove")}
        </button>
      </span>
    </div>
  );
}

const place = (change: SettingChange): string => ("address" in change ? change.address : "");
const sectionOf = (root: string): string =>
  SECTIONS.find((section) => section.keys.includes(root))?.id ?? "general";

// ---- adding ---------------------------------------------------------------------------

/** Names go into addresses, file names and tmux targets: no spaces, dots or colons. */
const GOOD_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;

interface NewRecord {
  name: string;
  /** Agent type, or the kind of a channel. */
  kind: string;
  title: string;
  command: string;
  cwd: string;
  auto: boolean;
  password: string;
  admin: boolean;
  neighbours: readonly string[];
  channels: readonly string[];
}

function AddRecord(props: { root: string; onDone: (key?: string) => void }): React.JSX.Element {
  const t = useT();
  const { root } = props;
  const { result, settings, edit, options } = useEditor();
  const nodes = useNodes();
  const kinds = root === "agents" ? settings.adapters : Object.keys(channelCases());
  const panels = ((result.merged.channels as Dict[] | undefined) ?? [])
    .filter((channel) => channel.type === "webchat")
    .map((channel) => String(channel.name ?? channel.type));
  const [data, setData] = useState<NewRecord>(() => ({
    name: "",
    kind: root === "agents" ? "" : "telegram",
    title: "",
    command: "",
    cwd: "",
    auto: true,
    password: "",
    admin: false,
    // An agent is there for people, a person comes for the agents.
    neighbours:
      root === "users"
        ? options("agent")
        : options("participant").filter((name) => !options("agent").includes(name)),
    channels: panels,
  }));
  const patch = (part: Partial<NewRecord>): void => setData({ ...data, ...part });
  const names = new Set([...nodes, ...recordsOf(root, result.merged).map(({ key }) => key)]);
  const name = root === "channels" && data.name === "" ? data.kind : data.name.trim();
  const problem =
    data.name !== "" && !GOOD_NAME.test(data.name.trim())
      ? "Letters, digits, - and _ only"
      : names.has(name)
        ? "This name is taken"
        : undefined;
  const ready =
    problem === undefined &&
    name !== "" &&
    (root !== "agents" || (data.kind !== "" && startCommand(data.kind, data.command).length > 0)) &&
    (root !== "users" || data.password !== "");
  return (
    <div className="admin-confirm">
      {(root === "agents" || root === "channels") && (
        <Line label={t(root === "agents" ? "What to run" : "Kind")}>
          <select
            className="settings-select"
            aria-label={t(root === "agents" ? "What to run" : "Kind")}
            value={data.kind}
            onChange={(event) => patch({ kind: event.target.value })}
          >
            {data.kind === "" && <option value="">—</option>}
            {kinds.map((kind) => (
              <option key={kind}>{kind}</option>
            ))}
          </select>
        </Line>
      )}
      <Line label={t("Name")} problem={problem === undefined ? undefined : t(problem)}>
        <TextInput
          label={t("Name")}
          text={data.name}
          placeholder={root === "channels" ? data.kind : ""}
          commit={(text) => patch({ name: text })}
        />
      </Line>
      {(root === "agents" || root === "users") && (
        <Line label={t("Display name")}>
          <TextInput
            label={t("Display name")}
            text={data.title}
            commit={(title) => patch({ title })}
          />
        </Line>
      )}
      {root === "agents" && (
        <>
          <Line label={t("Working folder")}>
            <TextInput
              label={t("Working folder")}
              text={data.cwd}
              commit={(cwd) => patch({ cwd })}
            />
          </Line>
          <Line label={t("Start command")}>
            <TextInput
              label={t("Start command")}
              mono
              text={data.command}
              placeholder={startCommand(data.kind, "").join(" ")}
              commit={(command) => patch({ command })}
            />
          </Line>
          <Line label={t("Start with the server")}>
            <Switch
              label={t("Start with the server")}
              on={data.auto}
              onChange={(auto) => patch({ auto })}
            />
          </Line>
        </>
      )}
      {root === "users" && (
        <>
          <Line label={t("Password")}>
            <TextInput
              label={t("Password")}
              secret
              text={data.password}
              commit={(password) => patch({ password })}
            />
          </Line>
          <Line label={t("Administrator")}>
            <Switch
              label={t("Administrator")}
              on={data.admin}
              onChange={(admin) => patch({ admin })}
            />
          </Line>
        </>
      )}
      {(root === "agents" || root === "users") && (
        <Line label={t("Talks to")}>
          <span className="admin-ticks">
            {nodes.map((node) => (
              <label key={node} className="admin-tick">
                <input
                  type="checkbox"
                  checked={data.neighbours.includes(node)}
                  onChange={(event) =>
                    patch({
                      neighbours: event.target.checked
                        ? [...data.neighbours, node]
                        : data.neighbours.filter((one) => one !== node),
                    })
                  }
                />
                <Named name={node} />
              </label>
            ))}
          </span>
        </Line>
      )}
      <span className="admin-buttons">
        <button type="button" className="ghost-button" onClick={() => props.onDone()}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!ready}
          onClick={() => {
            edit(...newRecord(root, name, data));
            props.onDone(name);
          }}
        >
          {t("Add")}
        </button>
      </span>
    </div>
  );
}

const channelCases = (): Readonly<Record<string, unknown>> => {
  const { item } = rootField("channels").shape as KeyedShape;
  return item.kind === "tagged" ? item.cases : {};
};

/** What "add" writes; everything else of the record keeps its default. */
export function newRecord(root: string, name: string, data: NewRecord): SettingChange[] {
  const address = joinPointer(`/${root}`, name);
  const title = data.title.trim() === "" ? {} : { title: data.title.trim() };
  const links: SettingChange[] = [
    { op: "set", address: joinPointer("/topology", name), value: data.neighbours },
  ];
  if (root === "agents") {
    const value = {
      name,
      type: data.kind,
      tmux: name,
      ...title,
      ...(data.cwd.trim() === "" ? {} : { cwd: data.cwd.trim() }),
      provision: {
        command: startCommand(data.kind, data.command),
        ...(data.auto ? { auto: true } : {}),
      },
    };
    return [{ op: "set", address, value }, ...links];
  }
  if (root === "users") {
    const value = {
      name,
      ...title,
      ...(data.admin ? { role: "admin" } : {}),
      auth: { password: data.password },
      channels: Object.fromEntries(data.channels.map((channel) => [channel, true])),
    };
    return [{ op: "set", address, value }, ...links];
  }
  if (root === "channels") {
    const value = {
      type: data.kind,
      ...(name !== data.kind ? { name } : {}),
      ...(data.kind === "webchat" ? { auth: { mode: "users" } } : {}),
    };
    return [{ op: "set", address, value }];
  }
  return [{ op: "set", address, value: { name } }];
}
