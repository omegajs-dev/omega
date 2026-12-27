/**
 * A permanent brand-config hole (a CODED 400) fails a campaign in ONE cron pass;
 * any other throw stays at 'processing' for the stale-lease reclaim.
 *
 * The fault reaches the cron three ways: thrown by the send (push), CARRIED in
 * a provider result (sendCampaign() turns an email throw into { success: false,
 * error, code }), and thrown by the generator pipeline (the AI library's 400s).
 *
 * The real cron runs on a real instance over a project of the case's own on the
 * emulator, so the due campaigns it reads are the case's. The hole is in its config.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/marketing-campaigns.js'));
const { PROCESSING_LEASE_SECONDS, GENERATOR_MAX_ATTEMPTS } = require('../../../dist/omega/events/cron/helpers/marketing-campaigns.js');
const newsletter = require('../../../dist/omega/libraries/email/generators/newsletter.js');
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const { getNextFutureOccurrence } = require('../../../dist/omega/libraries/email/constants.js');
const { recurringCampaigns } = require('../../../dist/omega/libraries/email/recurring-campaigns.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { PROVIDER_KEYS } = require('../../lib/_campaign-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { stamp } = require('../../lib/_webhook-harness.js');

// The config-hole message the email library actually throws (prepare.js).
const EMAIL_CONFIG_HOLE = 'Missing brand.contact.email in config/omega.json5';

// No `url` — the push path's coded-400 config hole (notification.js throws it).
const BRAND_WITHOUT_URL = { id: 'acme', name: 'Acme' };

const COLLECTION = 'marketing-campaigns';

// Both email services on, and omega's own campaigns in both, so a due campaign reaches the send
const MARKETING = {
  campaigns: { enabled: true, recurring: { enabled: true }, providers: { sendgrid: {} } },
  newsletter: { enabled: true, recurring: { enabled: true }, providers: { beehiiv: {} } },
};

// The campaigns the cron makes for such a brand, which no case here counts
const BUILT_IN = recurringCampaigns().map(({ id }) => id);

/**
 * Run one cron pass over the seeded campaigns (keyed by id) and return the
 * resulting docs as a Map of id to doc, the built-in ones left out.
 *
 * `sendCampaign` defaults to a throw so an accidental email dispatch on the
 * push cases is loud rather than silently passing; the email cases pass their
 * own. `generate` swaps the newsletter generator's export for the run (the
 * cron's helper requires the module by path on each run, so the require cache
 * IS the seam) and is always restored.
 */
async function runCron(seed, { sendCampaign, generate } = {}) {
  const { admin, all } = await ownFirestore({ docs: Object.fromEntries(Object.entries(seed).map(([id, doc]) => [`${COLLECTION}/${id}`, doc])) });

  const omega = ownOmega({ admin, config: { brand: BRAND_WITHOUT_URL, marketing: MARKETING }, env: PROVIDER_KEYS });
  const { ctx, calls } = ownContext(omega);

  // The send's one door to the providers, which are clouds
  ctx.email.sendCampaign = sendCampaign
    || (async () => { throw new Error('sendCampaign() should not be reached'); });

  const original = newsletter.generate;

  if (generate) {
    newsletter.generate = generate;
  }

  try {
    await cron({ ctx, omega });
  } finally {
    newsletter.generate = original;
  }

  const store = new Map([...await all()]
    .filter(([docPath]) => docPath.startsWith(`${COLLECTION}/`))
    .map(([docPath, doc]) => [docPath.slice(COLLECTION.length + 1), doc])
    .filter(([id]) => !BUILT_IN.includes(id)));

  return { store, errors: calls.filter(({ level }) => level === 'error').map(({ line }) => line) };
}

/** A due push campaign whose title/body are set — the send reaches buildPayload. */
function pushCampaign(now, extra = {}) {
  return {
    status: 'pending',
    type: 'push',
    sendAt: now - 600,
    settings: { name: '[TEST] Config fault', subject: 'Body copy' },
    metadata: { created: stamp(now), updated: stamp(now) },
    ...extra,
  };
}

/** A due email campaign. */
function emailCampaign(now, extra = {}) {
  return {
    status: 'pending',
    type: 'email',
    sendAt: now - 600,
    settings: { name: '[TEST] Config fault', subject: 'Subject' },
    metadata: { created: stamp(now), updated: stamp(now) },
    ...extra,
  };
}

/** A due newsletter-generator campaign. */
function generatorCampaign(now, extra = {}) {
  return emailCampaign(now, { generator: 'newsletter', ...extra });
}

const WEEKLY = { pattern: 'weekly', hour: 10, minute: 0, day: 1 };

