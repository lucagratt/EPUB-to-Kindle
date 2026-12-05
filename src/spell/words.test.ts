import { describe, expect, it } from 'vitest';
import { parseBook } from '../epub/book';
import { applyFixes } from '../epub/typos';
import { makeSampleEpub } from '../epub/sample';
import { decodeText, encodeText } from '../epub/xml';
import { indexWords, matchCase, replacementIssues } from './words';

const CH = 'OEBPS/text/chapter1.xhtml';

function bookWith(paragraph: string) {
  const files = makeSampleEpub();
  const src = decodeText(files.get(CH)!);
  files.set(CH, encodeText(src.replace(/<section[\s\S]*<\/section>/, `<section id="ch1"><p>${paragraph}</p></section>`)));
  return parseBook(files);
}

describe('word index', () => {
  it('keeps elisions together and skips what a dictionary cannot judge', () => {
    const index = indexWords(bookWith('Dell’anno e l\'altra, NASA, www.esempio.it, info@esempio.it, iPhone, 3a e x.'));
    const words = [...index.words.keys()].filter((w) => index.words.get(w)!.some((h) => h.path === CH));
    expect(words).toEqual(["Dell'anno", "l'altra"]); // single letters are skipped too
  });

  it('counts every occurrence', () => {
    const index = indexWords(bookWith('perche si, perche no, Perche mai'));
    expect(index.words.get('perche')).toHaveLength(2);
    expect(index.words.get('Perche')).toHaveLength(1);
  });

  it('keeps the capital letter when replacing', () => {
    expect(matchCase('Perche', 'perché')).toBe('Perché');
    expect(matchCase('perche', 'perché')).toBe('perché');
  });

  it('replaces every occurrence, inside inline markup too', () => {
    const book = bookWith('perche si, <em>perche</em> no.');
    const hits = indexWords(book).words.get('perche')!;
    const { files, applied } = applyFixes(book, replacementIssues(hits, 'perché'));
    expect(applied).toBe(2);
    expect(decodeText(files.get(CH)!)).toContain('<p>perché si, <em>perché</em> no.</p>');
  });
});
