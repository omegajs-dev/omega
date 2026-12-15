// A staged desktop project for the build module's and the gulp tasks' suites.
//
// Those modules read their project (package.json / config / dist) from cwd as they
// load, so a suite stages a temp project and loads the module fresh inside it.

const path = require('path');
const { createInProject } = require('../../dist/vendor/devkit/test/in-project.js');

const SRC = path.join(__dirname, '..', '..', 'dist');
const inProject = createInProject(SRC);

/**
 * Run one gulp task and answer what it ended with.
 * @param {function} task - The task, taking gulp's one callback.
 * @returns {Promise<Error|null>} The error it ended on, or null.
 */
function endOf(task) {
  return new Promise((resolve) => task((error) => resolve(error || null)));
}

module.exports = { SRC, inProject, endOf };
