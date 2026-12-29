// ============================================================
// Choice Properties — _shared/plain-summary.ts
//
// Phase 12 — Plain-language "at-a-glance" cover page for leases.
// Styled in the executive Navy / Gold / Emerald letterhead palette.
//
// buildPlainLanguageSummaryBytes(app, locale)
//   Produces a single-page PDF with a human-readable summary of
//   the key lease terms, formatted for a non-legal reader.
//   Returns raw Uint8Array bytes for that one page.
//
// prependSummaryPage(mainPdfBytes, app, locale?)
//   Creates the summary page and copies it in as page 1 of the
//   supplied PDF. Uses pdf-lib copy-pages so all existing content
//   (body + cert) shifts to pages 2-N.
// ============================================================

import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import { resolveLocale, type Locale } from './i18n.ts';

// ----- helpers ----------------------------------------------------------

const WINANSI_SPECIALS = new Set([
  0x20AC, // €
  0x201A, // ‚
  0x0192, // ƒ
  0x201E, // „
  0x2026, // …
  0x2020, // †
  0x2021, // ‡
  0x02C6, // ˆ
  0x2030, // ‰
  0x0160, // Š
  0x2039, // ‹
  0x0152, // Œ
  0x017D, // Ž
  0x2018, // ‘
  0x2019, // ’
  0x201C, // “
  0x201D, // ”
  0x2022, // •
  0x2013, // –
  0x2014, // —
  0x02DC, // ˜
  0x2122, // ™
  0x0161, // š
  0x203A, // ›
  0x0153, // œ
  0x017E, // ž
  0x0178, // Ÿ
]);

function winAnsiSafe(text: unknown): string {
  if (text == null) return '';
  let out = String(text)
    .replace(/[\u2500-\u257F]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/[\u2713\u2714]/g, '[OK]')
    .replace(/\u00A0/g, ' ');
  let clean = '';
  for (const ch of out) {
    const code = ch.charCodeAt(0);
    if ((code >= 0x20 && code <= 0x7E) || (code >= 0xA0 && code <= 0xFF) || WINANSI_SPECIALS.has(code)) {
      clean += ch;
    } else if (code === 0x09 || code === 0x0A || code === 0x0D) {
      clean += ch;
    } else {
      clean += '?';
    }
  }
  return clean;
}

function fmt(v: unknown): string {
  if (v == null || v === '') return '—';
  return winAnsiSafe(v);
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function numOrZero(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function fmtMoney(v: unknown): string {
  const n = Number(v);
  if (v == null || v === '' || isNaN(n)) return '—';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDate(d: unknown): string {
  if (!d) return '—';
  try {
    return new Date(d as string).toLocaleDateString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
  } catch {
    return winAnsiSafe(d);
  }
}

function ordinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
}

function computeMoveInSummary(app: Record<string, unknown>): {
  grossMoveIn: number | null;
  creditAmount: number;
  netBalance: number | null;
} {
  const parts = [
    numOrZero(app.prorated_first_month) ?? numOrZero(app.first_month_rent) ?? numOrNull(app.monthly_rent),
    numOrNull(app.last_month_rent),
    numOrZero(app.security_deposit),
    numOrNull(app.admin_fee),
    numOrNull(app.key_deposit),
    numOrNull(app.parking_fee),
    numOrNull(app.cleaning_fee),
  ].filter((x): x is number => x != null);

  let grossMoveIn: number | null = parts.length > 0
    ? parts.reduce((acc, n) => acc + n, 0)
    : numOrZero(app.move_in_costs);

  const creditAmount = app.holding_fee_paid === true
    ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0) || 0)
    : 0;

  const netBalance = grossMoveIn != null
    ? Math.max(0, Math.round((grossMoveIn - creditAmount) * 100) / 100)
    : null;

  return { grossMoveIn, creditAmount, netBalance };
}

// ----- i18n (self-contained so the PDF can render without the full i18n module) ---

