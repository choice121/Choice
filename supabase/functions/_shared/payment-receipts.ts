import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  buildReceiptPDF,
  formatDisplayReceiptNumber,
  type ReceiptKind,
  type ReceiptLineItem,
} from './receipt-render.ts';
import { calculateHouseholdApplicationFee } from './application-rules.ts';
import { generateQrVerifyToken, registerIssuedDocument, sha256Hex } from './doc-kit.ts';

export type ReceiptType = ReceiptKind;

export const ALL_RECEIPT_TYPES: ReceiptType[] = [
  'application_fee',
  'holding_deposit',
  'move_in_balance',
  'security_deposit',
  'monthly_rent',
  'late_fee',
  'refund',
];

const RECEIPT_CODE_MAP: Record<ReceiptType, string> = {
  application_fee: 'APP',
  holding_deposit: 'HOLD',
  move_in_balance: 'MOVE',
  security_deposit: 'DEP',
  monthly_rent: 'RENT',
  late_fee: 'LATE',
  refund: 'REF',
};

const RECEIPT_TITLE_EN: Record<ReceiptType, string> = {
  application_fee: 'Application Screening Fee Receipt',
  holding_deposit: 'Holding Deposit Receipt',
  move_in_balance: 'Move-In Balance Payment Receipt',
  security_deposit: 'Security Deposit Receipt',
  monthly_rent: 'Monthly Rent Payment Receipt',
  late_fee: 'Late Fee Payment Receipt',
  refund: 'Official Refund Disbursement Receipt',
};

const RECEIPT_TITLE_ES: Record<ReceiptType, string> = {
  application_fee: 'Recibo de Tarifa de Solicitud',
  holding_deposit: 'Recibo de Depósito de Reserva',
  move_in_balance: 'Recibo de Saldo de Mudanza',
  security_deposit: 'Recibo de Depósito de Garantía',
  monthly_rent: 'Recibo de Renta Mensual',
  late_fee: 'Recibo de Cargo por Demora',
  refund: 'Comprobante Oficial de Reembolso',
};

export interface IssuedReceipt {
  id: string;
  receipt_number: string;
  storage_path: string;
  amount: number;
  paid_at: string;
  status: string;
  applicant_id?: string | null;
  qr_verify_token?: string | null;
  receipt_type?: ReceiptType;
  notes?: string | null;
}

