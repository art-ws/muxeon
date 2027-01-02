// SPA build (§12.7, R1): bundle with bun itself — no extra toolchain. Output is
// plain statics in dist/ (relative paths only, §12.6 — proxyable under any
// prefix); @muxeon/webchat serves them.

import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const root = import.meta.dir;
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "assets"), { recursive: true });

// A build stamp baked into the bundle (T281): the entry has a stable name, so a
// browser can serve an old one after a soft reload and a fixed panel looks
// unfixed. The SPA prints this once at boot — "which build is this tab running"
// becomes a one-second question. Time + the commit it was built from.
const sha = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: root });
const commit = sha.success ? sha.stdout.toString().trim() : "unknown";
const stamp = `${new Date().toISOString()} (${commit})`;

const result = await Bun.build({
  // the panel, and the page of the first run (§26.10) — an entry of its own
  entrypoints: [join(root, "src", "main.tsx"), join(root, "src", "setup.tsx")],
  outdir: join(dist, "assets"),
  target: "browser",
  minify: true,
  define: { __PANEL_BUILD__: JSON.stringify(stamp) },
  // splitting: mermaid (FR-100) is imported lazily, so it lands in its own chunk
  // loaded on demand rather than bloating the entry bundle. The entry keeps a
  // stable name; chunks get hashed names (all under assets/, served as statics).
  splitting: true,
  naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

// The voice mode's own threads (§24.4): a Worker and an AudioWorklet load a file each, so
// both are entries with stable names — and without shared chunks, which a worklet cannot
// import everywhere.
const threads = await Bun.build({
  entrypoints: [join(root, "src", "voice-worker.ts"), join(root, "src", "voice-worklet.ts")],
  outdir: join(dist, "assets"),
  target: "browser",
  minify: true,
  naming: "[name].[ext]",
});
if (!threads.success) {
  for (const log of threads.logs) console.error(log);
  process.exit(1);
}

await cp(join(root, "index.html"), join(dist, "index.html"));
await cp(join(root, "setup.html"), join(dist, "setup.html"));
await cp(join(root, "src", "styles.css"), join(dist, "assets", "styles.css"));
// KaTeX stylesheet + fonts (FR-99): katex.min.css references ./fonts/* relatively,
// so the fonts sit next to it under assets/. Resolved from the installed package.
const katexDist = join(root, "..", "..", "node_modules", "katex", "dist");
await cp(join(katexDist, "katex.min.css"), join(dist, "assets", "katex.min.css"));
await cp(join(katexDist, "fonts"), join(dist, "assets", "fonts"), { recursive: true });
// xterm stylesheet (§12.9, FR-160): the terminal's own CSS ships with the
// package — copied next to ours rather than vendored, so it tracks the version
// in package.json.
await cp(
  join(root, "..", "..", "node_modules", "@xterm", "xterm", "css", "xterm.css"),
  join(dist, "assets", "xterm.css"),
);
// branding (T88): the designer's logo as-is + the favicon derived from its mark
await cp(join(root, "assets", "logo.png"), join(dist, "assets", "logo.png"));
await cp(join(root, "assets", "favicon.png"), join(dist, "assets", "favicon.png"));
// the phone's home screen (§25.8, FR-238): the manifest and its icons
for (const file of ["manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"]) {
  await cp(join(root, "assets", file), join(dist, "assets", file));
}
// translations (T114, FR-78) — OPTIONAL: no dir, no files, English-only UI
try {
  await cp(join(root, "assets", "i18n"), join(dist, "assets", "i18n"), { recursive: true });
} catch {
  // no translations shipped — the UI stays English
}
console.log("webchat-ui built → dist/");