const SUMMARY_STRINGS: Record<Locale, Record<string, string>> = {
  en: {
    title:          'Lease at a Glance',
    subtitle:       'Executive Plain-Language Summary — not a substitute for the full lease agreement',
    ref_prefix:     'Ref',
    monthly_rent:   'Monthly Rent',
    due_note:       'Due on the {day} of each month',
    deposit:        'Security Deposit',
    refundable:     'Refundable per state law',
    credit_applied: 'Reservation Credit Applied',
    est_net_movein: 'Est. Remaining Move-In Balance',
    est_gross:      'Est. Total Due at Move-In',
    property:       'Property Address',
    lease_term:     'Lease Term',
    term_arrow:     'to',
    tenant:         'Resident(s) & Signers',
    key_reminders:  'IMPORTANT LEASE HIGHLIGHTS',
    notice_label:   'Notice to Vacate',
    notice_body:    "Written notice is required to end the tenancy. Review the full agreement for the exact number of days required under your state's law.",
    late_label:     'Late Fees & Grace Period',
    late_body:      'A late fee may apply if rent is not received by the date specified in the lease. Check the full agreement for the exact grace period and fee schedule.',
    care_label:     'Occupancy & Property Care',
    care_body:      'Only approved residents may occupy the home. Keep the premises clean, maintain basic household upkeep, and obtain written consent before making alterations.',
    footer:         'This summary is provided as a plain-language convenience. The full residential lease agreement on the following pages is the legally binding contract. Contact Choice Properties before signing if you have questions.',
    brand:          'Choice Properties · Residential Leasing',
    page_label:     'Page 1 — Summary',
  },
  es: {
    title:          'Resumen de Su Contrato',
    subtitle:       'Resumen ejecutivo en lenguaje sencillo — no sustituye al contrato completo',
    ref_prefix:     'Ref',
    monthly_rent:   'Renta Mensual',
    due_note:       'Vence el día {day} de cada mes',
    deposit:        'Depósito de Seguridad',
    refundable:     'Reembolsable según ley estatal',
    credit_applied: 'Crédito de Reserva Aplicado',
    est_net_movein: 'Saldo Restante Est. de Mudanza',
    est_gross:      'Total Est. al Mudarse',
    property:       'Dirección de la Propiedad',
    lease_term:     'Período de Arrendamiento',
    term_arrow:     'hasta',
    tenant:         'Inquilino(s) y Firmantes',
    key_reminders:  'ASPECTOS CLAVE DEL CONTRATO',
    notice_label:   'Aviso de Desocupación',
    notice_body:    'Se requiere aviso por escrito para terminar el arrendamiento. Consulte el contrato completo para el número exacto de días requeridos por la ley de su estado.',
    late_label:     'Cargos por Mora',
    late_body:      'Puede aplicarse un cargo por mora si la renta no se recibe en la fecha especificada en el contrato. Consulte el contrato completo para el período de gracia y el monto.',
    care_label:     'Ocupación y Cuidado',
    care_body:      'Solo los residentes aprobados pueden habitar la propiedad. Mantenga el inmueble limpio y solicite autorización escrita antes de realizar modificaciones.',
    footer:         'Este resumen se proporciona como conveniencia. El contrato de arrendamiento completo en las páginas siguientes es el documento legalmente vinculante. Si tiene preguntas, contáctenos antes de firmar.',
    brand:          'Choice Properties · Arrendamiento Residencial',
    page_label:     'Página 1 — Resumen',
  },
};

function s(locale: Locale, key: string): string {
  return winAnsiSafe(SUMMARY_STRINGS[locale]?.[key] ?? SUMMARY_STRINGS.en[key] ?? key);
}

// ----- PDF palette (Choice Properties Executive Navy / Gold / Emerald) ---

const NAVY       = rgb(0.059, 0.169, 0.275); // #0f2b46
const MID_NAVY   = rgb(0.098, 0.231, 0.361); // #193b5c
const GOLD       = rgb(0.722, 0.573, 0.290); // #b8924a
const GOLD_LIGHT = rgb(0.937, 0.875, 0.745); // #efdfbe
const EMERALD    = rgb(0.051, 0.431, 0.306); // #0d6e4e
const EMERALD_BG = rgb(0.929, 0.980, 0.957); // #edfaf4
const EMERALD_BD = rgb(0.655, 0.902, 0.796);
const INK        = rgb(0.082, 0.118, 0.169); // #151e2b
const MUTED      = rgb(0.392, 0.455, 0.545); // #64748b
const WHITE      = rgb(1, 1, 1);
const PANEL      = rgb(0.973, 0.980, 0.992); // #f8fafc
const GOLD_BG    = rgb(0.992, 0.976, 0.941); // #fdf9f0
const BORDER     = rgb(0.847, 0.878, 0.918); // #d8e0ea

