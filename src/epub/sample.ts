// A small built-in EPUB, used by the "try with a sample" button and by tests.
// The text is original and released with the project under the MIT license.

import { zlibSync } from 'fflate';
import { encodeText } from './xml';
import type { FileMap } from './zip';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A plain PNG drawn pixel by pixel: two-colour cover with a simple band. */
export function makeCoverPng(width = 300, height = 450): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const band = y > height * 0.38 && y < height * 0.52;
      const frame = x < 12 || x >= width - 12 || y < 12 || y >= height - 12;
      const [r, g, b] = frame ? [200, 170, 90] : band ? [240, 232, 214] : [32, 58, 92];
      const i = y * (width * 3 + 1) + 1 + x * 3;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(encodeText(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibSync(raw)),
    chunk('IEND', new Uint8Array()),
  ];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    png.set(p, o);
    o += p.length;
  }
  return png;
}

const CHAPTERS = [
  {
    title: 'Il faro',
    paragraphs: [
      'Il faro stava in cima allo scoglio da più di un secolo, e nessuno in paese ricordava una notte in cui fosse rimasto spento.',
      'Marta saliva i centoquaranta gradini ogni sera alle sette. Contava i gradini a voce bassa, per abitudine, anche se ormai li conosceva uno per uno.',
      'Dalla lanterna si vedeva tutta la baia: le barche ormeggiate, la strada che girava intorno al porto, le finestre che si accendevano una dopo l’altra.',
    ],
  },
  {
    title: 'La tempesta',
    paragraphs: [
      'Il vento arrivò da ovest poco prima di mezzanotte. Prima un fischio sottile tra le pietre, poi un rumore pieno, come di un treno che non passava mai.',
      'Marta controllò la lampada, il meccanismo, il registro. Scrisse l’ora e la direzione del vento con la grafia ordinata che le aveva insegnato suo padre.',
      'Laggiù, oltre la punta, una luce piccola si muoveva troppo vicino agli scogli.',
    ],
  },
  {
    title: 'Il mattino',
    paragraphs: [
      'All’alba il mare era grigio e stanco. La barca dei pescatori era rientrata in porto con le reti strappate e tutti a bordo.',
      'Qualcuno salì al faro con una cesta di pane ancora caldo. Marta la posò sul tavolo, accanto al registro, e aprì la finestra per far entrare l’aria.',
    ],
  },
];

const CSS = `body { font-family: serif; line-height: 1.5; margin: 0 5%; }
h1 { font-size: 1.6em; text-align: center; margin: 2em 0 1em; }
p { text-indent: 1.2em; margin: 0; text-align: justify; }
p.first { text-indent: 0; }
.cover { text-align: center; margin: 0; }
.cover img { max-width: 100%; height: auto; }
`;

const xhtml = (title: string, body: string, lang = 'it') => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head>
  <meta charset="utf-8"/>
  <title>${title}</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;

// EPUB 2 content documents must be XHTML 1.1: no HTML5 elements, no epub:type.
const xhtml11 = (title: string, body: string, lang = 'it') => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}">
<head>
  <meta http-equiv="Content-Type" content="application/xhtml+xml; charset=utf-8"/>
  <title>${title}</title>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
${body}
</body>
</html>
`;

export interface SampleOptions {
  /** EPUB 2 with an NCX only, an HTML named entity and no cover. */
  epub2?: boolean;
}

export function makeSampleEpub(options: SampleOptions = {}): FileMap {
  const files: FileMap = new Map();
  const t = (s: string) => encodeText(s);
  files.set('mimetype', t('application/epub+zip'));
  files.set(
    'META-INF/container.xml',
    t(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`),
  );
  files.set('OEBPS/styles/book.css', t(CSS));

  CHAPTERS.forEach((ch, i) => {
    const paras = ch.paragraphs
      .map((p, j) => `  <p${j === 0 ? ' class="first"' : ''}>${options.epub2 && j === 0 ? p.replace(' ', '&nbsp;') : p}</p>`)
      .join('\n');
    const page = options.epub2
      ? xhtml11(ch.title, `<div class="chapter" id="ch${i + 1}">\n  <h1>${ch.title}</h1>\n${paras}\n</div>`)
      : xhtml(ch.title, `<section epub:type="chapter" id="ch${i + 1}">\n  <h1>${ch.title}</h1>\n${paras}\n</section>`);
    files.set(`OEBPS/text/chapter${i + 1}.xhtml`, t(page));
  });

  const chapterItems = CHAPTERS.map(
    (_, i) => `    <item id="ch${i + 1}" href="text/chapter${i + 1}.xhtml" media-type="application/xhtml+xml"/>`,
  ).join('\n');
  const spine = CHAPTERS.map((_, i) => `    <itemref idref="ch${i + 1}"/>`).join('\n');
  const navPoints = CHAPTERS.map(
    (ch, i) => `    <navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${ch.title}</text></navLabel><content src="text/chapter${i + 1}.xhtml"/></navPoint>`,
  ).join('\n');
  files.set(
    'OEBPS/toc.ncx',
    t(`<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:7c1e4a52-0b0e-4a5e-9a51-5f3c1d2e9b10"/></head>
  <docTitle><text>Il guardiano del faro</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`),
  );

  if (options.epub2) {
    files.set(
      'OEBPS/content.opf',
      t(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Il guardiano del faro</dc:title>
    <dc:creator opf:role="aut">Autore di prova</dc:creator>
    <dc:language>it</dc:language>
    <dc:identifier id="bookid">urn:uuid:7c1e4a52-0b0e-4a5e-9a51-5f3c1d2e9b10</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
${chapterItems}
  </manifest>
  <spine toc="ncx">
${spine}
  </spine>
</package>
`),
    );
    return files;
  }

  files.set('OEBPS/images/cover.png', makeCoverPng());
  files.set(
    'OEBPS/text/cover.xhtml',
    t(xhtml('Copertina', '<div class="cover"><img src="../images/cover.png" alt="Copertina"/></div>')),
  );
  const navList = CHAPTERS.map((ch, i) => `      <li><a href="text/chapter${i + 1}.xhtml">${ch.title}</a></li>`).join('\n');
  files.set(
    'OEBPS/nav.xhtml',
    t(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="it" xml:lang="it">
<head><meta charset="utf-8"/><title>Indice</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Indice</h1>
    <ol>
${navList}
    </ol>
  </nav>
</body>
</html>
`),
  );
  files.set(
    'OEBPS/content.opf',
    t(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:7c1e4a52-0b0e-4a5e-9a51-5f3c1d2e9b10</dc:identifier>
    <dc:title>Il guardiano del faro</dc:title>
    <dc:creator id="author">Autore di prova</dc:creator>
    <meta refines="#author" property="role" scheme="marc:relators">aut</meta>
    <dc:language>it</dc:language>
    <dc:description>Un breve racconto di prova per epub-kindle.</dc:description>
    <meta property="dcterms:modified">2026-12-05T00:00:00Z</meta>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="cover-image" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="cover" href="text/cover.xhtml" media-type="application/xhtml+xml"/>
${chapterItems}
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover"/>
${spine}
  </spine>
</package>
`),
  );
  return files;
}
