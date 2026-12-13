/**
 * Client source pins: behavior that needs a booted Firebase/Sentry SDK to
 * exercise, so these read the source shapes it depends on. The behavioral
 * coverage lives in the cross-stack e2e.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const fs = require('fs');
const path = require('path');
const { createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

const MODULES = path.join(__dirname, '..', '..', 'src', 'modules');
const read = (name) => fs.readFileSync(path.join(MODULES, name), 'utf8');

describe('client source pins', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  test('sentry beforeSend never derefs config.page and reads the auth storage paths auth actually writes', async () => {
    await beforeEachHook();
    const source = read('sentry.js');
    assert.ok(!source.includes('config.page.startTime'), 'the config.page.startTime deref is gone — nothing ever writes config.page');
    // auth stores { user, denied } with the User serialized to its stored
    // document, so identity sits under the document's `auth` branch
    assert.ok(source.includes("get('auth.user.auth.email'"), 'user email comes from the auth storage key');
    assert.ok(source.includes("get('auth.user.auth.uid'"), 'uid comes from the auth storage key');
    assert.ok(!source.includes("get('user.auth."), 'legacy user.auth.* paths are gone');
  });

  test('auth.listen guards on the same condition initialize() boots Firebase with', async () => {
    await beforeEachHook();
    const source = read('auth.js');
    assert.ok(source.includes('_resolveFirebaseConfig()?.apiKey'), 'listen() must not proceed when Firebase cannot boot');
  });

  test('firestore onSnapshot closures are cancellation-safe in both implementations', async () => {
    await beforeEachHook();
    const source = read('firestore.js');
    const cancelledDecls = source.match(/let cancelled = false;/g) || [];
    assert.strictEqual(cancelledDecls.length, 2, 'doc AND query onSnapshot carry the cancellation flag');
    assert.ok(!source.includes('let unsubscribe = function () {};'), 'the undetachable placeholder-noop pattern is gone');
  });

  test('account-fetch failures reach Sentry from the catch that actually sees them', async () => {
    await beforeEachHook();
    const source = read('auth.js');
    const catchBlock = source.slice(source.indexOf('Get account data error'));
    assert.ok(catchBlock.slice(0, 400).includes('captureException'), 'capture lives in _getAccountData\'s own catch');
  });
});
