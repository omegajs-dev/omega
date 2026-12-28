/**
 * activity: the one request a browser sends about the person it holds, after every sign-in
 * and every sign-up: where and on what they are, and, until their account is finished, the
 * ticks of their sign-up and where they came from. `Auth` hands it each state it lands, so
 * a web page, a desktop window and an extension page send by the same rule.
 *
 * Nothing on the page waits for it. When it fails, nobody is signed out or sent away, and
 * the next page load sends it again. A brand with no backend sends none (`config.backend`,
 * a fact of the build). docs/client/modules.md.
 */

import { currentAttribution } from './attribution.js';
import { createLogger } from './logger.js';

const logger = createLogger('activity');

const ACTIVITY_ROUTE = '/omega/user/activity';

const TRIES = 3;
const TIMEOUT = 30000;

// How old the last active time gets before a page load tells the backend again
const SEEN_FOR_SECONDS = 24 * 60 * 60;

// The pages that send nothing: one that is being left, whose next page sends, and one that
// runs no auth of its own (a vert's frame)
const SILENT_POLICIES = ['unauthenticated', 'disabled'];

class Activity {
  /**
   * @param {object} omega - the Omega instance
   */
  constructor(omega) {
    this.omega = omega;

    // The person this page holds, by uid, and whether their first landed state was looked at
    this._person = null;
    this._isFollowed = false;

    // The request of the account this page holds, `{ uid, answer }`: one per page load
    this._sent = null;

    // The uid the backend says has not agreed to the terms, or null
    this._unagreed = null;
  }

  /**
   * Whether the page must hold this person at the terms. The backend's own answer alone
   * says so, never time, a missing record or a failed read.
   * @param {User} user
   * @returns {boolean}
   */
  requiresTerms(user) {
    return user.authenticated && this._unagreed === user.uid && !user.agreed;
  }

  /**
   * Send what the first landed state of a person asks for, once on this page: the states after
   * it are changes of an account the backend has heard of. A missing record and a failed read
   * look like an unfinished account, and the backend's answer settles it.
   * @param {{ user: User, denied: boolean }} state
   * @param {object|null} firebaseUser - the session the state was built from
   */
  follow({ user, denied }, firebaseUser) {
    if (this._person !== user.uid) {
      this._person = user.uid;
      this._isFollowed = false;
      this._unagreed = null;

      // The listeners heard this person first, and one may have sent the page's request already
      if (this._sent?.uid !== user.uid) {
        this._sent = null;
      }
    }

    if (!user.authenticated || denied || this._isFollowed) {
      return;
    }

    this._isFollowed = true;

    // With no backend the ticks stay where they are, and go out once the brand has one
    const due = this.omega.config.backend && !this._sent && (!isFinished(user) || isUnseen(user, firebaseUser));

    if (!due || SILENT_POLICIES.includes(this.omega.config.auth?.config?.policy)) {
      return;
    }

    this.send().catch((error) => {
      logger.warn('Not sent, the next page load tries again:', error.message);
    });
  }

  /**
   * Send the request for the person signed in now.
   * @param {object} [options]
   * @param {object} [options.consent] - ticks to send, `{ source, legal, marketing }`, instead of the sign-up's own
   * @returns {Promise<{ agreed: boolean }>} rejects with the request's error
   */
  async send({ consent } = {}) {
    const { auth, storage } = this.omega;
    const { user } = auth;
    const { uid } = user;
    const unfinished = !isFinished(user);
    const ticks = `consent.${uid}`;

    const answer = this.omega.request(ACTIVITY_ROUTE, {
      method: 'POST',
      // The token at hand, and a request that outlives its page: a closed tab loses nothing
      freshToken: false,
      keepalive: true,
      tries: TRIES,
      timeout: TIMEOUT,
      body: {
        context: this.omega.utilities.getContext(),
        ...(unfinished ? {
          // Only the ticks of this account's own sign-up: a browser can hold another's
          consent: consent || storage.get(ticks, undefined),
          attribution: currentAttribution(storage),
          // The answer in effect, never the stored one, since no answer yet is no permission.
          // Web's runtime alone has it: an app and an extension ask nobody, and send none
          trackingConsent: this.omega.getTrackingConsent?.() ?? null,
        } : {}),
      },
    });
    const sent = { uid, answer };

    this._sent = sent;

    const { agreed } = await answer;

    if (agreed) {
      storage.remove(ticks);
    }

    // The terms stand in the way: the page hears it as a new state of the account it has. A
    // finished record reaches it by itself. An answer another request, or another person, has
    // overtaken says nothing
    if (unfinished && !agreed && this._sent === sent && auth._followedUid === uid) {
      this._unagreed = uid;
      auth._put();
    }

    return { agreed };
  }

  /**
   * Whether the person signed in has agreed to the terms: at once when the record says so,
   * else the backend's answer to this page's request. Only a backend can say no, so on a
   * brand with none everybody may go on.
   * @returns {Promise<boolean>} rejects with the request's error
   */
  async settleTerms() {
    if (!this.omega.config.backend) {
      return true;
    }

    // Whoever is still signing in is the one asked about: send() goes out on their session
    const user = await this.omega.auth.getUser();

    if (user.agreed || !user.authenticated) {
      return user.agreed;
    }

    const { agreed } = await (this._sent?.uid === user.uid ? this._sent.answer : this.send());

    return agreed;
  }
}

/** Whether the backend has everything of this person: they agreed, and their sign-up is done. */
function isFinished(user) {
  return user.agreed && user.flags.signupProcessed === true;
}

/** Whether the backend has not heard of this person since they signed in, or for a day. */
function isUnseen(user, firebaseUser) {
  const seen = user.metadata.updated.timestampUNIX;
  const signedIn = Math.floor(Date.parse(firebaseUser?.metadata?.lastSignInTime) / 1000);

  return signedIn > seen || Date.now() / 1000 - seen > SEEN_FOR_SECONDS;
}

export { Activity, ACTIVITY_ROUTE };
export default Activity;
