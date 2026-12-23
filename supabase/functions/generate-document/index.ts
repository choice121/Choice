import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import {
  buildDocNumber,
  buildInstitutionalDocEmailHtml,
  generateQrVerifyToken,
  registerIssuedDocument,
} from '../_shared/doc-kit.ts';
import { buildHoldingAgreementPDF } from '../_shared/holding-agreement-render.ts';
import { buildApprovalLetterPDF } from '../_shared/approval-letter-render.ts';
import { buildMoveInStatementPDF } from '../_shared/move-in-statement-render.ts';
import { buildWelcomePacketPDF } from '../_shared/welcome-packet-render.ts';
import { buildAdverseOrCreditPDF } from '../_shared/adverse-credit-render.ts';
import { buildFormalNoticePDF, type NoticeKind } from '../_shared/notice-render.ts';
import { buildLandlordDocPDF } from '../_shared/landlord-doc-render.ts';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  SERVICE_KEY,
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DOC_KINDS = new Set([
  'holding_agreement',
  'approval_letter',
  'conditional_approval',
  'move_in_statement',
  'welcome_packet',
  'adverse_action_notice',
  'application_credit_cert',
  'renewal_offer',
  'late_rent_notice',
  'pay_or_quit',
  'notice_of_entry',
  'lease_amendment_summary',
  'landlord_authorization',
  'landlord_statement',
]);

const CODE_PREFIX: Record<string, string> = {
  holding_agreement: 'HLDAGR',
  approval_letter: 'APPR',
  conditional_approval: 'CAPPR',
  move_in_statement: 'MOVSTM',
  welcome_packet: 'WLCM',
  adverse_action_notice: 'ADV',
  application_credit_cert: 'CRD',
  renewal_offer: 'REN',
  late_rent_notice: 'LATE',
  pay_or_quit: 'CURE',
  notice_of_entry: 'ENTRY',
  lease_amendment_summary: 'AMEND',
  landlord_authorization: 'LLAUTH',
  landlord_statement: 'LLSTMT',
};

const DOC_TITLES: Record<string, { en: string; es: string }> = {
  holding_agreement: { en: 'Holding Deposit Agreement', es: 'Acuerdo de Depósito de Reserva' },
  approval_letter: { en: 'Official Approval Letter', es: 'Carta Oficial de Aprobación' },
  conditional_approval: { en: 'Conditional Approval Letter', es: 'Carta de Aprobación Condicional' },
  move_in_statement: { en: 'Move-In Settlement Statement', es: 'Estado de Liquidación de Mudanza' },
  welcome_packet: { en: 'Resident Welcome Home Packet', es: 'Paquete de Bienvenida al Hogar' },
  adverse_action_notice: { en: 'Official Adverse Action Notice (FCRA)', es: 'Aviso Oficial de Acción Adversa (FCRA)' },
  application_credit_cert: { en: 'Application Credit Certificate (30-Day / 2 Credits)', es: 'Certificado de Créditos de Solicitud' },
  renewal_offer: { en: 'Lease Renewal Offer Notice', es: 'Oferta de Renovación de Contrato' },
  late_rent_notice: { en: 'Official Late Rent Notice', es: 'Aviso Oficial de Renta Vencida' },
  pay_or_quit: { en: 'Statutory Notice to Pay or Vacate', es: 'Aviso Estatutario de Pago o Desalojo' },
  notice_of_entry: { en: 'Official Notice of Property Entry', es: 'Aviso Oficial de Ingreso a la Propiedad' },
  lease_amendment_summary: { en: 'Executed Lease Amendment Summary', es: 'Resumen de Enmienda al Contrato' },
  landlord_authorization: { en: 'Landlord Leasing Authorization Agreement', es: 'Acuerdo de Autorización de Propietario' },
  landlord_statement: { en: 'Monthly Owner Financial Statement', es: 'Estado Financiero Mensual del Propietario' },
};

