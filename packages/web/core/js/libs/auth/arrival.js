// The first calm page after a sign-in or a sign-up, which asks about notifications at once. The tab
// carries one mark there, set as the person presses a button of the form: through the trip to
// Google, and over each page that has something waiting, but /token: who is there signed in for
// a program.

// Libraries
import omega from '@omega.js/web/runtime';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';

const logger = createLogger('auth:arrival');

const MARK = 'justSignedIn';

/** Remember for this tab that somebody is signing in on it. */
export function markSignIn() {
  omega.storage.session.set(MARK, true);
}

/** Forget it: they were asked, they signed in for an app or another site, or an address signs them in. */
export function forgetSignIn() {
  omega.storage.session.remove(MARK);
}

/**
 * Ask a person who just signed in about notifications, on a page they stay on. Anybody else is
 * asked nothing here: a browser that allowed them is tied to the person, and that is all.
 * Nobody waits for it, and it never rejects.
 * @param {User} user - who the page has met
 */
export async function askAfterSignIn(user) {
  const { auth, config, notifications, storage } = omega;

  // `autoRequest: 0` is how a page says that something waits on it, so the mark goes on to the next
  if (!storage.session.get(MARK, false) || !(config.pushNotifications?.config?.autoRequest > 0)) {
    await notifications.syncSubscription();
    return;
  }

  // Somebody who has not agreed is about to be led to /agree, which leads back here
  const hasAgreed = await auth.settleTerms().catch((error) => {
    logger.warn('Not asking about notifications, no answer about the terms:', error.message);
    return false;
  });

  if (!hasAgreed || !await isStillHere(user.uid)) {
    return;
  }

  await notifications.ask({ automatic: true });
  forgetSignIn();
}
