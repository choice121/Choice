#!/usr/bin/env node
// ============================================================================
// Choice Properties — Zero-Dependency Terms Policy & Anti-Fingerprint Test Suite
// Run: node scripts/test-terms-policy.mjs   (or npm run test:terms)
// ============================================================================

import assert from 'node:assert/strict';
import {
  CLIENT_TERMS_PRESETS,
  STANDARD_APPLICATION_FEE,
  assignBatchRotation,
  computeEffectiveDeposit,
  computeMoveInCredit,
  checkTermsConflicts,
  sanitizeApplicationFeeDisplay,
  sanitizeClientCue,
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

test('conflicts: blocks when 3+ major incentives are stacked', () => {
  const conflicts = checkTermsConflicts({
    sourceFacts: null,
    depositPolicy: { mode: 'zero_deposit', amount: 0, refundable: true },
    moveInSpecial: { type: 'first_month_discount_flat', amount: 500, label: '$500 off' },
    screeningPolicy: { credit_policy: 'no_credit_check' },
  });
  assert.ok(conflicts.some((c) => c.code === 'too_many_stacked_incentives' && c.severity === 'block'));
});

test('policy: $50 application fee can never be waived', () => {
  assert.equal(STANDARD_APPLICATION_FEE, 50);
  assert.equal(sanitizeApplicationFeeDisplay('waived'), 'structured_only');
  const waivedConflict = checkTermsConflicts({
    sourceFacts: null,
    applicationFeeDisplay: 'waived',
    applicationFee: 0,
  });
  assert.ok(waivedConflict.some((c) => c.code === 'application_fee_must_be_50' && c.severity === 'block'));
});

test('policy: non-eviction presets omit eviction and broken-lease fields', () => {
  for (const preset of CLIENT_TERMS_PRESETS) {
    if (preset.slug === 'second_chance_eviction') {
      assert.equal(preset.screening_policy.eviction_policy, 'case_by_case');
    } else {
      assert.equal(preset.screening_policy.eviction_policy, undefined, `${preset.slug} should omit eviction_policy`);
      assert.equal(preset.screening_policy.broken_lease_policy, undefined, `${preset.slug} should omit broken_lease_policy`);
    }
  }
  const blocked = checkTermsConflicts({
    sourceFacts: null,
    clientCue: 'default',
    screeningPolicy: { eviction_policy: 'case_by_case' },
  });
  assert.ok(blocked.some((c) => c.code === 'eviction_policy_not_opted_in' && c.severity === 'block'));
});

test('conflicts: blocks invalid forced laundry_type values', () => {
  const bad = checkTermsConflicts({ sourceFacts: null, laundryType: 'Washer Maybe' });
  assert.ok(bad.some((c) => c.code === 'invalid_laundry_type' && c.severity === 'block'));
  const good = checkTermsConflicts({ sourceFacts: null, laundryType: 'On-Site Laundry' });
  assert.ok(!good.some((c) => c.code === 'invalid_laundry_type'));
});

test('conflicts: blocks stacking reduced deposit with a move-in special', () => {
  const stacked = checkTermsConflicts({
    sourceFacts: null,
    depositPolicy: { mode: 'fixed_amount', amount: 1000, refundable: true },
    moveInSpecial: { type: 'first_month_discount_flat', amount: 250, label: "$250 off first month's rent" },
  });
  assert.ok(stacked.some((c) => c.code === 'cannot_stack_deposit_benefit_and_move_in_special' && c.severity === 'block'));
});

test('rotation: default cue uses 60% 1x deposit, 20% $1000 deposit only, 20% move-in special only with no stacking', () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: `p-${i + 1}`,
    admin_fee: i === 8 ? 150 : 0,
    monthly_rent: 1600,
    hoa_min_12mo: i === 0,
  }));
  const snap = assignBatchRotation(items, undefined);
  assert.equal(snap.client_cue, 'default');
  assert.equal(snap.eviction_opted_in, false);
  assert.equal(snap.application_fee_waivable, false);
  assert.equal(snap.assignments.length, 10);
  const archetypes = new Set(snap.assignments.map((a) => a.description_archetype));
  assert.equal(archetypes.size, 6, 'Expected all 6 description archetypes rotated');
  let zeroDepCount = 0;
  let standardDepCount = 0;
  let reducedDepCount = 0;
  let specialCount = 0;
  for (const a of snap.assignments) {
    assert.equal(a.application_fee, 50);
    assert.equal(a.application_fee_display, 'structured_only');
    assert.equal(a.screening_policy.eviction_policy, undefined);
    assert.equal(a.screening_policy.broken_lease_policy, undefined);
    assert.equal(a.second_chance_mention_in_description, false);
    assert.equal(a.second_chance_line, null);
    assert.ok(a.writer_persona && a.writer_persona.id, 'Expected writer_persona on assignment');
    if (a.deposit_policy.mode === 'one_month_rent') standardDepCount++;
    if (a.deposit_policy.mode === 'fixed_amount') reducedDepCount++;
    if (a.deposit_policy.mode === 'zero_deposit') zeroDepCount++;
    if (a.move_in_special_config) {
      specialCount++;
      assert.equal(a.deposit_policy.mode, 'one_month_rent', 'Move-in special must pair with standard 1x deposit');
    }
    if (a.move_in_special_config?.type === 'waived_admin_fee') {
      assert.equal(a.pipeline_id, 'p-9', 'waived_admin_fee must only apply when admin_fee > 0');
    }
    assert.notEqual(a.move_in_special_config?.type, 'utility_credit', 'Default rotation should not auto-add utility setup credits');
  }
  assert.equal(zeroDepCount, 0, 'Expected $0 deposit to stay opt-in (zero on default batches)');
  assert.equal(standardDepCount, 8, 'Expected 60% standard-only + 20% special-with-1x-deposit');
  assert.equal(reducedDepCount, 2, 'Expected 20% $1,000 flat deposit');
  assert.equal(specialCount, 2, 'Expected 20% move-in special');
});

