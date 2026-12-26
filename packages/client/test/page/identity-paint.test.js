/**
 * The early script of a web page (`modules/identity-paint.js`), which the build prints into
 * the head: it fills the parts that show the signed-in person from the copy the browser saved,
 * while Chrome is still reading the page. A case writes its page piece by piece, as a slow
 * connection brings one, and reads what the next frame draws. No main script is on the page
 * unless the case loads it.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, clientPage, PAGE_CONFIG } = require('../lib/door.js');
const { paintIdentity } = require('../../src/modules/identity-paint.js');

// The account the main script binds is a `User`, which the case builds in the page.
const modules = { account: require.resolve('@omega.js/account') };

const PICTURE = 'https://img.brand.test/ada.png';
const ADA = { uid: 'u1', email: 'ada@brand.test', profile: { displayName: 'Ada Lovelace', photoURL: PICTURE } };
const routes = { [`GET ${PICTURE}`]: { body: '' } };

const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

// What the copy holds beside the person, for a page whose read fails: nothing the early script may draw.
const USES = { subscription: { product: { id: 'pro' }, status: 'active' }, roles: { admin: true }, usage: { credits: { monthly: 7 } } };

/** What the client's storage holds for a person, as text. */
const saved = (person = {}) => JSON.stringify({ auth: { user: { authenticated: true, ...ADA, ...USES, ...person } } });

// Runs ahead of the early script: keeps each line the page's console is given.
function keepLines() {
  window.__lines = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    console[method] = (...args) => { window.__lines.push(args.map(String).join(' ')); };
  }
}

const HEAD = `<!doctype html><html><head><script>(${keepLines})();</script><script>(${paintIdentity})(window);</script></head><body>`;

// Runs in the page: whether each bound element shows, and what it holds, in document order.
function look() {
  return Array.from(document.querySelectorAll('[data-omega-bind]'), ($element) => [
    !$element.hidden,
    $element.matches('img') ? $element.getAttribute('src') : $element.value ?? $element.textContent,
  ]);
}
const LOOK = `(${look})`;

/**
 * A page still being read, in a browser whose storage holds <stored> under the client's key.
 * @param {string|null} [stored] - Its text, null for none.
 * @returns {Promise<object>} What `casePage` answers, with `arrive(html)`, the page's next piece, and `end()`,
 *   each answering what `look` sees in the first frame after it.
 */
async function slowPage(stored = saved()) {
  const opened = await casePage({ routes });
  const { call } = opened;
  const step = (html) => call(async (loaded, piece, read) => {
    if (piece === null) document.close();
    else document.write(piece);
    await new Promise((resolve) => { requestAnimationFrame(resolve); });
    return (0, eval)(read)();
  }, html, LOOK);

  await call((loaded, text) => {
    if (text !== null) localStorage.setItem('_manager', text);
    document.open();
  }, stored);
  await step(HEAD);

  return { ...opened, arrive: step, end: () => step(null) };
}

/** Bind ADA the way the main script does when its state lands, and answer what `look` sees. */
const bindAda = (call) => call(({ omega, account }, { uid, email, profile }, read) => {
  omega.bindings.update({ auth: { user: new account.User({}, { uid, email, ...profile }) } });
  return (0, eval)(read)();
}, ADA, LOOK);

// Each form a page may write, beside what a signed-in person finds there.
const FORMS = [
  ['<p data-omega-bind="@show auth.user.authenticated" hidden>in</p>', [true, 'in']],
  ['<p data-omega-bind="@hide !auth.user.authenticated" hidden>in</p>', [true, 'in']],
  ['<p data-omega-bind="@hide auth.user.authenticated">out</p>', [false, 'out']],
  ['<p data-omega-bind="@show !auth.user.authenticated">out</p>', [false, 'out']],
  ['<p data-omega-bind="@text auth.user.email">email@example.com</p>', [true, 'ada@brand.test']],
  ['<p data-omega-bind="auth.user.email">email@example.com</p>', [true, 'ada@brand.test']],
  ['<p data-omega-bind="@text auth.user.profile.displayName">User</p>', [true, 'Ada Lovelace']],
  ['<p data-omega-bind="auth.user.profile.displayName">User</p>', [true, 'Ada Lovelace']],
  ['<input data-omega-bind="@value auth.user.email">', [true, 'ada@brand.test']],
  [`<img src="${PLACEHOLDER}" data-omega-bind="@attr src auth.user.profile.photoURL">`, [true, PICTURE]],
];

