/**
 * What a browser gets: the sections it may see (CLIENT_SECTIONS), what a desktop app's
 * main process gets beside them (MAIN_SECTIONS), and the rules for the `client` blob,
 * the @omega.js/client settings bag a web target carries.
 * The bag is OPEN (the client normalizes it against its own defaults); only the
 * keys a brand authors, and consent, are typed.
 * The contract of both lists: docs/shared/config.md § The browser subset.
 */

// Which config sections ANYBODY may see: the ONE declaration behind clientConfig() and the
// backend's public routes. `true` ships the whole section, an array only those sub-paths, and
// no row means it stays in. A section that holds a value no page reads is an array, so a new
// leaf stays in too, until a page reads it.
const CLIENT_SECTIONS = {
  advertising: true,
  // The id each provider's script loads with, never the accounts and the property it is set up in
  analytics:   ['providers.google.id', 'providers.meta.id', 'providers.tiktok.id'],
  // What a window and a menu call the app, never what its build alone signs and packs it by
  app:         ['productName'],
  // What a page calls each way to sign in, and never the backend's cap on sign-ups beside it
  auth:        ['providers'],
  // `contact.carbonCopy`, who gets a copy of each email, is the backend's alone
  brand:       ['id', 'name', 'url', 'description', 'tagline', 'type', 'font', 'contact.email', 'contact.phone', 'address', 'color', 'images'],
  captcha:     ['providers.recaptcha.siteKey'],
  client:      true,
  // The Firebase WEB config is public by design (the api key included) and is
  // what boots @omega.js/client on all three surfaces; the GCP account facts
  // beside it (billingAccount, organizationId, apiSubdomain) are provisioning.
  cloud:       ['config', 'messaging.vapidKey'],
  // Whom a page credits, and the project id that finds its API on a default Pages host
  company:     ['name', 'url', 'credit', 'cloud.config.projectId'],
  connections: true,
  features:    true,
  // The contact page's endpoint and its switch, and nothing else the slapform
  // service keeps beside them (template ids, plan, update flags).
  forms:       ['providers.slapform.enabled', 'providers.slapform.formId'],
  // The chat widget's agent and its presentation, same rule.
  inbound:     ['chat.providers.chatsy.enabled', 'chat.providers.chatsy.agentId', 'chat.providers.chatsy.settings'],
  // What the error reporter starts with, never the organization its project is made in
  monitoring:  [
    'providers.sentry.dsn', 'providers.sentry.environment', 'providers.sentry.sampleRate', 'providers.sentry.tracesSampleRate',
    'providers.sentry.replaysSessionSampleRate', 'providers.sentry.replaysOnErrorSampleRate', 'providers.sentry.bundlePatterns',
    'providers.sentry.attachScreenshot', 'providers.sentry.scrubEmail',
  ],
  // The catalog, the offer and what turns each checkout button on. The fraud rules beside them
  // (`providers.stripe.radar`) would tell a thief what to stay under.
  payment:     [
    'currency', 'products', 'winback',
    'providers.stripe.publishableKey', 'providers.paypal.clientId', 'providers.chargebee.site', 'providers.coinbase.enabled',
  ],
  theme:       true,
};

// What a desktop app's MAIN PROCESS reads and a page does not, in the shape above: the one
// declaration behind mainConfig(), which gives main and preload a page's sections and these: the
// sub-paths of a section that stands on both lists add up.
// Anyone can unpack an app and read it, so a section with no row on either list stays out.
const MAIN_SECTIONS = {
  autoUpdate:     true,
  // The apps at Apple this one sends to, worked out by mainConfig(): never the list as written
  certificates:   ['providers.apple.apps'],
  // Which company's push keys on this computer are its own
  company:        ['id'],
  omega:          ['authPersistence'],
  protocol:       true,
  protocols:      true,
  remoteConfig:   true,
  remoteScripts:  true,
  restartManager: true,
  startup:        true,
  windows:        true,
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
    description: 'Push notifications in the browser (default true). A person is asked at once after a sign-up, after a sign-in and after a confirmed purchase, and else a while after their first click on a page. Two settings under client.pushNotifications.config say how: autoRequest, the wait after that click (60 seconds; 0 = none by itself but the one after a purchase), and timeout, the rest before the same browser is asked again by itself (7 days; omega.notifications.ask() on a page waits for none). false asks nobody, and shows no push card on the account page.',
  },
  {
    path:        'client.serviceWorker.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Registers the site service worker (default true): the offline/refresh lane and the push-notification registration ride it. false unregisters any worker the visitor already has.',
  },
];

module.exports = { CLIENT_SECTIONS, MAIN_SECTIONS, CLIENT_RULES };
