/**
 * replay: the recorder of visits, and the one home of what a recording hides
 * (docs/shared/monitoring.md, recorded visits).
 *
 * Every text is scrambled and every picture is an empty box, on every page, so what is left is
 * the layout, the clicks, the scrolling and the page's path. No key of the config changes that:
 * a brand opens one part of a page with a mark of Sentry's own.
 */

const { mapStrings } = require('@omega.js/config/map-strings');
const { DEFAULTS } = require('./core.js');
const { withoutQuery } = require('./addresses.js');
const { withoutLabels } = require('./labels.js');
const { isLighthouse, isAutomatedBrowser } = require('./robots.js');

// The marks that open a part. Sentry knows them only when it is told; it knows its hiding ones
const UNMASK = ['.sentry-unmask', '[data-sentry-unmask]'];
const UNBLOCK = ['.sentry-unblock', '[data-sentry-unblock]'];

// What stays scrambled in an opened part: what a person types, and what omega writes in
const MASK = ['input', 'textarea', 'select', '[contenteditable]', '[data-omega-bind]'];

// The attributes that are text a person reads. Bootstrap moves a tooltip's `title` into one
// of its own, and takes the text from another
const MASK_ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'data-bs-original-title', 'data-bs-title'];

const CAPITALS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LETTERS = CAPITALS.toLowerCase();
const DIGITS = '0123456789';

// Every sign but a space, a plain punctuation mark and the sign of a currency
const HIDDEN_SIGN = /[^\s!-/:-@[-`{-~\u00a2-\u00a5\u20a0-\u20cf]/g;

// The loads that are the page's own calls. Every other is a file, a person's picture among them
const OWN_CALLS = ['resource.fetch', 'resource.xhr'];

/**
 * A text with a random sign in the place of each: as long and nearly as wide as before.
 *
 * @param {string} text
 * @returns {string}
 */
function scramble(text) {
  return text.replace(HIDDEN_SIGN, (sign) => {
    const signs = (/\d/.test(sign) && DIGITS)
      || (sign !== sign.toLowerCase() && CAPITALS)
      || LETTERS;

    return signs[Math.floor(Math.random() * signs.length)];
  });
}

/**
 * One line Sentry adds beside the picture: a load, a call, a click or a page change.
 *
 * @param {object} event - the recording's event
 * @returns {object|null} a copy with nothing private in it, or null for a line that is not kept
 */
function cleanLine(event) {
  const { category = '', op = '' } = event.data.payload;

  // An error report has the console's lines, and one can print a whole account
  if (category === 'console' || (op.startsWith('resource.') && !OWN_CALLS.includes(op))) {
    return null;
  }

  const payload = mapStrings(event.data.payload, withoutQuery);

  // A person who leaves the window, or comes back to it, is a line with no element to name
  if (category.startsWith('ui.') && payload.message) {
    payload.message = withoutLabels(payload.message);
  }

  return { ...event, data: { ...event.data, payload } };
}

/** The integration that cleans the event Sentry sends with each part of a recording. */
function recordingCleaner() {
  return {
    name: 'OmegaRecording',

    processEvent(event) {
      if (event.type !== 'replay_event') {
        return event;
      }

      const cleaned = {
        ...event,
        urls: mapStrings(event.urls, withoutQuery),
        // The page's address and the referrer
        request: mapStrings(event.request, withoutQuery),
      };
      // The console's lines among them. Sentry takes them out itself, but not of the last
      // part, which it sends once the recording has stopped
      delete cleaned.breadcrumbs;

      return cleaned;
    },
  };
}

/**
 * The recorder, as the integrations to add once the visit may be recorded. How many visits
 * are is Sentry's own draw, off the two rates in its options.
 *
 * @param {object} params
 * @param {object} params.Sentry - the imported @sentry/browser module
 * @param {object} [params.config] - this surface's `monitoring.providers.sentry` settings
 * @returns {object[]} none when both rates are 0, or when no person sits at this browser
 */
function createRecorder({ Sentry, config }) {
  const { replaysSessionSampleRate, replaysOnErrorSampleRate } = { ...DEFAULTS, ...config };
  const isOn = replaysSessionSampleRate > 0 || replaysOnErrorSampleRate > 0;

  if (!isOn || isLighthouse() || isAutomatedBrowser()) {
    return [];
  }

  return [
    recordingCleaner(),
    Sentry.replayIntegration({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
      maskFn: scramble,
      mask: MASK,
      unmask: UNMASK,
      unblock: UNBLOCK,
      maskAttributes: MASK_ATTRIBUTES,
      beforeAddRecordingEvent: cleanLine,
    }),
  ];
}

module.exports = { createRecorder };
