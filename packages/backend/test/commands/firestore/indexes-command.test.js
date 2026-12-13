/**
 * `npx omega indexes` pulls the live index set into firestore.indexes.json and
 * says when it differed from the local one. The live pull is a spawn, so each
 * case stands one in that writes the pulled file the way the shell redirect does.
 * Run (from packages/backend): npm test -- test/commands/firestore/indexes-command.test.js
 */
const assert = require('node:assert/strict');
const powertools = require('node-powertools');
const jetpack = require('fs-jetpack');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const IndexesCommand = require('../../../dist/cli/commands/indexes.js');

const LOCAL = { indexes: [{ collectionGroup: 'local', fields: [] }], fieldOverrides: [] };
const LIVE = { indexes: [{ collectionGroup: 'live', fields: [] }], fieldOverrides: [] };

/**
 * A target holding <local> as its indexes file, and a command whose pull writes LIVE over it.
 * @param {object} t - The case
 * @param {string} local - The local file's text
 * @returns {{ command: IndexesCommand, errors: string[] }} The command, and each error line it logged
 */
function pullInto(t, local) {
  const dir = writeTree({ 'firestore.indexes.json': local }, 'omega-indexes-');
  // Stubbed only because the real pull reads the live project.
  t.mock.method(powertools, 'execute', async (command) => {
    jetpack.write(command.split('> ')[1], LIVE);
  });
  const command = new IndexesCommand({ firebaseProjectPath: dir, argv: {}, options: {} });
  const errors = [];
  t.mock.method(command, 'logSuccess', () => {});
  t.mock.method(command, 'logError', (line) => errors.push(line));
  return { command, errors };
}

describe('omega indexes', () => {
  test('returns the pulled set and names a drift from the local file', async (t) => {
    const { command, errors } = pullInto(t, JSON.stringify(LOCAL));

    assert.deepStrictEqual(await command.get(), LIVE, 'the pulled set, not the local one read before it');
    assert.strictEqual(errors.length, 1, 'the drift is named');
  });

  test('a broken local file is replaced, never a reason to stop', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { command } = pullInto(t, '{ not json');

    assert.deepStrictEqual(await command.get(), LIVE);
  });
});
