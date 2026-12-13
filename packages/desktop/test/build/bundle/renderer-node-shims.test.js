// The renderer's Node-builtin shim: libraries bundled through @omega.js/client
// IMPORT `fs`, `path` and friends on paths their browser builds never take, so
// each name on the list bundles as an empty module, and `electron` is
// substituted before it can resolve, never inlined into the renderer.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const { bundle } = require('../../../dist/vendor/devkit/bundle.js');
const { emptyModulesPlugin } = require('../../../dist/vendor/devkit/empty-modules-plugin.js');
const task = require(path.join(FRAMEWORK_ROOT, 'dist', 'gulp', 'tasks', 'bundle.js'));
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

// A browser bundle of an entry that imports built-ins the way a real library
// spells them, built with the renderer lane's platform and its shim list.
async function buildRenderer(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-desktop-shims-'));
  fs.writeFileSync(path.join(dir, 'entry.js'), source);
  const outfile = path.join(dir, 'dist', 'entry.bundle.js');

  try {
    await bundle({
      frameworkRoot: FRAMEWORK_ROOT,
      entries: [path.join(dir, 'entry.js')],
      outfile,
      platform: 'browser',
      format: 'iife',
      dev: true,
      plugins: [emptyModulesPlugin(task.RENDERER_EMPTY_MODULES)],
    });
    return fs.readFileSync(outfile, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('renderer Node-builtin shims: a browser bundle answers a Node-builtin import with an empty module', () => {
  const step = steps();

  test('every shimmed name resolves to an empty module instead of failing the build', step(async () => {
    const source = task.RENDERER_EMPTY_MODULES
      .map((name, index) => `import m${index} from '${name}';\nglobalThis.probe${index} = m${index};`)
      .join('\n');
    const built = await buildRenderer(source);

    assert.strictEqual(/require\(["'](node:)?(fs|path|crypto|child_process|electron)["']\)/.test(built), false);
  }));

  test('the `node:` spelling of the same built-in is shimmed too', step(async () => {
    const built = await buildRenderer("import fsp from 'node:fs';\nglobalThis.probe = fsp;\n");
    assert.strictEqual(/require\(["']node:fs["']\)/.test(built), false);
  }));

  // No `require("electron")` proves nothing alone: a hook that RESOLVED electron
  // would inline its source and leave no require either. These strings come out
  // of electron's own index.js, and none may appear in a renderer bundle.
  test('electron is SUBSTITUTED, not resolved: none of its launcher source reaches the bundle', step(async () => {
    const built = await buildRenderer("import electron from 'electron';\nglobalThis.probe = electron;\n");

    assert.ok(!built.includes('spawnSync'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('spawnSync')}`);
    assert.ok(!built.includes('path.txt'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('path.txt')}`);
    assert.ok(!built.includes('Downloading Electron binary'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('Downloading Electron binary')}`);
    assert.ok(!built.includes('ELECTRON_OVERRIDE_DIST_PATH'), `expected ${JSON.stringify(built)} not to include ${JSON.stringify('ELECTRON_OVERRIDE_DIST_PATH')}`);
  }));

  test('electron is on the list: a renderer reaching the real module is a hole, not a polyfill', step(() => {
    assert.ok(task.RENDERER_EMPTY_MODULES.includes('electron'), `expected ${JSON.stringify(task.RENDERER_EMPTY_MODULES)} to include ${JSON.stringify('electron')}`);
  }));

  test('a name NOT on the list still fails with the bundler\'s own resolution error', step(async () => {
    let error = null;
    try {
      await buildRenderer("import 'totally-not-a-node-builtin';\n");
    } catch (e) {
      error = e;
    }
    assert.strictEqual(Boolean(error), true);
    assert.ok(error.message.includes('totally-not-a-node-builtin'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('totally-not-a-node-builtin')}`);
  }));

  test('registering the hook with no names throws: a shim that shims nothing is the bug it prevents', step(() => {
    let error = null;
    try {
      emptyModulesPlugin([]);
    } catch (e) {
      error = e;
    }
    assert.strictEqual(Boolean(error), true);
    assert.ok(error.message.includes('non-empty array'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('non-empty array')}`);
  }));
});
