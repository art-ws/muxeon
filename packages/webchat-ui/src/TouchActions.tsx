// What can be done with a message, for a finger (§25.7, FR-237): a tap on the bubble opens
// this row, a second tap takes it away. On a desk the same actions appear under the pointer.

import { useState } from "react";
import { copyText } from "./MessageText";
import { Sheet } from "./Sheet";
import { useSpeechAction } from "./SpeechButton";
import { useT } from "./i18n-context";
import { IconCode, IconLink, IconReaction } from "./icons";
import { openHash } from "./nav";
import { useReactions } from "./reactions-context";
import { type SpeechApi, useSpeech } from "./speech-context";

/** A tap meant for the bubble itself — not for a link, a player, code or a selection. */
export function tapsBubble(target: EventTarget | null, selected: boolean): boolean {
  const at = target as Element | null;
  return (
    !selected &&
    at !== null &&
    at.closest("a, button, pre, audio, video, input, summary, [role=button]") === null
  );
}

export function TouchActions(props: {
  peer: string;
  messageId: string;
  text: string | undefined;
  hash: string | undefined;
  onReply?: (() => void) | undefined;
  speakable: boolean;
  reactable: boolean;
  source: { readonly on: boolean; readonly set: (on: boolean) => void };
  onReact: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const t = useT();
  const speech = useSpeech();
  const reactions = useReactions();
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  const { text, hash, onReply } = props;
  const react = props.reactable && reactions.enabled;
  const done = (action: () => void) => (): void => {
    setMore(false);
    action();
    props.onClose();
  };
  return (
    <span className="touch-actions">
      {onReply !== undefined && (
        <button type="button" onClick={done(onReply)}>
          {t("Reply")}
        </button>
      )}
      {props.speakable && speech !== undefined && (
        <SpeakAction speech={speech} peer={props.peer} messageId={props.messageId} />
      )}
      {text !== undefined && (
        <button
          type="button"
          onClick={() => {
            void copyText(text).then(
              () => setCopied(true),
              () => undefined, // clipboard blocked — nothing to break
            );
            setTimeout(props.onClose, 900);
          }}
        >
          {t(copied ? "Copied" : "Copy")}
        </button>
      )}
      {(react || text !== undefined || hash !== undefined) && (
        <button type="button" aria-haspopup="menu" onClick={() => setMore(true)}>
          {t("More")}
        </button>
      )}
      {more && (
        <Sheet label={t("More")} onClose={() => setMore(false)}>
          {react && (
            <button type="button" className="filter-option" onClick={done(props.onReact)}>
              <IconReaction size={18} /> {t("Add reaction")}
            </button>
          )}
          {hash !== undefined && (
            <button type="button" className="filter-option" onClick={done(() => openHash(hash))}>
              <IconLink size={18} /> {t("Go to this message's link")}
            </button>
          )}
          {text !== undefined && (
            <button
              type="button"
              className="filter-option"
              onClick={done(() => props.source.set(!props.source.on))}
            >
              <IconCode size={18} /> {t(props.source.on ? "Rendered view" : "Markdown source")}
            </button>
          )}
        </Sheet>
      )}
    </span>
  );
}

function SpeakAction(props: {
  speech: SpeechApi;
  peer: string;
  messageId: string;
}): React.JSX.Element | null {
  const t = useT();
  const action = useSpeechAction(props.speech, props.peer, props.messageId);
  if (action.skipped) return null;
  return (
    <button type="button" onClick={action.run}>
      {t(action.label === "Read aloud" ? "Aloud" : action.label)}
    </button>
  );
}
