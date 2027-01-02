// ▶ on an agent message (§24.7, FR-226): read it aloud, stop, or try again. What went
// wrong is said in words beside it — a skipped answer must never look like a silent one.

import { useSyncExternalStore } from "react";
import { useT } from "./i18n-context";
import { IconPlay, IconStop } from "./icons";
import type { SpeechApi } from "./speech-context";

export interface SpeechAction {
  /** Nothing in this message can be read — no button at all. */
  readonly skipped: boolean;
  readonly truncated: boolean;
  readonly failed: boolean;
  readonly busy: boolean;
  /** Queued behind another message, not sounding yet. */
  readonly waiting: boolean;
  readonly label: string;
  readonly run: () => void;
}

/** One message's ▶, for whatever shape the button has (the bubble's row, the touch row). */
export function useSpeechAction(speech: SpeechApi, peer: string, messageId: string): SpeechAction {
  const { speaker, speechOf, play } = speech;
  const { playing, waiting, unplayable } = useSyncExternalStore(
    speaker.state.subscribe,
    speaker.state.get,
    speaker.state.get,
  );
  const view = speechOf(messageId);
  const busy = playing === messageId || waiting.includes(messageId);
  const failed = !busy && (view?.state === "failed" || unplayable.has(messageId));
  return {
    skipped: view?.state === "skipped",
    truncated: view?.truncated === true,
    failed,
    busy,
    waiting: busy && playing !== messageId,
    label: busy ? "Stop" : failed ? "Try again" : "Read aloud",
    run: () => (busy ? speaker.stop() : play(peer, messageId)),
  };
}

export function SpeechButton(props: {
  speech: SpeechApi;
  peer: string;
  messageId: string;
}): React.JSX.Element | null {
  const t = useT();
  const action = useSpeechAction(props.speech, props.peer, props.messageId);
  if (action.skipped) return <span className="speech-note">{t("nothing to read")}</span>;
  const { busy, failed } = action;
  const label = t(action.label);
  return (
    <>
      <button
        type="button"
        className={`reaction-add${busy || failed ? " shown" : ""}${
          action.waiting ? " waiting" : ""
        }`}
        title={label}
        aria-label={label}
        onClick={action.run}
      >
        {busy ? <IconStop size={13} /> : <IconPlay size={13} />}
      </button>
      {failed && <span className="speech-note">{t("not read aloud")}</span>}
      {action.truncated && <span className="speech-note">{t("only the beginning")}</span>}
    </>
  );
}
