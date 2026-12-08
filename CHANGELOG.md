# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Fixed

- The compliance-tier toggle in the detail panel wrapped and centered awkwardly after the "Latest inspection:" prefix was added. The label is now "Latest: …" and left-aligned.

## [1.3.0] - 2026-12-08

### Changed

- The Inspection History Profile is now clamped to the lowest and highest official score it is built from. Previously a declining history could produce a profile below every individual inspection (e.g. recent scores 70, 74, 77 → 69), which also pushed the restaurant into the red "Below 70" band when its latest official score was 70. Applies to the nightly import (takes effect at the next run) and, via migration `202609300001`, the SQL profile refresh.
- Clarified that the profile is derived, not official: the list row now reads "History" (was "Overall") beside "Latest official: N"; the detail panel and footer say the score is calculated by ScoreScout; the compliance-tier label ("Marginal Compliance", "Failing Score", ...) now reflects the latest official inspection instead of the derived profile score.

### Added

- "Report an error" links in the detail panel and the "About scores & data" footer (GitHub issues).
- `public/robots.txt` disallowing `/api/`. Previously `/robots.txt` fell through to the SPA and returned HTML with a 200.

### Fixed

- Env-file scanner probes beyond the exact `/.env` path (`/.env.staging`, `/.env.backup`, `/backend/.env`, `/src/.env.local`, etc.), plus `/.git/*` and `/.aws/*`, now return 404 in `netlify.toml` instead of falling through to the SPA rewrite and being served `index.html` with a 200. They were showing up as "pageviews" in Netlify analytics.


## [1.2.1] - 2026-09-07

### Changed

- Cut Supabase egress on the browse/search endpoint. `/api/restaurants` was fetching `select=*` from `restaurant_explorer_classified` for every one of ~4,850 rows on each uncached load, then discarding ~80% of each row (inspection-history jsonb, community ratings, address, profile breakdown, the filter-only `search_text` column) before responding — the browse list and map only ever use the lightweight summary shape. It now selects just those summary columns, deriving the latest inspection from the view's dedicated `latest_official_score` / `latest_inspection_date` instead of the fat `inspections` array. Measured against production: ~1.27 MB → ~0.35 MB per 1,000-row page (−72%), ~6.2 MB → ~1.7 MB per full browse. The client-facing response is byte-for-byte unchanged; on-demand detail fetches still return the full record.
- `/api/restaurants` browse/search responses now carry `Netlify-CDN-Cache-Control: public, durable, s-maxage=3600, stale-while-revalidate=86400` (up from a 5-minute `s-maxage`). Austin data is re-imported at most once a day, so the edge can serve it far longer; `durable` keeps one shared copy across all edge nodes, so a cache miss — the only request that reaches Supabase — happens roughly once an hour per query variant instead of on every cold client. Browser `Cache-Control` stays at `max-age=60`.

### Fixed

- Vulnerability-scanner probe paths (`/wp-admin/*`, `/wp-login.php`, `/xmlrpc.php`, `/.env`, etc.) now return 404 in `netlify.toml` instead of being caught by the SPA `/*` rewrite and served `index.html` with a 200. Bot traffic for these paths was showing up as the site's most-viewed "page" in Netlify analytics and counting against bandwidth. This is not a WordPress site; nothing was ever exposed.
- Requests geolocating to CN, IN, or RU are now served a static 451 page (`public/geo-blocked.html`) via a country-conditional Netlify redirect, ahead of the SPA rewrite. These regions had no legitimate audience for an Austin-only site and accounted for most of the scanner noise in the logs. GeoIP is resolved at Netlify's edge (no function cost) and is VPN-evadable, so this reduces traffic volume rather than acting as a security control.
- Enabled Row-Level Security on `data_sources` (Supabase flagged it as publicly readable/writable — it was missed when RLS was enabled on the other tables in the initial schema). It's a service-role-only import log with no anon/authenticated access, so no policies were needed and nothing client-facing changes.

## [1.2.0] - 2026-08-23

### Added

