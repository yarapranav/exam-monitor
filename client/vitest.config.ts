import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    // The face model library is browser-only; the functions under test do not use it.
    alias: { '@vladmandic/face-api': fileURLToPath(new URL('./test/stubs/face-api.ts', import.meta.url)) },
  },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
