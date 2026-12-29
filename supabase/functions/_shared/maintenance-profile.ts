// ============================================================================
// Choice Properties — Shared: maintenance-profile.ts
// Pure, deterministic, zero-cost extractor & sanitizer for:
//   1. Structured maintenance_profile JSONB (systems, exterior envelope,
//      upkeep responsibilities, recurring programs & fees, condition & safety)
//   2. Lossless maintenance_facts_raw JSONB sentence bank (captures every
//      relevant sentence from description, atAGlanceFacts, otherFacts, fees)
//   3. Zillow exterior_features misclassification cleaner (routes interior
//      items like "Double Sink Vanity", "Island Kitchen", "Fresh Paint" cleanly)
//   4. hoa.feeFrequency sanitizer (rejects Apify "$1,773" dollar corruption!)
//   5. Client-safe sanitizer (strips internal/raw fields & PM leaks)
// ============================================================================

export type FieldVerifyStatus =
  | 'extracted'
  | 'ai_inferred'
  | 'operator_verified'
  | 'unknown_confirm_in_lease'
  | 'confirmed_absent';

export interface MaintenanceFactValue<T = unknown> {
  value: T;
  source?: string;
  quote?: string | null;
  status: FieldVerifyStatus;
  confidence?: 'high' | 'medium';
  verified_by?: string | null;
  verified_at?: string | null;
}

export interface UpkeepItem {
  party: 'tenant' | 'landlord' | 'shared' | 'hoa' | 'n/a' | 'unknown';
  notes?: string | null;
  quote?: string | null;
  status: FieldVerifyStatus;
}

export interface MaintenanceProfile {
  version: 'v1';
  systems: {
    hvac_heating: MaintenanceFactValue<string> | null;
    hvac_cooling: MaintenanceFactValue<string> | null;
    hvac_filter_responsibility: {
      party: 'tenant' | 'landlord' | 'program' | 'unknown';
      frequency?: string | null;
      notes?: string | null;
      quote?: string | null;
      status: FieldVerifyStatus;
    } | null;
    water_heater: MaintenanceFactValue<string> | null;
    water_supply: string | null;
    sewer_type: string | null;
    water_softener_filtration: MaintenanceFactValue<string> | null;
    electric_service: string | null;
    gas_service: string | null;
  };
  exterior_envelope: {
    roof: string | null;
    foundation: string | null;
    materials: string[];
    windows: string[];
    fencing: string | null;
    attic: boolean | null;
    basement: boolean | null;
    other_structures: string[];
    sprinklers_irrigation: MaintenanceFactValue<string> | null;
  };
  upkeep_responsibilities: {
    lawn_care: UpkeepItem | null;
    snow_removal: UpkeepItem | null;
    pest_control: UpkeepItem | null;
    pool_spa_care: UpkeepItem | null;
    gutter_cleaning: UpkeepItem | null;
    appliance_repair: {
      party: 'landlord' | 'tenant' | 'mixed' | 'unknown';
      included_appliances: string[];
      tenant_supplied: string[];
      notes?: string | null;
    };
  };
  recurring_programs: {
    resident_benefits_package_fee: number | null;
    rbp_includes: string[];
    pool_maintenance_fee_monthly: number | null;
    septic_maintenance_fee_monthly: number | null;
    internet_service_fee_monthly?: number | null;
    technology_fee_monthly?: number | null;
    hoa_maintenance_coverage: string[];
    notes: string[];
  };
  condition_and_safety: {
    recent_updates: string[];
    year_built_effective: number | null;
    fireplace: { present: boolean; type: string | null } | null;
    safety_features: string[];
    accessibility: string[];
    smart_home_features: string[];
    renters_insurance_required: boolean | null;
  };
  verification_summary: {
    verified_fields: number;
    unverified_fields: number;
    conflicts: number;
    missing_maintenance_slots: string[];
    ready_to_publish: boolean;
  };
}

export interface MaintenanceRawSentence {
  tag: string;
  source: 'description' | 'at_a_glance' | 'other_facts' | 'fees_and_dues' | 'building_custom' | 'special_offers';
  text: string;
}

const VALID_HOA_FREQ = new Map<string, string>([
  ['monthly', 'monthly'],
  ['mo', 'monthly'],
  ['per month', 'monthly'],
  ['quarterly', 'quarterly'],
  ['qtr', 'quarterly'],
  ['annually', 'annually'],
  ['annual', 'annually'],
  ['yearly', 'annually'],
  ['yr', 'annually'],
  ['semi-annual', 'semi-annual'],
  ['semiannual', 'semi-annual'],
  ['semi-annually', 'semi-annual'],
  ['weekly', 'weekly'],
  ['bi-weekly', 'bi-weekly'],
]);

/**
 * Rejects dollar-amount corruption like maxcopell/zillow-detail-scraper's
 * `"hoa": { "feeFrequency": "$1,773" }` and normalizes valid frequencies.
 */
