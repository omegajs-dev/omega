/**
 * dispatchAndFollow: the end every deploy verb shares. The real dispatch, record
 * and follower run over a scripted GitHub and a brand folder of the case's own,
 * so no case reaches the network or waits.
 */
const { describe, test, runOk, ownEnv, writeTree } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { dispatchAndFollow } = require('../../../src/deploy-dispatch.js');
const { readDeployRecord } = require('../../../src/deploy-record.js');

const PUSHED = 'd09a5882bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OTHER = 'cf6718cdaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const RUNS_PAGE = 'https://github.com/acme/acme-omega/actions/workflows/web-build.yml';
const RUN_PAGE = 'https://github.com/acme/acme-omega/actions/runs/7';

const CONFIG = "{ brand: { id: 'acme', name: 'Acme' }, repo: { owner: 'acme' }, targets: { web: { type: 'web' }, admin: { type: 'web' } } }";

/** A brand with two web targets. */
function brandRoot() {
  return writeTree({
    'config/omega.json5': CONFIG,
    'package.json': '{ "name": "acme", "private": true, "workspaces": ["targets/*"] }',
    'targets/web/package.json': '{ "name": "acme-web" }',
    'targets/admin/package.json': '{ "name": "acme-admin" }',
  }, 'omega-dispatch-');
}

/**
 * GitHub as one deploy sees it: the dispatch starts run 7, listed beside an older
 * run that failed, and the run is over at its first look.
 * @param {{ conclusion?: string, headSha?: string, accepts?: number }} [options] - How run 7 ends, the sha it builds,
 *   and the status the dispatch is answered with
 * @returns {{ fetchFn: Function, dispatches: object[] }} The fetch, and the body of each dispatch it took
 */
function scriptedGitHub({ conclusion = 'success', headSha = PUSHED, accepts = 204 } = {}) {
  const dispatches = [];
  let run = null;

  const fetchFn = async (url, { method = 'GET', body } = {}) => {
    const route = String(url).replace('https://api.github.com/repos/acme/acme-omega', '');
    if (method === 'POST' && route === '/actions/workflows/web-build.yml/dispatches') {
      dispatches.push(JSON.parse(body));
      run = { id: 7, status: 'completed', conclusion, head_sha: headSha, created_at: new Date().toISOString(), html_url: RUN_PAGE };
      return accepts === 204 ? new Response(null, { status: 204 }) : Response.json({ message: 'Refused' }, { status: accepts });
    }
    if (route.startsWith('/actions/workflows/web-build.yml/runs')) {
      const older = { ...run, id: 6, conclusion: 'failure', created_at: '2020-01-01T00:00:00Z' };
      return Response.json({ workflow_runs: [older, run] });
    }
    if (route === '/actions/workflows/web-build.yml') return Response.json({ id: 1 });
    if (route.startsWith('/git/ref/heads/')) return Response.json({ object: { sha: PUSHED } });
    if (route === '/actions/runs/7') return Response.json(run);
    if (route.startsWith('/actions/runs/7/jobs')) return Response.json({ jobs: [] });
    throw new Error(`GitHub was asked for ${method} ${route}`);
  };

  return { fetchFn, dispatches };
}

/**
 * Dispatch one web deploy from `dir`.
 * @param {string} dir - The target's folder
 * @param {{ fetchFn: Function }} github - From scriptedGitHub()
 * @param {object} [options] - dispatchAndFollow's own, over the case's
 * @returns {{ lines: string[], done: Promise<{ dispatched: boolean, conclusion: string|null }> }} What it printed, and its answer
 */
function deploy(dir, github, options = {}) {
  const lines = [];
  const log = (line) => lines.push(String(line));
  const done = dispatchAndFollow({
    type: 'web', does: 'CI builds and publishes this deploy.', workflow: 'web-build.yml', owner: 'acme', repo: 'acme-omega',
    dir, logger: { log, warn: log }, env: ownEnv({ GH_TOKEN: 'tok' }), fetchFn: github.fetchFn, sleepFn: async () => {}, ...options,
  });
  return { lines, done };
}

