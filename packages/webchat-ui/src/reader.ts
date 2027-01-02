// Marks the sentence being read aloud and keeps it in view (§24.7, FR-229). An extra, and
// it behaves like one: whatever it lacks — the recognizer's files, a browser that can mark
// text, the message on the page — the voice is heard all the same, only nothing is marked.

import type { Playback } from "./browser-sound";
import { type Cue, sentenceAt, sentenceCues } from "./read-along";
import { canMark, mark, spokenPage } from "./spoken-page";
import type { VoiceOffer } from "./types";
import { haveVoiceFiles } from "./voice-files";
import { VOICE_RATE } from "./voice-recognizer";
import { filesFor, openVoiceThread, post } from "./voice-thread";
import type { FromWorker } from "./voice-worker";

const TICK_MS = 100;
/** Room kept between the marked sentence and the edge of the feed, px. */
const MARGIN = 24;

/** Mark along with `playback` until the returned function is called. */
export function readAlong(
  messageId: string,
  playback: Playback,
  offer: VoiceOffer,
  lang: string,
): () => void {
  const files = filesFor(offer, lang);
  if (!canMark() || files === undefined) return () => undefined;
  let closed = false;
  let worker: Worker | undefined;
  let ticking: ReturnType<typeof setInterval> | undefined;
  let scroll: (() => void) | undefined;

  const run = async (): Promise<void> => {
    // 36 MB are not downloaded for this; they are here once the voice mode was used.
    if (!(await haveVoiceFiles(files)) || closed) return;
    let page = spokenPage(messageId, lang);
    if (page === undefined) return;
    const { words } = page;
    let cues: readonly Cue[] = [];
    let shown: number | undefined;
    const view = followFeed(page.sentences[0]);
    scroll = view.close;
    const tick = (): void => {
      // The first sentence needs no recognition: it is where every reading begins.
      const sentence = sentenceAt(cues, playback.position()) ?? 0;
      // A range whose text was taken off the page collapses.
      if (sentence === shown && page?.sentences[sentence]?.collapsed === false) return;
      page = spokenPage(messageId, lang); // the feed may have drawn it anew
      const range = page?.sentences[sentence];
      mark(range);
      if (range !== undefined && sentence !== shown) view.reveal(range);
      shown = sentence;
    };
    tick();
    ticking = setInterval(tick, TICK_MS);

    const [thread, pcm] = await Promise.all([
      openVoiceThread(files, lang, "", () => undefined),
      resample(playback.buffer),
    ]);
    if (closed) return thread.terminate();
    worker = thread;
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === "times") cues = sentenceCues(words, data.words);
    };
    post(worker, { type: "times", pcm }, [pcm.buffer]);
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    worker?.terminate();
    clearInterval(ticking);
    scroll?.();
    mark(undefined);
  };
  run().catch((error) => {
    // A mark that no longer moves would be a lie; the voice itself is fine.
    close();
    console.warn("muxeon: reading along is off for this answer:", error);
  });
  return close;
}

async function resample(buffer: AudioBuffer): Promise<Float32Array> {
  const length = Math.ceil(buffer.duration * VOICE_RATE);
  const context = new OfflineAudioContext(1, length, VOICE_RATE);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.start();
  return (await context.startRendering()).getChannelData(0);
}

/** Where the last reading left a feed: still there ⇒ nobody has scrolled it since. */
const left = new WeakMap<Element, number>();

/**
 * Scrolls the feed after the voice — only when a sentence is out of sight, and only until
 * the person scrolls: from then on the place is theirs. A message that is out of sight to
 * begin with is not scrolled to, unless it was the reading that moved the feed away.
 */
function followFeed(first: Range | undefined): { reveal(range: Range): void; close(): void } {
  const feed = first?.startContainer.parentElement?.closest(".feed");
  const bubble = first?.startContainer.parentElement?.closest(".bubble");
  if (!feed || !bubble) return { reveal: () => undefined, close: () => undefined };
  const frame = feed.getBoundingClientRect();
  const box = bubble.getBoundingClientRect();
  let following =
    (box.bottom > frame.top && box.top < frame.bottom) || left.get(feed) === feed.scrollTop;
  let moved = false;
  const yieldToPerson = (): void => {
    following = false;
  };
  const byHand = ["wheel", "touchmove"] as const;
  for (const type of byHand) feed.addEventListener(type, yieldToPerson, { passive: true });
  return {
    reveal: (range) => {
      if (!following) return;
      const at = range.getBoundingClientRect();
      const seen = feed.getBoundingClientRect();
      // The composer, and the waves above it, float over the end of the feed: what is
      // under them is not seen.
      const composer = feed.parentElement?.querySelector(":scope > .composer");
      const cover = composer?.querySelector(":scope > .voice-waves") ?? composer;
      const bottom = Math.min(seen.bottom, cover?.getBoundingClientRect().top ?? seen.bottom);
      if (at.top >= seen.top + MARGIN && at.bottom <= bottom - MARGIN) return;
      moved = true;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      feed.scrollBy({
        top: at.top - seen.top - (bottom - seen.top) / 4,
        behavior: calm ? "auto" : "smooth",
      });
    },
    close: () => {
      for (const type of byHand) feed.removeEventListener(type, yieldToPerson);
      if (moved && following) left.set(feed, feed.scrollTop);
      else left.delete(feed);
    },
  };
}