export function sanitizeHoaFeeFrequency(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || /[$€£]/.test(s) || /^\d[\d,.\s]*$/.test(s)) return null;
  const low = s.toLowerCase();
  if (VALID_HOA_FREQ.has(low)) return VALID_HOA_FREQ.get(low)!;
  for (const [k, v] of VALID_HOA_FREQ.entries()) {
    if (low === k || low.includes(k)) return v;
  }
  return null;
}

const MISCLASSIFIED_INTERIOR_RE = /\b(?:double\s+sink|vanity|island\s+kitchen|kitchen\s+island|walk[- ]?in\s+closets?|large\s+closets?|pantry|ceiling\s+fan|fresh\s+paint|new\s+paint|sitting\s+area\s+upstairs|all\s+bedrooms\s+upstairs|\d+\s+full\s+bath|\d+\s+bedroom|primary\s+suite|master\s+suite|quartz\s+counter|granite\s+counter|stainless\s+steel|tray\s+ceiling|utility\s+room\s+inside|laundry\s+room|bathtub|garden\s+tub|separate\s+shower|lvp\s+flooring|luxury\s+vinyl|vinyl\s+plank|dishwasher|refrigerator|microwave|range\s+oven|garbage\s+disposal)\b/i;

const NON_EXTERIOR_DROP_RE = /\b(?:pets?\s+allowed|no\s+pets?|24[- ]?hour\s+emergency\s+maintenance|near\s+shopping\s+and\s+dining|recently\s+renovated|single\s+family\s+home)\b/i;

export function cleanMisclassifiedExteriorFeatures(
  exterior: unknown,
  interior: unknown,
): { exterior: string[]; interior: string[]; moved: string[]; dropped?: string[] } {
  const toArr = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.map((x) => String(x || '').trim()).filter(Boolean);
    if (typeof v === 'string' && v.trim()) {
      try {
        const p = JSON.parse(v);
        if (Array.isArray(p)) return p.map((x) => String(x || '').trim()).filter(Boolean);
      } catch {
        return v.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
      }
    }
    return [];
  };
  const extIn = toArr(exterior);
  const intSet = new Set(toArr(interior));
  const extOut: string[] = [];
  const moved: string[] = [];
  const dropped: string[] = [];
  for (const item of extIn) {
    if (NON_EXTERIOR_DROP_RE.test(item)) {
      dropped.push(item);
      moved.push(item);
    } else if (MISCLASSIFIED_INTERIOR_RE.test(item)) {
      moved.push(item);
      intSet.add(item);
    } else {
      extOut.push(item);
    }
  }
  return { exterior: extOut, interior: Array.from(intSet), moved, dropped };
}

function splitCleanSentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?\n])\s+|\n+|•\s*/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 6);
}

function clip(s: string, maxLen = 240): string {
  const c = String(s || '').replace(/\s+/g, ' ').trim();
  return c.length > maxLen ? c.slice(0, maxLen - 1) + '…' : c;
}

function strArr(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return Array.from(new Set(v.map((x) => String(x || '').trim()).filter(Boolean)));
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t || t === '[]' || t === 'null') return [];
    try {
      const p = JSON.parse(t);
      if (Array.isArray(p)) return Array.from(new Set(p.map((x) => String(x || '').trim()).filter(Boolean)));
    } catch { /* fall through */ }
    return Array.from(new Set(t.split(/[,;]+/).map((x) => x.trim()).filter(Boolean)));
  }
  return [];
}

function firstText(v: unknown): string | null {
  const a = strArr(v);
  return a.length > 0 ? a.join(', ') : null;
}

function parseFeeMonthly(sentence: string, labelRe: RegExp): number | null {
  const m1 = sentence.match(new RegExp(`${labelRe.source}[^$\\d]{0,20}\\$\\s?(\\d{1,4}(?:,\\d{3})*(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*mo|per\\s+month|monthly)?`, 'i'));
  const m2 = sentence.match(new RegExp(`\\$\\s?(\\d{1,4}(?:,\\d{3})*(?:\\.\\d{1,2})?)\\s*(?:\\/\\s*mo|per\\s+month|monthly)?[^.]{0,20}${labelRe.source}`, 'i'));
  const raw = m1?.[1] ?? m2?.[1];
  if (!raw) return null;
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n <= 2000 ? Math.round(n * 100) / 100 : null;
}