describe('deploy-dispatch', () => {
  test('a dry run prints the plan in three lines, sends nothing and records nothing', async () => {
    const dir = path.join(brandRoot(), 'targets', 'web');
    const github = scriptedGitHub();

    const { lines, done } = deploy(dir, github, { dryRun: true, inputs: { platforms: 'mac' } });

    assert.deepStrictEqual(await done, { dispatched: false, conclusion: null });
    assert.deepStrictEqual(lines.slice(-3), [
      '⊘ Dry run: would send POST https://api.github.com/repos/acme/acme-omega/actions/workflows/web-build.yml/dispatches (dispatch lane, ref omega-deploy)',
      '  body: {"ref":"omega-deploy","inputs":{"platforms":"mac"}}',
      `  then watch: ${RUNS_PAGE}`,
    ]);
    assert.deepStrictEqual(github.dispatches, []);
    assert.strictEqual(readDeployRecord({ dir, target: 'web' }), null);
  });

  test('a run that ends green: the dispatch is sent, recorded and announced, and its conclusion is the answer', async () => {
    const dir = path.join(brandRoot(), 'targets', 'web');
    const github = scriptedGitHub();

    const { lines, done } = deploy(dir, github);

    assert.deepStrictEqual(await done, { dispatched: true, conclusion: 'success' });
    assert.deepStrictEqual(github.dispatches, [{ ref: 'omega-deploy' }]);
    assert.strictEqual(readDeployRecord({ dir, target: 'web' }).method, 'dispatch');
    const said = lines.indexOf('Dispatched web-build.yml (dispatch lane, ref omega-deploy): CI builds and publishes this deploy.');
    assert.ok(said > -1, lines.join('\n'));
    assert.strictEqual(lines[said + 1], `Watch: ${RUNS_PAGE}`);
  });

  test('a run that ends red throws naming the run, and no deploy is recorded until one ends green', async () => {
    const dir = path.join(brandRoot(), 'targets', 'web');

    await assert.rejects(deploy(dir, scriptedGitHub({ conclusion: 'failure' })).done, (error) => error.message.includes(RUN_PAGE));
    assert.strictEqual(readDeployRecord({ dir, target: 'web' }), null, 'GitHub took it, and nothing is live');

    await deploy(dir, scriptedGitHub()).done;
    assert.strictEqual(readDeployRecord({ dir, target: 'web' }).method, 'dispatch');
  });

  test('a run on another sha than the one this deploy pushed throws naming both', async () => {
    const root = brandRoot();
    runOk('git', ['init', '-q', '-b', 'main'], { cwd: root });

    const { done } = deploy(path.join(root, 'targets', 'web'), scriptedGitHub({ headSha: OTHER }), { snapshot: PUSHED });

    await assert.rejects(done, (error) => error.message.includes(OTHER.slice(0, 7)) && error.message.includes(PUSHED.slice(0, 7)));
  });

  test('the record is under the target\'s own name in a brand, and under its type for a target used alone', async () => {
    const root = brandRoot();
    await deploy(path.join(root, 'targets', 'admin'), scriptedGitHub()).done;
    const alone = writeTree({ 'config/omega.json5': "{ brand: { id: 'acme', name: 'Acme' }, repo: { owner: 'acme' }, targets: { web: { type: 'web' } } }", 'package.json': '{ "name": "lone-site" }' }, 'omega-dispatch-alone-');
    await deploy(alone, scriptedGitHub()).done;

    assert.strictEqual(readDeployRecord({ dir: root, target: 'admin' }).method, 'dispatch');
    assert.strictEqual(readDeployRecord({ dir: root, target: 'web' }), null);
    assert.strictEqual(readDeployRecord({ dir: alone, target: 'web' }).method, 'dispatch');
  });

  test('a dispatch GitHub refuses throws, and nothing is recorded', async () => {
    const dir = path.join(brandRoot(), 'targets', 'web');

    await assert.rejects(deploy(dir, scriptedGitHub({ accepts: 403 })).done, { message: /403/ });

    assert.strictEqual(readDeployRecord({ dir, target: 'web' }), null);
  });
});
