/**
 * How visitors who are not signed in are counted: each by the address the platform names,
 * a whole IPv6 network as one, and all of them together under the brand's number for the
 * day (`usage.signedOut.maxPerDay`), whose total has a record for each UTC day. The contract:
 * docs/backend/usage-rate-limiting.md.
 *
 * Each visitor is a real request of a real instance, over a project of the case's own on the
 * emulator, with the headers as Google, Hosting and Cloudflare write them.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { aroundReads, meetAtReads } = require('../lib/_firestore-faults.js');
const { ownBackend, recordLines } = require('../lib/_request-lines.js');

const beforeCreate = loadHandler(require.resolve('../../dist/omega/events/auth/before-create.js'));

// Four questions and a hundred reviews a month, on the plan every visitor is on
const CATALOG = {
  questions: { name: 'Questions', usage: { pace: false } },
  reviews: { name: 'Reviews', usage: { pace: false } },
};
const PRODUCTS = [{ id: 'basic', name: 'Basic', features: { questions: 4, reviews: 100 } }];

// Each case starts half an hour before midnight UTC, and a new day is half an hour after it
const EVENING = Date.parse('2026-03-10T23:30:00.000Z');
const NEXT_DAY = Date.parse('2026-03-11T00:30:00.000Z');
const TOTAL = 'usage/signed-out-2026-03-10';
const NEXT_TOTAL = 'usage/signed-out-2026-03-11';
const FULL_DAY = 'Today\'s uses for visitors who are not signed in are all taken. Sign in to go on, or try again tomorrow.';

// A live project, since a demo one has no edge key
const LIVE = { provider: 'firebase', config: { projectId: 'acme-live' } };

// A machine of Google's, and one of Cloudflare's own addresses
const GOOGLE = '142.250.32.168';
const CLOUDFLARE = '162.158.1.1';

const direct = (address) => ({ 'x-forwarded-for': address });
const throughCloudflare = (address) => ({ 'x-forwarded-for': `${CLOUDFLARE}, ${GOOGLE}`, 'cf-connecting-ip': address });

/** The nth of some visitors, each on a network of their own. */
const visitor = (n) => direct(`203.0.113.${n}`);

const PERSON = {
  auth: { uid: 'person-1', email: 'person@example.com' },
  api: { clientId: 'client-1', privateKey: 'key-of-the-person' },
  subscription: { product: { id: 'basic' }, status: 'active' },
  usage: {},
};
const SIGNED_IN = { ...direct('203.0.113.200'), authorization: `Bearer ${PERSON.api.privateKey}` };

/** The three numbers of a stored counter. */
const numbersOf = ({ monthly, daily, total }) => [monthly, daily, total];

/** The error a use ends with; one that goes through fails the case. */
const refusal = (use) => use.then(() => assert.fail('the use went through'), (error) => error);

/** Give the local store a folder of the case's own: it is one file per name in the machine's temp folder, which a running backend shares. */
function ownLocalStore(t) {
  const store = mkTmp('omega-usage-store-');
  t.mock.method(os, 'tmpdir', () => store);
}

/**
 * A brand on a domain of its own with no edge key yet, on the evening of March 10, over a project
 * of the case's own that holds one account.
 * @param {object} t - The case, whose clock stands still until it moves it
 * @param {object} [options] - `maxPerDay`, the brand's number for the day, and `config`, more top-level config keys
 * @returns {Promise<object>} ownFirestore's answer; `start()`, one more running copy of its backend;
 *   `use(headers, feature, { amount, on, mode })`, one use by a visitor as a route counts it;
 *   `usedByAll(day)`, that day's total; and `reports`, what was reported as an error
 */
async function brand(t, { maxPerDay = 2000, config } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: EVENING });
  const own = await ownFirestore({ docs: { [`users/${PERSON.auth.uid}`]: PERSON } });
  const reports = [];
  const start = () => {
    const omega = ownOmega({
      admin: own.admin,
      env: { OMEGA_EDGE_KEY: undefined },
      config: { features: CATALOG, payment: { products: PRODUCTS }, usage: { signedOut: { maxPerDay } }, cloud: LIVE, ...config },
    });
    // Sentry is a cloud, so a report stops here
    omega.sentry = { captureException: (error) => { reports.push(error.message); } };

    return omega;
  };
  const running = start();

  return {
    ...own,
    start,
    reports,
    // Off the whole list, so a hold or a fault a case lays on reading the total is not met here
    usedByAll: async (day = TOTAL) => (await own.all()).get(day)?.daily ?? 0,
    context: (headers, on = running) => ownContext(on, { req: { method: 'POST', headers, query: {}, body: {} } }).ctx,
    use(headers, feature = 'questions', { amount, on, mode = 'firestore' } = {}) {
      const ctx = this.context(headers, on);

      return ctx.usage.configure({ unauthenticatedMode: mode }).forKey(ctx.request.geolocation.ip).consume(feature, amount);
    },
  };
}

