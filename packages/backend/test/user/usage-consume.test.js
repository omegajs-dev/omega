/**
 * Usage.consume(), the counted-feature gate. The contract it holds to:
 * docs/backend/usage-rate-limiting.md.
 *
 * Two promises are easy to break by accident: a write carries the touched feature's
 * counters and nothing else, so two features counted at once cannot overwrite each
 * other, and a feature the catalog does not define is a 500, because a limit nothing
 * enforces must never look like one that does.
 *
 * It runs on a real request of a real instance, over a project of the case's own on the
 * emulator (_own-firestore.js): the caller signs in with their own document's API key.
 */
const assert = require('node:assert/strict');
const os = require('node:os');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { describe, test, mkTmp, happensWithin } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { aroundReads, failWrites } = require('../lib/_firestore-faults.js');

// A 31-day month, so ceil(100 / 31) = 4 is a number the assertions can name.
const IN_MARCH = new Date('2026-03-10T12:00:00.000Z');
const IN_FEBRUARY = new Date('2026-02-20T12:00:00.000Z');

// Where the caller's own counters are stored, and the key a visitor's are
const PERSON = 'users/user-647';
const VISITOR = '203.0.113.7';

const CATALOG = {
  saves: {
    name: 'Saves',
    icon: 'feather',
    definition: 'Notes you can save.',
    usage: { mirror: ['teams'] },
  },
  exports: { name: 'Exports', usage: { pace: false } },
  support: { name: 'Priority support', icon: 'headset' },
};

const PRODUCTS = [
  { id: 'basic', name: 'Basic', features: { saves: 100, exports: 20 } },
  { id: 'premium', name: 'Premium', features: { saves: -1, exports: 500, support: true } },
];

/**
 * One request of the caller's: a real ctx, signed in with the account's API key, and
 * its counter on March 10. `counted.authenticated` is how often it was asked who calls.
 */
function request(omega, account) {
  const counted = { authenticated: 0 };
  const headers = account ? { authorization: `Bearer ${account.api.privateKey}` } : {};
  const ctx = new Context(omega, { req: { method: 'POST', headers, query: {}, body: {} } });
  const { authenticate } = ctx;

  ctx.authenticate = (...args) => {
    counted.authenticated++;
    return authenticate.apply(ctx, args);
  };

  return { counted, usage: ctx.usage.configure({ log: false, today: IN_MARCH }) };
}

// A counter over a project of the case's own on the emulator, which holds the
// caller's own document beside `options.docs`. `read` is one document as it stands, `admin`
// what a case lays a fault on, `counted.reads` every document path the counter read, and
// `another()` the counter of a second request by the same caller.
async function attach(account, options) {
  options = options || {};

  const own = await ownFirestore({ docs: { ...(account ? { [`users/${account.auth.uid}`]: account } : {}), ...options.docs } });
  const omega = ownOmega({ admin: own.admin, config: { features: options.catalog || CATALOG, payment: { products: PRODUCTS } } });
  const { usage, counted } = request(omega, account);

  counted.reads = [];
  aroundReads(own.admin, { before: async (path) => { counted.reads.push(path); } });

  return { usage, counted, another: () => request(omega, account).usage, admin: own.admin, read: own.read, writes: recordWrites(usage) };
}

// Every write of a counter, noted as it goes to Firestore: `attach` installs it,
// and a case does for a counter `forUser` hands back. `uid` is the account whose
// document `write()` targets.
function recordWrites(usage) {
  const writes = [];
  const write = usage.write;

  usage.write = function (feature, amount, ...rest) {
    writes.push({ feature: feature, uid: this.user.auth.uid, paths: this.mirrorPaths(feature), patch: this.countersPatch(feature, amount) });
    return write.call(this, feature, amount, ...rest);
  };

  return writes;
}

/** A counter's three numbers as a record holds them: the month, the day and the total. */
const numbersOf = ({ monthly, daily, total }) => [monthly, daily, total];

/**
 * Ten requests at once: each counter `build` answers has read `feature` before the first of
 * them counts a use of it. Answers what each `consume` answered, and throws when one does.
 */
async function tenAtOnce(build, feature) {
  const counters = Array.from({ length: 10 }, () => build());
  await Promise.all(counters.map((counter) => counter.read(feature)));

  return Promise.all(counters.map((counter) => counter.consume(feature)));
}

