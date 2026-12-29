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
  viewing_policy: 'Application reviewed prior to private tour scheduling',
  holding_policy: 'Applicable holding fees credit toward first month rent upon approved application',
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
  'outstanding_questions',
  'next_action',
  'credit_concerns',
  'eviction_history',
  'income_notes',
  'additional_notes',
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
    if (valK >= 500 && valK <= 15000) {
      updates.max_budget = valK;
    }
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

  const cities = [
    'Oklahoma City', 'Yukon', 'Mustang', 'Tulsa', 'Broken Arrow', 'Edmond', 'Norman',
    'Charlotte', 'Matthews', 'Monroe', 'Huntersville', 'Concord', 'Gastonia',
    'Dallas', 'Fort Worth', 'Arlington', 'Plano', 'Frisco', 'Irving', 'Garland', 'McKinney',
    'Atlanta', 'Marietta', 'Decatur', 'Tampa', 'Orlando', 'Phoenix', 'Scottsdale', 'Denver',
    'Columbus', 'Albuquerque', 'Kansas City', 'St. Louis', 'Austin', 'San Antonio', 'Houston',
  ];
  for (const c of cities) {
    if (text.includes(c.toLowerCase())) {
      updates.target_city = c;
      break;
    }
  }

  if (text.includes('dog') || text.includes('cat') || text.includes('pet') || text.includes('puppy') || text.includes('esa')) {
    updates.has_pets = true;
    if (text.includes('dog')) updates.pet_details = 'Dog';
    if (text.includes('cat')) updates.pet_details = 'Cat';
    if (text.includes('esa')) updates.pet_details = 'ESA';
  }

  if (text.includes('voucher') || text.includes('section 8') || text.includes('housing choice')) {
    updates.is_voucher_holder = true;
  }
  if (text.includes('cosign') || text.includes('co-sign') || text.includes('guarantor')) {
    updates.has_cosigner = true;
  }
  if (text.includes('list my') || text.includes('i own') || text.includes('landlord') || text.includes('manage my')) {
    updates.is_property_owner = true;
  }

  const moveInMatch = text.match(/(?:move in|moving|need by|ready by)\s+(?:in\s+)?([a-z]+(?:\s+\d{1,2})?|\d{1,2}\/\d{1,2}|asap|immediately|next month|next week)/i);
  if (moveInMatch) {
    updates.move_in_date = moveInMatch[1].trim();
  }

  if (text.includes('credit') && (text.includes('bad') || text.includes('low') || text.includes('rough') || text.includes('score') || text.includes('poor') || text.includes('5') || text.includes('6'))) {
    updates.credit_concerns = message.trim();
  }
  if (text.includes('eviction') || text.includes('evicted') || text.includes('broken lease') || text.includes('judgment')) {
    updates.eviction_history = message.trim();
  }

  return updates;
}

