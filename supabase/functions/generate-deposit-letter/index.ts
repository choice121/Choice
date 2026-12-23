import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import {
  buildDocNumber,
  buildInstitutionalDocEmailHtml,
  fmtDate,
  fmtMoney,
  generateQrVerifyToken,
  registerIssuedDocument,
} from '../_shared/doc-kit.ts';
import { buildDepositLetterPDF, type DepositDeductionLine } from '../_shared/deposit-letter-render.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required', req);

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return jsonErr(401, 'Unauthorized', req);
  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError || !user) return jsonErr(401, 'Unauthorized', req);

  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  if (!role) return jsonErr(403, 'Administrator access required', req);

  let body: {
    app_id?: string;
    deductions?: Array<{
      category?: string;
      description?: string;
      amount?: number;
      sort_order?: number;
      inspection_id?: string | null;
      supporting_photo_paths?: string[];
      receipt_paths?: string[];
    }>;
    interest_accrued?: number;
    admin_notes?: string | null;
    dry_run?: boolean;
    send_email?: boolean;
  };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body', req); }

  const rawAppRef = String(body.app_id || '').trim();
  if (!rawAppRef) return jsonErr(400, 'app_id is required', req);

  let appQuery = supabase.from('applications').select('*');
  appQuery = UUID_RE.test(rawAppRef) ? appQuery.eq('id', rawAppRef) : appQuery.eq('app_id', rawAppRef);
  const { data: app, error: appErr } = await appQuery.maybeSingle();
  if (appErr || !app) return jsonErr(404, 'Application not found', req);

  const stateCode = String(app.lease_state_code || app.property_state_code || '').trim().toUpperCase() || 'MI';
  const { data: law } = await supabase
    .from('state_lease_law')
    .select('state_code, state_name, security_deposit_return_days, security_deposit_interest_required, statute_security_deposit')
    .eq('state_code', stateCode)
    .maybeSingle();

  const returnDays = Number(law?.security_deposit_return_days ?? 30);
  const moveOutDate = String(app.move_out_date_actual || app.lease_end_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const returnDeadline = addDaysIso(moveOutDate, returnDays);
  const todayIso = new Date().toISOString().slice(0, 10);
  const lateGenerated = todayIso > returnDeadline;

  const totalDepositHeld = Math.round(
    (Number(app.security_deposit || 0) + Number(app.pet_deposit || 0) + Number(app.key_deposit || 0)) * 100,
  ) / 100;

  const cleanDeds: DepositDeductionLine[] = Array.isArray(body.deductions)
    ? body.deductions.map((d, idx) => ({
        category: String(d.category || 'other'),
        description: String(d.description || '').trim() || 'Itemized charge',
        amount: Math.max(0, Math.round((Number(d.amount) || 0) * 100) / 100),
        sort_order: typeof d.sort_order === 'number' ? d.sort_order : idx,
      }))
    : [];

  const amountWithheld = Math.round(cleanDeds.reduce((sum, d) => sum + d.amount, 0) * 100) / 100;
  const interestAccrued = Math.max(0, Math.round((Number(body.interest_accrued) || 0) * 100) / 100);
  const refundOwed = Math.max(0, Math.round((totalDepositHeld + interestAccrued - amountWithheld) * 100) / 100);

  const totals = {
    total_deposit_held: totalDepositHeld,
    amount_withheld: amountWithheld,
    interest_accrued: interestAccrued,
    refund_owed_to_tenant: refundOwed,
  };

  if (body.dry_run) {
    return jsonOk({
      success: true,
      dry_run: true,
      state_code: stateCode,
      state_return_days: returnDays,
      state_return_deadline: returnDeadline,
      late_generated: lateGenerated,
      totals,
    }, req);
  }

  try {
    const { data: existingAcc } = await supabase
      .from('lease_deposit_accountings')
      .select('id, qr_verify_token')
      .eq('app_id', app.id)
      .maybeSingle();

    const qrVerifyToken = existingAcc?.qr_verify_token || generateQrVerifyToken();
    const docNumber = buildDocNumber('DEP', app.app_id);
    const locale: 'en' | 'es' = String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';

    const rendered = await buildDepositLetterPDF({
      docNumber,
      app: app as Record<string, unknown>,
      stateCode,
      stateName: law?.state_name || null,
      statuteRef: law?.statute_security_deposit || null,
      returnDays,
      moveOutDate,
      returnDeadline,
      lateGenerated,
      totalDepositHeld,
      interestAccrued,
      amountWithheld,
      refundOwedToTenant: refundOwed,
      deductions: cleanDeds,
      adminNotes: body.admin_notes || null,
      qrVerifyToken,
      locale,
    });

    const storagePath = `${app.app_id}/deposit-accounting/${Date.now()}.pdf`;
    const { error: upErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, rendered.bytes, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upErr) throw new Error('PDF upload failed: ' + upErr.message);

    const nowIso = new Date().toISOString();
    const accountingPayload = {
      app_id: app.id,
      lease_id: app.current_lease_id || null,
      total_deposit_held: totalDepositHeld,
      amount_withheld: amountWithheld,
      refund_owed_to_tenant: refundOwed,
      interest_accrued: interestAccrued,
      state_code_snapshot: stateCode,
      state_return_days_snapshot: returnDays,
      move_out_date_snapshot: moveOutDate,
      state_return_deadline: returnDeadline,
      late_generated: lateGenerated,
      letter_pdf_path: storagePath,
      letter_pdf_sha256: rendered.sha256,
      letter_pdf_bytes: rendered.bytes.byteLength,
      generated_at: nowIso,
      generated_by: user.id,
      admin_notes: body.admin_notes || null,
      qr_verify_token: qrVerifyToken,
    };

    let accountingId: string;
    if (existingAcc?.id) {
      const { error: updErr } = await supabase
        .from('lease_deposit_accountings')
        .update(accountingPayload)
        .eq('id', existingAcc.id);
      if (updErr) throw new Error('Accounting update failed: ' + updErr.message);
      accountingId = existingAcc.id;
    } else {
      const { data: insAcc, error: insErr } = await supabase
        .from('lease_deposit_accountings')
        .insert(accountingPayload)
        .select('id')
        .single();
      if (insErr || !insAcc) throw new Error('Accounting insert failed: ' + (insErr?.message || 'unknown'));
      accountingId = insAcc.id;
    }

    // Replace deductions cleanly
    await supabase.from('lease_deposit_deductions').delete().eq('accounting_id', accountingId);
    if (cleanDeds.length > 0) {
      const dedRows = cleanDeds.map((d, idx) => ({
        accounting_id: accountingId,
        app_id: app.id,
        category: d.category,
        description: d.description,
        amount: d.amount,
        sort_order: d.sort_order ?? idx,
        supporting_photo_paths: body.deductions?.[idx]?.supporting_photo_paths || [],
        receipt_paths: body.deductions?.[idx]?.receipt_paths || [],
      }));
      const { error: dedErr } = await supabase.from('lease_deposit_deductions').insert(dedRows);
      if (dedErr) throw new Error('Deductions save failed: ' + dedErr.message);
    }

    // Reserve & patch lease_pdf_versions (best-effort)
    let versionNumber: number | null = null;
    try {
      const { data: pv } = await supabase.rpc('record_lease_pdf_version', {
        p_app_id: app.app_id,
        p_event: 'deposit_accounting',
        p_storage_path: '',
        p_template_version_id: null,
        p_amendment_id: null,
        p_created_by: user.email || user.id,
      });
      versionNumber = (pv as { version_number?: number })?.version_number || null;
      if (versionNumber != null) {
        await supabase.from('lease_pdf_versions')
          .update({
            storage_path: storagePath,
            size_bytes: rendered.bytes.byteLength,
            sha256: rendered.sha256,
            qr_verify_token: qrVerifyToken,
            lease_id: app.current_lease_id || null,
          })
          .eq('app_id', app.app_id)
          .eq('version_number', versionNumber);
      }
    } catch (_) {}

    await registerIssuedDocument(supabase, {
      appId: app.app_id,
      applicationId: app.id,
      leaseId: app.current_lease_id || null,
      docKind: 'deposit_accounting',
      docNumber,
      title: locale === 'es' ? 'Liquidación Oficial de Depósito de Garantía' : 'Security Deposit Itemization & Settlement Letter',
      locale,
      storagePath,
      sha256: rendered.sha256,
      sizeBytes: rendered.bytes.byteLength,
      qrVerifyToken,
      summary: {
        accounting_id: accountingId,
        state_code: stateCode,
        return_deadline: returnDeadline,
        late_generated: lateGenerated,
        ...totals,
      },
      issuedAt: nowIso,
      issuedBy: user.email || user.id,
      supersedePriorSameKind: true,
    });

    if (body.send_email && app.email) {
      const verifyUrl = `${getSiteUrl()}/verify-lease.html?t=${encodeURIComponent(qrVerifyToken)}`;
      const html = buildInstitutionalDocEmailHtml({
        recipientName: String(app.first_name || 'Resident'),
        docTitle: locale === 'es' ? 'Liquidación de Depósito de Garantía' : 'Security Deposit Settlement Letter',
        docNumber,
        propertyAddress: app.property_address || null,
        appId: app.app_id,
        summaryText: locale === 'es'
          ? `Hemos emitido su estado final de liquidación del depósito de garantía (${fmtMoney(refundOwed)} de reembolso neto; fecha límite estatutaria ${fmtDate(returnDeadline, 'es')}).`
          : `Your itemized Security Deposit Settlement Letter has been finalized (Net Refund: ${fmtMoney(refundOwed)}; statutory return deadline ${fmtDate(returnDeadline, 'en')}).`,
        portalUrl: getDirectTenantPortalUrl(app.app_id),
        verifyUrl,
        locale,
      });
      const mailRes = await sendEmail({
        to: String(app.email),
        subject: `Security Deposit Settlement Statement — Choice Properties (${app.app_id})`,
        html,
      });
      if (mailRes.ok) {
        await supabase.from('lease_deposit_accountings').update({
          sent_at: new Date().toISOString(),
          sent_to_email: app.email,
        }).eq('id', accountingId);
      }
    }

    await supabase.from('admin_actions').insert({
      action: 'generate_deposit_letter',
      target_type: 'application',
      target_id: app.app_id,
      metadata: {
        accounting_id: accountingId,
        state_code: stateCode,
        late_generated: lateGenerated,
        ...totals,
        actor: user.email,
      },
    });

    return jsonOk({
      success: true,
      accounting_id: accountingId,
      letter_pdf_path: storagePath,
      letter_pdf_sha256: rendered.sha256,
      letter_pdf_bytes: rendered.bytes.byteLength,
      page_count: rendered.pageCount,
      qr_verify_token: qrVerifyToken,
      late_generated: lateGenerated,
      state_code: stateCode,
      state_return_days: returnDays,
      state_return_deadline: returnDeadline,
      totals,
    }, req);
  } catch (err) {
    return jsonErr(500, (err as Error).message || 'Failed to generate deposit letter', req);
  }
});
