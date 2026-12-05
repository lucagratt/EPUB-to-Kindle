import { describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { EpubError, parseBook } from './book';
import { runChecks } from './checks';
import { editableBlocks, loadChapter, saveChapterBody } from './chapter';
import { readMetadata, setCover, writeMetadata } from './metadata';
import { relativeHref, resolvePath } from './paths';
import { makeCoverPng, makeSampleEpub } from './sample';
import { decodeText, encodeText } from './xml';
import { readZip, writeEpub } from './zip';

describe('paths', () => {
  it('resolves relative hrefs', () => {
    expect(resolvePath('OEBPS/text', '../images/a b.png')).toBe('OEBPS/images/a b.png');
    expect(resolvePath('OEBPS', 'text/c%201.xhtml#x')).toBe('OEBPS/text/c 1.xhtml');
    expect(resolvePath('', 'content.opf')).toBe('content.opf');
  });
  it('builds relative hrefs', () => {
    expect(relativeHref('OEBPS', 'OEBPS/images/cover.jpg')).toBe('images/cover.jpg');
    expect(relativeHref('OEBPS/text', 'OEBPS/images/cover.jpg')).toBe('../images/cover.jpg');
  });
});

describe('reading', () => {
  it('parses an EPUB 3 sample', () => {
    const book = parseBook(makeSampleEpub());
    expect(book.version).toBe('3.0');
    expect(book.spine.map((s) => s.path)).toEqual([
      'OEBPS/text/cover.xhtml',
      'OEBPS/text/chapter1.xhtml',
      'OEBPS/text/chapter2.xhtml',
      'OEBPS/text/chapter3.xhtml',
    ]);
    expect(book.toc.map((t) => t.label)).toEqual(['Il faro', 'La tempesta', 'Il mattino']);
    expect(book.coverPath).toBe('OEBPS/images/cover.png');
    const meta = readMetadata(book);
    expect(meta.title).toBe('Il guardiano del faro');
    expect(meta.authors).toEqual(['Autore di prova']);
    expect(meta.language).toBe('it');
  });

  it('parses an EPUB 2 sample with NCX and named entities', () => {
    const book = parseBook(makeSampleEpub({ epub2: true }));
    expect(book.toc).toHaveLength(3);
    expect(book.coverPath).toBeUndefined();
    const doc = loadChapter(book.files, 'OEBPS/text/chapter1.xhtml');
    expect(doc.body?.textContent ?? doc.documentElement.textContent).toContain('Il faro');
  });

  it('rejects DRM-protected books', () => {
    const files = makeSampleEpub();
    files.set(
      'META-INF/encryption.xml',
      encodeText(`<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
        <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>`),
    );
    expect(() => parseBook(files)).toThrow(EpubError);
  });

  it('accepts font obfuscation', () => {
    const files = makeSampleEpub();
    files.set(
      'META-INF/encryption.xml',
      encodeText(`<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
        <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></enc:EncryptedData></encryption>`),
    );
    expect(() => parseBook(files)).not.toThrow();
  });
});

describe('metadata', () => {
  it('writes metadata and keeps refines in order', () => {
    const book = parseBook(makeSampleEpub());
    const files = writeMetadata(book, {
      ...readMetadata(book),
      title: 'Nuovo titolo',
      authors: ['Prima Autrice', 'Secondo Autore'],
      publisher: 'Editore',
      subjects: ['racconto', 'mare'],
    });
    const updated = parseBook(files);
    const meta = readMetadata(updated);
    expect(meta.title).toBe('Nuovo titolo');
    expect(meta.authors).toEqual(['Prima Autrice', 'Secondo Autore']);
    expect(meta.publisher).toBe('Editore');
    expect(meta.subjects).toEqual(['racconto', 'mare']);
    const opf = decodeText(files.get('OEBPS/content.opf')!);
    expect(opf).toContain('refines="#author"');
    expect(opf).not.toContain('2026-12-05T00:00:00Z'); // dcterms:modified updated
    expect(opf.startsWith('<?xml')).toBe(true);
  });

  it('removes an author together with its refines', () => {
    const book = parseBook(makeSampleEpub());
    const files = writeMetadata(book, { ...readMetadata(book), authors: [] });
    const opf = decodeText(files.get('OEBPS/content.opf')!);
    expect(opf).not.toContain('refines="#author"');
  });

  it('adds a cover to a book without one', () => {
    const book = parseBook(makeSampleEpub({ epub2: true }));
    const updated = parseBook(setCover(book, makeCoverPng(10, 10), 'image/png'));
    expect(updated.coverPath).toBe('OEBPS/images/cover.png');
    expect(updated.files.get(updated.coverPath!)?.length).toBeGreaterThan(0);
  });

  it('replaces a cover of another type and updates references', () => {
    const book = parseBook(makeSampleEpub());
    const updated = parseBook(setCover(book, new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg'));
    expect(updated.coverPath).toBe('OEBPS/images/cover.jpg');
    expect(updated.files.has('OEBPS/images/cover.png')).toBe(false);
    expect(decodeText(updated.files.get('OEBPS/text/cover.xhtml')!)).toContain('cover.jpg');
    expect(runChecks(updated).find((c) => c.id === 'links')?.level).toBe('ok');
  });
});

describe('chapter editing', () => {
  it('saves edited text and keeps the markup', () => {
    const book = parseBook(makeSampleEpub());
    const path = 'OEBPS/text/chapter1.xhtml';
    const doc = loadChapter(book.files, path);
    const body = doc.getElementsByTagName('body')[0];
    const blocks = editableBlocks(body);
    expect(blocks.length).toBe(4); // h1 + 3 paragraphs
    blocks[1].setAttribute('contenteditable', 'true');
    blocks[1].setAttribute('data-ek-block', '');
    blocks[1].firstChild!.textContent = 'Testo corretto.';
    const files = saveChapterBody(book, path, body);
    const out = decodeText(files.get(path)!);
    expect(out).toContain('<p class="first">Testo corretto.</p>');
    expect(out).toContain('epub:type="chapter"');
    expect(out).toContain('<html xmlns="http://www.w3.org/1999/xhtml"');
    expect(out).toContain('<link rel="stylesheet"');
    expect(out).not.toContain('contenteditable');
    expect(out).not.toContain('data-ek');
  });
});

describe('export', () => {
  it('writes mimetype first and uncompressed, and round-trips', () => {
    const data = writeEpub(makeSampleEpub());
    // Local file header: name at offset 30, compression method at offset 8.
    const name = new TextDecoder().decode(data.subarray(30, 38));
    expect(name).toBe('mimetype');
    expect(data[8]).toBe(0);
    expect(Object.keys(unzipSync(data))).toContain('OEBPS/content.opf');
    const book = parseBook(readZip(data));
    expect(book.spine).toHaveLength(4);
  });

  it('passes the checks on the sample', () => {
    const results = runChecks(parseBook(makeSampleEpub()));
    expect(results.filter((r) => r.level !== 'ok')).toEqual([]);
  });

  it('flags missing cover and language on the EPUB 2 sample', () => {
    const book = parseBook(makeSampleEpub({ epub2: true }));
    const files = writeMetadata(book, { ...readMetadata(book), language: '' });
    const results = runChecks(parseBook(files));
    expect(results.find((r) => r.id === 'cover')?.level).toBe('warning');
    // language is required: writeMetadata keeps the element, so it is empty
    expect(results.find((r) => r.id === 'language')?.level).toBe('error');
  });
});
