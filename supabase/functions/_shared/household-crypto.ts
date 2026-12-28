/**
 * household-crypto.ts — AES-256-GCM symmetric sealing + SHA-256 hashing
 * for reusable pre-submission invite tokens and encrypted draft PII payloads.
 *
 * Uses SSN_ENCRYPTION_KEY when configured, falling back to a SHA-256 key
 * derived from SUPABASE_SERVICE_ROLE_KEY so staging encryption always works.
 */

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', TEXT_ENC.encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateUrlToken(byteLen = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function getSealKey(): Promise<CryptoKey> {
  const ssnB64 = Deno.env.get('SSN_ENCRYPTION_KEY');
  if (ssnB64) {
    try {
      const keyBytes = base64ToBytes(ssnB64);
      if (keyBytes.byteLength === 32) {
        return await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
      }
    } catch { /* fall through */ }
  }
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_URL') || 'cp-household-fallback';
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENC.encode('cp-seal-v1:' + secret));
  return await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealString(plaintext: string): Promise<string> {
  const key = await getSealKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, TEXT_ENC.encode(plaintext));
  return `hs1:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(ct))}`;
}

export async function unsealString(sealed: string): Promise<string> {
  if (!sealed || !sealed.startsWith('hs1:')) {
    throw new Error('Invalid sealed payload format');
  }
  const parts = sealed.split(':');
  if (parts.length !== 3) throw new Error('Malformed sealed payload');
  const iv = base64ToBytes(parts[1]);
  const ct = base64ToBytes(parts[2]);
  const key = await getSealKey();
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return TEXT_DEC.decode(pt);
}

export async function sealJson(obj: unknown): Promise<{ enc: string }> {
  return { enc: await sealString(JSON.stringify(obj ?? {})) };
}

export async function unsealJson<T = Record<string, unknown>>(payload: unknown): Promise<T | null> {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.enc === 'string' && rec.enc.startsWith('hs1:')) {
    try {
      const raw = await unsealString(rec.enc);
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  return rec as T;
}
