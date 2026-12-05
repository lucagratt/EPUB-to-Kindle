// Read and write the book's metadata in the OPF package document.
// Elements we do not edit are left exactly where they are.

import { parseOpf, type Book } from './book';
import { basename, dirname, relativeHref } from './paths';
import { childrenNS, decodeText, encodeText, firstNS, NS, serializeXml } from './xml';
import type { FileMap } from './zip';

export interface Metadata {
  title: string;
  authors: string[];
  language: string;
  description: string;
  publisher: string;
  date: string;
  identifier: string;
  subjects: string[];
}

export const EMPTY_METADATA: Metadata = {
  title: '',
  authors: [],
  language: '',
  description: '',
  publisher: '',
  date: '',
  identifier: '',
  subjects: [],
};

const text = (el: Element | undefined | null) => (el?.textContent ?? '').trim();

function metadataEl(opf: Document): Element {
  const el = firstNS(opf, NS.opf, 'metadata');
  if (!el) throw new Error('OPF without <metadata>');
  return el;
}

function uniqueIdentifier(opf: Document): Element | undefined {
  const md = metadataEl(opf);
  const ids = childrenNS(md, NS.dc, 'identifier');
  const uid = opf.documentElement.getAttribute('unique-identifier');
  return ids.find((el) => el.getAttribute('id') === uid) ?? ids[0];
}

export function readMetadata(book: Book): Metadata {
  const opf = parseOpf(book.files, book.opfPath);
  const md = metadataEl(opf);
  const dc = (name: string) => childrenNS(md, NS.dc, name);
  return {
    title: text(dc('title')[0]),
    authors: dc('creator').map(text).filter(Boolean),
    language: text(dc('language')[0]),
    description: text(dc('description')[0]),
    publisher: text(dc('publisher')[0]),
    date: text(dc('date')[0]),
    identifier: text(uniqueIdentifier(opf)),
    subjects: dc('subject').map(text).filter(Boolean),
  };
}

/** Insert a new element after the last sibling of the same kind, or at the end. */
function insertDc(md: Element, name: string, value: string, after?: Element | null): Element {
  const el = md.ownerDocument.createElementNS(NS.dc, `dc:${name}`);
  el.textContent = value;
  const anchor = after ?? childrenNS(md, NS.dc, name).at(-1);
  if (anchor) anchor.after(el);
  else md.appendChild(el);
  return el;
}

/** Remove an element together with the EPUB 3 <meta refines="#id"> that describe it. */
function removeWithRefines(md: Element, el: Element) {
  const id = el.getAttribute('id');
  if (id) {
    for (const meta of childrenNS(md, NS.opf, 'meta')) {
      if (meta.getAttribute('refines') === `#${id}`) meta.remove();
    }
  }
  el.remove();
}

function setSingle(md: Element, name: string, value: string, required = false) {
  const existing = childrenNS(md, NS.dc, name);
  if (!value && !required) {
    existing.forEach((el) => removeWithRefines(md, el));
    return;
  }
  if (existing[0]) existing[0].textContent = value;
  else insertDc(md, name, value);
}

function setList(md: Element, name: string, values: string[]) {
  const existing = childrenNS(md, NS.dc, name);
  values.forEach((value, i) => {
    if (existing[i]) existing[i].textContent = value;
    else insertDc(md, name, value);
  });
  existing.slice(values.length).forEach((el) => removeWithRefines(md, el));
}

/** EPUB 3 requires dcterms:modified; keep it current on every save. */
function touchModified(opf: Document, md: Element) {
  if (!opf.documentElement.getAttribute('version')?.startsWith('3')) return;
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let meta = childrenNS(md, NS.opf, 'meta').find((m) => m.getAttribute('property') === 'dcterms:modified');
  if (!meta) {
    meta = opf.createElementNS(NS.opf, 'meta');
    meta.setAttribute('property', 'dcterms:modified');
    md.appendChild(meta);
  }
  meta.textContent = now;
}

