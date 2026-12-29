/**
 * Test: what comes too late for a deletion, or runs while it does. Once a person's deletion has
 * ended nothing the backend wrote holds their id or their address: what was under way writes
 * nothing anew, a payment service's word about them is stored without them, and a second look
 * takes what a brand's own code or an open page wrote meanwhile. What the deletion itself takes:
 * users-deletions.test.js.
 *
 * The real functions of a full boot, over a project of each case's own on the emulators.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { mailConfirmLink } = require('../../dist/omega/libraries/confirm-address.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const Email = require('../../dist/omega/libraries/email/index.js');
const Transactional = require('../../dist/omega/libraries/email/transactional/index.js');
const Context = require('../../dist/omega/context.js');
const disputes = require('../../dist/omega/events/firestore/payments-disputes/providers/test.js');
const { sendDisputeEmail } = require('../../dist/omega/events/firestore/payments-disputes/send-dispute-email.js');
const paymentRecovered = loadHandler(require.resolve('../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/payment-recovered.js'));
const { deletionLane, answerSessions, recordOf, addressOf, DELETE_USER, DELETIONS } = require('../lib/_deletion-lane.js');
const { aroundReads } = require('../lib/_firestore-faults.js');
const { jobFile, jobDoc, runEvent, CONFIG } = require('../lib/_jobs-lane.js');
const { person } = require('../lib/_signup-lane.js');

const NOW = stamp();
const ADDRESS = addressOf('ada');
const OWN = { owner: 'ada' };

/** The mails kept of what was sent. */
const copies = async (lane) => (await lane.left()).filter((docPath) => docPath.startsWith('emails/'));

describe('what runs on while its person is deleted writes nothing of theirs anew', () => {
  test('a background job that counts a use then: neither the record nor what mirrors the count comes back', async (t) => {
    const lane = await deletionLane(t, {
      docs: { 'users/ada': recordOf('ada', { owns: { teams: ['a'] } }), 'teams/a': OWN, 'background-jobs/job-a': jobDoc('job-a') },
      files: { 'jobs/essay.js': jobFile('essay') },
    });
    const words = { ...CONFIG.features.words, usage: { pace: false, mirror: ['teams'] } };
    Object.assign(lane.omega.config, { ...CONFIG, features: { ...CONFIG.features, words } });
    const begun = Promise.withResolvers();
    const goOn = Promise.withResolvers();
    const counted = [];
    lane.omega.work = {
      essay: async ({ ctx }) => {
        begun.resolve();
        await goOn.promise;
        counted.push(await ctx.usage.consume('words', 120).then(() => 'went on', ({ message }) => message));
      },
    };

    const running = runEvent(lane.omega, await lane.admin.firestore().doc('background-jobs/job-a').get());
    await Promise.race([begun.promise, running]);
    await lane.forget();
    goOn.resolve();
    await running;

    assert.deepStrictEqual(await lane.left(), []);
    assert.deepStrictEqual([counted, lane.reported], [['went on'], []], 'a record that is gone is no fault');
  });

  for (const [when, hook] of [['before its person is looked up', 'before'], ['once its person was found', 'after']]) {
    test(`a cart's reminder that is due, ${when}`, async (t) => {
      const due = { ...OWN, id: 'ada', status: 'pending', productId: 'premium', type: 'subscription', frequency: 'monthly', reminderIndex: 0, nextReminderAt: NOW.timestampUNIX - 60, metadata: { created: NOW, updated: NOW } };
      const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'payments-carts/ada': due } });
      let isAsked = false;
      aroundReads(lane.admin, {
        [hook]: async (docPath) => {
          if (docPath !== 'users/ada' || isAsked) return;
          isAsked = true;
          await lane.forget();
        },
      });

      await lane.cron();

      assert.strictEqual(isAsked, true, 'the premise: the account went in between');
      assert.deepStrictEqual(await lane.left(), []);
    });
  }

  test('a waiting mail whose send fails then', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'emails-queue/a': { ...OWN, settings: { to: recordOf('ada'), subject: 'Your order', template: 'order' }, sendAt: NOW.timestampUNIX, metadata: { created: NOW } } } });
    // SendGrid is a cloud: its 500 is given here, as the mailer throws it
    const { mock } = t.mock.method(Transactional.prototype, 'send', async () => {
      await lane.forget();
      throw errorWithCode('Failed to send email: the mail service is down', 500);
    });

    await lane.cron();

    assert.strictEqual(mock.callCount(), 1, 'the premise: it was tried');
    assert.deepStrictEqual(await lane.left(), []);
  });
});

