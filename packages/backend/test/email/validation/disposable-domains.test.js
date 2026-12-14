/**
 * The disposable-domain seed and cache (libraries/email/disposable-domains.js): a refresh
 * writes the cache alone, never the committed seed. Only the network fetch is stubbed.
 * That git ignores the cache is omega's own promise: its scripts/gitignore-shape.test.js.
 */
const jetpack = require('fs-jetpack');

const dataset = require('../../../dist/omega/libraries/email/disposable-domains.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// Upstream's format: one lowercase domain per line.
const STUBBED_LIST = 'zzz-stub-refresh.example\nAAA-Stub-Refresh.example\n\nzzz-stub-refresh.example\n';

// Swap the cache aside for the duration of fn, restoring exactly what was there.
async function withCacheStashed(fn) {
  const existing = jetpack.read(dataset.CACHE_PATH);
  jetpack.remove(dataset.CACHE_PATH);
  try {
    return await fn();
  } finally {
    if (existing === undefined) {
      jetpack.remove(dataset.CACHE_PATH);
    } else {
      jetpack.write(dataset.CACHE_PATH, existing);
    }
  }
}

describe('Disposable-domain dataset (seed + gitignored refresh cache)', () => {
  test('refresh-writes-the-cache-and-never-touches-the-seed', async () => {
    const seedBefore = jetpack.read(dataset.SEED_PATH);
    const seedMtimeBefore = jetpack.inspect(dataset.SEED_PATH, { times: true }).modifyTime.getTime();

    const originalFetch = global.fetch;
    let fetchedUrl = null;
    let seedAfter = null;
    let seedMtimeAfter = null;

    try {
      await withCacheStashed(async () => {
        global.fetch = async (url) => {
          fetchedUrl = url;
          return { ok: true, text: async () => STUBBED_LIST };
        };

        const result = await dataset.refresh();

        seedAfter = jetpack.read(dataset.SEED_PATH);
        seedMtimeAfter = jetpack.inspect(dataset.SEED_PATH, { times: true }).modifyTime.getTime();

        assert.strictEqual(fetchedUrl, dataset.SOURCE_URL, 'refresh fetches the upstream list');
        assert.strictEqual(result.path, dataset.CACHE_PATH, 'refresh reports the cache path');
        assert.deepStrictEqual(jetpack.read(dataset.CACHE_PATH, 'json'), ['aaa-stub-refresh.example', 'zzz-stub-refresh.example'], 'the cache holds the deduped, lowercased, sorted list');
      });
    } finally {
      global.fetch = originalFetch;
      // If the thing under test DID write the seed, put the committed bytes
      // back before failing: a regression here must not leave the tracked
      // file holding the stub list.
      if (jetpack.read(dataset.SEED_PATH) !== seedBefore) {
        jetpack.write(dataset.SEED_PATH, seedBefore);
      }
    }

    assert.strictEqual(seedAfter, seedBefore, 'the committed seed is byte-identical after a refresh');
    assert.strictEqual(seedMtimeAfter, seedMtimeBefore, 'the committed seed was not even opened for writing');
  });

  test('lookups-serve-the-seed-when-no-cache-exists', async () => {
    await withCacheStashed(async () => {
      const seed = jetpack.read(dataset.SEED_PATH, 'json');

      assert.deepStrictEqual(dataset.load(), seed, 'load() falls back to the committed seed');

      // The real lookup path, re-required with no cache on disk.
      delete require.cache[require.resolve('../../../dist/omega/libraries/email/validation.js')];
      const { isDisposable } = require('../../../dist/omega/libraries/email/validation.js');

      assert.strictEqual(isDisposable(`user@${seed[0]}`), true, 'a seed domain is still blocked with no cache present');
      assert.strictEqual(isDisposable('user@gmail.com'), false, 'a real provider is not blocked');
    });

    delete require.cache[require.resolve('../../../dist/omega/libraries/email/validation.js')];
  });

  test('a-present-cache-wins-over-the-seed', async () => {
    await withCacheStashed(async () => {
      jetpack.write(dataset.CACHE_PATH, `${JSON.stringify(['zzz-cache-wins.example'], null, 2)}\n`);

      assert.deepStrictEqual(dataset.load(), ['zzz-cache-wins.example'], 'load() prefers a usable cache');

      // An unparseable cache is an expected external condition, never a throw.
      jetpack.write(dataset.CACHE_PATH, '{ not json');

      assert.deepStrictEqual(dataset.load(), jetpack.read(dataset.SEED_PATH, 'json'), 'a corrupt cache falls back to the seed');
    });
  });
});
