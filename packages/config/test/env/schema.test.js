/**
 * Unit tests for @omega.js/config's env schema — the ONE inventory of the
 * env keys OMEGA needs: who owns each, which targets read it, whether
 * a default function mints it, whether it is required, and what it does.
 *
 * The manager's three lanes (the generated-key mint, the canonical .env
 * grouping, the disperse composition) and the backend's env reader all derive
 * from this list, so the shape is pinned here and the inventory carries a
 * golden floor: every key those lanes carried before the schema existed must
 * still resolve to an entry.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const configIndex = require('../../src/index.js');

const {
  ENV_SCHEMA, ENV_GROUPS, TARGETS, DELIVERY_MODES,
  envSchemaEntry, envKeysForTarget, envKeysByGroup, envFileGroups, generatedEnvKeys, baseMissingKeys, missingEnvKeys, ENV_VERBS, connectionEnvKeys,
} = configIndex;

// What the manager's lanes read: a floor, not a ceiling. The schema may grow,
// never silently shrink.
const MANAGER_LANE_KEYS = [
  'OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY',
  'GH_TOKEN', 'CLOUDFLARE_TOKEN',
  'NAMECHEAP_USERNAME', 'NAMECHEAP_API_KEY',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  // No RECAPTCHA_SITE_KEY: a public site key is config (captcha.providers.recaptcha.siteKey)
  'RECAPTCHA_SECRET_KEY',
  'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN',
  'SENTRY_AUTH_TOKEN',
  'SENDGRID_API_KEY', 'BEEHIIV_API_KEY',
  'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY',
  'SLAPFORM_SERVICE_ACCOUNT', 'CHATSY_SERVICE_ACCOUNT', 'REPLYIFY_SERVICE_ACCOUNT', 'SERVER_SERVICE_ACCOUNT', 'MRLOGO_SERVICE_ACCOUNT',
  'APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_TEAM_ID',
  'OMEGA_FONTAWESOME_ROOT',
  'ACCOUNT_PASSWORD_SEED', 'CSC_KEY_PASSWORD', 'VAPID_PRIVATE_KEY',
  'GOOGLE_ANALYTICS_SECRET_WEB', 'GOOGLE_ANALYTICS_SECRET_BACKEND',
  'GOOGLE_ANALYTICS_SECRET_DESKTOP', 'GOOGLE_ANALYTICS_SECRET_EXTENSION',
  'GOOGLE_ANALYTICS_SECRET_MOBILE',
  // One key per AI provider: no OMEGA_-prefixed twins
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
  'NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY',
];

// What disperse composed into targets/backend/.env before the schema — the
// derivation must still carry every one of them.
const BACKEND_COMPOSED_FLOOR = [
  'GH_TOKEN',
  'OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE',
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
  'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY',
  'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN',
  'RECAPTCHA_SECRET_KEY',
  'SENDGRID_API_KEY', 'BEEHIIV_API_KEY', 'NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY',
  'UNSUBSCRIBE_HMAC_KEY',
];

// ─── The two "when" facts ───

const APPLE = { certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } } };
const signing = (value) => ({ platforms: { windows: { signing: value } } });
const cloudSigning = (provider) => signing({ strategy: 'cloud', cloud: { provider } });
const GA_ID = { analytics: { providers: { google: { id: 'G-ACME123' } } } };
const DESKTOP = { targets: { desktop: { type: 'desktop' } } };
const desktopCloud = (provider) => ({ ...DESKTOP, ...cloudSigning(provider) });
/** A brand with a backend and a desktop app that sends to one phone app from <sender>. */
const sentTo = (environment, sender) => ({
  targets: { backend: { type: 'backend' }, desktop: { type: 'desktop' } },
  certificates: { providers: { apple: { apps: [{ bundleId: 'com.acme.phone', push: [environment], pushFrom: [sender] }] } } },
});

// Each ruled key, a config its rule holds on, and one beside it that it does
// not hold on: the rule's meaning is pinned, never its written form.
const REQUIRED_WHEN = {
  RECAPTCHA_SECRET_KEY: [{ captcha: { providers: { recaptcha: { siteKey: '6Lc-abc' } } } }, { captcha: { providers: { recaptcha: {} } } }],
  SENTRY_AUTH_TOKEN: [{ monitoring: { providers: { sentry: { dsn: 'https://public@o0.ingest.sentry.io/0' } } } }, { monitoring: { providers: { sentry: { org: 'acme' } } } }],
  // The signing sets: a brand that declares Apple signing owes the mac set,
  // and each Windows strategy owes ITS credentials and no other's. A desktop
  // target ships the snap and signs with self-hosted unless its config says otherwise
  APPLE_API_ISSUER: [APPLE, {}],
  APPLE_API_KEY_ID: [APPLE, {}],
  APPLE_TEAM_ID: [APPLE, {}],
  CSC_LINK: [APPLE, {}],
  APPLE_API_KEY: [APPLE, {}],
  CSC_KEY_PASSWORD: [APPLE, {}],
  WIN_EV_TOKEN_PATH: [DESKTOP, { ...DESKTOP, ...cloudSigning('azure') }],
  WIN_CSC_KEY_PASSWORD: [DESKTOP, { ...DESKTOP, ...cloudSigning('azure') }],
  AZURE_TENANT_ID: [desktopCloud('azure'), desktopCloud('sslcom')],
  AZURE_CLIENT_ID: [desktopCloud('azure'), desktopCloud('sslcom')],
  AZURE_CLIENT_SECRET: [desktopCloud('azure'), desktopCloud('sslcom')],
  AZURE_TRUSTED_SIGNING_ENDPOINT: [desktopCloud('azure'), desktopCloud('sslcom')],
  SSLCOM_USERNAME: [desktopCloud('sslcom'), desktopCloud('digicert')],
  SSLCOM_PASSWORD: [desktopCloud('sslcom'), desktopCloud('digicert')],
  SSLCOM_CREDENTIAL_ID: [desktopCloud('sslcom'), desktopCloud('digicert')],
  DIGICERT_API_KEY: [desktopCloud('digicert'), desktopCloud('azure')],
  DIGICERT_KEYPAIR_ALIAS: [desktopCloud('digicert'), desktopCloud('azure')],
  SNAPCRAFT_STORE_CREDENTIALS: [DESKTOP, { ...DESKTOP, platforms: { linux: { formats: { snap: false } } } }],
  GOOGLE_ANALYTICS_SECRET_BACKEND: [GA_ID, { analytics: { providers: { google: {} } } }],
  GOOGLE_ANALYTICS_SECRET_DESKTOP: [GA_ID, { analytics: { providers: { google: {} } } }],
  GOOGLE_ANALYTICS_SECRET_EXTENSION: [GA_ID, { analytics: { providers: { google: {} } } }],
  // Owed by the backend that sends there, never by an app the desktop alone sends to
  APPLE_PUSH_KEY_SANDBOX: [sentTo('sandbox', 'backend'), sentTo('sandbox', 'desktop')],
  APPLE_PUSH_KEY_PRODUCTION: [sentTo('production', 'backend'), sentTo('sandbox', 'backend')],
};

