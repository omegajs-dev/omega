/**
 * Test: the nightly job that ends each account whose person asked for it and has had 14 days to
 * take it back. It asks anew whether somebody still charges them: a plan or an open checkout
 * holds the deletion, and once nothing does the wait begins anew. On a doubt nothing is deleted.
 *
 * The real job over a project of each case's own on the emulators. The test payment service
 * answers from the orders there, and Stripe, a cloud, from the case. What a deletion takes with
 * it: users-deletions.test.js.
 */
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { describe, test } = require('@omega.js/backend/test');
const capture = require('../../dist/test/utils/email-capture.js');
const { deletionLane, answerSessions, recordOf, addressOf, DELETE_USER } = require('../lib/_deletion-lane.js');
const { paidSubscription, subscriberDocs, subscriptionPayload, stamp, stripeAccount, stripeError, withStripe } = require('../lib/_webhook-harness.js');

const NOW = stamp().timestampUNIX;

const PLAN_RUNS = 'Your plan Premium is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.';

/** The wait of an account whose person asked this many days ago. */
const asked = (days) => ({ deletion: { asked: stamp(NOW - (days * 86400)), held: null } });

/** The record of an account whose sign-up is finished, which waits since this many days. */
const waiting = (uid, days, data = {}) => ({ [`users/${uid}`]: recordOf(uid, { flags: { signupProcessed: true }, ...asked(days), ...data }) });

