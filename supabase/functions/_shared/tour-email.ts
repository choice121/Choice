// Choice Properties — Shared: Stage-Tailored Bilingual Tour Emails, SMS & Calendar (.ics)
// Pure TypeScript module with zero Deno-only globals so it can be imported by
// Supabase Edge Functions AND verified cleanly in Node.js unit tests.

export type TourStage =
  | 'prospect'
  | 'applied_fee_pending'
  | 'under_review'
  | 'approved_holding_pending'
  | 'approved_holding_verified'
  | 'lease_move_in';

export type TourStatus =
  | 'invite_sent'
  | 'pending_confirmation'
  | 'confirmed'
  | 'rescheduled'
  | 'completed'
  | 'cancelled'
  | 'expired';

export type TourLanguage = 'en' | 'es';

export interface ProposedSlot {
  id: string;
  start_at: string;
  end_at?: string;
  label?: string;
}

export interface TourAttendee {
  name: string;
  relationship?: string;
  email?: string;
  phone?: string;
  applicant_id?: string;
  confirmed?: boolean;
}

export interface TourVipSummary {
  receipt_number?: string | null;
  reservation_amount?: number | null;
  credit_amount?: number | null;
  remaining_balance?: number | null;
  hold_expires_at?: string | null;
  monthly_rent?: number | null;
  payment_method?: string | null;
  payment_verified_at?: string | null;
}

export interface TourEmailContext {
  tour_code: string;
  stage: TourStage;
  status: TourStatus;
  language: TourLanguage;
  guest_name: string;
  guest_email?: string | null;
  guest_phone?: string | null;
  property_address: string;
  app_id?: string | null;
  scheduled_at?: string | null;
  previous_scheduled_at?: string | null;
  timezone?: string | null;
  duration_minutes?: number | null;
  proposed_slots?: ProposedSlot[];
  meeting_instructions?: string | null;
  coordinator_name?: string | null;
  coordinator_phone?: string | null;
  attendees?: TourAttendee[];
  guest_notes?: string | null;
  cancel_reason?: string | null;
  completion_notes?: string | null;
  confirmation_mode?: 'admin_confirm' | 'auto_confirm';
  invite_url?: string | null;
  invite_expires_at?: string | null;
  ics_url?: string | null;
  portal_url?: string | null;
  admin_url?: string | null;
  vip_summary?: TourVipSummary | null;
  site_url?: string | null;
}

export const VALID_TOUR_STAGES: readonly TourStage[] = [
  'prospect',
  'applied_fee_pending',
  'under_review',
  'approved_holding_pending',
  'approved_holding_verified',
  'lease_move_in',
] as const;

export const VALID_TOUR_STATUSES: readonly TourStatus[] = [
  'invite_sent',
  'pending_confirmation',
  'confirmed',
  'rescheduled',
  'completed',
  'cancelled',
  'expired',
] as const;

export function normalizeLang(raw?: unknown): TourLanguage {
  return String(raw || '').toLowerCase().startsWith('es') ? 'es' : 'en';
}

export function normalizeStage(raw?: unknown): TourStage {
  const s = String(raw || '').trim();
  return (VALID_TOUR_STAGES as readonly string[]).includes(s) ? (s as TourStage) : 'prospect';
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeUrl(raw?: string | null, fallback = ''): string {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // Allow same-origin relative paths only
    if (s.startsWith('/') && !s.startsWith('//')) return s;
  }
  return fallback;
}

export function formatMoney(amount?: number | string | null): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '—';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function firstNameOf(fullName?: string | null): string {
  const clean = String(fullName || '').trim();
  if (!clean) return 'Guest';
  return clean.split(/\s+/)[0] || clean;
}

export function formatTourDateTime(
  iso?: string | null,
  tz = 'America/Chicago',
  lang: TourLanguage = 'en',
): string {
  if (!iso) return lang === 'es' ? 'Por confirmar' : 'To be confirmed';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return lang === 'es' ? 'Por confirmar' : 'To be confirmed';
  const locale = lang === 'es' ? 'es-US' : 'en-US';
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: tz || 'America/Chicago',
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(d);
  }
}

export function formatShortDateTime(
  iso?: string | null,
  tz = 'America/Chicago',
  lang: TourLanguage = 'en',
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const locale = lang === 'es' ? 'es-US' : 'en-US';
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: tz || 'America/Chicago',
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return d.toLocaleString(locale);
  }
}

// ── Stage auto-detection (advisory only — admin can always override) ─────────
export function detectTourStage(
  app?: Record<string, unknown> | null,
  reservation?: Record<string, unknown> | null,
): TourStage {
  if (!app) return 'prospect';

  const leaseStatus = String(app.lease_status || '').toLowerCase();
  const moveInStatus = String(app.move_in_status || '').toLowerCase();
  if (
    ['sent', 'awaiting_co_sign', 'signed', 'co_signed', 'executed'].includes(leaseStatus) ||
    ['scheduled', 'confirmed', 'completed'].includes(moveInStatus)
  ) {
    return 'lease_move_in';
  }

  const resStatus = String(reservation?.status || '').toLowerCase();
  const holdingVerified =
    app.holding_fee_paid === true ||
    ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus);
  if (holdingVerified) {
    return 'approved_holding_verified';
  }

  const status = String(app.status || '').toLowerCase();
  if (status === 'approved') {
    return 'approved_holding_pending';
  }

  const payStatus = String(app.payment_status || '').toLowerCase();
  if (payStatus === 'unpaid' && (Number(app.application_fee) > 0 || app.payment_status === 'unpaid')) {
    if (['pending', 'under_review', 'additional_info_required'].includes(status)) {
      return 'applied_fee_pending';
    }
  }

  if (['pending', 'under_review', 'additional_info_required', 'waitlisted'].includes(status)) {
    return 'under_review';
  }

  return 'prospect';
}

// ── Stage visual & copy metadata (EN / ES) ───────────────────────────────────
export interface StageCopy {
  accent: string;
  accentSoft: string;
  border: string;
  badgeEn: string;
  badgeEs: string;
  labelEn: string;
  labelEs: string;
  inviteTitleEn: string;
  inviteTitleEs: string;
  inviteIntroEn: (addr: string) => string;
  inviteIntroEs: (addr: string) => string;
  confirmTitleEn: string;
  confirmTitleEs: string;
  nextStepEn: string;
  nextStepEs: string;
  isVip: boolean;
}

