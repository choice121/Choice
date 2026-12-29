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

export type NoticeKind =
  | 'renewal_offer'
  | 'late_rent_notice'
  | 'pay_or_quit'
  | 'notice_of_entry'
  | 'lease_amendment_summary';

export interface NoticeRenderInput {
  docNumber: string;
  noticeKind: NoticeKind;
  app: Record<string, unknown>;
  stateLaw?: Record<string, unknown> | null;
  params?: {
    newRent?: number | null;
    newTermMonths?: number | null;
    responseDeadline?: string | null;
    amountPastDue?: number | null;
    lateFeeAmount?: number | null;
    cureDays?: number | null;
    entryDate?: string | null;
    entryTimeWindow?: string | null;
    entryPurpose?: string | null;
    amendmentSummary?: string | null;
    effectiveDate?: string | null;
  };
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildFormalNoticePDF(input: NoticeRenderInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const law = input.stateLaw || {};
  const p = input.params || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Residente' : 'Resident');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const stateCode = String(app.lease_state_code || law.state_code || '').toUpperCase();

  const headers: Record<NoticeKind, { enTitle: string; esTitle: string; enSub: string; esSub: string; badge: string; tone: 'emerald' | 'gold' | 'amber' | 'red' }> = {
    renewal_offer: {
      enTitle: 'LEASE RENEWAL OFFER NOTICE',
      esTitle: 'OFERTA FORMAL DE RENOVACIÓN DE CONTRATO',
      enSub: 'Official Tenancy Renewal Offer & Proposed Terms',
      esSub: 'Propuesta Oficial de Renovación de Arrendamiento',
      badge: es ? 'OFERTA DE RENOVACIÓN' : 'RENEWAL OFFER',
      tone: 'emerald',
    },
    late_rent_notice: {
      enTitle: 'OFFICIAL LATE RENT NOTICE',
      esTitle: 'AVISO OFICIAL DE RENTA VENCIDA',
      enSub: 'Account Past-Due Balance & Cure Reminder',
      esSub: 'Notificación de Saldo Vencido y Cargo por Demora',
      badge: es ? 'AVISO DE DEMORA' : 'PAST DUE NOTICE',
      tone: 'amber',
    },
    pay_or_quit: {
      enTitle: 'STATUTORY NOTICE TO PAY OR VACATE',
      esTitle: 'AVISO ESTATUTARIO DE PAGO O DESALOJO',
      enSub: 'Formal Statutory Cure Demand Notice',
      esSub: 'Requerimiento Estatutario Formal de Pago',
      badge: es ? 'AVISO ESTATUTARIO' : 'STATUTORY DEMAND',
      tone: 'red',
    },
    notice_of_entry: {
      enTitle: 'OFFICIAL NOTICE OF PROPERTY ENTRY',
      esTitle: 'AVISO OFICIAL DE INGRESO A LA PROPIEDAD',
      enSub: 'Statutory Advance Notice of Scheduled Entry',
      esSub: 'Notificación Previa de Ingreso Programado',
      badge: es ? 'AVISO DE INGRESO' : 'NOTICE OF ENTRY',
      tone: 'gold',
    },
    lease_amendment_summary: {
      enTitle: 'EXECUTED LEASE AMENDMENT SUMMARY',
      esTitle: 'RESUMEN OFICIAL DE ENMIENDA AL CONTRATO',
      enSub: 'Official Summary of Lease Modification',
      esSub: 'Registro de Modificación al Contrato de Arrendamiento',
      badge: es ? 'ENMIENDA OFICIAL' : 'LEASE AMENDMENT',
      tone: 'emerald',
    },
  };

  const hdr = headers[input.noticeKind];
  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? hdr.esTitle : hdr.enTitle,
    subtitle: es ? hdr.esSub : hdr.enSub,
    locale: es ? 'es' : 'en',
    badgeText: hdr.badge,
    badgeTone: hdr.tone,
  });

  drawSectionHeading(c, es ? 'Destinatario y Referencia del Contrato' : 'Notice Recipient & Tenancy Reference');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente(s)' : 'Resident(s)', tenantName],
      [es ? 'Dirección de la Propiedad' : 'Leased Premises', addr],
      [es ? 'ID de Contrato / Solicitud' : 'Lease / Application Ref.', appId],
    ],
    [
      [es ? 'Jurisdicción Estatal' : 'Governing State', stateCode || '-'],
      [es ? 'Renta Mensual Actual' : 'Current Monthly Rent', fmtMoney(app.monthly_rent || 0)],
      [es ? 'Vencimiento Actual del Contrato' : 'Current Lease Expiration', app.lease_end_date ? fmtDate(app.lease_end_date, es ? 'es' : 'en') : '-'],
    ],
  );

  if (input.noticeKind === 'renewal_offer') {
    const newRent = Number(p.newRent ?? app.monthly_rent ?? 0);
    const termMo = Number(p.newTermMonths ?? 12);
    const incNoticeDays = Number(law.rent_increase_notice_days ?? 30);
    drawSectionHeading(c, es ? 'Términos Propuestos de Renovación' : 'Proposed Renewal Terms');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Nueva Renta Mensual Propuesta' : 'Proposed Renewal Rent', fmtMoney(newRent)],
        [es ? 'Duración Propuesta' : 'Proposed Renewal Term', `${termMo} ${es ? 'meses' : 'months'}`],
      ],
      [
        [es ? 'Fecha Límite de Respuesta' : 'Offer Response Deadline', p.responseDeadline ? fmtDate(p.responseDeadline, es ? 'es' : 'en') : (es ? '14 días calendario' : '14 calendar days from issuance')],
        [es ? 'Plazo Legal de Preaviso Estatal' : 'Statutory Notice Standard', `${incNoticeDays} ${es ? 'días' : 'days'}`],
      ],
    );
    drawParagraph(
      c,
      es
        ? 'Para aceptar esta oferta de renovación o solicitar opciones de plazo alternativas, responda desde su Portal de Inquilino de Choice Properties o comuníquese con su coordinador de arrendamiento antes de la fecha límite.'
        : 'To accept this renewal offer or discuss alternative term options, respond inside your Choice Properties Tenant Portal or contact your leasing coordinator prior to the response deadline.',
    );
  } else if (input.noticeKind === 'late_rent_notice') {
    const pastDue = Number(p.amountPastDue ?? app.monthly_rent ?? 0);
    const lateFee = Number(p.lateFeeAmount ?? app.lease_late_fee_flat ?? 0);
    const totalDue = pastDue + lateFee;
    drawSectionHeading(c, es ? 'Desglose del Saldo Vencido' : 'Past-Due Balance Breakdown');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Renta Pendiente' : 'Past-Due Rent Principal', fmtMoney(pastDue)],
        [es ? 'Cargo por Demora Aplicable' : 'Contractual Late Fee', fmtMoney(lateFee)],
      ],
      [
        [es ? 'Saldo Total Exigible' : 'Total Past-Due Balance', fmtMoney(totalDue)],
        [es ? 'Estatuto de Cargos por Demora' : 'State Late-Fee Statute', String(law.statute_late_fees || 'Per executed Lease Agreement')],
      ],
    );
    drawCallout(
      c,
      es ? 'ACCIÓN REQUERIDA' : 'PROMPT SETTLEMENT REQUESTED',
      es
        ? ['Por favor regularice el saldo vencido de inmediato a través de su Portal de Inquilino para evitar cargos diarios adicionales o la emisión de un aviso estatutario formal.']
        : ['Please remit the past-due balance promptly via your Tenant Portal coordinator instructions to avoid additional daily accrual or formal statutory demand notices.'],
      'amber',
    );
  } else if (input.noticeKind === 'pay_or_quit') {
    const pastDue = Number(p.amountPastDue ?? app.monthly_rent ?? 0);
    const lateFee = Number(p.lateFeeAmount ?? 0);
    const cureDays = Number(p.cureDays ?? law.eviction_notice_nonpayment_days ?? 7);
    const statute = String(law.statute_eviction || `Applicable ${stateCode || 'state'} landlord-tenant statute`);
    drawSectionHeading(c, es ? 'Demanda Estatutaria de Pago o Entrega' : 'Statutory Cure Demand Details');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Plazo Legal para Subsanar' : 'Statutory Cure Period', `${cureDays} ${es ? 'días' : 'days'}`],
        [es ? 'Monto Total para Subsanar' : 'Total Cure Amount', fmtMoney(pastDue + lateFee)],
      ],
      [
        [es ? 'Referencia Estatutaria' : 'Governing Statute', statute],
        [es ? 'Fecha de Emisión' : 'Notice Date', fmtDate(new Date().toISOString(), es ? 'es' : 'en')],
      ],
    );
    drawCallout(
      c,
      es ? 'AVISO LEGAL OBLIGATORIO' : 'STATUTORY DEMAND NOTICE',
      es
        ? [
            `De conformidad con ${statute}, se le notifica formalmente que debe pagar el saldo total adeudado de ${fmtMoney(pastDue + lateFee)} dentro de los ${cureDays} días siguientes a la entrega de este aviso, o entregar la posesión pacífica de la propiedad.`,
          ]
        : [
            `Pursuant to ${statute}, formal demand is hereby made that you tender full payment of ${fmtMoney(pastDue + lateFee)} within ${cureDays} days of service of this notice, or surrender possession of the leased premises.`,
          ],
      'red',
    );
  } else if (input.noticeKind === 'notice_of_entry') {
    const minHours = Number(law.entry_notice_hours ?? 24);
    const statute = String(law.statute_entry || `Applicable ${stateCode || 'state'} entry notice law`);
    drawSectionHeading(c, es ? 'Detalles del Ingreso Programado' : 'Scheduled Entry Particulars');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Fecha Programada' : 'Scheduled Entry Date', p.entryDate ? fmtDate(p.entryDate, es ? 'es' : 'en') : (es ? 'Por confirmar' : 'Per schedule below')],
        [es ? 'Ventana Horaria' : 'Scheduled Time Window', p.entryTimeWindow || '9:00 AM – 5:00 PM Local Time'],
      ],
      [
        [es ? 'Motivo del Ingreso' : 'Purpose of Entry', p.entryPurpose || (es ? 'Mantenimiento preventivo o inspección de propiedad' : 'Preventive maintenance / property condition inspection')],
        [es ? 'Preaviso Estatutario Mínimo' : 'Statutory Advance Notice', `${minHours} ${es ? 'horas' : 'hours'} (${statute})`],
      ],
    );
    drawParagraph(
      c,
      es
        ? 'No es obligatorio que usted permanezca presente durante la visita programada salvo indicación contraria; nuestro personal o contratista autorizado asegurará la propiedad al finalizar.'
        : 'You are not required to be present during the scheduled entry window unless otherwise noted. Authorized personnel will secure the premises upon completion.',
    );
  } else {
    drawSectionHeading(c, es ? 'Resumen de la Enmienda Ejecutada' : 'Summary of Approved Lease Modification');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Fecha de Vigencia' : 'Effective Date', p.effectiveDate ? fmtDate(p.effectiveDate, es ? 'es' : 'en') : fmtDate(new Date().toISOString(), es ? 'es' : 'en')],
      ],
      [
        [es ? 'Contrato Vinculado' : 'Underlying Lease Ref.', appId],
      ],
    );
    drawBulletList(c, [
      p.amendmentSummary || (es ? 'Modificación registrada al contrato de arrendamiento residencial vigente.' : 'Executed modification recorded against the active Residential Lease Agreement.'),
      es
        ? 'Todas las demás cláusulas y condiciones del Contrato de Arrendamiento original permanecen vigentes sin cambios.'
        : 'All other covenants, terms, and conditions of the original executed Lease Agreement remain in full force and effect.',
    ]);
  }

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Observaciones Adicionales' : 'Additional Notice Terms', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
