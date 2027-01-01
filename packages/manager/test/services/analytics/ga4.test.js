/**
 * Analytics service tests: GA4 streams and the Firebase link against a
 * method-level recording fake of the Analytics Admin API, plus the Meta and
 * TikTok pixel provisioning and token checks, and what a refused write does.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');

const { OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const service = require('../../../src/services/analytics/index.js');
const { MetaMarketingAPI } = require('../../../src/services/analytics/lib/meta-api.js');
const { TikTokBusinessAPI } = require('../../../src/services/analytics/lib/tiktok-api.js');
const { resolveGoogleProperty } = require('../../../src/services/analytics/lib/property-flow.js');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { denied } = require('../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

/** The brand .env the analytics service writes each stream secret into. */
const readEnv = (brandRoot) => jetpack.read(join(brandRoot, '.env')) || '';

/** The measurement id of each target that has one in the brand's omega.json5, by the target's name. */
const measurementIds = (brandRoot) => Object.fromEntries(Object.entries(JSON5.parse(readConfigSource(brandRoot)).targets)
  .map(([name, target]) => [name, target.analytics?.providers?.google?.id])
  .filter(([, id]) => id));

// Tests must never see real credentials from the shell environment, nor a stream
// secret: the handler seeds its fallback from the env it is handed
applyEnv([
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN',
  ...['web', 'backend', 'desktop', 'extension', 'mobile'].map((target) => `GOOGLE_ANALYTICS_SECRET_${target.toUpperCase()}`),
]);

const DOMAIN = 'fixture-brand.test';
const ACCOUNT = '999888';
const PROPERTY = '123456';
const PROJECT = 'fixture-proj';
const PROJECT_NUMBER = '123456789';

// All enhanced-measurement keys enabled — matches the manager defaults
const ENHANCED_ALL = structuredClone(DEFAULTS.analytics.providers.google.enhancedMeasurement);

const WEB_STREAM = {
  name: `properties/${PROPERTY}/dataStreams/101`,
  type: 'WEB_DATA_STREAM',
  displayName: 'Fixture Brand - Website',
  webStreamData: { defaultUri: `https://${DOMAIN}`, measurementId: 'G-WEB1' },
};
const BACKEND_STREAM = {
  name: `properties/${PROPERTY}/dataStreams/102`,
  type: 'WEB_DATA_STREAM',
  displayName: 'Fixture Brand - Backend',
  webStreamData: { defaultUri: `https://api.${DOMAIN}`, measurementId: 'G-BACK1' },
};
// The stream Firebase auto-creates when linking, already normalized
const FIREBASE_STREAM = {
  name: `properties/${PROPERTY}/dataStreams/103`,
  type: 'WEB_DATA_STREAM',
  displayName: 'Fixture Brand - Firebase',
  webStreamData: { defaultUri: `https://${PROJECT}.firebaseapp.com`, measurementId: 'G-FIREBASE1' },
};
const CLEAN_SECRET = {
  name: `properties/${PROPERTY}/dataStreams/101/measurementProtocolSecrets/s1`,
  displayName: 'Secret',
  secretValue: 'cleansecret123',
};
const OUR_LINK = { name: `properties/${PROPERTY}/firebaseLinks/fl1`, project: `projects/${PROJECT_NUMBER}` };

// What the cloud service leaves in config (messagingSenderId IS the project
// number): the google ops read both from there
const FIREBASE_SDK_CONFIG = { measurementId: 'G-FIREBASE1', messagingSenderId: PROJECT_NUMBER };

// ─── Fixtures ────────────────────────────────────────────────────────────────

// Every run gets a writeback-ready root: the stream reconcile lands each
// target's measurement id in omega.json5, and the pixel provisioning lands
// the pixel ids, so a fixture root without a real config file is not a
// runnable brand.
const FIXTURE_CONFIG = `{
  // Fixture Brand — analytics writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  cloud: { config: { projectId: 'fixture-proj' } },
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
}
`;

function brandConfig({
  url = `https://${DOMAIN}`, targets = { web: { type: 'web' }, backend: { type: 'backend' } }, google = true,
  metaId = null, tiktokId = null, metaAccount = null, tiktokAccount = null,
  metaDisabled = false, firebase = true,
} = {}) {
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url },
    analytics: structuredClone(DEFAULTS.analytics),
    cloud: { config: { projectId: PROJECT, ...(firebase ? FIREBASE_SDK_CONFIG : {}) } },
    targets,
  };
  if (google) {
    config.analytics.providers.google.accountId = ACCOUNT;
    config.analytics.providers.google.propertyId = PROPERTY;
  }
  config.analytics.providers.meta.id = metaId;
  config.analytics.providers.meta.accountId = metaAccount;
  config.analytics.providers.tiktok.id = tiktokId;
  config.analytics.providers.tiktok.accountId = tiktokAccount;
  // The tri-state opt-out: an unconfigured Meta half ASKS in a TTY, so
  // every interactive test that isn't about Meta turns it off the same way a
  // brand would
  if (metaDisabled) {
    config.analytics.providers.meta = false;
  }
  return config;
}

/**
 * Stub the real browser launch: devkit's one opener, the moment a human
 * would see the page.
 */
function stubBrowser(t, onOpen) {
  const opener = require('@omega.js/devkit/open');
  const opened = [];

  t.mock.method(opener, 'openExternal', async (url) => {
    opened.push(url);
    onOpen?.(url);
    return true;
  });

  return { opened };
}

const READ_METHODS = [
  'getProperty', 'listDataStreams', 'getEnhancedMeasurementSettings',
  'listMeasurementProtocolSecrets', 'listFirebaseLinks', 'listAccounts', 'listProperties',
];
const MUTATING_METHODS = [
  'createProperty', 'createWebDataStream', 'updateDataStream', 'updateEnhancedMeasurementSettings',
  'createMeasurementProtocolSecret', 'deleteMeasurementProtocolSecret',
  'createFirebaseLink', 'deleteFirebaseLink',
];

/**
 * Recording fake GoogleAnalyticsAPI. Static values are cloned per call,
 * functions are called with the method args (throw inside one to simulate an
 * API error). A method with no configured response throws — so the converged
 * no-op test fails LOUDLY on any unexpected mutation.
 */
function fakeAnalytics(responses = {}) {
  const api = { calls: [] };

  for (const method of [...READ_METHODS, ...MUTATING_METHODS]) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeAnalytics: no response configured for ${method}(${JSON.stringify(args)})`);
      }
      const value = responses[method];
      return typeof value === 'function' ? await value(...args) : structuredClone(value);
    };
  }

  api.mutations = () => api.calls.filter((c) => MUTATING_METHODS.includes(c.method));
  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

/** Everything a fully converged two-target brand reads. */
function convergedResponses() {
  return {
    getProperty: { name: `properties/${PROPERTY}`, displayName: `Fixture Brand (${DOMAIN})` },
    listDataStreams: [WEB_STREAM, BACKEND_STREAM, FIREBASE_STREAM],
    getEnhancedMeasurementSettings: ENHANCED_ALL,
    listMeasurementProtocolSecrets: [CLEAN_SECRET],
    listFirebaseLinks: [OUR_LINK],
  };
}

// Each run has an env of its own with the pixel tokens it is given, unless `options` names one.
function runService(config, { analytics, meta, tiktok, options = {}, metaToken, tiktokToken, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || makeBrandRoot(FIXTURE_CONFIG), // every run may write config/omega.json5
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.analytics,
    options: { env: ownEnv({ META_ACCESS_TOKEN: metaToken, TIKTOK_ACCESS_TOKEN: tiktokToken }), ...options },
    analyticsApi: analytics,
    metaApi: meta,
    tiktokApi: tiktok,
  });
}

// ─── Pixel provisioning ───────────────────────────────────────────────
// Meta is LIVE; TikTok rides the SAME flow but no brand carries its token
// yet, so every real run of the TikTok half ends at the warned guidance.

const PIXEL_METHODS = ['listAdAccounts', 'listPixels', 'createPixel'];

/**
 * Recording fake pixel client — meta and tiktok share the normalized
 * { id, name } surface, so one fake serves both. An unconfigured method
 * throws, which is how the converged tests prove nothing was called.
 */
function fakePixelApi(responses = {}) {
  const api = { calls: [] };

  for (const method of PIXEL_METHODS) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakePixelApi: no response configured for ${method}(${JSON.stringify(args)})`);
      }
      const value = responses[method];
      return typeof value === 'function' ? await value(...args) : structuredClone(value);
    };
  }

  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

