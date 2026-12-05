// Load a chapter for preview/editing and write edited text back.
//
// Editing is text-only by design: the user changes words, never the markup.
// The preview DOM is a copy of the chapter where resource URLs point at blob
// URLs; before saving we restore the original attributes and copy the body
// back into the original XHTML document.

import type { Book } from './book';
import { dirname, isExternal, resolvePath } from './paths';
import { decodeText, encodeText, parseXml, serializeXml } from './xml';
import type { FileMap } from './zip';

/** Elements whose text the user may edit, when they hold no other block. */
export const TEXT_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, dt, dd, figcaption, caption, td, th, blockquote, pre, div';
const BLOCK_CHILD = 'p, h1, h2, h3, h4, h5, h6, li, ul, ol, dl, dt, dd, table, blockquote, pre, div, figure, section, article, header, footer, aside, nav, hr';

/** Leaf text blocks: editable without letting the user merge or split elements. */
export function editableBlocks(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TEXT_BLOCKS)).filter(
    (el) => !el.querySelector(BLOCK_CHILD) && (el.textContent ?? '').trim() !== '',
  );
}

const ORIGINAL_ATTR = 'data-ek-orig';

const MIME: Record<string, string> = {
  css: 'text/css', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml',
  webp: 'image/webp', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
};

/** Creates blob URLs for archive files on demand; call `revoke` when done. */
export class ResourceUrls {
  private urls = new Map<string, string>();
  constructor(private files: FileMap) {}

  get(path: string): string | undefined {
    if (this.urls.has(path)) return this.urls.get(path);
    const bytes = this.files.get(path);
    if (!bytes) return undefined;
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    let blob: Blob;
    if (ext === 'css') {
      // url(...) inside CSS is relative to the CSS file: rewrite it too.
      const css = decodeText(bytes).replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, ref: string) => {
        if (isExternal(ref) || ref.startsWith('data:')) return m;
        const url = this.get(resolvePath(dirname(path), ref));
        return url ? `url("${url}")` : m;
      });
      blob = new Blob([css], { type: 'text/css' });
    } else {
      blob = new Blob([bytes as BlobPart], { type: MIME[ext] ?? 'application/octet-stream' });
    }
    const url = URL.createObjectURL(blob);
    this.urls.set(path, url);
    return url;
  }

  revoke() {
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.urls.clear();
  }
}

/** Parse a chapter as XHTML. */
export function loadChapter(files: FileMap, path: string): Document {
  return parseXml(decodeText(files.get(path)!));
}

/**
 * Point images, stylesheets and SVG images at blob URLs, remembering the
 * original value so it can be restored before saving.
 */
export function rewriteResources(root: Element, chapterPath: string, urls: ResourceUrls) {
  const dir = dirname(chapterPath);
  const swap = (el: Element, attr: string) => {
    const value = el.getAttribute(attr);
    if (!value || isExternal(value) || value.startsWith('data:') || value.startsWith('#')) return;
    const url = urls.get(resolvePath(dir, value));
    if (!url) return;
    el.setAttribute(ORIGINAL_ATTR, `${attr}\u0000${value}`);
    el.setAttribute(attr, url);
  };
  root.querySelectorAll('img[src], audio[src], video[src], source[src]').forEach((el) => swap(el, 'src'));
  root.querySelectorAll('link[href]').forEach((el) => swap(el, 'href'));
  for (const el of Array.from(root.getElementsByTagName('image'))) {
    if (el.hasAttribute('xlink:href')) swap(el, 'xlink:href');
    else if (el.hasAttribute('href')) swap(el, 'href');
  }
}

/** Undo `rewriteResources` and remove editing attributes, in place. */
export function cleanEditedTree(root: Element) {
  root.querySelectorAll(`[${ORIGINAL_ATTR}]`).forEach((el) => {
    const [attr, value] = (el.getAttribute(ORIGINAL_ATTR) ?? '').split('\u0000');
    if (attr) el.setAttribute(attr, value);
    el.removeAttribute(ORIGINAL_ATTR);
  });
  root.querySelectorAll('[data-ek-target]').forEach((el) => el.removeAttribute('data-ek-target'));
  // Only attributes the editor added (marked with data-ek-block) are removed.
  root.querySelectorAll('[data-ek-block]').forEach((el) => {
    el.removeAttribute('contenteditable');
    el.removeAttribute('spellcheck');
    el.removeAttribute('data-ek-block');
    el.removeAttribute('data-ek-changed');
  });
}

/**
 * Write the edited body back into the chapter. `editedBody` is the body from
 * the preview document; it is cleaned and imported into the original XHTML
 * document, so the head, doctype and namespaces stay exactly as they were.
 */
export function saveChapterBody(book: Book, path: string, editedBody: Element): FileMap {
  const originalText = decodeText(book.files.get(path)!);
  const doc = parseXml(originalText);
  const clone = editedBody.cloneNode(true) as Element;
  cleanEditedTree(clone);
  const body = doc.getElementsByTagName('body')[0];
  if (!body) throw new Error('Chapter without <body>');
  while (body.firstChild) body.removeChild(body.firstChild);
  for (const child of Array.from(clone.childNodes)) body.appendChild(doc.importNode(child, true));
  const files = new Map(book.files);
  files.set(path, encodeText(serializeXml(doc, originalText)));
  return files;
}

/** Plain text of the editable blocks, used to tell whether anything changed. */
export function textSignature(root: ParentNode): string {
  return editableBlocks(root)
    .map((el) => el.textContent ?? '')
    .join('\n');
}
