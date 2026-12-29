/**
 * Marketing prune test: the off-by-default gate on the cron entry, then the
 * per-provider lanes: each provider's OWN engagement decides that provider's
 * removals (stage 2 is SendGrid-only, stage 3 is Beehiiv on its own stats).
 *
 * The real cron stages on a real instance, over a project of the case's own on the
 * emulator. Each provider is a cloud, so its calls are swapped on the module the
 * stages reach it through. Both lanes call the providers' DELETE paths, never an unsubscribe,
 * which would revoke marketing consent for good; the live provider surface is the
 * extended contact-lifecycle suite.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/daily/marketing-prune.js'));
const pruneHelpers = require('../../../dist/omega/events/cron/helpers/marketing-prune.js');
const { providerModule } = require('../../../dist/omega/libraries/email/providers/index.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv } = require('@omega.js/backend/test');
const Context = require('../../../dist/omega/context.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { onPruneDay, fakeProviderApi, PROVIDER_KEYS, withProviderApi, SENDING, campaignCtx } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { failLookups } = require('../../lib/_firestore-faults.js');

applyEnv(PROVIDER_KEYS);

const {
  stageReengage,
  stagePrune,
  stageNewsletterPrune,
  isNewsletterInactive,
  NEWSLETTER_RECEIVED_FLOOR,
  NEWSLETTER_MIN_AGE_DAYS,
} = pruneHelpers;

const DAY = 24 * 60 * 60 * 1000;
const BRAND = { id: 'acme', name: 'Acme' };

/** The run doc id stage logs land under (the UTC year-month of the run). */
function logKey() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * A project of the case's own on the emulator: the `users` stage 3's paid
 * exclusion looks up by email (an email no user holds is a pure newsletter
 * contact), and `logged`, the run docs the lanes left. A `failing` email is the
 * one fault laid over it: the emulator never refuses a lookup.
 */
async function ownRun({ users = [], failing = [] } = {}) {
  const { admin, all } = await ownFirestore({ docs: Object.fromEntries(users.map((user, index) => [`users/_test-prune-${index}`, user])) });

  failLookups(admin, failing);

  return {
    admin,
    logged: async () => [...await all()].filter(([path]) => !path.startsWith('users/')).map(([path, data]) => ({ path, data })),
  };
}

/**
 * The real ctx a prune runs on, its instance over `admin` with this marketing block, a testing
 * run unless `env` names another. `written(level)` is the lines of that level, and `calls` and
 * `logs` are ownContext()'s.
 */
function pruneCtx(admin, marketing = NEWSLETTER_ENABLED, env = {}) {
  const { ctx, calls, logs } = ownContext(ownOmega({ admin, config: { brand: BRAND, marketing }, env }));

  return { ctx, calls, logs, written: (level) => calls.filter((call) => call.level === level).map(({ line }) => line) };
}

/** The whole cron entry on `ctx`, whose send (two clouds) keeps every campaign the re-engage stage hands it. */
function runEntry(ctx, sentCampaigns) {
  ctx.email.sendCampaign = async (campaign) => { sentCampaigns.push(campaign); return { success: true }; };

  return cron({ ctx, omega: ctx.omega });
}

/**
 * Run a stage with the provider modules swapped for the call, always
 * restoring them.
 */
async function withProviders({ sendgrid = {}, beehiiv = {} }, run) {
  const originals = { sendgrid: {}, beehiiv: {} };
  const sendgridProvider = providerModule('sendgrid');
  const beehiivProvider = providerModule('beehiiv');

  for (const [name, fn] of Object.entries(sendgrid)) {
    originals.sendgrid[name] = sendgridProvider[name];
    sendgridProvider[name] = fn;
  }

  for (const [name, fn] of Object.entries(beehiiv)) {
    originals.beehiiv[name] = beehiivProvider[name];
    beehiivProvider[name] = fn;
  }

  try {
    return await run();
  } finally {
    for (const [name, fn] of Object.entries(originals.sendgrid)) {
      sendgridProvider[name] = fn;
    }

    for (const [name, fn] of Object.entries(originals.beehiiv)) {
      beehiivProvider[name] = fn;
    }
  }
}

/**
 * The real listSubscriptions against the fake Beehiiv API.
 * @param {function(number): object} subscriptionPage - The API's nth page
 * @param {object} [options] - What the caller asks for
 * @returns {Promise<{result: object, calls: string[]}>} Its answer, and the urls it asked
 */
async function listSubscriptions(subscriptionPage, options) {
  const api = fakeProviderApi({ subscriptionPage });
  const result = await withProviderApi(api, () => {
    // The provider reads its publication off the process's instance, which this boots
    campaignCtx();

    return providerModule('beehiiv').listSubscriptions(options);
  });

  return { result, calls: api.subscriptionListings().map((call) => call.url) };
}

