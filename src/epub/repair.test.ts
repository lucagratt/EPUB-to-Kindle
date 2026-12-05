import { describe, expect, it } from 'vitest';
import { parseBook } from './book';
import { runChecks } from './checks';
import { readMetadata, writeMetadata } from './metadata';
import {
  chain,
  detectLanguage,
  fixDuplicateIds,
  fixEncoding,
  generateToc,
  parsesStrictly,
  removeBrokenReferences,
  removeScripts,
  repairXhtml,
  repairXhtmlText,
  setLanguage,
} from './repair';
import { makeSampleEpub } from './sample';
import { decodeText, encodeText } from './xml';
import type { FileMap } from './zip';

const OPF = 'OEBPS/content.opf';
const CH = 'OEBPS/text/chapter1.xhtml';
const edit = (f: FileMap, p: string, fn: (s: string) => string) => f.set(p, encodeText(fn(decodeText(f.get(p)!))));
const intoChapter = (f: FileMap, html: string) => edit(f, CH, (s) => s.replace('</section>', `${html}\n</section>`));
const problems = (files: FileMap) => runChecks(parseBook(files)).filter((c) => c.level !== 'ok');

describe('repair XHTML', () => {
  it('turns named entities into numeric references when that is enough', () => {
    const out = repairXhtmlText('<p xmlns="http://www.w3.org/1999/xhtml">a&nbsp;b &mdash; c</p>')!;
    expect(parsesStrictly(out)).toBe(true);
    expect(out).toContain('&#160;');
  });

  it('rebuilds unclosed and misnested tags, keeping epub:type', () => {
    const files = makeSampleEpub();
    intoChapter(files, '  <p>Non chiuso<br>\n  <p>Altro <b>grassetto</i></p>');
    expect(problems(files).map((p) => p.id)).toContain('xhtml');
    const { files: fixed, repaired } = repairXhtml(parseBook(files));
    expect(repaired).toEqual([CH]);
    const out = decodeText(fixed.get(CH)!);
    expect(parsesStrictly(out)).toBe(true);
    expect(out).toContain('epub:type="chapter"');
    expect(out).toContain('Il faro stava in cima');
    expect(problems(fixed).map((p) => p.id)).not.toContain('xhtml');
    // The unclosed <b> must not end up wrapping paragraphs.
    expect(out).not.toMatch(/<b>\s*<p/);
    expect(out).toContain('<b>grassetto</b>');
  });

  it('renames duplicate ids', () => {
    const files = makeSampleEpub();
    intoChapter(files, '  <p id="ch1">Doppio</p>');
    expect(problems(files).find((p) => p.id === 'duplicate-ids')?.fix).toBe('duplicate-ids');
    const fixed = fixDuplicateIds(parseBook(files));
    expect(decodeText(fixed.get(CH)!)).toContain('<p id="ch1-2">Doppio</p>');
    expect(problems(fixed)).toEqual([]);
  });

  it('leaves valid UTF-8 alone, even with a replacement character in it', () => {
    const files = makeSampleEpub();
    intoChapter(files, '  <p>Simbolo \ufffd già presente</p>');
    expect(problems(files).map((p) => p.id)).not.toContain('encoding');
  });

  it('flags entities as a warning with a fix', () => {
    const files = makeSampleEpub();
    intoChapter(files, '  <p>a&nbsp;b</p>');
    const entity = problems(files).find((p) => p.id === 'entities');
    expect(entity?.fix).toBe('repair-xhtml');
    expect(problems(repairXhtml(parseBook(files)).files)).toEqual([]);
  });
});

describe('broken references', () => {
  it('removes missing files, orphan spine entries and dead links', () => {
    const files = makeSampleEpub();
    edit(files, OPF, (s) =>
      s
        .replace('</manifest>', '<item id="ghost" href="images/ghost.jpg" media-type="image/jpeg"/></manifest>')
        .replace('</spine>', '<itemref idref="nope"/></spine>'),
    );
    intoChapter(files, '  <p><img src="../images/ghost.jpg" alt="x"/> <a href="chapter9.xhtml">vai</a> <a href="#nowhere">qui</a></p>');
    expect(problems(files).map((p) => p.id).sort()).toEqual(['links', 'manifest', 'spine']);
    const fixed = removeBrokenReferences(parseBook(files));
    expect(problems(fixed)).toEqual([]);
    const ch = decodeText(fixed.get(CH)!);
    expect(ch).toContain('<p> vai qui</p>');
    expect(decodeText(fixed.get(OPF)!)).not.toContain('ghost');
  });
});

