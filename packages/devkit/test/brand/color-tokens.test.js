// Unit tests for src/brand-tokens.js: the ONE accent-ramp home every target
// derives `brand.color` through.
//
// Two halves: the ramp math (parse, ink pick, hover direction, the dark
// variant), which moved here from @omega.js/web when desktop and the extension
// needed it too, and the generated scss partial's TEXT, which is what the sass
// tasks write and compile.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { composeBrandTokens, contrast, parseHex, relativeLuminance, renderBrandScss, DEFAULT_BRAND_COLOR } = require('../../src/brand-tokens.js');

const HEX = /^#[0-9a-f]{6}$/;

// What a color is drawn on: the page, a card and the gray well of the default theme
const GROUNDS = { light: ['#f5f5f4', '#ffffff', '#ececeb'], dark: ['#0d0d0e', '#151516', '#1d1d1f'] };

// The contrast a shape needs to be seen, by WCAG 1.4.11, and a word on a filled shape to be read, by 1.4.3
const SEEN = 3;
const READ = 4.5;

// Brand colors too pale for a light page, each with the shade it is drawn in there
const DRAWN = {
  '#FFD600': '#9e8500',
  '#A7F3D0': '#159a5d',
  '#7DD3FC': '#058fd1',
  '#FBCFE8': '#ef3fa3',
  '#F97316': '#e05f06',
};

// Whole ramps: omega's own blue, whose fill gets lighter on dark for its words, a yellow that is moved on
// a light page, and a deep blue whose drawn shades alone move on a dark one
const WHOLE = {
  '#2563EB': {
    accent: '#2563eb', accentRgb: '37, 99, 235', accentHover: '#1451d8', accentActive: '#124ac6',
    accentSubtle: 'rgba(37, 99, 235, 0.12)', accentInk: '#ffffff', accentRing: 'rgba(37, 99, 235, 0.35)',
    accentFill: '#2563eb', accentFillRgb: '37, 99, 235', accentFillHover: '#1451d8', accentFillActive: '#124ac6',
    dark: {
      accent: '#5484ef', accentRgb: '84, 132, 239', accentHover: '#336dec', accentActive: '#2060eb',
      accentSubtle: 'rgba(84, 132, 239, 0.16)', accentInk: '#111213', accentRing: 'rgba(84, 132, 239, 0.35)',
      accentFill: '#5484ef', accentFillRgb: '84, 132, 239', accentFillHover: '#749cf2', accentFillActive: '#87a9f4',
    },
  },
  '#FFD600': {
    accent: '#9e8500', accentRgb: '158, 133, 0', accentHover: '#7a6700', accentActive: '#665600',
    accentSubtle: 'rgba(255, 214, 0, 0.12)', accentInk: '#111213', accentRing: 'rgba(158, 133, 0, 0.35)',
    accentFill: '#ffd600', accentFillRgb: '255, 214, 0', accentFillHover: '#dbb800', accentFillActive: '#c7a700',
    dark: {
      accent: '#ffde33', accentRgb: '255, 222, 51', accentHover: '#ffd80f', accentActive: '#fad200',
      accentSubtle: 'rgba(255, 222, 51, 0.16)', accentInk: '#111213', accentRing: 'rgba(255, 222, 51, 0.35)',
      accentFill: '#ffde33', accentFillRgb: '255, 222, 51', accentFillHover: '#ffd80f', accentFillActive: '#fad200',
    },
  },
  '#1e40af': {
    accent: '#1e40af', accentRgb: '30, 64, 175', accentHover: '#193591', accentActive: '#162e7f',
    accentSubtle: 'rgba(30, 64, 175, 0.12)', accentInk: '#ffffff', accentRing: 'rgba(30, 64, 175, 0.35)',
    accentFill: '#1e40af', accentFillRgb: '30, 64, 175', accentFillHover: '#193591', accentFillActive: '#162e7f',
    dark: {
      accent: '#3b61dd', accentRgb: '59, 97, 221', accentHover: '#5a7ae3', accentActive: '#6b88e6',
      accentSubtle: 'rgba(59, 97, 221, 0.16)', accentInk: '#ffffff', accentRing: 'rgba(59, 97, 221, 0.35)',
      accentFill: '#3b61dd', accentFillRgb: '59, 97, 221', accentFillHover: '#244cd1', accentFillActive: '#2146c0',
    },
  },
};

