/**
 * AI brandmark generation via MrLogo, a sibling product, for a brand with no
 * assets/logo/brandmark.svg yet. The credentials, strongest first:
 *
 *   1. MRLOGO_SERVICE_ACCOUNT: the path to MrLogo's service-account JSON. Full
 *      auto: the brand gets its OWN MrLogo user, and the call uses its key.
 *   2. MRLOGO_API_KEY: an existing account's api.privateKey.
 *   3. LOGO_API_ID_TOKEN: a pasted Firebase ID token, last since it expires hourly.
 *
 * With none of them the assets service makes a starter logo instead (../index.js).
 */
const { randomUUID } = require('node:crypto');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { ENV_SCHEMA } = require('@omega.js/config');
const { FirestoreREST, loadServiceAccount } = require('../../../lib/firestore-rest.js');
const { createAuthAdmin } = require('../../../lib/auth-admin.js');
const { ensureProductUser } = require('../../../lib/product-create.js');
const { createPasswordResolver } = require('../../account/lib/resolve-password.js');

// MrLogo's LIVE production route (the /backend-manager path IS its
// api). Env override is a test/staging seam, not brand config.
const MRLOGO_API_URL = 'https://api.mrlogo.ai/backend-manager/logos';
const MRLOGO_URL = 'https://mrlogo.ai';

// The `.env` names of the credentials, strongest first. A row counts by its name, since the assets
// service has other secrets. The one that names a file is the account key, wherever its row stands;
// the others hold a token itself, in the order of their rows.
const MRLOGO_ROWS = ENV_SCHEMA.filter((row) => row.secret && /^(?:MR)?LOGO_/.test(row.name));
const ACCOUNT_KEY = MRLOGO_ROWS.find((row) => row.heldAt).name;
const TOKEN_KEYS = MRLOGO_ROWS.filter((row) => !row.heldAt).map((row) => row.name);
const MRLOGO_KEYS = [ACCOUNT_KEY, ...TOKEN_KEYS];

function apiUrl({ env = process.env } = {}) {
  return env.MRLOGO_API_URL || MRLOGO_API_URL;
}

/**
 * Resolve the logo API's Bearer credential down the ladder, or null when no tier
 * is configured. One Authorization header takes a privateKey and an ID token alike.
 *
 * @param {object} context - Service context: the brand's config and roots, `options.env` (default
 *   `process.env`), which the credentials are read from, and the setup's `changes`
 * @returns {Promise<{ token: string, source: string }|null>}
 * @throws {Error} When MrLogo refuses the brand's account
 */
async function resolveLogoAuth(context) {
  const { brandConfig, brandRoot, companyRoot } = context;
  const { env = process.env } = context.options || {};

  // Tier 1, operator SA: mint/reuse the brand's own product user
  if (env[ACCOUNT_KEY]) {
    const serviceAccount = loadServiceAccount(env[ACCOUNT_KEY], { brandRoot, companyRoot });
    const db = new FirestoreREST(serviceAccount);
    const authAdmin = createAuthAdmin(serviceAccount);
    const brand = brandConfig.brand || {};
    const email = brand.contact?.email;
    if (!email) {
      throw new Error(`${ACCOUNT_KEY} is set but brand.contact.email is missing: the brand's product user needs it`);
    }

    // The picture is an extra: a refused account is the caller's warning, so only a made one joins the run's list
    const changes = [];
    const account = await ensureProductUser({ ...context, changes }, {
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
    });
    if (!account) throw new Error(`MrLogo gave the brand no account: ${changes[0].reason}`);

    context.changes.push(...changes);
    const { uid } = account;

    const userDoc = await db.getDoc(`users/${uid}`);
    const privateKey = userDoc?.api?.privateKey;
    if (!privateKey) {
      throw new Error(`MrLogo user ${email} (${uid}) has no api.privateKey in its user doc`);
    }
    return { token: privateKey, source: ACCOUNT_KEY };
  }

  // Tiers 2 and 3: the value is the token itself, sent as it is
  const source = TOKEN_KEYS.find((key) => env[key]);
  return source ? { token: env[source], source } : null;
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

module.exports = { resolveLogoAuth, generateBrandmark, MRLOGO_KEYS, MRLOGO_URL };
