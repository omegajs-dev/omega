/**
 * Test: what `omega logs:read` asks Google's logs for. A v2 function's lines are kept under
 * the Cloud Run service it runs as, whose name is the function's in Google's own spelling.
 * The verb runs whole, over a stand-in `gcloud` on its PATH that notes what it was asked.
 * A project that lives on this computer alone has no logs there, so nothing is asked for it.
 */
const assert = require('node:assert/strict');
const LogsCommand = require('../../../dist/cli/commands/logs.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const { describe, test, writeTree, captureConsole } = require('@omega.js/backend/test');

/**
 * One run of the verb in a target whose `.firebaserc` alone names its project, or in one
 * nothing names a project for: what `gcloud` was asked, what the verb printed, and its exit code.
 */
async function readLogs(t, { argv, project } = {}) {
  const lines = captureConsole(t);
  const { env, calls } = recordTools({ gcloud: { 'logging read': { stdout: '[]' } } });
  delete env.GCLOUD_PROJECT;
  const firebaseProjectPath = writeTree({
    ...(project && { '.firebaserc': JSON.stringify({ projects: { default: project } }) }),
    'package.json': '{}',
  }, 'omega-logs-');

  const code = await new LogsCommand({ firebaseProjectPath, argv: { _: ['logs:read'], ...argv }, options: {}, env }).execute();

  return { calls: calls(), printed: lines.join('\n'), code };
}

/** The filter one run of the verb hands `gcloud`. */
async function filterOf(t, argv) {
  const { calls: [{ args }] } = await readLogs(t, { argv, project: 'acme-logs' });

  return args[2];
}

describe('logs:read asks for the lines of v2 functions', { skip: NO_RECORDED_TOOLS }, () => {
  test('--fn asks for the one function by the service it runs as', async (t) => {
    const filter = await filterOf(t, { fn: 'omega_api' });

    assert.match(filter, /resource\.type="cloud_run_revision"/);
    assert.match(filter, /resource\.labels\.service_name="omega-api"/);
  });

  test('with no --fn every function is asked for', async (t) => {
    const filter = await filterOf(t, {});

    assert.match(filter, /resource\.type="cloud_run_revision"/);
    assert.doesNotMatch(filter, /service_name/, 'no one service is named');
  });

  test('--search looks in a plain line and in the message of a structured one', async (t) => {
    const filter = await filterOf(t, { search: 'card declined' });
    const [plain, structured] = ['textPayload:"card declined"', 'jsonPayload.message:"card declined"'];

    assert.ok([`${plain} OR ${structured}`, `${structured} OR ${plain}`].some((either) => filter.includes(either)), filter);
  });
});

describe('logs:read in a target with no project at Google', { skip: NO_RECORDED_TOOLS }, () => {
  for (const [what, project, named] of [
    ['one that lives on this computer alone', 'demo-acme', 'demo-acme'],
    ['none named anywhere', undefined, 'demo-project'],
  ]) {
    test(`${what}: Google is asked nothing, and the verb ends with 1, and says which project it is and where one is set`, async (t) => {
      const { calls, printed, code } = await readLogs(t, { project });

      assert.deepStrictEqual([calls, code], [[], 1]);
      assert.ok(printed.includes(named), printed);
      // Strongest first, as the project is looked up
      assert.match(printed, /cloud\.config\.projectId.*service-account\.json.*\.firebaserc.*GCLOUD_PROJECT/);
    });
  }
});
