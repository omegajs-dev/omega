/**
 * The account's ONE bindings root is `auth.user`, a live `User` from
 * @omega.js/account. A User is always truthy, so "signed in" is
 * `auth.user.authenticated`, and the sign-in identity is `auth.user.profile`.
 *
 * These pins run the REAL built markup in a page, under the client's own bindings
 * and the chrome's own first-paint script, over a real User.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { User } = require('../../dist/vendor/account/index.js');

const { buildWith, buildSite, miniData } = require('../lib/build.js');

const SELECTOR_FIXTURE = path.join(__dirname, '..', 'fixtures', 'selector-site');
const ACCOUNT = path.join(__dirname, '..', 'lib', 'page', 'account.js');

const ADA = {
  uid: 'u1',
  email: 'ada@brand.test',
  displayName: 'Ada Lovelace',
  photoURL: 'https://img.brand.test/ada.png',
};

const SIGNED_IN_ONLY = '[data-omega-bind="@show auth.user.authenticated"]';
const SIGNED_OUT_ONLY = '[data-omega-bind="@hide auth.user.authenticated"]';
const NAME = '[data-omega-bind="@text auth.user.profile.displayName"]';
const AVATAR = '[data-omega-bind="@attr src auth.user.profile.photoURL"]';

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
  const { load, call } = await casePage({ html, routes: { 'GET https://img.brand.test/ada.png': { body: '' } } });
  await load({ account: ACCOUNT });

  return call(({ omega, account }, users, selectors) => users.map((identity) => {
    omega.bindings.update({ auth: { user: account.userOf({}, identity) } });
    return selectors.map((selector) => {
      const $element = document.querySelector(selector);
      return { hidden: $element.hidden, text: $element.textContent, src: $element.getAttribute('src') };
    });
  }), identities, read);
}

/**
 * Load the built page's nav and its first-paint script, with `stored` as the
 * client's `_manager` storage blob; answers which of the two nav halves is hidden.
 */
async function firstPaint(page, stored) {
  const $ = cheerio.load(page);
  const script = $('script:not([src])').toArray().map((element) => $(element).html()).find((text) => text.includes('Process binds'));
  assert.ok(script, 'the page carries the first-paint nav script');

  const { call, page: tab } = await casePage({ html: `${markup(page, `:has(> ${SIGNED_IN_ONLY}):has(> ${SIGNED_OUT_ONLY})`)}<script>${script}</script>` });
  await call((loaded, blob) => { localStorage.setItem('_manager', JSON.stringify(blob)); }, JSON.parse(JSON.stringify(stored)));
  await tab.reload();

  return call((loaded, shown, hidden) => ({
    signedInOnly: document.querySelector(shown).hidden,
    signedOutOnly: document.querySelector(hidden).hidden,
  }), SIGNED_IN_ONLY, SIGNED_OUT_ONLY);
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

  test('the first-paint nav script reads the stored User and flips the nav before boot', async () => {
    const pages = await miniPages();
    const page = pages.get('/');
    assert.ok(page, 'home page built');

    // The client stores its auth state as-is, and a User serializes to its document
    assert.deepStrictEqual(await firstPaint(page, { auth: { user: new User({}, ADA), denied: false } }), {
      signedInOnly: false,
      signedOutOnly: true,
    }, 'the account dropdown shows for a stored signed-in User, and the sign-up button hides');

    assert.deepStrictEqual(await firstPaint(page, { auth: { user: new User(), denied: false } }), {
      signedInOnly: true,
      signedOutOnly: false,
    }, 'a stored signed-out User leaves the dropdown hidden, and the sign-up button showing');
  });
});
