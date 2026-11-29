/**
 * The super admin panel: a separate small site (admin.<your domain>), built from this folder.
 *   npm run dev:admin     (http://localhost:5174, API on :8080)
 *   npm run build:admin   -> dist-admin/
 * It re-uses the website's UI components (@/components/ui) so it looks the same.
 */
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import tailwind from 'tailwindcss';
import autoprefixer from 'autoprefixer';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here('./'),
  logLevel: 'error',
  plugins: [react()],
  resolve: {
    alias: {
      '@admin': here('./src'),
      '@': here('../src'),
    },
  },
  css: {
    postcss: { plugins: [tailwind({ config: here('./tailwind.config.cjs') }), autoprefixer()] },
  },
  build: {
    outDir: here('../dist-admin'),
    emptyOutDir: true,
  },
  server: {
    port: 5174,
    proxy: { '/api': { target: process.env.API_URL || 'http://localhost:8080', changeOrigin: false } },
  },
});