- Added an automated scan for restaurants sharing an exact normalized name and address (`scripts/find-name-address-duplicates.ts`), and flagged the 28 confirmed matches it found in production as canonical/duplicate pairs (e.g. the two Paris Baguette facility IDs at the same address) — previously every `restaurant_duplicate_rules` entry was found and entered by hand, one at a time.
- The sidebar list now only shows restaurants within the map's current viewport, staying in sync as the map is panned or zoomed, instead of always listing the full (up to ~4871-row) matching population regardless of what's actually visible. A search bypasses this scoping entirely so a match off-screen never silently disappears, and favorites/the open detail panel's restaurant are likewise always kept. The results count reads "N places in view" when the list is viewport-scoped.
- Added a "Reset" button next to the map's locate control that flies back to the default Austin view; it only appears once the map has actually been panned or zoomed away from that default.
- Added a slim top-of-page loading bar, driven by the same loading state already used for the "Loading Austin data…" label, so an in-progress data fetch (initial load, or after clearing a search) reads as "still working" instead of looking hung.
- Added compliance-tier context (e.g. "Excellent Compliance", "Marginal Compliance") to the restaurant detail panel's score hero, based on Austin's official 90/80/70 inspection score bands. The tier label sits under the score; clicking it expands a one-line explanation of what that tier means. Each tier gets its own dot color following a red → orange → yellow → green severity gradient, distinct from the plain 3-color scale used elsewhere.
- The sidebar list is now virtualized (`@tanstack/react-virtual`): only the rows within the visible scroll area exist in the DOM, instead of every matching restaurant (up to ~2,073+ in a typical view). Cuts the page's rendered DOM/button count by roughly two orders of magnitude at full result counts, with no change in scrolling, selection, or favoriting behavior.
- Hovering or keyboard-focusing a result row now highlights its marker on the map (a soft focus-ring glow), so the list and map read as linked views of the same data. Only applies when that restaurant currently has its own visible marker — one folded into a cluster bubble has nothing to highlight.

### Changed

- Split the single muddy-brown "medium" (70-89) score color, used across score badges, map pins, list rows, the legend, and the score history chart, into two distinct bands matching the compliance-tier breakdown: 80-89 gold, 70-79 orange. The below-70 red was also made more vivid. All four bands are now consistent between light and dark themes.
- Reduced map visual clutter at the default city-wide zoom: unselected restaurants now show as a small plain dot instead of a full numbered pin (each is still its own individually clickable marker — no clustering behavior changed), switching back to a numbered pin once zoomed in far enough that there's real room for it. Cluster bubbles were also shrunk considerably (down from 33-45px to 18-30px depending on count) to match.
- Clarified list-row labels per an external UX review: "Official 98" → "Latest: 98", "98 profile" → "98 Overall". The score-range filter's default state now reads "All" instead of "Any".

### Fixed

