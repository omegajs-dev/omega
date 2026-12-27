/**
 * Server-side conversion delivery: the ONE place a backend event reaches an ad
 * platform. Callers speak the canonical names and params of `@omega.js/analytics`'
 * catalog; its adapters own every native name and payload shape, so the backend and
 * the browser cannot drift. Here live the three HTTP transports.
 *
 * Delivery is NON-BLOCKING and never throws at its caller: a payment webhook or a
 * user creation must never fail because an ad platform did. A function that ends with
 * its fire waits for `delivered(results)`, since one that ended may send nothing more.
 *
 * Contract: docs/shared/analytics.md.
 */
const fetch = require('wonderful-fetch');
const { ANALYTICS_PROVIDERS, analyticsProvider } = require('@omega.js/config/analytics-providers');
const { redactTextForLog } = require('../../helpers/log-redaction.js');
const env = require('../env.js');

// @omega.js/analytics is a private workspace package: the bare name resolves in the
// monorepo, and prepare rewrites it in dist/. Where it resolves nowhere, fall back
// to the copy vendored into dist/, which sits at the same depth from both trees.
let adapters;
let entryFor;
try {
  adapters = {
    google: require('@omega.js/analytics/adapters/google'),
    meta: require('@omega.js/analytics/adapters/meta'),
    tiktok: require('@omega.js/analytics/adapters/tiktok'),
  };
  ({ entryFor } = require('@omega.js/analytics/catalog'));
} catch (e) {
  adapters = {
    google: require('../../../../dist/vendor/analytics/adapters/google.js'),
    meta: require('../../../../dist/vendor/analytics/adapters/meta.js'),
    tiktok: require('../../../../dist/vendor/analytics/adapters/tiktok.js'),
  };
  ({ entryFor } = require('../../../../dist/vendor/analytics/catalog.js'));
}

// Meta's Graph version the Conversions API is called on.
const META_API_VERSION = 'v21.0';

/**
 * Resolve the consent snapshot into the two category answers.
 *
 * ABSENCE IS NOT A DENIAL. A legacy order predating the consent system, and the
 * raw-API recovery lane that mints orders with no client anywhere near them,
 * both carry no snapshot — and refusing to report their revenue would be a
 * silent accounting hole. Only an EXPLICIT `false` blocks.
 *
 * @param {object|null} [trackingConsent] - The `{ analytics, marketing, ... }` snapshot.
 * @returns {{ analytics: boolean, marketing: boolean }}
 */
function resolveTrackingConsent(trackingConsent) {
  return {
    analytics: trackingConsent?.analytics !== false,
    marketing: trackingConsent?.marketing !== false,
  };
}

/**
 * Deliver one canonical event to every provider that maps it.
 * @param {object} options
 * @param {string} options.event - The canonical event name (a catalog entry), its params in `options.params`.
 * @param {object} [options.attribution] - From match-data.js, as is `options.identity`.
 * @param {object|null} [options.trackingConsent] - The consent snapshot that rode the payload.
 * @param {string[]} [options.providers] - The ones THIS half of a `both` event owns; absent = all.
 * @param {string} options.eventId - The platform dedupe id for this fire.
 * @param {string} [options.shownEventId] - What the lines show in its place, for an id that holds a secret.
 * @param {object} options.omega - The Omega instance; `options.ctx` is the route/event context.
 * @returns {object[]} One `{ provider, outcome }` per provider, `sending` on the ones sent.
 */
