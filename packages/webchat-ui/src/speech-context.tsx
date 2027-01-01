// Speech of agent messages, for the bubbles (§24.7, FR-226) — the reactions-context
// pattern: no component between the panel and the bubble carries it. Absent ⇒ the server
// has no voice mode and no bubble shows a ▶.

import { createContext, useContext } from "react";
import type { Speaker } from "./speaker";
import type { SpeechView } from "./types";

export interface SpeechApi {
  readonly speaker: Speaker;
  /** The server's state of one message's speech. */
  speechOf(messageId: string): SpeechView | undefined;
  /** ▶ — from a click. */
  play(peer: string, messageId: string): void;
}

export const SpeechContext = createContext<SpeechApi | undefined>(undefined);

export const useSpeech = (): SpeechApi | undefined => useContext(SpeechContext);
