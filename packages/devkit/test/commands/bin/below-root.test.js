/**
 * omega-bin below a target's root: a verb typed in any folder inside a target
 * reaches the framework's CLI standing at the target's root, its typed paths
 * spelled from there and the folder they were typed in handed on. Each case runs
 * the dispatcher as a real process, wired to a host CLI that prints what it was given.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, run, describeRun } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { typedFromEnv } = require('@omega.js/devkit/typed-path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');

const manifest = (name, framework) => JSON.stringify({ name, dependencies: { [framework]: '*' } });

/**
 * A brand with one target per framework, each with a folder below its root, the
 * backend's staged `dist/` declaring the framework as a real stage does.
 * @returns {string} The brand's root, its real path.
 */
function stageBrand() {
  return fs.realpathSync(writeTree({
    '.git/HEAD': '',
    'config/omega.json5': '{ brand: { id: "acme" } }\n',
    'targets/web/package.json': manifest('acme-web', '@omega.js/web'),
    'targets/web/test/smoke.test.js': '',
    'targets/web/src/pages/index.md': '',
    'targets/backend/package.json': manifest('acme-backend', '@omega.js/backend'),
    'targets/backend/test/rules/notes.test.js': '',
    'targets/backend/dist/package.json': manifest('acme-backend-functions', '@omega.js/backend'),
    'targets/backend/dist/config/omega.json5': '{ brand: { id: "acme" } }\n',
    'targets/desktop/package.json': manifest('acme-desktop', '@omega.js/desktop'),
    'targets/desktop/release/mac/app.txt': '',
    'targets/extension/package.json': manifest('acme-extension', '@omega.js/extension'),
    'targets/extension/src/views/popup.html': '',
  }, 'omega-bin-below-'));
}

/**
 * Type one command in `cwd`, as the target's own framework's bin takes it.
 * @param {string} framework - The host framework's package name
 * @param {string} cwd - The folder it is typed in
 * @param {string[]} args - What was typed after `omega`
 * @param {object} [env] - Vars over this process's env
 * @returns {{cwd: string, argv: string[], shown: string}} What the framework's CLI was given: its folder, its args, and how it prints `test/smoke.test.js`
 */
function typedIn(framework, cwd, args, env = {}) {
  const source = `require(${JSON.stringify(path.join(SRC, 'omega-bin.js'))}).main({
    hostName: ${JSON.stringify(framework)},
    hostRun: () => console.log(JSON.stringify({
      cwd: process.cwd(),
      argv: process.argv.slice(2),
      shown: require(${JSON.stringify(path.join(SRC, 'typed-path.js'))}).shownPath('test/smoke.test.js'),
    })),
  });`;
  const runner = path.join(writeTree({ 'runner.js': source }, 'omega-bin-runner-'), 'runner.js');
  const out = run(process.execPath, [runner, ...args], { cwd, env: { ...process.env, ...env } });
  assert.strictEqual(out.status, 0, describeRun(out));
  return JSON.parse(out.stdout);
}

