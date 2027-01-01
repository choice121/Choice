// ============================================================
// Choice Properties — enrich-description Edge Function
// Phase 7 + Unified Pipeline-Aligned Gemini Enrichment:
//   - enrich_property        : Enriches a single staged pipeline_id or dry_run listing
//   - save_manual_enrichment : Validates & persists a bespoke description manually rewritten by the assisting AI
//   - enrich_batch           : Enriches staged pipeline batch (deterministic or AI-aligned via use_ai: true)
//   - enrichment_summary     : Counts & audit summary for batch/queue
//   - enrich_batch_structured: Deep feature/spec extraction + owner classification + Census/Geoapify location verify
//   - enrich_with_gemini     : Unified 3-stage Gemini enrichment + feature/location verification + quota guard
//   - enrich_batch_curated   : Hydrates features & location intelligence + generates voice-rotated situation descriptions
//   - gemini_health          : Live dedicated/shared Gemini key pool quota & alert status
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders, corsResponse } from '../_shared/cors.ts';
import {
  enrichPropertyDescription,
  type DescriptionMode,
  type EnrichmentResult,
} from '../_shared/description-enrichment.ts';
import {
  encryptGeminiToken,
  fingerprintGeminiToken,
  generateTextWithGeminiPool,
  getDailySoftCap,
  getGeminiKeyPoolStatus,
  maskGeminiToken,
  probeGeminiToken,
  resolveGeminiEnrichmentKeys,
} from '../_shared/gemini-enrichment-pool.ts';
import {
  generateSituationAwareDescriptions,
  hydrateAndVerifyPropertiesBatch,
} from '../_shared/property-enrichment-sync.ts';
import { sanitizeClientCue } from '../_shared/terms-policy.ts';
import { verifyBatchWorkerLease } from '../_shared/worker-lease.ts';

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

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

async function verifyAdminOrService(
  req: Request,
  adminClient: ReturnType<typeof createClient>,
  supabaseUrl: string,
  serviceKey: string,
): Promise<{ ok: boolean; status: number; error?: string; actor: string; isHumanAdmin: boolean }> {
  const authHeader = req.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false, status: 401, error: 'admin_auth_required', actor: 'anonymous', isHumanAdmin: false };
  const token = match[1].trim();
  if (!token) return { ok: false, status: 401, error: 'admin_auth_required', actor: 'anonymous', isHumanAdmin: false };

  if (serviceKey && constantTimeEqual(token, serviceKey)) {
    return { ok: true, status: 200, actor: 'service_role', isHumanAdmin: false };
  }

  const { data: userData, error: authErr } = await adminClient.auth.getUser(token);
  if (!authErr && userData?.user) {
    const { data: adminRow, error: roleErr } = await adminClient
      .from('admin_roles')
      .select('user_id')
      .eq('user_id', userData.user.id)
      .maybeSingle();
    if (roleErr) return { ok: false, status: 500, error: 'admin_check_failed', actor: userData.user.id, isHumanAdmin: false };
    if (!adminRow) return { ok: false, status: 403, error: 'admin_required', actor: userData.user.id, isHumanAdmin: false };
    return { ok: true, status: 200, actor: userData.user.email || userData.user.id, isHumanAdmin: true };
  }

  if (token.startsWith('eyJ')) {
    try {
      const checkRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: serviceKey,
        },
        signal: AbortSignal.timeout(5000),
      });
      await checkRes.body?.cancel();
      if (checkRes.ok) return { ok: true, status: 200, actor: 'service_role_jwt', isHumanAdmin: false };
    } catch {
      // Fall through to 401
    }
  }

  return { ok: false, status: 401, error: 'invalid_session', actor: 'anonymous', isHumanAdmin: false };
}

async function loadEffectivePolicy(
  adminClient: ReturnType<typeof createClient>,
  batchId: string | null,
) {
  const { data, error } = await adminClient.rpc('rules_get_effective_policy', {
    p_batch_id: batchId,
  });
  if (error) throw new Error(error.message);
  const parsed = typeof data === 'string' ? JSON.parse(data) : data;
  if (!parsed?.ok) throw new Error(parsed?.error || 'failed_to_load_policy');
  return {
    policySet: parsed.policy_set || null,
    rulesMap: (parsed.rules_map || {}) as Record<string, unknown>,
  };
}

