// The account's other sessions, as the server lists them: ONE request for each person,
// read by the Security section. It draws its list anew at each change of the account, and
// the account can change often while the page is open.
import omega from '@omega.js/web/runtime';

// Whose sessions were asked for last, `{ uid, rows }`, or null
let asked = null;

// A stored login record's platform, as a label. The record carries the words
// `omega.utilities.getPlatform()` wrote, so this is a lookup of those words, never
// a second copy of the detector.
const PLATFORM_LABELS = {
  mac: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  ios: 'iOS',
  android: 'Android',
  chromeos: 'Chromebook',
};

function getPlatformName(platform) {
  if (!platform) {
    return 'Unknown Device';
  }

  return PLATFORM_LABELS[String(platform).toLowerCase()] || 'Unknown';
}

/**
 * The sessions of this person but the one that asks.
 *
 * @param {string} uid - the account the list is drawn for
 * @returns {Promise<object[]>} never rejects: an answer that failed is none, and the next
 *   call asks again
 */
export async function otherSessions(uid) {
  if (asked?.uid !== uid) {
    asked = { uid, rows: fetchRows() };
  }

  const mine = asked;

  try {
    return await mine.rows;
  } catch (error) {
    console.error('Failed to get active sessions:', error);

    // A newer question stays
    if (asked === mine) {
      asked = null;
    }

    return [];
  }
}

/**
 * End every session of this person, on each device. The backend alone reaches the others, and
 * gives an open app a few seconds to hear it: a brand with none has no others to end.
 *
 * @param {string} uid - whose, as they pressed: with somebody else signed in by now none ends
 * @returns {Promise<void>} rejects with the request's error, and then some may have ended
 */
export async function endSessions(uid) {
  try {
    if (omega.config.backend) {
      await omega.request('/omega/user/sessions', {
        method: 'DELETE',
        uid,
        timeout: 60000,
        tries: 2,
      });
    }
  } finally {
    // The next call asks again
    asked = null;
  }
}

// The server alone knows the other sessions: a brand with no backend lists none
async function fetchRows() {
  // The section can be drawn from a saved account while the page still holds the person before,
  // and a call made then is refused
  await omega.auth.getUser();

  const sessions = omega.config.backend && await omega.request('/omega/user/sessions', {
    method: 'GET',
    timeout: 60000,
    tries: 2,
  });

  if (!sessions || typeof sessions !== 'object') {
    return [];
  }

  return Object.entries(sessions)
    .filter(([, session]) => !session._current)
    .map(([sessionId, session]) => ({
      isCurrent: false,
      sessionId,
      platform: session.platform,
      ip: session.ip,
      timestamp: session.timestamp,
      timestampUNIX: session.timestampUNIX,
      // The record holds no user agent, so the platform stands for the device
      device: getPlatformName(session.platform),
      browser: 'App • Desktop', // All sessions show as App • Desktop
      mobile: undefined, // Not available in session data
    }));
}
