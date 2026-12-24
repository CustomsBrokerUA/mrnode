import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    // Next resolves this marker in its server build; Vitest loads only server-side test doubles.
    alias: { 'server-only': path.resolve(__dirname, './test-support/server-only.ts') },
    setupFiles: ['./vitest.setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
