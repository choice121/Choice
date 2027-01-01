// ============================================================
// Choice Properties — Shared Batch Publishing & Client Privacy Shield
// Phase 8: Batch-scoped publishing, per-batch rent/description overlays,
// strict client-safe field projection, and leak detection.
// ============================================================

import { sanitizeMaintenanceProfileForClient } from './maintenance-profile.ts';
import {
  type ApplicationFeeDisplay,
  type DepositPolicy,
  type MoveInSpecialConfig,
  type ScreeningPolicy,
  computeEffectiveDeposit,
  sanitizeApplicationFeeDisplay,
  sanitizeDepositPolicy,
  sanitizeMoveInSpecialConfig,
  sanitizeScreeningPolicy,
} from './terms-policy.ts';
import { STANDARD_UTILITY_KEYS } from './utility-matrix.ts';

export interface BatchOverlaySnapshot {
  property_id?: string | null;
  published_rent?: number | string | null;
  monthly_rent?: number | string | null;
  published_description?: string | null;
}

export interface ClientOverridesSnapshot {
  monthly_rent?: number;
  security_deposit?: number;
  admin_fee?: number;
  cleaning_fee?: number;
  cleaning_fee_refundable?: boolean;
  key_deposit?: number;
  last_months_rent?: number;
  parking_fee?: number;
  minimum_income_multiplier?: number;
  minimum_credit_score?: number;
  required_documents?: string[];
  default_rent_due_day?: number;
  default_proration_method?: 'daily' | '30day' | 'none';
  default_late_fee_flat?: number;
  default_late_fee_daily?: number;
  utility_matrix?: Record<string, {
    responsibility: 'tenant' | 'landlord' | 'shared' | 'n/a';
    notes: string;
    billing_method?: string;
    monthly_amount?: number | null;
    verification_tier?: string;
  }>;
  move_in_special?: string;
  move_in_special_config?: MoveInSpecialConfig;
  deposit_policy?: DepositPolicy;
  screening_policy?: ScreeningPolicy;
  lease_terms?: string;
  minimum_lease_months?: number | null;
  lease_term_options?: string[];
  application_fee_display?: ApplicationFeeDisplay;
  benefit_summary?: string;
  description_mode?: 'manual_rewrite' | 'sanitize_only';
  client_note?: string;
  published_description?: string;
}

export interface ClientPhotoRow {
  id?: string;
  property_id?: string;
  url: string;
  file_id?: string | null;
  display_order?: number | null;
  is_hero?: boolean | null;
  caption?: string | null;
  room_label?: string | null;
  media_type?: string | null;
}

export const CLIENT_SAFE_PROPERTY_FIELDS = [
  'id',
  'status',
  'title',
  'description',
  'address',
  'unit_number',
  'city',
  'state',
  'zip',
  'county',
  'neighborhood',
  'location_context',
  'lat',
  'lng',
  'property_type',
  'property_subtype',
  'year_built',
  'floors',
  'total_units',
  'bedrooms',
  'bathrooms',
  'half_bathrooms',
  'total_bathrooms',
  'square_footage',
  'lot_size_sqft',
  'garage_spaces',
  'monthly_rent',
  'security_deposit',
  'move_in_special_config',
  'last_months_rent',
  'application_fee',
  'admin_fee',
  'cleaning_fee',
  'cleaning_fee_refundable',
  'key_deposit',
  'hoa_fee',
  'hoa_fee_frequency',
  'parking',
  'parking_fee',
  'ev_charging',
  'amenities',
  'appliances',
  'utilities_included',
  'utility_details',
  'structural_details',
  'location_details',
  'flooring',
  'heating_type',
  'cooling_type',
  'laundry_type',
  'has_basement',
  'has_central_air',
  'floor_plans',
  'minimum_income_multiplier',
  'required_documents',
  'default_rent_due_day',
  'default_proration_method',
  'default_late_fee_flat',
  'default_late_fee_daily',
  'maintenance_profile',
  'maintenance_facts_raw',
  'application_fee_display',
  'public_context',
  'featured',
  'created_at',
  'updated_at',
] as const;

export const CLIENT_SAFE_PROPERTY_SELECT = CLIENT_SAFE_PROPERTY_FIELDS.join(', ');

export const CLIENT_SAFE_COLLECTION_SELECT = [
  'id',
  'title',
  'address',
  'unit_number',
  'city',
  'state',
  'zip',
  'monthly_rent',
  'bedrooms',
  'bathrooms',
  'half_bathrooms',
  'square_footage',
  'property_type',
  'featured',
  'status',
].join(', ');