// ─── The Windows cloud-signing keys: owed only by a shipped, cloud-signed installer ───

const AZURE_KEYS = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT'];
const SSLCOM_KEYS = ['SSLCOM_USERNAME', 'SSLCOM_PASSWORD', 'SSLCOM_CREDENTIAL_ID'];
const CLOUD_KEYS = [...AZURE_KEYS, ...SSLCOM_KEYS, 'DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS'];
const SELF_HOSTED_KEYS = ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD'];
const owed = (config, keys) => keys.filter((name) => envSchemaEntry(name).requiredWhen(config));

// ─── The keys one account serves every brand of a company with ───

const COMPANY_KEYS = [
  'CLOUDFLARE_TOKEN', 'NAMECHEAP_USERNAME', 'NAMECHEAP_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SENTRY_AUTH_TOKEN',
  'APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_TEAM_ID', ...SELF_HOSTED_KEYS, ...CLOUD_KEYS, 'SNAPCRAFT_STORE_CREDENTIALS',
  'APPLE_PUSH_KEY_ID_SANDBOX', 'APPLE_PUSH_KEY_ID_PRODUCTION',
  'CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN', 'FIREFOX_API_KEY', 'FIREFOX_API_SECRET', 'EDGE_CLIENT_ID', 'EDGE_API_KEY',
  'SLAPFORM_SERVICE_ACCOUNT', 'CHATSY_SERVICE_ACCOUNT', 'REPLYIFY_SERVICE_ACCOUNT', 'SERVER_SERVICE_ACCOUNT',
  // The one of them omega makes: the password of the company's shared certificates
  'CSC_KEY_PASSWORD',
];

// ─── Where a kept file sits, and how a person signs in ───

const everyBrand = (file) => ({ brand: file, company: file });
const APPLE_DIR = '.omega/certificates/apple';

const HELD_AT = {
  GOOGLE_SIGN_IN: everyBrand('.omega/auth/google-tokens.json'),
  // It opens one Firebase project, so no company level
  OMEGA_SERVICE_ACCOUNT_JSON: { target: 'service-account.json', brand: '.omega/secrets/service-account.json' },
  CSC_LINK: { typed: true, ...everyBrand(`${APPLE_DIR}/certificates/{type}.p12`) },
  APPLE_API_KEY: { typed: true, ...everyBrand(`${APPLE_DIR}/AuthKey_{keyId}.p8`) },
  // Not typed: a line in `.env` holds the key itself, never a path to one
  APPLE_PUSH_KEY_SANDBOX: everyBrand(`${APPLE_DIR}/AuthKey_{keyId}.p8`),
  APPLE_PUSH_KEY_PRODUCTION: everyBrand(`${APPLE_DIR}/AuthKey_{keyId}.p8`),
  // For an installed app, which has no brand folder beside it
  APPLE_PUSH_KEY_COPY: { machine: 'push-keys/{companyId}.json' },
  APPLE_CERTIFICATE: everyBrand(`${APPLE_DIR}/certificates/{type}.cer`),
  APPLE_CERTIFICATE_REQUEST: everyBrand(`${APPLE_DIR}/csr/{type}/request.csr`),
  APPLE_PRIVATE_KEY: everyBrand(`${APPLE_DIR}/csr/{type}/private.key`),
  APPLE_PROFILE: everyBrand(`${APPLE_DIR}/profiles/{brandId}/{type}/{platform}.mobileprovision`),
  CSC_INSTALLER_LINK: { typed: true },
  SLAPFORM_SERVICE_ACCOUNT: { typed: true },
  CHATSY_SERVICE_ACCOUNT: { typed: true },
  REPLYIFY_SERVICE_ACCOUNT: { typed: true },
  SERVER_SERVICE_ACCOUNT: { typed: true },
  MRLOGO_SERVICE_ACCOUNT: { typed: true },
  DIRECTORY_SERVICE_ACCOUNT: { typed: true },
};

const SIGN_IN = {
  GH_TOKEN: { run: 'gh auth login', add: 'gh auth refresh -h github.com -s <permission>', store: 'GH_CONFIG_DIR' },
  FIREBASE_SIGN_IN: { run: 'firebase login', store: 'XDG_CONFIG_HOME' },
  GCLOUD_SIGN_IN: { run: 'gcloud auth login', store: 'CLOUDSDK_CONFIG' },
  GOOGLE_SIGN_IN: { run: 'npx omega manage' },
};

