// Detection and fixes for content that Kindle conversion handles badly or
// not at all: SVG, MathML, nested footnotes, audio/video, embedded fonts,
// invalid or oversized images, remote resources, fixed layout, interactive
// elements, unusual file names and unsupported CSS.
//
// Fixes that need to draw (SVG to PNG, shrinking images) take a callback,
// so this module stays free of canvas code and can be tested in Node.

import { parseOpf, type Book, type ManifestItem } from './book';
import { basename, dirname, isExternal, relativeHref, resolvePath } from './paths';
import { childrenNS, decodeText, encodeText, firstNS, NS, serializeXml } from './xml';
import type { FileMap } from './zip';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export type Raster = (svg: string) => Promise<Uint8Array>;
export type Resize = (bytes: Uint8Array, mediaType: string, maxSide: number) => Promise<Uint8Array>;

/** Longest side, in pixels, above which an image is shrunk. */
export const MAX_IMAGE_SIDE = 2560;
const TARGET_IMAGE_SIDE = 2048;

const isXhtml = (m: ManifestItem) => /x?html/.test(m.mediaType);
const isFont = (m: ManifestItem) =>
  /^font\/|font-|opentype|truetype|woff/.test(m.mediaType) || /\.(ttf|otf|woff2?)$/i.test(m.path);
const isMedia = (m: ManifestItem) => /^(audio|video)\//.test(m.mediaType);

function parse(text: string): Document | null {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
}

/** Parsed content documents, for detection. Unreadable ones are skipped. */
function docs(book: Book): { item: ManifestItem; doc: Document; text: string }[] {
  const out: { item: ManifestItem; doc: Document; text: string }[] = [];
  for (const item of book.manifest) {
    if (!isXhtml(item) || !book.files.has(item.path)) continue;
    const text = decodeText(book.files.get(item.path)!);
    const doc = parse(text);
    if (doc) out.push({ item, doc, text });
  }
  return out;
}

