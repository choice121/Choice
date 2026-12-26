import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import {
  renderTemplate,
  renderTemplateSync,
  type PartialResolver,
} from './template-engine.ts';
import {
  applyMaintenanceScheduleFallback,
  buildLeaseRenderContext,
} from './lease-context.ts';
import type { RenderedAddendum } from './lease-addenda.ts';
import {
  appendCertificateOfCompletion,
  generateQrVerifyToken,
  sha256Hex,
  type CertOptions,
  type CertSigner,
  type CertEsignConsent,
} from './audit-certificate.ts';

// Phase 06 -- re-export so callers can import the cert helpers from
// the same surface as buildLeasePDF.
export {
  appendCertificateOfCompletion,
  generateQrVerifyToken,
  sha256Hex,
} from './audit-certificate.ts';
export type { CertOptions, CertSigner, CertEsignConsent } from './audit-certificate.ts';

// Re-export so callers that need the partial-resolver type can grab it
// from the same module they're already importing buildLeasePDF from.
export type { PartialResolver } from './template-engine.ts';
export { createSupabasePartialResolver } from './template-engine.ts';

// Executive Choice Properties PDF palette
const NAVY       = rgb(0.059, 0.169, 0.275); // #0f2b46
const MID_NAVY   = rgb(0.098, 0.231, 0.361); // #193b5c
const GOLD       = rgb(0.722, 0.573, 0.290); // #b8924a
const GOLD_LIGHT = rgb(0.937, 0.875, 0.745); // #efdfbe
const EMERALD    = rgb(0.051, 0.431, 0.306); // #0d6e4e
const INK        = rgb(0.082, 0.118, 0.169); // #151e2b
const MUTED      = rgb(0.392, 0.455, 0.545); // #64748b
const WHITE      = rgb(1, 1, 1);
const PANEL      = rgb(0.973, 0.980, 0.992); // #f8fafc
const GOLD_BG    = rgb(0.992, 0.976, 0.941); // #fdf9f0
const BORDER     = rgb(0.847, 0.878, 0.918); // #d8e0ea

const WINANSI_SPECIALS = new Set([
  0x20AC, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6,
  0x2030, 0x0160, 0x2039, 0x0152, 0x017D, 0x2018, 0x2019, 0x201C,
  0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A,
  0x0153, 0x017E, 0x0178,
]);

/** Replace non-WinAnsi characters safely so pdf-lib never throws */
function sanitizeForPDF(text: string): string {
  const pre = String(text ?? '')
    .replace(/[\u2500-\u257F]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/[\u2713\u2714]/g, '[OK]')
    .replace(/\u2022/g, '*')
    .replace(/[\u00A0]/g, ' ');
  let out = '';
  for (const ch of pre) {
    const code = ch.charCodeAt(0);
    if ((code >= 0x20 && code <= 0x7E) || (code >= 0xA0 && code <= 0xFF) || WINANSI_SPECIALS.has(code)) {
      out += ch;
    } else if (code === 0x09 || code === 0x0A || code === 0x0D) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

// Word-wrap helper (pdf-lib doesn't auto-wrap)
function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  font: import('npm:pdf-lib@1.17.1').PDFFont,
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (para.trim() === '') { lines.push(''); continue; }
    const words = para.split(' ');
    let current = '';
    for (const word of words) {
      const test = current ? current + ' ' + word : word;
      const w = font.widthOfTextAtSize(test, fontSize);
      if (w > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function isHeadingLine(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > 72) return false;
  if (/^(ARTICLE|SECTION)\s+[A-Z0-9IVX]+/i.test(t)) return true;
  if (/^\d{1,2}\.\s+[A-Z][A-Z0-9\s,&/\-]{3,60}$/.test(t)) return true;
  return false;
}

function fmtDateTime(d: string | null | undefined): string {
  if (!d) return '';
  try {
    return new Date(d).toLocaleString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  } catch { return d; }
}

/**
 * @deprecated Phase 01 - prefer `renderTemplate` from
 * `_shared/template-engine.ts` together with `buildLeaseRenderContext`
 * from `_shared/lease-context.ts`.
 */
export function substituteVars(template: string, app: Record<string, unknown>): string {
  return renderTemplateSync(template, buildLeaseRenderContext(app));
}

/**
 * Convert a data-URL signature image to raw bytes for embedding.
 * Returns null on any failure - the typed name remains the legally
 * binding signature so a missing image is never fatal.
 */
function decodeDataUrl(dataUrl: string | null | undefined): { mime: string; bytes: Uint8Array } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg));base64,(.+)$/i);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { mime: m[1].toLowerCase(), bytes };
  } catch { return null; }
}

