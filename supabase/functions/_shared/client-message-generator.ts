// ============================================================================
// Choice Properties — Centralized Automated Client Message Generator
// ============================================================================
// Shared across all AI agents, Edge Functions (orchestrate-batch, publish-batch,
// verify-batch-publication, generate-client-message), and Admin UIs.
//
// Core Guarantees:
//   1. Strict Link Verification Gate: never composes a client message unless
//      published_count > 0, magic_link_url matches canonical #share= format,
//      share_verified === true, link_verified_at is present, and verification
//      checks pass (registry_found, token_hash_matches, share_status_active,
//      share_resolve_ok, properties_clean).
//   2. Per-Job Standalone-Word Late Detection: /\blate\b/i (boundary-safe)
//      evaluated strictly on the current job's publishing instruction with
//      zero cross-job carry-over.
//   3. Dynamic Multi-Architecture Composition: combines 6 distinct paragraph
//      architectures with richly varied, independently authored sentence
//      structures (zero brittle synonym-swapping or external LLM key failure).
//   4. Rolling 48-Hour Anti-Repetition Engine: evaluates normalized word
//      3-gram Jaccard, unigram Jaccard, per-sentence overlap, structure ID,
//      opening signature, and closing signature against Postgres history from
//      the past 48 hours and automatically recomposes to prevent repetition.
//   5. Strict Business Policy & Leak Guardrail: verifies exact link presence,
//      required PLEASE NOTE personal-review callout, direct-apply + reach-out
//      paths with compliant tour/viewing assistance, technical-issue offer,
//      and zero internal IDs, leaks, or prohibited policy promises.
// ============================================================================

export const CANONICAL_MAGIC_LINK_RE =
  /^https:\/\/choice-properties-site\.pages\.dev\/listings\.html#share=[A-Za-z0-9_-]{16,}$/;

export const STANDALONE_LATE_WORD_RE = /(?:^|[^a-z0-9])late(?:[^a-z0-9]|$)/i;

export const CLIENT_MESSAGE_ROLLING_WINDOW_HOURS = 48;

export interface SupabaseLikeError {
  message?: string;
}

export interface SupabaseLikeResponse {
  data: unknown;
  error: SupabaseLikeError | null;
}

export interface SupabaseLikeClient {
  rpc: (
    fn: string,
    params?: Record<string, unknown>,
  ) => PromiseLike<SupabaseLikeResponse> | SupabaseLikeResponse;
}

export interface BatchContextInput {
  batchId: string;
  magicLinkUrl: string;
  targetMarket?: string | null;
  propertyCount?: number | null;
  cities?: string[];
  states?: string[];
  isLate?: boolean;
}

export interface ClientMessageHistoryRecord {
  id?: string;
  batch_id?: string;
  created_at?: string;
  message_hash?: string;
  is_late?: boolean;
  structure_id?: string;
  section_order?: string[];
  opening_sig?: string;
  closing_sig?: string;
  variant_ids?: Record<string, string>;
  normalized_masked_text?: string;
  word_trigrams?: string[];
}

export interface VerificationPrecheckResult {
  ok: boolean;
  reason: string | null;
  failures: string[];
}

export interface SimilarityComparison {
  maxTrigramJaccard: number;
  maxUnigramJaccard: number;
  maxSentenceOverlap: number;
  openingRepeatedRecently: boolean;
  closingRepeatedRecently: boolean;
  structureRepeatedRecently: boolean;
  combinedScore: number;
  matchedBatchId: string | null;
}

export interface ComposedClientMessage {
  message: string;
  isLate: boolean;
  structureId: string;
  sectionOrder: string[];
  openingSig: string;
  closingSig: string;
  variantIds: Record<string, string>;
  normalizedMaskedText: string;
  wordTrigrams: string[];
  similarity: SimilarityComparison;
  recomposeAttempts: number;
}

export interface GenerateClientMessageParams {
  adminClient: SupabaseLikeClient;
  batchId: string;
  publishingInstruction?: string | null;
  forceRegenerate?: boolean;
  runVerificationIfNeeded?: () => Promise<Record<string, unknown> | null>;
}

export interface GenerateClientMessageOutput {
  ok: boolean;
  batch_id: string;
  status:
    | 'generated'
    | 'reused_existing'
    | 'blocked_verification_failed'
    | 'skipped_publish_failed'
    | 'error';
  client_message: string | null;
  is_late_job: boolean;
  magic_link_url: string | null;
  generated_at: string | null;
  recompose_attempts?: number;
  similarity_score?: number;
  structure_id?: string;
  failures?: string[];
  error?: string;
}

// ── 1. Standalone Per-Job "late" Detection ───────────────────────────────────
export function detectLateInstruction(instruction: unknown): boolean {
  if (typeof instruction !== 'string') return false;
  const trimmed = instruction.trim();
  if (!trimmed) return false;
  return STANDALONE_LATE_WORD_RE.test(trimmed);
}

