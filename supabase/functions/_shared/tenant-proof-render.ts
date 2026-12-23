// Choice Properties — Third-Party Tenant Proofs & Reference Letters (tenant-proof-render.ts)
// Generates institutional PDFs for:
//   1. residency_verification (Official Proof of Residency / Bank, DMV, School, Employer)
//   2. rental_verification_vor (Certified Verification of Rent & Payment History Ledger)
//   3. zero_balance_clearance (Move-Out Zero-Balance & Good Standing Clearance Certificate)

import {
  createDocSession,
  drawBulletList,
  drawCallout,
  drawKeyValueGrid,
  drawParagraph,
  drawQrVerifyCard,
  drawSectionHeading,
  drawTable,
  finalizeDocPdf,
  fmtDate,
  fmtMoney,
  MARGIN,
  PAGE_W,
  PALETTE,
  safeText,
} from './doc-kit.ts';

export type TenantProofMode =
  | 'residency_verification'
  | 'rental_verification_vor'
  | 'zero_balance_clearance';

export interface TenantProofInput {
  docNumber: string;
  mode: TenantProofMode;
  app?: Record<string, unknown> | null;
  receipts?: Array<Record<string, unknown>>;
  recipientName?: string | null;
  addressedTo?: string | null;
  propertyAddress?: string | null;
  purpose?: string | null;
  tenancyStatus?: string | null;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildTenantProofPDF(
  input: TenantProofInput,
): Promise<{ bytes: Uint8Array; sha256: string; pageCount: number }> {
  const es = input.locale === 'es';
  const app = input.app || {};
  const tenantName = String(
    input.recipientName ||
      `${app.first_name || ''} ${app.last_name || ''}`.trim() ||
      'Verified Resident',
  );
  const coName = `${app.co_applicant_first_name || ''} ${app.co_applicant_last_name || ''}`.trim();
  const fullResidents = coName ? `${tenantName} & ${coName}` : tenantName;
  const propertyAddr = String(input.propertyAddress || app.property_address || 'Property on File');
  const leaseStart = app.lease_start_date || app.requested_move_in_date || null;
  const leaseEnd = app.lease_end_date || null;
  const monthlyRent = app.monthly_rent != null ? Number(app.monthly_rent) : null;
  const receipts = (input.receipts || []).filter((r) => String(r.status || 'issued') !== 'void');

  const meta = (() => {
    if (input.mode === 'rental_verification_vor') {
      return {
        title: es ? 'Verificación Certificada de Renta (VOR)' : 'Certified Verification of Rent (VOR)',
        subtitle: es ? 'Historial Oficial de Arrendamiento y Pagos' : 'Official Tenancy & Payment Ledger Verification',
        badge: es ? 'HISTORIAL CERTIFICADO' : 'CERTIFIED VOR',
        tone: 'emerald' as const,
      };
    }
    if (input.mode === 'zero_balance_clearance') {
      return {
        title: es ? 'Certificado de Paz y Salvo ($0.00)' : 'Zero-Balance & Good Standing Clearance',
        subtitle: es ? 'Certificado Oficial de Cierre y Buen Estado' : 'Official Tenancy Closeout & Standing Certificate',
        badge: es ? 'SALDO $0.00' : 'CLEARANCE $0.00',
        tone: 'emerald' as const,
      };
    }
    return {
      title: es ? 'Carta Oficial de Residencia' : 'Official Proof of Residency Letter',
      subtitle: es ? 'Verificación para Bancos, Escuelas y Empleadores' : 'Third-Party Address & Residency Verification',
      badge: es ? 'RESIDENCIA VERIFICADA' : 'VERIFIED RESIDENCY',
      tone: 'gold' as const,
    };
  })();

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: meta.title,
    subtitle: meta.subtitle,
    division: es ? 'OFICINA DE VERIFICACIÓN DE INQUILINOS' : 'TENANT VERIFICATION & RECORDS OFFICE',
    badgeText: meta.badge,
    badgeTone: meta.tone,
    locale: es ? 'es' : 'en',
  });

  const addressed = String(
    input.addressedTo ||
      (es
        ? 'A Quien Corresponda (Banco / DMV / Escuela / Empleador / Arrendador)'
        : 'To Whom It May Concern (Financial Institution, DMV, School, Employer, or Verifier)'),
  );

  drawParagraph(c, `${es ? 'Dirigido a' : 'Addressed To'}: ${addressed}`, { bold: true, size: 9.4, color: PALETTE.navy });

  drawSectionHeading(c, es ? 'Datos del Residente y la Propiedad' : 'Verified Resident & Property Details');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente(s) Autorizado(s)' : 'Verified Resident(s)', fullResidents],
      [es ? 'Dirección de Residencia' : 'Verified Street Address', propertyAddr],
      [es ? 'Estado de Ocupación' : 'Occupancy / Tenancy Status', String(input.tenancyStatus || (app.lease_status === 'co_signed' ? (es ? 'Contrato Activo Ejecutado' : 'Active Executed Lease') : (es ? 'Residente Aprobado / En Expediente' : 'Approved / Verified Resident')))],
      [es ? 'Referencia de Expediente' : 'Application / File Ref', String(app.app_id || input.docNumber)],
    ],
    [
      [es ? 'Inicio de Arrendamiento' : 'Tenancy / Lease Start', leaseStart ? fmtDate(leaseStart, c.locale) : (es ? 'Según contrato' : 'Per executed agreement')],
      [es ? 'Fin de Término Vigente' : 'Current Term End', leaseEnd ? fmtDate(leaseEnd, c.locale) : (es ? 'Vigente / Mes a mes' : 'Active / Ongoing')],
      [es ? 'Renta Mensual Base' : 'Monthly Rent Rate', monthlyRent != null && monthlyRent > 0 ? fmtMoney(monthlyRent) : (es ? 'En expediente' : 'On file')],
      [es ? 'Propósito Solicitado' : 'Verification Purpose', String(input.purpose || (es ? 'Verificación oficial institucional' : 'Official third-party institutional verification'))],
    ],
  );

  if (input.mode === 'residency_verification') {
    drawSectionHeading(c, es ? 'Certificación Oficial de Domicilio' : 'Official Residency Attestation');
    drawParagraph(
      c,
      es
        ? `Por medio de la presente, Choice Properties certifica que ${fullResidents} figura en nuestros registros oficiales como residente(s) verificado(s) en el inmueble ubicado en ${propertyAddr}. Esta carta se emite a solicitud del residente para trámites válidos ante instituciones bancarias, gubernamentales (DMV), educativas o laborales.`
        : `Choice Properties hereby certifies that ${fullResidents} is/are recorded in our official property management system as verified resident(s) of the residential premises located at ${propertyAddr}. This letter is issued upon resident request for presentation to banks, government agencies (DMV), schools, employers, or utility providers.`,
    );
    drawBulletList(c, es
      ? [
          'Identidad verificada conforme al expediente administrativo de arrendamiento.',
          'Domicilio físico confirmado en los registros vigentes de Choice Properties.',
          'Cualquier institución receptora puede escanear el código QR inferior para validar la autenticidad criptográfica SHA-256 de este documento en tiempo real.',
        ]
      : [
          'Resident identity verified in Choice Properties administrative leasing records.',
          'Physical residential address confirmed against active property management files.',
          'Receiving institutions may scan the QR seal below to confirm live SHA-256 cryptographic authenticity without contacting our office.',
        ]);
  } else if (input.mode === 'rental_verification_vor') {
    const totalPaid = receipts
      .filter((r) => String(r.receipt_type || '') !== 'refund')
      .reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0);
    const lateCount = receipts.filter((r) => String(r.receipt_type || '') === 'late_fee').length;

    drawSectionHeading(c, es ? 'Resumen de Cumplimiento de Pagos' : 'Rental Payment Standing Summary');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Recibos Oficiales Emitidos' : 'Verified Ledger Receipts', `${receipts.length} ${es ? 'registro(s)' : 'record(s)'}`],
        [es ? 'Total Pagado Registrado' : 'Cumulative Verified Payments', fmtMoney(totalPaid)],
      ],
      [
        [es ? 'Cargos por Mora Registrados' : 'Late Fee Incidents', String(lateCount)],
        [es ? 'Calificación de Arrendamiento' : 'Payment Standing', lateCount === 0 ? (es ? 'EXCELENTE / AL DÍA' : 'EXCELLENT / IN GOOD STANDING') : (es ? 'AL DÍA CON HISTORIAL' : 'CURRENT / ACCOUNT RECONCILED')],
      ],
    );

    if (receipts.length > 0) {
      drawSectionHeading(c, es ? 'Historial Certificado de Pagos' : 'Certified Receipt History');
      drawTable(
        c,
        [
          { header: es ? 'Fecha' : 'Date', width: 100 },
          { header: es ? 'Recibo #' : 'Receipt No.', width: 132 },
          { header: es ? 'Concepto' : 'Category', width: 112 },
          { header: es ? 'Método' : 'Method', width: 92 },
          { header: es ? 'Monto' : 'Amount', width: 88, align: 'right' },
        ],
        receipts.slice(0, 12).map((r) => [
          fmtDate(r.paid_at || r.issued_at, c.locale),
          safeText(r.receipt_number || '-'),
          safeText(String(r.receipt_type || 'payment').replace(/_/g, ' ').toUpperCase()),
          safeText(r.payment_method || 'Recorded'),
          fmtMoney(r.amount),
        ]),
      );
    } else {
      drawParagraph(
        c,
        es
          ? 'No existen saldos vencidos registrados en el libro mayor oficial a la fecha de emisión de esta verificación.'
          : 'No past-due balances or unresolved delinquencies are recorded on the official Choice Properties ledger as of the issuance date above.',
      );
    }
  } else {
    drawSectionHeading(c, es ? 'Declaración de Liquidación Total y Buen Estado' : 'Final Account Clearance & Standing Declaration');
    drawParagraph(
      c,
      es
        ? `Choice Properties confirma formalmente que la cuenta asociada con ${fullResidents} para la propiedad en ${propertyAddr} ha sido cerrada en buen estado financiero con un saldo pendiente de $0.00.`
        : `Choice Properties formally confirms that the residency account associated with ${fullResidents} for ${propertyAddr} is closed and settled in good standing with a verified balance owed of $0.00.`,
    );
    drawCallout(
      c,
      es ? 'ESTADO FINAL DE CUENTA: SALDO CERO ($0.00)' : 'FINAL ACCOUNT STATUS: ZERO BALANCE ($0.00)',
      es
        ? [
            'Todas las obligaciones de renta y cierre han sido conciliadas satisfactoriamente.',
            'Este certificado sirve como referencia oficial favorable para futuros arrendadores o instituciones.',
          ]
        : [
            'All rent, move-out reconciliation, and closeout obligations have been satisfied in full.',
            'This clearance certificate serves as an official good-standing reference for future landlords and lenders.',
          ],
      'emerald',
    );
  }

  if (input.notes) {
    drawCallout(
      c,
      es ? 'Notas Oficiales de Administración' : 'Official Administrative Notes',
      [input.notes],
      'navy',
    );
  }

  drawSectionHeading(c, es ? 'Autorización Institucional' : 'Authorized Management Attestation');
  c.page.drawLine({
    start: { x: MARGIN, y: c.y - 24 },
    end: { x: MARGIN + 240, y: c.y - 24 },
    thickness: 0.75,
    color: PALETTE.navy,
  });
  c.page.drawText('Choice Properties — Authorized Records Officer', {
    x: MARGIN,
    y: c.y - 36,
    size: 8.2,
    font: c.fonts.bold,
    color: PALETTE.navy,
  });
  c.page.drawText(safeText(`Verification Line: 707-706-3137  *  Issued ${fmtDate(c.issuedAt, c.locale)}`), {
    x: MARGIN + 260,
    y: c.y - 36,
    size: 7.5,
    font: c.fonts.regular,
    color: PALETTE.muted,
  });
  c.y -= 50;

  drawQrVerifyCard(c, input.qrVerifyToken);
  return await finalizeDocPdf(c);
}
