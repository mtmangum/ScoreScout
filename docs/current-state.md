# ScoreScout — Current State and Agent Handoff

Last updated: 2026-08-20 (America/Chicago), 1.1.0 release

This document is the current operational handoff for ScoreScout. Read it before changing the product, data pipeline, Supabase schema, or Netlify configuration. Update it whenever behavior, infrastructure, or known constraints materially change.

## Product summary

ScoreScout is a map-first explorer for Austin-area food-establishment inspections. It combines:

- The latest official Austin Public Health inspection score.
- A derived, explainable Inspection History Profile based on recent official scores.
- Google Places community ratings when a high-confidence match exists.
- Search, score/place-type filtering, sorting, shareable detail routes, and browser-local favorites.

Do not describe the profile as a food-safety verdict or independently claim that a restaurant is safe, clean, unsafe, or dirty. Inspections are point-in-time observations.

## Production services

> A migration from Netlify to Cloudflare Workers is planned but has not been executed. See [`docs/cloudflare-migration.md`](cloudflare-migration.md) for the scoped architecture, cutover steps, and open questions. Until that migration is completed and this handoff is updated, the Netlify details below remain authoritative.

- Website: <https://www.scorescout.org>
- Netlify site name: `scorescout`
- Netlify site ID: `ef9c25ab-7069-4d35-8e85-7333cf418a3f`
- Supabase project: `scorescout-production`
- Supabase project ref: `luvttiuwntsvdlkpolup`
- Primary branch: `main`
- Repository deployment: pushing `main` triggers the production Netlify deploy.

Netlify CLI and Supabase CLI are installed, authenticated, and linked to this workspace. Prefer their CLIs over their web dashboards when the CLI supports the task.

Never place secret values in source control, Markdown, chat, screenshots, commands that echo them, or logs.

## Repository state at this handoff