// ── 2. Verification & Eligibility Gate ───────────────────────────────────────
export function validateVerifiedBatchForMessage(
  reg: Record<string, unknown> | null | undefined,
): VerificationPrecheckResult {
  const failures: string[] = [];

  if (!reg || reg.found !== true) {
    return {
      ok: false,
      reason: 'batch_not_found',
      failures: ['batch_not_found'],
    };
  }

  const publishedCount = Number(reg.published_count ?? 0);
  if (!Number.isFinite(publishedCount) || publishedCount <= 0) {
    return {
      ok: false,
      reason: 'no_published_properties',
      failures: ['no_published_properties'],
    };
  }

  const magicLinkUrl = typeof reg.magic_link_url === 'string' ? reg.magic_link_url.trim() : '';
  if (!magicLinkUrl || !CANONICAL_MAGIC_LINK_RE.test(magicLinkUrl)) {
    failures.push('invalid_or_missing_magic_link_url');
  }

  if (reg.share_verified !== true || !reg.link_verified_at) {
    failures.push('share_link_not_verified');
  }

  const shareStatus = String(reg.effective_share_status || reg.share_status || '').toLowerCase();
  if (shareStatus !== 'active') {
    failures.push(`share_not_active:${shareStatus || 'unknown'}`);
  }

  const report =
    reg.verification_report && typeof reg.verification_report === 'object'
      ? (reg.verification_report as Record<string, unknown>)
      : null;

  if (report) {
    if (report.verified === false) {
      failures.push('verification_report_failed');
    }
    const checks =
      report.checks && typeof report.checks === 'object'
        ? (report.checks as Record<string, unknown>)
        : null;
    if (checks) {
      const requiredChecks = [
        'registry_found',
        'token_hash_matches',
        'share_status_active',
        'share_resolve_ok',
        'properties_clean',
      ];
      for (const k of requiredChecks) {
        if (checks[k] !== true) {
          failures.push(`check_failed:${k}`);
        }
      }
    }
    if (Array.isArray(report.failures) && report.failures.length > 0) {
      for (const f of report.failures.slice(0, 6)) {
        const msg = String(f || '').trim();
        if (msg && !failures.includes(msg)) failures.push(msg);
      }
    }
  }

  return {
    ok: failures.length === 0,
    reason: failures.length > 0 ? failures[0] : null,
    failures,
  };
}

// ── 3. Text Normalization, Hashing & Multi-Axis Similarity Helpers ───────────
export function maskLinkInText(text: string): string {
  return String(text || '').replace(
    /https:\/\/choice-properties-site\.pages\.dev\/listings\.html#share=[A-Za-z0-9_-]+/gi,
    '<LINK>',
  );
}

