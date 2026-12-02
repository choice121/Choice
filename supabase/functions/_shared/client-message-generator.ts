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
    render: () => 'Hello! Hope everything is going smoothly on your end.',
  },
  {
    id: 'op_norm_2',
    render: () => 'Hi there — we appreciate you reaching out to Choice Properties.',
  },
  {
    id: 'op_norm_3',
    render: () => 'Hello, and thank you for connecting with our team at Choice Properties.',
  },
  {
    id: 'op_norm_4',
    render: () => 'Hi there! We are glad to follow up with you today.',
  },
  {
    id: 'op_norm_5',
    render: () => 'Greetings from the Choice Properties leasing team.',
  },
  {
    id: 'op_norm_6',
    render: () => 'Hello! Thank you for sharing what you are looking for in your next rental.',
  },
  {
    id: 'op_norm_7',
    render: () => 'Hi there — appreciate your inquiry with Choice Properties.',
  },
  {
    id: 'op_norm_8',
    render: () => 'Hello and welcome! Our leasing team is happy to help with your home search.',
  },
  {
    id: 'op_norm_9',
    render: () => 'Hi! Thanks for getting in touch with Choice Properties regarding available rentals.',
  },
  {
    id: 'op_norm_10',
    render: () => 'Hello there — we have an update ready for your home search.',
  },
  {
    id: 'op_norm_11',
    render: () => 'Hi there, thank you for reaching out to us as you explore your rental options.',
  },
  {
    id: 'op_norm_12',
    render: () => 'Hello! It is great connecting with you through Choice Properties.',
  },
  {
    id: 'op_norm_13',
    render: () => 'Hi there! Thank you for giving Choice Properties a chance to help with your move.',
  },
  {
    id: 'op_norm_14',
    render: () => 'Hello — glad to send over fresh rental options from Choice Properties today.',
  },
  {
    id: 'op_norm_15',
    render: () => 'Hi! Hope your week is going well as you narrow down your next place.',
  },
  {
    id: 'op_norm_16',
    render: () => 'Hello from Choice Properties — thanks for letting us assist with your rental search.',
  },
];

const LATE_OPENINGS: VariantOption[] = [
  {
    id: 'op_late_1',
    render: () =>
      'Hello! Thank you so much for your patience while we followed up — we apologize for the delayed response.',
  },
  {
    id: 'op_late_2',
    render: () =>
      'Hi there — please accept our sincere apologies for the wait getting back to you, and thank you for hanging tight.',
  },
  {
    id: 'op_late_3',
    render: () =>
      'Hello, and we are truly sorry for the late reply on our end. We appreciate your patience while we put everything together.',
  },
  {
    id: 'op_late_4',
    render: () =>
      'Hi there! We apologize for taking longer than usual to respond and greatly appreciate you bearing with us.',
  },
  {
    id: 'op_late_5',
    render: () =>
      'Hello — thank you kindly for waiting on our response, and sorry for the delay in getting this over to you.',
  },
  {
    id: 'op_late_6',
    render: () =>
      'Hi! Sorry for the delayed follow-up on your inquiry — we truly appreciate your patience while we finalized these options.',
  },
  {
    id: 'op_late_7',
    render: () =>
      'Hello there — we appreciate your patience with the wait on our reply and apologize for not reaching out sooner.',
  },
  {
    id: 'op_late_8',
    render: () =>
      'Hi there, thank you for bearing with the delay on our end. We wanted to make sure everything was ready before replying.',
  },
  {
    id: 'op_late_9',
    render: () =>
      'Hello! Apologies for the late response — thank you for giving our team a bit of extra time to prepare your list.',
  },
  {
    id: 'op_late_10',
    render: () =>
      'Hi there — sorry to keep you waiting on our end, and thank you very much for your patience.',
  },
  {
    id: 'op_late_11',
    render: () =>
      'Hello! We truly appreciate your patience while we caught up — apologies for the late reply from our team.',
  },
  {
    id: 'op_late_12',
    render: () =>
      'Hi there — sorry for the delay on our reply today, and thank you for giving us time to get these homes lined up.',
  },
  {
    id: 'op_late_13',
    render: () =>
      'Hello, and please accept our apology for the delayed response. Thank you for waiting while we pulled these options together.',
  },
  {
    id: 'op_late_14',
    render: () =>
      'Hi! Thank you for bearing with us on the wait — sorry our follow-up took longer than intended.',
  },
];

