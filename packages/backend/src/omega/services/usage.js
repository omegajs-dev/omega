/**
 * Usage: the counted-feature gate (docs/backend/usage-rate-limiting.md). ONE call does
 * the whole job:
 *
 *   const left = await ctx.usage.consume('saves');   // throws a 429 over limit
 *
 * Every number (the limit, the day share, what is left) comes from @omega.js/account's
 * features module, never from here: the browser's account page reads the same one, so
 * the two can never disagree.
 */

const { User } = require('../helpers/account.js');
const { networkOf } = require('../helpers/address.js');
const printAs = require('../helpers/print-as.js');
const { resolvedLimit } = require('../helpers/resolved-config.js');
const { mergeAllExisting } = require('../libraries/existing-doc.js');
const { lookUp } = require('../libraries/look-up.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');

// @omega.js/account is a private workspace package, and the vendor hook rewrites this
// specifier in dist/ only: where src/ runs without the workspace link, fall back to the
// copy vendored into dist/. The same two-step helpers/account.js makes.
let features;
try {
  features = require('@omega.js/account/features');
} catch (e) {
  features = require('../../../dist/vendor/account/features.js');
}

// Where an anonymous key's counters live when the brand stores them in
// Firestore (the default): one document per key, wiped daily by the cron.
const ANONYMOUS_COLLECTION = 'usage';

// The record beside them that counts everybody who is not signed in together, one for each day
// (UTC): `signed-out-2026-05-14`, `{ daily, told }`. And where a brand sets how high it goes
const signedOutKey = (now) => `signed-out-${features.periodStart('day', now).toISOString().slice(0, 10)}`;
const SIGNED_OUT_LIMIT = 'usage.signedOut.maxPerDay';
const SIGNED_OUT_FULL = 'Today\'s uses for visitors who are not signed in are all taken. Sign in to go on, or try again tomorrow.';

// Where a key's record stands in the local store. A list, since an address holds dots
const localPath = (key, ...rest) => ['users', key, 'usage', ...rest];

/**
 * A feature's counters after some more uses: the one sum made in this process,
 * for the numbers a request holds and for the local store. Firestore makes its own.
 * It starts from the numbers the limit is checked by: 0 for a day or a month that is over.
 * @param {object} usage - What was counted so far, feature id → counters
 * @param {string} feature - Feature id
 * @param {number} amount - How many uses more
 * @param {object} last - The stamp of the last use, the moment it is counted at
 * @returns {object} The feature's counters, a new object
 */
function addUses(usage, feature, amount, last) {
  const { monthly, daily, total } = features.featureCounters({ usage }, feature, new Date(last.timestamp));

  return {
    ...usage[feature],
    monthly: monthly + amount,
    daily: daily + amount,
    total: total + amount,
    last,
  };
}

/**
 * The counted-feature gate for one request (`ctx.usage`), a request service.
 */
class Usage {
  /**
   * A counter for one request. Synchronous and I/O-free: nothing is read
   * until the first consume/read, so a route that never counts pays nothing.
   * @param {object} ctx - the request Context (the caller, the log, the Omega instance)
   */
  constructor(ctx) {
    this.ctx = ctx;

    // The request defaults (see configure()); the framework's own admin key always bypasses
    this.options = {
      unauthenticatedMode: 'firestore',
      whitelistKeys: [ctx.omega.env.get('OMEGA_ADMIN_KEY')],
      today: undefined,
      log: false,
    };

    // The anonymous key this counter counts against, or null for the signed-in
    // user. Set ONLY by forKey(), never inferred from a request.
    this.key = null;

    // Whether that key is the request's own address by Cloudflare's header (`addressFrom`)
    this.claimed = false;

    // The account uid this counter counts against, or null for the caller. Set
    // ONLY by forUser().
    this.uid = null;

    // The account (or the keyed counter document) the counters live on, resolved
    // on first use.
    this.user = null;
    this.resolved = false;

    // The features whose records may hold numbers of a day or a month that is over, until
    // clearLeftovers() has looked (see count())
    this.leftoverFeatures = new Set();

    this.storage = null;
  }

