import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/dexie')) {
            return 'vendor-dexie';
          }
          if (id.includes('node_modules/zod')) {
            return 'vendor-zod';
          }
          if (id.includes('node_modules/ts-fsrs')) {
            return 'vendor-fsrs';
          }
          if (id.includes('node_modules/fflate') || id.includes('node_modules/fast-xml-parser')) {
            return 'vendor-epub';
          }
          if (id.includes('node_modules/tesseract.js')) {
            return 'vendor-tesseract';
          }
          return undefined;
        },
      },
    },
  },
});