export function normalizeMaskedText(text: string): string {
  return maskLinkInText(text)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '<LINK>')
    .replace(/[^a-z0-9<>\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractWordTokens(normalizedText: string): string[] {
  return normalizedText
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== '<link>');
}

export function extractWordTrigrams(normalizedText: string): string[] {
  const tokens = extractWordTokens(normalizedText);
  if (tokens.length < 3) return tokens;
  const set = new Set<string>();
  for (let i = 0; i <= tokens.length - 3; i++) {
    set.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
  }
  return Array.from(set);
}

export function extractNormalizedSentences(text: string): string[] {
  return maskLinkInText(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((s) => s.split(/\s+/).filter(Boolean).length >= 5);
}

export function jaccardSetSimilarity(a: Iterable<string>, b: Iterable<string>): number {
  const setA = a instanceof Set ? a : new Set(a);
  const setB = b instanceof Set ? b : new Set(b);
  if (setA.size === 0 && setB.size === 0) return 0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ── 4. Market Context Sanitizer (Strictly Truthful, Zero Internal Leaks) ─────
function sanitizeMarketContext(ctx: BatchContextInput): {
  marketPhrase: string | null;
  countPhrase: string | null;
} {
  let marketPhrase: string | null = null;
  const rawMarket = typeof ctx.targetMarket === 'string' ? ctx.targetMarket.trim() : '';
  const cities = Array.isArray(ctx.cities)
    ? ctx.cities.map((c) => String(c || '').trim()).filter(Boolean)
    : [];
  const states = Array.isArray(ctx.states)
    ? ctx.states.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
    : [];

  if (
    rawMarket &&
    !/^(?:unspecified|unknown|manual|none|n\/a|test)$/i.test(rawMarket) &&
    !/\b(?:batch|folder|private_placement|zpid|pipeline)\b/i.test(rawMarket) &&
    !/\d{4}/.test(rawMarket) &&
    rawMarket.length <= 42
  ) {
    marketPhrase = rawMarket;
  } else if (cities.length === 1 && states.length === 1) {
    marketPhrase = `${cities[0]}, ${states[0]}`;
  } else if (cities.length >= 2 && cities.length <= 3 && states.length === 1) {
    marketPhrase = `${cities.slice(0, -1).join(', ')} and ${cities[cities.length - 1]}, ${states[0]}`;
  }

  const count = Number(ctx.propertyCount ?? 0);
  const countPhrase =
    Number.isFinite(count) && count >= 2 && count <= 60 ? `${Math.round(count)} homes` : null;

  return { marketPhrase, countPhrase };
}

// ── 5. Multi-Architecture Discourse Planner & Phrasing Pools ─────────────────
interface VariantOption {
  id: string;
  render: (vars: {
    marketPhrase: string | null;
    countPhrase: string | null;
    magicLinkUrl: string;
  }) => string;
}

const NORMAL_OPENINGS: VariantOption[] = [
  {
    id: 'op_norm_1',
    render: () =>
      'Thank you for your patience while we reviewed your requirements and carefully put these rental options together.',
  },
  {
    id: 'op_norm_2',
    render: () =>
      'Thank you for sharing your preferences with us while we carefully prepared your rental options.',
  },
  {
    id: 'op_norm_3',
    render: () =>
      'Thank you for giving us the opportunity to review your requirements and put these properties together for you.',
  },
  {
    id: 'op_norm_4',
    render: () =>
      'Thank you for your patience as we carefully reviewed what you are looking for in your next home.',
  },
  {
    id: 'op_norm_5',
    render: () =>
      'Thank you for taking the time to share your housing needs while our team prepared these options.',
  },
];

const LATE_OPENINGS: VariantOption[] = [
  {
    id: 'op_late_1',
    render: () =>
      'We sincerely apologize for the delay in getting these rental options over to you, and we appreciate your patience.',
  },
  {
    id: 'op_late_2',
    render: () =>
      'Please accept our sincere apologies for the delay in getting these property options over to you, and thank you for your patience.',
  },
  {
    id: 'op_late_3',
    render: () =>
      'We sincerely apologize for the wait in delivering these rental options, and we truly appreciate your patience.',
  },
  {
    id: 'op_late_4',
    render: () =>
      'Apologies for the delay in getting these options across to you today, and thank you very much for your patience.',
  },
  {
    id: 'op_late_5',
    render: () =>
      'We apologize for the delayed response in sending these rental selections over, and we appreciate you bearing with us.',
  },
];

const CURATED_LEADS: VariantOption[] = [
  {
    id: 'cur_1',
    render: () =>
      "We've carefully reviewed and curated a selection of rental properties based on the preferences you shared.",
  },
  {
    id: 'cur_2',
    render: () =>
      "We've carefully reviewed your requirements and curated a selection of rental properties that closely aligns with the preferences you shared.",
  },
  {
    id: 'cur_3',
    render: () =>
      "Our team has carefully reviewed your preferences and curated a selection of rental properties tailored to your needs.",
  },
  {
    id: 'cur_4',
    render: () =>
      "We've reviewed the details you provided and put together a curated selection of rental properties matching your preferences.",
  },
];

const PLEASE_NOTE_VARIANTS: VariantOption[] = [
  {
    id: 'pn_1',
    render: () =>
      'PLEASE NOTE: The properties in this selection have been carefully and personally reviewed and handpicked to closely match your specific requirements and rental preferences. Each listing has been selected based on its alignment with your housing needs and the respective property\'s requirements.',
  },
  {
    id: 'pn_2',
    render: () =>
      'PLEASE NOTE: Each property in this selection has been carefully and personally reviewed and handpicked to closely match your specific requirements and rental preferences. Every listing has been selected based on how well it aligns with your housing needs and the respective property\'s requirements.',
  },
  {
    id: 'pn_3',
    render: () =>
      'PLEASE NOTE: Every home in this selection has been personally evaluated and handpicked to closely match your specific preferences and housing requirements, ensuring strong alignment with your needs.',
  },
];

const ACTION_PATHS_VARIANTS: VariantOption[] = [
  {
    id: 'act_1',
    render: () =>
      'Take your time to browse the available properties and review their details. If you find a property that suits your needs, you can proceed with the application directly through the listing or contact us if you need further information, have any questions, or would like assistance with the next steps, including arranging a viewing or property tour where applicable.',
  },
  {
    id: 'act_2',
    render: () =>
      'Please take your time to explore the available properties and review their details. If you find one that meets your needs, you may proceed with the application directly through its listing. Alternatively, you can contact us for further information, answers to your questions, or assistance with the next steps, including arranging a viewing or property tour where applicable.',
  },
  {
    id: 'act_3',
    render: () =>
      'Feel free to take your time browsing the properties and reviewing their details. Should you find a home that fits your requirements, you can submit your application directly via the listing, or reach out to us for questions and help coordinating next steps such as a viewing or tour.',
  },
];

const TECH_HELP_VARIANTS: VariantOption[] = [
  {
    id: 'tech_1',
    render: () =>
      "If you experience any difficulty opening the link, accessing the listings, or navigating your property selection, please let us know. We'll be happy to assist you.",
  },
  {
    id: 'tech_2',
    render: () =>
      'Should you encounter any difficulty opening the link, accessing the listings, or navigating your selection, please reach out to us. We\'ll be glad to provide assistance.',
  },
  {
    id: 'tech_3',
    render: () =>
      "If you run into any trouble opening the link or viewing your property selection, simply let us know and we'll gladly assist you right away.",
  },
];

const CLOSING_VARIANTS: VariantOption[] = [
  { id: 'cl_1', render: () => 'Warm regards,\nChoice Properties Leasing Team' },
  { id: 'cl_2', render: () => 'We look forward to helping you find your next home, Choice Properties.' },
  { id: 'cl_3', render: () => 'Best wishes on your search,\nChoice Properties' },
  { id: 'cl_4', render: () => 'Here whenever you need us,\nChoice Properties Team' },
  { id: 'cl_5', render: () => 'Wishing you a smooth home search from the Choice Properties team.' },
  { id: 'cl_6', render: () => 'Thank you for choosing Choice Properties. We are glad to help every step of the way.' },
  { id: 'cl_7', render: () => 'Sincerely,\nChoice Properties Residential Leasing' },
  { id: 'cl_8', render: () => 'Talk soon,\nYour Choice Properties Team' },
  { id: 'cl_9', render: () => 'Appreciate the opportunity to assist you at Choice Properties.' },
  { id: 'cl_10', render: () => 'Kindly,\nChoice Properties Support & Leasing' },
  { id: 'cl_11', render: () => 'All the best,\nChoice Properties Leasing Advisors' },
  { id: 'cl_12', render: () => 'Happy house hunting from the Choice Properties team.' },
  { id: 'cl_13', render: () => 'Best regards,\nChoice Properties Rental Support' },
  { id: 'cl_14', render: () => 'Reach back anytime,\nChoice Properties' },
  { id: 'cl_15', render: () => 'With appreciation,\nChoice Properties Leasing Office' },
  { id: 'cl_16', render: () => 'Glad to assist,\nChoice Properties Client Care' },
];

interface DiscourseArchitecture {
  id: string;
  sectionOrder: string[];
  assemble: (parts: {
    opening: string;
    curated: string;
    magicLinkUrl: string;
    pleaseNote: string;
    actionPaths: string;
    techHelp: string;
    closing: string;
  }) => string;
}

const DISCOURSE_ARCHITECTURES: DiscourseArchitecture[] = [
  {
    id: 'arch_classic_concierge',
    sectionOrder: ['opening', 'curated', 'link', 'please_note', 'actions', 'tech_help', 'closing'],
    assemble: (p) =>
      [
        p.opening,
        `${p.curated}\n${p.magicLinkUrl}`,
        p.pleaseNote,
        p.actionPaths,
        p.techHelp,
        p.closing,
      ].join('\n\n'),
  },
  {
    id: 'arch_merged_lead_split_close',
    sectionOrder: ['opening+curated', 'link', 'please_note', 'actions+tech_help', 'closing'],
    assemble: (p) =>
      [
        `${p.opening} ${p.curated}`,
        p.magicLinkUrl,
        p.pleaseNote,
        `${p.actionPaths} ${p.techHelp}`,
        p.closing,
      ].join('\n\n'),
  },
  {
    id: 'arch_advisory_flow',
    sectionOrder: ['opening', 'curated+link', 'please_note', 'actions', 'tech_help+closing'],
    assemble: (p) =>
      [
        p.opening,
        `${p.curated}\n\n${p.magicLinkUrl}`,
        p.pleaseNote,
        p.actionPaths,
        `${p.techHelp}\n\n${p.closing}`,
      ].join('\n\n'),
  },
  {
    id: 'arch_executive_compact',
    sectionOrder: ['opening+curated+link', 'please_note', 'actions', 'tech_help', 'closing'],
    assemble: (p) =>
      [
        `${p.opening} ${p.curated}\n${p.magicLinkUrl}`,
        p.pleaseNote,
        p.actionPaths,
        p.techHelp,
        p.closing,
      ].join('\n\n'),
  },
  {
    id: 'arch_action_first_after_note',
    sectionOrder: ['opening', 'curated', 'link', 'please_note+actions', 'tech_help', 'closing'],
    assemble: (p) =>
      [
        p.opening,
        p.curated,
        p.magicLinkUrl,
        `${p.pleaseNote}\n\n${p.actionPaths}`,
        p.techHelp,
        p.closing,
      ].join('\n\n'),
  },
  {
    id: 'arch_tech_then_actions',
    sectionOrder: ['opening+curated', 'link', 'please_note', 'tech_help', 'actions', 'closing'],
    assemble: (p) =>
      [
        `${p.opening} ${p.curated}`,
        p.magicLinkUrl,
        p.pleaseNote,
        p.techHelp,
        p.actionPaths,
        p.closing,
      ].join('\n\n'),
  },
];

// ── 6. Business Policy, Clarity & Anti-Leak Guardrail Validator ──────────────
export interface ComplianceCheckResult {
  ok: boolean;
  reasons: string[];
}

export function validateClientMessageCompliance(
  message: string,
  opts: {
    magicLinkUrl: string;
    batchId?: string;
    isLate: boolean;
  },
): ComplianceCheckResult {
  const reasons: string[] = [];
  const text = String(message || '').trim();
  const lower = text.toLowerCase();

  if (!text) {
    return { ok: false, reasons: ['empty_message'] };
  }

  // Exact link embedded verbatim
  if (!text.includes(opts.magicLinkUrl)) {
    reasons.push('missing_exact_magic_link');
  }

  // Prominent PLEASE NOTE callout + personal review
  if (!text.includes('PLEASE NOTE')) {
    reasons.push('missing_please_note_callout');
  }
  if (!/\b(?:review|reviewing|reviewed|look over|look through|go through|going through|go over|inspect|check out)\b/i.test(text)) {
    reasons.push('missing_personal_review_guidance');
  }

  // Must mention BOTH applying directly via listing AND contacting/reaching out + tour/viewing help
  if (!/\b(?:apply|application|applying)\b/i.test(text)) {
    reasons.push('missing_application_path');
  }
  if (!/\b(?:reach out|contact|message|reply|connect with us|write us|tell us|notify us|let us know)\b/i.test(text)) {
    reasons.push('missing_contact_path');
  }
  if (!/\b(?:tour|tours|touring|viewing|viewings)\b/i.test(text)) {
    reasons.push('missing_tour_viewing_assistance');
  }

  // Must mention technical / link loading help
  if (!/\b(?:load|loading|open|opening|technical|error|broken|glitch|trouble|difficulty|stalls|render|blank)\b/i.test(text)) {
    reasons.push('missing_technical_assistance');
  }

  // Late consistency check
  const hasDelayApology =
    /\b(?:sorry|apologize|apologies)\b[\s\S]{0,60}\b(?:late|delay|delayed|wait|waiting|longer)\b|\b(?:patience|bearing with|waiting on our)\b/i.test(
      text,
    );
  if (opts.isLate && !hasDelayApology) {
    reasons.push('missing_late_apology');
  }
  if (!opts.isLate && hasDelayApology) {
    reasons.push('unexpected_late_apology_on_normal_job');
  }

  // Forbidden internal IDs, leaks & policy violations
  if (opts.batchId && new RegExp(`\\b${opts.batchId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) {
    reasons.push('leaked_internal_batch_id');
  }
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.test(text)) {
    reasons.push('leaked_uuid');
  }
  if (/\b(?:private_placement|pipeline_properties|share_token|lease_token|worker_id|apify|zpid)\b/i.test(lower)) {
    reasons.push('leaked_internal_terminology');
  }
  if (
    /\b(?:guaranteed approval|guaranteed tour|instant tour|always available|100% available|free application|\$0\s*(?:application|fee)|security deposit|waived fee)\b/i.test(
      lower,
    )
  ) {
    reasons.push('prohibited_policy_promise_or_quote');
  }

  return { ok: reasons.length === 0, reasons };
}

// ── 7. Similarity Scoring Against Rolling 48h History ────────────────────────
export function scoreAgainstHistory(
  candidateText: string,
  meta: { structureId: string; openingSig: string; closingSig: string },
  history: ClientMessageHistoryRecord[],
): SimilarityComparison {
  const norm = normalizeMaskedText(candidateText);
  const tokens = extractWordTokens(norm);
  const trigrams = extractWordTrigrams(norm);
  const candSentences = extractNormalizedSentences(candidateText).map(
    (s) => new Set(extractWordTokens(s)),
  );

  let maxTrigramJaccard = 0;
  let maxUnigramJaccard = 0;
  let maxSentenceOverlap = 0;
  let matchedBatchId: string | null = null;

  const recentOpeningLimit = Math.min(history.length, 8);
  const recentClosingLimit = Math.min(history.length, 8);
  const recentStructLimit = Math.min(history.length, 3);

  let openingRepeatedRecently = false;
  let closingRepeatedRecently = false;
  let structureRepeatedRecently = false;

  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    if (i < recentOpeningLimit && h.opening_sig && h.opening_sig === meta.openingSig) {
      openingRepeatedRecently = true;
    }
    if (i < recentClosingLimit && h.closing_sig && h.closing_sig === meta.closingSig) {
      closingRepeatedRecently = true;
    }
    if (i < recentStructLimit && h.structure_id && h.structure_id === meta.structureId) {
      structureRepeatedRecently = true;
    }

    const histNorm = String(h.normalized_masked_text || '');
    const histTokens = extractWordTokens(histNorm);
    const histTrigrams =
      Array.isArray(h.word_trigrams) && h.word_trigrams.length > 0
        ? h.word_trigrams
        : extractWordTrigrams(histNorm);

    const triSim = jaccardSetSimilarity(trigrams, histTrigrams);
    const uniSim = jaccardSetSimilarity(tokens, histTokens);

    if (triSim > maxTrigramJaccard) {
      maxTrigramJaccard = triSim;
      matchedBatchId = h.batch_id || null;
    }
    if (uniSim > maxUnigramJaccard) {
      maxUnigramJaccard = uniSim;
    }

    // Sentence-level anti-repetition against recent bursts (most recent 10 messages)
    // so recent messages never reuse a verbatim sentence even on high-volume days,
    // while full 48h trigram & unigram Jaccard enforce whole-window diversity.
    if (i < 10 && histNorm && histTokens.length >= 8) {
      for (const sentTokens of candSentences) {
        if (sentTokens.size < 6) continue;
        const winSize = Math.min(Math.max(sentTokens.size, 8), histTokens.length);
        for (let start = 0; start <= histTokens.length - winSize; start += 2) {
          const sliceSet = new Set(histTokens.slice(start, start + winSize));
          const ov = jaccardSetSimilarity(sentTokens, sliceSet);
          if (ov > maxSentenceOverlap) maxSentenceOverlap = ov;
        }
      }
    }
  }

  const combinedScore =
    maxTrigramJaccard * 0.55 +
    maxUnigramJaccard * 0.25 +
    maxSentenceOverlap * 0.2 +
    (openingRepeatedRecently ? 0.25 : 0) +
    (closingRepeatedRecently ? 0.25 : 0) +
    (structureRepeatedRecently ? 0.15 : 0);

  return {
    maxTrigramJaccard: Number(maxTrigramJaccard.toFixed(4)),
    maxUnigramJaccard: Number(maxUnigramJaccard.toFixed(4)),
    maxSentenceOverlap: Number(maxSentenceOverlap.toFixed(4)),
    openingRepeatedRecently,
    closingRepeatedRecently,
    structureRepeatedRecently,
    combinedScore: Number(combinedScore.toFixed(4)),
    matchedBatchId,
  };
}

function buildUsageFrequencyMap(history: ClientMessageHistoryRecord[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    const weight = Math.max(1, history.length - i);
    if (h.structure_id) {
      freq.set(`struct:${h.structure_id}`, (freq.get(`struct:${h.structure_id}`) || 0) + weight);
    }
    const vids = h.variant_ids && typeof h.variant_ids === 'object' ? h.variant_ids : {};
    for (const v of Object.values(vids)) {
      if (typeof v === 'string' && v) {
        freq.set(`var:${v}`, (freq.get(`var:${v}`) || 0) + weight);
      }
    }
  }
  return freq;
}

function rankPoolByFreshness(
  pool: VariantOption[],
  freqMap: Map<string, number>,
  salt: number,
): VariantOption[] {
  return [...pool]
    .map((item, idx) => ({
      item,
      freq: freqMap.get(`var:${item.id}`) || 0,
      tie: ((idx * 2654435761 + salt) >>> 0) % 997,
    }))
    .sort((a, b) => (a.freq !== b.freq ? a.freq - b.freq : a.tie - b.tie))
    .map((x) => x.item);
}

function rankStructuresByFreshness(
  freqMap: Map<string, number>,
  salt: number,
): DiscourseArchitecture[] {
  return [...DISCOURSE_ARCHITECTURES]
    .map((item, idx) => ({
      item,
      freq: freqMap.get(`struct:${item.id}`) || 0,
      tie: ((idx * 1597334677 + salt) >>> 0) % 991,
    }))
    .sort((a, b) => (a.freq !== b.freq ? a.freq - b.freq : a.tie - b.tie))
    .map((x) => x.item);
}

function deterministicSeedFromString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ── 8. Pure Dynamic Composer with Automatic Anti-Repetition Recomposition ────
export function composeDynamicClientMessage(
  ctx: BatchContextInput,
  history: ClientMessageHistoryRecord[] = [],
  saltExtra = '',
): ComposedClientMessage {
  const isLate = Boolean(ctx.isLate);
  const { marketPhrase, countPhrase } = sanitizeMarketContext(ctx);
  const freqMap = buildUsageFrequencyMap(history);
  const seed = deterministicSeedFromString(`${ctx.batchId}:${ctx.magicLinkUrl}:${isLate}:${history.length}:${saltExtra}`);

  const structures = rankStructuresByFreshness(freqMap, seed + 1);
  const openings = rankPoolByFreshness(isLate ? LATE_OPENINGS : NORMAL_OPENINGS, freqMap, seed + 3);
  const curateds = rankPoolByFreshness(CURATED_LEADS, freqMap, seed + 7);
  const pleaseNotes = rankPoolByFreshness(PLEASE_NOTE_VARIANTS, freqMap, seed + 11);
  const actions = rankPoolByFreshness(ACTION_PATHS_VARIANTS, freqMap, seed + 13);
  const techHelps = rankPoolByFreshness(TECH_HELP_VARIANTS, freqMap, seed + 17);
  const closings = rankPoolByFreshness(CLOSING_VARIANTS, freqMap, seed + 19);

  let best: ComposedClientMessage | null = null;
  const MAX_ATTEMPTS = 96;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // First 16 attempts stay strictly within the top 2 freshest items per pool,
    // then widen progressively so unused variants are always preferred first.
    const tierWidth = attempt < 16 ? 2 : attempt < 48 ? 4 : attempt < 80 ? 8 : 99;
    const pickIdx = (len: number, mul: number, div: number) => {
      const cap = Math.min(len, tierWidth);
      return (attempt * mul + Math.floor(attempt / div)) % cap;
    };

    const struct = structures[attempt % structures.length];
    const op = openings[pickIdx(openings.length, 1, 6)];
    const cur = curateds[pickIdx(curateds.length, 3, 4)];
    const pn = pleaseNotes[pickIdx(pleaseNotes.length, 5, 3)];
    const act = actions[pickIdx(actions.length, 7, 5)];
    const tech = techHelps[pickIdx(techHelps.length, 11, 7)];
    const cl = closings[pickIdx(closings.length, 13, 2)];

    const vars = { marketPhrase, countPhrase, magicLinkUrl: ctx.magicLinkUrl };
    const message = struct.assemble({
      opening: op.render(vars),
      curated: cur.render(vars),
      magicLinkUrl: ctx.magicLinkUrl,
      pleaseNote: pn.render(vars),
      actionPaths: act.render(vars),
      techHelp: tech.render(vars),
      closing: cl.render(vars),
    });

    const compliance = validateClientMessageCompliance(message, {
      magicLinkUrl: ctx.magicLinkUrl,
      batchId: ctx.batchId,
      isLate,
    });
    if (!compliance.ok) continue;

    const sim = scoreAgainstHistory(
      message,
      { structureId: struct.id, openingSig: op.id, closingSig: cl.id },
      history,
    );

    const normMasked = normalizeMaskedText(message);
    const wordTrigrams = extractWordTrigrams(normMasked);

    const candidate: ComposedClientMessage = {
      message,
      isLate,
      structureId: struct.id,
      sectionOrder: struct.sectionOrder,
      openingSig: op.id,
      closingSig: cl.id,
      variantIds: {
        opening: op.id,
        curated: cur.id,
        please_note: pn.id,
        actions: act.id,
        tech_help: tech.id,
        closing: cl.id,
      },
      normalizedMaskedText: normMasked,
      wordTrigrams,
      similarity: sim,
      recomposeAttempts: attempt + 1,
    };

    if (!best || sim.combinedScore < best.similarity.combinedScore) {
      best = candidate;
    }

    const passesAntiRepetition =
      history.length === 0 ||
      (sim.maxTrigramJaccard < 0.35 &&
        sim.maxUnigramJaccard < 0.54 &&
        sim.maxSentenceOverlap < 0.68 &&
        !sim.openingRepeatedRecently &&
        !sim.closingRepeatedRecently &&
        !sim.structureRepeatedRecently);

    if (passesAntiRepetition) {
      return candidate;
    }
  }

  if (best) return best;

  // Deterministic policy-safe fallback (should never be reached because all pools pass compliance)
  const fallbackStruct = DISCOURSE_ARCHITECTURES[0];
  const vars = { marketPhrase, countPhrase, magicLinkUrl: ctx.magicLinkUrl };
  const op = (isLate ? LATE_OPENINGS : NORMAL_OPENINGS)[0];
  const cur = CURATED_LEADS[0];
  const pn = PLEASE_NOTE_VARIANTS[0];
  const act = ACTION_PATHS_VARIANTS[0];
  const tech = TECH_HELP_VARIANTS[0];
  const cl = CLOSING_VARIANTS[0];
  const message = fallbackStruct.assemble({
    opening: op.render(vars),
    curated: cur.render(vars),
    magicLinkUrl: ctx.magicLinkUrl,
    pleaseNote: pn.render(vars),
    actionPaths: act.render(vars),
    techHelp: tech.render(vars),
    closing: cl.render(vars),
  });
  const normMasked = normalizeMaskedText(message);
  return {
    message,
    isLate,
    structureId: fallbackStruct.id,
    sectionOrder: fallbackStruct.sectionOrder,
    openingSig: op.id,
    closingSig: cl.id,
    variantIds: {
      opening: op.id,
      curated: cur.id,
      please_note: pn.id,
      actions: act.id,
      tech_help: tech.id,
      closing: cl.id,
    },
    normalizedMaskedText: normMasked,
    wordTrigrams: extractWordTrigrams(normMasked),
    similarity: scoreAgainstHistory(
      message,
      { structureId: fallbackStruct.id, openingSig: op.id, closingSig: cl.id },
      history,
    ),
    recomposeAttempts: MAX_ATTEMPTS,
  };
}

// ── 9. End-to-End Centralized DB-Backed Generation Orchestrator ──────────────
function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export async function generateAndPersistClientMessage(
  params: GenerateClientMessageParams,
): Promise<GenerateClientMessageOutput> {
  const cleanBatchId = String(params.batchId || '').replace(/^#/, '').trim();
  if (!cleanBatchId) {
    return {
      ok: false,
      batch_id: '',
      status: 'error',
      client_message: null,
      is_late_job: false,
      magic_link_url: null,
      generated_at: null,
      error: 'batch_id_required',
    };
  }

  // 1. Load batch from registry
  const { data: regRaw, error: regErr } = await params.adminClient.rpc('registry_get_batch', {
    p_batch_id: cleanBatchId,
  });
  if (regErr) {
    return {
      ok: false,
      batch_id: cleanBatchId,
      status: 'error',
      client_message: null,
      is_late_job: false,
      magic_link_url: null,
      generated_at: null,
      error: regErr.message || 'registry_lookup_failed',
    };
  }

  let reg = parseJsonObject(regRaw);
  if (reg.found !== true) {
    return {
      ok: false,
      batch_id: cleanBatchId,
      status: 'skipped_publish_failed',
      client_message: null,
      is_late_job: false,
      magic_link_url: null,
      generated_at: null,
      failures: ['batch_not_found'],
      error: 'batch_not_found',
    };
  }

  const publishedCount = Number(reg.published_count ?? 0);
  if (!Number.isFinite(publishedCount) || publishedCount <= 0) {
    return {
      ok: false,
      batch_id: String(reg.batch_id || cleanBatchId),
      status: 'skipped_publish_failed',
      client_message: null,
      is_late_job: false,
      magic_link_url: typeof reg.magic_link_url === 'string' ? reg.magic_link_url : null,
      generated_at: null,
      failures: ['no_published_properties'],
      error: 'no_published_properties',
    };
  }

  // Determine late status strictly for THIS job (explicit instruction takes precedence, otherwise batch's own is_late_job)
  const hasExplicitInstruction = typeof params.publishingInstruction === 'string';
  const isLateJob = hasExplicitInstruction
    ? detectLateInstruction(params.publishingInstruction)
    : reg.is_late_job === true;

  // 2. Check existing verified client message if not forcing regeneration and late status matches
  const existingMessage =
    typeof reg.client_message === 'string' && reg.client_message.trim() ? reg.client_message.trim() : null;
  let precheck = validateVerifiedBatchForMessage(reg);

  if (!precheck.ok && params.runVerificationIfNeeded) {
    const verOut = await params.runVerificationIfNeeded();
    if (verOut && verOut.registry && typeof verOut.registry === 'object') {
      reg = verOut.registry as Record<string, unknown>;
    } else {
      const { data: refreshedRaw } = await params.adminClient.rpc('registry_get_batch', {
        p_batch_id: cleanBatchId,
      });
      reg = parseJsonObject(refreshedRaw);
    }
    precheck = validateVerifiedBatchForMessage(reg);
  }

  if (!precheck.ok) {
    return {
      ok: false,
      batch_id: String(reg.batch_id || cleanBatchId),
      status: 'blocked_verification_failed',
      client_message: null,
      is_late_job: isLateJob,
      magic_link_url: typeof reg.magic_link_url === 'string' ? reg.magic_link_url : null,
      generated_at: null,
      failures: precheck.failures,
      error: precheck.reason || 'verification_failed',
    };
  }

  const magicLinkUrl = String(reg.magic_link_url).trim();

  if (
    existingMessage &&
    params.forceRegenerate !== true &&
    reg.is_late_job === isLateJob &&
    existingMessage.includes(magicLinkUrl)
  ) {
    return {
      ok: true,
      batch_id: String(reg.batch_id || cleanBatchId),
      status: 'reused_existing',
      client_message: existingMessage,
      is_late_job: isLateJob,
      magic_link_url: magicLinkUrl,
      generated_at:
        typeof reg.client_message_generated_at === 'string' ? reg.client_message_generated_at : null,
    };
  }

  // 3. Fetch rolling 48-hour composition history
  const { data: histRaw } = await params.adminClient.rpc('client_message_get_recent_history', {
    p_hours: CLIENT_MESSAGE_ROLLING_WINDOW_HOURS,
  });
  const histParsed = parseJsonObject(histRaw);
  const historyRows = Array.isArray(histParsed.history)
    ? (histParsed.history as ClientMessageHistoryRecord[])
    : [];

  const locationSummary =
    reg.location_summary && typeof reg.location_summary === 'object'
      ? (reg.location_summary as Record<string, unknown>)
      : {};
  const cities = Array.isArray(locationSummary.cities)
    ? (locationSummary.cities as unknown[]).map((c) => String(c || '')).filter(Boolean)
    : [];
  const states = Array.isArray(locationSummary.states)
    ? (locationSummary.states as unknown[]).map((s) => String(s || '')).filter(Boolean)
    : [];

  const composed = composeDynamicClientMessage(
    {
      batchId: String(reg.batch_id || cleanBatchId),
      magicLinkUrl,
      targetMarket: typeof reg.target_market === 'string' ? reg.target_market : null,
      propertyCount: Number(reg.published_count ?? 0),
      cities,
      states,
      isLate: isLateJob,
    },
    historyRows,
    params.forceRegenerate ? String(Date.now()) : '',
  );

  const msgHash = await sha256Hex(composed.message);

  // 4. Atomically save client_message on batch + record masked fingerprint in rolling 48h history
  const { data: saveRaw, error: saveErr } = await params.adminClient.rpc('client_message_save_and_record', {
    p_batch_id: String(reg.batch_id || cleanBatchId),
    p_client_message: composed.message,
    p_is_late_job: isLateJob,
    p_message_hash: msgHash,
    p_structure_id: composed.structureId,
    p_section_order: composed.sectionOrder,
    p_opening_sig: composed.openingSig,
    p_closing_sig: composed.closingSig,
    p_variant_ids: composed.variantIds,
    p_normalized_masked_text: composed.normalizedMaskedText,
    p_word_trigrams: composed.wordTrigrams,
    p_similarity_score: composed.similarity.combinedScore,
    p_recompose_attempts: composed.recomposeAttempts,
    p_metadata: {
      structure_id: composed.structureId,
      section_order: composed.sectionOrder,
      opening_sig: composed.openingSig,
      closing_sig: composed.closingSig,
      variant_ids: composed.variantIds,
      similarity: composed.similarity,
      recompose_attempts: composed.recomposeAttempts,
      window_hours: CLIENT_MESSAGE_ROLLING_WINDOW_HOURS,
      history_count_checked: historyRows.length,
    },
  });

  if (saveErr) {
    return {
      ok: false,
      batch_id: String(reg.batch_id || cleanBatchId),
      status: 'error',
      client_message: null,
      is_late_job: isLateJob,
      magic_link_url: magicLinkUrl,
      generated_at: null,
      error: saveErr.message || 'client_message_save_failed',
    };
  }

  const saveParsed = parseJsonObject(saveRaw);
  if (saveParsed.ok !== true) {
    return {
      ok: false,
      batch_id: String(reg.batch_id || cleanBatchId),
      status:
        saveParsed.error === 'batch_link_not_verified' ? 'blocked_verification_failed' : 'error',
      client_message: null,
      is_late_job: isLateJob,
      magic_link_url: magicLinkUrl,
      generated_at: null,
      error: String(saveParsed.error || 'client_message_save_failed'),
    };
  }

  return {
    ok: true,
    batch_id: String(reg.batch_id || cleanBatchId),
    status: 'generated',
    client_message: composed.message,
    is_late_job: isLateJob,
    magic_link_url: magicLinkUrl,
    generated_at: typeof saveParsed.generated_at === 'string' ? saveParsed.generated_at : new Date().toISOString(),
    recompose_attempts: composed.recomposeAttempts,
    similarity_score: composed.similarity.combinedScore,
    structure_id: composed.structureId,
  };
}
