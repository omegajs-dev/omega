/**
 * The check that ends a backend's test run: every document a suite left behind names its
 * person as `owner`, and no person's id stands in a field omega's list does not name.
 *
 * Each case is a real Firestore and Auth of its own on the run's emulator, whose documents
 * and accounts are all the check finds there.
 */
const assert = require('node:assert/strict');
const { describe, test, stubModule } = require('@omega.js/backend/test');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { schemaDefaults } = require('../../dist/vendor/config/index.js');

const LIST = require.resolve('../../dist/vendor/config/records.js');
const RECORD_CHECK = require.resolve('../../dist/test/record-check.js');
const { checkRecords } = require(RECORD_CHECK);

// The people the Auth of each case knows
const PEOPLE = ['ada', 'bob', 'cid'];
const NOW = { timestamp: '2026-03-10T12:00:00.000Z', timestampUNIX: 1773144000 };
const IN_A_MONTH = Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60);

/** What `check` says of a project that holds `docs`. */
async function linesOf(docs, { records = {}, check = checkRecords } = {}) {
  const { admin } = await ownFirestore({ docs, authUids: PEOPLE });

  return check({ admin, records });
}

/** The line of a collection whose `count` documents have no owner, `named` those it names. */
const ownerless = (collection, count, named) => `${collection}: ${count} documents have no owner (${named}). Store the person's id, or null for nobody. A collection that belongs to nobody goes into targets.backend.records, with a reason.`;

/** The line of a document that holds a person's id at a field the list does not name. */
const strayId = (docPath, field) => `${docPath}: ${field} holds a person's id, and omega's list has no field of that name. The document's own person is owner, and a second one is seller or members.`;

describe('checkRecords(): a document with no owner', () => {
  test('one of two is named with its collection, and an id or null on both is no fault', async () => {
    const lines = await linesOf({ 'essays/a': { owner: 'ada' }, 'essays/b': { title: 'Second' } });

    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].startsWith('essays: ') && lines[0].includes('(essays/b)'), lines[0]);
    assert.deepStrictEqual(await linesOf({ 'essays/a': { owner: 'ada' }, 'essays/b': { owner: null } }), []);
  });

  test('a collection the config gives to nobody is no fault, and the one beside it is', async () => {
    const documents = (collection) => Object.fromEntries(['a', 'b'].map((id) => [`${collection}/${id}`, { title: id }]));

    assert.deepStrictEqual(
      await linesOf({ ...documents('feeds'), ...documents('essays') }, { records: { feeds: { owner: false, reason: 'The feeds the brand reads' } } }),
      [ownerless('essays', 2, 'essays/a, essays/b')],
    );
  });

  test('a document that stands under its person\'s id needs one too, an account\'s own record among them', async () => {
    const records = {
      'users/ada': { auth: { uid: 'ada', email: 'ada@example.com' } },
      'usage/ada': { connections: { google: { csrf: 'one', createdAt: 1773144000000 } } },
      'profiles/ada': { bio: 'Hello' },
    };
    const owned = Object.fromEntries(Object.entries(records).map(([docPath, data]) => [docPath, { ...data, owner: 'ada' }]));

    const lines = await linesOf(records);

    assert.deepStrictEqual(lines.map((line) => line.split(':')[0]).sort(), ['profiles', 'usage', 'users'], lines.join('\n'));
    assert.deepStrictEqual(await linesOf(owned), []);
  });

  test('all 501 of a collection are counted, and five are named', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => `notes/${String(index).padStart(3, '0')}`);

    const lines = await linesOf(Object.fromEntries(ids.map((docPath) => [docPath, { text: 'Hello' }])));

    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].startsWith('notes: 501 documents have no owner (notes/'), lines[0]);
    assert.ok(lines[0].includes('and 496 more'), lines[0]);
    assert.strictEqual(lines[0].match(/notes\/\d{3}/g).length, 5, lines[0]);
  });

  test('a record the seed left under an id of its own marker is no document of the suites', async () => {
    const lines = await linesOf({ 'users/_test-seed-ready-x': { ready: true }, 'users/ada': { auth: { uid: 'ada' } } });

    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].includes('(users/ada)'), lines[0]);
  });

  test('one below another document is no fault, but for one that holds the id of somebody else', async () => {
    const chat = { 'chats/a': { owner: 'ada' }, 'chats/a/messages/b': { text: 'Hello' }, 'chats/a/messages/c': { text: 'Hello', by: 'ada' } };

    assert.deepStrictEqual(await linesOf(chat), []);

    const lines = await linesOf({ ...chat, 'chats/a/messages/d': { text: 'Hello', by: 'bob' } });
    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].startsWith('chats/a/messages/d: by '), lines[0]);
  });
});

describe('checkRecords(): a collection that is kept without its person', () => {
  test('the owner\'s own id in a field that a deletion leaves is a fault, and in one it takes out is none', async () => {
    const order = { owner: 'ada', address: { of: 'ada' } };
    const docs = { 'orders/a': order, 'orders/b': { ...order, placedBy: { login: 'ada' } } };

    assert.deepStrictEqual(await linesOf(docs), [], 'the premise: a collection that goes whole may hold it anywhere');

    const lines = await linesOf(docs, { records: { orders: { keep: true, remove: ['address'], reason: 'The seller still needs the order' } } });
    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].startsWith('orders/b: placedBy.login '), lines[0]);
  });
});

