// ============================================================================
// Choice Properties — Unified Multi-Key Gemini Pool, Vault & Failover Engine
// ============================================================================
// Priority / Sources:
//   1. pipeline.gemini_api_keys (AES-256-GCM encrypted admin-managed pool — 10+ keys)
//   2. GEMINI_ENRICHMENT_API_KEYS (comma/whitespace-separated Edge secrets)
//   3. GEMINI_ENRICHMENT_API_KEY / GEMINI_API_KEYS / GEMINI_API_KEY_1..20
//   4. GEMINI_API_KEY (fallback shared key)
//
// Features:
//   - Load-spreads across healthy active keys (lowest daily_requests first)
//   - Instant failover across ALL configured keys on 401/403/429/503
//   - Automatic UTC-day counter reset & cooldown auto-recovery
//   - Supports BOTH listing enrichment (generateDescriptionWithGeminiPool)
//     AND general chat / translation / JSON (generateTextWithGeminiPool)
// ============================================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  decryptApifyToken,
  encryptApifyToken,
  fingerprintApifyToken,
  maskApifyToken,
} from './apify-key-pool.ts';
import { getAdminEmails } from './config.ts';
import { sendEmail } from './send-email.ts';

export type GeminiKeyStatus =
  | 'active'
  | 'warning_80pct'
  | 'rate_limited'
  | 'exhausted'
  | 'billing_blocked'
  | 'invalid'
  | 'disabled';

export interface GeminiKeyCandidate {
  id: string | null;
  token: string;
  tokenSuffix: string;
  fingerprint: string;      // 16-char short fingerprint for ai_key_usage_state compat
  fullFingerprint: string;  // 64-char SHA-256 for pipeline.gemini_api_keys
  label: string;
  source: 'admin_pool' | 'edge_secret';
  priority: number;
  enabled: boolean;
  status: GeminiKeyStatus;
  isDedicatedEnrichment: boolean;
  dailyRequests: number;
  dailySuccesses: number;
  dailyFailures: number;
  dailySoftCap: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastModel: string | null;
  lastUsedAt: string | null;
  cooldownUntil: string | null;
  usageDate: string | null;
  usableNow: boolean;
}

export type GeminiContentPart = {
  text?: string;
  inlineData?: { mimeType: string; data: string };
};

export interface GeminiCallResult {
  ok: boolean;
  text: string | null;
  model: string | null;
  keyLabel: string | null;
  usingSharedKey: boolean;
  quotaStatus: string;
  error: string | null;
  alertSent: boolean;
}

export interface GeminiPoolHealthSummary {
  dedicated_configured: boolean;
  using_shared_test_key: boolean;
  configured_key_count: number;
  active_count: number;
  usable_count: number;
  daily_soft_cap: number;
  keys: Array<{
    id: string | null;
    key_fingerprint: string;
    token_suffix: string;
    key_label: string;
    source: string;
    priority: number;
    enabled: boolean;
    is_dedicated_enrichment: boolean;
    status: string;
    usable_now: boolean;
    daily_requests: number;
    daily_successes: number;
    daily_failures: number;
    daily_soft_cap: number;
    usage_pct: number;
    last_http_status: number | null;
    last_error: string | null;
    last_model: string | null;
    last_used_at: string | null;
    cooldown_until: string | null;
  }>;
  alert_active: boolean;
}

const DEFAULT_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-2.5-flash-lite';
const EXTRA_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-flash'];

export function getDailySoftCap(): number {
  const raw = Number(Deno.env.get('GEMINI_ENRICHMENT_DAILY_CAP') || '');
  if (Number.isFinite(raw) && raw >= 50 && raw <= 100000) {
    return Math.round(raw);
  }
  return 900;
}

