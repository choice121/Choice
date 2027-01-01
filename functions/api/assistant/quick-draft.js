import {
  corsHeaders,
  jsonResponse,
  readBody,
  resolveOrAutoCreate,
  extractPreferenceUpdates,
  updateCustomer,
  addMessage,
  generateReply,
  verifyAssistantAccess,
} from '../../_lib/assistant-core.js';

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const authCheck = await verifyAssistantAccess(request, env, true);
    if (!authCheck.ok) {
      return jsonResponse({ ok: false, error: authCheck.error || 'unauthorized' }, authCheck.status || 401);
    }

    const body = await readBody(request);
    const incomingText = body.text || body.message || body.rawText || '';
    if (!incomingText) {
      return jsonResponse({ ok: false, error: 'text or message parameter is required' }, 400);
    }

    const { customer, cleanMessage } = await resolveOrAutoCreate(env, {
      identifier: body.identifier || body.phone_last4,
      phone: body.phone,
      alias: body.alias,
      messageText: incomingText,
    });

    const updates = extractPreferenceUpdates(cleanMessage);
    if (Object.keys(updates).length > 0) {
      await updateCustomer(env, customer.id, updates);
    }

    await addMessage(env, customer.id, {
      sender: 'customer',
      message_text: cleanMessage,
      channel: body.channel || 'mobile',
      status: 'received',
    });

    const replyResult = await generateReply(env, {
      customerId: customer.id,
      incomingMessage: cleanMessage,
    });

    await addMessage(env, customer.id, {
      sender: 'assistant',
      message_text: replyResult.draftText,
      channel: body.channel || 'mobile',
      status: 'draft',
    });

    const format = new URL(request.url).searchParams.get('format') || body.format || '';
    const acceptsText = (request.headers.get('accept') || '').includes('text/plain');
    if (format === 'text' || acceptsText) {
      return new Response(replyResult.draftText, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          ...corsHeaders('POST, OPTIONS'),
        },
      });
    }

    return jsonResponse({
      ok: true,
      reply: replyResult.draftText,
      options: replyResult.options || [],
      customer: {
        id: customer.id,
        alias: customer.alias,
        phone_last4: customer.phone_last4,
        target_city: updates.target_city ?? customer.target_city,
        target_beds: updates.target_beds ?? customer.target_beds,
        max_budget: updates.max_budget ?? customer.max_budget,
      },
      detectedUpdates: replyResult.detectedUpdates,
      modelUsed: replyResult.modelUsed,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || 'Internal server error' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders('POST, OPTIONS') });
}
