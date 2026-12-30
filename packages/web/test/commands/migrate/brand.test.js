/**
 * migrateTarget inside a brand: the brand root's config/omega.json5 is the one
 * home of the conversion: it merges into the root, an existing root value
 * winning, and the web-only sections land under `targets.<folder name>`. A
 * target's own config/omega.json5 is its override layer: never read or written.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree } = require('@omega.js/web/test');
const JSON5 = require('json5');
const { loadConfig } = require('../../../dist/vendor/config/index.js');
const { migrateTarget } = require('../../../dist/migrate/index.js');
const { convertConfig } = require('../../../dist/migrate/config-convert.js');
const { mergeIntoBrand } = require('../../../dist/migrate/brand-config.js');
const { LEGACY_JEKYLL, LEGACY_UJM, stageLegacyConsumer } = require('../../lib/migrate-fixtures.js');

const ROOT_CONFIG = [
  '{',
  '  // The real brand: every target resolves this id',
  "  brand: { id: 'realbrand', name: 'Real Brand', url: 'https://realbrand.test' },",
  '',
  '  targets: {',
  "    site: { type: 'web' },",
  "    api: { type: 'backend' },",
  '  },',
  '}',
  '',
].join('\n');

/** A brand root carrying ROOT_CONFIG, with the legacy UJM consumer at targets/site. */
function stageBrandSite() {
  const brand = mkTmp('omega-migrate-brand-');
  fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), ROOT_CONFIG);
  fs.mkdirSync(path.join(brand, 'targets', 'api'), { recursive: true });

  const site = path.join(brand, 'targets', 'site');
  fs.renameSync(stageLegacyConsumer(), site);
  return { brand, site, rootFile: path.join(brand, 'config', 'omega.json5'), ownFile: path.join(site, 'config', 'omega.json5') };
}

