/**
 * Test: a lookup that fails is our fault, and never makes the caller a visitor.
 *
 * When the backend cannot find out who calls, the request ends with a 503 that says to
 * try again: its route does not run, nothing is counted, and the error reports get one
 * error. A key of nobody and a token that is not good stay a visitor's, and so does a
 * good one that comes in a cookie.
 *
 * Whole requests to a real instance, over a project of the case's own on the emulators.
 * The one read or write a case names fails (_firestore-faults.js), and all else is real.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { bootFull } = require('../lib/_boot-omega.js');
const { aroundReads, failLookups, failWrites } = require('../lib/_firestore-faults.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { person, idTokenOf, tokenHolding } = require('../lib/_signup-lane.js');

const TRY_AGAIN = 'Something went wrong on our side. Try again in a moment.';

const KEY = 'key-of-ada';
const ADA = person('ada');
const NOBODY = person('nobody', { by: 'anonymous' });
const RECORD = 'users/ada';
const DOCS = {
  [RECORD]: {
    auth: { uid: ADA.uid, email: ADA.email },
    api: { clientId: 'client-of-ada', privateKey: KEY },
    subscription: { product: { id: 'basic' }, status: 'active' },
    usage: { requests: { monthly: 5, daily: 1, total: 5 } },
  },
};

// Where every request of the suite comes from, and what counts a visitor's uses there
const ADDRESS = '203.0.113.9';
const COUNTED_AS_VISITOR = `usage/${ADDRESS}`;
// The record all visitors of a UTC day share
const COUNTED_WITH_ALL = 'usage/signed-out-<day>';

/**
 * A backend of the case's own that knows Ada, with her record in `docs`: ownFirestore's
 * answer, `omega`, `reports`, every error it reported, and `ask`, one request to a route
 * that counts a use, signed in by `bearer`, its `__session` cookie holding `session`: its
 * answer, and the code its header says.
 */
async function backend(t, { docs = DOCS } = {}) {
  const own = await ownFirestore({ docs, authUsers: [ADA, NOBODY] });
  const omega = bootFull(t);
  const reports = [];
  omega.firebase.admin = own.admin;
  // The error reports go to a cloud, so they are kept here
  omega.sentry = { captureException: (error) => reports.push(error) };

  async function ask({ bearer, session, headers, body = {} }) {
    let response;
    const answer = await serveOnce((req, res) => {
      response = res;
      // Read from its header, as a cookie reader of the brand's own does
      if (session) req.cookies = { __session: session };
      return omega.functions.omega_api(req, res);
    }, {
      path: '/omega/test/usage',
      method: 'POST',
      body,
      headers: {
        'x-forwarded-for': ADDRESS,
        ...(bearer && { authorization: `Bearer ${bearer}` }),
        ...(session && { cookie: `__session=${session}` }),
        ...headers,
      },
    });

    return { ...answer, code: JSON.parse(response.getHeader('omega-properties')).code };
  }

  return { ...own, omega, reports, ask };
}

// What Firebase says when it could not load Google's keys, under the code of a forged token
const KEYS_NOT_LOADED = 'Error fetching public keys for Google certs: getaddrinfo ENOTFOUND www.googleapis.com';

// The header of a token Google signed
const SIGNED = { alg: 'RS256', typ: 'JWT', kid: 'a-key-of-google' };

const withKey = () => ({ bearer: KEY });
const withToken = ({ projectId }) => ({ bearer: idTokenOf(ADA, projectId) });

