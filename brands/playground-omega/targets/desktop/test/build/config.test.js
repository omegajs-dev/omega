/**
 * Build-layer test: this project's own config/omega.json5 resolves to the
 * identity the desktop app ships with.
 *
 * @omega.js/desktop's corpus proves the RESOLVER; no framework test can know what
 * THIS brand declares, and each declaration below is load-bearing at build time:
 * the brand id names the app, the product name is stamped into the window title,
 * the tray and every artifact filename, `releases` opts the download links in, and
 * the two derived repos address where a release is published and dispatched from.
 * A silent edit that renamed the brand or dropped `releases` would still build a
 * green app, so the expected values are hard-coded, never read from the config.
 */

const build = require('@omega.js/desktop/build');
const { sourceRepo, releasesRepo } = require('@omega.js/desktop/config');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('omega.json5: the playground desktop identity', () => {
  const step = steps();

  test('resolves this brand and the product name the app is built under', step(() => {
    const config = build.getConfig();

    assert.strictEqual(config.brand.id, 'playground');
    // Not declared under targets.desktop.app, so derived from brand.name.
    assert.strictEqual(config.app.productName, 'OMEGA Playground');
  }));

  test('the desktop target is enabled and opts into release downloads', step(() => {
    const config = build.getConfig();

    // Key presence under `targets` IS the enable switch.
    assert.strictEqual(typeof config.targets.desktop, 'object');
    // Download links are opt-in, and the playground keeps the block to
    // exercise the derivation the two repo assertions below cover.
    assert.strictEqual(typeof config.releases, 'object');
  }));

  test('derives the releases repo and the source repo this target publishes to', step(() => {
    const config = build.getConfig();

    // No repo NAME is ever configured: the one `repo.owner` block plus
    // brand.id derive `<brand.id>-releases`, the address every release verb
    // uses and the feed a shipped app polls.
    assert.strictEqual(releasesRepo(config).name, 'playground-releases');
    assert.strictEqual(releasesRepo(config).slug, 'Omega-JS-Stack/playground-releases');

    // And `<brand.id>-omega` is the SOURCE repo: where the workflows live
    // and where a release dispatch is sent.
    assert.strictEqual(sourceRepo(config).slug, 'Omega-JS-Stack/playground-omega');
  }));
});
