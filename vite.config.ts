import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  base: process.env.DEPLOY_BASE_PATH ?? '/',
  plugins: [vue()],
  server: { proxy: { '/api/optimization': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  preview: { proxy: { '/api/optimization': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  // Prebundle the worker decoder before the first import so Vite does not
  // reload the page (and discard the workspace) when LAS is first opened.
  optimizeDeps: { include: ['laz-perf/lib/worker/laz-perf.js'] },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
