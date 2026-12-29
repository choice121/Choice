#!/usr/bin/env node
/**
 * Unit & integration tests for src/extractors/shared-card-engine.js
 * Verifies Zero-Tab Search-Card Quick-Save payload construction,
 * batch-scoped visual state checks, prohibited profile screening,
 * and mobile/desktop photo cap parity.
 */
import assert from 'assert';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const extractors = require('../chrome-extension/shared-extractors.js');

// Ensure globalThis.CP_Extractors is registered for shared-card-engine.js
globalThis.CP_Extractors = extractors;
const { createEngine } = require('../src/extractors/shared-card-engine.js');

let pass = 0;
let fail = 0;
function test(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('OK   ' + name);
  } catch (err) {
    fail += 1;
    console.error('FAIL ' + name + ' - ' + err.message);
  }
}

console.log('CP_CardEngine verification suite\n');

test('buildSubmitPayload preserves HDP richness, lossless details, batch scope, and zero_tab_card_save provenance', () => {
  const engine = createEngine();
  // Set up minimal ctx via start or internal closure via a direct _testHooks scenario:
  // Re-initialize with mock ctx using start() on a mock minimal environment or direct context
  const html = '<html><body><script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({
    props: {
      pageProps: {
        componentProps: {
          gdpClientCache: JSON.stringify({
            k: {
              property: {
                zpid: 88112233,
                homeStatus: 'FOR_RENT',
                address: { streetAddress: '608 Maple Ave', city: 'Yukon', state: 'OK', zipcode: '73099' },
                price: 1595,
                bedrooms: 3,
                bathrooms: 2.5,
                livingArea: 1450,
                homeType: 'DUPLEX',
                description: 'Great duplex with 2.5 baths and fenced yard.',
                responsivePhotos: [
                  { caption: 'Front', subjectType: 'Exterior', mixedSources: { jpeg: [{ width: 1536, url: 'https://photos.zillowstatic.com/fp/11112222333344445555666677778811-uncropped_scaled_within_1536_1152.jpg' }] } },
                  { caption: 'Living', subjectType: 'Living Room', mixedSources: { jpeg: [{ width: 1536, url: 'https://photos.zillowstatic.com/fp/11112222333344445555666677778812-uncropped_scaled_within_1536_1152.jpg' }] } },
                  { caption: 'Kitchen', subjectType: 'Kitchen', mixedSources: { jpeg: [{ width: 1536, url: 'https://photos.zillowstatic.com/fp/11112222333344445555666677778813-uncropped_scaled_within_1536_1152.jpg' }] } },
                  { caption: 'Bath', subjectType: 'Bathroom', mixedSources: { jpeg: [{ width: 1536, url: 'https://photos.zillowstatic.com/fp/11112222333344445555666677778814-uncropped_scaled_within_1536_1152.jpg' }] } }
                ],
                attributionInfo: { brokerName: 'Oakwood Realty', agentName: 'Sam Agent' }
              }
            }
          })
        }
      }
    }
  }) + '</script></body></html>';

  const hdp = extractors.extractZillowFromHtml(html, 'https://www.zillow.com/homedetails/608-Maple-Ave-Yukon-OK-73099/88112233_zpid/');
  const hydrated = extractors.hydrateZillowCardPayload(hdp, { zpid: '88112233', lat: 35.506, lng: -97.762 }, { zpid: '88112233' }, '');

  const payload = engine._testHooks.buildSubmitPayload(hydrated, 'tier1_ssr_html');
  assert.strictEqual(payload.source, 'zillow');
  assert.strictEqual(payload.source_listing_id, '88112233');
  assert.strictEqual(payload.address, '608 Maple Ave');
  assert.strictEqual(payload.city, 'Yukon');
  assert.strictEqual(payload.state, 'OK');
  assert.strictEqual(payload.zip, '73099');
  assert.strictEqual(payload.lat, 35.506);
  assert.strictEqual(payload.lng, -97.762);
  assert.strictEqual(payload.bathrooms, 2.5);
  assert.strictEqual(payload.half_bathrooms, 1);
  assert.strictEqual(payload.property_type, 'DUPLEX');
  assert.strictEqual(payload.application_fee, 50);
  assert.strictEqual(payload.security_deposit, 1595);
  assert.strictEqual(payload.field_provenance.hydration_tier, 'tier1_ssr_html');
  assert.strictEqual(payload.field_provenance.zero_tab_card_save, true);
  assert.ok(payload.field_provenance.save_nonce);
  const imgs = JSON.parse(payload.original_image_urls);
  assert.strictEqual(imgs.length, 4);
  assert.strictEqual(imgs[0].caption, 'Front');
  assert.strictEqual(imgs[0].room_label, 'Exterior');
});

