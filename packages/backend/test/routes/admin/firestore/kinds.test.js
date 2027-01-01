/**
 * Test: a document read over the API and written back, GET and POST /admin/firestore
 *
 * `before`, the document as the caller read it, keeps a write from going over one that somebody
 * else changed. A time, a place, a link, bytes and a list of numbers for a search are answered as
 * Google's own library for pages writes them, and written back from that form.
 */

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { isDeepStrictEqual } = require('node:util');
const { describe, test } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, assertNoneHolds } = require('../../../lib/_request-lines.js');
const withoutTag = require('../../../lib/_without-tag.js');

const ROUTE = '/omega/admin/firestore';
const SOUP = 'recipes/soup';
// Texts that end with a new line or open with a space: a caller sends back what it read
const STORED = { body: '# Soup\n\nBoil it.\n', note: ' hot ' };
const CHANGED = 'The document was changed meanwhile: read it again, then save once more';

/**
 * A backend of the case's own that holds these documents, asked by an admin.
 * @param {object} t - The case
 * @param {Object<string, object>} [docs] - The documents it starts with, by path
 * @returns {Promise<object>} ownBackend's answer, with `get(path)` and `write(body)`: each answers the status and what the
 *   route said, a refusal without the tag of its request
 */
async function backendOf(t, docs = {}) {
  const own = await ownBackend(t, { docs: { ...ADMIN.docs, ...docs } });
  const asked = async (request) => {
    const { status, text } = await own.ask({ key: ADMIN.key, ...request });

    return [status, status === 200 ? JSON.parse(text) : withoutTag(text)];
  };

  return {
    ...own,
    get: (path) => asked({ path: `${ROUTE}?${new URLSearchParams({ path })}` }),
    write: (body) => asked({ path: ROUTE, method: 'POST', body }),
  };
}

describe('An admin who sends a document whole, with the one that was read', () => {
  test('it holds what was sent and its date, and the date in the answer makes the next save fit', async (t) => {
    const { get, write, read } = await backendOf(t, { [SOUP]: STORED });
    const [, before] = await get(SOUP);

    const answer = await write({ path: SOUP, document: { body: STORED.body }, merge: false, before });

    const { metadata, ...written } = await read(SOUP);
    assert.deepStrictEqual(written, { body: STORED.body }, 'the note is gone');
    assert.ok(metadata.updated.timestampUNIX > 0, 'the write is dated');
    assert.deepStrictEqual(answer, [200, { path: SOUP, metadata }]);

    const [status, said] = await write({ path: SOUP, document: { note: 'cold' }, merge: false, before: { body: STORED.body, metadata: answer[1].metadata } });
    assert.strictEqual(status, 200, String(said));
    assert.strictEqual((await read(SOUP)).note, 'cold');
  });

  test('one that somebody changed since is a 409, and the newer one stays', async (t) => {
    const { admin, get, write, read } = await backendOf(t, { [SOUP]: STORED });
    const [, before] = await get(SOUP);
    const newer = { ...STORED, note: 'by somebody else' };
    await admin.firestore().doc(SOUP).set(newer);

    assert.deepStrictEqual(await write({ path: SOUP, document: { body: 'mine' }, merge: false, before }), [409, CHANGED]);
    assert.deepStrictEqual(await read(SOUP), newer);
  });

  test('one that is gone is a 409, and none is made', async (t) => {
    const { admin, get, write, read } = await backendOf(t, { [SOUP]: STORED });
    const [, before] = await get(SOUP);
    await admin.firestore().doc(SOUP).delete();

    assert.deepStrictEqual(await write({ path: SOUP, document: STORED, merge: false, before }), [409, CHANGED]);
    assert.strictEqual(await read(SOUP), undefined);
  });

  test('of two at once from one reading, one is written and the other is a 409', async (t) => {
    const { get, write, read } = await backendOf(t, { [SOUP]: STORED });
    const [, before] = await get(SOUP);
    const notes = ['from the first', 'from the second'];

    const statuses = (await Promise.all(notes.map((note) => write({ path: SOUP, document: { note }, merge: false, before })))).map(([status]) => status);

    assert.deepStrictEqual([...statuses].sort(), [200, 409]);
    assert.strictEqual((await read(SOUP)).note, notes[statuses.indexOf(200)]);
  });
});

