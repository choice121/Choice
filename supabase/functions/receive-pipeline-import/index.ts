// ============================================================
// Choice Properties — receive-pipeline-import Edge Function
// v3.2 — Full Folder Management & Pipeline Ingestion
// ============================================================
// Accepts parsed listing payloads and folder actions from Chrome /
// Orion extensions on Zillow, Realtor, Apartments.com, etc.
// Authenticates via a shared secret (x-import-secret header or ?secret= query).
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2';
import { permissiveCorsResponse, permissiveJsonOk, permissiveJsonErr } from '../_shared/cors.ts';
import {
  buildPipelineRecord,
  safeStr,
  safeInt,
  safeFloat,
  normalizeSource,
  normalizePropType,
  normalizeDate,
  qualityScore,
  missingFields,
  genId,
  isEmpty,
  CORE_FIELDS,
  BONUS_FIELDS,
  TRACKABLE_MISSING,
} from '../_shared/pipeline-record.ts';
import { extractPosterProfileSignal } from '../_shared/apify-normalizer.ts';
import { matchProhibitedProfiles, type ProhibitedProfileRule } from '../_shared/property-validation.ts';
import {
  computePortalHealthAlerts,
  computePublicContextFlags,
  computeRecordDriftDiff,
  computeSourceSnapshotHash,
  mergeSecondarySourceFacts,
} from '../_shared/import-intelligence.ts';
import {
  cleanMisclassifiedExteriorFeatures,
  extractMaintenanceProfile,
  sanitizeHoaFeeFrequency,
  type FieldVerifyStatus,
  type MaintenanceProfile,
} from '../_shared/maintenance-profile.ts';
import {
  encryptApifyToken,
  fingerprintApifyToken,
  maskApifyToken,
  probeApifyTokenLimits,
  resolveUnifiedKeyPool,
  toMaskedKey,
} from '../_shared/apify-key-pool.ts';
import {
  CLIENT_TERMS_PRESETS,
  DESCRIPTION_ARCHETYPES,
  POLICY_REGISTRY,
  STANDARD_APPLICATION_FEE,
  assignBatchRotation,
  checkTermsConflicts,
  computeEffectiveDeposit,
  extractSourceCommercialFacts,
  sanitizeApplicationFeeDisplay,
  sanitizeClientCue,
  sanitizeDepositPolicy,
  sanitizeMoveInSpecialConfig,
  sanitizeScreeningPolicy,
  validateManualDescription,
} from '../_shared/terms-policy.ts';
import { applyHonestUtilityDefaults } from '../_shared/utility-matrix.ts';

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

const ADMIN_JWT_ALLOWED_ACTIONS = new Set([
  'get_enrichment_brief',
  'enrich_location_context',
  'prepare_batch_for_publish',
  'apply_verified_enrichment',
  'publish_readiness_check',
  'check_terms_conflicts',
  'validate_manual_description',
  'sync_apify_pool_limits',
  'upsert_apify_key',
  'get_import_intelligence',
  'fuse_cross_source',
  'enqueue_companion_jobs',
  'queue_missing_detail_jobs',
  'list_companion_jobs',
  'claim_companion_job',
  'complete_companion_job',
  'fail_companion_job',
  'get_portal_query_hashes',
  'upsert_portal_query_hash',
]);

const VALID_VERIFY_STATUSES = new Set<FieldVerifyStatus>([
  'extracted',
  'ai_inferred',
  'operator_verified',
  'unknown_confirm_in_lease',
  'confirmed_absent',
]);

const ALL_MAINTENANCE_SLOTS = [
  'hvac_heating',
  'hvac_cooling',
  'hvac_filter_responsibility',
  'water_heater',
  'water_supply',
  'sewer_type',
  'water_softener_filtration',
  'electric_service',
  'gas_service',
  'roof',
  'foundation',
  'fencing',
  'sprinklers_irrigation',
  'lawn_care',
  'snow_removal',
  'pest_control',
  'pool_spa_care',
  'gutter_cleaning',
  'appliances',
  'resident_benefits_package_fee',
  'hoa_maintenance_coverage',
  'safety_features',
] as const;

type ImageEntry = string | {
  url: string;
  fileId?: string | null;
  width?: number | null;
  height?: number | null;
  caption?: string | null;
  room_label?: string | null;
  source_url?: string | null;
  media_type?: string | null;
};

function parseImageEntries(raw: unknown): ImageEntry[] {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object' && typeof (entry as any).url === 'string') {
        return {
          url: (entry as any).url,
          fileId: (entry as any).fileId ?? null,
          width: typeof (entry as any).width === 'number' ? (entry as any).width : null,
          height: typeof (entry as any).height === 'number' ? (entry as any).height : null,
          caption: typeof (entry as any).caption === 'string' ? (entry as any).caption : null,
          room_label: typeof (entry as any).room_label === 'string' ? (entry as any).room_label : null,
          source_url: typeof (entry as any).source_url === 'string' ? (entry as any).source_url : null,
          media_type: typeof (entry as any).media_type === 'string' ? (entry as any).media_type : null,
        };
      }
      return null;
    }).filter((entry): entry is ImageEntry => entry !== null);
  } catch {
    return [];
  }
}

function imageEntryUrl(entry: ImageEntry): string {
  return typeof entry === 'string' ? entry : entry.url;
}

function normalizeStreetForMatch(raw: unknown): string {
  let s = String(raw || '').toLowerCase().trim();
  if (!s) return '';
  s = s.replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
  const suffixMap: Record<string, string> = {
    street: 'st', st: 'st',
    avenue: 'ave', ave: 'ave',
    lane: 'ln', ln: 'ln',
    drive: 'dr', dr: 'dr',
    road: 'rd', rd: 'rd',
    boulevard: 'blvd', blvd: 'blvd',
    court: 'ct', ct: 'ct',
    circle: 'cir', cir: 'cir',
    place: 'pl', pl: 'pl',
    terrace: 'ter', ter: 'ter',
    trail: 'trl', trl: 'trl',
    parkway: 'pkwy', pkwy: 'pkwy',
    way: 'way',
  };
  const dirMap: Record<string, string> = {
    north: 'n', south: 's', east: 'e', west: 'w',
    northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  };
  const tokens = s.split(' ').map((t, idx, arr) => {
    if (idx > 0 && dirMap[t]) return dirMap[t];
    if (idx === arr.length - 1 && suffixMap[t]) return suffixMap[t];
    return t;
  });
  return tokens.join(' ');
}

function buildAddrMatchKey(address: unknown, city: unknown, state: unknown): string {
  const street = normalizeStreetForMatch(address);
  const c = String(city || '').toLowerCase().trim().replace(/\s+/g, ' ');
  const st = String(state || '').toLowerCase().trim().replace(/\s+/g, ' ');
  if (!street || !c) return '';
  return `${street}|${c}|${st}`;
}

interface ActivePublicHit {
  property_id: string;
  status: 'active';
  monthly_rent: number | null;
  title: string | null;
}

/**
 * Checks ONLY public.properties with status = 'active' (never 'private_placement').
 * Matches by linked choice_property_id, field_provenance->>'source_listing_id',
 * or optional normalized (address, city, state).
 */
async function findActivePublicMatchMap(
  adminClient: ReturnType<typeof createClient>,
  source: string,
  items: Array<{
    sid: string;
    choiceId?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
  }>,
): Promise<Map<string, ActivePublicHit>> {
  const result = new Map<string, ActivePublicHit>();
  if (!items.length) return result;

  const choiceIds = Array.from(new Set(
    items.map((it) => safeStr(it.choiceId)).filter((v): v is string => Boolean(v))
  ));
  const sids = Array.from(new Set(
    items.map((it) => safeStr(it.sid)).filter((v): v is string => Boolean(v))
  ));
  const cities = Array.from(new Set(
    items.map((it) => safeStr(it.city)).filter((v): v is string => Boolean(v))
  ));

  const byId = new Map<string, ActivePublicHit>();
  const bySid = new Map<string, ActivePublicHit>();
  const byAddr = new Map<string, ActivePublicHit>();

  const recordRow = (pr: any) => {
    if (!pr || String(pr.status || '') !== 'active' || !pr.id) return;
    const hit: ActivePublicHit = {
      property_id: String(pr.id),
      status: 'active',
      monthly_rent: pr.monthly_rent != null ? Number(pr.monthly_rent) : null,
      title: pr.title ? String(pr.title) : null,
    };
    byId.set(hit.property_id, hit);
    const fpSid = safeStr(pr.field_provenance?.source_listing_id);
    const fpSrc = safeStr(pr.field_provenance?.source) || 'zillow';
    if (fpSid && fpSrc === source) bySid.set(fpSid, hit);
    const ak = buildAddrMatchKey(pr.address, pr.city, pr.state);
    if (ak && !byAddr.has(ak)) byAddr.set(ak, hit);
  };

  if (choiceIds.length > 0) {
    const { data } = await adminClient
      .from('properties')
      .select('id, status, monthly_rent, title, address, city, state, field_provenance')
      .eq('status', 'active')
      .in('id', choiceIds);
    for (const pr of data || []) recordRow(pr);
  }

  if (sids.length > 0) {
    const { data } = await adminClient
      .from('properties')
      .select('id, status, monthly_rent, title, address, city, state, field_provenance')
      .eq('status', 'active')
      .in('field_provenance->>source_listing_id', sids);
    for (const pr of data || []) recordRow(pr);
  }

  if (cities.length > 0) {
    const { data } = await adminClient
      .from('properties')
      .select('id, status, monthly_rent, title, address, city, state, field_provenance')
      .eq('status', 'active')
      .in('city', cities)
      .limit(400);
    for (const pr of data || []) recordRow(pr);
  }

  for (const it of items) {
    const sid = safeStr(it.sid);
    if (!sid) continue;
    const cid = safeStr(it.choiceId);
    const ak = buildAddrMatchKey(it.address, it.city, it.state);
    const hit = (cid ? byId.get(cid) : undefined) || bySid.get(sid) || (ak ? byAddr.get(ak) : undefined);
    if (hit) result.set(sid, hit);
  }

  return result;
}


