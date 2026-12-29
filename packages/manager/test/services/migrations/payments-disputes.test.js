/**
 * The payments-disputes migration on a real Firestore emulator: a dispute names the person
 * whose payment it is about as `owner`, where the old record had them under `match`. The
 * suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');

const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith } = require('../../lib/migrations-fixtures.js');

/** A dispute as the trigger left it, with `match` and, once it is converted, its `owner`. */
const disputeOf = (id, match, owner = {}) => ({ id, status: 'resolved', alert: { id, provider: 'stripe', unitAmount: 999, currency: 'USD' }, match, ...owner });

const CHARGE = { chargeId: 'ch_1', customerId: 'cus_1', email: 'one@fixture-brand.test' };

const OLD = {
  'payments-disputes/of-a-person': disputeOf('of-a-person', { ...CHARGE, uid: 'uid-1' }),
  'payments-disputes/of-nobody-known': disputeOf('of-nobody-known', { ...CHARGE, uid: null }),
  'payments-disputes/unmatched': disputeOf('unmatched', null),
};

const CONVERTED = {
  'payments-disputes/of-a-person': disputeOf('of-a-person', CHARGE, { owner: 'uid-1' }),
  'payments-disputes/of-nobody-known': disputeOf('of-nobody-known', CHARGE, { owner: null }),
  'payments-disputes/unmatched': disputeOf('unmatched', null, { owner: null }),
};

describe('migrations-payments-disputes', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('payments-disputes'); });
  after(() => google?.stop());

  test('payments-disputes: the matched person becomes the owner and stands there alone, one that matched nobody has null, and a second run writes nothing', async () => {
    const project = await projectWith(google, OLD);
    const migrate = () => runService(brandConfig(), { project, options: { migration: 'payments-disputes', execute: true } });

    const result = await migrate();

    assert.strictEqual(result.status, 'success');
    const left = await Promise.all(Object.keys(OLD).map(async (docPath) => [docPath, await project.read(docPath)]));
    assert.deepStrictEqual(Object.fromEntries(left), CONVERTED);

    await migrate();
    assert.strictEqual(project.writes().length, Object.keys(OLD).length, 'one write for each, and none by the second run');
  });
});