export const CLIENT_SAFE_PHOTO_SELECT =
  'id, property_id, url, file_id, display_order, is_hero, caption, room_label, media_type';

export const FORBIDDEN_INTERNAL_FIELDS = new Set<string>([
  'landlords',
  'landlord_id',
  'poster_landlord_id',
  'owner_id',
  'agent_name',
  'broker_name',
  'agent_image_url',
  'poster_type',
  'poster_profile_name',
  'poster_profile_url',
  'poster_contact_info',
  'source_url',
  'source_listing_id',
  'source',
  'original_data',
  'source_raw_payload',
  'field_provenance',
  'source_facts_ledger',
  'unmapped_attributes',
  'field_verification_status',
  'verification_conflicts',
  'verification_status',
  'validation_status',
  'validation_report',
  'review_reason',
  'normalized_address_key',
  'rental_eligibility_status',
  'rental_eligibility_reason',
  'is_dual_listed',
  'financial_details',
  'tax_annual_amount',
  'tax_value',
  'zestimate',
  'rent_zestimate',
  'rentZestimate',
  'showing_instructions',
  'admin_notes',
  'batch_id',
  'batch_uuid',
  'original_description',
  'original_monthly_rent',
  'approved_description',
  'listed_at',
  'source_last_updated_at',
  'imported_at',
  'scraped_at',
  'last_verified_at',
  'source_status',
  'virtual_tour_url',
  'videos',
  'available_date',
  'pets_allowed',
  'pet_types_allowed',
  'pet_weight_limit',
  'pet_details',
  'pet_deposit',
  'smoking_allowed',
  'source_commercial_facts',
]);

const EXTERNAL_PORTAL_RE =
  /(?:https?:\/\/(?:www\.)?(?:zillow\.com|realtor\.com|apartments\.com|redfin\.com|turbotenant\.com|rentspree\.com|appfolio\.com|insidemaps\.com)\b|\b(?:insidemaps\.com|turbotenant)\b)/i;

const PRIVATE_LABEL_RE = /\bprivate\s+placement\b/i;

const EXCLUDED_NESTED_KEY_RE =
  /(?:^|_)(?:zestimate|rent_?zestimate|price_?history|tax_?history|tax_annual_amount|tax_value|source_url|source_raw_payload|original_data|field_provenance|source_facts_ledger|unmapped_attributes|field_verification_status|verification_conflicts|agent_name|broker_name|showing_instructions|admin_notes|benchmark|comparable|comps)(?:$|_)/i;

function parseMaybeJsonObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof obj === 'string') {
    const trimmed = obj.trim();
    if (!trimmed || trimmed === '{}') return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return obj as Record<string, unknown>;
}

