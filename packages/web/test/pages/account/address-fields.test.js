/**
 * The account page's ADDRESS fields.
 *
 * The postal code and the street are optional inputs in the location block, match
 * keys every server conversion sends, and the page's promise is a round trip:
 * what a user typed is what the form hands back the next time the page loads.
 * The profile section's `loadData()` builds the payload FIELD BY FIELD, so an
 * input it does not name would be written once and never seen again.
 *
 * The section and its form manager run over the real markup in a page. Only the
 * Firestore write is stood in for: it goes to a cloud, and the case holds it open.
 */
const assert = require('node:assert/strict');
const { describe, test, escapeRegex, SPAWN_TIMEOUT } = require('@omega.js/web/test');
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
    assert.match(street, /autocomplete="street-address"/, 'the browser can fill it');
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

  test('a profile save reloads the signed-in user once, after the write resolves', async (t) => {
    const { call } = await profilePage();

    // The write is held open, so the reload's place after it shows. A landed auth state is the reload's own mark.
    await call(async ({ omega, account, profile }) => {
      const order = [];
      const write = new Promise((resolve) => { globalThis.finishWrite = resolve; });
      globalThis.order = order;

      profile.loadData(account.userOf({}, { uid: 'uid-1', email: 'buyer@example.com' }));
      omega.auth.user = account.userOf({}, { uid: 'uid-1' });
      omega.firestore.doc = (path) => ({
        async set(data, options) {
          order.push({ write: path, name: data.personal.name, merge: options.merge });
          await write;
          order.push('written');
        },
      });
      omega.auth.listen(() => { order.push('reload'); });
      // The listener first hears of the state already landed, which is no reload.
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      order.length = 0;

      document.getElementById('first-name-input').value = 'Ada';
      document.getElementById('last-name-input').value = 'Lovelace';
      document.querySelector('#profile-form button[type="submit"]').click();
    });

    const order = () => call(() => globalThis.order);
    const written = { write: 'users/uid-1', name: { first: 'Ada', last: 'Lovelace' }, merge: true };
    await t.waitFor(async () => assert.notDeepStrictEqual(await order(), []), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(await order(), [written], 'nothing reloads while the write is in flight');

    await call(() => { globalThis.finishWrite(); });
    await t.waitFor(async () => assert.strictEqual(
      await call(() => document.getElementById('profile-form').dataset.formState), 'ready',
    ), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(await order(), [written, 'written', 'reload'], 'the user is re-read exactly once, after the write lands');
  });
});
