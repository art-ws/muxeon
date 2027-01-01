// The speech recognizer the BROWSER runs in the voice mode (§24.9, FR-227): which files
// it is made of, where they come from and what they must be. The coordinator never
// executes any of them — it downloads them once (`muxeon voice fetch`), checks them
// against this manifest and serves them to the panel, so the mode depends on no foreign
// network and no foreign page can change the engine under it.
//
// Engine: tinyasr (Apache-2.0) with the Silero voice-activity model (MIT); see NOTICE.
// Upgrading is a deliberate edit of this file: new revisions, new sizes, new hashes.

import { stat } from "node:fs/promises";
import { join } from "node:path";

const ENGINE_REVISION = "82df8aaa266baacd80f54f80459028dd24e55b31";
const MODELS_REVISION = "688bb321efd4609a4ff1378647faba0a6ce4e48e";
const ENGINE_URL = `https://raw.githubusercontent.com/dkaraush/tinyasr/${ENGINE_REVISION}/web`;
const MODELS_URL = `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${MODELS_REVISION}/models`;

/** One pinned file (§24.9): a mismatch in size or hash is a refusal, not a warning. */
export interface VoiceAsset {
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
}

/** A speech model and the languages (ISO 639) it recognizes. */
export interface VoiceModel extends VoiceAsset {
  readonly languages: readonly string[];
}

/** The engine: relaxed-SIMD build and its fallback, plus the voice-activity model. */
export const VOICE_ENGINE = {
  relaxed: {
    file: "tinyasr-relaxed.wasm",
    size: 881201,
    sha256: "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d",
  },
  plain: {
    file: "tinyasr.wasm",
    size: 885977,
    sha256: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
  },
  vad: {
    file: "silero_vad.onnx.gz",
    size: 1936861,
    sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
  },
} as const satisfies Record<string, VoiceAsset>;

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    file: "en-ru-uk.tzf.gz",
    languages: ["en", "ru", "uk"],
    size: 33400935,
    sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
  },
  {
    file: "en-es-it-pt.tzf.gz",
    languages: ["es", "it", "pt"],
    size: 32201841,
    sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
  },
  {
    file: "fr-de.tzf.gz",
    languages: ["fr", "de"],
    size: 32274593,
    sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
  },
  {
    file: "pl-cs-sk.tzf.gz",
    languages: ["pl", "cs", "sk"],
    size: 31813763,
    sha256: "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd",
  },
  {
    file: "nl-sv-no-da-is-af.tzf.gz",
    languages: ["nl", "sv", "da", "is", "af"],
    size: 38278216,
    sha256: "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234",
  },
  {
    file: "ro-sq.tzf.gz",
    languages: ["ro", "sq"],
    size: 36809390,
    sha256: "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91",
  },
  {
    file: "hu-fi-et.tzf.gz",
    languages: ["hu", "fi", "et"],
    size: 37774766,
    sha256: "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353",
  },
  {
    file: "el.tzf.gz",
    languages: ["el"],
    size: 35845004,
    sha256: "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361",
  },
  {
    file: "bg-sr-hr-bs-sl-mk.tzf.gz",
    languages: ["bg", "sr", "hr", "bs", "sl", "mk"],
    size: 36792910,
    sha256: "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189",
  },
  {
    file: "be.tzf.gz",
    languages: ["be"],
    size: 36771925,
    sha256: "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744",
  },
  {
    file: "lt-lv.tzf.gz",
    languages: ["lt", "lv"],
    size: 36807639,
    sha256: "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991",
  },
  {
    file: "hi-mr-ur.tzf.gz",
    languages: ["hi", "mr", "ur"],
    size: 31845582,
    sha256: "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed",
  },
  {
    file: "bn.tzf.gz",
    languages: ["bn"],
    size: 35834382,
    sha256: "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791",
  },
  {
    file: "gu-bn-pa-si-or-as.tzf.gz",
    languages: ["gu", "pa", "si", "or", "as"],
    size: 38290793,
    sha256: "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d",
  },
  {
    file: "ta-te-kn-ml.tzf.gz",
    languages: ["ta", "te", "kn", "ml"],
    size: 38749394,
    sha256: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853",
  },
  {
    file: "ja.tzf.gz",
    languages: ["ja"],
    size: 38764152,
    sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
  },
  {
    file: "yue.tzf.gz",
    languages: ["yue"],
    size: 39728127,
    sha256: "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e",
  },
  {
    file: "ko.tzf.gz",
    languages: ["ko"],
    size: 37771646,
    sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
  },
  {
    file: "ar.tzf.gz",
    languages: ["ar"],
    size: 31288180,
    sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3",
  },
  {
    file: "fa.tzf.gz",
    languages: ["fa"],
    size: 35815690,
    sha256: "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f",
  },
  {
    file: "am.tzf.gz",
    languages: ["am"],
    size: 36730123,
    sha256: "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827",
  },
  {
    file: "he.tzf.gz",
    languages: ["he"],
    size: 37799563,
    sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
  },
  {
    file: "id-ms.tzf.gz",
    languages: ["id", "ms"],
    size: 31307736,
    sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac",
  },
  {
    file: "vi.tzf.gz",
    languages: ["vi"],
    size: 36794068,
    sha256: "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
  },
  {
    file: "th-lo.tzf.gz",
    languages: ["th", "lo"],
    size: 36804870,
    sha256: "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8",
  },
  {
    file: "my.tzf.gz",
    languages: ["my"],
    size: 35838550,
    sha256: "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce",
  },
  {
    file: "en-km.tzf.gz",
    languages: ["km"],
    size: 30127841,
    sha256: "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590",
  },
  {
    file: "tr-az.tzf.gz",
    languages: ["tr", "az"],
    size: 31313496,
    sha256: "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78",
  },
  {
    file: "kk-ky.tzf.gz",
    languages: ["kk", "ky"],
    size: 37766858,
    sha256: "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12",
  },
  {
    file: "tg.tzf.gz",
    languages: ["tg"],
    size: 36742394,
    sha256: "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69",
  },
  {
    file: "tk.tzf.gz",
    languages: ["tk"],
    size: 36778359,
    sha256: "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967",
  },
  {
    file: "mn.tzf.gz",
    languages: ["mn"],
    size: 36715471,
    sha256: "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295",
  },
  {
    file: "tt-ba.tzf.gz",
    languages: ["tt", "ba"],
    size: 37754681,
    sha256: "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052",
  },
  {
    file: "ka-hy.tzf.gz",
    languages: ["ka", "hy"],
    size: 36813389,
    sha256: "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b",
  },
];

