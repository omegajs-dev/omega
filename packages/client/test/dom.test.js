const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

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
      expect(typeof dom.loadScript === 'function').toBeTruthy();
      expect(typeof dom.ready === 'function').toBeTruthy();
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
        expect.fail('Should have thrown');
      } catch (e) {
        expect(e.message.includes('source is required')).toBeTruthy();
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

      expect(calls).toStrictEqual(['innerHTML=""', 'append']);
      expect(el.children).toStrictEqual(['a', 'b']);
    });
  }
});
