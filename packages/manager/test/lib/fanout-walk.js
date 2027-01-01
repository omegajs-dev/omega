/**
 * A brand's targets on disk, and one brand-root fan-out over them (`omega build`,
 * `omega clean`) in this process. The walk is the real one, down to the log it leaves
 * at <brandRoot>/logs/<verb>.log. Its runner alone is a seam: a target's own build
 * takes minutes and has a lane of its own.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { captureWrites, ownEnv } = require('@omega.js/devkit/test');

const VERB_SCRIPTS = { build: 'omega build', clean: 'omega clean' };

/**
 * Write a brand's config and a folder per target.
 * @param {string} root - The brand's folder
 * @param {Object<string, { type: string, scripts?: object }>} targets - By target name, each with its
 *   type and its package.json scripts (default: the two verbs, as omega writes them)
 * @returns {string} The folder
 */
function stageTargets(root, targets) {
  jetpack.write(path.join(root, 'config', 'omega.json5'), {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    targets: Object.fromEntries(Object.entries(targets).map(([name, { type }]) => [name, { type }])),
  });

  for (const [name, { type, scripts = VERB_SCRIPTS }] of Object.entries(targets)) {
    jetpack.write(path.join(root, 'targets', name, 'package.json'), {
      name, private: true, scripts, ...(type !== 'custom' && { dependencies: { [`@omega.js/${type}`]: '*' } }),
    });
  }
  return root;
}

/**
 * Run a fan-out command from the brand root with its runner stubbed.
 * @param {import('node:test').TestContext} t - The case's context
 * @param {Function} command - `commands/build.js` or `commands/clean.js`
 * @param {string} root - The brand's folder
 * @param {object} [options] - The parsed CLI options. Without an `env`, the run is on no CI runner, where no log is written
 * @param {object} [seams]
 * @param {string[]} [seams.fail] - The targets that fail
 * @param {string[]} [seams.stop] - The targets somebody ends with Ctrl+C
 * @param {function(string): void} [seams.during] - Called with a target's name while it runs
 * @returns {Promise<{ calls: object[], output: string, code: number|undefined }>} What was started, printed and answered
 */
async function runFanout(t, command, root, options = {}, { fail = [], stop = [], during = () => {} } = {}) {
  const calls = [];
  const cwd0 = process.cwd();
  const writes = captureWrites(t);
  const restoreTee = attachLogFile.mark();
  process.chdir(root);

  try {
    const code = await command({ env: ownEnv(CI_FLAGS), ...options }, {
      run: async (cmd, args, cwd, extraEnv, { env }) => {
        const name = path.basename(cwd);
        calls.push({ command: cmd, args, cwd, name, probe: env.BUILD_FOLD_PROBE });
        during(name);
        if (stop.includes(name)) return { success: false, stopped: 'SIGINT', code: 130 };
        return fail.includes(name) ? { success: false, error: 'exit code 1' } : { success: true };
      },
    });
    return { calls, output: [...writes.stdout, ...writes.stderr].join(''), code };
  } finally {
    // The tee goes first: it put its writers over the captured ones
    restoreTee();
    writes.stop();
    process.chdir(cwd0);
  }
}

module.exports = { stageTargets, runFanout };
