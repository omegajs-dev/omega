/**
 * Every form omega ships for a website runs on the form manager. Its markup says so before the script is
 * there: `data-form-state` is the state it waits in, and a form without it was wired by nobody. The page
 * of examples at /test/libraries/cover holds one more form, which is sent here for real.
 *
 * And every field a person types or chooses in says what it asks for (`autocomplete`), itself or through
 * its form's `off`, or the browser guesses. A field drawn by code is not in the html, so it is not seen here.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { describe, test, SPAWN_TIMEOUT, writeTree } = require('@omega.js/web/test');
const { runningPage } = require('../lib/running-page.js');
const { WEB } = require('../lib/web-target.js');

// The folders of the package that hold a site's html: its pages, layouts, includes and sections.
const SHIPPED = ['core', 'defaults', 'scaffold', 'themes'];

// The playground's targets. They stand beside the package in the monorepo alone, never beside an installed one.
const MONOREPO = path.join(WEB, '..', '..');
const PLAYGROUND = ['web', 'desktop', 'extension']
  .map((target) => path.join('brands', 'playground-omega', 'targets', target, 'src'))
  .filter((folder) => fs.existsSync(path.join(MONOREPO, folder)));

const COVER = '/test/libraries/cover';

// The types of an input a browser may fill, beside a textarea and a select
const TYPED = ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'month', 'week', 'datetime-local'];

// The words of the HTML standard, each with the fields it fits. Two rows are omega's own: a phone's parts
// stand on a `tel` too, which brings the number keys, and a password field asks for a password alone.
const LINE = ['text', 'search', 'textarea', 'select'];
const WORDS = [
  { fits: [...TYPED.filter((type) => type !== 'password'), 'textarea', 'select'], words: ['off'] },
  {
    fits: LINE,
    words: [
      'name', 'honorific-prefix', 'given-name', 'additional-name', 'family-name', 'honorific-suffix', 'nickname',
      'organization-title', 'organization', 'one-time-code', 'language', 'sex',
      'address-line1', 'address-line2', 'address-line3', 'address-level4', 'address-level3', 'address-level2', 'address-level1',
      'country', 'country-name', 'postal-code',
      'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name', 'cc-number', 'cc-csc', 'cc-type', 'transaction-currency',
    ],
  },
  { fits: ['textarea', 'select'], words: ['street-address'] },
  { fits: [...LINE, 'password'], words: ['current-password', 'new-password'] },
  { fits: [...LINE, 'email'], words: ['username', 'email'] },
  { fits: [...LINE, 'url'], words: ['url', 'photo', 'impp'] },
  {
    fits: [...LINE, 'tel'],
    words: [
      'tel', 'tel-country-code', 'tel-national', 'tel-area-code', 'tel-local', 'tel-local-prefix', 'tel-local-suffix', 'tel-extension',
    ],
  },
  { fits: [...LINE, 'number'], words: ['bday-day', 'bday-month', 'bday-year', 'cc-exp-month', 'cc-exp-year', 'transaction-amount'] },
  { fits: [...LINE, 'month'], words: ['cc-exp'] },
  { fits: [...LINE, 'date'], words: ['bday'] },
];

/** Each page, layout, include and section under these folders of `root`: its path there and its html, parsed. */
function markupIn(root, folders) {
  return folders.flatMap((folder) => fs.readdirSync(path.join(root, folder), { recursive: true })
    .map((file) => path.join(folder, String(file)))
    .filter((file) => ['.html', '.md'].includes(path.extname(file)))
    .map((file) => ({ file, $: cheerio.load(fs.readFileSync(path.join(root, file), 'utf8')) })));
}

/** A value the brand gives. */
const isBrands = (value) => value !== undefined && value.includes('{{');

/** Each field of this markup a person types or chooses in, and the word it says: its own, else its form's `off`. */
function fieldsIn(markup) {
  return markup.flatMap(({ file, $ }) => $('input, textarea, select').toArray()
    .map((field) => ({
      field: `${file} ${$(field).attr('name') ?? $(field).attr('id')}`,
      type: field.name === 'input' ? $(field).attr('type') ?? 'text' : field.name,
      isReadOnly: $(field).attr('readonly') !== undefined,
      word: $(field).attr('autocomplete') ?? $(field).closest('form[autocomplete="off"]').attr('autocomplete'),
    }))
    .filter(({ type, isReadOnly }) => !isReadOnly && (['textarea', 'select', ...TYPED].includes(type) || isBrands(type))));
}

/** `on` leaves the guess to the browser, as no word does. */
const isSilent = ({ word }) => [undefined, '', 'on'].includes(word);

const silentFields = (fields) => fields.filter(isSilent).map(({ field }) => `${field}: says nothing a browser can read`);

