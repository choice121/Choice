// Choice Properties — Shared Email Sender (GAS-Only + Pre-Send Hygiene)
// Routes transactional mail exclusively through Google Apps Script (GAS).
// Validates recipient syntax, blocks known disposable/typo domains, verifies
// live DNS MX records, suppresses logged hard bounces, and optionally threads
// follow-ups via GAS without storing any third-party email API keys.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const BLOCKED_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'test.com', 'invalid', 'localhost',
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'yopmail.com',
  'tempmail.com', 'temp-mail.org', '10minutemail.com', 'trashmail.com',
  'throwawaymail.com', 'sharklasers.com', 'getnada.com', 'dispostable.com',
  'gmial.com', 'gmal.com', 'gmaill.com', 'gnail.com', 'gamil.com', 'gmail.con',
  'yaho.com', 'yhoo.com', 'yahoo.con', 'hotmal.com', 'hotmai.com', 'hotmail.con',
  'outlok.com', 'outllok.com', 'iclod.com', 'icoud.com', 'icloud.con',
]);

const KNOWN_GOOD_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com',
  'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'zoho.com', 'comcast.net',
  'att.net', 'verizon.net', 'sbcglobal.net', 'cox.net', 'charter.net',
]);

const mxCache = new Map<string, { ok: boolean; exp: number }>();

async function verifyDomainMx(domain: string): Promise<{ ok: boolean; reason?: string }> {
  const clean = domain.trim().toLowerCase();
  if (!clean) return { ok: false, reason: 'Empty domain' };
  if (BLOCKED_DOMAINS.has(clean)) {
    return { ok: false, reason: `Blocked typo/disposable domain (${clean})` };
  }
  if (KNOWN_GOOD_DOMAINS.has(clean)) return { ok: true };

  const cached = mxCache.get(clean);
  if (cached && cached.exp > Date.now()) {
    return cached.ok ? { ok: true } : { ok: false, reason: `No mail server (cached) for ${clean}` };
  }

  const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800));
  try {
    const mxPromise = Deno.resolveDns(clean, 'MX').then((recs) => recs.length > 0).catch((err) => {
      const msg = String((err as Error)?.message || err || '');
      if (/NotFound|NXDOMAIN|no record/i.test(msg)) return false;
      throw err;
    });
    const mxResult = await Promise.race([mxPromise, timer]);
    if (mxResult === true) {
      mxCache.set(clean, { ok: true, exp: Date.now() + 60 * 60 * 1000 });
      return { ok: true };
    }
    if (mxResult === false) {
      // RFC 5321 fallback: check A record if no MX
      const aOk = await Promise.race([
        Deno.resolveDns(clean, 'A').then((recs) => recs.length > 0).catch(() => false),
        timer,
      ]);
      if (aOk === true) {
        mxCache.set(clean, { ok: true, exp: Date.now() + 30 * 60 * 1000 });
        return { ok: true };
      }
      if (aOk === false) {
        mxCache.set(clean, { ok: false, exp: Date.now() + 15 * 60 * 1000 });
        return { ok: false, reason: `Domain ${clean} has no MX/A mail record` };
      }
    }
  } catch (_) {
    // Transient DNS lookup error — fail open so real applicants aren't dropped
  }
  return { ok: true };
}

async function isSuppressedBounce(email: string): Promise<boolean> {
  const supaUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supaUrl || !serviceKey) return false;
  try {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), 1100);
    const url = `${supaUrl.replace(/\/$/, '')}/rest/v1/email_logs?select=id&recipient=eq.${encodeURIComponent(email)}&status=in.(bounced,suppressed)&limit=1`;
    const res = await fetch(url, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      signal: ctrl.signal,
    });
    clearTimeout(id);
    if (!res.ok) return false;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch (_) {
    return false;
  }
}