export const STAGE_META: Record<TourStage, StageCopy> = {
  prospect: {
    accent: '#1a5276',
    accentSoft: '#f0f7fb',
    border: '#bfd8e8',
    badgeEn: 'Private Property Preview',
    badgeEs: 'Vista Privada de Propiedad',
    labelEn: 'Prospective Guest',
    labelEs: 'Visitante Interesado',
    inviteTitleEn: 'Your Private Property Tour Invitation',
    inviteTitleEs: 'Su Invitación a un Recorrido Privado',
    inviteIntroEn: (addr) => `You are invited to schedule a private walkthrough of <strong>${addr}</strong> with Choice Properties. Choose the available time window that works best for you below.`,
    inviteIntroEs: (addr) => `Le invitamos a programar un recorrido privado en <strong>${addr}</strong> con Choice Properties. Seleccione el horario disponible que mejor le convenga a continuación.`,
    confirmTitleEn: 'Private Property Tour Confirmed',
    confirmTitleEs: 'Recorrido Privado Confirmado',
    nextStepEn: 'If you love the home, your coordinator can send our rental application link right after your tour. Standard Application Fee: $50.',
    nextStepEs: 'Si la propiedad le interesa, su coordinador puede enviarle el enlace de solicitud después del recorrido. Tarifa estándar de solicitud: $50.',
    isVip: false,
  },
  applied_fee_pending: {
    accent: '#b45309',
    accentSoft: '#fffbeb',
    border: '#fde68a',
    badgeEn: 'Applicant Walkthrough · Fee Pending',
    badgeEs: 'Recorrido de Solicitante · Tarifa Pendiente',
    labelEn: 'Applied (Fee Pending)',
    labelEs: 'Solicitud Enviada (Tarifa Pendiente)',
    inviteTitleEn: 'Schedule Your Private Property Walkthrough',
    inviteTitleEs: 'Programe su Recorrido Privado',
    inviteIntroEn: (addr) => `Thank you for submitting your application for <strong>${addr}</strong>. We have prepared private tour times for you below. Please note: your $50 application screening fee remains pending, and touring does not pause availability.`,
    inviteIntroEs: (addr) => `Gracias por enviar su solicitud para <strong>${addr}</strong>. Hemos preparado horarios de recorrido privado a continuación. Nota: su tarifa de solicitud de $50 sigue pendiente y el recorrido no reserva la propiedad.`,
    confirmTitleEn: 'Property Walkthrough Confirmed',
    confirmTitleEs: 'Recorrido de Propiedad Confirmado',
    nextStepEn: 'To keep your application moving through underwriting, please coordinate your $50 application fee with your leasing coordinator when ready.',
    nextStepEs: 'Para que su solicitud avance en revisión, coordine el pago de la tarifa de solicitud de $50 con su coordinador cuando esté listo.',
    isVip: false,
  },
  under_review: {
    accent: '#1d4ed8',
    accentSoft: '#eff6ff',
    border: '#bfdbfe',
    badgeEn: 'Applicant Tour · Under Review',
    badgeEs: 'Recorrido de Solicitante · En Revisión',
    labelEn: 'Under Review',
    labelEs: 'En Revisión',
    inviteTitleEn: 'Schedule Your Private Property Tour',
    inviteTitleEs: 'Programe su Recorrido Privado',
    inviteIntroEn: (addr) => `While our team actively reviews your application for <strong>${addr}</strong>, you are invited to select a private walkthrough time below. Please note that touring is welcome at this stage and does not yet reserve the home.`,
    inviteIntroEs: (addr) => `Mientras nuestro equipo revisa activamente su solicitud para <strong>${addr}</strong>, le invitamos a elegir un horario para recorrer la propiedad. El recorrido no reserva aún la vivienda.`,
    confirmTitleEn: 'Applicant Property Tour Confirmed',
    confirmTitleEs: 'Recorrido de Solicitante Confirmado',
    nextStepEn: 'Our underwriting team will continue reviewing your file and notify you of the final decision once verification is complete.',
    nextStepEs: 'Nuestro equipo continuará evaluando su expediente y le notificará la decisión final una vez completada la verificación.',
    isVip: false,
  },
  approved_holding_pending: {
    accent: '#0f766e',
    accentSoft: '#f0fdfa',
    border: '#99f6e4',
    badgeEn: 'Approved Applicant Tour',
    badgeEs: 'Recorrido · Solicitante Aprobado',
    labelEn: 'Approved (Hold Pending)',
    labelEs: 'Aprobado (Reserva Pendiente)',
    inviteTitleEn: 'Congratulations — Schedule Your Approved Walkthrough',
    inviteTitleEs: 'Felicidades — Programe su Recorrido de Aprobado',
    inviteIntroEn: (addr) => `Your application for <strong>${addr}</strong> has been <strong>approved</strong>! Choose a private tour time below. Please remember: the property remains open to other applicants until a reservation payment is verified and recorded.`,
    inviteIntroEs: (addr) => `¡Su solicitud para <strong>${addr}</strong> ha sido <strong>aprobada</strong>! Elija un horario para su recorrido privado. Recuerde: la propiedad sigue disponible para otros solicitantes hasta que se verifique un pago de reserva.`,
    confirmTitleEn: 'Approved Applicant Tour Confirmed',
    confirmTitleEs: 'Recorrido de Aprobado Confirmado',
    nextStepEn: 'Ready to take this home off the market after your walkthrough? Ask your coordinator for your reservation terms — 100% of verified reservation funds are credited toward move-in.',
    nextStepEs: '¿Desea reservar la vivienda después de su visita? Solicite los términos de reserva a su coordinador — el 100% se acredita a su mudanza.',
    isVip: false,
  },
  approved_holding_verified: {
    accent: '#065f46',
    accentSoft: '#ecfdf5',
    border: '#6ee7b7',
    badgeEn: '★ EXCLUSIVE HOLD — RESERVED FOR YOU',
    badgeEs: '★ RESERVA EXCLUSIVA — APARTADA PARA USTED',
    labelEn: 'VIP · Holding Verified',
    labelEs: 'VIP · Reserva Verificada',
    inviteTitleEn: 'Your Exclusive Reserved-Home Walkthrough',
    inviteTitleEs: 'Su Recorrido Exclusivo de Vivienda Reservada',
    inviteIntroEn: (addr) => `Your reservation payment for <strong>${addr}</strong> is <strong>verified</strong> and the property is held exclusively for your household. Select your preferred private walkthrough time below — your details are already prefilled.`,
    inviteIntroEs: (addr) => `Su pago de reserva para <strong>${addr}</strong> está <strong>verificado</strong> y la propiedad está reservada exclusivamente para su hogar. Elija su horario preferido a continuación — sus datos ya están precargados.`,
    confirmTitleEn: 'VIP Reserved-Home Tour Pass Confirmed',
    confirmTitleEs: 'Pase VIP de Recorrido Confirmado',
    nextStepEn: 'After your walkthrough, our team will finalize and send your Residential Lease Agreement for electronic signature. 100% of your verified reservation payment is credited toward your move-in balance.',
    nextStepEs: 'Después de su recorrido, nuestro equipo enviará su Contrato de Arrendamiento para firma electrónica. El 100% de su pago de reserva verificado se acredita a su saldo de mudanza.',
    isVip: true,
  },
  lease_move_in: {
    accent: '#3730a3',
    accentSoft: '#eef2ff',
    border: '#c7d2fe',
    badgeEn: 'Move-In & Orientation Walkthrough',
    badgeEs: 'Recorrido de Mudanza y Orientación',
    labelEn: 'Lease / Move-In',
    labelEs: 'Contrato / Mudanza',
    inviteTitleEn: 'Schedule Your Move-In Walkthrough & Orientation',
    inviteTitleEs: 'Programe su Recorrido de Mudanza y Orientación',
    inviteIntroEn: (addr) => `We are excited to welcome you to <strong>${addr}</strong>! Select your preferred walkthrough and orientation time below so we can review property features, access details, and answer any questions.`,
    inviteIntroEs: (addr) => `¡Nos alegra darle la bienvenida a <strong>${addr}</strong>! Seleccione su horario preferido para revisar los detalles de la vivienda, el acceso y responder cualquier pregunta.`,
    confirmTitleEn: 'Move-In Walkthrough Confirmed',
    confirmTitleEs: 'Recorrido de Mudanza Confirmado',
    nextStepEn: 'Please bring a valid Government-issued photo ID. Keep your Tenant Portal handy for your Move-In Condition Checklist and orientation documents.',
    nextStepEs: 'Por favor traiga una identificación oficial con fotografía vigente. Tenga a mano su Portal de Inquilinos para su lista de condición de mudanza.',
    isVip: false,
  },
};

