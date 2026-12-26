/**
 * Test: confirming an address, behind its two buttons: the one in the welcome mail and the
 * account page's, POST /user/confirm-address.
 *
 * The link is Firebase's own, so a case opens it on the run's Auth emulator, which confirms
 * the address as Google would. Each mail is built by the real mailer and kept by its capture.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const post = loadHandler(require.resolve('../../../dist/omega/routes/user/confirm-address/post.js'));
const Transactional = require('../../../dist/omega/libraries/email/transactional/index.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { hrefOf } = require('../../lib/_mail-links.js');
const { ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');
const { signupLane, person } = require('../../lib/_signup-lane.js');

const ROUTE = 'omega/user/confirm-address';
const BUTTON = 'Confirm your address';

// As many as the mail preferences take in a day
const LIMIT = 5;

/** Every mail made from here on, as built for SendGrid. */
function builtMails(t) {
  const { mock } = t.mock.method(Transactional.prototype, 'send');

  return async () => (await Promise.all(mock.calls.map(({ result }) => result))).map(({ options }) => options);
}

/** An account of the case's own on the run's emulators, made with a password, its address not confirmed. */
async function signedUp(t, uid) {
  const { admin, firestore } = await emulator();
  const email = `${uid}@example.com`;
  await admin.auth().createUser({ uid, email, password: 'a-long-password', emailVerified: false });
  t.after(() => admin.auth().deleteUser(uid));
  const record = await t.waitFor(async () => {
    const doc = await firestore.get(`users/${uid}`);
    assert.ok(doc?.api?.privateKey, 'the account has its record');
    return doc;
  }, { timeout: SPAWN_TIMEOUT, interval: 250 });

  return { uid, email, record };
}

/** Press the account page's button as that account; the route's answer. */
async function press({ record }) {
  const { omega } = await emulator();
  const res = recordingResponse();
  const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { user: record });
  await post({ ctx, omega, user: ctx.user, data: {}, usage: ctx.usage, analytics: ctx.analytics });

  return res.sent;
}

describe('the welcome mail', () => {
  test('has the button for an address nobody confirmed, and none for one Google knows', async (t) => {
    const lane = await signupLane(t, { people: [person('ada', { by: 'password' }), person('gina')] });
    const built = builtMails(t);
    await lane.created('ada');
    await lane.browser('ada');
    await lane.browser('gina');

    await lane.work('ada', 'gina');

    const welcomeOf = async (uid) => (await built()).find(({ to, subject }) => to[0].email === `${uid}@example.com` && subject === lane.welcome).content[0].value;
    assert.strictEqual(new URL(hrefOf(await welcomeOf('ada'), BUTTON)).searchParams.get('mode'), 'verifyEmail');
    assert.strictEqual((await welcomeOf('gina')).includes(BUTTON), false);
  });
});

describe('POST /user/confirm-address', () => {
  test('sends one mail to the person\'s own address, whose link confirms it, and none after that', async (t) => {
    const { admin } = await emulator();
    const account = await signedUp(t, '_test-confirm-address');
    const built = builtMails(t);

    const { code, body } = await press(account);
    const mails = await built();

    assert.strictEqual(code, 200, JSON.stringify(body));
    assert.deepStrictEqual(mails.map(({ to }) => to.map(({ email }) => email)), [[account.email]]);

    const href = hrefOf(mails[0].content[0].value, 'Confirm');
    assert.ok(new URL(new URL(href).searchParams.get('continueUrl')).pathname.includes('/account'), `it leads back to the account page: ${href}`);
    const opened = await fetch(href, { redirect: 'manual' });
    assert.ok(opened.status < 400, `the link opens: ${opened.status}`);
    assert.strictEqual((await admin.auth().getUser(account.uid)).emailVerified, true);

    assert.strictEqual((await press(account)).code, 200);
    assert.strictEqual((await built()).length, 1, 'a confirmed address gets no mail');
  });

  test('refuses more tries than the limit, and a caller who is not signed in', async (t) => {
    const { http } = await emulator();
    const { record } = await signedUp(t, '_test-confirm-limit');
    const person = http.withPrivateKey(record.api.privateKey);

    for (let nth = 1; nth <= LIMIT; nth++) assertSuccess(await person.post(ROUTE, {}), `try ${nth}`);

    assertError(await person.post(ROUTE, {}), 429);
    assertError(await http.as('none').post(ROUTE, {}), 401);
  });
});
