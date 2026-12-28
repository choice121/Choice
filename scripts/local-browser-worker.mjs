#!/usr/bin/env node
/**
 * Choice Properties — Optional Local Persistent-Profile Playwright Worker
 * =======================================================================
 * Runs on a home computer / Mac Mini using a dedicated real Chrome profile
 * logged into Zillow / Redfin / Realtor / Apartments on your residential IP.
 * Polls the exact same `pipeline.browser_companion_jobs` queue as the browser
 * extension, captures live authenticated GraphQL JSON + query hashes, extracts
 * lossless property payloads via src/extractors/shared-extractors.js, and
 * posts results back to receive-pipeline-import.
 *
 * Usage:
 *   CP_IMPORT_URL=https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/receive-pipeline-import \
 *   CP_IMPORT_SECRET=<secret> \
 *   CP_PROFILE_DIR=$HOME/.choice-browser-profile \
 *   node scripts/local-browser-worker.mjs [--once] [--headless] [--poll-ms=20000]
 *
 * Tips:
 *   - First run WITHOUT --headless to sign into your dedicated browsing account.
 *   - Cookies stay strictly inside CP_PROFILE_DIR on your local machine — never
 *     uploaded to Supabase, GitHub, or cloud scrapers.
 */

import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cpExtractors = require('../src/extractors/shared-extractors.js');

const EDGE_URL = (process.env.CP_IMPORT_URL || '').trim();
const IMPORT_SECRET = (process.env.CP_IMPORT_SECRET || '').trim();
const PROFILE_DIR = process.env.CP_PROFILE_DIR || path.join(os.homedir(), '.choice-browser-profile');
const WORKER_ID = process.env.CP_WORKER_ID || `local-pw-${os.hostname()}`.slice(0, 80);
const RUN_ONCE = process.argv.includes('--once');
const HEADLESS = process.argv.includes('--headless');
const POLL_ARG = process.argv.find((a) => a.startsWith('--poll-ms='));
const POLL_MS = Math.max(8000, Number(POLL_ARG ? POLL_ARG.split('=')[1] : 20000) || 20000);

if (!EDGE_URL || !IMPORT_SECRET) {
  console.error('Error: Set CP_IMPORT_URL and CP_IMPORT_SECRET in environment.');
  process.exit(1);
}

