const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// The flat SENTRY PROVIDER block the build maps from monitoring.providers.sentry
const PROVIDER = { dsn: 'https://key@o1.ingest.sentry.io/1' };

// What the real SDK was started with, on a page booted on <config>.
async function startedWith(config) {
  const { call } = await clientPage({ config: { ...PAGE_CONFIG, ...config } });
  return call(async ({ omega }, provider) => {
    await omega.sentry.init(provider);
    const { release, environment } = omega.sentry.Sentry.getClient().getOptions();
    return { release, environment };
  }, PROVIDER);
}

describe('sentry', () => {
  // The release tag every browser surface reports under, `brand.id@version`.
  test('Sentry release tagging > should tag the release brand.id@version when the host blob carries a version', async () => {
    // @omega.js/extension's build bakes the app's package version into the blob.
    assert.strictEqual((await startedWith({ version: '1.2.3', buildTime: 1755648000000 })).release, 'test@1.2.3');
  });

  test('Sentry release tagging > should fall back to the build stamp on a host whose blob carries no version', async () => {
    // @omega.js/web and the @omega.js/desktop renderer ship no version yet.
    assert.strictEqual((await startedWith({ buildTime: 1755648000000 })).release, 'test@1755648000000');
  });

  // the environment an event is tagged with comes from the ONE environment
  // surface, the same module every OMEGA target answers from, never off
  // `config.environment` by hand.
  test('Sentry environment tagging > should tag the environment the one surface answers', async () => {
    assert.strictEqual((await startedWith({ environment: 'development' })).environment, 'development');
  });

  test('Sentry environment tagging > should refuse to initialize by name when the artifact baked no environment', async () => {
    // A build that baked no environment is a broken artifact, so the reporter
    // says which fact is missing instead of tagging every event `undefined`.
    const { environment, ...withoutEnvironment } = PAGE_CONFIG;
    const { call } = await clientPage();
    await assert.rejects(call(async ({ omega }, config, provider) => {
      omega.config = omega._processConfiguration(config);
      await omega.sentry.init(provider);
    }, withoutEnvironment, PROVIDER), { message: /OMEGA_ENVIRONMENT/ });
  });
});
