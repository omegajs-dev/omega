const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('../lib/setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('../lib/helpers.js');

const beforeEachHook = clearStorage;

describe('dom', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('DOM Module > should expose loadScript and ready', async () => {
      await beforeHook();
      await beforeEachHook();
      const dom = getOmega().dom;
      assert.strictEqual(typeof dom.loadScript, 'function');
      assert.strictEqual(typeof dom.ready, 'function');
    });

    test('DOM Module > ready should resolve immediately when DOM is complete', async () => {
      await beforeHook();
      await beforeEachHook();
      await getOmega().dom.ready();
    });

    test('DOM Module > loadScript should reject when no src provided', async () => {
      await beforeHook();
      await beforeEachHook();
      try {
        await getOmega().dom.loadScript({});
        assert.fail('Should have thrown');
      } catch (e) {
        assert.ok(e.message.includes('source is required'));
      }
    });

    test('DOM Module > replaceChildren clears and appends where the browser has no native replaceChildren', async () => {
      await beforeHook();
      await beforeEachHook();
      const calls = [];
      const el = {
        children: ['stale'],
        set innerHTML(value) {
          calls.push(`innerHTML=${JSON.stringify(value)}`);
          this.children = [];
        },
        append(...nodes) {
          calls.push('append');
          this.children.push(...nodes);
        },
      };

      getOmega().dom.replaceChildren(el, 'a', 'b');

      assert.deepStrictEqual(calls, ['innerHTML=""', 'append']);
      assert.deepStrictEqual(el.children, ['a', 'b']);
    });
  }
});