function deliverConversion({ event, params = {}, attribution = {}, identity = {}, trackingConsent = null, providers = null, eventId, shownEventId = eventId, ctx, omega }) {
  const granted = resolveTrackingConsent(trackingConsent);
  const context = { attribution: attribution };
  const results = [];

  // An unknown name would resolve to null in every adapter, just like an event a
  // provider deliberately does not map, so a typo would silently stop reporting
  // revenue. It gets its OWN outcome and one loud line, and never throws: a webhook
  // that has already taken the money must not die on a misspelling.
  if (!entryFor(event)) {
    ctx.error(`deliverConversion: [unknown canonical event] ${event} — not in the catalog; nothing sent (event_id=${shownEventId})`);

    return Object.keys(ANALYTICS_PROVIDERS).map((provider) => ({ provider, outcome: 'skipped (unknown event)' }));
  }

  // An id no row has selects nothing. It is said out loud, never thrown: the
  // caller may be a webhook that has already taken the money.
  const unknown = (providers || []).filter((id) => !analyticsProvider(id));
  if (unknown.length) {
    ctx.warn(`deliverConversion: [unknown provider] ${unknown.join(', ')} in the providers of ${event}, selects nothing (event_id=${shownEventId})`);
  }

  for (const { id: provider, consentCategory } of Object.values(ANALYTICS_PROVIDERS)) {
    const adapter = adapters[provider];

    // Selection comes before consent: a provider this half does not own was
    // never going to be asked, whatever the visitor consented to.
    if (providers && !providers.includes(provider)) {
      results.push({ provider, outcome: 'skipped (not selected)' });
      continue;
    }

    if (!granted[consentCategory]) {
      results.push({ provider, outcome: `skipped (consent: ${consentCategory})` });
      continue;
    }

    const descriptor = adapter.resolve(event, params, context);

    if (!descriptor) {
      results.push({ provider, outcome: 'skipped (no mapping)' });
      continue;
    }

    // Read BEFORE the environment gate: what a blocked dev fire WOULD have
    // matched on is the question a dev run is asking.
    const match = matchSummary(provider, { descriptor, identity, eventId });

    // ONLY production reaches a platform: an emulator boot seeds accounts, and each
    // would fire a fake `sign_up` into the brand's live ad data. `!isProduction()` is
    // intentional (development AND testing). It sits AFTER the resolve so the dev
    // trace still names which providers would have fired, and with what.
    if (!ctx.isProduction()) {
      ctx.log(`deliverConversion [${provider}]: ${event} blocked (dev) — nothing sent (event_id=${shownEventId})`);
      results.push({ provider, outcome: 'blocked (dev)', descriptor, match });
      continue;
    }

    try {
      const sending = SENDERS[provider]({ descriptor, identity, eventId, ctx, omega });

      results.push(typeof sending === 'string'
        ? { provider, outcome: sending, descriptor, match }
        : { provider, outcome: 'sent', descriptor, match, sending });
    } catch (e) {
      ctx.error(`deliverConversion [${provider}] failed:`, redactTextForLog(e));
      results.push({ provider, outcome: 'failed' });
    }
  }

  // ` | ` between providers, because each one's match summary carries commas of
  // its own — one line per fire is still the contract.
  ctx.log(`deliverConversion: ${event} → ${results.map((result) => [result.provider, result.outcome, result.match].filter(Boolean).join(' ')).join(' | ')} (event_id=${shownEventId})`);

  return results;
}

// ---------------------------------------------------------------------------
// GA4 — Measurement Protocol
// ---------------------------------------------------------------------------

/**
 * Fire the descriptor through the Measurement Protocol helper, which owns the
 * MP envelope (client id, user properties, request context) for the whole
 * backend. The descriptor's payload already carries the campaign params the GA4
 * adapter lifted out of the attribution context.
 *
 * No hashed PII here: `services/analytics.js` builds GA4's `user_data` from the
 * authenticated request's own user, which a webhook or an auth trigger does not
 * have. Meta and TikTok are where the match data earns its keep.
 *
 * https://developers.google.com/analytics/devguides/collection/protocol/ga4
 */
function sendGoogle({ descriptor, identity, ctx, omega }) {
  return ctx.analytics.forUser(identity.externalId).event(descriptor.name, descriptor.payload).sending;
}

// ---------------------------------------------------------------------------
// Meta — Conversions API
// ---------------------------------------------------------------------------

/**
 * Build the Conversions API body for one descriptor. `event_id` is Meta's
 * DEDUPLICATION key: a browser event with the same name and id is counted once.
 * `event_source_url` is the attribution touch's; with no touch the key is not sent.
 * https://developers.facebook.com/docs/marketing-api/conversions-api
 *
 * @param {object} options
 * @param {object} options.descriptor - The resolved provider descriptor.
 * @param {object} options.identity - The identity block (match-data.js).
 * @param {string} options.eventId - The dedupe id.
 * @returns {object} The POST body.
 */