export async function issuePaymentReceipt(
  supabase: SupabaseClient,
  app: Record<string, unknown>,
  receiptType: 'application_fee' | 'holding_deposit',
  actorId: string | null = null,
  opts?: { applicant?: Record<string, unknown> | null; actorEmail?: string | null },
): Promise<IssuedReceipt> {
  const appId = String(app.app_id || '');
  const isHolding = receiptType === 'holding_deposit';
  const targetApplicant = !isHolding && opts?.applicant ? opts.applicant : null;
  const targetApplicantId = targetApplicant?.id ? String(targetApplicant.id) : null;

  const paid = targetApplicant
    ? targetApplicant.payment_status === 'paid'
    : (isHolding ? app.holding_fee_paid === true : app.payment_status === 'paid');
  if (!appId || !paid) throw new Error('Receipt requires a confirmed payment record.');

  const rawPaidAt = targetApplicant
    ? (targetApplicant.payment_confirmed_at || app.payment_confirmed_at || app.payment_date)
    : (isHolding
        ? app.holding_fee_paid_at || app.payment_confirmed_at || app.payment_date
        : app.payment_confirmed_at || app.payment_date);
  const paidAt = rawPaidAt ? new Date(String(rawPaidAt)).toISOString() : '';
  if (!paidAt) throw new Error('Payment confirmation timestamp is missing.');

  const rawAmount = targetApplicant
    ? (targetApplicant.payment_amount ?? targetApplicant.screening_fee_amount ?? 50)
    : (isHolding
        ? app.holding_fee_amount
        : app.payment_amount_collected ?? app.payment_amount_recorded ?? app.application_fee);
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Payment amount is missing or invalid.');

  let lineItems: ReceiptLineItem[] | undefined;
  let jurisdictionNote: string | null = app.jurisdiction_fee_note ? String(app.jurisdiction_fee_note) : null;
  if (receiptType === 'application_fee') {
    if (targetApplicant) {
      const mName = [targetApplicant.first_name, targetApplicant.last_name].filter(Boolean).join(' ') || 'Applicant';
      const mRole = String(targetApplicant.role || targetApplicant.applicant_type || 'Applicant');
      lineItems = [{
        name: mName,
        role: mRole,
        fee: amount,
        note: 'Applicant screening fee',
      }];
    } else if (Array.isArray(app.fee_breakdown) && app.fee_breakdown.length > 0) {
      lineItems = (app.fee_breakdown as Array<Record<string, unknown>>).map((item) => ({
        name: String(item.name || 'Applicant'),
        role: String(item.role_label || item.applicant_type || 'Applicant'),
        fee: Number(item.fee ?? item.standard_fee ?? 0),
        note: item.note ? String(item.note) : undefined,
      }));
    } else {
      const { data: applicants } = await supabase
        .from('application_applicants')
        .select('applicant_index,is_primary,applicant_type,role,submission_method,first_name,last_name')
        .eq('app_id', appId)
        .order('applicant_index', { ascending: true });
      if (applicants && applicants.length > 0) {
        const feeSummary = calculateHouseholdApplicationFee(applicants, {
          perPersonFee: app.application_fee_per_adult != null ? Number(app.application_fee_per_adult) : 50,
          creditApplied: Boolean(app.credit_applied_id),
          stateCode: String(app.lease_state_code || app.property_state_code || ''),
        });
        lineItems = feeSummary.feeBreakdown.map((item) => ({
          name: item.name,
          role: item.role_label,
          fee: item.fee,
          note: item.note,
        }));
        if (!jurisdictionNote) jurisdictionNote = feeSummary.jurisdictionFeeNote;
      }
    }
  }

  const memberSuffix = targetApplicant ? `-M${Number(targetApplicant.applicant_index ?? 0) + 1}` : '';
  const receiptNumber = `CP-REC-${isHolding ? 'HOLD' : 'APP'}-${appId}${memberSuffix}-${Date.parse(paidAt)}`;

  let existingQuery = supabase.from('payment_receipts')
    .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
    .eq('app_id', appId)
    .eq('receipt_type', receiptType);
  if (targetApplicantId) {
    existingQuery = existingQuery.eq('applicant_id', targetApplicantId);
  } else {
    existingQuery = existingQuery.eq('paid_at', paidAt);
  }
  let { data: receipt, error } = await existingQuery.maybeSingle();
  if (error) throw new Error(`Receipt lookup failed: ${error.message}`);

  if (receipt?.status === 'issued' && receipt.storage_path) return receipt as IssuedReceipt;

  const paymentMethodLabel = targetApplicant
    ? ([targetApplicant.payment_card_brand || 'Card', targetApplicant.payment_card_last4 ? `•••• ${targetApplicant.payment_card_last4}` : ''].filter(Boolean).join(' '))
    : (isHolding
        ? String(app.holding_fee_payment_method || '')
        : String(app.payment_method_confirmed || app.payment_method_recorded || ''));
  const txRefLabel = targetApplicant
    ? String(targetApplicant.payment_transaction_ref || app.payment_transaction_ref || '')
    : (isHolding
        ? String(app.holding_fee_transaction_ref || '')
        : String(app.payment_transaction_ref || app.payment_notes || ''));

  const qrVerifyToken = receipt?.qr_verify_token || generateQrVerifyToken();

  if (!receipt) {
    const baseInsert = {
      app_id: appId,
      applicant_id: targetApplicantId,
      receipt_type: receiptType,
      receipt_number: receiptNumber,
      amount,
      payment_method: paymentMethodLabel,
      transaction_ref: txRefLabel,
      paid_at: paidAt,
      fee_breakdown: lineItems || [],
      status: 'pending',
      created_by: actorId || null,
      issued_by_email: opts?.actorEmail || null,
      qr_verify_token: qrVerifyToken,
      metadata: {
        receipt_display_no: formatDisplayReceiptNumber(receiptNumber, receiptType, appId),
        property_address: app.property_address || null,
      },
    };
    let { data: inserted, error: insertError } = await supabase.from('payment_receipts')
      .insert(baseInsert)
      .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
      .single();
    if (insertError && (insertError.code === '23503' || /created_by/i.test(insertError.message || '')) && baseInsert.created_by) {
      const retryNullActor = await supabase.from('payment_receipts')
        .insert({ ...baseInsert, created_by: null })
        .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
        .single();
      inserted = retryNullActor.data;
      insertError = retryNullActor.error;
    }
    if (insertError) {
      let retryQ = supabase.from('payment_receipts')
        .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
        .eq('app_id', appId)
        .eq('receipt_type', receiptType);
      retryQ = targetApplicantId ? retryQ.eq('applicant_id', targetApplicantId) : retryQ.eq('paid_at', paidAt);
      const { data: existing, error: retryError } = await retryQ.maybeSingle();
      if (retryError || !existing) throw new Error(`Receipt reservation failed: ${insertError.message}`);
      receipt = existing;
    } else {
      receipt = inserted;
    }
  }

  const issuedAt = new Date().toISOString();
  const payerName = targetApplicant
    ? ([targetApplicant.first_name, targetApplicant.last_name].filter(Boolean).join(' ') || 'Applicant')
    : ([app.first_name, app.last_name].filter(Boolean).join(' ') || 'Resident');
  const payMode = String(app.household_payment_mode || 'centralized').toLowerCase();
  const designatedPayerLabel = [
    app.fee_payer_name ? String(app.fee_payer_name).trim() : '',
    app.fee_payer_email ? String(app.fee_payer_email).trim() : '',
  ].filter(Boolean).join(' · ');
  const payModeNote = payMode === 'split'
    ? 'Fee Coordination: Split ($50 per adult)'
    : payMode === 'member_covered'
      ? `Fee Coordination: Covered by designated member${designatedPayerLabel ? ` (${designatedPayerLabel})` : ''}`
      : `Fee Coordination: Combined${designatedPayerLabel ? ` (paid by ${designatedPayerLabel})` : ' (paid by primary applicant)'}`;
  const arrangementNote = receiptType === 'application_fee'
    ? (amount === 0
        ? `Household Application Screening Fee (Waived / Covered by Credit) — ${payModeNote}`
        : `Household Application Screening Fee (per adult applicant, co-applicant, guarantor, or co-signer) — ${payModeNote}`)
    : undefined;

  const receiptLocale: 'en' | 'es' = String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
  const payerEmail = targetApplicant?.email ? String(targetApplicant.email) : (app.email ? String(app.email) : null);
  const bytes = await buildReceiptPDF({
    receiptNumber: String(receipt.receipt_number),
    receiptType,
    tenantName: payerName,
    tenantEmail: payerEmail,
    propertyAddress: String(app.property_address || 'Property address not recorded'),
    applicationId: appId,
    amount,
    paymentMethod: paymentMethodLabel || 'Not recorded',
    transactionReference: txRefLabel || 'Not provided',
    paidAt,
    issuedAt,
    lineItems,
    arrangementNote,
    jurisdictionNote,
    qrVerifyToken,
    locale: receiptLocale,
    monthlyRent: app.monthly_rent != null ? Number(app.monthly_rent) : null,
    securityDeposit: app.security_deposit != null ? Number(app.security_deposit) : null,
    moveInCosts: app.move_in_costs != null ? Number(app.move_in_costs) : null,
    holdingPeriodDays: app.holding_period_days != null ? Number(app.holding_period_days) : null,
    creditApplied: Boolean(app.credit_applied_id),
    siteUrl: 'https://choice-properties-site.pages.dev',
  });
  const storagePath = `${appId}/receipts/${receipt.id}.pdf`;
  const sha256 = await sha256Hex(bytes);
  const { error: uploadError } = await supabase.storage.from('lease-pdfs').upload(storagePath, bytes, {
    contentType: 'application/pdf',
    upsert: true,
  });
  if (uploadError) throw new Error(`Receipt PDF upload failed: ${uploadError.message}`);

  const { data: saved, error: saveError } = await supabase.from('payment_receipts')
    .update({
      storage_path: storagePath,
      size_bytes: bytes.byteLength,
      sha256,
      fee_breakdown: lineItems || [],
      status: 'issued',
      issued_at: issuedAt,
      qr_verify_token: receipt.qr_verify_token || qrVerifyToken,
    })
    .eq('id', receipt.id)
    .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
    .single();
  if (saveError || !saved) throw new Error(`Receipt record update failed: ${saveError?.message || 'No record returned'}`);

  await registerIssuedDocument(supabase, {
    appId,
    applicationId: app.id ? String(app.id) : null,
    leaseId: app.current_lease_id ? String(app.current_lease_id) : null,
    docKind: 'payment_receipt',
    noticeSubtype: receiptType,
    docNumber: formatDisplayReceiptNumber(String(saved.receipt_number), receiptType, appId),
    title: receiptLocale === 'es' ? RECEIPT_TITLE_ES[receiptType] : RECEIPT_TITLE_EN[receiptType],
    locale: receiptLocale,
    storagePath,
    sha256,
    sizeBytes: bytes.byteLength,
    qrVerifyToken: saved.qr_verify_token || qrVerifyToken,
    summary: {
      receipt_id: saved.id,
      receipt_number: saved.receipt_number,
      receipt_type: receiptType,
      amount,
      payment_method: paymentMethodLabel || null,
      transaction_ref: txRefLabel || null,
      paid_at: paidAt,
      property_address: app.property_address || null,
    },
    issuedAt,
    issuedBy: opts?.actorEmail || actorId || null,
  });

  return { ...(saved as IssuedReceipt), receipt_type: receiptType };
}