describe('visitors who come through Cloudflare', () => {
  const saidOfTheKey = (written) => written().lines.filter((line) => line.includes('OMEGA_EDGE_KEY'));

  test('each-is-held-by-their-own-limit-and-one-line-names-the-command-that-makes-the-brand-s-key', async (t) => {
    const acme = await brand(t, { maxPerDay: 1 });
    await acme.use(visitor(1));
    const written = recordLines(t);

    await acme.use(throughCloudflare('203.0.113.7'));
    await acme.use(throughCloudflare('203.0.113.8'));

    assert.strictEqual((await acme.read('usage/203.0.113.7')).questions.daily, 1);
    assert.strictEqual(await acme.usedByAll(), 1, 'the day\'s number is the one of the visitor before them');
    const said = saidOfTheKey(written);
    assert.strictEqual(said.length, 1, said.join('\n'));
    assert.ok(said[0].includes('OMEGA_EDGE_KEY is not set: run npx omega manage, then npx omega deploy'), said[0]);
  });

  test('the-day-s-number-stays-whole-for-a-visitor-who-comes-another-way', async (t) => {
    const acme = await brand(t, { maxPerDay: 1 });
    for (const address of ['203.0.113.7', '203.0.113.7', '203.0.113.8']) await acme.use(throughCloudflare(address));

    assert.strictEqual(await acme.usedByAll(), 0);
    assert.strictEqual((await acme.use(visitor(1))).used, 1);

    await acme.use(throughCloudflare('203.0.113.7'), 'questions', { amount: -1 });
    assert.strictEqual(await acme.usedByAll(), 1, 'and a use given back takes nothing off it');
  });

  for (const [which, config] of Object.entries({
    'on-its-github-pages-address': { brand: { id: 'acme', name: 'Acme', url: 'https://acme.github.io/acme-web' } },
    'whose-edge-service-is-off': { edge: { providers: { cloudflare: { enabled: false } } } },
  })) {
    test(`a-brand-${which}-has-no-key-so-no-line-asks-for-one`, async (t) => {
      const acme = await brand(t, { config });
      const written = recordLines(t);

      assert.strictEqual((await acme.use(throughCloudflare('203.0.113.7'))).used, 1);

      assert.deepStrictEqual(saidOfTheKey(written), []);
    });
  }

  test('two-behind-the-same-address-of-cloudflares-are-two-callers', async (t) => {
    const acme = await brand(t);
    for (let n = 0; n < 4; n++) await acme.use(throughCloudflare('203.0.113.7'));

    assert.strictEqual((await refusal(acme.use(throughCloudflare('203.0.113.7')))).code, 429);
    assert.strictEqual((await acme.use(throughCloudflare('203.0.113.8'))).used, 1);
  });
});