test('rotation: eviction_friendly cue keeps 60/20/20 terms, neutral selective second-chance lines (~50%), and HOA 12mo', () => {
  assert.equal(sanitizeClientCue('second-chance'), 'eviction_friendly');
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: `sc-${i + 1}`,
    admin_fee: i === 8 ? 175 : 0,
    monthly_rent: 1500,
    hoa_min_12mo: i === 0,
    source_no_evictions: i === 0,
  }));
  const snap = assignBatchRotation(items, 'eviction-friendly');
  assert.equal(snap.eviction_opted_in, true);
  assert.equal(snap.assignments[0].screening_policy.eviction_policy, 'case_by_case');
  assert.equal(snap.assignments[0].screening_policy.broken_lease_policy, 'case_by_case');
  assert.equal(snap.assignments[0].screening_policy.holding_deposit_window_hours, undefined);
  assert.equal(snap.assignments[0].screening_policy.conditional_approval_note, undefined);
  assert.equal(snap.assignments[0].benefit_summary, '');
  assert.equal(snap.assignments[0].source_conflict, true);
  assert.equal(snap.assignments[0].recommended_action, 'confirm_authorization_or_swap');
  assert.equal(snap.assignments[0].second_chance_mention_in_description, false, 'Source conflict property must not get second-chance copy');
  assert.equal(snap.assignments[0].minimum_lease_months, 12, 'HOA 12mo minimum must be preserved');
  assert.equal(snap.assignments[8].source_conflict, false);
  assert.equal(snap.assignments[8].recommended_action, 'ready');
  assert.equal(snap.assignments[8].minimum_lease_months, 6);
  assert.equal(snap.assignments[8].move_in_special_config?.type, 'waived_admin_fee');
  assert.equal(snap.assignments[8].deposit_policy.mode, 'one_month_rent');
  assert.equal(snap.assignments[8].application_fee, 50);
  assert.ok(snap.assignments[0].word_count_band.min >= 135, 'Expected richer word-count bands');

  const mentioned = snap.assignments.filter((a) => a.second_chance_mention_in_description);
  assert.equal(mentioned.length, 4, 'Expected slots [2,4,7,9] (slot 0 had source_no_evictions conflict)');
  for (const a of mentioned) {
    assert.ok(a.second_chance_line && !/\b(?:friendly|welcome|fresh start)\b/i.test(a.second_chance_line));
  }
});

