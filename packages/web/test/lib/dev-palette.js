/**
 * The dev palette on a development page, for its suites: the real client and the
 * real Firebase SDK on the dev stack's addresses, the backend emulator's and the
 * auth emulator's answers on the routes.
 */
const path = require('node:path');
const { casePage, PAGE_CONFIG } = require('@omega.js/web/test');
const { CORE_DIR } = require('./web-target.js');
const { googleAuth, EMULATED_AUTH, DEV_PORTS, CLOUD } = require('./google-auth.js');

const ROSTER = 'GET /omega/test/roster';
const RESET = 'POST /omega/test/reset-account';

const MODULES = {
  palette: path.join(CORE_DIR, 'js', 'core', 'dev-palette.js'),
  core: path.join(CORE_DIR, 'js', 'core', 'dev-palette-core.js'),
  sections: path.join(CORE_DIR, 'js', 'core', 'dev-sections.js'),
  visit: path.join(__dirname, 'page', 'auth.js'),
  panel: path.join(__dirname, 'page', 'palette.js'),
};

/**
 * Open a development page with its client booted, the palette not yet on it.
 * @param {object} [options.config] - The brand's own facts, over the page's.
 * @param {string} [options.pathname]
 * @param {object|Function} options.roster - The roster route's answer.
 * @param {boolean} [options.auth] - Whether the site has Firebase; off, nothing but the page writes its storage.
 * @param {string} [options.signedInAs] - The address of the account signed in before the palette boots.
 * @param {object} [options.storage] - What the client's storage holds at that moment.
 * @param {Object<string, object>} [options.routes]
 * @returns {Promise<object>} The page, with `bootClient(visitor)` for a load after the first.
 */
async function devPage({ config = {}, pathname = '/', roster, auth = true, signedInAs = null, storage = null, routes = {} }) {
  const page = await casePage({
    url: `https://localhost:4000${pathname}`,
    routes: { ...googleAuth({}, EMULATED_AUTH), [ROSTER]: roster, [RESET]: { json: {} }, ...routes },
  });

  const bootClient = async (visitor) => {
    await page.load(MODULES);
    await page.call(({ visit }, settings, who) => visit.boot(settings, who), {
      ...PAGE_CONFIG, environment: 'development', dev: { ports: DEV_PORTS }, ...(auth ? { cloud: CLOUD } : {}), ...config,
    }, visitor);
  };

  await bootClient({ email: signedInAs });
  if (storage) await page.call(({ omega }, blob) => { omega.storage.set('', blob); }, storage);

  return { ...page, bootClient };
}

module.exports = { devPage, ROSTER, RESET };
