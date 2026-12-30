'use strict';

async function waitForSB(ms){
  const end=Date.now()+ms;
  while(Date.now()<end){
    if(window.supabase&&typeof CONFIG!=='undefined'&&CONFIG.SUPABASE_URL)return true;
    await new Promise(r=>setTimeout(r,80));
  }
  return false;
}

let _sb=null;
function getSB(){
  if(!_sb){
    _sb=window.supabase.createClient(CONFIG.SUPABASE_URL,CONFIG.SUPABASE_ANON_KEY,{
      auth:{
        persistSession:true,
        autoRefreshToken:true,
        // I-411: Was `true`. We manually parse all 3 magic-link URL shapes in
        // waitForMagicLinkSession() (hash tokens, token_hash, PKCE code). With
        // detectSessionInUrl ALSO on, the SDK silently consumed the hash on
        // load — then our manual setSession() raced it and one path always
        // failed, occasionally clearing the freshly-created session and
        // bouncing the user straight back to /tenant/login.html.
        detectSessionInUrl:false,
        // PKCE flow returns a refresh token so sessions survive past the 1-hour
        // JWT expiry — autoRefreshToken silently re-issues new access tokens.
        flowType:'pkce'
      }
    });
    // Quiets the SDK's internal background refresh failure logging.
    _sb.auth.onAuthStateChange(()=>{});
  }
  return _sb;
}

let _portalApplicants = [];
let _portalCredits = [];
let _portalDocs = [];
let _portalReceipts = [];
let _portalIssuedDocs = [];
let _portalLedgerSummary = null;
let _portalDocToken = '';
let _portalUploadToken = '';
let _portalReservation = null;
let _portalTours = [];
let _portalUserEmail = '';
let _receiptAccessToken = '';

function cacheReceiptToken(appId, token){
  if(!token) return;
  _receiptAccessToken = String(token);
  if(appId){
    try{ sessionStorage.setItem('cpReceiptToken:' + normalizePortalAppId(appId), _receiptAccessToken); }catch(_){}
  }
}

function readCachedReceiptToken(appId){
  if(_receiptAccessToken) return _receiptAccessToken;
  if(!appId) return '';
  try{ return sessionStorage.getItem('cpReceiptToken:' + normalizePortalAppId(appId)) || ''; }catch(_){ return ''; }
}

function buildReceiptUrl(app, opts){
  opts = opts || {};
  const appId = (app && app.app_id) || opts.app_id || '';
  const base = opts.receipt_id
    ? '/receipt.html?receipt_id=' + encodeURIComponent(opts.receipt_id) + (appId ? '&app_id=' + encodeURIComponent(appId) : '')
    : '/receipt.html?app_id=' + encodeURIComponent(appId)
      + '&type=' + encodeURIComponent(opts.type || 'application_fee')
      + (opts.applicant_id ? '&applicant_id=' + encodeURIComponent(opts.applicant_id) : '');
  const rt = readCachedReceiptToken(appId);
  return rt ? base + '#rt=' + encodeURIComponent(rt) : base;
}

async function autoSignInWithEndpoint(sb, opts){
  opts = opts || {};
  const payload = {};
  if(opts.appId) payload.app_id = opts.appId;
  if(opts.app) payload.app = opts.app;
  if(opts.applicantId) payload.applicant_id = opts.applicantId;
  if(opts.receiptId) payload.receipt_id = opts.receiptId;
  if(opts.email) payload.email = opts.email;
  if(!payload.app_id && !payload.app && !payload.receipt_id && !payload.email){
    return { ok:false, session:null, appId:'' };
  }
  try{
    const res = await fetch('/api/tenant/auto-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(()=>({}));
    if(!res.ok || !data.ok || !data.token_hash){
      return { ok:false, session:null, appId: data.app_id || '', error: data.error || '' };
    }
    const resolvedAppId = normalizePortalAppId(data.app_id || opts.appId || '');
    if(resolvedAppId){
      try{ sessionStorage.setItem('pendingPortalAppId', resolvedAppId); }catch(_){}
    }
    if(data.receipt_access_token){
      cacheReceiptToken(resolvedAppId, data.receipt_access_token);
    }
    const { data: otpData, error: otpErr } = await sb.auth.verifyOtp({
      token_hash: data.token_hash,
      type: data.verification_type || 'magiclink',
    });
    if(otpErr || !otpData?.session){
      return { ok:false, session:null, appId: resolvedAppId, receiptToken: data.receipt_access_token || '', error: otpErr?.message || '' };
    }
    return { ok:true, session: otpData.session, appId: resolvedAppId, email: data.email || '', receiptToken: data.receipt_access_token || '' };
  }catch(e){
    return { ok:false, session:null, appId:'', error: e?.message || '' };
  }
}

function openExternalUrl(url){
  if(!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  setTimeout(()=>{ try{ a.remove(); }catch(_){} }, 250);
}

function esc(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);}
function fmtDate(d){if(!d)return '—';try{return new Date(d).toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'});}catch{return d;}}
function fmtDateShort(d){if(!d)return '—';try{return new Date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});}catch{return d;}}
function fmtMoney(v){if(v==null)return '—';return '$'+Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}

function _isMissingColErr(err){
  const msg=String(err?.message||err?.details||err?.hint||'');
  const code=String(err?.code||'');
  return code==='PGRST204'||code==='42703'||/column .* does not exist|could not find the .* column/i.test(msg);
}
function formatPortalManualMethod(method, other){
  const m = String(method||'').trim();
  if(!m) return '';
  if(m === 'Other' && other && String(other).trim()){
    return 'Other (' + String(other).trim() + ')';
  }
  return m;
}
function getPortalPaymentPreferences(app){
  const prefs = [];
  const p1 = formatPortalManualMethod(app?.primary_payment_method, app?.primary_payment_method_other);
  const p2 = formatPortalManualMethod(app?.alternative_payment_method, app?.alternative_payment_method_other);
  const p3 = formatPortalManualMethod(app?.third_choice_payment_method, app?.third_choice_payment_method_other);
  if(p1) prefs.push({ rank:'Primary', value:p1 });
  if(p2) prefs.push({ rank:'Alternative', value:p2 });
  if(p3) prefs.push({ rank:'Third Choice', value:p3 });
  return prefs;
}
function resolvePortalPayState(app){
  const st = String(app?.payment_status||'unpaid').toLowerCase();
  if(st==='paid') return 'Payment Confirmed';
  if(st==='waived') return 'Fee Waived';
  if(st==='refunded') return 'Fee Refunded';
  return 'Payment Pending';
}
function isPortalPayConfirmed(state){
  return state==='Payment Confirmed' || state==='Payment Successful' || state==='Fee Waived';
}
function normalizePortalRole(a){
  if(a?.is_primary) return 'primary';
  const raw=String(a?.applicant_type||a?.role||'').trim().toLowerCase().replace(/[\s-]+/g,'_');
  if(raw==='primary'||raw==='primary_applicant') return 'primary';
  if(raw==='guarantor'||raw==='non_occupying_guarantor') return 'guarantor';
  if(raw==='co_signer'||raw==='cosigner') return 'co_signer';
  return 'co_applicant';
}
function isPortalOccupyingRole(norm){
  return norm==='primary'||norm==='co_applicant';
}
function formatPortalRole(norm, rawRole){
  if(norm==='primary') return 'Primary Applicant';
  if(norm==='guarantor') return 'Guarantor (Non-Occupying)';
  if(norm==='co_signer') return 'Co-Signer';
  if(rawRole && String(rawRole).trim() && !/^(co[-_\s]?applicant)$/i.test(String(rawRole).trim())) return String(rawRole).trim();
  return 'Co-Applicant (Occupying)';
}
function parseMoneyVal(v){
  if(typeof v==='number') return Number.isFinite(v)?v:0;
  const n=parseFloat(String(v??'').replace(/[$,\s]/g,''));
  return Number.isFinite(n)?n:0;
}
function calculatePortalFee(app, applicants){
  const list=Array.isArray(applicants)&&applicants.length ? applicants : null;
  const creditApplied = Boolean(app?.credit_applied_id);
  if(Array.isArray(app?.fee_breakdown)&&app.fee_breakdown.length){
    const total=app.application_fee!=null ? Number(app.application_fee) : app.fee_breakdown.reduce((s,r)=>s+(Number(r?.fee)||0),0);
    return { total, items:app.fee_breakdown };
  }
   if(!list){
    const extraCo=Math.max(0, Number(app?.co_applicant_count||(app?.has_co_applicant?1:0)));
    const primaryFee = creditApplied ? 0 : 50;
    const items=[{ label:'Primary Applicant', role:'primary', fee:primaryFee, note: creditApplied ? 'Application credit applied ($0)' : 'Primary applicant screening ($50)' }];
    let calc = primaryFee;
    for(let i=0;i<extraCo;i++){
      const fee = creditApplied ? 0 : 50;
      calc += fee;
      items.push({
        label:'Co-Applicant #'+(i+1),
        role:'co_applicant',
        fee,
        note: creditApplied ? 'Application credit applied ($0)' : 'Occupying co-applicant screening ($50)'
      });
    }
    const total=app?.application_fee!=null ? Number(app.application_fee) : calc;
    return { total, items };
  }
  let total=0;
  const items=[];
  list.forEach((a,idx)=>{
    const norm=normalizePortalRole(a);
    const name=[a.first_name,a.last_name].filter(Boolean).join(' ').trim()||formatPortalRole(norm,a.role);
    const explicitFee = a.screening_fee_amount != null ? Number(a.screening_fee_amount) : null;
    const defaultFee = 50;
    const fee = creditApplied ? 0 : (Number.isFinite(explicitFee) ? explicitFee : defaultFee);
    const note = creditApplied
      ? 'Application credit applied ($0)'
      : (idx===0||norm==='primary'
          ? 'Primary applicant screening ($50)'
          : formatPortalRole(norm,a.role)+' screening ($50)');
    total+=fee;
    items.push({ applicant_id:a.id||null, label:name, role:norm, roleLabel:formatPortalRole(norm,a.role), fee, note, payment_status:a.payment_status||null });
  });
  return { total: app?.application_fee!=null ? Number(app.application_fee) : total, items };
}
function calculateHouseholdPaymentRollup(app, applicants){
  const list = Array.isArray(applicants) ? applicants : [];
  const feeCalc = calculatePortalFee(app, list);
  const totalFee = Number(app?.application_fee ?? feeCalc.total ?? 50);
  const appPaid = app?.payment_status === 'paid' || app?.payment_status === 'waived';
  if (!list.length) {
    const collected = Number(app?.payment_amount_collected ?? app?.payment_amount_recorded ?? (appPaid ? totalFee : 0)) || 0;
    return {
      totalFee, totalCollected: Math.min(totalFee, collected), remaining: appPaid ? 0 : Math.max(0, totalFee - collected),
      paidCount: appPaid ? 1 : 0, totalCount: 1, allPaid: appPaid || totalFee === 0,
    };
  }
  let paidCount = 0;
  let collected = 0;
  list.forEach((a, idx) => {
    const mFee = Number(a.screening_fee_amount ?? (feeCalc.items[idx]?.fee ?? 50));
    const mStatus = a.payment_status || (appPaid ? app.payment_status : 'unpaid');
    if (mStatus === 'paid' || mStatus === 'waived' || mFee === 0) {
      paidCount++;
      if (mStatus === 'paid') collected += Number(a.payment_amount ?? mFee);
    }
  });
  if (collected === 0 && Number(app?.payment_amount_collected || app?.payment_amount_recorded || 0) > 0) {
    collected = Number(app.payment_amount_collected || app.payment_amount_recorded);
  }
  if (appPaid && collected === 0) collected = totalFee;
  const allPaid = appPaid || paidCount >= list.length || totalFee === 0;
  return {
    totalFee,
    totalCollected: Math.min(totalFee, collected),
    remaining: appPaid ? 0 : Math.max(0, totalFee - collected),
    paidCount,
    totalCount: list.length,
    allPaid,
  };
}
function calculatePortalFinancials(app, applicants){
  const list=Array.isArray(applicants)?applicants:[];
  const primaryRow=list.find(a=>normalizePortalRole(a)==='primary');
  const primaryIncome=primaryRow
    ? parseMoneyVal(primaryRow.monthly_income)+parseMoneyVal(primaryRow.other_income)
    : parseMoneyVal(app?.monthly_income);
  let coAppIncome=0, guarantorSupport=0, coSignerSupport=0, occupyingAdults=list.length?0:(1+Number(app?.co_applicant_count||(app?.has_co_applicant?1:0))), guarantorCount=0, coSignerCount=0;
  if(list.length){
    list.forEach(a=>{
      const norm=normalizePortalRole(a);
      const inc=parseMoneyVal(a.monthly_income)+parseMoneyVal(a.other_income);
      if(norm==='primary'){ occupyingAdults++; }
      else if(norm==='co_applicant'){ occupyingAdults++; coAppIncome+=inc; }
      else if(norm==='guarantor'){ guarantorCount++; guarantorSupport+=inc; }
      else if(norm==='co_signer'){ coSignerCount++; coSignerSupport+=inc; }
    });
  }
  const hasAppCols=app?.household_monthly_income!=null||app?.guarantor_monthly_income!=null||app?.co_signer_monthly_income!=null;
  const hhIncome=app?.household_monthly_income!=null ? parseMoneyVal(app.household_monthly_income) : (primaryIncome+coAppIncome);
  const gSup=app?.guarantor_monthly_income!=null ? parseMoneyVal(app.guarantor_monthly_income) : guarantorSupport;
  const csSup=app?.co_signer_monthly_income!=null ? parseMoneyVal(app.co_signer_monthly_income) : coSignerSupport;
  const totalSupport=app?.total_financial_support!=null ? parseMoneyVal(app.total_financial_support) : (hhIncome+gSup+csSup);
  return {
    primaryIncome,
    coAppIncome,
    householdIncome: hhIncome,
    guarantorSupport: gSup,
    coSignerSupport: csSup,
    totalFinancialSupport: totalSupport,
    occupyingAdults: app?.occupying_adult_count!=null ? Number(app.occupying_adult_count) : occupyingAdults,
    guarantorCount: app?.guarantor_count!=null ? Number(app.guarantor_count) : guarantorCount,
    coSignerCount: app?.co_signer_count!=null ? Number(app.co_signer_count) : coSignerCount,
    hasBreakdown: hasAppCols || list.some(a=>a.monthly_income!=null||a.other_income!=null||normalizePortalRole(a)==='guarantor'||normalizePortalRole(a)==='co_signer')
  };
}

// ── Time-of-day greeting (used by the property hero) ─────────────────────────
function greetingFor(name){
  const h = new Date().getHours();
  const t = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return name ? t + ', ' + name : t;
}

// ── Relative time (Twitter-style) ────────────────────────────────────────────
function relTime(d){
  if(!d) return '';
  const ms = Date.now() - new Date(d).getTime();
  if(isNaN(ms)) return '';
  const s = Math.floor(ms/1000);
  if(s < 45)   return 'just now';
  if(s < 90)   return '1 min ago';
  const m = Math.floor(s/60);
  if(m < 45)   return m + ' min ago';
  if(m < 90)   return '1 hour ago';
  const h = Math.floor(m/60);
  if(h < 24)   return h + ' hours ago';
  if(h < 36)   return 'yesterday';
  const days = Math.floor(h/24);
  if(days < 7) return days + ' days ago';
  return fmtDateShort(d);
}

// ── Toast notifications ──────────────────────────────────────────────────────
function showToast(msg, kind, opts){
  kind = kind || 'info';
  opts = opts || {};
  const stack = document.getElementById('toast-stack');
  if(!stack) return;
  const iconMap = {success:'i-check', warn:'i-clock', danger:'i-x', info:'i-bell'};
  const icon = opts.icon || iconMap[kind] || 'i-bell';
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.setAttribute('role', kind === 'danger' || kind === 'warn' ? 'alert' : 'status');
  el.innerHTML = '<svg class="ico"><use href="#' + esc(icon) + '"/></svg><span>' + esc(msg) + '</span>';
  stack.appendChild(el);
  const dur = opts.duration || 3800;
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => { try{ stack.removeChild(el); }catch(_){} }, 280);
  }, dur);
}

