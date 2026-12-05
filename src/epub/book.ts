// Read the structure of an EPUB: container, package (OPF), manifest, spine,
// table of contents, cover. Everything here is derived from the file map, so
// after any change we can simply parse again.

import { dirname, resolvePath } from './paths';
import { childrenNS, decodeText, firstNS, NS, parseXml } from './xml';
import type { FileMap } from './zip';
import { detectDrm } from './drm';

export interface ManifestItem {
  id: string;
  href: string;
  /** Archive path, resolved from the OPF folder. */
  path: string;
  mediaType: string;
  properties: string[];
}

export interface SpineItem {
  idref: string;
  path: string;
  linear: boolean;
}

export interface TocEntry {
  label: string;
  path: string;
  fragment?: string;
  depth: number;
}

export interface Book {
  files: FileMap;
  version: string;
  opfPath: string;
  opfDir: string;
  manifest: ManifestItem[];
  spine: SpineItem[];
  toc: TocEntry[];
  navPath?: string;
  ncxPath?: string;
  coverPath?: string;
  coverItemId?: string;
}

export class EpubError extends Error {
  constructor(public code: 'not-epub' | 'drm' | 'no-opf' | 'bad-opf') {
    super(code);
  }
}

export function findOpfPath(files: FileMap): string {
  const container = files.get('META-INF/container.xml');
  if (container) {
    try {
      const doc = parseXml(decodeText(container));
      const rootfile = firstNS(doc, NS.container, 'rootfile') ?? doc.getElementsByTagName('rootfile')[0];
      const fullPath = rootfile?.getAttribute('full-path');
      if (fullPath && files.has(fullPath)) return fullPath;
    } catch {
      // fall through to the search below
    }
  }
  // Some broken files lack container.xml: take the first .opf found.
  const opf = [...files.keys()].find((p) => p.toLowerCase().endsWith('.opf'));
  if (!opf) throw new EpubError('no-opf');
  return opf;
}

export function parseOpf(files: FileMap, opfPath: string): Document {
  const bytes = files.get(opfPath);
  if (!bytes) throw new EpubError('no-opf');
  try {
    return parseXml(decodeText(bytes));
  } catch {
    throw new EpubError('bad-opf');
  }
}

export function parseBook(files: FileMap): Book {
  if (!files.has('META-INF/container.xml') && ![...files.keys()].some((p) => p.endsWith('.opf'))) {
    throw new EpubError('not-epub');
  }
  if (detectDrm(files)) throw new EpubError('drm');

  const opfPath = findOpfPath(files);
  const opfDir = dirname(opfPath);
  const opf = parseOpf(files, opfPath);
  const pkg = opf.documentElement;
  const version = pkg.getAttribute('version') ?? '2.0';

  const manifestEl = firstNS(opf, NS.opf, 'manifest');
  const manifest: ManifestItem[] = manifestEl
    ? childrenNS(manifestEl, NS.opf, 'item').map((el) => {
        const href = el.getAttribute('href') ?? '';
        return {
          id: el.getAttribute('id') ?? '',
          href,
          path: resolvePath(opfDir, href),
          mediaType: el.getAttribute('media-type') ?? '',
          properties: (el.getAttribute('properties') ?? '').split(/\s+/).filter(Boolean),
        };
      })
    : [];
  const byId = new Map(manifest.map((m) => [m.id, m]));

  const spineEl = firstNS(opf, NS.opf, 'spine');
  const spine: SpineItem[] = spineEl
    ? childrenNS(spineEl, NS.opf, 'itemref')
        .map((el) => {
          const idref = el.getAttribute('idref') ?? '';
          const item = byId.get(idref);
          return item ? { idref, path: item.path, linear: el.getAttribute('linear') !== 'no' } : null;
        })
        .filter((s): s is SpineItem => s !== null)
    : [];

  const navItem = manifest.find((m) => m.properties.includes('nav'));
  const ncxId = spineEl?.getAttribute('toc');
  const ncxItem = (ncxId && byId.get(ncxId)) || manifest.find((m) => m.mediaType === 'application/x-dtbncx+xml');

  let toc: TocEntry[] = [];
  if (navItem && files.has(navItem.path)) toc = parseNav(files, navItem.path);
  if (!toc.length && ncxItem && files.has(ncxItem.path)) toc = parseNcx(files, ncxItem.path);

  const cover = findCover(opf, manifest);

  return {
    files,
    version,
    opfPath,
    opfDir,
    manifest,
    spine,
    toc,
    navPath: navItem?.path,
    ncxPath: ncxItem ? ncxItem.path : undefined,
    coverPath: cover?.path,
    coverItemId: cover?.id,
  };
}

