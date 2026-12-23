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
import { buildTenantProofPDF, type TenantProofMode } from '../_shared/tenant-proof-render.ts';
import { buildSituationalDocPDF, type SituationalDocMode } from '../_shared/situational-doc-render.ts';
import { buildTrustCredPDF, type TrustCredMode } from '../_shared/trust-cred-render.ts';
import { buildCustomLetterPDF } from '../_shared/custom-letter-render.ts';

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
  // Section 1: Third-party tenant proofs
  'residency_verification',
  'rental_verification_vor',
  'zero_balance_clearance',
  // Section 2: Situational agreements & notices
  'payment_arrangement',
  'holding_refund_release',
  'key_surrender_receipt',
  'early_termination_release',
  'lease_violation_notice',
  'violation_cleared_memo',
  'vacate_acknowledgment',
  // Section 3: Anti-scam, representation & landlord trust credentials
  'property_representation',
  'payment_authorization_memo',
  'landlord_annual_summary',
  'maintenance_work_order',
  // Section 4: Bespoke official executive letter / situational memo
  'custom_official_letter',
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
  residency_verification: 'RESVER',
  rental_verification_vor: 'VOR',
  zero_balance_clearance: 'CLR0',
  payment_arrangement: 'PAYPLN',
  holding_refund_release: 'REFUND',
  key_surrender_receipt: 'KEYS',
  early_termination_release: 'ERLREL',
  lease_violation_notice: 'VIOL',
  violation_cleared_memo: 'VCLEAR',
  vacate_acknowledgment: 'VACATE',
  property_representation: 'REPCER',
  payment_authorization_memo: 'PAYMEM',
  landlord_annual_summary: 'LL1099',
  maintenance_work_order: 'MNTWO',
  custom_official_letter: 'LETTER',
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
  residency_verification: { en: 'Official Proof of Residency Letter', es: 'Carta Oficial de Residencia' },
  rental_verification_vor: { en: 'Certified Verification of Rent (VOR)', es: 'Verificación Certificada de Renta (VOR)' },
  zero_balance_clearance: { en: 'Zero-Balance & Good Standing Clearance', es: 'Certificado de Paz y Salvo ($0.00)' },
  payment_arrangement: { en: 'Payment Plan & Promise-to-Pay Agreement', es: 'Acuerdo de Plan de Pagos' },
  holding_refund_release: { en: 'Holding Deposit 100% Refund & Release Notice', es: 'Liberación y Reembolso 100% de Depósito' },
  key_surrender_receipt: { en: 'Key Surrender & Possession Return Receipt', es: 'Recibo Oficial de Entrega de Llaves' },
  early_termination_release: { en: 'Mutual Lease Termination & Early Release', es: 'Acuerdo Mutuo de Terminación Anticipada' },
  lease_violation_notice: { en: 'Official Notice of Lease Violation (Cure Notice)', es: 'Aviso Oficial de Incumplimiento de Contrato' },
  violation_cleared_memo: { en: 'Lease Violation Resolved & Good Standing Memo', es: 'Confirmación de Incumplimiento Resuelto' },
  vacate_acknowledgment: { en: 'Intent to Vacate & Closeout Acknowledgment', es: 'Acuse de Aviso de Desocupación / No Renovación' },
  property_representation: { en: 'Property Representation Certificate', es: 'Certificado de Representación de Propiedad' },
  payment_authorization_memo: { en: 'Official Anti-Scam & Payment Protocol Memo', es: 'Memorándum Oficial Anti-Fraude y Pagos' },
  landlord_annual_summary: { en: 'Annual Owner Financial & 1099 Prep Summary', es: 'Resumen Anual Fiscal del Propietario' },
  maintenance_work_order: { en: 'Work Order Authorization & Completion Proof', es: 'Orden de Trabajo y Constancia de Reparación' },
  custom_official_letter: { en: 'Official Executive Letter', es: 'Carta Oficial de Administración' },
};

const LANDLORD_INTERNAL_DOCS = new Set([
  'landlord_authorization',
  'landlord_statement',
  'landlord_annual_summary',
]);

const SELF_SERVICE_LANDLORD_DOCS = new Set([
  'landlord_authorization',
  'landlord_statement',
  'landlord_annual_summary',
  'property_representation',
]);

const TENANT_PROOF_KINDS = new Set<TenantProofMode>([
  'residency_verification',
  'rental_verification_vor',
  'zero_balance_clearance',
]);

