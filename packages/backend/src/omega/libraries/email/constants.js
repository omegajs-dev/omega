/**
 * Shared constants for email libraries (transactional + marketing)
 *
 * SSOT for templates, ASM groups, and semantic senders.
 * Used by: transactional/index.js, marketing/index.js, providers/*
 */
const { emailProvider } = require('@omega.js/config/email-providers');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// Unsubscribe-group (ASM) KEYS: the SSOT for which groups exist. The ids are per
// SendGrid ACCOUNT, so never hardcode one: the manager's campaigns service writes
// each into config at marketing.campaigns.providers.sendgrid.groups.<key>, which
// prepare.js reads at send time.
const GROUP_KEYS = ['orders', 'hello', 'account', 'marketing', 'security', 'newsletter', 'internal'];

// The group every send falls back to when its sender category names none
const DEFAULT_GROUP_KEY = 'account';

// Semantic sender categories — pass `sender: 'orders'` to auto-resolve from address,
// display name, and unsubscribe group (`group` names a GROUP_KEYS key; prepare.js
// resolves it to the account's id from config)
const SENDERS = {
  // Payment receipts, failed/recovered, cancellation, plan changes, refunds, trial ending
  orders: {
    localPart: 'orders',
    displayName: '{brand} Orders',
    group: 'orders',
  },
  // Warm onboarding: welcome, 7-day checkup, feedback request
  hello: {
    localPart: 'hello',
    displayName: '{brand}',
    group: 'hello',
  },
  // Transactional account actions: deletion, data requests
  account: {
    localPart: 'account',
    displayName: '{brand} Account',
    group: 'account',
  },
  // Promotions, discounts, win-back, abandoned cart, app download link
  marketing: {
    localPart: 'offers',
    displayName: '{brand}',
    group: 'marketing',
  },
  // Forgot password, 2FA, password reset
  security: {
    localPart: 'security',
    displayName: '{brand} Security',
    group: 'security',
  },
  // Monthly newsletters, feature announcements, industry news
  newsletter: {
    localPart: 'newsletter',
    displayName: '{brand}',
    group: 'newsletter',
  },
  // Dispute alerts, system notifications sent to brand contact
  internal: {
    localPart: 'alerts',
    displayName: '{brand} Alerts',
    group: 'internal',
  },
};

/**
 * A SENDERS row's from address and from name for one brand: the one place a
 * row becomes an envelope, read by prepare.js's resolveSender and by the
 * manager's sender-identity step, which makes one verified sender per row.
 *
 * @param {string} key - A SENDERS key ('orders', 'hello', 'marketing', ...)
 * @param {object} brand
 * @param {string} brand.brandName - The brand's name, filling `{brand}` in the display name
 * @param {string} brand.domain - The brand's email domain (its contact email's)
 * @returns {{ email: string, name: string }|null} null for a key SENDERS does not hold
 */
function senderFrom(key, { brandName, domain }) {
  if (!Object.hasOwn(SENDERS, key)) {
    return null;
  }

  const row = SENDERS[key];

  return {
    email: `${row.localPart}@${domain}`,
    name: row.displayName.replace('{brand}', brandName),
  };
}


// SendGrid limit for scheduled emails (72 hours, but use 71 for buffer)
const SEND_AT_LIMIT = 71;

// How long one call to SendGrid may take. It answers in under 2 s but spikes past 10 s in
// its hiccups, where a shorter limit dropped sign-ups with no word.
const SENDGRID_TIMEOUT_MS = 60000;

// --- Campaign scheduling helpers (SSOT, used by both cron jobs) ---
const moment = require('moment');

/**
 * Get the next occurrence of a specific weekday.
 * @param {number} dayOfWeek - 0=Sunday, 1=Monday, ..., 6=Saturday
 * @param {number} hour - Hour (UTC, 0-23)
 * @param {number} [minute=0] - Minute (0-59)
 * @returns {number} Unix timestamp
 */
