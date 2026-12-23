// Choice Properties — Institutional Document Kit (doc-kit.ts)
// Shared executive PDF design system (Navy #0f2b46, Gold #b8924a, Emerald #0d6e4e)
// using npm:pdf-lib@1.17.1 + Project Nayuki QR generator + SHA-256 registry helpers.

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from 'npm:pdf-lib@1.17.1';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { generateQR } from './qr-code.ts';
import { getSiteUrl } from './config.ts';

export const PAGE_W = 612;
export const PAGE_H = 792;
export const MARGIN = 44;
export const CONTENT_W = PAGE_W - MARGIN * 2;
export const FOOTER_GUARD = 58;

export const PALETTE = {
  navy:      rgb(0.059, 0.169, 0.275), // #0f2b46
  navyDeep:  rgb(0.039, 0.118, 0.200), // #0a1e33
  midNavy:   rgb(0.098, 0.231, 0.361), // #193b5c
  gold:      rgb(0.722, 0.573, 0.290), // #b8924a
  goldLight: rgb(0.937, 0.875, 0.745), // #efdfbe
  goldBg:    rgb(0.992, 0.976, 0.941), // #fdf9f0
  emerald:   rgb(0.051, 0.431, 0.306), // #0d6e4e
  emeraldBg: rgb(0.929, 0.980, 0.957), // #ecf9f4
  emeraldBd: rgb(0.659, 0.855, 0.784), // #a8dac8
  amber:     rgb(0.706, 0.325, 0.035), // #b45309
  amberBg:   rgb(1.000, 0.984, 0.922), // #fffbeb
  amberBd:   rgb(0.953, 0.784, 0.420), // #f3c86b
  red:       rgb(0.600, 0.106, 0.106), // #991b1b
  redBg:     rgb(0.996, 0.949, 0.949), // #fef2f2
  redBd:     rgb(0.965, 0.671, 0.671), // #f6abab
  ink:       rgb(0.094, 0.129, 0.169), // #18212b
  muted:     rgb(0.369, 0.443, 0.518), // #5e7184
  border:    rgb(0.847, 0.878, 0.914), // #d8e0e9
  surface:   rgb(0.969, 0.980, 0.992), // #f7fafc
  white:     rgb(1, 1, 1),
  black:     rgb(0, 0, 0),
};

export interface DocFonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  serifBold: PDFFont;
  mono: PDFFont;
}

export interface DocCursor {
  pdf: PDFDocument;
  page: PDFPage;
  y: number;
  fonts: DocFonts;
  docNumber: string;
  docTitle: string;
  division: string;
  issuedAt: string;
  locale: 'en' | 'es';
}

const WINANSI_EXTRA = new Set([
  0x20AC, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6,
  0x2030, 0x0160, 0x2039, 0x0152, 0x017D, 0x2018, 0x2019, 0x201C,
  0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A,
  0x0153, 0x017E, 0x0178,
]);

/** WinAnsi sanitizer that preserves Spanish accents (áéíóúñü¿¡ÁÉÍÓÚÑÜ) */
export function safeText(val: unknown): string {
  const pre = String(val ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/[\u2713\u2714]/g, '[OK]')
    .replace(/\u2022/g, '*')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\t]+/g, ' ');
  let out = '';
  for (const ch of pre) {
    const code = ch.charCodeAt(0);
    if (
      (code >= 0x20 && code <= 0x7E) ||
      (code >= 0xA0 && code <= 0xFF) ||
      WINANSI_EXTRA.has(code)
    ) {
      out += ch;
    }
  }
  return out;
}

