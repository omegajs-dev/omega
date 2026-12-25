/**
 * The retired `.env` keys: the `omega migrate` rule set for env names, and the
 * only code that knows an old one. The .env layer itself stays open, so running
 * code never reads these; migrate names each one and converts what it can.
 */

// The reasons more than one row gives
const AI_KEY_WHY = 'one name per AI provider: every reader takes the bare name, and a key every brand shares sits in the company .env under that same name';
const RUNNER_LOGON_WHY = 'retired: the signing runner starts in the logged-in user\'s own session, so no second account is named; delete runner-logon.json beside it';

// A row: { replacement, why, home }. `home: 'env'` is a rename inside .env; the
// default ('config') is a value that moved into omega.json5; `replacement: null`
// is a key retired outright, its line simply deleted.
const RETIRED_ENV_KEYS = {
  CHROME_EXTENSION_ID: {
    replacement: 'targets.<name>.listings.chrome.id',
    why: 'a store item id is public by design (it is in the listing URL), so it lives beside that listing in config',
  },
  FIREFOX_EXTENSION_ID: {
    replacement: 'targets.<name>.listings.firefox.id',
    why: "the AMO add-on id IS the manifest's gecko id, and config is its ONE home: the local scaffold pins the derived id there and the package task writes it into the manifest",
  },
  EDGE_PRODUCT_ID: {
    replacement: 'targets.<name>.listings.edge.id',
    why: 'a store product id is public by design (it is in the listing URL), so it lives beside that listing in config',
  },
  RECAPTCHA_SITE_KEY: {
    replacement: 'captcha.providers.recaptcha.siteKey',
    why: 'the site key is rendered into every page that carries a form, so it is public by definition; RECAPTCHA_SECRET_KEY stays in .env',
  },
  PAYPAL_CLIENT_ID: {
    replacement: 'payment.providers.paypal.clientId',
    why: 'the public half of the PayPal pair, already declared in config; the backend read it through a boot bridge that copied config into env',
  },
  CHARGEBEE_SITE: {
    replacement: 'payment.providers.chargebee.site',
    why: 'the site name is in every Chargebee URL, already declared in config; the backend read it through a boot bridge that copied config into env',
  },
  OMEGA_OPENAI_API_KEY: {
    home: 'env',
    replacement: 'OPENAI_API_KEY',
    why: AI_KEY_WHY,
  },
  BACKEND_MANAGER_OPENAI_API_KEY: {
    home: 'env',
    replacement: 'OPENAI_API_KEY',
    why: AI_KEY_WHY,
  },
  OMEGA_ANTHROPIC_API_KEY: {
    home: 'env',
    replacement: 'ANTHROPIC_API_KEY',
    why: AI_KEY_WHY,
  },
  BACKEND_MANAGER_ANTHROPIC_API_KEY: {
    home: 'env',
    replacement: 'ANTHROPIC_API_KEY',
    why: AI_KEY_WHY,
  },
  BACKEND_MANAGER_KEY: {
    home: 'env',
    replacement: 'OMEGA_ADMIN_KEY',
    why: 'the backend is @omega.js/backend: its admin key is OMEGA_ADMIN_KEY, the one name every caller sends',
  },
  BACKEND_MANAGER_WEBHOOK_KEY: {
    home: 'env',
    replacement: 'OMEGA_WEBHOOK_KEY',
    why: 'the backend is @omega.js/backend: its webhook key is OMEGA_WEBHOOK_KEY',
  },
  HCAPTCHA_SECRET: {
    replacement: null,
    why: 'retired: a backend checks reCAPTCHA only, with RECAPTCHA_SECRET_KEY, and no code of omega reads an hCaptcha secret',
  },
  WIN_RUNNER_LOGON_ACCOUNT: {
    replacement: null,
    why: RUNNER_LOGON_WHY,
  },
  WIN_RUNNER_LOGON_PASSWORD: {
    replacement: null,
    why: RUNNER_LOGON_WHY,
  },
  OMEGA_TEST_FIREBASE_ADMIN_KEY: {
    replacement: null,
    why: 'retired: desktop, extension and web test their own sign-in through a seeded persona from the backend emulator, so no suite mints a custom token from a service account any more',
  },
  OMEGA_TEST_USER_UID: {
    replacement: null,
    why: 'retired: desktop, extension and web test their own sign-in through a seeded persona from the backend emulator, and the roster names the persona, so no uid is configured anywhere',
  },
  BEM_TEST_RUNNER: {
    replacement: null,
    why: 'retired: a test lane says a test run is on with OMEGA_ENVIRONMENT=testing, which the runner sets in the child it starts, so no .env line names it',
  },
  BEM_HTTPS_PORT: {
    replacement: null,
    why: 'retired: `omega serve` sets OMEGA_HTTPS_PORT in the process it starts, and a .env line under either name would tell every process it sits behind the local https proxy',
  },
};

// A family row: { match, home, replacement, why }. `match` spells the whole key,
// and `replacement(...groups)` answers the new name.
const RETIRED_ENV_FAMILIES = [
  {
    match: /^OAUTH2_([A-Z0-9_]+)_CLIENT_(ID|SECRET)$/,
    home: 'env',
    replacement: (provider, half) => `CONNECTIONS_${provider}_CLIENT_${half}`,
    why: 'the oauth2 feature is named connections, the env family included; the backend reads only CONNECTIONS_<PROVIDER>_CLIENT_ID/_SECRET now, for every provider',
  },
];

/**
 * The row a key matches: an exact row, else a family row with its new name.
 * @param {string} key
 * @returns {{ replacement: string|null, why: string, home?: string }|null}
 */
function retiredEnvRow(key) {
  if (Object.hasOwn(RETIRED_ENV_KEYS, key)) return RETIRED_ENV_KEYS[key];

  for (const { match, replacement, ...row } of RETIRED_ENV_FAMILIES) {
    const groups = key.match(match);
    if (groups) return { ...row, replacement: replacement(...groups.slice(1)) };
  }

  return null;
}

/**
 * The retired keys a parsed `.env` layer carries, in the layer's own order.
 * Presence is the test: an empty `KEY=` line documents a key nothing reads.
 * @param {Object<string, string>} values - Parsed `.env` values.
 * @returns {Array<{ key: string, replacement: string|null, why: string, home?: string }>}
 */
function findRetiredEnvKeys(values) {
  return Object.keys(values || {})
    .map((key) => ({ key, row: retiredEnvRow(key) }))
    .filter(({ row }) => row)
    .map(({ key, row }) => ({ key, ...row }));
}

module.exports = { RETIRED_ENV_KEYS, findRetiredEnvKeys };