describe('Campaign config faults finalize as failed (no forever-retry)', () => {
  test('a coded-400 config fault fails the campaign in one pass', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron({ '_fault-oneoff': pushCampaign(now) });
    const doc = store.get('_fault-oneoff');

    assert.strictEqual(doc.status, 'failed', 'a config hole must be finalized, not left for the lease reclaim');
    assert.match(doc.error, /brand\.url/, 'the error names the missing config key');
    assert.ok(doc.metadata?.updated, 'the finalize stamps metadata.updated');
  });

  test('a recurring campaign fails outright too (a recurrence cannot heal it)', async () => {
    const now = Math.round(Date.now() / 1000);
    const sendAt = now - 600;
    const { store } = await runCron({
      '_fault-recurring': pushCampaign(now, { recurrence: WEEKLY }),
    });
    const doc = store.get('_fault-recurring');

    assert.strictEqual(doc.status, 'failed', 'the recurring doc fails rather than returning to pending');
    assert.strictEqual(doc.sendAt, sendAt, 'sendAt is NOT advanced: the next occurrence meets the same hole');
    assert.match(doc.error, /brand\.url/, 'the error names the missing config key');
  });

  test('an uncoded (transient) throw still stays processing for the lease reclaim', async () => {
    const now = Math.round(Date.now() / 1000);
    // No subject/body: notification.send() throws a CODE-LESS error, the
    // transient shape. Unchanged behavior: the doc keeps its lease.
    const { store, errors } = await runCron({
      '_transient': pushCampaign(now, { settings: { name: '[TEST] Transient' } }),
    });
    const doc = store.get('_transient');

    assert.strictEqual(doc.status, 'processing', 'a code-less failure keeps the stale-lease retry path');
    assert.ok(!doc.error, 'no terminal error field is written');
    assert.strictEqual(errors.length, 1, 'the rejection is still reported once');
    assert.match(errors[0], /title and body are required/, 'the reported reason is the real throw');
  });

  test('a stale lease is still reclaimed and re-processed', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron({
      '_stale': pushCampaign(now, {
        status: 'processing',
        processingStartedAt: now - PROCESSING_LEASE_SECONDS - 600,
      }),
    });
    const doc = store.get('_stale');

    // Reclaimed → pending, then picked up by the same pass's due query and
    // finalized by the config fault. The reclaim itself is untouched.
    assert.strictEqual(doc.status, 'failed', 'the reclaimed campaign is processed in the same pass');
  });

  // ---------- Email path: the fault is CARRIED, not thrown ----------
  test('sendCampaign keeps a provider throw\'s code (and omits it when absent)', () => {
    const coded = Marketing.providerFailure(errorWithCode(EMAIL_CONFIG_HOLE, 400));

    assert.strictEqual(coded.success, false, 'still the failure shape callers read');
    assert.strictEqual(coded.error, EMAIL_CONFIG_HOLE, 'still carries the message');
    assert.strictEqual(coded.code, 400, 'the config-fault code survives the conversion');

    const plain = Marketing.providerFailure(new Error('SendGrid 503'));

    assert.ok(!('code' in plain), 'no code key at all: Firestore rejects undefined field values');
  });

  test('a carried coded-400 fails a one-off email campaign', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron(
      { '_email-oneoff': emailCampaign(now) },
      { sendCampaign: async () => ({ campaigns: { success: false, error: EMAIL_CONFIG_HOLE, code: 400 } }) },
    );
    const doc = store.get('_email-oneoff');

    assert.strictEqual(doc.status, 'failed', 'a carried config fault finalizes the campaign');
    assert.strictEqual(doc.error, EMAIL_CONFIG_HOLE, 'the provider message lands in error');
  });

  test('a carried coded-400 fails a recurring email campaign without advancing sendAt', async () => {
    const now = Math.round(Date.now() / 1000);
    const sendAt = now - 600;
    const { store } = await runCron(
      { '_email-recurring': emailCampaign(now, { recurrence: WEEKLY }) },
      { sendCampaign: async () => ({ campaigns: { success: false, error: EMAIL_CONFIG_HOLE, code: 400 } }) },
    );
    const doc = store.get('_email-recurring');

    assert.strictEqual(doc.status, 'failed', 'the recurring doc must not return to pending');
    assert.strictEqual(doc.sendAt, sendAt, 'sendAt is NOT advanced into the identical failure');
    assert.strictEqual(store.size, 1, 'no history doc for a campaign that never sent');
  });

  test('a code-less provider failure keeps the success:false bookkeeping', async () => {
    const now = Math.round(Date.now() / 1000);
    const sendAt = now - 600;
    const { store } = await runCron(
      { '_email-transient': emailCampaign(now, { recurrence: WEEKLY }) },
      { sendCampaign: async () => ({ campaigns: { success: false, error: 'SendGrid 503' } }) },
    );
    const doc = store.get('_email-transient');

    // Pinned as found: a transient provider failure still writes a 'failed'
    // history doc and re-pends the recurring template at its next occurrence.
    assert.strictEqual(doc.status, 'pending', 'the recurring template returns to pending');
    assert.strictEqual(doc.sendAt, getNextFutureOccurrence(sendAt, WEEKLY, now), 'sendAt advances');
    assert.strictEqual(store.size, 2, 'the history doc is still written');

    const history = [...store.values()].find(d => d.recurringId === '_email-transient');
    assert.strictEqual(history.status, 'failed', 'the history doc records the failed send');
  });

  test('a thrown coded-400 fails an email campaign too', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron(
      { '_email-thrown': emailCampaign(now) },
      { sendCampaign: async () => { throw errorWithCode(EMAIL_CONFIG_HOLE, 400); } },
    );
    const doc = store.get('_email-thrown');

    assert.strictEqual(doc.status, 'failed', 'the dispatch catch covers the email path, not just push');
    assert.strictEqual(doc.error, EMAIL_CONFIG_HOLE, 'the thrown message lands in error');
  });

  // ---------- Generator path: a THROW never reaches the attempts ladder ----------
  test('a coded-400 out of generate() fails the campaign in one pass', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron(
      { '_gen-fault': generatorCampaign(now, { recurrence: WEEKLY }) },
      { generate: async () => { throw errorWithCode('Error loading prompt[system]: missing', 400); } },
    );
    const doc = store.get('_gen-fault');

    assert.strictEqual(doc.status, 'failed', 'a permanent AI fault is finalized, not reclaimed forever');
    assert.match(doc.error, /Error loading prompt/, 'the pipeline message lands in error');
    assert.ok(!doc.generatorAttempts, 'the empty-generation ladder never counted a throw');
  });

  test('an uncoded generate() rejection still stays processing', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store, errors } = await runCron(
      { '_gen-transient': generatorCampaign(now) },
      { generate: async () => { throw new Error('OpenAI rate limit'); } },
    );
    const doc = store.get('_gen-transient');

    assert.strictEqual(doc.status, 'processing', 'a transient AI fault keeps the stale-lease retry path');
    assert.ok(!doc.error, 'no terminal error field is written');
    assert.match(errors[0], /rate limit/, 'the reported reason is the real throw');
  });
});

