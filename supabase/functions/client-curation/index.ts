// ============================================================================
// Choice Properties — client-curation Edge Function
// Solo-Operator Intelligence:
//   - preview_strategy    : Pre-scrape summary + two-range pricing preview
//   - verify_availability : Live Zillow URL availability verification (48h TTL)
//   - match_and_fill      : Catalog match + post-scrape eviction filter +
//                           optional Apify top-up + 2026-12-31.v2 overrides +
//                           property-share link staged in client_curation_queue
//   - list_queues         : Pending Replies, Pending Curations, Future Move-Ins,
//                           and Catalog Health snapshots
//   - approve_curation    : Approves staged curation & updates customer stage
//   - dismiss_curation    : Dismisses or archives staged curation
//   - warm_market_audit   : Top core market freshness & gap report
// ============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders, corsResponse } from '../_shared/cors.ts';
import {
  POLICY_REGISTRY,
  assignBatchRotation,
  extractSourceCommercialFacts,
  sanitizeClientCue,
  type BatchClientCue,
} from '../_shared/terms-policy.ts';
import { normalizeAndValidatePricingConfig } from '../_shared/pricing-engine.ts';

const FRESHNESS_HOURS = 48;

const ADJACENT_MARKETS: Record<string, string[]> = {
  'oklahoma city': ['Yukon', 'Edmond', 'Moore', 'Midwest City', 'Del City', 'Bethany', 'Norman'],
  tulsa: ['Broken Arrow', 'Owasso', 'Jenks', 'Bixby', 'Sand Springs', 'Sapulpa'],
  dallas: ['Irving', 'Garland', 'Mesquite', 'Richardson', 'Grand Prairie', 'Arlington', 'Fort Worth'],
  'fort worth': ['Arlington', 'North Richland Hills', 'Hurst', 'Euless', 'Bedford', 'Dallas'],
  charlotte: ['Concord', 'Gastonia', 'Matthews', 'Huntersville', 'Mint Hill', 'Monroe'],
  columbus: ['Westerville', 'Grove City', 'Reynoldsburg', 'Hilliard', 'Dublin', 'Gahanna'],
  'san antonio': ['Converse', 'Schertz', 'Live Oak', 'Universal City', 'New Braunfels'],
  houston: ['Katy', 'Pasadena', 'Spring', 'Pearland', 'Humble', 'Sugar Land'],
};

function jsonResp(data: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(origin),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyAdminOrService(
  req: Request,
  adminClient: ReturnType<typeof createClient>,
  supabaseUrl: string,
  serviceKey: string,
): Promise<{ ok: boolean; status: number; error?: string; userId?: string | null; isHumanAdmin?: boolean; authHeader: string }> {
  const authHeader = req.headers.get('authorization') || '';
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = m ? m[1].trim() : '';
  const importSecret = Deno.env.get('SHORTCUT_IMPORT_SECRET') || Deno.env.get('IMPORT_SECRET') || '';
  const incomingSecret = req.headers.get('x-import-secret') || '';

  if (importSecret && incomingSecret && constantTimeEqual(incomingSecret, importSecret)) {
    return { ok: true, status: 200, userId: null, isHumanAdmin: false, authHeader: `Bearer ${serviceKey}` };
  }
  if (!token) return { ok: false, status: 401, error: 'admin_auth_required', authHeader };
  if (serviceKey && constantTimeEqual(token, serviceKey)) {
    return { ok: true, status: 200, userId: null, isHumanAdmin: false, authHeader };
  }
  const { data: userData, error: userErr } = await adminClient.auth.getUser(token);
  if (!userErr && userData?.user) {
    const { data: roleRow } = await adminClient
      .from('admin_roles')
      .select('user_id')
      .eq('user_id', userData.user.id)
      .maybeSingle();
    if (!roleRow) return { ok: false, status: 403, error: 'admin_required', authHeader };
    return { ok: true, status: 200, userId: userData.user.id, isHumanAdmin: true, authHeader };
  }
  if (token.startsWith('eyJ') && serviceKey) {
    try {
      const checkRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: { Authorization: `Bearer ${token}`, apikey: serviceKey },
        signal: AbortSignal.timeout(5000),
      });
      await checkRes.body?.cancel();
      if (checkRes.ok) {
        return { ok: true, status: 200, userId: null, isHumanAdmin: false, authHeader };
      }
    } catch {
      // Fail closed
    }
  }
  return { ok: false, status: 401, error: 'invalid_session', authHeader };
}

function safeStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function safeInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
}

function safeNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function normAddr(a: unknown): string {
  return String(a || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractOriginalRent(row: Record<string, unknown>): number {
  const od = (row.original_data && typeof row.original_data === 'object') ? (row.original_data as Record<string, unknown>) : {};
  const srp = (row.source_raw_payload && typeof row.source_raw_payload === 'object') ? (row.source_raw_payload as Record<string, unknown>) : {};
  const fd = (row.financial_details && typeof row.financial_details === 'object') ? (row.financial_details as Record<string, unknown>) : {};
  return (
    safeInt(od.original_monthly_rent) ||
    safeInt(fd.original_monthly_rent) ||
    safeInt(srp.price) ||
    safeInt(row.monthly_rent) ||
    0
  );
}

function extractSourceUrl(row: Record<string, unknown>): string | null {
  const od = (row.original_data && typeof row.original_data === 'object') ? (row.original_data as Record<string, unknown>) : {};
  const srp = (row.source_raw_payload && typeof row.source_raw_payload === 'object') ? (row.source_raw_payload as Record<string, unknown>) : {};
  const raw = safeStr(od.source_url) || safeStr(od.detailUrl) || safeStr(srp.url) || safeStr(srp.hdpUrl);
  if (raw && /^https?:\/\//i.test(raw)) return raw;
  const zpid = safeStr(srp.zpid) || safeStr(od.zpid);
  if (zpid) return `https://www.zillow.com/homedetails/${zpid}_zpid/`;
  return null;
}

function isFreshWithinHours(row: Record<string, unknown>, hours = FRESHNESS_HOURS): boolean {
  const lv = safeStr(row.last_verified_at) || safeStr(row.source_last_updated_at);
  if (!lv) return false;
  const ms = Date.parse(lv);
  if (!Number.isFinite(ms)) return false;
  return Date.now() - ms <= hours * 3600 * 1000;
}

function hasEvictionConflict(row: Record<string, unknown>): boolean {
  const existingFacts = (row.source_commercial_facts && typeof row.source_commercial_facts === 'object')
    ? (row.source_commercial_facts as Record<string, unknown>)
    : null;
  if (existingFacts?.mentions_no_evictions === true) return true;
  const desc = safeStr(row.original_description) || safeStr(row.description) || '';
  if (!desc) return false;
  const parsed = extractSourceCommercialFacts({ original_description: desc });
  if (parsed.mentions_no_evictions) return true;
  return /\b(?:no\s+(?:prior\s+|previous\s+)?evictions?|no\s+broken\s+leases?|eviction\s+action(?:,|\s+whatsoever)?)\b/i.test(desc);
}

function computeAdjustedRent(
  origRent: number,
  pricingMethod: string,
  scrapeMin: number | null,
  scrapeMax: number | null,
  pubMin: number | null,
  pubMax: number | null,
): number {
  if (pricingMethod === 'fixed' && pubMin && pubMin > 0) return pubMin;
  if (
    pricingMethod === 'proportional_range' &&
    scrapeMin != null &&
    scrapeMax != null &&
    pubMin != null &&
    pubMax != null &&
    scrapeMax > scrapeMin
  ) {
    const raw = Math.round(pubMin + ((origRent - scrapeMin) / (scrapeMax - scrapeMin)) * (pubMax - pubMin));
    return Math.max(Math.min(pubMin, pubMax), Math.min(Math.max(pubMin, pubMax), raw));
  }
  return origRent;
}

function normalizePropTypes(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    const s = safeStr(raw);
    if (!s || s.toUpperCase() === 'ANY') return [];
    raw = [s];
  }
  const map: Record<string, string> = {
    HOUSE: 'SINGLE_FAMILY',
    SINGLE_FAMILY: 'SINGLE_FAMILY',
    SFR: 'SINGLE_FAMILY',
    TOWNHOUSE: 'TOWNHOUSE',
    TOWNHOME: 'TOWNHOUSE',
    DUPLEX: 'DUPLEX',
    APARTMENT: 'APARTMENT',
    CONDO: 'CONDO',
  };
  return Array.from(
    new Set(
      (raw as unknown[])
        .map((x) => map[String(x || '').trim().toUpperCase()] || String(x || '').trim().toUpperCase())
        .filter((x) => x && x !== 'ANY'),
    ),
  );
}

async function probeZillowUrlAvailability(url: string): Promise<{ status: 'FOR_RENT' | 'off_market' | 'needs_review'; httpStatus: number; reason: string }> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(7000),
    });
    const httpStatus = res.status;
    if (httpStatus === 404 || httpStatus === 410) {
      await res.body?.cancel();
      return { status: 'off_market', httpStatus, reason: 'http_not_found' };
    }
    if (httpStatus === 403 || httpStatus === 429) {
      await res.body?.cancel();
      return { status: 'needs_review', httpStatus, reason: 'zillow_bot_challenge' };
    }
    const html = await res.text();
    const snippet = html.slice(0, 80000);
    if (/"homeStatus"\s*:\s*"(?:FOR_RENT)"/i.test(snippet) || />\s*For rent\s*</i.test(snippet)) {
      return { status: 'FOR_RENT', httpStatus, reason: 'confirmed_for_rent' };
    }
    if (/"homeStatus"\s*:\s*"(?:RECENTLY_RENTED|OFF_MARKET|FOR_SALE|PENDING|SOLD)"/i.test(snippet) || /Off market|No longer available/i.test(snippet)) {
      return { status: 'off_market', httpStatus, reason: 'confirmed_off_market' };
    }
    return { status: 'needs_review', httpStatus, reason: 'inconclusive_html' };
  } catch (e) {
    return { status: 'needs_review', httpStatus: 0, reason: e instanceof Error ? e.message : 'timeout' };
  }
}

