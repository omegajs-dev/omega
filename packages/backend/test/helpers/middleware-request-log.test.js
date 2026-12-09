/**
 * Test: the request + headers lines the request pipeline logs
 * ([#275](https://github.com/Omega-JS-Stack/omega/issues/275)).
 *
 * The user projection closed one half of this leak; the request itself was the
 * other. Both log lines were handed the RAW channels, and every credential the
 * authenticator reads arrives on one of them: an API key rides
 * `Authorization: Bearer <api.privateKey>`, the admin key rides its own header,
 * an ID token rides the `__session` cookie, and the payload lanes are
 * `data.apiKey` / `data.authenticationToken`. So an API-key request wrote a
 * live credential into Cloud Logging before the route ever ran.
 *
 * The redaction is pure (a headers/data object in, a copy out), so it runs here
 * directly. The wiring half is proven by the emulator: every authenticated
 * route suite still round-trips green through these same two lines.
 */
const redaction = require('../../dist/omega/helpers/log-redaction.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { redactHeadersForLog, redactDataForLog } = redaction;

// The credentials, in the shapes the authenticator accepts them.
const PRIVATE_KEY = 'sk_live_275_private_key_value';
const ADMIN_KEY = 'omega_admin_275_key_value';
const SESSION_JWT = 'eyJhbGciOiJSUzI1NiJ9.session-275-payload.signature-275';

// Everything a redacted channel could possibly emit, as one string — the leak
// test is "does the credential appear anywhere in what gets logged".
function serialize(value) {
  return JSON.stringify(value);
}

describe('Pipeline request log redaction — no credential reaches a log line', () => {
  test('the-bearer-api-key-never-reaches-the-headers-line', async () => {
    // The reported case: API-key auth arrives as a bearer header, so the
    // headers line carried a live `api.privateKey` on every API request.
    const logged = serialize(redactHeadersForLog({
      authorization: `Bearer ${PRIVATE_KEY}`,
      'content-type': 'application/json',
    }));

    assert.strictEqual(logged.includes(PRIVATE_KEY), false, `the API key leaked into the headers line: ${logged}`);
    assert.strictEqual(logged.includes('application/json'), true, `a non-credential header was dropped: ${logged}`);
  });

  test('every-credential-header-the-authenticator-reads-is-redacted', async () => {
    // The admin key and the __session cookie are the other two header
    // lanes context/authenticate.js reads: the same class of live credential.
    const logged = serialize(redactHeadersForLog({
      'omega-admin-key': ADMIN_KEY,
      cookie: `__session=${SESSION_JWT}; theme=dark`,
    }));

    assert.strictEqual(logged.includes(ADMIN_KEY), false, `the admin key leaked into the headers line: ${logged}`);
    assert.strictEqual(logged.includes(SESSION_JWT), false, `the session token leaked into the headers line: ${logged}`);
  });

  test('the-payload-credential-channels-are-redacted', async () => {
    // The body/query lanes: `apiKey` and `authenticationToken` land in
    // ctx.request.data, which the request line stringifies whole.
    const logged = serialize(redactDataForLog({
      apiKey: PRIVATE_KEY,
      authenticationToken: SESSION_JWT,
      message: 'hello',
    }));

    assert.strictEqual(logged.includes(PRIVATE_KEY), false, `data.apiKey leaked into the request line: ${logged}`);
    assert.strictEqual(logged.includes(SESSION_JWT), false, `data.authenticationToken leaked into the request line: ${logged}`);
    assert.strictEqual(logged.includes('hello'), true, `a non-credential field was dropped: ${logged}`);
  });

  test('every-credential-family-is-redacted-at-any-depth', async () => {
    // The request side runs the same family test the response side does:
    // a credential nested under any key is a credential, not just the two
    // exact top-level names.
    const data = { user: { password: 'x', apiKey: 'y', refresh_token: 'z' } };
    const redacted = redactDataForLog(data);
    const logged = serialize(redacted);

    for (const [key, raw] of Object.entries(data.user)) {
      assert.notStrictEqual(redacted.user[key], raw, `data.user.${key} reached the request line raw: ${logged}`);
      assert.match(String(redacted.user[key]), /^\*\*\*/, `data.user.${key} is rendered as redacted: ${logged}`);
    }
  });

  test('a-redacted-channel-still-reports-presence-and-last-4', async () => {
    // Same shape the authenticator's own lines use: enough to tell "a key
    // was sent" and to match it against a known key, never the key itself.
    const headers = redactHeadersForLog({ authorization: `Bearer ${PRIVATE_KEY}` });
    const data = redactDataForLog({ apiKey: PRIVATE_KEY });

    assert.strictEqual(headers.authorization, 'Bearer ***alue (29 chars)', serialize(headers));
    assert.strictEqual(data.apiKey, '***alue (29 chars)', serialize(data));
  });

  test('redaction-never-mutates-the-request', async () => {
    // ctx.request.headers IS req.headers and ctx.request.data is what the
    // route handler reads next, so a redaction that wrote through would
    // break authentication itself.
    const headers = { authorization: `Bearer ${PRIVATE_KEY}` };
    const data = { apiKey: PRIVATE_KEY, nested: { keep: true } };

    const redactedData = redactDataForLog(data);

    redactHeadersForLog(headers);

    assert.strictEqual(headers.authorization, `Bearer ${PRIVATE_KEY}`, 'the headers object was mutated');
    assert.strictEqual(data.apiKey, PRIVATE_KEY, 'the request data was mutated');
    assert.strictEqual(redactedData.nested, data.nested, 'untouched branches are carried by reference');
  });

  test('a-request-without-credentials-passes-through-unchanged', async () => {
    // The common case must stay fully readable: the line is the primary
    // request trace.
    const headers = { 'content-type': 'application/json', 'user-agent': 'omega-test' };
    const data = { name: 'set-a', count: 3 };

    assert.deepStrictEqual(redactHeadersForLog(headers), headers);
    assert.deepStrictEqual(redactDataForLog(data), data);
    assert.deepStrictEqual(redactHeadersForLog(undefined), {});
    assert.deepStrictEqual(redactDataForLog(undefined), {});
  });
});
