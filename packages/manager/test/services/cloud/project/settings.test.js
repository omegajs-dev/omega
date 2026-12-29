/**
 * The project's own settings, and those an app reads of it: the APIs that are on (`services`),
 * its name (`project-settings`), the pair of push keys (`cloud-messaging`) and the SDK's keys in
 * omega.json5 (`sdk-config`).
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, ownEnv, applyEnv } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');

const opener = require('@omega.js/devkit/open');
const {
  DOMAIN, PROJECT, ALL_SERVICES, EXPECTED_SDK, FIREBASE_WRITEBACK_CONFIG, brandConfig, fakeFirebase, convergedResponses, handlerContext,
} = require('../../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

describe('cloud', () => {
  test('services: only the missing APIs are enabled', async () => {
    const handler = require('../../../../src/services/cloud/ensure/services.js');
    const converged = convergedResponses();
    const api = fakeFirebase({
      ...converged,
      listEnabledServices: ALL_SERVICES.filter((s) => s !== 'fcm.googleapis.com' && s !== 'iap.googleapis.com'),
      enableServices: {},
    });

    await handler(handlerContext(brandConfig(), api));

    const batch = api.callsTo('enableServices');
    assert.strictEqual(batch.length, 1);
    assert.deepStrictEqual(batch[0].args[1], ['iap.googleapis.com', 'fcm.googleapis.com']);
    assert.strictEqual(api.callsTo('setIamPolicy').length, 0); // compute roles already present
  });

  test('project-settings: drifted name is patched, matching web app untouched', async () => {
    const handler = require('../../../../src/services/cloud/ensure/project-settings.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      getGcpProject: { displayName: 'Old Name' },
      updateProjectName: {},
    });

    await handler(handlerContext(brandConfig(), api));

    assert.deepStrictEqual(api.callsTo('updateProjectName').map(({ args }) => args), [[PROJECT, 'Fixture Brand']]);
    assert.strictEqual(api.callsTo('updateWebAppDisplayName').length, 0);
  });

  // ─── Cloud messaging ─────────────────────────────────────────────────────────
  test('cloud-messaging: missing VAPID key pair warns with console guidance', async () => {
    const handler = require('../../../../src/services/cloud/ensure/cloud-messaging.js');
    const api = fakeFirebase({ isServiceEnabled: () => true });

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
  });

  test('cloud-messaging: interactive paste-back validates lengths and splits the pair across its two homes', async (t) => {
    const handler = require('../../../../src/services/cloud/ensure/cloud-messaging.js');
    const api = fakeFirebase({ isServiceEnabled: () => true });
    const tty = openTtyPrompt();

    t.mock.method(opener, 'openExternal', async () => true);

    try {
      const env = ownEnv(['VAPID_PRIVATE_KEY']);
      const context = { ...handlerContext(brandConfig(), api), options: { env } };
      const run = handler(context);
      await tty.answer('Press Enter to open the Cloud Messaging settings', '\r');
      await tty.answer('VAPID public key:', 'too-short\r');
      // \x15 (ctrl-U) clears the rejected line before retyping
      await tty.answer('must be exactly 87 characters', `\x15${'B'.repeat(87)}\r`);
      await tty.answer('VAPID private key:', `${'p'.repeat(43)}\r`);
      const result = await run;

      // Public half → omega.json5 (it ships to every browser); private half →
      // the gitignored brand .env
      assert.match(readConfigSource(context.brandRoot), new RegExp(`vapidKey: "${'B'.repeat(87)}"`));
      assert.match(jetpack.read(path.join(context.brandRoot, '.env')), new RegExp(`VAPID_PRIVATE_KEY="${'p'.repeat(43)}"`));
      assert.ok(env.VAPID_PRIVATE_KEY === 'p'.repeat(43), 'the run\'s env holds the private half');
      assert.ok(!readConfigSource(context.brandRoot).includes('p'.repeat(43)));
      assert.notStrictEqual(result.status, 'warned');
      assert.strictEqual(api.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  // ─── SDK config drift check ──────────────────────────────────────────────────
  test('sdk-config: the missing omega.json5 cloud.config keys are written back, comments intact', async () => {
    const handler = require('../../../../src/services/cloud/ensure/sdk-config.js');
    const api = fakeFirebase(convergedResponses());
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);

    // The fixture's cloud.config carries only projectId (its ONE home):
    // every other SDK key is missing and must land.
    const result = await handler(handlerContext(brandConfig(), api, { brandRoot }));

    assert.strictEqual(result.status, undefined); // drift healed: success, not warned
    assert.deepStrictEqual(result.state.sdkConfig, EXPECTED_SDK);
    assert.deepStrictEqual(result.output.sdkConfig.updated.slice().sort(), Object.keys(EXPECTED_SDK).filter((k) => EXPECTED_SDK[k] && k !== 'projectId').sort());
    assert.strictEqual(api.callsTo('createWebApp').length, 0);

    const written = readConfigSource(brandRoot);
    assert.ok(written.includes(`apiKey: "${EXPECTED_SDK.apiKey}"`));
    assert.ok(written.includes(`authDomain: "${DOMAIN}"`)); // brand host: the build self-hosts /__/auth/*
    assert.ok(written.includes('// Fixture Brand: hand-edited writeback target'));
  });

  test('sdk-config: dry run warns with the paste block and leaves omega.json5 untouched', async () => {
    const handler = require('../../../../src/services/cloud/ensure/sdk-config.js');
    const api = fakeFirebase(convergedResponses());
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const before = readConfigSource(brandRoot);

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot, options: { dryRun: true } }));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.state.sdkConfig, EXPECTED_SDK);
    assert.strictEqual(readConfigSource(brandRoot), before);
  });
});
