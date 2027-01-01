// ============================================================
// Choice Properties — property-share Edge Function
// Phase 8: Strictly client-safe field projection, batch-scoped
// published_rent / published_description overlays, strict CORS,
// and admin/service auth enforcement on both create and revoke.
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders, corsResponse } from '../_shared/cors.ts';
import {
  type BatchOverlaySnapshot,
  type ClientOverridesSnapshot,
  CLIENT_SAFE_COLLECTION_SELECT,
  CLIENT_SAFE_PHOTO_SELECT,
  CLIENT_SAFE_PROPERTY_SELECT,
  mintShareToken,
  projectClientSafeProperty,
  sanitizeClientOverrides,
  sha256Hex,
} from '../_shared/batch-publishing.ts';

interface AdminAuthResult {
  ok: boolean;
  status: number;
  error?: string;
  userId?: string | null;
}

function jsonResp(data: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(origin),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

async function verifyAdminOrService(
  req: Request,
  adminClient: ReturnType<typeof createClient>,
  supabaseUrl: string,
  serviceKey: string,
): Promise<AdminAuthResult> {
  const bearer = req.headers.get('authorization') || '';
  const match = bearer.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false, status: 401, error: 'admin_auth_required' };

  const token = match[1].trim();
  if (!token) return { ok: false, status: 401, error: 'admin_auth_required' };

  if (serviceKey && token === serviceKey) {
    return { ok: true, status: 200, userId: null };
  }

  const { data: authData, error: authErr } = await adminClient.auth.getUser(token);
  if (!authErr && authData?.user) {
    const { data: adminRole, error: roleErr } = await adminClient
      .from('admin_roles')
      .select('user_id')
      .eq('user_id', authData.user.id)
      .maybeSingle();

    if (roleErr) return { ok: false, status: 500, error: 'admin_check_failed' };
    if (!adminRole) return { ok: false, status: 403, error: 'admin_required' };
    return { ok: true, status: 200, userId: authData.user.id };
  }

  if (token.startsWith('eyJ')) {
    try {
      const checkRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: serviceKey,
        },
      });
      await checkRes.body?.cancel();
      if (checkRes.ok) {
        return { ok: true, status: 200, userId: null };
      }
    } catch {
      // Fall through to 401
    }
  }

  return { ok: false, status: 401, error: 'admin_auth_required' };
}

