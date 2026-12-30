import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import {
  normalizeApplicantType,
  normalizeHouseholdPaymentMode,
  normalizeSubmissionMethod,
  getRoleDisplayLabel,
} from '../_shared/application-rules.ts';
import {
  generateUrlToken,
  sealJson,
  sealString,
  sha256Hex,
  unsealJson,
  unsealString,
} from '../_shared/household-crypto.ts';
import { getSiteUrl } from '../_shared/config.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const SESSION_ID_RE = /^[A-Za-z0-9_-]{12,128}$/;
const MEMBER_UID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DISALLOWED_PAYMENT_METHODS = new Set(['zelle', 'other']);

function s(val: unknown, maxLen = 500): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function ageInYears(dob: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob.trim());
  if (!m) return null;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(dt.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dt.getUTCFullYear();
  const moDiff = now.getUTCMonth() - dt.getUTCMonth();
  if (moDiff < 0 || (moDiff === 0 && now.getUTCDate() < dt.getUTCDate())) age--;
  return age;
}

function sanitizePaymentPrefs(raw: unknown): Record<string, string | null> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const cleanMethod = (v: unknown): string | null => {
    const m = s(v, 80);
    if (!m || DISALLOWED_PAYMENT_METHODS.has(m.toLowerCase())) return null;
    return m;
  };
  const primary = cleanMethod(rec.primary_payment_method ?? rec.primary);
  const alt = cleanMethod(rec.alternative_payment_method ?? rec.alternative);
  const third = cleanMethod(rec.third_choice_payment_method ?? rec.third);
  if (!primary && !alt && !third) return null;
  return {
    primary_payment_method: primary,
    alternative_payment_method: alt,
    third_choice_payment_method: third,
  };
}