function wrapLines(
  text: string,
  font: import('npm:pdf-lib@1.17.1').PDFFont,
  size: number,
  maxW: number,
): string[] {
  const safe = winAnsiSafe(text);
  const words = safe.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(test, size) > maxW && line) {
      out.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) out.push(line);
  return out;
}

/**
 * Build a single-page plain-language summary PDF for the given app.
 */
export async function buildPlainLanguageSummaryBytes(
  app: Record<string, unknown>,
  locale: Locale = 'en',
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const [bold, regular, italic] = await Promise.all([
    doc.embedFont(StandardFonts.HelveticaBold),
    doc.embedFont(StandardFonts.Helvetica),
    doc.embedFont(StandardFonts.HelveticaOblique),
  ]);

  const W = 612, H = 792;
  const page = doc.addPage([W, H]);
  const L = 44, R = W - 44, TW = R - L;

  // ---- Executive Header Banner ------------------------------------------
  const BANNER_H = 74;
  page.drawRectangle({ x: 0, y: H - BANNER_H, width: W, height: BANNER_H, color: NAVY });
  page.drawRectangle({ x: 0, y: H - BANNER_H - 3, width: W, height: 3, color: GOLD });

  // Navy/Gold CP Monogram Pill
  page.drawRectangle({
    x: L, y: H - 54, width: 34, height: 34,
    color: MID_NAVY, borderColor: GOLD, borderWidth: 1.2,
  });
  page.drawText('CP', { x: L + 6.5, y: H - 43, size: 14, font: bold, color: GOLD_LIGHT });

  // Title + Subtitle
  page.drawText(s(locale, 'title'), {
    x: L + 46, y: H - 35, size: 16, font: bold, color: WHITE,
  });
  page.drawText(s(locale, 'subtitle'), {
    x: L + 46, y: H - 51, size: 7.8, font: regular, color: rgb(0.81, 0.86, 0.92),
  });

  // Right-aligned Application Ref badge
  const appId = winAnsiSafe(app.app_id || '');
  if (appId) {
    const refText = `${s(locale, 'ref_prefix')}: ${appId}`;
    const refW = bold.widthOfTextAtSize(refText, 7.5) + 16;
    page.drawRectangle({
      x: R - refW, y: H - 45, width: refW, height: 18,
      color: MID_NAVY, borderColor: GOLD, borderWidth: 0.6,
    });
    page.drawText(refText, { x: R - refW + 8, y: H - 39, size: 7.5, font: bold, color: GOLD_LIGHT });
  }

  let y = H - 96;

  // ---- Financial Highlight Row (2 columns) -------------------------------
  const colGap = 12;
  const leftW = (TW - colGap) * 0.48;
  const rightW = TW - colGap - leftW;
  const finBoxH = 82;

  // Left card: Monthly Rent Hero
  page.drawRectangle({
    x: L, y: y - finBoxH, width: leftW, height: finBoxH,
    color: PANEL, borderColor: BORDER, borderWidth: 0.75,
  });
  page.drawRectangle({ x: L, y: y - finBoxH, width: 3.5, height: finBoxH, color: NAVY });
  page.drawText(s(locale, 'monthly_rent').toUpperCase(), {
    x: L + 14, y: y - 16, size: 6.8, font: bold, color: MUTED,
  });
  page.drawText(fmtMoney(app.monthly_rent), {
    x: L + 14, y: y - 46, size: 25, font: bold, color: NAVY,
  });
  const dueDayNum = Number(app.rent_due_day_of_month) || 1;
  const dueCaption = s(locale, 'due_note').replace('{day}', ordinalDay(dueDayNum));
  page.drawText(winAnsiSafe(dueCaption), {
    x: L + 14, y: y - 66, size: 7.5, font: regular, color: MUTED,
  });

  // Right card: Security Deposit + Reservation Credit / Est. Move-In
  const finX = L + leftW + colGap;
  page.drawRectangle({
    x: finX, y: y - finBoxH, width: rightW, height: finBoxH,
    color: PANEL, borderColor: BORDER, borderWidth: 0.75,
  });
  page.drawRectangle({ x: finX, y: y - finBoxH, width: 3.5, height: finBoxH, color: GOLD });

  page.drawText(s(locale, 'deposit').toUpperCase(), {
    x: finX + 14, y: y - 16, size: 6.8, font: bold, color: MUTED,
  });
  page.drawText(fmtMoney(app.security_deposit), {
    x: finX + 14, y: y - 35, size: 15, font: bold, color: INK,
  });

  const { grossMoveIn, creditAmount, netBalance } = computeMoveInSummary(app);
  if (creditAmount > 0) {
    // Emerald Holding Credit strip + Net balance
    page.drawRectangle({
      x: finX + 12, y: y - 60, width: rightW - 22, height: 17,
      color: EMERALD_BG, borderColor: EMERALD_BD, borderWidth: 0.5,
    });
    page.drawText(`${s(locale, 'credit_applied')}: -${fmtMoney(creditAmount)}`, {
      x: finX + 17, y: y - 54.5, size: 7.2, font: bold, color: EMERALD,
    });
    if (netBalance != null) {
      page.drawText(`${s(locale, 'est_net_movein')}: ${fmtMoney(netBalance)}`, {
        x: finX + 14, y: y - 73, size: 7.6, font: bold, color: NAVY,
      });
    }
  } else if (grossMoveIn != null) {
    page.drawLine({
      start: { x: finX + 14, y: y - 46 }, end: { x: finX + rightW - 14, y: y - 46 },
      thickness: 0.5, color: BORDER,
    });
    page.drawText(s(locale, 'est_gross').toUpperCase(), {
      x: finX + 14, y: y - 58, size: 6.5, font: bold, color: MUTED,
    });
    page.drawText(fmtMoney(grossMoveIn), {
      x: finX + 14, y: y - 73, size: 10.5, font: bold, color: NAVY,
    });
  } else {
    page.drawText(s(locale, 'refundable'), {
      x: finX + 14, y: y - 54, size: 7.8, font: italic, color: MUTED,
    });
  }

  y -= finBoxH + 14;

  // ---- Key-Term Grid Cards ------------------------------------------------
  function drawFieldCard(label: string, value: string, fx: number, fy: number, fw: number, fh = 48) {
    page.drawRectangle({
      x: fx, y: fy - fh, width: fw, height: fh,
      color: WHITE, borderColor: BORDER, borderWidth: 0.75,
    });
    page.drawText(winAnsiSafe(label).toUpperCase(), {
      x: fx + 12, y: fy - 13, size: 6.5, font: bold, color: MUTED,
    });
    const lines = wrapLines(value, bold, 9.5, fw - 24).slice(0, 2);
    let ly = fy - 28;
    for (const ln of lines) {
      page.drawText(ln, { x: fx + 12, y: ly, size: 9.5, font: bold, color: INK });
      ly -= 12;
    }
  }

  // Build full signers list (primary + co-applicants if present)
  const primaryName = `${fmt(app.first_name)} ${fmt(app.last_name)}`.replace(/—/g, '').trim() || '—';
  const coList = Array.isArray(app._co_applicants)
    ? (app._co_applicants as Array<Record<string, unknown>>)
        .map(c => `${c.first_name || ''} ${c.last_name || ''}`.trim())
        .filter(Boolean)
    : [];
  const allResidents = coList.length > 0 ? [primaryName, ...coList].join(', ') : primaryName;

  drawFieldCard(s(locale, 'property'), fmt(app.property_address), L, y, TW, 48);
  y -= 58;

  const halfW = (TW - 12) / 2;
  drawFieldCard(s(locale, 'tenant'), allResidents, L, y, halfW, 50);
  const termVal = `${fmtDate(app.lease_start_date)} ${s(locale, 'term_arrow')} ${fmtDate(app.lease_end_date)}`;
  drawFieldCard(s(locale, 'lease_term'), termVal, L + halfW + 12, y, halfW, 50);
  y -= 66;

  // ---- Divider & Important Lease Highlights -------------------------------
  page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 1, color: GOLD });
  y -= 18;

  page.drawText(s(locale, 'key_reminders'), {
    x: L, y, size: 7.5, font: bold, color: NAVY,
  });
  y -= 16;

  function drawHighlight(num: string, label: string, body: string, ny: number): number {
    const bodyLines = wrapLines(body, regular, 8.2, TW - 44);
    const boxH = 26 + bodyLines.length * 11.5;

    page.drawRectangle({
      x: L, y: ny - boxH, width: TW, height: boxH,
      color: GOLD_BG, borderColor: BORDER, borderWidth: 0.6,
    });
    page.drawCircle({ x: L + 18, y: ny - 16, size: 8.5, color: NAVY });
    page.drawText(num, { x: L + 15.5, y: ny - 19.5, size: 8, font: bold, color: GOLD_LIGHT });

    page.drawText(winAnsiSafe(label), {
      x: L + 34, y: ny - 18, size: 9.2, font: bold, color: NAVY,
    });
    let ly = ny - 32;
    for (const ln of bodyLines) {
      page.drawText(ln, { x: L + 34, y: ly, size: 8.2, font: regular, color: INK });
      ly -= 11.5;
    }
    return ny - boxH - 10;
  }

  y = drawHighlight('1', s(locale, 'notice_label'), s(locale, 'notice_body'), y);
  y = drawHighlight('2', s(locale, 'late_label'),   s(locale, 'late_body'), y);
  y = drawHighlight('3', s(locale, 'care_label'),   s(locale, 'care_body'), y);

  // ---- Executive Footer ---------------------------------------------------
  const FOOTER_Y = 34;
  page.drawLine({ start: { x: L, y: FOOTER_Y + 34 }, end: { x: R, y: FOOTER_Y + 34 }, thickness: 0.6, color: BORDER });
  const footerLines = wrapLines(s(locale, 'footer'), italic, 7, TW);
  let fy = FOOTER_Y + 22;
  for (const fl of footerLines) {
    page.drawText(fl, { x: L, y: fy, size: 7, font: italic, color: MUTED });
    fy -= 9.5;
  }
  page.drawText(s(locale, 'brand'), { x: L, y: FOOTER_Y - 12, size: 7, font: bold, color: NAVY });
  const pgLbl = s(locale, 'page_label');
  page.drawText(pgLbl, { x: R - regular.widthOfTextAtSize(pgLbl, 7), y: FOOTER_Y - 12, size: 7, font: regular, color: MUTED });

  return doc.save();
}

/**
 * Prepend a plain-language summary page to an existing lease PDF.
 * The returned bytes represent a PDF where:
 *   page 1    = plain-language summary
 *   pages 2-N = original PDF pages (body + optional cert)
 */
export async function prependSummaryPage(
  mainPdfBytes: Uint8Array,
  app: Record<string, unknown>,
  locale?: Locale,
): Promise<Uint8Array> {
  const resolvedLocale = resolveLocale(
    locale ?? ((app.negotiation_language ?? app.preferred_language) as string | undefined),
  );

  const [summaryBytes, mainDoc] = await Promise.all([
    buildPlainLanguageSummaryBytes(app, resolvedLocale),
    PDFDocument.load(mainPdfBytes),
  ]);

  const summaryDoc = await PDFDocument.load(summaryBytes);
  const merged     = await PDFDocument.create();

  // Copy summary page first
  const [summaryPage] = await merged.copyPages(summaryDoc, [0]);
  merged.addPage(summaryPage);

  // Copy all main pages
  const mainPageIndices = mainDoc.getPageIndices();
  const copiedPages = await merged.copyPages(mainDoc, mainPageIndices);
  for (const p of copiedPages) merged.addPage(p);

  return merged.save();
}