const SITUATIONAL_KINDS = new Set<SituationalDocMode>([
  'payment_arrangement',
  'holding_refund_release',
  'key_surrender_receipt',
  'early_termination_release',
  'lease_violation_notice',
  'violation_cleared_memo',
  'vacate_acknowledgment',
]);

const TRUST_CRED_KINDS = new Set<TrustCredMode>([
  'property_representation',
  'payment_authorization_memo',
  'landlord_annual_summary',
  'maintenance_work_order',
]);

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

function formatPropertyAddress(prop: Record<string, unknown> | null): string | null {
  if (!prop) return null;
  const line1 = String(prop.address || '').trim();
  const city = String(prop.city || '').trim();
  const state = String(prop.state || '').trim();
  const zip = String(prop.zip || '').trim();
  const parts = [line1, [city, state].filter(Boolean).join(', '), zip].filter(Boolean);
  return parts.join(', ').replace(/,\s+(\d{5})/, ' $1') || null;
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
          // Check direct landlord ownership
          if (doc.landlord_id) {
            const { data: ll } = await supabase.from('landlords').select('id').eq('id', doc.landlord_id).eq('user_id', user.id).maybeSingle();
            if (ll) authorized = true;
          }
          // Check property ownership
          if (!authorized && doc.property_id) {
            const { data: prop } = await supabase.from('properties').select('landlord_id').eq('id', doc.property_id).maybeSingle();
            if (prop?.landlord_id) {
              const { data: ll } = await supabase.from('landlords').select('id').eq('id', prop.landlord_id).eq('user_id', user.id).maybeSingle();
              if (ll) authorized = true;
            }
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
              if (!authorized && !LANDLORD_INTERNAL_DOCS.has(String(doc.doc_kind || ''))) {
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

    if (!authorized && body.portal_doc_token && doc.app_id && !LANDLORD_INTERNAL_DOCS.has(String(doc.doc_kind || ''))) {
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

  // All remaining actions require authenticated user
  if (!bearerToken) return jsonErr(401, 'Unauthorized', req);
  const { data: { user }, error: authError } = await supabase.auth.getUser(bearerToken);
  if (authError || !user) return jsonErr(401, 'Unauthorized', req);

  const { data: adminRole } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  const isAdmin = Boolean(adminRole);

  // ── ACTION: LIST ISSUED DOCUMENTS (ADMIN VAULT) ─────────────────────
  if (action === 'list') {
    if (!isAdmin) return jsonErr(403, 'Administrator access required', req);
    const limit = Math.min(Math.max(Number(body.limit || 120), 1), 250);
    let q = supabase
      .from('issued_documents')
      .select('id,app_id,application_id,lease_id,landlord_id,property_id,recipient_name,recipient_email,property_address,doc_kind,notice_subtype,doc_number,title,locale,storage_bucket,storage_path,sha256,size_bytes,qr_verify_token,status,summary,issued_at,issued_by,voided_at,voided_by,void_reason')
      .order('issued_at', { ascending: false })
      .limit(limit);

    if (body.doc_kind && DOC_KINDS.has(String(body.doc_kind))) {
      q = q.eq('doc_kind', String(body.doc_kind));
    }
    if (body.status && ['issued', 'superseded', 'void'].includes(String(body.status))) {
      q = q.eq('status', String(body.status));
    }
    if (body.app_id) {
      q = q.eq('app_id', String(body.app_id).trim());
    }
    if (body.landlord_id && UUID_RE.test(String(body.landlord_id))) {
      q = q.eq('landlord_id', String(body.landlord_id));
    }

    const { data: rows, error: listErr } = await q;
    if (listErr) return jsonErr(500, 'Could not load documents: ' + listErr.message, req);

    const search = String(body.search || '').trim().toLowerCase();
    const filtered = search
      ? (rows || []).filter((r: Record<string, unknown>) => {
          const hay = [
            r.doc_number,
            r.title,
            r.app_id,
            r.recipient_name,
            r.recipient_email,
            r.property_address,
            r.doc_kind,
            r.issued_by,
          ].map((v) => String(v || '').toLowerCase()).join(' ');
          return hay.includes(search);
        })
      : (rows || []);

    return jsonOk({ success: true, documents: filtered }, req);
  }

  // ── ACTION: VOID AN ISSUED DOCUMENT (ADMIN ONLY) ────────────────────
  if (action === 'void') {
    if (!isAdmin) return jsonErr(403, 'Administrator access required', req);
    const docId = String(body.document_id || '').trim();
    if (!docId || !UUID_RE.test(docId)) return jsonErr(400, 'Valid document_id is required', req);

    const reason = String(body.reason || 'Voided by administrator').trim().slice(0, 500);
    const nowIso = new Date().toISOString();

    const { data: updated, error: voidErr } = await supabase
      .from('issued_documents')
      .update({
        status: 'void',
        voided_at: nowIso,
        voided_by: user.email || user.id,
        void_reason: reason,
      })
      .eq('id', docId)
      .select('*')
      .maybeSingle();

    if (voidErr || !updated) return jsonErr(404, 'Document not found or could not be voided', req);

    await supabase.from('admin_actions').insert({
      action: 'void_issued_document',
      target_type: updated.app_id ? 'application' : (updated.landlord_id ? 'landlord' : 'document'),
      target_id: String(updated.app_id || updated.landlord_id || updated.id),
      metadata: {
        document_id: updated.id,
        doc_number: updated.doc_number,
        doc_kind: updated.doc_kind,
        reason,
        actor: user.email,
      },
    });

    return jsonOk({ success: true, document: updated }, req);
  }

  // ── ACTION: ISSUE NEW INSTITUTIONAL PDF DOCUMENT ────────────────────
  if (action !== 'issue') {
    return jsonErr(400, `Unsupported action: ${action}`, req);
  }

  const docKind = String(body.doc_kind || '').trim();
  if (!DOC_KINDS.has(docKind)) {
    return jsonErr(400, `Invalid or unsupported doc_kind: ${docKind}`, req);
  }

  if (!isAdmin && !SELF_SERVICE_LANDLORD_DOCS.has(docKind)) {
    return jsonErr(403, 'Administrator access required to issue this document', req);
  }

  try {
    const qrVerifyToken = generateQrVerifyToken();
    const nowIso = new Date().toISOString();

    // Resolve optional linked records (Application, Landlord, Property)
    let app: Record<string, unknown> | null = null;
    if (body.app_id) {
      const rawAppRef = String(body.app_id).trim();
      if (rawAppRef) {
        let appQ = supabase.from('applications').select('*');
        appQ = UUID_RE.test(rawAppRef) ? appQ.eq('id', rawAppRef) : appQ.eq('app_id', rawAppRef);
        const { data: appRow, error: appErr } = await appQ.maybeSingle();
        if (appErr || !appRow) return jsonErr(404, 'Application not found', req);
        app = appRow as Record<string, unknown>;
      }
    }

    let property: Record<string, unknown> | null = null;
    const targetPropertyId = String(body.property_id || app?.property_id || '').trim();
    if (targetPropertyId) {
      const { data: propRow } = await supabase
        .from('properties')
        .select('*')
        .eq('id', targetPropertyId)
        .maybeSingle();
      if (propRow) property = propRow as Record<string, unknown>;
    }

    let landlord: Record<string, unknown> | null = null;
    const rawLlId = String(body.landlord_id || property?.landlord_id || '').trim();
    if (rawLlId || !isAdmin) {
      let llQuery = supabase.from('landlords').select('*');
      if (rawLlId) llQuery = llQuery.eq('id', rawLlId);
      else llQuery = llQuery.eq('user_id', user.id);
      const { data: llRow } = await llQuery.maybeSingle();
      if (llRow) landlord = llRow as Record<string, unknown>;
    }

    // Non-admin landlords may only issue docs for their own landlord account & owned properties
    if (!isAdmin) {
      if (!landlord || landlord.user_id !== user.id) {
        return jsonErr(403, 'Not authorized for this landlord profile', req);
      }
      if (property && property.landlord_id && property.landlord_id !== landlord.id) {
        return jsonErr(403, 'Not authorized for this property', req);
      }
    }

    if ((docKind === 'landlord_authorization' || docKind === 'landlord_statement' || docKind === 'landlord_annual_summary') && !landlord) {
      return jsonErr(404, 'Landlord profile not found', req);
    }

    const locale: 'en' | 'es' = (body.locale === 'es' || body.locale === 'en')
      ? body.locale
      : (String(app?.negotiation_language || app?.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en');

    const refTail = String(app?.app_id || landlord?.id || property?.id || 'EXEC');
    const docNumber = buildDocNumber(CODE_PREFIX[docKind] || 'DOC', refTail);
    const notesStr = body.notes ? String(body.notes) : null;

    const resolvedPropertyAddress = String(
      body.property_address ||
        app?.property_address ||
        formatPropertyAddress(property) ||
        '',
    ).trim() || null;

    const resolvedRecipientName = String(
      body.recipient_name ||
        (app ? `${app.first_name || ''} ${app.last_name || ''}`.trim() : '') ||
        landlord?.contact_name ||
        landlord?.business_name ||
        '',
    ).trim() || null;

    const resolvedRecipientEmail = String(
      body.recipient_email ||
        app?.email ||
        landlord?.email ||
        '',
    ).trim() || null;

    let rendered: { bytes: Uint8Array; sha256: string; pageCount: number };
    let customTitleOverride: string | null = null;
    let portalUrlForEmail: string | null = app
      ? getDirectTenantPortalUrl(String(app.app_id))
      : (landlord ? `${getSiteUrl()}/landlord/dashboard.html` : null);

    // ── RENDER BY CATEGORY ──────────────────────────────────────────
    if (docKind === 'landlord_authorization' || docKind === 'landlord_statement') {
      const [{ data: props }, { data: leases }] = await Promise.all([
        supabase.from('properties').select('*').eq('landlord_id', landlord!.id),
        supabase.from('leases').select('*').eq('landlord_id', landlord!.id).order('created_at', { ascending: false }),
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
      rendered = await buildLandlordDocPDF({
        docNumber,
        mode: docKind,
        landlord: landlord!,
        properties: (props || []) as Array<Record<string, unknown>>,
        leases: (leases || []) as Array<Record<string, unknown>>,
        receipts,
        periodLabel: body.period_label ? String(body.period_label) : null,
        managementFeePct: body.management_fee_pct != null ? Number(body.management_fee_pct) : null,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else if (TRUST_CRED_KINDS.has(docKind as TrustCredMode)) {
      let props: Array<Record<string, unknown>> = property ? [property] : [];
      let leases: Array<Record<string, unknown>> = [];
      let receipts: Array<Record<string, unknown>> = [];

      if (landlord) {
        const [{ data: llProps }, { data: llLeases }] = await Promise.all([
          supabase.from('properties').select('*').eq('landlord_id', landlord.id),
          supabase.from('leases').select('*').eq('landlord_id', landlord.id).order('created_at', { ascending: false }),
        ]);
        if (llProps?.length) props = llProps as Array<Record<string, unknown>>;
        if (llLeases?.length) leases = llLeases as Array<Record<string, unknown>>;

        const appIds = leases.map((l) => String(l.app_id || '')).filter(Boolean);
        if (appIds.length > 0) {
          const { data: recs } = await supabase
            .from('payment_receipts')
            .select('*')
            .in('app_id', appIds)
            .eq('status', 'issued')
            .order('paid_at', { ascending: false })
            .limit(100);
          receipts = (recs || []) as Array<Record<string, unknown>>;
        }
      }

      rendered = await buildTrustCredPDF({
        docNumber,
        mode: docKind as TrustCredMode,
        app,
        property: property || props[0] || null,
        landlord,
        leases,
        receipts,
        recipientName: resolvedRecipientName,
        propertyAddress: resolvedPropertyAddress,
        taxYear: body.tax_year != null ? String(body.tax_year) : null,
        managementFeePct: body.management_fee_pct != null ? Number(body.management_fee_pct) : null,
        vendorName: body.vendor_name ? String(body.vendor_name) : null,
        workOrderScope: body.work_order_scope ? String(body.work_order_scope) : null,
        workOrderAmount: body.work_order_amount != null ? Number(body.work_order_amount) : null,
        effectiveDate: body.effective_date ? String(body.effective_date) : null,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else if (TENANT_PROOF_KINDS.has(docKind as TenantProofMode)) {
      let receipts: Array<Record<string, unknown>> = [];
      if (app?.app_id) {
        const { data: recs } = await supabase
          .from('payment_receipts')
          .select('*')
          .eq('app_id', app.app_id)
          .eq('status', 'issued')
          .order('paid_at', { ascending: false })
          .limit(40);
        receipts = (recs || []) as Array<Record<string, unknown>>;
      }
      rendered = await buildTenantProofPDF({
        docNumber,
        mode: docKind as TenantProofMode,
        app,
        receipts,
        recipientName: resolvedRecipientName,
        addressedTo: body.addressed_to ? String(body.addressed_to) : null,
        propertyAddress: resolvedPropertyAddress,
        purpose: body.purpose ? String(body.purpose) : null,
        tenancyStatus: body.tenancy_status ? String(body.tenancy_status) : null,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else if (SITUATIONAL_KINDS.has(docKind as SituationalDocMode)) {
      let reservation: Record<string, unknown> | null = null;
      if (app?.app_id) {
        const { data: resRow } = await supabase
          .from('property_reservations')
          .select('*')
          .eq('app_id', app.app_id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        reservation = (resRow || null) as Record<string, unknown> | null;
      }
      const keyInventory = Array.isArray(body.key_inventory)
        ? body.key_inventory.map((k: Record<string, unknown>) => ({
            item: String(k?.item || 'Key'),
            qty: Number(k?.qty ?? 1),
            condition: k?.condition ? String(k.condition) : undefined,
          }))
        : undefined;
      const installments = Array.isArray(body.installments)
        ? body.installments.map((inst: Record<string, unknown>) => ({
            due_date: String(inst?.due_date || ''),
            amount: Number(inst?.amount ?? 0),
            description: inst?.description ? String(inst.description) : undefined,
          }))
        : undefined;

      rendered = await buildSituationalDocPDF({
        docNumber,
        mode: docKind as SituationalDocMode,
        app,
        reservation,
        recipientName: resolvedRecipientName,
        propertyAddress: resolvedPropertyAddress,
        amount: body.amount != null ? Number(body.amount) : null,
        effectiveDate: body.effective_date ? String(body.effective_date) : null,
        reason: body.reason ? String(body.reason) : null,
        paymentMethod: body.payment_method ? String(body.payment_method) : null,
        transactionRef: body.transaction_ref ? String(body.transaction_ref) : null,
        forwardingAddress: body.forwarding_address ? String(body.forwarding_address) : null,
        keyInventory,
        installments,
        notes: notesStr,
        qrVerifyToken,
        locale,
      });
    } else if (docKind === 'custom_official_letter') {
      const letterTitle = String(body.title || DOC_TITLES.custom_official_letter[locale]).trim();
      const bodyText = String(body.body_text || notesStr || '').trim();
      if (!bodyText) return jsonErr(400, 'body_text is required for custom_official_letter', req);
      customTitleOverride = letterTitle;

      const summaryRows = Array.isArray(body.summary_rows)
        ? body.summary_rows
            .map((r: Record<string, unknown>) => ({
              label: String(r?.label || '').trim(),
              value: String(r?.value || '').trim(),
            }))
            .filter((r) => r.label && r.value)
        : undefined;

      rendered = await buildCustomLetterPDF({
        docNumber,
        category: body.category ? String(body.category) : 'executive',
        title: letterTitle,
        subject: body.subject ? String(body.subject) : null,
        recipientName: resolvedRecipientName,
        recipientEmail: resolvedRecipientEmail,
        addressedTo: body.addressed_to ? String(body.addressed_to) : null,
        propertyAddress: resolvedPropertyAddress,
        appId: app?.app_id ? String(app.app_id) : null,
        bodyText,
        summaryRows,
        amount: body.amount != null ? Number(body.amount) : null,
        effectiveDate: body.effective_date ? String(body.effective_date) : null,
        calloutTitle: body.callout_title ? String(body.callout_title) : null,
        calloutText: body.callout_text ? String(body.callout_text) : null,
        calloutTone: (['navy', 'emerald', 'amber', 'gold'].includes(String(body.callout_tone))
          ? String(body.callout_tone)
          : 'gold') as 'navy' | 'emerald' | 'amber' | 'gold',
        signatoryName: body.signatory_name ? String(body.signatory_name) : null,
        signatoryTitle: body.signatory_title ? String(body.signatory_title) : null,
        qrVerifyToken,
        locale,
      });
    } else {
      // Classic Application-scoped documents (require app_id)
      if (!app) return jsonErr(400, 'app_id is required for this document kind', req);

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
          app,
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
          app,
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
          app,
          receipts: (receipts || []) as Array<Record<string, unknown>>,
          qrVerifyToken,
          locale,
          notes: notesStr,
        });
      } else if (docKind === 'welcome_packet') {
        rendered = await buildWelcomePacketPDF({
          docNumber,
          app,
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
          app,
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
          app,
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
    }

    const storagePath = app?.app_id
      ? `${app.app_id}/documents/${docKind}_${Date.now()}.pdf`
      : landlord?.id
      ? `landlords/${landlord.id}/${docKind}_${Date.now()}.pdf`
      : property?.id
      ? `properties/${property.id}/documents/${docKind}_${Date.now()}.pdf`
      : `standalone/documents/${docKind}_${Date.now()}.pdf`;

    const { error: upErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, rendered.bytes, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upErr) throw new Error('Document PDF upload failed: ' + upErr.message);

    const title = customTitleOverride || (locale === 'es' ? DOC_TITLES[docKind].es : DOC_TITLES[docKind].en);
    const insertedDoc = await registerIssuedDocument(supabase, {
      appId: app?.app_id ? String(app.app_id) : null,
      applicationId: app?.id ? String(app.id) : null,
      leaseId: app?.current_lease_id ? String(app.current_lease_id) : null,
      landlordId: landlord?.id ? String(landlord.id) : null,
      propertyId: property?.id ? String(property.id) : null,
      recipientName: resolvedRecipientName,
      recipientEmail: resolvedRecipientEmail,
      propertyAddress: resolvedPropertyAddress,
      docKind,
      docNumber,
      title,
      locale,
      storagePath,
      sha256: rendered.sha256,
      sizeBytes: rendered.bytes.byteLength,
      qrVerifyToken,
      summary: {
        property_address: resolvedPropertyAddress,
        recipient_name: resolvedRecipientName,
        monthly_rent: app?.monthly_rent ?? property?.monthly_rent ?? null,
        amount: body.amount != null ? Number(body.amount) : null,
        tax_year: body.tax_year || null,
        period_label: body.period_label || null,
        category: body.category || null,
        subject: body.subject || null,
        page_count: rendered.pageCount,
      },
      issuedAt: nowIso,
      issuedBy: user.email || user.id,
      supersedePriorSameKind: Boolean(app?.app_id) && ['holding_agreement', 'move_in_statement', 'welcome_packet'].includes(docKind),
    });

    const { data: signed } = await supabase.storage.from('lease-pdfs').createSignedUrl(storagePath, 900);

    let emailSent = false;
    if (body.send_email && resolvedRecipientEmail) {
      const verifyUrl = `${getSiteUrl()}/verify-lease.html?t=${encodeURIComponent(qrVerifyToken)}`;
      if (!portalUrlForEmail) portalUrlForEmail = verifyUrl;
      const summaryText = locale === 'es'
        ? `Hemos emitido su documento oficial (${title}) bajo la referencia ${docNumber}. Puede verificar su sello SHA-256 o acceder al PDF oficial en los enlaces siguientes.`
        : `Your official ${title} (${docNumber}) has been issued by Choice Properties. You can access your portal or independently verify its cryptographic SHA-256 seal anytime below.`;
      const html = buildInstitutionalDocEmailHtml({
        recipientName: resolvedRecipientName || 'Valued Client',
        docTitle: title,
        docNumber,
        propertyAddress: resolvedPropertyAddress,
        appId: app?.app_id ? String(app.app_id) : null,
        summaryText,
        portalUrl: portalUrlForEmail,
        verifyUrl,
        locale,
      });
      const mailRes = await sendEmail({
        to: resolvedRecipientEmail,
        subject: `${title} — Choice Properties (${docNumber})`,
        html,
      });
      emailSent = mailRes.ok;
      try {
        await supabase.from('email_logs').insert({
          app_id: app?.app_id ? String(app.app_id) : null,
          type: `doc_${docKind}`,
          recipient: resolvedRecipientEmail,
          status: mailRes.ok ? 'sent' : 'failed',
          provider: mailRes.provider,
          error_msg: mailRes.ok ? null : (mailRes.error || 'failed'),
        });
      } catch (_) {}
    }

    if (isAdmin) {
      await supabase.from('admin_actions').insert({
        action: `issue_${docKind}`,
        target_type: app ? 'application' : (landlord ? 'landlord' : (property ? 'property' : 'document')),
        target_id: String(app?.app_id || landlord?.id || property?.id || insertedDoc?.id || docNumber),
        metadata: {
          doc_kind: docKind,
          doc_number: docNumber,
          recipient_name: resolvedRecipientName,
          actor: user.email,
          email_sent: emailSent,
        },
      });
    }

    return jsonOk({
      success: true,
      document: {
        id: insertedDoc?.id || null,
        app_id: app?.app_id || null,
        landlord_id: landlord?.id || null,
        property_id: property?.id || null,
        doc_kind: docKind,
        doc_number: docNumber,
        title,
        locale,
        recipient_name: resolvedRecipientName,
        property_address: resolvedPropertyAddress,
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
