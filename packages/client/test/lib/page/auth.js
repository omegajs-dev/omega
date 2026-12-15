/**
 * What the auth suites run inside their page, over its real `omega`: signing in,
 * recording what a listener hears, and holding a read that stays real.
 */
import { User } from '@omega.js/account';
import { until } from './watch.js';

export { turn, until, callsOf } from './watch.js';

/** Sign <account> in, up to the state it lands. */
export async function signIn(omega, { email, password }) {
  await omega.auth.signInWithEmailAndPassword(email, password);
  await until(() => omega.auth.user.email === email);
}

/** Every state one listener hears from now on, in order. */
export function record(omega, options) {
  const states = [];
  omega.auth.listen(options, (state) => states.push(state));
  return states;
}

/** A state as plain JSON, beside whether it and its User are the ones `omega.auth` holds. */
export const told = (omega, state) => ({
  isUser: state.user instanceof User,
  held: state === omega.auth.state && state.user === omega.auth.user,
  denied: state.denied,
  authenticated: state.user.authenticated,
  uid: state.user.uid,
  email: state.user.email,
  plan: state.user.plan,
  active: state.user.active,
});

/**
 * Hold every account read from now on until `release()`: a slow answer, which an
 * emulator gives nobody on demand. The read itself is then made for real.
 * @returns {{count: () => number, release: (index?: number) => void}} `release` lets one read go, or all.
 */
export function holdReads(omega) {
  const gates = [];
  const real = omega.auth._getAccountData;
  omega.auth._getAccountData = async (uid) => {
    await new Promise((resolve) => gates.push(resolve));
    return real.call(omega.auth, uid);
  };
  return {
    count: () => gates.length,
    release: (index) => (index === undefined ? gates : [gates[index]]).forEach((open) => open()),
  };
}