  /**
   * Override this counter's options (the constructor holds the request defaults).
   *
   * @param {object} [options] - Counter options
   * @param {string} [options.unauthenticatedMode] - 'firestore' (default) or 'local', for keyed counters
   * @param {string[]} [options.whitelistKeys] - More API keys that never get refused
   * @param {Date} [options.today] - The day being counted (tests)
   * @param {boolean} [options.log] - Log the counter lines
   * @returns {Usage} this
   */
  configure(options) {
    const self = this;

    options = options || {};

    Object.assign(self.options, options, {
      whitelistKeys: self.options.whitelistKeys.concat(options.whitelistKeys || []),
    });

    return self;
  }

  /**
   * A counter for an anonymous key (an IP, an installation id) — a SEPARATE
   * counter, so a signed-in user's own counters are never moved into the
   * anonymous store by a caller that only meant to rate-limit by address.
   *
   * Keyed counters are day-only in practice: the nightly job deletes the visitors'
   * records (docs/backend/usage-rate-limiting.md). An address is counted by its
   * network, so everybody on one home connection is one caller.
   *
   * @param {string} key - The key to count against
   * @returns {Usage} A new counter bound to that key
   */
  forKey(key) {
    const self = this;

    const keyed = self.fork();
    const { request } = self.ctx;

    keyed.key = networkOf(`${key || 'unknown'}`);
    keyed.claimed = request?.addressFrom === 'claimed' && request.geolocation.ip === key;

    return keyed;
  }

  /**
   * A counter for ANOTHER account, `users/{uid}`: its plan, its overrides, its
   * counters and its mirrors, inside a request made by someone else. The
   * caller's roles are not checked; the route decides who may charge whom.
   *
   * Synchronous and I/O-free like forKey(): the account is read on the first
   * consume/read, and a uid with no document throws a 404 there.
   *
   * @param {string} uid - The account to count against
   * @returns {Usage} A new counter bound to that account
   * @throws {Error} When uid is missing or not a string (a programmer error)
   */
  forUser(uid) {
    const self = this;

    if (typeof uid !== 'string' || !uid) {
      throw new Error(`usage: forUser(uid) needs a uid string, got ${JSON.stringify(uid)}`);
    }

    const bound = self.fork();

    bound.uid = uid;

    return bound;
  }

  /**
   * A new counter on the same request with this one's options copied, so a
   * whitelist added to one never reaches the other.
   * @returns {Usage} The new counter, bound to nothing yet
   */
  fork() {
    const self = this;

    const forked = new Usage(self.ctx);

    forked.options = { ...self.options, whitelistKeys: [...self.options.whitelistKeys] };

    return forked;
  }

  /**
   * The brand's feature catalog.
   * @returns {object} config.features, keyed by feature id
   */
  catalog() {
    const self = this;

    return self.ctx.omega.config.features || {};
  }

  /**
   * The product whose numbers apply: the account's RESOLVED plan (a cancelled or
   * suspended subscription resolves to the free tier), else `basic`.
   * @param {string} [id] - Force a specific product id
   * @returns {object} The catalog entry, or {}
   */
  getProduct(id) {
    const self = this;

    // A keyed counter's document carries no subscription, so it is basic
    id = id || (self.key ? 'basic' : self.user.plan);

    return features.resolveProduct(id, { products: self.ctx.omega.config.payment?.products });
  }

  /**
   * Resolve the account (or the keyed counter document) this counter counts on.
   * Runs at most once — every consume/read awaits it first.
   * @returns {Promise<Usage>} this
   */
  async resolve() {
    const self = this;

    if (self.resolved) {
      return self;
    }

    if (self.key) {
      self.user = { usage: await self.loadKeyed(self.key) };
    } else if (self.uid) {
      self.user = await self.loadAccount();
    } else {
      // authenticate() settles ONCE per request: when the pipeline already
      // authenticated it, this is that same answer, never a second token
      // verify and user doc read
      self.user = await self.ctx.authenticate();
    }

    // A signed-OUT caller still resolves to a full account SHAPE (uid null), so without
    // this the write would land on `users/null`, one document every anonymous caller
    // shares. Never route it to the anonymous store instead: that counting is explicit.
    if (!self.key && !self.user?.auth?.uid) {
      throw new Error('usage: no signed-in account to count against; use usage.forKey(<key>) for anonymous callers');
    }

    self.resolved = true;

    // Log — the counters this counter arrived with, never the document holding
    // them: it carries api.privateKey, consent and attribution, and a backend
    // line lands in Cloud Logging for the whole retention window.
    self.log(`Usage.resolve(): Resolved ${self.key || self.user?.auth?.uid || 'unauthenticated'}`, self.user?.usage);

    return self;
  }

