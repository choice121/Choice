// =============================================================================
// Choice Properties — Unified Transactional Email Library (v3.0 — EN + ES)
// =============================================================================
// Institutional, service-ready transactional templates covering Stages 1-8.
// Delivered via the existing HMAC-SHA256 Google Apps Script relay (GAS).
//
// Design & Policy Principles:
//   - Bilingual English & Spanish ('en' | 'es') on every applicant/tenant email.
//   - Exact 24 to 48 hour review SLA everywhere.
//   - Preserves private external payment flow (no bank details, no proof upload).
//   - Custom per-property holding deposit amount + 7 to 14 day hold window.
//   - Tiered Holding Deposit Refund Policy (<=24h full / 24-48h partial / >48h).
//   - Tenant Protection Guarantee (before & after lease execution).
//   - Automatic 2-Application Credit terms (30-day expiry, max 2 active).
//   - Optional CRA/FCRA Adverse Action block (renders ONLY when real CRA data is supplied).
//   - Zero "manual admin" phrasing — clean, service-ready client experience.
// =============================================================================

import { getDirectTenantPortalUrl } from './config.ts';

export type EmailLocale = 'en' | 'es';

export interface ApplicationFields {
  'First Name'?: string;
  'Last Name'?: string;
  'Email'?: string;
  'Phone'?: string;
  'Property Address'?: string;
  'Property Name'?: string;
  'Requested Move-in Date'?: string;
  'Desired Lease Term'?: string;
  'Application Fee'?: string | number;
  'Employment Status'?: string;
  'Employer'?: string;
  'Job Title'?: string;
  'Monthly Income'?: string | number;
  'Employment Duration'?: string;
  'Preferred Contact Method'?: string;
  'Preferred Time'?: string;
  'Preferred Time Specific'?: string;
  'SMS Consent'?: 'yes' | 'no' | string;
  'Terms Consent'?: 'yes' | 'no' | string;
  'Consent Timestamp'?: string;
  'Consent Version'?: string;
  [key: string]: unknown;
}

export interface EmailFeeLine {
  name?: string;
  role_label?: string;
  applicant_type?: string;
  submission_method?: string;
  fee?: number;
  standard_fee?: number;
  included_free?: boolean;
  note?: string;
}

export interface PaymentConfirmedOpts {
  receiptNumber?: string;
  receiptUrl?: string;
  feeBreakdown?: EmailFeeLine[];
  pendingConsentCount?: number;
  hasAdditionalMembers?: boolean;
  locale?: string;
}

export interface CraDisclosure {
  name: string;
  address?: string;
  phone?: string;
  website?: string;
  creditScore?: string | number;
  scoreRange?: string;
  keyFactors?: string[];
}

export interface CreditNoticeInfo {
  issued: boolean;
  count: number;
  activeBalance?: number;
  expiresAt?: string | null;
  reason?: 'denial' | 'pre_review_withdrawal' | 'already_capped';
}

export interface TemplateOutput {
  subject: string;
  html: string;
}

// ─── Formatting & Safety Helpers ──────────────────────────────────────────────

export function normalizeLocale(input?: unknown): EmailLocale {
  return String(input || '').trim().toLowerCase().startsWith('es') ? 'es' : 'en';
}

