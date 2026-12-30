import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import {
  calculateHouseholdApplicationFee,
  calculateHouseholdFinancials,
} from '../_shared/application-rules.ts';
import { createPortalUploadToken } from '../_shared/upload-token.ts';
import { mintReceiptAccessToken } from '../_shared/payment-receipts.ts';
import { sanitizeMaintenanceProfileForClient } from '../_shared/maintenance-profile.ts';
import { buildLeaseRenderContext } from '../_shared/lease-context.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const FULL_APP_SELECT =
  'id,app_id,created_at,updated_at,status,payment_status,payment_date,application_fee,application_fee_per_adult,' +
  'household_payment_mode,fee_payer_role,fee_payer_name,fee_payer_email,additional_info_note,' +
  'primary_payment_method,primary_payment_method_other,alternative_payment_method,alternative_payment_method_other,' +
  'third_choice_payment_method,third_choice_payment_method_other,' +
  'application_payment_state,payment_provider,payment_transaction_ref,payment_card_brand,payment_card_last4,' +
  'payment_failure_code,payment_failure_reason,payment_attempts_count,payment_assistance_required,' +
  'payment_amount_recorded,payment_method_recorded,payment_notes,' +
  'holding_fee_requested,holding_fee_amount,holding_fee_due_date,holding_fee_paid,holding_fee_paid_at,holding_fee_credit_amount,' +
  'payment_confirmed_at,payment_amount_collected,payment_method_confirmed,' +
  'first_name,last_name,email,property_address,property_id,preferred_language,' +
  'lease_status,lease_sent_date,lease_signed_date,monthly_rent,monthly_income,other_income,' +
  'tenant_sign_token,has_co_applicant,co_applicant_count,combined_monthly_income,' +
  'household_monthly_income,guarantor_monthly_income,co_signer_monthly_income,total_financial_support,' +
  'occupying_adult_count,guarantor_count,co_signer_count,fee_breakdown,jurisdiction_fee_note,' +
  'security_deposit,move_in_costs,first_month_rent,prorated_first_month,last_month_rent,admin_fee,cleaning_fee,key_deposit,parking_fee,' +
  'last_contacted_at,credit_applied_id,move_in_status,move_in_date_actual,move_in_notes';

const LEGACY_APP_SELECT =
  'id,app_id,created_at,updated_at,status,additional_info_note,conditional_approval_note,payment_status,payment_date,application_fee,' +
  'primary_payment_method,primary_payment_method_other,alternative_payment_method,alternative_payment_method_other,' +
  'third_choice_payment_method,third_choice_payment_method_other,' +
  'payment_amount_recorded,payment_method_recorded,payment_notes,' +
  'holding_fee_requested,holding_fee_amount,holding_fee_due_date,holding_fee_paid,holding_fee_paid_at,' +
  'payment_confirmed_at,payment_amount_collected,payment_method_confirmed,' +
  'first_name,last_name,email,property_address,property_id,preferred_language,' +
  'lease_status,lease_sent_date,lease_signed_date,monthly_rent,monthly_income,other_income,' +
  'tenant_sign_token,has_co_applicant,co_applicant_count,combined_monthly_income,' +
  'security_deposit,move_in_costs,first_month_rent,prorated_first_month,last_month_rent,admin_fee,cleaning_fee,key_deposit,parking_fee,' +
  'last_contacted_at,credit_applied_id,move_in_status,move_in_date_actual,move_in_notes';

const FULL_APPLICANT_SELECT =
  'id,member_uid,applicant_index,applicant_type,is_primary,role,submission_method,info_completed,info_completed_at,' +
  'housing_status,is_occupant,screening_fee_amount,screening_status,first_name,last_name,email,phone,' +
  'monthly_income,other_income,screening_consent,screening_consent_timestamp,lease_signature,lease_signed_at,' +
  'selected_payment_method,alternative_payment_method,third_choice_payment_method,' +
  'invite_opened_at,invite_last_opened_at,invite_open_count,' +
  'payment_status,application_payment_state,payment_amount,payment_transaction_ref,payment_provider,' +
  'payment_card_brand,payment_card_last4,payment_failure_code,payment_failure_reason,payment_attempts_count,' +
  'payment_assistance_required,payment_confirmed_at';

