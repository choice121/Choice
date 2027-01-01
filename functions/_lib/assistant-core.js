// Shared Supabase-backed Customer Memory & AI Inquiry Assistant core for Cloudflare Pages Functions

const DEFAULT_SUPABASE_URL = 'https://tlfmwetmhthpyrytrcfo.supabase.co';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_POLICIES = {
  application_fee: 50,
  household_fee_policy: '$50 per adult applicant, co-applicant, guarantor, or co-signer',
  review_window_hours: '24–48 hours',
  reapplication_days: 30,
  reapplication_count: 2,
  security_deposit_rule: 'Equal to 1x monthly rent in DB; never quote in initial descriptions',
  pet_policy: 'Pet friendly (dogs and cats welcome)',
  viewing_policy: 'All tours are scheduled promptly after an application is submitted.',
  credit_finality_policy: '2 reusable credits valid for 30 days apply strictly when a paid application is Not Approved (or withdrawn before review). Approved applications complete screening and do NOT retain or receive free reapplication credits — if you decline to proceed or another qualified applicant secures the home first, applying for another home requires a new $50/adult application fee.',
};

const PROFILE_COLUMNS = new Set([
  'id',
  'phone_last4',
  'alias',
  'full_name',
  'contact_info',
  'target_city',
  'target_neighborhoods',
  'target_beds',
  'target_baths',
  'max_budget',
  'property_type',
  'move_in_date',
  'has_pets',
  'pet_details',
  'requested_features',
  'interested_property_ids',
  'recommended_property_ids',
  'application_status',
  'application_fee_status',
  'payment_status',
  'application_submitted_at',
  'viewing_status',
  'holding_status',
  'holding_amount',
  'linked_app_id',
  'linked_property_id',
  'credit_balance',
  'tour_status',
  'tour_code',
  'tour_scheduled_at',
  'last_email_type',
  'last_email_at',
  'outstanding_questions',
  'next_action',
  'credit_concerns',
  'eviction_history',
  'income_notes',
  'additional_notes',
  'target_move_in_date',
  'move_in_window',
  'curation_stage',
  'client_cue',
  'source_channel',
  'external_thread_key',
  'created_at',
  'updated_at',
  'last_activity_at',
]);

export function corsHeaders(methods = 'GET, POST, PUT, PATCH, DELETE, OPTIONS') {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': methods,
    'access-control-allow-headers': 'content-type, authorization',
  };
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(),
    },
  });
}

export function getSupabaseConfig(env = {}) {
  const url = String(env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = String(env.SUPABASE_ANON_KEY || '').trim();
  return { url, serviceKey, anonKey };
}

export async function sbFetch(env, relPath, init = {}) {
  const { url, serviceKey } = getSupabaseConfig(env);
  if (!serviceKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }
  return fetch(`${url}${relPath}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
}

export async function readBody(request) {
  const raw = await request.text().catch(() => '');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    return { rawText: raw.trim(), text: raw.trim() };
  }
}

function normalizeCustomerRow(row) {
  if (!row) return null;
  return {
    ...row,
    target_beds: row.target_beds != null ? Number(row.target_beds) : null,
    target_baths: row.target_baths != null ? Number(row.target_baths) : null,
    max_budget: row.max_budget != null ? Number(row.max_budget) : null,
    has_pets: Boolean(row.has_pets),
    requested_features: Array.isArray(row.requested_features) ? row.requested_features : [],
    interested_property_ids: Array.isArray(row.interested_property_ids) ? row.interested_property_ids : [],
    recommended_property_ids: Array.isArray(row.recommended_property_ids) ? row.recommended_property_ids : [],
  };
}

function pickProfilePayload(data = {}) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (PROFILE_COLUMNS.has(k) && v !== undefined) {
      out[k] = v;
    }
  }
  if ('target_beds' in out) out.target_beds = out.target_beds !== null && out.target_beds !== '' ? Number(out.target_beds) : null;
  if ('target_baths' in out) out.target_baths = out.target_baths !== null && out.target_baths !== '' ? Number(out.target_baths) : null;
  if ('max_budget' in out) out.max_budget = out.max_budget !== null && out.max_budget !== '' ? Number(out.max_budget) : null;
  if ('phone_last4' in out) out.phone_last4 = out.phone_last4 ? String(out.phone_last4).trim().slice(0, 4) : null;
  if ('alias' in out) out.alias = out.alias ? String(out.alias).trim() : null;
  if ('full_name' in out) out.full_name = out.full_name ? String(out.full_name).trim() : null;
  return out;
}

export async function listCustomers(env, { search = '', phone_last4 = '', alias = '' } = {}) {
  const res = await sbFetch(env, '/rest/v1/customer_profiles?select=*&order=last_activity_at.desc&limit=200');
  if (!res.ok) {
    throw new Error(`Failed to list customers (HTTP ${res.status})`);
  }
  let list = (await res.json().catch(() => [])).map(normalizeCustomerRow);

  if (phone_last4) {
    const p4 = String(phone_last4).trim();
    list = list.filter((c) => c.phone_last4 === p4);
  }
  if (alias) {
    const q = String(alias).trim().toLowerCase();
    list = list.filter((c) => (c.alias || '').toLowerCase().includes(q));
  }
  if (search) {
    const q = String(search).trim().toLowerCase();
    list = list.filter((c) => {
      const last4 = (c.phone_last4 || '').toLowerCase();
      const a = (c.alias || '').toLowerCase();
      const fn = (c.full_name || '').toLowerCase();
      const city = (c.target_city || '').toLowerCase();
      const notes = (c.additional_notes || '').toLowerCase();
      return last4.includes(q) || a.includes(q) || fn.includes(q) || city.includes(q) || notes.includes(q);
    });
  }
  return list;
}

export async function getCustomer(env, id) {
  if (!id || !UUID_RE.test(String(id))) return null;
  const [profRes, msgRes, noteRes] = await Promise.all([
    sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(id)}&select=*&limit=1`),
    sbFetch(env, `/rest/v1/customer_conversations?customer_id=eq.${encodeURIComponent(id)}&select=*&order=created_at.asc`),
    sbFetch(env, `/rest/v1/customer_internal_notes?customer_id=eq.${encodeURIComponent(id)}&select=*&order=created_at.desc`),
  ]);
  if (!profRes.ok) return null;
  const profRows = await profRes.json().catch(() => []);
  if (!Array.isArray(profRows) || profRows.length === 0) return null;
  const messages = msgRes.ok ? await msgRes.json().catch(() => []) : [];
  const notes = noteRes.ok ? await noteRes.json().catch(() => []) : [];
  return {
    ...normalizeCustomerRow(profRows[0]),
    messages: Array.isArray(messages) ? messages : [],
    notes: Array.isArray(notes) ? notes : [],
  };
}

