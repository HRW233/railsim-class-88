import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages serves the project under /<repo>/; VITE_BASE overrides at build time.
  base: process.env.VITE_BASE ?? '/',
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
