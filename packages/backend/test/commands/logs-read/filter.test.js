/**
 * Test: what `omega logs:read` asks Google's logs for. A v2 function's lines are kept under
 * the Cloud Run service it runs as, whose name is the function's in Google's own spelling.
 * The verb runs whole, over a stand-in `gcloud` on its PATH that notes what it was asked.
 */
const assert = require('node:assert/strict');
const LogsCommand = require('../../../dist/cli/commands/logs.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const { describe, test, writeTree, captureConsole } = require('@omega.js/backend/test');

/** The filter one run of the verb hands `gcloud`. */
async function filterOf(t, argv) {
  captureConsole(t);
  const { env, calls } = recordTools({ gcloud: { 'logging read': { stdout: '[]' } } });
  const firebaseProjectPath = writeTree({
    '.firebaserc': JSON.stringify({ projects: { default: 'demo-logs' } }),
    'package.json': '{}',
  }, 'omega-logs-');

  await new LogsCommand({ firebaseProjectPath, argv: { _: ['logs:read'], ...argv }, options: {}, env }).execute();
  const [{ args }] = calls();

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
