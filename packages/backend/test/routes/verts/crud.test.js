/**
 * Test: /omega/verts admin CRUD: create/read/update/delete + auth gating
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { ADMIN, ownBackend } = require('../../lib/_request-lines.js');

describe('GET /verts: a long list is read to its end', () => {
  test('three verts two at a time are two pages, each vert under its own id as it is alone, and a cursor of a vert that is gone is a 400', async (t) => {
    // Somebody wrote the id of another vert on this one
    const { ask } = await ownBackend(t, { docs: { ...ADMIN.docs, 'verts/a': { title: 'A' }, 'verts/b': { id: 'c', title: 'B' }, 'verts/c': { title: 'C' } } });
    const list = (query) => ask({ path: `/omega/verts?limit=2${query}`, key: ADMIN.key });

    const first = await list('');
    assert.strictEqual(first.status, 200, first.text);
    assert.deepStrictEqual(JSON.parse(first.text), { success: true, verts: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], count: 2, nextCursor: 'b' });

    const second = await list('&startAfter=b');
    assert.strictEqual(second.status, 200, second.text);
    assert.deepStrictEqual(JSON.parse(second.text), { success: true, verts: [{ id: 'c', title: 'C' }], count: 1, nextCursor: null });

    const one = await ask({ path: '/omega/verts?id=b', key: ADMIN.key });
    assert.strictEqual(one.status, 200, one.text);
    assert.deepStrictEqual(JSON.parse(one.text), { success: true, vert: { id: 'b', title: 'B' } });

    const gone = await list('&startAfter=gone');
    assert.strictEqual(gone.status, 400, gone.text);
    assert.match(gone.text, /^startAfter names no record: gone/);
  });
});

describe('/verts: an id with a slash in it', () => {
  test('names no vert: to read, change and delete it are a 404 each, and the document below a vert stays as it is', async (t) => {
    const { ask, changed } = await ownBackend(t, { docs: { ...ADMIN.docs, 'verts/a': { title: 'A' }, 'verts/a/b/c': { title: 'Below A' } } });

    for (const request of [
      { method: 'GET', path: '/omega/verts?id=a/b/c' },
      { method: 'PUT', path: '/omega/verts', body: { id: 'a/b/c', title: 'Changed' } },
      { method: 'DELETE', path: '/omega/verts', body: { id: 'a/b/c' } },
    ]) {
      const { status, text } = await ask({ ...request, key: ADMIN.key });

      assert.strictEqual(status, 404, `${request.method}: ${text}`);
      assert.match(text, /^Vert not found/);
    }

    assert.deepStrictEqual(await changed(), []);
  });
});

describe('Verts admin CRUD', () => {
  const state = {};
  const step = steps();

  test('create-requires-auth', step(async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/verts', { title: 'Nope', link: 'https://x.example' });

    assertError(response, 401, 'Unauthenticated create should 401');
  }));

  test('create-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/verts', { title: 'Nope', link: 'https://x.example' });

    assertError(response, 403, 'Non-admin create should 403');
  }));

  test('admin-creates-vert-with-defaults', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').post('omega/verts', {
      title: 'CRUD Test Vert',
      description: 'A test vert.',
      button: 'Go',
      link: 'https://crud-shop.example/item',
      footer: 'Sponsored',
      targeting: { categories: ['testing'] },
    });

    assertSuccess(response, 'Create should succeed');
    assert.notStrictEqual(response.data.vert.id, undefined, 'Response should contain the vert id');

    state.vertId = response.data.vert.id;

    const doc = await firestore.get(`verts/${state.vertId}`);

    assert.ok(doc, 'Vert doc should exist in Firestore');
    assert.strictEqual(doc.title, 'CRUD Test Vert', 'Title should persist');
    assert.strictEqual(doc.enabled, true, 'enabled should default to true');
    assert.strictEqual(doc.weight, 1, 'weight should default to 1');
    assert.deepStrictEqual(doc.targeting, { sites: [], categories: ['testing'], keywords: [] }, 'targeting should normalize to the full shape');
    assert.deepStrictEqual(doc.whitelist, [], 'whitelist should default empty');
    assert.deepStrictEqual(doc.blacklist, [], 'blacklist should default empty');
    assert.deepStrictEqual(doc.metadata.updated, doc.metadata.created, 'a new vert is updated when it is created');
    assert.strictEqual(doc.metadata.created.timestamp, new Date(doc.metadata.created.timestampUNIX * 1000).toISOString(), 'both halves name one whole second');
  }));

  test('create-rejects-missing-title', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/verts', { link: 'https://x.example' });

    assertError(response, 400, 'Missing title should 400');
  }));

  test('create-rejects-invalid-link', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').post('omega/verts', { title: 'Bad Link', link: 'javascript:alert(1)' });

    assertError(response, 400, 'Non-http(s) link should 400');
  }));

  test('list-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').get('omega/verts');

    assertError(response, 403, 'Non-admin list should 403');
  }));

  test('admin-lists-and-gets-verts', step(async () => {
    const { http } = await emulator();
    const list = await http.as('admin').get('omega/verts');

    assertSuccess(list, 'List should succeed');
    assert.ok(list.data.verts.some((vert) => vert.id === state.vertId), 'List should contain the created vert');

    const single = await http.as('admin').get('omega/verts', { id: state.vertId });

    assertSuccess(single, 'Get by id should succeed');
    assert.strictEqual(single.data.vert.title, 'CRUD Test Vert', 'Single get should return the vert');
  }));

  test('get-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').get('omega/verts', { id: 'does-not-exist' });

    assertError(response, 404, 'Unknown id should 404');
  }));

  test('admin-updates-provided-fields-only', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').put('omega/verts', {
      id: state.vertId,
      title: 'Updated Vert',
      weight: 5,
      enabled: false,
    });

    assertSuccess(response, 'Update should succeed');

    const doc = await firestore.get(`verts/${state.vertId}`);

    assert.strictEqual(doc.title, 'Updated Vert', 'Title should update');
    assert.strictEqual(doc.weight, 5, 'Weight should update');
    assert.strictEqual(doc.enabled, false, 'Enabled should update');
    assert.strictEqual(doc.link, 'https://crud-shop.example/item', 'Untouched fields should persist');
    assert.notStrictEqual(doc.metadata.created.timestamp, undefined, 'metadata.created should survive updates');
  }));

  test('update-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').put('omega/verts', { id: state.vertId, title: 'Hijack' });

    assertError(response, 403, 'Non-admin update should 403');
  }));

  test('update-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').put('omega/verts', { id: 'does-not-exist', title: 'Ghost' });

    assertError(response, 404, 'Unknown id should 404');
  }));

  test('delete-requires-admin', step(async () => {
    const { http } = await emulator();
    const response = await http.as('basic').delete('omega/verts', { id: state.vertId });

    assertError(response, 403, 'Non-admin delete should 403');
  }));

  test('admin-deletes-vert', step(async () => {
    const { http, firestore } = await emulator();
    const response = await http.as('admin').delete('omega/verts', { id: state.vertId });

    assertSuccess(response, 'Delete should succeed');
    assert.strictEqual(await firestore.exists(`verts/${state.vertId}`), false, 'Vert doc should be gone');
  }));

  test('delete-unknown-id-returns-404', step(async () => {
    const { http } = await emulator();
    const response = await http.as('admin').delete('omega/verts', { id: 'does-not-exist' });

    assertError(response, 404, 'Unknown id should 404');
  }));
});

describe('Verts PUT replaces each field it sends whole', () => {
  const CREATED = { timestamp: '2026-01-01T00:00:00.000Z', timestampUNIX: 1767225600 };

  /**
   * A vert of the case's own, stored with targeting and a whitelist, removed after the case.
   * @param {object} t - The case
   * @param {string} id - The vert's id
   * @returns {Promise<{edit: function(object): Promise<{response: object, vert: object}>, stored: object}>}
   */
  async function storedVert(t, id) {
    const { http, firestore } = await emulator();
    const stored = {
      enabled: true, title: 'Whole-field vert', link: 'https://whole.example', weight: 1,
      targeting: { sites: [], categories: ['a'], keywords: ['k'] },
      whitelist: ['a.example', 'b.example'], blacklist: [],
      metadata: { created: CREATED, updated: CREATED },
    };

    await firestore.set(`verts/${id}`, stored);
    t.after(() => firestore.delete(`verts/${id}`));

    const edit = async (fields) => {
      const response = await http.as('admin').put('omega/verts', { id, ...fields });

      return { response, vert: await firestore.get(`verts/${id}`) };
    };

    return { edit, stored };
  }

  test('a sent targeting is stored exactly as sent', async (t) => {
    const { edit } = await storedVert(t, '_test-verts-put-targeting');
    const { response, vert } = await edit({ targeting: { categories: ['b'] } });

    assertSuccess(response, 'Update should succeed');
    assert.deepStrictEqual(vert.targeting, { categories: ['b'] }, 'no key the edit left out is kept');
    assert.deepStrictEqual(vert.metadata.created, CREATED, 'metadata.created is untouched');
    assert.notDeepStrictEqual(vert.metadata.updated, CREATED, 'metadata.updated is the edit\'s time');
    assert.strictEqual(vert.metadata.updated.timestamp, new Date(vert.metadata.updated.timestampUNIX * 1000).toISOString(), 'both halves name one whole second');
  });

  test('a targeting sent empty is stored empty', async (t) => {
    const { edit } = await storedVert(t, '_test-verts-put-targeting-empty');
    const { response, vert } = await edit({ targeting: {} });

    assertSuccess(response, 'Update should succeed');
    assert.deepStrictEqual(vert.targeting, {});
  });

  test('an edit that leaves targeting out keeps the stored one', async (t) => {
    const { edit, stored } = await storedVert(t, '_test-verts-put-title-only');
    const { response, vert } = await edit({ title: 'Retitled' });

    assertSuccess(response, 'Update should succeed');
    assert.strictEqual(vert.title, 'Retitled');
    assert.deepStrictEqual(vert.targeting, stored.targeting);
  });

  test('a sent whitelist replaces the stored one', async (t) => {
    const { edit } = await storedVert(t, '_test-verts-put-whitelist');
    const { response, vert } = await edit({ whitelist: ['a.example'] });

    assertSuccess(response, 'Update should succeed');
    assert.deepStrictEqual(vert.whitelist, ['a.example']);
  });

  test('a targeting holding an empty key is refused naming it and the stored vert is unchanged', async (t) => {
    const { edit, stored } = await storedVert(t, '_test-verts-put-empty-key');
    const { response, vert } = await edit({ targeting: { '': ['a'] } });

    assertError(response, 400, 'An empty key should 400');
    assert.match(`${response.error}`, /Invalid settings \{targeting\}: holds an empty key/, 'naming where the empty key sits');
    assert.deepStrictEqual(vert, stored);
  });

  test('a targeting of the wrong type is refused naming it and the stored vert is unchanged', async (t) => {
    const { edit, stored } = await storedVert(t, '_test-verts-put-wrong-type');
    const { response, vert } = await edit({ targeting: 'x' });

    assertError(response, 400, 'A wrong type should 400');
    assert.match(`${response.error}`, /Invalid settings \{targeting\}: must be an object/, 'naming the field');
    assert.deepStrictEqual(vert, stored);
  });
});
