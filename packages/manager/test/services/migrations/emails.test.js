/**
 * The emails migration on real Firestore and Auth emulators: the copy of a sent mail and a
 * mail that still waits name the account they go to as `owner`, and a mail's time stands
 * under `metadata`. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('@omega.js/devkit/test');
const { stamp } = require('@omega.js/account/stamp');

const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, convergedUser, emailOf } = require('../../lib/migrations-fixtures.js');

const SENT = stamp('2026-01-20T00:00:00.000Z');
const NEXT_MONTH = stamp().timestampUNIX + (30 * 24 * 60 * 60);

/** A sent mail as the old mailer kept it, to each of `addresses`; the brand's own copy is in `cc`. */
const sentTo = (id, ...addresses) => ({
  id,
  request: { to: addresses.map((email) => ({ email })), cc: [{ email: 'hello@fixture-brand.test', name: 'Fixture Brand' }], bcc: [], subject: 'Your order' },
  body: { html: '', text: '' },
  created: SENT,
});

/** A mail that waits for its day, as the old mailer queued it. */
const waitingFor = (to) => ({ settings: { to, subject: 'Your checkup', template: 'card' }, sendAt: NEXT_MONTH });

describe('migrations-emails', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('emails'); });
  after(() => google?.stop());

  const people = Object.fromEntries(['uid-1', 'uid-2'].map((uid) => [`users/${uid}`, convergedUser(uid)]));

  /** A project of two people and `mails`, migrated twice: what is left of the mails, and how many writes each run made. */
  async function migrate(mails) {
    const project = await projectWith(google, { ...people, ...mails }, ['uid-1', 'uid-2']);
    const writes = [];

    for (let run = 0; run < 2; run++) {
      const before = project.writes().length;
      const result = await runService(brandConfig(), { project, options: { migration: 'emails', execute: true } });
      assert.strictEqual(result.status, 'success');
      writes.push(project.writes().length - before);
    }

    return { left: await Promise.all(Object.keys(mails).map((docPath) => project.read(docPath))), writes };
  }

  test('emails: a sent mail gets the account of its one address, and null for an address nobody has and for two people; its time moves under metadata, and a second run writes nothing', async () => {
    const { left, writes } = await migrate({
      'emails/to-an-account': sentTo('to-an-account', emailOf('uid-1')),
      'emails/to-a-stranger': sentTo('to-a-stranger', 'nobody@example.com'),
      'emails/to-two': sentTo('to-two', emailOf('uid-1'), emailOf('uid-2')),
    });

    assert.deepStrictEqual(left.map(({ owner }) => owner), ['uid-1', null, null]);
    assert.deepStrictEqual(left.map(({ metadata }) => metadata.created), [SENT, SENT, SENT]);
    assert.deepStrictEqual(left.filter((mail) => 'created' in mail), []);
    assert.deepStrictEqual(writes, [3, 0]);
  });

  test('emails: a sent mail loses its blind copies in the write that names its person, one whose person is named already too, and a second run writes nothing', async () => {
    const bcc = [{ email: 'books@fixture-brand.test' }];
    const { request, created, ...mail } = sentTo('a-mail', emailOf('uid-1'));
    const { bcc: none, ...kept } = request;
    const waiting = waitingFor('uid-1');

    const { left, writes } = await migrate({
      'emails/unnamed': { ...mail, request: { ...request, bcc }, created },
      'emails/named': { ...mail, request: { ...request, bcc }, owner: 'uid-1', metadata: { created } },
      // One that waits is still to be sent to them
      'emails-queue/waiting': { ...waiting, settings: { ...waiting.settings, bcc } },
    });

    assert.deepStrictEqual(left.map((after) => after.request), [kept, kept, undefined]);
    assert.deepStrictEqual(left.map(({ owner }) => owner), ['uid-1', 'uid-1', 'uid-1']);
    assert.deepStrictEqual(left[2].settings.bcc, bcc);
    assert.deepStrictEqual(writes, [3, 0]);
  });

  test('emails: a waiting mail gets the uid it names, and the account of its one address', async () => {
    const { left, writes } = await migrate({
      'emails-queue/by-uid': waitingFor('uid-1'),
      'emails-queue/by-address': waitingFor(emailOf('uid-2')),
      'emails-queue/to-a-stranger': waitingFor('nobody@example.com'),
    });

    assert.deepStrictEqual(left.map(({ owner }) => owner), ['uid-1', 'uid-2', null]);
    assert.deepStrictEqual(writes, [3, 0]);
  });
});
