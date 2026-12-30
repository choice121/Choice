import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import { buildInstitutionalDocEmailHtml } from '../_shared/doc-kit.ts';
import {
  ALL_RECEIPT_TYPES,
  issueManualPaymentReceipt,
  issuePaymentReceipt,
  mintReceiptAccessToken,
  type ReceiptType,
} from '../_shared/payment-receipts.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const RECEIPT_LABEL_EN: Record<ReceiptType, string> = {
  application_fee: 'Application Screening Fee Receipt',
  holding_deposit: 'Holding Deposit Receipt',
  move_in_balance: 'Move-In Settlement Payment Receipt',
  security_deposit: 'Security Deposit Receipt',
  monthly_rent: 'Monthly Rent Receipt',
  late_fee: 'Late Fee Payment Receipt',
  pet_fee: 'Pet Fee Payment Receipt',
  refund: 'Official Refund Receipt',
};

const RECEIPT_LABEL_ES: Record<ReceiptType, string> = {
  application_fee: 'Recibo de Tarifa de Solicitud',
  holding_deposit: 'Recibo de Depósito de Reserva',
  move_in_balance: 'Recibo de Saldo de Mudanza',
  security_deposit: 'Recibo de Depósito de Garantía',
  monthly_rent: 'Recibo de Renta Mensual',
  late_fee: 'Recibo de Cargo por Demora',
  pet_fee: 'Recibo de Tarifa de Mascota',
  refund: 'Comprobante Oficial de Reembolso',
};

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required', req);

  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return jsonErr(401, 'Unauthorized', req);
  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError || !user) return jsonErr(401, 'Unauthorized', req);
  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  if (!role) return jsonErr(403, 'Administrator access required', req);

  let body: {
    app_id?: string;
    applicant_id?: string | null;
    receipt_type?: ReceiptType;
    amount?: number;
    payment_method?: string;
    transaction_ref?: string;
    paid_at?: string;
    notes?: string;
    send_email?: boolean;
    manual_entry?: boolean;
  };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body', req); }

  if (body.payment_method && body.payment_method.trim().toLowerCase() === 'zelle') {
    return jsonErr(400, 'Zelle is not a supported payment method. Please select Cash App, Venmo, PayPal, Apple Pay, Chime, ACH, Card, or Money Order.', req);
  }

  const rType = body.receipt_type;
  if (!body.app_id || !rType || !ALL_RECEIPT_TYPES.includes(rType)) {
    return jsonErr(400, 'Valid app_id and receipt_type are required', req);
  }

  const { data: app, error: appError } = await supabase.from('applications')
    .select('*').eq('app_id', body.app_id).maybeSingle();
  if (appError || !app) return jsonErr(404, 'Application not found', req);

  let targetApplicant: Record<string, unknown> | null = null;
  if (body.applicant_id) {
    const { data: member } = await supabase
      .from('application_applicants')
      .select('id, first_name, last_name, email, screening_fee_amount, payment_status')
      .eq('id', body.applicant_id)
      .eq('application_id', app.id)
      .maybeSingle();
    if (!member) return jsonErr(404, 'Selected household member not found on this application', req);
    targetApplicant = member as Record<string, unknown>;
  }

  try {
    const isAutoBaseType = (rType === 'application_fee' || rType === 'holding_deposit')
      && !body.manual_entry
      && body.amount == null
      && !body.payment_method
      && !body.transaction_ref
      && !body.notes;

    let receipt;
    let docNumber: string | null = null;
    if (isAutoBaseType) {
      receipt = await issuePaymentReceipt(supabase, app as Record<string, unknown>, rType, user.id, {
        actorEmail: user.email || null,
        applicantId: targetApplicant ? String(targetApplicant.id) : null,
      });
    } else {
      const manualAmount = body.amount != null
        ? Number(body.amount)
        : (rType === 'holding_deposit'
            ? Number(app.holding_fee_amount || 0)
            : rType === 'application_fee'
              ? Number(targetApplicant?.screening_fee_amount || app.payment_amount_collected || app.application_fee || 50)
              : rType === 'security_deposit'
                ? Number(app.security_deposit || app.monthly_rent || 0)
                : rType === 'monthly_rent'
                  ? Number(app.monthly_rent || 0)
                  : 0);
      if (!Number.isFinite(manualAmount) || manualAmount <= 0) {
        return jsonErr(400, 'A valid payment amount greater than $0.00 is required', req);
      }
      const targetName = targetApplicant
        ? [targetApplicant.first_name, targetApplicant.last_name].filter(Boolean).join(' ').trim() || null
        : null;
      const targetEmail = targetApplicant?.email ? String(targetApplicant.email) : null;
      const res = await issueManualPaymentReceipt(supabase, app as Record<string, unknown>, {
        receiptType: rType,
        amount: manualAmount,
        paymentMethod: body.payment_method || String(app.payment_method_confirmed || app.holding_fee_payment_method || 'Recorded Payment'),
        applicantId: targetApplicant ? String(targetApplicant.id) : null,
        payerNameOverride: targetName,
        payerEmailOverride: targetEmail,
        transactionRef: body.transaction_ref || null,
        paidAt: body.paid_at || null,
        notes: body.notes || null,
        actorId: user.id,
        actorEmail: user.email || null,
      });
      receipt = res.receipt;
      docNumber = res.docNumber;
    }

    let signedUrl: string | null = null;
    if (receipt?.storage_path) {
      const { data: signed } = await supabase.storage.from('lease-pdfs').createSignedUrl(receipt.storage_path, 900);
      signedUrl = signed?.signedUrl || null;
    }

    let emailSent = false;
    const recipientEmail = (targetApplicant?.email ? String(targetApplicant.email).trim() : '') || String(app.email || '').trim();
    const recipientFirstName = (targetApplicant?.first_name ? String(targetApplicant.first_name).trim() : '') || String(app.first_name || 'Resident');
    if (body.send_email && recipientEmail) {
      const locale: 'en' | 'es' = String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
      const rAccess = await mintReceiptAccessToken(String(app.app_id));
      const directReceiptUrl = `${getSiteUrl()}/receipt.html?app_id=${encodeURIComponent(String(app.app_id))}&receipt_id=${encodeURIComponent(receipt.id)}${rAccess ? `&rt=${encodeURIComponent(rAccess)}` : ''}`;
      const verifyUrl = receipt.qr_verify_token ? `${getSiteUrl()}/verify-lease.html?t=${encodeURIComponent(receipt.qr_verify_token)}` : null;
      const docTitle = locale === 'es' ? RECEIPT_LABEL_ES[rType] : RECEIPT_LABEL_EN[rType];
      const amountFormatted = '$' + Number(receipt.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const summaryText = locale === 'es'
        ? `Su comprobante oficial (${docTitle}) por ${amountFormatted} ha sido emitido y registrado en su historial financiero de Choice Properties.`
        : `Your official ${docTitle} for ${amountFormatted} has been issued and recorded on your Choice Properties financial ledger.`;
      const html = buildInstitutionalDocEmailHtml({
        recipientName: recipientFirstName,
        docTitle,
        docNumber: docNumber || receipt.receipt_number,
        propertyAddress: app.property_address || null,
        appId: app.app_id,
        summaryText,
        portalUrl: directReceiptUrl || getDirectTenantPortalUrl(app.app_id),
        verifyUrl,
        locale,
      });
      const mailRes = await sendEmail({
        to: recipientEmail,
        subject: `${docTitle} — Choice Properties (${app.app_id})`,
        html,
      });
      emailSent = mailRes.ok;
      try {
        await supabase.from('email_logs').insert({
          app_id: app.app_id,
          type: `receipt_${rType}`,
          recipient: recipientEmail,
          status: mailRes.ok ? 'sent' : 'failed',
          provider: mailRes.provider,
          error_msg: mailRes.ok ? null : (mailRes.error || 'failed'),
        });
      } catch (_) {}
    }

    await supabase.from('admin_actions').insert({
      action: 'issue_payment_receipt',
      target_type: 'application',
      target_id: body.app_id,
      metadata: {
        app_id: body.app_id,
        receipt_id: receipt.id,
        receipt_number: receipt.receipt_number,
        receipt_type: rType,
        amount: receipt.amount,
        actor: user.email,
        email_sent: emailSent,
      },
    });
    return jsonOk({ receipt, signed_url: signedUrl, email_sent: emailSent }, req);
  } catch (error) {
    return jsonErr(500, (error as Error).message || 'Could not issue receipt', req);
  }
});