// ── Theme management (light / auto / dark) ───────────────────────────────────
const THEME_KEY = 'cp-theme';
function applyTheme(mode){
  const root = document.documentElement;
  let resolved = mode;
  if(mode === 'auto'){
    resolved = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  root.setAttribute('data-theme', resolved);
  document.querySelectorAll('.theme-toggle button').forEach(b => {
    b.dataset.active = (b.dataset.mode === mode) ? '1' : '0';
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if(meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1020' : '#ffffff');
}
function initTheme(){
  const saved = (function(){ try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch(_) { return 'auto'; }})();
  // Inject the floating toggle (only if not already there)
  if(!document.querySelector('.theme-toggle')){
    const wrap = document.createElement('div');
    wrap.className = 'theme-toggle';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Theme');
    wrap.innerHTML =
      '<button type="button" data-theme-mode="light" aria-label="Light mode"><svg class="ico"><use href="#i-sun"/></svg></button>' +
      '<button type="button" data-theme-mode="auto"  aria-label="Auto theme"><svg class="ico"><use href="#i-spark"/></svg></button>' +
      '<button type="button" data-theme-mode="dark"  aria-label="Dark mode"><svg class="ico"><use href="#i-moon"/></svg></button>';
    document.body.appendChild(wrap);
    wrap.querySelectorAll('button').forEach(b => {
      b.dataset.mode = b.dataset.themeMode;
      b.addEventListener('click', () => {
        const m = b.dataset.themeMode;
        try { localStorage.setItem(THEME_KEY, m); } catch(_) {}
        applyTheme(m);
      });
    });
  }
  applyTheme(saved);
  // Re-apply when the OS theme changes (only relevant when in 'auto' mode)
  if(window.matchMedia){
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener && mq.addEventListener('change', () => {
        const cur = (function(){ try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch(_) { return 'auto'; }})();
        if(cur === 'auto') applyTheme('auto');
      });
    } catch(_) {}
  }
}

// ── Property fetch (photo + beds/baths) ──────────────────────────────────────
async function fetchProperty(propertyId){
  if(!propertyId) return null;
  try{
    const sb = getSB();
    const { data, error } = await sb
      .from('properties')
      .select('id,address,city,state,zip,bedrooms,bathrooms,property_type,year_built,appliances,structural_details,utility_details,hoa_fee,hoa_fee_frequency,maintenance_profile,property_photos(url,display_order)')
      .eq('id', propertyId)
      .maybeSingle();
    if(error || !data) return null;
    let photo = null;
    if(Array.isArray(data.property_photos) && data.property_photos.length){
      const sorted = data.property_photos.slice().sort((a,b)=>(a.display_order||0)-(b.display_order||0));
      photo = sorted[0]?.url || null;
    }
    return { ...data, _photo: photo };
  } catch(_) { return null; }
}

// ── Property hero render ─────────────────────────────────────────────────────
function renderPropertyHero(app, prop){
  const first = (app.first_name || '').trim();
  const greet = greetingFor(first);
  const photo = prop?._photo;
  const addr  = app.property_address ||
    [prop?.address, prop?.city && (prop.city + (prop.state ? ', ' + prop.state : ''))]
      .filter(Boolean).join(', ') || 'Your future home';
  const bedTxt  = prop?.bedrooms != null ? (prop.bedrooms + (prop.bedrooms === 1 ? ' bed' : ' beds')) : '';
  const bathTxt = prop?.bathrooms != null ? (prop.bathrooms + (prop.bathrooms === 1 ? ' bath' : ' baths')) : '';
  const stats = (bedTxt || bathTxt) ?
    '<div class="prop-hero-stats">' +
      (bedTxt  ? '<span><svg class="ico"><use href="#i-bed"/></svg>'  + esc(bedTxt)  + '</span>' : '') +
      (bathTxt ? '<span><svg class="ico"><use href="#i-bath"/></svg>' + esc(bathTxt) + '</span>' : '') +
    '</div>' : '';
  const imgPart = photo
    ? '<img class="prop-hero-img" src="' + esc(photo) + '" alt="' + esc(addr) + '" loading="eager" decoding="async" data-hero-fallback="1">'
    : '<div class="prop-hero-img is-placeholder">Your future home</div>';
  return '' +
    '<div class="prop-hero">' +
      imgPart +
      '<div class="prop-hero-overlay">' +
        '<div class="prop-hero-greet">' + esc(greet) + '</div>' +
        '<div class="prop-hero-title">Your application for this home is in motion.</div>' +
        '<div class="prop-hero-addr"><svg class="ico"><use href="#i-pin"/></svg>' + esc(addr) + '</div>' +
        stats +
      '</div>' +
    '</div>';
}

// ── Home Systems & Maintenance Schedule card ─────────────────────────────────
function _formatMaintLabel(k){
  return String(k || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}
function _extractMaintValue(v){
  if (v == null || v === '') return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map(_extractMaintValue).filter(Boolean).join(', ');
  if (typeof v === 'object' && v.value != null) return _extractMaintValue(v.value);
  return '';
}
function renderMaintenanceScheduleCard(schedule, prop){
  const rows = [];
  if (schedule && schedule.has_maintenance_details) {
    if (schedule.home_systems_summary) rows.push(['Home Systems', schedule.home_systems_summary]);
    if (schedule.maintenance_schedule_text) rows.push(['Upkeep & Responsibilities', schedule.maintenance_schedule_text]);
    if (schedule.hvac_filter_clause) rows.push(['HVAC Filter Care', schedule.hvac_filter_clause]);
    if (schedule.yard_snow_pest_clause) rows.push(['Exterior Upkeep', schedule.yard_snow_pest_clause]);
    if (schedule.appliances_inventory_text) rows.push(['Appliances', schedule.appliances_inventory_text]);
    if (schedule.hoa_maintenance_clause && !String(schedule.hoa_maintenance_clause).startsWith('No HOA maintenance')) {
      rows.push(['HOA Obligations', schedule.hoa_maintenance_clause]);
    }
    if (schedule.safety_features_note) rows.push(['Safety & Equipment', schedule.safety_features_note]);
  } else if (prop && typeof prop === 'object') {
    const mp = prop.maintenance_profile && typeof prop.maintenance_profile === 'object' && !Array.isArray(prop.maintenance_profile)
      ? prop.maintenance_profile : null;
    const sectionLabels = [
      ['systems', 'Home Systems'],
      ['exterior_envelope', 'Exterior & Grounds'],
      ['upkeep_responsibilities', 'Upkeep Responsibilities'],
      ['condition_notes', 'Property Care Notes'],
    ];
    if (mp) {
      sectionLabels.forEach(([key, label]) => {
        const sec = mp[key];
        if (!sec || typeof sec !== 'object' || Array.isArray(sec)) return;
        const parts = [];
        Object.entries(sec).forEach(([sk, sv]) => {
          if (/benefit|rbp|program/i.test(sk)) return;
          if (sk === 'notes' && Array.isArray(sv)) {
            sv.forEach(n => { const t = _extractMaintValue(n); if (t) parts.push(t); });
            return;
          }
          const val = _extractMaintValue(sv);
          if (val) parts.push(_formatMaintLabel(sk) + ': ' + val);
        });
        if (parts.length) rows.push([label, parts.join(' · ')]);
      });
    }
    if (Array.isArray(prop.appliances) && prop.appliances.length) {
      const cleanAppLabel = (raw) => String(raw || '')
        .split(',')
        .map(part => part.trim().replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s{2,}/g, ' '))
        .filter(Boolean)
        .join(', ');
      rows.push(['Appliances', prop.appliances.map(cleanAppLabel).filter(Boolean).join(', ')]);
    }
    if (prop.hoa_fee != null && Number(prop.hoa_fee) > 0) {
      rows.push(['HOA', '$' + Number(prop.hoa_fee).toFixed(0) + (prop.hoa_fee_frequency ? ' / ' + String(prop.hoa_fee_frequency) : '')]);
    }
  }
  if (!rows.length) return '';
  const body = rows.map(([lbl, txt]) =>
    '<div class="receipt-row" style="align-items:flex-start;flex-direction:column;gap:2px">' +
      '<div style="font-size:.76rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--muted,#64748b)">' + esc(lbl) + '</div>' +
      '<div style="font-size:.86rem;color:var(--text);line-height:1.45;white-space:pre-line">' + esc(txt) + '</div>' +
    '</div>'
  ).join('');
  return '<div class="card" style="margin-top:16px">' +
    '<div class="card-hd"><div class="card-title">Home Systems &amp; Maintenance Schedule</div></div>' +
    '<div class="card-bd">' + body + '</div>' +
  '</div>';
}

function hydrateMaintenanceSlot(schedule, prop){
  const slot = document.getElementById('maintenance-schedule-slot');
  if (!slot) return;
  slot.innerHTML = renderMaintenanceScheduleCard(schedule || null, prop || null);
}

// ── Activity feed builder (synthesized from app date fields) ────────────────
function buildActivity(app){
  const items = [];
  const push = (when, kind, dot, text, sub) => {
    if(!when) return;
    items.push({ when: new Date(when), kind, dot, text, sub: sub || '' });
  };

  push(app.created_at, 'submit',  'success', 'Application submitted',
       'We received your rental application and locked in your place in the queue.');

  if(app.payment_status === 'paid' || app.payment_status === 'waived'){
    push(app.payment_date || app.payment_confirmed_at, 'fee', 'success',
      app.payment_status === 'waived' ? 'Application fee waived' : 'Payment Confirmed',
      'Your application screening fee has been marked complete.');
  } else if(app.payment_status === 'refunded'){
    push(app.updated_at, 'fee-refund', 'info', 'Application fee refunded',
      'Your application fee refund has been recorded.');
  }

  if(app.holding_fee_requested){
    push(app.updated_at, 'hf-req', 'warn', 'Holding deposit requested',
      'A holding deposit was requested to reserve your unit exclusively (100% credited toward move-in costs upon lease execution).');
  }
  if(app.holding_fee_paid && app.holding_fee_paid_at){
    push(app.holding_fee_paid_at, 'hf-paid', 'success', 'Holding deposit confirmed',
      'Your unit is now held for you.');
  }

  if(app.status === 'under_review'){
    push(app.updated_at, 'review', 'info', 'Under Review',
      'Our underwriting team is actively reviewing your application.');
  }
  if(app.status === 'additional_info_required'){
    push(app.updated_at, 'info-req', 'warn', 'Additional Information Required',
      app.additional_info_note || 'Please upload the requested information or documents below.');
  }
  if(app.status === 'approved'){
    push(app.updated_at, 'approved', 'success', 'Application Approved',
      'Congratulations — your application was approved.');
  }
  if(app.status === 'denied'){
    push(app.updated_at, 'denied', 'warn', 'Not Approved', 'Your application was not approved for this property.');
  }
  if(app.status === 'waitlisted'){
    push(app.updated_at, 'wait', 'purple', 'Added to the waitlist',
      'We will contact you the moment a unit opens up.');
  }
  if(app.status === 'withdrawn'){
    push(app.updated_at, 'wd', 'info', 'Application withdrawn', '');
  }

  if(app.lease_sent_date){
    push(app.lease_sent_date, 'lease-sent', 'info', 'Lease ready to sign',
      'Your lease was generated and sent for signature.');
  }
  if(app.lease_signed_date && (app.lease_status === 'signed' || app.lease_status === 'co_signed' || app.lease_status === 'awaiting_co_sign')){
    push(app.lease_signed_date, 'lease-signed', 'success', 'Lease signed',
      app.lease_status === 'awaiting_co_sign' ? 'Waiting for all required household signers to sign.' : 'Lease executed.');
  }

  if(app.move_in_date_actual && (app.move_in_status === 'confirmed' || app.move_in_status === 'completed')){
    push(app.move_in_date_actual, 'movein', 'success',
      app.move_in_status === 'completed' ? 'Move-in completed' : 'Move-in confirmed',
      'Welcome home.');
  }

  // Most recent first; cap at 8 to keep the card focused.
  items.sort((a,b) => b.when - a.when);
  return items.slice(0, 8);
}

function renderActivityFeed(app){
  const items = buildActivity(app);
  if(!items.length) return '';
  const dotIcon = {
    success:'i-check', info:'i-bell', warn:'i-clock', purple:'i-bell'
  };
  const rows = items.map(it => {
    return '<li class="activity-item">' +
      '<span class="activity-dot ' + esc(it.dot) + '"><svg class="ico"><use href="#' + esc(dotIcon[it.dot]||'i-bell') + '"/></svg></span>' +
      '<div class="activity-body">' +
        '<div class="activity-text">' + esc(it.text) + '</div>' +
        (it.sub ? '<div class="activity-sub">' + esc(it.sub) + '</div>' : '') +
        '<div class="activity-time" title="' + esc(fmtDate(it.when)) + '">' + esc(relTime(it.when)) + '</div>' +
      '</div>' +
    '</li>';
  }).join('');
  return '<div class="activity">' +
    '<div class="activity-card">' +
      '<div class="activity-head">' +
        '<div class="activity-head-l">' +
          '<div class="activity-title">Activity</div>' +
        '</div>' +
        '<span class="live-pill" id="live-pill" data-state="off" title="Live updates">Live</span>' +
      '</div>' +
      '<ul class="activity-list">' + rows + '</ul>' +
    '</div>' +
  '</div>';
}

// ── Realtime: subscribe to this application's row for instant updates ───────
let _rtChannel = null;
function setupRealtime(sb, appPk, onChange){
  try{
    if(_rtChannel){ try { sb.removeChannel(_rtChannel); } catch(_) {} _rtChannel = null; }
    if(!appPk) return;
    _rtChannel = sb.channel('portal-app-' + appPk)
      .on('postgres_changes',
          { event:'UPDATE', schema:'public', table:'applications', filter:'id=eq.'+appPk },
          (payload) => { try { onChange && onChange(payload); } catch(_) {} })
      .subscribe((status) => {
        const pill = document.getElementById('live-pill');
        if(!pill) return;
        if(status === 'SUBSCRIBED'){
          pill.dataset.state = 'on';
          pill.title = 'Receiving live updates';
        } else if(status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED'){
          pill.dataset.state = 'off';
          pill.title = 'Live updates unavailable — refresh to see latest';
        }
      });
  } catch(_) {}
}

// ── Drag & drop on the doc card (desktop only via CSS visibility) ───────────
function setupDropzone(){
  const dz = document.getElementById('doc-dropzone');
  if(!dz) return;
  const onOver = (e) => { e.preventDefault(); dz.dataset.active = '1'; };
  const onLeave = () => { dz.dataset.active = '0'; };
  const onDrop = (e) => {
    e.preventDefault();
    dz.dataset.active = '0';
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if(!files.length) return;
    // Phase 2 — Single file: route to first empty required slot (legacy
    // behaviour). Multiple files: dump them all into the "other" bucket
    // as a single batched upload (the upload pipeline will fan them out
    // in parallel). We can't reliably auto-classify multiple files at
    // once and putting them all in one slot at least keeps them grouped.
    if(files.length === 1){
      routeDroppedFile(files[0]);
    } else {
      routeDroppedFiles(files, 'other');
    }
  };
  dz.addEventListener('dragover', onOver);
  dz.addEventListener('dragenter', onOver);
  dz.addEventListener('dragleave', onLeave);
  dz.addEventListener('drop', onDrop);
}
function routeDroppedFile(file){
  // Find first empty required slot, else 'other'.
  const cards = document.querySelectorAll('.doc-check[data-state="required"]');
  const target = cards[0] || document.querySelector('.doc-check[data-state="optional"]');
  if(!target) return;
  const input = target.querySelector('input[type=file][data-doc-type]');
  if(!input) return;
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles:true }));
  showToast('Uploading ' + file.name + '…', 'info', { icon:'i-upload-cloud' });
}
function routeDroppedFiles(files, preferredType){
  // Find the input matching the preferred doc type (default 'other'); if
  // missing, just pick the first input that exists.
  let input = document.querySelector('input[type=file][data-doc-type="' + preferredType + '"]')
           || document.querySelector('input[type=file][data-doc-type]');
  if(!input) return;
  const dt = new DataTransfer();
  files.forEach(f => dt.items.add(f));
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles:true }));
  showToast('Uploading ' + files.length + ' files…', 'info', { icon:'i-upload-cloud' });
}

async function signOut(){
  try { await getSB().auth.signOut(); } catch(_) {}
  sessionStorage.removeItem('pendingPortalAppId');
  sessionStorage.removeItem('lastSuccessAppId');
  location.href = '/tenant/portal.html?signed_out=1';
}

async function lookupByAppId(){
  const input=document.getElementById('manual-app-id');
  const msg=document.getElementById('appid-msg');
  if(!input||!msg)return;
  const raw=(input.value||'').trim();
  const isEmail=raw.includes('@');
  const appId=isEmail?'':normalizePortalAppId(raw);
  if(!raw){msg.textContent='Please enter your Application ID or email.';msg.style.color='#a16207';msg.style.display='block';return;}
  msg.textContent='Opening application…';msg.style.color='var(--muted)';msg.style.display='block';
  try{
    const sb=getSB();
    if(!isEmail){
      const {data:{session}}=await sb.auth.getSession();
      const userEmail=(session?.user?.email||'').toLowerCase();
      if(userEmail){
        const {data:claimResult,error:claimErr}=await sb.rpc('claim_application',{p_app_id:appId,p_email:userEmail});
        if(!claimErr&&claimResult?.success!==false){
          sessionStorage.setItem('pendingPortalAppId',appId);
          location.href='/tenant/portal.html?app_id='+encodeURIComponent(appId);
          return;
        }
      }
    }
    try{await sb.auth.signOut();}catch(_){}
    const autoRes=await autoSignInWithEndpoint(sb,isEmail?{email:raw.toLowerCase()}:{appId});
    if(autoRes.ok&&autoRes.appId){
      sessionStorage.setItem('pendingPortalAppId',autoRes.appId);
      location.href='/tenant/portal.html?app_id='+encodeURIComponent(autoRes.appId);
      return;
    }
    if(!isEmail){
      const guestOk=await loadGuestApplication(appId);
      if(guestOk)return;
    }
    msg.textContent=autoRes.error||'No matching application was found. Please check your Application ID or email address and try again.';
    msg.style.color='#b91c1c';msg.style.display='block';
  }catch(e){
    msg.textContent='Error: '+(e.message||'Could not look up application.');
    msg.style.color='#b91c1c';msg.style.display='block';
  }
}

// ── Payment status rendering ─────────────────────────────────────────────────
function renderPaymentStatus(app){
  const status=app.payment_status||'unpaid';
  const rollup=calculateHouseholdPaymentRollup(app,_portalApplicants);
  const feeCalc=calculatePortalFee(app,_portalApplicants);
  const prefs=getPortalPaymentPreferences(app);
  const fee=rollup.totalFee;
  const paid=status==='paid';
  const waived=status==='waived';
  const refunded=status==='refunded';

  const breakdownHtml = feeCalc.items.length > 0
    ? `<div style="margin:10px 0 12px;padding:10px 12px;background:var(--surface-2);border:1px solid var(--hairline);border-radius:var(--r-sm);font-size:.77rem">
        <div style="font-weight:700;margin-bottom:6px;color:var(--text)">Household Screening Fee Schedule ($50 per adult applicant, co-applicant, guarantor, or co-signer)</div>
        ${feeCalc.items.map((it,idx)=>{
          const appRow = Array.isArray(_portalApplicants) ? (_portalApplicants.find(a=>a.id===it.applicant_id) || _portalApplicants[idx]) : null;
          const mFee = Number(it.fee || 0);
          const mPaid = mFee === 0 || appRow?.payment_status==='paid' || appRow?.payment_status==='waived' || paid || waived;
          const mStatusTag = mFee === 0
            ? ' <span style="color:#15803d;font-weight:700">&middot; Free</span>'
            : (mPaid ? ' <span style="color:#15803d;font-weight:700">&middot; Paid</span>' : '');
          const amtText = mFee === 0 ? '$0.00 (Free)' : fmtMoney(mFee);
          return `<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;color:var(--muted)">
            <span>${esc(it.label||it.name)}${it.roleLabel&&it.roleLabel!==(it.label||it.name)?' ('+esc(it.roleLabel)+')':''}${mStatusTag}</span>
            <strong style="color:var(--text)">${amtText}</strong>
          </div>`;
        }).join('')}
      </div>`
    : '';

  const prefsHtml = prefs.length > 0
    ? `<div class="meta-grid" style="margin:10px 0 12px">
        ${prefs.map(p=>`<div class="meta-item"><span class="meta-label">${esc(p.rank)} Payment Preference</span><span class="meta-val">${esc(p.value)}</span></div>`).join('')}
      </div>`
    : '';

  const RECEIPT_KIND_LABELS = {
    application_fee: 'Application Fee',
    holding_deposit: 'Holding Deposit',
    move_in_balance: 'Move-In Payment',
    security_deposit: 'Security Deposit',
    monthly_rent: 'Monthly Rent',
    late_fee: 'Late Fee',
    pet_fee: 'Pet Fee',
    refund: 'Refund Issued',
  };
  const receiptsListHtml = (_portalReceipts && _portalReceipts.length)
    ? `<div style="margin-top:14px">
        <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:6px">Payment &amp; Refund Receipts</div>
        <div class="receipt-list">
          ${_portalReceipts.map(r=>{
            const rUrl = r.id
              ? buildReceiptUrl(app, { receipt_id: r.id })
              : buildReceiptUrl(app, { type: r.receipt_type || 'application_fee', applicant_id: r.applicant_id || '' });
            const typeBadge = RECEIPT_KIND_LABELS[r.receipt_type] || 'Official Receipt';
            const verifyUrl = r.qr_verify_token ? `/verify-lease.html?t=${encodeURIComponent(r.qr_verify_token)}` : '';
            return `<div class="receipt-row">
              <div>
                <div style="font-weight:600;color:var(--text)">${esc(r.receipt_number || 'Official Receipt')} · ${esc(typeBadge)} · ${fmtMoney(r.amount)}</div>
                <div class="tx-meta">${esc(r.payment_method || 'Recorded payment')} · ${fmtDateShort(r.paid_at || r.issued_at)}${r.transaction_ref?' · Ref '+esc(r.transaction_ref):''}${r.notes?' · '+esc(r.notes):''}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                ${verifyUrl ? `<a class="member-pay-btn" style="background:var(--surface);color:var(--text);border:1px solid var(--border)" href="${verifyUrl}" target="_blank" rel="noopener noreferrer">Verify Seal</a>` : ''}
                <a class="member-pay-btn" href="${rUrl}" target="_blank" rel="noopener">View Receipt</a>
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>`
    : '';

  const supportRowHtml = `<div class="pay-support-row">
    <span>Questions about screening fees or arranging payment?</span>
    <span><a href="sms:+17077063137" style="color:#1d4ed8;font-weight:700;text-decoration:none">Text Us Now</a> &middot; <a href="/chat.html" style="color:#1d4ed8;font-weight:600;text-decoration:none">Contact Us</a></span>
  </div>`;

  const blocks = [];

  if(paid||waived){
    const lines=[];
    if(fee!=null)lines.push(`<div class="meta-item"><span class="meta-label">Household Fee Total</span><span class="meta-val">${fmtMoney(fee)}</span></div>`);
    lines.push(`<div class="meta-item"><span class="meta-label">Payment Status</span><span class="meta-val" style="color:#15803d">&#10003; ${paid?'Payment Confirmed':waived?'Waived':''}</span></div>`);
    if(app.payment_confirmed_at||app.payment_date)lines.push(`<div class="meta-item"><span class="meta-label">Confirmed</span><span class="meta-val">${fmtDateShort(app.payment_confirmed_at||app.payment_date)}</span></div>`);
    if(app.payment_amount_collected||app.payment_amount_recorded)lines.push(`<div class="meta-item"><span class="meta-label">Recorded Amount</span><span class="meta-val">${fmtMoney(app.payment_amount_collected??app.payment_amount_recorded)}</span></div>`);
    if(app.payment_method_confirmed||app.payment_method_recorded){
      lines.push(`<div class="meta-item"><span class="meta-label">Method</span><span class="meta-val">${esc(app.payment_method_confirmed||app.payment_method_recorded)}</span></div>`);
    }
    if(app.payment_transaction_ref)lines.push(`<div class="meta-item"><span class="meta-label">Reference</span><span class="meta-val" style="font-family:monospace">${esc(app.payment_transaction_ref)}</span></div>`);
    blocks.push(`<div class="section"><div class="section-label">Payment</div>
      <div class="payment-card"><div class="payment-title"><span style="font-size:1.1rem">&#10003;</span> ${paid?'Payment Confirmed':'Application Fee Waived'}</div>
      <div class="meta-grid">${lines.join('')}</div>
      ${breakdownHtml}
      ${paid?`<a class="btn-sign" href="${buildReceiptUrl(app, { type: 'application_fee' })}" target="_blank" rel="noopener">View official receipt</a>`:''}
      ${receiptsListHtml}
      ${supportRowHtml}
      </div></div>`);
  } else if(refunded){
    blocks.push(`<div class="section"><div class="section-label">Payment</div>
      <div class="pay-unpaid-card"><div class="pay-unpaid-title">&#8592; Fee Refunded</div>
      <p style="color:var(--muted);font-size:.83rem">Your application fee has been refunded. Please contact us with any questions.</p>
      ${receiptsListHtml}${supportRowHtml}</div></div>`);
  } else if(status==='unpaid'&&fee){
    const isApple = /(Mac|iPhone|iPod|iPad)/i.test(navigator.userAgent || navigator.platform || '');
    const smsSep = isApple ? '&' : '?';
    const primaryName = [app.first_name, app.last_name].filter(Boolean).join(' ').trim();
    const others = (Array.isArray(_portalApplicants) ? _portalApplicants : []).filter(a => !a.is_primary);
    const pendingConsents = others.filter(a => a.screening_consent !== true).length;
    const totalAdults = 1 + others.length;
    const modeMap = {
      centralized: 'Combined (one payment for household)',
      split: 'Split (each adult pays separately)',
      member_covered: 'Designated Member covers fee',
    };
    const msgLines = [
      'Hi Choice Properties, I submitted my rental application and I am ready to complete my application fee payment. Please send payment instructions for my preferred method.',
      '',
      'Application ID: ' + (app.app_id || ''),
    ];
    if (app.property_address) msgLines.push('Property: ' + app.property_address);
    if (primaryName) msgLines.push('Applicant: ' + primaryName);
    if (totalAdults > 1) {
      const names = [];
      if (primaryName) names.push(primaryName);
      others.forEach(a => {
        const nm = [a.first_name, a.last_name].filter(Boolean).join(' ').trim();
        if (nm) names.push(nm);
      });
      msgLines.push('Household: ' + totalAdults + ' adults' + (names.length ? ' — ' + names.join(', ') : ''));
      const pMode = app.household_payment_mode || '';
      if (pMode && modeMap[pMode]) {
        let modeStr = modeMap[pMode];
        if (pMode === 'member_covered' && app.fee_payer_name) modeStr += ' (' + app.fee_payer_name + ')';
        msgLines.push('Payment Mode: ' + modeStr);
      }
    }
    if (prefs.length > 0) msgLines.push('Preferred Payment: ' + prefs.map(p => p.value).join(' / '));
    msgLines.push('Total Amount: ' + fmtMoney(rollup.remaining || fee));
    const payMsg = msgLines.join('\n');
    window._lastPortalPayMsg = payMsg;
    const smsHref = 'sms:+17077063137' + smsSep + 'body=' + encodeURIComponent(payMsg);
    const waHref = 'https://wa.me/17077063137?text=' + encodeURIComponent(payMsg);
    const gateBannerHtml = pendingConsents > 0
      ? `<div class="portal-pay-gate"><span>&#9203;</span><span>Wait until all household members complete their private link (${pendingConsents} pending), then tap below so your whole household is reviewed together.</span></div>`
      : '';

    blocks.push(`<div class="section"><div class="section-label">Payment</div>
      <div class="pay-unpaid-card">
        <div class="pay-unpaid-title">Application Fee Pending — ${fmtMoney(rollup.remaining || fee)}</div>
        <p style="color:var(--muted);font-size:.83rem;margin-bottom:8px;line-height:1.5">Screening fees are <strong>$50.00 per adult applicant, co-applicant, guarantor, or co-signer</strong>. Total household fee: <strong>${fmtMoney(fee)}</strong>.</p>
        ${prefsHtml}
        ${breakdownHtml}
        <div class="portal-pay-box">
          <div class="portal-pay-box-title">Send Details to Complete Payment</div>
          <p class="portal-pay-box-sub">Pick a messaging app below. Your Application ID, property, and payment preference open pre-filled — just hit Send to receive official payment instructions.</p>
          ${gateBannerHtml}
          <div class="portal-pay-actions">
            <a href="${smsHref}" class="portal-pay-card">
              <div class="portal-pay-icon portal-pay-icon--sms">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="8" y1="10" x2="8.01" y2="10"/><line x1="12" y1="10" x2="12.01" y2="10"/><line x1="16" y1="10" x2="16.01" y2="10"/></svg>
              </div>
              <div class="portal-pay-text">
                <div class="portal-pay-title">Text Message (SMS)</div>
                <div class="portal-pay-desc">Send via standard text message</div>
              </div>
              <svg class="portal-pay-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
            </a>
            <a href="${waHref}" class="portal-pay-card" target="_blank" rel="noopener noreferrer">
              <div class="portal-pay-icon portal-pay-icon--wa">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.15 1.59 5.95L0 24l6.33-1.66a11.88 11.88 0 0 0 5.73 1.46h.01c6.55 0 11.89-5.34 11.9-11.9a11.8 11.8 0 0 0-3.45-8.42zM12.06 21.8h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.75.98 1-3.66-.24-.37a9.86 9.86 0 0 1-1.51-5.26C2.16 6.45 6.6 2 12.06 2a9.82 9.82 0 0 1 7 2.9 9.82 9.82 0 0 1 2.9 7c0 5.45-4.44 9.9-9.9 9.9zm5.43-7.42c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.8.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.21 5.08 4.5.71.31 1.26.49 1.69.63.71.22 1.36.19 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z"/></svg>
              </div>
              <div class="portal-pay-text">
                <div class="portal-pay-title">WhatsApp</div>
                <div class="portal-pay-desc">Open WhatsApp with details pre-filled</div>
              </div>
              <svg class="portal-pay-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
            </a>
            <a href="${smsHref}" class="portal-pay-card">
              <div class="portal-pay-icon portal-pay-icon--im">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C6.48 2 2 5.92 2 10.75c0 2.59 1.3 4.92 3.36 6.53L4.5 22l4.74-2.2c.88.18 1.8.28 2.76.28 5.52 0 10-3.92 10-8.75S17.52 2 12 2z"/></svg>
              </div>
              <div class="portal-pay-text">
                <div class="portal-pay-title">iMessage</div>
                <div class="portal-pay-desc">${isApple ? 'Best for iPhone, iPad &amp; Mac' : 'Opens your default messaging app'}</div>
              </div>
              <svg class="portal-pay-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
            </a>
          </div>
          <div class="portal-pay-footer">
            <button type="button" class="portal-pay-copy" data-action="copy-portal-pay-msg">Copy Message</button>
            <span class="portal-pay-tip">On desktop? Copy or use WhatsApp.</span>
          </div>
        </div>
        <p style="color:var(--muted);font-size:.77rem;line-height:1.5;margin-bottom:10px">Need to use a different supported option (Cash App, Venmo, PayPal, Apple Pay, Chime, or Debit / Credit Card)? Mention it in your message — official instructions come directly from Choice Properties, and your receipt will appear here once confirmed.</p>
        ${receiptsListHtml}${supportRowHtml}
      </div></div>`);
  } else if(_portalReceipts.length){
    blocks.push(`<div class="section"><div class="section-label">Payment Records</div>
      <div class="card">${receiptsListHtml}${supportRowHtml}</div></div>`);
  }

  // Reservation deposit & 100% move-in credit flow
  const res = _portalReservation;
  const resStatus = res?.status || '';
  const hfPaid = Boolean(
    app.holding_fee_paid ||
    ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus)
  );
  const hfReq = Boolean(app.holding_fee_requested || resStatus === 'offered');
  const rawAmt = res?.amount ?? app.holding_fee_amount;
  const hfAmt = (rawAmt != null && Number(rawAmt) > 0) ? Number(rawAmt) : null;
  const hfDue = res?.payment_due_at || app.holding_fee_due_date;
  const creditAmt = hfPaid ? (Number(app.holding_fee_credit_amount || res?.credit_amount || hfAmt || 0)) : 0;
  const moveInSummary = computePortalMoveInSummary(app, creditAmt);

  if(hfPaid){
    blocks.push(`<div class="section"><div class="section-label">Reservation Deposit &amp; Credit</div>
      <div class="payment-card"><div class="payment-title"><span>&#10003;</span> Reservation Payment Verified — Property Exclusively Held</div>
      <div class="meta-grid">
        ${hfAmt?`<div class="meta-item"><span class="meta-label">Reservation Collected</span><span class="meta-val">${fmtMoney(hfAmt)}</span></div>`:''}
        ${creditAmt > 0?`<div class="meta-item"><span class="meta-label">100% Move-In Credit</span><span class="meta-val" style="color:#15803d">-${fmtMoney(creditAmt)}</span></div>`:''}
        ${moveInSummary.remaining != null?`<div class="meta-item"><span class="meta-label">Remaining Move-In Balance</span><span class="meta-val">${fmtMoney(moveInSummary.remaining)}</span></div>`:''}
        ${(res?.payment_verified_at || app.holding_fee_paid_at)?`<div class="meta-item"><span class="meta-label">Verified Date</span><span class="meta-val">${fmtDateShort(res?.payment_verified_at || app.holding_fee_paid_at)}</span></div>`:''}
      </div><a class="btn-sign" href="${buildReceiptUrl(app, { type: 'holding_deposit' })}" target="_blank" rel="noopener">View official receipt</a>
      </div></div>`);
  } else if(hfReq){
    blocks.push(`<div class="section"><div class="section-label">Reservation</div>
      <div class="pay-unpaid-card"><div class="pay-unpaid-title">&#128176; Reservation Offer Pending Verified Payment${hfAmt?' — '+fmtMoney(hfAmt):''}</div>
      <p style="color:var(--text);font-size:.83rem;margin-bottom:8px;line-height:1.55">
        <strong>Property Remains Open:</strong> This property is not reserved until Choice Properties verifies and records your reservation payment.${hfDue?' Please complete by <strong>'+fmtDate(hfDue)+'</strong>.':''}
      </p>
      <p style="color:#15803d;font-size:.78rem;margin-bottom:10px;font-weight:600">&#10003; Once verified, 100% of this deposit is credited toward your move-in balance.</p>
      ${res?.payment_instructions ? `<p style="color:var(--text);font-size:.79rem;line-height:1.55;margin-bottom:8px"><strong>Payment Instructions:</strong> ${esc(res.payment_instructions)}</p>` : ''}
      <p style="color:var(--muted);font-size:.76rem">Coordinate directly with Choice Properties: <a href="sms:+17077063137" style="color:#1d4ed8;font-weight:600">Text Us Now</a></p></div></div>`);
  }

  if(_portalLedgerSummary && (Number(_portalLedgerSummary.gross_move_in) > 0 || Number(_portalLedgerSummary.holding_credit) > 0 || Number(_portalLedgerSummary.move_in_payments) > 0 || Number(_portalLedgerSummary.total_refunded) > 0)){
    const ls = _portalLedgerSummary;
    blocks.push(`<div class="section"><div class="section-label">Financial Ledger Summary</div>
      <div class="card">
        <div class="meta-grid">
          ${Number(ls.gross_move_in) > 0 ? `<div class="meta-item"><span class="meta-label">Gross Move-In Charges</span><span class="meta-val">${fmtMoney(ls.gross_move_in)}</span></div>` : ''}
          ${Number(ls.holding_credit) > 0 ? `<div class="meta-item"><span class="meta-label">Verified Holding Credit (100%)</span><span class="meta-val" style="color:#15803d">&minus;${fmtMoney(ls.holding_credit)}</span></div>` : ''}
          ${Number(ls.move_in_payments) > 0 ? `<div class="meta-item"><span class="meta-label">Move-In &amp; Deposit Payments</span><span class="meta-val" style="color:#15803d">&minus;${fmtMoney(ls.move_in_payments)}</span></div>` : ''}
          ${Number(ls.total_refunded) > 0 ? `<div class="meta-item"><span class="meta-label">Total Refunds Issued</span><span class="meta-val">${fmtMoney(ls.total_refunded)}</span></div>` : ''}
          ${ls.remaining_balance != null ? `<div class="meta-item"><span class="meta-label">Remaining Balance Due</span><span class="meta-val" style="font-weight:800">${fmtMoney(ls.remaining_balance)}</span></div>` : ''}
        </div>
      </div></div>`);
  }

  return blocks.join('');
}

