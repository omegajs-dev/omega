const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, setPathPrefix, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

// Minimal fetch stand-in: the transport boundary is the only seam, and the
// poll's manifest is the one thing it asks for. Records every request URL, for
// the length of case <t>.
function fetchStub(t) {
  const calls = [];

  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);

    return {
      ok: true,
      status: 200,
      // A build older than this page's own — the poll reads it and stays put,
      // so nothing here reaches the reload branch.
      json: async () => ({ timestamp: Date.now() - (1000 * 60 * 60 * 24) }),
    };
  });

  return calls;
}

describe('version-check', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  // #364 — the refresh-new-version poll fetches the build manifest the web build
  // emits, which is served from the site's mount. Root-relative, it 404s forever
  // on a site served under a URL path (#355).
  {
    let restorePrefix;

    const afterEachHook = () => {
      restorePrefix?.();
      restorePrefix = null;
    };

    test('Version check under a URL-path mount > should poll the mounted manifest under a path prefix', async (t) => {
      await beforeEachHook();
      t.after(afterEachHook);
      restorePrefix = setPathPrefix('/workkit');
      const calls = fetchStub(t);

      const omega = getOmega();
      await omega.initialize({ ...TEST_CONFIG });
      await omega._checkVersion();

      assert.strictEqual(calls.length, 1);
      assert.match(calls[0], /^\/workkit\/build\.json\?cb=\d+$/);
    });

    test('Version check under a URL-path mount > should leave the unprefixed poll byte-identical', async (t) => {
      await beforeEachHook();
      t.after(afterEachHook);
      const calls = fetchStub(t);

      const omega = getOmega();
      await omega.initialize({ ...TEST_CONFIG });
      await omega._checkVersion();

      assert.strictEqual(calls.length, 1);
      assert.match(calls[0], /^\/build\.json\?cb=\d+$/);
    });
  }
});
