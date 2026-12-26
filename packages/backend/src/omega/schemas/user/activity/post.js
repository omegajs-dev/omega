// One of the two boxes: `granted` is the decision, `text` the exact copy shown to the
// person. Omitted, a box reads as not granted.
const BOX = { type: 'object', fields: {
  granted: { type: 'boolean' },
  text: { type: 'string' },
} };

/**
 * Schema for POST /user/activity
 */
export default() => ({
  // Where and on what the person is, sent with every request
  context: { type: 'object', default: {} },
  // The ticks of a sign-up, or of the terms page: `source` says which
  consent: { type: 'object', fields: {
    source: { type: 'string', default: 'signup', enum: ['signup', 'agree'] },
    legal: BOX,
    marketing: BOX,
  } },
  attribution: { type: 'object', default: {} },
  // The client's tracking-consent snapshot, stored verbatim on the user record beside
  // attribution, never interpreted here, and distinct from the legal/marketing `consent`.
  trackingConsent: { type: 'object', default: null },
});
