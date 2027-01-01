// ============================================================================
// Choice Properties — Shared Dynamic Terms Policy, Non-Contradiction Guard &
// Manual AI Description Quality Gate
// ============================================================================
// Implements:
//   1. Structured Deposit Policy ($0, $500, $1,000, 0.5x/1x rent, split, alt)
//   2. Structured Move-In Special / Concession config (-$500, % off, waived fee)
//   3. Structured Screening Policy (credit, eviction, broken lease, income, alt paths)
//   4. Structured Lease Term Options (6/12/15/18 mo, MTM, flexible, hold deposit note)
//   5. Application Fee Display positioning (kept OUT of descriptions!)
//   6. Source Commercial Facts Extractor (Tier 2 truth snapshot)
//   7. Non-Contradiction Conflict Guard (overlays vs source facts & prose)
//   8. Manual AI Description Quality Gate (uniqueness, leaks, parity, alignment)
// ============================================================================

export type DepositMode =
  | 'one_month_rent'
  | 'fixed_amount'
  | 'half_month_rent'
  | 'zero_deposit'
  | 'deposit_alternative'
  | 'installment_split'
  | 'risk_tier_range';

export interface DepositPolicy {
  mode: DepositMode;
  amount?: number | null;
  min_amount?: number | null;
  max_amount?: number | null;
  installments?: number | null;
  refundable?: boolean;
  note?: string | null;
}

export type MoveInSpecialType =
  | 'first_month_discount_flat'
  | 'first_month_discount_pct'
  | 'free_weeks'
  | 'waived_admin_fee'
  | 'deposit_reduction'
  | 'utility_credit'
  | 'custom';

export interface MoveInSpecialConfig {
  type: MoveInSpecialType;
  amount?: number | null;
  percent?: number | null;
  weeks?: number | null;
  label: string;
  conditions?: string | null;
}

export type CreditPolicy =
  | 'standard_score'
  | 'flexible_score'
  | 'no_minimum_score'
  | 'no_credit_check'
  | 'alternative_credit';

export type EvictionPolicy =
  | 'none_recent_5yr'
  | 'older_than_2yr'
  | 'older_than_12mo'
  | 'case_by_case'
  | 'eviction_friendly';

export type BrokenLeasePolicy =
  | 'not_accepted'
  | 'paid_or_payment_plan'
  | 'older_than_2yr'
  | 'case_by_case';

export type IncomePolicy =
  | 'standard_3x'
  | 'standard_2_5x'
  | 'reduced_2x'
  | 'net_verified'
  | 'flexible';

export interface ScreeningPolicy {
  tier?: string | null;
  credit_policy?: CreditPolicy;
  minimum_credit_score?: number | null;
  eviction_policy?: EvictionPolicy;
  broken_lease_policy?: BrokenLeasePolicy;
  income_policy?: IncomePolicy;
  minimum_income_multiplier?: number | null;
  co_signers_accepted?: boolean;
  guarantors_accepted?: boolean;
  alternative_id_accepted?: boolean;
  self_employed_income_accepted?: boolean;
  supplemental_options?: string[];
  required_documents?: string[];
  background_check_note?: string | null;
  conditional_approval_note?: string | null;
  holding_deposit_window_hours?: number | null;
}

export const STANDARD_APPLICATION_FEE = 50;

export const POLICY_REGISTRY_VERSION = '2026-12-31.v2';

export type BatchClientCue =
  | 'default'
  | 'eviction_friendly'
  | 'low_upfront'
  | 'simpler_upkeep'
  | 'credit_building'
  | 'pet_friendly';

export const BATCH_CLIENT_CUES: readonly BatchClientCue[] = [
  'default',
  'eviction_friendly',
  'low_upfront',
  'simpler_upkeep',
  'credit_building',
  'pet_friendly',
] as const;

export const VALID_LAUNDRY_TYPES = new Set<string>([
  'In Unit',
  'Hookups',
  'On-Site Laundry',
]);

export type ApplicationFeeDisplay =
  | 'structured_only'
  | 'hidden'
  | 'coordinator_disclosed';

export interface SourceCommercialFacts {
  extracted_at: string;
  tenant_pays_utilities: string[];
  landlord_pays_utilities: string[];
  mentions_gas: boolean;
  mentions_septic: boolean;
  mentions_well_water: boolean;
  mentions_propane_or_oil: boolean;
  mentions_hoa: boolean;
  source_hoa_fee: number | null;
  washer_dryer_hookups_only: boolean;
  washer_dryer_included: boolean;
  mentions_pool: boolean;
  mentions_valet_trash: boolean;
  mentions_min_12mo_hoa_lease: boolean;
  mentions_deposit_amount: number | null;
  mentions_no_evictions: boolean;
  mentions_all_utilities_included: boolean;
  source_notes: string[];
}

export interface TermsConflict {
  code: string;
  severity: 'warn' | 'block';
  field: string;
  message: string;
  source_evidence?: string;
}

export interface ManualDescriptionValidationResult {
  ok: boolean;
  blockers: string[];
  warnings: string[];
  suggested_archetype?: string;
  metrics: {
    length: number;
    word_count: number;
    paragraph_count: number;
    source_similarity_pct: number;
    max_peer_similarity_pct: number;
    opening_phrase: string;
    duplicate_opener_with_peer: boolean;
    duplicate_closer_with_peer: boolean;
    dropped_key_features: string[];
    repeated_cliche_phrases: string[];
  };
}

export const DESCRIPTION_ARCHETYPES = [
  { id: 'everyday_living', label: 'Blunt Private Homeowner', guidance: 'Short direct sentences in plain everyday English (2 compact paragraphs). Skip adjectives and jump straight to rooms, appliances, yard, and utilities.' },
  { id: 'feature_first', label: 'Feature-Led Owner', guidance: 'Open straight with the house standout (garage depth, corner lot, updated kitchen) in conversational human phrasing with zero fluff.' },
  { id: 'layout_flow', label: 'Dry Spec-Sheet Style', guidance: 'Clean, no-frills factual block covering flooring, kitchen gear, bedroom split, laundry hookups, parking, and utilities.' },
  { id: 'neighborhood_anchor', label: 'Neighborhood-First Local', guidance: 'Lead with exact street/school/park corridor and commute reality, then walk calmly through the interior and utilities.' },
  { id: 'editorial_bullets', label: 'Practical Manager + Bullets', guidance: '2-line plain summary followed by 4–6 clean plain bullets for flooring, kitchen, bedrooms, laundry, and utilities, plus a short parking/area wrap.' },
  { id: 'calm_snapshot', label: 'Walk-Through Storyteller', guidance: 'Walk naturally from front entry through kitchen, split bedrooms, garage/yard, and utilities in unhurried spoken tone.' },
] as const;

export const WRITER_VOICE_PERSONAS = [
  { id: 'blunt_owner_2p', format: '2 short plain paragraphs', voice: 'Direct homeowner tone; short crisp sentences, zero fluff.', sc_placement: 'tucked beside utility/parking note near end' },
  { id: 'practical_mgr_bullets', format: '2-line intro + 5 bullets + 1-line close', voice: 'Matter-of-fact leasing manager; bulleted facts.', sc_placement: 'final bullet or single quiet line below bullets' },
  { id: 'neighborhood_local', format: '1 medium paragraph + short close', voice: 'Local resident tone; leads with schools, parks, or highway access.', sc_placement: 'casual early line right after home summary' },
  { id: 'conversational_feature', format: '3 uneven paragraphs (short-long-short)', voice: 'Casual owner talking straight about garage, yard, or kitchen.', sc_placement: 'quiet mid-paragraph aside after laundry/garage' },
  { id: 'dry_compact_block', format: 'Single compact plain-text block', voice: 'Minimal adjectives; straight inventory of finishes and utilities.', sc_placement: 'folded as a short clause at the end of final sentence' },
  { id: 'feature_highlights', format: 'Short intro + 2 practical paragraphs', voice: 'Practical and plain; mentions exact appliances and closet/storage space.', sc_placement: 'short standalone sentence before location close' },
  { id: 'casual_landlord_2p', format: '2 medium conversational paragraphs', voice: 'Plain spoken phrasing ("nice-sized yard", "lots of cabinet space").', sc_placement: 'light comma clause inside paragraph 1' },
  { id: 'coordinator_brief', format: '3-line overview + grouped utility/yard paragraph', voice: 'Crisp coordinator notes; clear separation of interior and exterior.', sc_placement: 'plain closing statement, zero buildup' },
  { id: 'single_walkthrough', format: 'Natural walk-through + 2-sentence close', voice: 'Moves front door to backyard smoothly with varied sentence lengths.', sc_placement: 'brief sentence right after yard/fencing note' },
  { id: 'no_nonsense_bullets', format: 'Brief opener + 4 bullets + short close', voice: 'Zero sales language; concise specs and exact utility split.', sc_placement: 'plain sentence immediately following utilities' },
] as const;

