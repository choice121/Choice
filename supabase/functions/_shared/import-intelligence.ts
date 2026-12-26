// ============================================================
// Choice Properties — Shared: import-intelligence.ts
// Pure, deterministic, zero-cost enrichment & quality engine
// covering all 7 advanced scraping/import layers:
//   1. Narrative fee, utility & requirement parser (with exact quotes)
//   2. Cross-source listing fusion (gap-fill + conflict log)
//   3. Public context (pre-1978 EPA lead flag + FEMA flood zone)
//   4. Photo annotation & duplicate/watermark hints (preserves exact order)
//   5. Data completeness score (0–100) & anomaly flags
//   6. Source snapshot hash & re-scrape drift diff
//   7. Portal schema-health / fill-rate regression summary
// ============================================================

export interface QuotedFact<T = unknown> {
  value: T;
  quote: string;
  confidence: 'high' | 'medium';
  source: 'narrative_regex';
}

export interface NarrativeLeasingFacts {
  admin_fee?: QuotedFact<number>;
  cleaning_fee?: QuotedFact<number>;
  cleaning_fee_refundable?: QuotedFact<boolean>;
  key_deposit?: QuotedFact<number>;
  parking_fee?: QuotedFact<number>;
  last_months_rent?: QuotedFact<number>;
  minimum_income_multiplier?: QuotedFact<number>;
  minimum_credit_score?: QuotedFact<number>;
  required_documents?: QuotedFact<string[]>;
  utility_hints: Record<string, { responsibility: 'tenant' | 'landlord' | 'shared'; quote: string }>;
}

export interface PhotoAnnotation {
  index: number;
  url: string;
  normalized_key: string;
  room_label: string | null;
  is_duplicate: boolean;
  duplicate_of_index: number | null;
  low_res_hint: boolean;
  watermark_hint: boolean;
  hint_reason: string | null;
}

export interface AnomalyFlag {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  field?: string;
}

export interface CompletenessResult {
  score: number;
  missing_critical_fields: string[];
  anomaly_flags: AnomalyFlag[];
}

export interface DriftDiffResult {
  has_changes: boolean;
  changed_fields: string[];
  changes: Record<string, { from: unknown; to: unknown }>;
  detected_at: string;
}

export interface FusionResult {
  merged: Record<string, unknown>;
  filled_fields: string[];
  conflicts: Array<{
    field: string;
    primary_value: unknown;
    secondary_value: unknown;
    secondary_source: string;
    secondary_id: string | null;
  }>;
}

function splitSentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseMoney(raw: string): number | null {
  const n = Number(String(raw || '').replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return Math.round(n * 100) / 100;
}

function clipQuote(s: string, maxLen = 220): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
}

