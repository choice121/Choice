#!/usr/bin/env node
// ============================================================================
// Choice Properties — Zero-Dependency Terms Policy & Anti-Fingerprint Test Suite
// Run: node scripts/test-terms-policy.mjs   (or npm run test:terms)
// ============================================================================

import assert from 'node:assert/strict';
import {
  computeEffectiveDeposit,
  computeMoveInCredit,
  checkTermsConflicts,
  validateManualDescription,
  extractSourceCommercialFacts,
} from '../supabase/functions/_shared/terms-policy.ts';
import {
  applyHonestUtilityDefaults,
  NEVER_INVENT_UTILITY_KEYS,
} from '../supabase/functions/_shared/utility-matrix.ts';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n        ') : err}`);
  }
}

console.log('Choice Properties — Terms Policy Tests\n');

// ── 1. computeEffectiveDeposit ───────────────────────────────────────────────
test('deposit: zero_deposit returns 0', () => {
  assert.equal(computeEffectiveDeposit(1600, { mode: 'zero_deposit', amount: 0, refundable: true }, 1600), 0);
});

test('deposit: fixed_amount $500 returns 500', () => {
  assert.equal(computeEffectiveDeposit(1600, { mode: 'fixed_amount', amount: 500, refundable: true }, 1600), 500);
});

test('deposit: fixed_amount $1,000 returns 1000', () => {
  assert.equal(computeEffectiveDeposit(1600, { mode: 'fixed_amount', amount: 1000, refundable: true }, null), 1000);
});

test('deposit: half_month_rent rounds correctly', () => {
  assert.equal(computeEffectiveDeposit(1595, { mode: 'half_month_rent', refundable: true }, null), 798);
});

test('deposit: one_month_rent matches monthly rent', () => {
  assert.equal(computeEffectiveDeposit(1800, { mode: 'one_month_rent', refundable: true }, 500), 1800);
});

test('deposit: installment_split returns configured total deposit amount', () => {
  assert.equal(computeEffectiveDeposit(1800, { mode: 'installment_split', amount: 1000, installments: 2, refundable: true }, null), 1000);
});

test('deposit: explicit 0 deposit is preserved when policy is absent', () => {
  assert.equal(computeEffectiveDeposit(1500, null, 0), 0);
});

// ── 2. computeMoveInCredit ───────────────────────────────────────────────────
test('move-in credit: flat discount clamps at monthly rent', () => {
  assert.equal(computeMoveInCredit(1500, 100, { type: 'first_month_discount_flat', amount: 500, label: '$500 off' }), 500);
  assert.equal(computeMoveInCredit(400, 100, { type: 'first_month_discount_flat', amount: 500, label: '$500 off' }), 400);
});

test('move-in credit: percentage discount', () => {
  assert.equal(computeMoveInCredit(2000, 0, { type: 'first_month_discount_pct', percent: 25, label: '25% off' }), 500);
});

test('move-in credit: free_weeks calculation', () => {
  assert.equal(computeMoveInCredit(2600, 0, { type: 'free_weeks', weeks: 2, label: '2 weeks free' }), 1200);
});

test('move-in credit: waived_admin_fee returns adminFee', () => {
  assert.equal(computeMoveInCredit(1500, 175, { type: 'waived_admin_fee', label: 'Admin fee waived' }), 175);
});

// ── 3. checkTermsConflicts ───────────────────────────────────────────────────
test('conflicts: HOA 12-month minimum blocks shorter minimum lease', () => {
  const sf = extractSourceCommercialFacts({
    original_description: 'Spacious brick home. HOA requires a 12-month minimum lease.',
  });
  const conflicts = checkTermsConflicts({ sourceFacts: sf, minimumLeaseMonths: 6 });
  const blocker = conflicts.find((c) => c.code === 'hoa_lease_minimum_conflict' && c.severity === 'block');
  assert.ok(blocker, 'Expected hoa_lease_minimum_conflict blocker');
});

test('conflicts: gas warning fires when source does not mention gas', () => {
  const sf = extractSourceCommercialFacts({
    original_description: 'All-electric bungalow with central air and fenced backyard.',
  });
  const conflicts = checkTermsConflicts({
    sourceFacts: sf,
    utilityMatrix: { gas: { responsibility: 'tenant', billing_method: 'direct_account' } },
  });
  assert.ok(conflicts.some((c) => c.code === 'gas_unconfirmed_on_listing' && c.severity === 'warn'));
});