  /**
   * The account a forUser() counter counts on, read once. Never healed or
   * created: a uid with no document is a 404, and nothing is written.
   * @returns {Promise<User>} The account at users/{uid}
   * @throws {Error} 404 when users/{uid} does not exist, 503 when it cannot be read
   */
  async loadAccount() {
    const self = this;

    const ref = self.ctx.omega.firebase.admin.firestore().doc(`users/${self.uid}`);
    const data = (await lookUp(() => ref.get())).data();

    if (!data) {
      throw self.ctx.report(`usage: no account at users/${self.uid}`, { code: 404 });
    }

    return new User(data, { uid: self.uid });
  }

  /**
   * The store of anonymous keys in `unauthenticatedMode: 'local'`, one object per process.
   * @returns {object} The store (services/storage.js)
   */
  localStore() {
    const self = this;

    self.storage = self.storage || self.ctx.omega.storage({ name: ANONYMOUS_COLLECTION, temporary: true, clear: false, log: false });

    return self.storage;
  }

  /**
   * One record of the anonymous store: an anonymous key's, or everybody's together.
   * @param {string} key - The key, or a day's signedOutKey()
   * @returns {Promise<object>} feature id → counters, or `{ daily, told }`; {} with no record
   * @throws {Error} 503 when the record cannot be read: never taken for "nothing used"
   */
  async loadKeyed(key) {
    const self = this;

    if (self.options.unauthenticatedMode !== 'firestore') {
      // A copy: the store hands out its own object, and count() would already move it
      return structuredClone(self.localStore().get(localPath(key), {}).value());
    }

    const ref = self.ctx.omega.firebase.admin.firestore().doc(`${ANONYMOUS_COLLECTION}/${key}`);
    // Whose the record is stands beside the counters, and counts nothing
    const { owner, ...counters } = (await lookUp(() => ref.get())).data() || {};

    return counters;
  }

  /**
   * What this account's state is for a feature, WITHOUT counting: the effective
   * limit (overrides applied), both counters, and what is left of each.
   * @param {string} feature - Feature id from the catalog
   * @returns {Promise<object>} { id, name, limit, used, left, day: { limit, used, left }, ... }
   */
  async read(feature) {
    const self = this;

    await self.resolve();

    return self.state(feature);
  }

  /**
   * The resolved feature state, from what is already loaded (no I/O).
   * @param {string} feature - Feature id from the catalog
   * @returns {object} @omega.js/account's resolveFeature shape
   */
  state(feature) {
    const self = this;

    return features.resolveFeature(feature, {
      catalog: self.catalog(),
      product: self.getProduct(),
      account: self.user,
      now: self.options.today,
    });
  }

  /**
   * The state of a counter running against an EXPLICIT limit rather than the
   * plan's — same shape as state(), with no day share (see consume's options).
   * @param {string} feature - Counter id
   * @param {number} limit - The limit that applies
   * @returns {object} The resolveFeature shape
   */
  explicitState(feature, limit) {
    const self = this;

    return features.resolveFeature(feature, {
      catalog: { [feature]: { name: feature, usage: { pace: false } } },
      product: { features: { [feature]: limit } },
      account: self.user,
      now: self.options.today,
    });
  }

  /**
   * Refuse a use that goes past the day's number of everybody who is not signed in. The first
   * refusal of a day is reported to the brand. A use given back always goes through.
   * @param {number} amount - How many uses to count
   * @returns {Promise<void>}
   * @throws {Error} 429 when the number is reached, 503 when the count cannot be read
   */
  async checkTotal(amount) {
    const self = this;
    const ctx = self.ctx;

    const limit = resolvedLimit(ctx.omega.config, SIGNED_OUT_LIMIT);

    if (amount < 0) {
      return;
    }

    const key = signedOutKey(self.now());
    const { daily = 0, told } = await self.loadKeyed(key);

    if (daily + amount <= limit) {
      return;
    }

    if (!told && await self.isFirstRefusal(key)) {
      ctx.report(`Visitors who are not signed in have used all ${limit} uses of this day (UTC), so they are asked to sign in. The number is ${SIGNED_OUT_LIMIT}.`, { code: 500 });
    }

    throw ctx.report(SIGNED_OUT_FULL, { code: 429 });
  }