const RAW_TAG_PATTERNS: Array<[string, RegExp]> = [
  ['hvac_filter', /\b(?:air\s+filter|hvac\s+filter|filter\s+(?:delivery|change|program|replacement))\b/i],
  ['hvac', /\b(?:hvac|furnace|boiler|heat\s+pump|mini[- ]?split|radiator|central\s+(?:air|heat|a\/c)|swamp\s+cooler|evaporative)\b/i],
  ['water_heater', /\b(?:water\s+heater|tankless|hot\s+water\s+heater)\b/i],
  ['water_septic', /\b(?:water\s+softener|reverse\s+osmosis|filtration|well\s+water|septic(?:\s+system)?)\b/i],
  ['lawn_care', /\b(?:lawn(?:\s+care|\s+service|\s+maintenance)?|mowing|landscaping|yard\s+(?:care|maintenance))\b/i],
  ['snow_removal', /\b(?:snow(?:\s+removal|\s+shoveling)?|ice\s+removal)\b/i],
  ['pest_control', /\b(?:pest(?:\s+control)?|exterminat|termite)\b/i],
  ['pool_spa', /\b(?:pool(?:\s+service|\s+maintenance|\s+care)?|hot\s+tub|spa\s+service)\b/i],
  ['gutter_roof', /\b(?:gutter|roof|shingle|siding|stucco)\b/i],
  ['rbp_program', /\b(?:resident\s+benefits?\s+package|lease\s+easy|rbp|benefits\s+bundle|utility\s+set\s*up)\b/i],
  ['maintenance_program', /\b(?:24\/7|on[- ]?site\s+maintenance|emergency\s+maintenance|work\s+order|maintenance\s+request)\b/i],
  ['hoa', /\b(?:hoa|homeowners?\s+association)\b/i],
  ['renovation', /\b(?:fresh(?:ly)?\s+paint|new\s+paint|new\s+carpet|new\s+flooring|vinyl\s+plank|newly\s+renovated|remodeled|updated\s+(?:kitchen|bath)|new\s+roof|new\s+hvac)\b/i],
  ['fireplace', /\b(?:fireplace|wood[- ]?burning|gas\s+log|chimney)\b/i],
  ['irrigation_yard', /\b(?:sprinkler|irrigation|fenced?\s+yard|privacy\s+fence|shed|workshop|outbuilding)\b/i],
  ['safety', /\b(?:smoke\s+detector|carbon\s+monoxide|fire\s+extinguisher|storm\s+shelter|safe\s+room|tornado)\b/i],
  ['smart_home', /\b(?:smart\s+(?:home|thermostat|lock)|nest|ring|keypad|keyless|ev\s+charg|solar|preinstalled\s+wi-?fi)\b/i],
  ['insurance', /\b(?:renters?\s+insurance|liability\s+insurance|tenant\s+insurance)\b/i],
  ['fee', /\b(?:admin(?:istrative)?\s+fee|cleaning\s+fee|key\s+deposit|move[- ]?in\s+fee|one[- ]?time\s+fee|application\s+fee)\b/i],
  ['utility', /\b(?:utilities?\s+(?:included|paid)|electric(?:ity)?|natural\s+gas|water|sewer|trash|garbage|recycling|internet|wi-?fi)\b/i],
  ['laundry', /\b(?:washer|dryer|hook[- ]?ups?|laundry)\b/i],
];

/**
 * Layer 2B: Lossless Free-Text Maintenance Sentence Bank
 * Preserves every maintenance-relevant sentence so no useful fact is ever lost
 * because a source phrase lacked a dedicated SQL column.
 */
