/**
 * Test: the frequent cron starts a job again that failed or was left behind, gives up after
 * the fifth try, and leaves one that came in long ago alone. One sweep serves both kinds of
 * job, a payment provider's webhook and the slow work of a sign-up, so each case runs on both.
 *
 * The real scheduled function over a project of the case's own on the emulator, where no
 * trigger answers a job put back. A job's age is Firestore's own time of its last write, so
 * a case moves the clock and never the document. A webhook the sweep brings back is run to
 * its end in payments/webhooks/retry-sweep.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { signupLane } = require('../lib/_signup-lane.js');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

// A job of each kind as its writer leaves it.
const KINDS = {
  'payments-webhooks': (id) => ({
    id, provider: 'test', owner: 'ada', raw: { id }, event: { type: 'customer.subscription.updated', category: 'subscription', resourceType: 'subscription', resourceId: 'sub-1' }, metadata: { created: stamp() },
  }),
  'users-signups': (id) => ({ id, owner: id, done: {}, metadata: { created: stamp() } }),
};

/** What the sweep decides about, of one job. */
const stateOf = ({ status, retryCount, deadLetter }) => ({ status, retryCount, deadLetter: Boolean(deadLetter) });

for (const [collection, build] of Object.entries(KINDS)) {
  /** A project holding one job of this kind in each state, by name. */
  const holding = async (t, states) => {
    const lane = await signupLane(t, {
      people: [],
      docs: Object.fromEntries(Object.entries(states).map(([id, state]) => [`${collection}/${id}`, { ...build(id), error: null, ...state }])),
    });

    return { ...lane, job: (id) => lane.read(`${collection}/${id}`) };
  };

  describe(`the sweep of ${collection}`, () => {
    test('a job that failed four times is started again, and one that failed five times is given up, once', async (t) => {
      const lane = await holding(t, { four: { status: 'failed', retryCount: 4 }, five: { status: 'failed', retryCount: 5 } });

      await lane.cron();
      const five = lane.admin.firestore().doc(`${collection}/five`);
      const givenUp = await five.get();
      await lane.cron();

      assert.deepStrictEqual(stateOf(await lane.job('four')), { status: 'pending', retryCount: 4, deadLetter: false });
      assert.deepStrictEqual(stateOf(givenUp.data()), { status: 'failed', retryCount: 5, deadLetter: true });
      assert.ok((await five.get()).updateTime.isEqual(givenUp.updateTime), 'the next sweep leaves it alone');
    });

    test('a job nothing has touched for 31 minutes is started again and counts a try, and one of 29 is left alone', async (t) => {
      const lane = await holding(t, { waiting: { status: 'pending', retryCount: 0 }, running: { status: 'processing', retryCount: 1 }, finished: { status: 'completed', retryCount: 0 } });
      const written = Date.now();
      const states = async () => Promise.all(['waiting', 'running', 'finished'].map(async (id) => stateOf(await lane.job(id))));
      const before = await states();
      t.mock.timers.enable({ apis: ['Date'], now: written + (29 * MINUTE) });

      await lane.cron();
      const at29 = await states();
      t.mock.timers.setTime(written + (31 * MINUTE));
      await lane.cron();

      assert.deepStrictEqual(at29, before);
      assert.deepStrictEqual(await states(), [
        { status: 'pending', retryCount: 1, deadLetter: false },
        { status: 'pending', retryCount: 2, deadLetter: false },
        { status: 'completed', retryCount: 0, deadLetter: false },
      ]);
    });

    test('a failed job behind a hundred given-up ones is started again, whether its document has the given-up mark or is from before there was one', async (t) => {
      const givenUp = Array.from({ length: 100 }, (_, at) => [`given-up-${at}`, { status: 'failed', retryCount: 5, deadLetter: true }]);
      const lane = await holding(t, {
        ...Object.fromEntries(givenUp),
        marked: { status: 'failed', retryCount: 1, deadLetter: false },
        unmarked: { status: 'failed', retryCount: 1 },
      });

      await lane.cron();

      const again = { status: 'pending', retryCount: 1, deadLetter: false };
      assert.deepStrictEqual([stateOf(await lane.job('marked')), stateOf(await lane.job('unmarked'))], [again, again]);
    });

    test('a job left behind or failed is started again while it came in within the last 7 days, and never after that', async (t) => {
      const lane = await holding(t, { waiting: { status: 'pending', retryCount: 0 }, running: { status: 'processing', retryCount: 1 }, failed: { status: 'failed', retryCount: 1 } });
      const cameIn = Date.now();
      const states = async () => Promise.all(['waiting', 'running', 'failed'].map(async (id) => stateOf(await lane.job(id))));
      const before = await states();
      // The older look first: a job that is started again is one somebody has just touched
      t.mock.timers.enable({ apis: ['Date'], now: cameIn + (8 * DAY) });

      await lane.cron();
      const at8 = await states();
      t.mock.timers.setTime(cameIn + (6 * DAY));
      await lane.cron();

      assert.deepStrictEqual(at8, before);
      assert.deepStrictEqual(await states(), [
        { status: 'pending', retryCount: 1, deadLetter: false },
        { status: 'pending', retryCount: 2, deadLetter: false },
        { status: 'pending', retryCount: 1, deadLetter: false },
      ]);
    });
  });
}