/** The light and the dark half of the ramp of every three-digit hex: each hue, at each strength and lightness. */
const everyHalf = () => Array.from({ length: 0x1000 }, (_, digits) => composeBrandTokens(digits.toString(16).padStart(3, '0')))
  .flatMap(({ dark, ...light }) => [light, dark]);

/** The contrast of two hex colors. */
const contrastOf = (one, other) => contrast(parseHex(one), parseHex(other));

/** What is drawn in a ramp's accent can be seen on each ground, and under the pointer it stands out more. */
function assertDrawn({ accent, accentHover }, grounds) {
  for (const ground of grounds) {
    const [rest, hover] = [accent, accentHover].map((color) => contrastOf(color, ground));

    assert.ok(rest >= SEEN, `${accent} on ${ground} is ${rest.toFixed(2)} to 1`);
    assert.ok(hover > rest, `under the pointer, ${accentHover} on ${ground} is ${hover.toFixed(2)} to 1, after ${rest.toFixed(2)}`);
  }
}

/** Under the pointer and pressed, a ramp's accent takes a shade that is not the one at rest, and is seen on each ground. */
function assertShades({ accent, accentHover, accentActive }, grounds) {
  for (const [when, shade] of [['under the pointer', accentHover], ['pressed', accentActive]]) {
    assert.notStrictEqual(shade, accent, `${accent} changes ${when}`);
    for (const ground of grounds) {
      const ratio = contrastOf(shade, ground);
      assert.ok(ratio >= SEEN, `${when}, ${accent} is ${shade}, on ${ground} ${ratio.toFixed(2)} to 1`);
    }
  }
}

/** What one block of the partial's mixin sets, property to value, in whatever order it prints them. */
function blockOf(scss, selector) {
  const [, rest] = scss.split(`\n  ${selector} {\n`);

  return Object.fromEntries(rest.slice(0, rest.indexOf('}')).trim().split('\n').map((line) => line.trim().replace(/;$/, '').split(': ')));
}

