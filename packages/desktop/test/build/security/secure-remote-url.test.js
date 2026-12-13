// Build-layer unit tests for utils/secure-remote-url.js: the transport gate
// shared by lib/remote-scripts.js and lib/remote-config.js.

const { isSecureRemoteUrl } = require('../../../dist/utils/secure-remote-url.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('secure-remote-url (build)', () => {
  const step = steps();

  test('https URLs pass', step(() => {
    assert.strictEqual(isSecureRemoteUrl('https://brand.example/data/scripts/main.js'), true);
  }));

  test('http URLs fail on non-loopback hosts', step(() => {
    assert.strictEqual(isSecureRemoteUrl('http://brand.example/data/scripts/main.js'), false);
  }));

  test('http loopback allowed for dev (localhost, 127.0.0.1, ::1)', step(() => {
    assert.strictEqual(isSecureRemoteUrl('http://localhost:4000/main.js'), true);
    assert.strictEqual(isSecureRemoteUrl('http://127.0.0.1/main.js'), true);
    assert.strictEqual(isSecureRemoteUrl('http://[::1]:4000/main.js'), true);
  }));

  test('non-http(s) schemes and unparseable URLs fail closed', step(() => {
    assert.strictEqual(isSecureRemoteUrl('file:///etc/hosts'), false);
    assert.strictEqual(isSecureRemoteUrl('ftp://brand.example/x'), false);
    assert.strictEqual(isSecureRemoteUrl('not a url'), false);
    assert.strictEqual(isSecureRemoteUrl(''), false);
  }));
});
