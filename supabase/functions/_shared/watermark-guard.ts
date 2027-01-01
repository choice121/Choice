// ============================================================
// Choice Properties — Automated 3-Layer Watermark Guard
//
// Layer 1 ($0): Corporate & Brokerage Blocklist on listing metadata
//               (broker/agent/attribution/description).
// Layer 2 (AI): Gemini Vision Multi-Image Scan on up to 4 strategic
//               photos per listing ([0, 1, mid/2, last]) in ONE call.
//               - If 2+ sampled photos carry persistent overlays
//                 (corporate_logo / mls_stamp / diagonal_text), holds
//                 entire property as 'watermarked' (needs_review).
//               - If isolated scam_banner / promo_graphic / single badge
//                 appears while gallery stays >= minCleanPhotos, strips
//                 ONLY those slide URLs cleanly ('cleaned_slides').
// Layer 3 (Auto): Self-learning corporate blocklist updates in
//                 pipeline.watermark_brand_blocklist (blocks brand
//                 automatically once detection_count >= 2).
// ============================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  generateTextWithGeminiPool,
  type GeminiContentPart,
} from './gemini-enrichment-pool.ts';
import { isSafePublicHttpsUrl } from './property-validation.ts';

export type WatermarkVerdict =
  | 'clean'
  | 'cleaned_slides'
  | 'reject_watermarked'
  | 'skipped_disabled'
  | 'error_fail_open';

export type WatermarkKind =
  | 'none'
  | 'corporate_logo'
  | 'mls_stamp'
  | 'diagonal_text'
  | 'scam_banner'
  | 'promo_graphic';

export interface SamplePhotoFinding {
  index: number;
  url: string;
  has_watermark: boolean;
  kind: WatermarkKind;
  brand_seen: string | null;
  confidence: number;
}

export interface WatermarkScreenResult {
  ok: boolean;
  verdict: WatermarkVerdict;
  watermark_status: 'clean' | 'cleaned_slides' | 'watermarked' | 'unchecked';
  brand: string | null;
  reason: string | null;
  layer_stopped_at: 0 | 1 | 2;
  cleaned_urls: string[];
  removed_urls: string[];
  findings: SamplePhotoFinding[];
  scanned_count: number;
  model_used: string | null;
  error: string | null;
}

export interface BlocklistEntry {
  brand_name_norm: string;
  display_name: string;
  detection_count: number;
  blocked: boolean;
}

const GENERIC_NON_BRANDS = new Set([
  'none',
  'unknown',
  'mls',
  'zillow',
  'trulia',
  'hotpads',
  'apartments',
  'realtor',
  'for rent',
  'for_rent',
  'owner',
  'landlord',
  'na',
  'n/a',
]);

export function normalizeBrandName(raw: unknown): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(?:llc|inc|corp|ltd|co|company|management|properties|realty|group)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function rawNorm(raw: unknown): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractOrderedUrlStrings(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    const s = raw.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = s.split(/[\r\n,]+/);
      }
    } else {
      list = s.split(/[\r\n,]+/);
    }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    let u = '';
    if (typeof item === 'string') u = item.trim();
    else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      u = String(o.url || o.src || o.href || '').trim();
    }
    if (!u || seen.has(u)) continue;
    if (!isSafePublicHttpsUrl(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

export function pickSamplePhotoIndices(total: number, maxSamples = 4): number[] {
  if (total <= 0) return [];
  if (total <= maxSamples) return Array.from({ length: total }, (_, i) => i);
  const candidates = [
    0,
    1,
    total >= 5 ? Math.floor(total / 2) : 2,
    total - 1,
  ];
  const unique: number[] = [];
  for (const idx of candidates) {
    if (idx >= 0 && idx < total && !unique.includes(idx)) unique.push(idx);
  }
  for (let i = 2; i < total && unique.length < maxSamples; i++) {
    if (!unique.includes(i)) unique.push(i);
  }
  return unique.slice(0, maxSamples);
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function fetchImageAsInlinePart(url: string): Promise<{ mimeType: string; data: string } | null> {
  if (!isSafePublicHttpsUrl(url)) return null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ChoicePropertiesBot/1.0)',
        Accept: 'image/jpeg,image/webp,image/png,image/*;q=0.8',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const ct = String(res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!ct.startsWith('image/')) {
      await res.body?.cancel();
      return null;
    }
    const mimeType = ct === 'image/jpg' ? 'image/jpeg' : ct;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 1024 || buf.byteLength > 3_500_000) {
      return null;
    }
    return {
      mimeType,
      data: uint8ToBase64(new Uint8Array(buf)),
    };
  } catch {
    return null;
  }
}