export const NEUTRAL_SECOND_CHANCE_LINES = [
  'Prior evictions accepted.',
  'Evictions and broken leases accepted.',
  'Applicants with prior evictions may apply.',
  'Second-chance leasing; prior evictions accepted.',
  'Prior evictions and broken leases accepted.',
] as const;

export interface ClientTermsPreset {
  slug: string;
  name: string;
  description: string;
  deposit_policy: DepositPolicy;
  move_in_special_config: MoveInSpecialConfig | null;
  screening_policy: ScreeningPolicy;
  lease_term_options: string[];
  minimum_lease_months: number | null;
  application_fee_display: ApplicationFeeDisplay;
  benefit_summary: string;
}

export const CLIENT_TERMS_PRESETS: ClientTermsPreset[] = [
  {
    slug: 'flexible_credit',
    name: 'Flexible Credit',
    description: '$500 refundable deposit, flexible credit review, co-signers and alternative income proof welcome.',
    deposit_policy: { mode: 'fixed_amount', amount: 500, refundable: true },
    move_in_special_config: null,
    screening_policy: {
      tier: 'flexible_credit',
      credit_policy: 'no_minimum_score',
      minimum_credit_score: null,
      income_policy: 'flexible',
      minimum_income_multiplier: null,
      co_signers_accepted: true,
      guarantors_accepted: true,
      alternative_id_accepted: true,
      self_employed_income_accepted: true,
    },
    lease_term_options: ['12 months', 'Flexible renewal options'],
    minimum_lease_months: 12,
    application_fee_display: 'structured_only',
    benefit_summary: '',
  },
  {
    slug: 'second_chance_eviction',
    name: 'Second-Chance / Eviction-Friendly Review',
    description: 'Case-by-case review for past evictions & credit challenges, 2x income option, split-deposit flexibility.',
    deposit_policy: { mode: 'fixed_amount', amount: 1000, refundable: true, installments: 2 },
    move_in_special_config: null,
    screening_policy: {
      tier: 'second_chance_eviction',
      credit_policy: 'no_minimum_score',
      minimum_credit_score: null,
      eviction_policy: 'case_by_case',
      broken_lease_policy: 'case_by_case',
      income_policy: 'reduced_2x',
      minimum_income_multiplier: 2.0,
      co_signers_accepted: true,
      guarantors_accepted: true,
      alternative_id_accepted: true,
      self_employed_income_accepted: true,
    },
    lease_term_options: ['6 months', '12 months', 'Flexible — confirmed in lease'],
    minimum_lease_months: 6,
    application_fee_display: 'structured_only',
    benefit_summary: '',
  },
  {
    slug: 'low_move_in',
    name: 'Low Move-In ($0 Deposit + $500 Off)',
    description: '$0 upfront security deposit plus $500 off the first full month of rent.',
    deposit_policy: {
      mode: 'zero_deposit',
      amount: 0,
      refundable: true,
      note: 'No upfront security deposit required on this placement.',
    },
    move_in_special_config: {
      type: 'first_month_discount_flat',
      amount: 500,
      label: "$500 off first month's rent",
    },
    screening_policy: {
      tier: 'low_move_in',
      credit_policy: 'flexible_score',
      minimum_credit_score: null,
      income_policy: 'flexible',
      minimum_income_multiplier: null,
      co_signers_accepted: true,
      guarantors_accepted: true,
      alternative_id_accepted: true,
      self_employed_income_accepted: true,
    },
    lease_term_options: ['12 months', '18 months'],
    minimum_lease_months: 12,
    application_fee_display: 'structured_only',
    benefit_summary: '',
  },
  {
    slug: 'all_inclusive_simple',
    name: 'Simplified Utility & Upkeep',
    description: 'Reduced $500 deposit with covered trash and routine lawn care where compatible with source facts.',
    deposit_policy: { mode: 'fixed_amount', amount: 500, refundable: true },
    move_in_special_config: null,
    screening_policy: {
      tier: 'flexible_credit',
      credit_policy: 'flexible_score',
      minimum_credit_score: null,
      income_policy: 'flexible',
      minimum_income_multiplier: null,
      co_signers_accepted: true,
      guarantors_accepted: true,
      alternative_id_accepted: true,
      self_employed_income_accepted: true,
    },
    lease_term_options: ['12 months', 'Month-to-month renewal option'],
    minimum_lease_months: 12,
    application_fee_display: 'structured_only',
    benefit_summary: '',
  },
];

export const WORD_COUNT_BANDS = [
  { id: 'sparse', min: 85, max: 125 },
  { id: 'balanced', min: 125, max: 165 },
  { id: 'rich', min: 165, max: 220 },
] as const;

export function selectWordCountBandForFactCount(factCount?: number | null): (typeof WORD_COUNT_BANDS)[number] {
  if (typeof factCount === 'number' && Number.isFinite(factCount)) {
    if (factCount <= 6) return WORD_COUNT_BANDS[0];
    if (factCount <= 10) return WORD_COUNT_BANDS[1];
    return WORD_COUNT_BANDS[2];
  }
  return WORD_COUNT_BANDS[1];
}

export const POLICY_REGISTRY = {
  version: POLICY_REGISTRY_VERSION,
  application_fee: STANDARD_APPLICATION_FEE,
  application_fee_waivable: false,
  application_fee_display_default: 'structured_only' as ApplicationFeeDisplay,
  max_financial_benefits: 1,
  max_flexibility_benefits: 1,
  eviction_policy_opt_in_only: true,
  default_client_cue: 'default' as BatchClientCue,
  final_output_format: 'link_and_category_counts_only',
  description_archetypes: DESCRIPTION_ARCHETYPES.map((a) => a.id),
  word_count_bands: WORD_COUNT_BANDS,
  holding_deposit_reference: '/holding-deposit-policy.html',
  renters_insurance_in_description: false,
  professional_application_cta_only: true,
  banned_cta_phrases: [
    'apply straight',
    'proceed straight to the online application',
    'go straight to the application',
    'whenever you are ready',
    "whenever you're ready",
    'whenever you can',
    'whenever they can',
    'apply whenever',
    'submit whenever',
    'reach out anytime',
  ],
  approved_cta_examples: [
    'For additional details or to submit a rental application online, please contact Choice Properties.',
    'Applications are accepted online through Choice Properties; contact our leasing team with any questions.',
    'To inquire about leasing details or submit an application, contact Choice Properties directly.',
  ],
} as const;

const VALID_DEPOSIT_MODES = new Set<DepositMode>([
  'one_month_rent', 'fixed_amount', 'half_month_rent', 'zero_deposit',
  'deposit_alternative', 'installment_split', 'risk_tier_range',
]);

const VALID_SPECIAL_TYPES = new Set<MoveInSpecialType>([
  'first_month_discount_flat', 'first_month_discount_pct', 'free_weeks',
  'waived_admin_fee', 'deposit_reduction', 'utility_credit', 'custom',
]);

const VALID_CREDIT_POLICIES = new Set<CreditPolicy>([
  'standard_score', 'flexible_score', 'no_minimum_score', 'no_credit_check', 'alternative_credit',
]);

const VALID_EVICTION_POLICIES = new Set<EvictionPolicy>([
  'none_recent_5yr', 'older_than_2yr', 'older_than_12mo', 'case_by_case', 'eviction_friendly',
]);

const VALID_BROKEN_LEASE_POLICIES = new Set<BrokenLeasePolicy>([
  'not_accepted', 'paid_or_payment_plan', 'older_than_2yr', 'case_by_case',
]);

const VALID_INCOME_POLICIES = new Set<IncomePolicy>([
  'standard_3x', 'standard_2_5x', 'reduced_2x', 'net_verified', 'flexible',
]);

