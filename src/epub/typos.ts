// Rule-based text checks: deterministic patterns, no dictionary, no AI.
//
// Text is read per editable block (the same blocks the editor uses), as the
// concatenation of its text nodes. A fix is offered only when it is
// unambiguous; it is applied to a single text node so inline markup
// (italics, links, notes) is never touched. Merging a split paragraph is the
// one structural fix, and only between two adjacent <p> elements.

import type { Book } from './book';
import { editableBlocks, loadChapter } from './chapter';
import { readMetadata } from './metadata';
import { decodeText, encodeText, serializeXml } from './xml';
import type { FileMap } from './zip';

export type RuleId =
  | 'repeated-word'
  | 'space-before-punct'
  | 'missing-space'
  | 'hyphen-break'
  | 'digit-in-word'
  | 'double-punct'
  | 'space-in-parens'
  | 'straight-quote'
  | 'split-paragraph'
  /** Produced by the spell check, not by the rules below. */
  | 'spelling';

/** Display order of the rules. */
export const RULES: RuleId[] = [
  'split-paragraph',
  'hyphen-break',
  'repeated-word',
  'missing-space',
  'space-before-punct',
  'double-punct',
  'space-in-parens',
  'digit-in-word',
  'straight-quote',
];

export interface TextIssue {
  /** Stable while the text around it does not change; used for "ignore". */
  key: string;
  rule: RuleId;
  path: string;
  block: number;
  /** Offsets in the block's text (concatenated text nodes). */
  start: number;
  end: number;
  found: string;
  /** Replacement text; undefined when only a manual fix makes sense. */
  replacement?: string;
  /** For split paragraphs: merge `block` with the next one. */
  merge?: boolean;
  before: string;
  after: string;
}

interface Segment {
  node: Text;
  start: number;
}

export function textOf(el: Element): { text: string; segments: Segment[] } {
  const segments: Segment[] = [];
  let text = '';
  const walk = (n: Node) => {
    for (const child of Array.from(n.childNodes)) {
      if (child.nodeType === 3) {
        segments.push({ node: child as Text, start: text.length });
        text += child.nodeValue ?? '';
      } else if (child.nodeType === 1) {
        walk(child);
      }
    }
  };
  walk(el);
  return { text, segments };
}

const squash = (s: string) => s.replace(/\s+/g, ' ');

// Common, correct reduplications ("piano piano", "had had").
const REDUPLICATIONS = new Set([
  'piano', 'pian', 'via', 'così', 'poco', 'pochino', 'adagio', 'zitto', 'zitti', 'lento', 'lenta', 'man', 'quasi',
  'appena', 'tanto', 'tutto', 'bene', 'ben', 'mano', 'passo', 'ora', 'là', 'qua', 'ah', 'oh', 'eh', 'no', 'sì',
  'had', 'that', 'is', 'very', 'so', 'no', 'yes', 'bye', 'ha', 'ho',
]);

interface RuleMatch {
  start: number;
  end: number;
  replacement?: string;
}

type Rule = (text: string, lang: string) => RuleMatch[];

