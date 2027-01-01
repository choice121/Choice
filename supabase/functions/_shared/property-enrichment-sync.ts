// ============================================================================
// Choice Properties — Unified Feature/Location Verification & Situation-Aware
// Pipeline-Aligned Description Enrichment
// ============================================================================
// Connects:
//   1. Deep Source Feature & Spec Extraction (amenities, appliances, flooring,
//      year_built, lot_size_sqft, structural/utility details, commercial facts,
//      owner tier classification)
//   2. Full Location Intelligence Verification (US Census TIGERweb school
//      districts + Geoapify Places & reverse geocode cached by 0.5mi geo_cell)
//   3. 3-Stage Pipeline-Aligned Gemini Description Enrichment:
//      - Pre-sanitize source via sanitizeBaselineDescription()
//      - Voice-rotated (10 personas) & situation-aware generation using
//        dedicated GEMINI_ENRICHMENT_API_KEY pool (with silent-exhaustion alerts)
//      - Hard validateManualDescription() + lintChoiceDescription() gate with
//        1 auto-repair pass and multi-persona deterministic fallback
//      - Strictly ZERO voucher wording, ZERO scary rules/requirements, and
//        compliant varied "Submit Application Now" CTAs.
// ============================================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  lintChoiceDescription,
  sanitizeBaselineDescription,
  scrubManualDescriptionLeaksOnly,
} from './description-enrichment.ts';
import { generateDescriptionWithGeminiPool } from './gemini-enrichment-pool.ts';
import {
  classifyOwnerTier,
  computeEnrichmentScore,
  extractStructuredFacts,
} from './listing-intelligence.ts';
import {
  fetchLevel2CensusSchoolDistrict,
  fetchLevel2GeoapifyInsights,
  recalculatePlaceDistances,
  summarizeNearbyPlacesForInsights,
  type NearbyPlace,
} from './location-intelligence.ts';
import {
  DESCRIPTION_ARCHETYPES,
  NEUTRAL_SECOND_CHANCE_LINES,
  WRITER_VOICE_PERSONAS,
  extractSourceCommercialFacts,
  sanitizeClientCue,
  selectWordCountBandForFactCount,
  validateManualDescription,
  type BatchClientCue,
  type ScreeningPolicy,
} from './terms-policy.ts';

export const COMPLIANT_SUBMIT_CTAS = [
  'Submit your rental application now directly through Choice Properties.',
  'When you would like to take the next step, submit your application now with Choice Properties.',
  'You can submit your application now online via Choice Properties for consideration.',
  'Interested in this home? Submit your application now using our Choice Properties online form.',
  'Complete your leasing inquiry or submit your application now through Choice Properties.',
  'Take the next step toward leasing this residence and submit your application now.',
] as const;

function asObj(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === 'string' && v.trim().startsWith('{')) {
    try {
      const p = JSON.parse(v);
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      // ignore
    }
  }
  return {};
}

function asStr(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function asArr(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v.map((x) => String(x || '').trim()).filter((x) => x.length > 1 && !/^yes|no|true|false$/i.test(x));
  }
  if (typeof v === 'string' && v.trim()) {
    const t = v.trim();
    if (t.startsWith('[')) {
      try {
        const p = JSON.parse(t);
        if (Array.isArray(p)) return p.map((x) => String(x || '').trim()).filter((x) => x.length > 1);
      } catch {
        // ignore
      }
    }
    return t.split(',').map((s) => s.trim()).filter((x) => x.length > 1);
  }
  return [];
}

function toGeoCell(lat: number, lng: number): string {
  return `${Math.round(lat * 130) / 130}:${Math.round(lng * 130) / 130}`;
}

function isValidCoord(lat: unknown, lng: unknown): boolean {
  const la = Number(lat);
  const lo = Number(lng);
  return Number.isFinite(la) && Number.isFinite(lo) && la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && (la !== 0 || lo !== 0);
}

