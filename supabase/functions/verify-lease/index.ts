import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { maskDisplayName, sha256Hex } from '../_shared/doc-kit.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function downloadAndHash(bucket: string, storagePath: string): Promise<{ sha256: string | null; sizeBytes: number | null; error?: string }> {
  if (!storagePath) return { sha256: null, sizeBytes: null, error: 'Missing storage path' };
  const { data: blob, error } = await supabase.storage.from(bucket).download(storagePath);
  if (error || !blob) {
    return { sha256: null, sizeBytes: null, error: error?.message || 'File not found in storage' };
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  return { sha256, sizeBytes: bytes.byteLength };
}

function maskAddress(addr: string | null | undefined): string {
  const s = String(addr || '').trim();
  if (!s) return 'Property on file';
  const parts = s.split(',');
  if (parts.length <= 1) return s.slice(0, 6) + '***';
  return `${parts[0].replace(/^\d+/, (m) => m.slice(0, 2) + '**')}, ${parts.slice(1).join(',').trim()}`;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'GET' && req.method !== 'POST') {
    return jsonErr(405, 'GET or POST required', req);
  }

  let token = '';
  if (req.method === 'GET') {
    const u = new URL(req.url);
    token = (u.searchParams.get('t') || u.searchParams.get('token') || '').trim();
  } else {
    try {
      const b = await req.json();
      token = String(b?.t || b?.token || '').trim();
    } catch {
      return jsonErr(400, 'Invalid JSON body', req);
    }
  }

  if (!token || token.length < 6) {
    return jsonErr(400, 'Verification token (?t=...) is required', req);
  }

  const verifiedAt = new Date().toISOString();

  // 1. Check lease_pdf_versions first (executed / signed leases & snapshots)
  const { data: leaseVer } = await supabase
    .from('lease_pdf_versions')
    .select('*')
    .eq('qr_verify_token', token)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (leaseVer) {
    const { data: app } = await supabase
      .from('applications')
      .select('app_id, first_name, last_name, co_applicant_first_name, co_applicant_last_name, lease_state_code, lease_status, lease_start_date, lease_end_date, tenant_signature, signature_timestamp, co_applicant_signature, co_applicant_signature_timestamp, management_signed, management_signer_name, management_signed_at')
      .eq('app_id', leaseVer.app_id)
      .maybeSingle();

    const [{ data: members }, { data: consents }] = await Promise.all([
      supabase
        .from('application_applicants')
        .select('is_primary, applicant_type, first_name, last_name, lease_signature, lease_signed_at')
        .eq('app_id', leaseVer.app_id)
        .order('applicant_index', { ascending: true }),
      supabase
        .from('esign_consents')
        .select('signer_role, consented_at')
        .eq('app_id', leaseVer.app_id)
        .eq('consent_given', true)
        .is('withdrawn_at', null),
    ]);

    const signers: Array<{ role: string; display_name: string; signed_at: string | null }> = [];
    if (app?.tenant_signature || app?.signature_timestamp) {
      signers.push({
        role: 'tenant',
        display_name: maskDisplayName(app.tenant_signature || `${app.first_name || ''} ${app.last_name || ''}`),
        signed_at: app.signature_timestamp || null,
      });
    }
    for (const m of (members || [])) {
      if (!m.is_primary && (m.lease_signature || m.lease_signed_at)) {
        const role = m.applicant_type === 'guarantor'
          ? 'guarantor'
          : m.applicant_type === 'co_signer'
            ? 'co_signer'
            : 'co_applicant';
        signers.push({
          role,
          display_name: maskDisplayName(m.lease_signature || `${m.first_name || ''} ${m.last_name || ''}`),
          signed_at: m.lease_signed_at || null,
        });
      }
    }
    if (signers.filter((s) => s.role !== 'tenant').length === 0 && (app?.co_applicant_signature || app?.co_applicant_signature_timestamp)) {
      signers.push({
        role: 'co_applicant',
        display_name: maskDisplayName(app.co_applicant_signature || `${app.co_applicant_first_name || ''} ${app.co_applicant_last_name || ''}`),
        signed_at: app.co_applicant_signature_timestamp || null,
      });
    }
    if (app?.management_signed || app?.management_signed_at) {
      signers.push({
        role: 'management',
        display_name: maskDisplayName(app.management_signer_name || 'Choice Properties'),
        signed_at: app.management_signed_at || null,
      });
    }

    const consentsByRole: Record<string, number> = {};
    for (const c of (consents || [])) {
      const r = String(c.signer_role || 'tenant');
      consentsByRole[r] = (consentsByRole[r] || 0) + 1;
    }

    const hashed = await downloadAndHash('lease-pdfs', String(leaseVer.storage_path || ''));
    const storedSha = leaseVer.sha256 ? String(leaseVer.sha256).toLowerCase() : null;
    const recomputedSha = hashed.sha256 ? hashed.sha256.toLowerCase() : null;
    const hashMatch = Boolean(storedSha && recomputedSha && storedSha === recomputedSha);

    return jsonOk({
      ok: true,
      doc_category: 'lease',
      hash_match: hashMatch,
      reason: hashMatch
        ? 'PDF bytes match the recorded SHA-256 cryptographic digest'
        : (hashed.error || 'PDF digest mismatch against recorded seal'),
      stored_sha256: storedSha,
      recomputed_sha256: recomputedSha,
      size_bytes: hashed.sizeBytes ?? leaseVer.size_bytes ?? null,
      verified_at: verifiedAt,
      summary: {
        doc_kind: 'lease_agreement',
        doc_number: `LEASE-v${leaseVer.version_number}-${leaseVer.app_id}`,
        title: 'Residential Lease Agreement',
        state_code: app?.lease_state_code || null,
        lease_status: app?.lease_status || null,
        pdf_version: leaseVer.version_number,
        event: leaseVer.event,
        lease_start_date: app?.lease_start_date || null,
        lease_end_date: app?.lease_end_date || null,
        created_at: leaseVer.created_at,
        certificate_appended: Boolean(leaseVer.certificate_appended),
        esign_consents_by_role: consentsByRole,
        signers,
      },
    }, req);
  }

  // 2. Check issued_documents (Official Documents Vault + Receipts + Inspections + Deposit Letters)
  const { data: doc } = await supabase
    .from('issued_documents')
    .select('*')
    .eq('qr_verify_token', token)
    .limit(1)
    .maybeSingle();

  if (doc) {
    let stateCode: string | null = null;
    let recipientMasked = doc.recipient_name ? maskDisplayName(String(doc.recipient_name)) : 'Verified Party';
    let propertyMasked = doc.property_address ? maskAddress(String(doc.property_address)) : 'Property on file';

    if (doc.app_id) {
      const { data: app } = await supabase
        .from('applications')
        .select('first_name, last_name, lease_state_code, property_address')
        .eq('app_id', doc.app_id)
        .maybeSingle();
      if (app) {
        stateCode = app.lease_state_code || null;
        recipientMasked = maskDisplayName(`${app.first_name || ''} ${app.last_name || ''}`);
        propertyMasked = maskAddress(app.property_address);
      }
    } else if (doc.landlord_id) {
      const { data: ll } = await supabase
        .from('landlords')
        .select('contact_name, business_name')
        .eq('id', doc.landlord_id)
        .maybeSingle();
      if (ll) {
        recipientMasked = maskDisplayName(ll.contact_name || ll.business_name);
      }
    }

    if (doc.property_id && propertyMasked === 'Property on file') {
      const { data: prop } = await supabase
        .from('properties')
        .select('address, city, state, zip')
        .eq('id', doc.property_id)
        .maybeSingle();
      if (prop) {
        stateCode = stateCode || (prop.state ? String(prop.state) : null);
        propertyMasked = maskAddress(`${prop.address || ''}, ${prop.city || ''}, ${prop.state || ''} ${prop.zip || ''}`);
      }
    }

    const hashed = await downloadAndHash(String(doc.storage_bucket || 'lease-pdfs'), String(doc.storage_path || ''));
    const storedSha = doc.sha256 ? String(doc.sha256).toLowerCase() : null;
    const recomputedSha = hashed.sha256 ? hashed.sha256.toLowerCase() : null;
    const hashMatch = Boolean(storedSha && recomputedSha && storedSha === recomputedSha);
    const docStatus = String(doc.status || 'issued').toLowerCase();

    const reason = docStatus === 'void'
      ? `VOIDED DOCUMENT: ${doc.void_reason || 'This document was officially voided by Choice Properties.'}`
      : docStatus === 'superseded'
      ? 'SUPERSEDED: A newer edition of this document has been issued.'
      : hashMatch
      ? 'Official document PDF matches the recorded SHA-256 cryptographic digest'
      : (hashed.error || 'Document bytes differ from the recorded SHA-256 digest');

    return jsonOk({
      ok: true,
      doc_category: 'document',
      hash_match: hashMatch,
      reason,
      stored_sha256: storedSha,
      recomputed_sha256: recomputedSha,
      size_bytes: hashed.sizeBytes ?? doc.size_bytes ?? null,
      verified_at: verifiedAt,
      summary: {
        doc_kind: doc.doc_kind,
        doc_number: doc.doc_number,
        title: doc.title,
        locale: doc.locale || 'en',
        status: doc.status || 'issued',
        voided_at: doc.voided_at || null,
        void_reason: doc.void_reason || null,
        issued_at: doc.issued_at || doc.created_at,
        created_at: doc.created_at,
        state_code: stateCode,
        recipient_masked: recipientMasked,
        property_masked: propertyMasked,
        metadata: doc.summary || {},
      },
    }, req);
  }

  // 3. Fallback: Check payment_receipts directly by qr_verify_token
  const { data: receipt } = await supabase
    .from('payment_receipts')
    .select('*')
    .eq('qr_verify_token', token)
    .limit(1)
    .maybeSingle();

  if (receipt) {
    const { data: app } = await supabase
      .from('applications')
      .select('first_name, last_name, lease_state_code, property_address')
      .eq('app_id', receipt.app_id)
      .maybeSingle();
    const hashed = await downloadAndHash('lease-pdfs', String(receipt.storage_path || ''));
    const storedSha = receipt.sha256 ? String(receipt.sha256).toLowerCase() : null;
    const recomputedSha = hashed.sha256 ? hashed.sha256.toLowerCase() : null;
    const hashMatch = Boolean(storedSha && recomputedSha && storedSha === recomputedSha);

    return jsonOk({
      ok: true,
      doc_category: 'receipt',
      hash_match: hashMatch,
      reason: hashMatch
        ? 'Official payment receipt PDF matches the recorded SHA-256 cryptographic digest'
        : (hashed.error || 'Receipt bytes differ from the recorded SHA-256 digest'),
      stored_sha256: storedSha,
      recomputed_sha256: recomputedSha,
      size_bytes: hashed.sizeBytes ?? receipt.size_bytes ?? null,
      verified_at: verifiedAt,
      summary: {
        doc_kind: 'payment_receipt',
        doc_number: receipt.receipt_number,
        title: 'Official Payment Receipt',
        receipt_type: receipt.receipt_type,
        amount: receipt.amount,
        status: receipt.status,
        issued_at: receipt.issued_at || receipt.paid_at,
        state_code: app?.lease_state_code || null,
        recipient_masked: app ? maskDisplayName(`${app.first_name || ''} ${app.last_name || ''}`) : 'Verified Resident',
        property_masked: app ? maskAddress(app.property_address) : 'Property on file',
      },
    }, req);
  }

  return jsonErr(404, 'Verification token was not found or has been revoked.', req);
});
