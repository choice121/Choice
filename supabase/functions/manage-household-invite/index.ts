/// <reference lib="deno.ns" />

import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { coApplicantScreeningConsentHtml } from '../_shared/email.ts';
import { getSiteUrl } from '../_shared/config.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { verifyPortalUploadToken } from '../_shared/upload-token.ts';
import {
  generateUrlToken,
  sealString,
  sha256Hex,
  unsealString,
} from '../_shared/household-crypto.ts';
import {
  getRoleDisplayLabel,
  normalizeApplicantType,
  normalizeSubmissionMethod,
} from '../_shared/application-rules.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function s(val: unknown, max = 250): string {
  return String(val ?? '').trim().slice(0, max);
}

interface AuthContext {
  role: 'admin' | 'portal';
  appId?: string;
}

async function authorizeRequest(
  req: Request,
  body: Record<string, unknown>,
  targetAppId: string,
  targetAppEmail: string,
): Promise<AuthContext | null> {
  // 1. Admin Supabase Auth Bearer JWT checked against admin_roles, OR primary applicant email match
  const bearer = req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer && bearer.split('.').length === 3) {
    try {
      const { data: authData, error: authErr } = await supabase.auth.getUser(bearer);
      if (!authErr && authData.user) {
        const { data: adminRole } = await supabase
          .from('admin_roles')
          .select('user_id')
          .eq('user_id', authData.user.id)
          .maybeSingle();
        if (adminRole) return { role: 'admin' };

        const userEmail = String(authData.user.email || '').trim().toLowerCase();
        const appEmail = String(targetAppEmail || '').trim().toLowerCase();
        if (appEmail && userEmail && userEmail === appEmail) {
          return { role: 'portal', appId: targetAppId };
        }
      }
    } catch { /* fall through to portal token check */ }
  }

  // 2. Signed HMAC portal_upload_token scoped to the exact application app_id
  const portalToken = s(body.portal_token || req.headers.get('x-portal-token'), 1024);
  if (portalToken) {
    const claims = await verifyPortalUploadToken(portalToken);
    if (claims && claims.app_id.toLowerCase() === targetAppId.toLowerCase()) {
      return { role: 'portal', appId: claims.app_id };
    }
  }
  return null;
}

function buildConsentUrl(rawToken: string): string {
  return `${getSiteUrl()}/co-applicant-consent.html#token=${rawToken}`;
}

