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

function extractLast4(phone: unknown): string | null {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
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
    const email = cleanStr(event.email)?.toLowerCase() || null;
    const last4 = extractLast4(event.phone);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let cust: Record<string, any> | null = null;

    // 1. Match via existing linked_app_id
    if (appId) {
      const { data } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('linked_app_id', appId)
        .limit(1)
        .maybeSingle();
      if (data) cust = data;
    }

    // 2. Match via shareId or shareToken in client_curation_queue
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

    // 3. Match via email in contact_info
    if (!cust && email) {
      const { data } = await supabase
        .from('customer_profiles')
        .select('*')
        .ilike('contact_info', `%${email}%`)
        .order('last_activity_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) cust = data;
    }

    // 4. Match via phone_last4 (only if unique recent match)
    if (!cust && last4) {
      const { data: rows } = await supabase
        .from('customer_profiles')
        .select('*')
        .eq('phone_last4', last4)
        .order('last_activity_at', { ascending: false })
        .limit(2);
      if (Array.isArray(rows) && rows.length === 1) {
        cust = rows[0];
      }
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

    // Sync existing JSONB `data` mirror cleanly if `data` object exists
    if (cust.data && typeof cust.data === 'object') {
      const nextData = { ...(cust.data as Record<string, unknown>) };
      if (patch.application_status) nextData.application_status = patch.application_status;
      if (patch.application_fee_status) nextData.application_fee_status = patch.application_fee_status;
      if (patch.holding_status) nextData.holding_status = patch.holding_status;
      if (patch.tour_status) nextData.tour_status = patch.tour_status;
      if (patch.linked_app_id) nextData.linked_app_id = patch.linked_app_id;
      nextData.updated_at = nowIso;
      patch.data = nextData;
    }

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
