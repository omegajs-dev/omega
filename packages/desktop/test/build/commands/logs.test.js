// Build-layer tests for commands/logs.js: the `mgr logs` CLI surface.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, ownEnv, captureConsole, captureWrites } = require('@omega.js/desktop/test');

const MOD_PATH = path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'logs.js');
// devkit's one opener as the built command loads it
const opener = require('../../../dist/vendor/devkit/open.js');

function freshTmp() {
  return mkTmp('desktop-logs-cmd-');
}

async function withCwd(dir, fn) {
  // The process has one cwd and the command reads it with no root in its place: borrow it, hand it back
  // only once the command has finished, every await included.
  const orig = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(orig);
  }
}

/**
 * Keep what the command prints, through console.log or a raw stdout write, for the case `t` runs.
 * @returns {function(): string} Everything printed so far.
 */
function printed(t) {
  const logged = captureConsole(t, ['log']);
  const { stdout } = captureWrites(t);
  return () => `${logged.join('\n')}\n${stdout.join('')}`;
}

describe('logs command: `npx omega logs`', () => {
  const step = steps();

  test('module exports an async function', step(() => {
    const cmd = require(MOD_PATH);
    assert.strictEqual(typeof cmd, 'function');
  }));

  test('--path: prints the resolved path (no file contents)', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const captured = printed(t);
    await withCwd(tmp, async () => {
      await cmd({ path: true });
    });
    // macOS's realpath may differ from the temp path, so the suffix is what is checked.
    assert.match(captured(), /logs[\\/]runtime\.log/);
  }));

  test('default mode: warns when log file does not exist yet', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const captured = printed(t);
    await withCwd(tmp, async () => {
      await cmd({});
    });
    assert.match(captured(), /does not exist yet/);
  }));

  test('default mode: prints last N lines when file exists', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    fs.writeFileSync(path.join(logsDir, 'runtime.log'), `${lines.join('\n')}\n`);

    const captured = printed(t);
    await withCwd(tmp, async () => {
      await cmd({ lines: 5 });
    });
    // The last few of 100 lines are there (how many hangs on the trailing newline); the early ones are not.
    assert.ok(captured().includes('line 99'), `expected ${JSON.stringify(captured())} to include ${JSON.stringify('line 99')}`);
    assert.ok(captured().includes('line 96'), `expected ${JSON.stringify(captured())} to include ${JSON.stringify('line 96')}`);
    assert.ok(!captured().includes('line 0\n'), `expected ${JSON.stringify(captured())} not to include ${JSON.stringify('line 0\n')}`);
    assert.ok(!captured().includes('line 50\n'), `expected ${JSON.stringify(captured())} not to include ${JSON.stringify('line 50\n')}`);
  }));

  test('surface positional: resolves <cwd>/logs/<surface>.log', step(async (t) => {
    const cmd = require(MOD_PATH);
    for (const surface of ['dev', 'build', 'test']) {
      const tmp = freshTmp();
      const logged = captureConsole(t, ['log']);
      await withCwd(tmp, async () => {
        await cmd({ _: ['logs', surface], path: true });
      });
      assert.match(logged.join('\n'), new RegExp(`logs[\\\\/]${surface}\\.log`));
    }
  }));

  test('no surface positional: still resolves runtime.log', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const captured = printed(t);
    await withCwd(tmp, async () => {
      await cmd({ _: ['logs'], path: true });
    });
    assert.match(captured(), /logs[\\/]runtime\.log/);
  }));

  test('default mode: tails the named surface, not runtime.log', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const logsDir = path.join(tmp, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, 'dev.log'), `${Array.from({ length: 100 }, (_, i) => `dev line ${i}`).join('\n')}\n`);
    fs.writeFileSync(path.join(logsDir, 'runtime.log'), 'runtime line\n');

    const captured = printed(t);
    await withCwd(tmp, async () => {
      await cmd({ _: ['logs', 'dev'], lines: 5 });
    });
    assert.match(captured(), /logs[\\/]dev\.log/);
    assert.ok(captured().includes('dev line 99'), `expected ${JSON.stringify(captured())} to include ${JSON.stringify('dev line 99')}`);
    // The runtime log must stay out of a `logs dev` read entirely.
    assert.ok(!captured().includes('runtime line'), `expected ${JSON.stringify(captured())} not to include ${JSON.stringify('runtime line')}`);
  }));

  test('--open: hands the log file to devkit\'s one opener and says it opened it', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const logFile = path.join(tmp, 'logs', 'runtime.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, 'runtime line\n');
    // The real opener would put the file in front of whoever runs the suite
    const open = t.mock.method(opener, 'openExternal', async () => true);
    const captured = printed(t);

    await withCwd(tmp, async () => {
      await cmd({ open: true });
    });
    // macOS's realpath may differ from the temp path, so both sides are resolved.
    assert.deepStrictEqual(open.mock.calls.map((call) => fs.realpathSync(call.arguments[0])), [fs.realpathSync(logFile)]);
    assert.ok(captured().split('\n').includes(`Opened ${fs.realpathSync(logFile)}`), `expected ${JSON.stringify(captured())} to carry the Opened line`);
  }));

  test('--open with no opener on the PATH: answers 1 and prints only the shared open-it-yourself line', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const logFile = path.join(tmp, 'logs', 'runtime.log');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.writeFileSync(logFile, 'runtime line\n');
    const errors = captureConsole(t, ['error']);
    printed(t);

    const code = await withCwd(tmp, () => cmd({ open: true, env: ownEnv({ PATH: mkTmp('desktop-no-opener-') }) }));

    assert.strictEqual(code, 1, 'the command fails');
    assert.deepStrictEqual(errors, [`(couldn't open it) open it yourself: ${fs.realpathSync(logFile)}`]);
  }));

  test('--open with no log file: answers 1, names the missing file and starts no opener', step(async (t) => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    const open = t.mock.method(opener, 'openExternal', async () => true);
    const errors = captureConsole(t, ['error']);
    printed(t);

    const code = await withCwd(tmp, () => cmd({ open: true }));

    assert.strictEqual(code, 1, 'the command fails');
    assert.strictEqual(open.mock.callCount(), 0);
    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].includes(path.join(fs.realpathSync(tmp), 'logs', 'runtime.log')), `expected ${JSON.stringify(errors[0])} to name the log file`);
  }));

  test('unknown surface: fails with a message naming the four surfaces', step(async () => {
    const cmd = require(MOD_PATH);
    const tmp = freshTmp();
    let error = null;
    await withCwd(tmp, async () => {
      try {
        await cmd({ _: ['logs', 'bogus'], path: true });
      } catch (e) {
        error = e;
      }
    });
    assert.ok(error);
    assert.ok(error.message.includes('bogus'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('bogus')}`);
    for (const surface of ['runtime', 'dev', 'build', 'test']) {
      assert.ok(error.message.includes(surface), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify(surface)}`);
    }
  }));
});
