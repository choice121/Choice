import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { syncCustomerLifecycle } from '../_shared/customer-sync.ts';
import {
  statusUpdateHtml,
  applicationIncompleteHtml,
  processingUpdateHtml,
  conditionalApprovalHtml,
  moveinEmailHtml,
  holdingFeeRequestHtml,
  holdingPaymentReminderHtml,
  holdingFeeReceivedHtml,
  propertyReservedHtml,
  leasePreparationHtml,
  moveInStatementHtml,
  paymentConfirmedHtml,
  moveInPrepHtml,
  leaseSigningReminderHtml,
  leaseExpiryAlertHtml,
  handoverConfirmationHtml,
  welcomeHomeHtml,
  postMoveInFollowUpHtml,
  missedDeadlineHtml,
  clientWithdrawalHtml,
  transactionCancellationHtml,
  duplicateApplicationHtml,
  firstRentReminderHtml,
  conditionReportReminderHtml,
  adminReviewSummaryHtml,
  landlordAppStatusHtml,
  formatDate,
  normalizeLocale,
  type CraDisclosure,
  type CreditNoticeInfo,
} from '../_shared/email.ts';
import { getAdminEmails, getAdminUrl, getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import { generateMagicLoginUrl } from '../_shared/magic-login.ts';
import { getLandlordForProperty } from '../_shared/landlord-notify.ts';
import { issuePaymentReceipt, mintReceiptAccessToken } from '../_shared/payment-receipts.ts';
import { buildSmsDispatchEmail, type SmsDispatchStage } from '../_shared/sms-dispatch.ts';

const ADMIN_EMAILS = getAdminEmails();

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function verifyAdmin(req: Request): Promise<{ ok: boolean; userId?: string; userEmail?: string }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false };
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return { ok: false };
  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).single();
  return { ok: !!role, userId: user.id, userEmail: user.email };
}

async function logEmail(
  appId: string,
  _appDbId: string,
  type: string,
  recipient: string,
  status: string,
  provider = 'unknown',
  errorMsg: string | null = null,
) {
  try {
    await supabase.from('email_logs').insert({
      app_id: appId,
      type,
      recipient,
      status,
      provider,
      error_msg: errorMsg,
    });
  } catch (_) {}
}

async function logAdminAction(appId: string, action: string, actor: string) {
  try {
    await supabase.from('admin_actions').insert({
      action,
      target_type: 'application',
      target_id: appId,
      metadata: { app_id: appId, actor },
    });
  } catch (_) {}
}

async function safeUpdateApp(appId: string, update: Record<string, unknown>) {
  const { error } = await supabase.from('applications').update(update).eq('app_id', appId);
  if (error && (error.code === 'PGRST204' || error.code === '42703' || /column/i.test(error.message || ''))) {
    const core: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const k of ['status', 'payment_status', 'payment_confirmed_at', 'holding_fee_requested', 'holding_fee_requested_at', 'holding_fee_amount', 'holding_fee_due_date', 'holding_fee_paid', 'holding_fee_paid_at', 'holding_fee_credit_amount', 'holding_fee_payment_method', 'holding_fee_transaction_ref', 'move_in_status', 'additional_info_note', 'payment_method_confirmed', 'payment_transaction_ref', 'payment_amount_collected']) {
      if (k in update) core[k] = update[k];
    }
    await supabase.from('applications').update(core).eq('app_id', appId);
  }
}

function computeGrossAndBalance(app: Record<string, unknown>) {
  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const firstCharge = num(app.prorated_first_month) || num(app.first_month_rent) || num(app.monthly_rent);
  const securityDeposit = num(app.security_deposit);
  const petDeposit = num(app.pet_deposit);
  const otherCharges = num(app.last_month_rent) + num(app.admin_fee) + num(app.key_deposit) + num(app.parking_fee) + num(app.cleaning_fee);
  const itemizedGross = firstCharge + securityDeposit + petDeposit + otherCharges;
  const gross = itemizedGross > 0 ? itemizedGross : num(app.move_in_costs);
  const holdingCredit = num(app.holding_fee_credit_amount) || (app.holding_fee_paid ? num(app.holding_fee_amount) : 0);
  const net = gross > 0 ? Math.max(0, Math.round((gross - holdingCredit) * 100) / 100) : 0;
  return { firstCharge, securityDeposit, petDeposit, otherCharges, gross, holdingCredit, net };
}

