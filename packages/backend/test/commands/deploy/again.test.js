/**
 * Test: `omega deploy --direct` on a project whose events Google is still setting up. It
 * refuses each function that reacts to one for some minutes, so the deploy waits and runs
 * the same command again, and stops at once on any other failure.
 * The verb runs whole, over a stand-in `firebase` that prints what the real one does.
 */
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { PROJECT, targetDir, runDeploy } = require('../../lib/_deploy-lane.js');
const { NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

// The functions of a backend that react to an event, one of them the brand's own
const EVENT_FUNCTIONS = [
  'omega_authOnCreate', 'omega_authOnDelete', 'omega_usersSignupOnWrite', 'omega_paymentsWebhookOnWrite', 'omega_paymentsDisputeOnWrite',
  'omega_notificationsOnWrite', 'itemsOnWrite',
];

const WAITS = /Trying again in 1 minute/;
const LAST_WORDS = 'There was an error deploying functions';

// The Firebase CLI's own colors: a deploy starts it with them on
const color = (open, close) => (words) => `\x1b[${open}m${words}\x1b[${close}m`;
const [bold, underline, red, yellow] = [color(1, 22), color(4, 24), color(31, 39), color(33, 39)];
const WARNING = yellow(bold('⚠  functions:'));

/** What the Firebase CLI prints as Google refuses a function for Eventarc's sake. */
function refusedForEvents(id) {
  const name = `projects/${PROJECT}/locations/us-central1/functions/${id}`;
  return [
    `${WARNING} Request to https://cloudfunctions.googleapis.com/v2/projects/${PROJECT}/locations/us-central1/functions?functionId=${id} had HTTP Error: 400, `
      + `Validation failed for trigger projects/${PROJECT}/locations/us-central1/triggers/${id.toLowerCase().replace('_', '-')}-123456: Invalid resource state for "": `
      + 'Permission denied while using the Eventarc Service Agent. If you recently started to use Eventarc, it may take a few minutes before all necessary permissions '
      + 'are propagated to the Service Agent. Otherwise, verify that it has Eventarc Service Agent role.',
    `${WARNING} Since this is your first time using 2nd gen functions, we need a little bit longer to finish setting everything up. Retry the deployment in a few minutes.`,
    `${WARNING}  failed to create function ${name}`,
    `Failed to create function ${name}`,
  ];
}

/** What it prints for one whose code does not start: Google's words alone, which name the service it runs as. */
const brokenCode = (id) => [`Could not create or update Cloud Run service ${id.toLowerCase().replace('_', '-')}, Container Healthcheck failed. The user-provided container failed to start.`];

/** The whole output of a deploy that could not make `functions`, each for what `reasonOf` prints. */
const failedDeploy = (functions, reasonOf = refusedForEvents) => [
  ...functions.flatMap((id) => reasonOf(id)),
  '',
  'Functions deploy had errors with the following functions:',
  ...functions.map((id) => `\t${id}(us-central1)`),
  '',
  `${red(bold('Error:'))} ${underline(LAST_WORDS)}:`,
  ...functions.map((id) => `- ${bold('Error')} Failed to create function ${id} in region us-central1`),
  '',
].join('\n');

/**
 * Run the deploy with a `firebase deploy` that prints `output` and fails its first `failures` times.
 * @param {object} t - The case
 * @param {{ output: string, failures?: number, waits?: string }} upload - `waits`: `at once` takes a wait's length away
 * @returns {{ lines: string[], ended: Promise<{ code: number, tries: string[], log: string }> }} The printed lines so far, and
 *   at the end the exit code, the words of each `firebase deploy` run and all that they printed
 */
function deploy(t, { output, failures = Infinity, waits = 'at once' }) {
  const { dir } = targetDir({ project: true });
  const said = path.join(mkTmp('omega-deploy-said-'), 'output.txt');
  fs.writeFileSync(said, output);
  const lines = captureConsole(t, ['log', 'warn', 'error']);

  if (waits === 'at once') {
    const { setTimeout: realTimeout } = globalThis;
    // The minute alone: once the deploy said that it waits, until it says something else
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => realTimeout(fn, ms >= 1000 && WAITS.test(lines.at(-1)) ? 0 : ms, ...args));
  }

  const upload = `echo "$*" >> tries\n[ "$(wc -l < tries)" -le ${Number.isFinite(failures) ? failures : 1000} ] || exit 0\ncat '${said}'\nexit 1`;
  const codeOf = runDeploy(t, dir, { direct: true }, { upload }).then(({ exitCode = 0 }) => exitCode, ({ exitCode = 1 }) => exitCode);

  return {
    lines,
    ended: codeOf.then((code) => ({
      code,
      tries: fs.readFileSync(path.join(dir, 'tries'), 'utf8').trim().split('\n'),
      log: fs.readFileSync(path.join(dir, 'logs', 'deploy.log'), 'utf8'),
    })),
  };
}

describe('omega deploy --direct while Google sets up a project\'s events', { skip: NO_RECORDED_TOOLS }, () => {
  test('every-function-that-failed-was-refused-for-its-events: the same command runs again, ends well, and one line says why it waited', async (t) => {
    const { lines, ended } = deploy(t, { output: failedDeploy(EVENT_FUNCTIONS), failures: 1 });

    const { code, tries } = await ended;

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(tries, ['deploy', 'deploy']);
    const [said, ...more] = lines.filter((line) => WAITS.test(line)).map(stripVTControlCharacters);
    assert.ok(said.trimEnd().endsWith('Google is still setting up this project\'s events. Trying again in 1 minute (2 of 10). What is live stays live.'), said);
    assert.deepStrictEqual(more, []);
  });

  test('one-function-beside-them-failed-for-another-reason: the deploy ends at once', async (t) => {
    const [broken, ...others] = EVENT_FUNCTIONS;
    const { lines, ended } = deploy(t, { output: failedDeploy([broken, ...others], (id) => (id === broken ? brokenCode(id) : refusedForEvents(id))) });

    const { code, tries } = await ended;

    assert.strictEqual(code, 1);
    assert.deepStrictEqual(tries, ['deploy']);
    assert.deepStrictEqual(lines.filter((line) => WAITS.test(line)), []);
  });

  test('google-never-takes-them: ten tries, then the failure with the last words of Firebase', async (t) => {
    const { lines, ended } = deploy(t, { output: failedDeploy(EVENT_FUNCTIONS) });

    const { code, tries, log } = await ended;

    assert.strictEqual(code, 1);
    assert.strictEqual(tries.length, 10);
    assert.match(lines.filter((line) => WAITS.test(line)).at(-1), /\(10 of 10\)/, 'nothing says it tries once more');
    assert.strictEqual(log.split(LAST_WORDS).length - 1, 10, 'what Firebase said of the last try is printed too');
  });

  test('a-stop-during-the-wait: no further try starts', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, async (t) => {
    const { lines, ended } = deploy(t, { output: failedDeploy(EVENT_FUNCTIONS), waits: 'a minute' });
    await t.waitFor(() => assert.ok(lines.some((line) => WAITS.test(line)), lines.join('\n')), { timeout: SPAWN_TIMEOUT, interval: 50 });

    process.kill(process.pid, 'SIGTERM');
    const { code, tries } = await ended;

    assert.strictEqual(code, 143);
    assert.deepStrictEqual(tries, ['deploy']);
  });
});