function computePortalMoveInSummary(app, creditAmt){
  const n = (v) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? x : 0;
  };
  const nOpt = (v) => {
    if (v == null || v === '') return null;
    const x = Number(v);
    return Number.isFinite(x) && x >= 0 ? x : null;
  };
  const firstCharge = nOpt(app.prorated_first_month) ?? nOpt(app.first_month_rent) ?? n(app.monthly_rent);
  const secDep = nOpt(app.security_deposit) ?? 0;
  const itemized = firstCharge + n(app.last_month_rent) + secDep + n(app.admin_fee) + n(app.key_deposit) + n(app.parking_fee) + n(app.cleaning_fee);
  const hasAnyItemized = app.prorated_first_month != null || app.first_month_rent != null || app.last_month_rent != null || app.security_deposit != null || app.admin_fee != null || app.key_deposit != null || app.parking_fee != null || app.cleaning_fee != null;
  const gross = hasAnyItemized ? Math.round(itemized * 100) / 100 : (itemized > 0 ? Math.round(itemized * 100) / 100 : nOpt(app.move_in_costs));
  const credit = n(creditAmt);
  return {
    gross: gross != null ? gross : null,
    credit,
    remaining: gross != null ? Math.max(0, Math.round((gross - credit) * 100) / 100) : null,
  };
}

// ── Household & multi-applicant status ────────────────────────────────────────
function renderHouseholdSection(app, applicants){
  const list = Array.isArray(applicants) ? applicants : [];
  const hasMulti = list.length > 1 || !!app.has_co_applicant || Number(app.co_applicant_count || 0) > 0 || Number(app.guarantor_count || 0) > 0 || Number(app.co_signer_count || 0) > 0;
  if(!hasMulti) return '';

  const showLeaseSig = app.lease_status && app.lease_status !== 'none';
  const feeCalc = calculatePortalFee(app, list);

  const rows = list.map((a, idx) => {
    const norm = normalizePortalRole(a);
    const fullName = [a.first_name, a.last_name].filter(Boolean).join(' ') || a.email || ('Participant ' + (a.applicant_index || ''));
    const roleLabel = formatPortalRole(norm, a.role);
    const consentOk = a.is_primary || !!a.screening_consent;
    const methodBadge = !a.is_primary
      ? (a.submission_method === 'invited'
          ? (a.info_completed ? '<span class="badge b-approved">Private Link · Self-Completed</span>' : '<span class="badge b-pending">Invited · Info Pending</span>')
          : `<span class="badge b-sent">${consentOk ? 'Authorized by Primary' : 'Completed by Primary'}</span>`)
      : '';
    const consentBadge = consentOk
      ? '<span class="badge b-approved">Screening Authorized</span>'
      : '<span class="badge b-pending">Consent Pending</span>';

    const mFee = Number(a.screening_fee_amount ?? (feeCalc.items[idx]?.fee ?? 50));
    const mPayStatus = a.payment_status || (app.payment_status === 'paid' || app.payment_status === 'waived' ? app.payment_status : 'unpaid');
    const mPayBadgeClass = (mFee === 0 || mPayStatus === 'paid' || mPayStatus === 'waived') ? 'b-approved' : 'b-pending';
    const mPayBadgeLabel = (mFee === 0) ? 'Included Free ($0.00)'
      : (mPayStatus === 'paid') ? `Fee Paid (${fmtMoney(mFee)})`
      : (mPayStatus === 'waived') ? 'Fee Waived ($0.00)'
      : `Fee Due (${fmtMoney(mFee)})`;
    const mPayBadge = `<span class="badge ${mPayBadgeClass}">${esc(mPayBadgeLabel)}</span>`;

    const leaseBadge = showLeaseSig
      ? (a.lease_signature ? '<span class="badge b-approved">Lease Signed</span>' : '<span class="badge b-sent">Signature Pending</span>')
      : '';
    const openCount = Number(a.invite_open_count || 0);
    const linkStatusBadge = !a.is_primary
      ? (a.screening_consent
          ? '<span class="badge b-approved">Completed &amp; Consented</span>'
          : (openCount > 0
              ? `<span class="badge b-sent">Opened (${openCount}x)</span>`
              : (a.submission_method === 'invited' && !a.info_completed
                  ? '<span class="badge b-pending">Not Opened Yet</span>'
                  : '')))
      : '';
    const housingMeta = (!isPortalOccupyingRole(norm) && a.housing_status) ? ' · Housing: ' + a.housing_status : '';
    const prefMethods = [a.selected_payment_method, a.alternative_payment_method, a.third_choice_payment_method].filter(Boolean);
    const prefMethodMeta = prefMethods.length ? ' · Prefers: ' + prefMethods.join(', ') : '';
    return `<div class="household-row">
      <div>
        <div style="font-size:.86rem;font-weight:650;color:var(--text)">${esc(fullName)}</div>
        <div style="font-size:.74rem;color:var(--muted)">${esc(roleLabel)}${esc(housingMeta)}${a.email ? ' · ' + esc(a.email) : ''}${esc(prefMethodMeta)}</div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        ${methodBadge}
        ${linkStatusBadge}
        ${consentBadge}
        ${mPayBadge}
        ${leaseBadge}
      </div>
    </div>`;
  }).join('');

  const payMode = String(app.household_payment_mode || 'centralized').toLowerCase();
  const payerName = app.fee_payer_name || app.fee_payer_email || '';
  const payModeLabel = payMode === 'split'
    ? 'Split — Each Adult Pays $50'
    : payMode === 'member_covered'
      ? ('Covered by ' + (payerName || 'Designated Member'))
      : ('Combined — Paid by ' + (payerName || 'Primary Applicant'));
  const payModeShort = payMode === 'split' ? 'Split ($50 each)' : payMode === 'member_covered' ? 'Member-covered' : 'Combined';

  const nonPrimaryList = list.filter(a => !a.is_primary);
  const completedCount = nonPrimaryList.filter(a => a.info_completed === true || a.submission_method !== 'invited').length;
  const consentedCount = nonPrimaryList.filter(a => a.screening_consent === true).length;
  const pendingMembers = nonPrimaryList.filter(a => a.screening_consent !== true);
  const allReady = nonPrimaryList.length > 0 && pendingMembers.length === 0;
  const readinessBar = nonPrimaryList.length > 0
    ? `<div style="display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin-bottom:10px;padding:9px 12px;border-radius:10px;background:${allReady ? 'var(--acc-success-bg)' : 'var(--acc-warn-bg)'};border:1px solid ${allReady ? 'var(--acc-success-border)' : 'var(--acc-warn-border)'};font-size:.76rem;color:${allReady ? 'var(--acc-success-text)' : 'var(--acc-warn-text)'}">
        <strong>${allReady ? 'Household Ready for Screening' : 'Household Checklist'}</strong>
        <span>Members: <strong>${completedCount}/${nonPrimaryList.length}</strong> complete</span>
        <span>Consent: <strong>${consentedCount}/${nonPrimaryList.length}</strong> signed</span>
        <span>Fee: <strong>${esc(payModeShort)}</strong></span>
      </div>`
    : '';
  const payModeBadgeHtml = `<div style="margin-bottom:8px;font-size:.76rem;color:var(--muted)">Fee Coordination: <strong style="color:var(--text)">${esc(payModeLabel)}</strong></div>`;

  const shareHubHtml = pendingMembers.length > 0
    ? `<div id="portal-hh-hub-wrap" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)">
        <div style="font-size:.82rem;font-weight:700;color:var(--text);margin-bottom:2px">Share Private Links &amp; Recovery</div>
        <div style="font-size:.74rem;color:var(--muted);margin-bottom:6px">Copy, text, show an offline QR code, hand over this device privately, resend email, fix an email typo, or switch entry mode.</div>
        <div id="portal-hh-hub-mount"><div style="font-size:.75rem;color:var(--muted);padding:6px 0">Loading invite links…</div></div>
      </div>`
    : '';

  const fin = calculatePortalFinancials(app, list);
  let incomeSummaryHtml = '';
  if(fin.hasBreakdown || fin.householdIncome > 0 || fin.totalFinancialSupport > 0){
    const parts = [];
    parts.push(`<div class="meta-item"><span class="meta-label">Household Income (Occupants Only)</span><span class="meta-val">${fmtMoney(fin.householdIncome)}/mo</span></div>`);
    if(fin.guarantorSupport > 0 || fin.guarantorCount > 0){
      parts.push(`<div class="meta-item"><span class="meta-label">Guarantor Support</span><span class="meta-val">${fmtMoney(fin.guarantorSupport)}/mo</span></div>`);
    }
    if(fin.coSignerSupport > 0 || fin.coSignerCount > 0){
      parts.push(`<div class="meta-item"><span class="meta-label">Co-Signer Support</span><span class="meta-val">${fmtMoney(fin.coSignerSupport)}/mo</span></div>`);
    }
    if(fin.guarantorSupport > 0 || fin.coSignerSupport > 0){
      parts.push(`<div class="meta-item"><span class="meta-label">Total Financial Support Available</span><span class="meta-val">${fmtMoney(fin.totalFinancialSupport)}/mo</span></div>`);
    }
    parts.push(`<div class="meta-item"><span class="meta-label">Occupying Adults</span><span class="meta-val">${fin.occupyingAdults}</span></div>`);
    incomeSummaryHtml = `<div class="meta-grid" style="margin-top:12px">${parts.join('')}</div>`;
  } else if(app.combined_monthly_income != null && Number(app.combined_monthly_income) > 0){
    incomeSummaryHtml = `<div style="margin-top:10px;font-size:.78rem;color:var(--muted)">Combined household gross monthly income: <strong style="color:var(--text)">${fmtMoney(app.combined_monthly_income)}</strong></div>`;
  }

  return `<div class="section">
    <div class="section-label">Household &amp; Financial Participants (${list.length || (Number(app.co_applicant_count || 0) + 1)})</div>
    <div class="card">
      ${readinessBar}
      ${payModeBadgeHtml}
      <div class="household-list">${rows || '<p style="font-size:.82rem;color:var(--muted)">Household participant details are synced with our underwriting team.</p>'}</div>
      ${shareHubHtml}
      ${incomeSummaryHtml}
    </div>
  </div>`;
}

async function callPortalInviteHub(payload){
  const headers = {
    'Content-Type': 'application/json',
    'apikey': CONFIG.SUPABASE_ANON_KEY,
  };
  try {
    const sb = getSB();
    if (sb) {
      const { data: sd } = await sb.auth.getSession();
      const jwt = sd?.session?.access_token;
      if (jwt) headers.Authorization = 'Bearer ' + jwt;
    }
  } catch (_) {}
  const body = Object.assign({}, payload);
  if (_portalUploadToken && !body.portal_token) body.portal_token = _portalUploadToken;
  const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/manage-household-invite', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Could not update invite link.');
  }
  return json;
}

async function hydratePortalHouseholdShareHub(app){
  const mount = document.getElementById('portal-hh-hub-mount');
  if (!mount || !app || !app.app_id) return;
  if (!window.CPHouseholdShare || typeof window.CPHouseholdShare.renderHub !== 'function') {
    mount.innerHTML = '';
    return;
  }
  const appId = app.app_id;
  const renderList = async () => {
    try {
      const data = await callPortalInviteHub({ action: 'list_links', app_id: appId });
      const pending = (data.members || []).filter(m => !m.screening_consent);
      if (!pending.length) {
        mount.innerHTML = '<div style="font-size:.76rem;color:var(--acc-success-text)">All household members have completed authorization.</div>';
        return;
      }
      window.CPHouseholdShare.renderHub(mount, {
        members: pending,
        propertyAddress: data.property_address || app.property_address || '',
        onAction: async (act, member, extra) => {
          if (act === 'generate' || act === 'rotate') {
            await callPortalInviteHub({
              action: 'get_or_rotate_link',
              app_id: appId,
              applicant_id: member.applicant_id,
              rotate: act === 'rotate',
            });
            await renderList();
            return { message: act === 'rotate' ? 'Fresh private link created. Old link revoked.' : 'Private link ready to share.' };
          }
          if (act === 'resend') {
            const res = await callPortalInviteHub({ action: 'resend_email', app_id: appId, applicant_id: member.applicant_id });
            await renderList();
            return { message: res.email_sent ? 'Invite email resent.' : 'Link ready — email delivery could not be confirmed.' };
          }
          if (act === 'update-email') {
            const res = await callPortalInviteHub({
              action: 'update_email',
              app_id: appId,
              applicant_id: member.applicant_id,
              email: extra?.email || '',
              send_email: true,
            });
            await renderList();
            return { message: res.email_sent ? 'Email updated and fresh link sent.' : 'Email updated and new link generated.' };
          }
          if (act === 'switch-primary' || act === 'switch-invited') {
            const mode = act === 'switch-invited' ? 'invited' : 'primary_completed';
            await callPortalInviteHub({
              action: 'switch_mode',
              app_id: appId,
              applicant_id: member.applicant_id,
              submission_method: mode,
            });
            await renderList();
            return { message: mode === 'invited' ? 'Switched to Private Link mode.' : 'Switched to Primary Entry mode.' };
          }
          return null;
        },
      });
    } catch (err) {
      mount.innerHTML = `<div style="font-size:.75rem;color:var(--muted)">${esc((err && err.message) || 'Invite links are available once signed in.')}</div>`;
    }
  };
  await renderList();
}