/** A visitor whose counters are in the local store: each call answers the counter of one more request, on `today`. */
async function localVisitor(t) {
  const store = mkTmp('omega-usage-store-');
  const { another } = await attach(null);
  // The local store is one file per name in the machine's temp folder, which a running backend shares
  t.mock.method(os, 'tmpdir', () => store);

  return (today = IN_MARCH) => another().configure({ unauthenticatedMode: 'local', today }).forKey(VISITOR);
}

function account(overrides) {
  return {
    auth: { uid: 'user-647', email: 'user@test.dev' },
    api: { clientId: 'client-647', privateKey: 'sk_test_fake' },
    subscription: { product: { id: 'basic' }, status: 'active' },
    usage: {},
    ...overrides,
  };
}

// Another account, as its document sits in Firestore: the one a forUser()
// counter is bound to while the request's caller is someone else.
const SELLER_UID = 'seller-uid';

function seller(overrides) {
  return {
    auth: { uid: SELLER_UID, email: 'seller@test.dev' },
    api: { clientId: 'client-seller', privateKey: 'sk_test_seller' },
    subscription: { product: { id: 'basic' }, status: 'active' },
    usage: {},
    ...overrides,
  };
}

describe('Usage.consume() — the counted-feature gate', () => {
  test('building the counter reads nothing — the account resolves on the FIRST consume', async () => {
    const { usage, counted } = await attach(account());

    assert.strictEqual(counted.authenticated, 0, 'building the counter must cost no read');
    assert.strictEqual(usage.resolved, false);

    await usage.consume('saves');
    await usage.consume('saves');

    assert.strictEqual(counted.authenticated, 1, 'the account resolves once, on first use');
  });

  test('the counter counts on the account authenticate() resolved, read once', async () => {
    const { usage, counted } = await attach(account({ usage: { saves: { monthly: 7, daily: 0 } } }));

    const state = await usage.read('saves');

    await usage.read('saves');

    assert.strictEqual(counted.authenticated, 1, 'no second token verification, no second user-doc read');
    assert.strictEqual(state.used, 7, 'and the counter reads the account authenticate() resolved');
  });

  test('a signed-OUT caller is refused loudly, never routed to the anonymous store', async () => {
    // What ctx.authenticate() resolves for a caller with no credential: a
    // full account SHAPE whose uid is null. Writing that would land on
    // `users/null`, one document every anonymous caller on earth shares.
    const { usage } = await attach(null);

    const consumed = await usage.consume('saves').catch((e) => e);
    const read = await usage.read('saves').catch((e) => e);

    for (const error of [consumed, read]) {
      assert.ok(error instanceof Error, 'a signed-out caller must be refused');
      assert.match(error.message, /no signed-in account to count against/i, error.message);
      assert.match(error.message, /usage\.forKey/, 'and pointed at the explicit anonymous counter');
    }
  });

  test('consume counts, writes, and returns what is left of both counters', async () => {
    const { usage, writes, read } = await attach(account({ usage: { saves: { monthly: 30, daily: 1, total: 500 } } }));

    const left = await usage.consume('saves');

    assert.deepStrictEqual(left, { used: 31, left: 69, day: { used: 2, left: 2 } }, JSON.stringify(left));
    assert.strictEqual(writes.length, 1, 'one write per consume');

    const { saves } = (await read('users/user-647')).usage;

    assert.strictEqual(saves.monthly, 31, 'the stored counter moved');
    assert.strictEqual(saves.total, 501, 'total never resets and still moved');
  });

  test('a write carries the touched feature ONLY — never the whole usage object', async () => {
    const { usage, another, writes, read } = await attach(account({
      usage: { saves: { monthly: 1, daily: 1 }, exports: { monthly: 9, daily: 9 } },
    }));

    await usage.consume('saves');

    assert.deepStrictEqual(Object.keys(writes[0].patch.usage), ['saves'], JSON.stringify(writes[0].patch));

    // Two requests of one account at once, each on the numbers it read before either counts
    const other = another();
    await other.read('exports');
    await Promise.all([usage.consume('saves'), other.consume('exports')]);
    const { saves, exports } = (await read('users/user-647')).usage;

    assert.strictEqual(saves.monthly, 3, 'both counts of the first feature stand');
    assert.strictEqual(exports.monthly, 10, 'and the other feature counted beside them is not overwritten');
  });

  test('the DAY share refuses first when the month still has room', async () => {
    // ceil(100/31) = 4 a day; 4 already spent today, 4 spent this month
    const { usage } = await attach(account({ usage: { saves: { monthly: 4, daily: 4 } } }));

    const error = await usage.consume('saves').catch((e) => e);

    assert.ok(error instanceof Error, 'over the day share must refuse');
    assert.strictEqual(error.code, 429);
    assert.match(error.message, /try again tomorrow/i, error.message);
  });

  test('a spent MONTH is never sold as "tomorrow" — the month is checked first', async () => {
    // The month is gone, but today's counter is untouched
    const { usage } = await attach(account({ usage: { saves: { monthly: 100, daily: 0 } } }));

    const error = await usage.consume('saves').catch((e) => e);

    assert.strictEqual(error.code, 429);
    assert.match(error.message, /upgrade/i, error.message);
    assert.doesNotMatch(error.message, /tomorrow/i, error.message);
  });

  test('a refusal counts nothing and writes nothing', async () => {
    const { usage, writes } = await attach(account({ usage: { saves: { monthly: 100, daily: 0 } } }));

    await usage.consume('saves').catch(() => {});

    assert.deepStrictEqual(writes, [], 'a refused call must leave the counters alone');
    assert.strictEqual(usage.user.usage.saves.monthly, 100);
  });

  test('an amount larger than what is left refuses before it counts', async () => {
    const { usage } = await attach(account({ usage: { saves: { monthly: 98, daily: 0 } } }));

    const error = await usage.consume('saves', 3).catch((e) => e);

    assert.strictEqual(error.code, 429, 'consuming 3 with 2 left must refuse, not overshoot');
  });

  test('pace: false has no day cap — the month is the only gate', async () => {
    const { usage } = await attach(account({ usage: { exports: { monthly: 0, daily: 19 } } }));

    const left = await usage.consume('exports');

    assert.deepStrictEqual(left.day, { used: 20, left: -1 }, JSON.stringify(left));
  });

  test('a per-user override wins over the plan, day share and all', async () => {
    const { usage } = await attach(account({
      usage: { saves: { monthly: 100, daily: 0 }, overrides: { saves: 300 } },
    }));

    const left = await usage.consume('saves');

    assert.strictEqual(left.used, 101, 'the plan said 100, the override says otherwise');
    assert.strictEqual(left.left, 199);
    assert.strictEqual(left.day.left, 9, 'ceil(300/31) = 10, one just spent');
  });

  test('unlimited never refuses and still counts', async () => {
    const { usage } = await attach(account({
      subscription: { product: { id: 'premium' }, status: 'active' },
      usage: { saves: { monthly: 99999, daily: 5000 } },
    }));

    const left = await usage.consume('saves');

    assert.strictEqual(left.left, -1, 'unlimited stays unlimited');
    assert.strictEqual(left.used, 100000, 'and the record stays honest');
  });

  test('a feature the plan never names is a limit of zero — every call refuses', async () => {
    // `support` is a perk on premium and absent from basic; `saves` here is
    // the counted case: a plan that names no number promises nothing
    const { usage } = await attach(account({
      subscription: { product: { id: 'nonexistent-tier' }, status: 'active' },
      usage: {},
    }));

    // An unknown product id falls back to `basic`, which does name saves,
    // so pin the case on a plan that genuinely omits the number
    usage.getProduct = () => ({ id: 'hollow', features: {} });

    const error = await usage.consume('saves').catch((e) => e);

    assert.strictEqual(error.code, 429, error.message);
    assert.match(error.message, /all 0 of your Saves/i, error.message);
  });

  test('mirrors come from the CATALOG and the account owns the documents', async () => {
    const { usage, writes, read } = await attach(account({ owns: { teams: ['team-a', 'team-b'] } }), {
      docs: { 'teams/team-a': { name: 'Team A' }, 'teams/team-b': { name: 'Team B' } },
    });

    await usage.consume('saves');

    assert.deepStrictEqual(writes[0].paths, ['teams/team-a', 'teams/team-b'], JSON.stringify(writes[0].paths));
    assert.strictEqual((await read('teams/team-b')).usage.saves.monthly, 1, 'the mirror document holds the count');
  });

  test('a team with no record gets none by a use, and the account and its other team count it all the same', async () => {
    const { usage, read } = await attach(account({ owns: { teams: ['team-a', 'team-gone'] } }), { docs: { 'teams/team-a': { name: 'Team A' } } });

    await usage.consume('saves');

    assert.strictEqual(await read('teams/team-gone'), undefined);
    assert.deepStrictEqual([(await read(PERSON)).usage.saves, (await read('teams/team-a')).usage.saves].map(numbersOf), [[1, 1, 1], [1, 1, 1]]);
  });

  test('a feature the catalog does not mirror writes nowhere else', async () => {
    const { usage, writes } = await attach(account({ owns: { teams: ['team-a'] } }));

    await usage.consume('exports');

    assert.deepStrictEqual(writes[0].paths, [], JSON.stringify(writes[0].paths));
  });

  test('read() reports without counting', async () => {
    const { usage, writes } = await attach(account({ usage: { saves: { monthly: 30, daily: 1 } } }));

    const state = await usage.read('saves');

    assert.strictEqual(state.used, 30);
    assert.strictEqual(state.left, 70);
    assert.deepStrictEqual(writes, [], 'read must never write');
  });

  test('forKey is a SEPARATE counter — a key never moves the signed-in user', async () => {
    const { usage } = await attach(account({ usage: { saves: { monthly: 30, daily: 1 } } }));

    const keyed = usage.forKey('203.0.113.7');

    assert.notStrictEqual(keyed, usage, 'forKey returns its own counter');
    assert.strictEqual(keyed.key, '203.0.113.7');
    assert.strictEqual(usage.key, null, 'the original counter is untouched');
    assert.deepStrictEqual(keyed.mirrorPaths('saves'), [], 'an anonymous key owns nothing to mirror to');
  });

  test('a feature the catalog does not define is a 500, not a silent gate', async () => {
    const { usage } = await attach(account());

    const error = await usage.consume('teleport').catch((e) => e);

    assert.strictEqual(error.code, 500, error.message);
    assert.match(error.message, /features catalog/i, error.message);
  });

  test('a PERK cannot be consumed — it carries no meter', async () => {
    const { usage } = await attach(account());

    const error = await usage.consume('support').catch((e) => e);

    assert.strictEqual(error.code, 500, error.message);
    assert.match(error.message, /perk/i, error.message);
  });

  test('an EXPLICIT limit gates a counter the catalog never defines', async () => {
    // The signup-by-IP shape: a security control with its own config key
    const { usage, writes } = await attach(account({ usage: { signups: { monthly: 1, daily: 1 } } }), { catalog: {} });

    const left = await usage.consume('signups', 1, { limit: 2 });

    assert.strictEqual(left.used, 2);
    assert.strictEqual(left.left, 0);
    assert.strictEqual(writes.length, 1);

    const error = await usage.consume('signups', 1, { limit: 2 }).catch((e) => e);

    assert.strictEqual(error.code, 429, error.message);
  });

  test('a whitelisted API key never gets refused, and still counts', async () => {
    const { usage } = await attach(account({ usage: { saves: { monthly: 100, daily: 100 } } }));

    usage.addWhitelistKeys('sk_test_fake');

    const left = await usage.consume('saves');

    assert.strictEqual(left.used, 101, 'the record stays honest even when the gate stands down');
  });

  test('limits() reports every counted feature, overrides applied; perks are not limits', async () => {
    const { usage } = await attach(account({ usage: { overrides: { saves: 250 } } }));

    assert.deepStrictEqual(usage.limits(), {}, 'nothing is known before the counter resolves');

    await usage.read('saves');

    assert.deepStrictEqual(usage.limits(), { saves: 250, exports: 20 }, JSON.stringify(usage.limits()));
  });

  test('forUser refuses a missing or non-string uid at the call, before any I/O', async () => {
    const { usage, counted } = await attach(account());

    for (const uid of [undefined, null, 42, { uid: SELLER_UID }]) {
      let thrown = null;

      try {
        usage.forUser(uid);
      } catch (e) {
        thrown = e;
      }

      assert.ok(thrown instanceof Error, `forUser(${JSON.stringify(uid)}) must throw synchronously`);
    }

    assert.ok(usage.forUser(SELLER_UID), 'a string uid builds a counter');
    assert.deepStrictEqual(counted.reads, [], 'building a counter reads nothing');
  });

  test('forUser(uid).read() reports the OTHER account\'s plan and counters, not the caller\'s', async () => {
    // The caller is on basic (exports 20) with 3 used; the seller is on
    // premium (exports 500) with 12 used
    const { usage, counted } = await attach(account({ usage: { exports: { monthly: 3, daily: 3 } } }), {
      docs: { [`users/${SELLER_UID}`]: seller({ subscription: { product: { id: 'premium' }, status: 'active' }, usage: { exports: { monthly: 12, daily: 2 } } }) },
    });

    const state = await usage.forUser(SELLER_UID).read('exports');

    assert.strictEqual(state.limit, 500, JSON.stringify(state));
    assert.strictEqual(state.used, 12, JSON.stringify(state));
    assert.strictEqual(state.left, 488, JSON.stringify(state));
    assert.deepStrictEqual(counted.reads, [`users/${SELLER_UID}`], 'the account is read from its own document');
  });

  test('forUser(uid).consume() writes the other account and its mirrors, and never the caller', async () => {
    const { usage, writes, read } = await attach(account({ owns: { teams: ['team-caller'] } }), {
      docs: { [`users/${SELLER_UID}`]: seller({ owns: { teams: ['team-seller'] }, usage: { saves: { monthly: 3, daily: 0 } } }) },
    });

    const other = usage.forUser(SELLER_UID);
    const otherWrites = recordWrites(other);

    const left = await other.consume('saves');

    assert.strictEqual(left.used, 4, JSON.stringify(left));
    assert.strictEqual(otherWrites.length, 1, 'one write per consume');
    assert.strictEqual(otherWrites[0].uid, SELLER_UID, 'the write targets the other account\'s document');
    assert.deepStrictEqual(otherWrites[0].paths, ['teams/team-seller'], JSON.stringify(otherWrites[0].paths));
    assert.strictEqual((await read(`users/${SELLER_UID}`)).usage.saves.monthly, 4, 'its stored counter moved');
    assert.deepStrictEqual(writes, [], 'the caller\'s own counter must write nothing');
  });

  test('forUser(uid).consume() refuses past the other account\'s month, however rich the caller', async () => {
    // The caller's premium saves are unlimited; the seller's basic month is spent
    const { usage } = await attach(account({ subscription: { product: { id: 'premium' }, status: 'active' } }), {
      docs: { [`users/${SELLER_UID}`]: seller({ usage: { saves: { monthly: 100, daily: 0 } } }) },
    });

    const other = usage.forUser(SELLER_UID);
    const otherWrites = recordWrites(other);

    const error = await other.consume('saves').catch((e) => e);

    assert.ok(error instanceof Error, 'over the other account\'s month must refuse');
    assert.strictEqual(error.code, 429, error.message);
    assert.deepStrictEqual(otherWrites, [], 'a refusal writes nothing');
  });

  test('a whitelisted caller key buys no free uses on another account', async () => {
    const { usage } = await attach(account(), {
      docs: { [`users/${SELLER_UID}`]: seller({ usage: { saves: { monthly: 100, daily: 0 } } }) },
    });

    usage.addWhitelistKeys('sk_test_fake');

    const other = usage.forUser(SELLER_UID);

    recordWrites(other);

    const error = await other.consume('saves').catch((e) => e);

    assert.ok(error instanceof Error, 'the caller\'s whitelist must not stand the other account\'s gate down');
    assert.strictEqual(error.code, 429, error.message);
  });

  test('a uid with no account document is a 404 naming the uid, and nothing is written', async () => {
    const { usage, writes } = await attach(account(), { docs: {} });

    const other = usage.forUser('ghost-uid');
    const otherWrites = recordWrites(other);

    const resolved = await Promise.resolve().then(() => other.resolve()).catch((e) => e);

    assert.ok(resolved instanceof Error, 'resolve() must refuse a missing account');
    assert.strictEqual(resolved.code, 404, resolved.message);
    assert.ok(resolved.message.includes('ghost-uid'), resolved.message);

    const consumed = await other.consume('saves').catch((e) => e);

    assert.ok(consumed instanceof Error, 'consume() must refuse a missing account');
    assert.strictEqual(consumed.code, 404, consumed.message);
    assert.deepStrictEqual(otherWrites, [], 'a missing account is never created');
    assert.deepStrictEqual(writes, [], 'and the caller is never charged instead');
  });

  test('a signed-OUT caller can count against another account: authenticate() is never called', async () => {
    const { usage, counted } = await attach(null, {
      docs: { [`users/${SELLER_UID}`]: seller({ usage: { saves: { monthly: 30, daily: 1 } } }) },
    });

    const other = usage.forUser(SELLER_UID);

    recordWrites(other);

    const state = await other.read('saves');
    const left = await other.consume('saves');

    assert.strictEqual(state.used, 30, JSON.stringify(state));
    assert.strictEqual(left.used, 31, JSON.stringify(left));
    assert.strictEqual(counted.authenticated, 0, 'the caller\'s identity is never asked for');
  });

  test('an account document with no auth.uid still counts under users/{uid}', async () => {
    const { usage } = await attach(account(), {
      docs: { [`users/${SELLER_UID}`]: seller({ auth: {}, usage: { saves: { monthly: 3, daily: 0 } } }) },
    });

    const other = usage.forUser(SELLER_UID);
    const otherWrites = recordWrites(other);

    const left = await other.consume('saves');

    assert.strictEqual(left.used, 4, JSON.stringify(left));
    assert.strictEqual(otherWrites.length, 1, 'one write per consume');
    assert.strictEqual(otherWrites[0].uid, SELLER_UID, 'the uid the counter was bound to fills the document\'s missing one');
  });
});

