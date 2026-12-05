import { describe, expect, it } from 'vitest';
import { parseBook } from './book';
import { runChecks } from './checks';
import {
  convertMathml,
  convertSvg,
  findKindleIssues,
  flattenFootnotes,
  makeReflowable,
  removeFonts,
  removeInteractive,
  removeInvalidImages,
  removeMedia,
  removeRemote,
  renameOddFiles,
  shrinkImages,
  simplifyCss,
} from './kindle';
import { makeCoverPng, makeSampleEpub } from './sample';
import { decodeText, encodeText } from './xml';
import type { FileMap } from './zip';

const OPF = 'OEBPS/content.opf';
const CH = 'OEBPS/text/chapter1.xhtml';
const CSS = 'OEBPS/styles/book.css';
const edit = (f: FileMap, p: string, fn: (s: string) => string) => f.set(p, encodeText(fn(decodeText(f.get(p)!))));
const intoChapter = (f: FileMap, html: string) => edit(f, CH, (s) => s.replace('</section>', `${html}\n</section>`));
const addItem = (f: FileMap, xml: string) => edit(f, OPF, (s) => s.replace('</manifest>', `${xml}</manifest>`));
const text = (f: FileMap, p: string) => decodeText(f.get(p)!);
const fakeRaster = async () => makeCoverPng(4, 4);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>';
const linksOk = (f: FileMap) => runChecks(parseBook(f)).find((c) => c.id === 'links')?.level === 'ok';

describe('detection', () => {
  it('finds nothing in the clean sample', () => {
    const f = findKindleIssues(parseBook(makeSampleEpub()));
    expect(f).toMatchObject({ svgImages: [], inlineSvg: 0, mathml: 0, nestedNotes: 0, media: 0, fonts: [], invalidImages: [], largeImages: [], remote: 0, fixedLayout: false, interactive: 0, oddNames: [], css: 0 });
  });
});

describe('SVG', () => {
  it('converts SVG files, an SVG cover and inline SVG to PNG', async () => {
    const files = makeSampleEpub();
    files.set('OEBPS/images/d.svg', encodeText(SVG));
    addItem(files, '<item id="d" href="images/d.svg" media-type="image/svg+xml"/>');
    intoChapter(files, `<p><img src="../images/d.svg" alt="d"/></p><div>${SVG}</div>`);
    edit(files, OPF, (s) => s.replace('id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml"', 'id="ch1" href="text/chapter1.xhtml" media-type="application/xhtml+xml" properties="svg"'));
    const book = parseBook(files);
    expect(findKindleIssues(book)).toMatchObject({ svgImages: ['OEBPS/images/d.svg'], inlineSvg: 1 });
    const out = await convertSvg(book, fakeRaster);
    const after = findKindleIssues(parseBook(out));
    expect(after.svgImages).toEqual([]);
    expect(after.inlineSvg).toBe(0);
    expect(text(out, CH)).toContain('src="../images/d.png"');
    expect(text(out, CH)).toContain('inline-svg-1.png');
    expect(text(out, OPF)).not.toContain('properties="svg"');
    expect(linksOk(out)).toBe(true);
  });
});

describe('MathML and footnotes', () => {
  it('turns MathML into text with superscripts', () => {
    const files = makeSampleEpub();
    intoChapter(files, '<p><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math></p>');
    const out = convertMathml(parseBook(files));
    expect(text(out, CH)).toContain('<span class="math"><i>E</i> = <i>m</i><i>c</i><sup>2</sup></span>');
    expect(findKindleIssues(parseBook(out)).mathml).toBe(0);
  });

  it('moves nested footnotes out', () => {
    const files = makeSampleEpub();
    intoChapter(files, '<aside epub:type="footnote" id="n1"><p>Uno</p><aside epub:type="footnote" id="n2"><p>Due</p></aside></aside>');
    const book = parseBook(files);
    expect(findKindleIssues(book).nestedNotes).toBe(1);
    const out = flattenFootnotes(book);
    expect(findKindleIssues(parseBook(out)).nestedNotes).toBe(0);
    expect(text(out, CH)).toMatch(/<\/aside>\s*<aside epub:type="footnote" id="n2">/);
  });
});

describe('media, fonts, invalid images', () => {
  it('removes audio/video and their files, keeping fallback text', () => {
    const files = makeSampleEpub();
    files.set('OEBPS/media/a.mp3', new Uint8Array([0x49, 0x44, 0x33]));
    addItem(files, '<item id="a" href="media/a.mp3" media-type="audio/mpeg"/>');
    intoChapter(files, '<p><audio src="../media/a.mp3">Ascolta</audio></p>');
    const out = removeMedia(parseBook(files));
    expect(out.has('OEBPS/media/a.mp3')).toBe(false);
    expect(text(out, CH)).toContain('<p>Ascolta</p>');
    expect(text(out, OPF)).not.toContain('a.mp3');
  });

  it('removes embedded fonts, @font-face rules and encryption entries', () => {
    const files = makeSampleEpub();
    files.set('OEBPS/fonts/f.ttf', new Uint8Array(16));
    addItem(files, '<item id="f" href="fonts/f.ttf" media-type="font/ttf"/>');
    edit(files, CSS, (s) => `@font-face { font-family: "F"; src: url("../fonts/f.ttf"); }\n${s}`);
    files.set('META-INF/encryption.xml', encodeText('<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><enc:CipherData><enc:CipherReference URI="OEBPS/fonts/f.ttf"/></enc:CipherData></enc:EncryptedData></encryption>'));
    const out = removeFonts(parseBook(files));
    expect(out.has('OEBPS/fonts/f.ttf')).toBe(false);
    expect(out.has('META-INF/encryption.xml')).toBe(false);
    expect(text(out, CSS)).not.toContain('@font-face');
  });

  it('removes images that are not valid image files', () => {
    const files = makeSampleEpub();
    files.set('OEBPS/images/bad.jpg', encodeText('not an image'));
    addItem(files, '<item id="bad" href="images/bad.jpg" media-type="image/jpeg"/>');
    intoChapter(files, '<p><img src="../images/bad.jpg" alt=""/></p>');
    const book = parseBook(files);
    expect(findKindleIssues(book).invalidImages).toEqual(['OEBPS/images/bad.jpg']);
    const out = removeInvalidImages(book);
    expect(text(out, CH)).not.toContain('bad.jpg');
    expect(linksOk(out)).toBe(true);
  });
});

