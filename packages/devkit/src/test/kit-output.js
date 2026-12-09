/**
 * marked(text, mark, name) and totals(text): what the kit's runner printed, read
 * back by a suite that starts the runner as a child and checks its report.
 */

/**
 * Whether the runner printed the case <name> with <mark> on a line of its own.
 * @param {string} text - The run's output, colors stripped
 * @param {string} mark - `✓` for a passed case, `✗` for a failed one
 * @param {string} name - The case name
 * @returns {boolean}
 */
function marked(text, mark, name) {
  return text.split('\n').some((line) => line.trim() === `${mark} ${name}`);
}

/**
 * The runner's totals line, `N passed, M failed`, as numbers.
 * @param {string} text - The run's output, colors stripped
 * @returns {{passed: number, failed: number}|null} null when the run printed none
 */
function totals(text) {
  const found = text.match(/^(\d+) passed, (\d+) failed/m);
  return found ? { passed: Number(found[1]), failed: Number(found[2]) } : null;
}

module.exports = { marked, totals };
