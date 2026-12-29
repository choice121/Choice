/**
 * countersign — Phase 5 (updated through Phase 4)
 * Management countersignature for a tenant-signed lease.
 *
 * Phase 2 update: regenerates the PDF using the application's
 * pinned template snapshot, never the live editable template.
 *
 * Phase 4 update: writes the countersigned PDF as a NEW version
 * in lease_pdf_versions instead of overwriting the previous one,
 * preserving the full PDF history for audit.
 */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { leaseFullyExecutedHtml, landlordLeaseExecutedHtml } from '../_shared/email.ts';
import { getAdminEmails, getDirectTenantPortalUrl, getSiteUrl, getAdminUrl } from '../_shared/config.ts';
import { buildSmsDispatchEmail } from '../_shared/sms-dispatch.ts';
import { resolveLeaseTemplate, finalizeAndStorePdf } from '../_shared/lease-render.ts';
import { fetchAttachedAddenda } from '../_shared/lease-addenda.ts';
import { mirrorAppToLease } from '../_shared/lease-mirror.ts';
import { sendLandlordEmail } from '../_shared/landlord-notify.ts';
import { buildDocNumber, registerIssuedDocument } from '../_shared/doc-kit.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function logEmail(appId: string, type: string, recipient: string, status: string, provider = 'gas', errorMsg: string | null = null) {
  try { await supabase.from('email_logs').insert({ app_id: appId, type, recipient, status, provider, error_msg: errorMsg }); } catch (_) {}
}

