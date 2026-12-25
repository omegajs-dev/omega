/**
 * `omega deploy --direct` asked to stop around its gh-pages push: the real verb
 * over a staged target whose git hooks hold it there (test/lib/direct-deploy.js).
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { directDeploy } = require('../../lib/direct-deploy.js');

// Every git hook: the one HOLDS names says it is there, then waits for the file \`answer\`, as a slow disk or remote does,
// and refuses with the line REFUSES holds, if any.
const HOOK = `#!/bin/sh
[ "$(basename "$0")" = "$HOLDS" ] || exit 0
: > "$TARGET/holding"
while [ ! -e "$TARGET/answer" ]; do sleep 0.05; done
[ -z "$REFUSES" ] || { echo "$REFUSES" >&2; exit 1; }
`;

/**
 * Start the deploy and wait until git is held.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} holds - The hook that holds: \`post-index-change\` ahead of the push, \`pre-receive\` in it
 * @param {string} [refuses] - The line it refuses with once it is answered
 * @returns {Promise<{run: object, at: function(string): string, pushed: function(): string, records: function(): object}>} The verb, a path in
 *   its target, the branches the website repo has, and the target's deploy records
 */
async function heldDeploy(t, holds, refuses = '') {
  const { at, begin, pushed, records } = directDeploy({ 'index.html': '<h1>built</h1>\n' }, {
    files: { 'hooks/post-index-change': HOOK, 'hooks/pre-receive': HOOK },
    env: { HOLDS: holds, REFUSES: refuses },
  });
  const run = begin();
  t.after(async () => {
    // A held hook leaves on its own answer, whatever group it runs in
    fs.writeFileSync(at('answer'), '');
    await run.end('SIGKILL');
  });
  await t.waitFor(() => assert.ok(fs.existsSync(at('holding')), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });

  return { run, at, pushed, records };
}

/**
 * Ask a deploy held in its push to stop, and answer the push once the deploy has had time to end on that.
 * @param {object} t - The case
 * @param {{run: object, at: function(string): string}} deploy - From heldDeploy()
 * @returns {Promise<{ended: boolean, status: number|null}>} Whether it ended while its push was still going, and its exit code
 */
async function stopInPush(t, { run, at }) {
  run.child.kill('SIGTERM');
  const ended = await happensWithin(t, () => assert.ok(run.child.exitCode !== null || run.child.signalCode !== null), { timeout: 3000, interval: 100 });
  fs.writeFileSync(at('answer'), '');
  const { status } = await run.done;
  return { ended, status };
}

describe('omega deploy --direct asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('ahead of its push pushes nothing, records nothing and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, pushed, records } = await heldDeploy(t, 'post-index-change');

    run.child.kill('SIGTERM');
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(pushed(), '', 'the website repo has no branch');
    assert.deepStrictEqual(records(), {});
  });

  test('during its push lets the push finish, records the deploy, and starts nothing after it', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const deploy = await heldDeploy(t, 'pre-receive');
    const { run, at, pushed, records } = deploy;

    const { ended, status } = await stopInPush(t, deploy);

    assert.strictEqual(ended, false, `the verb ended while its push was still going\n${run.output()}`);
    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(pushed(), 'gh-pages', run.output());
    assert.deepStrictEqual(Object.keys(records()), ['web']);
    assert.strictEqual(fs.existsSync(at('gh-ran')), false, 'the Pages step after the push started');
  });

  test('during a push the remote then refuses says that the push failed and why, records nothing and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const deploy = await heldDeploy(t, 'pre-receive', 'no pushes on Friday');
    const { run, at, pushed, records } = deploy;

    const { status } = await stopInPush(t, deploy);

    assert.match(run.output(), /Pushing to Fixture-Org\/fixture-web#gh-pages failed: [\s\S]*no pushes on Friday/);
    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(pushed(), '', 'the website repo has no branch');
    assert.deepStrictEqual(records(), {});
    assert.strictEqual(fs.existsSync(at('gh-ran')), false, 'the Pages step after the push started');
  });
});
