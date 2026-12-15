/**
 * motion tests, the shared animation engine: its pure logic (the count-up
 * parser/formatter round-trip, the rainbow) on Node, straight from dist, and what
 * it does to a page in a real one. Reveals and rotators are exercised end-to-end
 * by @omega.js/web's build and the browser proof.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, clientPage, SRC } = require('../lib/door.js');

const DIST_PATH = path.join(SRC, '..', 'dist', 'modules', 'motion.js');
const modules = {
  motion: path.join(SRC, 'modules', 'motion.js'),
  page: path.join(__dirname, '..', 'lib', 'page', 'motion.js'),
};

const REDUCED = { 'prefers-reduced-motion': 'reduce' };

// A dotfield 200 by 100, its dots coloured by the page's theme.
const FIELD = [
  '<style>:root { --omega-line-strong: #808080; } :root[data-bs-theme="light"] { --omega-line-strong: #ffffff; }</style>',
  '<div data-omega-dotfield="20" style="width: 200px; height: 100px"></div>',
].join('');

describe('motion', () => {
  let motion;

  before(() => { motion = require(DIST_PATH); });

  test('motion > parseCountTarget > parses plain integers with grouping and suffixes', () => {
    assert.deepStrictEqual(motion.parseCountTarget('12,400+'), {
      prefix: '',
      value: 12400,
      decimals: 0,
      suffix: '+',
      grouped: true,
    });
  });

  test('motion > parseCountTarget > parses currency prefixes and decimals', () => {
    assert.deepStrictEqual(motion.parseCountTarget('$1,234.56'), {
      prefix: '$',
      value: 1234.56,
      decimals: 2,
      suffix: '',
      grouped: true,
    });
  });

  test('motion > parseCountTarget > parses percentages and ratings', () => {
    assert.deepStrictEqual(motion.parseCountTarget('99.98%'), {
      prefix: '',
      value: 99.98,
      decimals: 2,
      suffix: '%',
      grouped: false,
    });
    assert.deepStrictEqual(motion.parseCountTarget('4.9/5'), {
      prefix: '',
      value: 4.9,
      decimals: 1,
      suffix: '/5',
      grouped: false,
    });
  });

  test('motion > parseCountTarget > returns null for text without a number', () => {
    assert.strictEqual(motion.parseCountTarget('Unlimited'), null);
    assert.strictEqual(motion.parseCountTarget(''), null);
  });

  test('motion > formatCount > round-trips the parsed target at full value', () => {
    for (const text of ['12,400+', '$1,234.56', '99.98%', '4.9/5', '200+', '2017', '120+']) {
      const target = motion.parseCountTarget(text);
      assert.strictEqual(motion.formatCount(target, target.value), text);
    }
  });

  test('motion > formatCount > formats intermediate frames with the target decimals and grouping', () => {
    const target = motion.parseCountTarget('50,000+');
    assert.strictEqual(motion.formatCount(target, 12345.678), '12,346+');
  });

  test('motion > formatCount > never invents grouping the markup did not have (years stay years)', () => {
    const year = motion.parseCountTarget('2017');
    assert.strictEqual(motion.formatCount(year, 2017), '2017');
    assert.strictEqual(motion.formatCount(year, 1234.5), '1235');
  });

  test('motion > marqueeCopies > clones the set until half the track covers the container', () => {
    // 500px set in a 1400px container → 3 copies per half (1500 ≥ 1400)
    assert.strictEqual(motion.marqueeCopies(500, 1400), 3);
    // exact fit needs no extra copy
    assert.strictEqual(motion.marqueeCopies(700, 1400), 2);
    // a set already wider than the container needs one copy
    assert.strictEqual(motion.marqueeCopies(1600, 1400), 1);
  });

  test('motion > marqueeCopies > falls back to one copy when geometry is unmeasurable', () => {
    assert.strictEqual(motion.marqueeCopies(0, 1400), 1);
    assert.strictEqual(motion.marqueeCopies(500, 0), 1);
    assert.strictEqual(motion.marqueeCopies(NaN, 1400), 1);
  });

  test('motion > rainbowColor > returns valid rgb channels and is deterministic', () => {
    const a = motion.rainbowColor(100, 50, 1400, 2);
    const b = motion.rainbowColor(100, 50, 1400, 2);

    assert.deepStrictEqual(a, b);
    a.forEach((channel) => {
      assert.ok(Number.isInteger(channel) && channel >= 0 && channel <= 255, `channel in range: ${channel}`);
    });
  });

  test('motion > rainbowColor > the palette advances across the field: one gradient, not confetti', () => {
    // Same moment, positions a quarter-field apart → clearly different colors
    const left = motion.rainbowColor(0, 0, 1400, 0);
    const mid = motion.rainbowColor(700, 0, 1400, 0);
    assert.notDeepStrictEqual(left, mid);
  });

  test('motion > rainbowColor > lands exactly on the classy pastel stops at their positions', () => {
    // pos = x / (width * 1.25) at t=0, y=0 → one segment every 1750/7 = 250px
    assert.deepStrictEqual(motion.rainbowColor(0, 0, 1400, 0), [0xf2, 0xd4, 0x78], 'butter');
    assert.deepStrictEqual(motion.rainbowColor(250, 0, 1400, 0), [0xf2, 0xa2, 0x88], 'coral');
    assert.deepStrictEqual(motion.rainbowColor(500, 0, 1400, 0), [0xf0, 0x94, 0xc2], 'pink');
    assert.deepStrictEqual(motion.rainbowColor(750, 0, 1400, 0), [0xbd, 0x97, 0xf2], 'lavender');
    assert.deepStrictEqual(motion.rainbowColor(1000, 0, 1400, 0), [0x88, 0xb4, 0xf2], 'periwinkle');
    assert.deepStrictEqual(motion.rainbowColor(1250, 0, 1400, 0), [0x7f, 0xd9, 0xcf], 'aqua');
    assert.deepStrictEqual(motion.rainbowColor(1500, 0, 1400, 0), [0xa5, 0xe0, 0x8c], 'soft green');
    // The last stop repeats the first, so the sweep wraps back to butter
    assert.deepStrictEqual(motion.rainbowColor(1750, 0, 1400, 0), [0xf2, 0xd4, 0x78], 'wraps to butter');
  });

  test('motion > rainbowColor > blends per channel between adjacent stops', () => {
    // Halfway through the butter → coral segment
    assert.deepStrictEqual(motion.rainbowColor(125, 0, 1400, 0), [
      0xf2,
      Math.round((0xd4 + 0xa2) / 2),
      Math.round((0x78 + 0x88) / 2),
    ]);
  });

  test('motion > rainbowColor > drifts with time and wraps cleanly past a full cycle', () => {
    const now = motion.rainbowColor(300, 100, 1400, 0);
    const later = motion.rainbowColor(300, 100, 1400, 5);
    assert.notDeepStrictEqual(now, later, 'gradient moves over time');

    // t*0.05 → a full hue cycle every 20s: same dot, same color again
    const cycled = motion.rainbowColor(300, 100, 1400, 20);
    assert.deepStrictEqual(now, cycled);
  });

  test('motion > rainbowColor > fills a caller-supplied array without allocating (hot loop contract)', () => {
    const out = [0, 0, 0];
    const result = motion.rainbowColor(64, 64, 800, 1, out);
    assert.strictEqual(result, out);
  });

  test('motion > createMotion > returns the engine surface and stays inert without a document', () => {
    const engine = motion.createMotion();

    assert.strictEqual(typeof engine.start, 'function');
    assert.strictEqual(typeof engine.stop, 'function');
    assert.strictEqual(typeof engine.scan, 'function');

    // No document on Node: start()/scan()/stop() must not throw.
    engine.start();
    engine.scan(null);
    engine.stop();
  });

  // CSS can park an animation but cannot pause a <video>, so the engine pauses
  // every autoplaying one for a visitor who asked for stillness.
  const VIDEO = '<video autoplay loop muted></video>';

  test('motion > reduced-motion video park > pauses an autoplaying video and shows its controls, and a rescan never pauses one the visitor started', async () => {
    const { call } = await clientPage({ html: VIDEO, media: REDUCED, modules });
    const seen = await call(async ({ motion: module, page }) => {
      const $video = await page.playing();
      const states = [page.videoState()];
      module.createMotion().scan(document);
      states.push(page.videoState());

      await $video.play(); // the visitor pressed play
      module.createMotion().scan(document);
      states.push(page.videoState());
      return states;
    });

    assert.deepStrictEqual(seen, [
      { paused: false, autoplay: true, attribute: true, controls: false },
      // parked, the attribute gone so it will not restart itself, and the controls to start it by hand
      { paused: true, autoplay: false, attribute: false, controls: true },
      { paused: false, autoplay: false, attribute: false, controls: true },
    ]);
  });

  test('motion > reduced-motion video park > leaves an autoplaying video alone when the visitor asked for nothing', async () => {
    const { call } = await clientPage({ html: VIDEO, modules });
    const seen = await call(async ({ motion: module, page }) => {
      await page.playing();
      module.createMotion().scan(document);
      return page.videoState();
    });
    assert.deepStrictEqual(seen, { paused: false, autoplay: true, attribute: true, controls: false }, 'the authored playback stands');
  });

  // The dotfield canvas must not repaint its grid inside the LCP window.
  test('motion > first-paint budget > dotfield > paints nothing until first paint has settled, then hands the CSS fallback dots off on the first grid', async () => {
    const { call } = await clientPage({ html: FIELD, modules });
    const seen = await call(async ({ motion: module, page }) => {
      const field = page.watchField(document.querySelector('[data-omega-dotfield]'));
      const engine = module.createMotion();
      engine.scan(document);
      engine.scan(document); // a MutationObserver rescan, before the stamp exists
      const atScan = { log: [...field.log], frames: field.frames.length };
      await page.until(() => page.grids(field.log) > 1);
      return { atScan, log: field.log.slice(0, 4), dots: field.dots(), canvases: document.querySelectorAll('canvas').length };
    });

    assert.deepStrictEqual(seen.atScan, { log: [{ at: 'idle asked', stamped: null }], frames: 0 }, 'the scan itself paints nothing and arms no animation frame');
    // `.omega-dotgrid[data-omega-dotfield-ready]::before` fades the CSS
    // dots out on this stamp, so an early one leaves the hero blank.
    assert.deepStrictEqual(seen.log.slice(1), [
      { at: 'settled', stamped: null },
      { at: 'grid', stamped: null },
      { at: 'grid', stamped: 'true' },
    ]);
    assert.ok(seen.dots > 0, 'and it is a real grid');
    assert.strictEqual(seen.canvases, 1, 'one canvas and one field painting it, however often it is scanned');
  });

  for (const [named, idle] of [['asking for idle time', true], ['starting on a browser with no requestIdleCallback', false]]) {
    test(`motion > first-paint budget > dotfield > waits for the load event before ${named}, and measures nothing before it`, async () => {
      const { call } = await clientPage({ modules });
      const seen = await call(async ({ motion: module, page }, html, keeps) => {
        if (!keeps) delete window.requestIdleCallback;
        page.stillLoading(html);
        const $field = document.querySelector('[data-omega-dotfield]');
        const field = page.watchField($field);
        let measures = 0;
        const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
        Object.defineProperty($field, 'clientWidth', { get() { measures += 1; return get.call(this); } });

        module.createMotion().scan(document);
        const asked = field.frames.length;
        // The resize observer's own first callback comes a frame after the scan
        await page.frames(3);
        const { width } = document.querySelector('canvas');
        const loading = { state: document.readyState, log: [...field.log], asked, measures, width };

        document.close();
        await page.until(() => page.grids(field.log) > 0);
        const settled = { first: field.log[0].at, measures, width: document.querySelector('canvas').width / Math.min(devicePixelRatio, 2) };
        $field.style.width = '300px';
        await page.until(() => document.querySelector('canvas').width !== settled.width * Math.min(devicePixelRatio, 2));
        return { loading, settled, resized: document.querySelector('canvas').width / Math.min(devicePixelRatio, 2) };
      }, FIELD, idle);

      // 300 is the width a canvas nobody sized has
      assert.deepStrictEqual(seen.loading, { state: 'loading', log: [], asked: 0, measures: 0, width: 300 }, 'a document still loading paints, measures and allocates nothing');
      assert.strictEqual(seen.settled.first, idle ? 'idle asked' : 'grid', 'the field starts once the page is loaded');
      assert.ok(seen.settled.measures > 0, 'the settle callback is what measures');
      assert.strictEqual(seen.settled.width, 200, 'and sizes the canvas to the field');
      assert.strictEqual(seen.resized, 300, 'a resize after settle is honored as before');
    });
  }

  // The frames are stepped by hand here: no display this runs on draws at both rates.
  test('motion > first-paint budget > dotfield > caps the repaint cadence at 30fps, whatever the display runs at', async () => {
    for (const rate of [60, 120]) {
      const { call } = await clientPage({ html: FIELD, modules });
      const painted = await call(async ({ motion: module, page }, hertz) => {
        const field = page.watchField(document.querySelector('[data-omega-dotfield]'));
        const queue = [];
        window.requestAnimationFrame = (fn) => queue.push(fn);
        module.createMotion().scan(document);
        await page.until(() => queue.length > 0);
        // One second of that display
        for (let frame = 0; frame <= hertz; frame += 1) queue.splice(0).forEach((fn) => fn((frame * 1000) / hertz));
        return page.grids(field.log);
      }, rate);
      assert.ok(painted >= 29 && painted <= 31, `~30 repaints in a second at ${rate}Hz, got ${painted}`);
    }
  });

  test('motion > first-paint budget > dotfield > gives a reduced-motion visitor a static grid and no loop, redrawn in the colour of a new theme and on a resize', async () => {
    const { call } = await clientPage({ html: FIELD, media: REDUCED, modules });
    const seen = await call(async ({ motion: module, page }) => {
      const $field = document.querySelector('[data-omega-dotfield]');
      const field = page.watchField($field);
      const state = () => ({ grids: page.grids(field.log), colour: field.colour() ?? null, stamped: $field.dataset.omegaDotfieldReady ?? null });
      module.createMotion().scan(document);
      const steps = { scan: state() };
      await page.until(() => page.grids(field.log) > 0);
      steps.frames = field.frames.length;

      // Its resize observer's first callback may repaint the one grid once
      await page.frames(3);
      steps.still = state();
      await page.frames(10);
      steps.later = state();

      document.documentElement.setAttribute('data-bs-theme', 'light'); // --omega-line-strong changes
      await page.frames(3);
      steps.flipped = state();
      $field.style.width = '300px';
      await page.frames(3);
      steps.resized = state();
      return steps;
    });

    assert.deepStrictEqual(seen.scan, { grids: 0, colour: null, stamped: null }, 'not even the static grid competes with first paint');
    assert.strictEqual(seen.frames, 0, 'no animation frame was ever armed');
    assert.strictEqual(seen.still.stamped, 'true', 'the CSS handoff stamp lands with that grid');
    assert.deepStrictEqual(seen.later, seen.still, 'and nothing repaints it');
    assert.strictEqual(seen.flipped.grids, seen.still.grids + 1, 'a theme flip redraws it, once');
    assert.notStrictEqual(seen.flipped.colour, seen.still.colour, 'in the color the new theme reads');
    assert.strictEqual(seen.resized.grids, seen.flipped.grids + 1, 'the resize redraws it');
    assert.notStrictEqual(seen.resized.colour, seen.still.colour, 'never in the color of the theme it left');
  });

  // The marquee must not read geometry in the tick it replaces the track's
  // children (a forced reflow). A set of two 150px items in a 900px container.
  const MARQUEE = [
    '<style>.omega-marquee__track { display: inline-flex; } .omega-marquee__track > p { flex: none; width: 150px; margin: 0; overflow: hidden; }</style>',
    '<div data-omega-marquee style="width: 900px"><div class="omega-marquee__track"><p></p><p></p></div></div>',
  ].join('');

  test('motion > first-paint budget > marquee > reads the track geometry in a later frame, never in the mutation tick', async () => {
    const { call } = await clientPage({ html: MARQUEE, modules });
    const seen = await call(async ({ motion: module, page }) => {
      const $track = document.querySelector('.omega-marquee__track');
      const writes = page.callsOf($track, 'replaceChildren');
      const reads = page.callsOf($track, 'getBoundingClientRect');
      module.createMotion().scan(document);
      const atScan = { writes: writes.length, reads: reads.length, items: $track.children.length };
      await page.until(() => $track.children.length > 2);
      return { atScan, reads: reads.length, items: $track.children.length, speed: $track.style.getPropertyValue('--omega-marquee-speed') };
    });

    assert.deepStrictEqual(seen.atScan, { writes: 1, reads: 0, items: 2 }, 'the write lands alone, with no read behind it');
    assert.strictEqual(seen.reads, 1, 'and the read after the frame');
    // 300px set, 900px container → 3 copies per half, doubled
    assert.strictEqual(seen.items, 12, 'the clones still land, in that frame');
    assert.strictEqual(seen.speed, '11s', 'and the duration comes from the SET width');
  });

  test('motion > first-paint budget > marquee > a burst of rebuilds still measures the bare set, never a cloned track', async () => {
    let answer;
    const gate = new Promise((resolve) => { answer = resolve; });
    const { call } = await clientPage({ html: MARQUEE, modules, routes: { '/logo.svg': async () => { await gate; return { abort: true }; } } });
    const seen = await call(async ({ motion: module, page }) => {
      const $track = document.querySelector('.omega-marquee__track');
      const images = Array.from($track.children, ($item) => {
        const $image = Object.assign(new Image(), { src: '/logo.svg' });
        $item.append($image);
        return $image;
      });
      const writes = page.callsOf($track, 'replaceChildren');
      module.createMotion().scan(document);
      await document.fonts.ready;
      await page.frames(2);

      // Both images decode in the same tick, so two rebuilds queue for one
      // frame: the second must not measure what the first just cloned.
      const before = writes.length;
      images.forEach(($image) => $image.dispatchEvent(new Event('load')));
      const rebuilds = writes.length - before;
      await page.frames(2);
      return { rebuilds, items: $track.children.length, speed: $track.style.getPropertyValue('--omega-marquee-speed') };
    });
    answer();

    assert.deepStrictEqual(seen, { rebuilds: 2, items: 12, speed: '11s' }, 'one set of clones, not a doubling, and the duration still the set width');
  });
});
