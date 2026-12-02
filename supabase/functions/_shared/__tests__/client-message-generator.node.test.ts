import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeDynamicClientMessage,
  detectLateInstruction,
  generateAndPersistClientMessage,
  validateClientMessageCompliance,
  validateVerifiedBatchForMessage,
  type ClientMessageHistoryRecord,
  type SupabaseLikeClient,
} from '../client-message-generator.ts';

function makeValidBatchReg(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    found: true,
    batch_id: '9277',
    published_count: 5,
    magic_link_url: 'https://choice-properties-site.pages.dev/listings.html#share=NZeA-keGtcis2wBUcWmZVu33-HWVBycK-Ts1Ixy4eNc',
    share_verified: true,
    link_verified_at: '2026-12-01T12:00:00Z',
    effective_share_status: 'active',
    target_market: 'Oklahoma City, OK',
    location_summary: { cities: ['Oklahoma City'], states: ['OK'] },
    is_late_job: false,
    client_message: null,
    client_message_generated_at: null,
    verification_report: {
      verified: true,
      checks: {
        registry_found: true,
        token_hash_matches: true,
        share_status_active: true,
        share_resolve_ok: true,
        properties_clean: true,
      },
      failures: [],
    },
    ...overrides,
  };
}

test('detectLateInstruction matches standalone word "late" strictly with word boundaries', () => {
  for (const pos of ['late', 'LATE', 'Send late reply', 'late.', 'late, please apologize', 'please mark late now']) {
    assert.equal(detectLateInstruction(pos), true, `Expected true for: ${JSON.stringify(pos)}`);
  }

  for (const neg of [
    '',
    '   ',
    null,
    undefined,
    'related homes',
    'template message',
    'follow up later',
    'calculate rent',
    'update pricing',
    'latest listings',
    'translated copy',
  ]) {
    assert.equal(detectLateInstruction(neg), false, `Expected false for: ${JSON.stringify(neg)}`);
  }
});

test('validateVerifiedBatchForMessage blocks unverified, failed, malformed, or inactive shares', () => {
  assert.equal(validateVerifiedBatchForMessage(null).ok, false);
  assert.equal(validateVerifiedBatchForMessage({ found: false }).ok, false);
  assert.equal(validateVerifiedBatchForMessage(makeValidBatchReg({ published_count: 0 })).ok, false);
  assert.equal(
    validateVerifiedBatchForMessage(makeValidBatchReg({ magic_link_url: 'https://evil.example.com/#share=abc' })).ok,
    false,
  );
  assert.equal(validateVerifiedBatchForMessage(makeValidBatchReg({ share_verified: false })).ok, false);
  assert.equal(validateVerifiedBatchForMessage(makeValidBatchReg({ link_verified_at: null })).ok, false);
  assert.equal(validateVerifiedBatchForMessage(makeValidBatchReg({ effective_share_status: 'revoked' })).ok, false);
  assert.equal(
    validateVerifiedBatchForMessage(
      makeValidBatchReg({
        verification_report: {
          verified: false,
          checks: {
            registry_found: true,
            token_hash_matches: true,
            share_status_active: true,
            share_resolve_ok: false,
            properties_clean: true,
          },
          failures: ['share_resolve_failed'],
        },
      }),
    ).ok,
    false,
  );

  const okRes = validateVerifiedBatchForMessage(makeValidBatchReg());
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.failures, []);
});

test('validateClientMessageCompliance enforces policy, tone consistency, and leak prevention', () => {
  const link = 'https://choice-properties-site.pages.dev/listings.html#share=NZeA-keGtcis2wBUcWmZVu33-HWVBycK-Ts1Ixy4eNc';
  const goodNormal = composeDynamicClientMessage({
    batchId: '9277',
    magicLinkUrl: link,
    targetMarket: 'San Antonio, TX',
    propertyCount: 4,
    isLate: false,
  });
  assert.equal(
    validateClientMessageCompliance(goodNormal.message, { magicLinkUrl: link, batchId: '9277', isLate: false }).ok,
    true,
  );

  // Missing link
  assert.equal(
    validateClientMessageCompliance(goodNormal.message.replace(link, 'https://example.com'), {
      magicLinkUrl: link,
      batchId: '9277',
      isLate: false,
    }).ok,
    false,
  );

  // Leaked batch id or internal term
  assert.equal(
    validateClientMessageCompliance(`${goodNormal.message}\nBatch 9277 private_placement`, {
      magicLinkUrl: link,
      batchId: '9277',
      isLate: false,
    }).ok,
    false,
  );

  // Late apology absent when isLate=true
  assert.equal(
    validateClientMessageCompliance(goodNormal.message, {
      magicLinkUrl: link,
      batchId: '9277',
      isLate: true,
    }).ok,
    false,
  );
});

