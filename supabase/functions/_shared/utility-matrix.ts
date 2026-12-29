// Choice Properties — Shared: utility-matrix.ts
//
// Canonical per-utility responsibility matrix with billing method and the
// 4-Level Utility Truth Rule (never invent gas/septic/well/pool/HOA/flat fees):
//   1. confirmed        — explicitly stated on original source listing
//   2. standard_default — typical expectation for property type (labeled clearly)
//   3. batch_override   — intentionally configured for a client/batch
//   4. confirm_in_lease — unknown; verified in written lease prior to signing
//
// Backward compatible: older rows storing `{ responsibility, notes }` or bare
// string `{ electric: 'tenant' }` normalize cleanly into the canonical object shape.

export type UtilityResponsibility = 'tenant' | 'landlord' | 'shared' | 'n/a';

export type UtilityBillingMethod =
  | 'direct_account'
  | 'included_in_rent'
  | 'flat_monthly_fee'
  | 'rubs_shared'
  | 'hoa_covered'
  | 'owner_account_billback'
  | 'not_applicable'
  | 'confirm_in_lease';

export type UtilityVerificationTier =
  | 'confirmed'
  | 'standard_default'
  | 'batch_override'
  | 'confirm_in_lease';

export interface UtilityEntry {
  responsibility: UtilityResponsibility;
  notes: string;
  billing_method?: UtilityBillingMethod;
  monthly_amount?: number | null;
  verification_tier?: UtilityVerificationTier;
}

export type UtilityMatrix = Record<string, UtilityEntry>;

/** The 22 standard utilities/services in canonical display order. */
export const STANDARD_UTILITY_KEYS = [
  'electric',
  'gas',
  'heating_fuel',
  'water',
  'sewer',
  'septic_service',
  'well_water',
  'trash',
  'valet_trash',
  'recycling',
  'stormwater_drainage',
  'internet',
  'cable',
  'rbp_tech_package',
  'hoa',
  'lawn_care',
  'snow_removal',
  'pest_control',
  'pool_maintenance',
  'gutter_cleaning',
  'hvac_filter_service',
  'renters_insurance',
] as const;

export type StandardUtilityKey = typeof STANDARD_UTILITY_KEYS[number];

/** Pretty labels for UI, emails, and PDF rendering. */
export const UTILITY_LABELS: Record<string, string> = {
  electric:             'Electric',
  gas:                  'Gas',
  heating_fuel:         'Heating Fuel (Propane / Oil)',
  water:                'Water',
  sewer:                'Sewer',
  septic_service:       'Septic Service',
  well_water:           'Well Water & Filtration',
  trash:                'Trash / Garbage',
  valet_trash:          'Valet Trash',
  recycling:            'Recycling',
  stormwater_drainage:  'Stormwater / Drainage',
  internet:             'Internet',
  cable:                'Cable / Satellite TV',
  rbp_tech_package:     'Resident Benefits / Tech Package',
  hoa:                  'HOA Dues',
  lawn_care:            'Lawn Care',
  snow_removal:         'Snow Removal',
  pest_control:         'Pest Control',
  pool_maintenance:     'Pool Maintenance',
  gutter_cleaning:      'Gutter Cleaning',
  hvac_filter_service:  'HVAC Air Filter Service',
  renters_insurance:    "Renter's Insurance",
};

const VALID_RESPONSIBILITIES: ReadonlySet<string> = new Set([
  'tenant', 'landlord', 'shared', 'n/a',
]);

const VALID_BILLING_METHODS: ReadonlySet<string> = new Set([
  'direct_account', 'included_in_rent', 'flat_monthly_fee', 'rubs_shared',
  'hoa_covered', 'owner_account_billback', 'not_applicable', 'confirm_in_lease',
]);

const VALID_VERIFICATION_TIERS: ReadonlySet<string> = new Set([
  'confirmed', 'standard_default', 'batch_override', 'confirm_in_lease',
]);

/** Keys that must NEVER be invented when the source listing is silent. */
export const NEVER_INVENT_UTILITY_KEYS: ReadonlySet<string> = new Set([
  'gas', 'heating_fuel', 'septic_service', 'well_water', 'valet_trash',
  'stormwater_drainage', 'rbp_tech_package', 'hoa', 'pool_maintenance',
]);

function coerceResponsibility(v: unknown): UtilityResponsibility {
  if (typeof v !== 'string') return 'n/a';
  const lower = v.toLowerCase().trim();
  if (lower === 'na' || lower === 'none' || lower === '') return 'n/a';
  if (VALID_RESPONSIBILITIES.has(lower)) return lower as UtilityResponsibility;
  return 'n/a';
}

function coerceBillingMethod(v: unknown, fallbackResp: UtilityResponsibility): UtilityBillingMethod | undefined {
  if (typeof v === 'string' && VALID_BILLING_METHODS.has(v.toLowerCase().trim())) {
    return v.toLowerCase().trim() as UtilityBillingMethod;
  }
  if (fallbackResp === 'landlord') return 'included_in_rent';
  if (fallbackResp === 'shared') return 'rubs_shared';
  if (fallbackResp === 'tenant') return 'direct_account';
  return undefined;
}

