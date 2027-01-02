import { sendWebPushNotification } from './web-push.js';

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
  viewing_policy: 'Applications are reviewed prior to scheduling tours.',
  holding_policy: '100% credited toward move-in costs upon lease execution, and 100% refundable at any time prior to lease signing (processed within 24 hours of request) or if the home fails walkthrough match.',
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
  'target_move_in_date',
  'move_in_window',
  'curation_stage',
  'client_cue',
  'source_channel',
  'external_thread_key',
  'phone_e164',
  'email_lower',
  'linked_app_id',
  'linked_property_id',
  'holding_amount',
  'credit_balance',
  'tour_status',
  'tour_code',
  'tour_scheduled_at',
  'last_email_type',
  'last_email_at',
  'created_at',
  'updated_at',
  'last_activity_at',
]);

export function corsHeaders(methods = 'GET, POST, PUT, PATCH, DELETE, OPTIONS') {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': methods,
    'access-control-allow-headers': 'content-type, authorization, x-inbound-secret, x-import-secret',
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
  const url = String(env?.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/$/, '');
  const serviceKey = String(env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = String(env?.SUPABASE_ANON_KEY || '').trim();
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

export function stripGoogleVoiceBoilerplate(text = '') {
  let s = String(text || '');
  // Remove leading/inline Google Voice link artifacts like "<https://voice.google.com> " or "https://voice.google.com"
  s = s.replace(/<?https?:\/\/voice\.google\.com\/?\s*>?\s*/gi, '');
  // Remove trailing Google Voice email footer if ever pasted raw
  const stopMarkers = [
    'To respond to this text message',
    'To reply to this SMS',
    'YOUR ACCOUNT',
    'HELP CENTER',
    'EMAIL PREFERENCES',
    'help.google.com/voice',
  ];
  for (const marker of stopMarkers) {
    const idx = s.indexOf(marker);
    if (idx > 0) s = s.slice(0, idx);
  }
  return s.replace(/[ \t]{2,}/g, ' ').trim();
}

const NON_LATIN_RE = /[\u0400-\u04FF\u0600-\u06FF\u0590-\u05FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0E00-\u0E7F]/;
const SPANISH_DIACRITICS_RE = /[¿¡ñáéíóúüÑÁÉÍÓÚÜ]/;
const NON_ENGLISH_WORD_RE = /\b(hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|busco|estoy\s+buscando|necesito|quiero|me\s+interesa|apartamento|rec[aá]mara|rec[aá]maras|habitaci[oó]n|habitaciones|cuarto|cuartos|renta|alquiler|cu[aá]nto|cuesta|precio|econ[oó]mico|economico|disponible|disponibles|mudarme|mudanza|perro|perrito|gato|mascota|mascotas|gracias|por\s+favor|tiene|tienen|puedo|d[oó]nde|cerca|ba[nñ]o|ba[nñ]os|casa|depa|departamento|familia|esposo|esposa|hijos|ni[nñ]os|ma[nñ]ana|hoy|mes|pr[oó]ximo|bonjour|merci|appartement|disponible|loyer|ol[aá]|obrigado|procurando|aluguel|quarto)\b/i;

export function isLikelyNonEnglish(text = '') {
  const s = stripGoogleVoiceBoilerplate(text);
  if (!s) return false;
  if (NON_LATIN_RE.test(s)) return true;
  if (SPANISH_DIACRITICS_RE.test(s)) return true;
  if (NON_ENGLISH_WORD_RE.test(s)) return true;
  return false;
}

export function getCustomerPreferredLanguage(messages = [], fallbackCustomer = null) {
  const arr = Array.isArray(messages) ? messages : [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (m && m.sender === 'customer' && m.metadata && typeof m.metadata === 'object') {
      const code = String(m.metadata.detected_language || '').trim().toLowerCase();
      if (code && code !== 'en') {
        return {
          code,
          label: String(m.metadata.language_label || (code === 'es' ? 'Spanish' : code.toUpperCase())).trim(),
        };
      }
    }
  }
  const fbCode = String(fallbackCustomer?.preferred_language || '').trim().toLowerCase();
  if (fbCode && fbCode !== 'en') {
    return {
      code: fbCode,
      label: String(fallbackCustomer?.preferred_language_label || (fbCode === 'es' ? 'Spanish' : fbCode.toUpperCase())).trim(),
    };
  }
  return null;
}

function getLocalGeminiKeys(env = {}) {
  const keys = [];
  const push = (v) => {
    const raw = String(v || '').trim();
    if (!raw) return;
    for (const part of raw.split(/[\r\n,;]+/)) {
      const t = part.trim();
      if (t.length >= 20 && !keys.includes(t)) keys.push(t);
    }
  };
  push(env?.GEMINI_API_KEYS);
  push(env?.GEMINI_ENRICHMENT_API_KEYS);
  for (let i = 1; i <= 20; i++) push(env?.['GEMINI_API_KEY_' + i]);
  push(env?.GEMINI_ENRICHMENT_API_KEY);
  push(env?.GEMINI_API_KEY);
  return keys;
}

async function callGeminiDirectKey(apiKey, {
  systemInstruction = '',
  contents = [],
  temperature = 0.3,
  maxOutputTokens = 400,
  responseMimeType = '',
  preferredModel = 'gemini-3.5-flash-lite',
  timeoutMs = 8000,
}) {
  const model = preferredModel || 'gemini-3.5-flash-lite';
  const genCfg = { temperature, maxOutputTokens };
  if (responseMimeType) genCfg.responseMimeType = responseMimeType;
  const payload = {
    contents,
    generationConfig: genCfg,
  };
  if (systemInstruction) {
    payload.systemInstruction = { parts: [{ text: systemInstruction }] };
  }
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!res.ok) return { ok: false, status: res.status, text: '' };
  const data = await res.json().catch(() => null);
  const out = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  if (!out) return { ok: false, status: res.status, text: '' };
  return { ok: true, status: res.status, text: out, model };
}

export async function callGeminiWithPool(env, {
  systemInstruction = '',
  contents = [],
  temperature = 0.3,
  maxOutputTokens = 400,
  responseMimeType = '',
  preferredModel = 'gemini-3.5-flash-lite',
  timeoutMs = 8500,
} = {}) {
  const localKeys = getLocalGeminiKeys(env);
  const tryPoolEdge = async () => {
    const { url, serviceKey } = getSupabaseConfig(env);
    if (!url || !serviceKey) return { ok: false, text: '' };
    try {
      const pRes = await fetch(`${url}/functions/v1/enrich-description`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          action: 'pool_generate',
          contents,
          systemInstruction: systemInstruction || undefined,
          responseMimeType: responseMimeType || undefined,
          temperature,
          maxOutputTokens,
          preferredModel,
          timeoutMs,
        }),
        signal: AbortSignal.timeout(Math.max(timeoutMs + 2500, 10000)),
      });
      if (!pRes.ok) return { ok: false, text: '' };
      const pJson = await pRes.json().catch(() => null);
      if (pJson?.ok && typeof pJson?.text === 'string' && pJson.text.trim()) {
        return { ok: true, text: pJson.text.trim(), model: pJson.model || preferredModel || 'gemini-pool' };
      }
    } catch (_) {}
    return { ok: false, text: '' };
  };

  // Hit the 10+ encrypted DB vault pool first when CF has 0-1 local keys so traffic spreads automatically
  if (localKeys.length <= 1) {
    const edgeOut = await tryPoolEdge();
    if (edgeOut.ok) return edgeOut;
  }

  if (localKeys.length > 0) {
    const startIdx = Math.floor(Date.now() / 1000) % localKeys.length;
    const tries = Math.min(localKeys.length, 3);
    for (let i = 0; i < tries; i++) {
      const key = localKeys[(startIdx + i) % localKeys.length];
      try {
        const out = await callGeminiDirectKey(key, {
          systemInstruction,
          contents,
          temperature,
          maxOutputTokens,
          responseMimeType,
          preferredModel,
          timeoutMs,
        });
        if (out.ok) return out;
      } catch (_) {}
    }
  }

  if (localKeys.length > 1) {
    const edgeOut = await tryPoolEdge();
    if (edgeOut.ok) return edgeOut;
  }

  return { ok: false, text: '' };
}

export async function detectAndTranslateToEnglish(env, text = '') {
  const raw = stripGoogleVoiceBoilerplate(text);
  if (!raw || !isLikelyNonEnglish(raw)) {
    return { isEnglish: true, languageCode: 'en', languageLabel: 'English', englishText: raw };
  }
  try {
    const sysPrompt = [
      'Detect the language of the incoming renter SMS message and translate it into natural, clear English for the property manager.',
      'Return STRICT JSON ONLY with keys:',
      '- "isEnglish": boolean (true if message is predominantly English)',
      '- "languageCode": lowercase ISO 639-1 code (e.g. "es", "fr", "pt", "en")',
      '- "languageLabel": short English language name (e.g. "Spanish", "French", "Portuguese", "English")',
      '- "englishText": clear natural English translation (or original text if isEnglish is true). Preserve numbers, budgets, dates, cities, and names accurately.',
    ].join('\n');
    const out = await callGeminiWithPool(env, {
      systemInstruction: sysPrompt,
      contents: [{ role: 'user', parts: [{ text: raw }] }],
      temperature: 0.1,
      maxOutputTokens: 360,
      responseMimeType: 'application/json',
      timeoutMs: 7500,
    });
    if (!out.ok || !out.text) return { isEnglish: true, languageCode: 'en', languageLabel: 'English', englishText: raw };
    const parsed = JSON.parse(out.text);
    const code = String(parsed.languageCode || 'en').trim().toLowerCase().slice(0, 8) || 'en';
    const isEn = parsed.isEnglish === true || code === 'en';
    if (isEn) return { isEnglish: true, languageCode: 'en', languageLabel: 'English', englishText: raw };
    return {
      isEnglish: false,
      languageCode: code,
      languageLabel: String(parsed.languageLabel || (code === 'es' ? 'Spanish' : code.toUpperCase())).trim(),
      englishText: String(parsed.englishText || raw).trim(),
    };
  } catch (_) {
    return { isEnglish: true, languageCode: 'en', languageLabel: 'English', englishText: raw };
  }
}

export async function translateEnglishReply(env, {
  englishText = '',
  targetLanguageCode = 'es',
  targetLanguageLabel = 'Spanish',
} = {}) {
  const cleanEn = scrubClientCopy(String(englishText || '').trim());
  const code = String(targetLanguageCode || 'en').trim().toLowerCase().slice(0, 8) || 'en';
  const label = String(targetLanguageLabel || (code === 'es' ? 'Spanish' : code.toUpperCase())).trim();
  if (!cleanEn || code === 'en') {
    return {
      ok: true,
      englishText: cleanEn,
      translatedText: cleanEn,
      targetLanguageCode: 'en',
      languageLabel: 'English',
      modelUsed: 'none',
    };
  }
  try {
    const sysPrompt = [
      `Translate this English leasing coordinator SMS reply into natural, warm, polite ${label}.`,
      code === 'es' ? 'Use clear everyday US/Mexican Spanish with respectful friendly tone (usted or natural warm phrasing).' : '',
      'Preserve exact prices, dollar amounts, bedroom counts, dates, city names, URLs, and "Choice Properties" unchanged.',
      'Never add voucher wording, harsh/scary requirements, quotes around the message, or explanations.',
      'Return ONLY the translated SMS message ready to send.',
    ].filter(Boolean).join(' ');
    const gOut = await callGeminiWithPool(env, {
      systemInstruction: sysPrompt,
      contents: [{ role: 'user', parts: [{ text: cleanEn }] }],
      temperature: 0.25,
      maxOutputTokens: 520,
      timeoutMs: 8000,
    });
    if (!gOut.ok || !gOut.text) {
      return { ok: false, englishText: cleanEn, translatedText: cleanEn, targetLanguageCode: code, languageLabel: label, modelUsed: 'unavailable' };
    }
    const cleaned = String(gOut.text || '').trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned) {
      return { ok: false, englishText: cleanEn, translatedText: cleanEn, targetLanguageCode: code, languageLabel: label, modelUsed: 'empty' };
    }
    return {
      ok: true,
      englishText: cleanEn,
      translatedText: cleaned,
      targetLanguageCode: code,
      languageLabel: label,
      modelUsed: gOut.model || 'gemini-pool',
    };
  } catch (_) {
    return { ok: false, englishText: cleanEn, translatedText: cleanEn, targetLanguageCode: code, languageLabel: label, modelUsed: 'error' };
  }
}

