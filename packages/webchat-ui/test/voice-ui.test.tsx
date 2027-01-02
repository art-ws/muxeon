// The voice mode on the screen (§24.3, §24.7, §24.8): the button, the line, ▶ and the
// settings block — and that none of it exists on a server without the mode.

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatView } from "../src/Chat";
import { Composer } from "../src/Composer";
import { SettingsView } from "../src/Settings";
import { VoiceLine } from "../src/VoiceLine";
import { Observable } from "../src/observable";
import { Speaker } from "../src/speaker";
import { type SpeechApi, SpeechContext } from "../src/speech-context";
import { applyEvent, applyHistoryPage, initialState } from "../src/store";
import type { ChatRecord, PeerInfo, SpeechView } from "../src/types";
import type { ComposerVoice } from "../src/use-voice";
import type { VoiceMode, VoiceView } from "../src/voice-mode";
import {
  DEFAULT_VOICE_PREFS,
  PAUSE_MAX,
  SILENCES,
  type VoicePrefs,
  loadVoicePrefs,
  rulesOf,
  saveVoicePrefs,
  speechLang,
} from "../src/voice-prefs";
import { wavBytes } from "../src/wav";

const modeWith = (view: VoiceView, notice?: string): VoiceMode =>
  ({ view: new Observable(view), notice: new Observable(notice) }) as unknown as VoiceMode;

const line = (view: VoiceView, notice?: string): string =>
  renderToStaticMarkup(
    <VoiceLine mode={modeWith(view, notice)} level={new Observable(0)} onClose={() => undefined} />,
  );

const count = (html: string, what: string): number => html.split(what).length - 1;

describe("the voice line", () => {
  test("listening: the state in words, no main action until something is said", () => {
    const html = line({ kind: "listening", final: "", tentative: "", muted: false });
    expect(html).toContain("Listening");
    expect(html).not.toContain("Send now");
    expect(count(html, "<button")).toBe(2); // the microphone and ×
  });

  test("words: settled and tentative ones differ, the countdown is on the send button", () => {
    const html = line({
      kind: "listening",
      final: "Проверь",
      tentative: "стенд",
      muted: false,
      countdown: 0.4,
    });
    expect(html).toContain('<span class="tentative">стенд</span>');
    expect(html).toContain("--progress:0.4");
    expect(html).toContain("Correct the text");
  });

  test("muted, loading, speaking and a problem each say what they are", () => {
    expect(line({ kind: "listening", final: "", tentative: "", muted: true })).toContain(
      "The microphone is off",
    );
    expect(line({ kind: "loading", progress: 0.42 })).toContain("Getting ready… 42%");
    const waiting = { kind: "listening", final: "", tentative: "", muted: false } as const;
    expect(line({ ...waiting, preparing: true })).toContain("The voice is being prepared");
    const speaking = line({ kind: "speaking" });
    expect(speaking).toContain("The agent is speaking");
    expect(speaking).toContain("Stop");
    const problem = line({ kind: "problem", problem: "insecure" });
    expect(problem).toContain("only over HTTPS or on localhost");
    expect(problem).toContain("Try again");
  });

  test("a remark goes under the line", () => {
    expect(line({ kind: "sending", text: "Проверь." }, "Sent without the recording")).toContain(
      "Sent without the recording",
    );
  });
});

const composer = (voice?: Partial<ComposerVoice>): string =>
  renderToStaticMarkup(
    <Composer
      onSend={async () => undefined}
      voice={
        voice === undefined
          ? undefined
          : {
              mode: undefined,
              level: new Observable(0),
              loudness: () => undefined,
              start: () => undefined,
              stop: () => undefined,
              bind: () => () => undefined,
              ...voice,
            }
      }
    />,
  );