test('conflicts: warns when 3+ major incentives are stacked', () => {
  const conflicts = checkTermsConflicts({
    sourceFacts: null,
    depositPolicy: { mode: 'zero_deposit', amount: 0, refundable: true },
    moveInSpecial: { type: 'first_month_discount_flat', amount: 500, label: '$500 off' },
    screeningPolicy: { credit_policy: 'no_credit_check' },
  });
  assert.ok(conflicts.some((c) => c.code === 'too_many_stacked_incentives' && c.severity === 'warn'));
});

// ── 4. validateManualDescription ─────────────────────────────────────────────
test('description: blocks $50 application fee leak in prose', () => {
  const res = validateManualDescription({
    description: 'Bright three-bedroom brick home near quiet residential streets with a fenced yard, covered patio, and updated kitchen counters. Application Fee: $50. Schedule your review today and settle into comfortable living with practical storage throughout.',
  });
  assert.equal(res.ok, false);
  assert.ok(res.blockers.some((b) => b.startsWith('application_fee_in_description')));
});

test('description: blocks duplicate opening phrase with batch peer', () => {
  const peer = 'Tucked along Maple Street, this corner brick house pairs an open kitchen with a covered back porch, wide driveway parking, and generous closet space near neighborhood parks and groceries.';
  const candidate = 'Tucked along Maple Street, a single-story craftsman opens to warm oak flooring, stainless steel appliances, shaded yard space, and quiet access to schools and commuter routes.';
  const res = validateManualDescription({ description: candidate, peerDescriptions: [peer] });
  assert.equal(res.ok, false);
  assert.ok(res.blockers.some((b) => b.startsWith('duplicate_opening_phrase')));
});

test('description: warns on cliché wording and dropped key features', () => {
  const orig = 'Spacious three-bedroom ranch with a cozy fireplace, privacy fence, and attached two-car garage near local parks and schools.';
  const candidate = 'Quiet three-bedroom layout tucked on a calm street, offering a modern oasis with clean living areas, bright dining flow, and comfortable bedrooms ready for daily routines.';
  const res = validateManualDescription({ description: candidate, originalDescription: orig });
  assert.ok(res.warnings.some((w) => w.includes('cliche_wording_detected')), 'Expected cliché warning');
  assert.ok(res.warnings.some((w) => w.startsWith('dropped_key_features')), 'Expected dropped feature warning');
  assert.ok(res.metrics.dropped_key_features.includes('fireplace'));
  assert.ok(res.metrics.dropped_key_features.includes('garage'));
});

test('description: clean unique description passes with ok=true', () => {
  const orig = 'Updated brick home featuring a fireplace, fenced backyard, and two-car garage close to grocery stores.';
  const candidate = 'Morning light fills the living room beside the fireplace, flowing straight into a practical dining nook and kitchen. Out back, the fenced backyard gives room to unwind while the two-car garage keeps storage organized just minutes from daily shopping and parks.';
  const res = validateManualDescription({ description: candidate, originalDescription: orig });
  assert.equal(res.ok, true, `Unexpected blockers: ${res.blockers.join(', ')}`);
});

// ── 5. applyHonestUtilityDefaults ────────────────────────────────────────────
test('utilities: never invents gas, septic, well, pool, HOA, or flat fees', () => {
  const result = applyHonestUtilityDefaults({}, 'SINGLE_FAMILY');
  for (const key of NEVER_INVENT_UTILITY_KEYS) {
    assert.equal(result[key].responsibility, 'n/a', `Expected ${key} to stay n/a`);
    assert.equal(result[key].monthly_amount, undefined, `Expected ${key} not to invent monthly_amount`);
  }
  assert.equal(result.electric.responsibility, 'tenant');
  assert.equal(result.electric.verification_tier, 'standard_default');
});

test('utilities: apartment leaves water/sewer/trash as n/a confirm_in_lease', () => {
  const result = applyHonestUtilityDefaults({}, 'APARTMENT');
  assert.equal(result.water.responsibility, 'n/a');
  assert.equal(result.water.billing_method, 'confirm_in_lease');
  assert.equal(result.sewer.billing_method, 'confirm_in_lease');
  assert.equal(result.trash.billing_method, 'confirm_in_lease');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
