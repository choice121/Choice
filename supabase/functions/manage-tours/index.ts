import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { syncCustomerLifecycle } from '../_shared/customer-sync.ts';
import { getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import {
  buildIcsCalendar,
  buildTourSmsTemplates,
  detectTourStage,
  normalizeLang,
  normalizeStage,
  tourCancelledEmail,
  tourCompletedEmail,
  tourConfirmedEmail,
  tourInviteEmail,
  tourReminderEmail,
  tourRescheduledEmail,
  type TourAttendee,
  type TourEmailContext,
  type TourLanguage,
  type TourStage,
  type TourStatus,
} from '../_shared/tour-email.ts';
import {
  buildTourIcsUrl,
  buildTourInviteUrl,
  buildVipSummary,
  cleanText,
  generateOpaqueToken,
  generateTourCode,
  sanitizeAttendees,
  sanitizeProposedSlots,
  sha256Hex,
} from '../_shared/tour-security.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const supabase = createClient(
  SUPABASE_URL,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

async function verifyAdmin(req: Request): Promise<{ ok: boolean; userId?: string; userEmail?: string }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false };
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return { ok: false };
  const { data: role } = await supabase
    .from('admin_roles')
    .select('id')
    .eq('user_id', user.id)
    .maybeSingle();
  return { ok: !!role, userId: user.id, userEmail: user.email || undefined };
}

async function logTourEvent(
  tourId: string,
  eventType: string,
  actorUserId: string | undefined,
  actorEmail: string | undefined,
  metadata: Record<string, unknown> = {},
) {
  try {
    await supabase.from('property_tour_events').insert({
      tour_id: tourId,
      event_type: eventType,
      actor_type: 'admin',
      actor_user_id: actorUserId || null,
      actor_email: actorEmail || null,
      metadata,
    });
  } catch (_) {}
}

