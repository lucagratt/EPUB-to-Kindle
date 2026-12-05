// Checks run before export. They cover the problems that most often make a
// book fail or look wrong after Send to Kindle; they are not a full EPUBCheck.

import { totalSize, type Book } from './book';
import { readMetadata } from './metadata';
import { dirname, isExternal, resolvePath } from './paths';
import { decodeText, parseXml } from './xml';
import { detectLanguage, duplicateIds, hasBadEncoding, orphanSpineRefs, parsesStrictly } from './repair';
import { findKindleIssues } from './kindle';
import { basename } from './paths';

/** Automatic fixes the interface can offer for a check. */
export type FixId =
  | 'encoding'
  | 'repair-xhtml'
  | 'duplicate-ids'
  | 'filenames'
  | 'invalid-images'
  | 'broken'
  | 'scripts'
  | 'interactive'
  | 'remote'
  | 'media'
  | 'fonts'
  | 'svg'
  | 'mathml'
  | 'footnotes'
  | 'css'
  | 'layout'
  | 'images'
  | 'toc'
  | 'language'
  | 'cover';

/** Order in which "fix all" applies them: each step can reveal work for the next. */
export const FIX_ORDER: FixId[] = [
  'encoding',
  'repair-xhtml',
  'duplicate-ids',
  'filenames',
  'invalid-images',
  'broken',
  'scripts',
  'interactive',
  'remote',
  'media',
  'fonts',
  'svg',
  'mathml',
  'footnotes',
  'css',
  'layout',
  'images',
  'toc',
  'language',
  'cover',
];

export type CheckLevel = 'ok' | 'warning' | 'error';

export interface CheckResult {
  id: string;
  level: CheckLevel;
  /** i18n key; `params` fill its placeholders. */
  key: string;
  params?: Record<string, string | number>;
  fix?: FixId;
}

export const MB = 1024 * 1024;
export const EMAIL_LIMIT = 50 * MB;
export const WEB_LIMIT = 200 * MB;

