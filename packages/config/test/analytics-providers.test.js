/**
 * analytics-providers.test.js: the ONE row per analytics provider.
 *
 * Every reader (the adapters, the browser and server senders, the match blocks,
 * the consent maps, the Measurement Protocol transports) derives from these
 * rows, so a caller that could edit one at runtime would move them all at once.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const { ANALYTICS_PROVIDERS, analyticsProvider } = require('../src/index.js');

const ROW_FIELDS = ['browserSender', 'consentCategory', 'dedupesOnEventId', 'id', 'matchKeys', 'measurementProtocol', 'serverSender'];

describe('analytics-providers', () => {
  test('the rows are frozen, each answers by its id, and an unknown id answers null', () => {
    const rows = Object.values(ANALYTICS_PROVIDERS);

    expect(rows.map((row) => row.id).sort(), 'one row per provider, under the one name google').toStrictEqual(['google', 'meta', 'tiktok']);
    expect(Object.isFrozen(ANALYTICS_PROVIDERS), 'the table is frozen').toBeTruthy();

    for (const row of rows) {
      expect(Object.keys(row).sort(), `${row.id} carries the one row shape`).toStrictEqual(ROW_FIELDS);
      expect(Object.isFrozen(row), `${row.id} is frozen`).toBeTruthy();
      expect(Object.isFrozen(row.matchKeys), `${row.id}'s match keys are frozen with it`).toBeTruthy();
      expect(analyticsProvider(row.id), `${row.id} answers its own row`).toBe(row);
    }

    expect(analyticsProvider('nope')).toBe(null);
    // A descriptor names its provider, so an inherited property is never a row
    expect(analyticsProvider('constructor')).toBe(null);
    expect(analyticsProvider(undefined)).toBe(null);
  });
});
