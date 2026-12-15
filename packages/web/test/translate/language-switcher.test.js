/**
 * The footer language switcher: it renders CLIENT-SIDE from the page's own
 * `link[rel=alternate][hreflang]` tags, which the translate pass stitches AFTER
 * a page's copies are written, so the menu can only ever offer a language that
 * was actually produced ("hreflang never lies").
 *
 * Beside the cases on a real page of alternates, one real mini-site build proves
 * the classy footer ships the empty mount for the module to fill.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { languageLabel } = require('../../core/js/core/language-switcher.js');
const { buildWith: sharedBuildWith, miniData } = require('../lib/build.js');
const { CORE_DIR } = require('../lib/web-target.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'language-switcher-test');

const ENTRY = path.join(CORE_DIR, 'js', 'core', 'language-switcher.js');

// The footer's own mount, as the build below renders it.
const MOUNT = '<div data-omega-language-switcher hidden><ul data-omega-language-list></ul></div>';

const EN_ES_FR = [
  { hreflang: 'x-default', href: 'https://example.com/about' },
  { hreflang: 'en', href: 'https://example.com/about' },
  { hreflang: 'es', href: 'https://example.com/es/about' },
  { hreflang: 'fr', href: 'https://example.com/fr/about' },
];

// The site's emitted flag set: it ships a flag for English and Spanish, and none for French.
const FLAG = { body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>', headers: { 'content-type': 'image/svg+xml' } };
const FLAGS = {
  '/assets/icons/flags/lang/en.svg': FLAG,
  '/assets/icons/flags/lang/es.svg': FLAG,
  '/assets/icons/flags/lang/fr.svg': { status: 404 },
};

/**
 * A page in one language, carrying these alternates, the switcher loaded and not run.
 * @param {{lang?: string, alternates?: object[], body?: string}} options
 * @returns {Promise<Function>} the page's `call`
 */
async function translatedPage({ lang = 'en', alternates = EN_ES_FR, body = '' }) {
  const links = alternates.map(({ hreflang, href }) => `<link rel="alternate" hreflang="${hreflang}" href="${href.replace(/&/g, '&amp;')}">`).join('');
  const { load, call } = await casePage({
    html: `<html lang="${lang}"><head>${links}</head><body>${body}</body></html>`,
    routes: FLAGS,
  });
  await load({ switcher: ENTRY });

  return call;
}

/** The rows the module reads off the page's alternates, and the markup it draws of them. */
const read = (call) => call(({ switcher }) => {
  const entries = switcher.languageEntries(document.querySelectorAll('link[hreflang]'), document.documentElement.lang);
  return { entries, html: switcher.switcherHtml(entries) };
});

/** Run the mount, and answer its count and what stands in the page at once, before any flag has answered. */
const mount = (call) => call(({ switcher }) => {
  const count = switcher.mountLanguageSwitcher(document);
  const $mount = document.querySelector('[data-omega-language-switcher]');
  return { count, hidden: $mount?.hidden, list: document.querySelector('[data-omega-language-list]')?.innerHTML };
});

/** The languages whose flag is drawn, once the missing one has been told apart from the rest. */
const drawnFlags = (t, call) => t.waitFor(async () => {
  const flags = await call(() => [...document.querySelectorAll('img')].map((flag) => ({
    code: /(\w+)\.svg$/.exec(flag.src)[1],
    drawn: flag.naturalWidth > 0,
  })));
  assert.ok(flags.every(({ drawn }) => drawn), 'a flag still has no picture');
  return flags.map(({ code }) => code);
}, { timeout: SPAWN_TIMEOUT });

