/**
 * marketing/newsletter-cta: the band's form as a visitor meets it, the built band with the scripts
 * a site ships. What the band draws in each theme is the showcase's suite, and the wakeup ping on
 * the first focus is runtime/wakeup-ping.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');

const { buildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { runningPage } = require('../../lib/running-page.js');

const SUBSCRIBE = 'POST /omega/marketing/contacts';

describe('sections-newsletter-cta', () => {
  test('an address that is typed and sent goes to the backend once, and the visitor is thanked', async () => {
    const pages = await buildWith(miniData, {}, 'newsletter-cta-test');
    const { page, requests } = await runningPage({
      body: builtBody(pages.get('/test/sections/marketing/newsletter-cta/frames/capture-band')),
      routes: { [WAKEUP_ROUTE]: { json: {} }, [SUBSCRIBE]: { json: {} } },
    });
    const wait = { timeout: SPAWN_TIMEOUT };
    await page.waitForSelector('.newsletter-form[data-form-state="ready"]', wait);

    await page.type('.newsletter-form [name="email"]', 'ada@brand.test');
    await page.$eval('.newsletter-form [type="submit"]', ($button) => $button.click());

    const $notice = await page.waitForSelector('.alert', wait);
    assert.strictEqual(await $notice.evaluate((element) => element.textContent), 'Thanks for subscribing!');
    // No site key, so no token: the backend decides
    assert.deepStrictEqual(requests(SUBSCRIBE).map(({ body }) => body), [{ email: 'ada@brand.test', source: 'newsletter-cta', 'g-recaptcha-response': '' }]);
  });
});
