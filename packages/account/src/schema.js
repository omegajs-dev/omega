/**
 * USER_SCHEMA: the canonical OMEGA user/account schema (pure data, no logic). Each leaf field
 * is { type, default, nullable }. The root is $passthrough, so a brand's own top-level key
 * (users/{uid}.notes) rides through into User untouched. Special keys and values:
 *   $passthrough: preserve all existing keys from input, don't strip unknowns
 *   $template: shape applied to every dynamic key in a $passthrough object
 *   $secret: the keys in this part, at any depth, whose value opens a door by itself
 *   '$template': (string value) reference to parent's $template
 *   '$timestamp': { timestamp, timestampUNIX } at epoch; '$timestamp:now' at now
 *   '$uuid', '$randomId', '$apiKey', '$oldDate': resolved at runtime (the host injects
 *   the generators, see engine.js; an absent one resolves to null)
 */

const { FREE_PLAN } = require('./subscription.js');

/**
 * One attribution TOUCH — a single visit's campaign context, shared by
 * `attribution.first` and `attribution.last`. `tags` holds the
 * utm set and `clickIds` the ad-platform click ids (fbclid/gclid/…), both
 * passthrough because the platforms keep adding params. The schema is read-only
 * to the engine, so one object serves both slots.
 */
const ATTRIBUTION_TOUCH = {
  tags: { $passthrough: true },
  clickIds: { $passthrough: true },
  referrer: { type: 'string', default: null, nullable: true },
  url: { type: 'string', default: null, nullable: true },
  page: { type: 'string', default: null, nullable: true },
  timestamp: { type: 'string', default: null, nullable: true },
};

