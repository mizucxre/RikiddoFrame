import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', target: 'chrome120', chunkSizeWarningLimit: 1500 },
  clearScreen: false,
});
