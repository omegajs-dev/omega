/**
 * The cloud service's shared-project ask: when neither the brand's file nor its
 * company's holds `cloud.shared` and the merged value is false, a terminal
 * run asks once (a two-choice select, default No) and lands the answer.
 * Runs against the fully converged project, so the ask is the run's only prompt.
 * That a company's file counts is `isAuthored`'s, in the config-flow suite.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');

const defaultsOp = require('../../../src/services/workspace/ensure/defaults.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { readConfigSource } = require('../../lib/config-fixture.js');
const {
  EXPECTED_SDK, stagedRoot, brandConfig, fakeFirebase, convergedCf, runService, convergedResponses,
} = require('../../lib/cloud-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, VAPID_PRIVATE_KEY: 'p'.repeat(43) });

const UNAUTHORED = `{
  // Fixture Brand: the shared-project answer lands here
  brand: { id: 'fixture-brand' },
}
`;

const AUTHORED_FALSE = `{
  brand: { id: 'fixture-brand' },
  cloud: { shared: false },
}
`;

/** A converged run whose merged config carries the schema's `shared: false`. */
function convergedRun(brandRoot) {
  const config = brandConfig({ cloud: { shared: false }, sdkConfig: { ...EXPECTED_SDK } });
  config.cloud.oauthRedirectsConfigured = true;
  config.cloud.messaging = { vapidKey: 'B'.repeat(87) };

  return runService(config, {
    firebase: fakeFirebase(convergedResponses()),
    cloudflare: convergedCf(),
    brandRoot,
  });
}

describe('cloud-shared-ask', () => {
  test('cloud: shared unauthored, in a terminal, the owner answers no: cloud.shared: false lands and a second run does not ask', async () => {
    const brandRoot = stagedRoot(UNAUTHORED);
    const tty = openTtyPrompt(); // interactive: a second ask would hang the second run

    try {
      // A whole run reads the defaults first, which leaves the question open
      await defaultsOp({ brandRoot, options: {} });
      const run = convergedRun(brandRoot);
      await tty.answer('❯', '\r'); // the two-choice select, default No
      const result = await run;

      assert.strictEqual(JSON5.parse(readConfigSource(brandRoot)).cloud.shared, false);
      assert.strictEqual(result.status, 'success', 'a no runs every operation, as a brand-owned project does');

      // The next run reads the file that now authors the key
      const again = await convergedRun(brandRoot);
      assert.strictEqual(again.status, 'success');
    } finally {
      tty.close();
    }
  });

  test('cloud: a brand config that authors cloud.shared: false is never asked', async () => {
    const brandRoot = stagedRoot(AUTHORED_FALSE);
    const tty = openTtyPrompt(); // interactive: an ask here would hang

    try {
      const result = await convergedRun(brandRoot);

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(readConfigSource(brandRoot), AUTHORED_FALSE);
    } finally {
      tty.close();
    }
  });

  test('cloud: shared unauthored, headless: no prompt, and the headless line names cloud.shared', async (t) => {
    const brandRoot = stagedRoot(UNAUTHORED);

    const lines = captureConsole(t);
    const result = await convergedRun(brandRoot);
    const printed = stripVTControlCharacters(lines.join('\n'));

    assert.strictEqual(result.status, 'success', 'the service goes on as it does today');
    assert.strictEqual(readConfigSource(brandRoot), UNAUTHORED);
    assert.ok(printed.includes('→ Set cloud.shared in config/omega.json5, or run manage in a terminal to answer'), `headless line missing from: ${printed}`);
  });
});
