/**
 * Test: a scheduled job that walks through many people names, on each line about one of
 * them, that person and nobody else, and on its last one, about them all, nobody. The
 * job of queued mails works on many at once, so its lines say whom each mail goes to.
 *
 * The real jobs on a real instance, over a project of the case's own on the emulator. Each
 * mail runs the real mailer up to the capture every testing send ends at.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { COLLECTION } = require('@omega.js/client/modules/abandoned-cart.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { answerSessions } = require('../lib/_deletion-lane.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownMailer } = require('../lib/_own-omega.js');
const { CONFIG, trialCandidate } = require('../lib/_webhook-harness.js');

const DAY = 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

// Each record of theirs holds the uid in its own id, so a line about one of them holds it too
const ADA = 'person-ada';
const GRACE = 'person-grace';

const accountOf = (uid, data) => ({ [`users/${uid}`]: { auth: { uid, email: `${uid}@example.com` }, ...data } });

/** A request for one's data, made this many days ago, its file ready since the first night past its 14 days. */
const dataRequest = (uid, status, days) => ({
  [`data-requests/${uid}-request`]: {
    status, owner: uid, metadata: { created: stamp(now() - (days * DAY)), completed: status === 'completed' ? stamp(now() - ((days - 15) * DAY)) : { timestamp: null, timestampUNIX: 0 } },
  },
});

/** A job of the collection that failed this often. */
const stoppedJob = (collection, uid, retryCount) => ({
  [`${collection}/${uid}-job`]: { id: `${uid}-job`, owner: uid, status: 'failed', retryCount, error: 'it failed', metadata: { created: stamp() } },
});

/** Somebody who left the checkout, their first reminder due. */
const cart = (uid) => ({
  ...accountOf(uid, { subscription: { product: { id: 'basic' }, status: 'active' } }),
  [`${COLLECTION}/${uid}`]: { id: uid, owner: uid, status: 'pending', productId: 'premium', type: 'subscription', frequency: 'monthly', reminderIndex: 0, nextReminderAt: now() - 5 },
});

/** Somebody whose trial is over, at a provider that knows of no subscription. */
const trial = (uid) => accountOf(uid, trialCandidate('test', `sub-of-${uid}`, now() - 5 * DAY));

/** Somebody whose cancelled PayPal plan has run out. */
const paypalPlan = (uid) => accountOf(uid, {
  subscription: {
    product: { id: 'premium', name: 'Premium' },
    status: 'active',
    expires: stamp(now() - DAY),
    cancellation: { pending: true, date: stamp(now() - DAY) },
    payment: { provider: 'paypal', orderId: null, resourceId: `sub-of-${uid}`, frequency: 'monthly', unitAmount: 499, currency: 'USD' },
  },
});

/** Somebody who asked for the deletion of their account, its 14 days over. */
const waitingDeletion = (uid) => accountOf(uid, { owner: uid, flags: { signupProcessed: true }, deletion: { asked: stamp(now() - (15 * DAY)), held: null } });

// Each job, the records that have it do something for both, and how many mails that is
const JOBS = {
  'two data requests, one whose copy is started and one that is over': { job: 'daily/data-requests', docs: { ...accountOf(ADA), ...dataRequest(ADA, 'pending', 15), ...dataRequest(GRACE, 'completed', 46) } },
  'two stopped jobs, one started again and one given up': { job: 'frequent/sweep-jobs', docs: { ...stoppedJob('payments-webhooks', ADA, 1), ...stoppedJob('payments-webhooks', GRACE, 5) } },
  'two unfinished carts': { job: 'frequent/abandoned-carts', docs: { ...cart(ADA), ...cart(GRACE) }, mails: 2 },
  'two ended trials': { job: 'daily/trial-lapse-sweep', docs: { ...trial(ADA), ...trial(GRACE) } },
  'two ended PayPal plans': { job: 'daily/expire-paypal-cancellations', docs: { ...paypalPlan(ADA), ...paypalPlan(GRACE) }, mails: 2 },
  'two accounts that have waited to be deleted': { job: 'daily/waiting-deletions', docs: { ...waitingDeletion(ADA), ...waitingDeletion(GRACE) }, mails: 2 },
};

/** One run of a job over `docs`, waited for until its mails are made: every line it wrote. */
async function run(t, { job, docs, mails = 0 }) {
  // An account that ends has its sessions ended by the run's own backend, which knows neither of the two
  answerSessions(t);
  const { projectId, admin } = await ownFirestore({ docs, authUids: [ADA, GRACE] });
  const cloud = { provider: 'firebase', config: { projectId, storageBucket: admin.storage().bucket().name } };
  const { omega, ctx, calls, sent, statuses } = ownMailer({ config: { ...CONFIG, cloud }, admin });
  const handler = loadHandler(require.resolve(`../../dist/omega/events/cron/${job}.js`));

  await handler({ ctx, omega, context: {} });
  await t.waitFor(() => assert.strictEqual(sent.length, mails), { timeout: SPAWN_TIMEOUT });
  // One that fails has its lines too
  await statuses().catch(() => {});

  return calls;
}

/** The lines about one person. */
const about = (calls, uid) => calls.filter(({ line }) => line.includes(uid));

describe('Whom the lines of a job name', () => {
  for (const [what, job] of Object.entries(JOBS)) {
    test(`${what} in one run: each line about a person names that person alone`, async (t) => {
      const calls = await run(t, job);
      const totals = calls.filter(({ line }) => /^(Completed!|Swept )/.test(line));

      for (const uid of [ADA, GRACE]) {
        assert.ok(about(calls, uid).length, `the job says what it did for ${uid}: ${calls.map(({ line }) => line).join('\n')}`);
        assert.deepStrictEqual(about(calls, uid).filter((call) => call.uid !== uid).map(({ line }) => line), []);
      }
      assert.ok(totals.length, 'the job ends on a line about them all');
      assert.deepStrictEqual(totals.filter(({ uid }) => uid !== null).map(({ line }) => line), []);
    });
  }

  test('two queued mails in one run: each line about one says whom it goes to, sent or dropped', async (t) => {
    const queued = (uid) => ({ [`emails-queue/mail-${uid}`]: { settings: { to: uid, subject: 'Your checkup', template: 'card', data: { content: { title: 'Hi', message: 'Hello' } } }, sendAt: now() - 60 } });

    // Grace has no record, so hers can never be sent
    const calls = await run(t, { job: 'frequent/email-queue', docs: { ...accountOf(ADA), ...queued(ADA), ...queued(GRACE) }, mails: 2 });

    for (const uid of [ADA, GRACE]) {
      const lines = about(calls, `mail-${uid}`).map(({ line }) => line);

      assert.ok(lines.length, `a line is about the mail of ${uid}: ${calls.map(({ line }) => line).join('\n')}`);
      assert.deepStrictEqual(lines.filter((line) => !line.includes(`to=uid:${uid}`)), []);
    }
  });
});
