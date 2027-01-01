import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { syncCustomerLifecycle } from '../_shared/customer-sync.ts';
import {
  applicationConfirmationHtml,
  adminNotificationHtml,
  coApplicantScreeningConsentHtml,
  landlordNewApplicationHtml,
} from '../_shared/email.ts';
import { getAdminEmails, getAdminUrl, getSiteUrl } from '../_shared/config.ts';
import { generateMagicLoginUrl } from '../_shared/magic-login.ts';
import { isDbRateLimited } from '../_shared/rate-limit.ts';
import { getLandlordForProperty } from '../_shared/landlord-notify.ts';
import { normalizeSsnDigits } from '../_shared/ssn-crypto.ts';
import { createPortalUploadToken } from '../_shared/upload-token.ts';
import {
  calculateHouseholdApplicationFee,
  calculateHouseholdFinancials,
  getRoleDisplayLabel,
  isOccupyingRole,
  normalizeApplicantType as normalizeRoleType,
  normalizeHouseholdPaymentMode,
  normalizeSubmissionMethod,
  type ApplicantRole,
  type SubmissionMethod,
} from '../_shared/application-rules.ts';
import {
  type ClientOverridesSnapshot,
  sanitizeClientOverrides,
  sha256Hex,
} from '../_shared/batch-publishing.ts';
import { sealString, unsealJson } from '../_shared/household-crypto.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const ADMIN_EMAILS = getAdminEmails();

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateAppId(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  const ms = String(now.getMilliseconds()).padStart(3, '0');
  return `CP-${y}${m}${d}-${random}${ms}`;
}

