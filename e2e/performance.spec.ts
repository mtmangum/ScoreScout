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
