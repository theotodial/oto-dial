import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Headless call engine for the native Android app (android/app/src/main/assets/engine).
const root = fileURLToPath(new URL('./engine', import.meta.url));
export default defineConfig({
  root,
  base: '/engine/',
  publicDir: false,
  build: {
    outDir: resolve(fileURLToPath(new URL('.', import.meta.url)), '../android/app/src/main/assets/engine'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'chrome100',
  },
});