export function generateDomainFallbackResponse({ customer, incomingMessage, policies }) {
  const msgLower = (incomingMessage || '').toLowerCase();
  const name = customer.alias || customer.full_name || '';
  const greeting = name ? `Hi ${name},` : 'Hello!';
  const isOngoing = Array.isArray(customer.messages) && customer.messages.length > 0;
  const opener = isOngoing ? '' : `${greeting}\n\n`;

  if (msgLower.includes('credit') || msgLower.includes('eviction') || msgLower.includes('evicted') || msgLower.includes('broken lease') || msgLower.includes('bankruptcy') || msgLower.includes('score') || msgLower.includes('qualify') || msgLower.includes('disqualif') || msgLower.includes('prevent me')) {
    let response = `${opener}We work with applicants who have different credit and rental backgrounds, and we review applications based on the applicable property requirements and the overall information provided.\n\nOnce you submit your application with complete, accurate, and truthful information, our team will review how it fits the property's requirements. If additional information, documentation, or clarification is needed during the review, we will reach out directly to guide you through what is needed.\n\nThere is no additional fee for our assistance with the application process. Your main responsibility is providing accurate and complete information, and we'll assist you throughout the review process and keep you updated.`;
    if (customer.application_status === 'not_started' || !customer.application_status) {
      response += `\n\nWhen you are ready, you can submit your rental application online at Choice Properties.`;
    }
    return response.trim();
  }

  if (msgLower.includes('denied') || msgLower.includes("if i don't get approved") || msgLower.includes('reapply') || msgLower.includes('second chance') || msgLower.includes('another house')) {
    return `${opener}If an initial application is not approved for a specific property, our policy allows you to apply for up to two additional properties within seven days without paying an additional application fee.\n\nOur team will help you review available options in the area that best align with your qualifications and move-in timeframe.`.trim();
  }

  if (msgLower.includes('fee') || msgLower.includes('cost to apply') || msgLower.includes('application fee') || msgLower.includes('how much is it to apply')) {
    const fee = policies.application_fee || 50;
    return `${opener}The application fee is strictly $${fee} per adult applicant. This covers the comprehensive review and administrative intake for the property.\n\nOnce submitted, our team typically reviews completed applications within 24 to 48 hours.`.trim();
  }

  if (msgLower.includes('deposit') || msgLower.includes('security deposit') || msgLower.includes('move-in cost')) {
    return `${opener}Upon application approval, the standard security deposit is equal to one month's rent. Any applicable holding deposit placed to reserve the home is credited directly toward your first month's rent.`.trim();
  }

  if (msgLower.includes('tour') || msgLower.includes('view') || msgLower.includes('see the house') || msgLower.includes('look inside') || msgLower.includes('showing')) {
    return `${opener}In accordance with our property management guidelines, applications are submitted and reviewed prior to scheduling private walkthroughs.\n\nOnce your application is reviewed and approved, our leasing coordinator will reach out directly to schedule a convenient viewing time with you.`.trim();
  }

  if (msgLower.includes('status') || msgLower.includes('update on my application') || msgLower.includes('did you get my') || msgLower.includes('hear back') || msgLower.includes('any news')) {
    const status = customer.application_status || 'not_confirmed';
    if (status === 'in_review') {
      return `${opener}Your application is currently with our underwriting team for review. Standard application reviews typically take between 24 and 48 hours. We will notify you immediately once the review is complete or if any additional verification is needed.`.trim();
    }
    if (status === 'submitted') {
      return `${opener}We have received your application submission and it is queued for review. Our standard review timeframe is 24 to 48 hours. We'll keep you updated as soon as the team begins processing your file.`.trim();
    }
    if (status === 'fee_pending') {
      return `${opener}We see that your application file has been initiated, and we are currently awaiting the standard $50 application fee to proceed with underwriting review. Once received, review typically takes 24 to 48 hours.`.trim();
    }
    if (status === 'approved') {
      return `${opener}Congratulations! Your application has been approved. Our team is preparing your reservation and viewing details, and we will be in touch shortly with the next steps.`.trim();
    }
    return `${opener}We are currently checking the status of your application. Reviews typically take 24 to 48 hours once all information and the $50 application fee are received. We will update you directly as soon as our coordinator confirms the record.`.trim();
  }

  if (msgLower.includes('voucher') || msgLower.includes('section 8') || msgLower.includes('housing choice') || msgLower.includes('pha')) {
    let response = `${opener}We welcome Housing Choice Vouchers and Section 8 participants! Voucher acceptance is coordinated directly with participating property owners and the local housing authority based on the property's rent limits and payment standards.`;
    if (!customer.target_city || !customer.target_beds) {
      response += ` Could you share your voucher bedroom count and the target city or county you are looking in so we can check available participating options?`;
    } else {
      response += ` We will review our active participating options in ${customer.target_city} matching your ${customer.target_beds || ''}-bedroom voucher.`;
    }
    return response.trim();
  }

  if (msgLower.includes('cosign') || msgLower.includes('co-sign') || msgLower.includes('guarantor')) {
    return `${opener}Yes, co-signers and guarantors are welcome to apply alongside you to help strengthen your application!\n\nYour co-signer simply submits a standard application with the standard $50 application fee so our underwriting team can review their information alongside yours.`.trim();
  }

  if (msgLower.includes('list my') || msgLower.includes('i own') || msgLower.includes('landlord') || msgLower.includes('marketing partnership') || msgLower.includes('manage my') || msgLower.includes('partner with')) {
    return `${opener}Choice Properties partners directly with independent owners, landlords, and property management firms across our markets to market residential rentals, conduct applicant intake, and assist with placements.\n\nCould you share the location (city/state) and target rent of your property? We'll have our property onboarding team connect with you with partnership details.`.trim();
  }

  if (msgLower.includes('who are you') || msgLower.includes('what is choice properties') || msgLower.includes('legit') || msgLower.includes('scam') || msgLower.includes('are you a real') || msgLower.includes('about your company')) {
    return `${opener}Choice Properties is a residential rental marketplace and housing placement coordinator. We work alongside property owners, investors, and management companies across multiple markets to help renters find verified homes and streamline the application process.\n\nAll applications are processed securely with our standard $50 application fee and standard 24 to 48 hour review. Let us know how we can assist with your housing search!`.trim();
  }

  if (msgLower.includes('follow up') || msgLower.includes('check in') || msgLower.includes('touch base') || msgLower.includes('any update')) {
    if (customer.target_city) {
      return `${opener}Just touching base to see if you had any questions on the rental process or if you're still looking for a home in ${customer.target_city}. Let us know how we can help!`.trim();
    }
    return `${opener}Just checking in to see how your housing search is going and if you had any questions on our application process. Feel free to reach out anytime!`.trim();
  }

  if (/^(?:hi|hello|hey|good\s+morning|good\s+afternoon|good\s+evening)[\s!.]*$/i.test(msgLower.trim())) {
    return `${opener}Hello! How can we help you today with your housing search or rental questions?`.trim();
  }

  if (msgLower.includes('tiktok') || msgLower.includes('screenshot') || msgLower.includes('link') || msgLower.includes('is this available') || msgLower.includes('is it still available') || msgLower.includes('still for rent')) {
    let response = `${opener}Thank you for checking in. That specific property has already been reserved and is no longer available.`;
    if (customer.target_city && customer.target_beds) {
      response += ` We do have other verified rental homes in ${customer.target_city} matching your ${customer.target_beds}-bedroom preference. We would be happy to share available options with you.`;
    } else if (customer.target_city) {
      response += ` We have several active homes in ${customer.target_city}. Could you share how many bedrooms you are looking for so we can send the best matches?`;
    } else {
      response += ` We'd love to help you find an available home. Could you let us know which city or area you are looking in, as well as your ideal bedroom count and move-in date?`;
    }
    return response.trim();
  }

  const missing = [];
  if (!customer.target_city) missing.push('preferred city or area');
  if (!customer.target_beds) missing.push('number of bedrooms needed');
  if (!customer.max_budget) missing.push('approximate monthly budget');
  if (!customer.move_in_date) missing.push('target move-in timeframe');

  if (missing.length === 0) {
    let response = `${opener}Thank you for the update. We have noted your preferences for a ${customer.target_beds || ''}-bedroom home in ${customer.target_city || 'the area'} with a budget of up to $${customer.max_budget ? customer.max_budget.toLocaleString() : '1,800'}/month.`;
    if (customer.credit_concerns || customer.eviction_history) {
      response += ` As mentioned, our team reviews applications holistically based on the complete file.`;
    }
    response += ` We are preparing currently available options for your review and will follow up shortly.`;
    return response.trim();
  }

  const missingText = missing.length === 1 ? missing[0] : missing.slice(0, -1).join(', ') + ' and ' + missing[missing.length - 1];
  return `${opener}Thank you for reaching out to Choice Properties! To help us find available homes that match what you're looking for, could you share your ${missingText}?`.trim();
}

export async function generateReply(env, { customerId, incomingMessage }) {
  if (!customerId) throw new Error('customerId is required');
  const customer = await getCustomer(env, customerId);
  if (!customer) throw new Error(`Customer not found for id: ${customerId}`);

  const policies = await getPolicies(env);
  const preferenceUpdates = extractPreferenceUpdates(incomingMessage);
  let generatedText = generateDomainFallbackResponse({ customer, incomingMessage, policies });

  if (customer.phone_last4) {
    generatedText = generatedText.replace(new RegExp(`\\b${customer.phone_last4}\\b`, 'g'), '');
  }
  generatedText = generatedText.replace(/\$(?:0|35|40|45|55|60|65|75|100)\s*(?:application fee|app fee)/gi, '$50 application fee');
  generatedText = generatedText.replace(/(?:free|waived)\s*application/gi, '$50 application fee');

  return {
    success: true,
    customerId: customer.id,
    draftText: generatedText,
    modelUsed: 'domain-rules-engine (policy-verified)',
    detectedUpdates: preferenceUpdates,
    hasDetectedUpdates: Object.keys(preferenceUpdates).length > 0,
  };
}
