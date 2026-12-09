/**
 * Test: Verts inventory cache (TTL behavior)
 *
 * Exercises getInventory() against the REAL emulator Firestore from the
 * runner process (the runner and the emulator workers each hold their own
 * module-level cache — the semantics are identical). Cache tests pass an
 * explicit ttl because the emulator default is 0 (always fresh for dev/tests).
 */
const { getInventory, resetInventoryCache } = require('../../../dist/omega/routes/verts/utils.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

const TTL = 10 * 60 * 1000; // long enough to never expire mid-suite

describe('Verts inventory cache', () => {
  const step = steps();

  test('fresh-fetch-reads-enabled-verts-only', step(async () => {
    const { firestore, omega } = await emulator();
    await firestore.set('verts/cache-a', { id: 'cache-a', enabled: true, title: 'A', link: 'https://a.example', weight: 1 });
    await firestore.set('verts/cache-b', { id: 'cache-b', enabled: true, title: 'B', link: 'https://b.example', weight: 1 });
    await firestore.set('verts/cache-disabled', { id: 'cache-disabled', enabled: false, title: 'D', link: 'https://d.example', weight: 1 });

    resetInventoryCache();

    const verts = await getInventory(omega, { ttl: TTL });
    const ids = verts.map((vert) => vert.id);

    assert.ok(ids.includes('cache-a'), 'Enabled vert a should be in the inventory');
    assert.ok(ids.includes('cache-b'), 'Enabled vert b should be in the inventory');
    assert.ok(!ids.includes('cache-disabled'), 'Disabled vert should be filtered from the inventory');
  }));

  test('within-ttl-serves-stale-cache', step(async () => {
    const { firestore, omega } = await emulator();
    await firestore.set('verts/cache-late', { id: 'cache-late', enabled: true, title: 'Late', link: 'https://late.example', weight: 1 });

    const verts = await getInventory(omega, { ttl: TTL });
    const ids = verts.map((vert) => vert.id);

    assert.ok(!ids.includes('cache-late'), 'A doc written after the fetch should NOT appear within the TTL (one read per interval)');
  }));

  test('expired-ttl-refetches', step(async () => {
    const { omega } = await emulator();
    // ttl 0 → the cached fetch is always expired → fresh read
    const verts = await getInventory(omega, { ttl: 0 });
    const ids = verts.map((vert) => vert.id);

    assert.ok(ids.includes('cache-late'), 'An expired TTL should refetch and see the new doc');
  }));

  test('reset-busts-the-cache', step(async () => {
    const { firestore, omega } = await emulator();
    // Re-prime the cache, write, reset, and confirm the reset busts it
    await getInventory(omega, { ttl: TTL });
    await firestore.set('verts/cache-reset', { id: 'cache-reset', enabled: true, title: 'Reset', link: 'https://reset.example', weight: 1 });

    const stale = await getInventory(omega, { ttl: TTL });
    assert.ok(!stale.map((vert) => vert.id).includes('cache-reset'), 'Cache should still be stale before the reset');

    resetInventoryCache();

    const fresh = await getInventory(omega, { ttl: TTL });
    assert.ok(fresh.map((vert) => vert.id).includes('cache-reset'), 'resetInventoryCache() should force a fresh read');
  }));
});
