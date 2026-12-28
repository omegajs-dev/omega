/**
 * Test: GET /omega/verts/redirect — fail-closed click redirect
 *
 * Uses native fetch with redirect: 'manual' to assert the 302 Location.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');
describe('Verts redirect route (fail-closed)', () => {
  const step = steps();

  test('redirects-to-stored-link-with-utm', step(async () => {
    const { firestore, config } = await emulator();
    await firestore.set('verts/redirect-a', {
      id: 'redirect-a',
      enabled: true,
      title: 'Redirect Vert',
      link: 'https://shop.example/product?ref=house',
      weight: 1,
    });

    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-a&parent=site.example&brand=site-brand`, { redirect: 'manual' });

    assert.strictEqual(response.status, 302, 'Redirect should 302');

    const location = new URL(response.headers.get('location'));

    assert.strictEqual(location.origin + location.pathname, 'https://shop.example/product', 'Location should be the STORED link');
    assert.strictEqual(location.searchParams.get('ref'), 'house', 'Existing query params should survive');
    assert.strictEqual(location.searchParams.get('utm_source'), 'site-brand', 'utm_source should be the host brand id');
    assert.strictEqual(location.searchParams.get('utm_medium'), 'omega-vert', 'utm_medium should be omega-vert');
    assert.strictEqual(location.searchParams.get('utm_campaign'), 'redirect-a', 'utm_campaign should be the vert id');
  }));

  test('no-brand-falls-back-to-the-parent-host', step(async () => {
    const { config } = await emulator();
    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-a&parent=site.example`, { redirect: 'manual' });

    assert.strictEqual(response.status, 302, 'Redirect should 302');

    const location = new URL(response.headers.get('location'));

    assert.strictEqual(location.searchParams.get('utm_source'), 'site.example', 'utm_source should fall back to the parent host');
  }));

  test('no-brand-and-no-parent-omits-utm-source', step(async () => {
    const { config } = await emulator();
    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-a`, { redirect: 'manual' });

    assert.strictEqual(response.status, 302, 'Redirect should 302');

    const location = new URL(response.headers.get('location'));

    assert.strictEqual(location.searchParams.get('utm_source'), null, 'utm_source should be absent without a brand id or a parent');
    assert.strictEqual(location.searchParams.get('utm_medium'), 'omega-vert', 'utm_medium should still be omega-vert');
  }));

  test('unknown-id-returns-404', step(async () => {
    const { config } = await emulator();

    // One with a slash names a document below another, or none at all
    for (const id of ['does-not-exist', 'redirect-a/below', 'redirect-a/below/another']) {
      const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=${id}`, { redirect: 'manual' });

      assert.strictEqual(response.status, 404, `${id} should 404`);
    }
  }));

  test('missing-id-returns-400', step(async () => {
    const { config } = await emulator();
    const response = await fetch(`${config.apiUrl}/omega/verts/redirect`, { redirect: 'manual' });

    assert.strictEqual(response.status, 400, 'Missing id should fail schema validation with 400');
  }));

  test('caller-supplied-url-is-ignored', step(async () => {
    const { config } = await emulator();
    // A url param must NEVER influence the destination: fail closed
    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-a&url=${encodeURIComponent('https://evil.example/phish')}`, { redirect: 'manual' });

    assert.strictEqual(response.status, 302, 'Redirect should 302');

    const location = new URL(response.headers.get('location'));

    assert.strictEqual(location.hostname, 'shop.example', 'Location must be the stored link host, never the caller URL');
    assert.ok(!response.headers.get('location').includes('evil.example'), 'Caller-supplied URL must be ignored');
  }));

  test('vert-with-invalid-link-fails-closed', step(async () => {
    const { firestore, config } = await emulator();
    await firestore.set('verts/redirect-bad-link', {
      id: 'redirect-bad-link',
      enabled: true,
      title: 'Bad Link',
      link: 'javascript:alert(1)',
      weight: 1,
    });

    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-bad-link`, { redirect: 'manual' });

    assert.strictEqual(response.status, 404, 'A non-http(s) stored link should fail closed with 404');
  }));

  test('disabled-vert-still-redirects-to-its-own-link', step(async () => {
    const { firestore, config } = await emulator();
    // Clicks on a just-disabled vert must still resolve, and to only
    // ITS stored link
    await firestore.set('verts/redirect-disabled', {
      id: 'redirect-disabled',
      enabled: false,
      title: 'Disabled Vert',
      link: 'https://disabled-shop.example/item',
      weight: 1,
    });

    const response = await fetch(`${config.apiUrl}/omega/verts/redirect?id=redirect-disabled`, { redirect: 'manual' });

    assert.strictEqual(response.status, 302, 'Disabled vert should still redirect (stored link only)');

    const location = new URL(response.headers.get('location'));

    assert.strictEqual(location.hostname, 'disabled-shop.example', 'Location should be the disabled vert\'s stored link');
  }));
});
