/**
 * The ONE file move an `omega migrate` leg makes, a file or a folder inside a
 * target. A move never overwrites: a destination already there is refused in
 * both modes and nothing moves. Its answer is one line under the `due`,
 * `changed` or `errors` key every leg answers with, paths printed as given.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');

// Every `omega migrate` refusal a by-hand step clears ends on this
const AGAIN = 'then run `omega migrate --execute` again';

/**
 * @param {object} input
 * @param {string} input.root - The target folder both paths are read from.
 * @param {string} input.from - The old path, relative to root.
 * @param {string} input.to - The new path, relative to root.
 * @param {boolean} [input.execute] - Move it (default: report only).
 * @returns {{ kind: 'due'|'changed'|'errors', line: string }|null} null when `from` is absent.
 */
function migrateMove({ root, from, to, execute = false }) {
  const source = path.join(root, from);
  const destination = path.join(root, to);
  if (!jetpack.exists(source)) return null;

  if (jetpack.exists(destination)) {
    return { kind: 'errors', line: `refused ${from} → ${to}: ${to} is already there; compare the two, keep one by hand, ${AGAIN}` };
  }

  if (!execute) return { kind: 'due', line: `move ${from} → ${to}` };

  jetpack.move(source, destination);
  return { kind: 'changed', line: `moved ${from} → ${to}` };
}

module.exports = { migrateMove, AGAIN };
