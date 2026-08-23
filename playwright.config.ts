import { defineConfig, devices } from '@playwright/test'

// These are performance regression tests, not functional e2e tests — they run
// against real Supabase-backed data via `netlify dev`, not the plain Vite dev
// server, since /api/restaurants only exists behind Netlify Functions. That
// needs SUPABASE_URL/SUPABASE_SECRET_KEY (pulled automatically by `netlify
// dev` for anyone with this project linked via the Netlify CLI), so there's
// no webServer here to auto-start it — start `netlify dev` yourself first,
// then run `npm run test:perf`. Not wired into `npm test`/CI for the same
// reason: it has no meaning without that live backend.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:8888',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
})
