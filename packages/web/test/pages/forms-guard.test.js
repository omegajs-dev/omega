/**
 * Every form omega ships for a website runs on the form manager. Its markup says so before the script is
 * there: `data-form-state` is the state it waits in, and a form without it was wired by nobody. The page
 * of examples at /test/libraries/cover holds one more form, which is sent here for real.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { runningPage } = require('../lib/running-page.js');
const { WEB } = require('../lib/web-target.js');

// The folders of the package that hold a site's html: its pages, layouts, includes and sections.
const SHIPPED = ['core', 'defaults', 'scaffold', 'themes'];

const COVER = '/test/libraries/cover';

describe('forms', () => {
  test('each form in the html omega ships carries the state the form manager finds it in', () => {
    const files = SHIPPED.flatMap((folder) => fs.readdirSync(path.join(WEB, folder), { recursive: true })
      .map((file) => path.join(folder, String(file)))
      .filter((file) => file.endsWith('.html')));
    const forms = files.flatMap((file) => {
      const $ = cheerio.load(fs.readFileSync(path.join(WEB, file), 'utf8'));
      return $('form').toArray().map((form) => ({ file, id: $(form).attr('id') ?? null, isManaged: $(form).attr('data-form-state') !== undefined }));
    });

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
