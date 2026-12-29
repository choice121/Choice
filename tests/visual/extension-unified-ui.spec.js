const { test, expect } = require('@playwright/test');
const path = require('path');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
  'base64'
);

function zillowListingHtml(zpid, address, price, photos) {
  const nextData = {
    props: {
      pageProps: {
        componentProps: {
          gdpClientCache: JSON.stringify({
            listing: {
              property: {
                zpid,
                address: { streetAddress: address, city: 'Columbus', state: 'OH', zipcode: '43215' },
                price,
                bedrooms: 3,
                bathrooms: 2,
                livingArea: 1480,
                homeType: 'SINGLE_FAMILY',
                responsivePhotos: (photos || []).map((url) => ({ url, mixedSources: { jpeg: [{ url, width: 1024 }] } })),
                description: 'Spacious home with bright rooms and backyard.'
              }
            }
          })
        }
      }
    }
  };
  return `<!doctype html>
    <html>
      <head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${address}</title></head>
      <body>
        <main style="min-height:1400px;padding:16px"><h1>${address}</h1><p>$${price}/mo</p></main>
        <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script>
      </body>
    </html>`;
}

function zillowSearchHtml(cards) {
  const items = cards.map((c) => `
    <article data-testid="property-card" style="position:relative;width:300px;height:240px;margin:16px;border:1px solid #ccc;">
      <a data-testid="property-card-link" href="/homedetails/${c.zpid}_zpid/">${c.address}</a>
      <span data-test="property-card-price">$${c.price}/mo</span>
      <img src="${c.photo}" alt="${c.address}" width="300" height="180" />
    </article>
  `).join('\n');

  const searchState = {
    cat1: {
      searchResults: {
        listResults: cards.map((c) => ({
          zpid: c.zpid,
          detailUrl: '/homedetails/' + c.zpid + '_zpid/',
          address: c.address + ', Columbus, OH 43215',
          addressStreet: c.address,
          addressCity: 'Columbus',
          addressState: 'OH',
          addressZipcode: '43215',
          price: '$' + c.price + '/mo',
          unformattedPrice: c.price,
          beds: 2,
          baths: 1.5,
          area: 1120,
          statusType: 'FOR_RENT',
          carouselPhotos: [{ url: c.photo }, { url: c.photo2 || c.photo }]
        }))
      }
    }
  };

  return `<!doctype html>
    <html>
      <head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zillow Rentals</title></head>
      <body>
        <main style="min-height:1400px">${items}</main>
        <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { searchPageState: searchState } } })}</script>
      </body>
    </html>`;
}

async function setupCommonRoutes(page, options = {}) {
  const origin = options.origin || 'https://www.zillow.com';
  await page.route('https://photos.test.local/**', (route) => {
    if (route.request().url().includes('broken-img')) {
      return route.fulfill({ status: 404, body: 'Not found' });
    }
    return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });

  await page.route('https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/receive-pipeline-import**', async (route) => {
    const corsHeaders = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-import-secret'
    };
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders });
    }
    const url = route.request().url();
    if (url.includes('action=list_folders')) {
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          folders: [{ id: 'folder-1', name: '4821', batch_id: '4821', is_disposable_batch: true, icon: '📦' }]
        })
      });
    }
    if (url.includes('action=check_listing')) {
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, exists: false, active_on_site: false })
      });
    }
    if (url.includes('action=list_prohibited_profiles')) {
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, profiles: [] })
      });
    }
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() || {};
      if (body.action === 'check_listings_batch') {
        return route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, results: {} })
        });
      }
      if (options.onSave) options.onSave(body);
      return route.fulfill({
        status: 200,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, id: 'pipe-uuid-1234', folder: { batch_id: '4821', name: '4821', is_disposable_batch: true, folder_id: 'folder-1', serial: 1 } })
      });
    }
    return route.fulfill({ status: 200, headers: corsHeaders, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
}

test('Unsupported pages do not mount Property Saver or Search HUD', async ({ page }) => {
  await page.route('https://example.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><html><body><main>Regular article page</main></body></html>'
  }));
  await page.goto('https://example.com/article');
  await page.addStyleTag({ path: 'chrome-extension/content.css' });
  await page.addScriptTag({ path: 'chrome-extension/config.js' });
  await page.addScriptTag({ path: 'chrome-extension/shared-extractors.js' });
  await page.addScriptTag({ path: 'chrome-extension/card-engine.js' });
  await page.addScriptTag({ path: 'chrome-extension/content.js' });

  await expect(page.locator('#cp-widget-container')).toHaveCount(0);
  await expect(page.locator('#cp-search-hud')).toHaveCount(0);
});

