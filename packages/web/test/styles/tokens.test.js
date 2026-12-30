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

const { composeBrandTokens, parseHex, DEFAULT_BRAND_COLOR } = require('../../dist/vendor/devkit/brand-tokens.js');
const { setMedia } = require('../../dist/vendor/devkit/test/case-page.js');
const { brandPage } = require('../lib/brand-page.js');
const { buildWith: sharedBuildWith, miniData } = require('../lib/build.js');
const { builtSite, builtPage, contrast, sameColor, OUTLINES, PLATFORMS, WITH_SHEET, WITH_RULES } = require('../lib/built-page.js');
const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');

// This file's builds, by its own name
const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'tokens-test');

const SHARING = path.join(CORE_DIR, 'js', 'core', 'social-sharing.js');
const ICONS = path.join(WEB, 'runtime', 'icons.js');

const MODES = ['light', 'dark'];

// The accent of a site whose brand names no color
const DEFAULT_ACCENT = { light: [37, 99, 235], dark: [84, 132, 239] };

// The contrast a control's shape needs to be seen, by WCAG 1.4.11, and a word on a filled shape to be read, by 1.4.3
const SEEN = 3;
const READ = 4.5;

// The brand color that is hard to see on each mode's page: a yellow too pale, a blue too deep
const HARD_TO_SEE = [['light', '#FFD600'], ['dark', '#0000FF']];

// The page's checked box, picked radio button and half-checked box, and its switch that is on
const MARKED = ['#box-page', '#radio', '#half'];
const SWITCH_ON = '#switch-page';

// What `face` reads of a control: a box's core, since the frame of a round button stands in the
// corners of a wider part, and each half of a switch
const CORE = { from: 0.4, to: 0.6 };
const NEAR = { to: 0.5 };
const FAR = { from: 0.5 };

// Every mark of the page, with the part of its control it stands in
const MARKS = [...MARKED.map((control) => [control, CORE]), [SWITCH_ON, FAR]];

// Each theme, with a shape filled with the brand's color that has words on it. Newsflash and
// neobrutalism fill their primary button from a color of the theme's own, so a badge stands in.
const FILLED = [['classy', '#primary'], ['newsflash', '#badge'], ['neobrutalism', '#badge']];

// Where an outline button lies on the page of controls, and the ones that are a gray or a status color
const PLACES = ['page', 'card'];
const TONED = ['secondary', 'success', 'danger', 'warning', 'info'];

// The page of controls, alone and with a sheet of its own that repeats Bootstrap's rules after the theme's
const OUTLINE_PAGES = ['/controls', WITH_RULES];

// Each theme's outline buttons that are read at rest too, and so as a toggle that is not selected, which keeps
// that look under the pointer. Classy makes the light and the dark one for a place that is dark or light in both modes.
const READ_AT_REST = {
  classy: OUTLINES.filter((name) => !['light', 'dark'].includes(name)),
  newsflash: OUTLINES,
  neobrutalism: OUTLINES,
};
const LOOKS = ['rest', 'hovered', 'pressed'];

// Neobrutalism's words, its cards and its wells
const NEOBRUTALISM = {
  light: { ink: [17, 17, 17], surface: [255, 255, 255], well: [244, 241, 228] },
  dark: { ink: [245, 245, 245], surface: [31, 31, 37], well: [37, 37, 45] },
};

// How far into an outline button its edge is read: past the round corner and before the letters, so
// that no letter is taken for an edge that is missing
const BEFORE_WORD = 0.12;

// Chrome paints a few pixels of a round edge a step apart from one picture of a page to the next. The
// thinnest part of a control, its frame, is many times more of its picture than this.
const SOFT_EDGES = 0.01;

/** One sheet compiled on its own, its warnings unheard. */
const compiled = (...file) => sass.compile(path.join(...file), { quietDeps: true, logger: { warn: () => {}, debug: () => {} } }).css;

/** What a sheet sets a property to where it sets it last. */
const lastValue = (css, property) => css.slice(css.lastIndexOf(`${property}:`)).match(/^[^:]+:\s*([^;}]+)/)?.[1];