/**
 * Try to fetch and embed an attached PDF asset (e.g. EPA lead pamphlet).
 */
async function copyAttachedPdf(
  pdfDoc: import('npm:pdf-lib@1.17.1').PDFDocument,
  attachedPath: string,
  baseUrl: string | undefined,
): Promise<{ ok: boolean; pages: number }> {
  if (!baseUrl) return { ok: false, pages: 0 };
  try {
    const url = baseUrl.replace(/\/+$/, '') + '/' + attachedPath.replace(/^\/+/, '');
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) {
      console.warn('[pdf.copyAttachedPdf]', url, 'returned', res.status);
      return { ok: false, pages: 0 };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const sig = String.fromCharCode(...bytes.slice(0, 5));
    if (sig !== '%PDF-') {
      console.warn('[pdf.copyAttachedPdf] not a PDF (sig=' + sig + '):', url);
      return { ok: false, pages: 0 };
    }
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const indices = src.getPageIndices();
    const copied = await pdfDoc.copyPages(src, indices);
    for (const p of copied) pdfDoc.addPage(p);
    return { ok: true, pages: copied.length };
  } catch (e) {
    console.warn('[pdf.copyAttachedPdf] failed:', (e as Error).message);
    return { ok: false, pages: 0 };
  }
}

export interface BuildLeasePDFOptions {
  partials?:            PartialResolver;
  /** Phase 04 - addenda already rendered (use selectRequiredAddenda upstream). */
  addenda?:             RenderedAddendum[];
  /** Phase 04 - base URL for fetching attached_pdf_path assets (e.g. site URL). */
  addendaAssetBaseUrl?: string;
}

