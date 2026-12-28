/**
 * The account's ONE bindings root is `auth.user`, a live `User` from
 * @omega.js/account. A User is always truthy, so "signed in" is
 * `auth.user.authenticated`, and the sign-in identity is `auth.user.profile`.
 *
 * These pins run the REAL built markup in a page: under the client's own bindings
 * over a real User, under the early script of the head alone, which shows the person
 * the browser saved, and across the moment the main script lands.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { paintIdentity } = require('@omega.js/client/modules/identity-paint.js');
const { User, savedAccount } = require('../../dist/vendor/account/index.js');
const { callPage } = require('../../dist/vendor/devkit/test/page-call.js');

const { signedIn, ORIGIN } = require('../lib/auth-site.js');
const { buildWith, buildSite, miniData } = require('../lib/build.js');
const { googleAuth, AUTH } = require('../lib/google-auth.js');

const SELECTOR_FIXTURE = path.join(__dirname, '..', 'fixtures', 'selector-site');
const ACCOUNT = path.join(__dirname, '..', 'lib', 'page', 'account.js');

const wait = { timeout: SPAWN_TIMEOUT };

const ADA = {
  uid: 'u1',
  email: 'ada@brand.test',
  displayName: 'Ada Lovelace',
  photoURL: 'https://img.brand.test/ada.png',
};
const PICTURE = { [`GET ${ADA.photoURL}`]: { body: '' } };

// What the browser keeps of ADA from one page to the next, her whole account.
const SAVED = {
  auth: savedAccount(new User({ subscription: { product: { id: 'premium' }, status: 'active' }, personal: { name: { first: 'Augusta', last: 'King' } } }, ADA)),
};

const SIGNED_IN_ONLY = '[data-omega-bind="@show auth.user.authenticated"]';
const SIGNED_OUT_ONLY = '[data-omega-bind="@hide auth.user.authenticated"]';
const NAME = '[data-omega-bind="@text auth.user.profile.displayName"]';
const EMAIL = '[data-omega-bind="@text auth.user.email"]';
const AVATAR = '[data-omega-bind="@attr src auth.user.profile.photoURL"]';

// The stock nav's own corner: the "Sign up" button beside the account menu.
const NAV_CORNER = `:has(> ${SIGNED_IN_ONLY}):has(> ${SIGNED_OUT_ONLY})`;

let pagesBuilding = null;

// The mini site, built once for every page this suite reads
function miniPages() {
  pagesBuilding ||= buildWith(miniData, {}, 'user-bindings-test');

  return pagesBuilding;
}

/** The part of a built page at `selector`, with every file it would load left out. */
function markup(html, selector) {
  const $ = cheerio.load(html);
  const $part = $(selector).first();
  assert.strictEqual($part.length, 1, `the page holds ${selector}`);
  $part.find('script[src], link, iframe, video, source').remove();
  $part.find('img').removeAttr('src').removeAttr('srcset');

  return $.html($part);
}

/**
 * Put a page's markup on screen and bind `auth.user` to each identity in turn,
 * null for nobody; answers what each `read` selector's first element shows after each.
 */
async function bind(html, identities, read) {
  const { load, call } = await casePage({ html, routes: PICTURE });
  await load({ account: ACCOUNT });

  return call(({ omega, account }, users, selectors) => users.map((identity) => {
    omega.bindings.update({ auth: { user: account.userOf({}, identity) } });
    return selectors.map((selector) => {
      const $element = document.querySelector(selector);
      return { hidden: $element.hidden, text: $element.textContent, src: $element.getAttribute('src') };
    });
  }), identities, read);
}

// Runs in the page: what it shows of its person, each part's values over the whole page.
function partsOf() {
  const values = (binding, read) => [...new Set(Array.from(document.querySelectorAll(`[data-omega-bind="${binding}"]`), read))];
  const shown = ($element) => !$element.hidden;

  return {
    signedIn: values('@show auth.user.authenticated', shown),
    signUp: values('@hide auth.user.authenticated', shown),
    picture: values('@attr src auth.user.profile.photoURL', ($img) => $img.getAttribute('src')),
    name: values('@text auth.user.profile.displayName', ($name) => $name.textContent),
    email: values('@text auth.user.email', ($email) => $email.textContent),
  };
}

/**
 * What a built page shows in a browser whose client storage holds <stored>, with no module
 * script of its own: only the config it reads and its inline scripts are left on it.
 */
