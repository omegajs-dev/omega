/**
 * The account page's ADDRESS fields.
 *
 * The postal code and the street are optional inputs in the location block, match
 * keys every server conversion sends, and the page's promise is a round trip:
 * what a user typed is what the form hands back the next time the page loads.
 * The profile section's `loadData()` builds the payload FIELD BY FIELD, so an
 * input it does not name would be written once and never seen again.
 *
 * The section and its form manager run over the real markup in a page. What a save
 * writes, and what the page shows after it, is live-account.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, escapeRegex } = require('@omega.js/web/test');
const fs = require('node:fs');
const { accountPage, sectionModule } = require('../../lib/account-page.js');
const { accountSection, ACCOUNT_LAYOUT } = require('../../lib/account-markup.js');
const { CLOUD } = require('../../lib/google-auth.js');

/** The attributes of the one input the layout names `name`. */
function inputNamed(markup, name) {
  const tag = markup.match(new RegExp(`<input[^>]*name="${escapeRegex(name)}"[^>]*>`));

  return tag ? tag[0] : null;
}

/** The profile section, initialized over its own form, Firebase settled signed out. */
async function profilePage() {
  const page = await accountPage({
    html: await accountSection('profile'),
    modules: { profile: sectionModule('profile') },
    // The SDK boots from its config alone and finds no saved session: nothing reaches a project.
    config: { cloud: CLOUD },
  });
  await page.call(async ({ omega, profile }) => {
    await omega.auth.settled;
    profile.init();
  });

  return page;
}

describe('account-page', () => {
  test('the location block ships an optional street and postal code', () => {
    const markup = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');

    const street = inputNamed(markup, 'personal.location.street');
    assert.ok(street, 'the street input is on the page');
    assert.match(street, /id="street-input"/, 'the id the label points at');
    assert.match(street, /autocomplete="address-line1"/, 'the browser fills it with the first line, all that fits in one');
    assert.match(street, /placeholder="Street address"/);

    const postalCode = inputNamed(markup, 'personal.location.postalCode');
    assert.ok(postalCode, 'the postal code input is on the page');
    assert.match(postalCode, /id="postal-code-input"/);
    assert.match(postalCode, /autocomplete="postal-code"/);
    assert.match(postalCode, /placeholder="Postal code"/);

    // The schema's name is the international one, never the US-only `zip` the ad
    // platforms call their parameter.
    assert.strictEqual(inputNamed(markup, 'personal.location.zip'), null, 'no zip field anywhere');

    for (const id of ['street-input', 'postal-code-input']) {
      assert.ok(markup.includes(`for="${id}"`), `the ${id} carries a label of its own`);
    }
  });

  test('the saved address is loaded back into the form', async () => {
    const { call } = await profilePage();

    const shown = await call(({ account, profile }, stored) => {
      const valueOf = (field) => document.querySelector(`#profile-form [name="personal.location.${field}"]`).value;

      profile.loadData(account.userOf(stored, { uid: 'uid-1', email: 'buyer@example.com' }));
      return { street: valueOf('street'), postalCode: valueOf('postalCode'), city: valueOf('city') };
    }, { personal: { location: { country: 'US', region: 'California', city: 'San Diego', postalCode: '90210', street: '123 Main Street' } } });

    assert.strictEqual(shown.street, '123 Main Street', 'the street comes back into its input');
    assert.strictEqual(shown.postalCode, '90210', 'and so does the postal code');
    assert.strictEqual(shown.city, 'San Diego', 'the fields that already loaded still do');
  });
});
