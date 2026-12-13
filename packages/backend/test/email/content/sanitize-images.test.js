/**
 * sanitizeImagesForEmail test — brand.images stores SITE-RELATIVE paths (the
 * website absolutizes per environment); email clients can only fetch public
 * URLs, so the sanitizer must join relatives against brand.url AND keep the
 * svg→png email-client conversion.
 *
 * Plain-node unit test (no emulator, no network).
 */
const { sanitizeImagesForEmail } = require('../../../dist/omega/libraries/email/constants.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('Email image sanitization (brand.images → email-safe URLs)', () => {
  test('relative path joins brand.url (trailing slash collapsed)', () => {
    const out = sanitizeImagesForEmail(
      { brandmark: '/assets/images/brand/brandmark.png' },
      'https://playground.omegajs.dev/'
    );
    assert.strictEqual(out.brandmark, 'https://playground.omegajs.dev/assets/images/brand/brandmark.png');
  });

  test('full URL passes through untouched', () => {
    const out = sanitizeImagesForEmail({ social: 'https://cdn.example.com/social.png' }, 'https://x.dev');
    assert.strictEqual(out.social, 'https://cdn.example.com/social.png');
  });

  test('svg → png conversion still applies, then absolutizes', () => {
    const out = sanitizeImagesForEmail({ brandmark: '/assets/brand/logo-x.svg' }, 'https://x.dev');
    assert.strictEqual(out.brandmark, 'https://x.dev/assets/brand/logo-1024.png');
  });

  test('relative path without brand.url stays relative (nothing to join)', () => {
    const out = sanitizeImagesForEmail({ brandmark: '/mark.png' }, undefined);
    assert.strictEqual(out.brandmark, '/mark.png');
  });

  test('non-string values survive untouched', () => {
    const out = sanitizeImagesForEmail({ brandmark: null, social: 42 }, 'https://x.dev');
    assert.strictEqual(out.brandmark, null);
    assert.strictEqual(out.social, 42);
  });
});
