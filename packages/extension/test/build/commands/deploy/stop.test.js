// Build-layer test for `omega deploy --direct` asked to stop: the real verb in a
// process of its own over a staged target, whose `omega build` is a stand-in that
// ends in the REAL publish task, as the gulp build does. The `gh` and `npx` it finds
// are stand-ins too, so no release and no store is reached.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, start, verbEnv, writeLinkedTree, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/extension/test');

const { peerDependencies } = require('../../../../package.json');

const EXTENSION = path.join(__dirname, '..', '..', '..', '..');
const CLI_RUN = path.join(EXTENSION, 'dist', 'cli-run.js');
const TASK = path.join(EXTENSION, 'dist', 'gulp', 'tasks', 'publish.js');

const CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  repo: { provider: 'github', owner: 'Fixture-Org' },
  targets: { extension: { type: 'extension', listings: { chrome: { id: 'chrome-item-id', publisher: 'chrome-publisher-id' }, firefox: { id: 'extension@fixture.example.com' } } } },
}`;

// The stores this run uploads to, the two whose upload is a command, and their fixture keys.
const STORES = {
  OMEGA_BROWSER: 'chrome,firefox',
  CHROME_CLIENT_ID: 'fixture', CHROME_CLIENT_SECRET: 'fixture', CHROME_REFRESH_TOKEN: 'fixture',
  FIREFOX_API_KEY: 'fixture', FIREFOX_API_SECRET: 'fixture',
};

// The build, then the publish task: a task that failed ends the build on 1, as gulp does.
// It goes no further unless both uploaders are the stand-ins: a real one would reach a store.
const BUILD = `#!/usr/bin/env node
const fs = require('node:fs');
for (const tool of ['gh', 'npx']) {
  const found = require('node:child_process').execFileSync('sh', ['-c', 'command -v ' + tool], { encoding: 'utf8' }).trim();
  if (!found.startsWith(process.env.TARGET)) throw new Error('the real ' + tool + ' is first on PATH: ' + found);
}
const publish = () => require(${JSON.stringify(TASK)})((error) => { if (error) console.error(error.message); process.exit(error ? 1 : 0); });
if (process.env.HOLDS !== 'build') return publish();
fs.writeFileSync('held-build', '');
const held = setInterval(() => { if (fs.existsSync('answer')) { clearInterval(held); publish(); } }, 50);
`;

const GH = `#!/bin/sh
echo "$*" >> "$TARGET/gh-ran"
`;

// One store's upload, by its tool's name without the version: it is done once the store answered.
const NPX = `#!/bin/sh
tool="\${1%@*}"
: > "$TARGET/held-$tool"
while [ ! -e "$TARGET/answer" ]; do sleep 0.05; done
: > "$TARGET/uploaded-$tool"
`;

const UPLOADERS = ['chrome-webstore-upload-cli', 'web-ext'];

/**
 * Start the deploy and wait until every file of `held` is there.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} holds - `build` for a build that waits for the file `answer`, `stores` for uploads that do
 * @param {string[]} held - The files that say the run is held
 * @returns {Promise<{run: object, at: function(string): string, wrote: function(string): boolean}>} The verb, a path in its target, and whether one is there
 */
async function heldDeploy(t, holds, held) {
  const dir = writeLinkedTree({
    // The peers declared, so the verb's alignment step installs nothing here
    'package.json': JSON.stringify({ name: 'fixture-extension', version: '1.0.0', private: true, dependencies: { '@omega.js/extension': '*', ...peerDependencies } }),
    'config/omega.json5': CONFIG,
    'packaged/chrome/extension.zip': 'chrome',
    'packaged/firefox/extension.zip': 'firefox',
    // npm puts this folder first on a script's PATH, ahead of its own npx
    'node_modules/.bin/omega': BUILD,
    'node_modules/.bin/gh': GH,
    'node_modules/.bin/npx': NPX,
  }, 'omega-extension-stop-', { '@omega.js/extension': EXTENSION });
  const at = (name) => path.join(dir, name);
  for (const tool of ['omega', 'gh', 'npx']) fs.chmodSync(at(`node_modules/.bin/${tool}`), 0o755);

  const env = verbEnv({ ...STORES, OMEGA_SKIP_FRESHNESS: '1', GH_TOKEN: 'fixture', HOLDS: holds, TARGET: dir });
  const run = start(process.execPath, [CLI_RUN, 'deploy', '--direct'], { cwd: dir, env, detached: true, timeout: SPAWN_TIMEOUT * 2 });
  t.after(async () => {
    // What is held leaves on its own answer, whatever group it runs in
    fs.writeFileSync(at('answer'), '');
    await run.end('SIGKILL');
  });
  const wrote = (name) => fs.existsSync(at(name));
  await t.waitFor(() => assert.ok(held.every(wrote), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { run, at, wrote };
}

describe('deploy --direct asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('during its build uploads nothing, records nothing and answers 143', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, wrote } = await heldDeploy(t, 'build', ['held-build']);

    run.child.kill('SIGTERM');
    // The build waits for the verb to say it heard the stop, so the publish task starts after it
    await t.waitFor(() => assert.match(run.output(), /A second stop ends it/), { timeout: SPAWN_TIMEOUT, interval: 50 });
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(wrote('gh-ran'), false, 'nothing went to the releases repo');
    assert.deepStrictEqual(UPLOADERS.filter((name) => wrote(`held-${name}`)), [], 'no store upload started');
    assert.strictEqual(wrote('.omega/state.json'), false, 'no deploy was recorded');
  });

  test('during its store uploads lets each finish and records the deploy', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { run, at, wrote } = await heldDeploy(t, 'stores', UPLOADERS.map((name) => `held-${name}`));

    run.child.kill('SIGTERM');
    const ended = await happensWithin(t, () => assert.ok(run.child.exitCode !== null || run.child.signalCode !== null), { timeout: 3000, interval: 100 });
    fs.writeFileSync(at('answer'), '');
    const { status } = await run.done;

    assert.strictEqual(ended, false, `the verb ended while its uploads were still going\n${run.output()}`);
    assert.deepStrictEqual(UPLOADERS.filter((name) => wrote(`uploaded-${name}`)), UPLOADERS, run.output());
    assert.strictEqual(status, 143, run.output());
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(at('.omega/state.json'), 'utf8')).deploy), ['extension']);
  });
});
