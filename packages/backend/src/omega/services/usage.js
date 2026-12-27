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
const printAs = require('../helpers/print-as.js');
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
// Firestore (the default) — one document per key, wiped daily by the cron.
const ANONYMOUS_COLLECTION = 'usage';

/**
 * A feature's counters after some more uses: the one sum made in this process,
 * for the numbers a request holds and for the local store. Firestore makes its own.
 * @param {object} counters - What was counted so far, {} for nothing
 * @param {number} amount - How many uses more
 * @param {object} last - The stamp of the last use
 * @returns {object} The counters, a new object
 */
function addUses(counters, amount, last) {
  return {
    ...counters,
    monthly: (counters.monthly || 0) + amount,
    daily: (counters.daily || 0) + amount,
    total: (counters.total || 0) + amount,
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

    // The account uid this counter counts against, or null for the caller. Set
    // ONLY by forUser().
    this.uid = null;

    // The account (or the keyed counter document) the counters live on, resolved
    // on first use.
    this.user = null;
    this.resolved = false;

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
   * Keyed counters are day-only in practice: the reset cron wipes the whole
   * anonymous store every day (docs/backend/usage-rate-limiting.md).
   *
   * @param {string} key - The key to count against
   * @returns {Usage} A new counter bound to that key
   */
  forKey(key) {
    const self = this;

    const keyed = self.fork();

    keyed.key = `${key || 'unknown'}`;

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

    const products = self.ctx.omega.config.payment?.products || [];

    // A keyed counter's document carries no subscription, so it is basic
    id = id || (self.key ? 'basic' : self.user.plan);

    return products.find((product) => product.id === id)
      || products.find((product) => product.id === 'basic')
      || {};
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
      self.user = { usage: await self.loadKeyed() };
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
   * The stored counters for this counter's anonymous key.
   * @returns {Promise<object>} feature id → counters, {} for a key with no record
   * @throws {Error} 503 when the record cannot be read: never taken for "nothing used"
   */
  async loadKeyed() {
    const self = this;

    if (self.options.unauthenticatedMode !== 'firestore') {
      // A copy: the store hands out its own object, and count() would already move it
      return structuredClone(self.localStore().get(`users.${self.key}.usage`, {}).value());
    }

    const ref = self.ctx.omega.firebase.admin.firestore().doc(`${ANONYMOUS_COLLECTION}/${self.key}`);

    return (await lookUp(() => ref.get())).data() || {};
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
   * Count one use of a feature: the ONE call a route makes. The MONTH is checked before the
   * day's share, since a spent month is not "try again tomorrow".
   *
   * @param {string} feature - Feature id from the catalog
   * @param {number} [amount] - How much to count (default 1)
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

    if (!whitelisted) {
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

    self.count(feature, amount);

    await self.write(feature, amount);

    const counted = explicit ? self.explicitState(feature, options.limit) : self.state(feature);

    return {
      used: counted.used,
      left: counted.left,
      day: { used: counted.day.used, left: counted.day.left },
    };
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

    const now = self.options.today ? new Date(self.options.today) : new Date();

    self.user.usage = self.user.usage || {};
    self.user.usage[feature] = addUses(self.user.usage[feature] || {}, amount, stamp(now));

    // Log the counter this moved, not the whole user document
    self.log(`Usage.count(): Counted ${amount} ${feature} for ${self.key || self.user?.auth?.uid || 'unauthenticated'}`, self.user.usage[feature]);

    return self;
  }

  /**
   * What write() merges into each record: "add N" on ONE feature's numbers, never a
   * sum, so requests that read the same number cannot write over each other.
   * @param {string} feature - Feature id, counted in memory before: `last` is that use's
   * @param {number} amount - How many uses to add
   * @returns {object} { usage: { <feature>: counters } }, or { <feature>: counters } for a key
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
      ? { [feature]: counters }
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
   * Store more uses of ONE feature: on the account and every mirror in one batch, so
   * they count together or not at all, or on the anonymous key's own record.
   * @param {string} feature - Feature id
   * @param {number} amount - How many uses to add to the stored count
   * @returns {Promise<void>}
   * @throws {Error} 500 when the write failed: nothing is stored then
   */
  async write(feature, amount) {
    const self = this;

    if (self.key && self.options.unauthenticatedMode !== 'firestore') {
      const store = self.localStore();
      const path = `users.${self.key}.usage.${feature}`;

      // Read and written with no wait in between, so no other request lands meanwhile
      const stored = addUses(store.get(path, {}).value(), amount, self.user.usage[feature].last);

      store.set(path, stored).write();
      self.log(`Usage.write(): Wrote ${feature} to local storage`, stored);

      return;
    }

    // Each record once: `owns` can name one twice, and a second write would count twice
    const paths = self.key
      ? [`${ANONYMOUS_COLLECTION}/${self.key}`]
      : [...new Set([`users/${self.user.auth.uid}`, ...self.mirrorPaths(feature)])];

    try {
      const firestore = self.ctx.omega.firebase.admin.firestore();
      const patch = self.countersPatch(feature, amount);
      const batch = firestore.batch();

      paths.forEach((path) => batch.set(firestore.doc(path), patch, { merge: true }));

      await batch.commit();
    } catch (e) {
      throw self.ctx.report(e, { code: 500 });
    }

    self.log(`Usage.write(): Wrote ${feature} to ${paths.length} document(s)`, self.user.usage[feature]);
  }

  /**
   * The counters this request read, plus its own uses: the `omega-properties` header's
   * `usage.current`. Empty until the counter has RESOLVED: a route that never
   * counted read nothing, and the header must not force a read to report one.
   * @returns {object} feature id → counters
   */
  counters() {
    const self = this;

    return self.resolved ? (self.user?.usage || {}) : {};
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

module.exports = Usage;
