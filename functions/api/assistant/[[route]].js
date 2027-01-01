import {
  corsHeaders,
  jsonResponse,
  getSupabaseConfig,
  sbFetch,
  readBody,
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  findByIdentifier,
  linkCustomers,
  addMessage,
  updateMessage,
  addNote,
  deleteNote,
  getPolicies,
  updatePolicies,
  exportAll,
  importAll,
  generateReply,
  ingestExternalInquiry,
} from '../../_lib/assistant-core.js';
import { onRequestPost as handleQuickDraftPost } from './quick-draft.js';

async function verifyAssistantAccess(request, env, allowInboundSecret = false) {
  const { url, serviceKey } = getSupabaseConfig(env);
  const authHeader = request.headers.get('authorization') || '';
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = m ? m[1].trim() : '';

  if (allowInboundSecret) {
    const relaySecret = String(env.GAS_RELAY_SECRET || env.SHORTCUT_IMPORT_SECRET || '').trim();
    const hdrSecret = String(request.headers.get('x-inbound-secret') || request.headers.get('x-import-secret') || '').trim();
    if (relaySecret && hdrSecret && relaySecret === hdrSecret) {
      return { ok: true, actor: 'inbound_relay' };
    }
  }

  if (!token) {
    return { ok: false, status: 401, error: 'admin_auth_required' };
  }
  if (serviceKey && token === serviceKey) {
    return { ok: true, actor: 'service_role' };
  }
  if (!url || !serviceKey) {
    return { ok: false, status: 503, error: 'assistant_auth_unconfigured' };
  }
  // Verify user JWT against Supabase Auth + admin_roles
  const uRes = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
  });
  if (uRes.ok) {
    const user = await uRes.json().catch(() => null);
    if (user?.id) {
      const rRes = await fetch(`${url}/rest/v1/admin_roles?user_id=eq.${encodeURIComponent(user.id)}&select=user_id&limit=1`, {
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      });
      const roles = rRes.ok ? await rRes.json().catch(() => []) : [];
      if (Array.isArray(roles) && roles.length > 0) {
        return { ok: true, actor: user.email || user.id };
      }
      return { ok: false, status: 403, error: 'admin_required' };
    }
  }
  // Support verified legacy service_role JWT
  if (token.startsWith('eyJ')) {
    const admRes = await fetch(`${url}/auth/v1/admin/users?page=1&per_page=1`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
    });
    if (admRes.ok) return { ok: true, actor: 'service_role_jwt' };
  }
  return { ok: false, status: 401, error: 'invalid_session' };
}