async function firstLook(pages, address, stored) {
  const $ = cheerio.load(pages.get(address));
  $('script[src]').not('[src^="/build.js"]').remove();
  $('link, iframe, video, source').remove();
  $('img').not('[src^="data:"]').removeAttr('src').removeAttr('srcset');

  const { call, page } = await casePage({
    url: `${ORIGIN}/start`,
    routes: { [`GET ${address}`]: { body: $.html() }, 'GET /build.js': { body: pages.get('/build.js') }, ...PICTURE },
  });
  await call((loaded, held) => { localStorage.setItem('_manager', JSON.stringify(held)); }, stored);
  await page.goto(`${ORIGIN}${address}`);

  return page.evaluate(partsOf);
}

// In every page, ahead of its scripts: each value a part has had in a frame, in the order they came.
function recordFrames(source) {
  const read = (0, eval)(source);
  window.__frames = {};
  const look = () => {
    for (const [part, values] of Object.entries(read())) {
      window.__frames[part] = [...new Set([...(window.__frames[part] ?? []), ...values])];
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

/** What each part has shown in the frames of this page so far, those of its present state included. */
const framesOf = (page) => callPage(page, () => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.__frames)));
}));

const savedOn = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('_manager')).auth);

/** Wait until the main script has the server's account, which it shows after the saved one. */
const landed = (page) => page.waitForFunction(() => Boolean(window.__omega?.auth.state), wait);

/**
 * Google's answer to what each page load asks it: whose session the browser kept. `given` is
 * what it says of the person now, `ended` that nobody has that session, and `hold()`
 * keeps the next answers back until the function it answers is called.
 */
function sessionCheck() {
  const answered = googleAuth()[AUTH.lookup];
  let held = Promise.resolve();
  const check = {
    given: {},
    ended: false,
    hold() {
      const { promise, resolve } = Promise.withResolvers();
      held = promise;
      return resolve;
    },
    async route(request) {
      await held;
      if (check.ended) return { status: 400, json: { error: { code: 400, message: 'USER_NOT_FOUND' } } };
      const [user] = answered(request).json.users;
      return { json: { users: [{ ...user, ...check.given }] } };
    },
  };

  return check;
}

/**
 * A person signed in on a site whose plain pages carry the stock nav.
 * @returns {Promise<object>} Their `tab`, `google`, the session check, `person`, what a landed page shows of
 *   them, and `openWaiting(address)`: opens a page Google has not answered yet, and answers what its frames
 *   showed until then (`before`) and the function that lets Google answer.
 */
async function signedInSite(t) {
  const google = sessionCheck();
  const nav = markup((await miniPages()).get('/'), NAV_CORNER);
  const { tab, requests } = await signedIn(t, {
    email: ADA.email,
    pages: { '/': nav, '/blog': nav, '/pricing': nav },
    routes: { [AUTH.lookup]: google.route, ...PICTURE },
  });
  const { page } = tab;
  await landed(page);
  await page.evaluateOnNewDocument(recordFrames, `(${partsOf})`);

  const person = await page.evaluate(partsOf);
  assert.deepStrictEqual([person.signedIn, person.signUp, person.email], [[true], [false], [ADA.email]], 'the premise: they are signed in');

  async function openWaiting(address) {
    const answer = google.hold();
    const asked = requests(AUTH.lookup).length;
    await tab.open(address);
    await t.waitFor(() => assert.ok(requests(AUTH.lookup).length > asked, 'the main script runs, and asks'), wait);

    return { before: await framesOf(page), answer };
  }

  return { tab, page, google, person, openWaiting };
}