// ─── What a provider refuses ──────────────────────────────────────────

// The stream Firebase makes when it links, before omega names it
const AUTO_STREAM = {
  name: `properties/${PROPERTY}/dataStreams/103`,
  type: 'WEB_DATA_STREAM',
  displayName: 'Web App',
  webStreamData: { measurementId: 'G-FIREBASE1' },
};

/** What Google may refuse: the step it fails, and how the property differs. */
const REFUSALS = {
  'a stream': { step: 'google-streams', drift: { listDataStreams: [BACKEND_STREAM, FIREBASE_STREAM], createWebDataStream: denied } },
  'the name of a stream': {
    step: 'google-streams',
    drift: { listDataStreams: [{ ...WEB_STREAM, displayName: 'Old Stream Name' }, BACKEND_STREAM, FIREBASE_STREAM], updateDataStream: denied },
  },
  'the settings of a stream': {
    step: 'google-streams',
    drift: { getEnhancedMeasurementSettings: { ...ENHANCED_ALL, scrollsEnabled: false }, updateEnhancedMeasurementSettings: denied },
  },
  'an API secret': { step: 'google-streams', drift: { listMeasurementProtocolSecrets: [], createMeasurementProtocolSecret: denied } },
  'the link to the Firebase project': {
    step: 'google-firebase-link',
    drift: { listFirebaseLinks: [], listAccounts: [], listProperties: [], createFirebaseLink: denied },
  },
  'the name of the stream Firebase made': {
    step: 'google-firebase-link',
    drift: { listDataStreams: [WEB_STREAM, BACKEND_STREAM, AUTO_STREAM], updateDataStream: denied },
  },
};

// Google's answer until the owner accepts its data terms on the property's own page
function termsNotAccepted() {
  throw new Error('HTTP 403: User Data Collection Acknowledgement required.');
}

// ─── Near-zero-input Meta pass ─────────────────────────────────────────
// The run acquires what it needs instead of demanding it in config first: the
// token via the Enter-gated walk to the page that mints it, the ad account from
// the token itself. `providers.meta: false` is the off switch for all of it.

const AD_ACCOUNT = { id: '1234567890', name: 'Fixture Brand Ads' };
const SYSTEM_USERS_URL = 'https://business.facebook.com/settings/system-users';

// ─── Company-default GA account ──────────────────────────────────────
// A company-managed brand inherits `analytics.providers.google.accountId`, and
// the flow says so with a dim note instead of prompting. An explicit brand
// value wins and gets no note; the picker stays the fallback.

const COMPANY_NOTE = 'defaulting to company account';

// ─── Pixel API clients ────────────────────────────────────────────────
// The clients are the ONLY place the platform request shapes live. Meta's is
// proven against the live Marketing API; TikTok's is the SCAFFOLD half —
// pinning it here is what makes the flip a token, not a rewrite.

/** Record every fetch for the case <t>, answering the Nth call with the Nth response (the last one repeats). */
function stubFetch(t, ...responses) {
  const calls = [];

  t.mock.method(global, 'fetch', async (url, options = {}) => {
    calls.push({ url, options });
    const response = responses[Math.min(calls.length, responses.length) - 1];
    return {
      ok: response.ok !== false,
      status: response.status || 200,
      text: async () => JSON.stringify(response.body),
    };
  });

  return { calls };
}

