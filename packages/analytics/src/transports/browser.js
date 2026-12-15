/**
 * The browser transport: executes descriptors against the page's own pixel globals.
 *
 * An ad blocker keeps `gtag`, `fbq` and `ttq` from ever being defined, so a BARE call
 * throws a ReferenceError and takes the customer's action with it. `typeof` against an
 * undeclared name is the one check that does not throw, and every provider is checked on
 * its own: a page that lost Meta still counts Google. A blocked global is a SILENT
 * no-op, and the return value is its only trace.
 */

// Google Analytics 4 — one command function; the event command is 'event'.
function sendGoogle(descriptor) {
  if (typeof gtag !== 'function') {
    return false;
  }

  gtag('event', descriptor.name, descriptor.payload);
  return true;
}

// Facebook Pixel: the kind picks the command. The fourth argument carries `eventID`, the
// dedupe id shared with the server half, and Meta deduplicates on the (event_name,
// event_id) PAIR. It is passed only when there is one: `{ eventID: undefined }` reads to
// the Pixel as an id we tried and failed to send.
function sendMeta(descriptor) {
  if (typeof fbq !== 'function') {
    return false;
  }

  const command = descriptor.kind === 'custom' ? 'trackCustom' : 'track';

  if (descriptor.eventId) {
    fbq(command, descriptor.name, descriptor.payload, { eventID: descriptor.eventId });
  } else {
    fbq(command, descriptor.name, descriptor.payload);
  }

  return true;
}

// TikTok Pixel: an object of methods, so the method gets its own check. Its dedupe key is
// `event_id` in the third argument. A descriptor carrying a `method` is the signal TikTok
// manages ITSELF, the page view (`ttq.page()`): it takes no name and no payload, because
// the pixel reads the page.
function sendTikTok(descriptor) {
  if (typeof ttq === 'undefined') {
    return false;
  }

  if (descriptor.method) {
    if (typeof ttq[descriptor.method] !== 'function') {
      return false;
    }

    ttq[descriptor.method]();
    return true;
  }

  if (typeof ttq.track !== 'function') {
    return false;
  }

  if (descriptor.eventId) {
    ttq.track(descriptor.name, descriptor.payload, { event_id: descriptor.eventId });
  } else {
    ttq.track(descriptor.name, descriptor.payload);
  }

  return true;
}

// The provider id → its sender: one per row whose `browserSender` is true.
const SENDERS = {
  google: sendGoogle,
  meta: sendMeta,
  tiktok: sendTikTok,
};

/**
 * Execute one descriptor against the page globals.
 * @param {object} descriptor - { provider, name, kind, payload, userData }.
 * @returns {boolean} true when the provider's global was there to take it.
 */
function send(descriptor) {
  const sender = SENDERS[descriptor.provider];
  if (!sender) {
    return false;
  }

  return sender(descriptor);
}

module.exports = { send, SENDERS };