describe('other fixes', () => {
  it('generates a nav document for EPUB 3', () => {
    const files = makeSampleEpub();
    files.delete('OEBPS/nav.xhtml');
    files.delete('OEBPS/toc.ncx');
    edit(files, OPF, (s) => s.replace(/\s*<item id="nav"[^>]*\/>/, '').replace(/\s*<item id="ncx"[^>]*\/>/, '').replace(' toc="ncx"', ''));
    const book = parseBook(generateToc(parseBook(files)));
    expect(book.toc.map((t) => t.label)).toEqual(['Il faro', 'La tempesta', 'Il mattino']);
    expect(book.navPath).toBe('OEBPS/nav.xhtml');
  });

  it('generates an NCX for EPUB 2', () => {
    const files = makeSampleEpub({ epub2: true });
    files.delete('OEBPS/toc.ncx');
    edit(files, OPF, (s) => s.replace(/\s*<item id="ncx"[^>]*\/>/, '').replace(' toc="ncx"', ''));
    const book = parseBook(generateToc(parseBook(files)));
    expect(book.toc).toHaveLength(3);
  });

  it('detects and sets the language', () => {
    const book = parseBook(makeSampleEpub());
    expect(detectLanguage(book)).toBe('it');
    const noLang = parseBook(writeMetadata(book, { ...readMetadata(book), language: '' }));
    const check = runChecks(noLang).find((c) => c.id === 'language');
    expect(check?.fix).toBe('language');
    expect(check?.params?.lang).toBe('it');
    expect(readMetadata(parseBook(setLanguage(noLang, 'it'))).language).toBe('it');
  });

  it('re-reads Latin-1 files as UTF-8', () => {
    const files = makeSampleEpub();
    const s = decodeText(files.get(CH)!);
    files.set(CH, Uint8Array.from(Array.from(s).map((c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63))));
    expect(problems(files).map((p) => p.id)).toContain('encoding');
    const fixed = fixEncoding(parseBook(files));
    expect(decodeText(fixed.get(CH)!)).toContain('più');
    expect(problems(fixed).map((p) => p.id)).not.toContain('encoding');
  });

  it('removes scripts', () => {
    const files = makeSampleEpub();
    intoChapter(files, '  <script>alert(1)</script>');
    edit(files, OPF, (s) => s.replace('<item id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml"/>', '<item id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml" properties="scripted"/>'));
    const fixed = removeScripts(parseBook(files));
    expect(decodeText(fixed.get(CH)!)).not.toContain('<script');
    expect(decodeText(fixed.get(OPF)!)).not.toContain('scripted');
  });

  it('fixes everything in order on a book with many problems', () => {
    const files = makeSampleEpub();
    files.delete('OEBPS/nav.xhtml');
    files.delete('OEBPS/toc.ncx');
    edit(files, OPF, (s) =>
      s
        .replace(/\s*<item id="nav"[^>]*\/>/, '')
        .replace(/\s*<item id="ncx"[^>]*\/>/, '')
        .replace(' toc="ncx"', '')
        .replace(/\s*<dc:language>.*<\/dc:language>/, '')
        .replace('</manifest>', '<item id="ghost" href="images/ghost.jpg" media-type="image/jpeg"/></manifest>'),
    );
    intoChapter(files, '  <p>Rotto<br>\n  <p><img src="../images/ghost.jpg" alt="x"/>&nbsp;<script>x()</script>');
    const book = parseBook(files);
    const lang = runChecks(book).find((c) => c.id === 'language')!.params!.lang as string;
    const fixed = chain(book, [
      fixEncoding,
      (b) => repairXhtml(b).files,
      removeBrokenReferences,
      removeScripts,
      generateToc,
      (b) => setLanguage(b, lang),
    ]);
    expect(problems(fixed)).toEqual([]);
  });
});
