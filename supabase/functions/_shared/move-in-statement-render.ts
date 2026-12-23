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

export interface MoveInStatementInput {
  docNumber: string;
  app: Record<string, unknown>;
  receipts?: Array<Record<string, unknown>>;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
  notes?: string | null;
}

export async function buildMoveInStatementPDF(input: MoveInStatementInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Residente' : 'Resident');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');

  const rent = Number(app.prorated_first_month ?? app.first_month_rent ?? app.monthly_rent ?? 0);
  const lastMonth = Number(app.last_month_rent ?? 0);
  const secDep = Number(app.security_deposit ?? app.monthly_rent ?? 0);
  const adminFee = Number(app.admin_fee ?? 0);
  const keyDep = Number(app.key_deposit ?? 0);
  const parkingFee = Number(app.parking_fee ?? 0);
  const cleaningFee = Number(app.cleaning_fee ?? 0);
  const petDep = Number(app.pet_deposit ?? 0);
  const petRent = Number(app.pet_rent ?? 0);

  const chargeRows: Array<[string, number]> = [];
  if (rent > 0) {
    chargeRows.push([
      app.prorated_first_month != null
        ? (es ? 'Primer Mes de Renta (Prorrateado)' : 'First Month Rent (Prorated)')
        : (es ? 'Primer Mes de Renta' : 'First Month Rent'),
      rent,
    ]);
  }
  if (lastMonth > 0) chargeRows.push([es ? 'Último Mes de Renta' : 'Last Month Rent', lastMonth]);
  if (secDep > 0) chargeRows.push([es ? 'Depósito de Garantía (1x Renta)' : 'Security Deposit (1x Monthly Rent)', secDep]);
  if (adminFee > 0) chargeRows.push([es ? 'Tarifa Administrativa de Arrendamiento' : 'Lease Administrative Fee', adminFee]);
  if (keyDep > 0) chargeRows.push([es ? 'Depósito de Llaves / Acceso' : 'Key / Access Device Deposit', keyDep]);
  if (parkingFee > 0) chargeRows.push([es ? 'Tarifa de Estacionamiento' : 'Monthly / Initial Parking Fee', parkingFee]);
  if (cleaningFee > 0) chargeRows.push([es ? 'Tarifa de Preparación / Limpieza' : 'Turn / Cleaning Fee', cleaningFee]);
  if (petDep > 0) chargeRows.push([es ? 'Depósito de Mascota' : 'Pet Deposit', petDep]);
  if (petRent > 0) chargeRows.push([es ? 'Renta Mensual de Mascota' : 'Monthly Pet Rent', petRent]);

  let grossTotal = chargeRows.reduce((s, r) => s + r[1], 0);
  if (grossTotal <= 0 && Number(app.move_in_costs || 0) > 0) {
    grossTotal = Number(app.move_in_costs);
    chargeRows.push([es ? 'Total Bruto de Mudanza Programado' : 'Scheduled Gross Move-In Settlement', grossTotal]);
  }

  const creditRows: Array<[string, number]> = [];
  const holdCredit = app.holding_fee_paid === true
    ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0))
    : 0;
  if (holdCredit > 0) {
    creditRows.push([es ? 'Crédito Aplicado: Depósito de Reserva (Holding Deposit)' : 'Credit Applied: Verified Holding Deposit', holdCredit]);
  }

  const paidLedgerCredits = (input.receipts || []).filter((r) => {
    const rt = String(r.receipt_type || '');
    return r.status === 'issued' && ['move_in_balance', 'security_deposit', 'monthly_rent'].includes(rt);
  });
  for (const r of paidLedgerCredits) {
    const amt = Number(r.amount || 0);
    if (amt > 0) {
      creditRows.push([
        `${es ? 'Pago Registrado' : 'Verified Payment'}: ${String(r.receipt_number || r.receipt_type)}`,
        amt,
      ]);
    }
  }

  const totalCredits = creditRows.reduce((s, r) => s + r[1], 0);
  const netBalanceDue = Math.max(0, Math.round((grossTotal - totalCredits) * 100) / 100);

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? 'ESTADO DE LIQUIDACIÓN DE MUDANZA' : 'MOVE-IN SETTLEMENT STATEMENT',
    subtitle: es ? 'Desglose Oficial de Saldo y Créditos de Mudanza' : 'Itemized Move-In Financial Settlement & Credit Statement',
    locale: es ? 'es' : 'en',
    badgeText: netBalanceDue <= 0 ? (es ? 'SALDO LIQUIDADO' : 'SETTLED IN FULL') : (es ? `SALDO: ${fmtMoney(netBalanceDue)}` : `BALANCE DUE: ${fmtMoney(netBalanceDue)}`),
    badgeTone: netBalanceDue <= 0 ? 'emerald' : 'gold',
  });

  drawParagraph(
    c,
    es
      ? 'Este Estado de Liquidación de Mudanza detalla todos los cargos iniciales del arrendamiento, los créditos verificados (incluyendo el 100% del Depósito de Reserva) y el saldo neto pendiente antes o al momento de la entrega de llaves.'
      : 'This official Move-In Settlement Statement itemizes all initial lease charges, verified payment credits (including 100% of any paid Holding Deposit), and the net remaining balance required prior to key handover.',
  );

  drawSectionHeading(c, es ? 'Resumen del Arrendamiento' : 'Lease & Resident Summary');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente Titular' : 'Primary Resident', tenantName],
      [es ? 'Correo Electrónico' : 'Email Address', String(app.email || '-')],
      [es ? 'Propiedad' : 'Property Address', addr],
      [es ? 'ID de Solicitud' : 'Application Ref.', appId],
    ],
    [
      [es ? 'Inicio del Contrato' : 'Lease Start Date', app.lease_start_date ? fmtDate(app.lease_start_date, es ? 'es' : 'en') : '-'],
      [es ? 'Mudanza Programada' : 'Target Move-In Date', (app.move_in_date_actual || app.lease_start_date) ? fmtDate(app.move_in_date_actual || app.lease_start_date, es ? 'es' : 'en') : '-'],
      [es ? 'Total Bruto de Mudanza' : 'Gross Move-In Charges', fmtMoney(grossTotal)],
      [es ? 'Saldo Neto Pendiente' : 'Net Remaining Due', fmtMoney(netBalanceDue)],
    ],
  );

  drawSectionHeading(c, es ? 'Desglose de Cargos y Créditos Aplicados' : 'Itemized Charges & Applied Credits');
  const tableRows: string[][] = [
    ...chargeRows.map(([lbl, amt]) => [lbl, es ? 'Cargo inicial' : 'Move-in charge', fmtMoney(amt)]),
    [es ? 'Subtotal de Cargos Brutos de Mudanza' : 'Gross Move-In Charges Subtotal', '', fmtMoney(grossTotal)],
    ...creditRows.map(([lbl, amt]) => [lbl, es ? 'Crédito verificado' : 'Verified credit', `- ${fmtMoney(amt)}`]),
    [es ? 'SALDO NETO PENDIENTE PARA MUDANZA' : 'NET REMAINING BALANCE DUE AT MOVE-IN', es ? 'USD' : 'USD', fmtMoney(netBalanceDue)],
  ];
  drawTable(
    c,
    [
      { header: es ? 'Concepto' : 'Line Item', width: 294 },
      { header: es ? 'Categoría' : 'Category', width: 120 },
      { header: es ? 'Importe' : 'Amount', width: 110, align: 'right' },
    ],
    tableRows,
    { highlightLastRow: true },
  );

  drawCallout(
    c,
    es ? 'COORDINACIÓN DE PAGO Y VERIFICACIÓN' : 'PAYMENT COORDINATION & VERIFICATION NOTE',
    es
      ? [
          'Choice Properties nunca publica datos bancarios estáticos en correos o documentos descargables. El pago del saldo pendiente se coordina directamente a través de su Portal de Inquilino o con su coordinador oficial.',
          'Cada pago confirmado genera automáticamente un recibo oficial con sello SHA-256.',
        ]
      : [
          'Choice Properties never embeds static bank routing or wire details inside PDFs. Remaining balance payment is coordinated directly via your official Tenant Portal or leasing coordinator.',
          'Upon confirmation, an official cryptographically verified payment receipt is issued immediately to your vault.',
        ],
    'navy',
  );

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Notas Adicionales' : 'Coordinator Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
