// Checks run before export. They cover the problems that most often make a
// book fail or look wrong after Send to Kindle; they are not a full EPUBCheck.

import { totalSize, type Book } from './book';
import { readMetadata } from './metadata';
import { dirname, isExternal, resolvePath } from './paths';
import { decodeText, parseXml } from './xml';

export type CheckLevel = 'ok' | 'warning' | 'error';

export interface CheckResult {
  id: string;
  level: CheckLevel;
  /** i18n key; `params` fill its placeholders. */
  key: string;
  params?: Record<string, string | number>;
}

export const MB = 1024 * 1024;
export const EMAIL_LIMIT = 50 * MB;
export const WEB_LIMIT = 200 * MB;

export function runChecks(book: Book, exportSize?: number): CheckResult[] {
  const results: CheckResult[] = [];
  const meta = readMetadata(book);
  const add = (id: string, level: CheckLevel, key: string, params?: CheckResult['params']) =>
    results.push({ id, level, key, params });

  add('title', meta.title ? 'ok' : 'error', meta.title ? 'check.title.ok' : 'check.title.missing');
  add('author', meta.authors.length ? 'ok' : 'warning', meta.authors.length ? 'check.author.ok' : 'check.author.missing');
  add('language', meta.language ? 'ok' : 'error', meta.language ? 'check.language.ok' : 'check.language.missing', {
    lang: meta.language,
  });
  add('cover', book.coverPath && book.files.has(book.coverPath) ? 'ok' : 'warning',
    book.coverPath && book.files.has(book.coverPath) ? 'check.cover.ok' : 'check.cover.missing');
  add('toc', book.toc.length ? 'ok' : 'warning', book.toc.length ? 'check.toc.ok' : 'check.toc.missing', {
    count: book.toc.length,
  });

  const missing = book.manifest.filter((m) => !book.files.has(m.path)).map((m) => m.href);
  add('manifest', missing.length ? 'error' : 'ok', missing.length ? 'check.manifest.missing' : 'check.manifest.ok', {
    count: missing.length,
    list: missing.slice(0, 5).join(', '),
  });

  const broken = new Set<string>();
  let scripts = 0;
  let unreadable = 0;
  for (const item of book.manifest) {
    if (!/x?html/.test(item.mediaType)) continue;
    const bytes = book.files.get(item.path);
    if (!bytes) continue;
    let doc: Document;
    try {
      doc = parseXml(decodeText(bytes));
    } catch {
      unreadable++;
      continue;
    }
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
  });
  if (unreadable) add('xhtml', 'error', 'check.xhtml.invalid', { count: unreadable });
  if (scripts) add('scripts', 'warning', 'check.scripts', { count: scripts });

  const size = exportSize ?? totalSize(book.files);
  const mb = (size / MB).toFixed(size < MB ? 2 : 1);
  if (size > WEB_LIMIT) add('size', 'error', 'check.size.web', { mb });
  else if (size > EMAIL_LIMIT) add('size', 'warning', 'check.size.email', { mb });
  else add('size', 'ok', 'check.size.ok', { mb });

  return results;
}