export async function addMessage(env, customerId, { sender, message_text, channel = 'sms', status = 'sent', metadata = {} } = {}) {
  if (!customerId || !UUID_RE.test(String(customerId))) return null;
  const now = new Date().toISOString();
  const payload = {
    id: crypto.randomUUID(),
    customer_id: customerId,
    sender: sender || 'customer',
    message_text: (sender === 'customer' ? stripGoogleVoiceBoilerplate(message_text) : String(message_text || '').trim()),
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

  const bedMatch = text.match(/\b([1-6])\s*(?:bed|bedroom|br|beds|habitaci[oó]n(?:es)?|rec[aá]mara(?:s)?|cuarto(?:s)?|dormitorio(?:s)?)\b/i);
  if (bedMatch) updates.target_beds = parseInt(bedMatch[1], 10);

  const bathMatch = text.match(/\b([1-4](?:\.[50])?)\s*(?:bath|bathroom|ba|baths|ba[nñ]o(?:s)?)\b/i);
  if (bathMatch) updates.target_baths = parseFloat(bathMatch[1]);

  if (/\b(?:apartamento|depto|departamento|apartment|apt)\b/i.test(text)) updates.property_type = 'APARTMENT';
  else if (/\b(?:casa\s+adosada|townhouse|townhome)\b/i.test(text)) updates.property_type = 'TOWNHOUSE';
  else if (/\b(?:d[uú]plex|duplex)\b/i.test(text)) updates.property_type = 'DUPLEX';
  else if (/\b(?:house|single[-\s]?family|home|casa)\b/i.test(text)) updates.property_type = 'SINGLE_FAMILY';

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
    } else if (/\b(?:next\s*month|in\s+30\s*days|este\s+mes|pr[oó]ximo\s+mes|en\s+30\s*d[ií]as)\b/i.test(text)) {
      updates.move_in_window = '30_days';
      if (!updates.move_in_date) updates.move_in_date = 'Next month';
    } else if (/\b(?:pronto|cuanto\s+antes|lo\s+antes\s+posible|de\s+inmediato|inmediato|esta\s+semana|pr[oó]xima\s+semana)\b/i.test(text)) {
      updates.move_in_window = 'immediate';
      if (!updates.move_in_date) updates.move_in_date = 'Pronto (ASAP)';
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

function scrubClientCopy(text) {
  let out = String(text || '');
  // Honor owner active rule: never include em-dash or en-dash in client-facing text
  out = out.replace(/(\d)\s*[–—]\s*(\d)/g, '$1-$2');
  out = out.replace(/\s*[—–]\s*/g, ', ');
  out = out.replace(/,\s*,+/g, ', ');
  out = out.replace(/\s+,/g, ',');
  out = out.replace(/\bprivate\s+(tour|tours|walkthrough|walkthroughs|showing|showings)\b/gi, (_, w) => w.toLowerCase());
  out = out.replace(/\bself[- ]guided\s+(tour|tours|viewing|viewings)\b/gi, 'coordinated viewing');
  out = out.replace(/\bprivate\s+placement\b/gi, 'curated list');
  out = out.replace(/no payment due while applying[^.]*\.?/gi, '');
  out = out.replace(/\$(?:0|35|40|45|55|60|65|75|100)\s*(?:application fee|app fee)/gi, '$50 application fee');
  out = out.replace(/(?:free|waived)\s*application/gi, '$50 application fee');
  out = out.replace(/\s{2,}/g, ' ');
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
  const name = customer.full_name || customer.alias || '';
  const first = name && !/^GV\s*#/i.test(name) && !/^Caller/i.test(name) && !/^New Renter/i.test(name)
    ? String(name).trim().split(/\s+/)[0]
    : '';
  const greeting = first ? `Hi ${first},` : 'Hi,';
  const isOngoing = Array.isArray(customer.messages) && customer.messages.length > 1;
  const opener = isOngoing ? '' : `${greeting} `;
  const { missing, city, beds, budget, moveIn } = buildMissingCriteriaList(customer, detectedUpdates);
  // Keep questions short & low-friction (max 3 missing items so single-message drop-offs shrink!)
  const askList = missing.slice(0, 3);
  const missingStr = askList.length === 0 ? '' : (askList.length === 1 ? askList[0] : askList.slice(0, -1).join(', ') + ', and ' + askList[askList.length - 1]);

  // 0. Short thanks/ok acknowledgment
  if (/^(ok(ay)?|thanks?|thank you|thx|got it|sounds good|alright|appreciate it|gracias)[\s!.?]*$/i.test(msgLower.trim())) {
    const p = 'You are welcome! Just reach back out anytime you are ready or have questions.';
    return {
      primary: scrubClientCopy(p),
      stage: 'stage_ack',
      options: [{ id: 'recommended', label: 'Warm Ack', text: scrubClientCopy(p) }],
    };
  }

  // 1. TikTok / Social link / "saw your video" (20% of real inbound volume!)
  if (/tiktok|tik tok|facebook|instagram|saw your (?:video|post|page)|link/i.test(msgLower)) {
    const hasDetails = Boolean(city || beds || budget);
    const primary = hasDetails
      ? `${opener}thanks for reaching out from our post! Those homes move quickly, so feel free to send a screenshot if you want me to check a specific one. ${missingStr ? 'To pull current matches for you, could you share your ' + missingStr + '?' : 'Let me verify active openings that match your details and send them over.'}`.trim()
      : `${opener}thanks for reaching out from our post! Could you send a screenshot of the listing you saw so I can check if it is still open? If you want similar options too, just share your preferred city, bedrooms, and monthly budget.`.trim();
    const concise = `${opener}thanks for messaging! Send a quick screenshot of that post if you have it, plus your city and monthly budget so I can check active matches.`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: missing.length ? 'stage_1_tiktok' : 'stage_2_ready_to_curate',
      options: [
        { id: 'recommended', label: 'TikTok Pivot (Recommended)', text: scrubClientCopy(primary) },
        { id: 'concise', label: 'Short & Fast', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 2. "Do you have a website?" / "Is this real?"
  if (/website|web site|is this real|is it real|legit|scam|site/i.test(msgLower)) {
    const primary = /real|legit|scam/i.test(msgLower)
      ? `${opener}yes, feel free to send a screenshot of the listing you are asking about and I will confirm availability and details for you right away.`.trim()
      : `${opener}yes, our site is choice-properties-site.pages.dev. Because inventory changes fast, share your ${missingStr || 'preferred city and budget'} and I will send you a direct link to active matches.`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: missing.length ? 'stage_1_qualify' : 'stage_2_ready_to_curate',
      options: [{ id: 'recommended', label: 'Website / Trust Reply', text: scrubClientCopy(primary) }],
    };
  }

  // 3. Eviction / Broken Lease / Credit Background (owner's real winning reassurance + 2 free re-apply credits!)
  if (/eviction|evicted|broken lease|bankruptcy|credit|score|qualify|disqualif|second chance|desalojo|cr[eé]dito/i.test(msgLower)) {
    const qFollow = missingStr
      ? `To pull the right options for you, could you share your ${missingStr}?`
      : `I will verify active options that fit your background and follow right up.`;
    const primary = `${opener}thank you for being upfront. We review each application as a whole rather than auto-denying for credit or past rental history, and if a paid $50 application is not approved you automatically get 2 application credits (valid 30 days) to reapply. ${qFollow}`.trim();
    const concise = `${opener}we review each application as a whole, with no rigid minimum credit score, and not-approved applications include 2 free reapply credits for 30 days. ${missingStr ? 'Please share your ' + missingStr + '.' : 'Let me verify open matches for you now.'}`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: missing.length ? 'stage_1_qualify' : 'stage_2_ready_to_curate',
      options: [
        { id: 'recommended', label: 'Reassuring + 2 Credits', text: scrubClientCopy(primary) },
        { id: 'concise', label: 'Short & Direct', text: scrubClientCopy(concise) },
      ],
    };
  }

  // 4. Tour / Viewing Inquiry (aligned with current policy: review first, then coordinate viewing)
  if (/\b(?:tour|view|see the house|look inside|showing|walkthrough|walk through)\b/i.test(msgLower)) {
    const primary = `${opener}we would be happy to help you take the next step. We complete a quick application review first and then coordinate viewing right afterward. ${missingStr ? 'If you want other active matches too, share your ' + missingStr + '.' : 'Let me know which home stood out most!'}`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_1_qualify',
      options: [{ id: 'recommended', label: 'Step-by-Step Viewing', text: scrubClientCopy(primary) }],
    };
  }

  // 5. Application Fee / Payment / Holding Deposit
  if (/app fee|application fee|how to apply|pay|payment|cash app|zelle|venmo|deposit|holding|refund/i.test(msgLower)) {
    const primary = /holding|deposit|refund/i.test(msgLower)
      ? `${opener}an optional holding deposit is 100% credited to your move-in costs when the lease is signed, and 100% refundable at any time before lease signing if you decide not to proceed (refunds are processed within 24 hours).`.trim()
      : `${opener}the application fee is $50 per adult (reviewed within 24 to 48 hours after payment). We accept Cash App, Zelle, Venmo, PayPal, Apple Pay, Chime, or Card, and if an application is not approved you receive 2 application credits valid for 30 days.`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_fee',
      options: [{ id: 'recommended', label: 'Clear Policy Reply', text: scrubClientCopy(primary) }],
    };
  }

  // 6. Future Move-In Timeline
  const isFutureMove = /45_60_days|60_plus_days/.test(String(detectedUpdates.move_in_window || customer.move_in_window || '')) || /2 months|two months|60 days|few months/i.test(msgLower);
  if (isFutureMove) {
    const labelTime = moveIn || 'your move-in window';
    const primary = `${opener}thanks for planning ahead for ${labelTime}! Rentals usually open 2 to 4 weeks before move-in, so I can save your details now and send freshly verified options closer to your date. ${missingStr ? 'Could you share your ' + missingStr + '?' : 'Would you also like a quick area preview now?'}`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_future_movein',
      options: [{ id: 'recommended', label: 'Future Move-In Plan', text: scrubClientCopy(primary) }],
    };
  }

  // 7. Missing criteria (concise, warm, max 3 questions to prevent drop-offs!)
  if (missing.length > 0) {
    const ackBits = [
      city || null,
      beds ? `${beds}-bed` : null,
      budget ? `under $${Number(budget).toLocaleString()}` : null,
    ].filter(Boolean);
    const ack = ackBits.length ? `I have ${ackBits.join(', ')} noted. ` : '';
    const primary = `${opener}thanks for reaching out! ${ack}To send you active matches that truly fit, could you share your ${missingStr}?`.trim();
    return {
      primary: scrubClientCopy(primary),
      stage: 'stage_1_qualify',
      options: [{ id: 'recommended', label: 'Concise Qualification', text: scrubClientCopy(primary) }],
    };
  }

  // 8. All key criteria collected -> signature "verify availability first" trust line!
  const readyPrimary = `${opener}thank you for the details! I have ${beds}-bedroom options in ${city} around $${Number(budget).toLocaleString()}/month for ${moveIn} noted. It may take a little longer since we verify availability first so you only see homes that are actually open. I will follow up with matches shortly.`.trim();
  return {
    primary: scrubClientCopy(readyPrimary),
    stage: 'stage_2_ready_to_curate',
    options: [{ id: 'recommended', label: 'Verify First Trust Line', text: scrubClientCopy(readyPrimary) }],
  };
}

function constantTimeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function normalizePhoneE164(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return null;
}