export async function buildLeasePDF(
  app: Record<string, unknown>,
  templateText: string,
  opts?: BuildLeasePDFOptions,
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const fontNormal = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold   = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  const margin = 56;
  const bottomMargin = 54;
  const topContinueY = 736; // below running header
  const pageWidth = 612;
  const pageHeight = 792;
  const contentWidth = pageWidth - margin * 2;
  const bodySize = 10;

  // Track which page indices belong to Choice Properties (so we never stamp
  // running headers/footers onto embedded external PDFs like the EPA pamphlet).
  const ownPageIndices = new Set<number>();

  function addPage(isFirst = false) {
    const p = pdfDoc.addPage([pageWidth, pageHeight]);
    ownPageIndices.add(pdfDoc.getPageCount() - 1);
    return { page: p, y: isFirst ? pageHeight - margin : topContinueY };
  }

  let { page, y } = addPage(true);

  function drawText(
    text: string,
    size: number,
    font: import('npm:pdf-lib@1.17.1').PDFFont,
    extra = 0,
    color = INK,
  ) {
    if (y - size < bottomMargin) ({ page, y } = addPage(false));
    page.drawText(sanitizeForPDF(text), { x: margin, y: y - size, size, font, color });
    y -= size + extra;
  }

  function drawWrapped(
    text: string,
    size: number,
    font: import('npm:pdf-lib@1.17.1').PDFFont,
    gap = 4.5,
    color = INK,
    styleHeadings = false,
  ) {
    const paragraphs = text.split('\n');
    for (const para of paragraphs) {
      if (para.trim() === '') {
        y -= Math.round(size * 0.75);
        continue;
      }
      if (styleHeadings && isHeadingLine(para)) {
        if (y - (size + 14) < bottomMargin) ({ page, y } = addPage(false));
        y -= 4;
        page.drawText(sanitizeForPDF(para.trim()), {
          x: margin, y: y - size, size: size + 0.5, font: fontBold, color: NAVY,
        });
        y -= size + gap + 2;
        continue;
      }
      const lines = wrapText(para, contentWidth, size, font);
      for (const line of lines) {
        if (y - size < bottomMargin) ({ page, y } = addPage(false));
        if (line !== '') {
          page.drawText(line, { x: margin, y: y - size, size, font, color });
        }
        y -= size + gap;
      }
    }
  }

  /** Force a fresh page (used at the top of each addendum so they don't bleed together). */
  function newPage() {
    ({ page, y } = addPage(false));
  }

  function drawGoldRule(thickness = 1, spacingAfter = 10) {
    if (y - 10 < bottomMargin) ({ page, y } = addPage(false));
    page.drawLine({
      start: { x: margin, y: y - 2 },
      end:   { x: pageWidth - margin, y: y - 2 },
      thickness,
      color: GOLD,
    });
    y -= spacingAfter;
  }

  // ---- Page 1 Executive Navy & Gold Banner ------------------------------
  const BANNER_H = 62;
  page.drawRectangle({ x: 0, y: pageHeight - BANNER_H, width: pageWidth, height: BANNER_H, color: NAVY });
  page.drawRectangle({ x: 0, y: pageHeight - BANNER_H - 3, width: pageWidth, height: 3, color: GOLD });

  page.drawText('RESIDENTIAL LEASE AGREEMENT', {
    x: margin, y: pageHeight - 31, size: 15, font: fontBold, color: WHITE,
  });
  page.drawText('Choice Properties  |  Legally Binding Electronic Contract', {
    x: margin, y: pageHeight - 47, size: 8, font: fontNormal, color: GOLD_LIGHT,
  });

  const appIdStr = sanitizeForPDF(String(app.app_id || '')).trim();
  const stateStr = sanitizeForPDF(String(app.lease_state_code || '')).trim().toUpperCase();
  if (appIdStr) {
    const rightTxt = stateStr ? `Ref: ${appIdStr}  |  ${stateStr}` : `Ref: ${appIdStr}`;
    const rw = fontBold.widthOfTextAtSize(rightTxt, 7.5) + 14;
    page.drawRectangle({
      x: pageWidth - margin - rw, y: pageHeight - 39, width: rw, height: 17,
      color: MID_NAVY, borderColor: GOLD, borderWidth: 0.6,
    });
    page.drawText(rightTxt, {
      x: pageWidth - margin - rw + 7, y: pageHeight - 33, size: 7.5, font: fontBold, color: GOLD_LIGHT,
    });
  }

  y = pageHeight - BANNER_H - 22;

  // Lease body - Phase 01 templating engine.
  const renderCtx = buildLeaseRenderContext(app);
  const renderedBody = await renderTemplate(
    templateText,
    renderCtx,
    { partials: opts?.partials },
  );
  const renderedWithMaint = applyMaintenanceScheduleFallback(renderedBody, templateText, renderCtx);
  const rendered = sanitizeForPDF(renderedWithMaint);
  drawWrapped(rendered, bodySize, fontNormal, 4.5, INK, true);

  // ----- Framed Electronic Signature Cards --------------------------------
  const tenantSig  = app.tenant_signature             as string | undefined;
  const tenantImg  = app.tenant_signature_image       as string | undefined;
  const coAppSig   = app.co_applicant_signature       as string | undefined;
  const coAppImg   = app.co_applicant_signature_image as string | undefined;
  const mgmtSig    = app.management_signer_name       as string | undefined;
  const mgmtAt     = app.management_signed_at         as string | undefined;
  const mgmtSigned = app.management_signed            as boolean | undefined;

  async function drawSignatureCard(card: {
    roleLabel:   string;
    accentColor: ReturnType<typeof rgb>;
    typedName:   string;
    signedAt?:   string;
    ipAddress?:  string;
    imageUrl?:   string | null;
    notes?:      string;
    namePrefix?: string;
  }) {
    const decoded = decodeDataUrl(card.imageUrl);
    let embeddedImg: import('npm:pdf-lib@1.17.1').PDFImage | null = null;
    let imgW = 0, imgH = 0;
    if (decoded) {
      try {
        embeddedImg = decoded.mime === 'image/png'
          ? await pdfDoc.embedPng(decoded.bytes)
          : await pdfDoc.embedJpg(decoded.bytes);
        imgW = 190;
        imgH = Math.min(48, embeddedImg.height * (imgW / embeddedImg.width));
      } catch (e) {
        console.warn('[buildLeasePDF] signature image embed failed:', (e as Error).message);
      }
    }

    const notesText = card.notes ? sanitizeForPDF(card.notes).slice(0, 160) : '';
    const cardH = 66 + (embeddedImg ? imgH + 14 : 0) + (notesText ? 14 : 0);
    if (y - cardH < bottomMargin) ({ page, y } = addPage(false));

    const cardTop = y;
    const cardBottom = cardTop - cardH;

    // Outer card + left accent bar
    page.drawRectangle({
      x: margin, y: cardBottom, width: contentWidth, height: cardH,
      color: PANEL, borderColor: BORDER, borderWidth: 0.75,
    });
    page.drawRectangle({ x: margin, y: cardBottom, width: 4, height: cardH, color: card.accentColor });

    // Role title strip
    page.drawText(sanitizeForPDF(card.roleLabel).toUpperCase(), {
      x: margin + 14, y: cardTop - 15, size: 7.5, font: fontBold, color: card.accentColor,
    });
    if (card.signedAt) {
      const dtStr = sanitizeForPDF(card.signedAt);
      const dtW = fontNormal.widthOfTextAtSize(dtStr, 7.5);
      page.drawText(dtStr, {
        x: margin + contentWidth - 12 - dtW, y: cardTop - 15, size: 7.5, font: fontNormal, color: MUTED,
      });
    }

    let cy = cardTop - 26;
    if (embeddedImg) {
      page.drawRectangle({
        x: margin + 14, y: cy - imgH - 6, width: imgW + 16, height: imgH + 8,
        color: WHITE, borderColor: BORDER, borderWidth: 0.5,
      });
      page.drawImage(embeddedImg, { x: margin + 22, y: cy - imgH - 2, width: imgW, height: imgH });
      cy -= imgH + 14;
    }

    const prefix = card.namePrefix || 'Typed Legal Signature: ';
    page.drawText(sanitizeForPDF(prefix), {
      x: margin + 14, y: cy - 11, size: 8, font: fontNormal, color: MUTED,
    });
    const prefW = fontNormal.widthOfTextAtSize(sanitizeForPDF(prefix), 8);
    page.drawText(sanitizeForPDF(card.typedName), {
      x: margin + 14 + prefW, y: cy - 11, size: 11, font: fontItalic, color: NAVY,
    });
    cy -= 18;

    const metaParts: string[] = [];
    if (card.signedAt) metaParts.push('Timestamp: ' + card.signedAt);
    if (card.ipAddress) metaParts.push('IP: ' + card.ipAddress);
    if (metaParts.length > 0) {
      page.drawText(sanitizeForPDF(metaParts.join('   |   ')), {
        x: margin + 14, y: cy - 8, size: 7.5, font: fontNormal, color: MUTED,
      });
      cy -= 12;
    }
    if (notesText) {
      page.drawText('Notes: ' + notesText, {
        x: margin + 14, y: cy - 8, size: 7.5, font: fontItalic, color: MUTED,
      });
    }

    y = cardBottom - 10;
  }

  if (tenantSig || coAppSig || mgmtSigned) {
    y -= 14;
    if (y - 90 < bottomMargin) ({ page, y } = addPage(false));
    drawText('ELECTRONIC SIGNATURES', 11.5, fontBold, 6, NAVY);
    drawGoldRule(1.2, 12);
  }

  if (tenantSig) {
    await drawSignatureCard({
      roleLabel:   'Primary Tenant',
      accentColor: NAVY,
      typedName:   tenantSig,
      signedAt:    fmtDateTime(app.signature_timestamp as string),
      ipAddress:   (app.lease_ip_address as string) || undefined,
      imageUrl:    tenantImg,
    });
  }

  const signedCoApplicants = Array.isArray(app._co_applicants)
    ? (app._co_applicants as Array<Record<string, unknown>>).filter(c => !!c.lease_signature)
    : [];

  if (signedCoApplicants.length > 0) {
    for (const ca of signedCoApplicants) {
      const t = String(ca.applicant_type || ca.role || '').toLowerCase();
      const roleTxt = t.includes('guarantor')
        ? 'Guarantor (Non-Occupying Financial Support)'
        : (t.includes('co_signer') || t.includes('co-signer') || t.includes('cosigner'))
          ? 'Co-Signer'
          : String(ca.role || 'Co-Applicant');
      const fullWho = ca.first_name ? `${roleTxt} — ${ca.first_name} ${ca.last_name || ''}`.trim() : roleTxt;
      await drawSignatureCard({
        roleLabel:   fullWho,
        accentColor: MID_NAVY,
        typedName:   String(ca.lease_signature),
        signedAt:    ca.lease_signed_at ? fmtDateTime(String(ca.lease_signed_at)) : undefined,
        ipAddress:   ca.lease_ip_address ? String(ca.lease_ip_address) : undefined,
        imageUrl:    ca.lease_signature_image ? String(ca.lease_signature_image) : null,
      });
    }
  } else if (coAppSig) {
    await drawSignatureCard({
      roleLabel:   'Co-Applicant',
      accentColor: MID_NAVY,
      typedName:   coAppSig,
      signedAt:    fmtDateTime(app.co_applicant_signature_timestamp as string),
      imageUrl:    coAppImg,
    });
  }

  if (mgmtSigned && mgmtSig) {
    await drawSignatureCard({
      roleLabel:   'Landlord / Management Countersignature (Choice Properties)',
      accentColor: GOLD,
      typedName:   mgmtSig,
      signedAt:    fmtDateTime(mgmtAt),
      notes:       app.management_notes ? String(app.management_notes) : undefined,
      namePrefix:  'Countersigned By: ',
    });
  }

  if (tenantSig || coAppSig || mgmtSigned) {
    const noticeTxt = sanitizeForPDF(
      'This document was electronically signed via the Choice Properties Resident Signing Portal. ' +
      'Each typed signature above constitutes a legally binding electronic signature under the ' +
      'federal E-SIGN Act (15 U.S.C. \u00a77001) and applicable state Uniform Electronic Transactions Act.',
    );
    const nLines = wrapText(noticeTxt, contentWidth - 24, 7.8, fontNormal);
    const boxH = 14 + nLines.length * 10.5;
    if (y - boxH < bottomMargin) ({ page, y } = addPage(false));
    page.drawRectangle({
      x: margin, y: y - boxH, width: contentWidth, height: boxH,
      color: GOLD_BG, borderColor: BORDER, borderWidth: 0.6,
    });
    page.drawRectangle({ x: margin, y: y - boxH, width: 3, height: boxH, color: GOLD });
    let ny = y - 12;
    for (const nl of nLines) {
      page.drawText(nl, { x: margin + 12, y: ny, size: 7.8, font: fontNormal, color: INK });
      ny -= 10.5;
    }
    y -= boxH + 10;
  }

  // ===========================================================
  // Phase 04 - Addenda
  // ===========================================================
  const addenda = opts?.addenda ?? [];
  if (addenda.length > 0) {
    y -= 10;
    if (y - 75 < bottomMargin) ({ page, y } = addPage(false));
    drawGoldRule(1.2, 10);
    drawText('REQUIRED ADDENDA AND DISCLOSURES', 11.5, fontBold, 6, NAVY);
    drawWrapped(
      'The following ' + addenda.length + ' addendum(a) form an integral part of this Lease. ' +
      'Each is governed by the cited federal, state, or local authority and must be acknowledged ' +
      'separately by Tenant.',
      9, fontItalic, 4, MUTED
    );

    let n = 0;
    for (const a of addenda) {
      n++;
      newPage();

      // Styled Addendum Page Header Card
      const jur = sanitizeForPDF(String(a.jurisdiction || 'STATE').toUpperCase());
      const badgeTxt = sanitizeForPDF(`ADDENDUM ${n} OF ${addenda.length}  |  ${jur}`);
      const bw = fontBold.widthOfTextAtSize(badgeTxt, 7.5) + 16;
      page.drawRectangle({
        x: margin, y: y - 18, width: bw, height: 18, color: NAVY,
      });
      page.drawText(badgeTxt, {
        x: margin + 8, y: y - 12.5, size: 7.5, font: fontBold, color: GOLD_LIGHT,
      });
      y -= 26;

      drawWrapped(sanitizeForPDF(a.title), 13, fontBold, 4, NAVY);
      drawWrapped(sanitizeForPDF('Authority: ' + a.citation), 8.2, fontItalic, 4, MUTED);
      drawGoldRule(1, 10);

      // Body
      drawWrapped(sanitizeForPDF(a.rendered_body), bodySize, fontNormal, 4.5, INK);

      // Optional embedded PDF (e.g. EPA lead pamphlet)
      let embeddedPages = 0;
      if (a.attached_pdf_path) {
        const r = await copyAttachedPdf(pdfDoc, a.attached_pdf_path, opts?.addendaAssetBaseUrl);
        if (r.ok) {
          embeddedPages = r.pages;
          newPage();
          drawText(
            sanitizeForPDF('(' + embeddedPages + '-page official informational pamphlet attached on preceding pages)'),
            8.5, fontItalic, 10, MUTED
          );
        } else {
          if (y - 30 < bottomMargin) newPage();
          drawWrapped(
            sanitizeForPDF('NOTE: The official pamphlet referenced above will be provided separately. ' +
                           'Tenant may also access it online.'),
            8.5, fontItalic, 6, MUTED
          );
        }
      }

      // Per-addendum signature / initials lines (clean vector baselines)
      if (a.signature_required) {
        if (y - 68 < bottomMargin) newPage();
        y -= 12;
        page.drawLine({
          start: { x: margin, y }, end: { x: pageWidth - margin, y },
          thickness: 0.6, color: BORDER,
        });
        y -= 22;
        page.drawText('Tenant Signature:', { x: margin, y, size: 8.5, font: fontBold, color: NAVY });
        page.drawLine({
          start: { x: margin + 92, y: y - 2 }, end: { x: margin + 335, y: y - 2 },
          thickness: 0.75, color: INK,
        });
        page.drawText('Date:', { x: margin + 350, y, size: 8.5, font: fontBold, color: NAVY });
        page.drawLine({
          start: { x: margin + 382, y: y - 2 }, end: { x: pageWidth - margin, y: y - 2 },
          thickness: 0.75, color: INK,
        });
        y -= 20;
        if (a.initials_required) {
          page.drawText('Tenant Initials:', { x: margin, y, size: 8.5, font: fontBold, color: NAVY });
          page.drawLine({
            start: { x: margin + 92, y: y - 2 }, end: { x: margin + 160, y: y - 2 },
            thickness: 0.75, color: INK,
          });
          y -= 14;
        }
      }
    }
  }

  // ---- Running Headers & Page Numbers on Owned Pages (Before body_sha256) ----
  const allPages = pdfDoc.getPages();
  const totalPages = allPages.length;
  for (let i = 0; i < totalPages; i++) {
    if (!ownPageIndices.has(i)) continue;
    const p = allPages[i];

    // Subtle running header on pages 2..N (page 1 has the full Navy banner)
    if (i > 0) {
      p.drawText('CHOICE PROPERTIES  |  RESIDENTIAL LEASE AGREEMENT', {
        x: margin, y: pageHeight - 30, size: 6.5, font: fontBold, color: MUTED,
      });
      if (appIdStr) {
        const refHeader = `Ref: ${appIdStr}`;
        const rw = fontNormal.widthOfTextAtSize(refHeader, 6.5);
        p.drawText(refHeader, {
          x: pageWidth - margin - rw, y: pageHeight - 30, size: 6.5, font: fontNormal, color: MUTED,
        });
      }
      p.drawLine({
        start: { x: margin, y: pageHeight - 36 },
        end:   { x: pageWidth - margin, y: pageHeight - 36 },
        thickness: 0.4,
        color: BORDER,
      });
    }

    // Running footer on every Choice Properties page
    p.drawLine({
      start: { x: margin, y: 38 },
      end:   { x: pageWidth - margin, y: 38 },
      thickness: 0.4,
      color: BORDER,
    });
    const leftFoot = appIdStr
      ? `Choice Properties  |  Ref: ${appIdStr}  |  Electronic Lease Record`
      : 'Choice Properties  |  Electronic Lease Record';
    p.drawText(sanitizeForPDF(leftFoot), {
      x: margin, y: 26, size: 6.5, font: fontNormal, color: MUTED,
    });
    const pgTxt = `Page ${i + 1} of ${totalPages}`;
    const pgW = fontBold.widthOfTextAtSize(pgTxt, 6.8);
    p.drawText(pgTxt, {
      x: pageWidth - margin - pgW, y: 26, size: 6.8, font: fontBold, color: NAVY,
    });
  }

  return pdfDoc.save();
}

