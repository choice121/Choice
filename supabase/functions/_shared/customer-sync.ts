// Choice Properties — Non-Fatal Customer Profile <-> Application / Email / Tour Lifecycle Sync

export interface LifecycleSyncEvent {
  appId?: string | null;
  propertyId?: string | null;
  shareId?: string | null;
  shareToken?: string | null;
  email?: string | null;
  phone?: string | null;
  fullName?: string | null;
  curationStage?: string | null;
  appStatus?: string | null;
  feeStatus?: string | null;
  holdingStatus?: string | null;
  holdingAmount?: number | null;
  creditBalance?: number | null;
  tourStatus?: string | null;
  tourCode?: string | null;
  tourScheduledAt?: string | null;
  lastEmailType?: string | null;
  nextAction?: string | null;
}

function cleanStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function normalizePhoneE164(phone: unknown): string | null {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export async function syncCustomerLifecycle(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  event: LifecycleSyncEvent,
): Promise<{ ok: boolean; customer_id?: string | null; reason?: string }> {
  try {
    const appId = cleanStr(event.appId);
    const shareId = cleanStr(event.shareId);
    const shareToken = cleanStr(event.shareToken);
    const emailLower = cleanStr(event.email)?.toLowerCase() || null;
    const phoneE164 = normalizePhoneE164(event.phone);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cust: Record<string, any> | null = null;

    // 1. Match via existing linked_app_id (exact)
    if (appId) {
      const { data } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('linked_app_id', appId)
        .limit(1)
        .maybeSingle();
      if (data) cust = data;
    }

    // 2. Match via shareId or shareToken in client_curation_queue (exact)
    if (!cust && (shareId || shareToken)) {
      const q = supabase
        .from('client_curation_queue')
        .select('customer_id')
        .not('customer_id', 'is', null)
        .limit(1);
      const { data: qRow } = shareId
        ? await q.eq('share_id', shareId).maybeSingle()
        : await q.eq('share_token', shareToken).maybeSingle();
      if (qRow?.customer_id) {
        const { data } = await supabase
          .from('customer_profiles')
          .select('*')
          .eq('id', qRow.customer_id)
          .maybeSingle();
        if (data) cust = data;
      }
    }

    // 3. Match via exact lowercase email (never substring LIKE or unescaped wildcards)
    if (!cust && emailLower) {
      const { data: exactRow } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('email_lower', emailLower)
        .order('last_activity_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (exactRow) cust = exactRow;
    }

    // 4. Match via exact E.164 phone number (never unsafe phone_last4 collision matching)
    if (!cust && phoneE164) {
      const { data: phoneRow } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('phone_e164', phoneE164)
        .order('last_activity_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (phoneRow) cust = phoneRow;
    }

    if (!cust?.id) {
      return { ok: false, reason: 'no_matching_customer_profile' };
    }

    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = {
      last_activity_at: nowIso,
      updated_at: nowIso,
    };

    if (appId) patch.linked_app_id = appId;
    if (cleanStr(event.propertyId)) patch.linked_property_id = cleanStr(event.propertyId);
    if (emailLower && !cust.email_lower) patch.email_lower = emailLower;
    if (phoneE164 && !cust.phone_e164) patch.phone_e164 = phoneE164;
    if (cleanStr(event.fullName) && (!cust.full_name || String(cust.full_name).trim() === '')) {
      patch.full_name = cleanStr(event.fullName);
    }
    if (cleanStr(event.curationStage)) patch.curation_stage = cleanStr(event.curationStage);
    if (cleanStr(event.appStatus)) patch.application_status = cleanStr(event.appStatus);
    if (cleanStr(event.feeStatus)) patch.application_fee_status = cleanStr(event.feeStatus);
    if (cleanStr(event.holdingStatus)) patch.holding_status = cleanStr(event.holdingStatus);
    if (event.holdingAmount !== undefined && event.holdingAmount !== null && Number.isFinite(Number(event.holdingAmount))) {
      patch.holding_amount = Number(event.holdingAmount);
    }
    if (event.creditBalance !== undefined && event.creditBalance !== null && Number.isFinite(Number(event.creditBalance))) {
      patch.credit_balance = Math.max(0, Math.round(Number(event.creditBalance)));
    }
    if (cleanStr(event.tourStatus)) patch.tour_status = cleanStr(event.tourStatus);
    if (cleanStr(event.tourCode)) patch.tour_code = cleanStr(event.tourCode);
    if (event.tourScheduledAt !== undefined) patch.tour_scheduled_at = event.tourScheduledAt;
    if (cleanStr(event.lastEmailType)) {
      patch.last_email_type = cleanStr(event.lastEmailType);
      patch.last_email_at = nowIso;
    }
    if (cleanStr(event.nextAction)) patch.next_action = cleanStr(event.nextAction);

    const { error } = await supabase
      .from('customer_profiles')
      .update(patch)
      .eq('id', cust.id);

    if (error) {
      return { ok: false, customer_id: cust.id, reason: error.message };
    }
    return { ok: true, customer_id: cust.id };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
