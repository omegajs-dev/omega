const fetch = require('wonderful-fetch');
const moment = require('moment');
const { v5: uuidv5 } = require('uuid');
const { hashEmail, hashPhoneE164, hashGA4Name, hashGA4Street, ga4Place, ga4PostalCode, ga4Country } = require('../libraries/analytics/match-data.js');
const { redactTextForLog } = require('../helpers/log-redaction.js');
const printAs = require('../helpers/print-as.js');

// The identity the server itself sends as (the boot event)
const SERVER_UUID = '11111111-1111-1111-1111-111111111111';

const UUID_REGEX = /[0-9a-fA-F]{8}\-[0-9a-fA-F]{4}\-[0-9a-fA-F]{4}\-[0-9a-fA-F]{4}\-[0-9a-fA-F]{12}/;
const BLOCKED_USER_AGENTS = [
  /(node-fetch)/ig,
];

// The runs that have said the secret is missing, each by the `meta` all its contexts share
const saidNoSecret = new WeakSet();

/**
 * Analytics: the request service that sends GA4 Measurement Protocol events
 * (`ctx.analytics`) as the request's caller, with the user properties and
 * hashed user data the caller's account and request carry.
 */
class Analytics {
  constructor(ctx) {
    const self = this;

    // Set initialized
    self.initialized = false;

    // Set properties
    self.ctx = ctx;

    // Set request properties
    self.request = {
      ip: self.ctx?.request?.geolocation?.ip || null,
      country: self.ctx?.request?.geolocation?.country || null,
      city: self.ctx?.request?.geolocation?.city || null,
      region: self.ctx?.request?.geolocation?.region || null,
      referrer: self.ctx?.request?.referrer || null,
      userAgent: self.ctx?.request?.client?.userAgent || null,
      language: (self.ctx?.request?.client?.language || '').split(',')[0] || null,
      mobile: self.ctx?.request?.client?.mobile || false,
      platform: self.ctx?.request?.client?.platform || null,
      name: self.ctx?.meta?.name || '',
    }

    // Remove blacklisted user agents
    self.request.userAgent = self.request.userAgent && BLOCKED_USER_AGENTS.some((regex) => self.request.userAgent.match(regex))
      ? null
      : self.request.userAgent;

    // Set options. The identity is the request's caller: the signed-in uid, else
    // the caller's IP, else 'unknown' (forUser() answers for anyone else).
    const options = {
      dataSource: 'server',
      uuid: self.ctx.user.auth.uid || self.request.ip || 'unknown',
      // Skip real analytics in ANY non-production environment (development OR testing) so
      // test/dev runs never pollute GA4. Intentional `!isProduction()` check.
      isDevelopment: !self.ctx.isProduction(),
      pageview: true,
      version: self.ctx.omega.package.version,
      userProperties: {},
    };

    // Set user
    // https://www.optimizesmart.com/how-to-create-and-use-user-properties-in-ga4/
    // https://developers.google.com/analytics/devguides/collection/protocol/ga4/user-properties?client_type=gtag
    // https://support.google.com/analytics/answer/12980150?hl=en&co=GENIE.Platform%3DAndroid
    const authUser = self.ctx?.usage?.user;
    self.userProperties = {
      app_version: {
        value: options.version,
      },
      // browser: {
      //   value: self.request.userAgent,
      // },
      device_category: {
        value: self.request.mobile ? 'mobile' : 'desktop',
      },
      // device_model: {
      //   value: 'None',
      // },
      operating_system: {
        value: self.request.platform,
      },
      // Not sent: os_version, os_with_version
      platform: {
        value: 'web',
      },
      // screen_resolution: {
      //   value: 'None',
      // },
      age: {
        value: authUser?.personal?.birthday?.timestampUNIX
          ? new Date().getUTCFullYear() - new Date(authUser.personal.birthday.timestampUNIX * 1000).getUTCFullYear()
          : 'None',
      },
      country: {
        value: self.request.country,
      },
      city: {
        value: self.request.city,
      },
      gender: {
        value: authUser?.personal?.gender
          ? authUser?.personal?.gender
          : 'None',
      },
      // interests: {
      //   value: 'None',
      // },
      language: {
        value: self.request.language,
      },

      // TODO
      // Add custom events for user properties, like plan ID, etc, draw from self.ctx.usage, etc
      authenticated: {
        value: authUser?.auth?.uid ? true : false,
      },
      subscription_id: {
        value: authUser?.subscription?.product?.id || 'basic',
      },
      subscription_trial_claimed: {
        value: authUser?.subscription?.trial?.claimed || false,
      },
      activity_created: {
        value: moment.utc(authUser?.metadata?.created?.timestampUNIX
          ? authUser?.metadata?.created?.timestamp
          : self.ctx.meta.startTime.timestamp).format('YYYY-MM-DD'),
      },

      // The IP, the user agent and the referrer are event params, set in event() below.
    };

    // The repeated fields ride as BARE STRINGS on purpose: GA4 takes a singular value in
    // place of an array, and an account here never has several.
    // https://developers.google.com/analytics/devguides/collection/ga4/uid-data
    // https://stackoverflow.com/questions/68636233/ga4-measurement-protocol-does-not-display-user-data-location-screen-resolution
    self.userData = {
      // Never hash the RAW value: a match key is the digest of the NORMALIZED one, and a
      // capital or a stray space makes it miss silently. Each key's rule has one home,
      // `libraries/analytics/match-data.js`.
      sha256_email_address: hashEmail(authUser?.auth?.email) || undefined,
      // GA4's Measurement Protocol hashes E.164 WITH the plus, the same digest TikTok takes
      sha256_phone_number: hashPhoneE164(authUser?.personal?.telephone) || undefined,
      // GA4's ADDRESS block, by GA4's own rules and no other platform's: names and street
      // are hashed; city, region, postal code and country go in the CLEAR. The ACCOUNT's own
      // location wins over the request's geolocation, which may be a VPN's exit node.
      address: {
        // Names are normalized before hashing, like the email: GA4 matches the
        // digest of the normalized name, so a raw hash of an account storing `Ada`
        // never meets a platform holding `ada`.
        sha256_first_name: hashGA4Name(authUser?.personal?.name?.first) || undefined,
        sha256_last_name: hashGA4Name(authUser?.personal?.name?.last) || undefined,
        sha256_street: hashGA4Street(authUser?.personal?.location?.street) || undefined,
        city: ga4Place(authUser?.personal?.location?.city || self.request.city) || undefined,
        region: ga4Place(authUser?.personal?.location?.region || self.request.region) || undefined,
        postal_code: ga4PostalCode(authUser?.personal?.location?.postalCode) || undefined,
        country: ga4Country(authUser?.personal?.location?.country || self.request.country) || undefined,
      }
    }

    // Merge user properties
    self.userProperties = {
      ...self.userProperties,
      ...options.userProperties,
    };

    // Set id and secret
    self.analyticsId = self.ctx.omega.config.analytics?.providers?.google?.id;
    self.analyticsSecret = self.ctx.omega.env.get('GOOGLE_ANALYTICS_SECRET');

    // Check if we have the required properties
    if (!self.analyticsId) {
      // Debug-level: a brand with no GA4 id hits this on EVERY construction (once
      // per request, plus every seeded user) and the answer never changes — it is
      // configuration, not news. OMEGA_DEBUG brings it back when you are hunting one.
      self.ctx.debug('analytics(): Not initializing because missing analyticsId', self.analyticsId);
      return;
    } else if (!self.analyticsSecret) {
      // Once a run: a job has one of these for each person it works on
      if (!saidNoSecret.has(self.ctx.meta)) {
        saidNoSecret.add(self.ctx.meta);
        self.ctx.log('analytics(): Not initializing because missing analyticsSecret', self.analyticsSecret);
      }
      return;
    }

    // Automatically convert the supplied uuid to a valid uuid (in case the user supplies something else like an IP or email)
    options.uuid = options.uuid.match(UUID_REGEX)
      ? options.uuid
      : self.generateId(options.uuid);

    // Attach options
    self.options = options;

    // Set initialized
    self.initialized = true;

    // Send pageview if enabled
    // .. Removed
  }