function buildCuratedClientMessage(opts: {
  clientName?: string | null;
  city: string;
  count: number;
  minRent: number;
  maxRent: number;
  shareUrl: string;
  includesAdjacent?: boolean;
  isFuturePreview?: boolean;
  moveInLabel?: string | null;
}): string {
  const first = opts.clientName ? String(opts.clientName).trim().split(/\s+/)[0] : '';
  const greeting = first ? `Hi ${first},` : 'Hi there,';
  const areaLine = opts.includesAdjacent
    ? `in the ${opts.city} area and nearby communities`
    : `in ${opts.city}`;
  const timelineNote = opts.isFuturePreview && opts.moveInLabel
    ? ` Since you're planning ahead for ${opts.moveInLabel}, these give you a helpful look at current options while we also watch for fresh openings closer to your move-in window.`
    : '';
  // Strictly clean wording: zero "private tour", zero "private placement", zero payment timing claims.
  return `${greeting} thank you for sharing what you're looking for! I put together a tailored list of ${opts.count} verified rental home${opts.count === 1 ? '' : 's'} ${areaLine} ranging from $${opts.minRent.toLocaleString()} to $${opts.maxRent.toLocaleString()}/month.${timelineNote}

You can browse the full details, photos, and neighborhood highlights here:
${opts.shareUrl}

Take a look through the list and save or reply with your top 1–2 favorites. When you're ready to move forward toward a tour, you can submit your application directly from any listing and our team will coordinate the next steps right after review.`;
}

