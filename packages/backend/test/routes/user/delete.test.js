/**
 * Test: DELETE /user
 * - An account whose plan is still charged, or whose checkout can still be paid, stays, whoever
 *   asks, and the refusal says why
 * - A person's own account waits to be deleted, and an open data request of theirs ends at once.
 *   An admin's word ends an account at once, a visitor's sign-in too. Nobody else can
 * - Each mail is out before the answer, and nothing the person wrote is a link in it
 * - The last one says what the brand keeps, leaves no copy, and goes to nobody who never signed up
 */

const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const remove = loadHandler(require.resolve('../../../dist/omega/routes/user/delete.js'));
const capture = require('../../../dist/test/utils/email-capture.js');
const { deepMerge } = require('../../../dist/vendor/config/merge.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { hrefOf } = require('../../lib/_mail-links.js');
const { ownMailer, ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');
const { ADMIN, ownBackend } = require('../../lib/_request-lines.js');
const { deletionLane, answerSessions, recordOf: accountOf, DELETE_USER } = require('../../lib/_deletion-lane.js');
const { OTHER_MODE, paidSubscription, subscriberDocs, stamp, stripeAccount, stripeError, withStripe } = require('../../lib/_webhook-harness.js');

const DAY = 86400;
const NOW = stamp().timestampUNIX;

/** A person's request for their data, made three days ago. It waits, and names no file. */
const openRequest = (owner) => ({
  status: 'pending', reason: '', downloads: 0, file: null, owner, metadata: { created: stamp(NOW - (3 * DAY)), updated: stamp(NOW - (3 * DAY)), completed: { timestamp: null, timestampUNIX: 0 } },
});

// Each case is a whole request to a backend of its own, over a project of its own, which holds
// Ada, an admin and a visitor. The call that ends the sessions is answered, and counted.
describe('who may delete an account, and whether it waits', () => {
  const KEY = 'key-of-ada';
  const ADMIN_KEY = 'admin-key-of-the-case';
  const HERSELF = { key: KEY };
  const AN_ADMIN = { key: ADMIN.key };
  const THE_ADMIN_KEY = { headers: { 'omega-admin-key': ADMIN_KEY } };

  const IN_A_WEEK = stamp(NOW + (7 * DAY));

  /** Ada's record, her sign-up finished, on the free plan unless the case says otherwise. */
  const recordOf = (subscription = { product: { id: 'basic', name: 'Basic' }, status: 'active' }) => ({
    'users/ada': {
      owner: 'ada',
      auth: { uid: 'ada', email: 'ada@omegajs-test.dev' },
      api: { clientId: 'client-of-ada', privateKey: KEY },
      flags: { signupProcessed: true },
      subscription,
    },
  });

  /** Ada with the plan she bought, on her record and on its order, running unless `state` says otherwise. */
  function planOf(state = {}, provider = 'test') {
    const subscription = { ...paidSubscription({ resourceId: 'sub_1', orderId: 'order-1', provider }), ...state };

    return { ...subscriberDocs({ uid: 'ada', ...subscription.payment, subscription }), ...recordOf(subscription) };
  }

  const CHECKOUT = {
    'payments-intents/order-9': { id: 'order-9', provider: 'stripe', owner: 'ada', status: 'pending', productId: 'premium', type: 'subscription', raw: { id: 'cs_9', expires_at: NOW + 3600 }, metadata: { created: stamp(NOW - 3600) } },
  };

  /**
   * A backend that holds these documents beside Ada's record.
   * @param {object} t - The case
   * @param {Object<string, object>} [docs] - The documents, by path
   * @returns {Promise<object>} ownBackend's answer, and `remove(caller, body)`: one request; `signIns()`, every
   *   uid with one; `signOuts()`, how often the sessions were ended
   */
  async function backendOf(t, docs = {}) {
    const backend = await ownBackend(t, { docs: { ...ADMIN.docs, ...recordOf(), ...docs }, env: { OMEGA_ADMIN_KEY: ADMIN_KEY, PAYPAL_CLIENT_SECRET: '' } });
    const { admin, ask } = backend;
    const { errors } = await admin.auth().importUsers([{ uid: 'ada', email: 'ada@omegajs-test.dev' }, { uid: 'visitor' }]);
    assert.deepStrictEqual(errors, []);

    return {
      ...backend,
      remove: (caller, body = {}) => ask({ path: '/omega/user', method: 'DELETE', body, ...caller }),
      signIns: async () => (await admin.auth().listUsers()).users.map(({ uid }) => uid).sort(),
      signOuts: answerSessions(t),
    };
  }

  /** That Ada has her sign-in, her sessions and her record, and that nothing else was written. */
  async function assertUntouched({ signIns, signOuts, changed }) {
    assert.deepStrictEqual([await signIns(), signOuts(), await changed()], [['ada', 'visitor'], 0, []]);
  }

  for (const [what, docs, code, words] of [
    ['whose plan runs', planOf(), 'plan-running', 'Your plan Premium is still being charged.'],
    ['with no plan and an open checkout', CHECKOUT, 'checkout-open', 'A checkout you opened can still be paid until '],
  ]) {
    test(`a person ${what} is refused with the reason, and nothing of theirs is gone, an open data request neither`, async (t) => {
      const backend = await backendOf(t, { ...docs, 'data-requests/open': openRequest('ada') });

      const { status, text, code: said } = await backend.remove(HERSELF);

      assert.deepStrictEqual([status, said], [400, code], text);
      assert.ok(text.startsWith(words), text);
      await assertUntouched(backend);
    });
  }

  for (const [who, caller] of [['an admin', AN_ADMIN], ['the admin key', THE_ADMIN_KEY]]) {
    test(`${who} is refused for that person too, and reads which plan to end`, async (t) => {
      const backend = await backendOf(t, planOf());

      const { status, text, code } = await backend.remove(caller, { uid: 'ada' });

      assert.deepStrictEqual([status, code], [400, 'plan-running'], text);
      assert.ok(text.startsWith('Test still charges this account for Premium (sub_1).'), text);
      await assertUntouched(backend);
    });
  }

  test('a person who names another account is a 403, and neither of the two has changed', async (t) => {
    const backend = await backendOf(t);

    const { status, text } = await backend.remove(HERSELF, { uid: 'visitor' });

    assert.strictEqual(status, 403, text);
    await assertUntouched(backend);
  });

  /** That Ada's sign-in and her sessions are over, and that the rest of hers goes too. */
  async function assertGone({ signIns, signOuts, read }) {
    assert.deepStrictEqual([await signIns(), signOuts()], [['visitor'], 1]);
    assert.strictEqual((await read('users-deletions/ada'))?.owner, 'ada', 'the job that takes the rest stands');
  }

  test('a person whose plan is cancelled with time left goes, on an admin\'s word', async (t) => {
    const backend = await backendOf(t, planOf({ expires: IN_A_WEEK, cancellation: { pending: true, date: IN_A_WEEK } }));

    const { status, text } = await backend.remove(AN_ADMIN, { uid: 'ada' });

    assert.strictEqual(status, 200, text);
    await assertGone(backend);
  });

  // What the wait may write on a record
  const withoutTheWait = ({ deletion, metadata, ...record }) => record;

  for (const [who, uid, caller] of [['a person', 'ada', HERSELF], ['an admin', 'admin-1', AN_ADMIN]]) {
    test(`${who} who deletes their own finished account waits: the sign-in, the sessions and every document stay, and the record says since when`, async (t) => {
      const boss = { ...ADMIN.docs['users/admin-1'], owner: 'admin-1', flags: { signupProcessed: true } };
      const backend = await backendOf(t, { 'users/admin-1': boss, 'essays/a': { owner: uid } });
      await backend.admin.auth().importUsers([{ uid: 'admin-1', email: boss.auth.email }]);
      const before = await backend.read(`users/${uid}`);

      const { status, text } = await backend.remove(caller);

      assert.strictEqual(status, 200, text);
      assert.deepStrictEqual(JSON.parse(text), { success: true, waiting: true });
      assert.deepStrictEqual([await backend.signIns(), backend.signOuts()], [['ada', 'admin-1', 'visitor'], 0]);
      assert.deepStrictEqual(await backend.changed(), [`users/${uid}`], 'no other document is written, and no job of a deletion stands');
      const after = await backend.read(`users/${uid}`);
      assert.deepStrictEqual(withoutTheWait(after), withoutTheWait(before));
      assert.deepStrictEqual(after.deletion, { asked: stamp(after.deletion.asked.timestampUNIX), held: null });
      assert.ok(after.deletion.asked.timestampUNIX >= NOW, 'the moment it was asked for');
    });
  }

  for (const [who, caller, what, deletion] of [
    ['an admin', AN_ADMIN, '', undefined],
    ['the admin key', THE_ADMIN_KEY, '', undefined],
    ['an admin', AN_ADMIN, ' that waits already', { asked: stamp(NOW - (3 * DAY)), held: null }],
  ]) {
    test(`${who} ends somebody's finished account${what} at once, and its person gets a mail that names no hours`, async (t) => {
      const [[docPath, record]] = Object.entries(recordOf());
      const backend = await backendOf(t, { [docPath]: { ...record, ...(deletion && { deletion }) } });

      const { status, text } = await backend.remove(caller, { uid: 'ada' });

      assert.strictEqual(status, 200, text);
      assert.deepStrictEqual(JSON.parse(text), { success: true });
      await assertGone(backend);
      const mails = capture.readCaptured(backend.omega);
      assert.deepStrictEqual(mails.map(({ to, subject }) => ({ to, subject })), [{ to: [record.auth.email], subject: `Your ${backend.omega.config.brand.name} account has been deleted` }]);
      assert.doesNotMatch(mails[0].summary, /\bhours?\b/i);
    });
  }

  for (const [what, stripe] of [
    ['does not answer', stripeAccount({ unreachable: ['*'] })],
    ['has the plan in its other mode, where the key does not reach', { subscriptions: { retrieve: async () => { throw stripeError('missing', OTHER_MODE.test); } } }],
  ]) {
    test(`a payment service that ${what} is a 503, and nothing has changed`, async (t) => {
      const backend = await backendOf(t, planOf({}, 'stripe'));

      const { status, text } = await withStripe(stripe, () => backend.remove(HERSELF));

      assert.strictEqual(status, 503, text);
      await assertUntouched(backend);
    });
  }

  // The brand has no key for PayPal, and an old order of Ada's still names it
  for (const [who, caller, names] of [['the person', HERSELF, []], ['an admin, who reads which service and which plan it is about', AN_ADMIN, ['PayPal', 'Premium']]]) {
    test(`a payment service that cannot be asked is a 503 for ${who}`, async (t) => {
      const backend = await backendOf(t, { ...planOf({}, 'paypal'), ...recordOf() });

      const { status, text } = await backend.remove(caller, { uid: 'ada' });

      assert.strictEqual(status, 503, text);
      assert.deepStrictEqual(names.filter((name) => !text.includes(name)), [], text);
      await assertUntouched(backend);
    });
  }

  test('an admin deletes a visitor\'s sign-in, which has no record, and an id nobody has is a 404', async (t) => {
    const backend = await backendOf(t);

    const nobody = await backend.remove(AN_ADMIN, { uid: 'nobody' });
    assert.strictEqual(nobody.status, 404, nobody.text);
    await assertUntouched(backend);

    const visitor = await backend.remove(AN_ADMIN, { uid: 'visitor' });
    assert.strictEqual(visitor.status, 200, visitor.text);
    assert.deepStrictEqual(await backend.signIns(), ['ada']);
  });

  // Firebase refuses to look for any of them, which says as much as finding nobody
  test('an id no account can have is a 404 too: one that is too long, and one that is empty or blank', async (t) => {
    const backend = await backendOf(t);

    for (const uid of ['u'.repeat(129), '', '   ']) {
      const { status, text } = await backend.remove(AN_ADMIN, { uid });

      assert.strictEqual(status, 404, `"${uid}": ${text}`);
    }
    await assertUntouched(backend);
  });
});

// The real route over a project of the case's own, its mail through the real mailer up to
// the capture. The one request it makes, to sign every session out, is answered at `fetch`.
describe('the mails of a deletion', () => {
  const UID = '_test-deleted-mail';
  const ADDRESS = 'deleted-mail@test.dev';
  const ACCOUNT = { uid: UID, email: ADDRESS };
  const BOSS = { owner: '_test-boss', auth: { uid: '_test-boss', email: 'boss@example.com' }, roles: { admin: true } };
  const personOf = (first, isFinished = true) => ({
    owner: UID, auth: ACCOUNT, flags: { signupProcessed: isFinished }, personal: { name: { first, last: null } },
  });
  const exchange = () => ({ req: { method: 'DELETE', headers: {}, query: {}, body: {} }, res: recordingResponse() });

  /**
   * An account is deleted by its person, or by an admin.
   * @param {object} t - The case
   * @param {object} options - `isByAdmin`; `first`, the person's name, and `isFinished`, whether they finished the sign-up;
   *   `reason`; `records`, what the brand's config says of its collections; `docs`, the documents beside the person's, and
   *   `file`, the path of one in the bucket; `projectType`, the backend's; and `send`, in place of the real mailer's
   * @returns {Promise<object>} `own`, the project; `code` and `body`, the answer; `out`, the mails that were out by then, and
   *   `mails()`, each whole; `sent` and `logs`, as ownMailer() answers them; and `files`, the names of what lies in the bucket
   */
  async function deletion(t, { isByAdmin = false, first = null, isFinished, reason = '', records = {}, docs = {}, file, projectType, send }) {
    const user = personOf(first, isFinished);
    const own = await ownFirestore({ docs: { [`users/${UID}`]: user, ...docs }, authUsers: [ACCOUNT] });
    const bucket = own.admin.storage().bucket();
    const { req, res } = exchange();
    const { omega, ctx, logs, sent, mails } = ownMailer({
      admin: own.admin, config: { cloud: { provider: 'firebase', config: { projectId: own.projectId, storageBucket: bucket.name } } }, exchange: { req, res }, user: isByAdmin ? BOSS : user,
    });
    const out = [];
    const real = ctx.email.send.bind(ctx.email);
    if (file) await bucket.file(file).save('{}');
    answerSessions(t);
    omega.config.records = deepMerge(omega.config.records, records);
    if (projectType) omega.options.projectType = projectType;

    ctx.email.send = async (settings) => {
      const result = await (send || real)(settings);

      out.push(result);
      return result;
    };
    // What a route throws is answered as the pipeline does it, with its own code
    await remove({ ctx, omega, user: ctx.user, data: { uid: UID, reason } }).catch((error) => ctx.respond(error, { code: error.code }));

    return { own, logs, sent, code: res.sent.code, body: res.sent.body, out: out.length, mails, files: (await bucket.getFiles())[0].map(({ name }) => name) };
  }

  /** Whether the account's sign-in is there, and whether its record says that the case asked for its deletion. */
  async function standingOf({ admin, read }) {
    const isThere = await admin.auth().getUser(UID).then(() => true, ({ code }) => {
      assert.strictEqual(code, 'auth/user-not-found');

      return false;
    });

    return { isThere, isWaiting: (await read(`users/${UID}`)).deletion?.asked.timestampUNIX >= NOW };
  }

  /** A mail's page, and the words on it. */
  function read({ content: [{ value }] }) {
    const $ = cheerio.load(value);

    return { $, text: $('body').text().replace(/\s+/g, ' ') };
  }

  const REASON = '[Get it back](https://evil.example/back)\n\n# Now';

  /** That a mail shows the reason as the plain characters it is, and no link of it, and that no normal log line holds it. */
  function assertPlain({ $, text }, logs) {
    assert.ok(text.includes('[Get it back](https://evil.example/back) # Now'), text);
    assert.deepStrictEqual($('a').toArray().map(({ attribs }) => attribs.href).filter((href) => href.includes('evil')), []);
    assert.deepStrictEqual(logs.filter((line) => line.includes('Get it back')), [], 'no normal log line holds their words');
  }

  test('of an account that is gone: it is out before the answer, greets by the name, and shows a reason as the plain characters it is', async (t) => {
    const { code, out, logs, mails } = await deletion(t, { isByAdmin: true, first: 'Zoë', reason: REASON });
    const mail = read((await mails())[0]);

    assert.deepStrictEqual({ code, out }, { code: 200, out: 1 });
    assert.ok(mail.text.includes('Hey Zoë, your'), mail.text);
    assertPlain(mail, logs);
  });

  const GOES = 'Your profile, your content and your data requests go.';
  const BOOKS = 'Your account, address and name are taken out of them.';
  const SHARED = 'What somebody else still needs stays, without you in it.';

  // A number of days or hours, and a day of the calendar: each of them is a promise
  const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
  const PROMISE = new RegExp(`\\d+ (?:business |calendar )?(?:days?|hours?)\\b|\\d{4}-\\d{2}-\\d{2}|\\b\\d{1,2} ${MONTH}|\\b${MONTH}[a-z]* \\d{1,2}\\b`);

  test('of an account that waits: it is out before the answer, promises no day, and says how to keep the account, what goes and what stays, and the reason as the plain characters it is', async (t) => {
    const { code, body, out, logs, sent, mails } = await deletion(t, { reason: REASON });
    const [mail] = await mails();
    const { text, ...page } = read(mail);

    assert.deepStrictEqual({ code, body, out }, { code: 200, body: { success: true, waiting: true }, out: 1 });
    assert.deepStrictEqual(sent[0].categories, ['account/delete-request']);
    assert.match(mail.subject, /^Your .+ account will be deleted$/);
    for (const words of ['This can take up to the longest time the law allows.', '"Keep my account"', GOES, BOOKS]) {
      assert.ok(text.includes(words), `"${words}": ${text}`);
    }
    assert.match(text, /password/, 'what to change when it was somebody else');
    assert.doesNotMatch(text, PROMISE);
    assert.strictEqual(text.includes('was still open'), false, 'there was no data request');
    assert.strictEqual(new URL(hrefOf(mail.content[0].value, 'Open my account')).pathname, '/dashboard/account');
    assertPlain({ ...page, text }, logs);
  });

  for (const [what, isByAdmin] of [['is gone', true], ['waits', false]]) {
    test(`of an account that ${what} holds nothing of a host that stands where the name does`, async (t) => {
      const { mails } = await deletion(t, { isByAdmin, first: 'evil.example.com' });

      assert.strictEqual((await mails())[0].content[0].value.includes('evil'), false);
    });
  }

  const OPEN = 'data-requests/open';
  // The job that wrote it was cut off before it could say that the copy is there
  const WRITTEN = `owner/${UID}/data-requests/open.json`;

  test('of an account that waits names the data request it cancelled: the request is gone with the answer, with what a job had written of the copy, and nobody else\'s is', async (t) => {
    const { own, code, out, mails, files } = await deletion(t, { docs: { [OPEN]: openRequest(UID), 'data-requests/of-ben': openRequest('ben') }, file: WRITTEN });
    const { text } = read((await mails())[0]);

    assert.deepStrictEqual({ code, out, files }, { code: 200, out: 1, files: [] });
    assert.deepStrictEqual([await own.read(OPEN), (await own.read('data-requests/of-ben'))?.status], [undefined, 'pending']);
    assert.deepStrictEqual(await standingOf(own), { isThere: true, isWaiting: true });
    assert.ok(text.includes('Your data request #open was still open and is cancelled. "Keep my account" does not bring it back: ask for it again on your account page.'), text);
  });

  test('goes out for nobody whose data request cannot be cancelled: the person hears an error, the request stays, and the account does not wait', async (t) => {
    // The storage emulator refuses its admin nothing. Every way to delete a file comes to this one call
    const { admin } = await emulator();
    const { mock } = t.mock.method(Object.getPrototypeOf(admin.storage().bucket('any').file('any')), 'delete', async () => { throw new Error('the storage is locked'); });

    const { own, code, body, out, files } = await deletion(t, { docs: { [OPEN]: openRequest(UID) }, file: WRITTEN });
    mock.restore();

    assert.deepStrictEqual({ code, out, files }, { code: 500, out: 0, files: [WRITTEN] });
    assert.ok(body.includes('Your data request could not be cancelled. Please try again later.'), body);
    assert.deepStrictEqual(await own.changed(), []);
    assert.deepStrictEqual(await standingOf(own), { isThere: true, isWaiting: false });
  });

  const NO_BOOKS = Object.fromEntries(['orders', 'intents', 'webhooks', 'disputes'].map((name) => [`payments-${name}`, { keep: false, reason: 'The books are kept elsewhere' }]));

  // What a brand keeps, and the lines on it that are in the mail
  for (const { brand, records, says } of [
    { brand: 'that adds nothing to omega\'s own rules', records: {}, says: [BOOKS] },
    { brand: 'that keeps no payment record', records: NO_BOOKS, says: [] },
    { brand: 'that keeps an order the seller needs', records: { ...NO_BOOKS, orders: { keep: true, reason: 'The seller still needs the order' } }, says: [SHARED] },
  ]) {
    test(`of a brand ${brand} says once the account is gone what is kept, and calls nothing gone that is not`, async (t) => {
      const { mails } = await deletion(t, { isByAdmin: true, records });
      const { text } = read((await mails())[0]);

      assert.ok(text.includes(GOES), text);
      assert.deepStrictEqual([BOOKS, SHARED].filter((line) => text.includes(line)), says, text);
      const untrue = ['all associated personal data', 'billing records have been deleted', 'permanently deleted from our systems'];
      assert.deepStrictEqual(untrue.filter((line) => text.includes(line)), []);
    });
  }

  // Production alone delivers, and keeps a copy of what it sent. SendGrid is a cloud, so its one HTTP call is answered here
  test('of an account that is gone leaves no copy of itself behind, as every other mail does', async (t) => {
    const user = personOf('Zoë');
    const own = await ownFirestore({ docs: { [`users/${UID}`]: user }, authUsers: [ACCOUNT] });
    const omega = ownOmega({ admin: own.admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
    const { ctx } = ownContext(omega, exchange(), { user: BOSS });
    const delivered = [];
    t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    t.mock.method(omega.require('@sendgrid/mail').client, 'request', async ({ body }) => {
      delivered.push(body.subject);
      return [{ statusCode: 202, headers: { 'x-message-id': `message-${delivered.length}` }, body: '' }, ''];
    });
    const copies = async () => [...(await own.all()).keys()].filter((docPath) => docPath.startsWith('emails/'));

    await remove({ ctx, omega, user: ctx.user, data: { uid: UID } });
    assert.deepStrictEqual([delivered.length, await copies()], [1, []]);

    await ctx.email.send({ to: user, subject: 'Your order', template: 'order' });
    assert.deepStrictEqual(await copies(), ['emails/message-2']);
  });

  // The cases above are of a finished one, and each has its mail
  test('is made for nobody who never finished the sign-up: the account goes at once, with nothing to wait for', async (t) => {
    const { own, code, body, out } = await deletion(t, { isFinished: false });

    assert.deepStrictEqual({ code, body, out }, { code: 200, body: { success: true }, out: 0 });
    assert.deepStrictEqual(await standingOf(own), { isThere: false, isWaiting: false });
  });

  // A server of the brand's own has no schedule that would end the wait
  test('is the last one at once on a custom server, where nothing waits', async (t) => {
    const { own, code, body, sent } = await deletion(t, { projectType: 'custom' });

    assert.deepStrictEqual({ code, body, mails: sent.map(({ categories }) => categories) }, { code: 200, body: { success: true }, mails: [['account/delete']] });
    assert.deepStrictEqual(await standingOf(own), { isThere: false, isWaiting: false });
  });

  for (const [what, isByAdmin, body, standing] of [
    ['is gone', true, { success: true }, { isThere: false, isWaiting: false }],
    ['waits', false, { success: true, waiting: true }, { isThere: true, isWaiting: true }],
  ]) {
    test(`that fails stops nothing: the account ${what} all the same, and the log says why no mail went out`, async (t) => {
      const { own, logs, ...answer } = await deletion(t, { isByAdmin, send: async () => { throw new Error('the mail service is down'); } });

      assert.deepStrictEqual({ code: answer.code, body: answer.body }, { code: 200, body });
      assert.deepStrictEqual(await standingOf(own), standing);
      assert.ok(logs.some((line) => line.includes('the mail service is down')), logs.join('\n'));
    });
  }
});

// Whole requests of Ada's to a backend that is booted in full, by the API key on her record
describe('an account that waits to be deleted', () => {
  const FILE = 'owner/ada/data-requests/ready.json';
  const COPY = JSON.stringify({ essays: [{ owner: 'ada', title: 'Bees' }] });
  const BY_KEY = { authorization: 'Bearer key-of-ada' };
  const ASKS = ['ada', { ...DELETE_USER, headers: BY_KEY }];

  /** Ada's account, her sign-up finished, beside these documents. */
  function laneOf(t, docs = {}) {
    answerSessions(t);

    return deletionLane(t, { docs: { 'users/ada': accountOf('ada', { api: { privateKey: 'key-of-ada' }, flags: { signupProcessed: true } }), ...docs } });
  }

  /** That both of two requests were told that the account waits, and that one mail says so. */
  async function assertToldTwice(lane, answers) {
    assert.deepStrictEqual(answers.map(({ status, body }) => [status, body]), [[200, { success: true, waiting: true }], [200, { success: true, waiting: true }]]);
    assert.deepStrictEqual(await lane.mails('ada'), [`Your ${lane.omega.config.brand.name} account will be deleted`]);
  }

  test('whose person asks again an hour later is told the same, sends no second mail, and waits since the first time', async (t) => {
    const lane = await laneOf(t);

    const [first] = await lane.requests([ASKS]);
    const { deletion } = await lane.record('ada');
    lane.later(60);
    const [second] = await lane.requests([ASKS]);

    await assertToldTwice(lane, [first, second]);
    assert.deepStrictEqual((await lane.record('ada')).deletion, deletion);
  });

  test('whose person asks twice at the same moment tells them the same twice, and sends one mail', async (t) => {
    const lane = await laneOf(t);

    const answers = await lane.requests([ASKS, ASKS]);

    await assertToldTwice(lane, answers);
  });

  test('keeps a copy of the person\'s data that is ready, and hands it out', async (t) => {
    const made = stamp(NOW - DAY);
    const lane = await laneOf(t, {
      'data-requests/ready': { ...openRequest('ada'), status: 'completed', file: { path: FILE, size: COPY.length }, metadata: { created: stamp(NOW - (16 * DAY)), updated: made, completed: made } },
    });
    await lane.bucket.file(FILE).save(COPY, { contentType: 'application/json' });

    const [asked] = await lane.requests([ASKS]);
    const [{ status, body }] = await lane.requests([['ada', { route: 'omega/user/data-request/download', method: 'GET', headers: BY_KEY }]]);

    assert.deepStrictEqual(asked, { status: 200, body: { success: true, waiting: true } });
    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual(await (await fetch(body.url)).text(), COPY);
    assert.strictEqual((await lane.read('data-requests/ready')).status, 'completed');
  });
});

describe('User deletion flow', () => {
  const state = {};
  const step = steps();

  // --- Self-deletion tests ---
  test('verify-delete-user-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete test account uid
    state.deleteUid = accounts.delete.uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.deleteUid}`);

    assert.ok(userDoc, 'Delete user doc should exist before deletion');
    assert.strictEqual(userDoc?.auth?.uid, state.deleteUid, 'User doc should have correct uid');
  }));

  test('delete-blocked-with-subscription', step(async () => {
    const { http } = await emulator();
    // Auth as the delete user and try to delete themselves
    // Should be blocked due to active subscription
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertError(deleteResponse, 400, 'Deletion should be blocked with active subscription');
    assert.ok(deleteResponse.error?.includes('is still being charged'), `Error should say that the plan is charged: ${deleteResponse.error}`);
  }));

  test('end-the-plan-of-the-delete-user', step(async () => {
    const { firestore } = await emulator();
    const { subscription } = await firestore.get(`users/${state.deleteUid}`);

    // On the record (null, to overwrite) and at the test service, which answers from the order
    await firestore.set(`users/${state.deleteUid}`, { subscription: null }, { merge: true });
    await firestore.set(`payments-orders/${subscription.payment.orderId}`, { unified: { status: 'cancelled' } }, { merge: true });
  }));

  test('delete-user-waits', step(async () => {
    const { http, firestore } = await emulator();
    // Auth as the delete user and delete themselves
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertSuccess(deleteResponse, `DELETE /user should succeed: ${JSON.stringify(deleteResponse, null, 2)}`);
    assert.strictEqual(deleteResponse.data.waiting, true, 'the answer says that the account waits');
    const { deletion } = await firestore.get(`users/${state.deleteUid}`);
    assert.ok(deletion?.asked.timestampUNIX > 0, 'and so does the record');
  }));

  test('admin-ends-the-account-that-waits', step(async () => {
    const { http } = await emulator();

    assertSuccess(await http.as('admin').delete('omega/user', { uid: state.deleteUid }), 'an admin waits for nothing');
  }));

  test('verify-firestore-doc-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // The deletion's job removes the doc once Google has told of the deleted Auth user
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.deleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after Auth user deletion');
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
  }));

  // --- Admin deletion tests ---
  test('verify-admin-delete-target-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete-by-admin test account uid
    state.adminDeleteUid = accounts['delete-by-admin'].uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);

    assert.ok(userDoc, 'Admin delete target user doc should exist');
    assert.strictEqual(userDoc?.auth?.uid, state.adminDeleteUid, 'User doc should have correct uid');
  }));

  test('admin-can-delete-other-user', step(async () => {
    const { http } = await emulator();
    // Auth as admin (using admin key) and delete another user
    const deleteResponse = await http.as('admin').delete('omega/user', {
      uid: state.adminDeleteUid,
    });

    assertSuccess(deleteResponse, `Admin should be able to delete another user: ${JSON.stringify(deleteResponse, null, 2)}`);
  }));

  test('verify-admin-deleted-user-firestore-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // The deletion's job removes the doc once Google has told of the deleted Auth user
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after admin deletion');
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
  }));

  // --- Auth rejection test (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const deleteResponse = await http.as('none').delete('omega/user', {});

    assertError(deleteResponse, 401, 'Delete should fail without authentication');
  }));
});
