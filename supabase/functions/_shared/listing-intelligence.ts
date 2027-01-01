// ============================================================================
// Choice Properties — Shared Listing Intelligence Module
// Used by: client-curation, enrich-description, orchestrate-batch, apify-worker
//   - 4-Tier Owner/Landlord Classifier (ranked priority, NEVER drops matches)
//   - Enhanced Off-Market & Sale-Price Detector (catches "other" + Zestimate)
//   - Stage-1 Zero-Cost Structured Fact Extractor
//   - Enrichment Completeness Score (0-100)
//   - Client-Fit Scoring Engine (0-100, hard filters always run first)
// ============================================================================

export type PosterCategory =
  | 'explicit_owner_landlord'
  | 'likely_private_landlord'
  | 'unverified'
  | 'agent_or_broker'
  | 'management_company';

export interface OwnerClassification {
  poster_category: PosterCategory;
  is_owner_landlord: boolean;
  owner_confidence_score: number;
  owner_pts: number; // Points inside Client-Fit score (0-25)
  poster_company_name: string | null;
  reason: string;
}

export interface ClientFitResult {
  fit_score: number;
  owner_tier: PosterCategory;
  owner_score: number;
  owner_pts: number;
  enrichment_score: number;
  fit_reasons: string[];
}

const CORE_CITY_DEFAULT_STATE: Record<string, string> = {
  'oklahoma city': 'OK',
  tulsa: 'OK',
  dallas: 'TX',
  'fort worth': 'TX',
  'san antonio': 'TX',
  houston: 'TX',
  austin: 'TX',
  charlotte: 'NC',
  raleigh: 'NC',
  columbus: 'OH',
  atlanta: 'GA',
  memphis: 'TN',
  nashville: 'TN',
  indianapolis: 'IN',
  'kansas city': 'MO',
};

export function inferCoreStateForCity(city: string | null | undefined): string | null {
  if (!city) return null;
  return CORE_CITY_DEFAULT_STATE[city.trim().toLowerCase()] || null;
}

const OFF_MARKET_STATUS_SET = new Set([
  'FOR_SALE',
  'RECENTLY_RENTED',
  'OFF_MARKET',
  'PENDING',
  'PENDING_SALE',
  'SOLD',
  'RECENTLY_SOLD',
  'CONTINGENT',
  'FORECLOSURE',
  'PRE_FORECLOSURE',
  'AUCTION',
  'UNAVAILABLE',
]);

export function normalizeHomeStatusToken(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .replace(/[^A-Z0-9_]/gi, '')
    .toUpperCase();
}

export function classifyListingStatus(
  rawStatus: string | null | undefined,
  opts: { isForRent?: boolean; livePrice?: number | null; priorRent?: number | null } = {},
): 'FOR_RENT' | 'off_market' | 'needs_review' {
  const tok = normalizeHomeStatusToken(rawStatus);
  if (tok === 'FOR_RENT' || tok === 'FORRENT' || tok === 'FOR_RENT_BY_OWNER' || (!tok && opts.isForRent === true)) {
    return 'FOR_RENT';
  }
  if (tok && OFF_MARKET_STATUS_SET.has(tok)) {
    return 'off_market';
  }
  // Zillow often marks off-market or sold homes as "other" with a home-value / Zestimate price
  if (tok === 'OTHER' || tok === 'UNKNOWN' || tok === 'NONE') {
    const lp = typeof opts.livePrice === 'number' && Number.isFinite(opts.livePrice) ? opts.livePrice : null;
    const pr = typeof opts.priorRent === 'number' && Number.isFinite(opts.priorRent) && opts.priorRent > 0 ? opts.priorRent : null;
    if (lp !== null && (lp >= 50000 || (pr !== null && lp >= pr * 10))) {
      return 'off_market';
    }
    return 'needs_review';
  }
  return 'needs_review';
}