export async function createCustomer(env, data = {}) {
  const now = new Date().toISOString();
  const base = {
    id: UUID_RE.test(String(data.id || '')) ? data.id : crypto.randomUUID(),
    property_type: 'single_family',
    has_pets: false,
    requested_features: [],
    interested_property_ids: [],
    recommended_property_ids: [],
    application_status: 'not_started',
    application_fee_status: 'not_confirmed',
    payment_status: 'not_confirmed',
    viewing_status: 'not_scheduled',
    holding_status: 'none',
    created_at: now,
    updated_at: now,
    last_activity_at: now,
    ...pickProfilePayload(data),
  };

  const res = await sbFetch(env, '/rest/v1/customer_profiles', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(base),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Failed to create customer: ${txt || res.status}`);
  }
  const rows = await res.json().catch(() => []);
  const created = rows[0] || base;
  return {
    ...normalizeCustomerRow(created),
    messages: [],
    notes: [],
  };
}

export async function updateCustomer(env, id, data = {}) {
  if (!id || !UUID_RE.test(String(id))) return null;
  const existing = await getCustomer(env, id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const patch = pickProfilePayload(data);
  delete patch.id;
  delete patch.created_at;
  patch.updated_at = now;
  patch.last_activity_at = now;

  const res = await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Failed to update customer: ${txt || res.status}`);
  }
  return getCustomer(env, id);
}

export async function findByIdentifier(env, identifier) {
  if (!identifier) return null;
  const raw = String(identifier).trim();
  const isDigits = /^\d{4}$/.test(raw);

  if (isDigits) {
    const res = await sbFetch(
      env,
      `/rest/v1/customer_profiles?phone_last4=eq.${encodeURIComponent(raw)}&select=id&order=last_activity_at.desc`
    );
    const rows = res.ok ? await res.json().catch(() => []) : [];
    if (rows.length === 1) return getCustomer(env, rows[0].id);
    if (rows.length > 1) {
      const matches = await Promise.all(rows.map((r) => getCustomer(env, r.id)));
      return {
        collision: true,
        phone_last4: raw,
        matches: matches.filter(Boolean),
      };
    }
  }

  const lower = raw.toLowerCase();
  const all = await listCustomers(env);
  const aliasMatch = all.find(
    (c) => (c.alias || '').toLowerCase() === lower || (c.full_name || '').toLowerCase() === lower
  );
  if (aliasMatch) {
    return getCustomer(env, aliasMatch.id);
  }
  return null;
}

export async function resolveOrAutoCreate(env, { identifier = '', phone = '', alias = '', messageText = '' } = {}) {
  let cleanMessage = String(messageText || '').trim();
  let detectedId = identifier || '';
  let detectedPhoneLast4 = '';
  let detectedAlias = alias || '';

  const prefixMatch = cleanMessage.match(/^([A-Za-z0-9()+\-\s]{2,20})[:–—\-]\s*(.*)$/s);
  if (prefixMatch && !detectedId) {
    const potentialPrefix = prefixMatch[1].trim();
    if (/^\d{4}$/.test(potentialPrefix)) {
      detectedPhoneLast4 = potentialPrefix;
      detectedId = potentialPrefix;
      cleanMessage = prefixMatch[2].trim();
    } else if (/\d{4}$/.test(potentialPrefix)) {
      const digits = potentialPrefix.replace(/\D/g, '');
      if (digits.length >= 4) {
        detectedPhoneLast4 = digits.slice(-4);
        detectedId = detectedPhoneLast4;
        cleanMessage = prefixMatch[2].trim();
      }
    } else if (/^[A-Za-z\s]{2,15}$/.test(potentialPrefix) && !/^(re|fwd|fw|note)$/i.test(potentialPrefix)) {
      detectedAlias = potentialPrefix;
      detectedId = potentialPrefix;
      cleanMessage = prefixMatch[2].trim();
    }
  }

  if (!detectedPhoneLast4 && phone) {
    const digits = String(phone).replace(/\D/g, '');
    if (digits.length >= 4) detectedPhoneLast4 = digits.slice(-4);
  }

  let customer = null;
  if (detectedId) {
    const found = await findByIdentifier(env, detectedId);
    if (found && !found.collision) customer = found;
    else if (found && found.collision) customer = found.matches[0];
  } else if (detectedPhoneLast4) {
    const found = await findByIdentifier(env, detectedPhoneLast4);
    if (found && !found.collision) customer = found;
    else if (found && found.collision) customer = found.matches[0];
  } else if (detectedAlias) {
    const found = await findByIdentifier(env, detectedAlias);
    if (found && !found.collision) customer = found;
  }

  if (!customer) {
    const newAlias = detectedAlias || (detectedPhoneLast4 ? `Client ${detectedPhoneLast4}` : 'New Renter');
    customer = await createCustomer(env, {
      phone_last4: detectedPhoneLast4 || null,
      alias: newAlias,
      contact_info: phone || null,
    });
  }

  return {
    customer,
    cleanMessage: cleanMessage || messageText,
  };
}

export async function linkCustomers(env, primaryId, secondaryId) {
  const [primary, secondary] = await Promise.all([
    getCustomer(env, primaryId),
    getCustomer(env, secondaryId),
  ]);
  if (!primary || !secondary) return null;

  const patch = {
    alias: primary.alias || secondary.alias,
    full_name: primary.full_name || secondary.full_name,
    phone_last4: primary.phone_last4 || secondary.phone_last4,
    target_city: primary.target_city || secondary.target_city,
    target_beds: primary.target_beds ?? secondary.target_beds,
    target_baths: primary.target_baths ?? secondary.target_baths,
    max_budget: primary.max_budget ?? secondary.max_budget,
    credit_concerns: primary.credit_concerns || secondary.credit_concerns,
    eviction_history: primary.eviction_history || secondary.eviction_history,
    updated_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
  };

  await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(primaryId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });

  await Promise.all([
    sbFetch(env, `/rest/v1/customer_conversations?customer_id=eq.${encodeURIComponent(secondaryId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ customer_id: primaryId }),
    }),
    sbFetch(env, `/rest/v1/customer_internal_notes?customer_id=eq.${encodeURIComponent(secondaryId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ customer_id: primaryId }),
    }),
  ]);

  await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(secondaryId)}`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
  });

  return getCustomer(env, primaryId);
}

export async function addMessage(env, customerId, { sender, message_text, channel = 'sms', status = 'sent', metadata = {} } = {}) {
  if (!customerId || !UUID_RE.test(String(customerId))) return null;
  const now = new Date().toISOString();
  const payload = {
    id: crypto.randomUUID(),
    customer_id: customerId,
    sender: sender || 'customer',
    message_text: String(message_text || '').trim(),
    channel: channel || 'sms',
    status: status || 'sent',
    metadata: metadata || {},
    created_at: now,
  };

  const res = await sbFetch(env, '/rest/v1/customer_conversations', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);

  await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(customerId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ last_activity_at: now, updated_at: now }),
  });

  return rows[0] || payload;
}

export async function updateMessage(env, customerId, messageId, updates = {}) {
  if (!customerId || !UUID_RE.test(String(customerId)) || !messageId || !UUID_RE.test(String(messageId))) return null;
  const patch = {};
  if (updates.status) patch.status = updates.status;
  if (updates.message_text) patch.message_text = String(updates.message_text).trim();
  if (updates.metadata) patch.metadata = updates.metadata;

  const res = await sbFetch(
    env,
    `/rest/v1/customer_conversations?id=eq.${encodeURIComponent(messageId)}&customer_id=eq.${encodeURIComponent(customerId)}`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(patch),
    }
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows) || rows.length === 0) return null;

  await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(customerId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ last_activity_at: new Date().toISOString() }),
  });

  return rows[0];
}

export async function addNote(env, customerId, { note_text, author = 'Staff' } = {}) {
  if (!customerId || !UUID_RE.test(String(customerId))) return null;
  const now = new Date().toISOString();
  const payload = {
    id: crypto.randomUUID(),
    customer_id: customerId,
    note_text: String(note_text || '').trim(),
    author: author || 'Staff',
    created_at: now,
  };

  const res = await sbFetch(env, '/rest/v1/customer_internal_notes', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);

  await sbFetch(env, `/rest/v1/customer_profiles?id=eq.${encodeURIComponent(customerId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ last_activity_at: now }),
  });

  return rows[0] || payload;
}

