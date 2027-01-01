// ============================================================================
// Choice Properties — Zero-Dependency Web Push (RFC 8291 aes128gcm + VAPID ES256)
// Runs natively in Cloudflare Pages Functions (Web Crypto API) at $0 cost.
// ============================================================================

const enc = new TextEncoder();

function b64UrlToBytes(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64Url(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdf(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const okm = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return okm.slice(0, length);
}

async function signVapidJwt(endpoint, vapidPublicB64, vapidPrivateB64, subject) {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const header = bytesToB64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = bytesToB64Url(enc.encode(JSON.stringify({
    aud: audience,
    exp,
    sub: subject || 'mailto:engineering@choiceproperties.org',
  })));
  const signingInput = `${header}.${payload}`;

  const pubBytes = b64UrlToBytes(vapidPublicB64);
  if (pubBytes.length !== 65 || pubBytes[0] !== 4) {
    throw new Error('Invalid VAPID public key format');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64Url(pubBytes.slice(1, 33)),
    y: bytesToB64Url(pubBytes.slice(33, 65)),
    d: vapidPrivateB64,
    ext: true,
  };
  const privKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privKey,
    enc.encode(signingInput),
  ));
  return `${signingInput}.${bytesToB64Url(sig)}`;
}

export async function encryptWebPushPayload(subscription, payloadJson) {
  const uaPubBytes = b64UrlToBytes(subscription.p256dh);
  const authSecret = b64UrlToBytes(subscription.auth);
  if (uaPubBytes.length !== 65 || uaPubBytes[0] !== 4) {
    throw new Error('Invalid subscription p256dh key');
  }

  const uaPubKey = await crypto.subtle.importKey(
    'raw',
    uaPubBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const asPubBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPubKey },
    asKeyPair.privateKey,
    256,
  ));

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const webPushInfo = concatBytes(enc.encode('WebPush: info\0'), uaPubBytes, asPubBytes);
  const ikm = await hkdf(authSecret, sharedSecret, webPushInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const cekKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const plaintext = concatBytes(enc.encode(JSON.stringify(payloadJson)), new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    cekKey,
    plaintext,
  ));

  const rsBuf = new Uint8Array(4);
  new DataView(rsBuf.buffer).setUint32(0, 4096, false);
  const idLenBuf = new Uint8Array([asPubBytes.length]);
  return concatBytes(salt, rsBuf, idLenBuf, asPubBytes, ciphertext);
}

export async function sendWebPushNotification(env, subscription, payload) {
  const vapidPub = String(env?.VAPID_PUBLIC_KEY || '').trim();
  const vapidPriv = String(env?.VAPID_PRIVATE_KEY || '').trim();
  const vapidSubject = String(env?.VAPID_SUBJECT || 'mailto:theapprovalh@gmail.com').trim();
  if (!vapidPub || !vapidPriv) {
    return { ok: false, skipped: true, reason: 'vapid_not_configured' };
  }

  const jwt = await signVapidJwt(subscription.endpoint, vapidPub, vapidPriv, vapidSubject);
  const bodyBytes = await encryptWebPushPayload(subscription, payload);

  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${jwt}, k=${vapidPub}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'high',
    },
    body: bodyBytes,
  });

  return {
    ok: res.ok,
    status: res.status,
    gone: res.status === 404 || res.status === 410,
    error: res.ok ? null : await res.text().catch(() => `HTTP ${res.status}`),
  };
}