- Stripped leading permit-record prefixes (`OOB - `, `PF - `, `BC - `) from facility names in the list, favorite button label, and detail modal. These come straight from Austin's source feed and misleadingly read as status codes (e.g. "OOB" as "out of business") even for open, trading restaurants. Matching, search, sorting, and URL slugs still use the raw name.
- Fixed noticeable input lag when typing in the search box: the restaurant list and map weren't memoized, so every keystroke re-rendered thousands of list rows and rebuilt the map's marker clustering even though the underlying data hadn't changed yet (the search query is debounced before it triggers a real fetch).
- Fixed the map briefly showing six hardcoded sample restaurants (fake Austin listings) on every page load before the real data arrived. It now shows nothing on a first-ever visit, or the last successfully loaded restaurants (cached in the browser) on any later visit, until the live fetch replaces them.
- Fixed remaining search-box typing lag: the fetch debounce lived inside the data-fetching hook, tied to the raw per-keystroke value, so each character still re-ran its timer/abort-controller setup before the debounce even applied. The debounce now lives on the search value itself (`useDebouncedValue`), so a keystroke never waits on that bookkeeping — measured main-thread blocking time during a typing burst dropped by more than half.
- Fixed clearing the search box sitting on the old, smaller result set for several seconds before the map's pins caught up. The cached browse list is now restored immediately on returning to the default view, and skipped entirely (no re-fetch at all) when it's still recent — Austin's data only changes once a day, so there's no need to revalidate more often than every 15 minutes while the app is open.
- Fixed the default restaurant list (no search) taking 5.5-5.8 seconds to load: `/api/restaurants` fetched its ~4,850 rows across 5+ paginated requests awaited one at a time. Those pages are now fetched in parallel, cutting it to a consistent ~2.5-2.8 seconds, with a search or specific-restaurant request (which needs only one page) unaffected.
- Fixed the map/list briefly showing an unrelated, unfiltered result set (e.g. all ~4,850 restaurants) while a new search was still loading, mismatched against the query already typed. Entering a search from the default browse view now shows nothing until that search's own results arrive; refining an already-active search keeps showing its previous (still relevant) results while the refinement loads, instead of flashing to the wrong data either way.
- Fixed a remaining case of the above: typing a search fast enough (or right as the page loads, before the debounced fetch even starts) could still show the old unfiltered count for the entire 300ms debounce window, since that check was keyed off the debounced value instead of what's actually typed. It now reacts to the input instantly, matching what's on screen to what's in the search box at every point in the transition.
- Fixed a fetch failure (e.g. a cold connection after the site sat idle for a while) replacing a returning visitor's real, cached restaurant data with obviously-fake sample listings. It now falls back to the last known-good cached data first, even if stale, and only falls back to sample data when there's truly nothing else to show.
- Identified (but not yet fixed) a real contributor to slow production response times: every Netlify function runs in Ohio (`cmh`, the platform default) while the database runs in Montreal (`ca-central-1`) — a cross-region round trip on every one of the several parallel Supabase queries a single page load makes. Pinning functions to the matching `yul` region was attempted and reverted: the current Netlify plan rejects `region` configuration outright ("Your plan does not support configuring function regions"), and that rejection blocks every deploy after it, not just the misconfigured function — it silently stalled production on an older commit for about 90 minutes until caught.
- Fixed selecting a restaurant via its map marker not scrolling the (now virtualized) sidebar list to reveal the matching row — the row would stay off-screen even though the marker, and the detail panel, correctly updated. Selecting a row directly in the list is unaffected (no unwanted re-scroll).
- Added `aria-current` to the selected result row's button, alongside its existing visual highlight, so assistive technology can identify which result corresponds to the open detail panel and highlighted marker.
- Fixed the viewport-scoped list going permanently empty on mobile after switching from the Map tab to the List tab (and, more generally, on any device where the map container is measured before its layout has settled). Hiding the map via `display:none` collapses Leaflet's reported bounds to a degenerate rectangle; that bad reading is now dropped at the source instead of overwriting the last known-good viewport, so the list keeps showing whatever it last correctly had in view.
- Fixed the detail panel's "How this was calculated" explanation text rendering nearly illegible in dark mode: it used a hardcoded light-mode gray instead of a theme-aware color.
- Fixed the map's Reset and locate buttons rendering behind the detail panel (both sit at the same bottom-right corner) whenever a restaurant card was open. They're now hidden while the panel is open instead of sitting invisibly underneath it.
- Fixed the map's Reset and locate buttons visually overlapping Leaflet's attribution strip on mobile and tablet-portrait widths; their bottom offset wasn't large enough to clear it at that breakpoint's tighter spacing. The score legend's bottom offset was raised to match, keeping it aligned with the buttons.
- Enabled the previously-built Google Places rating enrichment in production (a free "demo" API key, so runs stay within its no-cost daily cap for now). Fixed the background job throwing away the rest of an in-progress batch the instant it hit that daily cap — it now stops cleanly and reports exactly how far it got, so the next run resumes right after instead of re-scanning from the start.
- Fixed the restaurant list and map occasionally falling back to obviously-fake sample data on a first-ever visit (no cache yet to fall back to instead), and restaurant cards occasionally getting stuck forever on "Loading details…" — both traced to a single flaky Supabase request failing outright with no retry, more likely under the app's existing cross-region latency (see below) and made visibly worse while this session was separately running Google Places enrichment traffic against the same database. `/api/restaurants` now retries a failed request up to twice before giving up, and a restaurant card whose details still fail to load now shows "Couldn't load details" with a Retry button instead of hanging indefinitely.
- Fixed the map's score legend and Reset/locate buttons rendering below the visible fold on iPad Safari whenever more than one browser tab was open. The page's full-height layout used a static `100vh`, which iOS Safari calculates against the *largest* possible viewport rather than the current one — with a second tab open, Safari's tab bar shrinks the actual visible area without shrinking `100vh` to match, pushing anything pinned to the bottom out of view. Switched to `100dvh` (falls back to `100vh` on browsers that don't support it), which tracks the real visible viewport as browser chrome appears or disappears.

