export default({ user }) => ({
  uid: { type: 'string', default: user.uid },
  attribution: { type: 'object', default: {} },
  // The client's tracking-consent snapshot, stored verbatim on the user record beside
  // attribution — never interpreted here, and distinct from the legal/marketing
  // `consent` below, which the route translates into the canonical user-doc shape.
  trackingConsent: { type: 'object', default: null },
  context: { type: 'object', default: {} },
  // Consent decision captured at signup: `granted` is the decision, `text` the exact copy
  // shown to the user. Each sub-object is OPTIONAL: omitted, it reads as granted: false, and
  // buildConsentRecord in the route never downgrades a consent already granted.
  consent: { type: 'object', fields: {
    legal: { type: 'object', fields: {
      granted: { type: 'boolean' },
      text: { type: 'string' },
    } },
    marketing: { type: 'object', fields: {
      granted: { type: 'boolean' },
      text: { type: 'string' },
    } },
  } },
});
