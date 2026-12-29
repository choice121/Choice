// Choice Properties — Situational Agreements, Releases & Notices (situational-doc-render.ts)
// Generates institutional PDFs for:
//   - payment_arrangement (Payment Plan / Promise-to-Pay Agreement)
//   - holding_refund_release (Holding Deposit Cancellation & 100% Refund Release Notice)
//   - key_surrender_receipt (Key Surrender & Possession Return Receipt)
//   - early_termination_release (Mutual Lease Termination & Early Release Agreement)
//   - lease_violation_notice (Official Notice of Lease Violation / Cure Notice)
//   - violation_cleared_memo (Lease Violation Resolved & Good Standing Memo)
//   - vacate_acknowledgment (Intent to Vacate Acknowledgment / Non-Renewal Notice)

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
  PALETTE,
  safeText,
} from './doc-kit.ts';

export type SituationalDocMode =
  | 'payment_arrangement'
  | 'holding_refund_release'
  | 'key_surrender_receipt'
  | 'early_termination_release'
  | 'lease_violation_notice'
  | 'violation_cleared_memo'
  | 'vacate_acknowledgment';

export interface SituationalDocInput {
  docNumber: string;
  mode: SituationalDocMode;
  app?: Record<string, unknown> | null;
  reservation?: Record<string, unknown> | null;
  recipientName?: string | null;
  propertyAddress?: string | null;
  amount?: number | null;
  effectiveDate?: string | null;
  reason?: string | null;
  paymentMethod?: string | null;
  transactionRef?: string | null;
  forwardingAddress?: string | null;
  keyInventory?: Array<{ item: string; qty: number | string; condition?: string }>;
  installments?: Array<{ due_date: string; amount: number; description?: string }>;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildSituationalDocPDF(
  input: SituationalDocInput,
): Promise<{ bytes: Uint8Array; sha256: string; pageCount: number }> {
  const es = input.locale === 'es';
  const app = input.app || {};
  const res = input.reservation || {};
  const residentName = String(
    input.recipientName ||
      `${app.first_name || ''} ${app.last_name || ''}`.trim() ||
      'Resident / Applicant',
  );
  const propertyAddr = String(input.propertyAddress || app.property_address || 'Property on File');

  const meta = (() => {
    switch (input.mode) {
      case 'payment_arrangement':
        return {
          title: es ? 'Acuerdo de Plan de Pagos' : 'Payment Plan & Promise-to-Pay Agreement',
          subtitle: es ? 'Calendario Formal de Pagos Acordado' : 'Formal Structured Installment Schedule',
          badge: es ? 'PLAN ACTIVO' : 'PAYMENT PLAN',
          tone: 'gold' as const,
        };
      case 'holding_refund_release':
        return {
          title: es ? 'Liberación y Reembolso 100% de Depósito' : 'Holding Deposit 100% Refund & Release Notice',
          subtitle: es ? 'Cancelación Sin Penalidad Previa al Contrato' : 'Pre-Lease Cancellation & Full Refund Confirmation',
          badge: es ? 'REEMBOLSO 100%' : '100% REFUNDABLE',
          tone: 'emerald' as const,
        };
      case 'key_surrender_receipt':
        return {
          title: es ? 'Recibo Oficial de Entrega de Llaves' : 'Key Surrender & Possession Return Receipt',
          subtitle: es ? 'Constancia de Devolución de Posesión' : 'Official Possession & Access Device Return',
          badge: es ? 'POSESIÓN DEVUELTA' : 'KEYS RETURNED',
          tone: 'emerald' as const,
        };
      case 'early_termination_release':
        return {
          title: es ? 'Acuerdo Mutuo de Terminación Anticipada' : 'Mutual Lease Termination & Early Release',
          subtitle: es ? 'Liberación Formal de Obligaciones del Contrato' : 'Executed Mutual Surrender & Settlement Terms',
          badge: es ? 'ACUERDO MUTUO' : 'MUTUAL RELEASE',
          tone: 'gold' as const,
        };
      case 'lease_violation_notice':
        return {
          title: es ? 'Aviso Oficial de Incumplimiento de Contrato' : 'Official Notice of Lease Violation (Cure Notice)',
          subtitle: es ? 'Notificación Formal de Corrección Requerida' : 'Formal Compliance & Cure Period Notice',
          badge: es ? 'ACCIÓN REQUERIDA' : 'CURE NOTICE',
          tone: 'amber' as const,
        };
      case 'violation_cleared_memo':
        return {
          title: es ? 'Confirmación de Incumplimiento Resuelto' : 'Lease Violation Resolved & Good Standing Memo',
          subtitle: es ? 'Cierre Formal de Incidencia y Buen Estado' : 'Formal Compliance Restoration Notice',
          badge: es ? 'RESUELTO' : 'RESOLVED',
          tone: 'emerald' as const,
        };
      case 'vacate_acknowledgment':
        return {
          title: es ? 'Acuse de Aviso de Desocupación / No Renovación' : 'Intent to Vacate & Closeout Acknowledgment',
          subtitle: es ? 'Confirmación Oficial de Fechas y Entrega' : 'Formal Move-Out Timeline & Inspection Schedule',
          badge: es ? 'AVISO REGISTRADO' : 'NOTICE RECORDED',
          tone: 'gold' as const,
        };
    }
  })();

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: meta.title,
    subtitle: meta.subtitle,
    division: es ? 'OPERACIONES Y CUMPLIMIENTO DE CONTRATOS' : 'LEASE ADMINISTRATION & COMPLIANCE',
    badgeText: meta.badge,
    badgeTone: meta.tone,
    locale: es ? 'es' : 'en',
  });

  drawSectionHeading(c, es ? 'Partes y Referencia del Inmueble' : 'Parties & Property Reference');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente / Solicitante' : 'Resident / Applicant', residentName],
      [es ? 'Dirección de la Propiedad' : 'Property Address', propertyAddr],
      [es ? 'Correo Registrado' : 'Email on File', String(app.email || '-')],
    ],
    [
      [es ? 'Referencia de Expediente' : 'File / App Reference', String(app.app_id || input.docNumber)],
      [es ? 'Fecha Efectiva / Acción' : 'Effective / Action Date', input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)],
      [es ? 'Administración' : 'Managing Agent', 'Choice Properties'],
    ],
  );

  if (input.mode === 'payment_arrangement') {
    const plan = Array.isArray(input.installments) && input.installments.length
      ? input.installments
      : [{
          due_date: input.effectiveDate || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
          amount: Number(input.amount || app.monthly_rent || 0),
          description: es ? 'Pago programado acordado' : 'Agreed scheduled installment',
        }];
    const totalScheduled = plan.reduce((s, x) => s + Math.max(0, Number(x.amount || 0)), 0);

    drawSectionHeading(c, es ? 'Calendario Oficial de Pagos Acordado' : 'Approved Installment Schedule');
    drawParagraph(
      c,
      es
        ? `Choice Properties acuerda aceptar el cumplimiento de saldo por un total de ${fmtMoney(totalScheduled)} conforme al calendario detallado a continuación. El pago puntual mantiene la cuenta en estado activo de arreglo.`
        : `Choice Properties agrees to accommodate the scheduled settlement totaling ${fmtMoney(totalScheduled)} strictly in accordance with the installment schedule below. Timely receipt of each installment preserves active arrangement standing.`,
    );
    drawTable(
      c,
      [
        { header: '#', width: 34 },
        { header: es ? 'Fecha Límite' : 'Due Date', width: 120 },
        { header: es ? 'Concepto' : 'Installment Description', width: 266 },
        { header: es ? 'Monto' : 'Amount', width: 104, align: 'right' },
      ],
      [
        ...plan.map((item, idx) => [
          String(idx + 1),
          fmtDate(item.due_date, c.locale),
          safeText(item.description || (es ? 'Cuota acordada' : 'Agreed payment installment')),
          fmtMoney(item.amount),
        ]),
        ['', '', es ? 'TOTAL PROGRAMADO' : 'TOTAL SCHEDULED', fmtMoney(totalScheduled)],
      ],
      { highlightLastRow: true },
    );
    drawCallout(
      c,
      es ? 'Términos del Plan de Pagos' : 'Arrangement Terms & Default Notice',
      es
        ? [
            'Cada cuota debe quedar liquidada antes de las 5:00 PM de su fecha límite para emitir el recibo oficial correspondiente.',
            'El incumplimiento de cualquier fecha programada deja sin efecto este arreglo y reactiva los avisos ordinarios del contrato.',
          ]
        : [
            'Each installment must be verified and receipted by 5:00 PM on the listed due date.',
            'Failure to remit any scheduled installment voids this accommodation and restores standard lease enforcement remedies.',
          ],
      'amber',
    );
  } else if (input.mode === 'holding_refund_release') {
    const refAmt = Number(input.amount ?? res.amount ?? app.holding_fee_amount ?? 0);
    drawSectionHeading(c, es ? 'Confirmación de Reembolso Total Previo al Contrato' : 'Pre-Lease 100% Refund & Release Confirmation');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Monto Reembolsado (100%)' : 'Refund Amount (100%)', fmtMoney(refAmt)],
        [es ? 'Método de Devolución' : 'Refund Method', String(input.paymentMethod || 'Original Payment Method / Coordinated Return')],
      ],
      [
        [es ? 'Referencia de Transacción' : 'Refund Reference', String(input.transactionRef || input.docNumber)],
        [es ? 'Motivo' : 'Disposition Reason', String(input.reason || (es ? 'Retiro / cancelación previa a la firma del contrato' : 'Applicant withdrawal / cancellation prior to lease execution'))],
      ],
    );
    drawCallout(
      c,
      es ? 'POLÍTICA OFICIAL DE DEVOLUCIÓN TOTAL (100%)' : '100% PRE-LEASE REFUND POLICY HONORED',
      es
        ? [
            'Los depósitos de reserva en Choice Properties son 100% reembolsables en cualquier momento antes de la firma del contrato de arrendamiento, incluso si el solicitante decide no continuar con la propiedad.',
            'Con la emisión de este aviso y el recibo de reembolso correspondiente, ambas partes quedan liberadas mutuamente de toda obligación respecto a esta reserva y el inmueble vuelve a quedar disponible.',
          ]
        : [
            'Under Choice Properties policy, holding deposits are 100% refundable at any time prior to full lease signing—including when an applicant decides not to proceed with the property.',
            'Upon issuance of this release notice and its paired refund receipt, the reservation hold is concluded and both parties are mutually released without penalty or further claim.',
          ],
      'emerald',
    );
  } else if (input.mode === 'key_surrender_receipt') {
    const items = Array.isArray(input.keyInventory) && input.keyInventory.length
      ? input.keyInventory
      : [
          { item: es ? 'Llaves de Puerta Principal' : 'Primary Entry Keys', qty: 2, condition: es ? 'Recibidas' : 'Returned Intact' },
          { item: es ? 'Control de Garaje / Portón' : 'Garage / Gate Remotes', qty: 1, condition: es ? 'Recibido' : 'Returned Intact' },
          { item: es ? 'Llave de Buzón' : 'Mailbox Key', qty: 1, condition: es ? 'Recibida' : 'Returned Intact' },
        ];
    drawSectionHeading(c, es ? 'Inventario de Llaves y Posesión Devuelta' : 'Returned Keys & Access Devices Inventory');
    drawTable(
      c,
      [
        { header: es ? 'Artículo / Dispositivo' : 'Access Item / Device', width: 270 },
        { header: es ? 'Cantidad' : 'Qty', width: 70, align: 'right' },
        { header: es ? 'Estado / Observación' : 'Condition / Notes', width: 184 },
      ],
      items.map((k) => [safeText(k.item), String(k.qty ?? 1), safeText(k.condition || (es ? 'Recibido' : 'Returned'))]),
    );
    drawKeyValueGrid(
      c,
      [[es ? 'Dirección de Reenvío para Depósito' : 'Forwarding Address for Deposit Accounting', String(input.forwardingAddress || (es ? 'Confirmar por correo o portal' : 'Confirmed in portal / on file'))]],
      [[es ? 'Entrega Registrada' : 'Possession Surrendered', input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)]],
    );
    drawParagraph(
      c,
      es
        ? 'La entrega de llaves confirma la devolución física de la posesión del inmueble a Choice Properties para inspección final y liquidación estatutaria del depósito de seguridad.'
        : 'Surrender of the listed keys and access devices confirms physical return of possession to Choice Properties for final move-out inspection and statutory security deposit accounting.',
    );
  } else if (input.mode === 'early_termination_release') {
    drawSectionHeading(c, es ? 'Términos de Terminación Mutua' : 'Mutual Early Termination & Release Terms');
    drawParagraph(
      c,
      es
        ? `Choice Properties y ${residentName} acuerdan mutuamente dar por terminado el contrato de arrendamiento para ${propertyAddr} con fecha efectiva de entrega el ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)}.`
        : `Choice Properties and ${residentName} mutually agree to terminate the Residential Lease Agreement for ${propertyAddr} effective ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)}.`,
    );
    drawKeyValueGrid(
      c,
      [[es ? 'Tarifa / Liquidación Acordada' : 'Agreed Release / Settlement Fee', fmtMoney(input.amount || 0)]],
      [[es ? 'Motivo / Condición' : 'Release Basis', String(input.reason || (es ? 'Acuerdo mutuo por escrito' : 'Written mutual early release agreement'))]],
    );
    drawBulletList(c, es
      ? [
          'El inmueble deberá entregarse desocupado, limpio y con todas las llaves devueltas en la fecha efectiva.',
          'El depósito de seguridad se liquidará conforme a la ley estatal aplicable tras la inspección de salida.',
        ]
      : [
          'Premises must be vacated cleanly with all keys and access devices surrendered on or before the effective release date.',
          'Security deposit accounting will follow statutory state timelines after move-out inspection.',
        ]);
  } else if (input.mode === 'lease_violation_notice') {
    drawSectionHeading(c, es ? 'Detalle del Incumplimiento y Plazo de Corrección' : 'Violation Description & Cure Directive');
    drawCallout(
      c,
      es ? 'AVISO FORMAL DE CUMPLIMIENTO' : 'FORMAL LEASE COMPLIANCE NOTICE',
      [
        String(input.reason || (es ? 'Se ha detectado una condición que requiere corrección inmediata conforme al contrato de arrendamiento vigente.' : 'A lease compliance condition requiring prompt cure has been documented at the leased premises.')),
        es
          ? `Fecha límite de corrección: ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : 'Dentro del plazo estatutario vigente'}.`
          : `Required Cure Deadline: ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : 'Within statutory cure period'}.`,
      ],
      'amber',
    );
  } else if (input.mode === 'violation_cleared_memo') {
    drawSectionHeading(c, es ? 'Restablecimiento de Buen Estado' : 'Violation Cleared & Standing Restored');
    drawCallout(
      c,
      es ? 'INCIDENCIA CERRADA SATISFACTORIAMENTE' : 'COMPLIANCE MATTER RESOLVED',
      [
        String(input.reason || (es ? 'La observación de cumplimiento previamente emitida ha sido verificada como corregida.' : 'The previously documented lease compliance condition has been verified as cured and closed.')),
        es ? 'El expediente de arrendamiento continúa activo y en buen estado.' : 'Your tenancy file remains active and in good standing with Choice Properties.',
      ],
      'emerald',
    );
  } else {
    drawSectionHeading(c, es ? 'Confirmación de Desocupación y Próximos Pasos' : 'Vacate Timeline & Move-Out Checklist');
    drawParagraph(
      c,
      es
        ? `Confirmamos el registro del aviso de salida / no renovación para ${propertyAddr} con fecha límite de entrega el ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)}.`
        : `This confirms official acknowledgment of the Intent to Vacate / Non-Renewal Notice for ${propertyAddr}, with possession return scheduled on or before ${input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)}.`,
    );
    drawBulletList(c, es
      ? [
          'Programe su inspección de salida y entregue todas las llaves para recibir su Recibo de Entrega de Llaves.',
          'Proporcione su dirección postal de reenvío para el envío del estado de liquidación de depósito.',
          'Mantenga los servicios públicos activos hasta la fecha oficial de entrega de llaves.',
        ]
      : [
          'Complete your move-out inspection and return all keys to receive your official Key Surrender Receipt.',
          'Confirm your forwarding mailing address for statutory security deposit accounting.',
          'Keep utilities active through your final key-return date.',
        ]);
  }

  if (input.notes) {
    drawCallout(
      c,
      es ? 'Notas Adicionales' : 'Coordinator & Compliance Notes',
      [input.notes],
      'navy',
    );
  }

  drawSectionHeading(c, es ? 'Constancia y Firmas' : 'Administrative Issuance & Acknowledgment');
  c.page.drawLine({
    start: { x: MARGIN, y: c.y - 24 },
    end: { x: MARGIN + 235, y: c.y - 24 },
    thickness: 0.75,
    color: PALETTE.navy,
  });
  c.page.drawLine({
    start: { x: MARGIN + 275, y: c.y - 24 },
    end: { x: PAGE_W - MARGIN, y: c.y - 24 },
    thickness: 0.75,
    color: PALETTE.navy,
  });
  c.page.drawText('Choice Properties — Authorized Representative', { x: MARGIN, y: c.y - 36, size: 8, font: c.fonts.bold, color: PALETTE.navy });
  c.page.drawText(safeText(es ? 'Residente / Parte Receptora' : 'Resident / Receiving Party'), { x: MARGIN + 275, y: c.y - 36, size: 8, font: c.fonts.bold, color: PALETTE.navy });
  c.y -= 50;

  drawQrVerifyCard(c, input.qrVerifyToken);
  return await finalizeDocPdf(c);
}