const PM_RE = /\b(property management|management company|properties llc|realty|real estate|invitation homes|progress residential|american homes 4 rent|tricon|firstkey|main street renewal|pathlight|sylvanhomes|mynd|amh|rpm\s|greystar|camden|cortland|lincoln property|apex property|leasing office|resident portal|corporate managed|professionally managed by)\b/i;
const BROKER_RE = /\b(broker|brokerage|realtor|keller williams|re\/max|remax|coldwell banker|century 21|exp realty|compass|berkshire hathaway)\b/i;
const EXPLICIT_OWNER_RE = /\b(for rent by owner|listed by owner|private landlord|private owner|owned and managed by owner|direct from owner)\b/i;
const LIKELY_OWNER_DESC_RE = /\b(flexible|quiet neighborhood|text me|call owner|no application fee|move[- ]in ready|private yard|newly renovated|local landlord|family owned)\b/i;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function classifyOwnerTier(row: Record<string, unknown>): OwnerClassification {
  const srp = asObj(row.source_raw_payload);
  const od = asObj(row.original_data);
  const poster = asObj(srp._poster_profile);
  const lp = asObj(srp.listingProvider);
  const broker = asObj(srp.broker);

  const companyName =
    str(row.poster_company_name) ||
    str(poster.broker_name) ||
    str(lp.postingGroupName) ||
    str(broker.name) ||
    str(od.brokerName) ||
    null;

  const brokerBlob = [
    str(poster.broker_name),
    str(lp.postingGroupName),
    str(broker.name),
    str(od.brokerName),
    str(od.agentName),
  ].filter(Boolean).join(' ');

  const descBlob = [str(row.original_description), str(row.description)].filter(Boolean).join(' ');
  const rawCat = str(poster.poster_category);
  const explicitBool = poster.explicit_owner_landlord === true || row.is_owner_landlord === true && str(row.poster_category) === 'explicit_owner_landlord';
  const rawStatus = normalizeHomeStatusToken(str(row.source_status) || str(srp.listingStatus) || str(srp.homeStatus) || str(od.homeStatus));
  const propType = str(row.property_type).toUpperCase();

  if (
    rawCat === 'explicit_owner_landlord' ||
    explicitBool ||
    rawStatus === 'FOR_RENT_BY_OWNER' ||
    EXPLICIT_OWNER_RE.test(descBlob)
  ) {
    return {
      poster_category: 'explicit_owner_landlord',
      is_owner_landlord: true,
      owner_confidence_score: 90,
      owner_pts: 25,
      poster_company_name: companyName,
      reason: 'Explicit owner/landlord attribution',
    };
  }

  if (rawCat === 'explicit_management_company' || rawCat === 'management_company' || PM_RE.test(brokerBlob) || PM_RE.test(descBlob)) {
    return {
      poster_category: 'management_company',
      is_owner_landlord: false,
      owner_confidence_score: 10,
      owner_pts: 0,
      poster_company_name: companyName,
      reason: companyName ? `Management company: ${companyName}` : 'Management company signals',
    };
  }

  if (rawCat === 'explicit_agent_or_broker' || rawCat === 'agent_or_broker' || BROKER_RE.test(brokerBlob)) {
    return {
      poster_category: 'agent_or_broker',
      is_owner_landlord: false,
      owner_confidence_score: 15,
      owner_pts: 2,
      poster_company_name: companyName,
      reason: companyName ? `Agent/Broker: ${companyName}` : 'Agent/Broker attribution',
    };
  }

  if (
    ['SINGLE_FAMILY', 'DUPLEX', 'TOWNHOUSE'].includes(propType) &&
    !brokerBlob &&
    LIKELY_OWNER_DESC_RE.test(descBlob)
  ) {
    return {
      poster_category: 'likely_private_landlord',
      is_owner_landlord: true,
      owner_confidence_score: 62,
      owner_pts: 14,
      poster_company_name: null,
      reason: 'Single-family/duplex with private-landlord cues',
    };
  }

  return {
    poster_category: 'unverified',
    is_owner_landlord: false,
    owner_confidence_score: 40,
    owner_pts: 6,
    poster_company_name: companyName,
    reason: 'Poster attribution unverified',
  };
}

