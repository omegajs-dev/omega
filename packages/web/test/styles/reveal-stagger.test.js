/**
 * ONE reveal stagger. The motion engine and head.html's inline first-paint
 * starter both hand a `[data-omega-reveal-stagger]` parent's reveals their
 * `--omega-reveal-delay`, and a drifted copy animates a band at the wrong
 * rhythm. The starter cannot import the module, so the build templates the
 * module's own source into it: these cases hold the rendered starter and the
 * module to one rule, each run alone over the same band in a page of its own,
 * and the head to carrying no hand-written copy.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { buildWith, miniData } = require('../lib/build.js');
const { CORE_DIR } = require('../lib/web-target.js');
const { applyStagger } = require('@omega.js/client/modules/reveal-stagger.js');

const HEAD = path.join(CORE_DIR, '_includes', 'core', 'head.html');
const MOTION = require.resolve('@omega.js/client/modules/motion.js');

// The authored `data-omega-reveal-stagger` values, and what each hands three
// reveals: 60ms a step when the parent names none. Hard-coded on purpose, so a
// default moved anywhere fails.
const DELAYS = { '': ['0ms', '60ms', '120ms'], 40: ['0ms', '40ms', '80ms'] };

// A first-paint band holding one stagger parent per value.
const BAND = `<section data-omega-first-paint>${Object.keys(DELAYS).map((step) => (
  `<div data-omega-reveal-stagger="${step}">${'<p data-omega-reveal>copy</p>'.repeat(3)}</div>`
)).join('')}</section>`;

/** Each stagger parent's value to its reveals' delays, in document order, and whether every reveal is in. */
const readBand = (call) => call(() => ({
  delays: Object.fromEntries([...document.querySelectorAll('[data-omega-reveal-stagger]')].map((parent) => [
    parent.getAttribute('data-omega-reveal-stagger'),
    [...parent.children].map((reveal) => reveal.style.getPropertyValue('--omega-reveal-delay')),
  ])),
  inview: [...document.querySelectorAll('[data-omega-reveal]')].every((reveal) => reveal.getAttribute('data-omega-inview') === 'true'),
}));

describe('reveal-stagger-pin', () => {
  test('the rendered starter carries the motion module\'s stagger, and the head no copy of it', async (t) => {
    const pages = await buildWith(miniData, {}, 'reveal-stagger-pin');
    const home = pages.get('/');
    assert.ok(home, 'the fixture home page builds');

    const head = home.slice(0, home.indexOf('</head>'));
    const starter = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((match) => match[1])
      .find((body) => body.includes('data-omega-first-paint'));
    assert.ok(starter, 'the head renders the inline first-paint starter');

    assert.ok(starter.includes(String(applyStagger)), 'the starter runs the module\'s applyStagger, templated in from its own source');

    const source = fs.readFileSync(HEAD, 'utf8');
    assert.ok(!source.includes('--omega-reveal-delay'), 'head.html writes no delay formula of its own: the module is the one home');
    assert.ok(!/\|\|\s*60\b/.test(source), 'head.html writes no default step of its own');

    const motion = fs.readFileSync(MOTION, 'utf8');
    assert.match(motion, /import \{ applyStagger \} from '\.\/reveal-stagger\.js';/, 'the motion engine imports the same applyStagger');
    assert.ok(!motion.includes('--omega-reveal-delay'), 'and writes no delay formula of its own');

    // The starter alone, over the band as the parser hands it over: nothing is loaded.
    const started = await casePage({ html: `<html><head><script>${starter}</script></head><body>${BAND}</body></html>` });
    const stamped = await t.waitFor(async () => {
      const band = await readBand(started.call);
      assert.strictEqual(band.inview, true, 'the starter stamped every reveal it collected');
      return band;
    }, { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(stamped.delays, DELAYS, 'the rendered starter staggers by the authored step, and by the default when the parent names none');

    // The engine alone: web's first-paint script starts it as the page loads.
    const { load, call } = await casePage({ html: BAND });
    await load();
    assert.deepStrictEqual((await readBand(call)).delays, DELAYS, 'the engine writes the same delays');
  });
});