const VALID_FEE_DISPLAY = new Set<ApplicationFeeDisplay>([
  'structured_only', 'hidden', 'coordinator_disclosed',
]);

export function sanitizeClientCue(raw: unknown): BatchClientCue {
  const rawVal = (raw && typeof raw === 'object' && 'client_cue' in (raw as Record<string, unknown>))
    ? (raw as Record<string, unknown>).client_cue
    : raw;
  const s = String(rawVal || '').trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (s === 'eviction' || s === 'eviction_friendly' || s === 'second_chance' || s === 'second_chance_eviction') {
    return 'eviction_friendly';
  }
  if (s === 'low_upfront' || s === 'low_move_in' || s === 'low_deposit' || s === 'zero_deposit') {
    return 'low_upfront';
  }
  if (s === 'simpler_upkeep' || s === 'all_inclusive_simple' || s === 'simple_upkeep' || s === 'budget_conscious' || s === 'voucher' || s === 'vouchers' || s === 'section_8' || s === 'section8' || s === 'housing_voucher' || s === 'subsidy') {
    return 'simpler_upkeep';
  }
  if (s === 'credit_building' || s === 'flexible_credit' || s === 'credit_flexible' || s === 'low_credit') {
    return 'credit_building';
  }
  if (s === 'pet_friendly' || s === 'pets') {
    return 'pet_friendly';
  }
  return 'default';
}

function toMoney(v: unknown, max = 200000): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100;
}

export function sanitizeDepositPolicy(raw: unknown): DepositPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const mode = String(o.mode || '').trim().toLowerCase() as DepositMode;
  if (!VALID_DEPOSIT_MODES.has(mode)) return null;
  const out: DepositPolicy = {
    mode,
    refundable: o.refundable !== false,
  };
  const amt = toMoney(o.amount, 200000);
  if (amt !== null) out.amount = amt;
  const minAmt = toMoney(o.min_amount, 200000);
  if (minAmt !== null) out.min_amount = minAmt;
  const maxAmt = toMoney(o.max_amount, 200000);
  if (maxAmt !== null) out.max_amount = maxAmt;
  if (o.installments != null) {
    const inst = Math.round(Number(o.installments));
    if (Number.isInteger(inst) && inst >= 1 && inst <= 6) out.installments = inst;
  }
  if (typeof o.note === 'string' && o.note.trim()) out.note = o.note.trim().slice(0, 240);
  return out;
}

export function sanitizeMoveInSpecialConfig(raw: unknown): MoveInSpecialConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const type = String(o.type || '').trim().toLowerCase() as MoveInSpecialType;
  if (!VALID_SPECIAL_TYPES.has(type)) return null;
  const label = typeof o.label === 'string' ? o.label.trim().slice(0, 180) : '';
  if (!label) return null;
  const out: MoveInSpecialConfig = { type, label };
  const amt = toMoney(o.amount, 50000);
  if (amt !== null) out.amount = amt;
  if (o.percent != null) {
    const pct = Number(o.percent);
    if (Number.isFinite(pct) && pct > 0 && pct <= 100) out.percent = Math.round(pct * 100) / 100;
  }
  if (o.weeks != null) {
    const w = Number(o.weeks);
    if (Number.isFinite(w) && w > 0 && w <= 12) out.weeks = Math.round(w * 10) / 10;
  }
  if (typeof o.conditions === 'string' && o.conditions.trim()) {
    out.conditions = o.conditions.trim().slice(0, 240);
  }
  return out;
}

export function sanitizeScreeningPolicy(raw: unknown): ScreeningPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: ScreeningPolicy = {};
  if (typeof o.tier === 'string' && o.tier.trim()) out.tier = o.tier.trim().slice(0, 60);
  if (typeof o.credit_policy === 'string' && VALID_CREDIT_POLICIES.has(o.credit_policy as CreditPolicy)) {
    out.credit_policy = o.credit_policy as CreditPolicy;
  }
  if (o.minimum_credit_score === null) {
    out.minimum_credit_score = null;
  } else if (o.minimum_credit_score != null && o.minimum_credit_score !== '') {
    const score = Math.round(Number(o.minimum_credit_score));
    if (Number.isInteger(score) && score >= 300 && score <= 850) out.minimum_credit_score = score;
  }
  if (typeof o.eviction_policy === 'string' && VALID_EVICTION_POLICIES.has(o.eviction_policy as EvictionPolicy)) {
    out.eviction_policy = o.eviction_policy as EvictionPolicy;
  }
  if (typeof o.broken_lease_policy === 'string' && VALID_BROKEN_LEASE_POLICIES.has(o.broken_lease_policy as BrokenLeasePolicy)) {
    out.broken_lease_policy = o.broken_lease_policy as BrokenLeasePolicy;
  }
  if (typeof o.income_policy === 'string' && VALID_INCOME_POLICIES.has(o.income_policy as IncomePolicy)) {
    out.income_policy = o.income_policy as IncomePolicy;
  }
  if (o.minimum_income_multiplier === null) {
    out.minimum_income_multiplier = null;
  } else if (o.minimum_income_multiplier != null && o.minimum_income_multiplier !== '') {
    const mult = Number(o.minimum_income_multiplier);
    if (Number.isFinite(mult) && mult > 0 && mult <= 10) {
      out.minimum_income_multiplier = Math.round(mult * 100) / 100;
    }
  }
  for (const bk of [
    'co_signers_accepted',
    'guarantors_accepted',
    'alternative_id_accepted',
    'self_employed_income_accepted',
  ] as const) {
    if (typeof o[bk] === 'boolean') out[bk] = o[bk] as boolean;
  }
  if (Array.isArray(o.supplemental_options)) {
    out.supplemental_options = o.supplemental_options
      .map((s) => String(s || '').trim().slice(0, 180))
      .filter(Boolean)
      .slice(0, 10);
  }
  if (Array.isArray(o.required_documents)) {
    out.required_documents = o.required_documents
      .map((s) => String(s || '').trim().slice(0, 140))
      .filter(Boolean)
      .slice(0, 20);
  }
  if (typeof o.background_check_note === 'string' && o.background_check_note.trim()) {
    out.background_check_note = o.background_check_note.trim().slice(0, 300);
  }
  if (typeof o.conditional_approval_note === 'string' && o.conditional_approval_note.trim()) {
    out.conditional_approval_note = o.conditional_approval_note.trim().slice(0, 320);
  }
  if (o.holding_deposit_window_hours != null && o.holding_deposit_window_hours !== '') {
    const hrs = Math.round(Number(o.holding_deposit_window_hours));
    if (Number.isInteger(hrs) && hrs >= 12 && hrs <= 168) out.holding_deposit_window_hours = hrs;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizeApplicationFeeDisplay(raw: unknown): ApplicationFeeDisplay {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'waived') return 'structured_only';
  return VALID_FEE_DISPLAY.has(s as ApplicationFeeDisplay) ? (s as ApplicationFeeDisplay) : 'structured_only';
}

export interface BatchRotationPropertyInput {
  id: string;
  admin_fee?: number | null;
  monthly_rent?: number | null;
  hoa_min_12mo?: boolean;
  source_no_evictions?: boolean;
  verified_fact_count?: number;
}

export interface BatchRotationAssignment {
  pipeline_id: string;
  preset_slug: string;
  client_cue: BatchClientCue;
  deposit_policy: DepositPolicy;
  move_in_special_config: MoveInSpecialConfig | null;
  screening_policy: ScreeningPolicy;
  lease_term_options: string[];
  minimum_lease_months: number;
  application_fee: number;
  application_fee_display: ApplicationFeeDisplay;
  benefit_summary: string;
  description_archetype: string;
  word_count_band: { id: string; min: number; max: number };
  source_conflict?: boolean;
  recommended_action?: 'ready' | 'confirm_authorization_or_swap';
  holding_deposit_note?: string | null;
}

export interface BatchPolicySnapshot {
  registry_version: string;
  client_cue: BatchClientCue;
  application_fee: number;
  application_fee_waivable: false;
  eviction_opted_in: boolean;
  assigned_at: string;
  assignments: BatchRotationAssignment[];
}