describe('a visitor is counted by the address the platform names', () => {
  for (const [way, headersOf] of Object.entries({
    'with-no-proxy-in-front': (n) => ({ 'x-forwarded-for': `198.51.100.${n}, 203.0.113.7` }),
    'through-hosting': (n) => ({ 'x-forwarded-for': `203.0.113.7, 142.250.32.${n}`, 'cf-connecting-ip': `198.51.100.${n}` }),
  })) {
    test(`a-visitor-is-counted-by-the-address-the-platform-names-${way}`, async (t) => {
      const acme = await brand(t);
      for (let n = 1; n <= 4; n++) await acme.use(headersOf(n));

      const error = await refusal(acme.use(headersOf(5)));

      assert.strictEqual(error.code, 429, error.message);
      assert.deepStrictEqual(numbersOf((await acme.read('usage/203.0.113.7')).questions), [4, 4, 4]);
    });
  }

  test('one-that-names-no-address-is-counted-with-every-other-such-one', async (t) => {
    const acme = await brand(t);

    await acme.use({});
    await acme.use(direct('a/b/c'));

    assert.deepStrictEqual(numbersOf((await acme.read('usage/unknown')).questions), [2, 2, 2]);
  });

  test('their-record-and-the-day-s-total-belong-to-nobody-and-that-is-no-counter', async (t) => {
    const acme = await brand(t);

    const first = await acme.use(visitor(1));
    // A request of its own, so it counts on from what is stored
    const counter = acme.context(visitor(1)).usage.forKey('203.0.113.1');
    const second = await counter.consume('questions');

    const [own, total] = [await acme.read('usage/203.0.113.1'), await acme.read(TOTAL)];
    assert.deepStrictEqual([own.owner, total.owner], [null, null]);
    assert.deepStrictEqual([first, second].map(({ used, left }) => [used, left]), [[1, 3], [2, 2]]);
    assert.deepStrictEqual([numbersOf(own.questions), total.daily], [[2, 2, 2], 2]);
    assert.deepStrictEqual(Object.keys(counter.counters()), ['questions']);
  });

  test('a-day-s-total-that-starts-with-a-refusal-belongs-to-nobody-too', async (t) => {
    const acme = await brand(t, { maxPerDay: 1 });

    await refusal(acme.use(visitor(1), 'questions', { amount: 2 }));

    assert.deepStrictEqual(await acme.read(TOTAL), { owner: null, told: true });
  });

  test('one-network-is-one-caller', async (t) => {
    const acme = await brand(t);
    const omega = acme.start();

    // An event counts with no request, so its key alone says who it is
    for (const key of ['2001:db8:1:2::1', '2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:db8:1:3::1', '203.0.113.7', '::ffff:203.0.113.7', 'installation-7']) {
      await new Context(omega).usage.forKey(key).consume('questions');
    }

    const used = {};
    for (const [docPath, record] of await acme.all()) {
      if (docPath.startsWith('usage/') && docPath !== TOTAL) used[docPath] = record.questions.daily;
    }
    assert.deepStrictEqual(used, {
      'usage/2001:db8:1:2::': 2,
      'usage/2001:db8:1:3::': 1,
      'usage/203.0.113.7': 2,
      'usage/installation-7': 1,
    });
  });
});

