/**
 * Test: a sign-up sends its four onboarding emails. A testing send is RECORDED by
 * `Transactional.send()` instead of delivered, so the sign-up's job runs its real sends
 * and this suite reads them back, split by the mailer's `SEND_AT_LIMIT` (71 hours): the
 * welcome and the 24-hour discount nudge are built, rendered and CAPTURED, and the 5-day
 * checkup and the 10-day feedback request land in `emails-queue` for the frequent cron.
 *
 * The first case is the running stack: the browser's request over the web, and the
 * function its job starts by itself.
 */
const capture = require('../../../../dist/test/utils/email-capture.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, applyEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { signupLane, TICKS, ACTIVITY } = require('../../../lib/_signup-lane.js');

const ACCOUNT = 'signup-emails';

/**
 * The queued emails addressed to one uid.
 *
 * @param {object} admin - The admin SDK handle
 * @param {string} uid - The recipient
 * @returns {Promise<object[]>} The queue documents' data
 */
async function queuedFor(admin, uid) {
  const snapshot = await admin.firestore().collection('emails-queue').get();

  return snapshot.docs
    .map((doc) => doc.data())
    .filter((data) => data?.settings?.to === uid);
}

describe('a sign-up sends the welcome email and schedules the follow-ups', () => {
  test('the job captures the welcome and the nudge, and queues the follow-ups', async (t) => {
    const { http, accounts, admin, firestore, omega } = await emulator();
    const account = accounts[ACCOUNT];

    // Clear first: the store outlives a run, and the account has the same address in each
    capture.clearCaptured(omega);

    const response = await http.as(ACCOUNT).post(ACTIVITY, { consent: TICKS });
    assertSuccess(response, 'the browser\'s request should succeed');
    await t.waitFor(async () => assert.strictEqual((await firestore.get(`users-signups/${account.uid}`)).status, 'completed'), { timeout: SPAWN_TIMEOUT, interval: 250 });

    // --- The two that go out now ---
    // Addressed to THIS persona: the store is one file per project
    const captured = capture.readCaptured(omega).filter((record) => record.to.includes(account.email));

    assert.strictEqual(captured.length, 2, `a sign-up owes two immediate emails, got ${captured.length}: ${captured.map((r) => r.subject).join(' | ')}`);

    for (const record of captured) {
      assert.deepStrictEqual(record.to, [account.email], 'every onboarding email goes to the new account, and to nobody else');
      assert.strictEqual(record.template, 'card', 'both ride the card template');
    }

    const brandName = omega.config.brand.name;
    const welcome = captured.find((record) => record.subject === `Welcome to ${brandName}!`);

    assert.ok(welcome, `the welcome email is sent, got: ${captured.map((r) => r.subject).join(' | ')}`);
    assert.strictEqual(welcome.sendAt, null, 'the welcome email goes out immediately');
    assert.ok(welcome.summary.includes(`Welcome to ${brandName}`), `its body is the rendered welcome, got: ${welcome.summary}`);

    const nudge = captured.find((record) => record !== welcome);
    const hoursOut = (nudge.sendAt - Math.floor(Date.now() / 1000)) / 3600;

    assert.match(nudge.subject, /something for you/, `the discount nudge is scheduled, got: ${nudge.subject}`);
    assert.ok(hoursOut > 23 && hoursOut < 25, `the nudge is due about 24 hours out, not ${hoursOut}`);

    // --- The two the mailer queues, being past its scheduling limit ---
    const queued = await queuedFor(admin, account.uid);
    const checkup = queued.find((data) => data.settings.categories?.includes('account/checkup'));
    const feedback = queued.find((data) => data.settings.categories?.includes('engagement/feedback'));

    assert.strictEqual(queued.length, 2, `two follow-ups are queued, got: ${queued.map((d) => (d.settings.categories || []).join('+')).join(' | ')}`);
    assert.ok(checkup && feedback, 'the checkup and the feedback request');
    assert.strictEqual(feedback.settings.template, 'feedback', 'the feedback request rides its own template');
  });

  test('the checkup and the feedback request are due whole UTC days out in any zone', async (t) => {
    const lane = await signupLane(t);
    await lane.browser('ada');
    // The zone belongs to the whole process, so the case sets it and puts it back;
    // Los Angeles moves its clocks on Mar 8, inside both waits
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.000Z') });

    await lane.work('ada');

    const queued = [...await lane.all()].filter(([docPath]) => docPath.startsWith('emails-queue/'));
    assert.deepStrictEqual(
      Object.fromEntries(queued.map(([, data]) => [data.settings.categories[0], data.sendAt])),
      { 'account/checkup': Date.parse('2026-03-10T12:00:00.000Z') / 1000, 'engagement/feedback': Date.parse('2026-03-15T12:00:00.000Z') / 1000 },
      'five and ten UTC days out, never an hour early from a local-time step',
    );
  });
});
