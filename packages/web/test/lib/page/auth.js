/**
 * The page half of the auth suites: the real client and the real Firebase SDK,
 * their sign-ins answered by the routes of lib/google-auth.js. `watched` is what
 * the page did with them: every recorder here passes its call on.
 */
import omega from '@omega.js/web/runtime';
import { answerAccount } from './recorders.js';

export const watched = {
  // Each place the page was sent, in order, an address rewritten in place left out.
  sentTo: [],
  // Each sign-out asked of the client, with the in-progress flag the listener reads.
  signOuts: [],
  // Each error handed to error reporting, with the address reporting would attach.
  reports: [],
  // What any console line said, an error's causes included.
  printed: [],
};

// The client's own, under the recorder the page's listener is counted by.
const { listen } = omega.auth;

// The page's auth listener's runs, one per state it was handed.
const runs = [];
let told = () => {};

// The backend's answer to each request asked, however it came.
const answers = [];

const textOf = (value) => {
  if (value instanceof Error) return `${value.stack} ${value.cause ? textOf(value.cause) : ''}`;
  try {
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  } catch (error) {
    return String(value);
  }
};

function watch() {
  navigation.addEventListener('navigate', ({ destination }) => {
    if (!destination.sameDocument) watched.sentTo.push(destination.url);
  });

  const { signOut } = omega.auth;
  omega.auth.listen = (options, onState) => listen.call(omega.auth, options, (state) => {
    runs.push(Promise.resolve(onState(state)));
    told();
  });
  omega.auth.signOut = () => {
    watched.signOuts.push({ flagged: window.__OMEGA_SIGNOUT_IN_PROGRESS === true });
    return signOut.call(omega.auth);
  };

  const { request } = omega;
  omega.request = (url, options) => {
    const answer = request.call(omega, url, options);
    answers.push(answer.catch(() => {}));
    return answer;
  };

  const { captureException } = omega.sentry;
  omega.sentry.captureException = (error, context) => {
    watched.reports.push({ message: error.message, cause: error.cause?.message ?? null, url: location.href });
    return captureException.call(omega.sentry, error, context);
  };

  ['log', 'info', 'warn', 'error', 'debug'].forEach((method) => {
    const print = console[method];
    console[method] = (...args) => {
      watched.printed.push(args.map(textOf).join(' '));
      print.apply(console, args);
    };
  });
}

/** Resolves once the client holds a landed state whose User is `wanted`. */
function landed(wanted) {
  return new Promise((resolve) => {
    const off = listen.call(omega.auth, {}, ({ user }) => {
      if (!wanted(user)) return;
      off();
      resolve();
    });
  });
}

// The document of the signed-in account now, and what tells the client that it changed.
let stored = {};
let changed = async () => {};

/**
 * Boot the client, its visitor signed in when `account` or `email` is given.
 * @param {object} config - The client's.
 * @param {object} [visitor]
 * @param {object} [visitor.account] - The signed-in account's stored document.
 * @param {string} [visitor.email] - The address to sign in on, instead of the routes' one account.
 * @param {boolean} [visitor.denied] - Whether the rules refuse the account's read.
 * @param {boolean} [visitor.unread] - Whether that read never comes back.
 * @param {boolean} [visitor.offline] - Whether the client reads for itself, on a page whose routes let nothing
 *   through to Firestore: the read fails, until `reconnect()`.
 * @returns {Promise<void>}
 */
export async function boot(config, { account = null, email = null, denied = false, unread = false, offline = false } = {}) {
  stored = account ?? {};
  if (!offline) {
    changed = answerAccount(async () => {
      if (unread) await new Promise(() => {});
      if (denied) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      return stored;
    });
  }

  await omega.initialize(config);
  if (account || email) await signIn(email);

  watch();
}

/** Change the signed-in account's document somewhere else, as the backend does: the open page hears of it. */
export async function change(document) {
  stored = document;
  await changed();
}

/** Give a page that was `offline` its connection back: it reads the account again, and is answered <document>. */
export async function reconnect(document) {
  stored = document;
  changed = answerAccount(async () => stored);
  await omega.auth.reload();
}

/** Sign the visitor in, on `email` when it is given, and wait for the client to hold the account. */
export async function signIn(email) {
  if (!email) {
    await Promise.all([omega.auth.signInWithCustomToken('custom-token'), landed((user) => user.authenticated)]);
    return;
  }
  await Promise.all([omega.auth.signInWithEmailAndPassword(email, 'password'), landed((user) => user.email === email)]);
}

/** Sign the visitor out, and wait for the client to hold nobody. */
export async function signOut() {
  await Promise.all([omega.auth.signOut(), landed((user) => !user.authenticated)]);
}

/** Wait until the page's auth listener has been handed `count` states in all and finished with each. */
export async function heard(count) {
  // Never a timer: a page whose clock is paused waits here too.
  while (runs.length < count) await new Promise((resolve) => { told = resolve; });
  await Promise.all(runs);
}

/** Wait until the client holds nobody, and the page's auth listener has finished with each state it was handed. */
export async function left() {
  await landed((user) => !user.authenticated);
  await heard(runs.length);
}

/** Wait until every request asked of the backend so far has its answer. */
export async function answered() {
  await Promise.all(answers);
}

/** The notifications on screen, each with its kind. */
export function notifications() {
  return [...document.querySelectorAll('body > .alert')].map(($alert) => ({
    message: $alert.textContent,
    danger: $alert.classList.contains('alert-danger'),
  }));
}
