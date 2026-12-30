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
      { uid: 'user-1', email: 'user@example.com' },
    ), ['pro', true, false]);
    assert.deepStrictEqual(await bound(), ['basic', false, true]);
  });

  test('Bindings @value > should follow the account in a field nobody typed in, and keep what a person typed in one, before the first value too', async () => {
    const field = '<input data-omega-bind="@value auth.user.personal.name.first">';
    const { call, page } = await clientPage({ html: `${field}${field}${field}`, modules, config: PAGE_CONFIG });
    const shownAfter = (first) => call(({ omega, account }, name) => {
      omega.bindings.update({ auth: { user: new account.User({ personal: { name: { first: name } } }, { uid: 'user-1' }) } });
      return Array.from(document.querySelectorAll('input'), ($field) => $field.value);
    }, first);

    await page.type('input:nth-of-type(1)', 'Early');
    assert.deepStrictEqual(await shownAfter('Ada'), ['Early', 'Ada', 'Ada']);

    await page.$eval('input:nth-of-type(2)', ($field) => $field.select());
    await page.keyboard.type('Grace');
    assert.deepStrictEqual(await shownAfter('Ada'), ['Early', 'Grace', 'Ada']);
    assert.deepStrictEqual(await shownAfter('Eve'), ['Early', 'Grace', 'Eve']);
  });

  test('Bindings @value > should never keep for a second person what the first one typed, and keep it through a sign-out and for the first one again', async () => {
    const { call, page } = await clientPage({ html: '<input data-omega-bind="@value auth.user.email">', modules, config: PAGE_CONFIG });
    const shownFor = (identity) => call(({ omega, account }, who) => {
      omega.bindings.update({ auth: { user: new account.User({}, who) } });
      return document.querySelector('input').value;
    }, identity);
    const [ada, bob] = ['ada', 'bob'].map((uid) => ({ uid, email: `${uid}@brand.test` }));

    await page.type('input', 'other@brand.test');
    assert.strictEqual(await shownFor(null), 'other@brand.test');
    assert.strictEqual(await shownFor(ada), 'other@brand.test', 'a first sign-in is still the one who typed');
    assert.strictEqual(await shownFor(null), 'other@brand.test');
    assert.strictEqual(await shownFor(ada), 'other@brand.test');
    assert.strictEqual(await shownFor(null), 'other@brand.test');
    assert.strictEqual(await shownFor(bob), 'bob@brand.test');
  });

  // Chrome fills a page again after Back alone; Firefox does so after a reload too.
  test('Bindings @value > should write a field the browser filled again after Back, which can hold the last person\'s', async () => {
    const { call, load, page } = await clientPage({
      html: `<textarea data-omega-bind="@value user.bio"></textarea>
        <select data-omega-bind="@value user.theme"><option>light</option><option>dark</option><option>system</option></select>`,
      routes: { 'GET /other': { body: 'Another page' } },
    });
    const shownFor = (user) => call(({ omega }, bound) => {
      const fields = Array.from(document.querySelectorAll('[data-omega-bind]'));
      const found = fields.map(($field) => $field.value);
      omega.bindings.update({ user: bound });
      return { found, shown: fields.map(($field) => $field.value) };
    }, user);
    assert.deepStrictEqual((await shownFor({ bio: 'I am Ada', theme: 'dark' })).shown, ['I am Ada', 'dark']);

    // Chrome keeps no page alive that listens for its own end, so Back reads this one again
    await call(() => { window.addEventListener('unload', () => {}); });
    await page.goto('https://brand.test/other');
    await page.goBack();
    await load();

    assert.deepStrictEqual(await shownFor({ bio: 'I am Grace', theme: 'system' }), { found: ['I am Ada', 'dark'], shown: ['I am Grace', 'system'] });
  });

  test('Bindings @value > should keep what a person typed after a reload, when it turns out that nobody is signed in', async () => {
    const { call, load, page } = await clientPage({ html: '<input data-omega-bind="@value auth.user.email">', modules });
    await page.reload();
    await load(modules);
    await page.type('input', 'visitor@brand.test');

    assert.strictEqual(await call(({ omega, account }) => {
      omega.bindings.update({ auth: { user: new account.User() } });
      return document.querySelector('input').value;
    }), 'visitor@brand.test');
  });

  test('Bindings @value > should keep the first entry of a menu once a person has picked it, and have a reset go back to the bound one', async () => {
    const { call, page } = await clientPage({
      html: '<form><select data-omega-bind="@value settings.theme"><option>light</option><option>dark</option><option>system</option></select></form>',
      config: PAGE_CONFIG,
    });
    const shownFor = (theme) => call(({ omega }, bound) => {
      omega.bindings.update({ settings: { theme: bound } });
      return document.querySelector('select').value;
    }, theme);
    assert.strictEqual(await shownFor('dark'), 'dark');

    await page.select('select', 'light');
    assert.strictEqual(await shownFor('dark'), 'light');
    assert.strictEqual(await shownFor('system'), 'light');

    assert.strictEqual(await call(() => {
      document.querySelector('form').reset();
      return document.querySelector('select').value;
    }), 'system');
  });

  test('Bindings @value > should follow the data in a slider, a color and a menu, which hold a value of their own before anybody touches them', async () => {
    const { call } = await clientPage({
      html: `<input type="range" data-omega-bind="@value settings.volume">
        <input type="color" data-omega-bind="@value settings.tint">
        <select data-omega-bind="@value settings.theme"><option>light</option><option>dark</option><option>system</option></select>`,
      config: PAGE_CONFIG,
    });

    assert.deepStrictEqual(await call(({ omega }) => [
      { volume: 80, tint: '#ff0000', theme: 'dark' },
      { volume: 20, tint: '#00ff00', theme: 'system' },
    ].map((settings) => {
      omega.bindings.update({ settings });
      return Array.from(document.querySelectorAll('[data-omega-bind]'), ($field) => $field.value);
    })), [['80', '#ff0000', 'dark'], ['20', '#00ff00', 'system']]);
  });
});
