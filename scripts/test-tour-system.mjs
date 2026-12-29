// Offline verification suite for Choice Properties Tour Scheduling System
// Tests ALL 6 stages, EN/ES templates, VIP summary, .ics RFC 5545 validity,
// Google Calendar URLs, XSS escaping, token hashing, safe guest projections,
// and $50 fee policy compliance — WITHOUT touching any production database row.

import assert from 'node:assert/strict';
import {
  buildGoogleCalendarUrl,
  buildIcsCalendar,
  buildTourSmsTemplates,
  detectTourStage,
  tourAdminAlertEmail,
  tourCancelledEmail,
  tourCompletedEmail,
  tourConfirmedEmail,
  tourInviteEmail,
  tourReminderEmail,
  tourRequestReceivedEmail,
  tourRescheduledEmail,
  VALID_TOUR_STAGES,
} from '../supabase/functions/_shared/tour-email.ts';
import {
  buildVipSummary,
  generateOpaqueToken,
  generateTourCode,
  sanitizeAttendees,
  sanitizeProposedSlots,
  sha256Hex,
  toSafeGuestTour,
} from '../supabase/functions/_shared/tour-security.ts';

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  PASS  ${name}`);
    });
}

console.log('Running Choice Properties Tour Scheduling System tests...\n');

// 1. Stage auto-detection
await test('detectTourStage handles all 6 stages accurately', () => {
  assert.equal(detectTourStage(null, null), 'prospect');
  assert.equal(detectTourStage({ status: 'pending', payment_status: 'unpaid', application_fee: 50 }, null), 'applied_fee_pending');
  assert.equal(detectTourStage({ status: 'under_review', payment_status: 'paid' }, null), 'under_review');
  assert.equal(detectTourStage({ status: 'additional_info_required', payment_status: 'paid' }, null), 'under_review');
  assert.equal(detectTourStage({ status: 'approved', holding_fee_paid: false }, null), 'approved_holding_pending');
  assert.equal(detectTourStage({ status: 'approved', holding_fee_paid: true }, null), 'approved_holding_verified');
  assert.equal(detectTourStage({ status: 'approved', holding_fee_paid: false }, { status: 'payment_verified' }), 'approved_holding_verified');
  assert.equal(detectTourStage({ status: 'approved', lease_status: 'sent' }, { status: 'payment_verified' }), 'lease_move_in');
  assert.equal(detectTourStage({ status: 'approved', move_in_status: 'scheduled' }, null), 'lease_move_in');
});

// 2. Bilingual rendering of all 8 email templates across all 6 stages
const baseCtx = {
  tour_code: 'CP-TOUR-TEST99',
  stage: 'approved_holding_verified',
  status: 'confirmed',
  language: 'en',
  guest_name: 'Jordan Rivera',
  guest_email: 'jordan@example.com',
  guest_phone: '(555) 222-3333',
  property_address: '608 Maple Ave, Yukon, OK 73099',
  app_id: 'APP-SYNTH-001',
  scheduled_at: '2026-12-22T18:00:00.000Z',
  previous_scheduled_at: '2026-12-21T16:00:00.000Z',
  timezone: 'America/Chicago',
  duration_minutes: 30,
  proposed_slots: [
    { id: 'slot_1', start_at: '2026-12-22T18:00:00.000Z' },
    { id: 'slot_2', start_at: '2026-12-23T20:00:00.000Z' },
  ],
  meeting_instructions: 'Meet at front porch. Bring valid photo ID.',
  coordinator_name: 'Alex Coordinator',
  coordinator_phone: '(707) 706-3137',
  attendees: [{ name: 'Jordan Rivera', relationship: 'Primary Applicant' }],
  invite_url: 'https://choice-properties-site.pages.dev/tour.html?token=SYNTH_TOKEN_EXAMPLE_123456',
  invite_expires_at: '2026-12-22T12:00:00.000Z',
  ics_url: 'https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/tour-respond?token=SYNTH_TOKEN_EXAMPLE_123456&action=ics',
  portal_url: 'https://choice-properties-site.pages.dev/tenant/portal.html?app_id=APP-SYNTH-001',
  vip_summary: {
    receipt_number: 'RCP-HOLD-999',
    reservation_amount: 1595,
    credit_amount: 1595,
  },
};

await test('All 8 templates render cleanly in EN & ES for all 6 stages', () => {
  for (const stage of VALID_TOUR_STAGES) {
    for (const language of ['en', 'es']) {
      const ctx = { ...baseCtx, stage, language };
      const msgs = [
        tourInviteEmail(ctx),
        tourRequestReceivedEmail(ctx),
        tourAdminAlertEmail(ctx),
        tourConfirmedEmail(ctx),
        tourReminderEmail(ctx),
        tourRescheduledEmail(ctx),
        tourCancelledEmail({ ...ctx, cancel_reason: 'Schedule change' }),
        tourCompletedEmail({ ...ctx, completion_notes: 'Great walkthrough.' }),
      ];
      for (const m of msgs) {
        assert.ok(m.subject && m.subject.length > 5, `Missing subject for ${stage}/${language}`);
        assert.ok(m.html.includes('<!DOCTYPE html>') && m.html.includes('Choice Properties'), `Malformed HTML for ${stage}/${language}`);
        assert.ok(!/\$0\s*(fee|application)|free application|fee is waived/i.test(m.html), `Policy violation in ${stage}/${language}`);
      }
      if (stage === 'approved_holding_verified') {
        const vipHtml = tourConfirmedEmail(ctx).html;
        assert.ok(vipHtml.includes('RCP-HOLD-999'), 'VIP email missing receipt number');
        assert.ok(vipHtml.includes('$1,595.00'), 'VIP email missing credit/amount');
        assert.ok(language === 'es' ? vipHtml.includes('RESERVA EXCLUSIVA') : vipHtml.includes('EXCLUSIVE HOLD'), 'VIP badge missing');
        assert.ok(!/Remaining Move-In Balance|Saldo Restante|Held Exclusively Until|Propiedad Reservada Hasta/i.test(vipHtml), 'VIP email must not show move-in balance or holding duration');
      }
    }
  }
});

// 3. XSS escaping & URL safety
await test('XSS payloads and javascript: URLs are escaped or stripped', () => {
  const malicious = {
    ...baseCtx,
    guest_name: '<script>alert("xss")</script>',
    property_address: '<img src=x onerror=alert(1)> 123 Main',
    meeting_instructions: '<b>Hi</b> <script>bad()</script>',
    invite_url: 'javascript:alert(1)',
    ics_url: 'data:text/html,<script>x</script>',
  };
  const out = tourInviteEmail(malicious);
  assert.ok(!out.html.includes('<script>alert'), 'Unescaped script tag found');
  assert.ok(!out.html.includes('javascript:alert'), 'Unsafe javascript: URL allowed');
  assert.ok(!out.html.includes('data:text/html'), 'Unsafe data: URL allowed');
  assert.ok(out.html.includes('&lt;script&gt;'), 'Expected HTML-escaped script text');
});

// 4. RFC 5545 .ics calendar & Google Calendar URL
await test('buildIcsCalendar and buildGoogleCalendarUrl emit valid outputs', () => {
  const ics = buildIcsCalendar({ ...baseCtx, meeting_instructions: 'Line 1\nLine 2, Gate; #4' });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('BEGIN:VEVENT\r\n'));
  assert.ok(ics.includes('UID:CP-TOUR-TEST99@choiceproperties.local\r\n'));
  assert.ok(ics.includes('BEGIN:VALARM\r\n'));
  assert.ok(ics.includes('END:VCALENDAR\r\n'));
  assert.ok(ics.includes('Gate\\; #4'));
  assert.ok(ics.includes('Line 1\\nLine 2\\, Gate'));

  const gcal = buildGoogleCalendarUrl(baseCtx);
  assert.ok(gcal.startsWith('https://calendar.google.com/calendar/render?'));
  assert.ok(gcal.includes('action=TEMPLATE'));
});

// 5. Bilingual SMS generation
await test('buildTourSmsTemplates produces EN and ES for invite and confirmed states', () => {
  const inviteSms = buildTourSmsTemplates({ ...baseCtx, status: 'invite_sent' });
  assert.ok(inviteSms.en.includes('exclusively held') && inviteSms.es.includes('exclusivamente'));
  const confSms = buildTourSmsTemplates({ ...baseCtx, status: 'confirmed' });
  assert.ok(confSms.en.includes('CP-TOUR-TEST99') && confSms.es.includes('CP-TOUR-TEST99'));
});

// 6. Token security & hashing
await test('Opaque token generation and SHA-256 hashing work securely', async () => {
  const t1 = generateOpaqueToken(32);
  const t2 = generateOpaqueToken(32);
  assert.notEqual(t1, t2);
  assert.ok(t1.length >= 40);
  const h1 = await sha256Hex(t1);
  assert.equal(h1.length, 64);
  assert.equal(h1, await sha256Hex(t1));
  assert.notEqual(h1, t1);
  assert.match(generateTourCode(), /^CP-TOUR-[2-9A-HJ-NP-Z]{6}$/);
});

// 7. Strict guest allowlist (no sensitive leaks)
await test('toSafeGuestTour strips admin_notes, invite_token_hash, internal IDs, and SSN', () => {
  const safe = toSafeGuestTour({
    id: 'uuid-internal',
    tour_code: 'CP-TOUR-SAFE12',
    stage: 'prospect',
    status: 'invite_sent',
    language: 'es',
    guest_name: 'Maria Test',
    property_address: '100 Test St',
    admin_notes: 'SECRET INTERNAL NOTE',
    invite_token_hash: 'deadbeefhash',
    created_by: 'admin-uuid',
    created_by_email: 'admin@internal',
    ssn: '123-45-6789',
    monthly_income: 5000,
  });
  assert.equal(safe.tour_code, 'CP-TOUR-SAFE12');
  assert.equal(safe.language, 'es');
  assert.equal('admin_notes' in safe, false);
  assert.equal('invite_token_hash' in safe, false);
  assert.equal('created_by' in safe, false);
  assert.equal('created_by_email' in safe, false);
  assert.equal('ssn' in safe, false);
  assert.equal('monthly_income' in safe, false);
});

// 8. Input sanitizers & VIP summary math
await test('sanitizeProposedSlots, sanitizeAttendees, and buildVipSummary behave cleanly', () => {
  const slots = sanitizeProposedSlots([
    { id: 's1', start_at: '2026-12-25T15:00:00Z' },
    { id: 'bad', start_at: 'not-a-date' },
  ]);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].id, 's1');

  const atts = sanitizeAttendees([
    { name: 'Primary', relationship: 'Applicant', confirmed: true },
    { name: '   ' },
  ]);
  assert.equal(atts.length, 1);

  const vip = buildVipSummary(
    { monthly_rent: 1500, security_deposit: 1500, holding_fee_credit_amount: 1000 },
    { amount: 1000, payment_method: 'ACH' },
    'RCP-123',
  );
  assert.equal(vip?.receipt_number, 'RCP-123');
  assert.equal(vip?.reservation_amount, 1000);
  assert.equal(vip?.credit_amount, 1000);
  assert.equal('remaining_balance' in (vip || {}), false);
  assert.equal('hold_expires_at' in (vip || {}), false);
});

console.log(`\nAll ${passed} tour system verification checks passed!`);
