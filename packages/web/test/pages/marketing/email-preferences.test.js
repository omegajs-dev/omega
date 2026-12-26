/**
 * The page behind the unsubscribe link of a mail (`/portal/email-preferences`). The link names its
 * reader and carries a signature, which the backend checks in place of a sign-in, so the page needs
 * both and shows neither in its address.
 *
 * The real page module runs over the built page's own card, the backend's answer given on a route.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');

const { buildSite, BARE } = require('../../lib/build.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const AT = '/portal/email-preferences';
const CHANGE = 'POST /omega/marketing/email-preferences';
const MODULES = { preferences: path.join(CORE_DIR, 'js', 'pages', 'portal', 'email-preferences', 'index.js') };

const READER = 'ada@example.com';
const GROUP = '24077';
const base64 = (text) => Buffer.from(text).toString('base64');
const LINK = { email: base64(READER), asmId: base64(GROUP), sig: 'a-signature' };

/** The card of the page, as the site ships it. */
async function card() {
  const siteData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));
  const pages = await buildSite(BARE, siteData, {}, 'email-preferences');
  const $ = cheerio.load(pages.get(AT));

  return $.html($('#email-preferences-form').closest('section'));
}

/** Run the page's script over the document the tab holds now, as each load of it does. */
async function start({ load, call }) {
  await load(MODULES);
  await call(async ({ omega, preferences }, config) => {
    await omega.initialize(config);
    await preferences.default();
  }, PAGE_CONFIG);
}

describe('email-preferences', () => {
  test('the link of a mail changes its reader\'s preference, a reload in between, and the address names neither the reader nor the signature', async (t) => {
    const html = `<html data-page-path="${AT}"><body>${await card()}</body></html>`;
    const opened = await casePage({
      url: `https://brand.test${AT}?${new URLSearchParams(LINK)}`,
      html,
      routes: { [`GET ${AT}`]: { body: html }, '/omega/health': { json: {} }, [CHANGE]: { json: {} } },
    });
    const { page, requests } = opened;

    await start(opened);
    await page.reload();
    await start(opened);
    assert.deepStrictEqual(Object.fromEntries(new URL(page.url()).searchParams), { asmId: LINK.asmId });

    await page.type('#email_confirm', READER);
    await page.click('#email-preferences-submit');

    await t.waitFor(() => assert.deepStrictEqual(requests(CHANGE).map(({ body }) => body), [
      { email: READER, asmId: GROUP, action: 'unsubscribe', sig: LINK.sig },
    ]), { timeout: SPAWN_TIMEOUT });
  });
});
