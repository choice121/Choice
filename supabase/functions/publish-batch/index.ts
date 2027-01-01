// ============================================================
// Choice Properties — publish-batch Edge Function
// Phase 8: Batch-scoped isolated publishing, partial-success
// recovery, canonical property reuse across sibling batches,
// single batch #share={token} generation, and inline verification.
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders, corsResponse } from '../_shared/cors.ts';
import { mintShareToken, sanitizeMaintenanceFactsRawForClient } from '../_shared/batch-publishing.ts';
import { sanitizeMaintenanceProfileForClient } from '../_shared/maintenance-profile.ts';
import { runBatchVerification } from '../_shared/batch-verifier.ts';
import {
  detectLateInstruction,
  generateAndPersistClientMessage,
} from '../_shared/client-message-generator.ts';
import { verifyBatchWorkerLease } from '../_shared/worker-lease.ts';
import { extractFromNextData } from '../_shared/zillow-extract.ts';
import { fetchApifyWithFailover, resolveUnifiedKeyPool } from '../_shared/apify-key-pool.ts';
import { calculatePropertyRent, normalizeAndValidatePricingConfig } from '../_shared/pricing-engine.ts';
import {
  STANDARD_APPLICATION_FEE,
  assignBatchRotation,
  sanitizeApplicationFeeDisplay,
  sanitizeClientCue,
  sanitizeDepositPolicy,
} from '../_shared/terms-policy.ts';

const PUBLIC_SITE_BASE = 'https://choice-properties-site.pages.dev';

function isAllowedZillowUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' && /^(?:www\.)?zillow\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function verifyLiveZillowRental(
  adminClient: ReturnType<typeof createClient>,
  sourceUrl: string,
): Promise<{ ok: boolean; liveRent?: number; via?: string; error?: string }> {
  if (!isAllowedZillowUrl(sourceUrl)) {
    return { ok: false, error: 'dual_listed_invalid_zillow_url' };
  }

  // 1. Fast direct __NEXT_DATA__ live check first
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const html = await res.text();
      const extracted = extractFromNextData(html) as Record<string, unknown>;
      if (extracted && !extracted._error) {
        const st = String(extracted.source_status || '').toUpperCase();
        const rent = Number(extracted.monthly_rent);
        if (st === 'FOR_RENT' && Number.isFinite(rent) && rent > 0 && rent < 50000) {
          return { ok: true, liveRent: Math.round(rent), via: 'zillow_live_html' };
        }
        if (st && st !== 'FOR_RENT') {
          return { ok: false, error: `dual_listed_not_for_rent_live:${st}` };
        }
      }
    } else {
      await res.body?.cancel();
    }
  } catch {
    // Fall back to Apify detail verification
  }

  // 2. Apify Zillow detail fallback if direct Zillow HTML is bot-challenged
  try {
    const pool = await resolveUnifiedKeyPool(adminClient);
    if (!pool.usableKeys.length) {
      return { ok: false, error: 'dual_listed_live_check_unavailable_no_apify_keys' };
    }
    const apifyRes = await fetchApifyWithFailover({
      adminClient,
      path: '/acts/maxcopell~zillow-detail-scraper/run-sync-get-dataset-items?timeout=30&memory=512',
      method: 'POST',
      keys: pool.usableKeys,
      selectionSeed: sourceUrl,
      recordUseOnSuccess: true,
      body: {
        startUrls: [{ url: sourceUrl }],
        propertyStatus: 'FOR_RENT',
      },
    });
    if (apifyRes.ok && Array.isArray(apifyRes.data) && apifyRes.data.length > 0) {
      const item = apifyRes.data[0] as Record<string, unknown>;
      const st = String(item.homeStatus || item.listingStatus || '').toUpperCase();
      const rawP = item.unformattedPrice ?? item.price;
      const rent = typeof rawP === 'number'
        ? rawP
        : Number(String(rawP || '').replace(/[^0-9.]/g, ''));
      if ((!st || st.includes('RENT')) && Number.isFinite(rent) && rent > 0 && rent < 50000) {
        return { ok: true, liveRent: Math.round(rent), via: 'apify_zillow_detail' };
      }
      return { ok: false, error: `dual_listed_not_for_rent_apify:${st || 'unknown'}` };
    }
  } catch (err) {
    return { ok: false, error: `dual_listed_live_check_error:${err instanceof Error ? err.message : 'unknown'}` };
  }

  return { ok: false, error: 'dual_listed_live_check_failed' };
}

