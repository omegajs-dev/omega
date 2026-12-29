// lib/auth-helpers.js: which sign-out a page reports to background, and which it keeps to itself
// because background asked for it. The pages run the client's real instance on a session of their
// own, and one lane stands between them and background. Each case says when a sign-out ends and
// when an account lands, an order no browser gives on demand.

const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { describe, test, before, happensWithin, captureConsole, silenceConsole, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { stagedSession } = require('../../../dist/vendor/devkit/test/staged-session.js');

// Google's servers are behind the two calls of Firebase a page makes, so each acts on the staged session.
const FIREBASE_AUTH = `data:text/javascript,${encodeURIComponent(`
export const signInWithCustomToken = (session, token) => session.signIn(token);
export const signOut = (session) => session.signOut();
`)}`;
registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'firebase/auth'
    ? { url: FIREBASE_AUTH, shortCircuit: true }
    : nextResolve(specifier, context)),
});

const { Omega } = require('@omega.js/client');
const { setupAuthBroadcastListener, setupSignOutListener } = require('../../../dist/lib/auth-helpers.js');

const SIGN_OUT = 'omega:signOut';
const SIGN_IN = 'omega:signInWithToken';

/**
 * Background as its pages meet it: a sign-out one of them reports goes to every page.
 * @param {object} t - The case; the console is quiet until it ends.
 * @returns {{heard: string[], sent: string[], send: Function, messenger: object}} `heard` and `sent` are the commands
 *   it was told and has sent, `send()` settles once each page has carried its command out.
 */
function openBackground(t) {
  silenceConsole(t);
  const [heard, sent, handlers] = [[], [], []];

  function send(command, payload) {
    sent.push(command);
    return Promise.all(handlers.map((handler) => handler({ command, payload })));
  }

  const messenger = {
    onMessage: (handler) => { handlers.push(handler); },
    async send({ command }) {
      heard.push(command);
      await send(SIGN_OUT);
    },
  };

  return { heard, sent, send, messenger };
}

const person = (uid) => (uid ? { uid, email: `${uid}@brand.test` } : null);

/**
 * A page of the extension, its two listeners up before Firebase says who is signed in.
 * @param {object} background - What `openBackground` answered.
 * @param {string|null} uid - Whose session it opens on, null for nobody's.
 * @param {object} [options] - `signOut` runs where Firebase is about to end the session: a case holds it there, or has
 *   it fail. `restoring`: Firebase still brings the session back, until `restored()`.
 * @returns {{shows: Function, land: Function, arrive: Function, restored: Function, end: Function}} `shows()` is the uid of the
 *   account it holds; `land(document)` lands the account of who is signed in, or a change of it; `arrive(uid)` signs
 *   somebody in with no word of background's, their account not landed yet, and `end()` ends the session by itself.
 */
function openPage(background, uid, { signOut = async () => {}, restoring = false } = {}) {
  const omega = new Omega();
  let read = null;

  function arrive(who) {
    session.currentUser = person(who);
    omega.auth._handleAuthStateChange(session.currentUser);
  }

  function land(document = {}) {
    read({ metadata: { fromCache: false }, exists: () => true, data: () => document });
  }

  const session = Object.assign(stagedSession(person(uid), { restoring }), {
    // Firebase signs nobody in before it knows whose session it had
    async signIn(token) {
      await session.authStateReady();
      arrive(token);
      land();
      return { user: session.currentUser };
    },
    // Firebase tells of nobody before its sign-out settles
    async signOut() {
      await signOut();
      arrive(null);
    },
  });

  Object.assign(omega, {
    _firebaseApp: {},
    _firebaseAuth: session,
    firestore: { doc: () => ({ onSnapshot: (next) => { read = next; return () => {}; } }) },
    messenger: background.messenger,
  });
  setupAuthBroadcastListener(omega);
  setupSignOutListener(omega);
  if (!restoring) arrive(uid);

  function restored() {
    session.restored();
    arrive(uid);
  }

  return { shows: () => omega.auth.user.uid, land, arrive, restored, end: () => arrive(null) };
}

/** A page that shows <uid>. */
function signedInPage(background, uid, options) {
  const page = openPage(background, uid, options);
  page.land();
  return page;
}

/** A sign-out that stops where Firebase ends the session: `asked` settles once it is there, and `end()` lets it go on. */
function heldSignOut() {
  const [asked, ended] = [Promise.withResolvers(), Promise.withResolvers()];
  return {
    asked: asked.promise,
    end: ended.resolve,
    signOut() {
      asked.resolve();
      return ended.promise;
    },
  };
}

/** A page background has signed out, whose account landed while its sign-out still ran. */
async function leftWhileLanding(t) {
  const background = openBackground(t);
  const out = heldSignOut();
  const page = openPage(background, 'ada', out);
  const left = background.send(SIGN_OUT);
  await out.asked;

  page.land();
  assert.strictEqual(page.shows(), 'ada', 'the account landed before the session ended');
  out.end();
  await left;

  return { background, page };
}

