// Auth helpers of the page contexts (src/page-context.js): popup, options, sidepanel, page
//
// Architecture:
// - Background.js is the SOURCE OF TRUTH for authentication
// - On context load, contexts wait for @omega.js/client auth to settle, then ask background if in sync
// - Each change of the account a context follows goes to background the same way
// - If out of sync, background provides a fresh custom token (fetched from server)
// - Every auth message rides the context's messenger (lib/messaging.js), the one lane between contexts

import { identityOf } from '@omega.js/account/profile';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import { sitePage } from '@omega.js/client/modules/site-page.js';
import { createLogger } from './logger-lite.js';

// The auth sub-modules of the identity tag: these lines are about auth, not
// about whichever surface (popup/options/sidepanel/page) called in.
const syncLogger = createLogger('auth:sync');
const broadcastLogger = createLogger('auth:broadcast');

// What each page asked background last, `{ user }`, by the page's instance. An answer counts
// only while its question stands here: a newer one, a broadcast or a sign-out takes it away.
const told = new WeakMap();

// The pages that sign out on background's word, `{ isOver }` by the page's instance: whether that
// sign-out has ended. Background need not hear it back: it can have signed somebody in since,
// whom the report would sign out.
const dismissed = new WeakMap();

/**
 * What a page pushes to background: the sign-in identity plus the WHOLE stored
 * account document, so background builds the same `User` this page holds, and whether
 * the rules refused to give that document. Of an account the page could not read it sends
 * the uid alone, which is what the two are compared by: background keeps its own last one.
 * @param {{ user: object, denied: boolean, stale: boolean }} state - the page's landed state (`omega.auth.state`)
 * @returns {{ uid: string|null, email: string|null, displayName: string|null, photoURL: string|null, emailVerified: boolean, document: object, denied: boolean }|{ uid: string }}
 */
function syncPayload({ user, denied, stale }) {
  return stale ? { uid: user.uid } : { ...identityOf(user), document: user.toJSON(), denied };
}

/**
 * Sync auth state with background.js on context load
 * Waits for @omega.js/client auth to settle, then asks background if in sync. The page waits
 * for none of it, and has its listeners up first: what happens meanwhile is theirs
 * @param {Object} omega - the page context's Omega instance
 * @returns {Promise<void>} settles once background's answer is carried out; never rejects
 */
export async function syncWithBackground(omega) {
  // Warm the backend before the auth wait below: a sync that needs a token makes
  // background POST `/omega/user/token`, on a function that may be cold.
  // Fire-and-forget and unauthenticated: the backend answers a wakeup before it
  // loads a route or authenticates.
  omega.request(WAKEUP_ROUTE, { wakeup: true });

  // Wait until this page knows who is signed in FIRST (prevents race conditions)
  const { uid } = await omega.auth.getUser();

  syncLogger.log('Local auth state settled, UID:', uid);

  await tellBackground(omega, omega.auth.state);
}

/**
 * Hand background the account this page has, and do what its answer asks: nothing when
 * both have the same person, else sign out, or sign in as background's. The sync on load and
 * the account listener both come with the first account, and it is told once.
 * @param {Object} omega - the page context's Omega instance
 * @param {object} state - the page's landed state
 */
async function tellBackground(omega, state) {
  if (told.get(omega)?.user === state.user) {
    return;
  }

  const question = { user: state.user };
  told.set(omega, question);

  try {
    // Ask background for auth state comparison. No answer (background not
    // up yet) reads as in sync: the next context boot asks again.
    const response = (await omega.messenger.send({
      destination: 'background',
      command: 'omega:syncAuth',
      payload: syncPayload(state),
    })) || { needsSync: false, signInWaiting: false };

    // Not on a page about to be signed in: the line would show until it is
    omega.auth.setSignInWaiting(response.signInWaiting && !response.customToken);

    // Already in sync
    if (!response.needsSync) {
      syncLogger.log('Already in sync with background');
      return;
    }

    if (told.get(omega) !== question) {
      syncLogger.log('Dropped an answer of background that something newer has overtaken');
      return;
    }

    // Need to sign out (background is signed out, context is signed in)
    if (response.signOut) {
      syncLogger.log('Background signed out, signing out context...');
      await signOutPage(omega);
      return;
    }

    // Need to sign in with token
    if (response.customToken) {
      syncLogger.log(`Syncing with background... uid=${response.user?.uid}`);
      await omega.auth.signInWithCustomToken(response.customToken);
      syncLogger.log('Synced successfully');
    }

  } catch (error) {
    syncLogger.error('Error syncing with background:', error.message);
  }
}