function extractDeepFeaturesFromSource(row: Record<string, unknown>): Record<string, unknown> {
  const srp = asObj(row.source_raw_payload);
  const od = asObj(row.original_data);
  const rf = asObj(srp.resoFacts || od.resoFacts);
  const patch: Record<string, unknown> = {};

  const existingAm = asArr(row.amenities);
  if (existingAm.length === 0) {
    const fromSource = new Set<string>([
      ...asArr(rf.interiorFeatures),
      ...asArr(rf.exteriorFeatures),
      ...asArr(rf.communityFeatures),
      ...asArr(od.amenities),
      ...asArr(srp.amenities),
    ]);
    if (rf.hasFireplace === true || Number(rf.fireplaces) > 0) fromSource.add('Fireplace');
    if (rf.hasSpa === true) fromSource.add('Spa / Hot Tub');
    if (rf.hasPool === true || rf.poolPrivateYN === true) fromSource.add('Pool');
    const descText = `${String(row.original_description || '')} ${String(row.description || '')}`;
    if (/\bfenced(?:\s+in)?\s+(?:back)?yard\b|\bprivacy\s+fence\b/i.test(descText)) fromSource.add('Fenced Yard');
    if (/\bcovered\s+(?:patio|porch|deck)\b/i.test(descText)) fromSource.add('Covered Patio');
    if (/\bwalk[- ]in\s+closets?\b/i.test(descText)) fromSource.add('Walk-In Closets');
    if (/\bceiling\s+fans?\b/i.test(descText)) fromSource.add('Ceiling Fans');
    if (/\b(?:granite|quartz)\s+(?:counter|island)/i.test(descText)) fromSource.add('Granite / Quartz Counters');
    if (fromSource.size > 0) patch.amenities = Array.from(fromSource).slice(0, 18);
  }

  const existingApp = asArr(row.appliances);
  if (existingApp.length === 0) {
    const appSet = new Set<string>([...asArr(rf.appliances), ...asArr(od.appliances)]);
    if (appSet.size > 0) patch.appliances = Array.from(appSet).slice(0, 14);
  }

  const existingFloor = asArr(row.flooring);
  if (existingFloor.length === 0) {
    const flSet = new Set<string>([...asArr(rf.flooring), ...asArr(od.flooring)]);
    if (flSet.size > 0) patch.flooring = Array.from(flSet).slice(0, 8);
  }

  if (!asStr(row.heating_type)) {
    const h = asArr(rf.heating).join(', ') || asStr(rf.heatingType) || asStr(od.heating_type);
    if (h) patch.heating_type = h;
  }
  if (!asStr(row.cooling_type)) {
    const c = asArr(rf.cooling).join(', ') || asStr(rf.coolingType) || asStr(od.cooling_type);
    if (c) patch.cooling_type = c;
  }
  if (row.has_central_air == null) {
    const coolBlob = `${String(patch.cooling_type || row.cooling_type || '')} ${String(row.original_description || '')}`;
    if (/central/i.test(coolBlob)) patch.has_central_air = true;
  }
  if (!asStr(row.laundry_type)) {
    const lf = asArr(rf.laundryFeatures).join(' ');
    if (/in[- ]?unit|washer|dryer included/i.test(lf)) patch.laundry_type = 'In Unit';
    else if (/hookup/i.test(lf)) patch.laundry_type = 'Hookups';
    else if (/on[- ]?site|shared|common/i.test(lf)) patch.laundry_type = 'On-Site Laundry';
  }
  if (row.garage_spaces == null) {
    const g = Number(rf.garageParkingCapacity ?? rf.garageSpaces ?? srp.garageSpaces ?? NaN);
    if (Number.isFinite(g) && g >= 0 && g <= 10) patch.garage_spaces = Math.round(g);
  }
  if (!asStr(row.parking)) {
    const pArr = asArr(rf.parkingFeatures);
    if (pArr.length > 0) patch.parking = pArr.slice(0, 3).join(', ');
  }
  if (!row.square_footage || Number(row.square_footage) <= 0) {
    const sf = Number(srp.livingArea ?? srp.area ?? rf.livingArea ?? od.square_footage ?? NaN);
    if (Number.isFinite(sf) && sf >= 150 && sf <= 50000) patch.square_footage = Math.round(sf);
  }
  if (!asStr(row.neighborhood)) {
    const nb = asStr(srp.neighborhoodRegion) || asStr(asObj(srp.address).neighborhood) || asStr(rf.subdivisionName);
    if (nb) patch.neighborhood = nb;
  }
  if (!asStr(row.county)) {
    const co = asStr(srp.county) || asStr(rf.countyOrParish);
    if (co) patch.county = co;
  }

  return patch;
}

export interface HydrateBatchResult {
  properties: Array<Record<string, unknown>>;
  hydrated_count: number;
  location_verified_count: number;
  features_enriched_count: number;
}

/**
 * Extracts and verifies missing specs, structured features, owner tiers,
 * commercial facts, Census school districts, and Geoapify nearby location
 * intelligence for every property in a batch or client curation list.
 */
