/**
 * A case's own admin calendar: the page's real markup in a real Chrome page and
 * its own modules over it (test/lib/page/calendar.js), on campaigns the case hands
 * in. Firestore, which the page reads them from, is a cloud.
 */
const path = require('node:path');
const { PAGE_CONFIG } = require('@omega.js/web/test');
const { adminMarkup } = require('./admin-markup.js');
const { brandPage } = require('./brand-page.js');

const CALENDAR_PAGE = path.join(__dirname, 'page', 'calendar.js');

/**
 * Open the page.
 * @param {object} [options]
 * @param {object[]} [options.campaigns]
 * @param {Object<string, object|Function>} [options.routes]
 * @param {string} [options.html] - the page's markup, the layout's own by default
 * @returns {Promise<object>} what `casePage` hands back
 */
async function calendarPage({ campaigns = [], routes, html = adminMarkup('calendar/index') } = {}) {
  const page = await brandPage({
    url: 'https://brand.test/admin/calendar', html, routes, modules: { calendar: CALENDAR_PAGE }, config: PAGE_CONFIG,
  });
  await page.call(({ calendar }, seeded) => { calendar.boot(seeded); }, campaigns);

  return page;
}

module.exports = { calendarPage };
