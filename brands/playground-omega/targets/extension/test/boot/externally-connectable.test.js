/**
 * Boot test: the packaged extension can be messaged by YOUR site.
 *
 * `externally_connectable.matches` is baked at package time from `brand.url` (plus the
 * local dev origin in a dev build). This asserts the real, built manifest of the
 * extension Chromium just loaded, and skips on a target not built yet.
 * Declaring `externally_connectable` in `src/manifest.json` replaces the default
 * outright: edit this test to match the origins you declared. With an empty `matches`
 * no site may message the extension, and this asserts nothing.
 */

const assert = require('node:assert/strict');
const { describe, test, extension } = require('@omega.js/extension/test');

describe('the packaged manifest lets the brand site message the extension', () => {
  test('externally_connectable.matches carries the brand origin', async () => {
    const { manifest } = await extension();
    const build = require('@omega.js/extension/build');
    const brandUrl = build.getConfig().brand?.url;

    // Nothing to assert until the brand declares its own site
    if (!brandUrl) return;

    const connectable = manifest.externally_connectable;
    const matches = connectable?.matches || [];

    // The build ships the key with no origin only where `src/manifest.json` wrote it so
    if (connectable && matches.length === 0) return;

    const origin = `${new URL(brandUrl).origin}/*`;
    assert.ok(matches.includes(origin), `expected ${JSON.stringify(matches)} to include ${JSON.stringify(origin)}`);
  });
});
