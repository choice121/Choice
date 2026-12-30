(function(){
  'use strict';
  // I-410: Inline scripts run before deferred scripts. window.AdminShell is
  // undefined at this point, so the previous early-return left the page
  // spinning forever. Use the same waitReady pattern as the working pages.
  function readyDeps(){ return window.AdminShell && window.CP && CP.Applications && CP.Auth; }
  function waitReady(ms){
    return new Promise((res,rej)=>{
      const start=Date.now();
      (function tick(){
        if(readyDeps()) return res();
        if(Date.now()-start>ms) return rej(new Error('Admin tools failed to load.'));
        setTimeout(tick,80);
      })();
    });
  }
  let S; // assigned after waitReady resolves

  let _allData=[], _status='all', _search='', _payFilter='', _householdFilter='', _debounce;
  // Bulk-selection state. Set of application UUIDs (db id) currently checked.
  // Cleared whenever loadApps() runs so stale selections never linger after
  // a filter / search change.
  const _selected = new Set();
  const _detailState = new Map();
  const _ssnTimers = new Map();

  // ───── URL pre-seed (so dashboard deep-links with ?status=… or ?pay=… work) ─────
  try {
    const usp = new URLSearchParams(location.search);
    if(usp.get('status')) _status = usp.get('status');
    if(usp.get('pay')) _payFilter = usp.get('pay');
    if(usp.get('household')) _householdFilter = usp.get('household');
  } catch{}

  function fmtDate(d){ if(!d) return '—'; try{ return new Date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); }catch{ return d; } }
  function fmtMoney(v){ if(v==null||v==='') return '—'; return '$' + Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}); }
  function avatar(app){
    const initials = S.initials(app.first_name, app.last_name);
    const seed = app.email || (app.first_name||'') + (app.last_name||'');
    return `<div class="avatar" style="background:${S.avatarColor(seed)}">${S.esc(initials)}</div>`;
  }

  function statusBadge(s){
    const m={pending:'b-pending',under_review:'b-under_review',additional_info_required:'b-additional_info_required',conditionally_approved:'b-waitlisted',approved:'b-approved',denied:'b-denied',waitlisted:'b-waitlisted',withdrawn:'b-withdrawn',archived:'b-archived'};
    const l={pending:'Pending',under_review:'Under Review',additional_info_required:'Additional Info Required',conditionally_approved:'Conditionally Approved',approved:'Approved',denied:'Not Approved',waitlisted:'Waitlisted',withdrawn:'Withdrawn',archived:'Archived'};
    return `<span class="badge ${m[s]||'b-pending'}">${S.esc(l[s]||s||'—')}</span>`;
  }
  function formatManualMethod(method, other){
    const m = String(method || '').trim();
    if(!m) return '';
    if(m === 'Other' && other && String(other).trim()) return 'Other (' + String(other).trim() + ')';
    return m;
  }
  function payBadge(app){
    const s = typeof app === 'string' ? app : String(app?.payment_status || 'unpaid').toLowerCase();
    const m = { paid:'b-paid', unpaid:'b-unpaid', waived:'b-waived', refunded:'b-refunded' };
    const l = { paid:'Fee paid', unpaid:'Fee unpaid', waived:'Fee waived', refunded:'Refunded' };
    return `<span class="badge ${m[s]||'b-unpaid'}">${S.esc(l[s]||s||'—')}</span>`;
  }
  function leaseBadge(s){
    if(!s||s==='none') return '';
    const m={sent:'b-lease-sent',signed:'b-lease-signed',co_signed:'b-lease-signed',awaiting_co_sign:'b-lease-sent'};
    const l={sent:'Lease sent',signed:'Lease signed',co_signed:'Fully executed',awaiting_co_sign:'Awaiting co-sign',voided:'Voided',expired:'Expired'};
    return `<span class="badge ${m[s]||''}">${S.esc(l[s]||s)}</span>`;
  }

  function getRules(){
    return (window.CP && window.CP.HouseholdRules) || {
      normalizeApplicantType: (v, isPrim) => {
        if(isPrim) return 'primary';
        const r = String(v||'').toLowerCase().replace(/[\s-]+/g,'_');
        if(r.includes('guarantor')) return 'guarantor';
        if(r.includes('co_signer')||r.includes('cosigner')) return 'co_signer';
        return 'co_applicant';
      },
      normalizeSubmissionMethod: (v) => String(v||'').toLowerCase() === 'invited' ? 'invited' : 'primary_completed',
      isOccupyingRole: (t) => t === 'primary' || t === 'co_applicant',
      getRoleDisplayLabel: (t) => ({ primary:'Primary Applicant', guarantor:'Guarantor (Non-Occupying)', co_signer:'Co-Signer (Financial Support)', co_applicant:'Co-Applicant (Occupying Adult)' }[t] || 'Co-Applicant'),
      getShortRoleLabel: (t) => ({ primary:'Primary', guarantor:'Guarantor', co_signer:'Co-Signer', co_applicant:'Co-Applicant' }[t] || 'Co-Applicant'),
      getJurisdictionFeeNote: () => null,
      calculateHouseholdApplicationFee: (members = [], opts = {}) => {
        const list = Array.isArray(members) && members.length ? members : [{}];
        if(opts.creditApplied){
          return { totalFee: 0, standardFee: 0, feeBreakdown: [], occupyingAdultCount: Math.max(1, list.length), coApplicantCount: Math.max(0, list.length - 1), guarantorCount: 0, coSignerCount: 0, additionalCount: Math.max(0, list.length - 1), screenedAdultCount: list.length };
        }
        let total = 0;
        list.forEach(() => { total += 50; });
        return { totalFee: total, standardFee: total, feeBreakdown: [], occupyingAdultCount: Math.max(1, list.length), coApplicantCount: Math.max(0, list.length - 1), guarantorCount: 0, coSignerCount: 0, additionalCount: Math.max(0, list.length - 1), screenedAdultCount: list.length };
      },
      calculateHouseholdFinancials: (members = []) => {
        const tot = members.reduce((s, m) => s + numVal(m.monthly_income) + numVal(m.other_income), 0);
        return { primaryMonthlyIncome: tot, coApplicantMonthlyIncome: 0, householdMonthlyIncome: tot, guarantorMonthlyIncome: 0, coSignerMonthlyIncome: 0, totalFinancialSupport: tot, occupyingAdultCount: Math.max(1, members.length), guarantorCount: 0, coSignerCount: 0 };
      },
    };
  }

  function fmtFeeShort(v){
    const n = Number(v);
    if(!Number.isFinite(n)) return '$50';
    return Number.isInteger(n) ? ('$' + n.toLocaleString('en-US')) : ('$' + n.toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:2 }));
  }

  // ───── Render card ─────
  function renderCard(app){
    const name = ((app.first_name||'') + ' ' + (app.last_name||'')).trim() || '(no name)';
    const prop = app.property_address || app.property_id || '—';
    const isPaid = app.payment_status === 'paid';
    const isWaived = app.payment_status === 'waived';
    const isApproved = app.status === 'approved';
    const isDenied = app.status === 'denied';
    const isWaitlisted = app.status === 'waitlisted';
    const isArchived = app.status === 'archived';
    const hfRequested = !!app.holding_fee_requested;
    const hfPaid = !!app.holding_fee_paid;
    const occCoCount = app.occupying_adult_count != null
      ? Math.max(0, Number(app.occupying_adult_count) - 1)
      : Math.max(0, Number(app.co_applicant_count || (app.has_co_applicant ? 1 : 0)) - Number(app.guarantor_count || 0) - Number(app.co_signer_count || 0));
    const gCount = Number(app.guarantor_count || 0);
    const csCount = Number(app.co_signer_count || 0);
    const appFeeNum = app.application_fee != null ? Number(app.application_fee) : 50;

    const prefPrimary = formatManualMethod(app.primary_payment_method, app.primary_payment_method_other);
    const hasRecorded = app.payment_amount_collected || app.payment_amount_recorded || app.payment_method_confirmed || app.payment_method_recorded || app.payment_confirmed_at || app.payment_date;
    const txRefShort = app.payment_transaction_ref ? ` · Ref ${S.esc(app.payment_transaction_ref)}` : '';
    const recordedMethod = app.payment_method_confirmed || app.payment_method_recorded || '';
    const paidDate = app.payment_confirmed_at || app.payment_date;
    const paymentInfo = (isPaid && hasRecorded)
      ? `<span class="text-xs muted" style="font-variant-numeric:tabular-nums;">${fmtMoney(app.payment_amount_collected ?? app.payment_amount_recorded ?? appFeeNum)}${recordedMethod ? ' · ' + S.esc(recordedMethod) : ''}${txRefShort}${paidDate ? ' · ' + fmtDate(paidDate) : ''}</span>`
      : `<span class="text-xs muted" style="font-variant-numeric:tabular-nums;">${prefPrimary ? 'Pref: ' + S.esc(prefPrimary) + ' · ' : ''}Fee: ${fmtMoney(appFeeNum)}</span>`;

    const ds = `data-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}" data-name="${S.esc(name)}" data-status="${S.esc(app.status||'')}"`;

    const checked = _selected.has(app.id) ? 'checked' : '';
    return `<div class="app-card" id="card-${S.esc(app.id)}">
      <div class="app-card-header" data-action="toggle" ${ds}>
        <input type="checkbox" class="bulk-cb" data-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}" data-name="${S.esc(name)}" data-status="${S.esc(app.status||'')}" data-payment="${S.esc(app.payment_status||'')}" aria-label="Select ${S.esc(name)}" ${checked}>
        ${avatar(app)}
        <div class="app-info">
          <div class="app-id-row">
            <span>${S.esc(app.app_id||app.id)}</span>
            <span class="app-date">${fmtDate(app.created_at)}</span>
            ${occCoCount > 0 ? `<span class="badge b-co">${occCoCount > 1 ? '+' + occCoCount + ' Co-Apps' : '+1 Co-App'}</span>` : ''}
            ${gCount > 0 ? `<span class="badge b-co" style="background:rgba(124,58,237,.15);color:#c4b5fd">${gCount > 1 ? '+' + gCount + ' Guarantors' : '+1 Guarantor'}</span>` : ''}
            ${csCount > 0 ? `<span class="badge b-co" style="background:rgba(14,165,233,.15);color:#7dd3fc">${csCount > 1 ? '+' + csCount + ' Co-Signers' : '+1 Co-Signer'}</span>` : ''}
            ${appFeeNum > 50 ? `<span class="badge" style="background:rgba(37,99,235,.15);color:#93c5fd">Fee ${S.esc(fmtFeeShort(appFeeNum))}</span>` : ''}
            ${app.credit_applied_id ? '<span class="badge b-credit">Credit Applied</span>' : ''}
          </div>
          <div class="app-name">${S.esc(name)}</div>
          <div class="app-addr">${S.esc(prop)}</div>
          <div class="badges-row">
            ${statusBadge(app.status)}
            ${payBadge(app)}
            ${leaseBadge(app.lease_status)}
            ${hfPaid ? '<span class="badge b-approved">Property Held Exclusively</span>' : (hfRequested ? '<span class="badge b-pending">Reservation Offer Open</span>' : '')}
            ${app.last_contacted_at ? `<span class="badge b-contacted" title="Contacted by ${S.esc(app.last_contacted_by||'admin')}">Contacted ${S.esc(S.fmtRelative(app.last_contacted_at))}</span>` : ''}
            ${paymentInfo}
          </div>
        </div>
        <svg class="i chev" id="chev-${S.esc(app.id)}"><use href="#i-arrow"/></svg>
      </div>

      <div class="card-actions">
        ${!isArchived && !isApproved   ? `<button class="btn-act btn-approve"  data-action="status" data-set="approved"   ${ds}><svg class="i i-sm"><use href="#i-check"/></svg> Approve</button>` : ''}
        ${!isArchived && !isApproved && app.status!=='conditionally_approved' ? `<button class="btn-act btn-waitlist" data-action="cond-approve" ${ds} title="Grant conditional approval stating objective verification condition">Cond. Approve</button>` : ''}
        ${!isArchived && app.status!=='under_review' ? `<button class="btn-act btn-review" data-action="status" data-set="under_review" ${ds}><svg class="i i-sm"><use href="#i-clock"/></svg> Under Review</button>` : ''}
        ${!isArchived ? `<button class="btn-act btn-info-req" data-action="request-info" ${ds}>Request Info</button>` : ''}
        ${!isArchived && !isDenied     ? `<button class="btn-act btn-deny"     data-action="status" data-set="denied"     ${ds}><svg class="i i-sm"><use href="#i-x"/></svg> Not Approved</button>` : ''}
        ${!isArchived && !isWaitlisted ? `<button class="btn-act btn-waitlist" data-action="status" data-set="waitlisted" ${ds}><svg class="i i-sm"><use href="#i-clock"/></svg> Waitlist</button>` : ''}
        ${!isArchived && app.status!=='pending' ? `<button class="btn-act btn-pending" data-action="status" data-set="pending" ${ds}><svg class="i i-sm"><use href="#i-refresh"/></svg> Reset</button>` : ''}
        ${!isArchived ? `<button class="btn-act btn-archive" data-action="status" data-set="archived" ${ds} style="opacity:.7"><svg class="i i-sm"><use href="#i-trash"/></svg> Archive</button>` : `<button class="btn-act btn-pending" data-action="status" data-set="pending" ${ds}><svg class="i i-sm"><use href="#i-refresh"/></svg> Unarchive</button>`}

        ${!isPaid && !isWaived ? `<button class="btn-act btn-pay"   data-action="pay"   ${ds}><svg class="i i-sm"><use href="#i-card"/></svg> Mark paid</button>` : ''}
        ${isPaid                ? `<button class="btn-act btn-unpay" data-action="unpay" ${ds}><svg class="i i-sm"><use href="#i-refresh"/></svg> Mark unpaid</button>` : ''}
        ${isPaid                ? `<button class="btn-act btn-refund" data-action="refund" ${ds}>Refund</button>` : ''}
        ${!isWaived             ? `<button class="btn-act"           data-action="waive"  ${ds}>Waive</button>` : ''}

        ${isApproved && !hfRequested && !hfPaid ? `<button class="btn-act btn-hf-send"  data-action="hf-send" ${ds} title="Create property reservation offer (property remains open until payment is verified)"><svg class="i i-sm"><use href="#i-clock"/></svg> Create reservation offer</button>` : ''}
        ${isApproved && hfRequested && !hfPaid  ? `<button class="btn-act btn-hf-paid"  data-action="hf-paid" ${ds} title="Verify &amp; record reservation payment to hold property exclusively"><svg class="i i-sm"><use href="#i-card"/></svg> Verify reservation payment</button>` : ''}
        ${hfPaid                                ? `<button class="btn-act btn-hf-undo"  data-action="hf-undo" ${ds} title="Cancel / release verified property hold"><svg class="i i-sm"><use href="#i-refresh"/></svg> Release reservation hold</button>` : ''}
        ${isApproved && !isArchived             ? `<button class="btn-act btn-email" data-action="open-reservation" ${ds} title="Open Reservation Workflow, Tour ID Verification &amp; Admin SMS Templates">Reservation &amp; SMS</button>` : ''}

        ${!isArchived ? `<button class="btn-act" data-action="mark-contacted" ${ds} title="Record outreach timestamp"><svg class="i i-sm"><use href="#i-check"/></svg> ${app.last_contacted_at ? 'Contacted' : 'Mark contacted'}</button>` : ''}
        ${!isArchived ? `<button class="btn-act btn-email" data-action="review-summary" ${ds} title="Email full applicant summary for underwriting"><svg class="i i-sm"><use href="#i-mail"/></svg> Review summary</button>` : ''}
        <button class="btn-act btn-email" data-action="resend" ${ds} title="Resend any notification email"><svg class="i i-sm"><use href="#i-mail"/></svg> Send Email</button>
        ${!isArchived ? `<button class="btn-act" data-action="sms-dispatch" data-sms-app-id="${S.esc(app.app_id||app.id)}" data-sms-first-name="${S.esc(app.first_name||name.split(' ')[0])}" data-sms-address="${S.esc(app.property_address||prop)}" data-sms-phone="${S.esc(app.phone||'')}" data-sms-email="${S.esc(app.email||'')}" data-sms-method="${S.esc(app.primary_payment_method||'preferred method')}" data-sms-fee="${S.esc(String(appFeeNum))}" data-sms-sign-token="${S.esc(app.tenant_sign_token||'')}" data-sms-holding-paid="${hfPaid ? '1' : '0'}" data-sms-res-amount="${S.esc(String(app.holding_fee_amount||''))}" title="Prepare a stage-specific tenant text"><i class="fas fa-comment-sms" aria-hidden="true"></i> Quick SMS</button>` : ''}
        <button class="btn-act"           data-action="toggle" ${ds}>Details</button>
      </div>

      <div class="detail-panel" id="detail-${S.esc(app.id)}">
        <div id="detail-inner-${S.esc(app.id)}">
          <div class="muted text-sm">Loading details…</div>
        </div>
      </div>
    </div>`;
  }

  // ───── Render detail ─────
  function row(k,v){ return `<div class="detail-row"><span class="detail-key">${S.esc(k)}</span><span class="detail-val">${S.esc(String(v||'—'))}</span></div>`; }

  function numVal(v){
    if(v == null || v === '') return 0;
    const n = Number(String(v).replace(/[^0-9.-]/g,''));
    return Number.isFinite(n) ? n : 0;
  }

  function formatMaskedSsn(last4, fallback){
    const clean = String(last4 || '').replace(/\D/g,'').slice(-4) || String(fallback || '').replace(/\D/g,'').slice(-4);
    return clean ? ('•••-••-' + clean) : '—';
  }

  function renderApplicantPane(app, person, idx, isActive, docCount, feeLine){
    const rules = getRules();
    const fullName = ((person.first_name||'') + ' ' + (person.last_name||'')).trim() || 'Applicant';
    const roleType = rules.normalizeApplicantType(person.applicant_type || person.role, !!person.is_primary);
    const isSupporter = !rules.isOccupyingRole(roleType);
    const roleLabel = rules.getRoleDisplayLabel(roleType, 'en');
    const subMethod = person.is_primary ? 'primary_completed' : rules.normalizeSubmissionMethod(person.submission_method);
    const infoCompleted = person.info_completed !== false;
    const last4 = String(person.ssn_last4 || '').replace(/\D/g,'').slice(-4);
    const slotId = person.id ? String(person.id) : ('legacy-' + app.id + '-' + idx);
    const maskedSsn = formatMaskedSsn(last4, person.is_primary ? app.ssn : app.co_applicant_ssn);
    const canReveal = !!person.id && !String(person.id).startsWith('legacy-');
    const consented = person.is_primary ? true : !!person.screening_consent;

    const methodBadge = person.is_primary
      ? `<span class="badge">Primary Completed</span>`
      : (subMethod === 'invited'
          ? (infoCompleted
              ? `<span class="badge b-approved">Private Link · Self-Completed${person.info_completed_at ? ' · ' + fmtDate(person.info_completed_at) : ''}</span>`
              : `<span class="badge b-pending">Private Link · Invited (Awaiting Info)</span>`)
          : `<span class="badge">${consented ? 'Completed &amp; Authorized by Primary' : 'Primary Completed'}</span>`);

    const feeAmount = feeLine ? Number(feeLine.fee) : Number(person.screening_fee_amount ?? 50);
    const feeBadge = `<span class="badge" style="background:var(--surface-2)">Fee: ${S.esc(fmtFeeShort(feeAmount))}${feeAmount === 0 ? ' (Free / Credit)' : ''}</span>`;
    const memberPayBadge = '';

    const docBadge = `<span class="badge" style="background:var(--surface-2)">Docs: ${docCount || 0}</span>`;

    const consentBlock = person.is_primary
      ? `<span class="badge b-approved">✓ Primary Screening Consent</span>`
      : (consented
          ? `<span class="badge b-approved">✓ ${subMethod === 'primary_completed' ? 'Authorized (by Primary)' : 'Consented'}${person.screening_consent_timestamp ? ' · ' + fmtDate(person.screening_consent_timestamp) : ''}</span>`
          : `<span class="badge b-pending">Pending Consent</span>
             <button class="btn-act btn-email" data-action="send-consent" data-db-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}" data-applicant-id="${canReveal ? S.esc(person.id) : ''}" data-email="${S.esc(person.email||'')}">${subMethod === 'invited' && !infoCompleted ? 'Resend Private Invite Link' : 'Send Consent Link'}</button>`);

    const roleControl = (!person.is_primary && canReveal)
      ? `<label style="display:inline-flex;align-items:center;gap:6px;font-size:.74rem;color:var(--muted)">
           <span>Role:</span>
           <select class="role-change-select" data-action="change-role" data-db-id="${S.esc(app.id)}" data-applicant-id="${S.esc(person.id)}" data-prev-role="${S.esc(roleType)}" style="font-size:.76rem;padding:4px 8px;border-radius:6px;border:1px solid var(--border);background:var(--surface-2);color:var(--text)">
             <option value="co_applicant" ${roleType==='co_applicant'?'selected':''}>Co-Applicant (Occupying)</option>
             <option value="guarantor" ${roleType==='guarantor'?'selected':''}>Guarantor (Non-Occupying)</option>
             <option value="co_signer" ${roleType==='co_signer'?'selected':''}>Co-Signer (Financial Support)</option>
           </select>
         </label>`
      : '';

    const personalSection = `
        <div class="detail-section">
          <div class="detail-section-title">Personal &amp; Identity</div>
          <div class="detail-grid">
            ${row('Email', person.email)}
            ${row('Phone', person.phone)}
            ${row('DOB', person.dob)}
            <div class="detail-row">
              <span class="detail-key">SSN (Last 4)</span>
              <span class="detail-val">
                <div class="ssn-inline" id="ssn-slot-${S.esc(slotId)}" data-masked="${S.esc(maskedSsn)}">
                  <span class="ssn-code">${S.esc(last4 ? maskedSsn : (person.government_id_type ? ('Alt ID (' + person.government_id_type + ')') : maskedSsn))}</span>
                </div>
              </span>
            </div>
            ${row('Gov ID type', person.government_id_type)}
            ${row('Gov ID #', person.government_id_number)}
            ${isSupporter ? '' : row('Ever evicted', person.ever_evicted ? 'Yes' : 'No')}
          </div>
        </div>`;

    const hStatus = String(person.housing_status || '').trim();
    const rentKey = hStatus === 'Mortgage'
      ? 'Current mortgage'
      : (hStatus === 'Living with Family' || hStatus === 'Family')
        ? 'Housing contribution'
        : hStatus === 'Other' ? 'Housing cost' : 'Current rent';
    const llNameKey = hStatus === 'Mortgage'
      ? 'Lender / servicer'
      : (hStatus === 'Living with Family' || hStatus === 'Family')
        ? 'Host / family'
        : hStatus === 'Other' ? 'Property contact' : 'Current landlord';
    const llPhoneKey = hStatus === 'Mortgage'
      ? 'Lender phone'
      : (hStatus === 'Living with Family' || hStatus === 'Family')
        ? 'Host phone'
        : hStatus === 'Other' ? 'Contact phone' : 'Landlord phone';

    const residenceSection = isSupporter
      ? `
        <div class="detail-section">
          <div class="detail-section-title">Residential Address &amp; Housing Status (Non-Occupying ${S.esc(rules.getShortRoleLabel(roleType))})</div>
          <div class="detail-grid">
            ${row('Residential address', person.current_address)}
            ${row('Housing status', person.housing_status)}
            ${row('Years / duration at address', person.residency_duration)}
            ${row('Occupancy status', 'Non-occupying financial support')}
          </div>
        </div>`
      : `
        <div class="detail-section">
          <div class="detail-section-title">Residence History</div>
          <div class="detail-grid">
            ${person.housing_status ? row('Housing status', person.housing_status) : ''}
            ${row('Current address', person.current_address)}
            ${row('Duration', person.residency_duration)}
            ${hStatus === 'Own' ? '' : row(rentKey, person.current_rent_amount)}
            ${row('Reason leaving', person.reason_for_leaving)}
            ${hStatus === 'Own' ? '' : row(llNameKey, person.current_landlord_name)}
            ${hStatus === 'Own' ? '' : row(llPhoneKey, person.landlord_phone)}
            ${row('Prior address', person.previous_address)}
            ${row('Prior duration', person.previous_residency_duration)}
            ${row('Prior landlord', person.previous_landlord_name)}
            ${row('Prior landlord ph.', person.previous_landlord_phone)}
          </div>
        </div>`;

    const empSt = String(person.employment_status || '').trim();
    const empKey = empSt === 'Self-employed' || empSt === 'Self-Employed'
      ? 'Business name'
      : empSt === 'Retired' ? 'Pension / retirement'
      : empSt === 'Student' ? 'School / institution' : 'Employer';
    const empAddrKey = empSt === 'Self-employed' || empSt === 'Self-Employed'
      ? 'Business address'
      : empSt === 'Student' ? 'Institution address' : 'Employer address';
    const jobKey = empSt === 'Self-employed' || empSt === 'Self-Employed'
      ? 'Role / occupation'
      : empSt === 'Retired' ? 'Former title'
      : empSt === 'Student' ? 'Program / field' : 'Job title';

    const hasMonthlyIncome = person.monthly_income !== null && person.monthly_income !== undefined && person.monthly_income !== '';
    const hasOtherIncome = person.other_income !== null && person.other_income !== undefined && person.other_income !== '' && Number(person.other_income) > 0;
    const personTotalIncome = numVal(person.monthly_income) + numVal(person.other_income);
    const employmentSection = `
        <div class="detail-section">
          <div class="detail-section-title">Employment &amp; ${isSupporter ? 'Financial Capacity' : 'Income'}</div>
          <div class="detail-grid">
            ${row('Status', person.employment_status)}
            ${row(empKey, person.employer)}
            ${row(empAddrKey, person.employer_address)}
            ${row(jobKey, person.job_title)}
            ${row('Start date', person.employment_start_date)}
            ${row('Duration', person.employment_duration)}
            ${row('Supervisor', person.supervisor_name)}
            ${row('Supervisor ph.', person.supervisor_phone)}
            ${row('Monthly income', hasMonthlyIncome ? fmtMoney(person.monthly_income) : '—')}
            ${row('Other income', hasOtherIncome ? fmtMoney(person.other_income) : '—')}
            ${isSupporter ? row('Total supporter capacity / mo', personTotalIncome ? fmtMoney(personTotalIncome) : '—') : ''}
            ${isSupporter && person.financial_support_notes ? row('Financial support notes', person.financial_support_notes) : ''}
          </div>
        </div>`;

    const disclosuresSection = `
        <div class="detail-section">
          <div class="detail-section-title">Background Disclosures</div>
          <div class="detail-grid">
            ${row('Bankruptcy', person.has_bankruptcy ? 'Yes — ' + (person.bankruptcy_explanation||'') : 'No')}
            ${row('Criminal history', person.has_criminal_history ? 'Yes — ' + (person.criminal_history_explanation||'') : 'No')}
            ${roleType === 'guarantor' ? '' : row('Evicted', person.ever_evicted ? 'Yes' : 'No')}
          </div>
        </div>`;

    const referencesSection = `
        <div class="detail-section">
          <div class="detail-section-title">References &amp; Emergency Contact</div>
          <div class="detail-grid">
            ${row('Reference 1', person.reference_1_name ? (person.reference_1_name + (person.reference_1_relationship ? ' (' + person.reference_1_relationship + ')' : '') + ' — ' + (person.reference_1_phone||'')) : '—')}
            ${row('Reference 2', person.reference_2_name ? (person.reference_2_name + (person.reference_2_relationship ? ' (' + person.reference_2_relationship + ')' : '') + ' — ' + (person.reference_2_phone||'')) : '—')}
            ${row('Emergency contact', person.emergency_contact_name ? (person.emergency_contact_name + ' (' + (person.emergency_contact_relationship||'') + ') ' + (person.emergency_contact_phone||'')) : '—')}
          </div>
        </div>`;

    return `
      <div class="app-tab-pane ${isActive ? 'active' : ''}" data-pane-app="${S.esc(app.id)}" data-pane-idx="${idx}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;background:var(--surface-1);border:1px solid var(--border);border-radius:var(--r-md);margin-bottom:12px">
          <div>
            <div style="font-weight:700;font-size:.9rem">${S.esc(fullName)}</div>
            <div class="text-xs muted">${S.esc(roleLabel)} · ${S.esc(person.email||'—')}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${methodBadge}
            ${feeBadge}
            ${memberPayBadge}
            ${docBadge}
            ${consentBlock}
            ${roleControl}
          </div>
        </div>
        ${personalSection}
        ${residenceSection}
        ${employmentSection}
        ${disclosuresSection}
        ${referencesSection}
      </div>`;
  }

  async function listAllAppStorageFiles(appId){
    if(!appId) return [];
    const sb = CP.sb();
    const prefixes = [
      appId,
      appId + '/applicant_upload',
      appId + '/government_id',
      appId + '/pay_stub',
      appId + '/bank_statement',
      appId + '/proof_of_income',
      appId + '/guarantor_support',
      appId + '/other',
    ];
    for(let i = 0; i <= 6; i++) prefixes.push(appId + '/applicant_' + i);

    const results = await Promise.all(prefixes.map(async (prefix) => {
      try {
        const { data, error } = await sb.storage.from('application-docs').list(prefix, { limit:50, sortBy:{ column:'created_at', order:'desc' } });
        if(error || !Array.isArray(data)) return [];
        return data
          .filter(f => f && f.name && f.id !== null && !/^\.empty/.test(f.name))
          .map(f => ({ name: f.name, storage_path: prefix + '/' + f.name, folder: prefix }));
      } catch(_) { return []; }
    }));
    const flat = [];
    const seen = new Set();
    results.flat().forEach(item => {
      if(!seen.has(item.storage_path)){
        seen.add(item.storage_path);
        flat.push(item);
      }
    });
    return flat;
  }

  function renderDocsListHtml(dbId, appId, docRows, storageFiles, applicants){
    const nameMap = {};
    (applicants || []).forEach(a => {
      if(a.id) nameMap[a.id] = ((a.first_name||'') + ' ' + (a.last_name||'')).trim() || (a.role || 'Applicant');
    });
    const parts = [];
    const seenPaths = new Set();

    (docRows || []).forEach(d => {
      if(d.storage_path) seenPaths.add(d.storage_path);
      const rev = d.review_status || 'pending';
      const revCls = rev === 'verified' ? 'b-approved' : (rev === 'rejected' ? 'b-denied' : 'b-pending');
      const ownerName = d.applicant_id && nameMap[d.applicant_id] ? nameMap[d.applicant_id] : (d.uploaded_by_email || 'Applicant');
      parts.push(`<div class="doc-review-row">
        <div class="doc-review-meta">
          <div style="font-weight:600;font-size:.8rem">${S.esc(d.original_file_name || d.doc_type || 'Document')}</div>
          <div class="text-xs muted">${S.esc((d.doc_type || 'document').replace(/_/g,' '))} · ${S.esc(ownerName)} · ${fmtDate(d.created_at)}</div>
        </div>
        <div class="doc-review-actions">
          <span class="badge ${revCls}">${S.esc(rev)}</span>
          ${rev !== 'verified' ? `<button class="btn-act btn-approve" data-action="review-doc" data-doc-id="${S.esc(d.id)}" data-review="verified" data-db-id="${S.esc(dbId)}">Verify</button>` : ''}
          ${rev !== 'rejected' ? `<button class="btn-act btn-deny" data-action="review-doc" data-doc-id="${S.esc(d.id)}" data-review="rejected" data-db-id="${S.esc(dbId)}">Reject</button>` : ''}
          <button class="btn-act" data-action="download-doc" data-path="${S.esc(d.storage_path)}" data-bucket="${S.esc(d.bucket || 'application-docs')}">Download</button>
        </div>
      </div>`);
    });

    (storageFiles || []).forEach(f => {
      const fullPath = f.storage_path || (appId + '/applicant_upload/' + f.name);
      if(seenPaths.has(fullPath)) return;
      parts.push(`<div class="doc-review-row">
        <div class="doc-review-meta">
          <div style="font-weight:600;font-size:.8rem">${S.esc(f.name||'—')}</div>
          <div class="text-xs muted">Storage attachment${f.folder && f.folder !== appId ? ' · ' + S.esc(f.folder.replace(appId + '/', '')) : ''}</div>
        </div>
        <div class="doc-review-actions">
          <button class="btn-act" data-action="download-doc" data-path="${S.esc(fullPath)}" data-bucket="application-docs">Download</button>
        </div>
      </div>`);
    });

    if(!parts.length) return '<span class="text-sm muted">No documents uploaded yet.</span>';
    return parts.join('');
  }

  function toDatetimeLocalVal(iso){
    try {
      const d = iso ? new Date(iso) : new Date(Date.now() + 48 * 3600 * 1000);
      if(isNaN(d.getTime())) return '';
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch { return ''; }
  }

  function buildAdminSmsTemplates(app, resState){
    const appId = app.app_id || app.id || '';
    const firstName = (app.first_name || '').trim() || 'there';
    const address = app.property_address || 'your property';
    const res = resState?.reservation || null;
    const ledger = resState?.ledger || {};
    const prop = resState?.property || null;
    const portalUrl = `${window.location.origin}/tenant/portal.html?app_id=${encodeURIComponent(appId)}`;

    const rawAmt = res?.amount ?? app.holding_fee_amount ?? prop?.default_reservation_amount;
    const amtNum = rawAmt != null && Number(rawAmt) > 0 ? Number(rawAmt) : null;
    const amtText = amtNum != null ? fmtMoney(amtNum) : '[Reservation Amount — Confirm Terms First]';
    const dueText = res?.payment_due_at ? new Date(res.payment_due_at).toLocaleString('en-US', { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' }) : '[Payment Deadline — Confirm Terms First]';
    const instructionsText = (res?.payment_instructions || '').trim() || 'Coordinate direct payment routing with your Choice Properties leasing coordinator.';
    const refundText = (res?.refund_policy || '').trim() || '100% credited toward move-in upon lease execution; 100% fully refundable anytime prior to lease signing.';
    const cancelText = (res?.cancellation_terms || '').trim() || '100% refundable if you choose not to proceed before lease execution; notify Choice Properties in writing.';
    const effHoldHrs = res?.holding_period_hours ?? prop?.default_holding_period_hours ?? null;
    const expText = (res?.expiration_policy || '').trim() || (effHoldHrs ? `Holding window (${effHoldHrs}h) begins once payment is verified.` : 'Holding window begins once payment is verified per your written reservation terms.');

    const isVerified = Boolean(
      ledger.is_payment_verified ||
      app.holding_fee_paid === true ||
      (res && ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(String(res.status || '')))
    );

    const verifiedAmtText = ledger.reservation_collected > 0 ? fmtMoney(ledger.reservation_collected) : amtText;
    const remainingText = ledger.remaining_move_in_balance != null
      ? fmtMoney(ledger.remaining_move_in_balance)
      : 'calculated after move-in schedule is finalized';
    const nextStepText = res?.viewing_scheduled_at
      ? `Your property tour is scheduled for ${new Date(res.viewing_scheduled_at).toLocaleString('en-US', { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' })}.`
      : 'Our Choice Properties team is coordinating your property tour and preparing your Residential Lease Agreement.';

    const tourLine = res?.viewing_scheduled_at
      ? `\nScheduled Tour Window: ${new Date(res.viewing_scheduled_at).toLocaleString('en-US', { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' })}\n`
      : '\nPlease let us know your preferred tour date and time window.\n';

    return {
      isPaymentVerified: isVerified,
      hasConfiguredOffer: Boolean(res && amtNum != null),
      renderedTerms: {
        amount: amtNum,
        payment_due_at: res?.payment_due_at || null,
        holding_period_hours: res?.holding_period_hours || null,
        viewing_period_hours: res?.viewing_period_hours || null,
        is_payment_verified: isVerified,
      },
      templates: {
        approval_instructions: {
          key: 'approval_instructions',
          label: 'Application Approved – Reservation Instructions',
          locked: false,
          body:
            `Hello ${firstName}, congratulations! Your rental application for ${address} (Ref: ${appId}) has been approved by Choice Properties.\n\n` +
            `Important: This property is NOT reserved yet and remains open to other applicants until your reservation payment is verified and recorded by Choice Properties.\n\n` +
            `Reservation Terms:\n` +
            `• Reservation Amount: ${amtText}\n` +
            `• Payment Due By: ${dueText}\n` +
            `• Payment Instructions: ${instructionsText}\n` +
            `• Refund Policy: ${refundText}\n` +
            `• Cancellation Terms: ${cancelText}\n` +
            `• Expiration Policy: ${expText}\n\n` +
            `100% of your verified reservation deposit is credited toward your move-in balance. Reply here or view your portal: ${portalUrl}`,
        },
        reservation_confirmed: {
          key: 'reservation_confirmed',
          label: 'Reservation Confirmed – Property Secured',
          locked: !isVerified,
          body:
            `Hello ${firstName}, Choice Properties has verified and recorded your reservation payment of ${verifiedAmtText} for ${address} (Ref: ${appId}).\n\n` +
            `This home is now placed on exclusive hold for you with Choice Properties. 100% of your reservation deposit (${verifiedAmtText}) is credited toward your move-in balance (remaining move-in balance due: ${remainingText}).\n\n` +
            `Next Steps: ${nextStepText}\n` +
            `View your receipt and live status in your portal: ${portalUrl}`,
        },
        tour_scheduling: {
          key: 'tour_scheduling',
          label: 'Property Tour – Scheduling Instructions',
          locked: false,
          body:
            `Hello ${firstName}, Choice Properties is ready to schedule your property tour for ${address} (Ref: ${appId}).` +
            `${tourLine}\n` +
            `Tour Verification Policy: Valid Government-issued photo ID is required for all tour attendees and will be verified by our leasing coordinator at check-in.\n\n` +
            `Reply directly to this text message to confirm your tour window and attendees.`,
        },
      },
    };
  }

  function renderReservationWorkflowHtml(app, resState){
    if(app.status !== 'approved') return '';
    const dbId = String(app.id);
    const appId = String(app.app_id || app.id);
    const res = resState?.reservation || null;
    const prop = resState?.property || null;
    const ledger = resState?.ledger || {};
    const hold = resState?.property_active_hold || null;
    const verifications = Array.isArray(resState?.tour_verifications) ? resState.tour_verifications : [];
    const resStatus = res?.status || 'none';
    const isVerified = Boolean(
      ledger.is_payment_verified ||
      app.holding_fee_paid === true ||
      ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus)
    );
    const isOpenHold = ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending'].includes(resStatus);
    const isConflictingHold = Boolean(hold && hold.app_id && hold.app_id !== appId);

    const statusMeta = ({
      none:              { cls:'b-res-none',      label:'No Reservation Offer Yet' },
      offered:           { cls:'b-res-open',      label:'Unverified Offer · Property NOT Held' },
      payment_verified:  { cls:'b-res-held',      label:'Payment Verified · Property Exclusively Held' },
      viewing_scheduled: { cls:'b-res-held',      label:'Tour Scheduled · Property Held' },
      viewed:            { cls:'b-res-held',      label:'Tour Completed · Property Held' },
      lease_pending:     { cls:'b-res-held',      label:'Lease Pending · Property Held' },
      completed:         { cls:'b-approved',      label:'Completed & Credited to Lease' },
      cancelled:         { cls:'b-res-cancelled', label:'Cancelled / Released' },
      expired:           { cls:'b-res-cancelled', label:'Expired' },
    })[resStatus] || { cls:'b-res-none', label:resStatus };

    const defaultAmt = res?.amount ?? app.holding_fee_amount ?? prop?.default_reservation_amount ?? '';
    const defaultDue = toDatetimeLocalVal(res?.payment_due_at || app.holding_fee_due_date);
    const defaultTourDt = toDatetimeLocalVal(res?.viewing_scheduled_at || new Date(Date.now() + 24 * 3600 * 1000).toISOString());
    const applicantFullName = ((app.first_name || '') + ' ' + (app.last_name || '')).trim();
    const methods = ['Cash App', 'Venmo', 'PayPal', 'Apple Pay', 'Chime', 'Debit / Credit Card', 'Bank Transfer / ACH', 'Money Order / Check'];
    const preMethod = res?.payment_method || app.holding_fee_payment_method || 'Cash App';

    return `
      <div class="res-panel" id="res-panel-${S.esc(dbId)}">
        <div class="res-header">
          <div>
            <div class="res-title">Property Reservation, Credit Ledger &amp; Tour ID Verification</div>
            <div class="res-sub">
              Property Status: <strong>${S.esc(prop?.status || '—')}</strong>
              ${prop?.default_reservation_amount ? ` · Property Default Hold: <strong>${fmtMoney(prop.default_reservation_amount)}</strong>` : ' · No preset deposit amount (configure per property)'}
              ${prop?.default_holding_period_hours ? ` · Default Validity: <strong>${prop.default_holding_period_hours}h hold${prop?.default_viewing_period_hours ? ` / ${prop.default_viewing_period_hours}h view` : ''}</strong>` : ' · Flexible validity (admin-set)'}
            </div>
          </div>
          <div class="res-badge-row">
            <span class="badge ${statusMeta.cls}">${S.esc(statusMeta.label)}</span>
            <button type="button" class="btn-act" data-action="res-refresh" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Refresh</button>
          </div>
        </div>

        ${isConflictingHold ? `
          <div class="pay-detail-alert pay-detail-alert--fail">
            <strong>Active Verified Hold on Another Application:</strong> Application <strong style="font-family:monospace">${S.esc(hold.app_id)}</strong> currently holds this property (${S.esc(hold.status)}) until ${fmtDate(hold.hold_expires_at)}. Only one verified hold is permitted per property.
          </div>` : ''}

        ${resStatus === 'offered' && !isVerified ? `
          <div class="pay-detail-alert pay-detail-alert--verify">
            <strong>Property Remains Open:</strong> An offer of <strong>${fmtMoney(res.amount)}</strong> is awaiting verified payment (due ${res.payment_due_at ? new Date(res.payment_due_at).toLocaleString() : '—'}). Payment proof alone does NOT reserve or pause this property until an admin verifies and records payment below.
          </div>` : ''}

        ${isVerified ? `
          <div class="pay-detail-alert pay-detail-alert--info" style="background:rgba(34,197,94,.09);border-color:rgba(34,197,94,.3);color:#86efac">
            <strong>Verified Payment Recorded (${fmtMoney(res?.amount ?? app.holding_fee_amount)}):</strong>
            ${S.esc(res?.payment_method || app.holding_fee_payment_method || 'Verified')} · Ref: <strong style="font-family:monospace">${S.esc(res?.transaction_ref || app.holding_fee_transaction_ref || '—')}</strong>
            ${res?.hold_expires_at ? ` · Hold until ${new Date(res.hold_expires_at).toLocaleString()}` : ''}
            ${res?.verified_by_email ? ` · Verified by ${S.esc(res.verified_by_email)}` : ''}
          </div>` : ''}

        <div class="res-subbox">
          <div class="res-subbox-title">
            <span>Financial &amp; Move-In Credit Ledger (100% Move-In Credit · Zero Deposit Alteration)</span>
          </div>
          <div class="res-ledger">
            <div class="res-ledger-cell"><div class="k">Monthly Rent</div><div class="v">${fmtMoney(ledger.monthly_rent ?? app.monthly_rent)}</div></div>
            <div class="res-ledger-cell"><div class="k">Security Deposit (Unchanged)</div><div class="v">${fmtMoney(ledger.security_deposit ?? app.security_deposit)}</div></div>
            <div class="res-ledger-cell"><div class="k">Gross Move-In Costs</div><div class="v">${ledger.gross_move_in != null ? fmtMoney(ledger.gross_move_in) : 'Pending'}</div></div>
            <div class="res-ledger-cell"><div class="k">Reservation Collected</div><div class="v">${isVerified ? fmtMoney(ledger.reservation_collected) : '$0.00'}</div></div>
            <div class="res-ledger-cell is-credit"><div class="k">100% Move-In Credit</div><div class="v">${isVerified ? ('-' + fmtMoney(ledger.credited_toward_move_in)) : '$0.00'}</div></div>
            <div class="res-ledger-cell"><div class="k">Remaining Move-In Balance</div><div class="v">${ledger.remaining_move_in_balance != null ? fmtMoney(ledger.remaining_move_in_balance) : '—'}</div></div>
          </div>
        </div>

        ${!isVerified ? `
        <div class="res-subbox">
          <div class="res-subbox-title"><span>Step 1 · Create or Update Reservation Offer (Does Not Hold Property)</span></div>
          <div class="res-form-grid">
            <div class="res-field">
              <label for="res-amt-${S.esc(dbId)}">Reservation Amount ($) *</label>
              <input id="res-amt-${S.esc(dbId)}" type="number" step="0.01" min="1" value="${S.esc(defaultAmt !== '' ? String(defaultAmt) : '')}" placeholder="Enter property reservation amount">
            </div>
            <div class="res-field">
              <label for="res-due-${S.esc(dbId)}">Payment Deadline *</label>
              <input id="res-due-${S.esc(dbId)}" type="datetime-local" value="${S.esc(defaultDue)}">
            </div>
            <div class="res-field">
              <label for="res-hold-hrs-${S.esc(dbId)}">Holding Period (hours, admin-set)</label>
              <input id="res-hold-hrs-${S.esc(dbId)}" type="number" min="1" value="${S.esc(res?.holding_period_hours ?? prop?.default_holding_period_hours ?? '') !== '' ? String(res?.holding_period_hours ?? prop?.default_holding_period_hours) : ''}" placeholder="e.g. 48 or 168 (flexible)">
            </div>
            <div class="res-field">
              <label for="res-view-hrs-${S.esc(dbId)}">Viewing Period (hours, admin-set)</label>
              <input id="res-view-hrs-${S.esc(dbId)}" type="number" min="1" value="${S.esc(res?.viewing_period_hours ?? prop?.default_viewing_period_hours ?? '') !== '' ? String(res?.viewing_period_hours ?? prop?.default_viewing_period_hours) : ''}" placeholder="e.g. 48 (optional)">
            </div>
            <div class="res-field res-field-full">
              <label for="res-instr-${S.esc(dbId)}">Payment Instructions (Shown in Portal &amp; SMS)</label>
              <textarea id="res-instr-${S.esc(dbId)}" placeholder="e.g. Coordinate Cash App / ACH payment instructions directly with Choice Properties leasing coordinator.">${S.esc(res?.payment_instructions || '')}</textarea>
            </div>
            <div class="res-field">
              <label for="res-refund-pol-${S.esc(dbId)}">Documented Refund Policy</label>
              <textarea id="res-refund-pol-${S.esc(dbId)}" placeholder="e.g. 100% credited to move-in; 100% refundable anytime prior to lease signing.">${S.esc(res?.refund_policy || '')}</textarea>
            </div>
            <div class="res-field">
              <label for="res-cancel-pol-${S.esc(dbId)}">Documented Cancellation Terms</label>
              <textarea id="res-cancel-pol-${S.esc(dbId)}" placeholder="e.g. 100% refundable upon written cancellation prior to lease execution.">${S.esc(res?.cancellation_terms || '')}</textarea>
            </div>
            <div class="res-field res-field-full">
              <label for="res-exp-pol-${S.esc(dbId)}">Documented Expiration Policy</label>
              <textarea id="res-exp-pol-${S.esc(dbId)}" placeholder="e.g. Offer expires automatically if payment is not verified by deadline.">${S.esc(res?.expiration_policy || '')}</textarea>
            </div>
          </div>
          <label class="res-check-inline">
            <input type="checkbox" id="res-save-def-${S.esc(dbId)}">
            <span>Save amount, validity hours &amp; terms as default for this property</span>
          </label>
          <div class="res-actions-row">
            <button type="button" class="btn-act btn-email" data-action="res-save-offer" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">${resStatus === 'offered' ? 'Update Reservation Offer' : 'Create Reservation Offer'}</button>
          </div>
        </div>` : ''}

        ${resStatus === 'offered' ? `
        <div class="res-subbox">
          <div class="res-subbox-title"><span>Step 2 · Verify &amp; Record Reservation Payment (Locks Property Exclusively)</span></div>
          <div class="res-form-grid">
            <div class="res-field">
              <label for="res-ver-amt-${S.esc(dbId)}">Verified Amount ($)</label>
              <input id="res-ver-amt-${S.esc(dbId)}" type="number" step="0.01" min="1" value="${S.esc(String(res.amount))}">
            </div>
            <div class="res-field">
              <label for="res-ver-method-${S.esc(dbId)}">Payment Method *</label>
              <select id="res-ver-method-${S.esc(dbId)}">
                ${methods.map(m => `<option value="${S.esc(m)}" ${preMethod===m?'selected':''}>${S.esc(m)}</option>`).join('')}
              </select>
            </div>
            <div class="res-field">
              <label for="res-ver-ref-${S.esc(dbId)}">Transaction / Verification Ref *</label>
              <input id="res-ver-ref-${S.esc(dbId)}" type="text" placeholder="e.g. TXN-884219">
            </div>
            <div class="res-field">
              <label for="res-ver-proof-${S.esc(dbId)}">Payment Proof URL (Optional)</label>
              <input id="res-ver-proof-${S.esc(dbId)}" type="url" placeholder="https://...">
            </div>
          </div>
          <label class="res-check-inline">
            <input type="checkbox" id="res-ver-email-${S.esc(dbId)}" checked>
            <span>Send Reservation Payment Confirmed email + receipt to applicant</span>
          </label>
          <div class="res-actions-row">
            <button type="button" class="btn-act btn-approve" data-action="res-verify-payment" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Verify Payment &amp; Place Property on Hold</button>
          </div>
        </div>` : ''}

        ${isVerified ? `
        <div class="res-subbox">
          <div class="res-subbox-title">
            <span>Step 3 · Property Tour Scheduling &amp; Attendee Government ID Verification</span>
            <span class="badge ${res?.viewing_status === 'completed' ? 'b-approved' : 'b-pending'}">Tour: ${S.esc(res?.viewing_status || 'pending')}</span>
          </div>
          <div class="res-form-grid">
            <div class="res-field">
              <label for="res-tour-dt-${S.esc(dbId)}">Scheduled Tour Date/Time</label>
              <input id="res-tour-dt-${S.esc(dbId)}" type="datetime-local" value="${S.esc(defaultTourDt)}">
            </div>
            <div class="res-field">
              <label for="res-tour-notes-${S.esc(dbId)}">Tour Coordination Notes</label>
              <input id="res-tour-notes-${S.esc(dbId)}" type="text" value="${S.esc(res?.viewing_notes || '')}" placeholder="e.g. Meet Choice Properties coordinator at front door">
            </div>
          </div>
          <div class="res-actions-row">
            <button type="button" class="btn-act btn-email" data-action="res-schedule-tour" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">${res?.viewing_scheduled_at ? 'Update Tour Schedule' : 'Schedule Property Tour'}</button>
          </div>

          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
            <div class="res-subbox-title"><span>Tour Attendee Government ID Verification (Required Before Completing Tour)</span></div>
            <div class="res-form-grid">
              <div class="res-field">
                <label for="idv-name-${S.esc(dbId)}">Attendee Full Name *</label>
                <input id="idv-name-${S.esc(dbId)}" type="text" value="${S.esc(applicantFullName)}">
              </div>
              <div class="res-field">
                <label for="idv-email-${S.esc(dbId)}">Attendee Email</label>
                <input id="idv-email-${S.esc(dbId)}" type="email" value="${S.esc(app.email || '')}">
              </div>
              <div class="res-field">
                <label for="idv-phone-${S.esc(dbId)}">Attendee Phone</label>
                <input id="idv-phone-${S.esc(dbId)}" type="tel" value="${S.esc(app.phone || '')}">
              </div>
              <div class="res-field">
                <label for="idv-type-${S.esc(dbId)}">Government ID Type *</label>
                <select id="idv-type-${S.esc(dbId)}">
                  <option value="Driver License">Driver License</option>
                  <option value="State ID">State ID</option>
                  <option value="Passport">Passport</option>
                  <option value="Military ID">Military ID</option>
                  <option value="Other">Other Government ID</option>
                </select>
              </div>
              <div class="res-field">
                <label for="idv-last4-${S.esc(dbId)}">ID Ref Last 4 Chars *</label>
                <input id="idv-last4-${S.esc(dbId)}" type="text" maxlength="4" placeholder="e.g. 4829">
              </div>
              <div class="res-field">
                <label for="idv-status-${S.esc(dbId)}">Verification Decision *</label>
                <select id="idv-status-${S.esc(dbId)}">
                  <option value="verified">Verified</option>
                  <option value="pending">Pending Check-In</option>
                  <option value="denied">Denied</option>
                  <option value="exception_approved">Exception Approved (Audited)</option>
                </select>
              </div>
              <div class="res-field res-field-full">
                <label for="idv-exc-${S.esc(dbId)}">Exception Reason (Required if Exception Approved) / Notes</label>
                <input id="idv-exc-${S.esc(dbId)}" type="text" placeholder="Optional notes, or mandatory explanation (>= 5 chars) for an audited ID exception">
              </div>
            </div>
            <div class="res-actions-row">
              <button type="button" class="btn-act btn-approve" data-action="res-verify-attendee" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Record Attendee ID Verification</button>
            </div>
          </div>

          ${verifications.length ? `
            <div style="margin-top:10px">
              ${verifications.map(v => `
                <div class="res-tour-row">
                  <div>
                    <strong>${S.esc(v.attendee_name)}</strong>
                    <span class="muted"> · ${S.esc(v.government_id_type)}${v.id_reference_last4 ? ' ••••' + S.esc(v.id_reference_last4) : ''}</span>
                    ${v.verified_by_email ? `<div class="text-xs muted">Reviewed by ${S.esc(v.verified_by_email)}${v.verified_at ? ' · ' + fmtDate(v.verified_at) : ''}</div>` : ''}
                    ${v.exception_reason ? `<div class="text-xs" style="color:#fbbf24">Exception: ${S.esc(v.exception_reason)}</div>` : ''}
                  </div>
                  <span class="badge ${v.verification_status === 'verified' ? 'b-approved' : (v.verification_status === 'denied' ? 'b-denied' : 'b-pending')}">${S.esc(v.verification_status)}</span>
                </div>`).join('')}
            </div>` : '<div class="text-xs muted" style="margin-top:8px">No tour attendee Government ID verifications recorded yet.</div>'}

          ${res?.viewing_status !== 'completed' && resStatus !== 'completed' ? `
            <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
              <div class="res-form-grid">
                <div class="res-field">
                  <label for="tour-complete-notes-${S.esc(dbId)}">Completion Notes</label>
                  <input id="tour-complete-notes-${S.esc(dbId)}" type="text" placeholder="Outcome of property tour">
                </div>
                <div class="res-field">
                  <label for="tour-complete-exc-${S.esc(dbId)}">Audited Exception Reason (only if no verified ID)</label>
                  <input id="tour-complete-exc-${S.esc(dbId)}" type="text" placeholder="Leave blank when attendee ID is verified above">
                </div>
              </div>
              <div class="res-actions-row">
                <button type="button" class="btn-act btn-approve" data-action="res-complete-tour" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Mark Property Tour Completed</button>
              </div>
            </div>` : ''}
        </div>` : ''}

        ${(resStatus === 'offered' || isOpenHold) ? `
        <div class="res-subbox">
          <div class="res-subbox-title"><span>Cancel / Release Reservation</span></div>
          <div class="res-form-grid">
            <div class="res-field">
              <label for="res-cancel-reason-${S.esc(dbId)}">Cancellation / Release Reason *</label>
              <input id="res-cancel-reason-${S.esc(dbId)}" type="text" placeholder="e.g. Applicant withdrew or deadline missed">
            </div>
            <div class="res-field">
              <label for="res-refund-status-${S.esc(dbId)}">Refund Status</label>
              <select id="res-refund-status-${S.esc(dbId)}">
                <option value="refunded" selected>Refunded (100% Pre-Lease Refund)</option>
                <option value="pending">Pending Refund</option>
                <option value="none">None (Unpaid / N/A)</option>
                <option value="credited">Credited</option>
                <option value="forfeited">Forfeited (Post-Lease Execution Breach Only)</option>
              </select>
            </div>
          </div>
          <div class="res-actions-row">
            <button type="button" class="btn-act btn-deny" data-action="res-cancel" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Cancel &amp; Release Property Hold</button>
          </div>
        </div>` : ''}
      </div>`;
  }

  function renderAdminSmsPanelHtml(app, resState, activeTplKey){
    if(app.status !== 'approved') return '';
    const dbId = String(app.id);
    const appId = String(app.app_id || app.id);
    const bundle = buildAdminSmsTemplates(app, resState);
    const tpls = bundle.templates;
    const selectedKey = (activeTplKey && tpls[activeTplKey] && !tpls[activeTplKey].locked)
      ? activeTplKey
      : 'approval_instructions';
    const currentTpl = tpls[selectedKey];
    const phone = app.phone || '';
    const digits = String(phone).replace(/[^+\d]/g, '');
    const logs = Array.isArray(resState?.communication_logs) ? resState.communication_logs : [];
    const providerNote = resState?.sms_provider_status?.note ||
      'Automated outbound carrier SMS delivery is not configured. Use Copy Message or Open Messages App; all admin actions are logged.';

    return `
      <div class="sms-admin-box" id="sms-admin-box-${S.esc(dbId)}">
        <div class="res-header">
          <div>
            <div class="res-title">Application Approval &amp; Reservation Communications</div>
            <div class="res-sub">Admin-only SMS templates · Direct Choice Properties coordination · Every copy/open action is logged</div>
          </div>
          <div class="res-badge-row">
            <span class="badge ${bundle.isPaymentVerified ? 'b-res-held' : 'b-res-open'}">${bundle.isPaymentVerified ? 'Verified Payment · Confirmed SMS Unlocked' : 'Unverified · Confirmed SMS Locked'}</span>
            <button type="button" class="btn-act" data-action="sms-refresh" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}">Refresh Logs</button>
          </div>
        </div>

        <div class="sms-provider-note">${S.esc(providerNote)}</div>

        <div class="sms-template-tabs" role="tablist">
          ${Object.values(tpls).map(t => `
            <button type="button"
              class="sms-template-tab ${t.key === selectedKey ? 'active' : ''} ${t.locked ? 'is-locked' : ''}"
              data-action="sms-select-tpl"
              data-id="${S.esc(dbId)}"
              data-app-id="${S.esc(appId)}"
              data-tpl-key="${S.esc(t.key)}"
              ${t.locked ? 'aria-disabled="true" title="Locked until reservation payment is verified and recorded"' : ''}>
              ${t.locked ? '&#128274; ' : ''}${S.esc(t.label)}
            </button>`).join('')}
        </div>

        ${!bundle.isPaymentVerified ? `
          <div class="sms-lock-banner">
            <strong>Locked Template Notice:</strong> "Reservation Confirmed – Property Secured" is locked until a verified reservation payment is recorded above.
          </div>` : ''}

        <div class="res-form-grid" style="margin-bottom:8px">
          <div class="res-field">
            <label for="sms-admin-phone-${S.esc(dbId)}">Applicant Phone</label>
            <input id="sms-admin-phone-${S.esc(dbId)}" class="sms-admin-phone-input" data-id="${S.esc(dbId)}" type="tel" value="${S.esc(phone)}" placeholder="(555) 123-4567">
          </div>
          <div class="res-field">
            <label>Selected Template</label>
            <input type="text" readonly value="${S.esc(currentTpl.label)}">
          </div>
        </div>

        <label for="sms-admin-body-${S.esc(dbId)}" style="display:block;font-size:.69rem;font-weight:600;color:var(--muted);margin-bottom:4px">SMS Message Preview &amp; Editor</label>
        <textarea id="sms-admin-body-${S.esc(dbId)}" class="sms-textarea sms-admin-body-input" data-id="${S.esc(dbId)}" maxlength="1600">${S.esc(currentTpl.body)}</textarea>

        <div class="res-actions-row" style="justify-content:space-between">
          <span class="text-xs muted" id="sms-admin-count-${S.esc(dbId)}">${currentTpl.body.length} characters</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn-act btn-approve" data-action="sms-copy-tpl" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}" data-tpl-key="${S.esc(selectedKey)}" data-tpl-label="${S.esc(currentTpl.label)}">Copy Message (Log)</button>
            <a id="sms-admin-open-${S.esc(dbId)}" class="btn-act btn-email" style="text-decoration:none${digits ? '' : ';opacity:.5;pointer-events:none'}" href="${digits ? ('sms:' + S.esc(digits) + '?body=' + encodeURIComponent(currentTpl.body)) : '#'}" data-action="sms-open-app" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}" data-tpl-key="${S.esc(selectedKey)}" data-tpl-label="${S.esc(currentTpl.label)}">Open Messages App (Log)</a>
          </div>
        </div>

        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
          <div class="res-subbox-title"><span>Communication Audit Log (${logs.length})</span></div>
          ${logs.length ? `
            <div class="sms-history-list">
              ${logs.slice(0, 8).map(l => `
                <div class="sms-history-item">
                  <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
                    <strong>${S.esc(l.template_label || l.template_key)}</strong>
                    <span class="badge ${l.delivery_status === 'blocked' || l.delivery_status === 'failed' ? 'b-denied' : 'b-approved'}">${S.esc(l.delivery_status)}</span>
                  </div>
                  <div class="text-xs muted" style="margin-top:2px">
                    ${l.created_at ? new Date(l.created_at).toLocaleString() : '—'}
                    ${l.recipient_phone ? ' · ' + S.esc(l.recipient_phone) : ''}
                    ${l.actor_email ? ' · by ' + S.esc(l.actor_email) : ''}
                  </div>
                  ${l.error_message ? `<div class="text-xs" style="color:#fca5a5;margin-top:2px">${S.esc(l.error_message)}</div>` : ''}
                </div>`).join('')}
            </div>` : '<div class="text-xs muted">No SMS template actions logged for this application yet.</div>'}
        </div>
      </div>`;
  }

  function detectAppTourStage(app, resState){
    const lease = String(app?.lease_status || '').toLowerCase();
    const moveIn = String(app?.move_in_status || '').toLowerCase();
    if(['sent', 'awaiting_co_sign', 'signed', 'co_signed', 'executed'].includes(lease) || ['scheduled', 'confirmed', 'completed'].includes(moveIn)){
      return 'lease_move_in';
    }
    const resStatus = String(resState?.reservation?.status || '').toLowerCase();
    if(app?.holding_fee_paid === true || ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus)){
      return 'approved_holding_verified';
    }
    const st = String(app?.status || '').toLowerCase();
    if(st === 'approved') return 'approved_holding_pending';
    const pay = String(app?.payment_status || '').toLowerCase();
    if(pay === 'unpaid' && ['pending', 'under_review', 'additional_info_required'].includes(st)) return 'applied_fee_pending';
    if(['pending', 'under_review', 'additional_info_required', 'waitlisted'].includes(st)) return 'under_review';
    return 'prospect';
  }

  function renderUniversalTourPanelHtml(app, resState, tourData){
    const dbId = String(app.id);
    const appId = String(app.app_id || app.id);
    const stageLabels = {
      prospect: 'Prospective Guest',
      applied_fee_pending: 'Applied · $50 Fee Pending',
      under_review: 'Under Review',
      approved_holding_pending: 'Approved · Hold Pending',
      approved_holding_verified: '★ VIP · Holding Verified',
      lease_move_in: 'Lease / Move-In',
    };
    const stage = tourData?.detected_stage || detectAppTourStage(app, resState);
    const isVip = stage === 'approved_holding_verified';
    const fullName = ((app.first_name || '') + ' ' + (app.last_name || '')).trim();
    const first = app.first_name || 'there';
    const addr = app.property_address || 'your property';
    const lang = String(app.preferred_language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
    const phoneDigits = String(app.phone || '').replace(/[^+\d]/g, '');
    const tours = Array.isArray(tourData?.tours) ? tourData.tours : [];

    const qs = new URLSearchParams({
      new: '1',
      app_id: appId,
      stage,
      lang,
      name: fullName,
      email: app.email || '',
      phone: app.phone || '',
      address: app.property_address || '',
    });
    const inviteHref = '/admin/tours.html?' + qs.toString() + '&mode=invite';
    const directHref = '/admin/tours.html?' + qs.toString() + '&mode=direct';

    const smsEn = isVip
      ? `Hi ${first}! Your reservation for ${addr} is verified and the home is exclusively held for you. Please let us know your preferred walkthrough time (valid photo ID required for adult attendees).`
      : `Hi ${first}, Choice Properties would love to coordinate a walkthrough for ${addr}. Reply with your preferred time window and we will send your confirmation link (valid photo ID required for adults).`;
    const smsEs = isVip
      ? `¡Hola ${first}! Su reserva para ${addr} está verificada y la vivienda está apartada exclusivamente para usted. Díganos su horario preferido para su recorrido (se requiere identificación oficial vigente).`
      : `Hola ${first}, en Choice Properties nos gustaría coordinar un recorrido para ${addr}. Responda con su horario preferido y le enviaremos su enlace de confirmación (se requiere identificación oficial vigente).`;
    const defaultSms = lang === 'es' ? smsEs : smsEn;

    return `
      <div class="res-panel" id="universal-tour-panel-${S.esc(dbId)}" style="${isVip ? 'border-color:rgba(52,211,153,.45)' : ''}">
        <div class="res-header">
          <div>
            <div class="res-title">Private Property Tour Scheduling (All Stages Unlocked)</div>
            <div class="res-sub">Admin-initiated only · Send an expiring private link or schedule directly anytime · EN &amp; ES support</div>
          </div>
          <div class="res-badge-row">
            <span class="badge ${isVip ? 'b-res-held' : 'b-pending'}">${S.esc(stageLabels[stage] || stage)}</span>
            <a class="btn-act btn-approve" style="text-decoration:none" href="${S.esc(inviteHref)}">Send Private Tour Link</a>
            <a class="btn-act btn-email" style="text-decoration:none" href="${S.esc(directHref)}">Schedule Directly</a>
          </div>
        </div>

        ${tours.length ? `
          <div style="margin-bottom:10px">
            ${tours.slice(0, 4).map(t => `
              <div class="res-tour-row">
                <div>
                  <strong style="font-family:monospace">${S.esc(t.tour_code)}</strong>
                  <span class="muted"> · ${S.esc(t.scheduled_at ? new Date(t.scheduled_at).toLocaleString() : 'Awaiting guest slot selection')}</span>
                  <div class="text-xs muted">${S.esc(stageLabels[t.stage] || t.stage)} · ${S.esc((t.language || 'en').toUpperCase())}</div>
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="badge ${['confirmed','completed'].includes(t.status) ? 'b-approved' : (t.status === 'cancelled' || t.status === 'expired' ? 'b-denied' : 'b-pending')}">${S.esc(t.status)}</span>
                  <a class="btn-act" style="text-decoration:none" href="/admin/tours.html">Manage</a>
                </div>
              </div>`).join('')}
          </div>` : `<div class="text-xs muted" style="margin-bottom:10px">No tours scheduled for this application yet. You can invite or schedule at any stage.</div>`}

        <div class="res-subbox">
          <div class="res-subbox-title" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <span>Quick Bilingual Tour SMS (${lang.toUpperCase()} Default · Unlocked)</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="btn-act" data-action="tour-sms-lang" data-id="${S.esc(dbId)}" data-lang="en">EN</button>
              <button type="button" class="btn-act" data-action="tour-sms-lang" data-id="${S.esc(dbId)}" data-lang="es">ES</button>
            </div>
          </div>
          <textarea id="utour-sms-${S.esc(dbId)}" class="sms-textarea" rows="2" data-en="${S.esc(smsEn)}" data-es="${S.esc(smsEs)}">${S.esc(defaultSms)}</textarea>
          <div class="res-actions-row">
            <button type="button" class="btn-act btn-approve" data-action="utour-copy-sms" data-id="${S.esc(dbId)}">Copy Tour SMS</button>
            ${phoneDigits ? `<a id="utour-sms-link-${S.esc(dbId)}" class="btn-act btn-email" style="text-decoration:none" href="sms:${S.esc(phoneDigits)}?body=${encodeURIComponent(defaultSms)}">Open Messages App</a>` : ''}
          </div>
        </div>
      </div>`;
  }

  const RECEIPT_KIND_LABELS = {
    application_fee: 'Application Fee',
    holding_deposit: 'Holding Deposit',
    move_in_balance: 'Move-In Balance',
    security_deposit: 'Security Deposit',
    monthly_rent: 'Monthly Rent',
    late_fee: 'Late Fee',
    pet_fee: 'Pet Fee',
    refund: 'Refund Issued',
  };

  function renderReceiptsListHtml(app, receipts){
    const list = Array.isArray(receipts) ? receipts : [];
    if(!list.length) return '<div class="text-xs muted" style="margin-top:8px">No official payment or refund receipts recorded on the ledger yet.</div>';
    return `<div style="display:flex;flex-direction:column;gap:6px;margin-top:10px">
      ${list.map(r => {
        const typeLbl = RECEIPT_KIND_LABELS[r.receipt_type] || r.receipt_type || 'Receipt';
        const rUrl = '/receipt.html?receipt_id=' + encodeURIComponent(r.id);
        const vUrl = r.qr_verify_token ? '/verify-lease.html?t=' + encodeURIComponent(r.qr_verify_token) : '';
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;font-size:.8rem;flex-wrap:wrap">
          <div>
            <strong>${S.esc(r.receipt_number || 'Receipt')}</strong>
            <span class="badge" style="margin-left:6px">${S.esc(typeLbl)}</span>
            <strong style="margin-left:6px">${fmtMoney(r.amount)}</strong>
            <div class="text-xs muted">${S.esc(r.payment_method || 'Recorded')} · ${fmtDate(r.paid_at || r.issued_at)}${r.transaction_ref ? ' · Ref ' + S.esc(r.transaction_ref) : ''}${r.notes ? ' · ' + S.esc(r.notes) : ''}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            ${vUrl ? `<a class="btn-act" style="text-decoration:none" href="${S.esc(vUrl)}" target="_blank" rel="noopener noreferrer">Verify Seal</a>` : ''}
            <a class="btn-act" style="text-decoration:none" href="${S.esc(rUrl)}" target="_blank" rel="noopener noreferrer">Open Receipt ↗</a>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  function renderIssuedDocsHtml(app, issuedDocs){
    const list = Array.isArray(issuedDocs) ? issuedDocs : [];
    const appId = app.app_id || app.id;
    const dbId = app.id;
    const name = ((app.first_name||'') + ' ' + (app.last_name||'')).trim() || 'Applicant';
    const quickButtons = [
      ['holding_agreement', 'Holding Agreement'],
      ['approval_letter', 'Approval Letter'],
      ['conditional_approval', 'Conditional Approval'],
      ['move_in_statement', 'Move-In Statement'],
      ['welcome_packet', 'Welcome Packet'],
      ['residency_verification', 'Proof of Residency'],
      ['rental_verification_vor', 'Rent Ledger (VOR)'],
      ['zero_balance_clearance', 'Zero-Balance ($0.00)'],
      ['payment_arrangement', 'Payment Plan'],
      ['holding_refund_release', 'Refund Release (100%)'],
      ['key_surrender_receipt', 'Key Surrender'],
      ['adverse_action_notice', 'Adverse Action (FCRA)'],
      ['application_credit_cert', 'Credit Certificate'],
      ['formal_notice', 'Lease Notices (Renewal/Late/Cure/Entry)'],
      ['situational_picker', 'Compliance / Trust Memo'],
      ['custom_official_letter', 'Custom Official Letter'],
    ].map(([kind, label]) =>
      `<button type="button" class="btn-act" data-action="issue-doc" data-id="${S.esc(dbId)}" data-app-id="${S.esc(appId)}" data-doc-kind="${S.esc(kind)}" data-name="${S.esc(name)}">+ ${S.esc(label)}</button>`
    ).join('') + `<a class="btn-act" style="text-decoration:none" href="/admin/documents.html?app_id=${encodeURIComponent(appId)}">Open Documents Studio ↗</a>`;

    const rowsHtml = list.length
      ? list.map(d => {
          const vUrl = d.qr_verify_token ? '/verify-lease.html?t=' + encodeURIComponent(d.qr_verify_token) : '';
          const stBadge = d.status === 'void'
            ? '<span class="badge b-denied" style="margin-left:6px">VOID</span>'
            : (d.status === 'superseded' ? '<span class="badge b-archived" style="margin-left:6px">SUPERSEDED</span>' : '');
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 10px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;font-size:.8rem;flex-wrap:wrap">
            <div>
              <strong>${S.esc(d.title || d.doc_kind)}</strong>
              ${d.locale ? `<span class="badge" style="margin-left:6px">${S.esc(String(d.locale).toUpperCase())}</span>` : ''}${stBadge}
              <div class="text-xs muted" style="font-family:monospace">${S.esc(d.doc_number || '')} · ${fmtDate(d.issued_at || d.created_at)}</div>
            </div>
            <div style="display:flex;gap:6px;align-items:center">
              ${vUrl ? `<a class="btn-act" style="text-decoration:none" href="${S.esc(vUrl)}" target="_blank" rel="noopener noreferrer">Verify Seal</a>` : ''}
              <button type="button" class="btn-act" data-action="dl-issued-doc" data-doc-id="${S.esc(d.id)}">Download PDF</button>
            </div>
          </div>`;
        }).join('')
      : '<div class="text-xs muted">No official PDFs issued to this file yet. Use the buttons above to generate &amp; email any document.</div>';

    return `
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${quickButtons}</div>
      <div style="display:flex;flex-direction:column;gap:6px">${rowsHtml}</div>
    `;
  }

  function renderDetail(app, applicants, docs, credits, storageFiles, resState, tourData, issuedDocs, receipts){
    const rules = getRules();
    const isPaid = app.payment_status === 'paid';
    const hfPaid = !!app.holding_fee_paid;

    let people = Array.isArray(applicants) && applicants.length ? applicants.slice() : [];
    if(!people.length){
      people.push({
        id: null,
        is_primary: true,
        applicant_type: 'primary',
        role: 'Primary Applicant',
        first_name: app.first_name,
        last_name: app.last_name,
        email: app.email,
        phone: app.phone,
        dob: app.dob,
        ssn_last4: String(app.ssn||'').replace(/\D/g,'').slice(-4),
        government_id_type: app.government_id_type,
        government_id_number: app.government_id_number,
        current_address: app.current_address,
        residency_duration: app.residency_duration,
        current_rent_amount: app.current_rent_amount,
        reason_for_leaving: app.reason_for_leaving,
        current_landlord_name: app.current_landlord_name,
        landlord_phone: app.landlord_phone,
        previous_address: app.previous_address,
        previous_residency_duration: app.previous_residency_duration,
        previous_landlord_name: app.previous_landlord_name,
        previous_landlord_phone: app.previous_landlord_phone,
        employment_status: app.employment_status,
        employer: app.employer,
        employer_address: app.employer_address,
        job_title: app.job_title,
        employment_start_date: app.employment_start_date,
        employment_duration: app.employment_duration,
        supervisor_name: app.supervisor_name,
        supervisor_phone: app.supervisor_phone,
        monthly_income: app.monthly_income,
        other_income: app.other_income,
        has_bankruptcy: app.has_bankruptcy,
        bankruptcy_explanation: app.bankruptcy_explanation,
        has_criminal_history: app.has_criminal_history,
        criminal_history_explanation: app.criminal_history_explanation,
        ever_evicted: app.ever_evicted,
        reference_1_name: app.reference_1_name,
        reference_1_phone: app.reference_1_phone,
        reference_2_name: app.reference_2_name,
        reference_2_phone: app.reference_2_phone,
        emergency_contact_name: app.emergency_contact_name,
        emergency_contact_phone: app.emergency_contact_phone,
        emergency_contact_relationship: app.emergency_contact_relationship,
        screening_consent: true,
        submission_method: 'primary_completed',
        info_completed: true,
      });
    }

    const fin = rules.calculateHouseholdFinancials(people, app.monthly_rent);
    const feeSummary = rules.calculateHouseholdApplicationFee(people, {
      creditApplied: !!app.credit_applied_id,
      stateCode: app.lease_state_code,
    });
    const effectiveFee = (Array.isArray(applicants) && applicants.length)
      ? feeSummary.totalFee
      : (app.application_fee != null ? Number(app.application_fee) : feeSummary.totalFee);
    const householdIncome = fin.householdMonthlyIncome || numVal(app.household_monthly_income) || numVal(app.combined_monthly_income);
    const supporterIncome = fin.guarantorMonthlyIncome + fin.coSignerMonthlyIncome;
    const totalSupport = householdIncome + supporterIncome;
    const nonPrimary = people.filter(p => !p.is_primary);
    const consentedCount = nonPrimary.filter(p => !!p.screening_consent).length;
    const pendingConsentCount = nonPrimary.length - consentedCount;
    const infoCompletedCount = nonPrimary.filter(p => p.info_completed !== false).length;

    const docCountsByApplicant = {};
    (docs || []).forEach(d => {
      if(d.applicant_id) docCountsByApplicant[d.applicant_id] = (docCountsByApplicant[d.applicant_id] || 0) + 1;
    });

    const tabsHtml = people.length > 1 ? `
      <div class="app-tabs" role="tablist">
        ${people.map((p, idx) => {
          const pName = ((p.first_name||'') + ' ' + (p.last_name||'')).trim() || ('Person ' + (idx + 1));
          const rType = rules.normalizeApplicantType(p.applicant_type || p.role, !!p.is_primary);
          const roleShort = rules.getShortRoleLabel(rType, 'en');
          const cDot = p.is_primary ? '' : (p.screening_consent && p.info_completed !== false ? '<span style="color:#22c55e">●</span>' : '<span style="color:#f59e0b">●</span>');
          return `<button type="button" class="app-tab ${idx===0?'active':''}" data-action="switch-applicant-tab" data-app="${S.esc(app.id)}" data-idx="${idx}">${cDot} ${S.esc(pName)} <span class="role-chip">${S.esc(roleShort)}</span></button>`;
        }).join('')}
      </div>` : '';

    const panesHtml = people.map((p, idx) => {
      const feeLine = feeSummary.feeBreakdown[idx] || null;
      return renderApplicantPane(app, p, idx, idx === 0, p.id ? (docCountsByApplicant[p.id] || 0) : (docs||[]).length, feeLine);
    }).join('');

    const feeBreakdownHtml = (feeSummary.feeBreakdown && feeSummary.feeBreakdown.length) ? `
      <div class="detail-section">
        <div class="detail-section-title">Itemized Per-Screening Fee Schedule</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${feeSummary.feeBreakdown.map(item => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 10px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;font-size:.8rem">
              <div>
                <strong>${S.esc(item.name)}</strong>
                <span class="muted"> · ${S.esc(item.role_label)}</span>
                <span class="muted"> · ${item.submission_method === 'invited' ? 'Private Link' : 'Primary Completed'}</span>
                ${(people[item.applicant_index] && people[item.applicant_index].member_uid) ? `<span class="muted"> · ${S.esc(people[item.applicant_index].member_uid)}</span>` : ''}
                <div class="text-xs muted">${S.esc(item.note || '')}</div>
              </div>
              <div style="font-weight:700;white-space:nowrap">${Number(item.fee) === 0 ? '<span style="color:#16a34a">$0.00 (Credit/Waived)</span>' : fmtMoney(item.fee)}</div>
            </div>`).join('')}
          <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;font-weight:700;border-top:1px solid var(--border)">
            <span>Total Household Screening Fee (${people.length} adult${people.length===1?'':'s'} × $50)</span>
            <span>${fmtMoney(effectiveFee)}</span>
          </div>
        </div>
        ${(app.jurisdiction_fee_note || feeSummary.jurisdictionFeeNote) ? `<div style="margin-top:8px;padding:8px 10px;border-radius:6px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);font-size:.78rem;color:var(--text)">${S.esc(app.jurisdiction_fee_note || feeSummary.jurisdictionFeeNote)}</div>` : ''}
      </div>` : '';

    const creditsHtml = (credits && credits.length) ? `
      <div class="detail-section">
        <div class="detail-section-title">Application Credits (${S.esc(app.email||'')})</div>
        ${credits.map(cr => `
          <div class="credit-row">
            <div>
              <strong>${S.esc(String(cr.remaining_credits ?? 0))} / ${S.esc(String(cr.total_credits ?? 2))} remaining</strong>
              <span class="muted"> · from ${S.esc(cr.original_app_id || 'denied app')} · expires ${fmtDate(cr.expires_at)}</span>
            </div>
            <span class="badge ${cr.status==='active' && cr.remaining_credits > 0 ? 'b-approved' : 'b-archived'}">${S.esc(cr.status||'active')}</span>
          </div>`).join('')}
      </div>` : '';

    return `
      <div class="household-banner">
        <div class="household-metrics">
          <div class="hm-item">
            <span class="hm-label">Occupying Adults</span>
            <span class="hm-val">${fin.occupyingAdultCount} occupant${fin.occupyingAdultCount===1?'':'s'}${(fin.guarantorCount || fin.coSignerCount) ? ` (+${fin.guarantorCount + fin.coSignerCount} non-occupying)` : ''}</span>
          </div>
          <div class="hm-item">
            <span class="hm-label">Primary Applicant Income</span>
            <span class="hm-val">${fin.primaryMonthlyIncome ? fmtMoney(fin.primaryMonthlyIncome) : '—'}</span>
          </div>
          ${fin.coApplicantCount > 0 ? `<div class="hm-item">
            <span class="hm-label">Occupying Co-App Income</span>
            <span class="hm-val">${fin.coApplicantMonthlyIncome ? fmtMoney(fin.coApplicantMonthlyIncome) : '—'}</span>
          </div>` : ''}
          <div class="hm-item">
            <span class="hm-label">Household Income (Occupants Only)</span>
            <span class="hm-val">${householdIncome ? fmtMoney(householdIncome) : '—'}${fin.householdRentRatio ? ` (${fin.householdRentRatio.toFixed(1)}x rent)` : ''}</span>
          </div>
          ${supporterIncome > 0 || fin.guarantorCount > 0 || fin.coSignerCount > 0 ? `<div class="hm-item">
            <span class="hm-label">Guarantor / Co-Signer Support</span>
            <span class="hm-val">${supporterIncome ? fmtMoney(supporterIncome) : '—'}</span>
          </div>
          <div class="hm-item">
            <span class="hm-label">Total Financial Support Available</span>
            <span class="hm-val">${totalSupport ? fmtMoney(totalSupport) : '—'}${fin.combinedSupportRentRatio ? ` (${fin.combinedSupportRentRatio.toFixed(1)}x rent)` : ''}</span>
          </div>` : ''}
          <div class="hm-item">
            <span class="hm-label">Application Fee</span>
            <span class="hm-val">${fmtMoney(effectiveFee)}</span>
          </div>
          ${nonPrimary.length ? `<div class="hm-item">
            <span class="hm-label">Member Info &amp; Consent</span>
            <span class="hm-val">${infoCompletedCount}/${nonPrimary.length} completed · ${consentedCount}/${nonPrimary.length} consented</span>
          </div>
          <div class="hm-item">
            <span class="hm-label">Household Readiness</span>
            <span class="hm-val">${pendingConsentCount === 0 ? 'Ready for Screening' : `Waiting on ${pendingConsentCount} member${pendingConsentCount===1?'':'s'}`}</span>
          </div>` : ''}
          ${app.last_contacted_at ? `<div class="hm-item">
            <span class="hm-label">Last Contacted</span>
            <span class="hm-val">${fmtDate(app.last_contacted_at)}${app.last_contacted_by ? ' · ' + S.esc(app.last_contacted_by) : ''}</span>
          </div>` : ''}
        </div>
        ${pendingConsentCount > 0 ? `<button class="btn-act btn-email" data-action="send-consent" data-db-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}">Send Pending Consent / Invites (${pendingConsentCount})</button>` : ''}
        ${nonPrimary.length ? `<div id="admin-hh-hub-wrap-${S.esc(app.id)}" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
          <div style="font-size:.76rem;font-weight:700;color:var(--text);margin-bottom:2px">Household Invite Links &amp; Recovery</div>
          <div style="font-size:.72rem;color:var(--muted);margin-bottom:4px">Copy, text, show an offline QR code, resend, fix an email typo, rotate a link, or switch entry mode.</div>
          <div id="admin-hh-hub-mount-${S.esc(app.id)}"><div style="font-size:.73rem;color:var(--muted)">Loading invite statuses…</div></div>
        </div>` : ''}
      </div>

      ${tabsHtml}
      ${panesHtml}
      ${feeBreakdownHtml}

      <div class="detail-section">
        <div class="detail-section-title">Application Details, Household &amp; Vehicle</div>
        <div class="detail-grid">
          ${row('Move-in date', app.requested_move_in_date)}
          ${row('Lease term', app.desired_lease_term)}
          ${row('Occupying adults', fin.occupyingAdultCount)}
          ${row('Total occupants (incl. minors)', app.total_occupants)}
          ${row('Additional occupants', app.additional_occupants)}
          ${row('Vehicle', [app.vehicle_year, app.vehicle_make, app.vehicle_model].filter(Boolean).join(' ') || '—')}
          ${row('License plate', app.vehicle_license_plate)}
          ${row('Preferred contact', app.preferred_contact_method)}
          ${row('Best time', app.preferred_time)}
        </div>
      </div>

      ${creditsHtml}

      <div class="detail-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <div class="detail-section-title" style="margin-bottom:0">Application Fee, Payments &amp; Official Receipts</div>
          <button type="button" class="btn-act btn-approve" data-action="issue-manual-receipt" data-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}" data-name="${S.esc(((app.first_name||'')+' '+(app.last_name||'')).trim()||'Applicant')}">+ Record Payment / Issue Receipt</button>
        </div>
        ${(app.status === 'conditionally_approved' || app.conditional_approval_note) ? `
        <div class="pay-detail-alert pay-detail-alert--warn">
          <strong>Conditional Approval Requirement:</strong> ${S.esc(app.conditional_approval_note || 'Pending satisfaction of conditional approval requirement.')}
        </div>` : ''}
        ${(app.status === 'additional_info_required' || app.additional_info_note) ? `
        <div class="pay-detail-alert pay-detail-alert--warn">
          <strong>Additional Information Required:</strong> ${S.esc(app.additional_info_note || 'Pending additional verification from applicant.')}
        </div>` : ''}
        <div class="detail-grid" style="margin-top:8px;">
          ${row('Payment Status', app.payment_status || 'unpaid')}
          ${row('Application Fee', fmtMoney(effectiveFee))}
          ${row('Fee Coordination', ({ centralized: 'Combined (Single Payer)', split: 'Split ($50 Per Adult)', member_covered: 'Covered by Member' }[app.household_payment_mode || 'centralized'] || app.household_payment_mode || 'centralized'))}
          ${(app.fee_payer_name || app.fee_payer_email) ? row('Designated Fee Payer', [app.fee_payer_name, app.fee_payer_email, app.fee_payer_role ? `(${app.fee_payer_role})` : ''].filter(Boolean).join(' · ')) : ''}
          ${row('Primary Payment Method', formatManualMethod(app.primary_payment_method, app.primary_payment_method_other) || '—')}
          ${row('Alternative Method', formatManualMethod(app.alternative_payment_method, app.alternative_payment_method_other) || '—')}
          ${row('Third Choice Method', formatManualMethod(app.third_choice_payment_method, app.third_choice_payment_method_other) || '—')}
          ${row('Amount Recorded', fmtMoney(app.payment_amount_collected ?? app.payment_amount_recorded))}
          ${row('Method Recorded', app.payment_method_confirmed || app.payment_method_recorded || '—')}
          ${row('Transaction Ref', app.payment_transaction_ref || '—')}
          ${row('Paid Date', fmtDate(app.payment_confirmed_at || app.payment_date))}
          ${row('Notes', app.payment_notes)}
          ${isPaid ? `<div class="detail-row"><span class="detail-key">App Fee Receipt</span><span class="detail-val"><button class="btn-act" data-action="receipt" data-app-id="${S.esc(app.app_id||app.id)}" data-receipt-type="application_fee">Generate / View</button></span></div>` : ''}
          ${hfPaid ? `<div class="detail-row"><span class="detail-key">Holding Receipt</span><span class="detail-val"><button class="btn-act" data-action="receipt" data-app-id="${S.esc(app.app_id||app.id)}" data-receipt-type="holding_deposit">Generate / View</button></span></div>` : ''}
        </div>
        ${renderReceiptsListHtml(app, receipts)}
      </div>

      ${renderUniversalTourPanelHtml(app, resState, tourData)}
      ${renderReservationWorkflowHtml(app, resState)}
      ${renderAdminSmsPanelHtml(app, resState)}

      <div class="detail-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
          <div class="detail-section-title" style="margin-bottom:0">Official Document Center (PDFs &amp; Seal Registry)</div>
          <span class="text-xs muted">${Array.isArray(issuedDocs) ? issuedDocs.length : 0} issued</span>
        </div>
        <div id="issued-docs-${S.esc(app.id)}">
          ${renderIssuedDocsHtml(app, issuedDocs)}
        </div>
      </div>

      <div class="detail-section">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
          <div class="detail-section-title" style="margin-bottom:0">Documents &amp; Verification</div>
          <button class="btn-act" data-action="docs" data-id="${S.esc(app.id)}" data-app-id="${S.esc(app.app_id||app.id)}">Refresh docs</button>
        </div>
        <div id="docs-${S.esc(app.id)}">
          ${renderDocsListHtml(app.id, app.app_id||app.id, docs, storageFiles, people)}
        </div>
      </div>

      <div class="detail-section">
        <div class="detail-section-title">Admin notes <span class="text-xs muted" style="text-transform:none;font-weight:400">(not visible to applicant)</span></div>
        <textarea class="notes-area" id="notes-${S.esc(app.id)}" placeholder="Internal notes…">${S.esc(app.admin_notes||'')}</textarea>
        <div style="margin-top:6px"><button class="btn-act" data-action="save-notes" data-id="${S.esc(app.id)}">Save notes</button></div>
      </div>`;
  }

  // ───── Toggle detail ─────
  async function toggleDetail(id, forceReload){
    const panel = document.getElementById('detail-' + id);
    const chev = document.getElementById('chev-' + id);
    if(!panel) return;
    if(!forceReload){
      const isOpen = panel.classList.contains('open');
      if(isOpen){ panel.classList.remove('open'); if(chev) chev.classList.remove('open'); return; }
      panel.classList.add('open');
      if(chev) chev.classList.add('open');
      if(panel.dataset.loaded) return;
    } else {
      panel.classList.add('open');
      if(chev) chev.classList.add('open');
    }
    panel.dataset.loaded = '1';
    const app = _allData.find(a => String(a.id) === String(id));
    if(!app) return;
    const appId = app.app_id || app.id;
    const [applicantsRes, docsRes, creditsRes, storageFiles, resStateRes, tourDataRes, issuedDocsRes, receiptsRes] = await Promise.all([
      CP.Applications.getApplicants(appId),
      CP.Applications.getDocuments(appId),
      CP.Applications.getCreditsForEmail(app.email),
      listAllAppStorageFiles(appId),
      app.status === 'approved'
        ? CP.Applications.manageReservation('get_state', { app_id: appId })
        : Promise.resolve({ ok: false, data: null }),
      (window.CP && window.CP.Tours && window.CP.Tours.getForApp)
        ? window.CP.Tours.getForApp(appId).catch(() => ({ ok: false, data: null }))
        : Promise.resolve({ ok: false, data: null }),
      CP.sb().from('issued_documents').select('id,doc_kind,doc_number,title,locale,status,issued_at,created_at,qr_verify_token').eq('app_id', appId).order('issued_at', { ascending: false }),
      CP.sb().from('payment_receipts').select('id,receipt_type,receipt_number,amount,payment_method,transaction_ref,paid_at,issued_at,status,notes,qr_verify_token').eq('app_id', appId).in('status', ['issued', 'active']).order('issued_at', { ascending: false }),
    ]);
    let applicants = applicantsRes.ok ? applicantsRes.data : [];
    if(!applicants.length && app.has_co_applicant){
      const { data: legacyCo } = await CP.sb().from('co_applicants').select('*').eq('app_id', appId).maybeSingle();
      if(legacyCo){
        applicants = [
          {
            id: null, is_primary: true, applicant_type: 'primary', role: 'Primary Applicant',
            first_name: app.first_name, last_name: app.last_name, email: app.email, phone: app.phone, dob: app.dob,
            ssn_last4: String(app.ssn||'').replace(/\D/g,'').slice(-4),
            government_id_type: app.government_id_type, government_id_number: app.government_id_number,
            current_address: app.current_address, residency_duration: app.residency_duration, current_rent_amount: app.current_rent_amount,
            reason_for_leaving: app.reason_for_leaving, current_landlord_name: app.current_landlord_name, landlord_phone: app.landlord_phone,
            previous_address: app.previous_address, previous_residency_duration: app.previous_residency_duration,
            previous_landlord_name: app.previous_landlord_name, previous_landlord_phone: app.previous_landlord_phone,
            employment_status: app.employment_status, employer: app.employer, employer_address: app.employer_address,
            job_title: app.job_title, employment_start_date: app.employment_start_date, employment_duration: app.employment_duration,
            supervisor_name: app.supervisor_name, supervisor_phone: app.supervisor_phone,
            monthly_income: app.monthly_income, other_income: app.other_income,
            has_bankruptcy: app.has_bankruptcy, bankruptcy_explanation: app.bankruptcy_explanation,
            has_criminal_history: app.has_criminal_history, criminal_history_explanation: app.criminal_history_explanation,
            ever_evicted: app.ever_evicted,
            reference_1_name: app.reference_1_name, reference_1_phone: app.reference_1_phone,
            reference_2_name: app.reference_2_name, reference_2_phone: app.reference_2_phone,
            emergency_contact_name: app.emergency_contact_name, emergency_contact_phone: app.emergency_contact_phone,
            emergency_contact_relationship: app.emergency_contact_relationship, screening_consent: true,
          },
          { ...legacyCo, id: null, is_primary: false, ssn_last4: String(app.co_applicant_ssn||'').replace(/\D/g,'').slice(-4), screening_consent: !!app.co_applicant_consent }
        ];
      }
    }
    const docs = docsRes.ok ? docsRes.data : [];
    const credits = creditsRes.ok ? creditsRes.data : [];
    const resState = resStateRes && resStateRes.ok ? resStateRes.data : null;
    const tourData = tourDataRes && tourDataRes.ok ? tourDataRes.data : null;
    const issuedDocs = issuedDocsRes && !issuedDocsRes.error && Array.isArray(issuedDocsRes.data) ? issuedDocsRes.data : [];
    const receipts = receiptsRes && !receiptsRes.error && Array.isArray(receiptsRes.data) ? receiptsRes.data : [];
    if(resState?.app){
      Object.assign(app, resState.app);
    }
    _detailState.set(String(id), { app, applicants, docs, credits, storageFiles: storageFiles || [], resState, tourData, issuedDocs, receipts, activeSmsKey: 'approval_instructions' });
    const inner = document.getElementById('detail-inner-' + id);
    if(inner) inner.innerHTML = renderDetail(app, applicants, docs, credits, storageFiles || [], resState, tourData, issuedDocs, receipts);
    if(applicants.some(a => !a.is_primary)) {
      hydrateAdminHouseholdHub(app);
    }
  }

  async function callAdminInviteHub(payload){
    const { data: sd } = await CP.sb().auth.getSession();
    const jwt = sd?.session?.access_token;
    if(!jwt) throw new Error('Administrator session expired. Please sign in again.');
    const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/manage-household-invite', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': CONFIG.SUPABASE_ANON_KEY,
        'Authorization': 'Bearer ' + jwt,
      },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if(!res.ok || !json.success) throw new Error(json.error || 'Could not update invite link.');
    return json;
  }

  async function hydrateAdminHouseholdHub(app){
    const mount = document.getElementById('admin-hh-hub-mount-' + app.id);
    if(!mount) return;
    if(!window.CPHouseholdShare || typeof window.CPHouseholdShare.renderHub !== 'function'){
      mount.innerHTML = '';
      return;
    }
    const renderList = async () => {
      try {
        const data = await callAdminInviteHub({ action: 'list_links', application_id: app.id });
        const members = data.members || [];
        if(!members.length){
          mount.innerHTML = '<div style="font-size:.73rem;color:var(--muted)">No additional household members found.</div>';
          return;
        }
        window.CPHouseholdShare.renderHub(mount, {
          members,
          propertyAddress: data.property_address || app.property_address || '',
          onAction: async (act, member, extra) => {
            if(act === 'generate' || act === 'rotate'){
              await callAdminInviteHub({
                action: 'get_or_rotate_link',
                application_id: app.id,
                applicant_id: member.applicant_id,
                rotate: act === 'rotate',
              });
              await renderList();
              return { message: act === 'rotate' ? 'Fresh private link created. Old link revoked.' : 'Private link ready to share.' };
            }
            if(act === 'resend'){
              const res = await callAdminInviteHub({
                action: 'resend_email',
                application_id: app.id,
                applicant_id: member.applicant_id,
              });
              await renderList();
              return { message: res.email_sent ? 'Invite email resent.' : 'Link ready — email delivery failed.' };
            }
            if(act === 'update-email'){
              const res = await callAdminInviteHub({
                action: 'update_email',
                application_id: app.id,
                applicant_id: member.applicant_id,
                email: extra?.email || '',
                send_email: true,
              });
              await renderList();
              return { message: res.email_sent ? 'Email updated and fresh link sent.' : 'Email updated and new link generated.' };
            }
            if(act === 'switch-primary' || act === 'switch-invited'){
              const mode = act === 'switch-invited' ? 'invited' : 'primary_completed';
              await callAdminInviteHub({
                action: 'switch_mode',
                application_id: app.id,
                applicant_id: member.applicant_id,
                submission_method: mode,
              });
              await renderList();
              return { message: mode === 'invited' ? 'Switched to Private Link mode.' : 'Switched to Primary Entry mode.' };
            }
            return null;
          },
        });
      } catch(err){
        mount.innerHTML = '<div style="font-size:.73rem;color:var(--muted)">' + S.esc((err && err.message) || 'Could not load invite hub.') + '</div>';
      }
    };
    await renderList();
  }

  // ───── Load + stats ─────
  function withTimeout(p, ms, label){
    return Promise.race([p, new Promise((_,rej)=>setTimeout(()=>rej(new Error((label||'Operation') + ' timed out after ' + ms + 'ms')), ms))]);
  }

  // ═══════════════════════════════════════════════════════════
  // Bulk-action helpers (Batch B #4)
  // ═══════════════════════════════════════════════════════════

  function clearSelection(){
    _selected.clear();
    document.querySelectorAll('.bulk-cb').forEach(cb => { cb.checked = false; });
    const all = document.getElementById('bulk-cb-all');
    if(all){ all.checked = false; all.indeterminate = false; }
    refreshBulkBar();
  }

  function refreshSelectAllState(){
    const all = document.getElementById('bulk-cb-all');
    if(!all) return;
    const visible = document.querySelectorAll('.bulk-cb');
    const total = visible.length;
    const sel = Array.from(visible).filter(cb => cb.checked).length;
    all.checked = (total > 0 && sel === total);
    all.indeterminate = (sel > 0 && sel < total);
  }

  function refreshBulkBar(){
    const slot = document.getElementById('bulk-bar-slot');
    if(!slot) return;
    const n = _selected.size;
    if(n === 0){ slot.innerHTML = ''; return; }
    slot.innerHTML = `
      <div class="bulk-bar" role="region" aria-label="Bulk actions">
        <span class="bulk-bar-count">${n} selected</span>
        <div class="bulk-bar-actions">
          <button class="btn-act btn-approve"  data-action="bulk-status" data-set="approved">✓ Approve all</button>
          <button class="btn-act btn-review"   data-action="bulk-status" data-set="under_review">Under Review</button>
          <button class="btn-act btn-deny"     data-action="bulk-status" data-set="denied">✗ Mark Not Approved</button>
          <button class="btn-act btn-waitlist" data-action="bulk-status" data-set="waitlisted">⧗ Waitlist all</button>
          <button class="btn-act"              data-action="bulk-status" data-set="archived" style="opacity:.7">🗄 Archive all</button>
          <button class="btn-act btn-pay"      data-action="bulk-pay">$ Mark paid</button>
          <button class="btn-act"               data-action="bulk-waive">Waive fees</button>
          <button class="btn-act"               data-action="bulk-unpay">↺ Mark unpaid</button>
          <button class="btn-act"               data-action="bulk-clear">Clear</button>
        </div>
      </div>`;
    refreshSelectAllState();
  }

  // Run bulk operation against every selected app id.
  // `fn` returns the API promise for one row. We process sequentially to
  // avoid hammering the database; with typical selections of <50 rows the
  // user-perceived latency is dominated by the email sends, not the DB.
  async function runBulk(label, fn, opts){
    const ids = Array.from(_selected);
    if(!ids.length) return;
    opts = opts || {};
    const confirmMsg = opts.confirm !== false
      ? await S.confirm({
          title: label + '?',
          message: 'This will affect ' + ids.length + ' application' + (ids.length===1?'':'s') + '. Are you sure?',
          ok: label,
          danger: !!opts.danger
        })
      : true;
    if(!confirmMsg) return;
    let okN = 0, failN = 0;
    const failures = [];
    for(let i = 0; i < ids.length; i++){
      const id = ids[i];
      try {
        const res = await fn(id, i);
        if(res && res.ok === false){ failN++; failures.push(res.error || 'unknown'); }
        else okN++;
      } catch(e){
        failN++; failures.push(e.message || String(e));
      }
    }
    const msg = okN + ' succeeded' + (failN ? ', ' + failN + ' failed' : '');
    S.toast(msg, failN ? 'warn' : 'success');
    if(failN && failures.length) console.warn('[bulk] failures:', failures);
    clearSelection();
    await loadApps();
  }

  function bulkSetStatus(status){
    const label = ({ approved:'Approve', under_review:'Set Under Review', denied:'Mark Not Approved', waitlisted:'Waitlist', archived:'Archive', withdrawn:'Withdraw' })[status] || 'Update status';
    const willEmail = ['approved','denied','waitlisted','under_review','additional_info_required'].includes(status);
    return runBulk(label, async (id) => {
      const res = await CP.Applications.updateStatus(id, status, undefined, { sendEmail: false });
      if(res && res.ok !== false && willEmail){
        const appRow = _allData.find(a => String(a.id) === String(id));
        if(appRow && appRow.app_id) await autoSendEmail(appRow.app_id, status);
      }
      return res;
    }, { danger: status === 'denied' });
  }
  function bulkMarkPaid(){
    return runBulk('Mark paid', (id) => CP.Applications.updatePayment(id, 'paid'));
  }
  function bulkMarkUnpaid(){
    return runBulk('Mark unpaid', (id) => CP.Applications.updatePayment(id, 'unpaid'));
  }
  function bulkWaive(){
    return runBulk('Waive fee', (id) => CP.Applications.updatePayment(id, 'waived'));
  }

  // Wire row-level checkbox changes (delegated, so it survives re-renders).
  function wireBulkSelection(){
    const list = document.getElementById('apps-list');
    if(!list) return;
    list.addEventListener('click', e => {
      if(e.target.closest('.bulk-cb') || e.target.closest('.role-change-select')) e.stopPropagation();
    }, true);
    list.addEventListener('change', async e => {
      const roleSel = e.target.closest('.role-change-select');
      if(roleSel){
        await handleRoleChange(roleSel);
        return;
      }
      const cb = e.target.closest('.bulk-cb');
      if(!cb) return;
      const id = cb.dataset.id;
      if(cb.checked) _selected.add(id); else _selected.delete(id);
      refreshSelectAllState();
      refreshBulkBar();
    });
    const all = document.getElementById('bulk-cb-all');
    if(all){
      all.addEventListener('change', () => {
        const want = all.checked;
        document.querySelectorAll('.bulk-cb').forEach(cb => {
          cb.checked = want;
          if(want) _selected.add(cb.dataset.id); else _selected.delete(cb.dataset.id);
        });
        refreshBulkBar();
      });
    }
  }

  async function loadApps(){
    const list = document.getElementById('apps-list');
    list.innerHTML = '<div class="list">' + S.skeletonRows(5) + '</div>';
    // Wipe any prior selection — the row IDs about to render may not match.
    _selected.clear();
    refreshBulkBar();
    const filters = { status:_status, search:_search };
    if(_payFilter) filters.payment_status = _payFilter;
    let res;
    try { res = await withTimeout(CP.Applications.getAll(filters), 15000, 'Applications query'); }
    catch(e){
      list.innerHTML = '<div class="empty"><svg class="i"><use href="#i-alert"/></svg><h3>Request timed out</h3><p>' + S.esc(e.message) + '</p><p style="margin-top:12px"><button class="btn btn-primary" data-action="reload-apps">Retry</button></p></div>';
      return;
    }
    if(!res.ok){
      list.innerHTML = '<div class="empty"><svg class="i"><use href="#i-alert"/></svg><h3>Error loading</h3><p>' + S.esc(res.error||'Unknown') + '</p><p style="margin-top:12px"><button class="btn btn-primary" data-action="reload-apps">Retry</button></p></div>';
      return;
    }
    let rows = res.data || [];

    if(_payFilter){
      rows = rows.filter(r => {
        const ps = String(r.payment_status || 'unpaid').toLowerCase();
        if(_payFilter === 'needs_payment') return ps !== 'paid' && ps !== 'waived';
        return ps === _payFilter;
      });
    }

    if(_householdFilter){
      const multiIds = rows
        .filter(r => (!!r.has_co_applicant || Number(r.co_applicant_count || 0) > 0) && r.app_id)
        .map(r => r.app_id);
      const pendingByAppId = new Map();
      const hasChildRows = new Set();
      if(multiIds.length){
        try {
          const { data: childRows } = await CP.sb()
            .from('application_applicants')
            .select('app_id,is_primary,screening_consent')
            .in('app_id', multiIds);
          (childRows || []).forEach(c => {
            if(!c || !c.app_id) return;
            hasChildRows.add(c.app_id);
            if(!c.is_primary && c.screening_consent !== true){
              pendingByAppId.set(c.app_id, (pendingByAppId.get(c.app_id) || 0) + 1);
            }
          });
        } catch(_){ /* fall back to legacy boolean below */ }
      }
      rows = rows.filter(r => {
        const isMulti = !!r.has_co_applicant || Number(r.co_applicant_count || 0) > 0;
        const waiting = !isMulti
          ? false
          : (hasChildRows.has(r.app_id)
              ? (pendingByAppId.get(r.app_id) || 0) > 0
              : r.co_applicant_consent !== true);
        if(_householdFilter === 'waiting') return waiting;
        if(_householdFilter === 'ready') return !waiting;
        return true;
      });
    }

    _allData = rows;
    document.querySelector('.appbar-sub').textContent =
      _allData.length + ' application' + (_allData.length!==1?'s':'') + (_status!=='all' ? ' · ' + _status : '');
    updateStats(_allData);
    if(!_allData.length){
      list.innerHTML = '<div class="empty"><svg class="i"><use href="#i-apps"/></svg><h3>No applications found</h3><p>Try adjusting the filters.</p></div>';
      // Hide the select-all / bulk toolbar when there are zero rows.
      const tr = document.getElementById('bulk-toolbar-row');
      if(tr) tr.hidden = true;
      return;
    }
    list.innerHTML = _allData.map(renderCard).join('');
    // Reveal the select-all toolbar once we have rows to act on.
    const tr = document.getElementById('bulk-toolbar-row');
    if(tr) tr.hidden = false;
    refreshSelectAllState();
  }

  function updateStats(rows){
    const bar = document.getElementById('stats-bar');
    if(!bar) return;
    bar.style.display = 'grid';
    const c = { total: rows.length, unpaid:0, paid:0, waived:0, approved:0, archived:0 };
    rows.forEach(r => {
      const ps = String(r.payment_status || 'unpaid').toLowerCase();
      if(ps === 'unpaid' || !ps) c.unpaid++;
      if(ps === 'paid') c.paid++;
      if(ps === 'waived') c.waived++;
      if(r.status === 'approved') c.approved++;
      if(r.status === 'archived') c.archived++;
    });
    bar.innerHTML = `
      <div class="stat-card"><div class="stat-num" style="font-variant-numeric:tabular-nums">${c.total}</div><div class="stat-label">Total</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--warning);font-variant-numeric:tabular-nums">${c.unpaid}</div><div class="stat-label">Unpaid</div></div>
      <div class="stat-card"><div class="stat-num" style="color:var(--success);font-variant-numeric:tabular-nums">${c.paid}</div><div class="stat-label">Paid</div></div>
      <div class="stat-card"><div class="stat-num" style="color:#60a5fa;font-variant-numeric:tabular-nums">${c.waived}</div><div class="stat-label">Waived</div></div>
      <div class="stat-card"><div class="stat-num" style="color:#a855f7;font-variant-numeric:tabular-nums">${c.approved}</div><div class="stat-label">Approved</div></div>
      ${c.archived ? `<div class="stat-card"><div class="stat-num" style="color:#9ca3af;font-variant-numeric:tabular-nums">${c.archived}</div><div class="stat-label">Archived</div></div>` : ''}`;
  }

  // ───── Status change ─────
  async function setStatus(dbId, appId, status){
    const willEmail = ['approved','denied','waitlisted','under_review','additional_info_required'].includes(status);
    const labels = {
      approved: 'Approve application?',
      under_review: 'Move application to Under Review?',
      denied: 'Mark application as Not Approved?',
      waitlisted: 'Move to waitlist?',
      pending: 'Reset to pending?',
      new: 'Reset to new?',
      archived: 'Archive application?',
      withdrawn: 'Mark as withdrawn?',
    };
    const verbs = {
      approved: 'Approve',
      under_review: 'Set Under Review',
      denied: 'Mark Not Approved',
      waitlisted: 'Waitlist',
      pending: 'Reset',
      new: 'Reset',
      archived: 'Archive',
      withdrawn: 'Withdraw',
    };
    const displayLabel = ({ denied:'Not Approved', under_review:'Under Review', additional_info_required:'Additional Information Required' })[status] || status;
    const proceed = await S.confirm({
      title: labels[status] || ('Set status to ' + displayLabel + '?'),
      message: willEmail
        ? 'The applicant will be notified by email that their application status is ' + displayLabel + '.'
        : 'The application status will be changed to "' + displayLabel + '".',
      ok: verbs[status] || 'Confirm',
      danger: status === 'denied'
    });
    if(!proceed) return;
    const card = document.getElementById('card-' + dbId);
    if(card) card.style.opacity = '.55';
    const { ok, error } = await CP.Applications.updateStatus(dbId, status, undefined, { sendEmail: false });
    if(!ok){ S.toast('Error: ' + error, 'error'); if(card) card.style.opacity = '1'; return; }
    if(willEmail) await autoSendEmail(appId, status);
    S.toast('Status updated to ' + displayLabel + '.');
    await loadApps();
  }

  async function requestAdditionalInfo(dbId, appId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const data = await S.formSheet({
      title: 'Request Additional Information · ' + (name || appId),
      submit: 'Request Info & Notify Applicant',
      fields: [
        {
          name: 'note',
          label: 'Information or documents needed from applicant',
          type: 'textarea',
          rows: 4,
          required: true,
          value: app?.additional_info_note || '',
          placeholder: 'e.g. Please upload your two most recent pay stubs and a clear front/back photo of your government ID in the portal.'
        }
      ]
    });
    if(!data) return;
    const note = String(data.note || '').trim();
    if(!note){ S.toast('Please describe what additional information is needed.', 'error'); return; }
    const card = document.getElementById('card-' + dbId);
    if(card) card.style.opacity = '.55';
    const { ok, error } = await CP.Applications.updateStatus(dbId, 'additional_info_required', undefined, {
      sendEmail: false,
      additional_info_note: note,
    });
    if(!ok){ S.toast('Error: ' + error, 'error'); if(card) card.style.opacity = '1'; return; }
    await autoSendEmail(appId, 'additional_info_required', note);
    S.toast('Status set to Additional Information Required.');
    await loadApps();
  }

  async function openCondApproveSheet(dbId, appId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const data = await S.formSheet({
      title: 'Conditional Approval · ' + (name || appId),
      submit: 'Conditionally Approve & Notify',
      fields: [
        {
          name: 'condition_text',
          label: 'Objective condition(s) required for full approval',
          type: 'textarea',
          rows: 4,
          required: true,
          value: app?.conditional_approval_note || '',
          placeholder: 'e.g. Upload updated pay stubs verifying 3x monthly rent income or add a qualified co-signer prior to lease execution.'
        },
        { name: 'due_date', label: 'Condition deadline (optional)', type: 'date', value: '' }
      ]
    });
    if(!data) return;
    const condText = String(data.condition_text || '').trim();
    if(!condText){ S.toast('Please specify the required condition.', 'error'); return; }
    const card = document.getElementById('card-' + dbId);
    if(card) card.style.opacity = '.55';
    const { ok, error } = await CP.Applications.updateStatus(dbId, 'conditionally_approved', undefined, {
      sendEmail: false,
      conditional_approval_note: condText,
    });
    if(!ok){ S.toast('Error: ' + error, 'error'); if(card) card.style.opacity = '1'; return; }
    const extra = { condition_text: condText };
    if(data.due_date) extra.due_date = data.due_date;
    await autoSendEmail(appId, 'conditional_approval', condText, extra);
    S.toast('Application conditionally approved.', 'success');
    await loadApps();
  }

  async function autoSendEmail(appId, type, message, extra){
    try {
      const session = await CP.Auth.getSession();
      const token = session?.access_token || CONFIG.SUPABASE_ANON_KEY;
      const body = Object.assign({ app_id: appId, type }, extra || {});
      if(message) body.message = message;
      const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/send-email', {
        method:'POST',
        headers:{ 'Content-Type':'application/json', 'apikey': CONFIG.SUPABASE_ANON_KEY, 'Authorization':'Bearer ' + token },
        body: JSON.stringify(body)
      });
      const json = await res.json().catch(() => ({}));
      if(!res.ok || json.success === false) S.toast('Status saved, email failed: ' + (json.error||res.statusText), 'warn');
      else if(json.credits && json.credits.issued) S.toast('Email sent · ' + json.credits.count + ' application credit(s) auto-issued (30-day expiry).');
      else S.toast('Email sent (' + (json.locale || 'en').toUpperCase() + ').');
    } catch(e){ S.toast('Email error: ' + e.message, 'warn'); }
  }

  // ───── Payment ─────
  async function openPaySheet(dbId, appId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const detail = _detailState.get(String(dbId));
    const rules = getRules();
    let expectedFee = app && app.application_fee != null ? Number(app.application_fee) : 50;
    if(detail && Array.isArray(detail.applicants) && detail.applicants.length){
      expectedFee = rules.calculateHouseholdApplicationFee(detail.applicants, {
        creditApplied: !!(app && app.credit_applied_id),
        stateCode: app && app.lease_state_code,
      }).totalFee;
    }
    if(!Number.isFinite(expectedFee) || expectedFee < 0) expectedFee = 50;
    const expectedStr = expectedFee.toFixed(2);

    const prefRaw = String(app && app.primary_payment_method || '').trim();
    const mappedPref = prefRaw === 'Credit / Debit Card' ? 'Debit / Credit Card' : prefRaw;
    const allowedMethods = ['Cash App', 'Venmo', 'PayPal', 'Apple Pay', 'Chime', 'Debit / Credit Card', 'Bank Transfer / ACH', 'Money Order / Check'];
    const defaultChannel = allowedMethods.includes(mappedPref) ? mappedPref : 'Cash App';
    const data = await S.formSheet({
      title: 'Mark as paid · ' + name,
      submit: 'Mark as paid',
      fields: [
        { name:'amount', label:'Application fee collected (' + fmtMoney(expectedFee) + ' household total)', type:'number', value:expectedStr, placeholder:expectedStr },
        { name:'method', label:'Payment method', type:'select', value:defaultChannel, options:[
          { value:'Cash App', label:'Cash App' },
          { value:'Venmo', label:'Venmo' },
          { value:'PayPal', label:'PayPal' },
          { value:'Apple Pay', label:'Apple Pay' },
          { value:'Chime', label:'Chime' },
          { value:'Debit / Credit Card', label:'Debit / Credit Card' },
          { value:'Bank Transfer / ACH', label:'Bank Transfer / ACH' },
          { value:'Money Order / Check', label:'Money Order / Check' }
        ]},
        { name:'notes', label:'Transaction reference / notes', type:'textarea', rows:2, value:'' },
        { name:'send_email', type:'checkbox', label:'Email', checkLabel:'Send payment confirmation email to applicant', value:true }
      ]
    });
    if(!data) return;
    const amount = data.amount !== '' && data.amount != null ? parseFloat(data.amount) : expectedFee;
    if(!Number.isFinite(amount) || amount < 0){ S.toast('Enter a valid non-negative payment amount.', 'error'); return; }
    if(Math.abs(amount - expectedFee) > 0.01){
      const okDiff = await S.confirm({
        title: 'Fee amount differs from ' + fmtMoney(expectedFee),
        message: 'Expected household screening fee is ' + fmtMoney(expectedFee) + '. Record ' + fmtMoney(amount) + ' anyway?',
        ok: 'Record ' + fmtMoney(amount),
      });
      if(!okDiff) return;
    }
    const method = data.method || null;
    const notes  = data.notes || null;
    const { ok, error } = await CP.Applications.updatePaymentWithDetails(dbId, 'paid', amount, method, notes, { sendEmail:false });
    if(!ok){ S.toast('Error: ' + error, 'error'); return; }
    let receiptNumber = '';
    if(appId){
      try {
        const receipt = await requestReceipt(appId, 'application_fee');
        receiptNumber = receipt.receipt_number || '';
      } catch(e) {
        S.toast('Payment saved, but receipt generation failed: ' + e.message, 'warn');
      }
    }
    if(data.send_email && appId){
      try {
        const session = await CP.Auth.getSession();
        const token = session?.access_token || CONFIG.SUPABASE_ANON_KEY;
        const body = { app_id: appId, type:'payment_confirmed' };
        if(amount != null) body.amount_collected = amount;
        if(method) body.payment_method = method;
        if(notes) body.transaction_ref = notes;
        const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/send-email', {
          method:'POST',
          headers:{ 'Content-Type':'application/json', 'apikey': CONFIG.SUPABASE_ANON_KEY, 'Authorization':'Bearer ' + token },
          body: JSON.stringify(body)
        });
        const json = await res.json().catch(() => ({}));
        if(!res.ok || json.success === false) S.toast('Payment saved, email failed: ' + (json.error||''), 'warn');
        else S.toast('Payment confirmation email sent.');
      } catch(e){ S.toast('Email error: ' + e.message, 'warn'); }
    }
    S.toast(receiptNumber ? 'Payment recorded. Receipt ' + receiptNumber + ' issued.' : 'Payment recorded.','success');
    await loadApps();
  }

  async function markUnpaid(dbId){
    const proceed = await S.confirm({
      title: 'Mark as unpaid?',
      message: 'This reverses any recorded payment for this application. The applicant will not be notified.',
      ok: 'Mark unpaid',
      danger: true
    });
    if(!proceed) return;
    const { ok, error } = await CP.Applications.updatePayment(dbId, 'unpaid');
    if(!ok){ S.toast('Error: ' + error, 'error'); return; }
    S.toast('Marked as unpaid.');
    await loadApps();
  }
  async function markWaived(dbId){
    const ok2 = await S.confirm({ title:'Waive application fee?', message:'The applicant will not be charged.', ok:'Waive fee' });
    if(!ok2) return;
    const { ok, error } = await CP.Applications.updatePayment(dbId, 'waived');
    if(!ok){ S.toast('Error: ' + error, 'error'); return; }
    S.toast('Fee waived.');
    await loadApps();
  }

  async function openRefundSheet(dbId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const defaultAmt = app?.payment_amount_collected != null
      ? Number(app.payment_amount_collected)
      : (app?.application_fee != null ? Number(app.application_fee) : 0);
    const amtStr = Number.isFinite(defaultAmt) && defaultAmt > 0 ? defaultAmt.toFixed(2) : '';
    const data = await S.formSheet({
      title: 'Refund payment · ' + name,
      submit: 'Confirm refund', danger:true,
      fields: [
        { name:'amount', label:'Refund amount ($)', type:'number', value:amtStr, placeholder:'e.g. 50.00' },
        { name:'method', label:'Refund method', type:'select', value: app?.primary_payment_method || 'Original Payment Method', options:[
          { value:'Original Payment Method', label:'Original Payment Method' },
          { value:'Cash App', label:'Cash App' },
          { value:'Venmo', label:'Venmo' },
          { value:'PayPal', label:'PayPal' },
          { value:'Apple Pay', label:'Apple Pay' },
          { value:'Chime', label:'Chime' },
          { value:'ACH Transfer', label:'ACH / Bank Transfer' },
          { value:'Card', label:'Debit / Credit Card' },
        ]},
        { name:'notes', label:'Refund notes / reason', type:'textarea', rows:3, placeholder:'Optional notes about this refund…' },
        { name:'send_email', type:'checkbox', label:'Receipt', checkLabel:'Email official refund receipt to applicant', value:true }
      ]
    });
    if(!data) return;
    const notes = (data.notes || '').trim() || null;
    const refundAmt = data.amount !== '' && data.amount != null ? parseFloat(data.amount) : defaultAmt;
    if(data.amount !== '' && (!Number.isFinite(refundAmt) || refundAmt < 0)){
      S.toast('Enter a valid non-negative refund amount.', 'error');
      return;
    }
    const now = new Date().toISOString();
    const { error } = await CP.sb().from('applications')
      .update({ payment_status:'refunded', payment_notes:notes, updated_at: now })
      .eq('id', dbId);
    if(error){ S.toast('Error: ' + error.message, 'error'); return; }

    // Sync household member payment state in application_applicants
    if(app?.app_id){
      try {
        await CP.sb().from('application_applicants')
          .update({ payment_status:'refunded', application_payment_state:'Refunded', updated_at: now })
          .eq('app_id', app.app_id);
      } catch(_) {}
    }

    let receiptNumber = '';
    if(app?.app_id && Number.isFinite(refundAmt) && refundAmt > 0){
      try {
        const res = await S.callFn('/issue-payment-receipt', {
          app_id: app.app_id,
          receipt_type: 'refund',
          amount: refundAmt,
          payment_method: data.method || app.primary_payment_method || 'Original Payment Method',
          notes: notes || undefined,
          send_email: !!(data.send_email === 'on' || data.send_email === true || data.send_email === 'true'),
          manual_entry: true,
        });
        if(res?.ok && res.json?.receipt?.receipt_number){
          receiptNumber = res.json.receipt.receipt_number;
        }
      } catch(_) {}
    }
    S.toast(receiptNumber ? 'Marked as refunded. Receipt ' + receiptNumber + ' issued.' : 'Marked as refunded.', 'success');
    await loadApps();
  }

  // ───── Holding / Reservation Workflow ─────
  async function openHoldingSendSheet(dbId, appId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const detail = _detailState.get(String(dbId));
    let propDefaults = detail?.resState?.property || null;
    if(!propDefaults && app?.property_id){
      try {
        const { data: pRow } = await CP.sb()
          .from('properties')
          .select('default_reservation_amount,default_holding_period_hours,default_viewing_period_hours,reservation_terms_notes')
          .eq('id', app.property_id)
          .maybeSingle();
        if(pRow) propDefaults = pRow;
      } catch(_) {}
    }
    const due = new Date(Date.now() + 48 * 3600 * 1000);
    const dueStr = due.toISOString().slice(0,10);
    const curAmtRaw = app?.holding_fee_amount ?? propDefaults?.default_reservation_amount;
    const curAmt = curAmtRaw != null && Number(curAmtRaw) > 0 ? String(curAmtRaw) : '';
    const defaultHoldHrs = detail?.resState?.reservation?.holding_period_hours
      ?? propDefaults?.default_holding_period_hours
      ?? (app?.holding_period_days ? Number(app.holding_period_days) * 24 : '');
    const defaultViewHrs = detail?.resState?.reservation?.viewing_period_hours
      ?? propDefaults?.default_viewing_period_hours
      ?? '';
    const data = await S.formSheet({
      title: 'Create reservation offer · ' + name,
      submit: 'Create Offer',
      fields: [
        { name:'fee_amount', label:'Property reservation amount ($)', type:'number', value:curAmt, placeholder:'Enter property reservation amount' },
        { name:'due_date',   label:'Payment deadline (admin-set)', type:'date', value: dueStr, help:'Property remains OPEN to other applicants until reservation payment is verified.' },
        { name:'hold_hours', label:'Exclusive hold validity (hours · flexible per property)', type:'number', min:1, value: defaultHoldHrs !== '' ? String(defaultHoldHrs) : '', placeholder:'e.g. 48, 72, 168 (admin choice)', help:'Admin-only setting (never shown publicly before an offer). Any positive duration is allowed.' },
        { name:'view_hours', label:'Viewing window (hours · optional, <= hold validity)', type:'number', min:1, value: defaultViewHrs !== '' ? String(defaultViewHrs) : '', placeholder:'Leave blank to match hold validity' },
        { name:'payment_instructions', label:'Payment instructions', type:'textarea', rows:2, placeholder:'Coordinate payment privately via the applicant preferred method.' },
        { name:'refund_policy', label:'Documented refund policy', type:'textarea', rows:2, placeholder:'100% credited to move-in; 100% refundable anytime prior to lease signing.' },
        { name:'send_email', label:'Send Holding Deposit Instructions email (T-08) now', type:'checkbox', value:true }
      ]
    });
    if(!data) return;
    const amount = data.fee_amount ? parseFloat(data.fee_amount) : null;
    const dueIso = data.due_date ? new Date(data.due_date + 'T23:59:59').toISOString() : null;
    const holdHours = Math.round(Number(data.hold_hours || 0));
    if(!amount || amount <= 0){ S.toast('Enter a valid reservation amount greater than zero.', 'error'); return; }
    if(!dueIso){ S.toast('Select a valid payment deadline.', 'error'); return; }
    if(!Number.isFinite(holdHours) || holdHours < 1){ S.toast('Enter a valid hold validity duration of at least 1 hour.', 'error'); return; }
    const viewHoursRaw = data.view_hours !== '' && data.view_hours != null ? Math.round(Number(data.view_hours)) : holdHours;
    if(!Number.isFinite(viewHoursRaw) || viewHoursRaw < 1 || viewHoursRaw > holdHours){
      S.toast('Viewing window hours must be between 1 and the hold validity hours.', 'error');
      return;
    }
    const holdDaysForEmail = holdHours % 24 === 0 ? holdHours / 24 : undefined;
    const res = await CP.Applications.manageReservation('create_offer', {
      app_id: appId,
      amount,
      payment_due_at: dueIso,
      holding_period_hours: holdHours,
      viewing_period_hours: viewHoursRaw,
      payment_instructions: (data.payment_instructions || '').trim() || undefined,
      refund_policy: (data.refund_policy || '').trim() || undefined,
    });
    if(!res.ok){
      S.toast('Could not create reservation offer: ' + (res.error || 'Error'), 'error');
      return;
    }
    if(data.send_email){
      await autoSendEmail(appId, 'holding_fee_request', (data.payment_instructions || '').trim() || undefined, {
        fee_amount: amount,
        due_date: dueIso,
        hold_hours: holdHours,
        ...(holdDaysForEmail ? { hold_days: holdDaysForEmail } : {}),
      });
    }
    const holdLabel = holdHours % 24 === 0 ? `${holdHours / 24}-day` : `${holdHours}-hour`;
    S.toast(`Reservation offer created (${holdLabel} hold). Property stays open until payment is verified.`, 'success');
    await loadApps();
    await toggleDetail(dbId, true);
  }

  async function markHoldingPaid(dbId, appId, name){
    const app = _allData.find(a => String(a.id) === String(dbId));
    const amtStr = app?.holding_fee_amount ? String(app.holding_fee_amount) : '';
    const data = await S.formSheet({
      title: 'Verify & record reservation payment · ' + name,
      submit: 'Verify Payment & Hold Property',
      fields: [
        { name:'amount', label:'Verified reservation payment amount ($)', type:'number', value: amtStr, required:true, placeholder:'Exact offer amount' },
        { name:'payment_method', label:'Payment method', type:'select', value:'Cash App', options:[
          { value:'Cash App', label:'Cash App' },
          { value:'Venmo', label:'Venmo' },
          { value:'PayPal', label:'PayPal' },
          { value:'Apple Pay', label:'Apple Pay' },
          { value:'Chime', label:'Chime' },
          { value:'Debit / Credit Card', label:'Debit / Credit Card' },
          { value:'Bank Transfer / ACH', label:'Bank Transfer / ACH' },
          { value:'Money Order / Check', label:'Money Order / Check' },
        ]},
        { name:'transaction_ref', label:'Transaction / verification reference', required:true, placeholder:'e.g. TXN-884219' },
        { name:'send_email', type:'checkbox', label:'Email', checkLabel:'Send Reservation Payment Confirmed email + receipt to applicant', value:true },
      ]
    });
    if(!data) return;
    const amount = parseFloat(data.amount);
    const txRef = (data.transaction_ref || '').trim();
    if(!amount || amount <= 0 || !txRef){
      S.toast('Verified amount and transaction reference are required.', 'error');
      return;
    }
    const res = await CP.Applications.manageReservation('verify_payment', {
      app_id: appId,
      amount,
      payment_method: data.payment_method,
      transaction_ref: txRef,
      send_email: !!data.send_email,
    });
    if(!res.ok){
      S.toast('Verification failed: ' + (res.error || 'Error'), 'error');
      return;
    }
    S.toast('Reservation payment verified. Property placed on exclusive hold.', 'success');
    await loadApps();
    await toggleDetail(dbId, true);
  }

  async function undoHoldingPaid(dbId, appId){
    const data = await S.formSheet({
      title: 'Release reservation hold?',
      submit: 'Cancel & Release Hold',
      danger: true,
      fields: [
        { name:'reason', label:'Cancellation / release reason', required:true, placeholder:'e.g. Applicant requested release or refund issued' },
        { name:'refund_status', label:'Refund status', type:'select', value:'refunded', options:[
          { value:'refunded', label:'Refunded (100% Pre-Lease Refund)' },
          { value:'pending', label:'Pending Refund' },
          { value:'credited', label:'Credited' },
          { value:'none', label:'None (Unpaid / N/A)' },
          { value:'forfeited', label:'Forfeited (Post-Lease Execution Breach Only)' },
        ]}
      ]
    });
    if(!data) return;
    const targetAppId = appId || (_allData.find(a => String(a.id) === String(dbId))?.app_id);
    const res = await CP.Applications.manageReservation('cancel_or_expire', {
      app_id: targetAppId,
      reason: (data.reason || 'Released by admin').trim(),
      refund_status: data.refund_status || 'pending',
    });
    if(!res.ok){ S.toast('Error: ' + (res.error || 'Could not release hold'), 'error'); return; }
    S.toast('Reservation cancelled and property availability restored.', 'success');
    await loadApps();
    await toggleDetail(dbId, true);
  }

  function applyReservationStateToCard(dbId, resState, activeSmsKey){
    if(!resState) return;
    const state = _detailState.get(String(dbId)) || {};
    const app = _allData.find(a => String(a.id) === String(dbId)) || state.app;
    if(!app) return;
    if(resState.app) Object.assign(app, resState.app);
    state.app = app;
    state.resState = resState;
    if(activeSmsKey) state.activeSmsKey = activeSmsKey;
    _detailState.set(String(dbId), state);
    const inner = document.getElementById('detail-inner-' + dbId);
    if(inner){
      inner.innerHTML = renderDetail(app, state.applicants || [], state.docs || [], state.credits || [], state.storageFiles || [], resState, state.tourData || null, state.issuedDocs || [], state.receipts || []);
      if(state.activeSmsKey && state.activeSmsKey !== 'approval_instructions'){
        selectInlineSmsTemplate(dbId, state.activeSmsKey);
      }
    }
  }

  function selectInlineSmsTemplate(dbId, tplKey){
    const state = _detailState.get(String(dbId));
    if(!state || !state.app) return;
    const bundle = buildAdminSmsTemplates(state.app, state.resState);
    const tpl = bundle.templates[tplKey];
    if(!tpl) return;
    if(tpl.locked){
      S.toast('Reservation Confirmed SMS is locked until the reservation payment is verified and recorded.', 'warn');
      return;
    }
    state.activeSmsKey = tplKey;
    const box = document.getElementById('sms-admin-box-' + dbId);
    if(!box) return;
    box.outerHTML = renderAdminSmsPanelHtml(state.app, state.resState, tplKey);
  }

  function syncInlineSmsLinks(dbId){
    const phoneEl = document.getElementById('sms-admin-phone-' + dbId);
    const bodyEl = document.getElementById('sms-admin-body-' + dbId);
    const linkEl = document.getElementById('sms-admin-open-' + dbId);
    const countEl = document.getElementById('sms-admin-count-' + dbId);
    if(!bodyEl) return;
    const digits = (phoneEl ? phoneEl.value : '').replace(/[^+\d]/g, '');
    if(countEl) countEl.textContent = `${bodyEl.value.length} characters`;
    if(linkEl){
      linkEl.href = digits ? `sms:${digits}?body=${encodeURIComponent(bodyEl.value)}` : '#';
      linkEl.style.opacity = digits ? '1' : '.5';
      linkEl.style.pointerEvents = digits ? 'auto' : 'none';
    }
  }

  async function handleSaveResOffer(dbId, appId){
    const amount = parseFloat(document.getElementById('res-amt-' + dbId)?.value || '');
    const dueRaw = document.getElementById('res-due-' + dbId)?.value || '';
    const holdHrsRaw = (document.getElementById('res-hold-hrs-' + dbId)?.value || '').trim();
    const viewHrsRaw = (document.getElementById('res-view-hrs-' + dbId)?.value || '').trim();
    const holdHrs = holdHrsRaw !== '' ? parseInt(holdHrsRaw, 10) : NaN;
    const viewHrs = viewHrsRaw !== '' ? parseInt(viewHrsRaw, 10) : holdHrs;
    const instr = (document.getElementById('res-instr-' + dbId)?.value || '').trim();
    const refundPol = (document.getElementById('res-refund-pol-' + dbId)?.value || '').trim();
    const cancelTerms = (document.getElementById('res-cancel-pol-' + dbId)?.value || '').trim();
    const expPol = (document.getElementById('res-exp-pol-' + dbId)?.value || '').trim();
    const saveDef = !!document.getElementById('res-save-def-' + dbId)?.checked;
    if(!Number.isFinite(amount) || amount <= 0){ S.toast('Enter a valid reservation amount greater than zero.', 'error'); return; }
    if(!dueRaw){ S.toast('Select a future payment deadline.', 'error'); return; }
    if(!Number.isFinite(holdHrs) || holdHrs < 1){ S.toast('Enter holding validity hours (at least 1).', 'error'); return; }
    if(!Number.isFinite(viewHrs) || viewHrs < 1 || viewHrs > holdHrs){ S.toast('Viewing period hours must be between 1 and holding period hours.', 'error'); return; }
    const dueDate = new Date(dueRaw);
    if(isNaN(dueDate.getTime())){ S.toast('Invalid payment deadline.', 'error'); return; }
    const res = await CP.Applications.manageReservation('create_offer', {
      app_id: appId,
      amount,
      payment_due_at: dueDate.toISOString(),
      holding_period_hours: holdHrs,
      viewing_period_hours: viewHrs,
      payment_instructions: instr || null,
      refund_policy: refundPol || null,
      cancellation_terms: cancelTerms || null,
      expiration_policy: expPol || null,
      save_as_property_default: saveDef,
    });
    if(!res.ok){ S.toast('Could not save offer: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Reservation offer saved. Property remains open until payment is verified.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleVerifyResPayment(dbId, appId){
    const amount = parseFloat(document.getElementById('res-ver-amt-' + dbId)?.value || '');
    const method = document.getElementById('res-ver-method-' + dbId)?.value || '';
    const txRef = (document.getElementById('res-ver-ref-' + dbId)?.value || '').trim();
    const proofUrl = (document.getElementById('res-ver-proof-' + dbId)?.value || '').trim();
    const sendEmail = !!document.getElementById('res-ver-email-' + dbId)?.checked;
    if(!Number.isFinite(amount) || amount <= 0){ S.toast('Enter a valid verified amount.', 'error'); return; }
    if(!method || !txRef){ S.toast('Payment method and transaction reference are required.', 'error'); return; }
    const ok2 = await S.confirm({
      title: 'Verify & record reservation payment?',
      message: `Confirming ${fmtMoney(amount)} via ${method} (Ref: ${txRef}) will place this property on exclusive hold and credit 100% toward move-in.`,
      ok: 'Verify & Lock Property',
    });
    if(!ok2) return;
    const res = await CP.Applications.manageReservation('verify_payment', {
      app_id: appId,
      amount,
      payment_method: method,
      transaction_ref: txRef,
      payment_proof_url: proofUrl || null,
      send_email: sendEmail,
    });
    if(!res.ok){ S.toast('Verification failed: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Reservation payment verified and property held exclusively.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleCancelRes(dbId, appId){
    const reason = (document.getElementById('res-cancel-reason-' + dbId)?.value || '').trim();
    const refundStatus = document.getElementById('res-refund-status-' + dbId)?.value || 'none';
    if(!reason){ S.toast('Enter a cancellation/release reason.', 'error'); return; }
    const ok2 = await S.confirm({
      title: 'Cancel & release reservation?',
      message: 'If this property was paused for this reservation, availability will be restored automatically.',
      ok: 'Cancel & Release',
      danger: true,
    });
    if(!ok2) return;
    const res = await CP.Applications.manageReservation('cancel_or_expire', {
      app_id: appId,
      reason,
      refund_status: refundStatus,
    });
    if(!res.ok){ S.toast('Cancel failed: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Reservation released.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleScheduleTour(dbId, appId){
    const rawDt = document.getElementById('res-tour-dt-' + dbId)?.value || '';
    const notes = (document.getElementById('res-tour-notes-' + dbId)?.value || '').trim();
    if(!rawDt){ S.toast('Select a tour date and time.', 'error'); return; }
    const dt = new Date(rawDt);
    if(isNaN(dt.getTime())){ S.toast('Invalid tour date/time.', 'error'); return; }
    const res = await CP.Applications.manageReservation('schedule_tour', {
      app_id: appId,
      scheduled_at: dt.toISOString(),
      notes: notes || null,
    });
    if(!res.ok){ S.toast('Could not schedule tour: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Property tour scheduled.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleVerifyTourAttendee(dbId, appId){
    const attendeeName = (document.getElementById('idv-name-' + dbId)?.value || '').trim();
    const attendeeEmail = (document.getElementById('idv-email-' + dbId)?.value || '').trim();
    const attendeePhone = (document.getElementById('idv-phone-' + dbId)?.value || '').trim();
    const idType = document.getElementById('idv-type-' + dbId)?.value || '';
    const idLast4 = (document.getElementById('idv-last4-' + dbId)?.value || '').trim();
    const status = document.getElementById('idv-status-' + dbId)?.value || 'verified';
    const exc = (document.getElementById('idv-exc-' + dbId)?.value || '').trim();
    if(!attendeeName || !idType){ S.toast('Attendee name and Government ID type are required.', 'error'); return; }
    if(status === 'verified' && !idLast4){ S.toast('Enter the last 4 characters of the Government ID reference.', 'error'); return; }
    if(status === 'exception_approved' && exc.length < 5){ S.toast('Document an exception reason of at least 5 characters.', 'error'); return; }
    const res = await CP.Applications.manageReservation('verify_tour_attendee', {
      app_id: appId,
      attendee_name: attendeeName,
      attendee_email: attendeeEmail || null,
      attendee_phone: attendeePhone || null,
      government_id_type: idType,
      id_reference_last4: idLast4 || null,
      verification_status: status,
      exception_reason: status === 'exception_approved' ? exc : null,
      notes: status !== 'exception_approved' && exc ? exc : null,
    });
    if(!res.ok){ S.toast('ID verification error: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Tour attendee Government ID verification recorded.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleCompleteTour(dbId, appId){
    const viewingNotes = (document.getElementById('tour-complete-notes-' + dbId)?.value || '').trim();
    const exceptionReason = (document.getElementById('tour-complete-exc-' + dbId)?.value || '').trim();
    const res = await CP.Applications.manageReservation('complete_tour', {
      app_id: appId,
      viewing_notes: viewingNotes || null,
      exception_reason: exceptionReason || null,
    });
    if(!res.ok){ S.toast('Cannot complete tour: ' + (res.error || 'Error'), 'error'); return; }
    S.toast('Property tour marked completed.', 'success');
    applyReservationStateToCard(dbId, res.data);
  }

  async function handleLogSmsAction(dbId, appId, tplKey, tplLabel, deliveryAction){
    const state = _detailState.get(String(dbId)) || {};
    const phone = (document.getElementById('sms-admin-phone-' + dbId)?.value || '').trim();
    const bodyEl = document.getElementById('sms-admin-body-' + dbId);
    const body = (bodyEl?.value || '').trim();
    if(!body){ S.toast('SMS message body cannot be empty.', 'error'); return; }
    if(deliveryAction === 'copied'){
      try {
        await navigator.clipboard.writeText(body);
        S.toast('SMS template copied and logged for audit.', 'success');
      } catch {
        if(bodyEl){ bodyEl.focus(); bodyEl.select(); document.execCommand('copy'); }
        S.toast('SMS template copied and logged.', 'success');
      }
    }
    const bundle = state.app ? buildAdminSmsTemplates(state.app, state.resState) : { renderedTerms: {} };
    const res = await CP.Applications.manageReservation('log_or_send_sms', {
      app_id: appId,
      template_key: tplKey,
      template_label: tplLabel,
      recipient_phone: phone || null,
      message_body: body,
      rendered_terms: bundle.renderedTerms,
      delivery_action: deliveryAction,
    });
    if(!res.ok){
      S.toast(res.error || 'Could not log SMS action.', 'error');
      return;
    }
    if(deliveryAction === 'opened_sms_app'){
      S.toast('Messages app opened and action logged for audit.', 'success');
    }
    applyReservationStateToCard(dbId, res.data, tplKey);
  }

  // ───── Lifecycle Email Hub (v3.0 — EN + ES, 28-Template Library) ─────
  const RESEND_TYPE_DESC = {
    application_incomplete: { label: 'T-02 · Application Incomplete', desc: 'Requests missing items before 24–48 hr review begins.' },
    under_review: { label: 'T-03/04 · Under Review (24–48h)', desc: 'Confirms active verification and underwriting review (24–48 hrs).' },
    additional_info_required: { label: 'T-03 · Additional Info Required', desc: 'Requests clarification or verification docs during active review.' },
    processing_update: { label: 'T-04 · Processing Status Update', desc: 'Calm progress update confirming review remains underway.' },
    approved: { label: 'T-05 · Application Approved', desc: 'Sends final approval BEFORE requesting holding deposit.' },
    conditional_approval: { label: 'T-06 · Conditional Approval', desc: 'Offers conditional approval stating the specific requirement.' },
    denied: { label: 'T-07 · Not Approved (+ 2 Credits)', desc: 'Decision notice + auto-issues 2 application credits on paid files.' },
    waitlisted: { label: 'Waitlisted (Priority Alternate)', desc: 'Holds applicant as qualified alternate with no deposit required.' },
    payment_confirmed: { label: 'T-17 · App Fee Payment Confirmed', desc: 'Official numbered receipt + activates 24–48 hr review.' },
    holding_fee_request: { label: 'T-08 · Holding Deposit Instructions', desc: 'Custom amount, admin-configured hold & payment window & 100% pre-lease refund terms.' },
    holding_payment_reminder: { label: 'T-09 · Holding Deposit Reminder', desc: 'Reminder before reservation deadline closes.' },
    holding_fee_received: { label: 'T-10 · Holding Deposit Receipt', desc: 'Verifies holding deposit & sends official numbered receipt.' },
    property_reserved: { label: 'T-11 · Property Officially Reserved', desc: 'Confirms unit is off-market with exclusive hold window.' },
    lease_preparation: { label: 'T-12 · Lease Preparation Notice', desc: 'Confirms legal names, dates & terms before lease packet sends.' },
    lease_signing_reminder: { label: 'T-14 · Lease Signature Reminder', desc: 'Friendly reminder that lease e-signature is pending.' },
    move_in_statement: { label: 'T-16 · Move-In Statement', desc: 'Itemized total minus verified holding credit = net balance due.' },
    move_in_prep: { label: 'T-18 · Move-In Prep Guide', desc: 'Utilities, renters insurance, logistics & balance checklist.' },
    movein_confirmed: { label: 'T-19 · Move-In Date Confirmed', desc: 'Confirms scheduled handover date, ID check & instructions.' },
    key_handover: { label: 'T-20 · Property Handover Confirmed', desc: 'Logs possession transfer, keys & 7-day condition report window.' },
    welcome_home: { label: 'T-21 · Welcome to Your New Home', desc: 'Resident quick-start guide (portal, maintenance, essentials).' },
    post_move_in_followup: { label: 'T-22 · 48-Hour Move-In Check-In', desc: 'Proactive 48-hour check-in + condition report reminder.' },
    condition_report_reminder: { label: 'T-28 · Condition Report Reminder', desc: 'Day-5/6 reminder before 7-day inspection window closes.' },
    first_rent_reminder: { label: 'T-27 · First Recurring Rent Reminder', desc: 'Month-2 reminder highlighting any prorated balance.' },
    missed_deadline: { label: 'T-23 · Missed Deadline Notice', desc: 'Formal notice when an action window has passed.' },
    client_withdrawal: { label: 'T-24 · Client Withdrawal Confirmation', desc: 'Closes file; auto-issues 2 credits on paid pre-review withdrawal.' },
    transaction_cancellation: { label: 'T-25 · Transaction Cancelled (Refund)', desc: 'Full refund + Tenant Protection Guarantee rematch notice.' },
    duplicate_application: { label: 'T-26 · Duplicate App Consolidated', desc: 'Archives duplicate submission and points to earliest App ID.' },
    lease_expiry_alert: { label: 'Admin · Lease Expiry Alert', desc: 'Internal alert when unsigned lease deadline expires.' },
    admin_review_summary: { label: 'Admin · Reservation Summary', desc: 'Internal summary email for lease preparation.' }
  };
  async function openResendSheet(appId, currentStatus, name){
    const defaultType = ({ approved:'approved', conditionally_approved:'conditional_approval', denied:'denied', waitlisted:'waitlisted', under_review:'under_review' })[currentStatus] || 'approved';
    const options = Object.keys(RESEND_TYPE_DESC).map(k => ({ value:k, label: RESEND_TYPE_DESC[k].label }));
    const data = await S.formSheet({
      title: 'Send Lifecycle Email · ' + name,
      submit: 'Send email',
      fields: [
        { name:'type', label:'Email template (EN + ES)', type:'select', value:defaultType, options },
        { name:'locale', label:'Language', type:'select', value:'', options:[{ value:'', label:'Auto (Applicant preference)' }, { value:'en', label:'English' }, { value:'es', label:'Spanish (Español)' }] },
        { name:'hold_days', label:'Hold window days (optional, admin-set for Holding Deposit)', type:'number', value:'' },
        { name:'withdrawal_stage', label:'Withdrawal stage (only for T-24)', type:'select', value:'paid_pre_review', options:[{ value:'unpaid', label:'Before payment ($0)' }, { value:'paid_pre_review', label:'Paid, before review (auto 2 credits)' }, { value:'paid_in_review', label:'Paid, during/after review' }, { value:'holding_stage', label:'Holding deposit stage' }] },
        { name:'message', label:'Optional custom note / condition / reason', type:'textarea', rows:3, help:'Included cleanly in templates supporting custom notes, conditions, or reasons.' }
      ]
    });
    if(!data) return;
    const extra = {};
    if(data.locale) extra.locale = data.locale;
    if(data.hold_days) extra.hold_days = Number(data.hold_days);
    if(data.type === 'client_withdrawal') extra.withdrawal_stage = data.withdrawal_stage;
    if(data.type === 'conditional_approval' && data.message) extra.condition_text = data.message;
    await autoSendEmail(appId, data.type, data.message || undefined, extra);
  }
  function openSmsDispatch(details){
    document.getElementById('sms-dispatch-dialog')?.remove();
    const appId = details.appId || '';
    const firstName = details.firstName || 'there';
    const address = details.address || 'your property';
    const phone = details.phone || '';
    const email = details.email || 'your email address';
    const method = details.method || 'preferred method';
    const feeLabel = fmtFeeShort(details.fee != null ? details.fee : 50);
    const holdingPaid = details.holdingPaid === true;
    const resAmountLabel = details.resAmount && Number(details.resAmount) > 0
      ? fmtMoney(Number(details.resAmount))
      : '[Reservation Amount — Confirm Terms in Admin Panel]';
    const portalUrl = `${window.location.origin}/tenant/portal.html?app_id=${encodeURIComponent(appId)}`;
    const signingUrl = details.signToken
      ? `${window.location.origin}/lease-sign.html?token=${encodeURIComponent(details.signToken)}`
      : portalUrl;
    const templates = {
      intake: `Hello ${firstName}, this is the Choice Properties Leasing Desk regarding your rental application for ${address} (Ref: #${appId}).\n\nWe received your application with ${method} listed as your preferred payment method for the ${feeLabel} application fee. A Choice Properties coordinator can finalize your fee arrangement here via text so we can begin underwriting review.\n\nTrack your live status anytime in your portal:\n${portalUrl}\n\nNote: We also emailed your confirmation to ${email} (check spam/promotions if not visible).`,
      fee: `Hello ${firstName}, your ${feeLabel} application screening fee for ${address} has been received and verified by Choice Properties.\n\nYour official stamped receipt has been generated. You can access your file and view your receipt directly in your resident portal here:\n${portalUrl}\n\nYour full file is now with our underwriting department. We have also emailed a copy of your receipt to ${email} (please check your spam/junk folder if not visible).`,
      approved: `Hello ${firstName}, congratulations! Your rental application for ${address} (Ref: ${appId}) has been approved by Choice Properties.\n\nImportant: This property is NOT reserved yet and remains open until your reservation payment (${resAmountLabel}) is verified and recorded.\n\n100% of your verified reservation deposit is credited toward your move-in balance. Review your application and reservation details here:\n${portalUrl}\n\nReply directly to this message or reach out through your resident portal to coordinate your reservation.`,
      holding: holdingPaid
        ? `Hello ${firstName}, Choice Properties has verified and recorded your reservation payment (${resAmountLabel}) for ${address} (Ref: ${appId}).\n\nThis home is now placed on exclusive hold for you, and 100% of your reservation deposit is credited toward your move-in balance.\n\nView your receipt and live status in your portal:\n${portalUrl}\n\nOur Choice Properties team is coordinating your tour and preparing your Residential Lease Agreement.`
        : `LOCKED TEMPLATE: Reservation payment has NOT been verified and recorded for ${appId}. Verify payment first in the application detail Reservation panel before confirming any hold.`,
      lease: `Hello ${firstName}, your official Residential Lease Agreement for ${address} is prepared by Choice Properties and ready for electronic signature!\n\nPlease review and execute your agreement securely using your signing link:\n${signingUrl}\n\nA direct signing copy was also dispatched to ${email}. Please check your spam or promotions folder if needed.`,
      executed: `Welcome home, ${firstName}! Your lease for ${address} has been fully countersigned and finalized by Choice Properties.\n\nYour executed lease package and move-in orientation guide are now available in your resident portal:\n${portalUrl}\n\nWe also emailed your executed documents to ${email}.`,
      handover: `Hello ${firstName}, today is your official move-in day for ${address} with Choice Properties!\n\nYour electronic lockbox / keypad access code is: [ENTER_CODE]\n(Code activates at 9:00 AM local time).\n\nPlease complete your 7-Day Move-In Condition Report in your portal:\n${portalUrl}\n\nFull move-in packet has been emailed to ${email}.`,
    };
    const stages = [
      ['intake', 'Stage 1 · New application'],
      ['fee', 'Stage 2 · Application fee received'],
      ['approved', 'Stage 3 · Approved – Reservation Instructions'],
      ['holding', holdingPaid ? 'Stage 4 · Reservation Confirmed – Property Secured' : 'Stage 4 · Reservation Confirmed (LOCKED — Unpaid)'],
      ['lease', 'Stage 5 · Lease ready to sign'],
      ['executed', 'Stage 6 · Lease fully executed'],
      ['handover', 'Stage 7 · Key handover'],
    ];
    const overlay = document.createElement('div');
    overlay.id = 'sms-dispatch-dialog';
    overlay.innerHTML = `<style>
      #sms-dispatch-dialog{position:fixed;inset:0;z-index:10000;background:rgba(15,25,22,.58);display:grid;place-items:center;padding:18px}
      #sms-dispatch-dialog .sms-panel{width:min(100%,620px);max-height:min(90dvh,760px);overflow:auto;background:#fff;border-radius:7px;box-shadow:0 24px 80px rgba(0,0,0,.28);padding:22px;color:#172321}
      #sms-dispatch-dialog .sms-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:18px}
      #sms-dispatch-dialog h2{margin:0;font-size:1.1rem;font-weight:750;letter-spacing:0}
      #sms-dispatch-dialog .sms-sub{margin:5px 0 0;color:#65716d;font-size:.8rem}
      #sms-dispatch-dialog label{display:block;margin:12px 0 6px;font-size:.73rem;font-weight:700;color:#42514b}
      #sms-dispatch-dialog input,#sms-dispatch-dialog select,#sms-dispatch-dialog textarea{width:100%;border:1px solid #ccd6d1;border-radius:4px;background:#fff;color:#172321;padding:10px 11px;font:500 .88rem 'DM Sans',sans-serif}
      #sms-dispatch-dialog textarea{min-height:240px;resize:vertical;line-height:1.55}
      #sms-dispatch-dialog .sms-foot{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:14px;flex-wrap:wrap}
      #sms-dispatch-dialog .sms-actions{display:flex;align-items:center;gap:8px}
      #sms-dispatch-dialog button,#sms-dispatch-dialog a{min-height:38px;border:0;border-radius:4px;padding:9px 13px;font:700 .82rem 'DM Sans',sans-serif;text-decoration:none;cursor:pointer}
      #sms-dispatch-dialog .sms-copy{background:#176345;color:#fff}
      #sms-dispatch-dialog .sms-native{background:#edf3ef;color:#234b3b}
      #sms-dispatch-dialog .sms-close{padding:7px 10px;background:#f0f3f1;color:#394841}
      #sms-dispatch-dialog .sms-count{color:#65716d;font-size:.72rem}
      @media(max-width:520px){#sms-dispatch-dialog{padding:0;align-items:end}#sms-dispatch-dialog .sms-panel{width:100%;max-height:94dvh;border-radius:8px 8px 0 0;padding:20px 16px calc(18px + env(safe-area-inset-bottom))}#sms-dispatch-dialog textarea{min-height:34dvh}}
    </style>
    <section class="sms-panel" role="dialog" aria-modal="true" aria-labelledby="sms-title">
      <header class="sms-head"><div><h2 id="sms-title">Quick SMS Dispatch</h2><p class="sms-sub">${S.esc(firstName)} · ${S.esc(address)}</p></div><button type="button" class="sms-close" data-sms-close aria-label="Close SMS dispatch"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
      <label for="sms-stage">Milestone</label><select id="sms-stage">${stages.map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select>
      <label for="sms-phone">Applicant phone</label><input id="sms-phone" type="tel" value="${S.esc(phone)}" autocomplete="tel">
      <label for="sms-message">Message</label><textarea id="sms-message" maxlength="1600"></textarea>
      <footer class="sms-foot"><span id="sms-count" class="sms-count"></span><div class="sms-actions"><a id="sms-native" class="sms-native" href="#" hidden><i class="fas fa-message" aria-hidden="true"></i> Open Messages</a><button type="button" class="sms-copy" id="sms-copy"><i class="fas fa-copy" aria-hidden="true"></i> Copy message</button></div></footer>
    </section>`;
    document.body.appendChild(overlay);
    const stageSelect = overlay.querySelector('#sms-stage');
    const messageField = overlay.querySelector('#sms-message');
    const phoneField = overlay.querySelector('#sms-phone');
    const nativeLink = overlay.querySelector('#sms-native');
    const count = overlay.querySelector('#sms-count');

    function updateNativeLink(){
      const digits = phoneField.value.replace(/[^+\d]/g, '');
      nativeLink.hidden = !digits;
      nativeLink.href = digits ? `sms:${digits}?body=${encodeURIComponent(messageField.value)}` : '#';
      count.textContent = `${messageField.value.length} characters`;
    }
    function setStage(){ messageField.value = templates[stageSelect.value]; updateNativeLink(); }
    stageSelect.addEventListener('change', setStage);
    messageField.addEventListener('input', updateNativeLink);
    phoneField.addEventListener('input', updateNativeLink);
    overlay.addEventListener('click', event => {
      if(event.target === overlay || event.target.closest('[data-sms-close]')) overlay.remove();
    });
    overlay.querySelector('#sms-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(messageField.value);
        S.toast('SMS copied to clipboard.', 'success');
      } catch {
        messageField.focus();
        messageField.select();
        const copied = document.execCommand('copy');
        S.toast(copied ? 'SMS copied to clipboard.' : 'Select and copy the message.', copied ? 'success' : 'warn');
      }
    });
    const onEscape = event => {
      if(event.key === 'Escape'){
        overlay.remove();
        document.removeEventListener('keydown', onEscape);
      }
    };
    document.addEventListener('keydown', onEscape);
    setStage();
    stageSelect.focus();
  }

  // ───── Notes ─────
  async function saveNotes(id){
    const ta = document.getElementById('notes-' + id);
    if(!ta) return;
    const { ok, error } = await CP.Applications.saveNotes(id, ta.value);
    if(!ok){ S.toast('Error: ' + error, 'error'); return; }
    S.toast('Notes saved.');
  }

  // ───── Documents, SSN Reveal, Consent, Contacted, Review Summary ─────
  function triggerExternalDownload(url){
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function switchApplicantTab(appId, idx){
    document.querySelectorAll(`.app-tab[data-app="${appId}"]`).forEach(btn => {
      btn.classList.toggle('active', String(btn.dataset.idx) === String(idx));
    });
    document.querySelectorAll(`.app-tab-pane[data-pane-app="${appId}"]`).forEach(pane => {
      pane.classList.toggle('active', String(pane.dataset.paneIdx) === String(idx));
    });
  }

  function hideSsnSlot(slotId){
    if(_ssnTimers.has(slotId)){ clearTimeout(_ssnTimers.get(slotId)); _ssnTimers.delete(slotId); }
    const slot = document.getElementById('ssn-slot-' + slotId);
    if(!slot) return;
    const masked = slot.dataset.masked || '•••-••-****';
    slot.innerHTML = `<span class="ssn-code">${S.esc(masked)}</span>`;
  }

  async function revealApplicantSsn(applicantId, slotId, name, last4){
    if(!applicantId) return;
    const data = await S.formSheet({
      title: 'Reveal Full SSN · ' + (name || 'Applicant'),
      submit: 'Decrypt & Reveal (Audited)',
      fields: [
        { name:'reason', label:'Audit reason (required, min 3 characters)', required:true, placeholder:'e.g. Underwriting credit & background verification' }
      ]
    });
    if(!data) return;
    const reason = (data.reason || '').trim();
    if(reason.length < 3){ S.toast('Please enter an audit reason (at least 3 characters).', 'error'); return; }
    S.toast('Decrypting SSN…');
    const res = await CP.Applications.revealApplicantSsn(applicantId, reason);
    if(!res.ok || !res.data?.ssn){
      S.toast('SSN reveal failed: ' + (res.error || res.data?.error || 'Unavailable'), 'error');
      return;
    }
    if(res.data.encrypted_available === false){
      S.toast(res.data.note || 'Only the last 4 digits were collected for this applicant.', 'info');
      return;
    }
    const slot = document.getElementById('ssn-slot-' + slotId);
    if(!slot) return;
    slot.dataset.applicantId = applicantId;
    slot.dataset.name = name || '';
    slot.dataset.last4 = last4 || '';
    const fullSsn = String(res.data.ssn);
    slot.innerHTML = `
      <span class="ssn-code" style="color:var(--warning)">${S.esc(fullSsn)}</span>
      <button class="btn-act" data-action="copy-ssn" data-ssn="${S.esc(fullSsn)}">Copy</button>
      <button class="btn-act" data-action="hide-ssn" data-slot-id="${S.esc(slotId)}">Hide</button>
      <span class="text-xs muted">(auto-hides in 30s)</span>`;
    if(_ssnTimers.has(slotId)) clearTimeout(_ssnTimers.get(slotId));
    _ssnTimers.set(slotId, setTimeout(() => hideSsnSlot(slotId), 30000));
    S.toast('Full SSN revealed and recorded in audit log.', 'success');
  }

  async function markContacted(dbId, appId){
    const user = await CP.Auth.getUser().catch(() => null);
    const { ok, error } = await CP.Applications.markContacted(dbId, appId, user?.email || 'admin');
    if(!ok){ S.toast('Could not mark contacted: ' + error, 'error'); return; }
    S.toast('Marked as contacted.', 'success');
    await loadApps();
  }

  async function sendReviewSummary(appId, name){
    const ok2 = await S.confirm({
      title: 'Send admin review summary?',
      message: 'Emails the internal review summary packet for ' + (name || appId) + ' to the admin inbox.',
      ok: 'Send summary'
    });
    if(!ok2) return;
    await autoSendEmail(appId, 'admin_review_summary');
  }

  async function sendConsentInvitation(dbId, applicationId, applicantId){
    S.toast('Sending screening consent email…');
    const res = await CP.Applications.sendCoApplicantConsent(applicationId, applicantId || undefined);
    if(!res.ok){ S.toast('Consent email failed: ' + (res.error || 'Error'), 'error'); return; }
    const sent = res.data?.sent_count ?? 1;
    S.toast(`Sent ${sent} screening consent email${sent===1?'':'s'}.`, 'success');
    await toggleDetail(dbId, true);
  }

  async function reviewDocument(docId, reviewStatus, dbId){
    let notes = '';
    if(reviewStatus === 'rejected'){
      const f = await S.formSheet({
        title: 'Reject document',
        submit: 'Mark Rejected',
        danger: true,
        fields: [{ name:'notes', label:'Rejection reason (optional)', type:'textarea', rows:2, placeholder:'e.g. Blurry image, please re-upload' }]
      });
      if(!f) return;
      notes = (f.notes || '').trim();
    }
    const user = await CP.Auth.getUser().catch(() => null);
    const { ok, error } = await CP.Applications.updateDocumentReview(docId, reviewStatus, notes, user?.email || 'admin');
    if(!ok){ S.toast('Could not update document: ' + error, 'error'); return; }
    S.toast('Document marked ' + reviewStatus + '.', 'success');
    await toggleDetail(dbId, true);
  }

  async function handleRoleChange(sel){
    const dbId = sel.dataset.dbId;
    const applicantId = sel.dataset.applicantId;
    const prevRole = sel.dataset.prevRole || 'co_applicant';
    const nextRole = sel.value;
    if(!dbId || !applicantId || !nextRole || nextRole === prevRole) return;

    const ok2 = await S.confirm({
      title: 'Change household member role?',
      message: 'Changing role recalculates occupying adult count, separated household income, and screening fees automatically.',
      ok: 'Update Role',
    });
    if(!ok2){ sel.value = prevRole; return; }

    sel.disabled = true;
    try {
      const user = await CP.Auth.getUser().catch(() => null);
      const { ok, error } = await CP.Applications.updateApplicantRole(dbId, applicantId, nextRole, { actor: user?.email || 'admin' });
      if(!ok){
        S.toast('Role update failed: ' + (error || 'Error'), 'error');
        sel.value = prevRole;
        return;
      }
      S.toast('Role updated and household fees/income recalculated.', 'success');
      await loadApps();
      const reopened = document.getElementById('detail-' + dbId);
      if(reopened){
        reopened.classList.add('open');
        const chev = document.getElementById('chev-' + dbId);
        if(chev) chev.classList.add('open');
        await toggleDetail(dbId, true);
      }
    } finally {
      sel.disabled = false;
    }
  }

  async function loadDocs(dbId, appId){
    const container = document.getElementById('docs-' + dbId);
    if(!container) return;
    container.innerHTML = '<span class="text-sm muted">Refreshing…</span>';
    try {
      const state = _detailState.get(String(dbId)) || {};
      const [docsRes, files] = await Promise.all([
        CP.Applications.getDocuments(appId),
        listAllAppStorageFiles(appId)
      ]);
      const docs = docsRes.ok ? docsRes.data : [];
      container.innerHTML = renderDocsListHtml(dbId, appId, docs, files || [], state.applicants || []);
    } catch(e){ container.innerHTML = '<span class="text-sm" style="color:var(--danger)">Error loading docs.</span>'; }
  }
  async function downloadDoc(path, bucket){
    const { data, error } = await CP.sb().storage.from(bucket || 'application-docs').createSignedUrl(path, 300);
    if(error || !data?.signedUrl){ S.toast('Could not get download link', 'error'); return; }
    triggerExternalDownload(data.signedUrl);
  }

  async function requestReceipt(appId, receiptType){
    const session = await CP.Auth.getSession();
    if(!session?.access_token) throw new Error('Session expired. Please sign in again.');
    const response = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/issue-payment-receipt', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'apikey':CONFIG.SUPABASE_ANON_KEY, 'Authorization':'Bearer ' + session.access_token },
      body:JSON.stringify({ app_id:appId, receipt_type:receiptType })
    });
    const result = await response.json().catch(() => ({}));
    if(!response.ok || !result.receipt?.id) throw new Error(result.error || 'Could not issue receipt.');
    return result.receipt;
  }

  async function issueReceipt(appId, receiptType){
    try {
      const receipt = await requestReceipt(appId, receiptType);
      S.toast('Receipt issued: ' + receipt.receipt_number, 'success');
      triggerExternalDownload('/receipt.html?receipt_id=' + encodeURIComponent(receipt.id));
    } catch(error) {
      S.toast('Receipt error: ' + (error.message || 'Could not issue receipt.'), 'error');
    }
  }

  async function openManualReceiptSheet(dbId, appId, name){
    const state = _detailState.get(String(dbId)) || {};
    const members = Array.isArray(state.applicants) ? state.applicants.filter(a => a && a.id) : [];
    const fields = [
      { name:'receipt_type', label:'Payment / Ledger Category', type:'select', value:'move_in_balance', options:[
        { value:'move_in_balance',  label:'Move-In Balance Payment' },
        { value:'security_deposit', label:'Security Deposit' },
        { value:'monthly_rent',     label:'Monthly Rent' },
        { value:'holding_deposit',  label:'Holding Deposit' },
        { value:'application_fee',  label:'Application Screening Fee' },
        { value:'late_fee',         label:'Late Payment Fee' },
        { value:'refund',           label:'Official Refund Issued (100% Credit/Return)' },
      ]},
    ];
    if(members.length > 1){
      fields.push({
        name:'applicant_id',
        label:'Paying Household Member (optional — for split fees)',
        type:'select',
        value:'',
        options:[
          { value:'', label:'Whole Household / Primary Applicant' },
          ...members.map(m => ({
            value: String(m.id),
            label: ([m.first_name, m.last_name].filter(Boolean).join(' ') || m.email || 'Member') + (m.is_primary ? ' (Primary)' : ' (' + (m.role || m.applicant_type || 'Member') + ')') + (m.payment_status === 'paid' ? ' · Paid' : '')
          })),
        ],
      });
    }
    fields.push(
      { name:'amount', label:'Amount ($)', type:'number', required:true, placeholder:'e.g. 50.00' },
      { name:'payment_method', label:'Payment Method', type:'select', value:'Cash App', options:[
        { value:'Cash App', label:'Cash App' },
        { value:'Venmo', label:'Venmo' },
        { value:'Apple Pay', label:'Apple Pay' },
        { value:'PayPal', label:'PayPal' },
        { value:'Chime', label:'Chime' },
        { value:'ACH Transfer', label:'ACH / Bank Transfer' },
        { value:'Card', label:'Debit / Credit Card' },
        { value:'Money Order / Cashier Check', label:'Money Order / Cashier\'s Check' },
      ]},
      { name:'transaction_ref', label:'Transaction / Confirmation Reference', placeholder:'External transaction ID or check #' },
      { name:'paid_at', label:'Payment Date (YYYY-MM-DD)', value:new Date().toISOString().slice(0,10) },
      { name:'notes', label:'Ledger Notes (optional)', type:'textarea', rows:2, placeholder:'e.g. Credited toward move-in settlement balance' },
      { name:'send_email', type:'checkbox', label:'Delivery', checkLabel:'Email receipt PDF to payer immediately', value:true },
    );
    const form = await S.formSheet({
      title: 'Record Payment / Issue Official Receipt · ' + (name || appId),
      submit: 'Issue Numbered Receipt',
      fields,
    });
    if(!form) return;
    const amt = Number(form.amount);
    if(!Number.isFinite(amt) || amt <= 0){ S.toast('Enter a valid amount greater than zero.', 'error'); return; }
    S.toast('Issuing official receipt PDF…');
    const res = await S.callFn('/issue-payment-receipt', {
      app_id: appId,
      applicant_id: (form.applicant_id || '').trim() || undefined,
      receipt_type: form.receipt_type,
      amount: amt,
      payment_method: form.payment_method,
      transaction_ref: (form.transaction_ref || '').trim() || undefined,
      paid_at: form.paid_at ? new Date(form.paid_at + 'T12:00:00Z').toISOString() : undefined,
      notes: (form.notes || '').trim() || undefined,
      send_email: !!form.send_email,
      manual_entry: true,
    });
    if(!res?.ok){ S.toast('Receipt failed: ' + (res?.json?.error || 'Server error'), 'error'); return; }
    S.toast('Issued ' + (res.json?.receipt?.receipt_number || 'receipt') + (res.json?.email_sent ? ' & emailed!' : '!'), 'success');
    await toggleDetail(dbId, true);
    if(res.json?.receipt?.id){
      triggerExternalDownload('/receipt.html?receipt_id=' + encodeURIComponent(res.json.receipt.id));
    }
  }

  async function openIssueDocSheet(dbId, appId, docKindRaw, name){
    const isFormalNotice = docKindRaw === 'formal_notice';
    const isSituationalPicker = docKindRaw === 'situational_picker';
    const isCustomLetter = docKindRaw === 'custom_official_letter';
    const DOC_LABELS = {
      holding_agreement: 'Holding Deposit Agreement',
      approval_letter: 'Official Approval Letter',
      conditional_approval: 'Conditional Approval Letter',
      move_in_statement: 'Move-In Settlement Statement',
      welcome_packet: 'Resident Welcome Packet',
      residency_verification: 'Official Proof of Residency Letter',
      rental_verification_vor: 'Certified Verification of Rent (VOR)',
      zero_balance_clearance: 'Zero-Balance ($0.00) Clearance Certificate',
      payment_arrangement: 'Payment Plan & Promise-to-Pay Agreement',
      holding_refund_release: 'Holding Deposit 100% Refund & Release Notice',
      key_surrender_receipt: 'Key Surrender & Possession Return Receipt',
      adverse_action_notice: 'Official Adverse Action Notice (FCRA)',
      application_credit_cert: 'Application Credit Certificate (2 Credits)',
      formal_notice: 'Formal Lease / Resident Notice',
      situational_picker: 'Compliance, Release or Trust Memo',
      custom_official_letter: 'Custom Official Executive Letter',
    };
    const fields = [];
    if(isFormalNotice){
      fields.push({ name:'doc_kind', label:'Notice Type', type:'select', value:'renewal_offer', options:[
        { value:'renewal_offer', label:'Lease Renewal Offer' },
        { value:'late_rent_notice', label:'Late Rent Notice' },
        { value:'pay_or_quit', label:'Statutory Notice to Pay or Vacate' },
        { value:'notice_of_entry', label:'Official Notice of Property Entry' },
        { value:'lease_amendment_summary', label:'Executed Lease Amendment Summary' },
      ]});
    }
    if(isSituationalPicker){
      fields.push({ name:'doc_kind', label:'Situational / Compliance / Trust Template', type:'select', value:'early_termination_release', options:[
        { value:'early_termination_release', label:'Mutual Lease Termination & Early Release' },
        { value:'lease_violation_notice', label:'Official Notice of Lease Violation (Cure Notice)' },
        { value:'violation_cleared_memo', label:'Lease Violation Resolved & Good Standing Memo' },
        { value:'vacate_acknowledgment', label:'Intent to Vacate & Closeout Acknowledgment' },
        { value:'payment_authorization_memo', label:'Anti-Scam & Verified Payment Protocol Memo' },
        { value:'property_representation', label:'Property Representation Certificate' },
        { value:'maintenance_work_order', label:'Maintenance Work Order Authorization Proof' },
      ]});
    }
    fields.push({ name:'locale', label:'Document Language', type:'select', value:'en', options:[
      { value:'en', label:'English (EN)' },
      { value:'es', label:'Spanish / Español (ES)' },
    ]});
    if(isCustomLetter){
      fields.push({ name:'category', label:'Division', type:'select', value:'executive', options:[
        { value:'executive', label:'Executive Administration' },
        { value:'verification', label:'Official Verification Office' },
        { value:'financial', label:'Financial & Ledger Operations' },
        { value:'compliance', label:'Lease Compliance & Notices' },
        { value:'settlement', label:'Settlement & Release Office' },
      ]});
      fields.push({ name:'title', label:'Letter Title *', required:true, placeholder:'e.g. Official Account Accommodation Letter' });
      fields.push({ name:'subject', label:'Subject / Subtitle', placeholder:'e.g. Verified Account Notice' });
      fields.push({ name:'addressed_to', label:'Addressed To', placeholder:'e.g. To Whom It May Concern / Resident' });
      fields.push({ name:'body_text', label:'Official Statement Body *', type:'textarea', rows:5, required:true, placeholder:'Enter the official letter paragraphs…' });
    }
    if(docKindRaw === 'residency_verification'){
      fields.push({ name:'addressed_to', label:'Addressed To (Bank / DMV / Employer / School)', placeholder:'e.g. Chase Bank / DMV Verification Office' });
      fields.push({ name:'purpose', label:'Verification Purpose', placeholder:'e.g. Address & Tenancy Verification' });
    }
    if(docKindRaw === 'conditional_approval'){
      fields.push({ name:'conditions', label:'Approval Condition(s)', type:'textarea', rows:3, required:true, placeholder:'e.g. Provide co-signer or updated 2-month paystubs' });
    }
    if(docKindRaw === 'adverse_action_notice'){
      fields.push({ name:'reasons', label:'Principal FCRA Reason(s)', type:'textarea', rows:3, required:true, placeholder:'e.g. Income-to-rent ratio below 3x threshold; credit verification factor' });
    }
    if(['payment_arrangement', 'holding_refund_release', 'key_surrender_receipt', 'situational_picker'].includes(docKindRaw)){
      fields.push({ name:'effective_date', label:'Effective / Action Date (YYYY-MM-DD)', value:new Date().toISOString().slice(0,10) });
      fields.push({ name:'amount', label:'Amount ($, if applicable)', type:'number', placeholder:'0.00' });
    }
    if(docKindRaw === 'holding_refund_release'){
      fields.push({ name:'payment_method', label:'Refund Method', placeholder:'e.g. Cash App / Venmo / ACH / Original Method' });
      fields.push({ name:'transaction_ref', label:'Refund Reference #', placeholder:'Optional confirmation reference' });
    }
    if(docKindRaw === 'key_surrender_receipt'){
      fields.push({ name:'forwarding_address', label:'Tenant Forwarding Address', placeholder:'Street, City, State ZIP' });
    }
    if(['payment_arrangement', 'holding_refund_release', 'situational_picker'].includes(docKindRaw)){
      fields.push({ name:'reason', label:'Terms / Reason Summary', type:'textarea', rows:2, placeholder:'Schedule details, cure reason, or release terms…' });
    }
    if(isFormalNotice){
      fields.push({ name:'effective_date', label:'Effective / Action Date (YYYY-MM-DD)', value:new Date(Date.now() + 3*86400000).toISOString().slice(0,10) });
      fields.push({ name:'amount', label:'Notice Amount ($, if applicable)', type:'number', placeholder:'e.g. past-due rent or proposed renewal rent' });
    }
    if(!isCustomLetter){
      fields.push({ name:'notes', label:'Additional Notes / Details (optional)', type:'textarea', rows:3, placeholder:'Coordinator instructions or official summary details…' });
    }
    fields.push({ name:'send_email', type:'checkbox', label:'Delivery', checkLabel:'Email PDF download link to applicant immediately', value:true });

    const form = await S.formSheet({
      title: 'Issue ' + (DOC_LABELS[docKindRaw] || docKindRaw) + ' · ' + (name || appId),
      submit: 'Generate & Stamp PDF',
      fields,
    });
    if(!form) return;
    const targetKind = (isFormalNotice || isSituationalPicker) ? (form.doc_kind || 'renewal_offer') : docKindRaw;
    S.toast('Generating official PDF…');
    const res = await S.callFn('/generate-document', {
      action: 'issue',
      app_id: appId,
      doc_kind: targetKind,
      locale: form.locale || 'en',
      send_email: !!form.send_email,
      notes: (form.notes || '').trim() || undefined,
      conditions: (form.conditions || '').trim() || undefined,
      reasons: (form.reasons || '').trim() || undefined,
      addressed_to: (form.addressed_to || '').trim() || undefined,
      purpose: (form.purpose || '').trim() || undefined,
      effective_date: form.effective_date || undefined,
      amount: form.amount ? Number(form.amount) : undefined,
      work_order_amount: targetKind === 'maintenance_work_order' && form.amount ? Number(form.amount) : undefined,
      payment_method: (form.payment_method || '').trim() || undefined,
      transaction_ref: (form.transaction_ref || '').trim() || undefined,
      forwarding_address: (form.forwarding_address || '').trim() || undefined,
      reason: (form.reason || '').trim() || undefined,
      category: form.category || undefined,
      title: (form.title || '').trim() || undefined,
      subject: (form.subject || '').trim() || undefined,
      body_text: (form.body_text || '').trim() || undefined,
    });
    if(!res?.ok){ S.toast('Could not issue document: ' + (res?.json?.error || 'Server error'), 'error'); return; }
    S.toast((res.json?.document?.doc_number || 'Official Document') + ' stamped' + (res.json?.email_sent ? ' & emailed!' : '!'), 'success');
    await toggleDetail(dbId, true);
    if(res.json?.signed_url) triggerExternalDownload(res.json.signed_url);
  }

  async function downloadIssuedDoc(docId){
    if(!docId) return;
    const res = await S.callFn('/generate-document', { action:'download', document_id: docId });
    if(!res?.ok || !res.json?.signed_url){
      S.toast('Could not download document PDF: ' + (res?.json?.error || 'Error'), 'error');
      return;
    }
    triggerExternalDownload(res.json.signed_url);
  }

  // ───── Init ─────
  document.addEventListener('DOMContentLoaded', async () => {
    try { await waitReady(8000); }
    catch(e){
      const el = document.getElementById('apps-list');
      if(el) el.innerHTML = '<div class="empty"><h3>Could not load admin tools</h3><p>'+e.message+'</p></div>';
      return;
    }
    S = window.AdminShell;

    // ───── Wiring (after S is available) ─────
    S.on('toggle',       (t) => toggleDetail(t.dataset.id));
    S.on('status',       (t) => setStatus(t.dataset.id, t.dataset.appId, t.dataset.set));
    S.on('request-info', (t) => requestAdditionalInfo(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('cond-approve', (t) => openCondApproveSheet(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('pay',          (t) => openPaySheet(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('unpay',        (t) => markUnpaid(t.dataset.id));
    S.on('refund',       (t) => openRefundSheet(t.dataset.id, t.dataset.name));
    S.on('waive',        (t) => markWaived(t.dataset.id));
    S.on('resend',       (t) => openResendSheet(t.dataset.appId, t.dataset.status, t.dataset.name));
    S.on('mark-contacted', (t) => markContacted(t.dataset.id, t.dataset.appId));
    S.on('review-summary', (t) => sendReviewSummary(t.dataset.appId, t.dataset.name));
    S.on('send-consent', (t) => sendConsentInvitation(t.dataset.dbId, t.dataset.dbId, t.dataset.applicantId));
    S.on('switch-applicant-tab', (t) => switchApplicantTab(t.dataset.app, t.dataset.idx));
    S.on('reveal-ssn',   (t) => revealApplicantSsn(t.dataset.applicantId, t.dataset.slotId, t.dataset.name, t.dataset.last4));
    S.on('hide-ssn',     (t) => hideSsnSlot(t.dataset.slotId));
    S.on('copy-ssn',     async (t) => {
      try { await navigator.clipboard.writeText(t.dataset.ssn || ''); S.toast('SSN copied to clipboard.', 'success'); }
      catch { S.toast('Could not copy automatically.', 'warn'); }
    });
    S.on('review-doc',   (t) => reviewDocument(t.dataset.docId, t.dataset.review, t.dataset.dbId));
    S.on('hf-send',      (t) => openHoldingSendSheet(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('hf-paid',      (t) => markHoldingPaid(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('hf-undo',      (t) => undoHoldingPaid(t.dataset.id, t.dataset.appId));
    S.on('open-reservation', async (t) => {
      await toggleDetail(t.dataset.id, true);
      const target = document.getElementById('res-panel-' + t.dataset.id);
      if(target) target.scrollIntoView({ behavior:'smooth', block:'start' });
    });
    S.on('res-refresh',  (t) => toggleDetail(t.dataset.id, true));
    S.on('sms-refresh',  (t) => toggleDetail(t.dataset.id, true));
    S.on('res-save-offer',     (t) => handleSaveResOffer(t.dataset.id, t.dataset.appId));
    S.on('res-verify-payment', (t) => handleVerifyResPayment(t.dataset.id, t.dataset.appId));
    S.on('res-cancel',         (t) => handleCancelRes(t.dataset.id, t.dataset.appId));
    S.on('res-schedule-tour',  (t) => handleScheduleTour(t.dataset.id, t.dataset.appId));
    S.on('res-verify-attendee',(t) => handleVerifyTourAttendee(t.dataset.id, t.dataset.appId));
    S.on('res-complete-tour',  (t) => handleCompleteTour(t.dataset.id, t.dataset.appId));
    S.on('sms-select-tpl',     (t) => selectInlineSmsTemplate(t.dataset.id, t.dataset.tplKey));
    S.on('sms-copy-tpl',       (t) => handleLogSmsAction(t.dataset.id, t.dataset.appId, t.dataset.tplKey, t.dataset.tplLabel, 'copied'));
    S.on('sms-open-app',       (t) => handleLogSmsAction(t.dataset.id, t.dataset.appId, t.dataset.tplKey, t.dataset.tplLabel, 'opened_sms_app'));
    S.on('tour-sms-lang',      (t) => {
      const box = document.getElementById('utour-sms-' + t.dataset.id);
      if(!box) return;
      const body = t.dataset.lang === 'es' ? (box.dataset.es || '') : (box.dataset.en || '');
      box.value = body;
      const link = document.getElementById('utour-sms-link-' + t.dataset.id);
      if(link && link.href && link.href.startsWith('sms:')){
        const base = link.href.split('?')[0];
        link.href = base + '?body=' + encodeURIComponent(body);
      }
    });
    S.on('utour-copy-sms',     async (t) => {
      const box = document.getElementById('utour-sms-' + t.dataset.id);
      if(!box) return;
      try { await navigator.clipboard.writeText(box.value); S.toast('Tour SMS copied to clipboard.', 'success'); }
      catch { S.toast('Could not copy automatically.', 'warn'); }
    });
    S.on('docs',         (t) => loadDocs(t.dataset.id, t.dataset.appId));
    S.on('save-notes',   (t) => saveNotes(t.dataset.id));
    S.on('download-doc', (t) => downloadDoc(t.dataset.path, t.dataset.bucket));
    S.on('receipt',      (t) => issueReceipt(t.dataset.appId, t.dataset.receiptType));
    S.on('issue-manual-receipt', (t) => openManualReceiptSheet(t.dataset.id, t.dataset.appId, t.dataset.name));
    S.on('issue-doc',    (t) => openIssueDocSheet(t.dataset.id, t.dataset.appId, t.dataset.docKind, t.dataset.name));
    S.on('dl-issued-doc',(t) => downloadIssuedDoc(t.dataset.docId));
    S.on('sms-dispatch', (t) => openSmsDispatch({
      appId:t.dataset.smsAppId,
      firstName:t.dataset.smsFirstName,
      address:t.dataset.smsAddress,
      phone:t.dataset.smsPhone,
      email:t.dataset.smsEmail,
      method:t.dataset.smsMethod,
      fee:t.dataset.smsFee ? Number(t.dataset.smsFee) : 50,
      signToken:t.dataset.smsSignToken,
      holdingPaid:t.dataset.smsHoldingPaid === '1',
      resAmount:t.dataset.smsResAmount ? Number(t.dataset.smsResAmount) : null,
    }));
    S.on('reload-apps',  () => loadApps());
    document.getElementById('apps-list')?.addEventListener('input', (e) => {
      const inp = e.target.closest('.sms-admin-phone-input,.sms-admin-body-input');
      if(inp && inp.dataset.id) syncInlineSmsLinks(inp.dataset.id);
    });
    // Bulk-action handlers (Batch B #4)
    S.on('bulk-status',  (t) => bulkSetStatus(t.dataset.set));
    S.on('bulk-pay',     () => bulkMarkPaid());
    S.on('bulk-unpay',   () => bulkMarkUnpaid());
    S.on('bulk-waive',   () => bulkWaive());
    S.on('bulk-clear',   () => clearSelection());
    wireBulkSelection();

    // Pre-select chip & payment filter from URL
    document.querySelectorAll('#filter-tabs .chip').forEach(b => {
      b.classList.toggle('active', b.dataset.status === _status);
    });
    const paySel = document.getElementById('pay-filter');
    if(paySel && _payFilter) paySel.value = _payFilter;
    const hhSel = document.getElementById('household-filter');
    if(hhSel && _householdFilter) hhSel.value = _householdFilter;

    document.getElementById('filter-tabs').addEventListener('click', async e => {
      const btn = e.target.closest('.chip');
      if(!btn) return;
      document.querySelectorAll('#filter-tabs .chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      _status = btn.dataset.status;
      await loadApps();
    });

    document.getElementById('search-input').addEventListener('input', e => {
      _search = e.target.value;
      clearTimeout(_debounce);
      _debounce = setTimeout(loadApps, 350);
    });

    document.getElementById('pay-filter').addEventListener('change', e => {
      _payFilter = e.target.value;
      loadApps();
    });

    const hhFilterEl = document.getElementById('household-filter');
    if(hhFilterEl){
      hhFilterEl.addEventListener('change', e => {
        _householdFilter = e.target.value;
        loadApps();
      });
    }

    document.getElementById('btn-nudge-drafts').addEventListener('click', async () => {
      const btn = document.getElementById('btn-nudge-drafts');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      try {
        const { ok: pOk, json: pJson } = await S.callFn('/nudge-expiring-drafts', { dry_run: true });
        if (!pOk) return;
        const count = pJson?.would_nudge ?? 0;
        if (count === 0) {
          S.toast('No drafts in the expiry window right now — nothing to nudge.', 'success', 4000);
          return;
        }
        const confirmed = await S.confirm({
          title: 'Send expiry reminder emails?',
          message: `Found ${count} draft${count !== 1 ? 's' : ''} expiring within 48 hours that haven't been emailed yet. Send reminder email${count !== 1 ? 's' : ''} now?`,
          ok: 'Send reminders',
        });
        if (!confirmed) return;
        btn.textContent = 'Sending…';
        const { ok: dOk, json: dJson } = await S.callFn('/nudge-expiring-drafts', {});
        if (!dOk) return;
        const nudged = dJson?.nudged ?? count;
        const failed = dJson?.failed ?? 0;
        const msg = failed > 0
          ? `Sent ${nudged} nudge${nudged !== 1 ? 's' : ''}, ${failed} failed — check console.`
          : `Sent ${nudged} expiry reminder${nudged !== 1 ? 's' : ''} successfully.`;
        S.toast(msg, failed > 0 ? 'warn' : 'success', 5000);
      } finally {
        btn.disabled = false;
        btn.textContent = '📧 Nudge expiring';
      }
    });

    document.getElementById('btn-cleanup-drafts').addEventListener('click', async () => {
      const btn = document.getElementById('btn-cleanup-drafts');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      try {
        const { ok: pOk, json: pJson } = await S.callFn('/cleanup-expired-drafts', { dry_run: true });
        if (!pOk) return;  // callFn already toasted the error
        const count = pJson?.would_delete ?? 0;
        if (count === 0) {
          S.toast('No expired drafts found — everything is clean.', 'success', 4000);
          return;
        }
        const confirmed = await S.confirm({
          title: 'Delete expired draft applications?',
          message: `Found ${count} draft application${count !== 1 ? 's' : ''} older than 7 days. Delete them permanently?`,
          ok: 'Delete drafts',
          danger: true,
        });
        if (!confirmed) return;
        btn.textContent = 'Deleting…';
        const { ok: dOk, json: dJson } = await S.callFn('/cleanup-expired-drafts', {});
        if (!dOk) return;
        const deleted = dJson?.deleted ?? count;
        S.toast(`Deleted ${deleted} expired draft${deleted !== 1 ? 's' : ''}.`, 'success', 5000);
      } finally {
        btn.disabled = false;
        btn.textContent = '🗑 Clean drafts';
      }
    });

    const okAuth = await S.requireAdmin();
    if(!okAuth) return;

    await loadApps().catch(err => {
      console.error('[applications] load failed', err);
      S.toast('Failed to load applications', 'error');
    });

    // Deep-link: ?id=APP-XXXX or ?id=<uuid> from dashboard / email-logs / audit-log.
    // Find the matching card, expand its detail panel, and scroll it into view.
    try {
      const targetId = (new URLSearchParams(location.search)).get('id');
      if(targetId){
        const t = String(targetId).trim();
        const match = _allData.find(a => String(a.app_id) === t || String(a.id) === t);
        if(match){
          await toggleDetail(match.id);
          const el = document.getElementById('card-' + match.id);
          if(el) el.scrollIntoView({ behavior:'smooth', block:'center' });
        } else {
          S.toast('Application ' + t + ' not found in the current view.', 'warn', 4000);
        }
      }
    } catch(e){ console.warn('[applications] deep-link failed', e); }
  });
})();