function getEnvGeminiEntries(): Array<{ token: string; label: string; dedicated: boolean; priority: number }> {
  const out: Array<{ token: string; label: string; dedicated: boolean; priority: number }> = [];
  const seen = new Set<string>();
  const pushTok = (tok: string, label: string, dedicated: boolean, priority: number) => {
    const clean = tok.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({ token: clean, label, dedicated, priority });
  };

  const enrPool = (Deno.env.get('GEMINI_ENRICHMENT_API_KEYS') || '').trim();
  if (enrPool) {
    enrPool.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean).forEach((t, i) => {
      pushTok(t, `GEMINI_ENRICHMENT_API_KEYS#${i + 1}`, true, 120 + i);
    });
  }
  const singleEnr = (Deno.env.get('GEMINI_ENRICHMENT_API_KEY') || '').trim();
  if (singleEnr) pushTok(singleEnr, 'GEMINI_ENRICHMENT_API_KEY', true, 140);

  const genPool = (Deno.env.get('GEMINI_API_KEYS') || '').trim();
  if (genPool) {
    genPool.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean).forEach((t, i) => {
      pushTok(t, `GEMINI_API_KEYS#${i + 1}`, true, 150 + i);
    });
  }
  for (let i = 1; i <= 20; i++) {
    const val = (Deno.env.get(`GEMINI_API_KEY_${i}`) || '').trim();
    if (val) pushTok(val, `GEMINI_API_KEY_${i}`, true, 180 + i);
  }
  const sharedKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
  if (sharedKey) {
    const hasDedicated = out.length > 0;
    pushTok(sharedKey, hasDedicated ? 'GEMINI_API_KEY (backup)' : 'GEMINI_API_KEY (shared test)', false, 300);
  }
  return out;
}

export async function resolveGeminiEnrichmentKeys(adminClient?: SupabaseClient | null): Promise<{
  keys: GeminiKeyCandidate[];
  dedicatedConfigured: boolean;
  usingSharedTestKey: boolean;
}> {
  const softCap = getDailySoftCap();
  const todayUtc = new Date().toISOString().slice(0, 10);
  const byFullFp = new Map<string, GeminiKeyCandidate>();

  if (adminClient) {
    try {
      await adminClient.rpc('pipeline_gemini_auto_recover_keys');
    } catch {
      // Non-fatal if migration hasn't run yet
    }

    try {
      const { data: dbRows, error: dbErr } = await adminClient
        .schema('pipeline')
        .from('gemini_api_keys')
        .select('*')
        .order('priority', { ascending: true })
        .order('created_at', { ascending: true });

      if (!dbErr && Array.isArray(dbRows)) {
        for (const row of dbRows as Array<Record<string, unknown>>) {
          let token = '';
          if (row.encrypted_token) {
            try {
              token = await decryptApifyToken(String(row.encrypted_token));
            } catch {
              token = '';
            }
          }
          const fullFp = String(row.key_fingerprint || '');
          const sameDay = String(row.usage_date || '') === todayUtc;
          const rawStatus = String(row.status || 'active') as GeminiKeyStatus;
          const enabled = row.enabled !== false;
          const effectiveStatus: GeminiKeyStatus = !enabled
            ? 'disabled'
            : (!sameDay && (rawStatus === 'exhausted' || rawStatus === 'rate_limited' || rawStatus === 'warning_80pct'))
              ? 'active'
              : rawStatus;
          const cooldownMs = row.cooldown_until ? Date.parse(String(row.cooldown_until)) : 0;
          const usableNow =
            enabled &&
            Boolean(token) &&
            effectiveStatus !== 'invalid' &&
            effectiveStatus !== 'billing_blocked' &&
            effectiveStatus !== 'exhausted' &&
            effectiveStatus !== 'disabled' &&
            (!cooldownMs || cooldownMs <= Date.now());

          byFullFp.set(fullFp, {
            id: String(row.id || '') || null,
            token,
            tokenSuffix: String(row.token_suffix || '••••'),
            fingerprint: fullFp.slice(0, 16),
            fullFingerprint: fullFp,
            label: String(row.label || `Gemini ••••${row.token_suffix || '••••'}`),
            source: row.source === 'edge_secret' ? 'edge_secret' : 'admin_pool',
            priority: Number(row.priority ?? 100),
            enabled,
            status: effectiveStatus,
            isDedicatedEnrichment: row.source !== 'edge_secret' || !String(row.label || '').includes('shared test'),
            dailyRequests: sameDay ? Number(row.daily_requests || 0) : 0,
            dailySuccesses: sameDay ? Number(row.daily_successes || 0) : 0,
            dailyFailures: sameDay ? Number(row.daily_failures || 0) : 0,
            dailySoftCap: Number(row.daily_soft_cap || softCap),
            lastHttpStatus: row.last_http_status != null ? Number(row.last_http_status) : null,
            lastError: row.last_error ? String(row.last_error) : null,
            lastModel: row.last_model ? String(row.last_model) : null,
            lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
            cooldownUntil: row.cooldown_until ? String(row.cooldown_until) : null,
            usageDate: row.usage_date ? String(row.usage_date) : null,
            usableNow,
          });
        }
      }
    } catch {
      // Fall back to env secrets seamlessly
    }
  }

  const envEntries = getEnvGeminiEntries();
  for (const e of envEntries) {
    const fullFp = await fingerprintApifyToken(e.token);
    const existing = byFullFp.get(fullFp);
    if (existing) {
      if (!existing.token) existing.token = e.token;
      existing.usableNow =
        existing.enabled &&
        existing.status !== 'invalid' &&
        existing.status !== 'billing_blocked' &&
        existing.status !== 'exhausted' &&
        existing.status !== 'disabled' &&
        (!existing.cooldownUntil || Date.parse(existing.cooldownUntil) <= Date.now());
      continue;
    }
    const suffix = maskApifyToken(e.token);
    byFullFp.set(fullFp, {
      id: null,
      token: e.token,
      tokenSuffix: suffix,
      fingerprint: fullFp.slice(0, 16),
      fullFingerprint: fullFp,
      label: e.label,
      source: 'edge_secret',
      priority: e.priority,
      enabled: true,
      status: 'active',
      isDedicatedEnrichment: e.dedicated,
      dailyRequests: 0,
      dailySuccesses: 0,
      dailyFailures: 0,
      dailySoftCap: softCap,
      lastHttpStatus: null,
      lastError: null,
      lastModel: null,
      lastUsedAt: null,
      cooldownUntil: null,
      usageDate: todayUtc,
      usableNow: true,
    });
  }

  const keys = Array.from(byFullFp.values());
  const dedicatedConfigured = keys.some((k) => k.isDedicatedEnrichment && k.enabled);
  const usingSharedTestKey = !dedicatedConfigured && keys.length > 0;

  return { keys, dedicatedConfigured, usingSharedTestKey };
}

