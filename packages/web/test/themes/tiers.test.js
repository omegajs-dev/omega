/**
 * Two-tier theming mechanics.
 *
 * Tier 1 — consumer main.scss over the stock theme: the consumer's entry
 * wins the layered lookup, `@use 'omega:main' with (…)` pulls and CONFIGURES
 * the whole chain below it (the migrated UJM customization pattern), and the
 * consumer's own rules land last so they win the cascade.
 *
 * Tier 2 — consumer-local FULL theme: `<consumer>/themes/<id>` beats the
 * packaged theme for the same id (resolveThemeLayers), its layouts win the
 * farm, and pages it doesn't cover fall through to the base layer.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, after, mkTmp, writeTree } = require('@omega.js/web/test');
const sass = require('sass');

const { activeThemeOf, collectLayered, layerRoots, resolveThemeLayers } = require('../../dist/layers.js');
const { consumerPaths } = require('../../dist/consumer.js');
const { buildAssets, firstPaintFontFaces, layeredFileImporter, sectionsImporter } = require('../../dist/assets.js');
const { checkThemeVocabulary } = require('../../dist/theme-vocabulary.js');
const { buildWith: sharedBuildWith, miniData, MINI } = require('../lib/build.js');
const { WEB, CORE_DIR, THEMES_DIR, BASE_THEME } = require('../lib/web-target.js');

// This file's builds, by its own name
const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'themes-test');

const THEMING = path.join(__dirname, '..', 'fixtures', 'theming');
// Own the css-lane out dir per process, so a second run never wipes it.
const FONTS_OUT = path.join(WEB, '.omega', `themes-test-fonts-out-${process.pid}`);

// ─── The fall-through guard: a theme that reached NEITHER lane warns ───

// The compiled main bundle for a theme root of any provenance (fixture dirs
// included: the shipped chain always sits under it), and the files Sass read for it.
function compileMain(themeRoot) {
  const layers = [themeRoot, BASE_THEME, CORE_DIR];
  const { css, loadedUrls } = sass.compile(path.join(CORE_DIR, 'css', 'main.scss'), {
    importers: [layeredFileImporter(layers), sectionsImporter([])],
    loadPaths: layers,
    quietDeps: true,
    silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
    logger: { warn: () => {}, debug: () => {} },
  });
  return { css, loadedUrls };
}

// ─── Font preloads: read off the compiled sheet's @font-face rules ──

/**
 * Build ONLY the css half over a real theme chain and hand back the manifest.
 * The preload list is a product of the COMPILED sheet, so the pin runs the
 * lane that compiles it — same shape critical-css.test.js uses.
 * @param {string[]} themeIds - the theme layer chain, active theme first
 * @returns {Promise<object>} the asset manifest
 */
function buildThemeCss(themeRoots, name, overrides = {}) {
  return buildAssets({
    layers: [...themeRoots, CORE_DIR],
    themeRoots,
    sectionRoots: themeRoots,
    themesDir: THEMES_DIR,
    coreDir: CORE_DIR,
    // One dir per build, like a real lane: every build starts from an empty
    // out dir, and the preload list names the faces THIS build wrote.
    outDir: path.join(FONTS_OUT, name),
    only: 'css',
    ...overrides,
  });
}

/** The packaged theme chain for a theme id. */
const packagedChain = (id) => [path.join(THEMES_DIR, id), BASE_THEME];

// ─── A page's own sheet, and the theme it reads ───

// Every packaged theme, the starter, the floor and the bare one included.
const THEMES = fs.readdirSync(THEMES_DIR).filter((id) => fs.existsSync(path.join(THEMES_DIR, id, '_theme.scss')));

// A page's sheet that reads a value and a mixin of the theme, and what it holds once it is built, in classy.
const PAGE_SHEET = `@use 'config' as *;
.my-card {
  border-radius: $border-radius;
  @include media-breakpoint-up(md) { display: flex; }
}
`;
const PAGE_RULES = '.my-card{border-radius:.625rem}@media(min-width:768px){.my-card{display:flex}}';

// One rule of Bootstrap's from its start, its middle and its end, none of which a theme writes too.
const BOOTSTRAP_RULES = ['abbr[title]', '.placeholder-wave', '.d-print-none'];

/** A sheet with no white space, so its layout cannot matter. */
const squeezed = (css) => css.replace(/\s+/g, '');

/** A sheet holds these rules and nothing else. It is not printed whole: one that repeats Bootstrap has hundreds of thousands of characters. */
function assertHolds(css, rules) {
  assert.ok(squeezed(css) === rules, `the sheet has ${css.length} characters, and starts with ${css.slice(0, 200)}`);
}

/** A main sheet has each of those rules of Bootstrap's one time. */
function assertBootstrapOnce(css) {
  const times = Object.fromEntries(BOOTSTRAP_RULES.map((rule) => [rule, squeezed(css).split(`${rule}{`).length - 1]));

  assert.deepStrictEqual(times, Object.fromEntries(BOOTSTRAP_RULES.map((rule) => [rule, 1])));
}

/**
 * The css of a brand's site, as `omega build` writes it before the unused rules are taken out.
 * @param {Object<string, string>} files - the files of the brand, by their path in `src/assets`, a section's in `_sections`
 * @param {string[]} [themeRoots]
 * @returns {Promise<{main: string, pages: Object<string, string>, warnings: string[]}>} the main sheet, all that a page's own
 *   sheets hold, by page, and what the build warned of
 */
