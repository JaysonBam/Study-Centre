/**
 * Purpose: Vite build and module resolution configuration.
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        experimentalMinChunkSize: 10_000,
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('xlsx')) return 'xlsx-vendor';
          if (id.includes('@supabase/')) return 'supabase-vendor';
          if (
            id.includes('@emotion/') ||
            id.includes('@mui/material') ||
            id.includes('@mui/system') ||
            id.includes('@mui/utils')
          ) {
            return 'mui-vendor';
          }
          if (id.includes('react-router') || id.includes('react-dom') || id.includes('/react/')) {
            return 'react-vendor';
          }
        },
      },
    },
  },
});
