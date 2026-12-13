/**
 * The framework never translates its OWN functional pages. The skip
 * list is DERIVED from the packaged defaults tree — every default page's
 * layout says whether it is marketing copy or plumbing, and its permalink says
 * where it lands — so a default page that moves, arrives, or is renamed can
 * never drift out of the list. `translation.include` is left being what it is
 * for: the brand's own pages.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/web/test');

const { defaultExcludedRoutes, legalRoutes } = require('../../dist/translate/default-routes.js');

// The plumbing routes no brand should have to exclude by hand, listed here so the
// framework's own default is held to a list it did not produce.
const HAND_WRITTEN = [
  'account', 'app', 'dashboard', 'signin', 'signup', 'login', 'register',
  'forgot', 'recover', 'reset', 'reset-password', 'change-password',
  'token', 'join', 'cancel', 'refund',
];

describe('translate-default-routes', () => {
  test('every plumbing route is framework-owned, so no brand writes one by hand', () => {
    const routes = defaultExcludedRoutes();

    for (const route of HAND_WRITTEN) {
      assert.ok(routes.has(route), `/${route} is a framework default page: the brand should not have to list it`);
    }
  });

  test('the derived list reaches the flows no hand-written list covered', () => {
    const routes = defaultExcludedRoutes();

    // Derived from the pages themselves, so a page under a folder
    // (/payment/checkout) is never missed and no brand pays to translate a card form.
    for (const route of ['payment/checkout', 'payment/confirmation', 'portal/email-preferences', 'dashboard/account', 'connections/callback', '404']) {
      assert.ok(routes.has(route), `/${route} is framework plumbing`);
    }
  });

  test('the brand-facing default pages are still translated', () => {
    const routes = defaultExcludedRoutes();

    // Marketing surface: the whole point of translating a site.
    for (const route of ['', 'about', 'pricing', 'blog', 'contact', 'careers', 'download', 'alternatives', 'feedback', 'status', 'extension']) {
      assert.ok(!routes.has(route), `/${route} is marketing copy and must keep translating`);
    }
  });

  test('the legal routes are derived from the same scan, not typed out twice', () => {
    // The generator harvests nothing for them (legally binding copy ships in ONE
    // language, docs/shared/translation.md), and it reads them from HERE.
    assert.deepStrictEqual([...legalRoutes()].sort(), ['cookies', 'privacy', 'terms']);

    // Derived, so a legal page that arrives is covered with no edit anywhere else
    const tmp = mkTmp('omega-defaults-');
    const pages = path.join(tmp, 'pages', 'legal');
    fs.mkdirSync(pages, { recursive: true });
    fs.writeFileSync(path.join(pages, 'dpa.md'), '---\nlayout: blueprint/legal/dpa\npermalink: /dpa\n---\n');
    fs.writeFileSync(path.join(pages, 'signin.md'), '---\nlayout: blueprint/auth/signin\npermalink: /signin\n---\n');

    assert.deepStrictEqual([...legalRoutes(tmp)], ['dpa'], 'the legal page only: an auth page is excluded, not legal');
    assert.deepStrictEqual([...defaultExcludedRoutes(tmp)].sort(), ['dpa', 'signin'], 'both are still never translated');
  });

  test('the list is derived from the defaults tree, not typed out', () => {
    // A brand-new auth page dropped into a defaults tree is skipped with no
    // edit anywhere else, which is exactly what "derived" has to mean.
    const tmp = mkTmp('omega-defaults-');
    const pages = path.join(tmp, 'pages', 'auth');
    fs.mkdirSync(pages, { recursive: true });
    fs.writeFileSync(path.join(pages, 'passkey.md'), '---\nlayout: blueprint/auth/passkey\npermalink: /passkey\n---\n');
    fs.mkdirSync(path.join(tmp, 'pages', 'guides'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'pages', 'guides', 'index.md'), '---\nlayout: blueprint/guides\npermalink: /guides\n---\n');

    const routes = defaultExcludedRoutes(tmp);

    assert.deepStrictEqual([...routes], ['passkey'], 'the auth page is skipped, the content page is not');
  });
});