const USER_SCHEMA = {
  $passthrough: true,
  // The person's own uid, by which every document of theirs is found. Only a visitor has none.
  // Server-written: a page that could write it could hand its record to somebody else.
  owner: { type: 'string', default: null, nullable: true },
  auth: {
    uid: { type: 'string', default: null, nullable: true },
    email: { type: 'string', default: null, nullable: true },
    temporary: { type: 'boolean', default: false },
    // The account is turned off, as Firebase Auth says too: the backend refuses its key and its
    // token by this mark alone, with no question to Google. Server-written, like all of `auth`.
    disabled: { type: 'boolean', default: false },
  },
  subscription: {
    product: {
      id: { type: 'string', default: FREE_PLAN.id },
      name: { type: 'string', default: FREE_PLAN.name },
    },
    status: { type: 'string', default: 'active' },
    expires: '$timestamp',
    trial: {
      claimed: { type: 'boolean', default: false },
      expires: '$timestamp',
      // How the trial ENDED: 'converted' | 'lapsed' | null (still running, or never
      // answered). `claimed` says only that a trial happened — a converted trial and a
      // lapsed one carry identical dates — so this is the one stored conversion signal.
      // Stamped by the trial-lapse sweep once the provider confirms which it was.
      outcome: { type: 'string', default: null, nullable: true },
    },
    cancellation: {
      pending: { type: 'boolean', default: false },
      date: '$timestamp',
    },
    payment: {
      provider: { type: 'string', default: null, nullable: true },
      orderId: { type: 'string', default: null, nullable: true },
      resourceId: { type: 'string', default: null, nullable: true },
      frequency: { type: 'string', default: null, nullable: true },
      // What the payment service charges, and in what: an older price or currency than the
      // config's stays the person's own. An account that never paid has no currency
      unitAmount: { type: 'number', default: 0 },
      currency: { type: 'string', default: null, nullable: true },
      startDate: '$timestamp',
      updatedBy: {
        event: {
          name: { type: 'string', default: null, nullable: true },
          id: { type: 'string', default: null, nullable: true },
        },
        date: '$timestamp',
      },
    },
    // `percent` and `unitAmount` both default to 0 because a claim is MERGED onto a stored
    // node: a field left out would keep the older, wrong number. Only `source: 'winback'`
    // reads as a claimed save offer, and `resourceId` is how the webhook clears the node on
    // a new subscription. Contract: docs/shared/config.md § The cancel-flow save offer.
    discount: {
      valid: { type: 'boolean', default: false },
      code: { type: 'string', default: null, nullable: true },
      percent: { type: 'number', default: 0 },
      unitAmount: { type: 'number', default: 0 },
      duration: { type: 'string', default: null, nullable: true },
      source: { type: 'string', default: null, nullable: true },
      resourceId: { type: 'string', default: null, nullable: true },
    },
  },
  roles: {
    $passthrough: true,
    admin: { type: 'boolean', default: false },
    betaTester: { type: 'boolean', default: false },
    developer: { type: 'boolean', default: false },
  },
  flags: {
    $passthrough: true,
    signupProcessed: { type: 'boolean', default: false },
  },
  // The person asked for their account to be deleted, and it waits. `asked` is when they did, at
  // epoch while nobody has, and `held` the sentence that says what keeps it from going.
  // Server-written: a page that could write it could end the wait, or an account that is open.
  deletion: {
    asked: '$timestamp',
    held: { type: 'string', default: null, nullable: true },
  },
  affiliate: {
    code: { type: 'string', default: '$randomId' },
    referrals: { type: 'array', default: [] },
  },
  metadata: {
    created: '$timestamp:now',
    updated: '$timestamp:now',
  },
  activity: {
    geolocation: {
      ip: { type: 'string', default: null, nullable: true },
      continent: { type: 'string', default: null, nullable: true },
      country: { type: 'string', default: null, nullable: true },
      region: { type: 'string', default: null, nullable: true },
      city: { type: 'string', default: null, nullable: true },
      latitude: { type: 'number', default: 0 },
      longitude: { type: 'number', default: 0 },
    },
    client: {
      language: { type: 'string', default: null, nullable: true },
      mobile: { type: 'boolean', default: false },
      device: { type: 'string', default: null, nullable: true },
      platform: { type: 'string', default: null, nullable: true },
      browser: { type: 'string', default: null, nullable: true },
      vendor: { type: 'string', default: null, nullable: true },
      runtime: { type: 'string', default: null, nullable: true },
      userAgent: { type: 'string', default: null, nullable: true },
      url: { type: 'string', default: null, nullable: true },
    },
  },
  api: {
    $secret: ['privateKey'],
    clientId: { type: 'string', default: '$uuid' },
    privateKey: { type: 'string', default: '$apiKey' },
  },
  // The documents this account owns, by KIND: `{ teams: ['team-abc'] }`. It resolves the
  // kinds a counted feature mirrors onto (`usage: { mirror: ['teams'] }`) to real paths.
  // Server-written like `usage`: a client that could write it could point another
  // account's counters at its own doc.
  owns: {
    $passthrough: true,
  },
  usage: {
    $passthrough: true,
    // Admin-granted extra credits, feature id → number. Declared HERE so the sibling
    // `$template` never resolves it as a counter block: it is a map of limits. The
    // security rules deny every client the `usage` field, so an override is always
    // server-written, which is what makes it trustworthy as a limit.
    overrides: { $passthrough: true },
    $template: {
      monthly: { type: 'number', default: 0 },
      daily: { type: 'number', default: 0 },
      total: { type: 'number', default: 0 },
      // When the counter last moved. The old `id` field went with the retired
      // `increment(name, value, { id })` option: nothing writes it now,
      // and a schema field nothing fills reads as a fact that is always null.
      last: {
        timestamp: { type: 'string', default: '$oldDate' },
        timestampUNIX: { type: 'number', default: 0 },
      },
    },
  },
  personal: {
    birthday: '$timestamp',
    gender: { type: 'string', default: null, nullable: true },
    location: {
      country: { type: 'string', default: null, nullable: true },
      region: { type: 'string', default: null, nullable: true },
      city: { type: 'string', default: null, nullable: true },
      postalCode: { type: 'string', default: null, nullable: true },
      street: { type: 'string', default: null, nullable: true },
    },
    name: {
      first: { type: 'string', default: null, nullable: true },
      last: { type: 'string', default: null, nullable: true },
    },
    company: {
      name: { type: 'string', default: null, nullable: true },
      position: { type: 'string', default: null, nullable: true },
    },
    telephone: {
      countryCode: { type: 'number', default: 0 },
      national: { type: 'number', default: 0 },
    },
  },
  // Two levels, provider then the linked account's identity id
  // (`connections.<provider>.<identityId>`): the record below that is the
  // backend route's, stored as it wrote it.
  connections: {
    $passthrough: true,
    $secret: ['token'],
    $template: {
      $passthrough: true,
    },
  },
  attribution: {
    affiliate: {
      code: { type: 'string', default: null, nullable: true },
      timestamp: { type: 'string', default: null, nullable: true },
      url: { type: 'string', default: null, nullable: true },
      page: { type: 'string', default: null, nullable: true },
    },
    // The touch model: `first` is the visit that first brought the user here,
    // written once and never overwritten; `last` is the newest TAGGED visit. No
    // expiry — the timestamps carry any read-time lookback window. Replaces the
    // single `utm` blob outright (no dual-read).
    first: ATTRIBUTION_TOUCH,
    last: ATTRIBUTION_TOUCH,
  },
  // The tracking-consent snapshot the client captured, stored verbatim: passthrough
  // because this layer never interprets it — the consent module owns its shape. NOT
  // the same thing as `consent` below, which is the legal/marketing decision.
  trackingConsent: {
    $passthrough: true,
  },
  consent: {
    legal: {
      status: { type: 'string', default: 'revoked' },
      grantedAt: {
        timestamp: { type: 'string', default: null, nullable: true },
        timestampUNIX: { type: 'number', default: null, nullable: true },
        source: { type: 'string', default: null, nullable: true },
        ip: { type: 'string', default: null, nullable: true },
        text: { type: 'string', default: null, nullable: true },
      },
    },
    marketing: {
      status: { type: 'string', default: 'revoked' },
      grantedAt: {
        timestamp: { type: 'string', default: null, nullable: true },
        timestampUNIX: { type: 'number', default: null, nullable: true },
        source: { type: 'string', default: null, nullable: true },
        ip: { type: 'string', default: null, nullable: true },
        text: { type: 'string', default: null, nullable: true },
      },
      revokedAt: {
        timestamp: { type: 'string', default: null, nullable: true },
        timestampUNIX: { type: 'number', default: null, nullable: true },
        source: { type: 'string', default: null, nullable: true },
        ip: { type: 'string', default: null, nullable: true },
        text: { type: 'string', default: null, nullable: true },
      },
    },
  },
};

module.exports = USER_SCHEMA;
