import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@yakou/shared-types': path.resolve(__dirname, 'packages/shared-types/src/index.ts'),
      '@yakou/japanese-engine': path.resolve(__dirname, 'packages/japanese-engine/src/index.ts'),
      '@yakou/dictionary': path.resolve(__dirname, 'packages/dictionary/src/index.ts'),
      '@yakou/translation-engine': path.resolve(
        __dirname,
        'packages/translation-engine/src/index.ts',
      ),
      '@yakou/srs-engine': path.resolve(__dirname, 'packages/srs-engine/src/index.ts'),
      '@yakou/reader-engine': path.resolve(__dirname, 'packages/reader-engine/src/index.ts'),
      '@yakou/ocr-engine': path.resolve(__dirname, 'packages/ocr-engine/src/index.ts'),
      '@yakou/storage': path.resolve(__dirname, 'packages/storage/src/index.ts'),
      '@yakou/ui': path.resolve(__dirname, 'packages/ui/src/index.ts'),
      dexie: path.resolve(__dirname, 'packages/storage/node_modules/dexie/dist/dexie.mjs'),
      'react/jsx-dev-runtime': path.resolve(__dirname, 'apps/web/node_modules/react/jsx-dev-runtime.js'),
      'react/jsx-runtime': path.resolve(__dirname, 'apps/web/node_modules/react/jsx-runtime.js'),
      'react-dom/client': path.resolve(__dirname, 'apps/web/node_modules/react-dom/client.js'),
      'react-dom': path.resolve(__dirname, 'apps/web/node_modules/react-dom/index.js'),
      react: path.resolve(__dirname, 'apps/web/node_modules/react/index.js'),
    },
  },
  test: {
    globals: true,
    include: ['tests/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}'],
    exclude: ['tests/e2e/**', '**/node_modules/**'],
    environment: 'node',
    testTimeout: 15000,
  },
});