/** Edit each content document; only changed ones are written back. */
function editDocs(book: Book, files: FileMap, fn: (doc: Document, item: ManifestItem) => boolean) {
  for (const item of book.manifest) {
    if (!isXhtml(item) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    const doc = parse(text);
    if (doc && fn(doc, item)) files.set(item.path, encodeText(serializeXml(doc, text)));
  }
}

function editOpf(book: Book, files: FileMap, fn: (opf: Document) => boolean) {
  const text = decodeText(files.get(book.opfPath)!);
  const opf = parseOpf(files, book.opfPath);
  if (fn(opf)) files.set(book.opfPath, encodeText(serializeXml(opf, text)));
}

function cssItems(book: Book): ManifestItem[] {
  return book.manifest.filter((m) => m.mediaType === 'text/css' && book.files.has(m.path));
}

function removeProperty(opf: Document, prop: string, keep?: (item: Element) => boolean): boolean {
  let changed = false;
  for (const el of Array.from(opf.getElementsByTagNameNS(NS.opf, 'item'))) {
    const props = (el.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean);
    if (!props.includes(prop) || keep?.(el)) continue;
    const rest = props.filter((p) => p !== prop);
    if (rest.length) el.setAttribute('properties', rest.join(' '));
    else el.removeAttribute('properties');
    changed = true;
  }
  return changed;
}

function addManifestItem(opf: Document, href: string, mediaType: string, idBase: string): string {
  const manifest = firstNS(opf, NS.opf, 'manifest')!;
  const ids = new Set(childrenNS(manifest, NS.opf, 'item').map((i) => i.getAttribute('id')));
  let id = idBase;
  for (let n = 1; ids.has(id); n++) id = `${idBase}-${n}`;
  const item = opf.createElementNS(NS.opf, 'item');
  item.setAttribute('id', id);
  item.setAttribute('href', href);
  item.setAttribute('media-type', mediaType);
  manifest.appendChild(item);
  return id;
}

function freePath(files: FileMap, path: string): string {
  if (!files.has(path)) return path;
  const dot = path.lastIndexOf('.');
  for (let n = 1; ; n++) {
    const candidate = `${path.slice(0, dot)}-${n}${path.slice(dot)}`;
    if (!files.has(candidate)) return candidate;
  }
}

const REF_ATTRS = ['src', 'href', 'data', 'poster'];

function refOf(el: Element): { attr: string; ns?: string; value: string } | null {
  for (const attr of REF_ATTRS) {
    const v = el.getAttribute(attr);
    if (v) return { attr, value: v };
  }
  const x = el.getAttributeNS(XLINK_NS, 'href');
  if (x) return { attr: 'href', ns: XLINK_NS, value: x };
  return null;
}

/**
 * Remove files completely: from the archive, the manifest, the spine,
 * encryption.xml, and every reference in the text (embedded elements are
 * removed, links unwrapped) and in the CSS (@font-face blocks and
 * declarations that use them).
 */
export function removeFiles(book: Book, paths: Set<string>, files: FileMap = new Map(book.files)): FileMap {
  if (!paths.size) return files;
  paths.forEach((p) => files.delete(p));
  editOpf(book, files, (opf) => {
    const removedIds = new Set<string>();
    for (const item of Array.from(opf.getElementsByTagNameNS(NS.opf, 'item'))) {
      if (paths.has(resolvePath(book.opfDir, item.getAttribute('href') ?? ''))) {
        removedIds.add(item.getAttribute('id') ?? '');
        item.remove();
      }
    }
    for (const ref of Array.from(opf.getElementsByTagNameNS(NS.opf, 'itemref'))) {
      if (removedIds.has(ref.getAttribute('idref') ?? '')) ref.remove();
    }
    return true;
  });
  const enc = files.get('META-INF/encryption.xml');
  if (enc) {
    const text = decodeText(enc);
    const doc = parse(text);
    if (doc) {
      for (const data of Array.from(doc.getElementsByTagNameNS(NS.enc, 'EncryptedData'))) {
        const uri = data.getElementsByTagNameNS(NS.enc, 'CipherReference')[0]?.getAttribute('URI') ?? '';
        if (paths.has(resolvePath('', uri))) data.remove();
      }
      if (!doc.getElementsByTagNameNS(NS.enc, 'EncryptedData').length) files.delete('META-INF/encryption.xml');
      else files.set('META-INF/encryption.xml', encodeText(serializeXml(doc, text)));
    }
  }
  editDocs(book, files, (doc, item) => {
    let changed = false;
    const dir = dirname(item.path);
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const ref = refOf(el);
      if (!ref || isExternal(ref.value) || ref.value.startsWith('#')) continue;
      if (!paths.has(resolvePath(dir, ref.value))) continue;
      if (el.localName === 'a') {
        while (el.firstChild) el.parentNode!.insertBefore(el.firstChild, el);
      }
      el.remove();
      changed = true;
    }
    return changed;
  });
  for (const css of cssItems({ ...book, files })) {
    const text = decodeText(files.get(css.path)!);
    const dir = dirname(css.path);
    const uses = (block: string) =>
      [...block.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].some((m) => !isExternal(m[1]) && paths.has(resolvePath(dir, m[1])));
    let out = text.replace(/@font-face\s*\{[^}]*\}/g, (block) => (uses(block) ? '' : block));
    out = out.replace(/[^;{}]*url\([^)]*\)[^;{}]*;?/g, (decl) => (uses(decl) ? '' : decl));
    if (out !== text) files.set(css.path, encodeText(out));
  }
  return files;
}

// ---------------------------------------------------------------- detection

export interface KindleFindings {
  svgImages: string[];
  inlineSvg: number;
  mathml: number;
  nestedNotes: number;
  media: number;
  fonts: string[];
  invalidImages: string[];
  largeImages: { path: string; width: number; height: number }[];
  remote: number;
  fixedLayout: boolean;
  interactive: number;
  oddNames: string[];
  css: number;
}

function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) return { width: v.getUint32(16), height: v.getUint32(20) };
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49) return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let o = 2;
    while (o + 9 < bytes.length) {
      if (bytes[o] !== 0xff) {
        o++;
        continue;
      }
      const marker = bytes[o + 1];
      const len = v.getUint16(o + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: v.getUint16(o + 7), height: v.getUint16(o + 5) };
      }
      o += 2 + len;
    }
  }
  return null;
}

function validImage(bytes: Uint8Array, mediaType: string): boolean {
  const head = Array.from(bytes.subarray(0, 12));
  const ascii = String.fromCharCode(...head);
  switch (mediaType) {
    case 'image/jpeg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/png':
      return head[0] === 0x89 && ascii.slice(1, 4) === 'PNG';
    case 'image/gif':
      return ascii.startsWith('GIF8');
    case 'image/webp':
      return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
    case 'image/svg+xml':
      return /<svg[\s>]/.test(decodeText(bytes.subarray(0, 4096)));
    default:
      return true;
  }
}