async function loadAppBundle(appId?: string | null) {
  if (!appId) return { app: null, reservation: null, household: [] as TourAttendee[], receiptNumber: null as string | null };
  const { data: app } = await supabase
    .from('applications')
    .select(
      'id,app_id,status,payment_status,application_fee,first_name,last_name,email,phone,' +
      'property_id,property_address,preferred_language,lease_status,move_in_status,' +
      'holding_fee_paid,holding_fee_amount,holding_fee_credit_amount,monthly_rent,' +
      'security_deposit,prorated_first_month,first_month_rent,move_in_costs',
    )
    .eq('app_id', appId)
    .maybeSingle();

  if (!app) return { app: null, reservation: null, household: [] as TourAttendee[], receiptNumber: null as string | null };

  const [{ data: reservation }, { data: applicants }, { data: receipt }] = await Promise.all([
    supabase
      .from('property_reservations')
      .select('id,status,amount,credit_amount,hold_expires_at,payment_method,transaction_ref,payment_verified_at')
      .eq('app_id', appId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('application_applicants')
      .select('id,first_name,last_name,email,phone,role,applicant_type,is_primary')
      .eq('app_id', appId)
      .order('applicant_index', { ascending: true }),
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

  const household: TourAttendee[] = (applicants || [])
    .map((p: Record<string, unknown>) => ({
      name: [p.first_name, p.last_name].filter(Boolean).join(' ').trim(),
      relationship: String(p.role || (p.is_primary ? 'Primary Applicant' : p.applicant_type || 'Co-Applicant')),
      email: p.email ? String(p.email) : undefined,
      phone: p.phone ? String(p.phone) : undefined,
      applicant_id: p.id ? String(p.id) : undefined,
      confirmed: p.is_primary === true,
    }))
    .filter((p) => p.name);

  if (!household.length && (app.first_name || app.last_name)) {
    household.push({
      name: [app.first_name, app.last_name].filter(Boolean).join(' ').trim(),
      relationship: 'Primary Applicant',
      email: app.email ? String(app.email) : undefined,
      phone: app.phone ? String(app.phone) : undefined,
      confirmed: true,
    });
  }

  return {
    app: app as Record<string, unknown>,
    reservation: (reservation || null) as Record<string, unknown> | null,
    household,
    receiptNumber: receipt?.receipt_number ? String(receipt.receipt_number) : null,
  };
}

function toEmailCtx(
  tour: Record<string, unknown>,
  opts: {
    inviteUrl?: string | null;
    icsUrl?: string | null;
    vipSummary?: ReturnType<typeof buildVipSummary>;
  } = {},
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
    cancel_reason: tour.cancel_reason ? String(tour.cancel_reason) : null,
    completion_notes: tour.completion_notes ? String(tour.completion_notes) : null,
    confirmation_mode: tour.confirmation_mode === 'auto_confirm' ? 'auto_confirm' : 'admin_confirm',
    invite_url: opts.inviteUrl || null,
    invite_expires_at: tour.invite_expires_at ? String(tour.invite_expires_at) : null,
    ics_url: opts.icsUrl || null,
    portal_url: tour.app_id ? getDirectTenantPortalUrl(String(tour.app_id)) : `${siteUrl}/apply/start.html`,
    admin_url: `${siteUrl}/admin/tours.html`,
    vip_summary: opts.vipSummary || null,
    site_url: siteUrl,
  };
}

async function syncReservationViewing(
  tour: Record<string, unknown>,
  viewingStatus: 'scheduled' | 'completed' | 'cancelled',
) {
  if (!tour.reservation_id) return;
  try {
    const patch: Record<string, unknown> = {
      viewing_status: viewingStatus,
      updated_at: new Date().toISOString(),
    };
    if (tour.scheduled_at && viewingStatus === 'scheduled') {
      patch.viewing_scheduled_at = tour.scheduled_at;
    }
    if (viewingStatus === 'scheduled') {
      patch.status = 'viewing_scheduled';
    } else if (viewingStatus === 'completed') {
      patch.status = 'viewed';
      if (tour.completion_notes) patch.viewing_notes = tour.completion_notes;
    }
    await supabase
      .from('property_reservations')
      .update(patch)
      .eq('id', String(tour.reservation_id))
      .in('status', ['payment_verified', 'viewing_scheduled', 'viewed']);
  } catch (_) {}
}

async function sendTourEmailSafe(
  to: string | null | undefined,
  emailContent: { subject: string; html: string },
  meta: Record<string, unknown>,
) {
  const addr = String(to || '').trim();
  if (!addr) return { sent: false, error: 'No recipient email' };
  const res = await sendEmail({ to: addr, subject: emailContent.subject, html: emailContent.html });
  try {
    await supabase.from('email_logs').insert({
      recipient_email: addr,
      subject: emailContent.subject,
      template_name: String(meta.template || 'tour_notification'),
      status: res.ok ? 'sent' : 'failed',
      error_message: res.ok ? null : (res.error || 'Send failed'),
      metadata: meta,
    });
  } catch (_) {}
  return { sent: res.ok, error: res.ok ? undefined : res.error };
}

function stripPrivateHash(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  delete copy.invite_token_hash;
  return copy;
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required', req);

  const auth = await verifyAdmin(req);
  if (!auth.ok) return jsonErr(403, 'Admin authorization required', req);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return jsonErr(400, 'Invalid JSON body', req);
  }

  const action = String(body.action || '').trim();
  const siteUrl = getSiteUrl();

  try { await supabase.rpc('expire_property_tour_invites'); } catch (_) {}

  // ── LIST ALL TOURS ─────────────────────────────────────────────────────────
  if (action === 'list') {
    let q = supabase
      .from('property_tours')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    const status = cleanText(body.status, 40);
    const stage = cleanText(body.stage, 40);
    const appId = cleanText(body.app_id, 80);
    if (status && status !== 'all') q = q.eq('status', status);
    if (stage && stage !== 'all') q = q.eq('stage', stage);
    if (appId) q = q.eq('app_id', appId);

    const { data, error } = await q;
    if (error) return jsonErr(500, error.message, req);

    const search = (cleanText(body.search, 120) || '').toLowerCase();
    let rows = (data || []).map((r) => stripPrivateHash(r as Record<string, unknown>));
    if (search) {
      rows = rows.filter((r) =>
        [r.tour_code, r.guest_name, r.guest_email, r.guest_phone, r.property_address, r.app_id]
          .some((v) => String(v || '').toLowerCase().includes(search)),
      );
    }

    const stats = {
      total: rows.length,
      invite_sent: rows.filter((r) => r.status === 'invite_sent').length,
      pending_confirmation: rows.filter((r) => r.status === 'pending_confirmation').length,
      confirmed: rows.filter((r) => r.status === 'confirmed' || r.status === 'rescheduled').length,
      completed: rows.filter((r) => r.status === 'completed').length,
      vip: rows.filter((r) => r.stage === 'approved_holding_verified').length,
    };

    return jsonOk({ success: true, tours: rows, stats }, req);
  }

  // ── GET TOURS FOR SPECIFIC APPLICATION ─────────────────────────────────────
  if (action === 'get_for_app') {
    const appId = cleanText(body.app_id, 80);
    if (!appId) return jsonErr(400, 'Missing app_id', req);

    const [{ data: tours }, bundle] = await Promise.all([
      supabase
        .from('property_tours')
        .select('*')
        .eq('app_id', appId)
        .order('created_at', { ascending: false }),
      loadAppBundle(appId),
    ]);

    const detectedStage = detectTourStage(bundle.app, bundle.reservation);
    const tourIds = (tours || []).map((t) => t.id);
    let verifications: unknown[] = [];
    let smsLogs: unknown[] = [];
    if (tourIds.length) {
      const [vRes, lRes] = await Promise.all([
        supabase.from('property_tour_verifications').select('*').in('tour_id', tourIds).order('created_at', { ascending: false }),
        supabase.from('admin_communication_logs').select('*').in('tour_id', tourIds).order('created_at', { ascending: false }).limit(20),
      ]);
      verifications = vRes.data || [];
      smsLogs = lRes.data || [];
    }

    return jsonOk({
      success: true,
      detected_stage: detectedStage,
      tours: (tours || []).map((r) => stripPrivateHash(r as Record<string, unknown>)),
      household: bundle.household,
      vip_summary: detectedStage === 'approved_holding_verified'
        ? buildVipSummary(bundle.app, bundle.reservation, bundle.receiptNumber)
        : null,
      verifications,
      sms_logs: smsLogs,
    }, req);
  }

  // ── GET SINGLE TOUR DETAIL + EVENTS + ID CHECKS ────────────────────────────
  if (action === 'get') {
    const tourId = cleanText(body.tour_id, 64);
    if (!tourId) return jsonErr(400, 'Missing tour_id', req);
    const { data: tour, error } = await supabase.from('property_tours').select('*').eq('id', tourId).maybeSingle();
    if (error || !tour) return jsonErr(404, 'Tour not found', req);

    const [{ data: events }, { data: verifications }, { data: smsLogs }] = await Promise.all([
      supabase.from('property_tour_events').select('*').eq('tour_id', tourId).order('created_at', { ascending: false }),
      supabase.from('property_tour_verifications').select('*').eq('tour_id', tourId).order('created_at', { ascending: false }),
      supabase.from('admin_communication_logs').select('*').eq('tour_id', tourId).order('created_at', { ascending: false }).limit(25),
    ]);

    return jsonOk({
      success: true,
      tour: stripPrivateHash(tour as Record<string, unknown>),
      events: events || [],
      verifications: verifications || [],
      sms_logs: smsLogs || [],
    }, req);
  }

  // ── CREATE DIRECT SCHEDULE OR PRIVATE INVITE LINK ──────────────────────────
  if (action === 'create_direct' || action === 'create_invite') {
    const isDirect = action === 'create_direct';
    const appId = cleanText(body.app_id, 80);
    const bundle = await loadAppBundle(appId);

    const guestName = cleanText(body.guest_name, 140) ||
      (bundle.app ? [bundle.app.first_name, bundle.app.last_name].filter(Boolean).join(' ').trim() : '');
    const guestEmail = cleanText(body.guest_email, 160) || (bundle.app?.email ? String(bundle.app.email) : null);
    const guestPhone = cleanText(body.guest_phone, 40) || (bundle.app?.phone ? String(bundle.app.phone) : null);
    const propertyAddress = cleanText(body.property_address, 240) ||
      (bundle.app?.property_address ? String(bundle.app.property_address) : '');
    const propertyId = cleanText(body.property_id, 80) ||
      (bundle.app?.property_id ? String(bundle.app.property_id) : null);

    if (!guestName) return jsonErr(400, 'Guest name is required', req);
    if (!propertyAddress) return jsonErr(400, 'Property address is required', req);

    const detectedStage = detectTourStage(bundle.app, bundle.reservation);
    const stage: TourStage = body.stage ? normalizeStage(body.stage) : detectedStage;
    const language: TourLanguage = body.language
      ? normalizeLang(body.language)
      : normalizeLang(bundle.app?.preferred_language);
    const timezone = cleanText(body.timezone, 64) || 'America/Chicago';
    const durationMinutes = Math.max(10, Math.min(240, Number(body.duration_minutes) || 30));
    const confirmationMode = body.confirmation_mode === 'auto_confirm' ? 'auto_confirm' : 'admin_confirm';
    const sendEmailFlag = body.send_email !== false;

    const rawToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const tourCode = generateTourCode();

    let scheduledAtIso: string | null = null;
    let proposedSlots = sanitizeProposedSlots(body.proposed_slots);
    let inviteExpiresAtIso: string | null = null;

    if (isDirect) {
      const schedRaw = cleanText(body.scheduled_at, 64);
      if (!schedRaw) return jsonErr(400, 'scheduled_at is required for direct scheduling', req);
      const d = new Date(schedRaw);
      if (Number.isNaN(d.getTime())) return jsonErr(400, 'Invalid scheduled_at date', req);
      scheduledAtIso = d.toISOString();
      // Pass link stays usable for 30 days after scheduled tour so guest can download .ics
      inviteExpiresAtIso = new Date(d.getTime() + 30 * 24 * 3600_000).toISOString();
    } else {
      if (!proposedSlots.length) {
        return jsonErr(400, 'At least one proposed time slot is required for an invite link', req);
      }
      const expiresHours = Math.max(1, Math.min(336, Number(body.expires_in_hours) || 48));
      inviteExpiresAtIso = new Date(Date.now() + expiresHours * 3600_000).toISOString();
    }

    const customAttendees = sanitizeAttendees(body.attendees);
    const attendees = customAttendees.length ? customAttendees : bundle.household;

    const insertRow = {
      tour_code: tourCode,
      app_id: appId || null,
      property_id: propertyId || null,
      reservation_id: bundle.reservation?.id ? String(bundle.reservation.id) : null,
      stage,
      status: isDirect ? 'confirmed' : 'invite_sent',
      language,
      guest_name: guestName,
      guest_email: guestEmail,
      guest_phone: guestPhone,
      property_address: propertyAddress,
      proposed_slots: proposedSlots,
      scheduled_at: scheduledAtIso,
      timezone,
      duration_minutes: durationMinutes,
      meeting_instructions: cleanText(body.meeting_instructions, 1200),
      coordinator_name: cleanText(body.coordinator_name, 120),
      coordinator_phone: cleanText(body.coordinator_phone, 40),
      attendees,
      admin_notes: cleanText(body.admin_notes, 1200),
      confirmation_mode: confirmationMode,
      invite_token_hash: tokenHash,
      invite_expires_at: inviteExpiresAtIso,
      confirmed_at: isDirect ? new Date().toISOString() : null,
      confirmed_by: isDirect ? (auth.userId || null) : null,
      confirmed_by_email: isDirect ? (auth.userEmail || null) : null,
      created_by: auth.userId || null,
      created_by_email: auth.userEmail || null,
    };

    const { data: created, error } = await supabase
      .from('property_tours')
      .insert(insertRow)
      .select('*')
      .single();

    if (error || !created) return jsonErr(500, error?.message || 'Failed to create tour', req);

    await logTourEvent(
      created.id,
      isDirect ? 'tour_created_direct' : 'invite_created',
      auth.userId,
      auth.userEmail,
      { stage, language, confirmation_mode: confirmationMode, slots_count: proposedSlots.length },
    );

    if (isDirect) {
      await syncReservationViewing(created as Record<string, unknown>, 'scheduled');
    }

    const inviteUrl = buildTourInviteUrl(siteUrl, rawToken);
    const icsUrl = buildTourIcsUrl(SUPABASE_URL, rawToken);
    const vipSummary = stage === 'approved_holding_verified'
      ? buildVipSummary(bundle.app, bundle.reservation, bundle.receiptNumber)
      : null;
    const emailCtx = toEmailCtx(created as Record<string, unknown>, { inviteUrl, icsUrl, vipSummary });
    const smsTemplates = buildTourSmsTemplates(emailCtx);

    let emailResult: { sent: boolean; error?: string } = { sent: false };
    if (sendEmailFlag && guestEmail) {
      const rendered = isDirect ? tourConfirmedEmail(emailCtx) : tourInviteEmail(emailCtx);
      emailResult = await sendTourEmailSafe(guestEmail, rendered, {
        template: isDirect ? 'tour_confirmed' : 'tour_invite',
        tour_id: created.id,
        tour_code: tourCode,
        stage,
        language,
      });
    }

    await syncCustomerLifecycle(supabase, {
      appId: appId || null,
      email: guestEmail || null,
      phone: guestPhone || null,
      tourStatus: isDirect ? 'confirmed' : 'invite_sent',
      tourCode,
      tourScheduledAt: isDirect ? String(created.scheduled_at || '') : null,
      curationStage: isDirect ? 'tour_scheduled' : undefined,
      nextAction: isDirect ? 'Prepare walkthrough check-in pass' : 'Guest selecting preferred tour slot',
    });

    return jsonOk({
      success: true,
      tour: stripPrivateHash(created as Record<string, unknown>),
      invite_url: inviteUrl,
      ics_url: icsUrl,
      sms_templates: smsTemplates,
      email: emailResult,
    }, req);
  }

  // ── ALL SUBSEQUENT ACTIONS REQUIRE tour_id ─────────────────────────────────
  const tourId = cleanText(body.tour_id, 64);
  if (!tourId) return jsonErr(400, 'Missing tour_id', req);

  const { data: tourRow, error: tourErr } = await supabase
    .from('property_tours')
    .select('*')
    .eq('id', tourId)
    .maybeSingle();

  if (tourErr || !tourRow) return jsonErr(404, 'Tour not found', req);
  const tour = tourRow as Record<string, unknown>;
  const bundle = await loadAppBundle(tour.app_id ? String(tour.app_id) : null);
  const vipSummary = tour.stage === 'approved_holding_verified'
    ? buildVipSummary(bundle.app, bundle.reservation, bundle.receiptNumber)
    : null;

  // ── CONFIRM PENDING REQUEST ────────────────────────────────────────────────
  if (action === 'confirm') {
    const schedOverride = cleanText(body.scheduled_at, 64);
    const schedIso = schedOverride ? new Date(schedOverride).toISOString() : (tour.scheduled_at ? String(tour.scheduled_at) : null);
    if (!schedIso || Number.isNaN(new Date(schedIso).getTime())) {
      return jsonErr(400, 'A valid scheduled_at time is required to confirm', req);
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const patch: Record<string, unknown> = {
      status: 'confirmed',
      scheduled_at: schedIso,
      invite_token_hash: tokenHash,
      invite_expires_at: new Date(new Date(schedIso).getTime() + 30 * 24 * 3600_000).toISOString(),
      confirmed_at: new Date().toISOString(),
      confirmed_by: auth.userId || null,
      confirmed_by_email: auth.userEmail || null,
    };
    if (body.meeting_instructions !== undefined) patch.meeting_instructions = cleanText(body.meeting_instructions, 1200);
    if (body.coordinator_name !== undefined) patch.coordinator_name = cleanText(body.coordinator_name, 120);
    if (body.coordinator_phone !== undefined) patch.coordinator_phone = cleanText(body.coordinator_phone, 40);

    const { data: updated, error } = await supabase.from('property_tours').update(patch).eq('id', tourId).select('*').single();
    if (error || !updated) return jsonErr(500, error?.message || 'Confirm failed', req);

    await syncReservationViewing(updated as Record<string, unknown>, 'scheduled');
    await logTourEvent(tourId, 'tour_confirmed', auth.userId, auth.userEmail, { scheduled_at: schedIso });

    const inviteUrl = buildTourInviteUrl(siteUrl, rawToken);
    const icsUrl = buildTourIcsUrl(SUPABASE_URL, rawToken);
    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { inviteUrl, icsUrl, vipSummary });
    const emailResult = body.send_email !== false
      ? await sendTourEmailSafe(updated.guest_email, tourConfirmedEmail(emailCtx), { template: 'tour_confirmed', tour_id: tourId, tour_code: updated.tour_code })
      : { sent: false };

    await syncCustomerLifecycle(supabase, {
      appId: updated.app_id ? String(updated.app_id) : null,
      email: updated.guest_email ? String(updated.guest_email) : null,
      phone: updated.guest_phone ? String(updated.guest_phone) : null,
      tourStatus: 'confirmed',
      tourCode: String(updated.tour_code || ''),
      tourScheduledAt: String(updated.scheduled_at || ''),
      curationStage: 'tour_scheduled',
      lastEmailType: 'tour_confirmed',
      nextAction: 'Walkthrough confirmed — send reminder 24h before tour',
    });

    return jsonOk({
      success: true,
      tour: stripPrivateHash(updated as Record<string, unknown>),
      invite_url: inviteUrl,
      ics_url: icsUrl,
      sms_templates: buildTourSmsTemplates(emailCtx),
      email: emailResult,
    }, req);
  }

  // ── RESCHEDULE ─────────────────────────────────────────────────────────────
  if (action === 'reschedule') {
    const newSchedRaw = cleanText(body.scheduled_at, 64);
    if (!newSchedRaw) return jsonErr(400, 'New scheduled_at is required', req);
    const newDate = new Date(newSchedRaw);
    if (Number.isNaN(newDate.getTime())) return jsonErr(400, 'Invalid scheduled_at', req);

    const rawToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const patch: Record<string, unknown> = {
      status: 'rescheduled',
      previous_scheduled_at: tour.scheduled_at || null,
      scheduled_at: newDate.toISOString(),
      invite_token_hash: tokenHash,
      invite_expires_at: new Date(newDate.getTime() + 30 * 24 * 3600_000).toISOString(),
    };
    if (body.meeting_instructions !== undefined) patch.meeting_instructions = cleanText(body.meeting_instructions, 1200);

    const { data: updated, error } = await supabase.from('property_tours').update(patch).eq('id', tourId).select('*').single();
    if (error || !updated) return jsonErr(500, error?.message || 'Reschedule failed', req);

    await syncReservationViewing(updated as Record<string, unknown>, 'scheduled');
    await logTourEvent(tourId, 'tour_rescheduled', auth.userId, auth.userEmail, { previous: tour.scheduled_at, next: newDate.toISOString() });

    const inviteUrl = buildTourInviteUrl(siteUrl, rawToken);
    const icsUrl = buildTourIcsUrl(SUPABASE_URL, rawToken);
    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { inviteUrl, icsUrl, vipSummary });
    const emailResult = body.send_email !== false
      ? await sendTourEmailSafe(updated.guest_email, tourRescheduledEmail(emailCtx), { template: 'tour_rescheduled', tour_id: tourId, tour_code: updated.tour_code })
      : { sent: false };

    return jsonOk({
      success: true,
      tour: stripPrivateHash(updated as Record<string, unknown>),
      invite_url: inviteUrl,
      ics_url: icsUrl,
      sms_templates: buildTourSmsTemplates(emailCtx),
      email: emailResult,
    }, req);
  }

  // ── RESEND INVITE (ROTATES TOKEN SECURELY) ─────────────────────────────────
  if (action === 'resend_invite') {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const expiresHours = Math.max(1, Math.min(336, Number(body.expires_in_hours) || 48));
    const newExpiry = new Date(Date.now() + expiresHours * 3600_000).toISOString();
    const patch: Record<string, unknown> = {
      invite_token_hash: tokenHash,
      invite_expires_at: newExpiry,
    };
    if (tour.status === 'expired' || tour.status === 'cancelled') {
      patch.status = 'invite_sent';
    }
    const proposedSlots = sanitizeProposedSlots(body.proposed_slots);
    if (proposedSlots.length) patch.proposed_slots = proposedSlots;

    const { data: updated, error } = await supabase.from('property_tours').update(patch).eq('id', tourId).select('*').single();
    if (error || !updated) return jsonErr(500, error?.message || 'Resend failed', req);

    await logTourEvent(tourId, 'invite_resent', auth.userId, auth.userEmail, { expires_at: newExpiry });

    const inviteUrl = buildTourInviteUrl(siteUrl, rawToken);
    const icsUrl = buildTourIcsUrl(SUPABASE_URL, rawToken);
    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { inviteUrl, icsUrl, vipSummary });
    const emailResult = body.send_email !== false
      ? await sendTourEmailSafe(updated.guest_email, tourInviteEmail(emailCtx), { template: 'tour_invite_resent', tour_id: tourId, tour_code: updated.tour_code })
      : { sent: false };

    return jsonOk({
      success: true,
      tour: stripPrivateHash(updated as Record<string, unknown>),
      invite_url: inviteUrl,
      sms_templates: buildTourSmsTemplates(emailCtx),
      email: emailResult,
    }, req);
  }

  // ── SEND REMINDER ──────────────────────────────────────────────────────────
  if (action === 'send_reminder') {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const { data: updated, error } = await supabase
      .from('property_tours')
      .update({ invite_token_hash: tokenHash, reminder_sent_at: new Date().toISOString() })
      .eq('id', tourId)
      .select('*')
      .single();
    if (error || !updated) return jsonErr(500, error?.message || 'Reminder failed', req);

    await logTourEvent(tourId, 'reminder_sent', auth.userId, auth.userEmail);

    const inviteUrl = buildTourInviteUrl(siteUrl, rawToken);
    const icsUrl = buildTourIcsUrl(SUPABASE_URL, rawToken);
    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { inviteUrl, icsUrl, vipSummary });
    const emailResult = await sendTourEmailSafe(updated.guest_email, tourReminderEmail(emailCtx), {
      template: 'tour_reminder',
      tour_id: tourId,
      tour_code: updated.tour_code,
    });

    return jsonOk({ success: true, tour: stripPrivateHash(updated as Record<string, unknown>), email: emailResult }, req);
  }

  // ── CANCEL TOUR ────────────────────────────────────────────────────────────
  if (action === 'cancel') {
    const reason = cleanText(body.reason, 500);
    const { data: updated, error } = await supabase
      .from('property_tours')
      .update({
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        cancelled_by: auth.userId || null,
        cancel_reason: reason,
      })
      .eq('id', tourId)
      .select('*')
      .single();
    if (error || !updated) return jsonErr(500, error?.message || 'Cancel failed', req);

    await syncReservationViewing(updated as Record<string, unknown>, 'cancelled');
    await logTourEvent(tourId, 'tour_cancelled', auth.userId, auth.userEmail, { reason });

    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { vipSummary });
    const emailResult = body.send_email !== false
      ? await sendTourEmailSafe(updated.guest_email, tourCancelledEmail(emailCtx), { template: 'tour_cancelled', tour_id: tourId, tour_code: updated.tour_code })
      : { sent: false };

    return jsonOk({ success: true, tour: stripPrivateHash(updated as Record<string, unknown>), email: emailResult }, req);
  }

  // ── COMPLETE TOUR ──────────────────────────────────────────────────────────
  if (action === 'complete') {
    const notes = cleanText(body.completion_notes, 1000);
    const { data: updated, error } = await supabase
      .from('property_tours')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        completed_by: auth.userId || null,
        completed_by_email: auth.userEmail || null,
        completion_notes: notes,
      })
      .eq('id', tourId)
      .select('*')
      .single();
    if (error || !updated) return jsonErr(500, error?.message || 'Complete failed', req);

    await syncReservationViewing(updated as Record<string, unknown>, 'completed');
    await logTourEvent(tourId, 'tour_completed', auth.userId, auth.userEmail, { notes });

    const emailCtx = toEmailCtx(updated as Record<string, unknown>, { vipSummary });
    const emailResult = body.send_email !== false
      ? await sendTourEmailSafe(updated.guest_email, tourCompletedEmail(emailCtx), { template: 'tour_completed', tour_id: tourId, tour_code: updated.tour_code })
      : { sent: false };

    return jsonOk({ success: true, tour: stripPrivateHash(updated as Record<string, unknown>), email: emailResult }, req);
  }

  // ── VERIFY ATTENDEE GOVERNMENT ID CHECK-IN ─────────────────────────────────
  if (action === 'verify_attendee') {
    const attendeeName = cleanText(body.attendee_name, 140);
    const idType = cleanText(body.government_id_type, 80);
    if (!attendeeName || !idType) {
      return jsonErr(400, 'attendee_name and government_id_type are required', req);
    }
    const statusRaw = String(body.verification_status || 'verified');
    const verificationStatus = ['pending', 'verified', 'denied', 'exception_approved'].includes(statusRaw)
      ? statusRaw
      : 'verified';

    const { data: inserted, error } = await supabase
      .from('property_tour_verifications')
      .insert({
        tour_id: tourId,
        reservation_id: tour.reservation_id || null,
        app_id: tour.app_id || null,
        property_id: tour.property_id || null,
        attendee_name: attendeeName,
        attendee_email: cleanText(body.attendee_email, 160),
        attendee_phone: cleanText(body.attendee_phone, 40),
        government_id_type: idType,
        id_reference_last4: cleanText(body.id_reference_last4, 4)?.replace(/[^a-zA-Z0-9]/g, '').slice(-4) || null,
        verification_status: verificationStatus,
        exception_reason: cleanText(body.exception_reason, 500),
        verified_by_user_id: auth.userId || null,
        verified_by_email: auth.userEmail || null,
        verified_at: verificationStatus === 'pending' ? null : new Date().toISOString(),
        notes: cleanText(body.notes, 600),
      })
      .select('*')
      .single();

    if (error) return jsonErr(500, error.message, req);
    await logTourEvent(tourId, 'attendee_id_checked', auth.userId, auth.userEmail, { attendee_name: attendeeName, status: verificationStatus });
    return jsonOk({ success: true, verification: inserted }, req);
  }

  // ── LOG SMS ACTION ─────────────────────────────────────────────────────────
  if (action === 'log_sms') {
    const messageBody = cleanText(body.message_body, 1600);
    if (!messageBody) return jsonErr(400, 'message_body is required', req);
    const deliveryStatus = body.delivery_status === 'opened_sms_app' ? 'opened_sms_app' : 'copied';
    const { data: logRow, error } = await supabase
      .from('admin_communication_logs')
      .insert({
        app_id: tour.app_id || null,
        reservation_id: tour.reservation_id || null,
        tour_id: tourId,
        channel: 'sms',
        template_key: cleanText(body.template_key, 80) || 'tour_sms',
        template_label: cleanText(body.template_label, 120) || 'Tour Scheduling SMS',
        recipient_phone: cleanText(body.recipient_phone, 40) || tour.guest_phone || null,
        message_body: messageBody,
        delivery_status: deliveryStatus,
        provider: 'manual_admin_sms',
        actor_user_id: auth.userId || null,
        actor_email: auth.userEmail || null,
      })
      .select('*')
      .single();
    if (error) return jsonErr(500, error.message, req);
    return jsonOk({ success: true, log: logRow }, req);
  }

  // ── DOWNLOAD .ICS (ADMIN) ──────────────────────────────────────────────────
  if (action === 'download_ics') {
    if (!tour.scheduled_at) return jsonErr(400, 'Tour has no scheduled time yet', req);
    const ics = buildIcsCalendar(toEmailCtx(tour, { vipSummary }));
    return jsonOk({ success: true, filename: `${tour.tour_code}.ics`, ics }, req);
  }

  return jsonErr(400, `Unknown action: ${action}`, req);
});