export function extractStructuredFacts(row: Record<string, unknown>): {
  year_built: number | null;
  lot_size_sqft: number | null;
  bad_geocode_flag: boolean;
  commercial_facts: Record<string, unknown>;
} {
  const srp = asObj(row.source_raw_payload);
  const reso = asObj(srp.resoFacts);
  const descBlob = [str(row.original_description), str(row.description)].filter(Boolean).join(' ');

  let yearBuilt: number | null = typeof row.year_built === 'number' ? row.year_built : null;
  if (!yearBuilt) {
    const yb = String(reso.yearBuilt ?? srp.yearBuilt ?? '').trim();
    if (/^\d{4}$/.test(yb)) {
      const n = Number(yb);
      if (n >= 1850 && n <= new Date().getFullYear() + 2) yearBuilt = n;
    }
  }

  let lotSize: number | null = typeof row.lot_size_sqft === 'number' ? row.lot_size_sqft : null;
  if (!lotSize) {
    const la = Number(srp.lotArea ?? reso.lotSize ?? NaN);
    if (Number.isFinite(la) && la > 0) lotSize = Math.round(la);
  }

  const badGeo = Boolean(row.bad_geocode_flag === true || srp.hasBadGeocode === true);

  const facts: Record<string, unknown> = {};
  if (/\b(pets? (?:are )?(?:allowed|welcome|accepted|ok|okay|friendly)|dogs? (?:allowed|welcome|ok)|cats? (?:allowed|welcome|ok))\b/i.test(descBlob) && !/\bno pets\b/i.test(descBlob)) {
    facts.mentions_pets_allowed = true;
  } else if (/\b(no pets|pets not allowed|no dogs|no animals)\b/i.test(descBlob)) {
    facts.mentions_pets_allowed = false;
  }
  if (/\b(no (?:prior |previous )?evictions?|no broken leases?|eviction action)\b/i.test(descBlob)) {
    facts.mentions_no_evictions = true;
  }
  if (/\b(section 8|housing voucher|voucher(?:s)? (?:accepted|welcome)|hcv accepted)\b/i.test(descBlob)) {
    facts.mentions_vouchers = true;
  }
  if (/\b(washer\/?dryer|w\/?d (?:hookup|included|in unit)|in[- ]unit laundry|laundry hookup)\b/i.test(descBlob)) {
    facts.mentions_laundry = true;
  }
  if (/\b(garage|driveway|carport|covered parking|off[- ]street parking|assigned parking)\b/i.test(descBlob)) {
    facts.mentions_parking = true;
  }
  if (/\b(water included|trash included|utilities included|all bills paid|lawn care included)\b/i.test(descBlob)) {
    facts.mentions_utilities_included = true;
  }
  if (/\b(move[- ]in special|free rent|first month free|half off|waived admin|deposit special)\b/i.test(descBlob)) {
    facts.mentions_move_in_special = true;
  }
  if (Object.keys(facts).length > 0) {
    facts.extracted_by = 'stage1_structured_v1';
  }

  return {
    year_built: yearBuilt,
    lot_size_sqft: lotSize,
    bad_geocode_flag: badGeo,
    commercial_facts: facts,
  };
}

export function computeEnrichmentScore(
  row: Record<string, unknown>,
  opts: { photoCount?: number; hasLocationIntel?: boolean } = {},
): { score: number; missing_fields: string[] } {
  const missing: string[] = [];
  let score = 0;

  const srp = asObj(row.source_raw_payload);
  const photoCnt = typeof opts.photoCount === 'number'
    ? opts.photoCount
    : (Number(srp.photoCount) || (Array.isArray(srp.listingPhotos) ? srp.listingPhotos.length : 0));

  if (photoCnt >= 8) score += 20;
  else if (photoCnt >= 3) { score += 12; missing.push('more_photos'); }
  else if (photoCnt >= 1) { score += 6; missing.push('more_photos'); }
  else missing.push('photos');

  if (typeof row.square_footage === 'number' && row.square_footage > 0) score += 10;
  else missing.push('square_footage');

  if (typeof row.year_built === 'number' && row.year_built > 1800) score += 10;
  else missing.push('year_built');

  if (typeof row.lot_size_sqft === 'number' && row.lot_size_sqft > 0) score += 8;
  else missing.push('lot_size_sqft');

  if (str(row.neighborhood)) score += 8;
  else missing.push('neighborhood');

  if (str(row.county)) score += 6;
  else missing.push('county');

  const hasValidCoords = row.lat != null && row.lng != null && row.bad_geocode_flag !== true && srp.hasBadGeocode !== true;
  if (hasValidCoords) score += 10;
  else missing.push('verified_coordinates');

  const hasLoc = opts.hasLocationIntel ?? (row.location_details != null && typeof row.location_details === 'object' && Object.keys(asObj(row.location_details)).length > 0);
  if (hasLoc) score += 10;
  else missing.push('location_intelligence');

  if (/^https:\/\/www\.zillow\.com\/homedetails\/[^/]+\/\d+_zpid/i.test(str(row.source_url))) score += 8;
  else missing.push('slug_zillow_url');

  const descLen = Math.max(str(row.description).length, str(row.original_description).length);
  if (descLen >= 120) score += 10;
  else if (descLen >= 40) { score += 5; missing.push('rich_description'); }
  else missing.push('description');

  return { score: Math.min(100, score), missing_fields: missing };
}

