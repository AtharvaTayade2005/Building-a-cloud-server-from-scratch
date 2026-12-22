import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: {
    // noVNC uses "await" at the top level of a module, which needs ES2022 or newer.
    target: 'es2022',
    // Keep every asset as a file from our own server, never a data: URL, so the strict CSP allows it.
    assetsInlineLimit: 0,
  },
});