describe("the composer", () => {
  test("without the mode on the server there is no button", () => {
    expect(composer()).not.toContain("oice mode");
    expect(composer({})).toContain('title="Voice mode"');
  });

  test("the line replaces the field; correcting brings the field back with the reason", () => {
    const listening = { kind: "listening", final: "", tentative: "", muted: false } as const;
    const on = composer({ mode: modeWith(listening) });
    expect(on).toContain("voice-line");
    expect(on).toContain('class="composer-shell" hidden=""');
    const editing = composer({ mode: modeWith({ kind: "editing", error: "the agent is paused" }) });
    expect(editing).not.toContain("voice-line");
    expect(editing).toContain("the agent is paused");
    expect(editing).toContain("Back to voice mode");
  });

  test("the waves: with the line, not with the field, a problem or the setting off", () => {
    const listening = { kind: "listening", final: "", tentative: "", muted: false } as const;
    const waves = (view: VoiceView, voice: Partial<ComposerVoice> = {}): boolean =>
      composer({ mode: modeWith(view), ...voice }).includes("voice-waves");
    expect(waves(listening)).toBe(true);
    expect(waves({ kind: "speaking" })).toBe(true);
    expect(waves({ kind: "loading" })).toBe(false);
    expect(waves({ kind: "editing" })).toBe(false);
    expect(waves({ kind: "problem", problem: "denied" })).toBe(false);
    expect(waves(listening, { loudness: undefined })).toBe(false);
    expect(composer({})).not.toContain("voice-waves");
  });
});

const PEER: PeerInfo = { name: "dev", status: "idle", queueDepth: 0, unread: 0 };
const record = (id: string, from: string, extra: Partial<ChatRecord> = {}): ChatRecord => ({
  id,
  from,
  to: from === "dev" ? "alex" : "dev",
  kind: "message",
  ts: 1,
  payload: "текст",
  ...extra,
});

function chat(records: readonly ChatRecord[], speech?: Record<string, SpeechView>, peer = PEER) {
  const speaker = new Speaker({
    sound: { play: () => Promise.resolve(), stop: () => undefined },
    request: () => Promise.resolve({ state: "pending" }),
    settled: () => undefined,
  });
  const api: SpeechApi | undefined =
    speech === undefined
      ? undefined
      : { speaker, speechOf: (id) => speech[id], play: () => undefined };
  return renderToStaticMarkup(
    <SpeechContext.Provider value={api}>
      <ChatView
        peer={peer}
        thread={{ records, loaded: true }}
        phases={{}}
        isPeer={(name) => name !== "alex"}
        self="alex"
        onLoadOlder={() => undefined}
      />
    </SpeechContext.Provider>,
  );
}

describe("▶ on a message", () => {
  test("on what the agent wrote — not on ours, not on a console's output", () => {
    const records = [
      record("1", "dev"),
      record("2", "alex"),
      record("3", "dev", { origin: "raw", raw: true }),
      record("4", "dev", { payload: { blobs: [{ blob: "b" }] } }),
    ];
    expect(count(chat(records, {}), 'title="Read aloud"')).toBe(1);
    expect(chat(records)).not.toContain("Read aloud"); // no voice mode on this server
    expect(chat([record("1", "dev")], {}, { ...PEER, type: "user" })).not.toContain("Read aloud");
  });

  test("a failure, a cut and an empty one are said in words", () => {
    const html = chat([record("1", "dev"), record("2", "dev"), record("3", "dev")], {
      "1": { state: "failed", reason: "TIMEOUT" },
      "2": { state: "ready", blob: "b", truncated: true },
      "3": { state: "skipped" },
    });
    expect(html).toContain("not read aloud");
    expect(html).toContain('title="Try again"');
    expect(html).toContain("only the beginning");
    expect(html).toContain("nothing to read");
  });
});

describe("speech in the store", () => {
  test("comes with a page, changes with an event, leaves with the record", () => {
    let state = applyHistoryPage(initialState, "dev", {
      records: [record("1", "dev"), record("2", "dev")],
      speech: { "1": { state: "ready", blob: "b" } },
    });
    const on = (event: Parameters<typeof applyEvent>[1]): void => {
      state = applyEvent(state, event, (name) => name === "alex");
    };
    on({ type: "speech", peer: "dev", id: "2", speech: { state: "pending" } });
    expect(Object.keys(state.speech)).toEqual(["1", "2"]);
    on({ type: "history-cleared", peer: "dev", ids: ["1"] });
    expect(Object.keys(state.speech)).toEqual(["2"]);
    on({ type: "history-cleared", peer: "dev" });
    expect(state.speech).toEqual({});
  });
});