// What a page binds that is not the early script's to fill.
const OTHERS = [
  '<p class="omega-binding-skeleton" data-omega-bind="@text auth.user.plan">Basic</p>',
  '<p class="omega-binding-skeleton" data-omega-bind="@text auth.user.uid">nobody</p>',
  '<p class="omega-binding-skeleton" data-omega-bind="@show auth.user.roles.admin" hidden="">Admin</p>',
  '<p class="omega-binding-skeleton" data-omega-bind="@show auth.stale" hidden="">old</p>',
  '<p class="omega-binding-skeleton" data-omega-bind="@text billing.plan.name">Loading</p>',
  '<p data-omega-bind="@show auth.user.active" hidden="">Thanks</p>',
].join('');

const EMAIL = '<b data-omega-bind="@text auth.user.email">email@example.com</b>';

// The parts of a menu, as a build writes them.
const MENU = `<i data-omega-bind="@show auth.user.authenticated" hidden="">menu</i><i data-omega-bind="@hide auth.user.authenticated">Sign up</i>${EMAIL}`;

/** The page's body and what its console was given. */
const pageOf = (page) => page.evaluate(() => ({ body: document.body.innerHTML, lines: window.__lines }));

describe('identity-paint', () => {
  // ─── As the page arrives ───
  test('each part holds the saved person in the first frame it is on, while the page is still being read', async () => {
    const { arrive } = await slowPage();

    const picture = await arrive(`<nav><img src="${PLACEHOLDER}" data-omega-bind="@attr src auth.user.profile.photoURL"><i data-omega-bind="@show auth.user.authenticated" hidden>menu</i>`);
    const words = await arrive(`<b data-omega-bind="@text auth.user.profile.displayName">User</b>${EMAIL}`);
    const signUp = await arrive('<i data-omega-bind="@hide auth.user.authenticated">Sign up</i></nav><main>');

    assert.deepStrictEqual(picture, [[true, PICTURE], [true, 'menu']]);
    assert.deepStrictEqual(words, [...picture, [true, 'Ada Lovelace'], [true, 'ada@brand.test']]);
    assert.deepStrictEqual(signUp, [...words, [false, 'Sign up']]);
  });

  test('a placeholder that arrives in two pieces is never on screen, whole or in part', async () => {
    const { arrive, end } = await slowPage();
    const frames = [
      await arrive('<b data-omega-bind="@text auth.user.email">email@'),
      await arrive('example.com</b>'),
      await end(),
    ];

    assert.deepStrictEqual(frames, Array(3).fill([[true, 'ada@brand.test']]));
  });

  test('a field somebody types in while the page is being read keeps their text', async () => {
    const { arrive, end, page } = await slowPage();
    const fieldText = () => page.$eval('input', ($field) => $field.value);
    await arrive('<form><input data-omega-bind="@value auth.user.email">');
    await page.type('input', 'typed');
    const typed = await fieldText();
    assert.ok(typed.includes('typed'), `the premise: the field took "${typed}"`);

    await arrive(`</form>${EMAIL}`);
    await end();

    assert.strictEqual(await fieldText(), typed);
  });

  test('a part added once the page has been read is left to the main script', async () => {
    const { arrive, end, call } = await slowPage();
    await arrive(EMAIL);
    await end();

    const seen = await call(async (loaded, read) => {
      document.body.insertAdjacentHTML('beforeend', '<b data-omega-bind="@text auth.user.email">later</b>');
      await new Promise((resolve) => { requestAnimationFrame(resolve); });
      return (0, eval)(read)();
    }, LOOK);

    assert.deepStrictEqual(seen, [[true, 'ada@brand.test'], [true, 'later']]);
  });

  test('held back until the page has been read, it writes nothing over the main script', async () => {
    const { call } = await clientPage({ html: EMAIL, modules, routes, config: PAGE_CONFIG });
    await call((loaded, text, early) => {
      localStorage.setItem('_manager', text);
      (0, eval)(early)(window);
    }, saved({ email: 'old@brand.test' }), `(${paintIdentity})`);
    await bindAda(call);

    // Asked in a call of its own: a watcher would have answered the main script's write by now
    assert.deepStrictEqual(await call((loaded, read) => (0, eval)(read)(), LOOK), [[true, 'ada@brand.test']]);
  });

  // ─── What it fills ───
  test('each of the ten forms ends up as the main script leaves it, a field by its default', async () => {
    const html = FORMS.map(([markup]) => markup).join('');
    const expected = FORMS.map(([, seen]) => seen);

    const { arrive, end, page } = await slowPage();
    await arrive(html);
    assert.deepStrictEqual(await end(), expected, 'the early script');
    assert.strictEqual(await page.$eval('input', ($field) => $field.defaultValue), 'ada@brand.test');

    const { call } = await clientPage({ html, modules, routes, config: PAGE_CONFIG });
    assert.deepStrictEqual(await bindAda(call), expected, 'the main script');
  });

  test('of several bindings on one element, the ones it knows are done and the rest is left', async () => {
    const { arrive, end, page } = await slowPage();
    await arrive(`<img src="${PLACEHOLDER}" alt="Somebody" hidden data-omega-bind="@show auth.user.authenticated, @attr src auth.user.profile.photoURL, @attr alt auth.user.profile.displayName">`);
    await end();

    assert.deepStrictEqual(
      await page.$eval('img', ($img) => ({ shows: !$img.hidden, src: $img.getAttribute('src'), alt: $img.alt })),
      { shows: true, src: PICTURE, alt: 'Somebody' },
    );
  });

  test('of two texts on one element the last one holds, as the main script leaves it, and the page finishes loading', async () => {
    const html = '<p data-omega-bind="@text auth.user.profile.displayName, @text auth.user.email">User</p>';
    const expected = [[true, 'ada@brand.test']];

    const { arrive, end, page } = await slowPage();
    await arrive(html);
    assert.deepStrictEqual(await end(), expected, 'the early script');
    assert.strictEqual(await page.evaluate(() => document.readyState), 'complete');

    const { call } = await clientPage({ html, modules, routes, config: PAGE_CONFIG });
    assert.deepStrictEqual(await bindAda(call), expected, 'the main script');
  });

  test('a binding on the plan, on a role, on the uid, on `auth.stale` or on another root is untouched, its skeleton included', async () => {
    const { arrive, end, page } = await slowPage();
    await arrive(`${OTHERS}${EMAIL}`);
    const seen = await end();

    assert.deepStrictEqual(seen.at(-1), [true, 'ada@brand.test'], 'the premise: the script ran');
    assert.strictEqual(await page.$$eval('p', ($parts) => $parts.map(($part) => $part.outerHTML).join('')), OTHERS);
  });

  test('a skeleton goes with the value that fills it, and the main script brings none back', async () => {
    const { arrive, end, load, call, page } = await slowPage();
    const classes = () => page.$eval('b', ($part) => [...$part.classList]);
    await arrive('<b class="omega-binding-skeleton" data-omega-bind="@text auth.user.email">&nbsp;</b>');
    await end();
    assert.deepStrictEqual(await classes(), []);

    await load(modules);
    await bindAda(call);
    assert.deepStrictEqual(await classes(), ['omega-bound']);
  });

  test('a part that is only shown keeps its skeleton while its value waits for the main script', async () => {
    const { arrive, end, page } = await slowPage();
    await arrive('<p class="omega-binding-skeleton" data-omega-bind="@show auth.user.authenticated, @text auth.user.plan" hidden>Basic</p>');

    assert.deepStrictEqual(await end(), [[true, 'Basic']]);
    assert.deepStrictEqual(await page.$eval('p', ($part) => [...$part.classList]), ['omega-binding-skeleton']);
  });

  // The visitor may have started to type before the main script landed, or not
  for (const [when, started] of [['after', ''], ['before and after', 'typed']]) {
    test(`a visitor who types ${when} the main script lands signed out gets an empty field back from a reset`, async () => {
      const { arrive, end, load, call, page } = await slowPage();
      await arrive('<form><input data-omega-bind="@value auth.user.email"></form>');
      assert.deepStrictEqual(await end(), [[true, 'ada@brand.test']], 'the premise: the last person is in the field');
      // Over the last person's address, not behind it
      await page.$eval('input', ($field) => $field.select());
      await page.keyboard.type(started);

      await load(modules);
      await call(({ omega, account }) => { omega.bindings.update({ auth: { user: new account.User() } }); });
      await page.type('input', 'visitor@else.test');

      assert.deepStrictEqual(await page.$eval('input', ($field) => {
        const typed = $field.value;
        $field.form.reset();
        return { typed, reset: $field.value };
      }), { typed: `${started}visitor@else.test`, reset: '' });
    });
  }

  // ─── What it refuses ───
  test('a name that is HTML shows as text', async () => {
    const displayName = '<b>Ada</b><img src=x onerror="alert(1)">';
    const { arrive, end, page } = await slowPage(saved({ profile: { ...ADA.profile, displayName } }));
    await arrive('<p data-omega-bind="@text auth.user.profile.displayName">User</p>');

    assert.deepStrictEqual(await end(), [[true, displayName]]);
    assert.strictEqual(await page.$eval('p', ($name) => $name.childElementCount), 0);
  });

  test('a picture whose address is no web address leaves the placeholder', async () => {
    for (const photoURL of ['javascript:alert(1)', 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>']) {
      const { arrive, end } = await slowPage(saved({ profile: { ...ADA.profile, photoURL } }));
      await arrive(`<img src="${PLACEHOLDER}" data-omega-bind="@attr src auth.user.profile.photoURL">${EMAIL}`);

      assert.deepStrictEqual(await end(), [[true, PLACEHOLDER], [true, 'ada@brand.test']], photoURL);
    }
  });

  test('a person with no email has an empty part there, and the page goes on', async () => {
    const { arrive, end } = await slowPage(saved({ email: null }));
    await arrive(`${EMAIL}<b data-omega-bind="@text auth.user.profile.displayName">User</b>`);

    assert.deepStrictEqual(await end(), [[true, ''], [true, 'Ada Lovelace']]);
  });

  test('a saved email that is a number is written as text, and the page goes on', async () => {
    const { arrive, end } = await slowPage(saved({ email: 123 }));
    await arrive(EMAIL);

    assert.deepStrictEqual(await end(), [[true, '123']]);
  });

  // ─── Nobody it can name ───
  for (const [what, stored] of Object.entries({
    'nobody signed in': JSON.stringify({ auth: null }),
    'no saved copy': null,
    'a copy that is not JSON': '{"auth":',
    'the copy of an older omega': JSON.stringify({ auth: { user: { auth: { uid: 'u1', email: 'ada@brand.test' } }, denied: false } }),
  })) {
    test(`with ${what}, the page stays as it was built and nothing is logged`, async () => {
      const { arrive, end, page } = await slowPage(stored);
      await arrive(MENU);
      await end();

      assert.deepStrictEqual(await pageOf(page), { body: MENU, lines: [] });
    });
  }

  test('in a browser that refuses storage, the page stays as it was built and nothing is logged', async () => {
    // Chrome refuses it to a page its server put in a sandbox
    const headers = { 'content-security-policy': 'sandbox allow-scripts' };
    const { page } = await casePage({ routes: { 'GET /': { body: `${HEAD}${MENU}</body></html>`, headers } } });
    const refused = await page.evaluate(() => {
      try {
        return window.localStorage === null;
      } catch {
        return true;
      }
    });

    assert.strictEqual(refused, true, 'the premise: this page has no storage');
    assert.deepStrictEqual(await pageOf(page), { body: MENU, lines: [] });
  });
});
