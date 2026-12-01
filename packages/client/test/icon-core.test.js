/**
 * icon-core tests — the shared Font Awesome semantics (C4 cp108): name/style
 * validation, candidate lookup order, root-attribute injection, and alias
 * mapping. ESM like its siblings, required straight from dist (require(esm))
 * like desktop main does.
 */
const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const path = require('path');
const { createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

const DIST_PATH = path.join(__dirname, '..', 'dist', 'modules', 'icon-core.js');

describe('icon-core', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let core;

    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (() => {
      core = require(DIST_PATH);
    })()));

    test('icon-core > validates names as lowercase slugs and styles by path-safe shape', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(core.isValidIconName('magnifying-glass')).toBe(true);
      expect(core.isValidIconName('Play')).toBe(false);
      expect(core.isValidIconName('../../etc/passwd')).toBe(false);
      expect(core.isValidIconName('')).toBe(false);
      expect(core.isValidIconName(42)).toBe(false);

      expect(core.isValidStyle('solid')).toBe(true);
      expect(core.isValidStyle('regular')).toBe(true);
      expect(core.isValidStyle('brands')).toBe(true);
      // Pro styles pass the shape check — existence is the file lookup's job.
      expect(core.isValidStyle('duotone')).toBe(true);
      expect(core.isValidStyle('sharp-light')).toBe(true);
      // but path-unsafe or non-slug values never do
      expect(core.isValidStyle('../solid')).toBe(false);
      expect(core.isValidStyle('Solid')).toBe(false);
      expect(core.isValidStyle('')).toBe(false);
      expect(core.isValidStyle(null)).toBe(false);
    });

    test('icon-core > prefers Pro over free in the package order', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(core.PACKAGES).toStrictEqual([
        '@fortawesome/fontawesome-pro',
        '@fortawesome/fontawesome-free',
      ]);
    });

    test('icon-core > parses fa-* class lists the way Font Awesome does (family × weight)', async () => {
      await beforeHook();
      await beforeEachHook();
      const parse = (classes) => core.parseIconClasses(classes.split(' '));

      expect(parse('fa-solid fa-play me-2')).toStrictEqual({ name: 'play', style: 'solid' });
      expect(parse('fa-play')).toStrictEqual({ name: 'play', style: 'solid' }); // weight defaults
      expect(parse('fa-brands fa-github')).toStrictEqual({ name: 'github', style: 'brands' });
      expect(parse('fa-light fa-play')).toStrictEqual({ name: 'play', style: 'light' });
      expect(parse('fa-sharp fa-light fa-play')).toStrictEqual({ name: 'play', style: 'sharp-light' });
      expect(parse('fa-duotone fa-play')).toStrictEqual({ name: 'play', style: 'duotone' }); // bare duotone dir
      expect(parse('fa-duotone fa-thin fa-play')).toStrictEqual({ name: 'play', style: 'duotone-thin' });
      expect(parse('fa-sharp-duotone fa-play')).toStrictEqual({ name: 'play', style: 'sharp-duotone-solid' });

      // modifiers are never names; no name → null
      expect(parse('fa-solid fa-fw fa-2x fa-spin fa-rocket')).toStrictEqual({ name: 'rocket', style: 'solid' });
      expect(parse('fa-solid fa-fw')).toBe(null);
      expect(parse('btn btn-primary')).toBe(null);
    });

    test('icon-core > #619: country flags are the second namespace, on the same lookup', async () => {
      await beforeHook();
      await beforeEachHook();
      const parse = (classes) => core.parseIconClasses(classes.split(' '));

      expect(parse('omega-flag omega-flag-us')).toStrictEqual({ name: 'us', style: 'flags' });
      expect(parse('omega-flag omega-flag-jp me-2')).toStrictEqual({ name: 'jp', style: 'flags' });
      // The namespace WINS over any fa-* class beside it — a flag is a flag.
      expect(parse('fa-solid fa-rocket omega-flag-us')).toStrictEqual({ name: 'us', style: 'flags' });
      // The bare marker class names no country, so it names no icon.
      expect(parse('omega-flag')).toBe(null);
    });

    test('icon-core > #183: every size class the shared sheet ships parses as a modifier, not a name', async () => {
      await beforeHook();
      await beforeEachHook();
      const parse = (classes) => core.parseIconClasses(classes.split(' '));

      // The literal roster of @omega.js/web's icon sheet $fa-sizes map, which
      // packages/web/test/icons.test.js pins from the sheet side, so a size
      // added to one side without the other fails a test either way. A size
      // missing here reads as an icon NAME and the renderer hunts for a glyph
      // called '4xl' instead of sizing the real one.
      const SIZES = ['2xs', 'xs', 'sm', 'base', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl'];

      for (const size of SIZES) {
        expect(parse(`fa-solid fa-${size} fa-rocket`), `fa-${size} is a modifier`).toStrictEqual({ name: 'rocket', style: 'solid' });
        expect(parse(`fa-solid fa-${size}`), `fa-${size} alone names no icon`).toBe(null);
      }
    });

    test('icon-core > candidate order is requested style first, then the brands fallback', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(core.candidateRelPaths('apple', 'solid')).toStrictEqual(['solid/apple.svg', 'brands/apple.svg']);
      expect(core.candidateRelPaths('github', 'brands')).toStrictEqual(['brands/github.svg']);
    });

    test('icon-core > injects the full root attribute set, each only when absent', async () => {
      await beforeHook();
      await beforeEachHook();
      const raw = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="M0 0"/></svg>';
      const out = core.injectSvgAttributes(raw);
      expect(out.includes('width="1em"')).toBeTruthy();
      expect(out.includes('height="1em"')).toBeTruthy();
      expect(out.includes('fill="currentColor"')).toBeTruthy();
      expect(out.includes('aria-hidden="true"')).toBeTruthy();
      expect(out.includes('focusable="false"')).toBeTruthy();
      expect(out.includes('overflow="visible"')).toBeTruthy();

      // hand-authored sizing/fill is never overridden
      const sized = core.injectSvgAttributes('<svg width="24" fill="red" viewBox="0 0 1 1"></svg>');
      expect(sized.includes('width="24"') && !sized.includes('width="1em"')).toBeTruthy();
      expect(sized.includes('fill="red"') && !sized.includes('fill="currentColor"')).toBeTruthy();

      // non-SVG input passes through untouched
      expect(core.injectSvgAttributes('not svg')).toBe('not svg');
    });

    test('icon-core > strips every comment from the SVG it prepares', async () => {
      await beforeHook();
      await beforeEachHook();
      // Font Awesome ships its license comment inside every glyph. Injected
      // verbatim, its `-->` TERMINATES any surrounding HTML comment — an icon
      // inside a commented-out block (body.html's parked flash-sale banner)
      // rendered the whole dead block on every page. Attribution lives on in
      // the emitted /assets/icons/ set files, which are copied, not rebuilt.
      const raw = '<svg viewBox="0 0 512 512"><!--! Font Awesome Free 7.3.0 by @fontawesome --><path d="M0 0"/></svg>';
      const out = core.injectSvgAttributes(raw);
      expect(!out.includes('<!--'), 'no comment survives into the injected markup').toBeTruthy();
      expect(out.includes('<path d="M0 0"/>'), 'the glyph itself is untouched').toBeTruthy();
    });

    test('icon-core > builds the alias map from icon-families metadata', async () => {
      await beforeHook();
      await beforeEachHook();
      const map = core.buildAliasMap({
        'magnifying-glass': { aliases: { names: ['search'] } },
        'address-card': { aliases: { names: ['contact-card', 'vcard'] } },
        rocket: {},
      });
      expect(map.get('search')).toBe('magnifying-glass');
      expect(map.get('vcard')).toBe('address-card');
      expect(map.get('rocket')).toBe(undefined);
      expect(core.buildAliasMap(null).size).toBe(0);
    });
  }
});
