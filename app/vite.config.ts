import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // The site is assembled in ../dist: this app at the root, the admin page under /admin/.
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173 },
});
