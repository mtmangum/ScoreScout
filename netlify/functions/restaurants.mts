import { supabaseRequest } from './_shared/supabase.mts'

interface ExplorerRow {
  id: string
  facility_id: string
  city_code: string
  route_id: string
  route_aliases?: string[]
  facility_aliases?: string[]
  facility_category: 'school' | 'healthcare' | 'other'
  name: string
  address: string
  latitude: number
  longitude: number
  profile_score: number
  confidence: 'Limited' | 'Moderate' | 'Good' | 'High'
  weighted_history_score: number
  consistency_adjustment: number
  trend_adjustment: number
  latest_official_score: number
  latest_inspection_date: string
  inspections: Array<{ id: string; date: string; score: number; processDescription: string }>
  community_source?: 'Google Places'
  source_business_id?: string
  community_rating?: number
  community_review_count?: number
  community_source_url?: string
  community_matched_at?: string
  community_refreshed_at?: string
  community_match_confidence?: number
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Cross-region latency (this function runs in Ohio, Supabase runs in Montreal
// — see CHANGELOG) leaves little margin: a single slow/dropped request used to
// fail the whole endpoint, including every parallel page of a browse request.
// A couple of quick retries absorb a transient blip without meaningfully
// slowing down the common case where nothing actually failed.
async function withRetry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 150) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (attempt === attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
    }
  }
  throw new Error('unreachable')
}

function toDetail(row: ExplorerRow) {
  return {
    id: row.id,
    facilityId: row.facility_id,
    cityCode: row.city_code,
    routeId: row.route_id,
    routeAliases: row.route_aliases ?? [],
    facilityAliases: row.facility_aliases ?? [],
    facilityCategory: row.facility_category,
    name: row.name,
    address: row.address,
    latitude: row.latitude,
    longitude: row.longitude,
    profile: {
      score: Number(row.profile_score), confidence: row.confidence,
      weightedHistoryScore: Number(row.weighted_history_score),
      consistencyAdjustment: Number(row.consistency_adjustment), trendAdjustment: Number(row.trend_adjustment),
    },
    inspections: row.inspections.map((inspection) => ({ ...inspection, score: Number(inspection.score) })),
    communityRating: row.community_source ? {
      source: row.community_source, sourceBusinessId: row.source_business_id,
      rating: Number(row.community_rating), reviewCount: Number(row.community_review_count),
      sourceUrl: row.community_source_url, matchedAt: row.community_matched_at,
      refreshedAt: row.community_refreshed_at, matchConfidence: Number(row.community_match_confidence),
    } : undefined,
  }
}

function toSummary(row: ExplorerRow) {
  return {
    id: row.id,
    facilityId: row.facility_id,
    cityCode: row.city_code,
    routeId: row.route_id,
    routeAliases: row.route_aliases ?? [],
    facilityAliases: row.facility_aliases ?? [],
    facilityCategory: row.facility_category,
    name: row.name,
    latitude: row.latitude,
    longitude: row.longitude,
    profileScore: Number(row.profile_score),
    latestInspection: { score: Number(row.latest_official_score), date: row.latest_inspection_date },
  }
}

