/**
 * v1-functions: the check a functions deploy opens with. Google refuses to move a
 * function from Cloud Functions v1 to v2 under its own name, and says so only once
 * the code is uploaded and the database rules are live. So the deploy asks first,
 * and stops on a v1 function it would write over with the command that deletes it.
 * omega never deletes one itself.
 */
const path = require('path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { assertEnded } = require('@omega.js/devkit/start-program');
const { loadJSON } = require('../commands/setup-tests/helpers.js');
const { spawnShell } = require('./spawn-shell');
const { STAGED_DIR } = require('./stage-functions');

const LIST_COMMAND = 'firebase functions:list --json';

// The Firebase CLI's name for a codebase firebase.json leaves unnamed
const DEFAULT_CODEBASE = 'default';

// Every function of omega's own
const OMEGA_FUNCTION = /^omega_/;

// A function the target's entry registers, at the start of its line, so a commented one is none
const REGISTERED_FUNCTION = /^[ \t]*omega\.functions\.([\w$]+)\s*=(?!=)/gm;

/**
 * The names the target's `src/index.js` registers as `omega.functions.<name>`.
 *
 * @param {string} projectDir - The target root.
 * @returns {string[]}
 */
function registeredFunctions(projectDir) {
  const entry = jetpack.read(path.join(projectDir, 'src', 'index.js')) || '';

  return [...entry.matchAll(REGISTERED_FUNCTION)].map(([, name]) => name);
}

/**
 * The test of whether a deploy writes a function of the target. `--only` is read as the
 * Firebase CLI reads it: `functions:<name>`, `functions:<codebase>` or both, and a name takes
 * the functions of its group too (`functions:shop` takes `shop-cart`). None writes them all.
 *
 * @param {string} projectDir - The target root.
 * @param {string} [only] - The deploy's `--only`.
 * @returns {function(string): boolean} Asked with a function's id.
 */
function writtenBy(projectDir, only) {
  const selectors = String(only || '').split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('functions:'))
    .map((part) => part.split(':').slice(1));
  if (selectors.length === 0) return () => true;

  const entries = [].concat(loadJSON(path.join(projectDir, 'firebase.json')).functions || []);
  const codebaseOf = (entry) => entry?.codebase || DEFAULT_CODEBASE;
  const codebases = entries.map(codebaseOf);
  const ours = codebaseOf(entries.find((entry) => entry.source === STAGED_DIR));

  const names = selectors
    // A lone word is a codebase when one has that name, else a function of the default one
    .map(([first, name]) => (name || codebases.includes(first) ? [first, name] : [DEFAULT_CODEBASE, first]))
    .filter(([codebase]) => codebase === ours)
    .map(([, name]) => name?.replaceAll('.', '-'));

  return (id) => names.some((name) => !name || id === name || id.startsWith(`${name}-`));
}

/**
 * Every function deployed on the project, as the Firebase CLI lists them.
 *
 * @param {object} options - As refuseV1Functions takes them.
 * @returns {Promise<Array<{ id: string, platform: string }>>}
 * @throws {Error} stopError's for a stop, else the CLI's own reason.
 */
async function deployedFunctions({ projectDir, env, stop }) {
  const { child, closed } = spawnShell(LIST_COMMAND, {
    cwd: projectDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ownGroup: true,
    stop,
  });
  let printed = '';
  child.stdout.on('data', (data) => { printed += data; });
  // Read, so a chatty CLI never waits on a full pipe
  child.stderr.resume();
  const end = await closed;

  // The CLI answers its own failure in the JSON too, with exit 1
  if (end.stopped === null && printed.trim()) {
    const { result, error } = JSON.parse(printed);
    if (error) throw new Error(error);
    return result;
  }

  assertEnded(LIST_COMMAND, end);
  throw new Error('the Firebase CLI printed no list');
}

/**
 * Whether a functions deploy must stop: it would write over v1 functions, under omega's own
 * names or the ones the target registers. Any other name may stay beside them. A list that
 * cannot be read costs one line, and the deploy goes on: Google refuses the move itself.
 * @param {object} options - `projectDir`, the target root, and:
 * @param {string} options.projectId - The project of the target's `.firebaserc`.
 * @param {string} [options.only] - The deploy's `--only`, as writtenBy reads it.
 * @param {object} [options.env] - The environment the Firebase CLI runs in (default: process.env).
 * @param {object} [options.stop] - The deploy's hearStop.
 * @returns {Promise<boolean>} True when the deploy must stop, its message printed.
 * @throws {Error} When the deploy was asked to stop meanwhile.
 */
async function refuseV1Functions({ projectDir, projectId, only, env = process.env, stop = null }) {
  let deployed;
  try {
    deployed = await deployedFunctions({ projectDir, env, stop });
  } catch (error) {
    if (error.stopped) throw error;
    console.log(chalk.gray(`  Could not look for v1 functions (${error.message.trim().split('\n')[0]}): the deploy goes on`));
    return false;
  }

  const ours = registeredFunctions(projectDir);
  const isWritten = writtenBy(projectDir, only);
  const names = [...new Set(deployed
    .filter(({ id, platform }) => platform === 'gcfv1' && (OMEGA_FUNCTION.test(id) || ours.includes(id)) && isWritten(id))
    .map(({ id }) => id))];
  if (names.length === 0) return false;

  console.log(chalk.yellow(`\n⊘ omega deploy: ${names.length} functions of this project still run on Cloud Functions v1, and Google does not move a function to v2 under its own name.`));
  console.log('  Delete them, then run the whole deploy again. Until it ends, the project has no API and no sign-up.\n');
  console.log(`  firebase functions:delete ${names.join(' ')} --project ${projectId}`);
  return true;
}

module.exports = { refuseV1Functions };