describe('analytics', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('analytics: skips when no provider is configured', async () => {
    const result = await runService(brandConfig({ google: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no analytics providers configured/);
  });

  test('analytics: analytics.enabled = false skips the service', async () => {
    const config = brandConfig();
    config.analytics.enabled = false;

    const result = await runService(config, { analytics: fakeAnalytics() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /analytics\.enabled/);
  });

  test('analytics: google-only config without credentials skips the service', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /GOOGLE_CLIENT_ID/);
  });

  test('analytics: no propertyId filters the google operations; pixel checks still run', async () => {
    // No fake API injected — if the filter failed, google-streams would crash
    const result = await runService(brandConfig({ google: false, metaId: 'PIXEL123' }));

    assert.strictEqual(result.status, 'warned'); // meta id configured but no token
    assert.strictEqual(result.output.meta.pixelId, 'PIXEL123');
    assert.strictEqual(result.output.meta.tokenConfigured, false);
    assert.strictEqual(result.output?.streams, undefined); // google-streams never ran
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('analytics: a fully converged brand is a zero-mutation no-op across all 4 operations', async () => {
    const api = fakeAnalytics(convergedResponses());

    const result = await runService(brandConfig({ metaId: 'PIXEL123', tiktokId: 'TT123' }), {
      analytics: api,
      metaToken: 'meta-token',
      tiktokToken: 'tiktok-token',
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.mutations().length, 0);
    assert.strictEqual(result.changes, undefined);

    assert.strictEqual(result.output.meta.tokenConfigured, true);
    assert.strictEqual(result.output.tiktok.tokenConfigured, true);
  });

  // ─── What a provider refuses ─────────────────────────────────────────────────
  for (const [what, { step, drift }] of Object.entries(REFUSALS)) {
    test(`${step}: ${what} refused fails the step with Google's reason, and the later steps run`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const meta = fakePixelApi({ listPixels: [{ id: 'PX-EXISTING', name: 'Fixture Brand' }] });

      const result = await runService(brandConfig({ metaAccount: '1234567890' }), {
        analytics: fakeAnalytics({ ...convergedResponses(), ...drift }), meta, metaToken: 'meta-token',
      });

      assertRefusedAlone(result, step, /The caller does not have permission/);
      assert.strictEqual(meta.callsTo('listPixels').length, 1, 'the step after both ran');
    });
  }

  test('google-streams: one target\'s stream refused leaves the other\'s made, and nothing is asked for the one that is not there', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [FIREBASE_STREAM],
      createWebDataStream: (propertyId, { defaultUri }) => (defaultUri === `https://${DOMAIN}` ? denied() : BACKEND_STREAM),
    });

    const result = await runService(brandConfig(), { analytics: api, brandRoot });

    assertRefusedAlone(result, 'google-streams', /The caller does not have permission/);
    assert.deepStrictEqual(ended(result, 'google-streams').toSorted(), ['failed', 'made']);
    assert.deepStrictEqual(measurementIds(brandRoot), { backend: 'G-BACK1' });
    assert.deepStrictEqual(api.callsTo('listMeasurementProtocolSecrets').map(({ args }) => args[1]), ['102']);
  });

  for (const [provider, account, reason] of [
    ['meta', { metaAccount: '1234567890' }, 'Meta API error (400): (#200) Requires ads_management permission'],
    ['tiktok', { tiktokAccount: '7000000000000000001', metaDisabled: true }, 'TikTok API error (40002): Advertiser not authorized'],
  ]) {
    test(`${provider}-pixel: a refused pixel fails the step with the platform's reason, and nothing is saved`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
      const pixels = fakePixelApi({ listPixels: [], createPixel: () => { throw new Error(reason); } });

      const result = await runService(brandConfig({ google: false, ...account }), { [provider]: pixels, [`${provider}Token`]: 'fixture-token', brandRoot });

      assertRefusedAlone(result, `${provider}-pixel`, new RegExp(escapeRegex(reason)));
      assert.strictEqual(readConfigSource(brandRoot), FIXTURE_CONFIG);
    });
  }

  // ─── Stream reconciliation ───────────────────────────────────────────────────
  test('analytics: missing streams are created with the per-target URI and display name', async () => {
    let nextId = 200;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [], // property has no streams at all
      // No firebase state in this test → the link must match by project ID
      listFirebaseLinks: [{ name: `properties/${PROPERTY}/firebaseLinks/fl1`, project: `projects/${PROJECT}` }],
      createWebDataStream: (propertyId, { defaultUri, displayName }) => ({
        name: `properties/${PROPERTY}/dataStreams/${++nextId}`,
        type: 'WEB_DATA_STREAM',
        displayName,
        webStreamData: { defaultUri, measurementId: `G-NEW${nextId}` },
      }),
    });

    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const result = await runService(brandConfig(), { analytics: api, brandRoot });

    const creates = api.callsTo('createWebDataStream');
    assert.strictEqual(creates.length, 2);
    assert.deepStrictEqual(creates[0].args[1], { defaultUri: `https://${DOMAIN}`, displayName: 'Fixture Brand - Website' });
    assert.deepStrictEqual(creates[1].args[1], { defaultUri: `https://api.${DOMAIN}`, displayName: 'Fixture Brand - Backend' });

    assert.deepStrictEqual(ended(result), ['made', 'made']);
    assert.deepStrictEqual(measurementIds(brandRoot), { web: 'G-NEW201', backend: 'G-NEW202' });
    // Correctly-named creations need no rename
    assert.strictEqual(api.callsTo('updateDataStream').length, 0);
  });

  test('analytics: streams follow the NAMES a brand declares, typed by their own type', async () => {
    let nextId = 300;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [],
      listFirebaseLinks: [{ name: `properties/${PROPERTY}/firebaseLinks/fl1`, project: `projects/${PROJECT}` }],
      createWebDataStream: (propertyId, { defaultUri, displayName }) => ({
        name: `properties/${PROPERTY}/dataStreams/${++nextId}`,
        type: 'WEB_DATA_STREAM',
        displayName,
        webStreamData: { defaultUri, measurementId: `G-NEW${nextId}` },
      }),
    });

    const config = brandConfig({
      targets: {
        web: { type: 'web' },
        community: { type: 'web' },
        api: { type: 'backend' },
      },
    });
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    await runService(config, { analytics: api, brandRoot });

    const creates = api.callsTo('createWebDataStream').map((call) => call.args[1]);
    assert.deepStrictEqual(creates, [
      // The type-named web target is the brand url; the second web target is its
      // own subdomain, resolved by targetUrl, never a second root-domain stream
      { defaultUri: `https://${DOMAIN}`, displayName: 'Fixture Brand - Website' },
      { defaultUri: `https://community.${DOMAIN}`, displayName: 'Fixture Brand - Website' },
      // A backend NAMED api keeps the backend's virtual subdomain + display name
      { defaultUri: `https://api.${DOMAIN}`, displayName: 'Fixture Brand - Backend' },
    ]);

    // Everything downstream is keyed by the NAME the brand declared
    assert.deepStrictEqual(measurementIds(brandRoot), { web: 'G-NEW301', community: 'G-NEW302', api: 'G-NEW303' });
  });

  test('analytics: a brand on a default Pages host streams its website and its Cloud Functions API, and no other target', async () => {
    let nextId = 400;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [],
      listFirebaseLinks: [{ name: `properties/${PROPERTY}/firebaseLinks/fl1`, project: `projects/${PROJECT}` }],
      createWebDataStream: (propertyId, { defaultUri, displayName }) => ({
        name: `properties/${PROPERTY}/dataStreams/${++nextId}`,
        type: 'WEB_DATA_STREAM',
        displayName,
        webStreamData: { defaultUri, measurementId: `G-NEW${nextId}` },
      }),
    });

    const config = brandConfig({
      url: 'https://dreamr-design.github.io/dreamr-web',
      targets: { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' } },
    });
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    await runService(config, { analytics: api, brandRoot });

    assert.deepStrictEqual(api.callsTo('createWebDataStream').map((call) => call.args[1]), [
      { defaultUri: 'https://dreamr-design.github.io/dreamr-web', displayName: 'Fixture Brand - Website' },
      { defaultUri: `https://us-central1-${PROJECT}.cloudfunctions.net/omega_api`, displayName: 'Fixture Brand - Backend' },
    ]);
    assert.deepStrictEqual(Object.keys(measurementIds(brandRoot)), ['web', 'backend'], 'a desktop has no address on a Pages host');
  });

  test('analytics: a brand.url with a path gives an app\'s stream its address on the bare domain', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      createWebDataStream: (propertyId, { defaultUri, displayName }) => ({
        name: `properties/${PROPERTY}/dataStreams/501`,
        type: 'WEB_DATA_STREAM',
        displayName,
        webStreamData: { defaultUri, measurementId: 'G-NEW501' },
      }),
    });

    await runService(brandConfig({ url: `https://${DOMAIN}/shop`, targets: { desktop: { type: 'desktop' } } }), { analytics: api });

    assert.deepStrictEqual(api.callsTo('createWebDataStream').map(({ args }) => args[1].defaultUri), [`https://desktop.${DOMAIN}`]);
  });

  // ─── Measurement id → config ──────────────────────────────────────────
  // A stream id lands in the config, not in .omega/state.json alone: each target's
  // `analytics.providers.google.id` is what its Measurement Protocol secret pairs
  // with.
  test('analytics: each target measurement id lands in targets.<name>.analytics.providers.google.id', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const api = fakeAnalytics(convergedResponses());

    await runService(brandConfig(), { analytics: api, brandRoot });

    const written = readConfigSource(brandRoot);
    assert.match(written, /targets:[\s\S]*web:[\s\S]*analytics:[\s\S]*google:[\s\S]*id: "G-WEB1"/);
    assert.match(written, /backend:[\s\S]*analytics:[\s\S]*google:[\s\S]*id: "G-BACK1"/);
    // The per-surface override never touches the shared block: nothing lands at
    // the config's TOP level, only inside each target's entry
    assert.doesNotMatch(written, /^ {2}analytics:/m, 'shared analytics block untouched');
    assert.ok(written.includes('// Fixture Brand — analytics writeback target'), 'comments survive');
  });

  test('analytics: a config already carrying the measurement ids is left byte-identical', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const first = fakeAnalytics(convergedResponses());
    await runService(brandConfig(), { analytics: first, brandRoot });

    const landed = readConfigSource(brandRoot);
    const config = brandConfig();
    config.targets = {
      web: { type: 'web', analytics: { providers: { google: { id: 'G-WEB1' } } } },
      backend: { type: 'backend', analytics: { providers: { google: { id: 'G-BACK1' } } } },
    };

    const second = fakeAnalytics(convergedResponses());
    await runService(config, { analytics: second, brandRoot });

    assert.strictEqual(readConfigSource(brandRoot), landed, 'converged rerun writes nothing');
  });

  test('analytics: displayName drift renames the stream without creating', async () => {
    const drifted = structuredClone(WEB_STREAM);
    drifted.displayName = 'Old Stream Name';

    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [drifted, FIREBASE_STREAM],
      updateDataStream: {},
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('createWebDataStream').length, 0);
    const renames = api.callsTo('updateDataStream');
    assert.strictEqual(renames.length, 1);
    assert.deepStrictEqual(renames[0].args[2], { displayName: 'Fixture Brand - Website' });
  });

  test('analytics: enhanced measurement is patched only on drift (omega-manager patched every run)', async () => {
    const driftedSettings = { ...ENHANCED_ALL, scrollsEnabled: false };

    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      getEnhancedMeasurementSettings: driftedSettings,
      updateEnhancedMeasurementSettings: {},
    });

    await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    const patches = api.callsTo('updateEnhancedMeasurementSettings');
    assert.strictEqual(patches.length, 1);
    assert.deepStrictEqual(patches[0].args[2], ENHANCED_ALL);
  });

  test('analytics: an unclean secret is regenerated until clean', async () => {
    const uncleanSecret = { ...CLEAN_SECRET, secretValue: 'dirty-secret_1' };
    const created = ['still_dirty', 'finallyclean'];
    let createCount = 0;

    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listMeasurementProtocolSecrets: [uncleanSecret],
      createMeasurementProtocolSecret: () => ({
        name: `properties/${PROPERTY}/dataStreams/101/measurementProtocolSecrets/new${createCount}`,
        displayName: 'Secret',
        secretValue: created[createCount++],
      }),
      deleteMeasurementProtocolSecret: { deleted: true },
    });

    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const env = ownEnv();
    await runService(brandConfig({ targets: { web: { type: 'web' } } }), { analytics: api, brandRoot, options: { env } });

    // Original unclean + first regeneration deleted; two creates until clean
    assert.strictEqual(api.callsTo('deleteMeasurementProtocolSecret').length, 2);
    assert.strictEqual(api.callsTo('createMeasurementProtocolSecret').length, 2);
    // The clean secret's home is the brand .env (and the run's env), never omega.json5
    assert.match(readEnv(brandRoot), /GOOGLE_ANALYTICS_SECRET_WEB="finallyclean"/);
    assert.ok(env.GOOGLE_ANALYTICS_SECRET_WEB === 'finallyclean', 'the run\'s env holds the secret');
    assert.ok(!readConfigSource(brandRoot).includes('finallyclean'));
  });

  test('analytics: the data-collection acknowledgement gate warns with its name instead of failing', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listMeasurementProtocolSecrets: termsNotAccepted,
      createMeasurementProtocolSecret: termsNotAccepted,
    });

    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), { analytics: api, brandRoot });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['google-streams']);
    assert.match(result.warned[0].reason, /data terms.*finish it with npx omega manage --service=analytics$/);
    assert.strictEqual(readEnv(brandRoot), ''); // no secret resolved, nothing written
    assert.ok(!ended(result).includes('made'), 'none is said to be made');
  });

  test('analytics: interactive acknowledgement: Enter-gated open, retry poll lands the secret in ONE run', async (t) => {
    // the opener is the moment the human sees the page, so the stub "acks"
    let acked = false;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listMeasurementProtocolSecrets: termsNotAccepted,
      createMeasurementProtocolSecret: () => {
        if (!acked) termsNotAccepted();
        return { name: `properties/${PROPERTY}/dataStreams/101/measurementProtocolSecrets/s9`, displayName: 'Secret', secretValue: 'freshcleansecret' };
      },
    });

    const browser = stubBrowser(t, () => { acked = true; });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    try {
      const run = runService(brandConfig({ targets: { web: { type: 'web' } }, metaDisabled: true }), {
        analytics: api, brandRoot,
        });

      await tty.answer('Press Enter to open the data-collection acknowledgement page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.match(readEnv(brandRoot), /GOOGLE_ANALYTICS_SECRET_WEB="freshcleansecret"/);
      assert.strictEqual(result.status, 'success', 'the acknowledged run finishes green — no rerun needed');
      assert.match(browser.opened[0], /analytics\.google\.com/);
    } finally {
      tty.close();
    }
  });

  test('analytics: firebase-link derives the project from cloud.config — its ONE home', async () => {
    const config = brandConfig({ targets: { web: { type: 'web' } } });
    // BOTH halves come from cloud.config: the id, and the project NUMBER the
    // link may reference instead
    config.cloud = { provider: 'firebase', config: { projectId: PROJECT, ...FIREBASE_SDK_CONFIG } };

    const api = fakeAnalytics(convergedResponses());
    const result = await runService(config, { analytics: api });

    assert.strictEqual(result.status, 'success');
    assert.ok(api.callsTo('listFirebaseLinks').length > 0, 'the link op ran instead of skipping on a missing cloud.config.projectId');
    assert.strictEqual(api.mutations().length, 0, 'converged link stays a no-op');
  });

  test('analytics: a configured propertyId that does not exist warns', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      getProperty: null,
      listDataStreams: [FIREBASE_STREAM],
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    assert.strictEqual(result.status, 'warned');
    assert.ok(operationsOf(result.warned).includes('google-streams'));
    assert.strictEqual(api.mutations().length, 0);
  });

  test('analytics: firebase measurementId missing from the property warns of a cross-link', async () => {
    // Property carries only the web stream — Firebase's G-FIREBASE1 lives elsewhere
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM],
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
  });

  // ─── Firebase link ───────────────────────────────────────────────────────────
  test('analytics: a link on the wrong property is moved to the configured one', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listFirebaseLinks: (propertyId) => (propertyId === '777'
        ? [{ name: 'properties/777/firebaseLinks/fl9', project: `projects/${PROJECT_NUMBER}` }]
        : []),
      listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: [{ name: 'properties/777', displayName: 'Wrong Property' }],
      deleteFirebaseLink: { deleted: true },
      createFirebaseLink: { name: `properties/${PROPERTY}/firebaseLinks/fl2` },
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    const deletes = api.callsTo('deleteFirebaseLink');
    assert.strictEqual(deletes.length, 1);
    assert.deepStrictEqual(deletes[0].args, ['777', 'fl9']);
    const creates = api.callsTo('createFirebaseLink');
    assert.strictEqual(creates.length, 1);
    assert.deepStrictEqual(creates[0].args, [PROPERTY, PROJECT]);
    assert.strictEqual(result.status, 'success');
  });

  test('analytics: a link Google will not remove from the wrong property fails the step, and none is made on the right one', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeAnalytics({
      ...convergedResponses(),
      listFirebaseLinks: (propertyId) => (propertyId === '777'
        ? [{ name: 'properties/777/firebaseLinks/fl9', project: `projects/${PROJECT_NUMBER}` }]
        : []),
      listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: [{ name: 'properties/777', displayName: 'Wrong Property' }],
      deleteFirebaseLink: denied,
    });

    const result = await runService(brandConfig(), { analytics: api });

    assertRefusedAlone(result, 'google-firebase-link', /The caller does not have permission/);
    assert.deepStrictEqual(api.callsTo('createFirebaseLink'), []);
  });

  // the delete and the create are ONE walk's work. GA holds a
  // just-deleted link for a moment and answers the create with a precondition
  // failure — the run waits that out (skip allowed) instead of owing a rerun.
  test('analytics: the create waits out GA\'s hold on the just-deleted link and links in the SAME walk', async () => {
    let attempts = 0;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listFirebaseLinks: (propertyId) => (propertyId === '777'
        ? [{ name: 'properties/777/firebaseLinks/fl9', project: `projects/${PROJECT_NUMBER}` }]
        : []),
      listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: [{ name: 'properties/777', displayName: 'Wrong Property' }],
      deleteFirebaseLink: { deleted: true },
      createFirebaseLink: () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error('HTTP 400: Precondition check failed.');
        }
        return { name: `properties/${PROPERTY}/firebaseLinks/fl2` };
      },
    });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ targets: { web: { type: 'web' } }, metaDisabled: true }), { analytics: api });

      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success', 'the link landed in this walk: nothing is owed to a rerun');
      assert.strictEqual(api.callsTo('createFirebaseLink').length, 3, 'the create was retried on a later tick, not abandoned');
    } finally {
      tty.close();
    }
  });

  test('analytics: skipping the link wait warns with the reason the summary prints', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listFirebaseLinks: (propertyId) => (propertyId === '777'
        ? [{ name: 'properties/777/firebaseLinks/fl9', project: `projects/${PROJECT_NUMBER}` }]
        : []),
      listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: [{ name: 'properties/777', displayName: 'Wrong Property' }],
      deleteFirebaseLink: { deleted: true },
      createFirebaseLink: () => {
        throw new Error('HTTP 400: Precondition check failed.');
      },
    });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ targets: { web: { type: 'web' } }, metaDisabled: true }), { analytics: api });

      await tty.answer('(enter)=check now, (s)=skip', 's');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.strictEqual(result.failed, undefined);
      assert.deepStrictEqual(operationsOf(result.warned), ['google-firebase-link']);
      assert.match(result.warned[0].reason, /link/i);
    } finally {
      tty.close();
    }
  });

  // The app's id exists once the project is linked, which comes after the cloud service saved the app's settings
  test('analytics: the id of the stream Firebase makes on linking is saved in this run, and a second run changes nothing', async (t) => {
    captureConsole(t);
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    let made = null;
    const api = fakeAnalytics({
      ...convergedResponses(),
      listFirebaseLinks: () => (made ? [OUR_LINK] : []),
      listAccounts: [],
      listProperties: [],
      createFirebaseLink: () => { made = structuredClone(AUTO_STREAM); return OUR_LINK; },
      listDataStreams: () => structuredClone([WEB_STREAM, BACKEND_STREAM, made].filter(Boolean)),
      updateDataStream: (propertyId, streamId, { webStreamData, ...updates }) => {
        Object.assign(made, updates, { webStreamData: { ...made.webStreamData, ...webStreamData } });
        return {};
      },
    });
    const config = brandConfig();
    delete config.cloud.config.measurementId;

    const result = await runService(config, { analytics: api, brandRoot });

    assert.strictEqual(result.failed, undefined, JSON.stringify(result.failed));
    const saved = readConfigSource(brandRoot);
    assert.strictEqual(JSON5.parse(saved).cloud.config.measurementId, 'G-FIREBASE1');

    const writes = api.mutations().length;
    const next = brandConfig();
    next.cloud.config.measurementId = JSON5.parse(saved).cloud.config.measurementId;
    await runService(next, { analytics: api, brandRoot });

    assert.strictEqual(api.mutations().length, writes);
    assert.strictEqual(readConfigSource(brandRoot), saved);
  });

  test('analytics: a property linked to a DIFFERENT firebase project warns (not ours to break)', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, FIREBASE_STREAM],
      listFirebaseLinks: [{ name: `properties/${PROPERTY}/firebaseLinks/fl3`, project: 'projects/someone-elses-project' }],
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['google-firebase-link']);
    assert.match(result.warned[0].reason, /project/);
    assert.strictEqual(api.mutations().length, 0);
  });

  test('analytics: the Firebase auto-stream ("Web App", no URI) is normalized after link check', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listDataStreams: [WEB_STREAM, AUTO_STREAM],
      updateDataStream: {},
    });

    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), {
      analytics: api,
    });

    const updates = api.callsTo('updateDataStream');
    assert.strictEqual(updates.length, 1);
    assert.deepStrictEqual(updates[0].args[2], {
      displayName: 'Fixture Brand - Firebase',
      webStreamData: { defaultUri: `https://${PROJECT}.firebaseapp.com` },
    });
    assert.deepStrictEqual(updates[0].args[3], ['displayName', 'webStreamData.defaultUri']);
    assert.deepStrictEqual(ended(result, 'google-firebase-link'), ['made']);
  });

  // ─── Pixel tokens ────────────────────────────────────────────────────────────
  test('analytics: pixel token present succeeds, missing token warns with the env var name', async () => {
    const result = await runService(
      brandConfig({ google: false, metaId: 'PIXEL123', tiktokId: 'TT456' }),
      { metaToken: 'meta-token' }, // tiktok token deliberately missing
    );

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.meta.tokenConfigured, true);
    assert.strictEqual(result.output.tiktok.tokenConfigured, false);
  });

  test('analytics: interactive paste-in walks to the token page (Enter-gated) and saves it to the brand .env', async (t) => {
    const jetpack = require('fs-jetpack');
    const brandRoot = makeBrandRoot('{}');
    const env = ownEnv();
    const browser = stubBrowser(t);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ google: false, metaId: 'PIXEL123' }), { brandRoot, options: { env } });
      // The check path opens the same three-outcome gate as everything else
      await tty.answer('Set up now?', '\r');
      await tty.answer('Press Enter to open the Meta Pixel access token page', '\r');
      await tty.answer('Paste META_ACCESS_TOKEN:', 'pasted-meta-token\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.output.meta.tokenConfigured, true);
      assert.deepStrictEqual(browser.opened, ['https://business.facebook.com/settings/system-users'], 'Enter opened the page — never auto-opened');
      assert.match(jetpack.read(`${brandRoot}/.env`), /^META_ACCESS_TOKEN="pasted-meta-token"$/m);
      assert.strictEqual(env.META_ACCESS_TOKEN, 'pasted-meta-token');
    } finally {
      tty.close();
    }
  });

  test('analytics: an empty paste-in keeps the warned guidance and writes nothing', async (t) => {
    const jetpack = require('fs-jetpack');
    const brandRoot = makeBrandRoot('{}');
    const env = ownEnv();
    stubBrowser(t);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ google: false, metaId: 'PIXEL123' }), { brandRoot, options: { env } });
      await tty.answer('Set up now?', '\r');
      await tty.answer('Press Enter to open the Meta Pixel access token page', '\r');
      await tty.answer('Paste META_ACCESS_TOKEN:', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.strictEqual(result.output.meta.tokenConfigured, false);
      assert.strictEqual(jetpack.exists(`${brandRoot}/.env`), false);
      assert.strictEqual(env.META_ACCESS_TOKEN, undefined);
    } finally {
      tty.close();
    }
  });

  test('analytics: a configured pixel id is converged proof — the platform API is never called', async () => {
    const meta = fakePixelApi(); // any call throws

    const result = await runService(
      brandConfig({ google: false, metaId: 'PIXEL123', metaAccount: '1234567890' }),
      { meta, metaToken: 'meta-token' },
    );

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(meta.calls.length, 0);
    assert.strictEqual(result.output.meta.pixelId, 'PIXEL123');
  });

  test('analytics: the brand pixel is matched BY NAME before any create, and the id lands in omega.json5', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi({
      listPixels: [{ id: 'PX-SOMEONE-ELSE', name: 'Another Brand' }, { id: 'PX-EXISTING', name: 'Fixture Brand' }],
    });

    const result = await runService(
      brandConfig({ google: false, metaAccount: '1234567890' }),
      { meta, metaToken: 'meta-token', brandRoot },
    );

    assert.deepStrictEqual(meta.callsTo('listPixels')[0].args, ['1234567890']);
    assert.strictEqual(meta.callsTo('createPixel').length, 0, 'a matching pixel is never re-created');
    assert.ok(readConfigSource(brandRoot).includes('id: "PX-EXISTING"'));
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.meta.pixelId, 'PX-EXISTING', 'the token check sees the id landed this pass');
    assert.strictEqual(result.output.meta.tokenConfigured, true);
  });

  test('analytics: a missing Meta Pixel is created on the ad account and written back', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi({
      listPixels: [],
      createPixel: (accountId, name) => ({ id: 'PX-NEW', name }),
    });

    const result = await runService(
      brandConfig({ google: false, metaAccount: '1234567890' }),
      { meta, metaToken: 'meta-token', brandRoot },
    );

    assert.deepStrictEqual(meta.callsTo('createPixel')[0].args, ['1234567890', 'Fixture Brand']);
    assert.ok(readConfigSource(brandRoot).includes('id: "PX-NEW"'));
    assert.strictEqual(result.output.meta.pixelId, 'PX-NEW');
    assert.strictEqual(result.status, 'success');
  });

  test('analytics: no META_ACCESS_TOKEN — the create is skipped with guidance, never attempted', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const meta = fakePixelApi(); // any call throws

    const result = await runService(
      brandConfig({ google: false, metaAccount: '1234567890' }),
      { meta, brandRoot }, // token deliberately missing — the state every brand is in today
    );

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(meta.calls.length, 0, 'no token, no call');
    assert.strictEqual(result.output.meta.pixelId, null);
    assert.strictEqual(result.output.meta.tokenConfigured, false);
    assert.strictEqual(readConfigSource(brandRoot), before, 'nothing lands in config');
  });

  test('analytics: dry-run plans the pixel create and writes nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const meta = fakePixelApi({ listPixels: [] }); // createPixel would throw

    const result = await runService(
      brandConfig({ google: false, metaAccount: '1234567890' }),
      { meta, metaToken: 'meta-token', brandRoot, options: { dryRun: true } },
    );

    assert.strictEqual(meta.callsTo('createPixel').length, 0);
    assert.deepStrictEqual(ended(result, 'meta-pixel'), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  test('analytics: the TikTok half rides the same flow — advertiser id + token creates and lands the code', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const tiktok = fakePixelApi({
      listPixels: [],
      createPixel: (advertiserId, name) => ({ id: 'TT-NEW', name }),
    });

    const result = await runService(
      brandConfig({ google: false, tiktokAccount: '7000000000000000001' }),
      { tiktok, tiktokToken: 'tiktok-token', brandRoot },
    );

    assert.deepStrictEqual(tiktok.callsTo('createPixel')[0].args, ['7000000000000000001', 'Fixture Brand']);
    assert.ok(readConfigSource(brandRoot).includes('id: "TT-NEW"'));
    assert.strictEqual(result.output.tiktok.pixelId, 'TT-NEW');
  });

  test('analytics: without TIKTOK_ACCESS_TOKEN the TikTok half stays inert — warned, zero calls', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const tiktok = fakePixelApi(); // any call throws — the scaffold must not reach the API

    const result = await runService(
      brandConfig({ google: false, tiktokAccount: '7000000000000000001' }),
      { tiktok, brandRoot },
    );

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(tiktok.calls.length, 0);
    assert.strictEqual(result.output.tiktok.tokenConfigured, false);
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  test('analytics: an accountId with no id is enough to run the service (the provisioning gate)', async () => {
    const skipped = await runService(brandConfig({ google: false }));
    assert.strictEqual(skipped.status, 'skipped');

    const meta = fakePixelApi({ listPixels: [], createPixel: { id: 'PX-NEW', name: 'Fixture Brand' } });
    const result = await runService(brandConfig({ google: false, metaAccount: '1234567890' }), {
      meta,
      metaToken: 'meta-token',
    });

    assert.notStrictEqual(result.status, 'skipped', 'a configurable-but-uncreated pixel is work');
  });

  test('analytics: ONE interactive pass: gate, token paste-in, account discovery, pixel create', async (t) => {
    const jetpack = require('fs-jetpack');
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi({
      listAdAccounts: [AD_ACCOUNT],
      listPixels: [],
      createPixel: (accountId, name) => ({ id: 'PX-NEW', name }),
    });
    const browser = stubBrowser(t);
    const tty = openTtyPrompt();

    try {
      // Nothing configured and no token — the state every brand starts in
      const run = runService(brandConfig({ google: false }), { meta, brandRoot });
      await tty.answer('Set up now?', '\r');
      await tty.answer('Press Enter to open the Meta Pixel access token page', '\r');
      await tty.answer('Paste META_ACCESS_TOKEN:', 'pasted-meta-token\r');
      const result = await run;

      assert.deepStrictEqual(browser.opened, [SYSTEM_USERS_URL]);
      assert.strictEqual(meta.callsTo('listAdAccounts').length, 1, 'the token pasted this pass is what discovery runs on');
      assert.deepStrictEqual(meta.callsTo('createPixel')[0].args, [AD_ACCOUNT.id, 'Fixture Brand']);

      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`accountId: "${AD_ACCOUNT.id}"`), 'the discovered ad account lands in config');
      assert.ok(written.includes('id: "PX-NEW"'));
      assert.ok(written.includes('// Fixture Brand — analytics writeback target'), 'comments survive');
      assert.match(jetpack.read(`${brandRoot}/.env`), /^META_ACCESS_TOKEN="pasted-meta-token"$/m);
      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.output.meta.pixelId, 'PX-NEW', 'the token check reports the pixel this pass made');
      assert.strictEqual(result.output.meta.tokenConfigured, true);
    } finally {
      tty.close();
    }
  });

  test('analytics: the setup gate\'s Disable writes providers.meta: false instead of asking again', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi(); // any call throws
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ google: false }), { meta, brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(meta.calls.length, 0);
      assert.match(readConfigSource(brandRoot), /meta: false/);
      assert.strictEqual(result.status, 'success', 'opting out is not a warning');
    } finally {
      tty.close();
    }
  });

  test('analytics: providers.meta = false disables the provider: no calls, no prompts, no warn', { timeout: 10000 }, async (t) => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const meta = fakePixelApi(); // any call throws
    const tty = openTtyPrompt(); // interactive: an ignored opt-out would prompt (and time this test out)
    const lines = captureConsole(t);

    let result;
    try {
      result = await runService(
        brandConfig({ google: false, metaDisabled: true, tiktokId: 'TT456' }),
        { meta, tiktokToken: 'tiktok-token', brandRoot },
      );
    } finally {
      tty.close();
    }

    assert.strictEqual(meta.calls.length, 0);
    assert.strictEqual(result.output.meta, undefined, 'a disabled provider reports nothing');
    assert.strictEqual(result.status, 'success');
    assert.strictEqual(readConfigSource(brandRoot), before);
    assert.ok(lines.some((line) => line.includes('Meta Pixel disabled (analytics.providers.meta: false)')), 'the opt-out is reported as disabled, not as unconfigured');
  });

  test('analytics: a token seeing exactly one ad account auto-selects it — and the rerun is a byte-identical no-op', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi({
      listAdAccounts: [AD_ACCOUNT],
      listPixels: [],
      createPixel: (accountId, name) => ({ id: 'PX-NEW', name }),
    });

    // No TTY: the token alone is enough — nothing to ask when there's one answer
    const first = await runService(brandConfig({ google: false }), { meta, metaToken: 'meta-token', brandRoot });
    const landed = readConfigSource(brandRoot);

    assert.strictEqual(first.status, 'success');
    assert.ok(landed.includes(`accountId: "${AD_ACCOUNT.id}"`));
    assert.ok(landed.includes('id: "PX-NEW"'));

    // The rerun reads the landed config back — converged means zero calls
    const rerun = fakePixelApi(); // any call throws
    const second = await runService(
      brandConfig({ google: false, metaId: 'PX-NEW', metaAccount: AD_ACCOUNT.id }),
      { meta: rerun, metaToken: 'meta-token', brandRoot },
    );

    assert.strictEqual(rerun.calls.length, 0);
    assert.strictEqual(readConfigSource(brandRoot), landed, 'converged rerun writes nothing');
    assert.strictEqual(second.status, 'success');
  });

  test('analytics: several visible ad accounts without a TTY list the candidates and create nothing', async (t) => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const meta = fakePixelApi({
      listAdAccounts: [AD_ACCOUNT, { id: '9999999999', name: 'Second Account' }],
    }); // listPixels/createPixel would throw

    const lines = captureConsole(t);
    const result = await runService(brandConfig({ google: false }), { meta, metaToken: 'meta-token', brandRoot });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(meta.callsTo('listPixels').length, 0, 'no account, no create');
    assert.ok(lines.some((line) => line.includes('2 ad accounts visible')));
    assert.ok(lines.some((line) => line.includes('Second Account')));
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  test('analytics: several visible ad accounts in a TTY are a pick — the choice lands in config', async () => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const meta = fakePixelApi({
      listAdAccounts: [{ id: '9999999999', name: 'Second Account' }, AD_ACCOUNT],
      listPixels: [{ id: 'PX-EXISTING', name: 'Fixture Brand' }],
    });
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ google: false }), { meta, metaToken: 'meta-token', brandRoot });
      await tty.answer('Set up now?', '\r'); // the token is already in hand — the gate still asks permission
      // The brand match ("Fixture Brand Ads") sorts to the cursor
      await tty.answer('Select the ad account for Meta Pixel:', '\r');
      const result = await run;

      assert.deepStrictEqual(meta.callsTo('listPixels')[0].args, [AD_ACCOUNT.id]);
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`accountId: "${AD_ACCOUNT.id}"`));
      assert.ok(written.includes('id: "PX-EXISTING"'));
      assert.strictEqual(result.status, 'success');
    } finally {
      tty.close();
    }
  });

  test('analytics: a token that sees no ad accounts warns with the fix, and creates nothing', async (t) => {
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const before = readConfigSource(brandRoot);
    const meta = fakePixelApi({ listAdAccounts: [] });

    const lines = captureConsole(t);
    const result = await runService(brandConfig({ google: false }), { meta, metaToken: 'meta-token', brandRoot });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(meta.callsTo('listPixels').length, 0);
    assert.ok(lines.some((line) => line.includes('No ad accounts are visible to META_ACCESS_TOKEN')));
    assert.ok(lines.some((line) => line.includes('Add assets')));
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  test('analytics: without a token and without a TTY, an unconfigured Meta half is silent (the service skips)', async () => {
    const result = await runService(brandConfig({ google: false }), { meta: fakePixelApi() });

    assert.strictEqual(result.status, 'skipped', 'nothing configured, nothing to ask with — no nagging in CI');
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('analytics: dry-run on a fully drifted brand performs zero mutations, and each change is one "would" line and one planned entry', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeAnalytics({
      getProperty: { name: `properties/${PROPERTY}` },
      listDataStreams: [], // no streams → both would be created
      listFirebaseLinks: (propertyId) => (propertyId === '777'
        ? [{ name: 'properties/777/firebaseLinks/fl9', project: `projects/${PROJECT_NUMBER}` }]
        : []),
      listAccounts: [{ name: `accounts/${ACCOUNT}` }],
      listProperties: [{ name: 'properties/777', displayName: 'Wrong Property' }],
    });

    const result = await runService(brandConfig(), {
      analytics: api,
      options: { dryRun: true },
    });

    assert.strictEqual(api.mutations().length, 0);
    assert.strictEqual(result.failed, undefined);
    assert.ok(ended(result, 'google-streams').length >= 2, 'a stream for each target');
    assert.deepStrictEqual([...new Set(operationsOf(result.changes))], ['google-streams', 'google-firebase-link']);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  // ─── Interactive account + property flow (config-landing) ────────────────────
  test('setup: interactive run lands account + property in omega.json5 and the google ops run in the same pass', async () => {
    const api = fakeAnalytics({
      ...convergedResponses(),
      listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: [{ name: `properties/${PROPERTY}`, displayName: 'Fixture Brand' }],
    });
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ google: false, metaDisabled: true }), { analytics: api, brandRoot });
      await tty.answer('Set up now?', '\r'); // one gate covers the account + property pair
      await tty.answer('Select Google Analytics account:', '\r');
      await tty.answer('Select GA4 property:', '\r'); // no second "Set up now?" gate
      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.ok(api.callsTo('listDataStreams').length >= 1); // google ops ran with the landed property
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`accountId: "${ACCOUNT}"`));
      assert.ok(written.includes(`propertyId: "${PROPERTY}"`));
      assert.ok(written.includes('// Fixture Brand — analytics writeback target'));
    } finally {
      tty.close();
    }
  });

  for (const [what, setting, currencyCode] of [
    ['the currency the brand sells in', {}, 'EUR'],
    ['the currency its own setting names', { currency: 'GBP' }, 'GBP'],
  ]) {
    test(`property-flow: create-new property calls the Admin API with config time zone + ${what}`, async () => {
      const created = [];
      const api = {
        listProperties: async () => [],
        createProperty: async (accountId, body) => {
          created.push({ accountId, body });
          return { name: 'properties/424242' };
        },
      };
      const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
      const context = {
        brandId: 'fixture-brand',
        brandRoot,
        options: {},
        brandConfig: {
          brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
          payment: { currency: 'EUR' },
          analytics: { providers: { google: { accountId: ACCOUNT, propertyId: null, timeZone: 'America/Los_Angeles', ...setting } } },
        },
        // The runner's list for the setup
        changes: [],
      };
      const tty = openTtyPrompt();

      try {
        const run = resolveGoogleProperty(context, api);
        // account is pre-configured → the property step carries the gate
        await tty.answer('Set up now?', '\r');
        await tty.answer('Select GA4 property:', '\r'); // "+ Create new property" is the only choice
        const propertyId = await run;

        assert.strictEqual(propertyId, '424242');
        assert.deepStrictEqual(created, [{
          accountId: ACCOUNT,
          body: { displayName: `Fixture Brand (${DOMAIN})`, timeZone: 'America/Los_Angeles', currencyCode },
        }]);
        assert.deepStrictEqual(ended(context), ['made']);
        assert.ok(readConfigSource(brandRoot).includes('propertyId: "424242"'));
      } finally {
        tty.close();
      }
    });
  }

  test('property-flow: a property Google refuses to make fails the service under `setup`: nothing is saved, no step runs, and the run may go on', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const config = brandConfig({ google: false, metaDisabled: true, tiktokId: 'TT456' });
    config.analytics.providers.google.accountId = ACCOUNT;
    const api = fakeAnalytics({ listProperties: [], createProperty: denied });
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runService(config, { analytics: api, tiktokToken: 'tiktok-token', brandRoot });
    await tty.answer('Set up now?', '\r');
    await tty.answer('Select GA4 property:', '\r'); // "+ Create new property" is the only choice
    const result = await run;

    assertRefusedAlone(result, 'setup', /The caller does not have permission/);
    assert.deepStrictEqual(api.mutations().map(({ method }) => method), ['createProperty']);
    assert.strictEqual(result.output?.tiktok, undefined, 'no step ran');
    assert.strictEqual(readConfigSource(brandRoot), FIXTURE_CONFIG);
  });

  test('property-flow: an account picked for a property Google then refuses is not saved, and the next run asks for it again', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const responses = { ...convergedResponses(), listAccounts: [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }], listProperties: [] };

    /** One run at a terminal, whose person picks the account and asks for a new property. */
    const pickAndMake = async (createProperty) => {
      const tty = openTtyPrompt();
      try {
        const run = runService(brandConfig({ google: false, metaDisabled: true }), { analytics: fakeAnalytics({ ...responses, createProperty }), brandRoot });
        await tty.answer('Set up now?', '\r');
        await tty.answer('Select Google Analytics account:', '\r');
        await tty.answer('Select GA4 property:', '\r'); // "+ Create new property" is the only choice
        return await run;
      } finally {
        tty.close();
      }
    };

    assertRefusedAlone(await pickAndMake(denied), 'setup', /The caller does not have permission/);
    assert.strictEqual(readConfigSource(brandRoot), FIXTURE_CONFIG);

    assert.strictEqual((await pickAndMake({ name: `properties/${PROPERTY}` })).status, 'success');
    const { accountId, propertyId } = JSON5.parse(readConfigSource(brandRoot)).analytics.providers.google;
    assert.deepStrictEqual([accountId, propertyId], [ACCOUNT, PROPERTY]);
  });

  test('property-flow: company-inherited account resolves with the company-default note, no prompt', async (t) => {
    const api = { listAccounts: async () => { throw new Error('must not list accounts — the company default resolves it'); } };
    const context = {
      brandId: 'fixture-brand',
      brandRoot: '/tmp/omega-manager-analytics-unused', // nothing lands — both values exist
      options: {}, // non-interactive on purpose: the company default needs no prompt
      brandConfig: {
        brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
        // The merged view a company-managed brand sees: the company accountId
        // arrived through the merge chain
        analytics: { providers: { google: { accountId: ACCOUNT, propertyId: PROPERTY } } },
      },
      companyConfig: { analytics: { providers: { google: { accountId: ACCOUNT } } } },
    };

    const lines = captureConsole(t);
    const propertyId = await resolveGoogleProperty(context, api);

    assert.strictEqual(propertyId, PROPERTY);
    assert.ok(lines.some((line) => line.includes(`Google Analytics account ${ACCOUNT}`) && line.includes(COMPANY_NOTE)));
  });

  test('property-flow: explicit brand accountId beats the company default: no company note', async (t) => {
    const api = { listAccounts: async () => { throw new Error('must not list accounts'); } };
    const context = {
      brandId: 'fixture-brand',
      brandRoot: '/tmp/omega-manager-analytics-unused',
      options: {},
      brandConfig: {
        brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
        // Brand file set its own account — the merge already made it win
        analytics: { providers: { google: { accountId: '424242', propertyId: PROPERTY } } },
      },
      companyConfig: { analytics: { providers: { google: { accountId: ACCOUNT } } } },
    };

    const lines = captureConsole(t);
    const propertyId = await resolveGoogleProperty(context, api);

    assert.strictEqual(propertyId, PROPERTY);
    assert.ok(!lines.some((line) => line.includes(COMPANY_NOTE)));
  });

  test('property-flow: company layer without an accountId → interactive picker fallback', async () => {
    const api = {
      listAccounts: async () => [{ name: `accounts/${ACCOUNT}`, displayName: 'Fixture Account' }],
      listProperties: async () => [{ name: `properties/${PROPERTY}`, displayName: 'Fixture Brand' }],
    };
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const context = {
      brandId: 'fixture-brand',
      brandRoot,
      options: {},
      brandConfig: {
        brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
        analytics: { providers: { google: {} } },
      },
      companyConfig: { brand: { name: 'Fixture Co' } }, // company exists, no GA default
    };
    const tty = openTtyPrompt();

    try {
      const run = resolveGoogleProperty(context, api);
      await tty.answer('Set up now?', '\r');
      await tty.answer('Select Google Analytics account:', '\r');
      await tty.answer('Select GA4 property:', '\r'); // account flow's Yes gates the pair
      const propertyId = await run;

      assert.strictEqual(propertyId, PROPERTY);
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`accountId: "${ACCOUNT}"`));
      assert.ok(written.includes(`propertyId: "${PROPERTY}"`));
    } finally {
      tty.close();
    }
  });

  test('meta-api: pixels are listed and created on the ad account edge with the system-user token', async (t) => {
    const stub = stubFetch(t, { body: { data: [{ id: 'PX1', name: 'Fixture Brand' }] } }, { body: { id: 'PX-NEW' } });
    const api = new MetaMarketingAPI({ accessToken: 'sys-user-token' });
    assert.deepStrictEqual(await api.listPixels('1234567890'), [{ id: 'PX1', name: 'Fixture Brand' }]);

    assert.match(stub.calls[0].url, /^https:\/\/graph\.facebook\.com\/v21\.0\/act_1234567890\/adspixels\?fields=id,name/);
    assert.strictEqual(stub.calls[0].options.headers.Authorization, 'Bearer sys-user-token');

    assert.deepStrictEqual(await api.createPixel('act_1234567890', 'Fixture Brand'), { id: 'PX-NEW', name: 'Fixture Brand' });
    assert.strictEqual(stub.calls[1].url, 'https://graph.facebook.com/v21.0/act_1234567890/adspixels', 'an act_-prefixed id is not double-prefixed');
    assert.strictEqual(stub.calls[1].options.method, 'POST');
    assert.deepStrictEqual(JSON.parse(stub.calls[1].options.body), { name: 'Fixture Brand' });
  });

  test('meta-api: ad accounts come back with the BARE id config carries, not the act_ ref', async (t) => {
    const stub = stubFetch(t, {
      body: { data: [{ id: 'act_1234567890', account_id: '1234567890', name: 'Fixture Brand Ads' }] },
    });
    const api = new MetaMarketingAPI({ accessToken: 'sys-user-token' });
    assert.deepStrictEqual(await api.listAdAccounts(), [{ id: '1234567890', name: 'Fixture Brand Ads' }]);
    assert.strictEqual(stub.calls[0].url, 'https://graph.facebook.com/v21.0/me/adaccounts?fields=id,name,account_id&limit=100');
    assert.strictEqual(stub.calls[0].options.headers.Authorization, 'Bearer sys-user-token');
  });

  test('meta-api: a client built BEFORE the paste-in still authenticates (the env is read per request)', async (t) => {
    const env = ownEnv(['META_ACCESS_TOKEN']);
    const api = new MetaMarketingAPI({ env }); // built while META_ACCESS_TOKEN is unset
    const stub = stubFetch(t, { body: { data: [] } });
    env.META_ACCESS_TOKEN = 'pasted-this-run';
    await api.listAdAccounts();
    assert.strictEqual(stub.calls[0].options.headers.Authorization, 'Bearer pasted-this-run');
  });

  test('meta-api: a Graph error surfaces its own message', async (t) => {
    stubFetch(t, { ok: false, status: 400, body: { error: { message: '(#200) Requires ads_management permission' } } });
    await assert.rejects(new MetaMarketingAPI({ accessToken: 't' }).listPixels('1'), { message: /Meta API error \(400\): \(#200\) Requires ads_management permission/ });
  });

  test('tiktok-api: the v1.3 pixel endpoints speak advertiser_id + the Access-Token header', async (t) => {
    const stub = stubFetch(
      t,
      { body: { code: 0, data: { pixels: [{ pixel_code: 'TT1', pixel_name: 'Fixture Brand' }] } } },
      { body: { code: 0, data: { pixel_code: 'TT-NEW', pixel_name: 'Fixture Brand' } } },
    );
    const api = new TikTokBusinessAPI({ accessToken: 'tt-token' });
    assert.deepStrictEqual(await api.listPixels('7000000000000000001'), [{ id: 'TT1', name: 'Fixture Brand' }]);
    assert.strictEqual(stub.calls[0].url, 'https://business-api.tiktok.com/open_api/v1.3/pixel/list/?advertiser_id=7000000000000000001');
    assert.strictEqual(stub.calls[0].options.headers['Access-Token'], 'tt-token');

    assert.deepStrictEqual(await api.createPixel('7000000000000000001', 'Fixture Brand'), { id: 'TT-NEW', name: 'Fixture Brand' });
    assert.strictEqual(stub.calls[1].url, 'https://business-api.tiktok.com/open_api/v1.3/pixel/create/');
    assert.deepStrictEqual(JSON.parse(stub.calls[1].options.body), {
      advertiser_id: '7000000000000000001',
      pixel_name: 'Fixture Brand',
      pixel_mode: 'STANDARD_MODE',
    });
  });

  test('tiktok-api: a 200 carrying a non-zero code is an error, not a success', async (t) => {
    stubFetch(t, { body: { code: 40002, message: 'Advertiser not authorized' } });
    await assert.rejects(new TikTokBusinessAPI({ accessToken: 't' }).listPixels('1'), { message: /TikTok API error \(40002\): Advertiser not authorized/ });
  });
});
