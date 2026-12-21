import { PDFDocument, StandardFonts, rgb, degrees, type PDFFont } from 'npm:pdf-lib@1.17.1';

export interface ReceiptLineItem {
  name: string;
  role: string;
  fee: number;
  note?: string;
}

export interface ReceiptPDFData {
  receiptNumber: string;
  receiptType: 'application_fee' | 'holding_deposit';
  tenantName: string;
  tenantEmail?: string | null;
  propertyAddress: string;
  applicationId: string;
  amount: number;
  paymentMethod: string;
  transactionReference: string;
  paidAt: string;
  issuedAt: string;
  lineItems?: ReceiptLineItem[];
  arrangementNote?: string | null;
  jurisdictionNote?: string | null;
  locale?: 'en' | 'es';
  monthlyRent?: number | null;
  securityDeposit?: number | null;
  moveInCosts?: number | null;
  holdingPeriodDays?: number | null;
  creditApplied?: boolean;
  siteUrl?: string | null;
}

// WinAnsi-safe text sanitizer — preserves Spanish accented characters (áéíóúñü¿¡)
function safeText(value: string): string {
  return String(value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

export function formatDisplayReceiptNumber(raw: string, receiptType: string, appId: string): string {
  const m = String(appId || '').match(/(\d{4})\d{4}-([A-Z0-9]{4,})/i);
  const year = m ? m[1] : String(new Date().getUTCFullYear());
  const code = m ? m[2].slice(0, 6).toUpperCase() : String(raw || '').replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase();
  const kind = receiptType === 'holding_deposit' ? 'HOLD' : 'APP';
  const tsMatch = String(raw || '').match(/(\d{4})$/);
  const check = tsMatch ? tsMatch[1] : '';
  return `REC-${year}-${kind}-${code}${check ? '-' + check : ''}`;
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = safeText(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function fmtMoney(v: number): string {
  return '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(value: string, locale: 'en' | 'es'): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return safeText(value);
  return date.toLocaleString(locale === 'es' ? 'es-US' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';
}

export async function buildReceiptPDF(data: ReceiptPDFData): Promise<Uint8Array> {
  const es = data.locale === 'es';
  const isHolding = data.receiptType === 'holding_deposit';
  const displayNo = formatDisplayReceiptNumber(data.receiptNumber, data.receiptType, data.applicationId);
  const siteBase = (data.siteUrl || 'https://choice-properties-site.pages.dev').replace(/\/+$/, '');

  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold);

  // Institutional palette matching v3.0 email brand identity
  const navy = rgb(0.059, 0.169, 0.275);      // #0f2b46
  const navyDeep = rgb(0.039, 0.118, 0.200);  // #0a1e33
  const gold = rgb(0.722, 0.573, 0.290);      // #b8924a
  const emerald = rgb(0.051, 0.431, 0.306);   // #0d6e4e
  const emeraldBg = rgb(0.925, 0.969, 0.953); // #ecf7f3
  const emeraldBd = rgb(0.659, 0.855, 0.784); // #a8dac8
  const ink = rgb(0.094, 0.129, 0.169);       // #18212b
  const muted = rgb(0.369, 0.443, 0.518);     // #5e7184
  const border = rgb(0.847, 0.878, 0.914);    // #d8e0e9
  const surface = rgb(0.965, 0.976, 0.988);   // #f6f9fc
  const white = rgb(1, 1, 1);

  const W = 612;
  const H = 792;
  const left = 46;
  const right = W - 46;
  const contentW = right - left;

  // Outer fine frame
  page.drawRectangle({ x: 18, y: 18, width: W - 36, height: H - 36, borderColor: border, borderWidth: 0.75 });

  // Subtle diagonal watermark behind document content
  page.drawText(es ? 'PAGADO * OFICIAL' : 'PAID * OFFICIAL RECORD', {
    x: 112,
    y: 265,
    size: 40,
    font: bold,
    color: rgb(0.91, 0.93, 0.95),
    rotate: degrees(32),
    opacity: 0.55,
  });

  // ── Navy Masthead Banner ───────────────────────────────────────────────────
  const mastH = 88;
  page.drawRectangle({ x: 0, y: H - mastH, width: W, height: mastH, color: navy });
  page.drawRectangle({ x: 0, y: H - mastH - 3, width: W, height: 3, color: gold });

  // Geometric Choice Properties monogram emblem (clean architectural roof/C frame)
  const bx = left;
  const by = H - 62;
  page.drawRectangle({ x: bx, y: by, width: 34, height: 34, borderColor: gold, borderWidth: 1.4, color: navyDeep });
  page.drawText('CP', { x: bx + 8, y: by + 11, size: 13, font: serifBold, color: gold });

  page.drawText('CHOICE PROPERTIES', { x: bx + 45, y: H - 44, size: 14.5, font: serifBold, color: white });
  page.drawText(
    safeText(es ? 'OPERACIONES DE ARRENDAMIENTO RESIDENCIAL' : 'RESIDENTIAL LEASING OPERATIONS'),
    { x: bx + 45, y: H - 59, size: 7.2, font: bold, color: rgb(0.72, 0.80, 0.88) },
  );

  // Right masthead block
  const rightHdr = es ? 'RECIBO OFICIAL DE PAGO' : 'OFFICIAL PAYMENT RECEIPT';
  const rhw = bold.widthOfTextAtSize(rightHdr, 8.5);
  page.drawText(rightHdr, { x: right - rhw, y: H - 42, size: 8.5, font: bold, color: gold });
  const dnoW = bold.widthOfTextAtSize(displayNo, 9.5);
  page.drawText(displayNo, { x: right - dnoW, y: H - 57, size: 9.5, font: bold, color: white });
  const issTxt = safeText((es ? 'Emitido ' : 'Issued ') + formatDate(data.issuedAt, es ? 'es' : 'en'));
  const issW = regular.widthOfTextAtSize(issTxt, 6.8);
  page.drawText(issTxt, { x: right - issW, y: H - 70, size: 6.8, font: regular, color: rgb(0.72, 0.80, 0.88) });

  // ── 3-Step Confirmation Progress Bar ───────────────────────────────────────
  const barY = H - mastH - 36;
  const barH = 21;
  const stepW = contentW / 3;
  const steps = es
    ? ['1. Pago Iniciado', '2. Verificado y Registrado', '3. Recibo Oficial Emitido']
    : ['1. Payment Initiated', '2. Verified & Recorded', '3. Official Receipt Issued'];
  page.drawRectangle({ x: left, y: barY, width: contentW, height: barH, color: emeraldBg, borderColor: emeraldBd, borderWidth: 0.7 });
  steps.forEach((lbl, idx) => {
    const sx = left + idx * stepW;
    if (idx > 0) {
      page.drawLine({ start: { x: sx, y: barY }, end: { x: sx, y: barY + barH }, thickness: 0.7, color: emeraldBd });
    }
    const sl = safeText(lbl);
    const sw = bold.widthOfTextAtSize(sl, 7);
    page.drawText(sl, { x: sx + (stepW - sw) / 2, y: barY + 7.5, size: 7, font: bold, color: emerald });
  });

  // ── Hero Amount Card ───────────────────────────────────────────────────────
  const heroY = barY - 84;
  const heroH = 70;
  page.drawRectangle({ x: left, y: heroY, width: contentW, height: heroH, color: surface, borderColor: border, borderWidth: 0.9 });
  page.drawRectangle({ x: left, y: heroY, width: 4, height: heroH, color: emerald });

  page.drawText(safeText(es ? 'MONTO RECIBIDO (USD)' : 'AMOUNT RECEIVED (USD)'), { x: left + 18, y: heroY + 49, size: 7.5, font: bold, color: muted });
  page.drawText(`${fmtMoney(data.amount)}`, { x: left + 18, y: heroY + 19, size: 25, font: serifBold, color: navy });

  const kindTitle = isHolding
    ? (es ? 'Depósito de Reserva de Propiedad' : 'Property Reservation Holding Deposit')
    : (es ? 'Tarifa de Evaluación de Solicitud' : 'Residential Application Screening Fee');
  const kindSub = isHolding
    ? (es ? '100% acreditado hacia costos de mudanza al ejecutar contrato' : '100% credited toward move-in balance upon lease execution')
    : (es ? 'Activa revisión formal de verificación (24-48 horas)' : 'Activates formal verification & underwriting review (24-48 hrs)');

  const ktW = bold.widthOfTextAtSize(safeText(kindTitle), 9.5);
  page.drawText(safeText(kindTitle), { x: right - 16 - ktW, y: heroY + 43, size: 9.5, font: bold, color: navy });
  const ksW = regular.widthOfTextAtSize(safeText(kindSub), 7.2);
  page.drawText(safeText(kindSub), { x: right - 16 - ksW, y: heroY + 29, size: 7.2, font: regular, color: muted });

  // Verified badge inside hero card
  const badgeText = safeText(es ? 'VERIFICADO Y REGISTRADO' : 'CONFIRMED & RECORDED');
  const bw = bold.widthOfTextAtSize(badgeText, 6.6) + 18;
  const bx2 = right - 16 - bw;
  page.drawRectangle({ x: bx2, y: heroY + 10, width: bw, height: 14, color: emeraldBg, borderColor: emeraldBd, borderWidth: 0.7 });
  page.drawText(badgeText, { x: bx2 + 9, y: heroY + 14.2, size: 6.6, font: bold, color: emerald });

  // ── Two-Column Detail Grid ─────────────────────────────────────────────────
  let y = heroY - 22;
  const colGap = 24;
  const colW = (contentW - colGap) / 2;
  const col2X = left + colW + colGap;

  page.drawText(safeText(es ? 'DATOS DEL TITULAR Y PROPIEDAD' : 'BILLED TO & PROPERTY'), { x: left, y, size: 7.2, font: bold, color: gold });
  page.drawText(safeText(es ? 'REGISTRO DE LA TRANSACCIÓN' : 'TRANSACTION RECORD'), { x: col2X, y, size: 7.2, font: bold, color: gold });
  y -= 6;
  page.drawLine({ start: { x: left, y }, end: { x: left + colW, y }, thickness: 1, color: navy });
  page.drawLine({ start: { x: col2X, y }, end: { x: right, y }, thickness: 1, color: navy });
  y -= 15;

  const leftRows: Array<[string, string]> = [
    [es ? 'Recibido de' : 'Received From', data.tenantName],
    ...(data.tenantEmail ? [[es ? 'Correo electrónico' : 'Email Address', data.tenantEmail] as [string, string]] : []),
    [es ? 'Propiedad' : 'Property', data.propertyAddress],
    [es ? 'ID de Solicitud' : 'Application Ref.', data.applicationId],
  ];
  const rightRows: Array<[string, string]> = [
    [es ? 'Fecha confirmada' : 'Date Confirmed', formatDate(data.paidAt, es ? 'es' : 'en')],
    [es ? 'Método de pago' : 'Payment Method', data.paymentMethod || (es ? 'No registrado' : 'Not recorded')],
    [es ? 'Referencia externa' : 'External Reference', data.transactionReference || (es ? 'No proporcionada' : 'Not provided')],
    [es ? 'Moneda / Estado' : 'Currency / Status', es ? 'USD * Confirmado' : 'USD * Confirmed'],
  ];

  const maxPair = Math.max(leftRows.length, rightRows.length);
  for (let i = 0; i < maxPair; i++) {
    let rowBottom = y;
    if (leftRows[i]) {
      page.drawText(safeText(leftRows[i][0]).toUpperCase(), { x: left, y, size: 6.4, font: bold, color: muted });
      const lines = wrap(leftRows[i][1], bold, 8.6, colW - 4);
      let ly = y - 11;
      for (const ln of lines.slice(0, 2)) {
        page.drawText(ln, { x: left, y: ly, size: 8.6, font: regular, color: ink });
        ly -= 10.5;
      }
      rowBottom = Math.min(rowBottom, ly);
    }
    if (rightRows[i]) {
      page.drawText(safeText(rightRows[i][0]).toUpperCase(), { x: col2X, y, size: 6.4, font: bold, color: muted });
      const lines = wrap(rightRows[i][1], bold, 8.6, colW - 4);
      let ly = y - 11;
      for (const ln of lines.slice(0, 2)) {
        page.drawText(ln, { x: col2X, y: ly, size: 8.6, font: regular, color: ink });
        ly -= 10.5;
      }
      rowBottom = Math.min(rowBottom, ly);
    }
    y = rowBottom - 4;
    page.drawLine({ start: { x: left, y: y + 4 }, end: { x: left + colW, y: y + 4 }, thickness: 0.45, color: border });
    page.drawLine({ start: { x: col2X, y: y + 4 }, end: { x: right, y: y + 4 }, thickness: 0.45, color: border });
    y -= 9;
  }

  // ── Itemized Ledger Table ──────────────────────────────────────────────────
  y -= 4;
  page.drawText(safeText(es ? 'DESGLOSE FINANCIERO' : 'ITEMIZED PAYMENT LEDGER'), { x: left, y, size: 7.2, font: bold, color: gold });
  y -= 8;

  // Table header
  page.drawRectangle({ x: left, y: y - 16, width: contentW, height: 18, color: navy });
  page.drawText(safeText(es ? 'DESCRIPCIÓN' : 'DESCRIPTION'), { x: left + 10, y: y - 10, size: 6.8, font: bold, color: white });
  const amtHdr = safeText(es ? 'IMPORTE' : 'AMOUNT');
  page.drawText(amtHdr, { x: right - 10 - bold.widthOfTextAtSize(amtHdr, 6.8), y: y - 10, size: 6.8, font: bold, color: white });
  y -= 16;

  const items: Array<{ label: string; amount: number; accent?: boolean }> = [];
  if (!isHolding && Array.isArray(data.lineItems) && data.lineItems.length > 0) {
    for (const item of data.lineItems.slice(0, 6)) {
      const desc = `${item.name}${item.role ? ` (${item.role})` : ''}${item.note ? ` - ${item.note}` : ''}`;
      items.push({ label: desc, amount: Number(item.fee || 0) });
    }
  } else {
    items.push({
      label: isHolding
        ? (es ? `Depósito de Reserva Exclusiva - ${data.propertyAddress}` : `Exclusive Holding Deposit - ${data.propertyAddress}`)
        : (es ? 'Tarifa de Evaluación de Solicitud Residencial' : 'Residential Application Screening Fee'),
      amount: data.amount,
    });
  }

  items.forEach((it, idx) => {
    y -= 18;
    if (idx % 2 === 1) {
      page.drawRectangle({ x: left, y: y - 4, width: contentW, height: 18, color: surface });
    }
    page.drawText(safeText(it.label).slice(0, 74), { x: left + 10, y: y + 2, size: 8.3, font: regular, color: ink });
    const aStr = fmtMoney(it.amount);
    page.drawText(aStr, { x: right - 10 - bold.widthOfTextAtSize(aStr, 8.3), y: y + 2, size: 8.3, font: regular, color: ink });
    page.drawLine({ start: { x: left, y: y - 4 }, end: { x: right, y: y - 4 }, thickness: 0.45, color: border });
  });

  if (!isHolding && data.creditApplied) {
    y -= 18;
    page.drawRectangle({ x: left, y: y - 4, width: contentW, height: 18, color: emeraldBg });
    page.drawText(safeText(es ? 'Crédito de Solicitud Aplicado' : 'Application Credit Applied'), { x: left + 10, y: y + 2, size: 8.2, font: bold, color: emerald });
    const cStr = '-' + fmtMoney(data.amount);
    page.drawText(cStr, { x: right - 10 - bold.widthOfTextAtSize(cStr, 8.2), y: y + 2, size: 8.2, font: bold, color: emerald });
  }

  // Total Paid Row
  y -= 22;
  page.drawRectangle({ x: left, y: y - 5, width: contentW, height: 22, color: rgb(0.933, 0.953, 0.976), borderColor: navy, borderWidth: 0.7 });
  page.drawText(safeText(es ? 'TOTAL PAGADO Y CONFIRMADO' : 'TOTAL PAID & CONFIRMED'), { x: left + 10, y: y + 2.5, size: 8.3, font: bold, color: navy });
  const totStr = `${fmtMoney(data.amount)} USD`;
  page.drawText(totStr, { x: right - 10 - bold.widthOfTextAtSize(totStr, 9.5), y: y + 2, size: 9.5, font: bold, color: navy });

  // ── Smart Context Policy Box ───────────────────────────────────────────────
  y -= 20;
  const ctxLines: string[] = [];
  let ctxTitle = '';
  if (isHolding) {
    ctxTitle = es ? 'RESUMEN DE RESERVA Y CRÉDITO DE MUDANZA' : 'RESERVATION & MOVE-IN CREDIT SUMMARY';
    const gross = Number(data.moveInCosts || 0) || (Number(data.monthlyRent || 0) + Number(data.securityDeposit || 0));
    if (gross > 0) {
      const rem = Math.max(0, Math.round((gross - data.amount) * 100) / 100);
      ctxLines.push(es
        ? `Total estimado de mudanza: ${fmtMoney(gross)}  |  Crédito aplicado: -${fmtMoney(data.amount)}  |  Saldo estimado restante: ${fmtMoney(rem)}`
        : `Estimated move-in total: ${fmtMoney(gross)}  |  Holding credit: -${fmtMoney(data.amount)}  |  Est. remaining balance: ${fmtMoney(rem)}`);
    }
    const days = data.holdingPeriodDays || 7;
    ctxLines.push(es
      ? `Reserva exclusiva: ${days} días (7-14 días conforme a política). 100% acreditado al contrato.`
      : `Exclusive hold window: ${days} days (per 7-14 day policy). 100% credited toward move-in upon lease execution.`);
    ctxLines.push(es
      ? 'Política escalonada de reembolso: <=24h reembolso total | 24-48h parcial | >48h generalmente no reembolsable (con excepciones y Garantía de Protección al Inquilino).'
      : 'Tiered refund policy: <=24h full refund | 24-48h partial review | >48h generally non-refundable (subject to policy exceptions & Tenant Protection Guarantee).');
  } else {
    ctxTitle = es ? 'PRÓXIMOS PASOS Y POLÍTICA DE SOLICITUD' : 'WHAT HAPPENS NEXT & APPLICATION POLICY';
    ctxLines.push(es
      ? 'Su tarifa ha sido confirmada. La revisión formal de verificación (24-48 horas) se encuentra activa.'
      : 'Your screening fee is confirmed. Formal verification and underwriting review (24-48 hours) is now active.');
    ctxLines.push(es
      ? 'No reembolsable una vez iniciada la revisión. Si no es aprobada, puede recibir hasta 2 créditos reutilizables (30 días) según la Política de Créditos.'
      : 'Non-refundable once active review begins. Paid applications not approved qualify for 2 reusable application credits (30-day expiry) per our Credit Policy.');
  }
  if (data.jurisdictionNote) ctxLines.push(data.jurisdictionNote);

  const wrappedCtx: string[] = [];
  for (const rawL of ctxLines) {
    wrappedCtx.push(...wrap(rawL, regular, 7.3, contentW - 26));
  }
  const boxH = 24 + wrappedCtx.length * 10.2;
  const boxTop = Math.max(y, 175 + boxH);
  const boxY = y - boxH;
  if (boxY > 118) {
    page.drawRectangle({ x: left, y: boxY, width: contentW, height: boxH, color: surface, borderColor: border, borderWidth: 0.7 });
    page.drawRectangle({ x: left, y: boxY, width: 3, height: boxH, color: gold });
    page.drawText(safeText(ctxTitle), { x: left + 12, y: y - 13, size: 6.9, font: bold, color: navy });
    let cy = y - 24;
    for (const ln of wrappedCtx) {
      page.drawText(ln, { x: left + 12, y: cy, size: 7.3, font: regular, color: ink });
      cy -= 10.2;
    }
    void boxTop;
  }

  // ── Refined Official Seal & Verification Footer ────────────────────────────
  const sealX = right - 54;
  const sealY = 92;
  page.drawCircle({ x: sealX, y: sealY, size: 39, borderColor: navy, borderWidth: 1.4, color: white });
  page.drawCircle({ x: sealX, y: sealY, size: 33.5, borderColor: gold, borderWidth: 0.9 });
  page.drawCircle({ x: sealX, y: sealY, size: 29, borderColor: emeraldBd, borderWidth: 0.5 });
  const s1 = 'CHOICE PROPERTIES';
  page.drawText(s1, { x: sealX - bold.widthOfTextAtSize(s1, 4.7) / 2, y: sealY + 13, size: 4.7, font: bold, color: navy });
  const s2 = es ? 'VERIFICADO' : 'VERIFIED';
  page.drawText(s2, { x: sealX - bold.widthOfTextAtSize(s2, 7.6) / 2, y: sealY - 2, size: 7.6, font: bold, color: emerald });
  const s3 = es ? 'RECIBO OFICIAL' : 'OFFICIAL RECORD';
  page.drawText(s3, { x: sealX - bold.widthOfTextAtSize(s3, 4.4) / 2, y: sealY - 12, size: 4.4, font: bold, color: gold });

  // Ledger confirmation block left of seal
  page.drawText(safeText(es ? 'AUTENTICIDAD DEL REGISTRO' : 'LEDGER AUTHENTICITY & VERIFICATION'), { x: left, y: 112, size: 6.8, font: bold, color: navy });
  page.drawText(
    safeText(es
      ? 'Este documento confirma que el pago indicado fue registrado en el libro oficial de Choice Properties.'
      : 'This official receipt confirms the payment above is recorded on the Choice Properties ledger.'),
    { x: left, y: 100, size: 7.2, font: regular, color: ink },
  );
  page.drawText(safeText(`Ledger ID: ${data.receiptNumber}`), { x: left, y: 86, size: 6.6, font: regular, color: muted });
  page.drawText(safeText(`Portal: ${siteBase}/tenant/portal.html?app_id=${data.applicationId}`), { x: left, y: 74, size: 6.6, font: regular, color: muted });
  page.drawText(
    safeText(es
      ? `Políticas: ${siteBase}/rental-application-policy.html  *  ${siteBase}/holding-deposit-policy.html`
      : `Policies: ${siteBase}/rental-application-policy.html  *  ${siteBase}/holding-deposit-policy.html`),
    { x: left, y: 62, size: 6.2, font: regular, color: muted },
  );

  // Bottom bar
  page.drawLine({ start: { x: left, y: 44 }, end: { x: right, y: 44 }, thickness: 0.7, color: border });
  page.drawText(safeText(`Choice Properties  *  ${displayNo}`), { x: left, y: 31, size: 6.7, font: bold, color: navy });
  const ftR = safeText(es ? `Generado ${formatDate(data.issuedAt, 'es')}` : `Generated ${formatDate(data.issuedAt, 'en')}`);
  page.drawText(ftR, { x: right - regular.widthOfTextAtSize(ftR, 6.7), y: 31, size: 6.7, font: regular, color: muted });

  return await pdf.save();
}
