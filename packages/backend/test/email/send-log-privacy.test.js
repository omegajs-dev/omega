/**
 * Email.send() log-privacy test: a log line names a user by id, never by address and never
 * with the document, and counts the addresses that are no user's.
 *
 * A caller may hand `to` a whole user document (the order and welcome senders do),
 * and that document carries api.privateKey, consent, IP and attribution. Cloud
 * Logging keeps a line for the whole retention window, so the `Email.send():` line
 * never JSON.stringifies what it was handed. The whole send runs on a real instance,
 * its users in a project of the case's own on the emulator, up to the capture that
 * stands in for SendGrid; the assertions read every line it wrote. What a mailing service
 * says of a mail or a campaign can quote an address, so its words are held to the same.
 */

const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { providerModule } = require('../../dist/omega/libraries/email/providers/index.js');
const { BRAND, fakeProviderApi, PROVIDER_KEYS, withProviderApi, campaignCtx, campaign, attempt } = require('../lib/_campaign-harness.js');
const { ownOmega, ownContext, ownMailer } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { recordLines, assertNoneHolds } = require('../lib/_request-lines.js');

// The leak fixture: a user document shaped the way a sender hands it to Email.send().
const LEAKED_KEY = 'sk_test_fake_leak';
const USER_DOC = {
  auth: { uid: 'user-632', email: 'recipient@test.dev' },
  personal: { name: { first: 'Quentin' } },
  api: { clientId: 'client-632', privateKey: LEAKED_KEY },
  consent: { marketing: { status: 'granted', ip: '203.0.113.7' } },
  attribution: { source: 'newsletter' },
};

// Each way a caller names whom a mail goes to, and how its line names them
const RECIPIENTS = [
  { what: 'a user\'s record', to: USER_DOC, named: 'uid:user-632' },
  { what: 'a user id', to: 'user-632', named: 'uid:user-632' },
  { what: 'a plain address', to: 'somebody.else@test.dev', named: '1 address' },
];

const OTHER_DOC = { auth: { uid: 'user-633', email: 'second@test.dev' } };

/** One send of an admin's, and every line it wrote: `logs` as a normal run prints them, `calls` the debug ones too. */
async function captureSend(to) {
  const { admin } = await ownFirestore({ docs: { [`users/${USER_DOC.auth.uid}`]: USER_DOC, [`users/${OTHER_DOC.auth.uid}`]: OTHER_DOC } });
  const { ctx, logs, calls } = ownMailer({ admin, user: { auth: { uid: 'admin-1' }, roles: { admin: true } } });

  const { status } = await ctx.email.send({ to, subject: 'Your order', template: 'order' });

  assert.strictEqual(status, 'captured', 'the send ran whole, so every line of it is among these');

  return { logs, calls };
}