const noop = (): void => undefined;
const settings = (prefs?: VoicePrefs): string =>
  renderToStaticMarkup(
    <SettingsView
      follow={false}
      onFollow={noop}
      theme="light"
      onTheme={noop}
      lang="ru"
      onLang={noop}
      transport
      onTransport={noop}
      flat={false}
      onFlat={noop}
      agentFilter={false}
      onAgentFilter={noop}
      prompts={false}
      onPrompts={noop}
      topics
      onTopics={noop}
      showTokens
      onShowTokens={noop}
      tools={new Set()}
      onTools={noop}
      peers={[]}
      visibility={{ mode: "all", selected: new Set() }}
      onVisibility={noop}
      {...(prefs !== undefined
        ? { voice: { prefs, onPrefs: noop, lang: "ru", langs: ["en", "ru", "uk"] } }
        : {})}
    />,
  );

describe("the Voice block of the settings", () => {
  test("one section of its own — and none when the server has no voice mode", () => {
    expect(settings()).not.toContain("<h2>Voice</h2>");
    const html = settings(DEFAULT_VOICE_PREFS);
    expect(count(html, "<h2>Voice</h2>")).toBe(1);
    for (const label of [
      "Speech language",
      "Pause",
      "Send word",
      "Attach the recording",
      "Highlight",
      "Animated waves",
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('placeholder="отправить"');
    expect(html).toMatch(/русский/i);
  });

  test("the silence that switches the mode off: half a minute unless chosen otherwise", () => {
    expect(DEFAULT_VOICE_PREFS.silence).toBe(30);
    expect(settings(DEFAULT_VOICE_PREFS)).toContain('<option value="30" selected="">30 s</option>');
    expect(settings({ ...DEFAULT_VOICE_PREFS, silence: 0 })).toContain('selected="">never<');
    // never shorter than a pause that is still to send the message — twice the longest
    expect(Math.min(...SILENCES.filter((s) => s > 0))).toBeGreaterThan(2 * PAUSE_MAX);
  });

  test("what does not apply is not shown", () => {
    for (const mode of ["word", "manual"] as const) {
      const html = settings({ ...DEFAULT_VOICE_PREFS, mode });
      expect(html).not.toContain("Silence that ends");
      expect(html).toContain("Send word");
    }
    expect(settings({ ...DEFAULT_VOICE_PREFS, mode: "pause" })).not.toContain("Send word");
  });
});

describe("voice preferences", () => {
  const storage = (value?: string) => {
    let kept = value ?? null;
    return {
      getItem: () => kept,
      setItem: (_: string, next: string) => {
        kept = next;
      },
    };
  };

  test("round-trip; junk falls back field by field", () => {
    const box = storage();
    expect(loadVoicePrefs(box)).toEqual(DEFAULT_VOICE_PREFS);
    const mine: VoicePrefs = {
      lang: "en",
      mode: "manual",
      pause: 4,
      word: "over",
      attach: true,
      silence: 0,
      highlight: false,
      waves: false,
    };
    saveVoicePrefs(mine, box);
    expect(loadVoicePrefs(box)).toEqual(mine);
    expect(loadVoicePrefs(storage("{oops"))).toEqual(DEFAULT_VOICE_PREFS);
    expect(loadVoicePrefs(storage('{"mode":"loud","pause":99,"word":" ","lang":"en"}'))).toEqual({
      ...DEFAULT_VOICE_PREFS,
      lang: "en",
    });
  });

  test("the language: the chosen one, the panel's, or what is installed; the word follows", () => {
    expect(speechLang(DEFAULT_VOICE_PREFS, "ru", ["en", "ru"])).toBe("ru");
    expect(speechLang({ ...DEFAULT_VOICE_PREFS, lang: "en" }, "ru", ["en", "ru"])).toBe("en");
    expect(speechLang({ ...DEFAULT_VOICE_PREFS, lang: "fr" }, "ru", ["de"])).toBe("de");
    expect(rulesOf(DEFAULT_VOICE_PREFS, "ru").word).toBe("отправить");
    expect(rulesOf(DEFAULT_VOICE_PREFS, "de").word).toBe("send");
  });
});

test("the recording is a plain 16-bit mono WAV", () => {
  const wav = Buffer.from(wavBytes(Float32Array.from([0, 1, -1, 2]), 16_000));
  expect(wav.toString("latin1", 0, 4) + wav.toString("latin1", 8, 16)).toBe("RIFFWAVEfmt ");
  expect(wav.readUInt32LE(24)).toBe(16_000);
  expect(wav.readUInt32LE(40)).toBe(8);
  expect([0, 1, 2, 3].map((i) => wav.readInt16LE(44 + i * 2))).toEqual([0, 32767, -32767, 32767]);
});
