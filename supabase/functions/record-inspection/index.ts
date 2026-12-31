import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import {
  buildDocNumber,
  generateQrVerifyToken,
  registerIssuedDocument,
} from '../_shared/doc-kit.ts';
import { buildInspectionPDF } from '../_shared/inspection-pdf-render.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = ['move_in', 'mid_term', 'move_out'] as const;

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required', req);

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return jsonErr(401, 'Unauthorized', req);
  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError || !user) return jsonErr(401, 'Unauthorized', req);

  let body: {
    app_id?: string;
    inspection_type?: string;
    completed_at?: string;
    completed_by_role?: string;
    rooms?: Record<string, { items?: Array<Record<string, unknown>> }>;
    notes?: string | null;
    tenant_sig_image?: string | null;
    landlord_sig_image?: string | null;
    photos?: Array<{
      storage_path: string;
      room_key?: string | null;
      item_key?: string | null;
      caption?: string | null;
      taken_at_exif?: string | null;
      byte_size?: number | null;
      width?: number | null;
      height?: number | null;
    }>;
    photo_paths_explicit?: boolean;
  };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body', req); }

  const rawAppRef = String(body.app_id || '').trim();
  const inspType = String(body.inspection_type || '').toLowerCase();
  if (!rawAppRef) return jsonErr(400, 'app_id is required', req);
  if (!VALID_TYPES.includes(inspType as typeof VALID_TYPES[number])) {
    return jsonErr(400, 'inspection_type must be move_in, mid_term, or move_out', req);
  }

  let appQuery = supabase.from('applications').select('*');
  appQuery = UUID_RE.test(rawAppRef) ? appQuery.eq('id', rawAppRef) : appQuery.eq('app_id', rawAppRef);
  const { data: app, error: appErr } = await appQuery.maybeSingle();
  if (appErr || !app) return jsonErr(404, 'Application not found', req);

  // Role & ownership authorization: Admin, Landlord of property, or Household Applicant
  const { data: adminRole } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
  const isAdmin = Boolean(adminRole);

  let isLandlord = false;
  if (!isAdmin && app.property_id) {
    const { data: prop } = await supabase
      .from('properties')
      .select('landlord_id')
      .eq('id', app.property_id)
      .maybeSingle();
    if (prop?.landlord_id) {
      const { data: ll } = await supabase
        .from('landlords')
        .select('id')
        .eq('id', prop.landlord_id)
        .eq('user_id', user.id)
        .maybeSingle();
      isLandlord = Boolean(ll);
    }
  }

  let isTenant = false;
  if (!isAdmin && !isLandlord) {
    const uEmail = (user.email || '').toLowerCase();
    const [{ data: coApps }, { data: appMembers }] = await Promise.all([
      supabase.from('co_applicants').select('email').eq('app_id', app.app_id),
      supabase.from('application_applicants').select('email').eq('app_id', app.app_id),
    ]);
    const emails = [
      String(app.email || '').toLowerCase(),
      String(app.co_applicant_email || '').toLowerCase(),
      ...(coApps || []).map((c: { email?: string }) => String(c.email || '').toLowerCase()),
      ...(appMembers || []).map((a: { email?: string }) => String(a.email || '').toLowerCase()),
    ].filter(Boolean);
    isTenant = app.applicant_user_id === user.id || (uEmail !== '' && emails.includes(uEmail));
  }

  if (!isAdmin && !isLandlord && !isTenant) {
    return jsonErr(403, 'Not authorized to record this inspection', req);
  }

  const actingAsLandlord = Boolean(body.landlord_sig_image) || (isLandlord && !body.tenant_sig_image) || (isAdmin && !body.tenant_sig_image && body.completed_by_role !== 'tenant');
  const nowIso = new Date().toISOString();
  const completedAt = body.completed_at || nowIso;

  try {
    const { data: existing } = await supabase
      .from('lease_inspections')
      .select('*')
      .eq('app_id', app.id)
      .eq('inspection_type', inspType)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const qrVerifyToken = existing?.qr_verify_token || generateQrVerifyToken();
    const rawIncomingRooms = (body.rooms && typeof body.rooms === 'object') ? body.rooms : (existing?.rooms || {});
    const mergedRooms: Record<string, { items?: Array<Record<string, unknown>> }> = JSON.parse(JSON.stringify(rawIncomingRooms));
    if (!body.photo_paths_explicit && existing?.rooms && typeof existing.rooms === 'object' && body.rooms && typeof body.rooms === 'object') {
      const priorRooms = existing.rooms as Record<string, { items?: Array<Record<string, unknown>> }>;
      for (const [rk, rv] of Object.entries(mergedRooms)) {
        const priorItems = priorRooms[rk]?.items || [];
        if (Array.isArray(rv?.items)) {
          rv.items = rv.items.map((it, idx) => {
            const hasIncoming = Array.isArray(it.photo_paths) && it.photo_paths.length > 0;
            if (hasIncoming) return it;
            const prevIt = priorItems.find((p) => p?.name && it?.name && p.name === it.name) || priorItems[idx];
            if (prevIt && Array.isArray(prevIt.photo_paths) && prevIt.photo_paths.length > 0) {
              return { ...it, photo_paths: prevIt.photo_paths };
            }
            return it;
          });
        }
      }
    }

    const tenantSigImg = body.tenant_sig_image || existing?.tenant_sig_image || null;
    const tenantSignedAt = body.tenant_sig_image ? nowIso : (existing?.tenant_signed_at || null);
    const landlordSigImg = body.landlord_sig_image || existing?.landlord_sig_image || null;
    const landlordSignedAt = body.landlord_sig_image ? nowIso : (existing?.landlord_signed_at || null);

    const priorRole = existing?.completed_by_role && ['tenant', 'landlord', 'joint'].includes(String(existing.completed_by_role)) ? String(existing.completed_by_role) : null;
    const resolvedRole = (tenantSigImg && landlordSigImg) ? 'joint' : (priorRole || (actingAsLandlord ? 'landlord' : 'tenant'));

    let inspectionId = existing?.id as string | undefined;
    const upsertFields: Record<string, unknown> = {
      app_id: app.id,
      lease_id: app.current_lease_id || existing?.lease_id || null,
      inspection_type: inspType,
      completed_at: existing?.completed_at || completedAt,
      completed_by_role: resolvedRole,
      rooms: mergedRooms,
      notes: body.notes !== undefined ? body.notes : (existing?.notes || null),
      tenant_sig_image: tenantSigImg,
      tenant_signed_at: tenantSignedAt,
      landlord_sig_image: landlordSigImg,
      landlord_signed_at: landlordSignedAt,
      qr_verify_token: qrVerifyToken,
      updated_at: nowIso,
    };

    if (inspectionId) {
      const { error: updErr } = await supabase
        .from('lease_inspections')
        .update(upsertFields)
        .eq('id', inspectionId);
      if (updErr) throw new Error('Failed to update inspection: ' + updErr.message);
    } else {
      const { data: insRow, error: insErr } = await supabase
        .from('lease_inspections')
        .insert(upsertFields)
        .select('id')
        .single();
      if (insErr || !insRow) throw new Error('Failed to create inspection: ' + (insErr?.message || 'unknown'));
      inspectionId = insRow.id;
    }

    // Persist newly uploaded photos idempotently (and prune removed photos if explicit)
    const incomingPhotos = Array.isArray(body.photos) ? body.photos : [];
    const { data: existingPhotos } = await supabase
      .from('lease_inspection_photos')
      .select('storage_path')
      .eq('inspection_id', inspectionId);
    const existingSet = new Set((existingPhotos || []).map((p: { storage_path: string }) => p.storage_path));

    if (body.photo_paths_explicit) {
      const keepSet = new Set<string>(incomingPhotos.map((p) => p.storage_path).filter(Boolean));
      for (const rv of Object.values(mergedRooms)) {
        for (const it of (rv?.items || [])) {
          if (Array.isArray(it.photo_paths)) {
            for (const sp of it.photo_paths) {
              if (typeof sp === 'string' && sp) keepSet.add(sp);
            }
          }
        }
      }
      const removedPaths = [...existingSet].filter((sp) => !keepSet.has(sp));
      if (removedPaths.length > 0) {
        await supabase.from('lease_inspection_photos')
          .delete()
          .eq('inspection_id', inspectionId)
          .in('storage_path', removedPaths);
      }
    }

    if (incomingPhotos.length > 0) {
      const toInsert = incomingPhotos
        .filter((p) => p.storage_path && !existingSet.has(p.storage_path))
        .map((p) => ({
          inspection_id: inspectionId,
          app_id: app.id,
          lease_id: app.current_lease_id || existing?.lease_id || null,
          storage_path: p.storage_path,
          room_key: p.room_key || 'general',
          item_key: p.item_key || null,
          caption: p.caption || null,
          taken_at_exif: p.taken_at_exif || null,
          uploaded_by: user.id,
          byte_size: p.byte_size || null,
          width: p.width || null,
          height: p.height || null,
        }));

      if (toInsert.length > 0) {
        const { error: phErr } = await supabase.from('lease_inspection_photos').insert(toInsert);
        if (phErr) console.warn('[record-inspection] photo insert non-fatal:', phErr.message);
      }
    }

    const { data: allPhotos } = await supabase
      .from('lease_inspection_photos')
      .select('storage_path, room_key, item_key, caption, taken_at_exif')
      .eq('inspection_id', inspectionId)
      .order('created_at', { ascending: true });

    const photosForPdf = allPhotos || incomingPhotos || [];
    const docNumber = buildDocNumber('INSP', app.app_id);
    const locale: 'en' | 'es' = String(app.negotiation_language || app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';

    const rendered = await buildInspectionPDF({
      docNumber,
      app: app as Record<string, unknown>,
      inspectionType: inspType,
      rooms: mergedRooms as Record<string, { items?: Array<Record<string, unknown>> }>,
      notes: upsertFields.notes as string | null,
      completedAt: String(upsertFields.completed_at),
      completedByRole: String(upsertFields.completed_by_role),
      tenantSigImage: tenantSigImg,
      tenantSignedAt,
      landlordSigImage: landlordSigImg,
      landlordSignedAt,
      photos: photosForPdf as Array<{ storage_path: string; room_key?: string | null; item_key?: string | null; caption?: string | null; taken_at_exif?: string | null }>,
      qrVerifyToken,
      supabase,
      locale,
    });

    const storagePath = `${app.app_id}/inspections/${inspType}_${Date.now()}.pdf`;
    const { error: upPdfErr } = await supabase.storage.from('lease-pdfs').upload(storagePath, rendered.bytes, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upPdfErr) throw new Error('Inspection PDF upload failed: ' + upPdfErr.message);

    await supabase.from('lease_inspections').update({
      photos_count: photosForPdf.length,
      pdf_storage_path: storagePath,
      pdf_sha256: rendered.sha256,
      compiled_pdf_bytes: rendered.bytes.byteLength,
      compiled_at: nowIso,
      qr_verify_token: qrVerifyToken,
    }).eq('id', inspectionId);

    const eventName = inspType === 'move_in'
      ? 'inspection_movein'
      : inspType === 'move_out'
        ? 'inspection_moveout'
        : 'inspection_midterm';

    try {
      const { data: pv } = await supabase.rpc('record_lease_pdf_version', {
        p_app_id: app.app_id,
        p_event: eventName,
        p_storage_path: '',
        p_template_version_id: null,
        p_amendment_id: null,
        p_created_by: user.email || user.id,
      });
      const verNum = (pv as { version_number?: number })?.version_number;
      if (verNum != null) {
        await supabase.from('lease_pdf_versions').update({
          storage_path: storagePath,
          size_bytes: rendered.bytes.byteLength,
          sha256: rendered.sha256,
          qr_verify_token: qrVerifyToken,
          lease_id: app.current_lease_id || existing?.lease_id || null,
        }).eq('app_id', app.app_id).eq('version_number', verNum);
      }
    } catch (_) {}

    const titleMap: Record<string, string> = {
      move_in: locale === 'es' ? 'Informe de Inspección de Mudanza' : 'Move-In Condition Inspection Report',
      mid_term: locale === 'es' ? 'Informe de Inspección Intermedia' : 'Mid-Term Condition Inspection Report',
      move_out: locale === 'es' ? 'Informe de Inspección de Salida' : 'Move-Out Condition Inspection Report',
    };

    await registerIssuedDocument(supabase, {
      appId: app.app_id,
      applicationId: app.id,
      leaseId: app.current_lease_id || existing?.lease_id || null,
      docKind: eventName,
      docNumber,
      title: titleMap[inspType] || 'Property Inspection Report',
      locale,
      storagePath,
      sha256: rendered.sha256,
      sizeBytes: rendered.bytes.byteLength,
      qrVerifyToken,
      summary: {
        inspection_id: inspectionId,
        inspection_type: inspType,
        photos_count: photosForPdf.length,
        tenant_signed_at: tenantSignedAt,
        landlord_signed_at: landlordSignedAt,
      },
      issuedAt: nowIso,
      issuedBy: user.email || user.id,
      supersedePriorSameKind: true,
    });

    const { data: signed } = await supabase.storage.from('lease-pdfs').createSignedUrl(storagePath, 900);

    return jsonOk({
      success: true,
      inspection_id: inspectionId,
      pdf_storage_path: storagePath,
      pdf_sha256: rendered.sha256,
      qr_verify_token: qrVerifyToken,
      signed_url: signed?.signedUrl || null,
    }, req);
  } catch (err) {
    return jsonErr(500, (err as Error).message || 'Could not record inspection', req);
  }
});
