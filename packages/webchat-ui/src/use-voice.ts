// The voice mode wired to this panel (§24.3, FR-218): one speaker for the tab, at most one
// mode — for the chat that is open — and the lock that keeps a browser to one listener.
// The behaviour is in voice-mode.ts and speaker.ts; this is the plumbing between them,
// the browser and the store.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Draft } from "./Composer";
import { requestSpeech, uploadBlob } from "./api";
import { BrowserSound } from "./browser-sound";
import { type Attachment, addAttachment, appendPrompt, captureName } from "./draft";
import { loadDraft, saveDraft } from "./draft-store";
import { useT } from "./i18n-context";
import { Observable } from "./observable";
import { readAlong } from "./reader";
import { Speaker } from "./speaker";
import type { SpeechApi } from "./speech-context";
import type { ChatRecord, SpeechView, VoiceOffer } from "./types";
import { openEars } from "./voice-ears";
import { type Ears, VoiceError, VoiceMode } from "./voice-mode";
import { type VoicePrefs, rulesOf } from "./voice-prefs";
import { VOICE_RATE } from "./voice-recognizer";
import { wavBytes } from "./wav";

/** What the composer needs of it. */
export interface ComposerVoice {
  /** The running mode; absent ⇒ off. */
  readonly mode: VoiceMode | undefined;
  readonly level: Observable<number>;
  /** Loudness of the answer being heard; absent ⇒ the waves are switched off (§24.14). */
  readonly loudness: (() => number | undefined) | undefined;
  start(): void;
  stop(): void;
  /** Where the mode puts a text to be edited; returns the undo. */
  bind(insert: (text: string) => void): () => void;
}