export async function hydrateAndVerifyPropertiesBatch(
  adminClient: SupabaseClient,
  propertyIds: string[],
  opts: { verifyLocation?: boolean; maxLocationCalls?: number } = {},
): Promise<HydrateBatchResult> {
  const uniqueIds = Array.from(new Set(propertyIds.map((x) => String(x || '').trim()).filter(Boolean)));
  if (!uniqueIds.length) {
    return { properties: [], hydrated_count: 0, location_verified_count: 0, features_enriched_count: 0 };
  }

  const { data: propRows, error } = await adminClient
    .from('properties')
    .select('*')
    .in('id', uniqueIds);
  if (error || !Array.isArray(propRows)) {
    throw new Error(error?.message || 'failed_to_load_properties_for_hydration');
  }

  // Load photo counts accurately per property
  const photoCounts = new Map<string, number>();
  try {
    const { data: phRows } = await adminClient
      .from('property_photos')
      .select('property_id')
      .in('property_id', uniqueIds);
    for (const r of phRows || []) {
      const pid = String((r as Record<string, unknown>).property_id || '');
      if (pid) photoCounts.set(pid, (photoCounts.get(pid) || 0) + 1);
    }
  } catch {
    // non-fatal
  }

  const verifyLocation = opts.verifyLocation !== false;
  const maxLocationCalls = Math.min(Math.max(opts.maxLocationCalls ?? 20, 0), 30);
  const geoapifyKey = (Deno.env.get('GEOAPIFY_API_KEY') || '').trim();
  const geoCellMemoryCache = new Map<string, {
    neighborhood: string | null;
    county: string | null;
    city: string | null;
    places: NearbyPlace[];
    status: string;
    fetched_at: string;
    provider: string;
  }>();

  // Order rows cleanly preserving requested propertyIds order
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of propRows) byId.set(String((r as Record<string, unknown>).id), r as Record<string, unknown>);
  const orderedRows = uniqueIds.map((id) => byId.get(id)).filter((r): r is Record<string, unknown> => Boolean(r));

  let hydratedCount = 0;
  let locVerifiedCount = 0;
  let featuresEnrichedCount = 0;
  let liveLocCallsUsed = 0;
  const nowIso = new Date().toISOString();

  for (let i = 0; i < orderedRows.length; i++) {
    const row = { ...orderedRows[i] };
    const pid = String(row.id);
    const patch: Record<string, unknown> = {};

    // 1. Deep feature & spec extraction strictly from verified source data
    const deepPatch = extractDeepFeaturesFromSource(row);
    if (Object.keys(deepPatch).length > 0) {
      featuresEnrichedCount++;
      Object.assign(patch, deepPatch);
      Object.assign(row, deepPatch);
    }

    // 2. Owner classification & Stage-1 structured commercial facts
    const owner = classifyOwnerTier(row);
    const facts = extractStructuredFacts(row);
    const prevFacts = asObj(row.source_commercial_facts);
    const mergedFacts = { ...prevFacts, ...facts.commercial_facts };
    if (
      facts.year_built !== row.year_built ||
      facts.lot_size_sqft !== row.lot_size_sqft ||
      facts.bad_geocode_flag !== row.bad_geocode_flag ||
      Object.keys(facts.commercial_facts).length > 0 ||
      row.poster_category !== owner.poster_category
    ) {
      patch.poster_category = owner.poster_category;
      patch.is_owner_landlord = owner.is_owner_landlord;
      patch.owner_confidence_score = owner.owner_confidence_score;
      patch.poster_company_name = owner.poster_company_name ?? row.poster_company_name ?? null;
      if (facts.year_built != null) patch.year_built = facts.year_built;
      if (facts.lot_size_sqft != null) patch.lot_size_sqft = facts.lot_size_sqft;
      patch.bad_geocode_flag = facts.bad_geocode_flag;
      if (Object.keys(mergedFacts).length > 0) patch.source_commercial_facts = mergedFacts;
      Object.assign(row, patch);
    }

    // 3. Location intelligence verification & Level-2 insights backfill
    const locDetails = asObj(row.location_details);
    const existingInsights = asObj(locDetails.insights);
    const hasInsightsHighlights = Array.isArray(existingInsights.nearby_highlights) && existingInsights.nearby_highlights.length > 0;
    const hasSchoolDistrict = Boolean(asStr(locDetails.school_district) || asStr(locDetails.elementary_school_district));
    const lat = Number(row.lat);
    const lng = Number(row.lng);

    if (verifyLocation && isValidCoord(lat, lng) && row.bad_geocode_flag !== true && (!hasInsightsHighlights || !hasSchoolDistrict || !asStr(row.county))) {
      const cell = toGeoCell(lat, lng);
      let geoSnapshot = geoCellMemoryCache.get(cell) || null;

      // Check property_location_intelligence DB cache first (zero external API cost)
      if (!geoSnapshot) {
        try {
          const { data: cached } = await adminClient
            .from('property_location_intelligence')
            .select('data, place_provider, source, fetched_at, expires_at')
            .or(`property_id.eq.${pid},geo_cell.eq.${cell}`)
            .gt('expires_at', nowIso)
            .order('expires_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          const cData = asObj(cached?.data);
          const cPlaces = Array.isArray(cData.places) ? (cData.places as NearbyPlace[]) : [];
          if (cPlaces.length > 0) {
            geoSnapshot = {
              neighborhood: asStr(cData.neighborhood),
              county: asStr(cData.county),
              city: asStr(cData.city),
              places: recalculatePlaceDistances(cPlaces, lat, lng),
              status: asStr(cData.status) || 'ok',
              fetched_at: asStr(cached?.fetched_at) || nowIso,
              provider: asStr(cached?.place_provider || cached?.source) || 'geoapify',
            };
            geoCellMemoryCache.set(cell, geoSnapshot);
          }
        } catch {
          // Non-fatal
        }
      }

      // Live verify Geoapify + Census TIGERweb when not yet cached (within budget)
      let censusRes: Awaited<ReturnType<typeof fetchLevel2CensusSchoolDistrict>> | null = null;
      if (liveLocCallsUsed < maxLocationCalls) {
        liveLocCallsUsed++;
        const tasks: [
          Promise<Awaited<ReturnType<typeof fetchLevel2GeoapifyInsights>> | null>,
          Promise<Awaited<ReturnType<typeof fetchLevel2CensusSchoolDistrict>> | null>,
        ] = [
          !geoSnapshot && geoapifyKey
            ? fetchLevel2GeoapifyInsights({
                lat,
                lng,
                apiKey: geoapifyKey,
                includeReverseGeocode: true,
                timeoutMs: 10500,
              })
            : Promise.resolve(null),
          !hasSchoolDistrict
            ? fetchLevel2CensusSchoolDistrict({ lat, lng, timeoutMs: 6000 })
            : Promise.resolve(null),
        ];

        const [geoSettled, censusSettled] = await Promise.allSettled(tasks);
        const geoRes = geoSettled.status === 'fulfilled' ? geoSettled.value : null;
        censusRes = censusSettled.status === 'fulfilled' ? censusSettled.value : null;

        if (geoRes?.ok) {
          geoSnapshot = {
            neighborhood: geoRes.reverse?.neighborhood ?? null,
            county: geoRes.reverse?.county ?? null,
            city: geoRes.reverse?.city ?? null,
            places: geoRes.places || [],
            status: geoRes.status,
            fetched_at: nowIso,
            provider: 'geoapify',
          };
          geoCellMemoryCache.set(cell, geoSnapshot);

          // Persist to property_location_intelligence cache so map UI loads instantly too
          try {
            await adminClient.from('property_location_intelligence').upsert({
              property_id: pid,
              data: {
                neighborhood: geoSnapshot.neighborhood,
                county: geoSnapshot.county,
                city: geoSnapshot.city || asStr(row.city),
                places: geoSnapshot.places,
                provider: 'Geoapify Places and Geocoding',
                attribution: '© Geoapify · © OpenStreetMap contributors',
                distance_note: 'Distances are approximate straight-line distances, not walking or driving routes.',
                status: geoSnapshot.status,
                fetched_at: nowIso,
              },
              source: 'geoapify',
              place_provider: 'geoapify',
              geo_cell: cell,
              status: geoSnapshot.status,
              fetched_at: nowIso,
              expires_at: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
            }, { onConflict: 'property_id' });
          } catch {
            // Non-fatal cache write
          }
        }
      }

      if (geoSnapshot || censusRes?.ok) {
        const nextLoc: Record<string, unknown> = { ...locDetails };
        if (!asStr(nextLoc.neighborhood) && geoSnapshot?.neighborhood) {
          nextLoc.neighborhood = geoSnapshot.neighborhood;
        }
        if (!asStr(nextLoc.county) && geoSnapshot?.county) {
          nextLoc.county = geoSnapshot.county;
        }
        if (censusRes?.ok) {
          if (!asStr(nextLoc.school_district) && censusRes.primary_district) {
            nextLoc.school_district = censusRes.primary_district;
          }
          if (!asStr(nextLoc.elementary_school_district) && censusRes.elementary_district) {
            nextLoc.elementary_school_district = censusRes.elementary_district;
          }
          if (!asStr(nextLoc.secondary_school_district) && censusRes.secondary_district) {
            nextLoc.secondary_school_district = censusRes.secondary_district;
          }
        }

        const places = geoSnapshot?.places || [];
        const nearbySummary = places.length > 0 ? summarizeNearbyPlacesForInsights(places) : existingInsights.nearby_summary || null;
        const nearbyHighlights = places.length > 0
          ? places.slice(0, 8).map((p) => ({ name: p.name, category: p.category, distance_m: p.distance_m }))
          : existingInsights.nearby_highlights || [];

        if (places.length > 0) {
          nextLoc.nearby_places = places.slice(0, 12).map((p) => ({
            name: p.name,
            category: p.category,
            distance_m: p.distance_m,
          }));
        }

        nextLoc.insights = {
          ...existingInsights,
          status: (places.length > 0 || censusRes?.ok) ? 'verified' : 'partial',
          school_districts: censusRes?.ok
            ? {
                unified_district: censusRes.unified_district,
                elementary_district: censusRes.elementary_district,
                secondary_district: censusRes.secondary_district,
                primary_district: censusRes.primary_district,
              }
            : existingInsights.school_districts || null,
          nearby_summary: nearbySummary,
          nearby_highlights: nearbyHighlights,
          verified_at: nowIso,
        };

        patch.location_details = nextLoc;
        row.location_details = nextLoc;
        if (!asStr(row.neighborhood) && asStr(nextLoc.neighborhood)) {
          patch.neighborhood = asStr(nextLoc.neighborhood);
          row.neighborhood = patch.neighborhood;
        }
        if (!asStr(row.county) && asStr(nextLoc.county)) {
          patch.county = asStr(nextLoc.county);
          row.county = patch.county;
        }
        locVerifiedCount++;
      }
    }

    const pCount = photoCounts.get(pid);
    const { score } = computeEnrichmentScore(row, {
      photoCount: pCount,
      hasLocationIntel: Boolean(
        asObj(row.location_details).insights ||
        asStr(asObj(row.location_details).school_district) ||
        asStr(row.neighborhood),
      ),
    });

    if (score !== Number(row.enrichment_score || 0) || Object.keys(patch).length > 0) {
      patch.enrichment_score = score;
      patch.enrichment_updated_at = nowIso;
      const { error: uErr } = await adminClient.from('properties').update(patch).eq('id', pid);
      if (!uErr) hydratedCount++;
      row.enrichment_score = score;
      row.enrichment_updated_at = nowIso;
    }

    orderedRows[i] = row;
  }

  return {
    properties: orderedRows,
    hydrated_count: hydratedCount,
    location_verified_count: locVerifiedCount,
    features_enriched_count: featuresEnrichedCount,
  };
}

