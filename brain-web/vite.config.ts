import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) {
            return 'react-vendor';
          }
          if (!id.includes('node_modules')) {
            return undefined;
          }
          if (id.includes('node_modules/@ui-sdk/')) {
            return 'ui-sdk';
          }
          if (id.includes('node_modules/@codemirror/') || id.includes('node_modules/@lezer/')) {
            return 'codemirror';
          }
          if (id.includes('node_modules/katex/')) {
            return 'katex';
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/d3/') || id.includes('node_modules/d3-')) {
            return 'd3';
          }
          if (
            id.includes('node_modules/mermaid/') ||
            id.includes('node_modules/@mermaid-js/') ||
            id.includes('node_modules/cytoscape/') ||
            id.includes('node_modules/dagre') ||
            id.includes('node_modules/elkjs/')
          ) {
            return 'mermaid';
          }
          return undefined;
        },
      },
    },
  },
});
