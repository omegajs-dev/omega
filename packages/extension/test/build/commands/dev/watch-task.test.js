// Build-layer tests for what a save does in the dev loop (utils/watch-task.js), through
// two of the tasks that stand on it: html, and defaults, which takes the one file. Each
// save is made once, on a system that tells its watches nothing (`silentWatch`). A task
// reads its project from cwd as it loads, so each test stages one and loads the task
// fresh inside it (utils/package-project.js).

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, silentWatch, captureConsole, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { stageProject, inProject } = require('../../../../dist/test/utils/package-project.js');
const { createInProject } = require('../../../../dist/vendor/devkit/test/in-project.js');
const { packedBrand } = require('../../../../dist/vendor/devkit/test/packed-brand.js');
const { savesTold } = require('../../../../dist/vendor/devkit/test/saves-told.js');
const { PACKAGE_ROOT } = require('../../../lib/_extension-target.js');

const CONFIG = `{ brand: { id: 'staged', name: 'Staged Brand', url: 'https://staged.example.com' }, targets: { extension: { type: 'extension' } } }`;

// The lane keys a task's build module reads as it loads.
const lane = (buildMode) => ownEnv({ OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: buildMode });

// Run a task as gulp does, to where its watch has started.
const started = (task) => new Promise((resolve, reject) => {
  task((error) => (error ? reject(error) : resolve()));
});

// How many times the case's one task has run: each run opens on a line of its own.
function runsOf(t) {
  const lines = captureConsole(t);
  return () => lines.filter((line) => line.includes('Starting...')).length;
}

/**
 * This package as a brand that works on omega links it: a checkout of its own, outside
 * every node_modules, with what it depends on beside it.
 */
function ownCheckout() {
  const brand = packedBrand({}, 'extension-checkout-', [PACKAGE_ROOT]);
  const checkout = path.join(brand, 'extension');
  fs.renameSync(path.join(brand, 'node_modules', '@omega.js', 'extension'), checkout);
  return checkout;
}

// A project's manifest that has all the scaffold looks for, so it installs nothing.
function satisfiedManifest() {
  const { name, version, peerDependencies = {} } = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
  return JSON.stringify({ name: 'staged-ext', version: '1.0.0', devDependencies: { [name]: `^${version}`, ...peerDependencies } });
}

describe('a source file saved in the dev loop', () => {
  const VIEW = path.join('src', 'views', 'popup', 'index.html');
  const viewProject = () => stageProject({ config: CONFIG, files: { [VIEW]: '<h1>FIRST</h1>\n' } });
  // Whether the built page carries what the view was saved with
  const built = (dir, mark) => fs.readFileSync(path.join(dir, 'dist', 'views', 'popup', 'index.html'), 'utf8').includes(`<h1>${mark}</h1>`);

  test('a view saved is built once', async (t) => {
    silentWatch(t);
    const runs = runsOf(t);
    const dir = viewProject();

    await inProject(dir, async (task) => {
      await started(task);
      fs.writeFileSync(path.join(dir, VIEW), '<h1>SECOND</h1>\n');
      await t.waitFor(() => assert.strictEqual(built(dir, 'SECOND'), true), { timeout: SPAWN_TIMEOUT });
      await savesTold();
      assert.strictEqual(runs(), 2, 'the first run, and one for the save');
    }, 'gulp/tasks/html.js', { env: lane(undefined) });
  });

  test('in build mode nothing is watched: a view saved after the build is not built', async (t) => {
    silentWatch(t);
    const runs = runsOf(t);
    const dir = viewProject();

    await inProject(dir, async (task) => {
      await started(task);
      fs.writeFileSync(path.join(dir, VIEW), '<h1>SECOND</h1>\n');
      await savesTold();
      assert.strictEqual(built(dir, 'FIRST'), true);
      assert.strictEqual(runs(), 1);
    }, 'gulp/tasks/html.js', { env: lane('true') });
  });

  test('a default of the framework saved is put into the project once, and no other default with it', async (t) => {
    silentWatch(t);
    const runs = runsOf(t);
    const dist = path.join(ownCheckout(), 'dist');
    const dir = stageProject({ pkg: satisfiedManifest(), config: CONFIG });
    const [gulpfile, hook] = ['gulpfile.js', path.join('hooks', 'build', 'pre.js')].map((file) => path.join(dir, file));

    await createInProject(dist, 'gulp/tasks/defaults.js')(dir, async (task) => {
      await started(task);
      // The first run wrote both. A run puts a missing one back, so what comes back is what the second was for
      fs.rmSync(gulpfile);
      fs.rmSync(hook);
      fs.writeFileSync(path.join(dist, 'defaults', 'gulpfile.js'), '// SAVED\n');
      await t.waitFor(() => assert.strictEqual(fs.readFileSync(gulpfile, 'utf8'), '// SAVED\n'), { timeout: SPAWN_TIMEOUT });
      await savesTold();
      assert.strictEqual(runs(), 2, 'the first run, and one for the save');
      assert.strictEqual(fs.existsSync(hook), false, 'the run took the one file');
    }, undefined, { env: lane(undefined) });
  });
});
