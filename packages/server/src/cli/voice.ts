// `muxeon voice fetch|check` (§24.9, FR-227): the voice mode's operator tools. Both work
// without a running server — they only need to know where the config lives.
//
//   fetch [lang…]  downloads the recognizer and the speech models the BROWSER runs,
//                  each pinned by size and SHA-256 in the manifest; default: en/ru/uk
//   check          says what is missing, and has the configured command read a phrase

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  discoverConfig,
  parseConfig,
  resolveEnv,
  resolveRefs,
  validateVoice,
} from "@muxeon/config";
import {
  type VoiceAsset,
  installedVoiceAssets,
  voiceAssetUrl,
  voiceAssetsDir,
  voiceAssetsFor,
} from "@muxeon/webchat";
import { assertTtsCommand, runTts } from "../tts";
import type { CliIO } from "./cli";

/** What `fetch` takes without arguments: one model covers all three. */
const DEFAULT_LANGS = ["en", "ru", "uk"];
/** Said aloud by `check`, by language; anything else gets the English phrase. */
const TEST_PHRASES: Readonly<Record<string, string>> = {
  en: "Voice check. The synthesis command works.",
  ru: "Проверка голоса. Команда озвучки работает.",
};

export async function runVoiceCli(argv: readonly string[], io: CliIO): Promise<number> {
  const [action, ...rest] = argv;
  const { langs, config } = parseVoiceArgs(rest);
  const location = discoverConfig({
    startDir: io.cwd ?? process.cwd(),
    ...(config !== undefined ? { explicitPath: config } : {}),
  });
  const dir = voiceAssetsDir(location.configDir);
  if (action === "fetch") return await fetchAssets(langs, dir, io);
  if (action === "check" && langs.length === 0) return await check(location.configFile, dir, io);
  io.stderr("usage: muxeon voice fetch [<lang>…] | voice check [--config <path>]");
  return 2;
}

function parseVoiceArgs(argv: readonly string[]): { langs: string[]; config?: string } {
  const langs: string[] = [];
  let config: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === "--config") {
      config = argv[i + 1];
      if (config === undefined) throw new Error("flag --config needs a value");
      i += 1;
    } else if (arg.startsWith("-")) throw new Error(`unknown flag ${arg}`);
    else langs.push(arg);
  }
  return { langs, ...(config !== undefined ? { config } : {}) };
}

async function fetchAssets(langs: readonly string[], dir: string, io: CliIO): Promise<number> {
  const assets = voiceAssetsFor(langs.length === 0 ? DEFAULT_LANGS : langs);
  await mkdir(dir, { recursive: true });
  for (const asset of assets) {
    if (await isIntact(join(dir, asset.file), asset)) {
      io.stdout(`${asset.file}: already here`);
      continue;
    }
    io.stdout(`${asset.file}: downloading ${megabytes(asset.size)}`);
    await download(asset, dir, io);
  }
  io.stdout(`ready in ${dir} — reload the panel`);
  return 0;
}

/** Download into a temp file, verify, then rename — a broken file never gets the name. */
async function download(asset: VoiceAsset, dir: string, io: CliIO): Promise<void> {
  const transport = io.fetchImpl ?? fetch;
  const tmp = join(dir, `.tmp-${asset.file}`);
  try {
    const response = await transport(new Request(voiceAssetUrl(asset)));
    if (!response.ok || response.body === null) {
      throw new Error(`${asset.file}: HTTP ${response.status}`);
    }
    const hash = createHash("sha256");
    let size = 0;
    const out = await open(tmp, "w");
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > asset.size) break; // already wrong — do not fill the disk with it
        hash.update(chunk);
        await out.write(chunk);
      }
    } finally {
      await out.close();
    }
    if (size !== asset.size || hash.digest("hex") !== asset.sha256) {
      throw new Error(`${asset.file}: does not match the manifest — refused`);
    }
    await rename(tmp, join(dir, asset.file));
  } finally {
    await rm(tmp, { force: true });
  }
}

async function isIntact(path: string, asset: VoiceAsset): Promise<boolean> {
  if ((await stat(path).catch(() => undefined))?.size !== asset.size) return false;
  return (
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex") === asset.sha256
  );
}

async function check(configFile: string, dir: string, io: CliIO): Promise<number> {
  let ok = true;
  const assets = await installedVoiceAssets(dir);
  if (assets === undefined) {
    ok = false;
    io.stdout(`recognizer: not installed in ${dir} — run "muxeon voice fetch"`);
  } else {
    const langs = assets.models.flatMap((model) => model.languages);
    io.stdout(`recognizer: ${langs.join(", ")}`);
  }
  // Only the `voice` block is resolved: the check must not demand channel secrets in
  // the operator's shell (the §7.3 rule of the other CLI commands).
  const raw = resolveRefs(parseConfig(readFileSync(configFile, "utf8")), { baseFile: configFile });
  const block = (raw as { voice?: unknown }).voice;
  if (block === undefined) {
    io.stdout(`synthesis: no "voice" block in ${configFile}`);
    return 1;
  }
  try {
    const { tts } = validateVoice(resolveEnv(block, (name) => process.env[name]).value, "/voice");
    assertTtsCommand(tts);
    const lang = Object.keys(tts.voices ?? {})[0] ?? "en";
    const phrase = TEST_PHRASES[lang.split("-")[0] ?? ""] ?? (TEST_PHRASES.en as string);
    const started = performance.now();
    const audio = await runTts(tts, phrase, lang);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    io.stdout(`synthesis: ok — ${megabytes(audio.byteLength)} of audio in ${seconds}s (${lang})`);
  } catch (error) {
    ok = false;
    io.stdout(`synthesis: ${error instanceof Error ? error.message : String(error)}`);
  }
  return ok ? 0 : 1;
}

const megabytes = (bytes: number): string =>
  bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
