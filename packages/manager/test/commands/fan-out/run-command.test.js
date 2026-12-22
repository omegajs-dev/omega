/**
 * runCommand: the Node a command runs on, and its PREFIXED mode. There the
 * deploy fan-out's parallel group pipes each child, every line behind
 * `[<target>] `, so concurrent targets read as one log: the run happens in a
 * driver process of its own, and the assertion is the bytes it emitted.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, run, describeRun } = require('@omega.js/devkit/test');
const { runCommand } = require('../../../src/lib/run-command.js');

const RUN_COMMAND = require.resolve('../../../src/lib/run-command.js');

/**
 * Run `child.js` under runCommand in a driver process and hand back what the
 * PARENT wrote to each stream.
 *
 * @param {string} dir - The scratch dir holding child.js (and the driver).
 * @param {string} prefix - The target label the lines carry.
 * @returns {{ stdout: string, stderr: string }} the parent's output
 */
function runDriver(dir, prefix) {
  const driver = path.join(dir, 'driver.js');
  fs.writeFileSync(driver, [
    `const { runCommand } = require(${JSON.stringify(RUN_COMMAND)});`,
    `runCommand(process.execPath, [${JSON.stringify(path.join(dir, 'child.js'))}], ${JSON.stringify(dir)}, undefined, { prefix: ${JSON.stringify(prefix)} })`,
    '  .then((result) => { if (!result.success) { process.exitCode = 1; } });',
    '',
  ].join('\n'));

  const result = run(process.execPath, [driver], { cwd: dir });
  assert.strictEqual(result.status, 0, `the driver: ${describeRun(result)}`);
  return { stdout: result.stdout, stderr: result.stderr };
}

/** An env whose `node` is the one running this suite, with an nvm folder that holds no version. */
function nodeEnv() {
  return ownEnv({
    PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
    NVM_DIR: mkTmp('mgr-run-command-nvm-'),
  });
}

describe('run-command', () => {
  test('prefixed mode labels every line of both streams, partial last line included', async () => {
    const dir = mkTmp('mgr-run-command-');

    // Two full lines on stdout, one on stderr, then a line the child never
    // terminates: a tool's last progress line must not be swallowed.
    fs.writeFileSync(path.join(dir, 'child.js'), [
      'process.stdout.write("first\\nsecond\\n");',
      'process.stderr.write("warned\\n");',
      'process.stdout.write("no trailing newline");',
      '',
    ].join('\n'));

    const { stdout, stderr } = runDriver(dir, 'web');

    assert.ok(stdout.includes('[web] first\n'), `stdout line one is prefixed (got: ${JSON.stringify(stdout)})`);
    assert.ok(stdout.includes('[web] second\n'), 'stdout line two is prefixed');
    assert.ok(stdout.includes('[web] no trailing newline\n'), 'the partial last line is flushed at exit');
    assert.ok(stderr.includes('[web] warned\n'), `stderr lands on the parent stderr, prefixed the same way (got: ${JSON.stringify(stderr)})`);
  });

  test('prefixed mode gives the child NO stdin, so a step that would prompt refuses', async () => {
    const dir = mkTmp('mgr-run-command-tty-');

    fs.writeFileSync(path.join(dir, 'child.js'), 'process.stdout.write(`tty=${Boolean(process.stdin.isTTY)}`);\n');

    const { stdout } = runDriver(dir, 'desktop');

    assert.ok(stdout.includes('[desktop] tty=false'), 'the group child sees no terminal to ask in');
  });

  test("a command runs on the Node it was started with, whatever the folder's .nvmrc names", async () => {
    const dir = mkTmp('mgr-run-command-node-');
    fs.writeFileSync(path.join(dir, '.nvmrc'), 'v97/*\n');
    fs.writeFileSync(path.join(dir, 'child.js'), 'require("node:fs").writeFileSync("version.txt", process.version);\n');

    const result = await runCommand('node', ['child.js'], dir, undefined, { env: nodeEnv() });

    assert.strictEqual(result.success, true, `the command ran: ${result.error}`);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'version.txt'), 'utf8'), process.version);
  });

  test('a command that changes its .nvmrc and fails runs once, and its failure is the answer', async () => {
    const dir = mkTmp('mgr-run-command-once-');
    const [major] = process.versions.node.split('.');
    // Both spellings name the running Node, so either one can start the child
    fs.writeFileSync(path.join(dir, '.nvmrc'), `v${major}/*\n`);
    fs.writeFileSync(path.join(dir, 'child.js'), [
      'const fs = require("node:fs");',
      'fs.appendFileSync("attempts.txt", "ran\\n");',
      `fs.writeFileSync(".nvmrc", "v${major}\\n");`,
      'process.exitCode = 3;',
      '',
    ].join('\n'));

    const result = await runCommand('node', ['child.js'], dir, undefined, { env: nodeEnv() });

    assert.strictEqual(fs.readFileSync(path.join(dir, 'attempts.txt'), 'utf8'), 'ran\n');
    assert.deepStrictEqual({ success: result.success, code: result.code }, { success: false, code: 3 });
  });
});
