// ============================================================
// Choice Properties — import-pipeline-photos Edge Function
//
// Called after publishing a pipeline listing to transfer source
// photos (Zillow/Realtor CDN) into ImageKit and persist them in
// property_photos via add_property_photo RPC.
//
// POST body: { property_id: string, pipeline_id?: string }
// Returns:   { success: true, transferred: number, skipped: number }
//
// Recovered into repo from live v165 and aligned with repository
// auth parity (accepts sb_secret_, verified legacy service_role
// JWT, x-import-secret, or admin JWT).
// ============================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsResponse } from '../_shared/cors.ts';
import { requireAuth } from '../_shared/auth.ts';
import { jsonResponse } from '../_shared/utils.ts';

type ImageEntryObject = {
  url: string;
  fileId: string | null;
  width: number | null;
  height: number | null;
};
type ImageEntry = string | ImageEntryObject;

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function parseImageEntries(raw: unknown): ImageEntry[] {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry: unknown): ImageEntry | null => {
        if (typeof entry === 'string') return entry;
        if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).url === 'string') {
          const obj = entry as Record<string, unknown>;
          return {
            url: obj.url as string,
            fileId: typeof obj.fileId === 'string' ? obj.fileId : null,
            width: typeof obj.width === 'number' ? obj.width : null,
            height: typeof obj.height === 'number' ? obj.height : null,
          };
        }
        return null;
      })
      .filter((entry): entry is ImageEntry => entry !== null);
  } catch {
    return [];
  }
}

function imageEntryUrl(entry: ImageEntry): string {
  return typeof entry === 'string' ? entry : entry.url;
}

function imageEntryFileId(entry: ImageEntry): string | null {
  return typeof entry === 'string' ? null : entry.fileId ?? null;
}

