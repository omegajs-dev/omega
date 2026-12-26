/**
 * Test: what each part of a sign-up's job does: the name it guesses, the referral, the
 * mailing lists and the mails.
 *
 * The real function over a project of the case's own on the emulators. The stand-ins are the
 * AI model's server (_model-server.js) and the mailing list's, both clouds. How often a part
 * runs is job.test.js's.
 */
const dns = require('node:dns');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { modelServer } = require('../../lib/_model-server.js');
const { signupLane, person, assertMailedOnce, TICKS } = require('../../lib/_signup-lane.js');
const { aroundReads, meetAtReads } = require('../../lib/_firestore-faults.js');
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const sendgrid = require('../../../dist/omega/libraries/email/providers/sendgrid.js');

const REFERRER = 'users/rita';
const DOCS = { [REFERRER]: { auth: { uid: 'rita', email: 'rita@example.com' }, affiliate: { code: 'RITA7', referrals: [{ uid: 'earlier', timestamp: '2026-01-01T00:00:00.000Z' }] } } };
const REFERRED = { consent: TICKS, attribution: { affiliate: { code: 'RITA7' } } };

/** Run the job again with some of its marks gone, as a run that never got to them leaves it. */
async function again(lane, uid, done) {
  await lane.admin.firestore().doc(`users-signups/${uid}`).update({ status: 'pending', done });
  await lane.work(uid);
}

/** A list without its item `name`. */
const without = (done, name) => Object.fromEntries(Object.entries(done).filter(([key]) => key !== name));

describe('the name', () => {
  test('is guessed from the address for a person who has none, and never put over the one Google gave', async (t) => {
    const lane = await signupLane(t, { people: [person('grace.hopper'), person('ada', { displayName: 'Ada Lovelace' })] });
    await lane.browser('grace.hopper');
    await lane.browser('ada');
    modelServer(t, [
      JSON.stringify({ firstName: 'grace', lastName: 'hopper', company: 'navy', confidence: 0.9 }),
      JSON.stringify({ firstName: 'wrong', lastName: 'person', company: 'wrong', confidence: 0.9 }),
    ]);

    await lane.work('grace.hopper');
    await lane.work('ada');

    const nameOf = async (uid) => {
      const { first, last } = (await lane.record(uid)).personal.name;
      return [first, last];
    };
    assert.deepStrictEqual(await nameOf('grace.hopper'), ['Grace', 'Hopper']);
    assert.deepStrictEqual(await nameOf('ada'), ['Ada', 'Lovelace']);
  });
});

describe('the referral', () => {
  test('two sign-ups of one referrer at the same moment are both on the list', async (t) => {
    const lane = await signupLane(t, { people: [person('ada'), person('ben')], docs: DOCS });
    await lane.browser('ada', REFERRED);
    await lane.browser('ben', REFERRED);
    meetAtReads(lane.admin, 2, [REFERRER]);

    await lane.work('ada', 'ben');

    const { referrals } = (await lane.read(REFERRER)).affiliate;
    assert.deepStrictEqual(referrals.map(({ uid }) => uid).sort(), ['ada', 'ben', 'earlier']);
  });

  test('the part a second time adds nobody twice', async (t) => {
    const lane = await signupLane(t, { docs: DOCS });
    await lane.browser('ada', REFERRED);
    await lane.work('ada');

    await again(lane, 'ada', without((await lane.job('ada')).done, 'referral'));

    const { referrals } = (await lane.read(REFERRER)).affiliate;
    assert.deepStrictEqual(referrals.map(({ uid }) => uid), ['earlier', 'ada']);
    assert.strictEqual((await lane.job('ada')).status, 'completed');
  });
});