const UNSAFE_NAME = /[^A-Za-z0-9._/-]/;
const CSS_RULES: RegExp[] = [
  /position\s*:\s*(fixed|absolute|sticky)[^;}]*;?/gi,
  /display\s*:\s*(inline-)?(grid|flex)[^;}]*;?/gi,
  /grid-[a-z-]+\s*:[^;}]*;?/gi,
  /margin(-left|-right|-top|-bottom)?\s*:[^;}]*-\d[^;}]*;?/gi,
  /background(-image)?\s*:[^;}]*gradient\([^;}]*;?/gi,
];
const INTERACTIVE = 'form, input, button, select, textarea, iframe, embed, object, canvas';

const isNote = (el: Element) =>
  /\b(footnote|endnote|rearnote|note)\b/.test(el.getAttributeNS(NS.epub, 'type') ?? el.getAttribute('epub:type') ?? '');

export function findKindleIssues(book: Book): KindleFindings {
  const f: KindleFindings = {
    svgImages: [],
    inlineSvg: 0,
    mathml: 0,
    nestedNotes: 0,
    media: 0,
    fonts: [],
    invalidImages: [],
    largeImages: [],
    remote: 0,
    fixedLayout: false,
    interactive: 0,
    oddNames: [],
    css: 0,
  };
  for (const m of book.manifest) {
    const bytes = book.files.get(m.path);
    if (m.mediaType === 'image/svg+xml' && bytes) f.svgImages.push(m.path);
    if (isFont(m) && bytes) f.fonts.push(m.path);
    if (m.mediaType.startsWith('image/') && bytes) {
      if (!validImage(bytes, m.mediaType)) f.invalidImages.push(m.path);
      else {
        const size = imageSize(bytes);
        if (size && Math.max(size.width, size.height) > MAX_IMAGE_SIDE) f.largeImages.push({ path: m.path, ...size });
      }
    }
  }
  f.oddNames = [...book.files.keys()].filter((p) => !p.startsWith('META-INF/') && p !== 'mimetype' && UNSAFE_NAME.test(p));
  for (const { doc } of docs(book)) {
    const svgs = Array.from(doc.getElementsByTagNameNS(SVG_NS, 'svg'));
    f.inlineSvg += svgs.filter((s) => !s.parentElement || s.parentElement.namespaceURI !== SVG_NS).length;
    f.mathml += doc.getElementsByTagNameNS(MATHML_NS, 'math').length;
    f.media += doc.getElementsByTagName('audio').length + doc.getElementsByTagName('video').length;
    f.interactive += doc.querySelectorAll(INTERACTIVE).length;
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      if (isNote(el) && hasNoteAncestor(el)) f.nestedNotes++;
      const ref = refOf(el);
      if (ref && /^(https?:)?\/\//i.test(ref.value) && el.localName !== 'a') f.remote++;
    }
    for (const style of Array.from(doc.getElementsByTagName('style'))) f.css += countCss(style.textContent ?? '');
  }
  for (const css of cssItems(book)) {
    const text = decodeText(book.files.get(css.path)!);
    f.css += countCss(text);
    f.remote += (text.match(/(@import\s+(url\()?\s*['"]?https?:|url\(\s*['"]?https?:)/gi) ?? []).length;
  }
  const opfText = decodeText(book.files.get(book.opfPath)!);
  f.fixedLayout = /rendition:layout"?\s*>\s*pre-paginated|name="fixed-layout"\s+content="true"/.test(opfText);
  return f;
}

const countCss = (text: string) => CSS_RULES.reduce((n, re) => n + (text.match(re) ?? []).length, 0);

function hasNoteAncestor(el: Element): boolean {
  for (let p = el.parentElement; p; p = p.parentElement) if (isNote(p)) return true;
  return false;
}

// -------------------------------------------------------------------- fixes

/** SVG images and inline SVG become PNG images. */
export async function convertSvg(book: Book, raster: Raster): Promise<FileMap> {
  const files = new Map(book.files);
  const renamed = new Map<string, string>();
  const opfText = decodeText(files.get(book.opfPath)!);
  const opf = parseOpf(files, book.opfPath);

  for (const el of Array.from(opf.getElementsByTagNameNS(NS.opf, 'item'))) {
    if (el.getAttribute('media-type') !== 'image/svg+xml') continue;
    const path = resolvePath(book.opfDir, el.getAttribute('href') ?? '');
    const bytes = files.get(path);
    if (!bytes) continue;
    const png = await raster(decodeText(bytes));
    const target = freePath(files, path.replace(/\.svgz?$/i, '') + '.png');
    files.delete(path);
    files.set(target, png);
    renamed.set(path, target);
    el.setAttribute('href', relativeHref(book.opfDir, target));
    el.setAttribute('media-type', 'image/png');
  }

  const imagesDir = book.opfDir ? `${book.opfDir}/images` : 'images';
  let counter = 0;
  const inlineDone = new Set<string>();
  for (const item of book.manifest) {
    if (!isXhtml(item) || !files.has(item.path)) continue;
    const text = decodeText(files.get(item.path)!);
    const doc = parse(text);
    if (!doc) continue;
    const dir = dirname(item.path);
    let changed = false;
    // References to converted SVG files.
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const ref = refOf(el);
      if (!ref || isExternal(ref.value)) continue;
      const [file, frag] = ref.value.split('#');
      const target = renamed.get(resolvePath(dir, file));
      if (!target) continue;
      const value = relativeHref(dir, target) + (frag ? `#${frag}` : '');
      if (ref.ns) el.setAttributeNS(ref.ns, 'xlink:href', value);
      else el.setAttribute(ref.attr, value);
      changed = true;
    }
    // Inline SVG: one wrapping a single raster <image> becomes a plain <img>;
    // anything else is drawn to a PNG.
    const svgs = Array.from(doc.getElementsByTagNameNS(SVG_NS, 'svg')).filter(
      (s) => !s.parentElement || s.parentElement.namespaceURI !== SVG_NS,
    );
    for (const svg of svgs) {
      const img = doc.createElementNS(NS.xhtml, 'img');
      img.setAttribute('alt', svg.getAttribute('aria-label') ?? svg.getElementsByTagNameNS(SVG_NS, 'title')[0]?.textContent ?? '');
      const images = Array.from(svg.getElementsByTagNameNS(SVG_NS, 'image'));
      const drawn = Array.from(svg.querySelectorAll('*')).filter((e) => !['image', 'title', 'desc', 'defs'].includes(e.localName));
      if (images.length === 1 && drawn.length === 0) {
        img.setAttribute('src', images[0].getAttributeNS(XLINK_NS, 'href') ?? images[0].getAttribute('href') ?? '');
      } else {
        const png = await raster(new XMLSerializer().serializeToString(svg));
        const target = freePath(files, `${imagesDir}/inline-svg-${++counter}.png`);
        files.set(target, png);
        img.setAttribute('src', relativeHref(dir, target));
        addManifestItem(opf, relativeHref(book.opfDir, target), 'image/png', 'inline-svg');
      }
      svg.parentNode!.replaceChild(img, svg);
      changed = true;
    }
    if (svgs.length) inlineDone.add(item.id);
    if (changed) files.set(item.path, encodeText(serializeXml(doc, text)));
  }
  removeProperty(opf, 'svg', (el) => !inlineDone.has(el.getAttribute('id') ?? ''));
  files.set(book.opfPath, encodeText(serializeXml(opf, opfText)));
  return files;
}

/** MathML becomes plain text with <sup>/<sub>: readable everywhere, simpler to look at. */
export function convertMathml(book: Book): FileMap {
  const files = new Map(book.files);
  const converted = new Set<string>();
  editDocs(book, files, (doc, item) => {
    const maths = Array.from(doc.getElementsByTagNameNS(MATHML_NS, 'math'));
    if (!maths.length) return false;
    for (const math of maths) {
      const span = doc.createElementNS(NS.xhtml, 'span');
      span.setAttribute('class', 'math');
      span.appendChild(mathToHtml(math, doc));
      math.parentNode!.replaceChild(span, math);
    }
    converted.add(item.id);
    return true;
  });
  editOpf(book, files, (opf) => removeProperty(opf, 'mathml', (el) => !converted.has(el.getAttribute('id') ?? '')));
  return files;
}

function mathToHtml(el: Element, doc: Document): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const kids = Array.from(el.children);
  const text = (s: string) => frag.appendChild(doc.createTextNode(s));
  const wrap = (tag: string, child?: Element) => {
    const w = doc.createElementNS(NS.xhtml, tag);
    if (child) w.appendChild(mathToHtml(child, doc));
    frag.appendChild(w);
    return w;
  };
  const group = (child?: Element) => {
    if (!child) return;
    const simple = ['mi', 'mn', 'mo', 'mtext'].includes(child.localName) || (child.children.length <= 1 && !child.querySelector('*'));
    if (!simple) text('(');
    frag.appendChild(mathToHtml(child, doc));
    if (!simple) text(')');
  };
  switch (el.localName) {
    case 'mi': {
      const t = el.textContent ?? '';
      if (t.length === 1 && /\p{L}/u.test(t)) wrap('i').textContent = t;
      else text(t);
      break;
    }
    case 'mn':
    case 'mtext':
    case 'ms':
      text(el.textContent ?? '');
      break;
    case 'mo':
      text(` ${(el.textContent ?? '').trim()} `.replace(/^ ([(\[{]) $|^ ([)\]}]) $/, '$1$2'));
      break;
    case 'msup':
      frag.appendChild(mathToHtml(kids[0], doc));
      wrap('sup', kids[1]);
      break;
    case 'msub':
      frag.appendChild(mathToHtml(kids[0], doc));
      wrap('sub', kids[1]);
      break;
    case 'msubsup':
      frag.appendChild(mathToHtml(kids[0], doc));
      wrap('sub', kids[1]);
      wrap('sup', kids[2]);
      break;
    case 'mfrac':
      group(kids[0]);
      text('/');
      group(kids[1]);
      break;
    case 'msqrt':
      text('√(');
      kids.forEach((k) => frag.appendChild(mathToHtml(k, doc)));
      text(')');
      break;
    case 'mroot':
      wrap('sup', kids[1]);
      text('√');
      group(kids[0]);
      break;
    case 'mfenced': {
      text(el.getAttribute('open') ?? '(');
      kids.forEach((k, i) => {
        if (i) text(el.getAttribute('separators')?.[0] ?? ', ');
        frag.appendChild(mathToHtml(k, doc));
      });
      text(el.getAttribute('close') ?? ')');
      break;
    }
    case 'semantics':
      if (kids[0]) frag.appendChild(mathToHtml(kids[0], doc));
      break;
    case 'annotation':
    case 'annotation-xml':
    case 'mphantom':
      break;
    default:
      if (!kids.length && el.textContent) text(el.textContent);
      kids.forEach((k) => frag.appendChild(mathToHtml(k, doc)));
  }
  return frag;
}

/** Move footnotes found inside other footnotes out, right after the outer one. */
export function flattenFootnotes(book: Book): FileMap {
  const files = new Map(book.files);
  editDocs(book, files, (doc) => {
    let changed = false;
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      if (!isNote(el) || !hasNoteAncestor(el)) continue;
      let outer = el.parentElement!;
      for (let p = outer; p; p = p.parentElement!) if (isNote(p)) outer = p;
      outer.after(el);
      changed = true;
    }
    return changed;
  });
  return files;
}

/** Remove audio and video elements, keeping any fallback text, and their files. */
export function removeMedia(book: Book): FileMap {
  const files = new Map(book.files);
  editDocs(book, files, (doc) => {
    const els = [...Array.from(doc.getElementsByTagName('audio')), ...Array.from(doc.getElementsByTagName('video'))];
    for (const el of els) {
      // Keep the fallback content; loose text goes into a paragraph.
      const fallback = Array.from(el.childNodes).filter(
        (c) => !(c.nodeType === 1 && ['source', 'track'].includes((c as Element).localName)) && !(c.nodeType === 3 && !(c.nodeValue ?? '').trim()),
      );
      const textOnly = fallback.every((c) => c.nodeType === 3);
      const parentIsBlockContainer = !['p', 'span', 'a', 'em', 'i', 'b', 'strong'].includes(el.parentElement?.localName ?? '');
      if (fallback.length && textOnly && parentIsBlockContainer) {
        const p = doc.createElementNS(NS.xhtml, 'p');
        p.textContent = fallback.map((c) => c.nodeValue?.trim()).join(' ');
        el.parentNode!.insertBefore(p, el);
      } else {
        fallback.forEach((c) => el.parentNode!.insertBefore(c, el));
      }
      el.remove();
    }
    return els.length > 0;
  });
  return removeFiles(book, new Set(book.manifest.filter(isMedia).map((m) => m.path)), files);
}

/** Remove embedded fonts: Kindle uses its own fonts and lets the reader choose. */
export function removeFonts(book: Book): FileMap {
  const files = removeFiles(book, new Set(book.manifest.filter(isFont).map((m) => m.path)));
  for (const css of cssItems(book)) {
    if (!files.has(css.path)) continue;
    const text = decodeText(files.get(css.path)!);
    const out = text.replace(/@font-face\s*\{[^}]*\}\s*/g, '');
    if (out !== text) files.set(css.path, encodeText(out));
  }
  return files;
}

/** Remove image files that are not valid images, and everything pointing to them. */
export function removeInvalidImages(book: Book): FileMap {
  return removeFiles(book, new Set(findKindleIssues(book).invalidImages));
}

/** Shrink images larger than MAX_IMAGE_SIDE to TARGET_IMAGE_SIDE, keeping the format. */
export async function shrinkImages(book: Book, resize: Resize): Promise<FileMap> {
  const files = new Map(book.files);
  for (const { path } of findKindleIssues(book).largeImages) {
    const type = book.manifest.find((m) => m.path === path)?.mediaType ?? 'image/png';
    files.set(path, await resize(files.get(path)!, type, TARGET_IMAGE_SIDE));
  }
  return files;
}

/** Remove resources loaded from the internet: they are not fetched during conversion. */
export function removeRemote(book: Book): FileMap {
  const files = new Map(book.files);
  const remote = (v: string) => /^(https?:)?\/\//i.test(v);
  editDocs(book, files, (doc) => {
    let changed = false;
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const ref = refOf(el);
      if (ref && remote(ref.value) && el.localName !== 'a') {
        el.remove();
        changed = true;
      }
    }
    return changed;
  });
  for (const css of cssItems(book)) {
    const text = decodeText(files.get(css.path)!);
    const out = text
      .replace(/@import\s+(url\()?\s*['"]?https?:[^;]*;\s*/gi, '')
      .replace(/[^;{}]*url\(\s*['"]?https?:[^)]*\)[^;{}]*;?/gi, '');
    if (out !== text) files.set(css.path, encodeText(out));
  }
  editOpf(book, files, (opf) => removeProperty(opf, 'remote-resources'));
  return files;
}

/** Turn a fixed-layout book into a reflowable one. */
export function makeReflowable(book: Book): FileMap {
  const files = new Map(book.files);
  editOpf(book, files, (opf) => {
    let changed = false;
    for (const meta of Array.from(opf.getElementsByTagNameNS(NS.opf, 'meta'))) {
      const prop = meta.getAttribute('property') ?? '';
      if (prop.startsWith('rendition:') || meta.getAttribute('name') === 'fixed-layout') {
        meta.remove();
        changed = true;
      }
    }
    for (const ref of Array.from(opf.getElementsByTagNameNS(NS.opf, 'itemref'))) {
      const props = (ref.getAttribute('properties') ?? '').split(/\s+/).filter((p) => p && !p.startsWith('rendition:'));
      if (ref.hasAttribute('properties')) {
        if (props.length) ref.setAttribute('properties', props.join(' '));
        else ref.removeAttribute('properties');
        changed = true;
      }
    }
    return changed;
  });
  editDocs(book, files, (doc) => {
    const metas = Array.from(doc.getElementsByTagName('meta')).filter((m) => m.getAttribute('name') === 'viewport');
    metas.forEach((m) => m.remove());
    return metas.length > 0;
  });
  return files;
}

/** Remove forms, controls, frames and embedded objects (keeping an object's fallback content). */
export function removeInteractive(book: Book): FileMap {
  const files = new Map(book.files);
  editDocs(book, files, (doc) => {
    const els = Array.from(doc.querySelectorAll(INTERACTIVE));
    for (const el of els) {
      if (!el.isConnected) continue;
      if (el.localName === 'object' || el.localName === 'form') {
        while (el.firstChild) el.parentNode!.insertBefore(el.firstChild, el);
      }
      el.remove();
    }
    // Controls moved out of a form by the unwrap above are removed too.
    doc.querySelectorAll('input, button, select, textarea').forEach((el) => el.remove());
    return els.length > 0;
  });
  return files;
}

const safeSegment = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-(?=\.)|-$/g, '') || 'file';

/** Rename files with spaces, accents or symbols to plain names, updating every reference. */
export function renameOddFiles(book: Book): FileMap {
  const renames = new Map<string, string>();
  const taken = new Set(book.files.keys());
  for (const path of book.files.keys()) {
    if (path === 'mimetype' || path.startsWith('META-INF/') || path === book.opfPath || !UNSAFE_NAME.test(path)) continue;
    let target = path.split('/').map(safeSegment).join('/');
    const dot = target.lastIndexOf('.');
    for (let n = 1; taken.has(target); n++) target = `${target.slice(0, dot)}-${n}${target.slice(dot)}`;
    taken.add(target);
    renames.set(path, target);
  }
  if (!renames.size) return new Map(book.files);
  const moved = (p: string) => renames.get(p) ?? p;
  const files: FileMap = new Map();
  for (const [path, bytes] of book.files) files.set(moved(path), bytes);

  // Rewrite references in XML documents (content, nav, NCX, SVG) from their new location.
  for (const [oldPath, bytes] of book.files) {
    if (!/\.(x?html?|ncx|svg)$/i.test(oldPath)) continue;
    const text = decodeText(bytes);
    const doc = parse(text);
    if (!doc) continue;
    const oldDir = dirname(oldPath);
    const newDir = dirname(moved(oldPath));
    let changed = false;
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const ref = refOf(el);
      if (!ref || isExternal(ref.value) || ref.value.startsWith('#') || ref.value.startsWith('data:')) continue;
      const [file, frag] = ref.value.split('#');
      const target = resolvePath(oldDir, file);
      if (!book.files.has(target)) continue;
      if (target === moved(target) && oldDir === newDir) continue;
      const value = relativeHref(newDir, moved(target)) + (frag ? `#${frag}` : '');
      if (ref.ns) el.setAttributeNS(ref.ns, 'xlink:href', value);
      else el.setAttribute(ref.attr, value);
      changed = true;
    }
    if (changed) files.set(moved(oldPath), encodeText(serializeXml(doc, text)));
  }
  // CSS url() references.
  for (const css of cssItems(book)) {
    const text = decodeText(book.files.get(css.path)!);
    const oldDir = dirname(css.path);
    const newDir = dirname(moved(css.path));
    const out = text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q: string, ref: string) => {
      if (isExternal(ref) || ref.startsWith('data:')) return m;
      const target = resolvePath(oldDir, ref);
      if (!book.files.has(target)) return m;
      return `url(${q}${relativeHref(newDir, moved(target))}${q})`;
    });
    if (out !== text) files.set(moved(css.path), encodeText(out));
  }
  // Manifest hrefs.
  const opfText = decodeText(files.get(book.opfPath)!);
  const opf = parseOpf(files, book.opfPath);
  for (const el of [
    ...Array.from(opf.getElementsByTagNameNS(NS.opf, 'item')),
    ...Array.from(opf.getElementsByTagNameNS(NS.opf, 'reference')),
  ]) {
    const href = el.getAttribute('href') ?? '';
    const [file, frag] = href.split('#');
    const target = resolvePath(book.opfDir, file);
    if (renames.has(target)) el.setAttribute('href', relativeHref(book.opfDir, renames.get(target)!) + (frag ? `#${frag}` : ''));
  }
  files.set(book.opfPath, encodeText(serializeXml(opf, opfText)));
  // encryption.xml paths.
  const enc = files.get('META-INF/encryption.xml');
  if (enc) {
    let text = decodeText(enc);
    for (const [from, to] of renames) text = text.split(`URI="${from}"`).join(`URI="${to}"`);
    files.set('META-INF/encryption.xml', encodeText(text));
  }
  return files;
}

/** Remove CSS that Kindle does not support: fixed/absolute positioning, grid, flex, negative margins, gradients. */
export function simplifyCss(book: Book): FileMap {
  const files = new Map(book.files);
  const clean = (text: string) => {
    let out = text;
    out = out.replace(CSS_RULES[0], '');
    out = out.replace(CSS_RULES[1], 'display: block;');
    for (const re of CSS_RULES.slice(2)) out = out.replace(re, '');
    return out;
  };
  for (const css of cssItems(book)) {
    const text = decodeText(files.get(css.path)!);
    const out = clean(text);
    if (out !== text) files.set(css.path, encodeText(out));
  }
  editDocs(book, files, (doc) => {
    let changed = false;
    for (const style of Array.from(doc.getElementsByTagName('style'))) {
      const out = clean(style.textContent ?? '');
      if (out !== style.textContent) {
        style.textContent = out;
        changed = true;
      }
    }
    return changed;
  });
  return files;
}

export const fileLabel = (p: string) => basename(p);
