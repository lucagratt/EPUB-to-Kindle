// Split the book's text into words for the spell check, remembering where
// each occurrence is so it can be shown and replaced.

import type { Book } from '../epub/book';
import { collectBlocks, type TextIssue } from '../epub/typos';

export interface WordHit {
  path: string;
  block: number;
  start: number;
  end: number;
  /** The word as written in the book. */
  text: string;
}

export interface WordIndex {
  /** Normalised word (typographic apostrophe made straight) -> occurrences. */
  words: Map<string, WordHit[]>;
  /** Block texts, for context snippets. */
  texts: Map<string, string[]>;
}

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

export const normalise = (w: string) => w.replace(/’/g, "'");

/** Words that a dictionary cannot judge: acronyms, CamelCase, parts of addresses. */
function skip(word: string, text: string, start: number, end: number): boolean {
  if (word.length < 2) return true;
  if (word.length > 1 && word === word.toUpperCase() && /\p{Lu}{2}/u.test(word)) return true; // ACRONYM
  if (/\p{Ll}\p{Lu}/u.test(word)) return true; // camelCase
  const before = text[start - 1] ?? '';
  const after = text[end] ?? '';
  if (/[@/\\_.#]/.test(before) || /[@/\\_]/.test(after) || /\p{N}/u.test(before + after)) return true;
  if (after === '.' && /\p{L}/u.test(text[end + 1] ?? '')) return true; // www.example
  return false;
}

export function indexWords(book: Book): WordIndex {
  const words = new Map<string, WordHit[]>();
  const texts = new Map<string, string[]>();
  for (const { path, texts: blockTexts } of collectBlocks(book)) {
    texts.set(path, blockTexts);
    blockTexts.forEach((text, block) => {
      WORD.lastIndex = 0;
      for (let m = WORD.exec(text); m; m = WORD.exec(text)) {
        const start = m.index;
        const end = start + m[0].length;
        if (skip(m[0], text, start, end)) continue;
        const key = normalise(m[0]);
        const list = words.get(key);
        const hit = { path, block, start, end, text: m[0] };
        if (list) list.push(hit);
        else words.set(key, [hit]);
      }
    });
  }
  return { words, texts };
}

/** Keep the capital letter of the original when the suggestion has none. */
export function matchCase(original: string, replacement: string): string {
  const first = original[0];
  if (first && first !== first.toLowerCase() && replacement[0] === replacement[0]?.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** Turn occurrences into replaceable issues for `applyFixes`. */
export function replacementIssues(hits: WordHit[], replacement: string): TextIssue[] {
  return hits.map((h) => ({
    key: `spelling|${h.path}|${h.block}|${h.start}`,
    rule: 'spelling',
    path: h.path,
    block: h.block,
    start: h.start,
    end: h.end,
    found: h.text,
    replacement: matchCase(h.text, replacement),
    before: '',
    after: '',
  }));
}

export function context(index: WordIndex, hit: WordHit): { before: string; after: string } {
  const text = index.texts.get(hit.path)?.[hit.block] ?? '';
  const sq = (s: string) => s.replace(/\s+/g, ' ');
  return {
    before: sq(text.slice(Math.max(0, hit.start - 40), hit.start)).trimStart(),
    after: sq(text.slice(hit.end, hit.end + 40)).trimEnd(),
  };
}
