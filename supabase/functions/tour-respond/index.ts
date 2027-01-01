import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildCorsHeaders, handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { syncCustomerLifecycle } from '../_shared/customer-sync.ts';
import { getAdminEmails, getSiteUrl } from '../_shared/config.ts';
import {
  buildIcsCalendar,
  normalizeLang,
  normalizeStage,
  tourAdminAlertEmail,
  tourConfirmedEmail,
  tourRequestReceivedEmail,
  type TourEmailContext,
  type TourStatus,
} from '../_shared/tour-email.ts';
import {
  buildTourIcsUrl,
  buildTourInviteUrl,
  buildVipSummary,
  cleanText,
  sanitizeAttendees,
  sha256Hex,
  toSafeGuestTour,
} from '../_shared/tour-security.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const supabase = createClient(
  SUPABASE_URL,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function loadVipIfNeeded(tour: Record<string, unknown>) {
  if (tour.stage !== 'approved_holding_verified' || !tour.app_id) return null;
  const appId = String(tour.app_id);
  const [{ data: app }, { data: reservation }, { data: receipt }] = await Promise.all([
    supabase
      .from('applications')
      .select('monthly_rent,security_deposit,prorated_first_month,first_month_rent,move_in_costs,holding_fee_amount,holding_fee_credit_amount')
      .eq('app_id', appId)
      .maybeSingle(),
    supabase
      .from('property_reservations')
      .select('amount,credit_amount,hold_expires_at,payment_method,transaction_ref,payment_verified_at')
      .eq('app_id', appId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('payment_receipts')
      .select('receipt_number')
      .eq('app_id', appId)
      .eq('receipt_type', 'holding_deposit')
      .eq('status', 'issued')
      .order('issued_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  return buildVipSummary(
    (app || null) as Record<string, unknown> | null,
    (reservation || null) as Record<string, unknown> | null,
    receipt?.receipt_number ? String(receipt.receipt_number) : null,
  );
}

function buildCtx(
  tour: Record<string, unknown>,
  rawToken: string,
  vipSummary: ReturnType<typeof buildVipSummary>,
): TourEmailContext {
  const siteUrl = getSiteUrl();
  return {
    tour_code: String(tour.tour_code || ''),
    stage: normalizeStage(tour.stage),
    status: String(tour.status || 'invite_sent') as TourStatus,
    language: normalizeLang(tour.language),
    guest_name: String(tour.guest_name || 'Guest'),
    guest_email: tour.guest_email ? String(tour.guest_email) : null,
    guest_phone: tour.guest_phone ? String(tour.guest_phone) : null,
    property_address: String(tour.property_address || ''),
    app_id: tour.app_id ? String(tour.app_id) : null,
    scheduled_at: tour.scheduled_at ? String(tour.scheduled_at) : null,
    previous_scheduled_at: tour.previous_scheduled_at ? String(tour.previous_scheduled_at) : null,
    timezone: String(tour.timezone || 'America/Chicago'),
    duration_minutes: Number(tour.duration_minutes) || 30,
    proposed_slots: Array.isArray(tour.proposed_slots) ? tour.proposed_slots : [],
    meeting_instructions: tour.meeting_instructions ? String(tour.meeting_instructions) : null,
    coordinator_name: tour.coordinator_name ? String(tour.coordinator_name) : null,
    coordinator_phone: tour.coordinator_phone ? String(tour.coordinator_phone) : null,
    attendees: Array.isArray(tour.attendees) ? tour.attendees : [],
    guest_notes: tour.guest_notes ? String(tour.guest_notes) : null,
    confirmation_mode: tour.confirmation_mode === 'auto_confirm' ? 'auto_confirm' : 'admin_confirm',
    invite_url: buildTourInviteUrl(siteUrl, rawToken),
    invite_expires_at: tour.invite_expires_at ? String(tour.invite_expires_at) : null,
    ics_url: buildTourIcsUrl(SUPABASE_URL, rawToken),
    admin_url: `${siteUrl}/admin/tours.html`,
    vip_summary: vipSummary,
    site_url: siteUrl,
  };
}

async function lookupTourByToken(rawToken: string) {
  const tokenHash = await sha256Hex(rawToken);
  const { data, error } = await supabase
    .from('property_tours')
    .select('*')
    .eq('invite_token_hash', tokenHash)
    .maybeSingle();
  if (error || !data) return null;
  return data as Record<string, unknown>;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  // ── GET: token-gated .ics calendar download ────────────────────────────────
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const rawToken = (url.searchParams.get('token') || '').trim();
    const action = (url.searchParams.get('action') || 'ics').trim();
    if (!rawToken || rawToken.length < 20) return jsonErr(400, 'Invalid token', req);
    if (action !== 'ics') return jsonErr(400, 'Unsupported GET action', req);

    const tour = await lookupTourByToken(rawToken);
    if (!tour) return jsonErr(404, 'Tour link not found', req);
    if (!tour.scheduled_at) return jsonErr(400, 'No confirmed tour time yet', req);

    const vipSummary = await loadVipIfNeeded(tour);
    const ics = buildIcsCalendar(buildCtx(tour, rawToken, vipSummary));
    const safeFilename = String(tour.tour_code || 'choice-properties-tour').replace(/[^A-Za-z0-9_-]/g, '');

    return new Response(ics, {
      status: 200,
      headers: {
        ...buildCorsHeaders(req.headers.get('origin')),
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFilename}.ics"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  if (req.method !== 'POST') return jsonErr(405, 'GET or POST required', req);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonErr(400, 'Invalid JSON body', req);
  }

  const action = String(body.action || 'get').trim();
  const rawToken = String(body.token || '').trim();
  if (!rawToken || rawToken.length < 20) {
    return jsonErr(400, 'Invalid or missing tour link token', req);
  }

  const tour = await lookupTourByToken(rawToken);
  if (!tour) return jsonErr(404, 'This tour link is invalid or has been replaced.', req);

  const now = Date.now();
  const expiresMs = tour.invite_expires_at ? new Date(String(tour.invite_expires_at)).getTime() : null;
  const isExpired = tour.status === 'expired' || (tour.status === 'invite_sent' && expiresMs !== null && expiresMs <= now);

  if (isExpired && tour.status === 'invite_sent') {
    await supabase.from('property_tours').update({ status: 'expired' }).eq('id', String(tour.id));
    tour.status = 'expired';
  }

  const vipSummary = await loadVipIfNeeded(tour);

  // ── GET TOUR DETAILS FOR PRIVATE LINK PAGE ─────────────────────────────────
  if (action === 'get') {
    if (tour.status === 'invite_sent' && !tour.invite_opened_at) {
      await supabase.from('property_tours').update({ invite_opened_at: new Date().toISOString() }).eq('id', String(tour.id));
      try {
        await supabase.from('property_tour_events').insert({
          tour_id: tour.id,
          event_type: 'invite_opened',
          actor_type: 'guest',
          metadata: {},
        });
      } catch (_) {}
    }

    const safe = toSafeGuestTour(tour);
    const hasScheduled = Boolean(tour.scheduled_at);
    return jsonOk({
      success: true,
      tour: safe,
      vip_summary: vipSummary,
      ics_url: hasScheduled ? buildTourIcsUrl(SUPABASE_URL, rawToken) : null,
      expired: tour.status === 'expired',
      cancelled: tour.status === 'cancelled',
      can_submit: tour.status === 'invite_sent' && !isExpired,
    }, req);
  }

  // ── SUBMIT GUEST SLOT SELECTION & ATTENDEES ────────────────────────────────
  if (action === 'submit') {
    if (tour.status === 'expired' || isExpired) {
      return jsonErr(410, 'This tour invitation link has expired. Please ask your coordinator for a new link.', req);
    }
    if (tour.status === 'cancelled') {
      return jsonErr(410, 'This tour invitation has been cancelled.', req);
    }
    if (tour.status !== 'invite_sent') {
      return jsonErr(409, 'This tour link has already been submitted.', req);
    }

    const proposedSlots = Array.isArray(tour.proposed_slots) ? (tour.proposed_slots as Array<Record<string, unknown>>) : [];
    const selectedSlotId = cleanText(body.selected_slot_id, 40);
    const matchedSlot = proposedSlots.find((s) => String(s.id || '') === selectedSlotId);
    if (!matchedSlot || !matchedSlot.start_at) {
      return jsonErr(400, 'Please select one of the offered time slots.', req);
    }

    if (body.id_policy_acknowledged !== true) {
      return jsonErr(400, 'Please acknowledge the Government-issued photo ID requirement.', req);
    }

    const attendees = sanitizeAttendees(body.attendees);
    if (!attendees.length) {
      attendees.push({ name: String(tour.guest_name || 'Guest'), relationship: 'Primary Guest', confirmed: true });
    }

    const lang = body.language ? normalizeLang(body.language) : normalizeLang(tour.language);
    const guestNotes = cleanText(body.guest_notes, 800);
    const isAutoConfirm = tour.confirmation_mode === 'auto_confirm';
    const nextStatus = isAutoConfirm ? 'confirmed' : 'pending_confirmation';
    const chosenStartIso = new Date(String(matchedSlot.start_at)).toISOString();

    const patch: Record<string, unknown> = {
      status: nextStatus,
      selected_slot_id: selectedSlotId,
      scheduled_at: chosenStartIso,
      attendees,
      language: lang,
      guest_notes: guestNotes,
      id_policy_acknowledged: true,
      id_policy_acknowledged_at: new Date().toISOString(),
      submitted_at: new Date().toISOString(),
    };
    if (isAutoConfirm) {
      patch.confirmed_at = new Date().toISOString();
      patch.invite_expires_at = new Date(new Date(chosenStartIso).getTime() + 30 * 24 * 3600_000).toISOString();
    }

    // Atomic guard: only transition if status is still 'invite_sent'
    const { data: updated, error } = await supabase
      .from('property_tours')
      .update(patch)
      .eq('id', String(tour.id))
      .eq('status', 'invite_sent')
      .select('*')
      .maybeSingle();

    if (error) return jsonErr(500, error.message, req);
    if (!updated) return jsonErr(409, 'This tour link has already been submitted.', req);

    if (isAutoConfirm && updated.reservation_id) {
      try {
        await supabase
          .from('property_reservations')
          .update({ viewing_scheduled_at: chosenStartIso, viewing_status: 'scheduled', status: 'viewing_scheduled', updated_at: new Date().toISOString() })
          .eq('id', String(updated.reservation_id))
          .in('status', ['payment_verified', 'viewing_scheduled']);
      } catch (_) {}
    }

    try {
      await supabase.from('property_tour_events').insert({
        tour_id: updated.id,
        event_type: isAutoConfirm ? 'guest_auto_confirmed' : 'guest_submitted_request',
        actor_type: 'guest',
        metadata: { selected_slot_id: selectedSlotId, scheduled_at: chosenStartIso, attendees_count: attendees.length, language: lang },
      });
    } catch (_) {}

    const ctx = buildCtx(updated as Record<string, unknown>, rawToken, vipSummary);

    // Notify guest
    if (updated.guest_email) {
      const guestMsg = isAutoConfirm ? tourConfirmedEmail(ctx) : tourRequestReceivedEmail(ctx);
      await sendEmail({ to: String(updated.guest_email), subject: guestMsg.subject, html: guestMsg.html });
    }

    // Notify admin(s)
    const adminMsg = tourAdminAlertEmail(ctx);
    for (const adminEmail of getAdminEmails()) {
      await sendEmail({ to: adminEmail, subject: adminMsg.subject, html: adminMsg.html });
    }

    await syncCustomerLifecycle(supabase, {
      appId: updated.app_id ? String(updated.app_id) : null,
      email: updated.guest_email ? String(updated.guest_email) : null,
      phone: updated.guest_phone ? String(updated.guest_phone) : null,
      tourStatus: String(updated.status || 'pending_confirmation'),
      tourCode: String(updated.tour_code || ''),
      tourScheduledAt: chosenStartIso,
      curationStage: isAutoConfirm ? 'tour_scheduled' : undefined,
      nextAction: isAutoConfirm
        ? 'Tour confirmed — prepare walkthrough'
        : 'Confirm guest selected tour time in Admin Tours Console',
    });

    return jsonOk({
      success: true,
      tour: toSafeGuestTour(updated as Record<string, unknown>),
      vip_summary: vipSummary,
      ics_url: isAutoConfirm ? buildTourIcsUrl(SUPABASE_URL, rawToken) : null,
      auto_confirmed: isAutoConfirm,
    }, req);
  }

  return jsonErr(400, `Unknown action: ${action}`, req);
});
