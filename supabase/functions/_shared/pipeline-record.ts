// ============================================================
// Choice Properties — Shared Pipeline Record Builder
// ============================================================
// Single source of truth for building pipeline_properties records.
// Used by both receive-pipeline-import and import-from-url edge functions.
// ============================================================

import { normalizeUtilityMatrix } from './utility-matrix.ts';
import {
  annotatePhotoEntries,
  computeCompletenessAndAnomalies,
  computePublicContextFlags,
  computeSourceSnapshotHash,
  extractLeasingFactsFromNarrative,
} from './import-intelligence.ts';
import {
  cleanMisclassifiedExteriorFeatures,
  extractMaintenanceProfile,
  sanitizeHoaFeeFrequency,
} from './maintenance-profile.ts';

// ── Quality-score weights (shared across all import channels) ────────────
export const CORE_FIELDS = [
  'address', 'city', 'state', 'zip', 'lat', 'lng',
  'bedrooms', 'bathrooms', 'square_footage', 'monthly_rent',
  'property_type', 'description',
];

export const BONUS_FIELDS = [
  'county', 'neighborhood', 'year_built', 'parking',
  'property_subtype', 'utilities_included', 'amenities', 'appliances',
  'heating_type', 'cooling_type', 'laundry_type',
];

export const TRACKABLE_MISSING = [
  'lat', 'lng', 'county', 'neighborhood', 'year_built', 'square_footage',
  'parking', 'property_subtype', 'utilities_included', 'amenities', 'appliances',
  'heating_type', 'cooling_type', 'laundry_type',
];

export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || v === '[]';
}

export function qualityScore(r: Record<string, unknown>): number {
  let sc = 0;
  for (const f of CORE_FIELDS)  if (!isEmpty(r[f])) sc += 6;
  for (const f of BONUS_FIELDS) if (!isEmpty(r[f])) sc += 2;
  try {
    const urls = JSON.parse((r.original_image_urls as string) || '[]');
    sc += Array.isArray(urls) && urls.length >= 4 ? 6 : urls.length >= 1 ? 3 : 0;
  } catch { /* ignore */ }
  return Math.min(sc, 100);
}

export function missingFields(r: Record<string, unknown>): string {
  return JSON.stringify(TRACKABLE_MISSING.filter(f => isEmpty(r[f])));
}

export function genId(): string {
  return 'PP-' + crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
}

// ── Type coercion helpers ──────────────────────────────────────────────
export function safeInt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(String(v));
  return isNaN(n) ? null : n;
}

export function safeFloat(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(String(v));
  return isNaN(n) ? null : n;
}

export function safeStr(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  return s || null;
}

export function safeJsonStr(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v) || (typeof v === 'object' && v !== null)) {
    try {
      return JSON.stringify(v);
    } catch {
      return null;
    }
  }
  const s = String(v).trim();
  return s || null;
}

export function safeJsonValue(v: unknown): unknown | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'object') return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t || t === 'null') return null;
    try {
      return JSON.parse(t);
    } catch {
      return null;
    }
  }
  return null;
}

export function safeBool(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return null;
}