  /**
   * This request's analytics, sending as another identity (an order's owner, the
   * server itself): the request, user properties and user data stay this one's.
   * @param {string} uuid - the identity; a non-uuid (an IP, an id) is hashed into one.
   * @returns {Analytics} a copy bound to that identity.
   */
  forUser(uuid) {
    const self = this;
    const other = Object.assign(Object.create(Analytics.prototype), self);

    // Uninitialized (no GA4 id or secret) sends nothing, so there is no id to mint
    if (self.initialized) {
      const id = uuid || self.request.ip || SERVER_UUID;

      other.options = {
        ...self.options,
        uuid: id.match(UUID_REGEX) ? id : self.generateId(id),
      };
    }

    return other;
  }

  generateId(id) {
    const self = this;
    const ctx = self.ctx;
    const options = self.options;
    const request = self.request;
    const userProperties = self.userProperties;
    const userData = self.userData;

    // Get namespace
    const namespace = ctx.omega.env.get('OMEGA_NAMESPACE') || undefined;

    // Generate id
    return id && namespace
      ? uuidv5(id, namespace)
      : undefined;
  }

  event(payload, params) {
    const self = this;
    const ctx = self.ctx;
    const options = self.options;
    const request = self.request;
    const userProperties = self.userProperties;
    const userData = self.userData;

    // https://support.google.com/analytics/answer/13316687?hl=en#zippy=%2Cweb
    // https://support.google.com/analytics/answer/9268042?sjid=4476481583372132143-NC
    // https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference/events#screen_view
    // Support both: event({ name, params }) and event('name', params)
    if (typeof payload === 'string') {
      payload = { name: payload, params: params || {} };
    }
    payload = payload || {};

    // Fix event name
    payload.name = `${payload.name}`
      // Replace anything not a letter, number, or underscore with an underscore
      .replace(/[^a-zA-Z0-9_]/g, '_')
      // Remove leading and trailing underscores
      .replace(/^_+|_+$/g, '')
      // Remove multiple underscores
      .replace(/_+/g, '_');

    // Fix event params
    payload.params = payload.params || {};

    // Check if initialized
    if (!self.initialized) {
      return self;
    } else if (options.isDevelopment) {
      ctx.log('analytics().event(): Skipping because in development', options.uuid, JSON.stringify(payload));
      return self;
    }

    // https://stackoverflow.com/questions/71871458/how-to-send-user-properties-to-measurement-protocol-google-analytics-4

    // USer properties
    // https://developers.google.com/analytics/devguides/collection/protocol/ga4/user-properties?client_type=gtag

    // raw
    // https://stackoverflow.com/questions/69105735/google-analytics-4-measurement-protocol-api-used-without-gtag-js-or-firebase

    // Fix payload
    payload.params.event_source = options.dataSource;
    payload.params.page_location = request.name; // Supposed to be domain
    // payload.params.page_location = `${INSERT DOMAIN HERE}${request.name}`; // Supposed to be domain
    payload.params.page_title = request.name; // Supposed to be title
    payload.params.ip_override = request.ip;
    payload.params.user_agent = request.userAgent;
    payload.params.page_referrer = request.referrer;
    // https://stackoverflow.com/questions/70708893/google-analytics-4-measurement-protocol-shows-events-but-no-users/71811327#71811327
    payload.params.engagement_time_msec = Date.now() - ctx.startedAt;
    // payload.params.engagement_time_msec = 1;
    payload.params.debug_mode = false;
    payload.params.session_id = ctx.id;
    // The campaign params (campaign, source, medium, term, content) arrive in the caller's
    // payload, put there by @omega.js/analytics' GA4 adapter. Never set them here.

    // City and country sent as event params, a worked example:
    // https://stackoverflow.com/questions/75998626/city-is-not-populating-in-ga4-measurement-protocol-api

    // Build url and body
    const url = `https://www.google-analytics.com/mp/collect?measurement_id=${self.analyticsId}&api_secret=${self.analyticsSecret}`;
    const body = {
      client_id: self.options.uuid,
      user_id: self.options.uuid,
      // timestamp_micros: new Date().getTime() * 1000,
      user_properties: userProperties,
      user_data: userData,
      // consent: {},
      // non_personalized_ads: false,
      events: [payload],
    }

    // Log full payload
    if (ctx.isDevelopment()) {
      ctx.log('analytics().event(): Sending...', url, JSON.stringify(body));
    }

    // Send event. Its end can be waited for, since a function that ends first may never send it
    self.sending = fetch(url, {
      method: 'post',
      response: 'text',
      tries: 2,
      timeout: 60000,
      // headers: {
      //   "Content-Type": "application/json"
      // },
      body: body,
    })
    .then((r) => {
      if (ctx.isDevelopment()) {
        ctx.log('analytics().event(): Success', r);
      }
    })
    .catch((e) => {
      ctx.error('analytics().event(): Failed', redactTextForLog(e));
    });

    // Return
    return self;
  }
}

// Unlike gtag, the Measurement Protocol never hashes for us: every field named `sha256_`
// takes a SHA256 hex digest only, from `libraries/analytics/match-data.js`.

// A print shows only whether this sends, never the GA4 secret, the user data or
// the ctx; a forUser() copy shares the prototype, so it prints the same way
printAs(Analytics, (analytics) => ({
  initialized: analytics.initialized,
}));

Analytics.SERVER_UUID = SERVER_UUID;

module.exports = Analytics;
