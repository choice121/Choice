import { test, expect } from '@playwright/test';

const BASE_URL = (process.env.BASE_URL || 'https://choice-properties-site.pages.dev').replace(/\/$/, '');

test.describe('Household Invite Share Hub & Payment Modes', () => {
  test('apply form exposes household payment mode controls and pre-submit sync box', async ({ page }) => {
    await page.goto(`${BASE_URL}/apply/?ack=1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#householdPaymentModeCard')).toBeAttached();
    await expect(page.locator('#householdPaymentMode')).toBeAttached();
    await expect(page.locator('#feePayerRole')).toBeAttached();
    await expect(page.locator('#preSubmitSyncBox')).toBeAttached();
  });

  test('co-applicant consent supports progress bar, payment block, and handoff mode', async ({ page }) => {
    await page.goto(`${BASE_URL}/co-applicant-consent.html?handoff=1`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#consent-progress-wrap')).toBeAttached();
    await expect(page.locator('#member-payment-block')).toBeAttached();
    await expect(page.locator('#mb-pay-primary')).toBeAttached();
  });

  test('offline QR generator and Share Hub render and prompt inline confirm on mode switch', async ({ page }) => {
    await page.goto(`${BASE_URL}/apply/success.html`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      window.sessionStorage.setItem('lastSuccessSummary', JSON.stringify({
        propertyAddress: '100 Test Way, Yukon, OK 73099',
        totalFeeDue: 100,
        invitedCount: 1,
        pendingInvites: [{
          applicant_id: '00000000-0000-0000-0000-000000000001',
          name: 'Alex Tester',
          first_name: 'Alex',
          email: 'alex@example.com',
          phone: '5551234567',
          role_label: 'Co-Applicant',
          submission_method: 'invited',
          invite_url: 'https://choice-properties-site.pages.dev/co-applicant-consent.html#token=test_tok',
          open_count: 2,
          link_state: 'opened',
        }],
      }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#householdShareHubCard')).toBeVisible();
    await expect(page.locator('#shareHubPortalNote')).toBeVisible();
    await page.locator('[data-hub-qr="0"]').click();
    await expect(page.locator('[data-hub-qr-svg="0"] svg')).toBeVisible();

    await page.evaluate(() => {
      const mount = document.getElementById('householdShareHubMount');
      window.CPHouseholdShare.renderHub(mount, {
        members: [{
          applicant_id: '00000000-0000-0000-0000-000000000001',
          name: 'Alex Tester',
          first_name: 'Alex',
          email: 'alex@example.com',
          role_label: 'Co-Applicant',
          submission_method: 'invited',
          invite_url: 'https://choice-properties-site.pages.dev/co-applicant-consent.html#token=test_tok',
          open_count: 2,
          link_state: 'opened',
        }],
        propertyAddress: '100 Test Way',
        onAction: async () => ({ message: 'Switched.' }),
      });
    });
    await page.locator('[data-hub-act="switch-primary"]').click();
    await expect(page.locator('[data-hub-confirm-box="0"]')).toBeVisible();
    await page.locator('[data-hub-confirm-no="0"]').click();
    await expect(page.locator('[data-hub-confirm-box="0"]')).toBeHidden();
  });

  test('admin applications page includes household readiness filter', async ({ page }) => {
    const res = await page.request.get(`${BASE_URL}/admin/applications.html`);
    expect(res.ok()).toBeTruthy();
    const html = await res.text();
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const opts = await page.locator('#household-filter option').allTextContents();
    expect(opts).toEqual(expect.arrayContaining(['All households', 'Waiting on Household', 'Ready for Screening']));
  });
});