const CURATED_LEADS: VariantOption[] = [
  {
    id: 'cur_1',
    render: ({ marketPhrase, countPhrase }) => {
      const m = marketPhrase ? ` in ${marketPhrase}` : '';
      const c = countPhrase ? ` (${countPhrase})` : '';
      return `We put together a curated selection of rental homes${m}${c} tailored to what you are looking for. You can browse the complete collection using your private link below:`;
    },
  },
  {
    id: 'cur_2',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` across ${marketPhrase}` : '';
      return `Our team compiled a tailored lineup of available properties${m} for you to explore at your own pace. Open your personalized collection right here:`;
    },
  },
  {
    id: 'cur_3',
    render: ({ marketPhrase, countPhrase }) => {
      const desc = countPhrase ? `a handpicked group of ${countPhrase}` : 'a handpicked set of homes';
      const m = marketPhrase ? ` around ${marketPhrase}` : '';
      return `Ready for you below is ${desc}${m} selected specifically with your search criteria in mind:`;
    },
  },
  {
    id: 'cur_4',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` in the ${marketPhrase} area` : '';
      return `We have assembled a private collection of rental listings${m} so you can compare layouts, photos, and monthly pricing in one place:`;
    },
  },
  {
    id: 'cur_5',
    render: ({ marketPhrase, countPhrase }) => {
      const m = marketPhrase ? ` for ${marketPhrase}` : '';
      const c = countPhrase ? ` featuring ${countPhrase}` : '';
      return `Here is your dedicated Choice Properties link${m}${c}, organized so you can walk through each listing directly:`;
    },
  },
  {
    id: 'cur_6',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` in ${marketPhrase}` : '';
      return `We pulled together a focused set of homes${m} matching your preferences and placed them into a single private link for easy viewing:`;
    },
  },
  {
    id: 'cur_7',
    render: ({ marketPhrase, countPhrase }) => {
      const item = countPhrase ? `${countPhrase}` : 'rental options';
      const m = marketPhrase ? ` around ${marketPhrase}` : '';
      return `Your curated ${item}${m} are ready to view. Tap the link below to open the full gallery and property summaries:`;
    },
  },
  {
    id: 'cur_8',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` throughout ${marketPhrase}` : '';
      return `To make comparing homes simpler, we grouped a custom selection of residences${m} together for you at the link below:`;
    },
  },
  {
    id: 'cur_9',
    render: ({ marketPhrase, countPhrase }) => {
      const m = marketPhrase ? ` in ${marketPhrase}` : '';
      const countNote = countPhrase ? ` — including ${countPhrase}` : '';
      return `We gathered a tailored shortlist of available rentals${m}${countNote} and placed everything inside your private viewing link:`;
    },
  },
  {
    id: 'cur_10',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` across the ${marketPhrase} market` : '';
      return `Below is a personalized collection of homes${m} curated by our team for you to explore whenever you have a moment:`;
    },
  },
  {
    id: 'cur_11',
    render: ({ marketPhrase, countPhrase }) => {
      const c = countPhrase ? ` (${countPhrase})` : '';
      const m = marketPhrase ? ` around ${marketPhrase}` : '';
      return `We organized a private lineup of rental residences${m}${c} so you can look through photos and floor plans together:`;
    },
  },
  {
    id: 'cur_12',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` within ${marketPhrase}` : '';
      return `You can now view all of your matched home options${m} through the single private link prepared below:`;
    },
  },
  {
    id: 'cur_13',
    render: ({ marketPhrase, countPhrase }) => {
      const c = countPhrase ? ` of ${countPhrase}` : '';
      const m = marketPhrase ? ` near ${marketPhrase}` : '';
      return `We prepared a custom showcase${c}${m} built around your search details — open it anytime right here:`;
    },
  },
  {
    id: 'cur_14',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` in ${marketPhrase}` : '';
      return `Everything we selected${m} is grouped neatly into one private viewing page for your convenience:`;
    },
  },
  {
    id: 'cur_15',
    render: ({ marketPhrase, countPhrase }) => {
      const c = countPhrase ? `${countPhrase}` : 'rental homes';
      const m = marketPhrase ? ` located across ${marketPhrase}` : '';
      return `Here are the ${c}${m} we set aside for your search, ready inside your dedicated collection link:`;
    },
  },
  {
    id: 'cur_16',
    render: ({ marketPhrase }) => {
      const m = marketPhrase ? ` in ${marketPhrase}` : '';
      return `Take a look inside the private rental folder we curated${m} — every property summary and gallery is linked below:`;
    },
  },
];