describe('brand-tokens', () => {
  // ─── Ramp math ───────────────────────────────────────────────────────────────
  test('composeBrandTokens: full ramp from a mid blue, white ink, darkening hover', () => {
    const ramp = composeBrandTokens('#3b5bdb');

    assert.strictEqual(ramp.accent, '#3b5bdb');
    assert.strictEqual(ramp.accentInk, '#ffffff', 'dark-enough accent gets white ink (WCAG pick)');
    assert.strictEqual(ramp.accentSubtle, 'rgba(59, 91, 219, 0.12)');
    assert.strictEqual(ramp.accentRing, 'rgba(59, 91, 219, 0.35)');

    assert.match(ramp.accentHover, HEX);
    assert.match(ramp.accentActive, HEX);
    assert.notStrictEqual(ramp.accentHover, ramp.accent);
    assert.ok(relativeLuminance(parseHex(ramp.accentHover)) < relativeLuminance(parseHex(ramp.accent)), 'mid/light accents deepen on hover');
  });

  test('composeBrandTokens: light accent gets dark ink; near-black accent brightens on hover', () => {
    assert.strictEqual(composeBrandTokens('#ffb224').accentInk, '#111213', 'amber is bright, dark ink wins');

    const dark = composeBrandTokens('#101014');
    assert.strictEqual(dark.accentInk, '#ffffff');
    assert.ok(relativeLuminance(parseHex(dark.accentHover)) > relativeLuminance(parseHex(dark.accent)), 'near-black accents brighten on hover');
  });

  test('contrast: the WCAG ratio of two colors, whichever comes first', () => {
    const known = [['#ffffff', '#000000', '21.00'], ['#777777', '#ffffff', '4.48'], ['#0070F3', '#ffffff', '4.55'], ['#0070F3', '#111213', '4.12'], ['#ffd600', '#ffd600', '1.00']];

    for (const [one, other, ratio] of known) {
      assert.strictEqual(contrastOf(one, other).toFixed(2), ratio, `${one} and ${other}`);
      assert.strictEqual(contrastOf(other, one).toFixed(2), ratio, `${other} and ${one}`);
    }
  });

  test('composeBrandTokens: the words on a fill take the one of the two inks that reads better', () => {
    assert.strictEqual(composeBrandTokens('#0070F3').accentInk, '#ffffff', 'a mid blue');

    const worse = [];

    for (const { accentFill, accentInk } of everyHalf()) {
      const other = accentInk === '#ffffff' ? '#111213' : '#ffffff';
      if (contrastOf(accentInk, accentFill) < contrastOf(other, accentFill)) worse.push(`${accentInk} on ${accentFill}`);
    }

    assert.strictEqual(worse.length, 0, `${worse.length} have the ink that reads worse, such as ${worse.slice(0, 5).join(', ')}`);
  });

  test('composeBrandTokens: under the pointer and pressed, every fill changes and its words are read', () => {
    const lost = [];

    for (const { accentFill, accentFillHover, accentFillActive, accentInk } of everyHalf()) {
      for (const shade of [accentFillHover, accentFillActive]) {
        if (shade === accentFill || contrastOf(accentInk, shade) < READ) lost.push(`${accentInk} on ${shade}, from ${accentFill}`);
      }
    }

    assert.strictEqual(lost.length, 0, `${lost.length} stay as they are or lose their words, such as ${lost.slice(0, 5).join('; ')}`);
  });

  test('composeBrandTokens: where the words are lost on the pressed shade of a fill alone, it alone gets lighter', () => {
    const { accentFill, accentFillHover, accentFillActive } = composeBrandTokens('#33aabb');

    assert.strictEqual(accentFillHover, '#2b909f', 'under the pointer the words are read, and the darker shade stays');
    assert.ok(relativeLuminance(parseHex(accentFillActive)) > relativeLuminance(parseHex(accentFill)), `pressed it is ${accentFillActive}`);
  });

  test('composeBrandTokens: 3-digit and bare hex parse; garbage → null', () => {
    assert.strictEqual(composeBrandTokens('#f0f').accentFill, '#ff00ff');
    assert.strictEqual(composeBrandTokens('D6336C').accent, '#d6336c');

    for (const bad of ['red', '', '#12345g', '#12345', null, undefined, 42, {}]) {
      assert.strictEqual(composeBrandTokens(bad), null, `no ramp from ${JSON.stringify(bad)}`);
    }
  });

  test('composeBrandTokens: dark variant lifts dark accents, passes light ones through', () => {
    const mid = composeBrandTokens('#3b5bdb');
    assert.ok(relativeLuminance(parseHex(mid.dark.accent)) > relativeLuminance(parseHex(mid.accent)), 'mid accents lift for the charcoal ground');

    const nearBlack = composeBrandTokens('#101014');
    assert.ok(relativeLuminance(parseHex(nearBlack.dark.accent)) > 0.15, 'near-black accents reach a visible dark-mode lightness');

    const alreadyLight = composeBrandTokens('#8577ff'); // l ≈ 0.73, above the keep threshold
    assert.strictEqual(alreadyLight.dark.accent, alreadyLight.accent, 'light accents pass through unchanged');
    assert.strictEqual(alreadyLight.dark.accentInk, '#111213', 'dark ramp keeps the WCAG ink pick');
  });

  // ─── The shade that is drawn ─────────────────────────────────────────────────
  test('composeBrandTokens: a color too pale for a light page is drawn darker in its own hue, and fills a shape as it is', () => {
    for (const color of [...Object.keys(DRAWN), '#ffffff']) {
      const ramp = composeBrandTokens(color);

      assertDrawn(ramp, GROUNDS.light);
      assert.strictEqual(ramp.accentFill, color.toLowerCase());
    }

    const drawn = Object.keys(DRAWN).map((color) => [color, composeBrandTokens(color).accent]);
    assert.deepStrictEqual(Object.fromEntries(drawn), DRAWN, 'only the lightness moves');
  });

  test('composeBrandTokens: a blue too deep for a dark page is drawn lighter, and fills a shape as the lift leaves it', () => {
    const { dark } = composeBrandTokens('#0000FF');

    assertDrawn(dark, GROUNDS.dark);
    assert.strictEqual(dark.accent, '#4d4dff', 'the shade that is drawn');
    assert.strictEqual(dark.accentFill, '#3333ff', 'the shade that fills');
  });

  test('composeBrandTokens: a color that can be read, or is just over the line, is one color in all it paints', () => {
    // Each with the one mode where its words are read on the shades it is drawn in too, so the fill takes them
    for (const [color, shared] of [['#2563EB', 'light'], ['#16a34a', 'dark']]) {
      const { dark, ...light } = composeBrandTokens(color);

      assert.strictEqual(light.accent, color.toLowerCase(), 'drawn in the brand\'s own color');
      for (const [mode, half] of Object.entries({ light, dark })) {
        const parts = mode === shared ? ['', 'Rgb', 'Hover', 'Active'] : ['', 'Rgb'];
        const [fill, drawn] = ['accentFill', 'accent'].map((name) => parts.map((part) => half[`${name}${part}`]));

        assert.deepStrictEqual(fill, drawn, `${color} fills in what it draws in (${mode})`);
      }
    }
  });

  // ─── The shades under the pointer and pressed ────────────────────────────────
  for (const [color, mode] of [['#1e40af', 'dark'], ['#3232be', 'dark'], ['#7d7d00', 'light']]) {
    test(`composeBrandTokens: ${color} takes a shade of its own under the pointer and pressed, each seen on the page, a card and the well (${mode})`, () => {
      const { dark, ...light } = composeBrandTokens(color);

      assertShades({ light, dark }[mode], GROUNDS[mode]);
    });
  }

  test('composeBrandTokens: where the pressed shade alone cannot be seen, it alone moves', () => {
    const { dark } = composeBrandTokens('#0055cc');

    assertShades(dark, GROUNDS.dark);
    assert.strictEqual(dark.accentHover, '#0066f5', 'the shade under the pointer is seen, and stays');
  });

  for (const [color, ramp] of Object.entries(WHOLE)) {
    test(`composeBrandTokens: no value of ${color} moves but the shades that cannot be seen or read, in both modes`, () => {
      assert.deepStrictEqual(composeBrandTokens(color), ramp);
    });
  }

  // ─── The generated partial ───────────────────────────────────────────────────
  test('renderBrandScss: $primary plus the light and dark ramp blocks, for one hex', () => {
    const scss = renderBrandScss(composeBrandTokens('#ff0066'));

    assert.ok(scss.includes('$primary: #ff0066;'), 'the compile-time accent Bootstrap derives from');

    // The light ramp, the same eleven properties head.html inlines on web.
    assert.deepStrictEqual(blockOf(scss, ':root'), {
      '--omega-accent': '#ff0066',
      '--omega-accent-rgb': '255, 0, 102',
      '--omega-accent-hover': '#db0058',
      '--omega-accent-active': '#c70050',
      '--omega-accent-fill': '#ff0066',
      '--omega-accent-fill-rgb': '255, 0, 102',
      '--omega-accent-fill-hover': '#ff247b',
      '--omega-accent-fill-active': '#ff3888',
      '--omega-accent-subtle': 'rgba(255, 0, 102, 0.12)',
      '--omega-accent-ink': '#111213',
      '--omega-accent-ring': 'rgba(255, 0, 102, 0.35)',
    }, 'light ramp block');

    // The dark variant, under the explicit stamp (the OS-preference block
    // carries the same eleven, one indent deeper).
    assert.deepStrictEqual(blockOf(scss, ":root[data-bs-theme='dark']"), {
      '--omega-accent': '#ff3385',
      '--omega-accent-rgb': '255, 51, 133',
      '--omega-accent-hover': '#ff0f6f',
      '--omega-accent-active': '#fa0064',
      '--omega-accent-fill': '#ff3385',
      '--omega-accent-fill-rgb': '255, 51, 133',
      '--omega-accent-fill-hover': '#ff0f6f',
      '--omega-accent-fill-active': '#fa0064',
      '--omega-accent-subtle': 'rgba(255, 51, 133, 0.16)',
      '--omega-accent-ink': '#111213',
      '--omega-accent-ring': 'rgba(255, 51, 133, 0.35)',
    }, 'dark ramp block');

    for (const line of ['--omega-accent: #ff3385;', '--omega-accent-rgb: 255, 51, 133;']) {
      assert.strictEqual(scss.split(line).length - 1, 2, `the dark ramp is stamped twice, the OS preference and the explicit stamp: ${line}`);
    }
    for (const line of ['--omega-accent: #ff0066;', '--omega-accent-rgb: 255, 0, 102;']) {
      assert.strictEqual(scss.split(line).length - 1, 2, `and the light ramp twice, bare :root and the explicit stamp: ${line}`);
    }

    assert.ok(scss.includes('@media (prefers-color-scheme: dark) {'), 'OS preference carries');
    assert.ok(scss.includes(":root[data-bs-theme='dark'] {"), 'the explicit dark stamp beats the OS');
    assert.ok(scss.includes(":root[data-bs-theme='light'] {"), 'and the explicit light stamp does too');
  });

  test('renderBrandScss: a pale brand.color is $primary and the fill, beside the shade it is drawn in', () => {
    const scss = renderBrandScss(composeBrandTokens('#FFD600'));
    const light = {
      '--omega-accent': '#9e8500',
      '--omega-accent-rgb': '158, 133, 0',
      '--omega-accent-fill': '#ffd600',
      '--omega-accent-fill-rgb': '255, 214, 0',
    };
    const dark = {
      '--omega-accent': '#ffde33',
      '--omega-accent-rgb': '255, 222, 51',
      '--omega-accent-fill': '#ffde33',
      '--omega-accent-fill-rgb': '255, 222, 51',
    };

    assert.ok(scss.includes('$primary: #ffd600;'), 'Bootstrap compiles from the brand\'s own color');

    // The second stands one indent deeper, under the OS preference
    const blocks = [[':root', light], ['  :root', dark], [":root[data-bs-theme='dark']", dark], [":root[data-bs-theme='light']", light]];
    for (const [selector, colors] of blocks) {
      const block = blockOf(scss, selector);
      assert.deepStrictEqual(Object.fromEntries(Object.keys(colors).map((name) => [name, block[name]])), colors, selector);
    }
  });

  test('renderBrandScss: the ramp rides a mixin so the consumer emits it AFTER the framework css', () => {
    const scss = renderBrandScss(composeBrandTokens('#ff0066'));

    const mixinAt = scss.indexOf('@mixin ramp {');
    assert.ok(mixinAt > -1, 'the css lives in a mixin');
    assert.ok(mixinAt > scss.indexOf('$primary:'), '$primary is declared before it');
    // Nothing outside the mixin emits css: a used module emits at its LOAD
    // position, which is ahead of the token sheet's placeholders.
    assert.ok(!/^:root/m.test(scss), 'no rule sits at the file root');
  });

  test('renderBrandScss: the generated partial opens with a header of at most 8 lines', () => {
    const lines = renderBrandScss(composeBrandTokens('#ff0066')).split('\n');
    const header = lines.findIndex((line) => !line.startsWith('//'));

    assert.ok(header > 0, 'the partial opens with a header');
    assert.ok(header <= 8, `the header runs ${header} lines`);
  });

  test('renderBrandScss: no usable brand.color falls back to the ONE framework default', () => {
    const fallback = renderBrandScss(null);

    assert.strictEqual(DEFAULT_BRAND_COLOR, '#2563EB', 'the default the classy theme declares with !default');
    assert.strictEqual(fallback, renderBrandScss(composeBrandTokens(DEFAULT_BRAND_COLOR)), 'same text as the default hex');
    assert.ok(fallback.includes('$primary: #2563eb;'));
  });
});
