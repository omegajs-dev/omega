/**
 * A case's own account page: the real markup of the sections it is about in a
 * real Chrome page, the real client initialized over it, and the section
 * modules it names loaded beside `account` (test/lib/page/account.js), which
 * builds the signed-in `User` there. The backend's answers are the case's routes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountSection, connectionCards } = require('./account-markup.js');
const { brandPage } = require('./brand-page.js');
const { CORE_DIR } = require('./web-target.js');

const SECTIONS_DIR = path.join(CORE_DIR, 'js', 'pages', 'dashboard', 'account', 'sections');
const ACCOUNT_URL = 'https://brand.test/dashboard/account';

// The one section module's file, by its name: `sectionModule('billing')`.
const sectionModule = (name) => path.join(SECTIONS_DIR, `${name}.js`);

/**
 * Open the page.
 * @param {object} options
 * @param {string} options.html - the markup, from account-markup.js
 * @param {Object<string, string>} options.modules - name to file, as `load` takes them
 * @param {string} [options.url] - the address, for a case about the query or the hash
 * @param {Object<string, object|Function>} [options.routes] - the backend's answers
 * @param {object} [options.config] - client config beside the quiet one
 * @param {string} [options.timeZone] - the visitor's zone, an IANA name
 * @returns {Promise<object>} what `casePage` hands back
 */
function accountPage({ html, modules, url = ACCOUNT_URL, routes = {}, config = {}, timeZone }) {
  return brandPage({
    url,
    html,
    routes,
    timeZone,
    modules: { account: path.join(__dirname, 'page', 'account.js'), ...modules },
    config: { ...PAGE_CONFIG, ...config },
  });
}

/**
 * The security section's ACTIVE SESSIONS list for one account, once the
 * sessions answer is in (the list is written behind it).
 * @param {object} t - the case's context
 * @param {object} activity - the account's own, its current session
 * @param {object} [sessions] - the other sessions the route answers, by id
 * @returns {Promise<Array<{text: string, label: string, mark: string}>>} each row's words, device label and mark class
 */
async function sessionRows(t, activity, sessions = {}) {
  const { call } = await accountPage({
    html: await accountSection('security'),
    modules: { security: sectionModule('security') },
    routes: {
      'GET /omega/user/sessions': { json: sessions },
      // The Google sign-in method's logo, off the CDN
      '/assets/general/images/brands/color/google.svg': { abort: true },
    },
  });
  await call(({ account, security }, stored) => { security.loadData(account.userOf(stored)); }, { activity });

  let rows = [];
  await t.waitFor(async () => {
    rows = await call(() => [...document.querySelectorAll('#active-sessions-list > .py-3:has(strong)')].map(($row) => ({
      text: $row.textContent,
      label: $row.querySelector('strong').textContent,
      mark: $row.querySelector('i').className,
    })));
    assert.notDeepStrictEqual(rows, [], 'the list is written');
  }, { timeout: SPAWN_TIMEOUT });

  return rows;
}

/**
 * The connections section, loaded for one account over the cards the brand's
 * config renders.
 * @param {object} connections - the brand's resolved `connections` config
 * @param {object} [options]
 * @param {object} [options.stored] - the account's stored document
 * @param {Object<string, object|Function>} [options.routes]
 * @returns {Promise<object>} what `casePage` hands back
 */
async function connectionsPage(connections, { stored = {}, routes = {} } = {}) {
  const page = await accountPage({
    html: await connectionCards(connections),
    modules: { connections: sectionModule('connections') },
    routes,
  });
  await page.call(async ({ account, connections: section }, document, config) => {
    await section.init();
    await section.loadData(account.userOf(document), config);
  }, stored, connections);

  return page;
}

module.exports = { accountPage, connectionsPage, sessionRows, sectionModule, ACCOUNT_URL };
