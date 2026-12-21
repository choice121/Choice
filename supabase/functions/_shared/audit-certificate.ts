// supabase/functions/_shared/audit-certificate.ts
//
// Phase 06 -- Certificate of Completion (Audit Page)
//
// Generates and appends a structured Certificate of Completion page to any
// freshly built lease PDF in the Choice Properties executive Navy/Gold/Emerald palette.
//
// What's on the cert page:
//   * Document metadata (app_id, state_code, template_version, pdf_version,
//     body_sha256, generated_at, edge_function_tag)
//   * Signers table (name, role, email, IP, signed_at)
//   * E-SIGN consent rows (role, disclosure version, consented_at, IP)
//   * QR code linking to the public verify-lease.html?t=<token> page
//   * Footer disclaimer

import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import { generateQR } from './qr-code.ts';

export type SignerRole = 'tenant' | 'co_applicant' | 'guarantor' | 'co_signer' | 'management' | 'amendment';

export interface CertSigner {
  role:        SignerRole;
  name:        string;
  email?:      string | null;
  ip?:         string | null;
  user_agent?: string | null;
  signed_at?:  string | null;
  has_image?:  boolean;
}

export interface CertEsignConsent {
  role:               SignerRole;
  disclosure_version: string;
  consented_at:       string | null;
  ip:                 string | null;
}

export interface CertOptions {
  app_id:             string;
  state_code:         string | null;
  template_version:   number | null;
  pdf_version:        number;
  body_sha256:        string;
  generated_at:       string;
  edge_function_tag:  string;
  signers:            CertSigner[];
  esign_consents:     CertEsignConsent[];
  verify_url:         string;
  amendment_id?:      string | null;
}

const MARGIN = 40;
const PAGE_W = 612;
const PAGE_H = 792;
const CONTENT_W = PAGE_W - MARGIN * 2;

// Executive Choice Properties palette
const NAVY       = rgb(0.059, 0.169, 0.275); // #0f2b46
const MID_NAVY   = rgb(0.098, 0.231, 0.361); // #193b5c
const GOLD       = rgb(0.722, 0.573, 0.290); // #b8924a
const GOLD_LIGHT = rgb(0.937, 0.875, 0.745); // #efdfbe
const EMERALD    = rgb(0.051, 0.431, 0.306); // #0d6e4e
const EMERALD_BG = rgb(0.929, 0.980, 0.957);
const EMERALD_BD = rgb(0.655, 0.902, 0.796);
const INK        = rgb(0.082, 0.118, 0.169);
const MUTED      = rgb(0.392, 0.455, 0.545);
const WHITE      = rgb(1, 1, 1);
const PANEL      = rgb(0.973, 0.980, 0.992);
const HASH_BG    = rgb(0.051, 0.110, 0.184); // deep slate/navy
const HASH_FG    = rgb(0.655, 0.953, 0.816); // soft mint readability
const BORDER     = rgb(0.847, 0.878, 0.918);

function asciiSanitize(s: string | null | undefined): string {
  if (s == null) return '';
  return String(s)
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/[\u2713\u2714]/g, '[OK]')
    .replace(/[\u00A0]/g, ' ')
    .replace(/[\u2022]/g, '*')
    .replace(/[^\x00-\x7E]/g, '?');
}

function fmt(ts: string | null | undefined): string {
  if (!ts) return '-';
  try {
    const d = new Date(ts);
    return d.toLocaleString('en-US', {
      year: 'numeric', month: 'short', day: '2-digit',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    });
  } catch { return ts; }
}

function maskEmail(e: string | null | undefined): string {
  if (!e) return '-';
  const at = e.indexOf('@');
  if (at < 1) return '*';
  return e.slice(0, Math.min(2, at)) + '...@' + e.slice(at + 1);
}

