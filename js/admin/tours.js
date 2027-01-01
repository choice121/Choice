(function () {
  'use strict';

  const STAGE_LABELS = {
    prospect: 'Prospective Guest',
    applied_fee_pending: 'Applied · Fee Pending',
    under_review: 'Under Review',
    approved_holding_pending: 'Approved · Hold Pending',
    approved_holding_verified: 'Reserved · Holding Verified',
    lease_move_in: 'Lease / Move-In',
  };

  const STATUS_META = {
    invite_sent: { label: 'Invite Sent', cls: 'info' },
    pending_confirmation: { label: 'Awaiting Confirmation', cls: 'warn' },
    confirmed: { label: 'Confirmed', cls: 'ok' },
    rescheduled: { label: 'Rescheduled', cls: 'info' },
    completed: { label: 'Completed', cls: 'ok' },
    cancelled: { label: 'Cancelled', cls: 'bad' },
    expired: { label: 'Expired', cls: 'bad' },
  };

  let _tours = [];
  let _createMode = 'invite';
  let _debounce = null;

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function S() {
    return window.CPShell || window.CP?.UI || {
      toast: (m) => console.log('[Tours]', m),
      requireAdmin: async () => true,
    };
  }

  function toast(msg, type) {
    if (window.CPShell?.toast) return window.CPShell.toast(msg, type || 'info', 4000);
    if (window.CP?.UI?.showToast) return window.CP.UI.showToast(msg, type || 'info');
    console.log('[Tours]', type, msg);
  }

  function fmtDt(iso, tz) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat('en-US', {
        weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
        hour: 'numeric', minute: '2-digit', timeZone: tz || 'America/Chicago', timeZoneName: 'short',
      }).format(d);
    } catch { return d.toLocaleString(); }
  }

  function defaultLocalDatetime(hoursAhead) {
    const d = new Date(Date.now() + hoursAhead * 3600000);
    d.setMinutes(0, 0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function addSlotInput(defaultVal) {
    const wrap = document.getElementById('slot-inputs');
    if (!wrap) return;
    if (wrap.children.length >= 6) return;
    const row = document.createElement('div');
    row.className = 'slot-row';
    row.innerHTML = `<input type="datetime-local" class="slot-dt" value="${esc(defaultVal || '')}"><button type="button" class="btn-act danger" data-rm-slot>Remove</button>`;
    row.querySelector('[data-rm-slot]').addEventListener('click', () => {
      if (wrap.children.length > 1) row.remove();
    });
    wrap.appendChild(row);
  }

  function setCreateMode(mode) {
    _createMode = mode === 'direct' ? 'direct' : 'invite';
    document.querySelectorAll('.mode-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === _createMode);
    });
    const isDirect = _createMode === 'direct';
    document.getElementById('direct-slot-wrap').style.display = isDirect ? 'flex' : 'none';
    document.getElementById('invite-slots-wrap').style.display = isDirect ? 'none' : 'flex';
    document.getElementById('invite-exp-wrap').style.display = isDirect ? 'none' : 'flex';
    document.getElementById('invite-confirm-wrap').style.display = isDirect ? 'none' : 'flex';
    document.getElementById('btn-submit-create').textContent = isDirect ? 'Schedule & Confirm Tour' : 'Create & Send Invite';
  }

  function openCreateModal(prefill) {
    const p = prefill || {};
    document.getElementById('create-result').innerHTML = '';
    document.getElementById('f-stage').value = p.stage || 'prospect';
    document.getElementById('f-lang').value = p.lang === 'es' ? 'es' : 'en';
    document.getElementById('f-name').value = p.name || '';
    document.getElementById('f-app-id').value = p.app_id || '';
    document.getElementById('f-email').value = p.email || '';
    document.getElementById('f-phone').value = p.phone || '';
    document.getElementById('f-address').value = p.address || '';
    document.getElementById('f-direct-at').value = defaultLocalDatetime(24);
    const wrap = document.getElementById('slot-inputs');
    wrap.innerHTML = '';
    addSlotInput(defaultLocalDatetime(24));
    addSlotInput(defaultLocalDatetime(48));
    setCreateMode(p.mode || 'invite');
    document.getElementById('create-modal').classList.add('open');
  }

  function closeCreateModal() {
    document.getElementById('create-modal').classList.remove('open');
  }

  function renderResultBox(container, payload, title) {
    const link = payload.invite_url || '';
    const sms = payload.sms_templates || { en: '', es: '' };
    const phone = String(payload.tour?.guest_phone || '').replace(/[^+\d]/g, '');
    const emailMsg = payload.email?.sent
      ? 'Email dispatched via relay.'
      : (payload.tour?.guest_email ? `Email not sent (${payload.email?.error || 'skipped'}).` : 'No email address provided.');

    container.innerHTML = `
      <div class="result-box">
        <div style="font-size:.86rem;font-weight:700;color:#6ee7b7">${esc(title)} · ${esc(payload.tour?.tour_code || '')}</div>
        <div style="font-size:.76rem;color:var(--muted);margin-top:3px">${esc(emailMsg)}</div>
        ${link ? `
          <div style="margin-top:10px;font-size:.72rem;font-weight:700;color:var(--muted)">SCHEDULING LINK (SHOWN ONCE — COPY NOW)</div>
          <div class="link-out">${esc(link)}</div>
          <button type="button" class="btn-act primary" data-copy="${esc(link)}">Copy Scheduling Link</button>
        ` : ''}
        <div class="sms-tabs">
          <button type="button" class="sms-tab active" data-sms-lang="en">SMS (EN)</button>
          <button type="button" class="sms-tab" data-sms-lang="es">SMS (ES)</button>
        </div>
        <textarea id="res-sms-text" rows="3" style="width:100%;padding:8px;border-radius:7px;border:1px solid var(--border);background:#0f172a;color:#e2e8f0;font-size:.8rem">${esc(sms.en)}</textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <button type="button" class="btn-act info" id="btn-copy-res-sms">Copy SMS (Log)</button>
          ${phone ? `<a class="btn-act" id="btn-open-res-sms" href="sms:${esc(phone)}?body=${encodeURIComponent(sms.en)}">Open Messages App</a>` : ''}
        </div>
      </div>`;

    container.querySelectorAll('[data-copy]').forEach((b) => {
      b.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(b.dataset.copy); toast('Scheduling link copied!', 'success'); }
        catch { toast('Could not copy automatically.', 'warn'); }
      });
    });

    let activeLang = 'en';
    const txt = container.querySelector('#res-sms-text');
    const smsHref = container.querySelector('#btn-open-res-sms');
    container.querySelectorAll('.sms-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        activeLang = tab.dataset.smsLang;
        container.querySelectorAll('.sms-tab').forEach((t) => t.classList.toggle('active', t === tab));
        txt.value = sms[activeLang] || '';
        if (smsHref && phone) smsHref.href = `sms:${phone}?body=${encodeURIComponent(txt.value)}`;
      });
    });

    container.querySelector('#btn-copy-res-sms')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(txt.value); } catch { /* ignore */ }
      await window.CP.Tours.logSms({
        tour_id: payload.tour.id,
        template_key: `tour_${payload.tour.status}_${activeLang}`,
        template_label: `Tour SMS (${activeLang.toUpperCase()})`,
        recipient_phone: payload.tour.guest_phone,
        message_body: txt.value,
        delivery_status: 'copied',
      });
      toast('SMS copied and logged.', 'success');
    });
  }

  async function handleCreateSubmit(e) {
    e.preventDefault();
    const btn = document.getElementById('btn-submit-create');
    btn.disabled = true;
    try {
      const base = {
        stage: document.getElementById('f-stage').value,
        language: document.getElementById('f-lang').value,
        guest_name: document.getElementById('f-name').value.trim(),
        app_id: document.getElementById('f-app-id').value.trim() || null,
        guest_email: document.getElementById('f-email').value.trim() || null,
        guest_phone: document.getElementById('f-phone').value.trim() || null,
        property_address: document.getElementById('f-address').value.trim(),
        timezone: document.getElementById('f-tz').value,
        duration_minutes: Number(document.getElementById('f-duration').value) || 30,
        coordinator_name: document.getElementById('f-coord-name').value.trim() || null,
        coordinator_phone: document.getElementById('f-coord-phone').value.trim() || null,
        meeting_instructions: document.getElementById('f-instr').value.trim() || null,
        admin_notes: document.getElementById('f-admin-notes').value.trim() || null,
        send_email: document.getElementById('f-send-email').checked,
      };

      let res;
      if (_createMode === 'direct') {
        const dtVal = document.getElementById('f-direct-at').value;
        if (!dtVal) { toast('Select a date and time.', 'warn'); return; }
        base.scheduled_at = new Date(dtVal).toISOString();
        res = await window.CP.Tours.createDirect(base);
      } else {
        const slots = Array.from(document.querySelectorAll('.slot-dt'))
          .map((inp, i) => inp.value ? { id: `slot_${i + 1}`, start_at: new Date(inp.value).toISOString() } : null)
          .filter(Boolean);
        if (!slots.length) { toast('Add at least one proposed time slot.', 'warn'); return; }
        base.proposed_slots = slots;
        base.expires_in_hours = Number(document.getElementById('f-expires').value) || 48;
        base.confirmation_mode = document.getElementById('f-confirm-mode').value;
        res = await window.CP.Tours.createInvite(base);
      }

      if (!res.ok || !res.data?.success) {
        toast(res.error || 'Could not create tour.', 'error');
        return;
      }

      renderResultBox(
        document.getElementById('create-result'),
        res.data,
        _createMode === 'direct' ? 'Tour Scheduled & Confirmed' : 'Tour Link Created',
      );
      toast(_createMode === 'direct' ? 'Tour scheduled!' : 'Tour scheduling link created!', 'success');
      await loadTours();
    } finally {
      btn.disabled = false;
    }
  }

  function renderStats(stats) {
    const el = document.getElementById('tour-stats');
    if (!el) return;
    el.innerHTML = `
      <div class="tour-stat"><div class="tour-stat-v">${stats.total || 0}</div><div class="tour-stat-k">Total Tours</div></div>
      <div class="tour-stat"><div class="tour-stat-v">${stats.invite_sent || 0}</div><div class="tour-stat-k">Invites Open</div></div>
      <div class="tour-stat pending"><div class="tour-stat-v">${stats.pending_confirmation || 0}</div><div class="tour-stat-k">Awaiting Confirm</div></div>
      <div class="tour-stat"><div class="tour-stat-v">${stats.confirmed || 0}</div><div class="tour-stat-k">Confirmed</div></div>
      <div class="tour-stat"><div class="tour-stat-v">${stats.completed || 0}</div><div class="tour-stat-k">Completed</div></div>
      <div class="tour-stat vip"><div class="tour-stat-v">${stats.vip || 0}</div><div class="tour-stat-k">Reserved Hold Tours</div></div>`;
  }

  function renderList() {
    const el = document.getElementById('tours-list');
    if (!el) return;
    if (!_tours.length) {
      el.innerHTML = `<div class="empty-state">No tours match this filter. Click <strong>+ New Tour / Prospect Invite</strong> to schedule a tour or send a scheduling link at any stage.</div>`;
      return;
    }
    el.innerHTML = _tours.map((t) => {
      const st = STATUS_META[t.status] || { label: t.status, cls: '' };
      const isVip = t.stage === 'approved_holding_verified';
      const when = t.scheduled_at ? fmtDt(t.scheduled_at, t.timezone) : (t.invite_expires_at ? `Link expires ${fmtDt(t.invite_expires_at, t.timezone)}` : 'No time set');
      return `
        <article class="tour-card ${isVip ? 'is-vip' : ''}">
          <div class="tour-top">
            <div>
              <div class="tour-name">${esc(t.guest_name)} <span style="font-family:monospace;font-size:.74rem;color:var(--muted);font-weight:500">${esc(t.tour_code)}</span></div>
              <div class="tour-addr">${esc(t.property_address)}</div>
            </div>
            <div class="tour-badges">
              <span class="t-badge ${isVip ? 'vip' : ''}">${esc(STAGE_LABELS[t.stage] || t.stage)}</span>
              <span class="t-badge ${st.cls}">${esc(st.label)}</span>
              <span class="t-badge">${esc((t.language || 'en').toUpperCase())}</span>
            </div>
          </div>
          <div class="tour-meta">
            <span><strong>When:</strong> ${esc(when)}</span>
            ${t.app_id ? `<span><strong>App:</strong> <a href="/admin/applications.html?id=${encodeURIComponent(t.app_id)}" style="color:#93c5fd">${esc(t.app_id)}</a></span>` : '<span><strong>Prospect</strong> (No application)</span>'}
            ${t.guest_email ? `<span>${esc(t.guest_email)}</span>` : ''}
            ${t.guest_phone ? `<span>${esc(t.guest_phone)}</span>` : ''}
          </div>
          <div class="tour-actions">
            ${t.status === 'pending_confirmation' ? `<button type="button" class="btn-act primary" data-act="confirm" data-id="${esc(t.id)}">Confirm Time</button>` : ''}
            <button type="button" class="btn-act info" data-act="detail" data-id="${esc(t.id)}">Manage / ID Check / Events</button>
            <button type="button" class="btn-act" data-act="resend" data-id="${esc(t.id)}">New Link / Resend</button>
            ${t.scheduled_at && ['confirmed', 'rescheduled'].includes(t.status) ? `<button type="button" class="btn-act" data-act="remind" data-id="${esc(t.id)}">Send Reminder</button>` : ''}
            ${t.scheduled_at ? `<button type="button" class="btn-act" data-act="ics" data-id="${esc(t.id)}">Download .ics</button>` : ''}
            ${['confirmed', 'rescheduled'].includes(t.status) ? `<button type="button" class="btn-act primary" data-act="complete" data-id="${esc(t.id)}">Mark Completed</button>` : ''}
            ${!['cancelled', 'completed'].includes(t.status) ? `<button type="button" class="btn-act danger" data-act="cancel" data-id="${esc(t.id)}">Cancel</button>` : ''}
          </div>
        </article>`;
    }).join('');
  }

  async function openDetailModal(tourId) {
    const body = document.getElementById('detail-modal-body');
    body.innerHTML = '<div style="padding:30px;text-align:center;color:var(--muted)">Loading tour details…</div>';
    document.getElementById('detail-modal').classList.add('open');

    const res = await window.CP.Tours.get(tourId);
    if (!res.ok || !res.data?.success) {
      body.innerHTML = `<div class="empty-state">${esc(res.error || 'Could not load tour.')}</div>`;
      return;
    }
    const { tour, events, verifications, sms_logs } = res.data;
    const atts = Array.isArray(tour.attendees) ? tour.attendees : [];

    body.innerHTML = `
      <div class="modal-head">
        <h2>${esc(tour.guest_name)} · ${esc(tour.tour_code)}</h2>
        <button type="button" class="btn-act" id="btn-close-detail">Close</button>
      </div>
      <div style="font-size:.82rem;color:var(--muted);margin-bottom:12px">
        ${esc(tour.property_address)} · ${esc(STAGE_LABELS[tour.stage] || tour.stage)} · ${esc(tour.status)}
      </div>
      <div id="detail-action-out"></div>

      <div class="tour-card">
        <div style="font-size:.8rem;font-weight:700;margin-bottom:8px">Reschedule Tour</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="datetime-local" id="det-resched-at" value="${esc(defaultLocalDatetime(24))}" style="flex:1;padding:8px;border-radius:7px;border:1px solid var(--border);background:var(--surface-2);color:var(--text)">
          <button type="button" class="btn-act info" id="btn-det-resched">Save New Time &amp; Email</button>
        </div>
      </div>

      <div class="tour-card">
        <div style="font-size:.8rem;font-weight:700;margin-bottom:8px">Record Attendee Government ID Check-In</div>
        <div class="form-grid">
          <div class="fg"><label>Attendee Name</label><input id="id-name" value="${esc(atts[0]?.name || tour.guest_name)}"></div>
          <div class="fg"><label>ID Type</label>
            <select id="id-type">
              <option value="Driver License">Driver License</option>
              <option value="State ID">State ID</option>
              <option value="Passport">Passport</option>
              <option value="Military ID">Military ID</option>
            </select>
          </div>
          <div class="fg"><label>Last 4 Characters (Optional)</label><input id="id-last4" maxlength="4" placeholder="1234"></div>
          <div class="fg"><label>Result</label>
            <select id="id-status">
              <option value="verified">Verified</option>
              <option value="exception_approved">Exception Approved</option>
              <option value="denied">Denied</option>
            </select>
          </div>
        </div>
        <button type="button" class="btn-act primary" id="btn-id-save" style="margin-top:10px">Record ID Check</button>
        ${(verifications || []).length ? `<div style="margin-top:10px;font-size:.76rem;color:var(--muted)">${verifications.map((v) => `<div>• <strong>${esc(v.attendee_name)}</strong> (${esc(v.government_id_type)}) — ${esc(v.verification_status)}</div>`).join('')}</div>` : ''}
      </div>

      <div class="tour-card">
        <div style="font-size:.8rem;font-weight:700;margin-bottom:6px">Audit Timeline (${(events || []).length})</div>
        <div style="font-size:.76rem;color:var(--muted);display:grid;gap:4px">
          ${(events || []).slice(0, 12).map((ev) => `<div>${esc(new Date(ev.created_at).toLocaleString())} · <strong>${esc(ev.event_type)}</strong> (${esc(ev.actor_type)})</div>`).join('') || '<div>No events yet.</div>'}
        </div>
      </div>

      ${(sms_logs || []).length ? `<div class="tour-card"><div style="font-size:.8rem;font-weight:700;margin-bottom:6px">SMS Log (${sms_logs.length})</div><div style="font-size:.75rem;color:var(--muted)">${sms_logs.slice(0, 6).map((l) => `<div>${esc(new Date(l.created_at).toLocaleString())} · ${esc(l.template_label || l.template_key)} (${esc(l.delivery_status)})</div>`).join('')}</div></div>` : ''}
    `;

    body.querySelector('#btn-close-detail').addEventListener('click', () => {
      document.getElementById('detail-modal').classList.remove('open');
    });

    body.querySelector('#btn-det-resched').addEventListener('click', async () => {
      const val = body.querySelector('#det-resched-at').value;
      if (!val) return;
      const r = await window.CP.Tours.reschedule({ tour_id: tourId, scheduled_at: new Date(val).toISOString(), send_email: true });
      if (!r.ok) return toast(r.error || 'Reschedule failed', 'error');
      toast('Tour rescheduled and updated email sent.', 'success');
      renderResultBox(body.querySelector('#detail-action-out'), r.data, 'Tour Rescheduled');
      await loadTours();
    });

    body.querySelector('#btn-id-save').addEventListener('click', async () => {
      const r = await window.CP.Tours.verifyAttendee({
        tour_id: tourId,
        attendee_name: body.querySelector('#id-name').value.trim(),
        government_id_type: body.querySelector('#id-type').value,
        id_reference_last4: body.querySelector('#id-last4').value.trim() || null,
        verification_status: body.querySelector('#id-status').value,
      });
      if (!r.ok) return toast(r.error || 'Could not record ID check', 'error');
      toast('Attendee ID verification recorded.', 'success');
      openDetailModal(tourId);
    });
  }

  async function handleAction(act, id) {
    if (act === 'detail') return openDetailModal(id);
    if (act === 'confirm') {
      const r = await window.CP.Tours.confirm({ tour_id: id, send_email: true });
      if (!r.ok) return toast(r.error || 'Confirm failed', 'error');
      toast('Tour confirmed and pass email sent!', 'success');
      return loadTours();
    }
    if (act === 'remind') {
      const r = await window.CP.Tours.sendReminder(id);
      if (!r.ok) return toast(r.error || 'Reminder failed', 'error');
      toast('Reminder email sent.', 'success');
      return loadTours();
    }
    if (act === 'resend') {
      const r = await window.CP.Tours.resendInvite({ tour_id: id, expires_in_hours: 48, send_email: true });
      if (!r.ok) return toast(r.error || 'Resend failed', 'error');
      const body = document.getElementById('detail-modal-body');
      body.innerHTML = `<div class="modal-head"><h2>Fresh Tour Scheduling Link</h2><button type="button" class="btn-act" id="btn-close-r">Close</button></div><div id="r-out"></div>`;
      body.querySelector('#btn-close-r').addEventListener('click', () => document.getElementById('detail-modal').classList.remove('open'));
      renderResultBox(body.querySelector('#r-out'), r.data, 'Invite Link Rotated & Ready');
      document.getElementById('detail-modal').classList.add('open');
      return loadTours();
    }
    if (act === 'ics') {
      const r = await window.CP.Tours.downloadIcs(id);
      if (!r.ok || !r.data?.ics) return toast(r.error || 'Could not generate .ics', 'error');
      const blob = new Blob([r.data.ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = r.data.filename || 'tour.ics';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (act === 'complete') {
      const r = await window.CP.Tours.complete({ tour_id: id, send_email: true });
      if (!r.ok) return toast(r.error || 'Complete failed', 'error');
      toast('Tour marked completed!', 'success');
      return loadTours();
    }
    if (act === 'cancel') {
      const ok = window.CPShell?.confirm
        ? await window.CPShell.confirm({ title: 'Cancel this tour?', message: 'This marks the tour cancelled and emails the guest.', ok: 'Cancel Tour', danger: true })
        : true;
      if (!ok) return;
      const r = await window.CP.Tours.cancel({ tour_id: id, send_email: true });
      if (!r.ok) return toast(r.error || 'Cancel failed', 'error');
      toast('Tour cancelled.', 'success');
      return loadTours();
    }
  }

  async function loadTours() {
    const res = await window.CP.Tours.list({
      stage: document.getElementById('tour-stage-filter').value,
      status: document.getElementById('tour-status-filter').value,
      search: document.getElementById('tour-search').value.trim(),
    });
    if (!res.ok || !res.data?.success) {
      document.getElementById('tours-list').innerHTML = `<div class="empty-state">${esc(res.error || 'Failed to load tours. Make sure the property_tours migration is applied.')}</div>`;
      return;
    }
    _tours = res.data.tours || [];
    renderStats(res.data.stats || {});
    renderList();
  }

  document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('btn-new-tour')?.addEventListener('click', () => openCreateModal());
    document.getElementById('btn-close-create')?.addEventListener('click', closeCreateModal);
    document.getElementById('btn-cancel-create')?.addEventListener('click', closeCreateModal);
    document.getElementById('btn-add-slot')?.addEventListener('click', () => addSlotInput(defaultLocalDatetime(72)));
    document.querySelectorAll('.mode-tab').forEach((b) => b.addEventListener('click', () => setCreateMode(b.dataset.mode)));
    document.getElementById('create-tour-form')?.addEventListener('submit', handleCreateSubmit);
    document.getElementById('tour-stage-filter')?.addEventListener('change', loadTours);
    document.getElementById('tour-status-filter')?.addEventListener('change', loadTours);
    document.getElementById('tour-search')?.addEventListener('input', () => {
      clearTimeout(_debounce);
      _debounce = setTimeout(loadTours, 300);
    });
    document.getElementById('tours-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act][data-id]');
      if (btn) handleAction(btn.dataset.act, btn.dataset.id);
    });

    const authOk = await S().requireAdmin();
    if (!authOk) return;
    await loadTours();

    // Support deep-link from Applications Console: /admin/tours.html?new=1&app_id=...
    const p = new URLSearchParams(window.location.search);
    if (p.get('new') === '1') {
      openCreateModal({
        app_id: p.get('app_id') || '',
        stage: p.get('stage') || 'prospect',
        lang: p.get('lang') || 'en',
        name: p.get('name') || '',
        email: p.get('email') || '',
        phone: p.get('phone') || '',
        address: p.get('address') || '',
        mode: p.get('mode') === 'direct' ? 'direct' : 'invite',
      });
    }
  });
})();