async function persistEnrichmentResult(
  adminClient: ReturnType<typeof createClient>,
  propertyId: string,
  result: EnrichmentResult,
  actor: string,
) {
  const { data, error } = await adminClient.rpc('pipeline_record_enrichment_result', {
    p_id: propertyId,
    p_enrichment_status: result.status,
    p_approved_description: result.approved_description,
    p_ai_description_draft: result.ai_description_draft,
    p_sanitized_baseline: result.sanitized_baseline,
    p_enrichment_reasons: result.reasons,
    p_enrichment_needs_review: result.needs_review,
    p_review_reason: result.review_reason,
    p_original_description_hash: result.original_hash,
    p_cleaned_description_hash: result.cleaned_hash,
    p_enrichment_changes: result.changes,
    p_enrichment_confidence: result.confidence,
    p_ruleset_version: result.ruleset_version,
    p_model: result.model,
    p_triggered_by: `enrich-description:${actor}`,
    p_latency_ms: result.latency_ms,
    p_mode: result.mode,
  });
  if (error) throw new Error(error.message);
  const parsed = typeof data === 'string' ? JSON.parse(data) : data;
  if (!parsed?.ok) throw new Error(parsed?.error || 'failed_to_record_enrichment');
  return parsed;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return corsResponse(origin);
  if (req.method !== 'POST' && req.method !== 'GET') {
    return jsonResp({ ok: false, error: 'method_not_allowed' }, 405, origin);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY') || '';
  if (!supabaseUrl || !serviceKey) {
    return jsonResp({ ok: false, error: 'missing_supabase_config' }, 503, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await verifyAdminOrService(req, adminClient, supabaseUrl, serviceKey);
  if (!auth.ok) return jsonResp({ ok: false, error: auth.error }, auth.status, origin);

  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    try {
      body = await req.json();
    } catch {
      return jsonResp({ ok: false, error: 'invalid_json' }, 400, origin);
    }
  } else {
    const url = new URL(req.url);
    body = {
      action: url.searchParams.get('action') || 'enrichment_summary',
      batch_id: url.searchParams.get('batch_id') || '',
    };
  }

  const action = String(body.action || 'enrich_batch').trim();
  const manualDescription = typeof (body.manual_description ?? body.approved_description) === 'string'
    ? String(body.manual_description ?? body.approved_description).trim() || null
    : null;
  const overrideMode = typeof body.mode === 'string' && body.mode.trim()
    ? (body.mode.trim() as DescriptionMode)
    : undefined;

  try {
    // ── 0. Gemini Key Pool & Quota Health + Vault Management ─────────────────
    if (action === 'gemini_health' || action === 'list_gemini_keys') {
      const pool = await getGeminiKeyPoolStatus(adminClient);
      return jsonResp({ ok: true, ai_pool: pool }, 200, origin);
    }

    if (action === 'add_gemini_key' || action === 'add_gemini_keys_bulk') {
      const rawList = Array.isArray(body.tokens)
        ? body.tokens.map((x) => String(x || '').trim()).filter(Boolean)
        : typeof body.tokens === 'string'
          ? body.tokens.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean)
          : [String(body.token || body.api_key || '').trim()].filter(Boolean);
      const uniqueTokens = Array.from(new Set(rawList)).filter((t) => t.length >= 20);
      if (!uniqueTokens.length) {
        return jsonResp({ ok: false, error: 'valid_gemini_token_required' }, 400, origin);
      }
      const validateLive = body.validate_live !== false;
      const customLabel = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : null;
      const basePriority = Number.isFinite(Number(body.priority)) ? Math.min(Math.max(Math.round(Number(body.priority)), 1), 9999) : 30;
      const softCap = Number.isFinite(Number(body.daily_soft_cap)) ? Math.min(Math.max(Math.round(Number(body.daily_soft_cap)), 50), 100000) : getDailySoftCap();

      const added: Array<Record<string, unknown>> = [];
      const rejected: Array<Record<string, unknown>> = [];
      const nowIso = new Date().toISOString();

      for (let i = 0; i < uniqueTokens.length; i++) {
        const tok = uniqueTokens[i];
        let probe = null;
        if (validateLive) {
          probe = await probeGeminiToken(tok);
          if (!probe.ok && probe.status === 'invalid') {
            rejected.push({ token_suffix: maskGeminiToken(tok), error: probe.error || 'invalid_gemini_key' });
            continue;
          }
        }
        const fp = await fingerprintGeminiToken(tok);
        const suffix = maskGeminiToken(tok);
        const enc = await encryptGeminiToken(tok);
        const label = uniqueTokens.length === 1 && customLabel
          ? customLabel
          : (customLabel ? `${customLabel} #${i + 1}` : `Gemini Key (${suffix})`);

        const { data: savedRow, error: upErr } = await adminClient
          .schema('pipeline')
          .from('gemini_api_keys')
          .upsert({
            label,
            key_fingerprint: fp,
            encrypted_token: enc,
            token_suffix: suffix,
            source: 'admin_pool',
            priority: basePriority + i,
            enabled: true,
            status: probe ? probe.status : 'active',
            daily_soft_cap: softCap,
            last_error: probe?.error || null,
            last_http_status: probe ? probe.statusCode : null,
            last_checked_at: probe ? nowIso : null,
            updated_at: nowIso,
          }, { onConflict: 'key_fingerprint' })
          .select('id, label, key_fingerprint, token_suffix, source, priority, enabled, status, daily_requests, daily_soft_cap, last_error')
          .single();

        if (upErr) {
          rejected.push({ token_suffix: suffix, error: upErr.message });
        } else if (savedRow) {
          added.push(savedRow as Record<string, unknown>);
        }
      }

      if (uniqueTokens.length === 1 && added.length === 0) {
        return jsonResp({ ok: false, error: String(rejected[0]?.error || 'invalid_gemini_key'), rejected }, 400, origin);
      }

      const pool = await getGeminiKeyPoolStatus(adminClient);
      return jsonResp({
        ok: true,
        added_count: added.length,
        rejected_count: rejected.length,
        added,
        rejected,
        ai_pool: pool,
      }, 200, origin);
    }

    if (action === 'probe_gemini_keys') {
      const resolved = await resolveGeminiEnrichmentKeys(adminClient);
      const targetFp = typeof body.key_fingerprint === 'string' && body.key_fingerprint.trim() ? body.key_fingerprint.trim() : null;
      const targets = targetFp
        ? resolved.keys.filter((k) => k.fullFingerprint === targetFp || k.fingerprint === targetFp)
        : resolved.keys;
      const nowIso = new Date().toISOString();

      await Promise.all(targets.map(async (k) => {
        if (!k.token) return;
        const probe = await probeGeminiToken(k.token);
        const nextStatus = !k.enabled ? 'disabled' : probe.status;
        if (k.id) {
          await adminClient.schema('pipeline').from('gemini_api_keys').update({
            status: nextStatus,
            cooldown_until: nextStatus === 'active' ? null : k.cooldownUntil,
            last_error: probe.error,
            last_http_status: probe.statusCode,
            last_checked_at: nowIso,
            updated_at: nowIso,
          }).eq('key_fingerprint', k.fullFingerprint);
        }
      }));

      const pool = await getGeminiKeyPoolStatus(adminClient);
      return jsonResp({ ok: true, checked_count: targets.length, ai_pool: pool }, 200, origin);
    }

    if (action === 'update_gemini_key') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const fp = typeof body.key_fingerprint === 'string' ? body.key_fingerprint.trim() : '';
      if (!id && !fp) return jsonResp({ ok: false, error: 'key_id_or_fingerprint_required' }, 400, origin);
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (typeof body.label === 'string' && body.label.trim()) patch.label = body.label.trim();
      if (typeof body.enabled === 'boolean') {
        patch.enabled = body.enabled;
        patch.status = body.enabled ? 'active' : 'disabled';
        if (body.enabled) { patch.cooldown_until = null; patch.last_error = null; }
      }
      if (body.reset_status === true) {
        patch.enabled = true;
        patch.status = 'active';
        patch.cooldown_until = null;
        patch.last_error = null;
        patch.last_http_status = null;
      }
      let q = adminClient.schema('pipeline').from('gemini_api_keys').update(patch);
      q = id ? q.eq('id', id) : q.eq('key_fingerprint', fp);
      const { data: updated, error: uErr } = await q.select('id, label, key_fingerprint, token_suffix, enabled, status').maybeSingle();
      if (uErr) return jsonResp({ ok: false, error: uErr.message }, 500, origin);
      if (!updated) return jsonResp({ ok: false, error: 'key_not_found' }, 404, origin);
      const pool = await getGeminiKeyPoolStatus(adminClient);
      return jsonResp({ ok: true, key: updated, ai_pool: pool }, 200, origin);
    }

    if (action === 'delete_gemini_key') {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const fp = typeof body.key_fingerprint === 'string' ? body.key_fingerprint.trim() : '';
      if (!id && !fp) return jsonResp({ ok: false, error: 'key_id_or_fingerprint_required' }, 400, origin);
      let q = adminClient.schema('pipeline').from('gemini_api_keys').delete();
      q = id ? q.eq('id', id) : q.eq('key_fingerprint', fp);
      const { error: dErr } = await q;
      if (dErr) return jsonResp({ ok: false, error: dErr.message }, 500, origin);
      const pool = await getGeminiKeyPoolStatus(adminClient);
      return jsonResp({ ok: true, deleted: true, ai_pool: pool }, 200, origin);
    }

    if (action === 'pool_generate') {
      const contents = Array.isArray(body.contents) ? body.contents : [];
      if (!contents.length) return jsonResp({ ok: false, error: 'contents_required' }, 400, origin);
      const gen = await generateTextWithGeminiPool(adminClient, {
        contents: contents as Array<{ role?: string; parts: Array<{ text: string }> }>,
        systemInstruction: typeof body.systemInstruction === 'string' ? body.systemInstruction : null,
        responseMimeType: typeof body.responseMimeType === 'string' ? body.responseMimeType : null,
        temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
        maxOutputTokens: typeof body.maxOutputTokens === 'number' ? body.maxOutputTokens : undefined,
        preferredModel: typeof body.preferredModel === 'string' ? body.preferredModel : undefined,
        timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : 11000,
        minLength: 1,
      });
      return jsonResp({
        ok: gen.ok,
        text: gen.text,
        model: gen.model,
        keyLabel: gen.keyLabel,
        quotaStatus: gen.quotaStatus,
        error: gen.error,
      }, gen.ok ? 200 : 502, origin);
    }

    // ── 1. Enrich Single Property (or save_manual_enrichment / dry_run) ──────
    if (action === 'enrich_property' || action === 'save_manual_enrichment') {
      const batchId = typeof body.batch_id === 'string' && body.batch_id.trim()
        ? body.batch_id.replace(/^#/, '').trim()
        : null;

      if (action === 'save_manual_enrichment' && !manualDescription) {
        return jsonResp({ ok: false, error: 'manual_description_required' }, 400, origin);
      }

      if (body.dry_run === true && body.listing && typeof body.listing === 'object') {
        const policy = await loadEffectivePolicy(adminClient, batchId);
        let candidateManual = manualDescription;
        if (!candidateManual && body.use_ai === true) {
          const gen = await generateSituationAwareDescriptions(
            adminClient,
            [body.listing as Record<string, unknown>],
            { clientCue: body.client_cue, isCuratedShare: body.is_curated_share === true },
          );
          candidateManual = gen.items[0]?.description || null;
        }
        const result = await enrichPropertyDescription(body.listing as Record<string, unknown>, {
          policy: candidateManual ? { mode: 'manual_rewrite' } : (overrideMode ? { mode: overrideMode } : undefined),
          rulesMap: policy.rulesMap,
          policySet: policy.policySet,
          manualDescription: candidateManual,
          useAi: false,
        });
        return jsonResp({ ok: true, dry_run: true, result }, 200, origin);
      }

      const propertyId = typeof (body.pipeline_id ?? body.property_id ?? body.id) === 'string'
        ? String(body.pipeline_id ?? body.property_id ?? body.id).trim()
        : '';
      if (!propertyId) return jsonResp({ ok: false, error: 'pipeline_id_required' }, 400, origin);

      const { data: row, error: fetchErr } = await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('*')
        .eq('id', propertyId)
        .maybeSingle();
      if (fetchErr) return jsonResp({ ok: false, error: fetchErr.message }, 500, origin);
      if (!row) return jsonResp({ ok: false, error: 'pipeline_property_not_found' }, 404, origin);

      const effectiveBatchId = row.batch_id || batchId;
      if (body.dry_run !== true && effectiveBatchId) {
        const leaseCheck = await verifyBatchWorkerLease({
          adminClient,
          batchId: effectiveBatchId,
          req,
          body,
          isHumanAdmin: auth.isHumanAdmin,
        });
        if (!leaseCheck.ok) return jsonResp(leaseCheck.body, leaseCheck.status, origin);
      }

      const policy = await loadEffectivePolicy(adminClient, effectiveBatchId);
      let effectiveManual = manualDescription;
      if (!effectiveManual && body.use_ai === true) {
        const gen = await generateSituationAwareDescriptions(
          adminClient,
          [row as Record<string, unknown>],
          { clientCue: body.client_cue, isCuratedShare: body.is_curated_share === true },
        );
        effectiveManual = gen.items[0]?.description || null;
      }

      const result = await enrichPropertyDescription(row as Record<string, unknown>, {
        policy: effectiveManual ? { mode: 'manual_rewrite' } : (overrideMode ? { mode: overrideMode } : undefined),
        rulesMap: policy.rulesMap,
        policySet: policy.policySet,
        manualDescription: effectiveManual,
        useAi: false,
      });

      if (body.dry_run !== true) {
        await persistEnrichmentResult(adminClient, propertyId, result, auth.actor);
      }

      return jsonResp({
        ok: true,
        dry_run: body.dry_run === true,
        property_id: propertyId,
        batch_id: effectiveBatchId,
        manual_enrichment_required: result.manual_enrichment_required,
        result,
      }, 200, origin);
    }

    // ── 2. Enrich Batch / Queue ─────────────────────────────────────────────
    if (action === 'enrich_batch') {
      const batchId = typeof body.batch_id === 'string' && body.batch_id.trim()
        ? body.batch_id.replace(/^#/, '').trim()
        : null;
      const statusFilter = typeof body.status_filter === 'string' && body.status_filter.trim()
        ? body.status_filter.trim()
        : null;
      const limit = Math.min(Math.max(Number(body.limit ?? 100) || 100, 1), 300);
      const dryRun = body.dry_run === true;
      const onlyValidated = body.only_validated === true;
      const useAiBatch = body.use_ai === true;

      if (!batchId && !auth.isHumanAdmin && !dryRun) {
        return jsonResp({
          ok: false,
          error: 'batch_id_required_for_ai_workers',
          message: 'AI workers must pass an explicit batch_id to enrich_batch.',
        }, 400, origin);
      }

      if (!dryRun && batchId) {
        const leaseCheck = await verifyBatchWorkerLease({
          adminClient,
          batchId,
          req,
          body,
          isHumanAdmin: auth.isHumanAdmin,
        });
        if (!leaseCheck.ok) return jsonResp(leaseCheck.body, leaseCheck.status, origin);
      }

      const policy = await loadEffectivePolicy(adminClient, batchId);
      const { data: candData, error: candErr } = await adminClient.rpc('pipeline_enrich_batch', {
        p_batch_id: batchId,
        p_status_filter: statusFilter,
        p_limit: limit,
      });
      if (candErr) return jsonResp({ ok: false, error: candErr.message }, 500, origin);
      const candParsed = typeof candData === 'string' ? JSON.parse(candData) : candData;
      if (!candParsed?.ok) return jsonResp(candParsed, 400, origin);

      let rows = Array.isArray(candParsed.properties) ? candParsed.properties : [];
      if (onlyValidated) {
        rows = rows.filter((r: Record<string, unknown>) => r.validation_status === 'passed');
      }

      const aiMap = new Map<string, string>();
      if (useAiBatch && rows.length > 0) {
        const genBatch = await generateSituationAwareDescriptions(
          adminClient,
          rows as Array<Record<string, unknown>>,
          { clientCue: body.client_cue, isCuratedShare: body.is_curated_share === true },
        );
        for (const gi of genBatch.items) {
          if (gi.property_id && gi.description) aiMap.set(gi.property_id, gi.description);
        }
      }

      const results: Array<{
        id: string;
        address: string | null;
        enrichment_status: string;
        review_reason: string | null;
        mode: string;
        model: string;
        variance_pct: number;
        approved_description: string | null;
      }> = [];

      let enrichedCount = 0;
      let needsReviewCount = 0;
      let failedCount = 0;

      for (let i = 0; i < rows.length; i += 4) {
        const chunk = rows.slice(i, i + 4);
        const chunkResults = await Promise.all(
          chunk.map(async (item: Record<string, unknown>) => {
            const aiText = aiMap.get(String(item.id || '')) || null;
            const result = await enrichPropertyDescription(item, {
              policy: aiText ? { mode: 'manual_rewrite' } : (overrideMode ? { mode: overrideMode } : undefined),
              rulesMap: policy.rulesMap,
              policySet: policy.policySet,
              manualDescription: aiText,
              useAi: false,
            });
            if (!dryRun && typeof item.id === 'string') {
              await persistEnrichmentResult(adminClient, item.id, result, auth.actor);
            }
            return { item, result };
          }),
        );

        for (const { item, result } of chunkResults) {
          if (result.status === 'enriched') enrichedCount++;
          else if (result.status === 'needs_review') needsReviewCount++;
          else failedCount++;

          results.push({
            id: String(item.id || ''),
            address: typeof item.address === 'string' ? item.address : null,
            enrichment_status: result.status,
            review_reason: result.review_reason,
            mode: result.mode,
            model: result.model,
            variance_pct: result.changes.variance_pct,
            approved_description: result.approved_description,
          });
        }
      }

      const effectiveMode = useAiBatch
        ? 'manual_rewrite'
        : (overrideMode || String(policy.rulesMap?.description_mode || 'sanitize_only'));

      return jsonResp({
        ok: true,
        dry_run: dryRun,
        batch_id: batchId,
        policy_version: policy.policySet?.version_label || null,
        effective_mode: effectiveMode,
        manual_enrichment_required: false,
        manual_workflow_note: useAiBatch
          ? 'Pipeline-aligned Gemini enrichment applied with validation gate.'
          : 'Authentic source descriptions preserved and sanitized cleanly (sanitize_only policy).',
        total: rows.length,
        enriched_count: enrichedCount,
        needs_review_count: needsReviewCount,
        failed_count: failedCount,
        results,
      }, 200, origin);
    }

    // ── 3. Enrichment Summary ───────────────────────────────────────────────
    if (action === 'enrichment_summary') {
      const batchId = typeof body.batch_id === 'string' && body.batch_id.trim()
        ? body.batch_id.replace(/^#/, '').trim()
        : null;

      let propQuery = adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('id, address, batch_id, enrichment_status, needs_review, review_reason, enriched_at')
        .neq('status', 'archived')
        .limit(500);

      if (batchId) propQuery = propQuery.eq('batch_id', batchId);
      const { data: rows, error: propErr } = await propQuery;
      if (propErr) return jsonResp({ ok: false, error: propErr.message }, 500, origin);

      let auditQuery = adminClient
        .from('description_enrichment_audit')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);

      if (batchId) auditQuery = auditQuery.eq('batch_id', batchId);
      const { data: audits } = await auditQuery;

      const counts = { pending: 0, enriched: 0, needs_review: 0, failed: 0 };
      for (const r of rows || []) {
        const s = String(r.enrichment_status || 'pending');
        if (s === 'enriched') counts.enriched++;
        else if (s === 'needs_review') counts.needs_review++;
        else if (s === 'failed') counts.failed++;
        else counts.pending++;
      }

      return jsonResp({
        ok: true,
        batch_id: batchId,
        total: (rows || []).length,
        counts,
        recent_audits: audits || [],
      }, 200, origin);
    }

    // ── 4. Stage-1 Deep Structured Features & Location Intelligence Sync ──
    if (action === 'enrich_batch_structured') {
      const ids = Array.isArray(body.property_ids) ? body.property_ids.map((x) => String(x)).slice(0, 200) : [];
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 200);
      const verifyLocation = body.verify_location !== false;

      let targetIds = ids;
      if (targetIds.length === 0) {
        const { data: props, error: pErr } = await adminClient
          .from('properties')
          .select('id')
          .neq('status', 'archived')
          .order('enrichment_score', { ascending: true, nullsFirst: true })
          .limit(limit);
        if (pErr) return jsonResp({ ok: false, error: pErr.message }, 500, origin);
        targetIds = (props || []).map((r: Record<string, unknown>) => String(r.id));
      }

      const hyd = await hydrateAndVerifyPropertiesBatch(adminClient, targetIds, {
        verifyLocation,
        maxLocationCalls: Math.min(Math.max(Number(body.max_location_calls) || 15, 0), 30),
      });
      const ownerCount = hyd.properties.filter((p) => p.is_owner_landlord === true).length;

      return jsonResp({
        ok: true,
        processed: hyd.properties.length,
        updated_count: hyd.hydrated_count,
        features_enriched_count: hyd.features_enriched_count,
        location_verified_count: hyd.location_verified_count,
        owner_priority_count: ownerCount,
      }, 200, origin);
    }

    // ── 5. Pipeline-Aligned Single-Property Gemini Enrichment ──────────────
    if (action === 'enrich_with_gemini') {
      const propertyId = typeof body.property_id === 'string' ? body.property_id.trim() : '';
      const dryRun = body.dry_run === true;
      const clientCue = sanitizeClientCue(body.client_cue);
      const isCuratedShare = body.is_curated_share === true;
      if (!propertyId) return jsonResp({ ok: false, error: 'property_id_required' }, 400, origin);

      const hyd = await hydrateAndVerifyPropertiesBatch(adminClient, [propertyId], {
        verifyLocation: body.verify_location !== false,
        maxLocationCalls: 1,
      });
      const prop = hyd.properties[0];
      if (!prop) return jsonResp({ ok: false, error: 'property_not_found' }, 404, origin);

      const gen = await generateSituationAwareDescriptions(adminClient, [prop], {
        clientCue,
        isCuratedShare,
        skipGemini: body.use_gemini === true ? body.skip_gemini === true : true,
      });
      const item = gen.items[0];
      if (!item) return jsonResp({ ok: false, error: 'description_generation_failed' }, 500, origin);

      if (!dryRun && !isCuratedShare) {
        await adminClient.from('properties').update({
          description: item.description,
          enrichment_updated_at: new Date().toISOString(),
        }).eq('id', propertyId);
      }

      return jsonResp({
        ok: true,
        property_id: propertyId,
        dry_run: dryRun,
        client_cue: clientCue,
        model_used: item.model_used,
        persona_id: item.persona_id,
        archetype_id: item.archetype_id,
        validation_ok: item.validation_ok,
        validation_warnings: item.validation_warnings,
        used_repair: item.used_repair,
        used_fallback: item.used_fallback,
        quota_status: item.quota_status,
        alert_sent: item.alert_sent,
        location_verified_count: hyd.location_verified_count,
        features_enriched_count: hyd.features_enriched_count,
        description: item.description,
      }, 200, origin);
    }

    // ── 6. Batch Situation-Focused Enrichment (for Curation & Published Batches)
    if (action === 'enrich_batch_curated') {
      const propertyIds = Array.isArray(body.property_ids)
        ? body.property_ids.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30)
        : [];
      if (!propertyIds.length) return jsonResp({ ok: false, error: 'property_ids_required' }, 400, origin);

      const clientCue = sanitizeClientCue(body.client_cue);
      const isCuratedShare = body.is_curated_share !== false;
      const persistToBase = body.persist_to_base === true && !isCuratedShare;

      const hyd = await hydrateAndVerifyPropertiesBatch(adminClient, propertyIds, {
        verifyLocation: body.verify_location !== false,
        maxLocationCalls: Math.min(Math.max(Number(body.max_location_calls) || 15, 0), 30),
      });

      const gen = await generateSituationAwareDescriptions(adminClient, hyd.properties, {
        clientCue,
        isCuratedShare,
        skipGemini: body.use_gemini === true ? body.skip_gemini === true : true,
      });

      if (persistToBase) {
        const nowIso = new Date().toISOString();
        for (const it of gen.items) {
          if (it.property_id && it.description && it.validation_ok) {
            await adminClient.from('properties').update({
              description: it.description,
              enrichment_updated_at: nowIso,
            }).eq('id', it.property_id);
          }
        }
      }

      return jsonResp({
        ok: true,
        client_cue: clientCue,
        is_curated_share: isCuratedShare,
        total: gen.items.length,
        hydrated_count: hyd.hydrated_count,
        features_enriched_count: hyd.features_enriched_count,
        location_verified_count: hyd.location_verified_count,
        gemini_count: gen.gemini_count,
        fallback_count: gen.fallback_count,
        quota_status: gen.quota_status,
        alert_sent: gen.alert_sent,
        descriptions_by_property_id: Object.fromEntries(gen.items.map((it) => [it.property_id, it.description])),
        items: gen.items,
      }, 200, origin);
    }

    return jsonResp({ ok: false, error: 'invalid_action' }, 400, origin);
  } catch (err) {
    return jsonResp({
      ok: false,
      error: err instanceof Error ? err.message : 'enrich_description_internal_error',
    }, 500, origin);
  }
});
