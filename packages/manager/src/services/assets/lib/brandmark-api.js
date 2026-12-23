/**
 * AI brandmark generation via MrLogo, a sibling product, for a brand with no
 * assets/logo/brandmark.svg yet. The credentials, strongest first:
 *
 *   1. MRLOGO_SERVICE_ACCOUNT: the path to MrLogo's service-account JSON. Full
 *      auto: the brand gets its OWN MrLogo user, and the call uses its key.
 *   2. MRLOGO_API_KEY: an existing account's api.privateKey.
 *   3. LOGO_API_ID_TOKEN: a pasted Firebase ID token, last since it expires hourly.
 *
 * With none of them the assets service skips with guidance.
 */
const { randomUUID } = require('node:crypto');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { FirestoreREST, loadServiceAccount } = require('../../../lib/firestore-rest.js');
const { createAuthAdmin } = require('../../../lib/auth-admin.js');
const { ensureProductUser } = require('../../../lib/product-create.js');
const { createPasswordResolver } = require('../../account/lib/resolve-password.js');

// MrLogo's LIVE production route (the /backend-manager path IS its
// api). Env override is a test/staging seam, not brand config.
const MRLOGO_API_URL = 'https://api.mrlogo.ai/backend-manager/logos';
const MRLOGO_URL = 'https://mrlogo.ai';

function apiUrl({ env = process.env } = {}) {
  return env.MRLOGO_API_URL || MRLOGO_API_URL;
}

/**
 * Resolve the logo API's Bearer credential down the ladder, or null when no tier
 * is configured. One Authorization header takes a privateKey and an ID token alike.
 *
 * @param {object} spec
 * @param {object} spec.brandConfig - Merged brand config
 * @param {string} spec.brandRoot - Brand root (SA paths + password channels)
 * @param {string|null} [spec.companyRoot] - The company tree, which a relative SA path is looked up in too
 * @param {function} spec.log - line logger
 * @param {object} [spec.env] - The env object the credentials are read from (default `process.env`)
 * @returns {Promise<{ token: string, source: string }|null>}
 */
async function resolveLogoAuth({ brandConfig, brandRoot, companyRoot, log, env = process.env }) {
  // Tier 1, operator SA: mint/reuse the brand's own product user
  if (env.MRLOGO_SERVICE_ACCOUNT) {
    const serviceAccount = loadServiceAccount(env.MRLOGO_SERVICE_ACCOUNT, { brandRoot, companyRoot });
    const db = new FirestoreREST(serviceAccount);
    const authAdmin = createAuthAdmin(serviceAccount);
    const brand = brandConfig.brand || {};
    const email = brand.contact?.email;
    if (!email) {
      throw new Error('MRLOGO_SERVICE_ACCOUNT is set but brand.contact.email is missing: the brand\'s product user needs it');
    }

    const { uid } = await ensureProductUser({
      db,
      authAdmin,
      email,
      resolvePassword: createPasswordResolver({
        brandRoot,
        domain: new URL(brand.url || 'https://invalid.test').hostname,
        brand,
        dryRun: false,
        env,
      }),
      log,
    });

    const userDoc = await db.getDoc(`users/${uid}`);
    const privateKey = userDoc?.api?.privateKey;
    if (!privateKey) {
      throw new Error(`MrLogo user ${email} (${uid}) has no api.privateKey in its user doc`);
    }
    return { token: privateKey, source: 'MRLOGO_SERVICE_ACCOUNT' };
  }

  // Tier 2 — an existing account's api.privateKey, used directly
  if (env.MRLOGO_API_KEY) {
    return { token: env.MRLOGO_API_KEY, source: 'MRLOGO_API_KEY' };
  }

  // Tier 3 — pasted Firebase ID token (expires hourly)
  if (env.LOGO_API_ID_TOKEN) {
    return { token: env.LOGO_API_ID_TOKEN, source: 'LOGO_API_ID_TOKEN' };
  }

  return null;
}

/**
 * Generate the brandmark via the logo API and write it to brandmarkPath. The
 * API's address is MRLOGO_API_URL when `env` (default `process.env`) names one.
 *
 * @returns {boolean} whether the SVG landed
 */
async function generateBrandmark({ brandConfig, brandmarkPath, direction, token, env }) {
  const response = await fetch(apiUrl({ env }), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      brandName: brandConfig.brand.name,
      mode: 'brandmark',
      style: 'flat',
      mood: 'professional',
      industry: brandConfig.brand.tagline || '',
      description: [brandConfig.brand.description || '', direction].filter(Boolean).join('. '),
      colors: ['#000000'],
      id: randomUUID(),
    }),
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`logo API responded ${response.status}: ${text}`);
  }

  const result = await response.json();
  const files = result.iteration?.files || {};
  const svgUrl = files.monoSvg?.url || files.colorSvg?.url;

  if (!svgUrl) {
    console.log(`    ${chalk.yellow('⚠')} No SVG in the logo API response: check the provider's logs`);
    return false;
  }

  const svgResponse = await fetch(svgUrl, { signal: AbortSignal.timeout(30000) });
  if (!svgResponse.ok) {
    throw new Error(`failed to download the SVG (${svgResponse.status})`);
  }

  jetpack.write(brandmarkPath, await svgResponse.text());
  console.log(`    ${chalk.green('✓')} Generated ${chalk.cyan('assets/logo/brandmark.svg')} via MrLogo`);
  return true;
}

module.exports = { resolveLogoAuth, generateBrandmark, MRLOGO_URL };