export async function deleteNote(env, customerId, noteId) {
  if (!customerId || !UUID_RE.test(String(customerId)) || !noteId || !UUID_RE.test(String(noteId))) return false;
  const res = await sbFetch(
    env,
    `/rest/v1/customer_internal_notes?id=eq.${encodeURIComponent(noteId)}&customer_id=eq.${encodeURIComponent(customerId)}`,
    {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    }
  );
  if (!res.ok) return false;
  const deleted = await res.json().catch(() => []);
  return Array.isArray(deleted) && deleted.length > 0;
}

export async function getPolicies(env) {
  try {
    const res = await sbFetch(env, '/rest/v1/draft_applications?token=eq.custmem:policies&select=data&limit=1');
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      if (rows?.[0]?.data?.policies) {
        return { ...DEFAULT_POLICIES, ...rows[0].data.policies };
      }
    }
  } catch (_) {}
  return { ...DEFAULT_POLICIES };
}

export async function updatePolicies(env, newPolicies = {}) {
  const current = await getPolicies(env);
  const merged = { ...current, ...newPolicies };
  const body = {
    token: 'custmem:policies',
    email: 'system:customer-memory',
    property_fingerprint: 'customer-memory-policies',
    data: { policies: merged },
    updated_at: new Date().toISOString(),
  };

  const patchRes = await sbFetch(env, '/rest/v1/draft_applications?token=eq.custmem:policies', {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ data: body.data, updated_at: body.updated_at }),
  });
  const patched = patchRes.ok ? await patchRes.json().catch(() => []) : [];
  if (!Array.isArray(patched) || patched.length === 0) {
    await sbFetch(env, '/rest/v1/draft_applications', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(body),
    });
  }
  return merged;
}

export async function exportAll(env) {
  const [profRes, msgRes, noteRes] = await Promise.all([
    sbFetch(env, '/rest/v1/customer_profiles?select=*&limit=1000'),
    sbFetch(env, '/rest/v1/customer_conversations?select=*&order=created_at.asc&limit=5000'),
    sbFetch(env, '/rest/v1/customer_internal_notes?select=*&order=created_at.desc&limit=5000'),
  ]);
  const profs = profRes.ok ? await profRes.json().catch(() => []) : [];
  const msgs = msgRes.ok ? await msgRes.json().catch(() => []) : [];
  const notes = noteRes.ok ? await noteRes.json().catch(() => []) : [];

  const customers = {};
  const conversations = {};
  const notesMap = {};

  for (const p of profs) {
    customers[p.id] = normalizeCustomerRow(p);
    conversations[p.id] = [];
    notesMap[p.id] = [];
  }
  for (const m of msgs) {
    if (!conversations[m.customer_id]) conversations[m.customer_id] = [];
    conversations[m.customer_id].push(m);
  }
  for (const n of notes) {
    if (!notesMap[n.customer_id]) notesMap[n.customer_id] = [];
    notesMap[n.customer_id].push(n);
  }

  return {
    version: '1.0.0',
    exported_at: new Date().toISOString(),
    platform: 'Choice Properties Inquiry Memory System',
    data: {
      customers,
      conversations,
      notes: notesMap,
    },
  };
}

export async function importAll(env, backup) {
  if (!backup || !backup.data || !backup.data.customers) {
    throw new Error('Invalid backup file format: missing data.customers');
  }

  const replace =
    backup.replace === true ||
    backup.mode === 'replace' ||
    Object.keys(backup.data.customers).length === 0;

  if (replace) {
    await sbFetch(env, '/rest/v1/customer_profiles?id=neq.00000000-0000-0000-0000-000000000000', {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' },
    });
  }

  const customerEntries = Object.values(backup.data.customers || {});
  if (customerEntries.length > 0) {
    const profileRows = customerEntries.map((c) => {
      const cleaned = pickProfilePayload(c);
      if (!UUID_RE.test(String(cleaned.id || ''))) {
        cleaned.id = crypto.randomUUID();
      }
      return cleaned;
    });
    await sbFetch(env, '/rest/v1/customer_profiles', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(profileRows),
    });

    const msgRows = [];
    for (const [custId, list] of Object.entries(backup.data.conversations || {})) {
      if (!UUID_RE.test(custId) || !Array.isArray(list)) continue;
      for (const m of list) {
        msgRows.push({
          id: UUID_RE.test(String(m.id || '')) ? m.id : crypto.randomUUID(),
          customer_id: custId,
          channel: m.channel || 'sms',
          sender: m.sender || 'customer',
          message_text: String(m.message_text || ''),
          status: m.status || 'sent',
          metadata: m.metadata || {},
          created_at: m.created_at || new Date().toISOString(),
        });
      }
    }
    if (msgRows.length > 0) {
      await sbFetch(env, '/rest/v1/customer_conversations', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(msgRows),
      });
    }

    const noteRows = [];
    for (const [custId, list] of Object.entries(backup.data.notes || {})) {
      if (!UUID_RE.test(custId) || !Array.isArray(list)) continue;
      for (const n of list) {
        noteRows.push({
          id: UUID_RE.test(String(n.id || '')) ? n.id : crypto.randomUUID(),
          customer_id: custId,
          note_text: String(n.note_text || ''),
          author: n.author || 'Staff',
          created_at: n.created_at || new Date().toISOString(),
        });
      }
    }
    if (noteRows.length > 0) {
      await sbFetch(env, '/rest/v1/customer_internal_notes', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(noteRows),
      });
    }
  }

  const all = await listCustomers(env);
  return {
    success: true,
    customers_count: all.length,
  };
}

