/**
 * Test: routes/admin/posts/images.applyImageCDNParams, what the admin/posts route
 * asks of a picture host that can send a picture smaller.
 *
 * Contract:
 *   - Unsplash gets w and q, Pexels w and auto, at the largest side and the quality
 *     a photo is saved with.
 *   - A param already in the address stays, and every other host is left untouched.
 */
const images = require('../../../../../dist/omega/routes/admin/posts/images.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { applyImageCDNParams } = images;

describe('routes/admin/posts/images.applyImageCDNParams', () => {
  test('unsplash-gets-w-and-q-params', async () => {
    const out = new URL(applyImageCDNParams('https://images.unsplash.com/photo-123'));
    assert.strictEqual(out.searchParams.get('w'), '2048', 'w param should be the largest side');
    assert.strictEqual(out.searchParams.get('q'), '80', 'q param should be the quality');
  });

  test('pexels-gets-w-and-auto-params', async () => {
    const out = new URL(applyImageCDNParams('https://images.pexels.com/photos/416405/pexels-photo-416405.jpeg'));
    assert.strictEqual(out.searchParams.get('w'), '2048', 'w param should be the largest side');
    assert.strictEqual(out.searchParams.get('auto'), 'compress', 'auto=compress should be set');
  });

  test('existing-params-are-not-clobbered', async () => {
    const out = new URL(applyImageCDNParams('https://images.pexels.com/photos/1/a.jpeg?w=800'));
    assert.strictEqual(out.searchParams.get('w'), '800', 'an existing w param should be preserved');
  });

  test('other-hosts-untouched', async () => {
    const src = 'https://cdn.pixabay.com/photo/2024/01/01/example.jpg';
    assert.strictEqual(applyImageCDNParams(src), src, 'hosts without CDN param support should pass through unchanged');
  });
});