/** The five kinds JSON has no word for, by a name of the case's: as they are stored, and in Google's form for pages. */
const kindsOf = ({ firestore }) => ({
  time: new firestore.Timestamp(1767225600, 123456000),
  place: new firestore.GeoPoint(48.25, -11.5),
  link: firestore().doc('users/user-1'),
  bytes: Buffer.from([0, 255, 7]),
  meaning: firestore.FieldValue.vector([0.5, -1, 3]),
});
const GOOGLES_FORM = {
  time: { type: 'firestore/timestamp/1.0', seconds: 1767225600, nanoseconds: 123456000 },
  place: { type: 'firestore/geoPoint/1.0', latitude: 48.25, longitude: -11.5 },
  link: { type: 'firestore/documentReference/1.0', referencePath: 'users/user-1' },
  bytes: { type: 'firestore/bytes/1.0', bytes: 'AP8H' },
  meaning: { type: 'firestore/vectorValue/1.0', vectorValues: [0.5, -1, 3] },
};

/** A document that holds each kind by itself, in a list and in a group of fields. */
const everywhere = (kinds) => ({ ...kinds, list: Object.values(kinds), group: { below: kinds } });

/** backendOf() with the document of every kind at SOUP. */
async function backendOfKinds(t) {
  const own = await backendOf(t);
  await own.admin.firestore().doc(SOUP).set(everywhere(kindsOf(own.admin)));

  return own;
}

/**
 * A document as Google's own library for pages reads it, in the JSON the database page shows.
 * @param {object} t - The case; the library's connection ends with it
 * @param {string} projectId - The project
 * @param {string} path - The document's
 * @returns {Promise<object>}
 */
async function jsonOnAPage(t, projectId, path) {
  // Resolved from @omega.js/client's dependency tree, the library every page ships
  const clientRequire = createRequire(require.resolve('@omega.js/client/package.json'));
  const { initializeApp, deleteApp } = clientRequire('firebase/app');
  const { connectFirestoreEmulator, doc, getDoc, getFirestore } = clientRequire('firebase/firestore');
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const app = initializeApp({ projectId }, projectId);
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  // The emulator takes this token for somebody no rule stops
  connectFirestoreEmulator(db, host, Number(port), { mockUserToken: 'owner' });

  return JSON.parse(JSON.stringify((await getDoc(doc(db, path))).data()));
}

describe('A document with kinds that JSON has no word for', () => {
  test('is answered in Google\'s form, and that answer sent back leaves every field of its kind, whole or merged', async (t) => {
    const { get, write, read } = await backendOfKinds(t);
    const stored = await read(SOUP);

    const [, answered] = await get(SOUP);
    assert.deepStrictEqual(answered, everywhere(GOOGLES_FORM));

    // The second as a program sends it that says nothing of a merge
    for (const how of [{ merge: false, before: answered }, {}]) {
      const [status, said] = await write({ path: SOUP, document: answered, ...how });
      const { metadata, ...written } = await read(SOUP);

      assert.strictEqual(status, 200, String(said));
      // By name: a link holds its whole Firestore client, and a diff of two such takes gigabytes
      const others = Object.keys({ ...stored, ...written }).filter((field) => !isDeepStrictEqual(written[field], stored[field]));
      assert.deepStrictEqual(others, [], `the fields that are another kind after a write with ${Object.keys(how).join(' and ') || 'neither merge nor before'}`);
    }
  });

  test('has the JSON on the API that Google\'s own library makes of it on a page', async (t) => {
    const { projectId, read } = await backendOfKinds(t);
    const { toJson } = require('../../../../dist/omega/helpers/firestore-json.js');

    assert.deepStrictEqual(JSON.parse(JSON.stringify(toJson(await read(SOUP)))), await jsonOnAPage(t, projectId, SOUP));
  });

  test('is refused with a 400 that names the field where the values do not fit the kind, and nothing is written', async (t) => {
    const { write, changed } = await backendOf(t);

    for (const unreadable of [
      { type: 'firestore/timestamp/1.0', seconds: 'soon' },
      { type: 'firestore/geoPoint/1.0', latitude: 'north', longitude: 0 },
      { type: 'firestore/documentReference/1.0', referencePath: 'users' },
      { type: 'firestore/bytes/1.0', bytes: 7 },
      { type: 'firestore/vectorValue/1.0', vectorValues: ['near'] },
    ]) {
      const document = { title: 'Soup', kitchen: { field: unreadable } };

      assert.deepStrictEqual(await write({ path: SOUP, document }), [400, `Unreadable ${unreadable.type} at kitchen.field`]);
    }

    assert.deepStrictEqual(await changed(), []);
  });

  test('a type of the brand\'s own is a field like the rest', async (t) => {
    const { write, read } = await backendOf(t);
    const document = { type: 'note', lines: [{ type: 'firestore', seconds: 'soon' }] };

    const [status, said] = await write({ path: SOUP, document });

    assert.strictEqual(status, 200, String(said));
    const { metadata, ...written } = await read(SOUP);
    assert.deepStrictEqual(written, document);
  });
});

