import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
  // shared-types ships CJS; ensure Rollup can consume its named helpers.
  build: {
    commonjsOptions: {
      include: [/shared-types/, /node_modules/],
    },
  },
  optimizeDeps: {
    include: ['@devpilot/shared-types'],
  },
});