export function runChecks(book: Book, exportSize?: number): CheckResult[] {
  const results: CheckResult[] = [];
  const meta = readMetadata(book);
  const add = (id: string, level: CheckLevel, key: string, params?: CheckResult['params'], fix?: FixId) =>
    results.push({ id, level, key, params, fix: level === 'ok' ? undefined : fix });

  add('title', meta.title ? 'ok' : 'error', meta.title ? 'check.title.ok' : 'check.title.missing');
  add('author', meta.authors.length ? 'ok' : 'warning', meta.authors.length ? 'check.author.ok' : 'check.author.missing');
  if (meta.language) add('language', 'ok', 'check.language.ok', { lang: meta.language });
  else {
    const detected = detectLanguage(book);
    add('language', 'error', detected ? 'check.language.detected' : 'check.language.missing', { lang: detected ?? '' }, detected ? 'language' : undefined);
  }
  const hasCover = !!book.coverPath && book.files.has(book.coverPath);
  add('cover', hasCover ? 'ok' : 'warning', hasCover ? 'check.cover.ok' : 'check.cover.missing', undefined, 'cover');
  add('toc', book.toc.length ? 'ok' : 'warning', book.toc.length ? 'check.toc.ok' : 'check.toc.missing', {
    count: book.toc.length,
  }, 'toc');

  const missing = book.manifest.filter((m) => !book.files.has(m.path)).map((m) => m.href);
  add('manifest', missing.length ? 'error' : 'ok', missing.length ? 'check.manifest.missing' : 'check.manifest.ok', {
    count: missing.length,
    list: missing.slice(0, 5).join(', '),
  }, 'broken');
  const orphans = orphanSpineRefs(book);
  if (orphans.length) add('spine', 'error', 'check.spine', { count: orphans.length, list: orphans.slice(0, 5).join(', ') }, 'broken');

  const broken = new Set<string>();
  let scripts = 0;
  let unreadable = 0;
  let entities = 0;
  let badEncoding = 0;
  let duplicates = 0;
  for (const item of book.manifest) {
    if (!/x?html|css/.test(item.mediaType)) continue;
    const bytes = book.files.get(item.path);
    if (!bytes) continue;
    if (hasBadEncoding(bytes)) badEncoding++;
    if (item.mediaType === 'text/css') continue;
    let doc: Document;
    const text = decodeText(bytes);
    try {
      doc = parseXml(text);
    } catch {
      unreadable++;
      continue;
    }
    if (!parsesStrictly(text)) entities++;
    duplicates += duplicateIds(doc).length;
    scripts += doc.getElementsByTagName('script').length;
    const dir = dirname(item.path);
    const refs: string[] = [];
    for (const el of Array.from(doc.querySelectorAll('[src], [href]'))) {
      const v = el.getAttribute('src') ?? el.getAttribute('href') ?? '';
      if (v && !v.startsWith('#') && !isExternal(v)) refs.push(v);
    }
    for (const el of Array.from(doc.getElementsByTagName('image'))) {
      const v = el.getAttribute('xlink:href') ?? el.getAttribute('href');
      if (v && !isExternal(v)) refs.push(v);
    }
    for (const ref of refs) {
      const target = resolvePath(dir, ref);
      if (target && !book.files.has(target)) broken.add(ref);
    }
  }
  add('links', broken.size ? 'warning' : 'ok', broken.size ? 'check.links.broken' : 'check.links.ok', {
    count: broken.size,
    list: [...broken].slice(0, 5).join(', '),
  }, 'broken');
  if (badEncoding) add('encoding', 'error', 'check.encoding', { count: badEncoding }, 'encoding');
  if (unreadable) add('xhtml', 'error', 'check.xhtml.invalid', { count: unreadable }, 'repair-xhtml');
  if (entities) add('entities', 'warning', 'check.entities', { count: entities }, 'repair-xhtml');
  if (scripts) add('scripts', 'warning', 'check.scripts', { count: scripts }, 'scripts');
  if (duplicates) add('duplicate-ids', 'warning', 'check.duplicateIds', { count: duplicates }, 'duplicate-ids');

  // Content Kindle conversion handles badly or not at all.
  const k = findKindleIssues(book);
  const names = (list: string[]) => list.slice(0, 3).map(basename).join(', ');
  if (k.invalidImages.length) add('invalid-images', 'error', 'check.invalidImages', { count: k.invalidImages.length, list: names(k.invalidImages) }, 'invalid-images');
  if (k.svgImages.length || k.inlineSvg) add('svg', 'warning', 'check.svg', { count: k.svgImages.length + k.inlineSvg }, 'svg');
  if (k.mathml) add('mathml', 'warning', 'check.mathml', { count: k.mathml }, 'mathml');
  if (k.nestedNotes) add('footnotes', 'warning', 'check.footnotes', { count: k.nestedNotes }, 'footnotes');
  if (k.media) add('media', 'warning', 'check.media', { count: k.media }, 'media');
  if (k.fonts.length) add('fonts', 'warning', 'check.fonts', { count: k.fonts.length }, 'fonts');
  if (k.largeImages.length) {
    const big = k.largeImages[0];
    add('images', 'warning', 'check.largeImages', { count: k.largeImages.length, size: `${big.width}×${big.height}` }, 'images');
  }
  if (k.remote) add('remote', 'warning', 'check.remote', { count: k.remote }, 'remote');
  if (k.fixedLayout) add('layout', 'warning', 'check.fixedLayout', undefined, 'layout');
  if (k.interactive) add('interactive', 'warning', 'check.interactive', { count: k.interactive }, 'interactive');
  if (k.oddNames.length) add('filenames', 'warning', 'check.filenames', { count: k.oddNames.length, list: names(k.oddNames) }, 'filenames');
  if (k.css) add('css', 'warning', 'check.css', { count: k.css }, 'css');

  const size = exportSize ?? totalSize(book.files);
  const mb = (size / MB).toFixed(size < MB ? 2 : 1);
  if (size > WEB_LIMIT) add('size', 'error', 'check.size.web', { mb });
  else if (size > EMAIL_LIMIT) add('size', 'warning', 'check.size.email', { mb });
  else add('size', 'ok', 'check.size.ok', { mb });

  return results;
}
