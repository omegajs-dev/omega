/**
 * Test: GET /test/redirect
 * The route reflects `settings.url` into ctx.redirect(), so it may only ever
 * take a RELATIVE path: an absolute one would make it an open redirect at
 * whatever URL the backend is served from (#238).
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Redirect route (relative paths only)', () => {
  test('relative-path-redirects', async () => {
    const { http } = await emulator();
    // /omega/health is a GET route on this same backend, so following
    // the redirect lands on its payload: proof the redirect really fired.
    const response = await http.get('omega/test/redirect', {
      url: '/omega/health',
    });

    assertSuccess(response, 'A relative path should still redirect');
    assert.strictEqual(response.data.status, 'healthy', 'The redirect landed on the health route');
  });

  test('absolute-url-refused', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/test/redirect', {
      url: 'https://evil.example.com',
    });

    assertError(response, 400, 'An absolute URL must be refused, not followed');
  });

  test('protocol-relative-url-refused', async () => {
    const { http } = await emulator();
    // `//host` and `/\host` are absolute to a browser even though they
    // start with a slash.
    for (const url of ['//evil.example.com', '/\\evil.example.com']) {
      const response = await http.get('omega/test/redirect', { url });

      assertError(response, 400, `${url} must be refused, not followed`);
    }
  });

  test('scheme-refused', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/test/redirect', {
      url: 'javascript:alert(1)',
    });

    assertError(response, 400, 'A scheme of any kind must be refused');
  });
});
