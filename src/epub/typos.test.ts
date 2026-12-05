import { describe, expect, it } from 'vitest';
import { parseBook, type Book } from './book';
import { applyFixes, scanText, type RuleId } from './typos';
import { makeSampleEpub } from './sample';
import { decodeText, encodeText } from './xml';

const CH = 'OEBPS/text/chapter1.xhtml';

/** The sample book with chapter 1 replaced by the given paragraphs. */
function bookWith(paragraphs: string[], straightElsewhere = false): Book {
  const files = makeSampleEpub();
  if (straightElsewhere) {
    for (const [path, bytes] of files) {
      if (path.endsWith('.xhtml')) files.set(path, encodeText(decodeText(bytes).replace(/\u2019/g, "'")));
    }
  }
  const src = decodeText(files.get(CH)!);
  const body = paragraphs.map((p) => `  <p>${p}</p>`).join('\n');
  files.set(CH, encodeText(src.replace(/<section[\s\S]*<\/section>/, `<section id="ch1">\n${body}\n</section>`)));
  return parseBook(files);
}

const found = (book: Book, rule: RuleId) => scanText(book).filter((i) => i.rule === rule && i.path === CH);

describe('text rules', () => {
  it('finds repeated words but not common reduplications', () => {
    const book = bookWith(['Era il il giorno.', 'Camminava piano piano verso casa.']);
    const issues = found(book, 'repeated-word');
    expect(issues).toHaveLength(1);
    expect(issues[0].found).toBe('il il');
    expect(issues[0].replacement).toBe('il');
  });

  it('finds spaces before punctuation, not before an ellipsis', () => {
    const issues = found(bookWith(['Disse ciao , poi andò .', 'E poi ...']), 'space-before-punct');
    expect(issues.map((i) => i.found)).toEqual([' ,', ' .']);
  });

  it('finds missing spaces, not web addresses or acronyms', () => {
    const issues = found(bookWith(['Era sera,poi notte.Poi giorno.', 'Vedi www.esempio.it e la sigla fine.USA qui.']), 'missing-space');
    expect(issues.map((i) => i.found)).toEqual([',', '.']);
    expect(issues.map((i) => i.replacement)).toEqual([', ', '. ']);
  });

  it('finds leftover line-break hyphens', () => {
    const issues = found(bookWith(['Una pro- posta seria.', 'Il pre- e post-partita.']), 'hyphen-break');
    expect(issues).toHaveLength(1);
    expect(issues[0].found).toBe('- ');
  });

  it('finds digits read instead of letters', () => {
    const issues = found(bookWith(['Era l0ro, non a1tri, nel 2026 con 3D.']), 'digit-in-word');
    expect(issues.map((i) => [i.found, i.replacement])).toEqual([['0', 'o'], ['1', undefined]]);
  });

  it('finds doubled punctuation but keeps !! and ...', () => {
    const issues = found(bookWith(['Uno,, due.. tre... quattro!!']), 'double-punct');
    expect(issues.map((i) => [i.found, i.replacement])).toEqual([[',,', ','], ['..', undefined]]);
  });

  it('finds spaces inside parentheses', () => {
    const issues = found(bookWith(['Testo ( con spazi ) qui.']), 'space-in-parens');
    expect(issues.map((i) => i.replacement)).toEqual(['(', ')']);
  });

  it('flags straight quotes only when the book also uses curly ones', () => {
    expect(found(bookWith(['Disse "ciao" e l\'altro rispose.'], true), 'straight-quote')).toHaveLength(0);
    const issues = found(bookWith(['Disse “ciao”.', 'Poi "basta" e l\'altro.']), 'straight-quote');
    expect(issues.map((i) => i.replacement)).toEqual(['“', '”', '’']);
  });

  it('finds paragraphs split mid-sentence', () => {
    const issues = found(bookWith(['La nave entrò nel', 'porto di sera.', 'Fine.', 'Altro paragrafo.']), 'split-paragraph');
    expect(issues).toHaveLength(1);
    expect(issues[0].block).toBe(0);
  });
});

describe('fixes', () => {
  it('applies all fixes and keeps inline markup', () => {
    const book = bookWith(['Era il il giorno , una pro- posta <em>vera</em>.', 'La nave entrò nel', 'porto di sera.']);
    const issues = scanText(book).filter((i) => i.path === CH);
    const { files, applied } = applyFixes(book, issues);
    expect(applied).toBe(4);
    const out = decodeText(files.get(CH)!);
    expect(out).toContain('<p>Era il giorno, una proposta <em>vera</em>.</p>');
    expect(out).toContain('<p>La nave entrò nel porto di sera.</p>');
    expect(scanText(parseBook(files)).filter((i) => i.path === CH)).toEqual([]);
  });

  it('skips issues whose text changed since the scan', () => {
    const book = bookWith(['Era il il giorno.']);
    const [issue] = found(book, 'repeated-word');
    const { applied } = applyFixes(book, [{ ...issue, found: 'xx xx' }]);
    expect(applied).toBe(0);
  });

  it('does not touch a match that crosses inline markup', () => {
    const book = bookWith(['Era <em>il</em> il giorno.']);
    const [issue] = found(book, 'repeated-word');
    expect(issue).toBeDefined();
    expect(applyFixes(book, [issue]).applied).toBe(0);
  });

  it('finds nothing in the clean sample', () => {
    expect(scanText(parseBook(makeSampleEpub()))).toEqual([]);
  });
});
