/**
 * The boot runtime's LAYOUT door, `bootLayout(namespace)` in runtime/boot.js.
 *
 * A layout bundle hands over the module's whole namespace, because a layout's
 * default export is optional: chrome that must act before the client is ready
 * runs at import time and exports nothing. So the door has two promises: a
 * default runs through the page handshake, and a namespace without one is a
 * quiet no-op, never an error on every page that wears the layout.
 *
 * The REAL boot runtime through esbuild, with the web instance and the icon
 * resolver stubbed at their imports, since neither exists off a page.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule, captureConsole } = require('@omega.js/web/test');
const path = require('node:path');

const { WEB } = require('../lib/web-target.js');
const BOOT = path.join(WEB, 'runtime', 'boot.js');

const STUBS = {
  './omega.js': 'export default globalThis.__webRuntime;',
  './icons.js': 'export function createIconResolver() { return () => null; }',
};

/**
 * A fresh boot runtime on a page at /pricing, with a web instance that records
 * its own initialize, and every console.error the boot wrote during the case.
 *
 * @param {object} t - the case, whose end puts console.error back
 * @returns {Promise<object>} { boot, omega, order, errors }
 */
async function freshBoot(t) {
  const order = [];
  const errors = captureConsole(t, ['error']);
  const omega = {
    initialize: async () => { order.push('initialize'); },
    icons: { start: () => {} },
    isDevelopment: () => false,
  };

  globalThis.__webRuntime = omega;
  globalThis.document = { documentElement: { dataset: { pagePath: '/pricing' } } };
  globalThis.window = { OMEGA_BUILD_JSON: { config: {} } };

  return { boot: await loadModule(BOOT, {}, { stubs: STUBS }), omega, order, errors };
}

describe('runtime-boot', () => {
  test('bootLayout: a namespace with a default runs it through the page handshake', async (t) => {
    const { boot, omega, order, errors } = await freshBoot(t);
    const received = [];

    await boot.bootLayout({
      default: (context) => {
        order.push('layout');
        received.push(context);
      },
    });

    assert.deepStrictEqual(order, ['initialize', 'layout'], 'the layout runs once, after the runtime is initialized');
    assert.strictEqual(received[0].omega, omega, 'with the one web instance');
    assert.strictEqual(received[0].options.paths.pagePath, '/pricing', 'and the page context bootPage hands every module');
    assert.deepStrictEqual(errors, [], 'nothing went wrong on the way');
  });

  test('bootLayout: a namespace without a default is a no-op', async (t) => {
    const { boot, errors } = await freshBoot(t);
    const called = [];

    const answer = await boot.bootLayout({ hop: () => called.push('hop') });

    assert.strictEqual(answer, undefined, 'it resolves with nothing');
    assert.deepStrictEqual(called, [], 'a named export is never mistaken for the entry');
    assert.deepStrictEqual(errors, [], 'and no page logs a module error for a layout that exports none');
  });
});