async function verifyAdmin(req: Request): Promise<{ ok: boolean; userEmail?: string; error?: string }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, error: 'Missing authorization header' };
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return { ok: false, error: 'Invalid or expired token' };
  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).single();
  if (!role) return { ok: false, error: 'Not an admin' };
  return { ok: true, userEmail: user.email };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const auth = await verifyAdmin(req);
  if (!auth.ok) return jsonErr(401, auth.error!);

  let body: { app_id: string; signer_name: string; notes?: string };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body'); }

  const { app_id, signer_name, notes } = body;
  if (!app_id)      return jsonErr(400, 'Missing app_id');
  if (!signer_name) return jsonErr(400, 'Missing signer_name');

  const { data: app, error: appErr } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();
  if (appErr || !app) return jsonErr(404, 'Application not found');

  if (!app.tenant_signature) {
    return jsonErr(400, 'Tenant has not yet signed this lease. Management can only countersign after the tenant has signed.');
  }
  const { data: coApplicantsSafe } = await supabase
    .from('application_applicants')
    .select('id,applicant_index,applicant_type,is_primary,role,first_name,last_name,email,lease_signature,lease_signed_at')
    .eq('app_id', app_id)
    .eq('is_primary', false)
    .order('applicant_index', { ascending: true });

  const unsignedCo = (coApplicantsSafe || []).filter((c: { lease_signature?: string | null }) => !c.lease_signature);
  if (unsignedCo.length > 0) {
    const names = unsignedCo.map((c: { first_name?: string; last_name?: string; email?: string }) =>
      `${c.first_name || ''} ${c.last_name || ''}`.trim() || c.email || 'Co-Applicant'
    ).join(', ');
    return jsonErr(400, `Waiting on co-applicant signature(s) from: ${names}. All applicants must sign before management can countersign.`);
  }
  if ((!coApplicantsSafe || coApplicantsSafe.length === 0) && app.has_co_applicant && !app.co_applicant_signature) {
    return jsonErr(400, 'Co-applicant has not yet signed this lease. Both applicants must sign before management can countersign.');
  }
  if (app.management_signed || app.management_cosigned) {
    return jsonErr(400, 'This lease has already been countersigned by management.');
  }

  const now = new Date().toISOString();

  const { error: updateErr } = await supabase.from('applications').update({
    management_signed:      true,
    management_signer_name: signer_name,
    management_signed_at:   now,
    management_notes:       notes || null,
    management_cosigned:    true,
    management_cosigned_by: signer_name,
    management_cosigned_at: now,
    lease_status:           'co_signed',
    updated_at:             now,
  }).eq('app_id', app_id);
  if (updateErr) return jsonErr(500, 'Failed to record countersignature: ' + updateErr.message);

  // Phase 10 -- mirror countersignature into the lease row + transition to 'active'
  let mirroredLeaseId: string | null = null;
  let appAfter: Record<string, any> | null = null;
  {
    const { data: reloaded } = await supabase
      .from('applications').select('*').eq('app_id', app_id).single();
    if (reloaded) {
      appAfter = reloaded;
      const mir = await mirrorAppToLease(supabase, appAfter, 'countersigned');
      if (mir.ok) mirroredLeaseId = mir.lease_id;
      else console.error('mirrorAppToLease failed (non-fatal):', mir.error);
    }
  }

  let countersignedPdfPath: string | null = null;
  const appWithMgmt = {
    ...(appAfter || app),
    management_signed:      true,
    management_signer_name: signer_name,
    management_signed_at:   now,
    management_notes:       notes || null,
    management_cosigned:    true,
    management_cosigned_by: signer_name,
    management_cosigned_at: now,
    lease_status:           'co_signed',
    _co_applicants:         coApplicantsSafe || [],
  };

  // Versioned PDF re-gen using the pinned template snapshot + Certificate of Completion w/ all signers
  try {
    const tmpl = await resolveLeaseTemplate(supabase, appWithMgmt);
    if (tmpl) {
      const attachedAddenda = await fetchAttachedAddenda(supabase, app_id);
      const adminIp = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'admin-console';
      const adminUa = req.headers.get('user-agent') || '';

      let coCertSigners: Array<{
        role: 'co_applicant' | 'guarantor' | 'co_signer';
        name: string;
        email?: string | null;
        signed_at?: string | null;
        ip?: string | null;
        user_agent?: string | null;
      }> = [];

      if (coApplicantsSafe && coApplicantsSafe.length > 0) {
        coCertSigners = coApplicantsSafe.map((c: Record<string, any>) => ({
          role:       (c.applicant_type === 'guarantor' ? 'guarantor' : c.applicant_type === 'co_signer' ? 'co_signer' : 'co_applicant') as 'co_applicant' | 'guarantor' | 'co_signer',
          name:       c.lease_signature || `${c.first_name || ''} ${c.last_name || ''}`.trim(),
          email:      c.email || null,
          signed_at:  c.lease_signed_at || app.co_applicant_signature_timestamp || null,
          ip:         app.co_applicant_lease_ip_address || null,
          user_agent: app.co_applicant_lease_user_agent || null,
        }));
      } else if (app.has_co_applicant) {
        const { data: coRow } = await supabase
          .from('co_applicants').select('first_name, last_name, email')
          .eq('app_id', app_id).maybeSingle();
        if (coRow) {
          coCertSigners = [{
            role:       'co_applicant' as const,
            name:       app.co_applicant_signature || `${coRow.first_name || ''} ${coRow.last_name || ''}`.trim(),
            email:      coRow.email,
            signed_at:  app.co_applicant_signature_timestamp || null,
            ip:         app.co_applicant_lease_ip_address || null,
            user_agent: app.co_applicant_lease_user_agent || null,
          }];
        }
      }

      const signers = [
        {
          role:       'tenant' as const,
          name:       app.tenant_signature || `${app.first_name || ''} ${app.last_name || ''}`.trim(),
          email:      app.email,
          signed_at:  app.signature_timestamp || null,
          ip:         app.lease_ip_address || null,
          user_agent: app.lease_user_agent || null,
        },
        ...coCertSigners,
        {
          role:       'management' as const,
          name:       signer_name,
          email:      auth.userEmail || null,
          signed_at:  now,
          ip:         adminIp,
          user_agent: adminUa,
        },
      ];

      const fin = await finalizeAndStorePdf({
        supabase,
        app_id,
        app:                 appWithMgmt,
        templateText:        tmpl.template_body,
        templateVersionId:   tmpl.version_id,
        templateVersion:     tmpl.version_number || null,
        event:               'countersigned',
        createdBy:           auth.userEmail || signer_name,
        addenda:             attachedAddenda,
        addendaAssetBaseUrl: getSiteUrl(),
        updateAppPointer:    true,
        certificate: {
          state_code:        app.lease_state_code || null,
          edge_function_tag: 'countersign@phase10',
          site_url:          getSiteUrl(),
          signers,
        },
      });
      if (!fin.ok) {
        console.error('PDF finalize failed:', fin.error);
      } else if (fin.storage_path && fin.sha256) {
        countersignedPdfPath = fin.storage_path;
        const execLoc = String(appWithMgmt.negotiation_language || appWithMgmt.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
        await registerIssuedDocument(supabase, {
          appId: app_id,
          applicationId: appWithMgmt.id || null,
          leaseId: mirroredLeaseId || appWithMgmt.current_lease_id || null,
          docKind: 'executed_lease',
          docNumber: buildDocNumber('LEASE', app_id),
          title: execLoc === 'es' ? 'Contrato de Arrendamiento Ejecutado' : 'Fully Executed Residential Lease Agreement',
          locale: execLoc,
          storagePath: fin.storage_path,
          sha256: fin.sha256,
          sizeBytes: 0,
          qrVerifyToken: fin.qr_verify_token || null,
          summary: {
            version_number: fin.version_number || null,
            property_address: appWithMgmt.property_address || null,
            countersigned_by: signer_name,
            countersigned_at: now,
          },
          issuedAt: now,
          issuedBy: auth.userEmail || signer_name,
          supersedePriorSameKind: true,
        });
      }
    }
  } catch (e) { console.error('PDF re-gen failed (non-fatal):', (e as Error).message); }

  // Audit event for management signature
  try {
    await supabase.from('sign_events').insert({
      app_id, signer_type: 'admin', signer_name, signer_email: auth.userEmail || null,
      ip_address:    (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'admin-console',
      user_agent:    req.headers.get('user-agent') || '',
      lease_pdf_path: countersignedPdfPath || appWithMgmt.lease_pdf_url,
    });
  } catch (e) { console.error('sign_events insert failed (non-fatal):', (e as Error).message); }

  // Fully executed email to primary tenant AND all additional adults
  try {
    const creditNum = appWithMgmt.holding_fee_paid === true
      ? Math.max(0, Number(appWithMgmt.holding_fee_credit_amount ?? appWithMgmt.holding_fee_amount ?? 0) || 0)
      : 0;
    const hasMoveInOverride = appWithMgmt.move_in_costs != null && appWithMgmt.move_in_costs !== '';
    const calcGrossMoveIn = (Number(appWithMgmt.monthly_rent) || 0) + (appWithMgmt.security_deposit != null && appWithMgmt.security_deposit !== '' ? Number(appWithMgmt.security_deposit) : 0);
    const grossMoveIn = hasMoveInOverride ? Number(appWithMgmt.move_in_costs) : calcGrossMoveIn;
    const netBalance = creditNum > 0
      ? Math.max(0, Math.round((grossMoveIn - creditNum) * 100) / 100)
      : undefined;
    const execLocale = String(appWithMgmt.negotiation_language || appWithMgmt.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
    const leaseData = {
      startDate:         appWithMgmt.lease_start_date || undefined,
      endDate:           appWithMgmt.lease_end_date   || undefined,
      rent:              appWithMgmt.monthly_rent != null && appWithMgmt.monthly_rent !== '' ? Number(appWithMgmt.monthly_rent) : undefined,
      deposit:           appWithMgmt.security_deposit != null && appWithMgmt.security_deposit !== '' ? Number(appWithMgmt.security_deposit) : undefined,
      moveInCost:        hasMoveInOverride ? Number(appWithMgmt.move_in_costs) : grossMoveIn,
      reservationCredit: creditNum > 0 ? creditNum : undefined,
      remainingBalance:  netBalance,
      locale:            execLocale,
    };

    const recipients: Array<{ email: string; firstName: string }> = [];
    if (app.email) {
      recipients.push({ email: app.email, firstName: app.first_name || 'Applicant' });
    }
    for (const c of (coApplicantsSafe || [])) {
      if (c.email && !recipients.some(r => r.email.toLowerCase() === String(c.email).toLowerCase())) {
        recipients.push({ email: String(c.email), firstName: c.first_name || 'Resident' });
      }
    }

    for (const rec of recipients) {
      const execResult = await sendEmail({
        to:      rec.email,
        subject: execLocale === 'es' ? `Su Contrato Está Totalmente Ejecutado — Choice Properties (Ref: ${app.app_id})` : `Your Lease Is Fully Executed — Choice Properties (Ref: ${app.app_id})`,
        html:    leaseFullyExecutedHtml(rec.firstName, app.property_address || '', getDirectTenantPortalUrl(app.app_id), app.app_id, leaseData),
      });
      await logEmail(app_id, 'lease_fully_executed', rec.email, execResult.ok ? 'sent' : 'failed', execResult.provider, execResult.ok ? null : (execResult.error || 'failed'));
    }
  } catch (e) { console.error('Fully executed email failed (non-fatal):', (e as Error).message); }

  const smsDispatch = buildSmsDispatchEmail('executed', { app: appWithMgmt, siteUrl: getSiteUrl() });
  for (const adminEmail of getAdminEmails()) {
    try {
      const result = await sendEmail({ to: adminEmail, subject: smsDispatch.subject, html: smsDispatch.html });
      await logEmail(app_id, 'admin_sms_executed', adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'SMS dispatch email failed'));
    } catch (e) {
      console.error('Admin executed-lease SMS dispatch email failed:', (e as Error).message);
    }
  }

  // Landlord notification — lease is fully executed
  try {
    const tenantName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
    await sendLandlordEmail(
      supabase,
      app.property_id,
      `Lease Fully Executed — ${app.property_address || app_id}`,
      landlordLeaseExecutedHtml('', tenantName, app.property_address || '', app.lease_start_date || undefined, app_id, getAdminUrl('/admin/leases.html')),
    );
  } catch (_) {}

  try {
    await supabase.from('admin_actions').insert({
      action:      'management_countersign',
      target_type: 'application',
      target_id:   app_id,
      metadata:    { app_id, actor: signer_name, admin: auth.userEmail || null },
    });
  } catch (_) {}

  // Phase 10: also mirror the lease.lease_pdf_url after the countersigned PDF
  // has been written, so the leases row reflects the fully-executed pointer.
  if (mirroredLeaseId) {
    try {
      const { data: appFinal } = await supabase
        .from('applications').select('*').eq('app_id', app_id).single();
      if (appFinal) await mirrorAppToLease(supabase, appFinal, 'countersigned');
    } catch (_) { /* non-fatal */ }
  }

  return jsonOk({ success: true, app_id, lease_id: mirroredLeaseId, message: 'Lease countersigned by ' + signer_name });
});