// =====================================================================
// Phase 06 -- Finalized PDF helper
// =====================================================================

export interface FinalizedPdf {
  bytes:                Uint8Array;
  sha256:               string;
  body_sha256:          string;
  certificate_appended: boolean;
  qr_verify_token:      string | null;
}

export interface CertificateInput {
  site_url:           string;
  app_id:             string;
  state_code:         string | null;
  template_version:   number | null;
  pdf_version:        number;
  edge_function_tag:  string;
  signers:            CertSigner[];
  esign_consents:     CertEsignConsent[];
  amendment_id?:      string | null;
  qr_verify_token?:   string;
}

export interface BuildLeasePDFFinalizedOptions extends BuildLeasePDFOptions {
  certificate?: CertificateInput;
}

export async function buildLeasePDFFinalized(
  app: Record<string, unknown>,
  templateText: string,
  opts: BuildLeasePDFFinalizedOptions,
): Promise<FinalizedPdf> {
  // 1. Body
  const bodyBytes = await buildLeasePDF(app, templateText, {
    partials:            opts.partials,
    addenda:             opts.addenda,
    addendaAssetBaseUrl: opts.addendaAssetBaseUrl,
  });
  const body_sha256 = await sha256Hex(bodyBytes);

  // 2. Optionally append cert
  if (!opts.certificate) {
    return {
      bytes:                bodyBytes,
      sha256:               body_sha256,
      body_sha256,
      certificate_appended: false,
      qr_verify_token:      null,
    };
  }

  const c = opts.certificate;
  const qrToken = c.qr_verify_token || generateQrVerifyToken();
  const verifyUrl = `${c.site_url.replace(/\/+$/, '')}/verify-lease.html?t=${qrToken}`;

  const certOpts: CertOptions = {
    app_id:            c.app_id,
    state_code:        c.state_code,
    template_version:  c.template_version,
    pdf_version:       c.pdf_version,
    body_sha256,
    generated_at:      new Date().toISOString(),
    edge_function_tag: c.edge_function_tag,
    signers:           c.signers,
    esign_consents:    c.esign_consents,
    verify_url:        verifyUrl,
    amendment_id:      c.amendment_id || null,
  };

  const finalBytes = await appendCertificateOfCompletion(bodyBytes, certOpts);
  const finalSha   = await sha256Hex(finalBytes);

  return {
    bytes:                finalBytes,
    sha256:               finalSha,
    body_sha256,
    certificate_appended: true,
    qr_verify_token:      qrToken,
  };
}
