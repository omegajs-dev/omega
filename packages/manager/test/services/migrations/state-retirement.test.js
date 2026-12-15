/**
 * The state-retirement migration, on a real brand folder: every durable fact of
 * the old `.omega/state.json` moves to the config or the `.env`, the rest is
 * named as dropped, and the sections another tool keeps in the file stay.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const stateRetirement = require('../../../src/services/migrations/ensure/state-retirement.js');
const { stageBrand } = require('../../lib/migrations-fixtures.js');

const FIXTURE_STATE = {
  edge: { zoneId: 'zone-abc' },
  repo: { repo: { fullName: 'org/fixture', htmlUrl: 'https://github.com/org/fixture', private: false } },
  search: { propertyUrl: 'sc-domain:fixture-brand.test', permissionLevel: 'siteOwner', gaLinked: true },
  analytics: {
    streams: {
      web: { streamId: '111', measurementId: 'G-WEB', apiSecret: 'web-secret', uri: 'https://fixture-brand.test' },
      backend: { streamId: '222', measurementId: 'G-API', apiSecret: 'api-secret', uri: 'https://api.fixture-brand.test' },
    },
    firebaseLink: { propertyId: '999', linked: true },
  },
  payment: {
    stripeAccountId: 'acct_1',
    radarConfirmed: true,
    disputesConfirmed: false,
    stripeProducts: { premium: 'prod_1' },
    paypalProducts: { premium: 'PROD-1' },
  },
  cloud: {
    sdkConfig: { apiKey: 'key-1', projectId: 'fixture-project', measurementId: '' },
    authentication: { oauthRedirectsConfigured: true },
    cloudMessaging: { vapidPublicKey: 'B-public', vapidPrivateKey: 'private-half' },
    billing: { enabled: true },
  },
  campaigns: { listId: 'list-1', listName: 'Fixture Brand' },
  newsletter: { publicationId: 'pub-1' },
  monitoring: { org: 'fixture-org', projectMap: { web: { id: '1', slug: 'fixture-web' } } },
  captcha: { domainsConfirmed: ['fixture-brand.test', 'www.fixture-brand.test'] },
};

const CONFIG_SOURCE = [
  '{',
  '  brand: {',
  '    id: "fixture-brand",',
  '  },',
  '  payment: {',
  '    products: [',
  '      { id: "premium", name: "Premium" },',
  '    ],',
  '  },',
  '}',
  '',
].join('\n');

// The same catalog the source above authors: planMoves reads it to know a
// [id=…] edit path has something to address
const CONFIG = { payment: { products: [{ id: 'premium', name: 'Premium' }] } };
const RETIRED_SECRETS = ['GOOGLE_ANALYTICS_SECRET_WEB', 'GOOGLE_ANALYTICS_SECRET_BACKEND', 'VAPID_PRIVATE_KEY'];

function stageStateBrand({ state = FIXTURE_STATE } = {}) {
  const root = stageBrand();
  jetpack.write(join(root, 'config', 'omega.json5'), CONFIG_SOURCE);
  jetpack.write(join(root, '.omega', 'state.json'), state, { jsonIndent: 2 });
  return root;
}

/** One run on an env of its own: it writes the keys it moves there too. */
function runRetirement(root, options = {}) {
  return stateRetirement({ brandRoot: root, brandConfig: CONFIG, options: { env: ownEnv(RETIRED_SECRETS), ...options } });
}