function cleanSafePrimitiveOrList(val: unknown): unknown {
  if (val == null) return undefined;
  if (typeof val === 'boolean' || typeof val === 'number') {
    return typeof val === 'number' && !Number.isFinite(val) ? undefined : val;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || EXTERNAL_PORTAL_RE.test(trimmed)) return undefined;
    return trimmed;
  }
  if (Array.isArray(val)) {
    const cleaned = val
      .map((item) => cleanSafePrimitiveOrList(item))
      .filter((item) => item !== undefined);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_INTERNAL_FIELDS.has(k) || EXCLUDED_NESTED_KEY_RE.test(k)) continue;
      const cleaned = cleanSafePrimitiveOrList(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

export function sanitizeLocationDetailsForClient(raw: unknown): Record<string, unknown> | null {
  const src = parseMaybeJsonObject(raw);
  if (!src) return null;

  const out: Record<string, unknown> = {};
  const SAFE_STRING_OR_ARRAY_KEYS = [
    'county',
    'neighborhood',
    'subdivision',
    'school_district',
    'elementary_school_district',
    'middle_or_junior_school_district',
    'high_school_district',
    'community_features',
    'nearby_places_source',
    'nearby_places_distance_note',
    'nearby_places_fetched_at',
  ];

  for (const key of SAFE_STRING_OR_ARRAY_KEYS) {
    if (key in src && src[key] != null) {
      const cleaned = cleanSafePrimitiveOrList(src[key]);
      if (cleaned !== undefined) out[key] = cleaned;
    }
  }

  for (const scoreKey of ['walk_score', 'transit_score', 'bike_score']) {
    if (scoreKey in src && src[scoreKey] != null && src[scoreKey] !== '') {
      const n = Number(src[scoreKey]);
      if (Number.isInteger(n) && n >= 0 && n <= 100) {
        out[scoreKey] = n;
      }
    }
  }

  if (Array.isArray(src.schools)) {
    const safeSchools = src.schools
      .map((sch) => {
        if (typeof sch === 'string') {
          const s = sch.trim();
          return s && !EXTERNAL_PORTAL_RE.test(s) ? s : null;
        }
        if (sch && typeof sch === 'object' && !Array.isArray(sch)) {
          const rec = sch as Record<string, unknown>;
          const item: Record<string, unknown> = {};
          for (const sk of ['name', 'title', 'level', 'type', 'grades', 'district', 'distance', 'rating']) {
            const cleaned = cleanSafePrimitiveOrList(rec[sk]);
            if (cleaned !== undefined) item[sk] = cleaned;
          }
          return Object.keys(item).length > 0 ? item : null;
        }
        return null;
      })
      .filter((s) => s !== null);
    if (safeSchools.length > 0) out.schools = safeSchools;
  }

  const rawInsights = parseMaybeJsonObject(src.insights);
  if (rawInsights) {
    const safeInsights: Record<string, unknown> = {};
    const SAFE_INSIGHT_KEYS = [
      'level',
      'walk_score',
      'transit_score',
      'bike_score',
      'location_context',
      'nearby_counts',
      'nearby_highlights',
      'reverse_geocode_city',
      'reverse_geocode_county',
      'census_school_district',
    ];
    for (const ik of SAFE_INSIGHT_KEYS) {
      if (ik in rawInsights && rawInsights[ik] != null) {
        const cleaned = cleanSafePrimitiveOrList(rawInsights[ik]);
        if (cleaned !== undefined) safeInsights[ik] = cleaned;
      }
    }
    if (Object.keys(safeInsights).length > 0) {
      out.insights = safeInsights;
    }
  }

  if (Array.isArray(src.nearby_places)) {
    const safePlaces = src.nearby_places
      .slice(0, 40)
      .map((pl) => {
        if (!pl || typeof pl !== 'object' || Array.isArray(pl)) return null;
        const rec = pl as Record<string, unknown>;
        const name = cleanSafePrimitiveOrList(rec.name);
        const category = cleanSafePrimitiveOrList(rec.category);
        if (typeof name !== 'string' || !name || typeof category !== 'string' || !category) return null;
        const item: Record<string, unknown> = { name, category };
        const lat = Number(rec.lat);
        const lng = Number(rec.lng);
        if (Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lng) && lng >= -180 && lng <= 180) {
          item.lat = lat;
          item.lng = lng;
        }
        if (rec.distance_m != null && rec.distance_m !== '') {
          const dm = Number(rec.distance_m);
          if (Number.isFinite(dm) && dm >= 0 && dm <= 100000) item.distance_m = Math.round(dm);
        }
        if (rec.distance_miles != null && rec.distance_miles !== '') {
          const dmi = Number(rec.distance_miles);
          if (Number.isFinite(dmi) && dmi >= 0 && dmi <= 100) item.distance_miles = Math.round(dmi * 100) / 100;
        }
        if (rec.rating != null && rec.rating !== '') {
          const rt = Number(rec.rating);
          if (Number.isFinite(rt) && rt >= 0 && rt <= 5) item.rating = Math.round(rt * 10) / 10;
        }
        if (rec.user_ratings_total != null && rec.user_ratings_total !== '') {
          const urt = Math.round(Number(rec.user_ratings_total));
          if (Number.isInteger(urt) && urt >= 0 && urt <= 5000000) item.user_ratings_total = urt;
        }
        for (const sk of ['address', 'place_provider']) {
          if (rec[sk] != null) {
            const cleaned = cleanSafePrimitiveOrList(rec[sk]);
            if (typeof cleaned === 'string' && cleaned) item[sk] = cleaned;
          }
        }
        return item;
      })
      .filter((p) => p !== null);
    if (safePlaces.length > 0) out.nearby_places = safePlaces;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizeStructuralDetailsForClient(raw: unknown): Record<string, unknown> | null {
  const src = parseMaybeJsonObject(raw);
  if (!src) return null;
  const cleaned = cleanSafePrimitiveOrList(src);
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && Object.keys(cleaned).length > 0
    ? (cleaned as Record<string, unknown>)
    : null;
}

export function sanitizeUtilityDetailsForClient(raw: unknown): Record<string, unknown> | null {
  const src = parseMaybeJsonObject(raw);
  if (!src) return null;
  const cleaned = cleanSafePrimitiveOrList(src);
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && Object.keys(cleaned).length > 0
    ? (cleaned as Record<string, unknown>)
    : null;
}

const MAINTENANCE_FACT_FILTER_RE = /\b(?:s\s*&\s*s\s+property|invitation\s+homes|american\s+homes\s+4\s+rent|progress\s+residential|tricon|firstkey|main\s+street\s+renewal|pet\s+(?:deposit|fee|policy|friendly|allowed|restrictions?)|cats?\s+allowed|dogs?\s+allowed|lease\s+term|minimum\s+lease|available\s+(?:date|from|now)|move[- ]?in\s+date)\b/i;

export function sanitizeMaintenanceFactsRawForClient(raw: unknown): Array<Record<string, unknown>> | null {
  let list: unknown = raw;
  if (typeof list === 'string') {
    const trimmed = list.trim();
    if (!trimmed || trimmed === '[]') return null;
    try { list = JSON.parse(trimmed); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!text || EXTERNAL_PORTAL_RE.test(text) || PRIVATE_LABEL_RE.test(text) || MAINTENANCE_FACT_FILTER_RE.test(text)) {
      continue;
    }
    const originRaw = typeof rec.origin === 'string'
      ? rec.origin.trim()
      : (typeof rec.source === 'string' ? rec.source.trim() : 'listing');
    out.push({
      tag: typeof rec.tag === 'string' ? rec.tag.trim() : 'fact',
      origin: originRaw || 'listing',
      text,
    });
  }
  return out.length > 0 ? out : null;
}

export function sanitizePublicContextForClient(raw: unknown): Record<string, unknown> | null {
  const src = parseMaybeJsonObject(raw);
  if (!src) return null;
  const out: Record<string, unknown> = {};
  if (typeof src.lead_paint_pre_1978 === 'boolean') out.lead_paint_pre_1978 = src.lead_paint_pre_1978;
  if (typeof src.fema_flood_zone === 'string' && src.fema_flood_zone.trim()) out.fema_flood_zone = src.fema_flood_zone.trim();
  if (typeof src.fema_sfha === 'boolean') out.fema_sfha = src.fema_sfha;
  if (typeof src.fema_checked_at === 'string' && src.fema_checked_at.trim()) out.fema_checked_at = src.fema_checked_at.trim();
  if (typeof src.year_built_decade === 'string' && src.year_built_decade.trim()) out.year_built_decade = src.year_built_decade.trim();
  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizeClientPhotos(photos: unknown): ClientPhotoRow[] {
  if (!Array.isArray(photos)) return [];
  return photos
    .filter((ph): ph is Record<string, unknown> => Boolean(ph && typeof ph === 'object' && typeof (ph as Record<string, unknown>).url === 'string'))
    .map((ph) => ({
      id: ph.id ? String(ph.id) : undefined,
      property_id: ph.property_id ? String(ph.property_id) : undefined,
      url: String(ph.url),
      file_id: ph.file_id != null ? String(ph.file_id) : null,
      display_order: ph.display_order != null ? Number(ph.display_order) : null,
      is_hero: typeof ph.is_hero === 'boolean' ? ph.is_hero : null,
      caption: ph.caption != null ? String(ph.caption) : null,
      room_label: ph.room_label != null ? String(ph.room_label) : null,
      media_type: ph.media_type != null ? String(ph.media_type) : 'photo',
    }))
    .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
}

const VALID_OVERRIDE_UTILITY_KEYS = new Set<string>(STANDARD_UTILITY_KEYS as readonly string[]);

const VALID_OVERRIDE_RESPONSIBILITIES = new Set<string>([
  'tenant', 'landlord', 'shared', 'n/a',
]);

const VALID_OVERRIDE_BILLING_METHODS = new Set<string>([
  'direct_account', 'included_in_rent', 'flat_monthly_fee', 'rubs_shared',
  'hoa_covered', 'owner_account_billback', 'not_applicable', 'confirm_in_lease',
]);

const VALID_OVERRIDE_VER_TIERS = new Set<string>([
  'confirmed', 'standard_default', 'batch_override', 'confirm_in_lease',
]);

function coerceNonNegativeMoney(v: unknown, max = 100000): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined;
  return Math.round(n * 100) / 100;
}

const OVERRIDE_VOUCHER_RE = /\b(?:section\s*8|housing\s+(?:choice\s+)?vouchers?|vouchers?|subsidized\s+housing|housing\s+authority|hcv|hud[- ]?vash)\b/i;

function sanitizeOverrideText(v: unknown, maxLen: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  if (EXTERNAL_PORTAL_RE.test(trimmed)) return undefined;
  if (PRIVATE_LABEL_RE.test(trimmed)) return undefined;
  if (OVERRIDE_VOUCHER_RE.test(trimmed)) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Strictly allowlists and validates per-client overrides stored on
 * `public.property_share_properties.client_overrides`.
 * `application_fee` is intentionally excluded (always $50 platform invariant).
 */
export function sanitizeClientOverrides(raw: unknown): ClientOverridesSnapshot {
  const src = parseMaybeJsonObject(raw);
  if (!src) return {};

  const out: ClientOverridesSnapshot = {};

  const rent = coerceNonNegativeMoney(src.monthly_rent, 100000);
  if (rent !== undefined && rent > 0) out.monthly_rent = rent;

  const deposit = coerceNonNegativeMoney(src.security_deposit, 200000);
  if (deposit !== undefined) out.security_deposit = deposit;

  const adminFee = coerceNonNegativeMoney(src.admin_fee, 50000);
  if (adminFee !== undefined) out.admin_fee = adminFee;

  const cleaningFee = coerceNonNegativeMoney(src.cleaning_fee, 25000);
  if (cleaningFee !== undefined) out.cleaning_fee = cleaningFee;

  if (typeof src.cleaning_fee_refundable === 'boolean') {
    out.cleaning_fee_refundable = src.cleaning_fee_refundable;
  }

  const keyDeposit = coerceNonNegativeMoney(src.key_deposit, 10000);
  if (keyDeposit !== undefined) out.key_deposit = keyDeposit;

  const lastMonthsRent = coerceNonNegativeMoney(src.last_months_rent, 100000);
  if (lastMonthsRent !== undefined) out.last_months_rent = lastMonthsRent;

  const parkingFee = coerceNonNegativeMoney(src.parking_fee, 10000);
  if (parkingFee !== undefined) out.parking_fee = parkingFee;

  const lateFeeFlat = coerceNonNegativeMoney(src.default_late_fee_flat, 10000);
  if (lateFeeFlat !== undefined) out.default_late_fee_flat = lateFeeFlat;

  const lateFeeDaily = coerceNonNegativeMoney(src.default_late_fee_daily, 1000);
  if (lateFeeDaily !== undefined) out.default_late_fee_daily = lateFeeDaily;

  if (src.minimum_income_multiplier !== null && src.minimum_income_multiplier !== undefined && src.minimum_income_multiplier !== '') {
    const mult = Number(src.minimum_income_multiplier);
    if (Number.isFinite(mult) && mult > 0 && mult <= 10) {
      out.minimum_income_multiplier = Math.round(mult * 100) / 100;
    }
  }

  if (src.minimum_credit_score !== null && src.minimum_credit_score !== undefined && src.minimum_credit_score !== '') {
    const score = Math.round(Number(src.minimum_credit_score));
    if (Number.isInteger(score) && score >= 300 && score <= 850) {
      out.minimum_credit_score = score;
    }
  }

  if (src.default_rent_due_day !== null && src.default_rent_due_day !== undefined && src.default_rent_due_day !== '') {
    const day = Math.round(Number(src.default_rent_due_day));
    if (Number.isInteger(day) && day >= 1 && day <= 28) {
      out.default_rent_due_day = day;
    }
  }

  if (typeof src.default_proration_method === 'string') {
    const m = src.default_proration_method.trim().toLowerCase();
    if (m === 'daily' || m === '30day' || m === 'none') {
      out.default_proration_method = m;
    }
  }

  if (Array.isArray(src.required_documents)) {
    const docs = src.required_documents
      .map((d) => sanitizeOverrideText(d, 120))
      .filter((d): d is string => Boolean(d))
      .slice(0, 20);
    if (docs.length > 0) out.required_documents = docs;
  }

  const rawMatrix = parseMaybeJsonObject(src.utility_matrix);
  if (rawMatrix) {
    const matrixOut: NonNullable<ClientOverridesSnapshot['utility_matrix']> = {};
    for (const [key, val] of Object.entries(rawMatrix)) {
      if (!VALID_OVERRIDE_UTILITY_KEYS.has(key) || val == null) continue;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        const resp = (lower === 'na' || lower === 'none' || lower === '')
          ? 'n/a'
          : (VALID_OVERRIDE_RESPONSIBILITIES.has(lower) ? lower : 'n/a');
        matrixOut[key] = { responsibility: resp as 'tenant' | 'landlord' | 'shared' | 'n/a', notes: '' };
      } else if (typeof val === 'object' && !Array.isArray(val)) {
        const entry = val as Record<string, unknown>;
        const lower = typeof entry.responsibility === 'string' ? entry.responsibility.trim().toLowerCase() : 'n/a';
        const resp = (lower === 'na' || lower === 'none' || lower === '')
          ? 'n/a'
          : (VALID_OVERRIDE_RESPONSIBILITIES.has(lower) ? lower : 'n/a');
        const notes = typeof entry.notes === 'string' ? entry.notes.trim().slice(0, 500) : '';
        const bm = typeof entry.billing_method === 'string' && VALID_OVERRIDE_BILLING_METHODS.has(entry.billing_method.trim().toLowerCase())
          ? entry.billing_method.trim().toLowerCase()
          : undefined;
        const vt = typeof entry.verification_tier === 'string' && VALID_OVERRIDE_VER_TIERS.has(entry.verification_tier.trim().toLowerCase())
          ? entry.verification_tier.trim().toLowerCase()
          : undefined;
        const monthlyAmount = coerceNonNegativeMoney(entry.monthly_amount, 10000);
        matrixOut[key] = {
          responsibility: resp as 'tenant' | 'landlord' | 'shared' | 'n/a',
          notes: EXTERNAL_PORTAL_RE.test(notes) || PRIVATE_LABEL_RE.test(notes) ? '' : notes,
          ...(bm ? { billing_method: bm } : {}),
          ...(vt ? { verification_tier: vt } : {}),
          ...(monthlyAmount !== undefined ? { monthly_amount: monthlyAmount } : {}),
        };
      }
    }
    if (Object.keys(matrixOut).length > 0) out.utility_matrix = matrixOut;
  }

  const special = sanitizeOverrideText(src.move_in_special, 200);
  if (special) out.move_in_special = special;

  const specialCfg = sanitizeMoveInSpecialConfig(src.move_in_special_config);
  if (specialCfg) {
    out.move_in_special_config = specialCfg;
    if (!out.move_in_special) out.move_in_special = specialCfg.label;
  }

  const depPolicy = sanitizeDepositPolicy(src.deposit_policy);
  if (depPolicy) out.deposit_policy = depPolicy;

  const scrPolicy = sanitizeScreeningPolicy(src.screening_policy);
  if (scrPolicy) out.screening_policy = scrPolicy;

  const leaseTerms = sanitizeOverrideText(src.lease_terms, 240);
  if (leaseTerms) out.lease_terms = leaseTerms;

  if (src.minimum_lease_months === null) {
    out.minimum_lease_months = null;
  } else if (src.minimum_lease_months !== undefined && src.minimum_lease_months !== '') {
    const ml = Math.round(Number(src.minimum_lease_months));
    if (Number.isInteger(ml) && ml >= 1 && ml <= 60) out.minimum_lease_months = ml;
  }

  if (Array.isArray(src.lease_term_options)) {
    const opts = src.lease_term_options
      .map((x) => sanitizeOverrideText(x, 80))
      .filter((x): x is string => Boolean(x))
      .slice(0, 8);
    if (opts.length > 0) out.lease_term_options = opts;
  }

  if (src.application_fee_display !== undefined) {
    out.application_fee_display = sanitizeApplicationFeeDisplay(src.application_fee_display);
  }

  const benefitSummary = sanitizeOverrideText(src.benefit_summary, 280);
  if (benefitSummary) out.benefit_summary = benefitSummary;

  if (src.description_mode === 'manual_rewrite' || src.description_mode === 'sanitize_only') {
    out.description_mode = src.description_mode;
  }

  const clientNote = sanitizeOverrideText(src.client_note, 1000);
  if (clientNote) out.client_note = clientNote;

  const pubDesc = sanitizeOverrideText(src.published_description, 10000);
  if (pubDesc) out.published_description = pubDesc;

  return out;
}

export function projectClientSafeProperty(
  row: Record<string, unknown>,
  overlay?: BatchOverlaySnapshot | null,
  photos?: unknown,
  clientOverrides?: ClientOverridesSnapshot | Record<string, unknown> | null,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};

  for (const field of CLIENT_SAFE_PROPERTY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(row, field) && row[field] !== undefined) {
      if (field === 'location_details') {
        safe[field] = row[field] == null ? null : sanitizeLocationDetailsForClient(row[field]);
      } else if (field === 'structural_details') {
        safe[field] = row[field] == null ? null : sanitizeStructuralDetailsForClient(row[field]);
      } else if (field === 'utility_details') {
        safe[field] = row[field] == null ? null : sanitizeUtilityDetailsForClient(row[field]);
      } else if (field === 'maintenance_profile') {
        safe[field] = row[field] == null ? null : sanitizeMaintenanceProfileForClient(row[field]);
      } else if (field === 'maintenance_facts_raw') {
        safe[field] = row[field] == null ? null : sanitizeMaintenanceFactsRawForClient(row[field]);
      } else if (field === 'public_context') {
        safe[field] = row[field] == null ? null : sanitizePublicContextForClient(row[field]);
      } else {
        safe[field] = row[field];
      }
    }
  }

  // Batch-scoped rent & description overlay for canonical reuse across batches
  if (overlay) {
    const overlayRent =
      overlay.published_rent != null && Number(overlay.published_rent) > 0
        ? Number(overlay.published_rent)
        : overlay.monthly_rent != null && Number(overlay.monthly_rent) > 0
          ? Number(overlay.monthly_rent)
          : null;
    if (overlayRent !== null && Number.isFinite(overlayRent)) {
      safe.monthly_rent = overlayRent;
    }

    if (typeof overlay.published_description === 'string' && overlay.published_description.trim().length > 0) {
      safe.description = overlay.published_description.trim();
    }
  }

  // Per-client share overrides layer cleanly over canonical row + batch overlay
  const co = clientOverrides ? sanitizeClientOverrides(clientOverrides) : null;
  let hasExplicitDepositOverride = false;
  if (co && Object.keys(co).length > 0) {
    if (co.monthly_rent !== undefined) {
      safe.monthly_rent = co.monthly_rent;
    }
    if (co.deposit_policy !== undefined) {
      const computed = computeEffectiveDeposit(
        safe.monthly_rent != null ? Number(safe.monthly_rent) : null,
        co.deposit_policy,
        co.security_deposit,
      );
      if (computed !== null) {
        safe.security_deposit = computed;
        hasExplicitDepositOverride = true;
      }
    }
    if (co.security_deposit !== undefined) {
      safe.security_deposit = co.security_deposit;
      hasExplicitDepositOverride = true;
    }
    if (co.admin_fee !== undefined) safe.admin_fee = co.admin_fee;
    if (co.cleaning_fee !== undefined) safe.cleaning_fee = co.cleaning_fee;
    if (co.cleaning_fee_refundable !== undefined) safe.cleaning_fee_refundable = co.cleaning_fee_refundable;
    if (co.key_deposit !== undefined) safe.key_deposit = co.key_deposit;
    if (co.last_months_rent !== undefined) safe.last_months_rent = co.last_months_rent;
    if (co.parking_fee !== undefined) safe.parking_fee = co.parking_fee;
    if (co.minimum_income_multiplier !== undefined) safe.minimum_income_multiplier = co.minimum_income_multiplier;
    if (co.required_documents !== undefined) safe.required_documents = co.required_documents;
    if (co.default_rent_due_day !== undefined) safe.default_rent_due_day = co.default_rent_due_day;
    if (co.default_proration_method !== undefined) safe.default_proration_method = co.default_proration_method;
    if (co.default_late_fee_flat !== undefined) safe.default_late_fee_flat = co.default_late_fee_flat;
    if (co.default_late_fee_daily !== undefined) safe.default_late_fee_daily = co.default_late_fee_daily;
    if (co.application_fee_display !== undefined) safe.application_fee_display = co.application_fee_display;
    if (co.client_note !== undefined) safe.client_note = co.client_note;
    if (co.published_description !== undefined) safe.description = co.published_description;
    if (co.utility_matrix !== undefined) {
      const baseUtil = parseMaybeJsonObject(safe.utility_details) || {};
      const baseMatrix = parseMaybeJsonObject(baseUtil.utility_matrix) || parseMaybeJsonObject(baseUtil.matrix) || {};
      safe.utility_details = {
        ...baseUtil,
        utility_matrix: {
          ...baseMatrix,
          ...co.utility_matrix,
        },
      };
    }
  }

  // Respect explicit deposit policies and $0 deposits; default to 1x rent only if unset
  if (!hasExplicitDepositOverride) {
    const baseDeposit =
      safe.security_deposit !== null && safe.security_deposit !== undefined && Number.isFinite(Number(safe.security_deposit))
        ? Number(safe.security_deposit)
        : null;
    const rowDepPolicy = sanitizeDepositPolicy(row.deposit_policy);
    const computed = computeEffectiveDeposit(
      safe.monthly_rent != null ? Number(safe.monthly_rent) : null,
      rowDepPolicy,
      baseDeposit,
    );
    if (computed !== null) safe.security_deposit = computed;
  }

  // Preserve validated move_in_special_config from row or clientOverrides (only if no reduced deposit conflict)
  const resolvedSpecialCfg = sanitizeMoveInSpecialConfig(co?.move_in_special_config ?? row.move_in_special_config);
  if (resolvedSpecialCfg) {
    safe.move_in_special_config = resolvedSpecialCfg;
  } else {
    delete safe.move_in_special_config;
  }

  // Never emit card/detail promo or screening badges in client-safe API responses
  for (const hiddenKey of [
    'benefit_summary',
    'screening_policy',
    'move_in_special',
    'deposit_policy',
    'lease_terms',
    'minimum_lease_months',
    'lease_term_options',
    'description_mode',
    'minimum_credit_score',
  ]) {
    delete safe[hiddenKey];
  }

  // Keep $50 platform default in structured field (never waived)
  const feeDisplay = sanitizeApplicationFeeDisplay(safe.application_fee_display);
  safe.application_fee_display = feeDisplay;
  safe.application_fee = Number(safe.application_fee) > 0 ? Number(safe.application_fee) : 50;

  if (photos !== undefined) {
    safe.property_photos = sanitizeClientPhotos(photos);
  } else if (Array.isArray(row.property_photos)) {
    safe.property_photos = sanitizeClientPhotos(row.property_photos);
  }

  return safe;
}

