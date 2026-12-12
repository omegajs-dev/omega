/**
 * The one refusal of a `--lane=` value a verb does not declare, the lanes it
 * does named beside it, with no dependency, so a verb can print it without
 * loading the kit's runner. Its callers: `readTestArgs` in `./scope.js`, so
 * every framework's `omega test`, and the manager's `omega manage --lane`.
 */

/**
 * @param {string} lane - The `--lane=` value
 * @param {string[]} lanes - The lanes the framework declares
 * @returns {string} The refusal line
 */
function unknownLane(lane, lanes) {
  return `Unknown lane "${lane}" (lanes: ${lanes.join(', ') || 'none declared'})`;
}

module.exports = { unknownLane };