function fv(val: FormDataEntryValue | string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function formatPhoneWithExtras(rawPhone: string, ext = '', phoneType = '', secondary = ''): string | null {
  const base = fv(rawPhone);
  const sec = fv(secondary);
  if (!base && !sec) return null;
  let out = base;
  const cleanExt = fv(ext).replace(/[^0-9A-Za-z]/g, '');
  if (out && cleanExt) out += ` ext. ${cleanExt}`;
  if (out && phoneType && phoneType.toLowerCase() !== 'mobile') out += ` (${phoneType})`;
  if (sec) out = out ? `${out} | Alt: ${sec}` : `Alt: ${sec}`;
  return out || null;
}

type SsnMode = 'last4' | 'alternative_id';
function normalizeSsnMode(raw: unknown): SsnMode {
  const s = fv(raw as string).toLowerCase();
  if (s === 'alternative_id' || s === 'alt' || s === 'itin' || s === 'no_ssn') return 'alternative_id';
  return 'last4';
}

async function resolveIdentityFields(params: {
  mode: SsnMode;
  rawSsn: string;
  govIdType: string;
  govIdNum: string;
  label: string;
}): Promise<{ ok: true; last4: string | null; masked: string | null; encrypted: string | null; hash: string | null } | { ok: false; error: string }> {
  if (params.mode === 'alternative_id') {
    if (!params.govIdType && !params.govIdNum) {
      return { ok: false, error: `${params.label}: Please select an Alternative Government ID / ITIN type or provide an ID number.` };
    }
    const marker = params.govIdType ? `ALT-ID (${params.govIdType.slice(0, 20)})` : 'ALT-ID-VERIFIED';
    return { ok: true, last4: null, masked: marker, encrypted: null, hash: null };
  }
  const d = normalizeSsnDigits(params.rawSsn);
  if (d.length < 4) {
    return { ok: false, error: `${params.label}: Please enter the last 4 digits of your Social Security Number.` };
  }
  const last4 = d.slice(-4);
  if (last4 === '0000') {
    return { ok: false, error: `${params.label}: Last 4 digits of SSN cannot be 0000.` };
  }
  return { ok: true, last4, masked: `XXX-XX-${last4}`, encrypted: null, hash: null };
}

function fBool(val: FormDataEntryValue | string | number | boolean | null | undefined): boolean | null {
  if (typeof val === 'boolean') return val;
  const s = fv(val).toLowerCase();
  if (['true', 'yes', '1', 'on'].includes(s)) return true;
  if (['false', 'no', '0', 'none', 'off'].includes(s)) return false;
  return null;
}

function fNum(val: FormDataEntryValue | string | number | null | undefined): number | null {
  const raw = fv(val);
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

const VALID_PAYMENT_STATUSES = new Set(['unpaid', 'paid', 'waived', 'refunded']);
function fPaymentStatus(val: FormDataEntryValue | string | null | undefined): string {
  const status = fv(val).toLowerCase();
  return VALID_PAYMENT_STATUSES.has(status) ? status : 'unpaid';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || '';
  return (fwd.split(',')[0] || req.headers.get('cf-connecting-ip') || 'unknown').trim();
}

function ageInYears(dobStr: string): number | null {
  if (!dobStr) return null;
  const dob = new Date(dobStr);
  if (isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) age--;
  return age;
}

async function logBotAttempt(ip: string, ua: string, reason: string, payloadHash?: string) {
  try {
    await supabase.from('bot_attempts').insert({
      ip: ip === 'unknown' ? null : ip,
      user_agent: ua || null,
      endpoint: 'receive-application',
      reason,
      payload_hash: payloadHash || null,
    });
  } catch (_) { /* swallow */ }
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function normalizeApplicantType(rawRole: string): Exclude<ApplicantRole, 'primary'> {
  const t = normalizeRoleType(rawRole, false);
  return t === 'primary' ? 'co_applicant' : t;
}

interface NormalizedCoApplicant {
  member_uid: string;
  role: string;
  applicant_type: Exclude<ApplicantRole, 'primary'>;
  submission_method: SubmissionMethod;
  selected_payment_method: string;
  alternative_payment_method: string;
  third_choice_payment_method: string;
  housing_status: string;
  financial_support_notes: string;
  same_address: boolean;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  dob: string;
  ssn: string;
  ssn_mode: SsnMode;
  government_id_type: string;
  government_id_number: string;
  current_address: string;
  residency_duration: string;
  current_rent_amount: string;
  reason_for_leaving: string;
  current_landlord_name: string;
  landlord_phone: string;
  previous_address: string;
  previous_residency_duration: string;
  previous_landlord_name: string;
  previous_landlord_phone: string;
  employment_status: string;
  employer: string;
  employer_address: string;
  job_title: string;
  employment_start_date: string;
  employment_duration: string;
  supervisor_name: string;
  supervisor_phone: string;
  monthly_income: string;
  other_income: string;
  has_bankruptcy: boolean;
  bankruptcy_explanation: string;
  has_criminal_history: boolean;
  criminal_history_explanation: string;
  ever_evicted: boolean;
  smoker: boolean;
  reference_1_name: string;
  reference_1_phone: string;
  reference_1_relationship: string;
  reference_2_name: string;
  reference_2_phone: string;
  reference_2_relationship: string;
  emergency_contact_name: string;
  emergency_contact_phone: string;
  emergency_contact_relationship: string;
  screening_consent: boolean;
  screening_consent_explicit: boolean;
}

function defaultRoleDisplay(type: Exclude<ApplicantRole, 'primary'>): string {
  if (type === 'guarantor') return 'Guarantor';
  if (type === 'co_signer') return 'Co-Signer';
  return 'Co-Applicant';
}

function parseCoApplicants(fields: Record<string, unknown>): NormalizedCoApplicant[] {
  const list: NormalizedCoApplicant[] = [];
  const rawJson = fields['_coApplicantsJson'] ?? fields['co_applicants'];
  let parsedArr: Array<Record<string, unknown>> = [];

  if (typeof rawJson === 'string' && rawJson.trim()) {
    try {
      const p = JSON.parse(rawJson);
      if (Array.isArray(p)) parsedArr = p;
    } catch { /* ignore invalid JSON here — fallback below */ }
  } else if (Array.isArray(rawJson)) {
    parsedArr = rawJson as Array<Record<string, unknown>>;
  }

  for (const item of parsedArr) {
    if (!item || typeof item !== 'object') continue;
    const roleRaw = fv(item.applicant_type as string) || fv(item.role as string) || 'Co-Applicant';
    const appType = normalizeApplicantType(roleRaw);
    const subMethod = normalizeSubmissionMethod(item.submission_method);
    const first = fv(item.first_name as string);
    const last = fv(item.last_name as string);
    const em = fv(item.email as string).toLowerCase();
    if (!first && !last && !em) continue;
    const hasExplicitConsent = item.screening_consent !== undefined && item.screening_consent !== null && item.screening_consent !== '';
    const parsedConsent = fBool(item.screening_consent as string) === true;
    const rawUid = fv(item.member_uid as string);
    const safeUid = /^[A-Za-z0-9_-]{1,40}$/.test(rawUid) ? rawUid : `member-${list.length + 1}`;
    const memberPay = (item.payment_preferences && typeof item.payment_preferences === 'object')
      ? (item.payment_preferences as Record<string, unknown>)
      : {};
    list.push({
      member_uid: safeUid,
      role: fv(item.role as string) || defaultRoleDisplay(appType),
      applicant_type: appType,
      submission_method: subMethod,
      selected_payment_method: fv((item.selected_payment_method ?? memberPay.primary_payment_method) as string),
      alternative_payment_method: fv((item.alternative_payment_method ?? memberPay.alternative_payment_method) as string),
      third_choice_payment_method: fv((item.third_choice_payment_method ?? memberPay.third_choice_payment_method) as string),
      housing_status: fv(item.housing_status as string),
      financial_support_notes: fv(item.financial_support_notes as string),
      same_address: fBool(item.same_address as string) === true,
      first_name: first,
      last_name: last,
      email: em,
      phone: fv(item.phone as string),
      dob: fv(item.dob as string),
      ssn: fv(item.ssn as string),
      ssn_mode: normalizeSsnMode(item.ssn_mode as string),
      government_id_type: fv(item.government_id_type as string),
      government_id_number: fv(item.government_id_number as string),
      current_address: fv(item.current_address as string),
      residency_duration: fv(item.residency_duration as string),
      current_rent_amount: fv(item.current_rent_amount as string),
      reason_for_leaving: fv(item.reason_for_leaving as string),
      current_landlord_name: fv(item.current_landlord_name as string),
      landlord_phone: fv(item.landlord_phone as string),
      previous_address: fv(item.previous_address as string),
      previous_residency_duration: fv(item.previous_residency_duration as string),
      previous_landlord_name: fv(item.previous_landlord_name as string),
      previous_landlord_phone: fv(item.previous_landlord_phone as string),
      employment_status: fv(item.employment_status as string),
      employer: fv(item.employer as string),
      employer_address: fv(item.employer_address as string),
      job_title: fv(item.job_title as string),
      employment_start_date: fv(item.employment_start_date as string),
      employment_duration: fv(item.employment_duration as string),
      supervisor_name: fv(item.supervisor_name as string),
      supervisor_phone: fv(item.supervisor_phone as string),
      monthly_income: fv(item.monthly_income as string),
      other_income: fv(item.other_income as string),
      has_bankruptcy: fBool(item.has_bankruptcy as string) === true,
      bankruptcy_explanation: fv(item.bankruptcy_explanation as string),
      has_criminal_history: fBool(item.has_criminal_history as string) === true,
      criminal_history_explanation: fv(item.criminal_history_explanation as string),
      ever_evicted: appType === 'guarantor' ? false : fBool(item.ever_evicted as string) === true,
      smoker: appType === 'guarantor' ? false : fBool(item.smoker as string) === true,
      reference_1_name: fv(item.reference_1_name as string),
      reference_1_phone: fv(item.reference_1_phone as string),
      reference_1_relationship: fv(item.reference_1_relationship as string),
      reference_2_name: fv(item.reference_2_name as string),
      reference_2_phone: fv(item.reference_2_phone as string),
      reference_2_relationship: fv(item.reference_2_relationship as string),
      emergency_contact_name: fv(item.emergency_contact_name as string),
      emergency_contact_phone: fv(item.emergency_contact_phone as string),
      emergency_contact_relationship: fv(item.emergency_contact_relationship as string),
      screening_consent: parsedConsent,
      screening_consent_explicit: hasExplicitConsent,
    });
  }

  // Legacy single co-applicant flat field fallback
  if (list.length === 0 && fBool(fields['Has Co-Applicant'] as string) === true) {
    const roleStr = fv(fields['Additional Person Role'] as string) || fv(fields['Co-Applicant Role'] as string) || 'Co-Applicant';
    const appType = normalizeApplicantType(roleStr);
    const first = fv(fields['Co-Applicant First Name'] as string);
    const last = fv(fields['Co-Applicant Last Name'] as string);
    const em = fv(fields['Co-Applicant Email'] as string).toLowerCase();
    if (first || last || em) {
      list.push({
        member_uid: 'member-1',
        role: roleStr,
        applicant_type: appType,
        submission_method: normalizeSubmissionMethod(fields['Co-Applicant Submission Method']),
        selected_payment_method: '',
        alternative_payment_method: '',
        third_choice_payment_method: '',
        housing_status: fv(fields['Co-Applicant Housing Status'] as string),
        financial_support_notes: '',
        same_address: false,
        first_name: first,
        last_name: last,
        email: em,
        phone: fv(fields['Co-Applicant Phone'] as string),
        dob: fv(fields['Co-Applicant DOB'] as string),
        ssn: fv(fields['Co-Applicant SSN'] as string),
        ssn_mode: normalizeSsnMode(fields['Co-Applicant SSN Mode'] as string),
        government_id_type: '',
        government_id_number: '',
        current_address: '',
        residency_duration: '',
        current_rent_amount: '',
        reason_for_leaving: '',
        current_landlord_name: '',
        landlord_phone: '',
        previous_address: '',
        previous_residency_duration: '',
        previous_landlord_name: '',
        previous_landlord_phone: '',
        employment_status: fv(fields['Co-Applicant Employment Status'] as string),
        employer: fv(fields['Co-Applicant Employer'] as string),
        employer_address: '',
        job_title: fv(fields['Co-Applicant Job Title'] as string),
        employment_start_date: '',
        employment_duration: fv(fields['Co-Applicant Employment Duration'] as string),
        supervisor_name: '',
        supervisor_phone: '',
        monthly_income: fv(fields['Co-Applicant Monthly Income'] as string),
        other_income: '',
        has_bankruptcy: false,
        bankruptcy_explanation: '',
        has_criminal_history: false,
        criminal_history_explanation: '',
        ever_evicted: false,
        smoker: false,
        reference_1_name: '',
        reference_1_phone: '',
        reference_1_relationship: '',
        reference_2_name: '',
        reference_2_phone: '',
        reference_2_relationship: '',
        emergency_contact_name: '',
        emergency_contact_phone: '',
        emergency_contact_relationship: '',
        screening_consent: fBool(fields['Co-Applicant Screening Consent'] as string) === true,
        screening_consent_explicit: fields['Co-Applicant Screening Consent'] !== undefined && fields['Co-Applicant Screening Consent'] !== '',
      });
    }
  }

  return list;
}

function isMemberAuthorizedByPrimary(ca: NormalizedCoApplicant, primaryTermsConsent: boolean): boolean {
  if (ca.submission_method !== 'primary_completed') return false;
  if (ca.screening_consent_explicit) return ca.screening_consent === true;
  return primaryTermsConsent === true;
}

// ── Handler ───────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  (globalThis as unknown as { currentRequest?: Request }).currentRequest = req;
  const cors = handleCors(req);
  if (cors) return cors;

  // ── GET: legacy verification endpoint ──────────────────────────────────────
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const path = url.searchParams.get('path');
    const email = fv(url.searchParams.get('email')).toLowerCase();

    if (path === 'checkRecentSubmission') {
      if (!email || !email.includes('@')) return jsonOk({ found: false });
      const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from('applications')
        .select('app_id, created_at')
        .ilike('email', email)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        console.error('Verify error:', JSON.stringify(error));
        return jsonErr(500, 'Failed to verify submission');
      }
      return jsonOk({ found: !!data, appId: data?.app_id || null });
    }

    return jsonErr(400, 'Unsupported verification request');
  }

  if (req.method !== 'POST') return jsonErr(405, 'Method not allowed');

  const ip = getClientIp(req);
  const ua = req.headers.get('user-agent') || '';

  if (await isDbRateLimited(ip, 'receive-application', 5, 60_000)) {
    return jsonErr(429, 'Too many submissions. Please wait a minute and try again.');
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let fields: Record<string, string> = {};
  const ct = req.headers.get('content-type') || '';

  try {
    if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
      const fd = await req.formData();
      for (const [key, value] of fd.entries()) {
        if (typeof value === 'string') fields[key] = value;
      }
    } else {
      fields = await req.json();
    }
  } catch {
    return jsonErr(400, 'Invalid request body');
  }

  if (fields['_trap']) {
    await logBotAttempt(ip, ua, 'honeypot');
    return jsonOk({ success: true, message: 'Application received.', appId: 'HP-' + Date.now() });
  }

  // ── Required-field & SSN/Identity validation — Primary ───────────────────
  const email      = fv(fields['Email']).toLowerCase();
  const rawFirst   = fv(fields['First Name']);
  const middleName = fv(fields['Middle Name']);
  const firstName  = middleName ? `${rawFirst} ${middleName}`.trim() : rawFirst;
  const lastName   = fv(fields['Last Name']);
  const dob        = fv(fields['DOB']);

  if (!email || !email.includes('@') || email.length > 254) {
    await logBotAttempt(ip, ua, 'invalid_email');
    return jsonErr(400, 'Valid email is required');
  }
  if (!rawFirst) return jsonErr(400, 'First name is required');

  const termsConsent = fv(fields['Terms Consent']) === 'yes'
                    || fBool(fields['Terms Consent']) === true
                    || fBool(fields['agreeTermsPrivacy']) === true;
  if (!termsConsent) {
    return jsonErr(400, 'You must accept the Terms & Privacy Policy to submit.');
  }

  const age = ageInYears(dob);
  if (age === null) return jsonErr(400, 'A valid date of birth is required.');
  if (age < 18)     return jsonErr(400, 'Applicants must be 18 years of age or older.');
  if (age > 120)    return jsonErr(400, 'Please enter a valid date of birth.');

  const primarySsnMode = normalizeSsnMode(fields['SSN Mode'] || fields['ssn_mode']);
  const primaryIdRes = await resolveIdentityFields({
    mode: primarySsnMode,
    rawSsn: fv(fields['SSN']),
    govIdType: fv(fields['Government ID Type']),
    govIdNum: fv(fields['Government ID Number']),
    label: 'Primary applicant',
  });
  if (!primaryIdRes.ok) {
    return jsonErr(400, primaryIdRes.error);
  }

  // ── Additional Members parsing & validation (Method A & Method B + Pre-Submit Sync) ─
  const coApplicants = parseCoApplicants(fields);
  const trackingSessionId = fv(fields['tracking_session_id'] || fields['_tracking_session_id']);
  let preSyncSessionId: string | null = null;
  const preCompletedByUid = new Map<string, { sm: Record<string, unknown>; unsealed: Record<string, unknown> }>();
  const preCompletedByEmail = new Map<string, { sm: Record<string, unknown>; unsealed: Record<string, unknown> }>();

  if (/^[A-Za-z0-9_-]{12,128}$/.test(trackingSessionId)) {
    try {
      const { data: syncSess } = await supabase
        .from('household_sync_sessions')
        .select('id, primary_status')
        .eq('draft_session_id', trackingSessionId)
        .maybeSingle();
      if (syncSess?.id && syncSess.primary_status !== 'submitted') {
        preSyncSessionId = String(syncSess.id);
        const { data: syncMems } = await supabase
          .from('household_sync_members')
          .select('member_uid, member_index, first_name, last_name, email, phone, member_payload, ssn_mode, ssn_last4, payment_preferences, screening_consent, consent_version, consent_ip, completed_at, status')
          .eq('session_id', syncSess.id);
        for (const sm of (syncMems || []) as Array<Record<string, unknown>>) {
          if (sm.status !== 'completed') continue;
          const unsealed = (await unsealJson<Record<string, unknown>>(sm.member_payload as string)) || {};
          const entry = { sm, unsealed };
          if (sm.member_uid) preCompletedByUid.set(String(sm.member_uid), entry);
          if (sm.email) preCompletedByEmail.set(String(sm.email).trim().toLowerCase(), entry);
        }
      }
    } catch (syncErr) {
      console.warn('[receive-application] pre-sync lookup warning:', (syncErr as Error).message);
    }
  }

  const preSyncMetaByIndex = new Map<number, { consentAt: string | null; consentVer: string | null; consentIp: string | null; ssnLast4: string | null }>();
  const seenEmails = new Set<string>([email]);
  const coSsnValidated: Array<{ last4: string | null; masked: string | null; encrypted: string | null; hash: string | null }> = [];

  for (let i = 0; i < coApplicants.length; i++) {
    const ca = coApplicants[i];
    const roleLbl = defaultRoleDisplay(ca.applicant_type);
    const label = `${roleLbl} #${i + 1}`;
    if (!ca.first_name) return jsonErr(400, `${label}: First name is required.`);
    if (!ca.email || !ca.email.includes('@') || ca.email.length > 254) {
      return jsonErr(400, `${label}: A valid email address is required.`);
    }
    if (seenEmails.has(ca.email)) {
      return jsonErr(400, `${label}: Email address (${ca.email}) cannot duplicate another member on the same application.`);
    }
    seenEmails.add(ca.email);

    // Hydrate pre-submitted Method B member fields BEFORE financials, applicant insertion & invite email loop
    const preMatch = preCompletedByUid.get(ca.member_uid || `member-${i + 1}`)
      || preCompletedByEmail.get(ca.email.toLowerCase());
    if (preMatch) {
      const { sm, unsealed } = preMatch;
      const pstr = (k: string, cur: string) => {
        const v = unsealed[k] ?? sm[k];
        return (typeof v === 'string' && v.trim()) ? v.trim() : cur;
      };
      ca.first_name = pstr('first_name', ca.first_name);
      ca.last_name = pstr('last_name', ca.last_name);
      ca.phone = pstr('phone', ca.phone);
      ca.dob = pstr('dob', ca.dob);
      ca.government_id_type = pstr('government_id_type', ca.government_id_type);
      ca.government_id_number = pstr('government_id_number', ca.government_id_number);
      ca.current_address = pstr('current_address', ca.current_address);
      ca.housing_status = pstr('housing_status', ca.housing_status);
      ca.residency_duration = pstr('residency_duration', ca.residency_duration);
      ca.current_rent_amount = pstr('current_rent_amount', ca.current_rent_amount);
      ca.reason_for_leaving = pstr('reason_for_leaving', ca.reason_for_leaving);
      ca.current_landlord_name = pstr('current_landlord_name', ca.current_landlord_name);
      ca.landlord_phone = pstr('landlord_phone', ca.landlord_phone);
      ca.previous_address = pstr('previous_address', ca.previous_address);
      ca.previous_residency_duration = pstr('previous_residency_duration', ca.previous_residency_duration);
      ca.previous_landlord_name = pstr('previous_landlord_name', ca.previous_landlord_name);
      ca.previous_landlord_phone = pstr('previous_landlord_phone', ca.previous_landlord_phone);
      ca.employment_status = pstr('employment_status', ca.employment_status);
      ca.employer = pstr('employer', ca.employer);
      ca.employer_address = pstr('employer_address', ca.employer_address);
      ca.job_title = pstr('job_title', ca.job_title);
      ca.employment_start_date = pstr('employment_start_date', ca.employment_start_date);
      ca.employment_duration = pstr('employment_duration', ca.employment_duration);
      ca.supervisor_name = pstr('supervisor_name', ca.supervisor_name);
      ca.supervisor_phone = pstr('supervisor_phone', ca.supervisor_phone);
      ca.monthly_income = pstr('monthly_income', ca.monthly_income);
      ca.other_income = pstr('other_income', ca.other_income);
      ca.financial_support_notes = pstr('financial_support_notes', ca.financial_support_notes);
      ca.reference_1_name = pstr('reference_1_name', ca.reference_1_name);
      ca.reference_1_phone = pstr('reference_1_phone', ca.reference_1_phone);
      ca.reference_1_relationship = pstr('reference_1_relationship', ca.reference_1_relationship);
      ca.emergency_contact_name = pstr('emergency_contact_name', ca.emergency_contact_name);
      ca.emergency_contact_phone = pstr('emergency_contact_phone', ca.emergency_contact_phone);
      ca.emergency_contact_relationship = pstr('emergency_contact_relationship', ca.emergency_contact_relationship);
      const toBoolOpt = (raw: unknown): boolean | undefined => {
        if (typeof raw === 'boolean') return raw;
        const s = String(raw ?? '').trim().toLowerCase();
        if (s === 'yes' || s === 'true' || s === '1' || s === 'sí' || s === 'si') return true;
        if (s === 'no' || s === 'false' || s === '0') return false;
        return undefined;
      };
      const evBool = toBoolOpt(unsealed.ever_evicted);
      const bkBool = toBoolOpt(unsealed.has_bankruptcy);
      const crBool = toBoolOpt(unsealed.has_criminal_history);
      if (evBool !== undefined) ca.ever_evicted = evBool;
      if (bkBool !== undefined) ca.has_bankruptcy = bkBool;
      ca.bankruptcy_explanation = pstr('bankruptcy_explanation', ca.bankruptcy_explanation);
      if (crBool !== undefined) ca.has_criminal_history = crBool;
      ca.criminal_history_explanation = pstr('criminal_history_explanation', ca.criminal_history_explanation);
      const payPrefs = (sm.payment_preferences && typeof sm.payment_preferences === 'object')
        ? (sm.payment_preferences as Record<string, unknown>)
        : {};
      if (typeof payPrefs.primary_payment_method === 'string' && payPrefs.primary_payment_method.trim()) {
        ca.selected_payment_method = payPrefs.primary_payment_method.trim();
      }
      if (typeof payPrefs.alternative_payment_method === 'string' && payPrefs.alternative_payment_method.trim()) {
        ca.alternative_payment_method = payPrefs.alternative_payment_method.trim();
      }
      if (typeof payPrefs.third_choice_payment_method === 'string' && payPrefs.third_choice_payment_method.trim()) {
        ca.third_choice_payment_method = payPrefs.third_choice_payment_method.trim();
      }
      if (sm.ssn_mode === 'alternative_id') ca.ssn_mode = 'alternative_id';
      ca.screening_consent = sm.screening_consent === true;
      const l4 = typeof sm.ssn_last4 === 'string' && sm.ssn_last4.trim() ? sm.ssn_last4.trim() : null;
      preSyncMetaByIndex.set(i, {
        consentAt: sm.completed_at ? String(sm.completed_at) : null,
        consentVer: sm.consent_version ? String(sm.consent_version) : null,
        consentIp: sm.consent_ip ? String(sm.consent_ip) : null,
        ssnLast4: l4,
      });
      coSsnValidated.push({
        last4: l4,
        masked: l4 ? `XXX-XX-${l4}` : (ca.ssn_mode === 'alternative_id' ? 'ALT-ID' : null),
        encrypted: null,
        hash: null,
      });
      continue;
    }

    if (ca.submission_method === 'primary_completed') {
      if (ca.screening_consent_explicit && !ca.screening_consent) {
        return jsonErr(400, `${label}: Screening authorization is required when completing details on their behalf.`);
      }
      if (!ca.dob) return jsonErr(400, `${label}: Date of birth is required when completing details on their behalf.`);
      const caAge = ageInYears(ca.dob);
      if (caAge === null) return jsonErr(400, `${label}: A valid date of birth is required.`);
      if (caAge < 18)     return jsonErr(400, `${label} must be 18 years of age or older.`);
      if (caAge > 120)    return jsonErr(400, `${label}: Please enter a valid date of birth.`);

      const coIdRes = await resolveIdentityFields({
        mode: ca.ssn_mode,
        rawSsn: ca.ssn,
        govIdType: ca.government_id_type,
        govIdNum: ca.government_id_number,
        label,
      });
      if (!coIdRes.ok) {
        return jsonErr(400, coIdRes.error);
      }
      coSsnValidated.push({
        last4: coIdRes.last4,
        masked: coIdRes.masked,
        encrypted: coIdRes.encrypted,
        hash: coIdRes.hash,
      });
    } else {
      // Method B (invited): validate optional DOB/SSN only if provided, otherwise defer to private link completion
      if (ca.dob) {
        const caAge = ageInYears(ca.dob);
        if (caAge === null || caAge < 18 || caAge > 120) {
          return jsonErr(400, `${label}: If entered, date of birth must confirm the member is at least 18 years old.`);
        }
      }
      if (ca.ssn && ca.ssn.replace(/\D/g, '').length > 0) {
        const coIdRes = await resolveIdentityFields({
          mode: ca.ssn_mode,
          rawSsn: ca.ssn,
          govIdType: ca.government_id_type,
          govIdNum: ca.government_id_number,
          label,
        });
        if (!coIdRes.ok) return jsonErr(400, coIdRes.error);
        coSsnValidated.push({
          last4: coIdRes.last4,
          masked: coIdRes.masked,
          encrypted: coIdRes.encrypted,
          hash: coIdRes.hash,
        });
      } else {
        coSsnValidated.push({ last4: null, masked: null, encrypted: null, hash: null });
      }
    }
  }

  const primarySsnEncrypted = primaryIdRes.encrypted;
  const primarySsnHash      = primaryIdRes.hash;

  // ── Property lookup & server-enforced economics ───────────────────────────
  const submittedPropertyId = fv(fields['Property ID']);
  if (!submittedPropertyId) {
    await logBotAttempt(ip, ua, 'no_property');
    return jsonErr(400, 'A property selection is required.');
  }

  const { data: prop, error: propErr } = await supabase
    .from('properties')
    .select('id, address, state, landlord_id, application_fee, application_fee_display, monthly_rent, security_deposit, deposit_policy, lease_terms, minimum_lease_months, pets_allowed, smoking_allowed, status')
    .eq('id', submittedPropertyId)
    .maybeSingle();

  if (propErr) {
    console.error('Property lookup error:', JSON.stringify(propErr));
    return jsonErr(500, 'Could not validate property. Please retry.');
  }
  if (!prop) {
    await logBotAttempt(ip, ua, 'unknown_property');
    return jsonErr(400, 'Selected property is no longer available.');
  }
  if (prop.status && !['active', 'pending', 'private_placement'].includes(prop.status)) {
    return jsonErr(422, 'This property is no longer accepting applications.');
  }

  try { await supabase.rpc('expire_property_reservations'); } catch (_) {}
  const { data: activeRes } = await supabase
    .from('property_reservations')
    .select('id, status')
    .eq('property_id', submittedPropertyId)
    .in('status', ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'])
    .limit(1)
    .maybeSingle();
  if (activeRes) {
    return jsonErr(422, 'This property is currently reserved and new applications are paused.');
  }

  const locale: 'en' | 'es' = fv(fields['Preferred Language']).toLowerCase().startsWith('es') ? 'es' : 'en';

  // Optional per-client share overrides: resolve server-side from active, unrevoked, unexpired share token
  let shareOverrides: ClientOverridesSnapshot = {};
  let matchedShareId: string | null = null;
  const rawShareToken = fv(fields['_share_token'] || fields['share_token']);
  if (rawShareToken && SHARE_TOKEN_RE.test(rawShareToken)) {
    try {
      const tokenHash = await sha256Hex(rawShareToken);
      const { data: shareData } = await supabase
        .from('property_shares')
        .select('id, expires_at')
        .eq('token_hash', tokenHash)
        .is('revoked_at', null)
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      if (shareData?.id) {
        matchedShareId = String(shareData.id);
        const { data: linkRow } = await supabase
          .from('property_share_properties')
          .select('client_overrides')
          .eq('share_id', shareData.id)
          .eq('property_id', submittedPropertyId)
          .maybeSingle();

        if (linkRow && (linkRow as Record<string, unknown>).client_overrides) {
          shareOverrides = sanitizeClientOverrides((linkRow as Record<string, unknown>).client_overrides);
        }
      }
    } catch {
      // Non-fatal: canonical property values remain the fallback if share override column/row unavailable
    }
  }

  const effectiveFeeDisplay = shareOverrides.application_fee_display ?? (prop as Record<string, unknown>).application_fee_display ?? 'structured_only';
  const perAdultFee = effectiveFeeDisplay === 'waived'
    ? 0
    : (typeof prop.application_fee === 'number' && prop.application_fee >= 0 ? prop.application_fee : 50);
  const baseRent        = typeof prop.monthly_rent === 'number' ? prop.monthly_rent : null;
  const baseDeposit     = typeof prop.security_deposit === 'number' && prop.security_deposit >= 0 ? prop.security_deposit : null;
  const enforcedRent    = shareOverrides.monthly_rent !== undefined ? shareOverrides.monthly_rent : baseRent;
  const enforcedDeposit = shareOverrides.security_deposit !== undefined && shareOverrides.security_deposit !== null
    ? shareOverrides.security_deposit
    : (shareOverrides.deposit_policy?.mode === 'zero_deposit' || shareOverrides.deposit_policy?.mode === 'deposit_alternative'
        ? 0
        : ((shareOverrides.monthly_rent !== undefined && baseDeposit === baseRent) ? shareOverrides.monthly_rent : baseDeposit));
  const enforcedAddress = prop.address || fv(fields['Property Address']) || null;
  const stateCode       = String(prop.state || fv(fields['Property State']) || '').trim().toUpperCase().slice(0, 2);

  // Compute strictly separated Household Occupant Income vs Guarantor & Co-Signer Support
  const financials = calculateHouseholdFinancials(
    [
      {
        is_primary: true,
        applicant_type: 'primary',
        first_name: firstName,
        last_name: lastName,
        monthly_income: fields['Monthly Income'],
        other_income: fields['Other Income'],
      },
      ...coApplicants.map((ca) => ({
        is_primary: false,
        applicant_type: ca.applicant_type,
        role: ca.role,
        first_name: ca.first_name,
        last_name: ca.last_name,
        monthly_income: ca.monthly_income,
        other_income: ca.other_income,
      })),
    ],
    enforcedRent,
  );
  const householdIncomeRounded = financials.householdMonthlyIncome > 0
    ? Math.round(financials.householdMonthlyIncome * 100) / 100
    : null;
  const guarantorIncomeRounded = Math.round(financials.guarantorMonthlyIncome * 100) / 100;
  const coSignerIncomeRounded  = Math.round(financials.coSignerMonthlyIncome * 100) / 100;
  const totalSupportRounded    = financials.totalFinancialSupport > 0
    ? Math.round(financials.totalFinancialSupport * 100) / 100
    : null;

  // ── Idempotency ───────────────────────────────────────────────────────────
  const clientUuid = fv(fields['submission_uuid']);
  const submissionUuid = (clientUuid && UUID_RE.test(clientUuid)) ? clientUuid.toLowerCase() : crypto.randomUUID();

  {
    const { data: existing } = await supabase
      .from('applications')
      .select('app_id')
      .eq('submission_uuid', submissionUuid)
      .maybeSingle();
    if (existing?.app_id) {
      return jsonOk({ success: true, appId: existing.app_id, message: 'Application already received.', deduped: true });
    }
  }

  // ── Per-email 24h dedup ───────────────────────────────────────────────────
  {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recent } = await supabase
      .from('applications')
      .select('app_id, property_id, created_at')
      .ilike('email', email)
      .eq('property_id', submittedPropertyId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (recent?.app_id) {
      return jsonOk({ success: true, appId: recent.app_id, message: 'A recent application already exists for this email and property.', deduped: true });
    }
  }

  // ── Optional Reapplication Credit Redemption (2 credits / 30 days) ────────
  let appliedCreditId: string | null = null;
  let initialPaymentStatus = fPaymentStatus(null);
  let creditNote = '';
  if (fBool(fields['apply_credit']) === true) {
    const { data: activeCredit } = await supabase
      .from('application_credits')
      .select('id, original_app_id, remaining_credits, used_app_ids')
      .ilike('email', email)
      .eq('status', 'active')
      .gt('remaining_credits', 0)
      .gt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (activeCredit?.id) {
      appliedCreditId = activeCredit.id;
      initialPaymentStatus = 'waived';
      creditNote = `Reapplication credit applied from ${activeCredit.original_app_id}`;
    }
  }

  const feeSummary = calculateHouseholdApplicationFee(
    [
      {
        applicant_index: 0,
        is_primary: true,
        applicant_type: 'primary',
        role: 'Primary Applicant',
        submission_method: 'primary_completed',
        first_name: firstName,
        last_name: lastName,
      },
      ...coApplicants.map((ca, idx) => ({
        applicant_index: idx + 1,
        is_primary: false,
        applicant_type: ca.applicant_type,
        role: ca.role,
        submission_method: ca.submission_method,
        first_name: ca.first_name,
        last_name: ca.last_name,
      })),
    ],
    {
      perPersonFee: perAdultFee,
      creditApplied: !!appliedCreditId,
      stateCode,
      locale,
    },
  );
  const enforcedFee = feeSummary.totalFee;
  const screenedAdultCount = feeSummary.screenedAdultCount;

  const rawPayMode = fv(fields['Household Payment Mode'] || fields['household_payment_mode']);
  const householdPaymentMode = coApplicants.length > 0
    ? normalizeHouseholdPaymentMode(rawPayMode)
    : 'centralized';
  const rawFeePayerRole = fv(fields['Fee Payer Role'] || fields['fee_payer_role']);
  const rawFeePayerName = fv(fields['Fee Payer Name'] || fields['fee_payer_name']);
  const rawFeePayerEmail = fv(fields['Fee Payer Email'] || fields['fee_payer_email']).toLowerCase();
  const isCoveredByOtherMember = householdPaymentMode === 'member_covered'
    && Boolean(rawFeePayerRole)
    && rawFeePayerRole.toLowerCase() !== 'primary';

  const primaryPaymentMethod = fv(fields['Primary Payment Method'] || fields['primary_payment_method']);
  const altPaymentMethod = fv(fields['Alternative Payment Method'] || fields['alternative_payment_method']);
  const thirdPaymentMethod = fv(fields['Third Choice Payment Method'] || fields['third_choice_payment_method']);

  const DISALLOWED_PAYMENT_METHODS = new Set(['zelle', 'other']);
  const isDisallowedPaymentMethod = (m: string) => DISALLOWED_PAYMENT_METHODS.has(m.trim().toLowerCase());

  if (!appliedCreditId && enforcedFee > 0 && !isCoveredByOtherMember && !primaryPaymentMethod) {
    return jsonErr(400, locale === 'es' ? 'Por favor seleccione un método de pago principal.' : 'Please select a primary payment method.');
  }
  if (
    (primaryPaymentMethod && isDisallowedPaymentMethod(primaryPaymentMethod)) ||
    (altPaymentMethod && isDisallowedPaymentMethod(altPaymentMethod)) ||
    (thirdPaymentMethod && isDisallowedPaymentMethod(thirdPaymentMethod))
  ) {
    return jsonErr(
      400,
      locale === 'es'
        ? 'Por favor seleccione uno de los métodos de pago disponibles actualmente.'
        : 'Please select one of the currently supported payment methods.',
    );
  }

  const appId = generateAppId();
  const portalUrl = await generateMagicLoginUrl(supabase, email, { appId });
  const nowIso = new Date().toISOString();
  const consentVer = fv(fields['Consent Version']) || '2.0';
  const firstCo = coApplicants[0] || null;
  const firstCoSsn = coSsnValidated[0] || null;
  const allCoAuthorized = coApplicants.length > 0 && coApplicants.every((ca, idx) =>
    preSyncMetaByIndex.has(idx) ? ca.screening_consent === true : isMemberAuthorizedByPrimary(ca, termsConsent)
  );

  const feePayerRole = householdPaymentMode === 'split'
    ? null
    : (rawFeePayerRole || 'primary').slice(0, 60);
  const feePayerName = householdPaymentMode === 'split'
    ? null
    : (rawFeePayerName || `${firstName} ${lastName}`.trim() || null);
  const feePayerEmail = householdPaymentMode === 'split'
    ? null
    : (rawFeePayerEmail || email || null);
  const initialAmountDue = appliedCreditId
    ? 0
    : householdPaymentMode === 'split'
      ? Math.min(feeSummary.perPersonFee || 50, enforcedFee)
      : isCoveredByOtherMember
        ? 0
        : enforcedFee;

  const formattedPrimaryPhone = formatPhoneWithExtras(
    fv(fields['Phone']),
    '',
    fv(fields['Primary Phone Type']),
    fv(fields['Secondary Phone']),
  );
  const formattedLandlordPhone = formatPhoneWithExtras(fv(fields['Landlord Phone']), fv(fields['Landlord Phone Ext']));
  const formattedPrevLandlordPhone = formatPhoneWithExtras(fv(fields['Previous Landlord Phone']), fv(fields['Previous Landlord Phone Ext']));
  const formattedSupervisorPhone = formatPhoneWithExtras(fv(fields['Supervisor Phone']), fv(fields['Supervisor Phone Ext']));
  const formattedRef1Phone = formatPhoneWithExtras(fv(fields['Reference 1 Phone']), fv(fields['Reference 1 Phone Ext']));
  const formattedRef2Phone = formatPhoneWithExtras(fv(fields['Reference 2 Phone']), fv(fields['Reference 2 Phone Ext']));
  const formattedEmergencyPhone = formatPhoneWithExtras(fv(fields['Emergency Contact Phone']), fv(fields['Emergency Contact Phone Ext']));

  const application: Record<string, unknown> = {
    app_id: appId,
    submission_uuid: submissionUuid,
    status: 'pending',
    first_name: firstName,
    last_name: lastName,
    email,
    phone: formattedPrimaryPhone,
    dob: dob || null,
    // Store ONLY masked XXX-XX-1234 or ALT-ID marker in legacy applications.ssn! Full encrypted SSN lives exclusively in application_applicants.
    ssn: primaryIdRes.masked,
    property_address: enforcedAddress,
    property_id: submittedPropertyId,
    landlord_id: prop.landlord_id || null,
    requested_move_in_date: fv(fields['Requested Move-in Date']) || null,
    desired_lease_term: fv(fields['Desired Lease Term']) || null,
    current_address: fv(fields['Current Address']) || null,
    residency_duration: fv(fields['Residency Duration']) || null,
    current_rent_amount: fv(fields['Current Rent Amount']) || null,
    reason_for_leaving: fv(fields['Reason for leaving']) || null,
    current_landlord_name: fv(fields['Current Landlord Name']) || null,
    landlord_phone: formattedLandlordPhone,
    previous_address: fv(fields['Previous Address']) || null,
    previous_residency_duration: fv(fields['Previous Residency Duration']) || null,
    previous_landlord_name: fv(fields['Previous Landlord Name']) || null,
    previous_landlord_phone: formattedPrevLandlordPhone,
    employment_status: fv(fields['Employment Status']) || null,
    employer: fv(fields['Employer']) || null,
    employer_address: fv(fields['Employer Address']) || null,
    job_title: fv(fields['Job Title']) || null,
    employment_start_date: fv(fields['Employment Start Date']) || null,
    employment_duration: fv(fields['Employment Duration']) || null,
    supervisor_name: fv(fields['Supervisor Name']) || null,
    supervisor_phone: formattedSupervisorPhone,
    monthly_income: fv(fields['Monthly Income']) || null,
    other_income: fv(fields['Other Income']) || null,
    has_bankruptcy: fBool(fields['Has Bankruptcy']),
    bankruptcy_explanation: fv(fields['Bankruptcy Explanation']) || null,
    has_criminal_history: fBool(fields['Has Criminal History']),
    criminal_history_explanation: fv(fields['Criminal History Explanation']) || null,
    government_id_type: fv(fields['Government ID Type']) || null,
    government_id_number: fv(fields['Government ID Number']) || null,
    reference_1_name: fv(fields['Reference 1 Name']) || null,
    reference_1_phone: formattedRef1Phone,
    reference_1_relationship: fv(fields['Reference 1 Relationship']) || null,
    reference_2_name: fv(fields['Reference 2 Name']) || null,
    reference_2_phone: formattedRef2Phone,
    reference_2_relationship: fv(fields['Reference 2 Relationship']) || null,
    emergency_contact_name: fv(fields['Emergency Contact Name']) || null,
    emergency_contact_phone: formattedEmergencyPhone,
    emergency_contact_relationship: fv(fields['Emergency Contact Relationship']) || null,
    primary_payment_method: primaryPaymentMethod || null,
    primary_payment_method_other: null,
    alternative_payment_method: altPaymentMethod || null,
    alternative_payment_method_other: null,
    third_choice_payment_method: thirdPaymentMethod || null,
    third_choice_payment_method_other: null,
    has_pets: fBool(fields['Has Pets']),
    pet_details: fv(fields['Pet Details']) || null,
    total_occupants: fNum(fields['Total Occupants']) ?? financials.occupyingAdultCount,
    additional_occupants: fv(fields['Additional Occupants']) || null,
    ever_evicted: fBool(fields['Ever Evicted']),
    smoker: fBool(fields['Smoker']),
    preferred_language: locale,
    preferred_contact_method: fv(fields['Preferred Contact Method']) || null,
    preferred_time: fv(fields['Preferred Time']) || null,
    preferred_time_specific: fv(fields['Preferred Time Specific']) || null,
    vehicle_make: fv(fields['Vehicle Make']) || null,
    vehicle_model: fv(fields['Vehicle Model']) || null,
    vehicle_year: fv(fields['Vehicle Year']) || null,
    vehicle_license_plate: fv(fields['Vehicle License Plate']) || null,
    // Multi-applicant summary + separated household vs financial support + 1st additional projection
    has_co_applicant: coApplicants.length > 0,
    co_applicant_count: coApplicants.length,
    screened_adult_count: screenedAdultCount,
    occupying_adult_count: financials.occupyingAdultCount,
    guarantor_count: financials.guarantorCount,
    co_signer_count: financials.coSignerCount,
    application_fee_per_adult: perAdultFee,
    household_payment_mode: householdPaymentMode,
    fee_payer_role: feePayerRole,
    fee_payer_name: feePayerName,
    fee_payer_email: feePayerEmail,
    combined_monthly_income: householdIncomeRounded,
    household_monthly_income: householdIncomeRounded,
    guarantor_monthly_income: guarantorIncomeRounded,
    co_signer_monthly_income: coSignerIncomeRounded,
    total_financial_support: totalSupportRounded,
    fee_breakdown: feeSummary.feeBreakdown,
    jurisdiction_fee_note: feeSummary.jurisdictionFeeNote,
    additional_person_role: firstCo?.role || null,
    co_applicant_role: firstCo?.role || null,
    co_applicant_first_name: firstCo?.first_name || null,
    co_applicant_last_name: firstCo?.last_name || null,
    co_applicant_email: firstCo?.email || null,
    co_applicant_phone: firstCo?.phone || null,
    co_applicant_dob: firstCo?.dob || null,
    co_applicant_ssn: firstCoSsn?.masked || null,
    co_applicant_employer: firstCo?.employer || null,
    co_applicant_job_title: firstCo?.job_title || null,
    co_applicant_monthly_income: firstCo?.monthly_income || null,
    co_applicant_employment_duration: firstCo?.employment_duration || null,
    co_applicant_employment_status: firstCo?.employment_status || null,
    co_applicant_consent: coApplicants.length > 0 ? allCoAuthorized : null,
    co_applicant_consent_timestamp: allCoAuthorized ? nowIso : null,
    co_applicant_consent_version: allCoAuthorized ? consentVer : null,
    // Economics & state (stamped with any active per-client share overrides so generate-lease matches quoted terms)
    application_fee: enforcedFee,
    monthly_rent: enforcedRent,
    security_deposit: enforcedDeposit,
    ...(shareOverrides.admin_fee !== undefined ? { admin_fee: shareOverrides.admin_fee } : {}),
    ...(shareOverrides.cleaning_fee !== undefined ? { cleaning_fee: shareOverrides.cleaning_fee } : {}),
    ...(shareOverrides.cleaning_fee_refundable !== undefined ? { cleaning_fee_refundable: shareOverrides.cleaning_fee_refundable } : {}),
    ...(shareOverrides.key_deposit !== undefined ? { key_deposit: shareOverrides.key_deposit } : {}),
    ...(shareOverrides.last_months_rent !== undefined ? { last_month_rent: shareOverrides.last_months_rent } : {}),
    ...(shareOverrides.parking_fee !== undefined ? { parking_fee: shareOverrides.parking_fee } : {}),
    ...(shareOverrides.default_rent_due_day !== undefined ? { rent_due_day_of_month: shareOverrides.default_rent_due_day } : {}),
    ...(shareOverrides.default_proration_method !== undefined ? { rent_proration_method: shareOverrides.default_proration_method } : {}),
    ...(shareOverrides.default_late_fee_flat !== undefined ? { lease_late_fee_flat: shareOverrides.default_late_fee_flat } : {}),
    ...(shareOverrides.default_late_fee_daily !== undefined ? { lease_late_fee_daily: shareOverrides.default_late_fee_daily } : {}),
    ...(shareOverrides.utility_matrix !== undefined ? { utility_responsibilities: shareOverrides.utility_matrix } : {}),
    ...(shareOverrides.lease_terms !== undefined ? { lease_terms: shareOverrides.lease_terms } : ((prop as Record<string, unknown>).lease_terms ? { lease_terms: (prop as Record<string, unknown>).lease_terms } : {})),
    ...(shareOverrides.minimum_lease_months !== undefined ? { minimum_lease_months: shareOverrides.minimum_lease_months } : ((prop as Record<string, unknown>).minimum_lease_months != null ? { minimum_lease_months: (prop as Record<string, unknown>).minimum_lease_months } : {})),
    lease_status: 'none',
    move_in_status: 'pending',
    payment_status: initialPaymentStatus,
    application_payment_state: initialPaymentStatus === 'waived' ? 'Payment Successful' : 'Awaiting Payment',
    credit_applied_id: appliedCreditId,
    payment_notes: creditNote || null,
    terms_consent: termsConsent,
    screening_consent: termsConsent,
    screening_consent_timestamp: nowIso,
    screening_consent_version: fv(fields['Consent Version']) || '2.0',
    sms_consent: fv(fields['SMS Consent']) === 'yes' || fBool(fields['SMS Consent']) === true || fBool(fields['smsConsent']) === true,
    consent_timestamp: nowIso,
    consent_version: fv(fields['Consent Version']) || '2.0',
  };

  const cleanApp = Object.fromEntries(
    Object.entries(application).filter(([, val]) => {
      if (val === null || val === undefined) return false;
      if (typeof val === 'string' && val === '') return false;
      return true;
    })
  );

  // ── Insert primary application row ────────────────────────────────────────
  let pendingInsert: Record<string, unknown> = { ...cleanApp };
  let insertedApp: { id: string; app_id: string } | null = null;
  let insertErr: { code?: string; message?: string } | null = null;
  const OPTIONAL_INSERT_COLS = new Set([
    'application_payment_state',
    'admin_fee',
    'cleaning_fee',
    'cleaning_fee_refundable',
    'key_deposit',
    'last_month_rent',
    'parking_fee',
    'rent_due_day_of_month',
    'rent_proration_method',
    'lease_late_fee_flat',
    'lease_late_fee_daily',
    'utility_responsibilities',
    'lease_terms',
    'minimum_lease_months',
  ]);
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await supabase
      .from('applications')
      .insert(pendingInsert)
      .select('id, app_id')
      .single();
    insertedApp = res.data as { id: string; app_id: string } | null;
    insertErr = res.error;
    if (!insertErr) break;
    if (insertErr.code !== 'PGRST204' && insertErr.code !== '42703') break;
    const msg = insertErr.message || '';
    const colMatch = msg.match(/'([a-z0-9_]+)'\s+column/i) || msg.match(/column\s+"?([a-z0-9_]+)"?\s+of/i);
    const badCol = colMatch?.[1];
    if (badCol && OPTIONAL_INSERT_COLS.has(badCol) && badCol in pendingInsert) {
      delete pendingInsert[badCol];
      continue;
    }
    if ('application_payment_state' in pendingInsert && /application_payment_state/i.test(msg)) {
      delete pendingInsert.application_payment_state;
      continue;
    }
    break;
  }

  if (insertErr) {
    if ((insertErr as { code?: string }).code === '23505') {
      const { data: dup } = await supabase
        .from('applications').select('app_id')
        .eq('submission_uuid', submissionUuid).maybeSingle();
      if (dup?.app_id) {
        return jsonOk({ success: true, appId: dup.app_id, portal_login_url: portalUrl, message: 'Application already received.', deduped: true });
      }
    }
    console.error('Insert error:', JSON.stringify(insertErr));
    return jsonErr(500, 'Failed to save application');
  }

  const applicationUuid = insertedApp.id as string;

  // Redeem application credit safely if used (guard against race conditions)
  let remainingCreditsAfter = 0;
  let creditRedeemed = false;
  if (appliedCreditId) {
    try {
      const { data: cr } = await supabase
        .from('application_credits')
        .select('remaining_credits, used_app_ids')
        .eq('id', appliedCreditId)
        .single();
      if (cr && cr.remaining_credits > 0) {
        const nextRem = cr.remaining_credits - 1;
        const { data: updatedCr } = await supabase.from('application_credits').update({
          remaining_credits: nextRem,
          status: nextRem === 0 ? 'exhausted' : 'active',
          used_app_ids: [...(cr.used_app_ids || []), appId],
        }).eq('id', appliedCreditId).gt('remaining_credits', 0).select('remaining_credits').maybeSingle();
        if (updatedCr) {
          remainingCreditsAfter = Number(updatedCr.remaining_credits ?? 0);
          creditRedeemed = true;
        }
      }
    } catch (e) { console.warn('Credit deduction warning:', (e as Error).message); }
  }

  // ── Insert normalized Primary + N Additional Member rows into application_applicants
  const applicantRowsToInsert = [
    {
      application_id: applicationUuid,
      app_id: appId,
      applicant_index: 0,
      member_uid: 'primary',
      applicant_type: 'primary',
      is_primary: true,
      role: 'Primary Applicant',
      submission_method: 'primary_completed',
      info_completed: true,
      info_completed_at: nowIso,
      is_occupant: true,
      screening_fee_amount: feeSummary.feeBreakdown[0]?.fee ?? perAdultFee,
      payment_status: appliedCreditId ? 'waived' : 'unpaid',
      application_payment_state: appliedCreditId ? 'Payment Successful' : 'Awaiting Payment',
      selected_payment_method: primaryPaymentMethod || null,
      alternative_payment_method: altPaymentMethod || null,
      third_choice_payment_method: thirdPaymentMethod || null,
      screening_status: 'consented',
      first_name: firstName,
      last_name: lastName,
      email,
      phone: formattedPrimaryPhone,
      dob: dob || null,
      housing_status: fv(fields['Housing Status']) || null,
      ssn_encrypted: primarySsnEncrypted,
      ssn_last4: primaryIdRes.last4,
      ssn_hash: primarySsnHash,
      government_id_type: fv(fields['Government ID Type']) || null,
      government_id_number: fv(fields['Government ID Number']) || null,
      current_address: fv(fields['Current Address']) || null,
      residency_duration: fv(fields['Residency Duration']) || null,
      current_rent_amount: fv(fields['Current Rent Amount']) || null,
      reason_for_leaving: fv(fields['Reason for leaving']) || null,
      current_landlord_name: fv(fields['Current Landlord Name']) || null,
      landlord_phone: formattedLandlordPhone,
      previous_address: fv(fields['Previous Address']) || null,
      previous_residency_duration: fv(fields['Previous Residency Duration']) || null,
      previous_landlord_name: fv(fields['Previous Landlord Name']) || null,
      previous_landlord_phone: formattedPrevLandlordPhone,
      employment_status: fv(fields['Employment Status']) || null,
      employer: fv(fields['Employer']) || null,
      employer_address: fv(fields['Employer Address']) || null,
      job_title: fv(fields['Job Title']) || null,
      employment_start_date: fv(fields['Employment Start Date']) || null,
      employment_duration: fv(fields['Employment Duration']) || null,
      supervisor_name: fv(fields['Supervisor Name']) || null,
      supervisor_phone: formattedSupervisorPhone,
      monthly_income: fv(fields['Monthly Income']) || null,
      other_income: fv(fields['Other Income']) || null,
      has_bankruptcy: fBool(fields['Has Bankruptcy']) === true,
      bankruptcy_explanation: fv(fields['Bankruptcy Explanation']) || null,
      has_criminal_history: fBool(fields['Has Criminal History']) === true,
      criminal_history_explanation: fv(fields['Criminal History Explanation']) || null,
      ever_evicted: fBool(fields['Ever Evicted']) === true,
      smoker: fBool(fields['Smoker']) === true,
      reference_1_name: fv(fields['Reference 1 Name']) || null,
      reference_1_phone: formattedRef1Phone,
      reference_1_relationship: fv(fields['Reference 1 Relationship']) || null,
      reference_2_name: fv(fields['Reference 2 Name']) || null,
      reference_2_phone: formattedRef2Phone,
      reference_2_relationship: fv(fields['Reference 2 Relationship']) || null,
      emergency_contact_name: fv(fields['Emergency Contact Name']) || null,
      emergency_contact_phone: formattedEmergencyPhone,
      emergency_contact_relationship: fv(fields['Emergency Contact Relationship']) || null,
      screening_consent: true,
      screening_consent_timestamp: nowIso,
      screening_consent_version: String(application.consent_version),
      screening_consent_ip: ip === 'unknown' ? null : ip,
    },
    ...coApplicants.map((ca, idx) => {
      const feeLine = feeSummary.feeBreakdown[idx + 1];
      const preSync = preSyncMetaByIndex.get(idx) || null;
      const infoDone = ca.submission_method === 'primary_completed' || Boolean(preSync);
      const memberAuthorized = preSync ? ca.screening_consent === true : isMemberAuthorizedByPrimary(ca, termsConsent);
      return {
        application_id: applicationUuid,
        app_id: appId,
        applicant_index: idx + 1,
        member_uid: ca.member_uid || `member-${idx + 1}`,
        applicant_type: ca.applicant_type,
        is_primary: false,
        role: ca.role,
        submission_method: ca.submission_method,
        info_completed: infoDone,
        info_completed_at: infoDone ? (preSync?.consentAt || nowIso) : null,
        housing_status: ca.housing_status || null,
        is_occupant: isOccupyingRole(ca.applicant_type),
        screening_fee_amount: feeLine?.fee ?? perAdultFee,
        payment_status: appliedCreditId ? 'waived' : 'unpaid',
        application_payment_state: appliedCreditId ? 'Payment Successful' : 'Awaiting Payment',
        selected_payment_method: ca.selected_payment_method || (householdPaymentMode === 'centralized' ? (primaryPaymentMethod || null) : null),
        alternative_payment_method: ca.alternative_payment_method || (householdPaymentMode === 'centralized' ? (altPaymentMethod || null) : null),
        third_choice_payment_method: ca.third_choice_payment_method || (householdPaymentMode === 'centralized' ? (thirdPaymentMethod || null) : null),
        screening_status: memberAuthorized ? 'consented' : (ca.submission_method === 'invited' ? 'invited' : 'pending_consent'),
        financial_support_notes: ca.financial_support_notes || null,
        first_name: ca.first_name,
        last_name: ca.last_name || null,
        email: ca.email,
        phone: ca.phone || null,
        dob: ca.dob || null,
        ssn_encrypted: coSsnValidated[idx].encrypted,
        ssn_last4: coSsnValidated[idx].last4,
        ssn_hash: coSsnValidated[idx].hash,
        government_id_type: ca.government_id_type || null,
        government_id_number: ca.government_id_number || null,
        current_address: ca.current_address || null,
        residency_duration: ca.residency_duration || null,
        current_rent_amount: ca.current_rent_amount || null,
        reason_for_leaving: ca.reason_for_leaving || null,
        current_landlord_name: ca.current_landlord_name || null,
        landlord_phone: ca.landlord_phone || null,
        previous_address: ca.previous_address || null,
        previous_residency_duration: ca.previous_residency_duration || null,
        previous_landlord_name: ca.previous_landlord_name || null,
        previous_landlord_phone: ca.previous_landlord_phone || null,
        employment_status: ca.employment_status || null,
        employer: ca.employer || null,
        employer_address: ca.employer_address || null,
        job_title: ca.job_title || null,
        employment_start_date: ca.employment_start_date || null,
        employment_duration: ca.employment_duration || null,
        supervisor_name: ca.supervisor_name || null,
        supervisor_phone: ca.supervisor_phone || null,
        monthly_income: ca.monthly_income || null,
        other_income: ca.other_income || null,
        has_bankruptcy: ca.has_bankruptcy,
        bankruptcy_explanation: ca.bankruptcy_explanation || null,
        has_criminal_history: ca.has_criminal_history,
        criminal_history_explanation: ca.criminal_history_explanation || null,
        ever_evicted: ca.ever_evicted,
        smoker: ca.smoker,
        reference_1_name: ca.reference_1_name || null,
        reference_1_phone: ca.reference_1_phone || null,
        reference_1_relationship: ca.reference_1_relationship || null,
        reference_2_name: ca.reference_2_name || null,
        reference_2_phone: ca.reference_2_phone || null,
        reference_2_relationship: ca.reference_2_relationship || null,
        emergency_contact_name: ca.emergency_contact_name || null,
        emergency_contact_phone: ca.emergency_contact_phone || null,
        emergency_contact_relationship: ca.emergency_contact_relationship || null,
        screening_consent: memberAuthorized,
        screening_consent_timestamp: memberAuthorized ? (preSync?.consentAt || nowIso) : null,
        screening_consent_version: memberAuthorized ? (preSync?.consentVer || consentVer) : null,
        screening_consent_ip: memberAuthorized ? (preSync?.consentIp || (ip === 'unknown' ? null : ip)) : null,
      };
    }),
  ];

  const { data: insertedApplicants, error: appApplicantsErr } = await supabase
    .from('application_applicants')
    .insert(applicantRowsToInsert)
    .select('id, applicant_index, is_primary, email, phone, first_name, last_name, role, applicant_type, submission_method, screening_consent');

  if (appApplicantsErr) {
    console.error('application_applicants insert error:', JSON.stringify(appApplicantsErr));
    // Roll back orphaned application row so user isn't left with half state
    await supabase.from('applications').delete().eq('id', applicationUuid);
    return jsonErr(500, 'Failed to store applicant records securely.');
  }

  const applicantIdByIndex = new Map<number, string>();
  for (const row of (insertedApplicants || [])) {
    applicantIdByIndex.set(Number(row.applicant_index), row.id as string);
  }

  // Sync legacy co_applicants table for any legacy readers
  if (coApplicants.length > 0) {
    try {
      await supabase.from('co_applicants').insert(
        coApplicants.map((ca, idx) => ({
          app_id: appId,
          first_name: ca.first_name,
          last_name: ca.last_name || null,
          email: ca.email,
          phone: ca.phone || null,
          dob: ca.dob || null,
          ssn: coSsnValidated[idx].masked,
          role: ca.role,
          employer: ca.employer || null,
          job_title: ca.job_title || null,
          monthly_income: ca.monthly_income || null,
          employment_duration: ca.employment_duration || null,
          employment_status: ca.employment_status || null,
          consent: preSyncMetaByIndex.has(idx) ? ca.screening_consent === true : isMemberAuthorizedByPrimary(ca, termsConsent),
        }))
      );
    } catch (e) { console.warn('Legacy co_applicants sync warning:', (e as Error).message); }
  }

  // ── Persist attached documents (up to 12 per-applicant docs) ─────────────
  try {
    let docIdx = 0;
    while (docIdx < 12 && fields[`_docFile_${docIdx}_data`]) {
      const origName = fv(fields[`_docFile_${docIdx}_name`]) || `document_${docIdx}`;
      const mimeType = fv(fields[`_docFile_${docIdx}_type`]) || 'application/octet-stream';
      const docType  = fv(fields[`_docFile_${docIdx}_doc_type`]) || 'applicant_upload';
      const docSide  = fv(fields[`_docFile_${docIdx}_side`]);
      const appIdxRaw = fNum(fields[`_docFile_${docIdx}_applicant_index`]);
      const targetAppIdx = appIdxRaw !== null ? Math.max(0, Math.round(appIdxRaw)) : 0;
      const targetApplicantId = applicantIdByIndex.get(targetAppIdx) ?? applicantIdByIndex.get(0) ?? null;
      const b64 = fields[`_docFile_${docIdx}_data`];

      const ALLOWED_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
      if (!ALLOWED_MIME.has(mimeType)) {
        console.warn(`[CP] Skipping doc idx=${docIdx} — disallowed MIME type: ${mimeType}`);
        docIdx++;
        continue;
      }

      const binStr = atob(b64);
      const bytes  = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

      const safeName = origName.replace(/[^a-zA-Z0-9._\-]/g, '_');
      const storagePath = `${appId}/applicant_${targetAppIdx}/${Date.now()}_${safeName}`;

      const { error: uploadErr } = await supabase.storage
        .from('application-docs')
        .upload(storagePath, bytes, { contentType: mimeType, upsert: false });

      if (!uploadErr) {
        await supabase.from('application_documents').insert({
          app_id:              appId,
          application_id:      applicationUuid,
          applicant_id:        targetApplicantId,
          bucket:              'application-docs',
          storage_path:        storagePath,
          original_file_name:  origName,
          mime_type:           mimeType,
          file_size_bytes:     bytes.byteLength,
          doc_type:            docType,
          status:              'uploaded',
          review_status:       'pending',
          uploaded_by_email:   email,
          metadata: {
            submitted_with_application: true,
            file_index: docIdx,
            applicant_index: targetAppIdx,
            ...(docSide === 'front' || docSide === 'back' ? { doc_side: docSide } : {}),
          },
        });
      } else {
        console.error(`[CP] Doc upload failed idx=${docIdx}:`, uploadErr.message);
      }

      docIdx++;
    }
  } catch (docErr) {
    console.error('[CP] Document processing error (non-fatal):', docErr);
  }

  // ── Append-only consent record & per-applicant screening consent events ───
  try {
    await supabase.from('consent_log').insert({
      app_id: appId,
      submission_uuid: submissionUuid,
      email,
      consent_version: String(application.consent_version),
      terms_consent: termsConsent,
      sms_consent: !!application.sms_consent,
      ip: ip === 'unknown' ? null : ip,
      user_agent: ua || null,
    });
  } catch (e) {
    console.error('consent_log insert failed (non-fatal):', e);
  }

  try {
    const consentEvents = (insertedApplicants || [])
      .filter((row) => row.is_primary || row.screening_consent === true)
      .map((row) => ({
        application_id: applicationUuid,
        applicant_id: row.id,
        applicant_type: row.is_primary ? 'primary' : normalizeApplicantType(String(row.applicant_type || row.role || '')),
        consent_version: String(application.consent_version),
        consented_at: nowIso,
        ip: ip === 'unknown' ? null : ip,
        user_agent: ua || null,
      }));
    if (consentEvents.length > 0) {
      await supabase.from('application_screening_consent_events').insert(consentEvents);
    }
  } catch (e) {
    console.warn('application_screening_consent_events insert warning (non-fatal):', (e as Error).message);
  }

  const logEmail = async (
    type: string,
    recipient: string,
    status: string,
    provider: string,
    errorMsg: string | null = null,
  ) => {
    const { error } = await supabase.from('email_logs').insert({
      app_id: appId, type, recipient, status, provider, error_msg: errorMsg,
    });
    if (error) console.error('Email log insert failed:', error.message);
  };

  // ── Auto-mint & email separate screening / Method B completion links ──────
  // Method A members authorized directly by the primary applicant do NOT receive private consent links.
  let coConsentInviteSent = false;
  let pendingInviteCount = 0;
  const coConsentJobs: Promise<void>[] = [];
  const pendingInvites: Array<{
    applicant_id: string;
    name: string;
    first_name: string;
    email: string;
    phone: string;
    role: string;
    role_label: string;
    submission_method: string;
    invite_url: string;
    expires_at: string;
    email_sent: boolean;
  }> = [];
  const primaryFullName = `${firstName} ${lastName}`.trim();
  const propLabel = enforcedAddress || 'your chosen property';

  for (const row of (insertedApplicants || [])) {
    if (row.is_primary) continue;
    if (row.screening_consent === true) continue;
    pendingInviteCount += 1;
    const recipientEmail = String(row.email || '').trim().toLowerCase();
    if (!recipientEmail) continue;

    coConsentJobs.push((async () => {
      try {
        const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
        const rawToken = btoa(String.fromCharCode(...tokenBytes))
          .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
        const tokenHash = await sha256Hex(rawToken);
        const tokenEnc = await sealString(rawToken);
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

        const { error: tokErr } = await supabase.from('co_applicant_consent_tokens').insert({
          application_id: applicationUuid,
          applicant_id: row.id,
          token_hash: tokenHash,
          invite_token_enc: tokenEnc,
          recipient_email: recipientEmail,
          expires_at: expiresAt,
        });
        if (tokErr) {
          console.error('Co-applicant consent token insert failed:', tokErr.message);
          return;
        }

        const roleType = normalizeRoleType(row.applicant_type || row.role, false);
        const subMethod = normalizeSubmissionMethod(row.submission_method);
        const roleDisp = getRoleDisplayLabel(roleType, locale);
        const isInvited = subMethod === 'invited';
        const consentLink = `${getSiteUrl()}/co-applicant-consent.html#token=${rawToken}`;
        const inviteSubject = locale === 'es'
          ? (isInvited
              ? `Complete sus datos y autorización de evaluación (${appId})`
              : `Autorización de evaluación para su solicitud (${appId})`)
          : (isInvited
              ? `Complete your household details and screening authorization (${appId})`
              : `Screening authorization for your rental application (${appId})`);

        const inviteRecord = {
          applicant_id: String(row.id),
          name: `${row.first_name || ''} ${row.last_name || ''}`.trim() || recipientEmail,
          first_name: String(row.first_name || 'Applicant'),
          email: recipientEmail,
          phone: String((row as Record<string, unknown>).phone || ''),
          role: String(row.role || roleDisp),
          role_label: roleDisp,
          submission_method: subMethod,
          invite_url: consentLink,
          expires_at: expiresAt,
          email_sent: false,
        };
        pendingInvites.push(inviteRecord);

        try {
          const res = await sendEmail({
            to: recipientEmail,
            subject: inviteSubject,
            html: coApplicantScreeningConsentHtml(
              String(row.first_name || 'Applicant'),
              appId,
              consentLink,
              {
                applicantType: roleType,
                roleLabel: roleDisp,
                submissionMethod: subMethod,
                primaryName: primaryFullName,
                propertyAddress: propLabel,
                locale,
              },
            ),
          });
          await logEmail('co_applicant_consent_invitation', recipientEmail, res.ok ? 'sent' : 'failed', res.provider, res.ok ? null : (res.error || 'send failed'));
          if (res.ok) {
            coConsentInviteSent = true;
            inviteRecord.email_sent = true;
          }
        } catch (emailErr) {
          console.error('Co-applicant consent email send failed (invite link still returned):', (emailErr as Error).message);
        }
      } catch (err) {
        console.error('Co-applicant consent invite error:', (err as Error).message);
      }
    })());
  }
  await Promise.all(coConsentJobs);

  // ── Notification emails ───────────────────────────────────────────────────
  const emailFields: Record<string, unknown> = {
    ...fields,
    'Preferred Language': locale,
    'Has Co-Applicant': coApplicants.length > 0 ? 'true' : 'false',
    'screened_adult_count': screenedAdultCount,
    'occupying_adult_count': financials.occupyingAdultCount,
    'Primary Payment Method': primaryPaymentMethod,
    'Primary Payment Method Other': '',
    'Alternative Payment Method': altPaymentMethod,
    'Alternative Payment Method Other': '',
    'Third Choice Payment Method': thirdPaymentMethod,
    'Third Choice Payment Method Other': '',
    '_householdPaymentMode': householdPaymentMode,
    '_initialAmountDue': initialAmountDue,
    ...(enforcedRent !== null ? { '_monthlyRent': enforcedRent, 'Monthly Rent': enforcedRent } : {}),
    ...(enforcedDeposit !== null ? { '_securityDeposit': enforcedDeposit, 'Security Deposit': enforcedDeposit } : {}),
    '_creditApplied': !!appliedCreditId && (creditRedeemed || initialPaymentStatus === 'waived'),
    '_remainingCredits': remainingCreditsAfter,
    '_coApplicantsList': coApplicants.map((c, idx) => {
      const auth = preSyncMetaByIndex.has(idx) ? c.screening_consent === true : isMemberAuthorizedByPrimary(c, termsConsent);
      return {
        first_name: c.first_name,
        last_name: c.last_name,
        email: c.email,
        role: c.role,
        role_label: getRoleDisplayLabel(c.applicant_type, locale),
        applicant_type: c.applicant_type,
        submission_method: c.submission_method,
        screening_consent: auth,
        authorized_by_primary: auth,
      };
    }),
    '_feeBreakdown': feeSummary.feeBreakdown,
    '_jurisdictionFeeNote': feeSummary.jurisdictionFeeNote,
    '_financials': financials,
    '_combinedMonthlyIncome': householdIncomeRounded,
    'Co-Applicant Consent Invite': coConsentInviteSent
      ? 'sent'
      : (pendingInviteCount > 0 ? 'failed/pending' : (coApplicants.length > 0 ? 'not_required_method_a' : 'n/a')),
  };

  const confSubject = locale === 'es'
    ? `Su solicitud para ${propLabel.split(',')[0]} (${appId})`
    : `Your rental application for ${propLabel.split(',')[0]} (${appId})`;

  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const emailTasks: Array<() => Promise<void>> = [
    () => sendEmail({
      to: email,
      subject: confSubject,
      html: applicationConfirmationHtml(firstName, propLabel, appId, emailFields as never, portalUrl, enforcedFee, coConsentInviteSent),
    }).then(result => logEmail('application_confirmation', email, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'send failed')))
      .catch(async err => {
        console.error('Confirmation email error:', err);
        await logEmail('application_confirmation', email, 'failed', 'none', err?.message || 'unknown error');
      }),
    ...ADMIN_EMAILS.map(adminEmail => () =>
      sendEmail({
        to: adminEmail,
        subject: `New Application — ${appId} | ${firstName} ${lastName}${coApplicants.length ? ` (+${coApplicants.length})` : ''}`,
        html: adminNotificationHtml(firstName, lastName, email, propLabel, appId, emailFields as never, enforcedFee),
      }).then(result => logEmail('admin_notification', adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'send failed')))
        .catch(async err => {
          console.error('Admin notification error:', err);
          await logEmail('admin_notification', adminEmail, 'failed', 'none', err?.message || 'unknown error');
        })
    ),
    async () => {
      try {
        const landlordInfo = await getLandlordForProperty(supabase, submittedPropertyId);
        if (landlordInfo?.email) {
          await sendEmail({
            to: landlordInfo.email,
            subject: `New Application — ${propLabel.split(',')[0]} (${appId})`,
            html: landlordNewApplicationHtml(
              landlordInfo.contact_name || '',
              firstName, lastName, email, propLabel, appId,
              getAdminUrl('/admin/applications.html'),
            ),
          }).then(result => logEmail('landlord_new_application', landlordInfo.email, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'send failed')))
            .catch(() => {});
        }
      } catch (_) {}
    },
  ];

  // Pace sends sequentially so a single Gmail/GAS sender doesn't emit a simultaneous burst.
  for (let i = 0; i < emailTasks.length; i++) {
    await emailTasks[i]();
    if (i < emailTasks.length - 1) await pause(350);
  }

  // Server-authoritative conversion linkage for real-time funnel tracking
  if (/^[A-Za-z0-9_-]{12,128}$/.test(trackingSessionId)) {
    try {
      const nowConv = new Date().toISOString();
      await supabase
        .from('application_sessions')
        .update({
          status: 'submitted',
          current_step: 7,
          furthest_step: 7,
          percent_complete: 100,
          converted_app_id: appId,
          submitted_at: nowConv,
          applicant_name: `${firstName} ${lastName}`.trim().slice(0, 120) || null,
          applicant_email: email,
          last_event_type: 'submitted',
          last_event_at: nowConv,
          last_seen_at: nowConv,
        })
        .eq('session_id', trackingSessionId);
      await supabase.from('application_events').insert({
        session_id: trackingSessionId,
        event_type: 'submitted',
        step_number: 7,
        reason: 'server_confirmed',
        meta: { app_id: appId, enforced_fee: enforcedFee, co_applicants: coApplicants.length },
      });
      await supabase
        .from('draft_applications')
        .update({ converted_app_id: appId })
        .eq('session_id', trackingSessionId);

      // Finalize matching pre-submission household_sync session & promote uploaded docs
      const syncSessionIdToFinalize = preSyncSessionId || (await supabase
        .from('household_sync_sessions')
        .select('id, primary_status')
        .eq('draft_session_id', trackingSessionId)
        .maybeSingle()).data?.id || null;

      if (syncSessionIdToFinalize) {
        const uidToApplicantId = new Map<string, string>();
        if (applicantIdByIndex.get(0)) uidToApplicantId.set('primary', applicantIdByIndex.get(0)!);
        coApplicants.forEach((ca, idx) => {
          const aid = applicantIdByIndex.get(idx + 1);
          if (aid) {
            uidToApplicantId.set(`member-${idx + 1}`, aid);
            if (ca.member_uid) uidToApplicantId.set(ca.member_uid, aid);
          }
        });

        const { data: stagedDocs } = await supabase
          .from('household_sync_documents')
          .select('member_uid, bucket, storage_path, original_file_name, mime_type, file_size_bytes, doc_type, doc_side, uploaded_by_email')
          .eq('session_id', syncSessionIdToFinalize)
          .eq('status', 'uploaded');
        if (Array.isArray(stagedDocs) && stagedDocs.length > 0) {
          await supabase.from('application_documents').insert(
            stagedDocs.map((d) => ({
              application_id: applicationUuid,
              app_id: appId,
              applicant_id: uidToApplicantId.get(String(d.member_uid || 'primary')) || applicantIdByIndex.get(0) || null,
              bucket: d.bucket || 'application-docs',
              storage_path: d.storage_path,
              original_file_name: d.original_file_name,
              mime_type: d.mime_type,
              file_size_bytes: d.file_size_bytes || null,
              doc_type: d.doc_type || 'applicant_upload',
              status: 'uploaded',
              review_status: 'pending',
              uploaded_by_email: d.uploaded_by_email || null,
              metadata: {
                submitted_with_application: true,
                upload_channel: 'pre_submit_sync',
                ...(d.doc_side === 'front' || d.doc_side === 'back' ? { doc_side: d.doc_side } : {}),
              },
            })),
          );
        }

        await supabase
          .from('household_sync_sessions')
          .update({
            primary_status: 'submitted',
            submitted_app_id: appId,
            submitted_application_id: applicationUuid,
            submitted_portal_url: portalUrl,
            submitted_at: nowConv,
            updated_at: nowConv,
          })
          .eq('id', syncSessionIdToFinalize)
          .neq('primary_status', 'submitted');
      }
    } catch (_) {}
  }

  const portalUploadToken = await createPortalUploadToken(appId, email);

  await syncCustomerLifecycle(supabase, {
    appId,
    propertyId: propId,
    shareId: matchedShareId,
    shareToken: rawShareToken || null,
    email,
    phone,
    fullName: `${firstName} ${lastName}`.trim(),
    curationStage: 'applied',
    appStatus: 'pending',
    feeStatus: pendingInsert.payment_status as string,
    creditBalance: appliedCreditId ? remainingCreditsAfter : undefined,
    lastEmailType: 'application_confirmation',
    nextAction: pendingInsert.payment_status === 'paid'
      ? 'Review submitted application & verify documents'
      : 'Follow up on application fee confirmation & screening readiness',
  });

  return jsonOk({
    success: true,
    appId,
    primary_applicant_id: applicantIdByIndex.get(0) || null,
    portal_upload_token: portalUploadToken,
    household_payment_mode: householdPaymentMode,
    fee_payer_role: feePayerRole,
    fee_payer_name: feePayerName,
    fee_payer_email: feePayerEmail,
    portal_login_url: portalUrl,
    co_applicant_count: coApplicants.length,
    pending_consent_count: pendingInviteCount,
    pending_invites: pendingInvites,
    co_applicant_consent: coApplicants.length > 0 ? allCoAuthorized : null,
    enforced_fee: enforcedFee,
    initial_amount_due: initialAmountDue,
    fee_breakdown: feeSummary.feeBreakdown,
    jurisdiction_fee_note: feeSummary.jurisdictionFeeNote,
    financials,
    credit_applied: !!appliedCreditId,
    message: locale === 'es' ? 'Solicitud recibida.' : 'Application received.',
  });
});
