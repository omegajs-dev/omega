/**
 * The env schema: pure data, the one inventory of the env keys OMEGA needs, one
 * entry per key (who owns it, who reads it, mint or paste, when, how it travels):
 *
 *   { name: 'RECAPTCHA_SECRET_KEY', owner: 'captcha', targets: ['backend'],
 *     group: 'captcha', secret: true, delivery: { backend: 'env' },
 *     requiredWhen: holds('captcha.providers.recaptcha.siteKey'),
 *     askedWhen: asks({ captcha: SERVICE_SWITCHES.captcha }), label, url, hint, description }
 * `answerLevel: 'company'` has one paste serve every brand of a company; without it the key is
 * the brand's. A row can also be a file omega keeps (`heldAt`) or a sign-in (`signIn`), and rows
 * of one kind sit in env-schema-*.js. Every field: docs/shared/config.md § The env schema.
 */
const { randomBytes, randomUUID } = require('node:crypto');
const { SERVICE_SWITCHES, holds, onUnlessOff, chosen, hasTarget, ships, realProject, all, asks } = require('./env-when.js');
const { ENV_GROUPS, envFileGroups } = require('./env-groups.js');
const { BACKEND, DOMAIN_ON, ACCOUNT_KEYS, SERVICE_ACCOUNT_KEYS, SIGN_INS } = require('./env-schema-accounts.js');
const { APPLE_SIGNING, APPLE_FILE_KEYS } = require('./env-schema-apple.js');
const { WINDOWS_SIGNING_KEYS } = require('./env-schema-windows.js');
const { STORE_KEYS } = require('./env-schema-stores.js');

// The three ways a key reaches a target (docs/shared/config.md § The env schema).
const DELIVERY_MODES = ['env', 'ci', 'bake'];

// The asks several keys share, each stated once. A demo project is local only, so the
// cloud service never asks there; the other Google services ask on their own switches
const GOOGLE_ASKS = asks({
  cloud: all(SERVICE_SWITCHES.cloud, realProject()),
  analytics: all(SERVICE_SWITCHES.analytics, holds('analytics.providers.google.propertyId')),
  search: SERVICE_SWITCHES.search,
  advertising: holds('advertising.providers.adsense.client'),
});
const APPLE_ASK = asks({ certificates: all(SERVICE_SWITCHES.certificates, hasTarget('desktop', 'mobile')) });
const GA4_STREAM = holds('analytics.providers.google.id');

