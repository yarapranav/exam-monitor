import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT || 4580}` },
    // shared/eventTypes.json lives one level above the client
    fs: { allow: ['..'] },
  },
  // onnxruntime-web loads its wasm/worker files at runtime from /ort (see fetch-models.mjs)
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  worker: { format: 'es' },
});