/**
 * Deterministic, balanced, non-suspicious batch rotation engine.
 * - Enforces non-waivable $50 application fee on every property.
 * - Omits eviction/broken-lease policies unless cue === 'eviction_friendly'.
 * - Only assigns waived_admin_fee when admin_fee > 0 on that property.
 * - Respects HOA 12-month lease minimums.
 * - Keeps $0 deposit sparse (max ~10-20% of batch) and caps at 1 financial + 1 flexibility benefit.
 * - Rotates all 6 description archetypes and 3 word-count bands cleanly.
 */
export function assignBatchRotation(
  items: BatchRotationPropertyInput[],
  rawCue?: unknown,
): BatchPolicySnapshot {
  const cue = sanitizeClientCue(rawCue);
  const evictionOptedIn = cue === 'eviction_friendly';

  const bySlug = (slug: string): ClientTermsPreset =>
    CLIENT_TERMS_PRESETS.find((p) => p.slug === slug) || CLIENT_TERMS_PRESETS[0];

  const basePreset = cue === 'eviction_friendly'
    ? bySlug('second_chance_eviction')
    : cue === 'simpler_upkeep'
      ? bySlug('all_inclusive_simple')
      : bySlug('flexible_credit');

  const assignments: BatchRotationAssignment[] = items.map((item, idx) => {
    const hasAdminFee = item.admin_fee != null && Number(item.admin_fee) > 0;
    const rent = Number(item.monthly_rent) > 0 ? Number(item.monthly_rent) : null;
    const slot = idx % 10;

    let depositPolicy: DepositPolicy;
    let moveInSpecial: MoveInSpecialConfig | null = null;
    let benefitSummary: string;
    let presetSlug = basePreset.slug;
    const isStandardDepositSlot = slot <= 5;
    const isReducedDepositSlot = slot === 6 || slot === 7;

    if (cue === 'eviction_friendly') {
      // Majority (60%) get standard 1x rent deposit; ~20% get $1,000 deposit ONLY; ~20% get move-in special ONLY (never stacked)
      if (isStandardDepositSlot) {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        benefitSummary = '';
      } else if (isReducedDepositSlot) {
        depositPolicy = rent && rent < 1200
          ? { mode: 'fixed_amount', amount: 500, refundable: true }
          : { mode: 'fixed_amount', amount: 1000, refundable: true };
        moveInSpecial = null;
        benefitSummary = '';
      } else {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        moveInSpecial = hasAdminFee
          ? { type: 'waived_admin_fee', label: 'Admin fee waived upon lease execution' }
          : { type: 'first_month_discount_flat', amount: 250, label: "$250 off first month's rent" };
        benefitSummary = '';
      }
    } else if (cue === 'low_upfront') {
      // Explicit low_upfront cue still strictly requested by operator
      if (slot <= 3) {
        presetSlug = 'low_move_in';
        depositPolicy = { mode: 'zero_deposit', amount: 0, refundable: true, note: 'No upfront security deposit required on this placement.' };
        moveInSpecial = null;
        benefitSummary = '$0 upfront refundable security deposit.';
      } else if (slot <= 6) {
        depositPolicy = { mode: 'fixed_amount', amount: 500, refundable: true };
        moveInSpecial = null;
        benefitSummary = 'Reduced $500 refundable deposit.';
      } else {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        moveInSpecial = { type: 'first_month_discount_flat', amount: 250, label: "$250 off first month's rent" };
        benefitSummary = "$250 off first month's rent.";
      }
    } else if (cue === 'simpler_upkeep') {
      if (isStandardDepositSlot) {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        benefitSummary = '';
      } else if (isReducedDepositSlot) {
        depositPolicy = rent && rent < 1200
          ? { mode: 'fixed_amount', amount: 500, refundable: true }
          : { mode: 'fixed_amount', amount: 1000, refundable: true };
        benefitSummary = '';
      } else {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        moveInSpecial = hasAdminFee
          ? { type: 'waived_admin_fee', label: 'Admin fee waived upon lease execution' }
          : { type: 'first_month_discount_flat', amount: 200, label: "$200 off first month's rent" };
        benefitSummary = '';
      }
    } else {
      // Default rotation: 60% standard 1x rent deposit (no special), 20% $1,000 deposit ONLY, 20% move-in special ONLY
      if (isStandardDepositSlot) {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        moveInSpecial = null;
        benefitSummary = '';
      } else if (isReducedDepositSlot) {
        depositPolicy = rent && rent < 1200
          ? { mode: 'fixed_amount', amount: 500, refundable: true }
          : { mode: 'fixed_amount', amount: 1000, refundable: true };
        moveInSpecial = null;
        benefitSummary = '';
      } else {
        depositPolicy = { mode: 'one_month_rent', ...(rent ? { amount: rent } : {}), refundable: true };
        moveInSpecial = hasAdminFee
          ? { type: 'waived_admin_fee', label: 'Admin fee waived upon lease execution' }
          : { type: 'first_month_discount_flat', amount: 250, label: "$250 off first month's rent" };
        benefitSummary = '';
      }
    }

    const screeningPolicy: ScreeningPolicy = { ...basePreset.screening_policy };
    if (!evictionOptedIn) {
      delete screeningPolicy.eviction_policy;
      delete screeningPolicy.broken_lease_policy;
      delete screeningPolicy.conditional_approval_note;
      delete screeningPolicy.holding_deposit_window_hours;
    }

    const sourceConflict = evictionOptedIn && item.source_no_evictions === true;

    // On opted-in second-chance batches without conflict, mention in description on ~50-60% of listings only
    const mentionSecondChance = evictionOptedIn && !sourceConflict && [0, 2, 4, 7, 9].includes(slot);
    const secondChanceLine = mentionSecondChance
      ? NEUTRAL_SECOND_CHANCE_LINES[idx % NEUTRAL_SECOND_CHANCE_LINES.length]
      : null;
    const voicePersona = WRITER_VOICE_PERSONAS[idx % WRITER_VOICE_PERSONAS.length];

    const minLeaseMonths = item.hoa_min_12mo
      ? Math.max(12, basePreset.minimum_lease_months ?? 12)
      : (basePreset.minimum_lease_months ?? 12);
    const leaseTermOptions = item.hoa_min_12mo
      ? ['12 months', 'Flexible renewal options']
      : [...basePreset.lease_term_options];

    const arch = DESCRIPTION_ARCHETYPES[idx % DESCRIPTION_ARCHETYPES.length];
    const band = typeof item.verified_fact_count === 'number'
      ? selectWordCountBandForFactCount(item.verified_fact_count)
      : WORD_COUNT_BANDS[idx % WORD_COUNT_BANDS.length];

    return {
      pipeline_id: item.id,
      preset_slug: presetSlug,
      client_cue: cue,
      deposit_policy: depositPolicy,
      move_in_special_config: moveInSpecial,
      screening_policy: screeningPolicy,
      lease_term_options: leaseTermOptions,
      minimum_lease_months: minLeaseMonths,
      application_fee: STANDARD_APPLICATION_FEE,
      application_fee_display: 'structured_only',
      benefit_summary: '',
      description_archetype: arch.id,
      word_count_band: { id: band.id, min: band.min, max: band.max },
      writer_persona: voicePersona,
      second_chance_mention_in_description: mentionSecondChance,
      second_chance_line: secondChanceLine,
      second_chance_placement: mentionSecondChance ? voicePersona.sc_placement : null,
      source_conflict: sourceConflict,
      recommended_action: sourceConflict ? 'confirm_authorization_or_swap' : 'ready',
      holding_deposit_note: null,
    };
  });

  return {
    registry_version: POLICY_REGISTRY_VERSION,
    client_cue: cue,
    application_fee: STANDARD_APPLICATION_FEE,
    application_fee_waivable: false,
    eviction_opted_in: evictionOptedIn,
    assigned_at: new Date().toISOString(),
    assignments,
  };
}

