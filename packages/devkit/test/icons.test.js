/**
 * emitIcons — the runtime icon-set emission (C4 cp112): the site output
 * gains assets/icons/<style>/<name>.svg from the resolved chain, best source
 * winning per file, curated core icons on top.
 *
 * createIconLoader — the BUILD-side read of the same chain (#619), so web's
 * build-time inlining and the browser's runtime fetch draw from one set.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { emitIcons, createIconLoader } = require('../src/icons.js');

function makeDir(base, rel, content) {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

describe('icons', () => {
  test('emitIcons merges the chain best-first with core curation on top', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-emit-'));
    const pro = path.join(tmp, 'pro');
    const free = path.join(tmp, 'free');
    const core = path.join(tmp, 'core-icons');
    const out = path.join(tmp, 'out');

    makeDir(pro, 'solid/acorn.svg', '<svg>pro-acorn</svg>');
    makeDir(pro, 'solid/play.svg', '<svg>pro-play</svg>');
    makeDir(free, 'solid/play.svg', '<svg>free-play</svg>');
    makeDir(free, 'solid/circle-user.svg', '<svg>free-circle-user</svg>');
    makeDir(free, 'brands/github.svg', '<svg>free-github</svg>');
    makeDir(core, 'solid/rocket.svg', '<svg>core-rocket</svg>');
    makeDir(core, 'solid/play.svg', '<svg>core-play</svg>');

    const result = emitIcons({ outDir: out, svgsDirs: [pro, free], coreIconsDir: core });

    const read = (rel) => fs.readFileSync(path.join(out, 'assets', 'icons', rel), 'utf8');
    expect(read('solid/acorn.svg')).toBe('<svg>pro-acorn</svg>');        // pro-only survives
    expect(read('solid/play.svg')).toBe('<svg>core-play</svg>');         // core curation wins
    expect(read('solid/circle-user.svg')).toBe('<svg>free-circle-user</svg>'); // free floor fills in
    expect(read('brands/github.svg')).toBe('<svg>free-github</svg>');
    expect(read('solid/rocket.svg')).toBe('<svg>core-rocket</svg>');
    expect(result.files).toBe(5);
    expect(result.dest).toBe(path.join(out, 'assets', 'icons'));

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('emitIcons without an explicit chain uses the real resolved roots', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-emit-'));

    const result = emitIcons({ outDir: tmp });
    // The free floor alone guarantees the classic set is present.
    expect(fs.existsSync(path.join(result.dest, 'solid', 'play.svg'))).toBeTruthy();
    expect(fs.existsSync(path.join(result.dest, 'brands', 'github.svg'))).toBeTruthy();
    expect(result.files > 2000).toBeTruthy();

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('#619: createIconLoader walks the chain, falls back to brands, and resolves aliases', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-load-'));
    const brand = path.join(tmp, 'brand');
    const free = path.join(tmp, 'free');

    makeDir(brand, 'solid/rocket.svg', '<svg>brand-rocket</svg>');
    makeDir(free, 'solid/rocket.svg', '<svg>free-rocket</svg>');
    makeDir(free, 'solid/bolt.svg', '<svg>free-bolt</svg>');
    makeDir(free, 'brands/github.svg', '<svg>free-github</svg>');
    makeDir(free, 'solid/magnifying-glass.svg', '<svg>free-magnifier</svg>');
    makeDir(tmp, 'icon-families.json', JSON.stringify({ 'magnifying-glass': { aliases: { names: ['search'] } } }));

    const load = createIconLoader({ svgsDirs: [brand, free], aliasFile: path.join(tmp, 'icon-families.json') });

    expect(load('rocket', 'solid'), 'the brand set outranks the floor').toBe('<svg>brand-rocket</svg>');
    expect(load('bolt', 'solid'), 'a name only the floor has resolves through the chain').toBe('<svg>free-bolt</svg>');
    expect(load('github', 'solid'), 'brands is the fallback dir for any weight').toBe('<svg>free-github</svg>');
    expect(load('search', 'solid'), 'an alias resolves to its canonical file').toBe('<svg>free-magnifier</svg>');
    expect(load('definitely-not-real', 'solid'), 'a miss is null — the caller decides what that means').toBe(null);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('#619: createIconLoader strips the flag set\'s hardcoded root dimensions', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-load-'));
    makeDir(tmp, 'flags/us.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M3 3"/></svg>');

    const load = createIconLoader({ svgsDirs: [tmp] });
    const flag = load('us', 'flags');

    expect(!flag.includes('"512"'), 'a 512px box would blow past the 1em icon sizing').toBeTruthy();
    expect(flag.includes('viewBox="0 0 512 512"'), 'the viewBox is not a dimension').toBeTruthy();

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