function summarizeVerifiedFactsForPrompt(row: Record<string, unknown>) {
  const loc = asObj(row.location_details);
  const insights = asObj(loc.insights);
  const nearbyRaw = Array.isArray(insights.nearby_highlights)
    ? (insights.nearby_highlights as Array<Record<string, unknown>>)
    : Array.isArray(loc.nearby_places)
    ? (loc.nearby_places as Array<Record<string, unknown>>)
    : [];

  const nearbyClean = nearbyRaw
    .slice(0, 4)
    .map((p) => {
      const n = asStr(p.name);
      const c = asStr(p.category);
      return n ? `${n}${c ? ` (${c})` : ''}` : null;
    })
    .filter((x): x is string => Boolean(x));

  const propType = (asStr(row.property_type) || 'SINGLE_FAMILY').replace(/_/g, ' ').toLowerCase();

  return {
    address: asStr(row.address),
    city: asStr(row.city),
    state: asStr(row.state),
    neighborhood: asStr(row.neighborhood) || asStr(loc.neighborhood),
    subdivision: asStr(loc.subdivision),
    county: asStr(row.county) || asStr(loc.county),
    school_district: asStr(loc.school_district) || asStr(loc.elementary_school_district),
    nearby_places: nearbyClean,
    property_type: propType,
    bedrooms: row.bedrooms != null ? Number(row.bedrooms) : null,
    bathrooms: row.bathrooms != null ? Number(row.bathrooms) : null,
    square_footage: row.square_footage != null && Number(row.square_footage) > 0 ? Number(row.square_footage) : null,
    year_built: row.year_built != null && Number(row.year_built) > 1800 ? Number(row.year_built) : null,
    lot_size_sqft: row.lot_size_sqft != null && Number(row.lot_size_sqft) > 0 ? Number(row.lot_size_sqft) : null,
    garage_spaces: row.garage_spaces != null && Number(row.garage_spaces) > 0 ? Number(row.garage_spaces) : null,
    parking: asStr(row.parking),
    laundry_type: asStr(row.laundry_type),
    heating_type: asStr(row.heating_type),
    cooling_type: asStr(row.cooling_type),
    amenities: asArr(row.amenities).slice(0, 10),
    appliances: asArr(row.appliances).slice(0, 8),
    flooring: asArr(row.flooring).slice(0, 5),
  };
}

