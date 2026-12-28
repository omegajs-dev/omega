/**
 * marked(text, mark, name), fileBlock(text, file), marksOf(text, file), failureOf(text, name) and
 * totals(text): what the kit's runner printed, read back by a suite that starts the runner as a child and checks its report.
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
 * The kit's block for one suite file: its `▶ <file> (0.2s)` line and every line up to
 * the next file's or the totals line, as printed.
 * @param {string} text - The run's output, colors stripped
 * @param {string} file - The file as the kit names it, from the run's root
 * @returns {string} The block's lines joined; '' when the file never printed
 */
function fileBlock(text, file) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trim().startsWith(`▶ ${file} (`));
  if (at === -1) return '';
  const end = lines.findIndex((line, index) => index > at && (line.trim().startsWith('▶ ') || /^\d+ passed/.test(line.trim())));
  return lines.slice(at, end === -1 ? lines.length : end).join('\n');
}

/**
 * The mark lines (`✓ name`, `✗ name`, `⊘ name: reason`) the runner printed for one suite file, in order.
 * @param {string} text - The run's output, colors stripped
 * @param {string} file - The file as the kit names it, from the run's root
 * @returns {string[]} Those lines trimmed; none when the file never printed
 */
function marksOf(text, file) {
  return fileBlock(text, file).split('\n').map((line) => line.trim()).filter((line) => /^[✓✗⊘] /.test(line));
}

/**
 * The lines the runner printed under the failed case <name>: each line indented
 * past its `✗ <name>` line, up to the next case or describe heading.
 * @param {string} text - The run's output, colors stripped; a `fileBlock` to read one file's case
 * @param {string} name - The case name
 * @returns {string} Those lines trimmed and joined; '' when the case shows no failure
 */
function failureOf(text, name) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trim() === `✗ ${name}`);
  if (at === -1) return '';
  const indent = lines[at].search(/\S/);
  const under = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    under.push(line.trim());
  }
  return under.join('\n').trimEnd();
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

module.exports = { marked, fileBlock, marksOf, failureOf, totals };