test('composeDynamicClientMessage avoids repetition across 25 sequential rolling 48h generations', () => {
  const history: ClientMessageHistoryRecord[] = [];
  const generatedMessages: string[] = [];

  for (let i = 0; i < 25; i++) {
    const isLate = i % 5 === 0;
    const batchId = String(8100 + i);
    const link = `https://choice-properties-site.pages.dev/listings.html#share=TokenBatch${batchId}AbCdEfGhIjKlMnOpQr`;

    const composed = composeDynamicClientMessage(
      {
        batchId,
        magicLinkUrl: link,
        targetMarket: i % 2 === 0 ? 'Dallas, TX' : 'Oklahoma City, OK',
        propertyCount: 3 + (i % 5),
        isLate,
      },
      history,
    );

    const compliance = validateClientMessageCompliance(composed.message, {
      magicLinkUrl: link,
      batchId,
      isLate,
    });
    assert.equal(compliance.ok, true, `Run ${i} failed compliance: ${compliance.reasons.join(', ')}`);
    assert.ok(composed.message.includes(link));
    assert.ok(composed.message.includes('PLEASE NOTE'));

    if (history.length > 0) {
      assert.ok(
        composed.similarity.maxTrigramJaccard < 0.35,
        `Run ${i} trigram Jaccard too high: ${composed.similarity.maxTrigramJaccard}`,
      );
      assert.ok(
        composed.similarity.maxSentenceOverlap < 0.68,
        `Run ${i} sentence overlap too high: ${composed.similarity.maxSentenceOverlap}`,
      );
      assert.notEqual(composed.openingSig, history[0].opening_sig, `Run ${i} repeated immediate opening`);
      assert.notEqual(composed.closingSig, history[0].closing_sig, `Run ${i} repeated immediate closing`);
      assert.notEqual(composed.structureId, history[0].structure_id, `Run ${i} repeated immediate structure`);
    }

    assert.equal(generatedMessages.includes(composed.message), false);
    generatedMessages.push(composed.message);

    history.unshift({
      batch_id: batchId,
      created_at: new Date().toISOString(),
      is_late: isLate,
      structure_id: composed.structureId,
      section_order: composed.sectionOrder,
      opening_sig: composed.openingSig,
      closing_sig: composed.closingSig,
      variant_ids: composed.variantIds,
      normalized_masked_text: composed.normalizedMaskedText,
      word_trigrams: composed.wordTrigrams,
    });
  }
});