describe('A stored recurrence with no next occurrence fails its own campaign alone', () => {
  // Stored before the routes refused it, or written straight to Firestore
  const NO_DAY = { pattern: 'monthly-weekday', nth: 2, hour: 10 };
  const sent = async () => ({ campaigns: { success: true } });

  /** The campaign ended failed over its recurrence, its due time unmoved. */
  function assertFailed(doc, sendAt) {
    assert.strictEqual(doc.status, 'failed', 'it waits for no reclaim');
    assert.match(doc.error, /recurrence\.day/, 'the error names the field');
    assert.strictEqual(doc.sendAt, sendAt, 'and it has no next occurrence');
  }

  test('a due one is sent once, keeps its history and fails; the next campaign is sent', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron({
      '_no-day': emailCampaign(now, { recurrence: NO_DAY }),
      '_healthy': emailCampaign(now, { recurrence: WEEKLY }),
    }, { sendCampaign: sent });

    assertFailed(store.get('_no-day'), now - 600);
    assert.strictEqual([...store.values()].find((doc) => doc.recurringId === '_no-day')?.status, 'sent', 'the send that went out is recorded');
    assert.strictEqual(store.get('_healthy').status, 'pending', 'the other campaign waits for its next occurrence');
  });

  test('a stale one whose send started fails in the reclaim; the due campaign is sent', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron({
      '_no-day-stale': emailCampaign(now, {
        status: 'processing', processingStartedAt: 1, sendStartedAt: 1, recurrence: NO_DAY,
      }),
      '_healthy': emailCampaign(now),
    }, { sendCampaign: sent });

    assertFailed(store.get('_no-day-stale'), now - 600);
    assert.match([...store.values()].find((doc) => doc.recurringId === '_no-day-stale')?.error, /The send started at/, 'its unconfirmed send is recorded');
    assert.strictEqual(store.get('_healthy').status, 'sent', 'the run goes on to the due campaign');
  });

  test('one whose occurrence is skipped unsent fails too', async () => {
    const now = Math.round(Date.now() / 1000);
    const { store } = await runCron({
      '_no-day-empty': generatorCampaign(now, { recurrence: NO_DAY, generatorAttempts: GENERATOR_MAX_ATTEMPTS - 1 }),
    }, { generate: async () => null });

    assertFailed(store.get('_no-day-empty'), now - 600);
  });
});
