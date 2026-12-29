/**
 * Test: the job of a sign-up's slow work, `users-signups/{uid}`: it is run once, does each
 * of its parts once, and after a failure does only what is still to do.
 *
 * The real function over a project of the case's own on the emulators, handed the event of
 * the job's document as often as a case says. What each part does is parts.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { signupLane, assertMailedOnce, TICKS } = require('../../lib/_signup-lane.js');
const { failWrites, meetAtReads } = require('../../lib/_firestore-faults.js');

const UID = 'ada';
const JOB = `users-signups/${UID}`;
const REFERRER = 'users/rita';
const DOCS = { [REFERRER]: { auth: { uid: 'rita', email: 'rita@example.com' }, affiliate: { code: 'RITA7', referrals: [] } } };

// Both boxes ticked, and a referral: each part has something to do.
const SIGNUP = {
  consent: { ...TICKS, marketing: { ...TICKS.marketing, granted: true } },
  attribution: { affiliate: { code: 'RITA7' } },
};

const HOOK = `export default async ({ omega }) => {
  omega.hookRuns = (omega.hookRuns || 0) + 1;
};
`;

// Every part but the mails, each of which has a mark of its own.
const PARTS = ['conversion', 'hook', 'marketing', 'name', 'referral'];

/** A signed-up person whose job is still to run, of a brand with a hook. */
async function signedUp(t) {
  const lane = await signupLane(t, { docs: DOCS, files: { 'hooks/auth/on-signup.js': HOOK } });
  await lane.created(UID);
  await lane.browser(UID, SIGNUP);

  return lane;
}

/** The uids on the referrer's list. */
const referred = async (lane) => (await lane.read(REFERRER)).affiliate.referrals.map(({ uid }) => uid);

/** The job's marks but the mails', sorted. */
const marks = (job) => Object.keys(job.done).filter((part) => PARTS.includes(part)).sort();

describe('the job of a sign-up', () => {
  test('waits as pending, and holds no address and no name', async (t) => {
    const lane = await signedUp(t);

    const job = await lane.job(UID);

    assert.deepStrictEqual([job.id, job.owner, job.status, job.retryCount], [UID, UID, 'pending', 0]);
    assert.deepStrictEqual(job.done, {});
    assert.strictEqual(JSON.stringify(job).includes('@'), false);
  });

  test('runs every part once and marks each, then is completed', async (t) => {
    const lane = await signedUp(t);

    await lane.work(UID);
    const job = await lane.job(UID);
    // Google tells the function of its own last write too
    await lane.work(UID);

    assert.strictEqual(job.status, 'completed');
    assert.deepStrictEqual(marks(job), PARTS);
    assertMailedOnce(await lane.mails(UID), lane);
    assert.deepStrictEqual(await referred(lane), [UID]);
    assert.strictEqual(lane.omega.hookRuns, 1);
    assert.deepStrictEqual(await lane.job(UID), job);
  });

  test('a part that fails stops no other, and the next run does that part alone', async (t) => {
    const lane = await signedUp(t);
    let down = true;
    failWrites(lane.admin, (docPath) => down && docPath === REFERRER);

    await lane.work(UID);
    const failed = await lane.job(UID);
    const mailsBefore = await lane.mails(UID);

    assert.strictEqual(failed.status, 'failed');
    assert.ok(failed.error, 'and it says why');
    // The hook runs last, once every other part has its mark
    assert.deepStrictEqual(marks(failed), PARTS.filter((part) => !['referral', 'hook'].includes(part)));
    assertMailedOnce(mailsBefore, lane);

    down = false;
    await lane.admin.firestore().doc(JOB).update({ status: 'pending' });
    await lane.work(UID);

    const done = await lane.job(UID);
    assert.strictEqual(done.status, 'completed');
    assert.deepStrictEqual(marks(done), PARTS);
    assert.deepStrictEqual(await referred(lane), [UID]);
    assert.deepStrictEqual(await lane.mails(UID), mailsBefore, 'no mail a second time');
  });

  test('two events at the same moment: one of them runs it', async (t) => {
    const lane = await signedUp(t);
    meetAtReads(lane.admin, 2, [JOB]);

    await lane.work(UID, UID);

    assert.strictEqual((await lane.job(UID)).status, 'completed');
    assertMailedOnce(await lane.mails(UID), lane);
    assert.strictEqual(lane.omega.hookRuns, 1);
  });
});

describe('an account deleted before its job ran', () => {
  test('its job, run before Google tells of the deletion, sends no mail', async (t) => {
    const lane = await signedUp(t);
    await lane.admin.auth().deleteUser(UID);

    await lane.work(UID);

    assert.deepStrictEqual(await lane.mails(UID), []);
    assert.strictEqual(lane.omega.hookRuns, undefined);
  });

  test('its job, run after its record and its job are gone, sends no mail and brings neither back', async (t) => {
    const lane = await signedUp(t);
    const job = await lane.job(UID);
    await lane.deleted(UID);
    await lane.erase(UID);
    assert.deepStrictEqual([await lane.job(UID), await lane.record(UID)], [undefined, undefined], 'the premise');

    await lane.deliver(UID, job);

    assert.deepStrictEqual(await lane.mails(UID), []);
    assert.deepStrictEqual([await lane.job(UID), await lane.record(UID)], [undefined, undefined]);
  });
});