test('generateAndPersistClientMessage enforces verification gate, failure blocking, and per-job late isolation', async () => {
  const state: {
    batches: Record<string, Record<string, unknown>>;
    history: ClientMessageHistoryRecord[];
  } = {
    batches: {
      '9100': makeValidBatchReg({ batch_id: '9100', published_count: 0, share_verified: false, link_verified_at: null }),
      '9101': makeValidBatchReg({ batch_id: '9101', share_verified: false, link_verified_at: null }),
      '9102': makeValidBatchReg({
        batch_id: '9102',
        magic_link_url: 'https://choice-properties-site.pages.dev/listings.html#share=Batch9102TokenAbCdEfGhIjKlMnOpQr',
      }),
      '9103': makeValidBatchReg({
        batch_id: '9103',
        magic_link_url: 'https://choice-properties-site.pages.dev/listings.html#share=Batch9103TokenAbCdEfGhIjKlMnOpQr',
        target_market: 'San Antonio, TX',
      }),
    },
    history: [],
  };

  const mockClient: SupabaseLikeClient = {
    rpc: async (fn: string, params: Record<string, unknown> = {}) => {
      if (fn === 'registry_get_batch') {
        const b = state.batches[String(params.p_batch_id || '')];
        return { data: b || { found: false }, error: null };
      }
      if (fn === 'client_message_get_recent_history') {
        return { data: { ok: true, history: state.history }, error: null };
      }
      if (fn === 'client_message_save_and_record') {
        const bid = String(params.p_batch_id || '');
        const b = state.batches[bid];
        if (!b || b.share_verified !== true || !b.link_verified_at) {
          return { data: { ok: false, error: 'batch_link_not_verified' }, error: null };
        }
        b.client_message = params.p_client_message;
        b.is_late_job = params.p_is_late_job;
        b.client_message_generated_at = '2026-12-01T12:05:00Z';
        state.history.unshift({
          batch_id: bid,
          created_at: new Date().toISOString(),
          is_late: Boolean(params.p_is_late_job),
          structure_id: String(params.p_structure_id || ''),
          section_order: (params.p_section_order as string[]) || [],
          opening_sig: String(params.p_opening_sig || ''),
          closing_sig: String(params.p_closing_sig || ''),
          variant_ids: (params.p_variant_ids as Record<string, string>) || {},
          normalized_masked_text: String(params.p_normalized_masked_text || ''),
          word_trigrams: (params.p_word_trigrams as string[]) || [],
        });
        return { data: { ok: true, batch_id: bid, generated_at: b.client_message_generated_at }, error: null };
      }
      return { data: null, error: { message: `Unknown RPC: ${fn}` } };
    },
  };

  // A. Skips on 0 published properties
  const resFailedPub = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9100',
  });
  assert.equal(resFailedPub.ok, false);
  assert.equal(resFailedPub.status, 'skipped_publish_failed');
  assert.equal(resFailedPub.client_message, null);

  // B. Blocks when verification fails
  const resBlocked = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9101',
    runVerificationIfNeeded: async () => ({ ok: false, verified: false }),
  });
  assert.equal(resBlocked.ok, false);
  assert.equal(resBlocked.status, 'blocked_verification_failed');
  assert.equal(resBlocked.client_message, null);

  // C. Verify-on-demand succeeds -> generates message
  const resVerifiedNow = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9101',
    runVerificationIfNeeded: async () => {
      state.batches['9101'].share_verified = true;
      state.batches['9101'].link_verified_at = '2026-12-01T12:01:00Z';
      return { ok: true, verified: true, registry: state.batches['9101'] };
    },
  });
  assert.equal(resVerifiedNow.ok, true);
  assert.equal(resVerifiedNow.status, 'generated');
  assert.ok(resVerifiedNow.client_message?.includes(String(state.batches['9101'].magic_link_url)));

  // D. Job 9102 with "late" instruction gets apology; subsequent Job 9103 with empty instruction stays strictly non-late
  const lateJob = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9102',
    publishingInstruction: 'Send this late update to the client',
  });
  assert.equal(lateJob.ok, true);
  assert.equal(lateJob.is_late_job, true);
  assert.equal(
    validateClientMessageCompliance(lateJob.client_message!, {
      magicLinkUrl: lateJob.magic_link_url!,
      batchId: '9102',
      isLate: true,
    }).ok,
    true,
  );

  const normalJob = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9103',
    publishingInstruction: '',
  });
  assert.equal(normalJob.ok, true);
  assert.equal(normalJob.is_late_job, false);
  assert.equal(
    validateClientMessageCompliance(normalJob.client_message!, {
      magicLinkUrl: normalJob.magic_link_url!,
      batchId: '9103',
      isLate: false,
    }).ok,
    true,
  );

  // E. Subsequent call reuses existing; forceRegenerate generates fresh variation
  const reused = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9103',
  });
  assert.equal(reused.status, 'reused_existing');
  assert.equal(reused.client_message, normalJob.client_message);

  const regenerated = await generateAndPersistClientMessage({
    adminClient: mockClient,
    batchId: '9103',
    forceRegenerate: true,
  });
  assert.equal(regenerated.status, 'generated');
  assert.notEqual(regenerated.client_message, normalJob.client_message);
});
