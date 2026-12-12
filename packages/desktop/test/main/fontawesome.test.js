// Main-process tests for lib/fontawesome.js: icon resolution across the
// root chain (brand set, then the free floor), alias coverage, style shape checks,
// name sanitization (the IPC channel must never read outside the icon
// directories), caching, and the IPC round-trip.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, inApp, scratchDir } = require('@omega.js/desktop/test');
const { withEnv } = require('../../dist/vendor/devkit/test/with-env.js');

describe('fontawesome (main)', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('omega.fontawesome is initialized with the full API surface', step(() => ({
      initialized: omega.fontawesome._initialized,
      get: typeof omega.fontawesome.get,
      has: typeof omega.fontawesome.has,
    })), ({ initialized, get, has }) => {
      assert.strictEqual(initialized, true);
      assert.strictEqual(get, 'function');
      assert.strictEqual(has, 'function');
    });

    test('get() resolves a solid icon to an inline SVG sized 1em/currentColor', step(() => {
      return omega.fontawesome.get('play');
    }), (svg) => {
      assert.strictEqual(typeof svg, 'string');
      assert.strictEqual(svg.startsWith('<svg '), true);
      assert.strictEqual(svg.includes('width="1em"'), true);
      assert.strictEqual(svg.includes('height="1em"'), true);
      assert.strictEqual(svg.includes('fill="currentColor"'), true);
      assert.strictEqual(svg.trimEnd().endsWith('</svg>'), true);
    });

    test('served SVGs carry overflow="visible": FA 7 glyphs may draw outside their viewBox', step(() => {
      // fa-lock's shackle peaks at y=-32 in a 0 0 384 512 viewBox; the SVG
      // root default (overflow: hidden) clips it. FA's own kit renders
      // with overflow visible, so the serve path must too.
      return omega.fontawesome.get('lock');
    }), (svg) => {
      assert.strictEqual(typeof svg, 'string');
      assert.strictEqual(svg.includes('overflow="visible"'), true);
    });

    test('solid is the default style; brands resolve when named', step(() => {
      const defaultIsSolid = omega.fontawesome.get('rocket') === omega.fontawesome.get('rocket', 'solid');
      return { defaultIsSolid, brand: omega.fontawesome.get('github', 'brands') };
    }), ({ defaultIsSolid, brand }) => {
      assert.strictEqual(defaultIsSolid, true);
      assert.strictEqual(typeof brand, 'string');
      assert.strictEqual(brand.startsWith('<svg '), true);
    });

    test('FA aliases resolve (via the fontawesome-free metadata map)', step(() => ({
      // 'search' is the classic alias of 'magnifying-glass'.
      search: omega.fontawesome.has('search'),
      magnifyingGlass: omega.fontawesome.has('magnifying-glass'),
    })), ({ search, magnifyingGlass }) => {
      assert.strictEqual(search, true);
      assert.strictEqual(magnifyingGlass, true);
    });

    test('unknown names and unknown styles return null (never throw)', step(() => ({
      unknownName: omega.fontawesome.get('definitely-not-an-icon-xyz'),
      // 'no-such-style' is shape-valid but exists in NO Font Awesome set:
      // it stays null even after a brand supplies Pro (whose styles, like
      // duotone, are legitimate lookups now).
      unknownStyle: omega.fontawesome.get('play', 'no-such-style'),
      traversalStyle: omega.fontawesome.get('play', '../solid'),
      hasUnknown: omega.fontawesome.has('definitely-not-an-icon-xyz'),
    })), ({ unknownName, unknownStyle, traversalStyle, hasUnknown }) => {
      assert.strictEqual(unknownName, null);
      assert.strictEqual(unknownStyle, null);
      assert.strictEqual(traversalStyle, null);
      assert.strictEqual(hasUnknown, false);
    });

    test('OMEGA_FONTAWESOME_ROOT wins the root chain; free stays as fallthrough (cp111)', step(() => {
      const jetpack = require('fs-jetpack');
      const fa = omega.fontawesome;

      const brandRoot = scratchDir();
      jetpack.write(
        path.join(brandRoot, 'svgs', 'solid', 'omega-test-glyph.svg'),
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0"/></svg>',
      );

      const savedRoots = fa._roots;
      return withEnv({ OMEGA_FONTAWESOME_ROOT: brandRoot }, () => {
        try {
          fa._roots = fa._resolveRoots();
          fa._cache.clear();
          fa._aliasMap = null;

          return {
            firstRoot: fa._roots[0],
            brandRoot,
            // the brand-only glyph resolves from the env root...
            brandGlyph: fa.get('omega-test-glyph').includes('<svg'),
            // ...while icons the brand set lacks still come from the free floor,
            // and aliases still resolve (metadata falls through too).
            freePlay: fa.has('play'),
            freeAlias: fa.has('search'),
          };
        } finally {
          fa._roots = savedRoots;
          fa._cache.clear();
          fa._aliasMap = null;
          jetpack.remove(brandRoot);
        }
      });
    }), ({ firstRoot, brandRoot, brandGlyph, freePlay, freeAlias }) => {
      assert.strictEqual(firstRoot, brandRoot);
      assert.strictEqual(brandGlyph, true);
      assert.strictEqual(freePlay, true);
      assert.strictEqual(freeAlias, true);
    });

    test('non-slug names are rejected: no path traversal, no crashes', step(() => [
      omega.fontawesome.get('../../package'),
      omega.fontawesome.get('..'),
      omega.fontawesome.get('play.svg/../../secrets'),
      omega.fontawesome.get(''),
      omega.fontawesome.get(null),
      omega.fontawesome.get(42),
      omega.fontawesome.get('Play'), // uppercase is not a slug
    ]), ([parent, dots, nested, empty, nullName, numberName, upper]) => {
      assert.strictEqual(parent, null);
      assert.strictEqual(dots, null);
      assert.strictEqual(nested, null);
      assert.strictEqual(empty, null);
      assert.strictEqual(nullName, null);
      assert.strictEqual(numberName, null);
      assert.strictEqual(upper, null);
    });

    test('lookups are cached: same string instance on repeat calls', step(() => {
      const first = omega.fontawesome.get('play');
      const second = omega.fontawesome.get('play');
      return first === second;
    }), (value) => assert.strictEqual(value, true));

    test('desktop:fontawesome:get IPC handler round-trips (and nulls bad input)', step(async () => {
      const ok = await omega.ipc.invoke('desktop:fontawesome:get', { name: 'play', style: 'solid' });
      const bad = await omega.ipc.invoke('desktop:fontawesome:get', { name: '../../etc/passwd' });
      const empty = await omega.ipc.invoke('desktop:fontawesome:get', {});
      return { ok: ok.svg, bad: bad.svg, empty: empty.svg };
    }), ({ ok, bad, empty }) => {
      assert.strictEqual(typeof ok, 'string');
      assert.strictEqual(ok.startsWith('<svg '), true);
      assert.strictEqual(bad, null);
      assert.strictEqual(empty, null);
    });
  });
});
