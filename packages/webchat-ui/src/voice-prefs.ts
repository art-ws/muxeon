// The preferences of the voice mode (§24.8, FR-228) — one record, one localStorage key,
// the discipline of prefs.ts: junk falls back to the default, field by field, and a
// blocked storage degrades silently. Every default works, so the mode needs no visit to
// the settings.

import type { UtteranceRules, VoiceSendMode } from "./voice-utterance";

export interface VoicePrefs {
  /** Speech language; absent ⇒ the panel's. */
  readonly lang?: string;
  readonly mode: VoiceSendMode;
  /** Seconds of silence that send. */
  readonly pause: number;
  /** The send word; absent ⇒ the one of the speech language. */
  readonly word?: string;
  /** Attach the recording to the message. */
  readonly attach: boolean;
  /** Seconds without a word that switch the mode off; 0 ⇒ it stays on (§24.3). */
  readonly silence: number;
  /** Mark the sentence being read aloud (§24.7). */
  readonly highlight: boolean;
  /** The waves over the line (§24.14). */
  readonly waves: boolean;
}

export const DEFAULT_VOICE_PREFS: VoicePrefs = {
  mode: "both",
  pause: 2.5,
  attach: false,
  silence: 30,
  highlight: true,
  waves: true,
};
export const PAUSE_MIN = 1;
export const PAUSE_MAX = 10;
/** All longer than the longest pause that sends: a message is never cut off by this. */
export const SILENCES: readonly number[] = [30, 60, 120, 300, 0];

const MODES: readonly VoiceSendMode[] = ["both", "pause", "word", "manual"];
const SEND_WORDS: Readonly<Record<string, string>> = { ru: "отправить", uk: "надіслати" };
const KEY = "muxeon-pref:voice";

export const defaultSendWord = (lang: string): string => SEND_WORDS[lang] ?? "send";

/** The language really used: the chosen one, the panel's, or whatever is installed. */
export function speechLang(
  prefs: VoicePrefs,
  panelLang: string,
  installed: readonly string[],
): string {
  for (const lang of [prefs.lang, panelLang]) {
    if (lang !== undefined && installed.includes(lang)) return lang;
  }
  return installed[0] ?? "en";
}

export const rulesOf = (prefs: VoicePrefs, lang: string): UtteranceRules => ({
  mode: prefs.mode,
  pause: prefs.pause,
  word: prefs.word ?? defaultSendWord(lang),
});

interface PrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadVoicePrefs(storage: PrefStorage = localStorage): VoicePrefs {
  try {
    return normalize(JSON.parse(storage.getItem(KEY) ?? "{}"));
  } catch {
    return DEFAULT_VOICE_PREFS; // junk JSON or blocked storage
  }
}

export function saveVoicePrefs(prefs: VoicePrefs, storage: PrefStorage = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // not persisted — the choice still holds for the session
  }
}

function normalize(value: unknown): VoicePrefs {
  if (typeof value !== "object" || value === null) return DEFAULT_VOICE_PREFS;
  const { lang, mode, pause, word, attach, silence, highlight, waves } = value as Record<
    string,
    unknown
  >;
  return {
    ...(typeof lang === "string" ? { lang } : {}),
    mode: MODES.find((known) => known === mode) ?? DEFAULT_VOICE_PREFS.mode,
    pause:
      typeof pause === "number" && pause >= PAUSE_MIN && pause <= PAUSE_MAX
        ? pause
        : DEFAULT_VOICE_PREFS.pause,
    ...(typeof word === "string" && word.trim() !== "" ? { word } : {}),
    attach: attach === true,
    silence: SILENCES.find((known) => known === silence) ?? DEFAULT_VOICE_PREFS.silence,
    highlight: highlight !== false,
    waves: waves !== false,
  };
}