/** Let every step already due run: what a message sets off on a page before the next one comes. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

describe('auth-helpers: the sign-out of a page', () => {
  // A page loads Firebase once, and no case waits for that
  before(() => import(FIREBASE_AUTH));

  test('a page whose account lands while it signs out on background\'s word reports no sign-out', async (t) => {
    const { background, page } = await leftWhileLanding(t);

    assert.strictEqual(page.shows(), null);
    assert.deepStrictEqual(background.heard, []);
  });

  test('a page whose account landed while it signed out reports the end of its next session once', async (t) => {
    const { background, page } = await leftWhileLanding(t);
    await background.send(SIGN_IN, { token: 'bob' });
    assert.strictEqual(page.shows(), 'bob');

    page.end();

    assert.deepStrictEqual(background.heard, [SIGN_OUT]);
  });

  // It showed nobody before the sign-out and after it, so it heard of none.
  test('a page that showed nobody when background signed it out reports the end of a later session once', async (t) => {
    const background = openBackground(t);
    const page = openPage(background, null);
    page.arrive('ada');
    await background.send(SIGN_OUT);

    page.arrive('bob');
    page.land();
    assert.strictEqual(page.shows(), 'bob');
    page.end();

    assert.deepStrictEqual(background.heard, [SIGN_OUT]);
  });

  test('a token of background\'s that comes while the page still signs out leaves its person signed in, and no sign-out is reported', async (t) => {
    const background = openBackground(t);
    const out = heldSignOut();
    const page = signedInPage(background, 'ada', out);
    const left = background.send(SIGN_OUT);
    await out.asked;

    const came = background.send(SIGN_IN, { token: 'bob' });
    // A sign-in that waits for nothing has landed by then
    await happensWithin(t, () => assert.strictEqual(page.shows(), 'bob'), { timeout: 250, interval: 1 });
    out.end();
    await Promise.all([left, came]);

    assert.deepStrictEqual({ shows: page.shows(), heard: background.heard }, { shows: 'bob', heard: [] });
  });

  test('a token of background\'s that comes behind its sign-out while the page still restores its session leaves its person signed in', async (t) => {
    const background = openBackground(t);
    const page = openPage(background, 'ada', { restoring: true });
    const left = background.send(SIGN_OUT);
    await turn();
    const came = background.send(SIGN_IN, { token: 'bob' });
    await turn();

    page.restored();
    await Promise.all([left, came]);

    assert.deepStrictEqual({ shows: page.shows(), heard: background.heard }, { shows: 'bob', heard: [] });
  });

  test('a page with nobody signed in takes background\'s sign-out without an error line or a report, and the end of its next session is reported once', async (t) => {
    const background = openBackground(t);
    const lines = captureConsole(t, ['warn', 'error']);
    const page = openPage(background, null);

    await background.send(SIGN_OUT);
    assert.deepStrictEqual({ shows: page.shows(), heard: background.heard, lines }, { shows: null, heard: [], lines: [] });

    await background.send(SIGN_IN, { token: 'ada' });
    page.end();
    assert.deepStrictEqual(background.heard, [SIGN_OUT]);
  });

  test('a sign-out that fails keeps the page\'s person, says so in one error line and reports nothing, and the end of their session is reported once', async (t) => {
    const background = openBackground(t);
    const lines = captureConsole(t, ['error']);
    const page = signedInPage(background, 'ada', { signOut: async () => { throw new Error('boom'); } });

    await background.send(SIGN_OUT);

    assert.deepStrictEqual({ shows: page.shows(), heard: background.heard }, { shows: 'ada', heard: [] });
    // The client's own line stands beside it
    assert.strictEqual(lines.filter((line) => line.startsWith('[@omega.js/extension:') && line.includes('boom')).length, 1);

    page.end();
    assert.deepStrictEqual(background.heard, [SIGN_OUT]);
  });

  test('one sign-out of background\'s goes around two pages once, though an account lands on the first meanwhile', async (t) => {
    const background = openBackground(t);
    const out = heldSignOut();
    const first = signedInPage(background, 'ada', out);
    const second = signedInPage(background, 'ada');
    const left = background.send(SIGN_OUT);
    await out.asked;

    first.land({ notes: { created: 1 } });
    out.end();
    await left;

    assert.deepStrictEqual(
      { shown: [first.shows(), second.shows()], heard: background.heard, sent: background.sent },
      { shown: [null, null], heard: [], sent: [SIGN_OUT] },
    );
  });

  test('a session that ends by itself on one of two pages is reported once, and the other page follows', async (t) => {
    const background = openBackground(t);
    const first = signedInPage(background, 'ada');
    const second = signedInPage(background, 'ada');

    first.end();
    await t.waitFor(() => assert.strictEqual(second.shows(), null, 'the other page signs out'), { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(background.heard, [SIGN_OUT]);
  });
});