describe('requests at once: every use is counted', () => {
  test('ten of one person count ten: this month, today and in all', async () => {
    const { another, read } = await attach(account({ usage: { saves: { monthly: 30, daily: 1, total: 500 } } }));

    await tenAtOnce(another, 'saves');

    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [40, 11, 510]);
  });

  test('each team the account owns counts the ten beside the uses it had', async () => {
    const { another, read } = await attach(account({ owns: { teams: ['team-a', 'team-b'] }, usage: { saves: { monthly: 30, daily: 1, total: 500 } } }), {
      docs: { 'teams/team-a': { name: 'Team A', usage: { saves: { monthly: 5, daily: 2, total: 8 } } }, 'teams/team-b': { name: 'Team B' } },
    });

    await tenAtOnce(another, 'saves');

    assert.deepStrictEqual(numbersOf((await read('teams/team-a')).usage.saves), [15, 12, 18]);
    assert.deepStrictEqual(numbersOf((await read('teams/team-b')).usage.saves), [10, 10, 10], 'one the account came to own today starts at 0');
  });

  test('ten of one visitor count ten', async () => {
    const { another, read } = await attach(null);

    await tenAtOnce(() => another().forKey(VISITOR), 'exports');

    assert.deepStrictEqual(numbersOf((await read(`usage/${VISITOR}`)).exports), [10, 10, 10]);
  });

  test('ten of one visitor in the local store count ten, and ten more count twenty', async (t) => {
    const visitor = await localVisitor(t);
    const stored = async () => (await visitor().read('exports')).used;

    await tenAtOnce(visitor, 'exports');
    const afterTen = await stored();
    await tenAtOnce(visitor, 'exports');

    assert.deepStrictEqual([afterTen, await stored()], [10, 20]);
  });

  test('with one use left all ten are answered, the record says so, and the next one is refused', async () => {
    const { another, read } = await attach(account({ usage: { exports: { monthly: 19, daily: 0, total: 19 } } }));

    await tenAtOnce(another, 'exports');
    const error = await another().consume('exports').catch((e) => e);

    assert.strictEqual((await read(PERSON)).usage.exports.monthly, 29);
    assert.strictEqual(error.code, 429, `the next request is refused: ${error.message}`);
  });

  test('uses counted in memory and written as one number add to what another request stored meanwhile', async () => {
    const { usage, another, read } = await attach(account({ usage: { saves: { monthly: 30, daily: 0, total: 500 } } }));

    await usage.resolve();
    [1, 1, 1].forEach((amount) => usage.count('saves', amount));
    await another().consume('saves', 2);
    await usage.write('saves', 3);

    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [35, 5, 505]);
  });

  test('a team the account names twice counts a use once', async () => {
    const { usage, read } = await attach(account({ owns: { teams: ['team-a', 'team-a'] } }), { docs: { 'teams/team-a': { name: 'Team A' } } });

    await usage.consume('saves');

    assert.deepStrictEqual(numbersOf((await read('teams/team-a')).usage.saves), [1, 1, 1]);
  });

  test('a team\'s record that cannot be written ends the request, and the account counts nothing', async (t) => {
    const { usage, admin, read } = await attach(account({ owns: { teams: ['team-a'] }, usage: { saves: { monthly: 30, daily: 1, total: 500 } } }));
    failWrites(admin, (docPath) => docPath === 'teams/team-a');

    const error = await usage.consume('saves').catch((e) => e);
    // A write of the account's own could still be on its way when the request ends
    const counted = await happensWithin(t, async () => assert.notDeepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [30, 1, 500]), { timeout: 250, interval: 1 });

    assert.strictEqual(error.code, 500, `the request ends with a server fault: ${error.message}`);
    assert.strictEqual(counted, false, 'the account and its teams count together or not at all');
  });
});