async function tryGeminiPolish(env, { draftText, customer, incomingMessage, operatorNotes, policies, learnedRules = [] }) {
  const sysPrompt = [
    'You write warm, calm, human SMS replies for Choice Properties (site: https://choice-properties-site.pages.dev).',
    'STYLE (learned from 2,570 real owner chats): Aim for ~25 to 45 words (2 to 3 short, easy-to-read sentences). Sound natural and supportive, never robotic or overly formal.',
    'STRICT RULES:',
    '- NEVER use the em-dash character (—) or en-dash (–). Use commas or periods instead.',
    '- NEVER ask more than 3 missing details at once, and NEVER re-ask details the client already shared.',
    '- NEVER mention AI, bots, Zillow, "private placement", "private tour", or "self-guided tour".',
    '- NEVER bring up housing vouchers proactively.',
    '- NEVER dump payment methods, Cash App/Zelle/Venmo, or PDF/QR receipt details UNLESS the client specifically asked about paying, applying, or fees.',
    '- REAL CURRENT POLICIES (use only when relevant): Application fee is $50 per adult (24 to 48 hour review after payment). If a paid application is NOT approved, the applicant automatically receives 2 application credits valid for 30 days (not retained on approved applications). Optional holding deposit is 100% credited to move-in costs and 100% refundable at any time prior to lease signing (refunds are processed within 24 hours).',
    '- On TikTok / social post inquiries: note homes move fast and ask for a screenshot if unclear, then ask only missing criteria.',
    '- On eviction/credit concerns: reassure warmly that each application is reviewed as a whole with no rigid minimum credit score.',
    '- On completed criteria: use the trust line that we verify availability first so they only see homes that are actually open.',
    '- Return ONLY the single ready-to-send SMS text (English).',
    Array.isArray(learnedRules) && learnedRules.length > 0 ? 'Operator permanent rules (MUST obey): ' + learnedRules.map((r) => r.rule_text).join(' | ') : '',
  ].filter(Boolean).join('\n');
  const known = [
    customer?.target_city ? 'City: ' + customer.target_city : '',
    customer?.target_beds ? 'Beds: ' + customer.target_beds : '',
    customer?.max_budget ? 'Max budget: $' + customer.max_budget : '',
    customer?.move_in_date || customer?.target_move_in_date ? 'Move-in: ' + (customer.move_in_date || customer.target_move_in_date) : '',
    customer?.eviction_history ? 'Rental history note: ' + customer.eviction_history : '',
    customer?.has_pets ? 'Pets: ' + (customer.pet_details || 'yes') : '',
  ].filter(Boolean).join(' | ');
  const userPrompt = [
    'Client message: ' + incomingMessage,
    known ? 'Already known (DO NOT re-ask): ' + known : '',
    operatorNotes ? 'Owner guidance (MUST honor): ' + operatorNotes : '',
    'Suggested draft: ' + draftText,
  ].filter(Boolean).join('\n');
  try {
    const gOut = await callGeminiWithPool(env, {
      systemInstruction: sysPrompt,
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      temperature: 0.3,
      maxOutputTokens: 280,
      timeoutMs: 6500,
    });
    return gOut.ok && gOut.text ? gOut.text : null;
  } catch (_) {
    return null;
  }
}

export async function generateReply(env, {
  customerId,
  incomingMessage,
  operatorNotes = '',
  targetLanguage = '',
  targetLanguageLabel = '',
  detectedEnglish = '',
} = {}) {
  if (!customerId) throw new Error('customerId is required');
  const customer = await getCustomer(env, customerId);
  if (!customer) throw new Error(`Customer not found for id: ${customerId}`);
  const cleanIncoming = stripGoogleVoiceBoilerplate(incomingMessage);
  const [policies, learnedRules] = await Promise.all([getPolicies(env), listLearnedRules(env)]);

  let langCode = String(targetLanguage || '').trim().toLowerCase();
  let langLabel = String(targetLanguageLabel || '').trim();
  let englishIncoming = String(detectedEnglish || '').trim();

  if (!langCode) {
    const det = await detectAndTranslateToEnglish(env, cleanIncoming);
    if (!det.isEnglish) {
      langCode = det.languageCode;
      langLabel = det.languageLabel;
      englishIncoming = det.englishText;
    } else {
      const pref = getCustomerPreferredLanguage(customer.messages, customer);
      if (pref) {
        langCode = pref.code;
        langLabel = pref.label;
      }
    }
  }
  if (!langCode) langCode = 'en';
  if (!langLabel) langLabel = langCode === 'es' ? 'Spanish' : (langCode === 'en' ? 'English' : langCode.toUpperCase());

  const messageForAnalysis = englishIncoming || cleanIncoming;
  const preferenceUpdates = {
    ...extractPreferenceUpdates(cleanIncoming),
    ...(englishIncoming ? extractPreferenceUpdates(englishIncoming) : {}),
  };
  const result = generateDomainFallbackResponse({
    customer,
    incomingMessage: messageForAnalysis,
    policies,
    detectedUpdates: preferenceUpdates,
  });

  const cleanText = (txt) => scrubClientCopy(String(txt || '')).replace(/\s{2,}/g, ' ').trim();
  const cleanNote = String(operatorNotes || '').trim();
  let englishDraft = cleanText(result.primary);
  if (cleanNote) {
    englishDraft = cleanText(`${englishDraft} ${cleanNote}`);
  }
  let modelUsed = 'csr-template-engine (2027-01-01)';
  const geminiPolished = await tryGeminiPolish(env, {
    draftText: englishDraft,
    customer,
    incomingMessage: messageForAnalysis,
    operatorNotes: cleanNote,
    policies,
    learnedRules,
  });
  if (geminiPolished) {
    englishDraft = cleanText(geminiPolished);
    modelUsed = 'gemini-3.5-flash-lite';
  }

  let sendDraft = englishDraft;
  let translatedOk = false;
  if (langCode !== 'en') {
    const tr = await translateEnglishReply(env, {
      englishText: englishDraft,
      targetLanguageCode: langCode,
      targetLanguageLabel: langLabel,
    });
    if (tr.ok && tr.translatedText) {
      sendDraft = tr.translatedText;
      translatedOk = true;
    }
  }

  return {
    success: true,
    customerId: customer.id,
    draftText: sendDraft,
    englishText: englishDraft,
    translatedText: langCode !== 'en' ? sendDraft : null,
    targetLanguage: langCode,
    languageLabel: langLabel,
    isBilingual: langCode !== 'en' && translatedOk,
    detectedLanguage: langCode,
    detectedLanguageLabel: langLabel,
    englishTranslation: langCode !== 'en' ? (englishIncoming || null) : null,
    stage: result.stage,
    options: result.options.map((o, idx) => ({
      ...o,
      text: idx === 0 ? sendDraft : cleanText(o.text),
    })),
    modelUsed,
    detectedUpdates: preferenceUpdates,
    hasDetectedUpdates: Object.keys(preferenceUpdates).length > 0,
  };
}

export async function ingestExternalInquiry(
  env,
  payload = {},
  { deferEffects = false, waitUntil = null, suppressPush = false } = {},
) {
  const rawBodyText = stripGoogleVoiceBoilerplate(payload.body_text || payload.message || payload.text || '');
  if (!rawBodyText) throw new Error('body_text is required');
  const extMsgId = payload.external_message_id ? String(payload.external_message_id).trim().slice(0, 180) : null;
  const channel = String(payload.channel || 'google_voice').trim().slice(0, 40) || 'google_voice';
  const fromName = payload.from_name ? String(payload.from_name).trim().slice(0, 120) : null;
  const fromEmail = payload.from_email ? String(payload.from_email).trim().slice(0, 160) : null;
  const phone = payload.phone ? String(payload.phone).replace(/[^0-9+()\-\s]/g, '').trim().slice(0, 40) : null;
  const digits = String(phone || '').replace(/\D/g, '');
  const phoneLast4 = payload.phone_last4
    ? String(payload.phone_last4).replace(/\D/g, '').slice(-4)
    : (digits.length >= 4 ? digits.slice(-4) : null);

  // Fast idempotency check so retries/bursts never duplicate messages
  if (extMsgId) {
    const dupRes = await sbFetch(env, `/rest/v1/inquiries?external_message_id=eq.${encodeURIComponent(extMsgId)}&select=id,customer_id&limit=1`);
    if (dupRes.ok) {
      const dupRows = await dupRes.json().catch(() => []);
      if (Array.isArray(dupRows) && dupRows.length > 0) {
        return { ok: true, deduplicated: true, inquiry_id: dupRows[0].id, customer_id: dupRows[0].customer_id };
      }
    }
  }

  const phoneE164 = normalizePhoneE164(phone);
  const emailLower = fromEmail ? fromEmail.toLowerCase() : null;
  const threadKey = phoneE164 ? `gv:${phoneE164}` : (emailLower ? `em:${emailLower}` : null);
  let customer = null;
  if (threadKey) {
    const tkRes = await sbFetch(env, `/rest/v1/customer_profiles?external_thread_key=eq.${encodeURIComponent(threadKey)}&select=*&limit=1`);
    if (tkRes.ok) {
      const tkRows = await tkRes.json().catch(() => []);
      if (Array.isArray(tkRows) && tkRows.length > 0) customer = normalizeCustomerRow(tkRows[0]);
    }
  }

  const extracted = extractPreferenceUpdates(rawBodyText);
  const idHint = extractIdentityHint(rawBodyText);
  const bestName = fromName && !/^GV\s*#/i.test(fromName) ? fromName : (idHint.name || fromName);
  const bestLast4 = phoneLast4 || idHint.phone_last4 || null;
  const nextStage = extracted.move_in_window && ['45_60_days', '60_plus_days'].includes(extracted.move_in_window)
    ? 'future_followup'
    : 'csr_pending_reply';

  if (!customer) {
    customer = await createCustomer(env, {
      alias: bestName || (bestLast4 ? `GV #${bestLast4}` : 'Inbound Lead'),
      full_name: bestName || null,
      phone_last4: bestLast4,
      contact_info: phone || fromEmail || null,
      phone_e164: phoneE164,
      email_lower: emailLower,
      source_channel: channel,
      external_thread_key: threadKey,
      curation_stage: nextStage,
      ...extracted,
    });
  } else {
    customer = await updateCustomer(env, customer.id, {
      ...extracted,
      curation_stage: nextStage,
      ...(!customer.full_name && bestName ? { full_name: bestName } : {}),
      ...(!customer.phone_last4 && bestLast4 ? { phone_last4: bestLast4 } : {}),
      ...(phone || fromEmail ? { contact_info: phone || fromEmail } : {}),
      ...(phoneE164 ? { phone_e164: phoneE164 } : {}),
      ...(emailLower ? { email_lower: emailLower } : {}),
    });
  }

  const direction = String(payload.direction || 'inbound').trim().toLowerCase() === 'outbound' ? 'outbound' : 'inbound';
  if (direction === 'outbound') {
    const outMeta = {
      external_message_id: extMsgId,
      subject: payload.subject || null,
      received_at: payload.received_at || null,
      source: 'gv_email_reply',
    };
    const [inqRes, outRow] = await Promise.all([
      sbFetch(env, '/rest/v1/inquiries', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          tenant_name: fromName || customer.alias || 'Inbound Prospect',
          tenant_email: fromEmail || (phoneLast4 ? `gv-${phoneLast4}@inbound.local` : 'inbound@voice.local'),
          tenant_phone: phone || null,
          message: ('[Replied] ' + rawBodyText).slice(0, 1500),
          source_channel: channel,
          external_message_id: extMsgId,
          customer_id: customer.id,
          read: true,
        }),
      }),
      addMessage(env, customer.id, {
        sender: 'staff',
        message_text: rawBodyText,
        channel,
        status: 'sent',
        metadata: outMeta,
      }),
    ]);
    void inqRes;
    return {
      ok: true,
      queued: false,
      deduplicated: false,
      direction: 'outbound',
      customer_id: customer.id,
      message_id: outRow?.id || null,
      marked_replied: true,
    };
  }

  // Persist inquiry (dedup anchor) + incoming conversation row immediately
  const baseMsgMeta = {
    external_message_id: extMsgId,
    subject: payload.subject || null,
    received_at: payload.received_at || null,
  };
  const [inqRes, incomingRow] = await Promise.all([
    sbFetch(env, '/rest/v1/inquiries', {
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
    }),
    addMessage(env, customer.id, {
      sender: 'customer',
      message_text: rawBodyText,
      channel,
      status: 'received',
      metadata: baseMsgMeta,
    }),
  ]);
  const inqRows = inqRes.ok ? await inqRes.json().catch(() => []) : [];
  const inquiryId = Array.isArray(inqRows) && inqRows[0]?.id ? inqRows[0].id : null;

  const runEffects = async () => {
    const det = await detectAndTranslateToEnglish(env, rawBodyText).catch(() => ({
      isEnglish: true, languageCode: 'en', languageLabel: 'English', englishText: rawBodyText,
    }));
    let targetLang = 'en';
    let targetLabel = 'English';
    let detectedEn = '';
    if (!det.isEnglish) {
      targetLang = det.languageCode;
      targetLabel = det.languageLabel;
      detectedEn = det.englishText;
      if (incomingRow?.id) {
        await updateMessage(env, customer.id, incomingRow.id, {
          metadata: {
            ...baseMsgMeta,
            detected_language: targetLang,
            language_label: targetLabel,
            english_translation: detectedEn,
          },
        }).catch(() => {});
      }
      const enExtracted = extractPreferenceUpdates(detectedEn);
      const enHint = extractIdentityHint(detectedEn);
      const patch = {
        ...enExtracted,
        ...(!customer.full_name && enHint.name ? { full_name: enHint.name } : {}),
        ...(!customer.phone_last4 && enHint.phone_last4 ? { phone_last4: enHint.phone_last4 } : {}),
      };
      if (Object.keys(patch).length > 0) {
        await updateCustomer(env, customer.id, patch).catch(() => {});
      }
    }
    const out = await generateReply(env, {
      customerId: customer.id,
      incomingMessage: rawBodyText,
      targetLanguage: targetLang,
      targetLanguageLabel: targetLabel,
      detectedEnglish: detectedEn,
    }).catch(() => null);
    if (out?.draftText) {
      const draftMeta = {
        modelUsed: out.modelUsed || 'gemini',
        source: 'auto_inbound',
        ...(out.targetLanguage && out.targetLanguage !== 'en' ? {
          target_language: out.targetLanguage,
          language_label: out.languageLabel,
          english_text: out.englishText,
        } : {}),
      };
      await addMessage(env, customer.id, {
        sender: 'assistant',
        message_text: out.draftText,
        channel,
        status: 'draft',
        metadata: draftMeta,
      }).catch(() => {});
    }
    // Auto-enqueue catalog match / Zillow scrape whenever 4/4 criteria are complete
    const refreshedCustomer = await getCustomer(env, customer.id).catch(() => customer);
    await maybeAutoEnqueueCuration(env, refreshedCustomer || customer, waitUntil, { auto: true, awaitResult: true }).catch(() => {});
    // Calm smart reminder: wait until draft + translation are saved, then send ONE grouped summary
    if (!suppressPush) {
      await evaluateAndSendSmartReminder(env, { reason: 'draft_ready' }).catch(() => {});
    }
    return out;
  };

  if (deferEffects && typeof waitUntil === 'function') {
    waitUntil(runEffects());
    return {
      ok: true,
      queued: true,
      deduplicated: false,
      customer_id: customer.id,
      inquiry_id: inquiryId,
      curation_stage: nextStage,
      detectedUpdates: extracted,
    };
  }
  const replyDraft = await runEffects();
  return {
    ok: true,
    queued: false,
    deduplicated: false,
    customer_id: customer.id,
    inquiry_id: inquiryId,
    curation_stage: nextStage,
    detectedUpdates: extracted,
    detected_language: replyDraft?.detectedLanguage || 'en',
    language_label: replyDraft?.detectedLanguageLabel || 'English',
    english_translation: replyDraft?.englishTranslation || null,
    draftReply: replyDraft,
  };
}

