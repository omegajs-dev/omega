// The self-hosted signer's job guard: the hook the runner runs before a job's
// first step, and the three files the runner install writes beside the runner
// so it has an allow list to read.

// The hook is run here the way the runner runs it (a node process with the
// job's environment and nothing else), because the EXIT CODE is the whole
// mechanism: nonzero and the job dies with the script's output, before the
// checkout, before npm, before signtool ever sees the token.

// Nothing in this file touches a real box: every write goes to a scratch home
// under the OS temp dir, and no verb of `commands/runner.js` is called at all.

const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { spawnSync } = require('child_process');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const guard = require('../../../../dist/utils/runner-job-guard.js');
const hook  = require('../../../../dist/runner/job-started.js');
const { ensureRunnerDirEnv } = require('../../../../dist/utils/runner-env.js');

const scratchHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'omega-job-guard-'));

// One job, as the runner delivers it: the three names the hook reads, and no
// inherited GITHUB_* (a run of this suite inside a job carries its own).
function runHook(hookPath, job) {
  return spawnSync(process.execPath, [hookPath], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '', ...job },
    encoding: 'utf8',
  });
}

describe('runner job guard: the box refuses any job that is not a trusted dispatch', () => {
  const step = steps();

  test('a dispatch from a listed repo by a listed actor is allowed, and every other job is refused with one line naming the check and the value', step(() => {
    const home = scratchHome();
    const { hook: hookPath } = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    // The passing case, on the ONE trusted event.
    const ok = runHook(hookPath, { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'ianwieds' });
    assert.strictEqual(ok.status, 0);
    assert.strictEqual(ok.stdout.trim(), 'Allowing this job: workflow_dispatch on Omega-JS-Stack/omega-omega by ianwieds.');

    // Each failing check: nonzero, and ONE line carrying the env name that
    // failed and the value seen.
    const cases = [
      [{ GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'ianwieds' }, 'GITHUB_EVENT_NAME', 'pull_request'],
      [{ GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'ianwieds' }, 'GITHUB_EVENT_NAME', 'repository_dispatch'],
      [{ GITHUB_EVENT_NAME: 'push', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'ianwieds' }, 'GITHUB_EVENT_NAME', 'push'],
      [{ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'someone-else/their-app', GITHUB_ACTOR: 'ianwieds' }, 'GITHUB_REPOSITORY', 'someone-else/their-app'],
      [{ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'mallory' }, 'GITHUB_ACTOR', 'mallory'],
    ];

    for (const [job, name, value] of cases) {
      const refused = runHook(hookPath, job);
      assert.strictEqual(refused.status, 1);
      assert.strictEqual(refused.stdout.trim().split('\n').length, 1);
      assert.ok(refused.stdout.includes(name), `expected ${JSON.stringify(refused.stdout)} to include ${JSON.stringify(name)}`);
      assert.ok(refused.stdout.includes(value), `expected ${JSON.stringify(refused.stdout)} to include ${JSON.stringify(value)}`);
    }

    fs.rmSync(home, { recursive: true, force: true });
  }));

  test('a job with no environment at all is refused, and so is one whose allow list is missing', step(() => {
    const home = scratchHome();
    const { hook: hookPath, repos } = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    // The runner always sets these; a hook run without them is a hook run
    // that cannot answer the question, which is a refusal.
    assert.strictEqual(runHook(hookPath, {}).status, 1);

    // An allow list that is not there allows nothing: the guard never opens
    // the box up by failing to read its own configuration.
    fs.rmSync(repos, { force: true });
    const refused = runHook(hookPath, { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'Omega-JS-Stack/omega-omega', GITHUB_ACTOR: 'ianwieds' });
    assert.strictEqual(refused.status, 1);
    assert.ok(refused.stdout.includes('allowed-repos.txt'), `expected ${JSON.stringify(refused.stdout)} to include ${JSON.stringify('allowed-repos.txt')}`);

    fs.rmSync(home, { recursive: true, force: true });
  }));

  test('the allow list reads `owner/*` and single repos alike, case-insensitively, and comments and blanks are not entries', step(() => {
    const lists = { repos: ['Omega-JS-Stack/*', 'other-org/one-app'], actors: ['ianwieds'], reposFile: 'allowed-repos.txt', actorsFile: 'allowed-actors.txt' };
    const dispatch = (repository) => hook.checkJob({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: repository, GITHUB_ACTOR: 'IanWieds' }, lists).allowed;

    assert.strictEqual(dispatch('omega-js-stack/anything'), true);
    assert.strictEqual(dispatch('other-org/one-app'), true);
    assert.strictEqual(dispatch('other-org/another-app'), false);
    // `owner/*` is one owner, never a prefix of another owner's name.
    assert.strictEqual(dispatch('Omega-JS-Stack-evil/app'), false);

    const home = scratchHome();
    const file = path.join(home, 'allowed-repos.txt');
    fs.writeFileSync(file, '# a comment\n\n  Omega-JS-Stack/omega-omega  # trailing\n');
    assert.deepStrictEqual(hook.readList(file), ['Omega-JS-Stack/omega-omega']);

    fs.rmSync(home, { recursive: true, force: true });
  }));

  test('the setup writes the hook and both allow lists beside the runner, and rerunning writes the same bytes', step(() => {
    const home = scratchHome();
    const first = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    assert.strictEqual(first.hook, path.join(home, 'job-started.js'));
    assert.strictEqual(first.repos, path.join(home, 'allowed-repos.txt'));
    assert.strictEqual(first.actors, path.join(home, 'allowed-actors.txt'));
    assert.deepStrictEqual(first.added.repos, ['Omega-JS-Stack/*']);
    assert.deepStrictEqual(first.added.actors, ['ianwieds']);

    // The hook on the box is this package's file, so a framework update
    // reaches the box on its next install or start.
    assert.strictEqual(fs.readFileSync(first.hook, 'utf8'), fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'dist', 'runner', 'job-started.js'), 'utf8'));

    const bytes = () => [first.hook, first.repos, first.actors].map((file) => fs.readFileSync(file, 'utf8'));
    const before = bytes();
    const again = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });
    assert.deepStrictEqual(again.added, { repos: [], actors: [] });
    assert.deepStrictEqual(bytes(), before);

    // A second org registered later gets its line; the first one is not
    // duplicated and the file the operator reads keeps its header.
    const third = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack', 'ITW-Creative-Works'], actor: 'ianwieds' });
    assert.deepStrictEqual(third.added.repos, ['ITW-Creative-Works/*']);
    assert.deepStrictEqual(hook.readList(third.repos), ['Omega-JS-Stack/*', 'ITW-Creative-Works/*']);
    assert.strictEqual(fs.readFileSync(third.repos, 'utf8').startsWith('# The repositories this box will sign for'), true);

    fs.rmSync(home, { recursive: true, force: true });
  }));

  test('an allow list narrowed by hand is never widened back by a later setup', step(() => {
    const home = scratchHome();
    const { repos } = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    // The operator narrows the org wildcard to the one repo that signs.
    fs.writeFileSync(repos, '# mine\nOmega-JS-Stack/omega-omega\n');
    const again = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    assert.deepStrictEqual(again.added.repos, []);
    assert.deepStrictEqual(hook.readList(repos), ['Omega-JS-Stack/omega-omega']);

    fs.rmSync(home, { recursive: true, force: true });
  }));

  test("the hook path reaches the listener through the runner dir's own .env, beside HOME", step(() => {
    const home = scratchHome();
    const runnerDir = path.join(home, 'actions-runner-omega-js-stack');
    const { hook: hookPath } = guard.ensureRunnerJobGuard(home, { orgs: ['Omega-JS-Stack'], actor: 'ianwieds' });

    // The file GitHub documents for runner env, which the listener reads at
    // startup and applies to every job: the same one the private HOME
    // travels in, written once for both.
    const file = ensureRunnerDirEnv(runnerDir, { HOME: path.join(home, 'home'), ACTIONS_RUNNER_HOOK_JOB_STARTED: hookPath });
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);

    assert.ok(lines.includes(`ACTIONS_RUNNER_HOOK_JOB_STARTED=${hookPath}`), `expected ${JSON.stringify(lines)} to include ${JSON.stringify(`ACTIONS_RUNNER_HOOK_JOB_STARTED=${hookPath}`)}`);
    assert.ok(lines.includes(`HOME=${path.join(home, 'home')}`), `expected ${JSON.stringify(lines)} to include ${JSON.stringify(`HOME=${path.join(home, 'home')}`)}`);
    // Bare, never quoted: the listener takes the rest of the line verbatim.
    assert.ok(!fs.readFileSync(file, 'utf8').includes('"'), `expected ${JSON.stringify(fs.readFileSync(file, 'utf8'))} not to include ${JSON.stringify('"')}`);

    fs.rmSync(home, { recursive: true, force: true });
  }));
});