const PLEASE_NOTE_VARIANTS: VariantOption[] = [
  {
    id: 'pn_1',
    render: () =>
      'PLEASE NOTE: Take a few minutes to personally look over each home in the link so we can focus on assisting you with the properties that genuinely match your needs.',
  },
  {
    id: 'pn_2',
    render: () =>
      'PLEASE NOTE: Be sure to review the listings yourself first—knowing which homes truly appeal to you allows our team to support you with the right options.',
  },
  {
    id: 'pn_3',
    render: () =>
      'PLEASE NOTE: We kindly ask that you go through the properties personally so we can give you accurate help on the homes that actually fit what you want.',
  },
  {
    id: 'pn_4',
    render: () =>
      'PLEASE NOTE: Please spend a moment reviewing the selection on your own first. That way, we can assist you cleanly with the specific homes that suit your household best.',
  },
  {
    id: 'pn_5',
    render: () =>
      'PLEASE NOTE: Make sure to inspect the homes directly through the link above—personal review helps our team guide you toward residences that genuinely align with your goals.',
  },
  {
    id: 'pn_6',
    render: () =>
      'PLEASE NOTE: Please take time to check out each listing personally before deciding next steps, so our team can assist you meaningfully with properties that truly fit.',
  },
  {
    id: 'pn_7',
    render: () =>
      'PLEASE NOTE: Review the homes at your own pace first so you can tell which layouts and locations work best for you—we want to help you move forward on options that genuinely fit.',
  },
  {
    id: 'pn_8',
    render: () =>
      'PLEASE NOTE: Kindly look through every listing yourself—once you have seen the photos and details firsthand, we can assist much more effectively with the right fit.',
  },
  {
    id: 'pn_9',
    render: () =>
      'PLEASE NOTE: Take an unhurried look through the curated homes so you know firsthand which ones match your lifestyle and budget, allowing us to assist you appropriately.',
  },
  {
    id: 'pn_10',
    render: () =>
      'PLEASE NOTE: Please go over the collection personally—reviewing the details yourself ensures we focus our support on the homes that truly work for you.',
  },
  {
    id: 'pn_11',
    render: () =>
      'PLEASE NOTE: Before deciding on any next steps, please check out each listing yourself so our leasing team can assist you around your top choices.',
  },
  {
    id: 'pn_12',
    render: () =>
      'PLEASE NOTE: Kindly take a moment to inspect the photos, pricing, and layouts firsthand so we can help you effectively with homes that really match.',
  },
  {
    id: 'pn_13',
    render: () =>
      'PLEASE NOTE: Doing a quick personal walkthrough of the listings first lets our team tailor our support to the properties that genuinely interest you.',
  },
  {
    id: 'pn_14',
    render: () =>
      'PLEASE NOTE: Be sure to look over the details and photos for each house personally—knowing your real preferences helps us assist you properly.',
  },
  {
    id: 'pn_15',
    render: () =>
      'PLEASE NOTE: Take your time going through every home in that link personally so we can give focused assistance on your strongest matches.',
  },
  {
    id: 'pn_16',
    render: () =>
      'PLEASE NOTE: We always recommend reviewing the listings directly first; once you confirm which residences fit best, we can assist cleanly from there.',
  },
];