// Automatically issue up to 2 application credits (30-day expiry, max 2 active per email)
// on paid denials or paid pre-review withdrawals per Application Credit Policy v2.0.
async function issueApplicationCreditsIfEligible(
  app: Record<string, unknown>,
  reason: 'denial' | 'pre_review_withdrawal',
): Promise<CreditNoticeInfo | undefined> {
  const email = String(app.email || '').trim().toLowerCase();
  const appId = String(app.app_id || '').trim();
  const isPaid = String(app.payment_status || '').toLowerCase() === 'paid' || Boolean(app.payment_confirmed_at);
  if (!email || !appId || !isPaid) return undefined;

  try {
    // Idempotency: check if credits were already issued for this exact application
    const { data: existingForApp } = await supabase
      .from('application_credits')
      .select('id, remaining_credits, expires_at')
      .eq('original_app_id', appId)
      .maybeSingle();

    if (existingForApp) {
      return {
        issued: false,
        count: Number(existingForApp.remaining_credits ?? 0),
        expiresAt: existingForApp.expires_at,
        reason,
      };
    }

    // Enforce global cap: maximum 2 active credits per email address
    const nowIso = new Date().toISOString();
    const { data: activeRows } = await supabase
      .from('application_credits')
      .select('remaining_credits')
      .ilike('email', email)
      .eq('status', 'active')
      .gt('expires_at', nowIso);

    const activeTotal = (activeRows || []).reduce((sum, r) => sum + Number(r.remaining_credits || 0), 0);
    if (activeTotal >= 2) {
      return { issued: false, count: 0, activeBalance: activeTotal, reason: 'already_capped' };
    }

    const toIssue = Math.max(0, Math.min(2, 2 - activeTotal));
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from('application_credits').insert({
      email,
      original_app_id: appId,
      original_application_id: app.id || null,
      total_credits: toIssue,
      remaining_credits: toIssue,
      issued_at: nowIso,
      expires_at: expiresAt,
      status: 'active',
      used_app_ids: [],
      notes: reason === 'denial'
        ? 'Auto-issued per Application Credit Policy (paid application Not Approved).'
        : 'Auto-issued per Application Credit Policy (paid withdrawal before active review).',
    });
    if (error) {
      console.error('application_credits insert error:', error.message);
      return undefined;
    }
    return { issued: true, count: toIssue, activeBalance: activeTotal + toIssue, expiresAt, reason };
  } catch (e) {
    console.error('issueApplicationCreditsIfEligible failed:', (e as Error)?.message);
    return undefined;
  }
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const auth = await verifyAdmin(req);
  if (!auth.ok) return jsonErr(401, 'Unauthorized');

  let body: {
    app_id: string;
    type: string;
    message?: string;
    locale?: string;
    update_status?: boolean;
    fee_amount?: number;
    due_date?: string;
    hold_days?: number;
    payment_method?: string;
    transaction_ref?: string;
    amount_collected?: number;
    access_code?: string;
    missing_items?: string[];
    condition_text?: string;
    deadline_label?: string;
    withdrawal_stage?: 'unpaid' | 'paid_pre_review' | 'paid_in_review' | 'holding_stage';
    refund_amount?: number;
    refund_window?: string;
    keys_issued?: string;
    emergency_phone?: string;
    original_app_id?: string;
    proration_note?: string;
    cra?: CraDisclosure;
  };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body'); }

  const { app_id, type, message } = body;
  if (!app_id || !type) return jsonErr(400, 'Missing app_id or type');

  const { data: app, error: appErr } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();
  if (appErr || !app) return jsonErr(404, 'Application not found');

  const { data: coApplicantRows } = await supabase
    .from('application_applicants')
    .select('applicant_index,applicant_type,role,first_name,last_name,email,phone,monthly_income,screening_consent')
    .eq('app_id', app_id)
    .eq('is_primary', false)
    .order('applicant_index', { ascending: true });
  const appWithApplicants = { ...app, _co_applicants: coApplicantRows || [] };

  const name = app.first_name || 'Applicant';
  const fullName = `${app.first_name || ''} ${app.last_name || ''}`.trim() || name;
  const prop = app.property_address || 'your property';
  const propShort = prop.split(',')[0].trim();
  const actor = auth.userEmail || 'admin';
  const now = new Date().toISOString();
  const locale = normalizeLocale(body.locale || app.negotiation_language || app.preferred_language);
  const es = locale === 'es';
  const stateCode = app.lease_state_code || app.state || '';

  const portalLink = app.email
    ? await generateMagicLoginUrl(supabase, app.email, { appId: app_id })
    : getDirectTenantPortalUrl(app_id);

  let subject = '';
  let html = '';
  let sendToAdmin = false;
  let smsDispatchStage: SmsDispatchStage | null = null;
  let smsReceiptNumber: string | undefined;
  let smsReceiptUrl: string | undefined;
  let sendAdminReview = false;
  let adminReviewSubject = '';
  let adminReviewHtml = '';
  let creditNotice: CreditNoticeInfo | undefined;

  if (type === 'approved') {
    subject = es
      ? `Solicitud aprobada — ${propShort} (${app_id})`
      : `Application approved — ${propShort} (${app_id})`;
    html = statusUpdateHtml(app_id, name, 'approved', message, portalLink, prop, app.property_name || undefined, stateCode, fullName, {
      locale,
      rent: app.monthly_rent,
      deposit: app.security_deposit,
      startDate: app.lease_start_date || app.requested_move_in_date,
      term: app.desired_lease_term,
    });
    if (body.update_status !== false && app.status !== 'approved') {
      await safeUpdateApp(app_id, { status: 'approved', updated_at: now });
      app.status = 'approved';
    }
  } else if (type === 'conditional_approval') {
    const condText = body.condition_text || message || (es ? 'Por favor revise su portal para confirmar la condición indicada.' : 'Please review your portal to confirm the required condition.');
    const out = conditionalApprovalHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      conditionText: condText,
      dueDate: body.due_date,
      rent: app.monthly_rent,
      deposit: app.security_deposit,
      startDate: app.lease_start_date || app.requested_move_in_date,
      term: app.desired_lease_term,
      cra: body.cra,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { status: 'conditionally_approved', conditional_approval_note: condText, updated_at: now });
  } else if (type === 'denied') {
    creditNotice = await issueApplicationCreditsIfEligible(app as Record<string, unknown>, 'denial');
    subject = es
      ? `Decisión de su solicitud — ${propShort} (${app_id})`
      : `Decision on your application — ${propShort} (${app_id})`;
    html = statusUpdateHtml(app_id, name, 'denied', message, portalLink, prop, app.property_name || undefined, stateCode, fullName, {
      locale,
      cra: body.cra,
      creditNotice,
    });
    if (body.update_status !== false && app.status !== 'denied') {
      await safeUpdateApp(app_id, { status: 'denied', updated_at: now });
      app.status = 'denied';
    }
  } else if (type === 'application_incomplete') {
    const out = applicationIncompleteHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      missingItems: body.missing_items,
      message,
      dueDate: body.due_date,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'processing_update') {
    const out = processingUpdateHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      expectedBy: body.due_date,
      message,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'under_review') {
    subject = es
      ? `Su Solicitud Está en Revisión (24–48 hrs) — ${propShort} (Ref: ${app_id})`
      : `Your Application Is Under Review (24–48 hrs) — ${propShort} (Ref: ${app_id})`;
    html = statusUpdateHtml(app_id, name, 'under_review', message, portalLink, prop, app.property_name || undefined, stateCode, fullName, { locale });
    if (body.update_status !== false && (app.status === 'pending' || app.status === 'additional_info_required')) {
      await safeUpdateApp(app_id, { status: 'under_review', updated_at: now });
      app.status = 'under_review';
    }
  } else if (type === 'additional_info_required') {
    subject = es
      ? `Información adicional para su solicitud — ${propShort} (${app_id})`
      : `Additional info needed for ${propShort} (${app_id})`;
    if (message) {
      await safeUpdateApp(app_id, { additional_info_note: message, updated_at: now });
    }
    html = statusUpdateHtml(app_id, name, 'additional_info_required', message || app.additional_info_note || undefined, portalLink, prop, app.property_name || undefined, stateCode, fullName, { locale });
  } else if (type === 'waitlisted') {
    subject = es
      ? `Actualización: Lista de Espera — ${propShort} (Ref: ${app_id})`
      : `Application Update — Waitlisted for ${propShort} (Ref: ${app_id})`;
    html = statusUpdateHtml(app_id, name, 'waitlisted', message, portalLink, prop, app.property_name || undefined, stateCode, fullName, { locale });
    if (body.update_status !== false && app.status !== 'waitlisted') {
      await safeUpdateApp(app_id, { status: 'waitlisted', updated_at: now });
      app.status = 'waitlisted';
    }
  } else if (type === 'holding_fee_request') {
    const rawHours = Number(body.hold_hours ?? body.holding_period_hours ?? 0);
    const holdHours = Number.isFinite(rawHours) && rawHours > 0 ? Math.round(rawHours) : undefined;
    const rawDays = Number(body.hold_days ?? app.holding_period_days ?? 0);
    const holdDays = Number.isFinite(rawDays) && rawDays > 0
      ? rawDays
      : (holdHours && holdHours % 24 === 0 ? holdHours / 24 : undefined);
    subject = es
      ? `Instrucciones para Depósito de Reserva — ${propShort} (Ref: ${app_id})`
      : `Holding Deposit & Reservation Instructions — ${propShort} (Ref: ${app_id})`;
    html = holdingFeeRequestHtml(
      name,
      prop,
      body.fee_amount ?? app.holding_fee_amount,
      body.due_date ?? app.holding_fee_due_date,
      message,
      app_id,
      undefined,
      { locale, holdDays, holdHours },
    );
    const update: Record<string, unknown> = {
      holding_fee_requested: true,
      holding_fee_requested_at: now,
      updated_at: now,
    };
    if (body.fee_amount != null) update.holding_fee_amount = body.fee_amount;
    if (body.due_date) update.holding_fee_due_date = body.due_date;
    if (holdDays && holdDays > 0) update.holding_period_days = holdDays;
    await safeUpdateApp(app_id, update);
  } else if (type === 'holding_payment_reminder') {
    const out = holdingPaymentReminderHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      feeAmount: body.fee_amount ?? app.holding_fee_amount,
      dueDate: body.due_date ?? app.holding_fee_due_date,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'holding_fee_received') {
    subject = es
      ? `Depósito de reserva confirmado — ${propShort} (${app_id})`
      : `Holding deposit confirmed — ${propShort} (${app_id})`;
    const paidAmount = Number(body.fee_amount ?? app.holding_fee_amount ?? 0);
    if (!Number.isFinite(paidAmount) || paidAmount <= 0) {
      return jsonErr(400, 'Holding deposit amount must be greater than zero before confirming payment.');
    }
    const creditAmount = Number(app.holding_fee_credit_amount ?? paidAmount) || paidAmount;
    const fin = computeGrossAndBalance({ ...app, holding_fee_paid: true, holding_fee_amount: paidAmount, holding_fee_credit_amount: creditAmount });
    const remainingBalance = fin.gross > 0 ? fin.net : undefined;

    const holdingUpdate: Record<string, unknown> = {
      holding_fee_paid: true,
      holding_fee_paid_at: app.holding_fee_paid_at || now,
      holding_fee_amount: paidAmount,
      holding_fee_credit_amount: creditAmount,
      reserved_at: app.reserved_at || now,
      updated_at: now,
    };
    if (body.payment_method) holdingUpdate.holding_fee_payment_method = body.payment_method;
    if (body.transaction_ref) holdingUpdate.holding_fee_transaction_ref = body.transaction_ref;
    await safeUpdateApp(app_id, holdingUpdate);
    Object.assign(app, holdingUpdate);

    let holdingReceipt;
    try {
      holdingReceipt = await issuePaymentReceipt(supabase, app as Record<string, unknown>, 'holding_deposit', auth.userId || '');
    } catch (error) {
      return jsonErr(500, `Holding payment recorded, but receipt generation failed: ${(error as Error).message}`);
    }
    const holdingRt = await mintReceiptAccessToken(app_id, null);
    const holdingReceiptUrl = `${getSiteUrl()}/receipt.html?receipt_id=${encodeURIComponent(holdingReceipt.id)}${holdingRt ? `#rt=${encodeURIComponent(holdingRt)}` : ''}`;
    smsDispatchStage = 'holding';
    smsReceiptNumber = holdingReceipt.receipt_number;
    smsReceiptUrl = holdingReceiptUrl;
    html = holdingFeeReceivedHtml(
      name,
      prop,
      portalLink,
      message,
      paidAmount,
      remainingBalance,
      app_id,
      holdingReceiptUrl,
      holdingReceipt.receipt_number,
      locale,
    );
    sendAdminReview = true;
    adminReviewSubject = `Reservation Verified — Prepare Lease for ${fullName} (Ref: ${app_id})`;
    adminReviewHtml = adminReviewSummaryHtml(app.first_name || '', app.last_name || '', app.email || '', app.phone || '', prop, app_id, paidAmount, appWithApplicants);
  } else if (type === 'property_reserved') {
    const rawHours = Number(body.hold_hours ?? body.holding_period_hours ?? 0);
    const holdHours = Number.isFinite(rawHours) && rawHours > 0 ? Math.round(rawHours) : undefined;
    const rawDays = Number(body.hold_days ?? app.holding_period_days ?? 0);
    const holdDays = Number.isFinite(rawDays) && rawDays > 0
      ? rawDays
      : (holdHours && holdHours % 24 === 0 ? holdHours / 24 : undefined);
    const out = propertyReservedHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      holdingAmount: body.fee_amount ?? app.holding_fee_amount,
      holdDays,
      holdHours,
      holdUntil: body.due_date,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { reserved_at: app.reserved_at || now, updated_at: now });
  } else if (type === 'lease_preparation') {
    const out = leasePreparationHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      lesseeNames: fullName,
      startDate: app.lease_start_date || app.requested_move_in_date,
      term: app.desired_lease_term,
      expectedBy: body.due_date,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'move_in_statement') {
    const fin = computeGrossAndBalance(app as Record<string, unknown>);
    const out = moveInStatementHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      startDate: app.lease_start_date || app.requested_move_in_date,
      dueDate: body.due_date,
      securityDeposit: fin.securityDeposit,
      firstMonthRent: fin.firstCharge,
      petDeposit: fin.petDeposit,
      otherCharges: fin.otherCharges,
      grossTotal: fin.gross,
      holdingCredit: fin.holdingCredit,
      netBalance: body.amount_collected != null ? Number(body.amount_collected) : fin.net,
      message,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'payment_confirmed') {
    subject = es
      ? `Pago confirmado — ${propShort} (${app_id})`
      : `Payment confirmed — ${propShort} (${app_id})`;
    const update: Record<string, unknown> = {
      payment_confirmed_at: app.payment_confirmed_at || now,
      payment_status: 'paid',
      application_payment_state: 'Payment Successful',
      payment_assistance_required: false,
      payment_failure_code: null,
      payment_failure_reason: null,
      updated_at: now,
    };
    if (body.payment_method != null) update.payment_method_confirmed = body.payment_method;
    if (body.transaction_ref != null) update.payment_transaction_ref = body.transaction_ref;
    if (body.amount_collected != null) update.payment_amount_collected = body.amount_collected;
    await safeUpdateApp(app_id, update);
    Object.assign(app, update);

    let receiptNumber: string | undefined;
    let receiptUrl: string | undefined;
    try {
      const receipt = await issuePaymentReceipt(supabase, app as Record<string, unknown>, 'application_fee', auth.userId || '');
      const rt = await mintReceiptAccessToken(app_id, null);
      receiptNumber = receipt.receipt_number;
      receiptUrl = `${getSiteUrl()}/receipt.html?receipt_id=${encodeURIComponent(receipt.id)}${rt ? `#rt=${encodeURIComponent(rt)}` : ''}`;
    } catch (_) {}
    smsDispatchStage = 'fee';
    smsReceiptNumber = receiptNumber;
    smsReceiptUrl = receiptUrl;

    html = paymentConfirmedHtml(
      name,
      prop,
      body.amount_collected ?? app.payment_amount_collected ?? app.application_fee,
      body.payment_method ?? app.payment_method_confirmed ?? app.primary_payment_method,
      body.transaction_ref ?? app.payment_transaction_ref,
      message,
      app.phone,
      app_id,
      app.property_name,
      {
        receiptNumber,
        receiptUrl,
        feeBreakdown: Array.isArray(app.fee_breakdown) ? app.fee_breakdown : undefined,
        pendingConsentCount: (coApplicantRows || []).filter((r: Record<string, unknown>) => !r.screening_consent).length,
        hasAdditionalMembers: (coApplicantRows || []).length > 0,
        locale,
      },
    );
  } else if (type === 'move_in_prep') {
    const fin = computeGrossAndBalance(app as Record<string, unknown>);
    subject = es
      ? `Guía de Preparación de Mudanza — ${propShort} (Ref: ${app_id})`
      : `Move-In Preparation Guide — ${propShort} (Ref: ${app_id})`;
    html = moveInPrepHtml(name, prop, message, app_id, {
      rent: app.monthly_rent,
      deposit: app.security_deposit,
      moveInCost: fin.gross || undefined,
      reservationCredit: fin.holdingCredit,
      remainingBalance: fin.net,
      startDate: app.lease_start_date ? formatDate(app.lease_start_date, locale) : undefined,
      locale,
    });
  } else if (type === 'movein_confirmed') {
    const moveDate = app.move_in_date_actual ? formatDate(app.move_in_date_actual, locale) : undefined;
    subject = es
      ? `Fecha de Mudanza Confirmada — ${propShort} (Ref: ${app_id})`
      : `Move-In Date Confirmed — ${propShort} (Ref: ${app_id})`;
    html = moveinEmailHtml(name, prop, moveDate, message, app_id, locale);
    await safeUpdateApp(app_id, { move_in_status: 'confirmed', updated_at: now });
  } else if (type === 'key_handover') {
    const out = handoverConfirmationHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      possessionDate: app.move_in_date_actual ? formatDate(app.move_in_date_actual, locale) : formatDate(now, locale),
      keysIssued: body.keys_issued || message,
      conditionDueDate: body.due_date || new Date(Date.now() + 7 * 86400000).toISOString(),
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { move_in_status: 'completed', updated_at: now });
  } else if (type === 'welcome_home') {
    const out = welcomeHomeHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      portalUrl: portalLink,
      emergencyPhone: body.emergency_phone,
      message,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { welcome_sent_at: now, updated_at: now });
  } else if (type === 'post_move_in_followup') {
    const out = postMoveInFollowUpHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      conditionDueDate: body.due_date,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { post_move_in_followup_sent_at: now, updated_at: now });
  } else if (type === 'condition_report_reminder') {
    const out = conditionReportReminderHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      dueDate: body.due_date ? formatDate(body.due_date, locale) : (es ? 'en 2 días' : 'in 2 days'),
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { condition_reminder_sent_at: now, updated_at: now });
  } else if (type === 'first_rent_reminder') {
    const out = firstRentReminderHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      amount: body.fee_amount ?? app.monthly_rent ?? 0,
      dueDate: body.due_date ? formatDate(body.due_date, locale) : (es ? 'el 1ro del próximo mes' : 'the 1st of next month'),
      prorationNote: body.proration_note || message,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { first_rent_reminder_sent_at: now, updated_at: now });
  } else if (type === 'lease_signing_reminder') {
    subject = es
      ? `Recordatorio: Firma de Contrato Pendiente — ${propShort} (Ref: ${app_id})`
      : `Reminder: Lease Signature Pending — ${propShort} (Ref: ${app_id})`;
    const signingUrl = app.tenant_sign_token
      ? `${getSiteUrl()}/lease-sign.html?token=${encodeURIComponent(app.tenant_sign_token)}`
      : undefined;
    html = leaseSigningReminderHtml(name, prop, portalLink, message, app_id, signingUrl, locale);
  } else if (type === 'missed_deadline') {
    const out = missedDeadlineHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      deadlineLabel: body.deadline_label,
      deadlineDate: body.due_date ? formatDate(body.due_date, locale) : undefined,
      message,
      portalUrl: portalLink,
      locale,
    });
    subject = out.subject;
    html = out.html;
  } else if (type === 'client_withdrawal') {
    const stage = body.withdrawal_stage || (app.holding_fee_paid ? 'holding_stage' : (app.payment_status === 'paid' ? 'paid_pre_review' : 'unpaid'));
    if (stage === 'paid_pre_review') {
      creditNotice = await issueApplicationCreditsIfEligible(app as Record<string, unknown>, 'pre_review_withdrawal');
    }
    const out = clientWithdrawalHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      stage,
      creditNotice,
      message,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { status: 'withdrawn', withdrawal_stage: stage, updated_at: now });
  } else if (type === 'transaction_cancellation') {
    const out = transactionCancellationHtml({
      appId: app_id,
      firstName: name,
      propertyAddress: prop,
      reason: message,
      refundAmount: body.refund_amount,
      refundWindow: body.refund_window,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { status: 'archived', updated_at: now });
  } else if (type === 'duplicate_application') {
    const out = duplicateApplicationHtml({
      appId: app_id,
      originalAppId: body.original_app_id || app_id,
      firstName: name,
      propertyAddress: prop,
      locale,
    });
    subject = out.subject;
    html = out.html;
    await safeUpdateApp(app_id, { status: 'archived', updated_at: now });
  } else if (type === 'lease_expiry_alert') {
    subject = `Unsigned Lease Deadline Expired — ${fullName} (Ref: ${app_id})`;
    html = leaseExpiryAlertHtml(fullName, prop, app.lease_expiry_date ? formatDate(app.lease_expiry_date) : 'Passed', app_id, app.email || '', app.phone || undefined);
    sendToAdmin = true;
  } else if (type === 'admin_review_summary') {
    subject = `Reservation Review Summary — ${fullName} (Ref: ${app_id})`;
    html = adminReviewSummaryHtml(app.first_name || '', app.last_name || '', app.email || '', app.phone || '', prop, app_id, app.holding_fee_amount ?? body.fee_amount, appWithApplicants);
    sendToAdmin = true;
  } else {
    return jsonErr(400, `Unsupported email type: "${type}"`);
  }

  try {
    const failures: string[] = [];
    if (sendToAdmin) {
      for (const adminEmail of ADMIN_EMAILS) {
        const result = await sendEmail({ to: adminEmail, subject, html });
        await logEmail(app_id, app.id, type, adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'send failed'));
        if (!result.ok) failures.push(`${adminEmail}: ${result.error || 'send failed'}`);
      }
    } else {
      const THREAD_PREF_TYPES = new Set([
        'application_incomplete', 'under_review', 'additional_info_required',
        'holding_payment_reminder', 'lease_signing_reminder', 'first_rent_reminder',
        'condition_report_reminder', 'post_move_in', 'missed_deadline', 'lease_expiry_alert',
      ]);
      const result = await sendEmail({
        to: app.email,
        subject,
        html,
        threadKey: app_id,
        preferThread: THREAD_PREF_TYPES.has(type),
      });
      await logEmail(app_id, app.id, type, app.email, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'send failed'));
      if (!result.ok) failures.push(`${app.email}: ${result.error || 'send failed'}`);
    }

    if (sendAdminReview) {
      for (const adminEmail of ADMIN_EMAILS) {
        const result = await sendEmail({ to: adminEmail, subject: adminReviewSubject, html: adminReviewHtml });
        await logEmail(app_id, app.id, 'admin_review_summary', adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'admin review send failed'));
        if (!result.ok) failures.push(`${adminEmail}: ${result.error || 'admin review send failed'}`);
      }
    }

    if (smsDispatchStage) {
      const dispatch = buildSmsDispatchEmail(smsDispatchStage, {
        app: app as Record<string, unknown>,
        siteUrl: getSiteUrl(),
        receiptNumber: smsReceiptNumber,
        receiptUrl: smsReceiptUrl,
      });
      for (const adminEmail of ADMIN_EMAILS) {
        const result = await sendEmail({ to: adminEmail, subject: dispatch.subject, html: dispatch.html });
        await logEmail(app_id, app.id, `admin_sms_${smsDispatchStage}`, adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'SMS dispatch email failed'));
        if (!result.ok) failures.push(`${adminEmail}: ${result.error || 'SMS dispatch email failed'}`);
      }
    }

    if (failures.length) return jsonErr(502, `Email send failed: ${failures.join('; ')}`);

    await logAdminAction(app_id, `send_email_${type}`, actor);

    {
      const stageMap: Record<string, string> = {
        approved: 'approved',
        conditionally_approved: 'approved',
        denied: 'denied',
        waitlisted: 'applied',
        application_incomplete: 'applied',
        holding_fee_request: 'holding_requested',
        holding_fee_reminder: 'holding_requested',
        holding_fee_received: 'holding_paid',
        property_reserved: 'holding_paid',
        lease_sent: 'lease_stage',
        lease_signed: 'lease_stage',
        lease_executed: 'lease_stage',
        move_in_confirmation: 'lease_stage',
      };
      const nextActionMap: Record<string, string> = {
        approved: 'Coordinate next steps / tour or reservation while property remains active',
        conditionally_approved: 'Follow up on conditional approval items',
        denied: 'Follow up with alternate curated homes (2 credits issued for 30 days)',
        holding_fee_request: 'Await reservation payment confirmation',
        holding_fee_received: 'Schedule reserved-home walkthrough & prepare lease packet',
        lease_sent: 'Follow up on e-signature completion',
        lease_executed: 'Coordinate move-in orientation & key handover',
      };
      await syncCustomerLifecycle(supabase, {
        appId: app_id,
        propertyId: app.property_id || null,
        email: app.email || null,
        phone: app.phone || null,
        curationStage: stageMap[type] || undefined,
        appStatus: String(app.status || ''),
        feeStatus: String(app.payment_status || ''),
        holdingStatus: type === 'holding_fee_received' || type === 'property_reserved'
          ? 'verified'
          : (type === 'holding_fee_request' || type === 'holding_fee_reminder' ? 'requested' : undefined),
        holdingAmount: (type === 'holding_fee_received' || type === 'holding_fee_request')
          ? Number(body.fee_amount ?? app.holding_fee_amount ?? 0) || undefined
          : undefined,
        creditBalance: type === 'denied' && creditNotice?.remaining !== undefined
          ? Number(creditNotice.remaining)
          : (type === 'approved' ? 0 : undefined),
        lastEmailType: type,
        nextAction: nextActionMap[type] || `Last email sent: ${type}`,
      });
    }

    if (type === 'approved' || type === 'denied' || type === 'waitlisted') {
      try {
        const landlordInfo = await getLandlordForProperty(supabase, app.property_id);
        if (landlordInfo?.email) {
          const lStatus = type as 'approved' | 'denied' | 'waitlisted';
          const statusSubjectLabel = lStatus === 'denied' ? 'Not Approved' : (lStatus.charAt(0).toUpperCase() + lStatus.slice(1));
          await sendEmail({
            to: landlordInfo.email,
            subject: `Application ${statusSubjectLabel} — ${app.property_address || app_id}`,
            html: landlordAppStatusHtml(landlordInfo.contact_name || '', fullName, app.property_address || '', lStatus, app_id, getAdminUrl('/admin/applications.html')),
          });
        }
      } catch (_) {}
    }

    return jsonOk({
      success: true,
      to: sendToAdmin ? ADMIN_EMAILS.join(', ') : app.email,
      type,
      locale,
      credits: creditNotice || null,
    });
  } catch (e) {
    await logEmail(app_id, app.id, type, sendToAdmin ? 'admin' : app.email, 'failed', 'none', (e as Error).message);
    return jsonErr(500, 'Email send failed: ' + (e as Error).message);
  }
});