test('computeCardVisualState distinguishes published, in-batch, other-batch, for-sale, prohibited, and ready cards', () => {
  const engine = createEngine();
  engine._testHooks.setProhibitedProfiles([
    { canonical_name: 'Blocked Manager', aliases: ['Blocked PM'], zillow_profile_urls: [], match_mode: 'token_phrase' }
  ]);
  engine._testHooks.setBatchCheckCache({
    'inbox:1001': { exists_in_scope: false, published: true, other_batches: [] },
    'inbox:1002': { exists_in_scope: true, published: false, batch_id: '4821', other_batches: [] },
    'inbox:1003': { exists_in_scope: false, published: false, other_batches: ['1905'] }
  });

  const sPublished = engine._testHooks.computeCardVisualState({ zpid: '1001', card: { zpid: '1001', statusType: 'FOR_RENT' } });
  assert.strictEqual(sPublished.kind, 'published');

  const sInBatch = engine._testHooks.computeCardVisualState({ zpid: '1002', card: { zpid: '1002', statusType: 'FOR_RENT' } });
  assert.strictEqual(sInBatch.kind, 'in_pipeline');
  assert.ok(sInBatch.label.includes('#4821'));

  const sOtherBatch = engine._testHooks.computeCardVisualState({
    zpid: '1003',
    card: { zpid: '1003', statusType: 'FOR_RENT', carousel_photos: ['https://photos.zillowstatic.com/fp/a.jpg', 'https://photos.zillowstatic.com/fp/b.jpg'] }
  });
  assert.strictEqual(sOtherBatch.kind, 'ready');
  assert.strictEqual(sOtherBatch.subLabel, '#1905');
  assert.ok(sOtherBatch.label.includes('2📸'));

  const sForSale = engine._testHooks.computeCardVisualState({ zpid: '1004', card: { zpid: '1004', statusType: 'FOR_SALE' } });
  assert.strictEqual(sForSale.kind, 'for_sale');

  const sBlocked = engine._testHooks.computeCardVisualState({ zpid: '1005', card: { zpid: '1005', statusType: 'FOR_RENT', broker_name: 'Blocked PM Homes' } });
  assert.strictEqual(sBlocked.kind, 'prohibited');
});

test('syncSettings updates card engine filter defaults cleanly', () => {
  const engine = createEngine();
  engine.syncSettings({
    offlineQueue: false,
    autoSkipForSale: false,
    autoSkipDuplicates: true,
    autoSkipProhibited: true,
    bgTabFallback: true
  });
  const s = engine._testHooks.getSettings();
  assert.strictEqual(s.offlineQueue, false);
  assert.strictEqual(s.autoSkipForSale, false);
  assert.strictEqual(s.autoSkipDuplicates, true);
  assert.strictEqual(s.autoSkipProhibited, true);
  assert.strictEqual(s.bgTabFallback, true);
});

test('registerFavoritesItems + countUnsavedAll include off-screen paginated Favorites while respecting skips', () => {
  const engine = createEngine();
  engine._testHooks.setFavoritesState({ isFavoritesMode: true, reportedTotal: 32 });
  engine._testHooks.setProhibitedProfiles([
    { canonical_name: 'Blocked PM', aliases: ['Blocked PM'], zillow_profile_urls: [], match_mode: 'token_phrase' }
  ]);
  engine._testHooks.setBatchCheckCache({
    'inbox:7002': { exists_in_scope: true, published: false, batch_id: null, other_batches: [] }
  });

  const added = engine._testHooks.registerFavoritesItems([
    { zpid: '7001', address: '100 First St', statusType: 'FOR_RENT', monthly_rent: 1500 },
    { zpid: '7002', address: '200 Second St', statusType: 'FOR_RENT', monthly_rent: 1600 },
    { zpid: '7003', address: '300 Sale St', statusType: 'FOR_SALE', price: 350000 },
    { zpid: '7004', address: '400 Blocked St', statusType: 'FOR_RENT', broker_name: 'Blocked PM' },
    { zpid: '7005', address: '500 Offscreen Fifth St', statusType: 'FOR_RENT', monthly_rent: 1850 }
  ]);
  assert.deepStrictEqual(added, ['7001', '7002', '7003', '7004', '7005']);
  const unsaved = engine._testHooks.countUnsavedAll();
  assert.deepStrictEqual(unsaved, ['7001', '7005']);
});

test('isLosslessHdpPayload rejects sparse card stubs and accepts full HDP SSR/GraphQL/bg-tab records', () => {
  const engine = createEngine();
  assert.strictEqual(engine._testHooks.isLosslessHdpPayload({ address: '1 Main St' }, 'tier0_card_stub', null), false);
  assert.strictEqual(
    engine._testHooks.isLosslessHdpPayload(
      {
        address: '1 Main St',
        description: 'Bright 3 bedroom brick home with updated kitchen.',
        original_image_urls: JSON.stringify(['https://photos.zillowstatic.com/fp/a.jpg', 'https://photos.zillowstatic.com/fp/b.jpg'])
      },
      'tier0_cache',
      null
    ),
    true
  );
  assert.strictEqual(
    engine._testHooks.isLosslessHdpPayload({ address: '1 Main St' }, 'tier1_ssr_html', { zpid: '1' }),
    true
  );
});

