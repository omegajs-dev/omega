/**
 * Test: routes/admin/users/disable
 * POST /admin/users/disable — auth-level disable/enable with refresh-token
 * revocation on disable. Read back through GET /admin/users/list (the auth
 * join carries the disabled flag). The round-trip re-enables the persona so
 * the fixture is left exactly how it was found.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('routes/admin/users/disable', () => {
  test('disable-round-trip-via-auth-join', async () => {
    const { http, accounts } = await emulator();
    const uid = accounts.refunded.uid;

    // Disable
    const disable = await http.as('admin').post('omega/admin/users/disable', { uid });
    assertSuccess(disable, 'disable responds');
    assert.strictEqual(disable.data.disabled, true, 'response reflects disabled');

    // Read back through the list route's auth join
    const listDisabled = await http.as('admin').get('omega/admin/users/list', { search: uid });
    assertSuccess(listDisabled, 'list responds');
    assert.strictEqual(listDisabled.data.users.length, 1, 'uid search finds the user');
    assert.strictEqual(listDisabled.data.users[0].auth.disabled, true, 'auth join shows disabled');

    // Re-enable (leave the persona how we found it)
    const enable = await http.as('admin').post('omega/admin/users/disable', { uid, disabled: false });
    assertSuccess(enable, 'enable responds');
    assert.strictEqual(enable.data.disabled, false, 'response reflects enabled');

    const listEnabled = await http.as('admin').get('omega/admin/users/list', { search: uid });
    assert.strictEqual(listEnabled.data.users[0].auth.disabled, false, 'auth join shows enabled again');
  });

  test('self-disable-blocked', async () => {
    const { http, accounts } = await emulator();
    // Authenticate AS the admin user (private key): .as('admin') is the
    // admin KEY, which carries no uid for the self-guard to match
    const response = await http.withPrivateKey(accounts.admin.privateKey).post('omega/admin/users/disable', { uid: accounts.admin.uid });

    assertError(response, 400, 'self-disable is refused');
  });

  test('unknown-uid-404s', async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/admin/users/disable', { uid: 'no-such-user-omega-test' });

    assertError(response, 404, 'unknown uid 404s');
  });
});
