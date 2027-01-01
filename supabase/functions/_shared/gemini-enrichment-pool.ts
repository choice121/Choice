// ============================================================================
// Choice Properties — Dedicated Gemini Enrichment Key Pool & Quota Monitor
// ============================================================================
// Priority:
//   1. GEMINI_ENRICHMENT_API_KEYS (comma/whitespace-separated dedicated pool)
//   2. GEMINI_ENRICHMENT_API_KEY  (single dedicated enrichment key)
//   3. GEMINI_API_KEY             (fallback shared test key while awaiting
//                                  separate Google Cloud project key)
//
// Silent-Exhaustion Prevention:
//   - Tracks daily request/success/failure counts per key fingerprint in
//     pipeline.ai_key_usage_state via public.record_ai_key_usage(...).
//   - Sends deduplicated (24h window) admin email alert via sendEmail() at
//     >= 80% of daily_soft_cap OR on first 429/403 quota/billing failure.
//   - Automatically fails over across configured keys and surfaces health
//     in Quality Scorecard without ever blocking curation publishing.
// ============================================================================

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { getAdminEmails } from './config.ts';
import { sendEmail } from './send-email.ts';

export interface GeminiKeyCandidate {
  token: string;
  fingerprint: string;
  label: string;
  isDedicatedEnrichment: boolean;
}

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
  daily_soft_cap: number;
  keys: Array<{
    key_label: string;
    is_dedicated_enrichment: boolean;
    status: string;
    daily_requests: number;
    daily_successes: number;
    daily_failures: number;
    daily_soft_cap: number;
    usage_pct: number;
    last_http_status: number | null;
    last_error: string | null;
    last_used_at: string | null;
    cooldown_until: string | null;
  }>;
  alert_active: boolean;
}

const DEFAULT_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemini-2.5-flash';

async function sha256Short(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

export function getDailySoftCap(): number {
  const raw = Number(Deno.env.get('GEMINI_ENRICHMENT_DAILY_CAP') || '');
  if (Number.isFinite(raw) && raw >= 50 && raw <= 100000) {
    return Math.round(raw);
  }
  return 900;
}

export async function resolveGeminiEnrichmentKeys(): Promise<{
  keys: GeminiKeyCandidate[];
  dedicatedConfigured: boolean;
  usingSharedTestKey: boolean;
}> {
  const poolRaw = (Deno.env.get('GEMINI_ENRICHMENT_API_KEYS') || '').trim();
  const singleDedicated = (Deno.env.get('GEMINI_ENRICHMENT_API_KEY') || '').trim();
  const sharedKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();

  const seen = new Set<string>();
  const keys: GeminiKeyCandidate[] = [];

  const pushKey = async (rawTok: string, label: string, dedicated: boolean) => {
    const tok = rawTok.trim();
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    keys.push({
      token: tok,
      fingerprint: await sha256Short(tok),
      label,
      isDedicatedEnrichment: dedicated,
    });
  };

  if (poolRaw) {
    const parts = poolRaw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      await pushKey(parts[i], `GEMINI_ENRICHMENT_API_KEYS#${i + 1}`, true);
    }
  }
  if (singleDedicated) {
    await pushKey(singleDedicated, 'GEMINI_ENRICHMENT_API_KEY', true);
  }

  const dedicatedConfigured = keys.length > 0;
  if (sharedKey) {
    await pushKey(
      sharedKey,
      dedicatedConfigured ? 'GEMINI_API_KEY (backup)' : 'GEMINI_API_KEY (shared test)',
      false,
    );
  }

  return {
    keys,
    dedicatedConfigured,
    usingSharedTestKey: !dedicatedConfigured && keys.length > 0,
  };
}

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
      cooldownSeconds: 21600, // 6 hours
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
      cooldownSeconds: 21600, // 6 hours
      summary: `HTTP ${httpStatus}: Gemini project billing / free-trial permission blocked`,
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
      cooldownSeconds: 14400, // 4 hours or until UTC midnight
      summary: `HTTP 429: Gemini daily free-tier or quota limit exhausted`,
    };
  }
  return {
    nextStatus: 'rate_limited',
    cooldownSeconds: 90,
    summary: `HTTP ${httpStatus}: Gemini temporary rate limit / transient error`,
  };
}