// ── ImageKit auto-upload config ─────────────────────────────────
const MAX_PHOTOS_TO_UPLOAD = 40;
const BATCH_SIZE = 8;
const FETCH_TIMEOUT = 15_000;
const IMAGEKIT_UPLOAD_URL = 'https://upload.imagekit.io/api/v1/files/upload';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return permissiveCorsResponse(req);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY');
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error('[receive-pipeline-import] Supabase service configuration is missing');
    return permissiveJsonErr(503, 'Import service is not configured', req);
  }
  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const url = new URL(req.url);
  const actionFromQuery = url.searchParams.get('action');

  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    try {
      body = await req.json();
    } catch {
      return permissiveJsonErr(400, 'Invalid JSON body', req);
    }
  }

  const action = safeStr(body.action) || actionFromQuery;

  // ── Auth: shared secret (extensions/scripts) OR verified Admin JWT / service role (admin UI enrichment actions) ──
  const IMPORT_SECRET = Deno.env.get('SHORTCUT_IMPORT_SECRET') || Deno.env.get('IMPORT_SECRET') || '';
  const incomingSecret = url.searchParams.get('secret') || req.headers.get('x-import-secret') || '';
  const hasValidSecret = Boolean(IMPORT_SECRET && incomingSecret && constantTimeEqual(incomingSecret, IMPORT_SECRET));

  let authActor = 'secret';
  if (!hasValidSecret) {
    const authHeader = req.headers.get('authorization') || '';
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = bearerMatch ? bearerMatch[1].trim() : '';

    let isLegacyServiceRole = false;
    if (token && !constantTimeEqual(token, SERVICE_KEY) && token.startsWith('eyJ')) {
      try {
        const chk = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1`, {
          headers: { Authorization: `Bearer ${token}`, apikey: SERVICE_KEY },
          signal: AbortSignal.timeout(4000),
        });
        await chk.body?.cancel();
        if (chk.ok) isLegacyServiceRole = true;
      } catch {
        // Fall through to admin JWT / secret error
      }
    }
    if (token && (constantTimeEqual(token, SERVICE_KEY) || isLegacyServiceRole)) {
      authActor = 'service_role';
    } else if (token && action && ADMIN_JWT_ALLOWED_ACTIONS.has(action)) {
      const { data: userData, error: userErr } = await adminClient.auth.getUser(token);
      if (userErr || !userData?.user) {
        return permissiveJsonErr(401, 'Invalid session or import secret', req);
      }
      const { data: adminRow, error: roleErr } = await adminClient
        .from('admin_roles')
        .select('user_id')
        .eq('user_id', userData.user.id)
        .maybeSingle();
      if (roleErr || !adminRow) {
        return permissiveJsonErr(403, 'Admin role required for this action', req);
      }
      authActor = userData.user.email || userData.user.id;
    } else {
      if (!IMPORT_SECRET) {
        console.error('[receive-pipeline-import] Import secret is not configured');
        return permissiveJsonErr(503, 'Import service is not configured', req);
      }
      return permissiveJsonErr(401, 'Invalid import secret', req);
    }
  }

  // 0A. CREATE 4-DIGIT BATCH + 1:1 DISPOSABLE FOLDER
  if (action === 'create_batch') {
    const batchId = safeStr(body.batch_id);
    if (!batchId) {
      return permissiveJsonErr(400, 'batch_id is required (4-digit code, e.g. 4821)', req);
    }
    const rawTaskConfig =
      body.task_config && typeof body.task_config === 'object' && !Array.isArray(body.task_config)
        ? (body.task_config as Record<string, unknown>)
        : {};
    const requestedVisibility = safeStr(body.visibility) || 'private_placement';
    const explicitPublicOverride =
      body.explicit_public_override === true ||
      body.allow_public_override === true ||
      rawTaskConfig.explicit_public_override === true;

    if (requestedVisibility === 'active' && !explicitPublicOverride) {
      return permissiveJsonErr(
        403,
        'Strict rule: every batch defaults to private_placement unless explicit_public_override: true is explicitly supplied.',
        req,
      );
    }

    const normalizedCue = sanitizeClientCue(body.client_cue ?? rawTaskConfig.client_cue);
    const effectiveTaskConfig = {
      ...rawTaskConfig,
      client_cue: normalizedCue,
      policy_registry_version: POLICY_REGISTRY.version,
      application_fee: STANDARD_APPLICATION_FEE,
      application_fee_waivable: false,
      ...(requestedVisibility === 'active' ? { explicit_public_override: true } : {}),
    };

    const { data, error } = await adminClient.rpc('batch_create', {
      p_batch_id: batchId,
      p_target_market: safeStr(body.target_market) || 'Unspecified',
      p_workflow_type: safeStr(body.workflow_type) || 'scrape_and_publish',
      p_visibility: requestedVisibility,
      p_task_config: effectiveTaskConfig,
      p_description: safeStr(body.description) || null,
      p_color: safeStr(body.color) || '#6366f1',
      p_icon: safeStr(body.icon) || '📦',
    });
    if (error) return permissiveJsonErr(500, error.message, req);
    const resObj = typeof data === 'string' ? JSON.parse(data) : data;
    if (!resObj?.ok) {
      const code = resObj?.error;
      const status = code === 'batch_id_already_used' ? 409 : 400;
      return new Response(JSON.stringify(resObj || { ok: false, error: 'Batch creation failed' }), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
          'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-import-secret',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        },
      });
    }
    return permissiveJsonOk(resObj, req);
  }

  // 0B. BATCH LOOKUP
  if (action === 'batch_lookup' || (req.method === 'GET' && actionFromQuery === 'batch_lookup')) {
    const batchId = safeStr(body.batch_id) || safeStr(url.searchParams.get('batch_id'));
    if (!batchId) return permissiveJsonErr(400, 'batch_id is required', req);
    const { data, error } = await adminClient.rpc('batch_lookup', { p_batch_id: batchId });
    if (error) return permissiveJsonErr(500, error.message, req);
    const resObj = typeof data === 'string' ? JSON.parse(data) : data;
    return permissiveJsonOk(resObj || { ok: true, found: false, batch_id: batchId }, req);
  }

  // 0C. LIST BATCHES & NAMESPACE STATS
  if (action === 'list_batches' || (req.method === 'GET' && actionFromQuery === 'list_batches')) {
    const limitParam = safeInt(body.limit) || safeInt(url.searchParams.get('limit')) || 50;
    const formatParam = safeStr(body.batch_format) || safeStr(url.searchParams.get('batch_format'));
    const [{ data: batches, error: bErr }, { data: stats, error: sErr }] = await Promise.all([
      adminClient.rpc('batch_list', { p_limit: limitParam, p_batch_format: formatParam }),
      adminClient.rpc('batch_namespace_stats'),
    ]);
    if (bErr) return permissiveJsonErr(500, bErr.message, req);
    if (sErr) return permissiveJsonErr(500, sErr.message, req);
    return permissiveJsonOk({
      ok: true,
      batches: typeof batches === 'string' ? JSON.parse(batches) : (batches || []),
      namespace_stats: typeof stats === 'string' ? JSON.parse(stats) : stats,
    }, req);
  }

  // 1. LIST FOLDERS
  if (action === 'list_folders' || (req.method === 'GET' && actionFromQuery === 'list_folders')) {
    const { data, error } = await adminClient.rpc('pipeline_folder_list');
    if (error) {
      const { data: rawFolders, error: rawErr } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, description, created_at, color, icon, batch_id, batch_uuid, is_disposable_batch, cleanup_state')
        .neq('cleanup_state', 'deleted')
        .order('is_disposable_batch', { ascending: false })
        .order('created_at', { ascending: false });
      if (rawErr) return permissiveJsonErr(500, rawErr.message, req);
      return permissiveJsonOk({ ok: true, folders: rawFolders || [] }, req);
    }
    const folders = typeof data === 'string' ? JSON.parse(data) : (data || []);
    return permissiveJsonOk({ ok: true, folders }, req);
  }

  // 2. CREATE FOLDER
  if (action === 'create_folder') {
    const rawName = body.name !== undefined && body.name !== null ? String(body.name) : (body.folder_name !== undefined && body.folder_name !== null ? String(body.folder_name) : '');
    const folderName = rawName.length > 0 ? rawName : '1';
    const description = body.description !== undefined && body.description !== null ? String(body.description) : null;
    const color = safeStr(body.color) || '#6366f1';
    const icon = safeStr(body.icon) || '📁';

    let folderId: string | null = null;
    let finalName = folderName;

    const { data, error } = await adminClient.rpc('pipeline_folder_create', {
      p_name: folderName,
      p_description: description || null,
      p_color: color,
      p_icon: icon,
    });

    if (!error && data) {
      const resObj = typeof data === 'string' ? JSON.parse(data) : data;
      if (resObj?.ok === false) {
        if (resObj.error === 'batch_id_already_used') {
          return new Response(JSON.stringify(resObj), {
            status: 409,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
              'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-import-secret',
              'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            },
          });
        }
        if (resObj.error === 'Folder already exists' && resObj.id) {
          folderId = resObj.id;
        } else {
          return permissiveJsonErr(400, resObj.message || resObj.error || 'Folder creation failed', req);
        }
      } else {
        folderId = resObj?.id || null;
        if (resObj?.name !== undefined && resObj?.name !== null) finalName = String(resObj.name);
      }
    } else {
      const { data: inserted, error: insertErr } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .insert({
          name: folderName,
          description: description || null,
          color: color,
          icon: icon,
        })
        .select('id, name')
        .single();

      if (insertErr) {
        const { data: existingF } = await adminClient
          .schema('pipeline')
          .from('pipeline_folders')
          .select('id, name')
          .ilike('name', folderName)
          .neq('cleanup_state', 'deleted')
          .maybeSingle();

        if (existingF) {
          folderId = existingF.id;
          finalName = existingF.name;
        } else {
          return permissiveJsonErr(500, insertErr.message || (error && error.message) || 'Folder creation failed', req);
        }
      } else if (inserted) {
        folderId = inserted.id;
        finalName = inserted.name;
      }
    }

    const { data: folderDetail } = folderId
      ? await adminClient
          .schema('pipeline')
          .from('pipeline_folders')
          .select('id, name, batch_id, batch_uuid, is_disposable_batch, icon, color')
          .eq('id', folderId)
          .maybeSingle()
      : { data: null };

    return permissiveJsonOk({
      ok: true,
      id: folderId,
      name: folderDetail?.name || finalName,
      batch_id: folderDetail?.batch_id || null,
      batch_uuid: folderDetail?.batch_uuid || null,
      is_disposable_batch: Boolean(folderDetail?.is_disposable_batch),
      icon: folderDetail?.icon || icon,
      color: folderDetail?.color || color,
      property_count: 0,
    }, req);
  }

  // 3. GET FOLDER PROPERTIES
  if (action === 'get_folder_properties') {
    const folderId = safeStr(body.folder_id);
    const folderName = safeStr(body.folder_name);
    let resolvedId = folderId;

    if (!resolvedId && folderName) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id')
        .ilike('name', folderName.trim())
        .neq('cleanup_state', 'deleted')
        .maybeSingle();
      if (fRow) resolvedId = fRow.id;
    }

    if (!resolvedId) {
      return permissiveJsonErr(400, 'folder_id or existing folder_name is required', req);
    }

    const { data, error } = await adminClient.rpc('pipeline_folder_properties', {
      p_folder_id: resolvedId,
    });

    if (!error && data) {
      const properties = typeof data === 'string' ? JSON.parse(data) : (data || []);
      return permissiveJsonOk({ ok: true, folder_id: resolvedId, properties }, req);
    }

    const { data: rawProps, error: rawPropsErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, title, address, city, state, monthly_rent, bedrooms, bathrooms, square_footage, original_image_urls, source_url, folder_serial, batch_id, batch_uuid, created_at')
      .eq('folder_id', resolvedId)
      .order('folder_serial', { ascending: true });

    if (rawPropsErr) return permissiveJsonErr(500, rawPropsErr.message, req);
    return permissiveJsonOk({ ok: true, folder_id: resolvedId, properties: rawProps || [] }, req);
  }

  // 4. REMOVE PROPERTY FROM FOLDER
  if (action === 'remove_from_folder') {
    const propertyId = safeStr(body.property_id);
    if (!propertyId) return permissiveJsonErr(400, 'property_id is required', req);

    const { data, error } = await adminClient.rpc('pipeline_folder_remove_property', {
      p_property_id: propertyId,
    });

    if (!error && data) {
      return permissiveJsonOk({ ok: true, property_id: propertyId }, req);
    }

    const { error: updErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .update({ folder_id: null, folder_serial: null })
      .eq('id', propertyId);

    if (updErr) return permissiveJsonErr(500, updErr.message, req);
    return permissiveJsonOk({ ok: true, property_id: propertyId }, req);
  }

  // 5. CHECK IF LISTING ALREADY EXISTS IN PIPELINE (SCOPED BY BATCH OR INBOX)
  if (action === 'check_listing') {
    const checkSourceId = safeStr(body.source_listing_id) || safeStr(url.searchParams.get('source_listing_id'));
    const rawSource = safeStr(body.source) || safeStr(url.searchParams.get('source'));
    if (!checkSourceId) {
      return permissiveJsonErr(400, 'source_listing_id is required', req);
    }
    let checkSource = 'zillow';
    try {
      checkSource = normalizeSource(rawSource);
    } catch {
      checkSource = (rawSource || 'zillow').toLowerCase();
    }

    const checkBatchId = safeStr(body.batch_id) || safeStr(url.searchParams.get('batch_id'));
    const checkFolderId = safeStr(body.folder_id) || safeStr(url.searchParams.get('folder_id'));
    const checkFolderName = safeStr(body.folder_name) || safeStr(url.searchParams.get('folder_name'));
    const checkAddress = safeStr(body.address) || safeStr(url.searchParams.get('address'));
    const checkCity = safeStr(body.city) || safeStr(url.searchParams.get('city'));
    const checkState = safeStr(body.state) || safeStr(url.searchParams.get('state'));

    let scopeBatchId: string | null = checkBatchId || null;
    let scopeFolderId: string | null = checkFolderId || null;
    if (checkFolderId && !scopeBatchId) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, batch_id')
        .eq('id', checkFolderId)
        .maybeSingle();
      if (fRow) {
        scopeFolderId = fRow.id || checkFolderId;
        scopeBatchId = fRow.batch_id || null;
      }
    } else if (!scopeBatchId && !scopeFolderId && checkFolderName) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, batch_id')
        .ilike('name', checkFolderName.trim())
        .neq('cleanup_state', 'deleted')
        .maybeSingle();
      if (fRow) {
        scopeFolderId = fRow.id || null;
        scopeBatchId = fRow.batch_id || null;
      }
    }

    let matchQuery = adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, title, status, folder_id, folder_serial, batch_id, batch_uuid, choice_property_id, imported_at')
      .eq('source_listing_id', checkSourceId)
      .eq('source', checkSource);

    if (scopeBatchId) {
      matchQuery = matchQuery.eq('batch_id', scopeBatchId);
    } else if (scopeFolderId) {
      matchQuery = matchQuery.is('batch_id', null).eq('folder_id', scopeFolderId);
    } else {
      matchQuery = matchQuery.is('batch_id', null).is('folder_id', null);
    }

    const { data: matchRows } = await matchQuery
      .order('imported_at', { ascending: false })
      .limit(1);
    const match = matchRows?.[0] ?? null;

    // Check ONLY public.properties with status = 'active' (private placements never count as already on site)
    const activePubMap = await findActivePublicMatchMap(adminClient, checkSource, [{
      sid: checkSourceId,
      choiceId: match?.choice_property_id || null,
      address: checkAddress,
      city: checkCity,
      state: checkState,
    }]);
    const activePub = activePubMap.get(checkSourceId) || null;

    // Informational sibling batches holding the same source listing
    const { data: siblingRows } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('batch_id')
      .eq('source_listing_id', checkSourceId)
      .eq('source', checkSource)
      .not('batch_id', 'is', null);
    const otherBatches = Array.from(new Set(
      (siblingRows || [])
        .map((r: any) => safeStr(r.batch_id))
        .filter((b): b is string => Boolean(b) && b !== scopeBatchId)
    ));

    if (!match) {
      return permissiveJsonOk({
        ok: true,
        exists: false,
        batch_id: scopeBatchId,
        folder_id: scopeFolderId,
        active_on_site: Boolean(activePub),
        public_property_id: activePub?.property_id || null,
        public_monthly_rent: activePub?.monthly_rent ?? null,
        other_batches: otherBatches,
      }, req);
    }

    let folderMeta: Record<string, unknown> | null = null;
    if (match.folder_id) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, is_disposable_batch')
        .eq('id', match.folder_id)
        .maybeSingle();
      if (fRow) {
        folderMeta = {
          folder_id: fRow.id,
          name: fRow.name,
          batch_id: fRow.batch_id || match.batch_id || null,
          is_disposable_batch: Boolean(fRow.is_disposable_batch),
          serial: match.folder_serial ?? null,
        };
      }
    }

    return permissiveJsonOk({
      ok: true,
      exists: true,
      id: match.id,
      title: match.title,
      status: match.status,
      batch_id: match.batch_id || null,
      batch_uuid: match.batch_uuid || null,
      choice_property_id: match.choice_property_id,
      active_on_site: Boolean(activePub),
      public_property_id: activePub?.property_id || null,
      public_monthly_rent: activePub?.monthly_rent ?? null,
      imported_at: match.imported_at,
      folder: folderMeta,
      other_batches: otherBatches,
    }, req);
  }

  // 5B. BATCH CHECK MULTIPLE LISTINGS IN ONE CALL (Zero-Tab Search Card Pre-Flight)
  if (action === 'check_listings_batch' || (req.method === 'GET' && actionFromQuery === 'check_listings_batch')) {
    const rawIdsParam = safeStr(url.searchParams.get('source_listing_ids'));
    const rawIds: unknown[] = Array.isArray(body.source_listing_ids)
      ? body.source_listing_ids
      : (rawIdsParam ? rawIdsParam.split(',') : []);

    const uniqueIds = Array.from(new Set(
      rawIds.map((v) => safeStr(v)).filter((v): v is string => Boolean(v))
    )).slice(0, 100);

    if (uniqueIds.length === 0) {
      return permissiveJsonOk({
        ok: true,
        source: 'zillow',
        batch_id: null,
        results: {},
      }, req);
    }

    const rawSource = safeStr(body.source) || safeStr(url.searchParams.get('source'));
    let checkSource = 'zillow';
    try {
      checkSource = normalizeSource(rawSource);
    } catch {
      checkSource = (rawSource || 'zillow').toLowerCase();
    }

    const checkBatchId = safeStr(body.batch_id) || safeStr(url.searchParams.get('batch_id'));
    const checkFolderId = safeStr(body.folder_id) || safeStr(url.searchParams.get('folder_id'));
    const checkFolderName = safeStr(body.folder_name) || safeStr(url.searchParams.get('folder_name'));
    const addressesMap = (body.addresses && typeof body.addresses === 'object' && !Array.isArray(body.addresses))
      ? (body.addresses as Record<string, { address?: string; city?: string; state?: string }>)
      : {};

    let scopeBatchId: string | null = checkBatchId || null;
    let scopeFolderId: string | null = checkFolderId || null;
    if (checkFolderId && !scopeBatchId) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, batch_id')
        .eq('id', checkFolderId)
        .maybeSingle();
      if (fRow) {
        scopeFolderId = fRow.id || checkFolderId;
        scopeBatchId = fRow.batch_id || null;
      }
    } else if (!scopeBatchId && !scopeFolderId && checkFolderName) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, batch_id')
        .ilike('name', checkFolderName.trim())
        .neq('cleanup_state', 'deleted')
        .maybeSingle();
      if (fRow) {
        scopeFolderId = fRow.id || null;
        scopeBatchId = fRow.batch_id || null;
      }
    }

    const { data: allRows, error: batchCheckErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, source_listing_id, title, status, folder_id, folder_serial, batch_id, batch_uuid, choice_property_id, imported_at')
      .eq('source', checkSource)
      .in('source_listing_id', uniqueIds)
      .order('imported_at', { ascending: false });

    if (batchCheckErr) {
      return permissiveJsonErr(500, batchCheckErr.message, req);
    }

    const folderIds = Array.from(new Set(
      (allRows || []).map((r: any) => safeStr(r.folder_id)).filter((v): v is string => Boolean(v))
    ));
    const folderById = new Map<string, Record<string, unknown>>();
    if (folderIds.length > 0) {
      const { data: folderRows } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, is_disposable_batch')
        .in('id', folderIds);
      for (const fRow of folderRows || []) {
        folderById.set(String(fRow.id), {
          folder_id: fRow.id,
          name: fRow.name,
          batch_id: fRow.batch_id || null,
          is_disposable_batch: Boolean(fRow.is_disposable_batch),
        });
      }
    }

    // Check ONLY public.properties with status = 'active' (private_placement rows are NEVER flagged as already on site)
    const choiceBySid = new Map<string, string>();
    for (const r of allRows || []) {
      const sid = safeStr(r.source_listing_id);
      const cid = safeStr(r.choice_property_id);
      if (sid && cid && !choiceBySid.has(sid)) choiceBySid.set(sid, cid);
    }
    const activePublicMap = await findActivePublicMatchMap(
      adminClient,
      checkSource,
      uniqueIds.map((sid) => {
        const addrObj = addressesMap[sid];
        return {
          sid,
          choiceId: choiceBySid.get(sid) || null,
          address: addrObj?.address || null,
          city: addrObj?.city || null,
          state: addrObj?.state || null,
        };
      }),
    );

    const results: Record<string, Record<string, unknown>> = {};
    for (const sid of uniqueIds) {
      const activeHit = activePublicMap.get(sid) || null;
      results[sid] = {
        exists_in_scope: false,
        pipeline_id: null,
        status: null,
        batch_id: null,
        folder: null,
        other_batches: [],
        published: Boolean(activeHit),
        active_on_site: Boolean(activeHit),
        choice_property_id: activeHit?.property_id || null,
        public_monthly_rent: activeHit?.monthly_rent ?? null,
      };
    }

    for (const row of allRows || []) {
      const sid = safeStr(row.source_listing_id);
      if (!sid || !results[sid]) continue;
      const entry = results[sid];
      const rowBatch = safeStr(row.batch_id);
      const rowFolder = safeStr(row.folder_id);
      const inScope = scopeBatchId
        ? rowBatch === scopeBatchId
        : scopeFolderId
          ? (!rowBatch && rowFolder === scopeFolderId)
          : (!rowBatch && !rowFolder);
      const choiceId = safeStr(row.choice_property_id);

      if (inScope && !entry.exists_in_scope) {
        const fMeta = row.folder_id ? folderById.get(String(row.folder_id)) : null;
        entry.exists_in_scope = true;
        entry.pipeline_id = row.id;
        entry.title = row.title;
        entry.status = row.status;
        entry.batch_id = row.batch_id || null;
        entry.batch_uuid = row.batch_uuid || null;
        entry.imported_at = row.imported_at || null;
        if (choiceId && !entry.choice_property_id) entry.choice_property_id = choiceId;
        entry.folder = fMeta
          ? {
              ...fMeta,
              batch_id: fMeta.batch_id || row.batch_id || null,
              serial: row.folder_serial ?? null,
            }
          : null;
      } else if (rowBatch && rowBatch !== scopeBatchId) {
        const ob = entry.other_batches as string[];
        if (!ob.includes(rowBatch)) ob.push(rowBatch);
      }
    }

    return permissiveJsonOk({
      ok: true,
      source: checkSource,
      batch_id: scopeBatchId,
      folder_id: scopeFolderId,
      results,
    }, req);
  }

  // 5C. LIST PROHIBITED SOURCE PROFILES (Zero-Tab Card Pre-Flight Guard)
  if (action === 'list_prohibited_profiles' || (req.method === 'GET' && actionFromQuery === 'list_prohibited_profiles')) {
    const { data: profiles, error: profErr } = await adminClient
      .from('prohibited_source_profiles')
      .select('id, canonical_name, aliases, zillow_profile_urls, match_mode, notes')
      .eq('enabled', true)
      .order('canonical_name', { ascending: true });

    if (profErr) {
      return permissiveJsonErr(500, profErr.message, req);
    }

    return permissiveJsonOk({
      ok: true,
      profiles: (profiles || []).map((p: any) => ({
        id: p.id,
        canonical_name: p.canonical_name,
        aliases: Array.isArray(p.aliases) ? p.aliases : [],
        zillow_profile_urls: Array.isArray(p.zillow_profile_urls) ? p.zillow_profile_urls : [],
        match_mode: p.match_mode || 'token_phrase',
        notes: p.notes || null,
      })),
    }, req);
  }

  // 5D. BULK BATCH IMPORT (Up to 25 listings per request, 1-shot DB scope & pre-checks)
  // 0F. IMPORT INTELLIGENCE DASHBOARD (Portal Schema Health + Cross-Source Candidates)
  if (action === 'get_import_intelligence' || (req.method === 'GET' && actionFromQuery === 'get_import_intelligence')) {
    const [{ data: healthRows, error: healthErr }, { data: candidateRows, error: candErr }] = await Promise.all([
      adminClient.from('v_portal_extraction_health').select('*'),
      adminClient.from('v_pipeline_cross_source_candidates').select('*').order('distinct_sources', { ascending: false }).limit(50),
    ]);
    if (healthErr && candErr) {
      return permissiveJsonErr(500, 'Import intelligence views unavailable: ' + (healthErr.message || candErr.message), req);
    }
    const safeHealth = Array.isArray(healthRows) ? healthRows as Array<Record<string, unknown>> : [];
    const safeCandidates = Array.isArray(candidateRows) ? candidateRows as Array<Record<string, unknown>> : [];
    return permissiveJsonOk({
      ok: true,
      portal_health: safeHealth,
      health_alerts: computePortalHealthAlerts(safeHealth),
      cross_source_candidates: safeCandidates,
    }, req);
  }

  // 0G. CROSS-SOURCE LISTING FUSION (gap-fill only, zero deletions, logs conflicts)
  if (action === 'fuse_cross_source') {
    const primaryId = safeStr(body.primary_id);
    const secondaryId = safeStr(body.secondary_id);
    if (!primaryId || !secondaryId || primaryId === secondaryId) {
      return permissiveJsonErr(400, 'Distinct primary_id and secondary_id are required', req);
    }
    const { data: rows, error: fetchErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('*')
      .in('id', [primaryId, secondaryId]);
    if (fetchErr) return permissiveJsonErr(500, fetchErr.message, req);
    const primary = (rows || []).find((r) => String(r.id) === primaryId) as Record<string, unknown> | undefined;
    const secondary = (rows || []).find((r) => String(r.id) === secondaryId) as Record<string, unknown> | undefined;
    if (!primary || !secondary) {
      return permissiveJsonErr(404, 'One or both pipeline records were not found', req);
    }

    const fusion = mergeSecondarySourceFacts(primary, secondary);
    const prevFp = (primary.field_provenance && typeof primary.field_provenance === 'object' && !Array.isArray(primary.field_provenance))
      ? { ...(primary.field_provenance as Record<string, unknown>) }
      : {};
    const prevFills = Array.isArray(prevFp.cross_source_fills) ? prevFp.cross_source_fills : [];
    const nextFp = {
      ...prevFp,
      cross_source_fills: [
        ...prevFills,
        {
          secondary_id: secondaryId,
          secondary_source: secondary.source,
          filled_fields: fusion.filled_fields,
          fused_at: new Date().toISOString(),
        },
      ],
    };

    const prevConflicts = Array.isArray(primary.verification_conflicts) ? primary.verification_conflicts : [];
    const nextConflicts = [...prevConflicts, ...fusion.conflicts];
    const nextCtx = computePublicContextFlags(fusion.merged);
    const nextHash = computeSourceSnapshotHash(fusion.merged);

    const updatePayload: Record<string, unknown> = {
      field_provenance: nextFp,
      verification_conflicts: nextConflicts,
      public_context: nextCtx,
      source_snapshot_hash: nextHash,
      updated_at: new Date().toISOString(),
    };
    for (const f of fusion.filled_fields) {
      if (f === 'utility_details.utility_matrix') {
        updatePayload.utility_details = fusion.merged.utility_details;
      } else {
        updatePayload[f] = fusion.merged[f];
      }
    }

    const { error: updErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .update(updatePayload)
      .eq('id', primaryId);
    if (updErr) return permissiveJsonErr(500, updErr.message, req);

    return permissiveJsonOk({
      ok: true,
      primary_id: primaryId,
      secondary_id: secondaryId,
      filled_fields: fusion.filled_fields,
      conflicts_added: fusion.conflicts.length,
    }, req);
  }

  // ── 0H. GET ENRICHMENT BRIEF (For Any AI or Operator Manual Refill) ────────
  if (action === 'get_enrichment_brief' || (req.method === 'GET' && actionFromQuery === 'get_enrichment_brief')) {
    const pipelineId = safeStr(body.pipeline_id) || safeStr(url.searchParams.get('pipeline_id'));
    const batchId = safeStr(body.batch_id) || safeStr(url.searchParams.get('batch_id'));
    const limitParam = Math.min(Math.max(safeInt(body.limit) || safeInt(url.searchParams.get('limit')) || 50, 1), 100);

    if (!pipelineId && !batchId) {
      return permissiveJsonErr(400, 'pipeline_id or batch_id is required', req);
    }

    let q = adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, batch_id, source, source_listing_id, source_url, status, title, address, city, state, zip, property_type, bedrooms, bathrooms, half_bathrooms, square_footage, year_built, monthly_rent, original_monthly_rent, hoa_fee, hoa_fee_frequency, heating_type, cooling_type, laundry_type, parking, garage_spaces, ev_charging, appliances, utilities_included, structural_details, utility_details, financial_details, location_details, original_description, description, maintenance_profile, maintenance_facts_raw, missing_detail_stage, is_dual_listed, rental_eligibility_status, field_provenance, verification_conflicts, completeness_score, data_quality_score, missing_fields, source_raw_payload');

    q = pipelineId ? q.eq('id', pipelineId).limit(1) : q.eq('batch_id', batchId!).order('folder_serial', { ascending: true }).limit(limitParam);

    const { data: rows, error: qErr } = await q;
    if (qErr) return permissiveJsonErr(500, qErr.message, req);
    if (!rows || rows.length === 0) {
      return permissiveJsonErr(404, 'No matching pipeline properties found', req);
    }

    const briefs = rows.map((row: Record<string, unknown>, idx: number) => {
      const maint = (row.maintenance_profile && typeof row.maintenance_profile === 'object' && !Array.isArray(row.maintenance_profile))
        ? (row.maintenance_profile as Record<string, unknown>)
        : extractMaintenanceProfile(row).profile as unknown as Record<string, unknown>;
      const verSummary = (maint.verification_summary && typeof maint.verification_summary === 'object')
        ? (maint.verification_summary as Record<string, unknown>)
        : {};
      const fp = (row.field_provenance && typeof row.field_provenance === 'object' && !Array.isArray(row.field_provenance))
        ? (row.field_provenance as Record<string, unknown>)
        : {};
      const rawPayload = (row.source_raw_payload && typeof row.source_raw_payload === 'object' && !Array.isArray(row.source_raw_payload))
        ? (row.source_raw_payload as Record<string, unknown>)
        : {};
      const rf = (rawPayload.resoFacts && typeof rawPayload.resoFacts === 'object' && !Array.isArray(rawPayload.resoFacts))
        ? (rawPayload.resoFacts as Record<string, unknown>)
        : {};
      const ba = (rawPayload.buildingAttributes && typeof rawPayload.buildingAttributes === 'object' && !Array.isArray(rawPayload.buildingAttributes))
        ? (rawPayload.buildingAttributes as Record<string, unknown>)
        : {};

      const fieldVerStatus = (fp.field_verification_status && typeof fp.field_verification_status === 'object')
        ? (fp.field_verification_status as Record<string, unknown>)
        : {};
      const locDet = (row.location_details && typeof row.location_details === 'object' && !Array.isArray(row.location_details))
        ? (row.location_details as Record<string, unknown>)
        : {};
      const nearbyRaw = Array.isArray(locDet.nearby_places) ? locDet.nearby_places : [];
      const localAnchors: Array<{ name: string; category: string; distance_miles?: number }> = [];
      for (const np of nearbyRaw.slice(0, 8)) {
        if (!np || typeof np !== 'object') continue;
        const item = np as Record<string, unknown>;
        const name = safeStr(item.name);
        if (!name) continue;
        const cat = safeStr(item.category) || 'nearby';
        const distRaw = Number(item.distance_miles ?? item.distance);
        localAnchors.push({
          name,
          category: cat,
          ...(Number.isFinite(distRaw) && distRaw >= 0 ? { distance_miles: Math.round(distRaw * 100) / 100 } : {}),
        });
      }
      const archetype = DESCRIPTION_ARCHETYPES[idx % DESCRIPTION_ARCHETYPES.length];
      const rawNbrCheck = safeStr(row.neighborhood);
      const isBareZipNbr = Boolean(rawNbrCheck && /^\d{5}$/.test(rawNbrCheck));
      const locDetCheck = (row.location_details && typeof row.location_details === 'object') ? (row.location_details as Record<string, unknown>) : {};
      const missingVerificationFields: string[] = [];
      if (!safeInt(row.square_footage)) missingVerificationFields.push('square_footage');
      if (!safeInt(row.year_built)) missingVerificationFields.push('year_built');
      if (!safeInt(row.lot_size_sqft)) missingVerificationFields.push('lot_size_sqft');
      if (!rawNbrCheck || isBareZipNbr) missingVerificationFields.push('neighborhood');
      if (!safeStr(locDetCheck.school_district)) missingVerificationFields.push('school_district');
      if (!Array.isArray(locDetCheck.schools) || locDetCheck.schools.length === 0) missingVerificationFields.push('schools');
      if (!Array.isArray(locDetCheck.nearby_places) || locDetCheck.nearby_places.length === 0) missingVerificationFields.push('nearby_places');
      if (!Array.isArray(row.appliances) || row.appliances.length === 0) missingVerificationFields.push('appliances');
      if (!Array.isArray(row.flooring) || row.flooring.length === 0) missingVerificationFields.push('flooring');
      if (!safeStr(row.heating_type)) missingVerificationFields.push('heating_type');
      if (!safeStr(row.cooling_type)) missingVerificationFields.push('cooling_type');
      if (!safeStr(row.laundry_type)) missingVerificationFields.push('laundry_type');
      if (!safeStr(row.parking)) missingVerificationFields.push('parking');
      if (!Array.isArray(row.utilities_included) || row.utilities_included.length === 0) missingVerificationFields.push('utilities_included');
      const origDescText = safeStr(row.original_description || row.description) || '';
      if (origDescText.length < 150) missingVerificationFields.push('full_original_description');
      const verifiedFactCount = 15 - missingVerificationFields.length;
      return {
        pipeline_id: row.id,
        missing_verification_fields: missingVerificationFields,
        verified_fact_count: verifiedFactCount,
        batch_id: row.batch_id,
        title: row.title,
        address: row.address,
        city: row.city,
        state: row.state,
        zip: row.zip,
        source: row.source,
        source_url: row.source_url,
        property_type: row.property_type,
        bedrooms: row.bedrooms,
        bathrooms: row.bathrooms,
        half_bathrooms: row.half_bathrooms,
        square_footage: row.square_footage,
        year_built: row.year_built,
        monthly_rent: row.monthly_rent,
        original_monthly_rent: row.original_monthly_rent,
        hoa_fee: row.hoa_fee,
        hoa_fee_frequency: row.hoa_fee_frequency,
        missing_detail_stage: Boolean(row.missing_detail_stage),
        is_dual_listed: Boolean(row.is_dual_listed),
        rental_eligibility_status: row.rental_eligibility_status || null,
        completeness_score: row.completeness_score,
        data_quality_score: row.data_quality_score,
        original_description: row.original_description || row.description || null,
        maintenance_facts_raw: Array.isArray(row.maintenance_facts_raw) ? row.maintenance_facts_raw : [],
        maintenance_profile: maint,
        field_verification_status: fieldVerStatus,
        missing_maintenance_slots: Array.isArray(verSummary.missing_maintenance_slots) ? verSummary.missing_maintenance_slots : [],
        verified_count: Number(verSummary.verified_fields || 0),
        unverified_count: Number(verSummary.unverified_fields || 0),
        conflicts: Array.isArray(row.verification_conflicts) ? row.verification_conflicts : [],
        local_anchors: localAnchors,
        suggested_archetype: archetype.id,
        archetype_guidance: `${archetype.label}: ${archetype.guidance}`,
        source_raw_summary: {
          atAGlanceFacts: rf.atAGlanceFacts ?? rawPayload.atAGlanceFacts ?? null,
          otherFacts: rf.otherFacts ?? null,
          feesAndDues: rf.feesAndDues ?? null,
          heating: rf.heating ?? null,
          cooling: rf.cooling ?? null,
          appliances: rf.appliances ?? null,
          laundryFeatures: rf.laundryFeatures ?? null,
          waterSource: rf.waterSource ?? null,
          sewer: rf.sewer ?? null,
          roofType: rf.roofType ?? rf.roof ?? null,
          foundationDetails: rf.foundationDetails ?? null,
          fencing: rf.fencing ?? null,
          associationAmenities: rf.associationAmenities ?? null,
          customAmenities: ba.customPropertyAmenities ?? ba.customUnitAmenities ?? ba.customAmenities ?? null,
          specialOffers: rawPayload.specialOffers ?? null,
        },
        source_commercial_facts: row.source_commercial_facts || extractSourceCommercialFacts(row),
        deposit_policy: row.deposit_policy || null,
        move_in_special_config: row.move_in_special_config || null,
        screening_policy: row.screening_policy || null,
        lease_terms: row.lease_terms || null,
        minimum_lease_months: row.minimum_lease_months ?? null,
        lease_term_options: row.lease_term_options || null,
        application_fee_display: row.application_fee_display || 'structured_only',
        benefit_summary: row.benefit_summary || null,
        description_mode: row.description_mode || 'manual_rewrite',
        client_terms_presets: CLIENT_TERMS_PRESETS.map((p) => ({ slug: p.slug, name: p.name, description: p.description })),
        utility_truth_rule: 'Never invent gas, heating_fuel, septic_service, well_water, valet_trash, stormwater_drainage, rbp_tech_package, hoa, or pool_maintenance. Use verification_tier: "confirmed" | "standard_default" | "batch_override" | "confirm_in_lease".',
        invariants_note: {
          application_fee: 50,
          application_fee_in_description: false,
          security_deposit_in_description: false,
          security_deposit_policy: 'Majority standard 1x monthly_rent deposit; select properties $1,000 flat OR move-in special (never stacked together). Deposit displays cleanly in its own tag outside the description.',
          preserve_original_description: true,
          description_standard: 'Write a warm, natural, human description scaled to verified fact density (zero AI clichés, rules/regulations, fear wording, lease-minimum legalese, meta disclaimers like "unconfirmed", FEMA jargon, $50 fees, or deposit amounts). Mention prior evictions only when recommended_assignment.second_chance_mention_in_description is true, using short neutral wording with zero extra conditions.',
          unknown_fallback_status: 'unknown_confirm_in_lease',
        },
      };
    });

    const batchCue = sanitizeClientCue(url.searchParams.get('client_cue') ?? body.client_cue);
    const evictionOptedIn = batchCue === 'eviction_friendly';
    const rotationSnapshot = assignBatchRotation(
      briefs.map((b: Record<string, unknown>) => ({
        id: String(b.pipeline_id || b.id || ''),
        admin_fee: b.admin_fee != null ? Number(b.admin_fee) : null,
        monthly_rent: b.monthly_rent != null ? Number(b.monthly_rent) : null,
        hoa_min_12mo: Boolean((b.source_commercial_facts as Record<string, unknown> | null)?.mentions_min_12mo_hoa_lease),
        source_no_evictions: Boolean((b.source_commercial_facts as Record<string, unknown> | null)?.mentions_no_evictions),
        verified_fact_count: typeof b.verified_fact_count === 'number' ? b.verified_fact_count : undefined,
      })),
      batchCue,
    );
    const visiblePresets = evictionOptedIn
      ? CLIENT_TERMS_PRESETS
      : CLIENT_TERMS_PRESETS.filter((p) => p.slug !== 'second_chance_eviction');
    const briefsWithRotation = briefs.map((b: Record<string, unknown>, i: number) => ({
      ...b,
      client_terms_presets: visiblePresets.map((p) => ({ slug: p.slug, name: p.name, description: p.description })),
      recommended_assignment: rotationSnapshot.assignments[i] || null,
      policy_registry: POLICY_REGISTRY,
    }));

    return permissiveJsonOk({
      ok: true,
      count: briefsWithRotation.length,
      client_cue: batchCue,
      eviction_opted_in: evictionOptedIn,
      policy_registry: POLICY_REGISTRY,
      policy_snapshot: rotationSnapshot,
      briefs: briefsWithRotation,
      brief: pipelineId ? briefsWithRotation[0] : undefined,
    }, req);
  }

  // ── 0H.2. PUBLISH-TIME LOCATION CONTEXT ENRICHMENT (Opt-in only — NEVER runs on import) ──
  if (action === 'enrich_location_context') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const pipelineId = safeStr(body.pipeline_id);
    const batchId = safeStr(body.batch_id);
    if (!pipelineId && !batchId) {
      return permissiveJsonErr(400, 'pipeline_id or batch_id is required', req);
    }
    if (!geoapifyKey) {
      return permissiveJsonErr(503, 'GEOAPIFY_API_KEY is not configured', req);
    }
    let lq = adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, lat, lng, county, neighborhood, location_details, public_context, field_provenance');
    lq = pipelineId ? lq.eq('id', pipelineId).limit(1) : lq.eq('batch_id', batchId!).limit(100);
    const { data: locRows, error: locErr } = await lq;
    if (locErr) return permissiveJsonErr(500, locErr.message, req);
    if (!locRows || locRows.length === 0) {
      return permissiveJsonErr(404, 'No matching pipeline properties found', req);
    }
    const enriched: Array<Record<string, unknown>> = [];
    for (const row of locRows as Array<Record<string, unknown>>) {
      const lat = safeFloat(row.lat);
      const lng = safeFloat(row.lng);
      if (lat == null || lng == null) {
        enriched.push({ pipeline_id: row.id, skipped: true, reason: 'missing_coordinates' });
        continue;
      }
      let nextCounty = safeStr(row.county);
      const curNbr = safeStr(row.neighborhood);
      let nextNbr = (curNbr && !/^\d{5}$/.test(curNbr)) ? curNbr : null;
      const locDet = (row.location_details && typeof row.location_details === 'object' && !Array.isArray(row.location_details))
        ? { ...(row.location_details as Record<string, unknown>) }
        : {};
      const pubCtx = (row.public_context && typeof row.public_context === 'object' && !Array.isArray(row.public_context))
        ? { ...(row.public_context as Record<string, unknown>) }
        : {};
      const fp = (row.field_provenance && typeof row.field_provenance === 'object' && !Array.isArray(row.field_provenance))
        ? { ...(row.field_provenance as Record<string, unknown>) }
        : {};

      try {
        const gRes = await fetch(
          `https://api.geoapify.com/v1/geocode/reverse?lat=${lat}&lon=${lng}&apiKey=${geoapifyKey}`,
          { signal: AbortSignal.timeout(4000) },
        );
        if (gRes.ok) {
          const gJson = await gRes.json();
          const props = gJson?.features?.[0]?.properties;
          if (props) {
            if (!nextCounty && props.county) nextCounty = String(props.county).trim();
            const candidateNbr = props.neighbourhood || props.neighborhood || props.suburb || props.district || props.city_district;
            if (!nextNbr && candidateNbr && !/^\d{5}$/.test(String(candidateNbr).trim())) {
              nextNbr = String(candidateNbr).trim();
            }
          }
        }
      } catch (_) {}

      const categories = 'commercial.supermarket,leisure.park,catering.restaurant,education.school,public_transport,healthcare';
      let nearbyPlaces: Array<Record<string, unknown>> = [];
      try {
        const pRes = await fetch(
          `https://api.geoapify.com/v2/places?categories=${encodeURIComponent(categories)}&filter=circle:${lng},${lat},3200&bias=proximity:${lng},${lat}&limit=24&apiKey=${geoapifyKey}`,
          { signal: AbortSignal.timeout(6000) },
        );
        if (pRes.ok) {
          const pJson = await pRes.json();
          const feats = Array.isArray(pJson?.features) ? pJson.features : [];
          const seenNames = new Set<string>();
          for (const f of feats) {
            const props = f?.properties || {};
            const name = safeStr(props.name);
            if (!name) continue;
            const norm = name.toLowerCase();
            if (seenNames.has(norm)) continue;
            seenNames.add(norm);
            const rawCats = Array.isArray(props.categories) ? props.categories.join(',') : String(props.categories || '');
            let category = 'nearby';
            if (/supermarket|grocery/i.test(rawCats)) category = 'grocery';
            else if (/park|leisure/i.test(rawCats)) category = 'park';
            else if (/school|education/i.test(rawCats)) category = 'school';
            else if (/restaurant|catering|cafe/i.test(rawCats)) category = 'dining';
            else if (/transport|transit|bus|rail/i.test(rawCats)) category = 'transit';
            else if (/healthcare|hospital|clinic|pharmacy/i.test(rawCats)) category = 'healthcare';
            const distM = Number(props.distance);
            const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
            nearbyPlaces.push({
              name,
              category,
              distance_m: Number.isFinite(distM) ? Math.round(distM) : null,
              distance_miles: Number.isFinite(distM) ? Math.round((distM / 1609.34) * 100) / 100 : null,
              lat: Number.isFinite(Number(coords[1])) ? Number(coords[1]) : null,
              lng: Number.isFinite(Number(coords[0])) ? Number(coords[0]) : null,
              address: safeStr(props.formatted) || null,
            });
          }
          nearbyPlaces.sort((a, b) => (Number(a.distance_m) || 999999) - (Number(b.distance_m) || 999999));
          nearbyPlaces = nearbyPlaces.slice(0, 18);
        }
      } catch (_) {}

      if (nextNbr) locDet.neighborhood = nextNbr;
      if (nextCounty) locDet.county = nextCounty;
      if (nearbyPlaces.length > 0) {
        locDet.nearby_places = nearbyPlaces;
        locDet.geoapify_enriched_at = new Date().toISOString();
      }
      pubCtx.location_enriched_at = new Date().toISOString();
      pubCtx.enrichment_stage = 'publish_time';
      fp.location_enrichment = { stage: 'publish_time', provider: 'geoapify', enriched_at: new Date().toISOString(), nearby_count: nearbyPlaces.length };

      await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .update({
          ...(nextCounty ? { county: nextCounty } : {}),
          ...(nextNbr ? { neighborhood: nextNbr } : {}),
          location_details: locDet,
          public_context: pubCtx,
          field_provenance: fp,
        })
        .eq('id', row.id);

      enriched.push({
        pipeline_id: row.id,
        neighborhood: nextNbr,
        county: nextCounty,
        nearby_count: nearbyPlaces.length,
      });
    }
    return permissiveJsonOk({ ok: true, count: enriched.length, enriched }, req);
  }

  // ── 0H.3. ONE-CALL PRE-PUBLISH ORCHESTRATOR (prepare_batch_for_publish) ───
  if (action === 'prepare_batch_for_publish') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const batchId = safeStr(body.batch_id);
    if (!batchId) return permissiveJsonErr(400, 'batch_id is required', req);
    const batchCue = sanitizeClientCue(body.client_cue);
    const runLocationEnrichment = body.run_location_enrichment !== false;
    const geoapifyKey = Deno.env.get('GEOAPIFY_API_KEY') || null;

    const { data: rows, error: rErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, batch_id, source, source_listing_id, source_url, status, title, address, city, state, zip, county, neighborhood, lat, lng, property_type, bedrooms, bathrooms, half_bathrooms, square_footage, year_built, lot_size_sqft, monthly_rent, original_monthly_rent, admin_fee, hoa_fee, hoa_fee_frequency, heating_type, cooling_type, laundry_type, parking, garage_spaces, ev_charging, appliances, flooring, utilities_included, structural_details, utility_details, financial_details, location_details, public_context, field_provenance, original_description, description, missing_detail_stage, is_dual_listed, source_commercial_facts, maintenance_profile, maintenance_facts_raw')
      .eq('batch_id', batchId)
      .order('folder_serial', { ascending: true })
      .limit(100);
    if (rErr) return permissiveJsonErr(500, rErr.message, req);
    if (!rows || rows.length === 0) return permissiveJsonErr(404, 'No matching pipeline properties found', req);

    const locResults: Record<string, { enriched: boolean; neighborhood: string | null; county: string | null; nearby_count: number }> = {};
    if (runLocationEnrichment && geoapifyKey) {
      for (const row of rows as Array<Record<string, unknown>>) {
        const lat = safeFloat(row.lat);
        const lng = safeFloat(row.lng);
        const curNbr = safeStr(row.neighborhood);
        const hasRealNbr = Boolean(curNbr && !/^\d{5}$/.test(curNbr));
        const curLoc = (row.location_details && typeof row.location_details === 'object' && !Array.isArray(row.location_details))
          ? { ...(row.location_details as Record<string, unknown>) }
          : {};
        const hasNearby = Array.isArray(curLoc.nearby_places) && curLoc.nearby_places.length > 0;
        if (lat == null || lng == null || (hasRealNbr && hasNearby && safeStr(row.county))) {
          locResults[String(row.id)] = {
            enriched: false,
            neighborhood: hasRealNbr ? curNbr : null,
            county: safeStr(row.county) || null,
            nearby_count: hasNearby ? (curLoc.nearby_places as unknown[]).length : 0,
          };
          continue;
        }
        let nextCounty = safeStr(row.county);
        let nextNbr = hasRealNbr ? curNbr : null;
        try {
          const gRes = await fetch(
            `https://api.geoapify.com/v1/geocode/reverse?lat=${lat}&lon=${lng}&apiKey=${geoapifyKey}`,
            { signal: AbortSignal.timeout(4000) },
          );
          if (gRes.ok) {
            const gJson = await gRes.json();
            const props = gJson?.features?.[0]?.properties;
            if (props) {
              if (!nextCounty && props.county) nextCounty = String(props.county).trim();
              const cand = props.neighbourhood || props.neighborhood || props.suburb || props.district || props.city_district;
              if (!nextNbr && cand && !/^\d{5}$/.test(String(cand).trim())) nextNbr = String(cand).trim();
            }
          }
        } catch (_) {}
        let nearbyPlaces: Array<Record<string, unknown>> = hasNearby ? (curLoc.nearby_places as Array<Record<string, unknown>>) : [];
        if (!hasNearby) {
          try {
            const cats = 'commercial.supermarket,leisure.park,catering.restaurant,education.school,public_transport,healthcare';
            const pRes = await fetch(
              `https://api.geoapify.com/v2/places?categories=${encodeURIComponent(cats)}&filter=circle:${lng},${lat},3200&bias=proximity:${lng},${lat}&limit=24&apiKey=${geoapifyKey}`,
              { signal: AbortSignal.timeout(6000) },
            );
            if (pRes.ok) {
              const pJson = await pRes.json();
              const seen = new Set<string>();
              const built: Array<Record<string, unknown>> = [];
              for (const f of Array.isArray(pJson?.features) ? pJson.features : []) {
                const props = f?.properties || {};
                const name = safeStr(props.name);
                if (!name || seen.has(name.toLowerCase())) continue;
                seen.add(name.toLowerCase());
                const rc = Array.isArray(props.categories) ? props.categories.join(',') : String(props.categories || '');
                let category = 'nearby';
                if (/supermarket|grocery/i.test(rc)) category = 'grocery';
                else if (/park|leisure/i.test(rc)) category = 'park';
                else if (/school|education/i.test(rc)) category = 'school';
                else if (/restaurant|catering|cafe/i.test(rc)) category = 'dining';
                else if (/transport|transit|bus|rail/i.test(rc)) category = 'transit';
                else if (/healthcare|hospital|clinic|pharmacy/i.test(rc)) category = 'healthcare';
                const distM = Number(props.distance);
                const coords = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
                built.push({
                  name,
                  category,
                  distance_m: Number.isFinite(distM) ? Math.round(distM) : null,
                  distance_miles: Number.isFinite(distM) ? Math.round((distM / 1609.34) * 100) / 100 : null,
                  lat: Number.isFinite(Number(coords[1])) ? Number(coords[1]) : null,
                  lng: Number.isFinite(Number(coords[0])) ? Number(coords[0]) : null,
                  address: safeStr(props.formatted) || null,
                });
              }
              built.sort((a, b) => (Number(a.distance_m) || 999999) - (Number(b.distance_m) || 999999));
              nearbyPlaces = built.slice(0, 18);
            }
          } catch (_) {}
        }
        if (nextNbr) curLoc.neighborhood = nextNbr;
        if (nextCounty) curLoc.county = nextCounty;
        if (nearbyPlaces.length > 0) {
          curLoc.nearby_places = nearbyPlaces;
          curLoc.geoapify_enriched_at = new Date().toISOString();
        }
        const curPub = (row.public_context && typeof row.public_context === 'object' && !Array.isArray(row.public_context))
          ? { ...(row.public_context as Record<string, unknown>) }
          : {};
        curPub.location_enriched_at = new Date().toISOString();
        curPub.enrichment_stage = 'publish_time';
        await adminClient.schema('pipeline').from('pipeline_properties').update({
          ...(nextCounty ? { county: nextCounty } : {}),
          ...(nextNbr ? { neighborhood: nextNbr } : {}),
          location_details: curLoc,
          public_context: curPub,
        }).eq('id', row.id);
        row.county = nextCounty;
        row.neighborhood = nextNbr;
        row.location_details = curLoc;
        locResults[String(row.id)] = { enriched: true, neighborhood: nextNbr, county: nextCounty, nearby_count: nearbyPlaces.length };
      }
    }

    const OPENING_HOOKS = [
      'lead_with_yard_or_lot',
      'lead_with_kitchen_or_layout',
      'lead_with_neighborhood_and_commute',
      'lead_with_updates_or_finishes',
      'lead_with_garage_or_parking',
      'lead_with_primary_suite_or_bedrooms',
      'lead_with_utility_simplicity',
      'lead_with_street_or_block',
    ];
    const FORMAT_SHAPES = [
      'single_compact_paragraph',
      'two_short_paragraphs',
      'intro_plus_4_bullets_and_close',
      'three_uneven_paragraphs',
      'one_medium_paragraph_and_short_close',
      'two_medium_conversational_paragraphs',
    ];

    const briefs = (rows as Array<Record<string, unknown>>).map((row) => {
      const rawNbr = safeStr(row.neighborhood);
      const isBareZip = Boolean(rawNbr && /^\d{5}$/.test(rawNbr));
      const ld = (row.location_details && typeof row.location_details === 'object') ? (row.location_details as Record<string, unknown>) : {};
      const missing: string[] = [];
      if (!safeInt(row.square_footage)) missing.push('square_footage');
      if (!safeInt(row.year_built)) missing.push('year_built');
      if (!safeInt(row.lot_size_sqft)) missing.push('lot_size_sqft');
      if (!rawNbr || isBareZip) missing.push('neighborhood');
      if (!safeStr(ld.school_district)) missing.push('school_district');
      if (!Array.isArray(ld.schools) || ld.schools.length === 0) missing.push('schools');
      if (!Array.isArray(ld.nearby_places) || ld.nearby_places.length === 0) missing.push('nearby_places');
      if (!Array.isArray(row.appliances) || row.appliances.length === 0) missing.push('appliances');
      if (!Array.isArray(row.flooring) || row.flooring.length === 0) missing.push('flooring');
      if (!safeStr(row.heating_type)) missing.push('heating_type');
      if (!safeStr(row.cooling_type)) missing.push('cooling_type');
      if (!safeStr(row.laundry_type)) missing.push('laundry_type');
      if (!safeStr(row.parking)) missing.push('parking');
      if (!Array.isArray(row.utilities_included) || row.utilities_included.length === 0) missing.push('utilities_included');
      const origDesc = safeStr(row.original_description || row.description) || '';
      if (origDesc.length < 150) missing.push('full_original_description');
      const facts = (row.source_commercial_facts && typeof row.source_commercial_facts === 'object')
        ? (row.source_commercial_facts as Record<string, unknown>)
        : extractSourceCommercialFacts(row);
      const evictionConflict = Boolean(
        facts.mentions_no_evictions ||
        /no\s+(?:prior\s+|recent\s+)?(?:felon(?:y|ies)\s+or\s+)?eviction|no\s+broken\s+lease/i.test(origDesc),
      );
      return {
        pipeline_id: row.id,
        address: row.address,
        city: row.city,
        state: row.state,
        zip: row.zip,
        county: row.county,
        neighborhood: isBareZip ? null : rawNbr,
        source_url: row.source_url,
        property_type: row.property_type,
        bedrooms: row.bedrooms,
        bathrooms: row.bathrooms,
        square_footage: row.square_footage,
        year_built: row.year_built,
        lot_size_sqft: row.lot_size_sqft,
        monthly_rent: row.monthly_rent,
        original_monthly_rent: row.original_monthly_rent,
        admin_fee: row.admin_fee,
        missing_detail_stage: Boolean(row.missing_detail_stage),
        missing_verification_fields: missing,
        verified_fact_count: 15 - missing.length,
        eviction_source_conflict: evictionConflict,
        source_commercial_facts: facts,
        location_enrichment: locResults[String(row.id)] || null,
        local_anchors: Array.isArray(ld.nearby_places) ? (ld.nearby_places as Array<Record<string, unknown>>).slice(0, 6).map((p) => ({ name: p.name, category: p.category, distance_miles: p.distance_miles })) : [],
        original_description: origDesc || null,
      };
    });

    const rotation = assignBatchRotation(
      briefs.map((b) => ({
        id: String(b.pipeline_id),
        admin_fee: b.admin_fee != null ? Number(b.admin_fee) : null,
        monthly_rent: b.monthly_rent != null ? Number(b.monthly_rent) : null,
        hoa_min_12mo: Boolean((b.source_commercial_facts as Record<string, unknown> | null)?.mentions_min_12mo_hoa_lease),
        source_no_evictions: Boolean(b.eviction_source_conflict),
        verified_fact_count: b.verified_fact_count,
      })),
      batchCue,
    );

    const styleSheet = briefs.map((b, idx) => {
      const a = rotation.assignments[idx];
      const anchor = b.local_anchors[idx % Math.max(1, b.local_anchors.length)] || null;
      return {
        pipeline_id: b.pipeline_id,
        address: b.address,
        opening_hook: OPENING_HOOKS[idx % OPENING_HOOKS.length],
        paragraph_format: FORMAT_SHAPES[idx % FORMAT_SHAPES.length],
        writer_voice: a?.writer_persona?.id || null,
        word_count_band: a?.word_count_band || null,
        anchor_place: anchor ? `${anchor.name} (${anchor.category})` : null,
        deposit_policy: a?.deposit_policy || null,
        move_in_special_config: a?.move_in_special_config || null,
        second_chance_mention_in_description: Boolean(a?.second_chance_mention_in_description),
        second_chance_line: a?.second_chance_line || null,
        recommended_action: a?.recommended_action || 'ready',
      };
    });

    const incompleteIds = briefs.filter((b) => b.missing_verification_fields.includes('full_original_description') || b.missing_detail_stage || b.missing_verification_fields.length >= 6).map((b) => b.pipeline_id);
    const conflictIds = briefs.filter((b) => b.eviction_source_conflict && batchCue === 'eviction_friendly').map((b) => b.pipeline_id);
    const locationAudit = (rows as Array<Record<string, unknown>>).map((row) => {
      const pid = String(row.id);
      const flags: string[] = [];
      const lat = safeFloat(row.lat);
      const lng = safeFloat(row.lng);
      if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
        flags.push('missing_or_invalid_coords');
      }
      const nbr = safeStr(row.neighborhood) || '';
      const city = (safeStr(row.city) || '').toLowerCase();
      const ld = (row.location_details && typeof row.location_details === 'object')
        ? (row.location_details as Record<string, unknown>)
        : {};
      const ldNbr = safeStr(ld.neighborhood) || '';
      if (/^\d{5}$/.test(nbr) || /^\d{5}$/.test(ldNbr)) flags.push('neighborhood_is_zip');
      if (nbr && city && nbr.toLowerCase() === city) flags.push('neighborhood_equals_city');
      if (nbr && /\b(corridor|enclave|area|district\s+unverified)\b|^(northwest|northeast|southwest|southeast)\s+[a-z\s]+city$/i.test(nbr)) {
        flags.push('neighborhood_generic');
      }
      if (/chrisholm/i.test(nbr) || /chrisholm/i.test(ldNbr)) flags.push('neighborhood_typo_chrisholm');
      if (!nbr) flags.push('neighborhood_missing');
      const places = Array.isArray(ld.nearby_places) ? ld.nearby_places : [];
      if (places.length === 0) flags.push('nearby_places_missing');
      return { pipeline_id: pid, ok: flags.length === 0, flags };
    });
    const locationFlaggedIds = locationAudit.filter((a) => !a.ok).map((a) => a.pipeline_id);

    return permissiveJsonOk({
      ok: true,
      batch_id: batchId,
      client_cue: batchCue,
      policy_registry_version: POLICY_REGISTRY.version,
      count: briefs.length,
      location_enrichment_ran: Boolean(runLocationEnrichment && geoapifyKey),
      incomplete_pipeline_ids: incompleteIds,
      eviction_conflict_pipeline_ids: conflictIds,
      location_flagged_pipeline_ids: locationFlaggedIds,
      location_audit: locationAudit,
      style_sheet: styleSheet,
      policy_snapshot: rotation,
      briefs,
    }, req);
  }

  // ── 0I. APPLY VERIFIED ENRICHMENT (AI / Operator Refill & Evidence Lock) ───
  if (action === 'apply_verified_enrichment') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const pipelineId = safeStr(body.pipeline_id);
    if (!pipelineId) return permissiveJsonErr(400, 'pipeline_id is required', req);

    const verifiedFieldsRaw = body.verified_fields;
    if (!verifiedFieldsRaw || typeof verifiedFieldsRaw !== 'object' || Array.isArray(verifiedFieldsRaw)) {
      return permissiveJsonErr(400, 'verified_fields object is required', req);
    }

    const { data: row, error: fetchErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('*')
      .eq('id', pipelineId)
      .maybeSingle();

    if (fetchErr) return permissiveJsonErr(500, fetchErr.message, req);
    if (!row) return permissiveJsonErr(404, 'Pipeline listing not found', req);

    const r = { ...(row as Record<string, unknown>) };
    const fp = (r.field_provenance && typeof r.field_provenance === 'object' && !Array.isArray(r.field_provenance))
      ? { ...(r.field_provenance as Record<string, unknown>) }
      : {};
    const existingVerMap = (fp.field_verification_status && typeof fp.field_verification_status === 'object' && !Array.isArray(fp.field_verification_status))
      ? { ...(fp.field_verification_status as Record<string, any>) }
      : {};

    const sd = (r.structural_details && typeof r.structural_details === 'object' && !Array.isArray(r.structural_details))
      ? { ...(r.structural_details as Record<string, unknown>) }
      : {};
    const ud = (r.utility_details && typeof r.utility_details === 'object' && !Array.isArray(r.utility_details))
      ? { ...(r.utility_details as Record<string, unknown>) }
      : {};

    const allowWithoutQuote = body.allow_without_quote === true && (authActor !== 'secret' || body.operator_manual_edit === true);
    const forceOverwriteOperator = body.force_overwrite_operator === true;
    const verifiedBy = safeStr(body.verified_by) || authActor;
    const nowIso = new Date().toISOString();

    const appliedSlots: string[] = [];
    const skippedLocked: string[] = [];

    for (const [slotKey, rawEntry] of Object.entries(verifiedFieldsRaw as Record<string, unknown>)) {
      if (!slotKey) continue;
      const prevEntry = existingVerMap[slotKey];
      if (prevEntry?.status === 'operator_verified' && !forceOverwriteOperator) {
        const incomingStatus = typeof rawEntry === 'object' && rawEntry && 'status' in rawEntry
          ? String((rawEntry as Record<string, unknown>).status || '')
          : '';
        if (incomingStatus !== 'operator_verified') {
          skippedLocked.push(slotKey);
          continue;
        }
      }

      const entryObj: Record<string, unknown> =
        rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)
          ? (rawEntry as Record<string, unknown>)
          : {
              value: rawEntry === 'unknown_confirm_in_lease' || rawEntry === 'confirmed_absent' ? null : rawEntry,
              status: rawEntry === 'unknown_confirm_in_lease'
                ? 'unknown_confirm_in_lease'
                : rawEntry === 'confirmed_absent'
                  ? 'confirmed_absent'
                  : 'operator_verified',
            };

      const rawStatus = String(entryObj.status || 'ai_inferred').trim() as FieldVerifyStatus;
      const status: FieldVerifyStatus = VALID_VERIFY_STATUSES.has(rawStatus) ? rawStatus : 'ai_inferred';
      const evidenceQuote = safeStr(entryObj.evidence_quote ?? entryObj.quote);

      // Require evidence_quote when AI claims a positive inferred or verified fact
      if ((status === 'ai_inferred' || status === 'operator_verified') && !allowWithoutQuote) {
        if (!evidenceQuote || evidenceQuote.length < 4) {
          return permissiveJsonErr(
            400,
            `evidence_quote (at least 4 chars) is required for "${slotKey}" when status is "${status}". Use status "unknown_confirm_in_lease" if the source omits this detail.`,
            req,
          );
        }
      }

      const val = entryObj.value ?? null;
      existingVerMap[slotKey] = {
        value: val,
        status,
        evidence_quote: evidenceQuote || null,
        source_ref: safeStr(entryObj.source_ref) || 'ai_verified_enrichment',
        party: safeStr(entryObj.party) || null,
        frequency: safeStr(entryObj.frequency) || null,
        notes: safeStr(entryObj.notes) || null,
        verified_by: verifiedBy,
        verified_at: nowIso,
      };
      appliedSlots.push(slotKey);

      // Sync verified scalar/structured fields back into pipeline columns (preserving invariants!)
      if (status !== 'unknown_confirm_in_lease') {
        switch (slotKey) {
          case 'heating_type':
          case 'hvac_heating':
            r.heating_type = status === 'confirmed_absent' ? null : safeStr(val);
            break;
          case 'cooling_type':
          case 'hvac_cooling':
            r.cooling_type = status === 'confirmed_absent' ? null : safeStr(val);
            if (r.cooling_type && /central/i.test(String(r.cooling_type))) r.has_central_air = true;
            break;
          case 'laundry_type':
            r.laundry_type = status === 'confirmed_absent' ? null : safeStr(val);
            break;
          case 'parking':
            r.parking = status === 'confirmed_absent' ? null : safeStr(val);
            break;
          case 'garage_spaces':
            r.garage_spaces = safeInt(val);
            break;
          case 'ev_charging':
            r.ev_charging = status === 'confirmed_absent' ? null : safeStr(val);
            break;
          case 'property_type':
            r.property_type = normalizePropType(val) || r.property_type;
            break;
          case 'bedrooms':
            r.bedrooms = safeInt(val) ?? r.bedrooms;
            break;
          case 'bathrooms':
            r.bathrooms = safeFloat(val) ?? r.bathrooms;
            r.total_bathrooms = r.bathrooms;
            break;
          case 'half_bathrooms':
            r.half_bathrooms = safeInt(val);
            break;
          case 'square_footage':
            r.square_footage = safeInt(val) ?? r.square_footage;
            break;
          case 'year_built':
            r.year_built = safeInt(val) ?? r.year_built;
            break;
          case 'hoa_fee':
            r.hoa_fee = safeInt(val);
            break;
          case 'hoa_fee_frequency':
            r.hoa_fee_frequency = sanitizeHoaFeeFrequency(val);
            break;
          case 'monthly_rent': {
            const nextRent = safeInt(val);
            if (nextRent && nextRent > 0) {
              r.monthly_rent = nextRent;
              const hasCustomDepPolicy = Boolean(r.deposit_policy && typeof r.deposit_policy === 'object');
              if (!hasCustomDepPolicy && (r.security_deposit == null || Number(r.security_deposit) < 0)) {
                r.security_deposit = nextRent;
              } else if (hasCustomDepPolicy) {
                const effDep = computeEffectiveDeposit(nextRent, sanitizeDepositPolicy(r.deposit_policy), r.security_deposit as number | null);
                if (effDep !== null) r.security_deposit = effDep;
              }
              if ((r.original_monthly_rent == null || r.is_dual_listed === true) && body.live_rental_verified === true) {
                r.original_monthly_rent = nextRent;
              }
            }
            break;
          }
          case 'appliances':
            if (Array.isArray(val)) r.appliances = JSON.stringify(val.map((x) => String(x || '').trim()).filter(Boolean));
            else if (typeof val === 'string') r.appliances = val.startsWith('[') ? val : JSON.stringify(val.split(',').map((x) => x.trim()).filter(Boolean));
            break;
          case 'utilities_included':
            if (Array.isArray(val)) r.utilities_included = JSON.stringify(val.map((x) => String(x || '').trim()).filter(Boolean));
            else if (typeof val === 'string') r.utilities_included = val.startsWith('[') ? val : JSON.stringify(val.split(',').map((x) => x.trim()).filter(Boolean));
            break;
          case 'water_supply':
          case 'water_source':
            ud.water_source = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'sewer_type':
          case 'sewer':
            ud.sewer = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'electric_service':
          case 'electric':
            ud.electric = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'gas_service':
          case 'gas':
            ud.gas = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'roof':
            sd.roof = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'foundation':
            sd.foundation_details = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          case 'fencing':
            sd.fencing = status === 'confirmed_absent' ? null : (val ?? null);
            break;
          default:
            break;
        }
      }
    }

    // Re-clean exterior vs interior misclassifications & preserve invariants
    if (sd.exterior_features) {
      const cleanedExt = cleanMisclassifiedExteriorFeatures(sd.exterior_features, sd.interior_features);
      if (cleanedExt.moved.length > 0) {
        sd.exterior_features = cleanedExt.exterior.length ? cleanedExt.exterior : null;
        sd.interior_features = cleanedExt.interior.length ? cleanedExt.interior : null;
      }
    }

    r.structural_details = sd;
    r.utility_details = ud;
    const feeDisplay = sanitizeApplicationFeeDisplay(body.application_fee_display ?? r.application_fee_display);
    r.application_fee_display = feeDisplay;
    // Non-waivable $50 application fee per applicant on every property
    r.application_fee = STANDARD_APPLICATION_FEE;
    const enrichCue = sanitizeClientCue(body.client_cue);
    const depPolicy = body.deposit_policy !== undefined ? sanitizeDepositPolicy(body.deposit_policy) : sanitizeDepositPolicy(r.deposit_policy);
    if (body.deposit_policy !== undefined) r.deposit_policy = depPolicy;
    if (body.move_in_special_config !== undefined) r.move_in_special_config = sanitizeMoveInSpecialConfig(body.move_in_special_config);
    if (body.screening_policy !== undefined) {
      const sp = sanitizeScreeningPolicy(body.screening_policy);
      if (sp && enrichCue !== 'eviction_friendly' && sp.tier !== 'second_chance_eviction') {
        delete sp.eviction_policy;
        delete sp.broken_lease_policy;
      }
      r.screening_policy = sp;
    }
    if (body.benefit_summary !== undefined) r.benefit_summary = safeStr(body.benefit_summary) ? safeStr(body.benefit_summary)!.slice(0, 200) : null;
    if (body.minimum_lease_months !== undefined) r.minimum_lease_months = safeInt(body.minimum_lease_months);
    const hasExplicitDep = r.security_deposit !== null && r.security_deposit !== undefined && Number.isFinite(Number(r.security_deposit)) && Number(r.security_deposit) >= 0;
    if (depPolicy) {
      const effDep = computeEffectiveDeposit(
        r.monthly_rent ? Number(r.monthly_rent) : null,
        depPolicy,
        hasExplicitDep ? Number(r.security_deposit) : null,
      );
      if (effDep !== null) r.security_deposit = effDep;
    } else if (!hasExplicitDep && r.monthly_rent) {
      r.security_deposit = r.monthly_rent;
    }
    const sourceFacts = extractSourceCommercialFacts(r);
    r.source_commercial_facts = sourceFacts;

    // Rebuild deterministic profile, then overlay locked verified slots
    const extracted = extractMaintenanceProfile(r);
    const profile: MaintenanceProfile = extracted.profile;

    const applyFactOverlay = (slot: string, cur: any) => {
      const v = existingVerMap[slot];
      if (!v) return cur;
      return {
        value: v.status === 'unknown_confirm_in_lease'
          ? 'Confirm in lease'
          : v.status === 'confirmed_absent'
            ? 'Not present'
            : (typeof v.value === 'string' || typeof v.value === 'number' || typeof v.value === 'boolean' ? String(v.value) : (cur?.value ?? 'Verified')),
        source: v.source_ref || 'ai_verified_enrichment',
        quote: v.evidence_quote || cur?.quote || null,
        status: v.status,
        verified_by: v.verified_by,
        verified_at: v.verified_at,
      };
    };

    const applyUpkeepOverlay = (slot: string, cur: any) => {
      const v = existingVerMap[slot];
      if (!v) return cur;
      const party = (v.party || (typeof v.value === 'string' && ['tenant', 'landlord', 'shared', 'hoa', 'n/a', 'unknown'].includes(v.value.toLowerCase()) ? v.value.toLowerCase() : 'unknown')) as any;
      return {
        party,
        notes: v.notes || cur?.notes || null,
        quote: v.evidence_quote || cur?.quote || null,
        status: v.status,
      };
    };

    profile.systems.hvac_heating = applyFactOverlay('hvac_heating', applyFactOverlay('heating_type', profile.systems.hvac_heating));
    profile.systems.hvac_cooling = applyFactOverlay('hvac_cooling', applyFactOverlay('cooling_type', profile.systems.hvac_cooling));
    profile.systems.water_heater = applyFactOverlay('water_heater', profile.systems.water_heater);
    profile.systems.water_softener_filtration = applyFactOverlay('water_softener_filtration', profile.systems.water_softener_filtration);
    profile.exterior_envelope.sprinklers_irrigation = applyFactOverlay('sprinklers_irrigation', profile.exterior_envelope.sprinklers_irrigation);

    if (existingVerMap.hvac_filter_responsibility) {
      const hv = existingVerMap.hvac_filter_responsibility;
      const party = (hv.party || (typeof hv.value === 'string' && ['tenant', 'landlord', 'program', 'unknown'].includes(hv.value.toLowerCase()) ? hv.value.toLowerCase() : 'unknown')) as any;
      profile.systems.hvac_filter_responsibility = {
        party,
        frequency: hv.frequency || profile.systems.hvac_filter_responsibility?.frequency || null,
        notes: hv.notes || profile.systems.hvac_filter_responsibility?.notes || null,
        quote: hv.evidence_quote || profile.systems.hvac_filter_responsibility?.quote || null,
        status: hv.status,
      };
    }

    profile.upkeep_responsibilities.lawn_care = applyUpkeepOverlay('lawn_care', profile.upkeep_responsibilities.lawn_care);
    profile.upkeep_responsibilities.snow_removal = applyUpkeepOverlay('snow_removal', profile.upkeep_responsibilities.snow_removal);
    profile.upkeep_responsibilities.pest_control = applyUpkeepOverlay('pest_control', profile.upkeep_responsibilities.pest_control);
    profile.upkeep_responsibilities.pool_spa_care = applyUpkeepOverlay('pool_spa_care', profile.upkeep_responsibilities.pool_spa_care);
    profile.upkeep_responsibilities.gutter_cleaning = applyUpkeepOverlay('gutter_cleaning', profile.upkeep_responsibilities.gutter_cleaning);

    if (existingVerMap.resident_benefits_package_fee) {
      const feeNum = safeFloat(existingVerMap.resident_benefits_package_fee.value);
      if (feeNum !== null) profile.recurring_programs.resident_benefits_package_fee = feeNum;
    }
    if (existingVerMap.safety_features && Array.isArray(existingVerMap.safety_features.value)) {
      profile.condition_and_safety.safety_features = Array.from(new Set([
        ...profile.condition_and_safety.safety_features,
        ...(existingVerMap.safety_features.value as string[]).map((x) => String(x).trim()).filter(Boolean),
      ]));
    }
    if (existingVerMap.recent_updates && Array.isArray(existingVerMap.recent_updates.value)) {
      profile.condition_and_safety.recent_updates = Array.from(new Set([
        ...profile.condition_and_safety.recent_updates,
        ...(existingVerMap.recent_updates.value as string[]).map((x) => String(x).trim()).filter(Boolean),
      ]));
    }

    // Recompute non-rigid verification_summary
    const missingSlots: string[] = [];
    if (!profile.systems.hvac_heating && !existingVerMap.hvac_heating && !existingVerMap.heating_type) missingSlots.push('hvac_heating');
    if (!profile.systems.hvac_cooling && !existingVerMap.hvac_cooling && !existingVerMap.cooling_type) missingSlots.push('hvac_cooling');
    if (!profile.systems.hvac_filter_responsibility && !existingVerMap.hvac_filter_responsibility) missingSlots.push('hvac_filter_responsibility');
    if (!profile.upkeep_responsibilities.lawn_care && !existingVerMap.lawn_care) missingSlots.push('lawn_care');
    if (!profile.upkeep_responsibilities.pest_control && !existingVerMap.pest_control) missingSlots.push('pest_control');
    if (!profile.systems.water_supply && !existingVerMap.water_supply) missingSlots.push('water_supply');
    if (!profile.systems.sewer_type && !existingVerMap.sewer_type) missingSlots.push('sewer_type');
    if (!profile.upkeep_responsibilities.appliance_repair.included_appliances.length && !profile.upkeep_responsibilities.appliance_repair.tenant_supplied.length && !existingVerMap.appliances) {
      missingSlots.push('appliances');
    }

    const verifiedCount = Object.values(existingVerMap).filter((v: any) =>
      v && ['operator_verified', 'ai_inferred', 'unknown_confirm_in_lease', 'confirmed_absent'].includes(v.status)
    ).length;
    const conflictCount = Array.isArray(r.verification_conflicts) ? (r.verification_conflicts as unknown[]).length : 0;

    profile.verification_summary = {
      verified_fields: verifiedCount,
      unverified_fields: missingSlots.length,
      conflicts: conflictCount,
      missing_maintenance_slots: missingSlots,
      ready_to_publish: body.mark_ready === true || (missingSlots.length === 0 && conflictCount === 0) || verifiedCount > 0,
    };

    fp.field_verification_status = existingVerMap;
    fp.last_enrichment_at = nowIso;
    fp.last_enriched_by = verifiedBy;

    const ctx = computePublicContextFlags(r);
    const snapHash = computeSourceSnapshotHash(r);
    const qScore = qualityScore(r);
    const mFields = missingFields(r);

    const updateFields: Record<string, unknown> = {
      heating_type: r.heating_type,
      cooling_type: r.cooling_type,
      laundry_type: r.laundry_type,
      has_central_air: r.has_central_air,
      parking: r.parking,
      garage_spaces: r.garage_spaces,
      ev_charging: r.ev_charging,
      property_type: r.property_type,
      bedrooms: r.bedrooms,
      bathrooms: r.bathrooms,
      half_bathrooms: r.half_bathrooms,
      total_bathrooms: r.total_bathrooms,
      square_footage: r.square_footage,
      year_built: r.year_built,
      hoa_fee: r.hoa_fee,
      hoa_fee_frequency: r.hoa_fee_frequency,
      monthly_rent: r.monthly_rent,
      original_monthly_rent: r.original_monthly_rent,
      security_deposit: r.security_deposit,
      application_fee: r.application_fee,
      application_fee_display: r.application_fee_display,
      deposit_policy: r.deposit_policy ?? null,
      move_in_special_config: r.move_in_special_config ?? null,
      screening_policy: r.screening_policy ?? null,
      benefit_summary: r.benefit_summary ?? null,
      minimum_lease_months: r.minimum_lease_months ?? null,
      source_commercial_facts: r.source_commercial_facts ?? null,
      appliances: r.appliances,
      utilities_included: r.utilities_included,
      structural_details: sd,
      utility_details: ud,
      maintenance_profile: profile,
      maintenance_facts_raw: extracted.facts_raw,
      missing_detail_stage: body.clear_missing_detail_stage === true ? false : Boolean(r.missing_detail_stage),
      field_provenance: fp,
      public_context: ctx,
      source_snapshot_hash: snapHash,
      data_quality_score: qScore,
      missing_fields: mFields,
      updated_at: nowIso,
    };

    if (body.mark_edited !== false && r.status === 'scraped') {
      updateFields.status = 'edited';
    }

    const { error: updErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .update(updateFields)
      .eq('id', pipelineId);

    if (updErr) return permissiveJsonErr(500, updErr.message, req);

    return permissiveJsonOk({
      ok: true,
      pipeline_id: pipelineId,
      applied_slots: appliedSlots,
      skipped_locked: skippedLocked,
      verification_summary: profile.verification_summary,
      data_quality_score: qScore,
      maintenance_profile: profile,
    }, req);
  }

  // ── 0J. PUBLISH READINESS CHECK (Non-Rigid Pre-Publish Gate) ───────────────
  if (action === 'publish_readiness_check' || (req.method === 'GET' && actionFromQuery === 'publish_readiness_check')) {
    const pipelineId = safeStr(body.pipeline_id) || safeStr(url.searchParams.get('pipeline_id'));
    const batchId = safeStr(body.batch_id) || safeStr(url.searchParams.get('batch_id'));
    if (!pipelineId && !batchId) return permissiveJsonErr(400, 'pipeline_id or batch_id is required', req);

    let q = adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, title, address, city, state, zip, monthly_rent, bedrooms, bathrooms, original_image_urls, local_image_paths, missing_detail_stage, is_dual_listed, rental_eligibility_status, maintenance_profile, verification_conflicts, validation_status, needs_review, review_reason, pricing_status');
    q = pipelineId ? q.eq('id', pipelineId).limit(1) : q.eq('batch_id', batchId!).limit(100);

    const { data: rows, error: qErr } = await q;
    if (qErr) return permissiveJsonErr(500, qErr.message, req);
    if (!rows || rows.length === 0) return permissiveJsonErr(404, 'No matching pipeline properties found', req);

    const reports = rows.map((row: any) => {
      const blockers: string[] = [];
      const warnings: string[] = [];
      if (!safeStr(row.address) || !safeStr(row.city) || !safeStr(row.state) || !safeStr(row.zip)) blockers.push('missing_address_fields');
      if (!row.monthly_rent || Number(row.monthly_rent) <= 0) blockers.push('missing_monthly_rent');
      if (row.bedrooms == null || row.bathrooms == null) blockers.push('missing_beds_or_baths');
      const photos = parseImageEntries(row.local_image_paths).length ? parseImageEntries(row.local_image_paths) : parseImageEntries(row.original_image_urls);
      if (photos.length === 0) blockers.push('no_photos');
      if (row.needs_review === true || String(row.validation_status || '') === 'rejected') {
        blockers.push(`validation:${row.review_reason || row.validation_status}`);
      }
      if (['held_out_of_range', 'error'].includes(String(row.pricing_status || ''))) {
        blockers.push(`pricing:${row.pricing_status}`);
      }

      if (row.missing_detail_stage === true) {
        warnings.push('missing_detail_stage: search-only import should be enriched or verified before publish');
      }
      if (row.is_dual_listed === true) {
        warnings.push('dual_listed_verify_rent: FOR_SALE + rental signal will be live-verified on Zillow at publish time');
      }
      const verSummary = row.maintenance_profile?.verification_summary || {};
      const missingSlots = Array.isArray(verSummary.missing_maintenance_slots) ? verSummary.missing_maintenance_slots : [];

      return {
        pipeline_id: row.id,
        title: row.title,
        ready: blockers.length === 0,
        blockers,
        warnings,
        missing_maintenance_slots: missingSlots,
        verification_summary: verSummary,
      };
    });

    return permissiveJsonOk({
      ok: true,
      all_ready: reports.every((r) => r.ready),
      reports,
      report: pipelineId ? reports[0] : undefined,
    }, req);
  }

  // ── 0J2. CHECK TERMS CONFLICTS (Non-Contradiction Guard) ──────────────────
  if (action === 'check_terms_conflicts') {
    const pipelineId = safeStr(body.pipeline_id) || safeStr(url.searchParams.get('pipeline_id'));
    if (!pipelineId) return permissiveJsonErr(400, 'pipeline_id is required', req);
    const { data: row, error: rowErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('*')
      .eq('id', pipelineId)
      .maybeSingle();
    if (rowErr) return permissiveJsonErr(500, rowErr.message, req);
    if (!row) return permissiveJsonErr(404, 'Pipeline listing not found', req);

    const sourceFacts = (row as Record<string, unknown>).source_commercial_facts
      ? ((row as Record<string, unknown>).source_commercial_facts as ReturnType<typeof extractSourceCommercialFacts>)
      : extractSourceCommercialFacts(row as Record<string, unknown>);
    const depPolicy = body.deposit_policy !== undefined
      ? sanitizeDepositPolicy(body.deposit_policy)
      : sanitizeDepositPolicy((row as Record<string, unknown>).deposit_policy);
    const scrPolicy = body.screening_policy !== undefined
      ? sanitizeScreeningPolicy(body.screening_policy)
      : sanitizeScreeningPolicy((row as Record<string, unknown>).screening_policy);
    const specialCfg = body.move_in_special_config !== undefined
      ? sanitizeMoveInSpecialConfig(body.move_in_special_config)
      : sanitizeMoveInSpecialConfig((row as Record<string, unknown>).move_in_special_config);
    const rawUtil = body.utility_matrix !== undefined
      ? body.utility_matrix
      : (((row as Record<string, unknown>).utility_details as Record<string, unknown> | null)?.utility_matrix ?? {});
    const honestDefaults = applyHonestUtilityDefaults(
      (rawUtil && typeof rawUtil === 'object' && !Array.isArray(rawUtil)) ? (rawUtil as Record<string, any>) : {},
      {
        mentionsGas: sourceFacts.mentions_gas,
        mentionsSeptic: sourceFacts.mentions_septic,
        mentionsWellWater: sourceFacts.mentions_well_water,
        mentionsPropaneOrOil: sourceFacts.mentions_propane_or_oil,
        mentionsHoa: sourceFacts.mentions_hoa,
        mentionsPool: sourceFacts.mentions_pool,
        mentionsValetTrash: sourceFacts.mentions_valet_trash,
      },
    );
    const conflicts = checkTermsConflicts({
      sourceFacts,
      utilityMatrix: honestDefaults as Record<string, { responsibility?: string; billing_method?: string; monthly_amount?: number | null }>,
      depositPolicy: depPolicy,
      screeningPolicy: scrPolicy,
      minimumLeaseMonths: body.minimum_lease_months !== undefined
        ? safeInt(body.minimum_lease_months)
        : safeInt((row as Record<string, unknown>).minimum_lease_months),
      moveInSpecial: specialCfg,
      hasExplicitDeposit: body.security_deposit !== undefined
        ? (body.security_deposit === null ? null : Number(body.security_deposit))
        : ((row as Record<string, unknown>).security_deposit != null ? Number((row as Record<string, unknown>).security_deposit) : null),
      applicationFee: body.application_fee !== undefined
        ? Number(body.application_fee)
        : ((row as Record<string, unknown>).application_fee != null ? Number((row as Record<string, unknown>).application_fee) : STANDARD_APPLICATION_FEE),
      applicationFeeDisplay: String(body.application_fee_display ?? (row as Record<string, unknown>).application_fee_display ?? 'structured_only'),
      clientCue: sanitizeClientCue(body.client_cue),
      laundryType: body.laundry_type !== undefined
        ? (body.laundry_type == null ? null : String(body.laundry_type))
        : ((row as Record<string, unknown>).laundry_type != null ? String((row as Record<string, unknown>).laundry_type) : null),
    });
    return permissiveJsonOk({
      ok: true,
      pipeline_id: pipelineId,
      has_blockers: conflicts.some((c) => c.severity === 'block'),
      conflicts,
      source_commercial_facts: sourceFacts,
      suggested_utility_matrix: honestDefaults,
    }, req);
  }

  // ── 0J3. VALIDATE MANUAL AI DESCRIPTION (Pre-Publish Quality Gate) ────────
  if (action === 'validate_manual_description') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const pipelineId = safeStr(body.pipeline_id);
    const candidate = safeStr(body.description);
    if (!pipelineId || !candidate) return permissiveJsonErr(400, 'pipeline_id and description are required', req);

    const { data: row, error: rowErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('id, batch_id, description, original_description, source_raw_payload, hoa_fee, security_deposit, deposit_policy, screening_policy, application_fee_display, source_commercial_facts, monthly_rent')
      .eq('id', pipelineId)
      .maybeSingle();
    if (rowErr) return permissiveJsonErr(500, rowErr.message, req);
    if (!row) return permissiveJsonErr(404, 'Pipeline listing not found', req);

    let peerDescriptions: string[] = Array.isArray(body.peer_descriptions)
      ? body.peer_descriptions.map((x) => String(x || '')).filter(Boolean)
      : [];
    if (!peerDescriptions.length && (row as Record<string, unknown>).batch_id) {
      const { data: peers } = await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('id, description')
        .eq('batch_id', String((row as Record<string, unknown>).batch_id))
        .neq('id', pipelineId)
        .limit(50);
      peerDescriptions = (peers || []).map((p: any) => String(p.description || '')).filter(Boolean);
    }

    const r = row as Record<string, unknown>;
    const sourceFacts = r.source_commercial_facts
      ? (r.source_commercial_facts as ReturnType<typeof extractSourceCommercialFacts>)
      : extractSourceCommercialFacts(r);
    const depPolicy = body.deposit_policy !== undefined
      ? sanitizeDepositPolicy(body.deposit_policy)
      : sanitizeDepositPolicy(r.deposit_policy);
    const scrPolicy = body.screening_policy !== undefined
      ? sanitizeScreeningPolicy(body.screening_policy)
      : sanitizeScreeningPolicy(r.screening_policy);
    const effDep = computeEffectiveDeposit(
      r.monthly_rent ? Number(r.monthly_rent) : null,
      depPolicy,
      r.security_deposit != null ? Number(r.security_deposit) : null,
    );

    const validation = validateManualDescription({
      description: candidate,
      originalDescription: String(r.original_description || r.description || ''),
      peerDescriptions,
      effectiveDeposit: effDep,
      screeningPolicy: scrPolicy,
      sourceFacts,
      applicationFeeDisplay: sanitizeApplicationFeeDisplay(body.application_fee_display ?? r.application_fee_display),
      clientCue: sanitizeClientCue(body.client_cue),
    });

    return permissiveJsonOk({
      pipeline_id: pipelineId,
      ...validation,
    }, req);
  }

  // ── 0K. SYNC APIFY KEY POOL LIMITS ─────────────────────────────────────────
  if (action === 'sync_apify_pool_limits') {
    const pool = await resolveUnifiedKeyPool(adminClient);
    await Promise.all(
      pool.allKeys.map(async (k) => {
        if (!k.token) return;
        const probe = await probeApifyTokenLimits(k.token);
        const nextStatus = !k.enabled ? 'disabled' : probe.status;
        await adminClient
          .schema('pipeline')
          .from('apify_api_keys')
          .update({
            status: nextStatus,
            usage_usd_cached: probe.usage_usd,
            limit_usd_cached: probe.limit_usd,
            monthly_reset_at: probe.monthly_reset_at || k.monthly_reset_at,
            apify_username: probe.apify_username || k.apify_username,
            cooldown_until: nextStatus === 'active' ? null : k.cooldown_until,
            last_error: probe.error,
            last_error_code: probe.ok ? null : probe.status_code,
            last_checked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('key_fingerprint', k.key_fingerprint);
      }),
    );
    const refreshed = await resolveUnifiedKeyPool(adminClient);
    return permissiveJsonOk({
      ok: true,
      active_count: refreshed.usableKeys.length,
      total_count: refreshed.allKeys.length,
      keys: refreshed.allKeys.map((k) => toMaskedKey(k)),
    }, req);
  }

  // ── 0L. UPSERT ENCRYPTED APIFY KEY INTO VAULT POOL ────────────────────────
  if (action === 'upsert_apify_key') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const rawToken = safeStr(body.token);
    if (!rawToken || !rawToken.startsWith('apify_api_')) {
      return permissiveJsonErr(400, 'Valid apify_api_* token is required', req);
    }

    const customLabel = safeStr(body.label);
    const priority = Math.min(Math.max(safeInt(body.priority) ?? 50, 1), 9999);
    const fp = await fingerprintApifyToken(rawToken);
    const suffix = maskApifyToken(rawToken);
    const probe = body.probe_first === false ? null : await probeApifyTokenLimits(rawToken);
    if (probe && !probe.ok && probe.status === 'invalid') {
      return permissiveJsonErr(400, probe.error || 'Apify rejected this API key', req);
    }

    const encrypted = await encryptApifyToken(rawToken);
    const label = customLabel || (probe?.apify_username ? `Apify (${probe.apify_username})` : `Apify ••••${suffix}`);
    const { data: savedRow, error: upErr } = await adminClient
      .schema('pipeline')
      .from('apify_api_keys')
      .upsert(
        {
          label,
          key_fingerprint: fp,
          encrypted_token: encrypted,
          token_suffix: suffix,
          source: 'admin_pool',
          priority,
          enabled: true,
          status: probe ? probe.status : 'active',
          cooldown_until: null,
          monthly_reset_at: probe?.monthly_reset_at || null,
          usage_usd_cached: probe?.usage_usd ?? null,
          limit_usd_cached: probe?.limit_usd ?? null,
          apify_username: probe?.apify_username ?? null,
          last_error: probe?.error ?? null,
          last_error_code: probe && !probe.ok ? probe.status_code : null,
          last_checked_at: probe ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key_fingerprint' },
      )
      .select('id, label, key_fingerprint, token_suffix, source, priority, enabled, status, cooldown_until, monthly_reset_at, usage_usd_cached, limit_usd_cached, apify_username, last_error, last_error_code, runs_started, failover_count, last_used_at, last_checked_at')
      .single();

    if (upErr) return permissiveJsonErr(500, upErr.message, req);

    const pool = await resolveUnifiedKeyPool(adminClient);
    return permissiveJsonOk({
      ok: true,
      key: savedRow,
      probe,
      active_count: pool.usableKeys.length,
      total_count: pool.allKeys.length,
    }, req);
  }

  // ── Browser Companion Queue & Auto-Learned GraphQL Query Hashes ────────────
  const COMPANION_TYPES = new Set([
    'hydrate_missing_detail',
    'verify_dual_listed',
    'recheck_freshness',
    'sync_favorites',
  ]);
  const companionSchema = () => adminClient.schema('pipeline');

  async function maybeAutoQueueCompanionJob(row: Record<string, unknown> | null | undefined) {
    try {
      if (!row || !row.id) return false;
      const isDualListed = row.is_dual_listed === true;
      const isMissingDetail = row.missing_detail_stage === true;
      if (!isDualListed && !isMissingDetail) return false;
      const src = normalizeSource(row.source) || 'zillow';
      if (src !== 'zillow') return false;
      const targetUrl = safeStr(row.source_url);
      if (!targetUrl || !/^https:\/\/(?:www|m)\.zillow\.com\//i.test(targetUrl)) return false;

      const jobType = isDualListed ? 'verify_dual_listed' : 'hydrate_missing_detail';
      const { error } = await companionSchema()
        .from('browser_companion_jobs')
        .insert({
          job_type: jobType,
          source: src,
          source_listing_id: safeStr(row.source_listing_id),
          target_url: targetUrl,
          pipeline_id: String(row.id),
          batch_id: safeStr(row.batch_id),
          folder_id: safeStr(row.folder_id),
          priority: isDualListed ? 20 : 30,
          status: 'queued',
          created_by: 'server_auto_import',
        });
      // Unique index uq_browser_companion_active_job deduplicates concurrent/active jobs cleanly
      if (error && error.code !== '23505') return false;
      return !error;
    } catch (_) {
      return false;
    }
  }

  if (action === 'upsert_portal_query_hash') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const portal = safeStr(body.portal)?.toLowerCase().slice(0, 40) || '';
    const opName = safeStr(body.operation_name)?.slice(0, 120) || '';
    const queryHash = safeStr(body.query_hash)?.slice(0, 160) || '';
    const endpointUrl = safeStr(body.endpoint_url)?.slice(0, 300) || null;
    if (!portal || !opName || !queryHash || !/^[a-zA-Z0-9_-]{8,160}$/.test(queryHash)) {
      return permissiveJsonErr(400, 'portal, operation_name, and valid query_hash are required', req);
    }
    const nowIso = new Date().toISOString();
    const { data: existingHash } = await companionSchema()
      .from('portal_query_hashes')
      .select('id, seen_count')
      .eq('portal', portal)
      .eq('operation_name', opName)
      .maybeSingle();

    if (existingHash?.id) {
      const { error } = await companionSchema()
        .from('portal_query_hashes')
        .update({
          query_hash: queryHash,
          endpoint_url: endpointUrl,
          seen_count: (Number(existingHash.seen_count) || 1) + 1,
          last_seen_at: nowIso,
        })
        .eq('id', existingHash.id);
      if (error) return permissiveJsonErr(500, error.message, req);
    } else {
      const { error } = await companionSchema()
        .from('portal_query_hashes')
        .insert({
          portal,
          operation_name: opName,
          query_hash: queryHash,
          endpoint_url: endpointUrl,
          seen_count: 1,
          last_seen_at: nowIso,
        });
      if (error) return permissiveJsonErr(500, error.message, req);
    }
    return permissiveJsonOk({ ok: true, portal, operation_name: opName, query_hash: queryHash }, req);
  }

  if (action === 'get_portal_query_hashes' || (req.method === 'GET' && actionFromQuery === 'get_portal_query_hashes')) {
    const portalFilter = safeStr(url.searchParams.get('portal') || body.portal)?.toLowerCase() || null;
    let q = companionSchema()
      .from('portal_query_hashes')
      .select('portal, operation_name, query_hash, endpoint_url, seen_count, last_seen_at')
      .order('last_seen_at', { ascending: false })
      .limit(100);
    if (portalFilter) q = q.eq('portal', portalFilter);
    const { data, error } = await q;
    if (error) return permissiveJsonErr(500, error.message, req);
    return permissiveJsonOk({ ok: true, hashes: data || [] }, req);
  }

  if (action === 'enqueue_companion_jobs') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const rawJobs = Array.isArray(body.jobs) ? body.jobs : (body.target_url ? [body] : []);
    if (!rawJobs.length) return permissiveJsonErr(400, 'jobs array (1..100) is required', req);
    if (rawJobs.length > 100) return permissiveJsonErr(400, 'Maximum 100 jobs per enqueue call', req);

    const inserted: unknown[] = [];
    let skipped = 0;
    for (const j of rawJobs) {
      const jt = safeStr((j as any)?.job_type) || 'hydrate_missing_detail';
      const targetUrl = safeStr((j as any)?.target_url);
      if (!COMPANION_TYPES.has(jt) || !targetUrl || !/^https:\/\//i.test(targetUrl)) {
        skipped++;
        continue;
      }
      const row = {
        job_type: jt,
        source: normalizeSource((j as any)?.source) || 'zillow',
        source_listing_id: safeStr((j as any)?.source_listing_id),
        target_url: targetUrl.slice(0, 1000),
        pipeline_id: safeStr((j as any)?.pipeline_id),
        property_id: safeStr((j as any)?.property_id),
        batch_id: safeStr((j as any)?.batch_id),
        folder_id: safeStr((j as any)?.folder_id),
        priority: Math.min(100, Math.max(1, safeInt((j as any)?.priority) ?? 50)),
        status: 'queued',
        created_by: safeStr((j as any)?.created_by) || 'admin',
      };
      const { data: dup } = await companionSchema()
        .from('browser_companion_jobs')
        .select('id')
        .eq('job_type', row.job_type)
        .eq('target_url', row.target_url)
        .in('status', ['queued', 'claimed'])
        .maybeSingle();
      if (dup?.id) {
        skipped++;
        continue;
      }
      const { data: created, error } = await companionSchema()
        .from('browser_companion_jobs')
        .insert(row)
        .select('id, job_type, source, target_url, pipeline_id, property_id, status, priority, created_at')
        .single();
      if (error) {
        if (/duplicate|unique/i.test(error.message)) { skipped++; continue; }
        return permissiveJsonErr(500, error.message, req);
      }
      inserted.push(created);
    }
    return permissiveJsonOk({ ok: true, queued_count: inserted.length, skipped_count: skipped, jobs: inserted }, req);
  }

  if (action === 'queue_missing_detail_jobs') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const mode = safeStr(body.mode) || 'both'; // missing_detail | dual_listed | both | freshness_active
    const limit = Math.min(100, Math.max(1, safeInt(body.limit) ?? 30));
    const batchIdFilter = safeStr(body.batch_id);
    const candidates: Array<Record<string, unknown>> = [];

    if (mode === 'freshness_active') {
      const { data: activeProps, error } = await adminClient
        .from('properties')
        .select('id, source, source_url, field_provenance')
        .eq('status', 'active')
        .not('source_url', 'is', null)
        .order('updated_at', { ascending: true })
        .limit(limit);
      if (error) return permissiveJsonErr(500, error.message, req);
      for (const p of (activeProps || [])) {
        if (!p.source_url || !/^https:\/\//i.test(String(p.source_url))) continue;
        candidates.push({
          job_type: 'recheck_freshness',
          source: normalizeSource(p.source) || 'zillow',
          source_listing_id: safeStr((p.field_provenance as any)?.source_listing_id),
          target_url: String(p.source_url),
          property_id: String(p.id),
          priority: 65,
        });
      }
    } else {
      let pq = companionSchema()
        .from('pipeline_properties')
        .select('id, batch_id, folder_id, source, source_listing_id, source_url, missing_detail_stage, is_dual_listed')
        .not('source_url', 'is', null)
        .neq('status', 'archived')
        .limit(limit);
      if (batchIdFilter) pq = pq.eq('batch_id', batchIdFilter);
      if (mode === 'missing_detail') pq = pq.eq('missing_detail_stage', true);
      else if (mode === 'dual_listed') pq = pq.eq('is_dual_listed', true);
      else pq = pq.or('missing_detail_stage.eq.true,is_dual_listed.eq.true');

      const { data: rows, error } = await pq;
      if (error) return permissiveJsonErr(500, error.message, req);
      for (const r of (rows || [])) {
        if (!r.source_url || !/^https:\/\//i.test(String(r.source_url))) continue;
        candidates.push({
          job_type: r.is_dual_listed === true ? 'verify_dual_listed' : 'hydrate_missing_detail',
          source: normalizeSource(r.source) || 'zillow',
          source_listing_id: safeStr(r.source_listing_id),
          target_url: String(r.source_url),
          pipeline_id: String(r.id),
          batch_id: safeStr(r.batch_id),
          folder_id: safeStr(r.folder_id),
          priority: r.is_dual_listed === true ? 20 : 30,
        });
      }
    }

    let queued = 0;
    let skipped = 0;
    for (const c of candidates) {
      const { data: dup } = await companionSchema()
        .from('browser_companion_jobs')
        .select('id')
        .eq('job_type', c.job_type)
        .eq('target_url', c.target_url)
        .in('status', ['queued', 'claimed'])
        .maybeSingle();
      if (dup?.id) { skipped++; continue; }
      const { error } = await companionSchema()
        .from('browser_companion_jobs')
        .insert({ ...c, status: 'queued', created_by: 'admin_auto' });
      if (error) { skipped++; continue; }
      queued++;
    }
    return permissiveJsonOk({ ok: true, mode, found: candidates.length, queued_count: queued, skipped_count: skipped }, req);
  }

  if (action === 'list_companion_jobs' || (req.method === 'GET' && actionFromQuery === 'list_companion_jobs')) {
    const statusFilter = safeStr(url.searchParams.get('status') || body.status);
    const limit = Math.min(100, Math.max(1, safeInt(url.searchParams.get('limit') || body.limit) ?? 40));
    let q = companionSchema()
      .from('browser_companion_jobs')
      .select('id, job_type, source, source_listing_id, target_url, pipeline_id, property_id, batch_id, status, priority, attempts, max_attempts, claimed_by, claimed_at, completed_at, error_message, result_summary, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (statusFilter) q = q.eq('status', statusFilter);
    const { data: jobs, error } = await q;
    if (error) return permissiveJsonErr(500, error.message, req);

    const { data: statusRows } = await companionSchema()
      .from('browser_companion_jobs')
      .select('status')
      .limit(1000);
    const counts: Record<string, number> = { queued: 0, claimed: 0, completed: 0, failed: 0, skipped: 0 };
    for (const s of (statusRows || [])) {
      const k = String((s as any).status || '');
      if (k in counts) counts[k]++;
    }
    return permissiveJsonOk({ ok: true, counts, jobs: jobs || [] }, req);
  }

  if (action === 'claim_companion_job') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const workerId = safeStr(body.worker_id)?.slice(0, 80) || 'browser-extension';
    const staleCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    // Release stale claims so closed browsers/crashes never stall the queue
    await companionSchema()
      .from('browser_companion_jobs')
      .update({ status: 'queued', claimed_by: null, claimed_at: null, updated_at: new Date().toISOString() })
      .eq('status', 'claimed')
      .lt('claimed_at', staleCutoff);

    const { data: nextRows, error: findErr } = await companionSchema()
      .from('browser_companion_jobs')
      .select('*')
      .eq('status', 'queued')
      .order('priority', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(1);
    if (findErr) return permissiveJsonErr(500, findErr.message, req);
    const candidate = nextRows?.[0];
    if (!candidate) return permissiveJsonOk({ ok: true, job: null }, req);

    const nowIso = new Date().toISOString();
    const { data: claimed, error: updErr } = await companionSchema()
      .from('browser_companion_jobs')
      .update({
        status: 'claimed',
        claimed_by: workerId,
        claimed_at: nowIso,
        attempts: (Number(candidate.attempts) || 0) + 1,
        updated_at: nowIso,
      })
      .eq('id', candidate.id)
      .eq('status', 'queued')
      .select('*')
      .maybeSingle();
    if (updErr) return permissiveJsonErr(500, updErr.message, req);
    return permissiveJsonOk({ ok: true, job: claimed || null }, req);
  }

  if (action === 'complete_companion_job') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const jobId = safeStr(body.job_id);
    if (!jobId) return permissiveJsonErr(400, 'job_id is required', req);
    const nowIso = new Date().toISOString();
    const resultSummary = body.result_summary && typeof body.result_summary === 'object' ? body.result_summary : { ok: true };
    const { data, error } = await companionSchema()
      .from('browser_companion_jobs')
      .update({
        status: body.skipped === true ? 'skipped' : 'completed',
        completed_at: nowIso,
        error_message: null,
        result_summary: resultSummary,
        updated_at: nowIso,
      })
      .eq('id', jobId)
      .select('id, job_type, status, completed_at, result_summary')
      .single();
    if (error) return permissiveJsonErr(500, error.message, req);
    return permissiveJsonOk({ ok: true, job: data }, req);
  }

  if (action === 'fail_companion_job') {
    if (req.method !== 'POST') return permissiveJsonErr(405, 'Method not allowed', req);
    const jobId = safeStr(body.job_id);
    const errMsg = safeStr(body.error_message)?.slice(0, 500) || 'Companion job failed';
    if (!jobId) return permissiveJsonErr(400, 'job_id is required', req);
    const { data: cur } = await companionSchema()
      .from('browser_companion_jobs')
      .select('id, attempts, max_attempts')
      .eq('id', jobId)
      .maybeSingle();
    if (!cur) return permissiveJsonErr(404, 'Companion job not found', req);
    const retry = (Number(cur.attempts) || 0) < (Number(cur.max_attempts) || 3);
    const nowIso = new Date().toISOString();
    const { data, error } = await companionSchema()
      .from('browser_companion_jobs')
      .update({
        status: retry ? 'queued' : 'failed',
        claimed_by: retry ? null : undefined,
        claimed_at: retry ? null : undefined,
        error_message: errMsg,
        updated_at: nowIso,
      })
      .eq('id', jobId)
      .select('id, status, attempts, max_attempts, error_message')
      .single();
    if (error) return permissiveJsonErr(500, error.message, req);
    return permissiveJsonOk({ ok: true, job: data }, req);
  }

  if (action === 'import_batch') {
    if (req.method !== 'POST') {
      return permissiveJsonErr(405, 'Method not allowed', req);
    }

    const rawListings = Array.isArray(body.listings) ? body.listings : null;
    if (!rawListings || rawListings.length === 0) {
      return permissiveJsonErr(400, 'listings array (1..25) is required', req);
    }
    if (rawListings.length > 25) {
      return permissiveJsonErr(400, 'import_batch limit is 25 listings per request', req);
    }

    // Resolve shared target batch & folder ONCE for the entire batch
    const topBatchId = safeStr(body.batch_id) || safeStr((rawListings[0] as any)?.batch_id);
    const topFolderId = safeStr(body.folder_id) || safeStr((rawListings[0] as any)?.folder_id);
    const rawTopFolderName = body.folder_name !== undefined && body.folder_name !== null
      ? String(body.folder_name).trim()
      : ((rawListings[0] as any)?.folder_name != null ? String((rawListings[0] as any).folder_name).trim() : '');

    let batchTargetFolderId: string | null = topFolderId;
    let batchTargetFolderName: string | null = rawTopFolderName || null;
    let batchTargetBatchId: string | null = null;
    let batchTargetBatchUuid: string | null = null;
    let batchTargetIsDisposable = false;

    if (topBatchId) {
      const { data: batchRow, error: batchErr } = await adminClient
        .from('publishing_batches')
        .select('id, batch_uuid, batch_format, disposable_folder_id')
        .eq('id', topBatchId)
        .maybeSingle();

      if (batchErr) return permissiveJsonErr(500, batchErr.message, req);
      if (!batchRow) {
        return permissiveJsonErr(404, `Batch #${topBatchId} does not exist. Register the 4-digit batch first.`, req);
      }
      batchTargetBatchId = batchRow.id;
      batchTargetBatchUuid = batchRow.batch_uuid;

      if (batchTargetFolderId) {
        const { data: fRow } = await adminClient
          .schema('pipeline')
          .from('pipeline_folders')
          .select('id, name, batch_id, is_disposable_batch')
          .eq('id', batchTargetFolderId)
          .maybeSingle();
        if (!fRow) return permissiveJsonErr(404, 'Selected folder not found', req);
        if (fRow.batch_id && fRow.batch_id !== topBatchId) {
          return permissiveJsonErr(400, `Folder belongs to batch ${fRow.batch_id}, not ${topBatchId}`, req);
        }
        batchTargetFolderName = fRow.name;
        batchTargetIsDisposable = Boolean(fRow.is_disposable_batch);
      } else if (batchRow.disposable_folder_id) {
        batchTargetFolderId = batchRow.disposable_folder_id;
        batchTargetFolderName = topBatchId;
        batchTargetIsDisposable = true;
      } else {
        const { data: dispFolder } = await adminClient
          .schema('pipeline')
          .from('pipeline_folders')
          .select('id, name, is_disposable_batch')
          .eq('batch_id', topBatchId)
          .neq('cleanup_state', 'deleted')
          .maybeSingle();
        if (dispFolder) {
          batchTargetFolderId = dispFolder.id;
          batchTargetFolderName = dispFolder.name;
          batchTargetIsDisposable = Boolean(dispFolder.is_disposable_batch);
        }
      }
    } else if (batchTargetFolderId) {
      const { data: fRow, error: fErr } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, batch_uuid, is_disposable_batch, cleanup_state')
        .eq('id', batchTargetFolderId)
        .maybeSingle();

      if (fErr) return permissiveJsonErr(500, fErr.message, req);
      if (fRow && fRow.cleanup_state !== 'deleted') {
        batchTargetFolderId = fRow.id;
        batchTargetFolderName = fRow.name;
        batchTargetBatchId = fRow.batch_id || null;
        batchTargetBatchUuid = fRow.batch_uuid || null;
        batchTargetIsDisposable = Boolean(fRow.is_disposable_batch);
      } else {
        batchTargetFolderId = null;
      }
    }

    if (!batchTargetFolderId && rawTopFolderName) {
      const { data: existingFolder } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, batch_uuid, is_disposable_batch, cleanup_state')
        .ilike('name', rawTopFolderName)
        .neq('cleanup_state', 'deleted')
        .maybeSingle();

      if (existingFolder) {
        batchTargetFolderId = existingFolder.id;
        batchTargetFolderName = existingFolder.name;
        batchTargetBatchId = batchTargetBatchId || existingFolder.batch_id || null;
        batchTargetBatchUuid = batchTargetBatchUuid || existingFolder.batch_uuid || null;
        batchTargetIsDisposable = batchTargetIsDisposable || Boolean(existingFolder.is_disposable_batch);
      } else {
        const { data: createdF, error: createFErr } = await adminClient.rpc('pipeline_folder_create', {
          p_name: rawTopFolderName,
          p_description: null,
          p_color: '#6366f1',
          p_icon: '📁',
        });
        if (createFErr) {
          return permissiveJsonErr(500, 'Could not resolve target folder: ' + createFErr.message, req);
        }
        const cObj = typeof createdF === 'string' ? JSON.parse(createdF) : createdF;
        if (cObj?.ok === false && cObj?.error === 'batch_id_already_used') {
          return new Response(JSON.stringify(cObj), {
            status: 409,
            headers: {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
              'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-import-secret',
              'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            },
          });
        }
        if (cObj?.id) {
          batchTargetFolderId = cObj.id;
          batchTargetFolderName = cObj.name || rawTopFolderName;
        }
      }
    }

    // Fetch enabled prohibited rules & existing scoped listings ONCE
    let prohibitedRules: ProhibitedProfileRule[] = [];
    try {
      const { data: profRows } = await adminClient
        .from('prohibited_source_profiles')
        .select('id, canonical_name, aliases, zillow_profile_urls, match_mode, enabled')
        .eq('enabled', true);
      if (profRows) prohibitedRules = profRows as ProhibitedProfileRule[];
    } catch (e) {
      console.warn('[import_batch] prohibited_source_profiles read warning:', e);
    }

    const batchIds = Array.from(new Set(
      rawListings
        .map((item: any) => safeStr(item?.source_listing_id))
        .filter((v): v is string => Boolean(v))
    ));

    const existingMap = new Map<string, any>();
    if (batchIds.length > 0) {
      let existingQ = adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('id, source, source_listing_id, title, status, folder_id, folder_serial, batch_id, batch_uuid, choice_property_id, imported_at, field_provenance')
        .in('source_listing_id', batchIds);
      if (batchTargetBatchId) {
        existingQ = existingQ.eq('batch_id', batchTargetBatchId);
      } else if (batchTargetFolderId) {
        existingQ = existingQ.is('batch_id', null).eq('folder_id', batchTargetFolderId);
      } else {
        existingQ = existingQ.is('batch_id', null).is('folder_id', null);
      }
      const { data: existingBatchRows } = await existingQ.order('imported_at', { ascending: false });
      for (const row of existingBatchRows || []) {
        const key = `${row.source}|${row.source_listing_id}`;
        if (!existingMap.has(key)) existingMap.set(key, row);
      }
    }

    let maxSerial = 0;
    if (batchTargetFolderId) {
      const { data: maxSerialRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('folder_serial')
        .eq('folder_id', batchTargetFolderId)
        .order('folder_serial', { ascending: false })
        .limit(1)
        .maybeSingle();
      maxSerial = maxSerialRow?.folder_serial || 0;
    }

    const results: Array<Record<string, unknown>> = new Array(rawListings.length);
    const pendingInserts: Array<{
      index: number;
      item: Record<string, unknown>;
      record: Record<string, unknown>;
      source: string;
      sourceListingId: string;
      incomingSaveNonce: string | null;
      photoCount: number;
    }> = [];
    const seenInPayload = new Set<string>();
    const geoapifyKey = Deno.env.get('GEOAPIFY_API_KEY') || null;
    const rawOrigin = String(req.headers.get('origin') || '');
    const defaultEnforceProhibited = body.enforce_prohibited_block === true;

    for (let i = 0; i < rawListings.length; i++) {
      const item = (rawListings[i] && typeof rawListings[i] === 'object')
        ? ({ ...(rawListings[i] as Record<string, unknown>) })
        : null;
      if (!item) {
        results[i] = { index: i, ok: false, error: 'Invalid listing payload object' };
        continue;
      }

      const sid = safeStr(item.source_listing_id);
      if (!sid) {
        results[i] = { index: i, ok: false, error: 'source_listing_id is required' };
        continue;
      }

      let itemSource = 'zillow';
      try {
        itemSource = normalizeSource(item.source);
      } catch (err) {
        results[i] = {
          index: i,
          source_listing_id: sid,
          ok: false,
          error: err instanceof Error ? err.message : 'Unsupported source',
        };
        continue;
      }

      const dedupKey = `${itemSource}|${sid}`;
      if (seenInPayload.has(dedupKey)) {
        results[i] = {
          index: i,
          source_listing_id: sid,
          ok: false,
          duplicate: true,
          message: 'Duplicate listing within batch payload',
        };
        continue;
      }
      seenInPayload.add(dedupKey);

      const reqProv = (item.field_provenance && typeof item.field_provenance === 'object')
        ? (item.field_provenance as Record<string, unknown>)
        : null;
      const saveNonce = safeStr(reqProv?.save_nonce);

      const existingRow = existingMap.get(dedupKey);
      if (existingRow) {
        const exProv = (existingRow.field_provenance && typeof existingRow.field_provenance === 'object')
          ? (existingRow.field_provenance as Record<string, unknown>)
          : null;
        const exNonce = safeStr(exProv?.save_nonce);

        if (saveNonce && exNonce && saveNonce === exNonce) {
          results[i] = {
            index: i,
            source_listing_id: sid,
            ok: true,
            deduped_retry: true,
            id: existingRow.id,
            title: String(existingRow.title || ''),
            status: existingRow.status,
            batch_id: existingRow.batch_id || null,
            folder: batchTargetFolderId ? {
              folder_id: existingRow.folder_id || batchTargetFolderId,
              name: batchTargetFolderName || 'Folder',
              batch_id: existingRow.batch_id || batchTargetBatchId || null,
              is_disposable_batch: batchTargetIsDisposable,
              serial: existingRow.folder_serial ?? null,
            } : null,
          };
          continue;
        }

        const dupStatus = existingRow.status ? String(existingRow.status) : 'scraped';
        results[i] = {
          index: i,
          source_listing_id: sid,
          ok: false,
          duplicate: true,
          id: existingRow.id,
          title: existingRow.title,
          status: dupStatus,
          batch_id: existingRow.batch_id || null,
          batch_uuid: existingRow.batch_uuid || null,
          folder: existingRow.folder_id ? {
            folder_id: existingRow.folder_id,
            name: batchTargetFolderName || 'Folder',
            batch_id: existingRow.batch_id || null,
            is_disposable_batch: batchTargetIsDisposable,
            serial: existingRow.folder_serial ?? null,
          } : null,
          message: batchTargetBatchId ? `Already in Batch #${batchTargetBatchId}` : 'Already in pipeline',
        };
        continue;
      }

      pendingInserts.push({
        index: i,
        item,
        record: {},
        source: itemSource,
        sourceListingId: sid,
        incomingSaveNonce: saveNonce,
        photoCount: 0,
      });
    }

    // Raw-only staging policy (2026-12-31.v2): NEVER enrich on import.
    // Location, Geoapify POIs, Zillow backfill, and description rewrites run ONLY during publish.

    // Build canonical records & screen prohibited profiles
    const readyToInsert: typeof pendingInserts = [];
    for (const entry of pendingInserts) {
      const item = entry.item;
      const record = buildPipelineRecord(item as unknown as Parameters<typeof buildPipelineRecord>[0]);
      record.batch_id = batchTargetBatchId;
      record.batch_uuid = batchTargetBatchUuid;
      // Keep imported pipeline records completely raw & untouched until publish time
      record.enrichment_status = 'raw_staged';
      record.description_mode = 'manual_rewrite';
      if (record.original_description) {
        record.description = record.original_description;
      }

      const rawImportMarker = String(item._import || body._import || '').toLowerCase();
      const inferredProviderKey = safeStr(item.provider_key) ||
        (rawImportMarker.includes('orion') || rawOrigin.startsWith('orion-extension://')
          ? 'browser_extension_orion'
          : 'browser_extension_chrome');

      const reqProv = (item.field_provenance && typeof item.field_provenance === 'object')
        ? (item.field_provenance as Record<string, unknown>)
        : {};
      const posterSignal = extractPosterProfileSignal(
        (item.source_raw_payload && typeof item.source_raw_payload === 'object' && !Array.isArray(item.source_raw_payload))
          ? { ...(item.source_raw_payload as Record<string, unknown>), agentName: item.agent_name, brokerName: item.broker_name }
          : { agentName: item.agent_name, brokerName: item.broker_name, ...reqProv },
      );
      const existingFp = (record.field_provenance && typeof record.field_provenance === 'object')
        ? (record.field_provenance as Record<string, unknown>)
        : {};
      record.field_provenance = {
        ...existingFp,
        source: entry.source,
        provider_key: existingFp.provider_key || inferredProviderKey,
        batch_id: batchTargetBatchId,
        poster_profile: existingFp.poster_profile || posterSignal,
      };

      const enforceProh = item.enforce_prohibited_block === true || defaultEnforceProhibited;
      if (prohibitedRules.length > 0) {
        const pMatch = matchProhibitedProfiles(
          {
            agent_name: record.agent_name,
            broker_name: record.broker_name,
            source_url: record.source_url,
            source_raw_payload: record.source_raw_payload,
            field_provenance: record.field_provenance,
          },
          prohibitedRules,
        );
        if (pMatch.matched) {
          (record.field_provenance as Record<string, unknown>).prohibited_match = pMatch;
          if (enforceProh) {
            results[entry.index] = {
              index: entry.index,
              source_listing_id: entry.sourceListingId,
              ok: false,
              prohibited: true,
              canonical_name: pMatch.canonical_name || null,
              matched_term: pMatch.matched_term || null,
              message: `Blocked: matches prohibited profile "${pMatch.canonical_name || pMatch.matched_term}"`,
            };
            continue;
          }
        }
      }

      const imgs = parseImageEntries(record.original_image_urls)
        .map(imageEntryUrl)
        .filter((u) => typeof u === 'string' && u.startsWith('http'));
      entry.photoCount = imgs.length;

      if (batchTargetFolderId) {
        maxSerial += 1;
        record.folder_id = batchTargetFolderId;
        record.folder_serial = maxSerial;
      }
      record.photo_import_status = 'completed';
      record.photo_upload_status = imgs.length > 0 ? 'complete' : 'none';
      record.last_photo_import_at = new Date().toISOString();
      record.last_photo_import_error = null;
      entry.record = record;
      readyToInsert.push(entry);
    }

    const batchFolderBase = batchTargetFolderId ? {
      folder_id: batchTargetFolderId,
      name: batchTargetFolderName || 'Folder',
      batch_id: batchTargetBatchId,
      batch_uuid: batchTargetBatchUuid,
      is_disposable_batch: batchTargetIsDisposable,
    } : null;

    if (readyToInsert.length > 0) {
      const insertRecords = readyToInsert.map((e) => e.record);
      const { error: bulkInsertErr } = await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .insert(insertRecords);

      if (!bulkInsertErr) {
        for (const e of readyToInsert) {
          // Fire-and-forget raw payload data-lake archival
          try {
            const rawKeyPrefix = batchTargetBatchId ? `batches/${batchTargetBatchId}/` : '';
            const fileName = `${rawKeyPrefix}raw_${e.source}_${e.record.id || crypto.randomUUID()}_${new Date().toISOString()}.json`;
            void adminClient.storage
              .from('pipeline-raw-payloads')
              .upload(fileName, JSON.stringify(e.item), { contentType: 'application/json' });
          } catch (_) {}

          void maybeAutoQueueCompanionJob(e.record as Record<string, unknown>);

          results[e.index] = {
            index: e.index,
            source_listing_id: e.sourceListingId,
            ok: true,
            id: e.record.id,
            title: String(e.record.title || ''),
            score: e.record.data_quality_score,
            photos: e.photoCount,
            city: safeStr(e.item.city),
            rent: safeInt(e.item.monthly_rent),
            batch_id: batchTargetBatchId,
            batch_uuid: batchTargetBatchUuid,
            folder: batchFolderBase ? { ...batchFolderBase, serial: e.record.folder_serial } : null,
          };
        }
      } else {
        // Fallback per-row insert so one race/constraint error never drops valid siblings in the batch
        for (const e of readyToInsert) {
          const { error: singleErr } = await adminClient
            .schema('pipeline')
            .from('pipeline_properties')
            .insert(e.record);
          if (!singleErr) {
            void maybeAutoQueueCompanionJob(e.record as Record<string, unknown>);
            results[e.index] = {
              index: e.index,
              source_listing_id: e.sourceListingId,
              ok: true,
              id: e.record.id,
              title: String(e.record.title || ''),
              score: e.record.data_quality_score,
              photos: e.photoCount,
              city: safeStr(e.item.city),
              rent: safeInt(e.item.monthly_rent),
              batch_id: batchTargetBatchId,
              batch_uuid: batchTargetBatchUuid,
              folder: batchFolderBase ? { ...batchFolderBase, serial: e.record.folder_serial } : null,
            };
          } else if (singleErr.code === '23505') {
            results[e.index] = {
              index: e.index,
              source_listing_id: e.sourceListingId,
              ok: false,
              duplicate: true,
              title: String(e.record.title || ''),
              batch_id: batchTargetBatchId,
              message: batchTargetBatchId ? `Already in Batch #${batchTargetBatchId}` : 'Already in pipeline',
            };
          } else {
            results[e.index] = {
              index: e.index,
              source_listing_id: e.sourceListingId,
              ok: false,
              error: 'Database insert failed: ' + singleErr.message,
            };
          }
        }
      }
    }

    let savedCount = 0;
    let duplicateCount = 0;
    let prohibitedCount = 0;
    let failedCount = 0;
    for (const r of results) {
      if (!r) continue;
      if (r.ok) savedCount += 1;
      else if (r.duplicate) duplicateCount += 1;
      else if (r.prohibited) prohibitedCount += 1;
      else failedCount += 1;
    }

    return permissiveJsonOk({
      ok: true,
      total: results.length,
      saved: savedCount,
      duplicates: duplicateCount,
      prohibited: prohibitedCount,
      failed: failedCount,
      batch_id: batchTargetBatchId,
      batch_uuid: batchTargetBatchUuid,
      folder: batchFolderBase,
      results,
    }, req);
  }

  // ── DEFAULT: LISTING IMPORT ──────────────────────────────────
  if (req.method !== 'POST') {
    return permissiveJsonErr(405, 'Method not allowed', req);
  }

  const sourceListingId = safeStr(body.source_listing_id);
  if (!sourceListingId) {
    return permissiveJsonErr(400, 'source_listing_id is required', req);
  }

  let source: string;
  try {
    source = normalizeSource(body.source);
  } catch (err) {
    return permissiveJsonErr(400, err instanceof Error ? err.message : 'Unsupported source', req);
  }

  const reqProvenance = (body.field_provenance && typeof body.field_provenance === 'object')
    ? (body.field_provenance as Record<string, unknown>)
    : null;
  const incomingSaveNonce = safeStr(reqProvenance?.save_nonce);

  // ── Step 1: Resolve Batch & Folder Context BEFORE Duplicate Check ─────────
  const explicitBatchId = safeStr(body.batch_id);
  const reqFolderId = safeStr(body.folder_id);
  const reqFolderName = body.folder_name !== undefined && body.folder_name !== null
    ? String(body.folder_name).trim()
    : '';

  let targetFolderId: string | null = reqFolderId;
  let targetFolderName: string | null = reqFolderName || null;
  let targetBatchId: string | null = null;
  let targetBatchUuid: string | null = null;
  let targetIsDisposable = false;

  if (explicitBatchId) {
    const { data: batchRow, error: batchErr } = await adminClient
      .from('publishing_batches')
      .select('id, batch_uuid, batch_format, disposable_folder_id')
      .eq('id', explicitBatchId)
      .maybeSingle();

    if (batchErr) return permissiveJsonErr(500, batchErr.message, req);
    if (!batchRow) {
      return permissiveJsonErr(404, `Batch #${explicitBatchId} does not exist. Register the 4-digit batch first.`, req);
    }
    targetBatchId = batchRow.id;
    targetBatchUuid = batchRow.batch_uuid;

    if (targetFolderId) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, is_disposable_batch')
        .eq('id', targetFolderId)
        .maybeSingle();
      if (!fRow) {
        return permissiveJsonErr(404, 'Selected folder not found', req);
      }
      if (fRow.batch_id && fRow.batch_id !== explicitBatchId) {
        return permissiveJsonErr(400, `Folder belongs to batch ${fRow.batch_id}, not ${explicitBatchId}`, req);
      }
      targetFolderName = fRow.name;
      targetIsDisposable = Boolean(fRow.is_disposable_batch);
    } else if (batchRow.disposable_folder_id) {
      targetFolderId = batchRow.disposable_folder_id;
      targetFolderName = explicitBatchId;
      targetIsDisposable = true;
    } else {
      const { data: dispFolder } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, is_disposable_batch')
        .eq('batch_id', explicitBatchId)
        .neq('cleanup_state', 'deleted')
        .maybeSingle();
      if (dispFolder) {
        targetFolderId = dispFolder.id;
        targetFolderName = dispFolder.name;
        targetIsDisposable = Boolean(dispFolder.is_disposable_batch);
      }
    }
  } else if (targetFolderId) {
    const { data: fRow, error: fErr } = await adminClient
      .schema('pipeline')
      .from('pipeline_folders')
      .select('id, name, batch_id, batch_uuid, is_disposable_batch, cleanup_state')
      .eq('id', targetFolderId)
      .maybeSingle();

    if (fErr) return permissiveJsonErr(500, fErr.message, req);
    if (fRow && fRow.cleanup_state !== 'deleted') {
      targetFolderId = fRow.id;
      targetFolderName = fRow.name;
      targetBatchId = fRow.batch_id || null;
      targetBatchUuid = fRow.batch_uuid || null;
      targetIsDisposable = Boolean(fRow.is_disposable_batch);
    } else {
      // Fall back to name resolution if cached ID came from another session or deleted folder
      targetFolderId = null;
    }
  }

  if (!targetFolderId && reqFolderName) {
    const { data: existingFolder } = await adminClient
      .schema('pipeline')
      .from('pipeline_folders')
      .select('id, name, batch_id, batch_uuid, is_disposable_batch, cleanup_state')
      .ilike('name', reqFolderName)
      .neq('cleanup_state', 'deleted')
      .maybeSingle();

    if (existingFolder) {
      targetFolderId = existingFolder.id;
      targetFolderName = existingFolder.name;
      targetBatchId = targetBatchId || existingFolder.batch_id || null;
      targetBatchUuid = targetBatchUuid || existingFolder.batch_uuid || null;
      targetIsDisposable = targetIsDisposable || Boolean(existingFolder.is_disposable_batch);
    } else {
      const { data: createdF, error: createFErr } = await adminClient.rpc('pipeline_folder_create', {
        p_name: reqFolderName,
        p_description: null,
        p_color: '#6366f1',
        p_icon: '📁',
      });
      if (createFErr) {
        return permissiveJsonErr(500, 'Could not resolve target folder: ' + createFErr.message, req);
      }
      const cObj = typeof createdF === 'string' ? JSON.parse(createdF) : createdF;
      if (cObj?.ok === false && cObj?.error === 'batch_id_already_used') {
        return new Response(JSON.stringify(cObj), {
          status: 409,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': req.headers.get('origin') || '*',
            'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-import-secret',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          },
        });
      }
      if (cObj?.id) {
        targetFolderId = cObj.id;
        targetFolderName = cObj.name || reqFolderName;
      }
    }
  }

  // ── Step 2: Scoped Intra-Batch / Folder / Inbox Duplicate Check ──────────
  let dupQuery = adminClient
    .schema('pipeline')
    .from('pipeline_properties')
    .select('id, title, status, folder_id, folder_serial, batch_id, batch_uuid, choice_property_id, imported_at, field_provenance')
    .eq('source_listing_id', sourceListingId)
    .eq('source', source);

  if (targetBatchId) {
    dupQuery = dupQuery.eq('batch_id', targetBatchId);
  } else if (targetFolderId) {
    dupQuery = dupQuery.is('batch_id', null).eq('folder_id', targetFolderId);
  } else {
    dupQuery = dupQuery.is('batch_id', null).is('folder_id', null);
  }

  const { data: existingRows } = await dupQuery
    .order('imported_at', { ascending: false })
    .limit(1);
  const existing = existingRows?.[0] ?? null;

  if (existing) {
    const existingProvenance = (existing.field_provenance && typeof existing.field_provenance === 'object')
      ? (existing.field_provenance as Record<string, unknown>)
      : null;
    const existingSaveNonce = safeStr(existingProvenance?.save_nonce);

    // Idempotent retry for identical save_nonce from the same save click
    if (incomingSaveNonce && existingSaveNonce && incomingSaveNonce === existingSaveNonce) {
      let sameSaveFolder: Record<string, unknown> | null = null;
      if (existing.folder_id) {
        const { data: fRow } = await adminClient
          .schema('pipeline')
          .from('pipeline_folders')
          .select('id, name, batch_id, is_disposable_batch')
          .eq('id', existing.folder_id)
          .maybeSingle();
        sameSaveFolder = {
          folder_id: existing.folder_id,
          name: fRow?.name || targetFolderName || 'Folder',
          batch_id: fRow?.batch_id || existing.batch_id || null,
          is_disposable_batch: Boolean(fRow?.is_disposable_batch),
          serial: existing.folder_serial ?? null,
        };
      }
      return permissiveJsonOk({
        ok: true,
        deduped_retry: true,
        id: existing.id,
        title: String(existing.title || ''),
        status: existing.status,
        batch_id: existing.batch_id || null,
        batch_uuid: existing.batch_uuid || null,
        choice_property_id: existing.choice_property_id,
        photos_queued: false,
        folder: sameSaveFolder,
      }, req);
    }

    // Reassign regular folder within the same inbox scope (existing v34+ behavior)
    let updatedFolderInfo: Record<string, unknown> | null = null;
    if (targetFolderId && existing.folder_id !== targetFolderId && (existing.batch_id || null) === (targetBatchId || null)) {
      try {
        const { data: addData } = await adminClient.rpc('pipeline_folder_add_property', {
          p_property_id: existing.id,
          p_folder_id: targetFolderId,
        });
        const addObj = typeof addData === 'string' ? JSON.parse(addData) : addData;
        if (addObj?.ok) {
          updatedFolderInfo = {
            folder: targetFolderName || 'Folder',
            name: targetFolderName || 'Folder',
            batch_id: targetBatchId,
            is_disposable_batch: targetIsDisposable,
            serial: addObj.serial,
            folder_id: targetFolderId,
            folder_updated: true,
          };
        }
      } catch (e) {
        console.warn('[receive-pipeline-import] Assign existing duplicate to folder failed:', e);
      }
    }

    let existingFolderInfo: Record<string, unknown> | null = updatedFolderInfo;
    if (!existingFolderInfo && existing.folder_id) {
      const { data: fRow } = await adminClient
        .schema('pipeline')
        .from('pipeline_folders')
        .select('id, name, batch_id, is_disposable_batch')
        .eq('id', existing.folder_id)
        .maybeSingle();
      if (fRow) {
        existingFolderInfo = {
          folder_id: fRow.id,
          name: fRow.name,
          batch_id: fRow.batch_id || existing.batch_id || null,
          is_disposable_batch: Boolean(fRow.is_disposable_batch),
          serial: existing.folder_serial ?? null,
        };
      }
    }

    // Layer 6: Non-destructive re-scrape drift detection (tracks changes without overwriting admin edits)
    let driftResult: ReturnType<typeof computeRecordDriftDiff> | null = null;
    try {
      const { data: prevSnap } = await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('monthly_rent, bedrooms, bathrooms, square_footage, source_status, heating_type, cooling_type, laundry_type, original_image_urls, source_snapshot_hash')
        .eq('id', existing.id)
        .maybeSingle();
      if (prevSnap) {
        const candidateRecord = buildPipelineRecord(body as unknown as Parameters<typeof buildPipelineRecord>[0]);
        const nextHash = computeSourceSnapshotHash(candidateRecord);
        if (prevSnap.source_snapshot_hash !== nextHash) {
          const diff = computeRecordDriftDiff(prevSnap as Record<string, unknown>, candidateRecord);
          if (diff.has_changes) {
            driftResult = diff;
            await adminClient
              .schema('pipeline')
              .from('pipeline_properties')
              .update({ change_diff: diff, source_snapshot_hash: nextHash, updated_at: new Date().toISOString() })
              .eq('id', existing.id);
          }
        }
      }
    } catch (driftErr) {
      console.warn('[receive-pipeline-import] Drift diff failed (non-fatal):', driftErr);
    }

    const dupStatus = existing.status ? String(existing.status) : 'scraped';
    const dupMessage = targetBatchId
      ? `Already in Batch #${targetBatchId}`
      : dupStatus === 'published'
        ? 'Already in pipeline (Published)'
        : dupStatus === 'archived'
          ? 'Already in pipeline (Archived)'
          : 'Already in pipeline';

    return permissiveJsonOk({
      ok: false,
      duplicate: true,
      folder_updated: Boolean(updatedFolderInfo),
      drift_detected: Boolean(driftResult?.has_changes),
      change_diff: driftResult,
      id: existing.id,
      title: existing.title,
      status: dupStatus,
      batch_id: existing.batch_id || null,
      batch_uuid: existing.batch_uuid || null,
      choice_property_id: existing.choice_property_id,
      imported_at: existing.imported_at,
      folder: existingFolderInfo,
      message: dupMessage,
    }, req);
  }

  // Raw-only staging policy (2026-12-31.v2): keep imported listings raw & untouched until publish time.
  const record = buildPipelineRecord(body as unknown as Parameters<typeof buildPipelineRecord>[0]);
  record.batch_id = targetBatchId;
  record.batch_uuid = targetBatchUuid;
  record.enrichment_status = 'raw_staged';
  record.description_mode = 'manual_rewrite';
  if (record.original_description) {
    record.description = record.original_description;
  }

  // Dual-channel provenance parity: normalize provider_key & poster_profile alongside Apify worker
  const rawImportMarker = String(body._import || '').toLowerCase();
  const inferredProviderKey = safeStr(body.provider_key) ||
    (rawImportMarker.includes('orion') || String(req.headers.get('origin') || '').startsWith('orion-extension://')
      ? 'browser_extension_orion'
      : 'browser_extension_chrome');
  const posterSignal = extractPosterProfileSignal(
    (body.source_raw_payload && typeof body.source_raw_payload === 'object' && !Array.isArray(body.source_raw_payload))
      ? { ...(body.source_raw_payload as Record<string, unknown>), agentName: body.agent_name, brokerName: body.broker_name }
      : { agentName: body.agent_name, brokerName: body.broker_name, ...(reqProvenance || {}) },
  );
  const existingFp = (record.field_provenance && typeof record.field_provenance === 'object')
    ? (record.field_provenance as Record<string, unknown>)
    : {};
  record.field_provenance = {
    ...existingFp,
    source,
    provider_key: existingFp.provider_key || inferredProviderKey,
    batch_id: targetBatchId,
    poster_profile: existingFp.poster_profile || posterSignal,
  };

  // Optional prohibited-profile pre-screen (runs fast against enabled rules)
  try {
    const { data: prohibitedRows } = await adminClient
      .from('prohibited_source_profiles')
      .select('id, canonical_name, aliases, zillow_profile_urls, match_mode, enabled')
      .eq('enabled', true);
    if (prohibitedRows && prohibitedRows.length > 0) {
      const pMatch = matchProhibitedProfiles(
        {
          agent_name: record.agent_name,
          broker_name: record.broker_name,
          source_url: record.source_url,
          source_raw_payload: record.source_raw_payload,
          field_provenance: record.field_provenance,
        },
        prohibitedRows as ProhibitedProfileRule[],
      );
      if (pMatch.matched) {
        (record.field_provenance as Record<string, unknown>).prohibited_match = pMatch;
        if (body.enforce_prohibited_block === true) {
          return permissiveJsonOk({
            ok: false,
            prohibited: true,
            canonical_name: pMatch.canonical_name || null,
            matched_term: pMatch.matched_term || null,
            matched_field: pMatch.matched_field || null,
            message: `Blocked: matches prohibited profile "${pMatch.canonical_name || pMatch.matched_term}"`,
          }, req);
        }
      }
    }
  } catch (prohErr) {
    console.warn('[receive-pipeline-import] Prohibited profile pre-screen error:', prohErr);
  }

  // ── Save raw payload to the Data Lake Storage Bucket (Fire & Forget) ──
  try {
    const rawKeyPrefix = targetBatchId ? `batches/${targetBatchId}/` : '';
    const fileName = `${rawKeyPrefix}raw_${source}_${record.id || crypto.randomUUID()}_${new Date().toISOString()}.json`;
    console.log(`[DataLake] Saving raw payload to pipeline-raw-payloads/${fileName}`);

    void adminClient.storage
      .from('pipeline-raw-payloads')
      .upload(fileName, JSON.stringify(body), { contentType: 'application/json' })
      .then(({ error }) => {
        if (error) console.error(`[DataLake] Error saving raw payload:`, error.message);
      });
  } catch (lakeErr) {
    console.error(`[DataLake] Uncaught error saving raw payload:`, lakeErr);
  }

  const sourceImageEntries = parseImageEntries(record.original_image_urls);
  const sourceImageUrls = sourceImageEntries
    .map(imageEntryUrl)
    .filter((u) => typeof u === 'string' && u.startsWith('http'));

  if (targetFolderId) {
    const { data: maxSerialRow } = await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .select('folder_serial')
      .eq('folder_id', targetFolderId)
      .order('folder_serial', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextSerial = (maxSerialRow?.folder_serial || 0) + 1;
    record.folder_id = targetFolderId;
    record.folder_serial = nextSerial;
  }

  // Direct Source CDN Mode
  record.photo_import_status = 'completed';
  record.photo_upload_status = sourceImageUrls.length > 0 ? 'complete' : 'none';
  record.last_photo_import_at = new Date().toISOString();
  record.last_photo_import_error = null;

  const { error: insertErr } = await adminClient
    .schema('pipeline')
    .from('pipeline_properties')
    .insert(record);

  if (insertErr) {
    if (insertErr.code === '23505') {
      // Concurrent race on identical save_nonce or intra-batch insert
      let raceQuery = adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .select('id, title, status, folder_id, folder_serial, batch_id, batch_uuid, choice_property_id, field_provenance')
        .eq('source_listing_id', sourceListingId)
        .eq('source', source);
      if (targetBatchId) {
        raceQuery = raceQuery.eq('batch_id', targetBatchId);
      } else if (targetFolderId) {
        raceQuery = raceQuery.is('batch_id', null).eq('folder_id', targetFolderId);
      } else {
        raceQuery = raceQuery.is('batch_id', null).is('folder_id', null);
      }
      const { data: raceRow } = await raceQuery.maybeSingle();
      const raceNonce = safeStr((raceRow?.field_provenance as Record<string, unknown> | undefined)?.save_nonce);
      if (raceRow && incomingSaveNonce && raceNonce && incomingSaveNonce === raceNonce) {
        return permissiveJsonOk({
          ok: true,
          deduped_retry: true,
          id: raceRow.id,
          title: String(raceRow.title || ''),
          status: raceRow.status,
          batch_id: raceRow.batch_id || null,
          batch_uuid: raceRow.batch_uuid || null,
          choice_property_id: raceRow.choice_property_id,
          photos_queued: false,
          folder: targetFolderId ? {
            folder_id: targetFolderId,
            name: targetFolderName || 'Folder',
            batch_id: targetBatchId,
            is_disposable_batch: targetIsDisposable,
            serial: raceRow.folder_serial ?? null,
          } : null,
        }, req);
      }
      return permissiveJsonOk({
        ok: false,
        duplicate: true,
        id: raceRow?.id || null,
        title: raceRow?.title || String(record.title || ''),
        status: raceRow?.status || 'scraped',
        batch_id: raceRow?.batch_id || targetBatchId || null,
        message: targetBatchId ? `Already in Batch #${targetBatchId}` : 'Already in pipeline',
      }, req);
    }
    console.error('Insert error:', insertErr);
    return permissiveJsonErr(500, 'Database insert failed: ' + insertErr.message, req);
  }

  void maybeAutoQueueCompanionJob(record as Record<string, unknown>);

  const folderResult = targetFolderId ? {
    folder_id: targetFolderId,
    name: targetFolderName || 'Folder',
    batch_id: targetBatchId,
    batch_uuid: targetBatchUuid,
    is_disposable_batch: targetIsDisposable,
    serial: record.folder_serial,
  } : null;

  return permissiveJsonOk({
    ok: true,
    id: record.id,
    title: String(record.title),
    score: record.data_quality_score,
    completeness_score: record.completeness_score,
    missing_critical_fields: record.missing_critical_fields,
    anomaly_flags: record.anomaly_flags,
    public_context: record.public_context,
    source_snapshot_hash: record.source_snapshot_hash,
    photos: sourceImageUrls.length,
    photos_queued: false,
    source_cdn_photos: sourceImageUrls.length,
    imagekit_photos: 0,
    imagekit_failed: 0,
    city: safeStr(body.city),
    rent: safeInt(body.monthly_rent),
    batch_id: targetBatchId,
    batch_uuid: targetBatchUuid,
    folder: folderResult,
  }, req);
});
