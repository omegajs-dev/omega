/**
 * One of the admin pages on a suite's own Firestore and Auth emulators, under the framework's real
 * rules: the REAL page module over the real client, started once an admin is signed in on it.
 */
const path = require('node:path');
const { settledDoc } = require('../../dist/vendor/devkit/test/settled-doc.js');
const { PAGE_CONFIG } = require('@omega.js/web/test');
const { brandPage } = require('./brand-page.js');
const { CORE_DIR } = require('./web-target.js');

// An admin's record.
const ADMIN = settledDoc({ roles: { admin: true } });

// A page by its name below /admin, '' the dashboard: its module, and its address.
const adminModule = (page) => path.join(CORE_DIR, 'js', 'pages', 'admin', page, 'index.js');
const adminUrl = (page) => `https://brand.test/admin${page && `/${page}`}`;

/**
 * @param {object} firebase - What `startFirebase` answered.
 * @param {string} page - Its name.
 * @param {object} options - What `brandPage` takes: `html`, and `modules` and `routes` over the page's own.
 * @returns {Promise<object>} The page, with `admin`, their account, and `nextSignsIn()`: another admin does, over whoever
 *   is on the page.
 */
async function adminPage(firebase, page, { modules, routes, ...options }) {
  const opened = await brandPage({
    url: adminUrl(page),
    modules: { page: adminModule(page), ...modules },
    routes: { ...firebase.routes, ...routes },
    config: { ...PAGE_CONFIG, ...firebase.config },
    ...options,
  });
  const { call } = opened;

  // A new admin's account, signed in on the page once the page holds them
  async function signIn() {
    const admin = await firebase.account({ doc: ADMIN });
    await call(async ({ omega }, { uid, email, password }) => {
      await omega.auth.signInWithEmailAndPassword(email, password);
      await new Promise((resolve) => { omega.auth.listen(({ user }) => { if (user.uid === uid) resolve(); }); });
    }, admin);
    return admin;
  }

  const admin = await signIn();
  await call(async ({ page: { default: start } }) => { await start(); });

  return { ...opened, admin, nextSignsIn: signIn };
}

module.exports = { adminPage, adminModule, adminUrl, ADMIN };
