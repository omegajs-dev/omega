/**
 * Test: the one search for a person's documents, which the copy and the deletion both follow:
 * whose `owner` they are, and which of somebody else's name them.
 *
 * A real instance over a project of the case's own on the emulator.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { recordsOf, recordsNaming } = require('../../dist/omega/libraries/person/records.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');

/** What a search over a project that holds `docs` calls its visitor with, in its order, each document as its id. */
async function visitsOf(search, docs) {
  const { admin } = await ownFirestore({ docs });
  const visits = [];
  await search({ omega: ownOmega({ admin }), uid: 'ada' }, async ({ docs: page, ...visit }) => {
    visits.push({ ...visit, ids: page.map(({ id }) => id) });
  });

  return visits;
}

describe('the search for a person\'s documents', () => {
  test('hands them over 50 at a time, each one once, the account\'s record before all others', async () => {
    const essays = Array.from({ length: 120 }, (_, at) => `essay-${at}`);

    const visits = await visitsOf(recordsOf, {
      ...Object.fromEntries(essays.map((id) => [`essays/${id}`, { owner: 'ada' }])),
      'essays/of-ben': { owner: 'ben' },
      'chats/a': { owner: 'ada' },
      'users/ada': { owner: 'ada' },
    });

    assert.deepStrictEqual(visits[0], { collection: 'users', ids: ['ada'] });
    const pages = visits.filter(({ collection }) => collection === 'essays').map(({ ids }) => ids);
    assert.deepStrictEqual(pages.map(({ length }) => length), [50, 50, 20]);
    assert.deepStrictEqual(pages.flat().sort(), essays.sort());
  });

  test('finds what somebody else owns by each field that may name the person, one id or a list of them', async () => {
    const visits = await visitsOf(recordsNaming, {
      'orders/a': { owner: 'ada', seller: 'ben' },
      'orders/b': { owner: 'ben', seller: 'ada' },
      'teams/c': { owner: 'ben', members: ['cem', 'ada'] },
      'teams/d': { owner: 'ben', members: ['cem'] },
    });

    assert.deepStrictEqual(visits.sort((one, other) => one.collection.localeCompare(other.collection)), [
      { collection: 'orders', field: 'seller', ids: ['b'] },
      { collection: 'teams', field: 'members', ids: ['c'] },
    ]);
  });
});
