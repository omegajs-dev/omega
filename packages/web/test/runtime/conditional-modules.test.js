/**
 * The conditional-module gate in `core/js/main.js`, and which way each switch
 * reads when the config never mentions it.
 *
 * `client.consent.enabled` is a schema DEFAULT-TRUE key: a config that never
 * mentions it still loads the consent gate, or a tracker would load without
 * consent. The other two modules are opt-in: an absent section is off.
 *
 * The harness drives the REAL main.js through esbuild with every module it pulls
 * in replaced by a recorder: what this pins is WHICH modules a config loads.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');

const { CORE_DIR } = require('../lib/web-target.js');
const MAIN = path.join(CORE_DIR, 'js', 'main.js');

/**
 * A recorder module that pushes its own name onto `globalThis.__loaded`. The
 * named exports are the ones main.js destructures: a new one fails the BUILD,
 * loudly, rather than silently loading nothing.
 */
function recorderModule(id) {
  return [
    `const record = () => globalThis.__loaded.push(${JSON.stringify(id)});`,
    `export default record;`,
    `export const setupPasswordToggle = record;`,
    `export const setupAlertDismiss = record;`,
    `export const setupCopy = record;`,
    `export const configureAnalytics = record;`,
    `export const createExitPopup = record;`,
  ].join('\n');
}

// Every module main.js imports, static or dynamic, read off its source, each
// answered by its recorder.
const STUBS = Object.fromEntries([...fs.readFileSync(MAIN, 'utf8').matchAll(/['"]((?:__main_assets__|__theme__)\/[^'"]+)['"]/g)]
  .map(([, specifier]) => [specifier, recorderModule(path.basename(specifier))]));

/**
 * Boot the real main.js against one client config, and hand back the module
 * files it chose to load.
 *
 * @param {object} config - The runtime instance's config blob, as main.js reads it
 * @returns {Promise<string[]>}
 */
async function boot(config, page = {}) {
  globalThis.__loaded = [];
  const omega = {
    config: config,
    isDevelopment: () => page.development === true,
  };
  // Only what main.js reads off the document: the iframe mark `body.html`
  // stamps before first paint.
  globalThis.document = {
    documentElement: {
      getAttribute: (name) => (name === 'data-iframed' ? String(page.iframed === true) : null),
    },
  };

  const bundle = await loadModule(MAIN, {}, { stubs: STUBS });

  await bundle.default({ omega, options: {} });

  return globalThis.__loaded;
}

describe('main-conditional-modules', () => {
  test('a config that never mentions consent still ships the banner', async () => {
    // The default-true read: a client blob assembled outside loadConfig()'s
    // materialization (a test fixture, a hand-built Manager.config) carries no
    // `consent` key at all, and the schema promises the gate is ON.
    const loaded = await boot({});

    assert.ok(loaded.includes('consent.js'), `the consent gate is default-ON, so an unmentioned key loads it: loaded ${JSON.stringify(loaded)}`);
  });

  test('an explicit false is the only thing that drops the consent gate', async () => {
    const loaded = await boot({ consent: { enabled: false } });

    assert.ok(!loaded.includes('consent.js'), `only \`enabled: false\` turns the banner off: loaded ${JSON.stringify(loaded)}`);
  });

  test('the opt-in modules stay opt-in', async () => {
    // The flip is per-key, not per-loop: an absent exit-popup or social-sharing
    // section is a feature that was never configured, and turning them on for
    // every brand would be the same bug pointed the other way.
    const loaded = await boot({});

    assert.ok(!loaded.includes('exit-popup.js'), `an unconfigured exit popup stays off: loaded ${JSON.stringify(loaded)}`);
    assert.ok(!loaded.includes('social-sharing.js'), `unconfigured social sharing stays off: loaded ${JSON.stringify(loaded)}`);
  });

  test('a configured opt-in module still loads', async () => {
    const loaded = await boot({ exitPopup: { enabled: true }, socialSharing: { enabled: true } });

    assert.ok(loaded.includes('exit-popup.js'), `an enabled exit popup loads as before: loaded ${JSON.stringify(loaded)}`);
    assert.ok(loaded.includes('social-sharing.js'), `enabled social sharing loads as before: loaded ${JSON.stringify(loaded)}`);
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

    assert.ok(!loaded.includes('dev-palette.js'), `an embedded frame gets no pull-tab: loaded ${JSON.stringify(loaded)}`);
    assert.ok(loaded.includes('dev-icon-audit.js'), `the rest of the dev lane is untouched: loaded ${JSON.stringify(loaded)}`);
  });

  test('a normal dev page still gets the palette', async () => {
    const loaded = await boot({}, { development: true });

    assert.ok(loaded.includes('dev-palette.js'), `top-level dev pages are unchanged: loaded ${JSON.stringify(loaded)}`);
  });

  test('production loads neither, framed or not', async () => {
    for (const iframed of [false, true]) {
      const loaded = await boot({}, { iframed });
      assert.ok(!loaded.includes('dev-palette.js'), `iframed=${iframed}: the whole dev lane is development-only`);
      assert.ok(!loaded.includes('dev-icon-audit.js'), `iframed=${iframed}: …including the icon audit`);
    }
  });
});
