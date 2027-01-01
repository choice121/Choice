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
import {
  resolveUnifiedKeyPool,
  fetchApifyWithFailover,
} from '../_shared/apify-key-pool.ts';
import {
  classifyListingStatus,
  classifyOwnerTier,
  inferCoreStateForCity,
  scoreClientFit,
} from '../_shared/listing-intelligence.ts';
import { getGeminiKeyPoolStatus } from '../_shared/gemini-enrichment-pool.ts';
import {
  generateSituationAwareDescriptions,
  hydrateAndVerifyPropertiesBatch,
} from '../_shared/property-enrichment-sync.ts';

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

function extractZpidFromString(val: unknown): string | null {
  const s = safeStr(val);
  if (!s) return null;
  if (/^\d{5,15}$/.test(s)) return s;
  const m = s.match(/\/(\d{5,15})_zpid/i) || s.match(/\b(\d{5,15})_zpid\b/i);
  return m ? m[1] : null;
}

function extractZpid(row: Record<string, unknown>): string | null {
  const od = (row.original_data && typeof row.original_data === 'object') ? (row.original_data as Record<string, unknown>) : {};
  const srp = (row.source_raw_payload && typeof row.source_raw_payload === 'object') ? (row.source_raw_payload as Record<string, unknown>) : {};
  return (
    extractZpidFromString(row.source_zpid) ||
    extractZpidFromString(row.source_url) ||
    extractZpidFromString(srp.zpid) ||
    extractZpidFromString(od.zpid) ||
    extractZpidFromString(od.source_url) ||
    extractZpidFromString(od.listingUrl) ||
    extractZpidFromString(od.detailUrl) ||
    extractZpidFromString(srp.url) ||
    extractZpidFromString(srp.hdpUrl)
  );
}

