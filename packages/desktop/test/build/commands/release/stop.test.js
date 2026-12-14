// Build-layer test for a release asked to stop, during its build and during the
// release itself: the real publish step of the pipeline in a process of its own,
// alone or under the real deploy verb, over a staged project whose `gulp` is a
// stand-in that ends in the REAL release task, as the gulp run does.
// electron-builder is a stand-in too, so nothing is packaged or uploaded.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, start, verbEnv, writeTree, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');

const DIST = path.join(__dirname, '..', '..', '..', '..', 'dist');
const file = (...parts) => JSON.stringify(path.join(DIST, ...parts));

const STUBS = `const { stubModule } = require(${JSON.stringify(require.resolve('@omega.js/desktop/test'))});`;

const PUBLISHING = `require(${file('utils', 'build-pipeline.js')}).runPipeline({ steps: [{ type: 'gulp', task: 'publish' }] })`;
const ENDING = ".then(() => console.log('published'), (error) => { console.error(error.message); process.exitCode = error.exitCode || 1; });";
const PUBLISH = `${PUBLISHING}${ENDING}`;

// The deploy verb over that step alone: the publish verb's others need this machine's signing certs, and the scaffold a real project.
const DEPLOY = `${STUBS}
stubModule(${file('commands', 'lib', 'ensure-target.js')}, { ensureTarget: async () => {} });
stubModule(${file('commands', 'publish.js')}, () => ${PUBLISHING});
require(${file('commands', 'deploy.js')})({ direct: true })${ENDING}`;

// The gulp run: its build, which is done once the file \`answer\` is there, then the release task, whose failure ends it on 1.
// A release is sent once the file \`sent\` is there.
const GULP = `const fs = require('node:fs');
${STUBS}
stubModule(require.resolve('electron-builder', { paths: [${JSON.stringify(DIST)}] }), {
  log: { warn: () => {} },
  build: async () => {
    fs.writeFileSync('releasing', '');
    while (!fs.existsSync('sent')) await new Promise((resolve) => setTimeout(resolve, 50));
    fs.writeFileSync('released', '');
    return [];
  },
});
fs.writeFileSync('building', '');
const building = setInterval(() => {
  if (!fs.existsSync('answer')) return;
  clearInterval(building);
  require(${file('gulp', 'tasks', 'release.js')})((error) => { if (error) console.error(error.message); process.exit(error ? 1 : 0); });
}, 50);
`;

/**
 * Start the command and wait until its build is under way.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string} [source] - The command's source
 * @returns {Promise<{run: object, at: function(string): string, reaches: function(string): Promise<void>, go: function(string): void, stop: function(): Promise<void>}>}
 *   The command; a path in the project; \`reaches\`, the wait for a file the gulp run writes; \`go\`, the answer it waits for;
 *   and \`stop\`, which asks the command to stop and settles once it said it heard
 */
async function building(t, source = PUBLISH) {
  const dir = writeTree({
    'package.json': JSON.stringify({ name: 'fixture-desktop', version: '1.0.0', private: true, scripts: { gulp: 'node gulp.js' } }),
    // No store format: one needs a login before its installer is made
    'config/omega.json5': "{ brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' }, targets: { desktop: { type: 'desktop', platforms: { linux: { formats: { snap: false } } } } } }",
    'dist/electron-builder.yml': 'appId: com.fixture\n',
    'gulp.js': GULP,
  }, 'omega-desktop-stop-');
  const at = (name) => path.join(dir, name);
  const go = (answer) => fs.writeFileSync(at(answer), '');
  const run = start(process.execPath, ['-e', source], { cwd: dir, env: verbEnv({ GH_TOKEN: 'fixture' }), detached: true, timeout: SPAWN_TIMEOUT });
  t.after(async () => {
    // The gulp run leaves on its own answers, whatever group it runs in
    ['answer', 'sent'].forEach(go);
    await run.end('SIGKILL');
  });
  const reaches = (name) => t.waitFor(() => assert.ok(fs.existsSync(at(name)), run.output()), { timeout: SPAWN_TIMEOUT, interval: 50 });
  const stop = async () => {
    run.child.kill('SIGTERM');
    await t.waitFor(() => assert.match(run.output(), /A second stop ends it/), { timeout: SPAWN_TIMEOUT, interval: 50 });
  };
  await reaches('building');
  return { run, at, reaches, go, stop };
}

describe('a release asked to stop', { skip: process.platform === 'win32' && 'no signal reaches a process on Windows' }, () => {
  test('during its build releases nothing and answers 143, where the same run unstopped releases', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const unstopped = await building(t);
    ['answer', 'sent'].forEach(unstopped.go);
    assert.strictEqual((await unstopped.run.done).status, 0, unstopped.run.output());
    assert.strictEqual(fs.existsSync(unstopped.at('released')), true, unstopped.run.output());

    const { run, at, go, stop } = await building(t);
    // The build goes on only once the stop was heard, so the release task starts after it
    await stop();
    ['answer', 'sent'].forEach(go);
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(fs.existsSync(at('released')), false, run.output());
  });

  test('while it is sending lets it finish, and the deploy it was one of is recorded and answers 143', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
    const { run, at, reaches, go, stop } = await building(t, DEPLOY);
    go('answer');
    await reaches('releasing');

    await stop();
    go('sent');
    const { status } = await run.done;

    assert.strictEqual(status, 143, run.output());
    assert.strictEqual(fs.existsSync(at('released')), true, run.output());
    assert.strictEqual(JSON.parse(fs.readFileSync(at('.omega/state.json'), 'utf8')).deploy.desktop.method, 'direct');
  });
});
