// From the draft to the running server (§26.7/§26.9): the list "was → now", the choice of
// when, and what is happening after the button — across the restart that closes the very
// connection the page talks over.

import type { SettingDiff, Tree } from "@muxeon/config/browser";
import { useEffect, useState } from "react";
import { Sheet } from "../Sheet";
import { useT } from "../i18n-context";
import * as api from "./api";
import { shortValue } from "./fields";
import {
  type ApplyStatus,
  type CheckResult,
  describeAddress,
  groupDiff,
  problemText,
} from "./model";

export function DiffList({
  diff,
  tree,
}: { diff: readonly SettingDiff[]; tree: Tree }): React.JSX.Element {
  const t = useT();
  if (diff.length === 0) return <p className="settings-note">{t("Nothing changes")}</p>;
  const show = (value: unknown): string =>
    typeof value === "boolean" ? t(value ? "yes" : "no") : shortValue(value);
  return (
    <ul className="admin-diff">
      {groupDiff(diff).map(({ address, record, values }) =>
        record === undefined ? (
          values.map(({ before, after }) => (
            <li key={address}>
              <span className="settings-hint">{describeAddress(address, tree, t)}</span>
              <span>
                <s>{before === undefined ? "—" : show(before)}</s> →{" "}
                <b>{after === undefined ? "—" : show(after)}</b>
              </span>
            </li>
          ))
        ) : (
          <li key={address}>
            <span className="settings-hint">
              {describeAddress(address, tree, t)} — <b>{t(record)}</b>
            </span>
            {record === "added" &&
              values.map((one) => (
                <span key={one.address} className="admin-diff-part">
                  {describeAddress(one.address, tree, t).split(" › ").slice(2).join(" › ")}:{" "}
                  <b>{show(one.after)}</b>
                </span>
              ))}
          </li>
        ),
      )}
    </ul>
  );
}

interface ReviewProps {
  check: CheckResult;
  tree: Tree;
  onClose: () => void;
  onApply: (wait: boolean) => void;
}

/** What changes, what to mind, and when to do it. */
export function Review(props: ReviewProps): React.JSX.Element {
  const t = useT();
  return (
    <Sheet label={t("Changes")} onClose={props.onClose}>
      <ReviewBody {...props} />
    </Sheet>
  );
}

export function ReviewBody(props: ReviewProps): React.JSX.Element {
  const t = useT();
  const { check, tree } = props;
  const blocked = check.problems.length > 0;
  const busy = check.live ? [] : check.busy;
  return (
    <div className="admin-review">
      <h2>{t("Changes")}</h2>
      <DiffList diff={check.diff} tree={tree} />
      {check.problems.map((problem) => (
        <p key={problem.address + problem.message} className="admin-problem" role="alert">
          {describeAddress(problem.address, tree, t)}: {problemText(problem.message, t)}
        </p>
      ))}
      {check.notes.map((note) => (
        <p key={note.address} className="admin-note">
          {describeAddress(note.address, tree, t)}: {problemText(note.message, t)}
        </p>
      ))}
      {check.staleSessions.length > 0 && (
        <p className="settings-note">
          {t("Takes effect when the agent's session starts again")}:{" "}
          {check.staleSessions.join(", ")}
        </p>
      )}
      {!blocked && (
        <p className="settings-note">
          {check.live
            ? t("Takes effect at once; nobody's work is interrupted")
            : busy.length > 0
              ? `${t("Busy now")}: ${busy.join(", ")}. ${t(
                  "“Now” cuts their work short, and they get the message again",
                )}`
              : t("The server restarts; agents keep running, the panel reconnects by itself")}
        </p>
      )}
      <span className="admin-buttons">
        <button type="button" className="ghost-button" onClick={props.onClose}>
          {t("Back")}
        </button>
        {busy.length > 0 && (
          <button
            type="button"
            className="ghost-button danger"
            disabled={blocked}
            onClick={() => props.onApply(false)}
          >
            {t("Now")}
          </button>
        )}
        <button
          type="button"
          className="primary-button"
          disabled={blocked}
          onClick={() => props.onApply(true)}
        >
          {t(busy.length > 0 ? "When they are free" : "Apply")}
        </button>
      </span>
    </div>
  );
}

