/**
 * Test: `firestore:get`, `firestore:query` and `firestore:set`, each a real `omega` run on the
 * run's emulator, in a project of the case's own. A time, a place, bytes and a link to another
 * document are printed as the API's routes answer them, and `firestore:set` reads that form back.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/kinds.test.js
 */
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { describe, test, emulator, run } = require('@omega.js/backend/test');
const { backendTarget, childEnv } = require('../../lib/_backend-target.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');

const CLI_RUN = require.resolve('../../../dist/cli/run.js');
const SOUP = 'recipes/soup';

/** What the document at SOUP holds. Its own `type` is a field like the rest, whatever it says. */
const kindsOf = ({ firestore }) => ({
  type: 'firestore/timestamp/1.0',
  time: new firestore.Timestamp(1767225600, 123456000),
  place: new firestore.GeoPoint(48.25, -11.5),
  link: firestore().doc('users/user-1'),
  steps: [{ photo: Buffer.from([0, 255, 7]) }],
});
const SHOWN = {
  type: 'firestore/timestamp/1.0',
  time: { type: 'firestore/timestamp/1.0', seconds: 1767225600, nanoseconds: 123456000 },
  place: { type: 'firestore/geoPoint/1.0', latitude: 48.25, longitude: -11.5 },
  link: { type: 'firestore/documentReference/1.0', referencePath: 'users/user-1' },
  steps: [{ photo: { type: 'firestore/bytes/1.0', bytes: 'AP8H' } }],
};

/**
 * A project of the case's own with the document at SOUP, and a backend target of it.
 * @returns {Promise<object>} `read` and `all` of ownFirestore, and `omega(args, code)`, which runs one command
 *   line in the target, checks that it ends with `code`, 0 by default, and answers its `output` and the JSON
 *   it `printed`, if any
 */
async function project() {
  const own = await ownFirestore();
  await own.admin.firestore().doc(SOUP).set(kindsOf(own.admin));

  const { config } = await emulator();
  const dir = backendTarget({
    'config/omega.json5': JSON.stringify({ brand: { id: 'firestore-kinds' }, cloud: { config: { projectId: own.projectId } }, targets: { backend: { type: 'backend' } } }),
  });
  const env = childEnv({ OMEGA_FIRESTORE_PORT: String(config.emulatorPorts.firestore), NO_COLOR: '1' });

  const omega = (args, code = 0) => {
    const { status, stdout, output } = run(process.execPath, [CLI_RUN, ...args, '--raw'], { cwd: dir, env });
    assert.strictEqual(status, code, output);
    const json = stdout.split('\n').find((line) => /^\[?\{"/.test(line));

    return { output, printed: json && JSON.parse(json) };
  };

  return { ...own, omega };
}

describe('A document with kinds that JSON has no word for, on the command line', () => {
  test('is printed as the routes answer it, and written back from what was printed each field is the kind it was', async () => {
    const { omega, read } = await project();

    const { printed } = omega(['firestore:get', SOUP]);
    assert.deepStrictEqual(printed.data, SHOWN);
    assert.deepStrictEqual(omega(['firestore:query', 'recipes']).printed.map(({ data }) => data), [SHOWN]);

    // Beside the first, so a write that never came shows
    const written = omega(['firestore:set', 'recipes/stew', JSON.stringify(printed.data)]);
    assert.deepStrictEqual(written.printed, SHOWN, 'it prints what it was given');

    const [soup, stew] = [await read(SOUP), await read('recipes/stew')];
    // By name: a link holds its whole Firestore client, and a diff of two such takes gigabytes
    const others = Object.keys({ ...soup, ...stew }).filter((field) => !isDeepStrictEqual(stew[field], soup[field]));
    assert.deepStrictEqual(others, [], 'the fields that are another kind now');
  });

  test('is not written when a kind cannot be read, which is named with its field, nor from JSON that is no document', async () => {
    const { omega, all } = await project();

    const { output } = omega(['firestore:set', 'recipes/stew', '{"title":"Stew","kitchen":{"opened":{"type":"firestore/timestamp/1.0","seconds":"soon"}}}'], 1);
    assert.match(output, /Unreadable firestore\/timestamp\/1\.0 at kitchen\.opened/);
    omega(['firestore:set', 'recipes/stew', '["Stew"]'], 1);

    assert.deepStrictEqual([...(await all()).keys()], [SOUP]);
  });
});
