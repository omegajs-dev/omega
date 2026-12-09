/**
 * Test: who `http.as(persona)` signs a request in as, the one place a backend
 * suite picks its caller since `emulator()` hands every file the same `http`:
 * `admin` the admin key, `user` the basic account, a seeded id its own key, and
 * `none` or an unseeded id nobody. Read off the auth each request would carry,
 * against a plain accounts table: no emulator is needed.
 */
const assert = require('node:assert/strict');
const HttpClient = require('../../dist/test/utils/http-client.js');
const { describe, test } = require('@omega.js/backend/test');

const ACCOUNTS = { basic: { privateKey: 'b' }, premium: { privateKey: 'p' } };
const ADMIN_KEY = 'the-admin-key';

// The headers a request as `persona` carries.
function headersAs(persona) {
  const http = new HttpClient({ apiUrl: 'http://127.0.0.1:1', accounts: ACCOUNTS, adminKey: ADMIN_KEY });
  return http._getAuthConfig(persona).headers;
}

describe('http.as: the persona a request is signed in as', () => {
  test('each-persona-signs-in-with-its-own-credential', () => {
    assert.deepStrictEqual(headersAs('admin'), { 'omega-admin-key': ADMIN_KEY }, 'admin carries the admin key');
    assert.deepStrictEqual(headersAs('user'), { Authorization: 'Bearer b' }, 'user is the basic account');
    assert.deepStrictEqual(headersAs('premium'), { Authorization: 'Bearer p' }, 'a seeded id carries its own key');
    assert.deepStrictEqual(headersAs('none'), {}, 'none carries nothing');
    assert.deepStrictEqual(headersAs('never-seeded'), {}, 'an unseeded id signs in as nobody');
  });
});
