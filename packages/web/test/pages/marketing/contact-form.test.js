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
const { CORE_DIR } = require('../../lib/web-target.js');

const MODULES = {
  contact: path.join(CORE_DIR, 'js', 'pages', 'contact', 'index.js'),
  // Its `notifications()` reads the notices on screen.
  visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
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
 * @returns {Promise<object>} what `casePage` hands back
 */
async function send(t, slapform) {
  const page = await brandPage({
    url: 'https://brand.test/contact',
    html: `<body>${formSection}</body>`,
    routes: { [SLAPFORM]: { json: {} } },
    modules: MODULES,
    config: { ...PAGE_CONFIG, environment: 'production', ...clientConfig({ forms: { providers: { slapform } } }) },
  });
  await page.call(async ({ contact, omega }) => { await contact.default({ omega, options: {} }); });

  // The form arms itself behind the client's dom ready promise.
  await t.waitFor(async () => assert.strictEqual(await page.call(() => document.querySelector('#contact-form').dataset.formState), 'ready'), { timeout: SPAWN_TIMEOUT });
  await page.call((modules, written) => {
    const $form = document.querySelector('#contact-form');
    Object.entries(written).forEach(([name, value]) => { $form.querySelector(`[name="${name}"]`).value = value; });
    $form.querySelector('button[type="submit"]').click();
  }, WRITTEN);

  return page;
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
});