describe('the day\'s number holds for all visitors together', () => {
  test('the-day-s-number-holds-for-all-visitors-together-over-every-feature-and-for-nobody-signed-in', async (t) => {
    const acme = await brand(t, { maxPerDay: 5 });
    for (let n = 1; n <= 5; n++) await acme.use(visitor(n), n % 2 ? 'questions' : 'reviews');

    const error = await refusal(acme.use(visitor(6)));

    assert.deepStrictEqual([error.code, error.message], [429, FULL_DAY]);
    assert.strictEqual((await acme.context(SIGNED_IN).usage.consume('questions')).used, 1, 'a person who is signed in goes on');
    assert.strictEqual(await acme.usedByAll(), 5);
  });

  for (const mode of ['firestore', 'local']) {
    test(`a-new-day-starts-by-itself-with-the-counts-in-${mode === 'local' ? 'the-process' : 'firestore'}`, async (t) => {
      ownLocalStore(t);
      const acme = await brand(t, { maxPerDay: 2 });
      for (const n of [1, 2]) await acme.use(visitor(n), 'questions', { mode });
      assert.strictEqual((await refusal(acme.use(visitor(3), 'questions', { mode }))).message, FULL_DAY);

      t.mock.timers.setTime(NEXT_DAY);

      assert.strictEqual((await acme.use(visitor(3), 'questions', { mode })).used, 1);
      if (mode === 'firestore') assert.deepStrictEqual([await acme.usedByAll(), await acme.usedByAll(NEXT_TOTAL)], [2, 1]);
    });
  }

  test('a-visitor-over-their-own-limit-takes-nothing-from-it', async (t) => {
    const acme = await brand(t);
    for (let n = 0; n < 4; n++) await acme.use(visitor(1));

    await refusal(acme.use(visitor(1)));

    assert.strictEqual(await acme.usedByAll(), 4);
  });

  test('a-use-given-back-leaves-both-records-as-they-were-on-a-full-day-too', async (t) => {
    const acme = await brand(t, { maxPerDay: 2 });
    const stored = async () => [numbersOf((await acme.read('usage/203.0.113.1')).questions), await acme.usedByAll()];
    await acme.use(visitor(1));
    const before = await stored();

    await acme.use(visitor(1));
    assert.strictEqual((await refusal(acme.use(visitor(2)))).message, FULL_DAY);
    await acme.use(visitor(1), 'questions', { amount: -1 });

    assert.deepStrictEqual(await stored(), before);
    assert.deepStrictEqual(before, [[1, 1, 1], 1]);
  });

  test('ten-visitors-at-once-count-ten', async (t) => {
    const acme = await brand(t);
    // None goes on before each of them has read the total
    meetAtReads(acme.admin, 10, [TOTAL]);

    await Promise.all(Array.from({ length: 10 }, (_, n) => acme.use(visitor(n + 1))));

    assert.strictEqual(await acme.usedByAll(), 10);
  });

  test('the-first-refusal-of-a-day-is-one-report-that-names-the-key-however-many-copies-run', async (t) => {
    const acme = await brand(t, { maxPerDay: 1 });
    await acme.use(visitor(1));

    for (const on of [acme.start(), acme.start(), acme.start()]) {
      assert.strictEqual((await refusal(acme.use(visitor(2), 'questions', { on }))).code, 429);
    }

    assert.strictEqual(acme.reports.length, 1, acme.reports.join('\n'));
    assert.ok(acme.reports[0].includes('usage.signedOut.maxPerDay'), acme.reports[0]);
  });

  test('a-total-that-cannot-be-read-asks-the-visitor-to-try-again-and-nothing-is-counted', async (t) => {
    const acme = await brand(t);
    let down = true;
    aroundReads(acme.admin, { before: async (docPath) => { if (down && docPath === TOTAL) throw new Error('14 UNAVAILABLE: read failed'); } });

    const error = await refusal(acme.use(visitor(1)));
    down = false;

    assert.strictEqual(error.code, 503, error.message);
    assert.deepStrictEqual([await acme.read('usage/203.0.113.1'), await acme.usedByAll()], [undefined, 0]);
  });

  test('a-brand-that-counts-visitors-in-its-process-keeps-the-total-there', async (t) => {
    ownLocalStore(t);
    const acme = await brand(t, { maxPerDay: 2 });
    const local = { mode: 'local' };
    for (const n of [1, 2]) await acme.use(visitor(n), 'questions', local);

    const error = await refusal(acme.use(visitor(3), 'questions', local));

    assert.deepStrictEqual([error.code, error.message], [429, FULL_DAY]);
    assert.deepStrictEqual([...(await acme.all()).keys()], [`users/${PERSON.auth.uid}`], 'nothing of it is in Firestore');
  });

  test('on-a-full-day-the-newsletter-form-an-unsubscribe-link-and-a-sign-up-still-work', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: EVENING });
    const HMAC_KEY = 'made-up-unsubscribe-key';
    const EMAIL = 'quentin.featherstone@omegajs-test.dev';
    const full = { daily: 1, told: true };
    const { ask, omega, read } = await ownBackend(t, {
      docs: { [TOTAL]: full },
      config: { usage: { signedOut: { maxPerDay: 1 } } },
      env: { UNSUBSCRIBE_HMAC_KEY: HMAC_KEY },
    });
    const headers = direct('203.0.113.7');

    const form = await ask({ path: '/omega/marketing/contacts', method: 'POST', headers, body: { email: EMAIL, source: 'footer', firstName: 'Quentin', lastName: 'Featherstone' } });
    const link = await ask({
      path: '/omega/marketing/email-preferences',
      method: 'POST',
      headers,
      body: { email: EMAIL, asmId: '24077', action: 'unsubscribe', sig: crypto.createHmac('sha256', HMAC_KEY).update(EMAIL).digest('hex') },
    });
    await beforeCreate({
      ctx: ownContext(omega).ctx,
      omega,
      user: { uid: 'new-person', email: EMAIL },
      context: { ipAddress: '203.0.113.7', timestamp: new Date().toUTCString() },
    });

    assert.deepStrictEqual([form, link].map(({ status, text }) => [status, text]), Array(2).fill([200, '{"success":true}']));
    const { 'marketing-subscribe': subscribed, 'email-preferences': unsubscribed, signups } = await read('usage/203.0.113.7');
    assert.deepStrictEqual([subscribed, unsubscribed, signups].map(({ daily }) => daily), [1, 1, 1], 'each went on its own counter');
    assert.deepStrictEqual(await read(TOTAL), full);
  });
});