// Each lookup that can fail: how it fails, the request that needs it, and what the database said
const LOOKUPS = {
  'the search for a customer\'s key': {
    fail: ({ admin }) => failLookups(admin, [KEY]),
    request: withKey,
    said: 'firestore unavailable',
  },
  'the record behind a valid token': {
    fail: ({ admin }) => aroundReads(admin, { before: async (docPath) => { if (docPath === RECORD) throw new Error('14 UNAVAILABLE: read failed'); } }),
    request: withToken,
    said: '14 UNAVAILABLE: read failed',
  },
  'the making of a record that is missing': {
    docs: {},
    fail: ({ admin }) => failWrites(admin, (docPath) => docPath === RECORD),
    request: withToken,
    said: `Firestore write to ${RECORD} failed`,
  },
  // The emulator asks for no keys, so Firebase's check is a stand-in here
  'the check of a token, for want of Google\'s keys': {
    fail: ({ admin }, t) => t.mock.method(admin.auth(), 'verifyIdToken', async () => { throw errorWithCode(KEYS_NOT_LOADED, 'auth/argument-error'); }),
    request: withToken,
    said: KEYS_NOT_LOADED,
  },
  // Firebase reads the machine's Google credentials file when nothing else names the project,
  // and a broken one ends its check in the parser's own error. The case's project has a name
  'the check of a good token, for a credentials file that does not parse': {
    fail: ({ admin }, t) => t.mock.method(admin.auth(), 'verifyIdToken', async () => { throw new SyntaxError('Unexpected end of JSON input'); }),
    request: ({ projectId }) => ({ bearer: idTokenOf(ADA, projectId, { header: SIGNED }) }),
    said: 'Unexpected end of JSON input',
  },
  'the search for a customer\'s key, sent beside the admin key': {
    fail: ({ admin }) => failLookups(admin, [KEY]),
    request: ({ omega }) => ({ ...withKey(), headers: { 'omega-admin-key': omega.env.get('OMEGA_ADMIN_KEY') } }),
    said: 'firestore unavailable',
  },
};

describe('a lookup that fails ends the request', () => {
  for (const [what, { docs, fail, request, said }] of Object.entries(LOOKUPS)) {
    test(`${what}: a 503 that says to try again, nothing written, one report`, async (t) => {
      const own = await backend(t, { docs });
      fail(own, t);

      const { status, code, text } = await own.ask(request(own));

      assert.deepStrictEqual({
        status,
        code,
        // The request's own tag stands behind the text, in brackets
        text: text.split(' (')[0],
        written: await own.changed(),
        reported: own.reports.map(({ message, cause }) => [message, cause?.message]),
      }, { status: 503, code: 503, text: TRY_AGAIN, written: [], reported: [[TRY_AGAIN, said]] });
    });
  }

  test('the same request sent again is served as the customer\'s', async (t) => {
    const { admin, read, ask } = await backend(t);
    const failing = [KEY];
    failLookups(admin, failing);

    await ask(withKey());
    failing.pop();
    const { status, text } = await ask(withKey());

    assert.strictEqual(status, 200, text);
    assert.strictEqual(JSON.parse(text).authenticated, true);
    assert.strictEqual((await read(RECORD)).usage.requests.monthly, 6);
  });
});

/** That the request ran as a visitor's, counted there alone. */
async function assertVisitor({ reports, changed }, { status, text }) {
  assert.strictEqual(status, 200, text);
  assert.deepStrictEqual({
    authenticated: JSON.parse(text).authenticated,
    written: (await changed()).map((docPath) => docPath.replace(/\d{4}-\d{2}-\d{2}$/, '<day>')),
    reported: reports.map(({ message }) => message),
  }, { authenticated: false, written: [COUNTED_AS_VISITOR, COUNTED_WITH_ALL], reported: [] });
}