describe('a dispute that comes once its person is deleted', () => {
  const ALERT = { id: 'alert-1', provider: 'test', card: { last4: '4242', brand: 'visa' }, unitAmount: 499, currency: 'USD', transactionDate: '2026-01-05', customerEmail: ADDRESS, chargeId: 'ch_1' };
  // What the payment service says of the charge, and of the money it gave back
  const MATCH = { uid: 'ada', email: ADDRESS, method: 'charge-id', chargeId: 'ch_1', customerId: 'cus_1' };
  const DONE = { refundStatus: 'success', cancelStatus: 'success', refundId: 're_1', amountRefunded: 499, currency: 'USD', errors: [] };

  for (const { what, processDispute, status, refund } of [
    { what: 'is refunded and cancelled as always', processDispute: async () => DONE, status: 'resolved', refund: 'success' },
    { what: 'and cannot be handled stays with why', processDispute: async () => { throw new Error('The payment service is down'); }, status: 'failed', refund: 'pending' },
  ]) {
    test(`${what}, and its record names nobody`, async (t) => {
      const order = { id: 'order-1', ...OWN, type: 'one-time', provider: 'test', resourceId: 'cs_1', unified: { payment: { orderId: 'order-1', unitAmount: 499, currency: 'USD' } } };
      const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'payments-orders/order-1': order } });
      await lane.forget();
      t.mock.method(disputes, 'searchAndMatch', async () => MATCH);
      const { mock } = t.mock.method(disputes, 'processDispute', processDispute);
      const ref = lane.admin.firestore().doc('payments-disputes/alert-1');
      await ref.set({
        id: 'alert-1', owner: null, provider: 'chargeblast', status: 'pending', alert: ALERT, match: null, actions: { refund: 'pending', cancel: 'pending', email: 'pending' },
        errors: [], error: null, metadata: { created: NOW }, raw: { card: '4242424242424242', customerEmail: ADDRESS },
      });

      await lane.omega.functions.omega_paymentsDisputeOnWrite.run({ change: { before: { data: () => undefined }, after: await ref.get() }, context: { params: { alertId: 'alert-1' } } });

      const record = await lane.read('payments-disputes/alert-1');
      assert.strictEqual(mock.callCount(), 1, 'the money goes back all the same');
      assert.deepStrictEqual([record.status, record.actions.refund, record.alert.unitAmount, record.alert.currency, record.alert.chargeId], [status, refund, 499, 'USD', 'ch_1']);
      assert.strictEqual(record.owner, null);
      assert.deepStrictEqual(await lane.naming('ada'), []);
      assert.strictEqual(JSON.stringify(record).includes('4242'), false, 'nor does it hold the card');
    });
  }
});

describe('a mail that is out leaves no copy a deletion does not find', () => {
  test('the one that asks to confirm the address is its person\'s', async (t) => {
    const lane = await deletionLane(t, { people: [person('ada', { by: 'password' })], docs: { 'users/ada': recordOf('ada') } });
    await lane.inProduction(() => mailConfirmLink({ ctx: new Context(lane.omega), omega: lane.omega, uid: 'ada' }));
    assert.strictEqual((await copies(lane)).length, 1, 'the premise: it is kept while its person is there');

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), []);
  });

  // The brand has its copy in its own mailbox
  for (const [what, send] of [
    ['a dispute', (ctx) => sendDisputeEmail({ alert: { id: 'alert-1', provider: 'stripe', card: { last4: '4242', brand: 'visa' }, unitAmount: 499, currency: 'USD', transactionDate: '2026-01-05', customerEmail: ADDRESS }, match: { uid: 'ada', email: ADDRESS, chargeId: 'ch_1' }, result: { refundStatus: 'success', cancelStatus: 'success', errors: [] }, alertId: 'alert-1', ctx })],
    ['a payment that went through after all', (ctx) => paymentRecovered({ ctx, before: {}, after: { product: { id: 'premium', name: 'Premium' } }, order: { id: 'order-1', ...OWN, unified: { product: { id: 'premium', name: 'Premium' }, payment: { unitAmount: 499, currency: 'USD', frequency: 'monthly' } } }, uid: 'ada', userDoc: recordOf('ada') })],
  ]) {
    test(`the one that tells the brand of ${what} is kept nowhere`, async (t) => {
      const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada') } });

      await lane.inProduction(() => send(new Context(lane.omega)));

      assert.strictEqual(lane.delivered.length, 1, 'the premise: it is sent');
      assert.deepStrictEqual(await copies(lane), []);
    });
  }
});