/** What the schema says under <field>, by key. */
const declared = (field) => Object.fromEntries(ENV_SCHEMA.filter((entry) => entry[field]).map((entry) => [entry.name, entry[field]]));

// ─── What each pasted key must be allowed to do, in the words of its service's own page ───

const PASTED_PERMISSIONS = {
  CLOUDFLARE_TOKEN: [
    'Zone > Zone > Edit', 'Zone > DNS > Edit', 'Zone > Zone Settings > Edit', 'Zone > Email Routing Rules > Edit',
    'Account > Email Routing Addresses > Edit', 'Zone > Cache Rules > Edit', 'Zone > Config Rules > Edit', 'Zone > Single Redirect > Edit',
    'Zone > Transform Rules > Edit', 'Zone > Managed Headers > Edit', 'Zone > Zone WAF > Edit', 'Zone > Workers Routes > Edit',
    'Zone > Cache Purge > Purge', 'Account > Workers Scripts > Edit', 'Account > Account Settings > Edit',
  ],
  SENDGRID_API_KEY: ['Mail Send', 'Marketing', 'Sender Authentication', 'Unsubscribe Groups', 'Event Notification'],
  BEEHIIV_API_KEY: [
    'publications:read', 'custom_fields:read', 'custom_fields:write', 'segments:read', 'webhooks:read', 'webhooks:write',
    'subscriptions:read', 'subscriptions:write', 'posts:write', 'identify:read',
  ],
  SENTRY_AUTH_TOKEN: ['org:read', 'team:write', 'project:write', 'project:read'],
  META_ACCESS_TOKEN: ['ads_management'],
};

