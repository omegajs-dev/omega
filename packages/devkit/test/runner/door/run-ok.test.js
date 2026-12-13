/**
 * `runOk(cmd, args, options)` from the door: a child run that succeeds answers
 * its stdout as written, and one that fails throws the command and how it ended.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk } = require('@omega.js/devkit/test');

describe('runOk', () => {
  test('a zero exit answers stdout untrimmed, run in the cwd the options name', () => {
    const dir = mkTmp('omega-run-ok-');
    const stdout = runOk(process.execPath, ['-e', 'process.stdout.write(process.cwd() + "\\n")'], { cwd: dir });

    assert.strictEqual(stdout, `${dir}\n`);
  });

  test('a nonzero exit throws the command, its args and describeRun of the result', () => {
    const args = ['-e', 'process.stderr.write("it broke"); process.exit(3)'];

    assert.throws(() => runOk(process.execPath, args), {
      message: `${process.execPath} ${args.join(' ')} failed: status 3, signal null, timedOut false: it broke`,
    });
  });
});
