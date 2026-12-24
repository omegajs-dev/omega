/**
 * The deployed omega_cronFrequent, triggered on the emulator, processes every due
 * campaign: a one-off is finalized, a recurring one writes a history doc and
 * advances to its next FUTURE occurrence (no catch-up burst), a stale lease is
 * reclaimed while a fresh one is left alone, and an unknown type or generator
 * is failed. The newsletter generator's paths run on an instance of their own
 * in email/campaigns/recurring.test.js, since this run's brand may turn it off.
 */
const {
  getNextOccurrence,
  getNextFutureOccurrence,
} = require('../../../dist/omega/libraries/email/constants.js');
const { PROCESSING_LEASE_SECONDS } = require('../../../dist/omega/events/cron/helpers/marketing-campaigns.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, steps, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { stamp } = require('../../lib/_webhook-harness.js');

const WEEK = 7 * 86400;

function emailSettings(name) {
  return {
    name,
    subject: `${name} subject`,
    preheader: `${name} preheader`,
    template: 'card',
    data: {
      content: {
        title: name,
        message: `${name} body`,
        button: { text: 'Click', url: 'https://example.com' },
      },
    },
    test: true,
    // An empty list sends through no role, so a brand's own SendGrid key is never used
    providers: [],
  };
}

/** A campaign that went through its send: no role sent it, and that is stored as its end. */
function assertSentByNoRole({ status, results }) {
  assert.deepStrictEqual(results, {}, 'No role was asked to send');
  assert.strictEqual(status, 'failed', 'A send that no role took is stored as failed');
}

describe('Campaign cron pipeline (frequent cron processes all campaign types)', () => {
  const state = {};
  const step = steps();

  test('get-next-future-occurrence-pure', step(async () => {
    const now = Math.round(Date.now() / 1000);
    const weekly = { pattern: 'weekly', hour: 10, minute: 0, day: 1 };

    // Near-past sendAt: single-step advance already lands in the future
    const recent = now - 600;
    assert.strictEqual(getNextFutureOccurrence(recent, weekly, now), getNextOccurrence(recent, weekly), 'Single-step advance is preserved when it lands in the future');

    // Stalled 3 weeks: all missed occurrences are skipped
    const stale = now - (3 * WEEK) - 600;
    const next = getNextFutureOccurrence(stale, weekly, now);
    assert.ok(next > now, `Advance from a 3-week-stale anchor must be in the future (got ${next}, now ${now})`);

    let manual = stale;
    for (let i = 0; i < 4; i++) {
      manual = getNextOccurrence(manual, weekly);
    }
    assert.strictEqual(next, manual, 'Skips exactly the missed occurrences (4 weekly steps)');

    // Daily pattern stalled 5 days: lands within the next 24h
    const daily = { pattern: 'daily', hour: 0, minute: 0 };
    const staleDaily = now - (5 * 86400) - 60;
    const nextDaily = getNextFutureOccurrence(staleDaily, daily, now);
    assert.ok(nextDaily > now, 'Daily advance is in the future');
    assert.ok(nextDaily <= now + 86400, 'Daily advance lands within one period of now');
  }));

  test('seeds-the-test-campaigns-on-the-emulator', step(async () => {
    const { firestore } = await emulator();
    const now = Math.round(Date.now() / 1000);
    const pastSendAt = now - 600;
    const staleSendAt = now - (3 * WEEK) - 600;

    state.now = now;
    state.pastSendAt = pastSendAt;
    state.staleSendAt = staleSendAt;

    const meta = { created: stamp(now), updated: stamp(now) };

    // One-off email campaign (sendAt 10 min ago)
    await firestore.set('marketing-campaigns/_test-oneoff', {
      status: 'pending',
      type: 'email',
      sendAt: pastSendAt,
      settings: emailSettings('[TEST] One-off blast'),
      metadata: meta,
    });

    // Recurring email campaign (sendAt 10 min ago, weekly recurrence)
    await firestore.set('marketing-campaigns/_test-recurring', {
      status: 'pending',
      type: 'email',
      sendAt: pastSendAt,
      recurrence: { pattern: 'weekly', hour: 10, minute: 0, day: 1 },
      settings: emailSettings('[TEST] Weekly digest'),
      metadata: meta,
    });

    // Recurring email campaign stalled for 3 weeks: must advance to a
    // FUTURE occurrence in one step (no catch-up burst)
    await firestore.set('marketing-campaigns/_test-recurring-stale', {
      status: 'pending',
      type: 'email',
      sendAt: staleSendAt,
      recurrence: { pattern: 'weekly', hour: 10, minute: 0, day: 1 },
      settings: emailSettings('[TEST] Stale weekly digest'),
      metadata: meta,
    });

    // Unknown generator: a config typo must be marked failed, not
    // retried every 10 minutes forever
    await firestore.set('marketing-campaigns/_test-unknown-generator', {
      status: 'pending',
      type: 'email',
      generator: 'doesnotexist',
      sendAt: pastSendAt,
      settings: emailSettings('[TEST] Unknown generator'),
      metadata: meta,
    });

    // Unknown campaign type: same treatment
    await firestore.set('marketing-campaigns/_test-unknown-type', {
      status: 'pending',
      type: 'carrier-pigeon',
      sendAt: pastSendAt,
      settings: emailSettings('[TEST] Unknown type'),
      metadata: meta,
    });

    // Stale processing lease (crashed run): must be reclaimed and
    // processed in the same cron run
    await firestore.set('marketing-campaigns/_test-stale-processing', {
      status: 'processing',
      processingStartedAt: now - PROCESSING_LEASE_SECONDS - 600,
      type: 'email',
      sendAt: pastSendAt,
      settings: emailSettings('[TEST] Stale processing reclaim'),
      metadata: meta,
    });

    // Fresh processing lease (another run is mid-flight): must be left
    // completely alone
    await firestore.set('marketing-campaigns/_test-fresh-processing', {
      status: 'processing',
      processingStartedAt: now - 60,
      type: 'email',
      sendAt: pastSendAt,
      settings: emailSettings('[TEST] Fresh processing lease'),
      metadata: meta,
    });
  }));

  test('trigger-frequent-cron', step(async (t) => {
    const { firestore, pubsub } = await emulator();
    await pubsub.trigger('omega_cronFrequent');

    // Wait for the fast (non-generator) campaigns to reach a terminal
    // state. The cron processes campaigns in parallel via
    // Promise.allSettled, but individual Firestore writes land at
    // different times.
    await t.waitFor(async () => {
        const oneoff = await firestore.get('marketing-campaigns/_test-oneoff');
        const recurring = await firestore.get('marketing-campaigns/_test-recurring');
        const recurringStale = await firestore.get('marketing-campaigns/_test-recurring-stale');
        const staleProcessing = await firestore.get('marketing-campaigns/_test-stale-processing');
        const unknownGenerator = await firestore.get('marketing-campaigns/_test-unknown-generator');
        const unknownType = await firestore.get('marketing-campaigns/_test-unknown-type');

        // 'sent'/'failed', NOT merely !== 'pending': the claim flips the
        // doc to 'processing' first, and proceeding on that mid-flight
        // state races the send (oneoff-campaign-processed then reads
        // 'processing' and fails).
        assert.ok(['sent', 'failed'].includes(oneoff?.status)
          && recurring?.sendAt !== state.pastSendAt
          && recurringStale?.sendAt !== state.staleSendAt
          && ['sent', 'failed'].includes(staleProcessing?.status)
          && unknownGenerator?.status === 'failed'
          && unknownType?.status === 'failed');
      }, { timeout: 90000, interval: 1000 });
  }));

  test('oneoff-campaign-processed', step(async () => {
    const { firestore } = await emulator();
    const doc = await firestore.get('marketing-campaigns/_test-oneoff');

    assert.ok(doc, 'One-off campaign doc should exist');
    assertSentByNoRole(doc);
    assert.ok(doc.metadata?.updated, 'Should have updated metadata');
  }));

  test('recurring-campaign-advanced', step(async () => {
    const { firestore } = await emulator();
    const doc = await firestore.get('marketing-campaigns/_test-recurring');

    assert.ok(doc, 'Recurring campaign doc should exist');
    assert.strictEqual(doc.status, 'pending', 'Recurring campaign status returns to pending');

    const expectedNext = getNextFutureOccurrence(state.pastSendAt, {
      pattern: 'weekly',
      hour: 10,
      minute: 0,
      day: 1,
    }, state.now);
    assert.strictEqual(doc.sendAt, expectedNext, 'sendAt should advance to next occurrence');
  }));

  test('recurring-campaign-has-history', step(async () => {
    const { firestore } = await emulator();
    const snapshot = await firestore.collection('marketing-campaigns')
      .where('recurringId', '==', '_test-recurring')
      .limit(1)
      .get();

    assert.ok(!snapshot.empty, 'Should have a history doc from the recurring campaign');

    const history = snapshot.docs[0].data();
    assertSentByNoRole(history);
    assert.strictEqual(history.recurringId, '_test-recurring', 'Should reference the recurring campaign');
  }));

  test('stalled-recurring-skips-to-future-occurrence', step(async () => {
    const { firestore } = await emulator();
    const doc = await firestore.get('marketing-campaigns/_test-recurring-stale');

    assert.ok(doc, 'Stale recurring campaign doc should exist');
    assert.strictEqual(doc.status, 'pending', 'Status returns to pending');
    assert.ok(doc.sendAt > state.now, `sendAt must land in the FUTURE (no catch-up burst), got ${doc.sendAt}, now ${state.now}`);

    const expectedNext = getNextFutureOccurrence(state.staleSendAt, {
      pattern: 'weekly',
      hour: 10,
      minute: 0,
      day: 1,
    }, state.now);
    assert.strictEqual(doc.sendAt, expectedNext, 'Skips all missed occurrences in one advance');
  }));

  test('stale-processing-lease-reclaimed-and-processed', step(async () => {
    const { firestore } = await emulator();
    const doc = await firestore.get('marketing-campaigns/_test-stale-processing');

    assert.ok(doc, 'Stale-processing campaign doc should exist');
    // A reclaim alone stores no results, so these say the campaign was processed after it
    assertSentByNoRole(doc);
  }));

  test('fresh-processing-lease-untouched', step(async () => {
    const { firestore } = await emulator();
    const doc = await firestore.get('marketing-campaigns/_test-fresh-processing');

    assert.ok(doc, 'Fresh-processing campaign doc should exist');
    assert.strictEqual(doc.status, 'processing', 'A fresh lease is honored: no reclaim, no double-send');
    assert.strictEqual(doc.processingStartedAt, state.now - 60, 'processingStartedAt is untouched');
  }));

  test('unknown-generator-and-type-marked-failed', step(async () => {
    const { firestore } = await emulator();
    const unknownGenerator = await firestore.get('marketing-campaigns/_test-unknown-generator');
    const unknownType = await firestore.get('marketing-campaigns/_test-unknown-type');

    assert.strictEqual(unknownGenerator?.status, 'failed', 'Unknown generator is marked failed (not retried forever)');
    assert.ok(/doesnotexist/.test(unknownGenerator?.error || ''), 'Error names the unknown generator');
    assert.strictEqual(unknownType?.status, 'failed', 'Unknown type is marked failed (not retried forever)');
    assert.ok(/carrier-pigeon/.test(unknownType?.error || ''), 'Error names the unknown type');
  }));

  test('cleanup', step(async () => {
    const { firestore } = await emulator();
    const docs = [
      '_test-oneoff',
      '_test-recurring',
      '_test-recurring-stale',
      '_test-unknown-generator',
      '_test-unknown-type',
      '_test-stale-processing',
      '_test-fresh-processing',
    ];

    for (const id of docs) {
      await firestore.delete(`marketing-campaigns/${id}`);
    }

    // Clean up the recurring campaigns' history docs
    for (const [field, value] of [
      ['recurringId', '_test-recurring'],
      ['recurringId', '_test-recurring-stale'],
      ['recurringId', '_test-stale-processing'],
    ]) {
      const snapshot = await firestore.collection('marketing-campaigns')
        .where(field, '==', value)
        .get();
      for (const doc of snapshot.docs) {
        await doc.ref.delete();
      }
    }
  }));
});

describe('A captured push campaign through the cron', () => {
  test('a-one-off-captured-push-campaign-is-sent', { skip: process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE sends for real'
    : false }, async (t) => {
    const { firestore, pubsub } = await emulator();
    const now = Math.round(Date.now() / 1000);
    const owner = 'campaign-cron-push-owner';
    const token = 'campaign-cron-push-token';
    const campaign = 'marketing-campaigns/_test-push-captured';

    await firestore.set(`notifications/${token}`, { token, owner, tags: [] });
    await firestore.set(campaign, {
      status: 'pending',
      type: 'push',
      sendAt: now - 600,
      settings: { name: '[TEST] Captured push', subject: 'The emulator captures it', filters: { owner } },
      metadata: { created: stamp(now), updated: stamp(now) },
    });

    await pubsub.trigger('omega_cronFrequent');

    // 'processing' is the claim, so only a final status ends the wait
    const doc = await t.waitFor(async () => {
      const current = await firestore.get(campaign);
      assert.ok(['sent', 'failed'].includes(current.status), `still ${current.status}`);
      return current;
    }, { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(doc.results.push.captured, 1, 'The owner\'s one token is captured');
    assert.strictEqual(doc.status, 'sent', 'A captured push campaign is a success');
  });
});
