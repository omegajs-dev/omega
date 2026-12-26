/**
 * dry-run: the ONE wording of a dry run's plan, on every command. A command prints it
 * through its own logger; a reader that has to know a plan line compares with its start.
 */

/**
 * The line that says what a real run would do.
 * @param {string} what - The deed, as it follows "would": 'purge the cache'. '' answers the start every plan line shares.
 * @returns {string}
 */
function dryRunLine(what) {
  return `⊘ Dry run: would ${what}`;
}

module.exports = { dryRunLine };
