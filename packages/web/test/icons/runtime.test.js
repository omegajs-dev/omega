/**
 * the runtime half of the ONE icon system: the watcher that upgrades
 * any `fa-*` (or `omega-flag-*`) element JS creates after the build, by
 * fetching that one icon out of the site's own emitted set.
 *
 * Each case runs the real resolver and `omega.icons` in a page of its own, the
 * icon files of the site being its routes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { WEB } = require('../lib/web-target.js');

const ICONS_ENTRY = path.join(WEB, 'runtime', 'icons.js');

const SVG = '<svg viewBox="0 0 512 512"><path d="M0 0h512v512H0z"/></svg>';
const ICON = { body: SVG, headers: { 'content-type': 'image/svg+xml' } };
const NO_ICON = { status: 404 };

/** A page of a site shipping these icon files; `asked()` is the path of each one it fetched, in order. */
async function iconPage(files, html = '') {
  const { load, call, requests, page } = await casePage({ html, routes: files });
  await load({ icons: ICONS_ENTRY });

  return { call, page, asked: () => requests().map((request) => request.path) };
}

/** Start the watcher as runtime/boot.js does, then build an `<i>` in JS and put it in the page. */
function addIcon({ icons, omega }, className) {
  omega.icons.start({ resolve: icons.createIconResolver({ development: false }) }, document);

  const $icon = document.createElement('i');
  $icon.className = className;
  document.body.append($icon);
}

/** What the last icon of the page holds, once its glyph is in. */
function drawnIcon(t, call) {
  return t.waitFor(async () => {
    const icon = await call(() => {
      const $icon = [...document.querySelectorAll('i')].at(-1);
      return { key: $icon.dataset.omegaFa ?? null, width: $icon.querySelector('svg')?.getAttribute('width') ?? null };
    });
    assert.notStrictEqual(icon.width, null, 'the glyph landed in the element, through the shared root-attribute pass');
    return icon;
  }, { timeout: SPAWN_TIMEOUT });
}

describe('icons-runtime', () => {
  test('the resolver fetches one icon out of the site\'s own emitted set', async () => {
    const { call, asked } = await iconPage({ '/assets/icons/solid/rocket.svg': ICON });

    const svg = await call(({ icons }) => icons.createIconResolver({ development: false })('rocket', 'solid'));

    assert.deepStrictEqual(asked(), ['/assets/icons/solid/rocket.svg']);
    assert.strictEqual(svg, SVG);
  });

  test('flags ride the same URL shape, one namespace over', async () => {
    const { call, asked } = await iconPage({ '/assets/icons/flags/us.svg': ICON });

    await call(({ icons }) => icons.createIconResolver({ development: false })('us', 'flags'));

    assert.deepStrictEqual(asked(), ['/assets/icons/flags/us.svg']);
  });

  test('a missing icon is LOUD in development and silent in production', async (t) => {
    const { call, page } = await iconPage({
      '/assets/icons/solid/not-a-real-glyph.svg': NO_ICON,
      '/assets/icons/brands/not-a-real-glyph.svg': NO_ICON,
      '/assets/icons/solid/nor-this-one.svg': NO_ICON,
      '/assets/icons/brands/nor-this-one.svg': NO_ICON,
    });
    // Chrome says a 404 of its own, so only the lines the code wrote count.
    const lines = [];
    page.on('console', (message) => {
      if (message.text().includes('[@omega.js/web:icons]')) lines.push(message.text());
    });
    const ask = (name, development) => call(({ icons }, wanted, loud) => icons.createIconResolver({ development: loud })(wanted, 'solid'), name, development);

    // Production first: a line it wrote would be in the list ahead of development's.
    assert.strictEqual(await ask('nor-this-one', false), null);
    assert.strictEqual(await ask('not-a-real-glyph', true), null, 'a miss resolves to nothing: never a wrong-glyph fallback');

    await t.waitFor(() => assert.ok(lines.length > 0, 'development says the miss'), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(lines.length, 1, 'exactly one line per miss, and none in production');
    assert.match(lines[0], /solid\/not-a-real-glyph/, 'the console names the icon');
  });

  test('the watcher upgrades an icon JS created after the build', async (t) => {
    const { call, asked } = await iconPage({ '/assets/icons/solid/bell.svg': ICON });

    await call(addIcon, 'fa-solid fa-bell fa-sm me-1');

    assert.deepStrictEqual(await drawnIcon(t, call), { key: 'solid/bell', width: '1em' });
    assert.deepStrictEqual(asked(), ['/assets/icons/solid/bell.svg'], 'only the icon actually asked for transfers');
  });

  test('the watcher upgrades a JS-created flag too', async (t) => {
    const { call, asked } = await iconPage({ '/assets/icons/flags/us.svg': ICON });

    await call(addIcon, 'omega-flag omega-flag-us');

    assert.strictEqual((await drawnIcon(t, call)).key, 'flags/us');
    assert.deepStrictEqual(asked(), ['/assets/icons/flags/us.svg']);
  });

  test('a brand mark falls back to brands/, so fa-solid fa-github renders', async (t) => {
    const { call, asked } = await iconPage({ '/assets/icons/solid/github.svg': NO_ICON, '/assets/icons/brands/github.svg': ICON });

    await call(addIcon, 'fa-solid fa-github');

    assert.strictEqual((await drawnIcon(t, call)).key, 'solid/github', 'the mark lands without the author knowing which side of the set it lives on');
    assert.deepStrictEqual(asked(), [
      '/assets/icons/solid/github.svg',
      '/assets/icons/brands/github.svg',
    ], 'the requested style first, then brands: icon-core\'s candidate order, the same one the build-time pass and desktop use');
  });

  test('an icon the build already inlined costs zero fetches', async (t) => {
    const { call, asked } = await iconPage(
      { '/assets/icons/solid/rocket.svg': ICON, '/assets/icons/solid/bell.svg': ICON },
      `<i class="fa-solid fa-rocket" data-omega-fa="solid/rocket">${SVG}</i>`,
    );

    // The first scan reads the inlined icon before the new one exists, so once
    // the new one is drawn any fetch for the first would be in the record.
    await call(addIcon, 'fa-solid fa-bell');
    await drawnIcon(t, call);

    assert.deepStrictEqual(asked(), ['/assets/icons/solid/bell.svg'], 'the build-time stamp is what makes the runtime free');
  });
});
