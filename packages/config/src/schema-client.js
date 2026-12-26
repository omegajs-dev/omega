/**
 * What a browser gets: the sections it may see (CLIENT_SECTIONS), and the rules
 * for the `client` blob, the @omega.js/client settings bag a web target carries.
 * The bag is OPEN (the client normalizes it against its own defaults); only the
 * keys a brand authors, and consent, are typed.
 */

// Which config sections a BROWSER may see: the ONE declaration behind clientConfig(), so a
// value goes public by gaining a row HERE, never by a per-framework list. `true` ships the
// whole section, an array only those sub-paths, and no row means the browser never sees
// it. The contract: docs/shared/config.md § The browser subset.
const CLIENT_SECTIONS = {
  advertising: true,
  analytics: true,
  app:         true,
  // What a page calls each way to sign in, and never the backend's cap on sign-ups beside it
  auth:        ['providers'],
  brand:       true,
  captcha:     true,
  client:      true,
  // The Firebase WEB config is public by design (the api key included) and is
  // what boots @omega.js/client on all three surfaces; the GCP account facts
  // beside it (billingAccount, organizationId, apiSubdomain) are provisioning.
  cloud:       ['config', 'messaging.vapidKey'],
  company:     true,
  connections: true,
  features:    true,
  // The contact page's endpoint and its switch, and nothing else the slapform
  // service keeps beside them (template ids, plan, update flags).
  forms:       ['providers.slapform.enabled', 'providers.slapform.formId'],
  // The chat widget's agent and its presentation, same rule.
  inbound:     ['chat.providers.chatsy.enabled', 'chat.providers.chatsy.agentId', 'chat.providers.chatsy.settings'],
  listings:    true,
  monitoring:  true,
  payment:     true,
  theme:       true,
};

const CLIENT_RULES = [
  {
    path:        'client',
    type:        'object',
    open:        true,
    required:    false,
    description: "The @omega.js/client runtime settings (auth, firebase, exitPopup, …), merged over the client's own defaults. Open by design: only consent and the keys a brand authors are typed below.",
  },

  // Consent decides whether a visitor is tracked at all: a typo that silently
  // disabled the banner would ship a site with no consent gate and no error.
  {
    path:        'client.consent.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'The consent banner + the provider-script gate (default true). false ships NO banner: legal only for a site that loads no analytics/marketing provider at all.',
  },
  {
    path:        'client.consent.config.position',
    type:        'string',
    required:    false,
    enum:        ['bottom-left', 'bottom-right', 'bottom'],
    description: "Where the panel sits. 'bottom' is the centered full-width form.",
  },
  {
    path:        'client.consent.config.content',
    type:        'object',
    required:    false,
    description: "Banner copy: message, panelIntro, accept, customize, acceptAll, acceptNone (a literal `{terms}`/`{cookies}` links the terms/cookie-policy page). Category labels are framework copy: a brand renames the buttons, not the categories.",
  },

  // The keys a BRAND authors: each one reaches the client payload and changes
  // what the site does, so each one is typed.
  {
    path:        'client.auth.config.policy',
    type:        'string',
    required:    false,
    enum:        ['authenticated', 'unauthenticated', 'disabled'],
    description: "Who a page is FOR: 'authenticated' redirects a signed-out visitor to the signin route, 'unauthenticated' redirects a signed-in one away, 'disabled' skips the auth module entirely (a vert iframe), and `client.auth: false` is its short form. Absent = no policy, which is the site-wide answer: the auth/admin layouts set theirs in page frontmatter, so a brand only sets this to blanket a whole site.",
  },
  {
    path:        'client.exitPopup.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'The exit-intent offer popup (default true). false ships no popup at all; its copy, timeout and avatars live under client.exitPopup.config.',
  },
  {
    path:        'client.pushNotifications.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Push notifications in the browser (default true). false asks nobody for them: no question after a sign-in, a payment or a while on the site, and no push card on the account page. How long the site waits before it asks lives under client.pushNotifications.config.',
  },
  {
    path:        'client.serviceWorker.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Registers the site service worker (default true): the offline/refresh lane and the push-notification registration ride it. false unregisters any worker the visitor already has.',
  },
];

module.exports = { CLIENT_SECTIONS, CLIENT_RULES };