describe('Email.send() log privacy (a user named by id, an address counted, a document never serialized)', () => {
  for (const { what, to, named } of RECIPIENTS) {
    // A subject may open with the name of whom the mail is for
    test(`a mail to ${what}: its line reads ${named}, and no line holds an address, a name or the subject`, async () => {
      const { logs } = await captureSend(to);
      const line = logs.find((entry) => entry.includes('Email.send():'));

      assert.ok(line, `no Email.send() line was logged: ${JSON.stringify(logs)}`);
      assert.ok(line.includes(`to=${named},`), `line does not name the recipient: ${line}`);
      assert.ok(line.includes('template=order'), `line lost the template: ${line}`);
      assertNoneHolds(logs, ['recipient@test.dev', 'somebody.else@test.dev', 'quentin', 'Your order']);
    });
  }

  for (const { what, to } of RECIPIENTS.filter(({ named }) => named.startsWith('uid:'))) {
    test(`a mail an admin sends to ${what}: every line of the send names that account`, async () => {
      const { calls } = await captureSend(to);

      assert.deepStrictEqual(calls.filter(({ uid }) => uid !== USER_DOC.auth.uid).map(({ line }) => line), []);
    });
  }

  test('a mail an admin sends to two accounts: the first line says both, and the lines name the admin', async () => {
    const { calls } = await captureSend(['user-632', 'user-633']);

    assert.match(calls[0].line, /to=uid:user-632, uid:user-633,/);
    assert.deepStrictEqual(calls.filter(({ uid }) => uid !== 'admin-1').map(({ line }) => line), []);
  });

  test('a mail to a plain address: the debug lines hold the address and the subject', async () => {
    const { calls } = await captureSend('somebody.else@test.dev');
    const debug = calls.filter(({ level }) => level === 'debug').map(({ line }) => line).join('\n');

    assert.ok(debug.includes('somebody.else@test.dev'), `the address is there: ${debug}`);
    assert.ok(debug.includes('Your order'), `and the subject: ${debug}`);
  });

  test('no line of the whole send carries the private key', async () => {
    const { logs } = await captureSend(USER_DOC);

    assertNoneHolds(logs, [LEAKED_KEY, 'privateKey']);
  });

  // Production alone delivers. SendGrid is a cloud, so its one HTTP call is answered here
  test('a mail SendGrid refuses: its words are in the log and in the error, the address they quote in neither', async (t) => {
    const { admin } = await ownFirestore();
    const omega = ownOmega({ admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
    const { ctx, logs } = ownContext(omega);
    t.mock.method(omega.require('@sendgrid/mail').client, 'request', async () => {
      throw Object.assign(new Error('Bad Request'), { response: { body: { errors: [{ message: `The address ${USER_DOC.auth.email} does not exist.`, field: 'personalizations.0.to.0.email' }] } } });
    });

    await assert.rejects(ctx.email.send({ to: USER_DOC, subject: 'Your order', template: 'order' }), {
      message: 'Failed to send email: [{"message":"The address *** does not exist.","field":"personalizations.0.to.0.email"}]',
      code: 500,
    });

    assert.ok(logs.some((line) => line.includes('The address *** does not exist.')), logs.join('\n'));
    assertNoneHolds(logs, [USER_DOC.auth.email]);
  });
});

describe('A campaign: what a mailing service says is in the log, an address it quotes is not', () => {
  const QUOTED = 'sales@test.dev';
  const REFUSAL = { errors: [{ message: `The address ${QUOTED} is not verified.` }] };
  const refused = () => Response.json(REFUSAL, { status: 400 });

  // Each call a campaign makes of a service, by the function that makes it
  const CALLS = {
    sendgrid: {
      resolveSenderIds: [],
      resolveSegmentIds: [],
      createSingleSend: [{ name: 'Sale' }],
      scheduleSingleSend: ['ss_1', 'now'],
      cancelSingleSend: ['ss_1'],
      getSingleSend: ['ss_1'],
      listSingleSends: [],
    },
    beehiiv: {
      resolveSegmentIds: [],
      createPost: [{ title: 'Sale' }],
    },
  };

  /** Run `fn` with both services answered by `answer`: every line the process wrote meanwhile. */
  async function linesOf(t, answer, fn) {
    t.after(applyEnv(PROVIDER_KEYS));
    // A service's file reads its publication off the process's one instance
    campaignCtx();
    const written = recordLines(t);

    await withProviderApi({ fetch: async (address, init) => answer(new URL(address).pathname, init) }, fn);

    return written().lines;
  }

  /** That `lines` holds one with each of `marks`, `***` where the address stood. */
  function assertHiddenIn(lines, marks) {
    assert.deepStrictEqual(marks.filter((mark) => !lines.some((line) => line.includes(mark) && line.includes('***'))), [], lines.join('\n'));
  }

  for (const [service, calls] of Object.entries(CALLS)) {
    test(`${service} refuses each call: each refusal has its line, and none holds the address`, async (t) => {
      const lines = await linesOf(t, refused, async () => {
        for (const [call, args] of Object.entries(calls)) {
          // The listing of segments hands its refusal on
          await providerModule(service)[call](...args).catch(() => {});
        }
      });

      assertNoneHolds(lines, [QUOTED]);
      assertHiddenIn(lines, Object.keys(calls).map((call) => `${call} error:`));
    });
  }

  test('sendgrid names an address in what it answers: each answer has its line, and none holds the address', async (t) => {
    const answers = {
      'GET /v3/verified_senders': { results: [{ id: 9, from_email: QUOTED }] },
      'GET /v3/marketing/segments/2.0/sg_1': { query_dsl: `SELECT contact_id FROM contact_data WHERE primary_email = '${QUOTED}'` },
      'POST /v3/marketing/segments/2.0': { id: 'sg_temp' },
      'PUT /v3/marketing/singlesends/ss_1/schedule': REFUSAL,
    };
    const answer = (path, { method }) => (answers[`${method} ${path}`] ? Response.json(answers[`${method} ${path}`]) : refused());

    const lines = await linesOf(t, answer, async () => {
      const sendgrid = providerModule('sendgrid');
      await sendgrid.resolveSenderIds();
      const { cleanup } = await sendgrid.createBrandScopedSegment(['sg_1'], 'acme');
      await cleanup();
      await sendgrid.scheduleSingleSend('ss_1', 'now');
    });

    assertNoneHolds(lines, [QUOTED]);
    assertHiddenIn(lines, ['senders loaded:', 'query_dsl:', 'extracted WHERE clause', 'creating temp segment', 'failed to delete temp segment', 'scheduleSingleSend response:']);
  });

  // Beehiiv's test group has the address in its name, and SendGrid quotes it as it refuses the contact
  test('a test campaign through both services: no line holds the address it goes to, taken by SendGrid or refused', async (t) => {
    t.after(applyEnv(PROVIDER_KEYS));
    const { email } = BRAND.contact;
    const written = recordLines(t);

    for (const contactRefusal of [undefined, `The address ${email} is not valid.`]) {
      const api = fakeProviderApi({ beehiivSegments: { [`test_admin ${email}`]: 'bh_test' }, contactRefusal });

      await attempt(api, campaign({ providers: ['campaigns', 'newsletter'], test: true }));
    }

    const { lines } = written();

    assertNoneHolds(lines, [email]);
    // Each of the two has its line, so the answers were read
    assert.deepStrictEqual(['Beehiiv resolveSegmentIds:', 'upsertContacts error:'].filter((mark) => !lines.some((line) => line.includes(mark))), [], lines.join('\n'));
  });
});