// Each variant strictly covers BOTH:
// (1) Applying directly via the listing on Choice Properties website
// (2) Reaching out with questions / assistance, including help toward tours/viewings
// WITHOUT guaranteeing tours, promising approval, quoting deposits, or requiring prior contact.
const ACTION_PATHS_VARIANTS: VariantOption[] = [
  {
    id: 'act_1',
    render: () =>
      'Whenever a home stands out as a great match, you can submit your rental application directly on that listing through the Choice Properties website. If you have questions first or want help coordinating next steps—including viewing or tour arrangements once your review is underway—feel free to message our team anytime.',
  },
  {
    id: 'act_2',
    render: () =>
      'If you spot a residence you are ready to pursue, you are welcome to apply right from its listing page on the Choice Properties site. Should any questions come up, or if you would like guidance on next steps toward scheduling a tour or viewing, simply reply back to us here.',
  },
  {
    id: 'act_3',
    render: () =>
      'Once you find a property that feels right, you can move forward by completing an application directly on the listing page at Choice Properties. Prefer to talk through details first? Reach out anytime—we are glad to answer questions and help coordinate viewing or tour next steps.',
  },
  {
    id: 'act_4',
    render: () =>
      'To pursue any home in this collection, you can apply directly inside the listing on our Choice Properties website. You are also always welcome to contact us with questions about a property or to get assistance with touring and viewing steps.',
  },
  {
    id: 'act_5',
    render: () =>
      'See one that catches your eye? You can start your application directly from the listing on Choice Properties whenever you are ready. Or, if you would like answers to any questions or support around viewing and tour options first, just reach out to our team.',
  },
  {
    id: 'act_6',
    render: () =>
      'When a home checks your boxes, go ahead and apply straight through that property listing on the Choice Properties platform. If you would rather ask questions beforehand or need help understanding how viewing and tour coordination works, our team is happy to assist.',
  },
  {
    id: 'act_7',
    render: () =>
      'You can submit your application directly through the listing on the Choice Properties website as soon as a home feels like the right fit. Alternatively, message us whenever you need clarification, property guidance, or assistance with next steps for a viewing or tour.',
  },
  {
    id: 'act_8',
    render: () =>
      'Ready to take action on one of these homes? Applying takes place directly on the listing via Choice Properties. And if you need help along the way—whether checking home details or navigating viewing and tour steps—do not hesitate to connect with us.',
  },
  {
    id: 'act_9',
    render: () =>
      'Should a listing match what you need, you can proceed straight to the application on its Choice Properties listing page. If anything is unclear or you want assistance regarding property questions and viewing or tour steps, please reach out anytime.',
  },
  {
    id: 'act_10',
    render: () =>
      'Feel free to apply directly through any listing page on Choice Properties once you find a home you like. Whenever you want extra support—from general questions to help navigating next steps for tours and viewings—our leasing team is right here for you.',
  },
  {
    id: 'act_11',
    render: () =>
      'If one of these residences feels like the right match, you can complete an application directly on its Choice Properties listing page. Have questions first or want assistance preparing for a viewing or tour? Just write us back anytime.',
  },
  {
    id: 'act_12',
    render: () =>
      'Whenever you discover a home you love, go ahead and submit your application straight from that property page on Choice Properties. Should you need clarification or help with viewing and tour arrangements first, our team is happy to help.',
  },
  {
    id: 'act_13',
    render: () =>
      'You are welcome to start an application right inside any listing on the Choice Properties website as soon as a home stands out. If you would like more details beforehand or assistance navigating tour and viewing steps, simply contact us.',
  },
  {
    id: 'act_14',
    render: () =>
      'Once a property checks all your boxes, applying happens directly on that listing via Choice Properties. And whenever questions come up—or if you want help coordinating next steps toward a tour or viewing—please message us anytime.',
  },
  {
    id: 'act_15',
    render: () =>
      'Found a residence that fits what you want? You can apply straight on the Choice Properties listing page at your convenience. Reach out to our team too if you need property answers or support around viewing and tour steps.',
  },
  {
    id: 'act_16',
    render: () =>
      'Any time you are ready to move ahead on a house, simply submit your rental application directly from its page on Choice Properties. Prefer to ask questions first or review viewing and tour steps with someone? Connect with us anytime.',
  },
];

