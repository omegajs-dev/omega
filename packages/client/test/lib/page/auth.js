/**
 * What the auth suites run inside their page, over its real `omega`: signing in,
 * recording what a listener hears, and watching or holding what the account's own
 * listener on the record reads, each read still a real one.
 */
import { User } from '@omega.js/account';
import { turn, until } from './watch.js';

export { turn, until, callsOf } from './watch.js';

/** Sign <account> in, up to the state it lands. */
export async function signIn(omega, { email, password }) {
  await omega.auth.signInWithEmailAndPassword(email, password);
  await until(() => omega.auth.user.email === email);
}

/**
 * Renew the token of the person signed in, which has Firestore ask the rules again. The Auth
 * emulator dates a token in whole seconds: one renewed within its own second is the same token,
 * and tells Firestore nothing.
 */
export async function renewToken(omega) {
  const { currentUser } = omega.firebaseAuth;
  const before = await currentUser.getIdToken();
  while (await currentUser.getIdToken(true) === before) await turn();
}

/** Every state one listener hears from now on, in order. */
export function record(omega, options = {}) {
  const states = [];
  omega.auth.listen(options, (state) => states.push(state));
  return states;
}

/** A state as plain JSON, beside whether it and its User are the ones `omega.auth` holds. */
export const told = (omega, state) => ({
  isUser: state.user instanceof User,
  held: state === omega.auth.state && state.user === omega.auth.user,
  denied: state.denied,
  stale: state.stale,
  authenticated: state.user.authenticated,
  uid: state.user.uid,
  email: state.user.email,
  plan: state.user.plan,
  active: state.user.active,
});

/** What the browser keeps of the person for the next page, as that page finds it. */
export const saved = () => JSON.parse(localStorage.getItem('_manager')).auth;

/** Put <pass> between each listener on a record from now on and what lands its reads: it answers what is handed each read. */
function between(omega, pass) {
  const follow = omega.auth._followAccount;
  omega.auth._followAccount = (uid, land) => follow.call(omega.auth, uid, pass(land));
}

/** Each read of a record from now on, in the order they land. */
export function readsOf(omega) {
  const reads = [];
  between(omega, (land) => (read) => {
    reads.push(read);
    return land(read);
  });
  return reads;
}

/**
 * Hold what each listener on a record reads from now on until `release()`: a slow answer,
 * which an emulator gives nobody on demand. One that is held lands even when its listener
 * has ended since, as an answer already on its way does.
 * @returns {{count: () => number, release: (index?: number) => void}} `count` is how many listeners have
 *   their first answer; `release` lets go of what one of them read, by its place among all, or of everything.
 */
export function holdReads(omega) {
  const gates = [];
  between(omega, (land) => {
    const gate = { isOpen: false, held: [] };
    gate.open = () => {
      gate.isOpen = true;
      gate.held.forEach((read) => land(read));
    };
    gates.push(gate);
    return (read) => {
      if (gate.isOpen) return land(read);
      gate.held.push(read);
    };
  });

  return {
    count: () => gates.filter(({ held }) => held.length > 0).length,
    release: (index) => (index === undefined ? gates : [gates[index]]).forEach(({ open }) => open()),
  };
}