function triggerNonBlockingPlacesEnrichment(
  supabaseUrl: string,
  serviceKey: string,
  propertyIds: string[],
  enableApifyPlaces = false,
): void {
  if (!propertyIds.length) return;
  const importSecret = Deno.env.get('SHORTCUT_IMPORT_SECRET') || Deno.env.get('IMPORT_SECRET') || '';
  const job = fetch(`${supabaseUrl}/functions/v1/property-location`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${serviceKey}`,
      ...(importSecret ? { 'x-import-secret': importSecret } : {}),
    },
    body: JSON.stringify({
      ...(enableApifyPlaces
        ? { action: 'enrich_google_places', mode: 'publish_enrich' }
        : { action: 'warmup_geoapify', mode: 'geoapify_baseline' }),
      property_ids: propertyIds,
    }),
  })
    .then((r) => r.body?.cancel())
    .catch((err) => {
      console.warn('[publish-batch] Non-blocking places enrich failed:', err instanceof Error ? err.message : String(err));
    });

  const edgeRuntime = (globalThis as unknown as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  if (edgeRuntime && typeof edgeRuntime.waitUntil === 'function') {
    edgeRuntime.waitUntil(job);
  }
}

interface AdminAuthResult {
  ok: boolean;
  status: number;
  error?: string;
  userId?: string | null;
  isHumanAdmin?: boolean;
}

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

async function verifyAdminOrService(
  req: Request,
  adminClient: ReturnType<typeof createClient>,
  supabaseUrl: string,
  serviceKey: string,
): Promise<AdminAuthResult> {
  const authHeader = req.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false, status: 401, error: 'admin_auth_required' };

  const token = match[1].trim();
  if (!token) return { ok: false, status: 401, error: 'admin_auth_required' };

  if (serviceKey && token === serviceKey) {
    return { ok: true, status: 200, userId: null, isHumanAdmin: false };
  }

  const { data: userData, error: authErr } = await adminClient.auth.getUser(token);
  if (!authErr && userData?.user) {
    const { data: adminRow, error: roleErr } = await adminClient
      .from('admin_roles')
      .select('user_id')
      .eq('user_id', userData.user.id)
      .maybeSingle();

    if (roleErr) return { ok: false, status: 500, error: 'admin_check_failed' };
    if (!adminRow) return { ok: false, status: 403, error: 'admin_required' };
    return { ok: true, status: 200, userId: userData.user.id, isHumanAdmin: true };
  }

  if (token.startsWith('eyJ')) {
    try {
      const checkRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: serviceKey,
        },
      });
      await checkRes.body?.cancel();
      if (checkRes.ok) {
        return { ok: true, status: 200, userId: null, isHumanAdmin: false };
      }
    } catch {
      // Fall through to 401
    }
  }

  return { ok: false, status: 401, error: 'invalid_session' };
}

async function resolveShareTtlDays(
  adminClient: ReturnType<typeof createClient>,
  policySetId: string | null,
): Promise<number> {
  try {
    let targetSetId = policySetId;
    if (!targetSetId) {
      const { data: activeSet } = await adminClient
        .from('policy_sets')
        .select('id')
        .eq('status', 'active')
        .order('version_number', { ascending: false })
        .limit(1)
        .maybeSingle();
      targetSetId = activeSet?.id || null;
    }
    if (!targetSetId) return 90;

    const { data: ruleRow } = await adminClient
      .from('policy_rules')
      .select('value_json')
      .eq('policy_set_id', targetSetId)
      .eq('rule_key', 'share_link_ttl_days')
      .eq('is_enabled', true)
      .maybeSingle();

    const raw = ruleRow?.value_json;
    const days = typeof raw === 'number'
      ? raw
      : typeof raw === 'object' && raw !== null && 'value' in raw
      ? Number((raw as Record<string, unknown>).value)
      : Number(raw);
    if (Number.isFinite(days) && days >= 1 && days <= 365) return Math.round(days);
  } catch {
    // Fallback to standard 90 days
  }
  return 90;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return corsResponse(origin);
  if (req.method !== 'POST') {
    return jsonResp({ ok: false, error: 'method_not_allowed' }, 405, origin);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!supabaseUrl || !serviceKey) {
    return jsonResp({ ok: false, error: 'missing_supabase_config' }, 503, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAdminOrService(req, adminClient, supabaseUrl, serviceKey);
  if (!auth.ok) {
    return jsonResp({ ok: false, error: auth.error }, auth.status, origin);
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonResp({ ok: false, error: 'invalid_json' }, 400, origin);
  }

  const rawBatchId = typeof body.batch_id === 'string' ? body.batch_id.replace(/^#/, '').trim() : '';
  if (!rawBatchId) {
    return jsonResp({ ok: false, error: 'batch_id_required' }, 400, origin);
  }

  const leaseCheck = await verifyBatchWorkerLease({
    adminClient,
    batchId: rawBatchId,
    req,
    body,
    isHumanAdmin: auth.isHumanAdmin,
  });
  if (!leaseCheck.ok) {
    return jsonResp(leaseCheck.body, leaseCheck.status, origin);
  }

  const limit = Math.min(Math.max(Number(body.limit) || 200, 1), 500);
  const visibilityOverride =
    typeof body.visibility === 'string' && ['private_placement', 'active'].includes(body.visibility.trim())
      ? body.visibility.trim()
      : null;
  const landlordId = typeof body.landlord_id === 'string' && body.landlord_id.trim() ? body.landlord_id.trim() : null;
  const shouldVerify = body.verify !== false;
  const checkLivePages = body.check_live_pages !== false;
  const checkMediaHead = body.check_media_head !== false;

  // 1. Load batch candidates
  const { data: candData, error: candErr } = await adminClient.rpc('pipeline_publish_batch_candidates', {
    p_batch_id: rawBatchId,
    p_limit: limit,
  });
  if (candErr) {
    return jsonResp({ ok: false, error: candErr.message }, 500, origin);
  }

  const candParsed = (typeof candData === 'string' ? JSON.parse(candData) : candData) as Record<string, unknown>;
  if (!candParsed?.ok) {
    const code = candParsed?.error === 'batch_not_found' ? 404 : 400;
    return jsonResp(candParsed || { ok: false, error: 'candidate_lookup_failed' }, code, origin);
  }

  const batchMeta = (candParsed.batch || {}) as Record<string, unknown>;
  const batchTaskConfig =
    batchMeta.task_config && typeof batchMeta.task_config === 'object' && !Array.isArray(batchMeta.task_config)
      ? (batchMeta.task_config as Record<string, unknown>)
      : {};
  const explicitPublicOverride =
    body.explicit_public_override === true ||
    body.allow_public_override === true ||
    batchTaskConfig.explicit_public_override === true;
  const effectiveVisibility = visibilityOverride || String(batchMeta.visibility || 'private_placement');

  if (effectiveVisibility === 'active' && !explicitPublicOverride) {
    return jsonResp({
      ok: false,
      error: 'public_visibility_override_required',
      batch_id: String(batchMeta.id || rawBatchId),
      message: 'Strict rule: every job must publish as private_placement unless the operator explicitly instructs public (active) publishing with explicit_public_override: true.',
    }, 403, origin);
  }

  if (
    effectiveVisibility === 'active' &&
    explicitPublicOverride &&
    (batchTaskConfig.explicit_public_override !== true || String(batchMeta.visibility || '') !== 'active')
  ) {
    const mergedTaskConfig = {
      ...batchTaskConfig,
      explicit_public_override: true,
      ...(typeof body.public_override_reason === 'string' && body.public_override_reason.trim()
        ? { public_override_reason: body.public_override_reason.trim() }
        : {}),
    };
    await adminClient
      .from('publishing_batches')
      .update({
        visibility: 'active',
        task_config: mergedTaskConfig,
      })
      .eq('id', String(batchMeta.id || rawBatchId));
  }

  const candidates = Array.isArray(candParsed.candidates)
    ? (candParsed.candidates as Array<Record<string, unknown>>)
    : [];

  if (candidates.length === 0) {
    return jsonResp({
      ok: false,
      error: 'no_candidates_in_batch',
      batch_id: rawBatchId,
    }, 400, origin);
  }

  // 1b. Load extended pipeline metadata (dual-listed status, source_url, pricing_status, original_monthly_rent)
  const candIds = candidates.map((c) => String(c.id || '')).filter(Boolean);
  const { data: extRows } = candIds.length
    ? await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('id, source, source_url, source_listing_id, address, is_dual_listed, rental_eligibility_status, monthly_rent, original_monthly_rent, security_deposit, deposit_policy, admin_fee, source_commercial_facts, pricing_status, pricing_method, last_priced_hash, watermark_status, watermark_brand, watermark_checked_at, watermark_removed_urls')
        .in('id', candIds)
    : { data: [] };
  const extById = new Map<string, Record<string, unknown>>();
  for (const r of (extRows || []) as Array<Record<string, unknown>>) {
    if (r.id) extById.set(String(r.id), r);
  }
  const batchClientCue = sanitizeClientCue(body.client_cue ?? batchTaskConfig.client_cue);
  const policySnapshot = assignBatchRotation(
    candidates.map((c) => {
      const pid = String(c.id || '');
      const e = extById.get(pid) || c;
      const sf = (e.source_commercial_facts && typeof e.source_commercial_facts === 'object')
        ? (e.source_commercial_facts as Record<string, unknown>)
        : {};
      return {
        id: pid,
        admin_fee: e.admin_fee != null ? Number(e.admin_fee) : null,
        monthly_rent: e.monthly_rent != null ? Number(e.monthly_rent) : null,
        hoa_min_12mo: sf.mentions_min_12mo_hoa_lease === true,
        source_no_evictions: sf.mentions_no_evictions === true,
      };
    }),
    batchClientCue,
  );

  // 1c. Batch-scoped Structured Pricing Enforcement (ONLY when batch has pricing_task_required: true)
  const pricingTaskRequired = batchTaskConfig.pricing_task_required === true || body.enforce_pricing === true;
  let validatedBatchPricing: ReturnType<typeof normalizeAndValidatePricingConfig> | null = null;
  if (pricingTaskRequired) {
    const rawPricingCfg =
      (body.pricing_config && typeof body.pricing_config === 'object' ? body.pricing_config : null) ||
      (batchTaskConfig.pricing_config && typeof batchTaskConfig.pricing_config === 'object' ? batchTaskConfig.pricing_config : null) ||
      (batchTaskConfig.pricing && typeof batchTaskConfig.pricing === 'object' ? batchTaskConfig.pricing : null) ||
      batchTaskConfig;
    validatedBatchPricing = normalizeAndValidatePricingConfig(rawPricingCfg as Record<string, unknown>);
    if (!validatedBatchPricing.ok || validatedBatchPricing.normalized.method === 'none') {
      return jsonResp({
        ok: false,
        error: 'pricing_clarification_required',
        batch_id: String(batchMeta.id || rawBatchId),
        message: validatedBatchPricing.message || 'This batch requires structured price adjustment rules (proportional_range with source_min < source_max and target_min <= target_max, fixed, or individual_map) before publishing.',
      }, 400, origin);
    }
  }

  // 2. Publish each property inside its own isolated DB transaction (partial-success safe)
  const results: Array<Record<string, unknown>> = [];
  const errors: Array<Record<string, unknown>> = [];
  const publishedPropertyIds: string[] = [];
  let publishedCount = 0;
  let failedCount = 0;
  const skippedCount = 0;

  for (const cand of candidates) {
    const pipelineId = String(cand.id || '');
    if (!pipelineId) continue;
    const ext = extById.get(pipelineId) || cand;

    // 2a. Dual-listed live Zillow verification (FOR_SALE listing with rental signal)
    const isDualListed = ext.is_dual_listed === true || ext.rental_eligibility_status === 'dual_listed_verify_rent';
    if (isDualListed && ext.rental_eligibility_status !== 'verified_for_rent') {
      const srcUrl = String(ext.source_url || '');
      const liveCheck = await verifyLiveZillowRental(adminClient, srcUrl);
      if (!liveCheck.ok || !liveCheck.liveRent) {
        failedCount++;
        const msg = liveCheck.error || 'dual_listed_live_check_failed';
        errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
        results.push({
          pipeline_id: pipelineId,
          ok: false,
          status: 'failed',
          title: cand.title || cand.address || pipelineId,
          error: msg,
        });
        await adminClient.rpc('pipeline_record_publish_failure', {
          p_batch_id: String(batchMeta.id || rawBatchId),
          p_pipeline_id: pipelineId,
          p_error: msg,
        });
        continue;
      }

      ext.original_monthly_rent = liveCheck.liveRent;
      ext.monthly_rent = liveCheck.liveRent;
      ext.rental_eligibility_status = 'verified_for_rent';
      const hasCustomDepPolicy = Boolean(sanitizeDepositPolicy(ext.deposit_policy));
      const hasExplicitZeroDep = ext.security_deposit !== null && ext.security_deposit !== undefined && Number(ext.security_deposit) === 0;
      const dualUpdate: Record<string, unknown> = {
        original_monthly_rent: liveCheck.liveRent,
        monthly_rent: liveCheck.liveRent,
        rental_eligibility_status: 'verified_for_rent',
        updated_at: new Date().toISOString(),
      };
      // Never overwrite an intentional $0 or custom deposit policy back to liveRent
      if (!hasCustomDepPolicy && !hasExplicitZeroDep) {
        dualUpdate.security_deposit = liveCheck.liveRent;
      }
      await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .update(dualUpdate)
        .eq('id', pipelineId);
    }

    // 2b. Batch-scoped structured pricing enforcement (opt-in only)
    if (pricingTaskRequired && validatedBatchPricing?.ok) {
      const priceCalc = await calculatePropertyRent(ext, validatedBatchPricing.normalized);
      if (priceCalc.pricing_status !== 'calculated' || !priceCalc.calculated_rent) {
        failedCount++;
        const msg = priceCalc.reason || `pricing_${priceCalc.pricing_status}`;
        await adminClient
          .schema('pipeline')
          .from('pipeline_properties')
          .update({
            pricing_status: priceCalc.pricing_status,
            needs_review: true,
            review_reason: msg,
            updated_at: new Date().toISOString(),
          })
          .eq('id', pipelineId);
        errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
        results.push({
          pipeline_id: pipelineId,
          ok: false,
          status: 'failed',
          title: cand.title || cand.address || pipelineId,
          error: msg,
        });
        await adminClient.rpc('pipeline_record_publish_failure', {
          p_batch_id: String(batchMeta.id || rawBatchId),
          p_pipeline_id: pipelineId,
          p_error: msg,
        });
        continue;
      }
      if (!priceCalc.idempotent_skip) {
        const hasCustomDepPolicy = Boolean(sanitizeDepositPolicy(ext.deposit_policy));
        const hasExplicitZeroDep = ext.security_deposit !== null && ext.security_deposit !== undefined && Number(ext.security_deposit) === 0;
        const priceUpdate: Record<string, unknown> = {
          original_monthly_rent: priceCalc.original_rent,
          monthly_rent: priceCalc.calculated_rent,
          pricing_status: 'calculated',
          pricing_method: priceCalc.method,
          last_priced_hash: priceCalc.config_hash,
          updated_at: new Date().toISOString(),
        };
        if (!hasCustomDepPolicy && !hasExplicitZeroDep) {
          priceUpdate.security_deposit = priceCalc.calculated_rent;
        }
        await adminClient
          .schema('pipeline')
          .from('pipeline_properties')
          .update(priceUpdate)
          .eq('id', pipelineId);
        cand.monthly_rent = priceCalc.calculated_rent;
        cand.pricing_method = priceCalc.method;
      }
    }

    if (cand.needs_review === true || String(cand.validation_status || 'pending') !== 'passed') {
      failedCount++;
      const msg = `validation_not_passed: ${String(cand.review_reason || cand.validation_status || 'pending')}`;
      errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
      results.push({
        pipeline_id: pipelineId,
        ok: false,
        status: 'failed',
        title: cand.title || cand.address || pipelineId,
        error: msg,
      });
      await adminClient.rpc('pipeline_record_publish_failure', {
        p_batch_id: String(batchMeta.id || rawBatchId),
        p_pipeline_id: pipelineId,
        p_error: msg,
      });
      continue;
    }

    try {
      const { data: pubRaw, error: pubErr } = await adminClient.rpc('pipeline_publish_for_batch', {
        p_batch_id: String(batchMeta.id || rawBatchId),
        p_pipeline_id: pipelineId,
        p_visibility: visibilityOverride,
        p_landlord_id: landlordId,
      });

      if (pubErr) {
        failedCount++;
        const msg = pubErr.message || 'rpc_publish_error';
        errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
        results.push({
          pipeline_id: pipelineId,
          ok: false,
          status: 'failed',
          title: cand.title || cand.address || pipelineId,
          error: msg,
        });
        await adminClient.rpc('pipeline_record_publish_failure', {
          p_batch_id: String(batchMeta.id || rawBatchId),
          p_pipeline_id: pipelineId,
          p_error: msg,
        });
        continue;
      }

      const pubRes = (typeof pubRaw === 'string' ? JSON.parse(pubRaw) : pubRaw) as Record<string, unknown>;
      if (!pubRes?.ok || !pubRes.property_id) {
        failedCount++;
        const msg = String(pubRes?.error || 'publish_validation_failed');
        errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
        results.push({
          pipeline_id: pipelineId,
          ok: false,
          status: 'failed',
          title: cand.title || cand.address || pipelineId,
          error: msg,
        });
        await adminClient.rpc('pipeline_record_publish_failure', {
          p_batch_id: String(batchMeta.id || rawBatchId),
          p_pipeline_id: pipelineId,
          p_error: msg,
        });
        continue;
      }

      publishedCount++;
      const propId = String(pubRes.property_id);
      if (!publishedPropertyIds.includes(propId)) {
        publishedPropertyIds.push(propId);
      }
      if (ext && (ext.watermark_status || ext.watermark_brand || ext.watermark_checked_at)) {
        try {
          await adminClient
            .from('properties')
            .update({
              watermark_status: ext.watermark_status || 'unchecked',
              watermark_brand: ext.watermark_brand || null,
              watermark_checked_at: ext.watermark_checked_at || null,
              watermark_removed_urls: Array.isArray(ext.watermark_removed_urls) ? ext.watermark_removed_urls : [],
            })
            .eq('id', propId);
        } catch {
          // Non-fatal watermark metadata sync
        }
      }
      results.push({
        pipeline_id: pipelineId,
        ok: true,
        status: 'published',
        title: cand.title || cand.address || pipelineId,
        property_id: propId,
        reused_canonical: Boolean(pubRes.reused_canonical),
        published_rent: pubRes.published_rent ?? cand.monthly_rent ?? null,
        pricing_method: cand.pricing_method ?? null,
        photo_count: pubRes.photo_count ?? null,
      });
    } catch (err) {
      failedCount++;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({ pipeline_id: pipelineId, address: cand.address || null, error: msg });
      results.push({
        pipeline_id: pipelineId,
        ok: false,
        status: 'failed',
        title: cand.title || cand.address || pipelineId,
        error: msg,
      });
      try {
        await adminClient.rpc('pipeline_record_publish_failure', {
          p_batch_id: String(batchMeta.id || rawBatchId),
          p_pipeline_id: pipelineId,
          p_error: msg,
        });
      } catch {
        // Non-fatal audit update
      }
    }
  }

  // 2c. Scrub any internal maintenance provenance/source keys on newly published public.properties
  // rows so direct anon REST queries (active public pages) match client-safe projection parity.
  const propertyTypeCounts: Record<string, number> = {};
  if (publishedPropertyIds.length > 0) {
    try {
      const { data: pubMaintRows } = await adminClient
        .from('properties')
        .select('id, property_type, application_fee, application_fee_display, maintenance_profile, maintenance_facts_raw')
        .in('id', publishedPropertyIds);

      for (const row of (pubMaintRows || []) as Array<Record<string, unknown>>) {
        const pt = String(row.property_type || 'SINGLE_FAMILY').toUpperCase();
        propertyTypeCounts[pt] = (propertyTypeCounts[pt] || 0) + 1;
        const cleanProf = row.maintenance_profile != null
          ? sanitizeMaintenanceProfileForClient(row.maintenance_profile)
          : null;
        const cleanFacts = row.maintenance_facts_raw != null
          ? sanitizeMaintenanceFactsRawForClient(row.maintenance_facts_raw)
          : null;
        const safeFeeDisplay = sanitizeApplicationFeeDisplay(row.application_fee_display);
        const updatePayload: Record<string, unknown> = {
          ...(cleanProf !== null ? { maintenance_profile: cleanProf } : {}),
          ...(cleanFacts !== null ? { maintenance_facts_raw: cleanFacts } : {}),
        };
        // Non-waivable $50 application fee invariant across every published property
        if (Number(row.application_fee) !== STANDARD_APPLICATION_FEE) {
          updatePayload.application_fee = STANDARD_APPLICATION_FEE;
        }
        if (String(row.application_fee_display || '') !== safeFeeDisplay) {
          updatePayload.application_fee_display = safeFeeDisplay;
        }
        if (Object.keys(updatePayload).length > 0) {
          await adminClient
            .from('properties')
            .update(updatePayload)
            .eq('id', String(row.id));
        }
      }
    } catch {
      // Non-fatal: property-share projection also enforces client-safe sanitization
    }
  }

  // 3. Mint or reuse batch share token if >= 1 property succeeded
  let shareId: string | null = null;
  let magicLinkUrl: string | null = null;
  let shareTokenHash: string | null = null;
  let shareExpiresAt: string | null = null;

  if (publishedPropertyIds.length > 0) {
    const existingShareId = typeof batchMeta.share_id === 'string' ? batchMeta.share_id : null;
    const existingMagicUrl = typeof batchMeta.magic_link_url === 'string' ? batchMeta.magic_link_url : null;

    let reuseExistingShare = false;
    if (existingShareId && existingMagicUrl && body.rotate_share !== true) {
      const { data: shareRow } = await adminClient
        .from('property_shares')
        .select('id, token_hash, expires_at, revoked_at')
        .eq('id', existingShareId)
        .is('revoked_at', null)
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      if (shareRow) {
        reuseExistingShare = true;
        shareId = shareRow.id;
        magicLinkUrl = existingMagicUrl;
        shareTokenHash = shareRow.token_hash;
        shareExpiresAt = shareRow.expires_at;

        const { data: curLinks } = await adminClient
          .from('property_share_properties')
          .select('property_id')
          .eq('share_id', shareId);
        const curSet = new Set((curLinks || []).map((l) => String(l.property_id)));
        const missingLinks = publishedPropertyIds
          .filter((id) => !curSet.has(id))
          .map((id) => ({ share_id: shareId, property_id: id }));
        if (missingLinks.length > 0) {
          await adminClient.from('property_share_properties').insert(missingLinks);
        }
      }
    }

    if (!reuseExistingShare) {
      const ttlDays = await resolveShareTtlDays(
        adminClient,
        typeof batchMeta.policy_set_id === 'string' ? batchMeta.policy_set_id : null,
      );
      const { rawToken, tokenHash } = await mintShareToken();
      const newShareId = crypto.randomUUID();
      const expiresAtIso = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
      const batchLabel = String(batchMeta.id || rawBatchId);

      const { error: shareErr } = await adminClient.from('property_shares').insert({
        id: newShareId,
        token_hash: tokenHash,
        created_by: auth.userId || null,
        expires_at: expiresAtIso,
        share_alias: `batch-${batchLabel}`,
      });
      if (shareErr) {
        return jsonResp({ ok: false, error: `share_insert_failed: ${shareErr.message}`, results, errors }, 500, origin);
      }

      const linkRows = publishedPropertyIds.map((id) => ({
        share_id: newShareId,
        property_id: id,
      }));
      const { error: linkErr } = await adminClient.from('property_share_properties').insert(linkRows);
      if (linkErr) {
        await adminClient.from('property_shares').delete().eq('id', newShareId);
        return jsonResp({ ok: false, error: `share_link_insert_failed: ${linkErr.message}`, results, errors }, 500, origin);
      }

      shareId = newShareId;
      shareTokenHash = tokenHash;
      shareExpiresAt = expiresAtIso;
      magicLinkUrl = `${PUBLIC_SITE_BASE}/listings.html#share=${rawToken}`;
    }
  }

  // 4. Finalize batch summary & permanent registry entry
  const finalBatchId = String(batchMeta.id || rawBatchId);
  const { data: finRaw, error: finErr } = await adminClient.rpc('pipeline_finalize_batch_publish', {
    p_batch_id: finalBatchId,
    p_share_id: shareId,
    p_magic_link_url: magicLinkUrl,
    p_share_token_hash: shareTokenHash,
    p_share_expires_at: shareExpiresAt,
    p_share_property_count: publishedPropertyIds.length,
    p_published_count: publishedCount,
    p_failed_count: failedCount,
    p_skipped_count: skippedCount,
    p_errors: errors,
  });
  if (finErr) {
    return jsonResp({ ok: false, error: finErr.message, results, errors }, 500, origin);
  }
  const finRes = (typeof finRaw === 'string' ? JSON.parse(finRaw) : finRaw) as Record<string, unknown>;

  // 5. Audit admin_actions (non-blocking)
  try {
    await adminClient
      .from('admin_actions')
      .insert({
        user_id: auth.userId || null,
        action: 'batch.publish',
        target_type: 'publishing_batch',
        target_id: finalBatchId,
        metadata: {
          published_count: publishedCount,
          failed_count: failedCount,
          share_id: shareId,
          property_ids: publishedPropertyIds,
          property_type_counts: propertyTypeCounts,
          policy_snapshot: policySnapshot,
        },
      });
  } catch {
    // Non-fatal audit logging
  }

  // 5b. Non-blocking free Geoapify baseline location warmup (zero auto Apify Places calls unless explicitly requested)
  if (publishedPropertyIds.length > 0 && body.skip_places_enrich !== true) {
    triggerNonBlockingPlacesEnrichment(
      supabaseUrl,
      serviceKey,
      publishedPropertyIds,
      body.enable_places_apify === true,
    );
  }

  // 6. Optional inline post-publish live verification + automated client message
  const hasExplicitInstruction =
    typeof body.publishing_instruction === 'string' ||
    typeof body.instruction === 'string' ||
    typeof body.is_late === 'boolean';
  const explicitInstructionStr =
    typeof body.publishing_instruction === 'string'
      ? body.publishing_instruction
      : typeof body.instruction === 'string'
      ? body.instruction
      : body.is_late === true
      ? 'late'
      : '';
  const jobIsLate = hasExplicitInstruction
    ? detectLateInstruction(explicitInstructionStr)
    : batchTaskConfig.is_late_job === true;

  let verification: Record<string, unknown> | null = null;
  let clientMessage: string | null = null;
  let clientMessageStatus: string = publishedCount > 0 ? 'not_generated' : 'skipped_publish_failed';
  let clientMessageMeta: Record<string, unknown> | null = null;

  if (shouldVerify && publishedCount > 0 && magicLinkUrl) {
    verification = (await runBatchVerification(adminClient, {
      batchId: finalBatchId,
      checkLivePages,
      checkMediaHead,
      supabaseUrl,
      serviceKey,
      anonKey,
    })) as unknown as Record<string, unknown>;

    if (verification?.verified === true && body.generate_client_message !== false) {
      const msgRes = await generateAndPersistClientMessage({
        adminClient,
        batchId: finalBatchId,
        publishingInstruction: jobIsLate ? 'late' : '',
        forceRegenerate: body.force_regenerate_message === true,
      });
      clientMessage = msgRes.client_message;
      clientMessageStatus = msgRes.status;
      clientMessageMeta = {
        generated_at: msgRes.generated_at,
        recompose_attempts: msgRes.recompose_attempts ?? null,
        similarity_score: msgRes.similarity_score ?? null,
        structure_id: msgRes.structure_id ?? null,
        error: msgRes.error ?? null,
      };
    } else if (verification?.verified !== true) {
      clientMessage = null;
      clientMessageStatus = 'blocked_verification_failed';
    }
  } else if (publishedCount > 0 && !shouldVerify) {
    clientMessage = null;
    clientMessageStatus = 'blocked_verification_failed';
  }

  const batchOk = publishedCount > 0;
  return jsonResp(
    {
      ok: batchOk,
      batch_id: finalBatchId,
      status: finRes?.status || (publishedCount > 0 ? (failedCount > 0 ? 'partial' : 'completed') : 'failed'),
      published_count: publishedCount,
      failed_count: failedCount,
      skipped_count: skippedCount,
      share_id: shareId,
      magic_link_url: magicLinkUrl,
      expires_at: shareExpiresAt,
      property_ids: publishedPropertyIds,
      results,
      errors,
      verification,
      is_late_job: jobIsLate,
      client_message: clientMessage,
      client_message_status: clientMessageStatus,
      client_message_meta: clientMessageMeta,
      client_cue: batchClientCue,
      policy_snapshot: policySnapshot,
      property_type_counts: propertyTypeCounts,
    },
    batchOk ? 200 : 422,
    origin,
  );
});
