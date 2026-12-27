/**
 * firebase-databases: frees a page of the one before it. Chrome can keep a page for Back while it
 * still makes a database for that page, and every later ask for that database, in any tab, then
 * waits. A message on a channel makes Chrome drop a kept page that holds the channel. So a page
 * holds it for as long as Firebase makes databases in it, and posts on it all that time.
 */

import { createLogger } from './logger.js';

const logger = createLogger('firebase');

const CHANNEL = 'omega:firebase-databases';

// Another tab can put a page away while this one waits already, so one message is not enough
const AGAIN_MS = 250;

// The channel, or null where the browser has none or refuses it, as one may with site data blocked
function openChannel() {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  } catch (error) {
    return null;
  }
}

/**
 * Hold the channel until the databases are there. Call it in the same task as the ask for them:
 * a page is never put away in the middle of one. With no channel to be had it does nothing.
 * @param {Promise<*>} made - settles once they are there
 */
export function announceDatabases(made) {
  const channel = openChannel();

  if (!channel) {
    return;
  }

  const announce = () => channel.postMessage('making');

  announce();
  const again = setInterval(announce, AGAIN_MS);

  const end = () => {
    clearInterval(again);
    channel.close();
  };
  made.then(end, end);
}

/**
 * Hold the channel through the start of Firebase Auth.
 * @param {object} app - the Firebase app
 * @param {object} auth - its Firebase Auth instance, just made
 * @returns {object} `auth`
 */
export function announceStart(app, auth) {
  announceDatabases(startMade(app, auth));

  return auth;
}

// Settles once the sign-in's database is there, and the heartbeat's with the trial one that
// Firebase makes and deletes ahead of it on every page. Only Firebase's inside tells of those.
async function startMade(app, auth) {
  try {
    await Promise.all([
      auth.authStateReady(),
      app.container.getProvider('heartbeat').getImmediate().triggerHeartbeat(),
    ]);
  } catch (error) {
    // Held for good, a page only loses its place in the browser's cache. Let go too early, it
    // could keep the next page from its account
    logger.warn('Firebase does not tell when its databases are there, so Back loads this page anew:', error);
    await new Promise(() => {});
  }
}
