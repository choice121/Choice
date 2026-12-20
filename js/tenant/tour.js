(function () {
  'use strict';

  const STAGE_STYLES = {
    prospect: { bg: '#f0f7fb', color: '#1a5276', border: '#bfd8e8' },
    applied_fee_pending: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
    under_review: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
    approved_holding_pending: { bg: '#f0fdfa', color: '#0f766e', border: '#99f6e4' },
    approved_holding_verified: { bg: '#ecfdf5', color: '#065f46', border: '#6ee7b7' },
    lease_move_in: { bg: '#eef2ff', color: '#3730a3', border: '#c7d2fe' },
  };

  const I18N = {
    en: {
      hdrSub: 'Private Tour Scheduling',
      toggleBtn: 'ES · Español',
      footer: 'Choice Properties · Private Invitation Link · Never share this link publicly.',
      loadingTitle: 'Loading your private tour invitation…',
      loadingSub: 'Please wait a moment while we retrieve your details.',
      invalidTitle: 'Invalid or Missing Link',
      invalidSub: 'This private tour invitation link could not be verified. Please contact your Choice Properties coordinator for a fresh link.',
      expiredTitle: 'This Tour Link Has Expired',
      expiredSub: 'For your privacy, private tour invitation links expire automatically. Reply to your email or text your coordinator to request new available times.',
      cancelledTitle: 'Tour Cancelled',
      cancelledSub: 'This tour invitation has been cancelled. Contact your coordinator anytime if you would like to schedule a new time.',
      stages: {
        prospect: { badge: 'Private Property Preview', title: 'Select Your Private Tour Time', intro: 'You are invited to walk through this home privately with Choice Properties. Choose one of the offered time slots below.' },
        applied_fee_pending: { badge: 'Applicant Tour · Fee Pending', title: 'Schedule Your Property Walkthrough', intro: 'Thank you for applying. Please pick your preferred time below. Note: your $50 application fee remains pending and touring does not hold the property.' },
        under_review: { badge: 'Applicant Tour · Under Review', title: 'Schedule Your Property Tour', intro: 'While our team reviews your application, you are welcome to select a private walkthrough time below. Touring does not yet reserve the home.' },
        approved_holding_pending: { badge: 'Approved Applicant Tour', title: 'Schedule Your Approved Walkthrough', intro: 'Congratulations — your application is approved! Select a private tour time below. The property remains open until a reservation payment is verified.' },
        approved_holding_verified: { badge: '★ Exclusive Hold — Reserved For You', title: 'Your Reserved-Home VIP Walkthrough', intro: 'Your reservation payment is verified and this home is held exclusively for your household. Confirm your preferred walkthrough time and attendees below.' },
        lease_move_in: { badge: 'Move-In & Orientation', title: 'Schedule Your Move-In Walkthrough', intro: 'We look forward to welcoming you home! Pick a walkthrough and orientation time below.' },
      },
      vipTitle: '★ Exclusive Hold & Move-In Credit Summary',
      vipReceipt: 'Official Receipt',
      vipAmount: 'Reservation Paid',
      vipCredit: '100% Move-In Credit',
      vipBalance: 'Est. Remaining Balance',
      vipHoldUntil: 'Held Exclusively Until',
      tl1: '1. Payment Verified',
      tl2: '2. Tour Scheduled',
      tl3: '3. Walkthrough',
      tl4: '4. Lease Ready',
      lblProperty: 'Property',
      lblGuest: 'Primary Guest',
      lblDuration: 'Duration',
      lblCoord: 'Coordinator',
      lblExpires: 'Link Expires',
      minutes: 'minutes',
      instructionsTitle: 'Arrival & Meeting Instructions',
      slotSectionTitle: '1. Choose an Available Time Window',
      slotSectionSub: 'Select one of the approved time slots prepared by your coordinator.',
      attSectionTitle: '2. Confirm Adult Attendees',
      attSectionSub: 'Check everyone attending the walkthrough. Add any additional adult guests below.',
      addNamePh: 'Full name',
      addRelPh: 'Relationship (e.g. Spouse)',
      addBtn: '+ Add Guest',
      noteSectionTitle: '3. Optional Note for Coordinator',
      notePh: 'Questions, accessibility requests, or arrival notes…',
      idCallout: 'Valid Government-issued photo ID is required at check-in for every adult attendee.',
      ackTitle: 'Photo ID Policy Acknowledgement',
      ackDesc: 'I confirm that all adult attendees listed above will bring a valid Government-issued photo ID to the tour.',
      submitAdmin: 'Request Selected Tour Time',
      submitAuto: 'Confirm My Tour Time',
      submitting: 'Submitting…',
      errSlot: 'Please select a time slot first.',
      errAck: 'Please acknowledge the photo ID requirement before submitting.',
      errGeneric: 'Could not submit your request. Please try again.',
      pendingTitle: 'Tour Time Request Received!',
      pendingSub: 'Your preferred time has been sent to our team. We will send your official confirmation pass and calendar invite once approved.',
      confirmedTitle: 'Your Private Tour Is Confirmed!',
      confirmedSub: 'Please save this tour pass and bring a valid Government-issued photo ID for every adult attendee.',
      completedTitle: 'Tour Completed — Thank You!',
      completedSub: 'Thank you for touring with Choice Properties. Reach out to your coordinator anytime for next steps.',
      rescheduledTitle: 'Your Tour Has Been Rescheduled',
      rescheduledSub: 'Please review your updated appointment time below and update your calendar.',
      lblWhen: 'Date & Time',
      lblCode: 'Tour Pass Code',
      lblAttendees: 'Confirmed Attendees',
      btnIcs: 'Download Calendar (.ics)',
      btnGcal: 'Add to Google Calendar',
      relPrimary: 'Primary Applicant / Guest',
    },
    es: {
      hdrSub: 'Programación de Recorrido Privado',
      toggleBtn: 'EN · English',
      footer: 'Choice Properties · Enlace Privado · No comparta este enlace públicamente.',
      loadingTitle: 'Cargando su invitación de recorrido…',
      loadingSub: 'Espere un momento mientras obtenemos sus detalles.',
      invalidTitle: 'Enlace Inválido o Faltante',
      invalidSub: 'No se pudo verificar este enlace privado. Comuníquese con su coordinador de Choice Properties para solicitar un nuevo enlace.',
      expiredTitle: 'Este Enlace Ha Expirado',
      expiredSub: 'Por seguridad, los enlaces privados expiran automáticamente. Responda a su correo o escriba a su coordinador para recibir nuevos horarios.',
      cancelledTitle: 'Recorrido Cancelado',
      cancelledSub: 'Esta invitación ha sido cancelada. Comuníquese con su coordinador si desea reprogramar.',
      stages: {
        prospect: { badge: 'Vista Privada de Propiedad', title: 'Seleccione su Horario Privado', intro: 'Le invitamos a recorrer esta vivienda en privado con Choice Properties. Elija uno de los horarios disponibles a continuación.' },
        applied_fee_pending: { badge: 'Recorrido · Tarifa Pendiente', title: 'Programe su Recorrido', intro: 'Gracias por enviar su solicitud. Elija su horario preferido. Nota: su tarifa de solicitud de $50 sigue pendiente y el recorrido no reserva la vivienda.' },
        under_review: { badge: 'Recorrido · En Revisión', title: 'Programe su Recorrido Privado', intro: 'Mientras revisamos su solicitud, puede elegir un horario para visitar la propiedad. El recorrido no reserva aún la vivienda.' },
        approved_holding_pending: { badge: 'Recorrido · Solicitante Aprobado', title: 'Programe su Recorrido de Aprobado', intro: '¡Felicidades, su solicitud está aprobada! Elija un horario abajo. La propiedad sigue disponible hasta que se verifique un pago de reserva.' },
        approved_holding_verified: { badge: '★ Reserva Exclusiva — Apartada Para Usted', title: 'Su Recorrido VIP de Vivienda Reservada', intro: 'Su pago de reserva está verificado y esta propiedad está apartada exclusivamente para usted. Confirme su horario y asistentes abajo.' },
        lease_move_in: { badge: 'Mudanza y Orientación', title: 'Programe su Recorrido de Mudanza', intro: '¡Nos alegra darle la bienvenida! Elija un horario de recorrido y orientación abajo.' },
      },
      vipTitle: '★ Resumen de Reserva Exclusiva y Crédito',
      vipReceipt: 'Recibo Oficial',
      vipAmount: 'Reserva Pagada',
      vipCredit: 'Crédito 100% Mudanza',
      vipBalance: 'Saldo Restante Est.',
      vipHoldUntil: 'Reservada Hasta',
      tl1: '1. Pago Verificado',
      tl2: '2. Recorrido',
      tl3: '3. Visita',
      tl4: '4. Contrato Listo',
      lblProperty: 'Propiedad',
      lblGuest: 'Invitado Principal',
      lblDuration: 'Duración',
      lblCoord: 'Coordinador',
      lblExpires: 'El Enlace Expira',
      minutes: 'minutos',
      instructionsTitle: 'Instrucciones de Llegada',
      slotSectionTitle: '1. Elija un Horario Disponible',
      slotSectionSub: 'Seleccione uno de los horarios aprobados por su coordinador.',
      attSectionTitle: '2. Confirme los Asistentes Adultos',
      attSectionSub: 'Marque a quienes asistirán. Puede agregar invitados adultos adicionales abajo.',
      addNamePh: 'Nombre completo',
      addRelPh: 'Relación (ej. Cónyuge)',
      addBtn: '+ Agregar',
      noteSectionTitle: '3. Nota Opcional para el Coordinador',
      notePh: 'Preguntas o notas de llegada…',
      idCallout: 'Se requiere una identificación oficial con fotografía vigente al registrarse para cada asistente adulto.',
      ackTitle: 'Confirmación de Política de Identificación',
      ackDesc: 'Confirmo que todos los asistentes adultos llevarán una identificación oficial con fotografía vigente.',
      submitAdmin: 'Solicitar Horario Seleccionado',
      submitAuto: 'Confirmar Mi Recorrido',
      submitting: 'Enviando…',
      errSlot: 'Por favor seleccione un horario primero.',
      errAck: 'Por favor confirme el requisito de identificación oficial.',
      errGeneric: 'No pudimos enviar su solicitud. Intente nuevamente.',
      pendingTitle: '¡Solicitud de Horario Recibida!',
      pendingSub: 'Hemos recibido su horario preferido. Le enviaremos su pase oficial y archivo de calendario una vez confirmado.',
      confirmedTitle: '¡Su Recorrido Está Confirmado!',
      confirmedSub: 'Guarde este pase y traiga una identificación oficial con fotografía vigente para cada asistente adulto.',
      completedTitle: 'Recorrido Completado — ¡Gracias!',
      completedSub: 'Gracias por visitar Choice Properties. Escriba a su coordinador para los siguientes pasos.',
      rescheduledTitle: 'Su Recorrido Fue Reprogramado',
      rescheduledSub: 'Revise el nuevo horario actualizado abajo y actualice su calendario.',
      lblWhen: 'Fecha y Hora',
      lblCode: 'Código de Pase',
      lblAttendees: 'Asistentes Confirmados',
      btnIcs: 'Descargar Calendario (.ics)',
      btnGcal: 'Agregar a Google Calendar',
      relPrimary: 'Solicitante / Invitado Principal',
    },
  };

  let _state = {
    lang: 'en',
    token: '',
    tour: null,
    vipSummary: null,
    icsUrl: null,
    canSubmit: false,
    expired: false,
    cancelled: false,
    selectedSlotId: '',
    attendees: [],
    guestNotes: '',
    ackChecked: false,
    submitting: false,
  };

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHref(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
    } catch { /* ignore */ }
    return '';
  }

  function fmtMoney(n) {
    const val = Number(n);
    if (!Number.isFinite(val)) return '—';
    return '$' + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtDateTime(iso, tz, lang) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat(lang === 'es' ? 'es-US' : 'en-US', {
        weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZone: tz || 'America/Chicago', timeZoneName: 'short',
      }).format(d);
    } catch {
      return d.toLocaleString(lang === 'es' ? 'es-US' : 'en-US');
    }
  }

  function buildGcalUrl(tour, lang) {
    if (!tour || !tour.scheduled_at) return '';
    const start = new Date(tour.scheduled_at);
    if (Number.isNaN(start.getTime())) return '';
    const end = new Date(start.getTime() + (Number(tour.duration_minutes) || 30) * 60000);
    const pad = (n) => String(n).padStart(2, '0');
    const utc = (d) => d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
    const p = new URLSearchParams({
      action: 'TEMPLATE',
      text: (lang === 'es' ? 'Recorrido Choice Properties — ' : 'Choice Properties Tour — ') + (tour.property_address || ''),
      dates: `${utc(start)}/${utc(end)}`,
      location: tour.property_address || '',
      details: `${tour.tour_code || ''}\n${tour.meeting_instructions || ''}`.trim(),
    });
    return `https://calendar.google.com/calendar/render?${p.toString()}`;
  }

  function getFnBase() {
    const cfg = window.CONFIG || {};
    const sbUrl = (cfg.SUPABASE_URL || '').replace(/\/$/, '');
    return sbUrl ? `${sbUrl}/functions/v1/tour-respond` : '';
  }

  function applyStaticChrome() {
    const t = I18N[_state.lang] || I18N.en;
    document.documentElement.lang = _state.lang;
    const sub = document.getElementById('hdr-sub');
    if (sub) sub.textContent = t.hdrSub;
    const toggle = document.getElementById('btn-lang-toggle');
    if (toggle) toggle.textContent = t.toggleBtn;
    const ft = document.getElementById('footer-line');
    if (ft) ft.textContent = t.footer;
  }

  function renderVipBlock(t) {
    const tour = _state.tour;
    if (!tour || tour.stage !== 'approved_holding_verified') return '';
    const v = _state.vipSummary || {};
    const status = tour.status;
    const s2Class = status === 'confirmed' || status === 'rescheduled' || status === 'completed' ? 'done' : 'active';
    const s3Class = status === 'completed' ? 'done' : '';

    return `
      <div class="vip-box">
        <div class="vip-title">${esc(t.vipTitle)}</div>
        <div class="vip-grid">
          ${v.receipt_number ? `<div class="vip-item"><span class="vip-k">${esc(t.vipReceipt)}</span><span class="vip-v" style="font-family:monospace">${esc(v.receipt_number)}</span></div>` : ''}
          ${v.reservation_amount != null ? `<div class="vip-item"><span class="vip-k">${esc(t.vipAmount)}</span><span class="vip-v">${fmtMoney(v.reservation_amount)}</span></div>` : ''}
          ${v.credit_amount != null ? `<div class="vip-item"><span class="vip-k">${esc(t.vipCredit)}</span><span class="vip-v">-${fmtMoney(v.credit_amount)}</span></div>` : ''}
          ${v.remaining_balance != null ? `<div class="vip-item"><span class="vip-k">${esc(t.vipBalance)}</span><span class="vip-v">${fmtMoney(v.remaining_balance)}</span></div>` : ''}
          ${v.hold_expires_at ? `<div class="vip-item"><span class="vip-k">${esc(t.vipHoldUntil)}</span><span class="vip-v">${esc(fmtDateTime(v.hold_expires_at, tour.timezone, _state.lang))}</span></div>` : ''}
        </div>
        <div class="timeline">
          <div class="tl-step done">${esc(t.tl1)}</div>
          <div class="tl-step ${s2Class}">${esc(t.tl2)}</div>
          <div class="tl-step ${s3Class}">${esc(t.tl3)}</div>
          <div class="tl-step">${esc(t.tl4)}</div>
        </div>
      </div>`;
  }

  function renderState(title, sub, extraHtml, color) {
    const root = document.getElementById('tour-root');
    if (!root) return;
    root.innerHTML = `
      <div class="state-box">
        <h3 style="${color ? `color:${color}` : ''}">${esc(title)}</h3>
        <p>${esc(sub)}</p>
        ${extraHtml || ''}
      </div>`;
  }

  function renderStatusPass() {
    const root = document.getElementById('tour-root');
    const tour = _state.tour;
    const t = I18N[_state.lang] || I18N.en;
    const st = STAGE_STYLES[tour.stage] || STAGE_STYLES.prospect;
    const stageCopy = t.stages[tour.stage] || t.stages.prospect;

    let heading = t.confirmedTitle;
    let sub = t.confirmedSub;
    let topColor = '#065f46';
    if (tour.status === 'pending_confirmation') {
      heading = t.pendingTitle;
      sub = t.pendingSub;
      topColor = '#b45309';
    } else if (tour.status === 'rescheduled') {
      heading = t.rescheduledTitle;
      sub = t.rescheduledSub;
      topColor = '#1d4ed8';
    } else if (tour.status === 'completed') {
      heading = t.completedTitle;
      sub = t.completedSub;
      topColor = '#065f46';
    }

    const attendees = Array.isArray(tour.attendees) ? tour.attendees.filter((a) => a && a.name) : [];
    const icsHref = safeHref(_state.icsUrl);
    const gcalHref = safeHref(buildGcalUrl(tour, _state.lang));

    root.innerHTML = `
      <div class="card-header" style="border-top:4px solid ${st.color}">
        <span class="stage-badge" style="background:${st.bg};color:${st.color};border-color:${st.border}">${esc(stageCopy.badge)}</span>
        <h1 class="card-title" style="color:${topColor}">${esc(heading)}</h1>
        <p class="card-sub">${esc(sub)}</p>
        <div class="ref-line">${esc(t.lblCode)}: ${esc(tour.tour_code)}${tour.app_id ? ` · ${esc(tour.app_id)}` : ''}</div>
      </div>
      <div class="card-body">
        ${renderVipBlock(t)}
        <div class="info-grid">
          <div><div class="info-k">${esc(t.lblProperty)}</div><div class="info-v">${esc(tour.property_address)}</div></div>
          <div><div class="info-k">${esc(t.lblWhen)}</div><div class="info-v">${esc(fmtDateTime(tour.scheduled_at, tour.timezone, _state.lang))}</div></div>
          <div><div class="info-k">${esc(t.lblDuration)}</div><div class="info-v">${Number(tour.duration_minutes) || 30} ${esc(t.minutes)}</div></div>
          ${tour.coordinator_name || tour.coordinator_phone ? `<div><div class="info-k">${esc(t.lblCoord)}</div><div class="info-v">${esc([tour.coordinator_name, tour.coordinator_phone].filter(Boolean).join(' · '))}</div></div>` : ''}
          ${attendees.length ? `<div style="grid-column:1/-1"><div class="info-k">${esc(t.lblAttendees)}</div><div class="info-v">${attendees.map((a) => esc(a.name) + (a.relationship ? ` <span style="color:#64748b;font-weight:500">(${esc(a.relationship)})</span>` : '')).join(', ')}</div></div>` : ''}
        </div>
        ${tour.meeting_instructions ? `<div class="callout-info"><strong>${esc(t.instructionsTitle)}:</strong><br>${esc(tour.meeting_instructions)}</div>` : ''}
        <div class="callout-amber">&#128179; ${esc(t.idCallout)}</div>
        ${tour.scheduled_at && tour.status !== 'pending_confirmation' ? `
          <div class="btn-row">
            ${icsHref ? `<a href="${esc(icsHref)}" class="btn-cal btn-cal-primary" style="background:${st.color}">${esc(t.btnIcs)}</a>` : ''}
            ${gcalHref ? `<a href="${esc(gcalHref)}" target="_blank" rel="noopener noreferrer" class="btn-cal btn-cal-sec">${esc(t.btnGcal)}</a>` : ''}
          </div>` : ''}
      </div>`;
  }

  function renderForm() {
    const root = document.getElementById('tour-root');
    const tour = _state.tour;
    const t = I18N[_state.lang] || I18N.en;
    const st = STAGE_STYLES[tour.stage] || STAGE_STYLES.prospect;
    const stageCopy = t.stages[tour.stage] || t.stages.prospect;
    const slots = Array.isArray(tour.proposed_slots) ? tour.proposed_slots : [];

    const slotsHtml = slots.map((s) => {
      const checked = _state.selectedSlotId === s.id;
      return `
        <label class="slot-option ${checked ? 'selected' : ''}" data-slot-label="${esc(s.id)}">
          <input type="radio" name="tour_slot" value="${esc(s.id)}" ${checked ? 'checked' : ''}>
          <div>
            <div class="slot-main">${esc(s.label || fmtDateTime(s.start_at, tour.timezone, _state.lang))}</div>
            ${s.label ? `<div class="slot-sub">${esc(fmtDateTime(s.start_at, tour.timezone, _state.lang))}</div>` : ''}
          </div>
        </label>`;
    }).join('');

    const attendeesHtml = _state.attendees.map((a, idx) => `
      <div class="attendee-row">
        <input type="checkbox" data-att-idx="${idx}" ${a.checked ? 'checked' : ''}>
        <div class="attendee-meta">
          <div class="attendee-name">${esc(a.name)}</div>
          <div class="attendee-rel">${esc(a.relationship || t.relPrimary)}</div>
        </div>
        ${idx > 0 && !a.prefilled ? `<button type="button" class="btn-rm" data-att-rm="${idx}" aria-label="Remove">&times;</button>` : ''}
      </div>`).join('');

    const submitLabel = tour.confirmation_mode === 'auto_confirm' ? t.submitAuto : t.submitAdmin;

    root.innerHTML = `
      <div class="card-header" style="border-top:4px solid ${st.color}">
        <span class="stage-badge" style="background:${st.bg};color:${st.color};border-color:${st.border}">${esc(stageCopy.badge)}</span>
        <h1 class="card-title">${esc(stageCopy.title)}</h1>
        <p class="card-sub">${esc(stageCopy.intro)}</p>
        <div class="ref-line">${esc(t.lblCode)}: ${esc(tour.tour_code)}${tour.app_id ? ` · ${esc(tour.app_id)}` : ''}</div>
      </div>
      <div class="card-body">
        ${renderVipBlock(t)}
        <div class="info-grid">
          <div><div class="info-k">${esc(t.lblProperty)}</div><div class="info-v">${esc(tour.property_address)}</div></div>
          <div><div class="info-k">${esc(t.lblGuest)}</div><div class="info-v">${esc(tour.guest_name)}</div></div>
          <div><div class="info-k">${esc(t.lblDuration)}</div><div class="info-v">${Number(tour.duration_minutes) || 30} ${esc(t.minutes)}</div></div>
          ${tour.coordinator_name || tour.coordinator_phone ? `<div><div class="info-k">${esc(t.lblCoord)}</div><div class="info-v">${esc([tour.coordinator_name, tour.coordinator_phone].filter(Boolean).join(' · '))}</div></div>` : ''}
          ${tour.invite_expires_at ? `<div><div class="info-k">${esc(t.lblExpires)}</div><div class="info-v">${esc(fmtDateTime(tour.invite_expires_at, tour.timezone, _state.lang))}</div></div>` : ''}
        </div>
        ${tour.meeting_instructions ? `<div class="callout-info"><strong>${esc(t.instructionsTitle)}:</strong><br>${esc(tour.meeting_instructions)}</div>` : ''}

        <div class="section">
          <h2 class="section-title">${esc(t.slotSectionTitle)}</h2>
          <p class="section-sub">${esc(t.slotSectionSub)}</p>
          <div class="slot-list">${slotsHtml}</div>
        </div>

        <div class="section">
          <h2 class="section-title">${esc(t.attSectionTitle)}</h2>
          <p class="section-sub">${esc(t.attSectionSub)}</p>
          <div id="att-list">${attendeesHtml}</div>
          <div class="add-row">
            <input type="text" class="inp" id="add-att-name" placeholder="${esc(t.addNamePh)}" maxlength="120">
            <input type="text" class="inp" id="add-att-rel" placeholder="${esc(t.addRelPh)}" maxlength="60">
            <button type="button" class="btn-ghost" id="btn-add-att">${esc(t.addBtn)}</button>
          </div>
        </div>

        <div class="section">
          <h2 class="section-title">${esc(t.noteSectionTitle)}</h2>
          <textarea class="txt" id="guest-notes" rows="3" maxlength="800" placeholder="${esc(t.notePh)}">${esc(_state.guestNotes)}</textarea>
        </div>

        <div class="callout-amber">&#128179; ${esc(t.idCallout)}</div>

        <label class="ack-card ${_state.ackChecked ? 'checked' : ''}" id="ack-card">
          <input type="checkbox" id="ack-id-policy" ${_state.ackChecked ? 'checked' : ''}>
          <div>
            <div style="font-size:.86rem;font-weight:700;color:#0f172a;margin-bottom:2px">${esc(t.ackTitle)}</div>
            <div style="font-size:.78rem;color:#475569;line-height:1.45">${esc(t.ackDesc)}</div>
          </div>
        </label>

        <button type="button" class="btn-submit" id="btn-submit-tour" style="background:${st.color}" ${_state.submitting ? 'disabled' : ''}>
          ${esc(_state.submitting ? t.submitting : submitLabel)}
        </button>
        <div class="err-banner" id="err-banner"></div>
      </div>`;

    root.querySelectorAll('input[name="tour_slot"]').forEach((r) => {
      r.addEventListener('change', () => {
        _state.selectedSlotId = r.value;
        root.querySelectorAll('.slot-option').forEach((lbl) => {
          lbl.classList.toggle('selected', lbl.dataset.slotLabel === r.value);
        });
      });
    });

    root.querySelectorAll('input[data-att-idx]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.attIdx);
        if (_state.attendees[idx]) _state.attendees[idx].checked = cb.checked;
      });
    });

    root.querySelectorAll('button[data-att-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.attRm);
        _state.attendees.splice(idx, 1);
        renderForm();
      });
    });

    document.getElementById('btn-add-att')?.addEventListener('click', () => {
      const nameInp = document.getElementById('add-att-name');
      const relInp = document.getElementById('add-att-rel');
      const name = (nameInp?.value || '').trim();
      if (!name) return;
      _state.attendees.push({ name, relationship: (relInp?.value || '').trim() || 'Guest', checked: true, prefilled: false });
      renderForm();
    });

    document.getElementById('guest-notes')?.addEventListener('input', (e) => {
      _state.guestNotes = e.target.value;
    });

    document.getElementById('ack-id-policy')?.addEventListener('change', (e) => {
      _state.ackChecked = e.target.checked;
      document.getElementById('ack-card')?.classList.toggle('checked', _state.ackChecked);
    });

    document.getElementById('btn-submit-tour')?.addEventListener('click', submitSelection);
  }

  function render() {
    applyStaticChrome();
    const t = I18N[_state.lang] || I18N.en;
    if (!_state.tour) return renderState(t.invalidTitle, t.invalidSub, '', '#b91c1c');
    if (_state.expired || _state.tour.status === 'expired') return renderState(t.expiredTitle, t.expiredSub, '', '#b45309');
    if (_state.cancelled || _state.tour.status === 'cancelled') return renderState(t.cancelledTitle, t.cancelledSub, '', '#b91c1c');
    if (_state.canSubmit && _state.tour.status === 'invite_sent') return renderForm();
    renderStatusPass();
  }

  async function submitSelection() {
    const t = I18N[_state.lang] || I18N.en;
    const errEl = document.getElementById('err-banner');
    const showErr = (msg) => {
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.style.display = 'block';
    };
    if (errEl) errEl.style.display = 'none';

    if (!_state.selectedSlotId) return showErr(t.errSlot);
    if (!_state.ackChecked) return showErr(t.errAck);

    const attendeesPayload = _state.attendees
      .filter((a) => a.checked && a.name)
      .map((a) => ({
        name: a.name,
        relationship: a.relationship || undefined,
        email: a.email || undefined,
        phone: a.phone || undefined,
        applicant_id: a.applicant_id || undefined,
        confirmed: true,
      }));

    _state.submitting = true;
    const btn = document.getElementById('btn-submit-tour');
    if (btn) { btn.disabled = true; btn.textContent = t.submitting; }

    try {
      const fnUrl = getFnBase();
      const res = await fetch(fnUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          token: _state.token,
          selected_slot_id: _state.selectedSlotId,
          attendees: attendeesPayload,
          id_policy_acknowledged: true,
          guest_notes: _state.guestNotes,
          language: _state.lang,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        _state.submitting = false;
        if (btn) { btn.disabled = false; btn.textContent = _state.tour.confirmation_mode === 'auto_confirm' ? t.submitAuto : t.submitAdmin; }
        return showErr(json.error || t.errGeneric);
      }
      _state.tour = json.tour;
      _state.vipSummary = json.vip_summary || _state.vipSummary;
      _state.icsUrl = json.ics_url || null;
      _state.canSubmit = false;
      _state.submitting = false;
      render();
    } catch {
      _state.submitting = false;
      if (btn) { btn.disabled = false; btn.textContent = _state.tour.confirmation_mode === 'auto_confirm' ? t.submitAuto : t.submitAdmin; }
      showErr(t.errGeneric);
    }
  }

  async function init() {
    document.getElementById('btn-lang-toggle')?.addEventListener('click', () => {
      _state.lang = _state.lang === 'en' ? 'es' : 'en';
      render();
    });

    const params = new URLSearchParams(window.location.search);
    const token = (params.get('token') || '').trim();
    const urlLang = (params.get('lang') || '').toLowerCase();
    if (urlLang.startsWith('es')) _state.lang = 'es';
    _state.token = token;

    const fnUrl = getFnBase();
    if (!token || !fnUrl) {
      applyStaticChrome();
      const t = I18N[_state.lang];
      return renderState(t.invalidTitle, t.invalidSub, '', '#b91c1c');
    }

    try {
      const res = await fetch(fnUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get', token }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !json.tour) {
        applyStaticChrome();
        const t = I18N[_state.lang];
        return renderState(t.invalidTitle, json.error || t.invalidSub, '', '#b91c1c');
      }

      _state.tour = json.tour;
      _state.vipSummary = json.vip_summary || null;
      _state.icsUrl = json.ics_url || null;
      _state.canSubmit = Boolean(json.can_submit);
      _state.expired = Boolean(json.expired);
      _state.cancelled = Boolean(json.cancelled);
      if (!urlLang && json.tour.language === 'es') _state.lang = 'es';

      const prefilledAtts = Array.isArray(json.tour.attendees) && json.tour.attendees.length
        ? json.tour.attendees.map((a, idx) => ({ ...a, checked: a.confirmed !== false || idx === 0, prefilled: true }))
        : [{ name: json.tour.guest_name || 'Guest', relationship: I18N[_state.lang].relPrimary, checked: true, prefilled: true }];
      _state.attendees = prefilledAtts;

      const slots = Array.isArray(json.tour.proposed_slots) ? json.tour.proposed_slots : [];
      if (slots.length === 1) _state.selectedSlotId = slots[0].id;

      render();
    } catch {
      applyStaticChrome();
      const t = I18N[_state.lang];
      renderState(t.invalidTitle, t.invalidSub, '', '#b91c1c');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
