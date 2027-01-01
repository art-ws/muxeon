// Which sentence is being heard right now (§24.7, FR-229) — the arithmetic, without a DOM.
//
// A synthesis command returns sound and nothing else (§24.6.1), so the times come from
// the sound: it is recognized in this browser, like speech from the microphone, and the
// words heard are matched with the words written. Pauses alone were tried and are not
// enough — off by seconds on real answers (T383).

/** A word of the text and the sentence it is in. */
export interface WrittenWord {
  readonly word: string;
  readonly sentence: number;
}

/** A word heard at `start` seconds. */
export interface HeardWord {
  readonly text: string;
  readonly start: number;
}

/** From `at` seconds on, this sentence is being read. */
export interface Cue {
  readonly at: number;
  readonly sentence: number;
}

/** Words as they are compared: letters and digits only, case and «ё» aside. */
export const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replaceAll("ё", "е")
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((word) => word !== "");

const MATCH = 2;
const MISHEARD = -1;
const SKIPPED = -1;

/**
 * When each sentence starts, as far as the heard words go. The two word lists are aligned
 * with a price on every disagreement: a word that is misheard, written but not read (an
 * address) or heard as two must not throw the rest off, and a chance likeness further
 * down the text must not pull the reading there. The text may go on past what was heard.
 */
export function sentenceCues(written: readonly WrittenWord[], heard: readonly HeardWord[]): Cue[] {
  const said = heard.flatMap((word) =>
    wordsOf(word.text).map((text) => ({ text, start: word.start })),
  );
  const width = said.length + 1;
  const score = new Int32Array((written.length + 1) * width);
  const pair = (i: number, j: number): number =>
    written[i]?.word === said[j]?.text ? MATCH : MISHEARD;
  const at = (i: number, j: number): number => score[i * width + j] as number;
  for (let i = 0; i <= written.length; i += 1) {
    for (let j = 0; j < width; j += 1) {
      if (i === 0 || j === 0) score[i * width + j] = (i + j) * SKIPPED;
      else {
        score[i * width + j] = Math.max(
          at(i - 1, j - 1) + pair(i - 1, j - 1),
          at(i - 1, j) + SKIPPED,
          at(i, j - 1) + SKIPPED,
        );
      }
    }
  }
  let i = 0;
  for (let end = 1; end <= written.length; end += 1) {
    if (at(end, said.length) > at(i, said.length)) i = end;
  }
  const cues: Cue[] = [];
  for (let j = said.length; i > 0 && j > 0; ) {
    if (at(i, j) === at(i - 1, j - 1) + pair(i - 1, j - 1)) {
      i -= 1;
      j -= 1;
      const { sentence } = written[i] as WrittenWord;
      const cue = { at: (said[j] as HeardWord).start, sentence };
      if (cues[0]?.sentence === sentence) cues[0] = cue;
      else cues.unshift(cue);
    } else if (at(i, j) === at(i - 1, j) + SKIPPED) i -= 1;
    else j -= 1;
  }
  return cues;
}

/** The sentence heard at `now`; undefined until the first one is known. */
export const sentenceAt = (cues: readonly Cue[], now: number): number | undefined =>
  cues.findLast((cue) => cue.at <= now)?.sentence;