export async function ingestExternalInquiryBatch(
  env,
  messages = [],
  { deferEffects = true, waitUntil = null } = {},
) {
  const list = Array.isArray(messages) ? messages.slice(0, 30) : [];
  if (!list.length) throw new Error('messages array is empty');

  const results = [];
  const suppressIndividualPush = list.length > 2;
  const CHUNK_SIZE = 5;

  for (let i = 0; i < list.length; i += CHUNK_SIZE) {
    const chunk = list.slice(i, i + CHUNK_SIZE);
    const settled = await Promise.allSettled(
      chunk.map((item) =>
        ingestExternalInquiry(env, item, {
          deferEffects,
          waitUntil,
          suppressPush: suppressIndividualPush,
        }),
      ),
    );
    for (const s of settled) {
      if (s.status === 'fulfilled') results.push(s.value);
      else results.push({ ok: false, error: s.reason?.message || 'ingest_failed' });
    }
  }

  const created = results.filter((r) => r.ok && !r.deduplicated);
  const deduplicated = results.filter((r) => r.ok && r.deduplicated).length;
  const failed = results.filter((r) => !r.ok).length;

  // Calm smart summary reminder (respects quiet hours, cooldown, and deduplication)
  if (suppressIndividualPush && created.length > 0) {
    const remPromise = evaluateAndSendSmartReminder(env, { reason: 'draft_ready' }).catch(() => {});
    if (deferEffects && typeof waitUntil === 'function') waitUntil(remPromise);
    else await remPromise;
  }

  return {
    ok: failed === 0 || created.length > 0 || deduplicated > 0,
    total: list.length,
    ingested: created.length,
    deduplicated,
    failed,
    queued: Boolean(deferEffects && typeof waitUntil === 'function'),
    results,
  };
}

export async function verifyAssistantAccess(request, env, allowInboundSecret = false) {
  const { url, serviceKey } = getSupabaseConfig(env);
  const authHeader = request.headers.get('authorization') || '';
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = m ? m[1].trim() : '';

  if (allowInboundSecret) {
    const relaySecret = String(env.GV_INBOUND_SECRET || env.GAS_RELAY_SECRET || env.SHORTCUT_IMPORT_SECRET || '').trim();
    const hdrSecret = String(
      request.headers.get('x-inbound-secret') ||
      request.headers.get('x-import-secret') ||
      ''
    ).trim();
    if (relaySecret && hdrSecret && constantTimeEqual(relaySecret, hdrSecret)) {
      return { ok: true, actor: 'inbound_relay' };
    }
  }

  if (!token) {
    return { ok: false, status: 401, error: 'admin_auth_required' };
  }
  if (serviceKey && constantTimeEqual(token, serviceKey)) {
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
        return { ok: true, actor: user.email || user.id, userId: user.id };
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


// ============================================================================
// Mobile Copilot — Learned AI Rules, AI Coach, Voice Notes, Delta Sync & Web Push
// ============================================================================

export async function listLearnedRules(env) {
  try {
    const res = await sbFetch(
      env,
      '/rest/v1/assistant_rule_feedback?active=eq.true&order=created_at.desc&limit=50',
    );
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      return Array.isArray(rows) ? rows : [];
    }
  } catch (_) {}
  return [];
}

export async function saveLearnedRule(env, { rule_text, category = 'general', example_before = null, example_after = null, created_by = 'operator' }) {
  const clean = String(rule_text || '').trim();
  if (!clean) throw new Error('rule_text is required');
  const res = await sbFetch(env, '/rest/v1/assistant_rule_feedback', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      rule_text: clean,
      category: String(category || 'general').trim().slice(0, 40),
      example_before: example_before ? String(example_before).slice(0, 600) : null,
      example_after: example_after ? String(example_after).slice(0, 600) : null,
      active: true,
      created_by: String(created_by || 'operator').slice(0, 80),
      updated_at: new Date().toISOString(),
    }),
  });
  const rows = res.ok ? await res.json().catch(() => []) : [];
  if (!res.ok) throw new Error('Failed to save learned rule');
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

export async function deleteLearnedRule(env, ruleId) {
  if (!ruleId) throw new Error('rule_id is required');
  const res = await sbFetch(env, '/rest/v1/assistant_rule_feedback?id=eq.' + encodeURIComponent(ruleId), {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ active: false, updated_at: new Date().toISOString() }),
  });
  return res.ok;
}

const PRESET_INSTRUCTIONS = {
  warmer: 'Make this reply warmer, calmer, and more encouraging while staying concise and clear.',
  shorter: 'Condense this reply under 240 characters while keeping every key detail crisp and polite.',
  eviction_friendly: 'Reassure the applicant calmly that we focus on practical, second-chance rental options and individualized review without making approval guarantees.',
  payment_reassure: 'Calmly reassure them that once they submit their application, our coordinator confirms their Application ID, shares official payment options, and issues a numbered PDF receipt with QR verification.',
  push_apply: 'Encourage them cleanly to submit their application through the property page on choice-properties-site.pages.dev (noting the $50 per-adult fee with 30-day credit protection if not approved).',
  push_curated: 'Invite them warmly to review their curated home options and reply with their top 1 or 2 favorites so we can coordinate the next step.',
};

export async function coachDraft(env, {
  customerId,
  currentDraft = '',
  instruction = '',
  preset = '',
  saveRule = false,
  ruleCategory = 'tone',
  actor = 'operator',
}) {
  if (!customerId) throw new Error('customerId is required');
  const [customer, policies, learnedRules] = await Promise.all([
    getCustomer(env, customerId),
    getPolicies(env),
    listLearnedRules(env),
  ]);
  if (!customer) throw new Error('Customer not found');

  const presetInstr = preset ? (PRESET_INSTRUCTIONS[preset] || '') : '';
  const customInstr = String(instruction || '').trim();
  const combinedInstruction = [presetInstr, customInstr].filter(Boolean).join(' ');
  if (!combinedInstruction) {
    throw new Error('instruction or preset is required');
  }

  let savedRule = null;
  if (saveRule && customInstr) {
    savedRule = await saveLearnedRule(env, {
      rule_text: customInstr,
      category: ruleCategory || 'general',
      example_before: currentDraft || null,
      created_by: actor,
    });
  }

  const recentMsgs = Array.isArray(customer.messages) ? customer.messages.slice(-6) : [];
  const lastCustomerMsg = [...recentMsgs].reverse().find((m) => m.sender === 'customer')?.message_text || '';
  const baseDraft = String(currentDraft || '').trim() || (
    await generateReply(env, { customerId, incomingMessage: lastCustomerMsg || 'Checking in', operatorNotes: combinedInstruction })
  ).draftText;

  const activeRulesList = savedRule ? [savedRule, ...learnedRules] : learnedRules;
  const apiKey = String(env?.GEMINI_API_KEY || '').trim();
  const deterministicTwist = (draft) => {
    let d = String(draft || '').trim();
    if (preset === 'warmer') {
      d = d.replace(/^Hi!?\s*/i, 'Hi there! ') + ' Happy to walk through any questions with you at your own pace.';
    } else if (preset === 'shorter') {
      d = d.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').slice(0, 235).trim();
    } else if (preset === 'eviction_friendly') {
      d += ' We focus on practical, second-chance rental options and review your complete file holistically.';
    } else if (preset === 'payment_reassure') {
      d += ' Once submitted, our team confirms your Application ID directly, shares your preferred payment option, and issues an official numbered PDF receipt with QR verification.';
    } else if (preset === 'push_apply') {
      d += ' When ready, submit your application right from the listing page on https://choice-properties-site.pages.dev ($50 per adult, with 30-day credit protection if not approved).';
    } else if (preset === 'push_curated') {
      d += ' Take a look at your curated home link and reply with your top 1 or 2 favorites so we can set up the next step.';
    }
    if (customInstr && !preset) {
      d = d + ' (' + customInstr + ')';
    }
    return scrubClientCopy(d).replace(/\s{2,}/g, ' ').trim();
  };
  let finalDraft = baseDraft;
  let modelUsed = 'deterministic-coach-fallback';

  {
    const sysPrompt = [
      'You are the Choice Properties Leasing Copilot AI editor.',
      'Rewrite the coordinator reply strictly following the OPERATOR_TWIST_INSTRUCTION and all LEARNED_RULES.',
      'Rules: plain text only (zero markdown/asterisks/bullets), under 480 characters, calm and helpful.',
      'Never mention AI, bots, Zillow, Section 8/vouchers, credit score cutoffs, 3x income rules, or security deposit dollar amounts.',
      'If payments are mentioned, keep it calm and reassuring: coordinator confirms their Application ID, shares their preferred payment option, and issues an official numbered PDF receipt with QR verification. Never say no fixed account, gift cards, or crypto.',
      activeRulesList.length > 0 ? 'LEARNED_RULES: ' + activeRulesList.map((r) => '- ' + r.rule_text).join(' ') : '',
    ].filter(Boolean).join(' ');

    const userPrompt = [
      'CLIENT MEMORY: ' + JSON.stringify({
        name: customer.full_name || customer.alias,
        city: customer.target_city,
        beds: customer.target_beds,
        budget: customer.max_budget,
        client_cue: customer.client_cue,
        credit_concerns: customer.credit_concerns,
        eviction_history: customer.eviction_history,
        linked_app_id: customer.linked_app_id,
      }),
      recentMsgs.length ? 'RECENT CHAT:\n' + recentMsgs.map((m) => m.sender + ': ' + m.message_text).join('\n') : '',
      'CURRENT DRAFT: ' + baseDraft,
      'OPERATOR_TWIST_INSTRUCTION: ' + combinedInstruction,
      'Return ONLY the updated plain-text message ready to paste into Google Voice.',
    ].filter(Boolean).join('\n\n');

    try {
      const gOut = await callGeminiWithPool(env, {
        systemInstruction: sysPrompt,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        temperature: 0.35,
        maxOutputTokens: 520,
        timeoutMs: 8000,
      });
      if (gOut.ok && gOut.text) {
        finalDraft = scrubClientCopy(gOut.text).replace(/\s{2,}/g, ' ').trim();
        modelUsed = gOut.model || 'gemini-pool';
      }
    } catch (_) {}
  }

  if (modelUsed === 'deterministic-coach-fallback') {
    finalDraft = deterministicTwist(baseDraft);
  }
  return {
    ok: true,
    customerId,
    draftText: finalDraft,
    modelUsed,
    savedRule,
    rulesAppliedCount: activeRulesList.length,
  };
}

