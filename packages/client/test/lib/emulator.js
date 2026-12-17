/**
 * A suite file's real Firebase, from devkit's emulators, bound to a client page: the
 * client config on their ports, and a page whose SDK calls devkit's routes hand on to
 * them. A call to any other address still fails the case. Each case takes accounts of its own.
 */
const firebaseEmulator = require('@omega.js/devkit/test/firebase-emulator');
const { clientPage, PAGE_CONFIG } = require('./door.js');

// A brand's rules for its accounts: a signed-in user reads its own document. The one
// account whose address opens with `refused` is denied its own, as a brand's rules can.
const RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /users/{uid} { allow read: if request.auth.uid == uid && !request.auth.token.email.matches('refused.*'); }
    match /notifications/{token} { allow read, write: if request.auth.uid != null; }
  }
}`;

/**
 * Start the emulators of one suite file.
 * @param {string} name - The suite's own name, its project's `demo-omega-client-<name>`.
 * @returns {Promise<object>} devkit's handle, with `config` (devkit's emulator config over the quiet page config),
 *   `account` (also takes `refused`: the rules deny its document) and `page`.
 */
async function startFirebase(name) {
  const firebase = await firebaseEmulator.startFirebase({ projectId: `demo-omega-client-${name}`, prefix: `omega-client-${name}-`, rules: RULES });
  const config = { ...PAGE_CONFIG, ...firebase.config };
  let refused = 0;

  return {
    ...firebase,
    config,
    account: ({ refused: denied = false, ...fields } = {}) => {
      if (!denied) return firebase.account(fields);
      refused += 1;
      return firebase.account({ email: `refused-${refused}@brand.test`, ...fields });
    },
    /** A page booted on these emulators; a route the case names takes that call's place. */
    page: ({ routes = {}, ...options } = {}) => clientPage({ config, ...options, routes: { ...firebase.routes, ...routes } }),
  };
}

module.exports = { startFirebase };