const MAX_PHOTOS = 40;
const BATCH_SIZE = 12;
const FETCH_TIMEOUT = 12_000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse(req.headers.get('origin'));

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SERVICE_ROLE_KEY') || '';
  const IMPORT_SECRET = Deno.env.get('SHORTCUT_IMPORT_SECRET') ?? '';

  // Server-side auth parity: new sb_secret_, verified legacy service_role JWT, or shared import secret.
  const authHeader = req.headers.get('authorization') ?? '';
  const callerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
  const importSecret = req.headers.get('x-import-secret') ?? '';

  let isServiceRole = Boolean(callerToken && SERVICE_KEY && constantTimeEqual(callerToken, SERVICE_KEY));
  if (!isServiceRole && callerToken && SERVICE_KEY && SUPABASE_URL && callerToken.startsWith('eyJ')) {
    try {
      const checkRes = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1`, {
        headers: {
          Authorization: `Bearer ${callerToken}`,
          apikey: SERVICE_KEY,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (checkRes.ok) isServiceRole = true;
    } catch {
      // Fail closed on verification error
    }
  }
  const isImportSecret = IMPORT_SECRET.length > 0 && importSecret.length > 0 && constantTimeEqual(importSecret, IMPORT_SECRET);

  if (!isServiceRole && !isImportSecret) {
    const auth = await requireAuth(req);
    if (!auth.ok) return auth.response;
    const { supabase: authClient, user } = auth;
    const { data: role } = await authClient.from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
    if (!role) {
      return jsonResponse({ success: false, error: 'Admin access required' }, 403, {}, req);
    }
  }

  let pipeline_id: string | null = null;
  let property_id: string | undefined;
  try {
    const body = await req.json();
    pipeline_id = body.pipeline_id ?? null;
    property_id = body.property_id;
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON body' }, 400, {}, req);
  }

  if (!property_id) {
    return jsonResponse({ success: false, error: 'property_id is required' }, 400, {}, req);
  }

  const IMAGEKIT_PRIVATE_KEY = Deno.env.get('IMAGEKIT_PRIVATE_KEY');
  if (!IMAGEKIT_PRIVATE_KEY) {
    return jsonResponse({ success: false, error: 'ImageKit not configured' }, 500, {}, req);
  }

  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY);

  const query = adminClient.schema('pipeline').from('pipeline_properties').select('id, original_image_urls');
  const { data: pipeline, error: pErr } = pipeline_id
    ? await query.eq('id', pipeline_id).single()
    : await query.eq('choice_property_id', property_id).maybeSingle();

  const resolvedPipelineId = pipeline?.id ?? pipeline_id ?? null;
  if (pErr) {
    return jsonResponse({ success: false, error: 'Pipeline lookup failed: ' + pErr.message }, 500, {}, req);
  }
  if (!pipeline) {
    return jsonResponse({ success: true, transferred: 0, skipped: 0, no_source: true }, 200, {}, req);
  }

  const urls = parseImageEntries(pipeline.original_image_urls);
  if (!urls.length) {
    return jsonResponse({ success: true, transferred: 0, skipped: 0 }, 200, {}, req);
  }

  // Dedup guard: resume partial imports without duplicating existing rows.
  const { data: existingPhotos } = await adminClient
    .from('property_photos')
    .select('url,file_id')
    .eq('property_id', property_id);
  const existingSet = new Set<string>();
  if (Array.isArray(existingPhotos)) {
    existingPhotos.forEach((row: { url?: string | null; file_id?: string | null }) => {
      if (row.file_id) existingSet.add(row.file_id);
      if (row.url) existingSet.add(row.url);
    });
  }

  const remainingSlots = Math.max(0, MAX_PHOTOS - (Array.isArray(existingPhotos) ? existingPhotos.length : 0));
  const toProcess = urls
    .filter((entry) => {
      const url = imageEntryUrl(entry);
      const fileId = imageEntryFileId(entry);
      return Boolean(url) && !existingSet.has(url) && (!fileId || !existingSet.has(fileId));
    })
    .slice(0, remainingSlots);

  if (toProcess.length === 0) {
    return jsonResponse(
      {
        success: false,
        already_imported: true,
        existing: existingPhotos?.length ?? 0,
        error: `Property already has ${existingPhotos?.length ?? 0} photo(s). Nothing new to import.`,
      },
      409,
      {},
      req,
    );
  }

  const nextDisplayOrder = Array.isArray(existingPhotos) ? existingPhotos.length : 0;
  const credentials = btoa(`${IMAGEKIT_PRIVATE_KEY}:`);

  async function transferPhoto(entry: ImageEntry, index: number): Promise<boolean> {
    try {
      const url = imageEntryUrl(entry);
      const fileId = imageEntryFileId(entry);

      if (url.includes('ik.imagekit.io')) {
        const { error: rpcErr } = await adminClient.rpc('add_property_photo', {
          p_property_id: property_id,
          p_url: url,
          p_file_id: fileId,
          p_alt_text: null,
          p_caption: null,
          p_width: typeof entry !== 'string' ? entry.width ?? null : null,
          p_height: typeof entry !== 'string' ? entry.height ?? null : null,
          p_display_order: nextDisplayOrder + index,
          p_is_hero: nextDisplayOrder + index === 0,
        });
        if (rpcErr) {
          console.error(`[import-pipeline-photos] add_property_photo failed for existing ImageKit URL (photo ${index + 1}):`, rpcErr);
          return false;
        }
        return true;
      }

      const fetchHeaders: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache',
      };
      try {
        const u = new URL(url);
        if (u.hostname.includes('zillow')) fetchHeaders['Referer'] = 'https://www.zillow.com/';
        else if (u.hostname.includes('realtor')) fetchHeaders['Referer'] = 'https://www.realtor.com/';
        else if (u.hostname.includes('apartments')) fetchHeaders['Referer'] = 'https://www.apartments.com/';
        else if (u.hostname.includes('redfin')) fetchHeaders['Referer'] = 'https://www.redfin.com/';
      } catch {
        // Ignore malformed URLs during referer detection
      }

      const imgRes = await fetch(url, {
        headers: fetchHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!imgRes.ok) return false;

      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      const buffer = await imgRes.arrayBuffer();
      const extMap: Record<string, string> = {
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
      };
      const mimeBase = contentType.split(';')[0].trim().toLowerCase();
      const ext = extMap[mimeBase] || 'jpg';
      const fileName = `photo_${index + 1}.${ext}`;

      const formData = new FormData();
      formData.append('file', new Blob([buffer], { type: mimeBase }), fileName);
      formData.append('fileName', fileName);
      formData.append('folder', `/properties/${property_id}`);

      const ikRes = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
        method: 'POST',
        headers: { Authorization: `Basic ${credentials}` },
        body: formData,
      });
      if (!ikRes.ok) {
        const errText = await ikRes.text().catch(() => `HTTP ${ikRes.status}`);
        console.error(`[import-pipeline-photos] ImageKit upload error (photo ${index + 1}):`, errText);
        return false;
      }

      const ikData = await ikRes.json();
      const ikUrl = ikData.url;
      const ikFileId = ikData.fileId ?? '';
      const imgW = ikData.width ?? null;
      const imgH = ikData.height ?? null;

      if ((imgW !== null && imgW < 300) || (imgH !== null && imgH < 300)) {
        console.log(`[import-pipeline-photos] Skipping thumbnail ${imgW}x${imgH} at photo ${index + 1}`);
        await fetch(`https://api.imagekit.io/v1/files/${ikFileId}`, {
          method: 'DELETE',
          headers: { Authorization: `Basic ${credentials}` },
        }).catch(() => {});
        return false;
      }

      const { error: rpcErr } = await adminClient.rpc('add_property_photo', {
        p_property_id: property_id,
        p_url: ikUrl,
        p_file_id: ikFileId,
        p_alt_text: null,
        p_caption: null,
        p_width: imgW,
        p_height: imgH,
        p_display_order: nextDisplayOrder + index,
        p_is_hero: nextDisplayOrder + index === 0,
      });
      if (rpcErr) {
        console.error(`[import-pipeline-photos] add_property_photo failed (photo ${index + 1}):`, rpcErr);
        return false;
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[import-pipeline-photos] Error processing photo ${index + 1}:`, msg);
      return false;
    }
  }

  let transferred = 0;
  let skipped = 0;
  for (let batchStart = 0; batchStart < toProcess.length; batchStart += BATCH_SIZE) {
    const batch = toProcess.slice(batchStart, batchStart + BATCH_SIZE);
    const results = await Promise.all(batch.map((entry, i) => transferPhoto(entry, batchStart + i)));
    for (const ok of results) {
      if (ok) transferred++;
      else skipped++;
    }
  }

  if (transferred > 0) {
    await adminClient.from('properties').update({ status: 'active' }).eq('id', property_id).eq('status', 'draft');
    if (resolvedPipelineId) {
      await adminClient
        .schema('pipeline')
        .from('pipeline_properties')
        .update({
          photo_import_status: 'ok',
          last_photo_import_error: null,
          last_photo_import_at: new Date().toISOString(),
        })
        .eq('id', resolvedPipelineId);
    }
  } else if (resolvedPipelineId) {
    const reason = toProcess.length
      ? `All ${toProcess.length} source photo(s) failed to transfer (fetch/upload/thumbnail-reject errors — see function logs).`
      : 'No source photos available to transfer.';
    await adminClient
      .schema('pipeline')
      .from('pipeline_properties')
      .update({
        photo_import_status: 'failed',
        last_photo_import_error: reason,
        last_photo_import_at: new Date().toISOString(),
      })
      .eq('id', resolvedPipelineId);
  }

  return jsonResponse({ success: true, transferred, skipped }, 200, {}, req);
});
