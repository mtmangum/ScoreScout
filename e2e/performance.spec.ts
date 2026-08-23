import { test, expect, type Page } from '@playwright/test'

// Regression guards, not proof of the UX-recommendations doc's aspirational
// targets. Two of the doc's suggested numbers ("search result update: under
// 100ms", "no main-thread task longer than 50ms during typing") assume a
// client-side search index — this app searches server-side (a deliberate
// choice; a client index was scoped and rejected as unnecessary complexity
// for a marginal gain). Thresholds here are calibrated to real measured
// baselines with headroom, so they catch a genuine regression (e.g. the old
// sequential-pagination bug that made the browse fetch take 5.5s) without
// being flaky about normal network variance.

async function waitForLoadToSettle(page: Page) {
  await page.waitForFunction(() => !document.querySelector('.load-bar.active'), { timeout: 15_000 })
}

// Reproduces a *returning* visitor: useRestaurants seeds its initial state
// from this cache (see src/hooks/useRestaurants.ts), so a fresh Playwright
// context — which otherwise starts with empty localStorage every test, unlike
// a real browser that's visited before — needs it planted before the app's
// own scripts run in order to exercise the "cached browse data already
// present at mount" precondition at all.
async function seedFreshBrowseCache(page: Page, count: number) {
  await page.addInitScript((seedCount: number) => {
    const restaurants = Array.from({ length: seedCount }, (_, i) => ({
      id: `seed-${i}`,
      cityCode: 'AUS',
      routeId: String(i),
      facilityId: String(1_000_000 + i),
      facilityCategory: 'other',
      name: `Seed Restaurant ${i}`,
      latitude: 30.27 + (i % 100) * 0.001,
      longitude: -97.74 + (i % 100) * 0.001,
      profileScore: 80 + (i % 20),
      latestInspection: { score: 80 + (i % 20), date: '2026-05-01' },
    }))
    localStorage.setItem('scoreScout:lastBrowseRestaurants:v2', JSON.stringify({ restaurants, cachedAt: Date.now() }))
  }, count)
}

async function collectLongTasks(page: Page) {
  await page.addInitScript(() => {
    ;(window as unknown as { __longTasks: number[] }).__longTasks = []
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          ;(window as unknown as { __longTasks: number[] }).__longTasks.push(entry.duration)
        }
      }).observe({ entryTypes: ['longtask'] })
    } catch {
      // longtask not supported in this browser — collectors below just report empty
    }
  })
}

test.describe('initial load', () => {
  test('renders far fewer list rows than the matching population (virtualization)', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const rowCount = await page.locator('.restaurant-row').count()
    // The doc's own target: initial rendered list rows under 50, regardless
    // of how many thousands of restaurants match — this is what virtualizing
    // the list (added this session) is supposed to guarantee.
    expect(rowCount).toBeLessThan(50)
  })

  test('renders far fewer map markers than the full dataset (clustering + viewport limiting)', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const markerCount = await page.evaluate(() =>
      document.querySelectorAll('.map-score-dot, .map-score-pin, .map-cluster-pin').length,
    )
    // Sanity bound, not a literal count — the real number depends on zoom and
    // viewport size. The dataset is ~5,000-6,500 restaurants; anywhere near
    // that many live markers would mean clustering/viewport-limiting broke.
    expect(markerCount).toBeLessThan(1000)
  })
})

test.describe('search responsiveness', () => {
  test('a settled search returns the correct, narrowed result set within a reasonable budget', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()

    const start = Date.now()
    await page.keyboard.type('marianella', { delay: 60 })
    await expect(page.locator('.results-meta')).toContainText('1 places', { timeout: 5_000 })
    const elapsed = Date.now() - start

    // Real baseline: ~300ms debounce + a single-page server search (~0.8s).
    // The doc's "under 100ms" target assumes an in-memory client index, which
    // was deliberately not built (see file header) — this budget instead
    // guards against the search path regressing back toward multi-second
    // territory (e.g. the sequential-pagination bug fixed this session).
    expect(elapsed).toBeLessThan(3_000)
  })

  test('does not show a mismatched, unfiltered result count while a search is loading', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const initialCountText = await page.locator('.results-meta strong').innerText()
    const initialCount = Number(initialCountText.match(/\d+/)?.[0] ?? 0)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()
    await page.keyboard.type('marianella', { delay: 60 })

    // The old count legitimately stays on screen until the 300ms debounce
    // fires — that's not the bug. The regression window is specifically once
    // a fetch for the new query is actually in flight (load-bar active):
    // sample the count throughout that window and require it never sits
    // near the pre-search (unfiltered) population — that was the "4,848
    // places" bug, an unrelated result count shown while the input already
    // held the new query.
    await page.waitForSelector('.load-bar.active', { timeout: 2_000 })
    for (let i = 0; i < 20; i++) {
      const text = await page.locator('.results-meta strong').innerText()
      const count = Number(text.match(/\d+/)?.[0] ?? 0)
      expect(count).toBeLessThan(initialCount * 0.5)
      await page.waitForTimeout(50)
    }

    await expect(page.locator('.results-meta')).toContainText('1 places', { timeout: 5_000 })
  })
})