async function loadBatchOverlayMap(
  adminClient: ReturnType<typeof createClient>,
  shareId: string,
): Promise<Map<string, BatchOverlaySnapshot>> {
  const map = new Map<string, BatchOverlaySnapshot>();
  try {
    const { data: batchRow } = await adminClient
      .from('publishing_batches')
      .select('id')
      .eq('share_id', shareId)
      .order('completed_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();

    if (!batchRow?.id) return map;

    const { data: snapRows } = await adminClient
      .from('publishing_batch_properties')
      .select('property_id, published_rent, monthly_rent, published_description')
      .eq('batch_id', batchRow.id)
      .eq('published_status', 'published')
      .not('property_id', 'is', null);

    if (Array.isArray(snapRows)) {
      for (const row of snapRows) {
        if (row?.property_id) {
          map.set(String(row.property_id), row as BatchOverlaySnapshot);
        }
      }
    }
  } catch {
    // Non-fatal: canonical row values serve as fallback if batch overlay unavailable
  }
  return map;
}

function normalizeShareToken(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined, colName: string): boolean {
  if (!err) return false;
  return err.code === '42703' || err.code === 'PGRST204' || new RegExp(colName, 'i').test(err.message || '');
}

async function loadShareLinksWithOverrides(
  adminClient: ReturnType<typeof createClient>,
  shareId: string,
): Promise<{
  propertyIds: string[];
  overridesMap: Map<string, ClientOverridesSnapshot>;
  error: { code?: string; message?: string } | null;
}> {
  const overridesMap = new Map<string, ClientOverridesSnapshot>();
  let { data, error } = await adminClient
    .from('property_share_properties')
    .select('property_id, client_overrides')
    .eq('share_id', shareId);

  if (error && isMissingColumnError(error, 'client_overrides')) {
    const fallback = await adminClient
      .from('property_share_properties')
      .select('property_id')
      .eq('share_id', shareId);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    return { propertyIds: [], overridesMap, error };
  }

  const rows = Array.isArray(data) ? data : [];
  const idSet = new Set<string>();
  for (const row of rows) {
    const rec = row as Record<string, unknown>;
    const pid = rec.property_id ? String(rec.property_id) : '';
    if (!pid) continue;
    idSet.add(pid);
    if (rec.client_overrides && typeof rec.client_overrides === 'object') {
      const cleaned = sanitizeClientOverrides(rec.client_overrides);
      if (Object.keys(cleaned).length > 0) overridesMap.set(pid, cleaned);
    }
  }
  return { propertyIds: Array.from(idSet), overridesMap, error: null };
}

async function fetchAllPhotosForPropertyIds(
  supabase: ReturnType<typeof createClient>,
  propertyIds: string[],
): Promise<Array<Record<string, unknown>>> {
  if (!propertyIds.length) return [];
  const chunkSize = 8;
  const pageSize = 1000;
  const chunks: string[][] = [];

  for (let i = 0; i < propertyIds.length; i += chunkSize) {
    chunks.push(propertyIds.slice(i, i + chunkSize));
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunkIds) => {
      const chunkRows: Array<Record<string, unknown>> = [];
      let offset = 0;
      while (true) {
        const { data, error } = await supabase
          .from('property_photos')
          .select(CLIENT_SAFE_PHOTO_SELECT)
          .in('property_id', chunkIds)
          .neq('watermark_status', 'watermarked')
          .order('property_id', { ascending: true })
          .order('display_order', { ascending: true })
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);

        if (error || !Array.isArray(data) || data.length === 0) break;
        chunkRows.push(...(data as Array<Record<string, unknown>>));
        if (data.length < pageSize) break;
        offset += pageSize;
      }
      return chunkRows;
    }),
  );

  return chunkResults.flat();
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') {
    return corsResponse(origin);
  }
  if (req.method !== 'POST') {
    return jsonResp({ error: 'method_not_allowed' }, 405, origin);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResp({ error: 'Missing environment variables' }, 500, origin);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    let body: Record<string, unknown> = {};
    try {
      body = await req.json();
    } catch {
      return jsonResp({ error: 'invalid_json' }, 400, origin);
    }
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (action === 'resolve') {
      const token = normalizeShareToken(body.token);
      if (!token) {
        return jsonResp({ error: 'Missing token' }, 400, origin);
      }

      const tokenHash = await sha256Hex(token);

      const { data: shareData, error: shareError } = await supabase
        .from('property_shares')
        .select('id, expires_at, revoked_at, view_count, client_favorites')
        .eq('token_hash', tokenHash)
        .is('revoked_at', null)
        .maybeSingle();

      if (shareError) {
        return jsonResp({ error: 'share_lookup_failed' }, 500, origin);
      }
      if (!shareData) {
        return jsonResp({ error: 'share_not_found' }, 404, origin);
      }

      if (new Date(shareData.expires_at) < new Date()) {
        return jsonResp({ error: 'share_expired', expires_at: shareData.expires_at }, 410, origin);
      }

      if (body.track_view !== false) {
        void Promise.resolve(
          supabase
            .from('property_shares')
            .update({
              view_count: Number(shareData.view_count || 0) + 1,
              last_viewed_at: new Date().toISOString(),
            })
            .eq('id', shareData.id),
        ).catch(() => {});
      }

      const [linkRes, overlayMap] = await Promise.all([
        loadShareLinksWithOverrides(supabase, shareData.id),
        loadBatchOverlayMap(supabase, shareData.id),
      ]);

      if (linkRes.error) {
        return jsonResp({ error: 'share_links_lookup_failed' }, 500, origin);
      }
      if (linkRes.propertyIds.length === 0) {
        return jsonResp({ properties: [] }, 200, origin);
      }

      const propertyIds = linkRes.propertyIds;

      const [{ data: properties, error: propError }, photos] = await Promise.all([
        supabase
          .from('properties')
          .select(CLIENT_SAFE_PROPERTY_SELECT)
          .in('id', propertyIds)
          .in('status', ['active', 'private_placement']),
        fetchAllPhotosForPropertyIds(supabase, propertyIds),
      ]);

      if (propError) {
        return jsonResp({ error: propError.message }, 500, origin);
      }

      const photoMap: Record<string, Array<Record<string, unknown>>> = {};
      for (const ph of photos) {
        const pid = String(ph.property_id || '');
        if (!pid) continue;
        if (!photoMap[pid]) photoMap[pid] = [];
        photoMap[pid].push(ph);
      }
      for (const pid of Object.keys(photoMap)) {
        photoMap[pid].sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0));
      }

      const enriched = (properties || []).map((prop) => {
        const rec = prop as Record<string, unknown>;
        const pid = String(rec.id);
        return projectClientSafeProperty(
          rec,
          overlayMap.get(pid) || null,
          photoMap[pid] || [],
          linkRes.overridesMap.get(pid) || null,
        );
      });

      return jsonResp({ properties: enriched, client_favorites: Array.isArray((shareData as Record<string, unknown>).client_favorites) ? (shareData as Record<string, unknown>).client_favorites : [] }, 200, origin);
    }

    if (action === 'resolve_property' || action === 'resolve_single') {
      const propertyId = body.property_id || body.id;
      if (!propertyId) {
        return jsonResp({ error: 'Missing property_id' }, 400, origin);
      }

      const rawPropId = String(propertyId).trim();
      const idCandidates = Array.from(new Set([rawPropId, rawPropId.toLowerCase(), rawPropId.toUpperCase()]));

      const { data: property, error: propError } = await supabase
        .from('properties')
        .select(CLIENT_SAFE_PROPERTY_SELECT)
        .in('id', idCandidates)
        .in('status', ['active', 'private_placement'])
        .limit(1)
        .maybeSingle();

      if (propError) {
        return jsonResp({ error: 'property_lookup_failed' }, 500, origin);
      }
      if (!property) {
        return jsonResp({ error: 'property_not_found' }, 404, origin);
      }

      const photos = await fetchAllPhotosForPropertyIds(supabase, [String(property.id)]);
      photos.sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0));

      let overlayMap = new Map<string, BatchOverlaySnapshot>();
      let overridesMap = new Map<string, ClientOverridesSnapshot>();
      let collection: Array<Record<string, unknown>> = [];

      const rawToken = normalizeShareToken(body.token);
      if (rawToken) {
        try {
          const tokenHash = await sha256Hex(rawToken);
          const { data: shareData } = await supabase
            .from('property_shares')
            .select('id, expires_at')
            .eq('token_hash', tokenHash)
            .is('revoked_at', null)
            .gt('expires_at', new Date().toISOString())
            .maybeSingle();

          if (shareData) {
            const [loadedOverlays, linkRes] = await Promise.all([
              loadBatchOverlayMap(supabase, shareData.id),
              loadShareLinksWithOverrides(supabase, shareData.id),
            ]);
            overlayMap = loadedOverlays;
            overridesMap = linkRes.overridesMap;

            const otherIds = linkRes.propertyIds.filter((id) => id && id !== property.id);
            if (otherIds.length > 0) {
              const [{ data: otherProps }, otherPhotos] = await Promise.all([
                supabase
                  .from('properties')
                  .select(CLIENT_SAFE_COLLECTION_SELECT)
                  .in('id', otherIds)
                  .in('status', ['active', 'private_placement']),
                fetchAllPhotosForPropertyIds(supabase, otherIds),
              ]);

              const otherPhotoMap: Record<string, Array<Record<string, unknown>>> = {};
              for (const ph of otherPhotos) {
                const pid = String(ph.property_id || '');
                if (!pid) continue;
                if (!otherPhotoMap[pid]) otherPhotoMap[pid] = [];
                otherPhotoMap[pid].push(ph);
              }
              for (const pid of Object.keys(otherPhotoMap)) {
                otherPhotoMap[pid].sort((a, b) => Number(a.display_order || 0) - Number(b.display_order || 0));
              }

              collection = (otherProps || []).map((p) => {
                const rec = p as Record<string, unknown>;
                const pid = String(rec.id);
                return projectClientSafeProperty(
                  rec,
                  overlayMap.get(pid) || null,
                  otherPhotoMap[pid] || [],
                  overridesMap.get(pid) || null,
                );
              });
            }
          }
        } catch {
          // Non-fatal
        }
      }

      const mainPid = String(property.id);
      const safeProperty = projectClientSafeProperty(
        property as Record<string, unknown>,
        overlayMap.get(mainPid) || null,
        photos,
        overridesMap.get(mainPid) || null,
      );

      return jsonResp({ property: safeProperty, collection }, 200, origin);
    }

    if (action === 'create') {
      const auth = await verifyAdminOrService(req, supabase, supabaseUrl, serviceRoleKey);
      if (!auth.ok) {
        return jsonResp({ error: auth.error }, auth.status, origin);
      }

      const propertyIds = body.property_ids;
      if (!Array.isArray(propertyIds) || propertyIds.length === 0) {
        return jsonResp({ error: 'Missing property_ids' }, 400, origin);
      }

      const cleanIds = Array.from(new Set(propertyIds.map((p) => String(p).trim()).filter(Boolean)));
      if (cleanIds.length === 0) {
        return jsonResp({ error: 'Missing property_ids' }, 400, origin);
      }

      const ttlDays = Math.min(Math.max(Math.round(Number(body.ttl_days) || 90), 1), 365);
      const { rawToken, tokenHash } = await mintShareToken();
      const shareId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
      const shareAlias = typeof body.share_alias === 'string' && body.share_alias.trim()
        ? body.share_alias.trim().slice(0, 80)
        : null;

      const { error: shareInsertErr } = await supabase.from('property_shares').insert({
        id: shareId,
        token_hash: tokenHash,
        created_by: auth.userId || null,
        expires_at: expiresAt,
        ...(shareAlias ? { share_alias: shareAlias } : {}),
      });
      if (shareInsertErr) {
        return jsonResp({ error: shareInsertErr.message }, 500, origin);
      }

      const rawOverridesMap =
        body.overrides_by_property_id && typeof body.overrides_by_property_id === 'object' && !Array.isArray(body.overrides_by_property_id)
          ? (body.overrides_by_property_id as Record<string, unknown>)
          : {};

      const shareLinks = cleanIds.map((pId) => {
        const cleaned = sanitizeClientOverrides(rawOverridesMap[pId]);
        return {
          share_id: shareId,
          property_id: pId,
          ...(Object.keys(cleaned).length > 0 ? { client_overrides: cleaned } : {}),
        };
      });
      const hasAnyOverrides = shareLinks.some((l) => 'client_overrides' in l);
      let { error: linksErr } = await supabase.from('property_share_properties').insert(shareLinks);
      if (linksErr && !hasAnyOverrides && isMissingColumnError(linksErr, 'client_overrides')) {
        const bareLinks = cleanIds.map((pId) => ({ share_id: shareId, property_id: pId }));
        const retry = await supabase.from('property_share_properties').insert(bareLinks);
        linksErr = retry.error;
      }
      if (linksErr) {
        await supabase.from('property_shares').delete().eq('id', shareId);
        return jsonResp({ error: linksErr.message }, 500, origin);
      }

      return jsonResp({ token: rawToken, share_id: shareId, expires_at: expiresAt }, 200, origin);
    }

    if (action === 'update_overrides') {
      const auth = await verifyAdminOrService(req, supabase, supabaseUrl, serviceRoleKey);
      if (!auth.ok) {
        return jsonResp({ error: auth.error }, auth.status, origin);
      }

      const propertyId = typeof body.property_id === 'string' ? body.property_id.trim() : '';
      if (!propertyId) {
        return jsonResp({ error: 'Missing property_id' }, 400, origin);
      }

      let shareId = typeof body.share_id === 'string' ? body.share_id.trim() : '';
      if (!shareId) {
        const token = normalizeShareToken(body.token);
        if (!token) {
          return jsonResp({ error: 'Missing share_id or token' }, 400, origin);
        }
        const tokenHash = await sha256Hex(token);
        const { data: shareData, error: shareErr } = await supabase
          .from('property_shares')
          .select('id')
          .eq('token_hash', tokenHash)
          .maybeSingle();
        if (shareErr) return jsonResp({ error: shareErr.message }, 500, origin);
        if (!shareData?.id) return jsonResp({ error: 'share_not_found' }, 404, origin);
        shareId = String(shareData.id);
      }

      const incoming = sanitizeClientOverrides(body.client_overrides ?? body.overrides ?? {});
      const replaceAll = body.replace === true;

      let nextOverrides: ClientOverridesSnapshot = incoming;
      if (!replaceAll) {
        const { data: existingLink, error: existingErr } = await supabase
          .from('property_share_properties')
          .select('client_overrides')
          .eq('share_id', shareId)
          .eq('property_id', propertyId)
          .maybeSingle();

        if (existingErr) {
          return jsonResp({ error: existingErr.message }, 500, origin);
        }
        if (!existingLink) {
          return jsonResp({ error: 'share_property_link_not_found' }, 404, origin);
        }

        const prev = sanitizeClientOverrides((existingLink as Record<string, unknown>).client_overrides);
        nextOverrides = {
          ...prev,
          ...incoming,
          ...(prev.utility_matrix || incoming.utility_matrix
            ? { utility_matrix: { ...(prev.utility_matrix || {}), ...(incoming.utility_matrix || {}) } }
            : {}),
        };
      }

      const { data: updatedRow, error: updateErr } = await supabase
        .from('property_share_properties')
        .update({ client_overrides: nextOverrides })
        .eq('share_id', shareId)
        .eq('property_id', propertyId)
        .select('share_id, property_id, client_overrides')
        .maybeSingle();

      if (updateErr) {
        return jsonResp({ error: updateErr.message }, 500, origin);
      }
      if (!updatedRow) {
        return jsonResp({ error: 'share_property_link_not_found' }, 404, origin);
      }

      return jsonResp({ ok: true, ...updatedRow }, 200, origin);
    }

    if (action === 'save_favorites') {
      const token = normalizeShareToken(body.token);
      if (!token) {
        return jsonResp({ error: 'Missing token' }, 400, origin);
      }
      const tokenHash = await sha256Hex(token);
      const { data: shareData, error: shareError } = await supabase
        .from('property_shares')
        .select('id, expires_at, revoked_at')
        .eq('token_hash', tokenHash)
        .is('revoked_at', null)
        .maybeSingle();
      if (shareError) {
        return jsonResp({ error: 'share_lookup_failed' }, 500, origin);
      }
      if (!shareData) {
        return jsonResp({ error: 'share_not_found' }, 404, origin);
      }
      if (new Date(shareData.expires_at) < new Date()) {
        return jsonResp({ error: 'share_expired' }, 410, origin);
      }
      const rawFavs = Array.isArray(body.property_ids) ? body.property_ids : (Array.isArray(body.favorite_ids) ? body.favorite_ids : []);
      const cleanReqIds = Array.from(new Set(rawFavs.map((x) => String(x || '').trim()).filter(Boolean))).slice(0, 25);
      const { data: linkedRows } = await supabase
        .from('property_share_properties')
        .select('property_id')
        .eq('share_id', shareData.id);
      const allowedSet = new Set((linkedRows || []).map((r: { property_id?: string | null }) => String(r.property_id || '')));
      const validFavorites = cleanReqIds.filter((id) => allowedSet.has(id));
      const note = typeof body.client_note === 'string' ? body.client_note.trim().slice(0, 500) : '';
      const nowIso = new Date().toISOString();
      const { error: updErr } = await supabase
        .from('property_shares')
        .update({
          client_favorites: validFavorites,
          client_note: note || null,
          favorites_updated_at: nowIso,
        })
        .eq('id', shareData.id);
      if (updErr) {
        return jsonResp({ error: updErr.message }, 500, origin);
      }
      // Best-effort sync back to customer_profiles.interested_property_ids if linked via client_curation_queue
      try {
        const { data: qRows } = await supabase
          .from('client_curation_queue')
          .select('customer_id')
          .eq('share_id', shareData.id)
          .limit(1);
        const cid = Array.isArray(qRows) && qRows[0]?.customer_id ? String(qRows[0].customer_id) : null;
        if (cid) {
          const profPatch: Record<string, unknown> = {
            interested_property_ids: validFavorites,
            last_activity_at: nowIso,
            updated_at: nowIso,
          };
          if (validFavorites.length > 0) {
            profPatch.next_action = note
              ? `Client favorited ${validFavorites.length} home(s): ${note}`
              : `Client favorited ${validFavorites.length} home(s) — ready for tour/application check-in`;
          }
          await supabase.from('customer_profiles').update(profPatch).eq('id', cid);
        }
      } catch {
        // Non-fatal best-effort sync
      }
      return jsonResp({ ok: true, favorites: validFavorites, client_favorites: validFavorites, updated_at: nowIso }, 200, origin);
    }

    if (action === 'revoke') {
      const auth = await verifyAdminOrService(req, supabase, supabaseUrl, serviceRoleKey);
      if (!auth.ok) {
        return jsonResp({ error: auth.error }, auth.status, origin);
      }

      const token = normalizeShareToken(body.token);
      if (!token) {
        return jsonResp({ error: 'Missing token' }, 400, origin);
      }

      const tokenHash = await sha256Hex(token);
      const { data: shareData } = await supabase
        .from('property_shares')
        .select('id')
        .eq('token_hash', tokenHash)
        .maybeSingle();

      if (shareData) {
        await supabase.from('property_share_properties').delete().eq('share_id', shareData.id);
        await supabase.from('property_shares').delete().eq('id', shareData.id);
      }

      return jsonResp({ revoked: true }, 200, origin);
    }

    return jsonResp({ error: 'Invalid action' }, 400, origin);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResp({ error: message }, 500, origin);
  }
});