## [1.1.0] - 2026-08-20

### Added

- Added reviewed duplicate-facility rules that retain Austin source identities while presenting linked records as one canonical establishment.
- Seeded the former and current Titaya's Thai Cuisine facility IDs as the first reviewed canonical group.
- Added canonical-aware inspection profile calculation, community-rating reuse, alias search, and legacy deep-link resolution.
- Added conservative school/healthcare classification with confidence metadata, protected manual overrides, and import-time refresh.
- Added a secondary “Show all inspected facilities” checkbox inside the existing “About scores & data” disclosure.

### Changed

- Default explorer requests now omit high-confidence school and healthcare facilities while preserving them through the opt-in filter and direct links.
- Replaced the arbitrary 1,000-row browse cap with a complete, lightweight summary listing (paginated server-side via Supabase's Range headers past its 1,000-row max-rows setting) shared by the map and results list, plus a separate on-demand fetch for a restaurant's full record (inspection history, profile breakdown, community rating) once its card is opened. The map now shows every matching restaurant instead of an arbitrary subset, and list sorting/filtering operate over the full matching population.
- Added a stable `id` tiebreaker to the browse query's sort order — needed once results were paginated across multiple requests, since rows tied on name alone aren't guaranteed the same order across separate query executions and could otherwise be duplicated or skipped at a page boundary. Added a regression test (`netlify/functions/_tests/restaurants.test.ts`) that simulates a production-scale, heavily-tied dataset to catch this class of bug without a live database connection.

### Fixed

- Fixed direct restaurant links failing to open their detail card: the API param used to fetch a specific restaurant was silently dropped on older WebKit browsers (iOS Safari pre-17, Chrome on iOS), and — independent of that — the browse query's unordered 1,000-row cap could truncate the result before the requested restaurant was reached even when the param arrived correctly. The row-cap side is now fixed structurally rather than worked around, by the summary-listing change above.
- Kept saved restaurants permanently pinned until explicitly unchecked, independent of search, score filters, facility categories, or the API's browse page; existing ID-only favorites migrate to locally cached, API-refreshed snapshots, and (as of this release) favorites saved by an older build in the previous full-record format migrate transparently to the new lightweight format too.
- Optimized canonical duplicate membership and alias search queries to avoid production statement timeouts, and made the duplicate-rule trigger safely idempotent.
- Improved amber contrast by separating amber backgrounds from theme-aware amber text colors.
- Added consistent keyboard focus indicators, including a visible focus treatment around search.
- Made the restaurant detail panel an accessible non-modal dialog with initial focus, Escape-to-close behavior, and focus restoration while keeping page controls available.

## [1.0.0] - 2026-08-18

### Added

- Initial Vite + React + TypeScript project scaffold.
- Map explore page (`MapView`, `RestaurantList`, `RestaurantDetail`, `ScoreBadge`).
- Inspection History Profile scoring logic (`features/restaurants/score.ts`) with unit tests.
- Implementation handoff document describing product scope, scoring contract, and data model.
- README, changelog, and an agent handoff doc (`docs/current-state.md`) covering current product/infra state, known issues, and operational guardrails.
- Shareable restaurant links via `react-router-dom`, with support for `/:cityCode/:restaurantKey`, `/r/:restaurantKey`, and `/restaurants/:facilityId` URL formats.
- Collapsible "About scores & data" disclosure in the sidebar footer.
- Live data: restaurants, inspections, and community ratings served from Supabase via `/api/restaurants`, backed by a daily Austin inspection import job (`netlify/functions/import-austin.mts`). The app falls back to local sample data if the live API is unavailable.
- Free, keyless Census Bureau geocoding pipeline for restaurant coordinates, decoupled from Google Places — Google Places now only supplies optional community ratings and no longer gates map/list coverage.
- Restaurant list sorting: highest/lowest score, newest inspection, name A–Z.
- Save/favorite restaurants (star toggle on each row and, previously, in the detail panel), persisted in the browser. Favorites stay pinned to the top of the list while scrolling, with a saved-only view.
- Score-aware marker clustering on the map (`supercluster`): nearby restaurants group into bubbles colored by the worst score in the group, splitting into sub-clusters and individual pins as you zoom in or click a cluster.
- Server-side search: the search box now queries the full restaurant dataset via the API's `q` parameter instead of only whatever single page of results was already loaded client-side.
- Clear (×) button in the search box, shown once you've typed something.
- Light/dark theme toggle (sidebar header), following system preference by default and persisting your choice.
- Mobile: a compact branded header plus a Map/List toggle switches between full-height map and full-height list views instead of the old fixed 53/47 split, with a persistent search field pinned above both.
- An accessible "locate me" button on the map centers and zooms to your current location on desktop and mobile, with locating and unavailable states.

### Changed

- Removed the map's satellite/hybrid basemap toggle — back to a single default street map.
- Closing a restaurant's detail panel no longer recenters the map; it stays where you left it.
- Selecting a restaurant buried inside a map cluster now eases the camera in smoothly instead of snapping straight to the target zoom.
- Removed the "Save restaurant" button from the detail panel — the list row's star already covers favoriting.
- Tightened the sidebar introduction copy, then removed it to maximize result-list space.
- Shrunk map pins and cluster bubbles so they take up less of the map.
- Restaurant list now defaults to newest inspection first (was highest score first).
- Retuned map clustering (radius and default zoom, both verified against real production data) so most of the default view reads as individual, readable score pins rather than cluster bubbles, while still showing a real chunk of the city.
- Replaced the map location glyph with a clearer crosshair icon and polished hover, focus, loading, and error feedback.

### Fixed

- Restaurant list clicks and deep links could open the wrong restaurant: the Supabase view derived each restaurant's route id by zero-padding to 2 digits, which silently truncates (rather than just pads) any 3+ digit id — collapsing hundreds of restaurants sharing a leading two-digit prefix onto the same id once the dataset grew past ~100 restaurants. Fixed at the data layer; the URL-matching logic was also extracted into a standalone, unit-tested function (`resolveSelectedRestaurant`).
- Deep-link restaurant matching could resolve to the wrong restaurant when one facility ID was a suffix of another, and was case-sensitive against facility IDs embedded in a URL slug.
- A restaurant opened via deep link outside the current score filter now appears in the sidebar list and results count, not just the map.
- A search query itself could still silently truncate results at very high match counts, since search re-used the same 1,000-row limit as the unscoped browse query; search now gets its own, much higher cap.
- Map tiles could partially load: Leaflet never noticed the map container resizing (sidebar reflow, fonts loading, breakpoint changes) and kept rendering against a stale viewport size. Now watched with a `ResizeObserver` that calls `invalidateSize()`.
- The dark mode theme toggle's sun/moon icon was slightly off-center in its circle button.
- The brand logo (a transparent PNG with dark artwork) visually disappeared against the dark mode background; given a light backdrop chip in dark mode.
- The favicon had the same invisible-in-dark-tab-bar problem as the logo, plus `/favicon.ico` was silently returning the app's HTML instead of an icon (caught by the SPA rewrite, since no file actually existed at that path). Regenerated `favicon.ico`/`favicon.png`/`apple-touch-icon.png` with a solid backdrop so they're visible in any browser theme.