function nextWeekday(dayOfWeek, hour, minute = 0) {
  const next = moment.utc().startOf('day').hour(hour).minute(minute);

  while (next.day() !== dayOfWeek || next.isBefore(moment.utc())) {
    next.add(1, 'day');
  }

  return next.unix();
}

/**
 * Get the next occurrence of the Nth weekday in a month (e.g., 2nd Wednesday).
 * @param {number} nth - Which occurrence (1=first, 2=second, 3=third, 4=fourth)
 * @param {number} dayOfWeek - 0=Sunday, 1=Monday, ..., 6=Saturday
 * @param {number} hour - Hour (UTC, 0-23)
 * @param {number} [minute=0] - Minute (0-59)
 * @returns {number} Unix timestamp
 */
function nextNthWeekday(nth, dayOfWeek, hour, minute = 0) {
  function findNthWeekdayInMonth(m) {
    const first = m.clone().startOf('month');
    const day = first.clone();

    // Advance to the first matching weekday
    while (day.day() !== dayOfWeek) {
      day.add(1, 'day');
    }

    // Advance to the Nth occurrence
    day.add(nth - 1, 'weeks');

    return day.hour(hour).minute(minute).second(0).millisecond(0);
  }

  const thisMonth = findNthWeekdayInMonth(moment.utc());

  if (thisMonth.isAfter(moment.utc())) {
    return thisMonth.unix();
  }

  return findNthWeekdayInMonth(moment.utc().add(1, 'month')).unix();
}

/**
 * Get the next occurrence of a specific day of month.
 * @param {number} dayOfMonth - Day (1-31)
 * @param {number} hour - Hour (UTC, 0-23)
 * @param {number} [minute=0] - Minute (0-59)
 * @returns {number} Unix timestamp
 */
function nextMonthDay(dayOfMonth, hour, minute = 0) {
  const next = moment.utc().startOf('month').date(dayOfMonth).hour(hour).minute(minute);

  if (next.isBefore(moment.utc())) {
    next.add(1, 'month');
  }

  return next.unix();
}

// Every pattern getNextOccurrence() repeats by
const RECURRENCE_PATTERNS = ['daily', 'weekly', 'monthly', 'monthly-weekday', 'quarterly', 'yearly'];

/**
 * Refuse a recurrence that getNextOccurrence() cannot schedule.
 * @param {object} recurrence - { pattern, hour, day, nth?, minute? }
 * @throws {Error} A coded 400 naming the field and its value
 */
function checkRecurrence(recurrence) {
  if (!RECURRENCE_PATTERNS.includes(recurrence.pattern)) {
    throw recurrenceFault('pattern', `one of [${RECURRENCE_PATTERNS.join(', ')}]`, recurrence);
  }

  if (recurrence.pattern === 'monthly-weekday') {
    checkWeekdayTime(recurrence);
  }
}

// The two fields a monthly-weekday recurrence cannot be scheduled without
function checkWeekdayTime(recurrence) {
  if (!isWholeUpTo(6, recurrence.day)) {
    throw recurrenceFault('day', 'a whole number from 0 to 6 (0 is Sunday)', recurrence);
  }

  if (!isWholeUpTo(23, recurrence.hour)) {
    throw recurrenceFault('hour', 'a whole number from 0 to 23', recurrence);
  }
}

function isWholeUpTo(max, value) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

function recurrenceFault(field, expected, recurrence) {
  return errorWithCode(`Campaign field "recurrence.${field}" must be ${expected}, got ${JSON.stringify(recurrence[field])}`, 400);
}

/**
 * Calculate the next occurrence unix timestamp from the current sendAt.
 *
 * Supports:
 *   - daily, weekly, monthly, quarterly, yearly — simple interval addition
 *   - monthly-weekday: the Nth weekday of the month, its day and hour required
 *
 * @param {number} currentSendAt - Current fire time (unix)
 * @param {object} recurrence - { pattern, hour, day, nth?, minute? }
 * @returns {number} Next fire time (unix)
 * @throws {Error} A coded 400 for a monthly-weekday day or hour that is none
 */
