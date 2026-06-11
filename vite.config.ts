import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  server: { host: '127.0.0.1', proxy: { '/api': process.env.SPEKTRA_API || 'http://127.0.0.1:8080' } },
  build: { target: 'es2022', rollupOptions: { output: { manualChunks(id) {
    if (id.includes('/node_modules/')) return 'dependencies';
    if (id.includes('/src/i18n/') && id.endsWith('.json')) return 'languages';
  } } } },
  worker: { format: 'es' },
});