function extractSourceUrl(row: Record<string, unknown>): string | null {
  const od = (row.original_data && typeof row.original_data === 'object') ? (row.original_data as Record<string, unknown>) : {};
  const srp = (row.source_raw_payload && typeof row.source_raw_payload === 'object') ? (row.source_raw_payload as Record<string, unknown>) : {};
  const canonicalUrl = safeStr(row.source_url);
  if (canonicalUrl && /^https?:\/\//i.test(canonicalUrl) && !/\/homedetails\/\d+_zpid\/?$/i.test(canonicalUrl)) return canonicalUrl;
  const slugCandidate = safeStr(srp.propertyUrl) || safeStr(od.detailUrl) || safeStr(od.source_url) || safeStr(od.listingUrl) || safeStr(srp.url);
  if (slugCandidate && /^https?:\/\//i.test(slugCandidate) && !/\/homedetails\/\d+_zpid\/?$/i.test(slugCandidate)) return slugCandidate;
  if (canonicalUrl && /^https?:\/\//i.test(canonicalUrl)) return canonicalUrl;
  const canonicalZpid = extractZpidFromString(row.source_zpid);
  if (canonicalZpid) return `https://www.zillow.com/homedetails/${canonicalZpid}_zpid/`;
  const raw = slugCandidate;
  if (raw && /^https?:\/\//i.test(raw)) return raw;
  const hdp = safeStr(srp.hdpUrl);
  if (hdp) {
    if (hdp.startsWith('/')) return `https://www.zillow.com${hdp}`;
    if (/^https?:\/\//i.test(hdp)) return hdp;
  }
  const zpid = extractZpid(row);
  if (zpid) return `https://www.zillow.com/homedetails/${zpid}_zpid/`;
  return null;
}

function normalizeUrlKey(raw: unknown): string {
  const s = safeStr(raw);
  if (!s) return '';
  return s.toLowerCase().split('?')[0].replace(/\/+$/, '');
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
    if (/"homeStatus"\s*:\s*"(?:RECENTLY_RENTED|OFF_MARKET|FOR_SALE|PENDING|SOLD)"/i.test(snippet) || /<span[^>]*>\s*(?:Off market|Sold|Pending)\s*<\/span>/i.test(snippet)) {
      return { status: 'off_market', httpStatus, reason: 'confirmed_off_market' };
    }
    return { status: 'needs_review', httpStatus, reason: 'inconclusive_html' };
  } catch (e) {
    return { status: 'needs_review', httpStatus: 0, reason: e instanceof Error ? e.message : 'timeout' };
  }
}

const OFF_MARKET_HOME_STATUSES = new Set([
  'FOR_SALE',
  'RECENTLY_RENTED',
  'OFF_MARKET',
  'PENDING',
  'SOLD',
  'RECENTLY_SOLD',
]);

async function verifyUrlsViaApifyDetail(
  adminClient: ReturnType<typeof createClient>,
  urls: string[],
  maxWaitSeconds = 60,
): Promise<{
  ok: boolean;
  error?: string;
  runId?: string;
  datasetId?: string;
  usedKeyLabel?: string;
  itemCount: number;
  byZpid: Map<string, { status: 'FOR_RENT' | 'off_market' | 'needs_review'; homeStatus: string | null; rawPrice: number | null; url: string | null }>;
  byUrl: Map<string, { status: 'FOR_RENT' | 'off_market' | 'needs_review'; homeStatus: string | null; rawPrice: number | null; url: string | null }>;
}> {
  const byZpid = new Map<string, { status: 'FOR_RENT' | 'off_market' | 'needs_review'; homeStatus: string | null; rawPrice: number | null; url: string | null }>();
  const byUrl = new Map<string, { status: 'FOR_RENT' | 'off_market' | 'needs_review'; homeStatus: string | null; rawPrice: number | null; url: string | null }>();
  const uniqueUrls = Array.from(new Set(urls.map((u) => safeStr(u)).filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)))));
  if (uniqueUrls.length === 0) return { ok: true, itemCount: 0, byZpid, byUrl };

  const pool = await resolveUnifiedKeyPool(adminClient);
  if (!pool.usableKeys || pool.usableKeys.length === 0) {
    return { ok: false, error: 'no_usable_apify_keys', itemCount: 0, byZpid, byUrl };
  }

  // Start run with waitForFinish=10 (well inside fetchApifyWithFailover's 22s timeout)
  const startRes = await fetchApifyWithFailover({
    adminClient,
    keys: pool.usableKeys,
    method: 'POST',
    path: '/acts/maxcopell~zillow-detail-scraper/runs?waitForFinish=10',
    recordUseOnSuccess: true,
    body: {
      startUrls: uniqueUrls.map((url) => ({ url })),
      propertyStatus: 'FOR_RENT',
      extractBuildingUnits: 'disabled',
    },
  });

  if (!startRes.ok || !startRes.usedKey) {
    return { ok: false, error: startRes.error || `apify_start_failed_${startRes.status}`, itemCount: 0, byZpid, byUrl };
  }

  const runData = (startRes.data?.data && typeof startRes.data.data === 'object')
    ? (startRes.data.data as Record<string, unknown>)
    : {};
  const runId = safeStr(runData.id) || '';
  const datasetId = safeStr(runData.defaultDatasetId) || '';
  let runStatus = String(runData.status || '').toUpperCase();
  const token = startRes.usedKey.token;

  if (!runId || !datasetId) {
    return { ok: false, error: 'apify_missing_run_or_dataset', itemCount: 0, byZpid, byUrl };
  }

  const deadline = Date.now() + Math.min(Math.max(maxWaitSeconds, 15), 90) * 1000;
  while (runStatus && !['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(runStatus) && Date.now() < deadline) {
    try {
      const pollRes = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}?waitForFinish=10`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!pollRes.ok) {
        await pollRes.body?.cancel();
        break;
      }
      const pj = await pollRes.json();
      runStatus = String(pj?.data?.status || runStatus).toUpperCase();
    } catch {
      break;
    }
  }

  let statusMessage: string | null = safeStr(runData.statusMessage);
  if (runStatus !== 'SUCCEEDED') {
    try {
      const mRes = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (mRes.ok) {
        const mj = await mRes.json();
        statusMessage = safeStr(mj?.data?.statusMessage) || statusMessage;
      } else {
        await mRes.body?.cancel();
      }
    } catch {
      // ignore metadata lookup failure
    }
    let logTail: string | null = null;
    try {
      const lRes = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}/log?stream=false`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (lRes.ok) {
        const lText = await lRes.text();
        logTail = lText.slice(-500);
      } else {
        await lRes.body?.cancel();
      }
    } catch {
      // ignore log lookup failure
    }
    return {
      ok: false,
      error: `apify_run_${(runStatus || 'timeout').toLowerCase()}${statusMessage ? ': ' + statusMessage : (logTail ? ': ' + logTail.replace(/\s+/g, ' ').trim() : '')}`,
      runId,
      datasetId,
      usedKeyLabel: startRes.usedKey.label,
      itemCount: 0,
      byZpid,
      byUrl,
    };
  }

  let items: Array<Record<string, unknown>> = [];
  try {
    const dsRes = await fetch(
      `https://api.apify.com/v2/datasets/${encodeURIComponent(datasetId)}/items?format=json&clean=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!dsRes.ok) {
      await dsRes.body?.cancel();
      return { ok: false, error: `apify_dataset_http_${dsRes.status}`, runId, datasetId, usedKeyLabel: startRes.usedKey.label, itemCount: 0, byZpid, byUrl };
    }
    const parsed = await dsRes.json();
    if (Array.isArray(parsed)) items = parsed as Array<Record<string, unknown>>;
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'apify_dataset_fetch_failed', runId, datasetId, usedKeyLabel: startRes.usedKey.label, itemCount: 0, byZpid, byUrl };
  }

  for (const item of items) {
    const hdpInfo = (item.hdpData && typeof item.hdpData === 'object' && (item.hdpData as Record<string, unknown>).homeInfo && typeof (item.hdpData as Record<string, unknown>).homeInfo === 'object')
      ? ((item.hdpData as Record<string, unknown>).homeInfo as Record<string, unknown>)
      : {};
    const homeStatusRaw =
      safeStr(item.listingStatus) ||
      safeStr(item.keystoneHomeStatus) ||
      safeStr(item.homeStatus) ||
      safeStr(hdpInfo.homeStatus) ||
      safeStr(item.status) ||
      null;
    const lpPreview = (item.listingPrice && typeof item.listingPrice === 'object')
      ? safeInt((item.listingPrice as Record<string, unknown>).amount)
      : null;
    const pricePreview = lpPreview ?? safeInt(item.price) ?? safeInt(hdpInfo.price);
    const status = classifyListingStatus(homeStatusRaw, {
      isForRent: item.isForRent === true,
      livePrice: pricePreview,
    });
    const hsNorm = homeStatusRaw ? homeStatusRaw.toUpperCase() : null;

    const itemUrl =
      safeStr(item.propertyUrl) ||
      safeStr(item.url) ||
      safeStr(item.detailUrl) ||
      (safeStr(item.hdpUrl) ? `https://www.zillow.com${safeStr(item.hdpUrl)}` : null);
    const inputUrl = safeStr(item.addressOrUrlFromInput);
    const zpid =
      extractZpidFromString(item.zpid) ||
      extractZpidFromString(hdpInfo.zpid) ||
      extractZpidFromString(itemUrl) ||
      extractZpidFromString(inputUrl);
    const lpObj = (item.listingPrice && typeof item.listingPrice === 'object')
      ? (item.listingPrice as Record<string, unknown>)
      : null;
    const rawPrice =
      safeInt(lpObj?.amount) ??
      safeInt(item.price) ??
      safeInt(hdpInfo.price);
    const entry = { status, homeStatus: homeStatusRaw || hsNorm, rawPrice, url: itemUrl || inputUrl };
    if (zpid) byZpid.set(zpid, entry);
    const urlKey = normalizeUrlKey(itemUrl);
    if (urlKey) byUrl.set(urlKey, entry);
    const inputUrlKey = normalizeUrlKey(inputUrl);
    if (inputUrlKey) byUrl.set(inputUrlKey, entry);
  }

  return {
    ok: true,
    runId,
    datasetId,
    usedKeyLabel: startRes.usedKey.label,
    itemCount: items.length,
    byZpid,
    byUrl,
  };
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
  const selectCols = 'id, address, city, state, zip, county, neighborhood, lat, lng, batch_id, status, property_type, bedrooms, bathrooms, square_footage, year_built, lot_size_sqft, monthly_rent, previous_rent, price_changed_at, admin_fee, hoa_fee, minimum_lease_months, available_date, source_status, source_zpid, source_url, availability_state, availability_checked_at, last_verified_at, source_last_updated_at, source_commercial_facts, poster_category, owner_confidence_score, is_owner_landlord, poster_company_name, enrichment_score, bad_geocode_flag, original_description, description, original_data, source_raw_payload, location_details, created_at';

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
  const effectiveState = params.state || inferCoreStateForCity(params.city);
  if (effectiveState) q = q.ilike('state', effectiveState);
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
      if (effectiveState) aq = aq.ilike('state', effectiveState);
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

    // ── 2. VERIFY AVAILABILITY (Apify Detail JSON Default + Off-Market Retirement) ──
    if (action === 'verify_availability') {
      const ids = Array.isArray(body.property_ids) ? body.property_ids.map((x) => String(x)).slice(0, 30) : [];
      if (ids.length === 0) return jsonResp({ ok: false, error: 'property_ids_required' }, 400, origin);
      const dryRun = body.dry_run === true;
      const force = body.force === true;
      const useApify = body.use_apify !== false;

      const { data: rows, error: rErr } = await adminClient
        .from('properties')
        .select('id, address, monthly_rent, source_status, source_zpid, source_url, availability_state, availability_checked_at, last_verified_at, original_data, source_raw_payload')
        .in('id', ids);
      if (rErr) return jsonResp({ ok: false, error: rErr.message }, 500, origin);

      const results: Array<Record<string, unknown>> = [];
      let availableCount = 0;
      let retiredCount = 0;
      let needsReviewCount = 0;
      const nowIso = new Date().toISOString();
      const staleWithUrl: Array<{ row: Record<string, unknown>; url: string; zpid: string | null }> = [];

      for (const row of (rows || []) as Array<Record<string, unknown>>) {
        if (!force && isFreshWithinHours(row, FRESHNESS_HOURS) && row.source_status !== 'off_market') {
          availableCount++;
          results.push({ id: row.id, address: row.address, status: 'FOR_RENT', cached: true, availability_state: row.availability_state || 'verified_available' });
          continue;
        }
        const url = extractSourceUrl(row);
        if (!url) {
          needsReviewCount++;
          if (!dryRun) {
            await adminClient.from('properties').update({
              availability_state: 'needs_review',
              availability_checked_at: nowIso,
            }).eq('id', row.id);
          }
          results.push({ id: row.id, address: row.address, status: 'needs_review', reason: 'missing_source_url' });
          continue;
        }
        staleWithUrl.push({ row, url, zpid: extractZpid(row) });
      }

      let apifyMeta: Record<string, unknown> | null = null;
      if (staleWithUrl.length > 0 && useApify) {
        const apifyRes = await verifyUrlsViaApifyDetail(
          adminClient,
          staleWithUrl.map((x) => x.url),
          safeInt(body.max_wait_seconds) ?? 60,
        );
        apifyMeta = {
          ok: apifyRes.ok,
          run_id: apifyRes.runId || null,
          dataset_id: apifyRes.datasetId || null,
          item_count: apifyRes.itemCount,
          used_key_label: apifyRes.usedKeyLabel || null,
          error: apifyRes.error || null,
        };
        for (const item of staleWithUrl) {
          const match = (item.zpid ? apifyRes.byZpid.get(item.zpid) : undefined)
            || apifyRes.byUrl.get(normalizeUrlKey(item.url));
          const priorRent = safeInt(item.row.monthly_rent);
          const status: 'FOR_RENT' | 'off_market' | 'needs_review' = match
            ? classifyListingStatus(match.homeStatus, { isForRent: match.status === 'FOR_RENT', livePrice: match.rawPrice, priorRent })
            : 'needs_review';
          const reason = !apifyRes.ok
            ? (apifyRes.error || 'apify_error')
            : !match
            ? 'not_returned_by_detail_actor'
            : (match.homeStatus || status);

          if (status === 'FOR_RENT') availableCount++;
          else if (status === 'off_market') retiredCount++;
          else needsReviewCount++;

          if (!dryRun) {
            if (status === 'FOR_RENT') {
              const liveRent = match?.rawPrice;
              const oldRent = safeInt(item.row.monthly_rent);
              const rentPatch = liveRent && liveRent >= 250 && liveRent <= 25000 && oldRent && liveRent !== oldRent
                ? { previous_rent: oldRent, monthly_rent: liveRent, price_changed_at: nowIso }
                : {};
              await adminClient.from('properties').update({
                source_status: 'FOR_RENT',
                availability_state: 'verified_available',
                availability_checked_at: nowIso,
                availability_check_method: 'apify_detail_json',
                last_verified_at: nowIso,
                ...rentPatch,
              }).eq('id', item.row.id);
            } else if (status === 'off_market') {
              await adminClient.from('properties').update({
                source_status: 'off_market',
                availability_state: 'off_market',
                availability_checked_at: nowIso,
                availability_check_method: 'apify_detail_json',
                last_verified_at: nowIso,
              }).eq('id', item.row.id);
            } else {
              await adminClient.from('properties').update({
                availability_state: 'needs_review',
                availability_checked_at: nowIso,
                availability_check_method: 'apify_detail_json',
              }).eq('id', item.row.id);
            }
          }
          results.push({
            id: item.row.id,
            address: item.row.address,
            zpid: item.zpid,
            url: item.url,
            status,
            home_status: match?.homeStatus || null,
            live_price: match?.rawPrice ?? null,
            method: 'apify_detail_json',
            reason,
          });
        }
      } else if (staleWithUrl.length > 0) {
        for (const item of staleWithUrl) {
          const probe = await probeZillowUrlAvailability(item.url);
          if (probe.status === 'FOR_RENT') availableCount++;
          else if (probe.status === 'off_market') retiredCount++;
          else needsReviewCount++;

          if (!dryRun) {
            if (probe.status === 'FOR_RENT') {
              await adminClient.from('properties').update({
                source_status: 'FOR_RENT',
                availability_state: 'verified_available',
                availability_checked_at: nowIso,
                availability_check_method: 'direct_html_probe',
                last_verified_at: nowIso,
              }).eq('id', item.row.id);
            } else if (probe.status === 'off_market') {
              await adminClient.from('properties').update({
                source_status: 'off_market',
                availability_state: 'off_market',
                availability_checked_at: nowIso,
                availability_check_method: 'direct_html_probe',
                last_verified_at: nowIso,
              }).eq('id', item.row.id);
            } else {
              await adminClient.from('properties').update({
                availability_state: 'needs_review',
                availability_checked_at: nowIso,
                availability_check_method: 'direct_html_probe',
              }).eq('id', item.row.id);
            }
          }
          results.push({ id: item.row.id, address: item.row.address, url: item.url, method: 'direct_html_probe', ...probe });
        }
      }

      return jsonResp({
        ok: true,
        method: useApify ? 'apify_detail_json' : 'direct_html_probe',
        apify: apifyMeta,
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

      // Rank ALL eligible (already hard-filtered!) homes by Client-Fit Score (owner priority ranks inside passing matches ONLY)
      const ownerPriorityMode = safeStr(body.owner_priority_mode) || 'owner_first';
      const scoredPool = eligiblePool
        .map((c) => {
          const fit = scoreClientFit(c, {
            origRent: c.orig_rent,
            scrapeMinRent,
            scrapeMaxRent,
            targetMinRent,
            targetMaxRent,
            isAdjacent: c.is_adjacent,
            clientCue,
            moveInWindow,
            freshnessHours: FRESHNESS_HOURS,
          });
          return { ...c, _fit: fit };
        })
        .sort((a, b) => {
          if (ownerPriorityMode === 'owner_first') {
            if (b._fit.fit_score !== a._fit.fit_score) return b._fit.fit_score - a._fit.fit_score;
            return b._fit.owner_score - a._fit.owner_score;
          }
          return b._fit.enrichment_score - a._fit.enrichment_score;
        });
      eligiblePool.length = 0;
      eligiblePool.push(...scoredPool);

      // Batch-verify top candidates via Apify detail scraper (default) when stale & requested
      let retiredCount = 0;
      const finalCandidates: Array<Record<string, unknown> & { orig_rent: number; is_adjacent: boolean }> = [];
      const nowIso = new Date().toISOString();
      const useApifyVerify = body.use_apify !== false;
      const verifySlice = eligiblePool.slice(0, Math.min(targetQty + 4, 24));
      const staleVerifyItems = verifyStale
        ? verifySlice
            .filter((cand) => !isFreshWithinHours(cand, FRESHNESS_HOURS))
            .map((cand) => ({ cand, url: extractSourceUrl(cand), zpid: extractZpid(cand) }))
            .filter((x): x is { cand: Record<string, unknown> & { orig_rent: number; is_adjacent: boolean }; url: string; zpid: string | null } => Boolean(x.url))
        : [];

      let apifyVerifyMap: Awaited<ReturnType<typeof verifyUrlsViaApifyDetail>> | null = null;
      if (useApifyVerify && staleVerifyItems.length > 0) {
        apifyVerifyMap = await verifyUrlsViaApifyDetail(
          adminClient,
          staleVerifyItems.map((x) => x.url),
          45,
        );
      }

      for (const cand of verifySlice) {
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
        if (useApifyVerify && apifyVerifyMap) {
          const zpid = extractZpid(cand);
          const match = (zpid ? apifyVerifyMap.byZpid.get(zpid) : undefined)
            || apifyVerifyMap.byUrl.get(normalizeUrlKey(url));
          if (match?.status === 'off_market') {
            retiredCount++;
            await adminClient.from('properties').update({
              source_status: 'off_market',
              availability_state: 'off_market',
              availability_checked_at: nowIso,
              availability_check_method: 'apify_detail_json',
              last_verified_at: nowIso,
            }).eq('id', cand.id);
            continue;
          }
          if (match?.status === 'FOR_RENT') {
            await adminClient.from('properties').update({
              source_status: 'FOR_RENT',
              availability_state: 'verified_available',
              availability_checked_at: nowIso,
              availability_check_method: 'apify_detail_json',
              last_verified_at: nowIso,
            }).eq('id', cand.id);
          } else {
            await adminClient.from('properties').update({
              availability_state: 'needs_review',
              availability_checked_at: nowIso,
              availability_check_method: 'apify_detail_json',
            }).eq('id', cand.id);
          }
          finalCandidates.push(cand);
          continue;
        }
        const probe = await probeZillowUrlAvailability(url);
        if (probe.status === 'off_market') {
          retiredCount++;
          await adminClient.from('properties').update({
            source_status: 'off_market',
            availability_state: 'off_market',
            availability_checked_at: nowIso,
            availability_check_method: 'direct_html_probe',
            last_verified_at: nowIso,
          }).eq('id', cand.id);
          continue;
        }
        if (probe.status === 'FOR_RENT') {
          await adminClient.from('properties').update({
            source_status: 'FOR_RENT',
            availability_state: 'verified_available',
            availability_checked_at: nowIso,
            availability_check_method: 'direct_html_probe',
            last_verified_at: nowIso,
          }).eq('id', cand.id);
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
                extraction_depth: 'with_insights',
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
            batch_id: topUpResult?.batch_id ? String(topUpResult.batch_id) : null,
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

      // Verify & hydrate all features, specs, owner tiers & location intelligence before enriching descriptions
      const rawSelectedIds = finalCandidates.map((c) => String(c.id));
      const hydration = await hydrateAndVerifyPropertiesBatch(adminClient, rawSelectedIds, {
        verifyLocation: true,
        maxLocationCalls: 15,
      });
      const hydratedById = new Map<string, Record<string, unknown>>();
      for (const hp of hydration.properties) hydratedById.set(String(hp.id), hp);
      const hydratedCandidates = finalCandidates.map((c) => ({
        ...c,
        ...(hydratedById.get(String(c.id)) || {}),
      }));

      // Compute policy rotation + dynamic situation-focused pipeline-aligned descriptions
      const rotationInput = hydratedCandidates.map((c) => ({
        id: String(c.id),
        monthly_rent: computeAdjustedRent(c.orig_rent, rawMethod, scrapeMinRent, scrapeMaxRent, targetMinRent, targetMaxRent),
        admin_fee: safeInt(c.admin_fee) || 0,
        hoa_fee: safeInt(c.hoa_fee) || 0,
        minimum_lease_months: safeInt(c.minimum_lease_months),
        original_description: safeStr(c.original_description) || safeStr(c.description) || '',
        source_commercial_facts: c.source_commercial_facts as Record<string, unknown> | null,
      }));
      const rotation = assignBatchRotation(rotationInput, clientCue);
      const descBatch = await generateSituationAwareDescriptions(adminClient, hydratedCandidates, {
        clientCue,
        isCuratedShare: true,
        skipGemini: body.skip_gemini === true,
      });
      const descById = new Map(descBatch.items.map((d) => [d.property_id, d.description]));

      const overridesByPropertyId: Record<string, Record<string, unknown>> = {};
      let minOut = Infinity;
      let maxOut = 0;
      for (let i = 0; i < hydratedCandidates.length; i++) {
        const c = hydratedCandidates[i];
        const a = rotation.assignments[i];
        const adjRent = rotationInput[i].monthly_rent;
        if (adjRent < minOut) minOut = adjRent;
        if (adjRent > maxOut) maxOut = adjRent;
        const dynDesc = descById.get(String(c.id));
        overridesByPropertyId[String(c.id)] = {
          monthly_rent: adjRent,
          security_deposit: a.deposit_policy.amount,
          deposit_policy: a.deposit_policy,
          screening_policy: a.screening_policy,
          application_fee_display: 'structured_only',
          ...(dynDesc ? { published_description: dynDesc } : {}),
          ...(a.move_in_special_config
            ? { move_in_special_config: a.move_in_special_config, move_in_special: a.move_in_special_config.label }
            : {}),
        };
      }
      const selectedIds = hydratedCandidates.map((c) => String(c.id));
      const shareSuffix = crypto.randomUUID().slice(0, 4).toUpperCase();
      const shareAlias = `${city.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${minBeds}BR-${targetMinRent}-${targetMaxRent}-${new Date().toISOString().slice(0, 10)}-${shareSuffix}`.slice(0, 80);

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

      const candidateScores = finalCandidates.map((c) => {
        const fit = (c as Record<string, unknown>)._fit as ReturnType<typeof scoreClientFit> | undefined;
        return fit || scoreClientFit(c, { origRent: c.orig_rent, scrapeMinRent, scrapeMaxRent, targetMinRent, targetMaxRent, isAdjacent: c.is_adjacent, clientCue, moveInWindow, freshnessHours: FRESHNESS_HOURS });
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
          batch_id: topUpResult?.batch_id ? String(topUpResult.batch_id) : null,
          verified_available_count: selectedIds.length,
          retired_off_market_count: retiredCount,
          newly_scraped_count: 0,
          candidate_property_ids: selectedIds,
          candidate_scores: finalCandidates.map((c) => {
            const fit = (c as Record<string, unknown>)._fit as ReturnType<typeof scoreClientFit> | undefined;
            const computed = fit || scoreClientFit(c, {
              origRent: c.orig_rent,
              scrapeMinRent,
              scrapeMaxRent,
              targetMinRent,
              targetMaxRent,
              isAdjacent: c.is_adjacent,
              clientCue,
              moveInWindow,
              freshnessHours: FRESHNESS_HOURS,
            });
            return {
              property_id: String(c.id),
              address: String(c.address || ''),
              city: String(c.city || ''),
              state: String(c.state || ''),
              fit_score: computed.fit_score,
              owner_tier: computed.owner_tier,
              owner_score: computed.owner_score,
              enrichment_score: computed.enrichment_score,
              fit_reasons: computed.fit_reasons,
            };
          }),
          owner_priority_mode: ownerPriorityMode,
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
            enrichment_sync: {
              hydrated_count: hydration.hydrated_count,
              features_enriched_count: hydration.features_enriched_count,
              location_verified_count: hydration.location_verified_count,
              gemini_descriptions: descBatch.gemini_count,
              fallback_descriptions: descBatch.fallback_count,
              quota_status: descBatch.quota_status,
            },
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
        candidate_scores: qRow?.candidate_scores || candidateScores,
        inferred_state: state || inferCoreStateForCity(city),
        top_up_result: topUpResult,
      }, 200, origin);
    }

    // ── 4. LIST QUEUES (Pending Replies, Curations, Future Move-Ins, Catalog Health) ──
    if (action === 'list_queues') {
      const [custRes, curRes, healthRpcRes] = await Promise.all([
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
        adminClient.rpc('curation_catalog_health'),
      ]);
      const customers = Array.isArray(custRes.data) ? custRes.data : [];
      const curations = Array.isArray(curRes.data) ? curRes.data : [];
      const catalogHealth = healthRpcRes?.data && typeof healthRpcRes.data === 'object'
        ? healthRpcRes.data
        : { total_catalog: 0, active_public: 0, private_placement: 0, fresh_verified_48h: 0, retired_off_market: 0, with_zillow_ref: 0, stale_count: 0 };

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

      return jsonResp({
        ok: true,
        pending_replies: pendingReplies,
        pending_curations: curations,
        future_move_ins: futureMoveIns,
        favorites_followups: favoritesFollowups,
        follow_ups: followUps,
        catalog_health: catalogHealth,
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

    // ── 5b. SYNC SCRAPING QUEUE (scraping -> pending_approval once batch publishes) ──
    if (action === 'sync_scraping_queue') {
      const curationId = safeStr(body.curation_id);
      let qQuery = adminClient
        .from('client_curation_queue')
        .select('*')
        .eq('status', 'scraping')
        .not('batch_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(20);
      if (curationId) qQuery = qQuery.eq('id', curationId);
      const { data: scrapingRows, error: sqErr } = await qQuery;
      if (sqErr) return jsonResp({ ok: false, error: sqErr.message }, 500, origin);

      const synced: Array<Record<string, unknown>> = [];
      const waiting: Array<Record<string, unknown>> = [];
      const nowIso = new Date().toISOString();

      for (const row of (scrapingRows || []) as Array<Record<string, unknown>>) {
        const batchId = safeStr(row.batch_id);
        if (!batchId) continue;
        const { data: batchProps } = await adminClient
          .from('properties')
          .select('id, address, monthly_rent, admin_fee, hoa_fee, minimum_lease_months, original_description, description, source_commercial_facts, original_data, source_raw_payload, status, source_status')
          .eq('batch_id', batchId)
          .in('status', ['active', 'private_placement'])
          .or('source_status.is.null,source_status.neq.off_market')
          .limit(40);

        const freshRows = (batchProps || []) as Array<Record<string, unknown>>;
        if (freshRows.length === 0) {
          waiting.push({ curation_id: row.id, batch_id: batchId, published_count: 0 });
          continue;
        }

        const existingIds = Array.isArray(row.candidate_property_ids)
          ? (row.candidate_property_ids as unknown[]).map((x) => String(x))
          : [];
        const existingSet = new Set(existingIds);
        const newIds = freshRows.map((p) => String(p.id)).filter((id) => !existingSet.has(id));
        const mergedIds = Array.from(new Set([...existingIds, ...newIds])).slice(0, Math.max(Number(row.target_count) || 12, 12));

        const { data: allProps } = await adminClient
          .from('properties')
          .select('id, address, monthly_rent, admin_fee, hoa_fee, minimum_lease_months, original_description, description, source_commercial_facts, original_data, source_raw_payload')
          .in('id', mergedIds);

        const propList = (allProps || []) as Array<Record<string, unknown>>;
        const scrapeMinRent = safeInt(row.scrape_min_rent) ?? safeInt(row.publish_min_rent) ?? 1000;
        const scrapeMaxRent = safeInt(row.scrape_max_rent) ?? safeInt(row.publish_max_rent) ?? 1500;
        const targetMinRent = safeInt(row.publish_min_rent) ?? scrapeMinRent;
        const targetMaxRent = safeInt(row.publish_max_rent) ?? scrapeMaxRent;
        const rawMethod = safeStr(row.pricing_method) || 'none';
        const clientCue = sanitizeClientCue(row.client_cue) as BatchClientCue;
        const city = safeStr(row.target_city) || 'Your Area';
        const minBeds = safeInt(row.target_beds) ?? 3;

        const rotationInput = propList.map((c) => ({
          id: String(c.id),
          monthly_rent: computeAdjustedRent(extractOriginalRent(c), rawMethod, scrapeMinRent, scrapeMaxRent, targetMinRent, targetMaxRent),
          admin_fee: safeInt(c.admin_fee) || 0,
          hoa_fee: safeInt(c.hoa_fee) || 0,
          minimum_lease_months: safeInt(c.minimum_lease_months),
          original_description: safeStr(c.original_description) || safeStr(c.description) || '',
          source_commercial_facts: c.source_commercial_facts as Record<string, unknown> | null,
        }));
        const syncHydration = await hydrateAndVerifyPropertiesBatch(adminClient, propList.map((p) => String(p.id)), {
          verifyLocation: true,
          maxLocationCalls: 15,
        });
        const syncHydMap = new Map<string, Record<string, unknown>>();
        for (const hp of syncHydration.properties) syncHydMap.set(String(hp.id), hp);
        const hydratedPropList = propList.map((p) => ({ ...p, ...(syncHydMap.get(String(p.id)) || {}) }));
        const rotation = assignBatchRotation(rotationInput, clientCue);
        const syncDescBatch = await generateSituationAwareDescriptions(adminClient, hydratedPropList, {
          clientCue,
          isCuratedShare: true,
        });
        const syncDescMap = new Map(syncDescBatch.items.map((d) => [d.property_id, d.description]));
        const overridesByPropertyId: Record<string, Record<string, unknown>> = {};
        let minOut = Infinity;
        let maxOut = 0;
        for (let i = 0; i < hydratedPropList.length; i++) {
          const c = hydratedPropList[i];
          const a = rotation.assignments[i];
          const adjRent = rotationInput[i].monthly_rent;
          if (adjRent < minOut) minOut = adjRent;
          if (adjRent > maxOut) maxOut = adjRent;
          const dynDesc = syncDescMap.get(String(c.id));
          overridesByPropertyId[String(c.id)] = {
            monthly_rent: adjRent,
            security_deposit: a.deposit_policy.amount,
            deposit_policy: a.deposit_policy,
            screening_policy: a.screening_policy,
            application_fee_display: 'structured_only',
            ...(dynDesc ? { published_description: dynDesc } : {}),
            ...(a.move_in_special_config
              ? { move_in_special_config: a.move_in_special_config, move_in_special: a.move_in_special_config.label }
              : {}),
          };
        }
        const shareSuffix = crypto.randomUUID().slice(0, 4).toUpperCase();
        const shareAlias = `${city.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${minBeds}BR-${targetMinRent}-${targetMaxRent}-${new Date().toISOString().slice(0, 10)}-${shareSuffix}`.slice(0, 80);
        const shareRes = await fetch(`${supabaseUrl}/functions/v1/property-share`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${serviceKey}`,
          },
          body: JSON.stringify({
            action: 'create',
            property_ids: propList.map((p) => String(p.id)),
            overrides_by_property_id: overridesByPropertyId,
            share_alias: shareAlias,
            ttl_days: 90,
          }),
        });
        const shareData = await shareRes.json().catch(() => ({}));
        if (!shareRes.ok || !shareData?.token) {
          waiting.push({ curation_id: row.id, batch_id: batchId, error: shareData?.error || 'share_create_failed' });
          continue;
        }

        const shareUrl = `https://choice-properties-site.pages.dev/listings.html#share=${shareData.token}`;
        const draftMessage = buildCuratedClientMessage({
          clientName: null,
          city,
          count: propList.length,
          minRent: Number.isFinite(minOut) ? minOut : targetMinRent,
          maxRent: maxOut || targetMaxRent,
          shareUrl,
        });

        await adminClient.from('client_curation_queue').update({
          status: 'pending_approval',
          verified_available_count: propList.length,
          newly_scraped_count: newIds.length,
          candidate_property_ids: propList.map((p) => String(p.id)),
          share_id: shareData.share_id,
          share_token: shareData.token,
          share_url: shareUrl,
          draft_client_message: draftMessage,
          updated_at: nowIso,
        }).eq('id', row.id);

        if (row.customer_id) {
          await adminClient.from('customer_profiles').update({
            curation_stage: 'pending_curation',
            recommended_property_ids: propList.map((p) => String(p.id)),
            last_activity_at: nowIso,
            updated_at: nowIso,
          }).eq('id', row.customer_id);
        }

        synced.push({
          curation_id: row.id,
          batch_id: batchId,
          newly_scraped_count: newIds.length,
          total_count: propList.length,
          share_url: shareUrl,
        });
      }

      return jsonResp({
        ok: true,
        checked: (scrapingRows || []).length,
        synced_count: synced.length,
        waiting_count: waiting.length,
        synced,
        waiting,
      }, 200, origin);
    }

    // ── 5c. QUALITY SCORECARD (Owner Tiers + Enrichment + Apify & Gemini Key Health) ──
    if (action === 'quality_scorecard') {
      const [scRes, pool, aiPool] = await Promise.all([
        adminClient.rpc('curation_owner_and_enrichment_scorecard'),
        resolveUnifiedKeyPool(adminClient),
        getGeminiKeyPoolStatus(adminClient),
      ]);
      if (scRes.error) return jsonResp({ ok: false, error: scRes.error.message }, 500, origin);
      const usableKeys = pool.usableKeys || [];
      const remainingUsd = Number(
        usableKeys.reduce((acc, k) => {
          const lim = Number(k.limit_usd_cached ?? 0);
          const used = Number(k.usage_usd_cached ?? 0);
          return acc + (lim > used ? lim - used : 0);
        }, 0).toFixed(2),
      );
      return jsonResp({
        ok: true,
        scorecard: scRes.data || {},
        apify_pool: {
          total_keys: (pool.allKeys || []).length,
          usable_keys: usableKeys.length,
          remaining_usd_approx: remainingUsd,
          low_pool_alert: usableKeys.length < 2,
        },
        ai_pool: aiPool,
      }, 200, origin);
    }

    // ── 5d. WARM-MARKET DELTA REFRESH (Cost-Capped Apify Re-Verification) ────
    if (action === 'warm_market_delta_refresh') {
      const limit = Math.min(Math.max(safeInt(body.limit) ?? 10, 1), 20);
      const cityFilter = safeStr(body.city);
      const stateFilter = safeStr(body.state) || inferCoreStateForCity(cityFilter);
      const staleCutoff = new Date(Date.now() - FRESHNESS_HOURS * 3600 * 1000).toISOString();

      let q = adminClient
        .from('properties')
        .select('id, address, city, state, monthly_rent, source_status, source_zpid, source_url, last_verified_at, original_data, source_raw_payload')
        .in('status', ['active', 'private_placement'])
        .or('source_status.is.null,source_status.neq.off_market')
        .like('source_url', 'https://www.zillow.com/homedetails/%_zpid%')
        .or(`last_verified_at.is.null,last_verified_at.lt.${staleCutoff}`)
        .order('is_owner_landlord', { ascending: false, nullsFirst: false })
        .order('last_verified_at', { ascending: true, nullsFirst: true })
        .limit(limit * 2);
      if (cityFilter) q = q.ilike('city', cityFilter);
      if (stateFilter) q = q.ilike('state', stateFilter);

      const { data: candidates, error: cErr } = await q;
      if (cErr) return jsonResp({ ok: false, error: cErr.message }, 500, origin);
      const picked = ((candidates || []) as Array<Record<string, unknown>>)
        .filter((r) => /^https:\/\/www\.zillow\.com\/homedetails\/[^/]+\/\d+_zpid\/?$/i.test(String(r.source_url || '')))
        .slice(0, limit);

      if (picked.length === 0) {
        return jsonResp({ ok: true, checked: 0, available_count: 0, retired_count: 0, needs_review_count: 0, price_changed_count: 0, results: [] }, 200, origin);
      }

      const apifyRes = await verifyUrlsViaApifyDetail(adminClient, picked.map((r) => String(r.source_url)), 65);
      const nowIso = new Date().toISOString();
      let availableCount = 0;
      let retiredCount = 0;
      let needsReviewCount = 0;
      let priceChangedCount = 0;
      const results: Array<Record<string, unknown>> = [];

      for (const row of picked) {
        const zpid = extractZpid(row);
        const match = (zpid ? apifyRes.byZpid.get(zpid) : undefined) || apifyRes.byUrl.get(normalizeUrlKey(row.source_url));
        const oldRent = safeInt(row.monthly_rent);
        const status = match
          ? classifyListingStatus(match.homeStatus, { isForRent: match.status === 'FOR_RENT', livePrice: match.rawPrice, priorRent: oldRent })
          : 'needs_review';
        let priceChanged = false;

        if (status === 'FOR_RENT') {
          availableCount++;
          const liveRent = match?.rawPrice;
          const rentPatch = liveRent && liveRent >= 250 && liveRent <= 25000 && oldRent && liveRent !== oldRent
            ? { previous_rent: oldRent, monthly_rent: liveRent, price_changed_at: nowIso }
            : {};
          if (Object.keys(rentPatch).length > 0) { priceChanged = true; priceChangedCount++; }
          await adminClient.from('properties').update({
            source_status: 'FOR_RENT',
            availability_state: 'verified_available',
            availability_checked_at: nowIso,
            availability_check_method: 'apify_detail_json',
            last_verified_at: nowIso,
            ...rentPatch,
          }).eq('id', row.id);
        } else if (status === 'off_market') {
          retiredCount++;
          await adminClient.from('properties').update({
            source_status: 'off_market',
            availability_state: 'off_market',
            availability_checked_at: nowIso,
            availability_check_method: 'apify_detail_json',
            last_verified_at: nowIso,
          }).eq('id', row.id);
        } else {
          needsReviewCount++;
          await adminClient.from('properties').update({
            availability_state: 'needs_review',
            availability_checked_at: nowIso,
            availability_check_method: 'apify_detail_json',
          }).eq('id', row.id);
        }
        results.push({
          id: row.id,
          address: row.address,
          city: row.city,
          state: row.state,
          status,
          home_status: match?.homeStatus || null,
          old_rent: oldRent,
          live_price: match?.rawPrice ?? null,
          price_changed: priceChanged,
        });
      }

      return jsonResp({
        ok: true,
        apify: { ok: apifyRes.ok, run_id: apifyRes.runId || null, used_key_label: apifyRes.usedKeyLabel || null, item_count: apifyRes.itemCount, error: apifyRes.error || null },
        checked: picked.length,
        available_count: availableCount,
        retired_count: retiredCount,
        needs_review_count: needsReviewCount,
        price_changed_count: priceChangedCount,
        results,
      }, 200, origin);
    }

    // ── 5e. ADDRESS DUPLICATE GUARD (Catches Same Address Under Different ZPIDs) ──
    if (action === 'find_address_duplicates') {
      const limit = Math.min(Math.max(safeInt(body.limit) ?? 30, 1), 100);
      const { data: rows, error: rErr } = await adminClient
        .from('properties')
        .select('id, address, city, state, zip, source_zpid, monthly_rent, status, is_owner_landlord, enrichment_score')
        .neq('status', 'archived')
        .order('city', { ascending: true })
        .limit(5000);
      if (rErr) return jsonResp({ ok: false, error: rErr.message }, 500, origin);
      const groups = new Map<string, Array<Record<string, unknown>>>();
      for (const r of (rows || []) as Array<Record<string, unknown>>) {
        const key = `${normAddr(r.address)}|${String(r.city || '').toLowerCase().trim()}|${String(r.state || '').toUpperCase().trim()}`;
        if (!normAddr(r.address) || !r.city) continue;
        const arr = groups.get(key) || [];
        arr.push(r);
        groups.set(key, arr);
      }
      const dupes = Array.from(groups.entries())
        .filter(([, arr]) => arr.length > 1)
        .slice(0, limit)
        .map(([key, arr]) => ({ key, count: arr.length, rows: arr }));
      return jsonResp({ ok: true, duplicate_group_count: dupes.length, groups: dupes }, 200, origin);
    }

    // ── 6. WARM MARKET AUDIT ─────────────────────────────────────────────────
    if (action === 'warm_market_audit') {
      const markets = ['Oklahoma City', 'Tulsa', 'Dallas', 'Charlotte', 'Columbus', 'San Antonio'];
      const { data: summary, error: mErr } = await adminClient.rpc('curation_warm_market_audit', { p_markets: markets });
      if (mErr) return jsonResp({ ok: false, error: mErr.message }, 500, origin);
      return jsonResp({ ok: true, markets: summary || {} }, 200, origin);
    }

    return jsonResp({ ok: false, error: 'invalid_action', action }, 400, origin);
  } catch (err) {
    return jsonResp({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500, origin);
  }
});
