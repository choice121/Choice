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

await test('cp-qr.js generates valid offline SVG QR markup', async () => {
  const vm = await import('node:vm');
  const code = read('js/cp-qr.js');
  const ctx = { window: {}, globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(code, ctx);
  assert.ok(ctx.window.CPQR && typeof ctx.window.CPQR.toSvg === 'function', 'CPQR.toSvg must exist');
  const svg = ctx.window.CPQR.toSvg('https://choice-properties-site.pages.dev/co-applicant-consent.html#token=test_token_123456', { size: 180, margin: 3 });
  assert.ok(svg.startsWith('<svg '), 'QR output must be an inline SVG');
  assert.ok(svg.includes('</svg>'), 'QR SVG must be properly closed');
  assert.ok(svg.includes('<path '), 'QR SVG must contain encoded path data');
});

await test('invite hub tracking migration is idempotent and has NO automated reminder/cron objects', () => {
  const sql = read('supabase/migrations/20261229000006_household_invite_hub_tracking.sql');
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS opened_at'));
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS open_count'));
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS invite_token_enc'));
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS invite_opened_at'));
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS invite_open_count'));
  assert.ok(!/\bDELETE\b/i.test(sql), 'migration must not delete rows');
  assert.ok(!/\bDROP\b/i.test(sql), 'migration must not drop objects');
  const ddlOnly = sql.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n');
  assert.ok(!/cron|reminder_queue|reminder_schedule|auto_remind/i.test(ddlOnly), 'must not include automated reminder or cron objects');
});

await test('manage-household-invite enforces auth, duplicate email checks, and config registration', () => {
  const src = read('supabase/functions/manage-household-invite/index.ts');
  assert.ok(src.includes("from('admin_roles')"), 'must verify admin JWT against admin_roles');
  assert.ok(src.includes('userEmail === appEmail'), 'must verify authenticated primary applicant email');
  assert.ok(src.includes('verifyPortalUploadToken'), 'must verify HMAC portal_upload_token');
  assert.ok(src.includes("eq('application_id', applicationUuid)") && src.includes("ilike('email', nextEmail)"), 'must guard duplicate emails within the same app');
  assert.ok(!/cron|reminder_queue|auto_remind/i.test(src), 'must not add automated reminders');

  const toml = read('supabase/config.toml');
  assert.match(toml, /\[functions\.manage-household-invite\][\s\S]*?verify_jwt\s*=\s*false/);
});

await test('receive-application seals invite_token_enc and returns pending_invites', () => {
  const src = read('supabase/functions/receive-application/index.ts');
  assert.ok(src.includes('invite_token_enc'), 'must store sealed invite token');
  assert.ok(src.includes('pending_invites'), 'must return pending_invites for instant Share Hub');
});

await test('confirm-co-applicant-screening tracks opens and blocks disallowed payment methods', () => {
  const src = read('supabase/functions/confirm-co-applicant-screening/index.ts');
  assert.ok(src.includes('invite_opened_at'), 'must track applicant open timestamp');
  assert.ok(src.includes('invite_open_count'), 'must track open count');
  assert.ok(src.includes('zelle') && src.includes('other'), 'must block disallowed payment methods');
});

await test('unified co-applicant-consent supports sync_token, handoff, progress, and never stores raw SSN in draft storage', () => {
  const html = read('co-applicant-consent.html');
  assert.ok(html.includes('id="consent-progress-wrap"'));
  assert.ok(html.includes('id="member-payment-block"'));
  assert.ok(html.includes('id="mb-pay-primary"'));

  const js = read('js/tenant/co-applicant-consent.js');
  assert.ok(js.includes('sync_token'), 'must support pre-submit sync_token');
  assert.ok(js.includes('handoff'), 'must support ?handoff=1 mode');
  const draftMatch = js.match(/DRAFT_FIELD_IDS\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(draftMatch, 'must define DRAFT_FIELD_IDS');
  assert.ok(!draftMatch[1].includes('mb-ssn'), 'DRAFT_FIELD_IDS must never include raw SSN field');
});

await test('Share Hub scripts and readiness controls are wired across success, apply, portal, and admin', () => {
  for (const rel of ['apply/success.html', 'apply/index.html', 'tenant/portal.html', 'admin/applications.html']) {
    const html = read(rel);
    assert.ok(html.includes('/js/cp-qr.js'), `${rel} must load cp-qr.js`);
    assert.ok(html.includes('/js/cp-household-share.js'), `${rel} must load cp-household-share.js`);
  }
  assert.ok(read('apply/success.html').includes('id="householdShareHubCard"'));
  assert.ok(read('apply/index.html').includes('id="preSubmitSyncBox"'));
  assert.ok(read('admin/applications.html').includes('id="household-filter"'));
  assert.ok(read('js/tenant/portal.js').includes('hydratePortalHouseholdShareHub'));
  assert.ok(read('js/admin/applications.js').includes('hydrateAdminHouseholdHub'));
});

await test('send-co-applicant-consent seals invite_token_enc for Share Hub visibility', () => {
  const src = read('supabase/functions/send-co-applicant-consent/index.ts');
  assert.ok(src.includes('sealString'), 'must import sealString');
  assert.ok(src.includes('invite_token_enc'), 'must persist sealed invite_token_enc');
});

await test('receipts include designated fee payer and coordination mode', () => {
  const dl = read('supabase/functions/download-payment-receipt/index.ts');
  assert.ok(dl.includes('fee_payer_role') && dl.includes('fee_payer_name') && dl.includes('fee_payer_email'));
  const pr = read('supabase/functions/_shared/payment-receipts.ts');
  assert.ok(pr.includes('Fee Coordination:'));
});

await test('Share Hub warns inline before switching opened/active link to Primary Entry and success card links to My Portal', () => {
  const hub = read('js/cp-household-share.js');
  assert.ok(hub.includes('data-hub-confirm-box'), 'must render inline confirm box');
  assert.ok(hub.includes('Confirm Switch'), 'must prompt before switching opened/active link');
  assert.ok(!/window\.confirm\s*\(/.test(hub), 'must not use window.confirm inside iframe');

  assert.ok(read('apply/success.html').includes('id="shareHubPortalNote"'));
  assert.ok(read('apply/js/success.js').includes('shareHubPortalNote'));
});

await test('admin readiness filter queries live application_applicants rows and build script stamps ?v=', () => {
  const adminJs = read('js/admin/applications.js');
  assert.ok(adminJs.includes('pendingByAppId') && adminJs.includes(".from('application_applicants')"));

  const copyScript = read('scripts/copy-static-to-dist.js');
  assert.ok(copyScript.includes('stampHtmlAssets') && copyScript.includes('BUILD_VERSION'));

  assert.ok(fs.existsSync(path.join(root, 'tests/household-hub.spec.mjs')));
});

await test('co-applicant consent links parse #token= hash, use primary_completed, and coerce screening booleans', () => {
  const applyHtml = read('apply/index.html');
  assert.ok(applyHtml.includes("hs.get('token')"), 'apply/index.html must redirect #token= hash links');

  const consentJs = read('js/tenant/co-applicant-consent.js');
  assert.ok(consentJs.includes("hs.get('token')"), 'co-applicant-consent.js must parse #token= hash');
  assert.ok(!consentJs.includes("'primary_entered'"), 'co-applicant-consent.js must not check legacy primary_entered');
  assert.ok(consentJs.includes("'primary_completed'"), 'co-applicant-consent.js must check primary_completed');
  assert.ok(consentJs.includes('parseBoolRadio'), 'co-applicant-consent.js must coerce Yes/No radio answers to booleans');
  assert.ok(consentJs.includes('memberPayActionBox'), 'co-applicant-consent.js must show payment CTA for split/designated payers');

  const confirmFn = read('supabase/functions/confirm-co-applicant-screening/index.ts');
  assert.ok(confirmFn.includes('toBoolOrUndefined'), 'confirm-co-applicant-screening must coerce string Yes/No to boolean');
  assert.ok(confirmFn.includes('reference_2_name'), 'confirm-co-applicant-screening must persist reference_2_* fields');
  assert.ok(confirmFn.includes('amount_due_for_member'), 'confirm-co-applicant-screening must return amount_due_for_member');
});

await test('fee math, household credit, Zelle removal, and per-applicant receipts are aligned end-to-end', () => {
  const receiveFn = read('supabase/functions/receive-application/index.ts');
  assert.ok(receiveFn.includes('toBoolOpt'), 'receive-application must coerce pre-sync boolean strings');
  assert.ok(receiveFn.includes('isCoveredByOtherMember'), 'receive-application must support member_covered without forcing primary payment method');

  const scriptJs = read('apply/js/script.js');
  assert.ok(scriptJs.includes('primaryAmountDue'), 'apply/js/script.js must pass primaryAmountDue into lastSuccessSummary');
  assert.ok(scriptJs.includes('isCoveredByOtherMember'), 'apply/js/script.js must compute $0 primary due for member_covered');

  const successJs = read('apply/js/success.js');
  assert.ok(successJs.includes('primaryAmountDue'), 'apply/js/success.js must show and message exact primaryAmountDue');
  assert.ok(successJs.includes('Entire Household'), 'apply/js/success.js must reflect household-wide credit');

  const adminJs = read('js/admin/applications.js');
  assert.ok(!/value:\s*'Zelle'/i.test(adminJs), 'admin applications.js must not offer Zelle option');
  assert.ok(!/Zelle\s*\/\s*ACH/i.test(adminJs), 'admin applications.js placeholder must not suggest Zelle');
  assert.ok(adminJs.includes("name:'applicant_id'"), 'admin manual receipt sheet must allow selecting paying member');

  const receiptFn = read('supabase/functions/issue-payment-receipt/index.ts');
  assert.ok(receiptFn.includes("=== 'zelle'"), 'issue-payment-receipt must block Zelle');
  assert.ok(receiptFn.includes('applicant_id'), 'issue-payment-receipt must accept optional applicant_id');

  const receiptShared = read('supabase/functions/_shared/payment-receipts.ts');
  assert.ok(receiptShared.includes('applicantId?: string | null'), 'issueManualPaymentReceipt must support applicantId');
});

console.log(`\nALL ${passed}/${passed} HOUSEHOLD SYNC TESTS PASSED`);
