/**
 * Target checks run the way `omega test` and `omega dev` run them: the real driver
 * (src/cli/index.js) over a temp target root. It fixes a failed check, and exits 1 on
 * an Error or a fix that throws; `process.exit` is the one stub, since the real exit
 * would end the test run. `_`-prefixed: a helper, never a suite.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { captureConsole } = require('@omega.js/backend/test');
const Main = require('../../dist/cli/index.js');

/**
 * Run checks in the order given, up to the first that stops the run.
 * @param {object} t - The test context.
 * @param {Function[]} checks - Setup-test classes, in registry order.
 * @param {string} targetPath - The target root.
 * @param {object} [options]
 * @param {function(object): void} [options.prepare] - Fills the driver with what a check reads beside firebase.json.
 * @returns {Promise<{ answers: Array, exitCode: ?number, output: string }>} What each check's run() answered, the exit code asked for (null for none) and what was printed.
 */
async function driveChecks(t, checks, targetPath, { prepare = () => {} } = {}) {
  const exit = t.mock.method(process, 'exit', () => {});
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  const answers = [];
  const main = new Main();
  main.options = {};
  main.firebaseProjectPath = targetPath;
  main.firebaseJSON = jetpack.read(path.join(targetPath, 'firebase.json'), 'json');
  prepare(main);

  for (const Check of checks) {
    const check = new Check({ main });
    await main.test(check.getName(), async () => {
      const answer = await check.run();
      answers.push(answer);
      return answer;
    }, () => check.fix(), { details: () => check.getWarning() });
    if (exit.mock.callCount() > 0) {
      break;
    }
  }

  return { answers, exitCode: exit.mock.callCount() > 0 ? exit.mock.calls[0].arguments[0] : null, output: lines.join('\n') };
}

module.exports = { driveChecks };
