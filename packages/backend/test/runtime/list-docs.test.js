/**
 * Test: one page of a list, omega.utilities.listDocs() and listFields(), and one record of it,
 * getExisting()
 *
 * omega's own lists and a brand's are read this way: each page names the next, until one says
 * there is none. A record left out of a page, or on two of them, is seen by nobody, so each case
 * reads a list to its end. The real helper runs over a Firestore of the case's own.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { validate } = require('../../dist/omega/helpers/schema.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');

/**
 * A real instance whose collection `notes` holds these.
 * @param {Object<string, object>} notes - Each note by its id
 * @returns {Promise<object>} The instance
 */
async function backendWith(notes) {
  const { admin } = await ownFirestore({ docs: Object.fromEntries(Object.entries(notes).map(([id, note]) => [`notes/${id}`, note])) });

  return ownOmega({ admin });
}

/**
 * The notes from the first page to the last, each page asked for with the cursor of the one before.
 * @param {object} omega - The instance
 * @param {object} options - listDocs()'s own, but for `startAfter`
 * @returns {Promise<Array<[string[], string|null]>>} Of each page, the ids it holds and its cursor
 */
async function pagesOf(omega, options) {
  const pages = [];
  let startAfter;

  // Ten at most: a cursor that leads back to the first page would go on for good
  while (startAfter !== null && pages.length < 10) {
    const { docs, nextCursor } = await omega.utilities.listDocs('notes', { ...options, startAfter });

    pages.push([docs.map(({ id }) => id), nextCursor]);
    startAfter = nextCursor;
  }

  return pages;
}

describe('listDocs: a list is read to its end, page by page', () => {
  const note = (text) => ({ text });

  test('five records two at a time are three pages, each record once and in order under its own id, and the last names no next', async () => {
    // Somebody wrote the id of another record on this one
    const second = { id: 'e', ...note('Second') };
    const omega = await backendWith({ c: note('Third'), a: note('First'), e: note('Fifth'), b: second, d: note('Fourth') });

    assert.deepStrictEqual(await pagesOf(omega, { limit: 2 }), [[['a', 'b'], 'b'], [['c', 'd'], 'd'], [['e'], null]]);
    assert.deepStrictEqual((await omega.utilities.listDocs('notes', { limit: 2 })).docs, [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }], 'a record is its id and what it holds');
  });

  test('four records two at a time: the second page is full, so it names a next one, which is empty', async () => {
    const omega = await backendWith({ a: note('First'), b: note('Second'), c: note('Third'), d: note('Fourth') });

    assert.deepStrictEqual(await pagesOf(omega, { limit: 2 }), [[['a', 'b'], 'b'], [['c', 'd'], 'd'], [[], null]]);
  });

  test('a filter and an order hold on every page, also where the page ends between two of the same rank', async () => {
    const omega = await backendWith({
      a: { status: 'open', rank: 1 },
      b: { status: 'open', rank: 2 },
      c: { status: 'closed', rank: 2 },
      d: { status: 'open', rank: 2 },
      e: { status: 'open', rank: 3 },
    });
    const query = (notes) => notes.where('status', '==', 'open').orderBy('rank', 'desc');

    // Two of one rank come in the order of their ids, which goes down with the rank
    assert.deepStrictEqual(await pagesOf(omega, { query, limit: 2 }), [[['e', 'd'], 'd'], [['b', 'a'], 'a'], [[], null]]);
  });

  test('a cursor that names no record of the list is a 400 that names it, never the first page again', async () => {
    // The third is a document below the first, and no record of the list
    const omega = await backendWith({ a: { ...note('First'), rank: 1 }, b: note('Second'), 'a/replies/r': note('A reply') });
    const refused = (startAfter, options) => assert.rejects(omega.utilities.listDocs('notes', { limit: 2, startAfter, ...options }), { code: 400, message: `startAfter names no record: ${startAfter}` });

    for (const startAfter of ['gone', 'gone/deeper', 'gone/replies/r', 'a/replies/r']) await refused(startAfter);

    // A list sorted by a field holds the records that have it alone
    await refused('b', { query: (notes) => notes.orderBy('rank') });
  });
});

describe('getExisting: one record by the id a caller sends', () => {
  test('the record of that id, and a 404 that says what is missing for an id nobody has or one that leads below a record', async () => {
    // The second is a document below the first, and no record of the collection
    const omega = await backendWith({ a: { text: 'First' }, 'a/replies/r': { text: 'A reply' } });
    const doc = await omega.utilities.getExisting('notes', 'a', 'Note');

    assert.deepStrictEqual([doc.id, doc.data()], ['a', { text: 'First' }]);

    for (const id of ['gone', 'a/replies/r', 'a/replies', 'a/', '/a', '']) {
      await assert.rejects(omega.utilities.getExisting('notes', id, 'Note'), { code: 404, message: 'Note not found' }, `"${id}"`);
    }
  });
});

describe('listFields: how many records a page holds', () => {
  test('a page is 1 to 100 whole records, and the route\'s own number when nothing is asked', async () => {
    const omega = await backendWith(Object.fromEntries(Array.from({ length: 105 }, (_, index) => [`note-${String(index).padStart(3, '0')}`, { index }])));

    // As a query string carries it, through the schema a list's route has
    for (const [limit, held] of [['0', 1], ['500', 100], ['33.7', 33], [undefined, 20]]) {
      const { data, error } = validate(omega.utilities.listFields({ limit: 20 }), { limit });

      assert.strictEqual(error, undefined);
      const { docs, nextCursor } = await omega.utilities.listDocs('notes', data);

      assert.deepStrictEqual([docs.length, nextCursor], [held, docs.at(-1).id], `limit=${limit}`);
    }
  });
});
