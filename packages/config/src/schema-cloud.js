/**
 * Schema rules for `cloud`, the app and cloud platform a brand runs on. Its `config` block is
 * the provider's web-app config, for firebase the console's verbatim: public by design (the
 * web API key is no secret), and every key the Firebase web SDK takes is typed.
 */

const FIREBASE_WEB_KEYS = {
  apiKey: 'The web API key the Firebase SDKs identify the project with. Public by design: it ships in every browser bundle.',
  authDomain: "The Firebase Auth domain: the BRAND host, where the web build self-hosts /__/auth/* (docs/shared/config.md → authDomain).",
  databaseURL: 'The Realtime Database URL, for a project that has one.',
  storageBucket: 'The default Cloud Storage bucket.',
  messagingSenderId: 'The Cloud Messaging sender id web push registers against.',
  appId: 'The Firebase web app id.',
  measurementId: 'The Google Analytics measurement id Firebase links to the web app.',
};

const CLOUD_RULES = [
  {
    path:        'cloud.provider',
    type:        'string',
    required:    false,
    enum:        ['firebase'],
    description: "App/cloud platform provider. Only 'firebase' today; the discriminator exists so a second provider slots in without a key rename.",
  },
  {
    path:        'cloud.enabled',
    type:        'boolean',
    required:    false,
    description: "The cloud service's switch: `false` is the permanent opt-out the manage gate's Disable lands, and nothing asks for the Google OAuth client on the cloud service's behalf again. Absence means on.",
  },
  {
    path:        'cloud.config',
    type:        'object',
    required:    false,
    description: 'Provider app config. For firebase: the web-app config verbatim from the console. Public by design: the web API key is not a secret.',
  },
  {
    path:        'cloud.config.projectId',
    type:        'string',
    required:    false,
    description: 'Drives auth, emulator project selection, analytics uuidv5 namespace, remote-config URL fallbacks.',
  },
  ...Object.entries(FIREBASE_WEB_KEYS).map(([key, description]) => ({
    path:        `cloud.config.${key}`,
    type:        'string',
    required:    false,
    description,
  })),
  {
    path:        'cloud.messaging.vapidKey',
    type:        'string',
    required:    false,
    description: 'Web-push VAPID public key (Firebase console → Cloud Messaging → Web Push certificates). Public by design: it ships to every browser, and the private half stays in the console.',
  },
  {
    path:        'cloud.shared',
    type:        'boolean',
    required:    false,
    default:     false,
    description: 'true = the cloud project is shared with other brands; only per-brand operations run (service-account, sdk-config).',
  },
  {
    path:        'cloud.supportEmail',
    type:        'string',
    required:    false,
    match:       /@/,
    description: "OAuth consent screen support email. Defaults to the AUTHORIZING user's email, because the provider rejects any address the caller doesn't own; set only for an owned Google Group.",
  },
  {
    path:        'cloud.oauthRedirectsConfigured',
    type:        'boolean',
    required:    false,
    description: "true = the Google OAuth client's authorized origins + redirect URIs are configured by hand. The ONE reconcile flag config keeps: that surface has no API to re-check, so the cloud service asks once, writes the answer back here, and every later run trusts it. Never set it without doing the work: the confirm is the only proof there is.",
  },
  {
    path:        'cloud.consentAudience',
    type:        'boolean',
    required:    false,
    description: "false = stop asking about the OAuth consent screen's audience. A tri-state opt-out: Google gives NO API write for the audience, so an Internal screen (Error 403: org_internal for every non-org account) is a manage-time stopper that opens the console page and polls; `false` records the deliberate choice to live with an org-only sign-in, and only the cloud service's audience step goes quiet.",
  },
  {
    path:        'cloud.apiSubdomain',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'false = skip the api.{domain} hosting custom domain.',
  },
  {
    path:        'cloud.organizationId',
    type:        'string|boolean',
    required:    false,
    answerLevel: 'company',
    description: 'Cloud organization ID the project belongs in, a tri-state: unset = ask at project create, false = no org (standalone, and the manage walk compares nothing), value = create inside it. With a value every manage walk reads where the project sits, and moves one that sits in no organization only on a yes.',
  },
  {
    path:        'cloud.billingAccount',
    type:        'string|boolean',
    required:    false,
    answerLevel: 'company',
    description: "Billing account ('billingAccounts/XXXXXX-XXXXXX-XXXXXX'), a tri-state: unset = ask, false = stay on the free tier, value = auto-upgrade.",
  },
];

module.exports = { CLOUD_RULES };