function getNextOccurrence(currentSendAt, recurrence) {
  const current = moment.unix(currentSendAt).utc();
  const { pattern } = recurrence;

  switch (pattern) {
    case 'daily':
      return current.add(1, 'day').unix();

    case 'weekly':
      return current.add(1, 'week').unix();

    case 'monthly':
      return current.add(1, 'month').unix();

    case 'monthly-weekday': {
      checkWeekdayTime(recurrence);

      const target = current.clone().add(1, 'month').startOf('month');

      while (target.day() !== recurrence.day) {
        target.add(1, 'day');
      }

      target.add((recurrence.nth || 1) - 1, 'weeks');

      return target
        .hour(recurrence.hour)
        .minute(recurrence.minute || 0)
        .second(0)
        .millisecond(0)
        .unix();
    }

    case 'quarterly':
      return current.add(3, 'months').unix();

    case 'yearly':
      return current.add(1, 'year').unix();

    default:
      return current.add(1, 'month').unix();
  }
}

/**
 * Like getNextOccurrence, but guarantees the returned time is in the FUTURE.
 *
 * A recurring campaign that stalled for several periods (cron outage, sources
 * dried up, repeated failures) advances past ALL missed occurrences instead of
 * firing a catch-up burst — one send per cron tick until sendAt catches up.
 *
 * @param {number} currentSendAt - Current fire time (unix)
 * @param {object} recurrence - { pattern, hour, day, nth?, minute? }
 * @param {number} [now] - Unix time to advance past (defaults to Date.now())
 * @returns {number} Next fire time strictly after `now`
 */
function getNextFutureOccurrence(currentSendAt, recurrence, now) {
  now = now || stamp().timestampUNIX;

  let next = getNextOccurrence(currentSendAt, recurrence);

  while (next <= now) {
    const after = getNextOccurrence(next, recurrence);

    // Safety: a recurrence must strictly advance, otherwise bail out
    if (after <= next) {
      break;
    }

    next = after;
  }

  return next;
}

/**
 * Make brand images email-safe: SVG URLs become PNG equivalents (email
 * clients don't render SVGs; CDN naming convention `-x.svg` -> `-1024.png`)
 * and site-relative paths (the config's stored shape — the website
 * absolutizes per environment) become absolute against brand.url, since an
 * email client can only fetch a public URL.
 */
function sanitizeImagesForEmail(images, brandUrl) {
  const base = String(brandUrl || '').replace(/\/$/, '');
  const result = {};

  for (const [key, value] of Object.entries(images)) {
    let sanitized = value;

    if (typeof sanitized === 'string' && sanitized.endsWith('.svg')) {
      sanitized = sanitized.replace(/-x\.svg$/, '-1024.png');
    }
    if (typeof sanitized === 'string' && sanitized.startsWith('/') && base) {
      sanitized = `${base}${sanitized}`;
    }

    result[key] = sanitized;
  }

  return result;
}

/**
 * URL-encode a value as base64
 */
function encode(s) {
  return encodeURIComponent(Buffer.from(String(s)).toString('base64'));
}

/**
 * Escape a value for safe interpolation into email HTML.
 *
 * Every value that did NOT come from us — third-party webhook payloads (Stripe,
 * Ethoca), AI-authored strings, user-submitted fields — must go through this before
 * it lands inside a first-party markup string, or the markup lane becomes an
 * injection lane.
 */
function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Escape a person's own words for the markdown of an email: a link, a heading or a
 * picture written in them is shown as the characters they typed.
 */
