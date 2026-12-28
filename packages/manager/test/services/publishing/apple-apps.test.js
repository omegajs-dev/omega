/**
 * The apps a brand lists at Apple, each made there by the certificates service as the brand's own
 * identifier is: its name, its capabilities, and Push Notifications where it is sent to. One app
 * Apple refuses, or a brand with no app of its own to sign, holds up none of the others.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');

const { OPERATIONS } = require('../../../src/config.js');
const { APPLE_CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { BUNDLE_IDENTIFIER, stageBrand, brandConfig, fakeApple, runService, ONLY } = require('../../lib/apple-fixtures.js');

// Tests must never see real credentials from the shell environment
applyEnv(APPLE_CREDENTIAL_NAMES);

const PHONE = { bundleId: 'com.fixture.phone', name: 'Fixture Phone', capabilities: [], push: ['sandbox'] };
const WATCH = { bundleId: 'com.fixture.watch', capabilities: ['ICLOUD'] };

/**
 * Apple's account as fakeApple's answers. What a run makes stays, so a second run finds it.
 * @param {object} [options]
 * @param {string} [options.refused] - The identifier Apple takes from nobody
 * @returns {{ client: object, held: Object<string, { name: string, capabilities: string[] }> }} `held` is what is there, by identifier
 */
function account({ refused } = {}) {
  const held = {};
  const recordOf = (identifier) => ({ id: `id-of-${identifier}`, type: 'bundleIds', attributes: { identifier, name: held[identifier].name, platform: 'IOS' } });
  const answers = {
    bundleIds: () => Object.keys(held).map(recordOf),
    'POST bundleIds': (url, { body }) => {
      const { identifier, name } = JSON.parse(body).data.attributes;
      if (identifier === refused) throw new Error(`Apple API request failed (POST ${url}): [ENTITY_ERROR.ATTRIBUTE.INVALID] The bundle ID is not available.`);

      held[identifier] = { name, capabilities: [] };
      answers[`bundleIds/id-of-${identifier}/bundleIdCapabilities`] = () => held[identifier].capabilities.map((capabilityType) => ({ id: capabilityType, attributes: { capabilityType } }));
      return { data: recordOf(identifier) };
    },
    'POST bundleIdCapabilities': (url, { body }) => {
      const { attributes, relationships } = JSON.parse(body).data;
      held[relationships.bundleId.data.id.replace('id-of-', '')].capabilities.push(attributes.capabilityType);
      return { data: { id: attributes.capabilityType } };
    },
  };

  return { client: fakeApple(answers), held };
}

const run = (config, client, options) => runService(config, { root: stageBrand(), client, operations: ONLY('bundle-ids'), ...options });

describe('apple-apps', () => {
  test('each listed app is made at Apple with its name and capabilities beside the brand\'s own, and the next run makes nothing', async () => {
    const { client, held } = account();
    const config = brandConfig({ apple: { apps: [PHONE, WATCH] } });

    assert.strictEqual((await run(config, client)).status, 'success');
    assert.deepStrictEqual(held, {
      [BUNDLE_IDENTIFIER]: { name: 'Fixture Brand', capabilities: ['APPLE_ID_AUTH'] },
      'com.fixture.phone': { name: 'Fixture Phone', capabilities: ['PUSH_NOTIFICATIONS'] },
      'com.fixture.watch': { name: 'Fixture Brand', capabilities: ['ICLOUD'] },
    });

    const made = client.mutations().length;
    assert.strictEqual((await run(config, client)).status, 'success');
    assert.strictEqual(client.mutations().length, made);
  });

  test('a dry run on an empty account names each identifier and each capability, and makes none', async () => {
    const { client } = account();

    const { changes } = await run(brandConfig({ apple: { apps: [PHONE, WATCH] } }), client, { options: { dryRun: true } });

    assert.deepStrictEqual(client.mutations(), []);
    assert.deepStrictEqual(changes.map(({ status }) => status), Array(6).fill('planned'));
    for (const [bundleId, capability] of [[BUNDLE_IDENTIFIER, 'APPLE_ID_AUTH'], ['com.fixture.phone', 'PUSH_NOTIFICATIONS'], ['com.fixture.watch', 'ICLOUD']]) {
      const planned = changes.filter(({ what }) => what.includes(bundleId));
      assert.strictEqual(planned.length, 2, `${bundleId}: ${changes.map(({ what }) => what).join(', ')}`);
      assert.ok(planned[1].what.includes(capability), planned[1].what);
    }
  });

  test('an app Apple refuses fails the step by its name, and the next one is still made', async () => {
    const { client, held } = account({ refused: 'com.fixture.phone' });

    const result = await run(brandConfig({ apple: { apps: [PHONE, WATCH] } }), client);

    assert.strictEqual(result.status, 'error');
    assert.match(result.failed[0].reason, /com\.fixture\.phone.*not available/);
    assert.deepStrictEqual(Object.keys(held), [BUNDLE_IDENTIFIER, 'com.fixture.watch']);
    assert.deepStrictEqual(held['com.fixture.watch'].capabilities, ['ICLOUD']);
  });

  test('with no prefix and nobody at the keyboard the brand\'s own identifier waits with a warning, and the listed app is still made', async () => {
    const { client, held } = account();

    const result = await run(brandConfig({ apple: { bundleIdPrefix: null, apps: [PHONE] } }), client);

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /bundleIdPrefix/);
    assert.deepStrictEqual(Object.keys(held), ['com.fixture.phone']);
  });

  // Its phone app is signed by Xcode, so there is nothing of the brand's own for omega to sign
  test('a brand whose only target is its own gets its listed app and no certificate, profile or other identifier, and with no app the service is passed over', async () => {
    const { client, held } = account();
    const targets = { phone: { type: 'custom' } };

    const result = await run(brandConfig({ targets, apple: { apps: [WATCH] } }), client, { operations: OPERATIONS.certificates });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(Object.keys(held), ['com.fixture.watch']);
    assert.deepStrictEqual(client.calls.filter(({ path }) => !/^bundleId/.test(path)), []);

    assert.strictEqual((await run(brandConfig({ targets }), client)).status, 'skipped');
    // A company can say `push` for all its brands, and this one has no app of its own to send to
    assert.strictEqual((await run(brandConfig({ targets, apple: { push: ['sandbox'] } }), client)).status, 'skipped');
  });
});
