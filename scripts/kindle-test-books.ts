// Generate EPUBs that contain elements known or suspected to make Send to
// Kindle fail, one problem per file, plus a clean control and a file with
// everything combined.
//
//   npx vite-node scripts/kindle-test-books.ts [outDir] [--groups] [--big]
//
// --groups also writes five group books (G1–G5), already fixed by the app.
// --big also writes a ~60 MB book to test the 50 MB email limit.
// For each book the script prints what epub-kindle's checks report today.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zlibSync } from 'fflate';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('');
Object.assign(globalThis, { DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer });

const { makeSampleEpub, makeCoverPng } = await import('../src/epub/sample');
const { writeEpub, readZip } = await import('../src/epub/zip');
const { parseBook } = await import('../src/epub/book');
const { runChecks } = await import('../src/epub/checks');
const { decodeText, encodeText } = await import('../src/epub/xml');
type FileMap = Map<string, Uint8Array>;

const OPF = 'OEBPS/content.opf';
const t = (s: string) => encodeText(s);
const get = (f: FileMap, p: string) => decodeText(f.get(p)!);
const edit = (f: FileMap, p: string, fn: (s: string) => string) => f.set(p, t(fn(get(f, p))));
const addItem = (f: FileMap, xml: string) => edit(f, OPF, (s) => s.replace('</manifest>', `    ${xml}\n  </manifest>`));
/** Add a value to an item's properties attribute (creating it if needed). */
const setProps = (f: FileMap, id: string, prop: string) =>
  edit(f, OPF, (s) =>
    s.replace(new RegExp(`<item id="${id}"[^>]*/>`), (item) =>
      / properties="/.test(item) ? item.replace(/ properties="([^"]*)"/, (_m, v: string) => ` properties="${v} ${prop}"`) : item.replace('/>', ` properties="${prop}"/>`),
    ),
  );
/** Insert markup at the end of chapter 1's section. */
const intoChapter = (f: FileMap, html: string, n = 1) =>
  edit(f, `OEBPS/text/chapter${n}.xhtml`, (s) => s.replace('</section>', `${html}\n</section>`));

const GRADIENT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200">
  <defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#203a5c"/><stop offset="1" stop-color="#e0a43a"/></linearGradient></defs>
  <rect width="400" height="200" fill="url(#g)"/><text x="200" y="110" font-size="28" text-anchor="middle" fill="#fff">SVG + gradient</text>
</svg>`;

/** A PNG of random noise: valid, and almost incompressible. */
function noisePng(width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let i = 0; i < raw.length; i++) raw[i] = (Math.random() * 256) | 0;
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(t(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw, { level: 0 })), chunk('IEND', new Uint8Array())];
  const outBuf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    outBuf.set(p, o);
    o += p.length;
  }
  return outBuf;
}

interface Case {
  id: string;
  problem: string;
  /** Why it is on the list. */
  source: string;
  build(f: FileMap): void;
}

const CASES: Case[] = [
  { id: '00-control', problem: 'Clean book, for comparison', source: 'control', build: () => {} },
  {
    id: '01-no-language',
    problem: 'dc:language missing from the metadata',
    source: 'reported: missing language metadata can trigger E999',
    build: (f) => edit(f, OPF, (s) => s.replace(/\s*<dc:language>.*<\/dc:language>/, '')),
  },
  {
    id: '02-svg-image',
    problem: 'SVG image (with a linear gradient) referenced by <img>',
    source: 'reported: remove SVG images and images with linear gradients',
    build: (f) => {
      f.set('OEBPS/images/diagram.svg', t(GRADIENT_SVG));
      addItem(f, '<item id="diagram" href="images/diagram.svg" media-type="image/svg+xml"/>');
      intoChapter(f, '  <p><img src="../images/diagram.svg" alt="Diagram"/></p>');
    },
  },
  {
    id: '03-svg-cover',
    problem: 'Cover image is an SVG',
    source: 'suspected: SVG not supported, cover may be lost',
    build: (f) => {
      f.delete('OEBPS/images/cover.png');
      f.set('OEBPS/images/cover.svg', t(GRADIENT_SVG));
      edit(f, OPF, (s) => s.replace('href="images/cover.png" media-type="image/png"', 'href="images/cover.svg" media-type="image/svg+xml"'));
      edit(f, 'OEBPS/text/cover.xhtml', (s) => s.replace('cover.png', 'cover.svg'));
    },
  },
  {
    id: '04-inline-svg',
    problem: 'Inline <svg> with a gradient inside the text',
    source: 'reported: remove SVG images and gradients',
    build: (f) => {
      intoChapter(f, `  <div>${GRADIENT_SVG.replace('<svg ', '<svg role="img" ')}</div>`);
      setProps(f, 'ch1', 'svg');
    },
  },
  {
    id: '05-mathml',
    problem: 'MathML equation',
    source: 'reported: remove mathematical equations',
    build: (f) => {
      intoChapter(
        f,
        '  <p>Formula: <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math></p>',
      );
      setProps(f, 'ch1', 'mathml');
    },
  },
  {
    id: '06-audio-video',
    problem: 'Audio and video elements (placeholder media files)',
    source: 'reported: remove multimedia such as audio and video',
    build: (f) => {
      f.set('OEBPS/media/sound.mp3', new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]));
      f.set('OEBPS/media/clip.mp4', new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
      addItem(f, '<item id="snd" href="media/sound.mp3" media-type="audio/mpeg"/>');
      addItem(f, '<item id="vid" href="media/clip.mp4" media-type="video/mp4"/>');
      intoChapter(f, '  <audio src="../media/sound.mp3" controls="controls">Audio</audio>\n  <video src="../media/clip.mp4" controls="controls">Video</video>');
    },
  },
  {
    id: '07-javascript',
    problem: 'JavaScript in a chapter',
    source: 'Kindle ignores scripts; scripted content may fail conversion',
    build: (f) => {
      intoChapter(f, '  <script type="text/javascript">document.title = "scripted";</script>');
      setProps(f, 'ch1', 'scripted');
    },
  },
  {
    id: '08-nested-footnotes',
    problem: 'A footnote that contains a link to another footnote',
    source: 'reported: remove footnotes inside footnotes',
    build: (f) =>
      intoChapter(
        f,
        `  <p>Testo con nota<a epub:type="noteref" href="#n1">1</a>.</p>
  <aside epub:type="footnote" id="n1"><p>Prima nota, che rimanda<a epub:type="noteref" href="#n2">2</a>.</p>
    <aside epub:type="footnote" id="n2"><p>Nota dentro la nota.</p></aside>
  </aside>`,
      ),
  },
  {
    id: '09-html-entities',
    problem: 'HTML named entities (&nbsp; &mdash;) in EPUB 3 XHTML: not well-formed XML',
    source: 'invalid XML; common in EPUBs exported by hand',
    build: (f) => intoChapter(f, '  <p>Un&nbsp;esempio &mdash; con entit&agrave; HTML.</p>'),
  },
  {
    id: '10-malformed-xhtml',
    problem: 'Unclosed tags and a non-self-closed <br>',
    source: 'invalid XML',
    build: (f) => intoChapter(f, '  <p>Paragrafo non chiuso<br>\n  <p>Altro <b>grassetto</i></p>'),
  },
  {
    id: '11-missing-file',
    problem: 'Manifest lists an image that is not in the archive',
    source: 'broken package',
    build: (f) => {
      addItem(f, '<item id="ghost" href="images/ghost.jpg" media-type="image/jpeg"/>');
      intoChapter(f, '  <p><img src="../images/ghost.jpg" alt="Missing"/></p>');
    },
  },
  {
    id: '12-broken-links',
    problem: 'Links to a chapter and an anchor that do not exist',
    source: 'broken references',
    build: (f) => intoChapter(f, '  <p><a href="chapter9.xhtml">Capitolo inesistente</a> e <a href="#nowhere">ancora</a>.</p>'),
  },
  {
    id: '13-no-toc',
    problem: 'No navigation document and no NCX',
    source: 'EPUB 3 requires a nav document',
    build: (f) => {
      f.delete('OEBPS/nav.xhtml');
      f.delete('OEBPS/toc.ncx');
      edit(f, OPF, (s) => s.replace(/\s*<item id="nav"[^>]*\/>/, '').replace(/\s*<item id="ncx"[^>]*\/>/, '').replace(' toc="ncx"', ''));
    },
  },
  {
    id: '14-wrong-encoding',
    problem: 'Chapter saved as ISO-8859-1 but declared UTF-8',
    source: 'encoding problems are a reported cause of E999',
    build: (f) => {
      // Real Windows-1252 bytes (’ becomes 0x92, ù becomes 0xF9), as an old editor would save them.
      const cp1252 = new Map<string, number>();
      const dec = new TextDecoder('windows-1252');
      for (let b = 0; b < 256; b++) cp1252.set(dec.decode(new Uint8Array([b])), b);
      const s = get(f, 'OEBPS/text/chapter1.xhtml');
      f.set('OEBPS/text/chapter1.xhtml', Uint8Array.from(Array.from(s).map((c) => cp1252.get(c) ?? 63)));
    },
  },
  {
    id: '15-huge-image',
    problem: 'Image of 5000 × 5000 pixels',
    source: 'very large images slow or break conversion',
    build: (f) => {
      f.set('OEBPS/images/huge.png', makeCoverPng(5000, 5000));
      addItem(f, '<item id="huge" href="images/huge.png" media-type="image/png"/>');
      intoChapter(f, '  <p><img src="../images/huge.png" alt="Huge"/></p>');
    },
  },
  {
    id: '16-obfuscated-font',
    problem: 'Embedded font with IDPF font obfuscation (placeholder font file)',
    source: 'embedded fonts are a reported cause of failures',
    build: (f) => {
      f.set('OEBPS/fonts/book.ttf', new Uint8Array(2048).map((_, i) => (i * 7) & 0xff));
      addItem(f, '<item id="font" href="fonts/book.ttf" media-type="font/ttf"/>');
      edit(f, 'OEBPS/styles/book.css', (s) => `@font-face { font-family: "Book"; src: url("../fonts/book.ttf"); }\nbody { font-family: "Book", serif; }\n${s}`);
      f.set(
        'META-INF/encryption.xml',
        t(`<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/fonts/book.ttf"/></enc:CipherData></enc:EncryptedData>
</encryption>
`),
      );
    },
  },
  {
    id: '17-remote-resources',
    problem: 'Image and stylesheet loaded from the internet',
    source: 'remote resources are not fetched during conversion',
    build: (f) => {
      edit(f, 'OEBPS/text/chapter1.xhtml', (s) => s.replace('</head>', '  <link rel="stylesheet" href="https://example.com/remote.css"/>\n</head>'));
      intoChapter(f, '  <p><img src="https://example.com/photo.jpg" alt="Remote"/></p>');
      setProps(f, 'ch1', 'remote-resources');
    },
  },
  {
    id: '18-fixed-layout',
    problem: 'Fixed layout (pre-paginated) book',
    source: 'fixed layout is handled differently from reflowable text',
    build: (f) =>
      edit(f, OPF, (s) =>
        s
          .replace('<package ', '<package prefix="rendition: http://www.idpf.org/vocab/rendition/#" ')
          .replace('</metadata>', '    <meta property="rendition:layout">pre-paginated</meta>\n  </metadata>'),
      ),
  },
  {
    id: '19-interactive',
    problem: 'Form, iframe and embedded object',
    source: 'interactive elements are not supported on Kindle',
    build: (f) =>
      intoChapter(
        f,
        '  <form action="#"><input type="text" name="q"/></form>\n  <iframe src="chapter2.xhtml" title="frame"></iframe>\n  <object data="../images/cover.png" type="image/png">obj</object>',
      ),
  },
  {
    id: '20-odd-filenames',
    problem: 'File name with spaces and accented letters',
    source: 'unusual characters in paths are a common source of broken links',
    build: (f) => {
      const old = 'OEBPS/text/chapter2.xhtml';
      f.set('OEBPS/text/Capitolo 2 – più.xhtml', f.get(old)!);
      f.delete(old);
      const href = 'text/Capitolo%202%20%E2%80%93%20pi%C3%B9.xhtml';
      edit(f, OPF, (s) => s.replace('href="text/chapter2.xhtml"', `href="${href}"`));
      for (const p of ['OEBPS/nav.xhtml', 'OEBPS/toc.ncx']) if (f.has(p)) edit(f, p, (s) => s.replace('text/chapter2.xhtml', href));
    },
  },
  {
    id: '21-bad-spine',
    problem: 'Spine refers to a missing item; duplicate ids in a chapter',
    source: 'broken package',
    build: (f) => {
      edit(f, OPF, (s) => s.replace('</spine>', '    <itemref idref="does-not-exist"/>\n  </spine>'));
      intoChapter(f, '  <p id="ch1">Id duplicato.</p>');
    },
  },
  {
    id: '22-heavy-css',
    problem: 'CSS with position: fixed, grid, negative margins and a missing font',
    source: 'unsupported CSS can garble the layout',
    build: (f) =>
      edit(
        f,
        'OEBPS/styles/book.css',
        (s) =>
          `${s}\n@font-face { font-family: "Gone"; src: url("../fonts/gone.otf"); }\nh1 { position: fixed; top: 0; font-family: "Gone"; }\nsection { display: grid; grid-template-columns: 1fr 1fr; margin-left: -3em; }\np { background-image: linear-gradient(#fff, #ddd); }\n`,
      ),
  },
];

