import { createClient } from "npm:@supabase/supabase-js@2";
import { buildCorsHeaders, corsResponse, isAllowedOrigin } from "../_shared/cors.ts";
import {
  mergeApifyAndGeoapifyPlaces,
  normalizeApifyGooglePlaces,
  normalizeNearbyPlaces,
  recalculatePlaceDistances,
  deduplicateNearbyPlaces,
  toGeoCell,
  type NearbyPlace,
} from "../_shared/location-intelligence.ts";
import { fetchApifyWithFailover, resolveUnifiedKeyPool } from "../_shared/apify-key-pool.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SERVICE_ROLE_KEY");
if (!SUPABASE_URL || !SERVICE_ROLE) throw new Error("Supabase service configuration is missing");

const GEOAPIFY_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const APIFY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PARTIAL_CACHE_TTL_MS = 15 * 60 * 1000;
const GEOAPIFY_TIMEOUT_MS = 12000;
const GEOAPIFY_CATEGORIES = [
  "education.school",
  "education.college",
  "education.university",
  "leisure.park",
  "commercial.supermarket",
  "commercial.shopping_mall",
  "healthcare",
  "public_transport",
];

type LocationSnapshot = {
  neighborhood: string | null;
  county: string | null;
  city: string | null;
  places: NearbyPlace[];
  provider: string;
  attribution: string;
  distance_note: string;
  status: "ok" | "partial";
  fetched_at: string;
};

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function isInternalAuthorized(req: Request): Promise<boolean> {
  const auth = req.headers.get("authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const bearer = match ? match[1].trim() : "";
  if (bearer && SERVICE_ROLE && constantTimeEqual(bearer, SERVICE_ROLE)) {
    return true;
  }
  const importSecret = Deno.env.get("SHORTCUT_IMPORT_SECRET") || Deno.env.get("IMPORT_SECRET") || "";
  const incomingSecret = req.headers.get("x-import-secret") || "";
  if (importSecret && incomingSecret && constantTimeEqual(incomingSecret, importSecret)) {
    return true;
  }
  // Support legacy service_role JWT alongside new sb_secret_ keys by verifying
  // directly against GoTrue admin endpoint (never trusts unsigned JWT claims).
  if (bearer && SERVICE_ROLE && bearer.startsWith("eyJ")) {
    try {
      const checkRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: {
          Authorization: `Bearer ${bearer}`,
          apikey: SERVICE_ROLE,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (checkRes.ok) return true;
    } catch {
      // Fail closed on network/auth verification error
    }
  }
  return false;
}

function json(data: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(origin),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function validCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

async function hashToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchGeoapify(url: URL) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GEOAPIFY_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      console.warn("[property-location] Geoapify request failed", response.status);
      return { ok: false as const, status: response.status, data: null };
    }
    return { ok: true as const, status: response.status, data: await response.json() };
  } catch (error) {
    console.warn("[property-location] Geoapify request failed", error instanceof Error ? error.name : "unknown_error");
    return { ok: false as const, status: null, data: null };
  } finally {
    clearTimeout(timeout);
  }
}

