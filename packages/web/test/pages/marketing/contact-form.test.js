/**
 * The contact form and its switch. A form that is on sends the visitor's words to
 * the brand's own Slapform form. One switched off is a form with no id: it sends
 * nothing, says so, and keeps what the visitor wrote.
 *
 * The real page module runs over the built contact page's own markup, the
 * provider's answer given on a route.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, before, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { clientConfig } = require('../../../dist/vendor/config/index.js');
const { brandPage } = require('../../lib/brand-page.js');
const { buildSite, BARE } = require('../../lib/build.js');
const { shippedPages } = require('../../lib/shipped-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const shipped = shippedPages();

const MODULES = {
  contact: path.join(CORE_DIR, 'js', 'pages', 'contact', 'index.js'),
  // Its `notifications()` reads the notices on screen.
  visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
  recorders: path.join(__dirname, '..', '..', 'lib', 'page', 'recorders.js'),
};

const FORM_ID = 'FIXTUREformId1';
const SLAPFORM = `POST https://api.slapform.com/${FORM_ID}`;

const WRITTEN = {
  first_name: 'Ada', last_name: 'Byron', email: 'ada@example.com', subject: 'support', message: 'The export button does nothing.',
};

// The page's form section, as the site ships it.
let formSection;

/**
 * Open the contact page over the brand's `slapform` settings, fill the form in and press "Send message".
 * @param {object} t - The case's context.
 * @param {object|false} slapform - `forms.providers.slapform` as the brand writes it; the page gets what a build bakes of it.
 * @param {object} [options]
 * @param {Function} [options.open] - `brandPage`, or the one over modules as a visitor is sent them.
 * @param {object|Function} [options.answer] - Slapform's, a route's answer.
 * @returns {Promise<object>} what `casePage` hands back, with `printed()`, each line the page's console was given, and
 *   `captured()`, all that each error held which it handed to error reporting
 */
async function send(t, slapform, { open = brandPage, answer = { json: {} } } = {}) {
  const page = await open({
    url: 'https://brand.test/contact',
    html: `<body>${formSection}</body>`,
    routes: { [SLAPFORM]: answer },
    modules: MODULES,
    config: { ...PAGE_CONFIG, environment: 'production', ...clientConfig({ forms: { providers: { slapform } } }) },
  });
  await page.call(async ({ contact, omega, recorders }) => {
    globalThis.printed = [];
    globalThis.captured = [];
    recorders.hearConsole(globalThis.printed);
    recorders.hearCaptures((error) => globalThis.captured.push(recorders.wholeOf(error)));
    await contact.default({ omega, options: {} });
  });

  // The form arms itself behind the client's dom ready promise.
  await t.waitFor(async () => assert.strictEqual(await page.call(() => document.querySelector('#contact-form').dataset.formState), 'ready'), { timeout: SPAWN_TIMEOUT });
  await page.call((modules, written) => {
    const $form = document.querySelector('#contact-form');
    Object.entries(written).forEach(([name, value]) => { $form.querySelector(`[name="${name}"]`).value = value; });
    $form.querySelector('button[type="submit"]').click();
  }, WRITTEN);

  return { ...page, printed: () => page.call(() => globalThis.printed), captured: () => page.call(() => globalThis.captured) };
}

/** Which of these texts hold something the visitor typed. The subject is one of the page's own words. */
function holdingTyped(texts) {
  const { subject, ...typed } = WRITTEN;
  return texts.filter((text) => Object.values(typed).some((words) => text.includes(words)));
}

describe('contact-form', () => {
  before(async () => {
    const siteData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));
    const pages = await buildSite(BARE, siteData, {}, 'contact-form');
    formSection = cheerio.load(pages.get('/contact')).html('#form');
  });

  for (const [written, slapform] of [
    ['`enabled: false` beside a form id', { enabled: false, formId: FORM_ID }],
    ['`slapform: false`', false],
  ]) {
    test(`a form switched off with ${written} sends nothing, says it is not configured and keeps the visitor's text`, async (t) => {
      const { call, requests } = await send(t, slapform);

      await t.waitFor(async () => assert.deepStrictEqual(await call(({ visit }) => visit.notifications()), [
        { message: 'Contact form is not configured properly. Please try again later.', danger: true },
      ]), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(requests().map(({ url }) => url).filter((url) => url.includes('slapform.com')), []);
      assert.strictEqual(await call(() => document.querySelector('#contact-form [name="message"]').value), WRITTEN.message);
    });
  }

  test('a form with an id sends the message to Slapform, the switch on or not written at all', async (t) => {
    for (const slapform of [{ enabled: true, formId: FORM_ID }, { formId: FORM_ID }]) {
      const { requests } = await send(t, slapform);

      await t.waitFor(() => {
        const sent = requests(SLAPFORM);
        assert.strictEqual(sent.length, 1, `slapform: ${JSON.stringify(slapform)}`);
        assert.ok(JSON.stringify(sent[0].body).includes(WRITTEN.message), "the visitor's words are in it");
      }, { timeout: SPAWN_TIMEOUT });
    }
  });

  test('a sent form leaves nothing the visitor typed in the console', async (t) => {
    const { call, printed } = await send(t, { formId: FORM_ID }, { open: shipped.brandPage });
    await t.waitFor(async () => assert.deepStrictEqual((await call(({ visit }) => visit.notifications())).map(({ danger }) => danger), [false]), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(holdingTyped(await printed()), []);
  });

  test('a refusal that repeats what the visitor typed is told by its status alone, in the console and in the one report', async (t) => {
    const { call, printed, captured } = await send(t, { formId: FORM_ID }, {
      open: shipped.brandPage,
      answer: ({ body }) => ({ status: 422, json: { error: 'The submission was refused', submission: body } }),
    });
    await t.waitFor(async () => assert.deepStrictEqual(await call(({ visit }) => visit.notifications()), [
      { message: 'An error occurred while sending your message. Please try again or contact us directly.', danger: true },
    ]), { timeout: SPAWN_TIMEOUT });

    const reports = await captured();
    assert.strictEqual(reports.length, 1);
    assert.deepStrictEqual(holdingTyped([...await printed(), ...reports]), []);
    assert.match(JSON.parse(reports[0]).message, /\b422\b/);
  });
});