export function buildMaintenanceFactsRaw(input: {
  description?: string | null;
  atAGlanceFacts?: unknown;
  otherFacts?: unknown;
  feesAndDues?: unknown;
  customAmenities?: unknown;
  specialOffers?: unknown;
}): MaintenanceRawSentence[] {
  const out: MaintenanceRawSentence[] = [];
  const seen = new Set<string>();
  const push = (tag: string, source: MaintenanceRawSentence['source'], text: string) => {
    const cleaned = clip(text, 260);
    if (!cleaned) return;
    const key = `${tag}|${cleaned.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ tag, source, text: cleaned });
  };

  if (input.description) {
    for (const sentence of splitCleanSentences(input.description)) {
      for (const [tag, re] of RAW_TAG_PATTERNS) {
        if (re.test(sentence)) push(tag, 'description', sentence);
      }
    }
  }

  if (Array.isArray(input.atAGlanceFacts)) {
    for (const item of input.atAGlanceFacts) {
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const lbl = String(o.factLabel || o.label || '').trim();
        const val = String(o.factValue || o.value || '').trim();
        if (lbl && val && !/pets?|date\s+available|lease\s+term/i.test(lbl)) {
          push('at_a_glance', 'at_a_glance', `${lbl}: ${val}`);
        }
      }
    }
  }

  if (Array.isArray(input.otherFacts)) {
    for (const item of input.otherFacts) {
      const txt = typeof item === 'string' ? item : JSON.stringify(item);
      if (txt && txt.length > 2) push('other_fact', 'other_facts', txt);
    }
  }

  if (Array.isArray(input.feesAndDues)) {
    for (const item of input.feesAndDues) {
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const type = String(o.type || 'Fee').trim();
        if (/pet/i.test(type)) continue; // invariant: no pet policy display
        const fee = String(o.fee || '').trim();
        const name = String(o.name || '').trim();
        if (fee) push('fee', 'fees_and_dues', `${type}${name ? ` (${name})` : ''}: ${fee}`);
      }
    }
  }

  for (const ca of strArr(input.customAmenities)) {
    if (!/pet|breed|dog|cat|smok/i.test(ca)) push('custom_amenity', 'building_custom', ca);
  }

  if (Array.isArray(input.specialOffers)) {
    for (const offer of input.specialOffers) {
      const d = typeof offer === 'string' ? offer : String((offer as Record<string, unknown>)?.description || '').trim();
      if (d) push('special_offer', 'special_offers', d);
    }
  }

  return out.slice(0, 80);
}

function detectPartyFromSentence(sentence: string): 'tenant' | 'landlord' | 'shared' | 'hoa' | 'unknown' {
  if (/\bhoa\b/i.test(sentence) && /\b(?:includes?|covers?|handles?|maintains?|responsible)\b/i.test(sentence)) return 'hoa';
  if (/\b(?:included(?:\s+in\s+rent)?|landlord\s+(?:pays?|handles?|provides?|maintains?|covers?)|owner\s+(?:pays?|handles?|maintains?)|we\s+cover)\b/i.test(sentence)) return 'landlord';
  if (/\b(?:tenant|renter|resident)(?:s)?\s+(?:pays?|is\s+responsible|are\s+responsible|handles?|maintains?|covers?|mows?|shovels?)\b/i.test(sentence)) return 'tenant';
  if (/\b(?:in\s+addition\s+)?(?:lawn\s+care|yard\s+(?:care|maintenance)|snow\s+removal)\s+(?:is\s+)?required\b/i.test(sentence)) return 'tenant';
  if (/\b(?:shared|split)\b/i.test(sentence)) return 'shared';
  return 'unknown';
}

export function extractMaintenanceProfile(record: Record<string, unknown>): {
  profile: MaintenanceProfile;
  facts_raw: MaintenanceRawSentence[];
} {
  const desc = String(record.original_description ?? record.description ?? '');
  const sd = (record.structural_details && typeof record.structural_details === 'object' && !Array.isArray(record.structural_details))
    ? (record.structural_details as Record<string, unknown>)
    : {};
  const ud = (record.utility_details && typeof record.utility_details === 'object' && !Array.isArray(record.utility_details))
    ? (record.utility_details as Record<string, unknown>)
    : {};
  const raw = (record.source_raw_payload && typeof record.source_raw_payload === 'object' && !Array.isArray(record.source_raw_payload))
    ? (record.source_raw_payload as Record<string, unknown>)
    : {};
  const rf = (raw.resoFacts && typeof raw.resoFacts === 'object' && !Array.isArray(raw.resoFacts))
    ? (raw.resoFacts as Record<string, unknown>)
    : {};
  const ba = (raw.buildingAttributes && typeof raw.buildingAttributes === 'object' && !Array.isArray(raw.buildingAttributes))
    ? (raw.buildingAttributes as Record<string, unknown>)
    : {};

  const customAmenitiesRaw = [
    ...strArr(ba.customPropertyAmenities),
    ...strArr(ba.customUnitAmenities),
    ...(typeof ba.customAmenities === 'string'
      ? ba.customAmenities.split(/[?|,;]+/).map((s) => s.trim()).filter(Boolean)
      : []),
  ];

  const factsRaw = buildMaintenanceFactsRaw({
    description: desc,
    atAGlanceFacts: rf.atAGlanceFacts ?? raw.atAGlanceFacts,
    otherFacts: rf.otherFacts,
    feesAndDues: rf.feesAndDues,
    customAmenities: customAmenitiesRaw,
    specialOffers: raw.specialOffers,
  });

  const sentences = splitCleanSentences(desc);
  const findSentence = (re: RegExp): string | null => sentences.find((s) => re.test(s)) || null;

  // HVAC systems (structured first, description fallback)
  let heating: MaintenanceFactValue<string> | null = null;
  if (record.heating_type) {
    heating = { value: String(record.heating_type), source: 'structured', status: 'extracted', confidence: 'high' };
  } else {
    const hs = findSentence(/\b(?:central\s+(?:air\s+and\s+)?heat(?:ing)?|gas\s+furnace|electric\s+furnace|heat\s+pump|boiler|mini[- ]?split|radiator|forced\s+air)\b/i);
    if (hs) {
      const m = hs.match(/\b(central\s+(?:air\s+and\s+)?heat(?:ing)?|gas\s+furnace|electric\s+furnace|heat\s+pump|boiler|mini[- ]?split|radiator|forced\s+air)\b/i);
      heating = { value: m ? m[1] : 'Heating noted', source: 'description', quote: clip(hs), status: 'extracted', confidence: 'medium' };
    }
  }

  let cooling: MaintenanceFactValue<string> | null = null;
  if (record.cooling_type) {
    cooling = { value: String(record.cooling_type), source: 'structured', status: 'extracted', confidence: 'high' };
  } else {
    const cs = findSentence(/\b(?:central\s+(?:air|a\/c|ac|cooling)|mini[- ]?split|window\s+a\/?c|evaporative|swamp\s+cooler)\b/i);
    if (cs) {
      const m = cs.match(/\b(central\s+(?:air|a\/c|ac|cooling)|mini[- ]?split|window\s+a\/?c|evaporative|swamp\s+cooler)\b/i);
      cooling = { value: m ? m[1] : 'Cooling noted', source: 'description', quote: clip(cs), status: 'extracted', confidence: 'medium' };
    }
  }

  // HVAC filter responsibility
  let hvacFilter: MaintenanceProfile['systems']['hvac_filter_responsibility'] = null;
  const filterSent = findSentence(/\b(?:air\s+filter|hvac\s+filter|filter\s+(?:delivery|change|program|replacement))\b/i);
  if (filterSent) {
    const isProg = /\b(?:delivery|program|bundle|package|lease\s+easy|rbp|included)\b/i.test(filterSent);
    const freqM = filterSent.match(/\b(monthly|quarterly|every\s+\d+\s+days|every\s+\d+\s+months|semi[- ]?annually)\b/i);
    hvacFilter = {
      party: isProg ? 'program' : (detectPartyFromSentence(filterSent) === 'landlord' ? 'landlord' : detectPartyFromSentence(filterSent) === 'tenant' ? 'tenant' : 'unknown'),
      frequency: freqM ? freqM[1].toLowerCase() : null,
      notes: isProg ? 'Air filter service noted in recurring package' : null,
      quote: clip(filterSent),
      status: 'extracted',
    };
  }

  // Water heater
  let waterHeater: MaintenanceFactValue<string> | null = null;
  const whSent = findSentence(/\b(?:tankless(?:\s+gas|\s+electric)?\s+water\s+heater|gas\s+water\s+heater|electric\s+water\s+heater|water\s+heater|new\s+hot\s+water)\b/i);
  if (whSent) {
    const m = whSent.match(/\b(tankless(?:\s+gas|\s+electric)?\s+water\s+heater|gas\s+water\s+heater|electric\s+water\s+heater|water\s+heater)\b/i);
    waterHeater = { value: m ? m[1] : 'Water heater noted', source: 'description', quote: clip(whSent), status: 'extracted', confidence: 'medium' };
  }

  // Water softener / filtration
  let waterSoftener: MaintenanceFactValue<string> | null = null;
  const wsSent = findSentence(/\b(?:water\s+softener|reverse\s+osmosis|whole[- ]?home\s+filtration|well\s+water|septic(?:\s+system)?)\b/i);
  if (wsSent) {
    const m = wsSent.match(/\b(water\s+softener|reverse\s+osmosis|whole[- ]?home\s+filtration|well\s+water|septic(?:\s+system)?)\b/i);
    waterSoftener = { value: m ? m[1] : 'Special water/septic system', source: 'description', quote: clip(wsSent), status: 'extracted', confidence: 'medium' };
  }

  // Sprinklers / irrigation
  const lotFeatures = strArr(sd.lot_features ?? rf.lotFeatures);
  let sprinklers: MaintenanceFactValue<string> | null = null;
  const lotSprink = lotFeatures.find((f) => /sprinkler|irrigation/i.test(f));
  if (lotSprink) {
    sprinklers = { value: lotSprink, source: 'resoFacts', status: 'extracted', confidence: 'high' };
  } else {
    const spSent = findSentence(/\b(?:sprinkler|irrigation)\b/i);
    if (spSent) sprinklers = { value: 'Sprinkler / irrigation system', source: 'description', quote: clip(spSent), status: 'extracted', confidence: 'medium' };
  }

  // Upkeep responsibilities helper
  const detectUpkeep = (re: RegExp): UpkeepItem | null => {
    const s = findSentence(re);
    if (!s) return null;
    return {
      party: detectPartyFromSentence(s),
      quote: clip(s),
      status: 'extracted',
    };
  };

  const lawnCare = detectUpkeep(/\b(?:lawn(?:\s+care|\s+service|\s+maintenance)?|mowing|landscaping|yard\s+(?:care|maintenance))\b/i);
  const snowRemoval = detectUpkeep(/\b(?:snow(?:\s+removal|\s+shoveling)?|ice\s+removal)\b/i);
  const pestControl = detectUpkeep(/\b(?:pest(?:\s+control)?|exterminat|termite)\b/i);
  const poolSpaCare = detectUpkeep(/\b(?:pool(?:\s+service|\s+maintenance|\s+care)?|hot\s+tub|spa\s+service)\b/i);
  const gutterCleaning = detectUpkeep(/\b(?:gutter(?:\s+cleaning|\s+maintenance)?)\b/i);

  // Appliances vs tenant-supplied hookups
  const allApps = strArr(record.appliances ?? ud.appliances ?? rf.appliances);
  const includedApps: string[] = [];
  const tenantSupplied: string[] = [];
  for (const a of allApps) {
    if (/hook[- ]?ups?\s*only|hook[- ]?ups?$/i.test(a) || /washer\s*\/?\s*dryer\s*hook/i.test(a)) {
      tenantSupplied.push('Washer / Dryer (hookups provided)');
    } else {
      includedApps.push(a);
    }
  }
  if (!tenantSupplied.length && /\bhook[- ]?ups?\s*(?:only|provided|available)\b/i.test(desc)) {
    tenantSupplied.push('Washer / Dryer (hookups noted)');
  }

  // Recurring programs & monthly maintenance fees (RBP, Lease Easy, Pools, Septic, Internet/Tech)
  const rbpIncludes: string[] = [];
  let rbpFee: number | null = null;
  let poolMonthlyFee: number | null = null;
  let septicMonthlyFee: number | null = null;
  let internetServiceFee: number | null = null;
  let technologyFee: number | null = null;
  const programNotes: string[] = [];
  const collectRbpIncludes = (text: string) => {
    if (/filter/i.test(text)) rbpIncludes.push('HVAC air filter delivery');
    if (/pest/i.test(text)) rbpIncludes.push('Pest control');
    if (/\b(?:renters?\s+insurance|liability\s+insurance|insurance)\b/i.test(text)) rbpIncludes.push('Renters / liability insurance');
    if (/smart\s+home/i.test(text)) rbpIncludes.push('Smart home service');
    if (/smart\s+lock|keyless/i.test(text)) rbpIncludes.push('Smart lock');
    if (/utility\s+(?:set\s*up|management|concierge)/i.test(text)) rbpIncludes.push('Utility setup / management');
    if (/credit\s+(?:build(?:ing)?|boost)/i.test(text)) rbpIncludes.push('Credit building');
    if (/\b(?:id|identity)\s+(?:theft|protection)/i.test(text)) rbpIncludes.push('Identity theft protection');
    if (/contactless\s+move[- ]?in/i.test(text)) rbpIncludes.push('Contactless move-in');
    if (/resident\s+rewards/i.test(text)) rbpIncludes.push('Resident rewards');
  };
  const extractRbpFee = (text: string): number | null => {
    const direct = parseFeeMonthly(text, /(?:package|bundle|rbp|rate|fee|program|cost)/i);
    if (direct !== null) return direct;
    // Handle parenthesized / long clauses: "Resident benefits package (...) for $49.95/mo"
    const tail = text.match(/\b(?:for|at|at\s+a\s+rate\s+of)\s*\$\s?(\d{1,3}(?:\.\d{1,2})?)\s*(?:\/\s*mo|per\s+month|\/?\s*month|monthly)/i);
    if (tail) {
      const n = Number(tail[1]);
      if (Number.isFinite(n) && n > 0 && n <= 300) return Math.round(n * 100) / 100;
    }
    return null;
  };
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (/\b(?:resident\s+benefits?\s+package|lease\s+easy|rbp|benefits\s+bundle)\b/i.test(s)) {
      const next = sentences[i + 1] || '';
      const combined = /\b(?:our\s+program|total\s+monthly\s+price|at\s+a\s+rate\s+of|added\s+to\s+every)\b/i.test(next)
        ? `${s} ${next}`
        : s;
      if (rbpFee === null) {
        const fee = extractRbpFee(s) ?? (combined !== s ? extractRbpFee(next) : null);
        if (fee !== null) rbpFee = fee;
      }
      collectRbpIncludes(combined);
      programNotes.push(clip(s, 200));
      if (combined !== s && /\$|filter|pest|insurance/i.test(next)) {
        programNotes.push(clip(next, 200));
      }
    }
    if (internetServiceFee === null && /internet\s+service\s+package/i.test(s) && /\$/.test(s)) {
      const im = s.match(/(?:additional\s+fee\s+of|fee\s+of|for)\s*\$\s?(\d{1,4}(?:\.\d{1,2})?)/i);
      if (im) {
        const n = Number(im[1]);
        if (Number.isFinite(n) && n > 0 && n <= 500) {
          internetServiceFee = Math.round(n * 100) / 100;
          programNotes.push(clip(s, 200));
        }
      }
    }
    if (technologyFee === null && /technology\s+fee/i.test(s) && /\$/.test(s)) {
      const fee = parseFeeMonthly(s, /technology\s+fee/i);
      if (fee !== null) {
        technologyFee = fee;
        programNotes.push(clip(s, 200));
      }
    }
    if (poolMonthlyFee === null && /\bpools?\b/i.test(s) && /\$/.test(s)) {
      poolMonthlyFee = parseFeeMonthly(s, /pools?(?:\s+service|\s+maintenance)?/i);
    }
    if (septicMonthlyFee === null && /\bseptic\b/i.test(s) && /\$/.test(s)) {
      septicMonthlyFee = parseFeeMonthly(s, /septic(?:\s+systems?)?/i);
    }
  }

  // HOA maintenance coverage
  const hoaCov: string[] = [];
  for (const aa of strArr(rf.associationAmenities)) {
    if (/maintenance|lawn|trash|snow|exterior|roof|pool/i.test(aa)) hoaCov.push(aa);
  }
  const hoaSent = findSentence(/\bhoa\b.*\b(?:maintains?|covers?|includes?|handles?)\b/i);
  if (hoaSent) hoaCov.push(clip(hoaSent, 160));

  // Recent updates / renovations
  const recentUpdates: string[] = [];
  const updateChecks: Array<[string, RegExp]> = [
    ['Fresh / new paint', /\b(?:fresh(?:ly)?\s+paint(?:ed)?|new\s+paint)\b/i],
    ['New carpet', /\bnew\s+carpet\b/i],
    ['New / updated flooring', /\b(?:new\s+flooring|new\s+vinyl\s+plank|lvp\s+flooring)\b/i],
    ['Remodeled / updated kitchen', /\b(?:remodeled|updated|renovated)\s+kitchen\b/i],
    ['Remodeled / updated bath', /\b(?:remodeled|updated|renovated)\s+bath(?:room)?\b/i],
    ['New roof', /\bnew\s+roof\b/i],
    ['New HVAC / AC', /\bnew\s+(?:hvac|ac|a\/c|furnace|air\s+condition)\b/i],
    ['Newly renovated / remodeled', /\b(?:newly\s+renovated|fully\s+renovated|recently\s+remodeled|freshly\s+remodeled)\b/i],
  ];
  for (const [label, re] of updateChecks) {
    if (re.test(desc)) recentUpdates.push(label);
  }

  // Safety features & smart home
  const safety: string[] = [];
  if (/\bsmoke\s+detector/i.test(desc)) safety.push('Smoke detectors');
  if (/\bcarbon\s+monoxide/i.test(desc)) safety.push('Carbon monoxide detectors');
  if (/\b(?:storm\s+shelter|safe\s+room|tornado\s+shelter)/i.test(desc)) safety.push('Storm shelter / safe room');
  if (/\bfire\s+extinguisher/i.test(desc)) safety.push('Fire extinguisher');
  for (const sec of strArr(sd.security_features ?? rf.securityFeatures ?? ba.securityTypes)) {
    safety.push(sec);
  }

  const smart: string[] = [];
  if (/\bsmart\s+thermostat|nest\b|electronic\s+thermostat/i.test(`${desc} ${customAmenitiesRaw.join(' ')}`)) smart.push('Smart / Electronic Thermostat');
  if (/\bkeyless|keypad|smart\s+lock/i.test(desc)) smart.push('Keyless / Smart Lock');
  if (/\bring\b.*doorbell|video\s+doorbell/i.test(desc)) smart.push('Video Doorbell');
  if (/\bpreinstalled\s+wi-?fi|wifi\s+modem/i.test(`${desc} ${customAmenitiesRaw.join(' ')}`)) smart.push('Preinstalled Wi-Fi Hardware');
  if (/\bsolar\b/i.test(desc)) smart.push('Solar Panels');

  const hasFireplace = Boolean(rf.hasFireplace || sd.fireplace_features || /\bfireplace\b/i.test(desc));
  const fpType = /\bgas\s+(?:log\s+)?fireplace/i.test(desc)
    ? 'Gas'
    : /\bwood[- ]?burning\s+fireplace/i.test(desc)
      ? 'Wood-burning'
      : /\belectric\s+fireplace/i.test(desc)
        ? 'Electric'
        : firstText(sd.fireplace_features ?? rf.fireplaceFeatures);

  const yrEff = Number(rf.yearBuiltEffective);
  const cleanedExt = cleanMisclassifiedExteriorFeatures(sd.exterior_features ?? rf.exteriorFeatures, sd.interior_features ?? rf.interiorFeatures);

  const atticVal = rf.attic != null
    ? (/^(?:yes|true)$/i.test(String(rf.attic).trim()) ? true : /^(?:no|false|none)$/i.test(String(rf.attic).trim()) ? false : null)
    : (/\battic\b/i.test(desc) ? true : null);
  const basementVal = typeof record.has_basement === 'boolean'
    ? record.has_basement
    : (typeof rf.basementYN === 'boolean' ? rf.basementYN : null);

  const missingSlots: string[] = [];
  if (!heating) missingSlots.push('hvac_heating');
  if (!cooling) missingSlots.push('hvac_cooling');
  if (!hvacFilter) missingSlots.push('hvac_filter_responsibility');
  if (!lawnCare) missingSlots.push('lawn_care');
  if (!pestControl) missingSlots.push('pest_control');
  if (!firstText(ud.water_source ?? rf.waterSource)) missingSlots.push('water_supply');
  if (!firstText(ud.sewer ?? rf.sewer)) missingSlots.push('sewer_type');
  if (includedApps.length === 0 && tenantSupplied.length === 0) missingSlots.push('appliances');

  const profile: MaintenanceProfile = {
    version: 'v1',
    systems: {
      hvac_heating: heating,
      hvac_cooling: cooling,
      hvac_filter_responsibility: hvacFilter,
      water_heater: waterHeater,
      water_supply: firstText(ud.water_source ?? rf.waterSource),
      sewer_type: firstText(ud.sewer ?? rf.sewer),
      water_softener_filtration: waterSoftener,
      electric_service: firstText(ud.electric ?? rf.electric),
      gas_service: firstText(ud.gas ?? rf.gas),
    },
    exterior_envelope: {
      roof: firstText(sd.roof ?? rf.roofType),
      foundation: firstText(sd.foundation_details ?? rf.foundationDetails),
      materials: strArr(sd.construction_materials ?? rf.constructionMaterials),
      windows: strArr(sd.window_features ?? rf.windowFeatures),
      fencing: firstText(sd.fencing ?? rf.fencing),
      attic: atticVal,
      basement: basementVal,
      other_structures: strArr(sd.other_structures ?? rf.otherStructures),
      sprinklers_irrigation: sprinklers,
    },
    upkeep_responsibilities: {
      lawn_care: lawnCare,
      snow_removal: snowRemoval,
      pest_control: pestControl,
      pool_spa_care: poolSpaCare,
      gutter_cleaning: gutterCleaning,
      appliance_repair: {
        party: includedApps.length > 0 ? 'landlord' : 'unknown',
        included_appliances: includedApps,
        tenant_supplied: tenantSupplied,
        notes: null,
      },
    },
    recurring_programs: {
      resident_benefits_package_fee: rbpFee,
      rbp_includes: Array.from(new Set(rbpIncludes)),
      pool_maintenance_fee_monthly: poolMonthlyFee,
      septic_maintenance_fee_monthly: septicMonthlyFee,
      internet_service_fee_monthly: internetServiceFee,
      technology_fee_monthly: technologyFee,
      hoa_maintenance_coverage: Array.from(new Set(hoaCov)),
      notes: Array.from(new Set(programNotes)).slice(0, 5),
    },
    condition_and_safety: {
      recent_updates: Array.from(new Set(recentUpdates)),
      year_built_effective: Number.isFinite(yrEff) && yrEff > 1700 && yrEff < 2100 ? yrEff : null,
      fireplace: hasFireplace ? { present: true, type: fpType } : null,
      safety_features: Array.from(new Set(safety)),
      accessibility: strArr(sd.accessibility_features ?? rf.accessibilityFeatures),
      smart_home_features: Array.from(new Set(smart)),
      renters_insurance_required: /\b(?:renters?\s+insurance|liability\s+insurance)\b/i.test(desc) ? true : null,
    },
    verification_summary: {
      verified_fields: 0,
      unverified_fields: missingSlots.length,
      conflicts: cleanedExt.moved.length > 0 ? 1 : 0,
      missing_maintenance_slots: missingSlots,
      ready_to_publish: false,
    },
  };

  return { profile, facts_raw: factsRaw };
}

const THIRD_PARTY_PM_RE = /\b(?:s\s*&\s*s\s+property|invitation\s+homes|american\s+homes\s+4\s+rent|progress\s+residential|tricon|firstkey|main\s+street\s+renewal|zillow|apartments\.com|turbotenant|realtor\.com|trulia|redfin)\b/i;

const PRIVATE_LABEL_RE = /\bprivate\s+placement\b/i;

const FORBIDDEN_PROFILE_KEYS = new Set<string>([
  'verification_summary',
  'source',
  'source_url',
  'source_listing_id',
  'source_raw_payload',
  'original_data',
  'field_provenance',
  'source_facts_ledger',
  'unmapped_attributes',
  'field_verification_status',
  'verification_conflicts',
  'agent_name',
  'broker_name',
  'showing_instructions',
  'admin_notes',
  'zestimate',
  'rent_zestimate',
  'rentZestimate',
  'tax_annual_amount',
  'tax_value',
]);

function scrubMaintenanceNode(node: unknown, depth = 0): unknown {
  if (node == null || depth > 8) return node;
  if (typeof node === 'string') {
    if (PRIVATE_LABEL_RE.test(node)) return undefined;
    return node;
  }
  if (Array.isArray(node)) {
    return node
      .map((item) => scrubMaintenanceNode(item, depth + 1))
      .filter((item) => item !== undefined && !(typeof item === 'string' && THIRD_PARTY_PM_RE.test(item)));
  }
  if (typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PROFILE_KEYS.has(k)) continue;
      if (k === 'quote' && typeof v === 'string' && (THIRD_PARTY_PM_RE.test(v) || PRIVATE_LABEL_RE.test(v))) {
        continue;
      }
      const cleaned = scrubMaintenanceNode(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return node;
}

/**
 * Strips verification_summary, internal provenance keys (`source`), and raw
 * internal quotes containing third-party PM names / portals before sending
 * maintenance_profile to public or private clients.
 */
export function sanitizeMaintenanceProfileForClient(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const scrubbed = scrubMaintenanceNode(parsed, 0);
  if (!scrubbed || typeof scrubbed !== 'object' || Array.isArray(scrubbed)) return null;
  return scrubbed as Record<string, unknown>;
}

