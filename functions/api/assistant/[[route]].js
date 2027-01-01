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
  ingestExternalInquiryBatch,
  verifyAssistantAccess,
  getMobileCopilotSync,
  coachDraft,
  listLearnedRules,
  saveLearnedRule,
  deleteLearnedRule,
  extractAndSaveVoiceNote,
  subscribeCopilotPush,
  dispatchCopilotWebPush,
  dismissCustomerThread,
  reopenCustomerThread,
  archiveOldMessages,
  getLatestTakeoutReport,
  analyzeAndSaveTakeoutReport,
  getReminderSettings,
  updateReminderSettings,
  getReminderPendingCounts,
  evaluateAndSendSmartReminder,
  logCopiedReply,
  chatWithCustomerAi,
  resolveOrAutoCreate,
  stripGoogleVoiceBoilerplate,
  detectAndTranslateToEnglish,
  translateEnglishReply,
  extractPreferenceUpdates,
  maybeAutoEnqueueCuration,
  getKeyPoolOverview,
  manageKeyPool,
  prepareCurationReplyDraft,
} from '../../_lib/assistant-core.js';


export async function onRequest(context) {
  const { request, env } = context;
  const method = request.method.toUpperCase();
  const urlObj = new URL(request.url);
  const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const isQuickQuick = pathname === '/api/assistant/quick-draft' || pathname === '/api/assistant/mobile-quick';
  const isInboundPost = (pathname === '/api/assistant/inbound' || pathname === '/api/assistant/reminders/check') && method === 'POST';
  const authCheck = await verifyAssistantAccess(request, env, isInboundPost || isQuickQuick);
  if (!authCheck.ok && !isQuickQuick) {
    return jsonResponse({ ok: false, error: authCheck.error || 'unauthorized' }, authCheck.status || 401);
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
      const wu = typeof context.waitUntil === 'function' ? context.waitUntil.bind(context) : null;
      await maybeAutoEnqueueCuration(env, updated, wu, { auto: true }).catch(() => {});
      return jsonResponse({ ok: true, customer: updated });
    }

    // 7. POST /api/assistant/customers/:id/messages
    const custMsgMatch = pathname.match(/^\/api\/assistant\/customers\/([a-zA-Z0-9_-]+)\/messages$/);
    if (custMsgMatch && method === 'POST') {
      const body = await readBody(request);
      const cid = custMsgMatch[1];
      let msgPayload = { ...body };
      if ((msgPayload.sender || 'customer') === 'customer' && msgPayload.message_text) {
        const cleaned = stripGoogleVoiceBoilerplate(msgPayload.message_text);
        const det = await detectAndTranslateToEnglish(env, cleaned);
        msgPayload.message_text = cleaned;
        msgPayload.metadata = {
          ...(msgPayload.metadata && typeof msgPayload.metadata === 'object' ? msgPayload.metadata : {}),
          ...(!det.isEnglish ? {
            detected_language: det.languageCode,
            language_label: det.languageLabel,
            english_translation: det.englishText,
          } : {}),
        };
        const extracted = {
          ...extractPreferenceUpdates(cleaned),
          ...(!det.isEnglish ? extractPreferenceUpdates(det.englishText) : {}),
        };
        if (Object.keys(extracted).length > 0) {
          await updateCustomer(env, cid, extracted).catch(() => {});
        }
      }
      const message = await addMessage(env, cid, msgPayload);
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

    // 12. POST /api/assistant/generate-reply
    if (pathname === '/api/assistant/generate-reply' && method === 'POST') {
      const body = await readBody(request);
      const { customerId, incomingMessage, operatorNotes, targetLanguage, targetLanguageLabel, detectedEnglish } = body;
      if (!customerId || !incomingMessage) {
        return jsonResponse({ ok: false, error: 'customerId and incomingMessage are required' }, 400);
      }
      const replyResult = await generateReply(env, {
        customerId,
        incomingMessage: stripGoogleVoiceBoilerplate(incomingMessage),
        operatorNotes: typeof operatorNotes === 'string' ? operatorNotes : '',
        targetLanguage: typeof targetLanguage === 'string' ? targetLanguage : '',
        targetLanguageLabel: typeof targetLanguageLabel === 'string' ? targetLanguageLabel : '',
        detectedEnglish: typeof detectedEnglish === 'string' ? detectedEnglish : '',
      });
      if (replyResult?.draftText) {
        await addMessage(env, customerId, {
          sender: 'assistant',
          message_text: replyResult.draftText,
          channel: 'google_voice',
          status: 'draft',
          metadata: {
            modelUsed: replyResult.modelUsed || 'gemini',
            source: 'manual_draft',
            ...(replyResult.targetLanguage && replyResult.targetLanguage !== 'en' ? {
              target_language: replyResult.targetLanguage,
              language_label: replyResult.languageLabel,
              english_text: replyResult.englishText,
            } : {}),
          },
        }).catch(() => {});
      }
      return jsonResponse({ ok: true, ...replyResult });
    }

    // 12b. POST /api/assistant/inbound (Fast Async Single or Batch Google Voice Relay)
    if (pathname === '/api/assistant/inbound' && method === 'POST') {
      const body = await readBody(request);
      const waitUntil = typeof context.waitUntil === 'function' ? (p) => context.waitUntil(p) : null;
      const syncMode = urlObj.searchParams.get('sync') === '1';
      if (Array.isArray(body?.messages)) {
        const batchResult = await ingestExternalInquiryBatch(env, body.messages, {
          deferEffects: !syncMode,
          waitUntil,
        });
        const status = batchResult.failed > 0 && batchResult.ingested === 0 && batchResult.deduplicated === 0 ? 500 : (batchResult.ingested > 0 ? 202 : 200);
        return jsonResponse(batchResult, status);
      }
      const inboundResult = await ingestExternalInquiry(env, body, {
        deferEffects: !syncMode,
        waitUntil,
      });
      const status = inboundResult?.deduplicated ? 200 : (inboundResult?.queued ? 202 : 201);
      return jsonResponse({ ok: true, ...inboundResult }, status);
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
      const vis = urlObj.searchParams.get('visibility') === 'active' ? 'status=eq.active' : 'status=in.(active,private_placement)';
      const { url, serviceKey, anonKey } = getSupabaseConfig(env);
      const readKey = serviceKey || anonKey;
      let queryUrl = `${url}/rest/v1/properties?${vis}&source_status=neq.off_market&select=id,title,address,city,state,zip,monthly_rent,bedrooms,bathrooms,property_type,status,availability_state&order=updated_at.desc&limit=40`;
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


    // 21. GET /api/assistant/sync (Mobile Pocket Copilot Delta Sync)
    if (pathname === '/api/assistant/sync' && method === 'GET') {
      const since = urlObj.searchParams.get('since') || null;
      const limit = Number(urlObj.searchParams.get('limit') || 80);
      const source = urlObj.searchParams.get('source') || 'google_voice';
      const syncData = await getMobileCopilotSync(env, { since, limit, source });
      return jsonResponse(syncData);
    }

    // 22. POST /api/assistant/coach (AI Draft Twist + Persistent Rule Coaching)
    if (pathname === '/api/assistant/coach' && method === 'POST') {
      const body = await readBody(request);
      const customerId = body.customerId || body.customer_id;
      if (!customerId) return jsonResponse({ ok: false, error: 'customerId is required' }, 400);
      const res = await coachDraft(env, {
        customerId,
        currentDraft: body.currentDraft || body.current_draft || '',
        instruction: body.instruction || '',
        preset: body.preset || '',
        saveRule: body.saveRule === true || body.save_rule === true,
        ruleCategory: body.ruleCategory || body.rule_category || 'tone',
        actor: authCheck.actor || 'operator',
      });
      return jsonResponse(res);
    }

    // 23. GET/POST/DELETE /api/assistant/rules (Permanent Learned AI Rules)
    if (pathname === '/api/assistant/rules' && method === 'GET') {
      const rules = await listLearnedRules(env);
      return jsonResponse({ ok: true, rules });
    }
    if (pathname === '/api/assistant/rules' && method === 'POST') {
      const body = await readBody(request);
      const rule = await saveLearnedRule(env, {
        rule_text: body.rule_text || body.rule || '',
        category: body.category || 'general',
        example_before: body.example_before || null,
        example_after: body.example_after || null,
        created_by: authCheck.actor || 'operator',
      });
      return jsonResponse({ ok: true, rule }, 201);
    }
    const delRuleMatch = pathname.match(/^\/api\/assistant\/rules\/([^/]+)$/);
    if (delRuleMatch && method === 'DELETE') {
      await deleteLearnedRule(env, decodeURIComponent(delRuleMatch[1]));
      return jsonResponse({ ok: true });
    }

    // 24. POST /api/assistant/voice-note (Save Internal Note + Auto-Extract Client Preferences)
    if (pathname === '/api/assistant/voice-note' && method === 'POST') {
      const body = await readBody(request);
      const customerId = body.customerId || body.customer_id;
      const noteText = body.noteText || body.note_text || body.text;
      if (!customerId || !noteText) return jsonResponse({ ok: false, error: 'customerId and noteText are required' }, 400);
      const out = await extractAndSaveVoiceNote(env, {
        customerId,
        noteText,
        author: authCheck.actor || 'Operator (iPhone)',
      });
      return jsonResponse(out, 201);
    }

    // 25. Web Push (iPhone Home-Screen Lock-Screen Alerts, $0 Cost)
    if (pathname === '/api/assistant/vapid-public-key' && method === 'GET') {
      return jsonResponse({ ok: true, publicKey: String(env?.VAPID_PUBLIC_KEY || '').trim() || null });
    }
    if (pathname === '/api/assistant/push/subscribe' && method === 'POST') {
      const body = await readBody(request);
      const sub = await subscribeCopilotPush(env, {
        userId: authCheck.userId || null,
        subscription: body.subscription || body,
        deviceLabel: body.deviceLabel || body.device_label || 'iPhone Copilot',
      });
      return jsonResponse({ ok: true, subscription: sub }, 201);
    }
    if (pathname === '/api/assistant/push/test' && method === 'POST') {
      const body = await readBody(request);
      const result = await dispatchCopilotWebPush(env, {
        title: body.title || 'Choice Copilot Live',
        body: body.body || 'Lock-screen alerts are active for incoming chats and curated batches.',
        url: '/copilot/?tab=action',
        tag: 'copilot-test',
      });
      return jsonResponse(result);
    }

    // 26. POST /api/assistant/curation-action (Unified Proxy to client-curation Edge Function)
    if (pathname === '/api/assistant/curation-action' && method === 'POST') {
      if (!authCheck.ok || authCheck.actor === 'inbound_relay') {
        return jsonResponse({ ok: false, error: 'admin_required' }, 403);
      }
      const body = await readBody(request);
      const { url, serviceKey } = getSupabaseConfig(env);
      if (!url || !serviceKey) return jsonResponse({ ok: false, error: 'supabase_unconfigured' }, 503);
      const curRes = await fetch(`${url}/functions/v1/client-curation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify(body),
      });
      const curData = await curRes.json().catch(() => ({ ok: false, error: 'invalid_curation_response' }));
      return jsonResponse(curData, curRes.ok ? 200 : curRes.status);
    }


    // 27. POST /api/assistant/quick-draft & /api/assistant/mobile-quick (iPhone Back-Tap / Shortcuts)
    if ((pathname === '/api/assistant/quick-draft' || pathname === '/api/assistant/mobile-quick') && method === 'POST') {
      if (!authCheck.ok) {
        return jsonResponse({ ok: false, error: authCheck.error || 'unauthorized' }, authCheck.status || 401);
      }
      const body = await readBody(request);
      const rawText = stripGoogleVoiceBoilerplate(body.text || body.message || '');
      if (!rawText) return jsonResponse({ ok: false, error: 'text is required' }, 400);
      const det = await detectAndTranslateToEnglish(env, rawText);
      const resolved = await resolveOrAutoCreate(env, {
        identifier: body.identifier || body.phone || '',
        phone: body.phone || '',
        alias: body.alias || '',
        messageText: det.isEnglish ? rawText : (det.englishText + ' ' + rawText),
      });
      await addMessage(env, resolved.customer.id, {
        sender: 'customer',
        message_text: rawText,
        channel: 'google_voice',
        status: 'received',
        metadata: {
          source: 'quick_paste',
          ...(!det.isEnglish ? {
            detected_language: det.languageCode,
            language_label: det.languageLabel,
            english_translation: det.englishText,
          } : {}),
        },
      });
      const reply = await generateReply(env, {
        customerId: resolved.customer.id,
        incomingMessage: rawText,
        operatorNotes: body.operatorNotes || '',
        targetLanguage: det.isEnglish ? '' : det.languageCode,
        targetLanguageLabel: det.isEnglish ? '' : det.languageLabel,
        detectedEnglish: det.isEnglish ? '' : det.englishText,
      });
      if (reply?.draftText) {
        await addMessage(env, resolved.customer.id, {
          sender: 'assistant',
          message_text: reply.draftText,
          channel: 'google_voice',
          status: 'draft',
          metadata: {
            modelUsed: reply.modelUsed || 'gemini',
            source: 'quick_paste',
            ...(reply.targetLanguage && reply.targetLanguage !== 'en' ? {
              target_language: reply.targetLanguage,
              language_label: reply.languageLabel,
              english_text: reply.englishText,
            } : {}),
          },
        }).catch(() => {});
      }
      if (urlObj.searchParams.get('format') === 'text') {
        return new Response(reply.draftText || '', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders() },
        });
      }
      return jsonResponse({
        ok: true,
        draft: reply.draftText,
        english_draft: reply.englishText || reply.draftText,
        translated_draft: reply.translatedText || null,
        detected_language: reply.targetLanguage || 'en',
        language_label: reply.languageLabel || 'English',
        english_translation: det.isEnglish ? null : det.englishText,
        detected_customer: resolved.customer,
        customer_id: resolved.customer.id,
        modelUsed: reply.modelUsed,
      });
    }

    // 28. POST /api/assistant/customers/:id/dismiss (Mark inquiry/chat handled without sending)
    const dismissMatch = pathname.match(/^\/api\/assistant\/customers\/([^/]+)\/dismiss$/);
    if (dismissMatch && method === 'POST') {
      const cid = decodeURIComponent(dismissMatch[1]);
      const out = await dismissCustomerThread(env, cid);
      return jsonResponse(out);
    }

    // 29b. POST /api/assistant/archive-old (Clear older unreplied backlog safely into Done)
    if (pathname === '/api/assistant/archive-old' && method === 'POST') {
      const body = await readBody(request);
      const out = await archiveOldMessages(env, body.hours || 24);
      return jsonResponse(out);
    }

    // 29. POST /api/assistant/customers/:id/reopen (Move item from Done back to Queue)
    const reopenMatch = pathname.match(/^\/api\/assistant\/customers\/([^/]+)\/reopen$/);
    if (reopenMatch && method === 'POST') {
      const cid = decodeURIComponent(reopenMatch[1]);
      const out = await reopenCustomerThread(env, cid);
      return jsonResponse(out);
    }

    // 30. Smart Action Reminders (Calm summary alerts — no per-message buzzing)
    if (pathname === '/api/assistant/reminders' && method === 'GET') {
      const settings = await getReminderSettings(env);
      const pending = await getReminderPendingCounts(env, settings);
      return jsonResponse({ ok: true, settings, pending });
    }
    if (pathname === '/api/assistant/reminders' && method === 'PUT') {
      const body = await readBody(request);
      const settings = await updateReminderSettings(env, body);
      return jsonResponse({ ok: true, settings });
    }
    if (pathname === '/api/assistant/reminders/check' && method === 'POST') {
      const body = await readBody(request);
      const canForce = authCheck.actor !== 'inbound_relay' && body?.force === true;
      const result = await evaluateAndSendSmartReminder(env, {
        reason: body?.reason || 'manual',
        force: canForce,
      });
      return jsonResponse(result);
    }

    // 31. POST /api/assistant/customers/:id/ai-chat (Conversational AI saved in thread history)
    const aiChatMatch = pathname.match(/^\/api\/assistant\/customers\/([^/]+)\/ai-chat$/);
    if (aiChatMatch && method === 'POST') {
      const cid = decodeURIComponent(aiChatMatch[1]);
      const body = await readBody(request);
      const out = await chatWithCustomerAi(env, {
        customerId: cid,
        prompt: body.prompt || body.instruction || body.message || '',
        preset: body.preset || '',
        currentDraft: body.currentDraft || '',
        saveRule: body.saveRule === true,
        actor: authCheck.actor || 'operator',
      });
      return jsonResponse(out);
    }

    // 32. POST /api/assistant/customers/:id/log-copied (Record manual copy in timeline — zero GV automation)
    const copiedMatch = pathname.match(/^\/api\/assistant\/customers\/([^/]+)\/log-copied$/);
    if (copiedMatch && method === 'POST') {
      const cid = decodeURIComponent(copiedMatch[1]);
      const body = await readBody(request);
      const out = await logCopiedReply(env, cid, body.text || '', {
        english_text: body.english_text || null,
        target_language: body.target_language || null,
        language_label: body.language_label || null,
      });
      return jsonResponse(out);
    }

    // 33. POST /api/assistant/translate (Translate owner-edited English reply into client language)
    if (pathname === '/api/assistant/translate' && method === 'POST') {
      const body = await readBody(request);
      const englishText = String(body.englishText || body.text || '').trim();
      if (!englishText) return jsonResponse({ ok: false, error: 'englishText is required' }, 400);
      const targetLanguageCode = String(body.targetLanguageCode || body.targetLanguage || 'es').trim().toLowerCase();
      const targetLanguageLabel = String(body.targetLanguageLabel || (targetLanguageCode === 'es' ? 'Spanish' : targetLanguageCode.toUpperCase())).trim();
      const tr = await translateEnglishReply(env, { englishText, targetLanguageCode, targetLanguageLabel });
      if (body.saveDraft && body.customerId && tr.ok && tr.translatedText) {
        await addMessage(env, body.customerId, {
          sender: 'assistant',
          message_text: tr.translatedText,
          channel: 'google_voice',
          status: 'draft',
          metadata: {
            modelUsed: tr.modelUsed || 'gemini-3.5-flash-lite',
            source: 'manual_translate',
            target_language: tr.targetLanguageCode,
            language_label: tr.languageLabel,
            english_text: tr.englishText,
          },
        }).catch(() => {});
      }
      return jsonResponse(tr, tr.ok ? 200 : 502);
    }

    // 34. Private Google Voice Takeout AI Training & Pattern Insights
    if (pathname === '/api/assistant/takeout/latest' && method === 'GET') {
      const report = await getLatestTakeoutReport(env);
      return jsonResponse({ ok: true, report });
    }
    if (pathname === '/api/assistant/takeout/analyze' && method === 'POST') {
      const body = await readBody(request);
      const out = await analyzeAndSaveTakeoutReport(env, {
        label: body.label || 'Google Voice Takeout',
        stats: body.stats || {},
        sample_pairs: body.sample_pairs || [],
        sample_threads: body.sample_threads || [],
      });
      return jsonResponse(out, 201);
    }

    // 35. GET & POST /api/assistant/pools (Encrypted Apify + Gemini Key Pools & Auto-Scrape Controls)
    if (pathname === '/api/assistant/pools' && method === 'GET') {
      if (!authCheck.ok || authCheck.actor === 'inbound_relay') {
        return jsonResponse({ ok: false, error: 'admin_required' }, 403);
      }
      const overview = await getKeyPoolOverview(env);
      return jsonResponse(overview);
    }
    if (pathname === '/api/assistant/pools' && method === 'POST') {
      if (!authCheck.ok || authCheck.actor === 'inbound_relay') {
        return jsonResponse({ ok: false, error: 'admin_required' }, 403);
      }
      const body = await readBody(request);
      const out = await manageKeyPool(env, body);
      return jsonResponse(out);
    }

    // 36. POST /api/assistant/curations/:id/draft-reply (Translate + Load Curated Share Draft into Copilot Composer)
    const curDraftMatch = pathname.match(/^\/api\/assistant\/curations\/([^/]+)\/draft-reply$/);
    if (curDraftMatch && method === 'POST') {
      if (!authCheck.ok || authCheck.actor === 'inbound_relay') {
        return jsonResponse({ ok: false, error: 'admin_required' }, 403);
      }
      const cid = decodeURIComponent(curDraftMatch[1]);
      const body = await readBody(request);
      const out = await prepareCurationReplyDraft(env, {
        curationId: cid,
        customerId: body.customer_id || body.customerId || null,
        approve: body.approve === true,
      });
      return jsonResponse(out);
    }

    return jsonResponse({ ok: false, error: 'Endpoint not found' }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || 'Internal server error' }, 500);
  }
}
