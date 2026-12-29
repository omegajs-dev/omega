// The failed-delete backstop for a reversed accidental signup: when the .delete()
// in reverseAccidentalSignup (oauth.js) fails, the account survives live, with no
// consent record.
//
// NEVER infer an orphan from the account: every account is empty and consent-less
// for the seconds after a signup. Only the browser that failed the delete knows,
// so it is recorded here, per uid, and read back at auth-ready on a later visit.

// Libraries
import omega from '@omega.js/web/runtime';
import { isSomebodyElse } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';

const logger = createLogger('auth:orphan');

// Transient state, like the ticks of a sign-up (libs/auth/terms.js). No TTL: the
// orphan it names lives until a delete lands, and a marker for a uid nobody signs
// into again is inert. The client's storage module wraps every browser access
// itself, so private mode needs no guard here.
const ORPHAN_MARKER = 'temporary.orphanedAccount';

/**
 * Record that this account outlived its reversal.
 *
 * @param {string} uid - the auth uid whose delete failed
 */
export function markOrphanedAccount(uid) {
  if (!uid) {
    return;
  }

  omega.storage.set(`${ORPHAN_MARKER}.${uid}`, Date.now());
}

/**
 * Drop every orphan marker this browser holds.
 *
 * Called when a signup captures consent (libs/auth/forms.js), BEFORE the
 * Firebase call: somebody agreeing to the terms for the account they are about
 * to sign into is exactly the person the retry below must never delete, and at
 * that moment there is no uid yet to be precise about. A marker cleared for the
 * wrong account only costs a cleanup that Sentry already recorded.
 */
export function clearOrphanMarkers() {
  omega.storage.remove(ORPHAN_MARKER);
}

// The cleanup that runs for a uid: the page guard and a sign-in page can both ask about one
// person, and both hear its one answer
const running = new Map();

/**
 * Retry the reversal for a marked account, at auth-ready on a later visit.
 *
 * @param {object} state - the auth state (`user`, `stale`) from omega.auth.listen
 * @returns {Promise<boolean>} true when the user was handled (deleted, or signed out
 *   because the delete failed again) and the caller is done with them
 */
export function retryOrphanCleanup(state) {
  const { uid } = state.user;

  if (!running.has(uid)) {
    running.set(uid, cleanUp(state).finally(() => running.delete(uid)));
  }

  return running.get(uid);
}

/**
 * Delete an account, and end its session alone. Firebase's delete() ends with a sign-out of
 * whoever is there by then, so one of somebody else is refused while it runs.
 * @param {object} account - Firebase's own user, signed in or just followed by somebody else
 * @returns {Promise<void>} settles once the account is gone; rejects when it is not
 */
export async function deleteOnly(account) {
  const { getAuth, beforeAuthStateChanged } = await import('@firebase/auth');
  const auth = getAuth();
  const letGo = beforeAuthStateChanged(auth, (next) => {
    if (!next && auth.currentUser?.uid !== account.uid) {
      throw new Error('Somebody else is signed in');
    }
  });

  try {
    await account.delete();
  } catch (error) {
    // The refusal above, which comes only once the account is gone
    if (error.code !== 'auth/login-blocked') {
      throw error;
    }
  } finally {
    letGo();
  }
}

async function cleanUp({ user, stale }) {
  const { uid } = user;
  const key = `${ORPHAN_MARKER}.${uid}`;

  // An account that could not be read looks like one that never agreed: the marker waits
  // for one that was
  if (!uid || stale || !omega.storage.get(key, null)) {
    return false;
  }

  let hasAgreed;

  try {
    hasAgreed = user.agreed || await omega.auth.settleTerms();
  } catch (error) {
    logger.warn('No answer about the terms, so nothing is deleted:', error.message);

    return false;
  }

  // The listener's user is the client's own projection, which carries no
  // delete(): only the SDK's currentUser can delete itself, and only while it
  // still IS the marked account.
  const { getAuth, signOut } = await import('@firebase/auth');
  const auth = getAuth();
  const account = auth.currentUser;

  if (account?.uid !== uid) {
    return false;
  }

  // The one hard invariant: an account that agreed to the terms is somebody's real one,
  // whatever this browser remembers. They signed up for real since, on another device say.
  // Drop the marker and never touch them again.
  if (hasAgreed) {
    logger.log('Dropping the orphan marker: the account agreed to the terms');
    omega.storage.remove(key);

    return false;
  }

  try {
    await deleteOnly(account);
    omega.storage.remove(key);
    logger.warn('Deleted an orphaned account on return: the reversal at signin never landed');
  } catch (e) {
    // Failed twice: the orphan does not stay signed in. The marker HOLDS, so the next visit
    // tries again.
    logger.error('Failed to delete the orphaned account again:', e);
    omega.sentry.captureException(new Error('Failed to delete an orphaned account on return', { cause: e }));

    // Firebase holds the next person a moment before the page does
    if (auth.currentUser?.uid === uid) {
      await signOut(auth);
    }
  }

  // Whoever has signed in since stays, and the words below are not for them
  if (await isSomebodyElse(uid)) {
    return true;
  }

  // Both paths leave the person signed out mid-page, so the page says why
  omega.utilities.showNotification(
    `This account hasn't completed setup. Please sign up first.`,
    { type: 'danger', timeout: 8000 }
  );

  return true;
}
