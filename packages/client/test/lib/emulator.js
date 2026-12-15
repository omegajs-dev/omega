/**
 * A suite file's real Firebase: Auth and Firestore emulators of its own, the
 * accounts and documents its cases seed there, and the routes that carry a page's
 * SDK calls to them. A page's every request ends at its trap, so a route hands
 * the call on from Node and answers what came back; a call to any other address
 * still fails the case. Each case takes accounts of its own.
 */
const { startEmulator, onEmulator, send, ask, seed } = require('@omega.js/devkit/test/firebase-emulator');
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

const PASSWORD = 'a-test-password';

// The SDK's calls, each a route key. A case stages one by naming it in its own routes.
const TOKEN = 'POST /securetoken.googleapis.com/v1/token';
const LOOKUP = 'POST /identitytoolkit.googleapis.com/v1/accounts:lookup';
const SIGN_IN = 'POST /identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
const LISTEN = '/google.firestore.v1.Firestore/Listen/channel';
const WRITE = '/google.firestore.v1.Firestore/Write/channel';

// The response headers the SDK reads.
const KEPT_HEADERS = ['content-type', 'x-http-session-id', 'x-client-wire-protocol'];

/**
 * Whether a Firestore channel has sent whole messages, one at least more than a heartbeat
 * (`noop`). The channel stays open and a route answers whole, so that much ends the answer,
 * as a long poll does, and the SDK asks again. Each message is its length, a line end, its text.
 * @param {string} text - What it sent so far.
 * @returns {boolean}
 */
function hasMessage(text) {
  const messages = [];
  for (let rest = text; rest !== '';) {
    const [length] = rest.split('\n', 1);
    const message = rest.slice(length.length + 1, length.length + 1 + Number(length));
    if (!/^\d+$/.test(length) || message.length < Number(length)) return false;
    messages.push(...JSON.parse(message));
    rest = rest.slice(length.length + 1 + Number(length));
  }
  return messages.some(([, sent]) => sent[0] !== 'noop');
}

// One call of the page's, handed on to the emulator it was sent to.
async function handOn({ method, url, query, headers, body }) {
  const { host, 'content-length': length, 'accept-encoding': encoding, ...kept } = headers;
  const answer = await send(url, { method, headers: kept, body }, query.RID === 'rpc' ? hasMessage : undefined);
  return {
    status: answer.status,
    headers: Object.fromEntries(Object.entries(answer.headers).filter(([name]) => KEPT_HEADERS.includes(name))),
    body: answer.text,
  };
}

const HANDED_ON = {
  ...Object.fromEntries([TOKEN, LOOKUP, SIGN_IN, LISTEN, WRITE].map((key) => [key, handOn])),
  // How the SDK asks whether there is a network at all, once Firestore stops answering.
  'https://www.google.com/images/cleardot.gif': { abort: true },
};

/**
 * Start the emulators of one suite file.
 * @param {string} name - The suite's own name, its project's `demo-omega-client-<name>`.
 * @returns {Promise<{config: object, account: Function, seed: Function, disable: Function, remove: Function, page: Function, stop: Function}>}
 *   `config` boots a page's client on these emulators.
 */
async function startFirebase(name) {
  // The Auth emulator reads no project off a web key, so every case lives in the one it started on.
  const projectId = `demo-omega-client-${name}`;
  const emulator = await startEmulator({ projectId, prefix: `omega-client-${name}-` });
  const accountsUrl = `http://127.0.0.1:${emulator.authPort}/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts`;
  const documentsUrl = emulator.documentsUrl(projectId);

  try {
    await ask(`http://127.0.0.1:${emulator.firestorePort}/emulator/v1/projects/${projectId}:securityRules`, {
      method: 'PUT', body: { rules: { files: [{ name: 'firestore.rules', content: RULES }] } },
    });
  } catch (error) {
    // The suite gets no `stop` from a start that failed
    await emulator.stop();
    throw error;
  }

  const config = {
    ...PAGE_CONFIG,
    cloud: { config: { apiKey: 'test-key', projectId } },
    dev: { ports: { auth: emulator.authPort, firestore: emulator.firestorePort } },
  };
  let accounts = 0;

  return {
    config,
    /** Put a whole document in place. */
    seed: (docPath, data) => seed(documentsUrl, docPath, data),
    /**
     * Sign up an account of the case's own, with its document when `doc` is given.
     * @param {object} [options] - `doc`, `refused` (the rules deny its document), and the sign-up's own fields.
     * @returns {Promise<{uid: string, email: string, password: string}>}
     */
    async account({ doc, refused = false, ...fields } = {}) {
      accounts += 1;
      const email = `${refused ? 'refused' : 'user'}-${accounts}@brand.test`;
      const { localId: uid } = await ask(accountsUrl, { method: 'POST', body: { email, password: PASSWORD, emailVerified: true, ...fields } });
      if (doc) await seed(documentsUrl, `users/${uid}`, doc);
      return { uid, email, password: PASSWORD };
    },
    disable: (uid) => ask(`${accountsUrl}:update`, { method: 'POST', body: { localId: uid, disableUser: true } }),
    remove: (uid) => ask(`${accountsUrl}:delete`, { method: 'POST', body: { localId: uid } }),
    /** A page booted on these emulators; a route the case names takes that call's place. */
    page: ({ routes = {}, ...options } = {}) => clientPage({ config, ...options, routes: { ...HANDED_ON, ...routes } }),
    stop: emulator.stop,
  };
}

module.exports = { startFirebase, onEmulator, handOn, TOKEN, LOOKUP, LISTEN };