test('applySubmissionResult logs explicit failedRecords on failure and clears on retry success (zero silent failures)', () => {
  const engine = createEngine();
  engine._testHooks.registerFavoritesItems([
    { zpid: '8001', address: '800 Retry Ave', statusType: 'FOR_RENT', monthly_rent: 1900 }
  ]);
  const rec = { zpid: '8001', card: { zpid: '8001', address: '800 Retry Ave' } };

  const resFail = engine._testHooks.applySubmissionResult({ rec, zpid: '8001', warnings: [] }, { ok: false, error: 'HTTP 502 Gateway Timeout' });
  assert.strictEqual(resFail, 'failed');
  let failed = engine._testHooks.getFailedRecords();
  assert.strictEqual(failed.length, 1);
  assert.strictEqual(failed[0].zpid, '8001');
  assert.ok(failed[0].reason.includes('502'));

  const resOk = engine._testHooks.applySubmissionResult({ rec, zpid: '8001', warnings: [] }, { ok: true, id: 'uuid-8001' });
  assert.strictEqual(resOk, 'saved');
  failed = engine._testHooks.getFailedRecords();
  assert.strictEqual(failed.length, 0);
});

test('autoUnheartAfterSave queues ZPID strictly on confirmed saved/duplicate in Favorites mode and never on offline queue or errors', () => {
  const engine = createEngine();
  engine.syncSettings({ autoUnheartAfterSave: true });
  engine._testHooks.setFavoritesState({ isFavoritesMode: true, reportedTotal: 5 });

  // Offline queued -> NEVER unheart
  const queuedRec = { zpid: '9001', card: { zpid: '9001', address: '9001 Queue Ln' } };
  assert.strictEqual(engine._testHooks.applySubmissionResult({ rec: queuedRec, zpid: '9001', warnings: [] }, { queued: true }), 'saved');
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), []);

  // Failed -> NEVER unheart
  const failRec = { zpid: '9002', card: { zpid: '9002', address: '9002 Fail Ln' } };
  assert.strictEqual(engine._testHooks.applySubmissionResult({ rec: failRec, zpid: '9002', warnings: [] }, { ok: false, error: 'Timeout' }), 'failed');
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), []);

  // Confirmed ok -> queues for auto-unheart
  const okRec = { zpid: '9003', card: { zpid: '9003', address: '9003 Saved Ln' } };
  assert.strictEqual(engine._testHooks.applySubmissionResult({ rec: okRec, zpid: '9003', warnings: [] }, { ok: true, id: 'uuid-9003' }), 'saved');
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), ['9003']);

  // Confirmed duplicate -> queues for auto-unheart
  const dupRec = { zpid: '9004', card: { zpid: '9004', address: '9004 Dup Ln' } };
  assert.strictEqual(engine._testHooks.applySubmissionResult({ rec: dupRec, zpid: '9004', warnings: [] }, { duplicate: true, id: 'uuid-9004' }), 'saved');
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), ['9003', '9004']);

  // Non-favorites mode -> NEVER queues even when confirmed ok
  engine._testHooks.clearPendingUnheartZpids();
  engine._testHooks.setFavoritesState({ isFavoritesMode: false });
  const searchRec = { zpid: '9005', card: { zpid: '9005', address: '9005 Search Ln' } };
  assert.strictEqual(engine._testHooks.applySubmissionResult({ rec: searchRec, zpid: '9005', warnings: [] }, { ok: true, id: 'uuid-9005' }), 'saved');
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), []);
});

test('isSniperMounted starts false (lazy mount) and substituteZpidInTemplate updates URL query and GraphQL JSON payloads', () => {
  const engine = createEngine();
  assert.strictEqual(engine._testHooks.isSniperMounted(), false);

  const req = engine._testHooks.substituteZpidInTemplate({
    zpid: '11111',
    url: 'https://www.zillow.com/myzillow/api/favorites?zpid=11111&operation=delete',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ variables: { zpid: 11111, input: { propertyId: '11111' } } })
  }, '55443322');

  assert.ok(req && req.url.includes('zpid=55443322'));
  assert.strictEqual(req.url.includes('11111'), false);
  const parsedBody = JSON.parse(req.body);
  assert.strictEqual(parsedBody.variables.zpid, 55443322);
  assert.strictEqual(parsedBody.variables.input.propertyId, '55443322');
});

