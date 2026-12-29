/**
 * A suite file's real Firebase, from devkit's emulators, bound to a client page: the
 * client config on their ports, and a page whose SDK calls devkit's routes hand on to
 * them. A call to any other address still fails the case. Each case takes accounts of its own.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const firebaseEmulator = require('@omega.js/devkit/test/firebase-emulator');
const { settledDoc } = require('@omega.js/devkit/test/settled-doc');
const { clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('./door.js');

// A brand's rules for its accounts: a signed-in user reads its own document, but for one
// the brand refuses, now or later (`refuse`), as a brand's own rules can.
const RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    function isRefused(uid) {
      return exists(/databases/$(db)/documents/refusals/$(uid)) && get(/databases/$(db)/documents/refusals/$(uid)).data.refused;
    }
    match /users/{uid} { allow read: if request.auth.uid == uid && !isRefused(uid); }
    match /notifications/{token} { allow read, write: if request.auth.uid != null; }
    match /background-jobs/{id} { allow get: if resource == null || resource.data.owner == null || (request.auth != null && request.auth.uid == resource.data.owner); }
  }
}`;

// The one request the page sends for a signed-in person by itself.
const ACTIVITY = 'POST /omega/user/activity';

// What a page of the auth suites loads: page/auth.js, as `auth`.
const AUTH_MODULES = { auth: path.join(__dirname, 'page', 'auth.js') };

/**
 * Start the emulators of one suite file.
 * @param {string} name - The suite's own name, its project's `demo-omega-client-<name>`.
 * @returns {Promise<object>} devkit's handle, with `config` (devkit's emulator config over the quiet page config),
 *   `account` (its `doc` laid over a settled one, none at all when it is null; also takes `refused`: the rules
 *   deny its document), `refuse(uid, refused)`, which has them deny it from now on, or no more, and three pages:
 *   `page`, whose backend answers its own request that the person has agreed, `returning` and `restoring`.
 */
async function startFirebase(name) {
  const firebase = await firebaseEmulator.startFirebase({ projectId: `demo-omega-client-${name}`, prefix: `omega-client-${name}-`, rules: RULES });
  const config = { ...PAGE_CONFIG, ...firebase.config };
  const refuse = (uid, refused = true) => firebase.seed(`refusals/${uid}`, { refused });

  /** A page booted on these emulators; a route the case names takes that call's place. */
  const page = ({ routes = {}, ...options } = {}) => clientPage({
    config, ...options, routes: { ...firebase.routes, [ACTIVITY]: { json: { agreed: true } }, ...routes },
  });

  /** The document a visitor comes back to with <account>'s session saved, its client loaded and not booted; `modules` are beside `auth`. */
  async function returning(account, { modules, ...options } = {}) {
    const loaded = { ...AUTH_MODULES, ...modules };
    const opened = await page({ modules: loaded, ...options });
    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), account);
    await opened.page.reload();
    await opened.load(loaded);
    return opened;
  }

  return {
    ...firebase,
    config,
    refuse,
    async account({ refused = false, doc, ...fields } = {}) {
      const account = await firebase.account({ doc: doc === null ? undefined : settledDoc(doc), ...fields });
      if (refused) await refuse(account.uid);
      return account;
    },
    page,
    returning,
    /**
     * The same page, booted, while Firebase still restores the session: it asks the Auth server about it, whose
     * answer waits for `answer()`. `restoring()` settles once it has asked.
     */
    async restoring(t, account, { routes, ...options } = {}) {
      let held = Promise.resolve();
      const { promise, resolve: answer } = Promise.withResolvers();
      const opened = await returning(account, {
        ...options, routes: { ...routes, [firebaseEmulator.LOOKUP]: async (request) => { await held; return firebaseEmulator.handOn(request); } },
      });
      held = promise;
      const asked = opened.requests(firebaseEmulator.LOOKUP).length;
      await opened.call(async ({ omega }, given) => { await omega.initialize(given); }, options.config ?? config);
      await t.waitFor(() => assert.ok(opened.requests(firebaseEmulator.LOOKUP).length > asked, 'Firebase asks about the saved session'), { timeout: SPAWN_TIMEOUT });
      return { ...opened, answer };
    },
  };
}

/**
 * A page's connection to Firestore, which a case takes away and gives back. No emulator loses one on demand.
 * @returns {{route: Function, drop: Function, restore: Function}} `route` is what answers `LISTEN`: the emulator, or
 *   nobody while the connection is gone, a call that waits for its answer included.
 */
function connection() {
  const GONE = { abort: true };
  let dropped = Promise.withResolvers();
  let isDown = false;

  return {
    route: (request) => (isDown ? GONE : Promise.race([firebaseEmulator.handOn(request), dropped.promise])),
    drop() {
      isDown = true;
      dropped.resolve(GONE);
    },
    restore() {
      isDown = false;
      dropped = Promise.withResolvers();
    },
  };
}

/** Whose token a request's `authorization` or an answer carries, by uid, null for none. */
const uidOf = (token) => (token ? JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).user_id : null);

module.exports = { startFirebase, connection, uidOf, ACTIVITY, AUTH_MODULES };
