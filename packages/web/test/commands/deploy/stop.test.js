/**
 * `omega deploy --direct` asked to stop around its gh-pages push: the real verb
 * in a process of its own over a staged target, with real git. The website repo
 * is a bare one in the target's folder, which git is told to use for every
 * github.com address, and it may speak no protocol but `file`. The build and
 * `gh` are stand-ins on PATH, so nothing leaves this machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, runOk, verbEnv, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

const REPO = 'remote/Fixture-Org/fixture-web.git';

const CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  repo: { provider: 'github', owner: 'Fixture-Org' },
  targets: { web: { type: 'web' } },
}`;

// Every git hook: the one HOLDS names says it is there, then waits for the file \`answer\`, as a slow disk or remote does.
const HOOK = `#!/bin/sh
[ "$(basename "$0")" = "$HOLDS" ] || exit 0
: > "$TARGET/holding"
while [ ! -e "$TARGET/answer" ]; do sleep 0.05; done
`;

/**
 * Start the deploy and wait until git is held.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} holds - The hook that holds: \`pre-commit\` ahead of the push, \`pre-receive\` in it
 * @returns {Promise<{run: object, at: function(string): string, pushed: function(): string, records: function(): object}>} The verb, a path in
 *   its target, the branches the website repo has, and the target's deploy records
 */
async function heldDeploy(t, holds) {
  const dir = webTarget({
    'config/omega.json5': CONFIG,
    'node_modules/.bin/omega': '#!/bin/sh\nmkdir -p dist && echo "<h1>built</h1>" > dist/index.html\n',
    'bin/gh': '#!/bin/sh\n: > "$TARGET/gh-ran"\nexit 1\n',
    'hooks/pre-commit': HOOK,
    'hooks/pre-receive': HOOK,
  }, 'omega-deploy-stop-');
  const at = (name) => path.join(dir, name);
  for (const tool of ['node_modules/.bin/omega', 'bin/gh', 'hooks/pre-commit', 'hooks/pre-receive']) fs.chmodSync(at(tool), 0o755);
  runOk('git', ['init', '-q', '--bare', at(REPO)]);
  fs.writeFileSync(at('gitconfig'), `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[core]\n\thooksPath = ${at('hooks')}\n[url "${at('remote')}/"]\n\tinsteadOf = https://github.com/\n`);

  const env = verbEnv({
    OMEGA_SKIP_FRESHNESS: '1', GH_TOKEN: 'fixture', TARGET: dir, HOLDS: holds,
    GIT_CONFIG_GLOBAL: at('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    PATH: `${at('bin')}${path.delimiter}${process.env.PATH}`,
  }, (key) => key.startsWith('GIT_'));
  const run = start(process.execPath, [CLI_RUN, 'deploy', '--direct'], { cwd: dir, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  t.after(async () => {
    // A held hook leaves on its own answer, whatever group it runs in
    fs.writeFileSync(at('answer'), '');
    await run.end('SIGKILL');
  });
  await t.waitFor(() => assert.ok(fs.existsSync(at('holding')), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

  const state = at('.omega/state.json');
  return {
    run,
    at,
    pushed: () => runOk('git', ['branch', '--list', '--format=%(refname:short)'], { cwd: at(REPO) }).trim(),
    records: () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')).deploy || {} : {}),
  };
}

describe('omega deploy --direct asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('ahead of its push pushes nothing, records nothing and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, pushed, records } = await heldDeploy(t, 'pre-commit');

    run.child.kill('SIGTERM');
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(pushed(), '', 'the website repo has no branch');
    assert.deepStrictEqual(records(), {});
  });

  test('during its push lets the push finish, records the deploy, and starts nothing after it', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, pushed, records } = await heldDeploy(t, 'pre-receive');

    run.child.kill('SIGTERM');
    const ended = await happensWithin(t, () => assert.ok(run.child.exitCode !== null || run.child.signalCode !== null), { timeout: 3000, interval: 100 });
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(ended, false, `the verb ended while its push was still going\n${run.output()}`);
    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(pushed(), 'gh-pages', run.output());
    assert.deepStrictEqual(Object.keys(records()), ['web']);
    assert.strictEqual(fs.existsSync(at('gh-ran')), false, 'the Pages step after the push started');
  });
});
