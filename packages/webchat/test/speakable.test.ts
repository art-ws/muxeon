// §24.6.2 (FR-224): what of an answer is read aloud. The chat shows the rest.

import { describe, expect, test } from "bun:test";
import { speakable } from "../src/speakable";

const say = (markdown: string, max = 2000): string => speakable(markdown, max).text;

describe("speakable()", () => {
  test("markup goes, words stay", () => {
    expect(say("## Итог\n\n**Готово**: сервер `muxeon` _запущен_, ~~старый~~ убран.")).toBe(
      "Итог.\nГотово: сервер muxeon запущен, старый убран.",
    );
  });

  test("a list reads as sentences", () => {
    expect(say("Сделал:\n\n- первое\n- [x] второе;\n1. третье!")).toBe(
      "Сделал:\nпервое.\nвторое;\nтретье!",
    );
  });

  test("wrapped lines of one paragraph are one sentence", () => {
    expect(say("Первая строка\nпродолжается здесь.\n\nВторой абзац")).toBe(
      "Первая строка продолжается здесь.\nВторой абзац.",
    );
  });

  test("code, diagrams, tables, formulas and images are not read", () => {
    const text = [
      "До.",
      "```ts",
      "const secret = 1;",
      "```",
      "```mermaid",
      "graph TD",
      "```",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "$$",
      "x^2",
      "$$",
      "$$y = 1$$",
      "![схема](pic.png)",
      "---",
      "Формула $a+b$ внутри.",
      "После.",
    ].join("\n");
    expect(say(text)).toBe("До.\nФормула внутри. После.");
  });

  test("an unclosed fence hides the rest — a torn block is code, not prose", () => {
    expect(say("Вот:\n```\nrm -rf x")).toBe("Вот:");
  });

  test("a longer fence may hold a shorter one", () => {
    expect(say("````md\n```\nx\n```\n````\nКонец.")).toBe("Конец.");
  });

  test("a link is its label, a bare address is nothing, money is not math", () => {
    expect(
      say("Смотри [отчёт](https://example.com/a) и https://example.com/b. Это $5 или $10."),
    ).toBe("Смотри отчёт и. Это $5 или $10.");
  });

  test("identifiers with underscores and multiplication survive", () => {
    expect(say("Поле my_long_name равно 2 * 3 * 4.")).toBe("Поле my_long_name равно 2 * 3 * 4.");
  });

  test("pictographs are not read out by name", () => {
    expect(say("✅ Готово 🎉")).toBe("Готово.");
  });

  test("nothing to read is empty", () => {
    expect(say("```\ncode\n```")).toBe("");
    expect(say("---\n\n✅")).toBe("");
    expect(say("")).toBe("");
  });

  test("a long answer is cut at a sentence, and says so", () => {
    expect(speakable("Первое предложение. Второе предложение. Третье.", 42)).toEqual({
      text: "Первое предложение. Второе предложение.",
      truncated: true,
    });
    expect(speakable("Коротко.", 42)).toEqual({ text: "Коротко.", truncated: false });
  });

  test("with no sentence to cut at, a word is never cut in half", () => {
    expect(speakable("один два три четыре", 12).text).toBe("один два три".slice(0, 8));
  });
});
