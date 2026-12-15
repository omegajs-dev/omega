/**
 * The conditional-module gate in `core/js/main.js`, and which way each switch
 * reads when the config never mentions it.
 *
 * `client.consent.enabled` is a schema DEFAULT-TRUE key: a config that never
 * mentions it still loads the consent gate, or a tracker would load without
 * consent. The other two modules are opt-in here: an unmentioned switch is off.
 *
 * Each case runs the real main.js with every module it loads, and reads off the
 * page what each conditional one leaves there.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MAIN = path.join(CORE_DIR, 'js', 'main.js');

// A build points `__theme__/` at the site's own theme chain; every chain ends in the base theme.
const STUBS = { '__theme__/_theme.js': "export { default } from '__main_assets__/themes/base/_theme.js';" };

// A development page talks to the local stack it was told of, here the case's routes.
const DEVELOPMENT = { environment: 'development', dev: { ports: { hosting: 5002 } } };

// What the social buttons and the icon audit act on.
const BODY = '<div data-social-share></div><i data-omega-icon-missing="solid/no-such-icon"></i>';

/**
 * Run the real main.js on a page, and answer the conditional modules it loaded.
 *
 * @param {object} switches - each conditional section of `omega.config` to its `enabled`, one left out never mentioned
 * @param {object} [page]
 * @param {boolean} [page.development] - a development build's page
 * @param {boolean} [page.iframed] - carrying the mark `body.html` stamps inside a frame before first paint
 * @returns {Promise<string[]>}
 */
async function boot(switches, { development = false, iframed = false } = {}) {
  const { call, page } = await brandPage({
    html: `<html${iframed ? ' data-iframed="true"' : ''}><body>${BODY}</body></html>`,
    // Opt-in territory, where a visitor who has not answered is shown the banner.
    timeZone: 'Europe/Berlin',
    routes: { '/omega/test/roster': { json: { personas: [] } } },
    modules: { main: MAIN },
    stubs: STUBS,
    config: { ...PAGE_CONFIG, ...(development ? DEVELOPMENT : { environment: 'production' }) },
  });
  let audited = false;
  page.on('console', (message) => { if (message.text().includes('Missing icon "solid/no-such-icon"')) audited = true; });

  const onPage = await call(async ({ main, omega }, enabled) => {
    // The client fills in every switch a config never mentions, so each is taken out
    // again; the section keeps the settings its module draws from.
    ['consent', 'exitPopup', 'socialSharing'].forEach((name) => {
      omega.config[name] = { config: omega.config[name].config, ...(name in enabled ? { enabled: enabled[name] } : {}) };
    });

    await main.default({ omega, options: { paths: { pagePath: '/' } } });
    // A module waits on the DOM before it draws, which a parsed page settles at once.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    return {
      'consent.js': document.querySelector('.omega-consent') !== null,
      'exit-popup.js': omega.exitPopup !== null,
      'social-sharing.js': document.querySelector('[data-social-share-initialized]') !== null,
      'dev-palette.js': document.querySelector('.omega-devbar-tab') !== null,
    };
  }, switches);

  return Object.entries({ ...onPage, 'dev-icon-audit.js': audited }).filter(([, loaded]) => loaded).map(([name]) => name);
}

describe('main-conditional-modules', () => {
  test('a config that never mentions consent still ships the banner, and the opt-in modules stay opt-in', async () => {
    // The default-true read is per-key, not per-loop: the schema promises the
    // consent gate is ON, while an exit popup or social sharing nobody switched on
    // is a feature that was never configured.
    assert.deepStrictEqual(await boot({}), ['consent.js']);
  });

  test('an explicit false is the only thing that drops the consent gate', async () => {
    assert.deepStrictEqual(await boot({ consent: false }), []);
  });

  test('a configured opt-in module still loads', async () => {
    assert.deepStrictEqual(await boot({ exitPopup: true, socialSharing: true }), ['consent.js', 'exit-popup.js', 'social-sharing.js']);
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

    assert.deepStrictEqual(loaded, ['consent.js', 'dev-icon-audit.js'], 'an embedded frame gets no pull-tab, and the rest of the dev lane is untouched');
  });

  test('a normal dev page still gets the palette', async () => {
    assert.deepStrictEqual(await boot({}, { development: true }), ['consent.js', 'dev-palette.js', 'dev-icon-audit.js'], 'top-level dev pages are unchanged');
  });

  test('production loads neither, framed or not', async () => {
    // The unframed page is every production case above.
    assert.deepStrictEqual(await boot({}, { iframed: true }), ['consent.js'], 'the whole dev lane is development-only, the icon audit included');
  });
});