export function formatMoney(amount: number | string): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '$0.00';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatDate(dateStr: string, locale: EmailLocale = 'en'): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return String(dateStr || '');
  return d.toLocaleDateString(locale === 'es' ? 'es-US' : 'en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function safeFee(val: unknown): string {
  const n = parseFloat(String(val ?? '').replace(/[^0-9.]/g, ''));
  return (!isNaN(n) && n > 0) ? n.toFixed(0) : '—';
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortProp(address: string): string {
  return String(address || 'your property').split(',')[0].trim();
}

function getESignText(state: string): string {
  const map: Record<string, string> = {
    AL: 'Alabama Uniform Electronic Transactions Act',
    AK: 'Alaska Uniform Electronic Transactions Act',
    AZ: 'Arizona Uniform Electronic Transactions Act',
    CA: 'California Uniform Electronic Transactions Act',
    CO: 'Colorado Uniform Electronic Transactions Act',
    FL: 'Florida Electronic Signature Act',
    GA: 'Georgia Electronic Records and Signatures Act',
    IL: 'Illinois Electronic Commerce Security Act',
    MI: 'Michigan Electronic Signature Act (MCL § 450.832 et seq.) and the federal Electronic Signatures in Global and National Commerce Act (E-SIGN)',
    MN: 'Minnesota Uniform Electronic Transactions Act',
    NV: 'Nevada Uniform Electronic Transactions Act',
    NJ: 'New Jersey Uniform Electronic Transactions Act',
    NY: 'New York Electronic Signatures and Records Act',
    NC: 'North Carolina Uniform Electronic Transactions Act',
    OH: 'Ohio Uniform Electronic Transactions Act',
    PA: 'Pennsylvania Electronic Transactions Act',
    TX: 'Texas Uniform Electronic Transactions Act',
    WA: 'Washington Uniform Electronic Transactions Act',
    WI: 'Wisconsin Uniform Electronic Transactions Act',
  };
  const law = map[state?.toUpperCase()] || 'applicable state Electronic Transactions Act and the federal E-SIGN Act';
  return law.includes('federal') ? law : `${law} and the federal Electronic Signatures in Global and National Commerce Act (E-SIGN)`;
}

// ─── Shared Institutional Design System ───────────────────────────────────────

export const POLICY_BASE_URL = 'https://choice-properties-site.pages.dev';

const EMAIL_BASE_CSS = `body{margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#18212b}.email-wrapper{max-width:600px;margin:0 auto;padding:20px 16px}.letterhead{width:100%;border-collapse:collapse;border-bottom:2px solid #b8924a;margin-bottom:16px}.brand-wordmark{font-size:15px;font-weight:700;color:#0f2b46}.brand-division{font-size:11.5px;color:#5e7184}.email-header{margin:0 0 14px}.header-title{font-size:19px;font-weight:700;color:#0f2b46;margin:0 0 4px}.header-ref{font-size:12px;color:#5e7184;font-family:monospace}.status-line{padding:8px 12px;font-size:12.5px;font-weight:600;border-left:3px solid #0f2b46;margin:0 0 16px;background:#f8fafc}.st-amber{border-left-color:#b45309;color:#92400e;background:#fffbeb}.st-green{border-left-color:#0d6e4e;color:#0a563c;background:#f2fbf5}.st-red{border-left-color:#991b1b;color:#991b1b;background:#fef5f5}.st-blue{border-left-color:#1a4b7a;color:#0f2b46;background:#f4f8fc}.st-slate{border-left-color:#475569;color:#334155}.greeting{font-size:14.5px;font-weight:600;color:#0f2b46;margin:0 0 10px}.intro-text{font-size:14px;color:#2c3a47;line-height:1.6;margin:0 0 16px}.section{margin:0 0 18px}.section-label{font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#526579;margin:0 0 6px;padding-bottom:4px;border-bottom:1px solid #e6ecf2}.info-table,.data-table{width:100%;border-collapse:collapse}.info-table td{padding:6px 0;font-size:13.5px;vertical-align:top;border-bottom:1px solid #f0f4f8}.info-table tr:last-child td,.data-table tr:last-child td{border-bottom:none}.info-table td:first-child{width:40%;font-weight:600;color:#4f6072;padding-right:10px}.data-table{margin-top:6px;border:1px solid #e2e8f0}.data-table th{text-align:left;font-size:11px;text-transform:uppercase;color:#4f6072;background:#f8fafc;padding:6px 8px;border-bottom:1px solid #e2e8f0}.data-table td{font-size:12.5px;color:#24313f;padding:6px 8px;border-bottom:1px solid #eef2f6;vertical-align:top}.callout{border-left:3px solid #0f2b46;padding:10px 13px;margin:12px 0;background:#f8fafc}.callout.green{border-color:#0d6e4e;background:#f4fbf7}.callout.amber{border-color:#b45309;background:#fffbeb}.callout.red{border-color:#991b1b;background:#fef5f5}.callout.blue{border-color:#1a4b7a;background:#f4f8fc}.callout h4{font-size:13px;font-weight:700;color:#0f2b46;margin:0 0 4px}.callout.green h4{color:#0a563c}.callout.amber h4{color:#78350f}.callout.red h4{color:#7f1d1d}.callout p,.callout ul{font-size:13px;color:#374554;line-height:1.55;margin:4px 0 0}.callout ul{padding-left:18px}.steps-list{list-style:none;margin:0;padding:0}.steps-list li{padding:7px 0;border-bottom:1px solid #f0f4f8;font-size:13.5px;line-height:1.5}.steps-list li:last-child{border-bottom:none}.step-badge{display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;background:#0f2b46;color:#fff;border-radius:50%;font-size:11px;font-weight:700;margin-right:8px}.progress-bar{width:100%;border-collapse:collapse;margin:4px 0 14px}.progress-bar td{text-align:center;font-size:10px;font-weight:700;padding:5px 3px;border-bottom:2px solid #dde5ee;color:#7a8b9d}.progress-bar td.done{border-bottom-color:#0d6e4e;color:#0d6e4e}.progress-bar td.active{border-bottom-color:#0f2b46;color:#0f2b46}.cta-wrap{margin:18px 0 12px}.cta-btn{display:inline-block;background:#0f2b46;color:#fff!important;text-decoration:none;padding:10px 20px;border-radius:4px;font-size:13.5px;font-weight:600}.contact-row{padding:9px 12px;background:#f8fafc;border-left:2px solid #b8924a;margin:16px 0 6px;font-size:12.5px;color:#3d4d5e}.email-closing{margin:14px 0 0;padding-top:10px;border-top:1px solid #e6ecf2}.sign-off{font-size:13.5px;font-weight:700;color:#0f2b46;margin:0}.sign-company{font-size:12px;color:#64748b;margin:2px 0 0}.email-footer{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:11px;color:#6b7d90}.policy-links a{color:#0f2b46;text-decoration:underline}.pay-pill{display:inline-block;border:1px solid #cbd5e1;border-radius:3px;padding:2px 7px;font-size:12px;margin:2px 4px 2px 0;font-weight:600}@media only screen and (max-width:600px){.email-wrapper{padding:14px 12px}.brand-division{display:none}}`;

function renderFooter(locale: EmailLocale): string {
  const es = locale === 'es';
  return `
  <div class="email-footer">
    <div><strong>Choice Properties</strong> &middot; <span class="policy-links"><a href="${POLICY_BASE_URL}/policies.html">${es ? 'Políticas de Solicitud y Reserva' : 'Application &amp; Leasing Policies'}</a></span></div>
    <div style="margin-top:4px;color:#7c8d9e;">
      ${es
        ? 'Mensaje sobre su solicitud o contrato en curso. Si tiene preguntas, responda directamente a este correo.'
        : 'Regarding your active application, reservation, or lease. Questions? Simply reply to this email.'}
    </div>
  </div>`;
}

function renderShell(opts: {
  title: string;
  eyebrow?: string;
  appId?: string;
  statusText?: string;
  statusClass?: 'st-navy' | 'st-amber' | 'st-green' | 'st-red' | 'st-blue' | 'st-slate';
  body: string;
  locale?: EmailLocale;
  pageTitle?: string;
}): string {
  const loc = opts.locale || 'en';
  const div = loc === 'es' ? 'Operaciones de Arrendamiento' : 'Leasing Operations';
  return `<!DOCTYPE html><html lang="${loc}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${EMAIL_BASE_CSS}</style></head><body><div class="email-wrapper">
  <table class="letterhead" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr>
      <td align="left" style="padding-bottom:8px;"><span class="brand-wordmark">Choice Properties</span></td>
      <td align="right" class="brand-division" style="padding-bottom:8px;">${div}</td>
    </tr>
  </table>
  <div class="email-header">
    <div class="header-title">${escapeHtml(opts.title)}</div>
    ${opts.appId ? `<div class="header-ref">Ref: ${escapeHtml(opts.appId)}</div>` : ''}
  </div>
  ${opts.statusText ? `<div class="status-line ${opts.statusClass || 'st-navy'}">${escapeHtml(opts.statusText)}</div>` : ''}
  <div class="email-body">
    ${opts.body}
  </div>
  ${renderFooter(loc)}
</div>
</body></html>`;
}

function renderProgressBar(activeStep: 1 | 2 | 3 | 4 | 5 | 6, locale: EmailLocale): string {
  const labels = locale === 'es'
    ? ['Recibida', 'Revisión', 'Decisión', 'Reserva', 'Contrato', 'Entrega']
    : ['Received', 'Screening', 'Decision', 'Reserved', 'Lease', 'Move-In'];
  return `<table class="progress-bar"><tr>${labels.map((lbl, i) => {
    const idx = i + 1;
    const cls = idx < activeStep ? 'done' : idx === activeStep ? 'active' : '';
    return `<td class="${cls}">${idx < activeStep ? '&#10003; ' : ''}${lbl}</td>`;
  }).join('')}</tr></table>`;
}

function renderClosing(locale: EmailLocale, team?: string): string {
  const es = locale === 'es';
  return `
  <div class="contact-row">
    <strong>${es ? '¿Necesita asistencia?' : 'Questions or need assistance?'}</strong>&nbsp;
    ${es
      ? 'Responda directamente a este correo o consulte su Portal del Residente en cualquier momento.'
      : 'Reply directly to this email or review your live status anytime in your Resident Portal.'}
  </div>
  <div class="email-closing">
    <p class="sign-off">${escapeHtml(team || (es ? 'Equipo de Arrendamiento y Verificación' : 'Leasing Operations & Verification Desk'))}</p>
    <p class="sign-company">Choice Properties</p>
  </div>`;
}

function renderCraBlock(cra: CraDisclosure | undefined, locale: EmailLocale): string {
  if (!cra || !cra.name) return '';
  const es = locale === 'es';
  return `
  <div class="callout slate" style="border-color:#475569;background:#f8fafc;">
    <h4>${es ? 'Aviso de Acción Adversa — Informe del Consumidor (FCRA)' : 'Fair Credit Reporting Act (FCRA) — Consumer Report Notice'}</h4>
    <p>${es
      ? `Esta decisión se basó total o parcialmente en información de un informe del consumidor proporcionado por <strong>${escapeHtml(cra.name)}</strong>${cra.address ? `, ${escapeHtml(cra.address)}` : ''}${cra.phone ? `, Tel: ${escapeHtml(cra.phone)}` : ''}${cra.website ? ` (${escapeHtml(cra.website)})` : ''}.`
      : `This decision was based in whole or in part on information contained in a consumer report furnished by <strong>${escapeHtml(cra.name)}</strong>${cra.address ? `, ${escapeHtml(cra.address)}` : ''}${cra.phone ? `, Phone: ${escapeHtml(cra.phone)}` : ''}${cra.website ? ` (${escapeHtml(cra.website)})` : ''}.`}</p>
    <p>${es
      ? `${escapeHtml(cra.name)} no tomó la decisión de arrendamiento y no puede explicar las razones específicas. Usted tiene derecho a obtener una copia gratuita de su informe dentro de 60 días y a disputar cualquier información inexacta o incompleta directamente con la agencia.`
      : `${escapeHtml(cra.name)} did not make this leasing decision and cannot explain the specific reasons for it. Under the FCRA, you have the right to obtain a free copy of your report within 60 days and to dispute inaccurate or incomplete information directly with ${escapeHtml(cra.name)}.`}</p>
    ${cra.creditScore !== undefined && cra.creditScore !== '' ? `<p><strong>${es ? 'Puntaje utilizado' : 'Credit Score Used'}:</strong> ${escapeHtml(cra.creditScore)}${cra.scoreRange ? ` (${es ? 'Rango' : 'Range'}: ${escapeHtml(cra.scoreRange)})` : ''}${cra.keyFactors?.length ? `<br><strong>${es ? 'Factores clave' : 'Key Factors'}:</strong> ${cra.keyFactors.map(escapeHtml).join('; ')}` : ''}</p>` : ''}
  </div>`;
}

function renderHoldingRefundTable(locale: EmailLocale): string {
  const es = locale === 'es';
  return `
  <table class="data-table">
    <thead>
      <tr>
        <th>${es ? 'Etapa de la solicitud' : 'Transaction Stage'}</th>
        <th>${es ? 'Elegibilidad de reembolso' : 'Refund & Credit Terms'}</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>${es ? 'Antes de firmar el contrato de arrendamiento' : 'Prior to Lease Signing / Execution'}</strong></td>
        <td>${es ? '<strong>100% Reembolso Completo</strong> por cualquier motivo — incluso si decide no continuar con la propiedad o retira su solicitud, sin penalizaciones.' : '<strong>100% Full Refund</strong> for any reason — including if you decide not to proceed or withdraw your application, with no penalty.'}</td>
      </tr>
      <tr>
        <td><strong>${es ? 'Después de firmar el contrato por todas las partes' : 'Upon Full Lease Execution'}</strong></td>
        <td>${es ? '<strong>100% Acreditado a Mudanza</strong> — se aplica íntegramente a sus costos de mudanza y se rige por el Contrato de Arrendamiento ejecutado.' : '<strong>100% Credited to Move-In Costs</strong> — applied directly to your move-in balance and governed by the executed Lease Agreement.'}</td>
      </tr>
    </tbody>
  </table>
  <p style="font-size:12px;color:#526579;margin-top:8px;line-height:1.55;">
    ${es
      ? 'Notifíquenos por escrito en cualquier momento antes de firmar su contrato si decide no continuar y procesaremos el <strong>reembolso del 100% dentro de las 24 horas siguientes</strong> junto con su comprobante oficial.'
      : 'Notify Choice Properties in writing at any time before signing your lease if you decide not to proceed, and we will issue a <strong>100% full refund within 24 hours</strong> along with an official refund receipt and verification link.'}
  </p>`;
}

function renderCreditPolicyBox(credit: CreditNoticeInfo | undefined, locale: EmailLocale): string {
  const es = locale === 'es';
  const count = credit?.count ?? 2;
  const expText = credit?.expiresAt ? formatDate(credit.expiresAt, locale) : (es ? '30 días desde la emision' : '30 days from issuance');
  const capped = credit?.reason === 'already_capped';
  return `
  <div class="callout blue">
    <h4>${es ? 'Beneficio de Créditos de Solicitud (Política de 2 Créditos)' : 'Application Credit Policy (2-Credit Protection)'}</h4>
    ${capped
      ? `<p>${es
          ? 'Su correo electrónico ya cuenta con el maximo permitido de <strong>2 créditos de solicitud activos</strong>. No se emitieron créditos adicionales en esta ocasion.'
          : 'Your email address already holds the maximum of <strong>2 active application credits</strong>. No additional credits were issued with this update.'}</p>`
      : `<p>${es
          ? `Se ${credit?.issued === false ? 'encuentran disponibles' : 'han emitido automáticamente'} <strong>${count} créditos de solicitud</strong> asociados a su correo electrónico. Cada crédito cubre por completo la tarifa de solicitud en una nueva propiedad disponible.`
          : `You have automatically received <strong>${count} application credit${count === 1 ? '' : 's'}</strong> tied to your email address. Each credit covers the full application fee on another eligible listing—regardless of that listing's fee amount.`}</p>`}
    <ul>
      <li>${es ? `<strong>Vigencia:</strong> 30 días (${escapeHtml(expText)}).` : `<strong>Validity:</strong> 30 days (${escapeHtml(expText)}). Expired credits cannot be extended.`}</li>
      <li>${es ? '<strong>Limite:</strong> Maximo 2 créditos activos a la vez; 1 crédito por solicitud; sin valor en efectivo y no transferible.' : '<strong>Limit:</strong> Maximum 2 active credits at any time; 1 credit per application; non-transferable and no cash value.'}</li>
      <li>${es ? '<strong>Uso automatico:</strong> Al iniciar una nueva solicitud con el mismo correo, el sistema detectara y aplicara su crédito automáticamente.' : '<strong>Automatic Use:</strong> When you start a new application with the same email, your credit balance is detected and applied automatically.'}</li>
    </ul>
  </div>`;
}

// ─── T-01: Application Received (Replaces applicationConfirmationHtml) ────────

export function applicationConfirmationHtml(
  firstName: string,
  propertyAddress: string,
  appId: string,
  fields?: ApplicationFields,
  dashboardLink?: string,
  enforcedFee?: number | null,
  coApplicantConsentInviteSent = false,
): string {
  const loc = normalizeLocale(fields?.['Preferred Language'] || fields?.['negotiation_language']);
  const es = loc === 'es';
  const portal = escapeHtml(dashboardLink || getDirectTenantPortalUrl(appId, { email: String(fields?.['Email'] || '') }));
  const safeName = escapeHtml(firstName || (es ? 'Solicitante' : 'Applicant'));
  const safeProp = escapeHtml(propertyAddress || (es ? 'Por confirmar' : 'To be confirmed'));
  const feeAmount = enforcedFee !== undefined && enforcedFee !== null
    ? Number(enforcedFee)
    : parseFloat(String(fields?.['Application Fee'] ?? '').replace(/[^0-9.]/g, ''));
  const creditApplied = Boolean(fields?.['_creditApplied'] || fields?.['creditApplied']);
  const feeIsWaived = !creditApplied && Number.isFinite(feeAmount) && feeAmount === 0;
  const rawRemainingCredits = Number(fields?.['_remainingCredits'] ?? 0);
  const feeText = creditApplied
    ? (es ? '$0.00 (Cubierto por Crédito de Solicitud)' : '$0.00 (Covered by Application Credit)')
    : (feeIsWaived
        ? (es ? '$0.00 (Exenta)' : '$0.00 (Waived)')
        : (Number.isFinite(feeAmount) && feeAmount > 0 ? formatMoney(feeAmount) : '$50.00 / adult'));
  const preferredMethods = [
    fields?.['Primary Payment Method'],
    fields?.['Alternative Payment Method'],
    fields?.['Third Choice Payment Method'],
  ].map((v) => String(v || '').trim()).filter(Boolean);
  const coList = Array.isArray(fields?.['_coApplicantsList'])
    ? (fields!['_coApplicantsList'] as Array<Record<string, unknown>>)
    : [];

  const body = `
    ${renderProgressBar(1, loc)}
    <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
    <p class="intro-text">${es
      ? `Hemos recibido su solicitud de arrendamiento para <strong>${safeProp}</strong>. Su expediente ha sido registrado oficialmente bajo el número de referencia indicado arriba.`
      : `Choice Properties has officially received your rental application for <strong>${safeProp}</strong>. Your file has been logged under the reference number shown above.`}</p>

    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE LA SOLICITUD' : 'APPLICATION SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${safeProp}</strong></td></tr>
        <tr><td>${es ? 'Referencia' : 'Reference ID'}</td><td style="font-family:monospace;">${escapeHtml(appId)}</td></tr>
        <tr><td>${es ? 'Fecha de inicio deseada' : 'Requested Move-In'}</td><td>${escapeHtml(fields?.['Requested Move-in Date'] || (es ? 'Por confirmar' : 'To be confirmed'))}</td></tr>
        ${(() => {
          const rentRaw = Number(String(fields?.['Monthly Rent'] ?? fields?.['Listed Rent'] ?? fields?.['_monthlyRent'] ?? '').replace(/[^0-9.]/g, ''));
          if (!Number.isFinite(rentRaw) || rentRaw <= 0) return '';
          const depStr = String(fields?.['Security Deposit'] ?? fields?.['_securityDeposit'] ?? '').replace(/[^0-9.]/g, '');
          const depRaw = depStr !== '' && Number.isFinite(Number(depStr)) ? Number(depStr) : rentRaw;
          const estTotal = rentRaw + depRaw;
          return `<tr><td>${es ? 'Renta mensual (ref.)' : 'Listed Monthly Rent'}</td><td>${formatMoney(rentRaw)}/mo</td></tr>` +
                 `<tr><td>${es ? 'Depósito de seguridad (est.)' : 'Security Deposit (est.)'}</td><td>${formatMoney(depRaw)}</td></tr>` +
                 `<tr><td>${es ? 'Mudanza estimada (referencia)' : 'Est. Move-In Snapshot'}</td><td>${formatMoney(estTotal)} <span style="font-size:11px;color:#64748b;">(${es ? 'confirmado en contrato' : 'exact total confirmed in lease'})</span></td></tr>`;
        })()}
        <tr><td>${es ? 'Tarifa de solicitud' : 'Application Fee'}</td><td><strong>${escapeHtml(feeText)}</strong></td></tr>
        ${preferredMethods.length ? `<tr><td>${es ? 'Método(s) preferido(s)' : 'Preferred Method(s)'}</td><td>${preferredMethods.map((m) => `<span class="pay-pill">${escapeHtml(m)}</span>`).join('')}</td></tr>` : ''}
        ${coList.length ? `<tr><td>${es ? 'Miembros adicionales' : 'Additional Members'}</td><td>${coList.length}</td></tr>` : ''}
      </table>
    </div>

    ${creditApplied ? `
      <div class="callout green">
        <h4>${es ? 'Crédito de Solicitud Aplicado' : 'Application Credit Applied'}</h4>
        <p>${es
          ? `Se aplicó 1 crédito a esta solicitud y su tarifa queda cubierta.${rawRemainingCredits > 0 ? ` Le queda(n) <strong>${rawRemainingCredits}</strong> crédito(s) disponible(s).` : ''}`
          : `1 application credit has been applied to cover this application fee.${rawRemainingCredits > 0 ? ` You have <strong>${rawRemainingCredits}</strong> credit(s) remaining.` : ''}`}</p>
      </div>` : (feeIsWaived ? `
      <div class="callout green">
        <h4>${es ? 'Tarifa de Solicitud Exenta' : 'Application Fee Waived'}</h4>
        <p>${es
          ? 'La tarifa de solicitud para este expediente es de $0.00. Su solicitud avanza directamente a revisión de verificación y evaluación (24 a 48 horas).'
          : 'No application fee payment is required for this submission ($0.00). Your application proceeds directly into verification and underwriting review (24 to 48 hours).'}</p>
      </div>` : `
      <div class="callout amber">
        <h4>${es ? 'Siguiente Paso: Confirmación de Tarifa de Solicitud' : 'Next Step: Application Fee Arrangement'}</h4>
        <p>${es
          ? 'Un coordinador de Choice Properties se pondrá en contacto con usted en breve mediante su método preferido para compartir los detalles de pago vigentes para su solicitud (<strong>no manejamos una cuenta pública fija</strong>, así cada pago queda vinculado directamente a su ID <strong>${escapeHtml(appId)}</strong>). <strong>Para su tranquilidad:</strong> las instrucciones llegan únicamente desde nuestros datos de contacto oficiales en choice-properties-site.pages.dev, nunca solicitamos tarjetas de regalo ni criptomonedas, use siempre <strong>${escapeHtml(appId)}</strong> como concepto/memo y recibirá un <strong>recibo PDF oficial con verificación QR</strong> al confirmarse. Si no es aprobado o retira antes de iniciar la revisión, recibe 2 créditos reutilizables por 30 días. La revisión (24–48 horas) comienza al confirmar el pago.'
          : 'A Choice Properties leasing coordinator will reach out shortly via your preferred contact channel with the current payment instructions for your specific application (<strong>we do not use a fixed public payment account</strong> — instructions are issued per transaction so every payment stays matched to your Application ID <strong>${escapeHtml(appId)}</strong>). <strong>For your peace of mind:</strong> verify that messages come only from our official contact details listed on choice-properties-site.pages.dev, always include <strong>${escapeHtml(appId)}</strong> as the memo, never send gift cards or crypto, and expect an <strong>official numbered PDF receipt with a QR verification link</strong> as soon as your payment is confirmed. Paid applications that are not approved (or withdrawn before review) receive 2 reusable 30-day credits. Screening review (24–48 hours) starts once payment is verified.'}</p>
      </div>`)}

    ${coApplicantConsentInviteSent ? `
      <div class="callout blue">
        <h4>${es ? 'Autorizacion de Miembros Adicionales Enviada' : 'Additional Household Member Invitations Sent'}</h4>
        <p>${es
          ? 'Hemos enviado enlaces privados seguros a los miembros adicionales de su hogar para completar sus datos y autorizacion de evaluación sin generar solicitudes duplicadas.'
          : 'Secure private links have been sent to your additional household member(s) to complete their details and screening authorization—without creating duplicate applications or duplicate fees.'}</p>
      </div>` : ''}

    <div class="section">
      <div class="section-label">${es ? 'QUE SUCEDE DESPUES' : 'WHAT HAPPENS NEXT'}</div>
      <ul class="steps-list">
        <li><span class="step-badge">1</span>${es ? '<strong>Verificación de expediente:</strong> Confirmación de integridad documental y tarifa de solicitud.' : '<strong>File Verification:</strong> Confirmation of application completeness and fee clearance.'}</li>
        <li><span class="step-badge">2</span>${es ? '<strong>Evaluación (24–48 horas):</strong> Verificación de identidad, ingresos (ingresos verificables para ocupantes), historial de arrendamiento y evaluación correspondiente.' : '<strong>Screening &amp; Review (24–48 hours):</strong> Identity, income (verifiable income for occupying applicants), rental history, and applicable screening evaluation.'}</li>
        <li><span class="step-badge">3</span>${es ? '<strong>Decisión por escrito:</strong> Recibirá una notificación formal por correo electrónico en cuanto se emita la decisión.' : '<strong>Written Decision:</strong> You will receive a formal email notification as soon as underwriting review is complete.'}</li>
      </ul>
    </div>

    <div class="callout">
      <p>${es
        ? '<strong>Aviso importante:</strong> La recepción de esta solicitud confirma que su expediente está registrado. <strong>No garantiza la aprobación ni retira la propiedad del mercado.</strong> La propiedad permanece disponible hasta que se confirme un depósito de reserva. Una vez procesada la tarifa, aplican los términos de nuestra Política de Créditos de Solicitud (2 créditos en caso de no aprobación o retiro previo al inicio de la revisión).'
        : '<strong>Important Notice:</strong> Receipt of this application logs your file—it does <strong>not guarantee approval or reserve the property</strong>. The listing remains open until a holding deposit is confirmed. Once processed, your fee is covered under our Application Credit Policy (2 reusable credits if not approved or withdrawn before review begins).'}</p>
      <p style="margin-top:8px;">${es
        ? 'Si tiene preguntas o desea indicarnos su mejor horario de contacto, responda directamente a este correo.'
        : 'If you have questions or a preferred time to reach you, simply reply to this email.'}</p>
    </div>

    <div class="cta-wrap">
      <a class="cta-btn" href="${portal}">${es ? 'Seguir Estado de Mi Solicitud' : 'Track My Application'}</a>
    </div>
    ${renderClosing(loc)}`;

  return renderShell({
    title: es ? 'Solicitud Recibida' : 'Application Received',
    eyebrow: es ? 'Confirmación Oficial de Expediente' : 'Official File Confirmation',
    appId,
    statusText: (creditApplied || feeIsWaived)
      ? (es ? 'Estado: Recibida — En Revisión' : 'Status: Received — Fee Cleared')
      : (es ? 'Estado: Recibida — Pendiente de Confirmación de Tarifa' : 'Status: Received — Awaiting Fee Confirmation'),
    statusClass: (creditApplied || feeIsWaived) ? 'st-green' : 'st-amber',
    body,
    locale: loc,
  });
}

// ─── T-02: Application Incomplete (NEW) ───────────────────────────────────────

export function applicationIncompleteHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  missingItems?: string[];
  message?: string;
  dueDate?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const due = opts.dueDate ? formatDate(opts.dueDate, loc) : (es ? '48 horas desde este correo' : '48 hours from this notice');
  const items = (opts.missingItems && opts.missingItems.length)
    ? opts.missingItems
    : (opts.message ? [opts.message] : [es ? 'Documentación de respaldo pendiente o autorizacion de miembro del hogar.' : 'Supporting verification documents or household member consent.']);

  const subject = es
    ? `Elementos pendientes para su solicitud — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`
    : `Items needed for your application — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`;

  const body = `
    ${renderProgressBar(1, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Gracias por enviar su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Antes de iniciar la revisión de evaluación (24 a 48 horas), necesitamos los siguientes elementos pendientes:`
      : `Thank you for submitting your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Before we can initiate verification and screening review (24 to 48 hours), the following item(s) are required:`}</p>
    <div class="callout amber">
      <h4>${es ? 'Elementos Pendientes' : 'Missing Items Required'}</h4>
      <ul>${items.map((it) => `<li>${escapeHtml(it)}</li>`).join('')}</ul>
      <p style="margin-top:8px;"><strong>${es ? 'Fecha limite recomendada' : 'Requested Completion By'}:</strong> ${escapeHtml(due)}</p>
    </div>
    <p class="intro-text" style="font-size:13px;">${es
      ? 'La propiedad permanece disponible mientras su expediente está incompleto. Por su seguridad, suba documentos únicamente a través de su portal seguro.'
      : 'The property remains open while your file is incomplete. For your security, please upload all documents directly through your secure portal rather than sending sensitive files by regular email.'}</p>
    <div class="cta-wrap">
      <a class="cta-btn" href="${portal}">${es ? 'Completar Mi Solicitud' : 'Complete My Application'}</a>
    </div>
    ${renderClosing(loc)}`;

  return {
    subject,
    html: renderShell({
      title: es ? 'Elementos Pendientes en Su Solicitud' : 'Additional Items Needed to Begin Review',
      eyebrow: es ? 'Control de Expediente' : 'Application Intake',
      appId: opts.appId,
      statusText: es ? 'Estado: Incompleta — Elementos Pendientes' : 'Status: Incomplete — Items Needed',
      statusClass: 'st-amber',
      body,
      locale: loc,
    }),
  };
}

// ─── T-03/T-04/T-05/T-07/Waitlisted: statusUpdateHtml (Backwards Compatible) ─

export function statusUpdateHtml(
  appId: string,
  firstName: string,
  status: 'approved' | 'denied' | 'waitlisted' | 'under_review' | 'additional_info_required',
  reason: string | undefined,
  dashboardLink: string,
  propertyAddress: string,
  propertyName?: string,
  propertyState?: string,
  applicantFullName?: string,
  opts?: {
    locale?: string;
    rent?: number | string;
    deposit?: number | string;
    startDate?: string;
    term?: string;
    holdingAmount?: number | string;
    cra?: CraDisclosure;
    creditNotice?: CreditNoticeInfo;
  },
): string {
  void propertyState;
  const loc = normalizeLocale(opts?.locale);
  const es = loc === 'es';
  const portal = escapeHtml(dashboardLink || getDirectTenantPortalUrl(appId));
  const safeName = escapeHtml((applicantFullName && applicantFullName.trim()) ? applicantFullName.trim() : firstName);
  const safeProp = escapeHtml(propertyName || propertyAddress);
  const safeReason = reason ? escapeHtml(reason) : '';

  if (status === 'under_review') {
    const body = `
      ${renderProgressBar(2, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es
        ? `Su solicitud para <strong>${safeProp}</strong> se encuentra actualmente en <strong>revisión activa de verificación y evaluación</strong>.`
        : `Your rental application for <strong>${safeProp}</strong> is currently in <strong>active verification and underwriting review</strong>.`}</p>
      <div class="callout blue">
        <h4>${es ? 'Plazo estimado: 24 a 48 horas' : 'Expected Review Window: 24 to 48 Hours'}</h4>
        <p>${es
          ? 'Nuestro equipo esta completando la verificación de identidad, ingresos, historial de arrendamiento y evaluación correspondiente. No se requiere ninguna acción adicional en este momento.'
          : 'Our Verification &amp; Underwriting Desk is completing identity verification, income validation, rental history review, and applicable screening checks. No action is needed from you right now.'}</p>
      </div>
      ${safeReason ? `<div class="callout"><p>${safeReason}</p></div>` : ''}
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado en Vivo' : 'View Live Status'}</a></div>
      ${renderClosing(loc)}`;
    return renderShell({
      title: es ? 'Su Solicitud Esta en Revisión' : 'Your Application Is Under Review',
      eyebrow: es ? 'Actualización de Evaluación' : 'Verification & Underwriting',
      appId,
      statusText: es ? 'Estado: En Revisión Activa (24–48 horas)' : 'Status: Under Active Review (24–48 hours)',
      statusClass: 'st-blue',
      body,
      locale: loc,
    });
  }

  if (status === 'additional_info_required') {
    const body = `
      ${renderProgressBar(2, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es
        ? `Para finalizar la evaluación de su solicitud para <strong>${safeProp}</strong>, necesitamos información o documentación adicional.`
        : `To finalize underwriting review for your application at <strong>${safeProp}</strong>, we require the following additional information or documentation.`}</p>
      <div class="callout amber">
        <h4>${es ? 'Información Solicitada' : 'Requested Information'}</h4>
        <p>${safeReason || (es ? 'Por favor ingrese a su portal seguro para revisar y subir la documentación solicitada.' : 'Please sign in to your secure portal to review and upload the requested verification item(s).')}</p>
      </div>
      <p class="intro-text" style="font-size:13px;">${es
        ? 'No se ha tomado una decisión final todavia. Responder con prontitud nos permite mantener su plazo de revisión de 24 a 48 horas.'
        : 'No final decision has been made yet. Prompt submission keeps your 24 to 48 hour review timeline on track.'}</p>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Subir Documentación Segura' : 'Upload Requested Items'}</a></div>
      ${renderClosing(loc)}`;
    return renderShell({
      title: es ? 'Información Adicional Solicitada' : 'Additional Information Requested',
      eyebrow: es ? 'Verificación en Curso' : 'Underwriting Follow-Up',
      appId,
      statusText: es ? 'Estado: Información Adicional Requerida' : 'Status: Additional Information Required',
      statusClass: 'st-amber',
      body,
      locale: loc,
    });
  }

  if (status === 'waitlisted') {
    const body = `
      ${renderProgressBar(3, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es
        ? `Gracias por su interes en <strong>${safeProp}</strong>. Su solicitud ha sido colocada en <strong>lista de espera (alterno calificado)</strong> mientras se concluye el proceso con una solicitud previa.`
        : `Thank you for applying for <strong>${safeProp}</strong>. Your application has been placed on our <strong>priority waitlist</strong> as a qualified alternate while an earlier file proceeds.`}</p>
      ${safeReason ? `<div class="callout amber"><p>${safeReason}</p></div>` : ''}
      <div class="callout">
        <p>${es
          ? 'No se requiere ningun depósito de reserva mientras se encuentra en lista de espera. Si la propiedad vuelve a estar disponible, nos comunicaremos con usted de inmediato.'
          : 'No holding deposit is required while you are waitlisted. If the property becomes available, our leasing team will contact you promptly with next steps.'}</p>
      </div>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado de Solicitud' : 'View Application Status'}</a></div>
      ${renderClosing(loc)}`;
    return renderShell({
      title: es ? 'Actualización: Lista de Espera' : 'Application Update — Waitlisted',
      eyebrow: es ? 'Decisión de Solicitud' : 'Application Decision',
      appId,
      statusText: es ? 'Estado: En Lista de Espera' : 'Status: Waitlisted',
      statusClass: 'st-amber',
      body,
      locale: loc,
    });
  }

  if (status === 'approved') {
    const body = `
      ${renderProgressBar(3, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es
        ? `Su solicitud de arrendamiento para <strong>${safeProp}</strong> ha sido <strong>aprobada</strong>.`
        : `Your rental application for <strong>${safeProp}</strong> has been <strong>approved</strong>.`}</p>
      <div class="section">
        <div class="section-label">${es ? 'RESUMEN DE TERMINOS APROBADOS' : 'APPROVED TERMS SUMMARY'}</div>
        <table class="info-table">
          <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${safeProp}</strong></td></tr>
          ${opts?.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(opts.rent)}</strong></td></tr>` : ''}
          ${(opts?.deposit !== undefined && opts?.deposit !== null && opts?.deposit !== '') ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.deposit)}</td></tr>` : ''}
          ${opts?.startDate ? `<tr><td>${es ? 'Fecha de inicio objetivo' : 'Target Move-In'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
          ${opts?.term ? `<tr><td>${es ? 'Duracion del contrato' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
        </table>
      </div>
      ${safeReason ? `<div class="callout green"><p>${safeReason}</p></div>` : ''}
      <div class="callout amber">
        <h4>${es ? 'Siguientes Pasos Tranquilos y Garantía de Reembolso' : 'Your Next Steps &amp; 24-Hour Refund Protection'}</h4>
        <p>${es
          ? 'Felicitaciones — su solicitud fue aprobada. Cuando esté listo, revise sus opciones en su Portal del Residente: puede (1) solicitar una <strong>reserva por escrito</strong> para apartar la vivienda mientras coordina su recorrido (100% acreditada a mudanza y <strong>100% reembolsable dentro de 24 horas</strong> antes de firmar contrato), o (2) escribirnos con cualquier pregunta antes de continuar. <br><span style="font-size:12px;color:#526579;">Nota de política: los créditos de reaplicación de 30 días aplican solo a solicitudes no aprobadas; una solicitud aprobada concluye la evaluación de esta vivienda.</span>'
          : 'Congratulations — your application passed review. Whenever you are ready, open your Applicant Portal to choose your next step: (1) review a <strong>written reservation agreement</strong> to take the home off active marketing while coordinating your walkthrough (100% credited to move-in and <strong>100% refundable within 24 hours</strong> prior to lease signing), or (2) message our team with any questions first. <br><span style="font-size:12px;color:#526579;">Policy note: the 30-day reapplication credits apply only to applications that are not approved; approved applications complete screening for this home.</span>'}</p>
      </div>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a></div>
      ${renderClosing(loc)}`;
    return renderShell({
      title: es ? 'Solicitud Aprobada' : 'Application Approved',
      eyebrow: es ? 'Decision Oficial de Evaluación' : 'Official Underwriting Decision',
      appId,
      statusText: es ? 'Estado: Aprobada — Lista para Reserva' : 'Status: Approved — Eligible for Reservation',
      statusClass: 'st-green',
      body,
      locale: loc,
    });
  }

  // Denied / Not Approved
  const body = `
    ${renderProgressBar(3, loc)}
    <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
    <p class="intro-text">${es
      ? `Gracias por su interes en <strong>${safeProp}</strong>. Tras una evaluación cuidadosa de su expediente conforme a nuestros criterios objetivos publicados, lamentamos informarle que <strong>no podemos aprobar esta solicitud</strong> en este momento.`
      : `Thank you for applying for <strong>${safeProp}</strong>. After completing a careful evaluation against our published rental criteria, we regret to inform you that we are <strong>unable to approve your application</strong> for this property.`}</p>
    ${safeReason ? `<div class="callout red"><h4>${es ? 'Detalle de la Decision' : 'Decision Summary'}</h4><p>${safeReason}</p></div>` : ''}
    ${renderCraBlock(opts?.cra, loc)}
    ${renderCreditPolicyBox(opts?.creditNotice, loc)}
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Explorar Propiedades Disponibles' : 'Browse Available Properties'}</a></div>
    ${renderClosing(loc)}`;

  return renderShell({
    title: es ? 'Decisión de Solicitud: No Aprobada' : 'Application Decision — Not Approved',
    eyebrow: es ? 'Notificación Oficial' : 'Official Decision Notice',
    appId,
    statusText: es ? 'Estado: No Aprobada' : 'Status: Not Approved',
    statusClass: 'st-red',
    body,
    locale: loc,
  });
}

export function approvalEmailHtml(firstName: string, propertyAddress: string, message?: string): string {
  return statusUpdateHtml('', firstName, 'approved', message, getDirectTenantPortalUrl(), propertyAddress);
}
export function denialEmailHtml(firstName: string, propertyAddress: string, message?: string): string {
  return statusUpdateHtml('', firstName, 'denied', message, getDirectTenantPortalUrl(), propertyAddress);
}
export function waitlistedEmailHtml(firstName: string, propertyAddress: string, message?: string): string {
  return statusUpdateHtml('', firstName, 'waitlisted', message, getDirectTenantPortalUrl(), propertyAddress);
}

// ─── T-04: Processing Update (NEW) ────────────────────────────────────────────

export function processingUpdateHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  expectedBy?: string;
  message?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const eta = opts.expectedBy ? formatDate(opts.expectedBy, loc) : (es ? 'dentro de las proximas 24 horas' : 'within the next 24 hours');
  const body = `
    ${renderProgressBar(2, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Le compartimos una breve actualización sobre su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Su expediente permanece en <strong>evaluación activa</strong>.`
      : `This is a brief update on your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Your file remains in <strong>active verification and underwriting review</strong>.`}</p>
    ${opts.message ? `<div class="callout blue"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <p class="intro-text">${es
      ? `No se requiere ninguna acción de su parte. Esperamos compartir su próxima actualización o decision final <strong>${escapeHtml(eta)}</strong>.`
      : `No action is required from you right now. We expect to provide your next update or final decision <strong>${escapeHtml(eta)}</strong>.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Seguir Estado' : 'Check Application Status'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Actualización: Solicitud en Revisión — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Status Update: Application Under Review — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Revisión de Solicitud en Curso' : 'Application Review in Progress',
      eyebrow: es ? 'Actualización de Estado' : 'Review Status Update',
      appId: opts.appId,
      statusText: es ? 'Estado: Verificación en Progreso' : 'Status: Active Verification in Progress',
      statusClass: 'st-blue',
      body,
      locale: loc,
    }),
  };
}

// ─── T-06: Conditional Approval (NEW) ─────────────────────────────────────────

export function conditionalApprovalHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  conditionText: string;
  dueDate?: string;
  rent?: number | string;
  deposit?: number | string;
  startDate?: string;
  term?: string;
  cra?: CraDisclosure;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const due = opts.dueDate ? formatDate(opts.dueDate, loc) : (es ? '24 a 48 horas desde este aviso' : '24 to 48 hours from this notice');
  const body = `
    ${renderProgressBar(3, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Tras evaluar su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>, nos complace ofrecerle una <strong>Aprobación Condicional</strong> sujeta a los siguientes requisitos:`
      : `Following review of your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>, Choice Properties is pleased to offer <strong>Conditional Approval</strong> subject to the requirement(s) below:`}</p>
    <div class="callout amber">
      <h4>${es ? 'Condición(es) para Aprobación Final' : 'Condition(s) Required for Final Approval'}</h4>
      <p>${escapeHtml(opts.conditionText)}</p>
      <p style="margin-top:6px;"><strong>${es ? 'Fecha limite de respuesta' : 'Response Deadline'}:</strong> ${escapeHtml(due)}</p>
    </div>
    ${(opts.rent || (opts.deposit !== undefined && opts.deposit !== null && opts.deposit !== '') || opts.startDate) ? `
    <div class="section">
      <div class="section-label">${es ? 'TERMINOS PROPUESTOS' : 'PROPOSED TERMS'}</div>
      <table class="info-table">
        ${opts.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(opts.rent)}</strong></td></tr>` : ''}
        ${(opts.deposit !== undefined && opts.deposit !== null && opts.deposit !== '') ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.deposit)}</td></tr>` : ''}
        ${opts.startDate ? `<tr><td>${es ? 'Fecha objetivo' : 'Target Move-In'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
        ${opts.term ? `<tr><td>${es ? 'Plazo' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
      </table>
    </div>` : ''}
    ${renderCraBlock(opts.cra, loc)}
    <div class="callout"><p>${es
      ? 'La propiedad <strong>no está reservada</strong> ni se emite contrato definitivo hasta que las condiciones sean aceptadas y completadas y se confirme el depósito de reserva.'
      : 'Note: The property is <strong>not reserved</strong> and final lease issuance does not begin until all conditions are fulfilled and reservation steps are completed.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Responder en Mi Portal' : 'Respond in My Portal'}</a></div>
    ${renderClosing(loc)}`;

  return {
    subject: es
      ? `Aprobación condicional — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`
      : `Conditional approval update — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`,
    html: renderShell({
      title: es ? 'Aprobación Condicional' : 'Conditional Approval Offered',
      eyebrow: es ? 'Decisión de Evaluación' : 'Underwriting Decision',
      appId: opts.appId,
      statusText: es ? 'Estado: Aprobada Condicionalmente — Respuesta Requerida' : 'Status: Conditionally Approved — Response Required',
      statusClass: 'st-amber',
      body,
      locale: loc,
    }),
  };
}

// ─── T-17: Payment Confirmed Receipt (Replaces paymentConfirmedHtml) ──────────

export function paymentConfirmedHtml(
  firstName: string,
  propertyAddress: string,
  amount?: number | string,
  method?: string,
  ref?: string,
  message?: string,
  phone?: string,
  appId?: string,
  propertyName?: string,
  optsOrCount?: PaymentConfirmedOpts | number,
  _legacyFeePerAdult?: number | string,
  _legacyHasCoApplicant = false,
  _legacyCoApplicantConsent = false,
): string {
  void phone;
  const opts: PaymentConfirmedOpts = (optsOrCount && typeof optsOrCount === 'object') ? optsOrCount : {};
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const propLabel = escapeHtml(propertyName || propertyAddress);
  const breakdown = Array.isArray(opts.feeBreakdown) ? opts.feeBreakdown : [];

  const body = `
    ${renderProgressBar(2, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Confirmamos que su pago para <strong>${propLabel}</strong> ha sido recibido y verificado. Su expediente avanza a revisión activa (plazo estimado: <strong>24 a 48 horas</strong>).`
      : `This confirms your payment for <strong>${propLabel}</strong> has been received and verified. Your application is now moving into active verification and underwriting review (<strong>24 to 48 hours</strong>).`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RECIBO OFICIAL DE PAGO' : 'OFFICIAL PAYMENT RECEIPT'}</div>
      <table class="info-table">
        ${opts.receiptNumber ? `<tr><td>${es ? 'Recibo #' : 'Receipt #'}</td><td style="font-family:monospace;"><strong>${escapeHtml(opts.receiptNumber)}</strong></td></tr>` : ''}
        ${amount !== undefined && amount !== '' ? `<tr><td>${es ? 'Monto confirmado' : 'Amount Verified'}</td><td><strong>${formatMoney(amount)}</strong></td></tr>` : ''}
        ${method ? `<tr><td>${es ? 'Método' : 'Method'}</td><td>${escapeHtml(method)}</td></tr>` : ''}
        ${ref ? `<tr><td>${es ? 'Referencia' : 'Transaction Ref'}</td><td style="font-family:monospace;">${escapeHtml(ref)}</td></tr>` : ''}
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td>${propLabel}</td></tr>
      </table>
    </div>
    ${breakdown.length ? `
    <div class="section">
      <div class="section-label">${es ? 'DESGLOSE DE TARIFAS' : 'FEE BREAKDOWN'}</div>
      <table class="data-table">
        <thead><tr><th>${es ? 'Participante' : 'Participant'}</th><th>${es ? 'Rol' : 'Role'}</th><th>${es ? 'Tarifa' : 'Fee'}</th></tr></thead>
        <tbody>${breakdown.map((ln) => `<tr><td>${escapeHtml(ln.name || 'Member')}</td><td>${escapeHtml(ln.role_label || ln.applicant_type || 'Applicant')}</td><td>${ln.included_free ? (es ? 'Incluido' : 'Included') : formatMoney(ln.fee ?? 0)}</td></tr>`).join('')}</tbody>
      </table>
    </div>` : ''}
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    ${opts.pendingConsentCount && opts.pendingConsentCount > 0 ? `
      <div class="callout amber">
        <h4>${es ? 'Autorizacion de Hogar Pendiente' : 'Pending Household Authorization'}</h4>
        <p>${es
          ? `Aún faltan <strong>${opts.pendingConsentCount}</strong> miembro(s) por completar su autorizacion de evaluación. Recuerdeles revisar su correo privado para no retrasar el plazo de 24–48 horas.`
          : `<strong>${opts.pendingConsentCount}</strong> household member(s) still need to complete screening authorization. Prompt completion ensures your 24–48 hour review proceeds without delay.`}</p>
      </div>` : ''}
    <div class="cta-wrap">
      ${opts.receiptUrl
        ? `<a class="cta-btn" href="${escapeHtml(opts.receiptUrl)}">${es ? 'Ver / Descargar Recibo' : 'View Official Receipt'}</a>`
        : `<a class="cta-btn" href="${portal}">${es ? 'Ver Estado en Mi Portal' : 'Open Applicant Portal'}</a>`}
    </div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;

  return renderShell({
    title: es ? 'Pago Confirmado' : 'Payment Confirmed',
    eyebrow: es ? 'Comprobante Oficial' : 'Official Receipt',
    appId,
    statusText: es ? 'Estado: Pago Verificado — Revisión Activada (24–48 hrs)' : 'Status: Payment Verified — Review Active (24–48 hrs)',
    statusClass: 'st-green',
    body,
    locale: loc,
  });
}

// ─── T-08: Holding Deposit Instructions (Replaces holdingFeeRequestHtml) ──────

export function holdingFeeRequestHtml(
  firstName: string,
  propertyAddress: string,
  feeAmount?: number | string,
  dueDate?: string,
  message?: string,
  appId?: string,
  _applicantPaymentMethods?: string[],
  opts?: { locale?: string; holdDays?: number | string; holdHours?: number | string; securityDeposit?: number | string },
): string {
  const loc = normalizeLocale(opts?.locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const amountText = (feeAmount !== undefined && feeAmount !== null && feeAmount !== '' && Number(feeAmount) >= 0)
    ? formatMoney(feeAmount)
    : (es ? 'Según lo indicado por escrito' : 'As specified in writing');
  const deadlineText = dueDate
    ? formatDate(dueDate, loc)
    : (es ? 'Según lo indicado por su coordinador' : 'As specified in writing');
  const holdText = opts?.holdHours && Number(opts.holdHours) > 0 && Number(opts.holdHours) < 48 && Number(opts.holdHours) % 24 !== 0
    ? (es ? `${opts.holdHours} horas exclusivas` : `${opts.holdHours} exclusive hours`)
    : (opts?.holdDays
        ? (es ? `${opts.holdDays} días exclusivos` : `${opts.holdDays} exclusive days`)
        : (es ? 'Confirmado por escrito en su oferta' : 'Confirmed in writing with this offer'));

  const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Su solicitud aprobada para <strong>${escapeHtml(propertyAddress)}</strong> ya es elegible para reserva. Para retirar la propiedad de la disponibilidad activa y reservarla exclusivamente para su hogar mientras se prepara su contrato, se requiere el siguiente <strong>depósito de reserva</strong>:`
      : `Your approved application for <strong>${escapeHtml(propertyAddress)}</strong> is now eligible for exclusive reservation. To remove the property from active availability while your lease agreement is prepared, the following <strong>holding deposit</strong> is required:`}</p>

    <div class="section">
      <div class="section-label">${es ? 'TERMINOS DE RESERVA' : 'RESERVATION TERMS'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        <tr><td>${es ? 'Depósito de reserva' : 'Holding Deposit'}</td><td><strong class="money-total">${escapeHtml(amountText)}</strong></td></tr>
        <tr><td>${es ? 'Plazo de pago' : 'Payment Window'}</td><td><strong>${escapeHtml(deadlineText)}</strong></td></tr>
        <tr><td>${es ? 'Período de reserva exclusiva' : 'Exclusive Hold Period'}</td><td>${escapeHtml(holdText)}</td></tr>
        <tr><td>${es ? 'Aplicación al contrato' : 'Move-In Credit'}</td><td><strong>${es ? '100% acreditado a sus costos de mudanza' : '100% credited toward move-in costs'}</strong></td></tr>
      </table>
    </div>

    <div class="callout amber">
      <h4>${es ? 'Como Completar Su Pago de Reserva' : 'Completing Your Holding Deposit'}</h4>
      <p>${es
        ? 'Un coordinador de Choice Properties confirmará los detalles de pago vigentes directamente para su reserva (<strong>no utilizamos una cuenta pública fija</strong>). <strong>Para su tranquilidad:</strong> verifique que las instrucciones provengan únicamente de nuestros datos oficiales en choice-properties-site.pages.dev, incluya siempre su ID de solicitud (<strong>${escapeHtml(appId)}</strong>) como concepto/memo, nunca solicitamos tarjetas de regalo ni criptomonedas, y recibirá un <strong>recibo PDF oficial con verificación QR</strong> en cuanto se confirme. Su depósito es <strong>100% acreditado a mudanza</strong> al firmar y <strong>100% reembolsable dentro de 24 horas</strong> en cualquier momento antes de firmar su contrato.'
        : 'A Choice Properties leasing coordinator will confirm current payment details directly for this reservation (<strong>we do not use a fixed public payment account</strong> — instructions are issued per transaction so your payment maps cleanly to your file). <strong>For your peace of mind:</strong> confirm messages come only from our official contact details on choice-properties-site.pages.dev, always include your Application ID (<strong>${escapeHtml(appId)}</strong>) as the memo, never send gift cards or crypto, and expect an <strong>official numbered PDF receipt with a QR verification link</strong> right after confirmation. Your holding deposit is <strong>100% credited to move-in</strong> at lease signing and <strong>100% refundable within 24 hours</strong> anytime prior to lease signing.'}</p>
    </div>

    ${message ? `<div class="callout"><p>${escapeHtml(message)}</p></div>` : ''}

    <div class="section">
      <div class="section-label">${es ? 'POLITICA DE REEMBOLSO DEL DEPOSITO DE RESERVA' : 'HOLDING DEPOSIT REFUND POLICY'}</div>
      ${renderHoldingRefundTable(loc)}
    </div>

    <div class="callout">
      <p>${es
        ? '<strong>Aviso:</strong> El depósito de reserva no constituye un contrato de arrendamiento ni autorizacion de ocupacion. Será acreditado en su totalidad al depósito de seguridad / costos de mudanza una vez ejecutado el contrato por todas las partes.'
        : '<strong>Important:</strong> A holding deposit reserves the property exclusively for lease preparation and does <strong>not</strong> constitute a lease or right of occupancy. It is credited in full (typically to your security deposit) upon lease execution—never an extra charge.'}</p>
    </div>

    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Detalles en Mi Portal' : 'Review Reservation Details'}</a></div>
    ${renderClosing(loc)}`;

  return renderShell({
    title: es ? 'Instrucciones para Depósito de Reserva' : 'Holding Deposit & Reservation Instructions',
    eyebrow: es ? 'Etapa de Reserva' : 'Property Reservation',
    appId,
    statusText: es ? 'Estado: Aprobada — Pendiente de Depósito de Reserva' : 'Status: Approved — Awaiting Holding Deposit',
    statusClass: 'st-amber',
    body,
    locale: loc,
  });
}

// ─── T-09: Holding Deposit Reminder (NEW) ─────────────────────────────────────

export function holdingPaymentReminderHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  feeAmount?: number | string;
  dueDate?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const due = opts.dueDate ? formatDate(opts.dueDate, loc) : (es ? 'proximamente' : 'shortly');
  const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Le recordamos que su ventana para completar el depósito de reserva de <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.feeAmount ? ` (<strong>${formatMoney(opts.feeAmount)}</strong>)` : ''} finaliza el <strong>${escapeHtml(due)}</strong>.`
      : `This is a reminder that your reservation window to complete the holding deposit for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.feeAmount ? ` (<strong>${formatMoney(opts.feeAmount)}</strong>)` : ''} closes on <strong>${escapeHtml(due)}</strong>.`}</p>
    <div class="callout amber">
      <p>${es
        ? 'Sin el depósito confirmado dentro del plazo indicado, la propiedad podrá ser liberada para otros solicitantes aprobados. Si necesita una extension o tiene alguna pregunta, comuniquese con nuestro equipo antes del vencimiento.'
        : 'Without a confirmed holding deposit within the stated timeframe, the property may be released to other approved applicants. If you need a brief extension or have questions, please reach out before the deadline.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Recordatorio de Reserva — Vence ${due} | ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Reminder: Reservation Window Closing | ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Recordatorio: Depósito de Reserva' : 'Reminder: Holding Deposit Pending',
      eyebrow: es ? 'Aviso de Plazo' : 'Reservation Deadline Reminder',
      appId: opts.appId,
      statusText: es ? 'Estado: Ventana de Reserva por Vencer' : 'Status: Reservation Window Closing Soon',
      statusClass: 'st-amber',
      body,
      locale: loc,
    }),
  };
}

// ─── T-10: Holding Deposit Verified Receipt (Replaces holdingFeeReceivedHtml) ─

export function holdingFeeReceivedHtml(
  firstName: string,
  propertyAddress: string,
  portalUrl: string,
  message?: string,
  feeAmount?: number | string,
  remainingBalance?: number | string,
  appId?: string,
  receiptUrl?: string,
  receiptNumber?: string,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  const es = loc === 'es';
  const portal = escapeHtml(appId ? getDirectTenantPortalUrl(appId) : (portalUrl || getDirectTenantPortalUrl()));
  const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Confirmamos la recepcion y verificación de su <strong>depósito de reserva</strong> para <strong>${escapeHtml(propertyAddress)}</strong>. La propiedad ha sido reservada exclusivamente para su hogar y retirada de la disponibilidad activa.`
      : `Choice Properties confirms receipt and verification of your <strong>holding deposit</strong> for <strong>${escapeHtml(propertyAddress)}</strong>. Your unit is now reserved exclusively for your household and removed from active availability.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'COMPROBANTE DE RESERVA' : 'OFFICIAL HOLDING DEPOSIT RECEIPT'}</div>
      <table class="info-table">
        ${receiptNumber ? `<tr><td>${es ? 'Recibo #' : 'Receipt #'}</td><td style="font-family:monospace;"><strong>${escapeHtml(receiptNumber)}</strong></td></tr>` : ''}
        <tr><td>${es ? 'Propiedad reservada' : 'Reserved Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${feeAmount !== undefined && Number(feeAmount) > 0 ? `<tr><td>${es ? 'Depósito acreditado' : 'Holding Deposit Verified'}</td><td><strong>${formatMoney(feeAmount)}</strong></td></tr>` : ''}
        ${remainingBalance !== undefined && Number(remainingBalance) >= 0 ? `<tr><td>${es ? 'Saldo est. de mudanza' : 'Est. Remaining Move-In Balance'}</td><td>${formatMoney(remainingBalance)}</td></tr>` : ''}
        <tr><td>${es ? 'Aplicación' : 'Application'}</td><td>${es ? '100% acreditado al contrato de arrendamiento' : '100% credited toward move-in costs upon lease execution'}</td></tr>
      </table>
    </div>
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="callout blue">
      <h4>${es ? 'Recordatorio de Protección y Plazo' : 'Protection &amp; Timeline Summary'}</h4>
      <p>${es
        ? 'Su depósito de reserva es <strong>100% reembolsable dentro de 24 horas en cualquier momento antes de firmar el contrato</strong>, incluso si decide no continuar con la propiedad. Por favor espere la confirmación de <strong>Contrato Totalmente Ejecutado</strong> antes de cancelar su vivienda actual o contratar mudanza.'
        : 'Under our Holding Deposit Policy, your holding deposit is <strong>100% fully refundable within 24 hours at any time prior to lease signing</strong>, even if you decide not to proceed. Please wait until you receive confirmation of a <strong>Fully Executed Lease</strong> before giving notice at your current home or scheduling movers.'}</p>
    </div>
    <div class="cta-wrap">
      ${receiptUrl
        ? `<a class="cta-btn" href="${escapeHtml(receiptUrl)}">${es ? 'Ver Recibo Oficial' : 'View Official Receipt'}</a>`
        : `<a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a>`}
    </div>
    ${renderClosing(loc, es ? 'Operaciones Financieras y Reservas' : 'Financial Operations & Reservations')}`;

  return renderShell({
    title: es ? 'Depósito de Reserva Confirmado' : 'Holding Deposit Confirmed',
    eyebrow: es ? 'Recibo Oficial de Reserva' : 'Official Reservation Receipt',
    appId,
    statusText: es ? 'Estado: Reservada — Retirada del Mercado Activo' : 'Status: Reserved — Off Active Market',
    statusClass: 'st-green',
    body,
    locale: loc,
  });
}

// ─── T-11: Property Officially Reserved (NEW) ─────────────────────────────────

export function propertyReservedHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  holdingAmount?: number | string;
  holdDays?: number | string;
  holdHours?: number | string;
  holdUntil?: string;
  leaseEta?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const holdText = opts.holdUntil
    ? formatDate(opts.holdUntil, loc)
    : (opts.holdHours && Number(opts.holdHours) > 0 && Number(opts.holdHours) < 48 && Number(opts.holdHours) % 24 !== 0
        ? `${opts.holdHours} ${es ? 'horas' : 'hours'}`
        : (opts.holdDays ? `${opts.holdDays} ${es ? 'días' : 'days'}` : (es ? 'Según lo especificado en su acuerdo' : 'Per your written reservation agreement')));
  const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `<strong>${escapeHtml(opts.propertyAddress)}</strong> esta ahora <strong>oficialmente reservada</strong> para su hogar y ha sido retirada de la disponibilidad publica.`
      : `<strong>${escapeHtml(opts.propertyAddress)}</strong> is now <strong>officially reserved</strong> exclusively for your household and has been removed from public availability.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE LA RESERVA' : 'OFFICIAL RESERVATION SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(opts.propertyAddress)}</strong></td></tr>
        ${opts.holdingAmount ? `<tr><td>${es ? 'Depósito acreditado' : 'Verified Holding Deposit'}</td><td>${formatMoney(opts.holdingAmount)}</td></tr>` : ''}
        <tr><td>${es ? 'Vigencia exclusiva' : 'Exclusive Hold Window'}</td><td>${escapeHtml(holdText)}</td></tr>
        <tr><td>${es ? 'Entrega estimada del contrato' : 'Estimated Lease Delivery'}</td><td>${escapeHtml(opts.leaseEta || (es ? '1 a 2 días habiles' : '1 to 2 business days'))}</td></tr>
      </table>
    </div>
    <div class="callout amber">
      <p>${es
        ? '<strong>Recordatorio:</strong> Una propiedad reservada garantiza exclusividad mientras preparamos su contrato; <strong>aún no constituye un contrato ejecutado</strong>. Una vez recibido el contrato, todos los firmantes contaran con 48 a 72 horas para firmar electronicamente.'
        : '<strong>Important:</strong> Reserved status protects your exclusivity while your lease is prepared; it is <strong>not yet an executed lease</strong>. Once delivered, all required signers will have 48 to 72 hours to complete electronic signature.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Mi Reserva' : 'View Reservation Status'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Propiedad Oficialmente Reservada — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Property Officially Reserved — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Propiedad Oficialmente Reservada' : 'Property Officially Reserved',
      eyebrow: es ? 'Confirmación de Exclusividad' : 'Exclusivity Confirmed',
      appId: opts.appId,
      statusText: es ? 'Estado: Reservada Oficialmente — Preparando Contrato' : 'Status: Officially Reserved — Lease Prep Next',
      statusClass: 'st-green',
      body,
      locale: loc,
    }),
  };
}

// ─── T-12: Lease Preparation Notice (NEW) ─────────────────────────────────────

export function leasePreparationHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  lesseeNames?: string;
  startDate?: string;
  term?: string;
  expectedBy?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Nuestro equipo de contratos esta preparando su Contrato de Arrendamiento y divulgaciones para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Por favor responda dentro de 24 horas si algun dato requiere correccion:`
      : `Our Lease Coordination team is preparing your Lease Agreement and required disclosures for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Please reply within 24 hours if any detail below needs correction:`}</p>
    <table class="info-table">
      ${opts.lesseeNames ? `<tr><td>${es ? 'Nombre(s) legal(es)' : 'Legal Name(s)'}</td><td>${escapeHtml(opts.lesseeNames)}</td></tr>` : ''}
      ${opts.startDate ? `<tr><td>${es ? 'Inicio del contrato' : 'Lease Start Date'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
      ${opts.term ? `<tr><td>${es ? 'Plazo' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
      <tr><td>${es ? 'Entrega estimada' : 'Expected Delivery'}</td><td>${escapeHtml(opts.expectedBy || (es ? '1 a 2 días habiles' : '1 to 2 business days'))}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Revisar Mi Portal' : 'Open Applicant Portal'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return {
    subject: es
      ? `Preparación de Contrato en Curso — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Lease Preparation in Progress — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Contrato en Preparación' : 'Lease Preparation in Progress',
      eyebrow: es ? 'Coordinación de Contratos' : 'Lease Preparation',
      appId: opts.appId,
      statusText: es ? 'Estado: Preparando Documentación del Contrato' : 'Status: Preparing Lease Packet',
      statusClass: 'st-blue',
      body,
      locale: loc,
    }),
  };
}

// ─── T-13: Lease Ready for Review & Signature (Replaces signingEmailHtml) ─────

export function signingEmailHtml(
  firstName: string,
  propertyAddress: string,
  signingUrl: string,
  appId: string,
  leaseData?: { term?: string; startDate?: string; endDate?: string; rent?: string | number; deposit?: string | number; adminFee?: string | number; cleaningFee?: string | number; keyDeposit?: string | number; moveInCosts?: string | number; propertyState?: string; reservationCredit?: string | number; prorationNote?: string; locale?: string },
): string {
  const loc = normalizeLocale(leaseData?.locale);
  const es = loc === 'es';
  const esignLaw = getESignText(leaseData?.propertyState || '');
  const safeUrl = escapeHtml(signingUrl);
  const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Su Contrato de Arrendamiento y anexos para <strong>${escapeHtml(propertyAddress)}</strong> están listos para su revisión y firma electrónica. Revise el resumen de términos clave abajo y lea el documento completo antes de firmar.`
      : `Your Lease Agreement and required addenda for <strong>${escapeHtml(propertyAddress)}</strong> are ready for review and electronic signature. Please review the Key Terms Snapshot below and read the complete Lease Agreement carefully before signing.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE TERMINOS CLAVE' : 'KEY TERMS SNAPSHOT'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${leaseData?.startDate ? `<tr><td>${es ? 'Inicio' : 'Lease Start'}</td><td>${escapeHtml(leaseData.startDate)}</td></tr>` : ''}
        ${leaseData?.endDate ? `<tr><td>${es ? 'Fin' : 'Lease End'}</td><td>${escapeHtml(leaseData.endDate)}</td></tr>` : ''}
        ${leaseData?.term ? `<tr><td>${es ? 'Plazo' : 'Term'}</td><td>${escapeHtml(leaseData.term)}</td></tr>` : ''}
        ${leaseData?.rent != null && leaseData?.rent !== '' ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(leaseData.rent)}</strong></td></tr>` : ''}
        ${leaseData?.deposit != null && leaseData?.deposit !== '' ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(leaseData.deposit)}</td></tr>` : ''}
        ${leaseData?.adminFee ? `<tr><td>${es ? 'Cargo administrativo' : 'Admin / Move-In Fee'}</td><td>${formatMoney(leaseData.adminFee)}</td></tr>` : ''}
        ${leaseData?.cleaningFee ? `<tr><td>${es ? 'Cargo de limpieza' : 'Cleaning Fee'}</td><td>${formatMoney(leaseData.cleaningFee)}</td></tr>` : ''}
        ${leaseData?.keyDeposit ? `<tr><td>${es ? 'Depósito de llaves' : 'Key Deposit'}</td><td>${formatMoney(leaseData.keyDeposit)}</td></tr>` : ''}
        ${leaseData?.reservationCredit ? `<tr><td>${es ? 'Crédito de reserva' : 'Holding Deposit Credit'}</td><td>&minus;${formatMoney(leaseData.reservationCredit)}</td></tr>` : ''}
        ${leaseData?.moveInCosts != null && leaseData?.moveInCosts !== '' ? `<tr><td>${es ? 'Total estimado mudanza' : 'Estimated Move-In Total'}</td><td><strong>${formatMoney(leaseData.moveInCosts)}</strong></td></tr>` : ''}
      </table>
      ${leaseData?.prorationNote ? `<p style="font-size:12px;color:#526579;margin:8px 0 0;line-height:1.5;">${escapeHtml(leaseData.prorationNote)}</p>` : ''}
    </div>
    <div class="callout amber">
      <p>${es
        ? '<strong>Importante:</strong> Todos los firmantes requeridos deben completar su firma (plazo estandar: <strong>48 a 72 horas</strong>). El contrato <strong>no es definitivo ni vinculante</strong> hasta que Choice Properties realice la contrafirma final y entregue su copia ejecutada. Si tiene preguntas, responda <em>antes</em> de firmar.'
        : '<strong>Important:</strong> All required parties must sign (standard window: <strong>48 to 72 hours</strong>). The lease is <strong>not fully executed</strong> until Choice Properties completes final countersignature and delivers your executed PDF copy. Please contact us <em>before</em> signing if you have any questions.'}</p>
    </div>
    <div class="cta-wrap">
      <a class="cta-btn" href="${safeUrl}">${es ? 'Revisar y Firmar Contrato' : 'Review &amp; Sign Lease'}</a>
    </div>
    <p style="font-size:11px;color:#708294;line-height:1.5;margin-top:12px;">${es ? 'Firma electrónica respaldada conforme a' : 'Electronic signature governed by'} ${escapeHtml(esignLaw)}.</p>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;

  return renderShell({
    title: es ? 'Contrato Listo para Firma' : 'Lease Ready for Review & Signature',
    eyebrow: es ? 'Firma Electrónica Segura' : 'Secure E-Signature Packet',
    appId,
    statusText: es ? 'Estado: Enviado — Pendiente de Firma(s)' : 'Status: Sent — Awaiting Signature(s)',
    statusClass: 'st-blue',
    body,
    locale: loc,
  });
}

// ─── T-14: Lease Signature Reminder (Replaces leaseSigningReminderHtml) ───────

export function leaseSigningReminderHtml(
  firstName: string,
  propertyAddress: string,
  portalUrl: string,
  message?: string,
  appId?: string,
  signingUrl?: string,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  const es = loc === 'es';
  const target = escapeHtml(signingUrl || portalUrl || getDirectTenantPortalUrl(appId));
  const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Le recordamos que su firma electrónica en el Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong> sigue pendiente.`
      : `This is a friendly reminder that your electronic signature on the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong> is still pending.`}</p>
    ${message ? `<div class="callout amber"><p>${escapeHtml(message)}</p></div>` : ''}
    <p class="intro-text" style="font-size:13px;">${es
      ? 'Completar su firma a tiempo mantiene activa su reserva y evita retrasos en su fecha de entrega. Si necesita aclaracion sobre alguna clausula, responda antes de firmar.'
      : 'Signing promptly keeps your reservation active and keeps your move-in schedule on track. Please reach out before signing if any section requires clarification.'}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${target}">${es ? 'Completar Firma' : 'Complete Lease Signature'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return renderShell({
    title: es ? 'Recordatorio: Firma de Contrato Pendiente' : 'Reminder: Lease Signature Pending',
    eyebrow: es ? 'Recordatorio de Firma' : 'Signature Reminder',
    appId,
    statusText: es ? 'Estado: Acción Requerida — Firma Pendiente' : 'Status: Action Required — Signature Pending',
    statusClass: 'st-amber',
    body,
    locale: loc,
  });
}

// ─── Tenant Signed Confirmation (Awaiting Countersign) ────────────────────────

export function signedConfirmHtml(
  firstName: string,
  propertyAddress: string,
  appId: string,
  leaseData?: { startDate?: string; endDate?: string; rent?: string | number; moveInCost?: string | number; signature?: string; locale?: string },
): string {
  const loc = normalizeLocale(leaseData?.locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Hemos registrado su firma electrónica en el contrato para <strong>${escapeHtml(propertyAddress)}</strong>. Su documento se encuentra ahora pendiente de contrafirma final por parte de Choice Properties (y demás firmantes si aplica).`
      : `Your electronic signature for <strong>${escapeHtml(propertyAddress)}</strong> has been recorded. Your agreement is now awaiting any remaining signatures and final countersignature by Choice Properties.`}</p>
    <div class="callout blue">
      <p>${es
        ? '<strong>Recordatorio:</strong> Recibirá una confirmación oficial de <strong>Contrato Totalmente Ejecutado</strong> junto con su PDF final en cuanto todas las firmas concluyan.'
        : '<strong>Important:</strong> You will receive an official <strong>Lease Fully Executed Confirmation</strong> with your locked final PDF once all signatures—including Choice Properties\' countersignature—are complete.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado del Contrato' : 'View Lease Status'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return renderShell({
    title: es ? 'Firma Registrada — Pendiente de Contrafirma' : 'Signature Received — Awaiting Countersignature',
    eyebrow: es ? 'Confirmación Parcial' : 'Signature Logged',
    appId,
    statusText: es ? 'Estado: Firmado por Inquilino — Pendiente de Ejecución Final' : 'Status: Tenant Signed — Awaiting Final Execution',
    statusClass: 'st-blue',
    body,
    locale: loc,
  });
}

// ─── T-15: Lease Fully Executed (Replaces leaseFullyExecutedHtml) ─────────────

export function leaseFullyExecutedHtml(
  firstName: string,
  propertyAddress: string,
  portalUrl: string,
  appId?: string,
  leaseData?: { startDate?: string; endDate?: string; rent?: string | number; deposit?: string | number; moveInCost?: string | number; reservationCredit?: string | number; remainingBalance?: string | number; locale?: string },
): string {
  const loc = normalizeLocale(leaseData?.locale);
  const es = loc === 'es';
  const portal = escapeHtml(portalUrl || getDirectTenantPortalUrl(appId));
  const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Su Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong> esta <strong>totalmente ejecutado</strong>. Todas las firmas requeridas—incluyendo la contrafirma autorizada de Choice Properties—han sido completadas.`
      : `Your Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong> is now <strong>fully executed</strong>. All required signatures—including Choice Properties' authorized countersignature—are complete.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DEL CONTRATO EJECUTADO' : 'EXECUTED LEASE SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${leaseData?.startDate ? `<tr><td>${es ? 'Inicio' : 'Start Date'}</td><td>${escapeHtml(leaseData.startDate)}</td></tr>` : ''}
        ${leaseData?.endDate ? `<tr><td>${es ? 'Fin' : 'End Date'}</td><td>${escapeHtml(leaseData.endDate)}</td></tr>` : ''}
        ${leaseData?.rent != null && leaseData?.rent !== '' ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td>${formatMoney(leaseData.rent)}</td></tr>` : ''}
        ${leaseData?.deposit != null && leaseData?.deposit !== '' ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(leaseData.deposit)}</td></tr>` : ''}
        ${leaseData?.reservationCredit ? `<tr><td>${es ? 'Crédito de reserva aplicado' : 'Holding Deposit Credit'}</td><td>&minus;${formatMoney(leaseData.reservationCredit)}</td></tr>` : ''}
        ${leaseData?.remainingBalance !== undefined ? `<tr><td>${es ? 'Saldo restante de mudanza' : 'Remaining Move-In Balance'}</td><td><strong class="money-total">${formatMoney(leaseData.remainingBalance)}</strong></td></tr>` : ''}
      </table>
    </div>
    <div class="callout amber">
      <p>${es
        ? '<strong>Siguiente paso antes de la entrega de llaves:</strong> La ejecución del contrato establece su arrendamiento; las llaves y el acceso se entregan una vez confirmado el saldo de mudanza y los requisitos previos (servicios y seguro, si aplica). Su copia PDF ejecutada esta disponible en su portal.'
        : '<strong>Next Step Before Keys:</strong> Lease execution establishes your contract; keys and entry access are released after remaining move-in funds are confirmed and pre-move-in steps (utilities and insurance, if required) are complete. Your executed PDF copy is ready in your portal.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Descargar Contrato Ejecutado' : 'View Executed Lease PDF'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return renderShell({
    title: es ? 'Contrato Totalmente Ejecutado' : 'Lease Fully Executed',
    eyebrow: es ? 'Confirmación Contractual' : 'Executed Agreement',
    appId,
    statusText: es ? 'Estado: Ejecutado — Todas las Firmas Completadas' : 'Status: Executed — All Signatures Complete',
    statusClass: 'st-green',
    body,
    locale: loc,
  });
}

// ─── T-16: Outstanding Move-In Payment Statement (NEW) ────────────────────────

export function moveInStatementHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  startDate?: string;
  dueDate?: string;
  securityDeposit?: number;
  firstMonthRent?: number;
  petDeposit?: number;
  otherCharges?: number;
  grossTotal: number;
  holdingCredit: number;
  netBalance: number;
  message?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const due = opts.dueDate ? formatDate(opts.dueDate, loc) : (es ? 'antes de la entrega de llaves' : 'prior to key release');
  const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Con su contrato ejecutado para <strong>${escapeHtml(opts.propertyAddress)}</strong>, a continuación presentamos su <strong>Estado de Cuenta de Mudanza</strong>:`
      : `With your lease executed for <strong>${escapeHtml(opts.propertyAddress)}</strong>, below is your itemized <strong>Move-In Statement</strong>:`}</p>
    <table class="info-table">
      ${opts.securityDeposit !== undefined ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.securityDeposit)}</td></tr>` : ''}
      ${opts.firstMonthRent !== undefined ? `<tr><td>${es ? 'Renta primer mes' : 'First Month Rent'}</td><td>${formatMoney(opts.firstMonthRent)}</td></tr>` : ''}
      ${opts.otherCharges ? `<tr><td>${es ? 'Otros cargos autorizados' : 'Other Lease Charges'}</td><td>${formatMoney(opts.otherCharges)}</td></tr>` : ''}
      <tr><td><strong>${es ? 'Subtotal' : 'Gross Move-In Total'}</strong></td><td><strong>${formatMoney(opts.grossTotal)}</strong></td></tr>
      <tr><td>${es ? 'Menos: Crédito de reserva' : 'Less: Verified Holding Credit'}</td><td style="color:#166534;"><strong>&minus;${formatMoney(opts.holdingCredit)}</strong></td></tr>
      <tr><td><strong>${es ? 'SALDO NETO PENDIENTE' : 'NET BALANCE DUE'}</strong></td><td><strong class="money-total">${formatMoney(opts.netBalance)}</strong></td></tr>
      <tr><td>${es ? 'Fecha limite' : 'Payment Due'}</td><td><strong>${escapeHtml(due)}</strong></td></tr>
    </table>
    <div class="callout amber">
      <p>${es
        ? 'Nuestro equipo se comunicara mediante su canal preferido para coordinar la liquidacion del saldo restante. Las llaves se entregan una vez confirmado el pago total.'
        : 'Our leasing desk will coordinate settlement of your remaining balance via your preferred contact method. Keys and access are released once full payment is confirmed.'}</p>
    </div>
    ${opts.message ? `<div class="callout"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado de Cuenta' : 'View Statement in Portal'}</a></div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;
  return {
    subject: es
      ? `Estado de Cuenta de Mudanza — Saldo ${formatMoney(opts.netBalance)} | ${shortProp(opts.propertyAddress)}`
      : `Move-In Statement — Balance Due ${formatMoney(opts.netBalance)} | ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Estado de Cuenta de Mudanza' : 'Move-In Statement & Balance Due',
      eyebrow: es ? 'Liquidacion Previa a la Entrega' : 'Pre-Move-In Settlement',
      appId: opts.appId,
      statusText: es ? `Saldo Neto: ${formatMoney(opts.netBalance)}` : `Net Balance Due: ${formatMoney(opts.netBalance)}`,
      statusClass: opts.netBalance > 0 ? 'st-amber' : 'st-green',
      body,
      locale: loc,
    }),
  };
}

// ─── T-18: Move-In Prep (Replaces moveInPrepHtml) ─────────────────────────────

export function moveInPrepHtml(
  firstName: string,
  propertyAddress: string,
  message?: string,
  appId?: string,
  leaseData?: { rent?: string | number; deposit?: string | number; moveInCost?: string | number; reservationCredit?: string | number; remainingBalance?: string | number; startDate?: string; locale?: string },
): string {
  const loc = normalizeLocale(leaseData?.locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const moveInTotal = leaseData?.moveInCost || (leaseData?.rent && leaseData?.deposit ? Number(leaseData.rent) + Number(leaseData.deposit) : null);
  const creditNum = leaseData?.reservationCredit != null ? Number(leaseData.reservationCredit) : 0;
  const netBalance = leaseData?.remainingBalance != null
    ? leaseData.remainingBalance
    : (moveInTotal != null && creditNum > 0 ? Math.max(0, Number(moveInTotal) - creditNum) : moveInTotal);

  const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Su mudanza a <strong>${escapeHtml(propertyAddress)}</strong>${leaseData?.startDate ? ` el <strong>${escapeHtml(leaseData.startDate)}</strong>` : ''} se acerca. Complete esta lista antes de su cita de entrega de llaves:`
      : `Your move-in to <strong>${escapeHtml(propertyAddress)}</strong>${leaseData?.startDate ? ` on <strong>${escapeHtml(leaseData.startDate)}</strong>` : ''} is approaching. Please complete the checklist below prior to your handover appointment:`}</p>
    <ul class="steps-list">
      <li><span class="step-badge">1</span>${es ? '<strong>Servicios publicos:</strong> Active electrico, gas, agua/basura e internet a partir de su fecha de inicio.' : '<strong>Utilities:</strong> Schedule electric, gas, water/trash, and internet activation effective on your lease start date.'}</li>
      <li><span class="step-badge">2</span>${es ? '<strong>Seguro de inquilino (si aplica):</strong> Prepare su comprobante de poliza activa conforme al contrato.' : '<strong>Renters Insurance (if required):</strong> Confirm active coverage meeting your lease requirements.'}</li>
      <li><span class="step-badge">3</span>${es ? '<strong>Identificación y logistica:</strong> Traiga identificación oficial con foto y confirme si aplica reservacion de elevador/HOA.' : '<strong>ID &amp; Building Logistics:</strong> Bring valid government photo ID; confirm any HOA or elevator booking rules if applicable.'}</li>
      ${netBalance != null ? `<li><span class="step-badge">4</span>${es ? `<strong>Saldo de mudanza:</strong> Verifique liquidacion de <strong>${formatMoney(netBalance)}</strong>${creditNum > 0 ? ` (incluye crédito de reserva de ${formatMoney(creditNum)})` : ''}.` : `<strong>Move-In Balance:</strong> Confirm settlement of <strong>${formatMoney(netBalance)}</strong>${creditNum > 0 ? ` (reflects ${formatMoney(creditNum)} holding deposit credit)` : ''}.`}</li>` : ''}
    </ul>
    ${message ? `<div class="callout blue"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Lista de Mudanza' : 'Open Move-In Checklist'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;

  return renderShell({
    title: es ? 'Preparación para Su Mudanza' : 'Move-In Preparation Guide',
    eyebrow: es ? 'Lista Previa a la Entrega' : 'Pre-Move-In Readiness',
    appId,
    statusText: es ? 'Estado: Preparando Entrega de Propiedad' : 'Status: Preparing for Handover',
    statusClass: 'st-blue',
    body,
    locale: loc,
  });
}

// ─── T-19: Move-In Date Confirmed (Replaces moveinEmailHtml) ──────────────────

export function moveinEmailHtml(
  firstName: string,
  propertyAddress: string,
  moveInDate?: string,
  message?: string,
  appId?: string,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es
      ? `Su cita de mudanza y entrega de llaves para <strong>${escapeHtml(propertyAddress)}</strong> esta <strong>confirmada</strong>${moveInDate ? ` para el <strong>${escapeHtml(moveInDate)}</strong>` : ''}.`
      : `Your move-in and key handover for <strong>${escapeHtml(propertyAddress)}</strong> is <strong>confirmed</strong>${moveInDate ? ` for <strong>${escapeHtml(moveInDate)}</strong>` : ''}.`}</p>
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="callout"><p>${es
      ? 'Traiga una identificación oficial con foto. Las llaves y codigos de acceso se entregan exclusivamente en la cita programada.'
      : 'Please bring valid government photo ID. Keys and access credentials are issued directly upon handover verification.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Detalles de Entrega' : 'View Move-In Details'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
  return renderShell({
    title: es ? 'Fecha de Mudanza Confirmada' : 'Move-In Date Confirmed',
    eyebrow: es ? 'Entrega Programada' : 'Scheduled Handover',
    appId,
    statusText: es ? 'Estado: Mudanza Confirmada' : 'Status: Move-In Confirmed',
    statusClass: 'st-green',
    body,
    locale: loc,
  });
}

// ─── T-20/T-21/T-22/T-23/T-24/T-25/T-26/T-27/T-28 (NEW) ──────────────────────

export function handoverConfirmationHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  possessionDate?: string;
  keysIssued?: string;
  conditionDueDate?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const condDue = opts.conditionDueDate ? formatDate(opts.conditionDueDate, loc) : (es ? '7 días calendario desde hoy' : '7 calendar days from today');
  const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Confirmamos la entrega oficial de posesión de <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.possessionDate ? ` el <strong>${escapeHtml(opts.possessionDate)}</strong>` : ''}.`
      : `This confirms official transfer of possession for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.possessionDate ? ` on <strong>${escapeHtml(opts.possessionDate)}</strong>` : ''}.`}</p>
    <table class="info-table">
      ${opts.keysIssued ? `<tr><td>${es ? 'Llaves / Accesos entregados' : 'Keys &amp; Access Issued'}</td><td>${escapeHtml(opts.keysIssued)}</td></tr>` : ''}
      <tr><td>${es ? 'Plazo informe de condición' : 'Condition Report Window'}</td><td><strong>${escapeHtml(condDue)}</strong></td></tr>
    </table>
    <div class="callout blue"><p>${es
      ? 'Revise el informe base en su portal y registre cualquier observación preexistente antes de la fecha limite para proteger su registro de depósito de seguridad.'
      : 'Please review the baseline inspection report in your portal and submit any pre-existing condition notes/photos by the deadline above to protect your security deposit records.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Abrir Informe de Condición' : 'Open Inspection Report'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
  return {
    subject: es
      ? `Posesión Confirmada e Informe de Entrega — ${shortProp(opts.propertyAddress)}`
      : `Possession Confirmed & Move-In Report — ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Entrega de Propiedad Confirmada' : 'Property Handover Confirmed',
      eyebrow: es ? 'Transferencia Oficial de Posesión' : 'Possession Confirmed',
      appId: opts.appId,
      statusText: es ? 'Estado: Mudanza Completada — Posesión Entregada' : 'Status: Move-In Complete — Possession Transferred',
      statusClass: 'st-green',
      body,
      locale: loc,
    }),
  };
}

export function welcomeHomeHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  portalUrl?: string;
  emergencyPhone?: string;
  message?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const body = `
    <p class="greeting">${es ? `Bienvenido/a a su nuevo hogar, ${escapeHtml(opts.firstName)}.` : `Welcome home, ${escapeHtml(opts.firstName)}.`}</p>
    <p class="intro-text">${es
      ? `Nos alegra darle la bienvenida a <strong>${escapeHtml(opts.propertyAddress)}</strong>. Aquí tiene una guía rapida para sus primeras semanas:`
      : `We are glad to welcome you to <strong>${escapeHtml(opts.propertyAddress)}</strong>. Here is a quick-reference guide for your first weeks:`}</p>
    <ul class="steps-list">
      <li><span class="step-badge">1</span>${es ? '<strong>Portal del Residente:</strong> Consulte su contrato, recibos y estado de cuenta en cualquier momento.' : '<strong>Resident Portal:</strong> Access your lease, receipts, and account balance anytime.'}</li>
      <li><span class="step-badge">2</span>${es ? '<strong>Mantenimiento rutinario:</strong> Reporte solicitudes desde su portal con breve descripción y foto.' : '<strong>Routine Maintenance:</strong> Submit requests through your portal with a brief description and photo.'}</li>
      <li><span class="step-badge">3</span>${es ? '<strong>Emergencias 24/7:</strong> En caso de fuga activa, falta de calefacción en clima extremo, falla eléctrica o cerradura insegura, contacte de inmediato' : '<strong>Urgent Issues:</strong> For active leaks, loss of heat in extreme weather, major electrical issues, or insecure locks, contact us immediately'}${opts.emergencyPhone ? `: <strong>${escapeHtml(opts.emergencyPhone)}</strong>.` : '.'}</li>
    </ul>
    ${opts.message ? `<div class="callout green"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Servicios al Residente' : 'Resident Services')}`;
  return {
    subject: es
      ? `Bienvenido/a a Casa — Guía del Residente | ${shortProp(opts.propertyAddress)}`
      : `Welcome Home — Resident Guide | ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Bienvenido/a a Su Nuevo Hogar' : 'Welcome to Your New Home',
      eyebrow: es ? 'Servicios al Residente' : 'Resident Services',
      appId: opts.appId,
      statusText: es ? 'Estado: Residencia Activa' : 'Status: Active Tenancy',
      statusClass: 'st-green',
      body,
      locale: loc,
    }),
  };
}

export function postMoveInFollowUpHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  conditionDueDate?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Ahora que lleva aproximadamente 48 horas en <strong>${escapeHtml(opts.propertyAddress)}</strong>, queremos confirmar que todo funcione correctamente: cerraduras, electrodomesticos, calefacción/aire acondicionado, agua caliente y servicios.`
      : `Now that you have had about 48 hours to settle into <strong>${escapeHtml(opts.propertyAddress)}</strong>, we are checking in to ensure everything is working smoothly—locks, appliances, heating/cooling, hot water, and utilities.`}</p>
    <div class="callout blue"><p>${es
      ? `Si algo requiere atención, responda a este correo o reporte el detalle en su portal.${opts.conditionDueDate ? ` Recordatorio: la ventana del informe de condición vence el <strong>${escapeHtml(formatDate(opts.conditionDueDate, loc))}</strong>.` : ''}`
      : `If anything needs attention, simply reply or submit a quick note in your portal.${opts.conditionDueDate ? ` Friendly reminder: your Move-In Condition Report window remains open through <strong>${escapeHtml(formatDate(opts.conditionDueDate, loc))}</strong>.` : ''}`}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Servicios al Residente' : 'Resident Services')}`;
  return {
    subject: es
      ? `Seguimiento a las 48 Horas de Mudanza — ${shortProp(opts.propertyAddress)}`
      : `48-Hour Move-In Check-In — ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Seguimiento de Mudanza (48 Horas)' : '48-Hour Move-In Check-In',
      eyebrow: es ? 'Cuidado del Residente' : 'Resident Care',
      appId: opts.appId,
      statusClass: 'st-navy',
      body,
      locale: loc,
    }),
  };
}

export function missedDeadlineHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  deadlineLabel?: string;
  deadlineDate?: string;
  message?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const action = opts.deadlineLabel || (es ? 'requisito pendiente' : 'required step');
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `El plazo para completar <strong>${escapeHtml(action)}</strong> respecto a <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.deadlineDate ? ` (${escapeHtml(opts.deadlineDate)})` : ''} ha vencido.`
      : `Our deadline to complete <strong>${escapeHtml(action)}</strong> for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.deadlineDate ? ` (${escapeHtml(opts.deadlineDate)})` : ''} has passed.`}</p>
    <div class="callout amber"><p>${escapeHtml(opts.message || (es
      ? 'La propiedad podrá ser liberada a otros solicitantes aprobados. Si ya completo este paso o necesita asistencia inmediata, responda a este correo hoy mismo.'
      : 'The property may now be released to other approved applicants. If you have already completed this step or need quick assistance, please reply today.'))}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado Actual' : 'Check Current Status'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Aviso de Plazo Vencido — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Missed Deadline Notice — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Aviso de Plazo Vencido' : 'Missed Deadline Notice',
      eyebrow: es ? 'Actualización de Expediente' : 'File Update',
      appId: opts.appId,
      statusText: es ? 'Estado: Plazo Vencido' : 'Status: Deadline Passed',
      statusClass: 'st-amber',
      body,
      locale: loc,
    }),
  };
}

export function clientWithdrawalHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  stage?: 'unpaid' | 'paid_pre_review' | 'paid_in_review' | 'holding_stage';
  creditNotice?: CreditNoticeInfo;
  message?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const stage = opts.stage || 'paid_pre_review';
  const summaryMap: Record<string, string> = es ? {
    unpaid: 'Su solicitud fue cancelada sin cargo alguno. Sus créditos existentes no se ven afectados.',
    paid_pre_review: 'Como su retiro ocurrio antes del inicio de la revisión activa, aunque la tarifa de solicitud no es reembolsable, se han aplicado automáticamente sus 2 créditos de solicitud conforme a nuestra Política de Créditos.',
    paid_in_review: 'Debido a que la revisión activa ya habia iniciado, la tarifa de solicitud no es reembolsable y no se emiten créditos de solicitud de manera automatica. Si existen circunstancias excepcionales, contacte a nuestro equipo.',
    holding_stage: 'El retiro antes de firmar el contrato califica para un reembolso del 100% de su depósito de reserva conforme a nuestra Política de Depósito de Reserva.',
  } : {
    unpaid: 'Your application has been cancelled at no charge. Any existing application credits remain unaffected.',
    paid_pre_review: 'Because you withdrew after payment but before active screening began, your fee converts automatically into 2 reusable application credits under our Application Credit Policy.',
    paid_in_review: 'Because active screening review had already started, credits are not automatically issued for this withdrawal. Please reply if you have extenuating circumstances.',
    holding_stage: 'Because you withdrew prior to signing the lease, any holding deposit paid is 100% fully refundable within 24 hours under our Holding Deposit Policy.',
  };
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Confirmamos el cierre de su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong> conforme a su solicitud de retiro.`
      : `This confirms receipt of your request to withdraw your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Your file has been closed.`}</p>
    <div class="callout"><p>${escapeHtml(summaryMap[stage] || summaryMap.paid_pre_review)}</p></div>
    ${stage === 'paid_pre_review' ? renderCreditPolicyBox(opts.creditNotice, loc) : ''}
    ${stage === 'holding_stage' ? renderHoldingRefundTable(loc) : ''}
    ${opts.message ? `<div class="callout"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Explorar Otras Propiedades' : 'Browse Available Homes'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Confirmación de Retiro — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`
      : `Withdrawal Confirmed — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Retiro de Solicitud Confirmado' : 'Application Withdrawal Confirmed',
      eyebrow: es ? 'Cierre de Expediente' : 'File Closed',
      appId: opts.appId,
      statusText: es ? 'Estado: Retirada / Cerrada' : 'Status: Withdrawn / Closed',
      statusClass: 'st-slate',
      body,
      locale: loc,
    }),
  };
}

export function transactionCancellationHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  reason?: string;
  refundAmount?: number | string;
  refundWindow?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Lamentamos informarle que, debido a ${escapeHtml(opts.reason || 'circunstancias imprevistas con la disponibilidad de la propiedad')}, Choice Properties no puede continuar con su proceso para <strong>${escapeHtml(opts.propertyAddress)}</strong>.`
      : `We regret to inform you that due to ${escapeHtml(opts.reason || 'unforeseen property availability circumstances')}, Choice Properties is unable to proceed with your transaction for <strong>${escapeHtml(opts.propertyAddress)}</strong>.`}</p>
    <div class="callout green">
      <h4>${es ? 'Garantia de Protección al Inquilino — Reembolso Total' : 'Tenant Protection Guarantee — Full Refund'}</h4>
      <p>${es
        ? `Dado que esta cancelación no se debe a su acción, <strong>el 100% de los pagos aplicables</strong>${opts.refundAmount ? ` (<strong>${formatMoney(opts.refundAmount)}</strong>)` : ''} será reembolsado${opts.refundWindow ? ` dentro de ${escapeHtml(opts.refundWindow)}` : ''}. Además, podemos darle prioridad para una propiedad comparable disponible.`
        : `Because this cancellation is not due to your actions, <strong>100% of applicable payments received</strong>${opts.refundAmount ? ` (<strong>${formatMoney(opts.refundAmount)}</strong>)` : ''} will be refunded${opts.refundWindow ? ` within ${escapeHtml(opts.refundWindow)}` : ''}. We can also prioritize a rematch to a comparable available listing if desired.`}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Ver Propiedades Comparables' : 'Explore Comparable Homes'}</a></div>
    ${renderClosing(loc, es ? 'Gerencia de Operaciones' : 'Operations Management')}`;
  return {
    subject: es
      ? `Aviso Importante: Cancelación y Reembolso — ${shortProp(opts.propertyAddress)}`
      : `Transaction Cancellation & Refund Update — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
    html: renderShell({
      title: es ? 'Cancelación de Transacción y Reembolso' : 'Transaction Cancellation & Full Refund',
      eyebrow: es ? 'Garantia de Protección al Inquilino' : 'Tenant Protection Guarantee',
      appId: opts.appId,
      statusText: es ? 'Estado: Cancelada — Reembolso Completo' : 'Status: Cancelled — Full Refund Initiated',
      statusClass: 'st-red',
      body,
      locale: loc,
    }),
  };
}

export function duplicateApplicationHtml(opts: {
  appId: string;
  originalAppId: string;
  firstName: string;
  propertyAddress: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(getDirectTenantPortalUrl(opts.originalAppId));
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Detectamos una solicitud duplicada para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Para evitar cargos o tramites dobles, mantendremos activa su solicitud original (<strong>${escapeHtml(opts.originalAppId)}</strong>) y hemos cerrado el registro duplicado (<strong>${escapeHtml(opts.appId)}</strong>).`
      : `We detected a duplicate submission for <strong>${escapeHtml(opts.propertyAddress)}</strong>. To prevent duplicate charges or processing, your earliest submission (<strong>${escapeHtml(opts.originalAppId)}</strong>) remains active and the duplicate entry (<strong>${escapeHtml(opts.appId)}</strong>) has been closed.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Solicitud Activa' : 'Open Active Application'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es
      ? `Solicitud Duplicada Consolidada — ${shortProp(opts.propertyAddress)} (Ref: ${opts.originalAppId})`
      : `Duplicate Application Consolidated — ${shortProp(opts.propertyAddress)} (Ref: ${opts.originalAppId})`,
    html: renderShell({
      title: es ? 'Solicitud Duplicada Consolidada' : 'Duplicate Application Consolidated',
      eyebrow: es ? 'Control de Expediente' : 'Application Intake',
      appId: opts.originalAppId,
      statusClass: 'st-slate',
      body,
      locale: loc,
    }),
  };
}

export function firstRentReminderHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  amount: number | string;
  dueDate: string;
  prorationNote?: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Le recordamos que su próximo pago de renta para <strong>${escapeHtml(opts.propertyAddress)}</strong> vence el <strong>${escapeHtml(opts.dueDate)}</strong>.`
      : `This is a friendly reminder that your upcoming rent payment for <strong>${escapeHtml(opts.propertyAddress)}</strong> is due on <strong>${escapeHtml(opts.dueDate)}</strong>.`}</p>
    <table class="info-table">
      <tr><td>${es ? 'Monto programado' : 'Scheduled Amount'}</td><td><strong class="money-total">${formatMoney(opts.amount)}</strong></td></tr>
      <tr><td>${es ? 'Fecha de vencimiento' : 'Due Date'}</td><td>${escapeHtml(opts.dueDate)}</td></tr>
    </table>
    ${opts.prorationNote ? `<div class="callout blue"><p>${escapeHtml(opts.prorationNote)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;
  return {
    subject: es
      ? `Recordatorio de Renta — Vence ${opts.dueDate} | ${shortProp(opts.propertyAddress)}`
      : `Upcoming Rent Reminder — Due ${opts.dueDate} | ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Recordatorio de Renta' : 'Upcoming Rent Reminder',
      eyebrow: es ? 'Facturacion de Arrendamiento' : 'Resident Billing',
      appId: opts.appId,
      statusClass: 'st-navy',
      body,
      locale: loc,
    }),
  };
}

export function conditionReportReminderHtml(opts: {
  appId: string;
  firstName: string;
  propertyAddress: string;
  dueDate: string;
  portalUrl?: string;
  locale?: string;
}): TemplateOutput {
  const loc = normalizeLocale(opts.locale);
  const es = loc === 'es';
  const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
  const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es
      ? `Recordatorio amigable: el plazo para enviar sus notas o fotos del <strong>Informe de Condición de Mudanza</strong> para <strong>${escapeHtml(opts.propertyAddress)}</strong> finaliza el <strong>${escapeHtml(opts.dueDate)}</strong>.`
      : `Friendly reminder: your window to submit notes or photos for your <strong>Move-In Condition Report</strong> at <strong>${escapeHtml(opts.propertyAddress)}</strong> closes on <strong>${escapeHtml(opts.dueDate)}</strong>.`}</p>
    <div class="callout blue"><p>${es
      ? 'Documentar cualquier detalle preexistente protege su depósito de seguridad al finalizar el contrato.'
      : 'Documenting any pre-existing wear helps protect your security deposit record at move-out.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Enviar Notas de Condición' : 'Submit Condition Notes'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
  return {
    subject: es
      ? `Recordatorio: Informe de Condición Vence ${opts.dueDate} — ${shortProp(opts.propertyAddress)}`
      : `Reminder: Move-In Condition Notes Due ${opts.dueDate} — ${shortProp(opts.propertyAddress)}`,
    html: renderShell({
      title: es ? 'Recordatorio: Informe de Condición' : 'Move-In Condition Report Reminder',
      eyebrow: es ? 'Protección del Depósito' : 'Deposit Protection',
      appId: opts.appId,
      statusClass: 'st-blue',
      body,
      locale: loc,
    }),
  };
}

// ─── T-23 Compatibility: Lease Expiry Alert (Replaces leaseExpiryAlertHtml) ────

export function leaseExpiryAlertHtml(
  firstName: string,
  propertyAddress: string,
  leaseEndDate: string,
  appId: string,
  tenantEmail: string,
  tenantPhone?: string,
): string {
  return missedDeadlineHtml({
    appId,
    firstName: 'Leasing Team',
    propertyAddress,
    deadlineLabel: `Unsigned Lease (${firstName})`,
    deadlineDate: leaseEndDate,
    message: `Applicant: ${firstName} (${tenantEmail}${tenantPhone ? ' | ' + tenantPhone : ''}). The lease signature deadline has expired—review whether to extend or release the reservation.`,
    locale: 'en',
  }).html;
}

// ─── Restyled Existing Internal / Household / Landlord / Portal Helpers ───────

export function coApplicantScreeningConsentHtml(
  firstName: string,
  appId: string,
  consentLink: string,
  opts?: { applicantType?: string; roleLabel?: string; submissionMethod?: string; primaryName?: string; propertyAddress?: string; locale?: 'en' | 'es'; },
): string {
  const loc = normalizeLocale(opts?.locale);
  const es = loc === 'es';
  const role = escapeHtml(opts?.roleLabel || (es ? 'Miembro del Hogar' : 'Household Member'));
  const primary = escapeHtml(opts?.primaryName || (es ? 'el solicitante principal' : 'the primary applicant'));
  const prop = escapeHtml(opts?.propertyAddress || (es ? 'la propiedad solicitada' : 'the selected property'));
  const safeLink = escapeHtml(consentLink);
  const isInvited = opts?.submissionMethod === 'invited';
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName || role)},` : `Dear ${escapeHtml(firstName || role)},`}</p>
    <p class="intro-text">${es
      ? `${primary} le ha agregado como <strong>${role}</strong> en una solicitud para <strong>${prop}</strong>. Complete este enlace privado seguro ${isInvited ? 'para ingresar sus datos, documentos y autorizacion de evaluación' : 'para revisar y autorizar la evaluación correspondiente'} — sin generar solicitudes duplicadas.`
      : `${primary} has included you as a <strong>${role}</strong> on a rental application for <strong>${prop}</strong>. Please use your secure private link below ${isInvited ? 'to complete your details, documents, and screening authorization' : 'to review and authorize screening'}—without creating a duplicate application.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${safeLink}">${es ? 'Completar y Autorizar' : 'Complete &amp; Authorize'}</a></div>
    ${renderClosing(loc)}`;
  return renderShell({
    title: es ? 'Autorizacion de Evaluación Requerida' : 'Household Member Authorization Required',
    eyebrow: es ? 'Enlace Privado de Hogar' : 'Private Household Link',
    appId,
    statusClass: 'st-blue',
    body,
    locale: loc,
  });
}

export function adminNotificationHtml(
  firstName: string,
  lastName: string,
  email: string,
  propertyAddress: string,
  appId: string,
  fields?: ApplicationFields,
  enforcedFee?: number | null,
): string {
  const fee = enforcedFee !== undefined && enforcedFee !== null ? formatMoney(enforcedFee) : `$${safeFee(fields?.['Application Fee'])}`;
  const body = `
    <p class="intro-text">A new formal rental application has been submitted for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(firstName)} ${escapeHtml(lastName)}</strong></td></tr>
      <tr><td>Email</td><td>${escapeHtml(email)}</td></tr>
      <tr><td>Phone</td><td>${escapeHtml(fields?.['Phone'] || '—')}</td></tr>
      <tr><td>Property</td><td>${escapeHtml(propertyAddress)}</td></tr>
      <tr><td>Fee</td><td>${escapeHtml(fee)}</td></tr>
      <tr><td>Preferred Payment</td><td>${escapeHtml(fields?.['Primary Payment Method'] || '—')}</td></tr>
      <tr><td>Monthly Income</td><td>${escapeHtml(fields?.['Monthly Income'] || '—')}</td></tr>
      <tr><td>Desired Move-In</td><td>${escapeHtml(fields?.['Requested Move-in Date'] || '—')}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/applications.html">Open Applications Queue</a></div>`;
  return renderShell({
    title: 'New Rental Application Received',
    eyebrow: 'Internal Operations Alert',
    appId,
    statusText: 'Action: Coordinate Fee & Begin 24–48 hr Review',
    statusClass: 'st-navy',
    body,
    locale: 'en',
  });
}

export function adminReviewSummaryHtml(
  firstName: string,
  lastName: string,
  email: string,
  phone: string,
  propertyAddress: string,
  appId: string,
  feeReceived?: number | string,
  appData?: Record<string, unknown>,
): string {
  const body = `
    <p class="intro-text">Holding deposit payment has been verified for <strong>${escapeHtml(propertyAddress)}</strong>. Proceed with lease preparation.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(firstName)} ${escapeHtml(lastName)}</strong></td></tr>
      <tr><td>Contact</td><td>${escapeHtml(email)} ${phone ? `| ${escapeHtml(phone)}` : ''}</td></tr>
      <tr><td>Holding Deposit</td><td><strong>${feeReceived ? formatMoney(feeReceived) : '—'}</strong></td></tr>
      <tr><td>Target Start</td><td>${escapeHtml(appData?.['lease_start_date'] || appData?.['requested_move_in_date'] || '—')}</td></tr>
      <tr><td>Monthly Rent</td><td>${appData?.['monthly_rent'] ? formatMoney(Number(appData['monthly_rent'])) : '—'}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/applications.html">Prepare Lease Packet</a></div>`;
  return renderShell({
    title: 'Reservation Verified — Ready for Lease Prep',
    eyebrow: 'Internal Operations Alert',
    appId,
    statusText: 'Unit Off-Market — Prepare Lease Within 1–2 Business Days',
    statusClass: 'st-green',
    body,
    locale: 'en',
  });
}

export function coApplicantInviteHtml(coFirstName: string, primaryName: string, propertyAddress: string, signingUrl: string, appId: string, signerRoleLabel = 'Co-Applicant', locale?: string): string {
  const loc = normalizeLocale(locale);
  const es = loc === 'es';
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(coFirstName)},` : `Dear ${escapeHtml(coFirstName)},`}</p>
    <p class="intro-text">${es
      ? `${escapeHtml(primaryName)} ha firmado el Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong>. Ahora se requiere su firma como <strong>${escapeHtml(signerRoleLabel)}</strong> para completar la ejecución.`
      : `${escapeHtml(primaryName)} has signed the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong>. Your signature as <strong>${escapeHtml(signerRoleLabel)}</strong> is now required to complete execution.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(signingUrl)}">${es ? 'Revisar y Firmar Contrato' : 'Review &amp; Sign Agreement'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return renderShell({
    title: es ? `Firma Requerida (${signerRoleLabel})` : `${signerRoleLabel} Signature Required`,
    eyebrow: es ? 'Paquete Seguro de Firma Electrónica' : 'Secure E-Signature Packet',
    appId,
    statusClass: 'st-blue',
    body,
    locale: loc,
  });
}

