import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.Deno) {
  const keyBytes = webcrypto.getRandomValues(new Uint8Array(32));
  const keyB64 = Buffer.from(keyBytes).toString('base64');
  globalThis.Deno = {
    env: {
      get: (k) => (k === 'SSN_ENCRYPTION_KEY' ? keyB64 : ''),
    },
  };
}

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test('application-rules normalizes household payment modes', async () => {
  const { normalizeHouseholdPaymentMode } = await import(
    path.join(root, 'supabase/functions/_shared/application-rules.ts')
  );
  assert.equal(normalizeHouseholdPaymentMode('centralized'), 'centralized');
  assert.equal(normalizeHouseholdPaymentMode('split'), 'split');
  assert.equal(normalizeHouseholdPaymentMode('member_covered'), 'member_covered');
  assert.equal(normalizeHouseholdPaymentMode('  SPLIT  '), 'split');
  assert.equal(normalizeHouseholdPaymentMode('unknown-value'), 'centralized');
  assert.equal(normalizeHouseholdPaymentMode(''), 'centralized');
  assert.equal(normalizeHouseholdPaymentMode(null), 'centralized');
});

await test('household-crypto hashes tokens and round-trips AES-GCM payloads', async () => {
  const { sha256Hex, generateUrlToken, sealString, unsealString, sealJson, unsealJson } = await import(
    path.join(root, 'supabase/functions/_shared/household-crypto.ts')
  );
  const tok = generateUrlToken(32);
  assert.ok(tok.length >= 40, 'token should be URL-safe 32-byte base64url');
  const h1 = await sha256Hex(tok);
  const h2 = await sha256Hex(tok);
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);

  const sealed = await sealString('secret-invite-token');
  assert.ok(sealed.startsWith('hs1:'));
  assert.notEqual(sealed, 'secret-invite-token');
  assert.equal(await unsealString(sealed), 'secret-invite-token');

  const obj = { current_address: '123 Main St', monthly_income: '4500' };
  const sealedObj = await sealJson(obj);
  assert.ok(sealedObj.enc.startsWith('hs1:'));
  assert.deepEqual(await unsealJson(sealedObj), obj);
});

await test('receive-application wires dynamic payment mode, member_uid, and sync finalization', () => {
  const src = read('supabase/functions/receive-application/index.ts');
  assert.ok(!src.includes("const householdPaymentMode = 'centralized';"), 'must not hardcode centralized mode');
  assert.ok(src.includes('normalizeHouseholdPaymentMode'), 'must normalize household payment mode');
  assert.ok(src.includes('fee_payer_role'), 'must persist fee_payer_role');
  assert.ok(src.includes('member_uid'), 'must persist member_uid');
  assert.ok(src.includes('household_sync_sessions'), 'must finalize household_sync_sessions');
  assert.ok(src.includes('household_sync_documents'), 'must promote staged household_sync_documents');
  assert.ok(src.includes('uidToApplicantId'), 'must map staged documents by member_uid');
});

await test('household-sync function strips raw SSN and keeps disallowed payment methods blocked', () => {
  const src = read('supabase/functions/household-sync/index.ts');
  assert.ok(src.includes("DISALLOWED_PAYMENT_METHODS = new Set(['zelle', 'other'])"));
  assert.ok(src.includes('const { ssn: _rawSsn, ...safePayload } = payload;'));
  assert.ok(src.includes('invite_token_hash'));
  assert.ok(!src.includes('primary_payload:') || !src.includes('return jsonOk({\n      success: true,\n      member:'));
});

await test('supabase/config.toml registers household-sync with verify_jwt = false', () => {
  const toml = read('supabase/config.toml');
  assert.match(toml, /\[functions\.household-sync\][\s\S]*?verify_jwt\s*=\s*false/);
});

await test('backfill migration is idempotent and leaves legacy statuses untouched', () => {
  const sql = read('supabase/migrations/20261229000005_household_sync_backfill_and_audit.sql');
  assert.ok(sql.includes('WHERE member_uid IS NULL'));
  assert.ok(sql.includes('WHERE fee_payer_role IS NULL'));
  assert.ok(!/\bDELETE\b/i.test(sql), 'migration must not delete rows');
  assert.ok(!/\bDROP\b/i.test(sql), 'migration must not drop objects');
});

await test('apply form and JS wire household payment coordination fields', () => {
  const html = read('apply/index.html');
  assert.ok(html.includes('id="householdPaymentModeCard"'));
  assert.ok(html.includes('id="householdPaymentMode"'));
  assert.ok(html.includes('id="feePayerDetails"'));
  assert.ok(html.includes('id="feePayerRole"'));
  assert.ok(html.includes('id="feePayerName"'));
  assert.ok(html.includes('id="feePayerEmail"'));

  const js = read('apply/js/script.js');
  assert.ok(js.includes("'Household Payment Mode'"));
  assert.ok(js.includes("'Fee Payer Role'"));
  assert.ok(js.includes('householdPaymentModeCard'));
});

console.log(`\nALL ${passed}/${passed} HOUSEHOLD SYNC TESTS PASSED`);
