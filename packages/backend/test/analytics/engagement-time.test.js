/**
 * Test: the engagement time a GA4 event carries is measured from the millisecond
 * the request arrived, not from the whole second its stamps name.
 *
 * The real Analytics service on a real production instance; GA4 is a cloud, so the
 * send's `fetch` is the one stand-in.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');

describe('analytics(): an event\'s engagement time', () => {
  test('a request that arrived late in a second counts only the time since it arrived', (t) => {
    const omega = ownOmega({
      config: { analytics: { providers: { google: { id: 'G-TEST' } } } },
      env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, GOOGLE_ANALYTICS_SECRET: 'test-secret' },
    });
    t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.700Z') });
    const { ctx } = ownContext(omega);
    const params = {};

    t.mock.timers.tick(250);
    ctx.analytics.event('admin/initialized', params);

    assert.strictEqual(params.engagement_time_msec, 250);
  });
});
