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
} from './doc-kit.ts';

export interface LandlordDocInput {
  docNumber: string;
  mode: 'landlord_authorization' | 'landlord_statement';
  landlord: Record<string, unknown>;
  properties?: Array<Record<string, unknown>>;
  leases?: Array<Record<string, unknown>>;
  receipts?: Array<Record<string, unknown>>;
  periodLabel?: string | null;
  managementFeePct?: number | null;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildLandlordDocPDF(input: LandlordDocInput) {
  const es = input.locale === 'es';
  const ll = input.landlord || {};
  const isStmt = input.mode === 'landlord_statement';
  const ownerName = String(ll.contact_name || ll.business_name || ll.email || 'Property Owner');
  const bizName = String(ll.business_name || ownerName);
  const props = input.properties || [];
  const leases = input.leases || [];
  const receipts = input.receipts || [];

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: isStmt
      ? (es ? 'ESTADO FINANCIERO DEL PROPIETARIO' : 'OWNER MONTHLY SETTLEMENT STATEMENT')
      : (es ? 'AUTORIZACIÓN DE GESTIÓN Y ARRENDAMIENTO' : 'LANDLORD LEASING AUTHORIZATION'),
    subtitle: isStmt
      ? (es ? 'Resumen Oficial de Ingresos y Desembolso del Portafolio' : 'Official Owner Portfolio Financial & Occupancy Statement')
      : (es ? 'Acuerdo de Representación de Arrendamiento y Gestión' : 'Official Owner Leasing & Management Authorization Agreement'),
    division: es ? 'SERVICIOS PARA PROPIETARIOS' : 'OWNER & PORTFOLIO SERVICES',
    locale: es ? 'es' : 'en',
    badgeText: isStmt ? (input.periodLabel || 'MONTHLY STATEMENT') : 'EXECUTED AUTHORIZATION',
    badgeTone: 'gold',
  });

  drawSectionHeading(c, es ? 'Titular y Portafolio Registrado' : 'Owner & Portfolio Profile');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Propietario / Entidad' : 'Owner / Legal Entity', bizName],
      [es ? 'Contacto Autorizado' : 'Authorized Contact', ownerName],
      [es ? 'Correo Electrónico' : 'Owner Email', String(ll.email || '-')],
    ],
    [
      [es ? 'ID de Propietario' : 'Landlord ID', String(ll.id || '-')],
      [es ? 'Propiedades Vinculadas' : 'Portfolio Units', `${props.length}`],
      [es ? 'Contratos Activos' : 'Active Leases', `${leases.length}`],
    ],
  );

  if (isStmt) {
    const feePct = Number(input.managementFeePct ?? ll.management_fee_pct ?? 8);
    const propById = new Map<string, Record<string, unknown>>();
    for (const p of props) propById.set(String(p.id), p);

    let grossCollected = 0;
    let totalDeposits = 0;
    const rows: string[][] = [];

    if (receipts.length > 0) {
      for (const r of receipts.slice(0, 20)) {
        const amt = Number(r.amount || 0);
        const rt = String(r.receipt_type || '');
        if (rt === 'refund') {
          grossCollected -= amt;
        } else if (rt === 'security_deposit' || rt === 'holding_deposit') {
          totalDeposits += amt;
        } else if (['monthly_rent', 'move_in_balance', 'late_fee', 'pet_fee'].includes(rt)) {
          grossCollected += amt;
        }
        rows.push([
          String(r.receipt_number || rt),
          rt.replace(/_/g, ' ').toUpperCase(),
          fmtDate(r.paid_at, es ? 'es' : 'en'),
          rt === 'refund' ? `- ${fmtMoney(amt)}` : fmtMoney(amt),
        ]);
      }
    } else if (leases.length > 0) {
      for (const l of leases.slice(0, 20)) {
        const rent = Number(l.monthly_rent || 0);
        const dep = Number(l.security_deposit || 0);
        grossCollected += rent;
        totalDeposits += dep;
        rows.push([
          String(l.property_address || propById.get(String(l.listing_id))?.address || l.app_id || 'Unit'),
          String(l.lease_status || 'active').toUpperCase(),
          fmtDate(l.lease_start_date, es ? 'es' : 'en'),
          fmtMoney(rent),
        ]);
      }
    } else {
      for (const p of props.slice(0, 20)) {
        const rent = Number(p.monthly_rent || 0);
        rows.push([
          String(p.address || p.title || p.id),
          String(p.status || 'listed').toUpperCase(),
          fmtDate(p.updated_at || new Date().toISOString(), es ? 'es' : 'en'),
          fmtMoney(rent),
        ]);
      }
    }

    const mgmtFee = Math.round((grossCollected * (feePct / 100)) * 100) / 100;
    const netDisbursement = Math.max(0, Math.round((grossCollected - mgmtFee) * 100) / 100);

    drawSectionHeading(c, es ? 'Resumen Financiero del Período' : 'Financial Settlement Summary');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Período del Estado' : 'Statement Period', input.periodLabel || fmtDate(new Date().toISOString(), es ? 'es' : 'en')],
        [es ? 'Ingresos Brutos Registrados' : 'Gross Lease Revenue Recorded', fmtMoney(grossCollected)],
      ],
      [
        [es ? `Honorarios de Gestión (${feePct}%)` : `Management Commission (${feePct}%)`, `- ${fmtMoney(mgmtFee)}`],
        [es ? 'Desembolso Neto al Propietario' : 'Net Owner Disbursement', fmtMoney(netDisbursement)],
      ],
    );

    if (totalDeposits > 0) {
      drawParagraph(
        c,
        es
          ? `Depósitos en Fideicomiso / Garantía bajo custodia: ${fmtMoney(totalDeposits)}.`
          : `Escrowed Security & Holding Deposits Currently Held in Trust: ${fmtMoney(totalDeposits)}.`,
        { bold: true },
      );
    }

    if (rows.length > 0) {
      drawSectionHeading(c, es ? 'Detalle de Movimientos y Unidades' : 'Itemized Ledger / Portfolio Schedule');
      rows.push([
        es ? 'DESEMBOLSO NETO ESTABLECIDO AL PROPIETARIO' : 'NET OWNER SETTLEMENT DISBURSEMENT',
        '',
        '',
        fmtMoney(netDisbursement),
      ]);
      drawTable(
        c,
        [
          { header: es ? 'Propiedad / Recibo' : 'Property / Receipt', width: 234 },
          { header: es ? 'Tipo / Estado' : 'Category / Status', width: 100 },
          { header: es ? 'Fecha' : 'Date', width: 100 },
          { header: es ? 'Importe' : 'Amount', width: 90, align: 'right' },
        ],
        rows,
        { highlightLastRow: true },
      );
    }
  } else {
    drawParagraph(
      c,
      es
        ? `Por medio del presente documento, ${bizName} autoriza oficialmente a Choice Properties a comercializar, recibir solicitudes residenciales, coordinar verificaciones de solicitantes, recaudar tarifas y depósitos de reserva (conforme a nuestra política vigente) y gestionar la firma electrónica de contratos para las propiedades descritas.`
        : `By this Authorization Agreement, ${bizName} ("Owner") formally authorizes Choice Properties ("Manager") to market, process residential rental applications, conduct tenant screening coordination, collect holding deposits and initial settlements per Choice Properties policy, and administer lease execution for the properties itemized below.`,
    );

    if (props.length > 0) {
      drawSectionHeading(c, es ? 'Propiedades Autorizadas' : 'Authorized Portfolio Properties');
      drawTable(
        c,
        [
          { header: es ? 'Dirección' : 'Property Address', width: 284 },
          { header: es ? 'Ciudad / Estado' : 'City / State', width: 130 },
          { header: es ? 'Renta Objetivo' : 'Target Rent', width: 110, align: 'right' },
        ],
        props.slice(0, 20).map((p) => [
          String(p.address || p.title || p.id),
          [p.city, p.state].filter(Boolean).join(', ') || '-',
          fmtMoney(p.monthly_rent || 0),
        ]),
      );
    }

    drawSectionHeading(c, es ? 'Estándares de Cumplimiento y Políticas Aplicables' : 'Platform Standards & Fiduciary Terms');
    drawBulletList(
      c,
      es
        ? [
            'Igualdad de Vivienda y FCRA: Todas las evaluaciones se ejecutan bajo cumplimiento estricto de la Ley de Vivienda Justa y FCRA.',
            'Custodia de Depósitos: Los depósitos de reserva previos a la firma del contrato son 100% reembolsables; tras la ejecución del contrato, los depósitos de garantía se custodian conforme a la ley estatal.',
            'Inspecciones y Auditoría: Toda entrega y devolución de llaves queda documentada con informes fotográficos sellados mediante SHA-256.',
          ]
        : [
            'Fair Housing & Statutory Compliance: Manager markets and underwrites all units in strict compliance with the federal Fair Housing Act, FCRA, and applicable state landlord-tenant statutes.',
            'Deposit Escrow & Pre-Lease Guarantee: Holding deposits remain 100% refundable prior to lease signing and convert dollar-for-dollar upon lease execution; statutory security deposits remain segregated in trust.',
            'Auditable Documentation: All executed leases, condition inspections, payment receipts, and deposit settlement letters carry tamper-evident SHA-256 verification seals.',
          ],
    );
  }

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Notas Adicionales' : 'Agreement / Statement Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
