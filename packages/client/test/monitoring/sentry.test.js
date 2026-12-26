const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// The flat SENTRY PROVIDER block the build maps from monitoring.providers.sentry
const PROVIDER = { dsn: 'https://key@o1.ingest.sentry.io/1' };

// A page that really reports: only a production one starts the SDK, and an email is sent only where the brand opts in.
const REPORTING = {
  ...PAGE_CONFIG,
  environment: 'production',
  monitoring: { providers: { sentry: { ...PROVIDER, bundlePatterns: ['omega-page-bundle.js'], scrubEmail: false } } },
};
const modules = { page: path.join(__dirname, '..', 'lib', 'page', 'monitoring.js') };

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

  // Until the account lands, the copy the browser saved is all a page knows of its person.
  for (const [who, auth, named] of [
    ['the saved person by uid and email', {
      user: { authenticated: true, uid: 'u1', email: 'ada@brand.test', profile: { displayName: 'Ada', photoURL: 'https://img.brand.test/ada.png' } },
    }, { uid: 'u1', email: 'ada@brand.test' }],
    ['nobody when nobody is saved', null, { uid: null, email: null }],
  ]) {
    test(`Sentry user > before the auth state lands, an error report names ${who}`, async () => {
      const { call } = await clientPage({ modules });
      const seen = await call(async ({ omega, page }, config, copy) => {
        page.asVisitor();
        localStorage.setItem('_manager', JSON.stringify({ auth: copy }));
        await omega.initialize(config);
        await page.until(() => omega.sentry.initialized);

        const reported = new Promise((resolve) => {
          omega.sentry.Sentry.getClient().on('afterSendEvent', (event) => { if (event.exception) resolve(event); });
        });
        omega.sentry.captureException(page.failure('it broke'));
        const { user } = await reported;
        return { landed: omega.auth.state !== null, uid: user?.id ?? null, email: user?.email ?? null };
      }, REPORTING, auth);

      assert.deepStrictEqual(seen, { landed: false, ...named });
    });
  }
});
