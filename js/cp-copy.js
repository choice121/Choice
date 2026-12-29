/**
 * Choice Properties — Canonical UX Copy
 * --------------------------------------
 * Single source of truth for applicant-facing wording across the site.
 * Server-side mirror lives in supabase/functions/_shared/copy.ts and
 * GAS-EMAIL-RELAY.gs (COPY block at top of file).
 *
 * The platform follows this exact flow everywhere:
 *   Apply -> Payment -> Review -> Approval -> Reservation -> Lease -> Move-In
 *
 * Do not edit copy in individual pages — update here, mirror to the
 * server-side files, and reference these strings from the page.
 */
(function (root) {
  'use strict';

  var EN = {
    // ── Fee & payment ─────────────────────────────────────────────────────
    feeStatement:
      'A $50.00 application fee applies to each adult applicant, co-applicant, guarantor, or co-signer. Select your preferred payment methods on the application form and our leasing team will contact you shortly to arrange payment.',
    feeReinforcement: 'Applications advance to review once payment is confirmed.',

    // ── Review timing ─────────────────────────────────────────────────────
    reviewTime:
      'Applications are typically processed within 24 to 48 hours after payment is completed.',
    reviewBehavior:
      'Faster decisions are often made for applicants who complete all steps promptly, provide accurate information, and remain responsive.',
    reviewPriority:
      'Prompt responses help our team complete your review smoothly.',

    // ── Status framing (replaces "under review") ──────────────────────────
    statusActiveReview: 'In Active Review',
    statusActiveReviewDesc: 'Your application is being evaluated for selection.',
    submissionConfirm:
      'Your application is now being evaluated for qualification. Payment is the next step to activate review.',
    activelyProcessing: 'Your application is actively being processed.',
    activeQueue: 'Your application is currently in the active review queue.',

    // ── Competition / urgency (subtle) ────────────────────────────────────
    demandNotice:
      'Due to demand, multiple applications may be reviewed for the same property.',
    promptUrgency:
      'Completing steps promptly helps improve your chances of securing the property.',
    payQueueNotice:
      'Applications advance to active review once fee payment is confirmed.',
    delayWarning: 'Delayed responses may add time to your application review.',

    // ── Holding fee ───────────────────────────────────────────────────────
    holdingDefinition:
      'The holding fee temporarily reserves the property and removes it from active availability while your lease is being finalized.',
    holdingNoHoldRisk:
      'Without a holding fee, the property remains available to other approved applicants.',
    holdingUrgency:
      'Holding requests are time-sensitive and must be completed within the payment timeframe stated in your written offer.',
    holdingTrust:
      'This fee is fully credited toward your move-in costs and is not an additional charge.',

    // ── Approval (opportunity-window) ─────────────────────────────────────
    selectedHeadline: 'You have been selected based on your application.',
    selectionTimeSensitive: 'This selection is time-sensitive.',
    selectionNextStep: 'To secure this unit, complete the next steps promptly.',
    firstCompletion:
      'Units are offered based on completed approval steps among qualified applicants.',

    // ── Lease (finalization) ──────────────────────────────────────────────
    leaseFinalStage:
      'You are now entering the final stage of securing your approved unit.',
    leaseFirstCompleted:
      'Units are confirmed once all lease signing and reservation steps are completed.',
    leaseWindow:
      'Please complete your lease within 48 hours to maintain your reservation.',

    // ── Marketing claims (truthful framing) ───────────────────────────────
    coverageClaim:
      'Expanding nationwide with active listings in select markets.',
    processClaim: 'A clear, structured process with transparent steps.',

    // ── Identity ──────────────────────────────────────────────────────────
    supportEmail: '',
    supportPhone: '',
  };

  var ES = {
    feeStatement:
      'Se aplica un cargo de solicitud de $50.00 para cada solicitante adulto, co-solicitante, garante o co-firmante. Seleccione sus métodos de pago preferidos en la solicitud y nuestro equipo se comunicará con usted en breve para coordinar el pago.',
    feeReinforcement: 'Las solicitudes pasan a revisión una vez que se confirma el pago.',

    reviewTime:
      'Las solicitudes generalmente se procesan dentro de 24 a 48 horas después de completar el pago.',
    reviewBehavior:
      'Las decisiones más rápidas suelen tomarse para quienes completan todos los pasos con prontitud, brindan información precisa y responden a tiempo.',
    reviewPriority:
      'Responder con prontitud ayuda a nuestro equipo a completar su revisión sin demoras.',

    statusActiveReview: 'En Revisión Activa',
    statusActiveReviewDesc: 'Su solicitud está siendo evaluada para selección.',
    submissionConfirm:
      'Su solicitud ahora está siendo evaluada para calificación. El siguiente paso es el pago para activar la revisión.',
    activelyProcessing: 'Su solicitud está siendo procesada activamente.',
    activeQueue: 'Su solicitud está actualmente en la cola de revisión activa.',

    demandNotice:
      'Debido a la demanda, pueden revisarse varias solicitudes para la misma propiedad.',
    promptUrgency:
      'Completar los pasos con prontitud ayuda a mejorar sus posibilidades de asegurar la propiedad.',
    payQueueNotice:
      'Las solicitudes pasan a revisión activa una vez confirmado el pago de la tarifa.',
    delayWarning: 'Las respuestas demoradas pueden extender el tiempo de revisión de su solicitud.',

    holdingDefinition:
      'El cargo de reserva retiene temporalmente la propiedad y la retira de la disponibilidad activa mientras se finaliza su contrato.',
    holdingNoHoldRisk:
      'Sin un cargo de reserva, la propiedad permanece disponible para otros solicitantes aprobados.',
    holdingUrgency:
      'Las solicitudes de reserva son sensibles al tiempo y deben completarse dentro del plazo indicado por escrito en su oferta.',
    holdingTrust:
      'Este cargo se acredita en su totalidad a sus costos de entrada y no es un cargo adicional.',

    selectedHeadline: 'Ha sido seleccionado/a según su solicitud.',
    selectionTimeSensitive: 'Esta selección es sensible al tiempo.',
    selectionNextStep: 'Para asegurar esta unidad, complete los siguientes pasos con prontitud.',
    firstCompletion:
      'Las unidades se ofrecen según los pasos de aprobación completados entre los solicitantes calificados.',

    leaseFinalStage:
      'Ahora está entrando en la etapa final para asegurar su unidad aprobada.',
    leaseFirstCompleted:
      'Las unidades se confirman una vez completados todos los pasos de firma y reserva.',
    leaseWindow:
      'Por favor complete su contrato dentro de 48 horas para mantener su reserva.',

    coverageClaim:
      'En expansión nacional con propiedades activas en mercados seleccionados.',
    processClaim: 'Un proceso claro y estructurado con pasos transparentes.',

    supportEmail: '',
    supportPhone: '',
  };

  function get(key, lang) {
    var L = (lang === 'es') ? ES : EN;
    return (L[key] !== undefined) ? L[key] : (EN[key] || '');
  }

  root.CP_COPY = {
    en: EN,
    es: ES,
    get: get,
  };
})(typeof window !== 'undefined' ? window : this);