export async function probeGeminiToken(token: string): Promise<{
  ok: boolean;
  status: 'active' | 'rate_limited' | 'exhausted' | 'billing_blocked' | 'invalid';
  statusCode: number;
  model: string;
  error: string | null;
}> {
  const clean = String(token || '').trim();
  const model = DEFAULT_PRIMARY_MODEL;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(clean)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Reply with OK' }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 8 },
        }),
        signal: AbortSignal.timeout(9000),
      },
    );
    if (res.ok) {
      await res.body?.cancel();
      return { ok: true, status: 'active', statusCode: res.status, model, error: null };
    }
    const errBody = await res.text().catch(() => '');
    const classified = classifyGeminiFailure(res.status, errBody);
    return {
      ok: false,
      status: classified.nextStatus,
      statusCode: res.status,
      model,
      error: classified.summary,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'rate_limited',
      statusCode: 0,
      model,
      error: err instanceof Error ? err.message : 'gemini_probe_timeout',
    };
  }
}

export { encryptApifyToken as encryptGeminiToken, fingerprintApifyToken as fingerprintGeminiToken, maskApifyToken as maskGeminiToken };

function classifyGeminiFailure(httpStatus: number, bodyText: string): {
  nextStatus: 'rate_limited' | 'exhausted' | 'billing_blocked' | 'invalid';
  cooldownSeconds: number;
  summary: string;
} {
  const lower = bodyText.toLowerCase();
  if (
    httpStatus === 400 ||
    httpStatus === 401 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid')
  ) {
    return {
      nextStatus: 'invalid',
      cooldownSeconds: 21600,
      summary: `HTTP ${httpStatus}: Gemini API key invalid or rejected`,
    };
  }
  if (
    httpStatus === 403 ||
    lower.includes('billing') ||
    lower.includes('free trial') ||
    lower.includes('credits expired') ||
    lower.includes('permission_denied')
  ) {
    return {
      nextStatus: 'billing_blocked',
      cooldownSeconds: 21600,
      summary: `HTTP ${httpStatus}: Gemini project billing or free-trial blocked`,
    };
  }
  if (
    httpStatus === 429 &&
    (lower.includes('per_day') ||
      lower.includes('per day') ||
      lower.includes('requestsperday') ||
      lower.includes('limit: 0') ||
      lower.includes('free_tier'))
  ) {
    return {
      nextStatus: 'exhausted',
      cooldownSeconds: 14400,
      summary: 'HTTP 429: Gemini daily free-tier or quota limit exhausted',
    };
  }
  return {
    nextStatus: 'rate_limited',
    cooldownSeconds: 90,
    summary: `HTTP ${httpStatus}: Gemini temporary rate limit or overload`,
  };
}