describe('the second look, once no sign-in of the person works any more', () => {
  test('takes what was written with the person\'s id between the two, and is neither a fault nor a try', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'essays/a': OWN } });
    await lane.forget();
    const { retryCount, error } = await lane.deletion() ?? {};
    const db = lane.admin.firestore();
    await Promise.all(['essays/late', 'emails/in-flight'].map((docPath) => db.doc(docPath).set(OWN)));

    // A sign-in made right before the deletion counts in the database rules for an hour
    await lane.sweepIn(40);
    const tooEarly = await lane.left();
    lane.later(26);
    await lane.cron();
    const again = await lane.deletion();
    await lane.erase('ada');

    assert.deepStrictEqual(tooEarly, ['emails/in-flight', 'essays/late']);
    assert.deepStrictEqual([await lane.left(), await lane.deletion()], [[], undefined]);
    assert.deepStrictEqual([retryCount, error, again?.retryCount], [0, null, 0]);
    const loud = ['error', 'warn'].flatMap((level) => ['Deletion of ada', `${DELETIONS}/ada`].flatMap((words) => lane.said(level, words)));
    assert.deepStrictEqual([loud, lane.reported], [[], []]);
  });

  test('takes a record that an open page made again meanwhile, which names no owner', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada') } });
    await lane.forget();
    await lane.admin.firestore().doc('users/ada').set({ personal: { name: { first: 'Ada' } } });

    await lane.lookAgain();

    assert.deepStrictEqual([await lane.left(), await lane.deletion()], [[], undefined]);
  });

  test('is tried again when it fails, and the job goes once it has gone through', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada') } });
    await lane.forget();
    const db = lane.admin.firestore();
    db.listCollections = async () => { throw new Error('Firestore is down'); };
    await lane.lookAgain();
    const failed = await lane.deletion();
    delete db.listCollections;

    await lane.cron();
    await lane.erase('ada');

    assert.deepStrictEqual([failed?.status, failed?.retryCount], ['failed', 1]);
    assert.strictEqual(await lane.deletion(), undefined);
  });
});

describe('the goodbye of a deleted account', () => {
  const HOOK = `export default async ({ omega, user }) => {
    const essays = await omega.firebase.admin.firestore().collection('essays').where('owner', '==', user.uid).get();
    omega.goodbyes.push(essays.size);
    await omega.heldUp;
  };
  `;
  const RITA = { owner: 'rita', auth: { uid: 'rita', email: addressOf('rita') }, affiliate: { code: 'RITA7', referrals: [{ uid: 'ada', timestamp: NOW.timestamp }] } };

  /** A brand with a hook, whose mailing lists are answered here: `asked` holds each address they drop. */
  async function brandWithLists(t) {
    const lane = await deletionLane(t, {
      docs: { 'users/ada': recordOf('ada', { attribution: { affiliate: { code: 'RITA7' } } }), 'essays/a': OWN, 'users/rita': RITA },
      files: { 'hooks/auth/on-delete.js': HOOK },
    });
    const asked = [];
    lane.omega.goodbyes = [];
    t.mock.method(Email.prototype, 'remove', async (address) => { asked.push(address); return {}; });
    await lane.admin.firestore().doc(`marketing-prune-logs/${lane.omega.config.brand.id}/runs/2026-01`).set({ emails: [ADDRESS, addressOf('ben')] });

    return Object.assign(lane, { asked });
  }

  /** That nothing of Ada is left, on a list or in a log. */
  async function assertForgotten(lane) {
    assert.deepStrictEqual(await lane.left(), [`marketing-prune-logs/${lane.omega.config.brand.id}/runs/2026-01`, 'users/rita']);
    assert.deepStrictEqual(await lane.naming('ada'), []);
  }

  test('is said by the job where Google never told of the deletion, before a document goes, and once: word that comes later finds it said', async (t) => {
    const lane = await brandWithLists(t);
    answerSessions(t);
    await lane.requests([['ada', DELETE_USER]]);

    await lane.sweepIn(31);
    const { asked, omega: { goodbyes } } = lane;
    assert.deepStrictEqual([asked, goodbyes], [[ADDRESS], [1]], 'the lists drop the address, and the hook still finds the essay');
    await assertForgotten(lane);

    await lane.toldAgain();
    await lane.erase('ada');
    await lane.lookAgain();
    assert.deepStrictEqual([asked, goodbyes], [[ADDRESS], [1]]);
    assert.strictEqual(await lane.deletion(), undefined);
  });

  test('is said once more by the job where the function that said it died half way', async (t) => {
    const lane = await brandWithLists(t);
    const user = await lane.admin.auth().getUser('ada');
    const reached = Promise.withResolvers();
    // The hook never comes back, so this function ends nowhere, as one whose machine is gone
    lane.omega.heldUp = { then() { reached.resolve(); } };
    await lane.admin.auth().deleteUser('ada');
    lane.omega.functions.omega_authOnDelete.run({ user, context: { eventType: 'providers/firebase.auth/eventTypes/user.delete', params: {} } });
    await reached.promise;
    delete lane.omega.heldUp;

    await lane.sweepIn(31);

    assert.deepStrictEqual(lane.omega.goodbyes, [1, 1], 'the hook runs again, and finds everything as before');
    assert.strictEqual(lane.asked.at(-1), ADDRESS);
    await assertForgotten(lane);
  });
});
