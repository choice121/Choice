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
import { getDirectTenantPortalUrl, getSiteUrl } from './config.ts';

export interface WelcomePacketInput {
  docNumber: string;
  app: Record<string, unknown>;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
  notes?: string | null;
}

export async function buildWelcomePacketPDF(input: WelcomePacketInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Residente' : 'Resident');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const moveDate = app.move_in_date_actual || app.lease_start_date || null;
  const dueDay = Number(app.rent_due_day_of_month || 1);
  const portalUrl = getDirectTenantPortalUrl(appId);
  const inspectionUrl = `${getSiteUrl()}/tenant/inspection.html?app_id=${encodeURIComponent(appId)}&type=move_in`;

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: es ? 'PAQUETE DE BIENVENIDA AL HOGAR' : 'RESIDENT WELCOME HOME PACKET',
    subtitle: es ? 'Guía Oficial de Mudanza y Orientación Residencial' : 'Official Move-In Orientation & Resident Guide',
    locale: es ? 'es' : 'en',
    badgeText: es ? 'BIENVENIDO/A A CASA' : 'WELCOME HOME',
    badgeTone: 'emerald',
  });

  drawParagraph(
    c,
    es
      ? `¡Bienvenido/a a su nuevo hogar en ${addr}! Este Paquete de Bienvenida reúne los protocolos clave de entrega de llaves, su obligación de inspección inicial dentro de 48 horas a 7 días, activación de servicios básicos y canales oficiales de soporte.`
      : `Welcome home to ${addr}! This Resident Welcome Packet outlines key handover procedures, your initial property condition inspection window, utility setup steps, and your official Choice Properties resident portal resources.`,
  );

  drawSectionHeading(c, es ? 'Resumen del Arrendamiento y Portal' : 'Tenancy Quick Reference');
  drawKeyValueGrid(
    c,
    [
      [es ? 'Residente' : 'Primary Resident', tenantName],
      [es ? 'Dirección de la Propiedad' : 'Property Address', addr],
      [es ? 'Referencia de Contrato' : 'Application / Lease Ref.', appId],
      [es ? 'Fecha de Inicio / Mudanza' : 'Move-In Date', moveDate ? fmtDate(moveDate, es ? 'es' : 'en') : '-'],
    ],
    [
      [es ? 'Renta Mensual' : 'Monthly Rent', fmtMoney(app.monthly_rent || 0)],
      [es ? 'Día de Vencimiento' : 'Monthly Rent Due Day', `${dueDay}${es ? ' de cada mes' : 'st/th of each month'}`],
      [es ? 'Portal del Inquilino' : 'Resident Portal', portalUrl],
      [es ? 'Inspección de Mudanza' : 'Move-In Inspection Link', inspectionUrl],
    ],
  );

  drawSectionHeading(c, es ? 'Protocolo de Inspección de Condición (48 Horas a 7 Días)' : 'Move-In Condition Inspection Protocol (48 Hrs – 7 Days)');
  drawCallout(
    c,
    es ? 'PROTEJA SU DEPÓSITO DE GARANTÍA DESDE EL DÍA 1' : 'PROTECT YOUR SECURITY DEPOSIT FROM DAY ONE',
    es
      ? [
          'Complete la inspección fotográfica habitación por habitación en el enlace de inspección de su portal dentro de las primeras 48 horas a 7 días desde la entrega de llaves.',
          'Una vez enviada, se genera un Informe Fotográfico Oficial con firmas digitales y verificación QR que protege tanto al residente como al propietario.',
        ]
      : [
          'Complete your guided room-by-room photo inspection through the Tenant Portal inspection link within 48 hours to 7 days of key handover.',
          'Upon submission, Choice Properties compiles a timestamped photographic inspection PDF verified with dual signatures and QR seal to protect your security deposit.',
        ],
    'emerald',
  );

  drawSectionHeading(c, es ? 'Lista de Verificación Previa y de Mudanza' : 'Move-In Activation Checklist');
  drawBulletList(
    c,
    es
      ? [
          'Entrega de Llaves y Acceso: Verifique que todas las llaves, controles de garaje y códigos de acceso coincidan con el acta de entrega.',
          'Servicios Públicos y Seguros: Active las cuentas de electricidad, gas, agua/basura según la matriz de responsabilidades del contrato y mantenga vigente su seguro de inquilino si aplica.',
          'Pagos y Recibos Oficiales: Todos los pagos de renta y liquidaciones quedan registrados en el libro financiero de su portal con recibo descargable en PDF.',
          'Mantenimiento y Emergencias: Para emergencias urgentes (fugas activas, falla eléctrica o calefacción crítica), comuníquese de inmediato por el canal de soporte del portal.',
        ]
      : [
          'Key Handover & Access Verification: Confirm all door keys, mailbox keys, garage remotes, and smart lock codes operate cleanly at move-in.',
          'Utilities & Renter Insurance: Activate tenant-responsible utilities effective your lease start date per your Utility Matrix addendum and maintain required renter coverage.',
          'Rent Ledger & Official Receipts: Every rent payment or move-in settlement posts directly to your Resident Ledger with downloadable SHA-256 receipts.',
          'Maintenance & Urgent Repairs: Submit standard work orders via your Tenant Portal; report urgent habitability issues (active leaks, power/heat loss) immediately.',
        ],
  );

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Instrucciones de Entrega de Llaves' : 'Move-In & Key Handover Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