export default async (request: Request) => {
  try {
    const requestUrl = new URL(request.url)
    const detailId = requestUrl.searchParams.get('id')
    const requestedIds = (requestUrl.searchParams.get('ids') ?? '')
      .split(',')
      .filter((id) => uuidPattern.test(id))
      .slice(0, 50)

    // A single restaurant's full record (inspection history, profile breakdown,
    // community rating) — fetched on demand once a specific restaurant is
    // selected, rather than carried by every row in the browse/search list.
    if (detailId && uuidPattern.test(detailId)) {
      const query = new URLSearchParams({ select: '*', id: `eq.${detailId}`, limit: '1' })
      const response = await withRetry(() => supabaseRequest(`restaurant_explorer_classified?${query}`))
      const rows = await response.json() as ExplorerRow[]
      return Response.json({ restaurants: rows.map(toDetail), source: 'live' }, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } })
    }

    // Favorite hydration: known IDs, refreshed as lightweight summaries — full
    // detail is fetched separately only when a favorite's card is opened.
    if (requestedIds.length > 0) {
      const query = new URLSearchParams({ select: '*', id: `in.(${requestedIds.join(',')})`, limit: String(requestedIds.length) })
      const response = await withRetry(() => supabaseRequest(`restaurant_explorer_classified?${query}`))
      const rows = await response.json() as ExplorerRow[]
      return Response.json({ restaurants: rows.map(toSummary), source: 'live' }, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } })
    }

    // Browse/search list: every matching restaurant as a lightweight summary, so
    // the map has complete coverage and list sorting/filtering see the whole
    // matching population — not an arbitrary page of it. ~6,500 rows today.
    // The Supabase project's PostgREST max-rows setting caps any single
    // response at 1,000 regardless of a larger `limit`, so pull the full
    // result across Range-paginated requests instead, up to a generous
    // safety ceiling against a runaway query.
    const search = requestUrl.searchParams.get('q')?.trim()
    const includeAllFacilities = requestUrl.searchParams.get('includeAll') === 'true'
    const targetRoute = requestUrl.searchParams.get('targetRoute')?.match(/^\d+$/)?.[0]
    const targetFacility = requestUrl.searchParams.get('targetFacility')?.match(/^\d+$/)?.[0]
    // `id` breaks ties on name so multi-page Range requests below see a strict
    // total order — without it, rows sharing a name aren't guaranteed a stable
    // order across separate query executions and can be duplicated or skipped
    // at a page boundary.
    // Only the columns toSummary actually returns — the browse list and map
    // never touch inspection history, community ratings, addresses or the
    // profile breakdown (those load with the on-demand detail fetch). Pulling
    // `select=*` for every one of ~6,500 rows on each uncached load was the
    // dominant driver of Supabase egress; the fat `inspections` jsonb array and
    // `search_text` (a filter-only column) were the worst offenders.
    // `search_text` / `route_aliases` / `facility_aliases` stay usable as
    // PostgREST filters below without being selected.
    const summaryColumns = 'id,facility_id,city_code,route_id,route_aliases,facility_aliases,facility_category,name,latitude,longitude,profile_score,latest_official_score,latest_inspection_date'
    const query = new URLSearchParams({ select: summaryColumns, latitude: 'not.is.null', longitude: 'not.is.null', order: 'name.asc,id.asc' })
    const visibilityFilters = ['facility_category.eq.other']
    if (targetRoute) visibilityFilters.push(`route_id.eq.${targetRoute}`, `route_aliases.cs.["${targetRoute}"]`)
    if (targetFacility) visibilityFilters.push(`facility_id.eq.${targetFacility}`, `facility_aliases.cs.["${targetFacility}"]`)
    const searchFilters: string[] = []
    if (search) {
      const escaped = search.replace(/[,%()]/g, '')
      searchFilters.push(`name.ilike.*${escaped}*`, `address.ilike.*${escaped}*`, `search_text.ilike.*${escaped}*`)
    }
    if (!includeAllFacilities && searchFilters.length) query.set('and', `(or(${visibilityFilters}),or(${searchFilters}))`)
    else if (!includeAllFacilities) query.set('or', `(${visibilityFilters})`)
    else if (searchFilters.length) query.set('or', `(${searchFilters})`)

    const pageSize = 1000
    const rowCeiling = 20000
    const maxPageIndex = rowCeiling / pageSize
    const fetchPage = async (pageIndex: number) => {
      const offset = pageIndex * pageSize
      const response = await withRetry(() => supabaseRequest(`restaurant_explorer_classified?${query}`, { headers: { Range: `${offset}-${offset + pageSize - 1}` } }))
      return await response.json() as ExplorerRow[]
    }

    // A search or specific-target request typically matches well under 1,000
    // rows — fetch just the first page, and only parallelize further if it's
    // unexpectedly full. The unfiltered browse case (no search, no target)
    // reliably needs several pages (~5-7 today); firing those in parallel from
    // the start avoids paying for page 0 alone before even starting the rest,
    // which is what turned this into several seconds of sequential round trips.
    // (Firing extra pages speculatively for a narrow request was tried and
    // measured slower than one request alone — the wasted concurrent empty-page
    // queries contend for the same database resources and slow down the page
    // that actually has data.)
    const isNarrowRequest = Boolean(search || targetRoute || targetFacility)
    const parallelBatchSize = 6
    const rows: ExplorerRow[] = []
    let nextPageIndex = 0
    let keepGoing = true
    let isFirstWave = true
    while (keepGoing && nextPageIndex < maxPageIndex) {
      const waveSize = isFirstWave && isNarrowRequest ? 1 : parallelBatchSize
      isFirstWave = false
      const waveIndexes = Array.from({ length: Math.min(waveSize, maxPageIndex - nextPageIndex) }, (_, i) => nextPageIndex + i)
      const wavePages = await Promise.all(waveIndexes.map(fetchPage))
      for (const page of wavePages) rows.push(...page)
      nextPageIndex += waveIndexes.length
      keepGoing = wavePages[wavePages.length - 1].length === pageSize
    }
    // Austin data is re-imported at most once a day (import-austin.mts), so the
    // browse/search result set is safe to serve from Netlify's edge for far
    // longer than the old 5-minute s-maxage. `durable` keeps one shared copy
    // across every edge node (not one fetch per POP), and stale-while-revalidate
    // means a cache miss is the only request that ever reaches this function —
    // and through it, Supabase. This is what collapses egress once the payload
    // itself is trimmed. Keyed on the full URL, so each q/target variant caches
    // independently.
    return Response.json({ restaurants: rows.map(toSummary), source: 'live' }, {
      headers: {
        'Cache-Control': 'public, max-age=60',
        'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=3600, stale-while-revalidate=86400',
      },
    })
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Unable to load restaurants' }, { status: 503 })
  }
}

// NOTE: cross-region latency to Supabase's ca-central-1 (vs. this function's
// default us-east-2) is a real, measured contributor to slow responses — see
// CHANGELOG. A region: 'yul' pin was tried and reverted: the current Netlify
// plan rejects it outright ("Your plan does not support configuring function
// regions"), which blocks every deploy after it, not just this function's.
export const config = { path: '/api/restaurants' }
