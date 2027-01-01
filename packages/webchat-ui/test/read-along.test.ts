// Reading along (§24.7, FR-229): the sentence marked is the one being heard — through
// misheard words, words the voice skips, and a recognition that is still on its way.

import { describe, expect, test } from "bun:test";
import { type HeardWord, sentenceAt, sentenceCues, wordsOf } from "../src/read-along";
import { sentencesOf } from "../src/spoken-page";

const written = (...sentences: string[]) =>
  sentences.flatMap((text, sentence) => wordsOf(text).map((word) => ({ word, sentence })));

/** "word@1.5 …" — as the recognizer answers. */
const heard = (line: string): HeardWord[] =>
  line.split(" ").map((item) => {
    const [text, start] = item.split("@");
    return { text: text as string, start: Number(start) };
  });

describe("when a sentence starts", () => {
  // Real: `say`, voice Milena, recognized by the engine.
  const text = written(
    "Голосовой режим влит в main, стенд обновлён и перезапущен.",
    "Сервер поднялся, панель отвечает.",
    "Загрузится модель, около 36 МБ.",
    "Сообщение уйдёт после паузы 2,5 с.",
    "Тесты: 538 прошли, ошибок нет.",
  );
  const words = heard(
    "Голосовой@0.0 режим@0.5 в@0.9 Lid@1.0 в@1.2 Main,@1.4 стенд@1.9 обновлён@2.2 и@2.8 перезапущен.@3.0 Сервер@4.0 поднялся,@4.4 панель@5.4 отвечает,@5.9 загрузится@6.6 модель@7.4 около@7.9 36@8.4 мегабайтов.@9.0 Сообщение@10.1 уйдёт@10.8 после@11.2 паузы@11.4 2,5@11.8 с@13.3 тесты,@13.4 538@14.2 прошли,@15.5 ошибок@16.1 нет.@16.8",
  );

  test("a recorded answer: every sentence, at its first word", () => {
    expect(sentenceCues(text, words).map(({ at }) => at)).toEqual([0, 4, 6.6, 10.1, 13.4]);
  });

  test("half recognized: what is known is right, the rest is not guessed", () => {
    const cues = sentenceCues(text, words.slice(0, 13));
    expect(cues.map(({ sentence }) => sentence)).toEqual([0, 1]);
    expect(sentenceAt(cues, 60)).toBe(1);
  });

  test("before the first word nothing is claimed", () => {
    expect(sentenceAt(sentenceCues(text, []), 5)).toBeUndefined();
    expect(sentenceAt([{ at: 1, sentence: 0 }], 0.5)).toBeUndefined();
  });

  test("a word that also stands further down does not pull the mark there", () => {
    const page = written(
      "Стенд готов.",
      "Панель собрана.",
      "Тесты прошли.",
      "Деплой ждёт команды.",
    );
    const cues = sentenceCues(page, heard("стен@0 готов@0.4 деплой@1"));
    expect(cues.map(({ sentence }) => sentence)).not.toContain(3);
  });

  test("an address in the text is not read, and the reading goes on after it", () => {
    const page = written("Откройте http://localhost:8091/team/ сейчас.", "Потом войдите.");
    expect(sentenceCues(page, heard("откройте@0 сейчас@0.8 потом@1.6 войдите@2"))).toEqual([
      { at: 0, sentence: 0 },
      { at: 1.6, sentence: 1 },
    ]);
  });
});

describe("sentences of a block", () => {
  const split = (text: string): string[] =>
    sentencesOf(text, "ru").map(([from, to]) => text.slice(from, to));

  test("without the space around them; numbers stay whole", () => {
    expect(split("  Пауза 2,5 с. Ответ 0.1.32 готов!  Да? ")).toEqual([
      "Пауза 2,5 с.",
      "Ответ 0.1.32 готов!",
      "Да?",
    ]);
  });

  test("a sign without words belongs to the sentence before it", () => {
    expect(split("Готово. ✅")).toEqual(["Готово. ✅"]);
    expect(split(" — ")).toEqual([]);
  });
});
