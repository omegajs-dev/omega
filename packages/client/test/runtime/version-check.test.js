const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

// A manifest older than the page's own build: the poll reads it and stays put.
const OLDER = { json: { timestamp: Date.now() - (1000 * 60 * 60 * 24) } };

describe('version-check', () => {
  // the refresh-new-version poll fetches the build manifest the web build
  // emits, which is served from the site's mount. Root-relative, it 404s forever
  // on a site served under a URL path.
  test('Version check under a URL-path mount > should poll the mounted manifest under a path prefix', async () => {
    const { call, requests } = await clientPage({
      html: '<html data-omega-path-prefix="/workkit">',
      routes: { '/workkit/build.json': OLDER },
      config: PAGE_CONFIG,
    });
    await call(({ omega }) => omega._checkVersion());

    assert.strictEqual(requests().length, 1);
    assert.match(requests()[0].url, /^https:\/\/brand\.test\/workkit\/build\.json\?cb=\d+$/);
  });

  test('Version check under a URL-path mount > should leave the unprefixed poll byte-identical', async () => {
    const { call, requests } = await clientPage({ routes: { '/build.json': OLDER }, config: PAGE_CONFIG });
    await call(({ omega }) => omega._checkVersion());

    assert.strictEqual(requests().length, 1);
    assert.match(requests()[0].url, /^https:\/\/brand\.test\/build\.json\?cb=\d+$/);
  });

  test('Version check > should read /build.json only: the retired npm-build shape carries no timestamp', async (t) => {
    const newer = { timestamp: new Date(Date.now() + 86400000).toISOString() };
    let manifest = { 'npm-build': newer };
    const { call, requests } = await clientPage({
      routes: { '/build.json': () => ({ json: manifest }) },
      config: { ...PAGE_CONFIG, environment: 'production', buildTime: '2020-01-01T00:00:00.000Z' },
    });
    const reloads = () => requests('GET https://brand.test/').length;

    await call(({ omega }) => omega._checkVersion());
    assert.strictEqual(requests('/build.json').length, 1, 'exactly one path is probed');
    assert.strictEqual(requests().length, 1, 'and nothing else is asked for');
    assert.strictEqual(reloads(), 0, 'the retired key never reloads the page');

    // The current shape: a newer timestamp reloads, so the call must not wait
    // in a document that is about to go.
    manifest = newer;
    await call(({ omega }) => { omega._checkVersion(); });
    await t.waitFor(() => assert.strictEqual(reloads(), 1, 'a newer build.json timestamp reloads'), { timeout: SPAWN_TIMEOUT });
  });

  test('Version check > should add one real hour to the build time across a daylight saving change', async (t) => {
    // 01:30 EDT on the night New York falls back: a wall-clock hour later is two real hours
    const { call, requests } = await clientPage({
      timeZone: 'America/New_York',
      routes: { '/build.json': { json: { timestamp: '2026-11-01T07:00:00.000Z' } } },
      config: { ...PAGE_CONFIG, environment: 'production', buildTime: '2026-11-01T05:30:00.000Z' },
    });

    await call(({ omega }) => { omega._checkVersion(); });
    await t.waitFor(() => assert.strictEqual(requests('GET https://brand.test/').length, 1, 'a build 90 minutes newer reloads'), { timeout: SPAWN_TIMEOUT });
  });
});