function buildMetaBody({ descriptor, identity, eventId }) {
  const userData = { ...descriptor.userData };

  if (identity.externalId) {
    // RAW on purpose, verified against the live spec: Meta's
    // customer-information reference marks external_id "Hashing recommended",
    // not required, and its Pixel example passes a bare id — so both Meta
    // halves carry the same raw uid. TikTok's is the half that must be hashed.
    userData.external_id = identity.externalId;
  }
  if (identity.emailHash) {
    userData.em = identity.emailHash;
  }
  if (identity.metaPhoneHash) {
    // Meta's own spec: the phone hashed as BARE DIGITS.
    userData.ph = identity.metaPhoneHash;
  }
  if (identity.ip) {
    userData.client_ip_address = identity.ip;
  }
  if (identity.userAgent) {
    userData.client_user_agent = identity.userAgent;
  }

  // The rest of Meta's customer-information set (fn ln ct st zp country db ge), already
  // normalized, hashed and keyed in Meta's own names by the table in match-data.js,
  // the one place a parameter is added.
  Object.assign(userData, identity.meta);

  const event = {
    event_name: descriptor.name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    // WHERE the conversion happened, a field Meta requires and asks be accurate. The
    // catalog overrides it per event for the charges a card takes with nobody
    // present (a renewal), which Meta's enum calls `system_generated`.
    action_source: descriptor.actionSource || 'website',
    user_data: userData,
    custom_data: descriptor.payload,
  };

  if (descriptor.page) {
    event.event_source_url = descriptor.page.url;
  }

  return { data: [event] };
}

function sendMeta({ descriptor, identity, eventId, ctx, omega }) {
  const pixelId = omega.config.analytics?.providers?.meta?.id;
  const accessToken = env.get('META_ACCESS_TOKEN');

  if (!pixelId || !accessToken) {
    return 'skipped (not configured)';
  }

  return post(`https://graph.facebook.com/${META_API_VERSION}/${pixelId}/events?access_token=${accessToken}`, {
    body: buildMetaBody({ descriptor, identity, eventId }),
  }, { provider: 'Meta', descriptor, ctx });
}

// ---------------------------------------------------------------------------
// TikTok — Events API
// ---------------------------------------------------------------------------

/**
 * Build the Events API 2.0 body for one descriptor. Never the v1.2 nesting
 * (`context.user`): TikTok accepts it and reads none of it. `page` is the
 * attribution touch's; with no touch the key is not sent.
 * https://business-api.tiktok.com/portal/docs?id=1771100865818625
 * @param {object} options
 * @param {object} options.descriptor - The resolved provider descriptor.
 * @param {object} options.identity - The identity block (match-data.js).
 * @param {string} options.eventId - The dedupe id.
 * @param {string} options.pixelCode - The brand's TikTok pixel code.
 * @returns {object} The POST body.
 */
function buildTikTokBody({ descriptor, identity, eventId, pixelCode }) {
  const user = {};

  if (identity.tiktokExternalIdHash) {
    // TikTok's Events API reference: "SHA-256 hashing is required" for
    // external_id, where Meta's spec only recommends it. The browser
    // half hashes the same uid the same way, so the two still link.
    user.external_id = identity.tiktokExternalIdHash;
  }
  if (identity.emailHash) {
    user.email = identity.emailHash;
  }
  if (identity.tiktokPhoneHash) {
    // TikTok's own spec: the phone hashed in E.164, WITH the plus: a
    // different digest from Meta's for the same person.
    user.phone = identity.tiktokPhoneHash;
  }
  if (descriptor.userData.ttp) {
    user.ttp = descriptor.userData.ttp;
  }
  if (descriptor.userData.ttclid) {
    user.ttclid = descriptor.userData.ttclid;
  }
  if (identity.ip) {
    user.ip = identity.ip;
  }
  if (identity.userAgent) {
    user.user_agent = identity.userAgent;
  }

  const event = {
    event: descriptor.name,
    // REQUIRED, and in Unix SECONDS: an ISO string belongs in v1.2's
    // `timestamp`, a field 2.0 does not read.
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    user: user,
    properties: descriptor.payload,
  };

  if (descriptor.page) {
    event.page = descriptor.page;
  }

  return {
    // The DESTINATION is named at the top level, never as `data[].pixel_code`: TikTok
    // validates it here first and refuses the fire (code 40002) without it.
    event_source: 'web',
    event_source_id: pixelCode,
    data: [event],
  };
}