function writeOpf(book: Book, opf: Document): FileMap {
  const original = decodeText(book.files.get(book.opfPath)!);
  const files = new Map(book.files);
  files.set(book.opfPath, encodeText(serializeXml(opf, original)));
  return files;
}

export function writeMetadata(book: Book, meta: Metadata): FileMap {
  const opf = parseOpf(book.files, book.opfPath);
  const md = metadataEl(opf);

  setSingle(md, 'title', meta.title.trim(), true);
  setList(md, 'creator', meta.authors.map((a) => a.trim()).filter(Boolean));
  setSingle(md, 'language', meta.language.trim(), true);
  setSingle(md, 'description', meta.description.trim());
  setSingle(md, 'publisher', meta.publisher.trim());
  setSingle(md, 'date', meta.date.trim());
  setList(md, 'subject', meta.subjects.map((s) => s.trim()).filter(Boolean));

  const uid = uniqueIdentifier(opf);
  if (uid && meta.identifier.trim()) uid.textContent = meta.identifier.trim();

  touchModified(opf, md);
  return writeOpf(book, opf);
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' };

/**
 * Replace the cover image, or add one if the book has none. When the type
 * matches the old cover, the bytes are swapped in place so every page that
 * already shows the cover keeps working.
 */
export function setCover(book: Book, bytes: Uint8Array, mediaType: string): FileMap {
  const opf = parseOpf(book.files, book.opfPath);
  const md = metadataEl(opf);
  const manifestEl = firstNS(opf, NS.opf, 'manifest')!;
  const items = childrenNS(manifestEl, NS.opf, 'item');
  const current = book.coverItemId ? items.find((i) => i.getAttribute('id') === book.coverItemId) : undefined;
  const currentInfo = book.manifest.find((m) => m.id === book.coverItemId);

  if (current && currentInfo && currentInfo.mediaType === mediaType) {
    const files = new Map(book.files);
    files.set(currentInfo.path, bytes);
    return files;
  }

  const ext = EXT[mediaType] ?? 'img';
  const folder = currentInfo ? dirname(currentInfo.path) : book.opfDir ? `${book.opfDir}/images` : 'images';
  let path = `${folder}/cover.${ext}`;
  let n = 1;
  while (book.files.has(path) && path !== currentInfo?.path) path = `${folder}/cover-${n++}.${ext}`;

  const files = new Map(book.files);
  const href = relativeHref(book.opfDir, path);
  let item = current;
  if (item && currentInfo) {
    files.delete(currentInfo.path);
    // Pages that pointed at the old file name now point at the new one.
    const oldName = basename(currentInfo.path);
    for (const m of book.manifest) {
      if (!/html|svg/.test(m.mediaType)) continue;
      const src = files.get(m.path);
      if (!src) continue;
      const html = decodeText(src);
      if (html.includes(oldName)) files.set(m.path, encodeText(html.split(oldName).join(basename(path))));
    }
  } else {
    item = opf.createElementNS(NS.opf, 'item');
    let id = 'cover-image';
    while (items.some((i) => i.getAttribute('id') === id)) id += '-1';
    item.setAttribute('id', id);
    manifestEl.appendChild(item);
  }
  item.setAttribute('href', href);
  item.setAttribute('media-type', mediaType);
  if (opf.documentElement.getAttribute('version')?.startsWith('3')) {
    const props = new Set((item.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean));
    props.add('cover-image');
    item.setAttribute('properties', [...props].join(' '));
  }
  // EPUB 2 style marker, also read by Kindle conversion.
  const id = item.getAttribute('id')!;
  let coverMeta = childrenNS(md, NS.opf, 'meta').find((m) => m.getAttribute('name') === 'cover');
  if (!coverMeta) {
    coverMeta = opf.createElementNS(NS.opf, 'meta');
    coverMeta.setAttribute('name', 'cover');
    md.appendChild(coverMeta);
  }
  coverMeta.setAttribute('content', id);

  files.set(path, bytes);
  touchModified(opf, md);
  const original = decodeText(book.files.get(book.opfPath)!);
  files.set(book.opfPath, encodeText(serializeXml(opf, original)));
  return files;
}
