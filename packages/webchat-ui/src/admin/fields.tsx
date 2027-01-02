// One control per kind of value (§26.9, FR-248). The page is built from the registry, so
// these components know shapes, never settings: a field added to the configuration
// appears here with its label, its control and its checks without a line of code.

import {
  type Field,
  type FieldProblem,
  type KeyedShape,
  type ObjectShape,
  type Shape,
  checkShape,
  hasEnvKey,
  joinPointer,
  keyOf,
  neighbours,
  readAt,
  recordShape,
} from "@muxeon/config/browser";
import { useId, useState } from "react";
import { useT } from "../i18n-context";
import { useEditor } from "./context";
import { isPinned, joinArgs, problemText, secretName, splitArgs } from "./model";

type Dict = Readonly<Record<string, unknown>>;
const isDict = (value: unknown): value is Dict =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isHidden = (value: unknown): boolean => isDict(value) && value.$hidden === true;

/** The fields of an object the current view shows: in the simple one — the marked ones. */
export function shownFields(shape: ObjectShape, expert: boolean): [string, Field][] {
  const all = Object.entries(shape.fields);
  if (expert) return all;
  const simple = all.filter(([, field]) => field.simple === true);
  // An object shown in the simple view whose parts are not marked is shown whole.
  return simple.length > 0 ? simple : all;
}

/** The fields of an object, one row each, and a word about those the view leaves out. */
export function ObjectForm(props: {
  shape: ObjectShape;
  address: string;
  /** Fields the caller shows in its own way. */
  skip?: readonly string[];
}): React.JSX.Element {
  const t = useT();
  const { expert, result } = useEditor();
  const skip = props.skip ?? [];
  const shown = shownFields(props.shape, expert).filter(([key]) => !skip.includes(key));
  const names = new Set(shown.map(([key]) => key));
  const value = readAt(result.merged, props.address);
  const more = Object.keys(isDict(value) ? value : {}).filter(
    (key) => !names.has(key) && !skip.includes(key) && Object.hasOwn(props.shape.fields, key),
  ).length;
  return (
    <>
      {shown.map(([key, field]) => (
        <FieldView key={key} field={field} address={joinPointer(props.address, key)} />
      ))}
      {more > 0 && (
        <p className="settings-note">
          {t("More settings in the expert view")}: {more}
        </p>
      )}
    </>
  );
}

/** One described field, whatever its kind. */
export function FieldView({
  field,
  address,
}: { field: Field; address: string }): React.JSX.Element {
  const { shape } = field;
  if (shape.kind === "object" && shape.atomic === true) {
    return (
      <Row field={field} address={address}>
        <PasswordControl address={address} />
      </Row>
    );
  }
  if (shape.kind === "object") return <ObjectField field={field} shape={shape} address={address} />;
  if (shape.kind === "keyed") return <RecordsField field={field} shape={shape} address={address} />;
  if (shape.kind === "map") return <MapField field={field} shape={shape} address={address} />;
  if (shape.kind === "graph") return <ConnectionsTable address={address} />;
  return (
    <Row field={field} address={address} stacked={isTall(shape)}>
      {field.secret === "reference" ? (
        <SecretControl address={address} label={field.label} />
      ) : (
        <ValueControl shape={shape} address={address} field={field} />
      )}
    </Row>
  );
}

const isTall = (shape: Shape): boolean =>
  shape.kind === "list" ||
  shape.kind === "argv" ||
  (shape.kind === "text" && shape.multiline === true);

