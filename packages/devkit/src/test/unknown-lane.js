/**
 * The one refusal of a `--lane=` value a verb does not declare, the lanes it
 * does named beside it, with no dependency, so a verb can print it without
 * loading the kit's runner. Its callers: `readTestArgs` in `./scope.js`, so
 * every framework's `omega test`, and the manager's `omega manage --lane`.
 */

/**
 * @param {string|boolean} lane - The `--lane=` value; a bare `--lane`, or one with no text, names none
 * @param {string[]|null} lanes - The lanes the framework declares; null where a root has no list of its own
 * @returns {string} The refusal line
 */
function unknownLane(lane, lanes) {
  const misuse = isLaneName(lane) ? `Unknown lane "${lane}"` : '--lane needs a name';
  return lanes === null ? misuse : `${misuse} (lanes: ${lanes.join(', ') || 'none declared'})`;
}

/**
 * @param {string|boolean} lane - The `--lane=` value
 * @returns {boolean} Whether it names a lane at all
 */
function isLaneName(lane) {
  return typeof lane === 'string' && lane !== '';
}

module.exports = { unknownLane, isLaneName };
