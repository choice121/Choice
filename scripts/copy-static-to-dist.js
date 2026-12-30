const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');

// Keep co-applicant-consent.html 100% mirrored from apply/index.html before copying
execFileSync(process.execPath, [path.join(__dirname, 'sync-member-form.mjs')], {
  cwd: ROOT_DIR,
  stdio: 'inherit',
});

if (!fs.existsSync(DIST_DIR)) {
  fs.mkdirSync(DIST_DIR, { recursive: true });
}

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    const entries = fs.readdirSync(src);
    for (const entry of entries) {
      if (entry === 'node_modules' || entry === '.git' || entry === 'dist') continue;
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    // If destination file exists (e.g. from vite build), only copy if not dist/index.html
    if (path.resolve(dest) === path.resolve(DIST_DIR, 'index.html')) {
      return; // Keep Vite built index.html as main SPA root
    }
    fs.copyFileSync(src, dest);
  }
}

// 1. Copy directories
const dirsToCopy = [
  'admin',
  'apply',
  'landlord',
  'tenant',
  'auth',
  'components',
  'js',
  'css',
  'assets',
  'webfonts',
  '.well-known',
  '.pages-orion',
  'public',
];

dirsToCopy.forEach((dir) => {
  const src = path.join(ROOT_DIR, dir);
  const dest = path.join(DIST_DIR, dir);
  if (fs.existsSync(src)) {
    copyRecursive(src, dest);
    console.log(`✅ Copied ${dir}/ to dist/${dir}/`);
  }
});

// 2. Copy root files
const filesToCopy = [
  'index.html',
  'config.js',
  'manifest.json',
  'sw.js',
  'robots.txt',
  'sitemap.xml',
  'sitemap-pages.xml',
  '_headers',
  '_redirects',
  'about.html',
  'application-credit-policy.html',
  'fair-housing.html',
  'faq.html',
  'health.html',
  'holding-deposit-policy.html',
  'how-it-works.html',
  'how-to-apply.html',
  'landlord-platform-agreement.html',
  'lease-sign.html',
  'co-applicant-consent.html',
  'tour.html',
  'listings.html',
  'policies.html',
  'policy-changelog.html',
  'privacy.html',
  'property.html',
  'rental-application-policy.html',
  'receipt.html',
  'terms.html',
  'verify-lease.html',
  'count.html',
  'chat.html',
  'setup-credentials.html',
  '404.html',
  'extension-meta.json',
  'extension-updates.xml',
];

filesToCopy.forEach((file) => {
  const src = path.join(ROOT_DIR, file);
  const dest = path.join(DIST_DIR, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
    console.log(`✅ Copied ${file} to dist/${file}`);
  }
});

// Ensure both extension packages are at dist root for direct downloads.
for (const zipName of ['choice-properties-extension.zip', 'choice-properties-orion-extension.zip']) {
  const zipSrc = path.join(ROOT_DIR, 'public', zipName);
  if (fs.existsSync(zipSrc)) {
    fs.copyFileSync(zipSrc, path.join(DIST_DIR, zipName));
    console.log(`✅ Copied public/${zipName} to dist/${zipName}`);
  }
}

// 3. Automated deterministic ?v= cache-busting for local JS/CSS references in dist/**/*.html
const BUILD_VERSION = String(
  process.env.CF_PAGES_COMMIT_SHA ||
  process.env.GITHUB_SHA ||
  Date.now().toString(36)
).trim().slice(0, 10);

function stampHtmlAssets(dir) {
  let stampedFiles = 0;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      stampedFiles += stampHtmlAssets(full);
      continue;
    }
    if (!entry.name.endsWith('.html')) continue;
    const raw = fs.readFileSync(full, 'utf8');
    const updated = raw.replace(
      /((?:src|href)=["'])(\/(?:(?:apply|admin|tenant|landlord|auth)\/)?(?:js|css)\/[^"'?#]+\.(?:js|css))(?:\?[^"'#]*)?(["'])/gi,
      (_m, prefix, assetPath, quote) => {
        if (assetPath === '/config.js' || assetPath === '/apply/config.js') {
          return `${prefix}${assetPath}${quote}`;
        }
        return `${prefix}${assetPath}?v=${BUILD_VERSION}${quote}`;
      },
    );
    if (updated !== raw) {
      fs.writeFileSync(full, updated, 'utf8');
      stampedFiles++;
    }
  }
  return stampedFiles;
}

const stampedCount = stampHtmlAssets(DIST_DIR);
console.log(`✅ Stamped ${stampedCount} HTML file(s) with asset version ?v=${BUILD_VERSION}`);

console.log('🎉 Successfully populated dist/ with all static admin, landlord, tenant, apply, and platform resources.');