export async function issueManualPaymentReceipt(
  supabase: SupabaseClient,
  app: Record<string, unknown>,
  params: {
    receiptType: ReceiptType;
    amount: number;
    paymentMethod: string;
    applicantId?: string | null;
    payerNameOverride?: string | null;
    payerEmailOverride?: string | null;
    transactionRef?: string | null;
    paidAt?: string | null;
    notes?: string | null;
    actorId?: string | null;
    actorEmail?: string | null;
    lineItems?: ReceiptLineItem[];
  },
): Promise<{ receipt: IssuedReceipt; docNumber: string; sha256: string }> {
  const appId = String(app.app_id || '');
  if (!appId) throw new Error('Application app_id is required.');
  if (!ALL_RECEIPT_TYPES.includes(params.receiptType)) {
    throw new Error(`Unsupported receipt type: ${params.receiptType}`);
  }
  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('Payment amount must be $0.00 or greater.');
  }

  const paidAt = params.paidAt ? new Date(params.paidAt).toISOString() : new Date().toISOString();
  const issuedAt = new Date().toISOString();
  const code = RECEIPT_CODE_MAP[params.receiptType] || 'PAY';
  const uniqueSuffix = `${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
  const receiptNumber = `CP-REC-${code}-${appId}-${uniqueSuffix}`;
  const qrVerifyToken = generateQrVerifyToken();
  const receiptLocale: 'en' | 'es' = String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
  const payerName = (params.payerNameOverride || '').trim() || [app.first_name, app.last_name].filter(Boolean).join(' ') || 'Resident';
  const payerEmail = (params.payerEmailOverride || '').trim() || (app.email ? String(app.email) : null);
  const paymentMethodLabel = (params.paymentMethod || '').trim() || 'Recorded Payment';
  const txRefLabel = (params.transactionRef || '').trim() || `LEDGER-${code}`;
  const cleanNotes = (params.notes || '').trim() || null;

  const baseInsert = {
    app_id: appId,
    applicant_id: params.applicantId || null,
    receipt_type: params.receiptType,
    receipt_number: receiptNumber,
    amount,
    payment_method: paymentMethodLabel,
    transaction_ref: txRefLabel,
    paid_at: paidAt,
    fee_breakdown: params.lineItems || [],
    notes: cleanNotes,
    issued_by_email: params.actorEmail || null,
    qr_verify_token: qrVerifyToken,
    metadata: {
      receipt_display_no: formatDisplayReceiptNumber(receiptNumber, params.receiptType, appId),
      property_address: app.property_address || null,
      manual_ledger_entry: true,
    },
    status: 'pending',
    created_by: params.actorId || null,
  };

  let { data: inserted, error: insertError } = await supabase
    .from('payment_receipts')
    .insert(baseInsert)
    .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
    .single();
  if (insertError && (insertError.code === '23503' || /created_by/i.test(insertError.message || '')) && baseInsert.created_by) {
    const retry = await supabase
      .from('payment_receipts')
      .insert({ ...baseInsert, created_by: null })
      .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token')
      .single();
    inserted = retry.data;
    insertError = retry.error;
  }
  if (insertError || !inserted) {
    throw new Error(`Could not reserve receipt row: ${insertError?.message || 'Insert failed'}`);
  }

  const bytes = await buildReceiptPDF({
    receiptNumber,
    receiptType: params.receiptType,
    tenantName: payerName,
    tenantEmail: payerEmail,
    propertyAddress: String(app.property_address || 'Property address not recorded'),
    applicationId: appId,
    amount,
    paymentMethod: paymentMethodLabel,
    transactionReference: txRefLabel,
    paidAt,
    issuedAt,
    lineItems: params.lineItems,
    notes: cleanNotes,
    qrVerifyToken,
    locale: receiptLocale,
    monthlyRent: app.monthly_rent != null ? Number(app.monthly_rent) : null,
    securityDeposit: app.security_deposit != null ? Number(app.security_deposit) : null,
    moveInCosts: app.move_in_costs != null ? Number(app.move_in_costs) : null,
    holdingPeriodDays: app.holding_period_days != null ? Number(app.holding_period_days) : null,
    creditApplied: Boolean(app.credit_applied_id),
    siteUrl: 'https://choice-properties-site.pages.dev',
  });

  const storagePath = `${appId}/receipts/${inserted.id}.pdf`;
  const sha256 = await sha256Hex(bytes);
  const { error: uploadErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, bytes, {
    contentType: 'application/pdf',
    upsert: true,
  });
  if (uploadErr) {
    await supabase.from('payment_receipts').delete().eq('id', inserted.id);
    throw new Error(`Receipt PDF upload failed: ${uploadErr.message}`);
  }

  const { data: saved, error: saveErr } = await supabase
    .from('payment_receipts')
    .update({
      storage_path: storagePath,
      size_bytes: bytes.byteLength,
      sha256,
      status: 'issued',
      issued_at: issuedAt,
    })
    .eq('id', inserted.id)
    .select('id,receipt_number,storage_path,amount,paid_at,status,applicant_id,qr_verify_token,notes')
    .single();
  if (saveErr || !saved) throw new Error(`Receipt update failed: ${saveErr?.message || 'No row returned'}`);

  const docNumber = formatDisplayReceiptNumber(receiptNumber, params.receiptType, appId);
  await registerIssuedDocument(supabase, {
    appId,
    applicationId: app.id ? String(app.id) : null,
    leaseId: app.current_lease_id ? String(app.current_lease_id) : null,
    docKind: 'payment_receipt',
    noticeSubtype: params.receiptType,
    docNumber,
    title: receiptLocale === 'es' ? RECEIPT_TITLE_ES[params.receiptType] : RECEIPT_TITLE_EN[params.receiptType],
    locale: receiptLocale,
    storagePath,
    sha256,
    sizeBytes: bytes.byteLength,
    qrVerifyToken,
    summary: {
      receipt_id: saved.id,
      receipt_number: saved.receipt_number,
      receipt_type: params.receiptType,
      amount,
      payment_method: paymentMethodLabel,
      transaction_ref: txRefLabel,
      paid_at: paidAt,
      notes: cleanNotes,
      property_address: app.property_address || null,
    },
    issuedAt,
    issuedBy: params.actorEmail || params.actorId || null,
  });

  return {
    receipt: { ...(saved as IssuedReceipt), receipt_type: params.receiptType },
    docNumber,
    sha256,
  };
}

function uint8ToB64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function mintReceiptAccessToken(
  appId: string,
  applicantId: string | null = null,
  ttlSeconds = 90 * 24 * 3600,
): Promise<string | null> {
  const serviceKey = typeof Deno !== 'undefined' && Deno.env ? (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '') : '';
  if (!serviceKey || !appId) return null;
  try {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload = {
      app_id: String(appId),
      ...(applicantId ? { applicant_id: String(applicantId) } : {}),
      exp,
    };
    const payloadB64 = uint8ToB64Url(new TextEncoder().encode(JSON.stringify(payload)));
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(serviceKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
    return `${payloadB64}.${uint8ToB64Url(new Uint8Array(mac))}`;
  } catch {
    return null;
  }
}