export async function extractAndSaveVoiceNote(env, { customerId, noteText, author = 'Operator (iPhone)' }) {
  if (!customerId) throw new Error('customerId is required');
  const cleanNote = String(noteText || '').trim();
  if (!cleanNote) throw new Error('note_text is required');

  const note = await addNote(env, customerId, { note_text: cleanNote, author });
  const extracted = extractPreferenceUpdates(cleanNote);
  if (/eviction|broken lease|2nd chance|second chance/i.test(cleanNote)) {
    extracted.client_cue = 'eviction_friendly';
  } else if (/voucher|section 8|budget|tight/i.test(cleanNote)) {
    extracted.client_cue = 'simpler_upkeep';
  } else if (/low deposit|move[- ]in cost|low upfront/i.test(cleanNote)) {
    extracted.client_cue = 'low_upfront';
  } else if (/credit/i.test(cleanNote)) {
    extracted.client_cue = extracted.client_cue || 'credit_building';
  }

  let updatedCustomer = null;
  if (Object.keys(extracted).length > 0) {
    updatedCustomer = await updateCustomer(env, customerId, extracted);
  }
  return { ok: true, note, detectedUpdates: extracted, customer: updatedCustomer };
}

export async function getMobileCopilotSync(env, { since = null, limit = 80, source = 'google_voice', skipExternalSync = false } = {}) {
  const cleanSource = String(source || 'google_voice').trim().toLowerCase() || 'google_voice';
  // Only run external website/application sync when explicitly requested (source=all).
  // Mobile triage defaults strictly to Google Voice inquiries for minimal payload and zero clutter.
  if (cleanSource === 'all' && !skipExternalSync) {
    await sbFetch(env, '/rest/v1/rpc/copilot_sync_external_records', { method: 'POST', body: '{}' }).catch(() => {});
  }
  const [snapRes, curRes, rules, reminderSettings] = await Promise.all([
    sbFetch(env, '/rest/v1/rpc/copilot_priority_snapshot', {
      method: 'POST',
      body: JSON.stringify({
        p_limit: Math.min(Math.max(Number(limit) || 80, 10), 200),
        p_source: cleanSource,
      }),
    }),
    sbFetch(
      env,
      '/rest/v1/client_curation_queue?select=id,customer_id,status,target_city,target_state,target_beds,publish_max_rent,verified_available_count,share_url,draft_client_message,last_error,created_at,updated_at&order=updated_at.desc&limit=30',
    ),
    listLearnedRules(env),
    getReminderSettings(env).catch(() => null),
  ]);
  const clientsRaw = snapRes.ok ? await snapRes.json().catch(() => []) : [];
  const clients = Array.isArray(clientsRaw) ? clientsRaw : [];
  const curationsRaw = curRes.ok ? await curRes.json().catch(() => []) : [];
  const curations = Array.isArray(curationsRaw) ? curationsRaw : [];

  // Fetch recent messages ONLY for the synced Google Voice customer IDs (keeps payload tiny)
  let recentMessages = [];
  if (clients.length > 0) {
    const idList = clients.slice(0, 60).map((c) => c.id).filter(Boolean);
    if (idList.length > 0) {
      let msgUrl = '/rest/v1/customer_conversations?select=id,customer_id,channel,sender,message_text,status,metadata,created_at&customer_id=in.(' + idList.map(encodeURIComponent).join(',') + ')';
      if (since) {
        msgUrl += '&created_at=gt.' + encodeURIComponent(since) + '&order=created_at.asc&limit=100';
      } else {
        msgUrl += '&order=created_at.desc&limit=240';
      }
      const msgRes = await sbFetch(env, msgUrl).catch(() => null);
      if (msgRes && msgRes.ok) {
        const raw = await msgRes.json().catch(() => []);
        recentMessages = Array.isArray(raw) ? raw : [];
      }
    }
  }

  const counts = {
    total_clients: clients.length,
    needs_reply: clients.filter((c) => c.triage_status === 'needs_reply').length,
    draft_ready: clients.filter((c) => c.triage_status === 'draft_ready').length,
    queue_total: clients.filter((c) => c.triage_status === 'needs_reply' || c.triage_status === 'draft_ready' || c.needs_reply).length,
    done: clients.filter((c) => c.triage_status === 'done').length,
    curation_ready: curations.filter((c) => c.status === 'pending_approval').length,
  };

  return {
    ok: true,
    source: cleanSource,
    server_time: new Date().toISOString(),
    delta: Boolean(since),
    vapid_public_key: String(env?.VAPID_PUBLIC_KEY || '').trim() || null,
    counts,
    clients,
    curations,
    rules,
    reminder_settings: reminderSettings,
    recent_messages: recentMessages,
  };
}

export async function subscribeCopilotPush(env, { userId = null, subscription, deviceLabel = 'iPhone Copilot' }) {
  const endpoint = String(subscription?.endpoint || '').trim();
  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();
  if (!endpoint || !p256dh || !auth) {
    throw new Error('Valid push subscription endpoint and keys (p256dh, auth) are required');
  }
  const nowIso = new Date().toISOString();
  const res = await sbFetch(env, '/rest/v1/copilot_push_subscriptions?on_conflict=endpoint', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify({
      user_id: userId,
      endpoint,
      p256dh,
      auth,
      device_label: String(deviceLabel || 'iPhone Copilot').slice(0, 80),
      enabled: true,
      last_error: null,
      updated_at: nowIso,
    }),
  });
  const rows = res.ok ? await res.json().catch(() => []) : [];
  if (!res.ok) throw new Error('Failed to store push subscription');
  return Array.isArray(rows) && rows[0] ? rows[0] : { endpoint };
}

export async function dispatchCopilotWebPush(env, { title, body, url = '/copilot/', tag = 'choice-copilot', customerId = null }) {
  if (!String(env?.VAPID_PUBLIC_KEY || '').trim() || !String(env?.VAPID_PRIVATE_KEY || '').trim()) {
    return { ok: false, skipped: true, reason: 'vapid_not_configured', sent: 0 };
  }
  const subRes = await sbFetch(env, '/rest/v1/copilot_push_subscriptions?enabled=eq.true&select=*');
  if (!subRes.ok) return { ok: false, sent: 0 };
  const subs = await subRes.json().catch(() => []);
  if (!Array.isArray(subs) || subs.length === 0) return { ok: true, sent: 0, reason: 'no_subscribers' };

  let sent = 0;
  let disabled = 0;
  const nowIso = new Date().toISOString();
  for (const sub of subs) {
    try {
      const r = await sendWebPushNotification(env, sub, {
        title: title || 'Choice Copilot',
        body: body || 'New pending update ready for your review.',
        url,
        tag,
        customerId,
        timestamp: Date.now(),
      });
      if (r.ok) {
        sent++;
        await sbFetch(env, '/rest/v1/copilot_push_subscriptions?id=eq.' + encodeURIComponent(sub.id), {
          method: 'PATCH',
          body: JSON.stringify({ last_pushed_at: nowIso, last_error: null, updated_at: nowIso }),
        }).catch(() => {});
      } else if (r.gone) {
        disabled++;
        await sbFetch(env, '/rest/v1/copilot_push_subscriptions?id=eq.' + encodeURIComponent(sub.id), {
          method: 'PATCH',
          body: JSON.stringify({ enabled: false, last_error: 'HTTP ' + r.status + ' gone', updated_at: nowIso }),
        }).catch(() => {});
      } else if (!r.skipped) {
        await sbFetch(env, '/rest/v1/copilot_push_subscriptions?id=eq.' + encodeURIComponent(sub.id), {
          method: 'PATCH',
          body: JSON.stringify({ last_error: String(r.error || r.status || 'push_failed').slice(0, 200), updated_at: nowIso }),
        }).catch(() => {});
      }
    } catch (_) {}
  }
  return { ok: true, sent, disabled, total: subs.length };
}


export async function dismissCustomerThread(env, customerId) {
  if (!customerId) throw new Error('customerId is required');
  const nowIso = new Date().toISOString();
  // Mark customer-sent pending messages dismissed + any linked website inquiries read
  const msgRes = await sbFetch(
    env,
    '/rest/v1/customer_conversations?customer_id=eq.' + encodeURIComponent(customerId) + '&sender=eq.customer&status=eq.received',
    {
      method: 'PATCH',
      body: JSON.stringify({ status: 'dismissed' }),
    },
  );
  await sbFetch(
    env,
    '/rest/v1/inquiries?customer_id=eq.' + encodeURIComponent(customerId) + '&read=eq.false',
    {
      method: 'PATCH',
      body: JSON.stringify({ read: true }),
    },
  ).catch(() => {});
  await sbFetch(
    env,
    '/rest/v1/customer_profiles?id=eq.' + encodeURIComponent(customerId),
    {
      method: 'PATCH',
      body: JSON.stringify({ updated_at: nowIso }),
    },
  ).catch(() => {});
  return { ok: msgRes.ok };
}

export async function archiveOldMessages(env, hours = 24) {
  const safeHours = Math.max(1, Math.min(Number(hours) || 24, 720));
  const res = await sbFetch(env, '/rest/v1/rpc/copilot_archive_old_messages', {
    method: 'POST',
    body: JSON.stringify({ p_hours: safeHours }),
  });
  const data = res.ok ? await res.json().catch(() => null) : null;
  if (!res.ok) throw new Error('Could not archive old messages');
  return data || { ok: true, hours: safeHours, archived_messages: 0 };
}

export async function reopenCustomerThread(env, customerId) {
  if (!customerId) throw new Error('customerId is required');
  const nowIso = new Date().toISOString();
  // Find latest customer message and reopen it back into the active triage queue
  const latestRes = await sbFetch(
    env,
    '/rest/v1/customer_conversations?select=id&customer_id=eq.' + encodeURIComponent(customerId) + '&sender=eq.customer&order=created_at.desc&limit=1',
  );
  const latestRows = latestRes.ok ? await latestRes.json().catch(() => []) : [];
  const latestId = latestRows?.[0]?.id;
  if (latestId) {
    await sbFetch(
      env,
      '/rest/v1/customer_conversations?id=eq.' + encodeURIComponent(latestId),
      { method: 'PATCH', body: JSON.stringify({ status: 'received' }) },
    );
  }
  await sbFetch(
    env,
    '/rest/v1/customer_profiles?id=eq.' + encodeURIComponent(customerId),
    { method: 'PATCH', body: JSON.stringify({ updated_at: nowIso }) },
  ).catch(() => {});
  return { ok: true, reopened: Boolean(latestId) };
}

const DEFAULT_REMINDER_SETTINGS = {
  id: 'default',
  enabled: true,
  nudge_after_minutes: 30,
  cooldown_minutes: 15,
  quiet_hours_enabled: true,
  quiet_start_hour: 22,
  quiet_end_hour: 8,
  timezone: 'America/Chicago',
  notify_drafts: true,
  notify_unreplied: true,
  notify_batches: true,
  auto_scrape_enabled: false,
  auto_scrape_target_count: 10,
  auto_scrape_cooldown_hours: 24,
  auto_scrape_daily_usd_cap: 5.0,
  watermark_guard_enabled: false,
  watermark_strict_mode: 'strip_or_reject',
  last_sent_at: null,
  last_signature: null,
  last_summary: null,
};

function getHourInTimezone(date, timeZone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'America/Chicago',
      hour: 'numeric',
      hour12: false,
    });
    const h = Number(fmt.format(date));
    return Number.isFinite(h) ? (h % 24) : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

function isQuietHoursNow(settings, nowDate = new Date()) {
  if (!settings?.quiet_hours_enabled) return false;
  const start = Number(settings.quiet_start_hour ?? 22);
  const end = Number(settings.quiet_end_hour ?? 8);
  if (start === end) return false;
  const hr = getHourInTimezone(nowDate, settings.timezone);
  if (start > end) {
    // Overnight window, e.g. 22:00 -> 08:00
    return hr >= start || hr < end;
  }
  return hr >= start && hr < end;
}

export async function getReminderSettings(env) {
  const res = await sbFetch(env, '/rest/v1/copilot_reminder_state?id=eq.default&limit=1');
  if (!res.ok) return { ...DEFAULT_REMINDER_SETTINGS };
  const rows = await res.json().catch(() => []);
  return rows?.[0] ? { ...DEFAULT_REMINDER_SETTINGS, ...rows[0] } : { ...DEFAULT_REMINDER_SETTINGS };
}

