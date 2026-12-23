// Choice Properties — Anti-Scam, Property Representation & Landlord Trust Credentials (trust-cred-render.ts)
// Generates institutional PDFs for:
//   - property_representation (Official Property Management & Leasing Representation Certificate)
//   - payment_authorization_memo (Official Anti-Scam & Verified Payment Protocol Memo)
//   - landlord_annual_summary (Annual Landlord Tax & Year-End Owner Summary / 1099 Prep)
//   - maintenance_work_order (Maintenance Work Order Authorization & Completion Proof)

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

export type TrustCredMode =
  | 'property_representation'
  | 'payment_authorization_memo'
  | 'landlord_annual_summary'
  | 'maintenance_work_order';

export interface TrustCredInput {
  docNumber: string;
  mode: TrustCredMode;
  app?: Record<string, unknown> | null;
  property?: Record<string, unknown> | null;
  landlord?: Record<string, unknown> | null;
  leases?: Array<Record<string, unknown>>;
  receipts?: Array<Record<string, unknown>>;
  recipientName?: string | null;
  propertyAddress?: string | null;
  taxYear?: string | number | null;
  managementFeePct?: number | null;
  vendorName?: string | null;
  workOrderScope?: string | null;
  workOrderAmount?: number | null;
  effectiveDate?: string | null;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildTrustCredPDF(
  input: TrustCredInput,
): Promise<{ bytes: Uint8Array; sha256: string; pageCount: number }> {
  const es = input.locale === 'es';
  const app = input.app || {};
  const prop = input.property || {};
  const ll = input.landlord || {};
  const propAddr = String(
    input.propertyAddress ||
      (prop.address ? `${prop.address}${prop.city ? `, ${prop.city}` : ''}${prop.state ? `, ${prop.state}` : ''} ${prop.zip || ''}`.trim() : '') ||
      app.property_address ||
      'Property on File',
  );
  const ownerDisplay = String(
    ll.business_name || ll.contact_name || input.recipientName || 'Authorized Property Owner',
  );

  const meta = (() => {
    switch (input.mode) {
      case 'property_representation':
        return {
          title: es ? 'Certificado de Representación de Propiedad' : 'Property Representation Certificate',
          subtitle: es ? 'Autorización Oficial de Gestión y Arrendamiento' : 'Official Leasing & Management Authorization Proof',
          badge: es ? 'AGENTE AUTORIZADO' : 'AUTHORIZED AGENT',
          tone: 'emerald' as const,
        };
      case 'payment_authorization_memo':
        return {
          title: es ? 'Memorándum Oficial Anti-Fraude y Pagos' : 'Official Anti-Scam & Payment Protocol Memo',
          subtitle: es ? 'Canales Verificados y Protección al Solicitante' : 'Verified Channels & Applicant Fraud Protection Guide',
          badge: es ? 'CANALES VERIFICADOS' : 'VERIFIED CHANNELS',
          tone: 'gold' as const,
        };
      case 'landlord_annual_summary':
        return {
          title: es ? 'Resumen Anual Fiscal del Propietario' : 'Annual Owner Financial & 1099 Prep Summary',
          subtitle: es ? 'Conciliación Anual de Ingresos y Gastos' : 'Year-End Gross Rent, Fees & Net Disbursements',
          badge: `${input.taxYear || new Date().getUTCFullYear()} TAX PREP`,
          tone: 'gold' as const,
        };
      case 'maintenance_work_order':
        return {
          title: es ? 'Orden de Trabajo y Constancia de Reparación' : 'Work Order Authorization & Completion Proof',
          subtitle: es ? 'Registro Oficial de Mantenimiento y Costos' : 'Authorized Property Repair & Vendor Sign-Off',
          badge: es ? 'ORDEN REGISTRADA' : 'WORK ORDER',
          tone: 'emerald' as const,
        };
    }
  })();

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: meta.title,
    subtitle: meta.subtitle,
    division: es ? 'CONFIANZA, CUMPLIMIENTO Y PROPIETARIOS' : 'TRUST, COMPLIANCE & OWNER SERVICES',
    badgeText: meta.badge,
    badgeTone: meta.tone,
    locale: es ? 'es' : 'en',
  });

  if (input.mode === 'property_representation') {
    drawSectionHeading(c, es ? 'Propiedad y Representación Verificada' : 'Verified Property & Authorized Representation');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Dirección Oficial del Inmueble' : 'Authorized Property Address', propAddr],
        [es ? 'Representante Autorizado' : 'Authorized Leasing Manager', 'Choice Properties — Residential Leasing Operations'],
        [es ? 'Teléfono Oficial Verificado' : 'Verified Official Phone', '707-706-3137'],
      ],
      [
        [es ? 'Propietario / Entidad Titular' : 'Owner / Portfolio Account', ownerDisplay],
        [es ? 'ID de Propiedad en Sistema' : 'Registry Property ID', String(prop.id || app.property_id || input.docNumber)],
        [es ? 'Estado de Autorización' : 'Authorization Status', es ? 'ACTIVA Y VIGENTE' : 'ACTIVE & IN GOOD STANDING'],
      ],
    );
    drawCallout(
      c,
      es ? 'CERTIFICACIÓN ANTI-FRAUDE DE REPRESENTACIÓN' : 'OFFICIAL LEASING AUTHORITY ATTESTATION',
      es
        ? [
            `Choice Properties confirma formalmente su autorización vigente para comercializar, evaluar solicitudes, coordinar recorridos privados y gestionar la ejecución del contrato de arrendamiento para ${propAddr}.`,
            'Cualquier solicitante o socio puede escanear el código QR inferior para confirmar este certificado directamente en el portal oficial de Choice Properties.',
          ]
        : [
            `Choice Properties formally attests that it is the authorized leasing and management representative for ${propAddr}, including applicant screening, private tour coordination, reservation handling, and lease execution.`,
            'Prospective residents and partner institutions may scan the QR seal below to confirm this authorization live on our official verification portal.',
          ],
      'emerald',
    );
  } else if (input.mode === 'payment_authorization_memo') {
    drawSectionHeading(c, es ? 'Destinatario y Propiedad' : 'Applicant & Property Reference');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Emitido Para' : 'Prepared For', String(input.recipientName || (`${app.first_name || ''} ${app.last_name || ''}`.trim()) || 'Prospective Resident')],
        [es ? 'Propiedad de Interés' : 'Subject Property', propAddr],
      ],
      [
        [es ? 'Sitio Web Oficial' : 'Official Portal Domain', 'choice-properties-site.pages.dev'],
        [es ? 'Línea Oficial Verificada' : 'Official Leasing Line', '707-706-3137'],
      ],
    );
    drawSectionHeading(c, es ? 'Reglas Oficiales de Protección Contra Fraudes' : 'Mandatory Anti-Scam & Payment Verification Rules');
    drawBulletList(c, es
      ? [
          'Recibo Numerado Obligatorio: Todo pago verificado (tarifa de $50, depósito de reserva, mudanza o renta) genera inmediatamente un recibo oficial numerado con código QR verificable.',
          'Depósito de Reserva 100% Reembolsable: Antes de la firma del contrato, su depósito de reserva es 100% reembolsable incluso si decide no continuar, y al firmarse el contrato se acredita al 100% hacia su mudanza.',
          'Verificación de Documentos: Nunca confíe en capturas de pantalla editadas; valide cualquier contrato, carta o recibo en https://choice-properties-site.pages.dev/verify-lease.html.',
          'Canales Autorizados: Los pagos se coordinan únicamente mediante los canales oficiales mostrados en su Portal del Residente y se confirman mediante correo oficial del sistema.',
        ]
      : [
          'Mandatory Numbered Receipt: Every verified payment (screening fee, holding deposit, move-in balance, or rent) immediately generates a numbered Choice Properties receipt with an independent SHA-256 QR seal.',
          '100% Refundable Holding Deposit Rule: Prior to full lease signing, holding deposits remain 100% refundable even if you choose not to proceed, and credit 100% toward move-in costs upon lease execution.',
          'Independent Document Verification: Never rely on unverified screenshots—confirm any Choice Properties letter, receipt, or lease live at https://choice-properties-site.pages.dev/verify-lease.html.',
          'Authorized Coordination Only: Payment instructions are coordinated exclusively through verified Choice Properties channels reflected inside your Tenant Portal.',
        ]);
  } else if (input.mode === 'landlord_annual_summary') {
    const yearStr = String(input.taxYear || new Date().getUTCFullYear());
    const receipts = (input.receipts || []).filter((r) => String(r.status || 'issued') !== 'void');
    const yearReceipts = receipts.filter((r) => {
      const dt = String(r.paid_at || r.issued_at || '');
      return !dt || dt.startsWith(yearStr);
    });
    const grossIn = yearReceipts
      .filter((r) => String(r.receipt_type || '') !== 'refund')
      .reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0);
    const totalRefunds = yearReceipts
      .filter((r) => String(r.receipt_type || '') === 'refund')
      .reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0);
    const feePct = input.managementFeePct != null ? Number(input.managementFeePct) : 8;
    const estMgmtFee = Math.round(grossIn * (feePct / 100) * 100) / 100;
    const netOwner = Math.max(0, Math.round((grossIn - totalRefunds - estMgmtFee) * 100) / 100);

    drawSectionHeading(c, es ? 'Perfil Fiscal del Propietario' : 'Owner & Portfolio Tax Summary Profile');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Propietario / Entidad' : 'Owner / Legal Name', ownerDisplay],
        [es ? 'Correo Electrónico' : 'Owner Email', String(ll.email || '-')],
      ],
      [
        [es ? 'Año Fiscal' : 'Tax Reporting Year', yearStr],
        [es ? 'Contratos Registrados' : 'Associated Leases', String((input.leases || []).length)],
      ],
    );

    drawSectionHeading(c, es ? `Conciliación Anual ${yearStr}` : `${yearStr} Annual Income & Fee Summary (1099 Prep)`);
    drawTable(
      c,
      [
        { header: es ? 'Concepto Financiero' : 'Annual Ledger Line Item', width: 384 },
        { header: es ? 'Monto' : 'Amount', width: 140, align: 'right' },
      ],
      [
        [es ? `Ingresos Brutos Recibidos (${yearReceipts.length} recibos)` : `Gross Verified Collections (${yearReceipts.length} receipts)`, fmtMoney(grossIn)],
        [es ? 'Reembolsos Emitidos' : 'Less: Verified Refunds Issued', `-${fmtMoney(totalRefunds)}`],
        [es ? `Tarifa Estimada de Administración (${feePct}%)` : `Less: Management / Leasing Fees (${feePct}%)`, `-${fmtMoney(estMgmtFee)}`],
        [es ? 'INGRESO NETO ESTIMADO DEL PROPIETARIO' : 'NET OWNER POSITION / DISTRIBUTION', fmtMoney(netOwner)],
      ],
      { highlightLastRow: true },
    );

    drawCallout(
      c,
      es ? 'Nota Contable de Fin de Año' : 'Year-End Accounting & CPA Notice',
      es
        ? [
            'Este resumen anual consolida los recibos oficiales emitidos dentro del periodo fiscal indicado para asistir con su contabilidad y preparación de formularios 1099.',
          ]
        : [
            'This annual statement consolidates verified platform receipts within the specified tax year to assist your CPA and 1099 year-end tax preparation.',
          ],
      'navy',
    );
  } else {
    const amt = Number(input.workOrderAmount || 0);
    drawSectionHeading(c, es ? 'Detalle de Orden de Trabajo' : 'Work Order & Repair Authorization Details');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Propiedad' : 'Property Address', propAddr],
        [es ? 'Contratista / Proveedor' : 'Vendor / Technician', String(input.vendorName || (es ? 'Proveedor Autorizado' : 'Authorized Service Vendor'))],
        [es ? 'Propietario' : 'Owner Account', ownerDisplay],
      ],
      [
        [es ? 'Fecha de Ejecución / Autorización' : 'Completion / Service Date', input.effectiveDate ? fmtDate(input.effectiveDate, c.locale) : fmtDate(c.issuedAt, c.locale)],
        [es ? 'Costo Total Verificado' : 'Authorized Repair Amount', fmtMoney(amt)],
        [es ? 'Estado' : 'Work Order Status', es ? 'AUTORIZADA Y COMPLETADA' : 'AUTHORIZED & COMPLETED'],
      ],
    );
    drawSectionHeading(c, es ? 'Alcance del Trabajo y Evidencia' : 'Authorized Scope of Work & Sign-Off');
    drawParagraph(
      c,
      String(
        input.workOrderScope ||
          (es
            ? 'Mantenimiento general, revisión preventiva y reparación autorizada conforme a los estándares operativos de Choice Properties.'
            : 'Authorized property maintenance, preventive servicing, and repair completed under Choice Properties operational standards.'),
      ),
    );
  }

  if (input.notes) {
    drawCallout(
      c,
      es ? 'Notas Adicionales' : 'Administrative Notes',
      [input.notes],
      'navy',
    );
  }

  drawSectionHeading(c, es ? 'Emisión Oficial' : 'Authorized Institutional Sign-Off');
  c.page.drawLine({
    start: { x: MARGIN, y: c.y - 22 },
    end: { x: MARGIN + 240, y: c.y - 22 },
    thickness: 0.75,
    color: PALETTE.navy,
  });
  c.page.drawText('Choice Properties — Operations & Compliance', {
    x: MARGIN,
    y: c.y - 34,
    size: 8.2,
    font: c.fonts.bold,
    color: PALETTE.navy,
  });
  c.y -= 48;

  drawQrVerifyCard(c, input.qrVerifyToken);
  return await finalizeDocPdf(c);
}
