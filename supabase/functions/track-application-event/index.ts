// Choice Properties — Real-Time Application Tracking & Recovery Edge Function
//
// Modes:
//   1. Public ingestion (POST, no auth required, strictly rate-limited & PII-stripped):
//      Accepts single or batched events from /apply/start and /apply/index.html
//      (supports fetch + navigator.sendBeacon).
//   2. Admin recovery action (POST with action='send_recovery_email', requires admin JWT):
//      Sends a polite one-click resume/help email via the GAS relay and logs it.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { isDbRateLimited } from '../_shared/rate-limit.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { getSiteUrl } from '../_shared/config.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const SESSION_ID_RE = /^[A-Za-z0-9_-]{12,128}$/;
const TOKEN_RE = /^[A-Za-z0-9_\-]{12,128}$/;

const ALLOWED_EVENTS = new Set([
  'guide_viewed',
  'guide_cta_clicked',
  'guide_lang_toggled',
  'form_loaded',
  'draft_resumed',
  'step_viewed',
  'step_completed',
  'step_back',
  'field_focused',
  'field_interacted',
  'validation_failed',
  'co_applicant_added',
  'co_applicant_removed',
  'doc_selected',
  'doc_removed',
  'doc_upload_started',
  'doc_upload_succeeded',
  'doc_upload_failed',
  'save_modal_opened',
  'draft_saved',
  'draft_save_failed',
  'start_over_opened',
  'start_over_confirmed',
  'lang_switched',
  'payment_method_selected',
  'credit_toggled',
  'submit_attempted',
  'submit_failed',
  'submitted',
  'tab_hidden',
  'tab_visible',
  'session_exit',
  'heartbeat',
]);

const ALLOWED_STATUSES = new Set([
  'viewing_guide',
  'in_progress',
  'submitting',
  'submitted',
  'abandoned',
  'errored',
]);

const ALLOWED_DEVICES = new Set(['mobile', 'tablet', 'desktop']);
const ALLOWED_LOCALES = new Set(['en', 'es']);
const ALLOWED_SOURCES = new Set(['public', 'private_share', 'direct', 'resume']);

// Sensitive keys that must NEVER appear in tracking metadata or field logs
const SENSITIVE_KEY_RE = /(ssn|social.?security|gov.*id|id.?num|driver.?licen|passport|itin|dob|birth|bank|routing|account.?num|card.?num|cvv|cvc|pin|password|secret|csrf|token|base64|_docfile)/i;

function safeStr(val: unknown, maxLen = 120): string | null {
  if (val == null) return null;
  const s = String(val).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function safeFieldName(val: unknown): string | null {
  const s = safeStr(val, 80);
  if (!s) return null;
  if (SENSITIVE_KEY_RE.test(s)) return '[protected_field]';
  return s.replace(/[^\w\s.\-:/\[\]]/g, '').trim().slice(0, 80) || null;
}

function safeReason(val: unknown): string | null {
  const s = safeStr(val, 180);
  if (!s) return null;
  // Scrub accidental emails or digit sequences >= 6 digits (e.g. phone/ID/SSN typed into an error message)
  return s
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b\d{6,}\b/g, '[number]')
    .slice(0, 180);
}

function safeInt(val: unknown, min = 0, max = 1_000_000_000): number | null {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safeMeta(raw: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 12) break;
    const key = safeStr(k, 40);
    if (!key || SENSITIVE_KEY_RE.test(key)) continue;
    if (typeof v === 'boolean') {
      out[key] = v;
      count++;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.round(v * 100) / 100;
      count++;
    } else if (typeof v === 'string') {
      const cleaned = safeReason(v);
      if (cleaned) {
        out[key] = cleaned.slice(0, 80);
        count++;
      }
    }
  }
  return out;
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || '';
  return (fwd.split(',')[0] || req.headers.get('cf-connecting-ip') || 'unknown').trim();
}