/**
 * Normalize a raw value (from JSONB or admin form) into the canonical matrix
 * shape. Always returns an entry for every standard key, defaulting missing
 * entries to `{ responsibility: 'n/a', notes: '' }`. Custom keys are preserved.
 */
export function normalizeUtilityMatrix(raw: unknown): UtilityMatrix {
  const out: UtilityMatrix = {};
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw))
    ? raw as Record<string, unknown>
    : {};

  for (const k of STANDARD_UTILITY_KEYS) {
    out[k] = { responsibility: 'n/a', notes: '' };
  }

  for (const [key, val] of Object.entries(src)) {
    if (val == null) continue;
    if (typeof val === 'string') {
      const resp = coerceResponsibility(val);
      out[key] = {
        responsibility: resp,
        notes: '',
        ...(resp !== 'n/a' ? { billing_method: coerceBillingMethod(undefined, resp) } : {}),
      };
    } else if (typeof val === 'object' && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      const resp = coerceResponsibility(obj.responsibility);
      const entry: UtilityEntry = {
        responsibility: resp,
        notes: typeof obj.notes === 'string' ? obj.notes.slice(0, 500) : '',
      };
      const bm = coerceBillingMethod(obj.billing_method, resp);
      if (bm) entry.billing_method = bm;
      if (obj.monthly_amount != null && obj.monthly_amount !== '') {
        const n = Number(obj.monthly_amount);
        if (Number.isFinite(n) && n >= 0 && n <= 10000) entry.monthly_amount = Math.round(n * 100) / 100;
      }
      if (typeof obj.verification_tier === 'string' && VALID_VERIFICATION_TIERS.has(obj.verification_tier.toLowerCase().trim())) {
        entry.verification_tier = obj.verification_tier.toLowerCase().trim() as UtilityVerificationTier;
      }
      out[key] = entry;
    }
  }

  return out;
}

/**
 * Applies honest, property-type-appropriate standard expectations ONLY for core
 * utilities that are still unassigned (`n/a` with no notes). Never invents gas,
 * propane/oil, septic, well water, HOA, pool, valet trash, or flat fees.
 */
export function applyHonestUtilityDefaults(
  rawMatrix: UtilityMatrix,
  propertyType: string | null | undefined,
): UtilityMatrix {
  const out = normalizeUtilityMatrix(rawMatrix);
  const pt = String(propertyType || 'SINGLE_FAMILY').toUpperCase().trim();
  const isUnset = (k: string) => !out[k] || (out[k].responsibility === 'n/a' && !out[k].notes);

  const setDefault = (k: string, resp: UtilityResponsibility, bm: UtilityBillingMethod, note: string) => {
    if (!isUnset(k) || NEVER_INVENT_UTILITY_KEYS.has(k)) return;
    out[k] = {
      responsibility: resp,
      billing_method: bm,
      verification_tier: 'standard_default',
      notes: note,
    };
  };

  setDefault('electric', 'tenant', 'direct_account', 'Typical expectation — confirmed in written lease.');
  setDefault('internet', 'tenant', 'direct_account', 'Optional service — tenant choice of provider.');

  if (pt === 'SINGLE_FAMILY') {
    setDefault('water', 'tenant', 'confirm_in_lease', 'Typical for single-family homes — confirmed in lease.');
    setDefault('sewer', 'tenant', 'confirm_in_lease', 'Typical for single-family homes — confirmed in lease.');
    setDefault('trash', 'tenant', 'confirm_in_lease', 'Typical for single-family homes — confirmed in lease.');
    setDefault('lawn_care', 'tenant', 'confirm_in_lease', 'Typical for single-family homes — confirmed in lease.');
    setDefault('snow_removal', 'tenant', 'confirm_in_lease', 'Typical where applicable — confirmed in lease.');
  } else if (pt === 'DUPLEX' || pt === 'TOWNHOUSE') {
    setDefault('water', 'tenant', 'confirm_in_lease', 'Confirm direct account vs. split billing in lease.');
    setDefault('sewer', 'tenant', 'confirm_in_lease', 'Confirm direct account vs. split billing in lease.');
    setDefault('trash', 'tenant', 'confirm_in_lease', 'Confirm municipal vs. owner/HOA pickup in lease.');
    setDefault('lawn_care', 'n/a', 'confirm_in_lease', 'Confirm exterior upkeep in written lease.');
  } else {
    // APARTMENT / CONDO
    setDefault('water', 'n/a', 'confirm_in_lease', 'Confirm included vs. flat fee / sub-meter in lease.');
    setDefault('sewer', 'n/a', 'confirm_in_lease', 'Confirm included vs. flat fee / sub-meter in lease.');
    setDefault('trash', 'n/a', 'confirm_in_lease', 'Confirm included vs. valet/shared fee in lease.');
  }

  return out;
}

