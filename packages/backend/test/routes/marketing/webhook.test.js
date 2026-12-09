/**
 * Test: POST /marketing/webhook, the cross-provider unsubscribe receiver.
 *
 * Dispatcher: auth via ?key=, provider validation, the brand filter, idempotent
 * re-delivery. SendGrid: each event type; bounce/dropped revoke only on a hard
 * bounce ('Invalid Address'); the email lookup writes source='sendgrid'; an
 * unmapped email skips silently; batched events stand alone; unsupported types
 * are ignored. Every revoke targets the dedicated `journey-webhook-revoke`
 * account: revoked consent persists for the run and would trip the consent gate
 * on the shared `basic` account.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

// Helper: generate a unique sg_event_id per test
function sgEventId(name) {
  return `_test-sg-${name}-${Date.now()}`;
}

// Helper: build a SendGrid event payload
function sgEvent({ id, type, email, timestamp, asmGroupId, bounceClassification }) {
  return {
    sg_event_id: id,
    event: type,
    email,
    timestamp: timestamp || Math.floor(Date.now() / 1000),
    ...(asmGroupId !== undefined ? { asm_group_id: asmGroupId } : {}),
    ...(bounceClassification !== undefined ? { bounce_classification: bounceClassification } : {}),
  };
}

describe('Marketing webhook endpoint (SendGrid)', () => {
  // ─── Dispatcher auth + validation ───
  test('rejects-missing-provider', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/webhook', []);
    assertError(response, 400, 'Should reject missing provider');
  });

  test('rejects-missing-key', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/webhook?provider=sendgrid', []);
    assertError(response, 401, 'Should reject missing key');
  });

  test('rejects-invalid-key', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/webhook?provider=sendgrid&key=wrong-key', []);
    assertError(response, 401, 'Should reject invalid key');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    const response = await http.post(
      `omega/marketing/webhook?provider=unknown&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      []
    );
    assertError(response, 400, 'Should reject unknown provider');
  });

  test('ignores-mismatched-brand', async () => {
    const { http } = await emulator();
    // Brand filter should silently ignore (200 with ignored: true), not error
    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}&brand=some-other-brand-that-does-not-exist`,
      []
    );
    assertSuccess(response, 'Should silently ignore mismatched brand (200 OK)');
    assert.strictEqual(response.data.ignored, true, 'Response should indicate ignored');
  });

  // ─── SendGrid provider: supported events ───
  test('sendgrid-group-unsubscribe-writes-consent', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('group-unsub');
    const eventTimestamp = Math.floor(Date.now() / 1000);

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'group_unsubscribe', email, timestamp: eventTimestamp, asmGroupId: 25928 })]
    );

    assertSuccess(response, `Webhook should accept group_unsubscribe: ${JSON.stringify(response, null, 2)}`);
    assert.strictEqual(response.data.processed, 1, 'Should report 1 event processed');

    // User doc should now show revoked marketing with source=sendgrid
    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'marketing.status should be revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'sendgrid', 'revokedAt.source should be sendgrid');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.timestampUNIX, eventTimestamp, 'revokedAt.timestampUNIX should match event timestamp');
  });

  test('sendgrid-unsubscribe-event-handled', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('unsub');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'unsubscribe', email })]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'Should process the unsubscribe event');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'marketing.status should be revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'sendgrid', 'source should be sendgrid');
  });

  test('sendgrid-spamreport-event-handled', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('spamreport');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'spamreport', email })]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'Spamreport should be treated as a revoke');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
  });

  test('sendgrid-hard-bounce-event-handled', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('hard-bounce');

    // Only hard bounces (bounce_classification='Invalid Address') revoke consent.
    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'bounce', email, bounceClassification: 'Invalid Address' })]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'Hard bounce should be treated as a revoke');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
  });

  test('sendgrid-dropped-hard-bounce-handled', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('dropped');

    // 'dropped' follows the same classification filter as 'bounce'.
    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'dropped', email, bounceClassification: 'Invalid Address' })]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'Dropped with Invalid Address should be treated as a revoke');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
  });

  // ─── SendGrid provider: events we ignore ───
  test('sendgrid-technical-bounce-ignored', async () => {
    const { http, accounts } = await emulator();
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('technical-bounce');

    // Technical bounces (DMARC, TLS, DNS) are sender-side issues: the recipient's
    // mailbox is still valid, so consent must NOT be revoked.
    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'bounce', email, bounceClassification: 'Technical Failure' })]
    );

    assertSuccess(response, 'Should accept the request (not error) but ignore the event');
    assert.strictEqual(response.data.processed, 0, 'Technical bounce should not be processed');
    assert.strictEqual(response.data.skipped, 1, '1 event should be skipped');
  });

  test('sendgrid-bounce-without-classification-ignored', async () => {
    const { http, accounts } = await emulator();
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('unclassified-bounce');

    // No bounce_classification: can't confirm a hard bounce, so skip.
    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'bounce', email })]
    );

    assertSuccess(response, 'Should accept the request (not error) but ignore the event');
    assert.strictEqual(response.data.processed, 0, 'Unclassified bounce should not be processed');
    assert.strictEqual(response.data.skipped, 1, '1 event should be skipped');
  });

  test('sendgrid-delivered-event-ignored', async () => {
    const { http, accounts, firestore } = await emulator();
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('delivered');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'delivered', email })]
    );

    assertSuccess(response, 'Should accept the request (not error) but ignore the event');
    assert.strictEqual(response.data.processed, 0, 'No events should be processed');
    assert.strictEqual(response.data.skipped, 1, '1 event should be skipped');
  });

  test('sendgrid-open-event-ignored', async () => {
    const { http, accounts } = await emulator();
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('open');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'open', email })]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 0, 'Open events should be ignored');
  });

  // ─── Email not mapped to a user ───
  test('sendgrid-unknown-email-silent-skip', async () => {
    const { http } = await emulator();
    // Email that doesn't match any user in this brand's Firestore: shared SendGrid scenario
    const eventId = sgEventId('unknown-email');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'group_unsubscribe', email: '_test.never-existed@example.com' })]
    );

    // Dispatcher still runs the handler (which returns handled:false). From the
    // dispatcher's POV this counts as 'processed=1' since the handler didn't throw.
    // The handler's internal "user-not-found" branch is silent by design.
    assertSuccess(response, 'Should accept unknown-email gracefully');
    assert.strictEqual(response.data.failed, 0, 'No failures for unknown email');
  });

  // ─── Batched events ───
  test('sendgrid-batched-events-processed-independently', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const e1 = sgEventId('batch-1');
    const e2 = sgEventId('batch-2');
    const e3 = sgEventId('batch-3');

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [
        sgEvent({ id: e1, type: 'group_unsubscribe', email }),
        sgEvent({ id: e2, type: 'open', email }), // ignored: unsupported type
        sgEvent({ id: e3, type: 'spamreport', email }),
      ]
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 2, '2 supported events should be processed');
    assert.strictEqual(response.data.skipped, 1, '1 unsupported event should be skipped');

    // User doc should be revoked
    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
  });

  // ─── Idempotent re-delivery (no dedup ledger) ───
  test('sendgrid-duplicate-event-reprocessed-idempotently', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = sgEventId('duplicate');

    // First delivery
    const response1 = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'group_unsubscribe', email })]
    );
    assertSuccess(response1);
    assert.strictEqual(response1.data.processed, 1, 'First delivery should process');

    // Second delivery: same eventId. With no dedup ledger the handler runs
    // again, but the revoke is idempotent so the end state is unchanged.
    const response2 = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [sgEvent({ id: eventId, type: 'group_unsubscribe', email })]
    );
    assertSuccess(response2);
    assert.strictEqual(response2.data.processed, 1, 'Re-delivery reprocesses (idempotent), not skipped');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'User remains revoked after re-delivery');
  });

  // ─── Missing event ID: still processed (no dedup requirement) ───
  test('sendgrid-event-without-eventId-processed', async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;

    const response = await http.post(
      `omega/marketing/webhook?provider=sendgrid&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      [{ event: 'group_unsubscribe', email, timestamp: Math.floor(Date.now() / 1000) }] // NO sg_event_id
    );

    assertSuccess(response, 'Should accept the request');
    assert.strictEqual(response.data.processed, 1, 'Event without eventId is still processed (no dedup needed)');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'User should be revoked');
  });

  // ──────────────────────────────────────────────────────────────────────
  // Beehiiv provider tests
  // ──────────────────────────────────────────────────────────────────────
  test('beehiiv-subscription-unsubscribed-writes-consent', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = `_test-bh-unsub-${Date.now()}`;
    const eventISO = new Date().toISOString();
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;

    if (!publicationId) {
      return t.skip('No Beehiiv publication ID configured for this brand');
    }

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.unsubscribed',
        email,
        publication_id: publicationId,
        created_at: eventISO,
      }
    );

    assertSuccess(response, `Beehiiv unsub should succeed: ${JSON.stringify(response, null, 2)}`);
    assert.strictEqual(response.data.processed, 1, 'Should process 1 event');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'marketing.status should be revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'beehiiv', 'revokedAt.source should be beehiiv');
    assert.ok(userDoc?.consent?.marketing?.revokedAt?.timestamp, 'revokedAt.timestamp should be set');
  });

  test('beehiiv-subscription-deleted-handled', async () => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = `_test-bh-deleted-${Date.now()}`;
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.deleted',
        email,
        publication_id: publicationId,
        created_at: new Date().toISOString(),
      }
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'subscription.deleted should be processed as a revoke');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'beehiiv');
  });

  test('beehiiv-subscription-paused-handled', async () => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = `_test-bh-paused-${Date.now()}`;
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.paused',
        email,
        publication_id: publicationId,
        created_at: new Date().toISOString(),
      }
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 1, 'subscription.paused should be processed as a revoke');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked');
  });

  test('beehiiv-publication-mismatch-silent-skip', async () => {
    const { http, accounts, firestore } = await emulator();
    // Send an event with a publication_id that does NOT match this brand's pub.
    // Simulates the shared-devbeans scenario where the parent forwarder fans
    // an event to brands that don't share the publication: they silent-skip.
    const email = accounts['journey-webhook-revoke'].email;
    const eventId = `_test-bh-pubmismatch-${Date.now()}`;

    // Snapshot revokedAt BEFORE the request so we can prove the pub-mismatch
    // handler didn't write anything new. (The basic account may already have
    // a beehiiv-sourced revoke from a prior test that legitimately fired.)
    const beforeDoc = await firestore.get(`users/${accounts['journey-webhook-revoke'].uid}`);
    const beforeRevokedAt = beforeDoc?.consent?.marketing?.revokedAt || null;

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.unsubscribed',
        email,
        publication_id: 'pub_does-not-belong-to-this-brand-xxxxxxxxxxxxxx',
        created_at: new Date().toISOString(),
      }
    );

    // The dispatcher counts this as 'processed' from its POV (the handler
    // ran without error), but the handler returned
    // { handled: false, reason: 'publication-mismatch' }.
    // What matters: the user doc should NOT have been mutated.
    assertSuccess(response, 'Pub-mismatch event should be accepted gracefully');

    // Reload the user doc and verify revokedAt is byte-equivalent to before:
    // pub-mismatch must not write a new revoke entry.
    const afterDoc = await firestore.get(`users/${accounts['journey-webhook-revoke'].uid}`);
    const afterRevokedAt = afterDoc?.consent?.marketing?.revokedAt || null;

    assert.deepStrictEqual(afterRevokedAt, beforeRevokedAt, 'consent.marketing.revokedAt must be UNCHANGED after a pub-mismatch event (handler should silent-skip)');
  });

  test('beehiiv-unknown-email-silent-skip', async () => {
    const { http, config } = await emulator();
    // Email that doesn't map to any user: shared publication scenario where
    // multiple brands receive the same event but only one has the user.
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;
    const eventId = `_test-bh-unknown-${Date.now()}`;

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.unsubscribed',
        email: '_test.no-such-user@example.com',
        publication_id: publicationId,
        created_at: new Date().toISOString(),
      }
    );

    assertSuccess(response, 'Unknown email should not error');
    assert.strictEqual(response.data.failed, 0, 'No failures for unknown email');
  });

  test('beehiiv-unsupported-event-ignored', async () => {
    const { http, accounts, config } = await emulator();
    // 'subscription.created' (new signup) is NOT a revoke: should be ignored.
    const email = accounts['journey-webhook-revoke'].email;
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;
    const eventId = `_test-bh-created-${Date.now()}`;

    const response = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      {
        id: eventId,
        event: 'subscription.created',
        email,
        publication_id: publicationId,
        created_at: new Date().toISOString(),
      }
    );

    assertSuccess(response);
    assert.strictEqual(response.data.processed, 0, 'Unsupported events should not be processed');
    assert.strictEqual(response.data.skipped, 1, 'Unsupported events should be skipped');
  });

  test('beehiiv-duplicate-event-reprocessed-idempotently', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-webhook-revoke'].uid;
    const email = accounts['journey-webhook-revoke'].email;
    const publicationId = config.marketing?.newsletter?.providers?.beehiiv?.publicationId;
    const eventId = `_test-bh-dup-${Date.now()}`;

    if (!publicationId) {
      return t.skip('No Beehiiv publication ID configured for this brand');
    }

    const payload = {
      id: eventId,
      event: 'subscription.unsubscribed',
      email,
      publication_id: publicationId,
      created_at: new Date().toISOString(),
    };

    // First delivery
    const r1 = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      payload
    );
    assertSuccess(r1);
    assert.strictEqual(r1.data.processed, 1, 'First delivery should process');

    // Second delivery: same id. No dedup ledger, so it reprocesses; the
    // revoke is idempotent so the end state is unchanged.
    const r2 = await http.post(
      `omega/marketing/webhook?provider=beehiiv&key=${process.env.OMEGA_WEBHOOK_KEY}`,
      payload
    );
    assertSuccess(r2);
    assert.strictEqual(r2.data.processed, 1, 'Re-delivery reprocesses (idempotent), not skipped');

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'User remains revoked after re-delivery');
  });
});