/** Ada's account, which waits since this many days, and the plan she has bought meanwhile, on her record and on its order. */
function withPlan(days, provider = 'test') {
  const subscription = paidSubscription({ resourceId: 'sub_1', orderId: 'order-1', provider });

  return { ...subscriberDocs({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1', provider, subscription }), ...waiting('ada', days, { subscription }) };
}

/**
 * The project, and its nights.
 * @param {object} t - The case
 * @param {Object<string, object>} docs - Its documents, by path
 * @returns {Promise<object>} deletionLane's answer, `signOuts()`, how often sessions were ended, `ASKED`, `HELD` and `GONE`,
 *   the subjects of the three mails, and the calls below
 */
async function nightLane(t, docs) {
  const signOuts = answerSessions(t);
  const lane = await deletionLane(t, { docs });
  const { name } = lane.omega.config.brand;

  return Object.assign(lane, {
    signOuts,
    ASKED: `Your ${name} account will be deleted`,
    HELD: `Your ${name} account has not been deleted yet`,
    GONE: `Your ${name} account has been deleted`,

    /**
     * A night in which Ada acts while it asks Stripe about her plan, whatever her record says.
     * @param {Array<object>} asks - Her requests, one after another
     * @param {object} [plan] - How the plan stands at Stripe. It is over there with none
     * @returns {Promise<Array<{ status: number, body: * }>>} Their answers
     */
    async nightWhile(asks, plan = { status: 'canceled', canceled_at: NOW - 3600 }) {
      const stripe = stripeAccount({ subscriptions: [{ ...subscriptionPayload({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1' }), ...plan }] });
      const { retrieve } = stripe.subscriptions;
      const unsent = [...asks];
      const answers = [];

      stripe.subscriptions.retrieve = async (...query) => {
        // Taken out before it is sent: a request of hers can ask Stripe too
        while (unsent.length) answers.push(...await lane.requests([['ada', unsent.shift()]]));

        return retrieve(...query);
      };
      await withStripe(stripe, () => lane.nightIn());

      return answers;
    },

    /** Whether a person can still sign in. */
    isThere: async (uid = 'ada') => (await lane.admin.auth().listUsers()).users.some((user) => user.uid === uid),

    /** The words of each mail to Ada so far, as far as the capture keeps them. */
    words: () => capture.readCaptured(lane.omega).filter(({ to }) => to.includes(addressOf('ada'))).map(({ summary }) => summary),
  });
}

/** That Ada's account stays as `record` says, with no job that would take anything of hers. */
async function assertStays(lane, record) {
  const { metadata, ...stored } = await lane.record('ada');

  assert.deepStrictEqual([await lane.isThere(), await lane.deletion()], [true, undefined]);
  assert.deepStrictEqual(stored, record);
}

describe('an account that has waited to be deleted', () => {
  test('ends after 14 days as an admin\'s deletion does: the sign-in goes, the last mail names no reason, and the job leaves nothing of the person', async (t) => {
    const lane = await nightLane(t, { ...waiting('ada', 15), 'essays/a': { owner: 'ada' } });

    await lane.nightIn();

    assert.deepStrictEqual([await lane.isThere(), (await lane.deletion())?.owner], [false, 'ada']);
    assert.deepStrictEqual(await lane.mails('ada'), [lane.GONE]);
    assert.doesNotMatch(lane.words()[0], /\breason\b/i);

    // Google's own word of the deleted account never comes here, so the sweep starts the job
    await lane.sweepIn(31);
    assert.deepStrictEqual([await lane.left(), await lane.naming('ada')], [[], []]);
  });

  test('is left alone on the 13th day', async (t) => {
    const docs = waiting('ada', 13);
    const lane = await nightLane(t, docs);

    await lane.nightIn();

    await assertStays(lane, docs['users/ada']);
    assert.deepStrictEqual(await lane.mails('ada'), []);
  });

  test('takes the copy of the person\'s data along that was still ready', async (t) => {
    const path = 'owner/ada/data-requests/ready.json';
    const made = stamp(NOW - (15 * 86400));
    const lane = await nightLane(t, {
      ...waiting('ada', 15), 'data-requests/ready': { owner: 'ada', status: 'completed', reason: '', downloads: 0, file: { path, size: 2 }, metadata: { created: stamp(NOW - (30 * 86400)), updated: made, completed: made } },
    });
    await lane.bucket.file(path).save('{}');

    await lane.nightIn();
    await lane.sweepIn(31);

    assert.deepStrictEqual([await lane.files(), await lane.left()], [[], []]);
  });
});

describe('a deletion that somebody who still charges the person holds', () => {
  test('stays while a plan runs, which the record and one mail say. Once the plan is cancelled a new wait begins, with the mail of the first one, and after 14 days more the account goes', async (t) => {
    const docs = withPlan(15);
    const lane = await nightLane(t, docs);

    await lane.nightIn();
    const { deletion } = docs['users/ada'];
    await assertStays(lane, { ...docs['users/ada'], deletion: { ...deletion, held: PLAN_RUNS } });
    assert.strictEqual(lane.said('log', ' 1 held,').length, 1);
    assert.deepStrictEqual(await lane.mails('ada'), [lane.HELD]);
    assert.ok(lane.words()[0].includes(PLAN_RUNS), lane.words()[0]);

    await lane.nightIn(1);
    assert.deepStrictEqual([await lane.isThere(), await lane.mails('ada')], [true, [lane.HELD]], 'the next night asks again, and mails nobody');

    await lane.admin.firestore().doc('users/ada').update({ 'subscription.status': 'cancelled' });
    await lane.admin.firestore().doc('payments-orders/order-1').update({ 'unified.status': 'cancelled' });
    await lane.nightIn(1);
    // The clock stands where the case has put it
    assert.deepStrictEqual((await lane.record('ada')).deletion, { asked: stamp(), held: null });
    assert.deepStrictEqual(await lane.mails('ada'), [lane.HELD, lane.ASKED]);

    await lane.nightIn(13);
    assert.strictEqual(await lane.isThere(), true, 'it has 14 days once more');

    await lane.nightIn(1);
    assert.strictEqual(await lane.isThere(), false);
    assert.deepStrictEqual(await lane.mails('ada'), [lane.HELD, lane.ASKED, lane.GONE]);
  });

  test('stays while a checkout can still be paid, and says until when', async (t) => {
    const end = NOW + 3600;
    const docs = {
      ...waiting('ada', 15),
      'payments-intents/order-9': { id: 'order-9', provider: 'stripe', owner: 'ada', status: 'pending', productId: 'premium', type: 'subscription', raw: { id: 'cs_9', expires_at: end }, metadata: { created: stamp(NOW - 3600) } },
    };
    const lane = await nightLane(t, docs);

    await lane.nightIn();

    const held = `A checkout you opened can still be paid until ${new Date(end * 1000).toUTCString()}. Your account can be deleted after that.`;
    await assertStays(lane, { ...docs['users/ada'], deletion: { ...docs['users/ada'].deletion, held } });
  });
});

describe('a deletion the night is in doubt about', () => {
  test('waits on as it is while the payment service does not answer, and the next account of that night goes. The log and Sentry hear of the account, the service, the plan and what the service said', async (t) => {
    const docs = { ...withPlan(16, 'stripe'), ...waiting('ben', 15) };
    const lane = await nightLane(t, docs);
    const heard = [];
    lane.omega.sentry.captureException = (error) => heard.push(error);
    const answer = `The connection was closed, as we wrote to ${addressOf('ada')}`;

    await withStripe({ subscriptions: { retrieve: async () => { throw stripeError('unreachable', answer); } } }, () => lane.nightIn());

    await assertStays(lane, docs['users/ada']);
    assert.deepStrictEqual(await lane.mails('ada'), []);
    assert.deepStrictEqual([await lane.isThere('ben'), await lane.mails('ben')], [false, [lane.GONE]]);
    const line = lane.said('error', 'The deletion of ada stays as it is until the next night').join('\n');
    const report = heard.map((error) => inspect(error)).join('\n');
    for (const words of ['The deletion of ada', 'stripe', 'sub_1', 'The connection was closed']) {
      assert.ok(line.includes(words), `the log, "${words}": ${line}`);
      assert.ok(report.includes(words), `Sentry, "${words}": ${report}`);
    }
    assert.strictEqual(line.includes(addressOf('ada')), false, 'the log holds no address');
  });

  const KEEP = { route: 'omega/user/deletion', method: 'DELETE', body: {} };

  /** Ada's account, whose 14 days are over, with a plan at Stripe. `held` is what kept it the night before. */
  function asksStripe(held = null) {
    const docs = withPlan(15, 'stripe');
    docs['users/ada'].deletion.held = held;

    return docs;
  }

  for (const [which, held, plan] of [['whose days are over', null], ['that was held', PLAN_RUNS], ['that a plan would hold', null, { status: 'active' }]]) {
    test(`${which} ends when its person keeps the account while the night asks the payment service: the account and its sessions stay, nobody is told that it goes, and the log calls nobody held`, async (t) => {
      const lane = await nightLane(t, asksStripe(held));

      const answers = await lane.nightWhile([KEEP], plan);

      assert.deepStrictEqual(answers, [{ status: 200, body: { success: true } }], 'the premise');
      assert.deepStrictEqual([await lane.isThere(), lane.signOuts(), await lane.deletion(), await lane.mails('ada')], [true, 0, undefined, []]);
      assert.ok(!(await lane.record('ada')).deletion?.asked.timestampUNIX, 'and it waits for nothing any more');
      assert.deepStrictEqual([lane.said('log', 'is held'), lane.said('log', ' 0 held,').length], [[], 1]);
    });
  }

  test('that its person takes back and asks for once more, while the night asks the payment service, waits from then on: the account stays, and one mail says that it waits', async (t) => {
    const lane = await nightLane(t, asksStripe());

    const answers = await lane.nightWhile([KEEP, DELETE_USER]);

    assert.deepStrictEqual(answers.map(({ body }) => body), [{ success: true }, { success: true, waiting: true }], 'the premise');
    assert.deepStrictEqual([await lane.isThere(), lane.signOuts(), await lane.deletion(), await lane.mails('ada')], [true, 0, undefined, [lane.ASKED]]);
    const { deletion } = await lane.record('ada');
    assert.deepStrictEqual(deletion, { asked: stamp(deletion.asked.timestampUNIX), held: null });
    assert.ok(deletion.asked.timestampUNIX >= NOW, 'the moment it was asked for again');
  });

  test('that was held takes no data request along that its person made after keeping the account, while the night asked the payment service', async (t) => {
    const lane = await nightLane(t, asksStripe(PLAN_RUNS));

    const [, { status, body }] = await lane.nightWhile([KEEP, { route: 'omega/user/data-request', method: 'POST', body: { confirmed: true } }]);

    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual((await lane.read(`data-requests/${body.request.id}`))?.status, 'pending');
    assert.deepStrictEqual(await lane.mails('ada'), [`Your data request has been received #${body.request.id}`]);
  });

  test('waits on whole when the sign-in cannot be deleted, and the next night ends it', async (t) => {
    const docs = { ...waiting('ada', 15), 'essays/a': { owner: 'ada' } };
    const lane = await nightLane(t, docs);
    const { mock } = t.mock.method(lane.admin.auth(), 'deleteUser', async () => { throw new Error('Auth is down'); });

    await lane.nightIn();
    await assertStays(lane, docs['users/ada']);
    assert.ok(mock.callCount() > 0, 'the premise');
    assert.deepStrictEqual([await lane.left(), await lane.mails('ada')], [Object.keys(docs).sort(), []]);

    mock.restore();
    await lane.nightIn(1);
    assert.deepStrictEqual([await lane.isThere(), (await lane.deletion())?.owner, await lane.mails('ada')], [false, 'ada', [lane.GONE]]);
  });
});
