// Every setting speaks Russian (§26.9): a field added to the registry without a
// translation fails here instead of turning up in English in the middle of a page.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_REGISTRY, type Shape } from "@muxeon/config/browser";
import { SECTIONS, problemText } from "../src/admin/model";
import { FIELDS, KINDS, OUTCOMES } from "../src/admin/routines";

const root = join(import.meta.dir, "..");
const ru = JSON.parse(readFileSync(join(root, "assets", "i18n", "ru.json"), "utf8")) as Record<
  string,
  string
>;

function words(shape: Shape): string[] {
  switch (shape.kind) {
    case "object":
      return Object.values(shape.fields).flatMap((field) => [
        field.label,
        ...(field.help !== undefined ? [field.help] : []),
        ...words(field.shape),
      ]);
    case "keyed":
      return words(shape.item);
    case "tagged":
      return Object.values(shape.cases).flatMap(words);
    case "map":
      return words(shape.value);
    case "list":
      return words(shape.item);
    case "either":
      return shape.of.flatMap(words);
    case "int":
      return shape.unit === undefined ? [] : [shape.unit];
    default:
      return [];
  }
}

describe("the administration page in Russian (§26.9)", () => {
  test("labels, explanations and units of every setting", () => {
    const missing = [...new Set(words(CONFIG_REGISTRY))].filter((text) => ru[text] === undefined);
    expect(missing).toEqual([]);
  });

  test("sections, and what the shape check can say", () => {
    const source = readFileSync(join(root, "..", "config", "src", "registry-check.ts"), "utf8");
    const said = [...source.matchAll(/fail\(\s*"([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(said.length).toBeGreaterThan(8);
    const phrases = [...SECTIONS.map((section) => section.label), ...said];
    expect(phrases.filter((text) => ru[text] === undefined)).toEqual([]);
    const t = (text: string): string => ru[text] ?? text;
    expect(problemText("must be at least 5", t)).toBe("не меньше 5");
    expect(problemText('there is no "qa"', t)).toBe('нет "qa"');
    expect(problemText("something new", t)).toBe("something new");
  });

  test("routines: kinds of time, outcomes, and what the server can say", () => {
    const source = readFileSync(join(root, "..", "server", "src", "admin", "routines.ts"), "utf8");
    const said = [
      ...source.matchAll(/say\("\w+", "([^"]+)"/g),
      ...source.matchAll(/conflict\((?:\w+ === undefined \? )?"([^"]+)"/g),
      ...source.matchAll(/message: "([^"]+)"/g),
    ].map((match) => match[1] ?? "");
    expect(said.length).toBeGreaterThan(8);
    const shown = [
      ...KINDS.map(([, label]) => label),
      ...Object.values({ ...OUTCOMES, ...FIELDS }),
    ];
    expect([...said, ...shown].filter((text) => ru[text] === undefined)).toEqual([]);
  });

  test("every phrase of the page itself", () => {
    const folder = join(root, "src", "admin");
    const files = [...readdirSync(folder).map((name) => join(folder, name))];
    files.push(join(root, "src", "SetupPage.tsx"));
    const phrases = files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const said = /\b(?:t\(|input\("\w+",)\s*"((?:[^"\\]|\\.)+)"/g;
      return [...source.matchAll(said)].map((match) => match[1] ?? "");
    });
    expect(phrases.length).toBeGreaterThan(60);
    expect([...new Set(phrases)].filter((text) => ru[text] === undefined)).toEqual([]);
  });
});