// ── Application credits (30-day re-apply credit policy) ───────────────────────
function renderCreditsSection(credits){
  const list = (Array.isArray(credits) ? credits : []).filter(c => c && c.status !== 'revoked');
  if(!list.length) return '';
  const active = list.filter(c => Number(c.remaining_credits || 0) > 0 && (!c.expires_at || new Date(c.expires_at).getTime() > Date.now()));
  if(!active.length) return '';

  const totalRemaining = active.reduce((sum, c) => sum + Number(c.remaining_credits || 0), 0);
  const itemsHtml = active.map(c => {
    const exp = c.expires_at ? fmtDateShort(c.expires_at) : '30 days from issuance';
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 0;border-top:1px solid rgba(16,185,129,.22)">
      <div style="font-size:.82rem;color:#065f46">
        <strong>${Number(c.remaining_credits || 0)} of ${Number(c.total_credits || 2)} credits remaining</strong>
        <div style="font-size:.74rem;color:#047857">Valid through ${esc(exp)}${c.original_app_id ? ' · From ' + esc(c.original_app_id) : ''}</div>
      </div>
      <a href="/apply/start.html" class="btn-sign" style="padding:8px 14px;font-size:.78rem;background:#047857;text-decoration:none">Apply with Credit &rarr;</a>
    </div>`;
  }).join('');

  return `<div class="section">
    <div class="section-label">Application Credits</div>
    <div class="credit-card">
      <div style="font-size:.92rem;font-weight:700;color:#065f46;margin-bottom:4px">&#10003; ${totalRemaining} Reusable Application Credit${totalRemaining === 1 ? '' : 's'} Available</div>
      <p style="font-size:.79rem;color:#047857;margin-bottom:10px;line-height:1.5">Under our Application Credit Policy, you can apply to other eligible Choice Properties without paying another primary screening fee ($50 credit value per reuse).</p>
      ${itemsHtml}
    </div>
  </div>`;
}

// ── Official Documents Vault (PDFs, notices, agreements, statements) ─────────
function renderOfficialDocumentsVault(app){
  const list = Array.isArray(_portalIssuedDocs) ? _portalIssuedDocs.filter(d => !d.status || d.status === 'issued') : [];
  if(!list.length) return '';
  const DOC_KIND_TAG = {
    holding_agreement: 'Holding Agreement',
    approval_letter: 'Approval Letter',
    conditional_approval: 'Conditional Approval',
    move_in_statement: 'Move-In Statement',
    welcome_packet: 'Welcome Packet',
    residency_verification: 'Proof of Residency',
    rental_verification_vor: 'Verification of Rent (VOR)',
    zero_balance_clearance: 'Zero-Balance Clearance',
    payment_arrangement: 'Payment Plan Agreement',
    holding_refund_release: '100% Holding Refund Release',
    key_surrender_receipt: 'Key Surrender Receipt',
    early_termination_release: 'Mutual Termination Release',
    lease_violation_notice: 'Lease Violation Notice',
    violation_cleared_memo: 'Violation Resolved Memo',
    vacate_acknowledgment: 'Vacate Acknowledgment',
    property_representation: 'Representation Certificate',
    payment_authorization_memo: 'Anti-Scam Payment Protocol',
    maintenance_work_order: 'Work Order Proof',
    custom_official_letter: 'Official Letter',
    adverse_action_notice: 'Adverse Action Notice',
    application_credit_cert: 'Credit Certificate',
    renewal_offer: 'Renewal Offer',
    late_rent_notice: 'Late Rent Notice',
    pay_or_quit: 'Statutory Notice',
    notice_of_entry: 'Notice of Entry',
    lease_amendment_summary: 'Amendment Summary',
    inspection_move_in: 'Move-In Inspection',
    inspection_mid_term: 'Mid-Term Inspection',
    inspection_move_out: 'Move-Out Inspection',
    deposit_accounting: 'Deposit Settlement',
    receipt: 'Official Receipt',
  };
  const rows = list.map(d => {
    const tag = DOC_KIND_TAG[d.doc_kind] || String(d.doc_kind || 'Document').replace(/_/g, ' ');
    const verifyHref = d.qr_verify_token ? `/verify-lease.html?t=${encodeURIComponent(d.qr_verify_token)}` : '';
    const verifyAbs = verifyHref ? `${window.location.origin}${verifyHref}` : '';
    return `<div class="receipt-row">
      <div>
        <div style="font-weight:600;color:var(--text)">${esc(d.title || tag)}</div>
        <div class="tx-meta">${esc(tag)}${d.doc_number ? ' · ' + esc(d.doc_number) : ''} · ${fmtDateShort(d.issued_at)}</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        ${verifyAbs ? `<button type="button" class="member-pay-btn" style="background:var(--surface);color:var(--text);border:1px solid var(--border)" data-action="copy-verify-url" data-url="${esc(verifyAbs)}">Copy Verify Link</button>` : ''}
        ${verifyHref ? `<a class="member-pay-btn" style="background:var(--surface);color:var(--text);border:1px solid var(--border)" href="${verifyHref}" target="_blank" rel="noopener noreferrer">Verify Seal</a>` : ''}
        <button type="button" class="member-pay-btn" data-action="dl-issued-doc" data-doc-id="${esc(d.id)}">Download PDF</button>
      </div>
    </div>`;
  }).join('');

  return `<div class="section" id="official-docs-vault">
    <div class="section-label">Official Documents Vault</div>
    <div class="card">
      <p style="font-size:.8rem;color:var(--muted);margin:0 0 10px">Signed agreements, proof of residency &amp; rent verification letters, payment plans, move-in statements, inspection reports, and cryptographic receipts for your file.</p>
      <div class="receipt-list">${rows}</div>
    </div>
  </div>`;
}

// ── Documents submitted with the original application ────────────────────────
function renderSubmittedDocs(app){
  if(['denied','withdrawn'].includes(app.status)) return '';
  return `<div class="section" id="submitted-docs-section" style="display:none">
    <div class="section-label">Documents on File</div>
    <div class="card" id="submitted-docs-card">
      <p style="color:var(--muted);font-size:.82rem;margin-bottom:10px">Files attached to your application or uploaded in this portal. Shared only with our leasing team.</p>
      <div id="submitted-docs-list" style="display:flex;flex-direction:column;gap:8px"></div>
    </div>
  </div>`;
}

async function loadSubmittedDocs(appId){
  try{
    const sb=getSB();
    const folders=[
      appId+'/applicant_upload',
      appId,
      appId+'/government_id',
      appId+'/pay_stub',
      appId+'/bank_statement',
      appId+'/proof_of_income',
      appId+'/guarantor_support',
      appId+'/other',
    ];
    for(let i=0;i<=6;i++) folders.push(appId+'/applicant_'+i);
    const listRes = await Promise.allSettled(
      folders.map(f=>sb.storage.from('application-docs').list(f,{limit:40,sortBy:{column:'created_at',order:'desc'}}).then(r=>({folder:f,files:r?.error?[]:(r?.data||[])})))
    );

    const byPath=new Map();
    const applicantMap=new Map((_portalApplicants||[]).map(a=>[a.id,a]));

    (_portalDocs||[]).forEach(d=>{
      const path=d.storage_path||'';
      if(!path) return;
      const name=d.original_file_name||path.split('/').pop()||'document';
      const owner=d.applicant_id?applicantMap.get(d.applicant_id):null;
      const ownerName=owner?[owner.first_name,owner.last_name].filter(Boolean).join(' ').trim():'';
      byPath.set(path,{
        path,
        bucket:d.bucket||'application-docs',
        name,
        docType:d.doc_type||'',
        reviewStatus:d.review_status||'',
        ownerName
      });
    });

    listRes.forEach(r=>{
      if(r.status!=='fulfilled') return;
      const {folder,files}=r.value;
      (files||[]).forEach(f=>{
        if(!f?.name || f.id==null && !/\.[a-z0-9]{2,5}$/i.test(f.name)) return;
        const name=f.name||'document';
        const path=folder+'/'+name;
        if(!byPath.has(path)){
          byPath.set(path,{path,bucket:'application-docs',name,docType:'',reviewStatus:'',ownerName:''});
        }
      });
    });

    const merged=Array.from(byPath.values());
    const section=document.getElementById('submitted-docs-section');
    const list=document.getElementById('submitted-docs-list');
    if(!section||!list) return;
    if(!merged.length){section.style.display='none';return;}

    const reviewLabel={verified:'Verified',rejected:'Needs Attention',pending:'In Review'};
    list.innerHTML=merged.map(item=>{
      const isPdf=/\.pdf$/i.test(item.name);
      const icon=isPdf?'&#128196;':'&#128247;';
      const metaParts=[];
      if(item.docType) metaParts.push(item.docType.replace(/_/g,' '));
      if(item.ownerName) metaParts.push(item.ownerName);
      if(item.reviewStatus && reviewLabel[item.reviewStatus]) metaParts.push(reviewLabel[item.reviewStatus]);
      const meta=metaParts.length?`<span style="font-size:.72rem;color:var(--muted);display:block">${esc(metaParts.join(' · '))}</span>`:'';
      return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 12px;background:var(--surface-2);border-radius:var(--r-md);border:1px solid var(--hairline)">
        <span style="display:flex;align-items:center;gap:8px;font-size:.83rem;font-weight:500;min-width:0">
          <span>${icon}</span>
          <span style="min-width:0">
            <span style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.name)}</span>
            ${meta}
          </span>
        </span>
        <button type="button" style="flex-shrink:0;font-size:.75rem;font-weight:600;color:#1d4ed8;background:none;border:none;cursor:pointer;padding:4px 8px;border-radius:6px;white-space:nowrap"
          data-action="dl-submitted-doc" data-path="${esc(item.path)}" data-bucket="${esc(item.bucket)}">Download</button>
      </div>`;
    }).join('');
    section.style.display='';
  } catch(_){}
}

async function downloadSubmittedDoc(path, bucket){
  try{
    const bkt=bucket||'application-docs';
    const {data,error}=await getSB().storage.from(bkt).createSignedUrl(path,300);
    if(error||!data?.signedUrl){showToast('Could not get download link','danger');return;}
    openExternalUrl(data.signedUrl);
  }catch(e){showToast(e.message,'danger');}
}

// ── Document upload (checklist with live file list) ──────────────────────────
function renderDocUpload(app){
  if(['denied','withdrawn'].includes(app.status))return '';
  const checklist = renderDocChecklist({});
  let ownerSelector = '';
  if(Array.isArray(_portalApplicants) && _portalApplicants.length > 1){
    const currentEmail = (_portalUserEmail || '').toLowerCase();
    const defaultApp = _portalApplicants.find(a => (a.email || '').toLowerCase() === currentEmail)
      || _portalApplicants.find(a => a.is_primary)
      || _portalApplicants[0];
    const opts = _portalApplicants.map(a => {
      const label = [a.first_name, a.last_name].filter(Boolean).join(' ') || a.email || ('Participant ' + (a.applicant_index || ''));
      const roleTag = formatPortalRole(normalizePortalRole(a), a.role);
      const sel = defaultApp && defaultApp.id === a.id ? ' selected' : '';
      return `<option value="${esc(a.id)}"${sel}>${esc(label)} (${esc(roleTag)})</option>`;
    }).join('');
    ownerSelector = `<div class="doc-owner-bar">
      <label for="doc-applicant-select">Document belongs to</label>
      <select id="doc-applicant-select">${opts}</select>
    </div>`;
  }
  return `<div class="section"><div class="section-label">Documents</div>
    <div class="card" id="doc-checklist-card" data-app-id="${esc(app.app_id)}">
      <p style="color:var(--muted);font-size:.82rem;margin-bottom:6px">PDF, JPG, or PNG accepted. Files are private and shared only with our team.</p>
      ${ownerSelector}
      <div class="dropzone" id="doc-dropzone" data-active="0" aria-label="Drag and drop documents here">
        <svg class="ico"><use href="#i-upload-cloud"/></svg>
        <div><strong>Drag &amp; drop files here</strong> &middot; we'll route them to the right slot below.</div>
      </div>
      <div id="doc-checklist-list">${checklist}</div>
    </div></div>`;
}

// Phase 2: accepts an optional `prefetchedDocs` array (rows from
// application_documents, returned by the tenant_portal_state RPC). When
// supplied, we skip the storage.list round-trip entirely. When omitted,
// we fall back to listing the storage bucket (legacy path, still works
// even if the migration is not applied).
async function populateDocChecklist(appId, prefetchedDocs){
  const card = document.getElementById('doc-checklist-card');
  const list = document.getElementById('doc-checklist-list');
  if(!card || !list) return;
  const grouped = Array.isArray(prefetchedDocs)
    ? groupDocsFromTable(prefetchedDocs)
    : await loadUploadedDocsList(appId);
  list.innerHTML = renderDocChecklist(grouped);
  // Restamp the data-app-id attribute on each file input (uploadDoc reads it).
  list.querySelectorAll('input[type=file][data-doc-type]').forEach(el => {
    el.dataset.appId = appId;
  });
}

// Convert application_documents rows into the same shape that
// loadUploadedDocsList (storage list) returns: { docType: [{name}, ...] }.
function groupDocsFromTable(rows){
  const grouped = {};
  (rows || []).forEach(d => {
    const type = String(d.doc_type || '').toLowerCase();
    const key = REQUIRED_DOCS.find(x => x.type === type)?.type || 'other';
    const name = d.original_file_name || String(d.storage_path || '').split('/').pop() || 'document';
    (grouped[key] = grouped[key] || []).push({ name: name });
  });
  return grouped;
}

// ── Document upload (Phase 2: multi-file with parallel uploads) ─────────────
// uploadOneFile is the single-file primitive — signs an upload URL via the
// request-upload-url Edge Function and PUTs the file. Returns true/false.
// uploadDocFiles is the multi-file orchestrator: reads every file from the
// input, runs uploads in parallel (capped at 4 concurrent — polite to the
// signing function), shows live progress in the per-doc status line, and
// refreshes the checklist once all uploads settle.
async function uploadOneFile(docType, appId, file){
  if(!file) return { ok:false, name:'', error:'No file' };
  try {
    const { data:{ session } } = await getSB().auth.getSession();
    const token = session?.access_token;
    if(!token) return { ok:false, name:file.name, error:'Not signed in' };
    const applicantId = document.getElementById('doc-applicant-select')?.value || '';
    const payload = { app_id:appId, file_name:file.name, file_type:file.type, doc_type:docType };
    if(applicantId) payload.applicant_id = applicantId;
    const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/request-upload-url', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'apikey':CONFIG.SUPABASE_ANON_KEY, 'Authorization':'Bearer ' + token },
      body: JSON.stringify(payload),
    });
    const d = await res.json().catch(() => ({}));
    if(!res.ok || !d.signed_url) return { ok:false, name:file.name, error: d.error || ('HTTP ' + res.status) };
    const up = await fetch(d.signed_url, { method:'PUT', headers:{ 'Content-Type':file.type, 'x-upsert':'true' }, body:file });
    if(!up.ok) return { ok:false, name:file.name, error:'Upload PUT failed' };
    return { ok:true, name:file.name };
  } catch(e) {
    return { ok:false, name:file?.name || '', error:e.message };
  }
}

async function uploadDocFiles(docType, appId, inputId, statusId){
  const input  = document.getElementById(inputId);
  const status = document.getElementById(statusId);
  if(!input) return;
  const files = Array.from(input.files || []);
  if(!files.length) return;
  const total = files.length;
  if(status){
    status.style.color = '#1d4ed8';
    status.textContent = total === 1 ? 'Uploading…' : ('Uploading 0 / ' + total + '…');
  }

  const CONCURRENCY = 4;
  const queue = files.slice();
  let done = 0, failed = 0;
  const failures = [];
  const updateStatus = () => {
    if(!status || total <= 1) return;
    const seen = done + failed;
    status.textContent = 'Uploading ' + seen + ' / ' + total + (failed ? ' (' + failed + ' failed)' : '') + '…';
  };
  const worker = async () => {
    while(queue.length){
      const f = queue.shift();
      const r = await uploadOneFile(docType, appId, f);
      if(r.ok){ done++; } else { failed++; failures.push(r); }
      updateStatus();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));

  if(status){
    if(failed === 0){
      status.innerHTML = '&#10003; ' + (total === 1 ? esc(files[0].name) : (total + ' files uploaded'));
      status.style.color = 'var(--acc-success-text)';
      showToast(total === 1 ? (esc(files[0].name) + ' uploaded') : (total + ' files uploaded'), 'success');
    } else if(done === 0){
      status.textContent = total === 1 ? 'Upload failed. Try again.' : 'All ' + total + ' uploads failed.';
      status.style.color = 'var(--acc-danger-text)';
      showToast(failures[0]?.error || 'Upload failed. Try again.', 'danger');
    } else {
      status.innerHTML = '&#10003; ' + done + ' uploaded · ' + failed + ' failed';
      status.style.color = 'var(--acc-warn-text)';
      showToast(done + ' uploaded, ' + failed + ' failed', 'warn');
    }
  }
  input.value = '';
  if(window._portalAppId){
    try{
      const {data:refreshedDocs}=await getSB().from('application_documents')
        .select('id,app_id,applicant_id,bucket,storage_path,original_file_name,doc_type,review_status,review_notes,uploaded_by_email,created_at')
        .eq('app_id',window._portalAppId)
        .order('created_at',{ascending:false});
      if(Array.isArray(refreshedDocs)) _portalDocs=refreshedDocs;
    }catch(_){}
    populateDocChecklist(window._portalAppId, _portalDocs.length ? _portalDocs : undefined);
    loadSubmittedDocs(window._portalAppId);
  }
}

// Back-compat alias — older code paths referenced uploadDoc().
async function uploadDoc(docType, appId, inputId, statusId){
  return uploadDocFiles(docType, appId, inputId, statusId);
}

// ── Required documents (also used by checklist + uploader) ──────────────────
const REQUIRED_DOCS = [
  { type:'government_id',     label:'Government ID',           required:true,  hint:"Driver's license, passport, or state ID" },
  { type:'pay_stub',          label:'Pay Stub (last 2 months)',required:true,  hint:'Most recent 2 months of pay stubs' },
  { type:'bank_statement',    label:'Bank Statement',          required:true,  hint:'Most recent statement' },
  { type:'guarantor_support', label:'Financial Support Docs',  required:false, hint:'Optional guarantor / co-signer income or asset verification' },
  { type:'other',             label:'Other Document',          required:false, hint:'Optional supporting documents' },
];