  /**
   * Note on everybody's record that the brand hears of the full day, once however many
   * requests ask together.
   * @param {string} key - The day's signedOutKey()
   * @returns {Promise<boolean>} Whether this request is the one that noted it
   */
  async isFirstRefusal(key) {
    const self = this;

    if (self.options.unauthenticatedMode !== 'firestore') {
      const store = self.localStore();
      const path = localPath(key, 'told');
      const isFirst = !store.get(path).value();

      store.set(path, true).write();

      return isFirst;
    }

    const firestore = self.ctx.omega.firebase.admin.firestore();
    const ref = firestore.doc(`${ANONYMOUS_COLLECTION}/${key}`);

    try {
      return await firestore.runTransaction(async (transaction) => {
        const isFirst = !(await transaction.get(ref)).data()?.told;

        if (isFirst) {
          transaction.set(ref, { owner: null, told: true }, { merge: true });
        }

        return isFirst;
      });
    } catch (e) {
      // The day is full all the same, so the visitor still hears that and not a failed note
      self.ctx.report(e, { code: 500 });

      return false;
    }
  }

  /**
   * Count one use of a feature: the ONE call a route makes. The MONTH is checked before the
   * day's share, since a spent month is not "try again tomorrow", and for a visitor both
   * before checkTotal().
   * @param {string} feature - Feature id from the catalog
   * @param {number} [amount] - How much to count (default 1); below 0 gives uses back, never refused
   * @param {object} [options] - Consume options
   * @param {number} [options.limit] - An explicit limit for a counter that is NOT a plan
   *   feature (a security gate): the catalog is skipped and there is no day share
   * @returns {Promise<object>} { used, left, day: { used, left } } after counting
   * @throws {Error} 429 naming the counter that is full, 500 for a feature nothing counts
   */
  async consume(feature, amount, options) {
    const self = this;
    const ctx = self.ctx;

    // Set amount
    amount = typeof amount === 'undefined' ? 1 : amount;

    // Set options
    options = options || {};

    const explicit = typeof options.limit === 'number';
    const entry = self.catalog()[feature];

    // A feature no catalog defines, or a perk, is a PROGRAMMER error: the route
    // asked to meter something the config never made countable, and counting it
    // anyway would build a limit nothing enforces.
    if (!explicit && !entry) {
      throw ctx.report(`Usage.consume(): "${feature}" is not defined in the features catalog (config.features)`, { code: 500 });
    }

    if (!explicit && !features.isCountedFeature(entry)) {
      throw ctx.report(`Usage.consume(): "${feature}" is a perk, not a counted feature — give features.${feature} a \`usage\` block to meter it`, { code: 500 });
    }

    await self.resolve();

    const state = explicit ? self.explicitState(feature, options.limit) : self.state(feature);
    const name = (entry && entry.name) || feature;

    // A whitelisted API key still COUNTS (the record stays honest) — it only
    // never gets refused.
    const whitelisted = self.options.whitelistKeys.some((key) => key && key === self.user?.api?.privateKey);

    // Everybody's number takes a catalog feature's uses on a key, and leaves those of an account,
    // of a counter with a limit of its own and of a `claimed` key to their own limits
    const total = Boolean(self.key) && !explicit && !self.claimed;

    if (!whitelisted && amount >= 0) {
      if (state.limit >= 0 && state.used + amount > state.limit) {
        throw ctx.report(
          `You have used all ${state.limit} of your ${name} this month (${state.used}/${state.limit}). Upgrade your plan for more.`,
          { code: 429 },
        );
      }

      if (state.day.limit >= 0 && state.day.used + amount > state.day.limit) {
        throw ctx.report(
          `You have used today's ${name} (${state.day.used}/${state.day.limit} of the ${state.limit} on your plan this month). Try again tomorrow.`,
          { code: 429 },
        );
      }
    }

    if (total) {
      await self.checkTotal(amount);
    }

    self.count(feature, amount);

    await self.write(feature, amount, { total });

    const counted = explicit ? self.explicitState(feature, options.limit) : self.state(feature);

    return {
      used: counted.used,
      left: counted.left,
      day: { used: counted.day.used, left: counted.day.left },
    };
  }

  /**
   * The moment a use is counted at.
   * @returns {Date} The `today` option, else now
   */
  now() {
    const self = this;

    return self.options.today ? new Date(self.options.today) : new Date();
  }