function mergeIntArray(existing: unknown, additions: number[]): number[] {
  const set = new Set<number>();
  if (Array.isArray(existing)) {
    for (const v of existing) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0 && n <= 7) set.add(n);
    }
  }
  for (const n of additions) {
    if (Number.isInteger(n) && n >= 0 && n <= 7) set.add(n);
  }
  return Array.from(set).sort((a, b) => a - b);
}

function mergeFieldsTouched(existing: unknown, additions: string[]): string[] {
  const set = new Set<string>();
  if (Array.isArray(existing)) {
    for (const v of existing) {
      if (typeof v === 'string' && v.trim()) set.add(v.trim());
    }
  }
  for (const f of additions) {
    if (f && set.size < 120) set.add(f);
  }
  return Array.from(set).slice(0, 120);
}

function mergeStepTimings(existing: unknown, incoming: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    for (const [k, v] of Object.entries(existing as Record<string, unknown>)) {
      const ms = safeInt(v, 0, 86_400_000);
      if (/^[0-7]$/.test(k) && ms !== null) out[k] = ms;
    }
  }
  if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
    for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
      const ms = safeInt(v, 0, 86_400_000);
      if (/^[0-7]$/.test(k) && ms !== null) {
        out[k] = Math.max(out[k] || 0, ms);
      }
    }
  }
  return out;
}

function calcPercent(step: number, status: string): number {
  if (status === 'submitted' || step >= 7) return 100;
  if (step <= 0) return 5;
  return Math.min(95, Math.round((step / 6) * 90));
}

function escHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function verifyAdmin(req: Request): Promise<{ ok: boolean; userId?: string; userEmail?: string }> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false };
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return { ok: false };
  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  return { ok: !!role, userId: user.id, userEmail: user.email || 'admin' };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') return jsonErr(405, 'Method not allowed');

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 64_000) return jsonErr(413, 'Payload too large');
    body = JSON.parse(raw);
  } catch {
    return jsonErr(400, 'Invalid JSON body');
  }

  // ── Authenticated Admin Action: Send one-click recovery / resume email ────
  if (body.action === 'send_recovery_email') {
    const auth = await verifyAdmin(req);
    if (!auth.ok) return jsonErr(401, 'Admin authentication required');

    const sessionId = safeStr(body.session_id, 128) || '';
    if (!SESSION_ID_RE.test(sessionId)) return jsonErr(400, 'Invalid session_id');

    const { data: sess, error: sErr } = await supabase
      .from('application_sessions')
      .select('*')
      .eq('session_id', sessionId)
      .maybeSingle();

    if (sErr || !sess) return jsonErr(404, 'Session not found');
    const toEmail = String(sess.applicant_email || '').trim().toLowerCase();
    if (!toEmail || !toEmail.includes('@')) {
      return jsonErr(400, 'This applicant has not entered an email address yet.');
    }

    const customNote = safeStr(body.message, 600) || '';
    const siteUrl = getSiteUrl();
    const isEs = sess.locale === 'es';
    let resumeUrl = `${siteUrl}/apply/start.html${sess.property_id ? `?id=${encodeURIComponent(String(sess.property_id))}` : ''}`;
    if (sess.draft_token && TOKEN_RE.test(String(sess.draft_token))) {
      resumeUrl = `${siteUrl}/apply/?resume=${encodeURIComponent(String(sess.draft_token))}`;
    } else if (sess.property_id) {
      resumeUrl = `${siteUrl}/apply/index.html?ack=1&id=${encodeURIComponent(String(sess.property_id))}`;
    }

    const firstName = String(sess.applicant_name || '').trim().split(/\s+/)[0] || (isEs ? 'Hola' : 'there');
    const propLabel = String(sess.property_address || (isEs ? 'su solicitud de alquiler' : 'your rental application'));
    const stepNum = Math.max(1, Number(sess.furthest_step || sess.current_step || 1));

    const subject = isEs
      ? `¿Necesita ayuda para terminar su solicitud? — ${propLabel}`
      : `Need help finishing your application? — ${propLabel}`;

    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px 20px;color:#18212b;">
        <div style="font-size:14px;font-weight:700;color:#0f2b46;padding-bottom:8px;border-bottom:2px solid #b8924a;margin-bottom:16px;">Choice Properties</div>
        <h2 style="color:#0f2b46;font-size:18px;margin:0 0 12px;">${isEs ? `Hola ${escHtml(firstName)},` : `Hi ${escHtml(firstName)},`}</h2>
        <p style="font-size:14px;line-height:1.6;">
          ${isEs
            ? `Vimos que comenzó su solicitud para <strong>${escHtml(propLabel)}</strong> (Paso ${stepNum} de 6). Si tuvo algún problema o desea continuarla, puede retomar justo donde lo dejó.`
            : `We noticed you started your rental application for <strong>${escHtml(propLabel)}</strong> (Step ${stepNum} of 6). If you ran into any trouble or want to finish when you're ready, you can pick up right where you left off.`}
        </p>
        ${customNote ? `<div style="background:#f8fafc;border-left:3px solid #0f2b46;padding:12px 14px;margin:14px 0;font-size:14px;line-height:1.5;">${escHtml(customNote)}</div>` : ''}
        <p style="margin:20px 0;">
          <a href="${escHtml(resumeUrl)}" style="background:#0f2b46;color:#ffffff;padding:11px 22px;border-radius:4px;text-decoration:none;font-weight:600;font-size:14px;display:inline-block;">
            ${isEs ? 'Continuar Mi Solicitud' : 'Continue My Application'}
          </a>
        </p>
        <p style="color:#526579;font-size:13px;">${isEs ? '¿Prefiere ayuda directa? Responda a este correo y nuestro equipo le asistirá.' : 'Questions or stuck on a step? Just reply directly to this email and our team will help.'}</p>
        <p style="color:#64748b;font-size:12px;margin-top:18px;padding-top:12px;border-top:1px solid #e2e8f0;">Choice Properties</p>
      </div>`;

    const res = await sendEmail({ to: toEmail, subject, html, threadKey: sessionId.slice(0, 24), preferThread: false });
    try {
      await supabase.from('email_logs').insert({
        app_id: sess.converted_app_id || null,
        type: 'application_recovery',
        recipient: toEmail,
        status: res.ok ? 'sent' : 'failed',
        provider: res.provider,
        error_msg: res.ok ? null : (res.error || 'send failed'),
      });
    } catch (_) {}

    if (!res.ok) {
      return jsonErr(502, `Could not send recovery email: ${res.error || 'GAS relay error'}`);
    }

    const nowIso = new Date().toISOString();
    await supabase.from('application_sessions').update({
      recovery_email_sent_at: nowIso,
      recovery_email_count: Number(sess.recovery_email_count || 0) + 1,
    }).eq('session_id', sessionId);

    await supabase.from('application_events').insert({
      session_id: sessionId,
      event_type: 'admin_resume_email_sent',
      step_number: Number(sess.current_step || 0),
      reason: `Sent by ${auth.userEmail || 'admin'}`,
      meta: { has_draft_token: Boolean(sess.draft_token) },
    });

    return jsonOk({ ok: true, to: toEmail, sent_at: nowIso });
  }

  // ── Public Event Ingestion (rate-limited, sanitized) ──────────────────────
  const ip = getClientIp(req);
  if (await isDbRateLimited(ip, 'track-app-event', 120, 60_000)) {
    return jsonErr(429, 'Rate limit exceeded');
  }

  const sessionId = safeStr(body.session_id, 128) || '';
  if (!SESSION_ID_RE.test(sessionId)) {
    return jsonErr(400, 'Invalid session_id');
  }

  const sessInput = (body.session && typeof body.session === 'object' && !Array.isArray(body.session))
    ? (body.session as Record<string, unknown>)
    : {};

  const rawEvents = Array.isArray(body.events)
    ? body.events.slice(0, 30)
    : (body.event_type ? [{
        event_type: body.event_type,
        step_number: body.step_number,
        field_name: body.field_name,
        reason: body.reason,
        duration_ms: body.duration_ms,
        meta: body.meta,
      }] : []);

  const validEvents: Array<{
    session_id: string;
    event_type: string;
    step_number: number;
    field_name: string | null;
    reason: string | null;
    duration_ms: number | null;
    meta: Record<string, string | number | boolean>;
  }> = [];

  for (const item of rawEvents) {
    if (!item || typeof item !== 'object') continue;
    const ev = item as Record<string, unknown>;
    const eventType = String(ev.event_type || '').trim();
    if (!ALLOWED_EVENTS.has(eventType)) continue;
    validEvents.push({
      session_id: sessionId,
      event_type: eventType,
      step_number: safeInt(ev.step_number, 0, 7) ?? 0,
      field_name: safeFieldName(ev.field_name),
      reason: safeReason(ev.reason),
      duration_ms: safeInt(ev.duration_ms, 0, 86_400_000),
      meta: safeMeta(ev.meta),
    });
  }

  if (!validEvents.length && !Object.keys(sessInput).length) {
    return jsonOk({ ok: true, accepted: 0 });
  }

  const { data: existing } = await supabase
    .from('application_sessions')
    .select('*')
    .eq('session_id', sessionId)
    .maybeSingle();

  const nowIso = new Date().toISOString();

  // Compute step progression & counters from event batch
  const visitedAdd: number[] = [];
  const completedAdd: number[] = [];
  const touchedAdd: string[] = [];
  let valErrInc = 0;
  let submitAttemptInc = 0;
  let uploadAttemptInc = 0;
  let uploadFailInc = 0;
  let backNavInc = 0;
  let resumeInc = 0;
  let startOverInc = 0;
  let saveModalInc = 0;
  let draftSavedInc = 0;
  let tabHiddenInc = 0;
  let lastErrorField: string | null = existing?.last_error_field || null;
  let lastErrorReason: string | null = existing?.last_error_reason || null;
  let lastEventType: string | null = existing?.last_event_type || null;
  let statusFromEvents: string | null = null;
  let convertedAppId: string | null = existing?.converted_app_id || null;
  let submittedAt: string | null = existing?.submitted_at || null;
  let maxStepFromEvents = 0;
  let latestStepFromEvents: number | null = null;

  for (const ev of validEvents) {
    lastEventType = ev.event_type;
    if (ev.step_number > maxStepFromEvents) maxStepFromEvents = ev.step_number;
    if (['guide_viewed', 'form_loaded', 'step_viewed', 'step_back', 'submitted'].includes(ev.event_type)) {
      visitedAdd.push(ev.step_number);
      latestStepFromEvents = ev.step_number;
    }
    if (ev.event_type === 'step_completed' || ev.event_type === 'guide_cta_clicked') {
      completedAdd.push(ev.step_number);
    }
    if (ev.event_type === 'field_focused' || ev.event_type === 'field_interacted') {
      if (ev.field_name) touchedAdd.push(ev.field_name);
    }
    if (ev.event_type === 'validation_failed') {
      valErrInc++;
      lastErrorField = ev.field_name || lastErrorField;
      lastErrorReason = ev.reason || 'Validation failed';
    }
    if (ev.event_type === 'submit_attempted') {
      submitAttemptInc++;
      statusFromEvents = 'submitting';
    }
    if (ev.event_type === 'submit_failed') {
      lastErrorField = ev.field_name || 'submit';
      lastErrorReason = ev.reason || 'Submit failed';
      statusFromEvents = 'errored';
    }
    if (ev.event_type === 'doc_upload_started') uploadAttemptInc++;
    if (ev.event_type === 'doc_upload_failed') {
      uploadFailInc++;
      lastErrorField = ev.field_name || 'document_upload';
      lastErrorReason = ev.reason || 'Upload failed';
    }
    if (ev.event_type === 'step_back') backNavInc++;
    if (ev.event_type === 'draft_resumed') resumeInc++;
    if (ev.event_type === 'start_over_confirmed') startOverInc++;
    if (ev.event_type === 'save_modal_opened') saveModalInc++;
    if (ev.event_type === 'draft_saved') draftSavedInc++;
    if (ev.event_type === 'tab_hidden') tabHiddenInc++;
    if (ev.event_type === 'submitted') {
      statusFromEvents = 'submitted';
      latestStepFromEvents = 7;
      maxStepFromEvents = 7;
      completedAdd.push(6, 7);
      const appRef = safeStr(ev.meta.app_id, 60);
      if (appRef) convertedAppId = appRef;
      if (!submittedAt) submittedAt = nowIso;
    }
  }

  const incomingStep = safeInt(sessInput.current_step, 0, 7);
  const currentStep = existing?.status === 'submitted' || statusFromEvents === 'submitted'
    ? 7
    : (latestStepFromEvents ?? incomingStep ?? existing?.current_step ?? 0);

  const furthestStep = Math.max(
    Number(existing?.furthest_step || 0),
    safeInt(sessInput.furthest_step, 0, 7) ?? 0,
    maxStepFromEvents,
    currentStep,
  );

  let nextStatus = existing?.status || 'viewing_guide';
  if (existing?.status === 'submitted' || statusFromEvents === 'submitted') {
    nextStatus = 'submitted';
  } else if (statusFromEvents) {
    nextStatus = statusFromEvents;
  } else if (typeof sessInput.status === 'string' && ALLOWED_STATUSES.has(sessInput.status)) {
    nextStatus = sessInput.status === 'submitted' ? nextStatus : sessInput.status;
  } else if (currentStep >= 1 && nextStatus !== 'submitted') {
    nextStatus = 'in_progress';
  } else if (validEvents.some(e => e.event_type === 'session_exit') && nextStatus !== 'submitted') {
    nextStatus = 'abandoned';
  }

  const devRaw = String(sessInput.device_type || existing?.device_type || 'desktop').toLowerCase();
  const deviceType = ALLOWED_DEVICES.has(devRaw) ? devRaw : 'desktop';
  const locRaw = String(sessInput.locale || existing?.locale || 'en').toLowerCase();
  const locale = ALLOWED_LOCALES.has(locRaw) ? locRaw : 'en';
  const srcRaw = String(sessInput.share_source || existing?.share_source || 'direct').toLowerCase();
  const shareSource = ALLOWED_SOURCES.has(srcRaw) ? srcRaw : 'direct';

  const safeEmailRaw = safeStr(sessInput.applicant_email, 200);
  const applicantEmail = (safeEmailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(safeEmailRaw))
    ? safeEmailRaw.toLowerCase()
    : (existing?.applicant_email || null);

  const rawDraftToken = safeStr(sessInput.draft_token, 128);
  const draftToken = (rawDraftToken && TOKEN_RE.test(rawDraftToken))
    ? rawDraftToken
    : (existing?.draft_token || null);

  const totalActiveMs = Math.max(
    Number(existing?.total_active_ms || 0),
    safeInt(sessInput.total_active_ms, 0, 86_400_000) ?? 0,
  );

  const row = {
    session_id: sessionId,
    draft_token: draftToken,
    property_id: safeStr(sessInput.property_id, 100) || existing?.property_id || null,
    property_address: safeStr(sessInput.property_address, 200) || existing?.property_address || null,
    property_city: safeStr(sessInput.property_city, 100) || existing?.property_city || null,
    property_state: safeStr(sessInput.property_state, 20) || existing?.property_state || null,
    is_private_placement: sessInput.is_private_placement === true || existing?.is_private_placement === true,
    share_source: shareSource,
    locale,
    device_type: deviceType,
    browser: safeStr(sessInput.browser, 60) || existing?.browser || null,
    os: safeStr(sessInput.os, 60) || existing?.os || null,
    viewport: safeStr(sessInput.viewport, 30) || existing?.viewport || null,
    referrer_domain: safeStr(sessInput.referrer_domain, 120) || existing?.referrer_domain || null,
    utm_source: safeStr(sessInput.utm_source, 80) || existing?.utm_source || null,
    utm_medium: safeStr(sessInput.utm_medium, 80) || existing?.utm_medium || null,
    utm_campaign: safeStr(sessInput.utm_campaign, 100) || existing?.utm_campaign || null,

    status: nextStatus,
    current_step: currentStep,
    furthest_step: furthestStep,
    percent_complete: Math.max(Number(existing?.percent_complete || 0), calcPercent(furthestStep, nextStatus)),
    visited_steps: mergeIntArray(existing?.visited_steps, visitedAdd),
    completed_steps: mergeIntArray(existing?.completed_steps, completedAdd),
    step_timings: mergeStepTimings(existing?.step_timings, sessInput.step_timings),
    fields_touched: mergeFieldsTouched(existing?.fields_touched, touchedAdd),
    fields_filled_count: safeInt(sessInput.fields_filled_count, 0, 500) ?? Number(existing?.fields_filled_count || 0),
    required_remaining_count: safeInt(sessInput.required_remaining_count, 0, 200) ?? Number(existing?.required_remaining_count || 0),

    validation_error_count: Number(existing?.validation_error_count || 0) + valErrInc,
    submit_attempt_count: Number(existing?.submit_attempt_count || 0) + submitAttemptInc,
    upload_attempt_count: Number(existing?.upload_attempt_count || 0) + uploadAttemptInc,
    upload_fail_count: Number(existing?.upload_fail_count || 0) + uploadFailInc,
    has_documents_count: safeInt(sessInput.has_documents_count, 0, 50) ?? Number(existing?.has_documents_count || 0),
    co_applicant_count: safeInt(sessInput.co_applicant_count, 0, 20) ?? Number(existing?.co_applicant_count || 0),
    back_nav_count: Number(existing?.back_nav_count || 0) + backNavInc,
    resume_count: Number(existing?.resume_count || 0) + resumeInc,
    start_over_count: Number(existing?.start_over_count || 0) + startOverInc,
    save_modal_open_count: Number(existing?.save_modal_open_count || 0) + saveModalInc,
    draft_saved_count: Number(existing?.draft_saved_count || 0) + draftSavedInc,
    tab_hidden_count: Number(existing?.tab_hidden_count || 0) + tabHiddenInc,
    total_active_ms: totalActiveMs,
    selected_payment_method: safeStr(sessInput.selected_payment_method, 60) || existing?.selected_payment_method || null,

    applicant_name: safeStr(sessInput.applicant_name, 120) || existing?.applicant_name || null,
    applicant_email: applicantEmail,
    applicant_phone: safeStr(sessInput.applicant_phone, 40) || existing?.applicant_phone || null,

    last_error_field: lastErrorField,
    last_error_reason: lastErrorReason,
    last_event_type: lastEventType,
    last_event_at: nowIso,
    converted_app_id: convertedAppId,
    submitted_at: submittedAt,
    last_seen_at: nowIso,
  };

  const { error: upsertErr } = await supabase
    .from('application_sessions')
    .upsert(row, { onConflict: 'session_id' });

  if (upsertErr) {
    console.error('application_sessions upsert error:', upsertErr.message);
    return jsonErr(500, 'Failed to record session state');
  }

  if (validEvents.length) {
    const { error: evErr } = await supabase
      .from('application_events')
      .insert(validEvents);
    if (evErr) {
      console.error('application_events insert error:', evErr.message);
    }
  }

  return jsonOk({ ok: true, accepted: validEvents.length, status: nextStatus, furthest_step: furthestStep });
});