describe('layout and other', () => {
  it('detects and shrinks huge images', async () => {
    const files = makeSampleEpub();
    files.set('OEBPS/images/big.png', makeCoverPng(3000, 10));
    addItem(files, '<item id="big" href="images/big.png" media-type="image/png"/>');
    const book = parseBook(files);
    expect(findKindleIssues(book).largeImages).toEqual([{ path: 'OEBPS/images/big.png', width: 3000, height: 10 }]);
    const out = await shrinkImages(book, async () => makeCoverPng(2048, 7));
    expect(findKindleIssues(parseBook(out)).largeImages).toEqual([]);
  });

  it('removes remote resources', () => {
    const files = makeSampleEpub();
    edit(files, CH, (s) => s.replace('</head>', '<link rel="stylesheet" href="https://example.com/x.css"/></head>'));
    intoChapter(files, '<p><img src="https://example.com/p.jpg" alt=""/> <a href="https://example.com">sito</a></p>');
    edit(files, CSS, (s) => `@import url("https://example.com/y.css");\n${s}`);
    const out = removeRemote(parseBook(files));
    expect(findKindleIssues(parseBook(out)).remote).toBe(0);
    expect(text(out, CH)).toContain('<a href="https://example.com">sito</a>');
  });

  it('makes a fixed-layout book reflowable', () => {
    const files = makeSampleEpub();
    edit(files, OPF, (s) => s.replace('</metadata>', '<meta property="rendition:layout">pre-paginated</meta></metadata>'));
    const book = parseBook(files);
    expect(findKindleIssues(book).fixedLayout).toBe(true);
    expect(findKindleIssues(parseBook(makeReflowable(book))).fixedLayout).toBe(false);
  });

  it('removes forms, frames and objects, keeping fallback text', () => {
    const files = makeSampleEpub();
    intoChapter(files, '<form action="#"><p>Nome</p><input type="text"/></form><iframe src="chapter2.xhtml" title="x"></iframe><object data="../images/cover.png" type="image/png">Figura</object>');
    const out = removeInteractive(parseBook(files));
    expect(findKindleIssues(parseBook(out)).interactive).toBe(0);
    expect(text(out, CH)).toContain('<p>Nome</p>');
    expect(text(out, CH)).toContain('Figura');
  });

  it('renames files with spaces and accents and keeps every reference working', () => {
    const files = makeSampleEpub();
    const href = 'text/Capitolo%202%20%E2%80%93%20pi%C3%B9.xhtml';
    files.set('OEBPS/text/Capitolo 2 – più.xhtml', files.get('OEBPS/text/chapter2.xhtml')!);
    files.delete('OEBPS/text/chapter2.xhtml');
    edit(files, OPF, (s) => s.replace('href="text/chapter2.xhtml"', `href="${href}"`));
    edit(files, 'OEBPS/nav.xhtml', (s) => s.replace('text/chapter2.xhtml', href));
    edit(files, 'OEBPS/toc.ncx', (s) => s.replace('text/chapter2.xhtml', href));
    const book = parseBook(files);
    expect(findKindleIssues(book).oddNames).toEqual(['OEBPS/text/Capitolo 2 – più.xhtml']);
    const out = parseBook(renameOddFiles(book));
    expect(findKindleIssues(out).oddNames).toEqual([]);
    expect(out.spine.map((s) => s.path)).toContain('OEBPS/text/Capitolo-2-piu.xhtml');
    expect(out.toc.map((t) => t.path)).toContain('OEBPS/text/Capitolo-2-piu.xhtml');
    expect(runChecks(out).filter((c) => c.level !== 'ok')).toEqual([]);
  });

  it('simplifies unsupported CSS', () => {
    const files = makeSampleEpub();
    edit(files, CSS, (s) => `${s}\nh1 { position: fixed; top: 0; }\nsection { display: grid; grid-template-columns: 1fr 1fr; margin-left: -3em; }\np { background-image: linear-gradient(#fff, #ddd); }\n`);
    const book = parseBook(files);
    expect(findKindleIssues(book).css).toBe(5);
    const out = simplifyCss(book);
    expect(findKindleIssues(parseBook(out)).css).toBe(0);
    expect(text(out, CSS)).toContain('display: block;');
  });
});
