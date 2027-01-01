// What is read aloud out of a chat message (§24.6.2, FR-224): a pure, deterministic
// function from markdown to plain sentences. The chat shows everything; the voice says
// only what makes sense by ear — so code, tables, formulas, diagrams and images are
// skipped (the agent was asked to say in words what they mean, §24.5), a link is read
// by its label and a bare address is not read at all.

const FENCE = /^\s*(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

/** The text to read and whether anything was cut off; empty ⇒ nothing to read. */
export interface Speakable {
  readonly text: string;
  readonly truncated: boolean;
}

/** Markdown → the sentences to read, at most `maxChars` of them (§24.6.2). */
export function speakable(markdown: string, maxChars: number): Speakable {
  const lines = spokenLines(withoutBlocks(markdown));
  return cut(lines.join("\n"), maxChars);
}

/**
 * Drop fenced code, display math and tables — whole blocks, whatever they hold. Each
 * leaves a blank line behind: the text around it must not merge into one sentence.
 */
function withoutBlocks(markdown: string): string[] {
  const source = markdown.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const line = source[i] as string;
    const fence = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      // To the matching fence, or to the end: a torn block is code, not prose.
      const closing = new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`);
      i += 1;
      while (i < source.length && !closing.test(source[i] as string)) i += 1;
      kept.push("");
      continue;
    }
    if (/^\s*(\$\$|\\\[)/.test(line)) {
      const closing = line.trimStart().startsWith("$$") ? "$$" : "\\]";
      if (!line.trimStart().slice(2).includes(closing)) {
        i += 1;
        while (i < source.length && !(source[i] as string).includes(closing)) i += 1;
      }
      kept.push("");
      continue;
    }
    // A table is a header row followed by its delimiter; the rows run to a blank line.
    if (line.includes("|") && TABLE_DELIMITER.test(source[i + 1] ?? "")) {
      i += 1;
      while (i + 1 < source.length && (source[i + 1] as string).includes("|")) i += 1;
      kept.push("");
      continue;
    }
    if (TABLE_ROW.test(line) || RULE.test(line)) continue;
    kept.push(line);
  }
  return kept;
}

/** Inline markup off, and a full stop where a line ends without one — a pause by ear. */
function spokenLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  let paragraph = "";
  const flush = (): void => {
    const text = paragraph.trim();
    paragraph = "";
    if (!/[\p{L}\p{N}]/u.test(text)) return; // punctuation alone is not speech
    out.push(/[.!?…:;,]["'»”)]*$/.test(text) ? text : `${text}.`);
  };
  for (const raw of lines) {
    const block = /^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/.exec(raw);
    const quoted = /^\s*>/.test(raw);
    if (raw.trim() === "" || block !== null || quoted) flush();
    const line = spokenInline(
      raw.replace(/^(\s*>)+\s?/, "").slice(quoted ? 0 : (block?.[0].length ?? 0)),
    );
    paragraph += paragraph === "" ? line : ` ${line}`;
    // A heading or a quoted line is a sentence of its own, never a run-on.
    if (/^\s*#{1,6}\s/.test(raw)) flush();
  }
  flush();
  return out;
}

function spokenInline(line: string): string {
  return (
    line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // an image
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // a link is its label…
      .replace(/<?\bhttps?:\/\/[^\s<>)]+[^\s<>).,;:!?]>?/g, " ") // …a bare address is nothing
      .replace(/\$(?=\S)[^$\n]*?[^\s$]\$(?!\d)/g, " ") // inline math, not "$5 and $10"
      .replace(/\\\(.*?\\\)/g, " ")
      .replace(/(`+)(.+?)\1/g, "$2")
      .replace(/(\*\*|__)(?=\S)(.+?)\1/g, "$2")
      .replace(/(^|[^\p{L}\p{N}_*])([*_])(?=\S)(.+?)\2(?![\p{L}\p{N}_])/gu, "$1$3")
      .replace(/~~(.+?)~~/g, "$1")
      // pictographs would be read out as their names ("white heavy check mark")
      .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u{FE0F}|\u{200D}/gu, " ")
      .replace(/\s+([.,;:!?…])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Cut at the last sentence that fits, else at a word — never inside one. */
function cut(text: string, maxChars: number): Speakable {
  if (text.length <= maxChars) return { text, truncated: false };
  const head = text.slice(0, maxChars);
  const sentence = [...head.matchAll(/[.!?…]["'»”)]*(?=\s|$)/g)].at(-1);
  if (sentence !== undefined) {
    return { text: head.slice(0, sentence.index + sentence[0].length), truncated: true };
  }
  const space = head.search(/\s\S*$/);
  return { text: space > 0 ? head.slice(0, space) : head, truncated: true };
}
