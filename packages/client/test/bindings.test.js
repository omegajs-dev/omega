const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('./setup.js');
const { User } = require('@omega.js/account');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

describe('bindings', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Bindings Module > should expose expected methods', async () => {
      await beforeHook();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      assert.strictEqual(typeof bindings.update, 'function');
      assert.strictEqual(typeof bindings.getContext, 'function');
      assert.strictEqual(typeof bindings.clear, 'function');
    });

    test('Bindings Module > should update and retrieve context', async () => {
      await beforeHook();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      bindings.update({ foo: 'bar', nested: { a: 1 } });
      const context = bindings.getContext();
      assert.strictEqual(context.foo, 'bar');
      assert.strictEqual(context.nested.a, 1);
    });

    test('Bindings Module > should merge context on multiple updates', async () => {
      await beforeHook();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      bindings.update({ x: 1 });
      bindings.update({ y: 2 });
      const context = bindings.getContext();
      assert.strictEqual(context.x, 1);
      assert.strictEqual(context.y, 2);
    });

    test('Bindings Module > should clear context', async () => {
      await beforeHook();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      bindings.update({ data: 'value' });
      bindings.clear();
      assert.deepStrictEqual(bindings.getContext(), {});
    });
  }

  {
    let beforeHook2Run;
    const beforeHook2 = () => (beforeHook2Run ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Bindings condition operators (wave-4 F2) > should evaluate >= and <= (longest-first alternation — > must not shadow >=)', async () => {
      await beforeHook2();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      assert.strictEqual(bindings._evaluateCondition('count >= 5', { count: 5 }), true);
      assert.strictEqual(bindings._evaluateCondition('count >= 5', { count: 4 }), false);
      assert.strictEqual(bindings._evaluateCondition('count <= 5', { count: 5 }), true);
      assert.strictEqual(bindings._evaluateCondition('count <= 5', { count: 6 }), false);
      // Plain > and < keep working
      assert.strictEqual(bindings._evaluateCondition('count > 4', { count: 5 }), true);
      assert.strictEqual(bindings._evaluateCondition('count < 4', { count: 5 }), false);
    });
  }

  // #945: the account binds under ONE root, `auth.user`, the live User, so the
  // derived facts (plan, active) resolve through its getters on every render.
  {
    let beforeHook3Run;
    const beforeHook3 = () => (beforeHook3Run ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    /** A bound element: the attribute, text, hidden state and class list bindings touch. */
    function boundElement(bind) {
      const attributes = { 'data-omega-bind': bind };
      return {
        textContent: '',
        getAttribute: (name) => attributes[name] ?? null,
        setAttribute: (name, value) => { attributes[name] = String(value); },
        removeAttribute: (name) => { delete attributes[name]; },
        hasAttribute: (name) => name in attributes,
        classList: { add: () => {}, remove: () => {} },
      };
    }

    test('Bindings on the auth.user root (#945) > should render a getter and evaluate a condition through a real User', async () => {
      await beforeHook3();
      await beforeEachHook();
      const bindings = getOmega().bindings;
      const $plan = boundElement('auth.user.plan');
      const $paid = boundElement('@show auth.user.active === true');
      const $free = boundElement('@hide auth.user.active === true');
      const original = document.querySelectorAll;

      document.querySelectorAll = (selector) => (selector === '[data-omega-bind]' ? [$plan, $paid, $free] : []);

      try {
        const user = new User(
          { subscription: { product: { id: 'pro' }, status: 'active' } },
          { uid: 'user-1', email: 'user@test.com' },
        );

        bindings.update({ auth: { user } });

        assert.strictEqual($plan.textContent, 'pro');
        assert.strictEqual($paid.hasAttribute('hidden'), false);
        assert.strictEqual($free.hasAttribute('hidden'), true);

        bindings.update({ auth: { user: new User() } });

        assert.strictEqual($plan.textContent, 'basic');
        assert.strictEqual($paid.hasAttribute('hidden'), true);
        assert.strictEqual($free.hasAttribute('hidden'), false);
      } finally {
        document.querySelectorAll = original;
        bindings.clear();
      }
    });
  }
});
