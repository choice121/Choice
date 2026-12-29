// Choice Properties — Edge Function: send-inquiry
// Handles all inquiry, tenant reply, and App-ID recovery emails server-side
// via the HMAC-signed GAS raw_html relay (templates live in _shared/email.ts).
//
// Handles:
//   type: 'tenant_reply'              → notifies landlord of tenant portal reply
//   type: 'app_id_recovery_by_email'  → looks up applications server-side & emails IDs
//   type: 'app_id_recovery'           → emails a specific application ID
//   default ('new_inquiry')           → saves inquiry + emails tenant & landlord
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsResponse } from '../_shared/cors.ts';
import { getClientIp, jsonResponse } from '../_shared/utils.ts';
import { isDbRateLimited } from '../_shared/rate-limit.ts';
import { sendEmail } from '../_shared/send-email.ts';
import {
  appIdRecoveryHtml,
  inquiryReplyHtml,
  newMessageLandlordHtml,
} from '../_shared/email.ts';
import { getDirectTenantPortalUrl, getSiteUrl } from '../_shared/config.ts';

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW = 5 * 60 * 1000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  let body: Record<string, any> = {};
  try {
    body = await req.json();
  } catch { /* empty body */ }
  const { type } = body;

  const clientIp = getClientIp(req);
  const rateLimitExempt = type === 'tenant_reply' || type === 'app_id_recovery';
  if (!rateLimitExempt && await isDbRateLimited(clientIp, 'send-inquiry', RATE_LIMIT_MAX, RATE_LIMIT_WINDOW)) {
    return jsonResponse(
      { success: false, error: 'Too many requests. Please wait a few minutes before trying again.' },
      429,
      { 'Retry-After': '300' },
    );
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // ── Tenant Reply → Landlord Notification ──────────────────────────────
    if (type === 'tenant_reply') {
      const { app_id, tenant_name, message } = body;
      if (!app_id || !message) throw new Error('app_id and message required');

      const { data: appRow } = await supabase
        .from('applications')
        .select('landlord_id, first_name, last_name, property_address')
        .eq('app_id', app_id)
        .maybeSingle();

      if (appRow?.landlord_id) {
        const { data: landlordRow } = await supabase
          .from('landlords')
          .select('email, contact_name, business_name')
          .eq('id', appRow.landlord_id)
          .maybeSingle();

        if (landlordRow?.email) {
          const landlordName = landlordRow.business_name || landlordRow.contact_name || 'Landlord';
          const applicantName = tenant_name || `${appRow.first_name || ''} ${appRow.last_name || ''}`.trim() || 'Tenant';
          const dashboardUrl = `${getSiteUrl()}/landlord/applications.html?highlight=${encodeURIComponent(app_id)}`;
          const { subject, html } = newMessageLandlordHtml({
            landlordName,
            tenantName: applicantName,
            message,
            propertyLabel: appRow.property_address || 'your property',
            appId: app_id,
            dashboardUrl,
          });
          try {
            const res = await sendEmail({ to: landlordRow.email, subject, html });
            await supabase.from('email_logs').insert({
              type: 'new_message_landlord',
              recipient: landlordRow.email,
              status: res.ok ? 'sent' : 'failed',
              provider: res.provider,
              app_id,
              error_msg: res.ok ? null : (res.error || 'send failed'),
            });
          } catch (e) {
            await supabase.from('email_logs').insert({
              type: 'new_message_landlord',
              recipient: landlordRow.email,
              status: 'failed',
              provider: 'none',
              app_id,
              error_msg: (e as Error)?.message || 'Network error',
            });
          }
        }
      }

      return jsonResponse({ success: true });
    }

    // ── App-ID Recovery by Email (server-side lookup) ─────────────────────
    if (type === 'app_id_recovery_by_email') {
      const { email, dashboard_url } = body;
      if (!email) throw new Error('email required');
      const dashBase = (dashboard_url || '').replace(/\/+$/, '');
      const { data: appRows } = await supabase
        .from('applications')
        .select('app_id, preferred_language, property_address, created_at')
        .ilike('email', email)
        .order('created_at', { ascending: false })
        .limit(5);

      if (appRows && appRows.length > 0) {
        for (const row of appRows) {
          const portalUrl = dashBase
            ? `${dashBase}?id=${encodeURIComponent(row.app_id)}`
            : getDirectTenantPortalUrl(row.app_id, { email });
          const preferred_language = row.preferred_language || 'en';
          const { subject, html } = appIdRecoveryHtml({
            appId: row.app_id,
            portalUrl,
            language: preferred_language,
          });
          try {
            const res = await sendEmail({ to: email, subject, html });
            await supabase.from('email_logs').insert({
              type: 'app_id_recovery',
              recipient: email,
              status: res.ok ? 'sent' : 'failed',
              provider: res.provider,
              app_id: row.app_id,
              error_msg: res.ok ? null : (res.error || 'send failed'),
            });
          } catch (e) {
            await supabase.from('email_logs').insert({
              type: 'app_id_recovery',
              recipient: email,
              status: 'failed',
              provider: 'none',
              app_id: row.app_id,
              error_msg: (e as Error)?.message || 'Network error',
            });
          }
        }
      }

      return jsonResponse({ success: true });
    }

    // ── App-ID Recovery ───────────────────────────────────────────────────
    if (type === 'app_id_recovery') {
      const { email, app_id, dashboard_url } = body;
      if (!email || !app_id) throw new Error('email and app_id required');
      const { data: appRow } = await supabase
        .from('applications')
        .select('preferred_language')
        .eq('app_id', app_id)
        .maybeSingle();
      const preferred_language = appRow?.preferred_language || 'en';
      const portalUrl = dashboard_url || getDirectTenantPortalUrl(app_id, { email });
      const { subject, html } = appIdRecoveryHtml({
        appId: app_id,
        portalUrl,
        language: preferred_language,
      });
      try {
        const res = await sendEmail({ to: email, subject, html });
        await supabase.from('email_logs').insert({
          type: 'app_id_recovery',
          recipient: email,
          status: res.ok ? 'sent' : 'failed',
          provider: res.provider,
          app_id,
          error_msg: res.ok ? null : (res.error || 'send failed'),
        });
      } catch (e) {
        await supabase.from('email_logs').insert({
          type: 'app_id_recovery',
          recipient: email,
          status: 'failed',
          provider: 'none',
          app_id,
          error_msg: (e as Error)?.message || 'Network error',
        });
      }
      return jsonResponse({ success: true });
    }

    // ── Inquiry Emails (tenant confirmation + landlord alert) ─────────────
    const { tenant_name, tenant_email, tenant_language, message, property_id, insert_payload } = body;
    if (!tenant_email) throw new Error('tenant_email required');
    if (!message) throw new Error('message required');

    const hasUrl = /https?:\/\/\S+|www\.\S+/i.test(message);
    if (hasUrl) {
      return jsonResponse(
        { success: false, error: 'Messages may not contain links. Please describe your inquiry in plain text.' },
        400,
      );
    }

    if (insert_payload && typeof insert_payload === 'object') {
      const { error: insertErr } = await supabase.from('inquiries').insert(insert_payload);
      if (insertErr) throw new Error(`Failed to save inquiry: ${insertErr.message}`);
    }

    let propertyLabel = property_id || '';
    if (property_id) {
      const { data: propLookup } = await supabase
        .from('properties')
        .select('title, address, city')
        .eq('id', property_id)
        .single();
      if (propLookup?.title) {
        propertyLabel = propLookup.address && propLookup.city
          ? `${propLookup.title} — ${propLookup.address}, ${propLookup.city}`
          : propLookup.title;
      }
    }

    // Tenant confirmation
    try {
      const { subject, html } = inquiryReplyHtml({
        name: tenant_name || 'Applicant',
        message,
        propertyLabel: propertyLabel || 'Property',
        language: tenant_language || 'en',
      });
      const res = await sendEmail({ to: tenant_email, subject, html });
      await supabase.from('email_logs').insert({
        type: 'inquiry_reply',
        recipient: tenant_email,
        status: res.ok ? 'sent' : 'failed',
        provider: res.provider,
        error_msg: res.ok ? null : (res.error || 'send failed'),
      });
    } catch (e) {
      await supabase.from('email_logs').insert({
        type: 'inquiry_reply',
        recipient: tenant_email,
        status: 'failed',
        provider: 'none',
        error_msg: (e as Error)?.message || 'Network error',
      });
    }

    // Landlord notification
    if (property_id) {
      const { data: prop } = await supabase
        .from('properties')
        .select('landlords(email, contact_name, business_name)')
        .eq('id', property_id)
        .single();
      const landlordObj = Array.isArray((prop as any)?.landlords)
        ? (prop as any).landlords[0]
        : (prop as any)?.landlords;
      const landlordEmail = landlordObj?.email;
      if (landlordEmail) {
        const landlordName = landlordObj?.business_name || landlordObj?.contact_name || 'Landlord';
        const dashboardUrl = `${getSiteUrl()}/landlord/inquiries.html`;
        const { subject, html } = newMessageLandlordHtml({
          landlordName,
          tenantName: tenant_name || 'Prospective Tenant',
          tenantEmail: tenant_email,
          message,
          propertyLabel: propertyLabel || 'your property',
          dashboardUrl,
        });
        try {
          const res = await sendEmail({ to: landlordEmail, subject, html });
          await supabase.from('email_logs').insert({
            type: 'new_message_landlord',
            recipient: landlordEmail,
            status: res.ok ? 'sent' : 'failed',
            provider: res.provider,
            error_msg: res.ok ? null : (res.error || 'send failed'),
          });
        } catch (e) {
          await supabase.from('email_logs').insert({
            type: 'new_message_landlord',
            recipient: landlordEmail,
            status: 'failed',
            provider: 'none',
            error_msg: (e as Error)?.message || 'Network error',
          });
        }
      }
    }

    return jsonResponse({ success: true });
  } catch (err) {
    return jsonResponse({ success: false, error: (err as Error).message }, 500);
  }
});
