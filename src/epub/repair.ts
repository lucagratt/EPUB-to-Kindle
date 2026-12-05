// Automatic fixes for the problems found by the checks. Each function takes
// a parsed book and returns a new file map; files it does not need to change
// are passed through untouched.

import { parseBook, parseOpf, type Book } from './book';
import { readMetadata, writeMetadata } from './metadata';
import { basename, dirname, isExternal, relativeHref, resolvePath } from './paths';
import { childrenNS, decodeText, encodeText, firstNS, NS, numericEntities, serializeXml } from './xml';
import type { FileMap } from './zip';

const isXhtml = (mediaType: string) => /x?html/.test(mediaType);

/** Strict XML parse: no entity fallback. */
export function parsesStrictly(text: string): boolean {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length === 0;
}

function parses(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
}

/**
 * Rebuild a broken XHTML file. HTML named entities are turned into numeric
 * references when that is enough; otherwise the browser's forgiving HTML
 * parser reads the file (closing tags, fixing nesting) and it is written back
 * as well-formed XHTML.
 */
export function repairXhtmlText(text: string): string | null {
  if (parsesStrictly(text)) return text;
  const withNumbers = numericEntities(text);
  if (parsesStrictly(withNumbers)) return withNumbers;

  const html = new DOMParser().parseFromString(text, 'text/html');
  const root = html.documentElement;
  untangleInline(html.body);
  // The serializer writes the XHTML namespace itself; a copied attribute would duplicate it.
  root.removeAttribute('xmlns');
  let body = new XMLSerializer().serializeToString(root);
  if (!/^<html[^>]*\sxmlns="/.test(body)) body = body.replace(/^<html\b/, `<html xmlns="${NS.xhtml}"`);
  // Prefixed attributes (epub:type) survive as plain names: declare the prefix.
  if (/\sepub:/.test(body) && !/xmlns:epub=/.test(body)) body = body.replace(/^<html\b/, `<html xmlns:epub="${NS.epub}"`);
  const doctype = text.match(/<!DOCTYPE[^>]*>/i)?.[0] ?? '<!DOCTYPE html>';
  const out = `<?xml version="1.0" encoding="utf-8"?>\n${doctype}\n${body}\n`;
  return parsesStrictly(out) ? out : null;
}

const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'dfn', 'em', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'var']);
const BLOCK_SELECTOR = 'address, article, aside, blockquote, div, dl, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, nav, ol, p, pre, section, table, ul';

/**
 * The HTML parser follows browser rules: an unclosed <b> keeps going and can
 * end up wrapping whole paragraphs. XHTML does not allow blocks inside inline
 * elements, so such wrappers are unwrapped, and empty ones removed.
 */
function untangleInline(root: Element | null) {
  if (!root) return;
  let changed = true;
  while (changed) {
    changed = false;
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (!INLINE.has(el.localName) || !el.isConnected) continue;
      const hasBlock = !!el.querySelector(BLOCK_SELECTOR);
      const empty = !el.textContent?.trim() && !el.querySelector('img, br, svg');
      if (hasBlock || empty) {
        while (el.firstChild) el.parentNode!.insertBefore(el.firstChild, el);
        el.remove();
        changed = true;
      }
    }
  }
}