/** Each value a rule of a sheet sets a color to, with the channels that same rule sets beside it. */
function twinsOf(css, name) {
  const valueIn = (block, property) => block.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`))?.[1].trim();

  return [...css.matchAll(/\{([^{}]*)\}/g)]
    .map(([, block]) => ({ color: valueIn(block, name), channels: valueIn(block, `${name}-rgb`) }))
    .filter(({ color }) => color !== undefined);
}

/** A hex color's red, green and blue, 0 to 255. */
const channelsOf = (hex) => Object.values(parseHex(hex));

/** What a css text sets under one mode's explicit stamp. */
const stampedBlock = (css, mode) => css.match(new RegExp(`data-bs-theme=['"]?${mode}['"]?\\]\\s*\\{([^}]*)\\}`))[1];

/** The colors of the page, of a card and of the gray well in one mode, as the token sheet sets them. */
function groundsOf(mode) {
  const block = stampedBlock(compiled(CORE_DIR, 'css', 'tokens', '_index.scss'), mode);

  return ['--omega-ground', '--omega-surface', '--omega-surface-2'].map((token) => channelsOf(lastValue(block, token)));
}

/** A painted color stands out from what is behind it. */
function assertSeen(paint, behind, what, enough = SEEN) {
  assert.ok(paint, `${what} is painted`);
  const ratio = contrast(paint, behind);
  assert.ok(ratio >= enough, `${what}, ${paint} on ${behind}, is ${ratio.toFixed(2)} to 1`);
}

/** Every shade `shadesOf` names in a mode's ramp of a `brand.color`, beside the grounds it lies on, that is not seen on one of them. */
function unseenShades(shadesOf) {
  const grounds = { light: groundsOf('light'), dark: groundsOf('dark') };
  const unseen = [];

  // Every three-digit hex: each hue, at each strength and lightness
  for (let digits = 0; digits <= 0xfff; digits += 1) {
    const color = `#${digits.toString(16).padStart(3, '0')}`;
    const { dark, ...light } = composeBrandTokens(color);

    for (const [mode, ramp] of Object.entries({ light, dark })) {
      for (const [shade, under] of shadesOf(ramp, grounds[mode])) {
        for (const ground of under) {
          if (contrast(channelsOf(shade), ground) < SEEN) unseen.push(`${color} is ${shade} on ${ground} (${mode})`);
        }
      }
    }
  }

  return unseen;
}

/** The page of controls with its half-checked box half checked, which no markup can say. */
async function controlsPage(options) {
  const shown = await builtPage('/controls', options);
  await shown.call(() => { document.querySelector('#half').indeterminate = true; });
  return shown;
}

/** A button's word color and the color under it, at rest, under the pointer and pressed. */
async function looksOf({ call, colors, page }, button) {
  const [rest] = await colors(button);
  await page.hover(button);
  const [hovered] = await colors(button);
  await page.mouse.down();
  const [pressed] = await colors(button);
  assert.ok(await call((_, selector) => document.querySelector(selector).matches(':hover:active'), button), `the pointer is down on ${button}`);
  await page.mouse.up();

  return { rest, hovered, pressed };
}

/** The outline buttons of these names, on the page and on a card, or the toggles in their look. */
const outlines = (names, kind = 'outline') => names.flatMap((name) => PLACES.map((place) => `#${kind}-${name}-${place}`));

/** Each of these words, by what it is, that is hard to read where it is painted. */
const unread = (painted) => Object.fromEntries(Object.entries(painted)
  .filter(([, { word, ground }]) => contrast(word, ground) < READ)
  .map(([what, { word, ground }]) => [what, `${word} on ${ground}, ${contrast(word, ground).toFixed(2)} to 1`]));

/** Each of these buttons whose words are hard to read in one of these looks. */
async function hardToRead(shown, buttons, looks) {
  const hard = {};

  for (const button of buttons) {
    const painted = await looksOf(shown, button);
    for (const look of looks) Object.assign(hard, unread({ [`${button} ${look}`]: painted[look] }));
  }

  return hard;
}

/** Runs in the page: open the account's API section with every tab of its MCP card at once, and name the copy button on each dark code box. */
function openCodeBoxes() {
  document.querySelectorAll('.account-section').forEach(($section) => $section.classList.toggle('d-none', $section.id !== 'api-keys-section'));
  document.querySelectorAll('#mcp-card .tab-pane').forEach(($pane) => $pane.classList.add('show', 'active'));
  // A section fades in as it opens, and is read once it has
  document.querySelector('#api-keys-section').getAnimations().forEach((fade) => fade.finish());

  return [...document.querySelectorAll('#mcp-card pre ~ [data-omega-copy]')].map(({ dataset }) => `[data-omega-copy="${dataset.omegaCopy}"]`);
}

/** Put the page in the system's light high contrast palette, which puppeteer's own call for a media feature refuses. */
async function useHighContrast({ call, page }) {
  const session = await page.createCDPSession();
  await session.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'forced-colors', value: 'active' }, { name: 'prefers-color-scheme', value: 'light' }],
  });
  assert.ok(await call(() => matchMedia('(forced-colors: active)').matches), 'the palette is in force');
}

