/**
 * Test: routes/admin/posts/images.formatImageDownloadError, the readable
 * image-download error messages of the admin/posts route.
 * * Contract:
 *   - Raw HTML error bodies (CDN 404 pages) are stripped to their text, so
 *     consumers surface "Could not download image (<url>): 404", not markup.
 *   - The failing image URL is always included, naming WHICH image broke.
 *   - Long reasons are truncated; empty reasons fall back to "unknown error".
 */
const images = require('../../../../../dist/omega/routes/admin/posts/images.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { formatImageDownloadError } = images;

const SRC = 'https://images.unsplash.com/photos/ux-prism-qv5lQ4DwOS8';

describe('routes/admin/posts/images.formatImageDownloadError', () => {
  test('strips-html-404-body', async () => {
    // The exact CDN response body from a real failed sponsorship publish
    const err = new Error('<html><body>404</body></html>');

    assert.strictEqual(formatImageDownloadError(SRC, err), `Could not download image (${SRC}): 404`, 'HTML tags are stripped, the status text and image URL survive');
  });

  test('plain-message-passes-through', async () => {
    assert.strictEqual(formatImageDownloadError(SRC, new Error('socket hang up')), `Could not download image (${SRC}): socket hang up`, 'Plain reasons are included as-is');
  });

  test('truncates-long-reasons', async () => {
    const result = formatImageDownloadError(SRC, new Error('x'.repeat(500)));

    assert.ok(result.endsWith('...'), 'Truncated reasons end with an ellipsis');
    assert.ok(result.length < 300, 'Reason is capped well below the raw length');
  });

  test('empty-reason-falls-back', async () => {
    assert.strictEqual(formatImageDownloadError(SRC, new Error('<html></html>')), `Could not download image (${SRC}): unknown error`, 'Tag-only bodies fall back to a generic reason');
    assert.strictEqual(formatImageDownloadError(SRC, new Error('')), `Could not download image (${SRC}): unknown error`, 'Empty messages fall back to a generic reason (not the stringified "Error")');
  });

  test('handles-non-error-values', async () => {
    assert.strictEqual(formatImageDownloadError(SRC, 'ECONNRESET'), `Could not download image (${SRC}): ECONNRESET`, 'Plain string rejections are handled');
  });
});