export function extractPreferenceUpdates(message) {
  if (!message || typeof message !== 'string') return {};
  const rawText = message.toLowerCase();
  const text = rawText.replace(/(\d+),(\d+)/g, '$1$2');
  const updates = {};

  const kBudgetMatch = text.match(/(?:budget|pay|afford|max|up to|around|under)?\s*\$?([1-9](?:\.\d)?)\s*k\b/i);
  if (kBudgetMatch) {
    const valK = Math.round(parseFloat(kBudgetMatch[1]) * 1000);
    if (valK >= 500 && valK <= 15000) updates.max_budget = valK;
  } else {
    const budgetMatch = text.match(/(?:budget|pay|afford|max|up to|around|under)?\s*\$?([1-9]\d{2,3})(?:\s*[-–to]+\s*\$?([1-9]\d{2,3}))?\s*(?:monthly|\/mo|a month)?/i);
    if (budgetMatch) {
      const val1 = parseInt(budgetMatch[1], 10);
      const val2 = budgetMatch[2] ? parseInt(budgetMatch[2], 10) : null;
      if (val1 >= 500 && val1 <= 15000) {
        updates.max_budget = val2 ? Math.max(val1, val2) : val1;
      }
    }
  }

  const bedMatch = text.match(/\b([1-6])\s*(?:bed|bedroom|br|beds)\b/i);
  if (bedMatch) updates.target_beds = parseInt(bedMatch[1], 10);

  const bathMatch = text.match(/\b([1-4](?:\.[50])?)\s*(?:bath|bathroom|ba|baths)\b/i);
  if (bathMatch) updates.target_baths = parseFloat(bathMatch[1]);

  if (/\b(?:house|single[-\s]?family|home)\b/i.test(text)) updates.property_type = 'SINGLE_FAMILY';
  else if (/\btownhouse|townhome\b/i.test(text)) updates.property_type = 'TOWNHOUSE';
  else if (/\bduplex\b/i.test(text)) updates.property_type = 'DUPLEX';
  else if (/\bapartment|apt\b/i.test(text)) updates.property_type = 'APARTMENT';

  const cities = [
    'Oklahoma City', 'Yukon', 'Mustang', 'Tulsa', 'Broken Arrow', 'Edmond', 'Norman',
    'Charlotte', 'Matthews', 'Monroe', 'Huntersville', 'Concord', 'Gastonia',
    'Dallas', 'Fort Worth', 'Arlington', 'Plano', 'Frisco', 'Irving', 'Garland', 'McKinney',
    'Atlanta', 'Marietta', 'Decatur', 'Tampa', 'Orlando', 'Phoenix', 'Scottsdale', 'Denver',
    'Columbus', 'Albuquerque', 'Kansas City', 'St. Louis', 'Austin', 'San Antonio', 'Houston',
    'Memphis', 'Birmingham', 'Cleveland', 'Little Rock',
  ];
  for (const c of cities) {
    if (text.includes(c.toLowerCase())) {
      updates.target_city = c;
      break;
    }
  }
  if (!updates.target_city && /\bokc\b/i.test(text)) {
    updates.target_city = 'Oklahoma City';
  }

  if (text.includes('dog') || text.includes('cat') || text.includes('pet') || text.includes('puppy') || text.includes('esa')) {
    updates.has_pets = true;
    if (text.includes('dog')) updates.pet_details = 'Dog';
    if (text.includes('cat')) updates.pet_details = 'Cat';
    if (text.includes('esa')) updates.pet_details = 'ESA';
  }

  if (text.includes('cosign') || text.includes('co-sign') || text.includes('guarantor')) {
    updates.has_cosigner = true;
  }

  if (text.includes('list my') || text.includes('i own') || text.includes('landlord') || text.includes('manage my')) {
    updates.is_property_owner = true;
  }

  // Move-in timeline + structured move_in_window
  const moveInMatch = text.match(/(?:move in|moving|need by|ready by|looking for)\s+(?:in\s+|around\s+)?([a-z0-9/\s]{3,28}?)(?:\.|,|!|\?|$)/i);
  if (moveInMatch && moveInMatch[1]) {
    const phrase = moveInMatch[1].trim();
    if (/\b(?:asap|immediately|now|this week|next week|right away)\b/i.test(phrase)) {
      updates.move_in_date = phrase;
      updates.move_in_window = 'immediate';
    } else if (/\b(?:2\s*months|two\s*months|60\s*days|couple\s*months|90\s*days|3\s*months)\b/i.test(phrase)) {
      updates.move_in_date = phrase;
      updates.move_in_window = /90|3\s*months/i.test(phrase) ? '60_plus_days' : '45_60_days';
    } else if (/\b(?:next\s*month|30\s*days|1\s*month|one\s*month)\b/i.test(phrase)) {
      updates.move_in_date = phrase;
      updates.move_in_window = '30_days';
    } else if (/\b(?:january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}\/\d{1,2})\b/i.test(phrase)) {
      updates.move_in_date = phrase;
    }
  }
  if (!updates.move_in_window) {
    if (/\b(?:asap|immediately|right away|this week|next week)\b/i.test(text)) {
      updates.move_in_window = 'immediate';
      if (!updates.move_in_date) updates.move_in_date = 'ASAP';
    } else if (/\b(?:in\s+2\s*months|two\s*months|60\s*days|couple\s+of\s+months)\b/i.test(text)) {
      updates.move_in_window = '45_60_days';
      if (!updates.move_in_date) updates.move_in_date = 'In ~2 months';
    } else if (/\b(?:next\s*month|in\s+30\s*days)\b/i.test(text)) {
      updates.move_in_window = '30_days';
      if (!updates.move_in_date) updates.move_in_date = 'Next month';
    }
  }

  if (text.includes('credit') && (text.includes('bad') || text.includes('low') || text.includes('rough') || text.includes('score') || text.includes('poor'))) {
    updates.credit_concerns = message.trim().slice(0, 400);
  }
  if (/\b(?:eviction|evicted|broken lease|judgment|second chance)\b/i.test(text)) {
    updates.eviction_history = message.trim().slice(0, 400);
    updates.client_cue = 'eviction_friendly';
  } else if (/\b(?:low deposit|low upfront|move-in special|affordable move in)\b/i.test(text)) {
    updates.client_cue = 'low_upfront';
  }

  return updates;
}

