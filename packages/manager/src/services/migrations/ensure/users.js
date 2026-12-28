/**
 * Users collection migration: converges every user document to the
 * @omega.js/account user schema, whose record, validation shape and null
 * defaults lib/user-schema.js derives. Fix order is load-bearing: the moves and
 * the consent/attribution backfills run ahead of the defaults backfill, which
 * would otherwise write the empty values they read; dynamic values
 * (affiliate.code, api.*) are minted per document after it. One company's
 * historical damage repairs stay in omega-manager: this converges the schema.
 */
const { randomUUID, randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const chalk = require('chalk').default;
const { OVERRIDES_KEY } = require('@omega.js/account/features');
const { stamp } = require('@omega.js/account/stamp');
const { upperFirst } = require('@omega.js/client/modules/text-case.js');
const { getAtPath } = require('@omega.js/config');
const { deepMerge, isPlainObject } = require('@omega.js/config/merge');

const { runMigration, isExecute, FieldValue } = require('../lib/migration-runner.js');
const { createMetadataFix } = require('../lib/ensure-metadata.js');
const { validateDocument } = require('../lib/schema-validator.js');
const { createSanitizeFix } = require('../lib/sanitize-strings.js');
const { createAttributionFoldFix } = require('../lib/attribution-touch.js');
const { DEFAULT_USER, USER_VALIDATION, RESET_DEFAULTS, nullableStringFields } = require('../lib/user-schema.js');

const DAY_SECONDS = 24 * 60 * 60;

// The branches whose legacy defaults wrote '' and the old sentinels
const SENTINEL_FIELDS = [...nullableStringFields('activity'), ...nullableStringFields('personal')];

/** The counters under a record's `usage`: `overrides` beside them holds an account's extra limits. */
function usageCounters(usage) {
  return Object.entries(isPlainObject(usage) ? usage : {})
    .filter(([key, values]) => key !== OVERRIDES_KEY && isPlainObject(values));
}

/**
 * Generate a random alphanumeric ID (matches nanoid with URL-safe alphabet minus _ and -)
 */
function generateId(size = 7) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = randomBytes(size);
  let result = '';
  for (let i = 0; i < size; i++) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

/**
 * Whether one provider's `connections` entry is a record in the OLD one-level
 * shape: its own top level holds a `type` string and a `token` object. Anything
 * else is the map keyed by identity id, and is left as it is.
 */
function isOneLevelConnection(entry) {
  return typeof entry.type === 'string' && !!entry.token && typeof entry.token === 'object';
}

// The fields an old one-level record holds at the provider's own top level. An
// account connected before the migration ran sits keyed BESIDE them
const ONE_LEVEL_FIELDS = ['type', 'token', 'identity', 'updated', 'refreshing'];

/**
 * Split one provider's entry into the old record's own fields and everything
 * else beside them (keyed accounts written since), each a copy.
 */
function splitOneLevelConnection(entry) {
  const old = {};
  const beside = {};

  for (const [key, value] of Object.entries(entry)) {
    (ONE_LEVEL_FIELDS.includes(key) ? old : beside)[key] = value;
  }

  return { old, beside };
}

/**
 * Whether an account is so new that its sign-up can still be under way: what its record does
 * not say yet, the person's own browser is about to.
 */
function isSigningUp(data) {
  return Date.now() / 1000 - data.metadata?.created?.timestampUNIX < DAY_SECONDS;
}

/**
 * Users collection migration handler.
 *
 * @param {Object} context - Handler context (authAdmin + firestore from setup)
 * @returns {Object} Migration results
 */
module.exports = async function ensureUsers(context) {
  const { brandId, brandConfig, authAdmin } = context;

  // Cache auth lookups to avoid redundant API calls within a single migration run
  const authCache = new Map();

  // Cache affiliate code lookups: UID → affiliateCode or null
  const affiliateCache = new Map();

  /**
   * Resolve a UID to the user's affiliate.code via DB lookup (cached).
   * Returns the affiliate code string, or null if user not found / has no code.
   * A read that failed throws: the link must not go for want of an answer.
   */
  async function resolveAffiliateCode(db, uid) {
    if (affiliateCache.has(uid)) {
      return affiliateCache.get(uid);
    }

    const referrer = await db.getDoc(`users/${uid}`);
    const code = referrer?.affiliate?.code || null;
    affiliateCache.set(uid, code);
    return code;
  }

  return runMigration(context, {
    collection: 'users',

    fixes: [
      // Fix 0: Delete orphaned user docs (no matching Firebase Auth user).
      // Caches the user record (or null) so later fixes can read metadata.creationTime.
      async (data, doc) => {
        const uid = data.auth?.uid || doc.id;

        if (authCache.has(uid)) {
          return authCache.get(uid) ? null : { __delete__: true, reason: 'orphaned auth user' };
        }

        const MAX_RETRIES = 5;
        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
          try {
            const userRecord = await authAdmin.getUser(uid);
            authCache.set(uid, userRecord);
            return userRecord ? null : { __delete__: true, reason: 'orphaned auth user' };
          } catch (error) {
            // Retry on transient errors; missing users are a null return, not a throw
            if (attempt < MAX_RETRIES) {
              await new Promise((r) => setTimeout(r, 1000 * attempt));
              continue;
            }
            throw error;
          }
        }
      },

      // Fix 1: plan → subscription
      (data) => {
        if (data.plan === undefined) {
          return null;
        }

        const updates = { plan: FieldValue.delete() };

        // Merge plan into subscription (subscription takes precedence if both exist)
        if (data.subscription === undefined) {
          updates.subscription = data.plan;
        }

        return updates;
      },

      // Fix 2: subscription.id (flat string) → subscription.product (object)
      (data) => {
        if (!data.subscription || typeof data.subscription.id !== 'string') {
          return null;
        }

        const id = data.subscription.id;
        const name = (typeof data.subscription.name === 'string')
          ? data.subscription.name
          : upperFirst(id);

        const updates = {
          'subscription.product': { id, name },
          'subscription.id': FieldValue.delete(),
        };

        if (typeof data.subscription.name === 'string') {
          updates['subscription.name'] = FieldValue.delete();
        }

        return updates;
      },

      // Fix 3: trial.activated → trial.claimed
      (data) => {
        if (data.subscription?.trial?.activated === undefined) {
          return null;
        }
        return {
          'subscription.trial.claimed': data.subscription.trial.activated,
          'subscription.trial.activated': FieldValue.delete(),
        };
      },

      // Fix 4: oauth2 → connections, each record stamped with its KIND and given
      // the `identity.id` the connections route matches on. With both keys
      // present `connections` wins, as the newer. The id BACKFILL covers an
      // existing `connections` map too: a doc moved earlier never gained one.
      (data) => {
        const hasLegacy = data.oauth2 !== undefined;
        const existing = (data.connections && typeof data.connections === 'object') ? data.connections : {};

        if (!hasLegacy && Object.keys(existing).length === 0) {
          return null;
        }

        const legacy = (data.oauth2 && typeof data.oauth2 === 'object') ? data.oauth2 : {};
        const moved = { ...existing };

        for (const [provider, record] of Object.entries(legacy)) {
          if (provider in moved) {
            continue;
          }

          moved[provider] = (record && typeof record === 'object')
            ? { ...record, type: 'oauth2' }
            : record;
        }

        // A record written before the id existed carries whatever its provider
        // answered: Google's `sub`, Kick's numeric `user_id`. The id is filled
        // in beside them — as a STRING, which is what the query compares — and
        // nothing is deleted: the identity is stored as the provider gave it.
        let backfilled = false;

        for (const [provider, record] of Object.entries(moved)) {
          if (!record || typeof record !== 'object') {
            continue;
          }

          const identity = record.identity;

          if (!identity || typeof identity !== 'object' || typeof identity.id === 'string') {
            continue;
          }

          const stableId = identity.sub ?? identity.user_id ?? identity.id;

          if (stableId === undefined || stableId === null || stableId === '') {
            continue;
          }

          // A COPY, never a mutation of the document data this audit is reading
          moved[provider] = { ...record, identity: { ...identity, id: `${stableId}` } };
          backfilled = true;
        }

        if (!hasLegacy) {
          return backfilled ? { connections: moved } : null;
        }

        return { connections: moved, oauth2: FieldValue.delete() };
      },

      // Fix 4b: one record per provider → a map keyed by identity id, so a user
      // can hold several accounts of one provider. Only the old record's own
      // fields move (an account keyed beside them stays put), and a provider
      // already keyed is left alone, so a second run writes nothing.
      (data, doc) => {
        const existing = (data.connections && typeof data.connections === 'object') ? data.connections : {};
        const keyed = { ...existing };
        const logs = [];
        let changed = false;

        const logDrop = (provider, reason) => {
          const what = `connections.${provider} of ${data.auth?.uid || doc.id}: ${reason}`;

          logs.push(isExecute(context)
            ? `          ${chalk.red('🗑')} ${chalk.red(`Dropped ${what}`)}`
            : `          ${chalk.yellow('~')} ${chalk.yellow(`Would drop ${what}`)}`);
        };

        for (const [provider, record] of Object.entries(existing)) {
          if (!record || typeof record !== 'object' || !isOneLevelConnection(record)) {
            continue;
          }

          const { old, beside } = splitOneLevelConnection(record);
          const id = old.identity?.id;
          const reconnected = beside[id]?.token && typeof beside[id].token === 'object';

          // Fix 4 has already filled every id a record can yield, so one still
          // missing has nothing to key it under and no route could address it.
          // A record already keyed under the same id is the user's reconnect: it wins
          if (typeof id !== 'string' || !id) {
            logDrop(provider, 'no identity.id to key it under');
          } else if (reconnected) {
            logDrop(provider, `a newer record already sits under ${id}`);
          } else {
            beside[id] = old;
          }

          if (Object.keys(beside).length) {
            keyed[provider] = beside;
          } else {
            delete keyed[provider];
          }

          changed = true;
        }

        return changed ? { connections: keyed, __logs__: logs } : null;
      },

      // Fix 5: Remove deprecated fields
      (data) => {
        const updates = {};
        let hasUpdates = false;

        if (data.subscription?.payment?.active !== undefined) {
          updates['subscription.payment.active'] = FieldValue.delete();
          hasUpdates = true;
        }

        if (data.subscription?.limits !== undefined) {
          updates['subscription.limits'] = FieldValue.delete();
          hasUpdates = true;
        }

        if (data.subscription?.payment?.ignoreUntil !== undefined) {
          updates['subscription.payment.ignoreUntil'] = FieldValue.delete();
          hasUpdates = true;
        }

        if (data.subscription?.payment?.method !== undefined) {
          updates['subscription.payment.method'] = FieldValue.delete();
          hasUpdates = true;
        }

        if (data.subscription?.trial?.date !== undefined) {
          updates['subscription.trial.date'] = FieldValue.delete();
          hasUpdates = true;
        }

        if (data.affiliate?.referredBy !== undefined) {
          updates['affiliate.referredBy'] = FieldValue.delete();
          hasUpdates = true;
        }

        return hasUpdates ? updates : null;
      },

      // Fix 6: Fix affiliate.referrals from object to array,
      // and migrate affiliate.referrer → attribution.affiliate.code
      // NOTE: affiliate.referrer stored the referrer's UID, not their affiliate code.
      // We resolve the UID to the actual affiliate code via DB lookup.
      async (data, doc, db) => {
        const updates = {};
        let hasUpdates = false;

        if (data.affiliate?.referrals && !Array.isArray(data.affiliate.referrals)) {
          updates['affiliate.referrals'] = [];
          hasUpdates = true;
        }

        if (data.affiliate?.referrer !== undefined) {
          // Migrate to attribution.affiliate.code if not already set
          if (data.affiliate.referrer && !data.attribution?.affiliate?.code) {
            const resolved = await resolveAffiliateCode(db, data.affiliate.referrer);
            if (resolved) {
              updates['attribution.affiliate.code'] = resolved;
            }
          }
          updates['affiliate.referrer'] = FieldValue.delete();
          hasUpdates = true;
        }

        return hasUpdates ? updates : null;
      },

      // Fix 7: Migrate legacy timestamps → metadata.created/updated
      // Falls back to the document's server createTime/updateTime if no legacy fields exist
      createMetadataFix({
        legacyCreatedFields: ['activity.created', 'created'],
        legacyUpdatedFields: ['activity.lastActivity', 'updated'],
      }),

      // Fix 8: Reconcile metadata.created against Firebase Auth's creationTime.
      // Auth is the canonical source for account creation — if the doc's value differs,
      // overwrite with auth's. The user record was cached in Fix 0 so no extra API call.
      (data, doc) => {
        const uid = data.auth?.uid || doc.id;
        const userRecord = authCache.get(uid);
        const creationTime = userRecord?.metadata?.creationTime;
        if (!creationTime) {
          return null;
        }

        const created = stamp(creationTime);

        if (data.metadata?.created?.timestampUNIX === created.timestampUNIX) {
          return null;
        }

        return { 'metadata.created': created };
      },

      // Fix 9: Backfill auth.uid and auth.email when missing, from Fix 0's cached
      // Firebase Auth record. A user can reach Firestore without the signup
      // trigger ever running: it was dropped, or middleware alone built the doc.
      (data, doc) => {
        const uid = data.auth?.uid || doc.id;
        const userRecord = authCache.get(uid);
        if (!userRecord) {
          return null;
        }

        const updates = {};
        if (!data.auth?.uid) {
          updates['auth.uid'] = uid;
        }
        if (!data.auth?.email && userRecord.email) {
          updates['auth.email'] = userRecord.email;
        }

        return Object.keys(updates).length > 0 ? updates : null;
      },

      // Fix 10: Flatten personal.company from string to object
      (data) => {
        if (typeof data.personal?.company !== 'string') {
          return null;
        }
        return {
          personal: {
            ...data.personal,
            company: { name: data.personal.company || null, position: null },
          },
        };
      },

      // Fix 11: Backfill consent for an account from before there was a consent record: its
      // sign-up was the agreement. A status, "revoked" too, is an answer, and none is written
      // over. Runs before the defaults backfill, whose empty values would read as one;
      // metadata.created is finalized by Fix 7/8.
      (data) => {
        if (data.consent?.legal?.status || isSigningUp(data)) {
          return null;
        }

        const createdTimestamp = data.metadata?.created?.timestamp || null;
        const createdTimestampUNIX = data.metadata?.created?.timestampUNIX || null;
        const ip = data.activity?.geolocation?.ip || null;
        const brandName = brandConfig?.brand?.name || brandId;
        const legalText = `I agree to ${brandName}'s Terms of Service and Privacy Policy.`;
        const marketingText = `I agree to receive product updates, newsletters, and marketing communications from ${brandName}. You can unsubscribe anytime.`;

        return {
          'consent.legal.status': 'granted',
          'consent.legal.grantedAt.timestamp': createdTimestamp,
          'consent.legal.grantedAt.timestampUNIX': createdTimestampUNIX,
          'consent.legal.grantedAt.source': 'signup',
          'consent.legal.grantedAt.ip': ip,
          'consent.legal.grantedAt.text': legalText,
          ...(data.consent?.marketing?.status ? {} : {
            'consent.marketing.status': 'granted',
            'consent.marketing.grantedAt.timestamp': createdTimestamp,
            'consent.marketing.grantedAt.timestampUNIX': createdTimestampUNIX,
            'consent.marketing.grantedAt.source': 'signup',
            'consent.marketing.grantedAt.ip': ip,
            'consent.marketing.grantedAt.text': marketingText,
          }),
        };
      },

      // Fix 11b: An account that agreed is a finished one: a sign-up writes both at once, so one
      // without the flag is from before it, and its next visit would send a new account's mails.
      (data) => {
        const isFinished = data.flags?.signupProcessed === true;

        if (data.consent?.legal?.status !== 'granted' || isFinished || isSigningUp(data)) {
          return null;
        }

        return { 'flags.signupProcessed': true };
      },

      // Fix 12: Reconcile the date of an agreement made at sign-up against metadata.created,
      // which Fix 8 has just corrected: the two are one moment. One made later, on the terms
      // page or the account page, keeps the date it was made.
      (data) => {
        const createdTimestamp = data.metadata?.created?.timestamp;
        const createdTimestampUNIX = data.metadata?.created?.timestampUNIX;
        if (!createdTimestamp || !createdTimestampUNIX) {
          return null;
        }

        const updates = {};
        for (const kind of ['legal', 'marketing']) {
          const grantedAt = data.consent?.[kind]?.grantedAt;
          if (grantedAt?.source !== 'signup') {
            continue;
          }
          if (grantedAt.timestampUNIX !== createdTimestampUNIX) {
            updates[`consent.${kind}.grantedAt.timestamp`] = createdTimestamp;
            updates[`consent.${kind}.grantedAt.timestampUNIX`] = createdTimestampUNIX;
          }
        }

        return Object.keys(updates).length > 0 ? updates : null;
      },

      // Fix 13: Fold the legacy attribution.utm blob → attribution.first/last.
      // Runs before the defaults backfill for the same reason Fix 11 does: once
      // the backfill has written the empty touches, the fold reads them as an
      // earlier migration's work and drops the blob it should have folded.
      createAttributionFoldFix(),

      // Fix 14: Backfill all missing fields with defaults
      (data) => {
        // A copy for each person: the next fix writes their own key and code into it
        const merged = deepMerge(DEFAULT_USER, data);

        // Build flat update object for only the top-level keys that changed
        // Compared deeply, so a key-order difference is not drift
        const updates = {};
        for (const key of Object.keys(DEFAULT_USER)) {
          if (!isDeepStrictEqual(data[key], merged[key])) {
            updates[key] = merged[key];
          }
        }

        return Object.keys(updates).length > 0 ? updates : null;
      },

      // Fix 15: Generate dynamic values for empty fields
      // The @omega.js/backend user schema generates these at signup: affiliate.code, api.clientId, api.privateKey
      (data) => {
        const updates = {};
        let hasUpdates = false;

        if (!data.affiliate?.code) {
          updates['affiliate.code'] = generateId(7);
          hasUpdates = true;
        }

        if (!data.api?.clientId) {
          updates['api.clientId'] = randomUUID();
          hasUpdates = true;
        }

        if (!data.api?.privateKey) {
          updates['api.privateKey'] = randomBytes(32).toString('hex');
          hasUpdates = true;
        }

        return hasUpdates ? updates : null;
      },

      // Fix 16: Normalize empty strings and old sentinel values to null
      // Old defaults used '' for unknown strings and '127.0.0.1'/'ZZ'/'Unknown' for geolocation
      (data) => {

        const SENTINEL_VALUES = new Set(['', '127.0.0.1', 'ZZ', 'Unknown']);

        const updates = {};
        let hasUpdates = false;

        for (const path of SENTINEL_FIELDS) {
          const value = getAtPath(data, path);

          if (typeof value === 'string' && SENTINEL_VALUES.has(value)) {
            updates[path] = null;
            hasUpdates = true;
          }
        }

        return hasUpdates ? updates : null;
      },

      // Fix 17: Recursively trim whitespace from all string values
      createSanitizeFix(),

      // Fix 18: Reset null values to their correct defaults for non-nullable fields
      (data) => {
        const updates = {};
        let hasUpdates = false;

        for (const [path, defaultValue] of Object.entries(RESET_DEFAULTS)) {
          const value = getAtPath(data, path);

          if (value === null || (typeof defaultValue === 'number' && value === '')) {
            updates[path] = defaultValue;
            hasUpdates = true;
          }
        }

        return hasUpdates ? updates : null;
      },

      // Fix 19: Migrate usage.*.period → usage.*.monthly + add usage.*.daily
      // Sets the whole usage.{metric} object to avoid dot-notation conflicts with Fix 20
      (data) => {
        const updates = {};
        let hasUpdates = false;

        for (const [metric, values] of usageCounters(data.usage)) {
          const needsPeriodMigrate = values.period !== undefined;
          const needsDailyBackfill = values.daily === undefined;

          if (!needsPeriodMigrate && !needsDailyBackfill) {
            continue;
          }

          // Build the corrected object (removing period, adding monthly/daily)
          const corrected = { ...values };

          if (needsPeriodMigrate) {
            corrected.monthly = (corrected.monthly || 0) + (corrected.period || 0);
            delete corrected.period;
          }

          if (needsDailyBackfill) {
            corrected.daily = 0;
          }

          updates[`usage.${metric}`] = corrected;
          hasUpdates = true;
        }

        return hasUpdates ? updates : null;
      },

      // Fix 20: Delete any usage key where total == 0 (unused placeholder)
      // @omega.js/backend creates usage keys on first use — no need for zero-total placeholders.
      (data) => {
        const updates = {};
        let hasUpdates = false;

        for (const [key, values] of usageCounters(data.usage)) {
          if ((values.total || 0) === 0) {
            updates[`usage.${key}`] = FieldValue.delete();
            hasUpdates = true;
          }
        }

        return hasUpdates ? updates : null;
      },
    ],

    validate: (data) => {
      return validateDocument(data, USER_VALIDATION);
    },
  });
};