describe('migrations-state-retirement', () => {
  test('state-retirement: every state key is either moved to a named home or explicitly dropped', () => {
    const moves = stateRetirement.planMoves(FIXTURE_STATE, CONFIG);
    const by = (from) => moves.find((move) => move.from === from);

    // Public ids + confirmations → config, under each role's provider
    assert.deepStrictEqual(by('edge.zoneId'), { from: 'edge.zoneId', config: 'edge.providers.cloudflare.zone', value: 'zone-abc' });
    assert.strictEqual(by('search.gaLinked').config, 'search.providers.searchConsole.gaLinked');
    assert.strictEqual(by('analytics.streams.backend.measurementId').config, 'targets.backend.analytics.providers.google.id');
    assert.strictEqual(by('payment.radarConfirmed').config, 'payment.providers.stripe.radarConfirmed');
    assert.strictEqual(by('payment.stripeProducts.premium').config, 'payment.products[id=premium].stripe.productId');
    assert.strictEqual(by('payment.paypalProducts.premium').config, 'payment.products[id=premium].paypal.productId');
    assert.strictEqual(by('cloud.sdkConfig.apiKey').config, 'cloud.config.apiKey');
    assert.strictEqual(by('cloud.authentication.oauthRedirectsConfigured').config, 'cloud.oauthRedirectsConfigured');
    assert.strictEqual(by('cloud.cloudMessaging.vapidPublicKey').config, 'cloud.messaging.vapidKey');
    assert.strictEqual(by('campaigns.listId').config, 'marketing.campaigns.providers.sendgrid.listId');
    assert.strictEqual(by('newsletter.publicationId').config, 'marketing.newsletter.providers.beehiiv.publicationId');
    assert.strictEqual(by('monitoring.org').config, 'monitoring.providers.sentry.org');
    assert.deepStrictEqual(by('captcha.domainsConfirmed').value, ['fixture-brand.test', 'www.fixture-brand.test']);

    // Secrets → the brand .env, per target, NEVER config (the loader hard-fails
    // secret-shaped keys)
    assert.strictEqual(by('analytics.streams.web.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
    assert.strictEqual(by('analytics.streams.backend.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_BACKEND');
    assert.strictEqual(by('cloud.cloudMessaging.vapidPrivateKey').env, 'VAPID_PRIVATE_KEY');
    assert.ok(moves.every((move) => !move.config || !/secret$|privateKey$/i.test(move.config.split('.').pop())));

    // A false confirmation is the ABSENCE of a fact, and an empty string would
    // erase a real config value
    assert.strictEqual(by('payment.disputesConfirmed'), undefined);
    assert.strictEqual(by('cloud.sdkConfig.measurementId'), undefined);

    // Re-derived on the next run: nothing claims a home for them
    for (const derived of [
      'repo.repo.fullName', 'search.propertyUrl', 'analytics.streams.web.streamId',
      'analytics.firebaseLink.linked', 'payment.stripeAccountId', 'cloud.billing.enabled',
      'campaigns.listName', 'monitoring.projectMap.web.slug',
    ]) {
      assert.strictEqual(by(derived), undefined, `${derived} should not be moved`);
    }
  });

  test('state-retirement: a legacy `website` stream key lands on the web target', () => {
    // The oldest state files key the web stream by its DIR name: passed through,
    // it composes `targets.website`, a target the brand never declares
    const moves = stateRetirement.planMoves({
      analytics: { streams: { website: { measurementId: 'G-LEGACY', apiSecret: 'legacy-secret' } } },
    }, CONFIG);

    const by = (from) => moves.find((move) => move.from === from);
    assert.strictEqual(by('analytics.streams.website.measurementId').config, 'targets.web.analytics.providers.google.id');
    assert.strictEqual(by('analytics.streams.website.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
    assert.ok(moves.every((move) => !(move.config || '').startsWith('targets.website')), 'no move composes targets.website');
  });

  test('state-retirement: a brand that DECLARES `website` keeps its own name', () => {
    // `website: { type: 'web' }` is a legal target name, so the legacy
    // remap must not rewrite a key the brand is actually using
    const moves = stateRetirement.planMoves({
      analytics: { streams: { website: { measurementId: 'G-OWN', apiSecret: 'own-secret' } } },
    }, { targets: { website: { type: 'web' } } });

    const by = (from) => moves.find((move) => move.from === from);
    assert.strictEqual(by('analytics.streams.website.measurementId').config, 'targets.website.analytics.providers.google.id');
    // The .env key is the env schema's, spelled per TYPE: only
    // GOOGLE_ANALYTICS_SECRET_WEB is declared for a web stream
    assert.strictEqual(by('analytics.streams.website.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
  });

  test('state-retirement: an audit run reports the plan and writes nothing', async () => {
    const root = stageStateBrand();
    const configBefore = jetpack.read(join(root, 'config', 'omega.json5'));

    const result = await runRetirement(root);

    assert.strictEqual(result.output.stateRetirement.audit, true);
    assert.ok(result.output.stateRetirement.config.includes('edge.providers.cloudflare.zone'));
    assert.deepStrictEqual(result.output.stateRetirement.env, ['GOOGLE_ANALYTICS_SECRET_WEB', 'GOOGLE_ANALYTICS_SECRET_BACKEND', 'VAPID_PRIVATE_KEY']);
    assert.ok(result.output.stateRetirement.dropped.includes('payment.stripeAccountId'));

    assert.strictEqual(jetpack.read(join(root, 'config', 'omega.json5')), configBefore);
    assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    assert.ok(jetpack.exists(join(root, '.omega', 'state.json')));
  });

  test('state-retirement: --execute lands both homes, deletes the file, and re-runs clean', async () => {
    const root = stageStateBrand();
    const runEnv = ownEnv(RETIRED_SECRETS);

    const result = await runRetirement(root, { execute: true, env: runEnv });

    const config = jetpack.read(join(root, 'config', 'omega.json5'));
    assert.match(config, /zone: "zone-abc"/);
    assert.match(config, /gaLinked: true/);
    assert.match(config, /radarConfirmed: true/);
    assert.match(config, /oauthRedirectsConfigured: true/);
    assert.match(config, /vapidKey: "B-public"/);
    assert.match(config, /org: "fixture-org"/);
    // Secrets are NOT in config
    assert.ok(!config.includes('web-secret'));
    assert.ok(!config.includes('private-half'));

    const env = jetpack.read(join(root, '.env'));
    assert.match(env, /GOOGLE_ANALYTICS_SECRET_WEB="web-secret"/);
    assert.match(env, /GOOGLE_ANALYTICS_SECRET_BACKEND="api-secret"/);
    assert.match(env, /VAPID_PRIVATE_KEY="private-half"/);
    const moved = { GOOGLE_ANALYTICS_SECRET_WEB: 'web-secret', GOOGLE_ANALYTICS_SECRET_BACKEND: 'api-secret', VAPID_PRIVATE_KEY: 'private-half' };
    for (const [name, value] of Object.entries(moved)) assert.ok(runEnv[name] === value, `the run's env holds ${name}`);

    assert.strictEqual(jetpack.exists(join(root, '.omega', 'state.json')), false);
    assert.strictEqual(result.output.stateRetirement.audit, undefined);

    // Idempotent: the second run has nothing to do
    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true });
  });

  test('state-retirement: the devkit deploy record survives: the file is trimmed, not deleted', async () => {
    const deploy = { web: { at: '2026-07-17T00:00:00.000Z', method: 'direct' } };
    const root = stageStateBrand({ state: { ...FIXTURE_STATE, deploy } });

    const result = await runRetirement(root, { execute: true });

    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy });
    assert.deepStrictEqual(result.output.stateRetirement.kept, ['deploy']);
    // and it is never reported as a dropped fact
    assert.ok(result.output.stateRetirement.dropped.every((path) => !path.startsWith('deploy')));

    // A trimmed file is already retired: the re-run leaves it alone
    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true, kept: ['deploy'] });
    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy });
  });

  test('state-retirement: a record section it does not recognize survives untouched', async () => {
    const deploy = { web: { at: '2026-07-17T00:00:00.000Z', method: 'direct' } };
    const install = { lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] };
    const root = stageStateBrand({ state: { ...FIXTURE_STATE, deploy, install } });

    const result = await runRetirement(root, { execute: true });

    // The retired CONTENT moves out; state.json lives on as the record file, and
    // this migration owns only the sections it retires
    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy, install });
    assert.deepStrictEqual(result.output.stateRetirement.kept.sort(), ['deploy', 'install']);
    assert.ok(result.output.stateRetirement.dropped.every((path) => !path.startsWith('install')), 'an unrecognized section is never a dropped fact');

    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true, kept: ['deploy', 'install'] });
  });
});