async function sendGeminiQuotaAdminAlert(params: {
  keyLabel: string;
  isDedicated: boolean;
  alertReason: string;
  usagePct: number;
  dailyRequests: number;
  dailySoftCap: number;
  errorDetail: string | null;
}): Promise<boolean> {
  const admins = getAdminEmails();
  if (!admins.length) return false;

  const esc = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const reasonLabels: Record<string, string> = {
    warning_80pct: `Daily usage reached ${params.usagePct}% (${params.dailyRequests}/${params.dailySoftCap})`,
    rate_limited: 'Repeated Gemini rate limits (HTTP 429)',
    exhausted: 'Daily Gemini free-tier / quota exhausted (HTTP 429)',
    billing_blocked: 'Gemini project billing / free-trial access blocked (HTTP 403)',
    invalid: 'Gemini API key rejected as invalid (HTTP 400/401)',
  };

  const headline = reasonLabels[params.alertReason] || params.alertReason;
  const setupHint = params.isDedicated
    ? 'Check Google AI Studio billing & quotas for your dedicated enrichment project, or add a backup key to GEMINI_ENRICHMENT_API_KEYS in Supabase Edge Function secrets.'
    : 'You are currently running enrichment on the shared GEMINI_API_KEY test slot. Create a dedicated API key in a separate Google Cloud project and save it as GEMINI_ENRICHMENT_API_KEY in Supabase Edge Function secrets to isolate quotas cleanly.';

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;padding:20px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;color:#0f172a">
      <div style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#dc2626;margin-bottom:6px">Choice Properties · AI Enrichment Quota Alert</div>
      <h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">${esc(headline)}</h2>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6">
        <strong>Key Slot:</strong> ${esc(params.keyLabel)}<br>
        <strong>Usage Today (UTC):</strong> ${params.dailyRequests} / ${params.dailySoftCap} (${params.usagePct}%)<br>
        ${params.errorDetail ? `<strong>Last API Response:</strong> ${esc(params.errorDetail)}<br>` : ''}
      </p>
      <div style="background:#f8fafc;border-left:4px solid #0284c7;padding:12px 14px;margin:14px 0;font-size:13.5px;line-height:1.55">
        <strong>Zero-Downtime Fallback Active:</strong> While this alert is unresolved, Choice Properties automatically fails over to any backup key or the deterministic multi-persona description composer so client share links continue generating safely.<br><br>
        <strong>Recommended Next Step:</strong> ${esc(setupHint)}
      </div>
    </div>
  `;

  try {
    const res = await sendEmail({
      to: admins[0],
      cc: admins.slice(1).join(', ') || null,
      subject: `Choice Properties Alert: Gemini Enrichment ${params.alertReason.replace(/_/g, ' ')} (${params.keyLabel})`,
      html,
    });
    return res.ok;
  } catch {
    return false;
  }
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
  const { keys, usingSharedTestKey } = await resolveGeminiEnrichmentKeys();
  if (!keys.length) {
    return {
      ok: false,
      text: null,
      model: null,
      keyLabel: null,
      usingSharedKey: false,
      quotaStatus: 'not_configured',
      error: 'no_gemini_key_configured',
      alertSent: false,
    };
  }

  const softCap = getDailySoftCap();
  const todayUtc = new Date().toISOString().slice(0, 10);

  // Load current cooldown states cleanly (non-fatal if table not queried)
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
    // Continue even if state read fails
  }

  const usableKeys = keys.filter((k) => {
    const st = stateMap.get(k.fingerprint);
    if (!st) return true;
    const isSameDay = String(st.usage_date || '') === todayUtc;
    const status = String(st.status || 'healthy');
    if (status === 'invalid' || status === 'billing_blocked') return false;
    if (isSameDay && status === 'exhausted') return false;
    const cd = st.cooldown_until ? Date.parse(String(st.cooldown_until)) : 0;
    if (cd > Date.now()) return false;
    return true;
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
  let lastError = 'gemini_request_failed';
  let lastStatus = 'error';
  let anyAlertSent = false;

  for (const key of usableKeys) {
    const modelsToTry = primaryModel === FALLBACK_MODEL ? [primaryModel] : [primaryModel, FALLBACK_MODEL];
    for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
      const model = modelsToTry[mIdx];
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key.token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: params.prompt }] }],
              generationConfig: {
                temperature: params.temperature ?? 0.35,
                maxOutputTokens: params.maxOutputTokens ?? 420,
              },
            }),
            signal: AbortSignal.timeout(timeoutMs),
          },
        );

        if (res.ok) {
          const gj = await res.json();
          const txt = gj?.candidates?.[0]?.content?.parts?.[0]?.text;
          const cleanTxt = typeof txt === 'string' ? txt.trim() : '';
          if (cleanTxt.length >= 40) {
            let quotaStatus = 'healthy';
            try {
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
        // Try fallback model ONLY if HTTP 404 model not found
        if (res.status === 404 && mIdx === 0 && modelsToTry.length > 1) {
          continue;
        }

        const classified = classifyGeminiFailure(res.status, errBody);
        lastError = classified.summary;
        lastStatus = classified.nextStatus;

        try {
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
          // Non-fatal logging failure
        }
        break; // Move to next key candidate on quota/auth error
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

export async function getGeminiKeyPoolStatus(adminClient: SupabaseClient): Promise<GeminiPoolHealthSummary> {
  const { keys, dedicatedConfigured, usingSharedTestKey } = await resolveGeminiEnrichmentKeys();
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
    const reqs = sameDay ? Number(st.daily_requests || 0) : 0;
    const succ = sameDay ? Number(st.daily_successes || 0) : 0;
    const fail = sameDay ? Number(st.daily_failures || 0) : 0;
    const rawStatus = st ? String(st.status || 'healthy') : 'healthy';
    const effectiveStatus =
      !sameDay && (rawStatus === 'exhausted' || rawStatus === 'rate_limited' || rawStatus === 'warning_80pct')
        ? 'healthy'
        : rawStatus;

    return {
      key_label: k.label,
      is_dedicated_enrichment: k.isDedicatedEnrichment,
      status: effectiveStatus,
      daily_requests: reqs,
      daily_successes: succ,
      daily_failures: fail,
      daily_soft_cap: softCap,
      usage_pct: Math.min(100, Math.round((reqs / softCap) * 1000) / 10),
      last_http_status: st?.last_http_status != null ? Number(st.last_http_status) : null,
      last_error: st?.last_error ? String(st.last_error) : null,
      last_used_at: st?.last_used_at ? String(st.last_used_at) : null,
      cooldown_until: st?.cooldown_until ? String(st.cooldown_until) : null,
    };
  });

  const alertActive = summaryKeys.some((k) => k.status !== 'healthy');

  return {
    dedicated_configured: dedicatedConfigured,
    using_shared_test_key: usingSharedTestKey,
    configured_key_count: keys.length,
    daily_soft_cap: softCap,
    keys: summaryKeys,
    alert_active: alertActive,
  };
}