function escapeMarkdown(s) {
  return String(s ?? '')
    // Four spaces at the start of a line make it code, where a backslash would show
    .replace(/^[^\S\n]+/gm, '')
    .replace(/[!-/:-@[-`{-~]/g, '\\$&');
}

// What a name in a mail is made of. A mail turns a bare host into a link, so a dot counts only
// where no host has one: at the end, before a space (`St. John`), or between initials (`J.R.`).
// The middle dots and the joiners stand inside names of Catalan, Japanese, Persian and Sinhala.
const MAIL_NAME = /^(?:[\p{L}\p{M} '’·・\u200C\u200D-]|\.(?=$| |\p{L}(?:$|[. ]))){1,40}$/u;

/**
 * A person's name as a mail may say it. Whoever opens an account, or asks for a mail, writes
 * the name and nobody has proved that the address is theirs, so any other text could be a
 * stranger's link or message to somebody else.
 *
 * @param {*} name - The name as stored or sent
 * @returns {string} The name, '' for any other text: the mail then greets as it greets a person with no name
 */
function mailName(name) {
  // Any space counts as one, a non-breaking or a Japanese one too
  const text = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';

  return MAIL_NAME.test(text) ? text : '';
}

// The only URL schemes allowed to reach an email href. Everything outside this list
// (javascript:, data:, vbscript:, file:) is a script vector in whichever client
// doesn't happen to block it.
const ALLOWED_URL_SCHEMES = ['http:', 'https:', 'mailto:'];

/**
 * Escape a URL for safe interpolation into an email href.
 *
 * escapeHtml() alone cannot make an href safe — `javascript:alert(1)` survives
 * escaping intact — and a third-party or AI-authored URL (a dispute alert's
 * stripeUrl, a newsletter source's url, an AI-written CTA) is exactly where one
 * arrives. A scheme outside the allowlist is DROPPED: the link goes dead and the
 * drop is logged, rather than throwing, because one bad URL inside a webhook or AI
 * payload must not take down the whole alert email.
 *
 * A relative value (no scheme at all) passes through — it cannot carry script.
 */
function safeUrl(value) {
  const raw = String(value ?? '').trim();

  if (!raw) {
    return '';
  }

  // Clients ignore whitespace, control characters AND zero-width/format characters
  // (\p{Cf}) inside the scheme, so a tab or a zero-width space inside `java...script:`
  // still leaves a live javascript: URL. Strip all three classes before matching.
  const match = raw.replace(/[\s\p{Cc}\p{Cf}]/gu, '').match(/^[a-z][a-z0-9+.-]*:/i);
  const scheme = match ? match[0].toLowerCase() : '';

  if (scheme && !ALLOWED_URL_SCHEMES.includes(scheme)) {
    console.error(`[@omega.js/backend:email:constants] safeUrl dropped href with disallowed scheme "${scheme}"`);

    return '';
  }

  return escapeHtml(raw);
}

// The SSOT of every marketing custom field (adding one: docs/backend/marketing-fields.md).
// `source` reads `path` from the user doc ('user'), the User's subscription
// getters ('resolved', computed in resolveFieldValues()) or omega.config ('config').
// A field a provider stores natively is on its row's `nativeFields`, never here.
const FIELDS = {
  // Brand
  brand_id:                              { display: 'Brand ID', source: 'config', path: 'brand.id', type: 'text' },

  // User identity
  user_auth_uid:                         { display: 'User UID', source: 'user', path: 'auth.uid', type: 'text' },
  user_personal_name_first:              { display: 'First Name', source: 'user', path: 'personal.name.first', type: 'text' },
  user_personal_name_last:               { display: 'Last Name', source: 'user', path: 'personal.name.last', type: 'text' },
  user_personal_company:                 { display: 'Company', source: 'user', path: 'personal.company.name', type: 'text' },
  user_personal_country:                 { display: 'Country', source: 'user', path: 'personal.location.country', type: 'text' },
  user_metadata_signup_date:             { display: 'Signup Date', source: 'user', path: 'metadata.created.timestamp', type: 'date' },
  user_metadata_last_activity:           { display: 'Last Activity', source: 'user', path: 'metadata.updated.timestamp', type: 'date' },

  // Subscription
  user_subscription_plan:                { display: 'Plan', source: 'resolved', path: 'plan', type: 'text' },
  user_subscription_status:              { display: 'Status', source: 'resolved', path: 'status', type: 'text' },
  user_subscription_trialing:            { display: 'Trialing', source: 'resolved', path: 'trialing', type: 'text' },
  user_subscription_trial_claimed:       { display: 'Trial Claimed', source: 'user', path: 'subscription.trial.claimed', type: 'text' },
  user_subscription_cancelling:          { display: 'Cancelling', source: 'resolved', path: 'cancelling', type: 'text' },
  user_subscription_ever_paid:           { display: 'Ever Paid', source: 'resolved', path: 'everPaid', type: 'text' },
  user_subscription_payment_provider:     { display: 'Payment Provider', source: 'user', path: 'subscription.payment.provider', type: 'text' },
  user_subscription_payment_frequency:   { display: 'Payment Frequency', source: 'user', path: 'subscription.payment.frequency', type: 'text' },
  user_subscription_payment_price:       { display: 'Payment Price', source: 'resolved', path: 'paymentPrice', type: 'number' },
  user_subscription_payment_last_date:   { display: 'Last Payment Date', source: 'user', path: 'subscription.payment.updatedBy.date.timestamp', type: 'date' },

  // Attribution
  user_attribution_utm_source:           { display: 'UTM Source', source: 'user', path: 'attribution.last.tags.utm_source', type: 'text' },
};

// Where a test campaign goes on a test run: nobody can own its host, so it mails nobody
const TEST_ADDRESS = '_test-campaign@example.com';

// The SSOT of every marketing segment, read through segmentsOf(). A condition is a 'field'
// (from FIELDS above), an 'engagement' (the provider's own open and click tracking) or a
// 'contact' (the address itself); one with a `source` and a `path` has its value there, as
// a field has. OMEGA makes each one in every provider not on its optional `skip` list.
const SEGMENTS = {
  // Subscription
  subscription_free:          { display: 'Free Users', conditions: [{ field: 'user_subscription_plan', op: '==', value: 'basic' }] },
  subscription_paid:          { display: 'Paid Users', conditions: [{ field: 'user_subscription_plan', op: '!=', value: 'basic' }, { field: 'user_subscription_status', op: '==', value: 'active' }] },
  subscription_trialing:      { display: 'Trialing', conditions: [{ field: 'user_subscription_trialing', op: '==', value: 'true' }] },
  subscription_cancelling:    { display: 'Cancelling', conditions: [{ field: 'user_subscription_cancelling', op: '==', value: 'true' }] },
  subscription_suspended:     { display: 'Suspended', conditions: [{ field: 'user_subscription_status', op: '==', value: 'suspended' }] },
  subscription_cancelled:     { display: 'Cancelled', conditions: [{ field: 'user_subscription_status', op: '==', value: 'cancelled' }] },
  subscription_churned_paid:  { display: 'Churned Paid (Paid → Cancelled)', conditions: [{ field: 'user_subscription_ever_paid', op: '==', value: 'true' }, { field: 'user_subscription_status', op: '==', value: 'cancelled' }] },
  subscription_churned_trial: { display: 'Churned Trial (Trial → Never Paid)', conditions: [{ field: 'user_subscription_trial_claimed', op: '==', value: 'true' }, { field: 'user_subscription_ever_paid', op: '!=', value: 'true' }] },
  subscription_ever_paid:     { display: 'Ever Paid', conditions: [{ field: 'user_subscription_ever_paid', op: '==', value: 'true' }] },
  subscription_never_paid:    { display: 'Never Paid', conditions: [{ field: 'user_subscription_ever_paid', op: '!=', value: 'true' }] },

  // Lifecycle (time since signup)
  lifecycle_7d:               { display: 'Signed Up Last 7 Days', conditions: [{ field: 'user_metadata_signup_date', op: 'within', value: '7d' }] },
  lifecycle_30d:              { display: 'Signed Up Last 30 Days', conditions: [{ field: 'user_metadata_signup_date', op: 'within', value: '30d' }] },
  lifecycle_90d:              { display: 'Signed Up Last 90 Days', conditions: [{ field: 'user_metadata_signup_date', op: 'within', value: '90d' }] },
  lifecycle_6m:               { display: 'Signed Up Last 6 Months', conditions: [{ field: 'user_metadata_signup_date', op: 'within', value: '180d' }] },
  lifecycle_1y:               { display: 'Signed Up Last 1 Year', conditions: [{ field: 'user_metadata_signup_date', op: 'within', value: '365d' }] },

  // Engagement (provider built-in open/click tracking)
  engagement_active_30d:      { display: 'Engaged Last 30 Days', conditions: [{ type: 'engagement', op: 'opened_or_clicked', value: '30d' }] },
  engagement_active_90d:      { display: 'Engaged Last 90 Days', conditions: [{ type: 'engagement', op: 'opened_or_clicked', value: '90d' }] },
  engagement_inactive_90d:    { display: 'Inactive 90+ Days', conditions: [{ type: 'engagement', op: 'not_opened', value: '90d' }] },
  engagement_inactive_5m:     { display: 'Inactive 5+ Months', conditions: [{ type: 'engagement', op: 'not_opened_or_clicked', value: '150d' }, { type: 'engagement', op: 'received_gte', value: '5' }, { field: 'user_metadata_signup_date', op: 'not_within', value: '150d' }] },
  engagement_inactive_6m:     { display: 'Inactive 6+ Months', conditions: [{ type: 'engagement', op: 'not_opened_or_clicked', value: '180d' }, { type: 'engagement', op: 'received_gte', value: '5' }, { field: 'user_metadata_signup_date', op: 'not_within', value: '180d' }] },

  // Test. Brands share one SendGrid account, so a test campaign makes its own segment there
  test_admin:                 { display: 'Test Admin', conditions: [{ type: 'contact', op: 'email_is', source: 'config', path: 'brand.contact.email' }], skip: ['sendgrid'] },
};

/**
 * Every marketing segment as one brand has it. A value from the brand's config, in small
 * letters, is part of the segment's name, so a changed value is a segment that is missing.
 *
 * @param {object} config - omega.config, or the manager's brand config
 * @returns {object[]} `{ key, name, display, conditions, logic, skip }` each, every condition
 *   with its `value`; a segment whose value the config does not hold is left out
 */
function segmentsOf(config) {
  return Object.entries(SEGMENTS).flatMap(([key, { display, conditions, logic = 'and', skip = [] }]) => {
    const valued = conditions.map((condition) => (condition.source === 'config'
      ? { ...condition, value: _.get(config, condition.path)?.toLowerCase() }
      : condition));
    const own = valued.filter((condition) => condition.source === 'config').map((condition) => condition.value);

    return own.every(Boolean) ? [{ key, name: [key, ...own].join(' '), display, conditions: valued, logic, skip }] : [];
  });
}

/**
 * One of omega's segments as the brand has it.
 *
 * @param {string} key - A key of omega's
 * @param {object} config - omega.config
 * @returns {object|undefined} segmentsOf()'s entry; none when the config lacks its value
 */
function segmentOf(key, config) {
  return segmentsOf(config).find((segment) => segment.key === key);
}

/**
 * The name a provider lists a segment under, by the key a campaign names it with.
 *
 * @param {string} key - A key of omega's, or the name of a segment a person made
 * @param {object} config - omega.config
 * @returns {string|null} What a person typed as it is; null for a key of omega's the brand has no segment for
 */
function segmentName(key, config) {
  return Object.hasOwn(SEGMENTS, key) ? segmentOf(key, config)?.name || null : key;
}

// The start every temporary campaign segment name shares, whatever its brand
const TEMP_SEGMENT_START = '__temp_';

/**
 * The start of a brand's temporary campaign segment name, `__temp_<brandId>_`,
 * followed by the send's timestamp. A campaign send names its segment with it,
 * and the manager's segment sweep deletes only names of this brand's form.
 *
 * @param {string} brandId - The brand's id
 * @returns {string}
 */
function tempSegmentPrefix(brandId) {
  return `${TEMP_SEGMENT_START}${brandId}_`;
}

/**
 * Whether a segment name is one of this brand's temporary campaign segments: its
 * prefix, then only the send timestamp's digits. Another brand's never matches,
 * nor one whose id merely starts with this one's.
 *
 * @param {string} name - The segment's name
 * @param {string} brandId - The brand's id
 * @returns {boolean}
 */
function isTempSegmentOf(name, brandId) {
  const prefix = tempSegmentPrefix(brandId);

  return name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
}

/**
 * The catalog's view of ONE provider: the field names it provisions, and so
 * the exact set its contact sync may write.
 *
 * Derived from the provider's row: every catalog field but its `nativeFields`.
 * OMEGA's custom-fields ensure provisions this list (through the manager's
 * lib/backend-marketing.js) and the provider's buildFields() writes it, so a
 * field the catalog omits can never become a runtime "no field ID" surprise.
 *
 * @param {string} provider - Provider id (a row of @omega.js/config's EMAIL_PROVIDERS)
 * @returns {string[]} The field names that provider owns
 */
function fieldsForProvider(provider) {
  const row = emailProvider(provider);

  if (!row) {
    throw new Error(`fieldsForProvider: "${provider}" is not an email provider (@omega.js/config's EMAIL_PROVIDERS)`);
  }

  return Object.keys(FIELDS).filter((name) => !row.nativeFields.includes(name));
}

/**
 * Resolve all field values from a user doc + config.
 * Returns a map of semantic field names → resolved values (type-coerced).
 * Providers use this internally to build their native field format.
 *
 * @param {object} userDoc - User document from Firestore
 * @param {object} config - omega.config
 * @returns {object} Map of semantic name → value (e.g., { plan: 'basic', status: 'active', ... })
 */
const _ = require('lodash');
const { User } = require('../../helpers/account.js');
const { decimalOf } = require('../payment/money.js');

function resolveFieldValues(userDoc, config) {
  const resolved = new User(userDoc);
  const subscription = userDoc.subscription || {};

  // Computed values from the User's subscription getters + raw status. The price is the one
  // amount a person reads and types numbers against, so it goes out as a decimal
  const resolvedValues = {
    plan: resolved.plan,
    status: subscription.status || 'active',
    everPaid: String(resolved.everPaid),
    trialing: String(resolved.trialing),
    cancelling: String(resolved.cancelling),
    paymentPrice: subscription.payment?.unitAmount == null ? null : decimalOf(subscription.payment),
  };

  const result = {};

  for (const [name, fieldConfig] of Object.entries(FIELDS)) {
    let value;

    if (fieldConfig.source === 'config') {
      value = _.get(config, fieldConfig.path);
    } else if (fieldConfig.source === 'resolved') {
      value = resolvedValues[fieldConfig.path];
    } else if (fieldConfig.path.startsWith('personal.name.')) {
      // A campaign may greet by it
      value = mailName(_.get(userDoc, fieldConfig.path)) || null;
    } else {
      value = _.get(userDoc, fieldConfig.path);
    }

    if (value == null) {
      continue;
    }

    // Coerce booleans to strings for text fields
    if (fieldConfig.type === 'text' && typeof value === 'boolean') {
      value = String(value);
    }

    // Coerce to number for number fields
    if (fieldConfig.type === 'number' && typeof value !== 'number') {
      value = Number(value) || 0;
    }

    // Skip epoch default dates (1970-01-01)
    if (fieldConfig.type === 'date' && (!value || value === '1970-01-01T00:00:00.000Z')) {
      continue;
    }

    result[name] = value;
  }

  return result;
}

module.exports = {
  GROUP_KEYS,
  DEFAULT_GROUP_KEY,
  SENDERS,
  senderFrom,
  FIELDS,
  TEST_ADDRESS,
  segmentsOf,
  segmentOf,
  segmentName,
  TEMP_SEGMENT_START,
  tempSegmentPrefix,
  isTempSegmentOf,
  SEND_AT_LIMIT,
  SENDGRID_TIMEOUT_MS,
  sanitizeImagesForEmail,
  encode,
  escapeHtml,
  escapeMarkdown,
  mailName,
  safeUrl,
  fieldsForProvider,
  resolveFieldValues,
  nextWeekday,
  nextNthWeekday,
  nextMonthDay,
  checkRecurrence,
  getNextOccurrence,
  getNextFutureOccurrence,
};