describe('language-switcher', () => {
  test('labels: every language names itself; an unknown code falls back to its upper-cased code', () => {
    assert.strictEqual(languageLabel('en'), 'English');
    assert.strictEqual(languageLabel('es'), 'Español', 'a native name, not the English exonym');
    assert.strictEqual(languageLabel('qq'), 'QQ', 'no display name exists → the code labels the row');
    assert.strictEqual(languageLabel('not a code'), 'NOT A CODE', 'a malformed code never throws out of the render');
  });

  // ─── The markup the module fills ─────────────────────────────────────────────
  test('built classy footer ships the empty mount, hidden, with no build-time language rows', async () => {
    const pages = await buildWith(miniData);
    const html = pages.get('/blog');

    assert.match(html, /data-omega-language-switcher/, 'the footer carries the mount');
    assert.match(html, /<div class="dropup omega-language-dropdown" data-omega-language-switcher hidden>/, 'hidden until the DOM proves a second language exists');
    assert.match(html, /<ul class="dropdown-menu" data-omega-language-list><\/ul>/, 'the list ships EMPTY: the client fills it from hreflang');
    assert.ok(!html.includes('omega-language-dropdown-item'), 'the old build-time row (which named configured, not produced, languages) is gone');
  });

  test('every theme gets the mount: the footer include is classy\'s, the base layer of every chain', async () => {
    const pages = await buildWith({ ...miniData, theme: { id: 'newsflash' } });
    const html = pages.get('/blog');

    assert.match(html, /<ul class="dropdown-menu" data-omega-language-list><\/ul>/, 'newsflash inherits the one shared footer, mount and all');
  });

  // ─── The DOM read ────────────────────────────────────────────────────────────
  test('entries: x-default is dropped, repeated codes collapse, the page language is marked current', async () => {
    const { entries } = await read(await translatedPage({
      lang: 'es',
      alternates: [
        ...EN_ES_FR,
        { hreflang: 'ES', href: 'https://example.com/es/about' },
        { hreflang: 'de', href: '' },
      ],
    }));

    assert.deepStrictEqual(entries.map((entry) => entry.code), ['en', 'es', 'fr'], 'x-default, the duplicate and the href-less tag are all out');
    assert.deepStrictEqual(entries.map((entry) => entry.current), [false, true, false], 'documentElement.lang picks the current row');
    assert.strictEqual(entries[1].href, 'https://example.com/es/about', 'each row carries its alternate href verbatim');
  });

  test('html: hrefs and labels are escaped: a query-string permalink stays valid markup', async () => {
    const { html } = await read(await translatedPage({
      alternates: [
        { hreflang: 'en', href: 'https://example.com/search?a=1&b=2' },
        { hreflang: 'es', href: 'https://example.com/es/search?a=1&b=2' },
      ],
    }));

    assert.ok(html.includes('href="https://example.com/search?a=1&amp;b=2"'), 'the ampersand is escaped, not raw');
    assert.ok(!html.includes('&b=2"'), 'no unescaped entity survives');
    assert.match(html, /class="dropdown-item active"[^>]*aria-current="true"/, 'the current language is marked for sight and for screen readers');
    assert.strictEqual(html.match(/<li>/g).length, 2, 'one row per language');
  });

  // ─── The flags ───────────────────────────────────────────────────────────────
  test('html: every row carries its flag BEFORE the name, fetched by its own code', async () => {
    const { html } = await read(await translatedPage({}));

    assert.strictEqual(html.match(/<img class="omega-language-flag"/g).length, 3, 'one flag per language row');
    assert.match(html, /<img class="omega-language-flag" data-omega-language-flag src="\/assets\/icons\/flags\/lang\/es\.svg" alt="" loading="lazy">Español/, 'the flag precedes the label, from the emitted core set, at the row\'s own hreflang code');
    assert.ok(!html.includes('alt="Español"'), 'the flag is decorative: the label beside it already names the language');
  });

  test('flags: a language the emitted set has no file for removes its own image', async (t) => {
    const call = await translatedPage({ body: '<ul></ul>' });

    const wired = await call(({ switcher }) => {
      const $list = document.querySelector('ul');
      $list.innerHTML = ['en', 'fr'].map((code) => `<li><img data-omega-language-flag src="/assets/icons/flags/lang/${code}.svg"></li>`).join('');
      return switcher.wireFlagFallback($list);
    });

    assert.strictEqual(wired, 2, 'every rendered flag is wired');
    assert.deepStrictEqual(await drawnFlags(t, call), ['en'], 'a 404 leaves no broken-image glyph in the row, and a flag that loads is untouched');
  });

  // ─── The mount ───────────────────────────────────────────────────────────────
  test('mount: a translated page renders one row per produced language and unhides the menu', async (t) => {
    const call = await translatedPage({ lang: 'es', body: MOUNT });
    const { count, hidden, list } = await mount(call);

    assert.strictEqual(count, 3, 'en + es + fr: x-default is not a language');
    assert.strictEqual(hidden, false, 'a real choice shows the control');
    assert.ok(list.includes('src="/assets/icons/flags/lang/en.svg"'), 'each row ships its flag');
    assert.ok(list.includes('href="https://example.com/fr/about"'), 'each produced copy is reachable');
    assert.ok(list.includes('lang="es" dir="auto" hreflang="es" class="dropdown-item active"'), 'the current language row is the active one, bidi-isolated');
    assert.deepStrictEqual(await drawnFlags(t, call), ['en', 'es'], 'the mount wires the missing-flag fallback');
  });

  test('mount: a page with only its own language renders nothing and stays hidden', async () => {
    const { count, hidden, list } = await mount(await translatedPage({
      alternates: [
        { hreflang: 'x-default', href: 'https://example.com/legal' },
        { hreflang: 'en', href: 'https://example.com/legal' },
      ],
      body: MOUNT,
    }));

    assert.strictEqual(count, 0, 'one language is not a choice');
    assert.strictEqual(hidden, true, 'the control stays out of the footer');
    assert.strictEqual(list, '', 'nothing rendered');
  });

  test('mount: a surface with no switcher markup is a no-op', async () => {
    const call = await translatedPage({ body: '<main>An admin page.</main>' });

    assert.strictEqual((await mount(call)).count, 0, 'no mount, no work: admin/app shells carry no footer');
    assert.strictEqual(await call(() => document.body.innerHTML), '<main>An admin page.</main>', 'nothing rendered');
  });
});
