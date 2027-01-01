// The sentences of a message as they stand on the page (§24.7, FR-229): read off the
// rendered text, because that is what gets marked — and marked with the browser's own
// highlights, so the message itself is not touched and a selection in it survives.

import { type WrittenWord, wordsOf } from "./read-along";

/** What the voice skips (§24.6.2): code, tables, diagrams, formulas. */
const UNREAD = "pre, table, .mermaid-block, .katex-block, .katex-inline";
const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, blockquote";
const NAME = "read-aloud";

export const canMark = (): boolean =>
  typeof Highlight !== "undefined" && typeof CSS !== "undefined" && CSS.highlights !== undefined;

export interface SpokenPage {
  readonly words: readonly WrittenWord[];
  readonly sentences: readonly Range[];
}

/** Undefined ⇒ the message is not on the page, or is shown as its source. */
export function spokenPage(messageId: string, lang: string): SpokenPage | undefined {
  const text = document.querySelector(`[data-msg-id="${CSS.escape(messageId)}"] .markdown`);
  if (text === null) return undefined;
  const words: WrittenWord[] = [];
  const sentences: Range[] = [];
  for (const nodes of blocksOf(text)) {
    const block = nodes.map(textOf).join("");
    for (const [from, to] of sentencesOf(block, lang)) {
      const range = document.createRange();
      let at = 0;
      for (const node of nodes) {
        const end = at + textOf(node).length;
        // A sentence starts and ends with a visible character, so never on a break.
        if (from >= at && from < end) range.setStart(node, from - at);
        if (to > at && to <= end) range.setEnd(node, to - at);
        at = end;
      }
      for (const word of wordsOf(block.slice(from, to))) {
        words.push({ word, sentence: sentences.length });
      }
      sentences.push(range);
    }
  }
  return { words, sentences };
}

/** Sentences of one block as [from, to): without the space around them. */
export function sentencesOf(text: string, lang: string): [number, number][] {
  const found: [number, number][] = [];
  for (const { segment, index } of new Intl.Segmenter(lang, { granularity: "sentence" }).segment(
    text,
  )) {
    const end = index + segment.trimEnd().length;
    const previous = found.at(-1);
    if (wordsOf(segment).length > 0) {
      found.push([index + segment.length - segment.trimStart().length, end]);
    } else if (previous !== undefined) previous[1] = Math.max(previous[1], end);
  }
  return found;
}

/** A line break is read as a space: the voice runs a paragraph's lines together. */
const textOf = (node: Text | HTMLBRElement): string => (node instanceof Text ? node.data : " ");

/** What is read, block by block. */
function blocksOf(root: Element): (Text | HTMLBRElement)[][] {
  const blocks: (Text | HTMLBRElement)[][] = [];
  let current: Element | null | undefined;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.matches(UNREAD)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text || node instanceof HTMLBRElement)) continue;
    const block = node.parentElement?.closest(BLOCK);
    if (block !== current || blocks.length === 0) blocks.push([]);
    current = block;
    blocks.at(-1)?.push(node);
  }
  return blocks;
}

export function mark(sentence: Range | undefined): void {
  if (sentence === undefined) CSS.highlights.delete(NAME);
  else CSS.highlights.set(NAME, new Highlight(sentence));
}
