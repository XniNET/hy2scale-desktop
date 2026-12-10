import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

// The UI is served by the app's loopback server (internal/uiserver).
// In development, run test/tools/devd and point DEV_API at it, e.g.
// DEV_API=http://127.0.0.1:5610 npm run dev.
const api = process.env.DEV_API || 'http://127.0.0.1:5610';

export default defineConfig({
  plugins: [react()],
  base: '/',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      // the hy2scale UI framework, compiled from its sources (framework/)
      '@hy2scale/ui/css': resolve(__dirname, 'framework/styles/index.css'),
      '@hy2scale/ui': resolve(__dirname, 'framework/index.ts'),
    },
  },
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/shell': { target: api, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          query: ['@tanstack/react-query'],
          motion: ['framer-motion'],
        },
      },
    },
  },
});
