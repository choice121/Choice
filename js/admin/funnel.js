(function () {
  'use strict';

  const STAGE_NAMES = {
    0: 'Guide',
    1: 'Step 1 · Property & Applicant',
    2: 'Step 2 · Residency',
    3: 'Step 3 · Employment & Income',
    4: 'Step 4 · Household',
    5: 'Step 5 · Identity & Payment',
    6: 'Step 6 · Docs & Submit',
    7: 'Submitted',
  };

  const EVENT_LABELS = {
    guide_viewed: 'Opened guide',
    guide_cta_clicked: 'Clicked Continue to Apply',
    guide_lang_toggled: 'Switched guide language',
    form_loaded: 'Loaded application form',
    draft_resumed: 'Resumed saved draft',
    step_viewed: 'Viewed step',
    step_completed: 'Completed step',
    step_back: 'Went back to step',
    field_focused: 'Focused field',
    field_interacted: 'Edited field',
    validation_failed: 'Validation error',
    co_applicant_added: 'Added co-applicant',
    co_applicant_removed: 'Removed co-applicant',
    doc_selected: 'Selected document',
    doc_removed: 'Removed document',
    doc_upload_started: 'Upload started',
    doc_upload_succeeded: 'Upload succeeded',
    doc_upload_failed: 'Upload failed',
    save_modal_opened: 'Opened Save & Resume',
    draft_saved: 'Saved draft link',
    draft_save_failed: 'Draft save failed',
    start_over_opened: 'Opened Start Over',
    start_over_confirmed: 'Confirmed Start Over',
    lang_switched: 'Switched form language',
    payment_method_selected: 'Selected payment method',
    credit_toggled: 'Toggled application credit',
    submit_attempted: 'Clicked Submit',
    submit_failed: 'Submit failed',
    submitted: 'Application submitted',
    tab_hidden: 'Left / backgrounded tab',
    tab_visible: 'Returned to tab',
    session_exit: 'Closed / navigated away',
    heartbeat: 'Active heartbeat',
    admin_resume_email_sent: 'Admin sent recovery email',
  };

  let allSessions = [];
  let recentEvents = [];
  let activeTab = 'sessions';
  let statusFilter = 'all';
  let lastStats = null;
  let realtimeChan = null;
  let reloadTimer = null;

  const esc = (v) => AdminShell.esc(v == null ? '' : String(v));

  function fmtDuration(ms) {
    const n = Number(ms || 0);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const sec = Math.round(n / 1000);
    if (sec < 60) return sec + 's';
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    if (min < 60) return min + 'm ' + (rem ? rem + 's' : '');
    const hr = Math.floor(min / 60);
    return hr + 'h ' + (min % 60) + 'm';
  }

  function isLiveNow(s) {
    if (!s || !s.last_seen_at) return false;
    if (!['viewing_guide', 'in_progress', 'submitting'].includes(s.status)) return false;
    return (Date.now() - new Date(s.last_seen_at).getTime()) < 2 * 60 * 1000;
  }

  function effectiveStatus(s) {
    if (s.status === 'submitted') return 'submitted';
    if (s.status === 'errored') return 'errored';
    if (s.status === 'abandoned') return 'abandoned';
    const idleMs = Date.now() - new Date(s.last_seen_at || s.started_at).getTime();
    if (idleMs > 30 * 60 * 1000) return 'abandoned';
    if (isLiveNow(s)) return 'live';
    return 'in_progress';
  }

  function statusBadge(s) {
    const st = effectiveStatus(s);
    if (st === 'live') return '<span class="fn-chip live">● Live Now</span>';
    if (st === 'submitted') return '<span class="fn-chip ok">Submitted</span>';
    if (st === 'errored') return '<span class="fn-chip err">Errored</span>';
    if (st === 'abandoned') return '<span class="fn-chip warn">Abandoned</span>';
    return '<span class="fn-chip">In Progress</span>';
  }

  function readFilters() {
    return {
      days: Number(document.getElementById('f-days').value || 0),
      property_id: document.getElementById('f-property').value || null,
      device: document.getElementById('f-device').value || null,
      locale: document.getElementById('f-locale').value || null,
      source: document.getElementById('f-source').value || null,
      search: (document.getElementById('f-search').value || '').trim().toLowerCase(),
    };
  }

  function renderKpis(stats) {
    const k = (stats && stats.kpis) || {};
    const total = Number(k.total_sessions || 0);
    const sub = Number(k.submitted || 0);
    const convPct = total ? ((sub / total) * 100).toFixed(1) : '0.0';
    const liveNow = allSessions.filter(isLiveNow).length;
    const recSent = Number(k.recovery_sent || 0);
    const recConv = Number(k.recovered_converted || 0);

    document.getElementById('fn-kpis').innerHTML = [
      { label: 'Live Now', val: liveNow, sub: 'Active in last 2 min', color: liveNow > 0 ? '#10b981' : '' },
      { label: 'Started', val: total.toLocaleString(), sub: `${Number(k.identified_sessions || 0)} with email` },
      { label: 'Submitted', val: sub.toLocaleString(), sub: `${convPct}% conversion`, color: '#34d399' },
      { label: 'Abandoned', val: Number(k.abandoned || 0).toLocaleString(), sub: `${Number(k.drafts_saved || 0)} drafts saved`, color: '#fbbf24' },
      { label: 'Median Time', val: fmtDuration(k.median_submit_ms), sub: `Avg ${fmtDuration(k.avg_submit_ms)}` },
      { label: 'Friction', val: Number(k.total_validation_errors || 0).toLocaleString(), sub: `${k.avg_validation_errors || 0}/session · ${k.total_upload_failures || 0} upload errs`, color: Number(k.total_validation_errors || 0) > 0 ? '#fca5a5' : '' },
      ...(recSent > 0 ? [{ label: 'Recovery', val: `${recConv}/${recSent}`, sub: 'Converted after follow-up' }] : []),
    ].slice(0, 6).map((c) => (
      `<div class="fn-kpi">`
      + `<div class="fn-kpi-label">${esc(c.label)}</div>`
      + `<div class="fn-kpi-val"${c.color ? ` style="color:${c.color}"` : ''}>${esc(c.val)}</div>`
      + `<div class="fn-kpi-sub">${esc(c.sub)}</div>`
      + `</div>`
    )).join('');
  }

  function renderFunnel(stats) {
    const stages = (stats && stats.stages) || [];
    const el = document.getElementById('fn-funnel');
    if (!stages.length) {
      el.innerHTML = '<div class="muted text-sm">No tracking data yet.</div>';
      return;
    }
    const maxReached = Math.max(1, ...stages.map((s) => Number(s.reached || 0)));
    el.innerHTML = stages.map((s, idx) => {
      const reached = Number(s.reached || 0);
      const prev = idx > 0 ? Number(stages[idx - 1].reached || 0) : reached;
      const pctStart = Math.round((reached / maxReached) * 100);
      const drop = (idx > 0 && prev > 0) ? Math.max(0, prev - reached) : 0;
      const dropPct = (idx > 0 && prev > 0) ? Math.round((drop / prev) * 100) : 0;
      const isDone = Number(s.stage) === 7;
      return `<div class="fn-funnel-row">`
        + `<div style="font-size:.82rem;font-weight:700">${esc(s.label)}</div>`
        + `<div class="fn-funnel-bar-wrap">`
        +   `<div class="fn-funnel-bar${isDone ? ' done' : ''}" style="width:${Math.max(reached > 0 ? 4 : 0, pctStart)}%"></div>`
        +   `<div class="fn-funnel-bar-lbl">${reached.toLocaleString()} (${pctStart}%)</div>`
        + `</div>`
        + `<div style="font-size:.75rem;text-align:right;color:${dropPct >= 30 ? '#fca5a5' : 'var(--muted)'}">${idx === 0 ? 'Entry' : (drop > 0 ? `-${drop} (-${dropPct}%)` : '0% drop')}</div>`
        + `<div class="text-xs muted" style="text-align:right">${fmtDuration(s.avg_ms)} avg</div>`
        + `</div>`;
    }).join('');
  }

  function filteredSessions() {
    const f = readFilters();
    return allSessions.filter((s) => {
      const st = effectiveStatus(s);
      if (statusFilter === 'live' && st !== 'live') return false;
      if (statusFilter === 'in_progress' && st !== 'in_progress') return false;
      if (statusFilter === 'abandoned' && st !== 'abandoned') return false;
      if (statusFilter === 'errored' && st !== 'errored') return false;
      if (statusFilter === 'submitted' && st !== 'submitted') return false;
      if (statusFilter === 'with_email' && !s.applicant_email) return false;
      if (f.search) {
        const hay = [s.session_id, s.applicant_name, s.applicant_email, s.applicant_phone, s.property_address, s.property_id, s.converted_app_id].join(' ').toLowerCase();
        if (!hay.includes(f.search)) return false;
      }
      return true;
    });
  }

  function renderSessions() {
    const rows = filteredSessions();
    document.getElementById('sess-count').textContent = `${rows.length.toLocaleString()} session${rows.length === 1 ? '' : 's'}`;
    const el = document.getElementById('fn-sessions-list');
    if (!rows.length) {
      el.innerHTML = '<div class="empty"><h3>No matching sessions</h3><p>As visitors open /apply/start or /apply, their live progress appears here instantly.</p></div>';
      return;
    }

    el.innerHTML = rows.slice(0, 150).map((s) => {
      const st = effectiveStatus(s);
      const progCls = st === 'submitted' ? 'done' : (st === 'abandoned' ? 'abn' : (st === 'errored' ? 'err' : ''));
      const who = s.applicant_name || s.applicant_email || 'Anonymous Applicant';
      const prop = s.property_address || (s.property_id ? `Property ${s.property_id.slice(0, 10)}` : 'No property selected');
      const curLabel = STAGE_NAMES[s.current_step] || `Step ${s.current_step}`;
      const furLabel = STAGE_NAMES[s.furthest_step] || `Step ${s.furthest_step}`;
      const errBadge = Number(s.validation_error_count || 0) > 0
        ? `<span class="fn-chip err">${esc(s.validation_error_count)} error${s.validation_error_count === 1 ? '' : 's'}${s.last_error_field ? ': ' + esc(s.last_error_field) : ''}</span>`
        : '';
      const appLink = s.converted_app_id
        ? `<a class="btn btn-ghost btn-sm" href="applications.html?id=${encodeURIComponent(s.converted_app_id)}">App ${esc(s.converted_app_id)} ↗</a>`
        : '';
      const sendBtn = (s.applicant_email && s.status !== 'submitted')
        ? `<button class="btn btn-ghost btn-sm" data-send-recovery="${esc(s.session_id)}">Send Help / Resume Email</button>`
        : '';

      return `<div class="fn-sess">`
        + `<div class="fn-sess-head">`
        +   `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">`
        +     statusBadge(s)
        +     `<strong style="font-size:.9rem">${esc(who)}</strong>`
        +     (s.applicant_email ? `<span class="text-xs muted">${esc(s.applicant_email)}</span>` : '')
        +   `</div>`
        +   `<span class="text-xs muted" title="${esc(s.last_seen_at)}">Active ${esc(AdminShell.fmtRelative(s.last_seen_at))}</span>`
        + `</div>`
        + `<div class="text-xs">${esc(prop)} · Current: <strong>${esc(curLabel)}</strong> · Furthest: <strong>${esc(furLabel)}</strong> (${esc(s.percent_complete)}%)</div>`
        + `<div class="fn-prog ${progCls}"><span style="width:${Math.max(4, Number(s.percent_complete || 0))}%"></span></div>`
        + `<div class="fn-sess-meta">`
        +   `<span class="fn-chip">${esc(s.device_type)} · ${esc(s.os || '?')} · ${esc(s.browser || '?')}</span>`
        +   `<span class="fn-chip">${esc((s.locale || 'en').toUpperCase())}</span>`
        +   `<span class="fn-chip">${esc(s.share_source || 'direct')}</span>`
        +   `<span class="fn-chip">Time: ${fmtDuration(s.total_active_ms)}</span>`
        +   `<span class="fn-chip">Filled: ${esc(s.fields_filled_count || 0)}</span>`
        +   (s.selected_payment_method ? `<span class="fn-chip">Pay: ${esc(s.selected_payment_method)}</span>` : '')
        +   (Number(s.draft_saved_count || 0) > 0 ? `<span class="fn-chip ok">Draft saved (${esc(s.draft_saved_count)})</span>` : '')
        +   (Number(s.co_applicant_count || 0) > 0 ? `<span class="fn-chip">+${esc(s.co_applicant_count)} co-app</span>` : '')
        +   (Number(s.has_documents_count || 0) > 0 ? `<span class="fn-chip">${esc(s.has_documents_count)} doc${s.has_documents_count === 1 ? '' : 's'}</span>` : '')
        +   (Number(s.recovery_email_count || 0) > 0 ? `<span class="fn-chip warn">Follow-up sent (${esc(s.recovery_email_count)})</span>` : '')
        +   errBadge
        + `</div>`
        + `<div class="fn-sess-actions">`
        +   `<button class="btn btn-primary btn-sm" data-open-session="${esc(s.session_id)}">Full Timeline &amp; Details</button>`
        +   sendBtn
        +   appLink
        + `</div>`
        + `</div>`;
    }).join('');
  }

  function renderStream() {
    document.getElementById('stream-count').textContent = `${recentEvents.length} latest events`;
    const el = document.getElementById('fn-stream-list');
    if (!recentEvents.length) {
      el.innerHTML = '<div class="empty"><h3>No events yet</h3><p>Live interactions will stream in here automatically.</p></div>';
      return;
    }
    const sessMap = Object.fromEntries(allSessions.map((s) => [s.session_id, s]));
    el.innerHTML = recentEvents.slice(0, 120).map((ev) => {
      const s = sessMap[ev.session_id] || {};
      const label = EVENT_LABELS[ev.event_type] || ev.event_type;
      const isErr = /fail|error/.test(ev.event_type);
      const isOk = /submitted|succeeded|draft_saved|step_completed/.test(ev.event_type);
      const who = s.applicant_email || s.applicant_name || (ev.session_id || '').slice(0, 14) + '…';
      return `<div class="fn-ev-row">`
        + `<div>`
        +   `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">`
        +     `<span class="fn-chip ${isErr ? 'err' : (isOk ? 'ok' : '')}">${esc(label)}</span>`
        +     `<span class="fn-chip">Stage ${esc(ev.step_number)}</span>`
        +     (ev.field_name ? `<span class="fn-chip">${esc(ev.field_name)}</span>` : '')
        +   `</div>`
        +   `<div class="text-xs muted" style="margin-top:4px">`
        +     `<a href="#" data-open-session="${esc(ev.session_id)}" style="color:inherit;text-decoration:underline">${esc(who)}</a>`
        +     (ev.reason ? ` · ${esc(ev.reason)}` : '')
        +     (ev.duration_ms ? ` · ${fmtDuration(ev.duration_ms)}` : '')
        +   `</div>`
        + `</div>`
        + `<span class="text-xs muted" title="${esc(ev.created_at)}">${esc(AdminShell.fmtRelative(ev.created_at))}</span>`
        + `</div>`;
    }).join('');
  }

  function renderInsights(stats) {
    const errors = (stats && stats.top_errors) || [];
    const maxErr = Math.max(1, ...errors.map((e) => Number(e.error_count || 0)));
    document.getElementById('fn-errors-list').innerHTML = errors.length
      ? errors.map((e) => (
          `<div class="fn-stat-row" style="flex-direction:column;align-items:stretch">`
          + `<div style="display:flex;justify-content:space-between;gap:8px">`
          +   `<div><strong>${esc(e.field_name)}</strong> <span class="fn-chip">Step ${esc(e.step_number)}</span><div class="text-xs muted">${esc(e.reason)}</div></div>`
          +   `<div style="text-align:right;white-space:nowrap"><strong>${esc(e.error_count)}</strong> <span class="text-xs muted">(${esc(e.affected_sessions)} users)</span></div>`
          + `</div>`
          + `<div class="fn-mini-bar"><i style="width:${Math.round((Number(e.error_count) / maxErr) * 100)}%"></i></div>`
          + `</div>`
        )).join('')
      : '<div class="muted text-sm">No validation or submission errors recorded in this window.</div>';

    const fields = (stats && stats.top_fields) || [];
    document.getElementById('fn-fields-list').innerHTML = fields.length
      ? fields.map((f) => (
          `<div class="fn-stat-row">`
          + `<div><strong>${esc(f.field_name)}</strong> <span class="fn-chip">Step ${esc(f.step_number)}</span></div>`
          + `<div class="text-xs muted">${esc(f.interactions)} edits · <span style="color:${Number(f.errors) > 0 ? '#fca5a5' : 'inherit'}">${esc(f.errors)} errors</span> · ${esc(f.sessions)} users</div>`
          + `</div>`
        )).join('')
      : '<div class="muted text-sm">No field interaction data yet.</div>';

    function breakdownSection(title, rows) {
      if (!rows || !rows.length) return '';
      return `<div style="margin-bottom:12px"><div class="text-xs muted" style="font-weight:700;text-transform:uppercase;margin-bottom:4px">${esc(title)}</div>`
        + rows.map((r) => {
            const pct = r.sessions ? Math.round((Number(r.submitted || 0) / Number(r.sessions)) * 100) : 0;
            return `<div class="fn-stat-row"><span>${esc(r.key)}</span><span class="text-xs muted">${esc(r.sessions)} started · ${esc(r.submitted)} submitted (${pct}%)${r.avg_furthest_step != null ? ' · avg step ' + esc(r.avg_furthest_step) : ''}</span></div>`;
          }).join('')
        + `</div>`;
    }

    document.getElementById('fn-breakdowns').innerHTML =
      breakdownSection('Device', stats && stats.by_device)
      + breakdownSection('Browser', stats && stats.by_browser)
      + breakdownSection('Language', stats && stats.by_locale)
      + breakdownSection('Traffic Source', stats && stats.by_source)
      || '<div class="muted text-sm">No breakdown data yet.</div>';

    const props = (stats && stats.by_property) || [];
    document.getElementById('fn-by-property').innerHTML = props.length
      ? props.map((p) => {
          const pct = p.sessions ? Math.round((Number(p.submitted || 0) / Number(p.sessions)) * 100) : 0;
          return `<div class="fn-stat-row">`
            + `<div><strong>${esc(p.property_address)}</strong><div class="text-xs muted">${esc(p.abandoned)} abandoned · avg step ${esc(p.avg_furthest_step)}</div></div>`
            + `<div class="text-xs muted" style="white-space:nowrap">${esc(p.sessions)} / ${esc(p.submitted)} (${pct}%)</div>`
            + `</div>`;
        }).join('')
      : '<div class="muted text-sm">No property data yet.</div>';
  }

  async function openSessionDrawer(sessionId) {
    const s = allSessions.find((x) => x.session_id === sessionId);
    if (!s) return;
    AdminShell.openSheet({
      title: s.applicant_name || s.applicant_email || 'Anonymous Session',
      body: '<div class="muted text-sm">Loading full event timeline…</div>',
    });

    const { data: events } = await CP.sb()
      .from('application_events')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true })
      .limit(300);

    const timings = (s.step_timings && typeof s.step_timings === 'object') ? s.step_timings : {};
    const stepBars = [0, 1, 2, 3, 4, 5, 6].map((st) => {
      const ms = Number(timings[String(st)] || 0);
      const visited = Array.isArray(s.visited_steps) && s.visited_steps.includes(st);
      const done = Array.isArray(s.completed_steps) && s.completed_steps.includes(st);
      return `<div class="fn-stat-row">`
        + `<span>${done ? '✅' : (visited ? '🟡' : '⚪')} ${esc(STAGE_NAMES[st])}</span>`
        + `<span class="text-xs muted">${fmtDuration(ms)}</span>`
        + `</div>`;
    }).join('');

    const evHtml = (events || []).length
      ? (events || []).map((ev) => {
          const isErr = /fail|error/.test(ev.event_type);
          const isOk = /submitted|succeeded|draft_saved|step_completed/.test(ev.event_type);
          const label = EVENT_LABELS[ev.event_type] || ev.event_type;
          const metaPairs = (ev.meta && typeof ev.meta === 'object')
            ? Object.entries(ev.meta).map(([k, v]) => `${k}: ${v}`).join(', ')
            : '';
          return `<div class="fn-timeline-item ${isErr ? 'err' : (isOk ? 'ok' : '')}">`
            + `<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">`
            +   `<strong style="font-size:.82rem">${esc(label)}</strong>`
            +   `<span class="text-xs muted">${esc(new Date(ev.created_at).toLocaleTimeString())}</span>`
            + `</div>`
            + `<div class="text-xs muted">Stage ${esc(ev.step_number)}${ev.field_name ? ' · ' + esc(ev.field_name) : ''}${ev.reason ? ' · ' + esc(ev.reason) : ''}${ev.duration_ms ? ' · ' + fmtDuration(ev.duration_ms) : ''}</div>`
            + (metaPairs ? `<div class="text-xs muted" style="font-family:monospace">${esc(metaPairs)}</div>` : '')
            + `</div>`;
        }).join('')
      : '<div class="muted text-sm">No granular events captured.</div>';

    const touched = Array.isArray(s.fields_touched) ? s.fields_touched : [];
    const body =
      `<div style="display:flex;flex-direction:column;gap:14px">`
      + `<div style="display:flex;gap:6px;flex-wrap:wrap">${statusBadge(s)}<span class="fn-chip">${esc(s.device_type)} · ${esc(s.os || '?')} · ${esc(s.browser || '?')} · ${esc(s.viewport || '')}</span><span class="fn-chip">${esc((s.locale || 'en').toUpperCase())}</span><span class="fn-chip">${esc(s.share_source || 'direct')}</span></div>`
      + `<div class="text-xs" style="line-height:1.6">`
      +   `<strong>Session:</strong> <code>${esc(s.session_id)}</code><br>`
      +   `<strong>Property:</strong> ${esc(s.property_address || 'Not selected')}<br>`
      +   (s.applicant_email ? `<strong>Email:</strong> ${esc(s.applicant_email)}<br>` : '')
      +   (s.applicant_phone ? `<strong>Phone:</strong> ${esc(s.applicant_phone)}<br>` : '')
      +   (s.referrer_domain ? `<strong>Referrer:</strong> ${esc(s.referrer_domain)}<br>` : '')
      +   (s.utm_source ? `<strong>UTM:</strong> ${esc([s.utm_source, s.utm_medium, s.utm_campaign].filter(Boolean).join(' / '))}<br>` : '')
      +   `<strong>Counters:</strong> ${esc(s.fields_filled_count || 0)} filled · ${esc(s.validation_error_count || 0)} val errors · ${esc(s.back_nav_count || 0)} back navs · ${esc(s.tab_hidden_count || 0)} tab hides · ${esc(s.draft_saved_count || 0)} drafts saved · ${esc(s.submit_attempt_count || 0)} submit attempts`
      +   (s.last_error_field ? `<br><strong style="color:#fca5a5">Last Error:</strong> ${esc(s.last_error_field)} — ${esc(s.last_error_reason || '')}` : '')
      +   (s.converted_app_id ? `<br><strong style="color:#34d399">Converted App:</strong> <a href="applications.html?id=${encodeURIComponent(s.converted_app_id)}">${esc(s.converted_app_id)} ↗</a>` : '')
      + `</div>`
      + (s.applicant_email && s.status !== 'submitted'
          ? `<div><button class="btn btn-primary btn-sm" id="drawer-send-recovery" data-sid="${esc(s.session_id)}">Send Help / Resume Email</button></div>`
          : '')
      + `<div><div class="text-strong" style="font-size:.85rem;margin-bottom:4px">Time Per Stage</div>${stepBars}</div>`
      + (touched.length ? `<div><div class="text-strong" style="font-size:.85rem;margin-bottom:4px">Fields Touched (${touched.length})</div><div style="display:flex;flex-wrap:wrap;gap:4px">${touched.map((f) => `<span class="fn-chip">${esc(f)}</span>`).join('')}</div></div>` : '')
      + `<div><div class="text-strong" style="font-size:.85rem;margin-bottom:6px">Event-by-Event Timeline (${(events || []).length})</div>${evHtml}</div>`
      + `</div>`;

    AdminShell.openSheet({ title: s.applicant_name || s.applicant_email || 'Anonymous Session', body });
    const recBtn = document.getElementById('drawer-send-recovery');
    if (recBtn) recBtn.onclick = () => sendRecoveryEmail(sessionId);
  }

  async function sendRecoveryEmail(sessionId) {
    const s = allSessions.find((x) => x.session_id === sessionId);
    if (!s || !s.applicant_email) {
      AdminShell.toast('This applicant has not entered an email yet.', 'error');
      return;
    }
    const ok = await AdminShell.confirm({
      title: 'Send resume / help email?',
      message: `Send a polite one-click resume link to ${s.applicant_email} for ${s.property_address || 'their application'}?`,
      ok: 'Send Email',
    });
    if (!ok) return;

    const { data: { session } } = await CP.sb().auth.getSession();
    const token = session && session.access_token;
    const baseUrl = (window.CONFIG && window.CONFIG.SUPABASE_URL) || '';
    if (!token || !baseUrl) {
      AdminShell.toast('Admin session unavailable.', 'error');
      return;
    }
    try {
      const res = await fetch(baseUrl.replace(/\/$/, '') + '/functions/v1/track-application-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ action: 'send_recovery_email', session_id: sessionId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      AdminShell.toast('Recovery email sent to ' + s.applicant_email, 'success');
      loadAll();
    } catch (e) {
      AdminShell.toast('Failed to send email: ' + e.message, 'error');
    }
  }

  function exportCsv() {
    const rows = filteredSessions();
    if (!rows.length) { AdminShell.toast('Nothing to export.', 'error'); return; }
    const cols = ['session_id', 'status', 'applicant_name', 'applicant_email', 'applicant_phone', 'property_address', 'current_step', 'furthest_step', 'percent_complete', 'device_type', 'os', 'browser', 'locale', 'share_source', 'validation_error_count', 'last_error_field', 'last_error_reason', 'total_active_ms', 'draft_saved_count', 'converted_app_id', 'started_at', 'last_seen_at'];
    const csvCell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const csv = [cols.join(',')].concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `choice-application-funnel-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function populatePropertyDropdown() {
    const sel = document.getElementById('f-property');
    const { data } = await CP.sb().from('properties').select('id,address,city').order('created_at', { ascending: false }).limit(100);
    if (!data) return;
    sel.innerHTML = '<option value="">All properties</option>'
      + data.map((p) => `<option value="${esc(p.id)}">${esc(p.address || p.id)}${p.city ? ' (' + esc(p.city) + ')' : ''}</option>`).join('');
  }

  async function loadAll() {
    const f = readFilters();
    const sinceIso = f.days > 0 ? new Date(Date.now() - f.days * 86400 * 1000).toISOString() : null;

    let qSess = CP.sb().from('application_sessions').select('*').order('last_seen_at', { ascending: false }).limit(250);
    if (sinceIso) qSess = qSess.gte('started_at', sinceIso);
    if (f.property_id) qSess = qSess.eq('property_id', f.property_id);
    if (f.device) qSess = qSess.eq('device_type', f.device);
    if (f.locale) qSess = qSess.eq('locale', f.locale);
    if (f.source) qSess = qSess.eq('share_source', f.source);

    let qEv = CP.sb().from('application_events').select('*').neq('event_type', 'heartbeat').order('created_at', { ascending: false }).limit(150);
    if (sinceIso) qEv = qEv.gte('created_at', sinceIso);

    const [statsRes, sessRes, evRes] = await Promise.all([
      CP.sb().rpc('get_application_funnel_stats', {
        p_days: f.days || 0,
        p_property_id: f.property_id || null,
        p_device: f.device || null,
        p_locale: f.locale || null,
        p_source: f.source || null,
      }),
      qSess,
      qEv,
    ]);

    if (statsRes.error) {
      AdminShell.toast('Funnel stats error: ' + statsRes.error.message, 'error');
    } else {
      lastStats = statsRes.data || {};
    }
    allSessions = sessRes.data || [];
    recentEvents = evRes.data || [];

    renderKpis(lastStats);
    renderFunnel(lastStats);
    renderSessions();
    renderStream();
    renderInsights(lastStats);
    document.getElementById('fn-last-sync').textContent = 'Updated ' + new Date().toLocaleTimeString();
  }

  function scheduleReload() {
    if (reloadTimer) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      loadAll();
    }, 800);
  }

  function connectRealtime() {
    const dot = document.getElementById('fn-live-dot');
    const txt = document.getElementById('fn-live-text');
    try {
      realtimeChan = CP.sb()
        .channel('admin-application-funnel-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'application_sessions' }, () => scheduleReload())
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'application_events' }, (payload) => {
          if (payload && payload.new && payload.new.event_type !== 'heartbeat') {
            recentEvents.unshift(payload.new);
            if (recentEvents.length > 200) recentEvents.length = 200;
            renderStream();
          }
          scheduleReload();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            dot.classList.add('on');
            txt.textContent = 'Live Realtime Connected';
          } else {
            dot.classList.remove('on');
            txt.textContent = 'Realtime: ' + status;
          }
        });
    } catch (_) {
      dot.classList.remove('on');
      txt.textContent = 'Polling fallback (30s)';
      setInterval(loadAll, 30000);
    }
  }

  function bindEvents() {
    ['f-days', 'f-property', 'f-device', 'f-locale', 'f-source'].forEach((id) => {
      document.getElementById(id).addEventListener('change', loadAll);
    });
    document.getElementById('f-search').addEventListener('input', renderSessions);
    document.getElementById('btn-refresh').addEventListener('click', loadAll);
    document.getElementById('btn-export-csv').addEventListener('click', exportCsv);
    document.getElementById('btn-mark-stale').addEventListener('click', async () => {
      const { data, error } = await CP.sb().rpc('mark_stale_application_sessions', { p_idle_minutes: 30 });
      if (error) { AdminShell.toast('Sweep failed: ' + error.message, 'error'); return; }
      AdminShell.toast(`Marked ${data || 0} idle session${data === 1 ? '' : 's'} as abandoned.`, 'success');
      loadAll();
    });

    document.querySelectorAll('.fn-tab[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll('.fn-tab[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.fn-panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + activeTab));
      });
    });

    document.querySelectorAll('.fn-tab[data-sfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.dataset.sfilter;
        document.querySelectorAll('.fn-tab[data-sfilter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderSessions();
      });
    });

    document.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-session]');
      if (openBtn) {
        e.preventDefault();
        openSessionDrawer(openBtn.getAttribute('data-open-session'));
        return;
      }
      const recBtn = e.target.closest('[data-send-recovery]');
      if (recBtn) {
        e.preventDefault();
        sendRecoveryEmail(recBtn.getAttribute('data-send-recovery'));
      }
    });
  }

  function readyDeps() {
    return typeof AdminShell !== 'undefined' && typeof CP !== 'undefined' && CP && typeof CP.sb === 'function';
  }
  function waitReady(ms) {
    return new Promise((res, rej) => {
      const start = Date.now();
      (function tick() {
        if (readyDeps()) return res();
        if (Date.now() - start > ms) return rej(new Error('Admin tools failed to load.'));
        setTimeout(tick, 80);
      })();
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try { await waitReady(8000); }
    catch (e) {
      document.getElementById('fn-sessions-list').innerHTML =
        '<div class="empty"><h3>Could not load admin tools</h3><p>' + String(e.message || e) + '</p></div>';
      return;
    }
    const ok = await AdminShell.requireAdmin();
    if (!ok) return;

    bindEvents();
    AdminShell.on('refresh', loadAll);
    await populatePropertyDropdown();
    await loadAll();
    connectRealtime();
  });
})();