export function extractFeaturesFromNarrative(desc: string | null | undefined): Record<string, any> {
  if (!desc || typeof desc !== 'string') return {};
  const text = desc.toLowerCase();
  const res: Record<string, any> = {};

  // Appliances
  const appSet = new Set<string>();
  if (/\b(?:gas\s*range|gas\s*stove)\b/i.test(text)) appSet.add('Gas Range');
  else if (/\b(?:electric\s*range|electric\s*stove|range|stove)\b/i.test(text)) appSet.add('Range / Oven');
  if (/\b(?:double\s*ovens?)\b/i.test(text)) appSet.add('Double Oven');
  else if (/\bovens?\b/i.test(text) && !appSet.has('Range / Oven')) appSet.add('Oven');
  if (/\bdishwashers?\b/i.test(text)) appSet.add('Dishwasher');
  if (/\b(?:refrigerators?|fridge)\b/i.test(text)) appSet.add('Refrigerator');
  if (/\bmicrowaves?\b/i.test(text)) appSet.add('Microwave');
  if (/\bs\/r\/dw(?:\/mw)?\b/i.test(text)) {
    appSet.add('Range / Oven');
    appSet.add('Refrigerator');
    appSet.add('Dishwasher');
    if (/\bs\/r\/dw\/mw\b/i.test(text)) appSet.add('Microwave');
  } else if (/\bdw\/mw\b/i.test(text)) {
    appSet.add('Dishwasher');
    appSet.add('Microwave');
  }
  if (/\b(?:garbage\s*disposal|disposal)\b/i.test(text)) appSet.add('Garbage Disposal');
  if (/\bfreezer\b/i.test(text)) appSet.add('Freezer');
  if (/\b(?:full\s*size\s*washer|washer\s*(?:and|&|\/)\s*dryer|washer\s*and\s*dryer\s*units?)\b/i.test(text) && !/\bhook[\s-]*ups?\b|\bconnections?\b/i.test(text)) {
    appSet.add('Washer');
    appSet.add('Dryer');
  } else {
    if (/\bwashers?\b/i.test(text.replace(/\bdishwashers?\b/gi, '')) && !/\bwasher\s*hook[\s-]*ups?\b/i.test(text)) appSet.add('Washer');
    if (/\bdryers?\b/i.test(text) && !/\bdryer\s*hook[\s-]*ups?\b/i.test(text)) appSet.add('Dryer');
  }
  if (appSet.size > 0) res.appliances = Array.from(appSet);

  // Parking / Garage
  const garageMatch = text.match(/\b([1-4])\s*(?:car|bay)[-\s]*garage\b/i);
  if (garageMatch) {
    res.garage_spaces = parseInt(garageMatch[1], 10);
    res.parking = `${garageMatch[1]}-Car Garage`;
  } else if (/\battached\s*garage\b/i.test(text)) {
    res.parking = 'Attached Garage';
  } else if (/\bdetached\s*garage\b/i.test(text)) {
    res.parking = 'Detached Garage';
  } else if (/\bgarage\b/i.test(text) && !/\bno\s+garage\b/i.test(text)) {
    res.parking = 'Garage';
  } else if (/\bcarport\b/i.test(text)) {
    res.parking = 'Carport';
  } else if (/\b(?:off-street\s*parking|off\s*street\s*parking|driveway)\b/i.test(text)) {
    res.parking = 'Off-Street Parking';
  }

  // Laundry
  if (/\b(?:washer\s*(?:and|&|\/)\s*dryer\s*hook[\s-]*ups?|w\/d\s*(?:hook[\s-]*ups?|connections?)|washer\s*(?:and|&|\/)\s*dryer\s*connections?|washer\s*hook[\s-]*ups?|dryer\s*hook[\s-]*ups?|laundry\s*hook[\s-]*ups?)\b/i.test(text)) {
    res.laundry_type = 'Hookups';
  } else if (/\b(?:separate\s*laundry\s*room|laundry\s*room|in[-\s]*unit\s*(?:washer|laundry)|washer\s*(?:and|&|\/)\s*dryer\s*(?:in[-\s]*unit|included|provided))\b/i.test(text)) {
    res.laundry_type = 'In Unit';
  } else if (/\b(?:shared\s*laundry|on-site\s*laundry)\b/i.test(text)) {
    res.laundry_type = 'On-Site Laundry';
  }

  // Flooring
  const floorSet = new Set<string>();
  if (/\b(?:hardwood|hardwood\s*floors?|wood\s*floors?)\b/i.test(text)) floorSet.add('Hardwood');
  if (/\b(?:carpet|carpeted|carpeting)\b/i.test(text)) floorSet.add('Carpet');
  if (/\b(?:tile|ceramic\s*tile|tiled)\b/i.test(text)) floorSet.add('Tile');
  if (/\b(?:vinyl|luxury\s*vinyl|lvp|plank)\b/i.test(text)) floorSet.add('Vinyl Plank');
  if (floorSet.size > 0) res.flooring = Array.from(floorSet);

  // HVAC
  if (/\b(?:central\s*air|central\s*a\/c|central\s*ac|central\s*cooling)\b/i.test(text)) {
    res.cooling_type = 'Central Air';
    res.has_central_air = true;
  }
  if (/\b(?:wall\s*furnace|forced\s*air|heat\s*pump|central\s*heat)\b/i.test(text)) {
    if (/\bwall\s*furnace\b/i.test(text)) res.heating_type = 'Wall Furnace';
    else if (/\bheat\s*pump\b/i.test(text)) res.heating_type = 'Heat Pump';
    else res.heating_type = 'Forced Air Heat';
  }

  // Amenities (Strict source-truth: never claim Fenced Yard without an explicit fence mention)
  const extraAmenities: string[] = [];
  if (/\b(?:swimming\s*pool|pool)\b/i.test(text)) extraAmenities.push('Swimming Pool');
  if (/\b(?:fenced\s*(?:yard|backyard|lawn)|privacy\s*fence|fully\s*fenced)\b/i.test(text)) {
    extraAmenities.push('Private Fenced Yard');
  } else if (/\b(?:private\s*backyard|landscaped\s*backyard)\b/i.test(text)) {
    extraAmenities.push('Private Backyard');
  } else if (/\b(?:backyard|large\s*yard)\b/i.test(text)) {
    extraAmenities.push('Backyard');
  }
  if (/\b(?:patio|balcony|deck)\b/i.test(text)) extraAmenities.push('Patio / Outdoor Living Area');
  if (/\bporch\b/i.test(text)) extraAmenities.push('Porch');
  if (/\bfireplaces?\b/i.test(text)) extraAmenities.push('Fireplace');
  if (/\bbasement\b/i.test(text) && !/\bno\s*basement\b/i.test(text)) {
    extraAmenities.push('Basement Storage');
    res.has_basement = true;
  }
  if (extraAmenities.length > 0) res.amenities = extraAmenities;

  return res;
}

