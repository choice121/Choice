// Choice Properties — Shared: lease-context.ts
//
// Phase 01 — extract the variable-derivation logic that used to live
// hard-coded inside substituteVars() in pdf.ts. Keeping it here means
// every renderer (PDF, plain-text email, future UI preview) feeds the
// templating engine the same context shape.
//
// The keys exposed here are the union of every variable any current
// template body references, so the new engine renders the existing
// seeded MI template byte-for-byte identically to the pre-Phase-01
// regex substitution. New variables (state-law fields, addenda flags,
// utility matrices, etc.) get added in later phases.

import type { RenderContext } from './template-engine.ts';
import {
  normalizeUtilityMatrix,
  renderUtilityMatrixHtml,
  renderUtilityMatrixText,
  getUtilityResponsibilitySummary,
} from './utility-matrix.ts';
import { computeFirstMonthProration, type ProrationMethod } from './proration.ts';

function fmtMoney(v: unknown): string {
  if (v == null || v === '') return '';
  const n = typeof v === 'number' ? v : Number(v);
  if (!isFinite(n)) return '';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2 });
}

function fmtDate(d: unknown): string {
  if (!d) return '';
  try { return new Date(String(d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); }
  catch { return String(d); }
}

/**
 * Build a clean HTML breakdown table of itemized financial components for
 * inclusion in the lease body. Falls back to a single-row legacy view when
 * no itemized fields are populated (preserves backward compat with leases
 * generated before Phase 07).
 */
function buildMoveInBreakdownHtml(app: Record<string, unknown>): string {
  type Row = { label: string; amount: number; note?: string };
  const rows: Row[] = [];
  const numAny = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const prorated = numAny(app.prorated_first_month);
  const firstMo  = numAny(app.first_month_rent);
  const monthly  = num(app.monthly_rent);
  if (prorated != null) {
    rows.push({ label: 'First Month (Prorated)', amount: prorated });
  } else if (firstMo != null) {
    rows.push({ label: 'First Month Rent', amount: firstMo });
  } else if (monthly != null) {
    rows.push({ label: 'First Month Rent', amount: monthly });
  }

  const lastMo = num(app.last_month_rent);
  if (lastMo != null) rows.push({ label: 'Last Month Rent', amount: lastMo });

  const sec = numAny(app.security_deposit);
  if (sec != null) rows.push({ label: 'Security Deposit (refundable)', amount: sec });

  const adminFee = num(app.admin_fee);
  if (adminFee != null) rows.push({ label: 'Administrative Fee', amount: adminFee });

  const keyDep = num(app.key_deposit);
  if (keyDep != null) rows.push({ label: 'Key Deposit', amount: keyDep });

  const parking = num(app.parking_fee);
  if (parking != null) rows.push({ label: 'Parking Fee (first month)', amount: parking });

  const cleaning = num(app.cleaning_fee);
  if (cleaning != null) {
    const refundable = app.cleaning_fee_refundable === true
      ? 'refundable'
      : (app.cleaning_fee_refundable === false ? 'non-refundable' : '');
    rows.push({ label: refundable ? `Cleaning Fee (${refundable})` : 'Cleaning Fee', amount: cleaning });
  }

  // Legacy fallback — no itemized components at all.
  if (rows.length === 0) {
    const legacy = num(app.move_in_costs);
    if (legacy != null) {
      rows.push({ label: 'Total Due at Move-In', amount: legacy });
    } else {
      return '';
    }
  }

  const total = rows.reduce((s, r) => s + r.amount, 0);
  const rawCredit = app.holding_fee_paid === true
    ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0) || 0)
    : 0;
  const reservationCredit = rawCredit > 0 ? Math.min(total, rawCredit) : 0;
  const remainingBalance = Math.max(0, Math.round((total - reservationCredit) * 100) / 100);
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = rows.map(r =>
    `<tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">${escape(r.label)}</td>` +
    `<td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;">${fmtMoney(r.amount)}</td></tr>`
  ).join('');
  const creditRow = reservationCredit > 0
    ? `<tr><td style="padding:5px 8px;border-bottom:1px solid #eee;color:#166534;">Less Verified Reservation Deposit Credit (100%)</td>` +
      `<td style="padding:5px 8px;border-bottom:1px solid #eee;text-align:right;color:#166534;font-weight:bold;">-${fmtMoney(reservationCredit)}</td></tr>` +
      `<tr><td style="padding:6px 8px;font-weight:bold;border-top:2px solid #166534;">Remaining Balance Due at Move-In</td>` +
      `<td style="padding:6px 8px;font-weight:bold;border-top:2px solid #166534;text-align:right;">${fmtMoney(remainingBalance)}</td></tr>`
    : '';
  return (
    `<table style="border-collapse:collapse;width:100%;font-size:12px;margin:6px 0 10px;">` +
      `<tbody>${body}` +
        `<tr><td style="padding:6px 8px;font-weight:bold;border-top:2px solid #333;">${reservationCredit > 0 ? 'Gross Move-In Costs' : 'Total Due at Move-In'}</td>` +
        `<td style="padding:6px 8px;font-weight:bold;border-top:2px solid #333;text-align:right;">${fmtMoney(total)}</td></tr>` +
        creditRow +
      `</tbody>` +
    `</table>`
  );
}

