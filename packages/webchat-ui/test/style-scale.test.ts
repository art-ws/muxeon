// The one scale of the panel (§25.2, FR-232): paddings, gaps, radii and font sizes come
// from the variables in :root. A number written in place is how 13 radii and 21 font
// sizes came about once — this test is what keeps them from coming back.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PHONE, TOUCH } from "../src/media";

const css = readFileSync(join(import.meta.dir, "..", "src", "styles.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const values = (property: string): string[] =>
  [...css.matchAll(new RegExp(`[{;]\\s*${property}:\\s*([^;]+);`, "g"))].map((m) => m[1] ?? "");
const odd = (list: string[], allowed: RegExp): string[] =>
  list.filter((value) => !value.split(/\s+/).every((part) => allowed.test(part)));

describe("the size scale (§25.2)", () => {
  test("radii: the scale, a circle, or the inside of a line", () => {
    const fine = /^(0|50%|2px|4px|24px|var\(--r(1|2|3|-full)\))$/; // 24px — the composer
    expect(odd(values("border-radius"), fine)).toEqual([]);
  });

  test("font sizes: the scale; a glyph in a picker is a picture, not text", () => {
    expect(odd(values("font-size"), /^(var\(--f[1-5]\)|inherit|0\.95em|24px)$/)).toEqual([]);
  });

  test("gaps and paddings: the scale, hairlines, or a computed value", () => {
    const fine = /^(0|auto|1px|2px|6px|var\(--s[1-5]\))$/;
    const plain = [...values("gap"), ...values("padding")].filter(
      (value) => !/calc|env|vh|32px/.test(value),
    );
    expect(odd(plain, fine)).toEqual([]);
  });

  test("the script and the styles agree on what a phone and a finger are (§25.6)", () => {
    expect(css).toContain(`@media ${PHONE} {`);
    expect(css).toContain(`@media ${TOUCH} {`);
    expect(css.match(/max-width: \d+px\)/g)?.every((at) => at === "max-width: 720px)")).toBe(true);
  });
});
