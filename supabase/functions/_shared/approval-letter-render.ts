import {
  createDocSession,
  drawBulletList,
  drawCallout,
  drawKeyValueGrid,
  drawParagraph,
  drawQrVerifyCard,
  drawSectionHeading,
  finalizeDocPdf,
  fmtDate,
  fmtMoney,
} from './doc-kit.ts';

export interface ApprovalLetterInput {
  docNumber: string;
  app: Record<string, unknown>;
  conditional: boolean;
  conditions?: string[] | null;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildApprovalLetterPDF(input: ApprovalLetterInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const isCond = Boolean(input.conditional);
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Solicitante' : 'Applicant');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const rent = Number(app.monthly_rent || 0);
  const deposit = app.security_deposit != null && app.security_deposit !== '' ? Number(app.security_deposit) : rent;
  const holdAmt = app.holding_fee_amount != null && app.holding_fee_amount !== '' ? Number(app.holding_fee_amount) : 0;
  const moveInDate = app.lease_start_date || app.desired_move_in || null;

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: isCond
      ? (es ? 'CARTA DE APROBACIÓN CONDICIONAL' : 'CONDITIONAL APPROVAL LETTER')
      : (es ? 'CARTA OFICIAL DE APROBACIÓN' : 'OFFICIAL APPROVAL LETTER'),
    subtitle: isCond
      ? (es ? 'Aprobación Condicional de Solicitud Residencial' : 'Conditional Residential Lease Approval')
      : (es ? 'Notificación Oficial de Aprobación de Solicitud' : 'Official Residential Lease Approval Notice'),
    locale: es ? 'es' : 'en',
    badgeText: isCond ? (es ? 'APROBACIÓN CONDICIONAL' : 'CONDITIONALLY APPROVED') : (es ? 'APROBADA' : 'APPROVED'),
    badgeTone: isCond ? 'amber' : 'emerald',
  });

  drawParagraph(
    c,
    es
      ? `Estimado/a ${tenantName}: Choice Properties se complace en confirmar que su solicitud residencial para ${addr} ha completado nuestra revisión formal de verificación y ha recibido estado de ${isCond ? 'Aprobación Condicional' : 'Aprobación Oficial'}.`
      : `Dear ${tenantName}: Choice Properties is pleased to inform you that your residential rental application for ${addr} has completed formal underwriting verification and has been ${isCond ? 'Conditionally Approved' : 'Officially Approved'}.`,
  );

  drawSectionHeading(c, es ? 'Resumen de Aprobación y Términos Económicos' : 'Approved Lease & Financial Terms');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Titular Aprobado' : 'Approved Applicant', tenantName],
      [es ? 'Dirección de la Propiedad' : 'Approved Property', addr],
      [es ? 'ID de Solicitud' : 'Application Ref.', appId],
      [es ? 'Fecha Estimada de Inicio' : 'Target Lease Start', moveInDate ? fmtDate(moveInDate, es ? 'es' : 'en') : (es ? 'Por coordinar' : 'To be confirmed at signing')],
    ],
    [
      [es ? 'Renta Mensual Aprobada' : 'Approved Monthly Rent', fmtMoney(rent)],
      [es ? 'Depósito de Garantía' : 'Security Deposit', fmtMoney(deposit)],
      [es ? 'Reserva / Holding Deposit' : 'Reservation Holding Option', holdAmt > 0 ? fmtMoney(holdAmt) : (es ? 'Según oferta de reserva' : 'Set upon reservation offer')],
      [es ? 'Estado Actual' : 'Decision Status', isCond ? (es ? 'Aprobación Condicional' : 'Conditional Approval') : (es ? 'Aprobación Completa' : 'Full Approval')],
    ],
  );

  const condList = (input.conditions || []).filter(Boolean);
  if (isCond) {
    drawSectionHeading(c, es ? 'Condiciones Requeridas Antes del Contrato' : 'Conditions Required Prior to Lease Execution');
    drawBulletList(
      c,
      condList.length
        ? condList
        : (es
            ? [
                'Presentación de comprobantes actualizados de ingresos o identidad pendientes en el portal.',
                'Validación final de co-solicitante o garante antes de emitir el contrato definitivo.',
              ]
            : [
                'Final verification of any supplemental income or identity documents requested in your portal.',
                'Completion of all co-applicant / guarantor consent verifications prior to lease issuance.',
              ]),
    );
  }

  drawSectionHeading(c, es ? 'Próximos Pasos Recomendados' : 'Next Steps');
  drawBulletList(
    c,
    es
      ? [
          'Revise y confirme los términos del contrato en su Portal de Inquilino de Choice Properties.',
          'Si decide asegurar la propiedad con un depósito de reserva, recuerde que es 100% reembolsable antes de firmar el contrato.',
          'Coordine la firma electrónica del contrato y la programación de entrega de llaves con su coordinador.',
        ]
      : [
          'Review your approved lease terms and verification summary inside your Choice Properties Tenant Portal.',
          'Should you place a property reservation holding deposit, it remains 100% refundable prior to lease signing and credits 100% toward move-in.',
          'Complete electronic lease execution when your lease package is dispatched and schedule key handover.',
        ],
  );

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Notas del Equipo de Arrendamiento' : 'Underwriting Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
