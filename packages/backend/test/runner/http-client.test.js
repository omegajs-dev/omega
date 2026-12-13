/**
 * Test: who `http.as(persona)` signs a request in as, the one place a backend
 * suite picks its caller since `emulator()` hands every file the same `http`:
 * `admin` the admin key, `user` the basic account, a seeded id its own key, and
 * `none` nobody. An id no account was seeded for throws at once, so a typo can
 * never pass a case that expects a signed-out answer. Read off the auth each
 * request would carry, against a plain accounts table: no emulator is needed.
 */
const assert = require('node:assert/strict');
const HttpClient = require('../../dist/test/utils/http-client.js');
const { describe, test } = require('@omega.js/backend/test');

const ACCOUNTS = { basic: { privateKey: 'b' }, premium: { privateKey: 'p' } };
const ADMIN_KEY = 'the-admin-key';

const client = () => new HttpClient({ apiUrl: 'http://127.0.0.1:1', accounts: ACCOUNTS, adminKey: ADMIN_KEY });

// The headers a request as `persona` carries.
function headersAs(persona) {
  return client()._getAuthConfig(persona).headers;
}

describe('http.as: the persona a request is signed in as', () => {
  test('each-persona-signs-in-with-its-own-credential', () => {
    assert.deepStrictEqual(headersAs('admin'), { 'omega-admin-key': ADMIN_KEY }, 'admin carries the admin key');
    assert.deepStrictEqual(headersAs('user'), { Authorization: 'Bearer b' }, 'user is the basic account');
    assert.deepStrictEqual(headersAs('premium'), { Authorization: 'Bearer p' }, 'a seeded id carries its own key');
    assert.deepStrictEqual(headersAs('none'), {}, 'none carries nothing');
  });

  test('an-unseeded-id-throws-naming-it-and-the-known-ids', () => {
    assert.throws(
      () => client().as('premum'),
      { message: 'Unknown persona "premum" (personas: none, admin, user, basic, premium)' },
      'a typo is refused before any request, never signed in as nobody',
    );
  });

  test('a-seeded-id-whose-key-was-not-read-throws-naming-it', () => {
    const keyless = new HttpClient({ apiUrl: 'http://127.0.0.1:1', accounts: { ...ACCOUNTS, ghost: { privateKey: null } }, adminKey: ADMIN_KEY });

    assert.throws(
      () => keyless.as('ghost'),
      { message: 'Persona "ghost" was seeded but its private key could not be read (no user doc, or no key on it), so a request as it would sign in as nobody' },
      'a keyless persona is refused before any request',
    );
  });
});
