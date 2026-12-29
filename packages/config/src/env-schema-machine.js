/**
 * Env schema rows for the machine-owned keys: each is written by a service of `omega manage`
 * on its first real run, and never typed by a person.
 */
const { holds } = require('./env-when.js');
const { APPLE_SIGNING } = require('./env-schema-apple.js');

const GA4_STREAM = holds('analytics.providers.google.id');

const MACHINE_KEYS = [
  {
    name:        'ACCOUNT_PASSWORD_SEED',
    owner:       'account',
    targets:     [],
    group:       'machine',
    secret:      true,
    required:    false,
    description: 'Seed the account service derives every brand-owned account password from, generated on the first run that needs one.',
  },
  {
    name:        'CSC_KEY_PASSWORD',
    owner:       'certificates',
    answerLevel: 'company',
    targets:     ['desktop'],
    group:       'machine',
    secret:      true,
    required:    false,
    requiredWhen: APPLE_SIGNING,
    delivery:    { desktop: 'ci' },
    description: "Password of the desktop signing certificate the certificates service created; electron-builder reads it at package time. Required once the brand declares Apple signing (certificates.providers.apple): an `omega deploy` that cannot push it ships an unsigned mac build.",
  },
  {
    name:        'VAPID_PRIVATE_KEY',
    owner:       'cloud',
    targets:     [],
    group:       'machine',
    secret:      true,
    required:    false,
    description: 'Private half of the Web Push key pair: the Firebase console shows it once, so the cloud service persists it here (the public half lives in omega.json5).',
  },
  {
    name:        'OMEGA_EDGE_KEY',
    owner:       'edge',
    targets:     ['backend'],
    group:       'machine',
    secret:      true,
    required:    false,
    // No `generated`: the edge service makes it together with the rule that sends it, never without
    delivery:    { backend: 'env' },
    description: "The key the brand's Cloudflare zone sends with every request to api.<domain>, beside the visitor's address, which the backend takes when the key fits. A backend that holds it turns away every request that does not bring it. The edge service makes it with the zone's rule and keeps it here. While it is changed the line holds two, the new one first: `OMEGA_EDGE_KEY=\"<new>,<old>\"` (docs/manager/edge.md).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_WEB',
    owner:       'analytics',
    targets:     ['web'],
    group:       'machine',
    secret:      true,
    required:    false,
    // No delivery and no requiredWhen: a page reports through its own Google tag, so no web code reads this key.
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the web target's GA4 stream: the analytics service keeps it in the brand .env, and it is sent nowhere, because a web page reports through its own Google tag.",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_BACKEND',
    owner:       'analytics',
    targets:     ['backend'],
    group:       'machine',
    secret:      true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { backend: 'env' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the backend target's GA4 stream, delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_DESKTOP',
    owner:       'analytics',
    targets:     ['desktop'],
    group:       'machine',
    secret:      true,
    publicAtRest: true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { desktop: 'bake' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the desktop target's GA4 stream, delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_EXTENSION',
    owner:       'analytics',
    targets:     ['extension'],
    group:       'machine',
    secret:      true,
    publicAtRest: true,
    required:    false,
    requiredWhen: GA4_STREAM,
    delivery:    { extension: 'bake' },
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the extension target's GA4 stream, delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
  {
    name:        'GOOGLE_ANALYTICS_SECRET_MOBILE',
    owner:       'analytics',
    targets:     ['mobile'],
    group:       'machine',
    secret:      true,
    required:    false,
    // No requiredWhen: no mobile target exists yet, so nothing mints, delivers or reads this key and a rule could only warn.
    deliverAs:   'GOOGLE_ANALYTICS_SECRET',
    description: "Measurement Protocol secret of the mobile target's GA4 stream, delivered as GOOGLE_ANALYTICS_SECRET on every verb (composed into dist/.env for backend, loaded into process.env for the others).",
  },
];

module.exports = { MACHINE_KEYS };