const out = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'test-books';
mkdirSync(out, { recursive: true });

const rows: string[] = [];
const report = (id: string, data: Uint8Array) => {
  let detected: string;
  try {
    const book = parseBook(readZip(data));
    const issues = runChecks(book, data.length).filter((c) => c.level !== 'ok');
    detected = issues.length ? issues.map((c) => `${c.level}: ${c.id}`).join(', ') : 'nothing';
  } catch (e) {
    detected = `refused to open (${(e as Error).message})`;
  }
  return detected;
};

// The encoding case re-saves chapter 1 in another encoding, so in the combined
// book it must come last: later edits would otherwise read it as UTF-8 and corrupt it.
const all = makeSampleEpub();
const ordered = [...CASES.filter((c) => !c.id.startsWith('14')), ...CASES.filter((c) => c.id.startsWith('14'))];
for (const c of ordered) if (c.id !== '00-control') c.build(all);
for (const c of CASES) {
  const files = makeSampleEpub();
  c.build(files);
  const data = writeEpub(files);
  writeFileSync(join(out, `${c.id}.epub`), data);
  rows.push(`| ${c.id}.epub | ${c.problem} | ${c.source} | ${report(c.id, data)} |`);
}
const sink = writeEpub(all);
writeFileSync(join(out, '99-everything.epub'), sink);
rows.push(`| 99-everything.epub | All of the above in one book | combined | ${report('99', sink)} |`);