describe('user-bindings', () => {
  test('the account page shows the User\'s profile name and avatar', async () => {
    const pages = await miniPages();
    const page = pages.get('/dashboard/account');
    assert.ok(page, 'account page built');

    // The profile card's own markup: the nav's account dropdown binds the same paths
    const [[name, avatar]] = await bind(markup(page, '#profile-form'), [ADA], [NAME, AVATAR]);

    assert.strictEqual(name.text, 'Ada Lovelace');
    assert.strictEqual(avatar.src, 'https://img.brand.test/ada.png');
  });

  test('the app sidebar hides its signed-in block for the signed-out User', async () => {
    const selectorData = JSON.parse(fs.readFileSync(path.join(SELECTOR_FIXTURE, 'site-data.json'), 'utf8'));
    const pages = await buildSite(SELECTOR_FIXTURE, selectorData, {}, 'user-bindings-sidebar');
    const app = pages.get('/app');
    assert.ok(app, 'app surface built');

    const [[signedOut], [signedIn, name]] = await bind(markup(app, 'aside.omega-shell__sidebar'), [null, ADA], [SIGNED_IN_ONLY, NAME]);

    assert.strictEqual(signedOut.hidden, true, 'a User is always truthy: only `authenticated` says signed in');
    assert.strictEqual(signedIn.hidden, false, 'the signed-in block shows for a signed-in User');
    assert.strictEqual(name.text, 'Ada Lovelace');
  });

  // ─── Before any module script has run ───
  test('a saved person is on the stock nav, the app sidebar and the account page before any module script has run', async () => {
    const pages = await miniPages();
    const own = { signedIn: [true], picture: [ADA.photoURL], name: [ADA.displayName], email: [ADA.email] };
    // The account page holds two of the three, and no "Sign up" button
    for (const part of ['aside.omega-shell__sidebar', '#profile-form']) {
      assert.ok(cheerio.load(pages.get('/dashboard/account'))(`${part} ${NAME}`).length > 0, `the premise: ${part} shows the name`);
    }

    assert.deepStrictEqual(await firstLook(pages, '/', SAVED), { ...own, signUp: [false] });
    assert.deepStrictEqual(await firstLook(pages, '/dashboard/account', SAVED), { ...own, signUp: [] });
  });

  test('with nobody saved, the same pages are signed out from the start', async () => {
    const pages = await miniPages();

    // A browser nobody signed in on, and one somebody signed out on
    for (const stored of [{}, { auth: null }]) {
      const home = await firstLook(pages, '/', stored);
      const account = await firstLook(pages, '/dashboard/account', stored);

      assert.deepStrictEqual([home.signedIn, home.signUp, account.signedIn], [[false], [true], [false]], JSON.stringify(stored));
    }
  });

  test('every built page holds one early script, in its head', async () => {
    const early = String(paintIdentity);
    // A feed and the config snapshot are no pages
    const pages = [...await miniPages()].filter(([, content]) => String(content).includes('data-theme-id'));
    const held = pages.map(([address, html]) => {
      const $ = cheerio.load(html);
      const holding = (place) => $(`${place} script`).toArray().filter((script) => $(script).html().includes(early)).length;
      return { address, head: holding('head'), body: holding('body') };
    });

    assert.ok(held.length > 1, 'the site has pages');
    assert.deepStrictEqual(held.filter(({ head, body }) => head !== 1 || body !== 0), []);
  });

  // ─── When the main script lands ───
  test('the main script lands the same person with no part empty or signed out on the way', async (t) => {
    const { page, person, openWaiting } = await signedInSite(t);

    const { before, answer } = await openWaiting('/blog');
    answer();
    await landed(page);

    assert.deepStrictEqual(before, person, 'ahead of the landing');
    assert.deepStrictEqual(await framesOf(page), person, 'and with it');
  });

  test('a new name and a new picture change in place, and are saved', async (t) => {
    const { page, google, person, openWaiting } = await signedInSite(t);
    google.given = { displayName: ADA.displayName, photoUrl: ADA.photoURL };

    const { before, answer } = await openWaiting('/blog');
    answer();
    await landed(page);

    assert.deepStrictEqual(before, person, 'the page opens with what was saved');
    assert.deepStrictEqual(await framesOf(page), {
      ...person, name: [...person.name, ADA.displayName], picture: [...person.picture, ADA.photoURL],
    });
    const { displayName, photoURL } = (await savedOn(page)).user.profile;
    assert.deepStrictEqual({ displayName, photoURL }, { displayName: ADA.displayName, photoURL: ADA.photoURL });
  });

  test('a session that has ended turns the page signed out in place, and the next page is signed out from the start', async (t) => {
    const { tab, page, google, person, openWaiting } = await signedInSite(t);
    google.ended = true;

    const { before, answer } = await openWaiting('/blog');
    answer();
    await landed(page);
    const now = await page.evaluate(partsOf);

    assert.deepStrictEqual(before, person, 'the person shows until Google has answered');
    assert.deepStrictEqual([now.signedIn, now.signUp], [[false], [true]]);
    assert.strictEqual(await savedOn(page), null);

    await tab.open('/pricing');
    await landed(page);
    const next = await framesOf(page);
    assert.deepStrictEqual([next.signedIn, next.signUp], [[false], [true]]);
    assert.deepStrictEqual([...next.name, ...next.email].filter((word) => [...person.name, ...person.email].includes(word)), []);
  });
});