const readRoot = (brand) => JSON5.parse(fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8'));

describe('migrate-brand', () => {
  test('migrateTarget in a brand: report mode lists the merge into the root, key by key, and writes nothing', () => {
    const { brand, site, rootFile, ownFile } = stageBrandSite();
    const result = migrateTarget(site, { brandRoot: brand, name: 'site' });

    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(result.changed, [], 'report mode changes nothing');
    const due = result.due.join('\n');
    assert.match(due, /^convert src\/_config\.yml \+ config\/ultimate-jekyll-manager\.json into the brand root config\/omega\.json5$/m);
    assert.match(due, /^add socials to the brand root config\/omega\.json5 \(from src\/_config\.yml/m, 'a missing shared section is added');
    assert.match(due, /^add targets\.site\.client to the brand root config\/omega\.json5/m, 'the web-only sections go under the real folder name');
    assert.match(due, /^keep brand\.id = "realbrand" in the brand root config\/omega\.json5 over "sample"/m, 'the root value wins and is named');
    assert.doesNotMatch(due, /targets\.web\b/, 'never a hard-coded web key');
    assert.match(due, /^rewrite the brand root config\/omega\.json5: config-reads/m, 'the config-value rewrite names the root file one way');
    assert.doesNotMatch(due, /\.\.\//, 'never as a path relative to the target');

    assert.strictEqual(fs.readFileSync(rootFile, 'utf8'), ROOT_CONFIG, 'the root config untouched');
    assert.ok(!fs.existsSync(ownFile), 'no target-level config written');
  });

  test('migrateTarget in a brand --execute: the root gains the missing keys and targets.site, the target gets no config', () => {
    const { brand, site, rootFile, ownFile } = stageBrandSite();
    const result = migrateTarget(site, { execute: true, brandRoot: brand, name: 'site' });

    assert.deepStrictEqual(result.errors, []);
    assert.ok(!fs.existsSync(ownFile), 'nothing written under the target');

    const root = readRoot(brand);
    assert.strictEqual(root.brand.id, 'realbrand', 'an existing root value wins');
    assert.strictEqual(root.brand.name, 'Real Brand');
    assert.deepStrictEqual(root.socials, LEGACY_JEKYLL.socials, 'a missing shared section is added');
    assert.strictEqual(root.cloud.config.projectId, 'sample-test');
    assert.strictEqual(root.targets.site.type, 'web');
    assert.strictEqual(root.targets.site.client.auth.enabled, true, 'the web-only client blob lands under targets.site');
    assert.deepStrictEqual(root.targets.site.purgecss, LEGACY_UJM.sass.purgecss);
    assert.strictEqual(root.targets.web, undefined, 'no phantom web target');
    assert.strictEqual(root.targets.api.type, 'backend', 'the other targets survive');
    assert.ok(fs.readFileSync(rootFile, 'utf8').includes('// The real brand: every target resolves this id'), 'the root keeps its comments');

    const changed = result.changed.join('\n');
    assert.match(changed, /^converted src\/_config\.yml \+ config\/ultimate-jekyll-manager\.json into the brand root config\/omega\.json5$/m);
    assert.match(changed, /^added targets\.site\.client to the brand root config\/omega\.json5/m);
    assert.match(result.due.join('\n'), /^kept brand\.id = "realbrand" in the brand root config\/omega\.json5 over "sample"/m, 'a kept key stays a line to confirm');

    const web = loadConfig(site, 'web');
    assert.deepStrictEqual(web.errors, [], 'the merged root loads clean for the site target');
    assert.strictEqual(web.config.brand.id, 'realbrand');
    assert.strictEqual(web.config.client.auth.enabled, true, 'the web-only sections reach the site target');
    assert.strictEqual(loadConfig(path.join(brand, 'targets', 'api'), 'backend').config.brand.id, 'realbrand', 'one brand id on every target');

    const second = migrateTarget(site, { execute: true, brandRoot: brand, name: 'site' });
    assert.deepStrictEqual(second.changed, [], 'a converted target has nothing left to write');
  });

  test('migrateTarget in a brand: a hand-written target-level config is that target\'s override layer, left byte for byte', () => {
    const { brand, site, ownFile } = stageBrandSite();
    const own = "{\n  // Overrides the brand layer for this app only\n  brand: { url: 'https://site-only.test' },\n  socials: { twitter: 'site-handle' },\n}\n";
    fs.writeFileSync(ownFile, own);

    const result = migrateTarget(site, { execute: true, brandRoot: brand, name: 'site' });

    assert.deepStrictEqual(result.errors, []);
    assert.doesNotMatch([...result.due, ...result.changed].join('\n'), /site-only|site-handle/, 'the leg never reads it');
    assert.strictEqual(fs.readFileSync(ownFile, 'utf8'), own, 'the override file survives byte for byte');
    assert.strictEqual(readRoot(brand).socials.twitter, 'sample', 'the conversion still lands in the root');

    const web = loadConfig(site, 'web').config;
    const backend = loadConfig(path.join(brand, 'targets', 'api'), 'backend').config;
    assert.strictEqual(web.socials.twitter, 'site-handle', 'it still overrides for site');
    assert.strictEqual(web.brand.url, 'https://site-only.test');
    assert.strictEqual(backend.socials.twitter, 'sample', 'the backend never sees the site override');
    assert.strictEqual(backend.brand.url, 'https://realbrand.test');
    assert.strictEqual(web.brand.id, 'realbrand', 'and both still resolve one brand id');
  });

  test('migrateTarget in a brand: a converted website with a slot on a page has nothing due', () => {
    const brand = writeTree({
      'config/omega.json5': ROOT_CONFIG,
      'targets/site/src/pages/index.md': [
        '---',
        'layout: blueprint/index',
        'permalink: /',
        '---',
        '{% section "marketing/hero" %}',
        'headline: "Hi"',
        '{% slot demo_html %}<div>x</div>{% endslot %}',
        '{% endsection %}',
      ].join('\n'),
    }, 'omega-migrate-slot-');

    const { due, errors } = migrateTarget(path.join(brand, 'targets', 'site'), { brandRoot: brand, name: 'site' });

    assert.deepStrictEqual({ due, errors }, { due: [], errors: [] });
  });

  test('migrateTarget outside a brand (no brandRoot) still writes its own config/omega.json5', () => {
    const root = stageLegacyConsumer();
    const result = migrateTarget(root, { execute: true });

    assert.match(result.changed.join('\n'), /^converted src\/_config\.yml \+ config\/ultimate-jekyll-manager\.json into config\/omega\.json5$/m);
    const own = JSON5.parse(fs.readFileSync(path.join(root, 'config', 'omega.json5'), 'utf8'));
    assert.strictEqual(own.brand.id, 'sample');
    assert.strictEqual(own.targets.web.type, 'web', 'a standalone project is its own web target');
  });

  test('convertConfig drops an undeclared key inside a list item from that item, every item kept', () => {
    const jekyll = structuredClone(LEGACY_JEKYLL);
    jekyll.seo = { github: { content: [{ name: 'tool', org: 'Acme-Org' }, { name: 'other' }] } };

    const { omega, notes } = convertConfig({ jekyll, ujm: null });

    assert.deepStrictEqual(omega.targets.web.seo.github.content, [{ name: 'tool' }, { name: 'other' }]);
    assert.ok(notes.includes('`targets.web.seo.github.content[0].org` dropped: no omega.json5 key reads it; carry the setting by hand if it still matters'), notes.join(' | '));
  });

  for (const [named, fileOf] of [
    ['the target\'s old config', ({ site }) => path.join(site, 'config', 'ultimate-jekyll-manager.json')],
    ['the target\'s old site config', ({ site }) => path.join(site, 'src', '_config.yml')],
    ['the brand root\'s config', ({ rootFile }) => rootFile],
  ]) {
    test(`migrateTarget names the file a typo is in: ${named}`, () => {
      const staged = stageBrandSite();
      const file = fileOf(staged);
      fs.writeFileSync(file, 'brand: { name: ');

      assert.throws(() => migrateTarget(staged.site, { brandRoot: staged.brand, name: 'site' }), ({ message }) => message.includes(file));
    });
  }

  test('mergeIntoBrand refuses a shared path inside a list item by name, since part of an item cannot move under the target', () => {
    const { rootFile } = stageBrandSite();
    const converted = { brand: { id: 'realbrand', name: 'Real Brand' }, seo: { github: { content: [{ name: 'tool', org: 'Acme-Org' }] } }, targets: { site: { type: 'web' } } };

    assert.throws(() => mergeIntoBrand(rootFile, { name: 'site', converted, execute: false }), { message: /^seo\.github\.content\[0\]\.org sits inside a list item/ });
  });
});
