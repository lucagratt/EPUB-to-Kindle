import { unzipSync, zipSync, type Zippable } from 'fflate';

export type FileMap = Map<string, Uint8Array>;

export function readZip(data: Uint8Array): FileMap {
  const entries = unzipSync(data);
  const files: FileMap = new Map();
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.endsWith('/')) continue; // directory entries
    files.set(path, bytes);
  }
  return files;
}

/**
 * Write an EPUB archive. The OCF spec requires `mimetype` to be the first
 * entry, stored without compression, so readers can sniff the file type.
 */
export function writeEpub(files: FileMap): Uint8Array {
  const zippable: Zippable = {
    mimetype: [new TextEncoder().encode('application/epub+zip'), { level: 0 }],
  };
  for (const [path, bytes] of files) {
    if (path === 'mimetype') continue;
    // Images and fonts are already compressed; storing them saves time.
    const stored = /\.(jpe?g|png|gif|webp|woff2?|mp3|mp4|m4a)$/i.test(path);
    zippable[path] = [bytes, { level: stored ? 0 : 6 }];
  }
  return zipSync(zippable);
}