export function computeEffectiveDeposit(
  monthlyRent: number | null,
  policy: DepositPolicy | null | undefined,
  explicitDeposit: number | null | undefined,
): number | null {
  if (policy) {
    if (policy.mode === 'zero_deposit' || policy.mode === 'deposit_alternative') return 0;
    if (policy.mode === 'fixed_amount' && policy.amount != null && policy.amount >= 0) {
      return Math.round(policy.amount * 100) / 100;
    }
    if (policy.mode === 'half_month_rent' && monthlyRent && monthlyRent > 0) {
      return Math.round(monthlyRent * 0.5);
    }
    if (policy.mode === 'one_month_rent' && monthlyRent && monthlyRent > 0) {
      return monthlyRent;
    }
    if (policy.mode === 'installment_split' && policy.amount != null && policy.amount >= 0) {
      return Math.round(policy.amount * 100) / 100;
    }
  }
  if (explicitDeposit !== null && explicitDeposit !== undefined && Number.isFinite(Number(explicitDeposit)) && Number(explicitDeposit) >= 0) {
    return Number(explicitDeposit);
  }
  return monthlyRent && monthlyRent > 0 ? monthlyRent : null;
}

export function computeMoveInCredit(
  monthlyRent: number,
  adminFee: number,
  special: MoveInSpecialConfig | null | undefined,
): number {
  if (!special) return 0;
  if (special.type === 'first_month_discount_flat' && special.amount && special.amount > 0) {
    return Math.min(monthlyRent, special.amount);
  }
  if (special.type === 'first_month_discount_pct' && special.percent && special.percent > 0 && monthlyRent > 0) {
    return Math.round((monthlyRent * (special.percent / 100)) * 100) / 100;
  }
  if (special.type === 'free_weeks' && special.weeks && special.weeks > 0 && monthlyRent > 0) {
    return Math.round(((monthlyRent * 12) / 52) * special.weeks * 100) / 100;
  }
  if (special.type === 'waived_admin_fee' && adminFee > 0) {
    return adminFee;
  }
  if (special.type === 'utility_credit' && special.amount && special.amount > 0) {
    return special.amount;
  }
  return 0;
}

/**
 * Tier 2: Extracts explicit commercial facts from original source description/payload
 * so dynamic batch overrides never accidentally contradict the real listing.
 */
export function extractSourceCommercialFacts(record: Record<string, unknown>): SourceCommercialFacts {
  const desc = String(record.original_description ?? record.description ?? '');
  const raw = (record.source_raw_payload && typeof record.source_raw_payload === 'object')
    ? (record.source_raw_payload as Record<string, unknown>)
    : {};
  const rf = (raw.resoFacts && typeof raw.resoFacts === 'object')
    ? (raw.resoFacts as Record<string, unknown>)
    : {};
  const combined = `${desc}\n${JSON.stringify(rf.appliances || [])}\n${JSON.stringify(rf.laundryFeatures || [])}\n${JSON.stringify(rf.waterSource || '')}\n${JSON.stringify(rf.sewer || '')}`;

  const utilPatterns: Array<[string, RegExp]> = [
    ['electric', /\belectric(?:ity)?\b/i],
    ['gas', /\b(?:natural\s+)?gas\b/i],
    ['water', /\bwater\b/i],
    ['sewer', /\bsewer\b/i],
    ['trash', /\b(?:trash|garbage|refuse)\b/i],
    ['internet', /\b(?:internet|wi-?fi)\b/i],
    ['lawn_care', /\b(?:lawn(?:\s+care)?|mowing|yard\s+(?:care|maintenance))\b/i],
    ['snow_removal', /\bsnow(?:\s+removal)?\b/i],
    ['pest_control', /\bpest\s+control\b/i],
  ];

  const tenantPays = new Set<string>();
  const landlordPays = new Set<string>();
  const notes: string[] = [];

  const sentences = desc.split(/(?<=[.!?\n])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (const s of sentences) {
    const isTenantPay = /\b(?:tenant|renter|resident)(?:s)?\s+(?:pays?|is\s+responsible|are\s+responsible|covers?|handles?|maintains?)\b/i.test(s);
    const isLandlordPay = /\b(?:included(?:\s+in\s+rent)?|owner\s+(?:pays?|covers?|handles?)|landlord\s+(?:pays?|covers?|handles?)|hoa\s+(?:covers?|includes?))\b/i.test(s);
    if (isTenantPay) {
      for (const [k, re] of utilPatterns) if (re.test(s)) tenantPays.add(k);
      notes.push(s.slice(0, 200));
    }
    if (isLandlordPay) {
      for (const [k, re] of utilPatterns) if (re.test(s)) landlordPays.add(k);
      notes.push(s.slice(0, 200));
    }
  }

  const depMatch = desc.match(/security\s+deposit(?:\s+(?:is|of|:))?\s*\$\s?([\d,]+(?:\.\d{2})?)/i);
  const depAmt = depMatch ? Number(depMatch[1].replace(/,/g, '')) : null;
  const hoaFeeRaw = Number(record.hoa_fee);

  return {
    extracted_at: new Date().toISOString(),
    tenant_pays_utilities: Array.from(tenantPays),
    landlord_pays_utilities: Array.from(landlordPays),
    mentions_gas: /\b(?:natural\s+)?gas\b|\bgas\s+(?:stove|range|furnace|heat|water\s+heater|fireplace)\b/i.test(combined),
    mentions_septic: /\bseptic\b/i.test(combined),
    mentions_well_water: /\bwell\s+water\b|\bprivate\s+well\b/i.test(combined),
    mentions_propane_or_oil: /\b(?:propane|heating\s+oil|oil\s+heat)\b/i.test(combined),
    mentions_hoa: /\b(?:hoa|homeowners?\s+association)\b/i.test(combined) || (Number.isFinite(hoaFeeRaw) && hoaFeeRaw > 0),
    source_hoa_fee: Number.isFinite(hoaFeeRaw) && hoaFeeRaw > 0 ? hoaFeeRaw : null,
    washer_dryer_hookups_only: /\b(?:washer\s*\/?\s*dryer|w\s*\/?\s*d|laundry)\s+hook[- ]?ups?(?:\s+only)?\b/i.test(combined)
      && !/\b(?:washer\s+(?:and|&)\s+dryer\s+included|in[- ]unit\s+washer\s+(?:and|&)\s+dryer)\b/i.test(combined),
    washer_dryer_included: /\b(?:washer\s+(?:and|&)\s+dryer\s+included|includes?\s+washer\s+(?:and|&)\s+dryer|in[- ]unit\s+washer\s+(?:and|&)\s+dryer)\b/i.test(combined),
    mentions_pool: /\b(?:swimming\s+pool|in[- ]?ground\s+pool|community\s+pool)\b/i.test(combined),
    mentions_valet_trash: /\bvalet\s+trash\b/i.test(combined),
    mentions_min_12mo_hoa_lease: /\bhoa\b.*\b(?:12[- ]?month|one[- ]?year|annual)\s+minimum\b/i.test(desc),
    mentions_deposit_amount: depAmt && Number.isFinite(depAmt) ? depAmt : null,
    mentions_no_evictions: /\bno\s+(?:prior\s+|recent\s+)?evictions?\b|\bno\s+broken\s+leases?\b|\bevictions?\s+(?:history\s+)?not\s+accepted\b/i.test(desc),
    mentions_all_utilities_included: /\ball\s+utilities?\s+included\b/i.test(desc),
    source_notes: Array.from(new Set(notes)).slice(0, 12),
  };
}

/**
 * Checks dynamic batch/property terms against Tier 2 source commercial facts
 * so overrides never silently contradict the real listing.
 */
export function checkTermsConflicts(input: {
  sourceFacts: SourceCommercialFacts | null | undefined;
  utilityMatrix?: Record<string, { responsibility?: string; billing_method?: string; monthly_amount?: number | null }> | null;
  depositPolicy?: DepositPolicy | null;
  screeningPolicy?: ScreeningPolicy | null;
  minimumLeaseMonths?: number | null;
  moveInSpecial?: MoveInSpecialConfig | null;
  hasExplicitDeposit?: number | null;
  applicationFee?: number | null;
  applicationFeeDisplay?: string | null;
  clientCue?: BatchClientCue | string | null;
  laundryType?: string | null;
}): TermsConflict[] {
  const conflicts: TermsConflict[] = [];
  const sf = input.sourceFacts;
  const mx = input.utilityMatrix || {};
  const cue = sanitizeClientCue(input.clientCue);

  // Non-waivable $50 application fee rule
  if (
    String(input.applicationFeeDisplay || '').trim().toLowerCase() === 'waived' ||
    (input.applicationFee != null && Number(input.applicationFee) !== STANDARD_APPLICATION_FEE)
  ) {
    conflicts.push({
      code: 'application_fee_must_be_50',
      severity: 'block',
      field: 'application_fee',
      message: `Application fee must be $${STANDARD_APPLICATION_FEE} per applicant and can never be waived on any property.`,
    });
  }

  // Laundry value guard (never allow arbitrary forced labels)
  if (input.laundryType != null && String(input.laundryType).trim() !== '' && !VALID_LAUNDRY_TYPES.has(String(input.laundryType).trim())) {
    conflicts.push({
      code: 'invalid_laundry_type',
      severity: 'block',
      field: 'laundry_type',
      message: `Invalid laundry_type "${String(input.laundryType)}". Use only "In Unit", "Hookups", "On-Site Laundry", or leave null when unverified.`,
    });
  }

  // Eviction / broken-lease opt-in guard
  if (cue !== 'eviction_friendly' && (input.screeningPolicy?.eviction_policy || input.screeningPolicy?.broken_lease_policy)) {
    conflicts.push({
      code: 'eviction_policy_not_opted_in',
      severity: 'block',
      field: 'screening_policy.eviction_policy',
      message: 'Eviction and broken-lease policies must stay omitted unless this batch explicitly uses client_cue: "eviction_friendly".',
    });
  }

  if (sf) {
    for (const key of sf.tenant_pays_utilities) {
      const entry = mx[key];
      if (entry && entry.responsibility === 'landlord') {
        conflicts.push({
          code: `utility_override_contradicts_source:${key}`,
          severity: 'warn',
          field: `utility_matrix.${key}`,
          message: `Source listing indicates tenant pays "${key}", but batch marks it landlord-covered. Confirm intentional batch override.`,
        });
      }
    }
    if (mx.gas && mx.gas.responsibility !== 'n/a' && mx.gas.billing_method !== 'not_applicable' && !sf.mentions_gas) {
      conflicts.push({
        code: 'gas_unconfirmed_on_listing',
        severity: 'warn',
        field: 'utility_matrix.gas',
        message: 'Gas is not mentioned in the source listing. Mark as "not_applicable" or "confirm_in_lease" unless confirmed.',
      });
    }
    if (mx.septic_service && mx.septic_service.responsibility !== 'n/a' && !sf.mentions_septic) {
      conflicts.push({
        code: 'septic_unconfirmed_on_listing',
        severity: 'warn',
        field: 'utility_matrix.septic_service',
        message: 'Septic system is not mentioned in the source listing. Avoid inventing septic rules.',
      });
    }
    if (sf.mentions_min_12mo_hoa_lease && input.minimumLeaseMonths != null && input.minimumLeaseMonths < 12) {
      conflicts.push({
        code: 'hoa_lease_minimum_conflict',
        severity: 'block',
        field: 'minimum_lease_months',
        message: `Source HOA notes a 12-month minimum lease, conflicting with ${input.minimumLeaseMonths}-month minimum.`,
      });
    }
    if (sf.mentions_no_evictions && (input.screeningPolicy?.eviction_policy === 'eviction_friendly' || input.screeningPolicy?.eviction_policy === 'case_by_case')) {
      conflicts.push({
        code: 'eviction_source_conflict_review_required',
        severity: 'block',
        field: 'screening_policy.eviction_policy',
        message: 'Original Zillow listing states no evictions or broken leases. Do NOT disguise or rephrase around this rule — confirm an authorized exception or swap this property out of the second-chance batch.',
      });
    }
  }

  // Strict mutual exclusion: never stack a reduced security deposit with a move-in special
  const hasReducedDeposit =
    input.depositPolicy?.mode === 'zero_deposit' ||
    input.depositPolicy?.mode === 'fixed_amount' ||
    input.depositPolicy?.mode === 'half_month_rent' ||
    input.depositPolicy?.mode === 'installment_split' ||
    input.hasExplicitDeposit === 0;
  if (hasReducedDeposit && input.moveInSpecial != null) {
    conflicts.push({
      code: 'cannot_stack_deposit_benefit_and_move_in_special',
      severity: 'block',
      field: 'move_in_special_config',
      message: 'This property already has a reduced/custom security deposit. Keep deposit benefits and move-in specials separate — never stack both on the same home.',
    });
  }

  // Anti-scam credibility check: hard block if 3+ major incentives stack on one property
  let majorPerks = 0;
  if (input.depositPolicy?.mode === 'zero_deposit' || input.hasExplicitDeposit === 0) majorPerks++;
  if (input.moveInSpecial?.type === 'first_month_discount_flat' || input.moveInSpecial?.type === 'first_month_discount_pct' || input.moveInSpecial?.type === 'free_weeks') majorPerks++;
  if (input.screeningPolicy?.credit_policy === 'no_credit_check') majorPerks++;
  const landlordUtilities = Object.entries(mx).filter(([k, v]) => v?.responsibility === 'landlord' && ['electric', 'gas', 'water', 'sewer'].includes(k)).length;
  if (landlordUtilities >= 4) majorPerks++;

  if (majorPerks >= 3) {
    conflicts.push({
      code: 'too_many_stacked_incentives',
      severity: 'block',
      field: 'benefit_summary',
      message: `${majorPerks} major incentives are stacked on this single listing. Keep it to 1 primary financial incentive + 1 flexibility benefit so it stays realistic.`,
    });
  }

  return conflicts;
}

function wordShingles(text: string, n = 4): Set<string> {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1);
  const out = new Set<string>();
  if (words.length < n) {
    if (words.length > 0) out.add(words.join(' '));
    return out;
  }
  for (let i = 0; i <= words.length - n; i++) {
    out.add(words.slice(i, i + n).join(' '));
  }
  return out;
}