describe('a count is worth nothing once its day or its month is over', () => {
  // The last use of a counter, as a request of March 10 finds it
  const LAST_MONTH = stamp(IN_FEBRUARY);
  const YESTERDAY = stamp('2026-03-09T12:00:00.000Z');
  const THIS_MORNING = stamp('2026-03-10T08:00:00.000Z');

  // A limit typed in a brand's own code, which no catalog names, and an account that reached it
  const TYPED = { limit: 5 };
  const invited = (last) => account({ usage: { invites: { monthly: 5, daily: 5, total: 12, last } } });

  /** An account's saves, by their last use. */
  const saved = (last, overrides) => account({ usage: { saves: { monthly: 30, daily: 1, total: 500, last } }, ...overrides });

  // A team more than one account owns: its numbers are of last month, whoever of them counted
  const ON_THE_TEAM = { owns: { teams: ['team-a'] } };
  const TEAM = { 'teams/team-a': { name: 'Team A', usage: { saves: { monthly: 9, daily: 2, total: 40, last: LAST_MONTH } } } };

  /** Watch the database from here on: the answer tells how many batches and transactions it was asked for. */
  function writesAsked(t, admin) {
    const db = admin.firestore();
    const batch = t.mock.method(db, 'batch');
    const runTransaction = t.mock.method(db, 'runTransaction');

    return () => ({ batch: batch.mock.callCount(), runTransaction: runTransaction.mock.callCount() });
  }

  test('a typed limit reached last month lets the person go on, with no other counter on the account', async () => {
    const { usage, read } = await attach(invited(LAST_MONTH));

    const left = await usage.consume('invites', 1, TYPED);

    assert.deepStrictEqual(left, { used: 1, left: 4, day: { used: 1, left: -1 } });
    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.invites), [1, 1, 13]);
  });

  test('the same limit reached this month refuses, and the record stays as it was', async () => {
    const reached = invited(YESTERDAY);
    const { usage, read } = await attach(reached);

    const error = await usage.consume('invites', 1, TYPED).catch((e) => e);

    assert.strictEqual(error.code, 429, error.message);
    assert.deepStrictEqual((await read(PERSON)).usage, reached.usage);
  });

  test('a day filled yesterday leaves today its whole share, and the month goes on', async () => {
    const { usage, read } = await attach(account({ usage: { saves: { monthly: 30, daily: 4, total: 500, last: YESTERDAY } } }));

    const left = await usage.consume('saves');

    assert.deepStrictEqual(left, { used: 31, left: 69, day: { used: 1, left: 3 } });
    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [31, 1, 501]);
  });

  test('ten requests at once on a count of last month are all counted, from 0', async () => {
    const { another, read } = await attach(saved(LAST_MONTH));

    await tenAtOnce(another, 'saves');

    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [10, 10, 510]);
  });

  // The numbers a request read had nothing old in them, and the record has by the time it counts
  for (const { when, landed, saves, after } of [
    { when: 'yesterday', landed: new Date('2026-03-09T23:59:00.000Z'), saves: { monthly: 30, daily: 0, total: 500, last: stamp('2026-03-08T12:00:00.000Z') }, after: [32, 1, 502] },
    { when: 'last month', landed: IN_FEBRUARY, saves: { monthly: 0, daily: 0, total: 500, last: stamp('2026-01-20T12:00:00.000Z') }, after: [1, 1, 502] },
  ]) {
    test(`another request's use of ${when}, stored after this one read the account, is not counted into today`, async () => {
      const { usage, another, read } = await attach(account({ usage: { saves } }));
      await usage.read('saves');
      await another().configure({ today: landed }).consume('saves');

      await usage.consume('saves');

      assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), after);
    });
  }

  test('a team the feature mirrors to starts from 0 with the account', async () => {
    const { usage, read } = await attach(saved(LAST_MONTH, ON_THE_TEAM), { docs: TEAM });

    await usage.consume('saves');

    assert.deepStrictEqual(numbersOf((await read(PERSON)).usage.saves), [1, 1, 501]);
    assert.deepStrictEqual(numbersOf((await read('teams/team-a')).usage.saves), [1, 1, 41]);
  });

  test('a team starts from 0 with a member who never used the feature, whose second use that day is one batch and no transaction', async (t) => {
    const { usage, another, admin, read } = await attach(account(ON_THE_TEAM), { docs: TEAM });
    await usage.consume('saves');
    const asked = writesAsked(t, admin);

    await another().consume('saves');

    assert.deepStrictEqual(asked(), { batch: 1, runTransaction: 0 });
    assert.deepStrictEqual(numbersOf((await read('teams/team-a')).usage.saves), [2, 2, 42]);
  });

  test('counters() shows a typed counter of last month as 0, and the granted extra credits as they are', async () => {
    const { usage } = await attach(account({ usage: { ...invited(LAST_MONTH).usage, overrides: { saves: 50 } } }));

    await usage.resolve();

    const { invites, overrides } = usage.counters();
    assert.deepStrictEqual(numbersOf(invites), [0, 0, 12]);
    assert.deepStrictEqual(overrides, { saves: 50 });
  });

  test('a visitor\'s record in Firestore that holds yesterday\'s numbers starts its day from 0, one below 0 too', async () => {
    const { usage, read } = await attach(null, {
      docs: { [`usage/${VISITOR}`]: { exports: { monthly: 3, daily: -1, total: 3, last: YESTERDAY } } },
    });

    await usage.forKey(VISITOR).consume('exports');

    assert.deepStrictEqual(numbersOf((await read(`usage/${VISITOR}`)).exports), [4, 1, 4]);
  });

  test('a visitor in the local store who used three last month starts from 0, in the store too', async (t) => {
    const visitor = await localVisitor(t);
    await visitor(IN_FEBRUARY).consume('exports', 3);

    await visitor().consume('exports');

    const { used, day, total } = await visitor().read('exports');
    assert.deepStrictEqual([used, day.used, total], [1, 1, 4]);
  });

  test('a use on a record that is up to date is one batch and no transaction', async (t) => {
    const { usage, admin } = await attach(saved(THIS_MORNING));
    const asked = writesAsked(t, admin);

    await usage.consume('saves');

    assert.deepStrictEqual(asked(), { batch: 1, runTransaction: 0 });
  });
});