/** A SendGrid segment export contact (the shape getSegmentContacts returns). */
function contact(email, id) {
  return { email, id };
}

/** Stage 2's SendGrid seam: one inactive contact, no paying customers. */
function sendgridSeam(contacts, deleted) {
  return {
    resolveSegmentIds: async () => ({ engagement_inactive_6m: 'seg_inactive' }),
    createBrandScopedSegment: async () => ({ segmentId: 'seg_temp', cleanup: async () => {} }),
    getSegmentContacts: async () => ({ success: true, contacts }),
    bulkDeleteContacts: async (ids) => { deleted.push(...ids); return { success: true }; },
  };
}

/** The whole cron entry on `ctx` over one cold contact in each provider; answers what each lane did. */
async function pruneOneColdContact(ctx) {
  const deleted = [];
  const removals = [];
  const sent = [];

  await withProviders({
    sendgrid: sendgridSeam([contact('cold@gmail.com', 'sg_1')], deleted),
    beehiiv: {
      listSubscriptions: async () => ({ success: true, subscriptions: [subscription({ email: 'cold@gmail.com' })] }),
      removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
    },
  }, () => runEntry(ctx, sent));

  return { deleted, removals, sent };
}

/**
 * A Beehiiv subscription with `stats` expanded. Defaults describe a subscriber
 * old enough and mailed enough to qualify: each case overrides the one field
 * it is about.
 */
function subscription({ email, received = NEWSLETTER_RECEIVED_FLOOR, openRate = 0, clickRate = 0, ageDays = NEWSLETTER_MIN_AGE_DAYS + 30 }) {
  return {
    id: `sub_${email}`,
    email,
    status: 'active',
    created: Math.round((Date.now() - (ageDays * DAY)) / 1000),
    stats: {
      emails_received: received,
      open_rate: openRate,
      click_through_rate: clickRate,
    },
  };
}

const NEWSLETTER_ENABLED = { campaigns: { enabled: true, providers: { sendgrid: {} } }, newsletter: { enabled: true, providers: { beehiiv: {} } } };

// Both providers live, and the prune switched on: the ONE value that starts the monthly run.
const PRUNE_ENABLED = { ...NEWSLETTER_ENABLED, prune: { enabled: true } };

// Paid-ness is whatever the User calls active: the subscription_paid
// segment's two conditions (plan not basic AND status active), not a local rule.
const PAYING_USER = {
  auth: { email: 'payer@gmail.com' },
  subscription: { product: { id: 'premium' }, status: 'active' },
};

const FREE_USER = {
  auth: { email: 'free@gmail.com' },
  subscription: { product: { id: 'basic' }, status: 'active' },
};

const CANCELLED_USER = {
  auth: { email: 'cancelled@gmail.com' },
  subscription: { product: { id: 'premium' }, status: 'cancelled' },
};

// ─── isNewsletterInactive(): the Beehiiv lane's own rule ───
const INACTIVE_CASES = [
  {
    name: 'never opened or clicked across the received floor',
    subscription: { email: 'cold@gmail.com' },
    expected: true,
  },
  {
    name: 'opened at least once (a rate survives forever)',
    subscription: { email: 'opener@gmail.com', openRate: 12.5 },
    expected: false,
  },
  {
    name: 'clicked at least once',
    subscription: { email: 'clicker@gmail.com', clickRate: 4 },
    expected: false,
  },
  {
    name: 'under the received floor (a quiet channel prunes nobody)',
    subscription: { email: 'unmailed@gmail.com', received: NEWSLETTER_RECEIVED_FLOOR - 1 },
    expected: false,
  },
  {
    name: 'exactly at the received floor',
    subscription: { email: 'floor@gmail.com', received: NEWSLETTER_RECEIVED_FLOOR },
    expected: true,
  },
  {
    name: 'too new to judge (inside the grace period)',
    subscription: { email: 'fresh@gmail.com', ageDays: NEWSLETTER_MIN_AGE_DAYS - 1 },
    expected: false,
  },
];

