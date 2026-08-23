import { findGooglePlaceMatch } from '../../scripts/lib/googlePlaces.ts'
import { supabaseRequest } from './_shared/supabase.mts'

interface RestaurantCandidate {
  id: string
  route_number: number
  name: string
  address: string
  latitude: number | null
  longitude: number | null
}

// Coordinates are populated separately by /api/geocode-census (free, no
// coverage/cost limit). Google Places is used only for community ratings,
// so a restaurant with no coordinates yet can still get a rating.

export default async (request: Request) => {
  const secret = process.env.IMPORT_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const apiKey = process.env.GOOGLE_PLACES_API_KEY
  if (!apiKey) return Response.json({ error: 'GOOGLE_PLACES_API_KEY is required' }, { status: 503 })

  const requestUrl = new URL(request.url)
  const requestedLimit = Number(requestUrl.searchParams.get('limit') ?? 50)
  const limit = Math.max(1, Math.min(100, Number.isFinite(requestedLimit) ? requestedLimit : 50))
  const requestedAfter = Number(requestUrl.searchParams.get('after') ?? 0)
  const after = Math.max(0, Number.isFinite(requestedAfter) ? requestedAfter : 0)
  const response = await supabaseRequest(`restaurants_needing_rating?route_number=gt.${after}&order=route_number.asc&limit=${limit}`)
  const candidates = await response.json() as RestaurantCandidate[]
  let matched = 0
  let reviewRequired = 0
  let processed = 0
  let lastRouteNumber = after
  let stoppedEarly: string | null = null
  const decisions: Array<{ routeNumber: number; restaurant: string; confidence: number | null; matched: boolean }> = []

  for (const candidate of candidates) {
    let match: Awaited<ReturnType<typeof findGooglePlaceMatch>>
    try {
      match = await findGooglePlaceMatch({
        name: candidate.name,
        address: candidate.address,
        latitude: candidate.latitude ?? undefined,
        longitude: candidate.longitude ?? undefined,
      }, apiKey)
    } catch (error) {
      // The demo key enforces a hard daily cap (not a per-second rate limit):
      // once hit, every further call fails the same way for the rest of the
      // day. Stop cleanly here rather than throwing through the remaining
      // candidates, so `lastRouteNumber` reflects real progress and the next
      // invocation (tomorrow, once the cap resets) resumes right after it.
      stoppedEarly = error instanceof Error ? error.message : 'Google Places request failed'
      break
    }
    const place = match?.place
    if (!match || !place || match.requiresReview) {
      reviewRequired += 1
      decisions.push({ routeNumber: candidate.route_number, restaurant: candidate.name, confidence: match?.confidence ?? null, matched: false })
    } else {
      await supabaseRequest('community_ratings?on_conflict=restaurant_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          restaurant_id: candidate.id,
          source: 'Google Places',
          source_business_id: place.id,
          rating: place.rating,
          review_count: place.userRatingCount,
          source_url: place.googleMapsUri,
          match_confidence: match.confidence,
          matched_at: new Date().toISOString(),
          refreshed_at: new Date().toISOString(),
        }),
      })
      matched += 1
      decisions.push({ routeNumber: candidate.route_number, restaurant: candidate.name, confidence: match.confidence, matched: true })
    }
    processed += 1
    lastRouteNumber = candidate.route_number
  }

  console.log(JSON.stringify({ attempted: processed, matched, reviewRequired, after, lastRouteNumber, stoppedEarly, decisions }))
  return Response.json({ attempted: processed, matched, reviewRequired, after, lastRouteNumber, stoppedEarly })
}

export const config = { path: '/api/enrich-google-places' }
