import { createClient } from 'npm:@supabase/supabase-js@2';
import { handleCors, jsonOk, jsonErr } from '../_shared/cors.ts';
import { sendEmail } from '../_shared/send-email.ts';
import { syncCustomerLifecycle } from '../_shared/customer-sync.ts';
import { holdingFeeReceivedHtml, adminReviewSummaryHtml } from '../_shared/email.ts';
import { getAdminEmails, getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';
import { generateMagicLoginUrl } from '../_shared/magic-login.ts';
import { issuePaymentReceipt, mintReceiptAccessToken } from '../_shared/payment-receipts.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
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

function numVal(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function numOpt(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function computeFinancialLedger(app: Record<string, unknown>, reservation: Record<string, unknown> | null) {
  const firstCharge =
    numOpt(app.prorated_first_month) ??
    numOpt(app.first_month_rent) ??
    numOpt(app.monthly_rent) ??
    0;
  const secDepOpt = numOpt(app.security_deposit);
  const secDep = secDepOpt ?? 0;
  const itemizedGross =
    firstCharge +
    numVal(app.last_month_rent) +
    secDep +
    numVal(app.admin_fee) +
    numVal(app.key_deposit) +
    numVal(app.parking_fee) +
    numVal(app.cleaning_fee);
  const explicitMoveIn = numOpt(app.move_in_costs);
  const grossMoveIn = itemizedGross > 0
    ? Math.round(itemizedGross * 100) / 100
    : (explicitMoveIn !== null ? explicitMoveIn : 0);

  const isVerified =
    app.holding_fee_paid === true ||
    Boolean(
      reservation &&
      ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(String(reservation.status || '')) &&
      reservation.payment_verified_at,
    );

  const reservationCollected = isVerified
    ? Math.round((numVal(reservation?.amount) || numVal(app.holding_fee_amount)) * 100) / 100
    : 0;
  const creditedTowardMoveIn = isVerified
    ? Math.round((numVal(app.holding_fee_credit_amount) || numVal(reservation?.credit_amount) || reservationCollected) * 100) / 100
    : 0;
  const remainingMoveInBalance = grossMoveIn > 0
    ? Math.max(0, Math.round((grossMoveIn - creditedTowardMoveIn) * 100) / 100)
    : (explicitMoveIn === 0 ? 0 : null);

  return {
    monthly_rent: numOpt(app.monthly_rent),
    security_deposit: secDepOpt,
    gross_move_in: grossMoveIn > 0 ? grossMoveIn : (explicitMoveIn === 0 ? 0 : null),
    reservation_collected: reservationCollected,
    credited_toward_move_in: creditedTowardMoveIn,
    remaining_move_in_balance: remainingMoveInBalance,
    is_payment_verified: isVerified,
  };
}

async function logAdminAction(
  userId: string | undefined,
  action: string,
  appId: string,
  metadata: Record<string, unknown>,
) {
  try {
    await supabase.from('admin_actions').insert({
      user_id: userId || null,
      action,
      target_type: 'application',
      target_id: appId,
      metadata: { app_id: appId, ...metadata },
    });
  } catch (_) {}
}

async function loadState(appId: string) {
  try { await supabase.rpc('expire_property_reservations'); } catch (_) {}

  const { data: app, error: appErr } = await supabase
    .from('applications')
    .select('*')
    .eq('app_id', appId)
    .maybeSingle();
  if (appErr || !app) return null;

  let property: Record<string, unknown> | null = null;
  if (app.property_id) {
    const { data: prop } = await supabase
      .from('properties')
      .select('id, address, city, state, zip, status, monthly_rent, security_deposit, default_reservation_amount, default_holding_period_hours, default_viewing_period_hours, reservation_terms_notes')
      .eq('id', app.property_id)
      .maybeSingle();
    property = prop || null;
  }

  const { data: reservations } = await supabase
    .from('property_reservations')
    .select('*')
    .eq('app_id', appId)
    .order('created_at', { ascending: false })
    .limit(5);
  const latestReservation = (reservations && reservations[0]) || null;

  let propertyActiveHold: Record<string, unknown> | null = null;
  if (app.property_id) {
    const { data: holdRow } = await supabase
      .from('property_reservations')
      .select('id, app_id, status, amount, payment_verified_at, hold_expires_at')
      .eq('property_id', app.property_id)
      .in('status', ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending'])
      .limit(1)
      .maybeSingle();
    propertyActiveHold = holdRow || null;
  }

  const { data: verifications } = await supabase
    .from('property_tour_verifications')
    .select('*')
    .eq('app_id', appId)
    .order('created_at', { ascending: false });

  const { data: smsLogs } = await supabase
    .from('admin_communication_logs')
    .select('*')
    .eq('app_id', appId)
    .order('created_at', { ascending: false })
    .limit(25);

  const { data: receipts } = await supabase
    .from('payment_receipts')
    .select('id, receipt_number, amount, payment_method, transaction_ref, paid_at, issued_at, status')
    .eq('app_id', appId)
    .eq('receipt_type', 'holding_deposit')
    .order('created_at', { ascending: false })
    .limit(5);

  const ledger = computeFinancialLedger(app, latestReservation);

  return {
    app,
    property,
    reservation: latestReservation,
    reservation_history: reservations || [],
    property_active_hold: propertyActiveHold,
    tour_verifications: verifications || [],
    communication_logs: smsLogs || [],
    holding_receipts: receipts || [],
    ledger,
    sms_provider_status: {
      configured: false,
      provider: 'manual_admin_sms',
      note: 'Automated outbound carrier SMS delivery is not configured. Use Copy Message or Open Messages App; all admin actions are logged.',
    },
  };
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== 'POST') return jsonErr(405, 'POST required');

  const auth = await verifyAdmin(req);
  if (!auth.ok) return jsonErr(401, 'Unauthorized');

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonErr(400, 'Invalid JSON body'); }

  const action = String(body.action || '').trim();
  const appId = String(body.app_id || '').trim();
  if (!action || !appId) return jsonErr(400, 'Missing action or app_id');

  try {
    if (action === 'get_state') {
      const state = await loadState(appId);
      if (!state) return jsonErr(404, 'Application not found');
      return jsonOk({ success: true, ...state });
    }

    if (action === 'create_offer') {
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return jsonErr(400, 'Reservation amount must be greater than zero');
      }
      const paymentDueAt = String(body.payment_due_at || '').trim();
      if (!paymentDueAt) return jsonErr(400, 'Payment deadline is required');

      const { data: appRow } = await supabase
        .from('applications')
        .select('property_id')
        .eq('app_id', appId)
        .maybeSingle();

      let propDefaults: { default_holding_period_hours?: number | null; default_viewing_period_hours?: number | null } | null = null;
      if (appRow?.property_id) {
        const { data: propRow } = await supabase
          .from('properties')
          .select('default_holding_period_hours, default_viewing_period_hours')
          .eq('id', appRow.property_id)
          .maybeSingle();
        propDefaults = propRow || null;
      }

      const explicitHoldRaw = body.holding_period_hours;
      const holdingHours = (explicitHoldRaw !== undefined && explicitHoldRaw !== null && explicitHoldRaw !== '')
        ? Math.round(Number(explicitHoldRaw))
        : (Number(propDefaults?.default_holding_period_hours) > 0
            ? Math.round(Number(propDefaults!.default_holding_period_hours))
            : 48);
      if (!Number.isFinite(holdingHours) || holdingHours < 1) {
        return jsonErr(400, 'Holding validity period must be at least 1 hour');
      }

      const explicitViewRaw = body.viewing_period_hours;
      const rawViewingHours = (explicitViewRaw !== undefined && explicitViewRaw !== null && explicitViewRaw !== '')
        ? Math.round(Number(explicitViewRaw))
        : (Number(propDefaults?.default_viewing_period_hours) > 0
            ? Math.round(Number(propDefaults!.default_viewing_period_hours))
            : holdingHours);
      if (!Number.isFinite(rawViewingHours) || rawViewingHours < 1) {
        return jsonErr(400, 'Viewing validity period must be at least 1 hour');
      }
      const viewingHours = Math.min(holdingHours, rawViewingHours);

      const { data: resRow, error: rpcErr } = await supabase.rpc('admin_create_property_reservation_offer', {
        p_app_id: appId,
        p_amount: amount,
        p_payment_due_at: paymentDueAt,
        p_holding_period_hours: holdingHours,
        p_viewing_period_hours: viewingHours,
        p_actor: auth.userId || null,
        p_payment_instructions: body.payment_instructions ? String(body.payment_instructions) : null,
        p_refund_policy: body.refund_policy ? String(body.refund_policy) : null,
        p_cancellation_terms: body.cancellation_terms ? String(body.cancellation_terms) : null,
        p_expiration_policy: body.expiration_policy ? String(body.expiration_policy) : null,
      });
      if (rpcErr) return jsonErr(400, rpcErr.message);

      if (body.save_as_property_default === true && appRow?.property_id) {
        const termsNote = [
          body.refund_policy ? `Refund Policy: ${String(body.refund_policy).trim()}` : '',
          body.cancellation_terms ? `Cancellation: ${String(body.cancellation_terms).trim()}` : '',
          body.expiration_policy ? `Expiration: ${String(body.expiration_policy).trim()}` : '',
        ].filter(Boolean).join('\n');
        await supabase.from('properties').update({
          default_reservation_amount: amount,
          default_holding_period_hours: holdingHours,
          default_viewing_period_hours: viewingHours,
          ...(termsNote ? { reservation_terms_notes: termsNote } : {}),
        }).eq('id', appRow.property_id);
      }

      await logAdminAction(auth.userId, 'reservation_offer_created', appId, {
        actor: auth.userEmail || 'admin',
        amount,
        payment_due_at: paymentDueAt,
        holding_period_hours: holdingHours,
        viewing_period_hours: viewingHours,
        reservation_id: resRow?.id || null,
      });

      const state = await loadState(appId);
      await syncCustomerLifecycle(supabase, {
        appId,
        email: appRow?.email || null,
        phone: appRow?.phone || null,
        curationStage: 'holding_requested',
        holdingStatus: 'requested',
        holdingAmount: Number(amount) || undefined,
        nextAction: 'Await reservation payment & verify receipt',
      });
      return jsonOk({ success: true, ...state });
    }

    if (action === 'verify_payment') {
      const amount = Number(body.amount);
      const paymentMethod = String(body.payment_method || '').trim();
      const transactionRef = String(body.transaction_ref || '').trim();
      const proofUrl = body.payment_proof_url ? String(body.payment_proof_url).trim() : null;
      if (!Number.isFinite(amount) || amount <= 0) {
        return jsonErr(400, 'Verified payment amount must be greater than zero');
      }
      if (!paymentMethod || !transactionRef) {
        return jsonErr(400, 'Payment method and verification reference are required before verifying payment');
      }

      const { data: resRow, error: rpcErr } = await supabase.rpc('admin_verify_property_reservation_payment', {
        p_app_id: appId,
        p_amount: amount,
        p_payment_method: paymentMethod,
        p_transaction_ref: transactionRef,
        p_actor: auth.userId || null,
        p_actor_email: auth.userEmail || null,
        p_payment_proof_url: proofUrl,
      });
      if (rpcErr) return jsonErr(400, rpcErr.message);

      const { data: updatedApp } = await supabase
        .from('applications')
        .select('*')
        .eq('app_id', appId)
        .single();

      let receipt = null;
      let receiptUrl: string | undefined;
      if (updatedApp) {
        try {
          receipt = await issuePaymentReceipt(supabase, updatedApp as Record<string, unknown>, 'holding_deposit', auth.userId || null);
          const rt = await mintReceiptAccessToken(appId, null);
          receiptUrl = `${getSiteUrl()}/receipt.html?receipt_id=${encodeURIComponent(receipt.id)}${rt ? `#rt=${encodeURIComponent(rt)}` : ''}`;
        } catch (recErr) {
          console.error('Holding deposit receipt generation failed:', (recErr as Error).message);
        }
      }

      let emailSent = false;
      let emailError: string | null = null;
      if (body.send_email === true && updatedApp?.email) {
        try {
          const ledger = computeFinancialLedger(updatedApp, resRow);
          const portalLink = await generateMagicLoginUrl(supabase, updatedApp.email, { appId });
          const resLocale = String(updatedApp.negotiation_language || updatedApp.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
          const resPropShort = (updatedApp.property_address || 'Your Property').split(',')[0];
          const html = holdingFeeReceivedHtml(
            updatedApp.first_name || 'Applicant',
            updatedApp.property_address || 'your property',
            portalLink || getDirectTenantPortalUrl(appId),
            body.email_message ? String(body.email_message) : undefined,
            amount,
            ledger.remaining_move_in_balance ?? undefined,
            appId,
            receiptUrl,
            receipt?.receipt_number,
            resLocale,
          );
          const res = await sendEmail({
            to: updatedApp.email,
            subject: resLocale === 'es'
              ? `Depósito de Reserva Confirmado — ${resPropShort} | Choice Properties (Ref: ${appId})`
              : `Holding Deposit Confirmed — ${resPropShort} | Choice Properties (Ref: ${appId})`,
            html,
          });
          emailSent = res.ok;
          emailError = res.ok ? null : (res.error || 'Email delivery failed');
          await supabase.from('email_logs').insert({
            app_id: appId,
            type: 'holding_fee_received',
            recipient: updatedApp.email,
            status: res.ok ? 'sent' : 'failed',
            provider: res.provider,
            error_msg: emailError,
          });

          const adminHtml = adminReviewSummaryHtml(
            updatedApp.first_name || '',
            updatedApp.last_name || '',
            updatedApp.email || '',
            updatedApp.phone || '',
            updatedApp.property_address || '',
            appId,
            amount,
            updatedApp as Record<string, unknown>,
          );
          for (const adminEmail of getAdminEmails()) {
            await sendEmail({
              to: adminEmail,
              subject: `Reservation Payment Verified — ${updatedApp.first_name || ''} ${updatedApp.last_name || ''}`.trim(),
              html: adminHtml,
            });
          }
        } catch (err) {
          emailError = (err as Error).message;
        }
      }

      await logAdminAction(auth.userId, 'reservation_payment_verified', appId, {
        actor: auth.userEmail || 'admin',
        amount,
        payment_method: paymentMethod,
        transaction_ref: transactionRef,
        reservation_id: resRow?.id || null,
        receipt_number: receipt?.receipt_number || null,
      });

      const state = await loadState(appId);
      await syncCustomerLifecycle(supabase, {
        appId,
        email: updatedApp?.email || null,
        phone: updatedApp?.phone || null,
        curationStage: 'holding_paid',
        holdingStatus: 'verified',
        holdingAmount: Number(amount) || undefined,
        creditBalance: 0,
        nextAction: 'Schedule walkthrough & prepare Lease Agreement',
      });
      return jsonOk({
        success: true,
        receipt,
        receipt_url: receiptUrl || null,
        email_sent: emailSent,
        email_error: emailError,
        ...state,
      });
    }

    if (action === 'cancel_or_expire') {
      const reason = String(body.reason || 'Reservation released by admin').trim();
      const refundStatus = String(body.refund_status || 'none').trim();
      const { data: resRow, error: rpcErr } = await supabase.rpc('admin_cancel_property_reservation', {
        p_app_id: appId,
        p_reason: reason,
        p_refund_status: refundStatus,
        p_actor: auth.userId || null,
      });
      if (rpcErr) return jsonErr(400, rpcErr.message);

      await logAdminAction(auth.userId, 'reservation_cancelled', appId, {
        actor: auth.userEmail || 'admin',
        reason,
        refund_status: refundStatus,
        reservation_id: resRow?.id || null,
      });

      const state = await loadState(appId);
      await syncCustomerLifecycle(supabase, {
        appId,
        curationStage: 'approved',
        holdingStatus: refundStatus === 'refunded' ? 'refunded' : 'cancelled',
        nextAction: 'Follow up after reservation release',
      });
      return jsonOk({ success: true, ...state });
    }

    if (action === 'schedule_tour') {
      const scheduledAt = String(body.scheduled_at || '').trim();
      if (!scheduledAt) return jsonErr(400, 'Scheduled date/time is required');
      const notes = body.notes ? String(body.notes) : null;
      const { data: resRow, error: rpcErr } = await supabase.rpc('admin_schedule_property_viewing', {
        p_app_id: appId,
        p_scheduled_at: scheduledAt,
        p_notes: notes,
        p_actor: auth.userId || null,
      });
      if (rpcErr) return jsonErr(400, rpcErr.message);

      await logAdminAction(auth.userId, 'tour_scheduled', appId, {
        actor: auth.userEmail || 'admin',
        scheduled_at: scheduledAt,
        reservation_id: resRow?.id || null,
      });

      const state = await loadState(appId);
      return jsonOk({ success: true, ...state });
    }

    if (action === 'verify_tour_attendee') {
      const attendeeName = String(body.attendee_name || '').trim();
      const governmentIdType = String(body.government_id_type || '').trim();
      const verificationStatus = String(body.verification_status || 'verified').trim();
      const idLast4Raw = body.id_reference_last4 ? String(body.id_reference_last4).replace(/[^a-zA-Z0-9]/g, '').slice(-4) : null;
      const exceptionReason = body.exception_reason ? String(body.exception_reason).trim() : null;

      if (!attendeeName) return jsonErr(400, 'Attendee full name is required');
      if (!governmentIdType) return jsonErr(400, 'Government ID type is required');
      if (!['pending', 'verified', 'denied', 'exception_approved'].includes(verificationStatus)) {
        return jsonErr(400, 'Invalid verification status');
      }
      if (verificationStatus === 'verified' && !idLast4Raw) {
        return jsonErr(400, 'Last 4 characters of government ID reference are required when marking ID verified');
      }
      if (verificationStatus === 'exception_approved' && (!exceptionReason || exceptionReason.length < 5)) {
        return jsonErr(400, 'A documented exception reason of at least 5 characters is required');
      }

      const { data: openRes } = await supabase
        .from('property_reservations')
        .select('id, property_id')
        .eq('app_id', appId)
        .in('status', ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!openRes) {
        return jsonErr(400, 'An active verified reservation is required before verifying tour attendee Government ID');
      }

      const isFinalDecision = verificationStatus !== 'pending';
      const payload = {
        reservation_id: body.reservation_id ? String(body.reservation_id) : openRes.id,
        app_id: appId,
        property_id: openRes.property_id,
        attendee_name: attendeeName,
        attendee_email: body.attendee_email ? String(body.attendee_email).trim() : null,
        attendee_phone: body.attendee_phone ? String(body.attendee_phone).trim() : null,
        applicant_id: body.applicant_id ? String(body.applicant_id) : null,
        government_id_type: governmentIdType,
        id_reference_last4: idLast4Raw,
        verification_status: verificationStatus,
        exception_reason: exceptionReason,
        verified_by_user_id: isFinalDecision ? (auth.userId || null) : null,
        verified_by_email: isFinalDecision ? (auth.userEmail || null) : null,
        verified_at: isFinalDecision ? new Date().toISOString() : null,
        notes: body.notes ? String(body.notes).trim() : null,
        updated_at: new Date().toISOString(),
      };

      let saved;
      if (body.verification_id) {
        const { data, error } = await supabase
          .from('property_tour_verifications')
          .update(payload)
          .eq('id', String(body.verification_id))
          .eq('app_id', appId)
          .select('*')
          .single();
        if (error) return jsonErr(400, error.message);
        saved = data;
      } else {
        const { data, error } = await supabase
          .from('property_tour_verifications')
          .insert(payload)
          .select('*')
          .single();
        if (error) return jsonErr(400, error.message);
        saved = data;
      }

      await logAdminAction(auth.userId, `tour_attendee_id_${verificationStatus}`, appId, {
        actor: auth.userEmail || 'admin',
        attendee_name: attendeeName,
        government_id_type: governmentIdType,
        verification_id: saved?.id || null,
        exception_reason: exceptionReason,
      });

      const state = await loadState(appId);
      return jsonOk({ success: true, verification: saved, ...state });
    }

    if (action === 'complete_tour') {
      const { data: resRow, error: rpcErr } = await supabase.rpc('admin_complete_property_viewing', {
        p_app_id: appId,
        p_viewing_notes: body.viewing_notes ? String(body.viewing_notes) : null,
        p_actor: auth.userId || null,
        p_exception_reason: body.exception_reason ? String(body.exception_reason) : null,
        p_actor_email: auth.userEmail || null,
      });
      if (rpcErr) return jsonErr(400, rpcErr.message);

      await logAdminAction(auth.userId, 'tour_completed', appId, {
        actor: auth.userEmail || 'admin',
        reservation_id: resRow?.id || null,
        exception_reason: body.exception_reason ? String(body.exception_reason) : null,
      });

      const state = await loadState(appId);
      return jsonOk({ success: true, ...state });
    }

    if (action === 'log_or_send_sms') {
      const templateKey = String(body.template_key || '').trim();
      const templateLabel = body.template_label ? String(body.template_label).trim() : templateKey;
      const messageBody = String(body.message_body || '').trim();
      const recipientPhone = body.recipient_phone ? String(body.recipient_phone).trim() : null;
      const deliveryAction = String(body.delivery_action || 'copied').trim();
      if (!templateKey || !messageBody) {
        return jsonErr(400, 'Template key and SMS message body are required');
      }
      if (!['copied', 'opened_sms_app', 'send'].includes(deliveryAction)) {
        return jsonErr(400, 'Invalid SMS delivery action');
      }

      const state = await loadState(appId);
      if (!state) return jsonErr(404, 'Application not found');

      const res = state.reservation as Record<string, unknown> | null;
      const isPaymentVerified = Boolean(
        state.ledger?.is_payment_verified &&
        res &&
        ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(String(res.status || '')),
      );

      // Server-side guard: NEVER allow Reservation Confirmed SMS when payment is not verified.
      if (templateKey === 'reservation_confirmed' && !isPaymentVerified) {
        await supabase.from('admin_communication_logs').insert({
          app_id: appId,
          reservation_id: res?.id ? String(res.id) : null,
          channel: 'sms',
          template_key: templateKey,
          template_label: templateLabel,
          recipient_phone: recipientPhone,
          message_body: messageBody,
          rendered_terms: (body.rendered_terms && typeof body.rendered_terms === 'object') ? body.rendered_terms : {},
          delivery_status: 'blocked',
          provider: 'manual_admin_sms',
          error_message: 'Blocked: Reservation payment has not been verified and recorded.',
          actor_user_id: auth.userId || null,
          actor_email: auth.userEmail || null,
        });
        return jsonErr(409, 'Reservation Confirmed SMS is locked until the reservation payment is verified and recorded.');
      }

      const isDirectSendAttempt = deliveryAction === 'send';
      const deliveryStatus = isDirectSendAttempt ? 'failed' : deliveryAction;
      const errorMessage = isDirectSendAttempt
        ? 'Automated outbound carrier SMS provider is not configured. Use Copy Message or Open Messages App.'
        : null;

      const { data: logRow, error: logErr } = await supabase
        .from('admin_communication_logs')
        .insert({
          app_id: appId,
          reservation_id: res?.id ? String(res.id) : null,
          channel: 'sms',
          template_key: templateKey,
          template_label: templateLabel,
          recipient_phone: recipientPhone,
          message_body: messageBody,
          rendered_terms: (body.rendered_terms && typeof body.rendered_terms === 'object') ? body.rendered_terms : {},
          delivery_status: deliveryStatus,
          provider: 'manual_admin_sms',
          error_message: errorMessage,
          actor_user_id: auth.userId || null,
          actor_email: auth.userEmail || null,
        })
        .select('*')
        .single();
      if (logErr) return jsonErr(500, 'Could not persist communication log: ' + logErr.message);

      await logAdminAction(auth.userId, `admin_sms_${deliveryStatus}`, appId, {
        actor: auth.userEmail || 'admin',
        template_key: templateKey,
        recipient_phone: recipientPhone,
      });

      const refreshed = await loadState(appId);
      if (isDirectSendAttempt) {
        return jsonOk({
          success: true,
          delivered: false,
          provider_configured: false,
          message: 'Automated carrier SMS delivery is not configured in this environment. Use Copy Message or Open Messages App.',
          log: logRow,
          ...refreshed,
        });
      }

      return jsonOk({
        success: true,
        delivered: false,
        provider_configured: false,
        action_logged: deliveryAction,
        log: logRow,
        ...refreshed,
      });
    }

    return jsonErr(400, `Unsupported action "${action}"`);
  } catch (err) {
    return jsonErr(500, (err as Error).message || 'Reservation operation failed');
  }
});
