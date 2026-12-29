// Choice Properties — Executive Custom Official Letter / Situational Memo (custom-letter-render.ts)
// Allows Admins to craft bespoke situational official letters, verification memos, financial notices,
// or executive statements wrapped in Choice Properties' institutional Navy/Gold letterhead + QR seal.

import {
  createDocSession,
  drawCallout,
  drawKeyValueGrid,
  drawParagraph,
  drawQrVerifyCard,
  drawSectionHeading,
  finalizeDocPdf,
  fmtDate,
  fmtMoney,
  MARGIN,
  PALETTE,
  safeText,
} from './doc-kit.ts';

export interface CustomLetterInput {
  docNumber: string;
  category?: string | null;
  title: string;
  subject?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  addressedTo?: string | null;
  propertyAddress?: string | null;
  appId?: string | null;
  bodyText: string;
  summaryRows?: Array<{ label: string; value: string }>;
  amount?: number | null;
  effectiveDate?: string | null;
  calloutTitle?: string | null;
  calloutText?: string | null;
  calloutTone?: 'navy' | 'emerald' | 'amber' | 'gold';
  signatoryName?: string | null;
  signatoryTitle?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

const CATEGORY_META: Record<string, { en: string; es: string; badge: string; tone: 'emerald' | 'gold' | 'amber' | 'red' }> = {
  verification: { en: 'OFFICIAL VERIFICATION OFFICE', es: 'OFICINA OFICIAL DE VERIFICACIÓN', badge: 'VERIFIED RECORD', tone: 'emerald' },
  financial: { en: 'FINANCIAL & LEDGER OPERATIONS', es: 'OPERACIONES FINANCIERAS', badge: 'FINANCIAL MEMO', tone: 'gold' },
  compliance: { en: 'LEASE COMPLIANCE & NOTICES', es: 'CUMPLIMIENTO Y AVISOS', badge: 'COMPLIANCE NOTICE', tone: 'amber' },
  settlement: { en: 'SETTLEMENT & RELEASE OFFICE', es: 'ACUERDOS Y LIBERACIONES', badge: 'OFFICIAL RELEASE', tone: 'emerald' },
  executive: { en: 'EXECUTIVE ADMINISTRATION', es: 'ADMINISTRACIÓN EJECUTIVA', badge: 'OFFICIAL LETTER', tone: 'gold' },
};

export async function buildCustomLetterPDF(
  input: CustomLetterInput,
): Promise<{ bytes: Uint8Array; sha256: string; pageCount: number }> {
  const es = input.locale === 'es';
  const catKey = String(input.category || 'executive').toLowerCase();
  const cat = CATEGORY_META[catKey] || CATEGORY_META.executive;
  const docTitle = safeText(input.title || (es ? 'Carta Oficial de Administración' : 'Official Executive Letter'));

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle,
    subtitle: input.subject ? safeText(input.subject) : (es ? 'Comunicado Oficial Verificado' : 'Verified Official Communication'),
    division: es ? cat.es : cat.en,
    badgeText: cat.badge,
    badgeTone: cat.tone,
    locale: es ? 'es' : 'en',
  });

  if (input.addressedTo) {
    drawParagraph(c, `${es ? 'Dirigido a' : 'Addressed To'}: ${input.addressedTo}`, {
      bold: true,
      size: 9.4,
      color: PALETTE.navy,
    });
  }

  const leftPairs: Array<[string, string]> = [];
  const rightPairs: Array<[string, string]> = [];

  if (input.recipientName) leftPairs.push([es ? 'Destinatario' : 'Issued To', String(input.recipientName)]);
  if (input.propertyAddress) leftPairs.push([es ? 'Propiedad de Referencia' : 'Property Reference', String(input.propertyAddress)]);
  if (input.appId) rightPairs.push([es ? 'Referencia de Expediente' : 'File Reference', String(input.appId)]);
  if (input.effectiveDate) rightPairs.push([es ? 'Fecha Efectiva' : 'Effective Date', fmtDate(input.effectiveDate, c.locale)]);
  if (input.amount != null && Number.isFinite(Number(input.amount)) && Number(input.amount) > 0) {
    rightPairs.push([es ? 'Monto Referenciado' : 'Referenced Amount', fmtMoney(input.amount)]);
  }

  const extraRows = Array.isArray(input.summaryRows)
    ? input.summaryRows.filter((r) => r && r.label && r.value).slice(0, 8)
    : [];
  extraRows.forEach((row, idx) => {
    if (idx % 2 === 0) leftPairs.push([row.label, row.value]);
    else rightPairs.push([row.label, row.value]);
  });

  if (leftPairs.length || rightPairs.length) {
    drawSectionHeading(c, es ? 'Resumen de Referencia' : 'Reference Summary');
    drawKeyValueGrid(c, leftPairs, rightPairs);
  }

  drawSectionHeading(c, es ? 'Declaración Oficial' : 'Official Statement');
  const paragraphs = String(input.bodyText || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) {
    drawParagraph(
      c,
      es
        ? 'Este documento oficial se emite con respaldo de verificación criptográfica SHA-256 de Choice Properties.'
        : 'This official letter is issued under Choice Properties verification controls and may be independently validated via the QR seal below.',
    );
  } else {
    for (const para of paragraphs) {
      drawParagraph(c, para, { size: 9.4, lineHeight: 13.8 });
    }
  }

  if (input.calloutText) {
    drawCallout(
      c,
      String(input.calloutTitle || (es ? 'Aviso Importante' : 'Key Highlight')),
      [input.calloutText],
      input.calloutTone || 'gold',
    );
  }

  drawSectionHeading(c, es ? 'Autorización Ejecutiva' : 'Authorized Signatory');
  c.page.drawLine({
    start: { x: MARGIN, y: c.y - 24 },
    end: { x: MARGIN + 250, y: c.y - 24 },
    thickness: 0.75,
    color: PALETTE.navy,
  });
  c.page.drawText(
    safeText(input.signatoryName || 'Choice Properties Management'),
    { x: MARGIN, y: c.y - 36, size: 8.5, font: c.fonts.bold, color: PALETTE.navy },
  );
  c.page.drawText(
    safeText(input.signatoryTitle || (es ? 'Oficina Oficial de Administración y Registros' : 'Authorized Records & Leasing Administration')),
    { x: MARGIN, y: c.y - 47, size: 7.5, font: c.fonts.regular, color: PALETTE.muted },
  );
  c.y -= 60;

  drawQrVerifyCard(c, input.qrVerifyToken);
  return await finalizeDocPdf(c);
}
