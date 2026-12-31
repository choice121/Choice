import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { signingEmailHtml } from '../_shared/email.ts';
import { buildLeasePDF } from '../_shared/pdf.ts';
import { getAdminEmails, getSiteUrl } from '../_shared/config.ts';
import { buildSmsDispatchEmail } from '../_shared/sms-dispatch.ts';
import {
  ensureSnapshotForApp,
  resolveLeaseTemplateDetailed,
  finalizeAndStorePdf,
} from '../_shared/lease-render.ts';
import {
  selectRequiredAddenda,
  persistAttachedAddenda,
} from '../_shared/lease-addenda.ts';
import { computeFirstMonthProration, type ProrationMethod } from '../_shared/proration.ts';
import { normalizeUtilityMatrix } from '../_shared/utility-matrix.ts';
import { ensureLeaseForApp } from '../_shared/lease-mirror.ts';
import { computeMoveInCredit, type MoveInSpecialConfig } from '../_shared/terms-policy.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function logEmail(appId: string, type: string, recipient: string, status: string, provider = 'gas', errorMsg: string | null = null) {
  try { await supabase.from('email_logs').insert({ app_id: appId, type, recipient, status, provider, error_msg: errorMsg }); } catch (_) {}
}

async function verifyAdmin(req: Request): Promise<{ ok: boolean; userId?: string; userEmail?: string; error?: string }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, error: 'Missing authorization header' };
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return { ok: false, error: 'Invalid or expired token' };
  const { data: role } = await supabase.from('admin_roles').select('id').eq('user_id', user.id).single();
  if (!role) return { ok: false, error: 'Not an admin' };
  return { ok: true, userId: user.id, userEmail: user.email };
}

interface LinkedPropertyLeaseMeta {
  id: string | null;
  landlord_id: string | null;
  year_built: number | null;
  property_type: string | null;
  state: string | null;
  monthly_rent: number | null;
  security_deposit: number | null;
  admin_fee: number | null;
  last_months_rent: number | null;
  parking_fee: number | null;
  cleaning_fee: number | null;
  cleaning_fee_refundable: boolean | null;
  key_deposit: number | null;
  default_rent_due_day: number | null;
  default_proration_method: string | null;
  default_late_fee_flat: number | null;
  default_late_fee_daily: number | null;
  utilities_included: string[] | null;
  utility_details: Record<string, unknown> | null;
  maintenance_profile: Record<string, unknown> | null;
  structural_details: Record<string, unknown> | null;
  appliances: string[] | null;
  hoa_fee: number | null;
  hoa_fee_frequency: string | null;
  deposit_policy: Record<string, unknown> | null;
  move_in_special_config: MoveInSpecialConfig | null;
  lease_term_options: string[] | null;
}

const EMPTY_PROP_META: LinkedPropertyLeaseMeta = {
  id: null, landlord_id: null, year_built: null, property_type: null, state: null,
  monthly_rent: null, security_deposit: null, admin_fee: null,
  last_months_rent: null, parking_fee: null, cleaning_fee: null,
  cleaning_fee_refundable: null, key_deposit: null, default_rent_due_day: null,
  default_proration_method: null, default_late_fee_flat: null,
  default_late_fee_daily: null, utilities_included: null, utility_details: null,
  maintenance_profile: null, structural_details: null, appliances: null,
  hoa_fee: null, hoa_fee_frequency: null,
  deposit_policy: null, move_in_special_config: null, lease_term_options: null,
};

const PROP_LEASE_SELECT = [
  'id', 'landlord_id', 'year_built', 'property_type', 'state', 'monthly_rent', 'security_deposit',
  'admin_fee', 'last_months_rent', 'parking_fee', 'cleaning_fee', 'cleaning_fee_refundable',
  'key_deposit', 'default_rent_due_day', 'default_proration_method', 'default_late_fee_flat',
  'default_late_fee_daily', 'utilities_included', 'utility_details',
  'maintenance_profile', 'structural_details', 'appliances', 'hoa_fee', 'hoa_fee_frequency',
  'deposit_policy', 'move_in_special_config', 'lease_term_options',
].join(', ');

