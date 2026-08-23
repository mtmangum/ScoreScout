/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    // e2e/ holds Playwright specs (run via `npm run test:perf`), not vitest
    // ones — both use a *.spec.ts naming convention, so vitest's default
    // discovery would otherwise try to import them too.
    exclude: ['**/node_modules/**', '**/e2e/**'],
  },
})