function buildSituationGuidance(cue: BatchClientCue, isCuratedShare: boolean, secondChanceLine: string | null): string {
  if (cue === 'eviction_friendly' && isCuratedShare) {
    return [
      'CLIENT SITUATION EMPHASIS (Second-Chance Curated Share):',
      '- Write with calm, respectful transparency that keeps the renter confident and free of anxiety.',
      secondChanceLine
        ? `- Include this EXACT sentence verbatim according to the persona placement note: "${secondChanceLine}"`
        : '- Focus cleanly on livability, verified features, and approachable leasing without extra conditions.',
      '- Strictly do NOT add qualifying clauses after that sentence (never add "subject to income", "with verified income", or "case by case").',
    ].join('\n');
  }
  if (cue === 'low_upfront') {
    return [
      'CLIENT SITUATION EMPHASIS (Smooth Move-In Focus):',
      '- Spotlight move-in convenience, everyday functionality, and a straightforward application path.',
      '- NEVER write dollar deposit figures or words like "zero deposit" or "$0 upfront" in prose (deposits display in their dedicated badge).',
    ].join('\n');
  }
  if (cue === 'simpler_upkeep') {
    return [
      'CLIENT SITUATION EMPHASIS (Practical Space & Everyday Value):',
      '- Emphasize practical floor plan flow, efficient home systems, yard/upkeep simplicity, and neighborhood errands/parks.',
      '- Strictly NEVER mention housing vouchers, Section 8, HCV, or government subsidies.',
    ].join('\n');
  }
  if (cue === 'credit_building') {
    return [
      'CLIENT SITUATION EMPHASIS (Approachable Move-In Experience):',
      '- Focus on comfortable daily living, verified finishes, and a welcoming, low-friction online application path.',
      '- Strictly NEVER mention credit scores, minimum FICO thresholds, income multipliers, or credit policies in the prose.',
    ].join('\n');
  }
  if (cue === 'pet_friendly') {
    return [
      'CLIENT SITUATION EMPHASIS (Outdoor & Comfort Living):',
      '- Highlight yard/outdoor spaces, durable flooring, parks nearby, and everyday home comfort naturally.',
      '- Strictly NEVER mention pet fees, pet deposits, breed bans, or restrictive pet rules in the prose.',
    ].join('\n');
  }
  return 'CLIENT SITUATION EMPHASIS: Write an inviting, trustworthy, fact-grounded summary showcasing layout, finishes, and verified neighborhood setting.';
}