/** True if at least one utility is set to something other than 'n/a'. */
export function hasAnyAssignedUtility(matrix: UtilityMatrix): boolean {
  for (const v of Object.values(matrix)) {
    if (v.responsibility !== 'n/a') return true;
  }
  return false;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function labelFor(key: string): string {
  return UTILITY_LABELS[key] ?? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const RESP_LABEL: Record<UtilityResponsibility, string> = {
  tenant:   'Tenant',
  landlord: 'Landlord',
  shared:   'Shared',
  'n/a':    'Confirm / N/A',
};

const BILLING_SUFFIX: Record<UtilityBillingMethod, string> = {
  direct_account:         'Direct account',
  included_in_rent:       'Included in rent',
  flat_monthly_fee:       'Flat monthly fee',
  rubs_shared:            'Shared / RUBS',
  hoa_covered:            'Covered by HOA',
  owner_account_billback: 'Owner account bill-back',
  not_applicable:         'Not applicable',
  confirm_in_lease:       'Confirm in lease',
};

function formatEntryNote(e: UtilityEntry): string {
  const parts: string[] = [];
  if (e.billing_method === 'flat_monthly_fee' && e.monthly_amount && e.monthly_amount > 0) {
    parts.push(`$${e.monthly_amount}/mo flat fee`);
  } else if (e.billing_method && e.billing_method !== 'confirm_in_lease') {
    parts.push(BILLING_SUFFIX[e.billing_method]);
  }
  if (e.notes) parts.push(e.notes);
  return parts.join(' — ');
}

/** Render matrix as an HTML table fragment for lease PDFs. */
export function renderUtilityMatrixHtml(matrix: UtilityMatrix): string {
  const rows: string[] = [];
  const customKeys = Object.keys(matrix).filter((k) => !(STANDARD_UTILITY_KEYS as readonly string[]).includes(k));
  const orderedKeys = [...STANDARD_UTILITY_KEYS, ...customKeys];

  for (const key of orderedKeys) {
    const e = matrix[key];
    if (!e) continue;
    if (e.responsibility === 'n/a' && !e.notes && !e.billing_method) continue;
    rows.push(
      `<tr>` +
        `<td style="padding:4px 8px;border:1px solid #ddd;">${escapeHtml(labelFor(key))}</td>` +
        `<td style="padding:4px 8px;border:1px solid #ddd;">${escapeHtml(RESP_LABEL[e.responsibility])}</td>` +
        `<td style="padding:4px 8px;border:1px solid #ddd;">${escapeHtml(formatEntryNote(e))}</td>` +
      `</tr>`,
    );
  }

  if (rows.length === 0) {
    return `<p style="margin:6px 0;font-style:italic;">No utility responsibilities specified — refer to the Utilities clause above.</p>`;
  }

  return (
    `<table style="border-collapse:collapse;width:100%;font-size:12px;margin:8px 0 12px;">` +
      `<thead><tr style="background:#f4f4f4;">` +
        `<th style="padding:4px 8px;border:1px solid #ddd;text-align:left;">Utility / Service</th>` +
        `<th style="padding:4px 8px;border:1px solid #ddd;text-align:left;">Paid By</th>` +
        `<th style="padding:4px 8px;border:1px solid #ddd;text-align:left;">Details</th>` +
      `</tr></thead><tbody>` +
      rows.join('') +
    `</tbody></table>`
  );
}

/** Plain-text rendering (for emails or text-mode PDFs). */
export function renderUtilityMatrixText(matrix: UtilityMatrix): string {
  const lines: string[] = [];
  const customKeys = Object.keys(matrix).filter((k) => !(STANDARD_UTILITY_KEYS as readonly string[]).includes(k));
  const orderedKeys = [...STANDARD_UTILITY_KEYS, ...customKeys];

  for (const key of orderedKeys) {
    const e = matrix[key];
    if (!e) continue;
    if (e.responsibility === 'n/a' && !e.notes && !e.billing_method) continue;
    const noteStr = formatEntryNote(e);
    const noteSuffix = noteStr ? ` — ${noteStr}` : '';
    lines.push(`  • ${labelFor(key)}: ${RESP_LABEL[e.responsibility]}${noteSuffix}`);
  }
  return lines.length ? lines.join('\n') : '  • (none specified)';
}

/** Single-line summary (e.g. for email subject lines or compact UI). */
export function getUtilityResponsibilitySummary(matrix: UtilityMatrix): string {
  const tenant: string[] = [];
  const landlord: string[] = [];
  for (const key of STANDARD_UTILITY_KEYS) {
    const r = matrix[key]?.responsibility;
    if (r === 'tenant')   tenant.push(labelFor(key));
    if (r === 'landlord') landlord.push(labelFor(key));
  }
  const parts: string[] = [];
  if (tenant.length)   parts.push(`Tenant pays: ${tenant.join(', ')}`);
  if (landlord.length) parts.push(`Included: ${landlord.join(', ')}`);
  return parts.join(' · ') || 'Utility responsibilities confirmed in lease';
}
