import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// A site may serve the app under a folder of its own, so every address stays relative.
export default defineConfig({
  base: './', plugins: [react()], worker: { format: 'es' },
  build: { outDir: '../build/web', emptyOutDir: true, assetsInlineLimit: 0, target: 'chrome130' },
  server: { proxy: { '/api': 'http://127.0.0.1:8109' } },
});
