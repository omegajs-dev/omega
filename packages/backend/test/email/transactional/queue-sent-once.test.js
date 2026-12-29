/**
 * A queued email is sent once: one whose removal fails after its send is never
 * sent again, and is dropped with an error naming it once its claim is stale. One
 * whose send fails is retried, as before.
 *
 * The real queue cron on a real instance over a project of the case's own on the
 * emulator, each email built and rendered up to the capture a testing run has.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { PROCESSING_LEASE_SECONDS } = require('../../../dist/omega/events/cron/helpers/marketing-campaigns.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer } = require('../../lib/_own-omega.js');
const { failWrites } = require('../../lib/_firestore-faults.js');

const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/email-queue.js'));

const EMAIL_ID = '_test-queue-sent-once';
const QUEUE_PATH = `emails-queue/${EMAIL_ID}`;
const SETTINGS = { to: 'queued@test.dev', subject: 'Your checkup', template: 'card', data: { content: { title: 'Hi', message: 'Hello' } } };

const nowUNIX = () => Math.round(Date.now() / 1000);

/**
 * One due queued email of the case's own and the real cron over it.
 * @param {object} [options]
 * @param {function(string, object): boolean} [options.fails] - The write that fails while `fault.on`
 * @returns {Promise<object>} `run()`, one run answering the email as it was left; `sent`, every send
 *   the mailer was handed; `calls`, every line the cron wrote; `fault`, `own` and `ctx`
 */
async function queued({ fails } = {}) {
  const own = await ownFirestore({ docs: { [QUEUE_PATH]: { settings: SETTINGS, sendAt: nowUNIX() - 60 } } });
  const fault = { on: Boolean(fails) };
  const { omega, ctx, calls, sent, statuses } = ownMailer({ admin: own.admin });

  if (fails) failWrites(own.admin, (docPath, data) => fault.on && fails(docPath, data));

  return {
    run: async () => {
      await cron({ omega, ctx, context: {} });
      assert.ok((await statuses()).every((status) => status === 'captured'), 'every send is built and rendered whole');

      return own.read(QUEUE_PATH);
    },
    sent,
    calls,
    fault,
    own,
    ctx,
  };
}

const said = (calls) => `the cron logged: ${calls.map(({ line }) => line).join(' | ').slice(0, 3000)}`;

describe('A queued email is sent once', () => {
  test('one whose removal fails after its send is not sent again, and is dropped once its claim is stale', async () => {
    // Any write to the email but its claim: the removal after the send
    const { run, sent, calls, own, fault } = await queued({ fails: (docPath, data) => docPath === QUEUE_PATH && !Object.hasOwn(data || {}, 'sendStartedAt') });

    const first = await run();
    assert.strictEqual(sent.length, 1, `the first run sends it; ${said(calls)}`);
    assert.ok(first, 'its removal failed, so it is still queued');

    const second = await run();
    assert.strictEqual(sent.length, 1, `a run while its claim is fresh does not send it again; ${said(calls)}`);
    assert.ok(second, 'and leaves it queued');

    fault.on = false;
    await own.admin.firestore().doc(QUEUE_PATH).set({ sendStartedAt: nowUNIX() - PROCESSING_LEASE_SECONDS - 60 }, { merge: true });
    const dropped = await run();

    assert.strictEqual(sent.length, 1, `a run past the claim does not send it again; ${said(calls)}`);
    assert.strictEqual(dropped, undefined, 'it is dropped from the queue');
    assert.ok(calls.some(({ level, line }) => level === 'error' && line.includes(EMAIL_ID)), `the drop is an error naming the email; ${said(calls)}`);
  });

  test('one whose claim fails to write is logged as an error naming it, and is not sent', async () => {
    const { run, sent, calls } = await queued({ fails: (docPath, data) => docPath === QUEUE_PATH && Object.hasOwn(data || {}, 'sendStartedAt') });

    const left = await run();

    assert.strictEqual(sent.length, 0, `an unclaimed email is not sent; ${said(calls)}`);
    assert.ok(left, 'and stays queued');
    assert.ok(calls.some(({ level, line }) => level === 'error' && line.includes(EMAIL_ID) && line.includes('failed')), `the failed write is an error naming the email; ${said(calls)}`);
  });

  test('one whose send fails with a 500 is retried', async () => {
    const { run, sent, calls, own, ctx } = await queued();
    const send = ctx.email.send.bind(ctx.email);
    const attempts = [];

    // SendGrid is a cloud: its 500 answer is given here, as the mailer throws it, once
    ctx.email.send = (settings) => {
      attempts.push(settings);
      return attempts.length === 1
        ? Promise.reject(errorWithCode('Failed to send email: {"code":500}', 500))
        : send(settings);
    };

    const first = await run();
    assert.strictEqual(attempts.length, 1, `the first run tries it; ${said(calls)}`);
    assert.ok(first, 'a failed send leaves it queued');

    // Due again, whenever the retry was set for
    await own.admin.firestore().doc(QUEUE_PATH).set({ sendAt: nowUNIX() - 60 }, { merge: true });
    const second = await run();

    assert.strictEqual(attempts.length, 2, `the next run tries it again; ${said(calls)}`);
    assert.strictEqual(sent.length, 1, 'and that send goes out');
    assert.strictEqual(second, undefined, 'a sent email leaves the queue');
  });
});