function esc(s: unknown): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendGeminiQuotaAdminAlert(params: {
  keyLabel: string;
  isDedicated: boolean;
  alertReason: string;
  usagePct: number;
  dailyRequests: number;
  dailySoftCap: number;
  errorDetail?: string | null;
}): Promise<boolean> {
  const admins = getAdminEmails();
  if (!admins.length) return false;

  const isCritical =
    params.alertReason === 'exhausted' ||
    params.alertReason === 'billing_blocked' ||
    params.alertReason === 'invalid' ||
    params.alertReason === 'rate_limited';

  const badgeText = isCritical ? 'ACTION NEEDED' : 'WARNING (>= 80% QUOTA)';
  const setupHint = params.isDedicated
    ? 'Add more free Gemini keys in Choice GV (Rules -> Key Vault) or increase your daily cap.'
    : 'Running on shared fallback key. Add 1 or more free Gemini API keys in Choice GV (Rules -> Key Vault).';

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;color:#0f172a;line-height:1.5">
      <div style="padding:14px 18px;border-radius:10px;background:${isCritical ? '#fef2f2' : '#fffbeb'};border:1px solid ${isCritical ? '#fecaca' : '#fde68a'};margin-bottom:16px">
        <strong style="color:${isCritical ? '#b91c1c' : '#92400e'}">${esc(badgeText)}: Choice Properties Gemini Pool</strong>
      </div>
      <p>The Gemini key pool reported <strong>${esc(params.alertReason.replace(/_/g, ' '))}</strong> on <strong>${esc(params.keyLabel)}</strong>.</p>
      <ul>
        <li><strong>Daily Requests Used:</strong> ${params.dailyRequests} / ${params.dailySoftCap} (${params.usagePct}%)</li>
        ${params.errorDetail ? `<li><strong>Last API Response:</strong> ${esc(params.errorDetail)}</li>` : ''}
      </ul>
      <div style="padding:12px 14px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0">
        <strong>Next Step:</strong> ${esc(setupHint)}
      </div>
    </div>
  `;

  try {
    const res = await sendEmail({
      to: admins[0],
      cc: admins.slice(1).join(', ') || null,
      subject: `Choice Properties Alert: Gemini ${params.alertReason.replace(/_/g, ' ')} (${params.keyLabel})`,
      html,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function generateTextWithGeminiPool(
  adminClient: SupabaseClient,
  params: {
    contents: Array<{ role?: string; parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>;
    systemInstruction?: string | null;
    responseMimeType?: string | null;
    temperature?: number;
    maxOutputTokens?: number;
    preferredModel?: string;
    timeoutMs?: number;
    minLength?: number;
  },
): Promise<GeminiCallResult> {
  const { keys, usingSharedTestKey } = await resolveGeminiEnrichmentKeys(adminClient);
  if (!keys.length) {
    return {
      ok: false,
      text: null,
      model: null,
      keyLabel: null,
      usingSharedKey: true,
      quotaStatus: 'unconfigured',
      error: 'no_gemini_api_key_configured',
      alertSent: false,
    };
  }

  const softCap = getDailySoftCap();
  const todayUtc = new Date().toISOString().slice(0, 10);

  const stateMap = new Map<string, Record<string, unknown>>();
  try {
    const { data: stateRows } = await adminClient
      .schema('pipeline')
      .from('ai_key_usage_state')
      .select('key_fingerprint, usage_date, daily_requests, status, cooldown_until')
      .in('key_fingerprint', keys.map((k) => k.fingerprint));
    for (const r of stateRows || []) {
      stateMap.set(String((r as Record<string, unknown>).key_fingerprint), r as Record<string, unknown>);
    }
  } catch {
    // Non-fatal
  }

  // Spread traffic across ALL healthy keys: sort by lowest daily requests today, then priority
  const usableKeys = keys
    .filter((k) => {
      if (!k.usableNow || !k.token) return false;
      const st = stateMap.get(k.fingerprint);
      if (!st) return true;
      const isSameDay = String(st.usage_date || '') === todayUtc;
      const status = String(st.status || 'healthy');
      if (status === 'invalid' || status === 'billing_blocked') return false;
      if (isSameDay && status === 'exhausted') return false;
      const cd = st.cooldown_until ? Date.parse(String(st.cooldown_until)) : 0;
      if (cd > Date.now()) return false;
      return true;
    })
    .sort((a, b) => {
      const aReqs = Math.max(a.dailyRequests, Number(stateMap.get(a.fingerprint)?.daily_requests || 0));
      const bReqs = Math.max(b.dailyRequests, Number(stateMap.get(b.fingerprint)?.daily_requests || 0));
      if (aReqs !== bReqs) return aReqs - bReqs;
      return a.priority - b.priority;
    });

  if (!usableKeys.length) {
    return {
      ok: false,
      text: null,
      model: null,
      keyLabel: keys[0].label,
      usingSharedKey: usingSharedTestKey,
      quotaStatus: 'all_keys_cooling_or_exhausted',
      error: 'all_gemini_keys_exhausted_or_cooling',
      alertSent: false,
    };
  }

  const primaryModel = (params.preferredModel || Deno.env.get('GEMINI_ENRICHMENT_MODEL') || DEFAULT_PRIMARY_MODEL).trim();
  const timeoutMs = Math.min(Math.max(params.timeoutMs ?? 12000, 3000), 25000);
  const minLength = Math.max(0, params.minLength ?? 1);
  let lastError = 'gemini_request_failed';
  let lastStatus = 'error';
  let anyAlertSent = false;

  for (const key of usableKeys) {
    const modelsToTry = Array.from(new Set([primaryModel, FALLBACK_MODEL, ...EXTRA_FALLBACK_MODELS].filter(Boolean)));
    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
      const model = modelsToTry[mIdx];
      try {
        const reqBody: Record<string, unknown> = {
          contents: params.contents,
          generationConfig: {
            temperature: params.temperature ?? 0.35,
            maxOutputTokens: params.maxOutputTokens ?? 420,
            ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
          },
        };
        if (params.systemInstruction) {
          reqBody.systemInstruction = { parts: [{ text: params.systemInstruction }] };
        }

        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key.token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(reqBody),
            signal: AbortSignal.timeout(timeoutMs),
          },
        );

        if (res.ok) {
          const gj = await res.json();
          const txt = gj?.candidates?.[0]?.content?.parts?.[0]?.text;
          const cleanTxt = typeof txt === 'string' ? txt.trim() : '';
          if (cleanTxt.length >= minLength) {
            let quotaStatus = 'healthy';
            try {
              if (key.id) {
                await adminClient.rpc('pipeline_gemini_key_record_use', {
                  p_key_fingerprint: key.fullFingerprint,
                  p_success: true,
                  p_http_status: res.status,
                  p_error: null,
                  p_next_status: null,
                  p_cooldown_seconds: 0,
                  p_model: model,
                });
              }
              const { data: rec } = await adminClient.rpc('record_ai_key_usage', {
                p_key_fingerprint: key.fingerprint,
                p_key_label: key.label,
                p_is_dedicated_enrichment: key.isDedicatedEnrichment,
                p_success: true,
                p_http_status: res.status,
                p_error: null,
                p_next_status: null,
                p_cooldown_seconds: 0,
                p_daily_soft_cap: softCap,
                p_model: model,
              });
              const rObj = (typeof rec === 'string' ? JSON.parse(rec) : rec) as Record<string, unknown> | null;
              if (rObj?.status) quotaStatus = String(rObj.status);
              if (rObj?.should_alert === true) {
                const sent = await sendGeminiQuotaAdminAlert({
                  keyLabel: key.label,
                  isDedicated: key.isDedicatedEnrichment,
                  alertReason: String(rObj.alert_reason || 'warning_80pct'),
                  usagePct: Number(rObj.usage_pct || 80),
                  dailyRequests: Number(rObj.daily_requests || 0),
                  dailySoftCap: Number(rObj.daily_soft_cap || softCap),
                  errorDetail: null,
                });
                if (sent) anyAlertSent = true;
              }
            } catch {
              // Non-fatal usage logging error
            }
            return {
              ok: true,
              text: cleanTxt,
              model,
              keyLabel: key.label,
              usingSharedKey: !key.isDedicatedEnrichment,
              quotaStatus,
              error: null,
              alertSent: anyAlertSent,
            };
          }
          lastError = 'empty_gemini_output';
          break;
        }

        const errBody = await res.text().catch(() => '');
        if (res.status === 404 && mIdx < modelsToTry.length - 1) {
          continue;
        }
        if (res.status === 404) {
          lastError = `HTTP 404: Gemini model not found (${model})`;
          lastStatus = 'model_unavailable';
          break;
        }

        const classified = classifyGeminiFailure(res.status, errBody);
        lastError = classified.summary;
        lastStatus = classified.nextStatus;

        try {
          if (key.id) {
            await adminClient.rpc('pipeline_gemini_key_record_use', {
              p_key_fingerprint: key.fullFingerprint,
              p_success: false,
              p_http_status: res.status,
              p_error: classified.summary,
              p_next_status: classified.nextStatus,
              p_cooldown_seconds: classified.cooldownSeconds,
              p_model: model,
            });
          }
          const { data: rec } = await adminClient.rpc('record_ai_key_usage', {
            p_key_fingerprint: key.fingerprint,
            p_key_label: key.label,
            p_is_dedicated_enrichment: key.isDedicatedEnrichment,
            p_success: false,
            p_http_status: res.status,
            p_error: classified.summary,
            p_next_status: classified.nextStatus,
            p_cooldown_seconds: classified.cooldownSeconds,
            p_daily_soft_cap: softCap,
            p_model: model,
          });
          const rObj = (typeof rec === 'string' ? JSON.parse(rec) : rec) as Record<string, unknown> | null;
          if (rObj?.should_alert === true) {
            const sent = await sendGeminiQuotaAdminAlert({
              keyLabel: key.label,
              isDedicated: key.isDedicatedEnrichment,
              alertReason: String(rObj.alert_reason || classified.nextStatus),
              usagePct: Number(rObj.usage_pct || 0),
              dailyRequests: Number(rObj.daily_requests || 0),
              dailySoftCap: Number(rObj.daily_soft_cap || softCap),
              errorDetail: classified.summary,
            });
            if (sent) anyAlertSent = true;
          }
        } catch {
          // Non-fatal
        }

        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'gemini_network_error';
        lastStatus = 'rate_limited';
        break;
      }
    }
  }

  return {
    ok: false,
    text: null,
    model: null,
    keyLabel: usableKeys[0].label,
    usingSharedKey: usingSharedTestKey,
    quotaStatus: lastStatus,
    error: lastError,
    alertSent: anyAlertSent,
  };
}

export async function generateDescriptionWithGeminiPool(
  adminClient: SupabaseClient,
  params: {
    prompt: string;
    temperature?: number;
    maxOutputTokens?: number;
    preferredModel?: string;
    timeoutMs?: number;
  },
): Promise<GeminiCallResult> {
  return await generateTextWithGeminiPool(adminClient, {
    contents: [{ parts: [{ text: params.prompt }] }],
    temperature: params.temperature ?? 0.35,
    maxOutputTokens: params.maxOutputTokens ?? 420,
    preferredModel: params.preferredModel,
    timeoutMs: params.timeoutMs,
    minLength: 40,
  });
}

export async function getGeminiKeyPoolStatus(adminClient: SupabaseClient): Promise<GeminiPoolHealthSummary> {
  const { keys, dedicatedConfigured, usingSharedTestKey } = await resolveGeminiEnrichmentKeys(adminClient);
  const softCap = getDailySoftCap();
  const todayUtc = new Date().toISOString().slice(0, 10);

  let dbRows: Array<Record<string, unknown>> = [];
  try {
    const { data } = await adminClient
      .schema('pipeline')
      .from('ai_key_usage_state')
      .select('*')
      .order('is_dedicated_enrichment', { ascending: false })
      .order('updated_at', { ascending: false });
    if (Array.isArray(data)) dbRows = data as Array<Record<string, unknown>>;
  } catch {
    // Non-fatal
  }

  const byFp = new Map<string, Record<string, unknown>>();
  for (const r of dbRows) byFp.set(String(r.key_fingerprint || ''), r);

  const summaryKeys = keys.map((k) => {
    const st = byFp.get(k.fingerprint);
    const sameDay = st && String(st.usage_date || '') === todayUtc;
    const reqs = Math.max(k.dailyRequests, sameDay ? Number(st.daily_requests || 0) : 0);
    const succ = Math.max(k.dailySuccesses, sameDay ? Number(st.daily_successes || 0) : 0);
    const fail = Math.max(k.dailyFailures, sameDay ? Number(st.daily_failures || 0) : 0);
    const rawStatus = k.id ? k.status : (st ? String(st.status || 'healthy') : 'healthy');
    const effectiveStatus =
      !sameDay && (rawStatus === 'exhausted' || rawStatus === 'rate_limited' || rawStatus === 'warning_80pct')
        ? (k.id ? 'active' : 'healthy')
        : rawStatus;

    return {
      id: k.id,
      key_fingerprint: k.fullFingerprint,
      token_suffix: k.tokenSuffix,
      key_label: k.label,
      source: k.source,
      priority: k.priority,
      enabled: k.enabled,
      is_dedicated_enrichment: k.isDedicatedEnrichment,
      status: effectiveStatus,
      usable_now: k.usableNow,
      daily_requests: reqs,
      daily_successes: succ,
      daily_failures: fail,
      daily_soft_cap: k.dailySoftCap || softCap,
      usage_pct: Math.min(100, Math.round((reqs / (k.dailySoftCap || softCap)) * 1000) / 10),
      last_http_status: k.lastHttpStatus ?? (st?.last_http_status != null ? Number(st.last_http_status) : null),
      last_error: k.lastError || (st?.last_error ? String(st.last_error) : null),
      last_model: k.lastModel || (st?.last_model ? String(st.last_model) : null),
      last_used_at: k.lastUsedAt || (st?.last_used_at ? String(st.last_used_at) : null),
      cooldown_until: k.cooldownUntil || (st?.cooldown_until ? String(st.cooldown_until) : null),
    };
  });

  const usableCount = summaryKeys.filter((k) => k.usable_now).length;
  const alertActive = usableCount === 0 || summaryKeys.some((k) => k.status === 'invalid' || k.status === 'billing_blocked');

  return {
    dedicated_configured: dedicatedConfigured,
    using_shared_test_key: usingSharedTestKey,
    configured_key_count: summaryKeys.length,
    active_count: usableCount,
    usable_count: usableCount,
    daily_soft_cap: softCap,
    keys: summaryKeys,
    alert_active: alertActive,
  };
}