async function mintTokenForApplicant(
  applicationUuid: string,
  applicantId: string,
  recipientEmail: string,
  revokeExisting: boolean,
): Promise<{ rawToken: string; inviteUrl: string; expiresAt: string } | null> {
  const nowIso = new Date().toISOString();
  if (revokeExisting) {
    await supabase
      .from('co_applicant_consent_tokens')
      .update({ revoked_at: nowIso })
      .eq('application_id', applicationUuid)
      .eq('applicant_id', applicantId)
      .is('consumed_at', null)
      .is('revoked_at', null);
  }

  const rawToken = generateUrlToken(32);
  const tokenHash = await sha256Hex(rawToken);
  const tokenEnc = await sealString(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

  const { error } = await supabase.from('co_applicant_consent_tokens').insert({
    application_id: applicationUuid,
    applicant_id: applicantId,
    token_hash: tokenHash,
    invite_token_enc: tokenEnc,
    recipient_email: recipientEmail.toLowerCase(),
    expires_at: expiresAt,
  });
  if (error) {
    console.error('[manage-household-invite] token insert failed:', error.message);
    return null;
  }

  return { rawToken, inviteUrl: buildConsentUrl(rawToken), expiresAt };
}

async function getLatestActiveToken(applicationUuid: string, applicantId: string) {
  const { data } = await supabase
    .from('co_applicant_consent_tokens')
    .select('token_hash, recipient_email, expires_at, consumed_at, revoked_at, opened_at, last_opened_at, open_count, invite_token_enc, created_at')
    .eq('application_id', applicationUuid)
    .eq('applicant_id', applicantId)
    .order('created_at', { ascending: false })
    .limit(5);

  const rows = (data || []) as Array<Record<string, unknown>>;
  const active = rows.find((r) => !r.revoked_at && !r.consumed_at && new Date(String(r.expires_at)).getTime() > Date.now());
  const latest = rows[0] || null;
  let inviteUrl: string | null = null;
  if (active && typeof active.invite_token_enc === 'string' && active.invite_token_enc.startsWith('hs1:')) {
    try {
      const raw = await unsealString(active.invite_token_enc);
      inviteUrl = buildConsentUrl(raw);
    } catch { /* ignore unseal mismatch */ }
  }
  return { active: active || null, latest, inviteUrl };
}

async function sendInviteEmail(
  app: Record<string, unknown>,
  applicant: Record<string, unknown>,
  inviteUrl: string,
): Promise<{ ok: boolean; error?: string }> {
  const locale: 'en' | 'es' = String(app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
  const appType = normalizeApplicantType(applicant.applicant_type || applicant.role, false);
  const subMethod = normalizeSubmissionMethod(applicant.submission_method);
  const primaryName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
  const appId = String(app.app_id || '');
  const to = String(applicant.email || '').trim().toLowerCase();
  const firstName = String(applicant.first_name || 'Applicant');

  const subject = locale === 'es'
    ? (subMethod === 'invited'
        ? `Acción requerida: complete sus datos y autorice evaluación (${appId})`
        : `Acción requerida: autorice su evaluación de alquiler (${appId})`)
    : (subMethod === 'invited'
        ? `Action required: complete your details & authorize screening (${appId})`
        : `Action required: authorize screening for Choice Properties application ${appId}`);

  const res = await sendEmail({
    to,
    subject,
    html: coApplicantScreeningConsentHtml(firstName, appId, inviteUrl, {
      applicantType: appType,
      roleLabel: getRoleDisplayLabel(appType, locale),
      submissionMethod: subMethod,
      primaryName,
      propertyAddress: String(app.property_address || ''),
      locale,
    }),
  });

  await supabase.from('email_logs').insert({
    app_id: appId,
    type: 'co_applicant_consent_invitation',
    recipient: to,
    status: res.ok ? 'sent' : 'failed',
    provider: res.provider,
    error_msg: res.ok ? null : (res.error || 'send failed'),
  });

  return { ok: Boolean(res.ok), error: res.error };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'Method not allowed.');

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonErr(400, 'Invalid request body.');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonErr(400, 'Invalid JSON body.');
  }

  const action = s(body.action, 40).toLowerCase();
  const rawAppUuid = s(body.application_id, 64);
  const rawAppCode = s(body.app_id, 80);

  // Lookup target application by UUID or app_id string
  let appQuery = supabase
    .from('applications')
    .select('id, app_id, first_name, last_name, email, property_address, preferred_language, household_payment_mode, fee_payer_role, fee_payer_name, fee_payer_email');
  if (UUID_RE.test(rawAppUuid)) appQuery = appQuery.eq('id', rawAppUuid);
  else if (rawAppCode) appQuery = appQuery.eq('app_id', rawAppCode);
  else return jsonErr(400, 'application_id or app_id is required.');

  const { data: app, error: appErr } = await appQuery.maybeSingle();
  if (appErr || !app) return jsonErr(404, 'Application not found.');

  const auth = await authorizeRequest(req, body, String(app.app_id), String(app.email || ''));
  if (!auth) return jsonErr(401, 'Valid administrator session or portal token is required.');

  const applicationUuid = String(app.id);

  // ── 1. list_links: non-PII status & active share URLs for pending members ──
  if (action === 'list_links') {
    const { data: members } = await supabase
      .from('application_applicants')
      .select('id, member_uid, applicant_index, is_primary, first_name, last_name, email, phone, role, applicant_type, submission_method, info_completed, screening_consent, screening_consent_timestamp, invite_opened_at, invite_last_opened_at, invite_open_count')
      .eq('application_id', applicationUuid)
      .order('applicant_index', { ascending: true });

    const out = [];
    for (const m of (members || []) as Array<Record<string, unknown>>) {
      if (m.is_primary) continue;
      const appType = normalizeApplicantType(m.applicant_type || m.role, false);
      const subMethod = normalizeSubmissionMethod(m.submission_method);
      const consented = m.screening_consent === true;
      const infoDone = m.info_completed === true;
      const { active, latest, inviteUrl } = await getLatestActiveToken(applicationUuid, String(m.id));
      const openCount = Math.max(Number(m.invite_open_count || 0), Number(latest?.open_count || 0));
      const openedAt = (m.invite_opened_at || latest?.opened_at || null) as string | null;
      const expired = !consented && !active && Boolean(latest) && new Date(String(latest?.expires_at || 0)).getTime() <= Date.now();

      const linkState = consented
        ? 'completed'
        : expired
          ? 'expired'
          : openCount > 0
            ? 'opened'
            : active
              ? 'not_opened'
              : 'not_sent';

      out.push({
        applicant_id: String(m.id),
        member_uid: String(m.member_uid || `member-${m.applicant_index || 1}`),
        name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || String(m.email || 'Household Member'),
        first_name: String(m.first_name || ''),
        email: String(m.email || ''),
        phone: String(m.phone || ''),
        applicant_type: appType,
        role_label: getRoleDisplayLabel(appType, String(app.preferred_language || '').startsWith('es') ? 'es' : 'en'),
        submission_method: subMethod,
        info_completed: infoDone,
        screening_consent: consented,
        link_state: linkState,
        open_count: openCount,
        opened_at: openedAt,
        last_opened_at: (m.invite_last_opened_at || latest?.last_opened_at || null) as string | null,
        expires_at: active ? String(active.expires_at) : null,
        invite_url: (!consented && active) ? inviteUrl : null,
      });
    }

    return jsonOk({
      success: true,
      app_id: app.app_id,
      property_address: app.property_address || '',
      household_payment_mode: app.household_payment_mode || 'centralized',
      members: out,
    });
  }

  // Remaining actions operate on a single non-primary applicant
  const applicantId = s(body.applicant_id, 64);
  if (!UUID_RE.test(applicantId)) return jsonErr(400, 'Valid applicant_id is required.');

  const { data: applicant } = await supabase
    .from('application_applicants')
    .select('id, application_id, is_primary, first_name, last_name, email, phone, role, applicant_type, submission_method, info_completed, screening_consent')
    .eq('id', applicantId)
    .eq('application_id', applicationUuid)
    .maybeSingle();

  if (!applicant || applicant.is_primary) return jsonErr(404, 'Additional household member not found.');
  if (applicant.screening_consent === true) {
    return jsonErr(409, 'This household member has already completed authorization.');
  }

  // ── 2. get_or_rotate_link: return active share link or mint a fresh one ──
  if (action === 'get_or_rotate_link') {
    const rotate = body.rotate === true;
    const recipientEmail = String(applicant.email || '').trim().toLowerCase();
    if (!recipientEmail) return jsonErr(400, 'Add an email address for this member before generating a link.');

    if (!rotate) {
      const existing = await getLatestActiveToken(applicationUuid, applicantId);
      if (existing.active && existing.inviteUrl) {
        return jsonOk({
          success: true,
          applicant_id: applicantId,
          invite_url: existing.inviteUrl,
          expires_at: String(existing.active.expires_at),
          rotated: false,
        });
      }
    }

    const minted = await mintTokenForApplicant(applicationUuid, applicantId, recipientEmail, true);
    if (!minted) return jsonErr(500, 'Could not generate a fresh private link.');
    return jsonOk({
      success: true,
      applicant_id: applicantId,
      invite_url: minted.inviteUrl,
      expires_at: minted.expiresAt,
      rotated: true,
    });
  }

  // ── 3. resend_email: re-email active (or newly rotated) link ──
  if (action === 'resend_email') {
    const rotate = body.rotate === true;
    const recipientEmail = String(applicant.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(recipientEmail)) return jsonErr(400, 'A valid email address is required before sending.');

    let inviteUrl: string | null = null;
    let expiresAt: string | null = null;
    if (!rotate) {
      const existing = await getLatestActiveToken(applicationUuid, applicantId);
      if (existing.active && existing.inviteUrl) {
        inviteUrl = existing.inviteUrl;
        expiresAt = String(existing.active.expires_at);
      }
    }
    if (!inviteUrl) {
      const minted = await mintTokenForApplicant(applicationUuid, applicantId, recipientEmail, true);
      if (!minted) return jsonErr(500, 'Could not generate a private invite link.');
      inviteUrl = minted.inviteUrl;
      expiresAt = minted.expiresAt;
    }

    const sent = await sendInviteEmail(app as Record<string, unknown>, applicant as Record<string, unknown>, inviteUrl);
    return jsonOk({
      success: true,
      applicant_id: applicantId,
      invite_url: inviteUrl,
      expires_at: expiresAt,
      email_sent: sent.ok,
      email_error: sent.ok ? null : (sent.error || 'send failed'),
    });
  }

  // ── 4. update_email: fix typo, revoke prior link, mint fresh link ──
  if (action === 'update_email') {
    const nextEmail = s(body.email, 200).toLowerCase();
    if (!EMAIL_RE.test(nextEmail)) return jsonErr(400, 'Please enter a valid email address.');

    // Prevent duplicate email within the same household application
    const { data: dupRows } = await supabase
      .from('application_applicants')
      .select('id, email')
      .eq('application_id', applicationUuid)
      .ilike('email', nextEmail)
      .neq('id', applicantId);
    if (Array.isArray(dupRows) && dupRows.length > 0) {
      return jsonErr(409, 'Another member on this application already uses that email address.');
    }

    const { error: updErr } = await supabase
      .from('application_applicants')
      .update({ email: nextEmail, updated_at: new Date().toISOString() })
      .eq('id', applicantId);
    if (updErr) return jsonErr(500, 'Could not update member email.');

    const minted = await mintTokenForApplicant(applicationUuid, applicantId, nextEmail, true);
    if (!minted) return jsonErr(500, 'Email updated, but could not generate a new invite link.');

    let emailSent = false;
    let emailError: string | null = null;
    if (body.send_email !== false) {
      const sent = await sendInviteEmail(
        app as Record<string, unknown>,
        { ...(applicant as Record<string, unknown>), email: nextEmail },
        minted.inviteUrl,
      );
      emailSent = sent.ok;
      emailError = sent.ok ? null : (sent.error || 'send failed');
    }

    return jsonOk({
      success: true,
      applicant_id: applicantId,
      email: nextEmail,
      invite_url: minted.inviteUrl,
      expires_at: minted.expiresAt,
      email_sent: emailSent,
      email_error: emailError,
    });
  }

  // ── 5. switch_mode: toggle pending member between invited and primary_completed ──
  if (action === 'switch_mode') {
    const nextMode = normalizeSubmissionMethod(body.submission_method);
    const nowIso = new Date().toISOString();
    const { error: updErr } = await supabase
      .from('application_applicants')
      .update({ submission_method: nextMode, updated_at: nowIso })
      .eq('id', applicantId);
    if (updErr) return jsonErr(500, 'Could not update member submission method.');

    if (nextMode === 'invited' && EMAIL_RE.test(String(applicant.email || '').trim().toLowerCase())) {
      const existing = await getLatestActiveToken(applicationUuid, applicantId);
      let inviteUrl = existing.inviteUrl;
      let expiresAt = existing.active ? String(existing.active.expires_at) : null;
      if (!existing.active || !inviteUrl) {
        const minted = await mintTokenForApplicant(applicationUuid, applicantId, String(applicant.email), true);
        if (minted) { inviteUrl = minted.inviteUrl; expiresAt = minted.expiresAt; }
      }
      return jsonOk({ success: true, applicant_id: applicantId, submission_method: nextMode, invite_url: inviteUrl, expires_at: expiresAt });
    }

    return jsonOk({ success: true, applicant_id: applicantId, submission_method: nextMode, invite_url: null });
  }

  return jsonErr(400, 'Unsupported action.');
});
