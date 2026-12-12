/**
 * Boot-layer test: the packaged manifest grants what the notes feature uses,
 * and the content script is confined to the brand's own site.
 *
 * src/manifest.json writes the content-script match as the brand.url config
 * token, so this reads the compiled manifest of the extension Chromium loaded:
 * the token must have resolved to the brand origin. brand.url must stay a bare
 * origin for the resolved match to cover the whole site.
 */
const assert = require('node:assert/strict');
const build = require('@omega.js/extension/build');
const { describe, test, extension } = require('@omega.js/extension/test');

describe('manifest: the notes permissions and the brand-only content script (packaged)', () => {
  test('the content script matches the brand origin and nothing else', async () => {
    const { manifest } = await extension();
    const origin = new URL(build.getConfig().brand.url).origin;
    const scripts = manifest.content_scripts;

    assert.strictEqual(scripts.length, 1);
    assert.deepStrictEqual(scripts[0].matches, [`${origin}/*`]);
    assert.strictEqual(build.getConfig().brand.url, origin);
    assert.deepStrictEqual(scripts[0].js, ['assets/js/components/content.bundle.js']);
  });

  test('the permissions the notes surfaces need are declared', async () => {
    const { manifest: { permissions } } = await extension();

    for (const permission of ['tabs', 'storage', 'offscreen', 'sidePanel']) {
      assert.ok(permissions.includes(permission), permission);
    }
  });
});
