import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            return 'vendor';
          }
          if (id.includes('/src/data/coreLexicon')) {
            return 'data-lexicon';
          }
          if (id.includes('/src/data/expandedCards') || id.includes('/src/data/dictionaries')) {
            return 'data-cards';
          }
          if (
            id.includes('/src/data/ludwigCorpus') ||
            id.includes('/src/data/wordRoots') ||
            id.includes('/src/data/phrasalVerbs') ||
            id.includes('/src/data/patternDrills') ||
            id.includes('/src/data/curriculumData')
          ) {
            return 'data-corpus';
          }
          return undefined;
        },
      },
    },
  },
});