export function coApplicantSignedHtml(coFirstName: string, propertyAddress: string, appId: string, signerRoleLabel = 'Co-Applicant', locale?: string): string {
  const loc = normalizeLocale(locale);
  const es = loc === 'es';
  const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(coFirstName)},` : `Dear ${escapeHtml(coFirstName)},`}</p>
    <p class="intro-text">${es
      ? `Gracias. Su firma como <strong>${escapeHtml(signerRoleLabel)}</strong> para <strong>${escapeHtml(propertyAddress)}</strong> ha sido registrada. Recibirá el PDF totalmente ejecutado en cuanto concluyan todas las firmas requeridas, incluida la contrafirma de Choice Properties.`
      : `Thank you. Your signature as <strong>${escapeHtml(signerRoleLabel)}</strong> for <strong>${escapeHtml(propertyAddress)}</strong> has been recorded. You will receive the fully executed PDF once all required signatures—including Choice Properties' countersignature—are complete.`}</p>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
  return renderShell({
    title: es ? 'Firma Registrada' : 'Signature Recorded',
    eyebrow: es ? 'Confirmación de Firma' : 'Lease Signing Confirmation',
    appId,
    statusClass: 'st-green',
    body,
    locale: loc,
  });
}

export function amendmentRequestHtml(firstName: string, propertyAddress: string, amendmentTitle: string, signingUrl: string, appId: string): string {
  const body = `
    <p class="greeting">Dear ${escapeHtml(firstName)},</p>
    <p class="intro-text">A lease amendment (<strong>${escapeHtml(amendmentTitle)}</strong>) for <strong>${escapeHtml(propertyAddress)}</strong> is ready for your review and signature.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(signingUrl)}">Review &amp; Sign Amendment</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
  return renderShell({ title: 'Lease Amendment Ready', eyebrow: 'Lease Modification', appId, statusClass: 'st-blue', body });
}

export function amendmentSignedHtml(firstName: string, propertyAddress: string, amendmentTitle: string, appId: string): string {
  const body = `
    <p class="greeting">Dear ${escapeHtml(firstName)},</p>
    <p class="intro-text">The lease amendment <strong>${escapeHtml(amendmentTitle)}</strong> for <strong>${escapeHtml(propertyAddress)}</strong> has been signed and archived with your lease records.</p>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
  return renderShell({ title: 'Amendment Signed & Recorded', eyebrow: 'Confirmation', appId, statusClass: 'st-green', body });
}

