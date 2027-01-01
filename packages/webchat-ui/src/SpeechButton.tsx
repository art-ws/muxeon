// ▶ on an agent message (§24.7, FR-226): read it aloud, stop, or try again. What went
// wrong is said in words beside it — a skipped answer must never look like a silent one.

import { useSyncExternalStore } from "react";
import { useT } from "./i18n-context";
import { IconPlay, IconStop } from "./icons";
import type { SpeechApi } from "./speech-context";

export function SpeechButton(props: {
  speech: SpeechApi;
  peer: string;
  messageId: string;
}): React.JSX.Element | null {
  const t = useT();
  const { speaker, speechOf, play } = props.speech;
  const { playing, waiting, unplayable } = useSyncExternalStore(
    speaker.state.subscribe,
    speaker.state.get,
    speaker.state.get,
  );
  const view = speechOf(props.messageId);
  if (view?.state === "skipped") return <span className="speech-note">{t("nothing to read")}</span>;
  const busy = playing === props.messageId || waiting.includes(props.messageId);
  const failed = !busy && (view?.state === "failed" || unplayable.has(props.messageId));
  const label = t(busy ? "Stop" : failed ? "Try again" : "Read aloud");
  return (
    <>
      <button
        type="button"
        className={`reaction-add${busy || failed ? " shown" : ""}${
          busy && playing !== props.messageId ? " waiting" : ""
        }`}
        title={label}
        aria-label={label}
        onClick={() => (busy ? speaker.stop() : play(props.peer, props.messageId))}
      >
        {busy ? <IconStop size={13} /> : <IconPlay size={13} />}
      </button>
      {failed && <span className="speech-note">{t("not read aloud")}</span>}
      {view?.truncated === true && <span className="speech-note">{t("only the beginning")}</span>}
    </>
  );
}
