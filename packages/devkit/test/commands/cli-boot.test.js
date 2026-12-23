/**
 * bootCli: the steps every framework CLI runs before its verb, ending on the
 * parsed command line. Each case boots in a process of its own, since the boot
 * reads that process's command line and may end it. That the freshness check
 * comes first is install/local-freshness.test.js's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, run, writeTree, describeRun } = require('@omega.js/devkit/test');

const CLI_BOOT = path.join(__dirname, '..', '..', 'src', 'cli-boot.js');

/**
 * Boot a CLI that declares `--quick` and a repeated `--where`, then prints the line it was answered.
 * @param {string[]} args - What was typed after it
 * @returns {object} The finished run
 */
function boot(args) {
  const dir = writeTree({
    'package.json': JSON.stringify({ name: 'fixture-cli', version: '0.0.0' }),
    'cli.js': [
      `const { bootCli } = require(${JSON.stringify(CLI_BOOT)});`,
      "bootCli({ packageName: '@scratch/cli', booleans: ['quick'], multiples: ['where'], fromDir: __dirname })",
      '  .then((argv) => console.log(JSON.stringify(argv)));',
    ].join('\n'),
  }, 'omega-cli-boot-');
  return run(process.execPath, ['cli.js', ...args], { cwd: dir });
}

describe('cli-boot', () => {
  test('the answer holds a shared flag, the CLI\'s own flags and every word', () => {
    const out = boot(['--direct', 'deploy', '--quick', 'x', '--where', 'a', '--where', 'b']);

    assert.strictEqual(out.status, 0, describeRun(out));
    assert.deepStrictEqual(JSON.parse(out.stdout), { _: ['deploy', 'x'], direct: true, quick: true, where: ['a', 'b'] });
  });

  test('a line the parse refuses ends the process on 1 with the refusal, and nothing after the boot runs', () => {
    const out = boot(['deploy', '--yes=1']);

    assert.strictEqual(out.status, 1, describeRun(out));
    assert.match(out.stderr, /--yes takes no value/);
    assert.strictEqual(out.stdout, '');
  });
});