export function renewalNudgeHtml(firstName: string, propertyAddress: string, leaseEndDate: string, daysRemaining: number, appId: string): string {
  const portal = escapeHtml(getDirectTenantPortalUrl(appId));
  const body = `
    <p class="greeting">Hello ${escapeHtml(firstName)},</p>
    <p class="intro-text">Your lease for <strong>${escapeHtml(propertyAddress)}</strong> is scheduled to end on <strong>${escapeHtml(leaseEndDate)}</strong> (${daysRemaining} days remaining). Please reach out or check your portal to discuss renewal options or provide required notice.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">View Lease Options</a></div>
    ${renderClosing('en', 'Resident Services')}`;
  return renderShell({ title: 'Upcoming Lease Renewal Notice', eyebrow: 'Lease Lifecycle', appId, statusClass: 'st-blue', body });
}

export function rentIncreaseNoticeHtml(tenantName: string, propertyAddress: string, currentRent: number, newRent: number, effectiveDate: string, noticeDaysRequired: number, isLargeIncrease: boolean, downloadUrl: string, portalUrl: string, appId: string): string {
  const body = `
    <p class="greeting">Dear ${escapeHtml(tenantName)},</p>
    <p class="intro-text">Please find your formal rent adjustment notice for <strong>${escapeHtml(propertyAddress)}</strong> (${noticeDaysRequired}-day notice${isLargeIncrease ? ' — statutory extended notice applied' : ''}).</p>
    <table class="info-table">
      <tr><td>Current Rent</td><td>${formatMoney(currentRent)}</td></tr>
      <tr><td>New Rent</td><td><strong>${formatMoney(newRent)}</strong></td></tr>
      <tr><td>Effective Date</td><td><strong>${escapeHtml(effectiveDate)}</strong></td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(downloadUrl || portalUrl)}">View Formal Notice</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
  return renderShell({ title: 'Formal Rent Adjustment Notice', eyebrow: 'Lease Notice', appId, statusClass: 'st-amber', body });
}

export function terminationNoticeHtml(tenantName: string, propertyAddress: string, noticeType: string, effectiveDate: string, noticeDaysRequired: number, noticeStatute: string | null, reasonText: string | null, downloadUrl: string, portalUrl: string, appId: string): string {
  const body = `
    <p class="greeting">Dear ${escapeHtml(tenantName)},</p>
    <p class="intro-text">Please review the formal <strong>${escapeHtml(noticeType)}</strong> notice for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Effective Date</td><td><strong>${escapeHtml(effectiveDate)}</strong></td></tr>
      <tr><td>Notice Period</td><td>${noticeDaysRequired} days</td></tr>
      ${noticeStatute ? `<tr><td>Reference</td><td>${escapeHtml(noticeStatute)}</td></tr>` : ''}
      ${reasonText ? `<tr><td>Details</td><td>${escapeHtml(reasonText)}</td></tr>` : ''}
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(downloadUrl || portalUrl)}">Download Notice PDF</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
  return renderShell({ title: 'Formal Lease Notice', eyebrow: 'Official Notice', appId, statusClass: 'st-red', body });
}