// Groups for narrowing down a failure: each group combines related problems
// and is then passed through every automatic fix the app offers, so only what
// the app cannot fix yet remains.
if (process.argv.includes('--groups')) {
  const { chain, fixEncoding, fixDuplicateIds, repairXhtml, removeBrokenReferences, removeScripts, generateToc, setLanguage } = await import('../src/epub/repair');
  const GROUPS: [string, string, string[]][] = [
    ['G1-fixed-by-app', 'Problems the app fixes (language, scripts, entities, broken XHTML, missing file, links, no TOC, encoding, spine), after "Fix all"', ['01', '07', '09', '10', '11', '12', '13', '14', '21']],
    ['G2-svg', 'SVG image, SVG cover, inline SVG with gradients', ['02', '03', '04']],
    ['G3-mathml-footnotes', 'MathML and nested footnotes', ['05', '08']],
    ['G4-placeholder-files', 'Audio, video and embedded font as invalid placeholder files', ['06', '16']],
    ['G5-layout-and-other', 'Huge image, remote resources, fixed layout, form/iframe/object, odd file names, heavy CSS', ['15', '17', '18', '19', '20', '22']],
  ];
  for (const [id, problem, cases] of GROUPS) {
    const files = makeSampleEpub();
    const picked = CASES.filter((c) => cases.includes(c.id.slice(0, 2)));
    for (const c of [...picked.filter((c) => !c.id.startsWith('14')), ...picked.filter((c) => c.id.startsWith('14'))]) c.build(files);
    const fixed = chain(parseBook(files), [
      fixEncoding,
      (b) => repairXhtml(b).files,
      fixDuplicateIds,
      removeBrokenReferences,
      removeScripts,
      (b) => (b.toc.length ? b.files : generateToc(b)),
      (b) => setLanguage(b, 'it'),
    ]);
    const data = writeEpub(fixed);
    writeFileSync(join(out, `${id}.epub`), data);
    rows.push(`| ${id}.epub | ${problem} | group, after the app's fixes | ${report(id, data)} |`);
  }
}

if (process.argv.includes('--big')) {
  const files = makeSampleEpub();
  files.set('OEBPS/images/noise.png', noisePng(4500, 4500));
  addItem(files, '<item id="noise" href="images/noise.png" media-type="image/png"/>');
  intoChapter(files, '  <p><img src="../images/noise.png" alt="Noise"/></p>');
  const data = writeEpub(files);
  writeFileSync(join(out, '50-over-email-limit.epub'), data);
  rows.push(`| 50-over-email-limit.epub | ${(data.length / 1048576).toFixed(0)} MB book (incompressible image) | over the 50 MB email limit | ${report('50', data)} |`);
}

const table = ['| File | Problem | Why it is here | epub-kindle today |', '| --- | --- | --- | --- |', ...rows].join('\n');
writeFileSync(
  join(out, 'README.md'),
  `# Kindle test books\n\nEach book is the clean sample plus one problem. Send them to Kindle one at a time and note which ones fail, arrive damaged, or look fine.\n\n${table}\n`,
);
console.log(table);