const ENGINE_FILES: readonly VoiceAsset[] = Object.values(VOICE_ENGINE);

/** Where the files live: `<config_dir>/webchat/voice/` (§24.9). */
export const voiceAssetsDir = (configDir: string): string => join(configDir, "webchat", "voice");

/** Where a manifest file is downloaded from. */
export const voiceAssetUrl = (asset: VoiceAsset): string =>
  `${asset.file.endsWith(".wasm") ? ENGINE_URL : MODELS_URL}/${asset.file}`;

/** The model of a language; a region tag ("ru-RU") falls back to its base. */
export const voiceModelOf = (lang: string): VoiceModel | undefined =>
  VOICE_MODELS.find((model) => model.languages.includes(lang.toLowerCase().split("-")[0] ?? ""));

/** The files the recognizer needs for these languages; an unknown one is an error. */
export function voiceAssetsFor(langs: readonly string[]): VoiceAsset[] {
  const models = new Set<VoiceAsset>();
  for (const lang of langs) {
    const model = voiceModelOf(lang);
    if (model === undefined) throw new Error(`no speech model for language "${lang}"`);
    models.add(model);
  }
  return [...ENGINE_FILES, ...models];
}

/** What the panel needs to start recognizing (§24.8): files by role and language. */
export interface VoiceAssets {
  readonly relaxed: VoiceAsset;
  readonly plain: VoiceAsset;
  readonly vad: VoiceAsset;
  readonly models: readonly VoiceModel[];
}

/**
 * What is actually installed in `dir`. Undefined ⇒ the engine or every model is missing
 * and there is no voice mode. Read on each call: a `voice fetch` beside a running
 * server takes effect with the next page load, without a restart. Size only — the hash
 * was checked when the file was written.
 */
export async function installedVoiceAssets(dir: string): Promise<VoiceAssets | undefined> {
  const present = async (asset: VoiceAsset): Promise<boolean> =>
    (await stat(join(dir, asset.file)).catch(() => undefined))?.size === asset.size;
  const engine = await Promise.all(ENGINE_FILES.map(present));
  if (engine.includes(false)) return undefined;
  const installed = await Promise.all(VOICE_MODELS.map(present));
  const models = VOICE_MODELS.filter((_, i) => installed[i] === true);
  return models.length === 0 ? undefined : { ...VOICE_ENGINE, models };
}

/** A manifest entry by its file name — the ONLY names the panel can ask for (§8.7). */
export const voiceAssetByName = (file: string): VoiceAsset | undefined =>
  [...ENGINE_FILES, ...VOICE_MODELS].find((asset) => asset.file === file);