export function useVoice(options: {
  /** Absent ⇒ the server has no voice mode: nothing below is offered. */
  offer: VoiceOffer | undefined;
  lang: string;
  prefs: VoicePrefs;
  /** The open agent chat; undefined ⇒ the mode cannot be on. */
  peer: string | undefined;
  /** The agent of the open chat is at work: an answer may be on its way. */
  working: boolean;
  /** Words the recognizer should expect (§24.4), the likelier first. */
  context: () => string;
  onSend: (draft: Draft) => Promise<void>;
  speechOf: (messageId: string) => SpeechView | undefined;
  onSpeech: (messageId: string, view: SpeechView) => void;
}): {
  composer: ComposerVoice | undefined;
  speech: SpeechApi | undefined;
  /** Feed events, as they arrive. */
  onMessage(record: ChatRecord): void;
  onSpeech(messageId: string, view: SpeechView): void;
  onReconnect(): void;
} {
  const t = useT();
  const latest = useRef({ ...options, t });
  latest.current = { ...options, t };
  const sound = useRef(new BrowserSound()).current;
  const level = useRef(new Observable(0)).current;
  const insert = useRef<((text: string) => void) | undefined>(undefined);
  const speaker = useMemo(
    () =>
      new Speaker({
        sound,
        request: requestSpeech,
        settled: (id, view) => latest.current.onSpeech(id, view),
      }),
    [sound],
  );
  // Read late, like everything here: the preference applies from the next answer on.
  sound.onStart = (playback) => {
    const { offer, prefs, lang } = latest.current;
    const { playing } = speaker.state.get();
    if (!prefs.highlight || offer === undefined || playing === undefined) return () => undefined;
    return readAlong(playing, playback, offer, lang);
  };
  const [running, setRunning] = useState<{ peer: string; mode: VoiceMode } | undefined>(undefined);
  const runningRef = useRef(running);
  runningRef.current = running;

  const stop = useCallback((): void => {
    runningRef.current?.mode.close();
    setRunning(undefined);
    sound.rest();
  }, [sound]);

  const start = (): void => {
    const { offer, peer, lang, prefs } = latest.current;
    if (offer === undefined || peer === undefined || runningRef.current !== undefined) return;
    const audio = sound.unlock(); // in the click, or the browser keeps it silent
    const mode = new VoiceMode({
      speaker,
      rules: rulesOf(prefs, lang),
      ...(prefs.silence > 0
        ? {
            silence: {
              after: prefs.silence * 1000,
              awaiting: () => latest.current.working,
              off: stop,
            },
          }
        : {}),
      openEars: (listener) =>
        oneTab(
          () => listener.lost(new VoiceError("taken")),
          () =>
            openEars(
              {
                audio,
                offer,
                lang,
                context: latest.current.context(),
                level: (value) => level.set(value),
              },
              listener,
            ),
        ),
      send: async (text, recording) => {
        const blobs: Attachment[] = [];
        let warning: string | undefined;
        if (prefs.attach && recording !== undefined) {
          try {
            const type = "audio/wav";
            const file = new File(
              [wavBytes(recording, VOICE_RATE)],
              captureName("voice", Date.now(), type),
              { type },
            );
            blobs.push(...addAttachment([], await uploadBlob(file)));
          } catch (error) {
            // The text is the message; the recording only accompanies it (§24.4).
            warning = `${latest.current.t("Sent without the recording")}: ${reasonOf(error)}`;
          }
        }
        await latest.current.onSend({ text, blobs });
        return warning;
      },
      toComposer: (text) => {
        if (insert.current !== undefined) return insert.current(text);
        // The chat is already closed: its composer will find the words in the draft.
        const draft = loadDraft(peer);
        saveDraft(peer, { ...draft, text: appendPrompt(draft.text, text) });
      },
    });
    setRunning({ peer, mode });
  };

  // Leaving the chat — or the panel — switches the mode off (§24.3).
  const { peer } = options;
  useEffect(() => {
    if (runningRef.current !== undefined && runningRef.current.peer !== peer) stop();
  }, [peer, stop]);
  useEffect(() => {
    return () => {
      runningRef.current?.mode.close();
      speaker.stop();
      sound.rest();
    };
  }, [speaker, sound]);

  const { speechOf } = options;
  const offered = options.offer !== undefined;
  const speech = useMemo<SpeechApi | undefined>(
    () =>
      offered
        ? {
            speaker,
            speechOf,
            play: (from, id) => {
              sound.unlock();
              speaker.only(from, id, latest.current.lang);
            },
          }
        : undefined,
    [offered, speaker, sound, speechOf],
  );
  const bind = useCallback((to: (text: string) => void): (() => void) => {
    insert.current = to;
    return () => {
      if (insert.current === to) insert.current = undefined;
    };
  }, []);

  return {
    composer:
      offered && peer !== undefined
        ? {
            mode: running?.peer === peer ? running.mode : undefined,
            level,
            loudness: options.prefs.waves ? sound.loudness : undefined,
            start,
            stop,
            bind,
          }
        : undefined,
    speech,
    // Stable enough for the feed's one-time subscription: everything is read late.
    onMessage: (record) => {
      const open = runningRef.current;
      if (open === undefined || record.from !== open.peer || record.kind !== "message") return;
      if (record.raw === true || record.origin === "raw") return; // a console's output
      speaker.add(open.peer, record.id, latest.current.lang);
    },
    onSpeech: (id, view) => speaker.onSpeech(id, view),
    onReconnect: () => speaker.refresh(),
  };
}

/**
 * Only one tab of a browser listens (§24.3): a second one takes the microphone over, and
 * this one learns it through `taken`. Without Web Locks every tab is on its own.
 */
async function oneTab(taken: () => void, open: () => Promise<Ears>): Promise<Ears> {
  const locks = (navigator as { locks?: LockManager }).locks;
  const held = Promise.withResolvers<void>();
  let mine = true;
  locks
    ?.request("muxeon-voice-mode", { steal: true }, () => held.promise)
    .catch(() => {
      if (mine) taken();
    });
  const release = (): void => {
    mine = false;
    held.resolve();
  };
  try {
    const ears = await open();
    return {
      ...ears,
      close: () => {
        ears.close();
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
