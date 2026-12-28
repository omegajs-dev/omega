/**
 * The search box a brand asks for in its top bar, sent as a person sends it: the box of a built page, on
 * a page that runs the site's own scripts. What draws the box, and where it leads, is app-shell.test.js's.
 */
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { runningPage, sitePage } = require('../lib/running-page.js');
const { searchableSite } = require('../lib/searchable-site.js');

const wait = { timeout: SPAWN_TIMEOUT };

describe('topbar-search', () => {
  test('Enter opens the box\'s own address with what was typed, and the box there still holds it', async (t) => {
    const pages = await searchableSite({ action: '/find' });
    const body = cheerio.load(pages.get('/dashboard/account')).html('.omega-shell__topbar');
    const { page, requests } = await runningPage({ body, routes: { '/find': { body: (await sitePage({ address: '/find', body })).html } } });
    await page.waitForSelector('html:not([data-page-loading])', wait);

    await page.type('[role="search"] input', 'shoes & bags');
    await page.keyboard.press('Enter');

    await t.waitFor(() => assert.strictEqual(requests('/find').length, 1), wait);
    assert.deepStrictEqual(requests('/find')[0].query, { q: 'shoes & bags' });
    await t.waitFor(async () => assert.strictEqual(await page.$eval('[role="search"] input', ($field) => $field.value), 'shoes & bags'), wait);
  });
});