export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();
  const urlObj = new URL(request.url);
  const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  try {
    // 1. GET /api/assistant/customers
    if (pathname === '/api/assistant/customers' && method === 'GET') {
      const search = urlObj.searchParams.get('search') || '';
      const phone_last4 = urlObj.searchParams.get('phone_last4') || '';
      const alias = urlObj.searchParams.get('alias') || '';
      const customers = await listCustomers(env, { search, phone_last4, alias });
      return jsonResponse({ ok: true, customers });
    }

    // 2. POST /api/assistant/customers
    if (pathname === '/api/assistant/customers' && method === 'POST') {
      const body = await readBody(request);
      const customer = await createCustomer(env, body);
      return jsonResponse({ ok: true, customer }, 201);
    }

    // 3. POST /api/assistant/customers/lookup
    if (pathname === '/api/assistant/customers/lookup' && method === 'POST') {
      const body = await readBody(request);
      const result = await findByIdentifier(env, body.identifier);
      if (!result) {
        return jsonResponse({ ok: true, found: false });
      }
      if (result.collision) {
        return jsonResponse({
          ok: true,
          found: true,
          collision: true,
          matches: result.matches,
          phone_last4: result.phone_last4,
        });
      }
      return jsonResponse({ ok: true, found: true, customer: result });
    }

    // 4. POST /api/assistant/customers/link
    if (pathname === '/api/assistant/customers/link' && method === 'POST') {
      const body = await readBody(request);
      const { primaryId, secondaryId } = body;
      if (!primaryId || !secondaryId) {
        return jsonResponse({ ok: false, error: 'primaryId and secondaryId are required' }, 400);
      }
      const linked = await linkCustomers(env, primaryId, secondaryId);
      if (!linked) {
        return jsonResponse({ ok: false, error: 'One or both customers not found' }, 404);
      }
      return jsonResponse({ ok: true, customer: linked });
    }

    // 5 & 6. GET / PUT /api/assistant/customers/:id
    const custIdMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)$/);
    if (custIdMatch && method === 'GET') {
      const customer = await getCustomer(env, custIdMatch[1]);
      if (!customer) return jsonResponse({ ok: false, error: 'Customer not found' }, 404);
      return jsonResponse({ ok: true, customer });
    }
    if (custIdMatch && method === 'PUT') {
      const body = await readBody(request);
      const updated = await updateCustomer(env, custIdMatch[1], body);
      if (!updated) return jsonResponse({ ok: false, error: 'Customer not found' }, 404);
      return jsonResponse({ ok: true, customer: updated });
    }

    // 7. POST /api/assistant/customers/:id/messages
    const custMsgMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)\/messages$/);
    if (custMsgMatch && method === 'POST') {
      const body = await readBody(request);
      const message = await addMessage(env, custMsgMatch[1], body);
      if (!message) return jsonResponse({ ok: false, error: 'Customer not found' }, 404);
      return jsonResponse({ ok: true, message }, 201);
    }

    // 8. PATCH /api/assistant/customers/:id/messages/:msgId
    const patchMsgMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)\/messages\/([a-zA-Z0-9_-]+)$/);
    if (patchMsgMatch && method === 'PATCH') {
      const body = await readBody(request);
      const updatedMsg = await updateMessage(env, patchMsgMatch[1], patchMsgMatch[2], body);
      if (!updatedMsg) return jsonResponse({ ok: false, error: 'Message not found' }, 404);
      return jsonResponse({ ok: true, message: updatedMsg });
    }

    // 9. POST /api/assistant/customers/:id/notes
    const custNoteMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)\/notes$/);
    if (custNoteMatch && method === 'POST') {
      const body = await readBody(request);
      const note = await addNote(env, custNoteMatch[1], body);
      if (!note) return jsonResponse({ ok: false, error: 'Customer not found' }, 404);
      return jsonResponse({ ok: true, note }, 201);
    }

    // 10. DELETE /api/assistant/customers/:id/notes/:noteId
    const delNoteMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)\/notes\/([a-zA-Z0-9_-]+)$/);
    if (delNoteMatch && method === 'DELETE') {
      const deleted = await deleteNote(env, delNoteMatch[1], delNoteMatch[2]);
      return jsonResponse({ ok: true, deleted });
    }

    // 11. POST /api/assistant/mobile-quick
    if (pathname === '/api/assistant/mobile-quick' && method === 'POST') {
      return handleQuickDraftPost(context);
    }

    // 12. POST /api/assistant/generate-reply
    if (pathname === '/api/assistant/generate-reply' && method === 'POST') {
      const body = await readBody(request);
      const { customerId, incomingMessage } = body;
      if (!customerId || !incomingMessage) {
        return jsonResponse({ ok: false, error: 'customerId and incomingMessage are required' }, 400);
      }
      const replyResult = await generateReply(env, { customerId, incomingMessage });
      return jsonResponse({ ok: true, ...replyResult });
    }

    // 13. GET /api/assistant/export
    if (pathname === '/api/assistant/export' && method === 'GET') {
      const exportData = await exportAll(env);
      return jsonResponse({ ok: true, export: exportData });
    }

    // 14. POST /api/assistant/import
    if (pathname === '/api/assistant/import' && method === 'POST') {
      const body = await readBody(request);
      const importResult = await importAll(env, body.backup || body);
      return jsonResponse({ ok: true, ...importResult });
    }

    // 15. GET & PUT /api/assistant/policies
    if (pathname === '/api/assistant/policies' && method === 'GET') {
      const policies = await getPolicies(env);
      return jsonResponse({ ok: true, policies });
    }
    if (pathname === '/api/assistant/policies' && method === 'PUT') {
      const body = await readBody(request);
      const policies = await updatePolicies(env, body.policies || body);
      return jsonResponse({ ok: true, policies });
    }

    // 16. GET /api/assistant/active-properties
    if (pathname === '/api/assistant/active-properties' && method === 'GET') {
      const city = urlObj.searchParams.get('city') || '';
      const { url, serviceKey, anonKey } = getSupabaseConfig(env);
      const readKey = serviceKey || anonKey;
      let queryUrl = `${url}/rest/v1/properties?status=eq.active&select=id,title,address,city,state,zip,monthly_rent,bedrooms,bathrooms,property_type,status&order=updated_at.desc&limit=30`;
      if (city) {
        queryUrl += `&city=ilike.*${encodeURIComponent(city)}*`;
      }
      try {
        if (readKey) {
          const pRes = await fetch(queryUrl, {
            headers: { apikey: readKey, Authorization: `Bearer ${readKey}` },
          });
          if (pRes.ok) {
            const rawProps = await pRes.json().catch(() => []);
            const properties = (Array.isArray(rawProps) ? rawProps : []).map((p) => ({
              ...p,
              zip_code: p.zip,
              price: p.monthly_rent,
            }));
            return jsonResponse({ ok: true, properties });
          }
        }
      } catch (_) {}
      return jsonResponse({ ok: true, properties: [] });
    }

    // 17. GET /api/assistant/publishing-history
    if (pathname === '/api/assistant/publishing-history' && method === 'GET') {
      const limit = Math.min(Math.max(parseInt(urlObj.searchParams.get('limit') || '25', 10), 1), 100);
      const market = urlObj.searchParams.get('market') || null;
      const batchId = urlObj.searchParams.get('batch_id') || null;
      const rpcRes = await sbFetch(env, '/rest/v1/rpc/pipeline_get_publishing_history', {
        method: 'POST',
        body: JSON.stringify({ p_limit: limit, p_market: market, p_batch_id: batchId }),
      });
      const data = await rpcRes.json().catch(() => ({}));
      if (!rpcRes.ok) {
        const isMissing = rpcRes.status === 404 || String(data?.message || data?.code).includes('PGRST202');
        return jsonResponse(
          { ok: false, migrationPending: isMissing, batches: [], error: data?.message || 'Failed to fetch publishing history' },
          isMissing ? 200 : rpcRes.status
        );
      }
      return jsonResponse(data);
    }

    // 18. GET /api/assistant/pipeline-recovery
    if (pathname === '/api/assistant/pipeline-recovery' && method === 'GET') {
      const rpcRes = await sbFetch(env, '/rest/v1/rpc/pipeline_get_recoverable_batches', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const data = await rpcRes.json().catch(() => ({}));
      if (!rpcRes.ok) {
        const isMissing = rpcRes.status === 404 || String(data?.message || data?.code).includes('PGRST202');
        return jsonResponse(
          { ok: false, migrationPending: isMissing, batches: [], error: data?.message || 'Failed to fetch recoverable batches' },
          isMissing ? 200 : rpcRes.status
        );
      }
      return jsonResponse(data);
    }

    // 19. POST /api/assistant/pipeline-recovery/restore
    if (pathname === '/api/assistant/pipeline-recovery/restore' && method === 'POST') {
      const body = await readBody(request);
      const batchId = typeof body.batch_id === 'string' ? body.batch_id.trim() : '';
      if (!batchId) return jsonResponse({ ok: false, error: 'batch_id is required' }, 400);
      const pipelineIds = Array.isArray(body.pipeline_ids) && body.pipeline_ids.length > 0 ? body.pipeline_ids : null;
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Explicit restoration requested via API';
      const rpcRes = await sbFetch(env, '/rest/v1/rpc/pipeline_restore_batch', {
        method: 'POST',
        body: JSON.stringify({ p_batch_id: batchId, p_pipeline_ids: pipelineIds, p_reason: reason }),
      });
      const data = await rpcRes.json().catch(() => ({}));
      return jsonResponse(data, rpcRes.ok && data?.ok ? 200 : 400);
    }

    // 20. POST /api/assistant/pipeline-recovery/purge-expired (Stage 2 expired >24h cleanup trigger)
    if (pathname === '/api/assistant/pipeline-recovery/purge-expired' && method === 'POST') {
      const body = await readBody(request);
      const dryRun = Boolean(body.dry_run);
      const limit = Math.min(Math.max(Number(body.limit) || 100, 1), 500);
      const { url, serviceKey } = getSupabaseConfig(env);
      const cronSecret = request.headers.get('x-cron-secret') || env.CRON_SECRET || '';
      const callerAuth = request.headers.get('authorization') || '';
      if (cronSecret || callerAuth) {
        const fnRes = await fetch(`${url}/functions/v1/purge-expired-pipeline-recovery`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cronSecret ? { 'x-cron-secret': cronSecret } : { Authorization: callerAuth }),
          },
          body: JSON.stringify({ dry_run: dryRun, limit }),
        });
        const data = await fnRes.json().catch(() => ({}));
        return jsonResponse(data, fnRes.ok ? 200 : fnRes.status);
      }

      const claimRes = await sbFetch(env, '/rest/v1/rpc/pipeline_claim_expired_recovery', {
        method: 'POST',
        body: JSON.stringify({ p_limit: limit }),
      });
      const claimData = await claimRes.json().catch(() => ({}));
      if (!claimRes.ok || claimData?.ok === false) {
        return jsonResponse(claimData, claimRes.ok ? 400 : claimRes.status);
      }
      const items = Array.isArray(claimData?.items) ? claimData.items : [];
      if (items.length === 0 || dryRun) {
        return jsonResponse({
          ok: true,
          dry_run: dryRun,
          expired_found: items.length,
          purged_count: 0,
          storage_deleted_count: 0,
          checked_at: claimData?.checked_at || new Date().toISOString(),
        });
      }

      const errorsById = {};
      let storageDeleted = 0;
      for (const item of items) {
        const paths = Array.isArray(item.raw_storage_paths)
          ? item.raw_storage_paths.filter((p) => typeof p === 'string' && p.length > 0)
          : [];
        if (paths.length > 0 && serviceKey) {
          const rmRes = await fetch(`${url}/storage/v1/object/pipeline-raw-payloads`, {
            method: 'DELETE',
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ prefixes: paths }),
          });
          if (!rmRes.ok) {
            const errTxt = await rmRes.text().catch(() => String(rmRes.status));
            errorsById[item.id] = `storage_remove_failed: ${errTxt}`;
          } else {
            storageDeleted += paths.length;
          }
        }
      }

      const finRes = await sbFetch(env, '/rest/v1/rpc/pipeline_finalize_permanent_purge', {
        method: 'POST',
        body: JSON.stringify({ p_archive_ids: items.map((i) => i.id), p_errors: errorsById }),
      });
      const finData = await finRes.json().catch(() => ({}));
      if (!finRes.ok) {
        return jsonResponse(finData, finRes.status);
      }
      return jsonResponse({
        ok: true,
        dry_run: false,
        expired_found: items.length,
        purged_count: finData?.purged || 0,
        storage_deleted_count: storageDeleted,
        errors_count: finData?.errors || 0,
        purged_at: finData?.purged_at || new Date().toISOString(),
      });
    }

    return jsonResponse({ ok: false, error: 'Endpoint not found' }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || 'Internal server error' }, 500);
  }
}
