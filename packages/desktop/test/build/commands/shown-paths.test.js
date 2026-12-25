// A desktop command typed at a brand root prints the target's paths from there, so each
// pastes back: the root hands the target's run the folder it was typed in. Each run is
// the command in a process of its own, ended by its own refusal before it opens an app
// or signs a file.

const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, verbEnv, mkTmp, writeTree } = require('@omega.js/desktop/test');
const { typedFromEnv } = require('../../../dist/vendor/devkit/typed-path.js');

const COMMANDS = path.join(__dirname, '..', '..', '..', 'dist', 'commands');

// A signing strategy no signer ships for, so the run stops once it has printed its folders.
const CONFIG = JSON.stringify({
  brand: { id: 'acme', name: 'Acme' },
  targets: { desktop: { type: 'desktop', platforms: { windows: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } } },
});

/**
 * One command in the desktop target of a scratch brand, as its brand root starts it.
 * @param {string} command - The command's name
 * @param {object} options - Its parsed argv
 * @returns {string} What it printed, its refusal's message last
 */
function typedAtRoot(command, options) {
  return runInTarget(`require(${JSON.stringify(path.join(COMMANDS, `${command}.js`))})(${JSON.stringify(options)}).catch((error) => console.log(error.message));`);
}

/**
 * One node script in the desktop target of a scratch brand, on the env its brand root hands it.
 * @param {string} script - The script's source
 * @param {object} [files] - More `{ relativePath: content }` files of the target
 * @returns {string} What it printed
 */
function runInTarget(script, files = {}) {
  const own = { 'config/omega.json5': CONFIG, 'release/app.exe': '', ...files };
  const brand = writeTree(Object.fromEntries(Object.entries(own).map(([file, text]) => [`targets/desktop/${file}`, text])), 'desktop-shown-paths-');
  const target = path.join(brand, 'targets', 'desktop');
  const env = verbEnv({ NO_COLOR: '1', OMEGA_ENVIRONMENT: 'testing', OMEGA_RUNNER_HOME: mkTmp('desktop-shown-paths-runner-'), ...typedFromEnv(brand, target) });
  return run(process.execPath, ['-e', script], { cwd: target, env }).output;
}

describe('a desktop command typed at a brand root', () => {
  test('launch, finding no packaged app, names the folder it looked in and the path to type from there', () => {
    const output = typedAtRoot('launch', { _: ['launch'] });

    assert.deepStrictEqual(output.match(/[\w/]*release\//g), ['targets/desktop/release/', 'targets/desktop/release/'], output);
  });

  test('sign-windows names the folders it reads and writes from there', () => {
    const output = typedAtRoot('sign-windows', { _: ['sign-windows'], out: 'signed' });

    assert.match(output, /in=targets\/desktop\/release, out=targets\/desktop\/signed/);
  });

  test('the build publish runs names each page and stylesheet it writes from there, and a source file it finds missing', () => {
    const tasks = ['html', 'sass', 'audit'].map((name) => `require(${JSON.stringify(path.join(COMMANDS, '..', 'gulp', 'tasks', `${name}.js`))})((error) => error && console.log(error.message));`);
    const output = runInTarget(tasks.join('\n'), {
      'src/views/main/index.html': '<p>main</p>',
      'src/assets/scss/main.scss': 'p { margin: 0; }',
      'src/assets/scss/pages/main.scss': 'p { margin: 0; }',
    });

    for (const line of [
      'emitted targets/desktop/dist/views/main/index.html (page=main)',
      'built targets/desktop/dist/assets/css/main.bundle.css (',
      'built targets/desktop/dist/assets/css/components/main.bundle.css (',
      'src/main.js not found at targets/desktop/src/main.js',
    ]) assert.ok(output.includes(line), `${line}\n${output}`);
  });
});
