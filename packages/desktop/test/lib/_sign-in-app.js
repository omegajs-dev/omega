/**
 * The running app of an in-app case, with the two ends of a sign-in that lie past this machine stood
 * in: the browser it opens, and Google's answer to a token. All between them is the app's own, its
 * storage and its local server included. `withSignIn` hands the case the app as devkit's sign-in
 * trips take one, and puts everything back.
 */

const http = require('node:http');
const { REFUSED_TOKEN } = require('../../dist/vendor/devkit/test/sign-in-trips.js');
const { stagedSession } = require('../../dist/vendor/devkit/test/staged-session.js');
const { notePrinted } = require('./_printed-during.js');

// Where the brand's website stands for a case: nothing serves it, since no browser opens.
const SITE = 'https://website.invalid';

const REFUSAL = 'Firebase: Error (auth/invalid-custom-token).';

// A person as Firebase holds them.
const person = (uid) => ({
  uid, email: `${uid}@brand.test`, displayName: null, photoURL: null, emailVerified: true, providerData: [], getIdToken: async () => 'an-id-token',
});

/**
 * A browser's GET.
 * @param {string|URL} address
 * @returns {Promise<{status: number, body: string}>}
 */
function get(address) {
  return new Promise((resolve, reject) => {
    http.get(address, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    }).on('error', reject);
  });
}

/**
 * Run `fn` with the app ready for a sign-in that nothing was started of yet.
 * @param {{omega: object, waitFor: Function}} handed - What `inApp` hands its cases.
 * @param {function(object): Promise<*>} fn - Handed the app: what `playTrip` takes, and `opened`, every address
 *   the app opened, and `link(answer)`, an answer as the brand's own link.
 * @returns {Promise<*>} What `fn` answers.
 */
async function withSignIn({ omega, waitFor }, fn) {
  const { shell } = require('electron');
  const { auth, config, storage } = omega;
  const { finishSignIn, _firebaseAuth, _firebaseModule } = auth;
  const own = { openExternal: shell.openExternal, dev: config.dev };
  const [opened, tokens, judged] = [[], [], []];
  const printed = notePrinted();
  const comesTo = `${config.brand.id}://auth/token`;
  const link = (answer) => `${comesTo}${new URL(answer).search}`;
  let restarted = false;

  const session = stagedSession(null);
  const stageFirebase = () => {
    auth._firebaseAuth = session;
    auth._firebaseModule = {
      async signInWithCustomToken(firebaseAuth, token) {
        if (token === REFUSED_TOKEN) throw new Error(REFUSAL);
        tokens.push(token);
        // Named by their number: the log names who signed in, and may not hold the token
        session.currentUser = person(`uid-${tokens.length}`);
        return { user: session.currentUser };
      },
      async signOut() { session.currentUser = null; },
    };
  };

  shell.openExternal = async (address) => { opened.push(address); };
  config.dev = { origin: SITE };
  stageFirebase();
  storage.delete('signIn');
  // Passed on: a case waits for the app's own word on an address
  auth.finishSignIn = (...args) => {
    const answered = finishSignIn.apply(auth, args);
    judged.push(answered);
    return answered;
  };

  try {
    return await fn({
      site: SITE,
      comesTo,
      refusal: REFUSAL,
      opened,
      link,
      async press({ ago = 0 } = {}) {
        const { now } = Date;
        Date.now = () => now() - ago;
        try { await auth.signIn(); } finally { Date.now = now; }
        return opened.at(-1);
      },
      // An app that was closed has no server up, so what comes back opens it by its link
      async bring(address) {
        const before = judged.length;
        const isServed = address.startsWith('http:') && !restarted;
        const answer = isServed ? await get(address) : omega.deepLink.dispatch(address.startsWith('http:') ? link(address) : address);
        await waitFor(() => judged.length > before);
        await Promise.all(judged);
        return answer;
      },
      async restart() {
        auth._initialized = false;
        await auth.initialize(omega);
        stageFirebase();
        restarted = true;
      },
      signOut: () => auth.signOut(),
      signedIn: () => tokens.slice(),
      lines: () => printed.text().split('\n'),
    });
  } finally {
    printed.stop();
    storage.delete('signIn');
    shell.openExternal = own.openExternal;
    Object.assign(auth, { finishSignIn, _firebaseAuth, _firebaseModule });
    // The next case finds nobody signed in, as this one did
    await auth.begin(null)({ document: {} });
    if (own.dev === undefined) delete config.dev; else config.dev = own.dev;
  }
}

module.exports = { withSignIn, get, SITE };