test('conflicts: blocks Zillow no-evictions / no-broken-leases during eviction_friendly batch', () => {
  const sf = extractSourceCommercialFacts({
    original_description: 'Clean duplex with driveway parking. No broken leases accepted.',
  });
  assert.equal(sf.mentions_no_evictions, true);
  const conflicts = checkTermsConflicts({
    sourceFacts: sf,
    clientCue: 'eviction_friendly',
    screeningPolicy: { eviction_policy: 'case_by_case' },
  });
  assert.ok(conflicts.some((c) => c.code === 'eviction_source_conflict_review_required' && c.severity === 'block'));
});

// ── 4. validateManualDescription ─────────────────────────────────────────────
test('description: blocks $50, waived application fee, and security deposit leaks in prose', () => {
  const res = validateManualDescription({
    description: 'Bright three-bedroom brick home near quiet residential streets with a fenced yard, covered patio, and updated kitchen counters. Application Fee: $50. Schedule your review today and settle into comfortable living with practical storage throughout.',
  });
  assert.equal(res.ok, false);
  assert.ok(res.blockers.some((b) => b.startsWith('application_fee_in_description')));
  const resWaived = validateManualDescription({
    description: 'Sunny two-bedroom townhome with clean tile flooring, attached garage parking, and updated kitchen fixtures near parks and groceries. Waived application fee this week only for quick moves and flexible living.',
  });
  assert.equal(resWaived.ok, false);
  assert.ok(resWaived.blockers.some((b) => b.startsWith('application_fee_in_description')));

  const resDep = validateManualDescription({
    description: 'Sunny three-bedroom brick house with oak flooring, fenced backyard, and wide driveway parking close to groceries. Security deposit is $1,000 for move-in.',
  });
  assert.equal(resDep.ok, false);
  assert.ok(resDep.blockers.some((b) => b.startsWith('deposit_in_description')));
});

test('description: blocks conditional approval and guaranteed approval prose everywhere', () => {
  const cond = validateManualDescription({
    clientCue: 'eviction_friendly',
    description: 'Clean three-bedroom home with a wide driveway, fenced backyard, and functional kitchen layout near neighborhood parks and groceries. Conditional approval may apply following review of current income proof.',
  });
  assert.equal(cond.ok, false);
  assert.ok(cond.blockers.some((b) => b.startsWith('conditional_approval_in_description')));

  const guar = validateManualDescription({
    clientCue: 'eviction_friendly',
    description: 'Updated two-bedroom duplex featuring tile floors, stainless appliances, and private yard space close to shopping. Guaranteed approval is available for applicants looking for a fresh start.',
  });
  assert.equal(guar.ok, false);
  assert.ok(guar.blockers.some((b) => b.startsWith('guaranteed_approval_claim')));
});

