import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  PALETTE,
  PAGE_W,
  PAGE_H,
  MARGIN,
  CONTENT_W,
  createDocSession,
  drawCallout,
  drawKeyValueGrid,
  drawMasthead,
  drawParagraph,
  drawQrVerifyCard,
  drawSectionHeading,
  drawTable,
  ensureSpace,
  finalizeDocPdf,
  fmtDate,
  safeText,
} from './doc-kit.ts';

export interface InspectionPdfInput {
  docNumber: string;
  app: Record<string, unknown>;
  inspectionType: string;
  rooms: Record<string, { items?: Array<Record<string, unknown>> }>;
  notes?: string | null;
  completedAt?: string | null;
  completedByRole?: string | null;
  tenantSigImage?: string | null;
  tenantSignedAt?: string | null;
  landlordSigImage?: string | null;
  landlordSignedAt?: string | null;
  photos?: Array<{
    storage_path: string;
    room_key?: string | null;
    item_key?: string | null;
    caption?: string | null;
    taken_at_exif?: string | null;
  }>;
  qrVerifyToken: string;
  supabase: SupabaseClient;
  locale?: 'en' | 'es';
}

function decodeDataUrlPng(dataUrl: string): Uint8Array | null {
  try {
    const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
    if (!m) return null;
    const raw = atob(m[2]);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function fmtRoomName(k: string): string {
  return String(k || 'Room')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function buildInspectionPDF(input: InspectionPdfInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || 'Resident';
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const typeLabel = input.inspectionType === 'move_in'
    ? (es ? 'Inspección de Mudanza' : 'Move-In Inspection')
    : input.inspectionType === 'move_out'
      ? (es ? 'Inspección de Salida' : 'Move-Out Inspection')
      : (es ? 'Inspección Intermedia' : 'Mid-Term Inspection');

  const dualSigned = Boolean(input.tenantSignedAt && input.landlordSignedAt);
  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? 'INFORME OFICIAL DE INSPECCIÓN' : 'PROPERTY CONDITION INSPECTION REPORT',
    subtitle: `${typeLabel} — ${addr}`,
    locale: es ? 'es' : 'en',
    badgeText: dualSigned ? (es ? 'DOBLE FIRMA COMPLETA' : 'DUAL-SIGNED') : (es ? 'REGISTRADO' : 'RECORDED'),
    badgeTone: dualSigned ? 'emerald' : 'gold',
  });

  const roomKeys = Object.keys(input.rooms || {});
  let totalItems = 0;
  let poorOrDamaged = 0;
  let disputed = 0;
  for (const rk of roomKeys) {
    const items = input.rooms[rk]?.items || [];
    for (const it of items) {
      totalItems++;
      const cond = String(it.condition || '').toLowerCase();
      if (cond === 'poor' || cond === 'damaged') poorOrDamaged++;
      if (String(it.landlord_agreement || '').toLowerCase() === 'dispute') disputed++;
    }
  }

  drawSectionHeading(c, es ? 'Resumen Ejecutivo de la Inspección' : 'Inspection Metadata & Summary');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente Titular' : 'Resident', tenantName],
      [es ? 'Propiedad Inspeccionada' : 'Inspected Property', addr],
      [es ? 'Referencia de Contrato' : 'Application / Lease Ref.', appId],
      [es ? 'Tipo de Inspección' : 'Inspection Type', typeLabel],
    ],
    [
      [es ? 'Habitaciones / Elementos' : 'Scope Inspected', `${roomKeys.length} room(s) · ${totalItems} item(s)`],
      [es ? 'Desgaste o Daño Reportado' : 'Poor / Damaged Flagged', `${poorOrDamaged} item(s) · ${disputed} landlord dispute(s)`],
      [es ? 'Fotos Adjuntas' : 'Evidentiary Photos', `${(input.photos || []).length} photo(s)`],
      [es ? 'Fecha de Registro' : 'Recorded At', fmtDate(input.completedAt || new Date().toISOString(), es ? 'es' : 'en', true)],
    ],
  );

  for (const rk of roomKeys) {
    const items = input.rooms[rk]?.items || [];
    if (!items.length) continue;
    drawSectionHeading(c, fmtRoomName(rk));
    const tableRows = items.map((it) => {
      const cond = String(it.condition || 'not rated').toUpperCase();
      const tNotes = String(it.notes || '-');
      const lAgree = it.landlord_agreement ? String(it.landlord_agreement).toUpperCase() : 'PENDING';
      const lNotes = it.landlord_notes ? ` (${String(it.landlord_notes)})` : '';
      const photoCnt = (Array.isArray(it.photo_paths) ? it.photo_paths.length : 0) +
        (Array.isArray(it.landlord_photo_paths) ? it.landlord_photo_paths.length : 0);
      return [
        String(it.name || 'Item'),
        `${cond}${photoCnt ? ` [${photoCnt} img]` : ''}`,
        tNotes,
        `${lAgree}${lNotes}`,
      ];
    });
    drawTable(
      c,
      [
        { header: es ? 'Elemento' : 'Element', width: 118 },
        { header: es ? 'Condición' : 'Condition', width: 88 },
        { header: es ? 'Notas del Inquilino' : 'Tenant Notes', width: 164 },
        { header: es ? 'Revisión Propietario' : 'Landlord Review', width: 154 },
      ],
      tableRows,
    );
  }

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Notas Generales de la Inspección' : 'General Inspection Notes', [input.notes.trim()], 'navy');
  }

  // Photographic Evidence Grid (embeds up to 24 JPEG/PNG photos to keep PDF snappy & bounded)
  const photoList = (input.photos || []).slice(0, 24);
  if (photoList.length > 0) {
    drawSectionHeading(c, es ? 'Evidencia Fotográfica Sellada' : 'Timestamped Photographic Evidence');
    const thumbW = 248;
    const thumbH = 152;
    const colGap = CONTENT_W - thumbW * 2;
    for (let i = 0; i < photoList.length; i += 2) {
      const cardH = thumbH + 42;
      ensureSpace(c, cardH);
      for (let col = 0; col < 2; col++) {
        const ph = photoList[i + col];
        if (!ph) continue;
        const x = MARGIN + col * (thumbW + colGap);
        const boxBottom = c.y - cardH + 8;
        c.page.drawRectangle({
          x,
          y: boxBottom,
          width: thumbW,
          height: cardH - 8,
          color: PALETTE.surface,
          borderColor: PALETTE.border,
          borderWidth: 0.7,
        });

        let painted = false;
        try {
          const { data: blob, error } = await input.supabase.storage
            .from('lease-inspection-photos')
            .download(ph.storage_path);
          if (!error && blob) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const isPng = bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50;
            const img = isPng ? await c.pdf.embedPng(bytes) : await c.pdf.embedJpg(bytes);
            const scale = Math.min((thumbW - 12) / img.width, (thumbH - 8) / img.height);
            const dw = img.width * scale;
            const dh = img.height * scale;
            c.page.drawImage(img, {
              x: x + (thumbW - dw) / 2,
              y: boxBottom + 28 + (thumbH - 8 - dh) / 2,
              width: dw,
              height: dh,
            });
            painted = true;
          }
        } catch (_) {
          painted = false;
        }
        if (!painted) {
          c.page.drawText('Photo archived on file', {
            x: x + 14,
            y: boxBottom + cardH / 2,
            size: 8,
            font: c.fonts.italic,
            color: PALETTE.muted,
          });
        }

        const cap1 = safeText(`${fmtRoomName(ph.room_key || 'Room')} — ${ph.item_key || 'Item'}`).slice(0, 46);
        const cap2 = safeText(ph.taken_at_exif ? `EXIF: ${fmtDate(ph.taken_at_exif, es ? 'es' : 'en', true)}` : ph.caption || ph.storage_path.split('/').pop() || '');
        c.page.drawText(cap1, { x: x + 8, y: boxBottom + 16, size: 7.4, font: c.fonts.bold, color: PALETTE.navy });
        c.page.drawText(cap2.slice(0, 48), { x: x + 8, y: boxBottom + 6, size: 6.6, font: c.fonts.regular, color: PALETTE.muted });
      }
      c.y -= cardH;
    }
    if ((input.photos || []).length > 24) {
      drawParagraph(
        c,
        `Note: Showing first 24 photographic exhibits above. All ${(input.photos || []).length} original high-resolution photos remain archived in storage under ${appId}.`,
        { size: 8, color: PALETTE.muted },
      );
    }
  }

  // Signature Blocks
  ensureSpace(c, 132);
  drawSectionHeading(c, es ? 'Firmas Digitales y Certificación' : 'Digital Signatures & Attestation');
  const sigBoxW = (CONTENT_W - 20) / 2;
  const sigBoxH = 86;
  const sigBottom = c.y - sigBoxH;

  const sigParties = [
    {
      label: es ? 'FIRMA DEL INQUILINO' : 'TENANT SIGNATURE',
      imgData: input.tenantSigImage,
      signedAt: input.tenantSignedAt,
      x: MARGIN,
    },
    {
      label: es ? 'FIRMA DEL PROPIETARIO / GESTIÓN' : 'LANDLORD / MANAGEMENT SIGNATURE',
      imgData: input.landlordSigImage,
      signedAt: input.landlordSignedAt,
      x: MARGIN + sigBoxW + 20,
    },
  ];

  for (const sp of sigParties) {
    c.page.drawRectangle({
      x: sp.x,
      y: sigBottom,
      width: sigBoxW,
      height: sigBoxH,
      color: PALETTE.surface,
      borderColor: PALETTE.border,
      borderWidth: 0.75,
    });
    c.page.drawText(safeText(sp.label), {
      x: sp.x + 10,
      y: sigBottom + sigBoxH - 14,
      size: 6.8,
      font: c.fonts.bold,
      color: PALETTE.navy,
    });
    const rawBytes = sp.imgData ? decodeDataUrlPng(sp.imgData) : null;
    if (rawBytes) {
      try {
        const isJpg = sp.imgData?.includes('jpeg') || sp.imgData?.includes('jpg');
        const sigImg = isJpg ? await c.pdf.embedJpg(rawBytes) : await c.pdf.embedPng(rawBytes);
        const scale = Math.min((sigBoxW - 24) / sigImg.width, 40 / sigImg.height);
        c.page.drawImage(sigImg, {
          x: sp.x + 12,
          y: sigBottom + 24,
          width: sigImg.width * scale,
          height: sigImg.height * scale,
        });
      } catch (_) {
        c.page.drawText('Signed electronically on file', {
          x: sp.x + 12,
          y: sigBottom + 36,
          size: 8.2,
          font: c.fonts.italic,
          color: PALETTE.ink,
        });
      }
    } else {
      c.page.drawText(es ? 'Pendiente de firma' : 'Pending signature', {
        x: sp.x + 12,
        y: sigBottom + 38,
        size: 8,
        font: c.fonts.italic,
        color: PALETTE.muted,
      });
    }
    c.page.drawLine({
      start: { x: sp.x + 10, y: sigBottom + 20 },
      end: { x: sp.x + sigBoxW - 10, y: sigBottom + 20 },
      thickness: 0.6,
      color: PALETTE.border,
    });
    c.page.drawText(
      safeText(sp.signedAt ? `Signed ${fmtDate(sp.signedAt, es ? 'es' : 'en', true)}` : 'Not yet counter-signed'),
      { x: sp.x + 10, y: sigBottom + 8, size: 6.7, font: c.fonts.regular, color: PALETTE.muted },
    );
  }
  c.y = sigBottom - 14;
  void PAGE_W;
  void PAGE_H;
  void drawMasthead;

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