  /**
   * Move the counters in memory: what this request read, plus its own uses, for its
   * next check and its answer. `total` never resets; `last` records when the feature moved.
   * @param {string} feature - Feature id
   * @param {number} amount - How much to count
   * @returns {Usage} this
   */
  count(feature, amount) {
    const self = this;

    const now = self.now();

    self.user.usage = self.user.usage || {};

    // The first use of a day looks for old numbers, whatever this request read: another one can
    // have stored a use since, and a mirror record can be shared by accounts. Its write dates
    // the record today, and the nightly job passes that by
    if (!features.isOfPeriod(self.user.usage[feature], 'day', now)) {
      self.leftoverFeatures.add(feature);
    }

    self.user.usage[feature] = addUses(self.user.usage, feature, amount, stamp(now));

    // Log the counter this moved, not the whole user document
    self.log(`Usage.count(): Counted ${amount} ${feature} for ${self.key || self.user?.auth?.uid || 'unauthenticated'}`, self.user.usage[feature]);

    return self;
  }

  /**
   * What write() merges into each record: "add N" on ONE feature's numbers, never a
   * sum, so requests that read the same number cannot write over each other.
   * @param {string} feature - Feature id, counted in memory before: `last` is that use's
   * @param {number} amount - How many uses to add
   * @returns {object} { usage: { <feature>: counters } }, or { owner: null, <feature>: counters } for a key
   */
  countersPatch(feature, amount) {
    const self = this;

    // Heavy (it brings Firestore's client), and only a stored use needs it
    const { FieldValue } = require('firebase-admin/firestore');

    const counters = {
      monthly: FieldValue.increment(amount),
      daily: FieldValue.increment(amount),
      total: FieldValue.increment(amount),
      last: self.user.usage[feature].last,
    };

    return self.key
      ? { owner: null, [feature]: counters }
      : { usage: { [feature]: counters } };
  }

  /**
   * The mirror documents this feature's counters also land on: every doc the
   * account owns of each kind the CATALOG names. Declared in config, never at
   * the call site.
   * @param {string} feature - Feature id
   * @returns {string[]} Firestore document paths
   */
  mirrorPaths(feature) {
    const self = this;

    // An anonymous key owns nothing
    if (self.key) {
      return [];
    }

    const owns = self.user?.owns || {};
    const paths = [];

    features.featureMirrors(self.catalog()[feature]).forEach((kind) => {
      const owned = owns[kind];
      const ids = Array.isArray(owned) ? owned : (owned ? [owned] : []);

      ids.forEach((id) => paths.push(`${kind}/${id}`));
    });

    return paths;
  }

  /**
   * Set ONE feature's numbers of a day or a month that is over to 0, so that write() adds
   * to nothing old. Only for a feature count() noted: else nothing is asked. Each record is
   * read again in a transaction of its own and judged by its own numbers, so of many requests
   * at once one clears, and the others find nothing left and lose no use.
   * @param {string} feature - Feature id, counted in memory before: `last` is that use's
   * @param {string[]} paths - The records write() is about to add to
   * @returns {Promise<void>}
   */
  async clearLeftovers(feature, paths) {
    const self = this;

    if (!self.leftoverFeatures.has(feature)) {
      return;
    }

    // Heavy (it brings Firestore's client), and only a stored use needs it
    const { FieldPath } = require('firebase-admin/firestore');

    const firestore = self.ctx.omega.firebase.admin.firestore();
    const now = new Date(self.user.usage[feature].last.timestamp);
    const keys = self.key ? [feature] : ['usage', feature];

    await Promise.all(paths.map((path) => firestore.runTransaction(async (transaction) => {
      const ref = firestore.doc(path);
      const stored = (await transaction.get(ref)).get(new FieldPath(...keys));
      const zeros = features.leftovers(stored, now).flatMap((period) => [new FieldPath(...keys, period), 0]);

      if (zeros.length) {
        transaction.update(ref, ...zeros);
      }
    })));

    self.leftoverFeatures.delete(feature);
  }