export async function isWatermarkGuardEnabled(adminClient: SupabaseClient): Promise<boolean> {
  try {
    const { data } = await adminClient
      .from('copilot_reminder_state')
      .select('watermark_guard_enabled')
      .eq('id', 'default')
      .maybeSingle();
    return data?.watermark_guard_enabled !== false;
  } catch {
    return true;
  }
}

export async function loadWatermarkBlocklist(adminClient: SupabaseClient): Promise<BlocklistEntry[]> {
  try {
    const { data } = await adminClient
      .schema('pipeline')
      .from('watermark_brand_blocklist')
      .select('brand_name_norm, display_name, detection_count, blocked')
      .eq('blocked', true)
      .order('detection_count', { ascending: false })
      .limit(200);
    return Array.isArray(data) ? (data as BlocklistEntry[]) : [];
  } catch {
    return [];
  }
}

export async function recordDetectedWatermarkBrand(
  adminClient: SupabaseClient,
  brandSeen: string | null | undefined,
): Promise<boolean> {
  const display = String(brandSeen || '').trim().slice(0, 80);
  if (!display || display.length < 3) return false;
  const fullNorm = rawNorm(display);
  const coreNorm = normalizeBrandName(display);
  if (!fullNorm || GENERIC_NON_BRANDS.has(fullNorm) || GENERIC_NON_BRANDS.has(coreNorm)) {
    return false;
  }
  const key = fullNorm.length >= 4 ? fullNorm : coreNorm;
  if (!key || key.length < 3) return false;
  try {
    const { data: existing } = await adminClient
      .schema('pipeline')
      .from('watermark_brand_blocklist')
      .select('id, detection_count, blocked')
      .eq('brand_name_norm', key)
      .maybeSingle();
    const nowIso = new Date().toISOString();
    if (existing) {
      const nextCount = Number(existing.detection_count || 1) + 1;
      const shouldBlock = existing.blocked === true || nextCount >= 2;
      await adminClient
        .schema('pipeline')
        .from('watermark_brand_blocklist')
        .update({
          detection_count: nextCount,
          blocked: shouldBlock,
          last_seen_at: nowIso,
        })
        .eq('id', existing.id);
      return shouldBlock;
    }
    await adminClient
      .schema('pipeline')
      .from('watermark_brand_blocklist')
      .insert({
        brand_name_norm: key,
        display_name: display,
        detection_count: 1,
        blocked: false,
        source: 'gemini_vision_auto',
        notes: 'Auto-recorded from Zillow photo watermark scan; auto-blocks on 2nd detection.',
        last_seen_at: nowIso,
      });
    return false;
  } catch {
    return false;
  }
}

function asObj(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === 'string' && v.trim().startsWith('{')) {
    try {
      const p = JSON.parse(v);
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      // ignore
    }
  }
  return {};
}

