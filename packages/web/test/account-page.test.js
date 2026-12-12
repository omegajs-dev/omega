/**
 * The account page's ADDRESS fields
 * ([#663](https://github.com/Omega-JS-Stack/omega/issues/663)).
 *
 * Every server conversion sends every match key the account holds, and the two
 * the ad platforms wanted most — the postal code and the street — had no home:
 * not in the schema, not on the page. They are optional inputs in the location
 * block now, and the page's promise is a round trip: what a user typed is what
 * the form hands back the next time the page loads.
 *
 * Which is where the real regression lives. The profile section's `loadData()`
 * builds the form payload FIELD BY FIELD, so an input the page ships and that
 * literal does not name is written once and never seen again. The markup half
 * reads the layout; the load half runs the REAL section over a FormManager stub,
 * the harness account-orders.test.js uses.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule, escapeRegex } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate } = require('node:timers/promises');
const { User } = require('../dist/vendor/account/index.js');
const { CORE_DIR, BASE_THEME } = require('./lib/web-target.js');

const SECTIONS_DIR = path.join(CORE_DIR, 'js', 'pages', 'dashboard', 'account', 'sections');
const ACCOUNT_LAYOUT = path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'account', 'index.html');

// The profile section, loaded with the client and its FormManager stubbed,
// because neither exists off a page.
const PROFILE = path.join(SECTIONS_DIR, 'profile.js');

const STUBS = {
  // The profile form's manager: it keeps the payload the section sets, which
  // is the only way to see which fields the page is loaded with.
  '@omega.js/client/modules/form-manager.js': [
    'export class FormManager {',
    '  constructor() { globalThis.__profileForm = this; }',
    '  on(name, handler) { if (name === \'submit\') { this.submit = handler; } }',
    '  setData(data) { this.data = data; }',
    '  ready() { this.isReady = true; }',
    '  showSuccess(message) { this.success = message; }',
    '}',
  ].join('\n'),
};

/** The attributes of the one input the layout names `name`. */
function inputNamed(markup, name) {
  const tag = markup.match(new RegExp(`<input[^>]*name="${escapeRegex(name)}"[^>]*>`));

  return tag ? tag[0] : null;
}

describe('account-page', () => {
  test('#663: the location block ships an optional street and postal code', () => {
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

  test('#663: the saved address is loaded back into the form', async () => {
    globalThis.window = { location: { href: 'https://example.com/dashboard/account', origin: 'https://example.com', search: '', hash: '#profile' } };
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    // The join date reads the Firebase session's own metadata; none here
    const profile = await loadModule(PROFILE, { omega: { firebaseAuth: { currentUser: null } } }, { stubs: STUBS });

    profile.init();
    profile.loadData(new User({
      personal: { location: { country: 'US', region: 'California', city: 'San Diego', postalCode: '90210', street: '123 Main Street' } },
    }, { uid: 'uid-1', email: 'buyer@example.com' }));

    const location = globalThis.__profileForm.data.personal.location;

    assert.strictEqual(location.street, '123 Main Street', 'the street comes back into its input');
    assert.strictEqual(location.postalCode, '90210', 'and so does the postal code');
    assert.strictEqual(location.city, 'San Diego', 'the fields that already loaded still do');
  });

  test('a profile save reloads the signed-in user once, after the write resolves', async () => {
    const order = [];
    let finishWrite;
    const write = new Promise((resolve) => { finishWrite = resolve; });

    globalThis.window = { location: { href: 'https://example.com/dashboard/account', origin: 'https://example.com', search: '', hash: '#profile' } };
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    // The write is held open, so the reload's place after it shows.
    const omega = {
      firebaseAuth: { currentUser: null },
      auth: {
        user: { uid: 'uid-1' },
        reload: async () => { order.push('reload'); },
      },
      firestore: {
        doc: () => ({
          set: async () => {
            order.push('write');
            await write;
            order.push('written');
          },
        }),
      },
    };

    const profile = await loadModule(PROFILE, { omega }, { stubs: STUBS });

    profile.init();
    const saving = globalThis.__profileForm.submit({ data: { personal: { name: { first: 'Ada', last: 'Lovelace' } } } });

    await setImmediate();
    assert.deepStrictEqual(order, ['write'], 'nothing reloads while the write is in flight');

    finishWrite();
    await saving;

    assert.deepStrictEqual(order, ['write', 'written', 'reload'], 'the user is re-read exactly once, after the write lands');
  });
});
