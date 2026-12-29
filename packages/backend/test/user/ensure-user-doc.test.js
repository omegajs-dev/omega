/**
 * Test: ensureUserDoc, the one writer of an account's base record.
 *
 * Two callers reach it, so no single missed call leaves an account without one: the function
 * Google calls once the account exists, and the first request of a person who has none. It
 * makes a missing record, leaves one that is there as it is, and makes none for nobody.
 *
 * Real accounts, tokens and handlers over a project of each case's own on the emulators. The
 * accounts are imported, so no event comes for them but the one a case sends.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { ensureUserDoc } = require('../../dist/omega/libraries/user-doc.js');
const { signupLane, person, CREATED, TICKS } = require('../lib/_signup-lane.js');
const { aroundReads } = require('../lib/_firestore-faults.js');

const UID = 'ada';
const RECORD = `users/${UID}`;
const DELETION = `users-deletions/${UID}`;
const READS_ACCOUNT = { route: 'omega/user/subscription', method: 'GET' };
const HOUR = 60 * 60 * 1000;

/** What ensureUserDoc answers for one account, called by itself. */
const ensure = ({ omega, admin }, uid, options) => ensureUserDoc({ ctx: new Context(omega), admin, uid, tag: 'auth:on-create', ...options });

/** Every document but the count of accounts, by path. */
async function written(lane) {
  return [...(await lane.all()).keys()].filter((docPath) => docPath !== 'meta/stats');
}

/** Have the emulator's answer to each read of the record get lost while `lost()` says so. */
function loseReads(lane, lost) {
  aroundReads(lane.admin, {
    after: async (docPath) => {
      // Google's own code of a service it cannot reach
      if (docPath === RECORD && lost()) throw Object.assign(new Error('14 UNAVAILABLE: read failed'), { code: 14 });
    },
  });
}

describe('a record that is missing is made', () => {
  test('the first request of a person whose record was lost makes the base record, not agreed', async (t) => {
    const lane = await signupLane(t);

    const [{ status }] = await lane.requests([[UID, READS_ACCOUNT]]);

    assert.strictEqual(status, 200, 'the request that made the record goes through too');
    const record = await lane.record(UID);
    assert.deepStrictEqual([record.owner, record.auth.uid, record.auth.email], [UID, UID, `${UID}@example.com`]);
    assert.ok(record.api.privateKey);
    assert.deepStrictEqual(record.metadata.created, CREATED, 'as old as the account');
    assert.strictEqual(record.metadata.tag, 'auth:first-request');
    assert.strictEqual(record.consent.legal.status, 'revoked');
    assert.strictEqual(record.flags.signupProcessed, false, 'a sign-up nobody finished is not called finished');
  });

  test('an account of more than a day gets a finished one: its person still agrees, and nothing of a sign-up is done again', async (t) => {
    const lane = await signupLane(t, { people: [person(UID, { created: new Date(Date.now() - (25 * HOUR)).toISOString() })] });

    const before = await lane.browser(UID, {});
    const { consent, flags } = await lane.record(UID);
    const after = await lane.browser(UID, { consent: { ...TICKS, source: 'agree' } });

    assert.deepStrictEqual([before, consent.legal.status, flags.signupProcessed], [{ agreed: false }, 'revoked', true]);
    assert.deepStrictEqual(after, { agreed: true });
    assert.strictEqual(await lane.job(UID), undefined, 'no welcome mail years late, and no second sign_up');
  });

  test('it answers the record and whether it wrote it', async (t) => {
    const lane = await signupLane(t);

    const first = await ensure(lane, UID);
    const second = await ensure(lane, UID);

    assert.strictEqual(first.wrote, true);
    assert.strictEqual(second.wrote, false);
    assert.strictEqual(second.doc.api.privateKey, first.doc.api.privateKey, 'one record, one API key');
    assert.deepStrictEqual(await written(lane), [RECORD]);
  });

  test('a sign-up\'s record has its person as owner and the name Google gave from the start', async (t) => {
    const lane = await signupLane(t, { people: [person(UID, { displayName: 'Ada Lovelace' })] });

    await lane.created(UID);

    const { owner, personal: { name } } = await lane.record(UID);
    assert.deepStrictEqual([owner, name.first, name.last], [UID, 'Ada', 'Lovelace']);
  });

  test('an account that is turned off gets a record that says so', async (t) => {
    const lane = await signupLane(t, { people: [{ ...person(UID), disabled: true }] });

    await ensure(lane, UID);

    assert.strictEqual((await lane.record(UID)).auth.disabled, true);
  });

  test('and so does one that was turned off before Google told the backend that it exists', async (t) => {
    const lane = await signupLane(t);
    const whenMade = await lane.admin.auth().getUser(UID);
    await lane.admin.auth().updateUser(UID, { disabled: true });

    await lane.created(UID, whenMade);

    assert.strictEqual((await lane.record(UID)).auth.disabled, true);
  });
});

