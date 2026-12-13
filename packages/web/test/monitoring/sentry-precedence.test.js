/**
 * The page bakes BOTH sentry homes faithfully (`monitoring.providers.sentry` and
 * a leftover `client.sentry`), and @omega.js/client resolves which one wins.
 *
 * The page composes nothing: it bakes the browser subset of the resolved config.
 * This suite owns that BOTH homes reach the browser; which of them wins is
 * pinned in packages/client/test/runtime/config.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { buildWith, readBuildJson, miniData } = require('../lib/build.js');

const MONITORING_DSN = 'https://key@o1.ingest.sentry.io/9';
const LEGACY_DSN = 'https://legacy@o1.ingest.sentry.io/8';

const monitoring = { providers: { sentry: { dsn: MONITORING_DSN, org: 'mon-org' } } };
const legacyClient = { sentry: { enabled: true, config: { dsn: LEGACY_DSN } } };

/** The client config a built page hands the client runtime. */
async function configurationOf(siteData, name) {
  const pages = await buildWith(siteData, {}, name);
  const buildJson = readBuildJson(pages);
  assert.ok(buildJson, 'the build wrote the OMEGA_BUILD_JSON snapshot');

  return buildJson.config;
}

describe('monitoring-sentry-precedence', () => {
  test('the canonical monitoring block reaches the browser whole, beside a stale client.sentry', async () => {
    const config = await configurationOf(
      { ...miniData, monitoring, client: legacyClient },
      'sentry-precedence-both',
    );

    assert.strictEqual(config.monitoring.providers.sentry.dsn, MONITORING_DSN, 'the canonical home rides');
    assert.strictEqual(config.monitoring.providers.sentry.org, 'mon-org', 'the whole provider block rides');
    // Both homes are baked as they are authored: the client picks the canonical
    // one (its own suite pins that), so nothing here decides it by render order.
    assert.strictEqual(config.client.sentry.config.dsn, LEGACY_DSN, 'the legacy blob rides as authored');
  });

  test('a brand still parked at client.sentry bakes that blob', async () => {
    const config = await configurationOf(
      { ...miniData, client: legacyClient },
      'sentry-precedence-legacy',
    );

    assert.strictEqual(config.client.sentry.config.dsn, LEGACY_DSN, 'no monitoring DSN, so the legacy blob is the only one');
    assert.strictEqual(config.monitoring?.providers?.sentry?.dsn, undefined, 'and nothing invents a canonical one');
  });

  test('no sentry config anywhere bakes no sentry config anywhere', async () => {
    const config = await configurationOf({ ...miniData }, 'sentry-precedence-none');

    assert.strictEqual(config.monitoring?.providers?.sentry?.dsn, undefined, 'nothing configured, nothing baked');
    assert.strictEqual(config.client?.sentry, undefined, 'and no provider block invented');
  });
});
