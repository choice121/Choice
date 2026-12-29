import {
  createDocSession,
  drawCallout,
  drawKeyValueGrid,
  drawParagraph,
  drawQrVerifyCard,
  drawSectionHeading,
  drawTable,
  finalizeDocPdf,
  fmtDate,
  fmtMoney,
} from './doc-kit.ts';

export interface HoldingAgreementInput {
  docNumber: string;
  app: Record<string, unknown>;
  reservation?: Record<string, unknown> | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
  holdingAmountOverride?: number | null;
  holdDaysOverride?: number | null;
  dueDateOverride?: string | null;
  notes?: string | null;
}

export async function buildHoldingAgreementPDF(input: HoldingAgreementInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const res = input.reservation || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Solicitante' : 'Applicant');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const rent = Number(app.monthly_rent || 0);
  const deposit = app.security_deposit != null && app.security_deposit !== '' ? Number(app.security_deposit) : rent;
  const holdAmt = Number(input.holdingAmountOverride ?? res.amount ?? app.holding_fee_amount ?? rent ?? 0);
  const rawHours = res.holding_period_hours != null && Number(res.holding_period_hours) > 0
    ? Number(res.holding_period_hours)
    : null;
  const holdDaysVal = input.holdDaysOverride != null
    ? Number(input.holdDaysOverride)
    : (app.holding_period_days != null && Number(app.holding_period_days) > 0
        ? Number(app.holding_period_days)
        : (rawHours != null ? Math.round((rawHours / 24) * 10) / 10 : null));
  const holdWindowLabel = rawHours != null && rawHours < 48 && rawHours % 24 !== 0
    ? `${rawHours} ${es ? 'horas' : 'hours'}`
    : (holdDaysVal != null
        ? `${holdDaysVal} ${holdDaysVal === 1 ? (es ? 'día' : 'day') : (es ? 'días' : 'days')}`
        : (es ? 'Según coordinación por escrito' : 'Per written reservation terms'));
  const dueDate = input.dueDateOverride || res.payment_due_at || app.holding_fee_due_date || null;
  const grossMoveIn = app.move_in_costs != null && app.move_in_costs !== '' ? Number(app.move_in_costs) : (rent + deposit);
  const creditAmt = Number(app.holding_fee_credit_amount ?? holdAmt);
  const estRemaining = Math.max(0, Math.round((grossMoveIn - creditAmt) * 100) / 100);

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? 'ACUERDO DE DEPÓSITO DE RESERVA' : 'HOLDING DEPOSIT AGREEMENT',
    subtitle: es ? 'Acuerdo Oficial de Reserva de Propiedad' : 'Official Property Reservation & Holding Deposit Agreement',
    locale: es ? 'es' : 'en',
    badgeText: es ? '100% REEMBOLSABLE ANTES DE FIRMAR' : '100% PRE-LEASE REFUNDABLE',
    badgeTone: 'emerald',
  });

  drawParagraph(
    c,
    es
      ? 'Este Acuerdo de Depósito de Reserva ("Acuerdo") establece los términos bajo los cuales Choice Properties retira temporalmente de disponibilidad pública la propiedad residencial indicada mientras se completa la verificación, inspección opcional y ejecución del contrato de arrendamiento.'
      : 'This Holding Deposit Agreement ("Agreement") establishes the binding terms under which Choice Properties temporarily removes the residential property below from public leasing availability while verification, optional viewing, and lease execution are completed.',
  );

  drawSectionHeading(c, es ? 'Partes y Detalles de la Propiedad' : 'Parties & Property Details');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Solicitante Principal' : 'Primary Applicant', tenantName],
      [es ? 'Correo Electrónico' : 'Email Address', String(app.email || '-')],
      [es ? 'Propiedad Reservada' : 'Reserved Property', addr],
      [es ? 'Referencia de Solicitud' : 'Application Ref.', appId],
    ],
    [
      [es ? 'Renta Mensual Acordada' : 'Monthly Rent', fmtMoney(rent)],
      [es ? 'Depósito de Seguridad' : 'Security Deposit', fmtMoney(deposit)],
      [es ? 'Depósito de Reserva' : 'Holding Deposit Amount', fmtMoney(holdAmt)],
      [es ? 'Ventana de Reserva' : 'Hold Window / Deadline', `${holdWindowLabel}${dueDate ? ` (Due ${fmtDate(dueDate, es ? 'es' : 'en')})` : ''}`],
    ],
  );

  drawSectionHeading(c, es ? 'Aplicación de Crédito hacia Costos de Mudanza' : 'Move-In Settlement Credit Schedule');
  drawTable(
    c,
    [
      { header: es ? 'Concepto Financiero' : 'Financial Item', width: 394 },
      { header: es ? 'Importe' : 'Amount', width: 130, align: 'right' },
    ],
    [
      [es ? 'Costos estimados de mudanza (1er mes + depósito de garantía)' : 'Estimated Gross Move-In Total (Rent + Security Deposit)', fmtMoney(grossMoveIn)],
      [es ? 'Crédito del Depósito de Reserva (100% acreditado al firmar)' : 'Holding Deposit Credit (100% credited upon lease signing)', `- ${fmtMoney(creditAmt)}`],
      [es ? 'Saldo restante estimado al ejecutar el contrato' : 'Estimated Remaining Move-In Balance Due at Signing', fmtMoney(estRemaining)],
    ],
    { highlightLastRow: true },
  );

  drawSectionHeading(c, es ? 'Cláusula de Garantía de Reembolso (Política v2.1)' : 'Pre-Lease Refund Guarantee (Policy v2.1)');
  drawCallout(
    c,
    es ? 'REEMBOLSO DEL 100% ANTES DE FIRMAR EL CONTRATO' : '100% FULL REFUND GUARANTEE PRIOR TO LEASE EXECUTION',
    es
      ? [
          '1. Reembolso Completo Antes de Firmar: El depósito de reserva es 100% reembolsable por cualquier motivo — incluyendo si el solicitante decide no continuar con la propiedad o se retira voluntariamente — en cualquier momento previo a la firma del Contrato de Arrendamiento.',
          '2. Desembolso Puntual: Tras recibir la solicitud de retiro o cancelación antes de la firma, Choice Properties procesa el reembolso íntegro del 100% al método de pago acordado dentro del plazo de procesamiento estándar.',
          '3. Conversión Automática al Contrato: Una vez ejecutado el contrato por las partes, el 100% del depósito de reserva se acredita hacia el saldo inicial de mudanza y queda regido por el Contrato de Arrendamiento.',
        ]
      : [
          '1. Unconditional Pre-Signing Refund: Your holding deposit is 100% refundable for any reason — including if you decide not to proceed with the property or withdraw — at any time before the Residential Lease Agreement is signed.',
          '2. Prompt Return: Upon notice of withdrawal prior to lease signing, Choice Properties issues a full 100% refund with zero deduction or administrative penalty.',
          '3. Automatic Lease Credit: Immediately upon lease execution, 100% of this holding deposit converts into a dollar-for-dollar credit applied directly toward your move-in balance.',
        ],
    'emerald',
  );

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Términos Adicionales' : 'Reservation Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
