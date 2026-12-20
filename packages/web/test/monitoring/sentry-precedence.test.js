/**
 * The page bakes `monitoring.providers.sentry` faithfully, the one home
 * @omega.js/client reads the reporting switch from. The page composes nothing:
 * it bakes the browser subset of the resolved config, and what the client makes
 * of it is pinned in packages/client/test/runtime/config.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildWith, readBuildJson, miniData } = require('../lib/build.js');

const MONITORING_DSN = 'https://key@o1.ingest.sentry.io/9';

const monitoring = { providers: { sentry: { dsn: MONITORING_DSN, org: 'mon-org' } } };

/** The client config a built page hands the client runtime. */
async function configurationOf(siteData, name) {
  const pages = await buildWith(siteData, {}, name);
  const buildJson = readBuildJson(pages);
  assert.ok(buildJson, 'the build wrote the OMEGA_BUILD_JSON snapshot');

  return buildJson.config;
}

describe('monitoring-sentry-precedence', () => {
  test('the monitoring block reaches the browser whole', async () => {
    const config = await configurationOf({ ...miniData, monitoring }, 'sentry-precedence-monitoring');

    assert.strictEqual(config.monitoring.providers.sentry.dsn, MONITORING_DSN, 'the DSN rides');
    assert.strictEqual(config.monitoring.providers.sentry.org, 'mon-org', 'the whole provider block rides');
  });

  test('no sentry config anywhere bakes no sentry config anywhere', async () => {
    const config = await configurationOf({ ...miniData }, 'sentry-precedence-none');

    assert.strictEqual(config.monitoring?.providers?.sentry?.dsn, undefined, 'nothing configured, nothing baked');
    assert.strictEqual(config.client?.sentry, undefined, 'and no provider block invented');
  });
});