  /**
   * Store more uses of ONE feature: on the account and every mirror, or on the anonymous
   * key's own record and everybody's, in one batch, so they count together or not at all.
   * @param {string} feature - Feature id
   * @param {number} amount - How many uses to add to the stored count
   * @param {object} [options]
   * @param {boolean} [options.total] - Whether they go on everybody's number for the day too
   * @returns {Promise<void>}
   * @throws {Error} 500 when the write failed: no use is stored then
   */
  async write(feature, amount, { total = false } = {}) {
    const self = this;
    const { last } = self.user.usage[feature];
    const totalKey = signedOutKey(new Date(last.timestamp));

    if (self.key && self.options.unauthenticatedMode !== 'firestore') {
      const store = self.localStore();

      // Read and written with no wait in between, so no other request lands meanwhile
      const stored = addUses(store.get(localPath(self.key), {}).value(), feature, amount, last);

      store.set(localPath(self.key, feature), stored);

      if (total) {
        const path = localPath(totalKey, 'daily');

        store.set(path, store.get(path, 0).value() + amount);
      }

      store.write();
      self.log(`Usage.write(): Wrote ${feature} to local storage`, stored);

      return;
    }

    // Each record once: `owns` can name one twice, and a second write would count twice
    const paths = self.key
      ? [`${ANONYMOUS_COLLECTION}/${self.key}`]
      : [...new Set([`users/${self.user.auth.uid}`, ...self.mirrorPaths(feature)])];
    let written = paths;

    try {
      await self.clearLeftovers(feature, paths);

      const firestore = self.ctx.omega.firebase.admin.firestore();
      const patch = self.countersPatch(feature, amount);

      if (self.key) {
        // A visitor's first use makes their record, and the day's first one the day's
        const batch = firestore.batch();

        paths.forEach((path) => batch.set(firestore.doc(path), patch, { merge: true }));

        if (total) {
          // Heavy (it brings Firestore's client), and only a stored use needs it
          const { FieldValue } = require('firebase-admin/firestore');

          batch.set(firestore.doc(`${ANONYMOUS_COLLECTION}/${totalKey}`), { owner: null, daily: FieldValue.increment(amount) }, { merge: true });
        }

        await batch.commit();
      } else {
        // An account that was deleted meanwhile stays gone, and what it owned with it
        written = await mergeAllExisting(paths.map((path) => ({ ref: firestore.doc(path), data: patch })));
      }
    } catch (e) {
      throw self.ctx.report(e, { code: 500 });
    }

    self.log(`Usage.write(): Wrote ${feature} to ${written.length} document(s)${written.length < paths.length ? `, ${paths.length - written.length} are gone` : ''}`, self.user.usage[feature]);
  }

  /**
   * The counters this request read, plus its own uses, each as it counts now: the
   * `omega-properties` header's `usage.current`. Empty until the counter has RESOLVED: a
   * route that never counted read nothing, and the header must not force a read to report one.
   * @returns {object} feature id → counters
   */
  counters() {
    const self = this;

    return self.resolved ? features.currentUsage(self.user, self.options.today) : {};
  }

  /**
   * Every counted feature's EFFECTIVE limit for this account (overrides applied)
   * — the `omega-properties` header's `usage.limits`, which the client merges
   * into its `usage` bindings. Empty until the counter has resolved.
   * @returns {object} feature id → limit (-1 unlimited)
   */
  limits() {
    const self = this;

    if (!self.resolved) {
      return {};
    }

    const catalog = self.catalog();
    const limits = {};

    Object.keys(catalog).forEach((id) => {
      if (features.isCountedFeature(catalog[id])) {
        limits[id] = self.state(id).limit;
      }
    });

    return limits;
  }

  /**
   * Add API keys that never get refused (they still count).
   * @param {string|string[]} keys - Key(s) to whitelist
   * @returns {Usage} this
   */
  addWhitelistKeys(keys) {
    const self = this;

    // Make keys an array if not already
    keys = Array.isArray(keys) ? keys : [keys];

    // Add keys to whitelist
    self.options.whitelistKeys = self.options.whitelistKeys.concat(keys);

    return self;
  }

  log() {
    const self = this;

    // Log
    if (self.options.log) {
      self.ctx.log(...arguments);
    }
  }
}

// A print shows whom this counter counts, never its whitelist (the admin key
// and every key a brand adds) or the account it read
printAs(Usage, (usage) => ({
  key: usage.key,
  uid: usage.uid,
  resolved: usage.resolved,
}));

// The nightly wipe leaves the record of the day that has begun
Usage.signedOutKey = signedOutKey;

module.exports = Usage;
