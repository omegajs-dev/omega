/**
 * The hero's custom-animation slot
 * ([#441](https://github.com/Omega-JS-Stack/omega/issues/441), Ian's ruling
 * 2026-08-25).
 *
 * A brand that wants a moving hero visual makes ONE folder —
 * `src/_hero/<name>/{index.html, style.scss, script.js}` — and names it in the
 * hero's frontmatter (`demo: { type: 'custom', name: '<name>' }`). Three lanes
 * have to land for that to be true: the markup resolves through the layer
 * chain, the sheet compiles into the main bundle beside every section.scss, and
 * the script registers on the same DOM-presence init the section JS lane uses.
 *
 * The framework ships `orbit` as the reference animation, in exactly that
 * shape, so the slot is proven by a real entry rather than a fixture — and a
 * consumer folder overriding the name is proven against it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, escapeRegex } = require('@omega.js/web/test');
const sass = require('sass');

const { buildSite, buildWith: sharedBuildWith, miniData, MINI } = require('./lib/build.js');
const { BASE_THEME } = require('./lib/web-target.js');
const { collectHeroAnimations, HERO_DIR, HERO_FILES } = require('../dist/hero-animations.js');
const { sectionsImporter, layeredFileImporter } = require('../dist/assets.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'hero-animation-test');

const REFERENCE = path.join(BASE_THEME, HERO_DIR, 'orbit');

describe('hero-animation', () => {
  test('#441: the framework ships one reference animation, in the shape a consumer authors', () => {
    for (const file of Object.values(HERO_FILES)) {
      assert.ok(fs.existsSync(path.join(REFERENCE, file)), `themes/base/${HERO_DIR}/orbit/${file}: the slot's three lanes, all present`);
    }

    // The accessibility contract: any animation ships its reduced-motion branch
    // in the same change (docs/shared/theming.md).
    const sheet = fs.readFileSync(path.join(REFERENCE, HERO_FILES.scss), 'utf8');
    assert.match(sheet, /prefers-reduced-motion: reduce/, 'the reference animation parks for reduced motion');
    assert.match(sheet, /animation: none/, '…by dropping its loops, not by hiding the piece');

    // Token-only: a hero animation re-inks with the brand like every other
    // surface, so it names no colour of its own.
    const declarations = sheet.replace(/\/\/[^\n]*/g, '');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(declarations), 'no hardcoded colours: the sheet reads --omega-* tokens');
  });

  test('#441: a named animation renders into the hero\'s custom demo slot', async () => {
    const pages = await buildWith(miniData);
    // The hero's own showcase roster carries the named-folder variant, so the
    // gallery frame IS the rendered proof.
    const frame = pages.get('/test/sections/marketing/hero/frames/custom-animation');

    assert.ok(frame, 'the variant renders as a frame page');
    assert.match(frame, /<div id="hero-demo-custom"/, 'it lands in the custom demo slot');
    assert.match(frame, /data-omega-hero="orbit"/, 'wrapped in the hook that boots its script.js');
    assert.match(frame, /class="omega-orbit"/, 'and the folder\'s own markup is what rendered');
    assert.match(frame, /<i class="fa-solid fa-globe" data-omega-fa="solid\/globe"><svg/, 'the folder\'s icons go through the build\'s inlining pass');

    // The other custom lane is untouched: call-site markup still fills the slot.
    const authored = pages.get('/test/sections/marketing/hero/frames/custom-slot');
    assert.match(authored, /id="demo-brand-color"/, 'an authored `options.content` still renders');
    assert.ok(!authored.includes('data-omega-hero'), 'and never claims a folder it did not name');
  });

  test('#441: a consumer folder wins the name over the framework\'s own', async () => {
    const consumerDir = path.join(mkTmp('omega-hero-anim-'), 'src');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.mkdirSync(path.join(consumerDir, HERO_DIR, 'orbit'), { recursive: true });
    fs.writeFileSync(
      path.join(consumerDir, HERO_DIR, 'orbit', HERO_FILES.html),
      '<p class="brand-orbit">the brand\'s own orbit</p>\n',
    );
    fs.writeFileSync(path.join(consumerDir, 'pages', 'index.md'), [
      '---', 'layout: frontend/core/base', 'permalink: /', '---',
      '{% section "marketing/hero" %}',
      'demo:',
      '  enabled: true',
      '  type: custom',
      '  name: orbit',
      '{% endsection %}',
      '',
    ].join('\n'));

    const pages = await buildSite(consumerDir, miniData, { environment: 'development' }, 'hero-animation-consumer');
    const home = pages.get('/');

    assert.match(home, /class="brand-orbit"/, 'the consumer folder is what rendered');
    assert.ok(!home.includes('class="omega-orbit"'), 'the framework reference stepped aside: first layer wins the whole entry');
    assert.match(home, /data-omega-hero="orbit"/, 'the boot hook still names the animation');
  });

  test('#441: the folder\'s style.scss and script.js ride the section asset lanes', () => {
    const roots = [MINI, BASE_THEME];
    const collected = collectHeroAnimations(roots);
    const orbit = collected.find((entry) => entry.id === 'orbit');

    assert.ok(orbit, 'the walk finds the reference animation');
    assert.strictEqual(orbit.kind, 'hero', 'it reports the kind the boot registry keys on');
    assert.strictEqual(orbit.scss, path.join(REFERENCE, HERO_FILES.scss), 'the sheet is in the lane');
    assert.strictEqual(orbit.js, path.join(REFERENCE, HERO_FILES.js), 'and so is the script');

    // The CSS half, proven through the real importer core main.scss uses. From a
    // FILE, like the build does: sass resolves the module's own `file://` @use
    // list through the default filesystem importer, which compileString has none of.
    const entry = path.join(mkTmp('omega-hero-sass-'), 'main.scss');
    fs.writeFileSync(entry, "@use 'omega:sections';\n");
    const compiled = sass.compile(entry, {
      importers: [layeredFileImporter(roots), sectionsImporter(collected)],
      logger: { warn: () => {}, debug: () => {} },
    }).css;
    assert.match(compiled, /\.omega-orbit/, 'the animation\'s sheet compiles into the omega:sections lane');
    assert.match(compiled, /prefers-reduced-motion: reduce/, 'reduced-motion branch and all');

    // The JS half: the presence init contract, so bootSections can call it.
    const script = fs.readFileSync(path.join(REFERENCE, HERO_FILES.js), 'utf8');
    assert.match(script, /export default \(el\)/, 'script.js is a per-element init, like a section.js');
  });

  test('#441: an animation nobody authored fails the build, naming the folder it looked for', async () => {
    const consumerDir = path.join(mkTmp('omega-hero-missing-'), 'src');
    fs.mkdirSync(path.join(consumerDir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(consumerDir, 'pages', 'index.md'), [
      '---', 'layout: frontend/core/base', 'permalink: /', '---',
      '{% section "marketing/hero" %}',
      'demo:',
      '  enabled: true',
      '  type: custom',
      '  name: nope',
      '{% endsection %}',
      '',
    ].join('\n'));

    await assert.rejects(buildSite(consumerDir, miniData, { environment: 'development' }, 'hero-animation-missing'), (error) => {
      const parts = [];
      for (let node = error; node; node = node.originalError || node.cause) parts.push(node.message);
      const message = parts.join(' | ');
      assert.match(message, /hero_animation "nope"/, 'the error names the animation');
      assert.match(message, new RegExp(escapeRegex(`${HERO_DIR}/nope/${HERO_FILES.html}`)), '…and the file it looked for');
      return true;
    });
  });
});
