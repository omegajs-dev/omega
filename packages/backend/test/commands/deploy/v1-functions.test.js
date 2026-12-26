/**
 * Test: `omega deploy --direct` on a project that still holds functions of the first
 * generation. Google moves none of them to the second under its own name, so the deploy
 * stops before it sends anything and prints the command that deletes them.
 * The verb runs whole, over stand-in cloud tools that note how they were run.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { PROJECT, listing, targetDir, runDeploy } = require('../../lib/_deploy-lane.js');
const { NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

// A brand's entry file with one function of its own
const REGISTERS_ITEMS = `const omega = require('@omega.js/backend');

omega.initialize({});

const { https } = omega.firebase.functions;

omega.functions.items = https.onRequest((req, res) => omega.routes.run('items', { req, res }));

module.exports = omega.functions;
`;

const asks = (command) => command.startsWith('firebase functions:list');
const deploys = (command) => command.startsWith('firebase deploy');

/** Each command to delete functions the run printed: their names in order, and the project. */
const deletes = ({ output }) => [...output.matchAll(/firebase functions:delete (.+) --project (\S+)/g)]
  .map(([, names, project]) => ({ names: names.split(' ').sort(), project }));

describe('omega deploy on a project that still holds v1 functions', { skip: NO_RECORDED_TOOLS }, () => {
  test('stops-before-it-sends-anything-and-prints-the-one-command-that-deletes-them', async (t) => {
    const { dir } = targetDir({ project: true, index: REGISTERS_ITEMS });
    const list = listing({ omega_api: 'gcfv1', items: 'gcfv1', omega_cronDaily: 'gcfv2', bm_api: 'gcfv1' });

    const run = await runDeploy(t, dir, { direct: true }, { list });

    assert.strictEqual(run.exitCode, 1, run.output);
    assert.deepStrictEqual(deletes(run), [{ names: ['items', 'omega_api'], project: PROJECT }], run.output);

    assert.deepStrictEqual(run.shell.filter((command) => !asks(command)), [], 'it asked what is there and ran nothing else');
    assert.strictEqual(fs.existsSync(path.join(dir, 'dist', 'index.js')), false, 'nothing was built');
  });

  test('the-older-frameworks-functions-and-v2-ones-stop-nothing', async (t) => {
    const { dir } = targetDir({ project: true, index: REGISTERS_ITEMS });
    const list = listing({ bm_api: 'gcfv1', omega_api: 'gcfv2', items: 'gcfv2' });

    const run = await runDeploy(t, dir, { direct: true }, { list });

    assert.strictEqual(run.shell.filter(asks).length, 1, 'the project was asked');
    assert.strictEqual(run.shell.filter(deploys).length, 1, run.output);
  });

  test('a-deploy-of-one-function-goes-on-past-a-v1-function-it-would-not-write-over', async (t) => {
    const { dir } = targetDir({ project: true, index: REGISTERS_ITEMS });
    const list = listing({ omega_api: 'gcfv1', items: 'gcfv2' });

    const run = await runDeploy(t, dir, { direct: true, only: 'functions:items' }, { list });

    assert.deepStrictEqual(deletes(run), [], run.output);
    assert.strictEqual(run.shell.filter(deploys).length, 1, run.output);
  });

  // The scaffolded firebase.json calls the target's whole codebase `default`
  for (const [only, names] of [['functions:items', ['items']], ['functions:default', ['items', 'omega_api']], ['hosting,functions', ['items', 'omega_api']]]) {
    test(`a-deploy-of-${only}-stops-on-${names.join('-and-')}-of-two-v1-functions`, async (t) => {
      const { dir } = targetDir({ project: true, index: REGISTERS_ITEMS });

      const run = await runDeploy(t, dir, { direct: true, only }, { list: listing({ omega_api: 'gcfv1', items: 'gcfv1' }) });

      assert.strictEqual(run.exitCode, 1, run.output);
      assert.deepStrictEqual(deletes(run), [{ names, project: PROJECT }], run.output);
      assert.deepStrictEqual(run.shell.filter(deploys), [], 'nothing was uploaded');
    });
  }

  test('a-deploy-of-hosting-alone-asks-for-no-list', async (t) => {
    const { dir } = targetDir({ project: true });

    const run = await runDeploy(t, dir, { direct: true, only: 'hosting' }, { list: listing({ omega_api: 'gcfv1' }) });

    assert.deepStrictEqual(run.shell.filter(asks), []);
    assert.strictEqual(run.shell.filter(deploys).length, 1, run.output);
  });

  test('a-list-that-cannot-be-read-is-one-line-with-the-reason-and-the-deploy-goes-on', async (t) => {
    const { dir } = targetDir({ project: true });
    const reason = `Failed to list functions for ${PROJECT}`;

    const run = await runDeploy(t, dir, { direct: true }, { list: { status: 1, stdout: JSON.stringify({ status: 'error', error: reason }) } });

    assert.strictEqual(run.output.split('\n').filter((line) => line.includes(reason)).length, 1, run.output);
    assert.strictEqual(run.shell.filter(deploys).length, 1, run.output);
  });

  test('with-no-service-account-the-deploy-stops-and-names-omega-manage', async (t) => {
    const { dir } = targetDir({ project: true });
    fs.rmSync(path.join(dir, 'service-account.json'));

    // A stop is an exit code or an error of its own; either way the owner reads its text
    const run = await runDeploy(t, dir, { direct: true }).catch((error) => ({ output: error.message, shell: error.shell, exitCode: 1 }));

    assert.strictEqual(run.exitCode, 1, run.output);
    assert.match(run.output, /npx omega manage --service=cloud/);
    assert.deepStrictEqual(run.shell.filter(deploys), [], 'nothing was uploaded');
  });
});