/** Label and remarks on the left, the control on the right; a tall control goes below. */
function Row(props: {
  field: Field;
  address: string;
  stacked?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const t = useT();
  const { field, address } = props;
  return (
    <div
      className={`settings-row admin-row${props.stacked === true ? " stacked" : ""}`}
      data-address={address}
    >
      <span className="settings-label">
        <span>
          {t(field.label)}
          {field.required === true && <span className="admin-required"> *</span>}
          <Origin address={address} />
        </span>
        {field.help !== undefined && <span className="settings-hint">{t(field.help)}</span>}
        <Remarks address={address} shape={field.shape} />
      </span>
      <span className="admin-control">{props.children}</span>
    </div>
  );
}

/** Where the value comes from, and the way to give it back (§26.4) — expert view only. */
function Origin({ address }: { address: string }): React.JSX.Element | null {
  const t = useT();
  const { expert, result, settings, edit, locked } = useEditor();
  const origin = result.origin(address);
  if (isPinned(settings, result, address)) {
    return <span className="admin-origin">{t("set in the static file")}</span>;
  }
  if (!expert || origin === undefined) return null;
  if (origin.layer === "static") return <span className="admin-origin">{t("static")}</span>;
  const covered = origin.covered;
  return (
    <button
      type="button"
      className="admin-origin own"
      disabled={locked}
      title={
        covered === undefined
          ? t("Take it out of the runtime file")
          : `${t("Return to the static file")}: ${shortValue(covered)}`
      }
      onClick={() => edit({ op: "reset", address })}
    >
      {t("runtime")} ×
    </button>
  );
}

/** The value's own shape as one types, then what the server found. */
function Remarks({ address, shape }: { address: string; shape: Shape }): React.JSX.Element | null {
  const t = useT();
  const { result, problems, notes } = useEditor();
  const value = readAt(result.merged, address);
  const own =
    value === undefined || isHidden(value) || shape.kind === "object"
      ? []
      : checkShape(shape, value, address);
  const inside = (problem: FieldProblem): boolean =>
    problem.address === address || problem.address.startsWith(`${address}/`);
  const found = own.length > 0 ? own : problems.filter(inside);
  const messages = [...new Set(found.map((problem) => problemText(problem.message, t)))];
  return (
    <>
      {messages.map((message) => (
        <span key={message} className="admin-problem" role="alert">
          {message}
        </span>
      ))}
      {notes.filter(inside).map((note) => (
        <span key={note.message} className="admin-note">
          {problemText(note.message, t)}
        </span>
      ))}
    </>
  );
}

export function shortValue(value: unknown): string {
  if (isHidden(value) || (isDict(value) && Object.values(value).some(isHidden))) return "•••";
  if (hasEnvKey(value)) return `$${String(value.$env)}`;
  if (Array.isArray(value) && value.every((one) => typeof one === "string")) {
    return value.length === 0 ? "—" : value.join(", ");
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text === undefined ? "—" : text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

// ---- scalar controls -----------------------------------------------------------------

interface ControlProps {
  readonly shape: Shape;
  readonly address: string;
  readonly field: Field;
}

function useValue(address: string) {
  const { result, settings, edit, locked } = useEditor();
  return {
    value: readAt(result.merged, address),
    disabled: locked || isPinned(settings, result, address),
    set: (value: unknown) => edit({ op: "set", address, value }),
    clear: () => edit({ op: "remove", address }),
  };
}

function ValueControl({ shape, address, field }: ControlProps): React.JSX.Element {
  const t = useT();
  const { options } = useEditor();
  const { value, disabled, set, clear } = useValue(address);
  const label = t(field.label);
  const fallback = field.default;
  if (hasEnvKey(value)) {
    return (
      <TextInput label={label} text={`$${String(value.$env)}`} disabled commit={() => undefined} />
    );
  }
  switch (shape.kind) {
    case "bool":
    case "yes": {
      const on = value === undefined ? fallback === true : value === true;
      return (
        <Switch
          label={label}
          on={on}
          disabled={disabled}
          onChange={(next) => (shape.kind === "yes" && !next ? clear() : set(next))}
        />
      );
    }
    case "choice":
    case "ref": {
      const names = shape.kind === "choice" ? shape.options : options(shape.to);
      const known = typeof value === "string" && !names.includes(value) ? [...names, value] : names;
      return (
        <select
          className="settings-select"
          aria-label={label}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => (event.target.value === "" ? clear() : set(event.target.value))}
        >
          {(field.required !== true || value === undefined) && (
            <option value="">{fallback === undefined ? "—" : t(String(fallback))}</option>
          )}
          {known
            .filter((name) => name !== fallback || value === name)
            .map((name) => (
              <option key={name} value={name}>
                {shape.kind === "choice" ? t(name) : name}
              </option>
            ))}
        </select>
      );
    }
    case "either":
      return <EitherControl shape={shape} address={address} field={field} />;
    case "list":
      return shape.item.kind === "text" ? (
        <TextInput
          label={label}
          multiline
          placeholder={t("One per line")}
          disabled={disabled}
          text={Array.isArray(value) ? value.join("\n") : ""}
          commit={(text) => {
            const items = text.split("\n").filter((line) => line.trim() !== "");
            if (items.length === 0) clear();
            else set(items);
          }}
        />
      ) : (
        <JsonInput address={address} label={label} />
      );
    case "argv":
      return (
        <TextInput
          label={label}
          mono
          disabled={disabled}
          text={Array.isArray(value) ? joinArgs(value.map(String)) : ((value as string) ?? "")}
          commit={(text) => {
            if (text.trim() === "") clear();
            else set(typeof value === "string" ? text : splitArgs(text));
          }}
        />
      );
    case "int":
      return (
        <span className="admin-unit">
          <TextInput
            label={label}
            short
            inputMode="numeric"
            placeholder={fallback === undefined ? "" : String(fallback)}
            disabled={disabled}
            text={value === undefined ? "" : String(value)}
            commit={(text) => {
              const trimmed = text.trim();
              if (trimmed === "") clear();
              else set(/^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed);
            }}
          />
          {shape.unit !== undefined && <span className="settings-hint">{t(shape.unit)}</span>}
        </span>
      );
    case "color":
      return (
        <span className="admin-unit">
          <input
            type="color"
            className="admin-color"
            aria-label={`${label}: ${t("palette")}`}
            disabled={disabled}
            value={typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#808080"}
            onChange={(event) => set(event.target.value)}
          />
          <PlainText address={address} label={label} placeholder="#4488ff" short />
        </span>
      );
    default:
      return (
        <PlainText
          address={address}
          label={label}
          placeholder={fallback === undefined ? "" : String(fallback)}
          short={shape.kind === "duration"}
          multiline={shape.kind === "text" && shape.multiline === true}
        />
      );
  }
}

/** A text that is the value itself; emptied, it gives way to the default. */
function PlainText(props: {
  address: string;
  label: string;
  placeholder?: string;
  short?: boolean;
  multiline?: boolean;
}): React.JSX.Element {
  const { address, ...rest } = props;
  const { value, disabled, set, clear } = useValue(address);
  return (
    <TextInput
      {...rest}
      disabled={disabled}
      text={value === undefined ? "" : String(value)}
      commit={(text) => (text === "" ? clear() : set(text))}
    />
  );
}

/**
 * Keeps what is being typed: the committed value may read differently ("a  b" is two
 * arguments), and rewriting the field under the cursor would fight the person.
 */
export function TextInput(props: {
  label: string;
  text: string;
  commit: (text: string) => void;
  placeholder?: string | undefined;
  disabled?: boolean;
  short?: boolean;
  multiline?: boolean;
  mono?: boolean;
  secret?: boolean;
  rows?: number;
  inputMode?: "numeric";
}): React.JSX.Element {
  const [typing, setTyping] = useState<string | undefined>(undefined);
  const common = {
    className: `settings-select admin-text${props.short === true ? " short" : ""}${
      props.mono === true ? " mono" : ""
    }`,
    "aria-label": props.label,
    placeholder: props.placeholder,
    disabled: props.disabled,
    value: typing ?? props.text,
    spellCheck: false,
    autoCapitalize: "off",
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setTyping(event.target.value);
      props.commit(event.target.value);
    },
    onBlur: () => setTyping(undefined),
  };
  if (props.multiline === true) return <textarea {...common} rows={props.rows ?? 3} />;
  return (
    <input
      {...common}
      type={props.secret === true ? "password" : "text"}
      autoComplete={props.secret === true ? "new-password" : "off"}
      {...(props.inputMode !== undefined ? { inputMode: props.inputMode } : {})}
    />
  );
}

export function Switch(props: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      className="switch"
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

const KIND_LABEL: Readonly<Record<string, string>> = {
  bool: "on or off",
  yes: "on",
  text: "text",
  duration: "period",
  object: "details",
};

/** A field that takes one of several kinds: pick the kind, then its value. */
function EitherControl({ shape, address, field }: ControlProps): React.JSX.Element {
  const t = useT();
  const { value, disabled, set, clear } = useValue(address);
  const of = shape.kind === "either" ? shape.of : [];
  const current = of.findIndex((one) => value !== undefined && checkShape(one, value).length === 0);
  const [picked, setPicked] = useState<number | undefined>(undefined);
  const index = picked ?? (current >= 0 ? current : value !== undefined ? of.length - 1 : -1);
  const chosen = of[index];
  const START: Readonly<Record<string, unknown>> = { bool: true, yes: true, object: {} };
  return (
    <span className="admin-unit">
      <select
        className="settings-select"
        aria-label={t(field.label)}
        disabled={disabled}
        value={index}
        onChange={(event) => {
          const next = Number(event.target.value);
          setPicked(next);
          const start = START[of[next]?.kind ?? ""];
          if (next < 0) clear();
          else if (start !== undefined) set(start);
        }}
      >
        <option value={-1}>—</option>
        {of.map((one, i) => (
          <option key={one.kind} value={i}>
            {t(KIND_LABEL[one.kind] ?? one.kind)}
          </option>
        ))}
      </select>
      {chosen?.kind === "object" &&
        Object.entries(chosen.fields).map(([key, inner]) => (
          <PlainText
            key={key}
            address={joinPointer(address, key)}
            label={t(inner.label)}
            placeholder={t(inner.label)}
          />
        ))}
      {chosen !== undefined && !["object", "yes"].includes(chosen.kind) && (
        <ValueControl shape={chosen} address={address} field={field} />
      )}
    </span>
  );
}

/** What no other control fits: the value as JSON. */
function JsonInput({ address, label }: { address: string; label: string }): React.JSX.Element {
  const { value, disabled, set, clear } = useValue(address);
  return (
    <TextInput
      label={label}
      multiline
      mono
      disabled={disabled}
      text={value === undefined ? "" : JSON.stringify(value, null, 2)}
      commit={(text) => {
        if (text.trim() === "") return clear();
        try {
          set(JSON.parse(text));
        } catch {
          set(text); // the shape check will say what is expected
        }
      }}
    />
  );
}

// ---- secrets (§26.8) -------------------------------------------------------------------

/** "Set / not set" and a field for a new value; what is stored is never shown. */
function SecretControl({ address, label }: { address: string; label: string }): React.JSX.Element {
  const t = useT();
  const { expert, settings, draft, putSecret, edit, forget, locked, result } = useEditor();
  const value = readAt(result.merged, address);
  const name = hasEnvKey(value) ? String(value.$env) : secretName(address);
  const typed = draft.secrets[name];
  const state = hasEnvKey(value) ? settings.secrets[name] : undefined;
  const disabled = locked || isPinned(settings, result, address);
  const hint =
    typed !== undefined
      ? t("new value")
      : state === "file"
        ? t("set — type to replace")
        : state === "env"
          ? `${t("from the environment")}: ${name}`
          : t("not set");
  return (
    <span className="admin-unit">
      <TextInput
        label={t(label)}
        secret
        text={typed ?? ""}
        placeholder={hint}
        disabled={disabled}
        commit={(text) => {
          putSecret(name, text);
          if (text === "") forget(address);
          else if (!hasEnvKey(value)) edit({ op: "set", address, value: { $env: name } });
        }}
      />
      {expert && (
        <TextInput
          label={t("Name of the secret")}
          mono
          short
          text={hasEnvKey(value) ? name : ""}
          placeholder={name}
          disabled={disabled}
          commit={(text) =>
            edit(
              text === ""
                ? { op: "remove", address }
                : { op: "set", address, value: { $env: text } },
            )
          }
        />
      )}
    </span>
  );
}

/** The password of a person: typed once, stored as a hash by the server. */
function PasswordControl({ address }: { address: string }): React.JSX.Element {
  const t = useT();
  const { result, edit, forget, locked, settings } = useEditor();
  const value = readAt(result.merged, address);
  const typed = isDict(value) && typeof value.password === "string" ? value.password : undefined;
  return (
    <TextInput
      label={t("New password")}
      secret
      text={typed ?? ""}
      placeholder={value === undefined ? t("not set") : t("set — type to replace")}
      disabled={locked || isPinned(settings, result, address)}
      commit={(text) =>
        text === "" ? forget(address) : edit({ op: "set", address, value: { password: text } })
      }
    />
  );
}

// ---- containers ------------------------------------------------------------------------

function ObjectField(props: {
  field: Field;
  shape: ObjectShape;
  address: string;
}): React.JSX.Element {
  const t = useT();
  const { field, address } = props;
  return (
    <fieldset className="admin-group" data-address={address}>
      <legend>{t(field.label)}</legend>
      {field.help !== undefined && <p className="settings-note">{t(field.help)}</p>}
      <ObjectForm shape={props.shape} address={address} />
      <ClearButton field={field} address={address} />
    </fieldset>
  );
}

/** An optional block that is filled in can be taken out as a whole. */
function ClearButton({
  field,
  address,
}: { field: Field; address: string }): React.JSX.Element | null {
  const t = useT();
  const { expert } = useEditor();
  const { value, disabled, clear } = useValue(address);
  if (!expert || value === undefined || field.required === true) return null;
  return (
    <button type="button" className="ghost-button danger" disabled={disabled} onClick={clear}>
      {t("Remove")}: {t(field.label)}
    </button>
  );
}

/** A list of named records inside another form: each folds, one can be added. */
function RecordsField(props: {
  field: Field;
  shape: KeyedShape;
  address: string;
}): React.JSX.Element {
  const t = useT();
  const { edit, locked } = useEditor();
  const { value } = useValue(props.address);
  const { shape, address, field } = props;
  const records = Array.isArray(value) ? value : [];
  return (
    <fieldset className="admin-group" data-address={address}>
      <legend>{t(field.label)}</legend>
      {field.help !== undefined && <p className="settings-note">{t(field.help)}</p>}
      {records.map((record: Dict) => {
        const key = keyOf(shape, record) ?? "?";
        const at = joinPointer(address, key);
        const fields = recordShape(shape.item, record);
        return (
          <details key={key} className="admin-record" data-address={at}>
            <summary>
              {typeof record.emoji === "string" ? `${record.emoji} ` : ""}
              {key}
              <ProblemDot address={at} />
            </summary>
            {fields !== undefined && <ObjectForm shape={fields} address={at} skip={[shape.key]} />}
            <button
              type="button"
              className="ghost-button danger"
              disabled={locked}
              onClick={() => edit({ op: "remove", address: at })}
            >
              {t("Remove")}
            </button>
          </details>
        );
      })}
      <AddName
        taken={records.map((record) => keyOf(shape, record) ?? "")}
        onAdd={(name) =>
          edit({ op: "set", address: joinPointer(address, name), value: { [shape.key]: name } })
        }
      />
    </fieldset>
  );
}

/** A dictionary: names on the left, whatever the registry says on the right. */
function MapField(props: {
  field: Field;
  shape: Shape & { kind: "map" };
  address: string;
}): React.JSX.Element {
  const t = useT();
  const { edit, locked, options } = useEditor();
  const { value } = useValue(props.address);
  const { shape, address, field } = props;
  const entries = Object.entries(isDict(value) ? value : {});
  const names = shape.keys === undefined ? undefined : options(shape.keys);
  const start = (): unknown => {
    if (shape.value.kind === "object" || shape.value.kind === "map") return {};
    if (shape.value.kind === "list") return [];
    return shape.value.kind === "either" ? true : "";
  };
  return (
    <fieldset className="admin-group" data-address={address}>
      <legend>{t(field.label)}</legend>
      {field.help !== undefined && <p className="settings-note">{t(field.help)}</p>}
      <Remarks address={address} shape={{ kind: "object", fields: {} }} />
      {entries.map(([key, child]) => {
        const at = joinPointer(address, key);
        const inner: Field = { label: key, shape: shape.value };
        const nested = ["object", "map"].includes(shape.value.kind);
        return (
          <div
            key={key}
            className={nested ? "admin-nested" : "admin-pair"}
            {...(nested ? {} : { "data-address": at })}
          >
            {nested ? (
              <FieldView field={inner} address={at} />
            ) : (
              <>
                <span className="admin-key">{key}</span>
                {isHidden(child) || field.secret === "masked" ? (
                  <MaskedControl address={at} label={key} />
                ) : (
                  <ValueControl shape={shape.value} address={at} field={inner} />
                )}
              </>
            )}
            <button
              type="button"
              className="ghost-button danger"
              aria-label={`${t("Remove")}: ${key}`}
              disabled={locked}
              onClick={() => edit({ op: "remove", address: at })}
            >
              ×
            </button>
          </div>
        );
      })}
      <AddName
        taken={entries.map(([key]) => key)}
        {...(names !== undefined ? { names } : {})}
        onAdd={(name) => edit({ op: "set", address: joinPointer(address, name), value: start() })}
      />
    </fieldset>
  );
}

/** A literal that is legal in the file but not shown: an environment variable. */
function MaskedControl({ address, label }: { address: string; label: string }): React.JSX.Element {
  const t = useT();
  const { value, disabled, set } = useValue(address);
  return (
    <TextInput
      label={label}
      secret={isHidden(value)}
      text={
        isHidden(value) ? "" : hasEnvKey(value) ? `$${String(value.$env)}` : String(value ?? "")
      }
      placeholder={isHidden(value) ? t("set — type to replace") : ""}
      disabled={disabled || hasEnvKey(value)}
      commit={(text) => set(text)}
    />
  );
}

export function ProblemDot({ address }: { address: string }): React.JSX.Element | null {
  const t = useT();
  const { problems } = useEditor();
  return problems.some(
    (one) => one.address === address || one.address.startsWith(`${address}/`),
  ) ? (
    <span className="admin-dot" title={t("There is a problem here")} />
  ) : null;
}

/** "+ Add": a name to type, or one to pick from those that exist. */
export function AddName(props: {
  taken: readonly string[];
  names?: readonly string[];
  onAdd: (name: string) => void;
}): React.JSX.Element | null {
  const t = useT();
  const { locked } = useEditor();
  const id = useId();
  const [name, setName] = useState("");
  const free = props.names?.filter((one) => !props.taken.includes(one));
  const taken = props.taken.includes(name.trim());
  const add = (): void => {
    if (name.trim() === "" || taken) return;
    props.onAdd(name.trim());
    setName("");
  };
  return (
    <span className="admin-add">
      <input
        className="settings-select"
        aria-label={t("Name")}
        placeholder={t("Name")}
        value={name}
        disabled={locked}
        {...(free !== undefined ? { list: id } : {})}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") add();
        }}
      />
      {free !== undefined && (
        <datalist id={id}>
          {free.map((one) => (
            <option key={one} value={one} />
          ))}
        </datalist>
      )}
      <button
        type="button"
        className="ghost-button"
        disabled={locked || name.trim() === "" || taken}
        onClick={add}
      >
        + {t("Add")}
      </button>
      {taken && <span className="admin-problem">{t("This name is taken")}</span>}
    </span>
  );
}

/** A labelled line of a form that is not out of the registry. */
export function Line(props: {
  label: string;
  problem?: string | undefined;
  /** The control under the label, over the whole width. */
  stacked?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={`settings-row admin-row${props.stacked === true ? " stacked" : ""}`}>
      <span className="settings-label">
        {props.label}
        {props.problem !== undefined && <span className="admin-problem">{props.problem}</span>}
      </span>
      <span className="admin-control">{props.children}</span>
    </div>
  );
}

// ---- connections -------------------------------------------------------------------------

/** Everybody a connection can lead to: participants, groups, tags, servers, names in use. */
export function useNodes(): readonly string[] {
  const { options, result } = useEditor();
  const list = (key: string): readonly { name: string; tags?: unknown }[] => {
    const value = result.merged[key];
    return Array.isArray(value) ? value : [];
  };
  const tags = [...list("agents"), ...list("users")].flatMap((one) =>
    Array.isArray(one.tags) ? one.tags.map(String) : [],
  );
  return [
    ...new Set([
      ...options("participant"),
      ...options("group"),
      ...tags,
      ...list("imports").map((server) => server.name),
      ...Object.keys(neighbours(result.merged.topology)),
    ]),
  ];
}

export function useConnection(): (a: string, b: string, on: boolean) => void {
  const { edit, result } = useEditor();
  return (a, b, on) => {
    const now = neighbours(result.merged.topology)[a] ?? [];
    const value = on ? [...now, b] : now.filter((name) => name !== b);
    edit({ op: "set", address: joinPointer("/topology", a), value });
  };
}

/** Who one participant may talk to: a tick for each. */
export function NeighbourList({ name }: { name: string }): React.JSX.Element {
  const t = useT();
  const { result, locked, settings } = useEditor();
  const nodes = useNodes();
  const connect = useConnection();
  const mine = new Set(neighbours(result.merged.topology)[name] ?? []);
  const pinned = isPinned(settings, result, joinPointer("/topology", name));
  return (
    <fieldset className="admin-group">
      <legend>{t("Talks to")}</legend>
      <Remarks address={joinPointer("/topology", name)} shape={{ kind: "object", fields: {} }} />
      <div className="admin-ticks">
        {nodes
          .filter((other) => other !== name)
          .map((other) => (
            <label key={other} className="admin-tick">
              <input
                type="checkbox"
                checked={mine.has(other)}
                disabled={locked || pinned}
                onChange={(event) => connect(name, other, event.target.checked)}
              />
              <Named name={other} />
            </label>
          ))}
      </div>
    </fieldset>
  );
}

/** A name with the label people gave it. */
export function Named({ name }: { name: string }): React.JSX.Element {
  const { result } = useEditor();
  const title =
    readAt(result.merged, `${joinPointer("/agents", name)}/title`) ??
    readAt(result.merged, `${joinPointer("/users", name)}/title`);
  return (
    <span className="admin-name" title={name}>
      {typeof title === "string" ? title : name}
      {typeof title === "string" && title !== name && (
        <span className="settings-hint"> {name}</span>
      )}
    </span>
  );
}

/**
 * Who talks to whom: a table of ticks on a desk, one participant at a time on a phone.
 * Both are printed; the style sheet shows the one that fits.
 */
function ConnectionsTable({ address }: { address: string }): React.JSX.Element {
  const t = useT();
  const { result, locked, settings } = useEditor();
  const nodes = useNodes();
  const connect = useConnection();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const links = neighbours(result.merged.topology);
  const one = picked ?? nodes[0];
  return (
    <section className="settings-section wide">
      <h2>{t("Who may write to whom")}</h2>
      <p className="settings-note">{t("A connection works both ways")}</p>
      <Remarks address={address} shape={{ kind: "object", fields: {} }} />
      <div className="admin-matrix">
        <table>
          <thead>
            <tr>
              <th />
              {nodes.map((node) => (
                <th key={node} scope="col" title={node}>
                  <span>{node}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {nodes.map((row) => (
              <tr key={row}>
                <th scope="row">
                  <Named name={row} />
                </th>
                {nodes.map((column) => (
                  <td key={column}>
                    {row !== column && (
                      <input
                        type="checkbox"
                        aria-label={`${row} — ${column}`}
                        checked={links[row]?.includes(column) === true}
                        disabled={
                          locked ||
                          [row, column].some((node) =>
                            isPinned(settings, result, joinPointer(address, node)),
                          )
                        }
                        onChange={(event) => connect(row, column, event.target.checked)}
                      />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="admin-one">
        <select
          className="settings-select"
          aria-label={t("Participant")}
          value={one ?? ""}
          onChange={(event) => setPicked(event.target.value)}
        >
          {nodes.map((node) => (
            <option key={node}>{node}</option>
          ))}
        </select>
        {one !== undefined && <NeighbourList name={one} />}
      </div>
    </section>
  );
}