/** ids used more than once in a document. */
export function duplicateIds(doc: Document): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const el of Array.from(doc.querySelectorAll('[id]'))) {
    const id = el.getAttribute('id')!;
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

/** Rename the second and later uses of an id (links keep pointing at the first). */
export function fixDuplicateIds(book: Book): FileMap {
  const files = new Map(book.files);
  for (const item of book.manifest) {
    if (!isXhtml(item.mediaType) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    const doc = parses(text);
    if (!doc || !duplicateIds(doc).length) continue;
    const used = new Set(Array.from(doc.querySelectorAll('[id]')).map((e) => e.getAttribute('id')!));
    const seen = new Set<string>();
    for (const el of Array.from(doc.querySelectorAll('[id]'))) {
      const id = el.getAttribute('id')!;
      if (!seen.has(id)) {
        seen.add(id);
        continue;
      }
      let n = 2;
      while (used.has(`${id}-${n}`)) n++;
      el.setAttribute('id', `${id}-${n}`);
      used.add(`${id}-${n}`);
    }
    files.set(item.path, encodeText(serializeXml(doc, text)));
  }
  return files;
}

/** Repair every content document that is not well-formed XML. */
export function repairXhtml(book: Book): { files: FileMap; repaired: string[] } {
  const files = new Map(book.files);
  const repaired: string[] = [];
  for (const item of book.manifest) {
    if (!isXhtml(item.mediaType) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    if (parsesStrictly(text)) continue;
    const fixed = repairXhtmlText(text);
    if (fixed) {
      files.set(item.path, encodeText(fixed));
      repaired.push(item.path);
    }
  }
  return { files, repaired };
}

/** The bytes are not valid UTF-8 (a file saved as Latin-1 or Windows-1252, for example). */
export function hasBadEncoding(bytes: Uint8Array): boolean {
  try {
    // A fresh decoder each time: a decoder that has thrown may keep an error state.
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/** Re-read files that are not valid UTF-8 as Windows-1252 (a superset of Latin-1). */
export function fixEncoding(book: Book): FileMap {
  const files = new Map(book.files);
  const latin = new TextDecoder('windows-1252');
  for (const item of book.manifest) {
    if (!isXhtml(item.mediaType) && item.mediaType !== 'text/css') continue;
    const bytes = files.get(item.path);
    if (bytes && hasBadEncoding(bytes)) files.set(item.path, encodeText(latin.decode(bytes)));
  }
  return files;
}

/**
 * Remove what points nowhere: manifest items whose file is missing, spine
 * entries without a manifest item, and in the text images that do not exist
 * (removed) and links to missing files or anchors (unwrapped, keeping the text).
 */
export function removeBrokenReferences(book: Book): FileMap {
  const files = new Map(book.files);
  const opfText = decodeText(files.get(book.opfPath)!);
  const opf = parseOpf(files, book.opfPath);
  const manifestEl = firstNS(opf, NS.opf, 'manifest');
  const spineEl = firstNS(opf, NS.opf, 'spine');
  let opfChanged = false;

  if (manifestEl) {
    for (const item of childrenNS(manifestEl, NS.opf, 'item')) {
      const path = resolvePath(book.opfDir, item.getAttribute('href') ?? '');
      if (!files.has(path)) {
        item.remove();
        opfChanged = true;
      }
    }
  }
  const ids = new Set(manifestEl ? childrenNS(manifestEl, NS.opf, 'item').map((i) => i.getAttribute('id')) : []);
  if (spineEl) {
    for (const ref of childrenNS(spineEl, NS.opf, 'itemref')) {
      if (!ids.has(ref.getAttribute('idref'))) {
        ref.remove();
        opfChanged = true;
      }
    }
  }
  if (opfChanged) files.set(book.opfPath, encodeText(serializeXml(opf, opfText)));

  for (const item of book.manifest) {
    if (!isXhtml(item.mediaType) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    const doc = parses(text);
    if (!doc) continue;
    const dir = dirname(item.path);
    const ids = new Set(Array.from(doc.querySelectorAll('[id]')).map((e) => e.getAttribute('id')));
    let changed = false;
    const missing = (ref: string) => {
      if (!ref || isExternal(ref) || ref.startsWith('data:')) return false;
      if (ref.startsWith('#')) return !ids.has(ref.slice(1));
      const [file, anchor] = ref.split('#');
      const target = resolvePath(dir, file);
      if (!files.has(target)) return true;
      if (anchor && target === item.path) return !ids.has(anchor);
      return false;
    };
    // Embedded things (images, media, frames, objects) that point to a missing file are removed.
    for (const el of Array.from(doc.querySelectorAll('[src], [data], image'))) {
      if (el.localName === 'a') continue;
      const ref = el.getAttribute('src') ?? el.getAttribute('data') ?? el.getAttribute('xlink:href') ?? el.getAttribute('href') ?? '';
      if (missing(ref) && !ref.startsWith('#')) {
        el.remove();
        changed = true;
      }
    }
    for (const el of Array.from(doc.querySelectorAll('link[href]'))) {
      if (missing(el.getAttribute('href') ?? '')) {
        el.remove();
        changed = true;
      }
    }
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      if (missing(a.getAttribute('href') ?? '')) {
        while (a.firstChild) a.parentNode!.insertBefore(a.firstChild, a);
        a.remove();
        changed = true;
      }
    }
    if (changed) files.set(item.path, encodeText(serializeXml(doc, text)));
  }
  return files;
}

/** Spine entries whose idref has no manifest item. */
export function orphanSpineRefs(book: Book): string[] {
  const opf = parseOpf(book.files, book.opfPath);
  const spineEl = firstNS(opf, NS.opf, 'spine');
  const ids = new Set(book.manifest.map((m) => m.id));
  return spineEl ? childrenNS(spineEl, NS.opf, 'itemref').map((r) => r.getAttribute('idref') ?? '').filter((id) => !ids.has(id)) : [];
}

/** Remove <script> elements and the "scripted" manifest property. */
export function removeScripts(book: Book): FileMap {
  const files = new Map(book.files);
  for (const item of book.manifest) {
    if (!isXhtml(item.mediaType) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    const doc = parses(text);
    if (!doc) continue;
    const scripts = Array.from(doc.getElementsByTagName('script'));
    if (!scripts.length) continue;
    scripts.forEach((s) => s.remove());
    files.set(item.path, encodeText(serializeXml(doc, text)));
  }
  const opfText = decodeText(files.get(book.opfPath)!);
  if (/properties="[^"]*\bscripted\b/.test(opfText)) {
    const opf = parseOpf(files, book.opfPath);
    for (const el of Array.from(opf.getElementsByTagNameNS(NS.opf, 'item'))) {
      const props = (el.getAttribute('properties') ?? '').split(/\s+/).filter((p) => p && p !== 'scripted');
      if (props.length) el.setAttribute('properties', props.join(' '));
      else el.removeAttribute('properties');
    }
    files.set(book.opfPath, encodeText(serializeXml(opf, opfText)));
  }
  return files;
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Title for each chapter: its first heading, else its <title>, else the file name. */
function chapterTitles(book: Book): { path: string; label: string }[] {
  return book.spine
    .filter((s) => s.linear && s.path !== book.navPath && book.files.has(s.path))
    .map((s, i) => {
      const doc = parses(numericEntities(decodeText(book.files.get(s.path)!)));
      const heading = doc?.querySelector('h1, h2, h3')?.textContent?.trim();
      const title = doc?.getElementsByTagName('title')[0]?.textContent?.trim();
      const label = heading || title || `${i + 1}. ${basename(s.path)}`;
      return { path: s.path, label: label.replace(/\s+/g, ' ') };
    })
    .filter((c) => !/^(cover|copertina)$/i.test(c.label));
}

/** Create a table of contents: a nav document for EPUB 3, an NCX for EPUB 2. */
export function generateToc(book: Book): FileMap {
  const files = new Map(book.files);
  const opfText = decodeText(files.get(book.opfPath)!);
  const opf = parseOpf(files, book.opfPath);
  const manifestEl = firstNS(opf, NS.opf, 'manifest')!;
  const spineEl = firstNS(opf, NS.opf, 'spine');
  const meta = readMetadata(book);
  const lang = escapeXml(meta.language || 'und');
  const chapters = chapterTitles(book);
  const usedIds = new Set(childrenNS(manifestEl, NS.opf, 'item').map((i) => i.getAttribute('id')));
  const freeId = (base: string) => {
    let id = base;
    for (let n = 1; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };
  const freePath = (name: string) => {
    let path = book.opfDir ? `${book.opfDir}/${name}` : name;
    for (let n = 1; files.has(path); n++) path = path.replace(/(-\d+)?(\.\w+)$/, `-${n}$2`);
    return path;
  };

  if (book.version.startsWith('3')) {
    const navPath = freePath('nav.xhtml');
    const dir = dirname(navPath);
    const items = chapters
      .map((c) => `      <li><a href="${escapeXml(relativeHref(dir, c.path))}">${escapeXml(c.label)}</a></li>`)
      .join('\n');
    files.set(
      navPath,
      encodeText(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>${escapeXml(meta.title || 'Contents')}</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <ol>
${items}
    </ol>
  </nav>
</body>
</html>
`),
    );
    const item = opf.createElementNS(NS.opf, 'item');
    item.setAttribute('id', freeId('nav'));
    item.setAttribute('href', relativeHref(book.opfDir, navPath));
    item.setAttribute('media-type', 'application/xhtml+xml');
    item.setAttribute('properties', 'nav');
    manifestEl.appendChild(item);
  } else {
    const ncxPath = freePath('toc.ncx');
    const dir = dirname(ncxPath);
    const points = chapters
      .map(
        (c, i) =>
          `    <navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${escapeXml(c.label)}</text></navLabel><content src="${escapeXml(relativeHref(dir, c.path))}"/></navPoint>`,
      )
      .join('\n');
    files.set(
      ncxPath,
      encodeText(`<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="${escapeXml(meta.identifier)}"/></head>
  <docTitle><text>${escapeXml(meta.title)}</text></docTitle>
  <navMap>
${points}
  </navMap>
</ncx>
`),
    );
    const id = freeId('ncx');
    const item = opf.createElementNS(NS.opf, 'item');
    item.setAttribute('id', id);
    item.setAttribute('href', relativeHref(book.opfDir, ncxPath));
    item.setAttribute('media-type', 'application/x-dtbncx+xml');
    manifestEl.appendChild(item);
    spineEl?.setAttribute('toc', id);
  }
  files.set(book.opfPath, encodeText(serializeXml(opf, opfText)));
  return files;
}

const STOPWORDS: Record<string, string[]> = {
  it: ['il', 'che', 'di', 'non', 'per', 'una', 'del', 'della', 'è', 'sono', 'con', 'gli', 'nel', 'anche', 'come', 'più'],
  en: ['the', 'and', 'of', 'to', 'is', 'that', 'it', 'was', 'for', 'with', 'he', 'she', 'you', 'his', 'her', 'not'],
  fr: ['le', 'les', 'et', 'des', 'est', 'que', 'qui', 'dans', 'pour', 'pas', 'une', 'sur', 'au', 'avec', 'ce', 'il'],
  de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ein', 'eine', 'zu', 'mit', 'ich', 'sie', 'er', 'den', 'auf', 'sich'],
  es: ['el', 'los', 'las', 'y', 'que', 'en', 'es', 'por', 'con', 'no', 'se', 'del', 'una', 'su', 'para', 'como'],
};

/** Guess the language from common words; null when the text is too short or unclear. */
export function detectLanguage(book: Book): string | null {
  const counts: Record<string, number> = Object.fromEntries(Object.keys(STOPWORDS).map((k) => [k, 0]));
  let total = 0;
  for (const s of book.spine) {
    const bytes = book.files.get(s.path);
    if (!bytes) continue;
    const text = decodeText(bytes).replace(/<[^>]+>/g, ' ').toLowerCase();
    for (const w of text.match(/\p{L}+/gu) ?? []) {
      total++;
      for (const [lang, words] of Object.entries(STOPWORDS)) if (words.includes(w)) counts[lang]++;
    }
    if (total > 20000) break;
  }
  const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (!best || best[1] < 5 || best[1] < second[1] * 1.5) return null;
  return best[0];
}

export function setLanguage(book: Book, lang: string): FileMap {
  return writeMetadata(book, { ...readMetadata(book), language: lang });
}

/** Apply a list of file-map transformations in order, re-reading the book each time. */
export function chain(book: Book, steps: ((b: Book) => FileMap)[]): FileMap {
  let current = book;
  for (const step of steps) current = parseBook(step(current));
  return current.files;
}