test('description: enforces neutral condition-free second-chance line on opt-in batch and blocks extra conditions or default leaks', () => {
  const neutralProse = 'Clean three-bedroom house featuring a wide living room, fenced backyard, and driveway parking near local schools and grocery stores. Prior evictions accepted. Practical kitchen counters and covered porch round out the layout.';
  const defRes = validateManualDescription({ description: neutralProse, clientCue: 'default' });
  assert.equal(defRes.ok, false);
  assert.ok(defRes.blockers.some((b) => b.startsWith('eviction_or_second_chance_in_description')));

  const optRes = validateManualDescription({ description: neutralProse, clientCue: 'eviction_friendly' });
  assert.equal(optRes.ok, true, `Expected neutral opt-in description to pass: ${optRes.blockers.join(', ')}`);
  assert.equal(optRes.warnings.some((w) => w.startsWith('second_chance_tone_should_be_neutral')), false);

  const extraCond = validateManualDescription({
    clientCue: 'eviction_friendly',
    description: 'Clean three-bedroom house with a wide driveway and fenced yard near schools. Prior evictions accepted with verified current income and landlord review.',
  });
  assert.equal(extraCond.ok, false);
  assert.ok(extraCond.blockers.some((b) => b.startsWith('second_chance_has_extra_condition')));
});

test('description: warns (does not block) on duplicate opening phrase with batch peer', () => {
  const peer = 'Tucked along Maple Street, this corner brick house pairs an open kitchen with a covered back porch, wide driveway parking, and generous closet space near neighborhood parks and groceries.';
  const candidate = 'Tucked along Maple Street, a single-story craftsman opens to warm oak flooring, stainless steel appliances, shaded yard space, and quiet access to schools and commuter routes.';
  const res = validateManualDescription({ description: candidate, peerDescriptions: [peer] });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.startsWith('duplicate_opening_phrase')));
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

test('description: blocks renters insurance mentions', () => {
  const res = validateManualDescription({
    description: 'Renovated three-bedroom townhome with luxury vinyl flooring, stainless steel appliances, in-unit laundry, and assigned off-street parking near South Charlotte shopping and transit corridors. Renters insurance is requested under the property rules.',
  });
  assert.equal(res.ok, false);
  assert.ok(res.blockers.some((b) => b.startsWith('renters_insurance_in_description')), `Expected renters_insurance_in_description blocker, got: ${res.blockers.join(', ')}`);

  const res2 = validateManualDescription({
    description: "Well-maintained two-bedroom house featuring updated counters, central air conditioning, covered parking, and shaded yard space near neighborhood parks and groceries. Renter's insurance is required prior to move-in.",
  });
  assert.equal(res2.ok, false);
  assert.ok(res2.blockers.some((b) => b.startsWith('renters_insurance_in_description')));
});

test('description: blocks casual apply-straight/whenever CTAs and warns on reach out anytime', () => {
  const bad1 = validateManualDescription({
    description: 'Renovated three-bedroom townhome with luxury vinyl flooring, stainless steel appliances, in-unit laundry, and off-street parking near schools and grocery corridors. Reach out to Choice Properties or proceed straight to the online application whenever you are ready.',
  });
  assert.equal(bad1.ok, false);
  assert.ok(bad1.blockers.some((b) => b.startsWith('unprofessional_application_cta')));

  const bad2 = validateManualDescription({
    description: 'Clean two-bedroom duplex with updated cabinetry, central air conditioning, off-street parking, and in-unit laundry minutes from downtown shops and restaurants. Prospective residents can apply straight whenever they can.',
  });
  assert.equal(bad2.ok, false);
  assert.ok(bad2.blockers.some((b) => b.startsWith('unprofessional_application_cta')));

  const warn = validateManualDescription({
    description: 'Single-level three-bedroom house offering open living space, stainless steel appliances, central air, and driveway parking near local parks and retail corridors. Reach out anytime with questions about room dimensions.',
  });
  assert.ok(warn.warnings.some((w) => w.startsWith('casual_reach_out_anytime')));

  const good = validateManualDescription({
    description: 'Single-level three-bedroom house offering open living space, stainless steel appliances, central air, and driveway parking near local parks and retail corridors. For leasing inquiries or to submit a rental application online, please contact Choice Properties.',
  });
  assert.equal(good.ok, true, `Expected professional CTA to pass: ${good.blockers.join(', ')}`);
  assert.equal(good.warnings.some((w) => w.startsWith('casual_reach_out_anytime')), false);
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
