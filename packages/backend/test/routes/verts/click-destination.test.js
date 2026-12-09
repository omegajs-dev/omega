/**
 * Test: the redirect route's click destination (pure logic)
 *
 * buildClickDestination is the redirect route's whole URL story: a vert's
 * STORED link, tagged with the vert UTM set through the ONE tagger both lanes
 * share (@omega.js/client's `modules/vert-document.js`). Pure function —
 * called directly per the no-mock doctrine's only exception.
 */
const { buildClickDestination } = require('../../../dist/omega/routes/verts/utils.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('Verts click destination (UTM tagging)', () => {
  test('tags-the-stored-link-with-the-vert-utm-set', async () => {
    const destination = new URL(await buildClickDestination({
      id: 'vert-a',
      link: 'https://shop.example/product',
    }, 'site.example', 'site-brand'));

    assert.strictEqual(destination.origin + destination.pathname, 'https://shop.example/product', 'Destination should be the stored link');
    assert.strictEqual(destination.searchParams.get('utm_source'), 'site-brand', 'utm_source should be the host brand id');
    assert.strictEqual(destination.searchParams.get('utm_medium'), 'omega-vert', 'utm_medium should be omega-vert');
    assert.strictEqual(destination.searchParams.get('utm_campaign'), 'vert-a', 'utm_campaign should be the vert id');
  });

  test('falls-back-to-the-parent-host-without-a-brand-id', async () => {
    const destination = new URL(await buildClickDestination({
      id: 'vert-a',
      link: 'https://shop.example/product',
    }, 'site.example'));

    assert.strictEqual(destination.searchParams.get('utm_source'), 'site.example', 'utm_source should fall back to the parent host');
    assert.strictEqual(destination.searchParams.get('utm_campaign'), 'vert-a', 'utm_campaign should still be the vert id');
  });

  test('preserves-advertiser-params-and-never-double-appends', async () => {
    const destination = new URL(await buildClickDestination({
      id: 'vert-a',
      link: 'https://shop.example/product?ref=house&utm_source=partner&utm_medium=email',
    }, 'site.example', 'site-brand'));

    assert.strictEqual(destination.searchParams.get('ref'), 'house', 'Existing query params should survive');
    assert.strictEqual(destination.searchParams.get('utm_source'), 'partner', 'The advertiser utm_source should win');
    assert.strictEqual(destination.searchParams.get('utm_medium'), 'email', 'The advertiser utm_medium should win');
    assert.strictEqual(destination.searchParams.getAll('utm_source').length, 1, 'utm_source should appear once');
    assert.strictEqual(destination.searchParams.get('utm_campaign'), 'vert-a', 'The missing key should still be filled');
  });

  test('no-brand-and-no-parent-omits-utm-source', async () => {
    const destination = new URL(await buildClickDestination({
      id: 'vert-a',
      link: 'https://shop.example/product',
    }, '', ''));

    assert.strictEqual(destination.searchParams.get('utm_source'), null, 'utm_source should be absent without a brand id or a parent');
    assert.strictEqual(destination.searchParams.get('utm_medium'), 'omega-vert', 'utm_medium should still be set');
    assert.strictEqual(destination.searchParams.get('utm_campaign'), 'vert-a', 'utm_campaign should still be the vert id');
  });
});