export function extractMoveInSpecialFromNarrative(desc: string | null | undefined): string | null {
  if (!desc || typeof desc !== 'string') return null;
  const cleaned = desc.replace(/\s+/g, ' ').trim();
  const m = cleaned.match(/\b((?:leasing|move[- ]?in)\s+special[^\n]{0,140}?(?:free|off|credit|waiv(?:ed|e)|month'?s?\s+(?:full\s+)?rent)[^.!\n]{0,90})/i);
  if (!m) return null;
  return m[1].replace(/[\s!]+$/, '').trim().slice(0, 180) || null;
}

// ── Normalize property_type to UPPER_UNDERSCORE ─────────────────────────
export function normalizePropType(v: unknown): string | null {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;
  // Already UPPER_UNDERSCORE
  if (/^[A-Z_]+$/.test(s)) return s;
  // Title-case variants from older import versions
  const MAP: Record<string, string> = {
    'Single Family': 'SINGLE_FAMILY', 'Single-Family': 'SINGLE_FAMILY',
    'Multi Family':  'MULTI_FAMILY',  'Multi-Family':  'MULTI_FAMILY',
    'Condo':         'CONDOS',        'Condos':         'CONDOS',
    'Townhouse':     'TOWNHOMES',     'Townhomes':      'TOWNHOMES',
    'Apartment':     'APARTMENT',
    'Manufactured':  'MOBILE',        'Mobile':         'MOBILE',
    'Land':          'LAND',          'Lot':            'LAND',
    'Farm':          'FARM',
  };
  return MAP[s] ?? s.toUpperCase().replace(/[\s-]+/g, '_');
}

export function normalizeSource(v: unknown): string {
  const source = safeStr(v)?.toLowerCase() ?? 'zillow';
  const allowed = [
    'zillow', 'realtor', 'apartments', 'redfin',
    'opendoor', 'progress', 'progress_residential', 'cjrealestate', 'cj_real_estate',
  ];
  if (!allowed.includes(source)) {
    if (source.includes('opendoor')) return 'opendoor';
    if (source.includes('progress')) return 'progress_residential';
    if (source.includes('cj')) return 'cj_real_estate';
  }
  return source;
}

// ── Normalize available_date to YYYY-MM-DD ─────────────────────────────
export function normalizeDate(v: unknown): string | null {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;
  // Already ISO date
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  // Epoch ms
  if (/^\d{13}$/.test(s)) {
    try { return new Date(parseInt(s)).toISOString().slice(0, 10); } catch { /* ignore */ }
  }
  // Epoch s
  if (/^\d{10}$/.test(s)) {
    try { return new Date(parseInt(s) * 1000).toISOString().slice(0, 10); } catch { /* ignore */ }
  }
  // Natural language
  try {
    const d = new Date(s);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  } catch { /* ignore */ }
  return s.slice(0, 40); // store raw as last resort
}

export function normalizeTimestamp(v: unknown): string | null {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;
  const iso = s.includes('T') || s.includes('Z') || s.includes(' ') ? s : `${s}T00:00:00Z`;
  try {
    const d = new Date(iso);
    if (!isNaN(d.getTime())) return d.toISOString();
  } catch { /* ignore */ }
  return s;
}

// ── Build a full pipeline_properties record from a normalized payload ───
export interface PipelineRecordInput {
  source: string;
  source_listing_id: string;
  source_url?: string | null;
  folder_name?: string | null;
  folder_id?: string | null;
  title?: string | null;
  address?: string | null;
  unit_number?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  county?: string | null;
  neighborhood?: string | null;
  lat?: number | null;
  lng?: number | null;
  location_context?: string | null;
  property_type?: string | null;
  property_subtype?: string | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  half_bathrooms?: number | null;
  total_bathrooms?: number | null;
  square_footage?: number | null;
  lot_size_sqft?: number | null;
  year_built?: number | null;
  floors?: number | null;
  garage_spaces?: number | null;
  total_units?: number | null;
  has_basement?: boolean | null;
  has_central_air?: boolean | null;
  virtual_tour_url?: string | null;
  monthly_rent?: number | null;
  original_monthly_rent?: number | null;
  security_deposit?: number | null;
  last_months_rent?: number | null;
  application_fee?: number | null;
  pet_deposit?: number | null;
  admin_fee?: number | null;
  move_in_special?: string | null;
  parking_fee?: number | null;
  hoa_fee?: number | null;
  hoa_fee_frequency?: string | null;
  tax_annual_amount?: number | null;
  tax_value?: number | null;
  description?: string | null;
  original_description?: string | null;
  showing_instructions?: string | null;
  available_date?: string | null;
  minimum_lease_months?: number | null;
  lease_terms?: string | null;
  pets_allowed?: boolean | null;
  pet_types_allowed?: string | null;
  pet_weight_limit?: number | null;
  pet_details?: string | null;
  smoking_allowed?: boolean | null;
  parking?: string | null;
  ev_charging?: string | null;
  amenities?: string | null;
  appliances?: string | null;
  utilities_included?: string | null;
  flooring?: string | null;
  heating_type?: string | null;
  cooling_type?: string | null;
  laundry_type?: string | null;
  original_image_urls?: string | null;
  local_image_paths?: string | null;
  agent_name?: string | null;
  broker_name?: string | null;
  agent_image_url?: string | null;
  poster_landlord_id?: string | null;
  original_data?: string | Record<string, unknown> | null;
  source_raw_payload?: string | Record<string, unknown> | null;
  field_provenance?: string | Record<string, unknown> | null;
  structural_details?: string | Record<string, unknown> | null;
  utility_details?: string | Record<string, unknown> | null;
  financial_details?: string | Record<string, unknown> | null;
  location_details?: string | Record<string, unknown> | null;
  source_facts_ledger?: string | Record<string, unknown> | null;
  unmapped_attributes?: string | Record<string, unknown> | null;
  floor_plans?: string | unknown[] | null;
  videos?: string | unknown[] | null;
  edited_fields?: string | null;
  inferred_features?: string | null;
  listed_at?: string | null;
  original_listing_date?: string | null;
  source_last_updated_at?: string | null;
  imported_at?: string | null;
  _imported_at?: string | null;
  source_status?: string | null;
  last_verified_at?: string | null;
  published_at?: string | null;
  choice_property_id?: string | null;
  scraped_at?: string | null;
  updated_at?: string | null;
  _import?: string | null;
  normalized_address_key?: string | null;
  rental_eligibility_status?: string | null;
  is_dual_listed?: boolean | null;
  cleaning_fee?: number | null;
  cleaning_fee_refundable?: boolean | null;
  key_deposit?: number | null;
  minimum_income_multiplier?: number | null;
  minimum_credit_score?: number | null;
  required_documents?: string[] | null;
  public_context?: string | Record<string, unknown> | null;
  maintenance_profile?: string | Record<string, unknown> | null;
  maintenance_facts_raw?: string | Record<string, unknown> | null;
  missing_detail_stage?: boolean | null;
}

export function buildPipelineRecord(body: PipelineRecordInput): Record<string, unknown> {
  const source = normalizeSource(body.source);
  const propType = normalizePropType(body.property_type);
  const listedAt = normalizeDate(body.listed_at) ?? normalizeDate(body.original_listing_date) ?? null;
  const now = new Date().toISOString();
  const sourceLastUpdatedAt = normalizeTimestamp(body.source_last_updated_at) ?? normalizeTimestamp(body.updated_at) ?? null;
  const importedAt = normalizeTimestamp(body.imported_at) ?? normalizeTimestamp(body._imported_at) ?? normalizeTimestamp(body.scraped_at) ?? now;
  const publishedAt = normalizeTimestamp(body.published_at) ?? null;
  const sourceStatus = safeStr(body.source_status) ?? 'available';
  const lastVerifiedAt = normalizeTimestamp(body.last_verified_at) ?? null;

  const title = safeStr(body.title) ??
    (safeStr(body.address)
      ? (safeStr(body.city) && safeStr(body.state)
          ? `${safeStr(body.address)}, ${safeStr(body.city)}, ${safeStr(body.state)}`
          : safeStr(body.address))
      : ((body.bedrooms ? `${body.bedrooms}BR ` : '') +
         (propType ?? 'Rental') +
         (body.city ? ` in ${body.city}` : '')));

  // Ingestion-level Safety Net: Harvest features from narrative if structured fields are missing
  // (never override explicit confirmed_absent facts recorded in source_facts_ledger)
  const parsedFactsLedger = safeJsonValue(body.source_facts_ledger);
  const ledgerFacts =
    parsedFactsLedger && typeof parsedFactsLedger === 'object' && !Array.isArray(parsedFactsLedger)
      ? ((parsedFactsLedger as Record<string, unknown>).facts as Record<string, { state?: string }> | undefined) || {}
      : {};
  const isConfirmedAbsent = (key: string) => ledgerFacts[key]?.state === 'confirmed_absent';

  const rawDescForHarvest = safeStr(body.original_description) ?? safeStr(body.description) ?? '';
  const harvested = extractFeaturesFromNarrative(rawDescForHarvest);

  let finalAppliances = body.appliances;
  if (isEmpty(finalAppliances) && harvested.appliances && !isConfirmedAbsent('appliances')) {
    finalAppliances = harvested.appliances;
  }
  const finalParking = safeStr(body.parking) ?? (isConfirmedAbsent('garage') ? null : harvested.parking) ?? null;
  const finalGarageSpaces = safeInt(body.garage_spaces) ?? (!isConfirmedAbsent('garage') && harvested.garage_spaces ? safeInt(harvested.garage_spaces) : null);
  const finalLaundry = safeStr(body.laundry_type) ?? (isConfirmedAbsent('laundry') ? null : harvested.laundry_type) ?? null;
  let finalFlooring = body.flooring;
  if (isEmpty(finalFlooring) && harvested.flooring && !isConfirmedAbsent('flooring')) {
    finalFlooring = harvested.flooring;
  }
  const finalCooling = safeStr(body.cooling_type) ?? (isConfirmedAbsent('cooling') ? null : harvested.cooling_type) ?? null;
  const finalHeating = safeStr(body.heating_type) ?? (isConfirmedAbsent('heating') ? null : harvested.heating_type) ?? null;
  const finalHasCentralAir = safeBool(body.has_central_air) ?? (!isConfirmedAbsent('central_air') && harvested.has_central_air === true ? true : null);
  const finalHasBasement = safeBool(body.has_basement) ?? (!isConfirmedAbsent('basement') && harvested.has_basement === true ? true : null);

  // Filter out any prohibited smoking tags or lease durations from amenities
  let cleanedAmenities: string[] = [];
  try {
    const rawAm = typeof body.amenities === 'string' ? JSON.parse(body.amenities || '[]') : (body.amenities || []);
    if (Array.isArray(rawAm)) {
      cleanedAmenities = rawAm.filter(a => typeof a === 'string' && !/smoke|smoking|tobacco/i.test(a) && !/\b(?:\d+[\s-]*month|lease\s*term)\b/i.test(a));
    }
  } catch (_) {}
  if (harvested.amenities) {
    harvested.amenities.forEach((a: string) => { if (!cleanedAmenities.includes(a)) cleanedAmenities.push(a); });
  }

  const parsedUtilDetails = safeJsonValue(body.utility_details);
  const normalizedUtilityDetails =
    parsedUtilDetails && typeof parsedUtilDetails === 'object' && !Array.isArray(parsedUtilDetails)
      ? {
          ...(parsedUtilDetails as Record<string, unknown>),
          ...((parsedUtilDetails as Record<string, unknown>).utility_matrix
            ? {
                utility_matrix: normalizeUtilityMatrix(
                  (parsedUtilDetails as Record<string, unknown>).utility_matrix,
                ),
              }
            : {}),
        }
      : parsedUtilDetails;

  const originalData = JSON.stringify({
    zpid:        body.source_listing_id,
    detailUrl:   body.source_url,
    homeType:    propType,
    _source:     source,
    _import:     body._import ?? 'browser-extension-v2',
    _imported_at: now,
  });

  // Fractional bathroom safety net: Zillow RESO often sets bathrooms = full + half (room count, e.g. 3)
  // alongside bathroomsFull: 2, bathroomsHalf: 1. Reconstruct decimal 2.5 baths + half_bathrooms: 1.
  let normalizedBaths = safeFloat(body.bathrooms);
  let normalizedHalfBaths = safeInt(body.half_bathrooms);
  let normalizedTotalBaths = safeFloat(body.total_bathrooms) ?? normalizedBaths;
  try {
    const rawPayloadObj = typeof body.source_raw_payload === 'string'
      ? JSON.parse(body.source_raw_payload)
      : (body.source_raw_payload && typeof body.source_raw_payload === 'object'
          ? (body.source_raw_payload as Record<string, unknown>)
          : null);
    const rfObj = rawPayloadObj && rawPayloadObj.resoFacts && typeof rawPayloadObj.resoFacts === 'object'
      ? (rawPayloadObj.resoFacts as Record<string, unknown>)
      : null;
    const rfFull = safeInt(rfObj?.bathroomsFull ?? rawPayloadObj?.bathroomsFull);
    const rfHalf = safeInt(rfObj?.bathroomsHalf ?? rawPayloadObj?.bathroomsHalf);
    if (rfFull !== null && rfHalf !== null && rfHalf > 0) {
      if (normalizedBaths === null || normalizedBaths === rfFull + rfHalf || normalizedHalfBaths === null) {
        normalizedBaths = Number((rfFull + rfHalf * 0.5).toFixed(2));
        normalizedHalfBaths = rfHalf;
        normalizedTotalBaths = normalizedBaths;
      }
    }
  } catch (_) {}

  const record: Record<string, unknown> = {
    // Identity
    id:                   genId(),
    source,
    source_url:           safeStr(body.source_url),
    source_listing_id:    body.source_listing_id,
    status:               'scraped',

    // Address
    title,
    address:              safeStr(body.address),
    unit_number:          safeStr(body.unit_number),
    city:                 safeStr(body.city),
    state:                safeStr(body.state),
    zip:                  safeStr(body.zip),
    county:               safeStr(body.county),
    neighborhood:         safeStr(body.neighborhood),
    lat:                  safeFloat(body.lat),
    lng:                  safeFloat(body.lng),
    location_context:     safeStr(body.location_context),

    // Property details
    property_type:        propType,
    property_subtype:     safeStr(body.property_subtype),
    bedrooms:             safeInt(body.bedrooms),
    bathrooms:            normalizedBaths,
    half_bathrooms:       normalizedHalfBaths,
    total_bathrooms:      normalizedTotalBaths,
    square_footage:       safeInt(body.square_footage),
    lot_size_sqft:        safeInt(body.lot_size_sqft),
    year_built:           safeInt(body.year_built),
    floors:               safeInt(body.floors),
    garage_spaces:        finalGarageSpaces,
    total_units:          safeInt(body.total_units),
    has_basement:         finalHasBasement,
    has_central_air:      finalHasCentralAir,
    virtual_tour_url:     safeStr(body.virtual_tour_url),

    // Financials
    monthly_rent:         safeInt(body.monthly_rent),
    original_monthly_rent: safeFloat(body.original_monthly_rent) ?? safeInt(body.monthly_rent),
    security_deposit:     safeInt(body.security_deposit),
    last_months_rent:     safeInt(body.last_months_rent),
    application_fee:      safeInt(body.application_fee),
    pet_deposit:          safeInt(body.pet_deposit),
    admin_fee:            safeInt(body.admin_fee),
    move_in_special:      safeStr(body.move_in_special) ?? extractMoveInSpecialFromNarrative(rawDescForHarvest),
    parking_fee:          safeInt(body.parking_fee),
    hoa_fee:              safeInt(body.hoa_fee),
    hoa_fee_frequency:    sanitizeHoaFeeFrequency(body.hoa_fee_frequency),
    tax_annual_amount:    safeInt(body.tax_annual_amount),
    tax_value:            safeInt(body.tax_value) ?? safeInt(body.tax_annual_amount),

    // Listing details (capture source values into pipeline; Choice publish enforces public rules)
    description:          safeStr(body.description),
    original_description: safeStr(body.original_description) ?? safeStr(body.description),
    showing_instructions: safeStr(body.showing_instructions),
    available_date:       normalizeDate(body.available_date),
    minimum_lease_months: safeInt(body.minimum_lease_months),
    lease_terms:          safeJsonStr(body.lease_terms) ?? '[]',

    // Pets & policies
    pets_allowed:         safeBool(body.pets_allowed),
    pet_types_allowed:    safeJsonStr(body.pet_types_allowed) ?? '[]',
    pet_weight_limit:     safeInt(body.pet_weight_limit),
    pet_details:          safeStr(body.pet_details),
    smoking_allowed:      safeBool(body.smoking_allowed),

    // Amenities & features
    parking:              finalParking,
    ev_charging:          safeStr(body.ev_charging),
    amenities:            safeJsonStr(cleanedAmenities) ?? '[]',
    appliances:           safeJsonStr(finalAppliances) ?? '[]',
    utilities_included:   safeJsonStr(body.utilities_included) ?? '[]',
    flooring:             safeJsonStr(finalFlooring) ?? '[]',
    heating_type:         finalHeating,
    cooling_type:         finalCooling,
    laundry_type:         finalLaundry,

    // Photos
    original_image_urls:  safeJsonStr(body.original_image_urls ?? (body as Record<string, unknown>).images) ?? '[]',
    local_image_paths:    safeJsonStr(body.local_image_paths) ?? '[]',

    // Agent / broker
    agent_name:           safeStr(body.agent_name),
    broker_name:          safeStr(body.broker_name),
    agent_image_url:      safeStr(body.agent_image_url),
    poster_landlord_id:   safeStr(body.poster_landlord_id),

    // Provenance and lifecycle metadata
    listed_at:            listedAt,
    source_last_updated_at: sourceLastUpdatedAt,
    imported_at:          importedAt,
    source_status:        sourceStatus,
    last_verified_at:     lastVerifiedAt,
    original_data:        safeJsonValue(body.original_data) ?? JSON.parse(originalData),
    source_raw_payload:   safeJsonValue(body.source_raw_payload),
    field_provenance:     safeJsonValue(body.field_provenance) ?? {
      source,
      imported_at: importedAt,
      import_channel: body._import ?? 'browser-extension-v2',
    },
    structural_details:   safeJsonValue(body.structural_details),
    utility_details:      normalizedUtilityDetails,
    financial_details:    safeJsonValue(body.financial_details),
    location_details:     safeJsonValue(body.location_details),
    source_facts_ledger:  parsedFactsLedger ?? {},
    unmapped_attributes:  safeJsonValue(body.unmapped_attributes) ?? {},
    floor_plans:          safeJsonValue(body.floor_plans),
    videos:               safeJsonValue(body.videos),
    edited_fields:        safeStr(body.edited_fields) ?? '[]',
    inferred_features:    safeStr(body.inferred_features) ?? '[]',
    published_at:         publishedAt,
    choice_property_id:   safeStr(body.choice_property_id),
    scraped_at:           safeStr(body.scraped_at) ?? now,
    updated_at:           safeStr(body.updated_at) ?? now,
    normalized_address_key:    safeStr(body.normalized_address_key),
    rental_eligibility_status: safeStr(body.rental_eligibility_status),
    is_dual_listed:            safeBool(body.is_dual_listed) ?? false,
  };

  // ── Advanced Import Intelligence Layers (non-destructive, zero reordering) ──
  const bodyAny = body as Record<string, unknown>;
  const narrativeFacts = extractLeasingFactsFromNarrative(
    safeStr(record.original_description) ?? safeStr(record.description),
    safeInt(record.monthly_rent),
  );

  // Layer 1: Fill ONLY missing fee/requirement fields from narrative quotes
  const pickNumOrNull = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  };
  if (record.admin_fee == null && narrativeFacts.admin_fee) {
    record.admin_fee = Math.round(narrativeFacts.admin_fee.value);
  }
  if (record.parking_fee == null && narrativeFacts.parking_fee) {
    record.parking_fee = Math.round(narrativeFacts.parking_fee.value);
  }
  if (record.last_months_rent == null && narrativeFacts.last_months_rent) {
    record.last_months_rent = Math.round(narrativeFacts.last_months_rent.value);
  }
  const cleanFeeVal = pickNumOrNull(bodyAny.cleaning_fee) ?? narrativeFacts.cleaning_fee?.value ?? null;
  if (cleanFeeVal !== null) record.cleaning_fee = cleanFeeVal;
  if (typeof bodyAny.cleaning_fee_refundable === 'boolean') {
    record.cleaning_fee_refundable = bodyAny.cleaning_fee_refundable;
  } else if (narrativeFacts.cleaning_fee_refundable) {
    record.cleaning_fee_refundable = narrativeFacts.cleaning_fee_refundable.value;
  }
  const keyDepVal = pickNumOrNull(bodyAny.key_deposit) ?? narrativeFacts.key_deposit?.value ?? null;
  if (keyDepVal !== null) record.key_deposit = keyDepVal;
  const incMultVal = pickNumOrNull(bodyAny.minimum_income_multiplier) ?? narrativeFacts.minimum_income_multiplier?.value ?? null;
  if (incMultVal !== null && incMultVal > 0 && incMultVal <= 10) {
    record.minimum_income_multiplier = incMultVal;
  }
  const minCredVal = safeInt(bodyAny.minimum_credit_score) ?? (narrativeFacts.minimum_credit_score ? Math.round(narrativeFacts.minimum_credit_score.value) : null);
  if (minCredVal !== null && minCredVal >= 300 && minCredVal <= 850) {
    record.minimum_credit_score = minCredVal;
  }
  if (Array.isArray(bodyAny.required_documents) && bodyAny.required_documents.length > 0) {
    record.required_documents = bodyAny.required_documents.map((d) => String(d).trim()).filter(Boolean).slice(0, 20);
  } else if (narrativeFacts.required_documents) {
    record.required_documents = narrativeFacts.required_documents.value;
  }

  // Merge narrative utility hints into utility_details.utility_matrix ONLY where currently n/a
  if (Object.keys(narrativeFacts.utility_hints).length > 0) {
    const baseUd = (record.utility_details && typeof record.utility_details === 'object' && !Array.isArray(record.utility_details))
      ? { ...(record.utility_details as Record<string, unknown>) }
      : {};
    const existingMatrix = normalizeUtilityMatrix(baseUd.utility_matrix ?? {});
    for (const [k, hint] of Object.entries(narrativeFacts.utility_hints)) {
      if (existingMatrix[k] && existingMatrix[k].responsibility === 'n/a') {
        existingMatrix[k] = { responsibility: hint.responsibility, notes: hint.quote.slice(0, 200) };
      }
    }
    record.utility_details = { ...baseUd, utility_matrix: existingMatrix };
  }

  // Record quoted narrative extraction evidence inside field_provenance
  const hasNarrativeEvidence = Object.keys(narrativeFacts.utility_hints).length > 0 ||
    Object.keys(narrativeFacts).some((k) => k !== 'utility_hints');
  if (hasNarrativeEvidence) {
    const fp = (record.field_provenance && typeof record.field_provenance === 'object' && !Array.isArray(record.field_provenance))
      ? { ...(record.field_provenance as Record<string, unknown>) }
      : {};
    fp.narrative_facts = narrativeFacts;
    record.field_provenance = fp;
  }

  // Clean Zillow misclassified interior items out of structural_details.exterior_features
  if (record.structural_details && typeof record.structural_details === 'object' && !Array.isArray(record.structural_details)) {
    const sdObj = { ...(record.structural_details as Record<string, unknown>) };
    if (sdObj.exterior_features) {
      const cleanedExt = cleanMisclassifiedExteriorFeatures(sdObj.exterior_features, sdObj.interior_features);
      if (cleanedExt.moved.length > 0) {
        sdObj.exterior_features = cleanedExt.exterior.length ? cleanedExt.exterior : null;
        sdObj.interior_features = cleanedExt.interior.length ? cleanedExt.interior : null;
        record.structural_details = sdObj;
      }
    }
  }

  // Phase 2: Structured maintenance_profile + lossless maintenance_facts_raw sentence bank
  const maintResult = extractMaintenanceProfile(record);
  record.maintenance_profile = maintResult.profile;
  record.maintenance_facts_raw = maintResult.facts_raw;

  // Flag search-stage/stub imports lacking description AND structured resoFacts
  const hasRichText = typeof record.original_description === 'string' && record.original_description.trim().length >= 30;
  const hasStruct = Boolean(
    record.structural_details && typeof record.structural_details === 'object' &&
    Object.values(record.structural_details as Record<string, unknown>).some((v) => v != null && !(Array.isArray(v) && v.length === 0))
  );
  record.missing_detail_stage = Boolean((bodyAny.missing_detail_stage === true) || (!hasRichText && !hasStruct));

  // Layer 3: Deterministic public context (EPA pre-1978 lead-paint flag)
  if (bodyAny.public_context && typeof bodyAny.public_context === 'object' && !Array.isArray(bodyAny.public_context)) {
    record.public_context = bodyAny.public_context;
  }
  record.public_context = computePublicContextFlags(record);

  // Layer 4: Photo annotations (preserves 100% exact original photo order & count)
  const photoAnnotations = annotatePhotoEntries(record.original_image_urls);
  record.photo_annotations = photoAnnotations;

  // Layer 5: Completeness score (0–100), missing critical fields, and anomaly flags
  const comp = computeCompletenessAndAnomalies(record, photoAnnotations);
  record.completeness_score = comp.score;
  record.missing_critical_fields = comp.missing_critical_fields;
  record.anomaly_flags = comp.anomaly_flags;

  // Layer 6: Source snapshot hash for re-scrape drift detection
  record.source_snapshot_hash = computeSourceSnapshotHash(record);

  record.data_quality_score = qualityScore(record);
  record.missing_fields     = missingFields(record);

  return record;
}