describe('checkRecords(): a field under another name', () => {
  test('a person\'s id in a field the list does not name is a line, wherever it stands, and one at seller or in members is none', async () => {
    const lines = (await linesOf({
      'gifts/a': { owner: 'ada', senderId: 'bob' },
      'gifts/b': { owner: 'ada', match: { uid: 'bob' } },
      'gifts/c': { owner: 'ada', readers: ['cid'] },
      'gifts/d': { owner: 'ada', seller: 'bob', members: ['bob', 'cid'] },
    })).sort();

    assert.deepStrictEqual(lines.slice(0, 2), [strayId('gifts/a', 'senderId'), strayId('gifts/b', 'match.uid')]);
    assert.strictEqual(lines.length, 3, lines.join('\n'));
    assert.ok(lines[2].startsWith('gifts/c: readers'), lines[2]);
  });

  test('a waiting mail of omega\'s keeps whom its caller named, one person or several, and that is no fault', async () => {
    const own = await ownFirestore({
      docs: Object.fromEntries(PEOPLE.map((uid) => [`users/${uid}`, { owner: uid, auth: { uid, email: `${uid}@example.com` } }])),
      authUids: PEOPLE,
    });
    const { ctx } = ownContext(ownOmega({ admin: own.admin }));

    const { status } = await ctx.email.send({ to: 'ada', cc: ['bob'], bcc: ['bob', 'cid'], subject: 'Your checkup', template: 'card', sendAt: IN_A_MONTH });

    assert.strictEqual(status, 'queued');
    assert.deepStrictEqual(await checkRecords({ admin: own.admin, records: schemaDefaults('backend').records }), []);
  });

  test('members that is no list of ids and seller that is no single id have a line each, and one that names nobody has none', async () => {
    const lines = (await linesOf({
      'clubs/a': { owner: 'ada', members: { bob: 'editor' } },
      'clubs/b': { owner: 'ada', members: 'bob' },
      'clubs/c': { owner: 'ada', members: [{ id: 'bob', role: 'editor' }] },
      'clubs/d': { owner: 'ada', seller: ['bob'] },
      'clubs/e': { owner: 'ada', seller: { id: 'bob' } },
      'clubs/f': { owner: 'ada', members: [], seller: null },
    })).sort();

    // One line for one fault of a collection: the documents that have it, then the field
    const faults = lines.map((line) => line.split(': ')).map(([documents, words]) => [documents.split(', '), words.split(' ')[0]]);
    assert.deepStrictEqual(faults, [[['clubs/a', 'clubs/b', 'clubs/c'], 'members'], [['clubs/d', 'clubs/e'], 'seller']], lines.join('\n'));
  });

  test('a name that is right in another meaning is no fault, and the same name in the wrong one is', async () => {
    // An account of a payment service, a pointer to another document, and a coupon that counts its uses
    assert.deepStrictEqual(await linesOf({
      'payouts/a': { owner: 'ada', accountId: 'acct_1', account_id: 'acct_1' },
      'comments/a': { owner: 'ada', docId: 'posts-1', doc_id: 'posts-1', _id: 'posts-1' },
      'coupons/a': { owner: 'ada', usageCount: 3, usageCounts: { spring: 3 } },
    }), []);

    const lines = (await linesOf({
      'payouts/b': { owner: 'ada', accountId: 'bob' },
      'comments/b': { owner: 'ada', docId: 'b' },
      'coupons/b': { owner: 'ada', usages: 3 },
    })).sort();

    assert.strictEqual(lines.length, 3, lines.join('\n'));
    assert.deepStrictEqual(lines.slice(0, 2), ['comments/b: docId is called id.', 'coupons/b: usages is called usage.']);
    assert.ok(lines[2].startsWith('payouts/b: accountId '), lines[2]);
  });

  test('a time at the top level is told the name it has under metadata', async () => {
    assert.deepStrictEqual(await linesOf({ 'gifts/a': { owner: 'ada', createdAt: NOW } }), ['gifts/a: createdAt is called metadata.created.']);
  });

  test('a field added to the list is held to at once', async (t) => {
    const docs = { 'essays/a': { owner: 'ada', stage: 'draft' } };
    assert.deepStrictEqual(await linesOf(docs), []);

    // The list as it ships with one more field: the check reads it as it loads
    const list = require(LIST);
    const restore = stubModule(LIST, { ...list, FIELDS: { ...list.FIELDS, phase: { holds: 'Where an essay stands.', insteadOf: ['stage'] } } });
    delete require.cache[RECORD_CHECK];
    t.after(() => {
      restore();
      delete require.cache[RECORD_CHECK];
    });

    assert.deepStrictEqual(await linesOf(docs, { check: require(RECORD_CHECK).checkRecords }), ['essays/a: stage is called phase.']);
  });
});
