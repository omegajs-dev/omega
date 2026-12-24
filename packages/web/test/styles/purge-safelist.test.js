/**
 * The PurgeCSS safelist keeps what the content scan can never see:
 * Bootstrap's JS-toggled transition classes (`.collapsing` and friends: the
 * mobile nav snaps without them) and every omega-namespaced selector
 * (runtime-stamped attributes like data-omega-scrolled, which neobrutalism's
 * navbar shadow rides).
 * Anything genuinely unused still purges.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/web/test');
const { loadConfig, toSiteGlobal } = require('../../dist/vendor/config/index.js');

const { purgeCss } = require('../../dist/assets.js');
const { buildSite } = require('../../dist/build.js');

const { builtSite, PLATFORMS } = require('../lib/built-page.js');
const { CLIENT_ENTRY } = require('../lib/web-target.js');

/** Every rule left in the main stylesheet of a production build whose site holds a blog post, sliders and groups. */
async function builtRules() {
  const { outDir, manifest } = await builtSite();
  const css = fs.readFileSync(path.join(outDir, manifest.css.main.slice(1)), 'utf8');

  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, block]) => ({ selector, block }));
}

describe('purge-css-safelist', () => {
  test('purge safelist: Bootstrap runtime classes + omega-stamped attributes survive; unused rules purge', async () => {
    const outDir = mkTmp('omega-purge-safelist-');
    const cssDir = path.join(outDir, 'assets', 'css');
    fs.mkdirSync(cssDir, { recursive: true });

    fs.writeFileSync(path.join(cssDir, 'main.css'), [
      '.collapsing{height:0;transition:height .35s ease}',
      '.fade{transition:opacity .15s linear}',
      ".navbar-floating[data-omega-scrolled='true']{box-shadow:0 2px 0 #111}",
      '.statically-used{color:blue}',
      '.never-referenced{color:red}',
    ].join('\n'));
    fs.writeFileSync(path.join(outDir, 'index.html'), '<div class="statically-used navbar-floating"></div>');

    await purgeCss({ outDir, manifest: { css: { main: '/assets/css/main.css' } } });

    const purged = fs.readFileSync(path.join(cssDir, 'main.css'), 'utf8');
    assert.ok(purged.includes('.collapsing'), 'Bootstrap collapse transition survives');
    assert.ok(purged.includes('.fade'), 'Bootstrap fade survives');
    assert.ok(purged.includes("data-omega-scrolled"), 'omega-stamped attribute selector survives');
    assert.ok(purged.includes('.statically-used'), 'statically referenced rule survives');
    assert.ok(!purged.includes('.never-referenced'), 'genuinely unused rule still purges');
  });

  // `targets.web.purgecss` is converted by `omega migrate` and validated by the
  // schema, so a run must read it: the hardcoded safelist is the DEFAULT, with
  // the brand's own safelist merged over it (the resolved web config carries the
  // section at `purgecss`).
  test('the config safelist merges over the built-in defaults', async () => {
    const outDir = mkTmp('omega-purge-config-safelist-');
    const cssDir = path.join(outDir, 'assets', 'css');
    fs.mkdirSync(cssDir, { recursive: true });

    fs.writeFileSync(path.join(cssDir, 'main.css'), [
      '.collapsing{height:0}',
      '.brand-injected{color:green}',
      '.brand-widget__title{color:teal}',
      '.never-referenced{color:red}',
    ].join('\n'));
    fs.writeFileSync(path.join(outDir, 'index.html'), '<div></div>');

    await purgeCss({
      outDir,
      manifest: { css: { main: '/assets/css/main.css' } },
      purgecss: { safelist: { standard: ['brand-injected'], greedy: ['brand-widget'] } },
    });

    const purged = fs.readFileSync(path.join(cssDir, 'main.css'), 'utf8');
    assert.ok(purged.includes('.brand-injected'), 'a class named only in the config safelist survives');
    assert.ok(purged.includes('.brand-widget__title'), 'a config greedy pattern survives as a pattern');
    assert.ok(purged.includes('.collapsing'), 'the built-in defaults still apply underneath');
    assert.ok(!purged.includes('.never-referenced'), 'everything else still purges');
  });

  // The test above calls purgeCss directly, so it stays green even if the SECTION
  // never reaches it: the feature crosses omega.json5 → loadConfig → toSiteGlobal →
  // buildSite's `purgecss` forwarding, and a rename anywhere on that chain kills it
  // silently. This one walks the whole chain over a real build.
  test('a brand omega.json5 safelist survives the resolved-config path into the purge pass', async () => {
    const brandRoot = mkTmp('omega-purge-config-');
    fs.mkdirSync(path.join(brandRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brandRoot, 'config', 'omega.json5'), JSON.stringify({
      brand: { id: 'purgeco', name: 'PurgeCo', url: 'https://purge.example.com', description: 'Config-path purge fixture' },
      theme: { id: 'classy' },
      // .carousel-inner is genuinely unused by the bare fixture: it purges
      // without this section, so its survival can ONLY come from the config.
      targets: { web: { type: 'web', purgecss: { safelist: { standard: ['carousel-inner'] } } } },
    }, null, 2));

    const { config, errors } = loadConfig(brandRoot, 'web');
    assert.deepStrictEqual(errors, [], 'the fixture config validates clean');

    const outDir = mkTmp('omega-purge-config-path-');
    const { manifest } = await buildSite({
      env: ownEnv({ OMEGA_ENVIRONMENT: 'development' }),
      consumerDir: path.join(__dirname, '..', 'fixtures', 'bare-site'),
      siteData: toSiteGlobal(config),
      outDir,
      clientEntry: CLIENT_ENTRY,
    });

    const css = fs.readFileSync(path.join(outDir, manifest.css.main.slice(1)), 'utf8');
    assert.ok(css.includes('.carousel-inner'), 'the brand safelist reached PurgeCSS through the resolved config');
    assert.ok(!css.includes('.carousel-control-prev'), 'the purge pass really ran (its unsafelisted sibling is gone)');
  });

  // The share bar writes each class in the browser, so no page or script of the build holds it whole.
  test('a site with a blog post keeps the color rule of every share platform', async () => {
    const rules = await builtRules();

    const purged = PLATFORMS.filter((platform) => !rules.some(({ selector }) => new RegExp(`\\.social-share-${platform}(?![\\w-])`).test(selector)));
    assert.deepStrictEqual(purged, [], 'no platform lost its own rule');
  });

  test('a site with a slider and a group keeps the fill of the one and the card of the other', async () => {
    const rules = await builtRules();
    const slider = rules.filter(({ selector }) => selector.includes('.form-range'));
    // What `:has()` asks of the group says nothing of the button the card is on
    const card = rules
      .filter(({ selector, block }) => selector.includes('.btn-group') && block.includes('var(--omega-raised)'))
      .map(({ selector }) => selector.replace(/:has\([^)]*\)/g, ''));

    assert.ok(rules.some(({ selector }) => selector.includes('@property --omega-range-fill')), 'the fill is a registered number');
    assert.ok(slider.some(({ selector, block }) => selector.includes('::-webkit-slider-thumb') && /view-timeline[^;]*--omega-range\b/.test(block)), 'the handle names its timeline');
    assert.ok(slider.some(({ block }) => block.includes('var(--omega-range-fill')), 'the slider paints from the fill');
    // Firefox fills a part of its own, which no page of this suite's Chrome can show
    assert.ok(slider.some(({ selector, block }) => selector.includes('::-moz-range-progress') && block.includes('var(--omega-accent)')), 'and Firefox\'s own filled part is the accent');
    for (const choice of ['.active', '.btn-check:checked']) {
      assert.ok(card.some((selector) => selector.includes(choice)), `a choice marked by ${choice} keeps its card`);
    }
  });

  // A pattern lane compiles config STRINGS with `new RegExp`, and its own throw
  // names neither the lane nor the pattern: an unclosed bracket in omega.json5
  // would surface as an anonymous SyntaxError mid-build.
  test('an invalid safelist pattern fails naming its config key and the pattern', async () => {
    const outDir = mkTmp('omega-purge-bad-pattern-');
    const cssDir = path.join(outDir, 'assets', 'css');
    fs.mkdirSync(cssDir, { recursive: true });
    fs.writeFileSync(path.join(cssDir, 'main.css'), '.kept{color:blue}');
    fs.writeFileSync(path.join(outDir, 'index.html'), '<div class="kept"></div>');

    await assert.rejects((() => purgeCss({
        outDir,
        manifest: { css: { main: '/assets/css/main.css' } },
        purgecss: { safelist: { greedy: ['brand-[widget'] } },
      }))(), (error) => {
        assert.match(error.message, /targets\.web\.purgecss\.safelist\.greedy/, 'names the config key that carries it');
        assert.match(error.message, /brand-\[widget/, 'and quotes the offending pattern');
        return true;
      });
  });
});
