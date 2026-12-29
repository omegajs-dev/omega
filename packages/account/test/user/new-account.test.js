/**
 * Unit tests for newAccount: the base record of an account, the one home of what a
 * person's and a service's look like.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { newAccount, resolveAccount } = require('../../src/index.js');

const ADA = { uid: 'ada', email: 'ada@example.com', name: { first: 'Ada', last: 'Lovelace' }, created: '2026-03-05T12:00:00.700Z' };
const CREATED = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };
const GENERATORS = { uuid: () => 'a-uuid', randomId: () => 'an-id', apiKey: () => 'a-key' };

describe('newAccount', () => {
  test('a person holds what the sign-in named, and has neither agreed nor finished', () => {
    const record = newAccount({ ...ADA, kind: 'person' }, { generators: GENERATORS });

    assert.deepStrictEqual([record.owner, record.auth.uid, record.auth.email], ['ada', 'ada', 'ada@example.com']);
    assert.deepStrictEqual([record.personal.name.first, record.personal.name.last], ['Ada', 'Lovelace']);
    assert.deepStrictEqual(record.metadata.created, CREATED);
    assert.deepStrictEqual([record.api.clientId, record.api.privateKey], ['a-uuid', 'a-key']);
    assert.strictEqual(record.subscription.product.id, 'basic');
    assert.deepStrictEqual([record.consent.legal.status, record.consent.legal.grantedAt.timestamp], ['revoked', null]);
    assert.strictEqual(record.flags.signupProcessed, false);
  });

  test('a service has agreed as one, as its account was made, and is finished', () => {
    const { owner, consent, flags } = newAccount({ ...ADA, kind: 'service' }, { generators: GENERATORS });

    assert.strictEqual(owner, 'ada');
    assert.strictEqual(consent.legal.status, 'granted');
    const { timestamp, timestampUNIX, source } = consent.legal.grantedAt;
    assert.deepStrictEqual({ timestamp, timestampUNIX, source }, { ...CREATED, source: 'service' });
    assert.strictEqual(consent.marketing.status, 'revoked');
    assert.strictEqual(flags.signupProcessed, true);
  });

  test('either is a whole record: resolving it again changes nothing', () => {
    for (const kind of ['person', 'service']) {
      const record = newAccount({ ...ADA, kind }, { generators: GENERATORS });

      assert.deepStrictEqual(JSON.parse(JSON.stringify(resolveAccount(record))), JSON.parse(JSON.stringify(record)), kind);
    }
  });

  test('a kind that is neither of the two is refused by name', () => {
    for (const kind of [undefined, 'robot']) assert.throws(() => newAccount({ ...ADA, kind }), /kind/);
  });
});