export function depositDisputeAdminHtml(tenantName: string, tenantEmail: string, propertyAddress: string, appId: string, accountingId: string, disputeText: string, isFirstDispute: boolean, stateCode: string | null, stateReturnDeadline: string | null): string {
  const body = `
    <p class="intro-text">${isFirstDispute ? 'A new' : 'An updated'} deposit accounting dispute was submitted for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Tenant</td><td>${escapeHtml(tenantName)} (${escapeHtml(tenantEmail)})</td></tr>
      <tr><td>Accounting ID</td><td style="font-family:monospace;">${escapeHtml(accountingId)}</td></tr>
      <tr><td>State / Return Deadline</td><td>${escapeHtml(stateCode || '—')} / ${escapeHtml(stateReturnDeadline || '—')}</td></tr>
      <tr><td>Statement</td><td>${escapeHtml(disputeText)}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/deposit-accounting.html">Review Deposit Accounting</a></div>`;
  return renderShell({ title: 'Deposit Accounting Dispute', eyebrow: 'Internal Alert', appId, statusClass: 'st-red', body });
}

export function landlordNewApplicationHtml(landlordName: string, applicantFirstName: string, applicantLastName: string, _applicantEmail: string, propertyAddress: string, appId: string, adminUrl: string): string {
  const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">A new rental application has been received for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(applicantFirstName)} ${escapeHtml(applicantLastName)}</strong></td></tr>
      <tr><td>Property</td><td>${escapeHtml(propertyAddress)}</td></tr>
      <tr><td>Reference</td><td style="font-family:monospace;">${escapeHtml(appId)}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">View in Portal</a></div>`;
  return renderShell({ title: 'New Application Received', eyebrow: 'Landlord Notification', appId, statusClass: 'st-navy', body });
}