async function siteCss(files, themeRoots = packagedChain('classy')) {
  const site = writeTree(files, 'omega-theme-site-');
  const outDir = mkTmp('omega-theme-css-');
  const warnings = [];
  const { css } = await buildThemeCss(themeRoots, 'site', {
    layers: [site, ...themeRoots, CORE_DIR], sectionRoots: [site, ...themeRoots], outDir, warn: (message) => warnings.push(message),
  });
  const textOf = ({ inline, href }) => inline ?? fs.readFileSync(path.join(outDir, href), 'utf8');

  return {
    main: textOf({ href: css.main }),
    pages: Object.fromEntries(Object.entries(css.pages).map(([page, sheets]) => [page, sheets.map(textOf).join('\n')])),
    warnings,
  };
}

// The first lines of a brand's own theme that brings its own Bootstrap, the line that loads its rules,
// and the parts of classy's that style the pages it does not cover.
const OWN_CONFIG = "@forward '../bootstrap/config' with ($primary: #aa3355);\n";
const READS_CONFIG = "@forward 'config';\n@use 'config' as *;\n";
const RULES_LINE = "@use '../bootstrap/rules';";
const FLOOR = ['pages/auth', 'app/panels', 'layout/footer'].map((part) => `@import '../classy/css/${part}';\n`).join('');

/** The chain of a brand whose own theme, `mine`, holds these files. */
const ownTheme = (files) => [path.join(writeTree(Object.fromEntries(
  Object.entries(files).map(([file, text]) => [`mine/${file}`, text]),
), 'omega-own-theme-'), 'mine'), BASE_THEME];

