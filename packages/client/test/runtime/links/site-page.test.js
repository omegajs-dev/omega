/**
 * websiteUrl: which website an app opens and hears of, by the run it is in. Desktop's and the
 * extension's getWebsiteUrl() are this one function, each with its own build step to name. What
 * sitePage() and siteRoute() make of the address is the sign-in and the link trips' of each target.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('../../lib/door.js');
const { websiteUrl } = require('../../../src/modules/site-page.js');

const WRITER = 'the test bundle task';
const LIVE = 'https://owner.github.io/acme';
const LOCAL = 'https://localhost:4001';
const NO_PORTS = { env: {} };

// An app of a brand that has a live site, running as `environment` with `dev` baked into it.
const app = (environment, dev, brand = { url: LIVE }) => ({ config: { brand, dev }, getEnvironment: () => environment });

describe('site-page, the website of a run', () => {
  for (const environment of ['development', 'testing']) {
    test(`a ${environment} run answers the origin the local website published, never brand.url`, () => {
      const dev = { origin: LOCAL, ports: { website: 4002 } };

      assert.strictEqual(websiteUrl(app(environment, dev), WRITER, undefined, { env: { OMEGA_WEBSITE_PORT: '4003' } }), LOCAL);
    });

    test(`a ${environment} run with no origin answers the website's port over https, the env's ahead of the baked one`, () => {
      const running = app(environment, { ports: { website: 4002 } });

      assert.strictEqual(websiteUrl(running, WRITER, undefined, NO_PORTS), 'https://localhost:4002');
      assert.strictEqual(websiteUrl(running, WRITER, undefined, { env: { OMEGA_WEBSITE_PORT: '4003' } }), 'https://localhost:4003');
    });

    // A wrong origin would fail as a silent connection refusal, and brand.url would open the live site.
    test(`a ${environment} run that was told of no website throws, naming the port and the step that writes it`, () => {
      assert.throws(() => websiteUrl(app(environment), WRITER, undefined, NO_PORTS), { message: /dev port for `website`[^]*the test bundle task/ });
    });
  }

  test('a production run answers brand.url, though it is told of a local website too, and throws without one', () => {
    const dev = { origin: LOCAL, ports: { website: 4002 } };

    assert.strictEqual(websiteUrl(app('production', dev), WRITER), LIVE);
    assert.throws(() => websiteUrl(app('production', dev, {}), WRITER), { message: /brand\.url/ });
  });

  test('an environment that is named is answered for, in place of the running one', () => {
    const dev = { origin: LOCAL };

    assert.strictEqual(websiteUrl(app('production', dev), WRITER, 'development'), LOCAL);
    assert.strictEqual(websiteUrl(app('development', dev), WRITER, 'production'), LIVE);
  });
});