function maskIp(ip: string | null | undefined): string {
  if (!ip) return '-';
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.x`;
  return ip;
}

function ellipsize(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '~';
}

function roleLabel(r: SignerRole): string {
  if (r === 'tenant')        return 'Tenant';
  if (r === 'co_applicant')  return 'Co-Applicant';
  if (r === 'guarantor')     return 'Guarantor';
  if (r === 'co_signer')     return 'Co-Signer';
  if (r === 'management')    return 'Management';
  return 'Amendment Signer';
}

/**
 * Append the certificate page(s) to a freshly built lease PDF.
 */
export async function appendCertificateOfCompletion(
  bodyBytes: Uint8Array,
  opts: CertOptions,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(bodyBytes, { ignoreEncryption: true });
  const fontN = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontB = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontM = await pdfDoc.embedFont(StandardFonts.Courier);

  let page = pdfDoc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - 96;

  function drawBannerOn(targetPage: import('npm:pdf-lib@1.17.1').PDFPage, continuation = false) {
    const BH = 64;
    targetPage.drawRectangle({ x: 0, y: PAGE_H - BH, width: PAGE_W, height: BH, color: NAVY });
    targetPage.drawRectangle({ x: 0, y: PAGE_H - BH - 3, width: PAGE_W, height: 3, color: GOLD });

    targetPage.drawText(
      continuation ? 'CERTIFICATE OF COMPLETION (CONTINUED)' : 'CERTIFICATE OF COMPLETION',
      { x: MARGIN, y: PAGE_H - 30, size: 14.5, font: fontB, color: WHITE },
    );
    targetPage.drawText('Choice Properties  |  Electronic Lease Audit & Cryptographic Integrity Record', {
      x: MARGIN, y: PAGE_H - 46, size: 7.8, font: fontN, color: GOLD_LIGHT,
    });

    const pillTxt = 'TAMPER-EVIDENT RECORD';
    const pw = fontB.widthOfTextAtSize(pillTxt, 6.8) + 14;
    targetPage.drawRectangle({
      x: PAGE_W - MARGIN - pw, y: PAGE_H - 40, width: pw, height: 17,
      color: EMERALD, borderColor: EMERALD_BD, borderWidth: 0.6,
    });
    targetPage.drawText(pillTxt, {
      x: PAGE_W - MARGIN - pw + 7, y: PAGE_H - 34, size: 6.8, font: fontB, color: WHITE,
    });
  }

  drawBannerOn(page, false);

  function newPage() {
    page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    drawBannerOn(page, true);
    y = PAGE_H - 88;
  }

  function reserve(h: number) {
    if (y - h < MARGIN + 24) newPage();
  }

  function drawSectionHeading(title: string) {
    reserve(24);
    page.drawText(asciiSanitize(title), { x: MARGIN, y: y - 10, size: 9.5, font: fontB, color: NAVY });
    page.drawLine({
      start: { x: MARGIN, y: y - 14 }, end: { x: PAGE_W - MARGIN, y: y - 14 },
      thickness: 1, color: GOLD,
    });
    y -= 22;
  }

  // ── 1. Document Metadata Card (2-column compact layout) ─────────────────
  const meta: [string, string][] = [
    ['Document Type',    'Residential Lease Agreement'],
    ['Application ID',   opts.app_id],
    ['Jurisdiction',     opts.state_code || '-'],
    ['Template Version', opts.template_version != null ? 'v' + String(opts.template_version) : '-'],
    ['PDF Version',      'v' + String(opts.pdf_version)],
    ['Generated At',     fmt(opts.generated_at)],
    ['System Module',    opts.edge_function_tag],
  ];
  if (opts.amendment_id) meta.push(['Amendment ID', opts.amendment_id]);

  const metaRows = Math.ceil(meta.length / 2);
  const metaCardH = 14 + metaRows * 16;
  reserve(metaCardH + 10);
  page.drawRectangle({
    x: MARGIN, y: y - metaCardH, width: CONTENT_W, height: metaCardH,
    color: PANEL, borderColor: BORDER, borderWidth: 0.75,
  });
  page.drawRectangle({ x: MARGIN, y: y - metaCardH, width: 3.5, height: metaCardH, color: NAVY });

  const colW = CONTENT_W / 2;
  for (let idx = 0; idx < meta.length; idx++) {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const rx = MARGIN + 12 + col * colW;
    const ry = y - 16 - row * 16;
    const [k, v] = meta[idx];
    page.drawText(asciiSanitize(k + ':'), { x: rx, y: ry, size: 8, font: fontB, color: MUTED });
    page.drawText(ellipsize(asciiSanitize(v), 32), { x: rx + 84, y: ry, size: 8.2, font: fontN, color: INK });
  }
  y -= metaCardH + 12;

  // ── 2. Cryptographic Document Hash Card ─────────────────────────────────
  const hashCardH = 44;
  reserve(hashCardH + 12);
  page.drawRectangle({
    x: MARGIN, y: y - hashCardH, width: CONTENT_W, height: hashCardH,
    color: HASH_BG, borderColor: MID_NAVY, borderWidth: 0.75,
  });
  page.drawText('DOCUMENT BODY SHA-256 DIGEST', {
    x: MARGIN + 12, y: y - 13, size: 6.8, font: fontB, color: GOLD_LIGHT,
  });
  page.drawText(asciiSanitize(opts.body_sha256), {
    x: MARGIN + 12, y: y - 26, size: 8.2, font: fontM, color: HASH_FG,
  });
  page.drawText('(SHA-256 of all PDF body bytes immediately prior to appending this Certificate of Completion)', {
    x: MARGIN + 12, y: y - 37, size: 6.8, font: fontN, color: rgb(0.68, 0.74, 0.82),
  });
  y -= hashCardH + 16;

  // ── 3. Signers Table ────────────────────────────────────────────────────
  drawSectionHeading('SIGNERS ON FILE');

  const sCol = [MARGIN + 8, MARGIN + 88, MARGIN + 206, MARGIN + 322, MARGIN + 404];
  const rowH = 16;

  function drawSignersHeader() {
    reserve(24);
    page.drawRectangle({ x: MARGIN, y: y - 17, width: CONTENT_W, height: 17, color: NAVY });
    const headers = ['ROLE', 'SIGNER', 'EMAIL', 'IP ADDRESS', 'SIGNED AT'];
    headers.forEach((h, i) => {
      page.drawText(h, { x: sCol[i], y: y - 11.5, size: 7, font: fontB, color: WHITE });
    });
    y -= 17;
  }

  if (opts.signers.length === 0) {
    reserve(20);
    page.drawText('(no signers recorded yet)', { x: MARGIN + 4, y: y - 10, size: 8.5, font: fontN, color: MUTED });
    y -= 20;
  } else {
    drawSignersHeader();
    opts.signers.forEach((sg, idx) => {
      if (y - rowH < MARGIN + 24) {
        newPage();
        drawSectionHeading('SIGNERS ON FILE (CONT.)');
        drawSignersHeader();
      }
      page.drawRectangle({
        x: MARGIN, y: y - rowH, width: CONTENT_W, height: rowH,
        color: idx % 2 === 0 ? WHITE : PANEL,
        borderColor: BORDER, borderWidth: 0.4,
      });
      const ry = y - 11;
      page.drawText(ellipsize(roleLabel(sg.role), 14),             { x: sCol[0], y: ry, size: 7.8, font: fontB, color: NAVY });
      page.drawText(ellipsize(asciiSanitize(sg.name || '-'), 22),  { x: sCol[1], y: ry, size: 7.8, font: fontN, color: INK });
      page.drawText(ellipsize(asciiSanitize(maskEmail(sg.email)), 22), { x: sCol[2], y: ry, size: 7.6, font: fontN, color: MUTED });
      page.drawText(ellipsize(asciiSanitize(maskIp(sg.ip)), 15),   { x: sCol[3], y: ry, size: 7.6, font: fontN, color: MUTED });
      page.drawText(ellipsize(asciiSanitize(fmt(sg.signed_at)), 26), { x: sCol[4], y: ry, size: 7.4, font: fontN, color: INK });
      y -= rowH;
    });
  }
  y -= 14;

  // ── 4. E-SIGN Consent Table ─────────────────────────────────────────────
  drawSectionHeading('E-SIGN ACT DISCLOSURES & CONSENTS');

  const cCol = [MARGIN + 8, MARGIN + 108, MARGIN + 250, MARGIN + 404];
  function drawConsentsHeader() {
    reserve(24);
    page.drawRectangle({ x: MARGIN, y: y - 17, width: CONTENT_W, height: 17, color: MID_NAVY });
    ['ROLE', 'DISCLOSURE VERSION', 'CONSENTED AT', 'IP ADDRESS'].forEach((h, i) => {
      page.drawText(h, { x: cCol[i], y: y - 11.5, size: 7, font: fontB, color: WHITE });
    });
    y -= 17;
  }

  if (opts.esign_consents.length === 0) {
    reserve(20);
    page.drawText('(none recorded)', { x: MARGIN + 4, y: y - 10, size: 8.5, font: fontN, color: MUTED });
    y -= 20;
  } else {
    drawConsentsHeader();
    opts.esign_consents.forEach((ec, idx) => {
      if (y - rowH < MARGIN + 24) {
        newPage();
        drawSectionHeading('E-SIGN ACT DISCLOSURES & CONSENTS (CONT.)');
        drawConsentsHeader();
      }
      page.drawRectangle({
        x: MARGIN, y: y - rowH, width: CONTENT_W, height: rowH,
        color: idx % 2 === 0 ? WHITE : PANEL,
        borderColor: BORDER, borderWidth: 0.4,
      });
      const ry = y - 11;
      page.drawText(ellipsize(roleLabel(ec.role), 16),                        { x: cCol[0], y: ry, size: 7.8, font: fontB, color: NAVY });
      page.drawText(ellipsize(asciiSanitize(ec.disclosure_version || '-'), 26), { x: cCol[1], y: ry, size: 7.8, font: fontN, color: INK });
      page.drawText(ellipsize(asciiSanitize(fmt(ec.consented_at)), 26),       { x: cCol[2], y: ry, size: 7.6, font: fontN, color: INK });
      page.drawText(ellipsize(asciiSanitize(maskIp(ec.ip)), 18),              { x: cCol[3], y: ry, size: 7.6, font: fontN, color: MUTED });
      y -= rowH;
    });
  }
  y -= 16;

  // ── 5. Verification Seal & QR Code Card ─────────────────────────────────
  drawSectionHeading('PUBLIC CRYPTOGRAPHIC VERIFICATION');

  let qrPainted = false;
  try {
    const qr = generateQR(opts.verify_url, 'M');
    const moduleSize = 2.8;
    const qrPx = qr.size * moduleSize;
    const pad = 12; // preserves crisp >=4-module white quiet zone inside white QR frame
    const cardH = Math.max(qrPx + pad * 2 + 8, 108);
    reserve(cardH + 10);

    const cardBottom = y - cardH;
    page.drawRectangle({
      x: MARGIN, y: cardBottom, width: CONTENT_W, height: cardH,
      color: PANEL, borderColor: GOLD, borderWidth: 1,
    });

    // Crisp pure-white square backing behind QR so contrast is always 100%
    const qrFrameSize = qrPx + pad * 2;
    const qrFrameX = MARGIN + 12;
    const qrFrameY = cardBottom + (cardH - qrFrameSize) / 2;
    page.drawRectangle({
      x: qrFrameX, y: qrFrameY, width: qrFrameSize, height: qrFrameSize,
      color: WHITE, borderColor: BORDER, borderWidth: 0.6,
    });

    const qrX = qrFrameX + pad;
    const qrY = qrFrameY + pad;
    for (let yy = 0; yy < qr.size; yy++) {
      for (let xx = 0; xx < qr.size; xx++) {
        if (qr.modules[yy][xx]) {
          page.drawRectangle({
            x: qrX + xx * moduleSize,
            y: qrY + (qr.size - 1 - yy) * moduleSize,
            width:  moduleSize,
            height: moduleSize,
            color:  rgb(0, 0, 0),
          });
        }
      }
    }

    const infoX = qrFrameX + qrFrameSize + 16;
    const infoTop = cardBottom + cardH - 18;
    page.drawRectangle({
      x: infoX, y: infoTop - 6, width: 92, height: 15,
      color: EMERALD_BG, borderColor: EMERALD_BD, borderWidth: 0.5,
    });
    page.drawText('SCAN TO VERIFY', {
      x: infoX + 8, y: infoTop - 1.5, size: 7, font: fontB, color: EMERALD,
    });

    page.drawText('Scan the QR code with any phone camera, or open:', {
      x: infoX, y: infoTop - 22, size: 8.5, font: fontB, color: NAVY,
    });

    // Wrap long verify URL across up to 2 lines cleanly
    const cleanUrl = asciiSanitize(opts.verify_url);
    const maxUrlChars = 62;
    const urlL1 = cleanUrl.slice(0, maxUrlChars);
    const urlL2 = cleanUrl.slice(maxUrlChars, maxUrlChars * 2);
    page.drawText(urlL1, { x: infoX, y: infoTop - 36, size: 7.4, font: fontM, color: MID_NAVY });
    if (urlL2) {
      page.drawText(urlL2, { x: infoX, y: infoTop - 46, size: 7.4, font: fontM, color: MID_NAVY });
    }

    const descY = urlL2 ? infoTop - 62 : infoTop - 54;
    page.drawText('Confirms which signers are on file and validates that the stored', {
      x: infoX, y: descY, size: 7.8, font: fontN, color: MUTED,
    });
    page.drawText("lease PDF's cryptographic SHA-256 hash matches this record.", {
      x: infoX, y: descY - 11, size: 7.8, font: fontN, color: MUTED,
    });

    y = cardBottom - 12;
    qrPainted = true;
  } catch (e) {
    console.warn('[audit-certificate] QR render failed:', (e as Error).message);
    reserve(20);
    page.drawText('Verify URL: ' + asciiSanitize(opts.verify_url), {
      x: MARGIN, y: y - 10, size: 8, font: fontM, color: NAVY,
    });
    y -= 20;
  }
  if (!qrPainted) y -= 4;

  // ── 6. Footer Disclaimer ────────────────────────────────────────────────
  const footer =
    'This Certificate of Completion was generated by Choice Properties and is cryptographically bound to the lease document above. ' +
    'Any post-execution modification of the lease body invalidates the document body SHA-256 digest printed on this page. ' +
    'This certificate is an electronic audit record and is not legal advice; refer to the terms of the lease agreement.';
  const words = footer.split(/\s+/);
  let line = '';
  const lines: string[] = [];
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (fontN.widthOfTextAtSize(t, 7) > CONTENT_W && line) { lines.push(line); line = w; }
    else { line = t; }
  }
  if (line) lines.push(line);

  reserve(lines.length * 10 + 18);
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.6, color: BORDER });
  y -= 12;
  for (const l of lines) {
    page.drawText(asciiSanitize(l), { x: MARGIN, y, size: 7, font: fontN, color: MUTED });
    y -= 9.5;
  }

  return pdfDoc.save();
}

// ── Helpers exported for the edge functions ──────────────

export function generateQrVerifyToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}
