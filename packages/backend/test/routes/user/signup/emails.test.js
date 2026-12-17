/**
 * Test: signup actually sends its four onboarding emails. A testing send is
 * RECORDED by `Transactional.send()` instead of delivered, so the route runs its
 * real sends and this suite reads them back, split by the mailer's
 * `SEND_AT_LIMIT` (71 hours): the welcome and the 24-hour discount nudge are
 * built, rendered and CAPTURED (each signed off as the brand's team), and the
 * 5-day checkup and the 10-day feedback request land in `emails-queue` for the
 * frequent cron.
 *
 * Emulator-backed: the route is real, the user doc it emails is real, and the queue
 * is real Firestore.
 */
const capture = require('../../../../dist/test/utils/email-capture.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../../dist/omega/routes/user/signup/post.js'));
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, emulator, assertSuccess, steps, applyEnv, mkTmp } = require('@omega.js/backend/test');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const { recordingResponse } = require('../../../lib/_route-harness.js');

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

describe('Signup sends the welcome email and schedules the follow-ups', () => {
  const step = steps();

  test('signup-captures-the-welcome-and-the-nudge-and-queues-the-follow-ups', step(async () => {
    const { http, accounts, admin, omega } = await emulator();
    const account = accounts[ACCOUNT];

    // Clear first, so everything read back below is this signup's own.
    capture.clearCaptured(omega);

    const response = await http.as(ACCOUNT).post('omega/user/signup', {});

    assertSuccess(response, 'Signup should succeed');

    // --- The two that go out now ---
    // Addressed to THIS persona: the store is one file per project, and a
    // fire-and-forget send another suite left in flight would otherwise land in
    // the middle of this count.
    const captured = capture.readCaptured(omega).filter((record) => record.to.includes(account.email));

    assert.strictEqual(captured.length, 2, `Signup owes two immediate emails, got ${captured.length}: ${captured.map((r) => r.subject).join(' | ')}`);

    for (const record of captured) {
      assert.deepStrictEqual(record.to, [account.email], 'Every onboarding email goes to the new account, and to nobody else');
      assert.strictEqual(record.template, 'card', 'Both ride the card template');
    }

    const brandName = omega.config.brand.name;
    const welcome = captured.find((record) => record.subject === `Welcome to ${brandName}!`);

    assert.ok(welcome, `The welcome email is sent, got: ${captured.map((r) => r.subject).join(' | ')}`);
    assert.strictEqual(welcome.sendAt, null, 'The welcome email goes out immediately');
    assert.match(welcome.summary, new RegExp(`Welcome to ${brandName}`), `Its body is the rendered welcome, got: ${welcome.summary}`);

    const nudge = captured.find((record) => record !== welcome);

    assert.match(nudge.subject, /something for you/, `The discount nudge is scheduled, got: ${nudge.subject}`);
    assert.ok(nudge.sendAt > 0, 'The nudge carries a send time rather than going out now');
    assert.ok((nudge.sendAt - Math.floor(Date.now() / 1000)) >= (23 * 3600), 'The nudge is due about 24 hours out');
    assert.ok((nudge.sendAt - Math.floor(Date.now() / 1000)) <= (25 * 3600), 'The nudge is due about 24 hours out');

    // --- The two the mailer queues, being past its scheduling limit ---
    const queued = await queuedFor(admin, account.uid);

    assert.strictEqual(queued.length, 2, `Two follow-ups are queued, got ${queued.length}`);

    const checkup = queued.find((data) => data.settings.categories?.includes('account/checkup'));
    const feedback = queued.find((data) => data.settings.categories?.includes('engagement/feedback'));

    assert.ok(checkup, `The checkup is queued, got: ${queued.map((d) => (d.settings.categories || []).join('+')).join(' | ')}`);
    assert.ok(feedback, 'The feedback request is queued');
    assert.strictEqual(feedback.settings.template, 'feedback', 'The feedback request rides its own template');
    assert.ok(checkup.sendAt > Math.floor(Date.now() / 1000), 'Both carry the second they are due');
    assert.ok(feedback.sendAt > checkup.sendAt, 'And the feedback request comes after the checkup');

    capture.clearCaptured(omega);
  }));
});

describe('Signup schedules the follow-ups in UTC', () => {
  test('the checkup and the feedback request are due whole UTC days out in any zone', async (t) => {
    const uid = '_test-signup-utc';
    const email = 'signup-utc@test.dev';
    const own = await ownFirestore({ docs: { [`users/${uid}`]: { auth: { uid, email } } }, authUids: [uid] });
    const omega = ownOmega({ admin: own.admin, cwd: path.join(mkTmp('omega-signup-'), 'dist'), env: { TEST_EXTENDED_MODE: undefined } });
    const res = recordingResponse();
    const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });
    // The zone belongs to the whole process, so the case sets it and puts it back;
    // Los Angeles moves its clocks on Mar 8, inside both waits
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.000Z') });

    await post({ ctx, omega, user: { authenticated: true, auth: { uid, email }, roles: {} }, data: { uid } });
    const queued = [...(await own.all())].filter(([docPath]) => docPath.startsWith('emails-queue/'));

    assert.strictEqual(res.sent.code, 200, `the signup went through; it answered ${JSON.stringify(res.sent.body)}`);
    assert.deepStrictEqual(
      Object.fromEntries(queued.map(([, data]) => [data.settings.categories[0], data.sendAt])),
      { 'account/checkup': Date.parse('2026-03-10T12:00:00.000Z') / 1000, 'engagement/feedback': Date.parse('2026-03-15T12:00:00.000Z') / 1000 },
      'five and ten UTC days out, never an hour early from a local-time step',
    );
  });
});