const ENV_SCHEMA = [
  // ── omega — the keys OMEGA mints for itself ──────────────────────────────
  {
    name:        'OMEGA_ADMIN_KEY',
    owner:       'workspace',
    targets:     ['backend'],
    group:       'omega',
    generated:   () => randomBytes(32).toString('base64url'),
    secret:      true,
    required:    true,
    delivery:    { backend: 'env' },
    label:       'Omega admin key',
    url:         null,
    description: 'Grants admin on the brand backend: the header every privileged call carries, and the seed the connection state cipher derives from.',
  },
  {
    name:        'OMEGA_WEBHOOK_KEY',
    owner:       'workspace',
    targets:     ['backend'],
    group:       'omega',
    generated:   () => randomBytes(32).toString('base64url'),
    secret:      true,
    required:    true,
    delivery:    { backend: 'env' },
    label:       'Omega webhook key',
    url:         null,
    description: 'Authenticates third-party webhook deliveries (payments, marketing) — the `key` query parameter every webhook route compares.',
  },
  {
    name:        'OMEGA_NAMESPACE',
    owner:       'workspace',
    targets:     ['backend'],
    group:       'omega',
    generated:   () => randomUUID(),
    secret:      true,
    required:    true,
    delivery:    { backend: 'env' },
    description: "The brand's UUID namespace — every deterministic id the backend mints (uuid route, analytics client ids) derives from it.",
  },
  {
    name:        'UNSUBSCRIBE_HMAC_KEY',
    owner:       'workspace',
    targets:     ['backend'],
    group:       'omega',
    generated:   () => randomBytes(32).toString('hex'),
    secret:      true,
    required:    true,
    delivery:    { backend: 'env' },
    description: 'Signs the unsubscribe link in every email the backend sends, and verifies the signature when a recipient follows one.',
  },

  // ── the OMEGA license — issued by omegajs.dev, pasted by a human ─────────
  {
    name:        'OMEGA_LICENSE_KEY',
    owner:       'workspace',
    targets:     ['web', 'backend', 'desktop', 'extension'],
    group:       'license',
    secret:      true,
    required:    false,
    delivery:    { web: 'ci', backend: 'ci', desktop: 'ci', extension: 'ci' },
    description: 'The omegajs.dev account API key that licenses this brand: a deploy checks it with the omega backend and bakes the verdict into the artifact, payments live and no omega attribution, or payments gated and attribution shown. It travels CLI → server at deploy time ONLY: every delivery is `ci`, on all four targets, because every deploy now runs on a runner (the backend included, whose `omega deploy --direct` step reads the key out of the workflow env and would otherwise stamp every CI deploy `keyless`). It never bakes, and `ci` is what keeps it out of every backend `.env`: the workflow writes only `env` deliveries, and the stage strips the runner-only keys out of the composed values, so it can never land in the .env the functions artifact ships with.',
  },

  // ── third-party credentials, by owning service ───────────────────────────
  ACCOUNT_KEYS.GH_TOKEN,
  ACCOUNT_KEYS.CLOUDFLARE_TOKEN,
  {
    name:        'NAMECHEAP_USERNAME',
    owner:       'domain',
    answerLevel: 'company',
    targets:     [],
    group:       'namecheap',
    secret:      false,
    required:    false,
    askedWhen:   asks({ domain: all(DOMAIN_ON, chosen('domain.providers', 'namecheap')) }),
    label:       'Namecheap account username',
    url:         'https://ap.www.namecheap.com/settings/tools/apiaccess/',
    hint:        'The account the domain is registered under (the same page enables API access)',
    description: 'Namecheap account the domain service registers and configures domains through.',
  },
  {
    name:        'NAMECHEAP_API_KEY',
    owner:       'domain',
    answerLevel: 'company',
    targets:     [],
    group:       'namecheap',
    secret:      true,
    required:    false,
    askedWhen:   asks({ domain: all(DOMAIN_ON, chosen('domain.providers', 'namecheap')) }),
    label:       'Namecheap API key',
    url:         'https://ap.www.namecheap.com/settings/tools/apiaccess/',
    hint:        'Toggle API Access on, then whitelist this machine\'s IP on the same page',
    description: 'Namecheap API key paired with NAMECHEAP_USERNAME (the API also allowlists the calling IP).',
  },
  {
    name:        'GOOGLE_CLIENT_ID',
    owner:       'cloud',
    answerLevel: 'company',
    targets:     [],
    group:       'google-oauth',
    secret:      false,
    required:    false,
    askedWhen:   GOOGLE_ASKS,
    label:       'Google OAuth client ID',
    url:         'https://console.cloud.google.com/apis/credentials',
    hint:        'A Desktop-app OAuth client: the one Google identity every service shares',
    description: 'OAuth client the manager authenticates Google APIs with (cloud, analytics, search, advertising services).',
  },
  {
    name:        'GOOGLE_CLIENT_SECRET',
    owner:       'cloud',
    answerLevel: 'company',
    targets:     [],
    group:       'google-oauth',
    secret:      true,
    required:    false,
    askedWhen:   GOOGLE_ASKS,
    label:       'Google OAuth client secret',
    url:         'https://console.cloud.google.com/apis/credentials',
    description: 'Secret half of GOOGLE_CLIENT_ID.',
  },
  {
    name:        'RECAPTCHA_SECRET_KEY',
    owner:       'captcha',
    targets:     ['backend'],
    group:       'captcha',
    secret:      true,
    required:    false,
    requiredWhen: holds('captcha.providers.recaptcha.siteKey'),
    askedWhen:   asks({ captcha: all(BACKEND, SERVICE_SWITCHES.captcha) }),
    delivery:    { backend: 'env' },
    label:       'reCAPTCHA secret key',
    url:         'https://console.cloud.google.com/security/recaptcha',
    hint:        'Create a classic key in the brand\'s OWN GCP project (never a shared company key); its SITE half lands in config',
    description: 'Secret half of the reCAPTCHA pair — the backend verifies submitted tokens with it.',
  },
  ACCOUNT_KEYS.META_ACCESS_TOKEN,
  {
    name:        'TIKTOK_ACCESS_TOKEN',
    owner:       'analytics',
    targets:     ['backend'],
    group:       'pixels',
    secret:      true,
    required:    false,
    askedWhen:   asks({ analytics: all(BACKEND, SERVICE_SWITCHES.analytics, onUnlessOff('analytics.providers.tiktok')) }),
    delivery:    { backend: 'env' },
    label:       'TikTok Events API access token',
    url:         null,
    hint:        'Minted by the portal authorization the analytics setup walks: the app secret is only needed at mint time, so there is no page to paste this from',
    description: 'TikTok Business token: creates the pixel on the advertiser account and signs the events the backend sends.',
  },
  ACCOUNT_KEYS.SENTRY_AUTH_TOKEN,
  ACCOUNT_KEYS.SENDGRID_API_KEY,
  ACCOUNT_KEYS.BEEHIIV_API_KEY,
  {
    name:        'STRIPE_SECRET_KEY',
    owner:       'payment',
    targets:     ['backend'],
    group:       'payment',
    secret:      true,
    required:    false,
    askedWhen:   asks({ payment: all(BACKEND, SERVICE_SWITCHES.payment, onUnlessOff('payment.providers.stripe')) }),
    delivery:    { backend: 'env' },
    label:       'Stripe secret key',
    url:         'https://dashboard.stripe.com/apikeys',
    hint:        'Developers, then API keys, on the BRAND\'s Stripe account (sk_live_... or sk_test_...)',
    description: 'Stripe secret key — the backend creates checkout sessions, subscriptions, and refunds with it.',
  },
  {
    name:        'PAYPAL_CLIENT_SECRET',
    owner:       'payment',
    targets:     ['backend'],
    group:       'payment',
    secret:      true,
    required:    false,
    askedWhen:   asks({ payment: all(BACKEND, SERVICE_SWITCHES.payment, onUnlessOff('payment.providers.paypal')) }),
    delivery:    { backend: 'env' },
    label:       'PayPal client secret',
    url:         'https://developer.paypal.com/dashboard/applications',
    hint:        'The secret half of the brand\'s REST API app (its client id is public and lives in omega.json5)',
    description: 'Secret half of the PayPal app credentials (the client id is public and lives in omega.json5).',
  },
  {
    name:        'CHARGEBEE_API_KEY',
    owner:       'payment',
    targets:     ['backend'],
    group:       'payment',
    secret:      true,
    required:    false,
    askedWhen:   asks({ payment: all(BACKEND, SERVICE_SWITCHES.payment, onUnlessOff('payment.providers.chargebee')) }),
    delivery:    { backend: 'env' },
    label:       'Chargebee API key',
    url:         'https://app.chargebee.com/',
    hint:        'Settings, then API keys, on the brand\'s Chargebee site (the site name is public and lives in omega.json5)',
    description: 'Chargebee API key for the brand site (the site name is public and lives in omega.json5).',
  },
  {
    name:        'COINBASE_COMMERCE_API_KEY',
    owner:       'payment',
    targets:     ['backend'],
    group:       'payment',
    secret:      true,
    required:    false,
    // The key is the whole credential, so only an explicit ON asks; its own
    // switch is named too, because that is what Disable turns off
    askedWhen:   asks({ payment: all(BACKEND, SERVICE_SWITCHES.payment, onUnlessOff('payment.providers.coinbase.enabled'), holds('payment.providers.coinbase.enabled')) }),
    delivery:    { backend: 'env' },
    label:       'Coinbase Commerce API key',
    url:         'https://commerce.coinbase.com/settings/security',
    hint:        'Settings, then Security, then API keys, on the brand\'s Coinbase Commerce account (this key is the whole credential: there is no public half)',
    description: 'Coinbase Commerce API key — the backend creates hosted crypto charges with it. The provider has no public half at all, so payment.providers.coinbase carries only its `enabled` switch.',
  },
  ...SERVICE_ACCOUNT_KEYS,
  {
    name:        'APPLE_API_ISSUER',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    askedWhen:   APPLE_ASK,
    delivery:    { desktop: 'ci' },
    label:       'App Store Connect issuer ID',
    url:         'https://appstoreconnect.apple.com/access/api',
    hint:        'Users and Access, then Integrations: the issuer ID sits above the key list',
    description: 'App Store Connect API issuer id: notarization of the desktop build. Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
  {
    name:        'APPLE_API_KEY_ID',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    askedWhen:   APPLE_ASK,
    delivery:    { desktop: 'ci' },
    label:       'App Store Connect API key ID',
    url:         'https://appstoreconnect.apple.com/access/api',
    hint:        'The key you download as AuthKey_<id>.p8; the id is the filename',
    description: 'App Store Connect API key id: also names the .p8 file the certificates service places (AuthKey_<id>.p8). Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
  {
    name:        'APPLE_TEAM_ID',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'apple',
    secret:      false,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    askedWhen:   APPLE_ASK,
    delivery:    { desktop: 'ci' },
    label:       'Apple Developer team ID',
    url:         'https://developer.apple.com/account',
    hint:        'Membership details shows the 10-character Team ID',
    description: 'Apple Developer team id the desktop build signs under. Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.',
  },
  ...APPLE_FILE_KEYS,

  // ── desktop-publishing — the Windows + Linux halves of a desktop release ──
  ...WINDOWS_SIGNING_KEYS,
  {
    name:        'SNAPCRAFT_STORE_CREDENTIALS',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'desktop-publishing',
    secret:      true,
    required:    false,
    requiredWhen: ships('linux', 'snap'),
    delivery:    { desktop: 'ci' },
    label:       'Snap Store credentials',
    url:         'https://snapcraft.io/account',
    hint:        'Log in, then run `snapcraft export-login -` locally and paste the whole blob it prints',
    description: 'Snap Store credentials blob (`snapcraft export-login -`): the snap login a Linux package or release refuses without, and the one the publishing walk registers the snap name (brand.id) with. Required when a desktop target ships the snap format, which is on by default: `false` at platforms.linux.formats.snap turns it off.',
  },

  // ── extension-stores: one credential set per browser store, its own file ──
  ...STORE_KEYS,

  // No test-lane credentials live here: web, desktop and extension each sign
  // in as a persona the backend emulator seeds, so a suite never asks a brand
  // for a key. The retired pair's rows are @omega.js/manager's migrate table.

  {
    name:        'OMEGA_FONTAWESOME_ROOT',
    owner:       'assets',
    targets:     ['web', 'desktop', 'extension'],
    group:       'fontawesome',
    secret:      false,
    required:    false,
    delivery:    { web: 'ci', desktop: 'ci', extension: 'ci' },
    machineLocal: true,
    description: "Filesystem path to the developer's local Font Awesome Pro package — machine-local, so it never travels to CI (the free set is the fallthrough).",
  },

  // ── backend service keys ─────────────────────────────────────────────────
  // ONE key per AI provider:
  // the OMEGA_-prefixed twins are gone. A company-wide key is the COMPANY
  // layer of the .env cascade under the SAME name — never a second key name.
  {
    name:        'OPENAI_API_KEY',
    owner:       'backend',
    targets:     ['web', 'backend', 'extension'],
    group:       'backend-services',
    secret:      true,
    required:    false,
    askedWhen:   asks({ ai: SERVICE_SWITCHES.ai }),
    delivery:    { web: 'env', backend: 'env', extension: 'env' },
    label:       'OpenAI API key',
    url:         'https://platform.openai.com/api-keys',
    hint:        'A secret key on the account that should be billed for the brand\'s OpenAI calls',
    description: 'The OpenAI key wherever the backend calls OpenAI, and what the shared translation engine needs when translation.providers names chatgpt (the default "claude" provider needs none): the brand .env wins, a company .env serves every brand that sets none. Every delivery is `env`, the composed .env on the developer\'s own machine, because translation runs locally by default and CI reads the committed cache: no workflow line delivers this key to a runner.',
  },
  {
    name:        'ANTHROPIC_API_KEY',
    owner:       'backend',
    targets:     ['backend'],
    group:       'backend-services',
    secret:      true,
    required:    false,
    askedWhen:   asks({ ai: all(BACKEND, SERVICE_SWITCHES.ai) }),
    delivery:    { backend: 'env' },
    label:       'Anthropic API key',
    url:         'https://console.anthropic.com/settings/keys',
    hint:        'A workspace API key (the Claude Code subscription login is a separate thing and needs no key)',
    description: 'The Anthropic key wherever the backend calls Anthropic — the brand .env wins, a company .env serves every brand that sets none.',
  },
  {
    name:        'NEVERBOUNCE_API_KEY',
    owner:       'backend',
    targets:     ['backend'],
    group:       'backend-services',
    secret:      true,
    required:    false,
    delivery:    { backend: 'env' },
    description: 'NeverBounce API key — the first-choice email-validation provider on signup and marketing sync.',
  },
  {
    name:        'ZEROBOUNCE_API_KEY',
    owner:       'backend',
    targets:     ['backend'],
    group:       'backend-services',
    secret:      true,
    required:    false,
    delivery:    { backend: 'env' },
    description: 'ZeroBounce API key — the email-validation provider used when NeverBounce is unset.',
  },
  {
    match:       /^CONNECTIONS_[A-Z0-9_]+_CLIENT_(ID|SECRET)$/,
    owner:       'backend',
    targets:     ['backend'],
    group:       'backend-services',
    secret:      true,
    required:    false,
    delivery:    { backend: 'env' },
    description: "Per-provider OAuth client credentials for the backend's user-connection routes (CONNECTIONS_<PROVIDER>_CLIENT_ID / _CLIENT_SECRET) — pasted into the brand .env from each provider's console; the provider set is open, so the family is a pattern.",
  },

  // ── machine-owned: written by a service on its first real run ────────────
  {
    name:        'ACCOUNT_PASSWORD_SEED',
    owner:       'account',
    targets:     [],
    group:       'machine',
    secret:      true,
    required:    false,
    description: 'Seed the account service derives every brand-owned account password from — generated on the first run that needs one.',
  },
  {
    name:        'CSC_KEY_PASSWORD',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'machine',
    secret:      true,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    delivery:    { desktop: 'ci' },
    description: "Password of the desktop signing certificate the certificates service created; electron-builder reads it at package time. Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.",
  },
  {
    name:        'VAPID_PRIVATE_KEY',
    owner:       'cloud',
    targets:     [],
    group:       'machine',
    secret:      true,
    required:    false,
    description: 'Private half of the Web Push key pair — the Firebase console shows it once, so the cloud service persists it here (the public half lives in omega.json5).',
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_WEB',
    owner:       'analytics',
    targets:     ['web'],
    group:       'machine',
    secret:      true,
    required:    false,
    // No delivery and no requiredWhen: a page reports through its own Google tag, so no web code reads this key.
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the web target's GA4 stream: the analytics service keeps it in the brand .env, and it is sent nowhere, because a web page reports through its own Google tag.",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_BACKEND',
    owner:       'analytics',
    targets:     ['backend'],
    group:       'machine',
    secret:      true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { backend: 'env' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the backend target's GA4 stream — delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_DESKTOP',
    owner:       'analytics',
    targets:     ['desktop'],
    group:       'machine',
    secret:      true,
    publicAtRest: true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { desktop: 'bake' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the desktop target's GA4 stream — delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_EXTENSION',
    owner:       'analytics',
    targets:     ['extension'],
    group:       'machine',
    secret:      true,
    publicAtRest: true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { extension: 'bake' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the extension target's GA4 stream — delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_MOBILE',
    owner:       'analytics',
    targets:     ['mobile'],
    group:       'machine',
    secret:      true,
    required:    false,
    // No requiredWhen: MAM is parked (hard rule 4) — nothing mints, delivers or reads this key, so a rule here could only warn forever.
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the mobile target's GA4 stream — delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },

  // ── runtime-resolved: never hand-written into a brand .env ───────────────
  {
    name:        'GOOGLE_ANALYTICS_SECRET',
    owner:       'analytics',
    targets:     ['web', 'backend', 'desktop', 'extension'],
    group:       'runtime',
    secret:      true,
    required:    false,
    description: "A target's own Measurement Protocol secret — the delivery renames the brand-level GOOGLE_ANALYTICS_SECRET_<TARGET> to this name (deliverAs), so it is never composed from a brand key of the same name.",
  },
  {
    name:        'OMEGA_LICENSE_STATUS',
    owner:       'workspace',
    targets:     ['backend'],
    group:       'runtime',
    secret:      false,
    required:    false,
    description: "The deploy-time license verdict, written into dist/.env by the backend deploy itself — `licensed` or `keyless`. It is COMPUTED, never supplied: the runtime group renders no brand .env line, so nothing composes one down from the brand layer. The payment provider libraries refuse live processing on `keyless`; absent (every local lane, the emulator, a test) is today's behavior exactly.",
  },
  {
    name:        'CLAUDE_CODE_OAUTH_TOKEN',
    owner:       'backend',
    targets:     ['backend'],
    group:       'runtime',
    secret:      true,
    required:    false,
    description: "Developer tooling credential (`claude setup-token`) the claude-code AI provider falls back to: deliberately never composed into a brand's target .env.",
  },

  // ── kept: a sign-in, or a file at the place its row says ─────────────────
  ...SIGN_INS,
];

/**
 * The entry that governs a name: an exact match first, then the dynamic families'
 * patterns. Undefined for a name the schema does not know, which is the CONSUMER's own
 * key. The optional `schema` lets a test run the rules against a fixture.
 *
 * @param {string} name - The env var name.
 * @param {object[]} [schema] - Env schema entries (default: the real schema).
 * @returns {object|undefined} The schema entry.
 */
function envSchemaEntry(name, schema = ENV_SCHEMA) {
  return schema.find((entry) => entry.name === name)
    || schema.find((entry) => entry.match instanceof RegExp && entry.match.test(name));
}

/**
 * Whether a key is a developer-machine value (`machineLocal: true`) that no
 * CI-secrets publisher may send.
 *
 * @param {string} name - The env var name.
 * @returns {boolean}
 */
function isMachineLocal(name) {
  const entry = envSchemaEntry(name);
  return Boolean(entry && entry.machineLocal);
}

/**
 * The NAMED keys a target reads, in schema order — the rendering lane's list
 * (which placeholders a brand .env carries, in which section). Pattern
 * families are excluded because they have no fixed name to render.
 *
 * NOT the delivery filter: composeTargetEnv (env.js) is, and it honors the
 * pattern families and `deliverAs` this list cannot express.
 *
 * @param {string} target - Target name ('backend', 'web', …).
 * @returns {string[]} Env var names.
 */
function envKeysForTarget(target) {
  const fileGroups = new Set(envFileGroups().map((group) => group.id));

  return ENV_SCHEMA
    .filter((entry) => entry.name && fileGroups.has(entry.group) && entry.targets.includes(target))
    .map((entry) => entry.name);
}

/**
 * The keys OMEGA mints for itself: name → the function that produces a value.
 * The manager's onboard stub and its manage-time mint both render from this.
 *
 * @returns {Object<string, function(): string>} Name → generator.
 */
function generatedEnvKeys() {
  return Object.fromEntries(ENV_SCHEMA
    .filter((entry) => typeof entry.generated === 'function')
    .map((entry) => [entry.name, entry.generated]));
}

/**
 * Group id → its keys in schema order, every declared group present.
 *
 * @returns {Object<string, string[]>} Group id → env var names.
 */
function envKeysByGroup() {
  const byGroup = Object.fromEntries(ENV_GROUPS.map((group) => [group.id, []]));

  for (const entry of ENV_SCHEMA) {
    if (entry.name) byGroup[entry.group].push(entry.name);
  }

  return byGroup;
}

module.exports = {
  ENV_SCHEMA,
  ENV_GROUPS,
  DELIVERY_MODES,
  envFileGroups,
  envSchemaEntry,
  isMachineLocal,
  envKeysForTarget,
  generatedEnvKeys,
  envKeysByGroup,
};