describe('a record that is there stays', () => {
  test('a request of a person who has one writes nothing', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    const before = await lane.record(UID);

    const [{ status }] = await lane.requests([[UID, READS_ACCOUNT]]);

    assert.strictEqual(status, 200);
    assert.deepStrictEqual(await lane.record(UID), before);
  });

  test('a read that fails is tried again', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    const before = await lane.record(UID);
    let failures = 0;
    loseReads(lane, () => failures < 2 && Boolean(failures += 1));

    await lane.created(UID);

    assert.strictEqual(failures, 2, 'both failures were met');
    assert.deepStrictEqual(await lane.record(UID), before);
  });

  test('a read that keeps failing is an error, never "no record"', async (t) => {
    const lane = await signupLane(t);
    await lane.created(UID);
    const before = await lane.record(UID);
    let down = true;
    loseReads(lane, () => down);

    await assert.rejects(ensure(lane, UID), /UNAVAILABLE/);

    down = false;
    assert.deepStrictEqual(await lane.record(UID), before);
  });
});

describe('nobody\'s record is never made', () => {
  test('an account deleted while its record is being written has the job that removes it', async (t) => {
    const lane = await signupLane(t);
    let deleted = false;
    aroundReads(lane.admin, {
      after: async (docPath) => {
        if (docPath !== RECORD || deleted) return;
        deleted = true;
        await lane.admin.auth().deleteUser(UID);
      },
    });

    await lane.created(UID);

    assert.strictEqual(deleted, true, 'the account went in between');
    assert.strictEqual((await lane.read(DELETION))?.status, 'pending');
  });

  test('one deleted while its browser\'s request looks for the record gets none, and no job stays', async (t) => {
    const lane = await signupLane(t);
    let deleted = false;
    aroundReads(lane.admin, {
      after: async (docPath) => {
        if (docPath !== RECORD || deleted) return;
        deleted = true;
        await lane.admin.auth().deleteUser(UID);
      },
    });

    const [{ status }] = await lane.requests([[UID, { body: { consent: TICKS } }]]);

    assert.strictEqual(status, 401, 'nobody asks');
    assert.deepStrictEqual(await written(lane), []);
  });

  test('a uid with no account has none', async (t) => {
    const lane = await signupLane(t);

    assert.deepStrictEqual(await ensure(lane, 'nobody'), { doc: null, wrote: false });
    assert.deepStrictEqual(await written(lane), []);
  });

  test('an anonymous visitor has none, and a route that needs an account refuses', async (t) => {
    const lane = await signupLane(t, { people: [person('guest', { by: 'anonymous' })] });

    await lane.created('guest');
    const [{ status }] = await lane.requests([['guest', READS_ACCOUNT]]);

    assert.strictEqual(status, 401);
    assert.deepStrictEqual(await written(lane), []);
  });
});

describe('on the running stack', () => {
  test('a person whose record was lost is served by the very request that makes it again', async (t) => {
    const { admin, http, firestore } = await emulator();
    const uid = '_test-ensure-lost-record';
    // Imported, so the run's own function hears nothing of it
    const { errors } = await admin.auth().importUsers([person(uid)]);
    assert.deepStrictEqual(errors, []);
    t.after(async () => {
      await admin.auth().deleteUser(uid);
      await firestore.delete(`users/${uid}`);
    });

    const customToken = await admin.auth().createCustomToken(uid);
    const exchanged = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    });
    const { idToken } = await exchanged.json();

    // A client of the case's own, sending the ID token as its Bearer header
    assertSuccess(await http.withPrivateKey(idToken).get('omega/user/subscription', {}));

    assert.strictEqual((await firestore.get(`users/${uid}`)).metadata.tag, 'auth:first-request');
  });
});