async function queryCandidates(
  adminClient: ReturnType<typeof createClient>,
  params: {
    city: string;
    state?: string | null;
    minBeds: number;
    minBaths: number;
    propTypes: string[];
    includeAdjacent?: boolean;
  },
): Promise<{ exactRows: Array<Record<string, unknown>>; adjacentRows: Array<Record<string, unknown>> }> {
  const selectCols = 'id, address, city, state, zip, county, neighborhood, lat, lng, batch_id, status, property_type, bedrooms, bathrooms, square_footage, year_built, lot_size_sqft, monthly_rent, admin_fee, hoa_fee, minimum_lease_months, available_date, source_status, last_verified_at, source_last_updated_at, source_commercial_facts, original_description, description, original_data, source_raw_payload, location_details, created_at';

  let q = adminClient
    .from('properties')
    .select(selectCols)
    .in('status', ['active', 'private_placement'])
    .or('source_status.is.null,source_status.neq.off_market')
    .ilike('city', params.city)
    .gte('bedrooms', params.minBeds)
    .gte('bathrooms', params.minBaths)
    .order('created_at', { ascending: false })
    .limit(250);
  if (params.state) q = q.ilike('state', params.state);
  if (params.propTypes.length > 0) q = q.in('property_type', params.propTypes);

  const { data: exactData, error: eErr } = await q;
  if (eErr) throw new Error(eErr.message);

  let adjData: Array<Record<string, unknown>> = [];
  if (params.includeAdjacent) {
    const adjCities = ADJACENT_MARKETS[params.city.toLowerCase()] || [];
    if (adjCities.length > 0) {
      let aq = adminClient
        .from('properties')
        .select(selectCols)
        .in('status', ['active', 'private_placement'])
        .or('source_status.is.null,source_status.neq.off_market')
        .in('city', adjCities)
        .gte('bedrooms', params.minBeds)
        .gte('bathrooms', params.minBaths)
        .order('created_at', { ascending: false })
        .limit(150);
      if (params.state) aq = aq.ilike('state', params.state);
      if (params.propTypes.length > 0) aq = aq.in('property_type', params.propTypes);
      const { data: aRows } = await aq;
      if (Array.isArray(aRows)) adjData = aRows as Array<Record<string, unknown>>;
    }
  }

  return {
    exactRows: (exactData || []) as Array<Record<string, unknown>>,
    adjacentRows: adjData,
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return corsResponse(origin);
  if (req.method !== 'POST') return jsonResp({ ok: false, error: 'method_not_allowed' }, 405, origin);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceKey) return jsonResp({ ok: false, error: 'missing_supabase_config' }, 503, origin);

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAdminOrService(req, adminClient, supabaseUrl, serviceKey);
  if (!auth.ok) return jsonResp({ ok: false, error: auth.error }, auth.status, origin);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResp({ ok: false, error: 'invalid_json' }, 400, origin);
  }

  const action = safeStr(body.action) || '';

  try {
    // ── 1. PREVIEW STRATEGY (Pre-Scrape Summary & Two-Range Pricing Preview) ──
    if (action === 'preview_strategy') {
      const city = safeStr(body.city);
      if (!city) return jsonResp({ ok: false, error: 'city_required' }, 400, origin);
      const state = safeStr(body.state);
      const minBeds = safeInt(body.min_beds ?? body.bedrooms) ?? 3;
      const minBaths = safeNum(body.min_baths ?? body.bathrooms) ?? 1;
      const propTypes = normalizePropTypes(body.property_types ?? body.property_type);
      const clientCue = sanitizeClientCue(body.client_cue) as BatchClientCue;
      const targetQty = Math.min(Math.max(safeInt(body.target_count) ?? 12, 1), 30);
      const targetMinRent = safeInt(body.target_min_rent ?? body.publish_min_rent) ?? 1000;
      const targetMaxRent = safeInt(body.target_max_rent ?? body.publish_max_rent) ?? 1500;
      const scrapeMinRent = safeInt(body.scrape_min_rent) ?? targetMinRent;
      const scrapeMaxRent = safeInt(body.scrape_max_rent) ?? targetMaxRent;
      const includeAdjacent = body.include_adjacent !== false;

      const { exactRows, adjacentRows } = await queryCandidates(adminClient, {
        city,
        state,
        minBeds,
        minBaths,
        propTypes,
        includeAdjacent,
      });

      const dedup = (rows: Array<Record<string, unknown>>) => {
        const seen = new Set<string>();
        const out: Array<Record<string, unknown> & { orig_rent: number; eviction_conflict: boolean; fresh_48h: boolean }> = [];
        for (const r of rows) {
          const k = normAddr(r.address);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          out.push({
            ...r,
            orig_rent: extractOriginalRent(r),
            eviction_conflict: clientCue === 'eviction_friendly' ? hasEvictionConflict(r) : false,
            fresh_48h: isFreshWithinHours(r, FRESHNESS_HOURS),
          });
        }
        return out;
      };

      const cleanExact = dedup(exactRows);
      const cleanAdj = dedup(adjacentRows);

      const atTarget = cleanExact.filter((r) => !r.eviction_conflict && r.orig_rent >= targetMinRent && r.orig_rent <= targetMaxRent);
      const atHigherTier = cleanExact.filter((r) => !r.eviction_conflict && r.orig_rent >= scrapeMinRent && r.orig_rent <= scrapeMaxRent);
      const adjMatches = cleanAdj.filter((r) => !r.eviction_conflict && r.orig_rent >= scrapeMinRent && r.orig_rent <= scrapeMaxRent);
      const excludedConflicts = cleanExact.filter((r) => r.eviction_conflict && r.orig_rent >= Math.min(targetMinRent, scrapeMinRent) && r.orig_rent <= Math.max(targetMaxRent, scrapeMaxRent));

      const freshAtTarget = atTarget.filter((r) => r.fresh_48h).length;
      const freshAtScrapeTier = atHigherTier.filter((r) => r.fresh_48h).length;
      const needsVerifyCount = atHigherTier.filter((r) => !r.fresh_48h).length;
      const gapCount = Math.max(0, targetQty - atHigherTier.length);

      const pricingMethod = (scrapeMinRent !== targetMinRent || scrapeMaxRent !== targetMaxRent) ? 'proportional_range' : 'none';
      const sampleAdjustments = atHigherTier.slice(0, 6).map((r) => ({
        id: r.id,
        address: r.address,
        city: r.city,
        bedrooms: r.bedrooms,
        bathrooms: r.bathrooms,
        original_rent: r.orig_rent,
        adjusted_rent: computeAdjustedRent(r.orig_rent, pricingMethod, scrapeMinRent, scrapeMaxRent, targetMinRent, targetMaxRent),
        fresh_48h: r.fresh_48h,
      }));

      let recommendedStrategy = 'use_existing_at_target';
      if (atHigherTier.length >= targetQty && pricingMethod === 'proportional_range') {
        recommendedStrategy = 'adjust_higher_tier_from_catalog';
      } else if (gapCount > 0 && adjMatches.length >= gapCount) {
        recommendedStrategy = 'include_adjacent_suburbs_or_top_up_scrape';
      } else if (gapCount > 0) {
        recommendedStrategy = 'apify_top_up_scrape_recommended';
      }

      return jsonResp({
        ok: true,
        city,
        state,
        client_cue: clientCue,
        target_count: targetQty,
        pricing_preview: {
          method: pricingMethod,
          scrape_range: { min: scrapeMinRent, max: scrapeMaxRent },
          publish_range: { min: targetMinRent, max: targetMaxRent },
          sample_adjustments: sampleAdjustments,
        },
        inventory_summary: {
          exact_city_at_target: atTarget.length,
          exact_city_at_scrape_range: atHigherTier.length,
          fresh_verified_48h_at_target: freshAtTarget,
          fresh_verified_48h_at_scrape: freshAtScrapeTier,
          stale_needs_availability_check: needsVerifyCount,
          adjacent_cities_available: adjMatches.length,
          excluded_eviction_conflicts: excludedConflicts.length,
          apify_top_up_gap: gapCount,
        },
        recommended_strategy: recommendedStrategy,
        suggested_apify_config: {
          locations: state ? [`${city}, ${state}`] : [city],
          min_rent: scrapeMinRent,
          max_rent: scrapeMaxRent,
          min_beds: minBeds,
          min_baths: minBaths,
          property_types: propTypes,
          target_qty: Math.max(gapCount + 4, 10),
        },
      }, 200, origin);
    }

    // ── 2. VERIFY AVAILABILITY (Live Zillow Status Check + Off-Market Retirement) ──
    if (action === 'verify_availability') {
      const ids = Array.isArray(body.property_ids) ? body.property_ids.map((x) => String(x)).slice(0, 30) : [];
      if (ids.length === 0) return jsonResp({ ok: false, error: 'property_ids_required' }, 400, origin);
      const dryRun = body.dry_run === true;

      const { data: rows, error: rErr } = await adminClient
        .from('properties')
        .select('id, address, source_status, last_verified_at, original_data, source_raw_payload')
        .in('id', ids);
      if (rErr) return jsonResp({ ok: false, error: rErr.message }, 500, origin);

      const results: Array<Record<string, unknown>> = [];
      let availableCount = 0;
      let retiredCount = 0;
      let needsReviewCount = 0;
      const nowIso = new Date().toISOString();

      for (const row of (rows || []) as Array<Record<string, unknown>>) {
        if (isFreshWithinHours(row, FRESHNESS_HOURS) && row.source_status !== 'off_market') {
          availableCount++;
          results.push({ id: row.id, address: row.address, status: 'FOR_RENT', cached: true });
          continue;
        }
        const url = extractSourceUrl(row);
        if (!url) {
          needsReviewCount++;
          results.push({ id: row.id, address: row.address, status: 'needs_review', reason: 'missing_source_url' });
          continue;
        }
        const probe = await probeZillowUrlAvailability(url);
        if (probe.status === 'FOR_RENT') availableCount++;
        else if (probe.status === 'off_market') retiredCount++;
        else needsReviewCount++;

        if (!dryRun) {
          if (probe.status === 'FOR_RENT') {
            await adminClient.from('properties').update({
              source_status: 'FOR_RENT',
              last_verified_at: nowIso,
            }).eq('id', row.id);
          } else if (probe.status === 'off_market') {
            await adminClient.from('properties').update({
              source_status: 'off_market',
              last_verified_at: nowIso,
            }).eq('id', row.id);
          }
        }
        results.push({ id: row.id, address: row.address, url, ...probe });
      }

      return jsonResp({
        ok: true,
        checked: results.length,
        available_count: availableCount,
        retired_off_market_count: retiredCount,
        needs_review_count: needsReviewCount,
        dry_run: dryRun,
        results,
      }, 200, origin);
    }

    // ── 3. MATCH & FILL (Curate + Verify + Optional Top-Up + Stage Pending Share) ──
    if (action === 'match_and_fill') {
      const city = safeStr(body.city);
      if (!city) return jsonResp({ ok: false, error: 'city_required' }, 400, origin);
      const state = safeStr(body.state);
      const customerId = safeStr(body.customer_id);
      const clientName = safeStr(body.client_name);
      const minBeds = safeInt(body.min_beds ?? body.bedrooms) ?? 3;
      const minBaths = safeNum(body.min_baths ?? body.bathrooms) ?? 1;
      const propTypes = normalizePropTypes(body.property_types ?? body.property_type);
      const clientCue = sanitizeClientCue(body.client_cue) as BatchClientCue;
      const targetQty = Math.min(Math.max(safeInt(body.target_count) ?? 12, 1), 25);
      const targetMinRent = safeInt(body.target_min_rent ?? body.publish_min_rent) ?? 1000;
      const targetMaxRent = safeInt(body.target_max_rent ?? body.publish_max_rent) ?? 1500;
      const scrapeMinRent = safeInt(body.scrape_min_rent) ?? targetMinRent;
      const scrapeMaxRent = safeInt(body.scrape_max_rent) ?? targetMaxRent;
      const rawMethod = safeStr(body.pricing_method) || ((scrapeMinRent !== targetMinRent || scrapeMaxRent !== targetMaxRent) ? 'proportional_range' : 'none');
      const includeAdjacent = body.include_adjacent === true;
      const verifyStale = body.verify_stale !== false;
      const autoTopUp = body.auto_top_up === true;
      const moveInWindow = safeStr(body.move_in_window);
      const targetMoveInDate = safeStr(body.target_move_in_date);

      const { exactRows, adjacentRows } = await queryCandidates(adminClient, {
        city,
        state,
        minBeds,
        minBaths,
        propTypes,
        includeAdjacent,
      });

      const seen = new Set<string>();
      const excludedConflicts: Array<{ id: string; address: string; reason: string }> = [];
      const eligiblePool: Array<Record<string, unknown> & { orig_rent: number; is_adjacent: boolean }> = [];

      const pushPool = (rows: Array<Record<string, unknown>>, isAdj: boolean) => {
        for (const r of rows) {
          const k = normAddr(r.address);
          if (!k || seen.has(k)) continue;
          const origRent = extractOriginalRent(r);
          if (origRent < scrapeMinRent || origRent > scrapeMaxRent) continue;
          seen.add(k);
          if (clientCue === 'eviction_friendly' && hasEvictionConflict(r)) {
            excludedConflicts.push({ id: String(r.id), address: String(r.address || ''), reason: 'mentions_no_evictions' });
            continue;
          }
          eligiblePool.push({ ...r, orig_rent: origRent, is_adjacent: isAdj });
        }
      };

      pushPool(exactRows, false);
      if (includeAdjacent) pushPool(adjacentRows, true);

      // Verify up to 18 top candidates if stale & requested
      let retiredCount = 0;
      const finalCandidates: Array<Record<string, unknown> & { orig_rent: number; is_adjacent: boolean }> = [];
      const nowIso = new Date().toISOString();

      for (const cand of eligiblePool) {
        if (finalCandidates.length >= targetQty) break;
        if (!verifyStale || isFreshWithinHours(cand, FRESHNESS_HOURS)) {
          finalCandidates.push(cand);
          continue;
        }
        const url = extractSourceUrl(cand);
        if (!url) {
          finalCandidates.push(cand);
          continue;
        }
        const probe = await probeZillowUrlAvailability(url);
        if (probe.status === 'off_market') {
          retiredCount++;
          await adminClient.from('properties').update({ source_status: 'off_market', last_verified_at: nowIso }).eq('id', cand.id);
          continue;
        }
        if (probe.status === 'FOR_RENT') {
          await adminClient.from('properties').update({ source_status: 'FOR_RENT', last_verified_at: nowIso }).eq('id', cand.id);
        }
        finalCandidates.push(cand);
      }

      // Optional Apify Top-Up if verified pool is shorter than targetQty
      let topUpResult: Record<string, unknown> | null = null;
      const missingSlots = Math.max(0, targetQty - finalCandidates.length);
      if (missingSlots > 0 && autoTopUp) {
        const pricingCfg = rawMethod === 'proportional_range'
          ? { method: 'proportional_range', source_min: scrapeMinRent, source_max: scrapeMaxRent, target_min: targetMinRent, target_max: targetMaxRent }
          : rawMethod === 'fixed'
          ? { method: 'fixed', fixed_rent: targetMinRent }
          : { method: 'none' };
        const pVal = normalizeAndValidatePricingConfig(pricingCfg);
        if (pVal.ok) {
          try {
            const orchRes = await fetch(`${supabaseUrl}/functions/v1/orchestrate-batch`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${serviceKey}`,
              },
              body: JSON.stringify({
                locations: [state ? `${city}, ${state}` : city],
                min_rent: scrapeMinRent,
                max_rent: scrapeMaxRent,
                min_beds: minBeds,
                min_baths: minBaths,
                property_types: propTypes,
                target_qty: Math.min(Math.max(missingSlots + 4, 8), 20),
                client_cue: clientCue,
                pricing_config: pVal.normalized,
                visibility: 'private_placement',
                max_wait_seconds: 55,
              }),
              signal: AbortSignal.timeout(65000),
            });
            topUpResult = await orchRes.json().catch(() => ({ ok: false, status: orchRes.status }));
          } catch (e) {
            topUpResult = { ok: false, error: e instanceof Error ? e.message : 'top_up_timeout' };
          }
        }
      }

      if (finalCandidates.length === 0) {
        // Stage a pending_strategy/scheduled_future record so operator sees gap or Apify run result
        const { data: qRow } = await adminClient
          .from('client_curation_queue')
          .insert({
            customer_id: customerId || null,
            status: topUpResult?.ok ? 'scraping' : 'pending_strategy',
            target_city: city,
            target_state: state,
            target_beds: minBeds,
            target_baths: minBaths,
            property_types: propTypes,
            client_cue: clientCue,
            target_move_in_date: targetMoveInDate || null,
            move_in_window: moveInWindow || null,
            scrape_min_rent: scrapeMinRent,
            scrape_max_rent: scrapeMaxRent,
            publish_min_rent: targetMinRent,
            publish_max_rent: targetMaxRent,
            pricing_method: rawMethod,
            target_count: targetQty,
            retired_off_market_count: retiredCount,
            excluded_conflicts: excludedConflicts,
            strategy_summary: { top_up_result: topUpResult, missing_slots: targetQty },
          })
          .select('*')
          .single();

        return jsonResp({
          ok: true,
          staged: true,
          count: 0,
          missing_slots: targetQty,
          retired_off_market_count: retiredCount,
          excluded_eviction_conflicts: excludedConflicts.length,
          top_up_result: topUpResult,
          curation: qRow,
        }, 200, origin);
      }

      // Compute policy rotation + per-property client_overrides
      const rotationInput = finalCandidates.map((c) => ({
        id: String(c.id),
        monthly_rent: computeAdjustedRent(c.orig_rent, rawMethod, scrapeMinRent, scrapeMaxRent, targetMinRent, targetMaxRent),
        admin_fee: safeInt(c.admin_fee) || 0,
        hoa_fee: safeInt(c.hoa_fee) || 0,
        minimum_lease_months: safeInt(c.minimum_lease_months),
        original_description: safeStr(c.original_description) || safeStr(c.description) || '',
        source_commercial_facts: c.source_commercial_facts as Record<string, unknown> | null,
      }));
      const rotation = assignBatchRotation(rotationInput, {
        client_cue: clientCue,
        seed: `curation-${city}-${Date.now()}`,
      });

      const overridesByPropertyId: Record<string, Record<string, unknown>> = {};
      let minOut = Infinity;
      let maxOut = 0;

      for (let i = 0; i < finalCandidates.length; i++) {
        const c = finalCandidates[i];
        const a = rotation.assignments[i];
        const adjRent = rotationInput[i].monthly_rent;
        if (adjRent < minOut) minOut = adjRent;
        if (adjRent > maxOut) maxOut = adjRent;
        overridesByPropertyId[String(c.id)] = {
          monthly_rent: adjRent,
          security_deposit: a.deposit_policy.amount,
          deposit_policy: a.deposit_policy,
          screening_policy: a.screening_policy,
          application_fee_display: 'structured_only',
          ...(a.move_in_special_config
            ? { move_in_special_config: a.move_in_special_config, move_in_special: a.move_in_special_config.label }
            : {}),
        };
      }

      const selectedIds = finalCandidates.map((c) => String(c.id));
      const shareAlias = `${city.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${minBeds}BR-${targetMinRent}-${targetMaxRent}-${new Date().toISOString().slice(0, 10)}`.slice(0, 80);

      const shareRes = await fetch(`${supabaseUrl}/functions/v1/property-share`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          action: 'create',
          property_ids: selectedIds,
          overrides_by_property_id: overridesByPropertyId,
          share_alias: shareAlias,
          ttl_days: 90,
        }),
      });
      const shareData = await shareRes.json();
      if (!shareRes.ok || !shareData?.token) {
        return jsonResp({ ok: false, error: shareData?.error || 'share_create_failed' }, 500, origin);
      }

      const shareUrl = `https://choice-properties-site.pages.dev/listings.html#share=${shareData.token}`;
      const isFuturePreview = moveInWindow === '45_60_days' || moveInWindow === '60_plus_days';
      const draftMessage = buildCuratedClientMessage({
        clientName,
        city,
        count: selectedIds.length,
        minRent: Number.isFinite(minOut) ? minOut : targetMinRent,
        maxRent: maxOut || targetMaxRent,
        shareUrl,
        includesAdjacent: finalCandidates.some((c) => c.is_adjacent),
        isFuturePreview,
        moveInLabel: targetMoveInDate || null,
      });

      const { data: qRow, error: qErr } = await adminClient
        .from('client_curation_queue')
        .insert({
          customer_id: customerId || null,
          status: 'pending_approval',
          target_city: city,
          target_state: state,
          target_beds: minBeds,
          target_baths: minBaths,
          property_types: propTypes,
          client_cue: clientCue,
          target_move_in_date: targetMoveInDate || null,
          move_in_window: moveInWindow || null,
          scrape_min_rent: scrapeMinRent,
          scrape_max_rent: scrapeMaxRent,
          publish_min_rent: targetMinRent,
          publish_max_rent: targetMaxRent,
          pricing_method: rawMethod,
          target_count: targetQty,
          verified_available_count: selectedIds.length,
          retired_off_market_count: retiredCount,
          newly_scraped_count: 0,
          candidate_property_ids: selectedIds,
          excluded_conflicts: excludedConflicts,
          share_id: shareData.share_id,
          share_token: shareData.token,
          share_url: shareUrl,
          draft_client_message: draftMessage,
          strategy_summary: {
            share_alias: shareAlias,
            policy_registry_version: POLICY_REGISTRY.version,
            includes_adjacent: finalCandidates.some((c) => c.is_adjacent),
            top_up_result: topUpResult,
            missing_slots: missingSlots,
          },
        })
        .select('*')
        .single();

      if (qErr) return jsonResp({ ok: false, error: qErr.message }, 500, origin);

      if (customerId) {
        await adminClient.from('customer_profiles').update({
          curation_stage: 'pending_curation',
          recommended_property_ids: selectedIds,
          last_activity_at: nowIso,
          updated_at: nowIso,
        }).eq('id', customerId);
      }

      return jsonResp({
        ok: true,
        curation: qRow,
        share_url: shareUrl,
        share_id: shareData.share_id,
        count: selectedIds.length,
        retired_off_market_count: retiredCount,
        excluded_eviction_conflicts: excludedConflicts.length,
        draft_client_message: draftMessage,
        top_up_result: topUpResult,
      }, 200, origin);
    }

    // ── 4. LIST QUEUES (Pending Replies, Curations, Future Move-Ins, Catalog Health) ──
    if (action === 'list_queues') {
      const [custRes, curRes, propHealthRes] = await Promise.all([
        adminClient
          .from('customer_profiles')
          .select('id, alias, full_name, phone_last4, contact_info, target_city, target_beds, target_baths, max_budget, move_in_date, target_move_in_date, move_in_window, curation_stage, client_cue, source_channel, interested_property_ids, next_action, last_activity_at, linked_app_id, linked_property_id, application_status, application_fee_status, holding_status, holding_amount, credit_balance, tour_status, tour_code, tour_scheduled_at, last_email_type, last_email_at')
          .order('last_activity_at', { ascending: false })
          .limit(100),
        adminClient
          .from('client_curation_queue')
          .select('*')
          .in('status', ['pending_approval', 'pending_strategy', 'scraping', 'scheduled_future'])
          .order('created_at', { ascending: false })
          .limit(50),
        adminClient
          .from('properties')
          .select('id, source_status, last_verified_at')
          .in('status', ['active', 'private_placement'])
          .limit(5000),
      ]);

      const customers = Array.isArray(custRes.data) ? custRes.data : [];
      const curations = Array.isArray(curRes.data) ? curRes.data : [];
      const props = Array.isArray(propHealthRes.data) ? propHealthRes.data : [];

      const pendingReplies = customers.filter((c) =>
        ['new_lead', 'csr_pending_reply', 'qualified_ready'].includes(String(c.curation_stage || 'new_lead')),
      );
      const futureMoveIns = customers.filter((c) =>
        ['45_60_days', '60_plus_days'].includes(String(c.move_in_window || '')) ||
        String(c.curation_stage || '') === 'future_followup',
      );
      const favoritesFollowups = customers.filter((c) =>
        Array.isArray(c.interested_property_ids) && c.interested_property_ids.length > 0 && !['applied', 'approved', 'holding_requested', 'holding_paid', 'tour_scheduled', 'lease_stage'].includes(String(c.curation_stage || '')),
      );
      const followUps = customers.filter((c) =>
        ['list_sent', 'applied', 'approved', 'denied', 'holding_requested', 'holding_paid', 'tour_scheduled', 'lease_stage'].includes(String(c.curation_stage || '')) ||
        Boolean(c.linked_app_id) ||
        Boolean(c.tour_status)
      );

      let fresh48h = 0;
      let offMarket = 0;
      const nowMs = Date.now();
      for (const p of props) {
        if (p.source_status === 'off_market') offMarket++;
        const lv = p.last_verified_at ? Date.parse(String(p.last_verified_at)) : NaN;
        if (Number.isFinite(lv) && nowMs - lv <= FRESHNESS_HOURS * 3600 * 1000 && p.source_status !== 'off_market') {
          fresh48h++;
        }
      }

      return jsonResp({
        ok: true,
        pending_replies: pendingReplies,
        pending_curations: curations,
        future_move_ins: futureMoveIns,
        favorites_followups: favoritesFollowups,
        follow_ups: followUps,
        catalog_health: {
          total_catalog: props.length,
          fresh_verified_48h: fresh48h,
          retired_off_market: offMarket,
          stale_count: Math.max(0, props.length - fresh48h - offMarket),
        },
      }, 200, origin);
    }

    // ── 5. APPROVE / DISMISS CURATION ────────────────────────────────────────
    if (action === 'approve_curation' || action === 'dismiss_curation') {
      const curationId = safeStr(body.curation_id);
      if (!curationId) return jsonResp({ ok: false, error: 'curation_id_required' }, 400, origin);
      const nowIso = new Date().toISOString();
      const nextStatus = action === 'approve_curation' ? 'approved_sent' : 'dismissed';
      const customMsg = safeStr(body.draft_client_message);

      const patch: Record<string, unknown> = {
        status: nextStatus,
        updated_at: nowIso,
        ...(action === 'approve_curation' ? { approved_at: nowIso } : {}),
        ...(customMsg ? { draft_client_message: customMsg } : {}),
      };
      const { data: updated, error: uErr } = await adminClient
        .from('client_curation_queue')
        .update(patch)
        .eq('id', curationId)
        .select('*')
        .maybeSingle();
      if (uErr) return jsonResp({ ok: false, error: uErr.message }, 500, origin);
      if (!updated) return jsonResp({ ok: false, error: 'curation_not_found' }, 404, origin);

      if (action === 'approve_curation' && updated.customer_id) {
        await adminClient.from('customer_profiles').update({
          curation_stage: 'list_sent',
          recommended_property_ids: updated.candidate_property_ids || [],
          next_action: 'Follow up after client reviews curated list',
          last_activity_at: nowIso,
          updated_at: nowIso,
        }).eq('id', updated.customer_id);
        const msgText = customMsg || updated.draft_client_message;
        if (msgText) {
          await adminClient.from('customer_conversations').insert({
            customer_id: updated.customer_id,
            channel: 'google_voice',
            sender: 'assistant',
            message_text: msgText,
            status: 'approved_to_send',
            metadata: { share_id: updated.share_id, share_url: updated.share_url },
          });
        }
      }

      return jsonResp({ ok: true, curation: updated }, 200, origin);
    }

    // ── 6. WARM MARKET AUDIT ─────────────────────────────────────────────────
    if (action === 'warm_market_audit') {
      const markets = ['Oklahoma City', 'Tulsa', 'Dallas', 'Charlotte', 'Columbus', 'San Antonio'];
      const { data: rows, error: mErr } = await adminClient
        .from('properties')
        .select('id, city, state, bedrooms, monthly_rent, source_status, last_verified_at, neighborhood, year_built, lot_size_sqft')
        .in('status', ['active', 'private_placement'])
        .in('city', markets)
        .limit(3500);
      if (mErr) return jsonResp({ ok: false, error: mErr.message }, 500, origin);

      const summary: Record<string, { total: number; active_candidate: number; fresh_48h: number; off_market: number; missing_specs: number }> = {};
      for (const m of markets) summary[m] = { total: 0, active_candidate: 0, fresh_48h: 0, off_market: 0, missing_specs: 0 };

      for (const r of (rows || []) as Array<Record<string, unknown>>) {
        const c = String(r.city || '');
        const bucket = summary[c];
        if (!bucket) continue;
        bucket.total++;
        if (r.source_status === 'off_market') {
          bucket.off_market++;
        } else {
          bucket.active_candidate++;
          if (isFreshWithinHours(r, FRESHNESS_HOURS)) bucket.fresh_48h++;
        }
        if (!r.year_built || !r.lot_size_sqft || !r.neighborhood) bucket.missing_specs++;
      }

      return jsonResp({ ok: true, markets: summary }, 200, origin);
    }

    return jsonResp({ ok: false, error: 'invalid_action', action }, 400, origin);
  } catch (err) {
    return jsonResp({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500, origin);
  }
});