async function postEdge(body) {
  const res = await fetch(EDGE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-import-secret': IMPORT_SECRET,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Edge HTTP ${res.status}: ${json.error || 'unknown error'}`);
  return json;
}

async function humanPause(minMs = 2500, maxMs = 6000) {
  const delay = Math.floor(minMs + Math.random() * (maxMs - minMs));
  await new Promise((r) => setTimeout(r, delay));
}

async function processJob(context, job) {
  const page = await context.newPage();
  const capturedHashes = [];
  let capturedPropertyJson = null;

  page.on('request', (req) => {
    try {
      const u = req.url();
      if (!u.includes('/graphql')) return;
      if (u.includes('?')) {
        const qs = new URL(u).searchParams;
        const op = qs.get('operationName');
        const ext = qs.get('extensions');
        if (op && ext) {
          const sha = JSON.parse(ext)?.persistedQuery?.sha256Hash;
          if (sha && /^[a-zA-Z0-9_-]{8,160}$/.test(sha)) {
            capturedHashes.push({ portal: job.source || 'zillow', operation_name: op, query_hash: sha, endpoint_url: u.split('?')[0] });
          }
        }
      }
      const postData = req.postData();
      if (postData && postData.startsWith('{')) {
        const b = JSON.parse(postData);
        const sha = b?.extensions?.persistedQuery?.sha256Hash || b?.queryId;
        if (b?.operationName && sha && /^[a-zA-Z0-9_-]{8,160}$/.test(sha)) {
          capturedHashes.push({ portal: job.source || 'zillow', operation_name: b.operationName, query_hash: sha, endpoint_url: u.split('?')[0] });
        }
      }
    } catch (_) {}
  });

  page.on('response', async (res) => {
    try {
      const ct = String(res.headers()['content-type'] || '');
      if (!ct.includes('json')) return;
      const u = res.url();
      if (!/graphql|forrent|hdp|home\/details/i.test(u)) return;
      const json = await res.json().catch(() => null);
      const prop = json?.data?.property || json?.data?.viewer?.property || (json?.property?.zpid ? json.property : null);
      if (prop && prop.zpid && (prop.description || prop.resoFacts || prop.buildingAttributes)) {
        capturedPropertyJson = prop;
      }
    } catch (_) {}
  });

  try {
    await page.goto(job.target_url, { waitUntil: 'domcontentloaded', timeout: 35000 });
    await humanPause(3000, 5500);

    // Sync any newly observed GraphQL persisted query hashes
    const seen = new Set();
    for (const h of capturedHashes) {
      const k = `${h.portal}|${h.operation_name}|${h.query_hash}`;
      if (seen.has(k)) continue;
      seen.add(k);
      await postEdge({ action: 'upsert_portal_query_hash', ...h }).catch(() => {});
    }

    const html = await page.content();
    if (cpExtractors.isZillowBotBlockedHtml && cpExtractors.isZillowBotBlockedHtml(html)) {
      await postEdge({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: 'bot_challenge_detected_local_worker',
      });
      console.warn(`[worker] challenge detected on ${job.target_url}`);
      return;
    }

    let extracted = null;
    if (capturedPropertyJson && cpExtractors.normalizeZillowGraphqlProperty) {
      extracted = cpExtractors.normalizeZillowGraphqlProperty(capturedPropertyJson, job.target_url);
    }
    if ((!extracted || !extracted.address) && cpExtractors.extractZillowFromHtml) {
      extracted = cpExtractors.extractZillowFromHtml(html, job.target_url);
    }
    if (!extracted || !extracted.address) {
      await postEdge({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: 'could_not_extract_listing_from_browser_page',
      });
      return;
    }

    let importedOk = null;
    if (job.job_type === 'hydrate_missing_detail' || job.job_type === 'verify_dual_listed') {
      const res = await postEdge({
        ...extracted,
        batch_id: job.batch_id || undefined,
        folder_id: job.folder_id || undefined,
      });
      importedOk = Boolean(res.ok);
    }

    await postEdge({
      action: 'complete_companion_job',
      job_id: job.id,
      result_summary: {
        job_type: job.job_type,
        worker: WORKER_ID,
        monthly_rent: extracted.monthly_rent ?? null,
        source_status: extracted.source_status ?? null,
        is_dual_listed: Boolean(extracted.is_dual_listed),
        missing_detail_stage: Boolean(extracted.missing_detail_stage),
        query_hashes_captured: seen.size,
        imported_ok: importedOk,
        hydrated_at: new Date().toISOString(),
      },
    });
    console.log(`[worker] completed ${job.job_type} ${job.target_url} (rent=${extracted.monthly_rent ?? 'n/a'}, hashes=${seen.size})`);
  } catch (err) {
    await postEdge({
      action: 'fail_companion_job',
      job_id: job.id,
      error_message: String(err?.message || err).slice(0, 450),
    }).catch(() => {});
    console.error(`[worker] failed ${job.target_url}:`, err?.message || err);
  } finally {
    await page.close().catch(() => {});
  }
}

async function main() {
  const { chromium } = await import('@playwright/test');
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: HEADLESS,
    viewport: { width: 1366, height: 860 },
  });
  console.log(`[worker] started ${WORKER_ID} using profile ${PROFILE_DIR} (headless=${HEADLESS})`);

  const shutdown = async () => {
    await context.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  do {
    try {
      const claim = await postEdge({ action: 'claim_companion_job', worker_id: WORKER_ID });
      if (claim?.job) {
        await processJob(context, claim.job);
        await humanPause(4000, 8500);
        continue;
      }
    } catch (err) {
      console.error('[worker] poll error:', err?.message || err);
    }
    if (RUN_ONCE) break;
    await new Promise((r) => setTimeout(r, POLL_MS));
  } while (true);

  await context.close().catch(() => {});
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