function scrubClientCopy(text, { allowHoldingMention = false } = {}) {
  let out = String(text || '');
  out = out.replace(/\bprivate\s+(tour|tours|walkthrough|walkthroughs|showing|showings)\b/gi, (_, w) => w.toLowerCase());
  out = out.replace(/\bprivate\s+placement\b/gi, 'curated list');
  out = out.replace(/\bprivate\s+invite\b/gi, 'scheduling link');
  out = out.replace(/\bvip\b/gi, 'reserved');
  out = out.replace(/no payment due while applying[^.]*\.?/gi, '');
  out = out.replace(/\$(?:0|35|40|45|55|60|65|75|100)\s*(?:application fee|app fee)/gi, '$50 application fee');
  out = out.replace(/\b(?:free|waived)\s*application\b(?!(?:\s+credit|\s+credits))/gi, '$50 application fee');
  if (!allowHoldingMention) {
    out = out.replace(/[^.?!\n]*holding\s+(?:deposit|fee)[^.?!\n]*[.?!]?/gi, '');
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function buildMissingCriteriaList(customer, merged = {}) {
  const city = merged.target_city || customer.target_city;
  const beds = merged.target_beds || customer.target_beds;
  const budget = merged.max_budget || customer.max_budget;
  const moveIn = merged.move_in_date || customer.move_in_date || merged.move_in_window || customer.move_in_window;
  const missing = [];
  if (!city) missing.push('preferred city or area');
  if (!beds) missing.push('bedrooms needed');
  if (!budget) missing.push('comfortable monthly budget');
  if (!moveIn) missing.push('target move-in timeframe');
  return { missing, city, beds, budget, moveIn };
}

export function generateDomainFallbackResponse({ customer, incomingMessage, policies, detectedUpdates = {} }) {
  const msgLower = (incomingMessage || '').toLowerCase();
  const name = customer.alias || customer.full_name || '';
  const first = name ? String(name).trim().split(/\s+/)[0] : '';
  const greeting = first ? `Hi ${first},` : 'Hi there,';
  const isOngoing = Array.isArray(customer.messages) && customer.messages.length > 0;
  const opener = isOngoing ? '' : `${greeting} `;
  const { missing, city, beds, budget, moveIn } = buildMissingCriteriaList(customer, detectedUpdates);
  const missingStr = missing.length === 0 ? '' : (missing.length === 1 ? missing[0] : missing.slice(0, -1).join(', ') + ' and ' + missing[missing.length - 1]);

  // 1. Eviction / Broken Lease / Credit Background (Consultative CSR first, zero judgment)
  if (/eviction|evicted|broken lease|bankruptcy|credit|score|qualify|disqualif|second chance/i.test(msgLower)) {
    const qFollow = missingStr
      ? `To make sure we only pull homes that fit your situation, could you share your ${missingStr}?`
      : `Since we have your target ${beds ? beds + '-bedroom ' : ''}preferences in ${city || 'your area'} around $${Number(budget || 1400).toLocaleString()}/month, I'll review matching options that fit your background and send a curated list once verified.`;

    const primary = `${opener}thank you for being upfront about your rental history—I appreciate you sharing that. We work with applicants across different credit and rental backgrounds and look at each file as a whole rather than writing anyone off automatically. ${qFollow}`.trim();
    const warm = `${opener}I appreciate you reaching out and letting me know what you're navigating. Having a past eviction or credit bump doesn't automatically stop us from helping you find a good fit—we skip listings with strict restrictions and focus on homes open to reviewing the full picture. ${qFollow}`.trim();
    const concise = `${opener}thanks for sharing that context. We can focus strictly on homes without restrictive eviction/credit exclusions and review your application holistically. ${missingStr ? 'Please confirm your ' + missingStr + ' so I can put the right list together.' : 'Let me verify current openings for your criteria and follow right up.'}`.trim();

    return {
      primary: scrubClientCopy(primary),
      stage: missing.length ? 'stage_1_qualify' : 'stage_2_ready_to_curate',
      options: [
        { id: 'recommended', label: 'Consultative CSR (Recommended)', text: scrubClientCopy(primary) },
        { id: 'warm', label: 'Warm & Reassuring', text: scrubClientCopy(warm) },
        { id: 'concise', label: 'Short & Direct', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 1b. Reapplication / Credit Protection / Approved-Finality Questions
  if (/reapply|re-apply|credit|denied|not approved|another house|another home|another property|second application/i.test(msgLower)) {
    const days = policies.reapplication_days || 30;
    const cnt = policies.reapplication_count || 2;
    const fee = policies.application_fee || 50;
    const primary = `${opener}if a paid application is not approved (or withdrawn before review starts), you automatically receive ${cnt} reusable application credits valid for ${days} days toward other homes on our site. Once an application is approved, however, screening is complete and free reapplication credits do not carry over—so if you choose not to move forward or another qualified applicant secures the home first, applying to a different home requires a new $${fee} application fee.`.trim();
    const warm = `${opener}happy to clarify how that works! You get ${cnt} free reapplication credits valid for ${days} days whenever a paid application is not approved (or withdrawn prior to screening). For approved applications, the review is already completed, so credits aren't retained if you decide not to proceed or the home is leased to someone else—any new property would just need a new $${fee} fee.`.trim();
    const concise = `${opener}you receive ${cnt} reusable credits (valid ${days} days) only when a paid application is not approved or withdrawn pre-review. Approved applications complete screening and do not carry free credits, so another home requires a new $${fee} fee if left unfinished or leased to another applicant.`.trim();

    return {
      primary: scrubClientCopy(primary),
      stage: 'policy_credit_faq',
      options: [
        { id: 'recommended', label: 'Clear Credit Terms (Recommended)', text: scrubClientCopy(primary) },
        { id: 'warm', label: 'Warm & Helpful', text: scrubClientCopy(warm) },
        { id: 'concise', label: 'Short & Direct', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 2. Tour / Viewing Inquiry (Soft transition: Apply -> Quick Review -> Tour Scheduled, NO "private tour")
  if (/\b(?:tour|view|see the house|look inside|showing|walkthrough|walk through)\b/i.test(msgLower)) {
    const qFollow = missingStr
      ? `Also, if you'd like me to check other strong matches at the same time, share your ${missingStr}.`
      : `Once your application is in, our team reviews it promptly and reaches out right away to lock in your tour time.`;

    const primary = `${opener}happy to help arrange a tour! To keep showings organized for each home, we review a quick rental application first and schedule tours immediately after review. ${qFollow}`.trim();
    const warm = `${opener}thank you for reaching out! We'd love to get a tour set up for you. Our process starts with a quick online application so our team can review readiness first, and then we coordinate your tour time right afterward. ${missingStr ? 'Could you also confirm your ' + missingStr + '?' : 'Let me know which home stood out most and I can point you straight to the next step.'}`.trim();
    const concise = `${opener}we schedule all home tours directly following application review so every showing runs smoothly. Once you submit your application on a property, we follow up promptly with tour times.`.trim();

    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_1_qualify',
      options: [
        { id: 'recommended', label: 'Soft Tour Transition (Recommended)', text: scrubClientCopy(primary) },
        { id: 'warm', label: 'Warm Step-by-Step', text: scrubClientCopy(warm) },
        { id: 'concise', label: 'Short & Clear', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 3. Future Move-In Timeline (Next month / 2+ months out)
  const isFutureMove = /45_60_days|60_plus_days|30_days/.test(String(detectedUpdates.move_in_window || customer.move_in_window || '')) || /next month|2 months|two months|60 days|few months/i.test(msgLower);
  if (isFutureMove) {
    const labelTime = moveIn || 'your target move-in window';
    const primary = `${opener}thanks for planning ahead for ${labelTime}! Most rental homes become lockable within 2–4 weeks of move-in, so today's inventory will turn over before then—but I can save your exact preferences now and either send a quick preview list so you can compare neighborhoods, or reach back out with freshly verified openings about 30 days before your move. ${missingStr ? 'To save your file accurately, could you confirm your ' + missingStr + '?' : 'Would you like a planning preview now, or should I line up fresh matches as we get closer?'}`.trim();
    const warm = `${opener}it's great that you're getting a head start for ${labelTime}. Because rentals lease fairly quickly, we handle future move-ins in two steps: locking in your ideal area and budget today, then verifying live openings right when landlords open leases for your dates. ${missingStr ? 'Share your ' + missingStr + ' and I will set that up for you.' : 'Let me know if you want to look at sample pricing now!'}`.trim();
    const concise = `${opener}noted for ${labelTime}! Rentals usually open 2–4 weeks before move-in, so I've logged your preferences and can send either a quick area/price preview now or fresh active homes right when your window opens.`.trim();

    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_future_movein',
      options: [
        { id: 'recommended', label: 'Future Move-In Plan (Recommended)', text: scrubClientCopy(primary) },
        { id: 'warm', label: 'Consultative Planning', text: scrubClientCopy(warm) },
        { id: 'concise', label: 'Short Confirmation', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 4. Fee / Deposit Questions
  if (/\b(?:fee|cost to apply|application fee|deposit|security deposit|move-in cost)\b/i.test(msgLower)) {
    const fee = policies.application_fee || 50;
    const primary = `${opener}the application fee is $${fee} per adult applicant, and standard security deposits are typically equal to one month's rent (with select homes offering reduced move-in options). ${missingStr ? 'Before sending homes, could you share your ' + missingStr + ' so I send only strong fits?' : 'Let me know if you are ready for me to pull verified matches for ' + (city || 'your area') + '.'}`.trim();
    const concise = `${opener}our application fee is $${fee} per adult applicant, and our team reviews completed files promptly. ${missingStr ? 'Share your ' + missingStr + ' whenever ready.' : ''}`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: missing.length ? 'stage_1_qualify' : 'stage_2_ready_to_curate',
      options: [
        { id: 'recommended', label: 'Clear Policy Reply (Recommended)', text: scrubClientCopy(primary) },
        { id: 'concise', label: 'Short & Direct', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 5. General Stage-1 Qualification vs Ready-to-Curate Transition
  if (missing.length > 0) {
    const ackParts = [];
    if (city) ackParts.push(`${city}`);
    if (beds) ackParts.push(`${beds}-bedroom`);
    if (budget) ackParts.push(`around $${Number(budget).toLocaleString()}/month`);
    const ackText = ackParts.length ? `I'd be glad to help you look for a ${ackParts.join(', ')} home. ` : '';

    const primary = `${opener}thank you for reaching out to Choice Properties! ${ackText}Before I pull active listings, could you share your ${missingStr} (and let me know if there are any must-haves or background details I should keep in mind)? That way every option I send actually fits your situation.`.trim();
    const warm = `${opener}happy to help with your home search! ${ackText}To make sure I only send homes that are truly available and aligned with your needs, could you confirm your ${missingStr}?`.trim();
    const concise = `${opener}thanks for messaging! Please share your ${missingStr} so I can verify live openings and send the right options.`.trim();

    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_1_qualify',
      options: [
        { id: 'recommended', label: 'Stage 1 CSR Qualification (Recommended)', text: scrubClientCopy(primary) },
        { id: 'warm', label: 'Warm Concierge Check', text: scrubClientCopy(warm) },
        { id: 'concise', label: 'Short & Fast', text: scrubClientCopy(concise) },
      ],
    };
  }

  const readyPrimary = `${opener}thank you for confirming everything! I have your search noted for a ${beds}-bedroom home in ${city} around $${Number(budget).toLocaleString()}/month (${moveIn}). Let me verify which matching homes are currently available and check any requirements—I will send over a curated link shortly.`.trim();
  const readyConcise = `${opener}got it—I have your ${beds}-bedroom search in ${city} ($${Number(budget).toLocaleString()}/mo, ${moveIn}) logged. Verifying live availability now and sending your options next.`.trim();

  return {
    primary: scrubClientCopy(readyPrimary),
    stage: 'stage_2_ready_to_curate',
    options: [
      { id: 'recommended', label: 'Ready to Curate Bridge (Recommended)', text: scrubClientCopy(readyPrimary) },
      { id: 'concise', label: 'Short Status Update', text: scrubClientCopy(readyConcise) },
    ],
  };
}

async function callGeminiJson(env, { systemPrompt, userPrompt, temperature = 0.45, maxOutputTokens = 900 }) {
  const apiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  const models = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
  for (const model of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature,
            maxOutputTokens,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
      if (!rawText) continue;
      const parsed = JSON.parse(rawText);
      return { parsed, model };
    } catch (_) {
      // Fall through to secondary model or Zero-Key fallback
    }
  }
  return null;
}

export async function generateReply(env, { customerId, incomingMessage, operatorNotes = '' }) {
  if (!customerId) throw new Error('customerId is required');
  const customer = await getCustomer(env, customerId);
  if (!customer) throw new Error(`Customer not found for id: ${customerId}`);
  const policies = await getPolicies(env);
  const preferenceUpdates = extractPreferenceUpdates(incomingMessage);

  const allowHoldingMention =
    customer.application_status === 'approved' ||
    customer.holding_status === 'requested' ||
    customer.holding_status === 'verified' ||
    /holding\s+(?:deposit|fee)|reserve\s+(?:it|the\s+home)/i.test(incomingMessage || '');

  const cleanText = (txt) => {
    let out = scrubClientCopy(txt, { allowHoldingMention });
    if (customer.phone_last4) {
      out = out.replace(new RegExp(`\\b${customer.phone_last4}\\b`, 'g'), '');
    }
    return out;
  };

  const historySlice = (Array.isArray(customer.messages) ? customer.messages : [])
    .slice(-5)
    .map((m) => `${m.sender === 'customer' ? 'Client' : 'Choice'}: ${m.message_text}`)
    .join('\n');

  const systemPrompt = [
    'You are a warm, sharp, human leasing coordinator at Choice Properties replying via SMS / Google Voice.',
    'STRICT BUSINESS RULES (NEVER VIOLATE):',
    '1. NEVER say "private tour", "private invite", "private placement", "VIP", "no payment due while applying", or "pending admin approval".',
    '2. Tours are ALWAYS scheduled seamlessly after application submission — softly transition inquiries toward picking a home and completing the quick $50/adult online application first.',
    '3. Do NOT bring up holding deposits or reservation fees upfront on general inquiries or before an application is approved.',
    '4. Eviction / credit friendly approach: remain respectful, judgment-free, and reassuring (we skip restrictive listings and review the household holistically) without claiming landlords guarantee approval.',
    '5. Reapplication Credit Rule: Only paid applications that are Not Approved (or withdrawn prior to screening review) earn 2 reusable credits valid for 30 days. Approved applications have completed screening and do NOT keep or receive free credits — if an approved applicant decides not to proceed or another qualified applicant secures the home first, applying for another property requires a new $50 application fee.',
    '6. Future move-ins (30–60+ days out): welcome their timeline, note rentals become lockable ~2–4 weeks prior, offer a planning preview or 30-day check-in.',
    '7. Keep SMS replies concise (2–4 crisp, human sentences per option), zero robotic formatting or markdown bullets, no emojis unless truly helpful.',
    'Output strict JSON matching: {"stage":"string","options":[{"id":"recommended","label":"Gemini CSR (Recommended)","text":"..."},{"id":"warm","label":"Warm & Reassuring","text":"..."},{"id":"concise","label":"Short & Direct","text":"..."}]}',
  ].join('\n');

  const userPrompt = [
    `CLIENT PROFILE: Name/Alias=${customer.alias || customer.full_name || 'Prospect'}, City=${customer.target_city || 'TBD'}, Beds=${customer.target_beds || 'TBD'}, Budget=${customer.max_budget || 'TBD'}, MoveIn=${customer.target_move_in_date || customer.move_in_date || customer.move_in_window || 'TBD'}`,
    `LIFECYCLE STATUS: CurationStage=${customer.curation_stage || 'new_lead'}, LinkedApp=${customer.linked_app_id || 'none'}, AppStatus=${customer.application_status || 'not_started'}, FeeStatus=${customer.application_fee_status || 'not_confirmed'}, CreditBalance=${customer.credit_balance ?? 0}, TourStatus=${customer.tour_status || 'none'}`,
    `DISCLOSURES: Credit=${customer.credit_concerns || 'none'}, Eviction=${customer.eviction_history || 'none'}, Income=${customer.income_notes || 'none'}`,
    `NEWLY EXTRACTED PREFERENCES: ${JSON.stringify(preferenceUpdates)}`,
    operatorNotes ? `OPERATOR GUIDANCE: ${operatorNotes}` : '',
    historySlice ? `RECENT THREAD:\n${historySlice}` : '',
    `LATEST CLIENT MESSAGE: ${incomingMessage}`,
  ].filter(Boolean).join('\n\n');

  const ai = await callGeminiJson(env, { systemPrompt, userPrompt });
  if (ai?.parsed && Array.isArray(ai.parsed.options) && ai.parsed.options.length > 0) {
    const cleanedOptions = ai.parsed.options
      .filter((o) => o && typeof o.text === 'string' && o.text.trim())
      .slice(0, 3)
      .map((o, idx) => ({
        id: o.id || ['recommended', 'warm', 'concise'][idx] || `opt_${idx + 1}`,
        label: o.label || ['Gemini CSR (Recommended)', 'Warm & Reassuring', 'Short & Direct'][idx],
        text: cleanText(o.text),
      }));

    if (cleanedOptions.length > 0) {
      return {
        success: true,
        customerId: customer.id,
        draftText: cleanedOptions[0].text,
        stage: ai.parsed.stage || 'gemini_csr',
        options: cleanedOptions,
        modelUsed: ai.model,
        detectedUpdates: preferenceUpdates,
        hasDetectedUpdates: Object.keys(preferenceUpdates).length > 0,
      };
    }
  }

  const result = generateDomainFallbackResponse({
    customer,
    incomingMessage,
    policies,
    detectedUpdates: preferenceUpdates,
  });

  return {
    success: true,
    customerId: customer.id,
    draftText: cleanText(result.primary),
    stage: result.stage,
    options: result.options.map((o) => ({ ...o, text: cleanText(o.text) })),
    modelUsed: 'zero-key-csr-engine (2026-12-31.v3)',
    detectedUpdates: preferenceUpdates,
    hasDetectedUpdates: Object.keys(preferenceUpdates).length > 0,
  };
}

export async function generateApplicationDigest(env, { customerId = null, appId = null }) {
  let customer = customerId ? await getCustomer(env, customerId) : null;
  const effectiveAppId = appId || customer?.linked_app_id || null;

  let app = null;
  if (effectiveAppId) {
    const appRes = await sbFetch(env, `/rest/v1/applications?app_id=eq.${encodeURIComponent(effectiveAppId)}&select=app_id,first_name,last_name,email,phone,property_id,property_address,monthly_rent,status,payment_status,holding_fee_paid,holding_fee_amount,lease_status,move_in_status,monthly_income,eviction_history,bankruptcy_history,created_at,updated_at&limit=1`);
    if (appRes.ok) {
      const rows = await appRes.json().catch(() => []);
      if (Array.isArray(rows) && rows[0]) app = rows[0];
    }
  }

  let tours = [];
  if (effectiveAppId) {
    const tRes = await sbFetch(env, `/rest/v1/property_tours?app_id=eq.${encodeURIComponent(effectiveAppId)}&select=tour_code,stage,status,scheduled_at,confirmation_mode&order=created_at.desc&limit=3`);
    if (tRes.ok) tours = await tRes.json().catch(() => []);
  }

  let emails = [];
  if (effectiveAppId) {
    const eRes = await sbFetch(env, `/rest/v1/email_logs?app_id=eq.${encodeURIComponent(effectiveAppId)}&select=type,status,created_at&order=created_at.desc&limit=5`);
    if (eRes.ok) emails = await eRes.json().catch(() => []);
  }

  if (!customer && !app) {
    throw new Error('No linked application or customer found for digest');
  }

  const ai = await callGeminiJson(env, {
    systemPrompt: [
      'You are an internal operations analyst for a solo rental operator at Choice Properties.',
      'Summarize the client + linked application into crisp, actionable JSON for the admin dashboard (never expose externally):',
      '{"headline":"short 1-line summary","statusBadge":"short label","bullets":["bullet 1","bullet 2","bullet 3"],"recommendedAction":"clear 1-sentence next step for the solo operator"}',
    ].join('\n'),
    userPrompt: JSON.stringify({
      customer: customer ? {
        alias: customer.alias,
        city: customer.target_city,
        beds: customer.target_beds,
        budget: customer.max_budget,
        move_in: customer.target_move_in_date || customer.move_in_window,
        curation_stage: customer.curation_stage,
        credit_balance: customer.credit_balance,
        tour_status: customer.tour_status,
        credit_concerns: customer.credit_concerns,
        eviction_history: customer.eviction_history,
      } : null,
      application: app,
      tours,
      recent_emails: emails,
    }),
    temperature: 0.25,
    maxOutputTokens: 550,
  });

  if (ai?.parsed?.headline) {
    return {
      ok: true,
      modelUsed: ai.model,
      appSummary: app ? {
        app_id: app.app_id,
        status: app.status,
        payment_status: app.payment_status,
        property_address: app.property_address,
        holding_fee_paid: app.holding_fee_paid,
      } : null,
      digest: ai.parsed,
    };
  }

  const statusLabel = app ? `${app.status} (${app.payment_status || 'fee_pending'})` : (customer?.curation_stage || 'pre-application');
  return {
    ok: true,
    modelUsed: 'deterministic-digest-fallback',
    appSummary: app ? {
      app_id: app.app_id,
      status: app.status,
      payment_status: app.payment_status,
      property_address: app.property_address,
      holding_fee_paid: app.holding_fee_paid,
    } : null,
    digest: {
      headline: `${customer?.alias || app?.first_name || 'Client'} · ${app?.property_address || customer?.target_city || 'Search'} (${statusLabel})`,
      statusBadge: statusLabel,
      bullets: [
        `App Status: ${app ? `${app.app_id} is ${app.status} / Fee: ${app.payment_status}` : 'No linked application yet'}`,
        `Credits & Tour: ${customer?.credit_balance ?? 0} active credit(s) · Tour: ${tours[0]?.status || customer?.tour_status || 'not scheduled'}`,
        `Last Email: ${emails[0] ? `${emails[0].type} (${emails[0].status})` : (customer?.last_email_type || 'none logged')}`,
      ],
      recommendedAction: customer?.next_action || (app?.payment_status === 'paid' ? 'Review screening packet and proceed with decision or tour link.' : 'Send follow-up check-in or build curated match list.'),
    },
  };
}

export async function ingestExternalInquiry(env, payload = {}) {
  const rawBodyText = String(payload.body_text || payload.message || payload.text || '').trim();
  if (!rawBodyText) throw new Error('body_text is required');
  const extMsgId = payload.external_message_id ? String(payload.external_message_id).trim().slice(0, 180) : null;
  const channel = String(payload.channel || 'google_voice').trim().slice(0, 40);
  const fromName = payload.from_name ? String(payload.from_name).trim().slice(0, 120) : null;
  const fromEmail = payload.from_email ? String(payload.from_email).trim().slice(0, 160) : null;
  const phone = payload.phone ? String(payload.phone).replace(/[^0-9+()\-\s]/g, '').trim().slice(0, 40) : null;
  const digits = String(phone || '').replace(/\D/g, '');
  const phoneLast4 = payload.phone_last4
    ? String(payload.phone_last4).replace(/\D/g, '').slice(-4)
    : (digits.length >= 4 ? digits.slice(-4) : null);

  // Deduplicate external message if external_message_id already ingested
  if (extMsgId) {
    const dupRes = await sbFetch(env, `/rest/v1/inquiries?external_message_id=eq.${encodeURIComponent(extMsgId)}&select=id,customer_id&limit=1`);
    if (dupRes.ok) {
      const dupRows = await dupRes.json().catch(() => []);
      if (Array.isArray(dupRows) && dupRows.length > 0) {
        return { ok: true, deduplicated: true, inquiry_id: dupRows[0].id, customer_id: dupRows[0].customer_id };
      }
    }
  }

  const threadKey = phoneLast4 ? `gv:${phoneLast4}` : (fromEmail ? `em:${fromEmail.toLowerCase()}` : null);
  let customer = null;
  if (threadKey) {
    const tkRes = await sbFetch(env, `/rest/v1/customer_profiles?external_thread_key=eq.${encodeURIComponent(threadKey)}&select=*&limit=1`);
    if (tkRes.ok) {
      const tkRows = await tkRes.json().catch(() => []);
      if (Array.isArray(tkRows) && tkRows.length > 0) customer = normalizeCustomerRow(tkRows[0]);
    }
  }

  const extracted = extractPreferenceUpdates(rawBodyText);
  const nextStage = extracted.move_in_window && ['45_60_days', '60_plus_days'].includes(extracted.move_in_window)
    ? 'future_followup'
    : 'csr_pending_reply';

  if (!customer) {
    customer = await createCustomer(env, {
      alias: fromName || (phoneLast4 ? `GV Lead #${phoneLast4}` : 'Inbound Lead'),
      full_name: fromName || null,
      phone_last4: phoneLast4 || null,
      contact_info: phone || fromEmail || null,
      source_channel: channel,
      external_thread_key: threadKey,
      curation_stage: nextStage,
      ...extracted,
    });
  } else {
    customer = await updateCustomer(env, customer.id, {
      ...extracted,
      curation_stage: nextStage,
      ...(phone || fromEmail ? { contact_info: phone || fromEmail } : {}),
    });
  }

  // Insert into public.inquiries
  const inqRes = await sbFetch(env, '/rest/v1/inquiries', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      tenant_name: fromName || customer.alias || 'Inbound Prospect',
      tenant_email: fromEmail || (phoneLast4 ? `gv-${phoneLast4}@inbound.local` : 'inbound@voice.local'),
      tenant_phone: phone || null,
      message: rawBodyText.slice(0, 1500),
      source_channel: channel,
      external_message_id: extMsgId,
      customer_id: customer.id,
      read: false,
    }),
  });
  const inqRows = inqRes.ok ? await inqRes.json().catch(() => []) : [];
  const inquiryId = Array.isArray(inqRows) && inqRows[0]?.id ? inqRows[0].id : null;

  await addMessage(env, customer.id, {
    sender: 'customer',
    message_text: rawBodyText,
    channel,
    status: 'received',
    metadata: { external_message_id: extMsgId, subject: payload.subject || null },
  });

  const replyDraft = await generateReply(env, { customerId: customer.id, incomingMessage: rawBodyText });
  return {
    ok: true,
    deduplicated: false,
    customer_id: customer.id,
    inquiry_id: inquiryId,
    curation_stage: nextStage,
    detectedUpdates: extracted,
    draftReply: replyDraft,
  };
}


export async function verifyAssistantAccess(request, env, allowInboundSecret = false) {
  const { url, serviceKey } = getSupabaseConfig(env);
  const authHeader = request.headers.get('authorization') || '';
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = m ? m[1].trim() : '';

  if (allowInboundSecret) {
    const relaySecret = String(env.GAS_RELAY_SECRET || env.SHORTCUT_IMPORT_SECRET || '').trim();
    const hdrSecret = String(
      request.headers.get('x-inbound-secret') ||
      request.headers.get('x-import-secret') ||
      ''
    ).trim();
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