function jaccardPct(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return Math.round((inter / (a.size + b.size - inter)) * 100);
}

const LEAK_PATTERNS: Array<[string, RegExp]> = [
  ['phone_number', /(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/i],
  ['email_address', /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/i],
  ['external_url_or_portal', /https?:\/\/\S+|\b(?:zillow|realtor\.com|apartments\.com|turbotenant|rentspree|appfolio|redfin|trulia|hotpads|craigslist)\b/i],
  ['mls_or_broker_tag', /\bMLS\s*#?\s*\d+|\blisted\s+by\b|\bcourtesy\s+of\b/i],
  ['private_placement_label', /\bprivate\s+placement\b/i],
  ['payment_scam_keyword', /\b(?:cash\s*app|zelle|venmo|western\s+union|wire\s+transfer)\b/i],
];

/**
 * Hard pre-publish quality gate for manually AI-written descriptions.
 * Enforces:
 *   - Unique wording (not copy-pasted from source or cloned across batch peers)
 *   - Zero contact/portal/MLS/"private placement" leaks
 *   - Zero application fee mentions in the prose ($50 / $59)
 *   - Zero renters insurance / liability insurance mentions in the prose
 *   - Professional application CTA only (no "apply straight", "whenever you can/ready", etc.)
 *   - Zero direct contradictions with deposit, W/D hookups, or eviction policy
 */
export function validateManualDescription(input: {
  description: string;
  originalDescription?: string | null;
  peerDescriptions?: string[];
  effectiveDeposit?: number | null;
  screeningPolicy?: ScreeningPolicy | null;
  sourceFacts?: SourceCommercialFacts | null;
  applicationFeeDisplay?: ApplicationFeeDisplay;
  clientCue?: BatchClientCue | string | null;
}): ManualDescriptionValidationResult {
  const text = String(input.description || '').trim();
  const blockers: string[] = [];
  const warnings: string[] = [];
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  const paragraphs = text ? text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean) : [];

  if (text.length < 120) blockers.push('description_too_short: Write a complete, natural listing description (at least 120 characters).');
  if (words.length < 25) blockers.push('description_too_few_words: Include authentic interior, exterior, and location details.');

  for (const [key, re] of LEAK_PATTERNS) {
    if (re.test(text)) blockers.push(`leaked_forbidden_content:${key}`);
  }

  // Allow Choice's exact approved closing line; block all other application fee wording or waived/free claims
  const textWithoutApprovedFooter = text.replace(
    /Application\s+Fee:\s*\$50\.\s*Submit\s+your\s+rental\s+application\s+today\s+at\s+Choice\s+Properties\.?/gi,
    '',
  );
  if (
    /\$\s*(?:50|59)\b[^.]{0,25}\b(?:application|app)\s+fee\b|\bapplication\s+fee\s*:\s*\$?\d+/i.test(textWithoutApprovedFooter) ||
    /\b(?:waived|free|no|zero|complimentary|\$0)\s+(?:application|app)\s+fee\b|\b(?:application|app)\s+fee\s+(?:is\s+)?waived\b/i.test(textWithoutApprovedFooter)
  ) {
    blockers.push('application_fee_in_description: Remove application fee wording from the description; the standard $50/applicant fee displays cleanly in structured UI only and is never waived.');
  }

  // Never put "conditional approval" wording inside descriptions (belongs strictly in structured Requirements UI)
  if (/\bconditional\s+approval\b/i.test(text)) {
    blockers.push('conditional_approval_in_description: Keep conditional approval notices out of descriptions; they display cleanly in the structured Requirements card on opted-in batches.');
  }

  // Never make false approval guarantees
  if (/\b(?:guaranteed\s+approval|100%\s+approved|everyone\s+(?:is\s+)?approved|instant\s+approval)\b/i.test(text)) {
    blockers.push('guaranteed_approval_claim: Avoid claiming guaranteed approval; describe individualized flexible review honestly.');
  }

  // Never mention renters insurance (or tenant/liability insurance) inside description prose
  if (/\b(?:renter'?s?|tenant|resident|personal\s+liability|liability)\s+insurance\b|\bproof\s+of\s+(?:renter'?s?\s+)?insurance\b/i.test(text)) {
    blockers.push('renters_insurance_in_description: Remove all renters insurance wording from the listing description; insurance requirements are handled separately during leasing/move-in.');
  }

  // Strict rule: zero Section 8 / housing voucher / subsidy wording inside descriptions
  if (/\b(?:section\s*8|housing\s+(?:choice\s+)?vouchers?|vouchers?|subsidized\s+housing|housing\s+authority|hcv|hud[- ]?vash)\b/i.test(text)) {
    blockers.push('voucher_wording_in_description: Remove all voucher, Section 8, and subsidy wording from the listing description.');
  }

  // Strict rule: never include intimidating credit score cutoffs, income multipliers, background warnings, or "must have" rules in prose
  if (/\b(?:minimum\s+credit(?:\s+score)?(?:\s+of)?\s*\d{3}|\d{3}\+?\s*(?:fico|credit\s+score)|(?:3|2\.5)x\s+(?:the\s+)?(?:monthly\s+)?(?:rent|income)|make\s+3\s*times|clean\s+(?:background|rental\s+history)|no\s+(?:felonies|evictions?\s+or\s+felonies)|criminal\s+(?:background|history)|background\s+(?:check|screening)\s+(?:required|must)|non[- ]?refundable\s+(?:holding|admin|processing|move[- ]in)\s+fee|zero\s+tolerance|applicants?\s+must\s+have|income\s+must\s+be)\b/i.test(text)) {
    blockers.push('scary_requirements_in_description: Remove intimidating screening thresholds, score/income cutoffs, background warnings, or "applicants must" rules from the description.');
  }

  // Enforce professional application CTAs — block casual "apply straight" / "whenever you can/ready" phrasing
  if (
    /\b(?:apply|proceed|go|head|jump)\s+straight\s+(?:to\s+)?(?:the\s+)?(?:online\s+)?(?:application|applying)\b/i.test(text) ||
    /\bwhenever\s+(?:you\s+can|they\s+can|you(?:'re|\s+are)\s+ready|they(?:'re|\s+are)\s+ready|ready)\b/i.test(text) ||
    /\b(?:apply|submit(?:\s+(?:your|an)\s+application)?)\s+whenever\b/i.test(text)
  ) {
    blockers.push('unprofessional_application_cta: Avoid casual CTAs like "apply straight", "proceed straight to the online application", or "whenever you can/are ready". Use professional phrasing (e.g., "For leasing inquiries or to submit a rental application online, please contact Choice Properties.").');
  } else if (/\breach\s+out\s+anytime\b/i.test(text)) {
    warnings.push('casual_reach_out_anytime: Prefer professional leasing phrasing (e.g., "Please contact Choice Properties with any leasing questions.") instead of "reach out anytime".');
  }

  // Keep descriptions natural and boundary-free: zero meta disclaimers, FEMA jargon, or rule/lease legalese
  if (/\b(?:unconfirmed|not\s+pre[- ]?listed|leaves?\s+[^.]{0,50}\bunconfirmed|confirm\s+during\s+(?:your\s+)?(?:showing|tour|walkthrough)|verify\s+(?:during|at)\s+(?:your\s+)?(?:showing|tour|walkthrough))\b/i.test(text)) {
    blockers.push('meta_disclaimer_in_description: Omit robotic meta disclaimers ("unconfirmed", "not pre-listed", "confirm during walkthrough"). Focus naturally on verified facts that are present.');
  }
  if (/\b(?:fema|flood\s+zone|zone\s+x)\b/i.test(text)) {
    blockers.push('technical_jargon_in_description: Remove FEMA/flood-zone jargon from description prose.');
  }
  if (/\b(?:setting\s*&\s*architecture\s*:|tenant\s+(?:is\s+)?responsible|tenants?\s+must\b|residents?\s+must\b|strictly\s+enforced|strictly\s+prohibited|minimum\s+(?:of\s+)?(?:12|one|1)[- ]?(?:month|year)\s+lease|twelve[- ]month\s+minimum\s+lease|flexible\s+renewal\s+options)\b/i.test(text)) {
    blockers.push('rules_or_boundary_prose_in_description: Keep scolding rules, lease-minimum legalese, and fixed section headers out of descriptions; display lease terms and utility obligations cleanly in structured UI.');
  }

  // Security deposit belongs strictly in its structured tag/cost breakdown — never inside descriptions
  if (
    /\b(?:security\s+)?deposit\s*(?:is|of|:)?\s*\$?\d[\d,]*/i.test(text) ||
    /\$\s*\d[\d,]*(?:\s+refundable)?\s+(?:security\s+)?deposit\b/i.test(text) ||
    /\b(?:one|1)[- ]month(?:'s|s)?\s+(?:rent\s+)?(?:security\s+)?deposit\b|\bsplit\s+(?:refundable\s+)?deposit\b|\bzero[- ]deposit\b/i.test(text)
  ) {
    blockers.push('deposit_in_description: Remove security deposit amounts or deposit terms from the description prose; security deposit displays cleanly in its own dedicated tag outside the description.');
  }

  // Screening / eviction / second-chance wording stays OUT of descriptions on default batches;
  // on explicitly opted-in eviction_friendly batches, keep it neutral, short, and condition-free.
  const isEvictionOptIn = sanitizeClientCue(input.clientCue) === 'eviction_friendly';
  if (!isEvictionOptIn && /\b(?:eviction(?:s|[- ]friendly)?|second[- ]chance|broken\s+leases?)\b/i.test(text)) {
    blockers.push('eviction_or_second_chance_in_description: Keep eviction/second-chance wording out of descriptions unless this batch explicitly uses client_cue: "eviction_friendly".');
  }
  if (isEvictionOptIn && /\b(?:eviction(?:s|[- ]friendly)?|second[- ]chance|broken\s+leases?)\b/i.test(text)) {
    if (/\b(?:second[- ]chance\s+friendly|eviction[- ]friendly|welcome\s+to\s+apply|we\s+welcome|happy\s+to\s+(?:consider|review)|open\s+to\s+second[- ]chance)\b/i.test(text)) {
      warnings.push('second_chance_tone_should_be_neutral: Keep second-chance wording flat and matter-of-fact (e.g., "Prior evictions accepted." or "Evictions and broken leases accepted.").');
    }
    if (/\b(?:evictions?|broken\s+leases?|second[- ]chance)[^.?!\n]{0,80}\b(?:with\s+verified|with\s+steady|alongside\s+(?:verified|steady|current)\s+income|current\s+income\s+(?:proof|stability|verification)|case[- ]by[- ]case|subject\s+to\s+(?:income|review)|upon\s+(?:income|verification))\b/i.test(text)) {
      blockers.push('second_chance_has_extra_condition: Do not attach income/review qualifiers after the second-chance statement; keep it short and straight (e.g., "Prior evictions accepted.").');
    }
  }

  // Contradiction checks
  if (input.sourceFacts?.washer_dryer_hookups_only && /\bwasher\s+(?:and|&)\s+dryer\s+included\b/i.test(text)) {
    blockers.push('appliance_contradiction: Source notes washer/dryer hookups only, not included machines.');
  }
  if (
    (input.screeningPolicy?.eviction_policy === 'eviction_friendly' || input.screeningPolicy?.eviction_policy === 'case_by_case') &&
    /\bno\s+(?:prior\s+|recent\s+)?evictions?\b|\bno\s+broken\s+leases?\b/i.test(text)
  ) {
    blockers.push('screening_contradiction: Screening policy is flexible/eviction-friendly, so description must not state "no evictions".');
  }
  if (/\ball\s+utilities?\s+included\b/i.test(text) && !input.sourceFacts?.mentions_all_utilities_included) {
    warnings.push('verify_all_utilities_claim: Confirm every major utility (electric, gas if present, water, sewer, trash) is genuinely covered.');
  }

  const candShingles = wordShingles(text, 4);
  const srcSim = input.originalDescription ? jaccardPct(candShingles, wordShingles(input.originalDescription, 4)) : 0;
  if (srcSim >= 70) {
    blockers.push(`too_close_to_original:${srcSim}%_overlap — Rewrite uniquely in fresh natural prose while preserving real facts.`);
  } else if (srcSim >= 45) {
    warnings.push(`moderate_source_overlap:${srcSim}%`);
  }

  let maxPeerSim = 0;
  for (const peer of input.peerDescriptions || []) {
    if (!peer || peer.trim() === text) continue;
    const sim = jaccardPct(candShingles, wordShingles(peer, 4));
    if (sim > maxPeerSim) maxPeerSim = sim;
  }
  if (maxPeerSim >= 35) {
    warnings.push(`template_similarity_with_batch_peer:${maxPeerSim}%_overlap — Consider varying phrasing across properties in the same batch.`);
  } else if (maxPeerSim >= 20) {
    warnings.push(`moderate_peer_overlap:${maxPeerSim}%`);
  }

  const openerWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
  const closerWords = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean).slice(-5).join(' ');
  const openingPhrase = openerWords(text);
  const closingPhrase = closerWords(text);

  if (/^(welcome to|step inside|discover (?:your|this)|nestled in|don t miss|dont miss)/i.test(text)) {
    warnings.push(`generic_opening_phrase: Avoid formulaic opener ("${openingPhrase}"). Lead with a real, property-specific detail.`);
  }

  let duplicateOpener = false;
  let duplicateCloser = false;
  let sameParagraphCountPeers = 0;
  for (const peer of input.peerDescriptions || []) {
    if (!peer || peer.trim() === text) continue;
    if (openingPhrase && openerWords(peer) === openingPhrase) duplicateOpener = true;
    if (closingPhrase && closingPhrase.split(' ').length >= 4 && closerWords(peer) === closingPhrase) duplicateCloser = true;
    const peerParas = peer.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).length;
    if (peerParas === paragraphs.length) sameParagraphCountPeers++;
  }
  if (duplicateOpener) {
    blockers.push(`duplicate_opening_phrase:"${openingPhrase}" — Another property in this batch starts with the same 3 words. Vary the lead hook so every listing feels distinct.`);
  }
  if (duplicateCloser) {
    warnings.push('duplicate_closing_phrase: Ending closely mirrors another listing in this batch. Vary your closing line.');
  }
  if ((input.peerDescriptions || []).length >= 2 && sameParagraphCountPeers >= 2) {
    warnings.push(`uniform_paragraph_skeleton: ${sameParagraphCountPeers + 1} properties share the same ${paragraphs.length}-paragraph shape. Rotate writing archetypes across the batch.`);
  }

  const CLICHE_PHRASES: Array<[string, RegExp]> = [
    ['nestled', /\bnestled\b/i],
    ['tapestry', /\btapestry\b/i],
    ['symphony', /\bsymphony\b/i],
    ['boasts', /\bboasts\b/i],
    ['oasis', /\boasis\b/i],
    ['modern convenience', /\bmodern convenience\b/i],
    ['thoughtfully designed', /\bthoughtfully designed\b/i],
    ['effortless living', /\beffortless living\b/i],
    ['generous natural light', /\bgenerous natural light\b/i],
    ['move-in ready gem', /\bmove[- ]in ready gem\b/i],
    ['step into luxury', /\bstep into luxury\b/i],
    ['must-see', /\bmust[- ]see\b/i],
    ["won't last long", /\bwon'?t last long\b/i],
    ['culinary haven', /\bculinary haven\b/i],
    ['sun-drenched sanctuary', /\bsun[- ]drenched sanctuary\b/i],
    ['anchored by', /\banchored\s+by\b/i],
    ['outfitted with', /\boutfitted\s+with\b/i],
    ['complemented by', /\bcomplemented\s+by\b/i],
    ['paired with', /\bpaired\s+with\b/i],
    ['seamless flow', /\bseamless\s+flow\b/i],
    ['keeps everyday errands straightforward', /\bkeeps\s+everyday\s+errands\b/i],
  ];
  const repeatedClichePhrases: string[] = [];
  for (const [label, re] of CLICHE_PHRASES) {
    if (!re.test(text)) continue;
    const peerHits = (input.peerDescriptions || []).filter((p) => p && p.trim() !== text && re.test(p)).length;
    if (peerHits > 0) {
      repeatedClichePhrases.push(label);
      warnings.push(`repeated_batch_phrase:"${label}" — Already used on ${peerHits} other listing(s) in this batch.`);
    } else if (['nestled', 'tapestry', 'symphony', 'boasts', 'oasis', 'step into luxury', 'must-see', "won't last long", 'culinary haven', 'sun-drenched sanctuary', 'anchored by', 'outfitted with', 'complemented by', 'paired with', 'seamless flow', 'keeps everyday errands straightforward'].includes(label)) {
      blockers.push(`cliche_wording_detected:${label} — Replace AI cliché with plain, natural property language.`);
    }
  }

  // Fact-parity check: warn when standout physical features in original_description vanish from rewrite
  const FEATURE_PARITY: Array<[string, RegExp]> = [
    ['fireplace', /\bfireplace\b/i],
    ['fenced yard', /\bfenced(?:\s+in)?\s+(?:back)?yard\b|\bprivacy\s+fence\b/i],
    ['finished basement', /\bfinished\s+basement\b/i],
    ['covered patio/porch', /\bcovered\s+(?:patio|porch|deck)\b/i],
    ['pool', /\b(?:swimming|in[- ]?ground|community)\s+pool\b/i],
    ['granite/quartz counters', /\b(?:granite|quartz)\s+(?:counter|island)/i],
    ['stainless appliances', /\bstainless(?:\s+steel)?\s+appliances?\b/i],
    ['garage', /\b(?:\d+[- ]?car\s+|attached\s+|detached\s+)?garage\b/i],
  ];
  const origText = String(input.originalDescription || '');
  const droppedKeyFeatures: string[] = [];
  if (origText.length >= 60) {
    for (const [featLabel, re] of FEATURE_PARITY) {
      if (re.test(origText) && !re.test(text)) droppedKeyFeatures.push(featLabel);
    }
    if (droppedKeyFeatures.length > 0) {
      warnings.push(`dropped_key_features: Consider keeping authentic feature(s) from original listing: ${droppedKeyFeatures.join(', ')}.`);
    }
  }

  if ((text.match(/!/g) || []).length > 3) {
    warnings.push('too_many_exclamation_marks: Keep tone calm and professional.');
  }

  const nextArchIdx = (input.peerDescriptions || []).length % DESCRIPTION_ARCHETYPES.length;
  const suggestedArchetype = DESCRIPTION_ARCHETYPES[nextArchIdx].id;

  return {
    ok: blockers.length === 0,
    blockers,
    warnings,
    suggested_archetype: suggestedArchetype,
    metrics: {
      length: text.length,
      word_count: words.length,
      paragraph_count: paragraphs.length,
      source_similarity_pct: srcSim,
      max_peer_similarity_pct: maxPeerSim,
      opening_phrase: openingPhrase,
      duplicate_opener_with_peer: duplicateOpener,
      duplicate_closer_with_peer: duplicateCloser,
      dropped_key_features: droppedKeyFeatures,
      repeated_cliche_phrases: repeatedClichePhrases,
    },
  };
}