function computeMoveInTotal(app: Record<string, unknown>): number | null {
  const numOpt = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const num = (v: unknown): number => {
    if (v == null || v === '') return 0;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const firstOpt = numOpt(app.prorated_first_month) ?? numOpt(app.first_month_rent) ?? numOpt(app.monthly_rent);
  const firstCharge = firstOpt ?? 0;
  const secOpt = numOpt(app.security_deposit);
  const hasAnyItemized = firstOpt != null || secOpt != null || num(app.last_month_rent) > 0 || num(app.admin_fee) > 0 || num(app.key_deposit) > 0 || num(app.parking_fee) > 0 || num(app.cleaning_fee) > 0;
  const itemized =
    firstCharge +
    num(app.last_month_rent) +
    (secOpt ?? 0) +
    num(app.admin_fee) +
    num(app.key_deposit) +
    num(app.parking_fee) +
    num(app.cleaning_fee);
  if (hasAnyItemized) return Math.round(itemized * 100) / 100;
  const legacy = Number(app.move_in_costs);
  return Number.isFinite(legacy) && legacy >= 0 ? legacy : null;
}

/**
 * Build the rendering context for a lease body or amendment body.
 *
 * Every key here matches what substituteVars() exposed before Phase 01,
 * so legacy templates that use bare {{tenant_full_name}} continue to
 * render without modification. New templates (Phase 03+) may also
 * reference nested context like {{ state.code }} once Phase 02 lands.
 */
export function buildLeaseRenderContext(app: Record<string, unknown>): RenderContext {
  // Phase 07 — pre-compute itemized money breakdown + utility matrix renderings
  // so templates can reference them with simple {{ var }} substitution.
  const moveInTotal       = computeMoveInTotal(app);
  const moveInBreakdownHtml = buildMoveInBreakdownHtml(app);
  const rawCredit = app.holding_fee_paid === true
    ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0) || 0)
    : 0;
  const reservationCredit = moveInTotal != null ? Math.min(moveInTotal, rawCredit) : rawCredit;
  const remainingMoveInBalance = moveInTotal != null
    ? Math.max(0, Math.round((moveInTotal - reservationCredit) * 100) / 100)
    : null;

  const utilities         = normalizeUtilityMatrix(app.utility_responsibilities);
  const utilityTableHtml  = renderUtilityMatrixHtml(utilities);
  const utilityTableText  = renderUtilityMatrixText(utilities);
  const utilitySummary    = getUtilityResponsibilitySummary(utilities);

  // Best-effort proration recomputation for the rendered explanation. This
  // never overrides the stored prorated_first_month value — it just gives
  // templates a human-readable sentence even if the field wasn't pre-set.
  let prorationExplanation = '';
  const monthly = Number(app.monthly_rent) || 0;
  const startDate = app.lease_start_date as string | undefined;
  if (monthly > 0 && startDate) {
    try {
      const r = computeFirstMonthProration({
        moveInDate:  String(startDate).slice(0, 10),
        monthlyRent: monthly,
        dueDay:      Number(app.rent_due_day_of_month) || 1,
        method:      ((app.rent_proration_method as ProrationMethod) || 'daily'),
      });
      prorationExplanation = r.explanation;
    } catch (_) { /* leave blank */ }
  }

  const coApplicantsArr = Array.isArray(app._co_applicants)
    ? (app._co_applicants as Array<Record<string, unknown>>)
    : (Array.isArray(app.signer_snapshots) ? (app.signer_snapshots as Array<Record<string, unknown>>).filter(s => !s.is_primary) : []);
  const primaryFullName = `${app.first_name || ''} ${app.last_name || ''}`.trim();
  const normRole = (c: Record<string, unknown>) => {
    const raw = String(c.applicant_type || c.role || '').toLowerCase();
    if (raw.includes('guarantor')) return 'guarantor';
    if (raw.includes('co-signer') || raw.includes('cosigner') || raw.includes('co_signer')) return 'co_signer';
    return 'co_applicant';
  };
  const occupyingCoNames = coApplicantsArr
    .filter(c => normRole(c) === 'co_applicant')
    .map(c => `${c.first_name || ''} ${c.last_name || ''}`.trim())
    .filter(Boolean);
  const guarantorNames = coApplicantsArr
    .filter(c => normRole(c) === 'guarantor')
    .map(c => `${c.first_name || ''} ${c.last_name || ''}`.trim())
    .filter(Boolean);
  const coSignerNames = coApplicantsArr
    .filter(c => normRole(c) === 'co_signer')
    .map(c => `${c.first_name || ''} ${c.last_name || ''}`.trim())
    .filter(Boolean);
  const coApplicantNames = coApplicantsArr
    .map(c => `${c.first_name || ''} ${c.last_name || ''}`.trim())
    .filter(Boolean);
  const occupantsNames = [primaryFullName, ...occupyingCoNames].filter(Boolean);
  const allApplicantNames = [primaryFullName, ...coApplicantNames].filter(Boolean);

  // Phase — Home Systems & Maintenance variables derived from linked property or app
  const linkedProp = (app.linked_property && typeof app.linked_property === 'object' && !Array.isArray(app.linked_property))
    ? (app.linked_property as Record<string, unknown>)
    : {};
  const mp = (linkedProp.maintenance_profile && typeof linkedProp.maintenance_profile === 'object' && !Array.isArray(linkedProp.maintenance_profile))
    ? (linkedProp.maintenance_profile as Record<string, unknown>)
    : ((app.maintenance_profile && typeof app.maintenance_profile === 'object' && !Array.isArray(app.maintenance_profile))
        ? (app.maintenance_profile as Record<string, unknown>)
        : {});

  const mpSys = (mp.systems && typeof mp.systems === 'object') ? (mp.systems as Record<string, any>) : {};
  const mpEnv = (mp.exterior_envelope && typeof mp.exterior_envelope === 'object') ? (mp.exterior_envelope as Record<string, any>) : {};
  const mpUpk = (mp.upkeep_responsibilities && typeof mp.upkeep_responsibilities === 'object') ? (mp.upkeep_responsibilities as Record<string, any>) : {};
  const mpProg = (mp.recurring_programs && typeof mp.recurring_programs === 'object') ? (mp.recurring_programs as Record<string, any>) : {};
  const mpCond = (mp.condition_and_safety && typeof mp.condition_and_safety === 'object') ? (mp.condition_and_safety as Record<string, any>) : {};

  const escapeHtml = (s: unknown) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const fmtParty = (party: unknown): string => {
    const p = String(party || '').toLowerCase();
    if (p === 'landlord') return 'Landlord';
    if (p === 'tenant') return 'Tenant';
    if (p === 'shared') return 'Shared';
    if (p === 'hoa') return 'HOA';
    if (p === 'program') return 'Resident Benefits Program';
    if (p === 'mixed') return 'Landlord / Tenant (see itemized list)';
    if (p === 'n/a') return 'Not Applicable';
    return 'Confirmed at Lease Execution';
  };

  type MaintRow = { item: string; responsibility: string; details: string };
  const maintRows: MaintRow[] = [];

  if (mpSys.hvac_filter_responsibility) {
    const hf = mpSys.hvac_filter_responsibility;
    maintRows.push({
      item: 'HVAC Air Filters',
      responsibility: hf.status === 'unknown_confirm_in_lease' ? 'Confirmed at Lease Execution' : fmtParty(hf.party),
      details: [hf.frequency ? `Schedule: ${hf.frequency}` : '', hf.notes || ''].filter(Boolean).join(' — ') || 'Replace clean filters per schedule to protect HVAC equipment.',
    });
  } else {
    maintRows.push({
      item: 'HVAC Air Filters',
      responsibility: 'Tenant (Standard Care)',
      details: 'Tenant shall inspect and replace disposable HVAC air filters at least every 30–60 days.',
    });
  }

  const upkeepDefs: Array<[string, string]> = [
    ['lawn_care', 'Lawn & Yard Care'],
    ['snow_removal', 'Snow & Ice Removal'],
    ['pest_control', 'Pest Control'],
    ['pool_spa_care', 'Pool / Spa Maintenance'],
    ['gutter_cleaning', 'Gutter Cleaning'],
  ];
  for (const [k, label] of upkeepDefs) {
    const u = mpUpk[k];
    if (!u || typeof u !== 'object') continue;
    if (u.status === 'confirmed_absent') continue;
    maintRows.push({
      item: label,
      responsibility: u.status === 'unknown_confirm_in_lease' ? 'Confirmed at Lease Execution' : fmtParty(u.party),
      details: u.notes ? String(u.notes) : (u.status === 'unknown_confirm_in_lease' ? 'Responsibility confirmed prior to move-in.' : 'Maintain property grounds and exteriors in clean condition.'),
    });
  }

  if (mpEnv.sprinklers_irrigation?.value) {
    maintRows.push({
      item: 'Sprinklers / Irrigation',
      responsibility: fmtParty(mpUpk.lawn_care?.party || 'tenant'),
      details: String(mpEnv.sprinklers_irrigation.value),
    });
  }

  const humanizePropToken = (raw: unknown): string => {
    const str = String(raw || '').trim();
    if (!str) return '';
    return str
      .split(',')
      .map((part) => {
        const trimmed = part.trim();
        const colonIdx = trimmed.indexOf(':');
        const fmtPart = (tok: string) => tok
          .replace(/_/g, ' ')
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
          .replace(/\s{2,}/g, ' ')
          .trim();
        if (colonIdx > 0) {
          return fmtPart(trimmed.slice(0, colonIdx)) + ': ' + fmtPart(trimmed.slice(colonIdx + 1));
        }
        return fmtPart(trimmed);
      })
      .filter(Boolean)
      .join(', ');
  };
  const appRepair = (mpUpk.appliance_repair && typeof mpUpk.appliance_repair === 'object') ? mpUpk.appliance_repair : {};
  const includedApps: string[] = Array.isArray(appRepair.included_appliances) && appRepair.included_appliances.length
    ? appRepair.included_appliances.map((x: unknown) => humanizePropToken(x)).filter(Boolean)
    : (Array.isArray(linkedProp.appliances) ? linkedProp.appliances.map((x: unknown) => humanizePropToken(x)).filter(Boolean) : []);
  const tenantSuppliedApps: string[] = Array.isArray(appRepair.tenant_supplied)
    ? appRepair.tenant_supplied.map((x: unknown) => humanizePropToken(x)).filter(Boolean)
    : [];

  if (includedApps.length || tenantSuppliedApps.length) {
    maintRows.push({
      item: 'Appliances',
      responsibility: fmtParty(appRepair.party || (includedApps.length ? 'landlord' : 'unknown')),
      details: [
        includedApps.length ? `Provided: ${includedApps.join(', ')}` : '',
        tenantSuppliedApps.length ? `Tenant-supplied / hookups: ${tenantSuppliedApps.join(', ')}` : '',
      ].filter(Boolean).join('; '),
    });
  }

  const maintenanceScheduleHtml = maintRows.length
    ? `<table style="border-collapse:collapse;width:100%;font-size:12px;margin:6px 0 10px;">` +
        `<thead><tr style="background:#f8fafc;">` +
          `<th style="padding:5px 8px;border-bottom:2px solid #cbd5e1;text-align:left;">Maintenance Item</th>` +
          `<th style="padding:5px 8px;border-bottom:2px solid #cbd5e1;text-align:left;">Responsible Party</th>` +
          `<th style="padding:5px 8px;border-bottom:2px solid #cbd5e1;text-align:left;">Notes &amp; Schedule</th>` +
        `</tr></thead>` +
        `<tbody>${maintRows.map((r) =>
          `<tr>` +
            `<td style="padding:5px 8px;border-bottom:1px solid #eee;font-weight:600;">${escapeHtml(r.item)}</td>` +
            `<td style="padding:5px 8px;border-bottom:1px solid #eee;">${escapeHtml(r.responsibility)}</td>` +
            `<td style="padding:5px 8px;border-bottom:1px solid #eee;">${escapeHtml(r.details)}</td>` +
          `</tr>`
        ).join('')}</tbody>` +
      `</table>`
    : '';

  const maintenanceScheduleText = maintRows
    .map((r) => `${r.item}: ${r.responsibility}${r.details ? ` (${r.details})` : ''}`)
    .join('\n');

  const appliancesInventoryText = [
    includedApps.length ? `Landlord-Provided Appliances: ${includedApps.join(', ')}.` : '',
    tenantSuppliedApps.length ? `Tenant-Supplied / Hookups Only: ${tenantSuppliedApps.join(', ')}.` : '',
  ].filter(Boolean).join(' ') || 'Appliances and hookups as inspected at move-in walkthrough.';

  const homeSystemParts = [
    mpSys.hvac_heating?.value ? `Heating: ${mpSys.hvac_heating.value}` : '',
    mpSys.hvac_cooling?.value ? `Cooling: ${mpSys.hvac_cooling.value}` : '',
    mpSys.water_heater?.value ? `Water Heater: ${mpSys.water_heater.value}` : '',
    mpSys.water_supply ? `Water Supply: ${mpSys.water_supply}` : '',
    mpSys.sewer_type ? `Sewer: ${mpSys.sewer_type}` : '',
    mpSys.water_softener_filtration?.value ? `Water Treatment: ${mpSys.water_softener_filtration.value}` : '',
    mpEnv.roof ? `Roof: ${mpEnv.roof}` : '',
  ].filter(Boolean);
  const homeSystemsSummary = homeSystemParts.join(' | ') || 'Residential mechanical systems delivered in clean working order.';

  const hvacFilterObj = mpSys.hvac_filter_responsibility;
  const hvacFilterClause = hvacFilterObj
    ? (hvacFilterObj.party === 'program'
        ? `HVAC filters are delivered under the property benefits program${hvacFilterObj.frequency ? ` (${hvacFilterObj.frequency})` : ''}; Tenant agrees to install delivered filters promptly upon arrival.`
        : hvacFilterObj.party === 'landlord'
          ? `Landlord handles scheduled HVAC air filter replacements${hvacFilterObj.frequency ? ` (${hvacFilterObj.frequency})` : ''}; Tenant shall provide reasonable access.`
          : `Tenant is responsible for replacing HVAC air filters${hvacFilterObj.frequency ? ` (${hvacFilterObj.frequency})` : ' every 30–60 days'} to maintain system efficiency.`)
    : 'Tenant shall inspect and replace disposable HVAC air filters regularly (every 30–60 days) during the tenancy.';

  const yardSnowPestClause = [
    mpUpk.lawn_care && mpUpk.lawn_care.status !== 'confirmed_absent'
      ? `Lawn & Yard Care: ${fmtParty(mpUpk.lawn_care.party)}.`
      : 'Lawn & Yard Care: Tenant unless specified otherwise in the Maintenance Schedule.',
    mpUpk.snow_removal && mpUpk.snow_removal.status !== 'confirmed_absent'
      ? `Snow Removal: ${fmtParty(mpUpk.snow_removal.party)}.`
      : '',
    mpUpk.pest_control && mpUpk.pest_control.status !== 'confirmed_absent'
      ? `Pest Control: ${fmtParty(mpUpk.pest_control.party)}.`
      : '',
  ].filter(Boolean).join(' ');

  const hoaCov = Array.isArray(mpProg.hoa_maintenance_coverage) ? mpProg.hoa_maintenance_coverage.filter(Boolean) : [];
  const hoaFeeAmt = linkedProp.hoa_fee != null && Number(linkedProp.hoa_fee) > 0 ? fmtMoney(linkedProp.hoa_fee) : '';
  const hoaFreqStr = linkedProp.hoa_fee_frequency ? ` (${String(linkedProp.hoa_fee_frequency)})` : '';
  const hoaMaintenanceClause = (hoaCov.length || hoaFeeAmt)
    ? `Property is subject to Homeowners Association rules${hoaFeeAmt ? ` (HOA assessment reference: ${hoaFeeAmt}${hoaFreqStr})` : ''}.${hoaCov.length ? ` HOA maintenance coverage includes: ${hoaCov.join('; ')}.` : ''}`
    : 'No HOA maintenance obligations identified.';

  const rbpFeeNum = mpProg.resident_benefits_package_fee != null ? Number(mpProg.resident_benefits_package_fee) : null;
  const rbpInc = Array.isArray(mpProg.rbp_includes) ? mpProg.rbp_includes.filter(Boolean) : [];
  const rbpProgramClause = (rbpFeeNum != null && Number.isFinite(rbpFeeNum) && rbpFeeNum > 0)
    ? `Resident Benefits Package: ${fmtMoney(rbpFeeNum)}/month${rbpInc.length ? ` (includes ${rbpInc.join(', ')})` : ''}.`
    : '';

  const safetyArr = Array.isArray(mpCond.safety_features) ? mpCond.safety_features.filter(Boolean) : [];
  const smartArr = Array.isArray(mpCond.smart_home_features) ? mpCond.smart_home_features.filter(Boolean) : [];
  const fpDesc = mpCond.fireplace && mpCond.fireplace.present
    ? `Fireplace (${mpCond.fireplace.type || 'Present'}) — Tenant shall use responsibly and never burn unapproved materials`
    : '';
  const safetyFeaturesNote = [
    safetyArr.length ? `Installed Safety Features: ${safetyArr.join(', ')}.` : 'Smoke and carbon monoxide detectors must not be tampered with or disabled.',
    smartArr.length ? `Smart Home Equipment: ${smartArr.join(', ')}.` : '',
    fpDesc ? `${fpDesc}.` : '',
  ].filter(Boolean).join(' ');

  return {
    tenant_full_name:           primaryFullName,
    occupants_names:            occupantsNames.join(', '),
    co_applicants_names:        occupyingCoNames.join(', '),
    guarantor_names:            guarantorNames.join(', '),
    co_signer_names:            coSignerNames.join(', '),
    financial_supporters_names: [...guarantorNames, ...coSignerNames].join(', '),
    all_applicants_names:       allApplicantNames.join(', '),
    total_occupants:            String(Math.max(1, occupantsNames.length)),
    total_applicants:           String(Math.max(1, allApplicantNames.length)),
    tenant_email:        String(app.email || ''),
    tenant_phone:        String(app.phone || ''),
    property_address:    String(app.property_address || ''),
    lease_start_date:    fmtDate(app.lease_start_date),
    lease_end_date:      fmtDate(app.lease_end_date),
    monthly_rent:        fmtMoney(app.monthly_rent),
    security_deposit:    fmtMoney(app.security_deposit),
    move_in_costs:       moveInTotal != null ? fmtMoney(moveInTotal) : fmtMoney(app.move_in_costs),
    landlord_name:       String(app.lease_landlord_name    || 'Choice Properties'),
    landlord_address:    String(app.lease_landlord_address || ''),
    late_fee_flat:       app.lease_late_fee_flat != null ? fmtMoney(app.lease_late_fee_flat) : '',
    late_fee_daily:      app.lease_late_fee_daily != null ? fmtMoney(app.lease_late_fee_daily) : '',
    state_code:          String(app.lease_state_code    || ''),
    pets_policy:         'Per executed lease agreement.',
    smoking_policy:      'Per executed lease agreement.',
    desired_lease_term:  String(app.desired_lease_term  || ''),
    app_id:              String(app.app_id || app.id || ''),
    signature_date:      app.signature_timestamp ? fmtDate(app.signature_timestamp) : '',
    tenant_signature:    String(app.tenant_signature || ''),
    co_applicant_signature: String(app.co_applicant_signature || ''),

    // ---------- Phase 07 — itemized financials ----------
    first_month_rent:        app.first_month_rent  != null ? fmtMoney(app.first_month_rent)  : '',
    last_month_rent:         app.last_month_rent   != null ? fmtMoney(app.last_month_rent)   : '',
    pet_deposit:             '',
    pet_rent:                '',
    admin_fee:               app.admin_fee         != null ? fmtMoney(app.admin_fee)         : '',
    key_deposit:             app.key_deposit       != null ? fmtMoney(app.key_deposit)       : '',
    parking_fee:             app.parking_fee       != null ? fmtMoney(app.parking_fee)       : '',
    cleaning_fee:            app.cleaning_fee      != null ? fmtMoney(app.cleaning_fee)      : '',
    cleaning_fee_refundable: app.cleaning_fee_refundable === true
                               ? 'refundable'
                               : (app.cleaning_fee_refundable === false ? 'non-refundable' : ''),
    prorated_first_month:    app.prorated_first_month != null ? fmtMoney(app.prorated_first_month) : '',
    rent_due_day_of_month:   String(app.rent_due_day_of_month || 1),
    rent_proration_method:   String(app.rent_proration_method || 'daily'),
    proration_explanation:   prorationExplanation,
    move_in_breakdown_html:  moveInBreakdownHtml,
    move_in_total:           moveInTotal != null ? fmtMoney(moveInTotal) : '',
    holding_fee_amount:        app.holding_fee_amount != null ? fmtMoney(app.holding_fee_amount) : '',
    holding_fee_credit_amount: reservationCredit > 0 ? fmtMoney(reservationCredit) : '',
    reservation_credit:        reservationCredit > 0 ? fmtMoney(reservationCredit) : '',
    remaining_move_in_balance: remainingMoveInBalance != null ? fmtMoney(remainingMoveInBalance) : '',

    // ---------- Phase 07 — utility responsibility matrix ----------
    utility_table_html:      utilityTableHtml,
    utility_table_text:      utilityTableText,
    utility_summary:         utilitySummary,
    utilities:               utilities, // accessible as {{ utilities.electric.responsibility }} etc.

    // ---------- Phase 6 — Home Systems & Maintenance variables ----------
    has_maintenance_details: Boolean(
      Object.keys(mpSys).length ||
      Object.keys(mpEnv).length ||
      Object.keys(mpUpk).length ||
      Object.keys(mpProg).length ||
      Object.keys(mpCond).length ||
      includedApps.length ||
      tenantSuppliedApps.length ||
      (linkedProp.structural_details && typeof linkedProp.structural_details === 'object' && Object.keys(linkedProp.structural_details as Record<string, unknown>).length) ||
      hoaFeeAmt,
    ),
    maintenance_schedule_html: maintenanceScheduleHtml,
    maintenance_schedule_text: maintenanceScheduleText,
    appliances_inventory_text: appliancesInventoryText,
    home_systems_summary:      homeSystemsSummary,
    hvac_filter_clause:        hvacFilterClause,
    yard_snow_pest_clause:     yardSnowPestClause,
    hoa_maintenance_clause:    hoaMaintenanceClause,
    rbp_program_clause:        rbpProgramClause,
    safety_features_note:      safetyFeaturesNote,
    maintenance_profile:       mp,

    // ---------- Sanitized Property Facts Allowed in Leases ----------
    // Strictly excludes internal provenance (original_monthly_rent, source_url,
    // agent_name, broker_name, source_raw_payload, price/tax history, school_district).
    unit_number:               String(app.unit_number || linkedProp.unit_number || ''),
    floor_plan_name:           String(app.floor_plan_name || ''),
    parking_summary:           (() => {
      const parts: string[] = [];
      const gs = Number(linkedProp.garage_spaces ?? app.garage_spaces);
      if (Number.isFinite(gs) && gs > 0) parts.push(`${gs} garage space${gs === 1 ? '' : 's'}`);
      else if (linkedProp.parking) parts.push(String(linkedProp.parking));
      if (linkedProp.ev_charging === true) parts.push('EV charging available');
      return parts.join('; ');
    })(),
    approved_move_in_credit_note: (() => {
      const rawSpecial = app.approved_move_in_special || app.move_in_special;
      return rawSpecial ? String(rawSpecial).trim() : '';
    })(),

    // Convenience: expose the application object with internal-only scraped keys
    // stripped from any nested linked_property reference so templates cannot leak them.
    app: (() => {
      if (!app.linked_property || typeof app.linked_property !== 'object' || Array.isArray(app.linked_property)) {
        return app;
      }
      const lp = { ...(app.linked_property as Record<string, unknown>) };
      for (const forbidden of [
        'original_monthly_rent',
        'source_url',
        'source_raw_payload',
        'agent_name',
        'broker_name',
        'attributionInfo',
        'tax_history',
        'price_history',
        'verification_summary',
        'field_provenance',
      ]) {
        delete lp[forbidden];
      }
      return { ...app, linked_property: lp };
    })(),
  };
}