// ── Next-step decision engine ─────────────────────────────────────────────────
// Returns { tone, eyebrow, title, sub, ctaLabel, ctaHref, ctaAction, deadline }
function nextStepFor(app){
  const status      = app.status || 'pending';
  const lease       = app.lease_status || 'none';
  const mi          = app.move_in_status || null;
  const payStatus   = app.payment_status || 'unpaid';
  const hfReq       = !!app.holding_fee_requested;
  const hfPaid      = !!app.holding_fee_paid;

  // Move-in done — it's home time.
  if(mi === 'completed' || mi === 'confirmed'){
    return { tone:'success', eyebrow:'You\'re all set', title:'Welcome home.',
      sub: app.move_in_date_actual
        ? 'Move-in date: ' + fmtDate(app.move_in_date_actual) + '. We\'ll be in touch with key pickup details.'
        : 'Your move-in is confirmed. We\'ll be in touch with key pickup details.' };
  }

  // Lease awaiting tenant signature
  if(lease === 'sent' && app.tenant_sign_token){
    return { tone:'info', eyebrow:'Action required', title:'Your lease is ready to sign.',
      sub:'Please review and sign as soon as possible — your move-in date depends on it.',
      ctaLabel:'Sign your lease', ctaHref:'/lease-sign.html?token=' + encodeURIComponent(app.tenant_sign_token),
      ctaIcon:'i-edit',
      deadline: app.lease_sent_date ? new Date(new Date(app.lease_sent_date).getTime() + 1000*60*60*48).toISOString() : null,
      deadlineLabel:'48-hr signing window' };
  }
  if(lease === 'awaiting_co_sign'){
    return { tone:'info', eyebrow:'Almost there', title:'Waiting for additional household signers.',
      sub:'You\'ve signed — we\'re waiting for all required household signers (co-applicants / guarantors / co-signers) to complete their signatures.' };
  }
  if(lease === 'signed' || lease === 'co_signed'){
    if(app.management_cosigned === true){
      return { tone:'success', eyebrow:'Lease fully executed', title:'Your lease is fully executed.',
        sub: app.lease_start_date ? 'Lease starts ' + fmtDate(app.lease_start_date) + '. Move-in details to follow.' : 'Move-in scheduling next. Your team will be in touch.',
        ctaLabel:'Download lease', ctaAction:'download-lease', ctaIcon:'i-download' };
    }
    return { tone:'info', eyebrow:'Awaiting countersignature', title:'Signature received — awaiting countersignature.',
      sub:'All household signatures are recorded. Your executed PDF will be finalized once Choice Properties countersigns.',
      ctaLabel:'Download signed copy', ctaAction:'download-lease', ctaIcon:'i-download' };
  }

  // Reservation workflow
  const res = _portalReservation;
  const resStatus = res?.status || '';
  const isResPaid = Boolean(
    hfPaid ||
    ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus)
  );
  const isResOffered = Boolean(!isResPaid && (hfReq || resStatus === 'offered'));
  const resAmt = res?.amount ?? app.holding_fee_amount;
  const resDue = res?.payment_due_at || app.holding_fee_due_date;

  if(isResOffered){
    return { tone:'warn', eyebrow:'Pending Verified Payment', title:'Complete your reservation payment to hold this property.',
      sub: (resAmt && Number(resAmt) > 0 ? 'Reservation Amount: ' + fmtMoney(resAmt) + '. ' : '') +
           'Your property is not reserved yet and remains open to other applicants until Choice Properties verifies and records your reservation payment. 100% of verified reservation funds are credited toward your move-in balance.',
      ctaLabel:'Text Coordinator', ctaHref:'sms:+17077063137', ctaIcon:'i-dollar',
      deadline: resDue || null, deadlineLabel:'Due' };
  }
  if(isResPaid && lease === 'none'){
    const tourSub = res?.viewing_scheduled_at && res?.viewing_status !== 'completed'
      ? `Your property tour is scheduled for ${fmtDate(res.viewing_scheduled_at)} (valid Government-issued photo ID required for attendees). We are also preparing your Residential Lease Agreement.`
      : 'Choice Properties has verified your reservation payment, placed the property on exclusive hold, and credited 100% toward your move-in balance while preparing your lease.';
    return { tone:'info', eyebrow:'Reserved Exclusively', title:'Reservation verified — property held for you.',
      sub: tourSub };
  }

  // Approved, no reservation offer or payment recorded yet
  if(status === 'approved'){
    return { tone:'success', eyebrow:'Application Approved', title:'You\'ve been approved.',
      sub:'Your Choice Properties leasing coordinator will share reservation terms and next steps shortly. Properties remain open until a reservation payment is verified and recorded.' };
  }

  // Conditionally approved by underwriting
  if(status === 'conditionally_approved'){
    return { tone:'warn', eyebrow:'Conditional Approval', title:'Conditionally approved — action needed.',
      sub: app.conditional_approval_note || 'Your application is conditionally approved. Please review and satisfy the requirement below to proceed to full approval and lease preparation.',
      ctaLabel:'Upload Supporting Documents', ctaHref:'#doc-checklist-card', ctaIcon:'i-upload' };
  }
  // Additional information requested by underwriting
  if(status === 'additional_info_required'){
    return { tone:'warn', eyebrow:'Action required', title:'Additional Information Required.',
      sub: app.additional_info_note || 'Our underwriting team requested additional documents or clarification to continue reviewing your application.',
      ctaLabel:'Upload Requested Documents', ctaHref:'#doc-checklist-card', ctaIcon:'i-upload' };
  }

  // Application fee unpaid — manual payment coordination
  const rollup = calculateHouseholdPaymentRollup(app, _portalApplicants);
  const dueDisplay = rollup.remaining || Number(app.application_fee || 0);
  if(payStatus === 'unpaid' && dueDisplay > 0){
    const prefMethod = formatPortalManualMethod(app.primary_payment_method, app.primary_payment_method_other);
    return {
      tone:'warn',
      eyebrow:'Payment Arrangement Pending',
      title:'Application fee pending — ' + fmtMoney(dueDisplay) + '.',
      sub: prefMethod
        ? ('A Choice Properties leasing coordinator will text or message you shortly to arrange your preferred method (' + prefMethod + ').')
        : 'A Choice Properties leasing coordinator will text or message you shortly to arrange your screening fee.'
    };
  }

  if(status === 'waitlisted'){
    return { tone:'purple', eyebrow:'On waitlist', title:'You\'re on the waitlist.',
      sub:'We\'ll contact you the moment a unit opens up. Browsing other listings in the meantime is welcome.' };
  }
  if(status === 'denied'){
    return { tone:'danger', eyebrow:'Decision', title:'Not Approved.',
      sub:'We were unable to approve this application for the property. You\'re welcome to apply for other available properties.',
      ctaLabel:'Browse properties', ctaHref:'/listings.html', ctaIcon:'i-arrow' };
  }
  if(status === 'withdrawn'){
    return { tone:'info', eyebrow:'Withdrawn', title:'This application has been withdrawn.',
      sub:'If you\'d like to reapply in the future, we\'re here to help.' };
  }
  if(status === 'under_review'){
    return { tone:'info', eyebrow:'Under Review', title:'Your application is under active review.',
      sub:'Our leasing team is evaluating your household screening and documents. Decisions typically arrive within 24–48 hours of completed payment.' };
  }

  // Default — pending review
  return { tone:'info', eyebrow:'Application Submitted', title:'Your application is submitted.',
    sub:'Decisions typically arrive within 24–48 hours after screening payments and required authorizations are completed.' };
}

// ── Countdown badge ──────────────────────────────────────────────────────────
function countdownHtml(deadlineISO, label){
  if(!deadlineISO) return '';
  return `<span class="countdown" data-deadline="${esc(deadlineISO)}" data-label="${esc(label||'')}">
    <svg class="ico"><use href="#i-clock"/></svg><span class="cd-text">…</span>
  </span>`;
}
function tickCountdown(el){
  const deadline = new Date(el.dataset.deadline).getTime();
  if(isNaN(deadline)) return;
  const now = Date.now();
  const diff = deadline - now;
  const label = el.dataset.label || '';
  const txt = el.querySelector('.cd-text');
  if(diff <= 0){
    el.dataset.expired = '1';
    el.dataset.urgent = '0';
    if(txt) txt.textContent = (label ? label + ' · ' : '') + 'Past due';
    return;
  }
  const hrs = diff / (1000*60*60);
  el.dataset.urgent = (hrs <= 12) ? '1' : '0';
  el.dataset.expired = '0';
  let str;
  if(hrs >= 24){
    const d = Math.floor(hrs / 24);
    const h = Math.floor(hrs - d*24);
    str = d + 'd ' + h + 'h left';
  } else if(hrs >= 1){
    const h = Math.floor(hrs);
    const m = Math.floor((diff - h*1000*60*60) / (1000*60));
    str = h + 'h ' + m + 'm left';
  } else {
    const m = Math.max(1, Math.ceil(diff / (1000*60)));
    str = m + 'm left';
  }
  if(txt) txt.textContent = (label ? label + ' · ' : '') + str;
}
let _cdTimer = null;
function startCountdownTickers(root){
  if(_cdTimer){ clearInterval(_cdTimer); _cdTimer = null; }
  const els = (root || document).querySelectorAll('.countdown[data-deadline]');
  if(!els.length) return;
  els.forEach(tickCountdown);
  _cdTimer = setInterval(() => {
    document.querySelectorAll('.countdown[data-deadline]').forEach(tickCountdown);
  }, 30000);
}

// ── Hero block ───────────────────────────────────────────────────────────────
function renderHero(app, step){
  const cta = step.ctaLabel
    ? (step.ctaHref
        ? `<a class="hero-cta" href="${esc(step.ctaHref)}"><svg class="ico ico-lg"><use href="#${esc(step.ctaIcon||'i-arrow')}"/></svg>${esc(step.ctaLabel)}</a>`
        : `<button class="hero-cta" type="button" data-action="${esc(step.ctaAction||'')}"><svg class="ico ico-lg"><use href="#${esc(step.ctaIcon||'i-arrow')}"/></svg>${esc(step.ctaLabel)}</button>`)
    : '';
  const cd = step.deadline ? countdownHtml(step.deadline, step.deadlineLabel) : '';
  // Tone-appropriate hero icon (defaults to step.ctaIcon, then a tone-based fallback).
  const toneIconMap = {success:'i-check', warn:'i-clock', danger:'i-x', info:'i-bell', purple:'i-bell'};
  const heroIcon = step.heroIcon || step.ctaIcon || toneIconMap[step.tone] || 'i-bell';
  return `<div class="hero" data-tone="${esc(step.tone||'info')}">
    <div class="hero-icon"><svg class="ico"><use href="#${esc(heroIcon)}"/></svg></div>
    <div class="hero-eyebrow">${esc(step.eyebrow||'')}${cd?' &nbsp;'+cd:''}</div>
    <div class="hero-title">${esc(step.title||'')}</div>
    <div class="hero-sub">${esc(step.sub||'')}</div>
    ${cta}
  </div>`;
}

// ── Progress bar ─────────────────────────────────────────────────────────────
function renderProgress(steps){
  const totalUnits = steps.length;
  let done = 0;
  steps.forEach(s => { if(s.done) done++; });
  // Half-credit for the active step.
  const active = steps.find(s => s.active && !s.done);
  const pct = Math.round(((done + (active ? 0.5 : 0)) / totalUnits) * 100);
  const labelIdx = active ? steps.indexOf(active) + 1 : done;
  return `<div class="progress-wrap">
    <div class="progress-row"><span>Step ${labelIdx} of ${totalUnits}</span><span>${pct}%</span></div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
      <div class="progress-fill" style="width:${pct}%"></div>
    </div>
  </div>`;
}

// ── Uploaded documents (live list from storage) ──────────────────────────────
async function loadUploadedDocsList(appId){
  try{
    const sb = getSB();
    const folders = [appId, appId+'/applicant_upload', appId+'/government_id', appId+'/pay_stub', appId+'/bank_statement', appId+'/proof_of_income', appId+'/guarantor_support', appId+'/other'];
    for(let i=0;i<=6;i++) folders.push(appId+'/applicant_'+i);
    const listRes = await Promise.allSettled(
      folders.map(f => sb.storage.from('application-docs').list(f, { limit:100, sortBy:{ column:'created_at', order:'desc' } }).then(r => ({ folder:f, files:r?.error ? [] : (r?.data||[]) })))
    );
    const grouped = {};
    listRes.forEach(r => {
      if(r.status !== 'fulfilled') return;
      const { folder, files } = r.value;
      const folderType = folder.split('/')[1] || '';
      (files||[]).forEach(f => {
        if(!f?.name || (f.id==null && !/\.[a-z0-9]{2,5}$/i.test(f.name))) return;
        const m = (f.name||'').match(/^([a-z_]+?)(?:_\d+)?[_-]/i) || (f.name||'').match(/^([a-z_]+)/i);
        const type = (REQUIRED_DOCS.find(d => d.type === folderType)?.type) || (m && m[1] ? m[1].toLowerCase() : 'other');
        const key = REQUIRED_DOCS.find(d => d.type === type)?.type || 'other';
        (grouped[key] = grouped[key] || []).push(f);
      });
    });
    return grouped;
  } catch(_){ return {}; }
}

function renderDocChecklist(grouped){
  return REQUIRED_DOCS.map(d => {
    const files = grouped[d.type] || [];
    const has = files.length > 0;
    const state = has ? 'done' : (d.required ? 'required' : 'optional');
    const icon = has ? '<svg class="ico"><use href="#i-check"/></svg>' : (d.required ? '!' : '+');
    const statusText = has
      ? files.length + ' file' + (files.length!==1?'s':'') + ' uploaded'
      : (d.required ? 'Required · ' + d.hint : 'Optional · ' + d.hint);
    const filesList = has
      ? `<div class="doc-check-files">${files.slice(0,3).map(f =>
          `<span class="doc-check-file"><svg class="ico"><use href="#i-doc"/></svg>${esc(f.name)}</span>`
        ).join('')}${files.length>3?`<span class="doc-check-file" style="color:var(--muted)">+ ${files.length-3} more</span>`:''}</div>`
      : '';
    const btnLabel = has ? 'Replace' : (d.required ? 'Upload' : 'Add');
    const camId = 'cam-' + d.type;
    return `<div class="doc-check" data-state="${state}" style="position:relative">
      <button class="cam-btn" type="button" data-action="choose-file" data-target="${camId}" aria-label="Take photo for ${esc(d.label)}">
        <svg class="ico"><use href="#i-cam"/></svg>
      </button>
      <span class="doc-check-icon">${icon}</span>
      <div class="doc-check-body">
        <div class="doc-check-label">${esc(d.label)}</div>
        <div class="doc-check-status">${statusText}</div>
        ${filesList}
      </div>
      <input type="file" id="fi-${esc(d.type)}" accept=".pdf,.jpg,.jpeg,.png,.webp" multiple style="display:none"
        data-doc-type="${esc(d.type)}" data-status-id="ds-${esc(d.type)}">
      <input type="file" id="${camId}" accept="image/*" capture="environment" style="display:none"
        data-doc-type="${esc(d.type)}" data-status-id="ds-${esc(d.type)}">
      <button class="btn-choose-mini" type="button" data-action="choose-file" data-target="fi-${esc(d.type)}">${btnLabel}</button>
    </div>
    <div class="doc-status" id="ds-${esc(d.type)}" style="font-size:.74rem;padding:0 0 6px 40px"></div>`;
  }).join('');
}

// ── Private Property Tour & Check-In Card (Bilingual EN / ES) ───────────────
function buildPortalTourIcs(tour){
  const pad = (n) => String(n).padStart(2, '0');
  const utc = (d) => d.getUTCFullYear() + pad(d.getUTCMonth()+1) + pad(d.getUTCDate()) + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  const escIcs = (t) => String(t ?? '').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');
  const start = new Date(tour.scheduled_at);
  if(Number.isNaN(start.getTime())) return '';
  const end = new Date(start.getTime() + (Number(tour.duration_minutes)||30)*60000);
  const isEs = String(tour.language||'').toLowerCase().startsWith('es');
  const summary = (isEs ? 'Recorrido Choice Properties — ' : 'Choice Properties Tour — ') + (tour.property_address || '');
  const desc = [
    (isEs ? 'Código: ' : 'Pass Code: ') + (tour.tour_code || ''),
    isEs ? 'Se requiere identificación oficial con fotografía vigente.' : 'Valid Government-issued photo ID is required for all adult attendees.',
    tour.meeting_instructions || '',
  ].filter(Boolean).join('\n');
  return [
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Choice Properties//Tenant Portal//EN','CALSCALE:GREGORIAN','METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:' + escIcs((tour.tour_code || 'tour') + '@choiceproperties.local'),
    'DTSTAMP:' + utc(new Date()),
    'DTSTART:' + utc(start),
    'DTEND:' + utc(end),
    'SUMMARY:' + escIcs(summary),
    'LOCATION:' + escIcs(tour.property_address || ''),
    'DESCRIPTION:' + escIcs(desc),
    'STATUS:CONFIRMED',
    'END:VEVENT','END:VCALENDAR',
  ].join('\r\n') + '\r\n';
}

