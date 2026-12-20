// Choice Properties — Shared: Tour Token Security & Safe Projections
// Pure WebCrypto module — zero raw tokens are ever stored in the database.

import type { ProposedSlot, TourAttendee, TourVipSummary } from './tour-email.ts';

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateOpaqueToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateTourCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < bytes.length; i++) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return `CP-TOUR-${code}`;
}

export function buildTourInviteUrl(siteUrl: string, rawToken: string): string {
  return `${siteUrl.replace(/\/$/, '')}/tour.html?token=${encodeURIComponent(rawToken)}`;
}

export function buildTourIcsUrl(supabaseUrl: string, rawToken: string): string {
  return `${supabaseUrl.replace(/\/$/, '')}/functions/v1/tour-respond?token=${encodeURIComponent(rawToken)}&action=ics`;
}

export function cleanText(v: unknown, maxLen = 500): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

export function sanitizeProposedSlots(raw: unknown): ProposedSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: ProposedSlot[] = [];
  for (let i = 0; i < raw.length && out.length < 8; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const startRaw = String(item.start_at || '').trim();
    if (!startRaw) continue;
    const startDate = new Date(startRaw);
    if (Number.isNaN(startDate.getTime())) continue;
    const slot: ProposedSlot = {
      id: cleanText(item.id, 40) || `slot_${out.length + 1}`,
      start_at: startDate.toISOString(),
    };
    if (item.end_at) {
      const endDate = new Date(String(item.end_at));
      if (!Number.isNaN(endDate.getTime())) slot.end_at = endDate.toISOString();
    }
    const label = cleanText(item.label, 120);
    if (label) slot.label = label;
    out.push(slot);
  }
  return out;
}

export function sanitizeAttendees(raw: unknown): TourAttendee[] {
  if (!Array.isArray(raw)) return [];
  const out: TourAttendee[] = [];
  for (let i = 0; i < raw.length && out.length < 10; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const name = cleanText(item.name, 120);
    if (!name) continue;
    const attendee: TourAttendee = { name };
    const relationship = cleanText(item.relationship, 60);
    if (relationship) attendee.relationship = relationship;
    const email = cleanText(item.email, 160);
    if (email) attendee.email = email;
    const phone = cleanText(item.phone, 40);
    if (phone) attendee.phone = phone;
    const applicantId = cleanText(item.applicant_id, 64);
    if (applicantId) attendee.applicant_id = applicantId;
    if (typeof item.confirmed === 'boolean') attendee.confirmed = item.confirmed;
    out.push(attendee);
  }
  return out;
}

// Explicit allowlist — NEVER exposes admin_notes, invite_token_hash, internal user IDs, SSN, income, or credit.
export function toSafeGuestTour(row: Record<string, unknown>): Record<string, unknown> {
  return {
    tour_code: row.tour_code ?? null,
    app_id: row.app_id ?? null,
    stage: row.stage ?? 'prospect',
    status: row.status ?? 'invite_sent',
    language: row.language === 'es' ? 'es' : 'en',
    guest_name: row.guest_name ?? '',
    guest_email: row.guest_email ?? null,
    guest_phone: row.guest_phone ?? null,
    property_address: row.property_address ?? '',
    proposed_slots: Array.isArray(row.proposed_slots) ? row.proposed_slots : [],
    selected_slot_id: row.selected_slot_id ?? null,
    scheduled_at: row.scheduled_at ?? null,
    previous_scheduled_at: row.previous_scheduled_at ?? null,
    timezone: row.timezone ?? 'America/Chicago',
    duration_minutes: Number(row.duration_minutes) || 30,
    meeting_instructions: row.meeting_instructions ?? null,
    coordinator_name: row.coordinator_name ?? null,
    coordinator_phone: row.coordinator_phone ?? null,
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
    id_policy_acknowledged: row.id_policy_acknowledged === true,
    guest_notes: row.guest_notes ?? null,
    confirmation_mode: row.confirmation_mode === 'auto_confirm' ? 'auto_confirm' : 'admin_confirm',
    invite_expires_at: row.invite_expires_at ?? null,
    submitted_at: row.submitted_at ?? null,
    confirmed_at: row.confirmed_at ?? null,
    completed_at: row.completed_at ?? null,
    cancelled_at: row.cancelled_at ?? null,
    cancel_reason: row.cancel_reason ?? null,
  };
}

export function toSafePortalTour(row: Record<string, unknown>): Record<string, unknown> {
  return toSafeGuestTour(row);
}

export function buildVipSummary(
  app: Record<string, unknown> | null,
  reservation: Record<string, unknown> | null,
  receiptNumber?: string | null,
): TourVipSummary | null {
  if (!app && !reservation) return null;
  const numVal = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  };
  const reservationAmount = numVal(reservation?.amount) ?? numVal(app?.holding_fee_amount);
  const creditAmount = numVal(app?.holding_fee_credit_amount) ?? numVal(reservation?.credit_amount) ?? reservationAmount;
  const firstRent = numVal(app?.prorated_first_month) ?? numVal(app?.first_month_rent) ?? numVal(app?.monthly_rent) ?? 0;
  const secDep = numVal(app?.security_deposit) ?? 0;
  const gross = (firstRent + secDep) > 0 ? firstRent + secDep : (numVal(app?.move_in_costs) ?? 0);
  const remaining = gross > 0 && creditAmount != null ? Math.max(0, Math.round((gross - creditAmount) * 100) / 100) : null;

  return {
    receipt_number: receiptNumber || (reservation?.transaction_ref ? String(reservation.transaction_ref) : null),
    reservation_amount: reservationAmount,
    credit_amount: creditAmount,
    remaining_balance: remaining,
    hold_expires_at: reservation?.hold_expires_at ? String(reservation.hold_expires_at) : null,
    monthly_rent: numVal(app?.monthly_rent),
    payment_method: reservation?.payment_method ? String(reservation.payment_method) : null,
    payment_verified_at: reservation?.payment_verified_at ? String(reservation.payment_verified_at) : null,
  };
}