const all = (re: RegExp, text: string, fn: (m: RegExpExecArray) => RuleMatch | null): RuleMatch[] => {
  const out: RuleMatch[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const r = fn(m);
    if (r) out.push(r);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
};

const TEXT_RULES: Record<Exclude<RuleId, 'split-paragraph' | 'straight-quote' | 'spelling'>, Rule> = {
  // "il il" -> "il"
  'repeated-word': (text) =>
    all(/(?<![\p{L}\p{N}])(\p{L}+)(\s+)(\1)(?![\p{L}\p{N}])/giu, text, (m) => {
      if (REDUPLICATIONS.has(m[1].toLowerCase()) || /\n/.test(m[2])) return null;
      return { start: m.index, end: m.index + m[0].length, replacement: m[1] };
    }),

  // "parola ," -> "parola," (not in French, where the space is correct before ; : ! ?)
  'space-before-punct': (text, lang) =>
    all(/(\p{L})([  ]+)([,.;:!?])(?![.\p{L}\p{N}])/gu, text, (m) => {
      if (lang.startsWith('fr') && /[;:!?]/.test(m[3])) return null;
      const start = m.index + 1;
      return { start, end: start + m[2].length + 1, replacement: m[3] };
    }),

  // "casa,poi" / "fine.Poi" -> add the space. Lowercase after a full stop is
  // left alone so web addresses and abbreviations (www.esempio.it, e.g.) pass.
  'missing-space': (text) =>
    all(/(\p{Ll}{2,})([,;!?]|\.)(\p{L}{2,})/gu, text, (m) => {
      const after = m[3];
      if (m[2] === '.' && after[0] !== after[0].toUpperCase()) return null;
      if (m[2] === '.' && after === after.toUpperCase()) return null; // acronyms
      const start = m.index + m[1].length;
      return { start, end: start + 1, replacement: `${m[2]} ` };
    }),

  // "pro- posta" -> "proposta" (left over from a printed line break)
  'hyphen-break': (text) =>
    all(/(\p{Ll}{2,})-[  ]+(\p{Ll}{3,})/gu, text, (m) => {
      if (['and', 'or', 'oder', 'und'].includes(m[2])) return null;
      const start = m.index + m[1].length;
      return { start, end: start + m[0].length - m[1].length - m[2].length, replacement: '' };
    }),

  // "l0ro" -> "loro"; a 1 between letters (l or i?) is flagged without a fix.
  'digit-in-word': (text) =>
    all(/(?<=\p{Ll})[01](?=\p{Ll})/gu, text, (m) => ({
      start: m.index,
      end: m.index + 1,
      replacement: m[0] === '0' ? 'o' : undefined,
    })),

  // ",," -> ","; ".." is flagged without a fix (full stop or ellipsis?)
  'double-punct': (text) =>
    all(/([,;:!?])\1+|(?<!\.)\.\.(?!\.)/g, text, (m) => ({
      start: m.index,
      end: m.index + m[0].length,
      replacement: m[1] && !/[!?]/.test(m[1]) ? m[1] : undefined,
    })).filter((r) => r.replacement !== undefined || text.slice(r.start, r.end) === '..'),

  // "( testo )" -> "(testo)"
  'space-in-parens': (text) => [
    ...all(/\(([  ]+)(?=\S)/g, text, (m) => ({ start: m.index, end: m.index + m[0].length, replacement: '(' })),
    ...all(/(?<=\S)([  ]+)\)/g, text, (m) => ({ start: m.index, end: m.index + m[0].length, replacement: ')' })),
  ],
};

const BLOCK_END = /[.!?…:;»"”’)\]—–\-*0-9]\s*$/u;

export interface Collected {
  path: string;
  blocks: Element[];
  texts: string[];
}

export function collectBlocks(book: Book): Collected[] {
  const out: Collected[] = [];
  for (const item of book.spine) {
    if (!book.files.has(item.path) || item.path === book.navPath) continue;
    let doc: Document;
    try {
      doc = loadChapter(book.files, item.path);
    } catch {
      continue;
    }
    const body = doc.getElementsByTagName('body')[0];
    if (!body) continue;
    const blocks = editableBlocks(body);
    out.push({ path: item.path, blocks, texts: blocks.map((b) => textOf(b).text) });
  }
  return out;
}

/** Scan the whole book. */
export function scanText(book: Book): TextIssue[] {
  const lang = (readMetadata(book).language || 'it').toLowerCase();
  const issues: TextIssue[] = [];
  const chapters = collectBlocks(book);

  const push = (rule: RuleId, path: string, block: number, text: string, m: RuleMatch, merge = false, nextText = '') => {
    const before = squash(text.slice(Math.max(0, m.start - 30), m.start)).trimStart();
    // For a split paragraph, show the start of the next paragraph as context.
    const after = merge ? squash(nextText.trimStart().slice(0, 30)).trimEnd() : squash(text.slice(m.end, m.end + 30)).trimEnd();
    const found = text.slice(m.start, m.end);
    issues.push({
      key: `${rule}|${path}|${squash(before)}|${found}|${squash(after)}`,
      rule,
      path,
      block,
      start: m.start,
      end: m.end,
      found,
      replacement: m.replacement,
      merge,
      before,
      after,
    });
  };

  // Straight quotes are reported only if the book also uses typographic ones.
  let curly = 0;
  let straight = 0;
  for (const ch of chapters) {
    for (const t of ch.texts) {
      curly += (t.match(/[“”‘’«»]/g) ?? []).length;
      straight += (t.match(/["']/g) ?? []).length;
    }
  }
  const checkQuotes = curly > 0 && straight > 0;

  for (const { path, blocks, texts } of chapters) {
    texts.forEach((text, i) => {
      for (const rule of Object.keys(TEXT_RULES) as (keyof typeof TEXT_RULES)[]) {
        for (const m of TEXT_RULES[rule](text, lang)) push(rule, path, i, text, m);
      }
      if (checkQuotes) {
        for (const m of all(/["']/g, text, (mm) => ({ start: mm.index, end: mm.index + 1 }))) {
          const prev = text[m.start - 1] ?? ' ';
          const next = text[m.start + 1] ?? ' ';
          const q = text[m.start];
          let replacement: string;
          const opening = m.start === 0 || /[\s(\[«“—–]/u.test(prev);
          if (q === "'") replacement = /\p{L}/u.test(prev) ? '’' : opening ? '‘' : '’';
          else replacement = opening ? '“' : '”';
          if (q === '"' && /\s/.test(prev) && /\s/.test(next)) continue; // stray, unclear
          push('straight-quote', path, i, text, { ...m, replacement });
        }
      }
      // A paragraph that stops mid-sentence and continues in lowercase in the next one.
      const next = texts[i + 1];
      const a = blocks[i];
      const b = blocks[i + 1];
      if (
        next !== undefined &&
        a.localName === 'p' &&
        b?.localName === 'p' &&
        a.nextElementSibling === b &&
        text.trim().length > 0 &&
        !BLOCK_END.test(text.trim()) &&
        /^\s*\p{Ll}/u.test(next)
      ) {
        const end = text.trimEnd().length;
        push('split-paragraph', path, i, text, { start: Math.max(0, end - 1), end }, true, next);
      }
    });
  }
  return issues;
}

function replaceInBlock(block: Element, issue: TextIssue): boolean {
  const { text, segments } = textOf(block);
  if (text.slice(issue.start, issue.end) !== issue.found || issue.replacement === undefined) return false;
  const seg = [...segments].reverse().find((s) => s.start <= issue.start);
  if (!seg) return false;
  const local = issue.start - seg.start;
  const value = seg.node.nodeValue ?? '';
  if (local + issue.found.length > value.length) return false; // crosses inline markup
  seg.node.nodeValue = value.slice(0, local) + issue.replacement + value.slice(local + issue.found.length);
  return true;
}

function mergeWithNext(block: Element): boolean {
  const next = block.nextElementSibling;
  if (!next || next.localName !== 'p' || block.localName !== 'p') return false;
  // Trim the trailing space of the first and leading space of the second, join with one space.
  const lastText = [...textOf(block).segments].reverse().find((s) => (s.node.nodeValue ?? '').trim());
  if (lastText) lastText.node.nodeValue = (lastText.node.nodeValue ?? '').replace(/\s+$/, '');
  block.appendChild(block.ownerDocument.createTextNode(' '));
  const firstText = textOf(next).segments.find((s) => (s.node.nodeValue ?? '').trim());
  if (firstText) firstText.node.nodeValue = (firstText.node.nodeValue ?? '').replace(/^\s+/, '');
  while (next.firstChild) block.appendChild(next.firstChild);
  next.remove();
  return true;
}

/** Whether an issue can be fixed automatically. */
export const isFixable = (i: TextIssue) => i.merge || i.replacement !== undefined;

/**
 * Apply fixes. Issues must come from a scan of this same book; any whose
 * text has changed since is skipped. Returns the new files and the count applied.
 */
export function applyFixes(book: Book, issues: TextIssue[]): { files: FileMap; applied: number } {
  const files = new Map(book.files);
  let applied = 0;
  const byPath = new Map<string, TextIssue[]>();
  for (const i of issues.filter(isFixable)) byPath.set(i.path, [...(byPath.get(i.path) ?? []), i]);

  for (const [path, list] of byPath) {
    const originalText = decodeText(book.files.get(path)!);
    const doc = loadChapter(book.files, path);
    const body = doc.getElementsByTagName('body')[0];
    if (!body) continue;
    const blocks = editableBlocks(body);
    // Text fixes first, last offset first so earlier offsets stay valid.
    const textFixes = list.filter((i) => !i.merge).sort((a, b) => b.block - a.block || b.start - a.start);
    let lastEnd = Infinity;
    let lastBlock = -1;
    for (const issue of textFixes) {
      if (issue.block === lastBlock && issue.end > lastEnd) continue; // overlapping matches
      const block = blocks[issue.block];
      if (block && replaceInBlock(block, issue)) {
        applied++;
        lastBlock = issue.block;
        lastEnd = issue.start;
      }
    }
    // Then merges, from the bottom up.
    for (const issue of list.filter((i) => i.merge).sort((a, b) => b.block - a.block)) {
      const block = blocks[issue.block];
      if (block && mergeWithNext(block)) applied++;
    }
    files.set(path, encodeText(serializeXml(doc, originalText)));
  }
  return { files, applied };
}