const MOVING: readonly string[] = ["waiting", "restarting", "confirming"];
export const isMoving = (status: ApplyStatus | null | undefined): boolean =>
  status !== null && status !== undefined && MOVING.includes(status.phase);

/**
 * Follows a change until it is over. While the server restarts there is nobody to ask —
 * that is a state of the change, not an error.
 */
export function useApplyStatus(
  first: ApplyStatus | null,
  onEnd: (status: ApplyStatus) => void,
): readonly [ApplyStatus | null, (status: ApplyStatus | null) => void] {
  const [status, setStatus] = useState(first);
  const moving = isMoving(status);
  useEffect(() => {
    if (!moving) return;
    let stop = false;
    const timer = setInterval(async () => {
      try {
        const { status: next } = await api.readStatus();
        if (stop || next === null) return;
        setStatus(next);
        if (!isMoving(next)) onEnd(next);
      } catch (error) {
        // Our own password changed, and the old session ended with it: sign in again.
        if ((error as { status?: number }).status === 401) location.reload();
      }
    }, 500);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [moving, onEnd]);
  return [status, setStatus];
}

/** One line about the change on its way — or about how the last one ended. */
export function StatusLine(props: {
  status: ApplyStatus;
  /** Where the panel will be, when this change moves it. */
  newAddress?: string | undefined;
  onSteer: (action: "hurry" | "cancel" | "confirm") => void;
  onRestartAgent: (name: string) => void;
  onHide: () => void;
}): React.JSX.Element | null {
  const t = useT();
  const { status } = props;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (status.phase !== "confirming") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status.phase]);
  const button = (label: string, onClick: () => void): React.JSX.Element => (
    <button type="button" className="ghost-button" onClick={onClick}>
      {t(label)}
    </button>
  );
  switch (status.phase) {
    case "waiting":
      return (
        <output className="admin-banner">
          {t("Waiting until they are free")}: {(status.waitingFor ?? []).join(", ")}{" "}
          {button("Now", () => props.onSteer("hurry"))}
          {button("Cancel", () => props.onSteer("cancel"))}
        </output>
      );
    case "restarting":
      return (
        <output className="admin-banner">
          {t("Applying — the server restarts…")}
          {props.newAddress !== undefined && <NewAddress url={props.newAddress} />}
        </output>
      );
    case "confirming": {
      const left = Math.max(0, Math.ceil(((status.confirmBy ?? now) - now) / 1000));
      return (
        <output className="admin-banner warn">
          {t("You are in with the new settings. Keep them?")}{" "}
          {t("Otherwise the previous ones return in")} {left} {t("s")}{" "}
          {button("Keep", () => props.onSteer("confirm"))}
        </output>
      );
    }
    case "done":
      return (
        <output className="admin-banner good">
          {t("Applied")}
          {status.staleSessions.map((name) => (
            <span key={name}>
              {" "}
              {button(`${t("Restart the session of")} ${name}`, () => props.onRestartAgent(name))}
            </span>
          ))}{" "}
          {button("OK", props.onHide)}
        </output>
      );
    case "rolled-back":
      return (
        <p className="admin-banner bad" role="alert">
          {t("The new settings did not work, the previous ones are back")}: {status.reason}{" "}
          {button("OK", props.onHide)}
        </p>
      );
    default:
      return status.reason === undefined ? null : (
        <p className="admin-banner bad" role="alert">
          {t("Nothing was applied")}: {status.reason} {button("OK", props.onHide)}
        </p>
      );
  }
}

function NewAddress({ url }: { url: string }): React.JSX.Element {
  const t = useT();
  return (
    <>
      {" "}
      {t("Open the panel at its new address and confirm there")}: <a href={url}>{url}</a>
    </>
  );
}