/**
 * Resolve the linked property strictly by `app.property_id` FIRST so duplicate
 * multi-client private_placement addresses never cross-wire terms. Only falls
 * back to address matching when `property_id` is absent (legacy rows).
 */
async function fetchPropertyForLease(app: Record<string, unknown>): Promise<LinkedPropertyLeaseMeta> {
  const propId = String(app.property_id || '').trim();
  if (propId) {
    try {
      const { data } = await supabase
        .from('properties')
        .select(PROP_LEASE_SELECT)
        .eq('id', propId)
        .maybeSingle();
      if (data) return { ...EMPTY_PROP_META, ...(data as Partial<LinkedPropertyLeaseMeta>) };
    } catch (_) { /* fall through to legacy address lookup only if property_id missing */ }
  }
  const addr = (app.property_address as string | undefined)?.trim();
  if (!addr) return EMPTY_PROP_META;
  try {
    const { data } = await supabase
      .from('properties')
      .select(PROP_LEASE_SELECT)
      .ilike('address', addr.split(',')[0].trim())
      .limit(1)
      .maybeSingle();
    if (data) return { ...EMPTY_PROP_META, ...(data as Partial<LinkedPropertyLeaseMeta>) };
  } catch (_) { /* non-fatal */ }
  return EMPTY_PROP_META;
}