export function scoreClientFit(
  row: Record<string, unknown>,
  criteria: {
    origRent: number;
    scrapeMinRent: number;
    scrapeMaxRent: number;
    targetMinRent: number;
    targetMaxRent: number;
    isAdjacent?: boolean;
    clientCue?: string;
    moveInWindow?: string | null;
    freshnessHours?: number;
  },
): ClientFitResult {
  const owner = classifyOwnerTier(row);
  const enrich = computeEnrichmentScore(row);
  const reasons: string[] = [];

  // 1. Owner/Landlord priority (0-25 pts) — only ranks among passing matches!
  let total = owner.owner_pts;
  if (owner.poster_category === 'explicit_owner_landlord') reasons.push('Tier 1 Owner/Landlord');
  else if (owner.poster_category === 'likely_private_landlord') reasons.push('Likely Private Landlord');
  else if (owner.poster_category === 'management_company') reasons.push('PM Listed');
  else if (owner.poster_category === 'agent_or_broker') reasons.push('Agent/Broker');

  // 2. Verification freshness (0-20 pts)
  const lv = str(row.last_verified_at) || str(row.availability_checked_at);
  const freshH = criteria.freshnessHours ?? 48;
  const ageHours = lv && Number.isFinite(Date.parse(lv)) ? (Date.now() - Date.parse(lv)) / 3600000 : Infinity;
  if (ageHours <= freshH && str(row.source_status) !== 'off_market') {
    total += 20;
    reasons.push(`Verified ${ageHours < 1 ? '<1h' : Math.round(ageHours) + 'h'} ago`);
  } else if (ageHours <= freshH * 4) {
    total += 10;
  } else if (str(row.source_url)) {
    total += 4;
  }

  // 3. Photo & data completeness (0-15 pts)
  const enrichPts = Math.round((enrich.score / 100) * 15);
  total += enrichPts;
  if (enrich.score >= 75) reasons.push(`Enriched ${enrich.score}/100`);

  // 4. Budget fit (0-15 pts)
  const mid = (criteria.scrapeMinRent + criteria.scrapeMaxRent) / 2;
  const span = Math.max((criteria.scrapeMaxRent - criteria.scrapeMinRent) / 2, 100);
  const budgetRatio = Math.max(0, 1 - Math.abs(criteria.origRent - mid) / (span * 1.4));
  total += Math.round(budgetRatio * 15);

  // 5. Location fit (0-15 pts)
  if (!criteria.isAdjacent) {
    total += 15;
    reasons.push('Exact City');
  } else {
    total += 8;
    reasons.push('Nearby City');
  }

  // 6. Screening flexibility cues (0-10 pts)
  const facts = asObj(row.source_commercial_facts);
  let flexPts = 0;
  if (criteria.clientCue === 'eviction_friendly') {
    if (owner.is_owner_landlord) flexPts += 5;
    if (facts.mentions_no_evictions !== true) flexPts += 5;
  } else if (criteria.clientCue === 'low_credit' || criteria.clientCue === 'voucher') {
    if (facts.mentions_vouchers === true) { flexPts += 6; reasons.push('Vouchers Mentioned'); }
    if (owner.is_owner_landlord) flexPts += 4;
  } else {
    if (facts.mentions_move_in_special === true) { flexPts += 5; reasons.push('Move-In Special'); }
    if (facts.mentions_pets_allowed === true) flexPts += 3;
    if (facts.mentions_utilities_included === true) flexPts += 2;
  }
  total += Math.min(10, flexPts);

  return {
    fit_score: Math.min(100, Math.max(0, Math.round(total))),
    owner_tier: owner.poster_category,
    owner_score: owner.owner_confidence_score,
    owner_pts: owner.owner_pts,
    enrichment_score: enrich.score,
    fit_reasons: reasons.slice(0, 5),
  };
}
