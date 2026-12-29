/**
 * Test: routes/admin/posts/deduplicate-image-alts
 * Unit tests for the alt-text dedup helper used by the admin/posts route.
 * Contract:
 *   - Header images are never modified.
 *   - Two images with the same alt AND different URLs, the header one of them or not:
 *     the second's alt is suffixed with " (2)" (and " (3)" for the third, etc.)
 *     and the body is rewritten to match.
 *   - Two non-header images with the same alt AND the same URL:
 *     the second reuses the first's (possibly already-suffixed) alt: no change.
 *   - Images with distinct alts are untouched.
 */
const deduplicateImageAlts = require('../../../../../dist/omega/routes/admin/posts/deduplicate-image-alts');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('routes/admin/posts/deduplicate-image-alts', () => {
  // ─── Happy path: no collisions ───
  test('distinct-alts-are-untouched', async () => {
    const images = [
      { src: 'https://a.com/1.jpg', alt: 'Cat', header: false },
      { src: 'https://a.com/2.jpg', alt: 'Dog', header: false },
    ];
    const body = '![Cat](https://a.com/1.jpg)\n\n![Dog](https://a.com/2.jpg)';
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, 'Cat', 'First image alt unchanged');
    assert.strictEqual(result.images[1].alt, 'Dog', 'Second image alt unchanged');
    assert.strictEqual(result.body, body, 'Body is unchanged when no collisions');
  });

  // ─── The bug: same alt, different URLs ───
  test('same-alt-different-urls-suffixes-second', async () => {
    const sharedAlt = '62f9b399-92c2-40c2-8ec4-e05b54077aaa';
    const images = [
      { src: 'https://a.com/1.jpg', alt: sharedAlt, header: false },
      { src: 'https://a.com/2.jpg', alt: sharedAlt, header: false },
    ];
    const body = `![${sharedAlt}](https://a.com/1.jpg)\n\nsome text\n\n![${sharedAlt}](https://a.com/2.jpg)`;
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, sharedAlt, 'First image keeps original alt');
    assert.strictEqual(result.images[1].alt, `${sharedAlt} (2)`, 'Second image alt is suffixed with " (2)"');
    assert.ok(result.body.includes(`![${sharedAlt}](https://a.com/1.jpg)`), 'Body still contains the first image with original alt');
    assert.ok(result.body.includes(`![${sharedAlt} (2)](https://a.com/2.jpg)`), 'Body contains the second image with suffixed alt');
  });

  test('three-images-same-alt-different-urls-counts-up', async () => {
    const sharedAlt = 'Logo';
    const images = [
      { src: 'https://a.com/1.jpg', alt: sharedAlt, header: false },
      { src: 'https://a.com/2.jpg', alt: sharedAlt, header: false },
      { src: 'https://a.com/3.jpg', alt: sharedAlt, header: false },
    ];
    const body = `![${sharedAlt}](https://a.com/1.jpg)\n![${sharedAlt}](https://a.com/2.jpg)\n![${sharedAlt}](https://a.com/3.jpg)`;
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, 'Logo');
    assert.strictEqual(result.images[1].alt, 'Logo (2)');
    assert.strictEqual(result.images[2].alt, 'Logo (3)');
    assert.ok(result.body.includes('![Logo](https://a.com/1.jpg)'));
    assert.ok(result.body.includes('![Logo (2)](https://a.com/2.jpg)'));
    assert.ok(result.body.includes('![Logo (3)](https://a.com/3.jpg)'));
  });

  // ─── Same alt, SAME URL: legitimate duplicate, no change ───
  test('same-alt-same-url-is-not-a-collision', async () => {
    const sharedAlt = 'Logo';
    const sharedUrl = 'https://a.com/logo.jpg';
    const images = [
      { src: sharedUrl, alt: sharedAlt, header: false },
      { src: sharedUrl, alt: sharedAlt, header: false },
    ];
    const body = `![${sharedAlt}](${sharedUrl})\n\n![${sharedAlt}](${sharedUrl})`;
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, sharedAlt, 'First image alt unchanged');
    assert.strictEqual(result.images[1].alt, sharedAlt, 'Second image alt unchanged (same URL)');
    assert.strictEqual(result.body, body, 'Body unchanged when URLs match');
  });

  // ─── The header keeps its name, which no other picture may take ───
  test('header-image-keeps-its-alt-and-a-body-image-that-shares-it-is-suffixed', async () => {
    const sharedAlt = 'banner';
    const images = [
      { src: 'https://a.com/header.jpg', alt: sharedAlt, header: true },
      { src: 'https://a.com/body.jpg', alt: sharedAlt, header: false },
    ];
    const body = `![${sharedAlt}](https://a.com/body.jpg)`;
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, sharedAlt, 'Header image alt unchanged');
    assert.strictEqual(result.images[1].alt, `${sharedAlt} (2)`, 'Body image alt is suffixed: its file would stand in the place of the header\'s');
    assert.strictEqual(result.body, `![${sharedAlt} (2)](https://a.com/body.jpg)`);
  });

  // ─── Mixed scenarios ───
  test('mixed-A-B-A-C-only-C-collides-with-A-once', async () => {
    // Pattern: A, B, A (same URL as first A), C (different URL, same alt as A)
    // Expected: A and A reuse, C gets " (2)" suffix because its alt collides with A.
    const altA = 'Shared';
    const altB = 'Other';
    const urlA = 'https://a.com/a.jpg';
    const urlB = 'https://a.com/b.jpg';
    const urlC = 'https://a.com/c.jpg';

    const images = [
      { src: urlA, alt: altA, header: false },
      { src: urlB, alt: altB, header: false },
      { src: urlA, alt: altA, header: false }, // Same URL as image 1: legit duplicate
      { src: urlC, alt: altA, header: false }, // Different URL, same alt: collision
    ];
    const body = `![${altA}](${urlA})\n![${altB}](${urlB})\n![${altA}](${urlA})\n![${altA}](${urlC})`;
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, altA, 'Image 1 unchanged');
    assert.strictEqual(result.images[1].alt, altB, 'Image 2 (different alt) unchanged');
    assert.strictEqual(result.images[2].alt, altA, 'Image 3 (same URL as 1) unchanged');
    assert.strictEqual(result.images[3].alt, `${altA} (2)`, 'Image 4 (different URL, same alt) gets " (2)"');
    assert.ok(result.body.includes(`![${altA} (2)](${urlC})`), 'Body has the C image with suffixed alt');
  });

  // ─── Edge cases ───
  test('empty-images-array-returns-empty', async () => {
    const result = deduplicateImageAlts([], 'some body');
    assert.deepStrictEqual(result.images, [], 'images is empty');
    assert.strictEqual(result.body, 'some body', 'body unchanged');
  });

  test('no-collisions-among-different-alts', async () => {
    const images = [
      { src: 'https://a.com/1.jpg', alt: 'A', header: false },
      { src: 'https://a.com/2.jpg', alt: 'B', header: false },
      { src: 'https://a.com/3.jpg', alt: 'C', header: false },
    ];
    const body = '![A](https://a.com/1.jpg)\n![B](https://a.com/2.jpg)\n![C](https://a.com/3.jpg)';
    const result = deduplicateImageAlts(images, body);

    assert.strictEqual(result.images[0].alt, 'A');
    assert.strictEqual(result.images[1].alt, 'B');
    assert.strictEqual(result.images[2].alt, 'C');
    assert.strictEqual(result.body, body, 'Body unchanged');
  });
});