export async function updateReminderSettings(env, patch = {}) {
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  const safe = { updated_at: new Date().toISOString() };
  if (typeof patch.enabled === 'boolean') safe.enabled = patch.enabled;
  if (patch.nudge_after_minutes !== undefined) safe.nudge_after_minutes = clamp(patch.nudge_after_minutes, 5, 1440, 30);
  if (patch.cooldown_minutes !== undefined) safe.cooldown_minutes = clamp(patch.cooldown_minutes, 5, 240, 15);
  if (typeof patch.quiet_hours_enabled === 'boolean') safe.quiet_hours_enabled = patch.quiet_hours_enabled;
  if (patch.quiet_start_hour !== undefined) safe.quiet_start_hour = clamp(patch.quiet_start_hour, 0, 23, 22);
  if (patch.quiet_end_hour !== undefined) safe.quiet_end_hour = clamp(patch.quiet_end_hour, 0, 23, 8);
  if (typeof patch.timezone === 'string' && patch.timezone.trim()) safe.timezone = patch.timezone.trim().slice(0, 60);
  if (typeof patch.notify_drafts === 'boolean') safe.notify_drafts = patch.notify_drafts;
  if (typeof patch.notify_unreplied === 'boolean') safe.notify_unreplied = patch.notify_unreplied;
  if (typeof patch.notify_batches === 'boolean') safe.notify_batches = patch.notify_batches;
  if (typeof patch.auto_scrape_enabled === 'boolean') safe.auto_scrape_enabled = patch.auto_scrape_enabled;
  if (patch.auto_scrape_target_count !== undefined) safe.auto_scrape_target_count = clamp(patch.auto_scrape_target_count, 4, 20, 10);
  if (patch.auto_scrape_cooldown_hours !== undefined) safe.auto_scrape_cooldown_hours = clamp(patch.auto_scrape_cooldown_hours, 1, 168, 24);
  if (patch.auto_scrape_daily_usd_cap !== undefined) {
    const cap = Number(patch.auto_scrape_daily_usd_cap);
    if (Number.isFinite(cap)) safe.auto_scrape_daily_usd_cap = Math.min(100, Math.max(0.5, Number(cap.toFixed(2))));
  }
  if (typeof patch.watermark_guard_enabled === 'boolean') safe.watermark_guard_enabled = patch.watermark_guard_enabled;
  if (patch.watermark_strict_mode === 'strip_or_reject' || patch.watermark_strict_mode === 'reject_any') {
    safe.watermark_strict_mode = patch.watermark_strict_mode;
  }

  const res = await sbFetch(env, '/rest/v1/copilot_reminder_state?id=eq.default', {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(safe),
  });
  if (!res.ok) throw new Error('Could not save reminder settings');
  const rows = await res.json().catch(() => []);
  return rows?.[0] ? { ...DEFAULT_REMINDER_SETTINGS, ...rows[0] } : getReminderSettings(env);
}

export async function getReminderPendingCounts(env, settingsOverride = null) {
  const settings = settingsOverride || (await getReminderSettings(env));
  const [snapRes, batchRes] = await Promise.all([
    sbFetch(env, '/rest/v1/rpc/copilot_priority_snapshot', {
      method: 'POST',
      body: JSON.stringify({ p_limit: 80, p_source: 'google_voice' }),
    }),
    sbFetch(env, '/rest/v1/client_curation_queue?select=id,customer_id,target_city,target_state,verified_available_count,updated_at&status=eq.pending_approval&order=updated_at.desc&limit=20'),
  ]);
  const clients = snapRes.ok ? await snapRes.json().catch(() => []) : [];
  const clientArr = Array.isArray(clients) ? clients : [];
  const batches = batchRes.ok ? await batchRes.json().catch(() => []) : [];
  const nowMs = Date.now();
  const nudgeMs = Number(settings.nudge_after_minutes || 30) * 60_000;

  const clientById = new Map(clientArr.map((c) => [c.id, c]));
  const freshArr = clientArr.filter((c) => c.is_stale !== true);
  const draftReady = freshArr.filter((c) => c.triage_status === 'draft_ready');
  const unrepliedOld = freshArr.filter((c) => {
    if (!c.needs_reply) return false;
    const t = new Date(c.last_message_at || c.created_at || 0).getTime();
    return t > 0 && nowMs - t >= nudgeMs;
  });
  const batchesReady = (Array.isArray(batches) ? batches : []).map((b) => {
    const linked = b.customer_id ? clientById.get(b.customer_id) : null;
    return {
      ...b,
      client_label: linked?.display_label || null,
    };
  });

  return {
    draft_ready_count: draftReady.length,
    unreplied_old_count: unrepliedOld.length,
    batches_ready_count: batchesReady.length,
    draft_ready_items: draftReady.slice(0, 4).map((c) => ({
      id: c.id,
      label: c.display_label || c.full_name || (c.phone_last4 ? 'GV #' + c.phone_last4 : 'Caller'),
      lang: c.preferred_language && c.preferred_language !== 'en' ? String(c.preferred_language).toUpperCase() : '',
      summary: c.summary_line || stripGoogleVoiceBoilerplate(c.last_message_english || ''),
    })),
    unreplied_items: unrepliedOld.slice(0, 4).map((c) => ({
      id: c.id,
      label: c.display_label || c.full_name || (c.phone_last4 ? 'GV #' + c.phone_last4 : 'Caller'),
      lang: c.preferred_language && c.preferred_language !== 'en' ? String(c.preferred_language).toUpperCase() : '',
      summary: c.summary_line || stripGoogleVoiceBoilerplate(c.last_message_english || ''),
    })),
    batch_items: batchesReady.slice(0, 3).map((b) => ({
      id: b.id,
      city: [b.target_city, b.target_state].filter(Boolean).join(', ') || 'Property list',
      homes: b.verified_available_count || 0,
      client_label: b.client_label,
    })),
    signature: [
      'd=' + draftReady.map((c) => c.latest_draft_id || c.id).sort().join(','),
      'u=' + unrepliedOld.map((c) => c.id).sort().join(','),
      'b=' + batchesReady.map((b) => b.id).sort().join(','),
    ].join('|'),
  };
}

export async function evaluateAndSendSmartReminder(env, { reason = 'scheduled', force = false } = {}) {
  const settings = await getReminderSettings(env);
  if (!settings.enabled && !force) {
    return { ok: true, sent: false, reason: 'disabled' };
  }

  const now = new Date();
  if (!force && isQuietHoursNow(settings, now)) {
    return { ok: true, sent: false, reason: 'quiet_hours' };
  }

  const pending = await getReminderPendingCounts(env, settings);
  const showDrafts = settings.notify_drafts && pending.draft_ready_count > 0;
  const showUnreplied = settings.notify_unreplied && pending.unreplied_old_count > 0;
  const showBatches = settings.notify_batches && pending.batches_ready_count > 0;

  if (!showDrafts && !showUnreplied && !showBatches) {
    return { ok: true, sent: false, reason: 'nothing_pending', pending };
  }

  const lastSentMs = settings.last_sent_at ? new Date(settings.last_sent_at).getTime() : 0;
  const elapsedMin = lastSentMs ? (now.getTime() - lastSentMs) / 60_000 : Infinity;
  const cooldownMin = Number(settings.cooldown_minutes || 15);
  const renudgeMin = Math.max(Number(settings.nudge_after_minutes || 30), 30);

  if (!force && elapsedMin < cooldownMin) {
    return { ok: true, sent: false, reason: 'cooldown', pending };
  }
  if (!force && settings.last_signature === pending.signature && elapsedMin < renudgeMin) {
    return { ok: true, sent: false, reason: 'unchanged', pending };
  }

  const formatNames = (items, total) => {
    const names = items.slice(0, 3).map((i) => (i.label ? (i.lang ? i.label + ' (' + i.lang + ')' : i.label) : '')).filter(Boolean);
    const extra = Math.max(0, total - names.length);
    return names.join(', ') + (extra > 0 ? ' +' + extra + ' more' : '');
  };
  let title = 'Choice GV';
  const bodyParts = [];
  let url = '/copilot/?tab=queue';

  if (showDrafts && pending.draft_ready_count === 1 && !showBatches && pending.unreplied_old_count <= 1) {
    const item = pending.draft_ready_items[0];
    title = item.label + (item.lang ? ' · ' + item.lang : '') + ' — Reply ready';
    bodyParts.push(item.summary ? item.summary + ' · tap to copy' : 'Drafted reply ready to copy');
    url = '/copilot/?tab=queue&customer=' + encodeURIComponent(item.id);
  } else if (showDrafts) {
    title = pending.draft_ready_count + ' replies ready to copy';
    bodyParts.push(formatNames(pending.draft_ready_items, pending.draft_ready_count));
  } else if (showUnreplied && pending.unreplied_old_count === 1 && !showBatches) {
    const item = pending.unreplied_items[0];
    title = item.label + (item.lang ? ' · ' + item.lang : '') + ' — Waiting ' + settings.nudge_after_minutes + 'm+';
    bodyParts.push(item.summary || 'Tap to review and draft reply');
    url = '/copilot/?tab=queue&customer=' + encodeURIComponent(item.id);
  } else if (showUnreplied) {
    title = pending.unreplied_old_count + ' waiting ' + settings.nudge_after_minutes + 'm+';
    bodyParts.push(formatNames(pending.unreplied_items, pending.unreplied_old_count));
  }

  if (showBatches) {
    const first = pending.batch_items[0];
    const bDesc = first.homes
      ? first.city + ' list (' + first.homes + ' homes)'
      : first.city + ' list';
    const fullB = first.client_label ? bDesc + ' for ' + first.client_label : bDesc;
    if (!showDrafts && !showUnreplied) {
      title = pending.batches_ready_count === 1 ? fullB + ' ready' : pending.batches_ready_count + ' property lists ready';
      bodyParts.push(pending.batches_ready_count === 1 ? 'Tap to open and copy link' : fullB);
      url = '/copilot/?tab=rules';
    } else {
      bodyParts.push(fullB + ' ready');
    }
  }

  const body = bodyParts.filter(Boolean).join(' · ').slice(0, 180);
  const pushRes = await dispatchCopilotWebPush(env, {
    title,
    body,
    url,
    tag: 'choice-gv-reminder',
  });

  await sbFetch(env, '/rest/v1/copilot_reminder_state?id=eq.default', {
    method: 'PATCH',
    body: JSON.stringify({
      last_sent_at: now.toISOString(),
      last_signature: pending.signature,
      last_summary: title + ' — ' + body,
      updated_at: now.toISOString(),
    }),
  }).catch(() => {});

  return { ok: true, sent: Boolean(pushRes?.sent > 0), push: pushRes, title, body, url, reason, pending };
}