function sendTikTok({ descriptor, identity, eventId, ctx, omega }) {
  const pixelCode = omega.config.analytics?.providers?.tiktok?.id;
  const accessToken = env.get('TIKTOK_ACCESS_TOKEN');

  if (!pixelCode || !accessToken) {
    return 'skipped (not configured)';
  }

  return post('https://business-api.tiktok.com/open_api/v1.3/event/track/', {
    headers: { 'Access-Token': accessToken },
    body: buildTikTokBody({ descriptor, identity, eventId, pixelCode }),
  }, { provider: 'TikTok', descriptor, ctx });
}

// The provider id → its transport: one per row whose `serverSender` is true, answering the
// send's own end, or in words why nothing was sent. A new platform joins here, as an adapter,
// and as a row in @omega.js/config's analytics-providers; nothing else in the backend changes.
const SENDERS = {
  google: sendGoogle,
  meta: sendMeta,
  tiktok: sendTikTok,
};

// The provider id → its match block, read out of the body the transport would
// send. Built here rather than tracked alongside, so the log can never claim a
// key the wire does not actually carry. One per row with match keys.
const MATCH_BLOCKS = {
  meta: ({ descriptor, identity, eventId }) => buildMetaBody({ descriptor, identity, eventId }).data[0].user_data,
  tiktok: ({ descriptor, identity, eventId }) => buildTikTokBody({ descriptor, identity, eventId, pixelCode: null }).data[0].user,
};

/**
 * What this fire matches on, for the log: `sent em,external_id; empty ph,fn,…`
 *
 * KEY NAMES ONLY. A hashed email is still that person's email, so no value from
 * a match block ever reaches a log line — the names are what say whether the
 * plumbing is working.
 *
 * @param {string} provider - The provider key.
 * @param {object} fire - `{ descriptor, identity, eventId }`.
 * @returns {string|null} The summary, or null for a provider whose match block
 *   this module does not build (GA4 — the Measurement Protocol helper owns it).
 */
function matchSummary(provider, fire) {
  const accepted = ANALYTICS_PROVIDERS[provider].matchKeys;

  if (!accepted.length) {
    return null;
  }

  const block = MATCH_BLOCKS[provider](fire);
  const sent = accepted.filter((key) => key in block);
  const empty = accepted.filter((key) => !(key in block));

  return `sent ${sent.join(',') || 'nothing'}; empty ${empty.join(',') || 'nothing'}`;
}

/**
 * POST to a platform. The conversion is a side effect of work that already succeeded, so a
 * platform being down is a log line: the promise ends with its answer and never rejects.
 */
function post(url, options, { provider, descriptor, ctx }) {
  return fetch(url, {
    method: 'post',
    response: 'json',
    timeout: 60000,
    tries: 2,
    ...options,
  })
    .then(() => {
      ctx.log(`deliverConversion [${provider}]: ${descriptor.name} delivered`);
    })
    .catch((e) => {
      ctx.error(`deliverConversion [${provider}] failed:`, redactTextForLog(e));
    });
}

/**
 * Wait until every platform of a fire has answered, or failed to.
 *
 * @param {object[]} results - deliverConversion()'s answer
 * @returns {Promise<void>} Never rejects
 */
async function delivered(results) {
  await Promise.all(results.map(({ sending }) => sending));
}

module.exports = {
  deliverConversion,
  delivered,
  // Exported for testing — the payload shapes are the contract with the platforms
  resolveTrackingConsent,
  buildMetaBody,
  buildTikTokBody,
  adapters,
  // Pinned against the provider rows: a sender per serverSender row, a match
  // block per row with match keys
  SENDERS,
  MATCH_BLOCKS,
};