export function checkMetadataWatermarkRisk(
  row: Record<string, unknown>,
  blocklist: BlocklistEntry[],
): { blocked: boolean; brand: string | null; matchedField: string | null } {
  if (!blocklist.length) return { blocked: false, brand: null, matchedField: null };
  const srp = asObj(row.source_raw_payload);
  const od = asObj(row.original_data);
  const attrSrp = asObj(srp.attributionInfo);
  const attrOd = asObj(od.attributionInfo);
  const desc = String(row.original_description || row.description || '').slice(0, 1200);

  const candidates: Array<{ field: string; text: string }> = [
    { field: 'poster_company_name', text: String(row.poster_company_name || '') },
    { field: 'broker_name', text: String(row.broker_name || '') },
    { field: 'agent_name', text: String(row.agent_name || '') },
    { field: 'attribution.brokerName', text: String(attrSrp.brokerName || attrOd.brokerName || '') },
    { field: 'attribution.agentName', text: String(attrSrp.agentName || attrOd.agentName || '') },
    { field: 'attribution.mlsName', text: String(attrSrp.mlsName || attrOd.mlsName || '') },
    { field: 'description', text: desc },
  ];

  for (const item of candidates) {
    const norm = rawNorm(item.text);
    if (!norm || norm.length < 3) continue;
    for (const entry of blocklist) {
      const bNorm = entry.brand_name_norm;
      if (!bNorm || bNorm.length < 4) continue;
      if (norm === bNorm || norm.includes(bNorm)) {
        return { blocked: true, brand: entry.display_name, matchedField: item.field };
      }
    }
  }
  return { blocked: false, brand: null, matchedField: null };
}

