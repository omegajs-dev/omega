const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// The account a page binds is a `User`, which the suite builds in the page.
const modules = { account: require.resolve('@omega.js/account') };

describe('bindings', () => {
  test('Bindings Module > should expose expected methods', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const names = ['update', 'getContext', 'clear'];
    assert.deepStrictEqual(await call(({ omega }, asked) => asked.filter((name) => typeof omega.bindings[name] === 'function'), names), names);
  });

  test('Bindings Module > should retrieve what was updated, merge a second update, and clear', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const { context, cleared } = await call(({ omega: { bindings } }) => {
      bindings.update({ foo: 'bar', nested: { a: 1 } });
      bindings.update({ y: 2 });
      const { foo, nested, y } = bindings.getContext();
      bindings.clear();
      return { context: { foo, nested, y }, cleared: bindings.getContext() };
    });
    assert.deepStrictEqual(context, { foo: 'bar', nested: { a: 1 }, y: 2 });
    assert.deepStrictEqual(cleared, {});
  });

  test('Bindings condition operators > should evaluate >= and <= (longest-first alternation: > must not shadow >=)', async () => {
    const html = ['>= 5', '<= 5', '> 4', '< 4'].map((condition) => `<p hidden data-omega-bind="@show usage.count ${condition}"></p>`).join('');
    const { call } = await clientPage({ html, config: PAGE_CONFIG });
    const shown = (count) => call(({ omega }, value) => {
      omega.bindings.update({ usage: { count: value } });
      return Array.from(document.querySelectorAll('p'), ($row) => !$row.hidden);
    }, count);

    assert.deepStrictEqual(await shown(5), [true, true, true, false]);
    assert.deepStrictEqual(await shown(4), [false, true, false, false]);
    assert.deepStrictEqual(await shown(6), [true, false, true, false]);
  });

  test('Bindings root-key filter > should follow a bare key through a comparison or a negation, and skip an update of another key', async () => {
    const conditions = ['count >= 5', 'count === 5', 'count>=5', '!count', '! count', 'count'];
    const html = conditions.map((condition) => `<p hidden data-omega-bind="@show ${condition}"></p>`).join('');
    const { call } = await clientPage({ html, config: PAGE_CONFIG });
    const shown = (data) => call(({ omega }, given) => {
      omega.bindings.update(given);
      return Array.from(document.querySelectorAll('p'), ($row) => !$row.hidden);
    }, data);

    assert.deepStrictEqual(await shown({ count: 5 }), [true, true, true, false, false, true]);
    assert.deepStrictEqual(await shown({ count: 0 }), [false, false, false, true, true, false]);

    await call(() => document.querySelectorAll('p').forEach(($row) => { $row.hidden = true; }));
    assert.deepStrictEqual(await shown({ other: 1 }), Array(6).fill(false), 'no binding on `count` ran');
  });

  // the account binds under ONE root, `auth.user`, the live User, so the
  // derived facts (plan, active) resolve through its getters on every render.
  test('Bindings on the auth.user root > should render a getter and evaluate a condition through a real User', async () => {
    const { call } = await clientPage({
      html: '<p data-omega-bind="auth.user.plan"></p><p data-omega-bind="@show auth.user.active === true"></p><p data-omega-bind="@hide auth.user.active === true"></p>',
      modules,
      config: PAGE_CONFIG,
    });
    const bound = (...given) => call(({ omega, account }, args) => {
      omega.bindings.update({ auth: { user: new account.User(...args) } });
      return Array.from(document.querySelectorAll('p'), ({ textContent, hidden }) => textContent || !hidden);
    }, given);

    assert.deepStrictEqual(await bound(
      { subscription: { product: { id: 'pro' }, status: 'active' } },
      { uid: 'user-1', email: 'user@test.com' },
    ), ['pro', true, false]);
    assert.deepStrictEqual(await bound(), ['basic', false, true]);
  });
});