const LEGACY_APPLICANT_SELECT =
  'id,applicant_index,applicant_type,is_primary,role,first_name,last_name,email,phone,' +
  'monthly_income,other_income,screening_consent,screening_consent_timestamp,lease_signature,lease_signed_at';

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required');

  let body: { app_id?: string };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body'); }

  const rawAppId = (body.app_id || '').trim();
  if (!rawAppId) return jsonErr(400, 'Missing app_id');
  const escapedAppId = rawAppId.replace(/[\\%_]/g, (m) => `\\${m}`);

  // Pull application record using service role client (never select raw SSN columns)
  let { data: app, error: appErr } = await supabase
    .from('applications')
    .select(FULL_APP_SELECT)
    .eq('app_id', rawAppId)
    .maybeSingle();

  if (appErr && (appErr.code === 'PGRST204' || appErr.code === '42703' || /column/i.test(appErr.message || ''))) {
    const fb = await supabase.from('applications').select(LEGACY_APP_SELECT).eq('app_id', rawAppId).maybeSingle();
    app = fb.data;
    appErr = fb.error;
  }

  if (!app && !appErr) {
    let { data: ciApp, error: ciErr } = await supabase
      .from('applications')
      .select(FULL_APP_SELECT)
      .ilike('app_id', escapedAppId)
      .maybeSingle();
    if (ciErr && (ciErr.code === 'PGRST204' || ciErr.code === '42703' || /column/i.test(ciErr.message || ''))) {
      const fb = await supabase.from('applications').select(LEGACY_APP_SELECT).ilike('app_id', escapedAppId).maybeSingle();
      ciApp = fb.data;
      ciErr = fb.error;
    }
    app = ciApp;
    appErr = ciErr;
  }

  if (appErr || !app) {
    return jsonErr(404, 'Application not found');
  }

  const appId = String(app.app_id || rawAppId);

  // Pull property details & photos (plus sanitized maintenance profile) if available
  let property: Record<string, unknown> | null = null;
  let maintenanceSchedule: Record<string, unknown> | null = null;
  if (app.property_id) {
    const PROP_FULL_SELECT =
      'id,address,city,state,zip,bedrooms,bathrooms,property_type,year_built,' +
      'utilities_included,utility_details,structural_details,appliances,' +
      'hoa_fee,hoa_fee_frequency,maintenance_profile,property_photos(url,display_order)';
    let { data: propData, error: propErr } = await supabase
      .from('properties')
      .select(PROP_FULL_SELECT)
      .eq('id', app.property_id)
      .maybeSingle();
    if (propErr && (propErr.code === 'PGRST204' || propErr.code === '42703' || /column/i.test(propErr.message || ''))) {
      const fbProp = await supabase
        .from('properties')
        .select('id,address,city,state,zip,bedrooms,bathrooms,property_type,property_photos(url,display_order)')
        .eq('id', app.property_id)
        .maybeSingle();
      propData = fbProp.data;
    }
    if (propData && typeof propData === 'object') {
      const rawMp = (propData as Record<string, unknown>).maintenance_profile;
      const safeMp = sanitizeMaintenanceProfileForClient(rawMp);
      property = {
        ...(propData as Record<string, unknown>),
        maintenance_profile: safeMp,
      };
      try {
        const ctx = buildLeaseRenderContext({
          ...app,
          linked_property: property,
        });
        if (ctx.has_maintenance_details) {
          maintenanceSchedule = {
            has_maintenance_details: true,
            home_systems_summary: ctx.home_systems_summary || '',
            maintenance_schedule_text: ctx.maintenance_schedule_text || '',
            maintenance_schedule_html: ctx.maintenance_schedule_html || '',
            hvac_filter_clause: ctx.hvac_filter_clause || '',
            yard_snow_pest_clause: ctx.yard_snow_pest_clause || '',
            appliances_inventory_text: ctx.appliances_inventory_text || '',
            hoa_maintenance_clause: ctx.hoa_maintenance_clause || '',
            rbp_program_clause: ctx.rbp_program_clause || '',
            safety_features_note: ctx.safety_features_note || '',
          };
        }
      } catch (_) {}
    }
  }

  // Pull safe applicant rows (strictly excluding ssn_encrypted / ssn_hash)
  let { data: applicantsRaw, error: appsErr } = await supabase
    .from('application_applicants')
    .select(FULL_APPLICANT_SELECT)
    .eq('app_id', appId)
    .order('applicant_index', { ascending: true });

  if (appsErr && (appsErr.code === 'PGRST204' || appsErr.code === '42703' || /column/i.test(appsErr.message || ''))) {
    const fbApps = await supabase
      .from('application_applicants')
      .select(LEGACY_APPLICANT_SELECT)
      .eq('app_id', appId)
      .order('applicant_index', { ascending: true });
    applicantsRaw = fbApps.data;
  }

  const locale: 'en' | 'es' = String(app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
  const normalizedApplicants = (applicantsRaw || []).length > 0
    ? applicantsRaw!
    : [{
        applicant_index: 0,
        is_primary: true,
        applicant_type: 'primary',
        role: 'Primary Applicant',
        first_name: app.first_name,
        last_name: app.last_name,
        email: app.email,
        monthly_income: app.monthly_income,
        other_income: app.other_income,
      }];

  const financials = calculateHouseholdFinancials(normalizedApplicants, app.monthly_rent);
  const feeSummary = calculateHouseholdApplicationFee(normalizedApplicants, {
    perPersonFee: (app.application_fee_per_adult != null && Number.isFinite(Number(app.application_fee_per_adult)))
      ? Number(app.application_fee_per_adult)
      : ((app.application_fee != null && Number(app.application_fee) === 0) ? 0 : 50),
    creditApplied: Boolean(app.credit_applied_id),
    stateCode: String(property?.state || ''),
    locale,
  });

  const enrichedApp = {
    ...app,
    household_monthly_income: app.household_monthly_income ?? financials.householdMonthlyIncome,
    guarantor_monthly_income: app.guarantor_monthly_income ?? financials.guarantorMonthlyIncome,
    co_signer_monthly_income: app.co_signer_monthly_income ?? financials.coSignerMonthlyIncome,
    total_financial_support: app.total_financial_support ?? financials.totalFinancialSupport,
    occupying_adult_count: app.occupying_adult_count ?? financials.occupyingAdultCount,
    guarantor_count: app.guarantor_count ?? financials.guarantorCount,
    co_signer_count: app.co_signer_count ?? financials.coSignerCount,
    fee_breakdown: Array.isArray(app.fee_breakdown) && app.fee_breakdown.length > 0 ? app.fee_breakdown : feeSummary.feeBreakdown,
    jurisdiction_fee_note: app.jurisdiction_fee_note ?? feeSummary.jurisdictionFeeNote,
  };

  // Pull uploaded documents for this application using real schema column original_file_name
  const { data: docsRaw } = await supabase
    .from('application_documents')
    .select('id,doc_type,status,review_status,original_file_name,mime_type,storage_path,applicant_id,uploaded_by_email,metadata,created_at')
    .eq('app_id', appId)
    .order('created_at', { ascending: false });

  const docs = (docsRaw || []).map((d: Record<string, unknown>) => ({
    ...d,
    file_name: d.original_file_name,
  }));

  // Pull payment receipts issued for this application
  const { data: receipts } = await supabase
    .from('payment_receipts')
    .select('id,applicant_id,receipt_type,receipt_number,amount,currency,payment_method,transaction_ref,paid_at,issued_at,status,fee_breakdown,notes,qr_verify_token,metadata')
    .eq('app_id', appId)
    .in('status', ['issued', 'active'])
    .order('issued_at', { ascending: false });

  // Pull official issued documents for this application (never landlord-only docs)
  let issuedDocuments: Array<Record<string, unknown>> = [];
  try {
    const { data: issuedRows } = await supabase
      .from('issued_documents')
      .select('id,app_id,lease_id,doc_kind,notice_subtype,doc_number,title,locale,storage_bucket,storage_path,sha256,size_bytes,qr_verify_token,status,summary,issued_at')
      .eq('app_id', appId)
      .eq('status', 'issued')
      .not('doc_kind', 'in', '("landlord_authorization","landlord_statement","landlord_annual_summary")')
      .order('issued_at', { ascending: false });
    issuedDocuments = (issuedRows || []) as Array<Record<string, unknown>>;
  } catch (_) {}

  // Pull masked payment attempt history (never stores raw card PAN/CVV)
  const { data: transactions } = await supabase
    .from('application_payment_transactions')
    .select('id,applicant_id,payer_name,transaction_ref,provider,state,amount,currency,card_brand,card_last4,failure_code,failure_reason,attempt_number,created_at')
    .eq('app_id', appId)
    .order('created_at', { ascending: false })
    .limit(20);

  // Pull active application credits for this applicant email
  let credits: Array<Record<string, unknown>> = [];
  if (app.email) {
    const { data: creditRows } = await supabase
      .from('application_credits')
      .select('id,original_app_id,total_credits,remaining_credits,issued_at,expires_at,status')
      .ilike('email', String(app.email).trim())
      .eq('status', 'active')
      .gt('remaining_credits', 0)
      .gt('expires_at', new Date().toISOString())
      .order('expires_at', { ascending: true });
    credits = creditRows || [];
  }

  const portalUploadToken = await createPortalUploadToken(appId, String(app.email || ''));

  // Pull latest reservation record (safe fields only; never admin notes or tour ID verifications)
  let reservation: Record<string, unknown> | null = null;
  try {
    const { data: resRow } = await supabase
      .from('property_reservations')
      .select(
        'id,status,amount,credit_amount,payment_due_at,holding_period_hours,viewing_period_hours,' +
        'hold_expires_at,viewing_deadline_at,viewing_status,viewing_scheduled_at,payment_verified_at,' +
        'payment_instructions,refund_policy,cancellation_terms,expiration_policy,refund_status,updated_at'
      )
      .eq('app_id', appId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    reservation = resRow || null;
  } catch (_) {}

  // Pull safe property tours for this application (strict allowlist: never admin_notes or invite_token_hash)
  let tours: Array<Record<string, unknown>> = [];
  try {
    const { data: tourRows } = await supabase
      .from('property_tours')
      .select(
        'tour_code,stage,status,language,guest_name,property_address,scheduled_at,previous_scheduled_at,' +
        'timezone,duration_minutes,meeting_instructions,coordinator_name,coordinator_phone,attendees,' +
        'id_policy_acknowledged,invite_expires_at,submitted_at,confirmed_at,completed_at,cancelled_at,cancel_reason,created_at'
      )
      .eq('app_id', appId)
      .order('created_at', { ascending: false })
      .limit(10);
    tours = (tourRows || []) as Array<Record<string, unknown>>;
  } catch (_) {}

  const portalDocToken = await mintReceiptAccessToken(appId);

  // Compute running move-in financial ledger summary (respecting $0 security_deposit / $0 prorated_first_month)
  const receiptRows = (receipts || []) as Array<Record<string, unknown>>;
  const numOpt = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const firstCharge = numOpt(app.prorated_first_month) ?? numOpt(app.first_month_rent) ?? (numOpt(app.monthly_rent) ?? 0);
  const secDepVal = numOpt(app.security_deposit) ?? 0;
  const itemizedGross = Math.round((
    firstCharge +
    (numOpt(app.last_month_rent) ?? 0) +
    secDepVal +
    (numOpt(app.admin_fee) ?? 0) +
    (numOpt(app.key_deposit) ?? 0) +
    (numOpt(app.parking_fee) ?? 0) +
    (numOpt(app.cleaning_fee) ?? 0)
  ) * 100) / 100;
  const grossMoveIn = (app.move_in_costs != null && Number.isFinite(Number(app.move_in_costs)))
    ? Math.max(0, Number(app.move_in_costs))
    : itemizedGross;
  const holdingCredit = app.holding_fee_paid === true
    ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0))
    : 0;
  const moveInLedgerPayments = receiptRows
    .filter((r) => ['move_in_balance', 'security_deposit'].includes(String(r.receipt_type || '')))
    .reduce((sum, r) => sum + Math.max(0, Number(r.amount || 0)), 0);
  const totalRefunded = receiptRows
    .filter((r) => String(r.receipt_type || '') === 'refund')
    .reduce((sum, r) => sum + Math.max(0, Number(r.amount || 0)), 0);
  const remainingBalance = Math.max(0, Math.round((grossMoveIn - holdingCredit - moveInLedgerPayments) * 100) / 100);

  return jsonOk({
    success: true,
    app: enrichedApp,
    property,
    maintenance_schedule: maintenanceSchedule,
    applicants: applicantsRaw || [],
    docs,
    issued_documents: issuedDocuments,
    receipts: receipts || [],
    transactions: transactions || [],
    credits,
    reservation,
    tours,
    ledger_summary: {
      gross_move_in: grossMoveIn,
      holding_credit: holdingCredit,
      move_in_payments: moveInLedgerPayments,
      total_refunded: totalRefunded,
      remaining_balance: remainingBalance,
    },
    portal_upload_token: portalUploadToken,
    portal_doc_token: portalDocToken,
  });
});