describe('the mailing lists', () => {
  const BOTH_BOXES = { ...TICKS, marketing: { ...TICKS.marketing, granted: true } };

  /**
   * Give the lane's brand a mailing list, out of the testing mode, which keeps every contact back.
   * SendGrid and the mail server of an address are clouds, so each has its one call answered here.
   * Every other part has its mark by then, since a mail would ask SendGrid too.
   * @param {object} [answer] - What SendGrid says to each contact
   * @returns {string[]} The addresses on the list, filled as each joins
   */
  function mailingList(t, lane, answer = { success: true }) {
    const joined = [];
    const { env } = lane.omega.options;
    ['NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY'].forEach((key) => delete env[key]);
    Object.assign(env, { OMEGA_ENVIRONMENT: 'development', SENDGRID_API_KEY: 'SG.key-of-the-case' });
    t.mock.method(dns.promises, 'resolveMx', async () => [{ exchange: 'mx.example.com', priority: 10 }]);
    t.mock.method(sendgrid, 'buildFields', async () => ({}));
    t.mock.method(sendgrid, 'addContact', async ({ email }) => {
      if (answer.success) joined.push(email);
      return answer;
    });

    return joined;
  }

  /** Run a finished job again with this part alone left to do. */
  const listsAlone = async (lane, uid) => again(lane, uid, without((await lane.job(uid)).done, 'marketing'));

  test('get a person who ticked the box, and nobody who did not', async (t) => {
    const lane = await signupLane(t, { people: [person('ada'), person('ben')] });
    await lane.browser('ada', { consent: BOTH_BOXES });
    await lane.browser('ben', { consent: TICKS });
    await lane.work('ada', 'ben');
    const joined = mailingList(t, lane);

    await listsAlone(lane, 'ada');
    await listsAlone(lane, 'ben');

    assert.deepStrictEqual(joined, ['ada@example.com']);
    const { status, done } = await lane.job('ben');
    assert.ok(status === 'completed' && done.marketing, 'whose part is done all the same');
  });

  test('get a person who ticks the box on the terms page of an account finished before, and nothing else of a sign-up is done', async (t) => {
    const lane = await signupLane(t, { people: [person('ada'), person('ben')] });
    // Which marks a whole job has, off a sign-up that ran to its end
    await lane.browser('ben');
    await lane.work('ben');
    const { done } = await lane.job('ben');
    await lane.created('ada');
    await lane.admin.firestore().doc('users/ada').update({ 'flags.signupProcessed': true });

    await lane.browser('ada', { consent: { ...BOTH_BOXES, source: 'agree' } });
    const job = await lane.job('ada');
    assert.ok(job, 'the box leaves a job');
    assert.deepStrictEqual(Object.keys(job.done).sort(), Object.keys(without(done, 'marketing')).sort());

    const joined = mailingList(t, lane);
    await lane.work('ada');

    assert.deepStrictEqual(joined, ['ada@example.com']);
    assert.strictEqual((await lane.job('ada')).status, 'completed');
  });

  test('whose provider does not take the person leave the part to do, and the job says which and why, without the address', async (t) => {
    const lane = await signupLane(t);
    await lane.browser('ada', { consent: BOTH_BOXES });
    await lane.work('ada');
    mailingList(t, lane, { success: false, error: 'ada@example.com is on no list' });

    await listsAlone(lane, 'ada');

    const { status, error, done } = await lane.job('ada');
    assert.deepStrictEqual({ status, error, done: done.marketing }, {
      status: 'failed',
      error: 'marketing: The campaigns provider did not take the contact: *** is on no list',
      done: undefined,
    });
  });

  test('a person whose record could not be read on the way there joins at once or by the next run, and is not called done before', async (t) => {
    const lane = await signupLane(t);
    await lane.browser('ada', { consent: BOTH_BOXES });
    await lane.work('ada');
    const joined = mailingList(t, lane);
    // The library's own read alone fails, and once: the job has read the record by then
    const { sync } = Marketing.prototype;
    let losing = false;
    let lost = false;
    t.mock.method(Marketing.prototype, 'sync', async function (contact) {
      losing = !lost;
      try {
        return await sync.call(this, contact);
      } finally {
        losing = false;
      }
    });
    aroundReads(lane.admin, {
      after: async (docPath) => {
        if (!losing || docPath !== 'users/ada') return;
        lost = true;
        throw Object.assign(new Error('14 UNAVAILABLE: read failed'), { code: 14 });
      },
    });

    await listsAlone(lane, 'ada');
    const { status, done } = await lane.job('ada');
    const atFirst = [...joined];
    await again(lane, 'ada', done);

    assert.strictEqual(status === 'completed', atFirst.length === 1, `${status}, with ${atFirst.length} on the list`);
    assert.deepStrictEqual(joined, ['ada@example.com']);
  });
});

describe('the conversion', () => {
  // That no platform is asked is analytics/signup-conversion.test.js's
  test('is done for an account whose request said nothing about tracking', async (t) => {
    const lane = await signupLane(t);
    await lane.browser('ada', { consent: TICKS });

    await lane.work('ada');

    const { status, done } = await lane.job('ada');
    assert.ok(status === 'completed' && done.conversion, JSON.stringify({ status, done }));
  });
});

describe('a mail', () => {
  test('whose send failed is sent by the next run', async (t) => {
    const lane = await signupLane(t);
    await lane.browser('ada');
    // A file where the testing run's mails are kept, so handing one over fails
    const mailbox = path.join(lane.omega.cwd, '..', '.temp');
    jetpack.write(mailbox, 'in the way');

    await lane.work('ada');
    const { status, done } = await lane.job('ada');
    jetpack.remove(mailbox);
    const sent = await lane.mails('ada');
    await again(lane, 'ada', done);

    assert.strictEqual(status, 'failed');
    assert.strictEqual(sent.includes(lane.welcome), false);
    assertMailedOnce(await lane.mails('ada'), lane);
    assert.strictEqual((await lane.job('ada')).status, 'completed');
  });

  test('marked by a run that died before it was sent is not sent again', async (t) => {
    const lane = await signupLane(t, { people: [person('ada'), person('ben')] });
    // Which marks the mails have, off a job that ran to its end
    await lane.browser('ada');
    await lane.work('ada');
    const mailMarks = Object.fromEntries(Object.entries((await lane.job('ada')).done)
      .filter(([part]) => !['name', 'referral', 'marketing', 'conversion', 'hook'].includes(part)));
    assert.ok(Object.keys(mailMarks).length > 0, 'the mails have marks of their own');
    await lane.browser('ben');

    await again(lane, 'ben', mailMarks);

    assert.deepStrictEqual(await lane.mails('ben'), [], 'it costs that one mail');
    assert.strictEqual((await lane.job('ben')).status, 'completed');
  });
});
