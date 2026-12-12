// A background fixture: a passing case, a failing Node check, a value that is
// not plain JSON, a name only this file holds, and a before hook's state.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

const NODE_ONLY = 'held by the file in Node';

inApp('background', ({ test, before }) => {
  let seeded = null;
  before(() => { seeded = chrome.runtime.id; });

  test('background reads the worker id', () => chrome.runtime.id, (id) => assert.match(id, /^[a-z]{32}$/));

  test('background checks a wrong total', () => ({ total: 3, parts: [1, 2] }), (value) => {
    assert.deepStrictEqual(value, { total: 4, parts: [1, 3] });
  });

  test('background returns a map', () => ({ found: new Map() }), () => {});

  test('background reaches no name of its file', () => typeof NODE_ONLY, (type) => assert.strictEqual(type, 'undefined'));

  test('background reads what its before hook seeded', () => ({ seededId: seeded === chrome.runtime.id }), ({ seededId }) => {
    assert.strictEqual(seededId, true);
  });
});
