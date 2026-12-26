/**
 * The conditional-module gate in `core/js/main.js`, and which way each switch
 * reads when the config never mentions it.
 *
 * `client.consent.enabled` is a schema DEFAULT-TRUE key: a config that never
 * mentions it still loads the consent gate, or a tracker would load without
 * consent. The auth module and the picture loader are on by default too, and the
 * other two modules are opt-in here: an unmentioned switch is off.
 *
 * Each case runs the real main.js with every module it loads, and reads off the
 * page what each conditional one leaves there.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { brandPage } = require('../lib/brand-page.js');
const { buildWith, readPageConfig, miniData } = require('../lib/build.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MAIN = path.join(CORE_DIR, 'js', 'main.js');

// A build points `__theme__/` at the site's own theme chain; every chain ends in the base theme.
const STUBS = { '__theme__/_theme.js': "export { default } from '__main_assets__/themes/base/_theme.js';" };

// A development page talks to the local stack it was told of, here the case's routes.
const DEVELOPMENT = { environment: 'development', dev: { ports: { hosting: 5002 } } };

// What the picture loader, the social buttons and the icon audit act on.
const BODY = '<p data-lazy="@class arrived">Lazy</p><div data-social-share></div><i data-omega-icon-missing="solid/no-such-icon"></i>';

// The modules a config that mentions none of these sections loads.
const DEFAULT_ON = ['auth.js', 'lazy-loading.js', 'consent.js'];

/**
 * Run the real main.js on a page, signed out, and answer what it did there.
 * @param {object} switches - each opt-in section of `omega.config`, and `consent`, to its `enabled`, one left out never mentioned
 * @param {object} [page]
 * @param {boolean} [page.development] - a development build's page
 * @param {boolean} [page.iframed] - carrying the mark `body.html` stamps inside a frame before first paint
 * @param {object} [page.client] - the brand's `client` section, each section it names left as the brand wrote it
 * @param {string[]} [page.missing] - sections the page's config does not hold at all
 * @param {object} [page.routes] - `casePage`'s, beside the palette's roster
 * @returns {Promise<{loaded: string[], said: string[], errors: string[], sentTo: string[]}>} The conditional
 *   modules it loaded, its console lines, the errors among them or thrown, and each place the page was sent
 */
async function visit(switches, { development = false, iframed = false, client = {}, missing = [], routes = {} } = {}) {
  const { call, page } = await brandPage({
    html: `<html${iframed ? ' data-iframed="true"' : ''}><body>${BODY}</body></html>`,
    // Opt-in territory, where a visitor who has not answered is shown the banner.
    timeZone: 'Europe/Berlin',
    routes: { '/omega/test/roster': { json: { personas: [] } }, ...routes },
    modules: { main: MAIN },
    stubs: STUBS,
    config: { ...PAGE_CONFIG, ...(development ? DEVELOPMENT : { environment: 'production' }), client },
  });
  let audited = false;
  page.on('console', (message) => { if (message.text().includes('Missing icon "solid/no-such-icon"')) audited = true; });

  const { onPage, ...heard } = await call(async ({ main, omega }, enabled, written, absent) => {
    // The client fills in every switch a config never mentions, so each is taken out
    // again; the section keeps the settings its module draws from.
    ['consent', 'exitPopup', 'socialSharing'].filter((name) => !written.includes(name)).forEach((name) => {
      omega.config[name] = { config: omega.config[name].config, ...(name in enabled ? { enabled: enabled[name] } : {}) };
    });
    absent.forEach((name) => { delete omega.config[name]; });

    const said = [];
    const errors = [];
    const sentTo = [];
    ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
      const print = console[method];
      console[method] = (...args) => {
        said.push(args.filter((arg) => typeof arg === 'string' || arg instanceof Error).join(' '));
        if (method === 'error') errors.push(said.at(-1));
        print.apply(console, args);
      };
    });
    window.addEventListener('unhandledrejection', ({ reason }) => errors.push(String(reason)));
    navigation.addEventListener('navigate', ({ destination }) => { if (!destination.sameDocument) sentTo.push(destination.url); });

    // The auth module listens for the account. The dev palette is the one other module here that
    // does, and only once its tab is on the page.
    let guarded = false;
    const { listen } = omega.auth;
    omega.auth.listen = (...args) => {
      if (!document.querySelector('.omega-devbar-tab')) guarded = true;
      return listen.apply(omega.auth, args);
    };

    const $lazy = document.querySelector('[data-lazy]');

    await main.default({ omega, options: { paths: { pagePath: '/' } } });
    // A module waits on the DOM before it draws, which a parsed page settles at once.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    // Chrome tells a frame's observers in one task, in no set order: by the next task the loader's has heard too.
    await new Promise((resolve) => { new IntersectionObserver(() => setTimeout(resolve, 0)).observe($lazy); });

    return {
      onPage: {
        'auth.js': guarded,
        'lazy-loading.js': $lazy.classList.contains('arrived'),
        'consent.js': document.querySelector('.omega-consent') !== null,
        'exit-popup.js': omega.exitPopup !== null,
        'social-sharing.js': document.querySelector('[data-social-share-initialized]') !== null,
        'dev-palette.js': document.querySelector('.omega-devbar-tab') !== null,
      },
      said,
      errors,
      sentTo,
    };
  }, switches, Object.keys(client), missing);

  return {
    ...heard,
    loaded: Object.entries({ ...onPage, 'dev-icon-audit.js': audited }).filter(([, loaded]) => loaded).map(([name]) => name),
  };
}

