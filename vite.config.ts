import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// `base: './'` produces relative asset paths, so the build works on
// GitHub Pages (served from /<repo>/) and when opened from any folder.
export default defineConfig({
  base: './',
  plugins: [react()],
  test: {
    environment: 'jsdom',
  },
});