function downloadTourIcs(idx){
  const tour = _portalTours[Number(idx)];
  if(!tour || !tour.scheduled_at) return;
  const ics = buildPortalTourIcs(tour);
  if(!ics) return;
  const blob = new Blob([ics], { type:'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = String(tour.tour_code || 'choice-properties-tour').replace(/[^A-Za-z0-9_-]/g,'') + '.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderPortalTourCard(app){
  const isEs = String(app?.preferred_language || '').toLowerCase().startsWith('es');
  const activeTours = Array.isArray(_portalTours) ? _portalTours.filter(t => t && t.status !== 'cancelled') : [];
  let tour = activeTours[0] || null;
  let tourIdx = tour ? _portalTours.indexOf(tour) : -1;

  if(!tour && _portalReservation?.viewing_scheduled_at){
    tour = {
      tour_code: 'RESERVATION-TOUR',
      stage: 'approved_holding_verified',
      status: _portalReservation.viewing_status === 'completed' ? 'completed' : 'confirmed',
      language: isEs ? 'es' : 'en',
      property_address: app.property_address || '',
      scheduled_at: _portalReservation.viewing_scheduled_at,
      duration_minutes: 30,
      timezone: 'America/Chicago',
      attendees: [],
    };
    tourIdx = -1;
  }
  if(!tour) return '';

  const isVip = tour.stage === 'approved_holding_verified';
  const statusMap = isEs
    ? { invite_sent:'Invitación Enviada', pending_confirmation:'Esperando Confirmación', confirmed:'Confirmado', rescheduled:'Reprogramado', completed:'Completado', expired:'Expirado' }
    : { invite_sent:'Invitation Sent', pending_confirmation:'Awaiting Confirmation', confirmed:'Confirmed', rescheduled:'Rescheduled', completed:'Completed', expired:'Expired' };
  const statusLabel = statusMap[tour.status] || tour.status;
  const tz = tour.timezone || 'America/Chicago';
  let whenStr = isEs ? 'Por confirmar — revise su enlace de invitación' : 'To be confirmed — check your tour invitation link';
  if(tour.scheduled_at){
    try{
      whenStr = new Intl.DateTimeFormat(isEs ? 'es-US' : 'en-US', {
        weekday:'long', month:'long', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit', timeZone: tz, timeZoneName:'short'
      }).format(new Date(tour.scheduled_at));
    }catch(_){ whenStr = new Date(tour.scheduled_at).toLocaleString(); }
  }

  let gcalHref = '';
  if(tour.scheduled_at && ['confirmed','rescheduled'].includes(tour.status)){
    const start = new Date(tour.scheduled_at);
    const end = new Date(start.getTime() + (Number(tour.duration_minutes)||30)*60000);
    const pad = (n) => String(n).padStart(2,'0');
    const utc = (d) => d.getUTCFullYear()+pad(d.getUTCMonth()+1)+pad(d.getUTCDate())+'T'+pad(d.getUTCHours())+pad(d.getUTCMinutes())+pad(d.getUTCSeconds())+'Z';
    const qp = new URLSearchParams({
      action:'TEMPLATE',
      text:(isEs?'Recorrido Choice Properties — ':'Choice Properties Tour — ')+(tour.property_address||app.property_address||''),
      dates: utc(start)+'/'+utc(end),
      location: tour.property_address||app.property_address||'',
      details: (tour.tour_code||'')+'\n'+(tour.meeting_instructions||''),
    });
    gcalHref = 'https://calendar.google.com/calendar/render?' + qp.toString();
  }

  const attendees = Array.isArray(tour.attendees) ? tour.attendees.filter(a => a && a.name) : [];
  const accent = isVip ? '#065f46' : '#1d4ed8';
  const softBg = isVip ? 'rgba(236,253,245,.88)' : 'rgba(239,246,255,.78)';
  const borderCol = isVip ? '#6ee7b7' : '#bfdbfe';

  return `
    <div class="section" id="portal-tour-card" style="margin-bottom:var(--sp-6)">
      <div class="section-label">${isEs ? 'Recorrido y Registro' : 'Property Tour &amp; Check-In'}</div>
      <div class="card" style="border:1.5px solid ${borderCol};background:${softBg};padding:var(--sp-5)">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:12px">
          <div>
            <span style="display:inline-flex;align-items:center;padding:3px 10px;border-radius:6px;background:${accent};color:#fff;font-size:.66rem;font-weight:750;letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px">
              ${isVip ? (isEs ? '★ Recorrido VIP · Propiedad Reservada' : '★ VIP Reserved-Home Tour') : (isEs ? 'Recorrido de Propiedad' : 'Property Walkthrough')}
            </span>
            <h3 style="margin:0;font-size:1.1rem;font-weight:750;color:#0f172a">${esc(whenStr)}</h3>
            <div style="font-size:.76rem;color:#475569;margin-top:3px;font-family:var(--font-mono)">${esc(tour.tour_code)} · ${esc(statusLabel)}</div>
          </div>
          <span class="badge ${['confirmed','completed'].includes(tour.status)?'b-approved':'b-pending'}">${esc(statusLabel)}</span>
        </div>
        ${tour.meeting_instructions ? `<div style="font-size:.82rem;color:#1e293b;margin-bottom:10px;line-height:1.5"><strong>${isEs ? 'Instrucciones de llegada:' : 'Arrival instructions:'}</strong> ${esc(tour.meeting_instructions)}</div>` : ''}
        ${attendees.length ? `<div style="font-size:.8rem;color:#334155;margin-bottom:10px"><strong>${isEs ? 'Asistentes:' : 'Attendees:'}</strong> ${attendees.map(a => esc(a.name)).join(', ')}</div>` : ''}
        <div style="font-size:.78rem;color:#78350f;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:9px 12px;margin-bottom:12px">
          &#128179; ${isEs ? 'Se requiere una identificación oficial con fotografía vigente para todos los asistentes adultos.' : 'Valid Government-issued photo ID is required for all adult attendees at check-in.'}
        </div>
        ${tour.scheduled_at && ['confirmed','rescheduled'].includes(tour.status) ? `
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${tourIdx >= 0 ? `<button type="button" class="btn btn-sm" style="background:${accent};color:#fff;border:none" data-action="download-tour-ics" data-tour-idx="${tourIdx}">${isEs ? 'Descargar Calendario (.ics)' : 'Add to Calendar (.ics)'}</button>` : ''}
            ${gcalHref ? `<a href="${esc(gcalHref)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm" style="text-decoration:none">${isEs ? 'Google Calendar' : 'Google Calendar'}</a>` : ''}
          </div>` : ''}
      </div>
    </div>`;
}

// ── Approval & Reservation Protocol ─────────────────────────────────────────
function renderReservationAgreement(app){
  if(app.status !== 'approved') return '';
  const firstName = esc(app.first_name || 'Resident');
  const address = esc(app.property_address || 'Selected Property');
  const appId = esc(app.app_id || app.id || '');
  const res = _portalReservation;
  const resStatus = res?.status || '';
  const holdingPaid = Boolean(
    app.holding_fee_paid ||
    ['payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending', 'completed'].includes(resStatus)
  );
  const rawAmt = res?.amount ?? app.holding_fee_amount;
  const holdingAmount = (rawAmt != null && Number(rawAmt) > 0) ? Number(rawAmt) : null;
  const holdingAmountFmt = holdingAmount != null ? fmtMoney(holdingAmount) : 'Pending coordinator confirmation';
  const creditAmt = holdingPaid ? (Number(app.holding_fee_credit_amount || res?.credit_amount || holdingAmount || 0)) : 0;
  const moveInSummary = computePortalMoveInSummary(app, creditAmt);
  const statusBadgeText = holdingPaid
    ? '✓ Payment Verified — Property Exclusively Held'
    : ((app.holding_fee_requested || resStatus === 'offered') ? 'Pending Verified Payment — Property Remains Open' : 'Approved — Awaiting Reservation Terms');
  const statusBadgeCls = holdingPaid ? 'b-approved' : 'b-pending';
  const dueStr = (res?.payment_due_at || app.holding_fee_due_date) ? fmtDate(res?.payment_due_at || app.holding_fee_due_date) : null;

  const tourNoteHtml = (holdingPaid && res?.viewing_scheduled_at) ? `
    <div style="margin-top:12px;padding:10px 14px;border-radius:var(--r-md);background:#eff6ff;border:1px solid #bfdbfe;font-size:.8rem;color:#1e3a8a">
      <strong>Scheduled Property Tour:</strong> ${esc(new Date(res.viewing_scheduled_at).toLocaleString('en-US', { month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit' }))}
      (${esc(res.viewing_status || 'scheduled')}) &middot; Valid Government-issued photo ID is required for all tour attendees.
    </div>` : '';

  const termsRows = [
    res?.payment_instructions ? `<div><strong>Payment Instructions:</strong> ${esc(res.payment_instructions)}</div>` : '',
    res?.refund_policy ? `<div><strong>Refund Policy:</strong> ${esc(res.refund_policy)}</div>` : '',
    res?.cancellation_terms ? `<div><strong>Cancellation Terms:</strong> ${esc(res.cancellation_terms)}</div>` : '',
    res?.expiration_policy ? `<div><strong>Expiration Policy:</strong> ${esc(res.expiration_policy)}</div>` : '',
  ].filter(Boolean);

  return `
    <div class="section" id="approval-reservation-agreement" style="margin-bottom:var(--sp-6)">
      <div class="section-label">Application Approval &amp; Property Reservation</div>
      <div class="card" style="border:1.5px solid ${holdingPaid ? 'var(--acc-success-border)' : '#10b981'};background:linear-gradient(180deg, ${holdingPaid ? 'rgba(240,253,244,.8)' : 'rgba(236,253,245,.85)'} 0%, var(--surface) 100%);padding:var(--sp-6)">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:var(--sp-4);flex-wrap:wrap;margin-bottom:var(--sp-4)">
          <div>
            <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:var(--r-pill);background:#065f46;color:#fff;font-size:.68rem;font-weight:750;letter-spacing:.08em;text-transform:uppercase;margin-bottom:8px">
              &#10003; Application Approved
            </span>
            <h2 style="font-size:1.35rem;font-weight:750;color:var(--text);margin:0;letter-spacing:-.015em">
              Choice Properties Reservation Overview
            </h2>
            <p style="margin:4px 0 0;font-size:.82rem;color:var(--muted)">
              Reference: <strong style="font-family:var(--font-mono);color:var(--text)">${appId}</strong> &middot; Property: <strong style="color:var(--text)">${address}</strong>
            </p>
          </div>
          <div style="text-align:right">
            <span class="badge ${statusBadgeCls}" style="font-size:.74rem;padding:6px 13px">
              ${esc(statusBadgeText)}
            </span>
          </div>
        </div>

        <div style="background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);padding:var(--sp-4) var(--sp-5);margin-bottom:var(--sp-5);font-size:.85rem;line-height:1.65;color:var(--text)">
          <p style="margin:0 0 10px">
            Congratulations, <strong>${firstName}</strong>! Your rental application for <strong>${address}</strong> has been approved by Choice Properties.
          </p>
          <p style="margin:0 0 10px">
            ${holdingPaid
              ? 'Your reservation payment has been verified and recorded by Choice Properties, placing this property on <strong>exclusive hold in your name</strong> while we complete tour coordination and prepare your Residential Lease Agreement.'
              : 'Important: Your property is <strong>not reserved yet</strong> and remains open to other applicants until a Choice Properties leasing coordinator verifies and records your reservation payment.'}
          </p>
          ${termsRows.length ? `<div style="margin-top:10px;padding:10px 12px;border-radius:8px;background:var(--surface-2);border:1px solid var(--hairline);font-size:.8rem;display:flex;flex-direction:column;gap:5px">${termsRows.join('')}</div>` : ''}
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:14px;padding-top:14px;border-top:1px solid var(--hairline)">
            <div style="display:flex;align-items:flex-start;gap:8px">
              <span style="color:#059669;font-weight:700;font-size:1rem">&#10003;</span>
              <span style="font-size:.8rem;line-height:1.5"><strong>100% Move-In Credit:</strong> Verified reservation funds are credited 100% toward your move-in balance without altering your security deposit.</span>
            </div>
            <div style="display:flex;align-items:flex-start;gap:8px">
              <span style="color:#059669;font-weight:700;font-size:1rem">&#10003;</span>
              <span style="font-size:.8rem;line-height:1.5"><strong>Verified Exclusive Hold:</strong> The property is taken off the market exclusively in your name once payment is verified and recorded.</span>
            </div>
            <div style="display:flex;align-items:flex-start;gap:8px">
              <span style="color:#059669;font-weight:700;font-size:1rem">&#10003;</span>
              <span style="font-size:.8rem;line-height:1.5"><strong>Direct Choice Properties Support:</strong> Coordinate reservation steps and tour scheduling directly with our leasing team.</span>
            </div>
          </div>
          ${tourNoteHtml}
        </div>

        ${holdingPaid ? `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:#f0fdf4;border:1px solid #86efac;border-radius:var(--r-md);padding:14px 18px">
            <div>
              <div style="font-size:.82rem;font-weight:700;color:#166534">&#10003; Verified Reservation Payment Recorded</div>
              <div style="font-size:.76rem;color:#15803d;margin-top:2px">
                Collected: ${esc(holdingAmountFmt)} &middot; 100% Move-In Credit: -${esc(fmtMoney(creditAmt))}
                ${moveInSummary.remaining != null ? ` &middot; Remaining Move-In Balance Due: ${esc(fmtMoney(moveInSummary.remaining))}` : ''}
              </div>
            </div>
            <a href="${buildReceiptUrl(app, { type: 'holding_deposit' })}" class="btn-sign" style="padding:9px 16px;font-size:.8rem;background:#15803d;text-decoration:none">
              View Official Receipt
            </a>
          </div>
        ` : `
          <div style="background:#fefce8;border:1px solid #fde047;border-radius:var(--r-md);padding:14px 18px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
              <div>
                <div style="font-size:.82rem;font-weight:700;color:#854d0e">&#9888; Property Remains Open Until Reservation Payment Is Verified</div>
                <div style="font-size:.77rem;color:#713f12;margin-top:2px">
                  Reservation Amount: <strong>${esc(holdingAmountFmt)}</strong>${dueStr ? ` &middot; Due: <strong>${esc(dueStr)}</strong>` : ''}.
                  Once verified and recorded by Choice Properties, 100% is credited toward your move-in balance.
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <a href="sms:+17077063137?body=Hello%20Choice%20Properties%2C%20I%20received%20my%20approval%20for%20${encodeURIComponent(address)}%20(Ref%3A%20${encodeURIComponent(appId)})%20and%20would%20like%20to%20coordinate%20my%20reservation." class="btn-sign" style="padding:9px 16px;font-size:.8rem;background:#15803d;text-decoration:none">
                  Text Us Now
                </a>
                <button type="button" class="btn-download" onclick="window.print()" style="padding:9px 14px;font-size:.8rem">
                  Print Approval Notice
                </button>
              </div>
            </div>
          </div>
        `}
      </div>
    </div>
  `;
}

// ── Portal render ─────────────────────────────────────────────────────────────
function renderPortal(app){
  const name=esc(((app.first_name||'')+' '+(app.last_name||'')).trim())||'Applicant';
  const prop=esc(app.property_address||'Your Property');
  const status=app.status||'pending';
  const payStatus=app.payment_status||'unpaid';
  const leaseStatus=app.lease_status||'none';
  const miStatus=app.move_in_status||null;
  const rollup=calculateHouseholdPaymentRollup(app,_portalApplicants);

  const statusBadge=(s)=>{
    const m={
      pending:'b-pending',
      under_review:'b-review',
      conditionally_approved:'b-waitlisted',
      additional_info_required:'b-info-req',
      approved:'b-approved',
      denied:'b-denied',
      waitlisted:'b-waitlisted',
      withdrawn:'b-withdrawn',
    };
    const l={
      pending:'Application Submitted',
      under_review:'Under Review',
      conditionally_approved:'Conditionally Approved',
      additional_info_required:'Additional Info Required',
      approved:'Approved',
      denied:'Not Approved',
      waitlisted:'Waitlisted',
      withdrawn:'Withdrawn',
    };
    return `<span class="badge ${m[s]||'b-none'}">${l[s]||s}</span>`;
  };
  const paymentBadge=(a)=>{
    const pState = resolvePortalPayState(a);
    const cls = (a.payment_status==='paid'||a.payment_status==='waived'||isPortalPayConfirmed(pState)) ? 'b-approved' : 'b-pending';
    return `<span class="badge ${cls}">${esc(pState)}</span>`;
  };
  const leaseBadge=(s)=>{
    if(!s||s==='none')return `<span class="badge b-none">No Lease</span>`;
    const executed = app.management_cosigned === true;
    const l={
      sent:'Lease Sent',
      signed: executed ? 'Fully Executed' : 'Signed · Awaiting Countersign',
      co_signed: executed ? 'Fully Executed' : 'Signed · Awaiting Countersign',
      awaiting_co_sign:'Awaiting Co-Sign',
      voided:'Voided',
      expired:'Expired',
    };
    return `<span class="badge b-sent">${l[s]||s}</span>`;
  };

  // 6-Stage Lifecycle Pipeline:
  // Submitted -> Payment -> Under Review -> Decision (Approved / Not Approved) -> Lease -> Move-In
  const feePaid = payStatus === 'paid' || payStatus === 'waived' || rollup.allPaid;
  const prefPrimary = formatPortalManualMethod(app.primary_payment_method, app.primary_payment_method_other);
  const decisionDone = ['approved', 'denied'].includes(status);
  const inReviewPhase = !decisionDone && (status === 'under_review' || status === 'additional_info_required' || feePaid);
  const steps=[
    {
      done:true,
      label:'Application Submitted',
      sub:'Received '+fmtDateShort(app.created_at),
    },
    {
      done:feePaid,
      active:!feePaid && status!=='denied' && status!=='withdrawn',
      label:feePaid?(payStatus==='waived'?'Fee Waived':'Payment Confirmed'):'Payment Pending',
      sub:feePaid
        ? (`${fmtMoney(rollup.totalCollected || rollup.totalFee)} confirmed`+(app.payment_transaction_ref?' · Ref '+app.payment_transaction_ref:''))
        : (prefPrimary
            ? (`${fmtMoney(rollup.totalFee)} · Preferred: ${prefPrimary} · Coordinator outreach shortly`)
            : (`${fmtMoney(rollup.totalFee)} · Leasing coordinator outreach shortly`)),
    },
    {
      done:decisionDone,
      active:inReviewPhase && status!=='withdrawn',
      label:status==='additional_info_required' ? 'Additional Information Required'
        : status==='under_review' ? 'Under Review'
        : decisionDone ? 'Underwriting Review Completed'
        : 'Under Review',
      sub:status==='additional_info_required'
        ? (app.additional_info_note || 'Please upload the requested information or documents below.')
        : status==='under_review'
          ? 'Your application and screening details are being evaluated by our underwriting team.'
          : decisionDone ? 'Evaluation complete.' : 'Begins once required screening payments are completed.',
    },
    {
      done:decisionDone,
      active:status==='waitlisted' || status==='conditionally_approved',
      label:status==='approved' ? 'Approved' : status==='conditionally_approved' ? 'Conditionally Approved' : status==='denied' ? 'Not Approved' : status==='waitlisted' ? 'Waitlisted' : 'Application Decision',
      sub:status==='approved'
        ? 'Your application was approved. Proceed to unit reservation and lease signing.'
        : status==='conditionally_approved'
          ? (app.conditional_approval_note || 'Conditionally approved — please fulfill the condition noted below for full approval.')
          : status==='denied'
            ? 'Your application was not approved for this property.'
            : status==='waitlisted'
              ? 'You are on our waitlist. We will contact you if a unit opens.'
              : 'Decisions typically arrive within 24 to 48 hours after screening completes.',
    },
    {
      done:(leaseStatus==='signed'||leaseStatus==='co_signed') && app.management_cosigned===true,
      active:leaseStatus==='sent'||leaseStatus==='awaiting_co_sign'||((leaseStatus==='signed'||leaseStatus==='co_signed')&&app.management_cosigned!==true),
      label:(leaseStatus==='signed'||leaseStatus==='co_signed')
        ? (app.management_cosigned===true ? 'Lease Fully Executed' : 'Signed — Awaiting Countersignature')
        : leaseStatus==='sent' ? 'Lease Ready to Sign'
        : leaseStatus==='awaiting_co_sign' ? 'Awaiting Co-Signature'
        : 'Lease Agreement',
      sub:(leaseStatus==='signed'||leaseStatus==='co_signed')
        ? (app.management_cosigned===true ? 'All parties including Choice Properties have signed.' : 'Household signatures complete — pending Choice Properties countersignature.')
        : leaseStatus==='sent' ? 'Your lease is ready. Please sign as soon as possible.'
        : leaseStatus==='awaiting_co_sign' ? 'Waiting for all required household signers.'
        : 'Will be prepared after approval.',
    },
    {
      done:miStatus==='confirmed'||miStatus==='completed',
      active:miStatus==='scheduled',
      label:miStatus==='confirmed'?'Move-In Confirmed':miStatus==='scheduled'?'Move-In Scheduled':'Move-In',
      sub:app.move_in_date_actual?'Date: '+fmtDate(app.move_in_date_actual):app.lease_start_date?'Lease starts '+fmtDate(app.lease_start_date):'To be scheduled after lease is signed.',
    },
  ];

  const stepsHtml=steps.map((s,i)=>{
    const cls=s.done?'step-done':s.active?'step-active':'step-wait';
    const icon=s.done
      ?'<svg class="ico"><use href="#i-check"/></svg>'
      :s.active
        ?'<svg class="ico"><use href="#i-clock"/></svg>'
        :String(i+1);
    return `<li class="step-item">
      <span class="step-icon ${cls}">${icon}</span>
      <div><div class="step-text">${s.label}</div><div class="step-sub">${s.sub}</div></div>
    </li>`;
  }).join('');

  const nextStep = nextStepFor(app);
  const heroHtml = renderHero(app, nextStep);
  const progressHtml = renderProgress(steps);

  // Conditional Approval amber banner
  const condApproveHtml = status === 'conditionally_approved'
    ? `<div class="info-req-card">
        <div class="info-req-title">&#9888; Conditional Approval — Action Required</div>
        <p style="font-size:.84rem;color:var(--text);margin:0;line-height:1.5">Your application has been conditionally approved subject to the following requirement:</p>
        <div class="info-req-note">${esc(app.conditional_approval_note || 'Please contact Choice Properties or upload supporting verification below.')}</div>
        <a href="#doc-checklist-card" class="btn-sign" style="display:inline-flex;background:#b45309;font-size:.82rem;padding:10px 16px">Upload Supporting Documents &darr;</a>
      </div>`
    : '';
  // Additional Information Required amber banner
  const infoReqHtml = status === 'additional_info_required'
    ? `<div class="info-req-card">
        <div class="info-req-title">&#9888; Additional Information Required</div>
        <p style="font-size:.84rem;color:var(--text);margin:0;line-height:1.5">Our underwriting team needs the following details or documents to complete your review:</p>
        <div class="info-req-note">${esc(app.additional_info_note || 'Please upload updated proof of income, ID, or supporting documents in the Documents section below.')}</div>
        <a href="#doc-checklist-card" class="btn-sign" style="display:inline-flex;background:#b45309;font-size:.82rem;padding:10px 16px">Upload Requested Documents &darr;</a>
      </div>`
    : '';

  // Lease actions
  let leaseHtml='';
  if(leaseStatus==='sent'&&app.tenant_sign_token){
    leaseHtml=`<div class="lease-section"><a href="/lease-sign.html?token=${esc(app.tenant_sign_token)}" class="btn-sign">&#9998; Sign Your Lease</a></div>`;
  } else if(leaseStatus==='signed'||leaseStatus==='co_signed'){
    leaseHtml=`<div class="lease-section"><button class="btn-download" type="button" data-action="download-lease">&#8595; Download Lease</button></div>`;
  }

  // Phase 8 closeout — Move-in / move-out inspection wizard CTA.
  if((leaseStatus==='signed'||leaseStatus==='co_signed') && app.id){
    leaseHtml += `<div class="lease-section" style="margin-top:var(--sp-3)">`
      + `<a href="/tenant/inspection.html?app=${esc(app.id)}&amp;app_id=${esc(app.app_id||'')}&amp;type=move_in" class="btn-sign" style="background:linear-gradient(135deg,#0891b2,#06b6d4);box-shadow:0 4px 14px rgba(8,145,178,.25)">`
      +   `&#128247; Complete Move-In Inspection`
      + `</a>`
      + `<div style="font-size:.76rem;color:var(--muted);margin-top:8px;text-align:center;line-height:1.5">`
      +   `Document the property's condition with photos before move-in. Required to protect your security deposit in many states.`
      + `</div>`
      + `</div>`;
  }

  // Not Approved card (DB value: 'denied')
  let deniedHtml='';
  if(status==='denied'){
    deniedHtml=`<div class="denied-card">
      <div class="denied-title">Not Approved</div>
      <p style="color:#7f1d1d;font-size:.85rem;line-height:1.65;margin-bottom:10px">We were unable to approve your application for this property at this time based on our standard screening criteria.</p>
      <p style="color:var(--muted);font-size:.82rem;line-height:1.65">You are welcome to apply for other available properties. Browse our listings or <a href="/chat.html" style="color:#1d4ed8;font-weight:600">reach out to us</a> to discuss your options.</p>
      <a href="/listings.html" style="display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:8px 16px;background:#dbeafe;border:1px solid #bfdbfe;color:#1d4ed8;border-radius:8px;font-size:.8rem;font-weight:600;text-decoration:none">Browse Available Listings &rarr;</a>
    </div>`;
  }

  // Waitlisted card
  let waitlistHtml='';
  if(status==='waitlisted'){
    waitlistHtml=`<div class="waitlist-card">
      <div class="waitlist-title">You're on the Waitlist</div>
      <p style="color:#581c87;font-size:.85rem;line-height:1.65">You have been added to the waitlist for this property. We will contact you as soon as it becomes available or a comparable unit opens up.</p>
      <p style="color:var(--muted);font-size:.82rem;margin-top:8px">In the meantime, feel free to browse our other available listings. Questions? <a href="/chat.html" style="color:#1d4ed8;font-weight:600">Reach out to us</a>.</p>
      <a href="/listings.html" style="display:inline-flex;align-items:center;gap:6px;margin-top:12px;padding:8px 16px;background:#f3e8ff;border:1px solid #d8b4fe;color:#6b21a8;border-radius:8px;font-size:.8rem;font-weight:600;text-decoration:none">Browse Available Listings &rarr;</a>
    </div>`;
  }

  // Move-in card
  let moveInHtml='';
  if(miStatus==='confirmed'||miStatus==='scheduled'){
    moveInHtml=`<div class="section"><div class="section-label">Move-In Details</div>
      <div class="movein-card">
        <div class="movein-title">${miStatus==='confirmed'?'&#10003; Move-In Confirmed':'&#128197; Move-In Scheduled'}</div>
        <div class="meta-grid">
          <div class="meta-item"><span class="meta-label">Move-In Date</span><span class="meta-val">${fmtDate(app.move_in_date_actual||app.lease_start_date)}</span></div>
          <div class="meta-item"><span class="meta-label">Property</span><span class="meta-val">${esc(app.property_address||'—')}</span></div>
          ${app.monthly_rent?`<div class="meta-item"><span class="meta-label">Monthly Rent</span><span class="meta-val">${fmtMoney(app.monthly_rent)}</span></div>`:''}
          ${app.move_in_notes?`<div class="meta-item" style="grid-column:1/-1"><span class="meta-label">Notes from Team</span><span class="meta-val" style="font-weight:400;color:var(--muted)">${esc(app.move_in_notes)}</span></div>`:''}
        </div>
      </div></div>`;
  }

  const withdrawHtml=(['pending','under_review','additional_info_required'].includes(status)&&leaseStatus==='none')
    ?`<button class="btn-withdraw" type="button" data-action="withdraw">&#215; Withdraw Application</button>`:'';

  const reservationAgreementHtml = renderReservationAgreement(app);
  const tourCardHtml = renderPortalTourCard(app);

  return `
    <div id="prop-hero-slot"><div class="prop-hero"><div class="prop-hero-skel"></div></div></div>
    ${heroHtml}
    ${condApproveHtml}
    ${infoReqHtml}
    ${tourCardHtml}
    ${reservationAgreementHtml}
    <div class="section">
      <div class="section-label">Your Application</div>
      <div class="card">
        <div class="status-header">
          <div>
            <div class="status-name">${name}</div>
            <div class="status-prop"><svg class="ico" style="color:var(--muted)"><use href="#i-pin"/></svg>${prop}</div>
          </div>
          <div class="badges-group">${statusBadge(status)}${paymentBadge(app)}${leaseBadge(leaseStatus)}</div>
        </div>
        ${progressHtml}
        <div class="meta-grid">
          <div class="meta-item"><span class="meta-label">App ID</span><span class="meta-val" style="font-family:monospace;font-size:.78rem">${esc(app.app_id||app.id)}</span></div>
          <div class="meta-item"><span class="meta-label">Submitted</span><span class="meta-val">${fmtDateShort(app.created_at)}</span></div>
          ${app.monthly_rent?`<div class="meta-item"><span class="meta-label">Monthly Rent</span><span class="meta-val">${fmtMoney(app.monthly_rent)}</span></div>`:''}
        </div>
        <hr class="divider">
        <div class="pipeline-label">Application Status</div>
        <ul class="step-list">${stepsHtml}</ul>
        ${leaseHtml}
        ${deniedHtml}
        ${waitlistHtml}
        ${withdrawHtml}
      </div>
    </div>
    ${moveInHtml}
    ${renderPaymentStatus(app)}
    ${renderOfficialDocumentsVault(app)}
    <div id="maintenance-schedule-slot"></div>
    ${renderHouseholdSection(app, _portalApplicants)}
    ${renderCreditsSection(_portalCredits)}
    ${renderSubmittedDocs(app)}
    ${renderDocUpload(app)}
    ${renderActivityFeed(app)}
    <div class="trust-strip" aria-label="Privacy and security">
      <span><svg class="ico"><use href="#i-shield"/></svg>Documents encrypted in transit &amp; at rest</span>
      <span><svg class="ico"><use href="#i-check"/></svg>Identity verified securely</span>
      <span><svg class="ico"><use href="#i-spark"/></svg>Live updates from your team</span>
    </div>
    <div class="portal-footer">
      Questions? <a href="sms:+17077063137">Text Us Now</a> &middot; <a href="/chat.html">Contact Us</a>
    </div>`;
}

async function downloadLease(){
  try{
    const {data:sd}=await getSB().auth.getSession();
    const token=sd?.session?.access_token;
    if(!token){showToast('Please sign in again.','danger');return;}
    const res=await fetch(CONFIG.SUPABASE_URL+'/functions/v1/download-lease',{
      method:'POST',
      headers:{'Content-Type':'application/json','apikey':CONFIG.SUPABASE_ANON_KEY,'Authorization':'Bearer '+token},
      body:JSON.stringify({app_id:window._portalAppId}),
    });
    const d=await res.json();
    const signedUrl=d.signed_url||d.signedUrl;
    if(signedUrl) openExternalUrl(signedUrl);
    else showToast(d.error||'Could not get download link.','danger');
  }catch(e){showToast(e.message||'Download failed.','danger');}
}

async function downloadIssuedDocument(documentId){
  if(!documentId) return;
  try{
    const sb = getSB();
    const { data: sd } = await sb.auth.getSession();
    const token = sd?.session?.access_token || '';
    const headers = { 'Content-Type':'application/json', 'apikey':CONFIG.SUPABASE_ANON_KEY };
    if(token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/generate-document', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'download',
        document_id: documentId,
        ...(_portalDocToken ? { portal_doc_token: _portalDocToken } : {}),
      }),
    });
    const d = await res.json().catch(()=>({}));
    if(res.ok && d.signed_url) openExternalUrl(d.signed_url);
    else showToast(d.error || 'Could not open official document PDF.', 'danger');
  }catch(e){ showToast(e.message || 'Download failed.', 'danger'); }
}

