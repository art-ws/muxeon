// The expert ends of the page (§26.9): the runtime file as JSON, the whole configuration
// as one download, and the versions to go back to.

import { useEffect, useState } from "react";
import { useT } from "../i18n-context";
import * as api from "./api";
import { DiffList } from "./apply";
import { useEditor } from "./context";
import { TextInput } from "./fields";

export function FilesSection(): React.JSX.Element {
  const t = useT();
  const { settings, result, edit, locked } = useEditor();
  const [text, setText] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const shown = text ?? JSON.stringify(result.runtime, null, 2);
  return (
    <section className="settings-section wide">
      <h2>{t("Settings files")}</h2>
      <p className="settings-note">
        {settings.files.static} — {t("yours, Muxeon never writes into it")}
        <br />
        {settings.files.runtime} — {t("changes made here")}
        <br />
        {t("Where both say something, this one wins")}:{" "}
        {settings.priority === "runtime" ? settings.files.runtime : settings.files.static}
      </p>
      <h3 className="settings-subhead">{settings.files.runtime}</h3>
      <p className="settings-note">
        {t("Hidden values stay as they are; null removes what the static file says")}
      </p>
      <TextInput
        label={settings.files.runtime}
        multiline
        mono
        rows={18}
        text={shown}
        disabled={locked}
        commit={setText}
      />
      {error !== undefined && <p className="admin-problem">{error}</p>}
      <span className="admin-buttons">
        <button
          type="button"
          className="ghost-button"
          disabled={text === undefined || locked}
          onClick={() => {
            try {
              edit({ op: "replace", value: JSON.parse(shown) });
              setText(undefined);
              setError(undefined);
            } catch (cause) {
              setError(String(cause instanceof Error ? cause.message : cause));
            }
          }}
        >
          {t("Take into the draft")}
        </button>
        <a
          className="ghost-button"
          download="muxeon.config.json"
          href={`data:application/json;charset=utf-8,${encodeURIComponent(
            `${JSON.stringify(result.merged, null, 2)}\n`,
          )}`}
        >
          {t("Download everything as one file")}
        </a>
      </span>
      <p className="settings-note">{t("The download has no secrets in it")}</p>
    </section>
  );
}

export function HistorySection(props: { onRestore: (id: string) => void }): React.JSX.Element {
  const t = useT();
  const { result, locked } = useEditor();
  const [versions, setVersions] = useState<readonly api.Version[] | undefined>(undefined);
  useEffect(() => {
    void api
      .readHistory()
      .then((reply) => setVersions(reply.versions))
      .catch(() => setVersions([]));
  }, []);
  return (
    <section className="settings-section">
      <h2>{t("Versions")}</h2>
      {versions?.length === 0 && <p className="settings-note">{t("Nothing here yet")}</p>}
      {versions?.map((version, i) => (
        <details key={version.id} className="admin-record">
          <summary>
            {new Date(version.at).toLocaleString()} ·{" "}
            {version.by ?? t("before the first change made here")}
            {i === 0 && ` · ${t("current")}`}
          </summary>
          <DiffList diff={version.changes} tree={result.merged} />
          {i > 0 && (
            <button
              type="button"
              className="ghost-button"
              disabled={locked}
              onClick={() => props.onRestore(version.id)}
            >
              {t("Return to this version")}
            </button>
          )}
        </details>
      ))}
    </section>
  );
}