- `origin/main` includes canonical duplicate handling, canonical-query optimization, accessibility fixes, the facility-classification/filter release, and (pending push, as of this handoff) the `1.1.0` data-loading rewrite that fixes deep links and removes the arbitrary 1,000-row browse cap — see "Fixed incidents worth knowing about" and "`GET /api/restaurants`" below. `1.1.0` rather than `2.0.0`: a substantial internal rewrite, but nothing in it breaks a public contract — routes, favorites, and the API's external shape from the browser's perspective are all unchanged.
- The Census geocoding backfill has finished; check current match counts before assuming the historical numbers below are still current.
- All five migrations through `202608180003_facility_classification.sql` **have been applied** directly to `scorescout-production` via `supabase db query --linked -f <file>` (not via `supabase db push` — the CLI's migration ledger does not track them as applied since the initial schema was originally run through the SQL editor; `supabase migration list` shows them as `remote: ""` even though the objects exist. Repairing the ledger requires `supabase migration repair`, which the auto-mode classifier blocks as a risky action — ask the user to run it, or keep applying new migrations directly with `db query -f` as this session did).
- The optimized definition currently in the local `202608180002_canonical_restaurant_duplicates.sql` was also applied directly to production after the first live alias-search query exposed a statement timeout. Production search recovered; the optimization avoids broad scans by expressing canonical membership as indexed union branches and looking up alias search terms directly from the rules table.
- A one-off Census geocoding backfill script (not committed) completed the original ~6,494-restaurant backlog. It duplicated `geocode-census-background.mts`'s logic but ran synchronously from the agent's shell because Netlify's `-background` functions return `202` with an empty body immediately. Do not rerun a broad backfill without first checking current unmatched counts.

Before editing, always run:

```bash
git status --short --branch
git diff -- <files you plan to touch>
```

Do not reset, checkout, overwrite, or otherwise discard unrelated working-tree changes.

## Current frontend functionality

### Explorer layout

- Desktop uses a fixed left sidebar and a full-height Leaflet map.
- The sidebar flows directly from the ScoreScout brand header into search, score filtering, results, and the data disclosure footer.
- The earlier introductory marketing block was removed to maximize result-list space.
- Mobile (below 800px) no longer splits the screen 53/47 between map and list. A compact `.mobile-header` keeps the logo, ScoreScout name, Austin context, and theme toggle visible; a persistent `.mobile-toolbar` beneath it provides search and the Map/List segmented toggle. `ExplorePage`'s `mobileView` state is reflected as `data-mobile-view` on `.app-shell`, and only the selected Map or List view is visible (`display:none` on the other), giving each mode the remaining viewport instead of the old fixed 47vh list cap. The full desktop sidebar header remains hidden below 800px because the compact mobile header replaces it.
- Toggling `.map-region` between `display:none` and visible on mobile depends on the `MapResize` `ResizeObserver` (see above) to call `invalidateSize()` when it becomes visible again — verified working (tiles render correctly with no gaps after switching List → Map). If that resize-observer fix is ever removed, this toggle would likely break.
- An accessible crosshair "locate me" button (`LocateButton` in `MapView.tsx`, bottom-right of the map, visible on both desktop and mobile) uses `navigator.geolocation.getCurrentPosition` and `map.flyTo(...)`. The icon pulses while locating and turns red with an unavailable label when geolocation is unsupported or denied.

### Search and filtering

- Search is server-side: `useRestaurants(searchQuery, includeAllFacilities)` debounces (300ms) and re-fetches `/api/restaurants?q=<query>`. As of the data-loading rewrite below, both search and the unscoped browse query return the **complete** matching set (no arbitrary row cap either way), so this is no longer a completeness distinction — search's real job is broadening scope to categories the default browse excludes (see the `and(or(visibility), or(search))` composition in `restaurants.mts`). Score filtering happens client-side over the complete summary set; favorites are composed independently from the current response.
- **Data-loading rewrite (2026-08-20):** `/api/restaurants` no longer returns full `Restaurant` records (address, full inspection history, profile breakdown, community rating) for the browse/search listing. It returns a lightweight `RestaurantSummary` shape (id, route/facility identity + aliases, name, coordinates, `profileScore`, `latestInspection`) for **every** matching restaurant — no page cap — shared by the map and the results list. A restaurant's full record is fetched separately, on demand, only once its card is opened (`GET /api/restaurants?id=<uuid>`, via `useRestaurantDetail`). See "`GET /api/restaurants`" under Server functions below for the three response modes and the Supabase max-rows discovery that made the old 1,000-row limit unfixable by just raising `limit=`.
- The search box has a clear (×) button, shown only when there's text in it.
- The dual range control filters Inspection History Profile scores from 50 through 100.
- Slider handles use a neutral dark brand color; the active track remains score-colored.
- The score-range slider remains inline beneath search so its effect is immediately visible on the map. The default API request shows conservatively classified consumer-facing/uncertain facilities (`facility_category=other`); a secondary “Show all inspected facilities” checkbox inside the existing “About scores & data” disclosure adds identified schools and healthcare institutions without adding another primary control.
- A selected deep-linked restaurant is kept visible even when outside the active filter.
- Direct detail routes add the targeted route/facility (including canonical aliases) to the default category query, preserving shared links to classified institutional facilities without broadening the rest of the list.

### Sorting

The left list supports:

- Newest inspection (default)
- Highest score
- Lowest score
- Name A–Z

Alphabetical name order breaks score/date ties.

### Favorites

- A star is available on every list row (the detail panel's own save button was removed as redundant).
- Favorite IDs and restaurant snapshots persist in browser `localStorage` under `scorescout-favorite-restaurants`. The parser migrates both the original ID-only array format and the pre-2026-08-20 full-`Restaurant`-shaped snapshot format (nested `profile.score`/`inspections[0]`) into the current flat `RestaurantSummary` shape, so existing users' saved favorites survive the data-loading rewrite without needing to re-save anything.
- Favorites do not require an account and do not sync between browsers/devices.
- On load and whenever IDs change, `/api/restaurants?ids=<uuid,...>` refreshes saved snapshots in batches of 50, now returning the lightweight summary shape (full detail is fetched separately only if a favorite's card is opened). The endpoint bypasses category/search constraints for exact validated IDs.
- In the normal results view, every hydrated favorite appears in a fixed saved section that does not move when the regular-result list scrolls. The section is composed independently of search, score range, and facility category — and, since the data-loading rewrite, independently of any row cap at all, since the browse query no longer has one — so a saved restaurant remains there until its star is unchecked. Stored snapshots remain usable if refresh is temporarily unavailable.
- The fixed section is height-capped and becomes independently scrollable when many items are saved.
- The star counter can switch to a saved-only view; that view scrolls normally.
- Saved and unsaved groups preserve the selected sort order internally.

### Theme

- Light/dark toggle (sun/moon icon, top-right of the brand header). `useTheme` persists the choice to `localStorage` (`scorescout-theme`) and defaults to `prefers-color-scheme` when nothing is stored; `document.documentElement.dataset.theme` drives CSS. An inline script in `index.html` sets the attribute before React hydrates, to avoid a flash of the wrong theme on load.
- CSS is token-based (`--ink`, `--muted`, `--paper`, `--cream`, `--line`, `--surface`, `--surface-hover`, `--surface-highlight`, plus `--green`/`--amber`/`--red`) with a `:root[data-theme="dark"]` override block in `src/styles/index.css`. Most of the app follows the tokens automatically; a handful of accent surfaces that were still hardcoded hex (community rating card, pinned-restaurants highlight, score chart band/line/grid colors, the map's floating score legend) needed explicit `:root[data-theme="dark"] .selector {}` overrides — check there before assuming a new colored surface will "just work" in dark mode.
- The map has no dark tile provider; dark mode applies a CSS `filter` (`invert(1) hue-rotate(180deg) ...`) to `.leaflet-tile-pane` instead. This was called out as a known compromise vs. switching to a proper dark tile set (e.g. CARTO dark) — cheaper to ship, but tiles read slightly muddy/desaturated compared to a real dark basemap. Revisit if dark mode gets real usage.
- This was explicitly scoped as a prototype, not a full design pass — don't assume every future colored UI element will automatically theme correctly; check it against `[data-theme="dark"]` when adding one.
- The brand logo (`assets/scorescout-logo.png`) is a transparent PNG with the pin shape and drop-shadow drawn in near-black — it visually disappeared against the dark background. Fixed with a light backdrop chip, but the first attempt used `background: var(--cream)`, which is silently wrong in dark mode: `--cream` is the page-background token and is itself redefined to a *dark* color (`#121512`) under `[data-theme="dark"]`, so it gave zero contrast. The working fix uses a fixed, non-token light color (`#f5f1e8`) that deliberately does not flip with the theme, since the chip's whole job is to stay light regardless — `:root[data-theme="dark"] .brand-mark { background: #f5f1e8; padding: 3px }`. Any other transparent asset with dark-only artwork will have the same problem in dark mode; when patching one, don't reach for a theme token that's meant to flip.
- `public/favicon.png` had the identical problem (same source artwork, transparent background, dark-only pin) — likely invisible in a dark-themed browser tab bar. Regenerated `favicon.png`, `favicon.ico`, and `apple-touch-icon.png` (`public/`) composited onto a solid `#f5f1e8` rounded-square backdrop (script used `sharp` + `png-to-ico`, not committed — regenerate similarly from `src/assets/scorescout-logo.png` if the source art changes). Also fixed a second, unrelated favicon bug while at it: `netlify.toml`'s SPA catch-all rewrite (`/* → /index.html`) was swallowing requests to `/favicon.ico` specifically, since no such file existed — browsers/tools that fall back to that implicit path got back an HTML document (`content-type: text/html`) instead of an icon. Having a real file at `public/favicon.ico` resolves this because Netlify serves an existing static file before falling through to the rewrite.

### Accessibility

- Interactive controls use a consistent `:focus-visible` ring. Search uses `:focus-within` so keyboard focus remains visible even though the input's native outline is removed.
- Amber backgrounds (`--amber`) and amber text (`--amber-text`) are separate tokens. The background token is dark enough for white score text; the text token changes by theme. Verified contrast ratios for the primary pairs are at least 5.29:1.
- `RestaurantDetail` is an accessible non-modal dialog: it is named by the restaurant heading, focuses its close button when opened, closes on Escape, and restores focus to the invoking control when closed. The rest of the page deliberately remains interactive so controls such as the theme toggle continue to work while details are open.

### Map

- Leaflet with React-Leaflet.
- Default center: Austin (`30.2747, -97.7404`), zoom 12.5 (was 12, briefly 15 — see the tuning history below).
- Score markers use green for 90–100, amber for 70–89, and red below 70. Individual pins are 34px (42px selected); cluster bubbles are 33/39/45px by size tier. The JS `size` in `scorePin`/`clusterPin` (`MapView.tsx`) and the CSS fixed px in `.map-score-pin`/`.map-score-pin.selected` (`index.css`) are two separate numbers kept in sync by hand — change both together.
- Selecting a marker opens the detail route/panel and enlarges the marker.
- Desktop selection pans the map to compensate for the right-side detail panel.
- Zoom controls are currently disabled.
- `MapResize` (in `MapView.tsx`) attaches a `ResizeObserver` to the Leaflet container and calls `map.invalidateSize()` on every resize. Leaflet caches its container's pixel size at creation time and never notices later layout changes on its own (sidebar reflow, fonts loading async, breakpoint changes) — without this, tiles could be requested for a stale viewport and only partially load. Verified by comparing Leaflet's own `map.getSize()` against the container's actual `getBoundingClientRect()` after resizing across the mobile breakpoint — stays in sync now.
- Client-side marker clustering (`supercluster`, MIT-licensed, no React/Leaflet peer-dependency coupling) groups nearby restaurants into circular bubbles colored by the worst (lowest) score inside the cluster, using the same green/amber/red bands as individual pins. Bubbles carry **no count number** — a digit on a colored circle reads as a score, not a count; the circular shape (vs. individual pins' teardrop shape) is the only "this is a group" signal. Clusters split into sub-clusters and eventually individual pins as you zoom in or click a cluster (`getClusterExpansionZoom`); implementation in `src/components/MapView.tsx` (`ClusterMarkers`, `useRestaurantClusterIndex`). `clusterRadius`/`clusterMaxZoom` constants control density/threshold. Selecting a restaurant buried in a cluster uses `map.flyTo()` (not `setView`) so a large zoom jump eases smoothly rather than snapping — a plain `setView` felt disorienting for jumps of several zoom levels.
- `clusterRadius` is 100 (raised from an initial 60), tuned against the real production dataset (~1,000 restaurants from `/api/restaurants`), not synthetic test data. At the default zoom (12) against real Austin density, radius 60 produced 233 markers on screen (159 clusters + 74 individual) — visibly cluttered, with some individual pins overlapping without merging. Radius 100 brings that to 140 (109 clusters + 31 individual). Tuning method: fetch real coordinates, run `supercluster` locally in Node across candidate radius values and report marker counts per zoom — much faster than iterating via browser screenshots. See `scratchpad` history if re-tuning; the same approach (not guesswork) should be used again if density complaints resurface, since synthetic/small test data doesn't reveal real-world density problems.
- Default zoom/radius went through several rounds of user-driven iteration, each verified against real production data (fetch real coordinates, run `supercluster` locally in Node, or simulate the actual `.map-region` viewport bounds per zoom via Web Mercator math — not guesswork, not synthetic test data):
  1. `radius: 60` (original) → felt cluttered at the whole-metro default zoom (12): 233 markers, only 7% individual.
  2. `radius: 100`, same zoom 12 → 140 markers, but now *mostly cluster blobs* (13 individual of 89 markers) — user feedback: this broke the "self-evident, pins tied to the list" feel. Verified this wasn't a radius problem: even radius 20 at zoom 12 still leaves 73% of restaurants clustered, because showing ~1,000 real restaurants at once structurally can't read as readable individual pins at *any* radius. The earlier self-evident feel came from low data volume (fixtures/early partial geocoding), not from clustering settings.
  3. Zoom 12 → 15 (same `radius: 100`, same center) → 44% individual markers, but user observed downtown (the default center) is the single densest restaurant area in the city — confirmed empirically (other real neighborhoods hit 50-77% individual at the same zoom) — so zooming in further on *this* center gives diminishing returns; there's a density cliff around zoom 16→17 (57 restaurants → 4).
  4. `radius: 40` at zoom 12.5 → user explicitly prefers more individual pins over a fully decluttered map ("I don't mind if a few pins overlap"): 51% individual markers (272 total) vs. 29% individual (138 total) at radius 100/zoom 12.5.
  5. Settled/current: zoom `12.5`, `radius: 15`. To land here, a temporary live radius slider (`.debug-radius-slider`, since removed) was added to `MapView.tsx` so the user could drag-test values against real production data with zero redeploys, via `netlify dev` on `localhost:8888` (proxies the real Netlify Functions to the linked Supabase project — plain `npm run dev` on 5173 can't reach `/api/restaurants` and falls back to fixture data, useless for density tuning). If radius/zoom tuning is needed again, recreate that slider rather than redeploying repeatedly to test each value — the user explicitly asked to be conservative about pushes/deploys for exploratory work like this.
  If density complaints resurface, re-run the same real-data tuning approach rather than guessing — and consider that the *center point*, not just zoom/radius, materially changes the achievable individual-pin ratio (downtown is the worst case; North Loop/East Austin/Far North all do meaningfully better at the same zoom).
- **Stale as of the 2026-08-20 data-loading rewrite:** all of the tuning above was measured against `/api/restaurants`'s old ~1,000-row default response. The default response now returns the complete `other`-category set (~4,900 rows, up from the arbitrary ~1,000 subset previously loaded), so the map now feeds roughly 5x more points into Supercluster than it did when `radius: 15`/zoom `12.5` were chosen. Individual-pin ratios and perceived density have likely changed; re-verify against real data (same method as above) before assuming the current settings still feel right, rather than trusting the historical numbers in points 1–4.
- Single basemap only — the Map/Satellite/Hybrid toggle was tried and then explicitly removed at the user's request. Don't reintroduce a basemap switcher without asking first.
- Closing the detail panel does **not** recenter the map back to `defaultCenter` — that used to happen and was removed because it was disorienting when zoomed in. `SelectionPan` only reacts to a restaurant becoming selected now; it deliberately no-ops on deselect.
- Non-obvious ordering constraint: `<ClusterMarkers>` must mount before `<SelectionPan>` in the JSX. A large deep-link-driven zoom jump fires Leaflet's `moveend` synchronously inside `setView()`; sibling effects run in JSX order, so if `SelectionPan`'s effect (which calls `setView`) ran first, `ClusterMarkers`'s `moveend` listener wouldn't be subscribed yet and would miss the event, leaving stale clusters on screen. Verified with a production build (dev-mode React StrictMode's double-effect-invoke can mask/alter this race, so always retest ordering changes against `npm run build && vite preview`, not just `npm run dev`).
- Viewport-based *data loading* (fetching only what's in view from the API) is still not implemented — clustering here only reduces rendered markers from whatever `restaurants` array the page already has in memory, which as of the 2026-08-20 rewrite is the complete matching set, not an arbitrary page of it. See known issue #1 below.

### Restaurant details

- Shareable routes are supported by `src/App.tsx`, including the canonical `/:cityCode/:restaurantKey` route and legacy formats.
- The detail panel shows:
  - Restaurant/facility name and address
  - Inspection History Profile
  - Latest official inspection score and date
  - Confidence and available inspection count
  - Google community rating and source link, when available
  - Recent official score chart
  - Deterministic explanation of the profile calculation
  - Link to the official City of Austin source

### Reviewed duplicate facilities

- Austin `facility_id` values remain immutable source identities. Duplicate records are linked, never deleted or rewritten.
- `restaurant_duplicate_rules` maps a reviewed duplicate facility ID to a one-level canonical facility ID. Validation prevents chains, cycles, and using a facility as both a duplicate and a canonical parent.
- The public `restaurant_explorer` view emits only canonical restaurants. It combines inspections across group members, reuses the best available group community rating, and falls back to a member's coordinates when the canonical record has none.
- Alias facility IDs, route numbers, names, and addresses remain searchable. Legacy deep links for a duplicate resolve to the canonical restaurant.
- The import job reads the reviewed rules and calculates the canonical profile from the combined newest-first inspection history. Adding, changing, or deleting a rule also refreshes affected profiles from already-stored inspections.
- Geocoding and Google rating candidate views emit canonical establishments only, preventing duplicate API work.
- The first reviewed rule links former/OOB Titaya facility `2803076` to current facility `178308`. The public route remains the current route (`208`); old route `5550` and both facility IDs remain aliases.
- Do not create rules from name or address alone. Review coordinates, normalized identity, date continuity, and whether the permits could represent genuinely different operations.

### Live-data fallback

- `useRestaurants` requests `/api/restaurants`.
- If live loading fails or returns no rows, the UI retains local fixture data.
- User-facing fallback copy says `Showing sample data` and `Live data unavailable · Sample restaurants shown`; do not reintroduce the developer term “fixture” in user-facing UI.

## Data and backend state

### Official Austin source

Source: <https://data.austintexas.gov/Health-and-Community-Services/Food-Establishment-Inspection-Scores/ecmv-9xxi>

The source contains individual inspections from roughly the latest three years. It represents food establishments, not only consumer-facing restaurants; schools, grocery/prepared-food departments, convenience stores, hospitals, care facilities, and other permitted operations are included.

Last checked on 2026-08-17:

- Official API: 6,518 distinct facilities and 20,964 inspection rows.
- Most recent completed ScoreScout import: 6,511 facilities and 20,911 inspection rows.

The dataset does not contain a reliable establishment-type field. Migration `202608180003_facility_classification.sql` adds conservative name-based classification. Production contains 272 school and 55 healthcare canonical facilities (327 total), leaving 6,183 as `other`, verified after applying the migration on 2026-08-18. The word-boundary healthcare rule deliberately avoids false matches such as “Hospitality.” Grocery stores and other ambiguous facility types remain visible until similarly high-confidence rules or manual review exist.

Classification stores `facility_category`, confidence, method, and a manual-lock flag on `restaurants`. Daily imports apply the shared `rules-v1` classifier; a trigger protects manually locked classifications from subsequent rules-based imports. The API defaults to the classified explorer view while the disclosure checkbox opts into every inspected facility.

### Coordinate coverage history

`netlify/functions/restaurants.mts` requests rows from `restaurant_explorer` with both `latitude` and `longitude` required. (The browse/search query no longer has a hard row limit — see "`GET /api/restaurants`" under Server functions.) The Austin inspection source does not supply coordinates. Coordinates were previously added only when the Google Places enrichment accepted a match, so the public API exposed only successfully Google-matched facilities — 17 rows on the last verification, out of roughly 6,500 imported facilities.

**Fix implemented (chosen direction: free geocoder, Google as optional rating-only enrichment):**

- `netlify/functions/geocode-census-background.mts` (new) geocodes restaurants via the free, keyless US Census Bureau geocoder (`onelineaddress` endpoint, `Public_AR_Current` benchmark) and writes `latitude`/`longitude` directly. No API key, no cost, no documented hard rate limit; the function paces itself with a 120 ms delay between requests as a courtesy. Reads candidates from the new `restaurants_needing_geocode` view.
- `netlify/functions/enrich-google-places-background.mts` no longer writes coordinates and no longer gates on missing coordinates. It now reads candidates from the new `restaurants_needing_rating` view (restaurants with no `community_ratings` row yet) and only upserts a Google Places community rating. When coordinates already exist (from Census), they're passed to `findGooglePlaceMatch` for location-bias scoring.
- New migration: `supabase/migrations/202608172200_geocoding_views.sql` adds `restaurants_needing_geocode` and `restaurants_needing_rating`.

**Current status:** the migration and application code are deployed, and the initial Census backlog has been processed. Recheck live matched/unmatched counts before planning additional geocoding. Google enrichment can run independently and opportunistically for ratings, subject to the existing "ask before materially increasing Google Places usage/cost" rule.

Do not simply remove the coordinate filter and pass null coordinates into `MapView`.

## Server functions

### `GET /api/restaurants`

File: `netlify/functions/restaurants.mts`

Rewritten 2026-08-20 (see `docs/explorer-data-loading-recommendation.md` for the design discussion this implements, with pagination/`total`/`hasMore` machinery deliberately dropped — a complete lightweight response turned out to be simpler and sufficient at this table size). Three response modes, picked by which query params are present:

- **`?id=<uuid>`** — single full-detail lookup (all inspections, profile breakdown, community rating, address). Used only once a restaurant's card is opened (`useRestaurantDetail`), never for the browse/search list.
- **`?ids=<uuid,...>`** — up to 50 validated IDs, batched, returned as the lightweight summary shape (see below). Used to refresh favorite snapshots; bypasses category/search filtering for exact IDs.
- **Otherwise (browse/search)** — every matching restaurant as a lightweight `RestaurantSummary` (id, route/facility identity + aliases, name, coordinates, `profileScore`, `latestInspection` — no address, no full inspection history, no profile breakdown, no community rating). Shared by the map and the results list. Defaults to `facility_category=other`; `includeAll=true` removes that constraint; `q=` broadens across categories via `and(or(visibility), or(search))`; `targetRoute=`/`targetFacility=` keeps one specific hidden-category facility visible for a direct link without broadening the whole list.

Row-count/pagination detail worth knowing before touching this function again:

- Supabase's PostgREST **`max-rows` project setting caps every single response at 1,000 rows, regardless of a larger `limit=` query param.** Discovered when `limit: '10000'` still came back truncated at exactly 1,000. There's no code-level way around this short of raising the setting in the Supabase dashboard (not done — the fix below works regardless of that setting).
- The browse/search mode instead pages through results using the `Range` header (`Range: 0-999`, `1000-1999`, ...), looping until a page comes back shorter than 1,000 rows or a 20,000-row safety ceiling is hit, and concatenates the pages.
- This requires a **fully deterministic sort** across the separate paginated requests, since PostgREST/Postgres doesn't guarantee stable ordering for rows tied on the sort key across separate query executions. `order=name.asc` alone isn't enough — many restaurants share a name — so it's `order=name.asc,id.asc`. Removing the `id.asc` tiebreaker silently reintroduces duplicate/missing rows at page boundaries; caught in browser testing via a React duplicate-key console warning, then codified as a regression test.
- Regression coverage: `netlify/functions/_tests/restaurants.test.ts` mocks `supabaseRequest` with a production-scale (2,500-row), heavily name-tied synthetic dataset and simulates per-call ordering instability when the tiebreaker is missing, so this class of bug is caught by `npm test` without needing a live database connection. Verified it actually fails without the `id.asc` tiebreaker before trusting it.
- Uses `Cache-Control: public, max-age=60, s-maxage=300` on all three modes.

### Austin import

File: `netlify/functions/import-austin.mts`

- Scheduled daily at `0 7 * * *` UTC.
- Fetches the Socrata dataset in 5,000-row pages.
- Upserts restaurants by `facility_id`.
- Applies conservative `rules-v1` facility category/confidence values while respecting manually locked database overrides.
- Inserts inspections idempotently using a derived `source_row_id`.
- Recalculates profiles using algorithm version `v1`.
- Records successful runs in `data_sources`.

### Census geocoding

File: `netlify/functions/geocode-census-background.mts`

- Protected by `Authorization: Bearer <IMPORT_SECRET>`.
- Accepts `limit` (default 100, max 200) and an `after` route-number cursor.
- Selects from the `restaurants_needing_geocode` view (active restaurants with null latitude/longitude).
- Calls the free US Census Bureau geocoder (no API key); writes `latitude`/`longitude` on a match.
- No cost and no known hard rate limit; self-paced with a 120 ms delay between requests.

### Google Places enrichment

File: `netlify/functions/enrich-google-places-background.mts`

- Protected by `Authorization: Bearer <IMPORT_SECRET>`.
- Accepts `limit` from 1 through 100 and an `after` route-number cursor.
- Selects from the `restaurants_needing_rating` view (active restaurants with no `community_ratings` row yet) — no longer gated on missing coordinates.
- Searches Google Places (New), scores name/address/location similarity (using existing coordinates for location bias when available), and accepts only confidence `>= 0.85`.
- Accepted matches upsert a Google Places community rating only; it no longer writes `latitude`/`longitude` (Census geocoding owns coordinates now).
- Rejected/uncertain matches are logged for review.
- On any per-candidate failure (e.g. the API key's rate limit), the loop stops cleanly instead of throwing — `stoppedEarly` and `lastRouteNumber` in the response/logs say exactly how far that invocation got, so the next call resumes with `after=<lastRouteNumber>` instead of re-scanning from the start. (Added 2026-08-23 after an uncaught 429 was silently discarding the rest of a batch — see below.)
- Matching code and tests live in `scripts/lib/googlePlaces.ts` and `scripts/lib/googlePlaces.test.ts`.

**Current status (2026-08-23):** `GOOGLE_PLACES_API_KEY` and `IMPORT_SECRET` are now set in Netlify production and the pipeline is live end-to-end. Deliberately running on Google's free **Maps Demo Key** (no billing account, $0 cost) rather than a paid key, per explicit user choice — the code's field mask (`rating`, `userRatingCount`) would bill as the pricier "Text Search Enterprise" SKU (~$35/1,000 calls beyond a 1,000/month free cap) on a real key; the demo key instead has a small daily cap that just refuses further requests (no charge) once hit, and is documented by Google as not intended for production use. `community_ratings` has 38 rows as of this writing (17 pre-existing from earlier dev-only testing, 21 from production runs on 2026-08-23); ~6,444 of ~6,500 restaurants remain unmatched. Resume cursor: last successfully-processed `route_number` is **468** — trigger `/api/enrich-google-places?limit=<n>&after=468` to continue. Recheck live `community_ratings`/`restaurants_needing_rating` counts before assuming these numbers are current; this will need to be re-triggered roughly daily (no cron currently wired up) until the backlog clears or the user decides to switch to a paid key.

Many plausible matches score around `0.78` (below the `0.85` acceptance threshold); tune matching carefully before scaling. Do not run large enrichment batches or switch to a paid, higher-volume key without explicit user approval.

## Inspection History Profile v1

Implementation: `src/features/restaurants/score.ts`

- Uses up to four newest scores.
- Recency weights: 50%, 30%, 15%, 5%, renormalized for shorter histories.
- Consistency adjustment: negative, capped at -5.
- Trend adjustment: capped to ±3.
- Final score is clamped to the min/max of the (up to four) official scores it was built from, then rounded. Added 2026-12-08: unclamped, a declining history could land below every individual inspection (e.g. 70/74/77/87 → 69.4). `calculateProfile` (TS, used by the nightly import) and `refresh_canonical_restaurant_profile` (SQL, migration `202609300001_clamp_profile_to_official_scores.sql`) must stay in sync.
- Known inconsistency (not fixed): the nightly import computes profiles from the live Austin feed only, which is a rolling ~3-year window, while the database retains older inspections and the SQL refresh reads from the database. A restaurant can therefore show four inspections in its detail panel while its profile used three.
- Labeling: the profile is ScoreScout's own derived number, never an official score. The list row labels it "History" next to "Latest official: N"; the detail panel says it is calculated by ScoreScout; the compliance-tier wording ("Failing Score", etc.) describes Austin's official bands and is driven by the latest official inspection score, not the profile. A "Report an error" link points to GitHub issues (`src/features/restaurants/links.ts`); swap it for a dedicated contact address if one is set up.
- Confidence:
  - 1 inspection: Limited
  - 2: Moderate
  - 3–4: Good
  - 5+: High

## Supabase schema

Migrations:

- `supabase/migrations/202608170001_initial_schema.sql`
- `supabase/migrations/202608172200_geocoding_views.sql`
- `supabase/migrations/202608180001_fix_route_id_truncation.sql` — see "Fixed incidents worth knowing about" above
- `supabase/migrations/202608180002_canonical_restaurant_duplicates.sql` — reviewed canonical grouping and the Titaya seed rule; applied to production 2026-08-18
- `supabase/migrations/202608180003_facility_classification.sql` — applied to production 2026-08-18; category metadata, lock-preserving trigger, conservative backfill, and classified explorer view

Main objects:

- `restaurants`
- `inspections`
- `inspection_profiles`
- `community_ratings`
- `data_sources`
- `set_restaurant_location()` trigger function
- `restaurant_explorer` security-invoker view
- `restaurant_explorer_classified` security-invoker view
- `restaurants_needing_geocode`, `restaurants_needing_rating` security-invoker views
- `restaurant_duplicate_rules`
- `restaurant_canonical_members` security-invoker view
- `refresh_canonical_restaurant_profile(text)` profile refresh function

PostGIS stores restaurant locations as geography points. Public read-only RLS policies exist on the four user-facing tables. Anonymous/authenticated roles receive select access to those tables and the explorer views. Server-side writes use the Supabase secret key.

Security Advisor: the `RLS Disabled in Public` finding on `public.spatial_ref_sys` (shows as 1 error) cannot be fixed or dismissed on this project, and is accepted as-is. It's PostGIS's static SRID reference catalog, owned by the extension, so `alter table ... enable row level security` fails with `must be owner of table spatial_ref_sys` (attempted 2026-09-07 via migration `202609070001`, since removed); `comment on table` for a `@supabase-lint-ignore` marker hits the same ownership wall, and this Supabase build has no UI to dismiss the lint. The table holds only public EPSG coordinate-system definitions (no application or user data) and all app DB access goes through the service key regardless. Do not re-attempt a migration or spend more time on it.

## Environment variables

Required Netlify server variables:

- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`
- `GOOGLE_PLACES_API_KEY`
- `IMPORT_SECRET`

All key/secret values are already managed outside source control. Treat the Google key, Supabase secret key, and import secret as secrets. Public Supabase URL/publishable values may exist locally, but the current browser app uses the Netlify API rather than connecting directly to Supabase.

## Local commands

```bash
npm install
npm run dev
npm run build
npm run lint
npm test
```

Before committing application changes, run at minimum:

```bash
npm run build
npm run lint
npm test
git diff --check
```

The test suite includes scoring, URL resolution (including canonical aliases), Google Places matching, canonical inspection-history grouping, conservative facility classification, and (as of 2026-08-20) `restaurants.mts`'s Range-pagination/ordering logic against a synthetic production-scale dataset (`netlify/functions/_tests/restaurants.test.ts`).

## Fixed incidents worth knowing about

- **1.1.0 deploy failed silently to the user, production kept serving pre-fix code for ~50 minutes (fixed 2026-08-20).** After pushing the 1.1.0 data-loading rewrite, the user reported still seeing the old "999 places" symptom. `curl` with a cache-busting query param still returned the old response shape, ruling out CDN staleness — `netlify api getDeploy` showed the triggered deploy had `state: "error"`, `error_message: "Incorrect function names. Name should consist of only alphanumeric characters, hyphen & underscores"`. Cause: the new regression test was added directly at `netlify/functions/restaurants.test.ts` — Netlify auto-discovers **every** file under `[functions] directory` (`netlify.toml`) as a deployable function candidate, and a dot in the filename fails that naming check, which fails the whole build. `git push` succeeding and `netlify api listSiteDeploys` are not proof a deploy succeeded — check `state` explicitly. Fixed by moving the test to `netlify/functions/_tests/restaurants.test.ts`: Netlify's bundler already skips underscore-prefixed paths (proven by the existing `_shared/` helper directory working today), confirmed locally before repushing via `netlify functions:list`, which only lists what will actually deploy. **Lesson: any new file added under `netlify/functions/` — not just `.mts` handlers — is a function-deploy candidate unless it's under an underscore-prefixed path; run `netlify functions:list` after adding one, and verify `netlify api getDeploy`'s `state` (not just that the push/build command exited 0) before trusting that a push actually shipped.**
- **Deep links silently failing to open a card, root-caused to two independent bugs (fixed 2026-08-20).** Reported as "iOS Safari/Chrome deep links don't open the card." First bug: `src/api/restaurants.ts` gated the query string on `URLSearchParams.prototype.size`, a getter WebKit didn't ship until Safari 17 — on older iOS Safari, and on Chrome-on-iOS (which is required to use WebKit regardless of its Chrome branding), it silently evaluated to `undefined` and dropped the entire query string, including the param identifying which restaurant to show. Fixed by using `.toString()` instead. Second, larger bug, found by testing the fix against production data instead of trusting the client-side fix alone: even with the param arriving correctly, the target restaurant frequently still didn't appear, on **any** platform — the browse query's `or(...)` combined the target with a broad visibility filter (`facility_category=other`, matching most of the table) capped at an unordered `limit=1000`, so the specific requested row had no guarantee of surviving the truncation. This second bug is what led to the full data-loading rewrite described in "`GET /api/restaurants`" above, which fixes it structurally (no more row cap) rather than patching around it. **Lesson: verify a client-side fix against the real backend response, not just against the client-side symptom** — the `.size` fix alone would have shipped looking correct in a quick manual check while the underlying completeness bug remained live for most restaurants.
- **`route_id` truncation → wrong restaurant on click/deep-link (fixed 2026-08-18).** `restaurant_explorer` derived `route_id` via `lpad(route_number::text, 2, '0')`. Postgres's `lpad` *truncates* (from the right) when the input is longer than the target width, not just pads short ones. With route_number now in the thousands, every route_number sharing a leading two-digit prefix (e.g. 180, 181, ..., 189, 1800-1899) collapsed onto the same `route_id`, so clicking a restaurant in the list or opening a deep link frequently opened a different, wrong restaurant. Verified against production: 8/8 sampled list clicks opened the wrong card before the fix. Fixed in `supabase/migrations/202608180001_fix_route_id_truncation.sql` by dropping the padding entirely (`route_number::text`, already unique, no truncation risk at any size) — verified 0 duplicate `route_id` values afterward and 0/8 mismatches on re-test. **Lesson: any lpad/rpad/substring-style formatting applied to an identifier must be re-checked against realistic scale, not just the original small fixture set** — this one was fine at 5 restaurants and silently broke at ~6,500. If similar cosmetic formatting shows up elsewhere (zip codes, ids, slugs), check whether it can truncate, not just whether it looks right today.
- CDN caching gotcha encountered while verifying the above: `/api/restaurants` has `s-maxage=300`, and different Netlify edge POPs cache independently — after applying the SQL fix, some requests (e.g. `curl` from one network path) saw the fresh response immediately while others (a headless-browser test) kept serving a stale, pre-fix response for several more minutes until that edge's own TTL expired. When verifying a backend fix against `scorescout.org`, check the response's `Age` header before concluding a fix didn't work — a high `Age` means you're looking at a cached pre-fix response, not a live bug.

## Known UX and technical issues

Highest priority:

1. Marker clustering is implemented (see Map section above) and solves rendering thousands of markers at once. As of the 2026-08-20 data-loading rewrite, `/api/restaurants` returns the complete matching set rather than an arbitrary 1,000-row page, so the map now has full coverage. Viewport-based *data loading* (fetching only what's currently visible) is still not implemented — the client loads every matching lightweight summary up front regardless of viewport, which is fine at the current ~6,500-row table size (see `docs/explorer-data-loading-recommendation.md`'s "Why not viewport loading yet?") but would need revisiting if the dataset grows substantially past that.
2. Conservative classification covers high-confidence school and healthcare names. Grocery stores, convenience stores, and other ambiguous establishment types remain `other`; expand only with audited, low-false-positive rules or manual review.
3. Favorites are browser-local only; account-backed synchronization would require authentication and a user-favorites table.
4. The README and older implementation handoff contain some early-stack recommendations that no longer reflect the deployed Netlify/Supabase implementation; use this document as the current source of truth.

## Recent product decisions

- Prefer Netlify CLI and Supabase CLI over their dashboards.
- Keep the sidebar focused on utility; the redundant intro/marketing block was removed.
- Use plain-language `sample data`, never user-facing `fixture preview`.
- Slider handles are neutral; score meaning stays on the active track and score elements.
- Favorites should remain visible while regular results scroll.
- Google Places matching must favor avoiding false matches over maximizing coverage.
- Ask before materially increasing Google Places usage/cost.
- Coordinate coverage comes from a free Census Bureau geocoder, not Google; Google Places is optional rating-only enrichment decoupled from map/list coverage.
- Cluster bubbles are colored by worst-score-in-cluster (not a neutral count badge or averaged score) — deliberate choice for a health-inspection app to surface risk rather than hide it inside an average.
- Keep the map to a single basemap; the satellite/hybrid toggle was removed at the user's request.
- The map should not recenter itself when the user closes the detail panel.

## Recent commits

```text
7f0a814 Fix wrong-restaurant clicks, remove cluster count labels, ease big zooms
f621203 Add score-aware marker clustering to the map
b7c5c39 Remove save button from the restaurant detail panel
7e1babb Decouple coordinate coverage from Google Places, add Census geocoding
645f725 Add hybrid basemap mode, update handoff doc
ed44dcc Ignore local agent notes (AGENTS.md, PROJECT_STATE.md)
e1e99c3 Add satellite basemap toggle to the map
e546366 Keep saved restaurants visible while scrolling
84bbe3b Pin saved restaurants to top
ff5361b Add saved restaurant favorites
ffddce9 Add restaurant list sorting
6c65251 Use neutral score range handles
```

## Agent handoff checklist

When continuing work:

1. Read this document and `README.md`.
2. Inspect `git status` and preserve other agents’/the user’s edits.
3. Recheck live counts instead of assuming the last recorded values are current.
4. Never reveal or log secret values.
5. Use CLI workflows by default.
6. Test changes proportionally; run build, lint, and tests before commit/push.
7. Update this document when current behavior or operational state changes.
