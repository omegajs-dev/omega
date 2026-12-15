/**
 * Run a framework's `omega test` verb in process under an outer log tee, the
 * one harness the desktop and extension verb-logs suites share.
 *
 * The verb's attach is DECLINED (CI set in its env) so it pushes no layer of
 * its own; the result says whether the tee underneath still receives after
 * the verb returns, which is what a blind detach would break.
 */
const path = require('path');
const fs = require('fs');
const attachLogFile = require('../attach-log-file.js');
const { ownEnv } = require('./with-env.js');
const { writeLinkedTree } = require('./write-tree.js');

/**
 * A target of the framework, as a brand installs it, whose `test/` holds one passing
 * case: a target with no test file is refused. It declares every peer the framework
 * asks for, so the verb's own scaffold step has nothing to install.
 * @param {string} framework - The framework package's folder
 * @param {string} prefix - The scratch folder's name prefix
 * @returns {string} The target's folder
 */
function scratchTarget(framework, prefix) {
  const { name, peerDependencies } = JSON.parse(fs.readFileSync(path.join(framework, 'package.json'), 'utf8'));
  return writeLinkedTree({
    'package.json': JSON.stringify({
      name: 'test-verb-fixture',
      private: true,
      devDependencies: { [name]: `file:${framework}`, ...peerDependencies },
    }),
    'test/build/passing.test.js': "require('node:test').test('passes', () => {});\n",
  }, prefix, { [name]: framework });
}

/**
 * @param {object} options
 * @param {string} options.commands - The framework's built commands dir, `<package>/dist/commands`
 * @param {string} options.prefix - The scratch target's name prefix
 * @param {string[]} options.positionals - The verb's `_` after `test`
 * @returns {Promise<{ outer: string, exitCodes: number[] }>} The outer log and any process.exit codes
 */
async function runTestVerbUnderOuterTee({ commands, prefix, positionals }) {
  const dir = scratchTarget(path.resolve(commands, '..', '..'), prefix);
  const outerPath = path.join(dir, 'outer.log');

  // Each of these is process state the verb reads or writes with no seam to hand it a copy:
  // cwd (the verb finds its project there), exitCode (exitFlushed sets it), exit (the verb ends
  // the process) and console.log (the verb prints).
  const prior = { cwd: process.cwd(), exitCode: process.exitCode, exit: process.exit, log: console.log };
  const exitCodes = [];
  const restoreTee = attachLogFile.mark();
  attachLogFile(outerPath, { env: {} });

  try {
    process.chdir(dir);
    console.log = () => {};
    // Stubbed only because the green path ends the process.
    process.exit = (code) => { exitCodes.push(code); };
    // npm offline, so a peer the target ever lacked fails the run and never downloads. The boot
    // project is the package's own run's, and this verb runs the scratch target's tests.
    const env = ownEnv({ CI: 'true', npm_config_offline: 'true', OMEGA_TEST_BOOT_PROJECT: undefined });
    await require(path.join(commands, 'test.js'))({ _: ['test', ...positionals], env });
    process.stdout.write('after the verb\n');
    // The verb exits once both streams flush; that exit must land on the stub.
    await new Promise((resolve) => process.stdout.write('', () => process.stderr.write('', resolve)));
  } finally {
    process.exit = prior.exit;
    console.log = prior.log;
    process.exitCode = prior.exitCode;
    process.chdir(prior.cwd);
    restoreTee();
  }

  return { outer: fs.readFileSync(outerPath, 'utf8'), exitCodes };
}

module.exports = { runTestVerbUnderOuterTee };
