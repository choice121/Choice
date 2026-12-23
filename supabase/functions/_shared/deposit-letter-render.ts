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

export interface DepositDeductionLine {
  category: string;
  description: string;
  amount: number;
  sort_order?: number;
}

export interface DepositLetterInput {
  docNumber: string;
  app: Record<string, unknown>;
  stateCode: string;
  stateName?: string | null;
  statuteRef?: string | null;
  returnDays: number;
  moveOutDate: string;
  returnDeadline: string;
  lateGenerated: boolean;
  totalDepositHeld: number;
  interestAccrued: number;
  amountWithheld: number;
  refundOwedToTenant: number;
  deductions: DepositDeductionLine[];
  adminNotes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

const CAT_LABELS: Record<string, string> = {
  rent_arrears: 'Unpaid Rent / Arrears',
  cleaning: 'Beyond-Wear Cleaning',
  damages: 'Property Damage Repair',
  unpaid_utilities: 'Unpaid Utilities',
  early_termination: 'Early Termination Fee',
  other: 'Other Authorized Deduction',
};

export async function buildDepositLetterPDF(input: DepositLetterInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || 'Resident';
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const balanceOwedByTenant = Math.max(
    0,
    Math.round((input.amountWithheld - (input.totalDepositHeld + input.interestAccrued)) * 100) / 100,
  );

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? 'LIQUIDACIÓN DE DEPÓSITO DE GARANTÍA' : 'SECURITY DEPOSIT ITEMIZATION & SETTLEMENT',
    subtitle: es ? 'Declaración Estatutaria de Depósito al Término del Arrendamiento' : 'Statutory End-of-Tenancy Security Deposit Accounting Letter',
    locale: es ? 'es' : 'en',
    badgeText: input.lateGenerated ? 'GENERATED PAST DEADLINE' : `COMPLIANT · ${input.stateCode || 'STATUTORY'}`,
    badgeTone: input.lateGenerated ? 'red' : 'emerald',
  });

  if (input.lateGenerated) {
    drawCallout(
      c,
      'GENERATED PAST STATUTORY DEADLINE NOTICE',
      [
        `This accounting statement was finalized after the ${input.returnDays}-day statutory return deadline (${fmtDate(input.returnDeadline, es ? 'es' : 'en')}) under ${input.stateCode} law. Both landlord and resident retain a permanent timestamped audit record of issuance.`,
      ],
      'red',
    );
  }

  drawParagraph(
    c,
    es
      ? `Estimado/a ${tenantName}: Conforme a la normativa aplicable del estado de ${input.stateName || input.stateCode}, presentamos el desglose oficial y definitivo del depósito de garantía correspondiente a la propiedad ubicada en ${addr} tras la entrega de posesión el ${fmtDate(input.moveOutDate, 'es')}.`
      : `Dear ${tenantName}: Pursuant to ${input.statuteRef || `${input.stateName || input.stateCode} landlord-tenant security deposit statutes`}, Choice Properties hereby delivers your official itemized Security Deposit Settlement Statement for ${addr} following move-out on ${fmtDate(input.moveOutDate, 'en')}.`,
  );

  drawSectionHeading(c, es ? 'Cronología Estatutaria y Resumen de Cuenta' : 'Statutory Compliance & Account Summary');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente Titular' : 'Former Resident', tenantName],
      [es ? 'Propiedad Arrendada' : 'Leased Property', addr],
      [es ? 'ID de Contrato / Solicitud' : 'Application / Lease Ref.', appId],
      [es ? 'Fecha de Entrega (Move-Out)' : 'Recorded Move-Out Date', fmtDate(input.moveOutDate, es ? 'es' : 'en')],
    ],
    [
      [es ? 'Jurisdicción Estatal' : 'Governing Jurisdiction', `${input.stateName || input.stateCode || '-'} (${input.returnDays}-day rule)`],
      [es ? 'Fecha Límite Estatutaria' : 'Statutory Return Deadline', fmtDate(input.returnDeadline, es ? 'es' : 'en')],
      [es ? 'Estatuto Aplicable' : 'Statutory Citation', input.statuteRef || 'Applicable State Residential Statute'],
      [es ? 'Reembolso Neto al Residente' : 'Net Refund Owed to Tenant', fmtMoney(input.refundOwedToTenant)],
    ],
  );

  drawSectionHeading(c, es ? 'Conciliación Financiera del Depósito' : 'Security Deposit Reconciliation');
  drawTable(
    c,
    [
      { header: es ? 'Concepto del Libro Contable' : 'Settlement Component', width: 394 },
      { header: es ? 'Importe' : 'Amount', width: 130, align: 'right' },
    ],
    [
      [es ? 'Total de Depósito(s) en Custodia (Seguridad + Llaves/Mascota)' : 'Total Security & Trust Deposits Held', fmtMoney(input.totalDepositHeld)],
      [es ? 'Intereses Estatutarios Acumulados' : 'Statutory Interest Accrued', fmtMoney(input.interestAccrued)],
      [es ? 'Total de Deducciones Detalladas Abajo' : 'Total Itemized Deductions Assessed', `- ${fmtMoney(input.amountWithheld)}`],
      [
        balanceOwedByTenant > 0
          ? (es ? 'REEMBOLSO AL INQUILINO ($0.00) / SALDO PENDIENTE' : 'NET TENANT REFUND ($0.00) / DEFICIENCY BALANCE')
          : (es ? 'REEMBOLSO NETO A FAVOR DEL INQUILINO' : 'NET REFUND OWED TO RESIDENT'),
        balanceOwedByTenant > 0 ? `$0.00 (Bal: ${fmtMoney(balanceOwedByTenant)})` : fmtMoney(input.refundOwedToTenant),
      ],
    ],
    { highlightLastRow: true },
  );

  drawSectionHeading(c, es ? 'Desglose Detallado de Deducciones' : 'Itemized Deduction Schedule');
  if (!input.deductions.length) {
    drawCallout(
      c,
      es ? 'SIN DEDUCCIONES — REEMBOLSO ÍNTEGRO' : 'NO DEDUCTIONS ASSESSED — 100% DEPOSIT REFUND',
      [
        es
          ? 'La propiedad fue devuelta sin cargos deducibles más allá del desgaste normal por uso. Se autoriza el reembolso del 100% del depósito en custodia.'
          : 'No deductions beyond ordinary wear and tear have been assessed. 100% of held deposit funds plus any applicable interest are authorized for refund.',
      ],
      'emerald',
    );
  } else {
    drawTable(
      c,
      [
        { header: '#', width: 28 },
        { header: es ? 'Categoría' : 'Category', width: 124 },
        { header: es ? 'Descripción Detallada' : 'Itemized Description', width: 272 },
        { header: es ? 'Importe' : 'Amount', width: 100, align: 'right' },
      ],
      [
        ...input.deductions.map((d, idx) => [
          String(idx + 1),
          CAT_LABELS[d.category] || d.category || 'Other',
          d.description || '-',
          fmtMoney(d.amount || 0),
        ]),
        ['', '', es ? 'TOTAL DEDUCCIONES DETALLADAS' : 'TOTAL ITEMIZED DEDUCTIONS', fmtMoney(input.amountWithheld)],
      ],
      { highlightLastRow: true },
    );
  }

  if (input.adminNotes && input.adminNotes.trim()) {
    drawCallout(c, es ? 'Notas del Coordinador' : 'Settlement Notes', [input.adminNotes.trim()], 'gold');
  }

  drawSectionHeading(c, es ? 'Aviso de Revisión y Procedimiento de Objeción' : 'Resident Dispute & Disbursement Procedure');
  drawParagraph(
    c,
    es
      ? 'Si considera que alguna deducción listada anteriormente requiere revisión adicional, puede presentar una objeción documentada directamente desde su Portal de Inquilino junto con evidencia fotográfica de su inspección de salida. Los reembolsos aprobados se emiten junto con su comprobante oficial de reembolso.'
      : 'If you wish to contest any itemized deduction above, you may submit a formal written dispute through your Choice Properties Tenant Portal referencing your move-out condition report. Approved refund disbursements are accompanied by an official SHA-256 refund receipt.',
    { size: 8.5 },
  );

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