function base64UrlToUint8Array(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyPortalToken(rawToken: string): Promise<{ app_id: string; exp: number } | null> {
  if (!rawToken || !SERVICE_KEY) return null;
  const parts = rawToken.trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(SERVICE_KEY),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
    const expected = uint8ArrayToBase64Url(new Uint8Array(mac));
    if (!constantTimeEq(sigB64, expected)) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64)));
    if (!payload?.app_id || !payload?.exp) return null;
    if (Math.floor(Date.now() / 1000) > Number(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required', req);

  const bearerToken = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body', req); }

  const action = String(body.action || 'issue').toLowerCase();

  // ── ACTION: DOWNLOAD SIGNED URL FOR AN ISSUED DOCUMENT ───────────────
  if (action === 'download') {
    const docId = String(body.document_id || '').trim();
    if (!docId || !UUID_RE.test(docId)) return jsonErr(400, 'Valid document_id is required', req);

    const { data: doc, error: docErr } = await supabase
      .from('issued_documents')
      .select('*')
      .eq('id', docId)
      .maybeSingle();
    if (docErr || !doc) return jsonErr(404, 'Document not found', req);

    let authorized = false;
    if (bearerToken) {
      const { data: { user }, error: authError } = await supabase.auth.getUser(bearerToken);
      if (!authError && user) {
        const { data: adminRole } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
        if (adminRole) {
          authorized = true;
        } else {
          // Check landlord ownership
          if (doc.landlord_id) {
            const { data: ll } = await supabase.from('landlords').select('id').eq('id', doc.landlord_id).eq('user_id', user.id).maybeSingle();
            if (ll) authorized = true;
          }
          // Check tenant or landlord via application
          if (!authorized && doc.app_id) {
            const { data: app } = await supabase.from('applications').select('app_id, applicant_user_id, email, co_applicant_email, property_id').eq('app_id', doc.app_id).maybeSingle();
            if (app) {
              if (app.property_id) {
                const { data: prop } = await supabase.from('properties').select('landlord_id').eq('id', app.property_id).maybeSingle();
                if (prop?.landlord_id) {
                  const { data: ll } = await supabase.from('landlords').select('id').eq('id', prop.landlord_id).eq('user_id', user.id).maybeSingle();
                  if (ll) authorized = true;
                }
              }
              if (!authorized && !['landlord_authorization', 'landlord_statement'].includes(doc.doc_kind)) {
                const uEmail = (user.email || '').toLowerCase();
                const [{ data: coApps }, { data: members }] = await Promise.all([
                  supabase.from('co_applicants').select('email').eq('app_id', app.app_id),
                  supabase.from('application_applicants').select('email').eq('app_id', app.app_id),
                ]);
                const emails = [
                  String(app.email || '').toLowerCase(),
                  String(app.co_applicant_email || '').toLowerCase(),
                  ...(coApps || []).map((c: { email?: string }) => String(c.email || '').toLowerCase()),
                  ...(members || []).map((m: { email?: string }) => String(m.email || '').toLowerCase()),
                ].filter(Boolean);
                if (app.applicant_user_id === user.id || (uEmail !== '' && emails.includes(uEmail))) {
                  authorized = true;
                }
              }
            }
          }
        }
      }
    }

    if (!authorized && body.portal_doc_token && doc.app_id && !['landlord_authorization', 'landlord_statement'].includes(doc.doc_kind)) {
      const verified = await verifyPortalToken(String(body.portal_doc_token));
      if (verified && verified.app_id.toUpperCase() === String(doc.app_id).toUpperCase()) {
        authorized = true;
      }
    }

    if (!authorized) {
      return jsonErr(401, 'Unauthorized to download this document', req);
    }

    const { data: signed, error: signErr } = await supabase.storage
      .from(doc.storage_bucket || 'lease-pdfs')
      .createSignedUrl(doc.storage_path, 900);
    if (signErr || !signed?.signedUrl) return jsonErr(500, 'Could not generate download link', req);

    return jsonOk({ success: true, document: doc, signed_url: signed.signedUrl }, req);
  }

  // ── ACTION: ISSUE NEW INSTITUTIONAL PDF DOCUMENT ────────────────────
  if (!bearerToken) return jsonErr(401, 'Unauthorized', req);
  const { data: { user }, error: authError } = await supabase.auth.getUser(bearerToken);
  if (authError || !user) return jsonErr(401, 'Unauthorized', req);

  const { data: adminRole } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  const isAdmin = Boolean(adminRole);

  const docKind = String(body.doc_kind || '').trim();
  if (!DOC_KINDS.has(docKind)) {
    return jsonErr(400, `Invalid or unsupported doc_kind: ${docKind}`, req);
  }

  const isLandlordDoc = docKind === 'landlord_authorization' || docKind === 'landlord_statement';
  if (!isAdmin && !isLandlordDoc) {
    return jsonErr(403, 'Administrator access required to issue this document', req);
  }

  try {
    const qrVerifyToken = generateQrVerifyToken();
    const nowIso = new Date().toISOString();

    if (isLandlordDoc) {
      const rawLlId = String(body.landlord_id || '').trim();
      let llQuery = supabase.from('landlords').select('*');
      if (rawLlId) llQuery = llQuery.eq('id', rawLlId);
      else llQuery = llQuery.eq('user_id', user.id);

      const { data: landlord, error: llErr } = await llQuery.maybeSingle();
      if (llErr || !landlord) return jsonErr(404, 'Landlord profile not found', req);
      if (!isAdmin && landlord.user_id !== user.id) {
        return jsonErr(403, 'Not authorized for this landlord profile', req);
      }

      const [{ data: props }, { data: leases }] = await Promise.all([
        supabase.from('properties').select('*').eq('landlord_id', landlord.id),
        supabase.from('leases').select('*').eq('landlord_id', landlord.id).order('created_at', { ascending: false }),
      ]);

      const appIds = (leases || []).map((l: { app_id?: string }) => l.app_id).filter(Boolean) as string[];
      let receipts: Array<Record<string, unknown>> = [];
      if (appIds.length > 0) {
        const { data: recs } = await supabase
          .from('payment_receipts')
          .select('*')
          .in('app_id', appIds)
          .eq('status', 'issued')
          .order('paid_at', { ascending: false })
          .limit(30);
        receipts = recs || [];
      }

      const locale: 'en' | 'es' = body.locale === 'es' ? 'es' : 'en';
      const docNumber = buildDocNumber(CODE_PREFIX[docKind], landlord.id);
      const rendered = await buildLandlordDocPDF({
        docNumber,
        mode: docKind as 'landlord_authorization' | 'landlord_statement',
        landlord: landlord as Record<string, unknown>,
        properties: (props || []) as Array<Record<string, unknown>>,
        leases: (leases || []) as Array<Record<string, unknown>>,
        receipts,
        periodLabel: body.period_label ? String(body.period_label) : null,
        managementFeePct: body.management_fee_pct != null ? Number(body.management_fee_pct) : null,
        notes: body.notes ? String(body.notes) : null,
        qrVerifyToken,
        locale,
      });

      const storagePath = `landlords/${landlord.id}/${docKind}_${Date.now()}.pdf`;
      const { error: upErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, rendered.bytes, {
        contentType: 'application/pdf',
        upsert: true,
      });
      if (upErr) throw new Error('Document upload failed: ' + upErr.message);

      const title = locale === 'es' ? DOC_TITLES[docKind].es : DOC_TITLES[docKind].en;
      const insertedDoc = await registerIssuedDocument(supabase, {
        landlordId: landlord.id,
        docKind,
        docNumber,
        title,
        locale,
        storagePath,
        sha256: rendered.sha256,
        sizeBytes: rendered.bytes.byteLength,
        qrVerifyToken,
        summary: {
          landlord_id: landlord.id,
          contact_name: landlord.contact_name || null,
          business_name: landlord.business_name || null,
          period_label: body.period_label || null,
          property_count: (props || []).length,
        },
        issuedAt: nowIso,
        issuedBy: user.email || user.id,
      });

      const { data: signed } = await supabase.storage.from('lease-pdfs').createSignedUrl(storagePath, 900);

      let emailSent = false;
      if (body.send_email && landlord.email) {
        const verifyUrl = `${getSiteUrl()}/verify-lease.html?t=${encodeURIComponent(qrVerifyToken)}`;
        const html = buildInstitutionalDocEmailHtml({
          recipientName: String(landlord.contact_name || landlord.business_name || 'Owner'),
          docTitle: title,
          docNumber,
          summaryText: `Your official ${title} (${docNumber}) has been generated and verified on Choice Properties.`,
          portalUrl: `${getSiteUrl()}/landlord/dashboard.html`,
          verifyUrl,
          locale,
        });
        const mailRes = await sendEmail({
          to: String(landlord.email),
          subject: `${title} — Choice Properties (${docNumber})`,
          html,
        });
        emailSent = mailRes.ok;
      }

      if (isAdmin) {
        await supabase.from('admin_actions').insert({
          action: `issue_${docKind}`,
          target_type: 'landlord',
          target_id: landlord.id,
          metadata: { doc_number: docNumber, actor: user.email, email_sent: emailSent },
        });
      }

      return jsonOk({
        success: true,
        document: {
          id: insertedDoc?.id || null,
          doc_kind: docKind,
          doc_number: docNumber,
          title,
          storage_path: storagePath,
          sha256: rendered.sha256,
          size_bytes: rendered.bytes.byteLength,
          qr_verify_token: qrVerifyToken,
          issued_at: nowIso,
        },
        signed_url: signed?.signedUrl || null,
        email_sent: emailSent,
      }, req);
    }

    // Tenant / Application-scoped Institutional Documents
    const rawAppRef = String(body.app_id || '').trim();
    if (!rawAppRef) return jsonErr(400, 'app_id is required for this document kind', req);

    let appQ = supabase.from('applications').select('*');
    appQ = UUID_RE.test(rawAppRef) ? appQ.eq('id', rawAppRef) : appQ.eq('app_id', rawAppRef);
    const { data: app, error: appErr } = await appQ.maybeSingle();
    if (appErr || !app) return jsonErr(404, 'Application not found', req);

    const locale: 'en' | 'es' = (body.locale === 'es' || body.locale === 'en')
      ? body.locale
      : (String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en');
    const docNumber = buildDocNumber(CODE_PREFIX[docKind] || 'DOC', app.app_id);

    let rendered: { bytes: Uint8Array; sha256: string; pageCount: number };
    const notesStr = body.notes ? String(body.notes) : null;

    if (docKind === 'holding_agreement') {
      const { data: reservation } = await supabase
        .from('property_reservations')
        .select('*')
        .eq('app_id', app.app_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      rendered = await buildHoldingAgreementPDF({
        docNumber,
        app: app as Record<string, unknown>,
        reservation: (reservation || null) as Record<string, unknown> | null,
        qrVerifyToken,
        locale,
        holdingAmountOverride: body.holding_amount != null ? Number(body.holding_amount) : null,
        holdDaysOverride: body.hold_days != null ? Number(body.hold_days) : null,
        dueDateOverride: body.due_date ? String(body.due_date) : null,
        notes: notesStr,
      });
    } else if (docKind === 'approval_letter' || docKind === 'conditional_approval') {
      const conds = Array.isArray(body.conditions)
        ? body.conditions.map((x) => String(x))
        : (typeof body.conditions === 'string' && body.conditions.trim()
            ? body.conditions.split('\n').map((s) => s.trim()).filter(Boolean)
            : []);
      rendered = await buildApprovalLetterPDF({
        docNumber,
        app: app as Record<string, unknown>,
        conditional: docKind === 'conditional_approval',
        conditions: conds,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else if (docKind === 'move_in_statement') {
      const { data: receipts } = await supabase
        .from('payment_receipts')
        .select('*')
        .eq('app_id', app.app_id)
        .eq('status', 'issued')
        .order('paid_at', { ascending: false });
      rendered = await buildMoveInStatementPDF({
        docNumber,
        app: app as Record<string, unknown>,
        receipts: (receipts || []) as Array<Record<string, unknown>>,
        qrVerifyToken,
        locale,
        notes: notesStr,
      });
    } else if (docKind === 'welcome_packet') {
      rendered = await buildWelcomePacketPDF({
        docNumber,
        app: app as Record<string, unknown>,
        qrVerifyToken,
        locale,
        notes: notesStr,
      });
    } else if (docKind === 'adverse_action_notice' || docKind === 'application_credit_cert') {
      let creditRow: Record<string, unknown> | null = null;
      if (app.email) {
        const { data: cr } = await supabase
          .from('application_credits')
          .select('*')
          .ilike('email', String(app.email).trim())
          .order('issued_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        creditRow = (cr || null) as Record<string, unknown> | null;
      }
      const reasons = Array.isArray(body.reasons)
        ? body.reasons.map((x) => String(x))
        : (typeof body.reasons === 'string' && body.reasons.trim()
            ? body.reasons.split('\n').map((s) => s.trim()).filter(Boolean)
            : []);
      rendered = await buildAdverseOrCreditPDF({
        docNumber,
        mode: docKind,
        app: app as Record<string, unknown>,
        creditRow,
        reasons,
        cra: (body.cra && typeof body.cra === 'object') ? body.cra as Record<string, unknown> : null,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else {
      const stateCode = String(app.lease_state_code || app.property_state_code || '').trim().toUpperCase();
      let stateLaw: Record<string, unknown> | null = null;
      if (stateCode) {
        const { data: law } = await supabase.from('state_lease_law').select('*').eq('state_code', stateCode).maybeSingle();
        stateLaw = (law || null) as Record<string, unknown> | null;
      }
      rendered = await buildFormalNoticePDF({
        docNumber,
        noticeKind: docKind as NoticeKind,
        app: app as Record<string, unknown>,
        stateLaw,
        params: {
          newRent: body.new_rent != null ? Number(body.new_rent) : null,
          newTermMonths: body.new_term_months != null ? Number(body.new_term_months) : null,
          responseDeadline: body.response_deadline ? String(body.response_deadline) : null,
          amountPastDue: body.amount_past_due != null ? Number(body.amount_past_due) : null,
          lateFeeAmount: body.late_fee_amount != null ? Number(body.late_fee_amount) : null,
          cureDays: body.cure_days != null ? Number(body.cure_days) : null,
          entryDate: body.entry_date ? String(body.entry_date) : null,
          entryTimeWindow: body.entry_time_window ? String(body.entry_time_window) : null,
          entryPurpose: body.entry_purpose ? String(body.entry_purpose) : null,
          amendmentSummary: body.amendment_summary ? String(body.amendment_summary) : null,
          effectiveDate: body.effective_date ? String(body.effective_date) : null,
        },
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    }

    const storagePath = `${app.app_id}/documents/${docKind}_${Date.now()}.pdf`;
    const { error: upErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, rendered.bytes, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upErr) throw new Error('Document PDF upload failed: ' + upErr.message);

    const title = locale === 'es' ? DOC_TITLES[docKind].es : DOC_TITLES[docKind].en;
    const insertedDoc = await registerIssuedDocument(supabase, {
      appId: app.app_id,
      applicationId: app.id,
      leaseId: app.current_lease_id || null,
      docKind,
      docNumber,
      title,
      locale,
      storagePath,
      sha256: rendered.sha256,
      sizeBytes: rendered.bytes.byteLength,
      qrVerifyToken,
      summary: {
        property_address: app.property_address || null,
        monthly_rent: app.monthly_rent ?? null,
        page_count: rendered.pageCount,
      },
      issuedAt: nowIso,
      issuedBy: user.email || user.id,
      supersedePriorSameKind: ['holding_agreement', 'move_in_statement', 'welcome_packet'].includes(docKind),
    });

    const { data: signed } = await supabase.storage.from('lease-pdfs').createSignedUrl(storagePath, 900);

    let emailSent = false;
    if (body.send_email && app.email) {
      const verifyUrl = `${getSiteUrl()}/verify-lease.html?t=${encodeURIComponent(qrVerifyToken)}`;
      const summaryText = locale === 'es'
        ? `Hemos emitido su documento oficial (${title}) bajo la referencia ${docNumber}. Puede descargarlo en su Portal de Inquilino o verificar su sello SHA-256.`
        : `Your official ${title} (${docNumber}) has been issued to your Tenant Portal vault. You can download the signed PDF or verify its SHA-256 seal anytime below.`;
      const html = buildInstitutionalDocEmailHtml({
        recipientName: String(app.first_name || 'Resident'),
        docTitle: title,
        docNumber,
        propertyAddress: app.property_address || null,
        appId: app.app_id,
        summaryText,
        portalUrl: getDirectTenantPortalUrl(app.app_id),
        verifyUrl,
        locale,
      });
      const mailRes = await sendEmail({
        to: String(app.email),
        subject: `${title} — Choice Properties (${app.app_id})`,
        html,
      });
      emailSent = mailRes.ok;
      try {
        await supabase.from('email_logs').insert({
          app_id: app.app_id,
          type: `doc_${docKind}`,
          recipient: app.email,
          status: mailRes.ok ? 'sent' : 'failed',
          provider: mailRes.provider,
          error_msg: mailRes.ok ? null : (mailRes.error || 'failed'),
        });
      } catch (_) {}
    }

    await supabase.from('admin_actions').insert({
      action: `issue_${docKind}`,
      target_type: 'application',
      target_id: app.app_id,
      metadata: {
        doc_kind: docKind,
        doc_number: docNumber,
        actor: user.email,
        email_sent: emailSent,
      },
    });

    return jsonOk({
      success: true,
      document: {
        id: insertedDoc?.id || null,
        app_id: app.app_id,
        doc_kind: docKind,
        doc_number: docNumber,
        title,
        locale,
        storage_path: storagePath,
        sha256: rendered.sha256,
        size_bytes: rendered.bytes.byteLength,
        qr_verify_token: qrVerifyToken,
        issued_at: nowIso,
      },
      signed_url: signed?.signedUrl || null,
      email_sent: emailSent,
    }, req);
  } catch (err) {
    return jsonErr(500, (err as Error).message || 'Could not generate document', req);
  }
});