/**
 * Automatically injects the plain-text Home Systems, Appliances & Maintenance
 * Schedule block before the signature block when a linked property has structured
 * maintenance/system/appliance details and the template does not already embed
 * a maintenance placeholder. Never alters untouched legacy properties.
 */
export function applyMaintenanceScheduleFallback(
  renderedText: string,
  rawTemplateText: string,
  ctx: Record<string, unknown>,
): string {
  if (!ctx?.has_maintenance_details) return renderedText;
  if (/maintenance_schedule_|home_systems_summary|HOME SYSTEMS, APPLIANCES & MAINTENANCE SCHEDULE/i.test(rawTemplateText)) {
    return renderedText;
  }
  if (/HOME SYSTEMS, APPLIANCES & MAINTENANCE SCHEDULE/i.test(renderedText)) {
    return renderedText;
  }

  const lines: string[] = [
    '    ----------------------------------------------------------',
    '',
    '    HOME SYSTEMS, APPLIANCES & MAINTENANCE SCHEDULE',
    '',
  ];
  const indent = (s: string) =>
    s.split('\n').map((l) => `    ${l}`).join('\n');

  if (ctx.home_systems_summary) {
    lines.push(indent(`Home Systems: ${String(ctx.home_systems_summary)}`), '');
  }
  if (ctx.maintenance_schedule_text) {
    lines.push('    Maintenance & Upkeep Responsibilities:');
    lines.push(indent(String(ctx.maintenance_schedule_text)), '');
  }
  if (ctx.hvac_filter_clause) {
    lines.push(indent(`HVAC Filter Care: ${String(ctx.hvac_filter_clause)}`), '');
  }
  if (ctx.yard_snow_pest_clause) {
    lines.push(indent(`Exterior Upkeep: ${String(ctx.yard_snow_pest_clause)}`), '');
  }
  if (ctx.appliances_inventory_text) {
    lines.push(indent(`Appliances: ${String(ctx.appliances_inventory_text)}`), '');
  }
  const hoaClause = String(ctx.hoa_maintenance_clause || '');
  if (hoaClause && !hoaClause.startsWith('No HOA maintenance')) {
    lines.push(indent(`HOA Obligations: ${hoaClause}`), '');
  }
  if (ctx.rbp_program_clause) {
    lines.push(indent(String(ctx.rbp_program_clause)), '');
  }
  if (ctx.safety_features_note) {
    lines.push(indent(`Safety & Equipment: ${String(ctx.safety_features_note)}`), '');
  }

  const block = lines.join('\n').replace(/\n+$/, '');
  const sigMatch = renderedText.match(/\n[ \t]*(?:LANDLORD SIGNATURE:|TENANT SIGNATURE:|ELECTRONIC SIGNATURES|IN WITNESS WHEREOF)/i);
  if (sigMatch && sigMatch.index != null) {
    const before = renderedText.slice(0, sigMatch.index).replace(/\n+$/, '');
    const after = renderedText.slice(sigMatch.index);
    return `${before}\n\n${block}\n${after}`;
  }
  return `${renderedText.replace(/\n+$/, '')}\n\n${block}\n`;
}

