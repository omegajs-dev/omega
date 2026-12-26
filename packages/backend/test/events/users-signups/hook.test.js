/**
 * Test: the brand's own `hooks/auth/on-signup.js`: it runs once an account is finished,
 * after every other part of the job, with the finished record, and again only when it failed.
 *
 * The real functions over a project of the case's own on the emulators. The hook writes down
 * what it was given and how far the job was, and throws as often as a case says.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { signupLane, person, TICKS } = require('../../lib/_signup-lane.js');
const { meetAtReads } = require('../../lib/_firestore-faults.js');

const UID = 'ada';
const DOCS = { 'users/rita': { auth: { uid: 'rita', email: 'rita@example.com' }, affiliate: { code: 'RITA7', referrals: [] } } };
const REFERRED = { consent: TICKS, attribution: { affiliate: { code: 'RITA7' } } };

const HOOK = `export default async ({ ctx, omega, user, context }) => {
  const db = omega.firebase.admin.firestore();
  const job = await db.doc(\`users-signups/\${user.auth.uid}\`).get();
  const referrer = await db.doc('users/rita').get();
  omega.hookRuns.push({
    given: Boolean(ctx && context),
    uid: user.auth.uid,
    referral: user.attribution.affiliate.code,
    agreed: user.consent.legal.status,
    marks: Object.keys(job.data().done).length,
    referred: referrer.data().affiliate.referrals.length,
  });
  if (omega.hookRuns.length <= omega.hookThrows) throw new Error('the brand is not ready');
};
`;

/** A brand with a hook that throws its first `throws` times, and the accounts `people`. */
async function brandWithHook(t, { throws = 0, people } = {}) {
  const lane = await signupLane(t, { people, docs: DOCS, files: { 'hooks/auth/on-signup.js': HOOK } });
  Object.assign(lane.omega, { hookRuns: [], hookThrows: throws });

  return lane;
}

describe('the hook of a finished sign-up', () => {
  test('runs once for a person, after the other parts, with the finished record, whoever handed the job over twice', async (t) => {
    const lane = await brandWithHook(t);
    await lane.created(UID);
    await lane.browser(UID, REFERRED);
    meetAtReads(lane.admin, 2, [`users-signups/${UID}`]);

    await lane.work(UID, UID);

    const { done } = await lane.job(UID);
    assert.deepStrictEqual(lane.omega.hookRuns, [{
      given: true, uid: UID, referral: 'RITA7', agreed: 'granted', marks: Object.keys(done).length - 1, referred: 1,
    }]);
  });

  test('one that throws is run again by the frequent cron, and no other part is', async (t) => {
    const lane = await brandWithHook(t, { throws: 1 });
    await lane.browser(UID, REFERRED);
    await lane.work(UID);
    const failed = await lane.job(UID);
    const mails = await lane.mails(UID);

    await lane.cron();
    const swept = await lane.job(UID);
    await lane.work(UID);

    assert.deepStrictEqual([failed.status, swept.status, (await lane.job(UID)).status], ['failed', 'pending', 'completed']);
    assert.strictEqual(lane.omega.hookRuns.length, 2);
    assert.deepStrictEqual(await lane.mails(UID), mails);
    assert.strictEqual((await lane.read('users/rita')).affiliate.referrals.length, 1);
  });

  test('runs for a brand with no mail provider, whose mails are done with, and waits while one that is there refuses them', async (t) => {
    const lane = await brandWithHook(t, { people: [person(UID), person('ben')] });
    await lane.browser(UID, REFERRED);
    await lane.browser('ben', REFERRED);
    const { config, options: { env } } = lane.omega;
    const { marketing } = config;
    // Out of the testing mode, which keeps every mail back before a provider is asked, and with no AI to ask
    env.OMEGA_ENVIRONMENT = 'development';
    delete env.OPENAI_API_KEY;

    // No key, so `omega manage` made no unsubscribe groups either
    delete env.SENDGRID_API_KEY;
    config.marketing = { ...marketing, campaigns: { ...marketing.campaigns, providers: { sendgrid: {} } } };
    await lane.work(UID);
    const { status } = await lane.job(UID);

    env.SENDGRID_API_KEY = 'SG.key-of-the-case';
    config.marketing = marketing;
    // SendGrid is a cloud: its one HTTP call stands in
    t.mock.method(lane.omega.require('@sendgrid/mail').client, 'request', async () => { throw new Error('refused here'); });
    await lane.work('ben');

    assert.strictEqual(status, 'completed');
    assert.strictEqual((await lane.job('ben')).status, 'failed');
    assert.deepStrictEqual(lane.omega.hookRuns.map(({ uid }) => uid), [UID]);
  });

  test('does not run for an account that is a service', async (t) => {
    const lane = await brandWithHook(t);

    const { uid } = await lane.omega.createAccount({ kind: 'service', email: 'robot@example.com', password: 'a-long-password' });
    await lane.created(uid);

    assert.deepStrictEqual(lane.omega.hookRuns, []);
    assert.strictEqual(await lane.job(uid), undefined, 'and it has no job that would');
  });
});