describe('A write that says nothing of what was read', () => {
  for (const [name, how] of [['no merge', {}], ['a merge', { merge: true }]]) {
    test(`with ${name} asked for, the fields that are not sent stay, somebody else's newer one among them`, async (t) => {
      const { admin, get, write, read } = await backendOf(t, { [SOUP]: STORED });
      await get(SOUP);
      await admin.firestore().doc(SOUP).set({ ...STORED, note: 'by somebody else' });

      const [status, said] = await write({ path: SOUP, document: { body: 'mine' }, ...how });

      assert.strictEqual(status, 200, String(said));
      const { metadata, ...written } = await read(SOUP);
      assert.deepStrictEqual(written, { body: 'mine', note: 'by somebody else' });
    });
  }
});

describe('Who sends what was read, and what is written down of it', () => {
  const PERSON = {
    auth: { uid: 'user-1', email: 'quentin.featherstone@example.com' },
    api: { privateKey: 'key-of-the-user' },
    // A brand's own fields, one under the name the date stands under: no rule knows whose words they hold
    diary: 'It rained on the quarry all day',
    metadata: { editor: 'Rosalind Thornbury' },
  };

  test('no line of the log holds a value of the document or of the one that was read', async (t) => {
    const { ask, get } = await backendOf(t, { 'users/user-1': PERSON });
    const [, before] = await get('users/user-1');
    const body = { path: 'users/user-1', document: { ...PERSON, personal: { name: { first: 'Quentin' } } }, merge: false, before };

    // The same call twice: the first has changed the document by the second
    const [first, second] = [await ask({ path: ROUTE, method: 'POST', body, key: ADMIN.key }), await ask({ path: ROUTE, method: 'POST', body, key: ADMIN.key })];

    assert.strictEqual(first.status, 200, first.text);
    assertNoneHolds([...first.lines, ...second.lines], ['quentin', 'featherstone', 'key-of-the-user', PERSON.diary, 'rosalind', 'thornbury', ...ADMIN.named]);
  });

  for (const [who, key, refused] of [
    ['nobody signed in', undefined, [401, 'Authentication required']],
    ['somebody signed in who is no admin', PERSON.api.privateKey, [403, 'Admin access required']],
  ]) {
    test(`${who} is refused, never told whether what was sent is the document that is stored`, async (t) => {
      const { ask, changed } = await ownBackend(t, { docs: { 'users/user-1': PERSON, [SOUP]: STORED } });

      for (const before of [STORED, { body: 'a guess' }]) {
        const { status, text } = await ask({ path: ROUTE, method: 'POST', body: { path: SOUP, document: { note: 'mine' }, merge: false, before }, key });

        assert.deepStrictEqual([status, withoutTag(text)], refused);
      }

      assert.deepStrictEqual(await changed(), []);
    });
  }
});
