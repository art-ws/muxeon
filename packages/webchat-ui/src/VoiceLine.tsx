// The voice line (§24.3, FR-218): what the composer turns into while the voice mode is on.
// One state at a time, one main action, "×" — and no settings here (those are in
// Settings → Voice, §24.8).

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useT } from "./i18n-context";
import { IconArrowUp, IconStop, IconX } from "./icons";
import type { Observable } from "./observable";
import type { VoiceMode, VoiceProblem, VoiceView } from "./voice-mode";

/** What is wrong, and what to do about it (§24.3). */
export const PROBLEM_TEXT: Readonly<Record<VoiceProblem, string>> = {
  insecure: "The browser gives the microphone only over HTTPS or on localhost",
  denied: "The microphone is blocked — allow it in the browser's site settings",
  "no-microphone": "The microphone is not available",
  files: "The speech recognizer could not be loaded",
  engine: "The speech recognizer has stopped",
  taken: "Voice mode was switched on in another tab",
};

/** What the line says when it is not showing the words themselves. */
function statusOf(view: VoiceView): string {
  switch (view.kind) {
    case "loading":
      return "Getting ready…";
    case "listening":
      if (view.preparing === true) return "The voice is being prepared";
      return view.muted ? "The microphone is off" : "Listening";
    case "sending":
      return "Sending…";
    case "speaking":
      return "The agent is speaking";
    case "problem":
      return PROBLEM_TEXT[view.problem];
    case "editing":
      return ""; // the ordinary composer is on the screen
  }
}

export const useObservable = <T,>(source: Observable<T>): T =>
  useSyncExternalStore(source.subscribe, source.get, source.get);

export function VoiceLine(props: {
  mode: VoiceMode;
  /** Loudness of the microphone, 0…1 — drives the indicator without a render. */
  level: Observable<number>;
  onClose: () => void;
}): React.JSX.Element {
  const t = useT();
  const { mode, level } = props;
  const view = useObservable(mode.view);
  const notice = useObservable(mode.notice);
  const meter = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLButtonElement>(null);
  useEffect(
    () => level.subscribe(() => meter.current?.style.setProperty("--level", `${level.get()}`)),
    [level],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // A dialog on top (an alarm, the camera) has the first claim on Esc.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]") !== null) return;
      mode.back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  const listening = view.kind === "listening" ? view : undefined;
  const said = listening !== undefined && `${listening.final}${listening.tentative}` !== "";
  // A long utterance keeps its end in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change of the text is the trigger
  useEffect(() => {
    text.current?.scrollTo({ top: text.current.scrollHeight });
  }, [listening?.final, listening?.tentative]);

  const status = t(statusOf(view));
  const ending =
    listening?.offIn !== undefined ? ` · ${t("turning off in")} ${listening.offIn} ${t("s")}` : "";
  const percent =
    view.kind === "loading" && view.progress !== undefined
      ? ` ${Math.round(view.progress * 100)}%`
      : "";

  return (
    <>
      <div className="composer-shell voice-line" data-state={view.kind}>
        <button
          ref={meter}
          type="button"
          className={`voice-meter${listening?.muted === true ? " muted" : ""}`}
          disabled={listening === undefined}
          aria-pressed={listening?.muted === true}
          title={t(
            listening?.muted === true ? "Turn the microphone on" : "Turn the microphone off",
          )}
          aria-label={t("Microphone")}
          onClick={() => mode.mute()}
        >
          <span className="voice-dot" />
        </button>
        {said && listening !== undefined ? (
          <button
            ref={text}
            type="button"
            className="voice-text"
            title={t("Correct the text")}
            onClick={() => mode.edit()}
          >
            {listening.final} <span className="tentative">{listening.tentative}</span>
          </button>
        ) : (
          <span className="voice-text voice-status">
            {view.kind === "sending" ? view.text : `${status}${percent}${ending}`}
          </span>
        )}
        {/* the state for a screen reader — the words themselves would only chatter */}
        <output className="visually-hidden">{status}</output>
        {said && (
          <button
            type="button"
            className="send-button voice-send"
            style={{ "--progress": listening?.countdown ?? 0 } as React.CSSProperties}
            title={t("Send now")}
            aria-label={t("Send now")}
            onClick={() => mode.act()}
          >
            <IconArrowUp size={18} />
          </button>
        )}
        {view.kind === "speaking" && (
          <button type="button" className="voice-action" onClick={() => mode.act()}>
            <IconStop size={14} /> {t("Stop")}
          </button>
        )}
        {view.kind === "problem" && (
          <button type="button" className="voice-action" onClick={() => mode.act()}>
            {t("Try again")}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          title={t("Turn voice mode off")}
          aria-label={t("Turn voice mode off")}
          onClick={props.onClose}
        >
          <IconX size={18} />
        </button>
      </div>
      {notice !== undefined && <p className="composer-note">{notice}</p>}
    </>
  );
}