// End this page's own session on background's word. Answers whom it signed out, null for nobody
async function signOutPage(omega) {
  const mark = { isOver: false };
  dismissed.set(omega, mark);

  try {
    const signedOut = await omega.auth._signOutSession();
    mark.isOver = true;

    return signedOut;
  } catch (error) {
    // The person stays on this page, so their next sign-out is their own
    dismissed.delete(omega);
    throw error;
  }
}

/**
 * Set up listener that hands background each change of the account this page follows, since
 * background itself follows none. Never a sign-out: background would answer it with a new
 * sign-in, and hears of one through setupSignOutListener. Nor a saved account, nor one this
 * page could not read, since background keeps its own last one.
 * @param {Object} omega - the page context's Omega instance
 */
export function setupAccountListener(omega) {
  omega.auth.listen({ saved: false }, (state) => {
    if (state.user.authenticated && !state.stale) {
      tellBackground(omega, state);
    }
  });

  syncLogger.log('Account listener set up');
}

/**
 * Set up listener for auth broadcasts from background.js
 * Handles a sign-in that waits, sign-in broadcasts and sign-out broadcasts
 * @param {Object} omega - the page context's Omega instance
 */
export function setupAuthBroadcastListener(omega) {
  omega.messenger.onMessage(async (message) => {
    const { command, payload } = message || {};

    // Handle the begin and the end of a sign-in that waits for the person
    if (command === 'omega:signInWaiting') {
      omega.auth.setSignInWaiting(payload.waiting);
      return;
    }

    // Handle sign-in broadcast
    if (command === 'omega:signInWithToken' && payload?.token) {
      broadcastLogger.log('Received sign-in broadcast');
      told.delete(omega);
      try {
        await omega.auth.signInWithCustomToken(payload.token);
        broadcastLogger.log('Signed in via broadcast');
      } catch (error) {
        broadcastLogger.error('Error signing in:', error.message);
      }
      return;
    }

    // Handle sign-out broadcast
    if (command === 'omega:signOut') {
      told.delete(omega);

      // With no question first who is here: a page that has just opened may still be bringing the
      // person back, and a sign-in waits only for a sign-out that has begun
      try {
        const signedOut = await signOutPage(omega);
        broadcastLogger.log(signedOut ? 'Signed out via broadcast' : 'Already signed out, ignoring broadcast');
      } catch (error) {
        broadcastLogger.error('Error signing out:', error.message);
      }
    }
  });

  broadcastLogger.log('Broadcast listener set up');
}

/**
 * Set up listener to notify background when user signs out from this context, unless
 * background itself asked for it
 * @param {Object} omega - the page context's Omega instance
 */
export function setupSignOutListener(omega) {
  // Track previous user to detect sign-out
  let previousUid = null;

  omega.auth.listen({ saved: false }, (state) => {
    const currentUid = state.user.uid;
    const mark = dismissed.get(omega);

    // Detect sign-out (had user, now don't)
    if (previousUid && !currentUid) {
      told.delete(omega);

      if (!mark) {
        syncLogger.log('Detected sign-out, notifying background...');
        omega.messenger.send({ destination: 'background', command: 'omega:signOut' });
      }
    }

    // An account can land while the sign-out still runs, and does not end the mark. The first one
    // after it does: a page that had shown nobody hears of no sign-out
    if (!currentUid || mark?.isOver) {
      dismissed.delete(omega);
    }

    previousUid = currentUid;
  });

  syncLogger.log('Sign-out listener set up');
}

/**
 * Register the extension's own auth trigger on the shared click-trigger
 * registry: `omega-account` opens the brand's /account page in a new tab, and
 * only an extension has tabs. `omega-signin` and `omega-signout` come from
 * @omega.js/client, over this page's `_signIn()` and `_signOut()`.
 * @param {Object} omega - the page context's Omega instance
 */
export function setupAuthEventListeners(omega) {
  omega.triggers.register('account', () => omega.extension.tabs.create({
    url: sitePage(omega.getWebsiteUrl(), '/account').href,
  }));

  // Log
  omega.logger.log('Auth event listeners set up');
}