function askWithdrawConfirmation(){
  const overlay=document.getElementById('portal-modal');
  const cancelBtn=document.getElementById('portal-modal-cancel');
  const confirmBtn=document.getElementById('portal-modal-confirm');
  const reasonEl=document.getElementById('portal-modal-reason');
  if(!overlay||!cancelBtn||!confirmBtn) return Promise.resolve({confirmed:false,reason:''});
  if(reasonEl) reasonEl.value='';
  overlay.classList.add('open');
  return new Promise(resolve=>{
    const cleanup=(confirmed)=>{
      overlay.classList.remove('open');
      cancelBtn.removeEventListener('click',onCancel);
      confirmBtn.removeEventListener('click',onConfirm);
      overlay.removeEventListener('click',onBackdrop);
      resolve({confirmed,reason:(reasonEl?.value||'').trim()});
    };
    const onCancel=()=>cleanup(false);
    const onConfirm=()=>cleanup(true);
    const onBackdrop=(e)=>{if(e.target===overlay)cleanup(false);};
    cancelBtn.addEventListener('click',onCancel);
    confirmBtn.addEventListener('click',onConfirm);
    overlay.addEventListener('click',onBackdrop);
  });
}

async function withdrawApplication(){
  const {confirmed,reason}=await askWithdrawConfirmation();
  if(!confirmed) return;
  const sb=getSB();
  const {data:{session}}=await sb.auth.getSession();
  if(!session){
    showToast('Please sign in to withdraw this application.','warn');
    return;
  }
  const {data:wdRes,error}=await sb.rpc('withdraw_my_application',{
    p_app_id:window._portalAppId,
    p_reason:reason||null,
  });
  if(error||!wdRes?.success){
    const msg=wdRes?.error||error?.message||'Could not process withdrawal automatically.';
    showToast(msg,'danger');
    const ct=document.getElementById('portal-content');
    if(ct&&error){
      ct.insertAdjacentHTML('afterbegin',`<div class="error-card" style="margin-bottom:16px">${esc(msg)}<br><br>
        Need help? <a href="sms:+17077063137" style="color:#1d4ed8;font-weight:700">Text Us Now</a> &middot;
        Reference: <span style="font-family:monospace">${esc(window._portalAppId||'')}</span></div>`);
    }
    return;
  }
  try{
    if(session?.access_token){
      fetch(CONFIG.SUPABASE_URL+'/functions/v1/send-email',{
        method:'POST',
        headers:{'Content-Type':'application/json','apikey':CONFIG.SUPABASE_ANON_KEY,'Authorization':'Bearer '+session.access_token},
        body:JSON.stringify({type:'custom',subject:'Application Withdrawn — '+window._portalAppId,html:`<p>Application <strong>${esc(window._portalAppId)}</strong> has been withdrawn by the tenant (${esc(session.user?.email||'')}).</p>${reason?`<p>Reason: ${esc(reason)}</p>`:''}`}),
      }).catch(()=>{});
    }
  }catch(_){}
  document.getElementById('portal-content').innerHTML=`<div class="card" style="text-align:center;padding:36px">
    <div style="font-size:2.2rem;margin-bottom:14px;color:#15803d">&#10003;</div>
    <h3 style="color:var(--text);margin-bottom:8px">Application Withdrawn</h3>
    <p style="color:var(--muted);font-size:.88rem;line-height:1.65">Your application has been withdrawn. If you'd like to reapply in the future, please <a href="/chat.html" style="color:#1d4ed8">reach out to us</a>.</p>
  </div>`;
}

// ── Auto-claim applications linked by email ──────────────────────────────────
async function autoClaimApplications(sb, userEmail){
  try{
    const {data:lookupResult,error}=await sb.rpc('get_apps_by_email',{p_email:userEmail});
    if(error||!lookupResult)return;
    const apps=typeof lookupResult==='string'?JSON.parse(lookupResult):lookupResult;
    if(!Array.isArray(apps)||!apps.length)return;
    for(const a of apps){
      if(a.app_id){
        await sb.rpc('claim_application',{p_app_id:a.app_id,p_email:userEmail}).catch(()=>{});
      }
    }
  }catch(_){}
}

function normalizePortalAppId(raw){
  const trimmed=String(raw||'').trim();
  if(!trimmed)return '';
  return /^cp-/i.test(trimmed)?trimmed.toUpperCase():trimmed;
}

function clearPendingLocalApp(appId){
  try{
    const raw=localStorage.getItem('cpLastSubmittedApplication');
    if(!raw)return;
    const parsed=JSON.parse(raw);
    if(parsed&&(!appId||normalizePortalAppId(parsed.app_id)===normalizePortalAppId(appId))){
      localStorage.removeItem('cpLastSubmittedApplication');
    }
  }catch(_){}
}

function getRequestedAppId(){
  const params=new URLSearchParams(window.location.search);
  const direct=(params.get('app_id')||params.get('app')||params.get('id')||'').trim();
  if(direct){
    const normalized=normalizePortalAppId(direct);
    if(normalized)sessionStorage.setItem('pendingPortalAppId',normalized);
    return normalized;
  }
  if(params.get('signed_out')==='1') return '';
  let localAppId='';
  try{
    const rawLocal=localStorage.getItem('cpLastSubmittedApplication');
    if(rawLocal){
      const parsed=JSON.parse(rawLocal);
      if(parsed?.app_id) localAppId=String(parsed.app_id).trim();
    }
  }catch(_){}
  const raw=(sessionStorage.getItem('pendingPortalAppId')||sessionStorage.getItem('lastSuccessAppId')||localAppId||'').trim();
  const appId=normalizePortalAppId(raw);
  if(appId)sessionStorage.setItem('pendingPortalAppId',appId);
  return appId;
}

async function loadGuestApplication(appId){
  const loading=document.getElementById('portal-loading');
  const content=document.getElementById('portal-content');
  const errorEl=document.getElementById('portal-error');

  try{
    const res=await fetch(CONFIG.SUPABASE_URL+'/functions/v1/get-tenant-portal-app',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'apikey':CONFIG.SUPABASE_ANON_KEY,
      },
      body:JSON.stringify({app_id:appId}),
    });
    if(!res.ok) return false;
    const d=await res.json().catch(()=>({}));
    if(!d||!d.success||!d.app) return false;

    const fullApp=d.app;
    const canonicalAppId=fullApp.app_id||appId;
    window._portalAppId=canonicalAppId;
    sessionStorage.setItem('pendingPortalAppId',canonicalAppId);
    if(fullApp.payment_status==='paid'||fullApp.payment_status==='waived'||Number(fullApp.application_fee||0)===0){
      clearPendingLocalApp(canonicalAppId);
    }
    window._activeGuestApp=fullApp;
    _portalApplicants=Array.isArray(d.applicants)?d.applicants:[];
    _portalCredits=Array.isArray(d.credits)?d.credits:[];
    _portalDocs=Array.isArray(d.docs)?d.docs:[];
    _portalReceipts=Array.isArray(d.receipts)?d.receipts:[];
    _portalIssuedDocs=Array.isArray(d.issued_documents)?d.issued_documents:[];
    _portalLedgerSummary=d.ledger_summary||null;
    _portalDocToken=d.portal_doc_token||'';
    _portalUploadToken=d.portal_upload_token||'';
    _portalReservation=d.reservation||null;
    _portalTours=Array.isArray(d.tours)?d.tours:[];

    if(loading)loading.style.display='none';
    if(content){
      content.style.display='block';
      content.innerHTML=renderPortal(fullApp);
      startCountdownTickers(content);
      populateDocChecklist(canonicalAppId, _portalDocs);
      loadSubmittedDocs(canonicalAppId);
      setupDropzone();
      hydratePortalHouseholdShareHub(fullApp);

      if(d.property){
        const prop=Object.assign({},d.property,{_photo:d.property.property_photos?.[0]?.url||null});
        const slot=document.getElementById('prop-hero-slot');
        if(slot)slot.innerHTML=renderPropertyHero(fullApp,prop);
        hydrateMaintenanceSlot(d.maintenance_schedule || null, prop);
      } else if(d.maintenance_schedule){
        hydrateMaintenanceSlot(d.maintenance_schedule, null);
      }
    }
    return true;
  }catch(e){
    console.warn('Guest portal load exception:',e);
    return false;
  }
}

function renderInstantAccessLookup(prefillValue, noticeMsg){
  const loading=document.getElementById('portal-loading');
  const content=document.getElementById('portal-content');
  if(loading) loading.style.display='none';
  if(!content) return;
  content.style.display='block';
  content.innerHTML=`<div class="no-app" style="max-width:480px;margin:28px auto">
    <div style="font-size:2.2rem;margin-bottom:12px">&#128273;</div>
    <h3 style="margin-bottom:8px">Open Your Tenant Portal</h3>
    <p style="color:var(--muted);font-size:.86rem;line-height:1.6;margin-bottom:16px">
      ${esc(noticeMsg || 'Enter your Application Reference ID (e.g. CP-...) or your application email address to open your application dashboard immediately.')}
    </p>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
      <input type="text" id="instant-portal-query" value="${esc(prefillValue||'')}" placeholder="Application ID (CP-...) or Email" autocomplete="email"
        style="flex:1;min-width:190px;padding:11px 12px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text);font-size:.88rem;font-family:inherit;-webkit-appearance:none">
      <button type="button" id="instant-portal-btn" data-action="instant-portal-lookup"
        style="padding:11px 18px;border-radius:8px;background:#1d4ed8;border:none;color:#fff;font-size:.86rem;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap;min-height:44px">Open Portal</button>
    </div>
    <div id="instant-portal-msg" style="margin-top:8px;font-size:.8rem;color:#b91c1c;display:none;text-align:left"></div>
    <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border);display:flex;flex-wrap:wrap;gap:12px;justify-content:center;align-items:center">
      <a href="/listings.html" style="display:inline-flex;align-items:center;gap:6px;padding:9px 16px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;border-radius:8px;font-size:.82rem;font-weight:600;text-decoration:none">Browse Homes &rarr;</a>
      <a href="/apply/start.html" style="display:inline-flex;align-items:center;gap:6px;padding:9px 16px;background:var(--surface-2);border:1px solid var(--border);color:var(--text);border-radius:8px;font-size:.82rem;font-weight:600;text-decoration:none">Start Application</a>
      <a href="sms:+17077063137" style="font-size:.8rem;color:var(--muted);text-decoration:none"><strong style="color:var(--text)">Text Us Now</strong></a>
    </div>
  </div>`;
  const input = document.getElementById('instant-portal-query');
  if(input){
    input.addEventListener('keydown', (e)=>{ if(e.key==='Enter') instantPortalLookup(); });
  }
}

async function instantPortalLookup(){
  const input = document.getElementById('instant-portal-query');
  const msg = document.getElementById('instant-portal-msg');
  const btn = document.getElementById('instant-portal-btn');
  if(!input || !msg) return;
  const raw = (input.value || '').trim();
  if(!raw){
    msg.textContent = 'Please enter your Application Reference ID or email address.';
    msg.style.display = 'block';
    return;
  }
  if(btn){ btn.disabled = true; btn.textContent = 'Opening…'; }
  msg.style.display = 'none';
  try{
    const sb = getSB();
    const isEmail = raw.includes('@');
    try{ await sb.auth.signOut(); }catch(_){}
    const res = await autoSignInWithEndpoint(sb, isEmail ? { email: raw.toLowerCase() } : { appId: normalizePortalAppId(raw) });
    if(res.ok && res.appId){
      location.href = '/tenant/portal.html?app_id=' + encodeURIComponent(res.appId);
      return;
    }
    if(!isEmail){
      const guestOk = await loadGuestApplication(normalizePortalAppId(raw));
      if(guestOk) return;
    }
    msg.textContent = res.error || 'No matching application was found. Please check your Reference ID or email address and try again.';
    msg.style.display = 'block';
  }catch(e){
    msg.textContent = e?.message || 'Unable to open portal right now. Please try again.';
    msg.style.display = 'block';
  }finally{
    if(btn){ btn.disabled = false; btn.textContent = 'Open Portal'; }
  }
}

async function signOutAndRetry(){
  const requestedAppId=getRequestedAppId();
  try{await getSB().auth.signOut();}catch(_){}
  sessionStorage.removeItem('pendingPortalAppId');
  renderInstantAccessLookup(requestedAppId, 'Enter your Application Reference ID or email to open your application immediately.');
}

async function redirectWrongAccount(requestedAppId){
  const sb=getSB();
  try{await sb.auth.signOut();}catch(_){}
  if(requestedAppId){
    const params=new URLSearchParams(window.location.search);
    const res=await autoSignInWithEndpoint(sb,{appId:requestedAppId,applicantId:params.get('applicant_id')||''});
    if(res.ok&&res.session){
      const nextUrl='/tenant/portal.html?app_id='+encodeURIComponent(res.appId||requestedAppId);
      location.replace(nextUrl);
      return;
    }
    const guestOk=await loadGuestApplication(requestedAppId);
    if(guestOk)return;
  }
  sessionStorage.removeItem('pendingPortalAppId');
  renderInstantAccessLookup(requestedAppId, 'Enter your Application Reference ID or email to open your application.');
}

function renderWrongAccount(userEmail, requestedAppId, message){
  return `<div class="no-app">
    <h3>Switch Application Profile</h3>
    <p style="color:var(--muted);font-size:.88rem;line-height:1.65">
      This application link belongs to another household profile.<br><br>
      You are currently viewing as <strong style="color:var(--text)">${esc(userEmail)}</strong>.
    </p>
    <button class="btn-withdraw" type="button" data-action="signout-retry" style="margin-top:18px">&#8592; Open with Application ID or Email</button>
    ${requestedAppId?`<p style="margin-top:12px;font-size:.78rem;color:var(--muted)">Application: <span style="font-family:monospace">${esc(requestedAppId)}</span></p>`:''}
    <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border)">
      <p style="font-size:.78rem;color:var(--muted);margin-bottom:6px"><strong style="color:var(--text)">Need to browse homes?</strong> <a href="/listings.html" style="color:#1d4ed8;font-weight:600">Browse Available Listings &rarr;</a></p>
      <p style="font-size:.78rem;color:var(--muted)">Need help? <a href="sms:+17077063137" style="color:#1d4ed8">Text Us Now</a></p>
    </div>
  </div>`;
}

// ── Magic link session resolver ───────────────────────────────────────────────
// Magic links land here in THREE possible forms; the client must handle all
// three explicitly because supabase-js with flowType:'pkce' will ONLY
// auto-process `?code=` and ignores hash-fragment tokens.
//
//   1. Hash tokens   #access_token=...&refresh_token=...
//   2. token_hash    ?token_hash=...&type=magiclink
//   3. PKCE code     ?code=...
async function waitForMagicLinkSession(sb){
  const hashStr = (window.location.hash || '').replace(/^#/, '');
  const hashParams = new URLSearchParams(hashStr);
  const qsParams   = new URLSearchParams(window.location.search || '');

  const accessToken  = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  const tokenHash    = qsParams.get('token_hash');
  const tokenType    = qsParams.get('type');
  const codeParam    = qsParams.get('code');
  const errParam     = hashParams.get('error') || qsParams.get('error');

  if(errParam){
    const desc = hashParams.get('error_description') || qsParams.get('error_description') || errParam;
    console.warn('Magic link error:', desc);
    return {error: decodeURIComponent(desc.replace(/\+/g,' '))};
  }

  if(accessToken && refreshToken){
    try{
      const {data, error} = await sb.auth.setSession({access_token: accessToken, refresh_token: refreshToken});
      if(!error && data && data.session) return data.session;
      if(error) console.warn('setSession from hash failed:', error.message);
    }catch(e){ console.warn('setSession threw:', e); }
  }

  if(tokenHash && tokenType){
    try{
      const {data, error} = await sb.auth.verifyOtp({token_hash: tokenHash, type: tokenType});
      if(!error && data && data.session) return data.session;
      if(error) console.warn('verifyOtp failed:', error.message);
    }catch(e){ console.warn('verifyOtp threw:', e); }
  }

  if(codeParam){
    try{
      const {data:{session:existing}} = await sb.auth.getSession();
      if(existing) return existing;
    }catch(_){}

    return new Promise(resolve => {
      let sub=null;
      const t=setTimeout(()=>{ try{sub&&sub.unsubscribe();}catch(_){} resolve(null); }, 15000);
      const {data} = sb.auth.onAuthStateChange((event, session) => {
        if((event==='SIGNED_IN'||event==='TOKEN_REFRESHED'||event==='INITIAL_SESSION') && session){
          clearTimeout(t);
          try{ data.subscription.unsubscribe(); }catch(_){}
          resolve(session);
        }
      });
      sub = data.subscription;
    });
  }

  return null;
}

// ── CSP-safe image error fallback for prop-hero photo ────────────────────────
// Replaces the inline onerror="..." attribute (blocked by nonce CSP) with a
// delegated capture listener. When the hero property photo fails to load,
// swap it for the placeholder div.
document.addEventListener('error', function(e) {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.heroFallback) return;
  const placeholder = document.createElement('div');
  placeholder.className = 'prop-hero-img is-placeholder';
  placeholder.textContent = 'Your future home';
  if (img.parentNode) img.parentNode.replaceChild(placeholder, img);
}, true);

// ── CSP-safe delegated event handlers ────────────────────────────────────────
document.addEventListener('click', function(e){
  const btn = e.target.closest('[data-action]');
  if(!btn) return;
  const action = btn.dataset.action;
  switch(action){
    case 'sign-out':            return signOut();
    case 'signout-retry':       return signOutAndRetry();
    case 'instant-portal-lookup': return instantPortalLookup();
    case 'withdraw':            return withdrawApplication();
    case 'download-lease':      return downloadLease();
    case 'dl-issued-doc':       return downloadIssuedDocument(btn.dataset.docId);
    case 'copy-verify-url': {
      const u = btn.dataset.url;
      if(u && navigator.clipboard){ navigator.clipboard.writeText(u).then(()=>showToast('Verification link copied!','success')).catch(()=>showToast('Could not copy automatically.','warn')); }
      return;
    }
    case 'copy-portal-pay-msg': {
      const m = window._lastPortalPayMsg || '';
      if(!m) return;
      const done = () => {
        btn.classList.add('copied');
        btn.textContent = 'Message Copied!';
        if(typeof showToast === 'function') showToast('Payment message copied!','success');
        setTimeout(()=>{ btn.classList.remove('copied'); btn.textContent = 'Copy Message'; }, 2200);
      };
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(m).then(done).catch(()=>{
          const ta=document.createElement('textarea');ta.value=m;ta.style.position='fixed';ta.style.opacity='0';
          document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(_){}document.body.removeChild(ta);done();
        });
      } else {
        const ta=document.createElement('textarea');ta.value=m;ta.style.position='fixed';ta.style.opacity='0';
        document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(_){}document.body.removeChild(ta);done();
      }
      return;
    }
    case 'download-tour-ics':   return downloadTourIcs(btn.dataset.tourIdx);
    case 'dl-submitted-doc':    return downloadSubmittedDoc(btn.dataset.path, btn.dataset.bucket);
    case 'lookup-app-id':       return lookupByAppId();
    case 'switch-app':          return window._switchApp && window._switchApp(btn.dataset.appId);
    case 'choose-file': {
      const target = document.getElementById(btn.dataset.target);
      if(target) target.click();
      return;
    }
  }
  // Whole-card tap on a doc checklist row (mobile grid).
  const docCard = e.target.closest('.doc-check');
  if(docCard && !e.target.closest('button,a,input')){
    const fi = docCard.querySelector('input[type=file][data-doc-type]');
    if(fi) fi.click();
  }
});
document.addEventListener('change', function(e){
  const input = e.target.closest('input[type=file][data-doc-type]');
  if(!input || !input.files || !input.files[0]) return;
  uploadDoc(input.dataset.docType, input.dataset.appId, input.id, input.dataset.statusId);
});

