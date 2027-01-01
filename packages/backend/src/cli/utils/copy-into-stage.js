/**
 * The one copy of an authored file or folder into the staged tree, the target's and the company's.
 */
const fs = require('fs');

/**
 * Copy a file or folder into the stage, a link as what it leads to: from there its own path would
 * lead elsewhere.
 * @param {string} from - What to copy.
 * @param {string} to - Where it goes.
 * @param {function(string): boolean} [filter] - Asked of each path, whether it goes along (default: all).
 */
function copyIntoStage(from, to, filter = () => true) {
  // Always with a filter: without one Node leaves every link below the top a link
  fs.cpSync(from, to, { recursive: true, dereference: true, filter });
}

module.exports = { copyIntoStage };