describe('omega-bin below a target\'s root', () => {
  test('every target\'s command runs at the target\'s root, from its root and from any folder below it', () => {
    const brand = stageBrand();
    const typed = [
      ['web', ['.', 'test', 'src/pages'], ['build']],
      ['backend', ['.', 'test/rules'], ['emulator']],
      ['desktop', ['.', 'release/mac'], ['package', '--quick']],
      ['extension', ['.', 'src/views'], ['build']],
    ];

    for (const [name, folders, args] of typed) {
      const root = path.join(brand, 'targets', name);
      for (const folder of folders) {
        const given = typedIn(`@omega.js/${name}`, path.join(root, folder), args);
        assert.strictEqual(given.cwd, root, `${name}, typed in ${folder}`);
        assert.deepStrictEqual(given.argv, args, `${name}, typed in ${folder}`);
      }
    }
  });

  test('a backend\'s staged dist/ is a view of its target, though its manifest declares the framework', () => {
    const root = path.join(stageBrand(), 'targets', 'backend');
    assert.strictEqual(typedIn('@omega.js/backend', path.join(root, 'dist'), ['test']).cwd, root);
    assert.strictEqual(typedIn('@omega.js/backend', path.join(root, 'dist', 'config'), ['test']).cwd, root);
  });

  test('a command with no root of its own moves too: version, help and logs run at the target\'s root', () => {
    const root = path.join(stageBrand(), 'targets', 'desktop');
    for (const args of [['version'], ['logs'], ['build', '--help'], []]) {
      const given = typedIn('@omega.js/desktop', path.join(root, 'release'), args);
      assert.strictEqual(given.cwd, root, args.join(' '));
      assert.deepStrictEqual(given.argv, args, args.join(' '));
    }
  });

  test('a typed path is read from the folder it was typed in, every other arg kept, and a printed one is spelled from there', () => {
    const targets = path.join(stageBrand(), 'targets');
    const web = path.join(targets, 'web');

    const suite = typedIn('@omega.js/web', path.join(web, 'test'), ['test', 'smoke.test.js', '--filter=home', '../src']);
    assert.deepStrictEqual(suite.argv, ['test', 'test/smoke.test.js', '--filter=home', 'src']);
    assert.strictEqual(suite.shown, 'smoke.test.js');

    const flagFirst = typedIn('@omega.js/web', path.join(web, 'test'), ['--pool=2', 'test', '*.test.js']);
    assert.deepStrictEqual(flagFirst.argv, ['--pool=2', 'test', 'test/*.test.js']);

    const page = typedIn('@omega.js/web', path.join(web, 'src'), ['customize', '/pricing']);
    assert.deepStrictEqual(page.argv, ['customize', '/pricing'], 'a page URL is no path');

    const signed = typedIn('@omega.js/desktop', path.join(targets, 'desktop', 'release'), ['sign-windows', '--in=mac', '--out', 'signed', '--target=mac/app.exe']);
    assert.deepStrictEqual(signed.argv, ['sign-windows', '--in=release/mac', '--out', 'release/signed', '--target=release/mac/app.exe']);
  });

  test('through npx, which starts the bin at a workspace target\'s root, a path is still read from the folder it was typed in', () => {
    const web = path.join(stageBrand(), 'targets', 'web');
    const npx = { npm_command: 'exec', INIT_CWD: path.join(web, 'test') };

    const given = typedIn('@omega.js/web', web, ['test', 'smoke.test.js'], npx);
    assert.deepStrictEqual(given, { cwd: web, argv: ['test', 'test/smoke.test.js'], shown: 'smoke.test.js' });

    // A command that one starts at the same root was handed its paths already spelled from there
    const started = typedIn('@omega.js/web', web, ['test', 'test/smoke.test.js'], { ...npx, ...typedFromEnv(npx.INIT_CWD, web) });
    assert.deepStrictEqual(started, given);
  });

  test('an npm script\'s paths are read from the target\'s root, npm\'s own rule, and a folder outside the target changes nothing', () => {
    const brand = stageBrand();
    const web = path.join(brand, 'targets', 'web');
    for (const env of [{ npm_command: 'run-script', INIT_CWD: path.join(web, 'test') }, { npm_command: 'exec', INIT_CWD: brand }]) {
      const given = typedIn('@omega.js/web', web, ['test', 'test/smoke.test.js'], env);
      assert.deepStrictEqual(given, { cwd: web, argv: ['test', 'test/smoke.test.js'], shown: 'test/smoke.test.js' });
    }
  });

  test('at the target\'s root the args are as typed, and paths print from the root', () => {
    const web = path.join(stageBrand(), 'targets', 'web');
    const given = typedIn('@omega.js/web', web, ['test', './test/smoke.test.js']);
    assert.deepStrictEqual(given.argv, ['test', './test/smoke.test.js']);
    assert.strictEqual(given.shown, 'test/smoke.test.js');
  });
});