export const STATUS_LABELS: Record<TourStatus, { en: string; es: string }> = {
  invite_sent: { en: 'Invitation Sent', es: 'Invitación Enviada' },
  pending_confirmation: { en: 'Awaiting Admin Confirmation', es: 'Esperando Confirmación' },
  confirmed: { en: 'Confirmed', es: 'Confirmado' },
  rescheduled: { en: 'Rescheduled', es: 'Reprogramado' },
  completed: { en: 'Completed', es: 'Completado' },
  cancelled: { en: 'Cancelled', es: 'Cancelado' },
  expired: { en: 'Expired', es: 'Expirado' },
};

// ── RFC 5545 .ics calendar generator ─────────────────────────────────────────
function escapeIcs(text: unknown): string {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function toIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    'T' +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  );
}

export function buildIcsCalendar(ctx: TourEmailContext): string {
  const lang = normalizeLang(ctx.language);
  const start = ctx.scheduled_at ? new Date(ctx.scheduled_at) : null;
  if (!start || Number.isNaN(start.getTime())) {
    throw new Error('Cannot build ICS without a valid scheduled_at date');
  }
  const durationMin = Math.max(10, Math.min(240, Number(ctx.duration_minutes) || 30));
  const end = new Date(start.getTime() + durationMin * 60_000);
  const now = new Date();
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const summary = lang === 'es'
    ? `Recorrido Choice Properties — ${ctx.property_address}`
    : `Choice Properties Tour — ${ctx.property_address}`;

  const descParts = [
    lang === 'es' ? `Etapa: ${meta.labelEs}` : `Stage: ${meta.labelEn}`,
    lang === 'es' ? `Código de recorrido: ${ctx.tour_code}` : `Tour Pass Code: ${ctx.tour_code}`,
    lang === 'es'
      ? 'Requisito: Se requiere identificación oficial con fotografía vigente para todos los asistentes adultos.'
      : 'Requirement: Valid Government-issued photo ID is required for all adult attendees.',
  ];
  if (ctx.meeting_instructions) {
    descParts.push(
      (lang === 'es' ? 'Instrucciones: ' : 'Meeting Instructions: ') + ctx.meeting_instructions,
    );
  }
  if (ctx.coordinator_name || ctx.coordinator_phone) {
    descParts.push(
      (lang === 'es' ? 'Coordinador: ' : 'Coordinator: ') +
        [ctx.coordinator_name, ctx.coordinator_phone].filter(Boolean).join(' · '),
    );
  }
  if (ctx.invite_url) {
    descParts.push((lang === 'es' ? 'Pase del recorrido: ' : 'Tour Pass: ') + ctx.invite_url);
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Choice Properties//Tour Scheduling//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcs(ctx.tour_code)}@choiceproperties.local`,
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${escapeIcs(summary)}`,
    `LOCATION:${escapeIcs(ctx.property_address)}`,
    `DESCRIPTION:${escapeIcs(descParts.join('\n'))}`,
    `STATUS:${ctx.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT24H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcs(lang === 'es' ? 'Recordatorio de recorrido mañana — traiga identificación oficial.' : 'Tour reminder tomorrow — please bring valid photo ID.')}`,
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcs(lang === 'es' ? 'Su recorrido comienza en 1 hora.' : 'Your property tour starts in 1 hour.')}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}

export function buildGoogleCalendarUrl(ctx: TourEmailContext): string {
  const start = ctx.scheduled_at ? new Date(ctx.scheduled_at) : null;
  if (!start || Number.isNaN(start.getTime())) return '';
  const lang = normalizeLang(ctx.language);
  const durationMin = Math.max(10, Math.min(240, Number(ctx.duration_minutes) || 30));
  const end = new Date(start.getTime() + durationMin * 60_000);
  const title = lang === 'es'
    ? `Recorrido Choice Properties — ${ctx.property_address}`
    : `Choice Properties Tour — ${ctx.property_address}`;
  const details = [
    `${lang === 'es' ? 'Código' : 'Tour Code'}: ${ctx.tour_code}`,
    lang === 'es'
      ? 'Traiga una identificación oficial con fotografía vigente.'
      : 'Please bring a valid Government-issued photo ID.',
    ctx.meeting_instructions || '',
  ].filter(Boolean).join('\n');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${toIcsUtc(start)}/${toIcsUtc(end)}`,
    location: ctx.property_address,
    details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

// ── Shared HTML email shell ──────────────────────────────────────────────────
const BASE_CSS = `
  * { margin:0; padding:0; box-sizing:border-box; }
  body { margin:0; padding:0; background:#f4f5f7; font-family:Arial,Helvetica,sans-serif; color:#1a1a1a; -webkit-font-smoothing:antialiased; }
  .wrap { max-width:620px; margin:24px auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; overflow:hidden; }
  .hdr { padding:30px 36px 22px; background:#ffffff; border-bottom:4px solid #1a5276; }
  .brand { font-size:19px; font-weight:700; color:#0f172a; letter-spacing:0.2px; }
  .sub { font-size:12px; color:#64748b; margin:2px 0 14px; }
  .badge { display:inline-block; padding:5px 11px; border-radius:4px; font-size:11px; font-weight:700; letter-spacing:0.06em; text-transform:uppercase; margin-bottom:10px; }
  .title { font-size:22px; font-weight:700; color:#0f172a; line-height:1.3; margin-bottom:6px; }
  .ref { font-size:12px; color:#64748b; font-family:monospace; }
  .status-bar { padding:11px 36px; font-size:13px; font-weight:700; border-bottom:1px solid #e2e8f0; }
  .body { padding:30px 36px; }
  .greeting { font-size:16px; font-weight:700; color:#0f172a; margin-bottom:14px; }
  .lead { font-size:14px; color:#334155; line-height:1.7; margin-bottom:22px; }
  .box { border:1px solid #e2e8f0; border-radius:6px; padding:16px 18px; margin-bottom:20px; background:#f8fafc; }
  .box-vip { border:1.5px solid #6ee7b7; border-radius:6px; padding:18px 20px; margin-bottom:22px; background:#ecfdf5; }
  .callout { border-left:4px solid #1a5276; background:#f8fafc; padding:14px 16px; margin-bottom:20px; font-size:13px; color:#334155; line-height:1.65; }
  .callout-amber { border-left-color:#b45309; background:#fffbeb; color:#78350f; }
  .callout-red { border-left-color:#991b1b; background:#fef2f2; color:#7f1d1d; }
  .label { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.1em; color:#64748b; margin-bottom:10px; }
  table.kv { width:100%; border-collapse:collapse; }
  table.kv td { padding:8px 0; font-size:13.5px; border-bottom:1px solid #e2e8f0; vertical-align:top; }
  table.kv tr:last-child td { border-bottom:none; }
  table.kv td:first-child { width:38%; color:#475569; font-weight:700; padding-right:12px; }
  table.kv td:last-child { color:#0f172a; }
  .slot-pill { display:block; padding:10px 14px; margin-bottom:8px; border:1px solid #cbd5e1; border-radius:6px; background:#ffffff; font-size:13.5px; font-weight:700; color:#0f172a; }
  .timeline { width:100%; border-collapse:collapse; margin:14px 0 4px; }
  .timeline td { text-align:center; font-size:11px; font-weight:700; padding:6px 4px; }
  .cta-wrap { text-align:center; margin:26px 0 18px; }
  .cta { display:inline-block; padding:13px 30px; border-radius:5px; color:#ffffff !important; text-decoration:none; font-size:14px; font-weight:700; margin:4px 6px; }
  .cta-secondary { display:inline-block; padding:11px 22px; border-radius:5px; color:#0f172a !important; background:#ffffff; border:1px solid #cbd5e1; text-decoration:none; font-size:13px; font-weight:700; margin:4px 6px; }
  .footer { background:#f8fafc; border-top:1px solid #e2e8f0; padding:20px 36px; text-align:center; font-size:11.5px; color:#64748b; line-height:1.65; }
  .old-time { text-decoration:line-through; color:#64748b; font-size:13px; }
  @media only screen and (max-width:600px) {
    .hdr, .body, .footer { padding-left:20px; padding-right:20px; }
    .status-bar { padding-left:20px; padding-right:20px; }
  }
`;

function renderShell(
  ctx: TourEmailContext,
  opts: {
    pageTitle: string;
    heading: string;
    statusText: string;
    statusBg: string;
    statusColor: string;
    bodyHtml: string;
  },
): string {
  const lang = normalizeLang(ctx.language);
  const stage = normalizeStage(ctx.stage);
  const meta = STAGE_META[stage];
  const badgeText = lang === 'es' ? meta.badgeEs : meta.badgeEn;
  const refParts = [`${lang === 'es' ? 'Pase' : 'Tour'}: ${ctx.tour_code}`];
  if (ctx.app_id) refParts.push(`${lang === 'es' ? 'Ref' : 'App'}: ${ctx.app_id}`);

  const footerText = lang === 'es'
    ? 'Este es un mensaje transaccional seguro relacionado con su recorrido privado en Choice Properties. Para preguntas, responda directamente a este correo o comuníquese con su coordinador.'
    : 'This is a secure transactional notification regarding your private Choice Properties tour. Reply directly to this email or contact your coordinator with any questions.';

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(opts.pageTitle)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
<div class="wrap">
  <div class="hdr" style="border-bottom-color:${meta.accent}">
    <div class="brand">Choice Properties</div>
    <div class="sub">${lang === 'es' ? 'Operaciones Nacionales de Alquiler' : 'Nationwide Rental Operations'}</div>
    <div class="badge" style="background:${meta.accentSoft};color:${meta.accent};border:1px solid ${meta.border}">${escapeHtml(badgeText)}</div>
    <div class="title">${escapeHtml(opts.heading)}</div>
    <div class="ref">${escapeHtml(refParts.join(' · '))}</div>
  </div>
  <div class="status-bar" style="background:${opts.statusBg};color:${opts.statusColor}">${opts.statusText}</div>
  <div class="body">
    ${opts.bodyHtml}
    <div style="margin-top:26px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:13px;color:#475569">
      ${lang === 'es' ? 'Atentamente,' : 'Warm regards,'}<br>
      <strong style="color:#0f172a">Choice Properties</strong>
    </div>
  </div>
  <div class="footer">
    <strong style="color:#0f172a">Choice Properties</strong><br>
    ${footerText}
  </div>
</div>
</body>
</html>`;
}

function renderVipSummaryBlock(ctx: TourEmailContext): string {
  const stage = normalizeStage(ctx.stage);
  if (stage !== 'approved_holding_verified') return '';
  const lang = normalizeLang(ctx.language);
  const v = ctx.vip_summary || {};
  const isCompleted = ctx.status === 'completed';

  const step1Bg = '#065f46';
  const step2Bg = ctx.status === 'confirmed' || ctx.status === 'rescheduled' || isCompleted ? '#065f46' : '#0f766e';
  const step3Bg = isCompleted ? '#065f46' : '#cbd5e1';
  const step3Color = isCompleted ? '#ffffff' : '#475569';
  const step4Bg = '#cbd5e1';

  return `
  <div class="box-vip">
    <div class="label" style="color:#065f46">${lang === 'es' ? '★ Resumen de su Reserva Exclusiva' : '★ Exclusive Reservation Summary'}</div>
    <table class="kv">
      ${v.receipt_number ? `<tr><td>${lang === 'es' ? 'Recibo Oficial' : 'Official Receipt'}</td><td style="font-family:monospace;font-weight:700">${escapeHtml(v.receipt_number)}</td></tr>` : ''}
      ${v.reservation_amount != null ? `<tr><td>${lang === 'es' ? 'Pago de Reserva Verificado' : 'Verified Reservation Payment'}</td><td style="font-weight:700;color:#065f46">${formatMoney(v.reservation_amount)}</td></tr>` : ''}
      ${v.credit_amount != null ? `<tr><td>${lang === 'es' ? 'Crédito 100% a Mudanza' : '100% Move-In Credit'}</td><td style="font-weight:700;color:#065f46">-${formatMoney(v.credit_amount)}</td></tr>` : ''}
      ${v.remaining_balance != null ? `<tr><td>${lang === 'es' ? 'Saldo Restante Estimado' : 'Est. Remaining Move-In Balance'}</td><td><strong>${formatMoney(v.remaining_balance)}</strong></td></tr>` : ''}
      ${v.hold_expires_at ? `<tr><td>${lang === 'es' ? 'Propiedad Reservada Hasta' : 'Held Exclusively Until'}</td><td>${escapeHtml(formatShortDateTime(v.hold_expires_at, ctx.timezone || 'America/Chicago', lang))}</td></tr>` : ''}
    </table>
    <table class="timeline" role="presentation">
      <tr>
        <td style="background:${step1Bg};color:#fff;border-radius:4px 0 0 4px">${lang === 'es' ? '1. Pago Verificado' : '1. Payment Verified'}</td>
        <td style="background:${step2Bg};color:#fff">${lang === 'es' ? '2. Recorrido' : '2. Tour Scheduled'}</td>
        <td style="background:${step3Bg};color:${step3Color}">${lang === 'es' ? '3. Visitada' : '3. Walkthrough Done'}</td>
        <td style="background:${step4Bg};color:#475569;border-radius:0 4px 4px 0">${lang === 'es' ? '4. Contrato Listo' : '4. Lease Ready'}</td>
      </tr>
    </table>
  </div>`;
}

function renderAttendeesRow(ctx: TourEmailContext): string {
  const attendees = Array.isArray(ctx.attendees) ? ctx.attendees.filter((a) => a && a.name) : [];
  if (!attendees.length) return '';
  const lang = normalizeLang(ctx.language);
  const items = attendees
    .map((a) => escapeHtml(a.name) + (a.relationship ? ` (${escapeHtml(a.relationship)})` : ''))
    .join('<br>');
  return `<tr><td>${lang === 'es' ? 'Asistentes Confirmados' : 'Attendees'}</td><td>${items}</td></tr>`;
}

function renderCoordinatorRow(ctx: TourEmailContext): string {
  const parts = [ctx.coordinator_name, ctx.coordinator_phone].filter(Boolean);
  if (!parts.length) return '';
  const lang = normalizeLang(ctx.language);
  return `<tr><td>${lang === 'es' ? 'Coordinador' : 'Coordinator'}</td><td>${escapeHtml(parts.join(' · '))}</td></tr>`;
}

function renderIdPolicyCallout(lang: TourLanguage): string {
  return lang === 'es'
    ? `<div class="callout callout-amber"><strong>Requisito de Identificación:</strong> Todos los asistentes adultos deben presentar una <strong>identificación oficial con fotografía vigente</strong> al momento del registro.</div>`
    : `<div class="callout callout-amber"><strong>Photo ID Check-In Requirement:</strong> All adult attendees must present a <strong>valid Government-issued photo ID</strong> upon arrival.</div>`;
}

function renderCalendarButtons(ctx: TourEmailContext): string {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const gcal = safeUrl(buildGoogleCalendarUrl(ctx));
  const ics = safeUrl(ctx.ics_url);
  const pass = safeUrl(ctx.invite_url);
  const btns: string[] = [];
  if (ics) {
    btns.push(`<a href="${escapeHtml(ics)}" class="cta" style="background:${meta.accent}">${lang === 'es' ? 'Descargar Calendario (.ics)' : 'Add to Calendar (.ics)'}</a>`);
  }
  if (gcal) {
    btns.push(`<a href="${escapeHtml(gcal)}" class="cta-secondary">${lang === 'es' ? 'Google Calendar' : 'Google Calendar'}</a>`);
  }
  if (pass) {
    btns.push(`<a href="${escapeHtml(pass)}" class="cta-secondary">${lang === 'es' ? 'Ver Pase de Recorrido' : 'View Tour Pass'}</a>`);
  }
  return btns.length ? `<div class="cta-wrap">${btns.join('')}</div>` : '';
}

// ── 7 Applicant / Guest Email Templates + Admin Alert ────────────────────────

export function tourInviteEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const tz = ctx.timezone || 'America/Chicago';
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const inviteUrl = safeUrl(ctx.invite_url);
  const slots = Array.isArray(ctx.proposed_slots) ? ctx.proposed_slots : [];

  const slotsHtml = slots.length
    ? slots.map((s) => `<div class="slot-pill">&#128197; ${escapeHtml(s.label || formatTourDateTime(s.start_at, tz, lang))}</div>`).join('')
    : `<div class="slot-pill">${lang === 'es' ? 'Horarios disponibles al abrir su enlace privado.' : 'Available time slots shown inside your private link.'}</div>`;

  const expiresLine = ctx.invite_expires_at
    ? (lang === 'es'
        ? `Este enlace privado expira el <strong>${escapeHtml(formatShortDateTime(ctx.invite_expires_at, tz, lang))}</strong>.`
        : `This private link expires on <strong>${escapeHtml(formatShortDateTime(ctx.invite_expires_at, tz, lang))}</strong>.`)
    : '';

  const intro = lang === 'es' ? meta.inviteIntroEs(addr) : meta.inviteIntroEn(addr);
  const heading = lang === 'es' ? meta.inviteTitleEs : meta.inviteTitleEn;

  const subject = lang === 'es'
    ? (meta.isVip ? `★ Invitación VIP de Recorrido — ${ctx.property_address}` : `Invitación a Recorrido Privado — ${ctx.property_address}`)
    : (meta.isVip ? `★ Exclusive Reserved-Home Tour Invitation — ${ctx.property_address}` : `Private Property Tour Invitation — ${ctx.property_address}`);

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading,
    statusText: lang === 'es' ? '● Enlace Privado Listo — Seleccione su Horario' : '● Private Link Ready — Choose Your Preferred Time',
    statusBg: meta.accentSoft,
    statusColor: meta.accent,
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${intro}</p>
      ${renderVipSummaryBlock(ctx)}
      <div class="box">
        <div class="label">${lang === 'es' ? 'Horarios Disponibles' : 'Proposed Time Windows'}</div>
        ${slotsHtml}
        <table class="kv" style="margin-top:8px">
          <tr><td>${lang === 'es' ? 'Propiedad' : 'Property'}</td><td><strong>${addr}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Duración' : 'Duration'}</td><td>${Number(ctx.duration_minutes) || 30} ${lang === 'es' ? 'minutos' : 'minutes'}</td></tr>
          ${renderCoordinatorRow(ctx)}
        </table>
      </div>
      ${ctx.meeting_instructions ? `<div class="callout"><strong>${lang === 'es' ? 'Instrucciones de Llegada' : 'Arrival Instructions'}:</strong><br>${escapeHtml(ctx.meeting_instructions)}</div>` : ''}
      ${renderIdPolicyCallout(lang)}
      ${inviteUrl ? `<div class="cta-wrap"><a href="${escapeHtml(inviteUrl)}" class="cta" style="background:${meta.accent}">${lang === 'es' ? 'Seleccionar Horario y Confirmar' : 'Select Time &amp; Confirm Tour'}</a><div style="font-size:11.5px;color:#64748b;margin-top:10px">${expiresLine}</div></div>` : ''}
    `,
  });

  return { subject, html };
}

export function tourRequestReceivedEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const tz = ctx.timezone || 'America/Chicago';
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const when = escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, lang));

  const subject = lang === 'es'
    ? `Solicitud de Recorrido Recibida — ${ctx.property_address}`
    : `Tour Time Request Received — ${ctx.property_address}`;

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading: lang === 'es' ? 'Solicitud de Horario Recibida' : 'Tour Time Request Received',
    statusText: lang === 'es' ? '⧗ Pendiente de Confirmación Final' : '⧗ Pending Final Admin Confirmation',
    statusBg: '#fffbeb',
    statusColor: '#b45309',
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Recibimos su preferencia de horario para recorrer <strong>${addr}</strong>. Nuestro equipo revisará y enviará su confirmación oficial junto con la invitación de calendario en breve.`
        : `We received your requested tour time for <strong>${addr}</strong>. Our team will review and send your official confirmation pass and calendar invite shortly.`}</p>
      <div class="box">
        <div class="label">${lang === 'es' ? 'Resumen de su Solicitud' : 'Requested Tour Details'}</div>
        <table class="kv">
          <tr><td>${lang === 'es' ? 'Propiedad' : 'Property'}</td><td><strong>${addr}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Horario Solicitado' : 'Requested Time'}</td><td><strong>${when}</strong></td></tr>
          ${renderAttendeesRow(ctx)}
          ${ctx.guest_notes ? `<tr><td>${lang === 'es' ? 'Notas' : 'Your Notes'}</td><td>${escapeHtml(ctx.guest_notes)}</td></tr>` : ''}
        </table>
      </div>
      ${renderIdPolicyCallout(lang)}
    `,
  });

  return { subject, html };
}

export function tourAdminAlertEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const tz = ctx.timezone || 'America/Chicago';
  const when = escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, 'en'));
  const adminUrl = safeUrl(ctx.admin_url || `${ctx.site_url || 'https://choice-properties-site.pages.dev'}/admin/tours.html`);
  const auto = ctx.status === 'confirmed';

  const subject = auto
    ? `[Tour Auto-Confirmed] ${ctx.guest_name} — ${ctx.property_address}`
    : `[ACTION: Confirm Tour] ${ctx.guest_name} — ${ctx.property_address}`;

  const html = renderShell({ ...ctx, language: 'en' }, {
    pageTitle: subject,
    heading: auto ? 'Guest Auto-Confirmed Property Tour' : 'New Tour Time Request Awaiting Approval',
    statusText: auto ? '✓ Auto-Confirmed via Private Link' : '● Action Required — Review & Confirm in Admin Tours',
    statusBg: auto ? '#ecfdf5' : '#fffbeb',
    statusColor: auto ? '#065f46' : '#b45309',
    bodyHtml: `
      <p class="lead"><strong>${escapeHtml(ctx.guest_name)}</strong> submitted their private tour link for <strong>${escapeHtml(ctx.property_address)}</strong>.</p>
      <div class="box">
        <table class="kv">
          <tr><td>Stage</td><td><strong>${escapeHtml(meta.labelEn)}</strong></td></tr>
          <tr><td>Tour Code</td><td style="font-family:monospace">${escapeHtml(ctx.tour_code)}</td></tr>
          <tr><td>Guest</td><td>${escapeHtml(ctx.guest_name)}${ctx.guest_email ? ` · ${escapeHtml(ctx.guest_email)}` : ''}${ctx.guest_phone ? ` · ${escapeHtml(ctx.guest_phone)}` : ''}</td></tr>
          <tr><td>Selected Time</td><td><strong>${when}</strong></td></tr>
          <tr><td>Language</td><td>${ctx.language === 'es' ? 'Spanish (ES)' : 'English (EN)'}</td></tr>
          ${renderAttendeesRow({ ...ctx, language: 'en' })}
          ${ctx.guest_notes ? `<tr><td>Guest Notes</td><td>${escapeHtml(ctx.guest_notes)}</td></tr>` : ''}
        </table>
      </div>
      ${adminUrl ? `<div class="cta-wrap"><a href="${escapeHtml(adminUrl)}" class="cta" style="background:#0f172a">Open Admin Tours Console</a></div>` : ''}
    `,
  });

  return { subject, html };
}

export function tourConfirmedEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const tz = ctx.timezone || 'America/Chicago';
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const when = escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, lang));
  const heading = lang === 'es' ? meta.confirmTitleEs : meta.confirmTitleEn;

  const subject = lang === 'es'
    ? (meta.isVip ? `★ Pase VIP Confirmado — ${ctx.property_address}` : `Recorrido Confirmado — ${ctx.property_address}`)
    : (meta.isVip ? `★ VIP Tour Pass Confirmed — ${ctx.property_address}` : `Tour Confirmed — ${ctx.property_address}`);

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading,
    statusText: lang === 'es' ? '✓ Recorrido Confirmado — Guarde este Pase' : '✓ Confirmed — Save This Tour Pass',
    statusBg: meta.accentSoft,
    statusColor: meta.accent,
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Su recorrido privado para <strong>${addr}</strong> está <strong>confirmado</strong>. Aquí tiene todos los detalles de su cita y los enlaces para agregarla a su calendario.`
        : `Your private tour for <strong>${addr}</strong> is <strong>confirmed</strong>. Below are your check-in pass details and quick calendar links.`}</p>
      ${renderVipSummaryBlock(ctx)}
      <div class="box">
        <div class="label">${lang === 'es' ? 'Detalles del Pase de Recorrido' : 'Tour Check-In Pass'}</div>
        <table class="kv">
          <tr><td>${lang === 'es' ? 'Código de Pase' : 'Pass Code'}</td><td style="font-family:monospace;font-weight:700">${escapeHtml(ctx.tour_code)}</td></tr>
          <tr><td>${lang === 'es' ? 'Propiedad' : 'Property'}</td><td><strong>${addr}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Fecha y Hora' : 'Date &amp; Time'}</td><td><strong>${when}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Duración' : 'Duration'}</td><td>${Number(ctx.duration_minutes) || 30} ${lang === 'es' ? 'minutos' : 'minutes'}</td></tr>
          ${renderAttendeesRow(ctx)}
          ${renderCoordinatorRow(ctx)}
        </table>
      </div>
      ${ctx.meeting_instructions ? `<div class="callout"><strong>${lang === 'es' ? 'Instrucciones de Llegada' : 'Arrival &amp; Meeting Instructions'}:</strong><br>${escapeHtml(ctx.meeting_instructions)}</div>` : ''}
      ${renderIdPolicyCallout(lang)}
      ${renderCalendarButtons(ctx)}
      <div class="callout" style="margin-top:8px"><strong>${lang === 'es' ? 'Próximo Paso' : 'What Happens Next'}:</strong> ${escapeHtml(lang === 'es' ? meta.nextStepEs : meta.nextStepEn)}</div>
    `,
  });

  return { subject, html };
}

export function tourReminderEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const tz = ctx.timezone || 'America/Chicago';
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const when = escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, lang));

  const subject = lang === 'es'
    ? `Recordatorio de Recorrido — ${ctx.property_address}`
    : `Reminder: Upcoming Property Tour — ${ctx.property_address}`;

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading: lang === 'es' ? 'Recordatorio de su Recorrido Privado' : 'Reminder: Your Upcoming Property Tour',
    statusText: lang === 'es' ? '⏰ Su recorrido se acerca — nos vemos pronto' : '⏰ Coming Up Soon — See You There',
    statusBg: meta.accentSoft,
    statusColor: meta.accent,
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Este es un recordatorio amistoso de su recorrido privado programado en <strong>${addr}</strong>.`
        : `This is a friendly reminder about your scheduled private tour of <strong>${addr}</strong>.`}</p>
      <div class="box">
        <table class="kv">
          <tr><td>${lang === 'es' ? 'Fecha y Hora' : 'Date &amp; Time'}</td><td><strong>${when}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Código de Pase' : 'Pass Code'}</td><td style="font-family:monospace">${escapeHtml(ctx.tour_code)}</td></tr>
          ${renderAttendeesRow(ctx)}
          ${renderCoordinatorRow(ctx)}
        </table>
      </div>
      ${ctx.meeting_instructions ? `<div class="callout"><strong>${lang === 'es' ? 'Instrucciones de Llegada' : 'Meeting Instructions'}:</strong><br>${escapeHtml(ctx.meeting_instructions)}</div>` : ''}
      ${renderIdPolicyCallout(lang)}
      ${renderCalendarButtons(ctx)}
    `,
  });

  return { subject, html };
}

export function tourRescheduledEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const tz = ctx.timezone || 'America/Chicago';
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const prev = ctx.previous_scheduled_at ? escapeHtml(formatTourDateTime(ctx.previous_scheduled_at, tz, lang)) : '';
  const when = escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, lang));

  const subject = lang === 'es'
    ? `Recorrido Reprogramado — ${ctx.property_address}`
    : `Tour Rescheduled — ${ctx.property_address}`;

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading: lang === 'es' ? 'Actualización de Horario de Recorrido' : 'Your Property Tour Has Been Rescheduled',
    statusText: lang === 'es' ? '↻ Nuevo Horario Confirmado' : '↻ Updated Time Confirmed',
    statusBg: '#eff6ff',
    statusColor: '#1d4ed8',
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Su recorrido privado en <strong>${addr}</strong> se ha actualizado a un nuevo horario. Por favor actualice su calendario con el botón de abajo.`
        : `Your private tour at <strong>${addr}</strong> has been updated to a new time. Please update your calendar using the links below.`}</p>
      <div class="box">
        <table class="kv">
          ${prev ? `<tr><td>${lang === 'es' ? 'Horario Anterior' : 'Previous Time'}</td><td><span class="old-time">${prev}</span></td></tr>` : ''}
          <tr><td>${lang === 'es' ? 'Nuevo Horario' : 'New Date &amp; Time'}</td><td><strong style="color:#1d4ed8">${when}</strong></td></tr>
          <tr><td>${lang === 'es' ? 'Propiedad' : 'Property'}</td><td>${addr}</td></tr>
          ${renderCoordinatorRow(ctx)}
        </table>
      </div>
      ${ctx.meeting_instructions ? `<div class="callout"><strong>${lang === 'es' ? 'Instrucciones' : 'Meeting Instructions'}:</strong><br>${escapeHtml(ctx.meeting_instructions)}</div>` : ''}
      ${renderIdPolicyCallout(lang)}
      ${renderCalendarButtons(ctx)}
    `,
  });

  return { subject, html };
}

export function tourCancelledEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const tz = ctx.timezone || 'America/Chicago';

  const subject = lang === 'es'
    ? `Recorrido Cancelado — ${ctx.property_address}`
    : `Property Tour Cancelled — ${ctx.property_address}`;

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading: lang === 'es' ? 'Recorrido Cancelado' : 'Property Tour Cancelled',
    statusText: lang === 'es' ? '✕ Cita Cancelada' : '✕ Appointment Cancelled',
    statusBg: '#fef2f2',
    statusColor: '#991b1b',
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Le confirmamos que su recorrido programado para <strong>${addr}</strong> ha sido cancelado.`
        : `This confirms that your scheduled tour for <strong>${addr}</strong> has been cancelled.`}</p>
      <div class="box">
        <table class="kv">
          <tr><td>${lang === 'es' ? 'Código de Pase' : 'Tour Code'}</td><td style="font-family:monospace">${escapeHtml(ctx.tour_code)}</td></tr>
          ${ctx.scheduled_at ? `<tr><td>${lang === 'es' ? 'Fecha Original' : 'Original Time'}</td><td>${escapeHtml(formatTourDateTime(ctx.scheduled_at, tz, lang))}</td></tr>` : ''}
          ${ctx.cancel_reason ? `<tr><td>${lang === 'es' ? 'Motivo' : 'Reason'}</td><td>${escapeHtml(ctx.cancel_reason)}</td></tr>` : ''}
        </table>
      </div>
      <div class="callout">${lang === 'es'
        ? '¿Necesita reprogramar? Responda a este correo o envíe un mensaje a su coordinador y con gusto le enviaremos nuevos horarios.'
        : 'Need to reschedule? Simply reply to this email or contact your coordinator and we will be happy to share new times.'}</div>
    `,
  });

  return { subject, html };
}

export function tourCompletedEmail(ctx: TourEmailContext): { subject: string; html: string } {
  const lang = normalizeLang(ctx.language);
  const meta = STAGE_META[normalizeStage(ctx.stage)];
  const name = escapeHtml(firstNameOf(ctx.guest_name));
  const addr = escapeHtml(ctx.property_address);
  const portalUrl = safeUrl(ctx.portal_url);

  const subject = lang === 'es'
    ? `Gracias por Visitar — ${ctx.property_address}`
    : `Thank You for Touring — ${ctx.property_address}`;

  const html = renderShell(ctx, {
    pageTitle: subject,
    heading: lang === 'es' ? 'Gracias por su Visita' : 'Thank You for Touring With Us',
    statusText: lang === 'es' ? '✓ Recorrido Completado' : '✓ Tour Completed',
    statusBg: meta.accentSoft,
    statusColor: meta.accent,
    bodyHtml: `
      <p class="greeting">${lang === 'es' ? `Hola ${name},` : `Hello ${name},`}</p>
      <p class="lead">${lang === 'es'
        ? `Fue un placer mostrarle <strong>${addr}</strong>. A continuación le compartimos su siguiente paso recomendado.`
        : `Thank you for taking the time to tour <strong>${addr}</strong> with Choice Properties. Here is your recommended next step.`}</p>
      ${renderVipSummaryBlock(ctx)}
      <div class="callout"><strong>${lang === 'es' ? 'Siguiente Paso' : 'Next Step'}:</strong><br>${escapeHtml(lang === 'es' ? meta.nextStepEs : meta.nextStepEn)}</div>
      ${ctx.completion_notes ? `<div class="box"><div class="label">${lang === 'es' ? 'Notas del Coordinador' : 'Coordinator Follow-Up Note'}</div><p style="font-size:13.5px;color:#334155;line-height:1.65">${escapeHtml(ctx.completion_notes)}</p></div>` : ''}
      ${portalUrl ? `<div class="cta-wrap"><a href="${escapeHtml(portalUrl)}" class="cta" style="background:${meta.accent}">${lang === 'es' ? 'Abrir Mi Portal' : 'Open My Portal'}</a></div>` : ''}
    `,
  });

  return { subject, html };
}

// ── Stage-aware bilingual SMS templates (unlocked for every stage) ───────────
export function buildTourSmsTemplates(ctx: TourEmailContext): { en: string; es: string } {
  const first = firstNameOf(ctx.guest_name);
  const addr = ctx.property_address || 'the property';
  const when = ctx.scheduled_at
    ? formatShortDateTime(ctx.scheduled_at, ctx.timezone || 'America/Chicago', 'en')
    : '';
  const whenEs = ctx.scheduled_at
    ? formatShortDateTime(ctx.scheduled_at, ctx.timezone || 'America/Chicago', 'es')
    : '';
  const link = ctx.invite_url || '';

  if (ctx.status === 'invite_sent' && link) {
    if (ctx.stage === 'approved_holding_verified') {
      return {
        en: `Hi ${first}! Your reservation for ${addr} is verified and the home is exclusively held for you. Choose your private VIP tour time here (expires soon): ${link}`,
        es: `¡Hola ${first}! Su reserva para ${addr} está verificada y la vivienda está apartada exclusivamente para usted. Elija su horario VIP aquí: ${link}`,
      };
    }
    return {
      en: `Hi ${first}, Choice Properties invited you to schedule a private tour of ${addr}. Pick your preferred time here (photo ID required at tour): ${link}`,
      es: `Hola ${first}, Choice Properties le invita a programar un recorrido privado en ${addr}. Elija su horario aquí (se requiere identificación oficial): ${link}`,
    };
  }

  if (ctx.status === 'confirmed' || ctx.status === 'rescheduled') {
    if (ctx.stage === 'approved_holding_verified') {
      return {
        en: `Hi ${first}, your VIP reserved-home tour for ${addr} is confirmed for ${when}. Pass: ${ctx.tour_code}. Please bring valid photo ID.${link ? ` Details: ${link}` : ''}`,
        es: `Hola ${first}, su recorrido VIP para ${addr} está confirmado para el ${whenEs}. Pase: ${ctx.tour_code}. Traiga identificación oficial vigente.${link ? ` Detalles: ${link}` : ''}`,
      };
    }
    return {
      en: `Hi ${first}, your private tour for ${addr} is confirmed for ${when} (Pass ${ctx.tour_code}). Please bring valid photo ID for all adults.${link ? ` Details: ${link}` : ''}`,
      es: `Hola ${first}, su recorrido privado para ${addr} está confirmado para el ${whenEs} (Pase ${ctx.tour_code}). Traiga identificación oficial vigente.${link ? ` Detalles: ${link}` : ''}`,
    };
  }

  return {
    en: `Hi ${first}, this is Choice Properties regarding your private tour for ${addr}. Please reply with your availability so we can coordinate a walkthrough.`,
    es: `Hola ${first}, le escribe Choice Properties respecto a su recorrido privado para ${addr}. Por favor responda con su disponibilidad para coordinar la visita.`,
  };
}