document.addEventListener('DOMContentLoaded',async()=>{
  initTheme();
  const ready=await waitForSB(8000);
  if(!ready){
    document.getElementById('portal-loading').innerHTML='<div class="error-card">Page failed to load. Please refresh.</div>';
    return;
  }

  const sb=getSB();
  const urlParams=new URLSearchParams(window.location.search);
  let requestedAppId=getRequestedAppId();
  const requestedApplicantId=(urlParams.get('applicant_id')||'').trim();
  const requestedEmail=(urlParams.get('email')||'').trim().toLowerCase();
  const requestedReceiptId=(urlParams.get('receipt_id')||'').trim();

  const magicResult = await waitForMagicLinkSession(sb);

  // Capture ?next= from the ORIGINAL URL before the auth-token cleanup below
  // strips all params.
  const nextRawBeforeClean = urlParams.get('next') || '';

  const hadAuthInUrl = !!(window.location.hash || /[\?&](code|token_hash|error)=/.test(window.location.search));
  if(hadAuthInUrl){
    const cleanUrl = window.location.pathname + (requestedAppId ? '?app_id='+encodeURIComponent(requestedAppId) : '');
    history.replaceState(null, '', cleanUrl);
  }

  let magicSession = (magicResult && !magicResult.error) ? magicResult : null;
  if(magicResult && magicResult.error){
    if(requestedAppId || requestedEmail || requestedReceiptId){
      const recovered = await autoSignInWithEndpoint(sb, {
        appId: requestedAppId,
        applicantId: requestedApplicantId,
        receiptId: requestedReceiptId,
        email: requestedEmail,
      });
      if(recovered.ok && recovered.session) magicSession = recovered.session;
    }
  }

  const {data:{session}} = await sb.auth.getSession();
  let activeSession = magicSession || session;

  if(!activeSession){
    const autoRes = await autoSignInWithEndpoint(sb, {
      appId: requestedAppId,
      applicantId: requestedApplicantId,
      receiptId: requestedReceiptId,
      email: requestedEmail,
    });
    if(autoRes.ok && autoRes.session){
      activeSession = autoRes.session;
      if(autoRes.appId && !requestedAppId){
        requestedAppId = autoRes.appId;
      }
    }
  }

  if(!activeSession){
    if(requestedAppId){
      const loaded = await loadGuestApplication(requestedAppId);
      if(loaded) return;
    }
    renderInstantAccessLookup(requestedAppId || requestedEmail || '');
    return;
  }

  let userEmail=(activeSession.user.email||'').toLowerCase();
  _portalUserEmail = userEmail;
  const emailEl=document.getElementById('user-email');
  if(emailEl)emailEl.textContent=userEmail;
  const sbNameEl=document.getElementById('admin-name');
  if(sbNameEl && userEmail) sbNameEl.textContent=userEmail;

  // Deep-link redirect inside /tenant/* if ?next= was passed cleanly.
  const nextRaw = nextRawBeforeClean || new URLSearchParams(window.location.search).get('next') || '';
  const nextOk = typeof nextRaw === 'string'
    && nextRaw.startsWith('/')
    && !nextRaw.startsWith('//')
    && !nextRaw.includes('\\')
    && /^\/tenant\//.test(nextRaw);
  if (nextOk) {
    location.replace(nextRaw);
    return;
  }

  const loading=document.getElementById('portal-loading');
  const content=document.getElementById('portal-content');
  const errorEl=document.getElementById('portal-error');

  if(requestedAppId){
    const {data:claimResult,error:claimErr}=await sb.rpc('claim_application',{p_app_id:requestedAppId,p_email:userEmail});
    if(claimErr||claimResult?.success===false){
      // Seamlessly switch to the application's authoritative owner session via auto-login
      try{ await sb.auth.signOut(); }catch(_){}
      const switched = await autoSignInWithEndpoint(sb, {
        appId: requestedAppId,
        applicantId: requestedApplicantId,
        receiptId: requestedReceiptId,
        email: requestedEmail,
      });
      if(switched.ok && switched.session){
        userEmail = (switched.session.user.email || '').toLowerCase();
        _portalUserEmail = userEmail;
        if(emailEl) emailEl.textContent = userEmail;
        const {data:c2,error:e2}=await sb.rpc('claim_application',{p_app_id:requestedAppId,p_email:userEmail});
        if(e2||c2?.success===false){
          const guestOk=await loadGuestApplication(requestedAppId);
          if(guestOk) return;
          renderInstantAccessLookup(requestedAppId);
          return;
        }
      } else {
        const guestOk=await loadGuestApplication(requestedAppId);
        if(guestOk) return;
        renderInstantAccessLookup(requestedAppId);
        return;
      }
    }
  }

  const {data:rpcResult,error:rpcErr}=await sb.rpc('get_my_applications');
  let myApps=[];
  if(!rpcErr&&rpcResult?.success&&Array.isArray(rpcResult.applications)){
    myApps=rpcResult.applications;
  }

  if(!myApps.length){
    await autoClaimApplications(sb,userEmail);
    const {data:r2}=await sb.rpc('get_my_applications');
    if(r2?.success&&Array.isArray(r2.applications)) myApps=r2.applications;
  }

  loading.style.display='none';
  content.style.display='block';

  if(!myApps.length){
    content.innerHTML=`<div class="no-app">
      <div style="font-size:2.4rem;margin-bottom:14px">&#128269;</div>
      <h3 style="margin-bottom:10px">No application found</h3>
      <p style="color:var(--muted);font-size:.87rem;line-height:1.7;margin-bottom:6px">
        We searched for an application linked to<br>
        <strong style="color:var(--text);font-size:.92rem">${esc(userEmail)}</strong>
      </p>
      <p style="color:var(--muted);font-size:.82rem;line-height:1.65;margin-bottom:18px">
        Make sure you are signed in with the exact email address you used on your rental application — even a slight difference (like a period or extra letter) will prevent a match.
      </p>

      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:16px 18px;margin-bottom:18px;text-align:left">
        <div style="font-size:.7rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.08em;margin-bottom:10px">Open by Application ID or Email</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input type="text" id="manual-app-id" placeholder="e.g. CP-20260420-ABC123 or email" autocomplete="off"
            style="flex:1;min-width:160px;padding:9px 12px;border:1.5px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text);font-size:.85rem;font-family:inherit;-webkit-appearance:none">
          <button type="button" data-action="lookup-app-id" style="padding:9px 16px;border-radius:8px;background:#1d4ed8;border:none;color:#fff;font-size:.83rem;font-weight:700;cursor:pointer;font-family:inherit;touch-action:manipulation;white-space:nowrap">Open Portal</button>
        </div>
        <div id="appid-msg" style="margin-top:8px;font-size:.78rem;color:var(--muted);display:none"></div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;">
        <a href="/listings.html" style="flex:1;min-width:160px;display:inline-flex;align-items:center;justify-content:center;background:#1d4ed8;color:#fff;padding:11px 18px;border-radius:9px;text-decoration:none;font-size:.86rem;font-weight:600;min-height:44px">Browse Available Listings &rarr;</a>
        <button type="button" data-action="sign-out" style="flex:1;min-width:160px;background:#dbeafe;border:1px solid #bfdbfe;color:#1d4ed8;padding:11px 18px;border-radius:9px;cursor:pointer;font-family:inherit;font-size:.86rem;font-weight:600;touch-action:manipulation;min-height:44px">Try Different Email / ID</button>
      </div>

      <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--border);text-align:left">
        <p style="font-size:.79rem;color:var(--muted);margin-bottom:6px"><strong style="color:var(--text)">Co-applicant, guarantor, or co-signer?</strong> Enter your email or Application Reference ID above to open your application immediately.</p>
        <p style="font-size:.79rem;color:var(--muted)">Still need help? <a href="sms:+17077063137" style="color:#1d4ed8;font-weight:600">Text Us Now</a></p>
      </div>
    </div>`;
    return;
  }

  const summary=requestedAppId
    ? (myApps.find(a=>normalizePortalAppId(a.app_id||a.id)===normalizePortalAppId(requestedAppId))||myApps[0])
    : myApps[0];

  if(!summary){
    content.innerHTML=renderWrongAccount(userEmail,requestedAppId,'This application is not linked to the current signed-in email.');
    return;
  }

  window._portalAppId=summary.app_id||summary.id;
  sessionStorage.setItem('pendingPortalAppId',window._portalAppId);

  async function loadAndRenderApp(appId){
    window._portalAppId=appId;
    sessionStorage.setItem('pendingPortalAppId',appId);

    // Phase 2 — single-shot tenant_portal_state RPC. Returns app +
    // property + cover_photo + documents in one round-trip. If the
    // function is missing on this Supabase project (e.g., migration
    // not applied yet) or the call fails for any reason, we fall back
    // to the legacy three-call path below — same as before this change.
    let fullApp = null;
    let prefetchedProperty = null;
    let prefetchedCoverPhoto = null;
    let prefetchedDocs = null;
    let prefetchedReceipts = [];
    let prefetchedIssuedDocs = [];
    let prefetchedLedgerSummary = null;
    let prefetchedReservation = null;
    try {
      const { data:rpc, error:rpcErr } = await sb.rpc('tenant_portal_state', { p_app_id: appId });
      if(!rpcErr && rpc){
        if(rpc.success){
          fullApp = rpc.app;
          prefetchedProperty = rpc.property;
          prefetchedCoverPhoto = rpc.cover_photo;
          prefetchedDocs = rpc.documents;
          prefetchedReservation = rpc.reservation || null;
          prefetchedLedgerSummary = rpc.ledger_summary || null;
        }
        if(Array.isArray(rpc.receipts)) prefetchedReceipts = rpc.receipts;
        if(Array.isArray(rpc.issued_documents)) prefetchedIssuedDocs = rpc.issued_documents;
      } else if(rpc && rpc.success === false){
        // Server returned a structured error: not authenticated / not found / access denied.
        errorEl.style.display = 'block';
        errorEl.innerHTML = '<div class="error-card">' + esc(rpc.error || 'Could not load application') + '. Please refresh or <a href="/chat.html" style="color:#1d4ed8">reach out to us</a>.</div>';
        return;
      }
    } catch(_) { /* legacy fallback */ }

    if(!fullApp){
      const baseAppSelect=
          'id,app_id,created_at,updated_at,status,payment_status,payment_date,application_fee,'+
          'payment_amount_recorded,payment_method_recorded,payment_notes,'+
          'primary_payment_method,primary_payment_method_other,alternative_payment_method,alternative_payment_method_other,third_choice_payment_method,third_choice_payment_method_other,'+
          'holding_fee_requested,holding_fee_amount,holding_fee_due_date,holding_fee_paid,holding_fee_paid_at,'+
          'payment_confirmed_at,payment_amount_collected,payment_method_confirmed,'+
          'first_name,last_name,email,property_address,property_id,'+
          'lease_status,lease_sent_date,lease_signed_date,lease_start_date,lease_end_date,management_cosigned,'+
          'monthly_rent,security_deposit,move_in_costs,'+
          'move_in_status,move_in_date_actual,move_in_notes,'+
          'tenant_sign_token,has_co_applicant,co_applicant_count,combined_monthly_income,monthly_income,credit_applied_id,last_contacted_at,desired_lease_term';
      const extAppSelect=baseAppSelect+
          ',additional_info_note,conditional_approval_note,payment_transaction_ref,holding_fee_credit_amount'+
          ',household_monthly_income,guarantor_monthly_income,co_signer_monthly_income,total_financial_support,occupying_adult_count,guarantor_count,co_signer_count,fee_breakdown,household_payment_mode,fee_payer_role,fee_payer_name,fee_payer_email';
      let {data:legacyApp,error:fetchErr}=await sb.from('applications').select(extAppSelect).eq('app_id',appId).maybeSingle();
      if(!legacyApp && !fetchErr){
        const escaped=String(appId).replace(/[\\%_]/g,m=>'\\'+m);
        ({data:legacyApp,error:fetchErr}=await sb.from('applications').select(extAppSelect).ilike('app_id',escaped).maybeSingle());
      }
      if(fetchErr && _isMissingColErr(fetchErr)){
        ({data:legacyApp,error:fetchErr}=await sb.from('applications').select(baseAppSelect).eq('app_id',appId).maybeSingle());
        if(!legacyApp && !fetchErr){
          const escaped=String(appId).replace(/[\\%_]/g,m=>'\\'+m);
          ({data:legacyApp,error:fetchErr}=await sb.from('applications').select(baseAppSelect).ilike('app_id',escaped).maybeSingle());
        }
      }

      if(fetchErr||!legacyApp){
        errorEl.style.display='block';
        errorEl.innerHTML='<div class="error-card">Could not load application details. Please refresh or <a href="/chat.html" style="color:#1d4ed8">reach out to us</a>.</div>';
        if(fetchErr)console.error('Portal fetch error:',fetchErr.message);
        return;
      }
      fullApp = legacyApp;
    }

    if(fullApp&&(fullApp.payment_status==='paid'||fullApp.payment_status==='waived'||Number(fullApp.application_fee||0)===0)){
      clearPendingLocalApp(fullApp.app_id||appId);
    }

    const fetchApplicants = async () => {
      const baseCols='id,app_id,applicant_index,applicant_type,is_primary,role,first_name,last_name,email,screening_consent,screening_consent_timestamp,lease_signature,lease_signed_at';
      const extCols=baseCols+',member_uid,selected_payment_method,alternative_payment_method,third_choice_payment_method,submission_method,info_completed,info_completed_at,housing_status,is_occupant,monthly_income,other_income,screening_fee_amount,payment_status,payment_amount,payment_transaction_ref,payment_confirmed_at,invite_opened_at,invite_last_opened_at,invite_open_count';
      let res=await sb.from('application_applicants').select(extCols).eq('app_id',appId).order('applicant_index',{ascending:true});
      if(res?.error && _isMissingColErr(res.error)){
        res=await sb.from('application_applicants').select(baseCols).eq('app_id',appId).order('applicant_index',{ascending:true});
      }
      return res;
    };

    const [applicantsRes, creditsRes, docsRes, receiptsRes, issuedDocsRes] = await Promise.allSettled([
      fetchApplicants(),
      sb.from('application_credits')
        .select('id,original_app_id,total_credits,remaining_credits,issued_at,expires_at,status')
        .ilike('email', userEmail)
        .order('issued_at', { ascending: false }),
      sb.from('application_documents')
        .select('id,app_id,applicant_id,bucket,storage_path,original_file_name,doc_type,review_status,review_notes,uploaded_by_email,created_at')
        .eq('app_id', appId)
        .order('created_at', { ascending: false }),
      sb.from('payment_receipts')
        .select('id,app_id,applicant_id,receipt_type,receipt_number,amount,currency,payment_method,transaction_ref,paid_at,issued_at,status,fee_breakdown,notes,qr_verify_token')
        .eq('app_id', appId)
        .in('status', ['issued', 'active'])
        .order('issued_at', { ascending: false }),
      sb.from('issued_documents')
        .select('id,app_id,doc_kind,doc_number,title,locale,status,issued_at,qr_verify_token')
        .eq('app_id', appId)
        .eq('status', 'issued')
        .order('issued_at', { ascending: false }),
    ]);

    _portalApplicants = (applicantsRes.status === 'fulfilled' && Array.isArray(applicantsRes.value?.data))
      ? applicantsRes.value.data : [];
    _portalCredits = (creditsRes.status === 'fulfilled' && Array.isArray(creditsRes.value?.data))
      ? creditsRes.value.data : [];
    const tableDocs = (docsRes.status === 'fulfilled' && Array.isArray(docsRes.value?.data))
      ? docsRes.value.data : (Array.isArray(prefetchedDocs) ? prefetchedDocs : []);
    _portalDocs = tableDocs;
    if(!prefetchedDocs && _portalDocs.length) prefetchedDocs = _portalDocs;
    _portalReceipts = (receiptsRes.status === 'fulfilled' && Array.isArray(receiptsRes.value?.data) && receiptsRes.value.data.length)
      ? receiptsRes.value.data : prefetchedReceipts;
    _portalIssuedDocs = (issuedDocsRes.status === 'fulfilled' && Array.isArray(issuedDocsRes.value?.data) && issuedDocsRes.value.data.length)
      ? issuedDocsRes.value.data : prefetchedIssuedDocs;
    _portalLedgerSummary = prefetchedLedgerSummary;
    _portalDocToken = '';
    _portalReservation = prefetchedReservation;
    if(!_portalReservation && fullApp?.status === 'approved'){
      try{
        const { data:resRpc } = await sb.rpc('tenant_reservation_state', { p_app_id: appId });
        if(resRpc?.success && resRpc.reservation) _portalReservation = resRpc.reservation;
      }catch(_){}
    }

    let switcherHtml='';
    if(myApps.length>1){
      const statusColor={pending:'#a16207',under_review:'#1d4ed8',additional_info_required:'#d97706',conditionally_approved:'#d97706',approved:'#15803d',denied:'#b91c1c',waitlisted:'#7e22ce',withdrawn:'#64748b'};
      const pills=myApps.map(a=>{
        const aId=a.app_id||a.id;
        const isActive=aId===appId;
        const col=statusColor[a.status]||'#64748b';
        const addr=esc((a.property_address||'Application').split(',')[0]);
        return `<button type="button" class="app-switch-pill" data-active="${isActive?'1':'0'}" data-action="switch-app" data-app-id="${esc(aId)}">
          <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${col};margin-right:5px;vertical-align:middle"></span>
          ${addr}
        </button>`;
      }).join('');
      switcherHtml=`<div class="app-switch" role="tablist" aria-label="Switch application">${pills}</div>`;
    }

    content.innerHTML=switcherHtml+renderPortal(fullApp);
    // Live countdowns + the document checklist. When the portal-pulse RPC
    // returned docs, populateDocChecklist skips the storage.list round-trip.
    startCountdownTickers(content);
    populateDocChecklist(appId, _portalDocs.length ? _portalDocs : prefetchedDocs);
    loadSubmittedDocs(appId);
    setupDropzone();
    hydratePortalHouseholdShareHub(fullApp);

    // Hydrate the property hero. When the portal-pulse RPC returned the
    // property + cover photo, render synchronously (zero extra round-trips).
    // Otherwise, fall back to fetchProperty() — same behaviour as before.
    if(prefetchedProperty){
      const prop = Object.assign({}, prefetchedProperty, { _photo: prefetchedCoverPhoto?.url || null });
      const slot = document.getElementById('prop-hero-slot');
      if(slot) slot.innerHTML = renderPropertyHero(fullApp, prop);
      if (prop.maintenance_profile || (Array.isArray(prop.appliances) && prop.appliances.length) || prop.hoa_fee) {
        hydrateMaintenanceSlot(null, prop);
      } else if (fullApp.property_id) {
        fetchProperty(fullApp.property_id).then(fullProp => hydrateMaintenanceSlot(null, fullProp)).catch(() => {});
      }
    } else if(fullApp.property_id){
      fetchProperty(fullApp.property_id).then(prop => {
        const slot = document.getElementById('prop-hero-slot');
        if(slot) slot.innerHTML = renderPropertyHero(fullApp, prop);
        hydrateMaintenanceSlot(null, prop);
      }).catch(() => {
        const slot = document.getElementById('prop-hero-slot');
        if(slot) slot.innerHTML = renderPropertyHero(fullApp, null);
      });
    } else {
      const slot = document.getElementById('prop-hero-slot');
      if(slot) slot.innerHTML = renderPropertyHero(fullApp, null);
    }

    // Live updates: subscribe to this application's row.
    // Toast fires immediately on the first event so the tenant gets instant
    // feedback. Re-renders are debounced so that a burst of rapid admin edits
    // (e.g. setting rent + dates + status in quick succession) collapses into
    // a single RPC call instead of stacking concurrent fetches that could race.
    let _realtimeRenderTimer = null;
    setupRealtime(sb, fullApp.id, (payload) => {
      const next = payload && payload.new;
      if(!next) return;
      // Detect what changed (high-signal fields only) for a meaningful toast.
      const prev = window._portalAppSnapshot || {};
      let toastMsg = null, toastKind = 'info';
      if(prev.status !== next.status){
        if(next.status === 'approved'){ toastMsg = 'Your application was approved'; toastKind = 'success'; }
        else if(next.status === 'under_review'){ toastMsg = 'Your application is now under review'; toastKind = 'info'; }
        else if(next.status === 'additional_info_required'){ toastMsg = 'Additional information requested'; toastKind = 'warn'; }
        else if(next.status === 'denied'){ toastMsg = 'Status updated: Not Approved'; toastKind = 'warn'; }
        else if(next.status === 'waitlisted'){ toastMsg = 'You were added to the waitlist'; toastKind = 'info'; }
      }
      else if(prev.lease_status !== next.lease_status && (next.lease_status === 'sent' || next.lease_status === 'co_signed')){
        toastMsg = next.lease_status === 'sent' ? 'Your lease is ready to sign' : 'Your lease is fully executed';
        toastKind = 'success';
      }
      else if((prev.payment_status !== next.payment_status) && next.payment_status === 'paid'){
        toastMsg = 'Application fee received'; toastKind = 'success';
      }
      else if(prev.move_in_status !== next.move_in_status && next.move_in_status === 'confirmed'){
        toastMsg = 'Move-in confirmed'; toastKind = 'success';
      }
      if(toastMsg) showToast(toastMsg, toastKind);
      // Re-render with the new row (this also rebuilds the activity feed).
      // Debounced: waits 600 ms after the last event before fetching, so a
      // rapid burst of admin saves collapses into one round-trip.
      clearTimeout(_realtimeRenderTimer);
      _realtimeRenderTimer = setTimeout(() => loadAndRenderApp(appId), 600);
    });
    window._portalAppSnapshot = fullApp;
  }

  window._switchApp=async function(appId){
    content.innerHTML='<div class="skeleton-set"><div class="skel skel-hero"></div><div class="skel-card"><div class="skel skel-line title"></div><div class="skel skel-line long"></div><div class="skel skel-line med"></div></div></div>';
    await loadAndRenderApp(appId);
  };

  await loadAndRenderApp(window._portalAppId);
});
