/**
 * emitIcons — the runtime icon-set emission (C4 cp112): the site output
 * gains assets/icons/<style>/<name>.svg from the resolved chain, best source
 * winning per file, curated core icons on top.
 *
 * createIconLoader — the BUILD-side read of the same chain (#619), so web's
 * build-time inlining and the browser's runtime fetch draw from one set.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const path = require('node:path');
const fs = require('node:fs');
const jetpack = require('fs-jetpack');

const { emitIcons, createIconLoader } = require('../src/icons.js');

describe('icons', () => {
  test('emitIcons merges the chain best-first with core curation on top', () => {
    const tmp = mkTmp('omega-emit-');
    const pro = path.join(tmp, 'pro');
    const free = path.join(tmp, 'free');
    const core = path.join(tmp, 'core-icons');
    const out = path.join(tmp, 'out');

    jetpack.cwd(pro).write('solid/acorn.svg', '<svg>pro-acorn</svg>');
    jetpack.cwd(pro).write('solid/play.svg', '<svg>pro-play</svg>');
    jetpack.cwd(free).write('solid/play.svg', '<svg>free-play</svg>');
    jetpack.cwd(free).write('solid/circle-user.svg', '<svg>free-circle-user</svg>');
    jetpack.cwd(free).write('brands/github.svg', '<svg>free-github</svg>');
    jetpack.cwd(core).write('solid/rocket.svg', '<svg>core-rocket</svg>');
    jetpack.cwd(core).write('solid/play.svg', '<svg>core-play</svg>');

    const result = emitIcons({ outDir: out, svgsDirs: [pro, free], coreIconsDir: core });

    const read = (rel) => fs.readFileSync(path.join(out, 'assets', 'icons', rel), 'utf8');
    assert.strictEqual(read('solid/acorn.svg'), '<svg>pro-acorn</svg>');        // pro-only survives
    assert.strictEqual(read('solid/play.svg'), '<svg>core-play</svg>');         // core curation wins
    assert.strictEqual(read('solid/circle-user.svg'), '<svg>free-circle-user</svg>'); // free floor fills in
    assert.strictEqual(read('brands/github.svg'), '<svg>free-github</svg>');
    assert.strictEqual(read('solid/rocket.svg'), '<svg>core-rocket</svg>');
    assert.strictEqual(result.files, 5);
    assert.strictEqual(result.dest, path.join(out, 'assets', 'icons'));
  });

  test('emitIcons without an explicit chain uses the real resolved roots', () => {
    const tmp = mkTmp('omega-emit-');

    const result = emitIcons({ outDir: tmp });
    // The free floor alone guarantees the classic set is present.
    assert.ok(fs.existsSync(path.join(result.dest, 'solid', 'play.svg')));
    assert.ok(fs.existsSync(path.join(result.dest, 'brands', 'github.svg')));
    assert.ok(result.files > 2000);
  });

  test('#619: createIconLoader walks the chain, falls back to brands, and resolves aliases', () => {
    const tmp = mkTmp('omega-load-');
    const brand = path.join(tmp, 'brand');
    const free = path.join(tmp, 'free');

    jetpack.cwd(brand).write('solid/rocket.svg', '<svg>brand-rocket</svg>');
    jetpack.cwd(free).write('solid/rocket.svg', '<svg>free-rocket</svg>');
    jetpack.cwd(free).write('solid/bolt.svg', '<svg>free-bolt</svg>');
    jetpack.cwd(free).write('brands/github.svg', '<svg>free-github</svg>');
    jetpack.cwd(free).write('solid/magnifying-glass.svg', '<svg>free-magnifier</svg>');
    jetpack.cwd(tmp).write('icon-families.json', JSON.stringify({ 'magnifying-glass': { aliases: { names: ['search'] } } }));

    const load = createIconLoader({ svgsDirs: [brand, free], aliasFile: path.join(tmp, 'icon-families.json') });

    assert.strictEqual(load('rocket', 'solid'), '<svg>brand-rocket</svg>', 'the brand set outranks the floor');
    assert.strictEqual(load('bolt', 'solid'), '<svg>free-bolt</svg>', 'a name only the floor has resolves through the chain');
    assert.strictEqual(load('github', 'solid'), '<svg>free-github</svg>', 'brands is the fallback dir for any weight');
    assert.strictEqual(load('search', 'solid'), '<svg>free-magnifier</svg>', 'an alias resolves to its canonical file');
    assert.strictEqual(load('definitely-not-real', 'solid'), null, 'a miss is null — the caller decides what that means');
  });

  test('#619: createIconLoader strips the flag set\'s hardcoded root dimensions', () => {
    const tmp = mkTmp('omega-load-');
    jetpack.cwd(tmp).write('flags/us.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><path d="M3 3"/></svg>');

    const load = createIconLoader({ svgsDirs: [tmp] });
    const flag = load('us', 'flags');

    assert.ok(!flag.includes('"512"'), 'a 512px box would blow past the 1em icon sizing');
    assert.ok(flag.includes('viewBox="0 0 512 512"'), 'the viewBox is not a dimension');
  });
});