function parseJsonResponse(raw: string): Record<string, unknown> | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    const p = JSON.parse(cleaned);
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const p = JSON.parse(cleaned.slice(start, end + 1));
        return p && typeof p === 'object' ? (p as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function screenPropertyWatermarks(
  adminClient: SupabaseClient,
  row: Record<string, unknown>,
  opts: {
    imageUrls?: string[];
    blocklist?: BlocklistEntry[];
    minCleanPhotos?: number;
    strictMode?: 'strip_or_reject' | 'reject_any';
    maxSamples?: number;
  } = {},
): Promise<WatermarkScreenResult> {
  const urls = Array.isArray(opts.imageUrls) && opts.imageUrls.length > 0
    ? opts.imageUrls
    : extractOrderedUrlStrings(row.original_image_urls);

  const minCleanPhotos = Math.max(1, opts.minCleanPhotos ?? 4);
  const strictMode = opts.strictMode === 'reject_any' ? 'reject_any' : 'strip_or_reject';

  if (urls.length === 0) {
    return {
      ok: true,
      verdict: 'clean',
      watermark_status: 'unchecked',
      brand: null,
      reason: null,
      layer_stopped_at: 0,
      cleaned_urls: [],
      removed_urls: [],
      findings: [],
      scanned_count: 0,
      model_used: null,
      error: null,
    };
  }

  // Fast-path if already cleanly checked
  if (row.watermark_status === 'clean' || row.watermark_status === 'cleaned_slides') {
    return {
      ok: true,
      verdict: row.watermark_status === 'cleaned_slides' ? 'cleaned_slides' : 'clean',
      watermark_status: row.watermark_status,
      brand: typeof row.watermark_brand === 'string' ? row.watermark_brand : null,
      reason: null,
      layer_stopped_at: 0,
      cleaned_urls: urls,
      removed_urls: [],
      findings: [],
      scanned_count: 0,
      model_used: null,
      error: null,
    };
  }

  // Layer 1: Metadata & Brand Blocklist check ($0)
  const blocklist = opts.blocklist ?? await loadWatermarkBlocklist(adminClient);
  const metaCheck = checkMetadataWatermarkRisk(row, blocklist);
  if (metaCheck.blocked) {
    return {
      ok: true,
      verdict: 'reject_watermarked',
      watermark_status: 'watermarked',
      brand: metaCheck.brand,
      reason: `watermark_blocklist:${metaCheck.brand}`,
      layer_stopped_at: 1,
      cleaned_urls: urls,
      removed_urls: urls,
      findings: [],
      scanned_count: 0,
      model_used: null,
      error: null,
    };
  }

  // Layer 2: Sample up to 4 strategic photos and inspect via ONE Gemini Vision call
  const sampleIndices = pickSamplePhotoIndices(urls.length, opts.maxSamples ?? 4);
  const fetched = await Promise.all(
    sampleIndices.map(async (idx) => {
      const part = await fetchImageAsInlinePart(urls[idx]);
      return { idx, url: urls[idx], part };
    }),
  );
  const readable = fetched.filter((x): x is { idx: number; url: string; part: { mimeType: string; data: string } } => Boolean(x.part));

  if (readable.length === 0) {
    return {
      ok: true,
      verdict: 'error_fail_open',
      watermark_status: 'unchecked',
      brand: null,
      reason: null,
      layer_stopped_at: 2,
      cleaned_urls: urls,
      removed_urls: [],
      findings: [],
      scanned_count: 0,
      model_used: null,
      error: 'no_sample_images_downloaded',
    };
  }

  const parts: GeminiContentPart[] = [
    {
      text: [
        'Inspect each rental property photo for digital watermarks, corporate overlays, or non-property promo slides.',
        'Mark has_watermark=true ONLY for DIGITAL overlays or graphic slides such as:',
        '- "corporate_logo": Overlaid property management, brokerage, or Zillow/PM corner logo or banner added onto the image (e.g., Progress Residential, Invitation Homes, FirstKey, AMH, HomeRiver, Realtor logos).',
        '- "mls_stamp": Overlaid MLS watermark, copyright stamp, photographer logo, or website URL text across corner/bottom.',
        '- "diagonal_text": Diagonal or tiled text/watermark across the photo.',
        '- "scam_banner": A warning/scam/application-instruction graphic slide instead of a real room/house photo.',
        '- "promo_graphic": A pure marketing graphic, logo card, floor-plan promo card, or text advertisement slide.',
        'Do NOT flag real physical objects inside the photograph (such as street signs, yard signs far away, TV screens, or mailbox numbers) as watermarks.',
        'Return STRICT JSON ONLY: {"items":[{"idx":0,"has_watermark":false,"kind":"none","brand_seen":null,"confidence":0.95}]}.',
        `Valid kinds: "none", "corporate_logo", "mls_stamp", "diagonal_text", "scam_banner", "promo_graphic". Analyze all ${readable.length} images carefully.`,
      ].join('\n'),
    },
  ];

  for (const item of readable) {
    parts.push({ text: `Photo idx=${item.idx}:` });
    parts.push({ inlineData: item.part });
  }

  const aiRes = await generateTextWithGeminiPool(adminClient, {
    contents: [{ role: 'user', parts }],
    temperature: 0.05,
    maxOutputTokens: 700,
    responseMimeType: 'application/json',
    preferredModel: 'gemini-3.5-flash-lite',
    timeoutMs: 18000,
    minLength: 10,
  });

  if (!aiRes.ok || !aiRes.text) {
    return {
      ok: true,
      verdict: 'error_fail_open',
      watermark_status: 'unchecked',
      brand: null,
      reason: null,
      layer_stopped_at: 2,
      cleaned_urls: urls,
      removed_urls: [],
      findings: [],
      scanned_count: readable.length,
      model_used: aiRes.model,
      error: aiRes.error || 'gemini_vision_unavailable',
    };
  }

  const parsed = parseJsonResponse(aiRes.text);
  const rawItems = Array.isArray(parsed?.items) ? (parsed.items as Array<Record<string, unknown>>) : [];
  const validKinds = new Set<WatermarkKind>([
    'none',
    'corporate_logo',
    'mls_stamp',
    'diagonal_text',
    'scam_banner',
    'promo_graphic',
  ]);

  const byIdx = new Map<number, Record<string, unknown>>();
  for (const it of rawItems) {
    const idxNum = Number(it?.idx);
    if (Number.isFinite(idxNum)) byIdx.set(idxNum, it);
  }

  const findings: SamplePhotoFinding[] = readable.map((r) => {
    const match = byIdx.get(r.idx);
    const kindRaw = String(match?.kind || 'none').trim() as WatermarkKind;
    const kind: WatermarkKind = validKinds.has(kindRaw) ? kindRaw : 'none';
    const conf = Number.isFinite(Number(match?.confidence)) ? Number(match?.confidence) : 0.75;
    const hasWm = Boolean(match?.has_watermark === true && kind !== 'none' && conf >= 0.55);
    const brandRaw = typeof match?.brand_seen === 'string' && match.brand_seen.trim()
      ? match.brand_seen.trim().slice(0, 80)
      : null;
    const cleanBrand = brandRaw && !GENERIC_NON_BRANDS.has(brandRaw.toLowerCase()) ? brandRaw : null;
    return {
      index: r.idx,
      url: r.url,
      has_watermark: hasWm,
      kind: hasWm ? kind : 'none',
      brand_seen: hasWm ? cleanBrand : null,
      confidence: conf,
    };
  });

  const flagged = findings.filter((f) => f.has_watermark);
  if (flagged.length === 0) {
    return {
      ok: true,
      verdict: 'clean',
      watermark_status: 'clean',
      brand: null,
      reason: null,
      layer_stopped_at: 2,
      cleaned_urls: urls,
      removed_urls: [],
      findings,
      scanned_count: readable.length,
      model_used: aiRes.model,
      error: null,
    };
  }

  const detectedBrand = flagged.map((f) => f.brand_seen).find(Boolean) || null;
  const persistentCount = flagged.filter((f) =>
    f.kind === 'corporate_logo' || f.kind === 'mls_stamp' || f.kind === 'diagonal_text'
  ).length;
  const hasDiagonal = flagged.some((f) => f.kind === 'diagonal_text');

  // Decide between stripping isolated bad slides vs rejecting the whole listing
  const shouldRejectWhole =
    strictMode === 'reject_any' ||
    persistentCount >= 2 ||
    hasDiagonal ||
    (persistentCount === 1 && readable.length <= 2);

  if (shouldRejectWhole) {
    if (detectedBrand) {
      await recordDetectedWatermarkBrand(adminClient, detectedBrand);
    }
    return {
      ok: true,
      verdict: 'reject_watermarked',
      watermark_status: 'watermarked',
      brand: detectedBrand,
      reason: `watermark_detected:${detectedBrand || flagged[0].kind}`,
      layer_stopped_at: 2,
      cleaned_urls: urls,
      removed_urls: flagged.map((f) => f.url),
      findings,
      scanned_count: readable.length,
      model_used: aiRes.model,
      error: null,
    };
  }

  // Otherwise strip ONLY the flagged slides (e.g. promo_graphic / scam_banner or single isolated badge)
  const removeSet = new Set(flagged.map((f) => f.url));
  const cleanedUrls = urls.filter((u) => !removeSet.has(u));
  if (cleanedUrls.length < Math.min(minCleanPhotos, urls.length > 0 ? 1 : 0) || cleanedUrls.length === 0) {
    return {
      ok: true,
      verdict: 'reject_watermarked',
      watermark_status: 'watermarked',
      brand: detectedBrand,
      reason: 'watermarked_slides_left_insufficient_clean_photos',
      layer_stopped_at: 2,
      cleaned_urls: cleanedUrls,
      removed_urls: Array.from(removeSet),
      findings,
      scanned_count: readable.length,
      model_used: aiRes.model,
      error: null,
    };
  }

  return {
    ok: true,
    verdict: 'cleaned_slides',
    watermark_status: 'cleaned_slides',
    brand: detectedBrand,
    reason: null,
    layer_stopped_at: 2,
    cleaned_urls: cleanedUrls,
    removed_urls: Array.from(removeSet),
    findings,
    scanned_count: readable.length,
    model_used: aiRes.model,
    error: null,
  };
}
