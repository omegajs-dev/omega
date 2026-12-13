/**
 * providers/analytics.test.js: the ONE row per analytics provider.
 *
 * Every reader (the adapters, the browser and server senders, the match blocks,
 * the consent maps, the Measurement Protocol transports) derives from these
 * rows, so a caller that could edit one at runtime would move them all at once.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { ANALYTICS_PROVIDERS, analyticsProvider } = require('../../src/index.js');

const ROW_FIELDS = ['browserSender', 'consentCategory', 'dedupesOnEventId', 'id', 'matchKeys', 'measurementProtocol', 'serverSender'];

describe('analytics-providers', () => {
  test('the rows are frozen, each answers by its id, and an unknown id answers null', () => {
    const rows = Object.values(ANALYTICS_PROVIDERS);

    assert.deepStrictEqual(rows.map((row) => row.id).sort(), ['google', 'meta', 'tiktok'], 'one row per provider, under the one name google');
    assert.ok(Object.isFrozen(ANALYTICS_PROVIDERS), 'the table is frozen');

    for (const row of rows) {
      assert.deepStrictEqual(Object.keys(row).sort(), ROW_FIELDS, `${row.id} carries the one row shape`);
      assert.ok(Object.isFrozen(row), `${row.id} is frozen`);
      assert.ok(Object.isFrozen(row.matchKeys), `${row.id}'s match keys are frozen with it`);
      assert.strictEqual(analyticsProvider(row.id), row, `${row.id} answers its own row`);
    }

    assert.strictEqual(analyticsProvider('nope'), null);
    // A descriptor names its provider, so an inherited property is never a row
    assert.strictEqual(analyticsProvider('constructor'), null);
    assert.strictEqual(analyticsProvider(undefined), null);
  });
});
