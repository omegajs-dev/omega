/**
 * A case's own admin calendar: the page's real markup in a real Chrome page and
 * its own modules over it (test/lib/page/calendar.js), on campaigns the case hands
 * in. Firestore, which the page reads them from, is a cloud.
 */
const fs = require('node:fs');
const path = require('node:path');
const { PAGE_CONFIG } = require('@omega.js/web/test');
const { brandPage } = require('./brand-page.js');
const { CORE_DIR } = require('./web-target.js');

const LAYOUT = path.join(CORE_DIR, '_layouts', 'blueprint', 'admin', 'calendar', 'index.html');
const CALENDAR_PAGE = path.join(__dirname, 'page', 'calendar.js');

/** The layout's own markup, which holds no Liquid below its frontmatter. */
const markup = () => fs.readFileSync(LAYOUT, 'utf8').split(/^---$/m).slice(2).join('---');

/**
 * Open the page.
 * @param {object} [options]
 * @param {object[]} [options.campaigns]
 * @param {Object<string, object|Function>} [options.routes]
 * @param {string} [options.html] - the page's markup, the layout's own by default
 * @returns {Promise<object>} what `casePage` hands back
 */
async function calendarPage({ campaigns = [], routes, html = markup() } = {}) {
  const page = await brandPage({
    url: 'https://brand.test/admin/calendar', html, routes, modules: { calendar: CALENDAR_PAGE }, config: PAGE_CONFIG,
  });
  await page.call(({ calendar }, seeded) => { calendar.boot(seeded); }, campaigns);

  return page;
}

module.exports = { calendarPage, markup };