export function landlordAppStatusHtml(landlordName: string, applicantName: string, propertyAddress: string, status: 'approved' | 'denied' | 'waitlisted', appId: string, adminUrl: string): string {
  const label = status === 'approved' ? 'Approved' : status === 'denied' ? 'Not Approved' : 'Waitlisted';
  const cls = status === 'approved' ? 'st-green' : status === 'denied' ? 'st-red' : 'st-amber';
  const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">Application status for <strong>${escapeHtml(applicantName)}</strong> at <strong>${escapeHtml(propertyAddress)}</strong> has been updated to <strong>${label}</strong>.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">Open Portal</a></div>`;
  return renderShell({ title: `Application ${label}`, eyebrow: 'Landlord Notification', appId, statusClass: cls, body });
}

export function landlordTenantSignedHtml(landlordName: string, tenantName: string, propertyAddress: string, appId: string, adminUrl: string): string {
  const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text"><strong>${escapeHtml(tenantName)}</strong> has signed the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong>. Final countersignature is pending.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">Review Lease</a></div>`;
  return renderShell({ title: 'Tenant Signed Lease', eyebrow: 'Landlord Notification', appId, statusClass: 'st-blue', body });
}

export function landlordLeaseExecutedHtml(landlordName: string, tenantName: string, propertyAddress: string, leaseStart: string | undefined, appId: string, adminUrl: string): string {
  const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">The Lease Agreement for <strong>${escapeHtml(tenantName)}</strong> at <strong>${escapeHtml(propertyAddress)}</strong>${leaseStart ? ` (starting <strong>${escapeHtml(leaseStart)}</strong>)` : ''} is now <strong>fully executed</strong>.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">View Executed Lease</a></div>`;
  return renderShell({ title: 'Lease Fully Executed', eyebrow: 'Landlord Notification', appId, statusClass: 'st-green', body });
}

export function newMessageTenantHtml(opts: { appId: string; firstName: string; message: string; portalUrl: string; senderName?: string; language?: string; }): TemplateOutput {
  const loc = normalizeLocale(opts.language);
  const es = loc === 'es';
  const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Tiene un nuevo mensaje de <strong>${escapeHtml(opts.senderName || 'Choice Properties')}</strong>:` : `You have a new message from <strong>${escapeHtml(opts.senderName || 'Choice Properties')}</strong>:`}</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.portalUrl)}">${es ? 'Responder en Mi Portal' : 'Reply in Portal'}</a></div>`;
  return {
    subject: es ? `Nuevo Mensaje — Choice Properties (Ref: ${opts.appId})` : `New Message — Choice Properties (Ref: ${opts.appId})`,
    html: renderShell({ title: es ? 'Nuevo Mensaje' : 'New Message Received', eyebrow: es ? 'Centro de Mensajes' : 'Message Center', appId: opts.appId, statusClass: 'st-blue', body, locale: loc }),
  };
}