async function buildGeoapifySnapshot(lat: number, lng: number, apiKey: string): Promise<{
  snapshot: LocationSnapshot | null;
  placesStatus: number | null;
  reverseStatus: number | null;
}> {
  const placesUrl = new URL("https://api.geoapify.com/v2/places");
  const reverseUrl = new URL("https://api.geoapify.com/v1/geocode/reverse");
  placesUrl.searchParams.set("apiKey", apiKey);
  placesUrl.searchParams.set("categories", GEOAPIFY_CATEGORIES.join(","));
  placesUrl.searchParams.set("filter", `circle:${lng},${lat},5000`);
  placesUrl.searchParams.set("bias", `proximity:${lng},${lat}`);
  placesUrl.searchParams.set("limit", "100");
  placesUrl.searchParams.set("lang", "en");
  reverseUrl.searchParams.set("lat", String(lat));
  reverseUrl.searchParams.set("lon", String(lng));
  reverseUrl.searchParams.set("format", "json");
  reverseUrl.searchParams.set("lang", "en");
  reverseUrl.searchParams.set("apiKey", apiKey);

  let [placesResult, reverseResult] = await Promise.all([
    fetchGeoapify(placesUrl),
    fetchGeoapify(reverseUrl),
  ]);
  // Retry Places once on transient timeout/error so valid metro homes do not cache empty lists
  if (!placesResult.ok) {
    placesResult = await fetchGeoapify(placesUrl);
  }

  if (!placesResult.ok && !reverseResult.ok) {
    return {
      snapshot: null,
      placesStatus: placesResult.status,
      reverseStatus: reverseResult.status,
    };
  }

  const reverse = reverseResult.data?.results?.[0] || reverseResult.data?.features?.[0]?.properties || {};
  const neighborhood = reverse.suburb || reverse.neighbourhood || reverse.neighborhood || reverse.district || null;
  const fetchedAt = new Date().toISOString();
  const snapshot: LocationSnapshot = {
    neighborhood: typeof neighborhood === "string" ? neighborhood : null,
    county: typeof reverse.county === "string" ? reverse.county : null,
    city: typeof (reverse.city || reverse.town || reverse.village) === "string"
      ? reverse.city || reverse.town || reverse.village
      : null,
    places: normalizeNearbyPlaces(placesResult.data?.features, lat, lng).map((p) => ({
      ...p,
      place_provider: "geoapify",
    })),
    provider: "Geoapify Places and Geocoding",
    attribution: "© Geoapify · © OpenStreetMap contributors",
    distance_note: "Distances are approximate straight-line distances, not walking or driving routes.",
    status: placesResult.ok && reverseResult.ok ? "ok" : "partial",
    fetched_at: fetchedAt,
  };

  return {
    snapshot,
    placesStatus: placesResult.status,
    reverseStatus: reverseResult.status,
  };
}

async function enrichWithApifyGoogleMaps(
  admin: ReturnType<typeof createClient>,
  lat: number,
  lng: number,
  cityHint?: string | null,
  stateHint?: string | null,
): Promise<NearbyPlace[]> {
  try {
    const pool = await resolveUnifiedKeyPool(admin);
    if (!pool.usableKeys.length) return [];

    // Strictly 4 approved categories: grocery, hospitals, schools, transit.
    // Zero reviews scraped, zero leasing-office checks.
    const locationQuery = cityHint && stateHint
      ? `${cityHint}, ${stateHint}`
      : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

    const runRes = await fetchApifyWithFailover({
      adminClient: admin,
      path: "/acts/compass~crawler-google-places/run-sync-get-dataset-items?timeout=35&memory=1024",
      method: "POST",
      keys: pool.usableKeys,
      selectionSeed: `places:${toGeoCell(lat, lng)}`,
      recordUseOnSuccess: true,
      body: {
        searchStringsArray: [
          "grocery store",
          "hospital urgent care",
          "school",
          "transit station bus stop",
        ],
        locationQuery,
        customGeolocation: {
          type: "Point",
          coordinates: [lng, lat],
          radiusKm: 6,
        },
        maxCrawledPlacesPerSearch: 3,
        language: "en",
        maxReviews: 0,
        maxImages: 0,
        scrapeReviewsPersonalData: false,
        scrapeContacts: false,
        skipClosedPlaces: false,
      },
    });

    if (!runRes.ok || !Array.isArray(runRes.data)) return [];
    return normalizeApifyGooglePlaces(runRes.data, lat, lng);
  } catch (err) {
    console.warn("[property-location] Apify Google Places enrichment skipped (non-fatal):", err instanceof Error ? err.message : String(err));
    return [];
  }
}

