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
} from './doc-kit.ts';
import { getSiteUrl } from './config.ts';

export interface AdverseOrCreditInput {
  docNumber: string;
  mode: 'adverse_action_notice' | 'application_credit_cert';
  app: Record<string, unknown>;
  creditRow?: Record<string, unknown> | null;
  reasons?: string[];
  cra?: {
    name?: string;
    address?: string;
    phone?: string;
    website?: string;
    creditScore?: string | number;
    scoreRange?: string;
    keyFactors?: string[];
  } | null;
  notes?: string | null;
  qrVerifyToken: string;
  locale?: 'en' | 'es';
}

export async function buildAdverseOrCreditPDF(input: AdverseOrCreditInput) {
  const es = input.locale === 'es';
  const app = input.app || {};
  const isCredit = input.mode === 'application_credit_cert';
  const tenantName = [app.first_name, app.last_name].filter(Boolean).join(' ') || (es ? 'Solicitante' : 'Applicant');
  const addr = String(app.property_address || 'Property on File');
  const appId = String(app.app_id || '');
  const cr = input.creditRow || {};

  const c = await createDocSession({
    docNumber: input.docNumber,
    docTitle: isCredit
      ? (es ? 'CERTIFICADO DE CRÉDITOS DE SOLICITUD' : 'APPLICATION CREDIT CERTIFICATE')
      : (es ? 'AVISO OFICIAL DE ACCIÓN ADVERSA (FCRA)' : 'OFFICIAL ADVERSE ACTION NOTICE (FCRA)'),
    subtitle: isCredit
      ? (es ? 'Certificado de 2 Créditos Reutilizables (30 Días)' : 'Official 30-Day Reusable Application Credit Certificate')
      : (es ? 'Notificación Estatutaria de Decisión de Solicitud' : 'Statutory Residential Application Decision & FCRA Notice'),
    locale: es ? 'es' : 'en',
    badgeText: isCredit
      ? (es ? `${cr.remaining_credits ?? 2} CRÉDITOS ACTIVOS` : `${cr.remaining_credits ?? 2} ACTIVE CREDITS`)
      : (es ? 'AVISO OFICIAL FCRA' : 'FCRA NOTICE'),
    badgeTone: isCredit ? 'emerald' : 'red',
  });

  if (isCredit) {
    const rem = Number(cr.remaining_credits ?? 2);
    const total = Number(cr.total_credits ?? 2);
    const exp = cr.expires_at ? fmtDate(cr.expires_at, es ? 'es' : 'en') : (es ? '30 días desde emisión' : '30 days from issuance');

    drawParagraph(
      c,
      es
        ? `Choice Properties certifica que el/la solicitante ${tenantName} cuenta con créditos reutilizables de tarifa de solicitud bajo nuestra Política Oficial de Créditos de Solicitud.`
        : `Choice Properties certifies that ${tenantName} holds active reusable application screening credits pursuant to the official Choice Properties Application Credit Policy.`,
    );

    drawSectionHeading(c, es ? 'Detalles del Certificado de Crédito' : 'Credit Balance & Redemption Details');
    drawKeyValueGrid(
      c,
      [
        [es ? 'Titular del Crédito' : 'Credit Holder', tenantName],
        [es ? 'Correo Vinculado' : 'Registered Email', String(app.email || '-')],
        [es ? 'Solicitud Original' : 'Originating Application', appId],
        [es ? 'Propiedad Original' : 'Originating Property', addr],
      ],
      [
        [es ? 'Créditos Disponibles' : 'Remaining Credits', `${rem} of ${total}`],
        [es ? 'Fecha de Vencimiento' : 'Expiration Date', exp],
        [es ? 'Valor por Solicitud' : 'Per-Application Value', '$50.00 Primary Applicant Fee Waived'],
        [es ? 'Política Aplicable' : 'Policy Reference', `${getSiteUrl()}/application-credit-policy.html`],
      ],
    );

    drawSectionHeading(c, es ? 'Reglas de Redención' : 'How to Redeem Your Credits');
    drawBulletList(
      c,
      es
        ? [
            'Inicie una nueva solicitud en Choice Properties utilizando exactamente el mismo correo electrónico registrado arriba.',
            'El sistema aplica automáticamente 1 crédito activo antes del pago, exonerando la tarifa estándar de $50 para el solicitante principal.',
            'Los créditos vencen exactamente a los 30 días de su emisión, con un máximo de 2 créditos activos por solicitante y son personales e intransferibles.',
          ]
        : [
            'Submit any new residential rental application with Choice Properties using the exact registered email address above.',
            'One active credit automatically waives the $50 primary applicant screening fee at checkout until remaining credits reach zero or expire.',
            'Credits remain valid for 30 calendar days from issuance (max 2 active credits per email) and are non-transferable and non-redeemable for cash.',
          ],
    );
  } else {
    drawParagraph(
      c,
      es
        ? `Estimado/a ${tenantName}: Gracias por su interés en ${addr}. Después de completar nuestra revisión de verificación para la solicitud ${appId}, lamentamos informarle que no podemos aprobar su arrendamiento para esta propiedad en este momento.`
        : `Dear ${tenantName}: Thank you for submitting your residential rental application (${appId}) for ${addr}. Following formal review, we regret to inform you that your application has not been approved for this property at this time.`,
    );

    const reasons = (input.reasons || []).filter(Boolean);
    drawSectionHeading(c, es ? 'Factores Principales de la Decisión' : 'Principal Reasons for Decision');
    drawBulletList(
      c,
      reasons.length
        ? reasons
        : (es
            ? [
                'Los criterios de verificación de ingresos, historial crediticio o referencias no cumplieron el umbral requerido para esta propiedad, o la propiedad fue asignada a una solicitud previa.',
              ]
            : [
                'Application did not meet property underwriting criteria (income-to-rent ratio, credit/rental history verification) or another qualified applicant completed priority placement.',
              ]),
    );

    if (input.cra && input.cra.name) {
      drawSectionHeading(c, es ? 'Divulgación de Agencia de Informes de Crédito (FCRA)' : 'Consumer Reporting Agency (FCRA) Disclosure');
      drawKeyValueGrid(
        c,
        [
          [es ? 'Agencia Utilizada' : 'Consumer Reporting Agency', String(input.cra.name)],
          [es ? 'Dirección Postal' : 'CRA Mailing Address', String(input.cra.address || '-')],
          [es ? 'Teléfono / Sitio Web' : 'Phone / Website', [input.cra.phone, input.cra.website].filter(Boolean).join(' · ') || '-'],
        ],
        [
          ...(input.cra.creditScore != null
            ? [[es ? 'Puntaje Crediticio Divulgado' : 'Credit Score Used', `${input.cra.creditScore}${input.cra.scoreRange ? ` (${input.cra.scoreRange})` : ''}`] as [string, string]]
            : []),
          [es ? 'Nota Importante' : 'Statutory Note', es ? 'La agencia no tomó la decisión de arrendamiento.' : 'The CRA did not make the leasing decision and cannot explain specific reasons.'],
        ],
      );
      if (Array.isArray(input.cra.keyFactors) && input.cra.keyFactors.length) {
        drawBulletList(c, input.cra.keyFactors);
      }
    }

    drawSectionHeading(c, es ? 'Sus Derechos Bajo la Ley Federal (FCRA) e Igualdad de Vivienda' : 'Your Rights Under Federal FCRA & Equal Housing Opportunity');
    drawCallout(
      c,
      es ? 'DERECHO A COPIA GRATUITA Y DISPUTA (60 DÍAS)' : '60-DAY FREE REPORT & DISPUTE RIGHTS',
      es
        ? [
            'Bajo la Ley de Informes de Crédito Justos (FCRA), usted tiene derecho a obtener una copia gratuita de su informe de crédito dentro de los 60 días siguientes a este aviso y a disputar cualquier dato inexacto o incompleto directamente ante la agencia.',
            'Choice Properties cumple estrictamente con la Ley de Vivienda Justa y la Ley de Igualdad de Oportunidades de Crédito (ECOA). No discriminamos por raza, color, religión, sexo, discapacidad, estatus familiar u origen nacional.',
          ]
        : [
            'Under the Fair Credit Reporting Act (FCRA), you have the right to obtain a free copy of your consumer report from the reporting agency within 60 days of receiving this notice, and to dispute the accuracy or completeness of any information.',
            'Equal Housing & ECOA Notice: Choice Properties strictly upholds the federal Fair Housing Act and Equal Credit Opportunity Act without discrimination on any protected basis.',
          ],
      'navy',
    );
  }

  if (input.notes && input.notes.trim()) {
    drawCallout(c, es ? 'Notas Adicionales' : 'Additional Notes', [input.notes.trim()], 'gold');
  }

  drawQrVerifyCard(c, input.qrVerifyToken);
  return finalizeDocPdf(c);
}
