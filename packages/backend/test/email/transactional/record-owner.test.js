/**
 * Whose a mail's record is: `emails/{id}`, the copy of one that was sent, and
 * `emails-queue/{id}`, one that waits for its day, name the account it goes to as `owner`. The
 * copy leaves out who else got the mail unseen, since its person may read it.
 *
 * The real mailer sends over a project of the case's own on the emulator, as production
 * does. SendGrid is a cloud, so its one HTTP call is answered here.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

const ADA = { auth: { uid: 'ada', email: 'ada@example.com' } };
const BOB = { auth: { uid: 'bob', email: 'bob@example.com' } };
const MESSAGE_ID = 'message-1';
const IN_A_MONTH = Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60);

// Each way to say whom a mail goes to, and whose its record is
const RECIPIENTS = [
  { what: 'an account by its id', to: 'ada', owner: 'ada' },
  { what: 'an account by its record', to: ADA, owner: 'ada' },
  { what: 'an address alone', to: 'somebody@example.com', owner: null },
  { what: 'two accounts', to: ['ada', 'bob'], owner: null },
];

/** One mail to `to`, sent now or at `sendAt`: how it ended, as it was built, the one record of it in `collection` and when its ctx began. */
async function mail(t, collection, settings) {
  const own = await ownFirestore({ docs: { 'users/ada': ADA, 'users/bob': BOB } });
  const omega = ownOmega({ admin: own.admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
  const { ctx } = ownContext(omega);
  t.mock.method(omega.require('@sendgrid/mail').client, 'request', async () => [{ statusCode: 202, headers: { 'x-message-id': MESSAGE_ID }, body: '' }, '']);

  const { status, options } = await ctx.email.send({ subject: 'Your order', template: 'order', ...settings });
  const records = [...await own.all()].filter(([docPath]) => docPath.startsWith(`${collection}/`));
  assert.strictEqual(records.length, 1, `one record in ${collection}`);

  return { status, options, record: records[0][1], began: ctx.meta.startTime };
}

describe('the record of a mail', () => {
  for (const { what, to, owner } of RECIPIENTS) {
    test(`one that is sent to ${what} belongs to ${owner ?? 'nobody'}, and says when it went`, async (t) => {
      const { status, record, began } = await mail(t, 'emails', { to });

      assert.strictEqual(status, 'sent');
      assert.deepStrictEqual([record.owner, record.metadata?.created], [owner, began]);
    });

    test(`one that waits for its day, to ${what}, belongs to ${owner ?? 'nobody'}, and says when it was asked for`, async (t) => {
      const { status, record, began } = await mail(t, 'emails-queue', { to, sendAt: IN_A_MONTH });

      assert.strictEqual(status, 'queued');
      assert.deepStrictEqual([record.owner, record.metadata?.created], [owner, began]);
    });
  }

  test('one that is sent holds everything of the mail but its blind copies', async (t) => {
    const { options: { bcc, ...seen }, record } = await mail(t, 'emails', { to: 'ada', cc: 'cem@example.com', bcc: 'hidden@example.com' });

    assert.deepStrictEqual(bcc, [{ email: 'hidden@example.com' }], 'the premise: it went there too');
    assert.deepStrictEqual(record.request, seen);
  });
});
