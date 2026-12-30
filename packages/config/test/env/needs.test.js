/**
 * Unit tests for @omega.js/config's one "which env keys is this brand missing"
 * function. Given a brand's config, an env, an optional target and a verb, it
 * returns each missing key with its kind: `required` (the config depends on
 * it, so a deploy or a production start refuses), `asked` (the feature is on,
 * so manage asks and the person may skip) or `ship` (a declared ship format
 * cannot publish without it). Plain config and env objects only: no file is read.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { missingEnvKeys, missingConfigKeys, baseMissingKeys, ENV_VERBS } = require('../../src/index.js');

/**
 * The rows as sorted, unique [key, need] pairs, the shape most cases compare.
 * A key two services ask for is one pair here.
 * @param {Array<{ key: string, need: string }>} rows - What missingEnvKeys returned.
 * @returns {Array<[string, string]>} Sorted pairs.
 */
const pairs = (rows) => [...new Set(rows.map(({ key, need }) => `${key} ${need}`))].sort().map((pair) => pair.split(' '));

/**
 * The rows for the named keys only, as sorted [key, need] pairs.
 * @param {Array<{ key: string, need: string }>} rows - What missingEnvKeys returned.
 * @param {string[]} keys - The keys to keep.
 * @returns {Array<[string, string]>} Sorted pairs.
 */
const pairsFor = (rows, keys) => pairs(rows.filter((row) => keys.includes(row.key)));

const REAL_PROJECT = { provider: 'firebase', config: { projectId: 'acme-live' } };
const DEMO_PROJECT = { provider: 'firebase', config: { projectId: 'demo-acme' } };
const SITE_KEY = { captcha: { providers: { recaptcha: { siteKey: '6Lc-public-site-key' } } } };
const GA_ID = { analytics: { providers: { google: { id: 'G-ACME123' } } } };
const MINTED = ['OMEGA_ADMIN_KEY', 'OMEGA_NAMESPACE', 'OMEGA_WEBHOOK_KEY', 'UNSUBSCRIBE_HMAC_KEY'];
const MINTED_ENV = Object.fromEntries(MINTED.map((key) => [key, 'minted']));
const AZURE = ['AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID', 'AZURE_TRUSTED_SIGNING_ENDPOINT'];
const SNAP = 'SNAPCRAFT_STORE_CREDENTIALS';
const SELF_HOSTED = ['WIN_CSC_KEY_PASSWORD', 'WIN_EV_TOKEN_PATH'];
const DEFAULT_SHIP = [SNAP, ...SELF_HOSTED];

// Every key whose entry names the backend as its one reader (the key map's
// "Targets: backend" rows), hard-coded so the case never reads the schema.
const BACKEND_ONLY = [
  'OMEGA_ADMIN_KEY', 'OMEGA_WEBHOOK_KEY', 'OMEGA_NAMESPACE', 'UNSUBSCRIBE_HMAC_KEY',
  'RECAPTCHA_SECRET_KEY', 'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN',
  'SENDGRID_API_KEY', 'BEEHIIV_API_KEY',
  'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY', 'COINBASE_COMMERCE_API_KEY',
  'ANTHROPIC_API_KEY', 'NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY', 'GOOGLE_ANALYTICS_SECRET_BACKEND',
];

/**
 * A brand config with many features on: a real project and the given targets.
 * @param {object} targets - The targets map.
 * @param {object} [extra] - Shared sections beside them.
 * @returns {object} The config.
 */
function brand(targets, extra = {}) {
  return {
    brand: { id: 'acme', name: 'Acme' },
    cloud: REAL_PROJECT,
    ...SITE_KEY,
    ...GA_ID,
    monitoring: { providers: { sentry: { org: 'acme', dsn: 'https://public@o0.ingest.sentry.io/0' } } },
    payment: { providers: { stripe: { publishableKey: 'pk_test_acme' } } },
    ...extra,
    targets,
  };
}

// ─── reCAPTCHA, asked and required ───────────────────────────

const CAPTCHA_BRAND = {
  brand: { id: 'acme', name: 'Acme' },
  cloud: REAL_PROJECT,
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
};