const wrongWords = (fields) => fields
  .filter((one) => !isSilent(one) && !isBrands(one.word))
  .filter(({ word, type }) => !WORDS.some(({ words, fits }) => words.includes(word) && (fits.includes(type) || isBrands(type))))
  .map(({ field, word, type }) => `${field}: "${word}" is no word for ${type}`);

describe('forms', () => {
  test('each form in the html omega ships carries the state the form manager finds it in', () => {
    const forms = markupIn(WEB, SHIPPED).flatMap(({ file, $ }) => $('form').toArray()
      .map((form) => ({ file, id: $(form).attr('id') ?? null, isManaged: $(form).attr('data-form-state') !== undefined })));

    assert.ok(forms.length > 0, 'the walk found the forms');
    assert.deepStrictEqual(forms.filter(({ isManaged }) => !isManaged).map(({ file, id }) => `${file} ${id}`), []);
  });

  test('the example form of the cover page is sent, and the page is not loaded again', async (t) => {
    // Plain html below its frontmatter
    const source = fs.readFileSync(path.join(WEB, 'defaults', 'pages', `${COVER}.html`), 'utf8');
    const { call, page, requests } = await runningPage({ address: COVER, body: source.split(/^---$/m).slice(2).join('---') });
    await t.waitFor(async () => assert.strictEqual(await call(() => (
      !document.documentElement.hasAttribute('data-page-loading') && document.querySelector('form').dataset.formState !== 'initializing'
    )), true), { timeout: SPAWN_TIMEOUT });

    await page.type('form [type="email"]', 'ada@brand.test');
    await page.type('form [type="password"]', 'a password');
    await page.keyboard.press('Enter');

    // The page answers with a notice, or it goes to its own address again
    await t.waitFor(async () => assert.ok(requests(COVER).length > 0 || await call(() => document.querySelector('.alert') !== null)), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(requests(COVER), []);
  });
});

describe('forms, what a field asks for', () => {
  const shippedFields = () => fieldsIn([...markupIn(WEB, SHIPPED), ...markupIn(MONOREPO, PLAYGROUND)]);

  test('each field in the html omega ships says what it asks for, itself or through its form', () => {
    const fields = shippedFields();

    assert.ok(fields.length > 0, 'the walk found the fields');
    assert.deepStrictEqual(silentFields(fields), []);
  });

  test('each word is one of the HTML standard, on a field it is for', () => {
    assert.deepStrictEqual(wrongWords(shippedFields()), []);
  });

  test('no field of an admin page asks for the admin\'s own data', () => {
    const fields = fieldsIn(markupIn(WEB, SHIPPED).filter(({ file }) => file.split(path.sep).includes('admin')));

    assert.ok(fields.length > 0, 'the walk found the admin pages');
    assert.deepStrictEqual(fields.filter(({ word }) => !['off', 'new-password'].includes(word)).map(({ field, word }) => `${field}: ${word}`), []);
  });

  test('a new field with no word is named with its file, and one that needs none is not', () => {
    const root = writeTree({
      'pages/order.html': `
        <form><input name="city"><input type="email" name="mail" autocomplete="on"><textarea id="note"></textarea></form>
        <form autocomplete="off"><input type="text" name="title"><select name="size"></select></form>
        <form><input type="text" name="code" readonly><input type="checkbox" name="terms"></form>`,
      'pages/news.md': '---\ntitle: News\n---\n\n<input type="search" name="q">\n',
    }, 'omega-web-forms-');

    assert.deepStrictEqual(silentFields(fieldsIn(markupIn(root, ['pages']))).sort(), [
      `${path.join('pages', 'news.md')} q: says nothing a browser can read`,
      `${path.join('pages', 'order.html')} city: says nothing a browser can read`,
      `${path.join('pages', 'order.html')} mail: says nothing a browser can read`,
      `${path.join('pages', 'order.html')} note: says nothing a browser can read`,
    ]);
  });

  test('a word the standard does not have, or has for another field, is named, and the brand\'s own is not judged', () => {
    const root = writeTree({
      'pages/order.html': `
        <input type="email" name="mail" autocomplete="e-mail">
        <input type="text" name="street" autocomplete="street-address">
        <input type="password" name="secret" autocomplete="off">
        <textarea name="address" autocomplete="street-address"></textarea>
        <input type="{{ field.type }}" name="own" autocomplete="{{ field.autocomplete }}">`,
    }, 'omega-web-forms-');

    assert.deepStrictEqual(wrongWords(fieldsIn(markupIn(root, ['pages']))), [
      `${path.join('pages', 'order.html')} mail: "e-mail" is no word for email`,
      `${path.join('pages', 'order.html')} street: "street-address" is no word for text`,
      `${path.join('pages', 'order.html')} secret: "off" is no word for password`,
    ]);
  });
});