test('Desktop Chrome detail page: idle dock, Property Saver, Watermark Sniper corner zoom, flagging & error recovery', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const saved = [];
  await setupCommonRoutes(page, { onSave: (p) => saved.push(p) });

  const photos = [
    'https://photos.test.local/photo-1.png',
    'https://photos.test.local/broken-img.png',
    'https://photos.test.local/photo-3.png'
  ];
  await page.route('https://www.zillow.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: zillowListingHtml('990011', '742 Evergreen Terrace', 2100, photos)
  }));

  await page.goto('https://www.zillow.com/homedetails/742-Evergreen-Terrace/990011_zpid/');
  await page.addStyleTag({ path: 'chrome-extension/content.css' });
  await page.addScriptTag({ path: 'chrome-extension/config.js' });
  await page.addScriptTag({ path: 'chrome-extension/shared-extractors.js' });
  await page.addScriptTag({ path: 'chrome-extension/card-engine.js' });
  await page.addScriptTag({ path: 'chrome-extension/content.js' });

  const widget = page.locator('#cp-widget-container');
  await expect(widget).toBeVisible();
  await expect(widget).toHaveClass(/cp-minimized/);

  // Direct launch of Watermark Sniper from idle dock crosshair without opening Saver first
  await page.locator('#cp-mini-sniper-btn').click();
  await expect(widget).not.toHaveClass(/cp-minimized/);
  await expect(page.locator('#cp-sniper-pane')).toHaveClass(/cp-pane-active/);
  await expect(page.locator('#cp-sniper-counter')).toHaveText('1 / 3');

  // Cycle corner zoom Fit -> TL 2×
  const zoomBtn = page.locator('#cp-sniper-zoom-btn');
  await expect(zoomBtn).toHaveText('Fit');
  await zoomBtn.click();
  await expect(zoomBtn).toHaveText('TL 2×');
  await expect(page.locator('#cp-sniper-img')).toHaveClass(/cp-zoom-tl/);

  // Flag photo & verify badge + mini icon highlight
  await page.locator('#cp-sniper-flag-btn').click();
  await expect(page.locator('#cp-sniper-flag-btn')).toHaveText('Flagged ✓');
  await expect(page.locator('#cp-sniper-tab-badge')).toHaveText('1');
  await expect(page.locator('#cp-mini-sniper-btn')).toHaveClass(/cp-has-flags/);

  // Broken image recovery + Next Photo
  await page.locator('#cp-sniper-next').click();
  await expect(page.locator('#cp-sniper-counter')).toHaveText('2 / 3');
  await expect(page.locator('#cp-sniper-stage-msg')).toHaveClass(/cp-open/);
  await page.locator('#cp-sniper-skip-btn').click();
  await expect(page.locator('#cp-sniper-counter')).toHaveText('3 / 3');

  // Switch to Saver tab & save listing
  await page.locator('#cp-tab-saver').click();
  await expect(page.locator('#cp-saver-pane')).toHaveClass(/cp-pane-active/);
  await page.locator('#cp-btn-save').click();
  await expect(page.locator('#cp-success-box')).toBeVisible();
  expect(saved).toHaveLength(1);
  expect(saved[0].application_fee).toBe(50);

  // Switch back to Sniper and confirm Choice Sniper deep-link updates with pipeline property_id or batch
  await page.locator('#cp-tab-sniper').click();
  const sniperHref = await page.locator('#cp-sniper-open-btn').getAttribute('href');
  expect(sniperHref).toContain('admin/watermark-sniper.html');

  // Escape collapses cleanly back to minimal dock
  await page.keyboard.press('Escape');
  await expect(widget).toHaveClass(/cp-minimized/);

  // Verify no clipping at 1024x768
  await page.setViewportSize({ width: 1024, height: 768 });
  const box = await widget.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1024);
});

