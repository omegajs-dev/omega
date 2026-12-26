/**
 * The line that names a newer omega, on `omega dev` and `omega test` of every target. The
 * look runs in a worker thread (omega-release-look.js), so the command goes on at once and
 * one that ends sooner takes the look with it. The line prints when the answer is there,
 * a look with no answer prints nothing, and a fault of the look itself is one line.
 */

const { Worker } = require('node:worker_threads');
const { TARGET_TYPE_TWIN } = require('../verbs.js');

/**
 * @param {object} context - The prelude context.
 * @param {string} context.targetDir - The invocation's directory, the target's root.
 * @param {string} context.packageName - The framework whose CLI boots.
 * @param {function} [context.log] - Injectable line printer (tests).
 * @param {object} [context.env] - The environment the look runs in (default: process.env).
 */
function run(context) {
  const { targetDir, packageName, env = process.env } = context;
  const log = context.log || console.error;
  // The manager's own dev and test start every target's, and each says its own line
  if (!TARGET_TYPE_TWIN.some((row) => row.framework === packageName)) return;

  const look = new Worker(require.resolve('./omega-release-look.js'), {
    workerData: { dir: targetDir, name: packageName, env: { ...env } },
  });
  look.on('message', log);
  // Said, and never the command's failure
  look.on('error', (error) => log(`omega: the look for a newer omega failed: ${error.message}`));
  look.unref();
}

module.exports = {
  name: 'omega-release',
  verbs: ['dev', 'test'],
  run,
};