describe('a key or a token that is not good is a visitor\'s, and nothing is reported', () => {
  const NOT_GOOD = {
    'a key of nobody': () => 'key-of-nobody',
    'a token that has expired': (projectId) => idTokenOf(ADA, projectId, { expired: true }),
    'a token of another project': () => idTokenOf(ADA, 'demo-another-project'),
    'the token of an account that is gone': (projectId) => idTokenOf(person('gone'), projectId),
    'the token of an anonymous sign-in': (projectId) => idTokenOf(NOBODY, projectId),
  };

  for (const [what, bearerOf] of Object.entries(NOT_GOOD)) {
    test(what, async (t) => {
      const own = await backend(t);

      await assertVisitor(own, await own.ask({ bearer: bearerOf(own.projectId) }));
    });
  }

  // Refused before Firebase asks Google for a key: the custom token by its own words, and
  // each other one by a check that breaks on it
  const NO_ID_TOKEN = {
    'a custom token': ({ admin }) => admin.auth().createCustomToken(ADA.uid),
    'a token whose claims are not JSON': () => tokenHolding('no claims at all'),
    'a token whose claims are null': () => tokenHolding('null'),
    'a token for an audience that is no text': () => tokenHolding('{"aud":{"toString":1}}', SIGNED),
    'a token signed in a way that is no text': () => tokenHolding('{}', { ...SIGNED, alg: { toString: 1 } }),
    'a token good but for the name of its key, which is no text': ({ projectId }) => idTokenOf(ADA, projectId, { header: { ...SIGNED, kid: { toString: 1 } } }),
    'a token half like an old custom one': () => tokenHolding('{"v":0,"d":"x"}', { alg: 'HS256', typ: 'JWT' }),
  };

  for (const [what, bearerOf] of Object.entries(NO_ID_TOKEN)) {
    test(`${what}, by the check production runs`, async (t) => {
      const own = await backend(t);
      const bearer = await bearerOf(own);
      // With the emulator's host set, Firebase skips the step that knows a custom token. It
      // reads the process's env alone, so the host goes for this one request and comes back
      const restore = applyEnv({ FIREBASE_AUTH_EMULATOR_HOST: undefined });

      await assertVisitor(own, await own.ask({ bearer }).finally(restore));
    });
  }

  const NOT_TEXT = {
    'an object': { id: KEY },
    'a list': [KEY],
    'a number': 12345,
    'an object that names a toString of its own': { toString: 1 },
  };

  for (const [what, apiKey] of Object.entries(NOT_TEXT)) {
    test(`${what} sent as the key, which is not searched for`, async (t) => {
      const own = await backend(t);
      const collection = t.mock.method(own.admin.firestore(), 'collection');

      const answer = await own.ask({ body: { apiKey } });

      await assertVisitor(own, answer);
      // The names alone: a failed compare of the calls prints the live client they ran on
      assert.deepStrictEqual(collection.mock.calls.map(({ arguments: [name] }) => name).filter((name) => name === 'users'), []);
    });
  }
});

describe('a cookie signs nobody in', () => {
  const GOOD = {
    'a good key': () => KEY,
    'a good sign-in token': (projectId) => idTokenOf(ADA, projectId),
  };

  for (const [what, sessionOf] of Object.entries(GOOD)) {
    test(`${what} in a cookie alone is a visitor's, and nothing is reported`, async (t) => {
      const own = await backend(t);

      await assertVisitor(own, await own.ask({ session: sessionOf(own.projectId) }));
    });
  }

  const BOB = person('bob');
  const BOBS_KEY = 'key-of-bob';
  const BOTH = {
    ...DOCS,
    'users/bob': { ...DOCS[RECORD], auth: { uid: BOB.uid, email: BOB.email }, api: { clientId: 'client-of-bob', privateKey: BOBS_KEY } },
  };
  const ADAS = {
    'in the body': { body: { apiKey: KEY } },
    'in the header': { bearer: KEY },
  };

  for (const [where, request] of Object.entries(ADAS)) {
    test(`a key ${where} says who calls, whoever's key is in the cookie`, async (t) => {
      const { ask, changed } = await backend(t, { docs: BOTH });

      const { status, text } = await ask({ ...request, session: BOBS_KEY });

      assert.strictEqual(status, 200, text);
      assert.strictEqual(JSON.parse(text).authenticated, true);
      assert.deepStrictEqual(await changed(), [RECORD], 'the use is counted on her record alone');
    });
  }
});