export function fmtMoney(val: unknown): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '$0.00';
  const sign = n < 0 ? '-' : '';
  return sign + '$' + Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function fmtDate(val: unknown, locale: 'en' | 'es' = 'en', withTime = false): string {
  if (!val) return '-';
  const d = new Date(String(val));
  if (Number.isNaN(d.getTime())) return safeText(val);
  if (withTime) {
    return d.toLocaleString(locale === 'es' ? 'es-US' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
    }) + ' UTC';
  }
  return d.toLocaleDateString(locale === 'es' ? 'es-US' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function maskDisplayName(name: string | null | undefined): string {
  const clean = String(name || '').trim();
  if (!clean) return 'Verified Party';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase() + '.';
  return `${parts[0]} ${parts[parts.length - 1].slice(0, 1).toUpperCase()}.`;
}

export function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const paras = String(text ?? '').split('\n');
  const out: string[] = [];
  for (const para of paras) {
    const cleaned = safeText(para);
    if (!cleaned.trim()) {
      out.push('');
      continue;
    }
    const words = cleaned.split(/\s+/).filter(Boolean);
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (cur && font.widthOfTextAtSize(cand, size) > maxWidth) {
        out.push(cur);
        cur = w;
      } else {
        cur = cand;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length ? out : [''];
}

export function generateQrVerifyToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildDocNumber(code: string, refId?: string | null): string {
  const year = new Date().getUTCFullYear();
  const cleanCode = String(code || 'DOC').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const tail = String(refId || '').replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase() ||
    Math.random().toString(36).slice(2, 8).toUpperCase();
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `CP-${cleanCode}-${year}-${tail}-${rand}`;
}

export async function createDocSession(opts: {
  docNumber: string;
  docTitle: string;
  subtitle?: string;
  division?: string;
  issuedAt?: string;
  locale?: 'en' | 'es';
  badgeText?: string;
  badgeTone?: 'emerald' | 'gold' | 'amber' | 'red';
}): Promise<DocCursor> {
  const pdf = await PDFDocument.create();
  const fonts: DocFonts = {
    regular:   await pdf.embedFont(StandardFonts.Helvetica),
    bold:      await pdf.embedFont(StandardFonts.HelveticaBold),
    italic:    await pdf.embedFont(StandardFonts.HelveticaOblique),
    serifBold: await pdf.embedFont(StandardFonts.TimesRomanBold),
    mono:      await pdf.embedFont(StandardFonts.Courier),
  };
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const locale = opts.locale === 'es' ? 'es' : 'en';
  const issuedAt = opts.issuedAt || new Date().toISOString();
  const division = opts.division || (locale === 'es'
    ? 'OPERACIONES DE ARRENDAMIENTO RESIDENCIAL'
    : 'RESIDENTIAL LEASING OPERATIONS');

  const cursor: DocCursor = {
    pdf,
    page,
    y: PAGE_H - 110,
    fonts,
    docNumber: opts.docNumber,
    docTitle: opts.docTitle,
    division,
    issuedAt,
    locale,
  };

  drawMasthead(cursor, {
    subtitle: opts.subtitle,
    badgeText: opts.badgeText,
    badgeTone: opts.badgeTone,
  });

  return cursor;
}

export function drawMasthead(
  c: DocCursor,
  opts?: {
    continuation?: boolean;
    subtitle?: string;
    badgeText?: string;
    badgeTone?: 'emerald' | 'gold' | 'amber' | 'red';
  },
): void {
  const { page, fonts } = c;
  const cont = Boolean(opts?.continuation);
  const mastH = cont ? 58 : 86;

  // Fine outer frame
  page.drawRectangle({
    x: 18,
    y: 18,
    width: PAGE_W - 36,
    height: PAGE_H - 36,
    borderColor: PALETTE.border,
    borderWidth: 0.75,
  });

  // Navy Masthead + Gold trim
  page.drawRectangle({ x: 0, y: PAGE_H - mastH, width: PAGE_W, height: mastH, color: PALETTE.navy });
  page.drawRectangle({ x: 0, y: PAGE_H - mastH - 3, width: PAGE_W, height: 3, color: PALETTE.gold });

  if (cont) {
    page.drawText(safeText(`CHOICE PROPERTIES  |  ${c.docTitle.toUpperCase()}`), {
      x: MARGIN,
      y: PAGE_H - 27,
      size: 10.5,
      font: fonts.bold,
      color: PALETTE.white,
    });
    page.drawText(safeText(`${c.docNumber}  *  ${c.locale === 'es' ? 'Continuación' : 'Continued'}`), {
      x: MARGIN,
      y: PAGE_H - 42,
      size: 7.5,
      font: fonts.regular,
      color: PALETTE.goldLight,
    });
    c.y = PAGE_H - mastH - 22;
    return;
  }

  // Geometric CP monogram
  const bx = MARGIN;
  const by = PAGE_H - 61;
  page.drawRectangle({
    x: bx,
    y: by,
    width: 34,
    height: 34,
    borderColor: PALETTE.gold,
    borderWidth: 1.4,
    color: PALETTE.navyDeep,
  });
  page.drawText('CP', { x: bx + 8, y: by + 11, size: 13, font: fonts.serifBold, color: PALETTE.gold });

  page.drawText('CHOICE PROPERTIES', {
    x: bx + 44,
    y: PAGE_H - 42,
    size: 14.5,
    font: fonts.serifBold,
    color: PALETTE.white,
  });
  page.drawText(safeText(c.division), {
    x: bx + 44,
    y: PAGE_H - 57,
    size: 7.2,
    font: fonts.bold,
    color: rgb(0.72, 0.80, 0.88),
  });

  const titleTxt = safeText(c.docTitle.toUpperCase());
  const tW = fonts.bold.widthOfTextAtSize(titleTxt, 8.2);
  page.drawText(titleTxt, {
    x: PAGE_W - MARGIN - tW,
    y: PAGE_H - 36,
    size: 8.2,
    font: fonts.bold,
    color: PALETTE.gold,
  });

  const docNoTxt = safeText(c.docNumber);
  const dW = fonts.bold.widthOfTextAtSize(docNoTxt, 9.2);
  page.drawText(docNoTxt, {
    x: PAGE_W - MARGIN - dW,
    y: PAGE_H - 50,
    size: 9.2,
    font: fonts.bold,
    color: PALETTE.white,
  });

  const issTxt = safeText((c.locale === 'es' ? 'Emitido ' : 'Issued ') + fmtDate(c.issuedAt, c.locale, true));
  const iW = fonts.regular.widthOfTextAtSize(issTxt, 6.8);
  page.drawText(issTxt, {
    x: PAGE_W - MARGIN - iW,
    y: PAGE_H - 64,
    size: 6.8,
    font: fonts.regular,
    color: rgb(0.72, 0.80, 0.88),
  });

  c.y = PAGE_H - mastH - 22;

  if (opts?.subtitle || opts?.badgeText) {
    if (opts.subtitle) {
      page.drawText(safeText(opts.subtitle), {
        x: MARGIN,
        y: c.y,
        size: 13.5,
        font: fonts.serifBold,
        color: PALETTE.navy,
      });
    }
    if (opts.badgeText) {
      const bTxt = safeText(opts.badgeText);
      const bw = fonts.bold.widthOfTextAtSize(bTxt, 7) + 16;
      const tone = opts.badgeTone || 'emerald';
      const fill = tone === 'red' ? PALETTE.redBg : tone === 'amber' ? PALETTE.amberBg : tone === 'gold' ? PALETTE.goldBg : PALETTE.emeraldBg;
      const stroke = tone === 'red' ? PALETTE.redBd : tone === 'amber' ? PALETTE.amberBd : tone === 'gold' ? PALETTE.gold : PALETTE.emeraldBd;
      const fg = tone === 'red' ? PALETTE.red : tone === 'amber' ? PALETTE.amber : tone === 'gold' ? PALETTE.navy : PALETTE.emerald;
      page.drawRectangle({
        x: PAGE_W - MARGIN - bw,
        y: c.y - 4,
        width: bw,
        height: 16,
        color: fill,
        borderColor: stroke,
        borderWidth: 0.7,
      });
      page.drawText(bTxt, {
        x: PAGE_W - MARGIN - bw + 8,
        y: c.y + 1,
        size: 7,
        font: fonts.bold,
        color: fg,
      });
    }
    c.y -= 20;
  }
}

export function ensureSpace(c: DocCursor, neededHeight: number): void {
  if (c.y - neededHeight < FOOTER_GUARD) {
    c.page = c.pdf.addPage([PAGE_W, PAGE_H]);
    drawMasthead(c, { continuation: true });
  }
}

export function drawSectionHeading(c: DocCursor, title: string): void {
  ensureSpace(c, 26);
  c.page.drawText(safeText(title).toUpperCase(), {
    x: MARGIN,
    y: c.y,
    size: 8.2,
    font: c.fonts.bold,
    color: PALETTE.gold,
  });
  c.page.drawLine({
    start: { x: MARGIN, y: c.y - 5 },
    end: { x: PAGE_W - MARGIN, y: c.y - 5 },
    thickness: 0.9,
    color: PALETTE.navy,
  });
  c.y -= 17;
}

export function drawParagraph(
  c: DocCursor,
  text: string,
  opts?: { size?: number; color?: RGB; bold?: boolean; lineHeight?: number; indent?: number },
): void {
  const size = opts?.size ?? 9.2;
  const lineHeight = opts?.lineHeight ?? size * 1.42;
  const indent = opts?.indent ?? 0;
  const font = opts?.bold ? c.fonts.bold : c.fonts.regular;
  const color = opts?.color ?? PALETTE.ink;
  const lines = wrapText(text, font, size, CONTENT_W - indent);
  for (const ln of lines) {
    ensureSpace(c, lineHeight + 4);
    if (ln) {
      c.page.drawText(ln, { x: MARGIN + indent, y: c.y, size, font, color });
    }
    c.y -= lineHeight;
  }
  c.y -= 4;
}

export function drawBulletList(c: DocCursor, items: string[], size = 9): void {
  const lineHeight = size * 1.42;
  for (const item of items) {
    const lines = wrapText(item, c.fonts.regular, size, CONTENT_W - 18);
    ensureSpace(c, lines.length * lineHeight + 4);
    c.page.drawText('*', { x: MARGIN + 4, y: c.y, size, font: c.fonts.bold, color: PALETTE.gold });
    for (const ln of lines) {
      c.page.drawText(ln, { x: MARGIN + 16, y: c.y, size, font: c.fonts.regular, color: PALETTE.ink });
      c.y -= lineHeight;
    }
    c.y -= 2;
  }
  c.y -= 4;
}

export function drawKeyValueGrid(
  c: DocCursor,
  leftPairs: Array<[string, string]>,
  rightPairs: Array<[string, string]> = [],
): void {
  const colGap = 20;
  const twoCols = rightPairs.length > 0;
  const colW = twoCols ? (CONTENT_W - colGap) / 2 : CONTENT_W;
  const col2X = MARGIN + colW + colGap;
  const maxRows = Math.max(leftPairs.length, rightPairs.length);

  for (let i = 0; i < maxRows; i++) {
    const L = leftPairs[i];
    const R = rightPairs[i];
    const lLines = L ? wrapText(L[1] || '-', c.fonts.regular, 8.8, colW - 6).slice(0, 3) : [];
    const rLines = R ? wrapText(R[1] || '-', c.fonts.regular, 8.8, colW - 6).slice(0, 3) : [];
    const rowLines = Math.max(lLines.length, rLines.length, 1);
    const rowH = 14 + rowLines * 10.8 + 6;
    ensureSpace(c, rowH);

    if (L) {
      c.page.drawText(safeText(L[0]).toUpperCase(), {
        x: MARGIN,
        y: c.y,
        size: 6.5,
        font: c.fonts.bold,
        color: PALETTE.muted,
      });
      lLines.forEach((ln, idx) => {
        c.page.drawText(ln, {
          x: MARGIN,
          y: c.y - 11 - idx * 10.8,
          size: 8.8,
          font: c.fonts.regular,
          color: PALETTE.ink,
        });
      });
    }
    if (R) {
      c.page.drawText(safeText(R[0]).toUpperCase(), {
        x: col2X,
        y: c.y,
        size: 6.5,
        font: c.fonts.bold,
        color: PALETTE.muted,
      });
      rLines.forEach((ln, idx) => {
        c.page.drawText(ln, {
          x: col2X,
          y: c.y - 11 - idx * 10.8,
          size: 8.8,
          font: c.fonts.regular,
          color: PALETTE.ink,
        });
      });
    }

    const bottomY = c.y - 11 - rowLines * 10.8;
    c.page.drawLine({
      start: { x: MARGIN, y: bottomY + 3 },
      end: { x: MARGIN + colW, y: bottomY + 3 },
      thickness: 0.45,
      color: PALETTE.border,
    });
    if (twoCols) {
      c.page.drawLine({
        start: { x: col2X, y: bottomY + 3 },
        end: { x: PAGE_W - MARGIN, y: bottomY + 3 },
        thickness: 0.45,
        color: PALETTE.border,
      });
    }
    c.y = bottomY - 7;
  }
  c.y -= 4;
}

export interface TableColumn {
  header: string;
  width: number;
  align?: 'left' | 'right';
}

export function drawTable(
  c: DocCursor,
  columns: TableColumn[],
  rows: string[][],
  opts?: { highlightLastRow?: boolean },
): void {
  const colXs: number[] = [];
  let curX = MARGIN;
  for (const col of columns) {
    colXs.push(curX);
    curX += col.width;
  }

  const drawHeader = () => {
    ensureSpace(c, 24);
    c.page.drawRectangle({
      x: MARGIN,
      y: c.y - 16,
      width: CONTENT_W,
      height: 18,
      color: PALETTE.navy,
    });
    columns.forEach((col, i) => {
      const hTxt = safeText(col.header).toUpperCase();
      if (col.align === 'right') {
        const w = c.fonts.bold.widthOfTextAtSize(hTxt, 6.8);
        c.page.drawText(hTxt, { x: colXs[i] + col.width - 8 - w, y: c.y - 10, size: 6.8, font: c.fonts.bold, color: PALETTE.white });
      } else {
        c.page.drawText(hTxt, { x: colXs[i] + 8, y: c.y - 10, size: 6.8, font: c.fonts.bold, color: PALETTE.white });
      }
    });
    c.y -= 16;
  };

  drawHeader();

  rows.forEach((row, rIdx) => {
    const wrappedCells = columns.map((col, i) =>
      wrapText(row[i] ?? '', c.fonts.regular, 8.2, Math.max(24, col.width - 14)).slice(0, 4)
    );
    const maxLines = Math.max(...wrappedCells.map((x) => x.length), 1);
    const rowH = Math.max(19, maxLines * 10.5 + 8);
    if (c.y - rowH < FOOTER_GUARD) {
      c.page = c.pdf.addPage([PAGE_W, PAGE_H]);
      drawMasthead(c, { continuation: true });
      drawHeader();
    }

    const isTotal = Boolean(opts?.highlightLastRow && rIdx === rows.length - 1);
    const bg = isTotal
      ? rgb(0.925, 0.949, 0.976)
      : (rIdx % 2 === 1 ? PALETTE.surface : PALETTE.white);

    c.page.drawRectangle({
      x: MARGIN,
      y: c.y - rowH,
      width: CONTENT_W,
      height: rowH,
      color: bg,
      borderColor: isTotal ? PALETTE.navy : PALETTE.border,
      borderWidth: isTotal ? 0.7 : 0.45,
    });

    columns.forEach((col, i) => {
      const f = isTotal ? c.fonts.bold : c.fonts.regular;
      const clr = isTotal ? PALETTE.navy : PALETTE.ink;
      const lines = wrappedCells[i];
      lines.forEach((ln, lIdx) => {
        const ty = c.y - 12 - lIdx * 10.5;
        if (col.align === 'right') {
          const w = f.widthOfTextAtSize(ln, 8.2);
          c.page.drawText(ln, { x: colXs[i] + col.width - 8 - w, y: ty, size: 8.2, font: f, color: clr });
        } else {
          c.page.drawText(ln, { x: colXs[i] + 8, y: ty, size: 8.2, font: f, color: clr });
        }
      });
    });

    c.y -= rowH;
  });
  c.y -= 10;
}

export function drawCallout(
  c: DocCursor,
  title: string,
  lines: string[],
  tone: 'navy' | 'emerald' | 'amber' | 'red' | 'gold' = 'navy',
): void {
  const wrapped: string[] = [];
  for (const raw of lines) {
    wrapped.push(...wrapText(raw, c.fonts.regular, 8.1, CONTENT_W - 24));
  }
  const boxH = 24 + wrapped.length * 11 + 6;
  ensureSpace(c, boxH + 6);

  const bg = tone === 'emerald'
    ? PALETTE.emeraldBg
    : tone === 'amber'
    ? PALETTE.amberBg
    : tone === 'red'
    ? PALETTE.redBg
    : tone === 'gold'
    ? PALETTE.goldBg
    : PALETTE.surface;
  const bd = tone === 'emerald'
    ? PALETTE.emeraldBd
    : tone === 'amber'
    ? PALETTE.amberBd
    : tone === 'red'
    ? PALETTE.redBd
    : tone === 'gold'
    ? PALETTE.gold
    : PALETTE.border;
  const accent = tone === 'emerald'
    ? PALETTE.emerald
    : tone === 'amber'
    ? PALETTE.amber
    : tone === 'red'
    ? PALETTE.red
    : tone === 'gold'
    ? PALETTE.gold
    : PALETTE.navy;

  c.page.drawRectangle({
    x: MARGIN,
    y: c.y - boxH,
    width: CONTENT_W,
    height: boxH,
    color: bg,
    borderColor: bd,
    borderWidth: 0.75,
  });
  c.page.drawRectangle({ x: MARGIN, y: c.y - boxH, width: 3.5, height: boxH, color: accent });
  c.page.drawText(safeText(title).toUpperCase(), {
    x: MARGIN + 12,
    y: c.y - 14,
    size: 7.4,
    font: c.fonts.bold,
    color: accent,
  });
  let cy = c.y - 26;
  for (const ln of wrapped) {
    c.page.drawText(ln, { x: MARGIN + 12, y: cy, size: 8.1, font: c.fonts.regular, color: PALETTE.ink });
    cy -= 11;
  }
  c.y -= boxH + 10;
}

export function drawQrVerifyCard(
  c: DocCursor,
  qrVerifyToken: string,
  siteUrl?: string | null,
): void {
  const base = (siteUrl || getSiteUrl()).replace(/\/+$/, '');
  const verifyUrl = `${base}/verify-lease.html?t=${encodeURIComponent(qrVerifyToken)}`;
  try {
    const qr = generateQR(verifyUrl, 'M');
    const modSize = 2.2;
    const qrPx = qr.size * modSize;
    const pad = 8;
    const qrFrame = qrPx + pad * 2;
    const cardH = Math.max(qrFrame + 16, 88);
    ensureSpace(c, cardH + 10);

    const cardBottom = c.y - cardH;
    c.page.drawRectangle({
      x: MARGIN,
      y: cardBottom,
      width: CONTENT_W,
      height: cardH,
      color: PALETTE.surface,
      borderColor: PALETTE.gold,
      borderWidth: 0.9,
    });

    const qfx = MARGIN + 10;
    const qfy = cardBottom + (cardH - qrFrame) / 2;
    c.page.drawRectangle({
      x: qfx,
      y: qfy,
      width: qrFrame,
      height: qrFrame,
      color: PALETTE.white,
      borderColor: PALETTE.border,
      borderWidth: 0.6,
    });
    const qx = qfx + pad;
    const qy = qfy + pad;
    for (let yy = 0; yy < qr.size; yy++) {
      for (let xx = 0; xx < qr.size; xx++) {
        if (qr.modules[yy][xx]) {
          c.page.drawRectangle({
            x: qx + xx * modSize,
            y: qy + (qr.size - 1 - yy) * modSize,
            width: modSize,
            height: modSize,
            color: PALETTE.black,
          });
        }
      }
    }

    const ix = qfx + qrFrame + 14;
    const itop = cardBottom + cardH - 16;
    c.page.drawRectangle({
      x: ix,
      y: itop - 4,
      width: 112,
      height: 13,
      color: PALETTE.emeraldBg,
      borderColor: PALETTE.emeraldBd,
      borderWidth: 0.5,
    });
    c.page.drawText(c.locale === 'es' ? 'VERIFICACIÓN OFICIAL QR' : 'OFFICIAL QR VERIFICATION', {
      x: ix + 6,
      y: itop,
      size: 6.4,
      font: c.fonts.bold,
      color: PALETTE.emerald,
    });
    c.page.drawText(
      safeText(c.locale === 'es'
        ? 'Escanee este código o visite la URL para verificar la autenticidad e integridad SHA-256:'
        : 'Scan with any camera or visit the link below to verify authenticity & SHA-256 integrity:'),
      { x: ix, y: itop - 19, size: 7.7, font: c.fonts.bold, color: PALETTE.navy },
    );
    const urlLines = wrapText(verifyUrl, c.fonts.mono, 6.8, CONTENT_W - (ix - MARGIN) - 10).slice(0, 2);
    urlLines.forEach((ul, idx) => {
      c.page.drawText(ul, { x: ix, y: itop - 32 - idx * 9.5, size: 6.8, font: c.fonts.mono, color: PALETTE.midNavy });
    });
    c.page.drawText(
      safeText(`Document Ref: ${c.docNumber}`),
      { x: ix, y: cardBottom + 10, size: 7, font: c.fonts.regular, color: PALETTE.muted },
    );
    c.y = cardBottom - 10;
  } catch (e) {
    console.warn('[doc-kit] QR render skipped:', (e as Error).message);
  }
}

export async function finalizeDocPdf(c: DocCursor): Promise<{ bytes: Uint8Array; sha256: string; pageCount: number }> {
  const pages = c.pdf.getPages();
  const total = pages.length;
  for (let i = 0; i < total; i++) {
    const p = pages[i];
    p.drawLine({
      start: { x: MARGIN, y: 42 },
      end: { x: PAGE_W - MARGIN, y: 42 },
      thickness: 0.65,
      color: PALETTE.border,
    });
    p.drawText(safeText(`Choice Properties  *  ${c.docNumber}`), {
      x: MARGIN,
      y: 28,
      size: 6.8,
      font: c.fonts.bold,
      color: PALETTE.navy,
    });
    const pgLabel = safeText(c.locale === 'es' ? `Página ${i + 1} de ${total}` : `Page ${i + 1} of ${total}`);
    const pw = c.fonts.regular.widthOfTextAtSize(pgLabel, 6.8);
    p.drawText(pgLabel, {
      x: PAGE_W - MARGIN - pw,
      y: 28,
      size: 6.8,
      font: c.fonts.regular,
      color: PALETTE.muted,
    });
  }
  const bytes = await c.pdf.save();
  const sha256 = await sha256Hex(bytes);
  return { bytes, sha256, pageCount: total };
}

export async function registerIssuedDocument(
  supabase: SupabaseClient,
  params: {
    appId?: string | null;
    applicationId?: string | null;
    leaseId?: string | null;
    landlordId?: string | null;
    propertyId?: string | null;
    recipientName?: string | null;
    recipientEmail?: string | null;
    propertyAddress?: string | null;
    docKind: string;
    noticeSubtype?: string | null;
    docNumber: string;
    title: string;
    locale?: 'en' | 'es';
    storageBucket?: string;
    storagePath: string;
    sha256: string;
    sizeBytes: number;
    qrVerifyToken?: string | null;
    summary?: Record<string, unknown>;
    issuedAt?: string;
    issuedBy?: string | null;
    supersedePriorSameKind?: boolean;
  },
): Promise<{ id: string; doc_number: string; qr_verify_token: string | null } | null> {
  try {
    if (params.supersedePriorSameKind && params.appId) {
      let supQ = supabase
        .from('issued_documents')
        .update({ status: 'superseded' })
        .eq('app_id', params.appId)
        .eq('doc_kind', params.docKind)
        .eq('status', 'issued');
      if (params.noticeSubtype) supQ = supQ.eq('notice_subtype', params.noticeSubtype);
      await supQ;
    }

    const { data, error } = await supabase
      .from('issued_documents')
      .insert({
        app_id: params.appId || null,
        application_id: params.applicationId || null,
        lease_id: params.leaseId || null,
        landlord_id: params.landlordId || null,
        property_id: params.propertyId || null,
        recipient_name: params.recipientName || null,
        recipient_email: params.recipientEmail || null,
        property_address: params.propertyAddress || null,
        doc_kind: params.docKind,
        notice_subtype: params.noticeSubtype || null,
        doc_number: params.docNumber,
        title: params.title,
        locale: params.locale === 'es' ? 'es' : 'en',
        storage_bucket: params.storageBucket || 'lease-pdfs',
        storage_path: params.storagePath,
        sha256: params.sha256,
        size_bytes: params.sizeBytes,
        qr_verify_token: params.qrVerifyToken || null,
        status: 'issued',
        summary: params.summary || {},
        issued_at: params.issuedAt || new Date().toISOString(),
        issued_by: params.issuedBy || null,
      })
      .select('id, doc_number, qr_verify_token')
      .single();

    if (error) {
      console.warn('[doc-kit] registerIssuedDocument non-fatal:', error.message);
      return null;
    }
    return data as { id: string; doc_number: string; qr_verify_token: string | null };
  } catch (e) {
    console.warn('[doc-kit] registerIssuedDocument exception:', (e as Error).message);
    return null;
  }
}

export function buildInstitutionalDocEmailHtml(opts: {
  recipientName: string;
  docTitle: string;
  docNumber: string;
  propertyAddress?: string | null;
  appId?: string | null;
  summaryText: string;
  portalUrl?: string | null;
  verifyUrl?: string | null;
  locale?: 'en' | 'es';
}): string {
  const es = opts.locale === 'es';
  const safeName = safeText(opts.recipientName || (es ? 'Estimado/a cliente' : 'Valued Resident')).replace(/[&<>"]/g, '');
  const esc = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  return `<!DOCTYPE html><html lang="${es ? 'es' : 'en'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#18212b;">
    <div style="max-width:600px;margin:0 auto;padding:24px 20px;">
      <div style="border-bottom:2px solid #b8924a;padding-bottom:10px;margin-bottom:18px;">
        <div style="font-size:15px;font-weight:700;color:#0f2b46;letter-spacing:0.3px;">CHOICE PROPERTIES</div>
        <div style="font-size:11.5px;color:#5e7184;">${es ? 'Operaciones de Arrendamiento Residencial' : 'Residential Leasing Operations'}</div>
      </div>
      <div style="font-size:19px;font-weight:700;color:#0f2b46;margin-bottom:6px;">${esc(opts.docTitle)}</div>
      <div style="font-size:12px;color:#5e7184;font-family:monospace;margin-bottom:14px;">${esc(opts.docNumber)}${opts.appId ? ` &middot; Ref: ${esc(opts.appId)}` : ''}</div>
      <p style="font-size:14px;line-height:1.6;">${es ? 'Hola' : 'Hello'} ${esc(safeName)},</p>
      <p style="font-size:14px;line-height:1.65;color:#2c3a47;">${esc(opts.summaryText)}</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;border:1px solid #e2e8f0;">
        <tr><td style="padding:8px 10px;font-size:12.5px;font-weight:600;color:#4f6072;background:#f8fafc;width:38%;border-bottom:1px solid #e2e8f0;">${es ? 'Documento' : 'Document'}</td><td style="padding:8px 10px;font-size:13px;border-bottom:1px solid #e2e8f0;">${esc(opts.docTitle)}</td></tr>
        <tr><td style="padding:8px 10px;font-size:12.5px;font-weight:600;color:#4f6072;background:#f8fafc;border-bottom:1px solid #e2e8f0;">${es ? 'Número de Folio' : 'Document No.'}</td><td style="padding:8px 10px;font-size:13px;font-family:monospace;border-bottom:1px solid #e2e8f0;">${esc(opts.docNumber)}</td></tr>
        ${opts.propertyAddress ? `<tr><td style="padding:8px 10px;font-size:12.5px;font-weight:600;color:#4f6072;background:#f8fafc;">${es ? 'Propiedad' : 'Property'}</td><td style="padding:8px 10px;font-size:13px;">${esc(opts.propertyAddress)}</td></tr>` : ''}
      </table>
      <div style="margin:20px 0;">
        ${opts.portalUrl ? `<a href="${esc(opts.portalUrl)}" style="display:inline-block;background:#0f2b46;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:4px;font-size:13.5px;font-weight:600;margin-right:10px;">${es ? 'Abrir Portal y Descargar PDF' : 'Open Portal & Download PDF'}</a>` : ''}
        ${opts.verifyUrl ? `<a href="${esc(opts.verifyUrl)}" style="display:inline-block;border:1px solid #0f2b46;color:#0f2b46;text-decoration:none;padding:10px 16px;border-radius:4px;font-size:13px;font-weight:600;">${es ? 'Verificar Autenticidad' : 'Verify Document Seal'}</a>` : ''}
      </div>
      <div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;color:#6b7d90;">
        Choice Properties &middot; <a href="${getSiteUrl()}/policies.html" style="color:#0f2b46;">${es ? 'Políticas' : 'Leasing Policies'}</a>
      </div>
    </div>
  </body></html>`;
}