describe('themes', () => {
  after(() => {
    fs.rmSync(FONTS_OUT, { recursive: true, force: true });
  });

  // ─── resolveThemeLayers ──────────────────────────────────────────────────────
  test('resolveThemeLayers: consumer-local theme wins; packaged is the fallback; base always present', () => {
    const themesDir = THEMES_DIR;

    // mini-site ships themes/toy → consumer-local dir wins for 'toy'
    const local = resolveThemeLayers({ activeTheme: 'toy', consumerDir: MINI, themesDir });
    assert.deepStrictEqual(local, [
      path.join(MINI, 'themes', 'toy'),
      path.join(themesDir, 'base'),
    ]);

    // no consumer-local dir for 'newsflash' → packaged theme
    const packaged = resolveThemeLayers({ activeTheme: 'newsflash', consumerDir: MINI, themesDir });
    assert.deepStrictEqual(packaged, [
      path.join(themesDir, 'newsflash'),
      path.join(themesDir, 'base'),
    ]);

    // classy is a skin like the others: it rides over base too
    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: 'classy', consumerDir: MINI, themesDir }), [path.join(themesDir, 'classy'), path.join(themesDir, 'base')]);
    assert.deepStrictEqual(resolveThemeLayers({ activeTheme: activeThemeOf({}), themesDir }), [path.join(themesDir, 'classy'), path.join(themesDir, 'base')]);
  });

  test('the dev asset lane resolves the consumer-local theme the engine renders', () => {
    // A brand's own theme lives at src/themes/<id>: the engine, the production
    // build, and customize all probe the Eleventy INPUT dir. The dev asset lane
    // must probe the same place, or the theme's scss/js never enters the bundle
    // and its dir never enters the asset watcher.
    const root = mkTmp('omega-dev-assets-');
    const themeDir = path.join(root, 'src', 'themes', 'toy-theme');
    fs.mkdirSync(path.join(themeDir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(themeDir, 'css', 'main.scss'), '.toy { color: red; }');

    const layers = layerRoots('assets', { consumerDir: consumerPaths(root).src, siteData: { theme: { id: 'toy-theme' } } })
      .filter((entry) => entry.layer.startsWith('theme:'))
      .map((entry) => entry.dir);

    assert.deepStrictEqual(layers, [themeDir, BASE_THEME]);
    // The consequence: the theme's stylesheet is what the css lane compiles.
    assert.strictEqual(collectLayered(layers.map((layer) => path.join(layer, 'css')), /^main\.scss$/).get('main.scss'), path.join(themeDir, 'css', 'main.scss'), 'the consumer-local theme wins the asset lane\'s main.scss lookup');
  });

  // ─── Tier 1: consumer main.scss over the stock chain ─────────────────────────
  test('tier 1: consumer main.scss pulls, configures, and overrides the chain via omega:main', () => {
    const consumerRoot = path.join(THEMING, 'consumer');
    const layers = [consumerRoot, path.join(THEMING, 'mini-theme'), CORE_DIR];

    const warnings = [];
    const css = sass.compile(path.join(consumerRoot, 'css', 'main.scss'), {
      importers: [layeredFileImporter(layers), sectionsImporter([])],
      loadPaths: layers,
      quietDeps: true,
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
      logger: { warn: (message) => warnings.push(message), debug: () => {} },
    }).css;

    assert.ok(css.includes('--omega-ground'), 'core token sheet came through the chain');
    assert.ok(css.includes('--mini-theme-marker'), 'theme layer resolved via omega:theme');
    assert.ok(css.includes('--mini-color: blue'), '`with (…)` configured the theme variable through core\'s @forward');
    assert.ok(css.includes('--tier1-marker'), 'consumer rules present');
    assert.ok(css.indexOf('--tier1-marker') > css.indexOf('--omega-ground'), 'consumer rules land AFTER the chain so they win the cascade');
    assert.deepStrictEqual(warnings, [], 'tier-1 compile stays warning-free');
  });

  // ─── The inheritance hatch: partial theme @forwards omega:theme ─────
  test('inheritance hatch: a partial theme @forwards omega:theme and inherits the classy chain', () => {
    const partialRoot = path.join(THEMING, 'partial-theme');
    const layers = [partialRoot, BASE_THEME, CORE_DIR];

    const css = sass.compile(path.join(partialRoot, '_theme.scss'), {
      importers: [layeredFileImporter(layers), sectionsImporter([])],
      loadPaths: layers,
      quietDeps: true,
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
      logger: { warn: () => {}, debug: () => {} },
    }).css;

    // The self-skip landed the @forward on base, whose bridge emits classy
    assert.ok(css.includes('.omega-auth'), 'classy auth vocabulary inherited');
    assert.ok(css.includes('.omega-statgrid'), 'classy app vocabulary inherited');
    assert.ok(css.includes('--bs-body-bg: var(--omega-ground)'), 'classy token bridge inherited');

    // The partial theme's own rules land AFTER the chain so they win ties
    assert.ok(css.includes('--partial-marker'), 'partial theme rules present');
    assert.ok(css.indexOf('--partial-marker') > css.lastIndexOf('.omega-statgrid'), 'partial rules land after the inherited chain');
  });

  // ─── Per-component knobs: the hatch's `with (…)` re-shapes classy ───────────
  test('hatch knobs: a partial theme re-values classy\'s per-component type + shape through `with (…)`', () => {
    // A brand with its own shape/type identity configures classy ONLY through the
    // hatch. Two surfaces below (the `_typography.scss` heading font, the `_forms.scss`
    // input-group radii) are classy's OWN !default slots its rules read; the other
    // seven flow through Bootstrap's !defaults and stay as REGRESSION PINS.
    const knobsRoot = path.join(THEMING, 'knobs-theme');
    const layers = [knobsRoot, BASE_THEME, CORE_DIR];

    const css = sass.compile(path.join(knobsRoot, '_theme.scss'), {
      importers: [layeredFileImporter(layers), sectionsImporter([])],
      loadPaths: layers,
      quietDeps: true,
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
      logger: { warn: () => {}, debug: () => {} },
    }).css;

    // Type: classy's OWN heading rule (the one that lands after Bootstrap's)
    // reads the knob, so the brand face survives to the compiled output.
    const headings = css.match(/\nh1, \.h1,[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(headings, 'classy\'s heading rule is present');
    assert.match(headings[1], /font-family: "Knobtest Display";/, '$headings-font-family reached classy\'s heading rule');

    // Shape: the input-group composition reads $input-border-radius, not the
    // global $border-radius, so a re-shaped field stays consistent with the
    // standalone .form-control.
    const inputGroup = css.match(/\n\.input-group > \.form-control,\n\.input-group > \.form-control\.is-invalid,[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(inputGroup, 'classy\'s input-group rule is present');
    assert.match(inputGroup[1], /border-radius: 4\.0404px;/, '$input-border-radius reached classy\'s input-group rule');

    // PINS, the seven Bootstrap slots: each reaches a Bootstrap component
    // variable, one surface each, none of them moving the global $border-radius
    // family.
    for (const [property, value] of [
      ['--bs-btn-border-radius', '3.0404px'],
      ['--bs-badge-border-radius', '7.0707px'],
      ['--bs-toast-border-radius', '6.0606px'],
      ['--bs-modal-border-radius', '5.0505px'],
    ]) {
      assert.ok(css.includes(`${property}: ${value};`), `${property} carries the override`);
    }
    assert.ok(css.includes('border-radius: 3.0202px'), '$btn-border-radius-sm reached the small button');
    assert.ok(css.includes('border-radius: 4.0606px'), '$input-border-radius-lg reached the large field');

    // Untouched knobs keep classy's shape (10px buttons/inputs are the default).
    assert.ok(css.includes('--bs-border-radius: 0.625rem'), 'the global radius family is unmoved');
  });

  test('stock classy: headings and input groups emit classy\'s own look unconfigured', () => {
    // The knobs fixture can only prove an override ARRIVES. Nobody configures
    // stock classy, so the same two rules are where a re-slot silently changes
    // what every unconfigured brand ships: pin their stock output.
    const layers = [path.join(THEMES_DIR, 'classy'), BASE_THEME, CORE_DIR];
    const css = sass.compile(path.join(THEMES_DIR, 'classy', '_theme.scss'), {
      importers: [layeredFileImporter(layers), sectionsImporter([])],
      loadPaths: layers,
      quietDeps: true,
      silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'legacy-js-api'],
      logger: { warn: () => {}, debug: () => {} },
    }).css;

    // Type: the heading face is still the runtime token, so data-omega-type
    // presets and a plain-CSS re-point keep steering headings with no recompile.
    const headings = css.match(/\nh1, \.h1,[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(headings, 'classy\'s heading rule is present');
    assert.match(headings[1], /font-family: var\(--omega-font-display\);/, 'stock headings still ride --omega-font-display');

    // Shape: the input-group still rides the --bs- radius ramp, which classy
    // values at 10px: the standalone .form-control's radius, unchanged.
    const inputGroup = css.match(/\n\.input-group > \.form-control,\n\.input-group > \.form-control\.is-invalid,[\s\S]*?\{([\s\S]*?)\}/);
    assert.ok(inputGroup, 'classy\'s input-group rule is present');
    assert.match(inputGroup[1], /border-radius: var\(--bs-border-radius\);/, 'stock input-group rides the --bs- radius ramp');
    assert.ok(css.includes('--bs-border-radius: 0.625rem'), 'and that ramp still computes to classy\'s 10px');
  });

  test('fall-through guard: a hatchless partial theme warns and names the inheritance hatch', () => {
    const themeRoot = path.join(THEMING, 'hatchless-theme');
    const warnings = [];
    const result = checkThemeVocabulary({
      ...compileMain(themeRoot),
      themeRoots: [themeRoot, BASE_THEME],
      warn: (message) => warnings.push(message),
    });

    assert.strictEqual(warnings.length, 1, 'exactly one warning block per build');
    assert.deepStrictEqual(result, {
      theme: 'hatchless-theme',
      lane: 'hatch',
      missing: ['.omega-auth', '.omega-statgrid', '.omega-footer'],
    });

    const block = warnings[0];
    assert.ok(block.includes('theme "hatchless-theme"'), 'names the theme');
    assert.ok(block.includes('.omega-auth (pages/auth'), 'names the missing sentinel and its partial');
    assert.ok(block.includes('inheritance hatch'), 'names the missing piece');
    assert.ok(block.includes("@forward 'omega:theme';"), 'carries the exact fix line');
    assert.ok(block.includes('themes/hatchless-theme/_theme.scss'), 'names the file to edit');
    assert.ok(block.includes('docs/shared/theming.md'), 'points at the contract');
  });

  test('fall-through guard: a sibling theme with its own Bootstrap is sent to the floor imports', () => {
    const themeRoot = path.join(THEMING, 'floorless-theme');
    const warnings = [];
    const result = checkThemeVocabulary({
      ...compileMain(themeRoot),
      themeRoots: [themeRoot, BASE_THEME],
      warn: (message) => warnings.push(message),
    });

    assert.strictEqual(warnings.length, 1, 'exactly one warning block per build');
    assert.strictEqual(result.lane, 'floor', 'its own Bootstrap rules the hatch out');
    assert.ok(warnings[0].includes('vocabulary floor'), 'names the missing piece');
    assert.ok(warnings[0].includes("@import '../classy/css/pages/auth';")
      && warnings[0].includes("@import '../classy/css/app/panels';")
      && warnings[0].includes("@import '../classy/css/layout/footer';"), 'carries the exact floor import lines');
    assert.ok(!warnings[0].includes("@forward 'omega:theme'"), 'never suggests two Bootstraps');
  });

  test('fall-through guard: every bundled theme is silent', () => {
    const themesDir = THEMES_DIR;
    for (const id of fs.readdirSync(themesDir).filter((name) => !name.startsWith('_') && name !== 'bootstrap')) {
      const themeRoots = resolveThemeLayers({ activeTheme: id, themesDir });
      const warnings = [];
      const result = checkThemeVocabulary({
        ...compileMain(path.join(themesDir, id)),
        themeRoots,
        warn: (message) => warnings.push(message),
      });
      assert.strictEqual(result, null, `${id} reaches the fall-through vocabulary`);
      assert.deepStrictEqual(warnings, [], `${id} builds silent`);
    }
  });

  test('fall-through guard: the asset lane fires it on the real css build', async () => {
    const themeRoot = path.join(THEMING, 'hatchless-theme');
    const themeRoots = [themeRoot, BASE_THEME];
    const warnings = [];
    await buildAssets({
      layers: [...themeRoots, CORE_DIR],
      themeRoots,
      sectionRoots: themeRoots,
      themesDir: THEMES_DIR,
      coreDir: CORE_DIR,
      outDir: mkTmp('omega-theme-guard-'),
      only: 'css',
      warn: (message) => warnings.push(message),
    });

    assert.strictEqual(warnings.length, 1, 'the css lane emitted the guard block once');
    assert.ok(warnings[0].includes('theme "hatchless-theme"'), 'the wired warning names the theme');
  });

  for (const [parts, floor] of [['classy\'s floor parts', FLOOR], ['no floor parts', '']]) {
    test(`fall-through guard: a brand's own theme with Bootstrap's variables, ${parts} and no line for Bootstrap's rules is told that line alone`, async () => {
      const { main, warnings } = await siteCss({}, ownTheme({ '_config.scss': OWN_CONFIG, '_theme.scss': `${READS_CONFIG}${floor}` }));
      assert.ok(!main.includes('--bs-body-bg:'), 'the site has no Bootstrap');

      assert.strictEqual(warnings.length, 1, `one warning, not ${warnings.length}`);
      for (const part of ['theme "mine"', `add \`${RULES_LINE}\``, 'themes/mine/_theme.scss']) assert.ok(warnings[0].includes(part), `it says ${part}: ${warnings[0]}`);
      for (const advice of ['omega:theme', '../classy/css/']) assert.ok(!warnings[0].includes(advice), `and nothing of ${advice}: ${warnings[0]}`);
    });
  }

  test('fall-through guard: the same theme with that line has Bootstrap once, and builds silent', async () => {
    const { main, warnings } = await siteCss({}, ownTheme({ '_config.scss': OWN_CONFIG, '_theme.scss': `${READS_CONFIG}${RULES_LINE}\n${FLOOR}` }));

    assertBootstrapOnce(main);
    assert.deepStrictEqual(warnings, []);
  });

  const NO_BOOTSTRAP = { '_theme.scss': ':root { --mine: 1; }\n' };
  const SECTION = { '_sections/offer/section.html': '<b></b>\n', '_sections/offer/section.scss': "@use 'config' as *;\n.my-offer { border-radius: $border-radius; }\n" };
  for (const [what, theme, files] of [
    ['loads the rules and has no floor', { '_config.scss': OWN_CONFIG, '_theme.scss': `${READS_CONFIG}${RULES_LINE}\n` }, {}],
    ['forwards omega\'s', { '_theme.scss': "@forward 'omega:theme';\n" }, {}],
    ['has no Bootstrap at all', NO_BOOTSTRAP, {}],
    ['has no Bootstrap at all, on a site whose section reads a variable', NO_BOOTSTRAP, SECTION],
  ]) {
    test(`fall-through guard: a brand's own theme that ${what} is not told the line for the rules`, async () => {
      const { warnings } = await siteCss(files, ownTheme(theme));

      assert.deepStrictEqual(warnings.filter((message) => message.includes('bootstrap/rules')), []);
    });
  }

  // ─── Tier 2: consumer-local full theme through the engine ────────────────────
  test('tier 2: consumer-local theme layouts win the farm; uncovered pages fall through to base', async () => {
    const pages = await buildWith(miniData, { activeTheme: 'toy' });

    const pricing = pages.get('/pricing');
    assert.ok(pricing.includes('TOY THEME PRICING via consumer-local theme'), 'toy layout rendered /pricing');
    assert.ok(!pricing.includes('id="pricing-promo-banner"'), 'classy pricing chrome fully replaced');

    const about = pages.get('/about');
    assert.ok(about && about.length > 0, 'pages the toy theme does not cover still render');
    assert.ok(about.includes('<html'), 'fallback pages render through the base chain');
  });

  // ─── The tier-2 floors: what a consumer theme may leave out ─────────────────
  // A tier-2 theme wins its id WHOLE, so every lane that reaches the packaged
  // theme by being the packaged theme has to keep working when a consumer dir
  // stands in its place.
  test('tier 2: a consumer-local theme\'s own _includes rung wins, and is machinery not content', async () => {
    // Eleventy walks the input dir, and a tier-2 theme lives inside it, so its
    // _includes is ignored like its _layouts/_sections/_components: else a theme
    // shipping an include override fails the whole build on a duplicate
    // permalink (every machinery file writing to `dist/.html`).
    const pages = await buildWith(miniData, { activeTheme: 'toy' }, 'themes-test-includes');

    const pricing = pages.get('/pricing');
    assert.ok(pricing, 'the build produced /pricing at all: a machinery file emitted as content kills it');
    assert.ok(pricing.includes('TOY THEME INCLUDE via consumer-local theme'), 'the theme rung of the include lane never won: core/pricing/price-per-unit.html came from core');

    const machinery = [...pages.keys()].filter((url) => url.includes('themes/toy'));
    assert.deepStrictEqual(machinery, [], 'the theme\'s own machinery was emitted as pages');
  });

  test('tier 2: a theme with no _theme.js rides base\'s floor', async () => {
    // core/js/main.js dynamically imports `__theme__/_theme.js`; the alias walks
    // the theme roots and falls back to the FIRST one when nobody ships it. Base
    // carries a js twin of its _theme.scss bridge, so an empty consumer theme's
    // fallback never dies on an ENOENT for a file it never claimed.
    const root = mkTmp('omega-theme-floor-');
    const themeDir = path.join(root, 'themes', 'silent');
    fs.mkdirSync(themeDir, { recursive: true });

    const manifest = await buildThemeCss(
      [themeDir, BASE_THEME],
      'theme-js-floor',
      { only: undefined },
    );
    assert.ok(manifest.js && manifest.js.main, 'the js bundle never got written');
  });

  test('tier 2: a shadowing theme with no _theme.js inherits the packaged skin\'s, not base\'s floor', async () => {
    // The scss hatch and the js entry have to agree: a consumer theme standing
    // in for `classy` and shipping neither file inherits BOTH from the skin it
    // shadows. Resolving straight to base's floor instead would silently drop
    // Bootstrap-on-window and the skin's boots: a working build with a dead UI.
    const root = mkTmp('omega-theme-js-twin-');
    const themeDir = path.join(root, 'themes', 'classy'); // the id it SHADOWS
    fs.mkdirSync(themeDir, { recursive: true });

    const manifest = await buildThemeCss(
      [themeDir, BASE_THEME],
      'shadowed-theme-js',
      { only: undefined },
    );

    // The theme entry is a dynamic import, so it rides its own code-split
    // chunk: the whole js output is the haystack, not just main.
    const jsDir = path.join(FONTS_OUT, 'shadowed-theme-js', 'assets', 'js');
    const walk = (dir, out = []) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file, out);
        else if (entry.name.endsWith('.js')) out.push(fs.readFileSync(file, 'utf8'));
      }
      return out;
    };
    const bundled = walk(jsDir).join('\n');

    // Only a skin's _theme.js puts Bootstrap on the window: base's floor is empty. A
    // property of `window` survives minification, which an identifier does not.
    assert.ok(bundled.includes('window.bootstrap='), "the shadowed skin's _theme.js never reached the bundle: the walk fell through to base's floor");
    assert.ok(manifest.js && manifest.js.main, 'the js bundle never got written');
  });

  test('every packaged theme is a module: _theme.js default-exports a function taking { omega }, and imports no host', () => {
    // The host (web's main.js, the extension's page contexts, the desktop renderer)
    // calls the theme with ITS instance, so theme JS is host-neutral: a theme that
    // imports a host's instance module breaks every other host (the extension's
    // vendor guard refuses @omega.js/web). Themes ship no lib that needs a runtime.
    const themesDir = THEMES_DIR;
    const themes = fs.readdirSync(themesDir).filter((id) => fs.existsSync(path.join(themesDir, id, '_theme.js')));
    assert.ok(themes.includes('classy') && themes.includes('base'), `the theme list read wrong: ${themes.join(', ')}`);

    const walk = (dir, out = []) => {
      if (!fs.existsSync(dir)) return out;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file, out);
        else if (entry.name.endsWith('.js')) out.push(file);
      }
      return out;
    };

    for (const id of themes) {
      const entry = path.join(themesDir, id, '_theme.js');
      assert.match(fs.readFileSync(entry, 'utf8'), /^export default async function\s*\w*\s*\(\{\s*omega\b/m, `${id}/_theme.js does not default-export a function taking { omega }`);

      // Every JS file the theme ships, sections included: the extension and
      // desktop vendor the whole tree, and a section init receives { omega } too
      for (const file of walk(path.join(themesDir, id))) {
        assert.ok(!/['"]@omega\.js\/(web|desktop|extension)(\/[^'"]*)?['"]/.test(fs.readFileSync(file, 'utf8')), `${path.relative(themesDir, file)} imports a host package; take omega from its entry's { omega } argument`);
      }
    }
  });

  test('tier 2: a shadowing theme inherits the packaged theme\'s font FILES, not just its faces', async () => {
    // `@forward 'omega:theme'` hands a consumer theme the packaged skin's
    // @font-face rules, whose urls point into the very dir the consumer theme
    // replaced. The files have to travel with the rules, or every one 404s and
    // the preload lane drops them all as unfetchable.
    const root = mkTmp('omega-theme-fonts-');
    const themeDir = path.join(root, 'themes', 'classy'); // the id it SHADOWS
    fs.mkdirSync(themeDir, { recursive: true });
    fs.writeFileSync(path.join(themeDir, '_theme.scss'), "@forward 'omega:theme';\n");

    const manifest = await buildThemeCss(
      [themeDir, BASE_THEME],
      'shadowed-fonts',
    );

    const fontsDir = path.join(FONTS_OUT, 'shadowed-fonts', 'assets', 'fonts');
    const copied = fs.existsSync(fontsDir) ? fs.readdirSync(fontsDir) : [];
    assert.ok(copied.some((name) => name.startsWith('inter-')), `the shadowed theme's own faces never reached dist (got: ${copied.join(', ') || 'nothing'})`);
    assert.ok(manifest.fontPreloads.length > 0, 'every inherited face was dropped as unfetchable, so the head preloads nothing');
  });

  test('font preloads: classy\'s four latin faces, picked off its @font-face rules', async () => {
    const manifest = await buildThemeCss(packagedChain('classy'), 'classy');

    // Exactly the set proven from what the CSS declares: the latin subsets of
    // both vendored families, both styles (every display headline renders its
    // accent as an <em>).
    assert.deepStrictEqual(manifest.fontPreloads, [
      '/assets/fonts/inter-italic-latin.woff2',
      '/assets/fonts/inter-normal-latin.woff2',
      '/assets/fonts/newsreader-italic-latin.woff2',
      '/assets/fonts/newsreader-normal-latin.woff2',
    ]);
  });

  test('font preloads: newsflash gets its own four by the same rule', async () => {
    const manifest = await buildThemeCss(packagedChain('newsflash'), 'newsflash');

    assert.deepStrictEqual(manifest.fontPreloads, [
      '/assets/fonts/fraunces-italic-latin.woff2',
      '/assets/fonts/fraunces-normal-latin.woff2',
      '/assets/fonts/schibsted-grotesk-italic-latin.woff2',
      '/assets/fonts/schibsted-grotesk-normal-latin.woff2',
    ]);
  });

  test('font preloads: a theme that vendors no faces preloads none', async () => {
    // The inheritance hatch hands a partial theme the default skin's @font-face
    // rules WITHOUT its font files (fonts are skin assets), so the rule
    // alone would name four files this build never wrote. The list is kept to
    // the faces that ship.
    const manifest = await buildThemeCss([path.join(MINI, 'themes', 'toy'), BASE_THEME], 'toy');

    assert.deepStrictEqual(manifest.fontPreloads, [], 'no faces shipped, so no preloads');
  });

  test('font preloads: a face hosted elsewhere rides through; a missing local file does not', async () => {
    // The shipped-face filter is about THIS build's own files: a preload for a
    // root-relative face the build did not write is a guaranteed 404. An absolute
    // (or protocol-relative) src belongs to another origin the browser can fetch
    // (the head emits the crossorigin it asks for), so it passes through untouched.
    const layer = mkTmp('omega-font-src-');
    fs.mkdirSync(path.join(layer, 'css'), { recursive: true });
    fs.mkdirSync(path.join(layer, 'fonts'), { recursive: true });
    fs.writeFileSync(path.join(layer, 'fonts', 'shipped.woff2'), 'face');
    fs.writeFileSync(path.join(layer, 'css', 'main.scss'), [
      '@font-face { font-family: Shipped; src: url(/assets/fonts/shipped.woff2); unicode-range: U+0000-00FF; }',
      '@font-face { font-family: Gone; src: url(/assets/fonts/gone.woff2); unicode-range: U+0000-00FF; }',
      '@font-face { font-family: Cdn; src: url(https://cdn.example.com/brand.woff2); unicode-range: U+0000-00FF; }',
      '@font-face { font-family: CdnExt; src: url(//cdn.example.com/brand-ext.woff2); unicode-range: U+0100-02BA; }',
      '@font-face { font-family: Wandering; src: url(../fonts/wandering.woff2); unicode-range: U+0000-00FF; }',
    ].join('\n'));

    const warnings = [];
    const manifest = await buildThemeCss([layer], 'font-src', { warn: (message) => warnings.push(message) });

    assert.deepStrictEqual(manifest.fontPreloads, [
      '/assets/fonts/shipped.woff2',
      'https://cdn.example.com/brand.woff2',
    ], 'the shipped face and the CDN one; the file that was never written is dropped');

    // A page-relative src resolves against the PAGE, so /blog/post/ would ask
    // for the wrong path: it is skipped, and loudly, because a silent skip
    // hides the missing preload.
    assert.ok(!manifest.fontPreloads.some((url) => url.includes('wandering')), 'the relative src is not preloaded');
    const wandering = warnings.filter((message) => message.includes('wandering.woff2'));
    assert.strictEqual(wandering.length, 1, 'exactly one warning for the relative src');
    assert.ok(wandering[0].includes('Wandering'), 'the warning names the face');
    assert.ok(wandering[0].includes('../fonts/wandering.woff2'), 'and the url it could not mount');
  });

  // The rule itself, on hand-written sheets: the shapes no packaged theme has
  // yet, which a file-name rule would miss.
  test('the rule: no unicode-range means every glyph, so the face is a first-paint face', () => {
    const css = '@font-face{font-family:Brand;src:url(/assets/fonts/brand-variable.woff2) format("woff2")}';

    assert.deepStrictEqual(firstPaintFontFaces(css), ['/assets/fonts/brand-variable.woff2']);
  });

  test('the rule: a latin face is picked by its RANGE, whatever its file is named', () => {
    const css = [
      '@font-face{font-family:Brand;src:url("/assets/fonts/DisplayRegular.woff2");unicode-range:U+0000-00FF,U+0131,U+2000-206F}',
      "@font-face{font-family:Brand;src:url('/assets/fonts/DisplayRegular-x.woff2');unicode-range:U+0100-02BA,U+2C60-2C7F}",
    ].join('');

    assert.deepStrictEqual(firstPaintFontFaces(css), ['/assets/fonts/DisplayRegular.woff2'], 'the latin subset rides on its range; the latin-ext one stays out whatever it is called');
  });

  test('the rule: wildcard ranges expand to their lowest codepoint', () => {
    const latin = '@font-face{src:url(/assets/fonts/a.woff2);unicode-range:U+00??}';
    const ext = '@font-face{src:url(/assets/fonts/b.woff2);unicode-range:U+01??}';

    assert.deepStrictEqual(firstPaintFontFaces(latin), ['/assets/fonts/a.woff2'], 'U+00?? is U+0000-00FF');
    assert.deepStrictEqual(firstPaintFontFaces(ext), [], 'U+01?? starts above basic latin');
  });

  test('the rule: woff2 only, deduped and sorted', () => {
    const css = [
      '@font-face{src:url(/assets/fonts/b.woff2) format("woff2"),url(/assets/fonts/b.woff) format("woff")}',
      '@font-face{src:url(/assets/fonts/a.woff2)}',
      '@font-face{src:url(/assets/fonts/b.woff2);unicode-range:U+0-7F}',
      '@font-face{font-display:auto}',
    ].join('');

    assert.deepStrictEqual(firstPaintFontFaces(css), ['/assets/fonts/a.woff2', '/assets/fonts/b.woff2'], 'one entry per URL, sorted: the emitted HTML must be deterministic');
  });

  test('the rule: a data: URI does not end the src list', () => {
    // `data:font/woff2;base64,…` carries a semicolon of its own: reading the
    // descriptor up to the first `;` would swallow every later source in the face.
    const css = [
      '@font-face{font-family:Brand;',
      'src:url(data:font/woff2;base64,d09GMgABAAAA) format("woff2"),url(/assets/fonts/brand.woff2) format("woff2");',
      'unicode-range:U+0000-00FF}',
    ].join('');

    assert.deepStrictEqual(firstPaintFontFaces(css), ['/assets/fonts/brand.woff2'], 'the real file is found past the inline one, which is no fetch to preload');
  });

  test('the rule: a sheet with no @font-face at all preloads nothing', () => {
    assert.deepStrictEqual(firstPaintFontFaces('.omega-nav{color:red}'), []);
  });

  test('the head renders one preload link per manifest entry', async () => {
    const pages = await buildWith(miniData, {}, 'font-preloads-head');
    const home = pages.get('/');

    assert.ok(home.includes('<link rel="preload" href="/assets/fonts/preload-TEST.woff2" as="font" type="font/woff2" crossorigin/>'), 'the head reads assetManifest.fontPreloads and emits the crossorigin font preload');
  });

  // ─── A page's own sheet reads the theme, and repeats none of it ─────────────
  for (const theme of THEMES) {
    test(`a page's sheet that only reads the theme's variables builds to nothing (${theme})`, async () => {
      const { pages } = await siteCss(
        { 'css/pages/card/index.scss': "@use 'config' as *;\n" },
        resolveThemeLayers({ activeTheme: theme, themesDir: THEMES_DIR }),
      );

      assertHolds(pages['card/index'] ?? '', '');
    });

    test(`Bootstrap's rules are in the main sheet once (${theme})`, () => {
      assertBootstrapOnce(compileMain(path.join(THEMES_DIR, theme)).css);
    });
  }

  test('a page\'s sheet that uses a value and a mixin of the theme holds its own rule alone', async () => {
    const { pages } = await siteCss({ 'css/pages/card/index.scss': PAGE_SHEET });

    assertHolds(pages['card/index'], PAGE_RULES);
  });

  test('the same sheet builds on a brand\'s own theme that forwards omega\'s and has no config of its own', async () => {
    const { pages } = await siteCss({ 'css/pages/card/index.scss': PAGE_SHEET }, [path.join(THEMING, 'partial-theme'), BASE_THEME]);

    assertHolds(pages['card/index'], PAGE_RULES);
  });

  for (const theme of ['newsflash', 'neobrutalism']) {
    test(`no page sheet the theme ships repeats Bootstrap (${theme})`, async () => {
      const { pages } = await siteCss({}, packagedChain(theme));
      assert.ok(pages.index && pages['pricing/index'], 'the theme has a sheet for the home page and one for the prices');

      const repeats = Object.keys(pages).filter((page) => pages[page].includes('--bs-body-bg:'));
      assert.deepStrictEqual(repeats, []);
    });
  }

  test('a brand\'s values in one small file reach its main sheet and a page\'s, and the main sheet is as with the values in main.scss', async () => {
    const shared = await siteCss({
      'css/_knobs.scss': "@forward 'config' with ($border-radius: 1rem);\n",
      'css/main.scss': "@use 'knobs';\n@use 'omega:main';\n",
      'css/pages/card/index.scss': "@use '../../knobs' as *;\n.my-card { border-radius: $border-radius; }\n",
    });
    const inMain = await siteCss({ 'css/main.scss': "@use 'omega:main' with ($border-radius: 1rem);\n" });

    assertHolds(shared.pages['card/index'], '.my-card{border-radius:1rem}');
    assert.ok(squeezed(shared.main).includes('--bs-border-radius:1rem'), 'the main sheet has the brand\'s value');
    assert.ok(shared.main === inMain.main, `the main sheet has ${shared.main.length} characters, and ${inMain.main.length} with the value in main.scss`);
  });

  test('a section\'s rule is in the main sheet with the brand\'s value, and Bootstrap is in there once', async () => {
    const { main } = await siteCss({
      'css/main.scss': "@use 'omega:main' with ($border-radius: 1rem);\n",
      '_sections/offer/section.html': '<section class="my-offer"></section>\n',
      '_sections/offer/section.scss': "@use 'config' as *;\n.my-offer { border-radius: $border-radius; }\n",
    });

    assert.ok(squeezed(main).includes('.my-offer{border-radius:1rem}'), 'the section has the brand\'s corner radius');
    assertBootstrapOnce(main);
  });

  // ─── App panels: the statgrid reflows to its CONTAINER ──────────────────────
  test('statgrid: columns come from the container, never the viewport', () => {
    const warnings = [];
    const css = sass.compile(path.join(THEMES_DIR, 'classy', 'css', 'app', '_panels.scss'), {
      logger: { warn: (message) => warnings.push(message), debug: () => {} },
    }).css;

    assert.deepStrictEqual(warnings, [], 'the app panel floor compiles clean');

    // The whole partial is viewport-free: nested in a half-width card, the
    // statgrid reflows off ITS OWN width.
    assert.ok(!css.includes('@media'), 'no viewport media query in the app panel vocabulary');

    const tracks = css.match(/grid-template-columns:[^;]+;/g) || [];
    assert.strictEqual(tracks.length, 1, 'one track definition, no breakpoint variant');
    assert.ok(tracks[0].includes('auto-fit'), 'intrinsic sizing fits as many cells as the container holds');
    assert.ok(tracks[0].includes('var(--omega-statgrid-cols'), 'the --omega-statgrid-cols knob still caps the column count');

    // Hairlines can't count columns (the reflow decides how many land
    // per row), so cells draw their own rules and the card clips the outer ones.
    assert.ok(!css.includes('nth-child'), 'no column-count-dependent divider selectors');
    assert.ok(css.includes('overflow: hidden'), 'the card still clips to its rounded frame');
  });

  // ─── Section rhythm: nav clearance rides first-of-TYPE ──────────────────────
  test('the first section takes nav clearance by TYPE, so a preceding div cannot steal it', () => {
    const warnings = [];
    const css = sass.compile(path.join(THEMES_DIR, 'classy', 'css', 'layout', '_general.scss'), {
      logger: { warn: (message) => warnings.push(message), debug: () => {} },
    }).css;

    assert.deepStrictEqual(warnings, [], 'the layout floor compiles clean');

    // /pricing opens with the promo-banner <div> before its hero, and a blog post
    // with the read-progress bar: under :first-child neither hero would match, so
    // those pages would start ~5rem tighter than /about. (No page JS touches this
    // element: the banner pushes the nav alone, and the sheet holds the room.)
    assert.match(css, /main > section:first-of-type/, 'the hero is the first section OF ITS TYPE, not the first child');
    assert.match(css, /main > article:first-of-type/, 'a blog post opens with an <article> and clears the nav too');
    assert.ok(!/main > (section|article):first-child/.test(css), 'no first-child clearance left to lose to a leading div');

    // Both the base and the ≥992px step carry the clearance.
    assert.strictEqual((css.match(/main > section:first-of-type/g) || []).length, 2, 'clearance set at both breakpoints');
  });

  test("a blog post hands its nav clearance to the dot band, so the dots open the page like every other hero", () => {
    const css = sass.compile(path.join(THEMES_DIR, 'classy', 'css', 'layout', '_general.scss'), {
      logger: { warn: () => {}, debug: () => {} },
    }).css;

    // Held by the <article>, the band would start 10rem down and the dots
    // would read detached from the nav.
    const band = 'main > article:first-of-type:has(> .omega-dotgrid:first-child)';
    assert.ok(css.includes(`${band} {\n  padding-top: 0;`), 'the article gives up the clearance');
    assert.ok(css.includes(`${band} > .omega-dotgrid:first-child`), 'the band takes it instead');

    // Same numbers as every other opener, at both breakpoints (one mixin).
    const openerClearance = css.match(/padding-top: 10rem;/g) || []; // the breakout utility's !important twin is a different rule
    const openerClearanceLg = css.match(/padding-top: 12rem;/g) || [];
    assert.strictEqual(openerClearance.length, 2, 'the section opener and the post band clear the nav by the same 10rem');
    assert.strictEqual(openerClearanceLg.length, 2, 'and by the same 12rem at ≥992px');
  });

  test('a blog post wears the dotfield behind its masthead only, never behind the prose', () => {
    const post = fs.readFileSync(path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'blog', 'post.html'), 'utf8');

    // The read surface stays still: the <article> itself carries no dot grid
    // (it wraps the prose), and the ONE dotfield band closes before the
    // content column opens.
    assert.match(post, /<article\{% unless/, 'the post still opens with the <article> the section rhythm names');
    assert.ok(!/<article[^>]*omega-dotgrid/.test(post), 'no dot grid on the article: dots behind body text is the thing we fixed');

    const bands = post.match(/data-omega-dotfield[ >]/g) || [];
    assert.strictEqual(bands.length, 1, 'exactly one dotfield band on a post');
    assert.match(post, /<div class="omega-dotgrid" data-omega-dotfield>/, 'the band carries the same contract as every other hero');
    assert.ok(post.indexOf('<div class="omega-dotgrid" data-omega-dotfield>') < post.indexOf('blog-post-content'), 'the band sits above the prose column');
  });
});
