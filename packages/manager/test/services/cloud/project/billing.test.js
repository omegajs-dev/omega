/**
 * The `billing` step: the plan of the project, the billing account a run links, named in the
 * config or picked by a person, and the answer that a brand stays on the free plan.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

const { PROJECT, FIREBASE_WRITEBACK_CONFIG, brandConfig, fakeFirebase, handlerContext } = require('../../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

describe('cloud', () => {
  test('billing: Spark plan with no cloud.billingAccount warns instead of linking', async () => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({ getProjectBillingInfo: { billingEnabled: false } });

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
    // the skip announces itself to the run-summary aggregate
    assert.ok(result.output.billing.needsInteractive.includes('billing account'));
  });

  test('billing: an unreadable billing API says "could not check", never announces Spark', async (t) => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    // Null is a read Google refused, so the step knows nothing about the plan
    const api = fakeFirebase({ getProjectBillingInfo: null });
    const lines = captureConsole(t);

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
    assert.match(result.output.billing.error, /could not check/i);
    const printed = lines.join('\n');
    assert.match(printed, /Could not check the billing plan/);
    assert.ok(!printed.includes('Spark plan (free tier)'), 'never states a plan it did not read');
  });

  test('billing: cloud.billingAccount: false = the user chose Spark: clean success, no nagging, no link', async () => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({ getProjectBillingInfo: { billingEnabled: false } });
    const config = brandConfig({ cloud: { billingAccount: false } });

    const result = await handler(handlerContext(config, api));

    assert.strictEqual(result.status, undefined); // success: an opt-out is a clean state
    assert.strictEqual(api.mutations().length, 0);
    assert.ok(result.output.billing.note.includes('opted out'));
  });

  test('billing: interactive flow lists accounts, lands the pick in omega.json5, links it', async () => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      listBillingAccounts: [
        { name: 'billingAccounts/OTHER-111', displayName: 'Other Org', open: true },
        { name: 'billingAccounts/FIXTURE-222', displayName: 'Fixture Brand', open: true },
      ],
      linkBillingAccount: {},
    });
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', '\r'); // Yes
      // "+ Create new" lists first but the cursor lands on the brand match
      await tty.answer('Select Billing account:', '\r');
      const result = await run;

      assert.strictEqual(result.state.billing.enabled, true);
      assert.deepStrictEqual(api.callsTo('linkBillingAccount')[0].args, [PROJECT, 'billingAccounts/FIXTURE-222']);
      assert.strictEqual(config.cloud.billingAccount, 'billingAccounts/FIXTURE-222');
      assert.ok(readConfigSource(brandRoot).includes('billingAccount: "billingAccounts/FIXTURE-222"'));
    } finally {
      tty.close();
    }
  });

  test('billing: interactive opt-out lands cloud.billingAccount: false and stays on Spark', async () => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      listBillingAccounts: [
        { name: 'billingAccounts/FIXTURE-222', displayName: 'Fixture Brand', open: true },
      ],
      // no linkBillingAccount response: any link attempt fails loudly
    });
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', '\r'); // Yes
      // Choices: + Create new, Fixture Brand, Stay on the Spark plan: cursor on the brand match
      await tty.answer('Select Billing account:', `${DOWN_ARROW}\r`);
      const result = await run;

      assert.strictEqual(result.status, undefined); // success: an opt-out is a clean state
      assert.ok(result.output.billing.note.includes('opted out'));
      assert.strictEqual(config.cloud.billingAccount, false);
      assert.ok(readConfigSource(brandRoot).includes('billingAccount: false'));
      assert.strictEqual(api.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  test('billing: Spark plan with a configured account links it', async () => {
    const handler = require('../../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      linkBillingAccount: {},
    });
    const config = brandConfig({ cloud: { billingAccount: 'billingAccounts/MY-OWN' } });

    const result = await handler(handlerContext(config, api));

    assert.strictEqual(result.state.billing.enabled, true);
    assert.deepStrictEqual(api.callsTo('linkBillingAccount')[0].args, [PROJECT, 'billingAccounts/MY-OWN']);
  });
});