export function extractIdentityHint(text = '') {
  const s = String(text || '');
  const nameMatch = s.match(/\b(?:my name is|this is|i'?m)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\b/);
  const last4Match = s.match(/(?:ends?\s+in|last\s*4\s*(?:is|:)?)\s*(\d{4})\b/i);
  const stopNames = /^(interested|looking|available|calling|texting|moving|writing|trying|asking|ready|here)$/i;
  let name = nameMatch ? nameMatch[1].trim() : null;
  if (name && stopNames.test(name.split(' ')[0])) name = null;
  return {
    name: name || null,
    phone_last4: last4Match ? last4Match[1] : null,
  };
}

export async function logCopiedReply(env, customerId, text, meta = {}) {
  if (!customerId || !UUID_RE.test(String(customerId))) throw new Error('Invalid customerId');
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Reply text is required');
  const extraMeta = {};
  if (meta && typeof meta === 'object') {
    if (meta.english_text) extraMeta.english_text = String(meta.english_text).trim().slice(0, 2000);
    if (meta.target_language) extraMeta.target_language = String(meta.target_language).trim().toLowerCase().slice(0, 8);
    if (meta.language_label) extraMeta.language_label = String(meta.language_label).trim().slice(0, 40);
  }
  const row = await addMessage(env, customerId, {
    sender: 'staff',
    message_text: clean,
    channel: 'google_voice',
    status: 'copied',
    metadata: { source: 'manual_copy', ...extraMeta },
  });
  return { ok: true, message: row };
}

export async function chatWithCustomerAi(env, {
  customerId,
  prompt = '',
  preset = '',
  currentDraft = '',
  saveRule = false,
  actor = 'operator',
} = {}) {
  if (!customerId || !UUID_RE.test(String(customerId))) throw new Error('customerId is required');
  const customer = await getCustomer(env, customerId);
  if (!customer || !customer.id) throw new Error('Customer not found');
  const history = Array.isArray(customer.messages) ? customer.messages.slice(-18) : [];

  const presetMap = {
    tiktok: 'Draft a friendly TikTok pivot reply: mention homes move fast, ask for a screenshot of the listing if unclear, and ask only missing criteria (max 2 to 3 items).',
    verify_first: 'Draft a warm confirmation using our trust line: it may take a little longer since we verify availability first so they only see homes that are actually open.',
    credits: 'Reassure them kindly with no rigid minimum credit score, whole-application review, and our real policy: $50 application fee includes 2 application credits valid for 30 days if not approved.',
    fee_checkin: 'Draft a gentle, low-pressure check-in asking when they expect to complete the $50 application fee (24 to 48 hour review after payment, multiple payment options available).',
    already_rented: 'Politely let them know the listing they saw has already been rented, and pivot smoothly to finding similar active homes using only their missing criteria.',
    morning_batch: 'Politely apologize for the wait due to high volume and let them know we will send their verified options tomorrow morning between 7 and 8 AM Central.',
    follow_up: 'Draft a super short, warm, zero-pressure follow-up asking if they are still looking or had any questions on the options.',
    shorter: 'Make the reply much shorter (1 to 2 crisp sentences, under 30 words), friendly and natural.',
    warmer: 'Make the reply warmer, reassuring, and conversational without sounding robotic.',
    move_in: 'Ask gently for only the missing basics: target move-in date, beds needed, or comfortable budget.',
    summarize: 'Summarize everything we know about this client and suggest the single best next step.',
    opener: 'Draft a short, friendly first message opener asking what city, bedrooms, and budget they are aiming for.',
  };
  const userPrompt = String(prompt || '').trim() || presetMap[preset] || 'Improve the current reply draft.';

  // Persist operator's private AI prompt right in this customer's timeline
  const promptRow = await addMessage(env, customerId, {
    sender: 'operator_ai',
    message_text: userPrompt,
    channel: 'ai_chat',
    status: 'logged',
    metadata: { preset: preset || null, actor },
  });

  const [policies, learnedRules] = await Promise.all([
    getPolicies(env),
    listLearnedRules(env),
  ]);

  const detectedUpdates = extractPreferenceUpdates(userPrompt);
  const idHint = extractIdentityHint(userPrompt);
  const profilePatch = { ...detectedUpdates };
  if (!customer.full_name && idHint.name) profilePatch.full_name = idHint.name;
  if (!customer.phone_last4 && idHint.phone_last4) profilePatch.phone_last4 = idHint.phone_last4;
  if (Object.keys(profilePatch).length > 0) {
    await updateCustomer(env, customerId, profilePatch).catch(() => {});
  }

  let savedRule = null;
  if (saveRule && userPrompt.length >= 4 && preset !== 'summarize') {
    savedRule = await saveLearnedRule(env, {
      rule_text: userPrompt.slice(0, 260),
      category: 'tone',
      created_by: actor,
    }).catch(() => null);
  }

  const prefLang = getCustomerPreferredLanguage(customer.messages, customer);
  const timelineText = history.length
    ? history.map((m) => {
        const who = m.sender === 'customer' ? 'CLIENT'
          : m.sender === 'staff' ? 'OPERATOR_COPIED'
          : m.sender === 'operator_ai' ? 'OWNER_TO_AI'
          : (m.status === 'draft' ? 'DRAFT' : 'AI_NOTE');
        const enSub = m.metadata?.english_translation || m.metadata?.english_text || '';
        const cleanBody = m.sender === 'customer' ? stripGoogleVoiceBoilerplate(m.message_text || '') : String(m.message_text || '');
        const body = enSub
          ? `${String(enSub).slice(0, 260)} (orig: ${cleanBody.slice(0, 180)})`
          : cleanBody.slice(0, 350);
        return `[${who}] ${body}`;
      }).join('\n')
    : '(No prior messages yet — new or empty client thread.)';

  const ruleText = learnedRules.length
    ? learnedRules.slice(0, 12).map((r) => '- ' + r.rule_text).join('\n')
    : '(none)';

  let assistantMessage = '';
  let updatedDraft = '';
  let modelUsed = 'deterministic-assistant';

  {
    try {
      const sysPrompt = [
        'You are the private Choice Properties mobile assistant working inside ONE customer thread.',
        'Help the owner smoothly manage this renter inquiry: answer questions, summarize context, save details, or write/revise a client-ready text reply.',
        'RULES:',
        '- Always write BOTH "assistantMessage" and "updatedDraft" in CLEAR ENGLISH so the owner understands every word (the system automatically translates "updatedDraft" into the client language afterwards).',
        '- Return STRICT JSON only with keys: "assistantMessage" (string, concise 1-3 sentences speaking directly to the owner), "updatedDraft" (string or empty string — only include if writing/revising a message to send to the client).',
        '- NEVER use the em-dash character (—) or en-dash (–) inside "updatedDraft". Use commas or periods.',
        '- Keep "updatedDraft" around 25 to 45 words (2 to 3 warm, concise sentences), matching real policies: $50 app fee per adult, 2 application credits valid 30 days if not approved (not retained on approved apps), optional holding deposit 100% credited to move-in and 100% refundable within 24h before lease signing.',
        '- NEVER include voucher wording, "private tour", "private placement", "self-guided tour", scary/harsh requirements, or robotic disclaimers inside "updatedDraft".',
        '- Keep "updatedDraft" natural, varied, friendly, and ready to copy into Google Voice.',
        'SAVED OWNER RULES:\n' + ruleText,
        'KEY POLICIES: App fee $' + (policies?.app_fee_amount ?? 50) + ' per adult with 2 application credits valid 30 days if not approved (24-48h review).',
      ].join('\n');

      const userPayload = [
        'CLIENT PROFILE: ' + JSON.stringify({
          name: customer.full_name || customer.alias || null,
          phone_last4: customer.phone_last4 || null,
          city: customer.target_city || null,
          beds: customer.target_beds || null,
          max_budget: customer.max_budget || null,
          move_in: customer.move_in_date || customer.target_move_in_date || null,
          pets: customer.has_pets ? (customer.pet_details || 'yes') : null,
          notes: customer.additional_notes || null,
        }),
        'CURRENT DRAFT: ' + (currentDraft || '(none)'),
        'THREAD HISTORY:\n' + timelineText,
        'OWNER INSTRUCTION: ' + userPrompt,
      ].join('\n\n');

      const gOut = await callGeminiWithPool(env, {
        systemInstruction: sysPrompt,
        contents: [{ role: 'user', parts: [{ text: userPayload }] }],
        temperature: 0.45,
        maxOutputTokens: 520,
        responseMimeType: 'application/json',
        timeoutMs: 9000,
      });
      if (gOut.ok && gOut.text) {
        const parsed = JSON.parse(gOut.text);
        assistantMessage = String(parsed.assistantMessage || '').trim();
        updatedDraft = scrubClientCopy(String(parsed.updatedDraft || '').trim());
        modelUsed = gOut.model || 'gemini-pool';
      }
    } catch {}
  }

  if (!assistantMessage) {
    if (preset === 'summarize') {
      const bits = [
        customer.target_beds ? customer.target_beds + ' beds' : null,
        customer.max_budget ? '$' + customer.max_budget + ' max' : null,
        customer.target_city || null,
        customer.move_in_date || null,
      ].filter(Boolean);
      assistantMessage = bits.length
        ? 'Summary: Looking for ' + bits.join(', ') + '. Tap Reply to copy or ask to rewrite.'
        : 'Limited details saved so far. Ask for their move-in date, beds, and budget.';
    } else if (preset && ({
      tiktok: true, verify_first: true, credits: true, fee_checkin: true,
      already_rented: true, morning_batch: true, follow_up: true,
    })[preset]) {
      const miss = buildMissingCriteriaList(customer);
      const ask = miss.length ? ' Could you share your ' + miss.slice(0, 3).join(', ') + '?' : '';
      const map = {
        tiktok: 'Homes from TikTok move fast! If you have a screenshot of the one you saw, send it over so I can check it.' + (ask || ' We will verify what is still open right now.'),
        verify_first: 'Thank you for your patience! It may take a little longer because we verify availability first so you only see homes that are actually open.',
        credits: 'We do not use a strict minimum credit score and review each application as a whole. The $50 application fee includes 2 application credits valid for 30 days if not approved.',
        fee_checkin: 'Just checking in warmly! Do you have an idea when you plan to complete the $50 application fee? Review takes 24-48 hours after payment confirmation, and we accept several payment options.',
        already_rented: 'That listing has already been rented, sorry about that! I can pull similar open homes for you instead.' + ask,
        morning_batch: 'Sorry for the wait, we have had high message volume. We are verifying open homes now and will send your options tomorrow morning between 7 and 8 AM Central.',
        follow_up: 'Hi! Just checking back in to see if you are still looking or have any questions about the options. No rush at all.',
      };
      updatedDraft = scrubClientCopy(map[preset]);
      assistantMessage = 'Updated your reply draft below.';
      modelUsed = 'playbook-fallback';
    } else {
      const fallback = await generateReply(env, {
        customerId,
        incomingMessage: history.filter((m) => m.sender === 'customer').slice(-1)[0]?.message_text || userPrompt,
        operatorNotes: userPrompt,
      });
      updatedDraft = scrubClientCopy(fallback.draftText);
      assistantMessage = 'Updated your reply draft below.';
      modelUsed = fallback.modelUsed;
    }
  }

  let englishDraft = updatedDraft || '';
  let sendDraft = updatedDraft || '';
  let targetLanguage = prefLang?.code || 'en';
  let languageLabel = prefLang?.label || 'English';

  if (englishDraft && prefLang && prefLang.code !== 'en') {
    const tr = await translateEnglishReply(env, {
      englishText: englishDraft,
      targetLanguageCode: prefLang.code,
      targetLanguageLabel: prefLang.label,
    });
    if (tr.ok && tr.translatedText) {
      sendDraft = scrubClientCopy(tr.translatedText);
    }
  }

  const aiBubbleText = englishDraft
    ? (prefLang && prefLang.code !== 'en'
        ? `${assistantMessage}\n\nEnglish reply: "${englishDraft}"\n(${languageLabel} draft updated — switch to Reply to copy.)`
        : `${assistantMessage}\n\nDraft updated below — switch to Reply to copy.`)
    : assistantMessage;

  // Persist AI conversational reply permanently in this customer's timeline
  const aiRow = await addMessage(env, customerId, {
    sender: 'assistant',
    message_text: aiBubbleText,
    channel: 'ai_chat',
    status: 'ai_reply',
    metadata: {
      modelUsed,
      updatedDraft: Boolean(sendDraft),
      ...(englishDraft ? { english_text: englishDraft } : {}),
      ...(prefLang && prefLang.code !== 'en' ? { target_language: targetLanguage, language_label: languageLabel } : {}),
    },
  });

  if (sendDraft) {
    await addMessage(env, customerId, {
      sender: 'assistant',
      message_text: sendDraft,
      channel: 'google_voice',
      status: 'draft',
      metadata: {
        modelUsed,
        source: 'in_thread_ai',
        ...(prefLang && prefLang.code !== 'en' ? {
          target_language: targetLanguage,
          language_label: languageLabel,
          english_text: englishDraft,
        } : {}),
      },
    });
  }

  return {
    ok: true,
    customerId,
    assistantMessage,
    updatedDraft: sendDraft || null,
    englishDraft: englishDraft || null,
    translatedDraft: (prefLang && prefLang.code !== 'en' && sendDraft) ? sendDraft : null,
    targetLanguage,
    languageLabel,
    detectedUpdates: profilePatch,
    savedRule,
    modelUsed,
    promptMessage: promptRow,
    aiMessage: aiRow,
  };
}


export async function getLatestTakeoutReport(env) {
  const res = await sbFetch(
    env,
    '/rest/v1/copilot_takeout_reports?select=id,label,stats,ai_analysis,created_at&order=created_at.desc&limit=1',
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

export async function analyzeAndSaveTakeoutReport(env, {
  label = 'Google Voice Takeout',
  stats = {},
  sample_pairs = [],
  sample_threads = [],
} = {}) {
  const cleanLabel = String(label || 'Google Voice Takeout').trim().slice(0, 120);
  const safeStats = stats && typeof stats === 'object' ? stats : {};
  const safePairs = Array.isArray(sample_pairs) ? sample_pairs.slice(0, 80) : [];
  const safeThreads = Array.isArray(sample_threads) ? sample_threads.slice(0, 20) : [];

  let aiAnalysis = null;
  if (safePairs.length > 0 || safeThreads.length > 0) {
    try {
      const sysPrompt = [
        'You are analyzing anonymized historical Google Voice SMS conversations for Choice Properties (a residential leasing coordinator).',
        'Your goal is to learn the owner real communication style, identify recurring renter scenarios & objections, spot drop-off leaks, and suggest concrete AI rules + app upgrades.',
        'Return STRICT JSON ONLY with keys:',
        '- "voiceProfile": string (2-3 crisp sentences describing the owner natural tone, length, and strengths)',
        '- "topScenarios": array of up to 8 objects { "topic": string, "pattern": string, "bestReplyStyle": string }',
        '- "proposedRules": array of up to 8 crisp single-sentence rules (strings) ready to save into the AI rule list',
        '- "leakPoints": array of up to 5 crisp strings describing where leads stall or stop replying',
        '- "appUpgrades": array of up to 5 crisp strings suggesting workflow/feature upgrades based on real patterns',
        'Never invent metrics not present in the stats.',
      ].join('\n');
      const userPrompt = [
        'STATS: ' + JSON.stringify(safeStats),
        'SAMPLE Q&A PAIRS (client -> owner):\n' + safePairs.slice(0, 50).map((p, i) =>
          `${i + 1}. [${p.topic || 'general'}/${p.lang || 'en'}] CLIENT: ${String(p.client || '').slice(0, 240)} || OWNER: ${String(p.owner || '').slice(0, 280)}`
        ).join('\n'),
      ].join('\n\n');
      const gOut = await callGeminiWithPool(env, {
        systemInstruction: sysPrompt,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        temperature: 0.3,
        maxOutputTokens: 1200,
        responseMimeType: 'application/json',
        timeoutMs: 18000,
      });
      if (gOut.ok && gOut.text) {
        aiAnalysis = JSON.parse(gOut.text);
      }
    } catch (_) {
      aiAnalysis = null;
    }
  }

  const saveRes = await sbFetch(env, '/rest/v1/copilot_takeout_reports', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      label: cleanLabel,
      stats: safeStats,
      sample_pairs: safePairs,
      sample_threads: safeThreads,
      ai_analysis: aiAnalysis,
    }),
  });
  if (!saveRes.ok) {
    const errTxt = await saveRes.text().catch(() => '');
    throw new Error('Could not save Takeout report: ' + errTxt.slice(0, 160));
  }
  const saved = await saveRes.json().catch(() => []);
  return {
    ok: true,
    report: Array.isArray(saved) && saved[0] ? saved[0] : {
      label: cleanLabel,
      stats: safeStats,
      ai_analysis: aiAnalysis,
    },
  };
}


// ============================================================================
// Auto-Scrape 4/4 Criteria Trigger, Multi-Key Pool Vault & Curation Draft Reply
// ============================================================================

export function customerHasFourOfFourCriteria(customer) {
  if (!customer || typeof customer !== 'object') return false;
  const city = String(customer.target_city || '').trim();
  const beds = Number(customer.target_beds || 0);
  const budget = Number(customer.max_budget || 0);
  const moveIn = String(customer.move_in_date || customer.target_move_in_date || customer.move_in_window || '').trim();
  return Boolean(city && Number.isFinite(beds) && beds > 0 && Number.isFinite(budget) && budget > 0 && moveIn);
}

export async function maybeAutoEnqueueCuration(env, customer, waitUntil = null, opts = {}) {
  if (!customer?.id || !customerHasFourOfFourCriteria(customer)) {
    return { ok: true, queued: false, reason: 'incomplete_criteria' };
  }
  const stage = String(customer.curation_stage || 'new_lead');
  if (!opts.force && ['pending_curation', 'list_sent', 'applied', 'approved', 'holding_requested', 'holding_paid', 'tour_scheduled', 'lease_stage'].includes(stage)) {
    return { ok: true, queued: false, reason: 'already_beyond_curation' };
  }
  const { url, serviceKey } = getSupabaseConfig(env);
  if (!url || !serviceKey) return { ok: false, queued: false, reason: 'supabase_unconfigured' };

  const fire = async () => {
    const res = await fetch(`${url}/functions/v1/client-curation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        action: 'enqueue_for_customer',
        customer_id: customer.id,
        auto: opts.auto !== false,
        run_now: opts.runNow === true,
        force: opts.force === true,
      }),
      signal: AbortSignal.timeout(45000),
    });
    return res.json().catch(() => ({ ok: res.ok }));
  };

  if (!opts.awaitResult && typeof waitUntil === 'function') {
    waitUntil(fire().catch(() => {}));
    return { ok: true, queued: true, deferred: true };
  }
  return fire();
}

export async function getKeyPoolOverview(env) {
  const { url, serviceKey } = getSupabaseConfig(env);
  if (!url || !serviceKey) {
    throw new Error('Supabase configuration is missing');
  }
  const headers = {
    'Content-Type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
  const [apifyRes, geminiRes, settings, blocklistRows, cleanPropsRes, wmPropsRes] = await Promise.all([
    fetch(`${url}/functions/v1/apify-scrape-worker`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'list_keys' }),
      signal: AbortSignal.timeout(12000),
    }).then((r) => r.json().catch(() => null)).catch(() => null),
    fetch(`${url}/functions/v1/enrich-description`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'list_gemini_keys' }),
      signal: AbortSignal.timeout(12000),
    }).then((r) => r.json().catch(() => null)).catch(() => null),
    getReminderSettings(env).catch(() => ({ ...DEFAULT_REMINDER_SETTINGS })),
    fetch(`${url}/rest/v1/watermark_brand_blocklist?select=id&blocked=eq.true`, {
      headers: { ...headers, 'Accept-Profile': 'pipeline', Prefer: 'count=exact' },
      signal: AbortSignal.timeout(6000),
    }).catch(() => null),
    fetch(`${url}/rest/v1/properties?select=id&watermark_status=in.(clean,cleaned_slides)`, {
      headers: { ...headers, Prefer: 'count=exact' },
      signal: AbortSignal.timeout(6000),
    }).catch(() => null),
    fetch(`${url}/rest/v1/properties?select=id&watermark_status=eq.watermarked`, {
      headers: { ...headers, Prefer: 'count=exact' },
      signal: AbortSignal.timeout(6000),
    }).catch(() => null),
  ]);
  const parseCount = (r) => {
    try {
      const cr = r?.headers?.get?.('content-range') || '';
      const m = cr.match(/\/(\d+)/);
      return m ? Number(m[1]) : 0;
    } catch { return 0; }
  };

  const apifyKeys = Array.isArray(apifyRes?.keys) ? apifyRes.keys : [];
  const apifyRemainingUsd = Number(
    apifyKeys
      .filter((k) => k.enabled && (k.status === 'active' || k.status === 'warning_80pct'))
      .reduce((acc, k) => acc + Math.max(0, Number(k.remaining_usd ?? (Number(k.limit_usd || 0) - Number(k.usage_usd || 0)))), 0)
      .toFixed(2),
  );

  return {
    ok: true,
    apify: {
      active_count: Number(apifyRes?.active_count || 0),
      total_count: Number(apifyRes?.total_count || apifyKeys.length),
      remaining_usd_approx: apifyRemainingUsd,
      keys: apifyKeys,
    },
    gemini: geminiRes?.ai_pool ? { ...geminiRes.ai_pool, total_keys: geminiRes.ai_pool.configured_key_count ?? geminiRes.ai_pool.total_keys ?? (geminiRes.ai_pool.keys?.length || 0), usable_keys: geminiRes.ai_pool.usable_count ?? geminiRes.ai_pool.usable_keys ?? geminiRes.ai_pool.active_count ?? 0 } : { total_keys: 0, usable_keys: 0, keys: [] },
    watermark: {
      blocked_brands: parseCount(blocklistRows),
      clean_homes: parseCount(cleanPropsRes),
      blocked_homes: parseCount(wmPropsRes),
    },
    settings,
  };
}

export async function manageKeyPool(env, body = {}) {
  const { url, serviceKey } = getSupabaseConfig(env);
  if (!url || !serviceKey) throw new Error('Supabase configuration is missing');
  const pool = String(body.pool || '').toLowerCase();
  const action = String(body.action || '').trim();
  const headers = {
    'Content-Type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };

  if (pool === 'settings' || action === 'update_settings') {
    const updated = await updateReminderSettings(env, body.settings || body);
    const overview = await getKeyPoolOverview(env);
    return { ok: true, settings: updated, ...overview };
  }

  if (pool === 'apify') {
    const allowed = new Set(['list_keys', 'add_key', 'add_keys_bulk', 'probe_keys', 'update_key', 'delete_key']);
    if (!allowed.has(action)) throw new Error('Unsupported Apify pool action');
    const r = await fetch(`${url}/functions/v1/apify-scrape-worker`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, action }),
      signal: AbortSignal.timeout(45000),
    });
    const out = await r.json().catch(() => ({ ok: false, error: 'apify_pool_error' }));
    if (!r.ok && out?.error) throw new Error(out.error);
    const overview = await getKeyPoolOverview(env);
    return { ok: true, result: out, ...overview };
  }

  if (pool === 'gemini') {
    const allowed = new Set(['list_gemini_keys', 'add_gemini_key', 'add_gemini_keys_bulk', 'probe_gemini_keys', 'update_gemini_key', 'delete_gemini_key']);
    if (!allowed.has(action)) throw new Error('Unsupported Gemini pool action');
    const r = await fetch(`${url}/functions/v1/enrich-description`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, action }),
      signal: AbortSignal.timeout(45000),
    });
    const out = await r.json().catch(() => ({ ok: false, error: 'gemini_pool_error' }));
    if (!r.ok && out?.error) throw new Error(out.error);
    const overview = await getKeyPoolOverview(env);
    return { ok: true, result: out, ...overview };
  }

  throw new Error('pool must be apify, gemini, or settings');
}

export async function prepareCurationReplyDraft(env, { curationId, customerId = null, approve = false } = {}) {
  if (!curationId && !customerId) throw new Error('curationId or customerId is required');
  let qUrl = '/rest/v1/client_curation_queue?select=*';
  if (curationId) qUrl += '&id=eq.' + encodeURIComponent(curationId);
  else qUrl += '&customer_id=eq.' + encodeURIComponent(customerId) + '&order=updated_at.desc';
  qUrl += '&limit=1';

  const qRes = await sbFetch(env, qUrl);
  const rows = qRes.ok ? await qRes.json().catch(() => []) : [];
  const curation = Array.isArray(rows) ? rows[0] : null;
  if (!curation) throw new Error('Curated property list not found');

  const targetCustomerId = customerId || curation.customer_id;
  const customer = targetCustomerId ? await getCustomer(env, targetCustomerId) : null;
  const pref = customer ? getCustomerPreferredLanguage(customer.messages, customer) : null;
  const first = customer?.full_name ? String(customer.full_name).trim().split(/\s+/)[0] : '';
  const rawEng = String(curation.draft_client_message || '').trim() || (
    curation.share_url
      ? `Hi ${first || 'there'}, I put together ${curation.verified_available_count || 'a few'} verified homes in ${curation.target_city || 'your area'} for you here: ${curation.share_url} Take a look and reply with your top 1-2 favorites!`
      : ''
  );
  const englishText = scrubClientCopy(rawEng);
  let draftText = englishText;
  let targetLanguage = pref?.code || 'en';
  let languageLabel = pref?.label || 'English';

  if (englishText && pref && pref.code !== 'en') {
    const tr = await translateEnglishReply(env, {
      englishText,
      targetLanguageCode: pref.code,
      targetLanguageLabel: pref.label,
    });
    if (tr.ok && tr.translatedText) {
      draftText = scrubClientCopy(tr.translatedText);
    }
  }

  if (targetCustomerId && draftText) {
    await addMessage(env, targetCustomerId, {
      sender: 'assistant',
      message_text: draftText,
      channel: 'google_voice',
      status: 'draft',
      metadata: {
        source: 'curated_share_draft',
        curation_id: curation.id,
        share_url: curation.share_url,
        ...(targetLanguage !== 'en' ? {
          target_language: targetLanguage,
          language_label: languageLabel,
          english_text: englishText,
        } : {}),
      },
    }).catch(() => {});
  }

  if (approve && curation.id) {
    const nowIso = new Date().toISOString();
    await sbFetch(env, '/rest/v1/client_curation_queue?id=eq.' + encodeURIComponent(curation.id), {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'approved_sent', approved_at: nowIso, updated_at: nowIso }),
    }).catch(() => {});
    if (targetCustomerId) {
      await updateCustomer(env, targetCustomerId, {
        curation_stage: 'list_sent',
        next_action: 'Follow up after client reviews curated list',
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    curation,
    customerId: targetCustomerId,
    share_url: curation.share_url || null,
    englishText,
    draftText,
    targetLanguage,
    languageLabel,
  };
}