async function preSendValidate(rawTo: string): Promise<{ ok: boolean; normalized: string; reason?: string }> {
  const parts = String(rawTo || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) return { ok: false, normalized: '', reason: 'Missing recipient address' };

  for (const addr of parts) {
    if (addr.length > 254 || !EMAIL_RE.test(addr)) {
      return { ok: false, normalized: '', reason: `Invalid email address syntax (${addr})` };
    }
    const domain = addr.split('@')[1] || '';
    const mx = await verifyDomainMx(domain);
    if (!mx.ok) return { ok: false, normalized: '', reason: mx.reason };
  }

  if (parts.length === 1 && (await isSuppressedBounce(parts[0]))) {
    return { ok: false, normalized: '', reason: `Recipient suppressed due to prior bounce (${parts[0]})` };
  }

  return { ok: true, normalized: parts.join(', ') };
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function gasSend(payload: {
  template: string;
  to: string;
  cc?: string | null;
  data: Record<string, unknown>;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  const gasUrl    = (Deno.env.get('GAS_EMAIL_URL') || '').trim();
  const gasSecret = (Deno.env.get('GAS_RELAY_SECRET') || '').trim();
  if (!gasUrl || !gasSecret) return { ok: false, status: 0, error: 'GAS not configured' };

  const ts    = Math.floor(Date.now() / 1000);
  const inner = { ...payload, ts };
  // Google Apps Script parses incoming HTTP bodies as UTF-8, whereas
  // Utilities.computeHmacSha256Signature(msg, secret) encodes string inputs
  // byte-per-character in UTF-16/ASCII unless ASCII-safe. To keep HMAC signatures
  // identical regardless of accented characters (Spanish templates, smart
  // quotes, em-dashes), we ASCII-escape every non-ASCII char on this side as
  // \uXXXX. The matching helper on the GAS side (jsonAscii) does the same
  // on the verifier path.
  const innerJsonAscii = JSON.stringify(inner).replace(
    /[\u0080-\uffff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  const sig      = await hmacSha256Hex(gasSecret, ts + '.' + innerJsonAscii);
  const fullBody = JSON.stringify({ ...inner, sig });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    fullBody,
      signal:  ctrl.signal,
    });
    const rawText = await r.text();
    let json: { success?: boolean; error?: string } | null = null;
    try { json = rawText ? JSON.parse(rawText) : null; } catch { json = null; }
    if (r.ok && json && json.success === true) {
      return { ok: true, status: r.status };
    }
    const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 180);
    const errMsg = json?.error
      || (json ? `GAS returned success=${String(json.success)} (HTTP ${r.status})`
               : `GAS returned non-JSON response (HTTP ${r.status})${snippet ? ': ' + snippet : ''}`);
    return { ok: false, status: r.status, error: errMsg };
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error)?.message || 'Network error' };
  } finally {
    clearTimeout(timer);
  }
}

export interface EmailPayload {
  to: string
  subject?: string
  html?: string
  template?: string
  data?: Record<string, unknown>
  cc?: string | null
  threadKey?: string
  preferThread?: boolean
}

export interface EmailResult {
  ok: boolean
  provider: 'gas' | 'none'
  error?: string
}

export function sanitizeEmailSubject(raw?: string): string {
  const cleaned = String(raw || 'Choice Properties')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 160) : 'Choice Properties';
}

export async function sendEmail(payload: EmailPayload): Promise<EmailResult> {
  const gasUrl    = (Deno.env.get('GAS_EMAIL_URL') || '').trim();
  const gasSecret = (Deno.env.get('GAS_RELAY_SECRET') || '').trim();

  if (!gasUrl || !gasSecret) {
    console.warn('sendEmail: GAS_EMAIL_URL / GAS_RELAY_SECRET not configured');
    return { ok: false, provider: 'none', error: 'GAS relay not configured' };
  }
  if (!payload.template && !payload.html) {
    return { ok: false, provider: 'none', error: 'sendEmail requires either template or html' };
  }

  const check = await preSendValidate(payload.to);
  if (!check.ok) {
    console.warn('sendEmail hygiene blocked:', check.reason);
    return { ok: false, provider: 'none', error: check.reason || 'Invalid recipient' };
  }

  const template = payload.template || 'raw_html';
  const baseData = template === 'raw_html'
    ? { ...(payload.data ?? {}), subject: sanitizeEmailSubject(payload.subject), html: payload.html || '' }
    : { ...(payload.data ?? {}) };
  if (payload.threadKey) baseData._threadKey = payload.threadKey;
  if (payload.preferThread) baseData._preferThread = true;

  const res = await gasSend({ template, to: check.normalized, cc: payload.cc ?? null, data: baseData });
  if (res.ok) return { ok: true, provider: 'gas' };
  console.error('GAS relay send failed:', res.error);
  return { ok: false, provider: 'none', error: res.error || `GAS relay HTTP ${res.status}` };
}