test('iPhone Orion mobile search & HUD: idle dock <= 15% height, >= 44px touch targets, card Watermark Sniper', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile'
    });
  });

  await setupCommonRoutes(page);
  await page.route('https://www.zillow.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: zillowSearchHtml([
      {
        zpid: '555111',
        address: '410 Oak Ave',
        price: 1650,
        photo: 'https://photos.test.local/card-1.png',
        photo2: 'https://photos.test.local/card-1b.png'
      },
      {
        zpid: '555222',
        address: '822 Pine St',
        price: 1925,
        photo: 'https://photos.test.local/card-2.png'
      }
    ])
  }));

  await page.goto('https://www.zillow.com/columbus-oh/rentals/');
  await page.addScriptTag({ path: '.pages-orion/config.js' });
  await page.addScriptTag({ path: '.pages-orion/shared-extractors.js' });
  await page.addScriptTag({ path: '.pages-orion/card-engine.js' });
  await page.addScriptTag({ path: '.pages-orion/live-content.js' });

  const hud = page.locator('#cp-search-hud');
  await expect(hud).toBeVisible();
  await expect(hud).toHaveClass(/cp-hud-minimized/);
  await expect(page.locator('.cp-hud-dot')).toHaveCount(0);

  const idleBox = await hud.boundingBox();
  expect(idleBox.height).toBeLessThanOrEqual(Math.round(844 * 0.15));

  const miniSaveBox = await page.locator('#cp-hud-mini-save').boundingBox();
  const miniSniperBox = await page.locator('#cp-hud-mini-sniper').boundingBox();
  expect(miniSaveBox.height).toBeGreaterThanOrEqual(44);
  expect(miniSniperBox.height).toBeGreaterThanOrEqual(44);

  // Open Watermark Sniper directly from search HUD mini bar
  await page.locator('#cp-hud-mini-sniper').click();
  await expect(hud).not.toHaveClass(/cp-hud-minimized/);
  await expect(page.locator('#cp-hud-sniper-pane')).toHaveClass(/cp-pane-active/);
  await expect(page.locator('#cp-hud-sniper-listing option')).toHaveCount(2);
  await expect(page.locator('#cp-hud-sniper-counter')).toHaveText('1 / 2');

  await page.locator('#cp-hud-sniper-flag-btn').click();
  await expect(page.locator('#cp-hud-sniper-flag-btn')).toHaveText('Flagged ✓');
  await expect(page.locator('#cp-hud-sniper-badge')).toHaveText('1');

  const sheetBox = await hud.boundingBox();
  expect(sheetBox.x).toBeGreaterThanOrEqual(0);
  expect(sheetBox.x + sheetBox.width).toBeLessThanOrEqual(390);
});

test('Chrome & Orion popup pages render streamlined Property Saver & Watermark Sniper launchers cleanly', async ({ page }) => {
  const chromePopupUrl = 'file://' + path.resolve('chrome-extension/popup.html');
  await page.goto(chromePopupUrl);
  await expect(page.locator('#btn-open-sniper')).toBeVisible();
  await expect(page.locator('#sniper-workspace-link')).toHaveAttribute('href', /watermark-sniper\.html/);

  const orionPopupUrl = 'file://' + path.resolve('.pages-orion/popup.html');
  await page.setViewportSize({ width: 320, height: 560 });
  await page.goto(orionPopupUrl);
  const sniperBtnBox = await page.locator('#btn-open-sniper').boundingBox();
  expect(sniperBtnBox.height).toBeGreaterThanOrEqual(44);
});
