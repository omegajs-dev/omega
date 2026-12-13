// An ESM-only dependency, bundled into an extension context: a package that ships
// ESM ONLY resolves, bundles and RUNS in a browser iife bundle, with a real value
// on the other side. The fixture is the one every target proves it with (devkit's
// `test/esm-only-fixture`), installed into the staged project the way npm installs
// a dependency; its BROWSER entry is what an extension bundle gets by export
// condition. The task reads its project from cwd at REQUIRE time, so the test
// stages a temp project, chdirs into it, and requires the task fresh.

require('../../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs   = require('fs');
const vm   = require('vm');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');
const { installEsmOnlyFixture, FIXTURE_NAME, BROWSER_MARKER } = require('../../../dist/vendor/devkit/test/esm-only-fixture.js');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'bundle.js');

// A popup entry that does nothing but use the ESM-only dependency: the values
// it publishes are computed by the bundled copy at RUN time, so reading them
// back proves the module evaluated rather than proving its text survived.
const PROBE_ENTRY = [
  `import { describeFixture, marker, flavor } from '${FIXTURE_NAME}';`,
  'globalThis.__described = describeFixture();',
  'globalThis.__marker = marker;',
  'globalThis.__flavor = flavor;',
  '',
].join('\n');

// Stage a temp extension project with the fixture installed.
function stageWithFixture() {
  const tmp = fs.realpathSync(stageProject({
    pkg: '{ "name": "staged-ext", "version": "1.0.0" }',
    config: `{ brand: { id: 'staged', name: 'Staged' }, targets: { extension: { type: 'extension' } } }`,
    files: { 'src/assets/js/components/popup/index.js': PROBE_ENTRY },
  }));

  installEsmOnlyFixture(tmp);

  return tmp;
}

// Run an emitted bundle the way a browser context does: a self-contained iife
// against a worker-or-page global, with nothing else in scope.
function runBundleFile(file) {
  const scope = {};
  scope.self = scope;
  scope.globalThis = scope;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), scope);
  return scope;
}

describe('an ESM-only dependency bundles into an extension context, and RUNS', () => {
  const step = steps();

  test('the popup bundle carries the ESM-only dependency and its exports answer at run time', step(async () => {
    const tmp = stageWithFixture();
    try {
      await inProject(tmp, async (task) => {
        const failure = await new Promise((resolve) => task.bundleTask(resolve));
        assert.strictEqual(failure, undefined);

        const emitted = path.join(tmp, 'dist', 'assets', 'js', 'components', 'popup.bundle.js');
        assert.strictEqual(fs.existsSync(emitted), true);

        const ran = runBundleFile(emitted);
        assert.strictEqual(ran.__marker, BROWSER_MARKER);
        assert.strictEqual(ran.__described, `${BROWSER_MARKER}:browser`);
        // The BROWSER entry is what an extension bundle resolves to: the
        // node half would have dragged node:module into a browser context.
        assert.strictEqual(ran.__flavor, 'browser');
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