export function newMessageLandlordHtml(opts: { landlordName: string; tenantName: string; tenantEmail?: string; message: string; propertyLabel: string; appId?: string; dashboardUrl: string; }): TemplateOutput {
  const body = `
    <p class="greeting">Hi ${escapeHtml(opts.landlordName || 'there')},</p>
    <p class="intro-text">You received a new message from <strong>${escapeHtml(opts.tenantName)}</strong>${opts.tenantEmail ? ` (${escapeHtml(opts.tenantEmail)})` : ''} regarding <strong>${escapeHtml(opts.propertyLabel)}</strong>:</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.dashboardUrl)}">View in Landlord Portal</a></div>`;
  return {
    subject: `[Choice Properties] New Message from ${opts.tenantName || 'Tenant'} — ${opts.propertyLabel || 'your property'}`,
    html: renderShell({ title: 'New Property Message', eyebrow: 'Landlord Notification', appId: opts.appId, statusClass: 'st-blue', body }),
  };
}

export function inquiryReplyHtml(opts: { name: string; message: string; propertyLabel: string; language?: string; }): TemplateOutput {
  const loc = normalizeLocale(opts.language);
  const es = loc === 'es';
  const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.name)},` : `Hello ${escapeHtml(opts.name)},`}</p>
    <p class="intro-text">${es
      ? `Hemos recibido su consulta respecto a <strong>${escapeHtml(opts.propertyLabel)}</strong>. Nuestro equipo respondera a la brevedad.`
      : `Thank you for contacting Choice Properties regarding <strong>${escapeHtml(opts.propertyLabel)}</strong>. We have logged your inquiry and will follow up promptly.`}</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Ver Propiedades' : 'Browse Listings'}</a></div>
    ${renderClosing(loc)}`;
  return {
    subject: es ? `Consulta Recibida — ${opts.propertyLabel} | Choice Properties` : `Inquiry Received — ${opts.propertyLabel} | Choice Properties`,
    html: renderShell({ title: es ? 'Consulta Recibida' : 'Inquiry Received', eyebrow: es ? 'Confirmación de Contacto' : 'Contact Confirmation', statusClass: 'st-navy', body, locale: loc }),
  };
}

export function appIdRecoveryHtml(opts: { appId: string; portalUrl: string; language?: string; }): TemplateOutput {
  const loc = normalizeLocale(opts.language);
  const es = loc === 'es';
  const body = `
    <p class="intro-text">${es
      ? 'Aquí tiene su número de referencia de solicitud para acceder a su portal seguro:'
      : 'Here is your requested Choice Properties Application ID to access your secure portal:'}</p>
    <div class="callout green"><h4 style="font-family:monospace;font-size:18px;text-align:center;">${escapeHtml(opts.appId)}</h4></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.portalUrl)}">${es ? 'Abrir Mi Portal' : 'Open My Portal'}</a></div>`;
  return {
    subject: es ? `Su ID de solicitud — ${opts.appId}` : `Your application ID — ${opts.appId}`,
    html: renderShell({ title: es ? 'Recuperación de ID de Solicitud' : 'Application ID Recovery', eyebrow: es ? 'Acceso al Portal' : 'Portal Access', appId: opts.appId, statusClass: 'st-navy', body, locale: loc }),
  };
}
