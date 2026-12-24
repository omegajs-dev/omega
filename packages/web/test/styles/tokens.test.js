/**
 * The token layer: the design-token contract that survives any skin pass.
 *
 * The token SHEET compiles clean under modern sass (zero deprecations, the bar
 * for all new css), the build emits the brand ramp into <head> AFTER the bundles
 * (cascade-winning) only when brand.color is real, and the controls painted from
 * the tokens can be seen on a really built page, in both modes.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const sass = require('sass');

const { composeBrandTokens } = require('../../dist/vendor/devkit/brand-tokens.js');
const { brandPage } = require('../lib/brand-page.js');
const { buildWith: sharedBuildWith, miniData } = require('../lib/build.js');
const { builtSite, builtPage, contrast, PLATFORMS } = require('../lib/built-page.js');
const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');

// This file's builds, by its own name
const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'tokens-test');

const SHARING = path.join(CORE_DIR, 'js', 'core', 'social-sharing.js');
const ICONS = path.join(WEB, 'runtime', 'icons.js');

const MODES = ['light', 'dark'];

// The accent of a site whose brand names no color
const DEFAULT_ACCENT = { light: [37, 99, 235], dark: [84, 132, 239] };

// The contrast a control's shape needs to be seen, by WCAG 1.4.11
const SEEN = 3;

/** One sheet compiled on its own, its warnings unheard. */
const compiled = (...file) => sass.compile(path.join(...file), { quietDeps: true, logger: { warn: () => {}, debug: () => {} } }).css;

/** What a sheet sets a property to where it sets it last. */
const lastValue = (css, property) => css.slice(css.lastIndexOf(`${property}:`)).match(/^[^:]+:\s*([^;}]+)/)?.[1];

/** Each accent a rule of a sheet sets, with the channels that same rule sets beside it. */
function accentTwins(css) {
  const valueIn = (block, name) => block.match(new RegExp(`(?:^|[;\\s])${name}:\\s*([^;]+)`))?.[1].trim();

  return [...css.matchAll(/\{([^{}]*)\}/g)]
    .map(([, block]) => ({ accent: valueIn(block, '--omega-accent'), channels: valueIn(block, '--omega-accent-rgb') }))
    .filter(({ accent }) => accent !== undefined);
}

/** A hex color spelled as its `-rgb` twin is: red, green and blue. */
function channelsOf(hex) {
  const long = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex;

  return long.match(/[0-9a-f]{2}/gi).map((pair) => parseInt(pair, 16)).join(', ');
}

/** A painted color stands out from what is behind it. */
function assertSeen(paint, behind, what) {
  assert.ok(paint, `${what} is painted`);
  const ratio = contrast(paint, behind);
  assert.ok(ratio >= SEEN, `${what}, ${paint} on ${behind}, is ${ratio.toFixed(2)} to 1`);
}

/** Wait until a slider says how much of it is filled. A pixel of its handle's place is far under a hundredth. */
const filledTo = (t, shown, slider, part) => t.waitFor(async () => {
  const fill = await shown.fill(slider);
  assert.ok(Math.abs(fill - part) < 0.01, `${slider} says ${fill}, not ${part}`);
}, { timeout: SPAWN_TIMEOUT });