/** The conditional modules alone, for a case about nothing else. */
const boot = async (switches, options) => (await visit(switches, options)).loaded;

/** The reason each console line about `section` gave for leaving its module out. */
function reasons(said, section) {
  return said.filter((line) => section.test(line)).flatMap((line) => line.match(/is (?:disabled|not configured)/) ?? []);
}

describe('main-conditional-modules', () => {
  test('a config that never mentions these sections runs the auth module, the picture loader and the banner, and the opt-in modules stay opt-in', async () => {
    // The default-true read is per-key, not per-loop: the schema promises the
    // consent gate is ON, while an exit popup or social sharing nobody switched on
    // is a feature that was never configured.
    assert.deepStrictEqual(await boot({}), DEFAULT_ON);
  });

  test('an explicit false drops the consent gate, and nothing else', async () => {
    assert.deepStrictEqual(await boot({ consent: false }), ['auth.js', 'lazy-loading.js']);
  });

  test('`client.consent: false` drops the banner with no error, and the console says consent is disabled', async () => {
    const { loaded, errors, said } = await visit({}, { client: { consent: false } });

    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(loaded, ['auth.js', 'lazy-loading.js']);
    assert.deepStrictEqual(reasons(said, /consent/i), ['is disabled']);
  });

  test('`client.lazyLoading: false` starts no picture loader, and main.js runs to its end with no error', async () => {
    const { loaded, errors } = await visit({}, { client: { lazyLoading: false } });

    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(loaded, ['auth.js', 'consent.js']);
  });

  test('`client.auth: false` leaves the auth module out: main.js runs to its end with no error and the banner loads', async () => {
    const { loaded, errors } = await visit({}, { client: { auth: false } });

    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(loaded, ['lazy-loading.js', 'consent.js']);
  });

  test('a page with a policy of its own still gets the auth module over `client.auth: false`', async () => {
    // The account page as a build of that brand bakes it: its layout asks for a signed-in visitor.
    const pages = await buildWith({ ...miniData, client: { auth: false } }, {}, 'page-own-policy');
    const { auth } = readPageConfig(pages, pages.get('/dashboard/account')).client;

    const { sentTo } = await visit({}, { client: { auth }, routes: { 'GET /signup': { abort: true } } });

    assert.deepStrictEqual(sentTo, ['https://brand.test/signup?returnUrl=https%3A%2F%2Fbrand.test%2F']);
  });

  test('`client.auth.enabled` is no switch: the auth module still runs at false', async () => {
    assert.deepStrictEqual(await boot({}, { client: { auth: { enabled: false } } }), DEFAULT_ON);
  });

  test('the console tells a section the config does not hold from one switched off', async () => {
    const absent = await visit({}, { missing: ['exitPopup'] });
    assert.deepStrictEqual(reasons(absent.said, /exit[- ]?popup/i), ['is not configured']);

    const off = await visit({ exitPopup: false });
    assert.deepStrictEqual(reasons(off.said, /exit[- ]?popup/i), ['is disabled']);
  });

  test('a configured opt-in module still loads', async () => {
    assert.deepStrictEqual(await boot({ exitPopup: true, socialSharing: true }), [...DEFAULT_ON, 'exit-popup.js', 'social-sharing.js']);
  });

  /**
   * The dev palette is page chrome, and a showcase frame is not a page.
   *
   * The gallery stacks one embedded document per demo variant, so a pull-tab per
   * frame is the same noise the cookie banner and the chat widget do not make
   * there. Neither of those could be gated in main.js (the client mounts chatsy
   * before the global module runs), so they ride the frame page's own frontmatter. The palette CAN be, because main.js is
   * what imports it, and `core/_includes/core/body.html` stamps
   * `html[data-iframed]` before first paint.
   */
  test('a page inside a frame loads no dev palette', async () => {
    const loaded = await boot({}, { development: true, iframed: true });

    assert.deepStrictEqual(loaded, [...DEFAULT_ON, 'dev-icon-audit.js'], 'an embedded frame gets no pull-tab, and the rest of the dev lane is untouched');
  });

  test('a normal dev page still gets the palette', async () => {
    assert.deepStrictEqual(await boot({}, { development: true }), [...DEFAULT_ON, 'dev-palette.js', 'dev-icon-audit.js'], 'top-level dev pages are unchanged');
  });

  test('production loads neither, framed or not', async () => {
    // The unframed page is every production case above.
    assert.deepStrictEqual(await boot({}, { iframed: true }), DEFAULT_ON, 'the whole dev lane is development-only, the icon audit included');
  });
});
