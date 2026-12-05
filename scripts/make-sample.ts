// Write the built-in sample books to disk: `npx vite-node scripts/make-sample.ts [outDir]`.
// Useful for manual testing and for running EPUBCheck in CI.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('');
Object.assign(globalThis, { DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer });

const { makeSampleEpub } = await import('../src/epub/sample');
const { writeEpub } = await import('../src/epub/zip');

const out = process.argv[2] ?? 'samples';
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'sample-epub3.epub'), writeEpub(makeSampleEpub()));
writeFileSync(join(out, 'sample-epub2.epub'), writeEpub(makeSampleEpub({ epub2: true })));
console.log(`Samples written to ${out}/`);
