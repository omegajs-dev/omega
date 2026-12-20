/**
 * layers.js — the SSG-agnostic core of the theme system: first-layer-wins
 * union collection, and the theme layer chain (consumer-local themes beat
 * packaged ones, the base layer stays last in every chain).
 *
 * tiers.test.js proves this through the real theme tree; this suite pins the
 * resolution RULES against synthetic layer dirs, where the tie-breaks and the
 * missing-layer tolerance are directly visible, and pins the lane table
 * `layerRoots` reads, the one source of every ordered list of layer roots.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/web/test');

const { activeThemeOf, collectLayered, layerRoots, resolveThemeLayers } = require('../../dist/layers.js');
const { buildWith, miniData } = require('../lib/build.js');

// Build a fixture tree ({ 'relative/path': contents }) and return its root.
function fixture(files) {
  return writeTree(files, 'omega-web-layers-');
}

describe('layers', () => {
  test('the FIRST layer that carries a path wins; later layers fill the gaps', () => {
    const root = fixture({
      'active/head.liquid': 'active head',
      'active/nested/hero.liquid': 'active hero',
      'base/head.liquid': 'base head',
      'base/foot.liquid': 'base foot',
      'core/foot.liquid': 'core foot',
      'core/meta.liquid': 'core meta',
    });

    const winners = collectLayered([
      path.join(root, 'active'),
      path.join(root, 'base'),
      path.join(root, 'core'),
    ]);

    assert.deepStrictEqual([...winners.keys()].sort(), [
      'foot.liquid',
      'head.liquid',
      'meta.liquid',
      path.join('nested', 'hero.liquid'),
    ]);
    assert.strictEqual(winners.get('head.liquid'), path.join(root, 'active', 'head.liquid'));
    assert.strictEqual(winners.get('foot.liquid'), path.join(root, 'base', 'foot.liquid'));
    assert.strictEqual(winners.get('meta.liquid'), path.join(root, 'core', 'meta.liquid'));
  });

  test('missing layer dirs are skipped, never a crash', () => {
    const root = fixture({ 'core/head.liquid': 'core head' });

    const winners = collectLayered([
      path.join(root, 'does-not-exist'),
      path.join(root, 'core'),
      path.join(root, 'also-missing'),
    ]);

    assert.deepStrictEqual([...winners.keys()], ['head.liquid']);
    assert.deepStrictEqual(collectLayered([]).size, 0);
  });

  test('directories never enter the union: only files do', () => {
    const root = fixture({ 'core/nested/deep/page.liquid': 'x' });

    const winners = collectLayered([path.join(root, 'core')]);

    assert.deepStrictEqual([...winners.keys()], [path.join('nested', 'deep', 'page.liquid')]);
  });

  test('the filter applies to the RELATIVE path, before the win is recorded', () => {
    const root = fixture({
      'active/page.liquid': 'active',
      'active/page.md': 'active md',
      'base/page.liquid': 'base',
      'base/other.md': 'base md',
    });

    const winners = collectLayered(
      [path.join(root, 'active'), path.join(root, 'base')],
      /\.md$/,
    );

    assert.deepStrictEqual([...winners.keys()].sort(), ['other.md', 'page.md']);
    assert.strictEqual(winners.get('page.md'), path.join(root, 'active', 'page.md'));
  });

  test('a theme chain is the active theme then the base layer', () => {
    const root = fixture({
      'themes/newsflash/main.scss': '',
      'themes/base/main.scss': '',
    });
    const themesDir = path.join(root, 'themes');

    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'newsflash', themesDir }), [path.join(themesDir, 'newsflash'), path.join(themesDir, 'base')]);
  });

  test('classy is the default skin and rides over base like every theme', () => {
    const root = fixture({
      'themes/classy/main.scss': '',
      'themes/base/main.scss': '',
    });
    const themesDir = path.join(root, 'themes');

    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'classy', themesDir }), [path.join(themesDir, 'classy'), path.join(themesDir, 'base')]);
    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: activeThemeOf({}), themesDir }), [path.join(themesDir, 'classy'), path.join(themesDir, 'base')]);
  });

  test('the base layer never appears twice in its own chain', () => {
    const root = fixture({ 'themes/base/main.scss': '' });
    const themesDir = path.join(root, 'themes');

    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'base', themesDir }), [path.join(themesDir, 'base')]);
  });

  test('a consumer-local theme beats the packaged one, per layer', () => {
    const root = fixture({
      'themes/newsflash/main.scss': '',
      'themes/base/main.scss': '',
      'brand/themes/newsflash/main.scss': '',
    });
    const themesDir = path.join(root, 'themes');
    const consumerDir = path.join(root, 'brand');

    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'newsflash', consumerDir, themesDir }), [
        path.join(consumerDir, 'themes', 'newsflash'),
        // base has no local copy, so the packaged layer stays.
        path.join(themesDir, 'base'),
      ]);
  });

  // One tree per level, each a folder the theme may sit in, over a packaged base and theme of the same id
  function levels(files) {
    const root = fixture({ 'themes/acme/main.scss': '', 'themes/base/main.scss': '', ...files });
    const options = {
      activeTheme: 'acme',
      consumerDir: path.join(root, 'brand', 'src'),
      brandRoot: path.join(root, 'brand'),
      companyRoot: path.join(root, 'company'),
      themesDir: path.join(root, 'themes'),
    };
    return { root, chain: () => resolveThemeLayers(options).map((dir) => path.relative(root, dir)) };
  }

  test('a theme is won whole by the strongest level holding its id: the target, the brand, the company, the package', () => {
    const company = { 'company/themes/acme/main.scss': '' };
    const brand = { ...company, 'brand/themes/acme/main.scss': '' };
    const target = { ...brand, 'brand/src/themes/acme/main.scss': '' };
    const base = path.join('themes', 'base');

    assert.deepStrictEqual(levels(company).chain(), [path.join('company', 'themes', 'acme'), base]);
    assert.deepStrictEqual(levels(brand).chain(), [path.join('brand', 'themes', 'acme'), base]);
    assert.deepStrictEqual(levels(target).chain(), [path.join('brand', 'src', 'themes', 'acme'), base]);
  });

  test('a plain file named like the theme hides no weaker level\'s folder', () => {
    const { chain } = levels({ 'brand/themes/acme': 'a file', 'company/themes/acme/main.scss': '' });

    assert.deepStrictEqual(chain(), [path.join('company', 'themes', 'acme'), path.join('themes', 'base')]);
  });

  test('a company\'s base theme is the last layer, and the packaged one is out of the chain', () => {
    const { chain } = levels({ 'company/themes/base/main.scss': '' });

    assert.deepStrictEqual(chain(), [path.join('themes', 'acme'), path.join('company', 'themes', 'base')]);
  });

  test('a consumerDir without a local copy falls back to the packaged theme', () => {
    const root = fixture({
      'themes/newsflash/main.scss': '',
      'themes/base/main.scss': '',
      'brand/src/index.md': '',
    });
    const themesDir = path.join(root, 'themes');

    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'newsflash', consumerDir: path.join(root, 'brand'), themesDir }), [path.join(themesDir, 'newsflash'), path.join(themesDir, 'base')]);
  });
});

describe('layerRoots', () => {
  // A brand beside its own framework tree: every lane reads these three folders.
  function brand(files = {}) {
    const root = fixture({
      'themes/classy/main.scss': '',
      'themes/newsflash/main.scss': '',
      'themes/base/main.scss': '',
      'core/main.scss': '',
      'defaults/pages/index.html': '',
      'src/pages/index.html': '',
      ...files,
    });
    const options = (siteData) => ({
      consumerDir: path.join(root, 'src'),
      siteData,
      themesDir: path.join(root, 'themes'),
      coreDir: path.join(root, 'core'),
      defaultsDir: path.join(root, 'defaults'),
    });
    return { root, options };
  }
  const onClassy = { theme: { id: 'classy' } };

  test('the layouts lane walks the brand, each theme and core, at _layouts', () => {
    const { root, options } = brand();

    assert.deepStrictEqual(layerRoots('layouts', options(onClassy)), [
      { dir: path.join(root, 'src', '_layouts'), layer: 'consumer' },
      { dir: path.join(root, 'themes', 'classy', '_layouts'), layer: 'theme:classy' },
      { dir: path.join(root, 'themes', 'base', '_layouts'), layer: 'theme:base' },
      { dir: path.join(root, 'core', '_layouts'), layer: 'framework' },
    ]);
  });

  test('the includes lane walks the same four levels, at _includes', () => {
    const { root, options } = brand();

    assert.deepStrictEqual(layerRoots('includes', options(onClassy)), [
      { dir: path.join(root, 'src', '_includes'), layer: 'consumer' },
      { dir: path.join(root, 'themes', 'classy', '_includes'), layer: 'theme:classy' },
      { dir: path.join(root, 'themes', 'base', '_includes'), layer: 'theme:base' },
      { dir: path.join(root, 'core', '_includes'), layer: 'framework' },
    ]);
  });

  test('the sections lane stops at the base theme: core ships no sections', () => {
    const { root, options } = brand();

    assert.deepStrictEqual(layerRoots('sections', options(onClassy)), [
      { dir: path.join(root, 'src'), layer: 'consumer' },
      { dir: path.join(root, 'themes', 'classy'), layer: 'theme:classy' },
      { dir: path.join(root, 'themes', 'base'), layer: 'theme:base' },
    ]);
  });

  test('the assets lane starts at the brand\'s src/assets', () => {
    const { root, options } = brand();

    assert.deepStrictEqual(layerRoots('assets', options(onClassy)), [
      { dir: path.join(root, 'src', 'assets'), layer: 'consumer' },
      { dir: path.join(root, 'themes', 'classy'), layer: 'theme:classy' },
      { dir: path.join(root, 'themes', 'base'), layer: 'theme:base' },
      { dir: path.join(root, 'core'), layer: 'framework' },
    ]);
  });

  test('the pages and showcase lanes are one framework folder each', () => {
    const { root, options } = brand();

    assert.deepStrictEqual(layerRoots('pages', options(onClassy)), [{ dir: path.join(root, 'defaults', 'pages'), layer: 'framework' }]);
    assert.deepStrictEqual(layerRoots('showcase', options(onClassy)), [{ dir: path.join(root, 'defaults', 'showcase'), layer: 'framework' }]);
  });

  test('a brand theme takes its packaged twin\'s place in every lane with theme levels', () => {
    const { root, options } = brand({ 'src/themes/newsflash/main.scss': '' });
    const onNewsflash = options({ theme: { id: 'newsflash' } });
    const brandTheme = path.join(root, 'src', 'themes', 'newsflash');

    assert.deepStrictEqual(layerRoots('layouts', onNewsflash)[1], { dir: path.join(brandTheme, '_layouts'), layer: 'theme:newsflash' });
    assert.deepStrictEqual(layerRoots('includes', onNewsflash)[1], { dir: path.join(brandTheme, '_includes'), layer: 'theme:newsflash' });
    assert.deepStrictEqual(layerRoots('sections', onNewsflash)[1], { dir: brandTheme, layer: 'theme:newsflash' });
    assert.deepStrictEqual(layerRoots('assets', onNewsflash)[1], { dir: brandTheme, layer: 'theme:newsflash' });
  });

  test('a config with no theme id rides classy', () => {
    const { root, options } = brand();

    assert.strictEqual(activeThemeOf({ siteData: {} }), 'classy');
    assert.deepStrictEqual(layerRoots('sections', options({})).map((entry) => entry.dir), [
      path.join(root, 'src'),
      path.join(root, 'themes', 'classy'),
      path.join(root, 'themes', 'base'),
    ]);
  });

  test('the engine reflects the same default into the config it renders against', async () => {
    const { theme, ...noTheme } = miniData;
    assert.strictEqual(theme.id, 'classy', 'the fixture declares the theme this case drops');

    const pages = await buildWith(noTheme, {}, 'layers-default-theme');

    assert.match(pages.get('/'), /data-theme-id="classy"/, 'resolved.config.theme.id answers classy');
  });

  test('an explicit activeTheme beats the config\'s theme id', () => {
    assert.strictEqual(activeThemeOf({ activeTheme: 'newsflash', siteData: onClassy }), 'newsflash');
    assert.strictEqual(activeThemeOf({ siteData: onClassy }), 'classy');
  });

  test('an unknown lane throws, naming the lanes the table has', () => {
    const { options } = brand();

    assert.throws(
      () => layerRoots('fonts', options(onClassy)),
      { message: '[@omega.js/web:layers] unknown lane "fonts": the lanes are layouts, includes, sections, assets, pages, showcase' },
    );
  });
});
