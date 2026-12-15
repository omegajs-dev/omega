/**
 * One page load of the post-auth signup request, for the suites that read what
 * it sends and when: the real `sendUserSignupMetadata` (core/js/core/auth.js) in
 * a page of its own, the backend's answer on the route.
 */
const path = require('node:path');
const { PAGE_CONFIG } = require('@omega.js/web/test');
const { brandPage } = require('./brand-page.js');
const { CORE_DIR } = require('./web-target.js');

const SIGNUP = 'POST /omega/user/signup';

/**
 * Run it once to its end, every retry included.
 * @param {object} options
 * @param {object} [options.stored] - What the client's storage holds, path to value.
 * @param {Object<string, string>} [options.cookies]
 * @param {boolean} [options.processed] - The account document's `flags.signupProcessed`.
 * @param {string} [options.uid]
 * @param {object} [options.answer] - The route's.
 * @returns {Promise<{sent: object[], stored: object, again: Function}>} Each request the backend got, the storage left,
 *   and `again({ processed })`, the same page posting once more.
 */
async function postSignup({ stored = {}, cookies = {}, processed = false, uid = 'u1', answer = { json: { signedUp: true } } } = {}) {
  const { call, requests } = await brandPage({
    url: 'https://brand.test/pricing',
    cookies,
    routes: { [SIGNUP]: answer },
    modules: { auth: path.join(CORE_DIR, 'js', 'core', 'auth.js'), account: path.join(__dirname, 'page', 'account.js') },
  });
  // The storage is a returning visitor's, there before the client boots
  await call(async ({ omega }, config, blob) => {
    Object.entries(blob).forEach(([key, value]) => omega.storage.set(key, value));
    await omega.initialize(config);
  }, { ...PAGE_CONFIG, environment: 'production' }, stored);

  const post = async (state) => {
    const left = await call(async ({ auth, account, omega }, signupProcessed, id) => {
      await auth.sendUserSignupMetadata(omega, account.userOf({ flags: { signupProcessed } }, { uid: id }));
      return omega.storage.get();
    }, state.processed, uid);
    return { sent: requests(SIGNUP), stored: left };
  };

  return { ...await post({ processed }), again: post };
}

module.exports = { postSignup };