describe('a counter that cannot be read is our fault, never "nothing used"', () => {
  const KEYED = 'usage/203.0.113.7';

  /** Lose every read of `docPath`: the database's own error, and `end()`, after which it is read again. */
  function loseReads(admin, docPath) {
    const lost = new Error('14 UNAVAILABLE: read failed');
    let down = true;
    aroundReads(admin, { before: async (asked) => { if (down && asked === docPath) throw lost; } });

    return { lost, end: () => { down = false; } };
  }

  /** That this is the one error of a failed lookup, the database's own behind it. */
  function assertTryAgain(error, lost) {
    assert.deepStrictEqual([error.code, error.message], [503, 'Something went wrong on our side. Try again in a moment.']);
    assert.strictEqual(error.cause, lost);
  }

  test('a visitor is told to try again, by consume() and by read(), and nothing is counted', async () => {
    const counters = { exports: { monthly: 3, daily: 3, total: 3 } };
    const { usage, admin, read } = await attach(null, { docs: { [KEYED]: counters } });
    const { lost, end } = loseReads(admin, KEYED);

    const consumed = await usage.forKey('203.0.113.7').consume('exports').catch((e) => e);
    const asked = await usage.forKey('203.0.113.7').read('exports').catch((e) => e);
    end();

    assertTryAgain(consumed, lost);
    assertTryAgain(asked, lost);
    assert.deepStrictEqual(await read(KEYED), counters);
  });

  test('forUser() of an account that cannot be read is told to try again', async () => {
    const { usage, admin } = await attach(account(), { docs: { [`users/${SELLER_UID}`]: seller() } });
    const { lost } = loseReads(admin, `users/${SELLER_UID}`);

    assertTryAgain(await usage.forUser(SELLER_UID).consume('exports').catch((e) => e), lost);
  });
});