test.describe('search correctness during background refresh', () => {
  // Direct coverage of the UX-review doc's "gap 5" spec: active query +
  // current filtered results + background refresh + incoming live dataset.

  test('never shows a mismatched unfiltered count when typing starts before the initial load settles', async ({ page }) => {
    // Matches the real report: a returning visitor with cached browse data
    // (~2,000+ restaurants) types a search immediately on page load.
    await seedFreshBrowseCache(page, 2000)
    await page.goto('/')
    // Deliberately do NOT wait for the initial load to settle first — this
    // reproduces typing a search the instant the page appears, before the
    // default browse fetch has resolved. Earlier this only guarded the
    // window after the debounce fired (load-bar active); the actual bug
    // lived *before* that, in the debounce window itself: the input already
    // showed the typed text, but the "hide stale data" check was keyed off
    // the debounced value instead of the raw one, so the old unfiltered
    // count stayed on screen the whole time the debounce was pending.
    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()
    // fill(), not type() with a per-character delay: the whole word has to
    // land in the input near-instantly (as a fast typist or paste would),
    // well inside the 300ms debounce window, so the sampling loop below
    // actually overlaps the window where the debounce is still pending —
    // character-by-character typing with any real delay finishes typing
    // *after* the debounce has already fired, which is exactly how the
    // first version of this test missed the bug entirely.
    await searchInput.fill('starbucks')

    for (let i = 0; i < 40; i++) {
      const text = await page.locator('.results-meta strong').innerText().catch(() => '')
      const count = Number(text.match(/\d+/)?.[0] ?? 0)
      // "starbucks" matches ~45 places in this dataset — a few thousand
      // would mean the unfiltered browse population is showing while the
      // input already reads "starbucks".
      expect(count, `sample ${i}: results-meta read "${text}" while the input already shows "starbucks"`).toBeLessThan(200)
      await page.waitForTimeout(10)
    }

    await expect(page.locator('.results-meta')).toContainText('Live Austin data', { timeout: 10_000 })
  })

  test('keeps the typed query intact while entering a search from the browse view', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()
    await page.keyboard.type('marianella', { delay: 60 })

    // The visible query must never be reset or altered by the background
    // fetch/cache work happening underneath it.
    await page.waitForSelector('.load-bar.active', { timeout: 2_000 })
    for (let i = 0; i < 10; i++) {
      await expect(searchInput).toHaveValue('marianella')
      await page.waitForTimeout(50)
    }
    await expect(page.locator('.results-meta')).toContainText('1 places', { timeout: 5_000 })
    await expect(searchInput).toHaveValue('marianella')
  })

  test('preserves previous correct results while refining an already-active search, rather than dropping to empty', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()
    await page.keyboard.type('starbuck', { delay: 80 })
    // Wait for a full load cycle (active then inactive), not just "doesn't
    // currently say Loading" — that can pass before the debounced fetch has
    // even started, capturing a premature count.
    await page.waitForSelector('.load-bar.active', { timeout: 2_000 })
    await waitForLoadToSettle(page)
    const settledText = await page.locator('.results-meta strong').innerText()
    const settledCount = Number(settledText.match(/\d+/)?.[0] ?? 0)
    expect(settledCount).toBeGreaterThan(0)

    // Refining the query (not starting a fresh search from browse) should
    // keep showing the previous, still-relevant results while the
    // refinement loads — never drop to 0/empty just because a fetch is
    // in flight. Only entering a search *from the unfiltered browse view*
    // clears to empty (tested separately) — refinement-in-place must not.
    await page.keyboard.type('s', { delay: 0 })
    await page.waitForSelector('.load-bar.active', { timeout: 2_000 }).catch(() => {})
    for (let i = 0; i < 10; i++) {
      const text = await page.locator('.results-meta strong').innerText()
      const count = Number(text.match(/\d+/)?.[0] ?? 0)
      expect(count).toBeGreaterThan(0)
      await page.waitForTimeout(40)
    }
  })

  test('settles on the result for the final typed query, not a stale intermediate one', async ({ page }) => {
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    // Fill several distinct queries in quick succession (fill(), not type(),
    // to swap the whole value atomically and sidestep the OS-specific
    // select-all shortcut) — each change's debounce cancels the previous,
    // and useRestaurants aborts any fetch already in flight when a newer one
    // supersedes it. If a stale response ever won the race, the final state
    // would reflect an earlier query instead of "marianella".
    await searchInput.fill('starbucks')
    await page.waitForTimeout(20)
    await searchInput.fill('mexta')
    await page.waitForTimeout(20)
    await searchInput.fill('marianella')

    await expect(searchInput).toHaveValue('marianella')
    await expect(page.locator('.results-meta')).toContainText('1 places', { timeout: 5_000 })
    await expect(page.locator('.restaurant-row').first()).toContainText('Marianella')
  })
})

test.describe('typing responsiveness', () => {
  test('main-thread long tasks during a typing burst stay within budget', async ({ page }) => {
    await collectLongTasks(page)
    await page.goto('/')
    await waitForLoadToSettle(page)
    await page.waitForTimeout(300)

    const searchInput = page.locator('.sidebar input[aria-label="Search restaurants by name or address"]')
    await searchInput.click()
    await page.keyboard.type('starbucks', { delay: 100 })
    await page.waitForTimeout(500)

    const longTasks = await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks)
    const worstTask = longTasks.length ? Math.max(...longTasks) : 0

    // The doc's "no task over 50ms" target isn't met in practice even after
    // decoupling the debounce from the input (measured up to ~300ms during a
    // typing burst). This guards against a much larger regression rather than
    // asserting the ideal — see file header.
    expect(worstTask).toBeLessThan(600)
  })
})
