import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// `base: './'` produces relative asset paths, so the build works on
// GitHub Pages (served from /<repo>/) and when opened from any folder.
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  resolve: {
    alias: {
      // The ESM build of hunspell-asm calls a namespace import of nanoid,
      // which breaks once bundled; its CommonJS build works.
      'hunspell-asm': fileURLToPath(new URL('./node_modules/hunspell-asm/dist/cjs/index.js', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
  },
});