describe('tokens', () => {
  // ─── Token sheet ─────────────────────────────────────────────────────────────

  test('token sheet compiles clean: modern sass, ZERO deprecations, full plumbing', () => {
    const warnings = [];
    const result = sass.compile(path.join(CORE_DIR, 'css', 'tokens', '_index.scss'), {
      logger: { warn: (message) => warnings.push(message), debug: () => {} },
    });

    assert.deepStrictEqual(warnings, [], 'new core css never warns');
    assert.match(result.css, /--omega-ground/);
    assert.match(result.css, /--omega-accent: #2563eb/, 'classy v2 placeholder accent (light)');
    assert.match(result.css, /--omega-accent: #5484ef/, 'classy v2 placeholder accent (dark variant)');
    assert.match(result.css, /--omega-font-marketing/, 'type pairing slots present');
    assert.match(result.css, /--omega-chart-6: #6a7f2b/, 'the categorical ramp runs to six (light)');
    assert.match(result.css, /--omega-chart-6: #a9c153/, 'and carries its own dark values');
    assert.match(result.css, /prefers-color-scheme: dark/, 'OS preference carries');
    assert.match(result.css, /data-bs-theme=['"]?dark/, 'appearance.js stamp beats OS: dark');
    assert.match(result.css, /data-bs-theme=['"]?light/, 'appearance.js stamp beats OS: light');
  });

  // The success token owns the hue, so the uptime bars match the status line in
  // both modes: every theme's root bridge re-points Bootstrap's variable at it
  // (hex AND the -rgb channels the translucency utilities paint from) AFTER
  // Bootstrap compiles, so the bridge wins.
  test('one success token site-wide: every theme bridges Bootstrap onto it', () => {
    const LEVELS = [['success', 'ok'], ['warning', 'warn'], ['danger', 'danger']];

    for (const theme of ['classy', 'newsflash', 'neobrutalism']) {
      const css = compiled(THEMES_DIR, theme, '_theme.scss');

      for (const [level, token] of LEVELS) {
        for (const [property, value] of [[`--bs-${level}`, `var(--omega-${token})`], [`--bs-${level}-rgb`, `var(--omega-${token}-rgb)`]]) {
          assert.strictEqual(lastValue(css, property), value, `${theme}: the LAST ${property} is the token bridge, not Bootstrap's compiled hex`);
        }
      }
    }
  });

  // Each theme on its own Bootstrap, the starter and the bare one included.
  test('every theme paints Bootstrap\'s primary in the accent, and each accent it sets has its -rgb twin', () => {
    for (const theme of ['_template', 'bootstrap', 'classy', 'newsflash', 'neobrutalism']) {
      const css = compiled(THEMES_DIR, theme, '_theme.scss');

      assert.strictEqual(lastValue(css, '--bs-primary'), 'var(--omega-accent)', `${theme}: the LAST --bs-primary is the accent`);
      assert.strictEqual(lastValue(css, '--bs-primary-rgb'), 'var(--omega-accent-rgb)', `${theme}: and so are the channels an opacity is mixed from`);
      for (const { accent, channels } of accentTwins(css)) {
        assert.strictEqual(channels, channelsOf(accent), `${theme}: ${accent} and its twin are one color`);
      }
      // The other two fill it from a color of their own
      if (!['newsflash', 'neobrutalism'].includes(theme)) {
        assert.match(css, /\.btn-primary \{[^}]*--bs-btn-bg: var\(--omega-accent\)/, `${theme}: the primary button is the accent too`);
      }
    }

    const shipped = accentTwins(compiled(CORE_DIR, 'css', 'tokens', '_index.scss'));
    assert.deepStrictEqual([...new Set(shipped.map(({ accent, channels }) => `${accent} is ${channels}`))], [
      '#2563eb is 37, 99, 235', '#5484ef is 84, 132, 239',
    ], 'the accent a brand with no color wears, light and dark');
  });

  test('every status hue ships its -rgb twin, in both modes', () => {
    const css = compiled(CORE_DIR, 'css', 'tokens', '_index.scss');

    for (const token of ['ok', 'warn', 'danger']) {
      const hues = css.match(new RegExp(`--omega-${token}: #[0-9a-f]{6}`, 'g')) || [];
      const channels = css.match(new RegExp(`--omega-${token}-rgb: \\d+, \\d+, \\d+`, 'g')) || [];
      assert.ok(hues.length >= 2, `--omega-${token} carries a light AND a dark value`);
      assert.strictEqual(channels.length, hues.length, `--omega-${token}-rgb tracks it stamp for stamp: a lone hue lets the two drift apart`);
    }
  });

  test('main.scss wires the token sheet ahead of the theme', () => {
    const fs = require('node:fs');
    const main = fs.readFileSync(path.join(CORE_DIR, 'css', 'main.scss'), 'utf8');
    const tokensAt = main.indexOf("@use 'tokens/index'");
    const themeAt = main.indexOf("@use 'omega:theme'");
    assert.ok(tokensAt !== -1, 'tokens sheet is used');
    assert.ok(tokensAt < themeAt, 'tokens emit before the theme so themes can override');
  });

  // ─── Head emission ───────────────────────────────────────────────────────────

  test('brand.color → inline --omega-accent ramp in <head>, after the css bundles', async () => {
    const pages = await buildWith({
      ...miniData,
      brand: { ...miniData.brand, color: '#d6336c' },
    });
    const html = pages.get('/pricing');

    assert.ok(html.includes('--omega-accent:#d6336c'), 'ramp emitted from brand.color');
    assert.ok(html.includes('--omega-accent-ink:#ffffff'), 'derived ink emitted');
    assert.ok(html.indexOf('--omega-accent:') > html.indexOf('main-TEST.css'), 'inline ramp comes after the bundles so it wins the cascade');

    // The dark-variant ramp rides the same stamp plumbing as the token sheet.
    const darkRamp = composeBrandTokens('#d6336c').dark;
    assert.ok(html.includes(`--omega-accent:${darkRamp.accent}`), 'dark ramp emitted');
    assert.match(html, /prefers-color-scheme: dark[\s\S]*?--omega-accent:/, 'dark ramp carries the OS preference');
    assert.match(html, /data-bs-theme='dark'[\s\S]*?--omega-accent:/, 'dark ramp behind the explicit stamp');

    // Every block of the ramp carries the channels an opacity of the accent is mixed from.
    const twins = accentTwins(html);
    assert.strictEqual(twins.find(({ accent }) => accent === '#d6336c').channels, '214, 51, 108', 'the brand\'s own channels in light');
    assert.ok(twins.some(({ accent }) => accent === darkRamp.accent), 'and a dark block beside it');
    for (const { accent, channels } of twins) assert.strictEqual(channels, channelsOf(accent), `${accent} and its twin are one color`);
  });

  test('no brand.color → no inline ramp (the sheet placeholder stands)', async () => {
    const pages = await buildWith({ ...miniData });
    const html = pages.get('/pricing');
    assert.ok(!html.includes('--omega-accent:'), 'nothing emitted without a usable color');
  });
});

// Last in the file: once no Chrome is found, every case after it skips too.
describe('controls', () => {
  // Each build pays its cost here, never inside a case's own limit
  before(async () => {
    await builtSite();
    await builtSite('newsflash');
  });

  for (const mode of MODES) {
    test(`every icon of a blog post's share bar is seen on its button (${mode})`, async (t) => {
      const shown = await builtPage('/blog/hello', {
        mode,
        open: brandPage,
        modules: { sharing: SHARING, icons: ICONS },
        config: { ...PAGE_CONFIG, socialSharing: { config: { defaultPlatforms: PLATFORMS } } },
      });
      await shown.call(({ sharing, icons, omega }) => {
        omega.icons.start({ resolve: icons.createIconResolver({ development: false }) }, document);
        sharing.default({ omega });
      });
      await t.waitFor(async () => {
        const drawn = await shown.call(() => document.querySelector('[data-social-share]').querySelectorAll('svg').length);
        assert.strictEqual(drawn, PLATFORMS.length, 'every icon of the bar is drawn');
      }, { timeout: SPAWN_TIMEOUT });

      const unseen = {};
      for (const platform of PLATFORMS) {
        const [button, icon] = await shown.face(`.social-share-${platform}`);
        const ratio = contrast(icon, button);
        if (ratio < SEEN) unseen[platform] = `${icon} on ${button}, ${ratio.toFixed(2)} to 1`;
      }
      assert.deepStrictEqual(unseen, {}, 'no icon sinks into its button');
    });

    test(`a slider's fill and its handle's edge are seen, on the page and on a card (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode });

      for (const slider of ['#slider-page', '#slider-card']) {
        const [[behind, fill], [, edge]] = await shown.down(slider, 0.25, 0.5);
        assertSeen(fill, behind, `the fill of ${slider}`);
        assertSeen(edge, behind, `the edge of the handle of ${slider}`);
      }
    });

    test(`every word of a group with a selected button is read on the tray or the card it lies on (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode });
      const words = ['#day', '#week', '#month', '#email', '#push'];
      const [{ ground: page }, ...painted] = await shown.colors('#ground', ...words);

      painted.forEach(({ word, ground }, index) => {
        assertSeen(word, ground, `the word of ${words[index]}`);
        assert.notDeepStrictEqual(ground, page, `${words[index]} lies on the group, not on the page`);
      });
    });

    test(`an icon in the brand's color is seen on both of its light tints (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode });
      const icons = ['#icon-on-opacity', '#icon-on-soft'];
      const [{ ground: solid }, ...painted] = await shown.colors('#accent', ...icons);

      painted.forEach(({ word, ground }, index) => {
        assert.notDeepStrictEqual(ground, solid, `${icons[index]} lies on a tint, not on the solid brand color`);
        assertSeen(word, ground, icons[index]);
      });
    });

    test(`brand.color paints the slider, a half-checked box, an active list item and bg-primary (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode, color: '#c2410c' });
      await shown.call(() => { document.querySelector('#half').indeterminate = true; });

      const controls = ['#half', '#listed', '#solid'];
      const [{ ground: accent }, ...painted] = await shown.colors('#accent', ...controls);
      assert.notDeepStrictEqual(accent, DEFAULT_ACCENT[mode], 'the ramp is the brand\'s own');
      painted.forEach(({ ground }, index) => assert.deepStrictEqual(ground, accent, `${controls[index]} is the brand's accent`));

      // What the browser draws inside a slider computes to nothing a page can read, so it is held beside a painted accent
      const [[, swatch]] = await shown.down('#accent', 0.5);
      const [[, fill], [, edge]] = await shown.down('#slider-page', 0.25, 0.5);
      assert.deepStrictEqual(fill, swatch, 'the fill is the brand\'s accent');
      assert.deepStrictEqual(edge, swatch, 'and so is the edge of the handle');
    });
  }

  test('the fill stands at the value, and follows one a script sets with no event', async (t) => {
    const shown = await builtPage('/controls');
    await filledTo(t, shown, '#slider-ten', 0.5);

    await shown.call(() => { document.querySelector('#slider-ten').value = 18; });
    await filledTo(t, shown, '#slider-ten', 0.8);
  });

  test('a slider added after the page has loaded is filled to its value', async (t) => {
    const shown = await builtPage('/controls');
    await shown.call(() => {
      document.querySelector('#slider-page').insertAdjacentHTML('afterend', '<input type="range" class="form-range" id="slider-late" min="0" max="100" value="25">');
    });

    await filledTo(t, shown, '#slider-late', 0.25);
  });

  test('a handle with no timeline, as in an older browser, leaves a groove with no brand color', async (t) => {
    const shown = await builtPage('/controls');
    await shown.page.addStyleTag({ content: '#slider-page::-webkit-slider-thumb { view-timeline: none !important; }' });
    await filledTo(t, shown, '#slider-page', -1);

    const [[, accent]] = await shown.down('#accent', 0.5);
    const [[, before], [, after]] = await shown.down('#slider-page', 0.25, 0.75);
    assert.ok(before, 'the groove is still painted');
    assert.deepStrictEqual(before, after, 'in one color on both sides of the handle');
    assert.notDeepStrictEqual(before, accent, 'and that color is not the brand\'s');
  });

  test('the card moves to the newly selected button alone, and a group with nothing selected has no tray', async () => {
    const shown = await builtPage('/controls');
    await shown.call(() => {
      document.querySelector('#week').classList.remove('active');
      document.querySelector('#month').classList.add('active');
      document.querySelector('#push').click();
    });

    const grounds = async (...selectors) => (await shown.colors(...selectors)).map(({ ground }) => ground);
    const [card, tray, page] = await grounds('#raised', '#tray', '#ground');
    assert.deepStrictEqual(await grounds('#day', '#week', '#month'), [tray, tray, card], 'moved by `.active`');
    assert.deepStrictEqual(await grounds('#email', '#push'), [tray, card], 'moved by a radio');
    assert.deepStrictEqual(await grounds('#unselected'), [page], 'nothing selected lies on the page itself');
  });

  for (const theme of [undefined, 'newsflash']) {
    test(`a button reached by keyboard shows a ring (${theme ?? 'the default theme'})`, async (t) => {
      const { call, page } = await builtPage('/controls', { theme });
      const ring = (id) => call((_, name) => {
        const { outlineStyle, boxShadow } = getComputedStyle(document.getElementById(name));
        return `${outlineStyle} ${boxShadow}`;
      }, id);

      for (const [before, id] of [['slider-ten', 'day'], ['day', 'week'], ['redo', 'send'], ['send', 'more'], ['more', 'bare'], ['bare', 'monthly']]) {
        const plain = await ring(id);
        await page.focus(`#${before}`);
        await page.keyboard.press('Tab');
        // The ring fades in
        await t.waitFor(async () => assert.notStrictEqual(await ring(id), plain, `#${id} looks the same with the keyboard on it`));
      }
    });
  }

  for (const theme of [undefined, 'newsflash', 'neobrutalism']) {
    test(`a plain link takes the hover shade of the accent under the pointer (${theme ?? 'the default theme'})`, async () => {
      const { colors, page } = await builtPage('/controls', { theme });
      const [{ ground: accent }, { ground: hover }, { word: rest }] = await colors('#accent', '#accent-hover', '#link');
      assert.deepStrictEqual(rest, accent, 'the accent itself at rest');

      await page.hover('#link');
      const [{ word }] = await colors('#link');
      assert.deepStrictEqual(word, hover);
    });
  }

  test('newsflash: a selected outline button of a group stands out from the others', async () => {
    for (const mode of MODES) {
      const shown = await builtPage('/controls', { theme: 'newsflash', mode });
      const [day, week, month] = await shown.colors('#day', '#week', '#month');

      assertSeen(week.ground, day.ground, `the selected button beside the one before it (${mode})`);
      assertSeen(week.ground, month.ground, `the selected button beside the one after it (${mode})`);
    }
  });
});
