// The two nudges of every verb's ensure-target, desktop half. Never an error.
// A consumer hook importing a package @omega.js/desktop declares, without
// declaring it, keeps working by hoisting: ONE warning names both fixes, declare
// it, or load the framework's copy through the desktop door. A script that calls
// a function by its raw address is named with its line.
//
// The fixture manifest already satisfies the peer dependencies, so nothing installs.

const path = require('path');
const jetpack = require('fs-jetpack');

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const DIST = path.join(FRAMEWORK_ROOT, 'dist');
const build = require(path.join(DIST, 'build.js'));
const { ensureTarget } = require(path.join(DIST, 'commands', 'lib', 'ensure-target.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/desktop/test');

const package = build.getPackage('main');
const DOOR = "desktop.require('fs-jetpack') after import desktop from '@omega.js/desktop'";

// A consumer whose peer deps are satisfied, its hooks/build/pre.js importing fs-jetpack.
function stageConsumer(dependencies) {
  const tmp = mkTmp('desktop-deps-nudge-');
  const devDependencies = { [package.name]: `^${package.version}`, ...package.peerDependencies };
  jetpack.write(path.join(tmp, 'package.json'), `${JSON.stringify({ name: 'staged-app', version: '1.0.0', dependencies, devDependencies }, null, 2)}\n`);
  jetpack.write(path.join(tmp, 'hooks', 'build', 'pre.js'), "import jetpack from 'fs-jetpack';\n\nexport default async () => jetpack;\n");
  return tmp;
}

// ensureTarget with every line it prints captured: its log, its warn, and the console its logger writes to.
async function runEnsureTarget(t, projectDir) {
  const printed = captureConsole(t, ['log', 'warn', 'error']);
  const said = [];
  await ensureTarget({ projectDir, log: (line) => said.push(String(line)), warn: (line) => said.push(String(line)) });
  return [...said, ...printed];
}

describe('deps-nudge: an undeclared framework dependency in a consumer hook names the desktop door, and a raw function address its line', () => {
  test('an undeclared import of a desktop-declared package gets one warning naming the door', async (t) => {
    const tmp = stageConsumer({});

    const lines = await runEnsureTarget(t, tmp);
    const nudges = lines.filter((line) => line.includes(DOOR));

    assert.strictEqual(nudges.length, 1, `one warning line for the one package: ${lines.join(' | ')}`);
    assert.match(nudges[0], /npm install fs-jetpack/, 'and it names the other fix too');
  });

  test('a declared one gets no warning', async (t) => {
    const tmp = stageConsumer({ 'fs-jetpack': '^5.1.0' });

    const lines = await runEnsureTarget(t, tmp);

    assert.deepStrictEqual(lines.filter((line) => line.includes('fs-jetpack')), []);
  });

  test('a script that calls a function by its raw address is named with its line, and the scaffold goes on', async (t) => {
    const tmp = stageConsumer({ 'fs-jetpack': '^5.1.0' });
    const script = path.join('src', 'essays.js');
    jetpack.write(path.join(tmp, script), "\nfetch('https://us-central1-acme.cloudfunctions.net/essays');\n");

    const lines = await runEnsureTarget(t, tmp);

    assert.ok(lines.some((line) => line.includes(`${script}:2: `)), `no warning names the call: ${lines.join(' | ')}`);
    assert.strictEqual(jetpack.exists(path.join(tmp, 'src', 'main.js')), 'file', 'the defaults tree is written');
  });

  test("the door returns the framework's own copy of the module", () => {
    const door = require('@omega.js/desktop').require('fs-jetpack');
    const frameworkCopy = require(require.resolve('fs-jetpack', { paths: [FRAMEWORK_ROOT] }));

    assert.strictEqual(door === frameworkCopy, true, 'the same module object the framework resolves');
  });
});
