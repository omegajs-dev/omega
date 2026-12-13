/**
 * Test: the firestore indexes file check is local-only. A missing or poisoned
 * `firestore.indexes.json` takes the template's empty shape on every project,
 * a live one included, and nothing spawns: pulling live indexes is
 * `npx omega indexes`' job. The ONE stub is `powertools.execute`, the seam every
 * spawn goes through; it refuses and records every command.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/indexes-file.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const FirestoreIndexesFileTest = require('../../../dist/cli/commands/setup-tests/firestore-indexes-file.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree, captureWrites } = require('@omega.js/backend/test');
const { refuseSpawns } = require('../../lib/_spawn-attempts.js');

// What the fix seeds.
const TEMPLATE_INDEXES = JSON.parse(jetpack.read(path.resolve(__dirname, '../../../templates/firestore.indexes.json')));

// What a brand authored.
const LOCAL_INDEXES = {
  indexes: [
    { collectionGroup: 'users', queryScope: 'COLLECTION', fields: [{ fieldPath: 'email', order: 'ASCENDING' }] },
  ],
  fieldOverrides: [],
};

/**
 * A target root of the case's own, with the given indexes file contents (none when omitted).
 * @param {string} [indexes] - The file's contents
 * @returns {string} The target root
 */
function seedTarget(indexes) {
  return writeTree(indexes === undefined ? {} : { 'firestore.indexes.json': indexes }, 'omega-indexes-file-');
}

/**
 * Run the check's fix with every spawn refused and recorded.
 * @param {object} t - The case
 * @param {string} targetPath - The target root
 * @param {string} projectId - The project the target names
 * @returns {Promise<{check: object, spawned: string[]}>}
 */
async function fixWithSpawnsRefused(t, targetPath, projectId) {
  const spawned = refuseSpawns(t);
  const check = new FirestoreIndexesFileTest({ main: { projectId, argv: {}, firebaseProjectPath: targetPath } });
  await check.fix();
  return { check, spawned };
}

const readIndexes = (targetPath) => JSON.parse(jetpack.read(path.join(targetPath, 'firestore.indexes.json')));

describe('the firestore indexes file check is local-only', () => {
  test('a live project with no file seeds the template and pulls nothing', async (t) => {
    const targetPath = seedTarget();

    const { check, spawned } = await fixWithSpawnsRefused(t, targetPath, 'real-brand');

    assert.deepStrictEqual(spawned, [], 'no live index pull may spawn');
    assert.deepStrictEqual(readIndexes(targetPath), TEMPLATE_INDEXES, 'the template\'s empty shape is seeded');
    assert.strictEqual(await check.run(), true, 'the check passes once healed');
  });

  test('a poisoned file is replaced by the template on a live project', async (t) => {
    const targetPath = seedTarget('Error 403: Caller is missing permission');

    const { spawned } = await fixWithSpawnsRefused(t, targetPath, 'real-brand');

    assert.deepStrictEqual(spawned, [], 'no live index pull may spawn');
    assert.deepStrictEqual(readIndexes(targetPath), TEMPLATE_INDEXES, 'the poisoned file is replaced by the template');
  });

  test('a poisoned file is named once across the check and its fix, as the checks run them', async (t) => {
    const targetPath = seedTarget('Error 403: Caller is missing permission');
    const check = new FirestoreIndexesFileTest({ main: { projectId: 'real-brand', argv: {}, firebaseProjectPath: targetPath } });
    const writes = captureWrites(t);

    assert.strictEqual(await check.run(), false, 'the check fails on the poisoned file');
    await check.fix();
    writes.stop();

    const named = writes.stdout.filter((line) => line.includes('is not valid JSON'));
    assert.strictEqual(named.length, 1, `the warning prints once:\n${writes.stdout.join('')}`);
  });

  test('an authored file is left exactly as written', async (t) => {
    const targetPath = seedTarget(JSON.stringify(LOCAL_INDEXES, null, 2));

    const { spawned } = await fixWithSpawnsRefused(t, targetPath, 'real-brand');

    assert.deepStrictEqual(spawned, [], 'nothing spawns');
    assert.deepStrictEqual(readIndexes(targetPath), LOCAL_INDEXES, 'the brand\'s file stays as authored');
  });
});
