/**
 * sign-in: the ONE way an app signs in through its brand's website, on every target.
 * It opens the website with a one-time value, and signs in only with an answer that
 * brings this value back within the hour. A target gives it how a page is opened, how
 * the answer comes back, and four things it has anyway: `createSignIn(target)`.
 * There is no timer: the hour is looked at when an answer comes in, so it holds for an
 * app that was closed and a background that was asleep. The website is the page that
 * answers, so it does not run on this. The API: docs/client/modules.md.
 */

import { createLogger } from './logger.js';
import { shownLink } from './shown-link.js';
import { sitePage } from './site-page.js';

// Where the store keeps the value, as `{ state, expires }`. It opens nothing by itself, so it
// needs no vault, but whoever can write it makes the app take an answer: a store that other
// pages reach closes this key to them.
export const SIGN_IN_KEY = 'signIn';

// As long as the token in the answer lives
const ANSWER_TIME = 60 * 60 * 1000;

/**
 * Build a target's sign-in, once, where its session lives.
 * @param {object} target - and `logger`, the target's own.
 * @param {function(): string} target.site - the website's address.
 * @param {function(string): (void|Promise<void>)} target.open - opens a page for the person.
 * @param {function(): (string|Promise<string>)} [target.returnUrl] - the app's own address the
 *   answer goes to. Without one it stays in the address of the website's `/token`.
 * @param {{get: Function, set: Function}} target.store - `get(key)` and `set(key, value)`, answered at once or later.
 * @param {function(string): Promise<*>} target.signIn - signs in with a custom token, or throws.
 * @param {function(boolean): void} target.waits - told when a wait begins and when it ends.
 * @returns {{start: Function, finish: Function, cancel: Function, waiting: Function}}
 */
export function createSignIn({ site, open, returnUrl, store, signIn, waits, logger = createLogger('sign-in') }) {
  let last = Promise.resolve();

  // One step at a time: each reads the value and then writes it, and an answer that
  // comes in twice at once is taken once
  function inTurn(step) {
    const run = last.then(step);
    last = run.catch(() => {});
    return run;
  }

  // The value that can still be answered, or null
  async function read() {
    const saved = await store.get(SIGN_IN_KEY);
    return saved && Date.now() < saved.expires ? saved.state : null;
  }

  async function forget() {
    await store.set(SIGN_IN_KEY, null);
    waits(false);
  }

  /**
   * Open the website's sign-in. Pressed twice, both pages carry the one value, so
   * whichever the person finishes signs in.
   * @returns {Promise<string>} the address it opened; rejects when it could open none.
   */
  async function start() {
    const { state, url, isNew } = await inTurn(async () => {
      const waited = await read();
      const value = waited ?? newState();
      const address = await addressFor(value);
      await store.set(SIGN_IN_KEY, { state: value, expires: Date.now() + ANSWER_TIME });
      waits(true);
      return { state: value, url: address, isNew: !waited };
    });

    try {
      await open(url);
    } catch (error) {
      // No page carries a new value, so nothing can bring it back. One that waited before
      // stays: the page of the first press still does.
      if (isNew) {
        await inTurn(() => take(state));
      }

      throw error;
    }

    return url;
  }

  // The website's /signin, which leads on to its /token, which sends the answer. The value
  // stands where the answer will be: in the app's address, or in /token's own.
  async function addressFor(state) {
    const token = sitePage(site(), '/token');
    const signin = sitePage(site(), '/signin');

    if (returnUrl) {
      const back = new URL(await returnUrl());
      back.searchParams.set('state', state);
      token.searchParams.set('returnUrl', back.href);
    } else {
      token.searchParams.set('state', state);
    }

    signin.searchParams.set('returnUrl', token.href);
    return signin.href;
  }

  /**
   * Take in an address that may hold an answer. One with no token is none. A wrong, a
   * used and a late value are refused, and what waits goes on waiting.
   * @param {string} url
   * @returns {Promise<boolean>} whether it signed somebody in; never rejects.
   */
  async function finish(url) {
    const answer = readAnswer(url);

    if (!answer) {
      return false;
    }

    try {
      if (!await inTurn(() => take(answer.state))) {
        logger.warn(`refused a sign-in this app is not waiting for: ${answer.link}`);
        return false;
      }

      await signIn(answer.token);
      return true;
    } catch (error) {
      // The message alone: the error can carry the request, and the request the token
      logger.error('the sign-in failed:', error.message);
      return false;
    }
  }

  // Whether this is the value that waits. It is forgotten before anyone is signed in.
  async function take(state) {
    const waited = await read();

    if (!waited || state !== waited) {
      return false;
    }

    await forget();
    return true;
  }

  /**
   * Forget the value, so an answer that comes later is refused.
   * @returns {Promise<void>} never rejects: a store that fails must not hold up a sign-out.
   */
  async function cancel() {
    try {
      await inTurn(async () => {
        if (await store.get(SIGN_IN_KEY)) {
          await forget();
        }
      });
    } catch (error) {
      logger.error('the sign-in that waits could not be forgotten:', error.message);
    }
  }

  /**
   * Whether a sign-in can still be answered.
   * @returns {Promise<boolean>} never rejects: a store that fails holds nothing to wait for.
   */
  async function waiting() {
    try {
      return Boolean(await inTurn(read));
    } catch (error) {
      logger.error('the sign-in that waits could not be read:', error.message);
      return false;
    }
  }

  return { start, finish, cancel, waiting };
}

// 128 random bits. Not `crypto.randomUUID()`: the oldest browsers an extension runs in lack it.
function newState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// The answer an address holds, and the address as a log may name it. Null when it holds none.
function readAnswer(url) {
  let address;

  try {
    address = new URL(url);
  } catch (e) {
    return null;
  }

  const token = address.searchParams.get('authToken');

  return token
    ? { token, state: address.searchParams.get('state'), link: shownLink(address.href) }
    : null;
}
