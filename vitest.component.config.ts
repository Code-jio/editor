import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineProject } from 'vitest/config'

export default defineProject({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    name: 'component',
    environment: 'jsdom',
    include: ['tests/components/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
})
