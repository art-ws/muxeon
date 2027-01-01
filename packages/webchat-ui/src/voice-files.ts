// The recognizer's files in the browser (§24.9, FR-227): downloaded once from OUR server,
// kept in Cache Storage under their hash — a new manifest is a new key, and what is no
// longer named is dropped.

import type { VoiceFile } from "./types";

const CACHE = "muxeon-voice";

/** A cache key: never requested, only looked up. */
const keyOf = (file: VoiceFile): string => `voice-cache/${file.sha256}`;

/** Are they all here already? */
export async function haveVoiceFiles(files: readonly VoiceFile[]): Promise<boolean> {
  const cache = await caches.open(CACHE).catch(() => undefined);
  const kept = await Promise.all(files.map((file) => cache?.match(keyOf(file))));
  return kept.every((response) => response !== undefined);
}

/** Fetch what is missing, reporting 0…1 of the whole; answers in the order asked. */
export async function loadVoiceFiles(
  files: readonly VoiceFile[],
  progress: (part: number) => void,
): Promise<ArrayBuffer[]> {
  const cache = await caches.open(CACHE).catch(() => undefined); // private mode: no cache
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let done = 0;
  const loaded: ArrayBuffer[] = [];
  for (const file of files) {
    const kept = await cache?.match(keyOf(file));
    if (kept !== undefined) {
      loaded.push(await kept.arrayBuffer());
      done += file.size;
      continue;
    }
    const bytes = await download(file, (size) => progress((done + size) / total));
    done += file.size;
    await cache?.put(keyOf(file), new Response(bytes)).catch(() => undefined); // no room
    loaded.push(bytes);
  }
  const live = new Set(files.map((file) => new URL(keyOf(file), document.baseURI).href));
  for (const request of (await cache?.keys()) ?? []) {
    if (!live.has(request.url)) await cache?.delete(request);
  }
  return loaded;
}

async function download(file: VoiceFile, progress: (size: number) => void): Promise<ArrayBuffer> {
  const response = await fetch(`api/voice/assets/${encodeURIComponent(file.file)}`);
  if (!response.ok || response.body === null) throw new Error(`${file.file}: ${response.status}`);
  const bytes = new Uint8Array(file.size);
  let size = 0;
  const reader = response.body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    if (size + part.value.length > file.size) throw new Error(`${file.file}: wrong size`);
    bytes.set(part.value, size);
    size += part.value.length;
    progress(size);
  }
  if (size !== file.size) throw new Error(`${file.file}: cut off`);
  return bytes.buffer;
}
