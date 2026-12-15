/**
 * The signup funnel's ENTRY event: `sign_up_started` fires on the first real
 * ENGAGEMENT with the form (a keystroke, or a provider button), EXACTLY once per
 * page view, and the neighboring signin form fires nothing.
 *
 * The visitor types and presses in the real form. The event maps to NO provider,
 * so there is no gtag/fbq/ttq call to observe: what is read is each call the page
 * makes on the real analytics facade. The last case holds it to the catalog.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');
const { entryFor } = require('../../../dist/vendor/analytics/catalog.js');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const MODULES = {
  forms: path.join(CORE_DIR, 'js', 'libs', 'auth', 'forms.js'),
  facade: require.resolve('@omega.js/client/modules/analytics.js'),
};

// The auth pages' form, by the controls a visitor can touch.
const FORM = `
  <form id="auth-form">
    <input type="email" name="email">
    <button type="submit" data-provider="google.com">Continue with Google</button>
  </form>`;

/** Wire one of the two auth forms on its page; `events()` is each event fired so far, in order. */
async function wireForm(initializer) {
  const { call, page } = await brandPage({ html: FORM, modules: MODULES, config: PAGE_CONFIG });
  await call(({ forms, facade }, name) => {
    window.__fired = [];
    const { event } = facade.analytics;
    facade.analytics.event = (...args) => {
      window.__fired.push(args.slice(0, 2));
      return event(...args);
    };

    forms[name]({});
  }, initializer);

  return {
    events: () => call(() => window.__fired),
    type: (text) => page.type('[name="email"]', text),
    press: (selector) => page.click(selector),
  };
}

describe('signup-funnel-entry', () => {
  test('the first keystroke in the signup form counts the funnel entry, once', async () => {
    const { events, type, press } = await wireForm('initializeSignupForm');

    assert.deepStrictEqual(await events(), [], 'reaching the form is not starting a signup: a bounce would count as one');

    await type('a');

    assert.deepStrictEqual(await events(), [['sign_up_started', { method: 'email' }]], 'the first keystroke is the entry');

    // Every later keystroke, and a click in the form: one visitor, one entry.
    await type('da');
    await press('[name="email"]');

    assert.strictEqual((await events()).length, 1, 'one fire per page view, not one per keystroke');
  });

  test('pressing a provider button counts the entry under that provider', async () => {
    // The two listeners are what makes a provider signup countable at all: that
    // visitor never types. The method is the button's, not the email default.
    const { events, type, press } = await wireForm('initializeSignupForm');

    await press('[data-provider="google.com"]');

    assert.deepStrictEqual(await events(), [['sign_up_started', { method: 'google.com' }]]);

    await type('a');

    assert.strictEqual((await events()).length, 1, 'the flag is shared across both listeners');
  });

  test('the signin form counts no funnel entry: it is not the signup page', async () => {
    const { events, type, press } = await wireForm('initializeSigninForm');

    await type('a');
    await press('[data-provider="google.com"]');

    assert.deepStrictEqual(await events(), [], 'a returning user signing in never entered the signup funnel');
  });

  test('the entry speaks the catalog: name and params, not a local invention', async () => {
    const { events, type } = await wireForm('initializeSignupForm');

    await type('a');

    const [[name, params]] = await events();
    const entry = entryFor(name);

    assert.ok(entry, `${name} is in the catalog`);
    assert.strictEqual(entry.placement, 'client', 'the funnel entry is the page\'s to fire');

    for (const key of Object.keys(params)) {
      assert.ok(entry.params.includes(key), `${name} declares the "${key}" param`);
    }
  });
});