function buildPublicMemberSummary(m: Record<string, unknown>) {
  return {
    member_uid: String(m.member_uid || ''),
    member_index: Number(m.member_index || 1),
    role: String(m.role || 'Co-Applicant'),
    applicant_type: String(m.applicant_type || 'co_applicant'),
    submission_method: String(m.submission_method || 'primary_completed'),
    status: String(m.status || 'draft'),
    screening_consent: m.screening_consent === true,
    completed_at: m.completed_at || null,
    opened_at: m.opened_at || null,
    open_count: Number(m.open_count || 0),
    has_invite: Boolean(m.invite_token_hash),
    has_payment_preferences: Boolean(m.payment_preferences),
  };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required');

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonErr(400, 'Invalid JSON body');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonErr(400, 'Invalid JSON body');
  }

  const action = s(body.action, 64).toLowerCase();

  // ── 1. sync_session: upsert pre-submission household coordinator session ──
  if (action === 'sync_session') {
    const draftSessionId = s(body.draft_session_id, 128);
    if (!SESSION_ID_RE.test(draftSessionId)) {
      return jsonErr(400, 'Valid draft_session_id is required.');
    }

    const { data: existing } = await supabase
      .from('household_sync_sessions')
      .select('id, primary_status')
      .eq('draft_session_id', draftSessionId)
      .maybeSingle();

    if (existing?.primary_status === 'submitted') {
      return jsonErr(409, 'This household session has already been submitted.');
    }

    const paymentMode = normalizeHouseholdPaymentMode(body.household_payment_mode);
    const feePayerUid = MEMBER_UID_RE.test(s(body.fee_payer_uid, 40))
      ? s(body.fee_payer_uid, 40)
      : 'primary';
    const primaryStatusRaw = s(body.primary_status, 32).toLowerCase();
    const primaryStatus = primaryStatusRaw === 'ready_locked' ? 'ready_locked' : 'editing';
    const primaryEmail = s(body.primary_email, 200).toLowerCase();
    const sealedPrimaryPayload = (body.primary_payload && typeof body.primary_payload === 'object')
      ? await sealJson(body.primary_payload)
      : undefined;

    const nowIso = new Date().toISOString();
    const sessionRow: Record<string, unknown> = {
      draft_session_id: draftSessionId,
      property_id: s(body.property_id, 120) || null,
      property_address: s(body.property_address, 300) || null,
      share_token: s(body.share_token, 128) || null,
      preferred_language: s(body.preferred_language, 8) === 'es' ? 'es' : 'en',
      primary_first_name: s(body.primary_first_name, 100) || null,
      primary_last_name: s(body.primary_last_name, 100) || null,
      primary_email: EMAIL_RE.test(primaryEmail) ? primaryEmail : null,
      primary_phone: s(body.primary_phone, 60) || null,
      primary_status: primaryStatus,
      primary_locked_at: primaryStatus === 'ready_locked' ? nowIso : null,
      household_payment_mode: paymentMode,
      fee_payer_uid: feePayerUid,
      updated_at: nowIso,
    };
    if (sealedPrimaryPayload !== undefined) {
      sessionRow.primary_payload = sealedPrimaryPayload;
    }

    const { data: session, error: upsertErr } = await supabase
      .from('household_sync_sessions')
      .upsert(sessionRow, { onConflict: 'draft_session_id' })
      .select('id, draft_session_id, primary_status, household_payment_mode, fee_payer_uid, expires_at')
      .single();

    if (upsertErr || !session) {
      console.error('[household-sync] session upsert failed:', upsertErr?.message);
      return jsonErr(500, 'Could not save household session.');
    }

    // Upsert member stubs without clobbering already-completed self-submissions
    const membersInput = Array.isArray(body.members) ? body.members.slice(0, 10) : [];
    for (let i = 0; i < membersInput.length; i++) {
      const m = membersInput[i] as Record<string, unknown>;
      if (!m || typeof m !== 'object') continue;
      const rawUid = s(m.member_uid, 40);
      const memberUid = MEMBER_UID_RE.test(rawUid) ? rawUid : `member-${i + 1}`;
      const appType = normalizeApplicantType(m.applicant_type || m.role, false);
      const normalizedType = appType === 'primary' ? 'co_applicant' : appType;
      const subMethod = normalizeSubmissionMethod(m.submission_method);
      const memberEmail = s(m.email, 200).toLowerCase();

      const { data: existingMember } = await supabase
        .from('household_sync_members')
        .select('id, status')
        .eq('session_id', session.id)
        .eq('member_uid', memberUid)
        .maybeSingle();

      if (existingMember?.status === 'completed') continue;

      const memberRow: Record<string, unknown> = {
        session_id: session.id,
        member_uid: memberUid,
        member_index: i + 1,
        role: s(m.role, 80) || getRoleDisplayLabel(normalizedType, 'en'),
        applicant_type: normalizedType,
        submission_method: subMethod,
        first_name: s(m.first_name, 100) || null,
        last_name: s(m.last_name, 100) || null,
        email: EMAIL_RE.test(memberEmail) ? memberEmail : null,
        phone: s(m.phone, 60) || null,
        status: existingMember?.status || (subMethod === 'invited' ? 'invited' : 'draft'),
        updated_at: nowIso,
      };

      const { error: mErr } = await supabase
        .from('household_sync_members')
        .upsert(memberRow, { onConflict: 'session_id,member_uid' });
      if (mErr) {
        console.error('[household-sync] member upsert failed:', mErr.message);
      }
    }

    const { data: members } = await supabase
      .from('household_sync_members')
      .select('member_uid, member_index, role, applicant_type, submission_method, status, screening_consent, completed_at, opened_at, open_count, invite_token_hash, payment_preferences')
      .eq('session_id', session.id)
      .order('member_index', { ascending: true });

    return jsonOk({
      success: true,
      session,
      members: (members || []).map((row) => buildPublicMemberSummary(row as Record<string, unknown>)),
    });
  }

  // ── 2. invite_member: generate encrypted + hashed invite link for member ──
  if (action === 'invite_member') {
    const draftSessionId = s(body.draft_session_id, 128);
    const memberUid = s(body.member_uid, 40);
    if (!SESSION_ID_RE.test(draftSessionId) || !MEMBER_UID_RE.test(memberUid)) {
      return jsonErr(400, 'Valid draft_session_id and member_uid are required.');
    }

    const { data: session } = await supabase
      .from('household_sync_sessions')
      .select('id, primary_status, expires_at')
      .eq('draft_session_id', draftSessionId)
      .maybeSingle();

    if (!session) return jsonErr(404, 'Household session not found.');
    if (session.primary_status === 'submitted') return jsonErr(409, 'Application already submitted.');

    const { data: member } = await supabase
      .from('household_sync_members')
      .select('id, status, invite_token_enc')
      .eq('session_id', session.id)
      .eq('member_uid', memberUid)
      .maybeSingle();

    if (!member) return jsonErr(404, 'Household member not found.');
    if (member.status === 'completed') return jsonErr(409, 'Member has already completed their section.');

    // Reuse active unrevoked link unless explicit rotate=true was requested
    if (body.rotate !== true && typeof member.invite_token_enc === 'string' && member.invite_token_enc.startsWith('hs1:')) {
      try {
        const existingRaw = await unsealString(member.invite_token_enc);
        return jsonOk({
          success: true,
          member_uid: memberUid,
          invite_url: `${getSiteUrl()}/co-applicant-consent.html?sync_token=${encodeURIComponent(existingRaw)}`,
          expires_at: session.expires_at,
          rotated: false,
        });
      } catch { /* fall through and mint a fresh token */ }
    }

    const rawToken = generateUrlToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const tokenEnc = await sealString(rawToken);

    const { error: updErr } = await supabase
      .from('household_sync_members')
      .update({
        submission_method: 'invited',
        status: 'invited',
        invite_token_hash: tokenHash,
        invite_token_enc: tokenEnc,
        updated_at: new Date().toISOString(),
      })
      .eq('id', member.id);

    if (updErr) {
      console.error('[household-sync] invite token save failed:', updErr.message);
      return jsonErr(500, 'Could not generate invite link.');
    }

    const inviteUrl = `${getSiteUrl()}/co-applicant-consent.html?sync_token=${encodeURIComponent(rawToken)}`;
    return jsonOk({
      success: true,
      member_uid: memberUid,
      invite_url: inviteUrl,
      expires_at: session.expires_at,
    });
  }

  // ── 3. get_member_by_token: load single invited member's sealed draft ──
  if (action === 'get_member_by_token') {
    const rawToken = s(body.token, 200);
    if (rawToken.length < 24) return jsonErr(400, 'Invalid invitation link.');
    const tokenHash = await sha256Hex(rawToken);

    const { data: member } = await supabase
      .from('household_sync_members')
      .select('id, session_id, member_uid, member_index, role, applicant_type, submission_method, first_name, last_name, email, phone, status, member_payload, ssn_mode, ssn_last4, payment_preferences, screening_consent, completed_at, opened_at, open_count')
      .eq('invite_token_hash', tokenHash)
      .maybeSingle();

    if (!member || member.status === 'revoked') {
      return jsonErr(404, 'Invitation link is invalid or revoked.');
    }

    const { data: session } = await supabase
      .from('household_sync_sessions')
      .select('id, property_address, preferred_language, primary_first_name, primary_last_name, primary_status, household_payment_mode, fee_payer_uid, expires_at')
      .eq('id', member.session_id)
      .maybeSingle();

    if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
      return jsonErr(410, 'This household invitation has expired.');
    }

    if (member.status !== 'completed') {
      const nowOpen = new Date().toISOString();
      await supabase
        .from('household_sync_members')
        .update({
          opened_at: member.opened_at || nowOpen,
          last_opened_at: nowOpen,
          open_count: (Number(member.open_count || 0) || 0) + 1,
        })
        .eq('id', member.id);
    }

    const unsealedPayload = await unsealJson(member.member_payload);
    const primaryName = `${session.primary_first_name || ''} ${session.primary_last_name || ''}`.trim() || 'Primary Applicant';
    const feePayerUid = String(session.fee_payer_uid || 'primary');
    let feePayerName = primaryName;
    let feePayerEmail = '';

    if (feePayerUid && feePayerUid !== 'primary') {
      const { data: payerRow } = await supabase
        .from('household_sync_members')
        .select('first_name, last_name, email')
        .eq('session_id', session.id)
        .eq('member_uid', feePayerUid)
        .maybeSingle();
      if (payerRow) {
        feePayerName = `${payerRow.first_name || ''} ${payerRow.last_name || ''}`.trim() || payerRow.email || primaryName;
        feePayerEmail = payerRow.email || '';
      }
    }

    const { data: syncDocs } = await supabase
      .from('household_sync_documents')
      .select('id, original_file_name, doc_type, doc_side, status, mime_type, created_at')
      .eq('session_id', session.id)
      .eq('member_uid', member.member_uid)
      .eq('status', 'uploaded')
      .order('created_at', { ascending: false });

    const documents = (syncDocs || []).map((d) => ({
      id: d.id,
      original_file_name: d.original_file_name,
      doc_type: d.doc_type,
      doc_side: d.doc_side || null,
      status: d.status,
      mime_type: d.mime_type,
      metadata: d.doc_side ? { doc_side: d.doc_side } : {},
      created_at: d.created_at,
    }));

    return jsonOk({
      success: true,
      member: {
        member_uid: member.member_uid,
        role: member.role,
        applicant_type: member.applicant_type,
        first_name: member.first_name || '',
        last_name: member.last_name || '',
        email: member.email || '',
        phone: member.phone || '',
        status: member.status,
        ssn_mode: member.ssn_mode || null,
        ssn_last4: member.ssn_last4 || null,
        payment_preferences: member.payment_preferences || null,
        screening_consent: member.screening_consent === true,
        completed_at: member.completed_at || null,
        payload: unsealedPayload,
      },
      documents,
      session: {
        property_address: session.property_address || '',
        preferred_language: session.preferred_language || 'en',
        primary_name: primaryName,
        primary_status: session.primary_status,
        household_payment_mode: session.household_payment_mode || 'centralized',
        fee_payer_uid: feePayerUid,
        fee_payer_name: feePayerName,
        fee_payer_email: feePayerEmail,
        expires_at: session.expires_at,
      },
    });
  }

  // ── 4. complete_member: invited member submits sealed details + consent ──
  if (action === 'complete_member') {
    const rawToken = s(body.token, 200);
    if (rawToken.length < 24) return jsonErr(400, 'Invalid invitation link.');
    if (body.screening_consent !== true) {
      return jsonErr(400, 'Please review and check the screening authorization box.');
    }

    const tokenHash = await sha256Hex(rawToken);
    const { data: member } = await supabase
      .from('household_sync_members')
      .select('id, session_id, member_uid, applicant_type, status')
      .eq('invite_token_hash', tokenHash)
      .maybeSingle();

    if (!member || member.status === 'revoked') {
      return jsonErr(404, 'Invitation link is invalid or revoked.');
    }

    const { data: session } = await supabase
      .from('household_sync_sessions')
      .select('id, primary_status, expires_at')
      .eq('id', member.session_id)
      .maybeSingle();

    if (!session || session.primary_status === 'submitted') {
      return jsonErr(409, 'This household application has already been submitted.');
    }
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      return jsonErr(410, 'This household invitation has expired.');
    }

    const payload = (body.member_payload && typeof body.member_payload === 'object' && !Array.isArray(body.member_payload))
      ? (body.member_payload as Record<string, unknown>)
      : null;
    if (!payload) return jsonErr(400, 'Missing member details.');

    const dob = s(payload.dob, 20);
    const age = ageInYears(dob);
    if (age === null || age < 18 || age > 120) {
      return jsonErr(400, 'A valid date of birth (18+) is required.');
    }
    if (!s(payload.current_address, 300)) {
      return jsonErr(400, 'Current address is required.');
    }
    if (!s(payload.employment_status, 80) || s(payload.monthly_income, 60) === '') {
      return jsonErr(400, 'Employment status and monthly gross income are required.');
    }

    const ssnMode = s(payload.ssn_mode, 32).toLowerCase() === 'alternative_id' ? 'alternative_id' : 'last4';
    let ssnLast4: string | null = null;
    if (ssnMode === 'alternative_id') {
      if (!s(payload.government_id_type, 80) || !s(payload.government_id_number, 100)) {
        return jsonErr(400, 'Please select a Government ID Type and enter your ID Number.');
      }
    } else {
      const digits = s(payload.ssn || payload.ssn_last4, 20).replace(/\D/g, '').slice(-4);
      if (digits.length !== 4 || digits === '0000') {
        return jsonErr(400, 'Please enter a valid last 4 digits of your SSN or choose Alternative ID.');
      }
      ssnLast4 = digits;
    }

    const { ssn: _rawSsn, ...safePayload } = payload;
    const sealedPayload = await sealJson({ ...safePayload, ssn_mode: ssnMode, ssn_last4: ssnLast4 });
    const payPrefs = sanitizePaymentPrefs(body.payment_preferences);
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;
    const ua = s(req.headers.get('user-agent'), 400) || null;
    const nowIso = new Date().toISOString();

    const memberUpdate: Record<string, unknown> = {
      status: 'completed',
      member_payload: sealedPayload,
      ssn_mode: ssnMode,
      ssn_last4: ssnLast4,
      payment_preferences: payPrefs,
      screening_consent: true,
      consent_version: s(body.consent_version, 20) || '2.0',
      consent_ip: ip,
      consent_user_agent: ua,
      completed_at: nowIso,
      updated_at: nowIso,
    };
    if (s(payload.phone, 60)) memberUpdate.phone = s(payload.phone, 60);
    if (s(payload.first_name, 100)) memberUpdate.first_name = s(payload.first_name, 100);
    if (s(payload.last_name, 100)) memberUpdate.last_name = s(payload.last_name, 100);

    const { error: updErr } = await supabase
      .from('household_sync_members')
      .update(memberUpdate)
      .eq('id', member.id);

    if (updErr) {
      console.error('[household-sync] complete_member failed:', updErr.message);
      return jsonErr(500, 'Could not save your household submission.');
    }

    return jsonOk({
      success: true,
      member_uid: member.member_uid,
      status: 'completed',
      completed_at: nowIso,
    });
  }

  // ── 5. get_session_status: non-PII status summary for primary applicant ──
  if (action === 'get_session_status') {
    const draftSessionId = s(body.draft_session_id, 128);
    if (!SESSION_ID_RE.test(draftSessionId)) {
      return jsonErr(400, 'Valid draft_session_id is required.');
    }

    const { data: session } = await supabase
      .from('household_sync_sessions')
      .select('id, primary_status, household_payment_mode, fee_payer_uid, submitted_app_id, expires_at')
      .eq('draft_session_id', draftSessionId)
      .maybeSingle();

    if (!session) return jsonOk({ success: true, exists: false, members: [] });

    const { data: members } = await supabase
      .from('household_sync_members')
      .select('member_uid, member_index, role, applicant_type, submission_method, status, screening_consent, completed_at, opened_at, open_count, invite_token_hash, payment_preferences')
      .eq('session_id', session.id)
      .order('member_index', { ascending: true });

    const { count: uploadedDocsCount } = await supabase
      .from('household_sync_documents')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', session.id)
      .eq('status', 'uploaded');

    return jsonOk({
      success: true,
      exists: true,
      session: {
        primary_status: session.primary_status,
        household_payment_mode: session.household_payment_mode,
        fee_payer_uid: session.fee_payer_uid,
        submitted_app_id: session.submitted_app_id || null,
        expires_at: session.expires_at,
        uploaded_documents_count: uploadedDocsCount || 0,
      },
      members: (members || []).map((row) => buildPublicMemberSummary(row as Record<string, unknown>)),
    });
  }

  return jsonErr(400, 'Unsupported action.');
});
