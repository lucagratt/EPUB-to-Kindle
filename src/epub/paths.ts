// Path helpers for files inside the EPUB (ZIP) archive.
// Archive paths never start with "/" and always use "/" as separator.

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Resolve an href found in a file located in `baseDir` to an archive path. */
export function resolvePath(baseDir: string, href: string): string {
  const clean = href.split('#')[0].split('?')[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // keep the raw href if it is not valid percent-encoding
  }
  const parts = (decoded.startsWith('/') ? decoded.slice(1) : baseDir ? `${baseDir}/${decoded}` : decoded).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Relative href from a file in `fromDir` to the archive path `to`. */
export function relativeHref(fromDir: string, to: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const target = to.split('/');
  let i = 0;
  while (i < from.length && i < target.length - 1 && from[i] === target[i]) i++;
  const up = from.slice(i).map(() => '..');
  return [...up, ...target.slice(i)].map(encodeURIComponent).join('/').replace(/%2E%2E/g, '..');
}

export function isExternal(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');
}