// ─── The ship-format table ──────────────────────────────────────────

const AZURE_BRAND = {
  brand: { id: 'acme', name: 'Acme' },
  cloud: REAL_PROJECT,
  targets: {
    desktop: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } },
  },
};

// ─── A default desktop format owes its keys ─────────────────────────────────

/**
 * A brand with one desktop target carrying the given platforms block.
 * @param {object} [platforms] - The target's platforms block; none when absent.
 * @returns {object} The config.
 */
const desktopBrand = (platforms) => ({
  brand: { id: 'acme', name: 'Acme' },
  cloud: REAL_PROJECT,
  targets: { desktop: platforms ? { type: 'desktop', platforms } : { type: 'desktop' } },
});

describe('env-needs', () => {
  test('ENV_VERBS: the verbs every caller asks the question for', () => {
    assert.deepStrictEqual([...ENV_VERBS].sort(), ['build', 'deploy', 'dev', 'manage', 'onboard', 'publish', 'start', 'status']);
  });

  // ─── No backend target, no backend key ──────────────────────────────
  test('a brand with no backend target is never asked for a key only the backend reads, on any verb', () => {
    const config = brand({ web: { type: 'web' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } });

    for (const verb of ENV_VERBS) {
      for (const target of [undefined, 'web', 'desktop', 'extension']) {
        const leaked = missingEnvKeys(config, {}, { target, verb }).filter((row) => BACKEND_ONLY.includes(row.key));
        assert.deepStrictEqual(pairs(leaked), [], `${verb}${target ? ` on ${target}` : ''}`);
      }
    }

    // The same brand with a backend owes them: the case above is not vacuous
    const withBackend = missingEnvKeys({ ...config, targets: { ...config.targets, backend: { type: 'backend' } } }, {}, { verb: 'manage' });
    assert.ok(withBackend.some((row) => row.key === 'RECAPTCHA_SECRET_KEY'), 'a backend brand is asked for its reCAPTCHA secret');
  });

  // ─── A demo project is local only ───────────────────────────────────
  test('a demo project is never asked for a cloud key, on any verb', () => {
    const config = brand({ web: { type: 'web' }, backend: { type: 'backend' } }, { cloud: DEMO_PROJECT });

    for (const verb of ENV_VERBS) {
      const cloud = missingEnvKeys(config, {}, { verb }).filter((row) => row.service === 'cloud');
      assert.deepStrictEqual(pairs(cloud), [], verb);
    }

    // A real project id is what makes the cloud keys asked
    const real = missingEnvKeys({ ...config, cloud: REAL_PROJECT }, {}, { verb: 'manage' }).filter((row) => row.service === 'cloud');
    assert.deepStrictEqual(pairsFor(real, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']), [
      ['GOOGLE_CLIENT_ID', 'asked'],
      ['GOOGLE_CLIENT_SECRET', 'asked'],
    ]);
  });

  test('the Google client is not the cloud service\'s alone: an AdSense client on a website with no cloud block still asks for the Google client', () => {
    const config = { brand: { id: 'acme', name: 'Acme' }, advertising: { providers: { adsense: { client: 'ca-pub-1' } } }, targets: { web: { type: 'web' } } };

    const advertising = missingEnvKeys(config, {}, { verb: 'manage' }).filter((row) => row.service === 'advertising');
    assert.deepStrictEqual(pairsFor(advertising, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']), [
      ['GOOGLE_CLIENT_ID', 'asked'],
      ['GOOGLE_CLIENT_SECRET', 'asked'],
    ]);
  });

  test('only a demo id silences the cloud ask: a brand with no project id yet still gets the cloud service\'s ask', () => {
    const config = { brand: { id: 'acme', name: 'Acme' }, targets: { web: { type: 'web' }, backend: { type: 'backend' } } };

    const cloud = missingEnvKeys(config, {}, { verb: 'manage' }).filter((row) => row.service === 'cloud');
    assert.deepStrictEqual(pairsFor(cloud, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']), [
      ['GOOGLE_CLIENT_ID', 'asked'],
      ['GOOGLE_CLIENT_SECRET', 'asked'],
    ]);
  });

  test('manage asks for the reCAPTCHA secret while reCAPTCHA is not turned off', () => {
    const rows = missingEnvKeys(CAPTCHA_BRAND, {}, { verb: 'manage' }).filter((row) => row.key === 'RECAPTCHA_SECRET_KEY');
    assert.deepStrictEqual(rows.map(({ key, need, service }) => ({ key, need, service })), [{ key: 'RECAPTCHA_SECRET_KEY', need: 'asked', service: 'captcha' }]);

    const off = { ...CAPTCHA_BRAND, captcha: { providers: { recaptcha: { enabled: false } } } };
    assert.deepStrictEqual(pairsFor(missingEnvKeys(off, {}, { verb: 'manage' }), ['RECAPTCHA_SECRET_KEY']), [], 'turned off, never asked');

    // Asked, and present, is not missing
    assert.deepStrictEqual(pairsFor(missingEnvKeys(CAPTCHA_BRAND, { RECAPTCHA_SECRET_KEY: 'shh' }, { verb: 'manage' }), ['RECAPTCHA_SECRET_KEY']), []);
  });

  test('deploy requires the reCAPTCHA secret only once the site key is set', () => {
    const noSiteKey = missingEnvKeys(CAPTCHA_BRAND, MINTED_ENV, { target: 'backend', verb: 'deploy' });
    assert.deepStrictEqual(pairsFor(noSiteKey, ['RECAPTCHA_SECRET_KEY']), [], 'reCAPTCHA is on, but nothing depends on its secret yet');

    const siteKey = missingEnvKeys({ ...CAPTCHA_BRAND, ...SITE_KEY }, MINTED_ENV, { target: 'backend', verb: 'deploy' });
    assert.deepStrictEqual(pairsFor(siteKey, ['RECAPTCHA_SECRET_KEY']), [['RECAPTCHA_SECRET_KEY', 'required']]);

    // An empty value is an absent one: presence, never shape
    const empty = missingEnvKeys({ ...CAPTCHA_BRAND, ...SITE_KEY }, { ...MINTED_ENV, RECAPTCHA_SECRET_KEY: '' }, { target: 'backend', verb: 'deploy' });
    assert.deepStrictEqual(pairsFor(empty, ['RECAPTCHA_SECRET_KEY']), [['RECAPTCHA_SECRET_KEY', 'required']]);

    // ...and the value itself is never judged
    const set = missingEnvKeys({ ...CAPTCHA_BRAND, ...SITE_KEY }, { ...MINTED_ENV, RECAPTCHA_SECRET_KEY: 'not-a-recaptcha-secret' }, { target: 'backend', verb: 'deploy' });
    assert.deepStrictEqual(pairs(set), []);
  });

  test('publish needs the four Azure keys to ship, and manage asks for them', () => {
    const publish = missingEnvKeys(AZURE_BRAND, {}, { target: 'desktop', verb: 'publish' });
    assert.deepStrictEqual(pairsFor(publish, AZURE), AZURE.map((key) => [key, 'ship']));

    const manage = missingEnvKeys(AZURE_BRAND, {}, { verb: 'manage' });
    assert.deepStrictEqual(pairsFor(manage, AZURE), AZURE.map((key) => [key, 'asked']));

    // Another provider's keys are not this brand's
    const others = ['SSLCOM_USERNAME', 'SSLCOM_PASSWORD', 'SSLCOM_CREDENTIAL_ID', 'DIGICERT_API_KEY', 'DIGICERT_KEYPAIR_ALIAS', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD'];
    assert.deepStrictEqual(pairsFor(publish, others), []);
    assert.deepStrictEqual(pairsFor(manage, others), []);
  });

  test('a desktop target that declares no platforms owes the snap login and the self-hosted pair, on publish, deploy and manage', () => {
    const config = desktopBrand();

    assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target: 'desktop', verb: 'publish' }), DEFAULT_SHIP), DEFAULT_SHIP.map((key) => [key, 'ship']));
    assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target: 'desktop', verb: 'deploy' }), DEFAULT_SHIP), DEFAULT_SHIP.map((key) => [key, 'required']));
    assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { verb: 'manage' }), DEFAULT_SHIP), DEFAULT_SHIP.map((key) => [key, 'asked']));

    // A snap row names the format's path, the one a refusal points at
    const snap = missingEnvKeys(config, {}, { target: 'desktop', verb: 'publish' }).find((row) => row.key === SNAP);
    assert.strictEqual(snap.path, 'platforms.linux.formats.snap');

    // Set, they are not missing
    const env = Object.fromEntries(DEFAULT_SHIP.map((key) => [key, 'set']));
    assert.deepStrictEqual(pairsFor(missingEnvKeys(config, env, { target: 'desktop', verb: 'publish' }), DEFAULT_SHIP), []);
  });

  test('a declared snap owes its login the same as a default one', () => {
    const declared = desktopBrand({ linux: { formats: { snap: { channels: ['stable'] } } } });
    assert.deepStrictEqual(pairsFor(missingEnvKeys(declared, {}, { target: 'desktop', verb: 'publish' }), [SNAP]), [[SNAP, 'ship']]);
  });

  test('the snap login is not owed once the snap or the whole of linux is turned off', () => {
    for (const platforms of [{ linux: { formats: { snap: false } } }, { linux: false }]) {
      const config = desktopBrand(platforms);
      for (const [verb, target] of [['publish', 'desktop'], ['deploy', 'desktop'], ['manage', undefined]]) {
        assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target, verb }), [SNAP]), [], `${JSON.stringify(platforms)} on ${verb}`);
      }
      // Turning the snap off leaves the Windows pair owed
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target: 'desktop', verb: 'publish' }), SELF_HOSTED), SELF_HOSTED.map((key) => [key, 'ship']));
    }
  });

  test('neither self-hosted Windows key is owed once Windows or its installer is turned off', () => {
    for (const platforms of [{ windows: false }, { windows: { formats: { nsis: false } } }]) {
      const config = desktopBrand(platforms);
      for (const [verb, target] of [['publish', 'desktop'], ['deploy', 'desktop'], ['manage', undefined]]) {
        assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target, verb }), SELF_HOSTED), [], `${JSON.stringify(platforms)} on ${verb}`);
      }
      // The snap is still on, so its login is still owed
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target: 'desktop', verb: 'publish' }), [SNAP]), [[SNAP, 'ship']]);
    }
  });

  test('the cloud strategy with Azure owes the four Azure keys and neither self-hosted key', () => {
    const config = desktopBrand({ windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } });

    const publish = missingEnvKeys(config, {}, { target: 'desktop', verb: 'publish' });
    assert.deepStrictEqual(pairsFor(publish, SELF_HOSTED), []);
    assert.deepStrictEqual(pairsFor(publish, AZURE), AZURE.map((key) => [key, 'ship']));
    assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target: 'desktop', verb: 'deploy' }), SELF_HOSTED), []);
  });

  test('a brand with no desktop target owes none of the three default-format keys, on any verb', () => {
    const config = brand({ web: { type: 'web' }, backend: { type: 'backend' }, extension: { type: 'extension' } });

    for (const verb of ENV_VERBS) {
      for (const target of [undefined, 'web', 'backend', 'extension']) {
        assert.deepStrictEqual(pairsFor(missingEnvKeys(config, {}, { target, verb }), DEFAULT_SHIP), [], `${verb}${target ? ` on ${target}` : ''}`);
      }
    }
  });

  test('an extension that ships to one store needs that store\'s keys only', () => {
    const chromeOnly = { ...AZURE_BRAND, targets: { extension: { type: 'extension', platforms: { firefox: false, edge: false } } } };
    const stores = ['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN', 'FIREFOX_API_KEY', 'FIREFOX_API_SECRET', 'EDGE_CLIENT_ID', 'EDGE_API_KEY'];

    assert.deepStrictEqual(pairsFor(missingEnvKeys(chromeOnly, {}, { target: 'extension', verb: 'publish' }), stores), [
      ['CHROME_CLIENT_ID', 'ship'],
      ['CHROME_CLIENT_SECRET', 'ship'],
      ['CHROME_REFRESH_TOKEN', 'ship'],
    ]);
  });

  // ─── The keys OMEGA makes ───────────────────────────────────────────
  test('an absent key OMEGA makes is required for the backend\'s start, a present one is not', () => {
    const config = { brand: { id: 'acme', name: 'Acme' }, cloud: DEMO_PROJECT, targets: { backend: { type: 'backend' } } };

    // The minted four are the only unconditional requirement: a brand with no
    // Stripe account, no GA4 id and no captcha still starts
    assert.deepStrictEqual(pairs(missingEnvKeys(config, {}, { target: 'backend', verb: 'start' })), MINTED.map((key) => [key, 'required']));
    assert.deepStrictEqual(pairs(missingEnvKeys(config, MINTED_ENV, { target: 'backend', verb: 'start' })), []);

    const oneGone = { ...MINTED_ENV };
    delete oneGone.OMEGA_NAMESPACE;
    assert.deepStrictEqual(pairs(missingEnvKeys(config, oneGone, { target: 'backend', verb: 'start' })), [['OMEGA_NAMESPACE', 'required']]);
  });

  // ─── What every brand owes ──────────────────────────────────────────────────
  test('baseMissingKeys: an empty env owes the backend\'s start exactly the minted four', () => {
    const rows = baseMissingKeys({}, { target: 'backend', verb: 'start' });

    assert.deepStrictEqual(pairs(rows), MINTED.map((key) => [key, 'required']));
    // The same rows the one answer gives for a config that says nothing
    assert.deepStrictEqual(rows, missingEnvKeys({}, {}, { target: 'backend', verb: 'start' }));
  });

  test('baseMissingKeys: one function, exported from env-needs.js and the package index', () => {
    assert.strictEqual(typeof baseMissingKeys, 'function');
    assert.strictEqual(require('../../src/env-needs.js').baseMissingKeys, baseMissingKeys);
  });

  test('baseMissingKeys: an env holding the minted four owes nothing', () => {
    assert.deepStrictEqual(baseMissingKeys(MINTED_ENV, { target: 'backend', verb: 'start' }), []);
  });

  test('baseMissingKeys: a website\'s start owes nothing', () => {
    assert.deepStrictEqual(baseMissingKeys({}, { target: 'web', verb: 'start' }), []);
  });

  test('missingConfigKeys: the key a config adds, and none of the keys every brand owes', () => {
    const config = { ...CAPTCHA_BRAND, ...SITE_KEY };
    const added = missingConfigKeys(config, {}, { target: 'backend', verb: 'start' });

    assert.deepStrictEqual(pairs(added), [['RECAPTCHA_SECRET_KEY', 'required']]);
    const base = new Set(baseMissingKeys({}, { target: 'backend', verb: 'start' }).map((row) => row.key));
    assert.deepStrictEqual(added.filter((row) => base.has(row.key)), []);
  });

  // ─── A key required beside another ───────────────────────────────────
  const CLAUDE_BRAND = { brand: { id: 'acme', name: 'Acme' }, cloud: DEMO_PROJECT, targets: { web: { type: 'web' }, backend: { type: 'backend' } } };
  const CLAUDE_ENV = { ...MINTED_ENV, ANTHROPIC_API_KEY: 'made-up' };
  const openaiRows = (rows) => rows.filter((row) => row.key === 'OPENAI_API_KEY').map((row) => row.text);

  test('Anthropic\'s key with no OpenAI key: a backend\'s deploy and start owe OpenAI\'s, and the row names the key that asks for it', () => {
    for (const verb of ['deploy', 'start']) {
      for (const missing of [missingEnvKeys, missingConfigKeys]) {
        assert.deepStrictEqual(openaiRows(missing(CLAUDE_BRAND, CLAUDE_ENV, { target: 'backend', verb })), ['OPENAI_API_KEY (required by ANTHROPIC_API_KEY)'], `${missing.name} for ${verb}`);
      }
    }
  });

  test('that key is owed by no brand as such, by no website and by no brand without a backend', () => {
    const { backend: _backend, ...targets } = CLAUDE_BRAND.targets;

    for (const verb of ['deploy', 'start']) {
      assert.deepStrictEqual(openaiRows(baseMissingKeys(CLAUDE_ENV, { target: 'backend', verb })), [], verb);
      assert.deepStrictEqual(openaiRows(missingEnvKeys(CLAUDE_BRAND, CLAUDE_ENV, { target: 'web', verb })), [], `${verb} on web`);
      assert.deepStrictEqual(openaiRows(missingEnvKeys({ ...CLAUDE_BRAND, targets }, CLAUDE_ENV, { verb })), [], `${verb} with no backend`);
    }
  });

  for (const [what, keys] of [
    ['both keys', { ANTHROPIC_API_KEY: 'made-up', OPENAI_API_KEY: 'made-up' }],
    ['OpenAI\'s key alone', { OPENAI_API_KEY: 'made-up' }],
    ['neither key', {}],
  ]) {
    test(`a backend with ${what} owes no OpenAI key`, () => {
      for (const verb of ['deploy', 'start']) {
        assert.deepStrictEqual(openaiRows(missingEnvKeys(CLAUDE_BRAND, { ...MINTED_ENV, ...keys }, { target: 'backend', verb })), [], verb);
      }
    });
  }

  // ─── The delivery name ──────────────────────────────────────────────
  test('a key present under its delivery name counts as present', () => {
    const config = { brand: { id: 'acme', name: 'Acme' }, cloud: REAL_PROJECT, ...GA_ID, targets: { extension: { type: 'extension' }, backend: { type: 'backend' } } };

    for (const [target, key] of [['extension', 'GOOGLE_ANALYTICS_SECRET_EXTENSION'], ['backend', 'GOOGLE_ANALYTICS_SECRET_BACKEND']]) {
      // Missing under either name: the row names the key a human sets in the brand .env
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, MINTED_ENV, { target, verb: 'deploy' }), [key]), [[key, 'required']], target);

      // A target's own build holds the delivered name, never the brand one
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, { ...MINTED_ENV, GOOGLE_ANALYTICS_SECRET: 'shh' }, { target, verb: 'deploy' }), [key]), [], target);
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, { ...MINTED_ENV, [key]: 'shh' }, { target, verb: 'deploy' }), [key]), [], target);
    }
  });

  test('the GA Measurement Protocol secret is owed by each target that sends with it, and only by its own', () => {
    const config = {
      brand: { id: 'acme', name: 'Acme' },
      cloud: REAL_PROJECT,
      ...GA_ID,
      targets: { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } },
    };
    const GA = ['GOOGLE_ANALYTICS_SECRET_WEB', 'GOOGLE_ANALYTICS_SECRET_BACKEND', 'GOOGLE_ANALYTICS_SECRET_DESKTOP', 'GOOGLE_ANALYTICS_SECRET_EXTENSION', 'GOOGLE_ANALYTICS_SECRET'];

    for (const [target, key] of [['backend', 'GOOGLE_ANALYTICS_SECRET_BACKEND'], ['desktop', 'GOOGLE_ANALYTICS_SECRET_DESKTOP'], ['extension', 'GOOGLE_ANALYTICS_SECRET_EXTENSION']]) {
      assert.deepStrictEqual(pairsFor(missingEnvKeys(config, MINTED_ENV, { target, verb: 'deploy' }), GA), [[key, 'required']], target);
    }

    // A page reports through its own Google tag, so its stream id owes no verb a secret
    const site = { ...config, targets: { web: { type: 'web' } } };
    for (const verb of ENV_VERBS) {
      for (const target of [undefined, 'web']) {
        assert.deepStrictEqual(pairsFor(missingEnvKeys(site, {}, { target, verb }), GA), [], `${verb}${target ? ` on ${target}` : ''}`);
      }
    }

    // No GA4 id, no secret owed anywhere
    const noId = { ...config, analytics: { providers: { google: {} } } };
    assert.deepStrictEqual(pairsFor(missingEnvKeys(noId, MINTED_ENV, { target: 'extension', verb: 'deploy' }), GA), []);
  });

  // ─── Onboarding asks for nothing ────────────────────────────────────
  test('onboarding asks for no key at all', () => {
    const config = brand({ web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } });

    const asked = missingEnvKeys(config, {}, { verb: 'onboard' }).filter((row) => row.need === 'asked');
    assert.deepStrictEqual(pairs(asked), []);

    // The same brand under manage is asked plenty: the case above is not vacuous
    assert.ok(missingEnvKeys(config, {}, { verb: 'manage' }).some((row) => row.need === 'asked'));
  });

  // ─── What one choice in the config owes, and nothing else ──────────────────
  test('the Windows signing strategy owes its own credentials and no other\'s', () => {
    const signing = (value) => ({ brand: { id: 'acme', name: 'Acme' }, cloud: REAL_PROJECT, targets: { desktop: { type: 'desktop', platforms: { windows: { signing: value } } } } });
    const owed = SELF_HOSTED.map((key) => [key, 'required']);

    assert.deepStrictEqual(pairsFor(missingEnvKeys(signing({ strategy: 'self-hosted' }), {}, { target: 'desktop', verb: 'deploy' }), SELF_HOSTED), owed);
    // Self-hosted is the default, so a desktop target that writes no strategy owes the same pair
    assert.deepStrictEqual(pairsFor(missingEnvKeys(signing({}), {}, { target: 'desktop', verb: 'deploy' }), SELF_HOSTED), owed);
    // A brand on the cloud strategy owes no EV token
    assert.deepStrictEqual(pairsFor(missingEnvKeys(signing({ strategy: 'cloud', cloud: { provider: 'azure' } }), {}, { target: 'desktop', verb: 'deploy' }), SELF_HOSTED), []);
  });

  test('the Sentry token is asked once Sentry is chosen, before any Sentry project exists', () => {
    const base = { brand: { id: 'acme', name: 'Acme' }, cloud: REAL_PROJECT, targets: { web: { type: 'web' } } };
    const chosen = { ...base, monitoring: { providers: { sentry: { org: 'acme' } } } };

    assert.deepStrictEqual(pairsFor(missingEnvKeys(chosen, {}, { verb: 'manage' }), ['SENTRY_AUTH_TOKEN']), [['SENTRY_AUTH_TOKEN', 'asked']]);
    assert.deepStrictEqual(pairsFor(missingEnvKeys(base, {}, { verb: 'manage' }), ['SENTRY_AUTH_TOKEN']), [], 'no Sentry, no token');
  });

  test('a pattern family has no fixed name, so it is never returned', () => {
    const config = brand({ web: { type: 'web' }, backend: { type: 'backend' } });

    for (const verb of ENV_VERBS) {
      const family = missingEnvKeys(config, { CONNECTIONS_ACME_CLIENT_ID: '' }, { target: 'backend', verb }).filter((row) => /^CONNECTIONS_/.test(row.key));
      assert.deepStrictEqual(family, [], verb);
    }
  });

  test('every row names its key, one of the three needs, and a service, once per (key, service) pair', () => {
    const config = brand({ web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } });

    for (const verb of ENV_VERBS) {
      const rows = missingEnvKeys(config, {}, { verb });
      for (const row of rows) {
        // Beside these a row may carry the rule's text, for the caller that prints it
        assert.strictEqual(typeof row.key, 'string', `${verb}: a key`);
        assert.ok(['required', 'asked', 'ship'].includes(row.need), `${verb}: ${row.key} is ${row.need}`);
        assert.strictEqual(typeof row.service, 'string', `${verb}: ${row.key}`);
      }
      // Several services may ask for one key, so a row is one (key, service) pair
      const pairsSeen = rows.map((row) => `${row.key} ${row.service}`);
      assert.strictEqual(new Set(pairsSeen).size, pairsSeen.length, `${verb}: no (key, service) pair twice`);
    }
  });
});