test('v42: buildSubmitPayload forwards dual-listed/leasing/maintenance fields and smart-trims oversized source_raw_payload without wiping resoFacts', () => {
  const engine = createEngine();
  const hugeNearby = new Array(22000).fill('x').join('');
  const payload = engine._testHooks.buildSubmitPayload({
    source_listing_id: '44556677',
    address: '901 Elm St',
    city: 'Edmond',
    state: 'OK',
    zip: '73034',
    monthly_rent: 1950,
    is_dual_listed: true,
    rental_eligibility_status: 'dual_listed_verify_rent',
    missing_detail_stage: true,
    cleaning_fee: 200,
    cleaning_fee_refundable: false,
    key_deposit: 50,
    minimum_income_multiplier: 3,
    minimum_credit_score: 640,
    required_documents: ['Photo ID', 'Pay Stubs'],
    source_raw_payload: {
      zpid: '44556677',
      homeStatus: 'FOR_SALE',
      resoFacts: { roofType: 'Composition', heating: ['Forced Air'] },
      buildingAttributes: { customAmenities: ['Storm Shelter'] },
      atAGlanceFacts: [{ factLabel: 'Cooling', factValue: 'Central' }],
      specialOffers: ['1 Month Free'],
      nearbyProperties: new Array(100).fill(hugeNearby)
    }
  }, 'tier1_ssr_html');

  assert.strictEqual(payload.is_dual_listed, true);
  assert.strictEqual(payload.rental_eligibility_status, 'dual_listed_verify_rent');
  assert.strictEqual(payload.missing_detail_stage, true);
  assert.strictEqual(payload.cleaning_fee, 200);
  assert.strictEqual(payload.cleaning_fee_refundable, false);
  assert.strictEqual(payload.key_deposit, 50);
  assert.strictEqual(payload.minimum_income_multiplier, 3);
  assert.strictEqual(payload.minimum_credit_score, 640);
  assert.deepStrictEqual(payload.required_documents, ['Photo ID', 'Pay Stubs']);
  assert.ok(payload.source_raw_payload && payload.source_raw_payload.resoFacts);
  assert.strictEqual(payload.source_raw_payload.resoFacts.roofType, 'Composition');
  assert.strictEqual(payload.source_raw_payload.nearbyProperties, undefined);

  const sDual = engine._testHooks.computeCardVisualState({
    zpid: '44556677',
    card: { zpid: '44556677', statusType: 'FOR_SALE', isDualListed: true, monthly_rent: 1950, source_raw_payload: { isForSale: true, isDualListed: true } }
  });
  assert.strictEqual(sDual.kind, 'ready');
  assert.ok(sDual.label.includes('Dual-Listed'));
});

test('v42.3: isConfirmedUnsaveResponse rejects false/errors/isFavorite:true payloads and accepts confirmed removals', () => {
  const engine = createEngine();
  const check = engine._testHooks.isConfirmedUnsaveResponse;

  assert.strictEqual(check(null), true);
  assert.strictEqual(check({ data: { removeSavedHome: true } }), true);
  assert.strictEqual(check({ data: { removeSavedHome: { success: true, isFavorite: false } } }), true);
  assert.strictEqual(check({ ok: true, removed: true }), true);

  assert.strictEqual(check({ success: false }), false);
  assert.strictEqual(check({ ok: false }), false);
  assert.strictEqual(check({ removed: false }), false);
  assert.strictEqual(check({ isFavorite: true }), false);
  assert.strictEqual(check({ saved: true }), false);
  assert.strictEqual(check({ errors: [{ message: 'Unauthorized' }] }), false);
  assert.strictEqual(check({ data: { removeSavedHome: false } }), false);
  assert.strictEqual(check({ data: { removeSavedHome: { success: false } } }), false);
  assert.strictEqual(check({ data: { removeSavedHome: { isFavorite: true } } }), false);
  assert.strictEqual(check({ data: {}, errors: [{ message: 'Bad query' }] }), false);
});

test('v42.3: applySubmissionResult queues auto-unheart only on confirmed server save (never on queued/failed)', () => {
  const engine = createEngine();
  engine._testHooks.setFavoritesState({ isFavoritesMode: true, reportedTotal: 3 });
  engine._testHooks.clearPendingUnheartZpids();

  const rec = { zpid: '990011', card: { zpid: '990011', address: '123 Test St' }, wrapEl: null };
  engine._testHooks.applySubmissionResult({ zpid: '990011', rec }, { ok: false, queued: true });
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), []);

  engine._testHooks.applySubmissionResult({ zpid: '990011', rec }, { ok: false, error: 'Server 500' });
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), []);

  engine._testHooks.applySubmissionResult({ zpid: '990011', rec }, { ok: true, id: 'pipe-1', status: 'scraped' });
  assert.deepStrictEqual(engine._testHooks.getPendingUnheartZpids(), ['990011']);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail > 0 ? 1 : 0);