describe('Marketing prune is strictly per-provider (SendGrid lane + Beehiiv lane)', () => {
  // ─── 1. The bug: SendGrid-inactive emails must NOT leave Beehiiv ───
  test('stage 2: a SendGrid-inactive contact is deleted from SendGrid and left in Beehiiv', async () => {
    const { admin, logged } = await ownRun();
    const { ctx } = pruneCtx(admin);
    const deleted = [];
    const beehiivRemovals = [];

    await withProviders({
      sendgrid: sendgridSeam([contact('newsletter.reader@gmail.com', 'sg_1')], deleted),
      beehiiv: {
        removeContact: async (email) => { beehiivRemovals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stagePrune(ctx.omega, ctx));

    assert.deepStrictEqual(beehiivRemovals, [], `SendGrid engagement must never delete a Beehiiv subscriber, removed: ${JSON.stringify(beehiivRemovals)}`);
    assert.deepStrictEqual(deleted, ['sg_1'], `The SendGrid delete still runs, got ${JSON.stringify(deleted)}`);

    const writes = await logged();

    assert.strictEqual(writes.length, 1, `Stage 2 writes one prune log, got ${writes.length}`);
    assert.strictEqual(writes[0].path, `marketing-prune-logs/${BRAND.id}/runs/${logKey()}`, `The SendGrid lane keeps its run doc path, got ${writes[0].path}`);
    assert.deepStrictEqual(writes[0].data.emails, ['newsletter.reader@gmail.com'], 'The log keeps the deleted emails for recoverability');
  });

  test('stage 2: a paid segment whose query cannot be scoped deletes nobody and logs one error', async () => {
    const inactive = 'SELECT c.contact_id, c.updated_at FROM contact_data as c WHERE "engagement_last" <= timestampadd(day, -180, CURRENT_TIMESTAMP)';

    // An empty query, then one with no WHERE: neither can exclude a paying customer
    for (const paidQuery of [null, 'SELECT c.contact_id, c.updated_at FROM contact_data as c']) {
      const api = fakeProviderApi({
        sendgridSegments: {
          engagement_inactive_6m: { id: 'sg_inactive_6m', query: inactive },
          subscription_paid: { id: 'sg_paid', query: paidQuery },
        },
      });
      const deleted = [];
      const { ctx, calls } = campaignCtx();

      // Every export answers both; only the missing paid exclusion would let them be deleted
      await withProviderApi(api, () => withProviders({
        sendgrid: {
          getSegmentContacts: async () => ({ success: true, contacts: [contact('cold@gmail.com', 'sg_cold'), contact('payer@gmail.com', 'sg_payer')] }),
          bulkDeleteContacts: async (ids) => { deleted.push(...ids); return { success: true }; },
        },
      }, () => stagePrune(ctx.omega, ctx)));

      const errors = calls.filter(({ level }) => level === 'error').map(({ line }) => line);

      assert.deepStrictEqual(deleted, [], `paid query ${JSON.stringify(paidQuery)}: nobody is deleted`);
      assert.strictEqual(errors.length, 1, `paid query ${JSON.stringify(paidQuery)}: one error line, got ${JSON.stringify(errors)}`);
    }
  });

  test('stage 2: a failed paid export deletes nobody and logs one error; an empty one still prunes', async () => {
    // Each temp segment is named for what it scopes, so each export answers its own
    const exports = (paidExport) => ({
      temp_seg_inactive: { success: true, contacts: [contact('cold@gmail.com', 'sg_cold')] },
      temp_seg_paid: paidExport,
    });

    const prune = async (paidExport) => {
      const { admin } = await ownRun();
      const { ctx, written } = pruneCtx(admin);
      const deleted = [];
      const answers = exports(paidExport);

      await withProviders({
        sendgrid: {
          resolveSegmentIds: async () => ({ engagement_inactive_6m: 'seg_inactive', subscription_paid: 'seg_paid' }),
          createBrandScopedSegment: async (segmentIds) => ({ segmentId: `temp_${segmentIds[0]}`, cleanup: async () => {} }),
          getSegmentContacts: async (segmentId) => {
            assert.strictEqual(segmentId in answers, true, `an export of an unknown segment: ${segmentId}`);
            return answers[segmentId];
          },
          bulkDeleteContacts: async (ids) => { deleted.push(...ids); return { success: true }; },
        },
      }, () => stagePrune(ctx.omega, ctx));

      return { deleted, errors: written('error') };
    };

    const failed = await prune({ success: false, error: 'Export job failed' });

    assert.deepStrictEqual(failed.deleted, [], 'without the paid list nobody can be spared, so nobody is deleted');
    assert.strictEqual(failed.errors.length, 1, `one error line, got ${JSON.stringify(failed.errors)}`);

    const empty = await prune({ success: true, contacts: [] });

    assert.deepStrictEqual(empty.deleted, ['sg_cold'], 'an export that answers no payer still prunes the cold contact');
  });

  // ─── 2. The Beehiiv lane's rule ───
  for (const { name, subscription: options, expected } of INACTIVE_CASES) {
    test(`isNewsletterInactive: ${name}`, () => {
      const actual = isNewsletterInactive(subscription(options), Date.now());

      assert.strictEqual(actual, expected, `Expected ${expected}, got ${actual}`);
    });
  }

  test('isNewsletterInactive: unjudgeable without stats (never delete on data we do not have)', () => {
    const bare = { id: 'sub_1', email: 'nostats@gmail.com', created: Math.round((Date.now() - (400 * DAY)) / 1000) };

    assert.strictEqual(isNewsletterInactive(bare, Date.now()), false, 'A subscription with no stats is never prunable');
    assert.strictEqual(isNewsletterInactive({ ...bare, stats: { emails_received: 40 } }, Date.now()), false, 'A stats block missing the rates is never prunable');
  });

  // ─── 3. Stage 3 deletes exactly the Beehiiv-inactive subscribers ───
  test('stage 3: deletes the Beehiiv-inactive subscribers and nobody else', async () => {
    const { admin, logged } = await ownRun();
    const { ctx } = pruneCtx(admin);
    const removals = [];
    const listArgs = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async (options) => {
          listArgs.push(options);
          return {
            success: true,
            subscriptions: [
              subscription({ email: 'cold@gmail.com' }),
              subscription({ email: 'opener@gmail.com', openRate: 22 }),
              subscription({ email: 'clicker@gmail.com', clickRate: 3 }),
              subscription({ email: 'unmailed@gmail.com', received: NEWSLETTER_RECEIVED_FLOOR - 1 }),
              subscription({ email: 'fresh@gmail.com', ageDays: 3 }),
            ],
          };
        },
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, ['cold@gmail.com'], `Only the Beehiiv-inactive subscriber is deleted, got ${JSON.stringify(removals)}`);
    assert.deepStrictEqual(listArgs, [{ status: 'active', expand: ['stats'] }], `The lane reads Beehiiv's own per-subscriber stats, got ${JSON.stringify(listArgs)}`);

    const writes = await logged();

    assert.strictEqual(writes[0]?.path, `marketing-prune-logs/${BRAND.id}/runs/${logKey()}-newsletter`, `The Beehiiv lane logs under its own run doc, got ${writes[0]?.path}`);
    assert.deepStrictEqual(writes[0].data.emails, ['cold@gmail.com'], 'The log keeps the deleted emails for recoverability');
  });

  // ─── 4. A quiet channel prunes nobody (the received-floor dormancy) ───
  test('stage 3: a channel that has barely sent prunes nobody', async () => {
    const { admin, logged } = await ownRun();
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [
            subscription({ email: 'a@gmail.com', received: 0 }),
            subscription({ email: 'b@gmail.com', received: NEWSLETTER_RECEIVED_FLOOR - 1 }),
          ],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, [], `Dormancy is the guard working, got ${JSON.stringify(removals)}`);
    assert.deepStrictEqual(await logged(), [], 'Nothing deleted means nothing logged');
  });

  // ─── 5. A failed listing deletes nothing ───
  test('stage 3: a failed listing deletes nobody', async () => {
    const { admin } = await ownRun();
    const { ctx, written } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({ success: false, error: 'Publication not found' }),
        removeContact: async (email) => { removals.push(email); return { success: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, [], `A partial or failed read must never drive deletes, got ${JSON.stringify(removals)}`);
    assert.strictEqual(written('error').length, 1, `The failed listing is logged loudly, got ${JSON.stringify(written('error'))}`);
  });

  // ─── 6. A subscriber who vanished mid-run is not counted as pruned ───
  test('stage 3: a subscriber already gone at delete time is not logged as pruned', async () => {
    const { admin, logged } = await ownRun();
    const { ctx } = pruneCtx(admin);

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [
            subscription({ email: 'cold@gmail.com' }),
            subscription({ email: 'vanished@gmail.com' }),
          ],
        }),
        // Beehiiv answers { success: true, skipped: true } when the
        // subscription is already gone: a skip is not a prune.
        removeContact: async (email) => (email === 'vanished@gmail.com'
          ? { success: true, skipped: true, reason: 'Subscriber not found' }
          : { success: true, deleted: true }),
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    const writes = await logged();

    assert.deepStrictEqual(writes[0]?.data.emails, ['cold@gmail.com'], `Only the subscribers this run actually deleted are logged, got ${JSON.stringify(writes[0]?.data.emails)}`);
    assert.strictEqual(writes[0]?.data.count, 1, `The recoverability count matches the deletes, got ${writes[0]?.data.count}`);
  });

  // The one line about each, and the address it leaves to a debug line
  const LEFT = {
    'a subscriber already gone': { email: 'vanished@gmail.com', said: 'already gone', level: 'log', answer: async () => ({ success: true, skipped: true, reason: 'Subscriber not found' }) },
    'a delete the provider refuses': { email: 'refused@gmail.com', said: 'delete failed', level: 'error', answer: async () => ({ success: false, error: 'Internal error' }) },
    'a delete that throws': { email: 'thrown@gmail.com', said: 'delete failed', level: 'error', answer: async () => { throw new Error('socket hang up'); } },
    'an account that does not load': { email: 'legacy@gmail.com', said: 'did not load', level: 'error', account: { plan: { id: 'premium' } } },
  };

  for (const [what, { email, said, level, account, answer }] of Object.entries(LEFT)) {
    // An account the model refuses is one the subscriber always has
    for (const uid of account ? ['_test-prune-0'] : ['_test-prune-0', null]) {
      test(`stage 3: ${what}, ${uid ? 'with an account: its line names it' : 'with no account: its line names nobody'}, and a debug line alone holds the address`, async () => {
        const { admin } = await ownRun({ users: uid ? [{ auth: { uid, email }, ...account }] : [] });
        const { ctx, calls, logs } = pruneCtx(admin);

        await withProviders({
          beehiiv: {
            listSubscriptions: async () => ({ success: true, subscriptions: [subscription({ email })] }),
            removeContact: answer,
          },
        }, () => stageNewsletterPrune(ctx.omega, ctx));

        const lines = calls.filter((call) => call.level !== 'debug' && call.line.includes(said));
        assert.deepStrictEqual(lines.map((call) => [call.level, call.uid]), [[level, uid]], logs.join('\n'));
        assert.deepStrictEqual(logs.filter((line) => line.includes(email)), []);
        assert.ok(calls.some((call) => call.level === 'debug' && call.line.includes(email)), 'a debug line holds the address');
      });
    }
  }

  // ─── 7. Paying customers are never pruned (stage 2's exclusion, stage 3's data) ───
  test('stage 3: a paying account is skipped and the free ones still go', async () => {
    const { admin, logged } = await ownRun({ users: [PAYING_USER, FREE_USER, CANCELLED_USER] });
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [
            subscription({ email: 'payer@gmail.com' }),
            subscription({ email: 'free@gmail.com' }),
            subscription({ email: 'cancelled@gmail.com' }),
            subscription({ email: 'noaccount@gmail.com' }),
          ],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, ['free@gmail.com', 'cancelled@gmail.com', 'noaccount@gmail.com'], `A paying account is never pruned, and nobody else is spared, got ${JSON.stringify(removals)}`);

    const writes = await logged();

    assert.strictEqual(writes[0]?.data.skippedPaid, 1, `The run log counts the skipped payer, got ${writes[0]?.data.skippedPaid}`);
    assert.deepStrictEqual(writes[0]?.data.emails, ['free@gmail.com', 'cancelled@gmail.com', 'noaccount@gmail.com'], `The run log holds only the deleted emails, got ${JSON.stringify(writes[0]?.data.emails)}`);
  });

  test('stage 3: a legacy account with a top-level plan skips that one and the run finishes', async () => {
    // A pre-account-model user document carries `plan` at the top level,
    // which the User refuses to construct. That one document is skipped;
    // the batch around it is still judged and the run completes.
    const { admin, logged } = await ownRun({ users: [{ auth: { email: 'legacy@gmail.com' }, plan: { id: 'premium' } }, FREE_USER] });
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [
            subscription({ email: 'legacy@gmail.com' }),
            subscription({ email: 'free@gmail.com' }),
            subscription({ email: 'noaccount@gmail.com' }),
          ],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.ok(removals.includes('free@gmail.com'), `The free account is still pruned, got ${JSON.stringify(removals)}`);
    assert.ok(removals.includes('noaccount@gmail.com'), `The contact with no account is still pruned, got ${JSON.stringify(removals)}`);
    assert.strictEqual((await logged()).length, 1, 'The run finished and logged its deletions');
  });

  test('stage 3: an all-paying candidate set deletes nobody', async () => {
    const { admin, logged } = await ownRun({ users: [PAYING_USER] });
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [subscription({ email: 'payer@gmail.com' })],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, [], `Nothing left to prune means no deletes, got ${JSON.stringify(removals)}`);
    assert.deepStrictEqual(await logged(), [], 'Nothing deleted means nothing logged');
  });

  test('stage 3: a subscriber whose paid lookup fails is kept for that run', async () => {
    const { admin } = await ownRun({ failing: ['unknown@gmail.com'] });
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [subscription({ email: 'unknown@gmail.com' })],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, [], `A subscriber we could not check is never deleted, got ${JSON.stringify(removals)}`);
  });

  test('stage 3: a lookup that works and finds no user stays a delete target beside a failed one', async () => {
    const { admin } = await ownRun({ failing: ['unknown@gmail.com'] });
    const { ctx } = pruneCtx(admin);
    const removals = [];

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => ({
          success: true,
          subscriptions: [
            subscription({ email: 'unknown@gmail.com' }),
            subscription({ email: 'noaccount@gmail.com' }),
          ],
        }),
        removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.deepStrictEqual(removals, ['noaccount@gmail.com'], `No user document is not a failed lookup, got ${JSON.stringify(removals)}`);
  });

  // ─── 8. The lane is gated on Beehiiv being configured ───
  test('stage 3: skips when the newsletter is disabled', async () => {
    const { admin } = await ownRun();
    const { ctx } = pruneCtx(admin, { campaigns: { enabled: true }, newsletter: { enabled: false } });
    let listed = false;

    await withProviders({
      beehiiv: {
        listSubscriptions: async () => { listed = true; return { success: true, subscriptions: [] }; },
      },
    }, () => stageNewsletterPrune(ctx.omega, ctx));

    assert.strictEqual(listed, false, 'A disabled newsletter never reaches the provider');
  });

  test('with beehiiv off stage 3 lists nobody and names the line, and stage 2 still deletes', async () => {
    const { admin } = await ownRun();
    const { ctx, logs } = pruneCtx(admin, { ...NEWSLETTER_ENABLED, newsletter: { enabled: true, providers: { beehiiv: false } } });
    const deleted = [];
    let listed = false;

    await withProviders({
      sendgrid: sendgridSeam([contact('cold@gmail.com', 'sg_1')], deleted),
      beehiiv: { listSubscriptions: async () => { listed = true; return { success: true, subscriptions: [] }; } },
    }, async () => {
      await stageNewsletterPrune(ctx.omega, ctx);
      await stagePrune(ctx.omega, ctx);
    });

    assert.strictEqual(listed, false, 'Beehiiv is never reached');
    assert.ok(logs.includes('Marketing prune: the newsletter role is off (marketing.newsletter.providers.beehiiv: false), skipping'), logs.join(' | '));
    assert.deepStrictEqual(deleted, ['sg_1'], 'the other provider prunes as it did');
  });

  test('a role the config has on and no key turns off is skipped by the name of its key', async () => {
    for (const [stage, role, key] of [[stageReengage, 'campaigns', 'SENDGRID_API_KEY'], [stagePrune, 'campaigns', 'SENDGRID_API_KEY'], [stageNewsletterPrune, 'newsletter', 'BEEHIIV_API_KEY']]) {
      const { ctx, logs } = pruneCtx((await ownRun()).admin, NEWSLETTER_ENABLED, { [key]: undefined });
      const sent = [];
      ctx.email.sendCampaign = async (campaign) => { sent.push(campaign); return { success: true }; };

      await stage(ctx.omega, ctx);

      assert.deepStrictEqual(sent, [], `${stage.name} sends nothing`);
      assert.ok(logs.includes(`Marketing prune: the ${role} role is off (no ${key}), skipping`), `${stage.name}: ${logs.join(' | ')}`);
    }
  });

  // This process holds both keys, so a role read off it would be on for every brand
  test('each stage reads its provider\'s role off the instance\'s own env', async () => {
    const run = async (stage, env) => {
      const instance = bootOmega(undefined, { env });
      const reached = [];

      instance.config.marketing = NEWSLETTER_ENABLED;
      instance.firebase.admin = (await ownRun()).admin;

      await withProviders({
        sendgrid: {
          ...sendgridSeam([contact('cold@gmail.com', 'sg_1')], []),
          resolveSegmentIds: async () => { reached.push('sendgrid'); return {}; },
        },
        beehiiv: {
          listSubscriptions: async () => { reached.push('beehiiv'); return { success: true, subscriptions: [] }; },
        },
      }, () => stage(instance, new Context(instance, {}, { functionName: 'prune' })));

      return reached;
    };

    assert.deepStrictEqual(await run(stagePrune, ownEnv()), ['sendgrid'], 'stage 2 runs for an instance that holds the key');
    assert.deepStrictEqual(await run(stagePrune, ownEnv(['SENDGRID_API_KEY'])), [], 'and never for one that holds none');
    assert.deepStrictEqual(await run(stageNewsletterPrune, ownEnv()), ['beehiiv'], 'stage 3 runs for an instance that holds the key');
    assert.deepStrictEqual(await run(stageNewsletterPrune, ownEnv(['BEEHIIV_API_KEY'])), [], 'and never for one that holds none');
  });

  // ─── 9. listSubscriptions: the pagination contract ───
  test('listSubscriptions: follows the cursor to the end', async () => {
    const pages = [
      { data: [{ id: 'sub_1' }, { id: 'sub_2' }], has_more: true, next_cursor: 'cursor_2' },
      { data: [{ id: 'sub_3' }], has_more: false, next_cursor: null },
    ];
    const { result, calls } = await listSubscriptions((n) => pages[n - 1], { status: 'active', expand: ['stats'] });

    assert.strictEqual(result.success, true, `Expected a successful walk, got ${JSON.stringify(result)}`);
    assert.strictEqual(result.subscriptions.length, 3, `Every page's subscribers are collected, got ${result.subscriptions.length}`);
    assert.strictEqual(calls.length, 2, `The walk stops on has_more: false, got ${calls.length} calls`);
    assert.match(calls[0], /limit=100/, `The first page asks for a full page, got ${calls[0]}`);
    assert.match(calls[0], /status=active/, `The status filter rides the query, got ${calls[0]}`);
    assert.deepStrictEqual(new URL(calls[0]).searchParams.getAll('expand[]'), ['stats'], `The stats expand rides the query, got ${calls[0]}`);
    assert.ok(!calls[0].includes('cursor='), `The first page carries no cursor, got ${calls[0]}`);
    assert.match(calls[1], /cursor=cursor_2/, `The next page carries the returned cursor, got ${calls[1]}`);
  });

  test('listSubscriptions: an offset-paginated response fails instead of truncating', async () => {
    const full = { data: Array.from({ length: 100 }, (_, i) => ({ id: `sub_${i}` })), limit: 100, page: 1, total_pages: 3 };
    const { result, calls } = await listSubscriptions(() => full);

    assert.strictEqual(result.success, false, `A response with no has_more and more pages behind it must fail, got ${JSON.stringify(result).slice(0, 120)}`);
    assert.match(result.error, /offset/i, `The error names the shape, got ${result.error}`);
    assert.strictEqual(calls.length, 1, `The walk stops at the unexpected shape, got ${calls.length} calls`);

    // The carve-out: one short page with nothing behind it is complete, not truncated.
    const { result: short } = await listSubscriptions(() => ({ data: [{ id: 'sub_1' }, { id: 'sub_2' }], limit: 100 }));

    assert.strictEqual(short.success, true, `A single short page is a complete list, got ${JSON.stringify(short).slice(0, 120)}`);
    assert.strictEqual(short.subscriptions.length, 2, `Got ${short.subscriptions.length}`);
  });

  test('listSubscriptions: the page cap fails instead of truncating', async () => {
    const { result, calls } = await listSubscriptions((n) => ({ data: [{ id: `sub_${n}` }], has_more: true, next_cursor: `cursor_${n}` }));

    assert.strictEqual(result.success, false, `A never-ending walk must fail, got ${JSON.stringify(result).slice(0, 120)}`);
    assert.match(result.error, /500 pages/, `The error names the cap, got ${result.error}`);
    assert.strictEqual(calls.length, 500, `The cap stops the walk at 500 pages, got ${calls.length}`);
    assert.strictEqual(result.subscriptions, undefined, 'A capped walk reports no list at all, so nobody can prune from it');
  });

  // ─── 10. The cron entry reads a switch that is off until a brand turns it on ───
  // The deletions cannot be undone, so only a written `true` runs them
  for (const [what, prune] of [
    ['no prune key', undefined],
    ['prune.enabled = false', { enabled: false }],
    ['a null at prune.enabled', { enabled: null }],
    ['a null for the whole prune section', null],
  ]) {
    test(`entry: ${what} mails nobody, deletes nobody and logs why`, async () => {
      const { admin, logged } = await ownRun();
      const { ctx, logs } = pruneCtx(admin, { ...NEWSLETTER_ENABLED, prune }, SENDING);
      const run = await onPruneDay(() => pruneOneColdContact(ctx));

      assert.deepStrictEqual(run, { deleted: [], removals: [], sent: [] });
      assert.deepStrictEqual(await logged(), [], 'nothing ran, so nothing is stored');
      assert.ok(logs.includes('Marketing prune: disabled (marketing.prune.enabled is not true)'), logs.join(' | '));
    });
  }

  for (const [beside, marketing] of [['beside both lists turned on', PRUNE_ENABLED], ['and not a line about either list', { prune: { enabled: true } }]]) {
    test(`entry: prune.enabled = true ${beside} runs every lane, each by its own numbers`, async () => {
      const { admin, logged } = await ownRun();
      const { ctx } = pruneCtx(admin, marketing, SENDING);
      const deleted = [];
      const removals = [];
      const sent = [];

      await onPruneDay(() => withProviders({
        sendgrid: sendgridSeam([contact('cold@gmail.com', 'sg_1')], deleted),
        beehiiv: {
          listSubscriptions: async () => ({
            success: true,
            subscriptions: [subscription({ email: 'cold@gmail.com', openRate: 22 }), subscription({ email: 'quiet@gmail.com' })],
          }),
          removeContact: async (email) => { removals.push(email); return { success: true, deleted: true }; },
        },
      }, () => runEntry(ctx, sent)));

      assert.deepStrictEqual(deleted, ['sg_1'], `The SendGrid lane still deletes, got ${JSON.stringify(deleted)}`);
      assert.deepStrictEqual(removals, ['quiet@gmail.com'], `The Beehiiv lane still deletes, by Beehiiv's own stats, got ${JSON.stringify(removals)}`);
      assert.strictEqual(sent.length, 1, `The re-engagement campaign still sends, got ${sent.length}`);

      const writes = await logged();

      assert.deepStrictEqual(writes.map((write) => write.path), [
          `marketing-prune-logs/${BRAND.id}/runs/${logKey()}`,
          `marketing-prune-logs/${BRAND.id}/runs/${logKey()}-newsletter`,
        ], `Both lanes log their run doc, got ${JSON.stringify(writes.map((write) => write.path))}`);
    });
  }

  test('forgetPruned: a deleted account\'s address is taken out of what each lane logged, and no other one is', async () => {
    const { admin, logged } = await ownRun();
    const cold = ['cold@gmail.com', 'quiet@gmail.com'];
    await onPruneDay(() => withProviders({
      sendgrid: sendgridSeam(cold.map((email) => contact(email, email)), []),
      beehiiv: {
        listSubscriptions: async () => ({ success: true, subscriptions: cold.map((email) => subscription({ email })) }),
        removeContact: async () => ({ success: true, deleted: true }),
      },
    }, () => runEntry(pruneCtx(admin, PRUNE_ENABLED, SENDING).ctx, [])));
    const emails = async () => (await logged()).map(({ data }) => data.emails);
    assert.deepStrictEqual(await emails(), [cold, cold], 'the premise: both lanes logged both');

    await pruneHelpers.forgetPruned({ admin, email: 'cold@gmail.com' });

    assert.deepStrictEqual(await emails(), [['quiet@gmail.com'], ['quiet@gmail.com']]);
  });

  // A test that runs the daily jobs on the 1st would mail and delete a brand's real contacts
  for (const [lane, env] of [['a plain', { TEST_EXTENDED_MODE: undefined }], ['an extended', { TEST_EXTENDED_MODE: '1' }]]) {
    test(`entry: ${lane} testing run asks neither provider for anything`, async () => {
      const { admin, logged } = await ownRun();
      const { ctx } = pruneCtx(admin, PRUNE_ENABLED, env);
      const api = fakeProviderApi();

      await onPruneDay(() => withProviderApi(api, () => cron({ ctx, omega: ctx.omega })));

      assert.deepStrictEqual(api.calls.map(({ method, url }) => `${method} ${url}`), []);
      assert.deepStrictEqual(await logged(), [], 'nothing ran, so nothing is logged');
    });
  }

  // ─── 11. The prune day and the run key are UTC ───
  test('entry: the UTC 1st runs every lane under the UTC month\'s key, though the machine\'s zone is still on the 31st', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T03:00:00.000Z') });
    const { admin, logged } = await ownRun();
    const run = await pruneOneColdContact(pruneCtx(admin, PRUNE_ENABLED, SENDING).ctx);

    assert.deepStrictEqual(run.deleted, ['sg_1'], `February 1st in UTC is the prune day, got ${JSON.stringify(run.deleted)}`);
    assert.deepStrictEqual((await logged()).map((write) => write.path), [
      `marketing-prune-logs/${BRAND.id}/runs/2026-02`,
      `marketing-prune-logs/${BRAND.id}/runs/2026-02-newsletter`,
    ], 'each lane logs under the UTC month, never the machine\'s January');
  });

  test('entry: a UTC 31st prunes nothing, though the machine\'s zone is already on the 1st', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-31T12:00:00.000Z') });
    const { admin, logged } = await ownRun();
    const run = await pruneOneColdContact(pruneCtx(admin, PRUNE_ENABLED, SENDING).ctx);

    assert.deepStrictEqual(run, { deleted: [], removals: [], sent: [] }, 'January 31st in UTC is no prune day, whatever day it is at UTC+14');
    assert.deepStrictEqual(await logged(), [], 'nothing ran, so nothing is logged');
  });

  // ─── 12. A refusal can quote the address it refused ───
  const QUOTED = 'cold@gmail.com';
  const REFUSAL = `The address ${QUOTED} is not verified.`;

  /** That a line opens each of `stages` with the refusal, and none holds the address. */
  function assertHidden(logs, stages) {
    assert.deepStrictEqual(logs.filter((line) => line.includes(QUOTED)), []);
    assert.deepStrictEqual(stages.filter((stage) => !logs.some((line) => line.includes(stage) && line.includes('The address *** is not verified.'))), [], logs.join('\n'));
  }

  test('stage 1: a re-engagement email SendGrid refuses has its line, without the address the refusal quotes', async () => {
    const { ctx, logs } = pruneCtx((await ownRun()).admin, NEWSLETTER_ENABLED, SENDING);

    await withProviderApi({ fetch: async () => new Response(REFUSAL, { status: 400 }) }, () => stageReengage(ctx.omega, ctx));

    assertHidden(logs, ['Re-engagement result:']);
  });

  test('entry: each stage that throws a refusal has its line, without the address the refusal quotes', async () => {
    const { ctx, logs } = pruneCtx((await ownRun()).admin, PRUNE_ENABLED, SENDING);
    const refuse = async () => { throw new Error(REFUSAL); };
    ctx.email.sendCampaign = refuse;

    await onPruneDay(() => withProviders({
      sendgrid: { resolveSegmentIds: refuse },
      beehiiv: { listSubscriptions: refuse },
    }, () => cron({ ctx, omega: ctx.omega })));

    assertHidden(logs, ['Stage 1 (re-engagement) failed:', 'Stage 2 (SendGrid prune) failed:', 'Stage 3 (Beehiiv prune) failed:']);
  });
});