describe('env-schema', () => {
  test('every entry carries the full rule shape', () => {
    const groupIds = new Set(ENV_GROUPS.map((group) => group.id));

    for (const entry of ENV_SCHEMA) {
      const where = entry.name || String(entry.match);

      assert.ok(entry.name || entry.match instanceof RegExp, `${where}: needs a name or a match pattern`);
      if (entry.name) {
        assert.match(entry.name, /^[A-Z][A-Z0-9_]*$/, `${where}: env names are SCREAMING_SNAKE_CASE`);
      }
      assert.strictEqual(typeof entry.owner, 'string', `${where}: owner service`);
      assert.ok(entry.owner.length > 0, `${where}: owner service is not empty`);
      assert.ok(Array.isArray(entry.targets), `${where}: targets array`);
      for (const target of entry.targets) {
        assert.ok(TARGETS.includes(target), `${where}: ${target} is a known target`);
      }
      assert.ok(groupIds.has(entry.group), `${where}: group "${entry.group}" is declared in ENV_GROUPS`);
      assert.strictEqual(typeof entry.secret, 'boolean', `${where}: secret flag`);
      assert.strictEqual(typeof entry.required, 'boolean', `${where}: required flag`);
      assert.strictEqual(typeof entry.description, 'string', `${where}: description`);
      assert.ok(entry.description.length > 0, `${where}: description is not empty`);

      if ('generated' in entry) {
        assert.strictEqual(typeof entry.generated, 'function', `${where}: generated is the function that mints the value`);
      }
      if ('default' in entry) {
        assert.strictEqual(typeof entry.default, 'string', `${where}: a static default is a string`);
        assert.ok(!('generated' in entry), `${where}: a key is minted or defaulted, never both`);
      }
      // A required key must be one OMEGA can produce — a third-party secret
      // nobody can mint would refuse every boot until it is pasted in
      if (entry.required) {
        assert.ok('generated' in entry || 'default' in entry, `${where}: a required key needs a generator or a default`);
      }
      // Both "when" facts are written with the named rules, so each is a function of the config
      for (const field of ['requiredWhen', 'askedWhen']) {
        if (field in entry) {
          assert.strictEqual(typeof entry[field], 'function', `${where}: ${field} is a rule from env-when.js`);
        }
      }
      // A misspelled name would never ask for the key
      if ('requiredBeside' in entry) {
        assert.ok(Array.isArray(entry.requiredBeside) && entry.requiredBeside.length > 0, `${where}: requiredBeside is a list of keys`);
        assert.deepStrictEqual(entry.requiredBeside.filter((name) => !envSchemaEntry(name)), [], `${where}: requiredBeside names keys of the schema`);
      }
      // A misspelled name would let the password go in silence
      if ('openedWith' in entry) {
        assert.ok(envSchemaEntry(entry.openedWith), `${where}: openedWith names a key of the schema`);
      }
      if ('deployReads' in entry) {
        assert.strictEqual(entry.deployReads, true, `${where}: deployReads`);
      }
      // A key with no `answerLevel` is the brand's own, so the field says one thing alone
      if ('answerLevel' in entry) {
        assert.strictEqual(entry.answerLevel, 'company', `${where}: answerLevel`);
      }
    }
  });

  // A key more here would turn its feature on for every brand of a company, and one less is
  // asked again in each of them
  test('answerLevel: exactly the keys one account serves every brand with are saved for the company', () => {
    const saved = ENV_SCHEMA.filter((entry) => entry.answerLevel).map((entry) => entry.name);

    assert.deepStrictEqual(saved.sort(), [...COMPANY_KEYS].sort());
  });

  test('names are unique and every group is used', () => {
    const names = ENV_SCHEMA.filter((entry) => entry.name).map((entry) => entry.name);
    assert.strictEqual(new Set(names).size, names.length, 'no key appears twice');

    const used = new Set(ENV_SCHEMA.map((entry) => entry.group));
    const unused = ENV_GROUPS.filter((group) => !used.has(group.id)).map((group) => group.id);
    assert.deepStrictEqual(unused, [], 'every declared group owns at least one key');
  });

  test('heldAt and signIn: every kept file and every sign-in is a row, and no file in a brand or company sits where git would take it', () => {
    const heldAt = declared('heldAt');

    assert.deepStrictEqual(heldAt, HELD_AT);
    assert.deepStrictEqual(declared('signIn'), SIGN_IN);

    // `.omega/` is on the ignore list of every brand and every company folder
    const outside = Object.entries(heldAt).flatMap(([name, { brand, company }]) => [brand, company].filter((file) => file && !file.startsWith('.omega/')).map((file) => `${name}: ${file}`));
    assert.deepStrictEqual(outside, []);
  });

  test('permissions: the hint of each pasted key names every one it needs, and only those five and the two sign-ins carry a list', () => {
    assert.deepStrictEqual(Object.keys(declared('permissions')).sort(), [...Object.keys(PASTED_PERMISSIONS), 'GH_TOKEN', 'GOOGLE_SIGN_IN'].sort());

    for (const [name, needed] of Object.entries(PASTED_PERMISSIONS)) {
      const { hint = '' } = envSchemaEntry(name);
      assert.deepStrictEqual(needed.filter((permission) => !hint.includes(permission)), [], `${name}: ${hint}`);
    }
  });

  // A key with no reader is no inventory entry, and a public value lives in
  // config (docs/shared/config.md "Config or env?"): the six public ids are rows
  // in @omega.js/manager's migrate table, never schema entries.
  test('a public identifier is config, never an env schema entry', () => {
    const inConfig = {
      CHROME_EXTENSION_ID: 'extension',
      FIREFOX_EXTENSION_ID: 'extension',
      EDGE_PRODUCT_ID: 'extension',
      RECAPTCHA_SITE_KEY: 'web',
      PAYPAL_CLIENT_ID: 'backend',
      CHARGEBEE_SITE: 'backend',
    };

    for (const [name, target] of Object.entries(inConfig)) {
      assert.strictEqual(envSchemaEntry(name), undefined, `${name} lives in config, not the env schema`);
      assert.ok(!envKeysForTarget(target).includes(name), `${name} must not compose into the ${target} env`);
    }
  });

  test('a key nothing reads has no entry', () => {
    for (const name of ['COINBASE_API_KEY', 'APOLLO_API_KEY']) {
      assert.strictEqual(envSchemaEntry(name), undefined, `${name} has no reader anywhere — it must not be declared`);
      assert.ok(!envKeysForTarget('backend').includes(name), `${name} must not compose into targets/backend/.env`);
    }
  });

  // the Coinbase Commerce provider's one credential. Secret, backend-only,
  // optional: a brand that sells no crypto never owes it.
  test('COINBASE_COMMERCE_API_KEY is declared like its payment siblings', () => {
    const entry = envSchemaEntry('COINBASE_COMMERCE_API_KEY');

    assert.ok(entry, 'the Coinbase Commerce key must be declared — the backend reads it');
    assert.strictEqual(entry.group, 'payment');
    assert.strictEqual(entry.secret, true, 'the API key is the whole credential — it never reaches config');
    assert.strictEqual(entry.required, false);
    assert.ok(envKeysForTarget('backend').includes('COINBASE_COMMERCE_API_KEY'), 'it composes into targets/backend/.env');
  });

  // The edge step makes it once its rule stands, so no list of keys to make or to ask for holds it
  test('OMEGA_EDGE_KEY is declared for the backend alone: no walk mints it, and a brand without it owes nothing', () => {
    const entry = envSchemaEntry('OMEGA_EDGE_KEY');

    assert.ok(entry, 'the backend reads it, so it is declared');
    assert.strictEqual(entry.secret, true);
    assert.deepStrictEqual(TARGETS.filter((target) => envKeysForTarget(target).includes('OMEGA_EDGE_KEY')), ['backend']);
    assert.strictEqual('OMEGA_EDGE_KEY' in generatedEnvKeys(), false);

    const config = {
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.com' },
      cloud: { provider: 'firebase', config: { projectId: 'acme-live' } },
      targets: { backend: { type: 'backend' } },
    };
    const named = ENV_VERBS.filter((verb) => missingEnvKeys(config, {}, { verb }).some(({ key }) => key === 'OMEGA_EDGE_KEY'));
    assert.deepStrictEqual(named, [], 'each of these verbs names it as missing');
  });

  test('every key the manager lanes carried resolves to an entry', () => {
    const missing = MANAGER_LANE_KEYS.filter((name) => !envSchemaEntry(name));
    assert.deepStrictEqual(missing, [], `keys with no schema entry: ${missing.join(', ')}`);
  });

  test('the backend composition still carries every key disperse composed', () => {
    const composed = envKeysForTarget('backend');
    const missing = BACKEND_COMPOSED_FLOOR.filter((name) => !composed.includes(name));
    assert.deepStrictEqual(missing, [], `keys dropped from the backend composition: ${missing.join(', ')}`);
  });

  test('generatedEnvKeys(): name → a function that mints a fresh value', () => {
    const generated = generatedEnvKeys();

    assert.deepStrictEqual(Object.keys(generated), ['OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY']);

    for (const [name, mint] of Object.entries(generated)) {
      const value = mint();
      assert.strictEqual(typeof value, 'string', `${name} mints a string`);
      assert.ok(value.length >= 32, `${name} mints key material, not a token`);
      assert.notStrictEqual(mint(), value, `${name} mints a fresh value every call`);
    }
  });

  test('baseMissingKeys(): the backend refuses to run without the minted four', () => {
    const owed = (target) => baseMissingKeys({}, { target, verb: 'start' }).map((row) => row.key);

    assert.deepStrictEqual(owed('backend').sort(), ['OMEGA_ADMIN_KEY', 'OMEGA_NAMESPACE', 'OMEGA_WEBHOOK_KEY', 'UNSUBSCRIBE_HMAC_KEY']);
    // Nothing else is required: a brand with no Stripe account boots fine
    assert.deepStrictEqual(owed('web'), []);
  });

  test('what every brand owes has no second list: there is no requiredEnvKeys', () => {
    assert.strictEqual('requiredEnvKeys' in configIndex, false);
    assert.strictEqual('requiredEnvKeys' in require('../../src/env-schema.js'), false);
  });

  test('GH_TOKEN names every target that consumes it, the extension included', () => {
    // The extension publish uploads its zips to `<brand.id>-releases`, a repo the
    // run does not own, so the extension is a first-class consumer: declared here
    // and delivered `ci`, never borrowed from a sibling target's secret push.
    assert.deepStrictEqual(envSchemaEntry('GH_TOKEN').targets, ['web', 'backend', 'desktop', 'extension']);
    assert.deepStrictEqual(envSchemaEntry('GH_TOKEN').delivery, { web: 'ci', backend: 'env', desktop: 'ci', extension: 'ci' });
  });

  test('envSchemaEntry(): unknown names miss, dynamic families match their pattern', () => {
    assert.strictEqual(envSchemaEntry('NOT_A_REAL_KEY'), undefined);
    assert.strictEqual(envSchemaEntry('GH_TOKEN').owner, 'repo');

    const connections = envSchemaEntry('CONNECTIONS_GOOGLE_CLIENT_SECRET');
    assert.ok(connections, 'the connection client family resolves through its pattern');
    assert.strictEqual(connections.secret, true);
  });

  test('connectionEnvKeys(): a provider\'s name in capitals, its dashes as underscores, and both keys are of the family the schema has', () => {
    const pair = connectionEnvKeys('my-tool');

    assert.deepStrictEqual(pair, { clientId: 'CONNECTIONS_MY_TOOL_CLIENT_ID', clientSecret: 'CONNECTIONS_MY_TOOL_CLIENT_SECRET' });
    assert.deepStrictEqual(Object.values(pair).map((key) => envSchemaEntry(key)), Array(2).fill(envSchemaEntry('CONNECTIONS_GOOGLE_CLIENT_SECRET')));
  });

  test('the payment secrets carry no dev twin and no live shape: the environment overlay varies a value', () => {
    // `.env.<environment>` files overlay the base `.env`, so no key has a
    // `<KEY>_DEV` twin. Every key is equal there, and the values are TRUSTED: no
    // live-shape guard, no payment-specific rule, no key with special treatment.
    assert.deepStrictEqual(ENV_SCHEMA.filter((entry) => 'devOf' in entry || 'liveShape' in entry), []);

    for (const base of ['STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY']) {
      assert.ok(envSchemaEntry(base), `${base} is the one declared key`);
      assert.strictEqual(envSchemaEntry(`${base}_DEV`), undefined, `${base}_DEV must not be declared`);
      assert.ok(!envKeysForTarget('backend').includes(`${base}_DEV`), `${base}_DEV must not compose into targets/backend/.env`);
      assert.ok(!envKeysByGroup().payment.includes(`${base}_DEV`), `${base}_DEV must not render into a brand .env`);
    }
  });

  test('envKeysByGroup(): file groups render, runtime keys never reach a brand .env', () => {
    const byGroup = envKeysByGroup();

    assert.deepStrictEqual(byGroup.omega, ['OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY']);

    // The runtime group is the backend's own resolution lanes (config-derived
    // values, disperse's per-target stream secret, the developer's shell) — a
    // brand never hand-writes them, so they are neither rendered nor composed
    const runtime = ENV_GROUPS.find((group) => group.id === 'runtime');
    assert.strictEqual(runtime.file, false);
    assert.ok(byGroup.runtime.includes('GOOGLE_ANALYTICS_SECRET'));
    assert.ok(!envKeysForTarget('backend').includes('GOOGLE_ANALYTICS_SECRET'));
  });

  test('one AI key per provider, with no OMEGA_-prefixed twin', () => {
    // A company-wide value lives in the COMPANY layer of the .env cascade under
    // the SAME name as the brand's, never in a second key.
    assert.strictEqual(envSchemaEntry('OMEGA_OPENAI_API_KEY'), undefined);
    assert.strictEqual(envSchemaEntry('OMEGA_ANTHROPIC_API_KEY'), undefined);

    for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) {
      const entry = envSchemaEntry(name);
      assert.strictEqual(entry.owner, 'backend', `${name} is the backend framework's own key`);
      assert.strictEqual(entry.secret, true);
      assert.strictEqual(entry.required, false, `${name} is optional — nobody mints it`);
      assert.ok(envKeysForTarget('backend').includes(name), `${name} composes into the backend .env`);
    }
  });

  test('OMEGA_LICENSE_KEY travels CLI → server at deploy, and never into an artifact', () => {
    const entry = envSchemaEntry('OMEGA_LICENSE_KEY');

    assert.ok(entry, 'the deploy-time license check reads it, so the schema declares it');
    assert.strictEqual(entry.group, 'license');
    assert.strictEqual(entry.secret, true);
    assert.strictEqual(entry.required, false, 'keyless is a supported state — attribution shown, payments gated');
    assert.strictEqual('generated' in entry, false, 'omegajs.dev issues it; OMEGA cannot mint it');

    // Every delivery is 'ci': ALL FOUR targets deploy from an Actions runner now,
    // so the check
    // runs where the deploy runs and the key is in that runner's env, nothing else.
    assert.deepStrictEqual(entry.targets, ['web', 'backend', 'desktop', 'extension']);
    assert.deepStrictEqual(entry.delivery, { web: 'ci', backend: 'ci', desktop: 'ci', extension: 'ci' });

    // `ci` is the WHOLE of what keeps it out of the functions upload: an 'env' delivery
    // would compose the key into dist/.env and ship it INSIDE the deployed artifact. Both
    // writers of a backend .env read it (env-delivery's envFileKeys, artifactEnvValues).
    assert.strictEqual(entry.delivery.backend, 'ci', 'the runner env carries it for the check, the artifact never does');

    assert.strictEqual('publicAtRest' in entry, false, 'nothing bakes it — a baked license key is a license key anyone can copy');
  });

  test('OMEGA_LICENSE_STATUS is the deploy-written verdict, never a brand-written key', () => {
    const entry = envSchemaEntry('OMEGA_LICENSE_STATUS');

    assert.ok(entry, 'the backend payment gate reads it, so the env reader must know it');
    assert.strictEqual(entry.group, 'runtime', 'a backend deploy WRITES it into dist/.env; no human ever types it');
    assert.strictEqual(entry.secret, false, 'a computed verdict, not a credential');
    assert.strictEqual(entry.required, false, 'absent = keyless-dev, exactly today\'s behavior');
    assert.deepStrictEqual(entry.targets, ['backend']);
    assert.strictEqual('delivery' in entry, false, 'no runner, no bake — the deploy composes the value itself');

    // The runtime group renders no file line, so a brand .env can never carry it
    // and the composer can never deliver one down from the brand layer.
    assert.ok(!envKeysForTarget('backend').includes('OMEGA_LICENSE_STATUS'));
  });

  // ─── Delivery: the composer's filter ───
  test('deliverAs: the per-target GA4 secrets rename on delivery, and only there', () => {
    const renamed = ENV_SCHEMA.filter((entry) => entry.deliverAs);

    assert.deepStrictEqual(renamed.map((entry) => entry.name), [
      'GOOGLE_ANALYTICS_SECRET_WEB',
      'GOOGLE_ANALYTICS_SECRET_BACKEND',
      'GOOGLE_ANALYTICS_SECRET_DESKTOP',
      'GOOGLE_ANALYTICS_SECRET_EXTENSION',
      'GOOGLE_ANALYTICS_SECRET_MOBILE',
    ]);

    for (const entry of renamed) {
      assert.strictEqual(entry.deliverAs, 'GOOGLE_ANALYTICS_SECRET', `${entry.name}: delivers under the runtime name`);
      assert.strictEqual(entry.targets.length, 1, `${entry.name}: names exactly the target whose stream it is`);
      assert.strictEqual(entry.name, `GOOGLE_ANALYTICS_SECRET_${entry.targets[0] === 'web' ? 'WEB' : entry.targets[0].toUpperCase()}`, `${entry.name}: the suffix IS the target it delivers to`);
    }
  });

  test('the connection client family is a FILE key: a human writes it into the brand .env', () => {
    const entry = envSchemaEntry('CONNECTIONS_GOOGLE_CLIENT_ID');

    assert.ok(entry, 'the family resolves through its pattern');
    assert.deepStrictEqual(entry.targets, ['backend']);
    assert.strictEqual(entry.group, 'backend-services', 'it lives in a file group, so the composer delivers it');
    assert.strictEqual(envFileGroups().some((group) => group.id === entry.group), true);
    assert.doesNotMatch(entry.description, /runtime/i, 'nothing resolves it at runtime any more');
  });

  // ─── Delivery + the presence rules ───
  test('every declared delivery is a known mode, for a target the entry names', () => {
    for (const entry of ENV_SCHEMA) {
      const where = entry.name || String(entry.match);
      if (!('delivery' in entry)) continue;

      assert.strictEqual(typeof entry.delivery, 'object', `${where}: delivery is an object keyed by target`);
      assert.ok(Object.keys(entry.delivery).length > 0, `${where}: an empty delivery says nothing — omit it instead`);

      for (const [target, mode] of Object.entries(entry.delivery)) {
        assert.ok(entry.targets.includes(target), `${where}: delivers to ${target}, so ${target} must be one of its targets`);
        assert.ok(DELIVERY_MODES.includes(mode), `${where}: "${mode}" is not one of ${DELIVERY_MODES.join('/')}`);
        // A bake ends up readable by anyone who unpacks the app
        if (mode === 'bake') {
          assert.strictEqual(entry.publicAtRest, true, `${where}: bakes into the ${target} artifact, so it must declare publicAtRest`);
        }
      }
    }
  });

  test('publicAtRest is declared only where something actually bakes', () => {
    for (const entry of ENV_SCHEMA) {
      if (!('publicAtRest' in entry)) continue;
      const where = entry.name || String(entry.match);

      assert.strictEqual(entry.publicAtRest, true, `${where}: publicAtRest is a declaration, never a false`);
      assert.ok(Object.values(entry.delivery || {}).includes('bake'), `${where}: nothing bakes it — drop the declaration`);
    }

    // The sanctioned baked keys, and only those
    const baked = ENV_SCHEMA.filter((entry) => entry.publicAtRest).map((entry) => entry.name);
    assert.deepStrictEqual(baked, ['GOOGLE_ANALYTICS_SECRET_DESKTOP', 'GOOGLE_ANALYTICS_SECRET_EXTENSION']);
  });

  test('every live target declares how each key reaches it', () => {
    const fileGroups = new Set(envFileGroups().map((group) => group.id));
    // Mobile is PARKED (no packages/mobile, no delivery lane to declare), so it
    // is the one target name excluded here.
    const liveTargets = TARGETS.filter((target) => target !== 'mobile');
    const unsent = ENV_SCHEMA.filter((entry) => fileGroups.has(entry.group))
      .flatMap((entry) => liveTargets
        .filter((target) => entry.targets.includes(target) && !entry.delivery?.[target])
        .map((target) => `${entry.name || entry.match}: ${target}`));

    // `omega manage` keeps the website's Analytics secret in the brand's .env, and nothing reads it from there
    assert.deepStrictEqual(unsent, ['GOOGLE_ANALYTICS_SECRET_WEB: web'], 'each of these names a target and never says how it gets there');

    // The backend is the one target that ships an .env with its artifact, so `env` is how a
    // brand key reaches it. Its `ci` deliveries are the two keys the RUNNER needs and the
    // artifact never does: the deploy credential, and the license key the deploy checks.
    const backendModes = new Set(ENV_SCHEMA.filter((entry) => entry.delivery?.backend).map((entry) => entry.delivery.backend));
    assert.deepStrictEqual([...backendModes].sort(), ['ci', 'env']);
    assert.deepStrictEqual(ENV_SCHEMA.filter((entry) => entry.delivery?.backend === 'ci').map((entry) => entry.name), ['OMEGA_LICENSE_KEY', 'OMEGA_SERVICE_ACCOUNT_JSON']);
  });

  test('the nine Windows cloud-signing keys the desktop workflow injects are declared', () => {
    const added = [
      'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TRUSTED_SIGNING_ENDPOINT',
      'SSLCOM_USERNAME', 'SSLCOM_PASSWORD', 'SSLCOM_CREDENTIAL_ID',
      'DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS',
    ];

    for (const name of added) {
      const entry = envSchemaEntry(name);
      assert.ok(entry, `${name}: the desktop workflow consumes it, so the schema declares it`);
      assert.strictEqual(entry.group, 'desktop-publishing', `${name}: renders beside the other signing keys`);
      assert.deepStrictEqual(entry.targets, ['desktop']);
      assert.strictEqual(entry.secret, true);
      assert.strictEqual(entry.required, false, `${name}: only a brand on that signing provider ever sets it`);
      assert.deepStrictEqual(entry.delivery, { desktop: 'ci' });
    }

    assert.ok(added.every((name) => envKeysByGroup()['desktop-publishing'].includes(name)));
  });

  test('requiredWhen: exactly the 25 keys a config can make required, each on its own setting', () => {
    const ruled = ENV_SCHEMA.filter((entry) => entry.requiredWhen);

    assert.deepStrictEqual(ruled.map((entry) => entry.name).sort(), Object.keys(REQUIRED_WHEN).sort());

    for (const entry of ruled) {
      const [holding, beside] = REQUIRED_WHEN[entry.name];
      assert.strictEqual(entry.requiredWhen(holding), true, `${entry.name}: holds on its setting`);
      assert.strictEqual(entry.requiredWhen(beside), false, `${entry.name}: does not hold beside it`);
      assert.strictEqual(entry.requiredWhen({}), false, `${entry.name}: one direction only, a config that says nothing owes nothing`);
      assert.strictEqual(entry.required, false, `${entry.name}: a conditional requirement is never an unconditional one`);
    }

    // The parked mobile target carries NO rule: MAM has no mint, no delivery
    // and no target, so a rule on its key could only warn, forever.
    assert.strictEqual(envSchemaEntry('GOOGLE_ANALYTICS_SECRET_MOBILE').requiredWhen, undefined);
  });

  test('requiredWhen: a default desktop format owes its keys until it is turned off, and only on a desktop brand', () => {
    const snap = envSchemaEntry('SNAPCRAFT_STORE_CREDENTIALS').requiredWhen;
    const selfHosted = ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD'].map((name) => [name, envSchemaEntry(name).requiredWhen]);

    assert.strictEqual(snap({ ...DESKTOP, platforms: { linux: false } }), false, 'linux turned off');
    assert.strictEqual(snap({ platforms: { linux: { formats: { snap: {} } } } }), false, 'a declared snap with no desktop target');

    for (const [name, rule] of selfHosted) {
      assert.strictEqual(rule({ ...DESKTOP, ...signing({ strategy: 'self-hosted' }) }), true, `${name}: the strategy written out`);
      assert.strictEqual(rule({ ...DESKTOP, platforms: { windows: false } }), false, `${name}: windows turned off`);
      assert.strictEqual(rule({ ...DESKTOP, platforms: { windows: { formats: { nsis: false } } } }), false, `${name}: the installer turned off`);
      assert.strictEqual(rule(signing({ strategy: 'self-hosted' })), false, `${name}: no desktop target`);
    }
  });

  test('cloud signing: a desktop target on the cloud strategy with Azure owes the four Azure keys and no other provider\'s', () => {
    assert.deepStrictEqual(owed(desktopCloud('azure'), CLOUD_KEYS), AZURE_KEYS);
  });

  test('cloud signing: the installer turned off owes no cloud key', () => {
    const config = { ...DESKTOP, platforms: { windows: { formats: { nsis: false }, signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } };
    assert.deepStrictEqual(owed(config, CLOUD_KEYS), []);
  });

  test('cloud signing: Windows turned off owes no cloud key', () => {
    // The provider stays written in the shared block; the target turns Windows off
    const config = { ...cloudSigning('azure'), targets: { desktop: { type: 'desktop', platforms: { windows: false } } } };
    assert.deepStrictEqual(owed(config, CLOUD_KEYS), []);
  });

  test('cloud signing: a provider written without the cloud strategy owes no cloud key, and the self-hosted pair instead', () => {
    for (const strategy of [undefined, 'self-hosted']) {
      const config = { ...DESKTOP, ...signing({ ...(strategy ? { strategy } : {}), cloud: { provider: 'azure' } }) };
      assert.deepStrictEqual(owed(config, CLOUD_KEYS), [], `strategy ${strategy}`);
      assert.deepStrictEqual(owed(config, SELF_HOSTED_KEYS), SELF_HOSTED_KEYS, `strategy ${strategy}`);
    }
  });

  test('cloud signing: the cloud strategy and a provider with no desktop target owe no cloud key', () => {
    assert.deepStrictEqual(owed(cloudSigning('azure'), CLOUD_KEYS), []);
    assert.deepStrictEqual(owed({ ...cloudSigning('azure'), targets: { web: { type: 'web' } } }, CLOUD_KEYS), []);
  });

  test('cloud signing: of two desktop targets, the one on the cloud strategy with SSL.com owes the three SSL.com keys', () => {
    const config = {
      targets: {
        app: { type: 'desktop' },
        pro: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'sslcom' } } } } },
      },
    };
    assert.deepStrictEqual(owed(config, CLOUD_KEYS), SSLCOM_KEYS);
  });

  test('cloud signing: no rule in the env schema reads the cloud provider path with `chosen`', () => {
    // The rows sit in env-schema.js and the files of its groups beside it
    const src = path.join(__dirname, '..', '..', 'src');
    const source = fs.readdirSync(src).filter((name) => name.startsWith('env-schema')).map((name) => fs.readFileSync(path.join(src, name), 'utf8')).join('\n');
    const PROVIDER_PATH = 'platforms.windows.signing.cloud.provider';
    // A name the path is bound to counts as the path itself
    const aliases = [...source.matchAll(/(\w+)\s*=\s*['"`]platforms\.windows\.signing\.cloud\.provider['"`]/g)].map((match) => match[1]);
    const firstArgs = [...source.matchAll(/\bchosen\(\s*([^,)]+)/g)].map((match) => match[1].trim().replace(/^['"`]|['"`]$/g, ''));

    assert.deepStrictEqual(firstArgs.filter((arg) => arg === PROVIDER_PATH || aliases.includes(arg)), []);
  });

  test('askedWhen: exactly the keys manage asks a person for', () => {
    const asked = ENV_SCHEMA.filter((entry) => entry.askedWhen).map((entry) => entry.name);

    // The ship-format keys are not here: their one home is the format table
    assert.deepStrictEqual(asked.sort(), [
      'ANTHROPIC_API_KEY',
      'APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_TEAM_ID',
      'BEEHIIV_API_KEY',
      'CHARGEBEE_API_KEY',
      'CHATSY_SERVICE_ACCOUNT',
      'CLOUDFLARE_TOKEN',
      'COINBASE_COMMERCE_API_KEY',
      'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
      'META_ACCESS_TOKEN',
      'NAMECHEAP_API_KEY', 'NAMECHEAP_USERNAME',
      'OPENAI_API_KEY',
      'PAYPAL_CLIENT_SECRET',
      'RECAPTCHA_SECRET_KEY',
      'REPLYIFY_SERVICE_ACCOUNT',
      'SENDGRID_API_KEY',
      'SENTRY_AUTH_TOKEN',
      'SERVER_SERVICE_ACCOUNT',
      'SLAPFORM_SERVICE_ACCOUNT',
      'STRIPE_SECRET_KEY',
      'TIKTOK_ACCESS_TOKEN',
    ]);
  });

  test('askedWhen: a brand with an app at Apple is asked for the account\'s keys with no desktop or mobile target, and one with none is not', () => {
    const custom = (apple) => ({ targets: { phone: { type: 'custom' } }, certificates: { providers: { apple } } });

    for (const name of ['APPLE_API_ISSUER', 'APPLE_API_KEY_ID', 'APPLE_TEAM_ID']) {
      const { askedWhen } = envSchemaEntry(name);
      assert.strictEqual(askedWhen(custom({ apps: [{ bundleId: 'com.acme.phone' }] })), true, name);
      assert.strictEqual(askedWhen(custom({ apps: [] })), false, name);
    }
  });

  test('who may send with a push key is what its rows say: the backend is given it, the desktop app reads this computer\'s file', () => {
    const { applePushSenders } = require('../../src/apple-apps.js');
    const roadOf = ({ targets, delivery }) => ({ targets, delivery });

    assert.deepStrictEqual(applePushSenders(), ['backend', 'desktop']);
    for (const name of ['APPLE_PUSH_KEY_SANDBOX', 'APPLE_PUSH_KEY_PRODUCTION']) {
      assert.deepStrictEqual(roadOf(envSchemaEntry(name)), { targets: ['backend'], delivery: { backend: 'env' } }, name);
    }
    // With a road an app anyone can unpack would be packed with it
    assert.deepStrictEqual(roadOf(envSchemaEntry('APPLE_PUSH_KEY_COPY')), { targets: ['desktop'], delivery: undefined });
  });

  test('askedWhen and requiredWhen differ on purpose: the Sentry token is asked before it is required', () => {
    const entry = envSchemaEntry('SENTRY_AUTH_TOKEN');
    const chosen = { monitoring: { providers: { sentry: { org: 'acme' } } } };

    // The manager uses the token to create the project the DSN comes from
    assert.strictEqual(entry.askedWhen(chosen), true);
    assert.strictEqual(entry.requiredWhen(chosen), false);
    assert.strictEqual(entry.askedWhen({}), false, 'no Sentry chosen, nothing to ask');

    // reCAPTCHA is asked unless turned off, and required once its site key is set
    const recaptcha = envSchemaEntry('RECAPTCHA_SECRET_KEY');
    assert.strictEqual(recaptcha.askedWhen({ targets: { backend: { type: 'backend' } } }), true);
    assert.strictEqual(recaptcha.askedWhen({ captcha: { providers: { recaptcha: { enabled: false } } }, targets: { backend: { type: 'backend' } } }), false);
  });
});
