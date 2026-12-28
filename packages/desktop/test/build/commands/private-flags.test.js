// Build-layer tests for the commands that start an app, given a private value on their own start
// line: none writes it, and the app gets it whole. Each runs for real in a scratch target. The
// program it starts is that target's app.js, run by node, which writes down what it was given.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, run, captureConsole, verbEnv, writeLinkedTree, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { SRC, inProject } = require('../../lib/_in-project.js');

const GULP = path.dirname(require.resolve('gulp'));

/** A scratch target that names its private flag, with node standing where its Electron would, and <files> beside. */
const scratchTarget = (files = {}) => writeLinkedTree({
  'package.json': JSON.stringify({ name: 'private-flags', version: '1.0.0', main: 'app.js' }),
  'app.js': "require('node:fs').writeFileSync('given.json', JSON.stringify(process.argv.slice(2)));",
  'config/omega.json5': JSON.stringify({
    brand: { id: 'acme', name: 'Acme' },
    targets: { desktop: { type: 'desktop', startup: { privateFlags: ['--pair'] } } },
  }),
  'node_modules/electron/index.js': 'module.exports = process.execPath;',
  ...files,
}, 'desktop-private-flags-', { gulp: GULP });

const givenIn = (target) => JSON.parse(fs.readFileSync(path.join(target, 'given.json'), 'utf8'));

// The two flags of the case, out of a list that holds gulp's own beside them.
const typed = (args) => args.filter((arg) => /^--(pair|note)/.test(arg));

const leaksIn = (lines) => lines.filter((line) => line.includes('CODE'));

describe('npm start, given a private value', () => {
  let target = null;
  let output = '';
  let log = '';

  // The gulp run `npm start` makes, on the task that starts the app alone: nothing is built
  before(() => {
    target = scratchTarget();
    ({ output } = run(process.execPath, [
      path.join(GULP, 'bin', 'gulp.js'), '--cwd', target, '--gulpfile', path.join(SRC, 'gulp', 'main.js'), 'serve', '--pair=CODE', '--note=Hi',
    ], { cwd: target, env: verbEnv(), timeout: SPAWN_TIMEOUT }));
    log = fs.readFileSync(path.join(target, 'logs', 'dev.log'), 'utf8');
  });

  test('the line that starts the app hides the value, and the app gets it whole', () => {
    const [, shown] = log.match(/Spawning electron: (.*) \(cwd=/);

    assert.ok(!shown.includes('CODE'), shown);
    assert.deepStrictEqual(typed(JSON.parse(shown.slice(shown.indexOf('[')))), ['--pair=***', '--note=Hi']);
    assert.deepStrictEqual(typed(givenIn(target)), ['--pair=CODE', '--note=Hi']);
  });

  test('the line the gulp run opens with hides it too, and neither dev.log nor the terminal holds it anywhere', () => {
    assert.deepStrictEqual({ log: leaksIn(log.split('\n')), terminal: leaksIn(output.split('\n')) }, { log: [], terminal: [] });
    const [, shown] = log.match(/Starting\.\.\. (\[.*\])/);
    assert.deepStrictEqual(typed(JSON.parse(shown)), ['--pair=***', '--note=Hi']);
  });
});

describe('omega launch, given a private value', () => {
  test('the line that starts the app hides the value, and the app gets it whole', async (t) => {
    const target = scratchTarget();
    const lines = captureConsole(t, ['log']);

    await inProject(target, (launch) => launch({ _: ['launch', process.execPath], args: ['app.js', '--pair', 'CODE', '--note', 'Hi'] }), 'commands/launch.js');

    // The app outlives the command, so it may still be on its way
    const given = await t.waitFor(() => givenIn(target), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(given, ['--pair', 'CODE', '--note', 'Hi']);
    assert.deepStrictEqual(leaksIn(lines), []);
    assert.ok(lines.some((line) => line.endsWith(' ["app.js","--pair","***","--note","Hi"]')), lines.join('\n'));
  });

  // Node lists every argument on the error of a program it cannot start.
  test('an app that cannot start ends the command with its error, which holds no value either', () => {
    const target = scratchTarget({ 'blocked.exe': '' });
    const options = { _: ['launch', 'blocked.exe'], args: ['--pair', 'CODE'] };

    const { status, output } = run(process.execPath, ['-e', `require(${JSON.stringify(path.join(SRC, 'commands', 'launch.js'))})(${JSON.stringify(options)});`], { cwd: target, env: verbEnv() });

    assert.strictEqual(status, 1, output);
    assert.match(output, /Error: spawn .*blocked\.exe/);
    assert.deepStrictEqual(leaksIn(output.split('\n')), []);
  });
});