export async function sha256Hex(raw: string): Promise<string> {
  const encoded = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function mintShareToken(): Promise<{ rawToken: string; tokenHash: string }> {
  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = btoa(String.fromCharCode(...randomBytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const tokenHash = await sha256Hex(rawToken);
  return { rawToken, tokenHash };
}

export function extractShareTokenFromUrl(magicLinkUrl: string | null | undefined): string | null {
  if (!magicLinkUrl) return null;
  const raw = String(magicLinkUrl).trim();
  if (!raw) return null;
  const hashMatch = raw.match(/[#&?]share=([A-Za-z0-9_-]+)/i);
  if (hashMatch && hashMatch[1]) return decodeURIComponent(hashMatch[1]);
  return null;
}

export interface LeakAuditResult {
  clean: boolean;
  leaks: string[];
}

function scanNestedObjectForLeaks(value: unknown, path: string, leaks: string[], depth = 0): void {
  if (value == null || depth > 5) return;
  if (typeof value === 'string') {
    if (EXTERNAL_PORTAL_RE.test(value)) {
      leaks.push(`external_portal_url_in:${path}`);
    }
    if (PRIVATE_LABEL_RE.test(value)) {
      leaks.push(`private_placement_label_exposed_in:${path}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanNestedObjectForLeaks(value[i], `${path}[${i}]`, leaks, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_INTERNAL_FIELDS.has(k) || EXCLUDED_NESTED_KEY_RE.test(k)) {
        leaks.push(`forbidden_nested_field:${path}.${k}`);
      } else {
        scanNestedObjectForLeaks(v, `${path}.${k}`, leaks, depth + 1);
      }
    }
  }
}

export function detectLeakedInternalStrings(prop: Record<string, unknown>): LeakAuditResult {
  const leaks: string[] = [];

  for (const key of Object.keys(prop || {})) {
    if (FORBIDDEN_INTERNAL_FIELDS.has(key)) {
      leaks.push(`forbidden_field:${key}`);
    }
  }

  for (const nestedKey of ['structural_details', 'utility_details', 'location_details', 'maintenance_profile', 'maintenance_facts_raw', 'public_context']) {
    if (prop && prop[nestedKey] != null) {
      scanNestedObjectForLeaks(prop[nestedKey], nestedKey, leaks, 0);
    }
  }

  if (Array.isArray(prop.property_photos)) {
    for (let i = 0; i < prop.property_photos.length; i++) {
      const ph = prop.property_photos[i];
      if (ph && typeof ph === 'object') {
        const rec = ph as Record<string, unknown>;
        if ('source_url' in rec && rec.source_url !== undefined) {
          leaks.push(`forbidden_photo_field:property_photos[${i}].source_url`);
        }
      }
    }
  }

  const desc = typeof prop.description === 'string' ? prop.description : '';
  const title = typeof prop.title === 'string' ? prop.title : '';
  if (EXTERNAL_PORTAL_RE.test(desc)) {
    leaks.push('external_portal_url_in_description');
  }
  if (PRIVATE_LABEL_RE.test(title) || PRIVATE_LABEL_RE.test(desc)) {
    leaks.push('private_placement_label_exposed');
  }

  return {
    clean: leaks.length === 0,
    leaks,
  };
}