function buildPropertyUtilitySeed(prop: LinkedPropertyLeaseMeta): Record<string, unknown> {
  const rawUd = (prop.utility_details && typeof prop.utility_details === 'object') ? prop.utility_details : {};
  const rawMatrix = (rawUd.utility_matrix && typeof rawUd.utility_matrix === 'object' && !Array.isArray(rawUd.utility_matrix))
    ? (rawUd.utility_matrix as Record<string, unknown>)
    : ((rawUd.matrix && typeof rawUd.matrix === 'object' && !Array.isArray(rawUd.matrix))
        ? (rawUd.matrix as Record<string, unknown>)
        : {});
  const seeded: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawMatrix)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      seeded[k] = {
        responsibility: o.responsibility,
        ...(o.notes ? { notes: o.notes } : {}),
        ...(o.billing_method ? { billing_method: o.billing_method } : {}),
        ...(o.monthly_amount != null ? { monthly_amount: o.monthly_amount } : {}),
        ...(o.verification_tier ? { verification_tier: o.verification_tier } : {}),
      };
    } else {
      seeded[k] = v;
    }
  }
  const included = Array.isArray(prop.utilities_included) ? prop.utilities_included : [];
  for (const item of included) {
    const t = String(item || '').toLowerCase();
    let key: string | null = null;
    if (/electric/.test(t)) key = 'electric';
    else if (/\bgas\b/.test(t)) key = 'gas';
    else if (/propane|heating\s*oil|fuel\s*oil/.test(t)) key = 'heating_fuel';
    else if (/well\s*water|private\s*well/.test(t)) key = 'well_water';
    else if (/water/.test(t)) key = 'water';
    else if (/septic/.test(t)) key = 'septic_service';
    else if (/sewer/.test(t)) key = 'sewer';
    else if (/valet\s*trash/.test(t)) key = 'valet_trash';
    else if (/trash|garbage|refuse/.test(t)) key = 'trash';
    else if (/recycl/.test(t)) key = 'recycling';
    else if (/storm\s*water|drainage/.test(t)) key = 'stormwater_drainage';
    else if (/internet|wi-?fi|fiber|broadband/.test(t)) key = 'internet';
    else if (/cable|\btv\b|satellite/.test(t)) key = 'cable';
    else if (/resident\s*benefit|rbp|tech\s*package/.test(t)) key = 'rbp_tech_package';
    else if (/\bhoa\b/.test(t)) key = 'hoa';
    else if (/lawn|yard|landscap/.test(t)) key = 'lawn_care';
    else if (/snow/.test(t)) key = 'snow_removal';
    else if (/pest/.test(t)) key = 'pest_control';
    else if (/pool/.test(t)) key = 'pool_maintenance';
    else if (/gutter/.test(t)) key = 'gutter_cleaning';
    else if (/hvac\s*filter|air\s*filter/.test(t)) key = 'hvac_filter_service';
    else if (/renters?\s*insurance/.test(t)) key = 'renters_insurance';
    if (key && !(key in seeded)) {
      seeded[key] = { responsibility: 'landlord', notes: 'Included in rent', billing_method: 'included', verification_tier: 'confirmed' };
    }
  }
  const mp = (prop.maintenance_profile && typeof prop.maintenance_profile === 'object')
    ? (prop.maintenance_profile as Record<string, unknown>)
    : null;
  const upk = (mp?.upkeep_responsibilities && typeof mp.upkeep_responsibilities === 'object')
    ? (mp.upkeep_responsibilities as Record<string, Record<string, unknown>>)
    : null;
  if (upk) {
    const upkMap: Array<[string, string]> = [
      ['lawn_care', 'lawn_care'],
      ['snow_removal', 'snow_removal'],
      ['pest_control', 'pest_control'],
      ['pool_spa_care', 'pool_maintenance'],
      ['gutter_cleaning', 'gutter_cleaning'],
    ];
    for (const [mpKey, matKey] of upkMap) {
      const u = upk[mpKey];
      if (!u || matKey in seeded) continue;
      const party = String(u.party || '').toLowerCase();
      if (party === 'tenant' || party === 'landlord' || party === 'shared') {
        seeded[matKey] = {
          responsibility: party,
          notes: typeof u.notes === 'string' && u.notes.trim() ? u.notes.trim() : undefined,
        };
      } else if (party === 'hoa') {
        seeded[matKey] = { responsibility: 'landlord', billing_method: 'hoa_covered', notes: 'Covered via HOA' };
      }
    }
  }
  return seeded;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  const auth = await verifyAdmin(req);
  if (!auth.ok) return jsonErr(401, auth.error!);

  let body: { app_id: string; lease_data?: Record<string, unknown>; dry_run?: boolean; template_id?: string; template_body_override?: string };
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body'); }

  const { app_id, lease_data = {}, dry_run = false, template_id, template_body_override } = body;
  if (!app_id) return jsonErr(400, 'Missing app_id');
  if (template_body_override !== undefined && !dry_run) {
    return jsonErr(400, 'Template body overrides are only accepted for dry-run previews.');
  }
  if (template_body_override !== undefined && (template_body_override.length < 100 || template_body_override.length > 100000)) {
    return jsonErr(400, 'Preview template must be between 100 and 100,000 characters.');
  }

  // 1. Fetch application
  const { data: app, error: appErr } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();
  if (appErr || !app) return jsonErr(404, 'Application not found: ' + (appErr?.message || ''));
  if (!dry_run && app.status !== 'approved') {
    return jsonErr(400, `Cannot generate lease: application status is "${app.status}". Application must be approved first.`);
  }

  // 1b. Resolve linked property by app.property_id FIRST (multi-client safe)
  const propMeta = await fetchPropertyForLease(app);

  // 2. Resolve the lease state code (Phase 03 - no silent default).
  const explicitState = (lease_data.lease_state_code as string | undefined)?.trim();
  const appState      = (app.lease_state_code as string | undefined)?.trim()
                     || (app.property_state_code as string | undefined)?.trim()
                     || (propMeta.state as string | undefined)?.trim();
  const leaseStateCode = (explicitState || appState || '').toUpperCase();
  if (!leaseStateCode) {
    return jsonErr(400,
      'Cannot generate lease: lease state is not set on this application or linked property. ' +
      'Set lease_state_code on the application (or pass lease_data.lease_state_code in this request) before generating a lease.');
  }
  if (!/^[A-Z]{2}$/.test(leaseStateCode)) {
    return jsonErr(400, `Invalid lease_state_code "${leaseStateCode}" - must be a 2-letter US state code.`);
  }

  // 3. Merge admin-supplied lease fields with linked property defaults (Phase 07+)
  const pickNum = (v: unknown, fallback: unknown) => {
    if (v === null) return null;
    if (v === undefined) return fallback ?? null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : (fallback ?? null);
  };
  const hasMatrixEntries = (m: unknown): boolean => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
    return Object.values(m as Record<string, unknown>).some(v => {
      if (typeof v === 'string') return v !== '' && v !== 'n/a';
      if (v && typeof v === 'object') {
        const r = String((v as Record<string, unknown>).responsibility || 'n/a').toLowerCase();
        return r !== '' && r !== 'n/a';
      }
      return false;
    });
  };
  const rawUtilitiesInput = hasMatrixEntries(lease_data.utility_responsibilities)
    ? lease_data.utility_responsibilities
    : (hasMatrixEntries(app.utility_responsibilities)
        ? app.utility_responsibilities
        : buildPropertyUtilitySeed(propMeta));

  const resolvedMonthlyRent = pickNum(lease_data.monthly_rent, app.monthly_rent ?? propMeta.monthly_rent);
  const resolvedDeposit = pickNum(
    lease_data.security_deposit,
    app.security_deposit ?? propMeta.security_deposit ?? resolvedMonthlyRent,
  );

  const leaseFields: Record<string, unknown> = {
    lease_start_date:       lease_data.lease_start_date       ?? app.lease_start_date,
    lease_end_date:         lease_data.lease_end_date         ?? app.lease_end_date,
    monthly_rent:           resolvedMonthlyRent,
    security_deposit:       resolvedDeposit,
    move_in_costs:          lease_data.move_in_costs          ?? app.move_in_costs,
    lease_notes:            lease_data.lease_notes            ?? app.lease_notes,
    lease_landlord_name:    lease_data.lease_landlord_name    ?? app.lease_landlord_name    ?? 'Choice Properties',
    lease_landlord_address: lease_data.lease_landlord_address ?? app.lease_landlord_address ?? '',
    lease_late_fee_flat:    pickNum(lease_data.lease_late_fee_flat,  app.lease_late_fee_flat  ?? propMeta.default_late_fee_flat),
    lease_late_fee_daily:   pickNum(lease_data.lease_late_fee_daily, app.lease_late_fee_daily ?? propMeta.default_late_fee_daily),
    lease_state_code:       leaseStateCode,
    lease_pets_policy:      null,
    lease_smoking_policy:   null,

    // Phase 07 — itemized financial components (auto-pulled from linked property if unset)
    first_month_rent:        pickNum(lease_data.first_month_rent,        app.first_month_rent ?? resolvedMonthlyRent),
    last_month_rent:         pickNum(lease_data.last_month_rent,         app.last_month_rent  ?? propMeta.last_months_rent),
    pet_deposit:             null,
    pet_rent:                null,
    admin_fee:               pickNum(lease_data.admin_fee,               app.admin_fee        ?? propMeta.admin_fee),
    key_deposit:             pickNum(lease_data.key_deposit,             app.key_deposit      ?? propMeta.key_deposit),
    parking_fee:             pickNum(lease_data.parking_fee,             app.parking_fee      ?? propMeta.parking_fee),
    cleaning_fee:            pickNum(lease_data.cleaning_fee,            app.cleaning_fee     ?? propMeta.cleaning_fee),
    cleaning_fee_refundable: typeof lease_data.cleaning_fee_refundable === 'boolean'
                               ? lease_data.cleaning_fee_refundable
                               : (app.cleaning_fee_refundable ?? propMeta.cleaning_fee_refundable ?? null),
    rent_due_day_of_month:   (() => {
                               const v = pickNum(lease_data.rent_due_day_of_month, app.rent_due_day_of_month ?? propMeta.default_rent_due_day ?? 1);
                               const n = Number(v);
                               return Math.max(1, Math.min(28, Number.isFinite(n) ? Math.round(n) : 1));
                             })(),
    rent_proration_method:   (lease_data.rent_proration_method ?? app.rent_proration_method ?? propMeta.default_proration_method ?? 'daily') as ProrationMethod,

    // Phase 07 — utility responsibility matrix (always normalized to canonical shape)
    utility_responsibilities: normalizeUtilityMatrix(rawUtilitiesInput ?? {}),

    updated_at:             new Date().toISOString(),
  };

  // Sanity guard: reject accidental admin_fee spikes (> monthly_rent) unless explicitly confirmed
  const monthlyRent = Number(leaseFields.monthly_rent) || 0;
  const adminFeeNum = Number(leaseFields.admin_fee) || 0;
  if (monthlyRent > 0 && adminFeeNum > monthlyRent && lease_data.confirm_high_admin_fee !== true) {
    return jsonErr(
      400,
      `Admin fee ($${adminFeeNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}) exceeds monthly rent ($${monthlyRent.toLocaleString('en-US', { minimumFractionDigits: 2 })}). ` +
      `Please double-check the amount or pass confirm_high_admin_fee: true if intentional.`
    );
  }

  // Phase 07 — auto-compute prorated first month when not explicitly set
  // and always persist first_month_rent, move_in_costs, and holding_fee_credit_amount.
  const startDate   = leaseFields.lease_start_date as string | undefined;
  let prorationDetail: ReturnType<typeof computeFirstMonthProration> | null = null;
  if (startDate && monthlyRent > 0) {
    try {
      prorationDetail = computeFirstMonthProration({
        moveInDate:  String(startDate).slice(0, 10),
        monthlyRent,
        dueDay:      leaseFields.rent_due_day_of_month as number,
        method:      leaseFields.rent_proration_method as ProrationMethod,
      });
      if (lease_data.prorated_first_month != null) {
        leaseFields.prorated_first_month = pickNum(lease_data.prorated_first_month, null);
      } else if (app.prorated_first_month != null) {
        leaseFields.prorated_first_month = app.prorated_first_month;
      } else {
        leaseFields.prorated_first_month = prorationDetail.proratedAmount;
      }
    } catch (_) {
      leaseFields.prorated_first_month = lease_data.prorated_first_month ?? app.prorated_first_month ?? null;
    }
  }
  if (leaseFields.first_month_rent == null && monthlyRent > 0) {
    leaseFields.first_month_rent = monthlyRent;
  }
  const nOpt = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const x = Number(v);
    return Number.isFinite(x) && x >= 0 ? x : null;
  };
  const n0 = (v: unknown) => nOpt(v) ?? 0;
  const firstCharge = nOpt(leaseFields.prorated_first_month) ?? nOpt(leaseFields.first_month_rent) ?? monthlyRent;
  const rawMoveInTotal = Math.round((
    firstCharge +
    n0(leaseFields.last_month_rent) +
    n0(leaseFields.security_deposit) +
    n0(leaseFields.admin_fee) +
    n0(leaseFields.key_deposit) +
    n0(leaseFields.parking_fee) +
    n0(leaseFields.cleaning_fee)
  ) * 100) / 100;
  const moveInCredit = computeMoveInCredit(
    monthlyRent,
    n0(leaseFields.admin_fee),
    (lease_data.move_in_special_config ?? propMeta.move_in_special_config) as MoveInSpecialConfig | null,
  );
  const computedMoveInTotal = Math.max(0, Math.round((rawMoveInTotal - moveInCredit) * 100) / 100);
  if ((rawMoveInTotal > 0 || monthlyRent > 0) && (lease_data.move_in_costs == null)) {
    leaseFields.move_in_costs = computedMoveInTotal;
  }
  if (app.holding_fee_paid === true) {
    const rawCredit = Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0) || 0);
    leaseFields.holding_fee_credit_amount = rawCredit > 0 && computedMoveInTotal > 0
      ? Math.min(computedMoveInTotal, rawCredit)
      : rawCredit;
  }

  // Phase 07 — state-cap validation (defense-in-depth: also enforced in DB).
  try {
    const { data: vRes, error: vErr } = await supabase.rpc('validate_lease_financials', {
      p_state_code:          leaseStateCode,
      p_monthly_rent:        monthlyRent,
      p_security_deposit:    leaseFields.security_deposit       ?? null,
      p_pet_deposit:         null,
      p_last_month_rent:     leaseFields.last_month_rent        ?? null,
      p_cleaning_fee:        leaseFields.cleaning_fee           ?? null,
      p_cleaning_refundable: leaseFields.cleaning_fee_refundable ?? null,
    });
    if (!vErr && typeof vRes === 'string' && vRes.trim()) {
      return jsonErr(400, vRes);
    }
  } catch (_) { /* validator missing → skip rather than block */ }

  const { data: applicantRowsSafe } = await supabase
    .from('application_applicants')
    .select('id,applicant_index,applicant_type,is_primary,role,first_name,last_name,email,phone,lease_signature,lease_signed_at')
    .eq('app_id', app_id)
    .order('applicant_index', { ascending: true });
  const coApplicantRowsSafe = (applicantRowsSafe || []).filter((a: { is_primary?: boolean }) => !a.is_primary);
  const mergedApp = { ...app, ...leaseFields, _co_applicants: coApplicantRowsSafe, linked_property: propMeta };

  // ----- Phase 04: pick required addenda BEFORE we commit anything -----
  const addendaForApp = {
    ...mergedApp,
    property_year_built: propMeta.year_built,
    property_type:       propMeta.property_type,
  };

  const addenda = await selectRequiredAddenda(supabase, addendaForApp);
  if (addenda.missing_required.length > 0) {
    return jsonErr(400,
      'Cannot generate lease: state ' + leaseStateCode +
      ' requires addendum(a) "' + addenda.missing_required.join('", "') +
      '" which are not in the addenda library. Seed the missing addendum(a) before generating.'
    );
  }

  // ----- DRY RUN: preview only -----
  if (dry_run) {
    const tmplResult = await resolveLeaseTemplateDetailed(supabase, mergedApp);
    if (!tmplResult.template) {
      const err = tmplResult.error;
      if (err?.kind === 'no_state') return jsonErr(400, err.message);
      if (err?.kind === 'no_template_for_state') return jsonErr(404, err.message);
      return jsonErr(500, 'No lease template could be resolved for this application.');
    }
    const tmpl = tmplResult.template;
    const previewTemplateBody = template_body_override ?? tmpl.template_body;

    let pdfBytes: Uint8Array;
    try {
      pdfBytes = await buildLeasePDF(mergedApp, previewTemplateBody, {
        addenda:             addenda.attached,
        addendaAssetBaseUrl: getSiteUrl(),
      });
    } catch (e) { return jsonErr(500, 'PDF generation failed: ' + (e as Error).message); }

    const previewPath = `${app_id}/preview_${Date.now()}.pdf`;
    const { error: uploadErr } = await supabase.storage
      .from('lease-pdfs')
      .upload(previewPath, pdfBytes, { contentType: 'application/pdf', upsert: true });
    if (uploadErr) return jsonErr(500, 'Preview upload failed: ' + uploadErr.message);

    const { data: signedData, error: signErr } = await supabase.storage
      .from('lease-pdfs').createSignedUrl(previewPath, 3600);
    if (signErr || !signedData?.signedUrl) return jsonErr(500, 'Could not generate preview URL');

    try {
      await supabase.from('admin_actions').insert({
        action:      'lease_preview_generated',
        target_type: 'application',
        target_id:   app_id,
        metadata:    {
          app_id,
          actor:               auth.userEmail || 'admin',
          template_source:     tmpl.source,
          preview_source:      template_body_override !== undefined ? 'unsaved_editor' : 'published_template',
          template_state_code: tmpl.state_code,
          legal_review_status: tmpl.legal_review_status,
          addenda_count:       addenda.attached.length,
          addenda_slugs:       addenda.attached.map(a => a.slug),
        },
      });
    } catch (_) {}

    return jsonOk({
      success:               true,
      dry_run:               true,
      preview_url:           signedData.signedUrl,
      app_id,
      template_source:       template_body_override !== undefined ? 'unsaved_editor' : tmpl.source,
      template_version:      tmpl.version_number,
      template_state_code:   tmpl.state_code,
      legal_review_status:   tmpl.legal_review_status,
      previewed_unsaved_template: template_body_override !== undefined,
      addenda_attached:      addenda.attached.map(a => ({ slug: a.slug, title: a.title, jurisdiction: a.jurisdiction })),
      addenda_filtered_out:  addenda.filtered_out,
    });
  }

  // ----- PRODUCTION -----
  // 4. Persist admin-edited lease fields
  await supabase.from('applications').update(leaseFields).eq('app_id', app_id);

  // 5. Pre-flight template existence check (no half-state)
  {
    const pre = await resolveLeaseTemplateDetailed(supabase, { ...mergedApp, lease_template_version_id: null });
    if (!pre.template) {
      const err = pre.error;
      if (err?.kind === 'no_state') return jsonErr(400, err.message);
      if (err?.kind === 'no_template_for_state') return jsonErr(404, err.message);
      return jsonErr(500, 'No lease template could be resolved for this application.');
    }
  }

  // 6. Snapshot the active template
  const snapshot = await ensureSnapshotForApp(supabase, app_id, template_id);
  if (!snapshot.ok) return jsonErr(500, 'Template snapshot failed: ' + (snapshot.error || 'unknown'));

  // 7. Reload merged app and resolve template
  const { data: appWithSnap } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();
  const finalResult = await resolveLeaseTemplateDetailed(supabase, appWithSnap || mergedApp);
  if (!finalResult.template) return jsonErr(500, 'Snapshot succeeded but template could not be resolved: ' + (finalResult.error?.message || ''));
  const tmpl = finalResult.template;

  // 8. Persist addenda attachment rows BEFORE rendering the PDF so
  //    the lease_addenda_attached snapshots are available for sign-lease
  //    to record per-addendum acknowledgments later.
  // application_pk is a BIGINT legacy column; applications.id is now UUID.
  // Pass null — app_id (text) is the canonical reference key.
  const attachRes = await persistAttachedAddenda(
    supabase,
    app_id,
    null,
    addenda.attached,
  );
  if (!attachRes.ok) return jsonErr(500, 'Addenda attachment failed: ' + attachRes.error);

  // 9-11. Build + hash + upload + version-row + integrity-row +
  //       application pointer in one shared helper. NO certificate
  //       page on pre_sign (no signers yet).
  const fin = await finalizeAndStorePdf({
    supabase,
    app_id,
    app:                 { ...(appWithSnap || mergedApp), _co_applicants: coApplicantRowsSafe, linked_property: propMeta },
    templateText:        tmpl.template_body,
    templateVersionId:   tmpl.version_id,
    templateVersion:     tmpl.version_number,
    event:               'pre_sign',
    createdBy:           auth.userEmail || null,
    addenda:             addenda.attached,
    addendaAssetBaseUrl: getSiteUrl(),
    updateAppPointer:    true,
    // certificate intentionally omitted: pre_sign has no signers
  });
  if (!fin.ok) return jsonErr(500, fin.error || 'PDF write failed');
  const versionNumber = fin.version_number!;
  const storagePath   = fin.storage_path!;

  // 12. Generate signing tokens
  const { error: tokenErr } = await supabase.rpc('generate_lease_tokens', { p_app_id: app_id });
  if (tokenErr) return jsonErr(500, 'Token generation failed: ' + tokenErr.message);

  // 12b. Phase 10 -- create or refresh the leases row that mirrors
  // this application's lease snapshot. Sets applications.current_lease_id
  // and stamps lease_id on the freshly-minted signing tokens + child
  // rows (pdf versions, addenda attachments) for downstream resolvers.
  const { data: appAfterTokens } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();
  let leaseId: string | null = null;
  if (appAfterTokens) {
    const appForLease = {
      ...appAfterTokens,
      listing_id: appAfterTokens.property_id || appAfterTokens.listing_id || propMeta.id || null,
      landlord_id: appAfterTokens.landlord_id || propMeta.landlord_id || null,
    };
    const ensured = await ensureLeaseForApp(supabase, appForLease, auth.userEmail || null);
    if (ensured.ok) {
      leaseId = ensured.lease_id;
      if (applicantRowsSafe && applicantRowsSafe.length > 0) {
        await supabase.from('leases').update({ signer_snapshots: applicantRowsSafe }).eq('id', leaseId);
      }
    } else console.error('ensureLeaseForApp failed (non-fatal):', ensured.error);

    try {
      await supabase
        .from('property_reservations')
        .update({ status: 'lease_pending', updated_at: new Date().toISOString() })
        .eq('app_id', app_id)
        .in('status', ['payment_verified', 'viewing_scheduled', 'viewed']);
    } catch (_) {}
  }

  // 13. Reload + send signing email
  const { data: updatedApp } = await supabase
    .from('applications').select('*').eq('app_id', app_id).single();

  if (updatedApp?.email && updatedApp?.tenant_sign_token) {
    const signingUrl = `${getSiteUrl()}/lease-sign.html?token=${updatedApp.tenant_sign_token}`;
    try {
      const leaseLocale = String(updatedApp.negotiation_language || updatedApp.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
      const propShortSig = (updatedApp.property_address || '').split(',')[0].trim() || app_id;
      const resCredit = updatedApp.holding_fee_paid === true
        ? Math.max(0, Number(updatedApp.holding_fee_credit_amount ?? updatedApp.holding_fee_amount ?? 0) || 0)
        : 0;
      const sigResult = await sendEmail({
        to:      updatedApp.email,
        subject: leaseLocale === 'es'
          ? `Contrato Listo para Firma — ${propShortSig} | Choice Properties (Ref: ${app_id})`
          : `Your Lease Agreement Is Ready to Sign — ${propShortSig} | Choice Properties (Ref: ${app_id})`,
        html:    signingEmailHtml(updatedApp.first_name || 'Applicant', updatedApp.property_address || '', signingUrl, app_id, {
          term: updatedApp.desired_lease_term || undefined,
          startDate: updatedApp.lease_start_date || undefined,
          endDate: updatedApp.lease_end_date || undefined,
          rent: updatedApp.monthly_rent ?? undefined,
          deposit: updatedApp.security_deposit ?? undefined,
          adminFee: updatedApp.admin_fee ?? undefined,
          cleaningFee: updatedApp.cleaning_fee ?? undefined,
          keyDeposit: updatedApp.key_deposit ?? undefined,
          moveInCosts: updatedApp.move_in_costs ?? undefined,
          propertyState: updatedApp.lease_state_code || updatedApp.state || undefined,
          reservationCredit: resCredit > 0 ? resCredit : undefined,
          prorationNote: prorationDetail?.explanation || undefined,
          locale: leaseLocale,
        }),
      });
      await logEmail(app_id, 'lease_signing_invite', updatedApp.email, sigResult.ok ? 'sent' : 'failed', sigResult.provider, sigResult.ok ? null : (sigResult.error || 'failed'));
    } catch (e) { console.error('Signing email failed (non-fatal):', (e as Error).message); }

    const dispatch = buildSmsDispatchEmail('lease', { app: updatedApp, siteUrl: getSiteUrl() });
    for (const adminEmail of getAdminEmails()) {
      try {
        const result = await sendEmail({ to: adminEmail, subject: dispatch.subject, html: dispatch.html });
        await logEmail(app_id, 'admin_sms_lease', adminEmail, result.ok ? 'sent' : 'failed', result.provider, result.ok ? null : (result.error || 'SMS dispatch email failed'));
      } catch (e) {
        console.error('Admin lease SMS dispatch email failed:', (e as Error).message);
      }
    }
  }

  try {
    await supabase.from('admin_actions').insert({
      user_id:     auth.userId || null,
      action:      'generate_lease',
      target_type: 'application',
      target_id:   app_id,
      metadata:    {
        app_id,
        actor:                auth.userEmail || 'admin',
        template_version_id:  snapshot.version_id,
        template_version_no:  snapshot.version_number,
        template_state_code:  tmpl.state_code,
        legal_review_status:  tmpl.legal_review_status,
        pdf_version_number:   versionNumber,
        addenda_count:        addenda.attached.length,
        addenda_slugs:        addenda.attached.map(a => a.slug),
      },
    });
  } catch (_) {}

  return jsonOk({
    success:               true,
    app_id,
    // Phase 10: surface the new lease_id so admin UIs can navigate
    // straight to the lease detail/history view without re-resolving.
    lease_id:              leaseId,
    storage_path:          storagePath,
    pdf_version_number:    versionNumber,
    template_version_id:   snapshot.version_id,
    template_version_no:   snapshot.version_number,
    template_state_code:   tmpl.state_code,
    legal_review_status:   tmpl.legal_review_status,
    lease_status:          'sent',
    addenda_attached:      addenda.attached.map(a => ({ slug: a.slug, title: a.title, jurisdiction: a.jurisdiction })),
  });
});
  