async function resolveAndPersistForProperty(
  admin: ReturnType<typeof createClient>,
  property: { id: string; lat: number; lng: number; city?: string | null; state?: string | null },
  opts: { publishEnrich: boolean; cellCache?: Map<string, { snapshot: LocationSnapshot; provider: string; expiresMs: number }> },
): Promise<{ ok: boolean; snapshot?: LocationSnapshot; provider?: string; fromCache?: boolean; error?: string }> {
  const cell = toGeoCell(property.lat, property.lng);
  const nowIso = new Date().toISOString();

  // 1. Check in-memory cell cache from current batch run first
  const memHit = opts.cellCache?.get(cell);
  if (memHit) {
    const adjusted: LocationSnapshot = {
      ...memHit.snapshot,
      places: recalculatePlaceDistances(memHit.snapshot.places, property.lat, property.lng),
      fetched_at: memHit.snapshot.fetched_at || nowIso,
    };
    await admin.from("property_location_intelligence").upsert({
      property_id: property.id,
      data: adjusted,
      source: memHit.provider,
      place_provider: memHit.provider,
      geo_cell: cell,
      status: adjusted.status,
      fetched_at: adjusted.fetched_at,
      expires_at: new Date(memHit.expiresMs).toISOString(),
    }, { onConflict: "property_id" });
    return { ok: true, snapshot: adjusted, provider: memHit.provider, fromCache: true };
  }

  // 2. Check property_location_intelligence by property_id
  const { data: propCached } = await admin
    .from("property_location_intelligence")
    .select("data, source, place_provider, fetched_at, expires_at")
    .eq("property_id", property.id)
    .maybeSingle();

  const propProvider = String(propCached?.place_provider || propCached?.source || "");
  const propCachedSnap = propCached?.data as LocationSnapshot | undefined;
  const propHasPlaces = Array.isArray(propCachedSnap?.places) && propCachedSnap.places.length > 0;
  if (propCached && Date.parse(propCached.expires_at) > Date.now() && propHasPlaces) {
    if (!opts.publishEnrich || propProvider === "apify_google_maps") {
      const dedupedPlaces = deduplicateNearbyPlaces(propCachedSnap!.places || []);
      return {
        ok: true,
        snapshot: { ...propCachedSnap!, places: dedupedPlaces, fetched_at: propCached.fetched_at },
        provider: propProvider || "geoapify",
        fromCache: true,
      };
    }
  }

  // 3. Check 0.5-mile geo_cell cache across other properties before making any external call
  const { data: cellRows } = await admin
    .from("property_location_intelligence")
    .select("data, source, place_provider, fetched_at, expires_at")
    .eq("geo_cell", cell)
    .gt("expires_at", nowIso)
    .order("expires_at", { ascending: false })
    .limit(5);

  const validCellRows = (cellRows || []).filter((r) => {
    const d = r.data as LocationSnapshot | undefined;
    return Array.isArray(d?.places) && d.places.length > 0;
  });
  const cellHit = validCellRows.find((r) => String(r.place_provider || r.source || "") === "apify_google_maps")
    || (!opts.publishEnrich ? validCellRows[0] : null);

  if (cellHit && cellHit.data) {
    const provider = String(cellHit.place_provider || cellHit.source || "geoapify");
    const rawSnap = cellHit.data as LocationSnapshot;
    const adjusted: LocationSnapshot = {
      ...rawSnap,
      places: deduplicateNearbyPlaces(recalculatePlaceDistances(rawSnap.places || [], property.lat, property.lng)),
      fetched_at: cellHit.fetched_at || nowIso,
    };
    await admin.from("property_location_intelligence").upsert({
      property_id: property.id,
      data: adjusted,
      source: provider,
      place_provider: provider,
      geo_cell: cell,
      status: adjusted.status,
      fetched_at: adjusted.fetched_at,
      expires_at: cellHit.expires_at,
    }, { onConflict: "property_id" });
    opts.cellCache?.set(cell, {
      snapshot: adjusted,
      provider,
      expiresMs: Date.parse(cellHit.expires_at),
    });
    return { ok: true, snapshot: adjusted, provider, fromCache: true };
  }

  // 4. Geoapify baseline (always runs first on cache miss so fallback is guaranteed)
  const apiKey = Deno.env.get("GEOAPIFY_API_KEY") || "";
  let geoSnap: LocationSnapshot | null = null;
  if (apiKey) {
    const geoRes = await buildGeoapifySnapshot(property.lat, property.lng, apiKey);
    geoSnap = geoRes.snapshot;
  }

  // 5. Publish-time Apify Google Maps enrichment (grocery, hospitals, schools, transit ratings + hours)
  let apifyPlaces: NearbyPlace[] = [];
  if (opts.publishEnrich) {
    apifyPlaces = await enrichWithApifyGoogleMaps(
      admin,
      property.lat,
      property.lng,
      property.city,
      property.state,
    );
  }

  if (!geoSnap && apifyPlaces.length === 0) {
    if (propCached) {
      return {
        ok: true,
        snapshot: { ...(propCached.data as LocationSnapshot), fetched_at: propCached.fetched_at },
        provider: propProvider || "geoapify",
        fromCache: true,
      };
    }
    return { ok: false, error: apiKey ? "location_provider_unavailable" : "location_provider_not_configured" };
  }

  const fetchedAt = new Date().toISOString();
  const useApify = apifyPlaces.length > 0;
  const finalPlaces = useApify
    ? mergeApifyAndGeoapifyPlaces(geoSnap?.places || [], apifyPlaces)
    : (geoSnap?.places || []);

  const finalProvider = useApify ? "apify_google_maps" : "geoapify";
  const ttlMs = useApify
    ? APIFY_TTL_MS
    : (geoSnap?.status === "ok" ? GEOAPIFY_TTL_MS : PARTIAL_CACHE_TTL_MS);

  const finalSnapshot: LocationSnapshot = {
    neighborhood: geoSnap?.neighborhood ?? null,
    county: geoSnap?.county ?? null,
    city: geoSnap?.city ?? property.city ?? null,
    places: finalPlaces,
    provider: useApify
      ? "Google Maps Places (via Apify) & Geoapify"
      : (geoSnap?.provider || "Geoapify Places and Geocoding"),
    attribution: useApify
      ? "Place ratings & hours via Google Maps · Basemap © Geoapify · © OpenStreetMap contributors"
      : "© Geoapify · © OpenStreetMap contributors",
    distance_note: "Distances are approximate straight-line distances, not walking or driving routes.",
    status: geoSnap?.status || "partial",
    fetched_at: fetchedAt,
  };

  const expiresMs = Date.now() + ttlMs;
  const { error: saveError } = await admin
    .from("property_location_intelligence")
    .upsert({
      property_id: property.id,
      data: finalSnapshot,
      source: finalProvider,
      place_provider: finalProvider,
      geo_cell: cell,
      status: finalSnapshot.status,
      fetched_at: fetchedAt,
      expires_at: new Date(expiresMs).toISOString(),
    }, { onConflict: "property_id" });

  if (saveError) {
    console.error("[property-location] Cache save failed", saveError.message);
    return { ok: false, error: "location_cache_unavailable" };
  }

  opts.cellCache?.set(cell, {
    snapshot: finalSnapshot,
    provider: finalProvider,
    expiresMs,
  });

  return { ok: true, snapshot: finalSnapshot, provider: finalProvider, fromCache: false };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return corsResponse(origin);
  const internalAuth = await isInternalAuthorized(req);
  if (!internalAuth && !isAllowedOrigin(origin)) {
    return json({ error: "origin_not_allowed" }, 403, origin);
  }
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);

  let body: {
    action?: unknown;
    mode?: unknown;
    property_id?: unknown;
    property_ids?: unknown;
    share_token?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400, origin);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const action = typeof body.action === "string" ? body.action.trim() : "";
  const mode = typeof body.mode === "string" ? body.mode.trim() : "";
  const isApifyBatchEnrich = internalAuth && (mode === "publish_enrich" || action === "enrich_google_places");
  const isGeoapifyWarmup = internalAuth && (mode === "geoapify_baseline" || action === "warmup_geoapify");

  // Internal publish-time batch location enrichment (Geoapify-only warmup by default; Apify only when explicitly requested)
  if ((isApifyBatchEnrich || isGeoapifyWarmup) && Array.isArray(body.property_ids)) {
    const propIds = Array.from(
      new Set(
        body.property_ids
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter((id) => id.length > 0 && id.length <= 128),
      ),
    ).slice(0, 100);

    if (propIds.length === 0) {
      return json({ ok: true, processed: 0, results: [] }, 200, origin);
    }

    const { data: props, error: pErr } = await admin
      .from("properties")
      .select("id, lat, lng, city, state")
      .in("id", propIds);

    if (pErr) {
      return json({ ok: false, error: pErr.message }, 500, origin);
    }

    const cellCache = new Map<string, { snapshot: LocationSnapshot; provider: string; expiresMs: number }>();
    const results: Array<{ property_id: string; ok: boolean; provider?: string; from_cache?: boolean; error?: string }> = [];

    for (const prop of props || []) {
      if (!validCoordinate(prop.lat, -90, 90) || !validCoordinate(prop.lng, -180, 180)) {
        results.push({ property_id: String(prop.id), ok: false, error: "property_coordinates_unavailable" });
        continue;
      }
      const res = await resolveAndPersistForProperty(
        admin,
        { id: String(prop.id), lat: prop.lat, lng: prop.lng, city: prop.city, state: prop.state },
        { publishEnrich: isApifyBatchEnrich, cellCache },
      );
      results.push({
        property_id: String(prop.id),
        ok: res.ok,
        provider: res.provider,
        from_cache: res.fromCache,
        error: res.error,
      });
    }

    return json({ ok: true, processed: results.length, results }, 200, origin);
  }

  const propertyId = typeof body.property_id === "string" ? body.property_id.trim() : "";
  if (!propertyId || propertyId.length > 128) return json({ error: "invalid_property_id" }, 400, origin);

  const { data: property, error: propertyError } = await admin
    .from("properties")
    .select("id, status, lat, lng, city, state")
    .eq("id", propertyId)
    .maybeSingle();
  if (propertyError) {
    console.error("[property-location] Property lookup failed", propertyError.message);
    return json({ error: "property_lookup_failed" }, 500, origin);
  }
  if (!property) return json({ error: "property_not_found" }, 404, origin);

  if (!internalAuth && property.status !== "active") {
    if (property.status !== "private_placement") {
      return json({ error: "property_not_found" }, 404, origin);
    }
    const token = typeof body.share_token === "string" ? body.share_token : "";
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const { data: share, error: shareError } = await admin
        .from("property_shares")
        .select("id")
        .eq("token_hash", await hashToken(token))
        .is("revoked_at", null)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (shareError) {
        console.error("[property-location] Share lookup failed", shareError.message);
      } else if (!share) {
        return json({ error: "property_not_found" }, 404, origin);
      } else {
        const { data: link, error: linkError } = await admin
          .from("property_share_properties")
          .select("property_id")
          .eq("share_id", share.id)
          .eq("property_id", property.id)
          .maybeSingle();
        if (linkError || !link) {
          return json({ error: "property_not_found" }, 404, origin);
        }
      }
    }
  }

  if (!validCoordinate(property.lat, -90, 90) || !validCoordinate(property.lng, -180, 180)) {
    return json({ error: "property_coordinates_unavailable" }, 422, origin);
  }

  const res = await resolveAndPersistForProperty(
    admin,
    { id: property.id, lat: property.lat, lng: property.lng, city: property.city, state: property.state },
    { publishEnrich: isApifyBatchEnrich },
  );

  if (!res.ok || !res.snapshot) {
    const code = res.error === "location_provider_not_configured"
      ? 503
      : res.error === "location_cache_unavailable"
      ? 500
      : 502;
    return json({ error: res.error || "location_provider_unavailable" }, code, origin);
  }

  return json({ ...res.snapshot, stale: false }, 200, origin);
});