// ── Layer 1: Narrative Fee, Utility & Requirements Parser ────
export function extractLeasingFactsFromNarrative(
  desc: string | null | undefined,
  monthlyRent?: number | null,
): NarrativeLeasingFacts {
  const out: NarrativeLeasingFacts = { utility_hints: {} };
  if (!desc || typeof desc !== 'string' || desc.trim().length < 10) return out;

  const sentences = splitSentences(desc);

  for (const sentence of sentences) {
    const quote = clipQuote(sentence);

    // Admin / move-in fee
    if (!out.admin_fee) {
      const m = sentence.match(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s+(?:one[\s-]?time\s+|non[\s-]?refundable\s+)?(?:admin(?:istrative)?|move[\s-]?in|onboarding)\s+fee/i)
        || sentence.match(/(?:admin(?:istrative)?|move[\s-]?in)\s+fee\s*(?:of|:|is)?\s*\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i);
      if (m) {
        const val = parseMoney(m[1]);
        if (val !== null && val > 0 && val <= 5000) {
          out.admin_fee = { value: val, quote, confidence: 'high', source: 'narrative_regex' };
        }
      }
    }

    // Cleaning fee (+ refundable hint)
    if (!out.cleaning_fee) {
      const m = sentence.match(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s+(?:(non[\s-]?refundable|refundable)\s+)?cleaning\s+(?:fee|deposit)/i)
        || sentence.match(/cleaning\s+(?:fee|deposit)\s*(?:of|:|is)?\s*\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i);
      if (m) {
        const val = parseMoney(m[1]);
        if (val !== null && val > 0 && val <= 3000) {
          out.cleaning_fee = { value: val, quote, confidence: 'high', source: 'narrative_regex' };
          if (/non[\s-]?refundable/i.test(sentence)) {
            out.cleaning_fee_refundable = { value: false, quote, confidence: 'high', source: 'narrative_regex' };
          } else if (/\brefundable\b/i.test(sentence)) {
            out.cleaning_fee_refundable = { value: true, quote, confidence: 'high', source: 'narrative_regex' };
          }
        }
      }
    }

    // Key / fob deposit
    if (!out.key_deposit) {
      const m = sentence.match(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s+(?:key|fob|remote|gate\s+clicker)\s+(?:deposit|fee)/i)
        || sentence.match(/(?:key|fob)\s+(?:deposit|fee)\s*(?:of|:|is)?\s*\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i);
      if (m) {
        const val = parseMoney(m[1]);
        if (val !== null && val > 0 && val <= 1000) {
          out.key_deposit = { value: val, quote, confidence: 'high', source: 'narrative_regex' };
        }
      }
    }

    // Monthly parking / garage fee
    if (!out.parking_fee) {
      const m = sentence.match(/\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/\s*mo(?:nth)?|per\s+month|monthly)?\s+(?:garage|parking|covered\s+parking|reserved\s+parking)\s+fee/i)
        || sentence.match(/(?:garage|parking|covered\s+parking)\s+(?:is\s+)?\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/\s*mo(?:nth)?|per\s+month|monthly)/i);
      if (m) {
        const val = parseMoney(m[1]);
        if (val !== null && val > 0 && val <= 1500) {
          out.parking_fee = { value: val, quote, confidence: 'high', source: 'narrative_regex' };
        }
      }
    }

    // Last month's rent requirement
    if (!out.last_months_rent && /\blast\s+month'?s?\s+rent\b/i.test(sentence)) {
      const m = sentence.match(/last\s+month'?s?\s+rent\s*(?:of|:|is)?\s*\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i);
      const explicitVal = m ? parseMoney(m[1]) : null;
      const inferred = explicitVal ?? (monthlyRent && monthlyRent > 0 ? monthlyRent : null);
      if (inferred !== null && inferred > 0) {
        out.last_months_rent = {
          value: inferred,
          quote,
          confidence: explicitVal !== null ? 'high' : 'medium',
          source: 'narrative_regex',
        };
      }
    }

    // Minimum income multiplier (e.g. "3x monthly rent", "income must be 2.5 times the rent")
    if (!out.minimum_income_multiplier) {
      const m = sentence.match(/(\d(?:\.\d{1,2})?)\s*(?:x|×|times)\s+(?:the\s+)?(?:monthly\s+)?rent/i)
        || sentence.match(/income\s+(?:requirement|must\s+be|of\s+at\s+least)\s*(?:is\s*)?(\d(?:\.\d{1,2})?)\s*(?:x|×|times)/i);
      if (m) {
        const mult = Number(m[1]);
        if (Number.isFinite(mult) && mult >= 1.5 && mult <= 6) {
          out.minimum_income_multiplier = { value: mult, quote, confidence: 'high', source: 'narrative_regex' };
        }
      }
    }

    // Minimum credit score (e.g. "620+ credit score", "minimum credit score of 650")
    if (!out.minimum_credit_score) {
      const m = sentence.match(/(?:min(?:imum)?\s+)?credit\s+score\s*(?:of|is|at\s+least|:)?\s*([5-8]\d{2})\+?/i)
        || sentence.match(/\b([5-8]\d{2})\+\s+credit(?:\s+score)?/i);
      if (m) {
        const score = parseInt(m[1], 10);
        if (score >= 500 && score <= 850) {
          out.minimum_credit_score = { value: score, quote, confidence: 'high', source: 'narrative_regex' };
        }
      }
    }

    // Utility responsibility hints
    const isIncluded = /\b(?:included(?:\s+in\s+rent)?|landlord\s+pays?|owner\s+pays?|paid\s+by\s+(?:landlord|owner)|free\s+wi-?fi)\b/i.test(sentence);
    const isTenantPaid = /\b(?:tenant|renter|resident)(?:s)?\s+(?:pays?|is\s+responsible\s+for|are\s+responsible\s+for|handles?|maintains?|covers?)\b/i.test(sentence);
    const isShared = /\b(?:shared|split|rubs|ratio\s+utility)\b/i.test(sentence);

    if (isIncluded || isTenantPaid || isShared) {
      const resp: 'tenant' | 'landlord' | 'shared' = isIncluded && !isTenantPaid
        ? 'landlord'
        : isShared && !isIncluded && !isTenantPaid
          ? 'shared'
          : 'tenant';

      const checks: Array<[string, RegExp]> = [
        ['electric', /\belectric(?:ity)?\b/i],
        ['gas', /\bgas\b/i],
        ['water', /\bwater\b(?!\s*(?:heater|softener|front))/i],
        ['sewer', /\bsewer\b/i],
        ['trash', /\b(?:trash|garbage|refuse|waste)\b/i],
        ['recycling', /\brecycl(?:ing|ables)\b/i],
        ['internet', /\b(?:internet|wi-?fi|fiber)\b/i],
        ['cable', /\bcable\b/i],
        ['hoa', /\bhoa\b/i],
        ['lawn_care', /\b(?:lawn(?:\s+care)?|landscaping|yard\s+care|mowing)\b/i],
        ['snow_removal', /\bsnow(?:\s+removal|\s+shoveling)?\b/i],
        ['pest_control', /\bpest(?:\s+control)?\b/i],
        ['pool_maintenance', /\bpool\s+(?:maintenance|service|care)\b/i],
      ];

      for (const [key, re] of checks) {
        if (re.test(sentence) && !out.utility_hints[key]) {
          out.utility_hints[key] = { responsibility: resp, quote };
        }
      }
    }
  }

  // Required document cues across full text
  const docs: string[] = [];
  if (/\b(?:pay\s*stubs?|proof\s+of\s+income)\b/i.test(desc)) docs.push('Proof of income (recent pay stubs or offer letter)');
  if (/\b(?:photo\s+id|government[\s-]issued\s+id|driver'?s?\s+license)\b/i.test(desc)) docs.push('Valid government-issued photo ID');
  if (/\bbank\s+statements?\b/i.test(desc)) docs.push('Recent bank statements');
  if (/\bw-?2\b|\btax\s+returns?\b/i.test(desc)) docs.push('Recent W-2 or tax return');
  if (/\b(?:renters?\s+insurance|proof\s+of\s+insurance)\b/i.test(desc)) docs.push('Proof of renters insurance');
  if (docs.length > 0) {
    out.required_documents = {
      value: docs,
      quote: 'Extracted document cues from listing narrative',
      confidence: 'medium',
      source: 'narrative_regex',
    };
  }

  return out;
}

// ── Layer 2: Cross-Source Listing Fusion ─────────────────────
const FUSABLE_SCALAR_FIELDS = [
  'year_built', 'square_footage', 'lot_size_sqft', 'garage_spaces',
  'floors', 'county', 'neighborhood', 'heating_type', 'cooling_type',
  'laundry_type', 'parking', 'ev_charging', 'admin_fee', 'cleaning_fee',
  'cleaning_fee_refundable', 'key_deposit', 'parking_fee', 'last_months_rent',
  'minimum_income_multiplier', 'minimum_credit_score', 'property_subtype',
  'has_basement', 'has_central_air',
] as const;

const CONFLICT_CHECK_FIELDS = [
  'monthly_rent', 'bedrooms', 'bathrooms', 'square_footage', 'year_built',
] as const;

function isBlank(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' || t === '[]' || t === '{}' || t === 'null';
  }
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export function mergeSecondarySourceFacts(
  primary: Record<string, unknown>,
  secondary: Record<string, unknown>,
): FusionResult {
  const merged: Record<string, unknown> = { ...primary };
  const filledFields: string[] = [];
  const conflicts: FusionResult['conflicts'] = [];
  const secSource = String(secondary.source || 'secondary');
  const secId = secondary.id ? String(secondary.id) : null;

  for (const field of FUSABLE_SCALAR_FIELDS) {
    if (isBlank(merged[field]) && !isBlank(secondary[field])) {
      merged[field] = secondary[field];
      filledFields.push(field);
    }
  }

  // Merge missing utility_matrix slots without overwriting primary assignments
  const pUtil = (merged.utility_details && typeof merged.utility_details === 'object' && !Array.isArray(merged.utility_details))
    ? (merged.utility_details as Record<string, unknown>)
    : {};
  const sUtil = (secondary.utility_details && typeof secondary.utility_details === 'object' && !Array.isArray(secondary.utility_details))
    ? (secondary.utility_details as Record<string, unknown>)
    : {};
  const pMatrix = (pUtil.utility_matrix && typeof pUtil.utility_matrix === 'object') ? (pUtil.utility_matrix as Record<string, { responsibility?: string; notes?: string }>) : {};
  const sMatrix = (sUtil.utility_matrix && typeof sUtil.utility_matrix === 'object') ? (sUtil.utility_matrix as Record<string, { responsibility?: string; notes?: string }>) : {};
  let matrixFilled = false;
  const nextMatrix: Record<string, { responsibility: string; notes: string }> = {};
  for (const [k, v] of Object.entries(pMatrix)) {
    nextMatrix[k] = { responsibility: String(v?.responsibility || 'n/a'), notes: String(v?.notes || '') };
  }
  for (const [k, v] of Object.entries(sMatrix)) {
    const sResp = String(v?.responsibility || 'n/a');
    if (sResp === 'n/a') continue;
    const pResp = nextMatrix[k]?.responsibility || 'n/a';
    if (pResp === 'n/a') {
      nextMatrix[k] = { responsibility: sResp, notes: String(v?.notes || '') };
      matrixFilled = true;
    } else if (pResp !== sResp) {
      conflicts.push({
        field: `utility_matrix.${k}`,
        primary_value: pResp,
        secondary_value: sResp,
        secondary_source: secSource,
        secondary_id: secId,
      });
    }
  }
  if (matrixFilled) {
    merged.utility_details = { ...pUtil, utility_matrix: nextMatrix };
    filledFields.push('utility_details.utility_matrix');
  }

  // Record numeric disagreements without overwriting primary values
  for (const field of CONFLICT_CHECK_FIELDS) {
    const pv = primary[field];
    const sv = secondary[field];
    if (pv == null || sv == null || pv === '' || sv === '') continue;
    const pn = Number(pv);
    const sn = Number(sv);
    if (!Number.isFinite(pn) || !Number.isFinite(sn)) continue;
    if (field === 'square_footage' && Math.abs(pn - sn) <= 50) continue; // ignore soft rounding
    if (pn !== sn) {
      conflicts.push({
        field,
        primary_value: pn,
        secondary_value: sn,
        secondary_source: secSource,
        secondary_id: secId,
      });
    }
  }

  return { merged, filled_fields: filledFields, conflicts };
}

// ── Layer 3: Public Context Flags + Optional FEMA Lookup ─────
export function computePublicContextFlags(record: Record<string, unknown>): Record<string, unknown> {
  const existing = (record.public_context && typeof record.public_context === 'object' && !Array.isArray(record.public_context))
    ? { ...(record.public_context as Record<string, unknown>) }
    : {};
  const year = record.year_built != null ? Number(record.year_built) : NaN;
  if (Number.isFinite(year) && year > 1700 && year < 2100) {
    existing.lead_paint_pre_1978 = year < 1978;
    existing.epa_pamphlet_required = year < 1978;
  }
  existing.evaluated_at = new Date().toISOString();
  return existing;
}

export async function fetchFemaFloodZone(
  lat: number | null | undefined,
  lng: number | null | undefined,
): Promise<{ flood_zone: string | null; sfha: boolean | null; checked_at: string } | null> {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  try {
    const url =
      `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query` +
      `?geometry=${encodeURIComponent(`${lng},${lat}`)}&geometryType=esriGeometryPoint&inSR=4326` +
      `&spatialRel=esriSpatialRelIntersects&outFields=FLD_ZONE,SFHA_TF&returnGeometry=false&f=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const json = await res.json();
    const attrs = json?.features?.[0]?.attributes;
    if (!attrs) return null;
    const zone = typeof attrs.FLD_ZONE === 'string' && attrs.FLD_ZONE.trim() ? attrs.FLD_ZONE.trim() : null;
    const sfhaRaw = typeof attrs.SFHA_TF === 'string' ? attrs.SFHA_TF.trim().toUpperCase() : '';
    const sfha = sfhaRaw === 'T' || sfhaRaw === 'TRUE' ? true : sfhaRaw === 'F' || sfhaRaw === 'FALSE' ? false : null;
    return { flood_zone: zone, sfha, checked_at: new Date().toISOString() };
  } catch {
    return null;
  }
}

// ── Layer 4: Photo Annotation & Duplicate/Watermark Hints ────
const ROOM_PATTERNS: Array<[string, RegExp]> = [
  ['floor_plan', /(?<![a-z0-9])(?:floor[\s_-]*plan|layout|blueprint)(?![a-z0-9])/i],
  ['kitchen', /(?<![a-z0-9])(?:kitchen|island|pantry|range|countertop)(?![a-z0-9])/i],
  ['bathroom', /(?<![a-z0-9])(?:bath(?:room)?|vanity|shower|tub|powder\s*room)(?![a-z0-9])/i],
  ['bedroom', /(?<![a-z0-9])(?:bed(?:room)?|primary\s+suite|master\s+suite|closet)(?![a-z0-9])/i],
  ['living_room', /(?<![a-z0-9])(?:living\s*room|family\s*room|great\s*room|fireplace)(?![a-z0-9])/i],
  ['dining_room', /(?<![a-z0-9])(?:dining\s*(?:room|area)|breakfast\s*nook)(?![a-z0-9])/i],
  ['garage', /(?<![a-z0-9])(?:garage|carport|driveway)(?![a-z0-9])/i],
  ['backyard', /(?<![a-z0-9])(?:backyard|patio|deck|porch|yard|pool)(?![a-z0-9])/i],
  ['laundry', /(?<![a-z0-9])(?:laundry|washer|dryer|mud\s*room)(?![a-z0-9])/i],
  ['exterior', /(?<![a-z0-9])(?:exterior|front\s+view|curb|facade|street\s+view)(?![a-z0-9])/i],
];

const WATERMARK_HINT_RE = /(?<![a-z0-9])(?:watermark|mls|logo|branded|broker|agent|realtor|copyright|trulia|redfin|zillow_logo|apartments_logo)(?![a-z0-9])/i;

function normalizeImageKey(url: string): string {
  try {
    const u = new URL(url);
    const cleanPath = u.pathname
      .replace(/-cc_ft_\d+/gi, '')
      .replace(/-uncropped_scaled_within_\d+_\d+/gi, '')
      .replace(/-p_[a-z]/gi, '')
      .replace(/_\d{2,4}x\d{2,4}/gi, '')
      .toLowerCase();
    return `${u.hostname.toLowerCase()}${cleanPath}`;
  } catch {
    return url.split('?')[0].toLowerCase().trim();
  }
}

export function annotatePhotoEntries(rawImages: unknown): PhotoAnnotation[] {
  let list: Array<{ url: string; caption?: string | null; room_label?: string | null; width?: number | null; height?: number | null }> = [];
  try {
    const parsed = typeof rawImages === 'string' ? JSON.parse(rawImages || '[]') : rawImages;
    if (Array.isArray(parsed)) {
      list = parsed
        .map((item) => {
          if (typeof item === 'string' && item.trim()) return { url: item.trim() };
          if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).url === 'string') {
            const o = item as Record<string, unknown>;
            return {
              url: String(o.url).trim(),
              caption: typeof o.caption === 'string' ? o.caption : null,
              room_label: typeof o.room_label === 'string' ? o.room_label : null,
              width: typeof o.width === 'number' ? o.width : null,
              height: typeof o.height === 'number' ? o.height : null,
            };
          }
          return null;
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
    }
  } catch {
    return [];
  }

  const seenKeyToIndex = new Map<string, number>();
  return list.map((entry, idx) => {
    const key = normalizeImageKey(entry.url);
    const prevIdx = seenKeyToIndex.get(key);
    const isDup = prevIdx !== undefined;
    if (!isDup) seenKeyToIndex.set(key, idx);

    let roomLabel: string | null = entry.room_label || null;
    if (!roomLabel) {
      const text = `${entry.caption || ''} ${entry.url}`;
      for (const [label, re] of ROOM_PATTERNS) {
        if (re.test(text)) { roomLabel = label; break; }
      }
    }

    const lowResHint = Boolean(
      (entry.width && entry.width > 0 && entry.width < 480) ||
      (entry.height && entry.height > 0 && entry.height < 320) ||
      /(?:-p_[a-c]\.|_s\.|_thumb\.|[?&]w=(?:1\d\d|2\d\d|3\d\d)\b)/i.test(entry.url),
    );

    const watermarkHint = WATERMARK_HINT_RE.test(entry.url) || WATERMARK_HINT_RE.test(entry.caption || '');
    const hintReason = isDup
      ? `duplicate_of_${prevIdx}`
      : watermarkHint
        ? 'possible_watermark_or_logo'
        : lowResHint
          ? 'low_resolution_thumbnail'
          : null;

    return {
      index: idx,
      url: entry.url,
      normalized_key: key,
      room_label: roomLabel,
      is_duplicate: isDup,
      duplicate_of_index: isDup ? prevIdx : null,
      low_res_hint: lowResHint,
      watermark_hint: watermarkHint,
      hint_reason: hintReason,
    };
  });
}

// ── Layer 5: Completeness Score (0–100) & Anomaly Flags ──────
export function computeCompletenessAndAnomalies(
  record: Record<string, unknown>,
  annotations: PhotoAnnotation[] = [],
): CompletenessResult {
  const weights: Array<[string, number, () => boolean]> = [
    ['address', 10, () => !isBlank(record.address)],
    ['city_state_zip', 8, () => !isBlank(record.city) && !isBlank(record.state) && !isBlank(record.zip)],
    ['monthly_rent', 14, () => Number(record.monthly_rent) > 0],
    ['bedrooms', 8, () => record.bedrooms !== null && record.bedrooms !== undefined],
    ['bathrooms', 8, () => record.bathrooms !== null && record.bathrooms !== undefined],
    ['square_footage', 8, () => Number(record.square_footage) > 0],
    ['description', 8, () => typeof record.description === 'string' && record.description.trim().length >= 40],
    ['photos', 10, () => annotations.length > 0 || !isBlank(record.original_image_urls)],
    ['heating_cooling', 6, () => !isBlank(record.heating_type) || !isBlank(record.cooling_type)],
    ['laundry_parking', 6, () => !isBlank(record.laundry_type) || !isBlank(record.parking)],
    ['utility_matrix', 8, () => {
      const ud = record.utility_details as Record<string, unknown> | null;
      const m = ud?.utility_matrix as Record<string, { responsibility?: string }> | undefined;
      return Boolean(m && Object.values(m).some((e) => e?.responsibility && e.responsibility !== 'n/a'));
    }],
    ['year_built', 3, () => Number(record.year_built) > 1700],
    ['coordinates', 3, () => record.lat != null && record.lng != null],
  ];

  let score = 0;
  const missing: string[] = [];
  for (const [label, weight, ok] of weights) {
    if (ok()) score += weight;
    else missing.push(label);
  }
  score = Math.min(100, Math.round(score));

  const anomalies: AnomalyFlag[] = [];
  const rent = Number(record.monthly_rent) || 0;
  const beds = record.bedrooms != null ? Number(record.bedrooms) : NaN;
  const sqft = Number(record.square_footage) || 0;
  const adminFee = Number(record.admin_fee) || 0;

  if (rent > 0 && rent < 300) {
    anomalies.push({ code: 'rent_outlier_low', severity: 'warning', field: 'monthly_rent', message: `Monthly rent ($${rent}) looks unusually low.` });
  }
  if (rent > 25000) {
    anomalies.push({ code: 'rent_outlier_high', severity: 'warning', field: 'monthly_rent', message: `Monthly rent ($${rent}) looks unusually high.` });
  }
  if (rent > 0 && adminFee > rent) {
    anomalies.push({ code: 'admin_fee_exceeds_rent', severity: 'critical', field: 'admin_fee', message: `Admin fee ($${adminFee}) exceeds monthly rent ($${rent}).` });
  }
  if (sqft > 0 && Number.isFinite(beds) && beds >= 3 && sqft < 650) {
    anomalies.push({ code: 'impossible_sqft_per_bed', severity: 'warning', field: 'square_footage', message: `${beds} beds in ${sqft} sqft looks implausible.` });
  }
  if (record.lat == null || record.lng == null) {
    anomalies.push({ code: 'missing_rooftop_coords', severity: 'info', field: 'lat', message: 'Missing GPS coordinates for rooftop verification.' });
  }

  const desc = typeof record.description === 'string' ? record.description : '';
  if (/\b(?:10\/30\/2026|must\s+apply\s+by\s+\d{1,2}\/\d{1,2}\/202[0-5])\b/i.test(desc)) {
    anomalies.push({ code: 'stale_promo_date_in_desc', severity: 'warning', field: 'description', message: 'Description references a past promotional date.' });
  }
  if (
    String(record.property_type || '').toUpperCase() === 'SINGLE_FAMILY' &&
    /\b(?:1\/2\s*duplex|half[\s-]duplex|duplex\s+unit)\b/i.test(`${record.title || ''} ${desc}`)
  ) {
    anomalies.push({ code: 'possible_duplex_misclassified', severity: 'warning', field: 'property_type', message: 'Classified as SINGLE_FAMILY but text mentions duplex.' });
  }

  const dupCount = annotations.filter((a) => a.is_duplicate).length;
  const lowResCount = annotations.filter((a) => a.low_res_hint).length;
  const wmCount = annotations.filter((a) => a.watermark_hint).length;
  if (dupCount > 0) {
    anomalies.push({ code: 'duplicate_photos_detected', severity: 'info', field: 'original_image_urls', message: `${dupCount} duplicate photo URL(s) detected in gallery.` });
  }
  if (lowResCount > 0) {
    anomalies.push({ code: 'low_res_photos_detected', severity: 'warning', field: 'original_image_urls', message: `${lowResCount} low-resolution thumbnail URL(s) detected.` });
  }
  if (wmCount > 0) {
    anomalies.push({ code: 'watermark_hint_detected', severity: 'warning', field: 'original_image_urls', message: `${wmCount} photo(s) flagged with watermark/logo hints for Sniper review.` });
  }

  return { score, missing_critical_fields: missing, anomaly_flags: anomalies };
}

// ── Layer 6: Source Snapshot Hash & Drift Diff ───────────────
function photoCountOf(raw: unknown): number {
  try {
    const p = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    return Array.isArray(p) ? p.length : 0;
  } catch {
    return 0;
  }
}

export function computeSourceSnapshotHash(record: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    rent: record.monthly_rent ?? null,
    beds: record.bedrooms ?? null,
    baths: record.bathrooms ?? null,
    sqft: record.square_footage ?? null,
    status: record.source_status ?? null,
    heating: record.heating_type ?? null,
    cooling: record.cooling_type ?? null,
    laundry: record.laundry_type ?? null,
    photos: photoCountOf(record.original_image_urls),
    desc_len: typeof record.original_description === 'string'
      ? record.original_description.length
      : (typeof record.description === 'string' ? record.description.length : 0),
  });
  // Fast deterministic FNV-1a 64-bit style hex pair (zero async/runtime dependency)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function computeRecordDriftDiff(
  previous: Record<string, unknown>,
  incoming: Record<string, unknown>,
): DriftDiffResult {
  const tracked = ['monthly_rent', 'bedrooms', 'bathrooms', 'square_footage', 'source_status', 'heating_type', 'cooling_type', 'laundry_type'];
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of tracked) {
    const prevVal = previous[field] ?? null;
    const nextVal = incoming[field] ?? null;
    if (String(prevVal) !== String(nextVal) && nextVal !== null) {
      changes[field] = { from: prevVal, to: nextVal };
    }
  }
  const prevPhotos = photoCountOf(previous.original_image_urls);
  const nextPhotos = photoCountOf(incoming.original_image_urls);
  if (prevPhotos !== nextPhotos) {
    changes.photo_count = { from: prevPhotos, to: nextPhotos };
  }
  const changedFields = Object.keys(changes);
  return {
    has_changes: changedFields.length > 0,
    changed_fields: changedFields,
    changes,
    detected_at: new Date().toISOString(),
  };
}

// ── Layer 7: Portal Fill-Rate Health Summary ─────────────────
export function computePortalHealthAlerts(
  healthRows: Array<Record<string, unknown>>,
): Array<{ source: string; field: string; fill_pct: number; severity: 'warning' | 'critical'; message: string }> {
  const alerts: Array<{ source: string; field: string; fill_pct: number; severity: 'warning' | 'critical'; message: string }> = [];
  const thresholds: Array<[string, number]> = [
    ['rent_fill_pct', 90],
    ['bath_fill_pct', 85],
    ['sqft_fill_pct', 70],
    ['heating_fill_pct', 40],
    ['cooling_fill_pct', 40],
    ['utility_matrix_fill_pct', 30],
    ['parking_fill_pct', 40],
  ];
  for (const row of healthRows) {
    const total = Number(row.total_listings) || 0;
    if (total < 3) continue; // avoid noise on tiny sample sizes
    const src = String(row.source || 'unknown');
    for (const [col, minPct] of thresholds) {
      const pct = Number(row[col]);
      if (Number.isFinite(pct) && pct < minPct) {
        alerts.push({
          source: src,
          field: col,
          fill_pct: pct,
          severity: pct < minPct / 2 ? 'critical' : 'warning',
          message: `${src}: ${col.replace(/_fill_pct$/, '')} fill rate is ${pct}% (expected >= ${minPct}%)`,
        });
      }
    }
  }
  return alerts;
}