const TECH_HELP_VARIANTS: VariantOption[] = [
  {
    id: 'tech_1',
    render: () =>
      'If the link fails to load, displays blank, or gives you any trouble opening on your device, let us know right away so we can troubleshoot or send a fresh copy.',
  },
  {
    id: 'tech_2',
    render: () =>
      'Should you run into any technical issue opening the link or viewing the photos, just message us back and we will promptly get it working for you.',
  },
  {
    id: 'tech_3',
    render: () =>
      'Having any difficulty getting the link to load properly on your phone or computer? Reach out immediately and our team will gladly assist.',
  },
  {
    id: 'tech_4',
    render: () =>
      'If anything prevents the collection link from opening cleanly on your screen, reply to let us know so we can help resolve it quickly.',
  },
  {
    id: 'tech_5',
    render: () =>
      'Should the page fail to open or show an error when you tap the link, tell us right away—we will make sure you get smooth access.',
  },
  {
    id: 'tech_6',
    render: () =>
      'If you notice any loading glitch or technical hiccup when opening your link, simply drop us a quick note and we will sort it out for you.',
  },
  {
    id: 'tech_7',
    render: () =>
      'In case the link does not open as expected on your browser or phone, message us right away so we can help fix access.',
  },
  {
    id: 'tech_8',
    render: () =>
      'Let us know immediately if you run into any loading or display issue with the link so our team can resend or assist right away.',
  },
  {
    id: 'tech_9',
    render: () =>
      'If the link appears broken or unresponsive on your device at any point, please notify us promptly and we will take care of it.',
  },
  {
    id: 'tech_10',
    render: () =>
      'Should you experience any technical difficulty accessing the homes through that URL, reach right back out so we can assist immediately.',
  },
  {
    id: 'tech_11',
    render: () =>
      'If the page stalls, fails to render, or shows an access hiccup on your phone, just reply so our team can resend a clean link.',
  },
  {
    id: 'tech_12',
    render: () =>
      'Encountering a blank screen or trouble opening the gallery link? Message us right away and we will troubleshoot access promptly.',
  },
  {
    id: 'tech_13',
    render: () =>
      'Should anything block the collection from loading smoothly on your device, let us know immediately so we can get it resolved.',
  },
  {
    id: 'tech_14',
    render: () =>
      'If that link acts up or refuses to open cleanly in your browser, please reply right back and we will fix it for you.',
  },
  {
    id: 'tech_15',
    render: () =>
      'Let us know right away if you experience any technical issue loading photos or viewing the page, and we will help immediately.',
  },
  {
    id: 'tech_16',
    render: () =>
      'Having trouble loading the residences through your browser? Drop us a quick reply so our team can assist right away.',
  },
];

const CLOSING_VARIANTS: VariantOption[] = [
  { id: 'cl_1', render: () => 'Warm regards,\nChoice Properties Leasing Team' },
  { id: 'cl_2', render: () => 'We look forward to helping you find your next home — Choice Properties.' },
  { id: 'cl_3', render: () => 'Best wishes on your search,\nChoice Properties' },
  { id: 'cl_4', render: () => 'Here whenever you need us,\nChoice Properties Team' },
  { id: 'cl_5', render: () => 'Wishing you a smooth home search — the Choice Properties team.' },
  { id: 'cl_6', render: () => 'Thank you for choosing Choice Properties. We are glad to help every step of the way.' },
  { id: 'cl_7', render: () => 'Sincerely,\nChoice Properties Residential Leasing' },
  { id: 'cl_8', render: () => 'Talk soon,\nYour Choice Properties Team' },
  { id: 'cl_9', render: () => 'Appreciate the opportunity to assist you — Choice Properties.' },
  { id: 'cl_10', render: () => 'Kindly,\nChoice Properties Support & Leasing' },
  { id: 'cl_11', render: () => 'All the best,\nChoice Properties Leasing Advisors' },
  { id: 'cl_12', render: () => 'Happy house hunting — the Choice Properties team.' },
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