function findCover(opf: Document, manifest: ManifestItem[]): ManifestItem | undefined {
  const byProp = manifest.find((m) => m.properties.includes('cover-image'));
  if (byProp) return byProp;
  const meta = Array.from(opf.getElementsByTagNameNS(NS.opf, 'meta')).find((m) => m.getAttribute('name') === 'cover');
  const id = meta?.getAttribute('content');
  const byMeta = id ? manifest.find((m) => m.id === id) : undefined;
  if (byMeta && byMeta.mediaType.startsWith('image/')) return byMeta;
  return manifest.find((m) => m.mediaType.startsWith('image/') && /cover/i.test(m.id + m.href));
}

function parseNav(files: FileMap, navPath: string): TocEntry[] {
  try {
    const doc = parseXml(decodeText(files.get(navPath)!));
    const navs = Array.from(doc.getElementsByTagNameNS(NS.xhtml, 'nav'));
    const nav = navs.find((n) => (n.getAttributeNS(NS.epub, 'type') ?? n.getAttribute('epub:type') ?? '').includes('toc')) ?? navs[0];
    if (!nav) return [];
    const out: TocEntry[] = [];
    const walk = (ol: Element, depth: number) => {
      for (const li of childrenNS(ol, NS.xhtml, 'li')) {
        const a = childrenNS(li, NS.xhtml, 'a')[0] ?? childrenNS(li, NS.xhtml, 'span')[0];
        const href = a?.getAttribute('href');
        if (a && href) {
          const [, fragment] = href.split('#');
          out.push({ label: (a.textContent ?? '').trim(), path: resolvePath(dirname(navPath), href), fragment, depth });
        }
        const sub = childrenNS(li, NS.xhtml, 'ol')[0];
        if (sub) walk(sub, depth + 1);
      }
    };
    const ol = childrenNS(nav, NS.xhtml, 'ol')[0];
    if (ol) walk(ol, 0);
    return out;
  } catch {
    return [];
  }
}

function parseNcx(files: FileMap, ncxPath: string): TocEntry[] {
  try {
    const doc = parseXml(decodeText(files.get(ncxPath)!));
    const navMap = firstNS(doc, NS.ncx, 'navMap');
    if (!navMap) return [];
    const out: TocEntry[] = [];
    const walk = (parent: Element, depth: number) => {
      for (const point of childrenNS(parent, NS.ncx, 'navPoint')) {
        const label = firstNS(point, NS.ncx, 'text')?.textContent?.trim() ?? '';
        const src = childrenNS(point, NS.ncx, 'content')[0]?.getAttribute('src');
        if (src) {
          const [, fragment] = src.split('#');
          out.push({ label, path: resolvePath(dirname(ncxPath), src), fragment, depth });
        }
        walk(point, depth + 1);
      }
    };
    walk(navMap, 0);
    return out;
  } catch {
    return [];
  }
}

/** A human label for each spine item: its TOC title if any, else the file name. */
export function spineLabels(book: Book): string[] {
  return book.spine.map((s, i) => {
    const entry = book.toc.find((t) => t.path === s.path && !t.fragment) ?? book.toc.find((t) => t.path === s.path);
    return entry?.label || `${i + 1}. ${s.path.slice(s.path.lastIndexOf('/') + 1)}`;
  });
}

export function totalSize(files: FileMap): number {
  let n = 0;
  for (const b of files.values()) n += b.length;
  return n;
}
