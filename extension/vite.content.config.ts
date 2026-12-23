import { defineConfig } from 'vite';

// Injected scripts cannot use imports, so this one is bundled into a single file.
export default defineConfig({
  publicDir: false,
  build: { target: 'chrome120', emptyOutDir: false, lib: { entry: 'src/content/index.ts', formats: ['iife'], name: 'kartaContent', fileName: () => 'content.js' } },
});