/** The share of a picture's pixels that are of another color than in its twin, from 0 to 1. */
function repainted(picture, twin) {
  const pixels = Array.from({ length: picture.length / 3 }, (_, index) => [index * 3, (index + 1) * 3]);

  return pixels.filter((at) => !sameColor(picture.subarray(...at), twin.subarray(...at))).length / pixels.length;
}

/** A control's own fill, and the color of the mark painted on it in one part, undefined where that shows none. */
async function markOn(shown, control, part) {
  const [{ ground: fill }] = await shown.colors(control);
  const painted = await shown.face(control, part);
  assert.ok(painted.some((paint) => sameColor(paint, fill)), `${control} shows its own fill, ${fill}, and not only ${painted[0]}`);

  return { fill, mark: painted.find((paint) => !sameColor(paint, fill)) };
}

/** Every mark of the page has the color of the words on a shape filled with the brand's color, which is the answer. */
async function assertMarksLikeWords(shown, filled) {
  const [{ word }] = await shown.colors(filled);

  for (const [control, part] of MARKS) {
    const { mark } = await markOn(shown, control, part);
    assert.ok(mark && sameColor(mark, word), `the mark of ${control} is ${mark}, and the words of ${filled} are ${word}`);
  }
  return word;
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
      for (const { color, channels } of twinsOf(css, '--omega-accent')) {
        assert.strictEqual(channels, channelsOf(color).join(', '), `${theme}: ${color} and its twin are one color`);
      }
      // The other two fill it from a color of their own
      if (!['newsflash', 'neobrutalism'].includes(theme)) {
        assert.match(css, /\.btn-primary \{[^}]*--bs-btn-bg: var\(--omega-accent-fill\)/, `${theme}: the primary button is filled with the brand's own color`);
      }
    }

    const shipped = twinsOf(compiled(CORE_DIR, 'css', 'tokens', '_index.scss'), '--omega-accent');
    assert.deepStrictEqual([...new Set(shipped.map(({ color, channels }) => `${color} is ${channels}`))], [
      '#2563eb is 37, 99, 235', '#5484ef is 84, 132, 239',
    ], 'the accent a brand with no color wears, light and dark');
  });

  // Classy and newsflash set these colors from the tokens. The two here set them plain, in one rule with the twin.
  for (const [theme, colors] of [
    ['neobrutalism', ['body-bg', 'body-color', 'emphasis-color', 'secondary-bg', 'tertiary-bg']],
    ['_template', ['body-bg', 'secondary-bg']],
  ]) {
    test(`each of Bootstrap's body colors a theme sets has its -rgb twin, which .text-body and .bg-body-* are painted from (${theme})`, () => {
      const css = compiled(THEMES_DIR, theme, '_theme.scss');

      for (const name of colors) {
        // The theme's own, light and dark, come after Bootstrap's own two
        const own = twinsOf(css, `--bs-${name}`).filter(({ color }) => color.startsWith('#')).slice(-2);
        assert.deepStrictEqual(own.map(({ channels }) => channels), own.map(({ color }) => channelsOf(color).join(', ')), `--bs-${name}`);
      }
    });
  }

  test('every status hue ships its -rgb twin, in both modes', () => {
    const css = compiled(CORE_DIR, 'css', 'tokens', '_index.scss');

    for (const token of ['ok', 'warn', 'danger']) {
      const hues = css.match(new RegExp(`--omega-${token}: #[0-9a-f]{6}`, 'g')) || [];
      const channels = css.match(new RegExp(`--omega-${token}-rgb: \\d+, \\d+, \\d+`, 'g')) || [];
      assert.ok(hues.length >= 2, `--omega-${token} carries a light AND a dark value`);
      assert.strictEqual(channels.length, hues.length, `--omega-${token}-rgb tracks it stamp for stamp: a lone hue lets the two drift apart`);
    }
  });

  test('any brand.color, from black to white, is drawn so that it is seen on the sheet\'s page and card, and a moved one on its well', () => {
    // A color seen on the page and on a card is not moved, and may sink a little into the well
    const unseen = unseenShades(({ accent, accentFill }, [page, card, well]) => [
      [accent, accent === accentFill ? [page, card] : [page, card, well]],
    ]);

    assert.strictEqual(unseen.length, 0, `${unseen.length} cannot be seen, such as ${unseen.slice(0, 5).join('; ')}`);
  });

  test('under the pointer and pressed, any brand.color is seen on the sheet\'s page, card and well', () => {
    const unseen = unseenShades(({ accentHover, accentActive }, grounds) => [[accentHover, grounds], [accentActive, grounds]]);

    assert.strictEqual(unseen.length, 0, `${unseen.length} cannot be seen, such as ${unseen.slice(0, 5).join('; ')}`);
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
    const twins = twinsOf(html, '--omega-accent');
    assert.strictEqual(twins.find(({ color }) => color === '#d6336c').channels, '214, 51, 108', 'the brand\'s own channels in light');
    assert.ok(twins.some(({ color }) => color === darkRamp.accent), 'and a dark block beside it');
    for (const { color, channels } of twins) assert.strictEqual(channels, channelsOf(color).join(', '), `${color} and its twin are one color`);
  });

  test('every value of the brand\'s ramp stands in <head> under its property, in both modes', async () => {
    const html = (await buildWith({ ...miniData, brand: { ...miniData.brand, color: '#FFD600' } })).get('/pricing');
    const { dark, ...light } = composeBrandTokens('#FFD600');

    for (const [mode, ramp] of Object.entries({ light, dark })) {
      const printed = stampedBlock(html, mode).split(';').map((declaration) => declaration.trim());
      // accentFillRgb is --omega-accent-fill-rgb
      const expected = Object.entries(ramp).map(([key, value]) => `--omega-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`);

      assert.deepStrictEqual(printed.sort(), expected.sort(), mode);
    }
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
    await builtSite('neobrutalism');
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
      const shown = await controlsPage({ mode, color: '#c2410c' });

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

    test(`with no brand.color a shape is filled with the accent, in every theme (${mode})`, async () => {
      for (const theme of ['classy', 'newsflash', 'neobrutalism']) {
        // On dark, classy's shades under the pointer and pressed are its own: the words of its button hold them, below
        const parts = theme === 'classy' && mode === 'dark' ? ['', '-rgb'] : ['', '-rgb', '-hover', '-active'];
        const { call } = await builtPage('/controls', { mode, theme });
        const [accent, fill] = await call((_, names) => {
          const root = getComputedStyle(document.documentElement);
          return ['--omega-accent', '--omega-accent-fill'].map((token) => names.map((part) => root.getPropertyValue(`${token}${part}`)));
        }, parts);
        assert.deepStrictEqual(fill, accent, theme);
      }
    });

    test(`the words of an adaptive outline button on an ink panel are read (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode });

      assert.deepStrictEqual(await hardToRead(shown, ['#outline-adaptive-panel', '#toggle-adaptive-panel'], LOOKS), {});
    });

    test(`a page whose sheet reads the theme's variables looks like one with none: the primary button in the brand's color, a field and an empty box in a card's (${mode})`, async () => {
      const parts = ['#accent', '.card', '#primary', '#field', '#box-empty'];
      const alone = await builtPage('/controls', { mode, color: '#c2410c' });
      const shown = await builtPage(WITH_SHEET, { mode, color: '#c2410c' });
      const corner = await shown.call(() => getComputedStyle(document.querySelector('#ground')).borderRadius);
      assert.strictEqual(corner, '10px', 'the rule of the page\'s own sheet is in force');

      const painted = await shown.colors(...parts);
      const [brand, card, button, field, box] = painted;
      assert.deepStrictEqual(button.ground, brand.ground, 'the primary button has the brand\'s color');
      assert.deepStrictEqual(field.ground, card.ground, 'the field has the color of a card');
      assertSeen(field.word, field.ground, 'the words in the field', READ);
      assert.deepStrictEqual(box.ground, card.ground, 'the empty box is not filled');
      assert.deepStrictEqual(painted, await alone.colors(...parts), 'each is as on the page with no sheet');
    });

    test(`a switch that is off is painted the same on a page whose sheet reads the theme's variables (${mode})`, async () => {
      const alone = await (await builtPage('/controls', { mode })).pixels('#switch-off');
      const shown = await (await builtPage(WITH_SHEET, { mode })).pixels('#switch-off');

      assert.strictEqual(shown.length, alone.length, 'the two are of one size');
      const share = repainted(shown, alone);
      assert.ok(share < SOFT_EDGES, `${(share * 100).toFixed(1)}% of the switch is painted in other colors than on the page with no sheet`);
    });

    test(`the gray part beside a field, and the hint in the search box of the top bar and of the blog, are read (${mode})`, async () => {
      const shown = await builtPage('/controls', { mode });
      const [beside] = await shown.colors('#beside');
      const [topBar, blog] = await shown.hints('#search', '#search-blog');

      assert.deepStrictEqual(unread({ 'the gray part': beside, 'the hint in the top bar': topBar, 'the hint in the blog': blog }), {});
    });

    test(`a text and two boxes in Bootstrap's body colors are in the theme's own (neobrutalism, ${mode})`, async () => {
      const shown = await builtPage('/controls', { theme: 'neobrutalism', mode });
      const [text, second, third] = await shown.colors('#text-body', '#bg-secondary', '#bg-tertiary');

      assert.deepStrictEqual({ ink: text.word, surface: second.ground, well: third.ground }, NEOBRUTALISM[mode]);
    });

    for (const theme of Object.keys(READ_AT_REST)) {
      test(`the hint in an empty field is read (${theme}, ${mode})`, async () => {
        const shown = await builtPage('/controls', { theme, mode });
        const [{ word, ground }] = await shown.hints('#field');

        assertSeen(word, ground, 'the hint', READ);
      });

      // A form switches its fields off while it sends, and one it has emptied shows its hint
      test(`a field on an ink panel is read: the hint in an empty one, and the words and the hint of one that is switched off (${theme}, ${mode})`, async () => {
        const shown = await builtPage('/controls', { theme, mode });
        const [words] = await shown.colors('#field-panel-off');
        const [hint, hintOff] = await shown.hints('#field-panel', '#field-panel-off');

        assert.deepStrictEqual(unread({ 'the hint': hint, 'the words switched off': words, 'the hint switched off': hintOff }), {});
      });

      test(`an outline button that is off keeps the color of its words (${theme}, ${mode})`, async () => {
        const buttons = outlines(OUTLINES);
        const changed = {};

        for (const address of OUTLINE_PAGES) {
          const shown = await builtPage(address, { theme, mode, color: '#c2410c' });
          const on = await shown.colors(...buttons);
          await shown.call((_, selector) => { document.querySelectorAll(selector).forEach(($button) => { $button.disabled = true; }); }, buttons.join());

          (await shown.colors(...buttons)).forEach(({ word }, index) => {
            if (!sameColor(word, on[index].word)) changed[`${buttons[index]} on ${address}`] = `${word}, not ${on[index].word}`;
          });
        }
        assert.deepStrictEqual(changed, {});
      });

      test(`the copy button on every dark code box of the account page is seen, and its icon is read (${theme}, ${mode})`, async () => {
        const shown = await builtPage('/dashboard/account', { theme, mode });
        const buttons = await shown.call(openCodeBoxes);
        assert.ok(buttons.length > 0, 'the page has dark code boxes');

        for (const button of buttons) {
          // Its frame or its fill, whichever stands out more
          const [[box, ...shape]] = await shown.down(button, BEFORE_WORD);
          assertSeen(shape.sort((one, other) => contrast(other, box) - contrast(one, box))[0], box, `the button ${button}`);

          const [fill, icon] = await shown.face(button);
          assertSeen(icon, fill, `the icon of ${button}`, READ);
        }
      });
    }

    for (const address of OUTLINE_PAGES) {
      test(`the edge of a gray, green, red, orange and teal outline button is seen, on the page and on a card (${mode}, ${address})`, async () => {
        const shown = await builtPage(address, { mode });

        for (const button of outlines(TONED)) {
          const [[behind, edge]] = await shown.down(button, BEFORE_WORD);
          assertSeen(edge, behind, `the edge of ${button}`);
        }
      });

      for (const [theme, atRest] of Object.entries(READ_AT_REST)) {
        test(`the words of every outline button, and of a toggle that is not selected, are read on the page and on a card (${theme}, ${mode}, ${address})`, async () => {
          const shown = await builtPage(address, { theme, mode });
          const others = OUTLINES.filter((name) => !atRest.includes(name));

          assert.deepStrictEqual({
            ...await hardToRead(shown, [...outlines(atRest), ...outlines(atRest, 'toggle')], LOOKS),
            ...await hardToRead(shown, outlines(others), ['hovered', 'pressed']),
          }, {});
        });
      }
    }
  }

  // The mode a page shows: the system's own, or the visitor's choice over a system in the other one
  for (const [mode, system] of [['light'], ['dark'], ['light', 'dark'], ['dark', 'light']]) {
    test(`the words of a primary button are read at rest, under the pointer and pressed, in omega's own blue (${mode}, ${system ? `chosen on a ${system} system` : 'as the system is'})`, async () => {
      const painted = [];

      for (const color of [undefined, DEFAULT_BRAND_COLOR]) {
        const shown = await builtPage('/controls', { mode, color });
        if (system) await setMedia(shown.page, { 'prefers-color-scheme': system });
        else await shown.call(() => { document.documentElement.removeAttribute('data-bs-theme'); });

        const looks = await looksOf(shown, '#primary');
        for (const [when, { word, ground }] of Object.entries(looks)) assertSeen(word, ground, `the words, ${when}`, READ);
        assert.strictEqual(new Set(Object.values(looks).map(({ ground }) => ground.join())).size, 3, 'the button answers the pointer and the press');
        painted.push(looks);
      }

      assert.deepStrictEqual(painted[0], painted[1], 'the shades classy holds are the ones its blue gets as a brand.color');
    });
  }

  for (const [mode, color] of [['light'], ['dark'], ...HARD_TO_SEE]) {
    test(`a slider's fill and its handle's edge are seen, on the page and on a card (${mode}, ${color ?? 'no brand.color'})`, async () => {
      const shown = await builtPage('/controls', { mode, color });

      for (const slider of ['#slider-page', '#slider-card']) {
        const [[behind, fill], [, edge]] = await shown.down(slider, 0.25, 0.5);
        assertSeen(fill, behind, `the fill of ${slider}`);
        assertSeen(edge, behind, `the edge of the handle of ${slider}`);
      }
    });
  }

  for (const [mode, color] of HARD_TO_SEE) {
    test(`a link, a word, an outline button, a checked box, a switch and a progress bar are seen, on the page and on a card (${mode}, ${color})`, async () => {
      const shown = await builtPage('/controls', { mode, color });

      for (const place of PLACES) {
        const [link, word, outline, track, bar] = await shown.colors(...['link', 'word', 'outline-primary', 'track', 'bar'].map((name) => `#${name}-${place}`));
        assertSeen(link.word, link.ground, `the link on the ${place}`);
        assertSeen(word.word, word.ground, `the word on the ${place}`);
        assertSeen(outline.word, outline.ground, `the word of the outline button on the ${place}`);
        assertSeen(bar.ground, track.ground, `the progress bar on its track on the ${place}`);

        const [[behind, edge]] = await shown.down(`#outline-primary-${place}`, BEFORE_WORD);
        assertSeen(edge, behind, `the edge of the outline button on the ${place}`);

        for (const control of ['box', 'switch']) {
          const [fill, mark] = await shown.face(`#${control}-${place}`);
          assertSeen(fill, behind, `the ${control} on the ${place}`);
          assertSeen(mark, fill, `the mark of the ${control} on the ${place}`);
        }
      }
    });

    test(`a primary outline button is drawn in the brand's accent, and filled as a primary button is under the pointer and pressed (${mode}, ${color})`, async () => {
      const alone = await builtPage('/controls', { mode, color });
      const [{ ground: accent }] = await alone.colors('#accent');
      const solid = await looksOf(alone, '#primary');

      for (const address of OUTLINE_PAGES) {
        const shown = await builtPage(address, { mode, color });

        for (const button of outlines(['primary'])) {
          const [[, edge]] = await shown.down(button, BEFORE_WORD);
          const { rest, hovered, pressed } = await looksOf(shown, button);

          assert.deepStrictEqual(rest.word, accent, `the word of ${button} on ${address}`);
          assert.ok(edge && sameColor(edge, accent), `the edge of ${button} on ${address} is ${edge}, and the accent ${accent}`);
          assert.deepStrictEqual(hovered, solid.rest, `${button} on ${address} under the pointer is a primary button at rest`);
          assert.deepStrictEqual(pressed, solid.pressed, `${button} on ${address} pressed is a primary button pressed`);
        }
      }
    });

    test(`a half-checked box and its mark are seen on the page (${mode}, ${color})`, async () => {
      const shown = await controlsPage({ mode, color });

      const [{ ground: page }] = await shown.colors('#ground');
      const [fill, mark] = await shown.face('#half');
      assertSeen(fill, page, 'the half-checked box');
      assertSeen(mark, fill, 'its mark');
    });
  }

  // The last is seen at rest on a dark page, and a darker shade of it is not
  for (const [mode, color] of [...HARD_TO_SEE, ['dark', '#1e40af']]) {
    test(`a link under the pointer changes color and is still seen (${mode}, ${color})`, async () => {
      const { colors, page } = await builtPage('/controls', { mode, color });

      for (const link of ['#link-page', '#link-card']) {
        const [{ word: rest }] = await colors(link);
        await page.hover(link);
        const [{ word, ground }] = await colors(link);
        assert.notDeepStrictEqual(word, rest, `${link} answers the pointer`);
        assertSeen(word, ground, `${link} under the pointer`);
      }
    });
  }

  for (const [theme, filled] of FILLED) {
    test(`a check mark, a radio button's dot and a dash are seen on a pale brand.color in dark mode (${theme})`, async () => {
      const shown = await controlsPage({ theme, mode: 'dark', color: '#FFD600' });

      for (const control of MARKED) {
        const { fill, mark } = await markOn(shown, control, CORE);
        assertSeen(mark, fill, `the mark of ${control}`);
      }
    });

    test(`the knob of a switch that is on is seen on a pale brand.color in dark mode (${theme})`, async () => {
      const shown = await builtPage('/controls', { theme, mode: 'dark', color: '#FFD600' });
      const { fill, mark } = await markOn(shown, SWITCH_ON, FAR);

      assertSeen(mark, fill, 'the knob');
    });

    for (const color of ['#FFD600', undefined]) {
      test(`every mark has the color of the words on the brand's fill, in both modes (${theme}, ${color ?? 'no brand.color'})`, async () => {
        for (const mode of MODES) await assertMarksLikeWords(await controlsPage({ theme, mode, color }), filled);
      });
    }

    test(`every mark is white on a deep blue brand.color in dark mode, as the words are (${theme})`, async () => {
      const word = await assertMarksLikeWords(await controlsPage({ theme, mode: 'dark', color: '#0000FF' }), filled);

      assert.deepStrictEqual(word, [255, 255, 255]);
    });

    test(`an empty box, an empty radio button and a group with none picked show no mark (${theme})`, async () => {
      for (const mode of MODES) {
        const shown = await builtPage('/controls', { theme, mode });

        for (const control of ['#box-empty', '#radio-empty', '#radio-none', '#radio-none-either']) {
          const { mark } = await markOn(shown, control, CORE);
          assert.strictEqual(mark, undefined, `${control} is empty (${mode})`);
        }
      }
    });

    test(`the knob of a switch is at the far end when on, alone on its track, and gray at the near end when off (${theme})`, async () => {
      for (const mode of MODES) {
        const shown = await builtPage('/controls', { theme, mode });
        const [{ word }] = await shown.colors(filled);

        const { fill: accent, mark: knob } = await markOn(shown, SWITCH_ON, FAR);
        assert.ok(knob, `the knob of a switch that is on is at its far end (${mode})`);
        assert.strictEqual((await markOn(shown, SWITCH_ON, NEAR)).mark, undefined, `and nothing else is on its track (${mode})`);

        const { mark: gray } = await markOn(shown, '#switch-off', NEAR);
        assert.ok(gray, `the knob of one that is off is at its near end (${mode})`);
        assert.strictEqual((await markOn(shown, '#switch-off', FAR)).mark, undefined, `and there alone (${mode})`);
        assert.ok(!sameColor(gray, word) && !sameColor(gray, accent), `it is gray, in no color of the brand's: ${gray} (${mode})`);
      }
    });

    test(`every mark is seen in a light high contrast palette (${theme})`, async () => {
      const shown = await controlsPage({ theme });
      await useHighContrast(shown);

      // The system colors the fill too, so both are read off the screen
      for (const [control, part] of MARKS) {
        const [fill, mark] = await shown.face(control, part);
        assertSeen(mark, fill, `the mark of ${control}`);
      }
    });
  }

  test('a shape with words on it keeps a pale brand.color as it is, and its words are read', async () => {
    const shown = await builtPage('/controls', { color: '#FFD600' });
    const [solid, button, badge, item] = await shown.colors('#solid', '#primary', '#badge', '#listed');

    assert.deepStrictEqual(solid.ground, [255, 214, 0], 'bg-primary');
    for (const [what, { word, ground }] of Object.entries({ button, badge, item })) {
      assert.deepStrictEqual(ground, [255, 214, 0], what);
      assertSeen(word, ground, `the words of the ${what}`, READ);
    }
  });

  for (const theme of ['newsflash', 'neobrutalism']) {
    test(`a link and a slider's fill are seen on the page in a pale brand.color (${theme})`, async () => {
      const shown = await builtPage('/controls', { theme, color: '#FFD600' });
      const [link] = await shown.colors('#link-page');
      const [[behind, fill]] = await shown.down('#slider-page', 0.25);

      assertSeen(link.word, link.ground, 'the link');
      assertSeen(fill, behind, 'the slider\'s fill');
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
      const [{ ground: accent }, { ground: hover }, { word: rest }] = await colors('#accent', '#accent-hover', '#link-page');
      assert.deepStrictEqual(rest, accent, 'the accent itself at rest');

      await page.hover('#link-page');
      const [{ word }] = await colors('#link-page');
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