function stripForbiddenEndingSentencesAndAppendCta(raw: string, assignedCta: string): string {
  const preCleaned = scrubManualDescriptionLeaksOnly(raw).trim();
  const paras = preCleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paras.length > 0) {
    const lastSentences = paras[paras.length - 1].split(/(?<=[.!?])\s+/).filter(Boolean);
    while (
      lastSentences.length > 0 &&
      /\b(?:submit\s+(?:an\s+|your\s+)?(?:rental\s+)?application|apply\s+now|apply\s+online|for\s+leasing\s+inquiries|complete\s+your\s+leasing\s+inquiry|take\s+the\s+next\s+step\s+toward\s+leasing)\b/i.test(lastSentences[lastSentences.length - 1])
    ) {
      lastSentences.pop();
    }
    if (lastSentences.length > 0) {
      paras[paras.length - 1] = lastSentences.join(' ');
    } else {
      paras.pop();
    }
  }
  const cleaned = paras.join('\n\n').trim();
  const base = cleaned ? (/[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`) : '';
  return base ? `${base}\n\n${assignedCta}` : assignedCta;
}

export function composeAlignedFallbackDescription(params: {
  row: Record<string, unknown>;
  index: number;
  clientCue: BatchClientCue;
  isCuratedShare: boolean;
  secondChanceLine: string | null;
  assignedCta: string;
}): string {
  const f = summarizeVerifiedFactsForPrompt(params.row);
  const bedsLabel = f.bedrooms === 0 ? 'studio' : f.bedrooms ? `${f.bedrooms}-bedroom` : 'spacious';
  const bathsLabel = f.bathrooms ? `${f.bathrooms}-bath` : '';
  const specCore = [bedsLabel, bathsLabel, f.property_type].filter(Boolean).join(' ');
  const sizeBits = [
    f.square_footage ? `${f.square_footage.toLocaleString()} square feet` : null,
    f.year_built ? `built in ${f.year_built}` : null,
    f.lot_size_sqft ? `set on a ${f.lot_size_sqft.toLocaleString()}-sq-ft lot` : null,
  ].filter(Boolean);

  const area = f.neighborhood
    ? `${f.neighborhood} in ${f.city}, ${f.state}`
    : `${f.city}, ${f.state}`;
  const addr = f.address || `${f.city} residence`;

  // 16 distinct non-template opening hooks incorporating property address hash + index for extreme diversity
  const addrStr = String(params.row.address || params.row.id || params.index);
  let hashVal = 0;
  for (let cI = 0; cI < addrStr.length; cI++) { hashVal = (hashVal * 31 + addrStr.charCodeAt(cI)) % 1000; }
  const hookIdx = (params.index + hashVal) % 16;
  const interiorBits = [
    f.flooring.length ? (() => { const ft = f.flooring.slice(0, 2).join(' and ').toLowerCase(); return /floor|tile|carpet|wood|vinyl|plank|laminate/i.test(ft) ? ft : `${ft} flooring`; })() : null,
    f.appliances.length ? `kitchen appliances including ${f.appliances.slice(0, 3).join(', ').toLowerCase()}` : null,
    f.amenities.length ? f.amenities.slice(0, 3).join(', ').toLowerCase() : null,
  ].filter(Boolean);

  const utilityParts = [
    f.cooling_type ? `${f.cooling_type.toLowerCase()} cooling` : (params.row.has_central_air === true ? 'central air conditioning' : null),
    f.heating_type ? `${f.heating_type.toLowerCase()} heating` : null,
    f.laundry_type ? `${f.laundry_type.toLowerCase()} laundry setup` : null,
    f.garage_spaces ? `a ${f.garage_spaces}-car garage` : (f.parking ? f.parking.toLowerCase() : null),
  ].filter(Boolean);

  let para1 = '';
  switch (hookIdx) {
    case 0:
      para1 = `${addr} offers a ${specCore} layout in ${area}${sizeBits.length ? `, spanning ${sizeBits.join(' and ')}` : ''}.`;
      break;
    case 1:
      para1 = `Located in ${area}, ${addr} is a ${specCore}${sizeBits.length ? ` featuring ${sizeBits[0]}` : ''} designed for comfortable everyday living.`;
      break;
    case 2:
      para1 = `Everyday practicality defines this ${specCore} residence at ${addr} in ${area}${f.square_footage ? ` with ${f.square_footage.toLocaleString()} square feet of living space` : ''}.`;
      break;
    case 3:
      para1 = `Clean proportions and thoughtful living areas shape ${addr}, a ${specCore} home in ${area}.`;
      break;
    case 4:
      para1 = `Tucked along a residential stretch of ${area}, ${addr} presents a well-proportioned ${specCore} floor plan.`;
      break;
    case 5:
      para1 = `Bright room transitions and generous living spaces anchor this ${specCore} property at ${addr} in ${area}.`;
      break;
    case 6:
      para1 = `${f.city || 'Local'} renters looking for extra room will appreciate ${addr}, a ${specCore} home set in ${area}.`;
      break;
    case 7:
      para1 = `At ${addr}, a functional ${specCore} configuration gives household routines plenty of breathing room in ${area}.`;
      break;
    case 8:
      para1 = `Set within ${area}, this ${specCore} rental at ${addr} balances private bedrooms with open shared living zones.`;
      break;
    default:
      para1 = `Well-organized living quarters highlight ${addr}, a ${specCore} residence situated in ${area}.`;
      break;
  }

  const p2Sentences: string[] = [];
  if (interiorBits.length > 0) {
    p2Sentences.push(`Verified interior highlights include ${interiorBits.join(', ')}.`);
  } else {
    p2Sentences.push(`The floor plan provides distinct living and dining spaces suited for daily routines.`);
  }
  if (utilityParts.length > 0) {
    p2Sentences.push(`Comfort and convenience are supported by ${utilityParts.join(', ')}.`);
  }
  if (params.isCuratedShare && params.clientCue === 'eviction_friendly' && params.secondChanceLine) {
    p2Sentences.push(params.secondChanceLine);
  }

  const locParts: string[] = [];
  if (f.school_district) locParts.push(`within the ${f.school_district} boundary`);
  if (f.nearby_places.length > 0) {
    locParts.push(`near local destinations such as ${f.nearby_places.slice(0, 3).join(', ')}`);
  } else if (f.county) {
    locParts.push(`with straightforward access across ${f.county}`);
  }
  const p3 = locParts.length > 0
    ? `Residents benefit from a neighborhood location ${locParts.join(' and ')}.`
    : `Positioned in ${area}, the home sits close to neighborhood roads, shopping corridors, and community services.`;

  return [para1, p2Sentences.join(' '), p3, params.assignedCta].filter(Boolean).join('\n\n');
}

export interface GeneratedDescriptionItem {
  property_id: string;
  address: string | null;
  description: string;
  model_used: string;
  persona_id: string;
  archetype_id: string;
  validation_ok: boolean;
  validation_warnings: string[];
  used_repair: boolean;
  used_fallback: boolean;
  quota_status: string;
  alert_sent: boolean;
}

export async function generateSituationAwareDescriptions(
  adminClient: SupabaseClient,
  rows: Array<Record<string, unknown>>,
  opts: {
    clientCue?: unknown;
    isCuratedShare?: boolean;
    skipGemini?: boolean;
    seedOffset?: number;
  } = {},
): Promise<{
  items: GeneratedDescriptionItem[];
  gemini_count: number;
  fallback_count: number;
  quota_status: string;
  alert_sent: boolean;
}> {
  const cue = sanitizeClientCue(opts.clientCue);
  const isCuratedShare = opts.isCuratedShare === true;
  const seedOffset = Number(opts.seedOffset) || 0;
  const peerDescriptions: string[] = [];
  const usedOpeners = new Set<string>();
  const items: GeneratedDescriptionItem[] = [];

  let geminiCount = 0;
  let fallbackCount = 0;
  let lastQuotaStatus = 'healthy';
  let anyAlertSent = false;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const pid = String(row.id || '');
    const addr = asStr(row.address);
    const idx = i + seedOffset;
    const persona = WRITER_VOICE_PERSONAS[idx % WRITER_VOICE_PERSONAS.length];
    const archetype = DESCRIPTION_ARCHETYPES[idx % DESCRIPTION_ARCHETYPES.length];
    const assignedCta = COMPLIANT_SUBMIT_CTAS[idx % COMPLIANT_SUBMIT_CTAS.length];

    const rawOriginal = asStr(row.original_description) || asStr(row.description) || '';
    const { sanitized } = sanitizeBaselineDescription(rawOriginal);
    const sourceFacts = extractSourceCommercialFacts(row);
    const hasEvictionConflict = sourceFacts.mentions_no_evictions === true;

    const slot = idx % 10;
    const wantSecondChanceLine =
      isCuratedShare &&
      cue === 'eviction_friendly' &&
      !hasEvictionConflict &&
      (rows.length <= 4 || [0, 2, 4, 7, 9].includes(slot));
    const secondChanceLine = wantSecondChanceLine
      ? NEUTRAL_SECOND_CHANCE_LINES[idx % NEUTRAL_SECOND_CHANCE_LINES.length]
      : null;

    const verifiedFacts = summarizeVerifiedFactsForPrompt(row);
    const factCount =
      (verifiedFacts.amenities.length > 0 ? 2 : 0) +
      (verifiedFacts.appliances.length > 0 ? 2 : 0) +
      (verifiedFacts.flooring.length > 0 ? 1 : 0) +
      (verifiedFacts.square_footage ? 1 : 0) +
      (verifiedFacts.year_built ? 1 : 0) +
      (verifiedFacts.garage_spaces || verifiedFacts.parking ? 1 : 0) +
      (verifiedFacts.school_district ? 1 : 0) +
      (verifiedFacts.nearby_places.length > 0 ? 2 : 0);
    const wordBand = selectWordCountBandForFactCount(factCount);
    const situationGuidance = buildSituationGuidance(cue, isCuratedShare, secondChanceLine);
    const screeningPolicy: ScreeningPolicy =
      isCuratedShare && cue === 'eviction_friendly'
        ? { eviction_policy: 'case_by_case', broken_lease_policy: 'case_by_case' }
        : { credit_policy: 'flexible_score' };

    const promptLines = [
      'Write an original, highly unique, Fair-Housing-compliant rental listing description in plain text (zero markdown headings, zero asterisks, zero emojis).',
      'CRITICAL DIVERSITY REQUIREMENT: You are writing descriptions for multiple properties in the same city. Every description must sound completely distinct, focusing specifically on this property\'s unique address name, exact bedroom/bathroom count, specific square footage, unique interior features, and distinct neighborhood positioning so no two properties look or read similarly.',
      `WRITING VOICE PERSONA (${persona.id}): Structure = ${persona.format}. Style = ${persona.voice}. Second-chance placement = ${persona.sc_placement}.`,
      `WORD COUNT TARGET: Between ${wordBand.min} and ${wordBand.max} words total.`,
      situationGuidance,
      'STRICT CONTENT & COMPLIANCE RULES (NEVER VIOLATE):',
      '- ONLY mention verified property features, appliances, flooring, systems, and location facts listed below or in SANITIZED_SOURCE.',
      '- Do NOT invent distances (minutes/miles), school ratings, HOA perks, or unconfirmed utilities.',
      '- ZERO voucher wording anywhere: NEVER write "voucher", "Section 8", "HCV", "subsidized", or "housing authority".',
      '- ZERO scary requirements or barriers: NEVER mention credit scores, FICO minimums, income multipliers (3x/2.5x), background checks, criminal history, "applicants must", "tenants must", "strictly prohibited", non-refundable fees, or lease minimums (12-month).',
      '- ZERO rent dollar amounts, ZERO security deposit amounts/terms, ZERO application fee wording ($50), ZERO renters insurance wording, ZERO external portals (Zillow/Realtor/etc.), ZERO phone numbers, emails, or URLs.',
      '- NEVER open with "Welcome to", "Step inside", "Discover", "Nestled", or cliché words like nestled, boasts, oasis, tapestry, symphony, modern convenience, thoughtfully designed, effortless living, anchored by, outfitted with, complemented by, paired with, seamless flow.',
      usedOpeners.size > 0
        ? `- FORBIDDEN 3-WORD OPENERS already used in this list: ${Array.from(usedOpeners).map((o) => `"${o}"`).join(', ')}. Start with a completely fresh opening.`
        : '',
      `- End your final paragraph with this exact closing sentence (after the home & location body): "${assignedCta}"`,
      `VERIFIED_PROPERTY_AND_LOCATION_FACTS: ${JSON.stringify(verifiedFacts)}`,
      sanitized ? `SANITIZED_SOURCE: ${sanitized.slice(0, 1500)}` : '',
    ].filter(Boolean).join('\n');

    let finalDesc = '';
    let modelUsed = 'deterministic_aligned_composer';
    let usedRepair = false;
    let usedFallback = false;
    let validationRes = {
      ok: false,
      blockers: [] as string[],
      warnings: [] as string[],
    };

    if (!opts.skipGemini) {
      const gRes = await generateDescriptionWithGeminiPool(adminClient, {
        prompt: promptLines,
        temperature: 0.35,
        maxOutputTokens: 650,
      });
      lastQuotaStatus = gRes.quotaStatus;
      if (gRes.alertSent) anyAlertSent = true;

      if (gRes.ok && gRes.text) {
        let candidate = scrubManualDescriptionLeaksOnly(stripForbiddenEndingSentencesAndAppendCta(gRes.text.replace(/[*#_`]+/g, ' '), assignedCta)) || stripForbiddenEndingSentencesAndAppendCta(gRes.text, assignedCta);
        let check = validateManualDescription({
          description: candidate,
          originalDescription: rawOriginal,
          peerDescriptions,
          screeningPolicy,
          sourceFacts,
          clientCue: isCuratedShare ? cue : 'default',
        });
        let lint = lintChoiceDescription(candidate, sanitized, 100, { allowVerifiedSpecNumbers: true });

        if (!check.ok || !lint.ok) {
          usedRepair = true;
          const issues = [...check.blockers, ...(lint.ok ? [] : [lint.reason || 'lint_failed'])];
          const repairPrompt = [
            promptLines,
            '',
            'PREVIOUS DRAFT FAILED VALIDATION FOR THESE EXACT REASONS:',
            ...issues.map((x) => `- ${x}`),
            'Rewrite completely to fix EVERY listed issue cleanly while keeping all verified facts and ending with the exact closing sentence.',
          ].join('\n');
          const gRepair = await generateDescriptionWithGeminiPool(adminClient, {
            prompt: repairPrompt,
            temperature: 0.25,
            maxOutputTokens: 650,
          });
          lastQuotaStatus = gRepair.quotaStatus;
          if (gRepair.alertSent) anyAlertSent = true;
          if (gRepair.ok && gRepair.text) {
            candidate = scrubManualDescriptionLeaksOnly(stripForbiddenEndingSentencesAndAppendCta(gRepair.text.replace(/[*#_`]+/g, ' '), assignedCta)) || stripForbiddenEndingSentencesAndAppendCta(gRepair.text, assignedCta);
            check = validateManualDescription({
              description: candidate,
              originalDescription: rawOriginal,
              peerDescriptions,
              screeningPolicy,
              sourceFacts,
              clientCue: isCuratedShare ? cue : 'default',
            });
            lint = lintChoiceDescription(candidate, sanitized, 100, { allowVerifiedSpecNumbers: true });
          }
        }

        if (check.ok && lint.ok) {
          finalDesc = candidate;
          modelUsed = gRes.model || 'gemini-3.5-flash-lite';
          validationRes = { ok: true, blockers: [], warnings: check.warnings };
          geminiCount++;
        }
      }
    }

    if (!finalDesc) {
      usedFallback = true;
      fallbackCount++;
      finalDesc = composeAlignedFallbackDescription({
        row,
        index: idx,
        clientCue: cue,
        isCuratedShare,
        secondChanceLine,
        assignedCta,
      });
      const fbCheck = validateManualDescription({
        description: finalDesc,
        originalDescription: rawOriginal,
        peerDescriptions,
        screeningPolicy,
        sourceFacts,
        clientCue: isCuratedShare ? cue : 'default',
      });
      validationRes = {
        ok: fbCheck.ok,
        blockers: fbCheck.blockers,
        warnings: fbCheck.warnings,
      };
    }

    const opener = finalDesc
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3)
      .join(' ');
    if (opener) usedOpeners.add(opener);
    peerDescriptions.push(finalDesc);

    items.push({
      property_id: pid,
      address: addr,
      description: finalDesc,
      model_used: modelUsed,
      persona_id: persona.id,
      archetype_id: archetype.id,
      validation_ok: validationRes.ok,
      validation_warnings: validationRes.warnings,
      used_repair: usedRepair,
      used_fallback: usedFallback,
      quota_status: lastQuotaStatus,
      alert_sent: anyAlertSent,
    });
  }

  return {
    items,
    gemini_count: geminiCount,
    fallback_count: fallbackCount,
    quota_status: lastQuotaStatus,
    alert_sent: anyAlertSent,
  };
}
